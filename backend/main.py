"""XForge Phase 1 FastAPI Backend — Real SQLite CRUD + SSH/Local Probing + Weight Inspection + AI Config."""
from __future__ import annotations

import difflib
import hashlib
import inspect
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
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, PlainTextResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field

from .agent_events import (
    cancel_agent_run,
    list_events,
    pause_agent_run,
    steer_agent_run,
    subscribe as subscribe_agent_events,
    unsubscribe as unsubscribe_agent_events,
)
from .agent_runtime import DEFAULT_RUNTIME_CONFIG, merge_runtime_config
from .opencode_executor import detect_opencode_binary
from .ai_tester import BUILTIN_PROVIDER_PRESETS, discover_provider_models, test_ai_model, test_ai_provider
from .campaigns import compute_roofline, extract_receipt_metrics, parse_tester_report_text
from .day0_agent import (
    DEFAULT_DAY0_SYSTEM_PROMPT,
    DEFAULT_DAY0_USER_PROMPT_TEMPLATE,
    build_rendered_day0_prompt,
    get_day0_prompt_template,
    promote_day0_run_version,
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
    mask_diagnostic_secrets,
    push_evolution_branch_online,
    scan_diff_for_privacy,
)
from .git_lineage import (
    get_version_lineage_diff,
    reconcile_all_component_lineages,
    sync_single_version_lineage,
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
from .runner import (
    _canonical_mode,
    cancel_pipeline_task,
    continue_pipeline_after_day0,
    normalize_receipt_scenarios_and_metrics,
    start_pipeline_task,
)
from .sandbox import (
    BUILTIN_EVALITH_SUITES,
    SANDBOX_PREFIX,
    _ensure_controller_repo_commit,
    check_host_nvidia_vram_lock,
    check_sandbox_health,
    compute_expiry_utc,
    compute_expiry_utc_minutes,
    get_sandbox_logs,
    get_work_root,
    infer_machine_gpu_count,
    normalize_openai_origin,
    parse_gpu_slot_set,
    proxy_chat_via_machine,
    reap_expired_sandboxes,
    sanitize_slug,
    start_managed_sandbox,
    stop_managed_sandbox,
    sync_component_version,
)
from .versions import check_docker_images_on_machine, list_docker_images_on_machine, resolve_git_ref

class _SmartGZipMiddleware(GZipMiddleware):
    """Enable GZip for JSON/JS/CSS responses while bypassing SSE `/stream` endpoints so real-time events never buffer."""

    async def __call__(self, scope, receive, send):
        if scope.get("type") == "http" and str(scope.get("path") or "").endswith("/stream"):
            await self.app(scope, receive, send)
            return
        await super().__call__(scope, receive, send)


app = FastAPI(title="XForge API", version="0.3.0")
app.add_middleware(_SmartGZipMiddleware, minimum_size=512, compresslevel=6)
_REAPER_STARTED = False


def _warmup_ssh_control_masters() -> None:
    """Pre-warm SSH ControlMaster multiplex sockets for available SSH machines on startup (read-only)."""
    from .prober import _run_remote_or_local
    conn = get_conn()
    try:
        rows = conn.execute(
            "SELECT * FROM machines WHERE connection_mode = 'ssh' AND auth_status = 'available'"
        ).fetchall()
        machines = [dict(r) for r in rows]
    except Exception:
        machines = []
    finally:
        conn.close()
    for m in machines:
        try:
            _run_remote_or_local(m, "true", timeout_s=8)
        except Exception:
            pass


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


def _three_part_msg(status_desc: str, reason_desc: str, next_step_desc: str) -> str:
    return f"现状：{status_desc} → 原因：{reason_desc} → 下一步：{next_step_desc}"


def _assert_machine_not_forbidden(machine: dict[str, Any] | sqlite3.Row, action_label: str = "目标操作") -> None:
    if machine["auth_status"] == "forbidden":
        m_name = machine["name"] or machine["id"]
        raise HTTPException(
            status_code=403,
            detail=_three_part_msg(
                f"节点「{m_name}」禁止执行{action_label}",
                "该算力机器的授权状态已被设为「禁止使用 (forbidden)」，受平台禁碰安全护栏保护",
                "请改选授权状态为「可用 (available)」的算力机器，或在确认获得使用授权后于「算力机器」页面调整其授权状态。",
            ),
        )


def _is_preflight_only_task(task_mode: str | None, only_preflight: bool | int | None) -> bool:
    return bool(only_preflight) or ((task_mode or "").strip() in ("deploy_preflight", "preflight_only"))


def _table_has_column(conn: sqlite3.Connection, table: str, column: str) -> bool:
    cols = {r[1] for r in conn.execute(f"PRAGMA table_info({table})").fetchall()}
    return column in cols


def _call_evolution_fn(fn, *args, component_version_id: str = "", **kwargs):
    try:
        sig = inspect.signature(fn)
        has_var_kw = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values())
        if "component_version_id" in sig.parameters or has_var_kw:
            return fn(*args, component_version_id=component_version_id, **kwargs)
    except Exception:
        pass
    return fn(*args, **kwargs)


def _assert_weight_on_machine(weight: dict[str, Any] | sqlite3.Row, machine: dict[str, Any] | sqlite3.Row) -> None:
    if weight["machine_id"] != machine["id"]:
        m_name = machine["name"] or machine["id"]
        raise HTTPException(
            status_code=409,
            detail=_three_part_msg(
                f"模型权重「{weight['name']}」跨算力节点绑定被拦截",
                f"该权重登记在节点「{weight['machine_id']}」（路径 {weight['path']}），与当前所选目标节点「{m_name} ({machine['id']})」不一致",
                "请选择登记在同一目标算力节点上的模型权重，或先在目标节点上扫描/登记该模型权重路径。",
            ),
        )


def _recompute_campaign_roofline_in_tx(conn: sqlite3.Connection, campaign_id: str, now: str) -> None:
    camp_row = conn.execute("SELECT * FROM optimization_campaigns WHERE id = ?", (campaign_id,)).fetchone()
    if not camp_row:
        return
    camp = dict(camp_row)
    camp["offload_config"] = json.loads(camp.get("offload_config_json") or "{}")
    camp["sizing_config"] = json.loads(camp.get("sizing_config_json") or "{}")
    m_row = conn.execute("SELECT * FROM machines WHERE id = ?", (camp["machine_id"],)).fetchone()
    w_row = conn.execute("SELECT * FROM model_weights WHERE id = ?", (camp["weight_id"],)).fetchone()
    b_id = (camp.get("baseline_receipt_id") or "").strip()
    best_id = (camp.get("best_receipt_id") or "").strip()
    b_row = conn.execute("SELECT * FROM receipts WHERE id = ?", (b_id,)).fetchone() if b_id else None
    best_row = conn.execute("SELECT * FROM receipts WHERE id = ?", (best_id,)).fetchone() if best_id else None
    comps = json.loads(camp.get("competitor_baselines_json") or "[]")
    roofline = compute_roofline(
        dict(m_row) if m_row else None,
        dict(w_row) if w_row else None,
        camp,
        best_receipt=dict(best_row) if best_row else None,
        baseline_receipt=dict(b_row) if b_row else None,
        competitors=comps,
    )
    conn.execute(
        "UPDATE optimization_campaigns SET roofline_json = ?, updated_at = ? WHERE id = ?",
        (json.dumps(roofline, ensure_ascii=False), now, campaign_id),
    )


def _sync_campaign_active_xengine_version_in_tx(
    conn: sqlite3.Connection,
    campaign_id: str,
    now: str,
    *,
    reverted_round_id: str = "",
    promoted_round_id: str = "",
) -> None:
    """Keep `component_versions.lineage_status` and `optimization_campaigns.xengine_version_id`
    strictly aligned with promoted/reverted round outcomes so rejected/regressed code never
    becomes the default starting point of the next round.
    """
    camp_row = conn.execute("SELECT * FROM optimization_campaigns WHERE id = ?", (campaign_id,)).fetchone()
    if not camp_row:
        return
    camp = dict(camp_row)

    def _round_xengine_ver(rid: str) -> str:
        if not rid:
            return ""
        tr = conn.execute(
            """
            SELECT xengine_version_id FROM pipeline_tasks
            WHERE round_id = ? AND COALESCE(xengine_version_id, '') != ''
            ORDER BY
              CASE WHEN xengine_version_id LIKE 'ver-opt-%' THEN 0
                   WHEN xengine_version_id LIKE 'ver-fork-%' THEN 1
                   WHEN xengine_version_id LIKE 'ver-day0-%' THEN 2
                   ELSE 3 END,
              created_at DESC
            LIMIT 1
            """,
            (rid,),
        ).fetchone()
        return str(tr["xengine_version_id"]).strip() if tr else ""

    def _receipt_xengine_ver(rcp_id: str) -> str:
        if not rcp_id:
            return ""
        r_row = conn.execute("SELECT task_id, round_id FROM receipts WHERE id = ?", (rcp_id,)).fetchone()
        if not r_row:
            return ""
        if (r_row["task_id"] or "").strip():
            tr = conn.execute(
                "SELECT xengine_version_id FROM pipeline_tasks WHERE id = ?",
                (r_row["task_id"],),
            ).fetchone()
            if tr and (tr["xengine_version_id"] or "").strip():
                return str(tr["xengine_version_id"]).strip()
        return _round_xengine_ver((r_row["round_id"] or "").strip())

    # 1) Mark/restore lineage_status of evolved versions for reverted vs promoted rounds
    promoted_vers: set[str] = set()
    for pr in conn.execute(
        "SELECT id, receipt_id FROM campaign_rounds WHERE campaign_id = ? AND decision = 'promoted'",
        (campaign_id,),
    ).fetchall():
        pv = _receipt_xengine_ver(pr["receipt_id"] or "") or _round_xengine_ver(pr["id"])
        if pv:
            promoted_vers.add(pv)

    if reverted_round_id:
        rev_v = _round_xengine_ver(reverted_round_id)
        if rev_v and rev_v.startswith(("ver-opt-", "ver-fork-")) and rev_v not in promoted_vers:
            conn.execute(
                "UPDATE component_versions SET lineage_status = 'reverted', updated_at = ? WHERE id = ?",
                (now, rev_v),
            )
    if promoted_round_id:
        pro_v = _round_xengine_ver(promoted_round_id)
        if pro_v:
            conn.execute(
                "UPDATE component_versions SET lineage_status = 'active', updated_at = ? WHERE id = ?",
                (now, pro_v),
            )

    # 2) Resolve the safe active xengine_version_id for this campaign
    cand_vers: list[str] = []
    if (camp.get("best_receipt_id") or "").strip():
        cand_vers.append(_receipt_xengine_ver(camp["best_receipt_id"]))
    for pr in conn.execute(
        "SELECT id, receipt_id FROM campaign_rounds WHERE campaign_id = ? AND decision = 'promoted' ORDER BY round_no DESC",
        (campaign_id,),
    ).fetchall():
        cand_vers.append(_receipt_xengine_ver(pr["receipt_id"] or "") or _round_xengine_ver(pr["id"]))
    if (camp.get("baseline_receipt_id") or "").strip():
        cand_vers.append(_receipt_xengine_ver(camp["baseline_receipt_id"]))

    safe_ver = ""
    for cv_id in cand_vers:
        if not cv_id:
            continue
        v_row = conn.execute(
            "SELECT id, lineage_status FROM component_versions WHERE id = ?",
            (cv_id,),
        ).fetchone()
        if v_row and (v_row["lineage_status"] or "active") != "reverted":
            safe_ver = v_row["id"]
            break

    cur_ver = (camp.get("xengine_version_id") or "").strip()
    if safe_ver and safe_ver != cur_ver:
        conn.execute(
            "UPDATE optimization_campaigns SET xengine_version_id = ?, updated_at = ? WHERE id = ?",
            (safe_ver, now, campaign_id),
        )


def _check_l1_gpu_slot_conflict(
    conn: sqlite3.Connection,
    machine: dict[str, Any],
    gpu_indices: str,
    *,
    exempt_sandbox_id: str = "",
    exempt_task_id: str = "",
) -> None:
    """L1 transactional GPU/NPU slot conflict lock across active sandboxes and active pipeline_tasks."""
    total_gpus = infer_machine_gpu_count(machine)
    req_slots = parse_gpu_slot_set(gpu_indices, total_gpus=total_gpus)
    if not req_slots:
        raise HTTPException(
            status_code=400,
            detail=_three_part_msg(
                "加速卡槽参数无效",
                f"无法从 gpu_indices='{gpu_indices}' 解析出合法的 GPU/NPU 卡槽编号",
                "请填写有效卡号（如 0、0,1、0-3 或 all）后重试。",
            ),
        )

    mid = machine["id"]
    m_name = machine.get("name") or mid
    exempt_sb = (exempt_sandbox_id or "").strip()
    occupied_all: set[int] = set()
    conflicts: list[str] = []

    sb_rows = conn.execute(
        "SELECT id, name, container_name, gpu_indices, status FROM sandboxes WHERE machine_id = ? AND status IN ('starting', 'running')",
        (mid,),
    ).fetchall()
    for sb in sb_rows:
        sb_slots = parse_gpu_slot_set(sb["gpu_indices"], total_gpus=total_gpus)
        occupied_all.update(sb_slots)
        if exempt_sb and sb["id"] == exempt_sb:
            continue
        inter = sorted(req_slots & sb_slots)
        if inter:
            conflicts.append(
                f"受管沙箱「{sb['name']}」({sb['id']}，状态={sb['status']}，占用卡槽 {sb['gpu_indices']})"
            )

    task_rows = conn.execute(
        """
        SELECT id, name, task_mode, gpu_indices, sandbox_id, only_preflight, status
        FROM pipeline_tasks
        WHERE machine_id = ? AND status IN ('queued', 'running')
        """,
        (mid,),
    ).fetchall()
    for tk in task_rows:
        if exempt_task_id and tk["id"] == exempt_task_id:
            continue
        if _is_preflight_only_task(tk["task_mode"], tk["only_preflight"]):
            continue
        tk_sb = (tk["sandbox_id"] or "").strip()
        tk_slots = parse_gpu_slot_set(tk["gpu_indices"], total_gpus=total_gpus)
        occupied_all.update(tk_slots)
        if exempt_sb and tk_sb == exempt_sb:
            continue
        inter = sorted(req_slots & tk_slots)
        if inter:
            conflicts.append(
                f"流水线任务「{tk['name']}」({tk['id']}，状态={tk['status']}，占用卡槽 {tk['gpu_indices']})"
            )

    if conflicts:
        cap = total_gpus if (total_gpus and total_gpus > 0) else max(8, max(occupied_all | req_slots) + 1)
        free_slots = sorted(set(range(min(cap, 64))) - occupied_all)
        free_hint = (
            f"建议改选当前空闲卡槽：{','.join(str(x) for x in free_slots[:12])}，或显式绑定复用已就绪的同源受管沙箱。"
            if free_slots
            else "当前节点已无空闲卡槽，请先停止现有受管沙箱、等待运行中任务结束，或显式绑定复用已就绪的同源受管沙箱。"
        )
        raise HTTPException(
            status_code=409,
            detail=_three_part_msg(
                f"节点「{m_name}」加速卡槽 [{gpu_indices}] 存在并发占用冲突",
                f"请求卡槽正被以下活跃作业锁定：{'；'.join(conflicts[:3])}",
                free_hint,
            ),
        )


def _validate_external_kv_cache_guardrail(
    machine: dict[str, Any] | sqlite3.Row,
    *,
    external_cache_type: str | None = "none",
    external_cache_path: str | None = "",
    external_cache_gb: float | None = None,
    offload_config: dict[str, Any] | None = None,
) -> None:
    """Two-tier external KV cache capacity guardrail against probed host DRAM and mount disk telemetry."""
    ext_type = (external_cache_type or "none").strip().lower()
    ext_path = (external_cache_path or "").strip()
    ext_gb = float(external_cache_gb) if external_cache_gb is not None else 0.0
    ocfg = offload_config if isinstance(offload_config, dict) else {}

    dram_types = {"dram", "cpu_ram", "host_dram", "ram", "memory", "cpu"}
    has_structured_offload = any(isinstance(ocfg.get(k), dict) for k in ("cpu_ram", "local_disk", "shared_storage"))

    dram_quota_gb = 0.0
    disk_checks: list[tuple[str, float]] = []

    if has_structured_offload:
        # Authoritative per-tier validation: DRAM quota is checked ONLY against host RAM,
        # and disk quota is checked ONLY when local_disk or shared_storage is explicitly enabled.
        cpu_c = ocfg.get("cpu_ram") if isinstance(ocfg.get("cpu_ram"), dict) else {}
        if cpu_c.get("enabled") and cpu_c.get("quota_gb") is not None:
            try:
                dram_quota_gb = max(0.0, float(cpu_c["quota_gb"]))
            except (TypeError, ValueError):
                pass
        for tier_key in ("local_disk", "shared_storage"):
            tc = ocfg.get(tier_key) if isinstance(ocfg.get(tier_key), dict) else {}
            if tc.get("enabled") and tc.get("quota_gb") is not None:
                try:
                    q_gb = float(tc["quota_gb"])
                    if q_gb > 0:
                        disk_checks.append((str(tc.get("path") or ext_path).strip(), q_gb))
                except (TypeError, ValueError):
                    pass
    else:
        if ext_type in dram_types and ext_gb > 0:
            dram_quota_gb = ext_gb
        elif ext_type not in ("none", "") and ext_gb > 0:
            disk_checks.append((ext_path, ext_gb))

    if dram_quota_gb <= 0 and not disk_checks:
        return

    raw_probe = machine["last_probe_json"] if "last_probe_json" in machine.keys() else None
    if not raw_probe:
        return
    try:
        probe = json.loads(raw_probe) if isinstance(raw_probe, str) else raw_probe
    except Exception:
        return
    if not isinstance(probe, dict) or probe.get("error"):
        return

    m_name = machine["name"] or machine["id"]

    # 1. DRAM overload guardrail: dram_quota_gb <= max(0, mem_avail_gb - 16)
    if dram_quota_gb > 0:
        storage_sub = probe.get("storage") if isinstance(probe.get("storage"), dict) else {}
        mem_avail_raw = (
            probe.get("memAvailableGiB")
            if probe.get("memAvailableGiB") is not None
            else probe.get("mem_avail_gb")
            if probe.get("mem_avail_gb") is not None
            else probe.get("mem_available_gb")
            if probe.get("mem_available_gb") is not None
            else probe.get("memAvailGiB")
            if probe.get("memAvailGiB") is not None
            else storage_sub.get("memAvailableGiB")
        )
        if mem_avail_raw is not None:
            try:
                mem_avail_gb = float(mem_avail_raw)
            except (TypeError, ValueError):
                mem_avail_gb = 0.0
            if mem_avail_gb > 0:
                safe_dram_gb = max(0.0, round(mem_avail_gb - 16.0, 2))
                if dram_quota_gb > safe_dram_gb:
                    raise HTTPException(
                        status_code=409,
                        detail=_three_part_msg(
                            f"节点「{m_name}」外置 DRAM KV Cache 配额超限（申请 {dram_quota_gb:.1f} GiB > 安全上限 {safe_dram_gb:.1f} GiB）",
                            f"目标机实测可用内存为 {mem_avail_gb:.1f} GiB，扣除强制预留的 16 GiB 系统与工作进程安全水位后不足以承载该配额，存在触发宿主机 OOM Killer 风险",
                            f"请将外置 DRAM 缓存配额调低至 {safe_dram_gb:.1f} GiB 以内，或改用 NVMe / 共享存储分层缓存。",
                        ),
                    )

    # 2. Disk mount overload guardrail: projected total usage <= 85% AND quota <= mount_free_gb * 0.95
    if disk_checks:
        storage_sub = probe.get("storage") if isinstance(probe.get("storage"), dict) else {}
        raw_mounts = (
            probe.get("mounts")
            or probe.get("disks")
            or probe.get("filesystems")
            or storage_sub.get("mounts")
            or []
        )
        mounts: list[dict[str, Any]] = [x for x in raw_mounts if isinstance(x, dict)]

        for target_path, disk_quota_gb in disk_checks:
            matched: dict[str, Any] | None = None
            if mounts:
                best_len = -1
                tp = target_path or "/"
                for mnt in mounts:
                    mp = str(mnt.get("mountpoint") or mnt.get("mount") or mnt.get("path") or "").strip()
                    if not mp:
                        continue
                    if tp == mp or tp.startswith(mp.rstrip("/") + "/") or mp == "/":
                        if len(mp) > best_len:
                            best_len = len(mp)
                            matched = mnt
                if matched is None and len(mounts) == 1:
                    matched = mounts[0]

            tot_raw = (
                (matched or {}).get("totalGiB")
                if (matched or {}).get("totalGiB") is not None
                else (matched or {}).get("total_gb")
                if (matched or {}).get("total_gb") is not None
                else probe.get("mount_total_gb")
                if probe.get("mount_total_gb") is not None
                else probe.get("disk_total_gb")
            )
            free_raw = (
                (matched or {}).get("availGiB")
                if (matched or {}).get("availGiB") is not None
                else (matched or {}).get("free_gb")
                if (matched or {}).get("free_gb") is not None
                else (matched or {}).get("avail_gb")
                if (matched or {}).get("avail_gb") is not None
                else (matched or {}).get("mount_free_gb")
                if (matched or {}).get("mount_free_gb") is not None
                else probe.get("mount_free_gb")
                if probe.get("mount_free_gb") is not None
                else probe.get("disk_free_gb")
            )
            used_raw = (
                (matched or {}).get("usedGiB")
                if (matched or {}).get("usedGiB") is not None
                else (matched or {}).get("used_gb")
                if (matched or {}).get("used_gb") is not None
                else probe.get("mount_used_gb")
                if probe.get("mount_used_gb") is not None
                else probe.get("disk_used_gb")
            )

            mount_total_gb = float(tot_raw) if tot_raw is not None else None
            mount_free_gb = float(free_raw) if free_raw is not None else None
            mount_used_gb = (
                float(used_raw)
                if used_raw is not None
                else (max(0.0, mount_total_gb - mount_free_gb) if (mount_total_gb is not None and mount_free_gb is not None) else None)
            )
            mp_label = str((matched or {}).get("mountpoint") or (matched or {}).get("mount") or target_path or "/")

            exceed_85_total = False
            proj_pct = 0.0
            if mount_total_gb is not None and mount_total_gb > 0 and mount_used_gb is not None:
                proj_pct = ((mount_used_gb + disk_quota_gb) / mount_total_gb) * 100.0
                if (mount_used_gb + disk_quota_gb) / mount_total_gb > 0.85:
                    exceed_85_total = True

            exceed_95_free = False
            if mount_free_gb is not None and mount_free_gb >= 0:
                if disk_quota_gb > mount_free_gb * 0.95:
                    exceed_95_free = True

            if exceed_85_total or exceed_95_free:
                caps: list[float] = []
                if mount_total_gb is not None and mount_total_gb > 0 and mount_used_gb is not None:
                    caps.append(max(0.0, mount_total_gb * 0.85 - mount_used_gb))
                if mount_free_gb is not None and mount_free_gb >= 0:
                    caps.append(max(0.0, mount_free_gb * 0.95))
                safe_disk_gb = round(min(caps), 1) if caps else 0.0
                reason_parts = []
                if exceed_85_total and mount_total_gb:
                    reason_parts.append(f"挂载点 {mp_label} 预计总使用率将达 {proj_pct:.1f}%（超过 85% 安全水位上限）")
                if exceed_95_free and mount_free_gb is not None:
                    reason_parts.append(f"申请配额超过挂载点 {mp_label} 剩余可用空间（{mount_free_gb:.1f} GiB）的 95% 红线")
                raise HTTPException(
                    status_code=409,
                    detail=_three_part_msg(
                        f"节点「{m_name}」外置磁盘 KV Cache 配额超限（申请 {disk_quota_gb:.1f} GiB > 安全上限 {safe_disk_gb:.1f} GiB）",
                        "；".join(reason_parts) + "，强行挂载写入将引发磁盘写满与宿主机故障",
                        f"请将外置磁盘缓存配额下调至 {safe_disk_gb:.1f} GiB 以内，或更换剩余空间充足的存储挂载路径。",
                    ),
                )


def reconcile_orphan_jobs_on_startup(conn: sqlite3.Connection | None = None) -> dict[str, int]:
    """L3 Startup Reconciliation: heal orphaned runs/tasks/releases/exports/sandboxes/rounds left by controller restart."""
    close_after = conn is None
    if conn is None:
        conn = get_conn()
    stats = {
        "paused_day0_runs": 0,
        "failed_day0_runs": 0,
        "failed_tasks": 0,
        "failed_releases": 0,
        "failed_exports": 0,
        "stopped_sandboxes": 0,
        "deferred_sandboxes": 0,
        "reconciled_rounds": 0,
        "auto_archived_receipts": 0,
    }
    try:
        now = utc_now()
        # 1. Reconcile orphaned day0_runs ('queued' / 'running')
        d0_rows = conn.execute(
            "SELECT id, messages_json, toolbox_state_json, log_text FROM day0_runs WHERE status IN ('queued', 'running')"
        ).fetchall()
        for r in d0_rows:
            try:
                msgs = json.loads(r["messages_json"] or "[]")
                msg_cnt = len(msgs) if isinstance(msgs, list) else 0
            except Exception:
                msg_cnt = 0
            try:
                tb = json.loads(r["toolbox_state_json"] or "{}")
                has_oc = bool(isinstance(tb, dict) and str(tb.get("opencode_session_id") or "").strip())
            except Exception:
                has_oc = False
            prev_log = (r["log_text"] or "").strip()
            if msg_cnt > 2 or has_oc:
                note = "控制面服务重启自愈：检测到有效检查点，已自动转为暂停状态（可随时从中断处继续运行）。"
                new_log = f"{prev_log}\n[STARTUP] {note}".strip() if prev_log else f"[STARTUP] {note}"
                conn.execute(
                    "UPDATE day0_runs SET status = 'paused', paused_at = ?, error_message = ?, log_text = ?, updated_at = ? WHERE id = ?",
                    (now, note, new_log, now, r["id"]),
                )
                stats["paused_day0_runs"] += 1
            else:
                note = "因控制面服务重启中断，当前运行尚未生成可续跑检查点，已自动收敛为失败状态。"
                new_log = f"{prev_log}\n[STARTUP] {note}".strip() if prev_log else f"[STARTUP] {note}"
                conn.execute(
                    "UPDATE day0_runs SET status = 'failed', finished_at = ?, error_message = ?, log_text = ?, updated_at = ? WHERE id = ?",
                    (now, note, new_log, now, r["id"]),
                )
                stats["failed_day0_runs"] += 1

        # 2. Collect orphaned sandboxes ('starting' or temporary task sandboxes) & physically `docker rm -f`
        orphan_tasks = conn.execute(
            "SELECT id, sandbox_id, round_id FROM pipeline_tasks WHERE status IN ('queued', 'running')"
        ).fetchall()
        orphan_sb_map: dict[str, dict[str, Any]] = {}
        for tk in orphan_tasks:
            sb_id = (tk["sandbox_id"] or "").strip()
            if sb_id and sb_id not in orphan_sb_map:
                sb_row = conn.execute("SELECT * FROM sandboxes WHERE id = ?", (sb_id,)).fetchone()
                if sb_row and sb_row["status"] in ("starting", "running"):
                    wdir = (sb_row["work_dir"] or "").rstrip("/")
                    if sb_row["status"] == "starting" or wdir.endswith(f"/runs/{tk['id']}"):
                        orphan_sb_map[sb_id] = dict(sb_row)

        for sb_row in conn.execute("SELECT * FROM sandboxes WHERE status = 'starting'").fetchall():
            if sb_row["id"] not in orphan_sb_map:
                orphan_sb_map[sb_row["id"]] = dict(sb_row)

        for sb_id, sb_d in orphan_sb_map.items():
            m_row = conn.execute("SELECT * FROM machines WHERE id = ?", (sb_d["machine_id"],)).fetchone()
            physically_stopped = False
            stop_err = ""
            if m_row is None:
                physically_stopped = True
            else:
                ok_stop, stop_err = stop_managed_sandbox(dict(m_row), sb_d)
                physically_stopped = bool(ok_stop)

            if physically_stopped:
                conn.execute(
                    """
                    UPDATE sandboxes
                    SET status = 'stopped',
                        health_ok = 0,
                        stopped_at = ?,
                        error_message = '因控制面服务重启中断，已执行远端容器销毁并释放卡槽锁',
                        updated_at = ?
                    WHERE id = ?
                    """,
                    (now, now, sb_id),
                )
                stats["stopped_sandboxes"] += 1
            else:
                # SSH temporarily unreachable at startup: never mark fake 'stopped'; expire immediately so reaper retries
                conn.execute(
                    """
                    UPDATE sandboxes
                    SET status = 'running',
                        health_ok = 0,
                        expires_at = ?,
                        error_message = ?,
                        updated_at = ?
                    WHERE id = ?
                    """,
                    (
                        now,
                        f"服务重启回收暂未连通目标节点（{(stop_err or 'SSH 不可达')[:180]}），已置立即过期由后台回收器持续重试销毁",
                        now,
                        sb_id,
                    ),
                )
                stats["deferred_sandboxes"] += 1

        # 3. Reconcile orphaned pipeline_tasks ('queued' / 'running')
        if orphan_tasks:
            cur_t = conn.execute(
                """
                UPDATE pipeline_tasks
                SET status = 'failed',
                    current_step = '服务重启中断',
                    error_message = '因控制面服务重启中断，流水线任务已自动收敛为失败并释放卡槽锁',
                    finished_at = ?,
                    updated_at = ?
                WHERE status IN ('queued', 'running')
                """,
                (now, now),
            )
            stats["failed_tasks"] = int(cur_t.rowcount or 0)

        # 4. Reconcile orphaned releases ('queued' / 'running' / 'building')
        cur_rel = conn.execute(
            """
            UPDATE releases
            SET status = 'failed',
                error_message = '因控制面服务重启中断，镜像构建与发布作业已自动收敛为失败',
                finished_at = ?,
                updated_at = ?
            WHERE status IN ('queued', 'running', 'building')
            """,
            (now, now),
        )
        stats["failed_releases"] = int(cur_rel.rowcount or 0)

        # 5. Reconcile orphaned evolution_exports ('queued' / 'running' / 'building')
        cur_exp = conn.execute(
            """
            UPDATE evolution_exports
            SET status = 'failed',
                privacy_report = CASE WHEN privacy_report = '' THEN '因控制面服务重启中断' ELSE privacy_report END,
                updated_at = ?
            WHERE status IN ('queued', 'running', 'building')
            """,
            (now,),
        )
        stats["failed_exports"] = int(cur_exp.rowcount or 0)

        # 6. Converge any orphan campaign_rounds stuck in 'running' with no queued/running tasks or day0_runs
        orphan_rounds = conn.execute(
            """
            SELECT cr.id, cr.receipt_id, cr.task_id
            FROM campaign_rounds cr
            WHERE cr.decision = 'running'
              AND NOT EXISTS (
                  SELECT 1 FROM pipeline_tasks pt
                  WHERE (pt.round_id = cr.id OR (cr.task_id != '' AND pt.id = cr.task_id))
                    AND pt.status IN ('queued', 'running')
              )
              AND NOT EXISTS (
                  SELECT 1 FROM day0_runs dr
                  LEFT JOIN pipeline_tasks pt ON pt.id = dr.task_id
                  WHERE (pt.round_id = cr.id OR (cr.task_id != '' AND dr.task_id = cr.task_id))
                    AND dr.status IN ('queued', 'running')
              )
            """
        ).fetchall()
        for ornd in orphan_rounds:
            rcp_ref = (ornd["receipt_id"] or "").strip()
            has_rcp = bool(
                rcp_ref
                and conn.execute("SELECT 1 FROM receipts WHERE id = ?", (rcp_ref,)).fetchone()
            )
            conn.execute(
                "UPDATE campaign_rounds SET decision = ?, updated_at = ? WHERE id = ?",
                ("kept" if has_rcp else "rejected", now, ornd["id"]),
            )
            stats["reconciled_rounds"] += 1

        # 7. Smoothly migrate legacy baseline/smoke receipts stuck in 'pending' signoff to 'auto_archived'
        cur_rcp_mig = conn.execute(
            """
            UPDATE receipts
            SET signoff_status = 'auto_archived'
            WHERE phase_tag IN ('baseline', 'smoke') AND signoff_status = 'pending'
            """
        )
        stats["auto_archived_receipts"] = int(cur_rcp_mig.rowcount or 0)

        conn.commit()
        return stats
    finally:
        if close_after:
            conn.close()


@app.on_event("startup")
def _on_startup() -> None:
    global _REAPER_STARTED
    init_db()
    try:
        reconcile_orphan_jobs_on_startup()
    except Exception:
        pass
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
        threading.Thread(target=reconcile_all_component_lineages, daemon=True).start()
        threading.Thread(target=_warmup_ssh_control_masters, daemon=True).start()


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


def _compact_weight_metadata(meta: Any) -> Any:
    if not isinstance(meta, dict):
        return meta
    qc = meta.get("quantConfig")
    if isinstance(qc, dict):
        need_trim = any(
            (isinstance(v, list) and len(v) > 16) or (isinstance(v, dict) and len(v) > 32)
            for v in qc.values()
        )
        if need_trim:
            compact_q = {}
            for k, v in qc.items():
                if isinstance(v, list) and len(v) > 16:
                    compact_q[k] = v[:8]
                    compact_q[f"_{k}Count"] = len(v)
                elif isinstance(v, dict) and len(v) > 32:
                    compact_q[k] = {k2: v[k2] for k2 in list(v.keys())[:12]}
                    compact_q[f"_{k}Count"] = len(v)
                else:
                    compact_q[k] = v
            meta = {**meta, "quantConfig": compact_q}
    return meta


def _row_to_weight(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    d["metadata"] = _compact_weight_metadata(json.loads(d["metadata_json"])) if d.get("metadata_json") else None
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
    payload = json.loads(d.pop("payload_json") or "{}")
    raw_json = d.pop("raw_receipt_json", "") or ""
    logprob_ref = d.pop("logprob_ref_json", "") or ""
    gp_col = d.get("gates_passed")
    gates_passed_val = payload.get("gatesPassed") if gp_col is None and "gatesPassed" in payload else (None if gp_col is None else bool(gp_col))
    phase_tag_val = d["phase_tag"] if d.get("phase_tag") is not None else (payload.get("phaseTag") or "")
    campaign_id_val = d["campaign_id"] if d.get("campaign_id") is not None else (payload.get("campaignId") or "")
    round_id_val = d["round_id"] if d.get("round_id") is not None else (payload.get("roundId") or "")
    is_baseline_val = bool(d.get("is_agent_baseline"))
    signoff_obj = {
        "status": d["signoff_status"],
        "reviewer": d["signoff_reviewer"],
        "note": d["signoff_note"],
        "at": d["signoff_at"],
    }
    return {
        **payload,
        "id": d["id"],
        "schema": d["schema_version"],
        "suiteId": d["suite_id"] if d.get("suite_id") is not None else payload.get("suiteId"),
        "receiptKind": d.get("receipt_kind") or payload.get("receiptKind") or "standard",
        "engine": d["engine"] if d.get("engine") else (payload.get("engine") or ""),
        "version": d["version"] if d.get("version") else (payload.get("version") or ""),
        "model": d["model"] if d.get("model") else (payload.get("model") or ""),
        "hardware": d["hardware"] if d.get("hardware") else (payload.get("hardware") or ""),
        "tpSize": d["tp_size"] if d.get("tp_size") is not None else payload.get("tpSize"),
        "gatesPassed": gates_passed_val,
        "gateCaseCount": int(d["gate_case_count"]) if d.get("gate_case_count") is not None else int(payload.get("gateCaseCount") or 0),
        "gatePassedCount": int(d["gate_passed_count"]) if d.get("gate_passed_count") is not None else int(payload.get("gatePassedCount") or 0),
        "hasRawReceipt": bool(raw_json.strip().startswith("{")),
        "hasLogprobRef": bool(logprob_ref.strip().startswith("{")),
        "taskId": d["task_id"] if d.get("task_id") is not None else (payload.get("taskId") or ""),
        "incumbentReceiptId": d["incumbent_receipt_id"] if d.get("incumbent_receipt_id") is not None else (payload.get("incumbentReceiptId") or ""),
        "verdictStatus": d["verdict_status"] if d.get("verdict_status") else (payload.get("verdictStatus") or ""),
        "weightedTpsGainPct": d.get("weighted_tps_gain_pct") if d.get("weighted_tps_gain_pct") is not None else payload.get("weightedTpsGainPct"),
        "markdownReport": d.get("markdown_report") or payload.get("markdownReport") or "",
        "sandboxId": d["sandbox_id"] if d.get("sandbox_id") is not None else (payload.get("sandboxId") or ""),
        # Governance shell fields unconditionally override **payload after expansion
        "phaseTag": phase_tag_val,
        "phase_tag": phase_tag_val,
        "campaignId": campaign_id_val,
        "campaign_id": campaign_id_val,
        "roundId": round_id_val,
        "round_id": round_id_val,
        "isAgentBaseline": is_baseline_val,
        "is_agent_baseline": is_baseline_val,
        "signoff": signoff_obj,
        "signoff_note": d["signoff_note"] or "",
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


def _enrich_component_versions(
    component_versions: list[dict[str, Any]],
    campaigns: list[dict[str, Any]],
    tasks: list[dict[str, Any]],
    receipts: list[dict[str, Any]],
    day0_runs: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Attach read-only round provenance & measured receipt metrics onto each component version."""
    camp_by_id = {c["id"]: c for c in campaigns if c.get("id")}
    round_by_id: dict[str, tuple[dict[str, Any], dict[str, Any]]] = {}
    round_by_task_id: dict[str, tuple[dict[str, Any], dict[str, Any]]] = {}
    for camp in campaigns:
        for rd in (camp.get("rounds") or []):
            if rd.get("id"):
                round_by_id[rd["id"]] = (camp, rd)
            if rd.get("task_id"):
                round_by_task_id[rd["task_id"]] = (camp, rd)
            for rt in (rd.get("tasks") or []):
                if rt.get("id"):
                    round_by_task_id[rt["id"]] = (camp, rd)

    receipt_by_id = {r["id"]: r for r in receipts if r.get("id")}
    task_by_id = {t["id"]: t for t in tasks if t.get("id")}
    runs_by_suffix: dict[str, list[dict[str, Any]]] = {}
    for dr in day0_runs:
        rid = str(dr.get("id") or "")
        if len(rid) >= 6:
            runs_by_suffix.setdefault(rid[-6:], []).append(dr)

    tasks_by_xe_ver: dict[str, list[dict[str, Any]]] = {}
    for t in tasks:
        xvid = str(t.get("xengine_version_id") or "").strip()
        if xvid:
            tasks_by_xe_ver.setdefault(xvid, []).append(t)

    def _pick_receipt_metrics(rcp: dict[str, Any] | None) -> dict[str, Any] | None:
        if not rcp:
            return None
        pm = rcp.get("primaryMetrics") or {}
        scenarios = rcp.get("scenarios") or []
        s0 = scenarios[0] if scenarios else {}
        ttft = pm.get("ttftP50Ms") if pm.get("ttftP50Ms") is not None else (pm.get("ttftMeanMs") if pm.get("ttftMeanMs") is not None else s0.get("ttftMeanMs"))
        tpot = pm.get("tpotP50Ms") if pm.get("tpotP50Ms") is not None else (pm.get("tpotMeanMs") if pm.get("tpotMeanMs") is not None else s0.get("tpotMeanMs"))
        tps = pm.get("throughputTps") if pm.get("throughputTps") is not None else (pm.get("outputTps") if pm.get("outputTps") is not None else s0.get("outputTps"))
        return {
            "receiptId": rcp.get("id") or "",
            "suiteId": rcp.get("suiteId") or "",
            "ttftMs": ttft,
            "tpotMs": tpot,
            "outputTps": tps,
            "weightedTpsGainPct": rcp.get("weightedTpsGainPct"),
            "gatesPassed": rcp.get("gatesPassed"),
            "verdictStatus": rcp.get("verdictStatus") or "",
            "incumbentReceiptId": rcp.get("incumbentReceiptId") or "",
            "signoffStatus": (rcp.get("signoff") or {}).get("status") or "",
        }

    for cv in component_versions:
        vid = str(cv.get("id") or "")
        st = str(cv.get("source_type") or "")
        branch = str(cv.get("git_branch") or "")
        name = str(cv.get("name") or "")

        matched_task: dict[str, Any] | None = None
        matched_camp: dict[str, Any] | None = None
        matched_round: dict[str, Any] | None = None
        matched_rcp: dict[str, Any] | None = None

        # 1) Direct day0/opt agent run match via ver-day0-<6> or ver-opt-<6>
        if vid.startswith(("ver-day0-", "ver-opt-")):
            suf = vid.rsplit("-", 1)[-1]
            cands = runs_by_suffix.get(suf) or []
            for dr in cands:
                mt = task_by_id.get(dr.get("task_id") or "")
                if mt:
                    matched_task = mt
                    break

        # 2) Tasks referencing this version (prefer tasks that produced a receipt)
        rel_tasks = tasks_by_xe_ver.get(vid) or []
        if not matched_task and rel_tasks:
            with_rcp = [t for t in rel_tasks if t.get("result_receipt_id")]
            matched_task = (with_rcp or rel_tasks)[0]
        elif matched_task and not matched_task.get("result_receipt_id"):
            with_rcp = [t for t in rel_tasks if t.get("result_receipt_id")]
            if with_rcp:
                matched_rcp = receipt_by_id.get(with_rcp[0]["result_receipt_id"])

        if matched_task:
            if matched_task.get("round_id") and matched_task["round_id"] in round_by_id:
                matched_camp, matched_round = round_by_id[matched_task["round_id"]]
            elif matched_task["id"] in round_by_task_id:
                matched_camp, matched_round = round_by_task_id[matched_task["id"]]
            elif matched_task.get("campaign_id") and matched_task["campaign_id"] in camp_by_id:
                matched_camp = camp_by_id[matched_task["campaign_id"]]
            if not matched_rcp and matched_task.get("result_receipt_id"):
                matched_rcp = receipt_by_id.get(matched_task["result_receipt_id"])
            if not matched_rcp and matched_round and matched_round.get("receipt_id") and matched_round.get("task_id") == matched_task.get("id"):
                cand_r = receipt_by_id.get(matched_round["receipt_id"])
                if cand_r and (cand_r.get("taskId") == matched_task.get("id")):
                    matched_rcp = cand_r

        # 3) Fallback: infer round_no from branch/name when task/round was removed or unlinked
        round_no: int | None = int(matched_round["round_no"]) if matched_round and matched_round.get("round_no") else None
        if round_no is None:
            m_br = re.search(r"(?:^|/|\b)r(\d+)(?:/|\b)", f"{branch} {name}", re.IGNORECASE)
            if m_br:
                round_no = int(m_br.group(1))
            else:
                m_cn = re.search(r"第\s*(\d+)\s*轮", name)
                if m_cn:
                    round_no = int(m_cn.group(1))

        # Classify origin_kind & human-readable badge
        if vid.startswith("ver-opt-"):
            origin_kind = "round_opt"
            origin_badge = f"第 {round_no} 轮优化成果" if round_no else "AI 优化成果"
        elif vid.startswith("ver-day0-"):
            origin_kind = "day0"
            origin_badge = f"第 {round_no} 轮 · Day-0 适配" if round_no else "Day-0 架构适配"
        elif vid.startswith("ver-builtin-") or branch == "builtin":
            origin_kind = "builtin"
            origin_badge = "内置离线基线"
        elif vid.startswith("ver-fork-") or cv.get("parent_version_id"):
            origin_kind = "fork"
            origin_badge = f"第 {round_no} 轮分叉" if round_no else "演化分叉"
        elif st == "git":
            origin_kind = "upstream_git"
            origin_badge = "上游 Git 主干"
        elif st == "offline_archive":
            origin_kind = "archive"
            origin_badge = "离线归档包"
        else:
            origin_kind = "custom"
            origin_badge = "本地路径版本"

        cv["origin_kind"] = origin_kind
        cv["origin_badge"] = origin_badge
        cv["origin_round_no"] = round_no
        cv["origin_round_title"] = (matched_round.get("title") or "") if matched_round else ""
        cv["origin_round_decision"] = (matched_round.get("decision") or "") if matched_round else ""
        cv["origin_round_dead_end_reason"] = (matched_round.get("dead_end_reason") or "") if matched_round else ""
        cv["origin_campaign_id"] = (matched_camp.get("id") or "") if matched_camp else ""
        cv["origin_campaign_name"] = (matched_camp.get("name") or "") if matched_camp else ""
        cv["origin_task_id"] = (matched_task.get("id") or "") if matched_task else ""
        cv["origin_receipt_id"] = (matched_rcp.get("id") or "") if matched_rcp else ""
        cv["origin_metrics"] = _pick_receipt_metrics(matched_rcp)

    return component_versions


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
    has_rel_camp_col = _table_has_column(conn, "releases", "campaign_id")
    has_exp_camp_col = _table_has_column(conn, "evolution_exports", "campaign_id")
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
        d["default_suite_id"] = d.get("default_suite_id") or ""
        competitors = json.loads(d.pop("competitor_baselines_json", "[]") or "[]")
        d["competitor_baselines"] = competitors
        d["offload_config"] = json.loads(d.pop("offload_config_json", "{}") or "{}")
        d["sizing_config"] = json.loads(d.pop("sizing_config_json", "{}") or "{}")
        camp_receipt_ids: set[str] = set()
        if (d.get("baseline_receipt_id") or "").strip():
            camp_receipt_ids.add(str(d["baseline_receipt_id"]).strip())
        if (d.get("best_receipt_id") or "").strip():
            camp_receipt_ids.add(str(d["best_receipt_id"]).strip())
        rounds = []
        for rr in conn.execute(
            "SELECT * FROM campaign_rounds WHERE campaign_id = ? ORDER BY round_no ASC, created_at ASC",
            (d["id"],),
        ).fetchall():
            rd = dict(rr)
            if (rd.get("receipt_id") or "").strip():
                camp_receipt_ids.add(str(rd["receipt_id"]).strip())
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
            for tk_item in rd["tasks"]:
                if (tk_item.get("result_receipt_id") or "").strip():
                    camp_receipt_ids.add(str(tk_item["result_receipt_id"]).strip())
            rd["tasks_count"] = len(rd["tasks"])
            rounds.append(rd)
        d["rounds"] = rounds

        for rcp_r in conn.execute("SELECT id FROM receipts WHERE campaign_id = ?", (d["id"],)).fetchall():
            camp_receipt_ids.add(str(rcp_r["id"]).strip())
        for tk_r in conn.execute(
            "SELECT result_receipt_id FROM pipeline_tasks WHERE campaign_id = ? AND result_receipt_id != ''",
            (d["id"],),
        ).fetchall():
            camp_receipt_ids.add(str(tk_r["result_receipt_id"]).strip())
        camp_receipt_ids.discard("")

        rcp_list = sorted(camp_receipt_ids)
        # Count published releases & ready/pushed evolution exports belonging to this campaign
        if rcp_list:
            rph = ",".join("?" for _ in rcp_list)
            if has_rel_camp_col:
                rel_cnt = int(
                    conn.execute(
                        f"SELECT COUNT(DISTINCT id) FROM releases WHERE status = 'published' AND (campaign_id = ? OR receipt_id IN ({rph}))",
                        (d["id"], *rcp_list),
                    ).fetchone()[0]
                    or 0
                )
            else:
                rel_cnt = int(
                    conn.execute(
                        f"SELECT COUNT(DISTINCT id) FROM releases WHERE status = 'published' AND receipt_id IN ({rph})",
                        rcp_list,
                    ).fetchone()[0]
                    or 0
                )
            if has_exp_camp_col:
                exp_cnt = int(
                    conn.execute(
                        f"SELECT COUNT(DISTINCT id) FROM evolution_exports WHERE status IN ('ready', 'pushed') AND (campaign_id = ? OR receipt_id IN ({rph}))",
                        (d["id"], *rcp_list),
                    ).fetchone()[0]
                    or 0
                )
            else:
                exp_cnt = int(
                    conn.execute(
                        f"SELECT COUNT(DISTINCT id) FROM evolution_exports WHERE status IN ('ready', 'pushed') AND receipt_id IN ({rph})",
                        rcp_list,
                    ).fetchone()[0]
                    or 0
                )
        else:
            rel_cnt = (
                int(
                    conn.execute(
                        "SELECT COUNT(DISTINCT id) FROM releases WHERE status = 'published' AND campaign_id = ?",
                        (d["id"],),
                    ).fetchone()[0]
                    or 0
                )
                if has_rel_camp_col
                else 0
            )
            exp_cnt = (
                int(
                    conn.execute(
                        "SELECT COUNT(DISTINCT id) FROM evolution_exports WHERE status IN ('ready', 'pushed') AND campaign_id = ?",
                        (d["id"],),
                    ).fetchone()[0]
                    or 0
                )
                if has_exp_camp_col
                else 0
            )

        d["delivered_releases_count"] = rel_cnt
        d["delivered_exports_count"] = exp_cnt
        d["has_delivered"] = bool((rel_cnt + exp_cnt) > 0)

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
    d["campaign_id"] = d.get("campaign_id") or ""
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
    d["campaign_id"] = d.get("campaign_id") or ""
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


class RoleResetRequest(BaseModel):
    keep_models: bool = False


class ReceiptSignoffRequest(BaseModel):
    status: str = Field(..., pattern="^(pending|approved|rejected)$")
    reviewer: str = Field(..., min_length=1, max_length=64)
    note: str = ""
    bind_baseline: bool = False
    stop_sandbox: bool = True
    keep_sandbox_30m: bool = False
    create_issue: bool = False
    issue_title: str = ""
    issue_summary: str = ""
    issue_server: str = ""
    issue_tags: list[str] = Field(default_factory=list)


SignoffRequest = ReceiptSignoffRequest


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
    external_cache_type: str = "none"
    external_cache_path: str = ""
    external_cache_gb: float | None = None
    offload_config: dict[str, Any] = Field(default_factory=dict)


class ReleaseCreate(BaseModel):
    tag: str = Field(..., min_length=3, max_length=64)
    name: str = ""
    receipt_id: str = Field(..., min_length=1)
    machine_id: str = Field(..., min_length=1)
    campaign_id: str = ""
    component_version_id: str = ""
    registry: str = Field("ghcr.io/eeroeternal", min_length=1, max_length=200)
    base_image_uri: str = ""
    backend: str = ""
    published_by: str = "杨家玮"
    push_now: bool = False


class ComponentVersionCreate(BaseModel):
    component: str = Field(..., pattern="^(xengine|evolith|evalith)$")
    name: str = Field(..., min_length=1, max_length=120)
    source_type: str = Field("local_path", pattern="^(offline_archive|local_path|remote_path|git)$")
    repo_url: str = ""
    git_ref: str = "main"
    artifact_path: str = ""
    artifact_machine_id: str = ""
    parent_version_id: str = ""
    git_branch: str = ""
    is_default: bool = False
    notes: str = ""
    auto_resolve: bool = True


class ComponentVersionUpdate(BaseModel):
    name: str | None = None
    source_type: str | None = Field(None, pattern="^(offline_archive|local_path|remote_path|git)$")
    repo_url: str | None = None
    git_ref: str | None = None
    artifact_path: str | None = None
    artifact_machine_id: str | None = None
    parent_version_id: str | None = None
    git_branch: str | None = None
    lineage_status: str | None = Field(None, pattern="^(active|promoted|reverted)$")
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
    repo_path: str = ""
    component_version_id: str = ""
    campaign_id: str = ""
    machine_id: str = ""
    base_commit: str = ""


class InitEvolutionWorkspaceRequest(BaseModel):
    component_version_id: str = Field(..., min_length=1)
    branch_name: str = Field(..., min_length=1, max_length=80)
    machine_id: str = ""
    register_component_version: bool = True
    version_name: str = ""


class EvolutionExportCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=140)
    component: str = Field("xengine", pattern="^(xengine|evolith|evalith)$")
    component_version_id: str = ""
    campaign_id: str = ""
    machine_id: str = ""
    repo_path: str = ""
    base_commit: str = ""
    export_mode: str = Field("offline_bundle", pattern="^(offline_bundle|squash_patch|online_push)$")
    receipt_id: str = ""
    remote_url: str = ""
    target_branch: str = ""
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
    default_suite_id: str = ""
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
    base_image_id: str | None = None
    xengine_version_id: str | None = None
    evalith_version_id: str | None = None
    evolith_version_id: str | None = None
    default_suite_id: str | None = None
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
    round_type: str = Field("general", pattern="^(general|onboarding_baseline|l1_config|l2_cache_storage|l3_kernel_runtime|l4_algorithm|day0_bringup)$")
    ladder_level: str = Field("", pattern="^(|Baseline|L1|L2|L3|L4|Day0)$")
    title: str = Field(..., min_length=1, max_length=180)
    hypothesis: str = ""
    git_branch: str = ""
    git_commit: str = ""
    git_diff_stat: str = ""


class CampaignRoundUpdate(BaseModel):
    round_type: str | None = Field(None, pattern="^(general|onboarding_baseline|l1_config|l2_cache_storage|l3_kernel_runtime|l4_algorithm|day0_bringup)$")
    title: str | None = None
    hypothesis: str | None = None
    ladder_level: str | None = Field(None, pattern="^(|Baseline|L1|L2|L3|L4|Day0)$")
    git_branch: str | None = None
    git_commit: str | None = None
    git_diff_stat: str | None = None
    decision: str | None = Field(None, pattern="^(planned|running|awaiting_review|promoted|kept|reverted_dead_end|rejected)$")
    dead_end_reason: str | None = None


# ── Bootstrap / Health ──

@app.get("/api/health")
def api_health() -> dict[str, Any]:
    return {"ok": True, "service": "xforge-backend", "timeUtc": utc_now()}


@app.get("/api/poll/active")
def api_poll_active() -> dict[str, Any]:
    """Lightweight active-job summary polling endpoint (< 8KB; never reads log_text or raw_receipt_json)."""
    conn = get_conn()
    try:
        running_tasks = int(
            conn.execute("SELECT COUNT(*) FROM pipeline_tasks WHERE status IN ('queued', 'running')").fetchone()[0]
        )
        running_day0 = int(
            conn.execute("SELECT COUNT(*) FROM day0_runs WHERE status IN ('queued', 'running')").fetchone()[0]
        )
        running_sandboxes = int(
            conn.execute("SELECT COUNT(*) FROM sandboxes WHERE status IN ('starting', 'running')").fetchone()[0]
        )
        building_releases = int(
            conn.execute("SELECT COUNT(*) FROM releases WHERE status IN ('queued', 'running', 'building')").fetchone()[0]
        )
        building_exports = int(
            conn.execute(
                "SELECT COUNT(*) FROM evolution_exports WHERE status IN ('queued', 'running', 'building')"
            ).fetchone()[0]
        )
        pending_reviews = int(
            conn.execute("SELECT COUNT(*) FROM receipts WHERE signoff_status = 'pending'").fetchone()[0]
        )
        open_issues = int(
            conn.execute("SELECT COUNT(*) FROM issues WHERE status IN ('open', 'in-progress')").fetchone()[0]
        )

        active_tasks = [
            {
                "id": r["id"],
                "name": (r["name"] or "")[:80],
                "task_mode": r["task_mode"],
                "machine_id": r["machine_id"],
                "gpu_indices": r["gpu_indices"],
                "weight_id": r["weight_id"],
                "sandbox_id": r["sandbox_id"] or "",
                "campaign_id": r["campaign_id"] or "",
                "round_id": r["round_id"] or "",
                "status": r["status"],
                "current_step": (r["current_step"] or "")[:80],
                "started_at": r["started_at"],
                "updated_at": r["updated_at"],
            }
            for r in conn.execute(
                """
                SELECT id, name, task_mode, machine_id, gpu_indices, weight_id,
                       sandbox_id, campaign_id, round_id, status, current_step, started_at, updated_at
                FROM pipeline_tasks
                WHERE status IN ('queued', 'running')
                ORDER BY updated_at DESC
                LIMIT 10
                """
            ).fetchall()
        ]

        active_day0_runs = [
            {
                "id": r["id"],
                "task_id": r["task_id"],
                "campaign_id": r["campaign_id"] or "",
                "machine_id": r["machine_id"] or "",
                "attempt_no": r["attempt_no"],
                "status": r["status"],
                "backend": r["backend"] or "",
                "model_type": (r["model_type"] or "")[:48],
                "ai_model_label": (r["ai_model_label"] or "")[:64],
                "current_step": int(r["current_step"] or 0),
                "total_tokens_est": int(r["total_tokens_est"] or 0),
                "started_at": r["started_at"],
                "updated_at": r["updated_at"],
            }
            for r in conn.execute(
                """
                SELECT id, task_id, campaign_id, machine_id, attempt_no, status,
                       backend, model_type, ai_model_label, current_step, total_tokens_est,
                       started_at, updated_at
                FROM day0_runs
                WHERE status IN ('queued', 'running')
                ORDER BY updated_at DESC
                LIMIT 10
                """
            ).fetchall()
        ]

        active_sandboxes = [
            {
                "id": r["id"],
                "name": (r["name"] or "")[:64],
                "machine_id": r["machine_id"],
                "weight_id": r["weight_id"],
                "gpu_indices": r["gpu_indices"],
                "serve_port": r["serve_port"],
                "served_model_name": (r["served_model_name"] or "")[:64],
                "container_name": r["container_name"],
                "endpoint_url": r["endpoint_url"],
                "status": r["status"],
                "health_ok": None if r["health_ok"] is None else bool(r["health_ok"]),
                "expires_at": r["expires_at"],
                "updated_at": r["updated_at"],
            }
            for r in conn.execute(
                """
                SELECT id, name, machine_id, weight_id, gpu_indices, serve_port,
                       served_model_name, container_name, endpoint_url, status,
                       health_ok, expires_at, updated_at
                FROM sandboxes
                WHERE status IN ('starting', 'running')
                ORDER BY updated_at DESC
                LIMIT 10
                """
            ).fetchall()
        ]

        # Compute deterministic short hash over lightweight metadata aggregates (zero blob reads)
        fp_parts: list[str] = [
            f"counts:{running_tasks},{running_day0},{running_sandboxes},{building_releases},{building_exports},{pending_reviews},{open_issues}"
        ]
        for tbl in (
            "machines",
            "model_weights",
            "component_versions",
            "base_images",
            "offline_envs",
            "optimization_campaigns",
            "campaign_rounds",
            "pipeline_tasks",
            "sandboxes",
            "releases",
            "evolution_exports",
            "issues",
        ):
            agg = conn.execute(f"SELECT COUNT(*), COALESCE(MAX(updated_at), '') FROM {tbl}").fetchone()
            fp_parts.append(f"{tbl}:{agg[0]}:{agg[1]}")
        d0_agg = conn.execute(
            "SELECT COUNT(*), COALESCE(MAX(updated_at), ''), COALESCE(SUM(current_step), 0) FROM day0_runs"
        ).fetchone()
        fp_parts.append(f"day0:{d0_agg[0]}:{d0_agg[1]}:{d0_agg[2]}")
        ev_max = conn.execute("SELECT COALESCE(MAX(id), 0) FROM agent_events").fetchone()[0]
        fp_parts.append(f"events:{ev_max}")
        rcp_agg = conn.execute(
            """
            SELECT COUNT(*), COALESCE(MAX(imported_at), ''), COALESCE(MAX(signoff_at), ''),
                   COALESCE(SUM(is_agent_baseline), 0),
                   COALESCE(GROUP_CONCAT(id || ':' || signoff_status || ':' || COALESCE(phase_tag, '') || ':' || COALESCE(campaign_id, '') || ':' || COALESCE(round_id, '') || ':' || COALESCE(signoff_note, ''), '|'), '')
            FROM (SELECT id, imported_at, signoff_at, is_agent_baseline, signoff_status, phase_tag, campaign_id, round_id, signoff_note FROM receipts ORDER BY id DESC LIMIT 60)
            """
        ).fetchone()
        rcp_total = conn.execute("SELECT COUNT(*) FROM receipts").fetchone()[0]
        fp_parts.append(f"receipts:{rcp_total}:{rcp_agg[1]}:{rcp_agg[2]}:{rcp_agg[3]}:{rcp_agg[4]}")
        state_version = hashlib.sha256(";".join(fp_parts).encode("utf-8")).hexdigest()[:12]
    finally:
        conn.close()

    has_active = bool(
        running_tasks > 0
        or running_day0 > 0
        or running_sandboxes > 0
        or building_releases > 0
        or building_exports > 0
    )
    return {
        "ok": True,
        "server_time_utc": utc_now(),
        "has_active": has_active,
        "state_version": state_version,
        "counts": {
            "running_tasks": running_tasks,
            "running_day0": running_day0,
            "running_sandboxes": running_sandboxes,
            "pending_reviews": pending_reviews,
            "open_issues": open_issues,
        },
        "active_tasks": active_tasks,
        "active_day0_runs": active_day0_runs,
        "active_sandboxes": active_sandboxes,
    }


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
                row_to_day0_run(r, compact=True)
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
    component_versions = _enrich_component_versions(
        component_versions,
        campaigns=campaigns,
        tasks=tasks,
        receipts=receipts,
        day0_runs=day0_runs,
    )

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
        m = conn.execute("SELECT id, name FROM machines WHERE id = ?", (machine_id,)).fetchone()
        if not m:
            raise HTTPException(status_code=404, detail="未找到目标算力机器")

        ref_checks = [
            ("模型权重", "SELECT COUNT(*) FROM model_weights WHERE machine_id = ?", (machine_id,)),
            ("优化项目", "SELECT COUNT(*) FROM optimization_campaigns WHERE machine_id = ?", (machine_id,)),
            ("流水线任务", "SELECT COUNT(*) FROM pipeline_tasks WHERE machine_id = ?", (machine_id,)),
            ("受管沙箱", "SELECT COUNT(*) FROM sandboxes WHERE machine_id = ?", (machine_id,)),
            ("镜像发布记录", "SELECT COUNT(*) FROM releases WHERE machine_id = ?", (machine_id,)),
            ("离线运行依赖", "SELECT COUNT(*) FROM offline_envs WHERE machine_id = ?", (machine_id,)),
            ("组件版本制品", "SELECT COUNT(*) FROM component_versions WHERE artifact_machine_id = ?", (machine_id,)),
            ("代码成果导出", "SELECT COUNT(*) FROM evolution_exports WHERE machine_id = ?", (machine_id,)),
        ]
        hit_refs: list[str] = []
        for label, sql, params in ref_checks:
            cnt = int(conn.execute(sql, params).fetchone()[0] or 0)
            if cnt > 0:
                hit_refs.append(f"{label} {cnt} 条")
        if hit_refs:
            raise HTTPException(
                status_code=409,
                detail=_three_part_msg(
                    f"无法删除算力机器「{m['name']}」",
                    f"该节点仍被以下资产或作业记录关联引用：{'、'.join(hit_refs)}",
                    "请先停止并删除关联沙箱，清理或解绑该节点下的模型权重、优化项目、流水线任务、离线依赖、组件版本与发布/导出记录后再执行删除。",
                ),
            )

        conn.execute("UPDATE day0_runs SET machine_id = '' WHERE machine_id = ?", (machine_id,))
        conn.execute("DELETE FROM machines WHERE id = ?", (machine_id,))
        conn.commit()
        return {"deleted": True, "id": machine_id}
    except sqlite3.IntegrityError as exc:
        conn.rollback()
        raise HTTPException(
            status_code=409,
            detail=_three_part_msg(
                f"无法删除算力机器 ({machine_id})",
                "数据库中仍存在受外键约束保护的关联资产或历史作业记录",
                "请先解绑或清理关联的模型权重、沙箱、任务与交付记录后再删除。",
            ),
        ) from exc
    finally:
        conn.close()


@app.post("/api/machines/{machine_id}/probe")
def api_probe_machine(machine_id: str) -> dict[str, Any]:
    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM machines WHERE id = ?", (machine_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="未找到目标算力机器")
        _assert_machine_not_forbidden(row, "硬件与遥测探测")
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
        _assert_machine_not_forbidden(row, "存储与内存水位探测")
        m = dict(row)
    finally:
        conn.close()
    check_path = str((body or {}).get("check_path") or "").strip()
    ok, data, err = probe_machine_storage(m, check_path=check_path)
    if ok and isinstance(data, dict):
        conn = get_conn()
        try:
            prev_raw = m.get("last_probe_json")
            prev_obj: dict[str, Any] = {}
            if prev_raw:
                try:
                    parsed = json.loads(prev_raw)
                    if isinstance(parsed, dict) and not parsed.get("error"):
                        prev_obj = parsed
                except Exception:
                    prev_obj = {}
            if data.get("memAvailableGiB") is not None:
                prev_obj["memAvailableGiB"] = data["memAvailableGiB"]
            if data.get("memTotalGiB") is not None:
                prev_obj["memTotalGiB"] = data["memTotalGiB"]
            if isinstance(data.get("mounts"), list):
                prev_obj["mounts"] = data["mounts"]
            conn.execute(
                "UPDATE machines SET last_probe_json = ?, updated_at = ? WHERE id = ?",
                (json.dumps(prev_obj, ensure_ascii=False), utc_now(), machine_id),
            )
            conn.commit()
        finally:
            conn.close()
    return {"ok": ok, "machineId": machine_id, "machineName": m["name"], "storage": data, "error": err}


@app.post("/api/machines/{machine_id}/scan-weights")
def api_scan_weights(machine_id: str, body: ScanWeightsRequest) -> dict[str, Any]:
    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM machines WHERE id = ?", (machine_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="未找到目标算力机器")
        _assert_machine_not_forbidden(row, "模型权重目录扫描")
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
        w = conn.execute("SELECT id, name FROM model_weights WHERE id = ?", (weight_id,)).fetchone()
        if not w:
            raise HTTPException(status_code=404, detail="未找到目标模型权重记录")

        ref_checks = [
            ("优化项目", "SELECT COUNT(*) FROM optimization_campaigns WHERE weight_id = ?", (weight_id,)),
            ("流水线任务", "SELECT COUNT(*) FROM pipeline_tasks WHERE weight_id = ?", (weight_id,)),
            ("受管沙箱", "SELECT COUNT(*) FROM sandboxes WHERE weight_id = ?", (weight_id,)),
        ]
        hit_refs: list[str] = []
        for label, sql, params in ref_checks:
            cnt = int(conn.execute(sql, params).fetchone()[0] or 0)
            if cnt > 0:
                hit_refs.append(f"{label} {cnt} 条")
        if hit_refs:
            raise HTTPException(
                status_code=409,
                detail=_three_part_msg(
                    f"无法删除模型权重「{w['name']}」",
                    f"该模型权重仍被以下记录引用：{'、'.join(hit_refs)}",
                    "请先停止并删除关联受管沙箱，清理或解绑关联的流水线任务与优化项目后再执行删除（仅移除数据库登记，不删除宿主机磁盘文件）。",
                ),
            )

        conn.execute("UPDATE day0_runs SET weight_id = '' WHERE weight_id = ?", (weight_id,))
        conn.execute("DELETE FROM model_weights WHERE id = ?", (weight_id,))
        conn.commit()
        return {"deleted": True, "id": weight_id, "diskFilesDeleted": False}
    except sqlite3.IntegrityError as exc:
        conn.rollback()
        raise HTTPException(
            status_code=409,
            detail=_three_part_msg(
                f"无法删除模型权重 ({weight_id})",
                "该权重仍被优化项目、流水线任务或受管沙箱外键引用",
                "请先清理或解绑关联项目、任务与沙箱后再删除。",
            ),
        ) from exc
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
        _assert_machine_not_forbidden(m, "模型权重结构探测")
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


@app.post("/api/ai/roles/{role_key}/reset")
def reset_role_binding(role_key: str, body: RoleResetRequest | None = None) -> dict[str, Any]:
    conn = get_conn()
    try:
        existing = conn.execute("SELECT * FROM agent_role_bindings WHERE role_key = ?", (role_key,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="未找到目标 Agent 角色")
        now = utc_now()
        default_cfg = dict(DEFAULT_RUNTIME_CONFIG)
        primary_id = None
        fallback_id = None
        if body and body.keep_models:
            for col, attr in (("primary_model_id", "primary"), ("fallback_model_id", "fallback")):
                cand = existing[col]
                if cand and conn.execute("SELECT 1 FROM ai_models WHERE id = ? AND enabled = 1", (cand,)).fetchone():
                    if attr == "primary":
                        primary_id = cand
                    else:
                        fallback_id = cand
        conn.execute(
            """
            UPDATE agent_role_bindings
            SET primary_model_id = ?, fallback_model_id = ?, runtime_config_json = ?, auto_trigger_enabled = 1, updated_at = ?
            WHERE role_key = ?
            """,
            (primary_id, fallback_id, json.dumps(default_cfg, ensure_ascii=False), now, role_key),
        )
        conn.commit()
        row = dict(conn.execute("SELECT * FROM agent_role_bindings WHERE role_key = ?", (role_key,)).fetchone())
        row["ok"] = True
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
    fp = raw.get("fingerprint") if isinstance(raw.get("fingerprint"), dict) else {}
    gates = raw.get("gates") if isinstance(raw.get("gates"), dict) else {}
    norm_scenarios, primary_metrics, agent_trace = normalize_receipt_scenarios_and_metrics(raw)

    gp_val = gates.get("passed") if "passed" in gates else (gates.get("all_passed") if "all_passed" in gates else raw.get("gates_passed"))
    normalized: dict[str, Any] = {
        "id": rid,
        "schema": schema,
        "suiteId": raw.get("suite_id") or raw.get("suiteId"),
        "receiptKind": raw.get("receipt_kind") or "imported",
        "createdAt": raw.get("created_at_utc") or utc_now(),
        "engine": fp.get("engine") or raw.get("engine") or "unknown",
        "version": fp.get("version") or raw.get("version") or raw.get("run_key") or "unknown",
        "model": fp.get("model") or raw.get("model") or "unknown",
        "hardware": fp.get("hardware") or raw.get("hardware") or "unknown",
        "tpSize": fp.get("tp_size") if fp.get("tp_size") is not None else raw.get("tp_size"),
        "gatesPassed": gp_val,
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
        "primaryMetrics": primary_metrics,
        "scenarios": norm_scenarios,
        "sourceFile": f"uploaded:{body.filename}",
    }
    if agent_trace:
        normalized["agentTrace"] = agent_trace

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
def signoff_receipt(receipt_id: str, body: ReceiptSignoffRequest) -> dict[str, Any]:
    now = utc_now()
    stopped_sandbox_name = ""
    kept_sandbox_expires_at = ""
    created_issue_obj: dict[str, Any] | None = None
    conn = get_conn()
    try:
        conn.execute("BEGIN IMMEDIATE")
        existing = conn.execute("SELECT * FROM receipts WHERE id = ?", (receipt_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="未找到目标验证报告")

        if body.status == "approved" and existing["gates_passed"] != 1:
            raise HTTPException(
                status_code=409,
                detail=_three_part_msg(
                    f"拒绝将未通过门控的验证报告 {receipt_id} 签核为「批准 (approved)」",
                    f"该报告 Evalith 正确性门控结果为 gates_passed={existing['gates_passed']}（通过 {existing['gate_passed_count']}/{existing['gate_case_count']} 项），未通过门控的报告严禁批准放行",
                    "请将签核结论调整为「退回 (rejected)」并创建问题单，待修复代码重新跑通全部门控后再批准签核。",
                ),
            )

        if body.status in ("pending", "rejected"):
            rel_refs = conn.execute(
                "SELECT id, tag, status FROM releases WHERE receipt_id = ? AND status != 'failed'",
                (receipt_id,),
            ).fetchall()
            exp_refs = conn.execute(
                "SELECT id, name, status FROM evolution_exports WHERE receipt_id = ? AND status != 'failed'",
                (receipt_id,),
            ).fetchall()
            if rel_refs or exp_refs:
                ref_items: list[str] = []
                for rr in rel_refs:
                    ref_items.append(f"镜像发布 Tag「{rr['tag']}」（状态={rr['status']}）")
                for er in exp_refs:
                    ref_items.append(f"代码演化导出「{er['name']}」({er['id']}，状态={er['status']})")
                raise HTTPException(
                    status_code=409,
                    detail=_three_part_msg(
                        f"拒绝撤销或退回已被交付产物引用的验证报告 ({receipt_id})",
                        f"该报告已作为正式交付审计凭据被锁定：{'；'.join(ref_items[:4])}",
                        "请先在「镜像与成果交付」中删除关联的镜像发布记录或代码成果导出记录后再执行撤销或退回。",
                    ),
                )

        camp_id = (existing["campaign_id"] or "").strip()
        camp_row = conn.execute("SELECT * FROM optimization_campaigns WHERE id = ?", (camp_id,)).fetchone() if camp_id else None
        camp_base_rid = (camp_row["baseline_receipt_id"] or "").strip() if camp_row else ""

        if body.status == "approved":
            baseline_val = 1 if body.bind_baseline else int(existing["is_agent_baseline"] or 0)
        else:
            if camp_base_rid and existing["id"] == camp_base_rid:
                baseline_val = int(existing["is_agent_baseline"] or 0)
            else:
                baseline_val = 0

        conn.execute(
            """
            UPDATE receipts
            SET signoff_status = ?, signoff_reviewer = ?, signoff_note = ?, signoff_at = ?, is_agent_baseline = ?
            WHERE id = ?
            """,
            (body.status, body.reviewer.strip(), body.note.strip(), now, baseline_val, receipt_id),
        )

        if body.status == "rejected" and body.create_issue:
            date_part = now[:10]
            cnt = int(conn.execute("SELECT COUNT(*) FROM issues WHERE date = ?", (date_part,)).fetchone()[0] or 0) + 1
            iid = f"{date_part}-{cnt:03d}"
            while conn.execute("SELECT 1 FROM issues WHERE id = ?", (iid,)).fetchone():
                cnt += 1
                iid = f"{date_part}-{cnt:03d}"
            eff_title = (
                body.issue_title.strip()
                or f"[{existing['model'] or receipt_id}] 验收退回：{body.note.strip()[:80] or '待复核修复'}"
            )
            eff_summary = body.issue_summary.strip() or body.note.strip() or f"人工验收台退回报告 {receipt_id}"
            eff_server = body.issue_server.strip() or (existing["hardware"] or "").split(" ")[0].strip()
            merged_tags = list(
                dict.fromkeys(
                    [t.strip() for t in (body.issue_tags or []) if str(t).strip()]
                    + ([camp_id] if camp_id else [])
                )
            )
            conn.execute(
                """
                INSERT INTO issues
                (id, title, date, status, stage, server, receipt_id, tags_json, summary, source_file, created_at, updated_at)
                VALUES (?, ?, ?, 'open', 'stage-review', ?, ?, ?, ?, 'xforge_signoff', ?, ?)
                """,
                (
                    iid,
                    eff_title,
                    date_part,
                    eff_server,
                    receipt_id,
                    json.dumps(merged_tags, ensure_ascii=False),
                    eff_summary,
                    now,
                    now,
                ),
            )
            created_issue_obj = _row_to_issue(conn.execute("SELECT * FROM issues WHERE id = ?", (iid,)).fetchone())

        if existing["task_id"]:
            new_task_status = "completed" if body.status == "approved" else "failed" if body.status == "rejected" else "awaiting_review"
            new_step = "人工签核通过" if body.status == "approved" else "人工验收退回" if body.status == "rejected" else "待人工确认"
            conn.execute(
                "UPDATE pipeline_tasks SET status = ?, current_step = ?, updated_at = ? WHERE id = ?",
                (new_task_status, new_step, now, existing["task_id"]),
            )

        if existing["round_id"]:
            if body.status == "approved":
                conn.execute(
                    "UPDATE campaign_rounds SET decision = 'promoted', dead_end_reason = '', updated_at = ? WHERE id = ?",
                    (now, existing["round_id"]),
                )
            elif body.status == "rejected":
                conn.execute(
                    "UPDATE campaign_rounds SET decision = 'rejected', dead_end_reason = CASE WHEN ? != '' THEN ? ELSE dead_end_reason END, updated_at = ? WHERE id = ?",
                    (body.note.strip(), body.note.strip(), now, existing["round_id"]),
                )
            else:
                conn.execute(
                    "UPDATE campaign_rounds SET decision = 'awaiting_review', updated_at = ? WHERE id = ?",
                    (now, existing["round_id"]),
                )

        if camp_row:
            camp_best_rid = (camp_row["best_receipt_id"] or "").strip()
            new_best_rid = camp_best_rid
            new_camp_status = camp_row["status"]
            is_baseline_rcp = bool(
                (camp_base_rid and existing["id"] == camp_base_rid)
                or (existing["phase_tag"] or "") == "baseline"
            )
            if body.status == "approved":
                if not is_baseline_rcp:
                    new_camp_status = "milestone_signed"
                    if not camp_best_rid or camp_best_rid == camp_base_rid or camp_best_rid == receipt_id:
                        new_best_rid = receipt_id
                    else:
                        old_best_r = conn.execute("SELECT * FROM receipts WHERE id = ?", (camp_best_rid,)).fetchone()
                        if not old_best_r or (old_best_r["signoff_status"] or "") != "approved":
                            new_best_rid = receipt_id
                        else:
                            cur_m = extract_receipt_metrics(dict(existing))
                            old_m = extract_receipt_metrics(dict(old_best_r))
                            not_worse = (
                                (cur_m.get("tpotMs") is not None and old_m.get("tpotMs") is not None and cur_m["tpotMs"] <= old_m["tpotMs"])
                                or (cur_m.get("throughputTps") is not None and old_m.get("throughputTps") is not None and cur_m["throughputTps"] >= old_m["throughputTps"])
                                or (cur_m.get("tpotMs") is None and cur_m.get("throughputTps") is None)
                            )
                            if not_worse:
                                new_best_rid = receipt_id
                elif not camp_best_rid:
                    new_best_rid = receipt_id
            else:
                rem_approved = conn.execute(
                    """
                    SELECT * FROM receipts
                    WHERE campaign_id = ?
                      AND id != ?
                      AND signoff_status = 'approved'
                      AND gates_passed = 1
                      AND COALESCE(phase_tag, '') != 'baseline'
                      AND id != ?
                    ORDER BY signoff_at DESC, imported_at DESC
                    """,
                    (camp_id, receipt_id, camp_base_rid),
                ).fetchall()
                if rem_approved:
                    best_cand = rem_approved[0]
                    best_cand_m = extract_receipt_metrics(dict(best_cand))
                    for cand_r in rem_approved[1:]:
                        cm = extract_receipt_metrics(dict(cand_r))
                        if (
                            (cm.get("throughputTps") and best_cand_m.get("throughputTps") and cm["throughputTps"] > best_cand_m["throughputTps"])
                            or (cm.get("tpotMs") and best_cand_m.get("tpotMs") and cm["tpotMs"] < best_cand_m["tpotMs"])
                        ):
                            best_cand = cand_r
                            best_cand_m = cm
                    new_best_rid = best_cand["id"]
                    if new_camp_status != "archived":
                        new_camp_status = "milestone_signed"
                else:
                    new_best_rid = camp_base_rid
                    if new_camp_status == "milestone_signed":
                        new_camp_status = "active"

            conn.execute(
                "UPDATE optimization_campaigns SET best_receipt_id = ?, status = ?, updated_at = ? WHERE id = ?",
                (new_best_rid, new_camp_status, now, camp_id),
            )
            _sync_campaign_active_xengine_version_in_tx(
                conn,
                camp_id,
                now,
                reverted_round_id=(existing["round_id"] or "") if body.status == "rejected" else "",
                promoted_round_id=(existing["round_id"] or "") if body.status == "approved" else "",
            )
            _recompute_campaign_roofline_in_tx(conn, camp_id, now)

        sb_row = None
        machine_row = None
        sb_id = (existing["sandbox_id"] or "").strip()
        if sb_id and body.status in ("approved", "rejected"):
            sb = conn.execute(
                "SELECT * FROM sandboxes WHERE id = ? AND status IN ('starting', 'running')",
                (sb_id,),
            ).fetchone()
            if sb:
                keep_on_reject = (body.status == "rejected") and (body.keep_sandbox_30m or (not body.stop_sandbox))
                if keep_on_reject:
                    kept_sandbox_expires_at = compute_expiry_utc_minutes(30)
                    conn.execute(
                        "UPDATE sandboxes SET expires_at = ?, updated_at = ? WHERE id = ?",
                        (kept_sandbox_expires_at, now, sb["id"]),
                    )
                elif body.stop_sandbox:
                    sb_row = dict(sb)
                    m = conn.execute("SELECT * FROM machines WHERE id = ?", (sb["machine_id"],)).fetchone()
                    machine_row = dict(m) if m else None
        conn.commit()
    except Exception:
        if conn.in_transaction:
            conn.rollback()
        raise
    finally:
        conn.close()

    if sb_row:
        if machine_row:
            ok_st, _ = stop_managed_sandbox(machine_row, sb_row)
        else:
            ok_st = True
        if ok_st:
            stopped_sandbox_name = sb_row["container_name"]
            stop_ts = utc_now()
            conn = get_conn()
            try:
                conn.execute(
                    "UPDATE sandboxes SET status = 'stopped', health_ok = 0, stopped_at = ?, updated_at = ? WHERE id = ?",
                    (stop_ts, stop_ts, sb_row["id"]),
                )
                conn.commit()
            finally:
                conn.close()

    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM receipts WHERE id = ?", (receipt_id,)).fetchone()
        res = _row_to_receipt(row)
        res["stoppedSandbox"] = stopped_sandbox_name
        if kept_sandbox_expires_at:
            res["sandboxExpiresAt"] = kept_sandbox_expires_at
        if created_issue_obj is not None:
            res["createdIssue"] = created_issue_obj
        return res
    finally:
        conn.close()


@app.post("/api/receipts/{receipt_id}/baseline")
def toggle_receipt_baseline(receipt_id: str, body: BaselineToggle) -> dict[str, Any]:
    now = utc_now()
    conn = get_conn()
    try:
        conn.execute("BEGIN IMMEDIATE")
        ex = conn.execute("SELECT * FROM receipts WHERE id = ?", (receipt_id,)).fetchone()
        if not ex:
            raise HTTPException(status_code=404, detail="未找到目标验证报告")
        new_flag = 1 if body.is_agent_baseline else 0
        conn.execute("UPDATE receipts SET is_agent_baseline = ? WHERE id = ?", (new_flag, receipt_id))
        cid = (ex["campaign_id"] or "").strip()
        if cid:
            camp_r = conn.execute("SELECT baseline_receipt_id, best_receipt_id FROM optimization_campaigns WHERE id = ?", (cid,)).fetchone()
            if camp_r:
                c_base = (camp_r["baseline_receipt_id"] or "").strip()
                c_best = (camp_r["best_receipt_id"] or "").strip()
                if new_flag == 1:
                    c_base = receipt_id
                    if not c_best:
                        c_best = receipt_id
                elif c_base == receipt_id:
                    fb = conn.execute(
                        "SELECT id FROM receipts WHERE campaign_id = ? AND id != ? AND is_agent_baseline = 1 ORDER BY imported_at DESC LIMIT 1",
                        (cid, receipt_id),
                    ).fetchone()
                    c_base = fb["id"] if fb else ""
                    if c_best == receipt_id and (ex["signoff_status"] or "") != "approved":
                        c_best = c_base
                conn.execute(
                    "UPDATE optimization_campaigns SET baseline_receipt_id = ?, best_receipt_id = ?, updated_at = ? WHERE id = ?",
                    (c_base, c_best, now, cid),
                )
                _recompute_campaign_roofline_in_tx(conn, cid, now)
        conn.commit()
        row = conn.execute("SELECT * FROM receipts WHERE id = ?", (receipt_id,)).fetchone()
        return _row_to_receipt(row)
    except Exception:
        if conn.in_transaction:
            conn.rollback()
        raise
    finally:
        conn.close()


class ReceiptUpdate(BaseModel):
    model_config = ConfigDict(extra="allow")

    phase_tag: str | None = None
    phaseTag: str | None = None
    campaign_id: str | None = None
    campaignId: str | None = None
    round_id: str | None = None
    roundId: str | None = None
    is_agent_baseline: bool | None = None
    isAgentBaseline: bool | None = None
    signoff_note: str | None = None
    note: str | None = None
    # Metadata fields only mutable on imported receipts (read-only on measured receipts)
    engine: str | None = None
    version: str | None = None
    model: str | None = None
    hardware: str | None = None
    tp_size: int | None = None
    tpSize: int | None = None
    suite_id: str | None = None
    suiteId: str | None = None


class ReceiptBatchDeleteRequest(BaseModel):
    receipt_ids: list[str] = Field(default_factory=list)


_IMMUTABLE_RECEIPT_FACT_KEYS = {
    "raw_receipt_json",
    "gates_passed",
    "gatesPassed",
    "gate_case_count",
    "gateCaseCount",
    "gate_passed_count",
    "gatePassedCount",
    "payload_json",
    "primaryMetrics",
    "scenarios",
    "gateCases",
    "logprob_ref_json",
}

_MEASURED_FINGERPRINT_KEY_MAP = {
    "engine": "engine",
    "version": "version",
    "model": "model",
    "hardware": "hardware",
    "tp_size": "tp_size",
    "tpSize": "tp_size",
}


@app.put("/api/receipts/{receipt_id}")
def update_receipt(receipt_id: str, body: ReceiptUpdate) -> dict[str, Any]:
    raw_updates = body.model_dump(exclude_unset=True)
    conn = get_conn()
    try:
        ex = conn.execute("SELECT * FROM receipts WHERE id = ?", (receipt_id,)).fetchone()
        if not ex:
            raise HTTPException(status_code=404, detail="未找到目标验证报告")

        hit_immutable = sorted(_IMMUTABLE_RECEIPT_FACT_KEYS & set(raw_updates.keys()))
        if hit_immutable:
            raise HTTPException(
                status_code=409,
                detail=_three_part_msg(
                    f"拒绝篡改验证报告 {receipt_id} 的实测事实字段（{', '.join(hit_immutable)}）",
                    "Evalith 实测原件与门控结果（raw_receipt_json / gates_passed / gate_case_count / gate_passed_count）属于不可篡改审计证据",
                    "请仅更新报告治理外壳字段（phase_tag、campaign_id、round_id、is_agent_baseline、signoff_note）。",
                ),
            )

        is_imported = (ex["receipt_kind"] or "") == "imported"
        db_updates: dict[str, Any] = {}

        if not is_imported:
            tampered_fp: list[str] = []
            for req_key, col_name in _MEASURED_FINGERPRINT_KEY_MAP.items():
                if req_key in raw_updates and raw_updates[req_key] is not None:
                    new_v = raw_updates[req_key]
                    old_v = ex[col_name]
                    if col_name == "tp_size":
                        if old_v is None or int(new_v) != int(old_v):
                            tampered_fp.append(col_name)
                    else:
                        if str(new_v).strip() != str(old_v or "").strip():
                            tampered_fp.append(col_name)
            if tampered_fp:
                uniq_fp = list(dict.fromkeys(tampered_fp))
                raise HTTPException(
                    status_code=409,
                    detail=_three_part_msg(
                        f"拒绝修改实测报告 {receipt_id} 的指纹元数据（{', '.join(uniq_fp)}）",
                        f"该报告为平台实测产出（receipt_kind={ex['receipt_kind']}），引擎、版本、模型、硬件与并行度指纹已锁死不可篡改",
                        "如需调整项目归属、轮次或验收备注，请仅修改 phase_tag、campaign_id、round_id、is_agent_baseline 或 signoff_note。",
                    ),
                )
        else:
            for req_key, col_name in (
                ("engine", "engine"),
                ("version", "version"),
                ("model", "model"),
                ("hardware", "hardware"),
                ("tp_size", "tp_size"),
                ("tpSize", "tp_size"),
                ("suite_id", "suite_id"),
                ("suiteId", "suite_id"),
            ):
                if req_key in raw_updates and raw_updates[req_key] is not None:
                    val = raw_updates[req_key]
                    db_updates[col_name] = int(val) if col_name == "tp_size" else str(val).strip()

        # Governance shell fields (mutable on all receipts)
        if "phase_tag" in raw_updates and raw_updates["phase_tag"] is not None:
            db_updates["phase_tag"] = str(raw_updates["phase_tag"]).strip()
        elif "phaseTag" in raw_updates and raw_updates["phaseTag"] is not None:
            db_updates["phase_tag"] = str(raw_updates["phaseTag"]).strip()

        if "campaign_id" in raw_updates and raw_updates["campaign_id"] is not None:
            db_updates["campaign_id"] = str(raw_updates["campaign_id"]).strip()
        elif "campaignId" in raw_updates and raw_updates["campaignId"] is not None:
            db_updates["campaign_id"] = str(raw_updates["campaignId"]).strip()

        if "round_id" in raw_updates and raw_updates["round_id"] is not None:
            db_updates["round_id"] = str(raw_updates["round_id"]).strip()
        elif "roundId" in raw_updates and raw_updates["roundId"] is not None:
            db_updates["round_id"] = str(raw_updates["roundId"]).strip()

        if "is_agent_baseline" in raw_updates and raw_updates["is_agent_baseline"] is not None:
            db_updates["is_agent_baseline"] = 1 if bool(raw_updates["is_agent_baseline"]) else 0
        elif "isAgentBaseline" in raw_updates and raw_updates["isAgentBaseline"] is not None:
            db_updates["is_agent_baseline"] = 1 if bool(raw_updates["isAgentBaseline"]) else 0

        if "signoff_note" in raw_updates and raw_updates["signoff_note"] is not None:
            db_updates["signoff_note"] = str(raw_updates["signoff_note"]).strip()
        elif "note" in raw_updates and raw_updates["note"] is not None:
            db_updates["signoff_note"] = str(raw_updates["note"]).strip()

        now = utc_now()
        conn.execute("BEGIN IMMEDIATE")
        old_camp_id = (ex["campaign_id"] or "").strip()
        old_round_id = (ex["round_id"] or "").strip()
        old_is_base = int(ex["is_agent_baseline"] or 0)

        if "campaign_id" in db_updates and db_updates["campaign_id"] != old_camp_id and "round_id" not in db_updates:
            db_updates["round_id"] = ""

        new_camp_id = db_updates.get("campaign_id", old_camp_id)
        new_round_id = db_updates.get("round_id", old_round_id)
        new_is_base = int(db_updates.get("is_agent_baseline", old_is_base))

        if new_round_id:
            rd_chk = conn.execute("SELECT id, campaign_id FROM campaign_rounds WHERE id = ?", (new_round_id,)).fetchone()
            if not rd_chk:
                raise HTTPException(status_code=404, detail=f"未找到目标优化轮次：{new_round_id}")
            if not new_camp_id:
                new_camp_id = rd_chk["campaign_id"]
                db_updates["campaign_id"] = new_camp_id
            elif rd_chk["campaign_id"] != new_camp_id:
                raise HTTPException(
                    status_code=409,
                    detail=_three_part_msg(
                        f"验证报告 {receipt_id} 轮次归属冲突",
                        f"所选轮次 {new_round_id} 属于项目 {rd_chk['campaign_id']}，与指定的目标项目 {new_camp_id} 不一致",
                        "请选择属于同一优化项目的优化轮次，或清空轮次绑定。",
                    ),
                )

        # Normalize & preserve per-scenario P50 / concurrency / inputTokens in payload_json
        payload_obj = json.loads(ex["payload_json"] or "{}")
        raw_rcp_str = (ex["raw_receipt_json"] or "").strip()
        norm_source = json.loads(raw_rcp_str) if raw_rcp_str.startswith("{") else payload_obj
        norm_sc, norm_pm, norm_at = normalize_receipt_scenarios_and_metrics(norm_source)
        if norm_sc or norm_at or norm_pm.get("scenarioId"):
            payload_obj["scenarios"] = norm_sc
            payload_obj["primaryMetrics"] = norm_pm
            if norm_at:
                payload_obj["agentTrace"] = norm_at
        for col_k, pay_k in (
            ("phase_tag", "phaseTag"),
            ("campaign_id", "campaignId"),
            ("round_id", "roundId"),
            ("engine", "engine"),
            ("version", "version"),
            ("model", "model"),
            ("hardware", "hardware"),
            ("tp_size", "tpSize"),
            ("suite_id", "suiteId"),
        ):
            if col_k in db_updates:
                payload_obj[pay_k] = db_updates[col_k]
        db_updates["payload_json"] = json.dumps(payload_obj, ensure_ascii=False)

        cols = ", ".join(f"{k} = ?" for k in db_updates.keys())
        conn.execute(f"UPDATE receipts SET {cols} WHERE id = ?", (*db_updates.values(), receipt_id))

        updated_rcp_row = conn.execute("SELECT * FROM receipts WHERE id = ?", (receipt_id,)).fetchone()
        metrics = extract_receipt_metrics(dict(updated_rcp_row)) if updated_rcp_row else {}

        # Atomically sync campaign_rounds
        if old_round_id and old_round_id != new_round_id:
            conn.execute(
                "UPDATE campaign_rounds SET receipt_id = '', metrics_snapshot_json = '{}', updated_at = ? WHERE id = ? AND receipt_id = ?",
                (now, old_round_id, receipt_id),
            )
        if new_round_id:
            conn.execute(
                "UPDATE campaign_rounds SET receipt_id = ?, metrics_snapshot_json = ?, updated_at = ? WHERE id = ?",
                (receipt_id, json.dumps(metrics, ensure_ascii=False), now, new_round_id),
            )

        # Atomically sync optimization_campaigns baseline / best / roofline
        if old_camp_id and old_camp_id != new_camp_id:
            oc_row = conn.execute("SELECT baseline_receipt_id, best_receipt_id FROM optimization_campaigns WHERE id = ?", (old_camp_id,)).fetchone()
            if oc_row:
                oc_base = "" if (oc_row["baseline_receipt_id"] or "") == receipt_id else (oc_row["baseline_receipt_id"] or "")
                oc_best = oc_row["best_receipt_id"] or ""
                if oc_best == receipt_id:
                    rem_b = conn.execute(
                        "SELECT id FROM receipts WHERE campaign_id = ? AND id != ? AND signoff_status = 'approved' AND gates_passed = 1 AND COALESCE(phase_tag, '') != 'baseline' ORDER BY signoff_at DESC LIMIT 1",
                        (old_camp_id, receipt_id),
                    ).fetchone()
                    oc_best = rem_b["id"] if rem_b else oc_base
                conn.execute(
                    "UPDATE optimization_campaigns SET baseline_receipt_id = ?, best_receipt_id = ?, updated_at = ? WHERE id = ?",
                    (oc_base, oc_best, now, old_camp_id),
                )
                _recompute_campaign_roofline_in_tx(conn, old_camp_id, now)

        if new_camp_id:
            nc_row = conn.execute("SELECT baseline_receipt_id, best_receipt_id FROM optimization_campaigns WHERE id = ?", (new_camp_id,)).fetchone()
            if nc_row:
                nc_base = (nc_row["baseline_receipt_id"] or "").strip()
                nc_best = (nc_row["best_receipt_id"] or "").strip()
                if new_is_base == 1 and ("is_agent_baseline" in raw_updates or "isAgentBaseline" in raw_updates or not nc_base):
                    nc_base = receipt_id
                    if not nc_best:
                        nc_best = receipt_id
                elif new_is_base == 0 and ("is_agent_baseline" in raw_updates or "isAgentBaseline" in raw_updates) and nc_base == receipt_id:
                    fb_b = conn.execute(
                        "SELECT id FROM receipts WHERE campaign_id = ? AND id != ? AND is_agent_baseline = 1 ORDER BY imported_at DESC LIMIT 1",
                        (new_camp_id, receipt_id),
                    ).fetchone()
                    nc_base = fb_b["id"] if fb_b else ""
                    if nc_best == receipt_id and (updated_rcp_row["signoff_status"] or "") != "approved":
                        nc_best = nc_base
                conn.execute(
                    "UPDATE optimization_campaigns SET baseline_receipt_id = ?, best_receipt_id = ?, updated_at = ? WHERE id = ?",
                    (nc_base, nc_best, now, new_camp_id),
                )
                _recompute_campaign_roofline_in_tx(conn, new_camp_id, now)

        conn.commit()
        row = conn.execute("SELECT * FROM receipts WHERE id = ?", (receipt_id,)).fetchone()
        return _row_to_receipt(row)
    except Exception:
        if conn.in_transaction:
            conn.rollback()
        raise
    finally:
        conn.close()


def _delete_receipts_atomic(conn: sqlite3.Connection, target_ids: list[str]) -> list[str]:
    """Precheck ALL target receipt IDs against releases & evolution_exports, then atomically clear back-refs and delete."""
    uniq = [x.strip() for x in dict.fromkeys(target_ids) if str(x).strip()]
    if not uniq:
        return []
    ph = ",".join("?" for _ in uniq)

    rel_refs = conn.execute(
        f"SELECT id, tag, name, receipt_id FROM releases WHERE receipt_id IN ({ph})",
        uniq,
    ).fetchall()
    exp_refs = conn.execute(
        f"SELECT id, name, receipt_id FROM evolution_exports WHERE receipt_id IN ({ph})",
        uniq,
    ).fetchall()
    if rel_refs or exp_refs:
        ref_items: list[str] = []
        for rr in rel_refs:
            ref_items.append(f"镜像发布 Tag「{rr['tag']}」（关联报告 {rr['receipt_id']}）")
        for er in exp_refs:
            ref_items.append(f"代码成果导出「{er['name']}」({er['id']}，关联报告 {er['receipt_id']})")
        raise HTTPException(
            status_code=409,
            detail=_three_part_msg(
                f"无法删除被交付产物引用的验证报告（共 {len(rel_refs) + len(exp_refs)} 处交付绑定）",
                f"目标报告已作为正式交付审计凭据被锁定：{'；'.join(ref_items[:5])}",
                "请取消勾选上述已交付报告，或先在「镜像与成果交付」中删除对应的镜像发布记录 / 代码成果导出记录后再执行删除。",
            ),
        )

    existing_rows = conn.execute(f"SELECT id FROM receipts WHERE id IN ({ph})", uniq).fetchall()
    existing_ids = [r["id"] for r in existing_rows]
    if not existing_ids:
        return []

    eph = ",".join("?" for _ in existing_ids)
    conn.execute("BEGIN IMMEDIATE")
    conn.execute(f"UPDATE optimization_campaigns SET baseline_receipt_id = '' WHERE baseline_receipt_id IN ({eph})", existing_ids)
    conn.execute(f"UPDATE optimization_campaigns SET best_receipt_id = '' WHERE best_receipt_id IN ({eph})", existing_ids)
    conn.execute(f"UPDATE campaign_rounds SET receipt_id = '' WHERE receipt_id IN ({eph})", existing_ids)
    conn.execute(f"UPDATE pipeline_tasks SET result_receipt_id = '' WHERE result_receipt_id IN ({eph})", existing_ids)
    conn.execute(f"UPDATE pipeline_tasks SET baseline_receipt_id = NULL WHERE baseline_receipt_id IN ({eph})", existing_ids)
    conn.execute(f"UPDATE issues SET receipt_id = '' WHERE receipt_id IN ({eph})", existing_ids)
    conn.execute(f"UPDATE receipts SET incumbent_receipt_id = '' WHERE incumbent_receipt_id IN ({eph})", existing_ids)
    conn.execute(f"DELETE FROM receipts WHERE id IN ({eph})", existing_ids)
    conn.commit()
    return existing_ids


@app.post("/api/receipts/batch-delete")
def batch_delete_receipts(body: ReceiptBatchDeleteRequest) -> dict[str, Any]:
    uniq = [str(x).strip() for x in dict.fromkeys(body.receipt_ids or []) if str(x).strip()]
    if not uniq:
        raise HTTPException(
            status_code=400,
            detail=_three_part_msg(
                "未执行验证报告批量删除",
                "请求体中的 receipt_ids 列表为空",
                "请先选择至少 1 条验证报告后再发起批量删除。",
            ),
        )
    conn = get_conn()
    try:
        deleted_ids = _delete_receipts_atomic(conn, uniq)
        return {
            "ok": True,
            "deleted": True,
            "deleted_count": len(deleted_ids),
            "deleted_ids": deleted_ids,
        }
    except HTTPException:
        if conn.in_transaction:
            conn.rollback()
        raise
    except sqlite3.IntegrityError as exc:
        if conn.in_transaction:
            conn.rollback()
        raise HTTPException(
            status_code=409,
            detail=_three_part_msg(
                "批量删除验证报告冲突",
                "部分验证报告仍被交付产物外键锁定",
                "请先清理关联的镜像发布或代码成果导出记录后再重试。",
            ),
        ) from exc
    finally:
        conn.close()


@app.delete("/api/receipts/{receipt_id}")
def delete_receipt(receipt_id: str) -> dict[str, Any]:
    conn = get_conn()
    try:
        ex = conn.execute("SELECT id FROM receipts WHERE id = ?", (receipt_id,)).fetchone()
        if not ex:
            raise HTTPException(status_code=404, detail="未找到目标验证报告")
        _delete_receipts_atomic(conn, [receipt_id])
        return {"deleted": True, "id": receipt_id}
    except HTTPException:
        if conn.in_transaction:
            conn.rollback()
        raise
    except sqlite3.IntegrityError as exc:
        if conn.in_transaction:
            conn.rollback()
        raise HTTPException(
            status_code=409,
            detail=_three_part_msg(
                f"无法删除验证报告 ({receipt_id})",
                "该报告仍被正式镜像发布或代码成果导出记录引用",
                "请先清理关联的交付记录后再删除。",
            ),
        ) from exc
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
        _assert_machine_not_forbidden(machine_dict, "沙箱对话代理")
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
    sb_id = _new_id("sbx")
    launch_cfg: dict[str, Any] = {
        "max_model_len": body.max_model_len,
        "max_seqs": body.max_seqs,
        "kv_cache_dtype": body.kv_cache_dtype,
        "enable_prefix_caching": body.enable_prefix_caching,
        "extra_args": body.extra_args,
        "auto_stop_hours": body.auto_stop_hours,
    }
    if body.external_cache_type and body.external_cache_type != "none":
        launch_cfg["external_cache_type"] = body.external_cache_type
        launch_cfg["external_cache_path"] = body.external_cache_path.strip()
        if body.external_cache_gb is not None:
            launch_cfg["external_cache_gb"] = body.external_cache_gb
    if body.offload_config:
        launch_cfg["offload_config"] = body.offload_config

    conn = get_conn()
    try:
        conn.execute("BEGIN IMMEDIATE")
        m = conn.execute("SELECT * FROM machines WHERE id = ?", (body.machine_id,)).fetchone()
        if not m:
            raise HTTPException(status_code=404, detail="算力机器不存在")
        _assert_machine_not_forbidden(m, "受管推理沙箱拉起")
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

        _validate_external_kv_cache_guardrail(
            m,
            external_cache_type=body.external_cache_type,
            external_cache_path=body.external_cache_path,
            external_cache_gb=body.external_cache_gb,
            offload_config=body.offload_config,
        )
        # L1 transactional GPU slot conflict lock
        _check_l1_gpu_slot_conflict(conn, machine_d, body.gpu_indices)

        # Atomically reserve slot with status='starting' inside the same transaction
        now_init = utc_now()
        run_dir = f"{get_work_root(machine_d)}/sandboxes/{sb_id}"
        served_init = body.served_model_name or sanitize_slug(weight_d["name"])
        conn.execute(
            """
            INSERT INTO sandboxes
            (id, name, machine_id, weight_id, base_image_id, xengine_version_id, xengine_sha,
             gpu_indices, serve_port, served_model_name, container_name, container_id,
             endpoint_url, work_dir, launch_config_json, status, health_ok, last_health_at,
             auto_stop_hours, expires_at, started_at, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, '', ?, 0, ?, ?, '', '', ?, ?, 'starting', NULL, NULL, ?, ?, ?, ?, ?)
            """,
            (
                sb_id,
                body.name.strip(),
                body.machine_id,
                body.weight_id,
                body.base_image_id,
                body.xengine_version_id,
                body.gpu_indices.strip() or "0",
                served_init,
                f"{SANDBOX_PREFIX}{sb_id}",
                run_dir,
                json.dumps(launch_cfg, ensure_ascii=False),
                body.auto_stop_hours,
                compute_expiry_utc(body.auto_stop_hours),
                now_init,
                now_init,
                now_init,
            ),
        )
        conn.commit()
    except Exception:
        if conn.in_transaction:
            conn.rollback()
        raise
    finally:
        conn.close()

    def _cleanup_failed_starting_row() -> None:
        c_clean = get_conn()
        try:
            c_clean.execute("DELETE FROM sandboxes WHERE id = ? AND status = 'starting'", (sb_id,))
            c_clean.commit()
        finally:
            c_clean.close()

    try:
        # L2 physical host VRAM precheck before syncing/launching container
        ok_l2, _, err_l2, is_vram_conflict = check_host_nvidia_vram_lock(machine_d, body.gpu_indices)
        if not ok_l2:
            _cleanup_failed_starting_row()
            raise HTTPException(status_code=409 if is_vram_conflict else 400, detail=err_l2)

        xengine_dir = None
        xengine_sha = ""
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
                _cleanup_failed_starting_row()
                raise HTTPException(status_code=400, detail=err_s)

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
            _cleanup_failed_starting_row()
            status_code = 409 if "物理显存预检拦截" in (err_sb or "") else 400
            raise HTTPException(status_code=status_code, detail=err_sb)

        now = utc_now()
        conn = get_conn()
        try:
            conn.execute(
                """
                UPDATE sandboxes
                SET xengine_sha = ?, serve_port = ?, served_model_name = ?,
                    container_name = ?, container_id = ?, endpoint_url = ?,
                    status = 'running', health_ok = 1, last_health_at = ?,
                    expires_at = ?, started_at = ?, updated_at = ?
                WHERE id = ?
                """,
                (
                    xengine_sha,
                    info["serve_port"],
                    info["served_model_name"],
                    info["container_name"],
                    info["container_id"],
                    info["endpoint_url"],
                    now,
                    compute_expiry_utc(body.auto_stop_hours),
                    now,
                    now,
                    sb_id,
                ),
            )
            conn.commit()
        finally:
            conn.close()
        return _get_sandbox_joined(sb_id)
    except HTTPException:
        _cleanup_failed_starting_row()
        raise
    except Exception as exc:
        _cleanup_failed_starting_row()
        raise HTTPException(status_code=400, detail=str(exc)) from exc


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
        if sb["status"] in ("running", "starting"):
            raise HTTPException(
                status_code=409,
                detail=_three_part_msg(
                    f"拒绝直接删除活跃受管沙箱「{sb['name']} ({sandbox_id})」",
                    f"该沙箱当前处于 {sb['status']} 占卡状态（GPU {sb['gpu_indices']}），直接删除记录会导致远端容器失管沦为僵尸进程",
                    f"请先执行停止沙箱（POST /api/sandboxes/{sandbox_id}/stop）确认释卡成功后再删除记录。",
                ),
            )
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
    rid = (body.receipt_id or "").strip()
    if not rid:
        raise HTTPException(
            status_code=400,
            detail=_three_part_msg(
                "拒绝发起镜像交付构建",
                "未绑定有效的验证报告（receipt_id 为空），违反 100% Fail-Closed 交付门禁",
                "请先选择一条门控通过且已人工签核批准的验证报告后再发起发布。",
            ),
        )
    conn = get_conn()
    try:
        rcp = conn.execute("SELECT * FROM receipts WHERE id = ?", (rid,)).fetchone()
        if not rcp:
            raise HTTPException(
                status_code=400,
                detail=_three_part_msg(
                    f"拒绝发起镜像交付构建（未找到报告 {rid}）",
                    "所绑定的验证报告不存在或已被移除，无法满足交付审计溯源要求",
                    "请重新选择一条真实存在且已人工签核批准的验证报告。",
                ),
            )
        if rcp["gates_passed"] != 1:
            raise HTTPException(
                status_code=409,
                detail=_three_part_msg(
                    f"强门禁拦截：报告 {rid} 未通过 Evalith 正确性门控",
                    f"当前报告 gates_passed={rcp['gates_passed']}（通过 {rcp['gate_passed_count']}/{rcp['gate_case_count']} 项），未达标版本严禁构建发布镜像",
                    "请先修复门控失败项并重新完成验证，待全部门控通过且人工签核批准后再发起镜像交付。",
                ),
            )
        if rcp["signoff_status"] != "approved":
            raise HTTPException(
                status_code=409,
                detail=_three_part_msg(
                    f"强门禁拦截：报告 {rid} 尚未获得人工签核批准",
                    f"当前报告签核状态为「{rcp['signoff_status']}」，仅允许基于 signoff_status='approved' 的验证报告构建交付镜像",
                    "请先前往「人工验收台」完成复核并将报告签核为「批准 (approved)」后再发起发布。",
                ),
            )
        m = conn.execute("SELECT * FROM machines WHERE id = ?", (body.machine_id,)).fetchone()
        if not m:
            raise HTTPException(status_code=404, detail="构建算力机不存在")
        _assert_machine_not_forbidden(m, "镜像交付构建")

        # Fail-Closed synchronous privacy pre-gate over associated exports & generated artifacts
        bad_exp = conn.execute(
            "SELECT id, name, privacy_report FROM evolution_exports WHERE receipt_id = ? AND privacy_ok = 0 LIMIT 1",
            (rid,),
        ).fetchone()
        if bad_exp:
            raise HTTPException(
                status_code=409,
                detail=_three_part_msg(
                    f"强门禁拦截：关联代码成果导出「{bad_exp['name']}」未通过隐私脱敏检查",
                    bad_exp["privacy_report"] or "检测到敏感凭据、内网 IP 或宿主机路径泄露风险",
                    "请先在演化分支中彻底清理敏感信息并重新通过验证与脱敏检查后再发起发布。",
                ),
            )

        synth_added_lines = [
            f"+ tag={body.tag}",
            f"+ name={body.name}",
            f"+ registry={body.registry}",
            f"+ base_image_uri={body.base_image_uri}",
        ]
        if (rcp["task_id"] or "").strip():
            d0_row = conn.execute(
                "SELECT generated_files_json FROM day0_runs WHERE task_id = ? ORDER BY attempt_no DESC LIMIT 1",
                (rcp["task_id"],),
            ).fetchone()
            if d0_row and d0_row["generated_files_json"]:
                try:
                    for gf in json.loads(d0_row["generated_files_json"]):
                        if isinstance(gf, dict) and gf.get("content"):
                            synth_added_lines.append(f"+++ b/{gf.get('path') or 'generated.py'}")
                            synth_added_lines.extend(f"+{ln}" for ln in str(gf["content"]).splitlines())
                except Exception:
                    pass
        priv_chk = scan_diff_for_privacy("\n".join(synth_added_lines))
        if not priv_chk["ok"]:
            flat_rep = "；".join(ln.strip() for ln in priv_chk["report"].splitlines() if ln.strip())
            raise HTTPException(
                status_code=409,
                detail=_three_part_msg(
                    "强门禁拦截：交付制品未通过隐私脱敏预检（privacy_ok=False）",
                    flat_rep,
                    "请移除代码或发布元数据中的私钥、API Key、内网敏感 IP 或宿主机个人路径后再发起镜像交付。",
                ),
            )

        payload = json.loads(rcp["payload_json"] or "{}")
        locked = dict(payload.get("lockedVersions") or {})
        if body.component_version_id.strip():
            cv_rel = conn.execute(
                "SELECT * FROM component_versions WHERE id = ?",
                (body.component_version_id.strip(),),
            ).fetchone()
            if cv_rel:
                comp_k = cv_rel["component"]
                if not isinstance(locked.get(comp_k), dict) or not locked[comp_k].get("id"):
                    locked[comp_k] = {
                        "id": cv_rel["id"],
                        "name": cv_rel["name"],
                        "source_type": cv_rel["source_type"] or "git",
                        "artifact_path": cv_rel["artifact_path"] or "",
                        "ref": cv_rel["git_branch"] or cv_rel["git_ref"] or "",
                        "sha": cv_rel["git_head_sha"] or cv_rel["resolved_sha"] or "",
                    }
        eff_camp_id = (body.campaign_id or "").strip() or (
            rcp["campaign_id"] if "campaign_id" in rcp.keys() and rcp["campaign_id"] else ""
        ).strip()
        pub_backend = map_publish_backend(body.backend or m["backend"])
        base_uri = body.base_image_uri.strip()
        if not base_uri and pub_backend in ("sm120", "ascend"):
            bi = conn.execute(
                "SELECT image_uri FROM base_images WHERE backend = ? ORDER BY is_default DESC LIMIT 1",
                (m["backend"],),
            ).fetchone()
            if bi:
                base_uri = bi["image_uri"]

        if _table_has_column(conn, "releases", "campaign_id"):
            conn.execute(
                """
                INSERT INTO releases
                (id, tag, name, backend, machine_id, receipt_id, task_id, campaign_id, base_image_uri, registry,
                 locked_versions_json, dry_run_only, privacy_ok, privacy_report, status, published_by, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, '提交前隐私脱敏门禁预检通过', 'queued', ?, ?, ?)
                """,
                (
                    rel_id, body.tag.strip(), (body.name or f"{rcp['model']} · {body.tag}").strip(),
                    pub_backend, body.machine_id, rid, rcp["task_id"] or "", eff_camp_id,
                    base_uri, body.registry.strip(), json.dumps(locked, ensure_ascii=False),
                    0 if body.push_now else 1, body.published_by.strip(), now, now,
                ),
            )
        else:
            conn.execute(
                """
                INSERT INTO releases
                (id, tag, name, backend, machine_id, receipt_id, task_id, base_image_uri, registry,
                 locked_versions_json, dry_run_only, privacy_ok, privacy_report, status, published_by, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, '提交前隐私脱敏门禁预检通过', 'queued', ?, ?, ?)
                """,
                (
                    rel_id, body.tag.strip(), (body.name or f"{rcp['model']} · {body.tag}").strip(),
                    pub_backend, body.machine_id, rid, rcp["task_id"] or "",
                    base_uri, body.registry.strip(), json.dumps(locked, ensure_ascii=False),
                    0 if body.push_now else 1, body.published_by.strip(), now, now,
                ),
            )
        conn.commit()
    except sqlite3.IntegrityError as exc:
        raise HTTPException(
            status_code=409,
            detail=_three_part_msg(
                f"发布标签 {body.tag} 已存在冲突",
                "同一发布标签不允许重复覆盖构建，必须保持语义化版本不可变性",
                "请更换新的语义化版本 Tag（如递增补丁版本号）后再提交。",
            ),
        ) from exc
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
            raise HTTPException(
                status_code=409,
                detail=_three_part_msg(
                    "发布任务正在构建中",
                    f"镜像发布 {rel['tag']} 当前处于 building 状态，禁止重复触发推送",
                    "请等待当前构建作业执行完毕后再查看结果。",
                ),
            )
        m = conn.execute("SELECT * FROM machines WHERE id = ?", (rel["machine_id"],)).fetchone()
        if not m:
            raise HTTPException(status_code=404, detail="构建算力机不存在")
        _assert_machine_not_forbidden(m, "正式镜像推送发布")
        rcp = conn.execute("SELECT * FROM receipts WHERE id = ?", (rel["receipt_id"],)).fetchone()
        if not rcp or rcp["gates_passed"] != 1 or rcp["signoff_status"] != "approved":
            raise HTTPException(
                status_code=409,
                detail=_three_part_msg(
                    "强门禁拦截：关联验证报告门控或人工签核状态不满足正式发布要求",
                    "仅允许推送绑定有效报告且 gates_passed=True、signoff_status='approved' 的交付记录",
                    "请核对关联验证报告的门控与人工签核状态后再执行推送。",
                ),
            )
        if rel["privacy_ok"] is not None and int(rel["privacy_ok"]) != 1:
            raise HTTPException(
                status_code=409,
                detail=_three_part_msg(
                    "强门禁拦截：该发布记录未通过隐私脱敏校验（privacy_ok=False）",
                    (rel["privacy_report"] or "Dry-Run 隐私扫描发现敏感信息泄露风险"),
                    "请清理源码中的敏感信息并重新创建通过脱敏预检的发布记录。",
                ),
            )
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
        rel = conn.execute("SELECT id, tag, status FROM releases WHERE id = ?", (release_id,)).fetchone()
        if not rel:
            raise HTTPException(status_code=404, detail="未找到镜像发布记录")
        if rel["status"] in ("queued", "running", "building"):
            raise HTTPException(
                status_code=409,
                detail=_three_part_msg(
                    f"拒绝删除活跃镜像交付作业「{rel['tag']} ({release_id})」",
                    f"该交付记录当前处于 {rel['status']} 构建队列或运行态，直接删除会留下后台孤儿构建进程",
                    "请等待本次构建或 Dry-Run 结束进入终态后再清理记录。",
                ),
            )
        conn.execute("DELETE FROM releases WHERE id = ?", (release_id,))
        conn.commit()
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
    if source_type in ("local_path", "remote_path") and art_mid:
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
    if res.get("ok"):
        try:
            sync_single_version_lineage(conn, row["id"], force=True)
        except Exception:
            pass
    return {"ok": bool(res.get("ok")), "detail": res.get("detail") or "", "sha256": res.get("sha256") or "", "error": "" if res.get("ok") else (res.get("detail") or "校验失败")}


@app.post("/api/components")
def create_component_version(body: ComponentVersionCreate) -> dict[str, Any]:
    now = utc_now()
    cid = _new_id("ver")
    if body.source_type == "git" and not body.repo_url.strip():
        raise HTTPException(status_code=400, detail="内网 Git 模式必须填写仓库地址")
    if body.source_type in ("offline_archive", "local_path", "remote_path") and not body.artifact_path.strip():
        raise HTTPException(status_code=400, detail="离线导入模式必须填写本地目录或归档路径")

    conn = get_conn()
    try:
        if body.is_default:
            conn.execute("UPDATE component_versions SET is_default = 0 WHERE component = ?", (body.component,))
        conn.execute(
            """
            INSERT INTO component_versions
            (id, component, name, source_type, repo_url, git_ref, artifact_path, artifact_machine_id,
             parent_version_id, git_branch,
             resolved_sha, resolved_at, is_default, notes, verify_status, verify_detail, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', NULL, ?, ?, 'pending', '', ?, ?)
            """,
            (
                cid, body.component, body.name.strip(), body.source_type,
                body.repo_url.strip(), body.git_ref.strip() or "offline",
                body.artifact_path.strip(), body.artifact_machine_id.strip(),
                body.parent_version_id.strip(), body.git_branch.strip(),
                1 if body.is_default else 0, body.notes.strip(), now, now,
            ),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM component_versions WHERE id = ?", (cid,)).fetchone()
        if body.auto_resolve:
            _verify_component_row(conn, dict(row))
            row = conn.execute("SELECT * FROM component_versions WHERE id = ?", (cid,)).fetchone()
        else:
            try:
                sync_single_version_lineage(conn, cid, force=False)
                row = conn.execute("SELECT * FROM component_versions WHERE id = ?", (cid,)).fetchone()
            except Exception:
                pass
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
        if "parent_version_id" in updates:
            new_pid = (updates["parent_version_id"] or "").strip()
            if new_pid == ver_id:
                raise HTTPException(
                    status_code=409,
                    detail="现状：无法保存父版本关联 → 原因：派生父版本不能指向自身 → 下一步：请选择其他同组件版本或留空作为根节点。",
                )
            # Walk ancestors to prevent DAG cycles
            cur_anc = new_pid
            visited: set[str] = {ver_id}
            while cur_anc:
                if cur_anc in visited:
                    raise HTTPException(
                        status_code=409,
                        detail="现状：无法保存父版本关联 → 原因：所选节点是当前版本的下游子分叉，会造成 Git 谱系 DAG 循环依赖 → 下一步：请选择上游祖先版本或留空作为根基线。",
                    )
                visited.add(cur_anc)
                ar = conn.execute("SELECT parent_version_id FROM component_versions WHERE id = ?", (cur_anc,)).fetchone()
                cur_anc = (ar["parent_version_id"] if ar else "") or ""
            updates["parent_version_id"] = new_pid
        if updates.get("is_default"):
            conn.execute("UPDATE component_versions SET is_default = 0 WHERE component = ?", (existing["component"],))
        if "is_default" in updates:
            updates["is_default"] = 1 if updates["is_default"] else 0
        if not updates:
            return _row_to_component_version(existing)
        parent_changed = "parent_version_id" in updates and updates["parent_version_id"] != (existing["parent_version_id"] or "")
        updates["updated_at"] = utc_now()
        cols = ", ".join(f"{k} = ?" for k in updates.keys())
        conn.execute(f"UPDATE component_versions SET {cols} WHERE id = ?", (*updates.values(), ver_id))
        conn.commit()
        if parent_changed:
            try:
                sync_single_version_lineage(conn, ver_id, force=True)
            except Exception:
                pass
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

        ref_checks = [
            (
                "下游派生子分叉版本",
                "SELECT COUNT(*) FROM component_versions WHERE parent_version_id = ?",
                (ver_id,),
            ),
            (
                "优化项目",
                "SELECT COUNT(*) FROM optimization_campaigns WHERE xengine_version_id = ? OR evalith_version_id = ? OR evolith_version_id = ?",
                (ver_id, ver_id, ver_id),
            ),
            (
                "运行中流水线任务",
                "SELECT COUNT(*) FROM pipeline_tasks WHERE (xengine_version_id = ? OR evalith_version_id = ? OR evolith_version_id = ?) AND status IN ('queued', 'running')",
                (ver_id, ver_id, ver_id),
            ),
            (
                "运行中受管沙箱",
                "SELECT COUNT(*) FROM sandboxes WHERE xengine_version_id = ? AND status IN ('starting', 'running')",
                (ver_id,),
            ),
            (
                "代码成果导出",
                "SELECT COUNT(*) FROM evolution_exports WHERE component_version_id = ?",
                (ver_id,),
            ),
        ]
        hit_refs: list[str] = []
        for label, sql, params in ref_checks:
            cnt = int(conn.execute(sql, params).fetchone()[0] or 0)
            if cnt > 0:
                hit_refs.append(f"{label} {cnt} 条")
        if hit_refs:
            raise HTTPException(
                status_code=409,
                detail=_three_part_msg(
                    f"无法删除组件版本「{row['name']}」({row['component']})",
                    f"该组件版本仍被以下记录引用：{'、'.join(hit_refs)}",
                    "请先在关联优化项目中切换其他组件版本、等待或停止运行中的任务/受管沙箱，或清理关联的代码成果导出记录后再执行删除。",
                ),
            )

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
            SET resolved_sha = ?, git_head_sha = ?, resolved_at = ?, has_git_history = 1, base_commit = ?,
                verify_status = 'ok', verify_detail = ?, verified_at = ?, updated_at = ?
            WHERE id = ?
            """,
            (synced_sha, synced_sha, now, synced_sha, f"已同步至控制面本地缓存 ({synced_sha[:12]} · {cache_dir})", now, now, ver_id),
        )
        try:
            sync_single_version_lineage(conn, ver_id, force=True)
        except Exception:
            pass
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
        res = scan_and_register_builtin_versions(conn)
        try:
            reconcile_all_component_lineages(conn)
        except Exception:
            pass
        return res
    finally:
        conn.close()


@app.post("/api/components/sync-lineage")
def api_sync_components_lineage(body: dict[str, Any] | None = None) -> dict[str, Any]:
    """Reconcile Git commit hashes, parent-child ancestry, and diff line counts across component versions."""
    comp = str((body or {}).get("component") or "").strip().lower()
    if comp and comp not in ("xengine", "evolith", "evalith"):
        raise HTTPException(status_code=400, detail=f"无效组件类型：{comp}")
    force = bool((body or {}).get("force", False))
    return reconcile_all_component_lineages(component=comp, force=force)


@app.get("/api/components/{ver_id}/lineage-diff")
def api_get_component_lineage_diff(ver_id: str, base_id: str = "") -> dict[str, Any]:
    """Return real `git log`, changed files, and unified `git diff` vs parent (or vs arbitrary sibling fork `base_id`)."""
    conn = get_conn()
    try:
        return get_version_lineage_diff(conn, ver_id, base_ver_id=base_id.strip())
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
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
        _assert_machine_not_forbidden(m, "离线 Docker 镜像加载")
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
        row = conn.execute("SELECT * FROM base_images WHERE id = ?", (img_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="未找到基础镜像")

        like_pat = f"%{img_id}%"
        ref_checks = [
            ("优化项目", "SELECT COUNT(*) FROM optimization_campaigns WHERE base_image_id = ?", (img_id,)),
            (
                "运行中流水线任务",
                "SELECT COUNT(*) FROM pipeline_tasks WHERE base_image_id = ? AND status IN ('queued', 'running')",
                (img_id,),
            ),
            (
                "运行中受管沙箱",
                "SELECT COUNT(*) FROM sandboxes WHERE base_image_id = ? AND status IN ('starting', 'running')",
                (img_id,),
            ),
            (
                "构建中镜像发布",
                "SELECT COUNT(*) FROM releases WHERE base_image_uri = ? AND status IN ('queued', 'running', 'building')",
                (row["image_uri"],),
            ),
            (
                "代码成果导出",
                "SELECT COUNT(*) FROM evolution_exports WHERE merge_guide LIKE ?",
                (like_pat,),
            ),
        ]
        hit_refs: list[str] = []
        for label, sql, params in ref_checks:
            cnt = int(conn.execute(sql, params).fetchone()[0] or 0)
            if cnt > 0:
                hit_refs.append(f"{label} {cnt} 条")
        if hit_refs:
            raise HTTPException(
                status_code=409,
                detail=_three_part_msg(
                    f"无法删除基础运行镜像「{row['name']}」",
                    f"该基础镜像仍被以下记录引用：{'、'.join(hit_refs)}",
                    "请先在关联优化项目中更换基础镜像，或停止关联的活跃任务与受管沙箱后再执行删除。",
                ),
            )

        conn.execute("DELETE FROM base_images WHERE id = ?", (img_id,))
        conn.commit()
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
        _assert_machine_not_forbidden(m, "本地镜像就绪探测")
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
        _assert_machine_not_forbidden(m, "节点本地 Docker 镜像扫描")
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

        like_pat = f"%{env_id}%"
        env_mid = (row["machine_id"] or "").strip()
        is_def = int(row["is_default"] or 0)
        tgt_comp = (row["target_component"] or "").strip()

        ref_checks = [
            (
                "优化项目",
                "SELECT COUNT(*) FROM optimization_campaigns WHERE offload_config_json LIKE ? OR sizing_config_json LIKE ? OR charter_notes LIKE ?",
                (like_pat, like_pat, like_pat),
            ),
            (
                "运行中流水线任务",
                """
                SELECT COUNT(*) FROM pipeline_tasks
                WHERE status IN ('queued', 'running')
                  AND (
                        launch_config_json LIKE ?
                        OR (only_preflight = 0 AND (? != '' AND machine_id = ?))
                        OR (only_preflight = 0 AND (? = '' AND ? = 1 AND ? = 'evalith'))
                      )
                """,
                (like_pat, env_mid, env_mid, env_mid, is_def, tgt_comp),
            ),
            (
                "运行中受管沙箱",
                "SELECT COUNT(*) FROM sandboxes WHERE status IN ('starting', 'running') AND launch_config_json LIKE ?",
                (like_pat,),
            ),
            (
                "代码成果导出",
                "SELECT COUNT(*) FROM evolution_exports WHERE merge_guide LIKE ? OR commits_json LIKE ?",
                (like_pat, like_pat),
            ),
        ]
        hit_refs: list[str] = []
        for label, sql, params in ref_checks:
            cnt = int(conn.execute(sql, params).fetchone()[0] or 0)
            if cnt > 0:
                hit_refs.append(f"{label} {cnt} 条")
        if hit_refs:
            raise HTTPException(
                status_code=409,
                detail=_three_part_msg(
                    f"无法删除离线运行依赖「{row['name']}」",
                    f"该离线依赖环境当前仍被以下活跃作业或配置引用：{'、'.join(hit_refs)}",
                    "请先等待或停止关联的运行中任务/受管沙箱，或在优化项目与导出记录中解除引用后再执行删除。",
                ),
            )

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
        if (row["machine_id"] or "").strip():
            m = conn.execute("SELECT * FROM machines WHERE id = ?", (row["machine_id"],)).fetchone()
            if m:
                _assert_machine_not_forbidden(m, "离线运行依赖探测校验")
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
        _assert_machine_not_forbidden(m, "离线运行依赖下发部署")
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
        _assert_machine_not_forbidden(m, "节点离线就绪度探测")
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
    req_repo = (body.repo_path or "").strip()
    req_cv_id = (body.component_version_id or "").strip()
    if not req_repo and not req_cv_id:
        raise HTTPException(
            status_code=400,
            detail=_three_part_msg(
                "无法检查演化 Git 仓库",
                "请求中既未提供 repo_path，也未选择已入库的组件版本 component_version_id",
                "请选择一个组件演化版本或填写本地/远端 Git 仓库路径后重试。",
            ),
        )
    m_dict = None
    eff_repo = req_repo
    eff_base = (body.base_commit or "").strip()
    conn = get_conn()
    try:
        eff_mid = (body.machine_id or "").strip()
        if req_cv_id:
            cv = conn.execute("SELECT * FROM component_versions WHERE id = ?", (req_cv_id,)).fetchone()
            if not cv:
                raise HTTPException(status_code=404, detail=f"未找到组件版本：{req_cv_id}")
            if not eff_repo and "component_version_id" not in inspect.signature(inspect_git_repo).parameters:
                eff_repo = (cv["artifact_path"] or "").strip()
                if not eff_mid and (cv["artifact_machine_id"] or "").strip():
                    eff_mid = cv["artifact_machine_id"].strip()
                if not eff_base and (cv["base_commit"] or "").strip():
                    eff_base = cv["base_commit"].strip()
        if eff_mid:
            m = conn.execute("SELECT * FROM machines WHERE id = ?", (eff_mid,)).fetchone()
            if not m:
                raise HTTPException(status_code=404, detail="目标算力机不存在")
            _assert_machine_not_forbidden(m, "演化 Git 仓库检查")
            m_dict = dict(m)
    finally:
        conn.close()
    res = _call_evolution_fn(
        inspect_git_repo,
        eff_repo,
        machine=m_dict,
        base_commit=eff_base,
        component_version_id=req_cv_id,
    )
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
            _assert_machine_not_forbidden(m, "演化工作区初始化")
            m_dict = dict(m)
        cv_d = dict(cv)
    finally:
        conn.close()

    ok, info, err = init_evolution_workspace(cv_d, body.branch_name, target_machine=m_dict)
    if not ok:
        raise HTTPException(status_code=400, detail=err)

    registered_ver: dict[str, Any] | None = None
    if body.register_component_version:
        now = utc_now()
        fork_id = f"ver-fork-{uuid.uuid4().hex[:6]}"
        comp_kind = cv_d["component"]
        base_alias = (body.version_name or "").strip() or f"{cv_d['name']} · 分叉 {body.branch_name.strip()}"
        conn = get_conn()
        try:
            existing_names = {
                r["name"]
                for r in conn.execute("SELECT name FROM component_versions WHERE component = ?", (comp_kind,)).fetchall()
            }
            final_alias = base_alias
            idx = 2
            while final_alias in existing_names:
                final_alias = f"{base_alias} ({idx})"
                idx += 1
            src_type = "remote_path" if m_dict else "local_path"
            b_sha = (info.get("baseCommit") or cv_d.get("git_head_sha") or cv_d.get("resolved_sha") or "")
            conn.execute(
                """
                INSERT INTO component_versions
                (id, component, name, repo_url, git_ref, resolved_sha, resolved_at, is_default, notes,
                 source_type, artifact_path, artifact_machine_id, detected_version,
                 has_git_history, base_commit, parent_version_id, git_head_sha, git_branch, lineage_status,
                 verify_status, verify_detail, verified_at, created_at, updated_at)
                VALUES (?, ?, ?, '', ?, ?, ?, 0, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, 'active', 'ok', ?, ?, ?, ?)
                """,
                (
                    fork_id,
                    comp_kind,
                    final_alias,
                    info["branchName"],
                    b_sha,
                    now,
                    f"基于父版本「{cv_d['name']}」({cv_d['id']}) 拉出的本地 Git 演化分叉工作区",
                    src_type,
                    info["repoPath"],
                    m_dict["id"] if m_dict else "",
                    info["branchName"].split("/")[-1],
                    b_sha,
                    cv_d["id"],
                    b_sha,
                    info["branchName"],
                    f"Git 演化分支工作区已就绪 ({info['branchName']} @ {b_sha[:12]})",
                    now,
                    now,
                    now,
                ),
            )
            conn.commit()
            try:
                sync_single_version_lineage(conn, fork_id, force=True)
            except Exception:
                pass
            registered_ver = _row_to_component_version(
                conn.execute("SELECT * FROM component_versions WHERE id = ?", (fork_id,)).fetchone()
            )
        finally:
            conn.close()

    return {"ok": True, **info, "registeredVersion": registered_ver}


@app.post("/api/evolution/exports")
def api_create_evolution_export(body: EvolutionExportCreate) -> dict[str, Any]:
    rid = (body.receipt_id or "").strip()
    if not rid:
        raise HTTPException(
            status_code=400,
            detail=_three_part_msg(
                "拒绝导出演化代码成果",
                "未绑定有效的 Evalith 验证报告（receipt_id 为空），违反 100% Fail-Closed 交付门禁",
                "请先完成评测验证并在「人工验收台」签核批准后，绑定该验证报告再执行代码导出或推送。",
            ),
        )
    req_repo = (body.repo_path or "").strip()
    req_cv_id = (body.component_version_id or "").strip()
    if not req_repo and not req_cv_id:
        raise HTTPException(
            status_code=400,
            detail=_three_part_msg(
                "拒绝导出演化代码成果",
                "未提供演化仓库路径（repo_path）且未选择组件演化版本（component_version_id）",
                "请选择已固化的组件演化版本或填写演化工作区 Git 仓库路径后再执行导出。",
            ),
        )

    eff_repo = req_repo
    eff_mid = (body.machine_id or "").strip()
    eff_base = (body.base_commit or "").strip()
    conn = get_conn()
    try:
        m_dict = None
        if req_cv_id:
            cv = conn.execute("SELECT * FROM component_versions WHERE id = ?", (req_cv_id,)).fetchone()
            if not cv:
                raise HTTPException(status_code=404, detail=f"未找到组件版本：{req_cv_id}")
            target_fn = push_evolution_branch_online if body.export_mode == "online_push" else create_offline_export_bundle
            if not eff_repo and "component_version_id" not in inspect.signature(target_fn).parameters:
                eff_repo = (cv["artifact_path"] or "").strip()
                if not eff_mid and (cv["artifact_machine_id"] or "").strip():
                    eff_mid = cv["artifact_machine_id"].strip()
                if not eff_base and (cv["base_commit"] or "").strip():
                    eff_base = cv["base_commit"].strip()
        if eff_mid:
            m = conn.execute("SELECT * FROM machines WHERE id = ?", (eff_mid,)).fetchone()
            if not m:
                raise HTTPException(status_code=404, detail="目标算力机不存在")
            _assert_machine_not_forbidden(m, "演化代码成果导出")
            m_dict = dict(m)
        r = conn.execute("SELECT * FROM receipts WHERE id = ?", (rid,)).fetchone()
        if not r:
            raise HTTPException(
                status_code=400,
                detail=_three_part_msg(
                    f"拒绝导出演化代码成果（未找到报告 {rid}）",
                    "所绑定的验证报告不存在或已被移除，无法满足交付审计溯源要求",
                    "请重新选择一条真实存在且已人工签核批准的验证报告。",
                ),
            )
        if r["gates_passed"] != 1:
            raise HTTPException(
                status_code=409,
                detail=_three_part_msg(
                    f"强门禁拦截：报告 {rid} 未通过 Evalith 正确性门控",
                    f"当前报告 gates_passed={r['gates_passed']}（通过 {r['gate_passed_count']}/{r['gate_case_count']} 项），未达标代码严禁导出或推送上游",
                    "请修复门控失败项并重新完成验证，待全部门控通过且人工签核批准后再执行导出（本地排障请使用掩码诊断补丁 diagnostic-diff）。",
                ),
            )
        if r["signoff_status"] != "approved":
            raise HTTPException(
                status_code=409,
                detail=_three_part_msg(
                    f"强门禁拦截：报告 {rid} 尚未获得人工签核批准",
                    f"当前签核状态为「{r['signoff_status']}」，仅允许导出绑定 signoff_status='approved' 报告的代码成果",
                    "请前往「人工验收台」完成实测复核并将该报告签核为「批准 (approved)」后再执行导出。",
                ),
            )
        rcp_dict = dict(r)
    finally:
        conn.close()

    ex_id = _new_id("exp")
    if body.export_mode == "online_push":
        ok, res, err = _call_evolution_fn(
            push_evolution_branch_online,
            export_id=ex_id,
            component=body.component,
            repo_path=eff_repo,
            base_commit=eff_base,
            remote_url=body.remote_url,
            target_branch=body.target_branch,
            machine=m_dict,
            component_version_id=req_cv_id,
        )
    else:
        ok, res, err = _call_evolution_fn(
            create_offline_export_bundle,
            export_id=ex_id,
            component=body.component,
            repo_path=eff_repo,
            base_commit=eff_base,
            export_mode=body.export_mode,
            machine=m_dict,
            receipt_row=rcp_dict,
            component_version_id=req_cv_id,
        )

    if not ok or not res.get("privacy_ok"):
        is_privacy_block = bool(res.get("blocked") or (res.get("privacy_ok") is False))
        err_detail = (
            err
            if (err and "现状：" in err)
            else _three_part_msg(
                "演化代码成果导出失败",
                err or "仓库提交或隐私脱敏检查未通过",
                "请核对演化工作区 Git 仓库路径、增量提交记录并确保不含任何敏感凭据后重试。",
            )
        )
        raise HTTPException(status_code=409 if is_privacy_block else 400, detail=err_detail)

    now = utc_now()
    status = "pushed" if body.export_mode == "online_push" else "ready"
    eff_camp_id = (body.campaign_id or "").strip() or (rcp_dict.get("campaign_id") or "").strip()
    persisted_repo_path = str(res.get("repoPath") or eff_repo or f"version:{req_cv_id}")
    conn = get_conn()
    try:
        if _table_has_column(conn, "evolution_exports", "campaign_id"):
            conn.execute(
                """
                INSERT INTO evolution_exports
                (id, name, component, component_version_id, campaign_id, machine_id, repo_path,
                 base_commit, head_commit, branch_name, commit_count, export_mode,
                 receipt_id, privacy_ok, privacy_report, bundle_path, bundle_size_bytes,
                 bundle_sha256, remote_url, pushed_ref, status, diff_stat, commits_json,
                 merge_guide, created_by, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    ex_id, body.name.strip(), body.component, req_cv_id, eff_camp_id,
                    eff_mid, persisted_repo_path,
                    res.get("baseCommit") or "", res.get("headCommit") or "", res.get("branch") or "",
                    int(res.get("commitCount") or 0), body.export_mode,
                    rid, 1 if res.get("privacy_ok") else 0, res.get("privacy_report") or "",
                    res.get("bundle_path") or "", int(res.get("bundle_size_bytes") or 0),
                    res.get("bundle_sha256") or "", res.get("remote_url") or body.remote_url.strip(),
                    res.get("pushed_ref") or "", status, res.get("diffStat") or "",
                    json.dumps(res.get("commits") or [], ensure_ascii=False),
                    res.get("merge_guide") or "", body.created_by.strip(), now, now,
                ),
            )
        else:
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
                    ex_id, body.name.strip(), body.component, req_cv_id,
                    eff_mid, persisted_repo_path,
                    res.get("baseCommit") or "", res.get("headCommit") or "", res.get("branch") or "",
                    int(res.get("commitCount") or 0), body.export_mode,
                    rid, 1 if res.get("privacy_ok") else 0, res.get("privacy_report") or "",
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
        if row["status"] in ("queued", "running", "building"):
            raise HTTPException(
                status_code=409,
                detail=_three_part_msg(
                    f"拒绝删除正在导出的代码演化记录「{row['name']} ({export_id})」",
                    f"该记录当前处于 {row['status']} 态，直接删除会导致导出产物状态不一致",
                    "请等待当前导出作业完成后再执行删除。",
                ),
            )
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
        _assert_machine_not_forbidden(m, "优化项目创建")
        w = conn.execute("SELECT * FROM model_weights WHERE id = ?", (body.weight_id,)).fetchone()
        if not w:
            raise HTTPException(status_code=404, detail="目标模型权重不存在")
        _assert_weight_on_machine(w, m)
        _validate_external_kv_cache_guardrail(
            m,
            external_cache_type=body.external_cache_type,
            external_cache_path=body.external_cache_path,
            external_cache_gb=body.external_cache_gb,
            offload_config=body.offload_config,
        )
        has_def_suite_col = _table_has_column(conn, "optimization_campaigns", "default_suite_id")
        eff_gpu_indices = body.gpu_indices.strip() or "0"
        if has_def_suite_col:
            conn.execute(
                """
                INSERT INTO optimization_campaigns
                (id, name, status, trigger_source, machine_id, weight_id, base_image_id,
                 xengine_version_id, evalith_version_id, evolith_version_id, default_suite_id,
                 target_gpu_count, gpu_indices, parallel_strategy, target_context_len,
                 kv_pool_gb, kv_cache_dtype, external_cache_type, external_cache_path,
                 external_cache_gb, external_cache_bw_gbps, offload_config_json, sizing_config_json, target_concurrency,
                 slo_ttft_ms, slo_tpot_ms, slo_throughput_tps, charter_notes,
                 competitor_baselines_json, evo_repo_path, evo_branch, created_at, updated_at)
                VALUES (?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    cid, body.name.strip(), body.trigger_source, body.machine_id, body.weight_id,
                    body.base_image_id.strip(), body.xengine_version_id.strip(),
                    body.evalith_version_id.strip(), body.evolith_version_id.strip(),
                    body.default_suite_id.strip(),
                    body.target_gpu_count or 1, eff_gpu_indices, body.parallel_strategy or "TP",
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
        else:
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
                    body.target_gpu_count or 1, eff_gpu_indices, body.parallel_strategy or "TP",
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
    raw_updates = body.model_dump(exclude_unset=True)
    conn = get_conn()
    try:
        ex = conn.execute("SELECT * FROM optimization_campaigns WHERE id = ?", (campaign_id,)).fetchone()
        if not ex:
            raise HTTPException(status_code=404, detail="未找到优化项目")
        m = conn.execute("SELECT * FROM machines WHERE id = ?", (ex["machine_id"],)).fetchone()
        if m:
            _assert_machine_not_forbidden(m, "优化项目配置更新")

        nullable_real_cols = {
            "slo_ttft_ms",
            "slo_tpot_ms",
            "slo_throughput_tps",
            "kv_pool_gb",
            "external_cache_gb",
            "external_cache_bw_gbps",
        }
        not_null_defaults: dict[str, Any] = {
            "name": ex["name"],
            "status": ex["status"] or "active",
            "target_gpu_count": ex["target_gpu_count"] or 1,
            "gpu_indices": ex["gpu_indices"] or "0",
            "parallel_strategy": ex["parallel_strategy"] or "TP",
            "target_context_len": ex["target_context_len"] or 32768,
            "kv_cache_dtype": ex["kv_cache_dtype"] or "auto",
            "external_cache_type": "none",
            "external_cache_path": "",
            "target_concurrency": ex["target_concurrency"] or 16,
            "charter_notes": "",
            "baseline_receipt_id": "",
            "best_receipt_id": "",
            "evo_repo_path": "",
            "evo_branch": "",
            "evo_base_commit": "",
            "base_image_id": "",
            "xengine_version_id": "",
            "evalith_version_id": "",
            "evolith_version_id": "",
            "default_suite_id": "",
        }
        updates: dict[str, Any] = {}
        for k, v in raw_updates.items():
            if k in ("offload_config", "sizing_config"):
                updates[k] = v if isinstance(v, dict) else {}
            elif k in nullable_real_cols:
                updates[k] = float(v) if v is not None else None
            elif k in ("target_gpu_count", "target_context_len", "target_concurrency"):
                if v is None or int(v) <= 0:
                    updates[k] = int(not_null_defaults[k])
                else:
                    updates[k] = int(v)
            elif k in ("parallel_strategy", "kv_cache_dtype", "name", "status"):
                s_val = str(v).strip() if v is not None else ""
                updates[k] = s_val if s_val else not_null_defaults[k]
            elif k == "gpu_indices":
                s_val = str(v).strip() if v is not None else ""
                updates[k] = s_val if s_val else (ex["gpu_indices"] or "0")
            elif k in not_null_defaults:
                updates[k] = str(v).strip() if v is not None else not_null_defaults[k]
            else:
                updates[k] = v

        if m:
            eff_ext_type = updates["external_cache_type"] if "external_cache_type" in updates else ex["external_cache_type"]
            eff_ext_path = updates["external_cache_path"] if "external_cache_path" in updates else ex["external_cache_path"]
            eff_ext_gb = updates["external_cache_gb"] if "external_cache_gb" in updates else ex["external_cache_gb"]
            if "offload_config" in updates:
                eff_offload = updates["offload_config"] or {}
            else:
                try:
                    eff_offload = json.loads(ex["offload_config_json"] or "{}")
                except Exception:
                    eff_offload = {}
            _validate_external_kv_cache_guardrail(
                m,
                external_cache_type=eff_ext_type,
                external_cache_path=eff_ext_path,
                external_cache_gb=eff_ext_gb,
                offload_config=eff_offload,
            )

        if ex["status"] == "milestone_signed":
            constraint_changed = any(
                (ck in updates and updates[ck] != ex[ck])
                for ck in ("target_gpu_count", "target_context_len", "target_concurrency", "kv_cache_dtype")
            )
            if constraint_changed and updates.get("status") != "archived":
                updates["status"] = "active"

        if "default_suite_id" in updates and not _table_has_column(conn, "optimization_campaigns", "default_suite_id"):
            updates.pop("default_suite_id", None)

        if updates:
            if "offload_config" in updates:
                updates["offload_config_json"] = json.dumps(updates.pop("offload_config") or {}, ensure_ascii=False)
            if "sizing_config" in updates:
                updates["sizing_config_json"] = json.dumps(updates.pop("sizing_config") or {}, ensure_ascii=False)
            updates["updated_at"] = now
            cols = ", ".join(f"{k} = ?" for k in updates.keys())
            conn.execute(f"UPDATE optimization_campaigns SET {cols} WHERE id = ?", (*updates.values(), campaign_id))
            _recompute_campaign_roofline_in_tx(conn, campaign_id, now)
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
                detail=_three_part_msg(
                    "无法删除包含活跃执行任务的记录",
                    f"存在正在排队或运行中的流水线任务（{'、'.join(running_tasks[:3])}）",
                    "请先中止上述任务并等待其释放资源后再执行删除。",
                ),
            )
        active_d0_rows = conn.execute(
            f"SELECT id, status FROM day0_runs WHERE task_id IN ({placeholders}) AND status IN ('queued', 'running')",
            uniq,
        ).fetchall()
        if active_d0_rows:
            d0_desc = "、".join(f"{r['id']} ({r['status']})" for r in active_d0_rows[:3])
            raise HTTPException(
                status_code=409,
                detail=_three_part_msg(
                    "无法删除关联活跃 AI 编码 Agent 的任务记录",
                    f"关联的 Day-0 / 性能优化 Agent 正在排队或运行中（{d0_desc}）",
                    "请先暂停或中止上述 Agent 运行记录，确认其退出活跃态后再执行删除。",
                ),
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
                    detail=_three_part_msg(
                        "无法删除关联活跃受管沙箱的记录",
                        f"关联的受管沙箱仍在占卡运行（{names}）",
                        "请先在「受管沙箱」或「人工验收台」停止该沙箱释放卡槽后再执行删除。",
                    ),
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
        # Preserve archived receipts & custom suites, detach campaign/round reference
        conn.execute("UPDATE receipts SET campaign_id = '', round_id = '' WHERE campaign_id = ?", (campaign_id,))
        conn.execute("UPDATE custom_evalith_suites SET campaign_id = '' WHERE campaign_id = ?", (campaign_id,))
        if _table_has_column(conn, "releases", "campaign_id"):
            conn.execute("UPDATE releases SET campaign_id = '' WHERE campaign_id = ?", (campaign_id,))
        if _table_has_column(conn, "evolution_exports", "campaign_id"):
            conn.execute("UPDATE evolution_exports SET campaign_id = '' WHERE campaign_id = ?", (campaign_id,))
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
            if "decision" in updates:
                dec_val = str(updates["decision"] or "")
                _sync_campaign_active_xengine_version_in_tx(
                    conn,
                    campaign_id,
                    now,
                    reverted_round_id=round_id if dec_val in ("reverted_dead_end", "rejected") else "",
                    promoted_round_id=round_id if dec_val == "promoted" else "",
                )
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


def _extract_suite_requirements(
    suite_id: str,
    custom_scenarios: list[dict[str, Any]] | None = None,
) -> tuple[int, int]:
    """Return (required_tp_size, max_scenario_context_tokens) inferred from suite id and spec."""
    sid = (suite_id or "").strip().lower()
    req_tp = 1
    m_tp = re.search(r"(?:^|[_\-])tp(\d+)(?:$|[_\-])", sid)
    if m_tp:
        req_tp = max(1, int(m_tp.group(1)))

    max_ctx = 0
    for sc in (custom_scenarios or []):
        sc_id = str(sc.get("scenario_id") or sc.get("id") or "").lower()
        for k in ("prompt_tokens", "context_len", "max_context_len", "input_tokens"):
            v = sc.get(k)
            if v is not None:
                try:
                    max_ctx = max(max_ctx, int(v))
                except Exception:
                    pass
        m_k = re.search(r"(?:^|[_\-])(\d+)k(?:$|[_\-])", sc_id)
        if m_k:
            max_ctx = max(max_ctx, int(m_k.group(1)) * 1024)
    if not max_ctx and "dsv41" in sid and req_tp >= 8:
        max_ctx = 131072
    return req_tp, max_ctx


def _validate_suite_hardware_compatibility(
    conn: sqlite3.Connection,
    suite_id: str,
    gpu_indices: str,
    max_model_len: int,
    recommended_suite: str = "quick_smoke",
) -> None:
    """Fail-fast on obvious suite/hardware mismatch (e.g. TP=8 128K suite on 1x GPU 32K) before burning 1800s."""
    sid = (suite_id or "").strip()
    if not sid:
        return
    tp_size = max(1, len([g for g in str(gpu_indices or "0").split(",") if g.strip()]))
    scenarios_spec: list[dict[str, Any]] = []
    cs_row = conn.execute("SELECT scenarios_json FROM custom_evalith_suites WHERE id = ?", (sid,)).fetchone()
    if cs_row:
        try:
            scenarios_spec = json.loads(cs_row["scenarios_json"] or "[]")
        except Exception:
            scenarios_spec = []
    else:
        try:
            cat = build_local_catalog(conn)
            for s in (cat.get("evalithSuites") or []):
                if s.get("id") == sid:
                    scenarios_spec = s.get("scenariosSpec") or []
                    break
        except Exception:
            scenarios_spec = []

    req_tp, req_max_ctx = _extract_suite_requirements(sid, scenarios_spec)
    rec = recommended_suite or "quick_smoke"
    if req_tp >= 2 and tp_size < req_tp:
        raise HTTPException(
            status_code=400,
            detail=(
                f"现状：当前仅分配 {tp_size} 张加速卡（GPU {gpu_indices}），但所选评测套件「{sid}」面向 {req_tp} 卡（TP={req_tp}）设计。"
                f" 原因：在少卡上强行运行多卡重型压测矩阵会导致高并发/长上下文请求超时（>1800s）且与单卡基线不同口径。"
                f" 下一步动作：请改选与当前卡数匹配的套件（推荐「{rec}」），或勾选满 {req_tp} 张空闲卡后再启动。"
            ),
        )
    if req_max_ctx > 0 and max_model_len > 0 and req_max_ctx > max_model_len * 2:
        raise HTTPException(
            status_code=400,
            detail=(
                f"现状：当前沙箱最大上下文为 {max_model_len // 1024}K，但评测套件「{sid}」包含高达 {req_max_ctx // 1024}K 的压测场景。"
                f" 原因：超长上下文请求超过沙箱 max_model_len 上限，将直接报错或长时间超时。"
                f" 下一步动作：请改选短上下文套件（推荐「{rec}」），或调高最大上下文长度后再启动。"
            ),
        )


@app.post("/api/tasks")
def create_pipeline_task(body: PipelineTaskCreate) -> dict[str, Any]:
    now = utc_now()
    tid = _new_id("task")
    req_sb_id = (body.sandbox_id or "").strip()
    eff_gpu_indices = (body.gpu_indices or "").strip() or "0"
    is_preflight = _is_preflight_only_task(body.task_mode, body.only_preflight)

    conn = get_conn()
    try:
        conn.execute("BEGIN IMMEDIATE")
        m = conn.execute("SELECT * FROM machines WHERE id = ?", (body.machine_id,)).fetchone()
        if not m:
            raise HTTPException(status_code=404, detail="目标算力机器不存在")
        _assert_machine_not_forbidden(m, "流水线验证任务启动")
        machine_d = dict(m)

        w = conn.execute("SELECT * FROM model_weights WHERE id = ?", (body.weight_id,)).fetchone()
        if not w:
            raise HTTPException(status_code=404, detail="目标模型权重不存在")
        _assert_weight_on_machine(w, m)

        if req_sb_id and not is_preflight:
            sb_ref = conn.execute("SELECT * FROM sandboxes WHERE id = ?", (req_sb_id,)).fetchone()
            if not sb_ref:
                raise HTTPException(
                    status_code=404,
                    detail=_three_part_msg(
                        f"未找到显式绑定的受管沙箱 ({req_sb_id})",
                        "请求传入的 sandbox_id 在数据库中不存在或已被移除",
                        "请重新选择当前处于 running 状态的同源受管沙箱，或切换为自动创建临时受管沙箱。",
                    ),
                )
            if sb_ref["machine_id"] != body.machine_id:
                raise HTTPException(
                    status_code=409,
                    detail=_three_part_msg(
                        f"受管沙箱「{sb_ref['name']}」跨节点复用被拦截",
                        f"该沙箱运行在节点 {sb_ref['machine_id']}，与当前任务所选节点 {body.machine_id} 不属于同一同源算力机",
                        "请将任务目标节点与复用沙箱保持一致，或清空沙箱绑定改用自动拉起沙箱。",
                    ),
                )
            if sb_ref["weight_id"] != body.weight_id:
                raise HTTPException(
                    status_code=409,
                    detail=_three_part_msg(
                        f"受管沙箱「{sb_ref['name']}」跨模型权重复用被拦截",
                        f"该沙箱加载的模型权重为 {sb_ref['weight_id']}（{sb_ref['served_model_name']}），与本次任务指定的模型权重 {body.weight_id} 不一致，复用将导致评测结果串台",
                        "请选择挂载相同模型权重的受管沙箱，或清空沙箱绑定由任务自动拉起对应模型沙箱。",
                    ),
                )
            if sb_ref["status"] != "running":
                raise HTTPException(
                    status_code=409,
                    detail=_three_part_msg(
                        f"受管沙箱「{sb_ref['name']}」不可复用（当前状态：{sb_ref['status']}）",
                        "仅支持显式绑定复用已启动就绪（status='running'）的目标受管沙箱",
                        "请等待沙箱就绪、重新启动沙箱，或清空 sandbox_id 由任务自动创建临时沙箱。",
                    ),
                )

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
                    if camp.get("external_cache_gb") is not None:
                        merged_launch.setdefault("external_cache_gb", camp["external_cache_gb"])
                try:
                    ocfg = json.loads(camp.get("offload_config_json") or "{}")
                    if ocfg:
                        merged_launch.setdefault("offload_config", ocfg)
                except Exception:
                    pass
                try:
                    scfg = json.loads(camp.get("sizing_config_json") or "{}")
                    if isinstance(scfg, dict) and scfg:
                        if isinstance(merged_launch.get("sizing_config"), dict):
                            merged_launch["sizing_config"] = {
                                **scfg,
                                **{k: v for k, v in merged_launch["sizing_config"].items() if v is not None},
                            }
                        else:
                            merged_launch["sizing_config"] = scfg
                        if (
                            scfg.get("enable_prefix_caching") is False
                            and "enable_prefix_caching" not in (body.launch_config or {})
                        ):
                            merged_launch["enable_prefix_caching"] = False
                        elif (
                            scfg.get("enable_prefix_caching") is True
                            and "enable_prefix_caching" not in (body.launch_config or {})
                        ):
                            merged_launch["enable_prefix_caching"] = True
                except Exception:
                    pass
                if not baseline_id:
                    if body.task_mode in ("iteration_smoke", "candidate_verify") and camp.get("best_receipt_id"):
                        baseline_id = camp["best_receipt_id"]
                    elif camp.get("baseline_receipt_id"):
                        baseline_id = camp["baseline_receipt_id"]

        # Auto-attach same-model baseline receipt for optimization / candidate verification tasks
        if not baseline_id and body.task_mode in ("iteration_smoke", "candidate_verify"):
            w_name_auto = (w["name"] or "").strip()
            eff_suite_auto = (body.suite_id or "quick_smoke").strip()
            if w_name_auto:
                auto_br = conn.execute(
                    """
                    SELECT id FROM receipts
                    WHERE lower(model) = lower(?)
                      AND (is_agent_baseline = 1 OR phase_tag = 'baseline')
                    ORDER BY
                      CASE WHEN suite_id = ? THEN 0 ELSE 1 END,
                      CASE WHEN phase_tag = 'baseline' THEN 0 ELSE 1 END,
                      created_at_utc ASC
                    LIMIT 1
                    """,
                    (w_name_auto, eff_suite_auto),
                ).fetchone()
                if auto_br:
                    baseline_id = auto_br["id"]

        # Enforce two-tier external KV cache guardrail when configured
        if not is_preflight:
            rec_suite = "quick_smoke"
            if baseline_id:
                br_s = conn.execute("SELECT suite_id FROM receipts WHERE id = ?", (baseline_id,)).fetchone()
                if br_s and (br_s["suite_id"] or "").strip():
                    rec_suite = str(br_s["suite_id"]).strip()
            _validate_suite_hardware_compatibility(
                conn,
                suite_id=(body.suite_id or "quick_smoke").strip(),
                gpu_indices=eff_gpu_indices,
                max_model_len=int(merged_launch.get("max_model_len") or 32768),
                recommended_suite=rec_suite,
            )
            _validate_external_kv_cache_guardrail(
                m,
                external_cache_type=merged_launch.get("external_cache_type"),
                external_cache_path=merged_launch.get("external_cache_path"),
                external_cache_gb=merged_launch.get("external_cache_gb"),
                offload_config=merged_launch.get("offload_config"),
            )
            # L1 transactional GPU/NPU slot conflict check (exempts explicit reused sandbox_id & sibling tasks sharing it)
            _check_l1_gpu_slot_conflict(
                conn,
                machine_d,
                eff_gpu_indices,
                exempt_sandbox_id=req_sb_id,
            )

        # L2 fast host physical VRAM precheck when auto-creating a new container on a live NVIDIA node
        if (
            not is_preflight
            and not req_sb_id
            and body.auto_create_sandbox
            and not (body.sandbox_endpoint or "").strip()
            and (machine_d.get("backend") or "sm120") == "sm120"
            and (
                machine_d.get("connection_mode") == "local"
                or (bool((machine_d.get("ssh_host") or "").strip()) and machine_d.get("last_probe_ok") == 1)
            )
        ):
            ok_l2, _, err_l2, is_vram_conflict = check_host_nvidia_vram_lock(machine_d, eff_gpu_indices)
            if not ok_l2 and is_vram_conflict:
                raise HTTPException(status_code=409, detail=err_l2)

        eff_task_name = body.name.strip()
        if camp_id:
            camp_row = conn.execute("SELECT * FROM optimization_campaigns WHERE id = ?", (camp_id,)).fetchone()
            if camp_row:
                camp = dict(camp_row)
                is_coding_opt = bool(merged_launch.get("enable_coding_agent")) and body.task_mode not in ("onboarding_baseline", "baseline_capture", "deploy_preflight")
                split_from_old_round_no: int | None = None

                # Guard against overlapping a brand-new AI coding optimization onto a round that already produced a receipt
                if round_id and is_coding_opt:
                    rd_chk = conn.execute(
                        "SELECT id, round_no, receipt_id FROM campaign_rounds WHERE id = ? AND campaign_id = ?",
                        (round_id, camp_id),
                    ).fetchone()
                    if rd_chk and (rd_chk["receipt_id"] or "").strip():
                        has_rcp = conn.execute("SELECT 1 FROM receipts WHERE id = ?", (rd_chk["receipt_id"],)).fetchone()
                        if has_rcp:
                            split_from_old_round_no = int(rd_chk["round_no"] or 0)
                            round_id = ""

                if not round_id:
                    # Prefer reusing an empty planned round (no tasks bound yet) instead of skipping round numbers
                    empty_planned = conn.execute(
                        """
                        SELECT r.id, r.round_no, r.title, r.ladder_level, r.hypothesis
                        FROM campaign_rounds r
                        WHERE r.campaign_id = ?
                          AND r.decision = 'planned'
                          AND COALESCE(r.receipt_id, '') = ''
                          AND NOT EXISTS (
                              SELECT 1 FROM pipeline_tasks pt
                              WHERE pt.round_id = r.id AND pt.status IN ('queued', 'running', 'completed', 'awaiting_review')
                          )
                        ORDER BY r.round_no ASC
                        LIMIT 1
                        """,
                        (camp_id,),
                    ).fetchone()
                    if empty_planned:
                        round_id = empty_planned["id"]
                        new_rno = int(empty_planned["round_no"] or 1)
                        raw_rt = "" if split_from_old_round_no else body.round_title.strip()
                        eff_title = (
                            raw_rt
                            or (empty_planned["title"] if empty_planned["title"] and not re.match(r"^第\s*\d+\s*轮优化$", empty_planned["title"].strip()) else "")
                            or f"{w['name']} · 第 {new_rno} 轮优化"
                        )
                        if split_from_old_round_no:
                            eff_task_name = f"{w['name']} · 第 {new_rno} 轮优化"
                        eff_hyp = body.round_hypothesis.strip() or (empty_planned["hypothesis"] or "")
                        eff_lvl = body.round_ladder_level.strip() or (empty_planned["ladder_level"] or "")
                        conn.execute(
                            """
                            UPDATE campaign_rounds
                            SET task_id = ?, decision = 'running', title = ?, hypothesis = ?, ladder_level = ?, updated_at = ?
                            WHERE id = ?
                            """,
                            (tid, eff_title, eff_hyp, eff_lvl, now, round_id),
                        )
                    else:
                        round_id = _new_id("rnd")
                        max_no = conn.execute("SELECT COALESCE(MAX(round_no), 0) FROM campaign_rounds WHERE campaign_id = ?", (camp_id,)).fetchone()[0]
                        new_rno = int(max_no) + 1
                        is_base_mode = body.task_mode in ("onboarding_baseline", "baseline_capture", "deploy_preflight")
                        ladder = body.round_ladder_level.strip() or ("Baseline" if is_base_mode else "")
                        type_by_lvl = {
                            "Baseline": "onboarding_baseline",
                            "L1": "l1_config",
                            "L2": "l2_cache_storage",
                            "L3": "l3_kernel_runtime",
                            "L4": "l4_algorithm",
                            "Day0": "day0_bringup",
                        }
                        r_type = type_by_lvl.get(ladder, "onboarding_baseline" if is_base_mode else "general")
                        if split_from_old_round_no:
                            r_title = f"{w['name']} · 第 {new_rno} 轮优化"
                            eff_task_name = r_title
                        else:
                            r_title = body.round_title.strip() or eff_task_name
                        conn.execute(
                            """
                            INSERT INTO campaign_rounds
                            (id, campaign_id, round_no, round_type, ladder_level, title, hypothesis,
                             git_branch, task_id, decision, created_at, updated_at)
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?)
                            """,
                            (
                                round_id, camp_id, new_rno, r_type, ladder, r_title,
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
                tid, eff_task_name, body.task_mode, body.machine_id, eff_gpu_indices,
                body.weight_id, body.base_image_id or None,
                body.xengine_version_id or None, body.evolith_version_id or None, body.evalith_version_id or None,
                baseline_id, (body.suite_id or "quick_smoke").strip(),
                req_sb_id, body.sandbox_endpoint.strip(),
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
    except Exception:
        if conn.in_transaction:
            conn.rollback()
        raise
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
        exists = conn.execute("SELECT id, name FROM custom_evalith_suites WHERE id = ?", (suite_id,)).fetchone()
        if not exists:
            raise HTTPException(status_code=404, detail=f"未找到自定义评测套件 `{suite_id}`（内置套件不可删除）")
        active_tasks = conn.execute(
            "SELECT id, name, status FROM pipeline_tasks WHERE suite_id = ? AND status IN ('queued', 'running')",
            (suite_id,),
        ).fetchall()
        if active_tasks:
            tk_desc = "、".join(f"「{r['name']}」({r['id']})" for r in active_tasks[:3])
            raise HTTPException(
                status_code=409,
                detail=_three_part_msg(
                    f"无法删除自定义评测套件 `{suite_id}`",
                    f"当前仍有正在排队或运行中的流水线任务引用该套件：{tk_desc}",
                    "请先等待相关评测任务执行完成或手动取消任务后再删除该套件。",
                ),
            )
        if _table_has_column(conn, "optimization_campaigns", "default_suite_id"):
            conn.execute(
                "UPDATE optimization_campaigns SET default_suite_id = '', updated_at = ? WHERE default_suite_id = ?",
                (utc_now(), suite_id),
            )
        conn.execute("DELETE FROM custom_evalith_suites WHERE id = ?", (suite_id,))
        conn.commit()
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


@app.post("/api/day0/prompt-template/reset")
def api_reset_day0_prompt_template() -> dict[str, Any]:
    tpl = save_day0_prompt_template(reset=True)
    return {
        "ok": True,
        **tpl,
        "default_system_prompt": DEFAULT_DAY0_SYSTEM_PROMPT,
        "default_user_prompt_template": DEFAULT_DAY0_USER_PROMPT_TEMPLATE,
    }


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
    conn = get_conn()
    try:
        tk = conn.execute("SELECT machine_id FROM pipeline_tasks WHERE id = ?", (task_id,)).fetchone()
        if tk and tk["machine_id"]:
            m = conn.execute("SELECT * FROM machines WHERE id = ?", (tk["machine_id"],)).fetchone()
            if m:
                _assert_machine_not_forbidden(m, "Day-0 Agent 触发运行")
    finally:
        conn.close()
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


_DIAGNOSTIC_DIFF_WATERMARK = "# [XFORGE-WIP-UNVERIFIED] Diagnostic diff only — NOT certified for release or upstream merge"


@app.get("/api/day0-runs/{run_id}")
def api_get_day0_run(run_id: str) -> dict[str, Any]:
    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM day0_runs WHERE id = ?", (run_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="未找到 Agent 执行记录")
        return row_to_day0_run(row, compact=False)
    finally:
        conn.close()


@app.get("/api/day0-runs/{run_id}/diagnostic-diff")
def api_get_day0_diagnostic_diff(run_id: str) -> dict[str, Any]:
    """Export masked WIP diagnostic diff for local debugging (strictly watermarked as uncertified)."""
    conn = get_conn()
    try:
        run_row = conn.execute("SELECT * FROM day0_runs WHERE id = ?", (run_id,)).fetchone()
        if not run_row:
            raise HTTPException(
                status_code=404,
                detail=_three_part_msg(
                    f"未找到 Agent 运行记录 ({run_id})",
                    "指定的 day0_runs 记录不存在或已被清理",
                    "请刷新任务详情页后选择有效的运行记录导出诊断补丁。",
                ),
            )
        run_d = dict(run_row)
        ev_rows = conn.execute(
            """
            SELECT step_no, title, payload_json
            FROM agent_events
            WHERE run_id = ? AND event_type = 'file_diff'
            ORDER BY id ASC
            """,
            (run_id,),
        ).fetchall()
    finally:
        conn.close()

    diff_sections: list[str] = []
    covered_paths: set[str] = set()

    for ev in ev_rows:
        try:
            payload = json.loads(ev["payload_json"] or "{}")
        except Exception:
            payload = {}
        fpath = str(payload.get("path") or "workspace_file").strip()
        raw_diff = str(payload.get("diff") or "").strip()
        if not raw_diff:
            continue
        covered_paths.add(fpath)
        if not raw_diff.startswith("--- "):
            raw_diff = f"--- a/{fpath}\n+++ b/{fpath}\n{raw_diff}"
        diff_sections.append(f"# [step {ev['step_no']}] {ev['title'] or fpath}\n{raw_diff}")

    # Include generated_files_json / toolbox_state.touched_files not already covered by file_diff events
    extra_files: list[tuple[str, str]] = []
    try:
        for gf in json.loads(run_d.get("generated_files_json") or "[]"):
            if isinstance(gf, dict) and gf.get("path") and gf.get("content") is not None:
                extra_files.append((str(gf["path"]).strip(), str(gf["content"])))
    except Exception:
        pass
    try:
        tb = json.loads(run_d.get("toolbox_state_json") or "{}")
        if isinstance(tb, dict) and isinstance(tb.get("touched_files"), dict):
            for p_k, p_v in tb["touched_files"].items():
                if p_k and p_v is not None:
                    extra_files.append((str(p_k).strip(), str(p_v)))
    except Exception:
        pass

    for fpath, content in extra_files:
        if fpath in covered_paths:
            continue
        covered_paths.add(fpath)
        udiff = "\n".join(
            difflib.unified_diff(
                [],
                content.splitlines(),
                fromfile="/dev/null",
                tofile=f"b/{fpath}",
                lineterm="",
            )
        )
        if udiff.strip():
            diff_sections.append(udiff)

    body_text = (
        "\n\n".join(diff_sections)
        if diff_sections
        else f"# No workspace file modifications recorded yet for run {run_id}."
    )
    masked_body = mask_diagnostic_secrets(body_text)
    header_lines = [
        _DIAGNOSTIC_DIFF_WATERMARK,
        f"# run_id: {run_id} | task_id: {run_d.get('task_id') or ''} | status: {run_d.get('status') or ''} | exported_at: {utc_now()}",
        "",
    ]
    full_diff = "\n".join(header_lines) + masked_body.rstrip() + "\n"
    return {
        "ok": True,
        "run_id": run_id,
        "filename": f"debug-{run_id}.diff",
        "diff_text": full_diff,
    }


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
    conn = get_conn()
    try:
        r_row = conn.execute("SELECT * FROM day0_runs WHERE id = ?", (run_id,)).fetchone()
        if not r_row:
            raise HTTPException(status_code=404, detail=f"未找到 Agent 运行记录：{run_id}")
        if r_row["status"] not in ("queued", "running") and (r_row["task_id"] or "").strip():
            t_row = conn.execute("SELECT * FROM pipeline_tasks WHERE id = ?", (r_row["task_id"],)).fetchone()
            if t_row:
                m_row = conn.execute("SELECT * FROM machines WHERE id = ?", (t_row["machine_id"],)).fetchone()
                if m_row:
                    _assert_machine_not_forbidden(m_row, "Day-0 Agent 恢复续跑")
                    needs_slot = (
                        not (t_row["result_receipt_id"] or "").strip()
                        and not _is_preflight_only_task(t_row["task_mode"], t_row["only_preflight"])
                        and not (t_row["sandbox_endpoint"] or "").strip()
                    )
                    if needs_slot:
                        _check_l1_gpu_slot_conflict(
                            conn,
                            dict(m_row),
                            (t_row["gpu_indices"] or "0").strip() or "0",
                            exempt_sandbox_id=(t_row["sandbox_id"] or "").strip(),
                            exempt_task_id=t_row["id"],
                        )
    finally:
        conn.close()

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
    """Real-time SSE stream of structured Agent events (merges in-memory pub/sub + cross-process MCP SQLite tail)."""
    def _gen():
        q = subscribe_agent_events(run_id)
        last_id = int(after_id or 0)
        keepalive_ticks = 0
        try:
            def _flush_db_tail() -> bool:
                nonlocal last_id
                saw_terminal = False
                for db_ev in list_events(run_id, after_id=last_id):
                    last_id = max(last_id, int(db_ev["id"]))
                    yield_chunks.append(f"id: {db_ev['id']}\ndata: {json.dumps(db_ev, ensure_ascii=False)}\n\n")
                    if db_ev.get("event_type") in ("done", "paused"):
                        saw_terminal = True
                return saw_terminal

            yield_chunks: list[str] = []
            _flush_db_tail()
            for ch in yield_chunks:
                yield ch
            yield_chunks.clear()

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
                    _ = q.get(timeout=1.2)
                    # Drain any remaining queued notifications and read authoritative ordered rows from SQLite
                    while not q.empty():
                        try:
                            q.get_nowait()
                        except queue.Empty:
                            break
                    done_now = _flush_db_tail()
                    for ch in yield_chunks:
                        yield ch
                    yield_chunks.clear()
                    if done_now:
                        return
                except queue.Empty:
                    # Also tail SQLite so child `xforge_mcp_server` events (`gate_check`, `file_diff`) stream live
                    done_now = _flush_db_tail()
                    for ch in yield_chunks:
                        yield ch
                    yield_chunks.clear()
                    if done_now:
                        return
                    keepalive_ticks += 1
                    if keepalive_ticks % 8 == 0:
                        yield ": keepalive\n\n"
                    conn = get_conn()
                    try:
                        row = conn.execute("SELECT status FROM day0_runs WHERE id = ?", (run_id,)).fetchone()
                        st = row["status"] if row else ""
                    finally:
                        conn.close()
                    if st and st not in ("queued", "running"):
                        _flush_db_tail()
                        for ch in yield_chunks:
                            yield ch
                        yield_chunks.clear()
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
    """Snapshot an AI-generated Day-0 XEngine workspace into a component_version, bind campaign+task, and continue baseline deployment."""
    try:
        prom = promote_day0_run_version(run_id)
    except ValueError as exc:
        msg = str(exc)
        raise HTTPException(status_code=404 if "未找到" in msg else 400, detail=msg) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    ver_row = prom["version"]
    task_d = prom.get("task") or {}
    task_id = (task_d.get("id") or "").strip()
    auto_continued = False
    slot_busy = False
    slot_conflict_detail = ""

    if task_id and not (task_d.get("result_receipt_id") or "").strip() and task_d.get("status") not in ("queued", "running", "cancelled"):
        mode = _canonical_mode(task_d.get("task_mode") or "onboarding_baseline", int(task_d.get("only_preflight") or 0))
        if mode == "deploy_preflight":
            now = utc_now()
            conn = get_conn()
            try:
                conn.execute(
                    """
                    UPDATE pipeline_tasks
                    SET status = 'completed',
                        current_step = ?,
                        error_message = '',
                        verdict_status = 'PASSED',
                        finished_at = ?,
                        updated_at = ?
                    WHERE id = ?
                    """,
                    (f"Day-0 适配通过（已更新至 {ver_row['name']}）", now, now, task_id),
                )
                if (task_d.get("round_id") or "").strip():
                    conn.execute(
                        "UPDATE campaign_rounds SET decision = 'kept', updated_at = ? WHERE id = ? AND decision = 'running'",
                        (now, task_d["round_id"]),
                    )
                conn.commit()
            finally:
                conn.close()
        else:
            conn = get_conn()
            try:
                m_row = conn.execute("SELECT * FROM machines WHERE id = ?", (task_d["machine_id"],)).fetchone()
                if m_row:
                    _assert_machine_not_forbidden(m_row, "Day-0 固化后沙箱部署接续")
                    if not (task_d.get("sandbox_endpoint") or "").strip():
                        try:
                            _check_l1_gpu_slot_conflict(
                                conn,
                                dict(m_row),
                                (task_d.get("gpu_indices") or "0").strip() or "0",
                                exempt_sandbox_id=(task_d.get("sandbox_id") or "").strip(),
                                exempt_task_id=task_id,
                            )
                        except HTTPException as exc_slot:
                            if exc_slot.status_code == 409:
                                slot_busy = True
                                slot_conflict_detail = str(exc_slot.detail)
                                now_b = utc_now()
                                conn.execute(
                                    """
                                    UPDATE pipeline_tasks
                                    SET status = 'failed',
                                        current_step = 'Day-0 适配已通过 · 目标卡槽暂被占用，空闲后点击部署即可立基线',
                                        error_message = ?,
                                        xengine_version_id = ?,
                                        finished_at = ?,
                                        updated_at = ?
                                    WHERE id = ?
                                    """,
                                    (slot_conflict_detail, ver_row["id"], now_b, now_b, task_id),
                                )
                                if (task_d.get("round_id") or "").strip():
                                    conn.execute(
                                        "UPDATE campaign_rounds SET decision = 'planned', updated_at = ? WHERE id = ? AND decision NOT IN ('promoted', 'awaiting_review')",
                                        (now_b, task_d["round_id"]),
                                    )
                                conn.commit()
                            else:
                                raise
            finally:
                conn.close()

            if not slot_busy:
                auto_continued = continue_pipeline_after_day0(task_id, run_id, ver_row)
                if not auto_continued:
                    conn_chk = get_conn()
                    try:
                        t_chk = conn_chk.execute(
                            "SELECT current_step, error_message FROM pipeline_tasks WHERE id = ?",
                            (task_id,),
                        ).fetchone()
                        if t_chk and "目标卡槽暂被占用" in (t_chk["current_step"] or ""):
                            slot_busy = True
                            slot_conflict_detail = t_chk["error_message"] or ""
                    finally:
                        conn_chk.close()

    res_out: dict[str, Any] = {
        "ok": True,
        "version": ver_row,
        "taskId": task_id,
        "autoContinued": auto_continued,
        "slotBusy": slot_busy,
        "taskPreset": prom["taskPreset"],
    }
    if slot_conflict_detail:
        res_out["slotConflictDetail"] = slot_conflict_detail
    return res_out


# ── Static Frontend Hosting (Zero-Build Native ES Modules: enforce ETag revalidation to prevent stale sub-imports) ──

@app.middleware("http")
async def _no_cache_native_esm_middleware(request: Request, call_next):
    response = await call_next(request)
    path = request.url.path
    if path == "/" or path.startswith("/src/") or path.endswith((".html", ".js", ".css")):
        response.headers["Cache-Control"] = "no-cache, must-revalidate"
    return response


app.mount("/src", StaticFiles(directory=str(REPO_ROOT / "src")), name="src")


@app.get("/")
def serve_index() -> FileResponse:
    return FileResponse(str(REPO_ROOT / "index.html"), headers={"Cache-Control": "no-cache, must-revalidate"})
