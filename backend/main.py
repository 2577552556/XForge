"""XForge Phase 1 FastAPI Backend — Real SQLite CRUD + SSH/Local Probing + Weight Inspection + AI Config."""
from __future__ import annotations

import json
import sqlite3
import time
import uuid
from pathlib import Path
from typing import Any

import httpx
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .ai_tester import test_ai_model, test_ai_provider
from .db import REPO_ROOT, get_conn, get_db_path, init_db, load_static_real_data, mask_secret, utc_now
from .prober import inspect_weight, probe_machine, scan_weights_on_machine
from .runner import cancel_pipeline_task, start_pipeline_task
from .versions import check_docker_images_on_machine, list_docker_images_on_machine, resolve_git_ref

app = FastAPI(title="XForge API", version="0.2.0")


@app.middleware("http")
async def _no_cache_frontend(request, call_next):
    resp = await call_next(request)
    if request.url.path == "/" or request.url.path.startswith("/src/"):
        resp.headers["Cache-Control"] = "no-cache"
    return resp


@app.on_event("startup")
def _on_startup() -> None:
    init_db()


def _new_id(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:8]}"


def _save_managed_ssh_key(machine_id: str, key_content: str) -> str:
    keys_dir = get_db_path().parent / "keys"
    keys_dir.mkdir(parents=True, exist_ok=True)
    keys_dir.chmod(0o700)
    key_file = keys_dir / f"{machine_id}.key"
    normalized = key_content.strip().replace("\r\n", "\n") + "\n"
    key_file.write_text(normalized, encoding="utf-8")
    key_file.chmod(0o600)
    return str(key_file)


def _row_to_machine(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    raw_pwd = d.pop("ssh_password", "")
    d["has_ssh_password"] = bool(raw_pwd)
    d["has_managed_key"] = bool(d.get("ssh_key_path", "").endswith(".key") and "/keys/" in d.get("ssh_key_path", ""))
    d["last_probe_ok"] = None if d["last_probe_ok"] is None else bool(d["last_probe_ok"])
    d["last_probe"] = json.loads(d["last_probe_json"]) if d.get("last_probe_json") else None
    d.pop("last_probe_json", None)
    return d


def _row_to_weight(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    d["metadata"] = json.loads(d["metadata_json"]) if d.get("metadata_json") else None
    d.pop("metadata_json", None)
    return d


def _row_to_provider(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    raw_key = d.pop("api_key", "")
    d["has_api_key"] = bool(raw_key)
    d["api_key_masked"] = mask_secret(raw_key)
    d["enabled"] = bool(d["enabled"])
    d["last_test_ok"] = None if d["last_test_ok"] is None else bool(d["last_test_ok"])
    return d


def _row_to_ai_model(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    d["capabilities"] = json.loads(d.pop("capabilities_json", "[]") or "[]")
    d["enabled"] = bool(d["enabled"])
    d["last_test_ok"] = None if d["last_test_ok"] is None else bool(d["last_test_ok"])
    return d


def _row_to_receipt(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    payload = json.loads(d.pop("payload_json"))
    return {
        **payload,
        "id": d["id"],
        "schema": d["schema_version"],
        "isAgentBaseline": bool(d["is_agent_baseline"]),
        "signoff": {
            "status": d["signoff_status"],
            "reviewer": d["signoff_reviewer"],
            "note": d["signoff_note"],
            "at": d["signoff_at"],
        },
        "importedAt": d["imported_at"],
    }


def _row_to_issue(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    d["tags"] = json.loads(d.pop("tags_json", "[]") or "[]")
    return d


def _row_to_component_version(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    d["is_default"] = bool(d["is_default"])
    return d


def _row_to_base_image(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    d["is_default"] = bool(d["is_default"])
    return d


def _row_to_task(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    d["locked_versions"] = json.loads(d.pop("locked_versions_json", None) or "{}")
    return d


# ── Pydantic Schemas ──

class MachineCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=80)
    connection_mode: str = Field("ssh", pattern="^(ssh|local)$")
    ssh_host: str = ""
    ssh_port: int = Field(22, ge=1, le=65535)
    ssh_user: str = "root"
    ssh_auth_type: str = Field("key_path", pattern="^(key_path|key_paste|password)$")
    ssh_key_path: str = ""
    ssh_key_content: str = ""
    ssh_password: str = ""
    backend: str = Field("sm120", pattern="^(sm120|sail|ascend|dcu)$")
    hardware_summary: str = ""
    auth_status: str = Field("available", pattern="^(available|readonly|forbidden)$")
    notes: str = ""


class MachineUpdate(BaseModel):
    name: str | None = None
    connection_mode: str | None = Field(None, pattern="^(ssh|local)$")
    ssh_host: str | None = None
    ssh_port: int | None = Field(None, ge=1, le=65535)
    ssh_user: str | None = None
    ssh_auth_type: str | None = Field(None, pattern="^(key_path|key_paste|password)$")
    ssh_key_path: str | None = None
    ssh_key_content: str | None = None
    ssh_password: str | None = None
    backend: str | None = Field(None, pattern="^(sm120|sail|ascend|dcu)$")
    hardware_summary: str | None = None
    auth_status: str | None = Field(None, pattern="^(available|readonly|forbidden)$")
    notes: str | None = None


class ScanWeightsRequest(BaseModel):
    base_dir: str = Field(..., min_length=1)


class WeightCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=140)
    machine_id: str = Field(..., min_length=1)
    path: str = Field(..., min_length=1)
    source: str = Field("local", pattern="^(local|huggingface|modelscope)$")
    notes: str = ""
    auto_inspect: bool = False


class WeightUpdate(BaseModel):
    name: str | None = None
    machine_id: str | None = None
    path: str | None = None
    source: str | None = Field(None, pattern="^(local|huggingface|modelscope)$")
    notes: str | None = None


class ProviderCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=80)
    provider_type: str = Field("openai_compatible", pattern="^(openai_compatible|anthropic|gemini|local_xengine)$")
    base_url: str = Field(..., min_length=1)
    api_key: str = ""
    proxy_url: str = ""
    timeout_s: int = Field(30, ge=3, le=300)
    enabled: bool = True
    notes: str = ""


class ProviderUpdate(BaseModel):
    name: str | None = None
    provider_type: str | None = Field(None, pattern="^(openai_compatible|anthropic|gemini|local_xengine)$")
    base_url: str | None = None
    api_key: str | None = None  # None = keep existing; empty string "" = clear
    proxy_url: str | None = None
    timeout_s: int | None = Field(None, ge=3, le=300)
    enabled: bool | None = None
    notes: str | None = None


class AiModelCreate(BaseModel):
    provider_id: str = Field(..., min_length=1)
    model_id: str = Field(..., min_length=1, max_length=160)
    display_name: str = Field(..., min_length=1, max_length=160)
    context_length: int | None = Field(None, ge=512)
    capabilities: list[str] = Field(default_factory=list)
    enabled: bool = True
    notes: str = ""


class AiModelUpdate(BaseModel):
    provider_id: str | None = None
    model_id: str | None = None
    display_name: str | None = None
    context_length: int | None = Field(None, ge=512)
    capabilities: list[str] | None = None
    enabled: bool | None = None
    notes: str | None = None


class RoleBindingUpdate(BaseModel):
    primary_model_id: str | None = None
    fallback_model_id: str | None = None


class SignoffRequest(BaseModel):
    status: str = Field(..., pattern="^(pending|approved|rejected)$")
    reviewer: str = Field(..., min_length=1, max_length=64)
    note: str = ""
    bind_baseline: bool = False


class BaselineToggle(BaseModel):
    is_agent_baseline: bool


class ReceiptImportRequest(BaseModel):
    filename: str = "imported_receipt.json"
    raw_json: dict[str, Any]


class IssueCreate(BaseModel):
    title: str = Field(..., min_length=1, max_length=240)
    status: str = Field("open", pattern="^(open|in-progress|resolved|wontfix)$")
    stage: str = "stage-eval"
    server: str = ""
    receipt_id: str = ""
    tags: list[str] = Field(default_factory=list)
    summary: str = ""


class IssueUpdate(BaseModel):
    title: str | None = None
    status: str | None = Field(None, pattern="^(open|in-progress|resolved|wontfix)$")
    stage: str | None = None
    server: str | None = None
    tags: list[str] | None = None
    summary: str | None = None


class SandboxChatRequest(BaseModel):
    endpoint: str = Field(..., min_length=1)
    model: str = Field(..., min_length=1)
    prompt: str = Field(..., min_length=1)
    api_key: str = ""
    max_tokens: int = Field(512, ge=1, le=4096)


class ComponentVersionCreate(BaseModel):
    component: str = Field(..., pattern="^(xengine|evolith|evalith)$")
    name: str = Field(..., min_length=1, max_length=120)
    repo_url: str = Field(..., min_length=1)
    git_ref: str = Field("main", min_length=1, max_length=120)
    is_default: bool = False
    notes: str = ""
    auto_resolve: bool = True


class ComponentVersionUpdate(BaseModel):
    name: str | None = None
    repo_url: str | None = None
    git_ref: str | None = None
    is_default: bool | None = None
    notes: str | None = None


class BaseImageCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=140)
    image_uri: str = Field(..., min_length=1)
    backend: str = Field("sm120", pattern="^(sm120|sail|ascend|dcu|all)$")
    image_role: str = Field("xengine_runtime", pattern="^(xengine_runtime|vllm_base|vendor_base)$")
    is_default: bool = False
    notes: str = ""


class BaseImageUpdate(BaseModel):
    name: str | None = None
    image_uri: str | None = None
    backend: str | None = Field(None, pattern="^(sm120|sail|ascend|dcu|all)$")
    image_role: str | None = Field(None, pattern="^(xengine_runtime|vllm_base|vendor_base)$")
    is_default: bool | None = None
    notes: str | None = None


class CheckImagesRequest(BaseModel):
    machine_id: str = Field(..., min_length=1)


class PipelineTaskCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=180)
    task_mode: str = Field("preflight_only", pattern="^(preflight_only|evalith_verify|evolve_and_verify|day0_bringup)$")
    machine_id: str = Field(..., min_length=1)
    gpu_indices: str = "0"
    weight_id: str = Field(..., min_length=1)
    base_image_id: str | None = None
    xengine_version_id: str | None = None
    evolith_version_id: str | None = None
    evalith_version_id: str | None = None
    baseline_receipt_id: str | None = None
    sandbox_endpoint: str = ""


# ── Bootstrap / Health ──

@app.get("/api/health")
def api_health() -> dict[str, Any]:
    return {"ok": True, "service": "xforge-backend", "timeUtc": utc_now()}


@app.get("/api/bootstrap")
def api_bootstrap() -> dict[str, Any]:
    static_data = load_static_real_data()
    conn = get_conn()
    try:
        machines = [_row_to_machine(r) for r in conn.execute("SELECT * FROM machines ORDER BY created_at DESC").fetchall()]
        weights = [
            _row_to_weight(r)
            for r in conn.execute(
                """
                SELECT w.*, m.name AS machine_name, m.backend AS machine_backend
                FROM model_weights w
                LEFT JOIN machines m ON m.id = w.machine_id
                ORDER BY w.updated_at DESC
                """
            ).fetchall()
        ]
        providers = [_row_to_provider(r) for r in conn.execute("SELECT * FROM ai_providers ORDER BY created_at DESC").fetchall()]
        ai_models = [
            _row_to_ai_model(r)
            for r in conn.execute(
                """
                SELECT am.*, ap.name AS provider_name, ap.provider_type AS provider_type
                FROM ai_models am
                LEFT JOIN ai_providers ap ON ap.id = am.provider_id
                ORDER BY am.created_at DESC
                """
            ).fetchall()
        ]
        role_bindings = [dict(r) for r in conn.execute("SELECT * FROM agent_role_bindings ORDER BY role_key").fetchall()]
        receipts = [_row_to_receipt(r) for r in conn.execute("SELECT * FROM receipts ORDER BY created_at_utc DESC, id DESC").fetchall()]
        issues = [_row_to_issue(r) for r in conn.execute("SELECT * FROM issues ORDER BY date DESC, created_at DESC").fetchall()]
        component_versions = [
            _row_to_component_version(r)
            for r in conn.execute("SELECT * FROM component_versions ORDER BY component, is_default DESC, updated_at DESC").fetchall()
        ]
        base_images = [
            _row_to_base_image(r)
            for r in conn.execute("SELECT * FROM base_images ORDER BY is_default DESC, updated_at DESC").fetchall()
        ]
        tasks = [
            _row_to_task(r)
            for r in conn.execute(
                """
                SELECT t.*, m.name AS machine_name, m.backend AS machine_backend,
                       w.name AS weight_name, w.path AS weight_path,
                       bi.name AS base_image_name, bi.image_uri AS base_image_uri
                FROM pipeline_tasks t
                LEFT JOIN machines m ON m.id = t.machine_id
                LEFT JOIN model_weights w ON w.id = t.weight_id
                LEFT JOIN base_images bi ON bi.id = t.base_image_id
                ORDER BY t.created_at DESC
                """
            ).fetchall()
        ]
    finally:
        conn.close()

    return {
        "serverTimeUtc": utc_now(),
        "machines": machines,
        "weights": weights,
        "providers": providers,
        "aiModels": ai_models,
        "roleBindings": role_bindings,
        "componentVersions": component_versions,
        "baseImages": base_images,
        "tasks": tasks,
        "receipts": receipts,
        "issues": issues,
        "supportMatrix": static_data.get("supportMatrix", []),
        "profiles": static_data.get("profiles", []),
        "dockerfiles": static_data.get("dockerfiles", []),
    }


# ── 1. Compute Machines CRUD + Real Probe ──

@app.get("/api/machines")
def list_machines() -> list[dict[str, Any]]:
    conn = get_conn()
    try:
        return [_row_to_machine(r) for r in conn.execute("SELECT * FROM machines ORDER BY created_at DESC").fetchall()]
    finally:
        conn.close()


@app.post("/api/machines")
def create_machine(body: MachineCreate) -> dict[str, Any]:
    now = utc_now()
    mid = _new_id("node")
    key_path = body.ssh_key_path.strip()
    if body.ssh_auth_type == "key_paste" and body.ssh_key_content.strip():
        key_path = _save_managed_ssh_key(mid, body.ssh_key_content)
    conn = get_conn()
    try:
        conn.execute(
            """
            INSERT INTO machines
            (id, name, connection_mode, ssh_host, ssh_port, ssh_user, ssh_auth_type, ssh_key_path, ssh_password,
             backend, hardware_summary, auth_status, notes, source_file, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'xforge_db', ?, ?)
            """,
            (
                mid, body.name.strip(), body.connection_mode, body.ssh_host.strip(), body.ssh_port,
                body.ssh_user.strip(), body.ssh_auth_type, key_path, body.ssh_password, body.backend,
                body.hardware_summary.strip(), body.auth_status, body.notes.strip(), now, now,
            ),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM machines WHERE id = ?", (mid,)).fetchone()
        return _row_to_machine(row)
    except sqlite3.IntegrityError as exc:
        raise HTTPException(status_code=409, detail=f"算力机器名称已存在：{body.name}") from exc
    finally:
        conn.close()


@app.put("/api/machines/{machine_id}")
def update_machine(machine_id: str, body: MachineUpdate) -> dict[str, Any]:
    conn = get_conn()
    try:
        existing = conn.execute("SELECT * FROM machines WHERE id = ?", (machine_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="未找到目标算力机器")
        updates = body.model_dump(exclude_none=True)
        key_content = updates.pop("ssh_key_content", None)
        if key_content and key_content.strip():
            updates["ssh_key_path"] = _save_managed_ssh_key(machine_id, key_content)
        if not updates:
            return _row_to_machine(existing)
        updates["updated_at"] = utc_now()
        cols = ", ".join(f"{k} = ?" for k in updates.keys())
        conn.execute(f"UPDATE machines SET {cols} WHERE id = ?", (*updates.values(), machine_id))
        conn.commit()
        row = conn.execute("SELECT * FROM machines WHERE id = ?", (machine_id,)).fetchone()
        return _row_to_machine(row)
    except sqlite3.IntegrityError as exc:
        raise HTTPException(status_code=409, detail="机器名称与其他记录冲突") from exc
    finally:
        conn.close()


@app.delete("/api/machines/{machine_id}")
def delete_machine(machine_id: str) -> dict[str, Any]:
    conn = get_conn()
    try:
        ref_count = conn.execute("SELECT COUNT(*) FROM model_weights WHERE machine_id = ?", (machine_id,)).fetchone()[0]
        if ref_count > 0:
            raise HTTPException(status_code=409, detail=f"该算力机器下仍关联 {ref_count} 个模型权重记录，请先解除权重登记后再删除。")
        cur = conn.execute("DELETE FROM machines WHERE id = ?", (machine_id,))
        conn.commit()
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="未找到目标算力机器")
        return {"deleted": True, "id": machine_id}
    finally:
        conn.close()


@app.post("/api/machines/{machine_id}/probe")
def api_probe_machine(machine_id: str) -> dict[str, Any]:
    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM machines WHERE id = ?", (machine_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="未找到目标算力机器")
        machine = dict(row)
        ok, payload, err = probe_machine(machine)
        now = utc_now()
        probe_obj = payload if ok else {"error": err}
        hw_summary = machine["hardware_summary"]
        if ok and payload and payload.get("gpus"):
            g0 = payload["gpus"][0]
            mem_gb = round(g0["memTotalMiB"] / 1024)
            hw_summary = f"{len(payload['gpus'])}× {g0['name']} ({mem_gb} GiB/卡)"
        conn.execute(
            """
            UPDATE machines
            SET last_probe_at = ?, last_probe_ok = ?, last_probe_json = ?, hardware_summary = ?, updated_at = ?
            WHERE id = ?
            """,
            (now, 1 if ok else 0, json.dumps(probe_obj, ensure_ascii=False), hw_summary, now, machine_id),
        )
        conn.commit()
        updated = conn.execute("SELECT * FROM machines WHERE id = ?", (machine_id,)).fetchone()
        return {"ok": ok, "error": err, "machine": _row_to_machine(updated)}
    finally:
        conn.close()


@app.post("/api/machines/{machine_id}/scan-weights")
def api_scan_weights(machine_id: str, body: ScanWeightsRequest) -> dict[str, Any]:
    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM machines WHERE id = ?", (machine_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="未找到目标算力机器")
        ok, result, err = scan_weights_on_machine(dict(row), body.base_dir.strip())
        if not ok:
            raise HTTPException(status_code=400, detail=err)
        return result
    finally:
        conn.close()


# ── 2 & 3. Model Weights CRUD + Key Metadata Inspection ──

@app.get("/api/weights")
def list_weights() -> list[dict[str, Any]]:
    conn = get_conn()
    try:
        rows = conn.execute(
            """
            SELECT w.*, m.name AS machine_name, m.backend AS machine_backend
            FROM model_weights w
            LEFT JOIN machines m ON m.id = w.machine_id
            ORDER BY w.updated_at DESC
            """
        ).fetchall()
        return [_row_to_weight(r) for r in rows]
    finally:
        conn.close()


@app.post("/api/weights")
def create_weight(body: WeightCreate) -> dict[str, Any]:
    now = utc_now()
    wid = _new_id("wt")
    conn = get_conn()
    try:
        m = conn.execute("SELECT * FROM machines WHERE id = ?", (body.machine_id,)).fetchone()
        if not m:
            raise HTTPException(status_code=404, detail="所选算力机器不存在")
        conn.execute(
            """
            INSERT INTO model_weights
            (id, name, machine_id, path, source, notes, inspect_status, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)
            """,
            (wid, body.name.strip(), body.machine_id, body.path.strip(), body.source, body.notes.strip(), now, now),
        )
        conn.commit()
    except sqlite3.IntegrityError as exc:
        raise HTTPException(status_code=409, detail="同一算力机器上已登记相同权重路径") from exc
    finally:
        conn.close()

    if body.auto_inspect:
        return api_inspect_weight(wid)["weight"]

    conn = get_conn()
    try:
        row = conn.execute(
            """
            SELECT w.*, m.name AS machine_name, m.backend AS machine_backend
            FROM model_weights w LEFT JOIN machines m ON m.id = w.machine_id
            WHERE w.id = ?
            """,
            (wid,),
        ).fetchone()
        return _row_to_weight(row)
    finally:
        conn.close()


@app.put("/api/weights/{weight_id}")
def update_weight(weight_id: str, body: WeightUpdate) -> dict[str, Any]:
    conn = get_conn()
    try:
        existing = conn.execute("SELECT * FROM model_weights WHERE id = ?", (weight_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="未找到目标模型权重记录")
        updates = body.model_dump(exclude_none=True)
        if not updates:
            return _row_to_weight(existing)
        updates["updated_at"] = utc_now()
        cols = ", ".join(f"{k} = ?" for k in updates.keys())
        conn.execute(f"UPDATE model_weights SET {cols} WHERE id = ?", (*updates.values(), weight_id))
        conn.commit()
        row = conn.execute(
            """
            SELECT w.*, m.name AS machine_name, m.backend AS machine_backend
            FROM model_weights w LEFT JOIN machines m ON m.id = w.machine_id
            WHERE w.id = ?
            """,
            (weight_id,),
        ).fetchone()
        return _row_to_weight(row)
    except sqlite3.IntegrityError as exc:
        raise HTTPException(status_code=409, detail="同机器权重路径重复") from exc
    finally:
        conn.close()


@app.delete("/api/weights/{weight_id}")
def delete_weight(weight_id: str) -> dict[str, Any]:
    conn = get_conn()
    try:
        cur = conn.execute("DELETE FROM model_weights WHERE id = ?", (weight_id,))
        conn.commit()
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="未找到目标模型权重记录")
        return {"deleted": True, "id": weight_id, "diskFilesDeleted": False}
    finally:
        conn.close()


@app.post("/api/weights/{weight_id}/inspect")
def api_inspect_weight(weight_id: str) -> dict[str, Any]:
    static_data = load_static_real_data()
    conn = get_conn()
    try:
        w = conn.execute("SELECT * FROM model_weights WHERE id = ?", (weight_id,)).fetchone()
        if not w:
            raise HTTPException(status_code=404, detail="未找到目标模型权重记录")
        m = conn.execute("SELECT * FROM machines WHERE id = ?", (w["machine_id"],)).fetchone()
        if not m:
            raise HTTPException(status_code=404, detail="关联算力机器不存在")
        ok, meta, err = inspect_weight(dict(m), w["path"], static_data.get("supportMatrix", []))
        now = utc_now()
        conn.execute(
            """
            UPDATE model_weights
            SET inspected_at = ?, inspect_status = ?, inspect_error = ?, metadata_json = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                now,
                "ok" if ok else "error",
                "" if ok else err,
                json.dumps(meta, ensure_ascii=False) if ok else w["metadata_json"],
                now,
                weight_id,
            ),
        )
        conn.commit()
        row = conn.execute(
            """
            SELECT w.*, m.name AS machine_name, m.backend AS machine_backend
            FROM model_weights w LEFT JOIN machines m ON m.id = w.machine_id
            WHERE w.id = ?
            """,
            (weight_id,),
        ).fetchone()
        return {"ok": ok, "error": err, "weight": _row_to_weight(row)}
    finally:
        conn.close()


# ── 4. AI Providers & Models CRUD + Live Testing + Agent Role Binding ──

@app.get("/api/ai/providers")
def list_providers() -> list[dict[str, Any]]:
    conn = get_conn()
    try:
        return [_row_to_provider(r) for r in conn.execute("SELECT * FROM ai_providers ORDER BY created_at DESC").fetchall()]
    finally:
        conn.close()


@app.post("/api/ai/providers")
def create_provider(body: ProviderCreate) -> dict[str, Any]:
    now = utc_now()
    pid = _new_id("prov")
    conn = get_conn()
    try:
        conn.execute(
            """
            INSERT INTO ai_providers
            (id, name, provider_type, base_url, api_key, proxy_url, timeout_s, enabled, notes, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                pid, body.name.strip(), body.provider_type, body.base_url.strip(),
                body.api_key.strip(), body.proxy_url.strip(), body.timeout_s,
                1 if body.enabled else 0, body.notes.strip(), now, now,
            ),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM ai_providers WHERE id = ?", (pid,)).fetchone()
        return _row_to_provider(row)
    except sqlite3.IntegrityError as exc:
        raise HTTPException(status_code=409, detail=f"AI 服务商名称已存在：{body.name}") from exc
    finally:
        conn.close()


@app.put("/api/ai/providers/{provider_id}")
def update_provider(provider_id: str, body: ProviderUpdate) -> dict[str, Any]:
    conn = get_conn()
    try:
        existing = conn.execute("SELECT * FROM ai_providers WHERE id = ?", (provider_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="未找到目标 AI 服务商")
        updates = body.model_dump(exclude_none=True)
        if "enabled" in updates:
            updates["enabled"] = 1 if updates["enabled"] else 0
        if not updates:
            return _row_to_provider(existing)
        updates["updated_at"] = utc_now()
        cols = ", ".join(f"{k} = ?" for k in updates.keys())
        conn.execute(f"UPDATE ai_providers SET {cols} WHERE id = ?", (*updates.values(), provider_id))
        conn.commit()
        row = conn.execute("SELECT * FROM ai_providers WHERE id = ?", (provider_id,)).fetchone()
        return _row_to_provider(row)
    except sqlite3.IntegrityError as exc:
        raise HTTPException(status_code=409, detail="服务商名称重复") from exc
    finally:
        conn.close()


@app.delete("/api/ai/providers/{provider_id}")
def delete_provider(provider_id: str) -> dict[str, Any]:
    conn = get_conn()
    try:
        cur = conn.execute("DELETE FROM ai_providers WHERE id = ?", (provider_id,))
        conn.commit()
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="未找到目标 AI 服务商")
        return {"deleted": True, "id": provider_id}
    finally:
        conn.close()


@app.post("/api/ai/providers/{provider_id}/test")
async def api_test_provider(provider_id: str) -> dict[str, Any]:
    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM ai_providers WHERE id = ?", (provider_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="未找到目标 AI 服务商")
        provider = dict(row)
    finally:
        conn.close()

    ok, msg, discovered = await test_ai_provider(provider)
    now = utc_now()
    conn = get_conn()
    try:
        conn.execute(
            "UPDATE ai_providers SET last_test_at = ?, last_test_ok = ?, last_test_msg = ?, updated_at = ? WHERE id = ?",
            (now, 1 if ok else 0, msg, now, provider_id),
        )
        conn.commit()
        updated = conn.execute("SELECT * FROM ai_providers WHERE id = ?", (provider_id,)).fetchone()
        return {"ok": ok, "message": msg, "discoveredModels": discovered, "provider": _row_to_provider(updated)}
    finally:
        conn.close()


@app.get("/api/ai/models")
def list_ai_models() -> list[dict[str, Any]]:
    conn = get_conn()
    try:
        rows = conn.execute(
            """
            SELECT am.*, ap.name AS provider_name, ap.provider_type AS provider_type
            FROM ai_models am LEFT JOIN ai_providers ap ON ap.id = am.provider_id
            ORDER BY am.created_at DESC
            """
        ).fetchall()
        return [_row_to_ai_model(r) for r in rows]
    finally:
        conn.close()


@app.post("/api/ai/models")
def create_ai_model(body: AiModelCreate) -> dict[str, Any]:
    now = utc_now()
    mid = _new_id("aim")
    conn = get_conn()
    try:
        p = conn.execute("SELECT id FROM ai_providers WHERE id = ?", (body.provider_id,)).fetchone()
        if not p:
            raise HTTPException(status_code=404, detail="所选 AI 服务商不存在")
        conn.execute(
            """
            INSERT INTO ai_models
            (id, provider_id, model_id, display_name, context_length, capabilities_json, enabled, notes, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                mid, body.provider_id, body.model_id.strip(), body.display_name.strip(),
                body.context_length, json.dumps(body.capabilities, ensure_ascii=False),
                1 if body.enabled else 0, body.notes.strip(), now, now,
            ),
        )
        conn.commit()
        row = conn.execute(
            """
            SELECT am.*, ap.name AS provider_name, ap.provider_type AS provider_type
            FROM ai_models am LEFT JOIN ai_providers ap ON ap.id = am.provider_id
            WHERE am.id = ?
            """,
            (mid,),
        ).fetchone()
        return _row_to_ai_model(row)
    except sqlite3.IntegrityError as exc:
        raise HTTPException(status_code=409, detail="该服务商下已存在相同 Model ID") from exc
    finally:
        conn.close()


@app.put("/api/ai/models/{model_pk}")
def update_ai_model(model_pk: str, body: AiModelUpdate) -> dict[str, Any]:
    conn = get_conn()
    try:
        existing = conn.execute("SELECT * FROM ai_models WHERE id = ?", (model_pk,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="未找到目标 AI 模型")
        updates = body.model_dump(exclude_none=True)
        if "capabilities" in updates:
            updates["capabilities_json"] = json.dumps(updates.pop("capabilities"), ensure_ascii=False)
        if "enabled" in updates:
            updates["enabled"] = 1 if updates["enabled"] else 0
        if not updates:
            return _row_to_ai_model(existing)
        updates["updated_at"] = utc_now()
        cols = ", ".join(f"{k} = ?" for k in updates.keys())
        conn.execute(f"UPDATE ai_models SET {cols} WHERE id = ?", (*updates.values(), model_pk))
        conn.commit()
        row = conn.execute(
            """
            SELECT am.*, ap.name AS provider_name, ap.provider_type AS provider_type
            FROM ai_models am LEFT JOIN ai_providers ap ON ap.id = am.provider_id
            WHERE am.id = ?
            """,
            (model_pk,),
        ).fetchone()
        return _row_to_ai_model(row)
    except sqlite3.IntegrityError as exc:
        raise HTTPException(status_code=409, detail="同服务商下 Model ID 重复") from exc
    finally:
        conn.close()


@app.delete("/api/ai/models/{model_pk}")
def delete_ai_model(model_pk: str) -> dict[str, Any]:
    conn = get_conn()
    try:
        cur = conn.execute("DELETE FROM ai_models WHERE id = ?", (model_pk,))
        conn.commit()
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="未找到目标 AI 模型")
        return {"deleted": True, "id": model_pk}
    finally:
        conn.close()


@app.post("/api/ai/models/{model_pk}/test")
async def api_test_ai_model(model_pk: str) -> dict[str, Any]:
    conn = get_conn()
    try:
        m = conn.execute("SELECT * FROM ai_models WHERE id = ?", (model_pk,)).fetchone()
        if not m:
            raise HTTPException(status_code=404, detail="未找到目标 AI 模型")
        p = conn.execute("SELECT * FROM ai_providers WHERE id = ?", (m["provider_id"],)).fetchone()
        if not p:
            raise HTTPException(status_code=404, detail="关联 AI 服务商不存在")
        model_d, prov_d = dict(m), dict(p)
    finally:
        conn.close()

    ok, ms, msg = await test_ai_model(prov_d, model_d)
    now = utc_now()
    conn = get_conn()
    try:
        conn.execute(
            """
            UPDATE ai_models
            SET last_test_at = ?, last_test_ok = ?, last_test_latency_ms = ?, last_test_msg = ?, updated_at = ?
            WHERE id = ?
            """,
            (now, 1 if ok else 0, ms, msg, now, model_pk),
        )
        conn.commit()
        row = conn.execute(
            """
            SELECT am.*, ap.name AS provider_name, ap.provider_type AS provider_type
            FROM ai_models am LEFT JOIN ai_providers ap ON ap.id = am.provider_id
            WHERE am.id = ?
            """,
            (model_pk,),
        ).fetchone()
        return {"ok": ok, "latencyMs": ms, "message": msg, "model": _row_to_ai_model(row)}
    finally:
        conn.close()


@app.put("/api/ai/roles/{role_key}")
def update_role_binding(role_key: str, body: RoleBindingUpdate) -> dict[str, Any]:
    conn = get_conn()
    try:
        existing = conn.execute("SELECT * FROM agent_role_bindings WHERE role_key = ?", (role_key,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="未找到目标 Agent 角色")
        now = utc_now()
        conn.execute(
            "UPDATE agent_role_bindings SET primary_model_id = ?, fallback_model_id = ?, updated_at = ? WHERE role_key = ?",
            (body.primary_model_id or None, body.fallback_model_id or None, now, role_key),
        )
        conn.commit()
        return dict(conn.execute("SELECT * FROM agent_role_bindings WHERE role_key = ?", (role_key,)).fetchone())
    finally:
        conn.close()


# ── 7 & 8. Receipts Vault, Import, Human Sign-off & Baseline Binding ──

@app.post("/api/receipts/import")
def import_receipt(body: ReceiptImportRequest) -> dict[str, Any]:
    raw = body.raw_json
    schema = raw.get("schema_version", "custom.receipt")
    rid = str(raw.get("run_id") or Path(body.filename).stem)
    fp = raw.get("fingerprint") or {}
    gates = raw.get("gates") or {}
    scenarios = raw.get("scenarios") or []
    b1 = next((s for s in scenarios if s.get("scenario_id") == "b1_128_256"), scenarios[0] if scenarios else None)

    normalized = {
        "id": rid,
        "schema": schema,
        "suiteId": raw.get("suite_id"),
        "receiptKind": raw.get("receipt_kind") or "imported",
        "createdAt": raw.get("created_at_utc") or utc_now(),
        "engine": fp.get("engine") or raw.get("engine") or "unknown",
        "version": fp.get("version") or raw.get("run_key") or "unknown",
        "model": fp.get("model") or raw.get("model") or "unknown",
        "hardware": fp.get("hardware") or raw.get("hardware") or "unknown",
        "tpSize": fp.get("tp_size"),
        "gatesPassed": gates.get("passed") if "passed" in gates else raw.get("gates_passed"),
        "gateCaseCount": len(gates.get("cases") or []),
        "gatePassedCount": sum(1 for c in (gates.get("cases") or []) if c.get("passed") is True),
        "gateCases": [
            {
                "caseId": c.get("case_id"),
                "kind": c.get("kind"),
                "passed": c.get("passed"),
                "elapsedS": c.get("elapsed_s"),
                "cachedTokens": c.get("cached_tokens"),
                "reason": c.get("reason") or "",
            }
            for c in (gates.get("cases") or [])
        ],
        "certificationBlockReasons": raw.get("certification_block_reasons") or [],
        "primaryMetrics": {
            "scenarioId": b1.get("scenario_id") if b1 else None,
            "ttftMeanMs": b1.get("ttft_mean_ms") if b1 else None,
            "tpotMeanMs": b1.get("tpot_mean_ms") if b1 else None,
            "outputTps": b1.get("output_tps") if b1 else None,
            "itlP99Ms": b1.get("itl_p99_ms") if b1 else None,
        },
        "scenarios": [
            {
                "scenarioId": s.get("scenario_id"),
                "title": s.get("title"),
                "ttftMeanMs": s.get("ttft_mean_ms"),
                "tpotMeanMs": s.get("tpot_mean_ms"),
                "itlP99Ms": s.get("itl_p99_ms"),
                "outputTps": s.get("output_tps"),
                "completionRate": s.get("completion_rate"),
            }
            for s in scenarios
        ],
        "sourceFile": f"uploaded:{body.filename}",
    }

    now = utc_now()
    gp = None if normalized["gatesPassed"] is None else (1 if normalized["gatesPassed"] else 0)
    conn = get_conn()
    try:
        conn.execute(
            """
            INSERT OR REPLACE INTO receipts
            (id, schema_version, suite_id, receipt_kind, created_at_utc, engine, version,
             model, hardware, tp_size, gates_passed, gate_case_count, gate_passed_count,
             source_file, is_agent_baseline, signoff_status, payload_json, imported_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'pending', ?, ?)
            """,
            (
                rid, schema, normalized["suiteId"], normalized["receiptKind"], normalized["createdAt"],
                normalized["engine"], normalized["version"], normalized["model"], normalized["hardware"],
                normalized["tpSize"], gp, normalized["gateCaseCount"], normalized["gatePassedCount"],
                normalized["sourceFile"], json.dumps(normalized, ensure_ascii=False), now,
            ),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM receipts WHERE id = ?", (rid,)).fetchone()
        return _row_to_receipt(row)
    finally:
        conn.close()


@app.post("/api/receipts/{receipt_id}/signoff")
def signoff_receipt(receipt_id: str, body: SignoffRequest) -> dict[str, Any]:
    now = utc_now()
    conn = get_conn()
    try:
        existing = conn.execute("SELECT * FROM receipts WHERE id = ?", (receipt_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="未找到目标验证报告")
        baseline_val = 1 if body.bind_baseline else existing["is_agent_baseline"]
        conn.execute(
            """
            UPDATE receipts
            SET signoff_status = ?, signoff_reviewer = ?, signoff_note = ?, signoff_at = ?, is_agent_baseline = ?
            WHERE id = ?
            """,
            (body.status, body.reviewer.strip(), body.note.strip(), now, baseline_val, receipt_id),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM receipts WHERE id = ?", (receipt_id,)).fetchone()
        return _row_to_receipt(row)
    finally:
        conn.close()


@app.post("/api/receipts/{receipt_id}/baseline")
def toggle_receipt_baseline(receipt_id: str, body: BaselineToggle) -> dict[str, Any]:
    conn = get_conn()
    try:
        cur = conn.execute(
            "UPDATE receipts SET is_agent_baseline = ? WHERE id = ?",
            (1 if body.is_agent_baseline else 0, receipt_id),
        )
        conn.commit()
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="未找到目标验证报告")
        row = conn.execute("SELECT * FROM receipts WHERE id = ?", (receipt_id,)).fetchone()
        return _row_to_receipt(row)
    finally:
        conn.close()


# ── 9. Issues CRUD ──

@app.post("/api/issues")
def create_issue(body: IssueCreate) -> dict[str, Any]:
    now = utc_now()
    date_part = now[:10]
    conn = get_conn()
    try:
        cnt = conn.execute("SELECT COUNT(*) FROM issues WHERE date = ?", (date_part,)).fetchone()[0] + 1
        iid = f"{date_part}-{cnt:03d}"
        while conn.execute("SELECT 1 FROM issues WHERE id = ?", (iid,)).fetchone():
            cnt += 1
            iid = f"{date_part}-{cnt:03d}"
        conn.execute(
            """
            INSERT INTO issues
            (id, title, date, status, stage, server, receipt_id, tags_json, summary, source_file, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'xforge_db', ?, ?)
            """,
            (
                iid, body.title.strip(), date_part, body.status, body.stage.strip(),
                body.server.strip(), body.receipt_id.strip(),
                json.dumps(body.tags, ensure_ascii=False), body.summary.strip(), now, now,
            ),
        )
        conn.commit()
        return _row_to_issue(conn.execute("SELECT * FROM issues WHERE id = ?", (iid,)).fetchone())
    finally:
        conn.close()


@app.put("/api/issues/{issue_id}")
def update_issue(issue_id: str, body: IssueUpdate) -> dict[str, Any]:
    conn = get_conn()
    try:
        existing = conn.execute("SELECT * FROM issues WHERE id = ?", (issue_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="未找到目标问题单")
        updates = body.model_dump(exclude_none=True)
        if "tags" in updates:
            updates["tags_json"] = json.dumps(updates.pop("tags"), ensure_ascii=False)
        if not updates:
            return _row_to_issue(existing)
        updates["updated_at"] = utc_now()
        cols = ", ".join(f"{k} = ?" for k in updates.keys())
        conn.execute(f"UPDATE issues SET {cols} WHERE id = ?", (*updates.values(), issue_id))
        conn.commit()
        return _row_to_issue(conn.execute("SELECT * FROM issues WHERE id = ?", (issue_id,)).fetchone())
    finally:
        conn.close()


@app.delete("/api/issues/{issue_id}")
def delete_issue(issue_id: str) -> dict[str, Any]:
    conn = get_conn()
    try:
        cur = conn.execute("DELETE FROM issues WHERE id = ?", (issue_id,))
        conn.commit()
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="未找到目标问题单")
        return {"deleted": True, "id": issue_id}
    finally:
        conn.close()


# ── Real Sandbox OpenAI Proxy (avoids browser CORS) ──

@app.post("/api/sandbox/chat")
async def proxy_sandbox_chat(body: SandboxChatRequest) -> dict[str, Any]:
    url = f"{body.endpoint.rstrip('/')}/chat/completions"
    headers = {"Content-Type": "application/json"}
    if body.api_key:
        headers["Authorization"] = f"Bearer {body.api_key}"
    t0 = time.perf_counter()
    try:
        async with httpx.AsyncClient(timeout=60.0) as client:
            resp = await client.post(
                url,
                headers=headers,
                json={
                    "model": body.model,
                    "messages": [{"role": "user", "content": body.prompt}],
                    "temperature": 0,
                    "max_tokens": body.max_tokens,
                    "stream": False,
                },
            )
        ms = int((time.perf_counter() - t0) * 1000)
        if resp.status_code >= 400:
            raise HTTPException(status_code=502, detail=f"沙箱返回 HTTP {resp.status_code}: {resp.text[:260]}")
        data = resp.json()
        content = data.get("choices", [{}])[0].get("message", {}).get("content", "")
        return {"ok": True, "elapsedMs": ms, "content": content, "usage": data.get("usage")}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"无法连接沙箱端点 {url}: {exc}") from exc


# ── Component Versions (XEngine / Evolith / Evalith) & Base Images CRUD ──

@app.post("/api/components")
def create_component_version(body: ComponentVersionCreate) -> dict[str, Any]:
    now = utc_now()
    cid = _new_id("ver")
    sha = ""
    resolved_at = None
    if body.auto_resolve:
        ok, found_sha, _ = resolve_git_ref(body.repo_url, body.git_ref, timeout_s=10)
        if ok and found_sha:
            sha = found_sha
            resolved_at = now
    conn = get_conn()
    try:
        if body.is_default:
            conn.execute("UPDATE component_versions SET is_default = 0 WHERE component = ?", (body.component,))
        conn.execute(
            """
            INSERT INTO component_versions
            (id, component, name, repo_url, git_ref, resolved_sha, resolved_at, is_default, notes, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (cid, body.component, body.name.strip(), body.repo_url.strip(), body.git_ref.strip(), sha, resolved_at, 1 if body.is_default else 0, body.notes.strip(), now, now),
        )
        conn.commit()
        return _row_to_component_version(conn.execute("SELECT * FROM component_versions WHERE id = ?", (cid,)).fetchone())
    except sqlite3.IntegrityError as exc:
        raise HTTPException(status_code=409, detail=f"同组件下已存在相同版本别名：{body.name}") from exc
    finally:
        conn.close()


@app.put("/api/components/{ver_id}")
def update_component_version(ver_id: str, body: ComponentVersionUpdate) -> dict[str, Any]:
    conn = get_conn()
    try:
        existing = conn.execute("SELECT * FROM component_versions WHERE id = ?", (ver_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="未找到组件版本")
        updates = body.model_dump(exclude_none=True)
        if updates.get("is_default"):
            conn.execute("UPDATE component_versions SET is_default = 0 WHERE component = ?", (existing["component"],))
        if "is_default" in updates:
            updates["is_default"] = 1 if updates["is_default"] else 0
        if not updates:
            return _row_to_component_version(existing)
        updates["updated_at"] = utc_now()
        cols = ", ".join(f"{k} = ?" for k in updates.keys())
        conn.execute(f"UPDATE component_versions SET {cols} WHERE id = ?", (*updates.values(), ver_id))
        conn.commit()
        return _row_to_component_version(conn.execute("SELECT * FROM component_versions WHERE id = ?", (ver_id,)).fetchone())
    except sqlite3.IntegrityError as exc:
        raise HTTPException(status_code=409, detail="同组件下版本别名冲突") from exc
    finally:
        conn.close()


@app.delete("/api/components/{ver_id}")
def delete_component_version(ver_id: str) -> dict[str, Any]:
    conn = get_conn()
    try:
        cur = conn.execute("DELETE FROM component_versions WHERE id = ?", (ver_id,))
        conn.commit()
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="未找到组件版本")
        return {"deleted": True, "id": ver_id}
    finally:
        conn.close()


@app.post("/api/components/{ver_id}/resolve")
def api_resolve_component(ver_id: str) -> dict[str, Any]:
    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM component_versions WHERE id = ?", (ver_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="未找到组件版本")
        ok, sha, err = resolve_git_ref(row["repo_url"], row["git_ref"], timeout_s=15)
        if not ok or not sha:
            return {"ok": False, "error": err, "version": _row_to_component_version(row)}
        now = utc_now()
        conn.execute(
            "UPDATE component_versions SET resolved_sha = ?, resolved_at = ?, updated_at = ? WHERE id = ?",
            (sha, now, now, ver_id),
        )
        conn.commit()
        updated = conn.execute("SELECT * FROM component_versions WHERE id = ?", (ver_id,)).fetchone()
        return {"ok": True, "sha": sha, "version": _row_to_component_version(updated)}
    finally:
        conn.close()


@app.post("/api/images")
def create_base_image(body: BaseImageCreate) -> dict[str, Any]:
    now = utc_now()
    iid = _new_id("img")
    conn = get_conn()
    try:
        if body.is_default:
            conn.execute("UPDATE base_images SET is_default = 0 WHERE backend = ?", (body.backend,))
        conn.execute(
            """
            INSERT INTO base_images
            (id, name, image_uri, backend, image_role, is_default, notes, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (iid, body.name.strip(), body.image_uri.strip(), body.backend, body.image_role, 1 if body.is_default else 0, body.notes.strip(), now, now),
        )
        conn.commit()
        return _row_to_base_image(conn.execute("SELECT * FROM base_images WHERE id = ?", (iid,)).fetchone())
    except sqlite3.IntegrityError as exc:
        raise HTTPException(status_code=409, detail=f"基础镜像名称已存在：{body.name}") from exc
    finally:
        conn.close()


@app.put("/api/images/{img_id}")
def update_base_image(img_id: str, body: BaseImageUpdate) -> dict[str, Any]:
    conn = get_conn()
    try:
        existing = conn.execute("SELECT * FROM base_images WHERE id = ?", (img_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="未找到基础镜像")
        updates = body.model_dump(exclude_none=True)
        if updates.get("is_default"):
            conn.execute("UPDATE base_images SET is_default = 0 WHERE backend = ?", (updates.get("backend") or existing["backend"],))
        if "is_default" in updates:
            updates["is_default"] = 1 if updates["is_default"] else 0
        if not updates:
            return _row_to_base_image(existing)
        updates["updated_at"] = utc_now()
        cols = ", ".join(f"{k} = ?" for k in updates.keys())
        conn.execute(f"UPDATE base_images SET {cols} WHERE id = ?", (*updates.values(), img_id))
        conn.commit()
        return _row_to_base_image(conn.execute("SELECT * FROM base_images WHERE id = ?", (img_id,)).fetchone())
    finally:
        conn.close()


@app.delete("/api/images/{img_id}")
def delete_base_image(img_id: str) -> dict[str, Any]:
    conn = get_conn()
    try:
        cur = conn.execute("DELETE FROM base_images WHERE id = ?", (img_id,))
        conn.commit()
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="未找到基础镜像")
        return {"deleted": True, "id": img_id}
    finally:
        conn.close()


@app.post("/api/images/check-on-machine")
def api_check_images_on_machine(body: CheckImagesRequest) -> dict[str, Any]:
    conn = get_conn()
    try:
        m = conn.execute("SELECT * FROM machines WHERE id = ?", (body.machine_id,)).fetchone()
        if not m:
            raise HTTPException(status_code=404, detail="目标算力机器不存在")
        imgs = [r["image_uri"] for r in conn.execute("SELECT image_uri FROM base_images").fetchall()]
        ok, res, err = check_docker_images_on_machine(dict(m), imgs)
        if not ok:
            raise HTTPException(status_code=400, detail=err)
        return res
    finally:
        conn.close()


@app.post("/api/machines/{machine_id}/scan-images")
def api_scan_images_on_machine(machine_id: str) -> dict[str, Any]:
    conn = get_conn()
    try:
        m = conn.execute("SELECT * FROM machines WHERE id = ?", (machine_id,)).fetchone()
        if not m:
            raise HTTPException(status_code=404, detail="目标算力机器不存在")
        ok, items, err = list_docker_images_on_machine(dict(m))
        if not ok:
            raise HTTPException(status_code=400, detail=err)
        return {"machineId": machine_id, "items": items}
    finally:
        conn.close()


# ── Pipeline Tasks Execution & Live Logs ──

@app.get("/api/tasks/{task_id}")
def get_pipeline_task(task_id: str) -> dict[str, Any]:
    conn = get_conn()
    try:
        row = conn.execute(
            """
            SELECT t.*, m.name AS machine_name, m.backend AS machine_backend,
                   w.name AS weight_name, w.path AS weight_path,
                   bi.name AS base_image_name, bi.image_uri AS base_image_uri
            FROM pipeline_tasks t
            LEFT JOIN machines m ON m.id = t.machine_id
            LEFT JOIN model_weights w ON w.id = t.weight_id
            LEFT JOIN base_images bi ON bi.id = t.base_image_id
            WHERE t.id = ?
            """,
            (task_id,),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="未找到流水线任务")
        return _row_to_task(row)
    finally:
        conn.close()


@app.post("/api/tasks")
def create_pipeline_task(body: PipelineTaskCreate) -> dict[str, Any]:
    now = utc_now()
    tid = _new_id("task")
    conn = get_conn()
    try:
        m = conn.execute("SELECT * FROM machines WHERE id = ?", (body.machine_id,)).fetchone()
        if not m:
            raise HTTPException(status_code=404, detail="目标算力机器不存在")
        if m["auth_status"] == "forbidden":
            raise HTTPException(status_code=400, detail="目标算力机器授权状态为「禁止使用」，拒绝创建任务")
        w = conn.execute("SELECT * FROM model_weights WHERE id = ?", (body.weight_id,)).fetchone()
        if not w:
            raise HTTPException(status_code=404, detail="目标模型权重不存在")
        conn.execute(
            """
            INSERT INTO pipeline_tasks
            (id, name, task_mode, machine_id, gpu_indices, weight_id, base_image_id,
             xengine_version_id, evolith_version_id, evalith_version_id, baseline_receipt_id,
             sandbox_endpoint, status, current_step, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', '已入队，准备启动', ?, ?)
            """,
            (
                tid, body.name.strip(), body.task_mode, body.machine_id, body.gpu_indices.strip() or "0",
                body.weight_id, body.base_image_id or None,
                body.xengine_version_id or None, body.evolith_version_id or None, body.evalith_version_id or None,
                body.baseline_receipt_id or None, body.sandbox_endpoint.strip(), now, now,
            ),
        )
        conn.commit()
    finally:
        conn.close()

    start_pipeline_task(tid)
    return get_pipeline_task(tid)


@app.post("/api/tasks/{task_id}/cancel")
def api_cancel_task(task_id: str) -> dict[str, Any]:
    cancel_pipeline_task(task_id)
    return get_pipeline_task(task_id)


@app.delete("/api/tasks/{task_id}")
def delete_pipeline_task(task_id: str) -> dict[str, Any]:
    conn = get_conn()
    try:
        cur = conn.execute("DELETE FROM pipeline_tasks WHERE id = ?", (task_id,))
        conn.commit()
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="未找到流水线任务")
        return {"deleted": True, "id": task_id}
    finally:
        conn.close()


# ── Static Frontend Hosting ──

app.mount("/src", StaticFiles(directory=str(REPO_ROOT / "src")), name="src")


@app.get("/")
def serve_index() -> FileResponse:
    return FileResponse(str(REPO_ROOT / "index.html"))
