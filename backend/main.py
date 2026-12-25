"""XForge Phase 1 FastAPI Backend — Real SQLite CRUD + SSH/Local Probing + Weight Inspection + AI Config."""
from __future__ import annotations

import json
import queue
import re
import sqlite3
import threading
import time
import uuid
from pathlib import Path
from typing import Any

import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, PlainTextResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .agent_events import (
    cancel_agent_run,
    list_events,
    pause_agent_run,
    steer_agent_run,
    subscribe as subscribe_agent_events,
    unsubscribe as unsubscribe_agent_events,
)
from .agent_runtime import merge_runtime_config
from .opencode_executor import detect_opencode_binary
from .ai_tester import BUILTIN_PROVIDER_PRESETS, discover_provider_models, test_ai_model, test_ai_provider
from .campaigns import compute_roofline, parse_tester_report_text
from .day0_agent import (
    DEFAULT_DAY0_SYSTEM_PROMPT,
    DEFAULT_DAY0_USER_PROMPT_TEMPLATE,
    build_rendered_day0_prompt,
    get_day0_prompt_template,
    resume_day0_run,
    row_to_day0_run,
    save_day0_prompt_template,
    trigger_day0_run,
)
from .db import REPO_ROOT, get_conn, get_db_path, init_db, mask_secret, utc_now
from .local_catalog import (
    _COMP_CACHE_DIRNAME,
    compute_asset_readiness,
    get_builtin_root,
    load_cached_local_catalog,
    refresh_local_catalog,
    scan_and_register_builtin_versions,
)
from .evolution import (
    create_offline_export_bundle,
    get_exports_root,
    init_evolution_workspace,
    inspect_git_repo,
    push_evolution_branch_online,
)
from .offline import (
    check_machine_offline_readiness,
    deploy_offline_env_to_machine,
    get_artifacts_root,
    inspect_local_component_artifact,
    inspect_offline_env,
    inspect_remote_component_path,
    load_docker_image_tar_on_machine,
)
from .prober import inspect_weight, probe_machine, probe_machine_storage, scan_weights_on_machine
from .release import map_publish_backend, start_release_job
from .runner import cancel_pipeline_task, start_pipeline_task
from .sandbox import (
    BUILTIN_EVALITH_SUITES,
    _ensure_controller_repo_commit,
    check_sandbox_health,
    compute_expiry_utc,
    get_sandbox_logs,
    get_work_root,
    normalize_openai_origin,
    proxy_chat_via_machine,
    reap_expired_sandboxes,
    sanitize_slug,
    start_managed_sandbox,
    stop_managed_sandbox,
    sync_component_version,
)
from .versions import check_docker_images_on_machine, list_docker_images_on_machine, resolve_git_ref

app = FastAPI(title="XForge API", version="0.3.0")
_REAPER_STARTED = False


def _sandbox_reaper_loop() -> None:
    while True:
        time.sleep(300)
        try:
            reap_expired_sandboxes()
        except Exception:
            pass


@app.middleware("http")
async def _no_cache_frontend(request, call_next):
    resp = await call_next(request)
    if request.url.path == "/" or request.url.path.startswith("/src/"):
        resp.headers["Cache-Control"] = "no-cache"
    return resp


@app.on_event("startup")
def _on_startup() -> None:
    global _REAPER_STARTED
    init_db()
    # Auto-import built-in environment packages once when present under <data>/builtin
    try:
        broot = get_builtin_root()
        if any(broot.iterdir()):
            conn = get_conn()
            try:
                already = conn.execute("SELECT value FROM app_meta WHERE key = 'builtin_auto_imported_v1'").fetchone()
                if not already:
                    res = scan_and_register_builtin_versions(conn, promote_builtin_default=True, ensure_default_offline_env=True)
                    if res.get("found"):
                        conn.execute(
                            "INSERT OR REPLACE INTO app_meta (key, value, updated_at) VALUES ('builtin_auto_imported_v1', '1', ?)",
                            (utc_now(),),
                        )
                        conn.commit()
            finally:
                conn.close()
    except Exception:
        pass
    if not _REAPER_STARTED:
        _REAPER_STARTED = True
        threading.Thread(target=_sandbox_reaper_loop, daemon=True).start()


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
    raw_json = d.pop("raw_receipt_json", "") or ""
    logprob_ref = d.pop("logprob_ref_json", "") or ""
    return {
        **payload,
        "id": d["id"],
        "schema": d["schema_version"],
        "isAgentBaseline": bool(d["is_agent_baseline"]),
        "hasRawReceipt": bool(raw_json.strip().startswith("{")),
        "hasLogprobRef": bool(logprob_ref.strip().startswith("{")),
        "taskId": d.get("task_id") or payload.get("taskId") or "",
        "phaseTag": d.get("phase_tag") or payload.get("phaseTag") or "",
        "incumbentReceiptId": d.get("incumbent_receipt_id") or payload.get("incumbentReceiptId") or "",
        "verdictStatus": d.get("verdict_status") or payload.get("verdictStatus") or "",
        "weightedTpsGainPct": d.get("weighted_tps_gain_pct") if d.get("weighted_tps_gain_pct") is not None else payload.get("weightedTpsGainPct"),
        "markdownReport": d.get("markdown_report") or payload.get("markdownReport") or "",
        "sandboxId": d.get("sandbox_id") or payload.get("sandboxId") or "",
        "campaignId": d.get("campaign_id") or "",
        "roundId": d.get("round_id") or "",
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
    d["launch_config"] = json.loads(d.pop("launch_config_json", None) or "{}")
    d["auto_create_sandbox"] = bool(d.get("auto_create_sandbox", 1))
    d["keep_sandbox_for_review"] = bool(d.get("keep_sandbox_for_review", 1))
    d["enable_greedy_probe"] = bool(d.get("enable_greedy_probe", 0))
    d["enable_logprob_probe"] = bool(d.get("enable_logprob_probe", 0))
    d["only_preflight"] = bool(d.get("only_preflight", 0))
    return d


def _load_campaigns(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    rows = conn.execute(
        """
        SELECT c.*, m.name AS machine_name, m.backend AS machine_backend,
               w.name AS weight_name, w.path AS weight_path
        FROM optimization_campaigns c
        LEFT JOIN machines m ON m.id = c.machine_id
        LEFT JOIN model_weights w ON w.id = c.weight_id
        ORDER BY CASE WHEN c.status = 'active' THEN 0 ELSE 1 END, c.updated_at DESC
        """
    ).fetchall()
    out: list[dict[str, Any]] = []
    for r in rows:
        d = dict(r)
        competitors = json.loads(d.pop("competitor_baselines_json", "[]") or "[]")
        d["competitor_baselines"] = competitors
        d["offload_config"] = json.loads(d.pop("offload_config_json", "{}") or "{}")
        d["sizing_config"] = json.loads(d.pop("sizing_config_json", "{}") or "{}")
        rounds = []
        for rr in conn.execute(
            "SELECT * FROM campaign_rounds WHERE campaign_id = ? ORDER BY round_no ASC, created_at ASC",
            (d["id"],),
        ).fetchall():
            rd = dict(rr)
            rd["metrics_snapshot"] = json.loads(rd.pop("metrics_snapshot_json", "{}") or "{}")
            # 1:N aggregation of all pipeline_tasks belonging to this round
            rt_rows = conn.execute(
                """
                SELECT id, name, task_mode, status, current_step, verdict_status,
                       result_receipt_id, sandbox_id, created_at, updated_at
                FROM pipeline_tasks
                WHERE round_id = ? OR (id = ? AND ? != '')
                ORDER BY created_at DESC
                """,
                (rd["id"], rd.get("task_id") or "", rd.get("task_id") or ""),
            ).fetchall()
            rd["tasks"] = [dict(x) for x in rt_rows]
            rd["tasks_count"] = len(rd["tasks"])
            rounds.append(rd)
        d["rounds"] = rounds

        # Recompute live roofline so hardware/weight/receipt changes are always reflected accurately
        m_row = conn.execute("SELECT * FROM machines WHERE id = ?", (d["machine_id"],)).fetchone()
        w_row = conn.execute("SELECT * FROM model_weights WHERE id = ?", (d["weight_id"],)).fetchone()
        b_row = conn.execute("SELECT * FROM receipts WHERE id = ?", (d["baseline_receipt_id"],)).fetchone() if d.get("baseline_receipt_id") else None
        best_row = conn.execute("SELECT * FROM receipts WHERE id = ?", (d["best_receipt_id"],)).fetchone() if d.get("best_receipt_id") else None
        d.pop("roofline_json", None)
        d["roofline"] = compute_roofline(
            dict(m_row) if m_row else None,
            dict(w_row) if w_row else None,
            d,
            best_receipt=dict(best_row) if best_row else None,
            baseline_receipt=dict(b_row) if b_row else None,
            competitors=competitors,
        )
        out.append(d)
    return out


def _row_to_sandbox(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    d["launch_config"] = json.loads(d.pop("launch_config_json", None) or "{}")
    d["health_ok"] = None if d.get("health_ok") is None else bool(d["health_ok"])
    return d


def _row_to_release(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    d["locked_versions"] = json.loads(d.pop("locked_versions_json", None) or "{}")
    d["manifest"] = json.loads(d.pop("manifest_json", None) or "{}")
    d["dry_run_only"] = bool(d.get("dry_run_only", 1))
    d["privacy_ok"] = None if d.get("privacy_ok") is None else bool(d["privacy_ok"])
    return d


def _row_to_offline_env(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    d["is_default"] = bool(d.get("is_default", 0))
    return d


def _row_to_evolution_export(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    d["commits"] = json.loads(d.pop("commits_json", None) or "[]")
    d["privacy_ok"] = None if d.get("privacy_ok") is None else bool(d["privacy_ok"])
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
    work_root: str = "/data/xforge-work"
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
    work_root: str | None = None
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


class BatchImportModelsRequest(BaseModel):
    models: list[dict[str, Any]] = Field(default_factory=list)


class RoleBindingUpdate(BaseModel):
    primary_model_id: str | None = None
    fallback_model_id: str | None = None
    runtime_config: dict[str, Any] | None = None
    auto_trigger_enabled: bool | None = None


class SignoffRequest(BaseModel):
    status: str = Field(..., pattern="^(pending|approved|rejected)$")
    reviewer: str = Field(..., min_length=1, max_length=64)
    note: str = ""
    bind_baseline: bool = False
    stop_sandbox: bool = True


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
    endpoint: str = ""
    model: str = Field(..., min_length=1)
    prompt: str = Field(..., min_length=1)
    api_key: str = ""
    max_tokens: int = Field(512, ge=1, le=4096)
    sandbox_id: str | None = None
    machine_id: str | None = None


class SandboxCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    machine_id: str = Field(..., min_length=1)
    weight_id: str = Field(..., min_length=1)
    base_image_id: str = Field(..., min_length=1)
    xengine_version_id: str | None = None
    gpu_indices: str = "0"
    served_model_name: str = ""
    max_model_len: int = Field(32768, ge=1024, le=1048576)
    max_seqs: int = Field(16, ge=1, le=512)
    kv_cache_dtype: str = Field("auto", pattern="^(auto|bf16|bfloat16|fp8|fp8_e4m3)$")
    enable_prefix_caching: bool = True
    extra_args: str = ""
    auto_stop_hours: int = Field(4, ge=1, le=72)


class ReleaseCreate(BaseModel):
    tag: str = Field(..., min_length=3, max_length=64)
    name: str = ""
    receipt_id: str = Field(..., min_length=1)
    machine_id: str = Field(..., min_length=1)
    registry: str = Field("ghcr.io/eeroeternal", min_length=1, max_length=200)
    base_image_uri: str = ""
    backend: str = ""
    published_by: str = "杨家玮"
    push_now: bool = False


class ComponentVersionCreate(BaseModel):
    component: str = Field(..., pattern="^(xengine|evolith|evalith)$")
    name: str = Field(..., min_length=1, max_length=120)
    source_type: str = Field("local_path", pattern="^(offline_archive|local_path|git)$")
    repo_url: str = ""
    git_ref: str = "main"
    artifact_path: str = ""
    artifact_machine_id: str = ""
    is_default: bool = False
    notes: str = ""
    auto_resolve: bool = True


class ComponentVersionUpdate(BaseModel):
    name: str | None = None
    source_type: str | None = Field(None, pattern="^(offline_archive|local_path|git)$")
    repo_url: str | None = None
    git_ref: str | None = None
    artifact_path: str | None = None
    artifact_machine_id: str | None = None
    is_default: bool | None = None
    notes: str | None = None


class BaseImageCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=140)
    image_uri: str = Field(..., min_length=1)
    backend: str = Field("sm120", pattern="^(sm120|sail|ascend|dcu|all)$")
    image_role: str = Field("xengine_runtime", pattern="^(xengine_runtime|vllm_base|vendor_base)$")
    source_type: str = Field("manual", pattern="^(local_scan|tar_load|manual)$")
    source_tar_path: str = ""
    size_label: str = ""
    is_default: bool = False
    notes: str = ""


class BaseImageUpdate(BaseModel):
    name: str | None = None
    image_uri: str | None = None
    backend: str | None = Field(None, pattern="^(sm120|sail|ascend|dcu|all)$")
    image_role: str | None = Field(None, pattern="^(xengine_runtime|vllm_base|vendor_base)$")
    source_type: str | None = Field(None, pattern="^(local_scan|tar_load|manual)$")
    source_tar_path: str | None = None
    size_label: str | None = None
    is_default: bool | None = None
    notes: str | None = None


class CheckImagesRequest(BaseModel):
    machine_id: str = Field(..., min_length=1)


class BatchImportImagesRequest(BaseModel):
    machine_id: str = ""
    backend: str = Field("sm120", pattern="^(sm120|sail|ascend|dcu|all)$")
    image_role: str = Field("xengine_runtime", pattern="^(xengine_runtime|vllm_base|vendor_base)$")
    items: list[dict[str, Any]] = Field(default_factory=list)


class LoadDockerTarRequest(BaseModel):
    machine_id: str = Field(..., min_length=1)
    tar_path: str = Field(..., min_length=1)
    backend: str = Field("sm120", pattern="^(sm120|sail|ascend|dcu|all)$")
    image_role: str = Field("xengine_runtime", pattern="^(xengine_runtime|vllm_base|vendor_base)$")
    auto_register: bool = True
    notes: str = ""


class OfflineEnvCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=140)
    env_kind: str = Field("wheelhouse_dir", pattern="^(wheelhouse_archive|wheelhouse_dir|prebuilt_python|docker_image_python)$")
    target_component: str = Field("evalith", pattern="^(evalith|xengine_tools|general)$")
    python_version: str = "3.12"
    arch: str = "linux_x86_64"
    machine_id: str = ""
    path: str = Field(..., min_length=1)
    is_default: bool = False
    notes: str = ""
    auto_verify: bool = True


class OfflineEnvUpdate(BaseModel):
    name: str | None = None
    env_kind: str | None = Field(None, pattern="^(wheelhouse_archive|wheelhouse_dir|prebuilt_python|docker_image_python)$")
    target_component: str | None = Field(None, pattern="^(evalith|xengine_tools|general)$")
    python_version: str | None = None
    arch: str | None = None
    machine_id: str | None = None
    path: str | None = None
    is_default: bool | None = None
    notes: str | None = None


class DeployOfflineEnvRequest(BaseModel):
    machine_id: str = Field(..., min_length=1)


class InspectRepoRequest(BaseModel):
    repo_path: str = Field(..., min_length=1)
    machine_id: str = ""
    base_commit: str = ""


class InitEvolutionWorkspaceRequest(BaseModel):
    component_version_id: str = Field(..., min_length=1)
    branch_name: str = Field(..., min_length=1, max_length=80)
    machine_id: str = ""


class EvolutionExportCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=140)
    component: str = Field("xengine", pattern="^(xengine|evolith|evalith)$")
    component_version_id: str = ""
    machine_id: str = ""
    repo_path: str = Field(..., min_length=1)
    base_commit: str = ""
    export_mode: str = Field("offline_bundle", pattern="^(offline_bundle|squash_patch|online_push)$")
    receipt_id: str = ""
    remote_url: str = ""
    target_branch: str = ""
    force_ignore_privacy: bool = False
    created_by: str = "杨家玮"


class PipelineTaskCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=180)
    task_mode: str = Field(
        "onboarding_baseline",
        pattern="^(onboarding_baseline|iteration_smoke|deploy_preflight|baseline_capture|candidate_verify|preflight_only|evalith_verify|evolve_and_verify|day0_bringup)$",
    )
    machine_id: str = Field(..., min_length=1)
    gpu_indices: str = "0"
    weight_id: str = Field(..., min_length=1)
    base_image_id: str | None = None
    xengine_version_id: str | None = None
    evolith_version_id: str | None = None
    evalith_version_id: str | None = None
    baseline_receipt_id: str | None = None
    suite_id: str = "quick_smoke"
    sandbox_id: str | None = None
    sandbox_endpoint: str = ""
    auto_create_sandbox: bool = True
    keep_sandbox_for_review: bool = True
    enable_greedy_probe: bool = False
    enable_logprob_probe: bool = False
    only_preflight: bool = False
    campaign_id: str = ""
    round_id: str = ""
    round_title: str = ""
    round_hypothesis: str = ""
    round_ladder_level: str = ""
    launch_config: dict[str, Any] = Field(default_factory=dict)


class CampaignCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=180)
    trigger_source: str = Field("initial_onboarding", pattern="^(initial_onboarding|tester_report|review_rejection)$")
    machine_id: str = Field(..., min_length=1)
    weight_id: str = Field(..., min_length=1)
    base_image_id: str = ""
    xengine_version_id: str = ""
    evalith_version_id: str = ""
    evolith_version_id: str = ""
    target_gpu_count: int | None = Field(None, ge=1, le=64)
    gpu_indices: str = ""
    parallel_strategy: str | None = Field(None, pattern="^(TP|DP\\+TP|EP|PP\\+TP)$")
    target_context_len: int | None = Field(None, ge=1024, le=2097152)
    kv_pool_gb: float | None = None
    kv_cache_dtype: str | None = Field(None, pattern="^(bf16|fp16|fp8|int8|auto)$")
    external_cache_type: str = "none"
    external_cache_path: str = ""
    external_cache_gb: float | None = None
    external_cache_bw_gbps: float | None = None
    offload_config: dict[str, Any] = Field(default_factory=dict)
    sizing_config: dict[str, Any] = Field(default_factory=dict)
    target_concurrency: int | None = Field(None, ge=1, le=4096)
    slo_ttft_ms: float | None = None
    slo_tpot_ms: float | None = None
    slo_throughput_tps: float | None = None
    charter_notes: str = ""
    evo_repo_path: str = ""
    evo_branch: str = ""
    initial_report_title: str = ""
    initial_report_engine: str = ""
    initial_report_raw_text: str = ""
    initial_report_ttft_ms: float | None = None
    initial_report_tpot_ms: float | None = None
    initial_report_throughput_tps: float | None = None


class CampaignUpdate(BaseModel):
    name: str | None = None
    status: str | None = Field(None, pattern="^(active|milestone_signed|archived)$")
    target_gpu_count: int | None = None
    gpu_indices: str | None = None
    parallel_strategy: str | None = None
    target_context_len: int | None = None
    kv_pool_gb: float | None = None
    kv_cache_dtype: str | None = None
    external_cache_type: str | None = None
    external_cache_path: str | None = None
    external_cache_gb: float | None = None
    external_cache_bw_gbps: float | None = None
    offload_config: dict[str, Any] | None = None
    sizing_config: dict[str, Any] | None = None
    target_concurrency: int | None = None
    slo_ttft_ms: float | None = None
    slo_tpot_ms: float | None = None
    slo_throughput_tps: float | None = None
    charter_notes: str | None = None
    baseline_receipt_id: str | None = None
    best_receipt_id: str | None = None
    evo_repo_path: str | None = None
    evo_branch: str | None = None
    evo_base_commit: str | None = None


class CompetitorBaselineAdd(BaseModel):
    source_type: str = Field("tester_report", pattern="^(tester_report|competitor)$")
    title: str = Field(..., min_length=1, max_length=160)
    engine: str = "vLLM"
    ttft_ms: float | None = None
    tpot_ms: float | None = None
    throughput_tps: float | None = None
    apc_hit_rate: float | None = None
    context_len: int | None = None
    concurrency: int | None = None
    notes: str = ""
    raw_text: str = ""


class CampaignRoundCreate(BaseModel):
    round_type: str = Field("l1_config", pattern="^(onboarding_baseline|l1_config|l2_cache_storage|l3_kernel_runtime|l4_algorithm|day0_bringup)$")
    ladder_level: str = Field("L1", pattern="^(Baseline|L1|L2|L3|L4|Day0)$")
    title: str = Field(..., min_length=1, max_length=180)
    hypothesis: str = ""
    git_branch: str = ""
    git_commit: str = ""
    git_diff_stat: str = ""


class CampaignRoundUpdate(BaseModel):
    title: str | None = None
    hypothesis: str | None = None
    ladder_level: str | None = None
    git_branch: str | None = None
    git_commit: str | None = None
    git_diff_stat: str | None = None
    decision: str | None = Field(None, pattern="^(planned|running|awaiting_review|promoted|kept|reverted_dead_end|rejected)$")
    dead_end_reason: str | None = None


# ── Bootstrap / Health ──

@app.get("/api/health")
def api_health() -> dict[str, Any]:
    return {"ok": True, "service": "xforge-backend", "timeUtc": utc_now()}


@app.get("/api/bootstrap")
def api_bootstrap() -> dict[str, Any]:
    conn = get_conn()
    try:
        catalog = load_cached_local_catalog(conn)
        conn.commit()
        asset_readiness = compute_asset_readiness(conn, catalog)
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
        role_bindings = []
        for r in conn.execute("SELECT * FROM agent_role_bindings ORDER BY role_key").fetchall():
            rd = dict(r)
            rd["runtime_config"] = merge_runtime_config(rd.get("runtime_config_json") or "{}")
            rd["auto_trigger_enabled"] = bool(rd.get("auto_trigger_enabled", 1))
            role_bindings.append(rd)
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
        offline_envs = [
            _row_to_offline_env(r)
            for r in conn.execute(
                """
                SELECT oe.*, m.name AS machine_name
                FROM offline_envs oe
                LEFT JOIN machines m ON m.id = oe.machine_id
                ORDER BY oe.is_default DESC, oe.updated_at DESC
                """
            ).fetchall()
        ]
        evolution_exports = [
            _row_to_evolution_export(r)
            for r in conn.execute(
                """
                SELECT ex.*, m.name AS machine_name
                FROM evolution_exports ex
                LEFT JOIN machines m ON m.id = ex.machine_id
                ORDER BY ex.created_at DESC
                """
            ).fetchall()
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
        sandboxes = [
            _row_to_sandbox(r)
            for r in conn.execute(
                """
                SELECT s.*, m.name AS machine_name, m.backend AS machine_backend,
                       w.name AS weight_name, bi.name AS base_image_name
                FROM sandboxes s
                LEFT JOIN machines m ON m.id = s.machine_id
                LEFT JOIN model_weights w ON w.id = s.weight_id
                LEFT JOIN base_images bi ON bi.id = s.base_image_id
                ORDER BY CASE WHEN s.status = 'running' THEN 0 ELSE 1 END, s.created_at DESC
                """
            ).fetchall()
        ]
        releases = [
            _row_to_release(r)
            for r in conn.execute(
                """
                SELECT rel.*, m.name AS machine_name,
                       rcp.model AS receipt_model, rcp.hardware AS receipt_hardware,
                       rcp.version AS receipt_version, rcp.signoff_reviewer AS receipt_reviewer
                FROM releases rel
                LEFT JOIN machines m ON m.id = rel.machine_id
                LEFT JOIN receipts rcp ON rcp.id = rel.receipt_id
                ORDER BY rel.created_at DESC
                """
            ).fetchall()
        ]
        campaigns = _load_campaigns(conn)
        try:
            custom_suites_rows = conn.execute(
                "SELECT * FROM custom_evalith_suites ORDER BY updated_at DESC, id ASC"
            ).fetchall()
        except Exception:
            custom_suites_rows = []
        try:
            day0_runs = [
                row_to_day0_run(r)
                for r in conn.execute(
                    "SELECT * FROM day0_runs ORDER BY created_at DESC LIMIT 120"
                ).fetchall()
            ]
            day0_prompt_tpl = get_day0_prompt_template(conn)
        except Exception:
            day0_runs = []
            day0_prompt_tpl = {
                "key": "day0_runner",
                "title": "Day-0 StepRunner 自动编写提示词模板",
                "system_prompt": DEFAULT_DAY0_SYSTEM_PROMPT,
                "user_prompt_template": DEFAULT_DAY0_USER_PROMPT_TEMPLATE,
                "is_default": True,
            }
    finally:
        conn.close()

    merged_suites = _merge_evalith_suites(catalog.get("evalithSuites", []), custom_suites_rows)

    return {
        "serverTimeUtc": utc_now(),
        "machines": machines,
        "weights": weights,
        "providers": providers,
        "providerPresets": BUILTIN_PROVIDER_PRESETS,
        "aiModels": ai_models,
        "roleBindings": role_bindings,
        "componentVersions": component_versions,
        "baseImages": base_images,
        "offlineEnvs": offline_envs,
        "evolutionExports": evolution_exports,
        "campaigns": campaigns,
        "tasks": tasks,
        "day0Runs": day0_runs,
        "opencodeStatus": detect_opencode_binary(),
        "day0PromptTemplate": day0_prompt_tpl,
        "sandboxes": sandboxes,
        "releases": releases,
        "evalithSuites": merged_suites,
        "receipts": receipts,
        "issues": issues,
        "supportMatrix": catalog.get("supportMatrix", []),
        "profiles": catalog.get("profiles", []),
        "dockerfiles": catalog.get("dockerfiles", []),
        "catalogMeta": catalog.get("meta", {}),
        "catalogUpdatedAt": catalog.get("updatedAt"),
        "assetReadiness": asset_readiness,
        "builtinRoot": str(get_builtin_root()),
    }


@app.post("/api/local-catalog/refresh")
def api_refresh_local_catalog(body: dict[str, Any] | None = None) -> dict[str, Any]:
    comp = str((body or {}).get("component") or "all").strip().lower()
    if comp not in ("all", "xengine", "evolith", "evalith"):
        raise HTTPException(status_code=400, detail=f"无效组件：{comp}")
    catalog = refresh_local_catalog(component=comp)
    return {
        "ok": True,
        "component": comp,
        "supportMatrixCount": len(catalog.get("supportMatrix", [])),
        "dockerfilesCount": len(catalog.get("dockerfiles", [])),
        "profilesCount": len(catalog.get("profiles", [])),
        "evalithSuitesCount": len(catalog.get("evalithSuites", [])),
        "catalogMeta": catalog.get("meta", {}),
        "catalogUpdatedAt": catalog.get("updatedAt"),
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
             backend, hardware_summary, auth_status, work_root, notes, source_file, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'xforge_db', ?, ?)
            """,
            (
                mid, body.name.strip(), body.connection_mode, body.ssh_host.strip(), body.ssh_port,
                body.ssh_user.strip(), body.ssh_auth_type, key_path, body.ssh_password, body.backend,
                body.hardware_summary.strip(), body.auth_status, body.work_root.strip() or "/data/xforge-work",
                body.notes.strip(), now, now,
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


@app.post("/api/machines/{machine_id}/probe-storage")
def api_probe_machine_storage(machine_id: str, body: dict[str, Any] | None = None) -> dict[str, Any]:
    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM machines WHERE id = ?", (machine_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="未找到目标算力机器")
        m = dict(row)
    finally:
        conn.close()
    check_path = str((body or {}).get("check_path") or "").strip()
    ok, data, err = probe_machine_storage(m, check_path=check_path)
    return {"ok": ok, "machineId": machine_id, "machineName": m["name"], "storage": data, "error": err}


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
    conn = get_conn()
    try:
        catalog = load_cached_local_catalog(conn)
        w = conn.execute("SELECT * FROM model_weights WHERE id = ?", (weight_id,)).fetchone()
        if not w:
            raise HTTPException(status_code=404, detail="未找到目标模型权重记录")
        m = conn.execute("SELECT * FROM machines WHERE id = ?", (w["machine_id"],)).fetchone()
        if not m:
            raise HTTPException(status_code=404, detail="关联算力机器不存在")
        ok, meta, err = inspect_weight(dict(m), w["path"], catalog.get("supportMatrix", []))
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


@app.post("/api/ai/providers/{provider_id}/discover")
async def api_discover_provider_models(provider_id: str) -> dict[str, Any]:
    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM ai_providers WHERE id = ?", (provider_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="未找到目标 AI 服务商")
        provider = dict(row)
        existing_ids = {
            r["model_id"]
            for r in conn.execute("SELECT model_id FROM ai_models WHERE provider_id = ?", (provider_id,)).fetchall()
        }
    finally:
        conn.close()

    ok, latency_ms, msg, items = await discover_provider_models(provider)
    now = utc_now()
    conn = get_conn()
    try:
        conn.execute(
            "UPDATE ai_providers SET last_test_at = ?, last_test_ok = ?, last_test_msg = ?, updated_at = ? WHERE id = ?",
            (now, 1 if ok else 0, msg, now, provider_id),
        )
        conn.commit()
        updated = conn.execute("SELECT * FROM ai_providers WHERE id = ?", (provider_id,)).fetchone()
    finally:
        conn.close()

    enriched = [{**it, "alreadyImported": it["model_id"] in existing_ids} for it in items]
    return {
        "ok": ok,
        "latencyMs": latency_ms,
        "message": msg,
        "models": enriched,
        "provider": _row_to_provider(updated),
    }


@app.post("/api/ai/providers/{provider_id}/import-models")
def api_import_provider_models(provider_id: str, body: BatchImportModelsRequest) -> dict[str, Any]:
    now = utc_now()
    conn = get_conn()
    imported: list[str] = []
    skipped: list[str] = []
    try:
        p = conn.execute("SELECT * FROM ai_providers WHERE id = ?", (provider_id,)).fetchone()
        if not p:
            raise HTTPException(status_code=404, detail="未找到目标 AI 服务商")
        for item in body.models:
            mid = str(item.get("model_id") or "").strip()
            if not mid:
                continue
            exists = conn.execute(
                "SELECT 1 FROM ai_models WHERE provider_id = ? AND model_id = ?",
                (provider_id, mid),
            ).fetchone()
            if exists:
                skipped.append(mid)
                continue
            pk = _new_id("aim")
            display_name = str(item.get("display_name") or mid).strip()[:160]
            ctx_len = item.get("context_length")
            ctx_len_val = int(ctx_len) if isinstance(ctx_len, (int, float)) and ctx_len >= 512 else None
            caps = item.get("capabilities") if isinstance(item.get("capabilities"), list) else []
            conn.execute(
                """
                INSERT INTO ai_models
                (id, provider_id, model_id, display_name, context_length, capabilities_json, enabled, notes, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
                """,
                (pk, provider_id, mid, display_name, ctx_len_val, json.dumps(caps, ensure_ascii=False), "自动检测导入", now, now),
            )
            imported.append(mid)
        conn.commit()
    finally:
        conn.close()
    return {"importedCount": len(imported), "skippedCount": len(skipped), "imported": imported, "skipped": skipped}


@app.post("/api/ai/models/test-all")
async def api_test_all_ai_models() -> dict[str, Any]:
    conn = get_conn()
    try:
        rows = conn.execute(
            """
            SELECT am.*, ap.provider_type, ap.base_url, ap.api_key, ap.proxy_url, ap.timeout_s
            FROM ai_models am
            JOIN ai_providers ap ON ap.id = am.provider_id
            WHERE am.enabled = 1 AND ap.enabled = 1
            """
        ).fetchall()
        pairs = [dict(r) for r in rows]
    finally:
        conn.close()

    passed = 0
    failed = 0
    results: list[dict[str, Any]] = []
    for row in pairs:
        prov = {
            "provider_type": row["provider_type"],
            "base_url": row["base_url"],
            "api_key": row["api_key"],
            "proxy_url": row["proxy_url"],
            "timeout_s": row["timeout_s"],
        }
        ok, ms, msg = await test_ai_model(prov, row)
        now = utc_now()
        conn = get_conn()
        try:
            conn.execute(
                "UPDATE ai_models SET last_test_at = ?, last_test_ok = ?, last_test_latency_ms = ?, last_test_msg = ?, updated_at = ? WHERE id = ?",
                (now, 1 if ok else 0, ms, msg, now, row["id"]),
            )
            conn.commit()
        finally:
            conn.close()
        if ok:
            passed += 1
        else:
            failed += 1
        results.append({"id": row["id"], "model_id": row["model_id"], "ok": ok, "latencyMs": ms, "message": msg})
    return {"total": len(pairs), "passed": passed, "failed": failed, "results": results}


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
        cur_cfg = existing["runtime_config_json"] if "runtime_config_json" in existing.keys() else "{}"
        new_cfg = merge_runtime_config(cur_cfg, body.runtime_config) if body.runtime_config is not None else merge_runtime_config(cur_cfg)
        auto_trig = (
            (1 if body.auto_trigger_enabled else 0)
            if body.auto_trigger_enabled is not None
            else int(existing["auto_trigger_enabled"] if "auto_trigger_enabled" in existing.keys() else 1)
        )
        conn.execute(
            "UPDATE agent_role_bindings SET primary_model_id = ?, fallback_model_id = ?, runtime_config_json = ?, auto_trigger_enabled = ?, updated_at = ? WHERE role_key = ?",
            (body.primary_model_id or None, body.fallback_model_id or None, json.dumps(new_cfg, ensure_ascii=False), auto_trig, now, role_key),
        )
        conn.commit()
        row = dict(conn.execute("SELECT * FROM agent_role_bindings WHERE role_key = ?", (role_key,)).fetchone())
        row["runtime_config"] = merge_runtime_config(row.get("runtime_config_json") or "{}")
        row["auto_trigger_enabled"] = bool(row.get("auto_trigger_enabled", 1))
        return row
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
    raw_str = json.dumps(raw, ensure_ascii=False)
    conn = get_conn()
    try:
        conn.execute(
            """
            INSERT INTO receipts
            (id, schema_version, suite_id, receipt_kind, created_at_utc, engine, version,
             model, hardware, tp_size, gates_passed, gate_case_count, gate_passed_count,
             source_file, is_agent_baseline, signoff_status, payload_json, raw_receipt_json,
             phase_tag, imported_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'pending', ?, ?, 'imported', ?)
            ON CONFLICT(id) DO UPDATE SET
              gates_passed=excluded.gates_passed,
              gate_case_count=excluded.gate_case_count,
              gate_passed_count=excluded.gate_passed_count,
              payload_json=excluded.payload_json,
              raw_receipt_json=excluded.raw_receipt_json
            """,
            (
                rid, schema, normalized["suiteId"], normalized["receiptKind"], normalized["createdAt"],
                normalized["engine"], normalized["version"], normalized["model"], normalized["hardware"],
                normalized["tpSize"], gp, normalized["gateCaseCount"], normalized["gatePassedCount"],
                normalized["sourceFile"], json.dumps(normalized, ensure_ascii=False), raw_str, now,
            ),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM receipts WHERE id = ?", (rid,)).fetchone()
        return _row_to_receipt(row)
    finally:
        conn.close()


@app.get("/api/receipts/{receipt_id}/raw")
def download_raw_receipt(receipt_id: str) -> PlainTextResponse:
    conn = get_conn()
    try:
        row = conn.execute("SELECT raw_receipt_json, payload_json FROM receipts WHERE id = ?", (receipt_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="未找到目标验证报告")
        content = (row["raw_receipt_json"] or "").strip() or row["payload_json"]
        return PlainTextResponse(content, media_type="application/json")
    finally:
        conn.close()


@app.post("/api/receipts/{receipt_id}/signoff")
def signoff_receipt(receipt_id: str, body: SignoffRequest) -> dict[str, Any]:
    now = utc_now()
    stopped_sandbox_name = ""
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
        if existing["task_id"]:
            new_task_status = "completed" if body.status == "approved" else "failed" if body.status == "rejected" else "awaiting_review"
            new_step = "人工签核通过" if body.status == "approved" else "人工验收退回" if body.status == "rejected" else "待人工确认"
            conn.execute(
                "UPDATE pipeline_tasks SET status = ?, current_step = ?, updated_at = ? WHERE id = ?",
                (new_task_status, new_step, now, existing["task_id"]),
            )
        if existing["round_id"]:
            rd_dec = "promoted" if body.status == "approved" else ("rejected" if body.status == "rejected" else "awaiting_review")
            conn.execute(
                "UPDATE campaign_rounds SET decision = ?, dead_end_reason = CASE WHEN ? = 'rejected' AND ? != '' THEN ? ELSE dead_end_reason END, updated_at = ? WHERE id = ?",
                (rd_dec, rd_dec, body.note.strip(), body.note.strip(), now, existing["round_id"]),
            )
        if existing["campaign_id"] and body.status == "approved":
            conn.execute(
                "UPDATE optimization_campaigns SET best_receipt_id = ?, status = 'milestone_signed', updated_at = ? WHERE id = ?",
                (receipt_id, now, existing["campaign_id"]),
            )
        sb_row = None
        machine_row = None
        if body.status == "approved" and body.stop_sandbox and existing["sandbox_id"]:
            sb = conn.execute("SELECT * FROM sandboxes WHERE id = ? AND status = 'running'", (existing["sandbox_id"],)).fetchone()
            if sb:
                sb_row = dict(sb)
                m = conn.execute("SELECT * FROM machines WHERE id = ?", (sb["machine_id"],)).fetchone()
                machine_row = dict(m) if m else None
        conn.commit()
    finally:
        conn.close()

    if sb_row and machine_row:
        ok_stop, _ = stop_managed_sandbox(machine_row, sb_row)
        if ok_stop:
            stopped_sandbox_name = sb_row["container_name"]
            conn = get_conn()
            try:
                conn.execute(
                    "UPDATE sandboxes SET status = 'stopped', health_ok = 0, stopped_at = ?, updated_at = ? WHERE id = ?",
                    (utc_now(), utc_now(), sb_row["id"]),
                )
                conn.commit()
            finally:
                conn.close()

    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM receipts WHERE id = ?", (receipt_id,)).fetchone()
        res = _row_to_receipt(row)
        res["stoppedSandbox"] = stopped_sandbox_name
        return res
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


class ReceiptUpdate(BaseModel):
    engine: str | None = None
    version: str | None = None
    model: str | None = None
    hardware: str | None = None
    suite_id: str | None = None
    phase_tag: str | None = None
    campaign_id: str | None = None


@app.put("/api/receipts/{receipt_id}")
def update_receipt(receipt_id: str, body: ReceiptUpdate) -> dict[str, Any]:
    updates = body.model_dump(exclude_none=True)
    conn = get_conn()
    try:
        ex = conn.execute("SELECT id FROM receipts WHERE id = ?", (receipt_id,)).fetchone()
        if not ex:
            raise HTTPException(status_code=404, detail="未找到目标验证报告")
        if updates:
            cols = ", ".join(f"{k} = ?" for k in updates.keys())
            conn.execute(f"UPDATE receipts SET {cols} WHERE id = ?", (*updates.values(), receipt_id))
            conn.commit()
        row = conn.execute("SELECT * FROM receipts WHERE id = ?", (receipt_id,)).fetchone()
        return _row_to_receipt(row)
    finally:
        conn.close()


@app.delete("/api/receipts/{receipt_id}")
def delete_receipt(receipt_id: str) -> dict[str, Any]:
    conn = get_conn()
    try:
        ex = conn.execute("SELECT id FROM receipts WHERE id = ?", (receipt_id,)).fetchone()
        if not ex:
            raise HTTPException(status_code=404, detail="未找到目标验证报告")
        # Clear references from campaigns / rounds / tasks cleanly
        conn.execute("UPDATE optimization_campaigns SET baseline_receipt_id = '' WHERE baseline_receipt_id = ?", (receipt_id,))
        conn.execute("UPDATE optimization_campaigns SET best_receipt_id = '' WHERE best_receipt_id = ?", (receipt_id,))
        conn.execute("UPDATE campaign_rounds SET receipt_id = '' WHERE receipt_id = ?", (receipt_id,))
        conn.execute("UPDATE pipeline_tasks SET result_receipt_id = '' WHERE result_receipt_id = ?", (receipt_id,))
        conn.execute("DELETE FROM receipts WHERE id = ?", (receipt_id,))
        conn.commit()
        return {"deleted": True, "id": receipt_id}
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


# ── Real Sandbox OpenAI Proxy (supports SSH tunneling to loopback sandboxes + direct HTTP) ──

@app.post("/api/sandbox/chat")
async def proxy_sandbox_chat(body: SandboxChatRequest) -> dict[str, Any]:
    endpoint_url = (body.endpoint or "").strip()
    model_name = body.model.strip()
    machine_dict: dict[str, Any] | None = None

    conn = get_conn()
    try:
        if body.sandbox_id:
            sb = conn.execute("SELECT * FROM sandboxes WHERE id = ?", (body.sandbox_id,)).fetchone()
            if not sb:
                raise HTTPException(status_code=404, detail="关联受管沙箱不存在")
            if sb["status"] != "running":
                raise HTTPException(status_code=400, detail=f"受管沙箱 {sb['name']} 当前状态为 {sb['status']}，已停止服务。")
            endpoint_url = sb["endpoint_url"]
            model_name = model_name or sb["served_model_name"]
            m = conn.execute("SELECT * FROM machines WHERE id = ?", (sb["machine_id"],)).fetchone()
            machine_dict = dict(m) if m else None
        elif body.machine_id:
            m = conn.execute("SELECT * FROM machines WHERE id = ?", (body.machine_id,)).fetchone()
            machine_dict = dict(m) if m else None
    finally:
        conn.close()

    if not endpoint_url:
        raise HTTPException(status_code=400, detail="请先选择一个运行中的受管沙箱，或填写沙箱 Base URL")

    # Route via SSH on target machine when targeting a managed sandbox or specified SSH machine
    if machine_dict:
        ok, res, err = proxy_chat_via_machine(
            machine_dict,
            endpoint_url,
            model_name,
            body.prompt,
            max_tokens=body.max_tokens,
            api_key=body.api_key,
        )
        if not ok:
            raise HTTPException(status_code=502, detail=err)
        return {
            "ok": True,
            "viaMachine": machine_dict["name"],
            "elapsedMs": res.get("elapsedMs", 0),
            "content": res.get("reply", ""),
            "reasoning": res.get("reasoning", ""),
            "finishReason": res.get("finishReason"),
            "usage": res.get("usage"),
        }

    origin = normalize_openai_origin(endpoint_url)
    url = f"{origin}/v1/chat/completions"
    headers = {"Content-Type": "application/json"}
    if body.api_key:
        headers["Authorization"] = f"Bearer {body.api_key}"
    t0 = time.perf_counter()
    try:
        async with httpx.AsyncClient(timeout=90.0) as client:
            resp = await client.post(
                url,
                headers=headers,
                json={
                    "model": model_name,
                    "messages": [{"role": "user", "content": body.prompt}],
                    "temperature": 0.2,
                    "max_tokens": body.max_tokens,
                    "stream": False,
                },
            )
        ms = int((time.perf_counter() - t0) * 1000)
        if resp.status_code >= 400:
            raise HTTPException(status_code=502, detail=f"沙箱返回 HTTP {resp.status_code}: {resp.text[:260]}")
        data = resp.json()
        msg = data.get("choices", [{}])[0].get("message", {})
        return {
            "ok": True,
            "elapsedMs": ms,
            "content": msg.get("content", ""),
            "reasoning": msg.get("reasoning_content", ""),
            "usage": data.get("usage"),
        }
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"无法连接沙箱端点 {url}: {exc}") from exc


# ── Managed Sandboxes Lifecycle API ──

def _get_sandbox_joined(sandbox_id: str) -> dict[str, Any]:
    conn = get_conn()
    try:
        row = conn.execute(
            """
            SELECT s.*, m.name AS machine_name, m.backend AS machine_backend,
                   w.name AS weight_name, bi.name AS base_image_name
            FROM sandboxes s
            LEFT JOIN machines m ON m.id = s.machine_id
            LEFT JOIN model_weights w ON w.id = s.weight_id
            LEFT JOIN base_images bi ON bi.id = s.base_image_id
            WHERE s.id = ?
            """,
            (sandbox_id,),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="未找到受管沙箱记录")
        return _row_to_sandbox(row)
    finally:
        conn.close()


@app.post("/api/sandboxes")
def create_managed_sandbox_api(body: SandboxCreate) -> dict[str, Any]:
    conn = get_conn()
    try:
        m = conn.execute("SELECT * FROM machines WHERE id = ?", (body.machine_id,)).fetchone()
        if not m:
            raise HTTPException(status_code=404, detail="算力机器不存在")
        if m["auth_status"] == "forbidden":
            raise HTTPException(status_code=400, detail="该算力机器授权状态为「禁止使用」")
        w = conn.execute("SELECT * FROM model_weights WHERE id = ?", (body.weight_id,)).fetchone()
        if not w:
            raise HTTPException(status_code=404, detail="模型权重不存在")
        bi = conn.execute("SELECT * FROM base_images WHERE id = ?", (body.base_image_id,)).fetchone()
        if not bi:
            raise HTTPException(status_code=404, detail="基础镜像不存在")
        xe = None
        if body.xengine_version_id:
            xe = conn.execute("SELECT * FROM component_versions WHERE id = ?", (body.xengine_version_id,)).fetchone()
        machine_d, weight_d, bi_d = dict(m), dict(w), dict(bi)
        xe_d = dict(xe) if xe else None
    finally:
        conn.close()

    sb_id = _new_id("sbx")
    xengine_dir = None
    xengine_sha = ""
    run_dir = f"{get_work_root(machine_d)}/sandboxes/{sb_id}"
    if xe_d:
        if (xe_d.get("source_type") or "git") == "git":
            ok_r, sha, _ = resolve_git_ref(xe_d["repo_url"], xe_d["git_ref"], timeout_s=12)
            xengine_sha = sha if (ok_r and sha) else (xe_d.get("resolved_sha") or "")
        else:
            xengine_sha = xe_d.get("resolved_sha") or (xe_d.get("sha256") or "")[:40]
        ok_s, xengine_dir, err_s = sync_component_version(
            machine_d, xe_d, run_dir, locked_sha=xengine_sha
        )
        if not ok_s:
            raise HTTPException(status_code=400, detail=err_s)

    launch_cfg = {
        "max_model_len": body.max_model_len,
        "max_seqs": body.max_seqs,
        "kv_cache_dtype": body.kv_cache_dtype,
        "enable_prefix_caching": body.enable_prefix_caching,
        "extra_args": body.extra_args,
        "auto_stop_hours": body.auto_stop_hours,
    }
    ok_sb, info, err_sb = start_managed_sandbox(
        sandbox_id=sb_id,
        machine=machine_d,
        weight=weight_d,
        base_image=bi_d,
        xengine_checkout_dir=xengine_dir,
        gpu_indices=body.gpu_indices,
        served_model_name=body.served_model_name or sanitize_slug(weight_d["name"]),
        launch_config=launch_cfg,
    )
    if not ok_sb:
        raise HTTPException(status_code=400, detail=err_sb)

    now = utc_now()
    conn = get_conn()
    try:
        conn.execute(
            """
            INSERT INTO sandboxes
            (id, name, machine_id, weight_id, base_image_id, xengine_version_id, xengine_sha,
             gpu_indices, serve_port, served_model_name, container_name, container_id,
             endpoint_url, work_dir, launch_config_json, status, health_ok, last_health_at,
             auto_stop_hours, expires_at, started_at, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', 1, ?, ?, ?, ?, ?, ?)
            """,
            (
                sb_id, body.name.strip(), body.machine_id, body.weight_id, body.base_image_id,
                body.xengine_version_id, xengine_sha, body.gpu_indices, info["serve_port"],
                info["served_model_name"], info["container_name"], info["container_id"],
                info["endpoint_url"], run_dir, json.dumps(launch_cfg, ensure_ascii=False),
                now, body.auto_stop_hours, compute_expiry_utc(body.auto_stop_hours), now, now, now,
            ),
        )
        conn.commit()
    finally:
        conn.close()
    return _get_sandbox_joined(sb_id)


@app.post("/api/sandboxes/{sandbox_id}/health")
def api_check_sandbox_health(sandbox_id: str) -> dict[str, Any]:
    conn = get_conn()
    try:
        sb = conn.execute("SELECT * FROM sandboxes WHERE id = ?", (sandbox_id,)).fetchone()
        if not sb:
            raise HTTPException(status_code=404, detail="受管沙箱不存在")
        m = conn.execute("SELECT * FROM machines WHERE id = ?", (sb["machine_id"],)).fetchone()
        sb_d, m_d = dict(sb), dict(m)
    finally:
        conn.close()

    ok, detail, err = check_sandbox_health(m_d, sb_d)
    now = utc_now()
    new_status = "running" if ok else ("stopped" if detail.get("container_state") in ("gone", "exited", "dead") else "error")
    conn = get_conn()
    try:
        conn.execute(
            "UPDATE sandboxes SET status = ?, health_ok = ?, last_health_at = ?, error_message = ?, updated_at = ? WHERE id = ?",
            (new_status, 1 if ok else 0, now, err, now, sandbox_id),
        )
        conn.commit()
    finally:
        conn.close()
    return {"ok": ok, "detail": detail, "error": err, "sandbox": _get_sandbox_joined(sandbox_id)}


@app.get("/api/sandboxes/{sandbox_id}/logs")
def api_get_sandbox_logs(sandbox_id: str, tail: int = 160) -> dict[str, Any]:
    conn = get_conn()
    try:
        sb = conn.execute("SELECT * FROM sandboxes WHERE id = ?", (sandbox_id,)).fetchone()
        if not sb:
            raise HTTPException(status_code=404, detail="受管沙箱不存在")
        m = conn.execute("SELECT * FROM machines WHERE id = ?", (sb["machine_id"],)).fetchone()
        sb_d, m_d = dict(sb), dict(m)
    finally:
        conn.close()
    ok, logs, err = get_sandbox_logs(m_d, sb_d, tail=tail)
    return {"ok": ok, "logs": logs, "error": err}


@app.post("/api/sandboxes/{sandbox_id}/stop")
def api_stop_sandbox(sandbox_id: str) -> dict[str, Any]:
    conn = get_conn()
    try:
        sb = conn.execute("SELECT * FROM sandboxes WHERE id = ?", (sandbox_id,)).fetchone()
        if not sb:
            raise HTTPException(status_code=404, detail="受管沙箱不存在")
        m = conn.execute("SELECT * FROM machines WHERE id = ?", (sb["machine_id"],)).fetchone()
        sb_d, m_d = dict(sb), dict(m)
    finally:
        conn.close()

    ok, err = stop_managed_sandbox(m_d, sb_d)
    if not ok:
        raise HTTPException(status_code=400, detail=err)
    now = utc_now()
    conn = get_conn()
    try:
        conn.execute(
            "UPDATE sandboxes SET status = 'stopped', health_ok = 0, stopped_at = ?, updated_at = ? WHERE id = ?",
            (now, now, sandbox_id),
        )
        conn.commit()
    finally:
        conn.close()
    return _get_sandbox_joined(sandbox_id)


@app.delete("/api/sandboxes/{sandbox_id}")
def api_delete_sandbox(sandbox_id: str) -> dict[str, Any]:
    conn = get_conn()
    try:
        sb = conn.execute("SELECT * FROM sandboxes WHERE id = ?", (sandbox_id,)).fetchone()
        if not sb:
            raise HTTPException(status_code=404, detail="受管沙箱不存在")
        m = conn.execute("SELECT * FROM machines WHERE id = ?", (sb["machine_id"],)).fetchone()
        sb_d, m_d = dict(sb), dict(m) if m else None
    finally:
        conn.close()

    if m_d and sb_d.get("status") in ("running", "starting"):
        stop_managed_sandbox(m_d, sb_d)
    conn = get_conn()
    try:
        conn.execute("DELETE FROM sandboxes WHERE id = ?", (sandbox_id,))
        conn.commit()
        return {"deleted": True, "id": sandbox_id}
    finally:
        conn.close()


# ── Releases (Fail-Closed Image Build & Deployment Bundle) ──

def _get_release_joined(release_id: str) -> dict[str, Any]:
    conn = get_conn()
    try:
        row = conn.execute(
            """
            SELECT rel.*, m.name AS machine_name,
                   rcp.model AS receipt_model, rcp.hardware AS receipt_hardware,
                   rcp.version AS receipt_version, rcp.signoff_reviewer AS receipt_reviewer
            FROM releases rel
            LEFT JOIN machines m ON m.id = rel.machine_id
            LEFT JOIN receipts rcp ON rcp.id = rel.receipt_id
            WHERE rel.id = ?
            """,
            (release_id,),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="未找到镜像发布记录")
        return _row_to_release(row)
    finally:
        conn.close()


@app.post("/api/releases")
def create_release_api(body: ReleaseCreate) -> dict[str, Any]:
    now = utc_now()
    rel_id = _new_id("rel")
    conn = get_conn()
    try:
        rcp = conn.execute("SELECT * FROM receipts WHERE id = ?", (body.receipt_id,)).fetchone()
        if not rcp:
            raise HTTPException(status_code=404, detail="关联验证报告不存在")
        if rcp["signoff_status"] != "approved":
            raise HTTPException(status_code=400, detail="强门禁拦截：仅允许基于「人工已签核通过」的验证报告发起镜像交付。")
        if rcp["gates_passed"] != 1:
            raise HTTPException(status_code=400, detail="强门禁拦截：该报告 Evalith 门控未通过，禁止进入交付中心。")
        m = conn.execute("SELECT * FROM machines WHERE id = ?", (body.machine_id,)).fetchone()
        if not m:
            raise HTTPException(status_code=404, detail="构建算力机不存在")
        if m["auth_status"] == "forbidden":
            raise HTTPException(status_code=400, detail="构建机授权状态为禁止使用")

        payload = json.loads(rcp["payload_json"] or "{}")
        locked = payload.get("lockedVersions") or {}
        pub_backend = map_publish_backend(body.backend or m["backend"])
        base_uri = body.base_image_uri.strip()
        if not base_uri and pub_backend in ("sm120", "ascend"):
            bi = conn.execute(
                "SELECT image_uri FROM base_images WHERE backend = ? ORDER BY is_default DESC LIMIT 1",
                (m["backend"],),
            ).fetchone()
            if bi:
                base_uri = bi["image_uri"]

        conn.execute(
            """
            INSERT INTO releases
            (id, tag, name, backend, machine_id, receipt_id, task_id, base_image_uri, registry,
             locked_versions_json, dry_run_only, status, published_by, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?)
            """,
            (
                rel_id, body.tag.strip(), (body.name or f"{rcp['model']} · {body.tag}").strip(),
                pub_backend, body.machine_id, body.receipt_id, rcp["task_id"] or "",
                base_uri, body.registry.strip(), json.dumps(locked, ensure_ascii=False),
                0 if body.push_now else 1, body.published_by.strip(), now, now,
            ),
        )
        conn.commit()
    except sqlite3.IntegrityError as exc:
        raise HTTPException(status_code=409, detail=f"发布标签 {body.tag} 已存在，请使用新的不可变语义化版本 Tag（如 v1.7.5）") from exc
    finally:
        conn.close()

    start_release_job(rel_id, push_mode=body.push_now)
    return _get_release_joined(rel_id)


@app.post("/api/releases/{release_id}/publish")
def api_publish_release_now(release_id: str) -> dict[str, Any]:
    conn = get_conn()
    try:
        rel = conn.execute("SELECT * FROM releases WHERE id = ?", (release_id,)).fetchone()
        if not rel:
            raise HTTPException(status_code=404, detail="未找到镜像发布记录")
        if rel["status"] == "building":
            raise HTTPException(status_code=400, detail="该发布任务正在构建中")
        conn.execute("UPDATE releases SET dry_run_only = 0, status = 'queued', updated_at = ? WHERE id = ?", (utc_now(), release_id))
        conn.commit()
    finally:
        conn.close()
    start_release_job(release_id, push_mode=True)
    return _get_release_joined(release_id)


@app.delete("/api/releases/{release_id}")
def api_delete_release(release_id: str) -> dict[str, Any]:
    conn = get_conn()
    try:
        cur = conn.execute("DELETE FROM releases WHERE id = ?", (release_id,))
        conn.commit()
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="未找到镜像发布记录")
        return {"deleted": True, "id": release_id, "remoteImageDeleted": False}
    finally:
        conn.close()


# ── Component Versions (Offline-first: Archive / Local Path / Intranet Git) & Base Images CRUD ──

def _verify_component_row(conn: sqlite3.Connection, row: dict[str, Any]) -> dict[str, Any]:
    source_type = row.get("source_type") or "git"
    now = utc_now()
    if source_type == "git":
        ok, sha, err = resolve_git_ref(row.get("repo_url") or "", row.get("git_ref") or "main", timeout_s=15)
        if ok and sha:
            conn.execute(
                """
                UPDATE component_versions
                SET resolved_sha = ?, resolved_at = ?, has_git_history = 1, base_commit = ?,
                    verify_status = 'ok', verify_detail = ?, verified_at = ?, updated_at = ?
                WHERE id = ?
                """,
                (sha, now, sha, f"内网/远端 Git 引用校验通过 ({sha[:12]})", now, now, row["id"]),
            )
            conn.commit()
            return {"ok": True, "sha": sha, "detail": f"Git 引用解析成功：{sha[:12]}"}
        conn.execute(
            "UPDATE component_versions SET verify_status = 'error', verify_detail = ?, verified_at = ?, updated_at = ? WHERE id = ?",
            (err or "Git 解析失败", now, now, row["id"]),
        )
        conn.commit()
        return {"ok": False, "error": err or "Git 解析失败"}

    art_path = (row.get("artifact_path") or "").strip()
    art_mid = (row.get("artifact_machine_id") or "").strip()
    if source_type == "local_path" and art_mid:
        m = conn.execute("SELECT * FROM machines WHERE id = ?", (art_mid,)).fetchone()
        if not m:
            res = {"ok": False, "size_bytes": 0, "sha256": "", "detected_version": "", "detail": "所属算力机不存在"}
        else:
            res = inspect_remote_component_path(dict(m), row["component"], art_path)
    else:
        res = inspect_local_component_artifact(row["component"], art_path)

    status = "ok" if res.get("ok") else "error"
    rsha = res.get("resolved_sha") or (res.get("sha256") or "")[:40]
    conn.execute(
        """
        UPDATE component_versions
        SET sha256 = ?, size_bytes = ?, detected_version = ?, resolved_sha = ?,
            resolved_at = ?, has_git_history = ?, base_commit = ?,
            verify_status = ?, verify_detail = ?, verified_at = ?, updated_at = ?
        WHERE id = ?
        """,
        (
            res.get("sha256") or "",
            int(res.get("size_bytes") or 0),
            res.get("detected_version") or "",
            rsha,
            now if res.get("ok") else row.get("resolved_at"),
            1 if res.get("has_git_history") else 0,
            res.get("base_commit") or "",
            status,
            res.get("detail") or "",
            now,
            now,
            row["id"],
        ),
    )
    conn.commit()
    return {"ok": bool(res.get("ok")), "detail": res.get("detail") or "", "sha256": res.get("sha256") or "", "error": "" if res.get("ok") else (res.get("detail") or "校验失败")}


@app.post("/api/components")
def create_component_version(body: ComponentVersionCreate) -> dict[str, Any]:
    now = utc_now()
    cid = _new_id("ver")
    if body.source_type == "git" and not body.repo_url.strip():
        raise HTTPException(status_code=400, detail="内网 Git 模式必须填写仓库地址")
    if body.source_type in ("offline_archive", "local_path") and not body.artifact_path.strip():
        raise HTTPException(status_code=400, detail="离线导入模式必须填写本地目录或归档路径")

    conn = get_conn()
    try:
        if body.is_default:
            conn.execute("UPDATE component_versions SET is_default = 0 WHERE component = ?", (body.component,))
        conn.execute(
            """
            INSERT INTO component_versions
            (id, component, name, source_type, repo_url, git_ref, artifact_path, artifact_machine_id,
             resolved_sha, resolved_at, is_default, notes, verify_status, verify_detail, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', NULL, ?, ?, 'pending', '', ?, ?)
            """,
            (
                cid, body.component, body.name.strip(), body.source_type,
                body.repo_url.strip(), body.git_ref.strip() or "offline",
                body.artifact_path.strip(), body.artifact_machine_id.strip(),
                1 if body.is_default else 0, body.notes.strip(), now, now,
            ),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM component_versions WHERE id = ?", (cid,)).fetchone()
        if body.auto_resolve:
            _verify_component_row(conn, dict(row))
            row = conn.execute("SELECT * FROM component_versions WHERE id = ?", (cid,)).fetchone()
        refresh_local_catalog(body.component, conn=conn)
        conn.commit()
        return _row_to_component_version(row)
    except sqlite3.IntegrityError as exc:
        raise HTTPException(status_code=409, detail=f"同组件下已存在相同版本别名：{body.name}") from exc
    finally:
        conn.close()


@app.post("/api/components/upload")
async def upload_component_archive(
    request: Request,
    component: str,
    name: str,
    filename: str = "archive.tar.gz",
    is_default: bool = False,
    notes: str = "",
) -> dict[str, Any]:
    if component not in ("xengine", "evolith", "evalith"):
        raise HTTPException(status_code=400, detail="无效组件类型")
    clean_name = name.strip()
    if not clean_name:
        raise HTTPException(status_code=400, detail="请填写版本名称")
    safe_fn = Path(filename or "archive.tar.gz").name
    safe_fn = "".join(c if (c.isalnum() or c in "._-") else "_" for c in safe_fn)
    if not safe_fn.lower().endswith((".tar.gz", ".tgz", ".tar", ".tar.xz", ".tar.bz2", ".zip", ".bundle")):
        raise HTTPException(status_code=400, detail="仅支持上传 .tar.gz / .tgz / .tar / .zip / .bundle 离线归档包")

    cid = _new_id("ver")
    dest_dir = get_artifacts_root() / component
    dest_dir.mkdir(parents=True, exist_ok=True)
    dest_path = dest_dir / f"{cid}-{safe_fn}"

    total = 0
    max_bytes = 2 * 1024 * 1024 * 1024  # 2 GiB safety limit
    try:
        with dest_path.open("wb") as f:
            async for chunk in request.stream():
                if not chunk:
                    continue
                total += len(chunk)
                if total > max_bytes:
                    raise HTTPException(status_code=413, detail="上传文件超过 2 GiB 限制，大文件请使用「服务器本地路径导入」")
                f.write(chunk)
    except HTTPException:
        dest_path.unlink(missing_ok=True)
        raise
    except Exception as exc:
        dest_path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail=f"接收上传流失败：{exc}") from exc

    if total == 0:
        dest_path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail="上传文件为空")

    now = utc_now()
    conn = get_conn()
    try:
        if is_default:
            conn.execute("UPDATE component_versions SET is_default = 0 WHERE component = ?", (component,))
        conn.execute(
            """
            INSERT INTO component_versions
            (id, component, name, source_type, repo_url, git_ref, artifact_path, artifact_machine_id,
             resolved_sha, resolved_at, is_default, notes, size_bytes, verify_status, verify_detail, created_at, updated_at)
            VALUES (?, ?, ?, 'offline_archive', '', 'offline', ?, '', '', NULL, ?, ?, ?, 'pending', '', ?, ?)
            """,
            (cid, component, clean_name, str(dest_path), 1 if is_default else 0, notes.strip(), total, now, now),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM component_versions WHERE id = ?", (cid,)).fetchone()
        verify_res = _verify_component_row(conn, dict(row))
        refresh_local_catalog(component, conn=conn)
        conn.commit()
        updated = conn.execute("SELECT * FROM component_versions WHERE id = ?", (cid,)).fetchone()
        return {"ok": verify_res.get("ok", False), "detail": verify_res.get("detail", ""), "version": _row_to_component_version(updated)}
    except sqlite3.IntegrityError as exc:
        dest_path.unlink(missing_ok=True)
        raise HTTPException(status_code=409, detail=f"同组件下已存在相同版本别名：{clean_name}") from exc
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
        refresh_local_catalog(existing["component"], conn=conn)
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
        row = conn.execute("SELECT * FROM component_versions WHERE id = ?", (ver_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="未找到组件版本")
        if row["source_type"] == "offline_archive" and row["artifact_path"]:
            p = Path(row["artifact_path"])
            try:
                if str(p.resolve()).startswith(str(get_artifacts_root().resolve())):
                    p.unlink(missing_ok=True)
            except OSError:
                pass
        conn.execute("DELETE FROM component_versions WHERE id = ?", (ver_id,))
        refresh_local_catalog(row["component"], conn=conn)
        conn.commit()
        return {"deleted": True, "id": ver_id}
    finally:
        conn.close()


@app.post("/api/components/{ver_id}/resolve")
@app.post("/api/components/{ver_id}/verify")
def api_verify_component(ver_id: str) -> dict[str, Any]:
    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM component_versions WHERE id = ?", (ver_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="未找到组件版本")
        res = _verify_component_row(conn, dict(row))
        refresh_local_catalog(row["component"], conn=conn)
        conn.commit()
        updated = conn.execute("SELECT * FROM component_versions WHERE id = ?", (ver_id,)).fetchone()
        return {**res, "version": _row_to_component_version(updated)}
    finally:
        conn.close()


@app.post("/api/components/{ver_id}/sync-local")
def api_sync_component_local(ver_id: str) -> dict[str, Any]:
    """Online/Intranet Git mode: fetch component into controller local cache and re-scan local catalog."""
    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM component_versions WHERE id = ?", (ver_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="未找到组件版本")
        comp = row["component"]
        if (row["source_type"] or "git") != "git":
            res = _verify_component_row(conn, dict(row))
            catalog = refresh_local_catalog(comp, conn=conn)
            conn.commit()
            return {"ok": bool(res.get("ok")), "detail": res.get("detail") or "已校验本地制品并刷新目录", "catalogMeta": catalog.get("meta", {})}

        repo_url = (row["repo_url"] or "").strip()
        git_ref = (row["git_ref"] or "main").strip()
        ok_ref, sha, err_ref = resolve_git_ref(repo_url, git_ref, timeout_s=20)
        target_sha = sha if (ok_ref and sha) else (row["resolved_sha"] or "")
        comp_dir = _COMP_CACHE_DIRNAME.get(comp, comp)
        ok_sync, cache_dir, synced_sha, err_sync = _ensure_controller_repo_commit(comp_dir, repo_url, git_ref, target_sha)
        now = utc_now()
        if not ok_sync:
            conn.execute(
                "UPDATE component_versions SET verify_status = 'error', verify_detail = ?, verified_at = ?, updated_at = ? WHERE id = ?",
                (err_sync or err_ref or "同步本地缓存失败", now, now, ver_id),
            )
            conn.commit()
            return {"ok": False, "error": err_sync or err_ref or "同步本地缓存失败"}

        conn.execute(
            """
            UPDATE component_versions
            SET resolved_sha = ?, resolved_at = ?, has_git_history = 1, base_commit = ?,
                verify_status = 'ok', verify_detail = ?, verified_at = ?, updated_at = ?
            WHERE id = ?
            """,
            (synced_sha, now, synced_sha, f"已同步至控制面本地缓存 ({synced_sha[:12]} · {cache_dir})", now, now, ver_id),
        )
        catalog = refresh_local_catalog(comp, conn=conn)
        conn.commit()
        updated = conn.execute("SELECT * FROM component_versions WHERE id = ?", (ver_id,)).fetchone()
        return {
            "ok": True,
            "sha": synced_sha,
            "localPath": str(cache_dir),
            "detail": f"已同步至本地缓存 {cache_dir} ({synced_sha[:12]}) 并刷新本地代码目录",
            "version": _row_to_component_version(updated),
            "catalogMeta": catalog.get("meta", {}),
        }
    finally:
        conn.close()


@app.post("/api/components/load-builtin")
def api_load_builtin_components() -> dict[str, Any]:
    """Scan <data>/builtin for bundled offline XEngine/Evolith/Evalith packages and register them."""
    conn = get_conn()
    try:
        return scan_and_register_builtin_versions(conn)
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
            (id, name, image_uri, backend, image_role, source_type, source_tar_path, size_label, is_default, notes, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                iid, body.name.strip(), body.image_uri.strip(), body.backend, body.image_role,
                body.source_type, body.source_tar_path.strip(), body.size_label.strip(),
                1 if body.is_default else 0, body.notes.strip(), now, now,
            ),
        )
        conn.commit()
        return _row_to_base_image(conn.execute("SELECT * FROM base_images WHERE id = ?", (iid,)).fetchone())
    except sqlite3.IntegrityError as exc:
        raise HTTPException(status_code=409, detail=f"基础镜像名称已存在：{body.name}") from exc
    finally:
        conn.close()


@app.post("/api/images/batch-import")
def api_batch_import_images(body: BatchImportImagesRequest) -> dict[str, Any]:
    now = utc_now()
    conn = get_conn()
    imported: list[str] = []
    skipped: list[str] = []
    try:
        existing_uris = {r["image_uri"] for r in conn.execute("SELECT image_uri FROM base_images").fetchall()}
        existing_names = {r["name"] for r in conn.execute("SELECT name FROM base_images").fetchall()}
        for item in body.items:
            uri = str(item.get("image_uri") or "").strip()
            if not uri or uri in existing_uris:
                skipped.append(uri or "empty")
                continue
            size_lbl = str(item.get("size") or "").strip()
            role = str(item.get("image_role") or body.image_role or "xengine_runtime")
            backend = str(item.get("backend") or body.backend or "sm120")
            base_name = str(item.get("name") or uri.split("/")[-1]).strip() or uri
            cand_name = base_name
            idx = 2
            while cand_name in existing_names:
                cand_name = f"{base_name}-{idx}"
                idx += 1
            iid = _new_id("img")
            conn.execute(
                """
                INSERT INTO base_images
                (id, name, image_uri, backend, image_role, source_type, source_tar_path, size_label, is_default, notes, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, 'local_scan', '', ?, 0, ?, ?, ?)
                """,
                (iid, cand_name, uri, backend, role, size_lbl, f"从节点本地 Docker 扫描导入", now, now),
            )
            existing_uris.add(uri)
            existing_names.add(cand_name)
            imported.append(uri)
        conn.commit()
        return {"imported": len(imported), "skipped": len(skipped), "importedUris": imported}
    finally:
        conn.close()


@app.post("/api/images/load-tar")
def api_load_docker_tar(body: LoadDockerTarRequest) -> dict[str, Any]:
    conn = get_conn()
    try:
        m = conn.execute("SELECT * FROM machines WHERE id = ?", (body.machine_id,)).fetchone()
        if not m:
            raise HTTPException(status_code=404, detail="目标算力机器不存在")
        m_dict = dict(m)
    finally:
        conn.close()

    ok, items, err = load_docker_image_tar_on_machine(m_dict, body.tar_path)
    if not ok:
        raise HTTPException(status_code=400, detail=err)

    registered: list[dict[str, Any]] = []
    if body.auto_register:
        now = utc_now()
        conn = get_conn()
        try:
            existing_uris = {r["image_uri"] for r in conn.execute("SELECT image_uri FROM base_images").fetchall()}
            existing_names = {r["name"] for r in conn.execute("SELECT name FROM base_images").fetchall()}
            for it in items:
                uri = it["image_uri"]
                if uri in existing_uris:
                    continue
                base_name = uri.split("/")[-1]
                cand_name = base_name
                idx = 2
                while cand_name in existing_names:
                    cand_name = f"{base_name}-{idx}"
                    idx += 1
                iid = _new_id("img")
                note_txt = body.notes.strip() or f"通过 docker load 从 {m_dict['name']}:{body.tar_path} 离线加载"
                conn.execute(
                    """
                    INSERT INTO base_images
                    (id, name, image_uri, backend, image_role, source_type, source_tar_path, size_label, is_default, notes, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, 'tar_load', ?, ?, 0, ?, ?, ?)
                    """,
                    (iid, cand_name, uri, body.backend, body.image_role, body.tar_path.strip(), it.get("size", ""), note_txt, now, now),
                )
                existing_uris.add(uri)
                existing_names.add(cand_name)
                registered.append(_row_to_base_image(conn.execute("SELECT * FROM base_images WHERE id = ?", (iid,)).fetchone()))
            conn.commit()
        finally:
            conn.close()

    return {"ok": True, "machineName": m_dict["name"], "loaded": items, "registeredCount": len(registered)}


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
        existing_uris = {r["image_uri"] for r in conn.execute("SELECT image_uri FROM base_images").fetchall()}
        ok, items, err = list_docker_images_on_machine(dict(m))
        if not ok:
            raise HTTPException(status_code=400, detail=err)
        enriched = [{**it, "alreadyRegistered": it["image_uri"] in existing_uris} for it in items]
        return {"machineId": machine_id, "machineName": m["name"], "backend": m["backend"], "items": enriched}
    finally:
        conn.close()


# ── Offline Runtime Dependencies (Python Wheelhouse / Prebuilt Python) & Node Readiness Audit ──

def _get_offline_env_joined(conn: sqlite3.Connection, env_id: str) -> dict[str, Any]:
    row = conn.execute(
        """
        SELECT oe.*, m.name AS machine_name
        FROM offline_envs oe
        LEFT JOIN machines m ON m.id = oe.machine_id
        WHERE oe.id = ?
        """,
        (env_id,),
    ).fetchone()
    return _row_to_offline_env(row)


def _verify_offline_env_row(conn: sqlite3.Connection, row: dict[str, Any]) -> dict[str, Any]:
    m_dict = None
    if row.get("machine_id"):
        m = conn.execute("SELECT * FROM machines WHERE id = ?", (row["machine_id"],)).fetchone()
        m_dict = dict(m) if m else None
    res = inspect_offline_env(row, m_dict)
    now = utc_now()
    conn.execute(
        """
        UPDATE offline_envs
        SET size_bytes = ?, sha256 = ?, package_count = ?, packages_summary = ?,
            verify_status = ?, verify_detail = ?, verified_at = ?, updated_at = ?
        WHERE id = ?
        """,
        (
            int(res.get("size_bytes") or 0),
            res.get("sha256") or "",
            int(res.get("package_count") or 0),
            res.get("packages_summary") or "",
            "ok" if res.get("ok") else "error",
            res.get("detail") or "",
            now,
            now,
            row["id"],
        ),
    )
    conn.commit()
    return res


@app.post("/api/offline-envs")
def create_offline_env(body: OfflineEnvCreate) -> dict[str, Any]:
    now = utc_now()
    eid = _new_id("oenv")
    conn = get_conn()
    try:
        if body.is_default:
            conn.execute("UPDATE offline_envs SET is_default = 0 WHERE target_component = ?", (body.target_component,))
        conn.execute(
            """
            INSERT INTO offline_envs
            (id, name, env_kind, target_component, python_version, arch, machine_id, path,
             is_default, notes, verify_status, verify_detail, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', '', ?, ?)
            """,
            (
                eid, body.name.strip(), body.env_kind, body.target_component,
                body.python_version.strip(), body.arch.strip(), body.machine_id.strip(),
                body.path.strip(), 1 if body.is_default else 0, body.notes.strip(), now, now,
            ),
        )
        conn.commit()
        if body.auto_verify:
            row = conn.execute("SELECT * FROM offline_envs WHERE id = ?", (eid,)).fetchone()
            _verify_offline_env_row(conn, dict(row))
        return _get_offline_env_joined(conn, eid)
    except sqlite3.IntegrityError as exc:
        raise HTTPException(status_code=409, detail=f"离线依赖环境名称已存在：{body.name}") from exc
    finally:
        conn.close()


@app.post("/api/offline-envs/upload")
async def upload_offline_env_archive(
    request: Request,
    name: str,
    target_component: str = "evalith",
    python_version: str = "3.12",
    arch: str = "linux_x86_64",
    filename: str = "wheelhouse.tar.gz",
    is_default: bool = False,
    notes: str = "",
) -> dict[str, Any]:
    clean_name = name.strip()
    if not clean_name:
        raise HTTPException(status_code=400, detail="请填写离线依赖包名称")
    safe_fn = Path(filename or "wheelhouse.tar.gz").name
    safe_fn = "".join(c if (c.isalnum() or c in "._-") else "_" for c in safe_fn)
    if not safe_fn.lower().endswith((".tar.gz", ".tgz", ".tar", ".zip")):
        raise HTTPException(status_code=400, detail="Wheelhouse 离线包仅支持 .tar.gz / .tgz / .tar / .zip")

    eid = _new_id("oenv")
    dest_dir = get_artifacts_root() / "wheelhouses"
    dest_dir.mkdir(parents=True, exist_ok=True)
    dest_path = dest_dir / f"{eid}-{safe_fn}"
    total = 0
    max_bytes = 2 * 1024 * 1024 * 1024
    try:
        with dest_path.open("wb") as f:
            async for chunk in request.stream():
                if not chunk:
                    continue
                total += len(chunk)
                if total > max_bytes:
                    raise HTTPException(status_code=413, detail="上传文件超过 2 GiB 限制")
                f.write(chunk)
    except HTTPException:
        dest_path.unlink(missing_ok=True)
        raise
    except Exception as exc:
        dest_path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail=f"接收上传流失败：{exc}") from exc

    if total == 0:
        dest_path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail="上传文件为空")

    now = utc_now()
    conn = get_conn()
    try:
        if is_default:
            conn.execute("UPDATE offline_envs SET is_default = 0 WHERE target_component = ?", (target_component,))
        conn.execute(
            """
            INSERT INTO offline_envs
            (id, name, env_kind, target_component, python_version, arch, machine_id, path,
             size_bytes, is_default, notes, verify_status, verify_detail, created_at, updated_at)
            VALUES (?, ?, 'wheelhouse_archive', ?, ?, ?, '', ?, ?, ?, ?, 'pending', '', ?, ?)
            """,
            (eid, clean_name, target_component, python_version.strip(), arch.strip(), str(dest_path), total, 1 if is_default else 0, notes.strip(), now, now),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM offline_envs WHERE id = ?", (eid,)).fetchone()
        res = _verify_offline_env_row(conn, dict(row))
        return {"ok": bool(res.get("ok")), "detail": res.get("detail", ""), "env": _get_offline_env_joined(conn, eid)}
    except sqlite3.IntegrityError as exc:
        dest_path.unlink(missing_ok=True)
        raise HTTPException(status_code=409, detail=f"离线依赖环境名称已存在：{clean_name}") from exc
    finally:
        conn.close()


@app.put("/api/offline-envs/{env_id}")
def update_offline_env(env_id: str, body: OfflineEnvUpdate) -> dict[str, Any]:
    conn = get_conn()
    try:
        existing = conn.execute("SELECT * FROM offline_envs WHERE id = ?", (env_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="未找到离线依赖环境")
        updates = body.model_dump(exclude_none=True)
        if updates.get("is_default"):
            conn.execute("UPDATE offline_envs SET is_default = 0 WHERE target_component = ?", (updates.get("target_component") or existing["target_component"],))
        if "is_default" in updates:
            updates["is_default"] = 1 if updates["is_default"] else 0
        if not updates:
            return _get_offline_env_joined(conn, env_id)
        updates["updated_at"] = utc_now()
        cols = ", ".join(f"{k} = ?" for k in updates.keys())
        conn.execute(f"UPDATE offline_envs SET {cols} WHERE id = ?", (*updates.values(), env_id))
        conn.commit()
        return _get_offline_env_joined(conn, env_id)
    finally:
        conn.close()


@app.delete("/api/offline-envs/{env_id}")
def delete_offline_env(env_id: str) -> dict[str, Any]:
    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM offline_envs WHERE id = ?", (env_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="未找到离线依赖环境")
        if row["env_kind"] == "wheelhouse_archive" and row["path"]:
            p = Path(row["path"])
            try:
                if str(p.resolve()).startswith(str(get_artifacts_root().resolve())):
                    p.unlink(missing_ok=True)
            except OSError:
                pass
        conn.execute("DELETE FROM offline_envs WHERE id = ?", (env_id,))
        conn.commit()
        return {"deleted": True, "id": env_id}
    finally:
        conn.close()


@app.post("/api/offline-envs/{env_id}/verify")
def api_verify_offline_env(env_id: str) -> dict[str, Any]:
    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM offline_envs WHERE id = ?", (env_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="未找到离线依赖环境")
        res = _verify_offline_env_row(conn, dict(row))
        return {"ok": bool(res.get("ok")), "detail": res.get("detail", ""), "env": _get_offline_env_joined(conn, env_id)}
    finally:
        conn.close()


@app.post("/api/offline-envs/{env_id}/deploy")
def api_deploy_offline_env(env_id: str, body: DeployOfflineEnvRequest) -> dict[str, Any]:
    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM offline_envs WHERE id = ?", (env_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="未找到离线依赖环境")
        m = conn.execute("SELECT * FROM machines WHERE id = ?", (body.machine_id,)).fetchone()
        if not m:
            raise HTTPException(status_code=404, detail="目标算力机器不存在")
        env_d, m_d = dict(row), dict(m)
    finally:
        conn.close()

    ok, py_path, msg = deploy_offline_env_to_machine(env_d, m_d)
    if not ok:
        raise HTTPException(status_code=400, detail=msg)
    return {"ok": True, "pythonPath": py_path, "message": msg}


@app.post("/api/machines/{machine_id}/offline-readiness")
def api_machine_offline_readiness(machine_id: str) -> dict[str, Any]:
    conn = get_conn()
    try:
        m = conn.execute("SELECT * FROM machines WHERE id = ?", (machine_id,)).fetchone()
        if not m:
            raise HTTPException(status_code=404, detail="目标算力机器不存在")
        comps = [_row_to_component_version(r) for r in conn.execute("SELECT * FROM component_versions").fetchall()]
        imgs = [_row_to_base_image(r) for r in conn.execute("SELECT * FROM base_images").fetchall()]
        oenvs = [_row_to_offline_env(r) for r in conn.execute("SELECT * FROM offline_envs").fetchall()]
        weights = [_row_to_weight(r) for r in conn.execute("SELECT * FROM model_weights").fetchall()]
        ai_models = [
            dict(r)
            for r in conn.execute(
                """
                SELECT am.*, ap.base_url AS provider_base_url
                FROM ai_models am
                LEFT JOIN ai_providers ap ON ap.id = am.provider_id
                """
            ).fetchall()
        ]
        m_d = dict(m)
    finally:
        conn.close()
    return check_machine_offline_readiness(m_d, comps, imgs, oenvs, weights, ai_models)


# ── Local-Git Evolution Workspaces, Air-Gapped Export Bundles & Online Upstream Push ──

@app.post("/api/evolution/inspect-repo")
def api_inspect_evolution_repo(body: InspectRepoRequest) -> dict[str, Any]:
    m_dict = None
    if body.machine_id.strip():
        conn = get_conn()
        try:
            m = conn.execute("SELECT * FROM machines WHERE id = ?", (body.machine_id.strip(),)).fetchone()
            if not m:
                raise HTTPException(status_code=404, detail="目标算力机不存在")
            m_dict = dict(m)
        finally:
            conn.close()
    res = inspect_git_repo(body.repo_path, machine=m_dict, base_commit=body.base_commit)
    if not res.get("ok"):
        raise HTTPException(status_code=400, detail=res.get("error") or "仓库检查失败")
    return res


@app.post("/api/evolution/init-workspace")
def api_init_evolution_workspace(body: InitEvolutionWorkspaceRequest) -> dict[str, Any]:
    conn = get_conn()
    try:
        cv = conn.execute("SELECT * FROM component_versions WHERE id = ?", (body.component_version_id,)).fetchone()
        if not cv:
            raise HTTPException(status_code=404, detail="组件版本不存在")
        m_dict = None
        if body.machine_id.strip():
            m = conn.execute("SELECT * FROM machines WHERE id = ?", (body.machine_id.strip(),)).fetchone()
            if not m:
                raise HTTPException(status_code=404, detail="目标算力机不存在")
            m_dict = dict(m)
        cv_d = dict(cv)
    finally:
        conn.close()

    ok, info, err = init_evolution_workspace(cv_d, body.branch_name, target_machine=m_dict)
    if not ok:
        raise HTTPException(status_code=400, detail=err)
    return {"ok": True, **info}


@app.post("/api/evolution/exports")
def api_create_evolution_export(body: EvolutionExportCreate) -> dict[str, Any]:
    conn = get_conn()
    try:
        m_dict = None
        if body.machine_id.strip():
            m = conn.execute("SELECT * FROM machines WHERE id = ?", (body.machine_id.strip(),)).fetchone()
            if not m:
                raise HTTPException(status_code=404, detail="目标算力机不存在")
            m_dict = dict(m)
        rcp_dict = None
        if body.receipt_id.strip():
            r = conn.execute("SELECT * FROM receipts WHERE id = ?", (body.receipt_id.strip(),)).fetchone()
            if r:
                rcp_dict = dict(r)
    finally:
        conn.close()

    ex_id = _new_id("exp")
    if body.export_mode == "online_push":
        ok, res, err = push_evolution_branch_online(
            export_id=ex_id,
            component=body.component,
            repo_path=body.repo_path,
            base_commit=body.base_commit,
            remote_url=body.remote_url,
            target_branch=body.target_branch,
            machine=m_dict,
            force_ignore_privacy=body.force_ignore_privacy,
        )
    else:
        ok, res, err = create_offline_export_bundle(
            export_id=ex_id,
            component=body.component,
            repo_path=body.repo_path,
            base_commit=body.base_commit,
            export_mode=body.export_mode,
            machine=m_dict,
            receipt_row=rcp_dict,
            force_ignore_privacy=body.force_ignore_privacy,
        )

    if not ok:
        raise HTTPException(status_code=400, detail=err)

    now = utc_now()
    status = "pushed" if body.export_mode == "online_push" else "ready"
    conn = get_conn()
    try:
        conn.execute(
            """
            INSERT INTO evolution_exports
            (id, name, component, component_version_id, machine_id, repo_path,
             base_commit, head_commit, branch_name, commit_count, export_mode,
             receipt_id, privacy_ok, privacy_report, bundle_path, bundle_size_bytes,
             bundle_sha256, remote_url, pushed_ref, status, diff_stat, commits_json,
             merge_guide, created_by, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                ex_id, body.name.strip(), body.component, body.component_version_id.strip(),
                body.machine_id.strip(), body.repo_path.strip(),
                res.get("baseCommit") or "", res.get("headCommit") or "", res.get("branch") or "",
                int(res.get("commitCount") or 0), body.export_mode,
                body.receipt_id.strip(), 1 if res.get("privacy_ok") else 0, res.get("privacy_report") or "",
                res.get("bundle_path") or "", int(res.get("bundle_size_bytes") or 0),
                res.get("bundle_sha256") or "", res.get("remote_url") or body.remote_url.strip(),
                res.get("pushed_ref") or "", status, res.get("diffStat") or "",
                json.dumps(res.get("commits") or [], ensure_ascii=False),
                res.get("merge_guide") or "", body.created_by.strip(), now, now,
            ),
        )
        conn.commit()
        row = conn.execute(
            """
            SELECT ex.*, m.name AS machine_name
            FROM evolution_exports ex
            LEFT JOIN machines m ON m.id = ex.machine_id
            WHERE ex.id = ?
            """,
            (ex_id,),
        ).fetchone()
        return _row_to_evolution_export(row)
    finally:
        conn.close()


@app.get("/api/evolution/exports/{export_id}/download")
def api_download_evolution_export(export_id: str):
    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM evolution_exports WHERE id = ?", (export_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="未找到代码成果导出记录")
        bp = Path(row["bundle_path"] or "")
        if not bp.exists() or not bp.is_file():
            raise HTTPException(status_code=404, detail="导出归档文件不存在或已被清理")
        return FileResponse(bp, media_type="application/gzip", filename=bp.name)
    finally:
        conn.close()


@app.delete("/api/evolution/exports/{export_id}")
def api_delete_evolution_export(export_id: str) -> dict[str, Any]:
    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM evolution_exports WHERE id = ?", (export_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="未找到代码成果导出记录")
        if row["bundle_path"]:
            p = Path(row["bundle_path"])
            try:
                if str(p.resolve()).startswith(str(get_exports_root().resolve())):
                    p.unlink(missing_ok=True)
            except OSError:
                pass
        conn.execute("DELETE FROM evolution_exports WHERE id = ?", (export_id,))
        conn.commit()
        return {"deleted": True, "id": export_id}
    finally:
        conn.close()


# ── Optimization Campaigns, Roofline Physics, Rounds & External Test Reports ──

@app.post("/api/campaigns/parse-report")
def api_parse_tester_report(body: dict[str, Any]) -> dict[str, Any]:
    return {"parsed": parse_tester_report_text(str(body.get("raw_text") or ""))}


@app.post("/api/campaigns")
def create_campaign(body: CampaignCreate) -> dict[str, Any]:
    now = utc_now()
    cid = _new_id("camp")
    competitors: list[dict[str, Any]] = []
    if body.initial_report_title.strip() or body.initial_report_raw_text.strip() or body.initial_report_tpot_ms or body.initial_report_ttft_ms:
        parsed = parse_tester_report_text(body.initial_report_raw_text)
        competitors.append({
            "id": _new_id("compb"),
            "source_type": "tester_report" if body.trigger_source == "tester_report" else "competitor",
            "title": body.initial_report_title.strip() or "测试人员提交报告",
            "engine": body.initial_report_engine.strip() or parsed.get("engine") or "外部引擎",
            "ttft_ms": body.initial_report_ttft_ms if body.initial_report_ttft_ms is not None else parsed.get("ttft_ms"),
            "tpot_ms": body.initial_report_tpot_ms if body.initial_report_tpot_ms is not None else parsed.get("tpot_ms"),
            "throughput_tps": body.initial_report_throughput_tps if body.initial_report_throughput_tps is not None else parsed.get("throughput_tps"),
            "context_len": parsed.get("context_len") or body.target_context_len,
            "concurrency": parsed.get("concurrency") or body.target_concurrency,
            "notes": "",
            "raw_text": body.initial_report_raw_text[:4000],
            "created_at": now,
        })

    conn = get_conn()
    try:
        m = conn.execute("SELECT * FROM machines WHERE id = ?", (body.machine_id,)).fetchone()
        if not m:
            raise HTTPException(status_code=404, detail="目标算力机器不存在")
        w = conn.execute("SELECT * FROM model_weights WHERE id = ?", (body.weight_id,)).fetchone()
        if not w:
            raise HTTPException(status_code=404, detail="目标模型权重不存在")
        conn.execute(
            """
            INSERT INTO optimization_campaigns
            (id, name, status, trigger_source, machine_id, weight_id, base_image_id,
             xengine_version_id, evalith_version_id, evolith_version_id,
             target_gpu_count, gpu_indices, parallel_strategy, target_context_len,
             kv_pool_gb, kv_cache_dtype, external_cache_type, external_cache_path,
             external_cache_gb, external_cache_bw_gbps, offload_config_json, sizing_config_json, target_concurrency,
             slo_ttft_ms, slo_tpot_ms, slo_throughput_tps, charter_notes,
             competitor_baselines_json, evo_repo_path, evo_branch, created_at, updated_at)
            VALUES (?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                cid, body.name.strip(), body.trigger_source, body.machine_id, body.weight_id,
                body.base_image_id.strip(), body.xengine_version_id.strip(),
                body.evalith_version_id.strip(), body.evolith_version_id.strip(),
                body.target_gpu_count or 1, body.gpu_indices.strip(), body.parallel_strategy or "TP",
                body.target_context_len or 32768, body.kv_pool_gb, body.kv_cache_dtype or "auto",
                body.external_cache_type, body.external_cache_path.strip(),
                body.external_cache_gb, body.external_cache_bw_gbps,
                json.dumps(body.offload_config or {}, ensure_ascii=False),
                json.dumps(body.sizing_config or {}, ensure_ascii=False), body.target_concurrency or 16,
                body.slo_ttft_ms, body.slo_tpot_ms, body.slo_throughput_tps,
                body.charter_notes.strip(), json.dumps(competitors, ensure_ascii=False),
                body.evo_repo_path.strip(), body.evo_branch.strip(), now, now,
            ),
        )
        conn.commit()
        camps = _load_campaigns(conn)
        return next(c for c in camps if c["id"] == cid)
    finally:
        conn.close()


@app.put("/api/campaigns/{campaign_id}")
def update_campaign(campaign_id: str, body: CampaignUpdate) -> dict[str, Any]:
    now = utc_now()
    updates = body.model_dump(exclude_none=True)
    conn = get_conn()
    try:
        ex = conn.execute("SELECT * FROM optimization_campaigns WHERE id = ?", (campaign_id,)).fetchone()
        if not ex:
            raise HTTPException(status_code=404, detail="未找到优化项目")
        if updates:
            if "offload_config" in updates:
                updates["offload_config_json"] = json.dumps(updates.pop("offload_config") or {}, ensure_ascii=False)
            if "sizing_config" in updates:
                updates["sizing_config_json"] = json.dumps(updates.pop("sizing_config") or {}, ensure_ascii=False)
            updates["updated_at"] = now
            cols = ", ".join(f"{k} = ?" for k in updates.keys())
            conn.execute(f"UPDATE optimization_campaigns SET {cols} WHERE id = ?", (*updates.values(), campaign_id))
            conn.commit()
        camps = _load_campaigns(conn)
        return next(c for c in camps if c["id"] == campaign_id)
    finally:
        conn.close()


def _cascade_delete_tasks(conn: sqlite3.Connection, task_ids: list[str], *, check_active: bool = True) -> dict[str, int]:
    """Safely cascade-delete pipeline_tasks + day0_runs + agent_events while preserving archived receipts."""
    uniq = [t for t in dict.fromkeys(task_ids) if t]
    if not uniq:
        return {"deleted_tasks": 0, "deleted_agent_runs": 0, "deleted_events": 0}
    placeholders = ",".join("?" for _ in uniq)
    rows = conn.execute(
        f"SELECT id, name, status, sandbox_id FROM pipeline_tasks WHERE id IN ({placeholders})",
        uniq,
    ).fetchall()
    if check_active:
        running_tasks = [r["name"] for r in rows if r["status"] in ("queued", "running")]
        if running_tasks:
            raise HTTPException(
                status_code=409,
                detail=f"存在运行中的执行任务（{'、'.join(running_tasks[:3])}），请先中止任务后再删除。",
            )
        sbx_ids = [r["sandbox_id"] for r in rows if r["sandbox_id"]]
        if sbx_ids:
            sp = ",".join("?" for _ in sbx_ids)
            active_sbxs = conn.execute(
                f"SELECT container_name FROM sandboxes WHERE id IN ({sp}) AND status IN ('starting', 'running')",
                sbx_ids,
            ).fetchall()
            if active_sbxs:
                names = "、".join(x["container_name"] for x in active_sbxs[:3])
                raise HTTPException(
                    status_code=409,
                    detail=f"关联的受管沙箱仍在占卡运行（{names}），请先停止沙箱释卡后再删除。",
                )

    run_rows = conn.execute(
        f"SELECT id FROM day0_runs WHERE task_id IN ({placeholders})",
        uniq,
    ).fetchall()
    run_ids = [r["id"] for r in run_rows]
    del_events = 0
    if run_ids:
        rp = ",".join("?" for _ in run_ids)
        del_events += conn.execute(f"DELETE FROM agent_events WHERE run_id IN ({rp})", run_ids).rowcount
    del_events += conn.execute(f"DELETE FROM agent_events WHERE task_id IN ({placeholders})", uniq).rowcount
    del_runs = conn.execute(f"DELETE FROM day0_runs WHERE task_id IN ({placeholders})", uniq).rowcount
    # Preserve archived receipts as audit evidence, only clear task_id back-pointer
    conn.execute(f"UPDATE receipts SET task_id = '' WHERE task_id IN ({placeholders})", uniq)
    del_tasks = conn.execute(f"DELETE FROM pipeline_tasks WHERE id IN ({placeholders})", uniq).rowcount
    return {"deleted_tasks": del_tasks, "deleted_agent_runs": del_runs, "deleted_events": del_events}


@app.delete("/api/campaigns/{campaign_id}")
def delete_campaign(campaign_id: str) -> dict[str, Any]:
    conn = get_conn()
    try:
        ex = conn.execute("SELECT id FROM optimization_campaigns WHERE id = ?", (campaign_id,)).fetchone()
        if not ex:
            raise HTTPException(status_code=404, detail="未找到优化项目")
        round_ids = [r["id"] for r in conn.execute("SELECT id FROM campaign_rounds WHERE campaign_id = ?", (campaign_id,)).fetchall()]
        task_rows = conn.execute(
            "SELECT id FROM pipeline_tasks WHERE campaign_id = ?"
            + (f" OR round_id IN ({','.join('?' for _ in round_ids)})" if round_ids else ""),
            (campaign_id, *round_ids),
        ).fetchall()
        stats = _cascade_delete_tasks(conn, [r["id"] for r in task_rows], check_active=True)
        # Preserve archived receipts, detach campaign/round reference
        conn.execute("UPDATE receipts SET campaign_id = '', round_id = '' WHERE campaign_id = ?", (campaign_id,))
        conn.execute("DELETE FROM optimization_campaigns WHERE id = ?", (campaign_id,))
        conn.commit()
        return {"deleted": True, "id": campaign_id, **stats}
    finally:
        conn.close()


@app.post("/api/campaigns/{campaign_id}/competitors")
def add_campaign_competitor(campaign_id: str, body: CompetitorBaselineAdd) -> dict[str, Any]:
    now = utc_now()
    parsed = parse_tester_report_text(body.raw_text)
    item = {
        "id": _new_id("compb"),
        "source_type": body.source_type,
        "title": body.title.strip(),
        "engine": body.engine.strip() or parsed.get("engine") or "外部引擎",
        "ttft_ms": body.ttft_ms if body.ttft_ms is not None else parsed.get("ttft_ms"),
        "tpot_ms": body.tpot_ms if body.tpot_ms is not None else parsed.get("tpot_ms"),
        "throughput_tps": body.throughput_tps if body.throughput_tps is not None else parsed.get("throughput_tps"),
        "apc_hit_rate": body.apc_hit_rate,
        "context_len": body.context_len if body.context_len is not None else parsed.get("context_len"),
        "concurrency": body.concurrency if body.concurrency is not None else parsed.get("concurrency"),
        "notes": body.notes.strip(),
        "raw_text": body.raw_text[:4000],
        "created_at": now,
    }
    conn = get_conn()
    try:
        ex = conn.execute("SELECT competitor_baselines_json FROM optimization_campaigns WHERE id = ?", (campaign_id,)).fetchone()
        if not ex:
            raise HTTPException(status_code=404, detail="未找到优化项目")
        arr = json.loads(ex["competitor_baselines_json"] or "[]")
        arr.append(item)
        conn.execute(
            "UPDATE optimization_campaigns SET competitor_baselines_json = ?, status = 'active', updated_at = ? WHERE id = ?",
            (json.dumps(arr, ensure_ascii=False), now, campaign_id),
        )
        conn.commit()
        camps = _load_campaigns(conn)
        return next(c for c in camps if c["id"] == campaign_id)
    finally:
        conn.close()


@app.put("/api/campaigns/{campaign_id}/competitors/{comp_id}")
def update_campaign_competitor(campaign_id: str, comp_id: str, body: CompetitorBaselineAdd) -> dict[str, Any]:
    now = utc_now()
    parsed = parse_tester_report_text(body.raw_text)
    conn = get_conn()
    try:
        ex = conn.execute("SELECT competitor_baselines_json FROM optimization_campaigns WHERE id = ?", (campaign_id,)).fetchone()
        if not ex:
            raise HTTPException(status_code=404, detail="未找到优化项目")
        arr = json.loads(ex["competitor_baselines_json"] or "[]")
        found = False
        for item in arr:
            if item.get("id") == comp_id:
                item.update({
                    "source_type": body.source_type,
                    "title": body.title.strip(),
                    "engine": body.engine.strip() or parsed.get("engine") or "外部引擎",
                    "ttft_ms": body.ttft_ms if body.ttft_ms is not None else parsed.get("ttft_ms"),
                    "tpot_ms": body.tpot_ms if body.tpot_ms is not None else parsed.get("tpot_ms"),
                    "throughput_tps": body.throughput_tps if body.throughput_tps is not None else parsed.get("throughput_tps"),
                    "apc_hit_rate": body.apc_hit_rate,
                    "context_len": body.context_len if body.context_len is not None else parsed.get("context_len"),
                    "concurrency": body.concurrency if body.concurrency is not None else parsed.get("concurrency"),
                    "notes": body.notes.strip(),
                    "raw_text": body.raw_text[:4000],
                    "updated_at": now,
                })
                found = True
                break
        if not found:
            raise HTTPException(status_code=404, detail="未找到该对标报告")
        conn.execute(
            "UPDATE optimization_campaigns SET competitor_baselines_json = ?, updated_at = ? WHERE id = ?",
            (json.dumps(arr, ensure_ascii=False), now, campaign_id),
        )
        conn.commit()
        camps = _load_campaigns(conn)
        return next(c for c in camps if c["id"] == campaign_id)
    finally:
        conn.close()


@app.delete("/api/campaigns/{campaign_id}/competitors/{comp_id}")
def delete_campaign_competitor(campaign_id: str, comp_id: str) -> dict[str, Any]:
    now = utc_now()
    conn = get_conn()
    try:
        ex = conn.execute("SELECT competitor_baselines_json FROM optimization_campaigns WHERE id = ?", (campaign_id,)).fetchone()
        if not ex:
            raise HTTPException(status_code=404, detail="未找到优化项目")
        arr = [x for x in json.loads(ex["competitor_baselines_json"] or "[]") if x.get("id") != comp_id]
        conn.execute(
            "UPDATE optimization_campaigns SET competitor_baselines_json = ?, updated_at = ? WHERE id = ?",
            (json.dumps(arr, ensure_ascii=False), now, campaign_id),
        )
        conn.commit()
        camps = _load_campaigns(conn)
        return next(c for c in camps if c["id"] == campaign_id)
    finally:
        conn.close()


@app.post("/api/campaigns/{campaign_id}/rounds")
def create_campaign_round(campaign_id: str, body: CampaignRoundCreate) -> dict[str, Any]:
    now = utc_now()
    rid = _new_id("rnd")
    conn = get_conn()
    try:
        ex = conn.execute("SELECT id FROM optimization_campaigns WHERE id = ?", (campaign_id,)).fetchone()
        if not ex:
            raise HTTPException(status_code=404, detail="未找到优化项目")
        max_no = conn.execute("SELECT COALESCE(MAX(round_no), 0) FROM campaign_rounds WHERE campaign_id = ?", (campaign_id,)).fetchone()[0]
        conn.execute(
            """
            INSERT INTO campaign_rounds
            (id, campaign_id, round_no, round_type, ladder_level, title, hypothesis,
             git_branch, git_commit, git_diff_stat, decision, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'planned', ?, ?)
            """,
            (
                rid, campaign_id, int(max_no) + 1, body.round_type, body.ladder_level,
                body.title.strip(), body.hypothesis.strip(),
                body.git_branch.strip(), body.git_commit.strip(), body.git_diff_stat.strip(),
                now, now,
            ),
        )
        conn.execute("UPDATE optimization_campaigns SET status = 'active', updated_at = ? WHERE id = ?", (now, campaign_id))
        conn.commit()
        camps = _load_campaigns(conn)
        return next(c for c in camps if c["id"] == campaign_id)
    finally:
        conn.close()


@app.put("/api/campaigns/{campaign_id}/rounds/{round_id}")
def update_campaign_round(campaign_id: str, round_id: str, body: CampaignRoundUpdate) -> dict[str, Any]:
    now = utc_now()
    updates = body.model_dump(exclude_none=True)
    conn = get_conn()
    try:
        ex = conn.execute("SELECT id FROM campaign_rounds WHERE id = ? AND campaign_id = ?", (round_id, campaign_id)).fetchone()
        if not ex:
            raise HTTPException(status_code=404, detail="未找到优化轮次")
        if updates:
            if "offload_config" in updates:
                updates["offload_config_json"] = json.dumps(updates.pop("offload_config") or {}, ensure_ascii=False)
            if "sizing_config" in updates:
                updates["sizing_config_json"] = json.dumps(updates.pop("sizing_config") or {}, ensure_ascii=False)
            updates["updated_at"] = now
            cols = ", ".join(f"{k} = ?" for k in updates.keys())
            conn.execute(f"UPDATE campaign_rounds SET {cols} WHERE id = ?", (*updates.values(), round_id))
            conn.commit()
        camps = _load_campaigns(conn)
        return next(c for c in camps if c["id"] == campaign_id)
    finally:
        conn.close()


@app.delete("/api/campaigns/{campaign_id}/rounds/{round_id}")
def delete_campaign_round(campaign_id: str, round_id: str) -> dict[str, Any]:
    conn = get_conn()
    try:
        rd = conn.execute(
            "SELECT id, task_id FROM campaign_rounds WHERE id = ? AND campaign_id = ?",
            (round_id, campaign_id),
        ).fetchone()
        if not rd:
            raise HTTPException(status_code=404, detail="未找到优化轮次")
        task_rows = conn.execute(
            "SELECT id FROM pipeline_tasks WHERE round_id = ? OR (id = ? AND ? != '')",
            (round_id, rd["task_id"] or "", rd["task_id"] or ""),
        ).fetchall()
        _cascade_delete_tasks(conn, [r["id"] for r in task_rows], check_active=True)
        # Preserve archived receipts, detach round reference
        conn.execute("UPDATE receipts SET round_id = '' WHERE round_id = ?", (round_id,))
        conn.execute("DELETE FROM campaign_rounds WHERE id = ? AND campaign_id = ?", (round_id, campaign_id))
        conn.commit()
        camps = _load_campaigns(conn)
        return next(c for c in camps if c["id"] == campaign_id)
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

        merged_launch = dict(body.launch_config or {})
        camp_id = (body.campaign_id or "").strip()
        round_id = (body.round_id or "").strip()
        baseline_id = body.baseline_receipt_id or None

        if camp_id:
            camp_row = conn.execute("SELECT * FROM optimization_campaigns WHERE id = ?", (camp_id,)).fetchone()
            if camp_row:
                camp = dict(camp_row)
                merged_launch.setdefault("max_model_len", camp.get("target_context_len") or 32768)
                merged_launch.setdefault("max_seqs", camp.get("target_concurrency") or 16)
                merged_launch.setdefault("kv_cache_dtype", camp.get("kv_cache_dtype") or "auto")
                if camp.get("external_cache_type") and camp.get("external_cache_type") != "none":
                    merged_launch.setdefault("external_cache_type", camp["external_cache_type"])
                    merged_launch.setdefault("external_cache_path", camp.get("external_cache_path") or "")
                try:
                    ocfg = json.loads(camp.get("offload_config_json") or "{}")
                    if ocfg:
                        merged_launch.setdefault("offload_config", ocfg)
                except Exception:
                    pass
                if not baseline_id and camp.get("baseline_receipt_id"):
                    baseline_id = camp["baseline_receipt_id"]
                if not round_id:
                    round_id = _new_id("rnd")
                    max_no = conn.execute("SELECT COALESCE(MAX(round_no), 0) FROM campaign_rounds WHERE campaign_id = ?", (camp_id,)).fetchone()[0]
                    is_base_mode = body.task_mode in ("onboarding_baseline", "baseline_capture", "deploy_preflight")
                    r_type = "onboarding_baseline" if is_base_mode else "l1_config"
                    ladder = body.round_ladder_level.strip() or ("Baseline" if is_base_mode else "L1")
                    r_title = body.round_title.strip() or body.name.strip()
                    conn.execute(
                        """
                        INSERT INTO campaign_rounds
                        (id, campaign_id, round_no, round_type, ladder_level, title, hypothesis,
                         git_branch, task_id, decision, created_at, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?)
                        """,
                        (
                            round_id, camp_id, int(max_no) + 1, r_type, ladder, r_title,
                            body.round_hypothesis.strip(), camp.get("evo_branch") or "",
                            tid, now, now,
                        ),
                    )
                else:
                    conn.execute(
                        "UPDATE campaign_rounds SET task_id = ?, decision = 'running', updated_at = ? WHERE id = ?",
                        (tid, now, round_id),
                    )

        conn.execute(
            """
            INSERT INTO pipeline_tasks
            (id, name, task_mode, machine_id, gpu_indices, weight_id, base_image_id,
             xengine_version_id, evolith_version_id, evalith_version_id, baseline_receipt_id,
             suite_id, sandbox_id, sandbox_endpoint, auto_create_sandbox, keep_sandbox_for_review,
             launch_config_json, enable_greedy_probe, enable_logprob_probe,
             only_preflight, campaign_id, round_id,
             status, current_step, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', '已入队，准备启动', ?, ?)
            """,
            (
                tid, body.name.strip(), body.task_mode, body.machine_id, body.gpu_indices.strip() or "0",
                body.weight_id, body.base_image_id or None,
                body.xengine_version_id or None, body.evolith_version_id or None, body.evalith_version_id or None,
                baseline_id, (body.suite_id or "quick_smoke").strip(),
                (body.sandbox_id or "").strip(), body.sandbox_endpoint.strip(),
                1 if body.auto_create_sandbox else 0,
                1 if body.keep_sandbox_for_review else 0,
                json.dumps(merged_launch, ensure_ascii=False),
                1 if body.enable_greedy_probe else 0,
                1 if body.enable_logprob_probe else 0,
                1 if body.only_preflight else 0,
                camp_id, round_id,
                now, now,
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
        row = conn.execute("SELECT id, round_id FROM pipeline_tasks WHERE id = ?", (task_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="未找到执行任务")
        round_id = row["round_id"] or ""
        stats = _cascade_delete_tasks(conn, [task_id], check_active=True)
        # Keep campaign_rounds.task_id consistent with remaining latest task in that round
        if round_id:
            rem = conn.execute(
                "SELECT id FROM pipeline_tasks WHERE round_id = ? ORDER BY created_at DESC LIMIT 1",
                (round_id,),
            ).fetchone()
            conn.execute(
                "UPDATE campaign_rounds SET task_id = ?, updated_at = ? WHERE id = ?",
                (rem["id"] if rem else "", utc_now(), round_id),
            )
        else:
            conn.execute("UPDATE campaign_rounds SET task_id = '', updated_at = ? WHERE task_id = ?", (utc_now(), task_id))
        conn.commit()
        return {"deleted": True, "id": task_id, **stats}
    finally:
        conn.close()


# ── 12. Custom Evalith Evaluation Suites CRUD ──

_SUITE_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{1,63}$")
_VALID_GATE_KINDS = {
    "greedy_exact",
    "needle_repeated_cold",
    "needle_repeated_warm_apc",
    "needle_long_cold",
    "needle_long_warm_apc",
    "misaligned_concurrent_apc",
}


class CustomSuiteIn(BaseModel):
    suite_id: str = Field(min_length=2, max_length=64)
    name: str = Field(min_length=1, max_length=120)
    description: str = ""
    base_suite_id: str = ""
    campaign_id: str = ""
    cold_jit_ratio_threshold: float = Field(default=1.25, gt=1.0, le=5.0)
    gates: list[dict[str, Any]] = Field(default_factory=list)
    scenarios: list[dict[str, Any]] = Field(default_factory=list)
    agent_trace: dict[str, Any] | None = None


def _normalize_custom_suite_payload(body: CustomSuiteIn) -> dict[str, Any]:
    sid = body.suite_id.strip().lower()
    if not _SUITE_ID_RE.match(sid):
        raise HTTPException(
            status_code=400,
            detail="套件 ID 必须为 2–64 位小写字母、数字、下划线或短横线，且以字母或数字开头（如 custom_64k_apc）",
        )
    gates_clean: list[dict[str, Any]] = []
    seen_gate_ids: set[str] = set()
    for idx, g in enumerate(body.gates or []):
        if not isinstance(g, dict):
            continue
        kind = str(g.get("kind") or "").strip()
        if kind not in _VALID_GATE_KINDS:
            raise HTTPException(status_code=400, detail=f"无效门控类型：{kind}")
        cid = str(g.get("case_id") or f"{kind}_{idx + 1}").strip()
        if cid in seen_gate_ids:
            cid = f"{cid}_{idx + 1}"
        seen_gate_ids.add(cid)
        item: dict[str, Any] = {
            "case_id": cid,
            "kind": kind,
            "target_tokens": max(0, int(g.get("target_tokens") or 0)),
            "max_tokens": max(16, int(g.get("max_tokens") or 256)),
            "min_cached_tokens": max(0, int(g.get("min_cached_tokens") or 0)),
            "expected_substring": str(g.get("expected_substring") or ""),
            "prompt": str(g.get("prompt") or ""),
        }
        gates_clean.append(item)

    scenarios_clean: list[dict[str, Any]] = []
    seen_sc_ids: set[str] = set()
    for idx, s in enumerate(body.scenarios or []):
        if not isinstance(s, dict):
            continue
        in_tok = int(s.get("input_tokens") or 0)
        out_tok = int(s.get("output_tokens") or 0)
        conc = int(s.get("concurrency") or 1)
        hit = float(s.get("prefix_hit_ratio") or 0.0)
        weight = float(s.get("weight") or 1.0)
        if in_tok < 16 or out_tok < 1 or conc < 1:
            raise HTTPException(status_code=400, detail=f"场景 #{idx + 1} 参数非法：input_tokens>=16, output_tokens>=1, concurrency>=1")
        if hit < 0.0 or hit >= 1.0:
            raise HTTPException(status_code=400, detail=f"场景 #{idx + 1} 前缀命中率需在 [0, 1) 范围内")
        if weight <= 0:
            weight = 1.0
        sc_id = str(s.get("scenario_id") or f"sc_{idx + 1}_{in_tok}_c{conc}").strip()
        if sc_id in seen_sc_ids:
            sc_id = f"{sc_id}_{idx + 1}"
        seen_sc_ids.add(sc_id)
        title = str(s.get("title") or f"{in_tok} / {int(round(hit * 100))}% / C{conc}").strip()
        sc_item: dict[str, Any] = {
            "scenario_id": sc_id,
            "title": title,
            "input_tokens": in_tok,
            "output_tokens": out_tok,
            "prefix_hit_ratio": round(hit, 4),
            "concurrency": conc,
            "weight": round(weight, 3),
            "cold_jit_check": bool(s.get("cold_jit_check", False)),
            "ignore_eos": bool(s.get("ignore_eos", True)),
        }
        if s.get("num_requests") not in (None, ""):
            sc_item["num_requests"] = max(1, int(s["num_requests"]))
        if s.get("arrival_rate_rps") not in (None, ""):
            rps = float(s["arrival_rate_rps"])
            if rps <= 0:
                raise HTTPException(status_code=400, detail=f"场景 #{idx + 1} arrival_rate_rps 必须大于 0")
            sc_item["arrival_rate_rps"] = rps
            if sc_item.get("num_requests", conc) < 2:
                sc_item["num_requests"] = max(2, conc)
        scenarios_clean.append(sc_item)

    agent_trace_clean: dict[str, Any] | None = None
    if isinstance(body.agent_trace, dict) and body.agent_trace:
        at = body.agent_trace
        agent_trace_clean = {
            "ttft_slo_ms": max(1.0, float(at.get("ttft_slo_ms") or 5000.0)),
            "tpot_slo_ms": max(1.0, float(at.get("tpot_slo_ms") or 40.0)),
            "min_median_user_tps": max(0.0, float(at.get("min_median_user_tps") or 0.0)),
            "num_sessions": max(1, int(at.get("num_sessions") or 8)),
            "turns_per_session": max(2, int(at.get("turns_per_session") or 8)),
            "system_prompt_tokens": max(64, int(at.get("system_prompt_tokens") or 2048)),
            "turn_delta_tokens": max(32, int(at.get("turn_delta_tokens") or 1024)),
            "output_tokens": max(1, int(at.get("output_tokens") or 128)),
            "compaction_turn": int(at["compaction_turn"]) if at.get("compaction_turn") not in (None, "", 0) else None,
            "fork_turn": int(at["fork_turn"]) if at.get("fork_turn") not in (None, "", 0) else None,
            "tool_pause_s": max(0.0, float(at.get("tool_pause_s") or 0.0)),
            "max_concurrency": max(1, int(at.get("max_concurrency") or 8)),
        }

    if not gates_clean and not scenarios_clean and not agent_trace_clean:
        raise HTTPException(status_code=400, detail="请至少配置 1 项正确性门控、1 个压测场景或启用 Agent 轨迹 SLO")

    return {
        "id": sid,
        "name": body.name.strip(),
        "description": body.description.strip(),
        "base_suite_id": (body.base_suite_id or "").strip(),
        "campaign_id": (body.campaign_id or "").strip(),
        "cold_jit_ratio_threshold": float(body.cold_jit_ratio_threshold or 1.25),
        "gates": gates_clean,
        "scenarios": scenarios_clean,
        "agent_trace": agent_trace_clean,
    }


def _serialize_custom_suite_row(row: Any) -> dict[str, Any]:
    d = dict(row)
    gates = json.loads(d.get("gates_json") or "[]")
    scenarios = json.loads(d.get("scenarios_json") or "[]")
    at_raw = (d.get("agent_trace_json") or "").strip()
    agent_trace = json.loads(at_raw) if at_raw.startswith("{") else None
    return {
        "id": d["id"],
        "name": d["name"],
        "description": d.get("description") or "",
        "baseSuiteId": d.get("base_suite_id") or "",
        "campaignId": d.get("campaign_id") or "",
        "gates": len(gates),
        "scenarios": len(scenarios),
        "isCustom": True,
        "coldJitRatioThreshold": float(d.get("cold_jit_ratio_threshold") or 1.25),
        "gatesSpec": gates,
        "scenariosSpec": scenarios,
        "agentTrace": agent_trace,
        "createdAt": d.get("created_at"),
        "updatedAt": d.get("updated_at"),
    }


def _merge_evalith_suites(builtin_suites: list[dict[str, Any]], custom_rows: list[Any]) -> list[dict[str, Any]]:
    customs = [_serialize_custom_suite_row(r) for r in custom_rows]
    custom_ids = {c["id"] for c in customs}
    builtins: list[dict[str, Any]] = []
    for b in builtin_suites or []:
        if b.get("id") in custom_ids:
            continue
        item = dict(b)
        item.setdefault("isCustom", False)
        builtins.append(item)
    return customs + builtins


@app.get("/api/suites")
def list_evalith_suites() -> list[dict[str, Any]]:
    catalog = load_cached_local_catalog()
    conn = get_conn()
    try:
        rows = conn.execute("SELECT * FROM custom_evalith_suites ORDER BY updated_at DESC, id ASC").fetchall()
    finally:
        conn.close()
    return _merge_evalith_suites(catalog.get("evalithSuites", []), rows)


@app.post("/api/suites")
def create_custom_suite(body: CustomSuiteIn) -> dict[str, Any]:
    norm = _normalize_custom_suite_payload(body)
    catalog = load_cached_local_catalog()
    builtin_ids = {s.get("id") for s in (catalog.get("evalithSuites") or [])}
    if norm["id"] in builtin_ids:
        raise HTTPException(status_code=400, detail=f"套件 ID `{norm['id']}` 与 Evalith 内置套件重名，请换一个自定义标识（如 custom_{norm['id']}）")
    now = utc_now()
    conn = get_conn()
    try:
        exists = conn.execute("SELECT id FROM custom_evalith_suites WHERE id = ?", (norm["id"],)).fetchone()
        if exists:
            raise HTTPException(status_code=400, detail=f"自定义评测套件 `{norm['id']}` 已存在")
        conn.execute(
            """
            INSERT INTO custom_evalith_suites
            (id, name, description, base_suite_id, campaign_id, cold_jit_ratio_threshold,
             gates_json, scenarios_json, agent_trace_json, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                norm["id"], norm["name"], norm["description"], norm["base_suite_id"], norm["campaign_id"],
                norm["cold_jit_ratio_threshold"],
                json.dumps(norm["gates"], ensure_ascii=False),
                json.dumps(norm["scenarios"], ensure_ascii=False),
                json.dumps(norm["agent_trace"], ensure_ascii=False) if norm["agent_trace"] else "",
                now, now,
            ),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM custom_evalith_suites WHERE id = ?", (norm["id"],)).fetchone()
        return _serialize_custom_suite_row(row)
    finally:
        conn.close()


@app.put("/api/suites/{suite_id}")
def update_custom_suite(suite_id: str, body: CustomSuiteIn) -> dict[str, Any]:
    norm = _normalize_custom_suite_payload(body)
    now = utc_now()
    conn = get_conn()
    try:
        exists = conn.execute("SELECT id FROM custom_evalith_suites WHERE id = ?", (suite_id,)).fetchone()
        if not exists:
            raise HTTPException(status_code=404, detail=f"未找到自定义评测套件 `{suite_id}`（Evalith 内置套件不可直接修改，请派生副本）")
        conn.execute(
            """
            UPDATE custom_evalith_suites
            SET name = ?, description = ?, base_suite_id = ?, campaign_id = ?,
                cold_jit_ratio_threshold = ?, gates_json = ?, scenarios_json = ?,
                agent_trace_json = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                norm["name"], norm["description"], norm["base_suite_id"], norm["campaign_id"],
                norm["cold_jit_ratio_threshold"],
                json.dumps(norm["gates"], ensure_ascii=False),
                json.dumps(norm["scenarios"], ensure_ascii=False),
                json.dumps(norm["agent_trace"], ensure_ascii=False) if norm["agent_trace"] else "",
                now, suite_id,
            ),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM custom_evalith_suites WHERE id = ?", (suite_id,)).fetchone()
        return _serialize_custom_suite_row(row)
    finally:
        conn.close()


@app.delete("/api/suites/{suite_id}")
def delete_custom_suite(suite_id: str) -> dict[str, Any]:
    conn = get_conn()
    try:
        cur = conn.execute("DELETE FROM custom_evalith_suites WHERE id = ?", (suite_id,))
        conn.commit()
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail=f"未找到自定义评测套件 `{suite_id}`（内置套件不可删除）")
        return {"deleted": True, "id": suite_id}
    finally:
        conn.close()


# ── Day-0 AI Runner Auto-Generation, Prompt Editing & Manual Retry APIs ──


class Day0PromptTemplateIn(BaseModel):
    system_prompt: str = ""
    user_prompt_template: str = ""
    reset: bool = False


class Day0TriggerIn(BaseModel):
    model_pk: str = ""
    system_prompt: str = ""
    user_prompt: str = ""
    user_feedback: str = ""
    auto_apply: bool = True
    save_as_default_prompt: bool = False
    runtime_config: dict[str, Any] | None = None


class Day0ResumeIn(BaseModel):
    instruction: str = ""
    model_pk: str = ""
    runtime_config: dict[str, Any] | None = None


class Day0PreviewIn(BaseModel):
    user_feedback: str = ""


@app.get("/api/day0/prompt-template")
def api_get_day0_prompt_template() -> dict[str, Any]:
    tpl = get_day0_prompt_template()
    return {
        **tpl,
        "default_system_prompt": DEFAULT_DAY0_SYSTEM_PROMPT,
        "default_user_prompt_template": DEFAULT_DAY0_USER_PROMPT_TEMPLATE,
    }


@app.put("/api/day0/prompt-template")
def api_update_day0_prompt_template(body: Day0PromptTemplateIn) -> dict[str, Any]:
    return save_day0_prompt_template(
        system_prompt=body.system_prompt,
        user_prompt_template=body.user_prompt_template,
        reset=body.reset,
    )


@app.get("/api/tasks/{task_id}/day0-runs")
def api_list_task_day0_runs(task_id: str) -> list[dict[str, Any]]:
    conn = get_conn()
    try:
        rows = conn.execute(
            "SELECT * FROM day0_runs WHERE task_id = ? ORDER BY attempt_no DESC, created_at DESC",
            (task_id,),
        ).fetchall()
        return [row_to_day0_run(r) for r in rows]
    finally:
        conn.close()


@app.post("/api/tasks/{task_id}/day0-runs/preview-prompt")
def api_preview_task_day0_prompt(task_id: str, body: Day0PreviewIn | None = None) -> dict[str, Any]:
    conn = get_conn()
    try:
        task = conn.execute("SELECT * FROM pipeline_tasks WHERE id = ?", (task_id,)).fetchone()
        if not task:
            raise HTTPException(status_code=404, detail=f"任务不存在：{task_id}")
        task_d = dict(task)
        machine = conn.execute("SELECT * FROM machines WHERE id = ?", (task_d["machine_id"],)).fetchone()
        weight = conn.execute("SELECT * FROM model_weights WHERE id = ?", (task_d["weight_id"],)).fetchone()
        prev_row = conn.execute(
            "SELECT * FROM day0_runs WHERE task_id = ? ORDER BY attempt_no DESC LIMIT 1",
            (task_id,),
        ).fetchone()
        prev_d = row_to_day0_run(prev_row) if prev_row else None
        tpl = get_day0_prompt_template(conn)
        sp, up, diag = build_rendered_day0_prompt(
            task=task_d,
            machine=dict(machine) if machine else None,
            weight=dict(weight) if weight else None,
            template=tpl,
            previous_run=prev_d,
            user_feedback=(body.user_feedback if body else ""),
        )
        return {
            "system_prompt": sp,
            "user_prompt": up,
            "template_system_prompt": tpl["system_prompt"],
            "template_user_prompt": tpl["user_prompt_template"],
            "next_attempt_no": (prev_d["attempt_no"] + 1) if prev_d else 1,
            "diag": diag,
        }
    finally:
        conn.close()


@app.post("/api/tasks/{task_id}/day0-runs")
def api_trigger_task_day0_run(task_id: str, body: Day0TriggerIn) -> dict[str, Any]:
    try:
        return trigger_day0_run(
            task_id=task_id,
            trigger_source="manual_retry",
            model_pk=body.model_pk.strip(),
            system_prompt=body.system_prompt,
            user_prompt=body.user_prompt,
            user_feedback=body.user_feedback,
            auto_apply=body.auto_apply,
            save_as_default_prompt=body.save_as_default_prompt,
            runtime_config=body.runtime_config,
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.post("/api/day0-runs/{run_id}/pause")
def api_pause_day0_run(run_id: str) -> dict[str, Any]:
    conn = get_conn()
    try:
        row = conn.execute("SELECT task_id FROM day0_runs WHERE id = ?", (run_id,)).fetchone()
    finally:
        conn.close()
    ok = pause_agent_run(run_id, task_id=(row["task_id"] if row else ""))
    return {"ok": ok, "run_id": run_id}


@app.post("/api/day0-runs/{run_id}/resume")
def api_resume_day0_run(run_id: str, body: Day0ResumeIn) -> dict[str, Any]:
    try:
        return resume_day0_run(
            run_id=run_id,
            instruction=body.instruction,
            model_pk=body.model_pk.strip(),
            runtime_config=body.runtime_config,
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except RuntimeError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


class AgentSteerIn(BaseModel):
    message: str = Field(..., min_length=1)


@app.get("/api/day0-runs/{run_id}/events")
def api_list_day0_events(run_id: str, after_id: int = 0) -> list[dict[str, Any]]:
    return list_events(run_id, after_id=after_id)


@app.get("/api/day0-runs/{run_id}/stream")
def api_stream_day0_events(run_id: str, after_id: int = 0):
    """Real-time SSE stream of structured Agent events (thinking, tool_call, tool_result, file_diff, gate_check, done)."""
    def _gen():
        q = subscribe_agent_events(run_id)
        last_id = int(after_id or 0)
        try:
            # Flush historical events first
            for ev in list_events(run_id, after_id=last_id):
                last_id = max(last_id, int(ev["id"]))
                yield f"id: {ev['id']}\ndata: {json.dumps(ev, ensure_ascii=False)}\n\n"

            # Check if run already finished or paused
            conn = get_conn()
            try:
                row = conn.execute("SELECT status FROM day0_runs WHERE id = ?", (run_id,)).fetchone()
                st = row["status"] if row else ""
            finally:
                conn.close()
            if st and st not in ("queued", "running"):
                yield f"event: end\ndata: {json.dumps({'status': st}, ensure_ascii=False)}\n\n"
                return

            while True:
                try:
                    ev = q.get(timeout=12.0)
                    if int(ev["id"]) <= last_id:
                        continue
                    last_id = int(ev["id"])
                    yield f"id: {ev['id']}\ndata: {json.dumps(ev, ensure_ascii=False)}\n\n"
                    if ev.get("event_type") in ("done", "paused"):
                        return
                except queue.Empty:
                    yield ": keepalive\n\n"
                    conn = get_conn()
                    try:
                        row = conn.execute("SELECT status FROM day0_runs WHERE id = ?", (run_id,)).fetchone()
                        st = row["status"] if row else ""
                    finally:
                        conn.close()
                    if st and st not in ("queued", "running"):
                        yield f"event: end\ndata: {json.dumps({'status': st}, ensure_ascii=False)}\n\n"
                        return
        finally:
            unsubscribe_agent_events(run_id, q)

    return StreamingResponse(
        _gen(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@app.post("/api/day0-runs/{run_id}/cancel")
def api_cancel_day0_run(run_id: str) -> dict[str, Any]:
    ok = cancel_agent_run(run_id)
    return {"ok": ok, "run_id": run_id}


@app.post("/api/day0-runs/{run_id}/steer")
def api_steer_day0_run(run_id: str, body: AgentSteerIn) -> dict[str, Any]:
    conn = get_conn()
    try:
        row = conn.execute("SELECT task_id, status FROM day0_runs WHERE id = ?", (run_id,)).fetchone()
    finally:
        conn.close()
    if not row:
        raise HTTPException(status_code=404, detail=f"未找到 Agent 运行记录：{run_id}")
    if row["status"] not in ("queued", "running"):
        raise HTTPException(status_code=400, detail="当前 Agent 已结束运行，请使用「再次触发 AI」开启新一轮。")
    ok = steer_agent_run(run_id, body.message, task_id=row["task_id"] or "")
    if not ok:
        raise HTTPException(status_code=409, detail="Agent 尚未进入工具循环或即将结束，请稍后重试。")
    return {"ok": True, "run_id": run_id}


@app.post("/api/day0-runs/{run_id}/promote")
def api_promote_day0_run(run_id: str) -> dict[str, Any]:
    """Register an AI-generated Day-0 XEngine workspace as a verified component_version and bind to campaign."""
    now = utc_now()
    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM day0_runs WHERE id = ?", (run_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail=f"未找到 Day-0 记录：{run_id}")
        r = row_to_day0_run(row)
        apply_dir = (r.get("apply_dir") or "").strip()
        if not apply_dir:
            raise HTTPException(status_code=400, detail="该次 Day-0 记录尚未写入目标机工作目录，请先开启自动落盘重试")
        task = conn.execute("SELECT * FROM pipeline_tasks WHERE id = ?", (r["task_id"],)).fetchone()
        task_d = dict(task) if task else {}

        ver_id = f"ver-day0-{run_id[-6:]}"
        ver_name = f"XEngine Day-0 AI ({r.get('model_type') or 'custom'} · #{r.get('attempt_no') or 1})"
        notes = f"由 Day-0 多 Agent ({run_id}) 自动生成并通过校验：{r.get('validation_summary') or ''}"
        conn.execute(
            """
            INSERT INTO component_versions
            (id, component, name, repo_url, git_ref, resolved_sha, resolved_at, is_default, notes,
             source_type, artifact_path, artifact_machine_id, verify_status, verify_detail, verified_at,
             created_at, updated_at)
            VALUES (?, 'xengine', ?, '', ?, ?, ?, 0, ?, 'remote_path', ?, ?, 'verified', ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                artifact_path = excluded.artifact_path,
                verify_status = 'verified',
                verify_detail = excluded.verify_detail,
                verified_at = excluded.verified_at,
                updated_at = excluded.updated_at
            """,
            (
                ver_id, ver_name, f"day0/{r.get('model_type') or 'custom'}",
                f"day0-{run_id[-8:]}", now, notes,
                apply_dir, r.get("machine_id") or "",
                r.get("validation_summary") or "py_compile + capabilities 通过", now,
                now, now,
            ),
        )
        if r.get("campaign_id"):
            conn.execute(
                "UPDATE optimization_campaigns SET xengine_version_id = ?, updated_at = ? WHERE id = ?",
                (ver_id, now, r["campaign_id"]),
            )
        conn.commit()
        ver_row = dict(conn.execute("SELECT * FROM component_versions WHERE id = ?", (ver_id,)).fetchone())
        return {
            "ok": True,
            "version": ver_row,
            "taskPreset": {
                "campaign_id": r.get("campaign_id") or "",
                "task_mode": "onboarding_baseline",
                "machine_id": r.get("machine_id") or task_d.get("machine_id") or "",
                "gpu_indices": task_d.get("gpu_indices") or "0",
                "weight_id": r.get("weight_id") or task_d.get("weight_id") or "",
                "base_image_id": task_d.get("base_image_id") or "",
                "xengine_version_id": ver_id,
                "suite_id": task_d.get("suite_id") or "quick_smoke",
                "only_preflight": False,
            },
        }
    finally:
        conn.close()


# ── Static Frontend Hosting ──

app.mount("/src", StaticFiles(directory=str(REPO_ROOT / "src")), name="src")


@app.get("/")
def serve_index() -> FileResponse:
    return FileResponse(str(REPO_ROOT / "index.html"))
