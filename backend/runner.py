"""Real asynchronous SSH/local pipeline executor for XForge (Pre-Optimization + Post-Optimization).

Supported task modes:
  - deploy_preflight (alias: preflight_only, day0_bringup):
      Lock SHAs -> sync XEngine checkout -> run `xengine_worker.capabilities --json` with mounted worker override.
  - baseline_capture:
      Pre-optimization baseline: preflight -> managed sandbox -> `evalith run` (+ optional logprob/greedy probes)
      -> save raw ReceiptV1 + mark as baseline -> optionally stop baseline sandbox to free GPU.
  - candidate_verify (alias: evalith_verify, evolve_and_verify):
      Post-optimization verification: preflight -> cold managed sandbox -> push baseline raw ReceiptV1 as `--incumbent`
      -> `evalith run --incumbent ...` (+ optional probes) -> save receipt & markdown report
      -> keep sandbox alive and push to Human Review Desk (`awaiting_review`).
"""
from __future__ import annotations

import base64
import json
import re
import shlex
import threading
import uuid
from datetime import datetime, timezone
from typing import Any

from .day0_agent import trigger_day0_run
from .db import get_conn, utc_now
from .local_catalog import load_cached_local_catalog
from .prober import _run_remote_or_local
from .sandbox import (
    compute_expiry_utc,
    ensure_evalith_python,
    get_work_root,
    infer_machine_gpu_count,
    normalize_openai_origin,
    parse_gpu_slot_set,
    sanitize_slug,
    start_managed_sandbox,
    stop_managed_sandbox,
    sync_component_version,
)
from .versions import resolve_git_ref

_CANCEL_FLAGS: dict[str, threading.Event] = {}
_SANDBOX_MAP_LOCK = threading.Lock()
_TASK_CREATED_SANDBOXES: dict[str, str] = {}


def _ts() -> str:
    return datetime.now(timezone.utc).strftime("%H:%M:%S")


def _append_log(task_id: str, line: str, step: str | None = None, status: str | None = None) -> None:
    conn = get_conn()
    try:
        row = conn.execute("SELECT log_text FROM pipeline_tasks WHERE id = ?", (task_id,)).fetchone()
        if not row:
            return
        prev = row["log_text"] or ""
        new_log = f"{prev}[{_ts()}] {line}\n"
        now = utc_now()
        if step is not None and status is not None:
            conn.execute(
                "UPDATE pipeline_tasks SET log_text = ?, current_step = ?, status = ?, updated_at = ? WHERE id = ?",
                (new_log, step, status, now, task_id),
            )
        elif step is not None:
            conn.execute(
                "UPDATE pipeline_tasks SET log_text = ?, current_step = ?, updated_at = ? WHERE id = ?",
                (new_log, step, now, task_id),
            )
        elif status is not None:
            conn.execute(
                "UPDATE pipeline_tasks SET log_text = ?, status = ?, updated_at = ? WHERE id = ?",
                (new_log, status, now, task_id),
            )
        else:
            conn.execute(
                "UPDATE pipeline_tasks SET log_text = ?, updated_at = ? WHERE id = ?",
                (new_log, now, task_id),
            )
        conn.commit()
    finally:
        conn.close()


def _finish_task(
    task_id: str,
    status: str,
    step: str,
    error_message: str = "",
    result_receipt_id: str = "",
    verdict_status: str = "",
    markdown_report: str = "",
) -> None:
    conn = get_conn()
    try:
        now = utc_now()
        conn.execute(
            """
            UPDATE pipeline_tasks
            SET status = ?, current_step = ?, error_message = ?,
                result_receipt_id = CASE WHEN ? != '' THEN ? ELSE result_receipt_id END,
                verdict_status = CASE WHEN ? != '' THEN ? ELSE verdict_status END,
                markdown_report = CASE WHEN ? != '' THEN ? ELSE markdown_report END,
                finished_at = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                status,
                step,
                error_message,
                result_receipt_id,
                result_receipt_id,
                verdict_status,
                verdict_status,
                markdown_report,
                markdown_report,
                now,
                now,
                task_id,
            ),
        )
        conn.commit()
    finally:
        conn.close()


def cancel_pipeline_task(task_id: str) -> bool:
    ev = _CANCEL_FLAGS.get(task_id)
    if ev:
        ev.set()
    _append_log(task_id, "收到人工取消指令，正在终止后续步骤…", status="cancelled")

    # Immediately stop any temporary managed sandbox auto-created by this task to guarantee zero leaked GPU locks
    sb_to_stop: dict[str, Any] | None = None
    machine_to_stop: dict[str, Any] | None = None
    with _SANDBOX_MAP_LOCK:
        tracked_sb_id = _TASK_CREATED_SANDBOXES.get(task_id, "")
    conn = get_conn()
    try:
        t_row = conn.execute(
            "SELECT id, machine_id, sandbox_id, round_id FROM pipeline_tasks WHERE id = ?",
            (task_id,),
        ).fetchone()
        if t_row:
            cand_sb_id = tracked_sb_id or (t_row["sandbox_id"] or "").strip()
            if cand_sb_id:
                sb_row = conn.execute("SELECT * FROM sandboxes WHERE id = ?", (cand_sb_id,)).fetchone()
                if sb_row:
                    work_dir = (sb_row["work_dir"] or "").rstrip("/")
                    is_task_temp = bool(tracked_sb_id and tracked_sb_id == sb_row["id"]) or work_dir.endswith(f"/runs/{task_id}")
                    if is_task_temp and sb_row["status"] in ("starting", "running"):
                        sb_to_stop = dict(sb_row)
                        m_row = conn.execute("SELECT * FROM machines WHERE id = ?", (sb_row["machine_id"],)).fetchone()
                        machine_to_stop = dict(m_row) if m_row else None
            if (t_row["round_id"] or "").strip():
                conn.execute(
                    "UPDATE campaign_rounds SET decision = 'rejected', updated_at = ? WHERE id = ? AND decision = 'running'",
                    (utc_now(), t_row["round_id"]),
                )
                conn.commit()
    finally:
        conn.close()

    if sb_to_stop:
        if machine_to_stop:
            stop_managed_sandbox(machine_to_stop, sb_to_stop)
        now = utc_now()
        conn = get_conn()
        try:
            conn.execute(
                "UPDATE sandboxes SET status = 'stopped', health_ok = 0, stopped_at = ?, updated_at = ? WHERE id = ?",
                (now, now, sb_to_stop["id"]),
            )
            conn.commit()
        finally:
            conn.close()
        _append_log(task_id, f"已同步停止任务临时受管沙箱 {sb_to_stop['container_name']} 并释放卡槽。")

    _finish_task(task_id, "cancelled", "已取消", "任务被用户手动取消")
    return True


def start_pipeline_task(task_id: str) -> None:
    ev = threading.Event()
    _CANCEL_FLAGS[task_id] = ev
    t = threading.Thread(target=_execute_task, args=(task_id, ev), daemon=True)
    t.start()


def continue_pipeline_after_day0(task_id: str, run_id: str, ver_row: dict[str, Any]) -> bool:
    """Seamlessly resume a preflight-paused pipeline task right after Day-0 Agent passes L0–L2 gates."""
    if not task_id or task_id in _CANCEL_FLAGS:
        return False
    now = utc_now()
    conn = get_conn()
    try:
        t_row = conn.execute("SELECT id, round_id, result_receipt_id FROM pipeline_tasks WHERE id = ?", (task_id,)).fetchone()
        if not t_row or (t_row["result_receipt_id"] or "").strip():
            return False
        conn.execute(
            """
            UPDATE pipeline_tasks
            SET status = 'running',
                current_step = ?,
                error_message = '',
                xengine_version_id = ?,
                finished_at = NULL,
                updated_at = ?
            WHERE id = ?
            """,
            (
                f"4/5 Day-0 适配通过 · 使用 {ver_row.get('name') or ver_row.get('id')} 拉起沙箱立基线",
                ver_row["id"],
                now,
                task_id,
            ),
        )
        if (t_row["round_id"] or "").strip():
            conn.execute(
                "UPDATE campaign_rounds SET decision = 'running', updated_at = ? WHERE id = ?",
                (now, t_row["round_id"]),
            )
        conn.commit()
    finally:
        conn.close()

    _append_log(
        task_id,
        f"[Day-0 自动接续] Day-0 Agent ({run_id}) 已通过真机门控，自动切换至组件版本「{ver_row.get('name')}」并继续执行沙箱部署与 Evalith 验证…",
    )
    start_pipeline_task(task_id)
    return True


def _check_cancelled(task_id: str, ev: threading.Event) -> bool:
    if ev.is_set():
        _finish_task(task_id, "cancelled", "已取消", "任务被用户手动取消")
        return True
    return False


def _canonical_mode(raw_mode: str, only_preflight: int = 0) -> str:
    if raw_mode in ("deploy_preflight", "preflight_only", "day0_bringup"):
        return "deploy_preflight"
    if raw_mode in ("onboarding_baseline", "baseline_capture"):
        return "deploy_preflight" if only_preflight else "baseline_capture"
    if raw_mode == "iteration_smoke":
        return "iteration_smoke"
    return "candidate_verify"


def _sync_campaign_after_task(
    task: dict[str, Any],
    *,
    receipt_id: str = "",
    gates_passed: bool | None = None,
    verdict_status: str = "",
    failed: bool = False,
) -> None:
    """Automatically update bound campaign_rounds & optimization_campaigns when a task completes."""
    camp_id = (task.get("campaign_id") or "").strip()
    round_id = (task.get("round_id") or "").strip()
    if not camp_id:
        return
    from .campaigns import compute_roofline, extract_receipt_metrics

    now = utc_now()
    conn = get_conn()
    try:
        camp_row = conn.execute("SELECT * FROM optimization_campaigns WHERE id = ?", (camp_id,)).fetchone()
        if not camp_row:
            return
        camp = dict(camp_row)
        rcp_row = conn.execute("SELECT * FROM receipts WHERE id = ?", (receipt_id,)).fetchone() if receipt_id else None
        rcp = dict(rcp_row) if rcp_row else None
        metrics = extract_receipt_metrics(rcp) if rcp else {}
        if verdict_status:
            metrics["verdict"] = verdict_status

        if round_id:
            if failed or (gates_passed is False):
                decision = "rejected"
            elif task.get("task_mode") in ("onboarding_baseline", "baseline_capture") and gates_passed is True:
                decision = "promoted"
            elif task.get("task_mode") == "iteration_smoke" and gates_passed is True:
                decision = "kept"
            elif receipt_id:
                decision = "awaiting_review"
            else:
                decision = "kept"
            conn.execute(
                """
                UPDATE campaign_rounds
                SET receipt_id = CASE WHEN ? != '' THEN ? ELSE receipt_id END,
                    decision = ?,
                    metrics_snapshot_json = CASE WHEN ? != '{}' THEN ? ELSE metrics_snapshot_json END,
                    updated_at = ?
                WHERE id = ?
                """,
                (
                    receipt_id,
                    receipt_id,
                    decision,
                    json.dumps(metrics, ensure_ascii=False),
                    json.dumps(metrics, ensure_ascii=False),
                    now,
                    round_id,
                ),
            )

        # Auto-bind baseline_receipt_id on first passing baseline run
        new_base_id = camp.get("baseline_receipt_id") or ""
        new_best_id = camp.get("best_receipt_id") or ""
        if receipt_id and gates_passed is True:
            if not new_base_id and task.get("task_mode") in ("onboarding_baseline", "baseline_capture"):
                new_base_id = receipt_id
            if not new_best_id:
                new_best_id = receipt_id
            elif new_best_id != receipt_id:
                # Promote best if throughput improved or TPOT reduced
                old_best_r = conn.execute("SELECT * FROM receipts WHERE id = ?", (new_best_id,)).fetchone()
                old_m = extract_receipt_metrics(dict(old_best_r)) if old_best_r else {}
                if (metrics.get("tpotMs") and old_m.get("tpotMs") and metrics["tpotMs"] < old_m["tpotMs"]) or (
                    metrics.get("throughputTps") and old_m.get("throughputTps") and metrics["throughputTps"] > old_m["throughputTps"]
                ):
                    new_best_id = receipt_id

        # Recompute roofline with latest metrics
        m_row = conn.execute("SELECT * FROM machines WHERE id = ?", (camp["machine_id"],)).fetchone()
        w_row = conn.execute("SELECT * FROM model_weights WHERE id = ?", (camp["weight_id"],)).fetchone()
        b_row = conn.execute("SELECT * FROM receipts WHERE id = ?", (new_base_id,)).fetchone() if new_base_id else None
        best_row = conn.execute("SELECT * FROM receipts WHERE id = ?", (new_best_id,)).fetchone() if new_best_id else None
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
            """
            UPDATE optimization_campaigns
            SET baseline_receipt_id = ?, best_receipt_id = ?, roofline_json = ?, updated_at = ?
            WHERE id = ?
            """,
            (new_base_id, new_best_id, json.dumps(roofline, ensure_ascii=False), now, camp_id),
        )
        conn.commit()
    except Exception:
        pass
    finally:
        conn.close()


def _write_remote_file(machine: dict[str, Any], remote_path: str, content: str) -> tuple[bool, str]:
    b64 = base64.b64encode(content.encode("utf-8")).decode("ascii")
    cmd = (
        f"mkdir -p $(dirname {shlex.quote(remote_path)}) && "
        f"python3 -c \"import base64, pathlib; pathlib.Path({remote_path!r}).write_bytes(base64.b64decode('{b64}'))\" "
        f"&& echo OK"
    )
    ok, out, err = _run_remote_or_local(machine, cmd, timeout_s=20)
    if not ok or "OK" not in out:
        return False, err or out
    return True, ""


def _parse_verdict_from_markdown(md_text: str) -> tuple[str, float | None]:
    verdict = ""
    gain_pct: float | None = None
    m_v = re.search(r"\b(ACCEPTED|REJECTED|INCONCLUSIVE)\b", md_text or "")
    if m_v:
        verdict = m_v.group(1)
    m_g = re.search(r"weighted[^0-9+-]*([+-]?\d+(?:\.\d+)?)\s*%", md_text or "", re.I)
    if m_g:
        try:
            gain_pct = float(m_g.group(1))
        except Exception:
            gain_pct = None
    return verdict, gain_pct


def _normalize_evalith_receipt(
    raw: dict[str, Any],
    *,
    fallback_id: str,
    locked: dict[str, Any],
    machine: dict[str, Any],
    served_model: str,
    world_size: int,
    endpoint_origin: str,
    task_id: str,
    sandbox_id: str,
    phase_tag: str,
    incumbent_receipt_id: str,
    verdict_status: str,
    weighted_tps_gain_pct: float | None,
    markdown_report: str,
    extra_probes: dict[str, Any] | None = None,
) -> dict[str, Any]:
    fp = raw.get("fingerprint") or {}
    gates = raw.get("gates") or {}
    scenarios = raw.get("scenarios") or []
    primary = next((s for s in scenarios if s.get("scenario_id") == "b1_128_256"), scenarios[0] if scenarios else None)
    c32 = next((s for s in scenarios if "c32" in (s.get("scenario_id") or "") or "c16" in (s.get("scenario_id") or "")), None)
    rid = str(raw.get("run_id") or fallback_id)
    xe_sha = (locked.get("xengine", {}).get("sha") or "")[:7]
    xe_ver = fp.get("version") or f"{locked.get('xengine', {}).get('name', 'xengine')}@{xe_sha or 'unknown'}"
    return {
        "id": rid,
        "schema": raw.get("schema_version") or "evalith.receipt.v1",
        "suiteId": raw.get("suite_id") or "quick_smoke",
        "receiptKind": raw.get("receipt_kind") or "measurement",
        "createdAt": raw.get("created_at_utc") or utc_now(),
        "engine": fp.get("engine") or "xengine",
        "version": xe_ver,
        "model": fp.get("model") or served_model,
        "hardware": fp.get("hardware") or f"{machine['name']} ({machine['backend']})",
        "tpSize": fp.get("tp_size") or world_size,
        "gatesPassed": gates.get("passed"),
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
        "certificationEligible": raw.get("certification_eligible"),
        "certificationBlockReasons": raw.get("certification_block_reasons") or [],
        "primaryMetrics": {
            "scenarioId": primary.get("scenario_id") if primary else None,
            "ttftMeanMs": primary.get("ttft_mean_ms") if primary else None,
            "tpotMeanMs": primary.get("tpot_mean_ms") if primary else None,
            "outputTps": primary.get("output_tps") if primary else None,
            "itlP99Ms": primary.get("itl_p99_ms") if primary else None,
            "c32OutputTps": c32.get("output_tps") if c32 else None,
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
        "lockedVersions": locked,
        "sandboxEndpoint": endpoint_origin,
        "sandboxId": sandbox_id,
        "taskId": task_id,
        "phaseTag": phase_tag,
        "incumbentReceiptId": incumbent_receipt_id,
        "verdictStatus": verdict_status,
        "weightedTpsGainPct": weighted_tps_gain_pct,
        "markdownReport": markdown_report,
        "extraProbes": extra_probes or {},
        "sourceFile": f"task:{task_id}",
    }


def _execute_task(task_id: str, cancel_ev: threading.Event) -> None:
    created_sandbox_id = ""
    created_sandbox_row: dict[str, Any] | None = None
    keep_created_sandbox_alive = False
    machine: dict[str, Any] | None = None
    try:
        conn = get_conn()
        try:
            task_row = conn.execute("SELECT * FROM pipeline_tasks WHERE id = ?", (task_id,)).fetchone()
            if not task_row:
                return
            task = dict(task_row)
            machine = dict(conn.execute("SELECT * FROM machines WHERE id = ?", (task["machine_id"],)).fetchone())
            weight = dict(conn.execute("SELECT * FROM model_weights WHERE id = ?", (task["weight_id"],)).fetchone())
            base_image = None
            if task.get("base_image_id"):
                bi = conn.execute("SELECT * FROM base_images WHERE id = ?", (task["base_image_id"],)).fetchone()
                base_image = dict(bi) if bi else None
            existing_sandbox = None
            if task.get("sandbox_id"):
                sb = conn.execute("SELECT * FROM sandboxes WHERE id = ?", (task["sandbox_id"],)).fetchone()
                existing_sandbox = dict(sb) if sb else None
            baseline_receipt = None
            if task.get("baseline_receipt_id"):
                br = conn.execute("SELECT * FROM receipts WHERE id = ?", (task["baseline_receipt_id"],)).fetchone()
                baseline_receipt = dict(br) if br else None
            comp_rows: dict[str, dict[str, Any]] = {}
            for key, col in (
                ("xengine", "xengine_version_id"),
                ("evolith", "evolith_version_id"),
                ("evalith", "evalith_version_id"),
            ):
                if task.get(col):
                    cr = conn.execute("SELECT * FROM component_versions WHERE id = ?", (task[col],)).fetchone()
                    if cr:
                        comp_rows[key] = dict(cr)
            now = utc_now()
            work_root = get_work_root(machine)
            run_dir = f"{work_root}/runs/{task_id}"
            conn.execute(
                "UPDATE pipeline_tasks SET status = 'running', started_at = ?, work_dir = ?, updated_at = ? WHERE id = ?",
                (now, run_dir, now, task_id),
            )
            conn.commit()
        finally:
            conn.close()

        mode = _canonical_mode(task["task_mode"], int(task.get("only_preflight") or 0))
        suite_id = (task.get("suite_id") or "quick_smoke").strip()
        launch_cfg = json.loads(task.get("launch_config_json") or "{}")
        req_slots = sorted(parse_gpu_slot_set(task.get("gpu_indices") or "0", total_gpus=infer_machine_gpu_count(machine) or 1))
        world_size = max(1, len(req_slots))
        max_ctx_cfg = int(launch_cfg.get("max_model_len") or 32768)

        if (
            mode == "baseline_capture"
            and world_size < 4
            and max_ctx_cfg <= 32768
            and suite_id in ("dsv41_sm120_tp8", "qwen4_plan1_plan2")
        ):
            old_suite = suite_id
            suite_id = "quick_smoke"
            conn_sw = get_conn()
            try:
                conn_sw.execute("UPDATE pipeline_tasks SET suite_id = ?, updated_at = ? WHERE id = ?", (suite_id, utc_now(), task_id))
                conn_sw.commit()
            finally:
                conn_sw.close()
            _append_log(
                task_id,
                f"NOTICE: 原选 8卡/128K 套件 {old_suite} 超出当前 {world_size} 卡 / {max_ctx_cfg} 上下文约束，首次立基线自动对齐为内置只读套件 quick_smoke。",
            )

        _append_log(task_id, f"任务启动：{task['name']}（阶段={mode}，Suite={suite_id}）", step="1/5 锁定三组件 Commit SHA")

        if machine.get("auth_status") == "forbidden":
            err = f"算力机器 {machine['name']} 授权状态为禁止使用，任务已阻断。"
            _append_log(task_id, f"ERROR: {err}")
            _finish_task(task_id, "failed", "授权拦截", err)
            return

        # ── Step 1: Lock component versions (offline artifact SHA256 or intranet Git SHA) ──
        locked: dict[str, Any] = {}
        for cname in ("xengine", "evolith", "evalith"):
            if _check_cancelled(task_id, cancel_ev):
                return
            cv = comp_rows.get(cname)
            if not cv:
                locked[cname] = {"name": "未选择", "sha": None}
                continue
            src_type = cv.get("source_type") or "git"
            if src_type in ("offline_archive", "local_path", "remote_path"):
                fp_sha = cv.get("resolved_sha") or (cv.get("sha256") or "")[:40] or "offline"
                locked[cname] = {
                    "id": cv["id"],
                    "name": cv["name"],
                    "source_type": src_type,
                    "artifact_path": cv.get("artifact_path") or "",
                    "ref": cv.get("detected_version") or src_type,
                    "sha": fp_sha,
                }
                _append_log(task_id, f"已锁定离线 {cname} ({cv['name']} · {src_type}) -> {fp_sha[:12]}")
            else:
                ok, sha, err = resolve_git_ref(cv["repo_url"], cv["git_ref"], timeout_s=15)
                if ok and sha:
                    locked[cname] = {"id": cv["id"], "name": cv["name"], "source_type": "git", "repo": cv["repo_url"], "ref": cv["git_ref"], "sha": sha}
                    _append_log(task_id, f"已锁定 {cname} ({cv['name']} @ {cv['git_ref']}) -> {sha[:12]}")
                    conn = get_conn()
                    try:
                        conn.execute(
                            "UPDATE component_versions SET resolved_sha = ?, resolved_at = ?, updated_at = ? WHERE id = ?",
                            (sha, utc_now(), utc_now(), cv["id"]),
                        )
                        conn.commit()
                    finally:
                        conn.close()
                else:
                    locked[cname] = {"id": cv["id"], "name": cv["name"], "source_type": "git", "repo": cv["repo_url"], "ref": cv["git_ref"], "sha": cv.get("resolved_sha"), "warn": err}
                    _append_log(task_id, f"WARN: 解析 {cname} 远端 SHA 失败（{err}），沿用已有记录：{cv.get('resolved_sha') or '无'}")

        conn = get_conn()
        try:
            conn.execute(
                "UPDATE pipeline_tasks SET locked_versions_json = ?, updated_at = ? WHERE id = ?",
                (json.dumps(locked, ensure_ascii=False), utc_now(), task_id),
            )
            conn.commit()
        finally:
            conn.close()

        if _check_cancelled(task_id, cancel_ev):
            return

        # ── Step 2: Sync isolated XEngine checkout & verify weight path ──
        _append_log(task_id, f"准备目标机隔离工作目录 {run_dir} 并校验模型权重…", step="2/5 隔离源码同步与权重校验")
        ok_w, out_w, err_w = _run_remote_or_local(
            machine,
            f"test -f {shlex.quote(weight['path'] + '/config.json')} && echo OK",
            timeout_s=10,
        )
        if not ok_w or "OK" not in out_w:
            err = f"目标机未找到模型配置文件：{weight['path']}/config.json（{err_w}）"
            _append_log(task_id, f"ERROR: {err}")
            _finish_task(task_id, "failed", "权重路径缺失", err)
            return
        _append_log(task_id, f"模型权重校验通过：{weight['path']}")

        xengine_dir = ""
        if comp_rows.get("xengine"):
            xe_info = locked["xengine"]
            ok_sync, xengine_dir, err_sync = sync_component_version(
                machine,
                comp_rows["xengine"],
                run_dir,
                locked_sha=xe_info.get("sha") or "",
                log_cb=lambda m: _append_log(task_id, m),
            )
            if not ok_sync:
                _append_log(task_id, f"ERROR: {err_sync}")
                _finish_task(task_id, "failed", "同步 XEngine 源码失败", err_sync)
                return

        if _check_cancelled(task_id, cancel_ev):
            return

        # ── Step 3: Offline Deployment Feasibility Preflight (with mounted latest worker) ──
        _append_log(task_id, "执行 XEngine 离线部署可行性预检（挂载锁定版 worker 执行 capabilities --json）…", step="3/5 XEngine 离线预检")
        image_uri = base_image["image_uri"] if base_image else ""
        preflight_ok = False
        day0_required = False
        runner_cls = ""
        preflight_errors: list[str] = []
        preflight_diag: dict[str, Any] = {}

        if image_uri:
            ok_img, out_img, _ = _run_remote_or_local(machine, f"docker images -q {shlex.quote(image_uri)}", timeout_s=10)
            if ok_img and out_img.strip():
                _append_log(task_id, f"基础镜像本地就绪：{image_uri} (id={out_img.strip()[:12]})")
                mount_worker = ""
                if xengine_dir:
                    mount_worker = (
                        f"-v {shlex.quote(xengine_dir + '/worker')}:/opt/xengine/worker:ro "
                        f"-e PYTHONPATH=/opt/xengine/worker "
                    )
                cap_cmd = (
                    f"docker run --rm --entrypoint python3 "
                    f"{mount_worker}"
                    f"-v {shlex.quote(weight['path'])}:/model:ro "
                    f"{shlex.quote(image_uri)} "
                    f"-m xengine_worker.capabilities --model-dir /model "
                    f"--backend {shlex.quote(machine['backend'])} --world-size {world_size} --pp-size 1 --json"
                )
                ok_cap, out_cap, err_cap = _run_remote_or_local(machine, cap_cmd, timeout_s=45)
                raw_json_str = out_cap.strip() if out_cap.strip().startswith("{") else ""
                if not raw_json_str and "{" in out_cap:
                    raw_json_str = out_cap[out_cap.find("{") :]
                if raw_json_str:
                    try:
                        diag = json.loads(raw_json_str)
                        preflight_diag = {
                            "backend": diag.get("backend") or machine["backend"],
                            "model_type": diag.get("model_type") or "",
                            "precision": diag.get("precision") or "bf16",
                            "world_size": diag.get("tp_size") or world_size,
                            "capabilities_error": "\n".join(diag.get("errors") or []),
                        }
                        preflight_ok = bool(diag.get("ok"))
                        runner_cls = str(diag.get("runner_class") or "")
                        preflight_diag["runner_class"] = runner_cls
                        preflight_errors = diag.get("errors") or []
                        warnings = diag.get("warnings") or []
                        _append_log(
                            task_id,
                            f"[capabilities] ok={preflight_ok}, backend={diag.get('backend')}, "
                            f"model_type={diag.get('model_type')}, runner={runner_cls or 'NONE'}, "
                            f"precision={diag.get('precision')}, tp={diag.get('tp_size')}",
                        )
                        for wmsg in warnings:
                            _append_log(task_id, f"[capabilities WARN] {wmsg}")
                        for emsg in preflight_errors:
                            _append_log(task_id, f"[capabilities ERROR] {emsg}")
                        if not preflight_ok and not runner_cls:
                            day0_required = True
                    except Exception:
                        _append_log(task_id, f"[capabilities] 原始输出：{(out_cap or err_cap)[:350]}")
                else:
                    _append_log(task_id, f"[capabilities] 容器执行返回：{(err_cap or out_cap)[:350]}")
            else:
                _append_log(task_id, f"WARN: 目标机本地尚未拉取镜像 {image_uri}")

        if not preflight_ok and not preflight_errors:
            meta = json.loads(weight["metadata_json"]) if weight.get("metadata_json") else {}
            mt = meta.get("modelType") or meta.get("textModelType")
            matched = [
                r for r in load_cached_local_catalog().get("supportMatrix", [])
                if r.get("backend") == machine["backend"] and mt in (r.get("modelTypes") or [])
            ]
            if matched:
                _append_log(task_id, f"[support-matrix 兜底] 命中已验证 Runner：{matched[0]['runner']}")
                preflight_ok = True
            else:
                day0_required = True
                _append_log(task_id, f"[support-matrix 兜底] model_type={mt or '未知'} 在 {machine['backend']} 尚无现成 Runner。")

        if mode == "deploy_preflight":
            if preflight_ok:
                _append_log(task_id, "离线部署预检完成：当前权重与锁定 XEngine 版本可直接部署。")
                _finish_task(task_id, "completed", "预检通过（可直接部署）")
            elif day0_required:
                msg = (
                    "Day-0 新模型场景：当前 XEngine 后端暂无该模型架构的 StepRunner，"
                    "已自动触发 AI 编写 Day-0 Runner。"
                )
                _append_log(task_id, f"RESULT: {msg}")
                d0_active = False
                try:
                    d0 = trigger_day0_run(
                        task_id=task_id,
                        trigger_source="auto_preflight",
                        diag=preflight_diag or None,
                        auto_apply=True,
                    )
                    if d0.get("status") == "needs_model":
                        _append_log(task_id, f"[Day-0 AI] 已创建记录 {d0['id']}（未配置可用 AI 模型，请绑定后在任务详情中手动触发）。")
                    else:
                        d0_active = True
                        _append_log(
                            task_id,
                            f"[Day-0 AI] 已自动启动第 {d0['attempt_no']} 次 AI 编写（run_id={d0['id']}，模型={d0.get('ai_model_label') or '默认'}）…",
                            step=f"3/5 Day-0 AI 自动编写与真机门控适配中 ({d0['id']})",
                            status="running",
                        )
                except Exception as exc_d0:
                    _append_log(task_id, f"[Day-0 AI WARN] 自动触发失败：{exc_d0}")
                if not d0_active:
                    _finish_task(task_id, "failed", "需 Day-0 Runner（待配置模型）", msg)
            else:
                msg = "部署参数不满足 Runner 约束：" + "；".join(preflight_errors)
                _append_log(task_id, f"RESULT: {msg}")
                _finish_task(task_id, "failed", "部署参数不合规", msg)
            return

        if _check_cancelled(task_id, cancel_ev):
            return

        # ── Step 3b: Optional Multi-Round Tool-Use Coding Agent Performance Optimization ──
        if preflight_ok and mode in ("iteration_smoke", "candidate_verify") and bool(launch_cfg.get("enable_coding_agent")):
            conn_opt = get_conn()
            try:
                passed_opt_run = conn_opt.execute(
                    "SELECT id FROM day0_runs WHERE task_id = ? AND validation_ok = 1 LIMIT 1",
                    (task_id,),
                ).fetchone()
            finally:
                conn_opt.close()
            if not passed_opt_run:
                opt_diag = dict(preflight_diag or {})
                opt_diag["is_opt_round"] = True
                if runner_cls:
                    opt_diag["runner_class"] = runner_cls
                opt_active = False
                try:
                    d0 = trigger_day0_run(
                        task_id=task_id,
                        trigger_source="auto_opt_round",
                        diag=opt_diag,
                        user_feedback=str(launch_cfg.get("agent_instruction") or ""),
                        auto_apply=True,
                    )
                    if d0.get("status") == "needs_model":
                        _append_log(task_id, f"[AI 编码调优] 已创建记录 {d0['id']}（未配置可用 AI 模型，请前往「AI 模型配置」绑定后重试）。")
                    else:
                        opt_active = True
                        _append_log(
                            task_id,
                            f"[AI 编码调优] 已启动第 {d0['attempt_no']} 次 OpenCode 性能优化 Agent（run_id={d0['id']}，模型={d0.get('ai_model_label') or '默认'}），"
                            f"通过 L0–L2 真机门控后将自动固化新 XEngine 版本并接续执行沙箱部署与 Evalith 对比评测…",
                            step=f"3/5 AI 性能优化编码与 L0–L2 真机门控中 ({d0['id']})",
                            status="running",
                        )
                except Exception as exc_opt:
                    _append_log(task_id, f"[AI 编码调优 ERROR] 启动失败：{exc_opt}")
                if not opt_active:
                    _finish_task(task_id, "failed", "AI 调优待配置模型", "启用了 AI 自动编码调优，但尚未配置已启用的 AI 模型")
                return

        # ── Step 4: Prepare Managed Sandbox or Connect Existing Endpoint ──
        _append_log(task_id, "准备推理沙箱端点…", step="4/5 拉起受管沙箱 / 连接端点")
        endpoint_origin = ""
        active_sandbox_id = ""
        served_model = sanitize_slug(weight["name"], "xengine-model")

        if existing_sandbox and existing_sandbox.get("status") == "running":
            endpoint_origin = normalize_openai_origin(existing_sandbox["endpoint_url"])
            active_sandbox_id = existing_sandbox["id"]
            served_model = existing_sandbox["served_model_name"] or served_model
            _append_log(task_id, f"复用已有受管沙箱 {existing_sandbox['name']} ({endpoint_origin}, model={served_model})")
        elif (task.get("sandbox_endpoint") or "").strip():
            endpoint_origin = normalize_openai_origin(task["sandbox_endpoint"])
            _append_log(task_id, f"使用指定外部沙箱端点：{endpoint_origin}")
        elif task.get("auto_create_sandbox", 1):
            if not preflight_ok:
                msg = (
                    "离线预检未通过（"
                    + ("需先编写 Day-0 Runner，已自动触发 AI 编写并在通过门控后自动接续立基线" if day0_required else "；".join(preflight_errors) or "环境未通过")
                    + "），暂缓拉起沙箱。"
                )
                _append_log(task_id, f"BLOCKED: {msg}")
                d0_active = False
                if day0_required:
                    try:
                        d0 = trigger_day0_run(
                            task_id=task_id,
                            trigger_source="auto_preflight",
                            diag=preflight_diag or None,
                            auto_apply=True,
                        )
                        if d0.get("status") == "needs_model":
                            _append_log(task_id, f"[Day-0 AI] 已创建记录 {d0['id']}（未配置可用 AI 模型，请绑定后在任务详情中手动触发）。")
                        else:
                            d0_active = True
                            _append_log(
                                task_id,
                                f"[Day-0 AI] 已自动启动第 {d0['attempt_no']} 次 AI 编写（run_id={d0['id']}，模型={d0.get('ai_model_label') or '默认'}），门控通过后将自动升级版本并继续部署立基线…",
                                step=f"3/5 Day-0 AI 自动编写与真机门控适配中 ({d0['id']})",
                                status="running",
                            )
                    except Exception as exc_d0:
                        _append_log(task_id, f"[Day-0 AI WARN] 自动触发失败：{exc_d0}")
                if not d0_active:
                    _finish_task(task_id, "failed", "预检阻断（待 Day-0 适配）" if day0_required else "预检阻断", msg)
                return
            if not base_image:
                msg = "自动拉起受管沙箱必须选择一个基础运行镜像。"
                _append_log(task_id, f"ERROR: {msg}")
                _finish_task(task_id, "failed", "缺少基础镜像", msg)
                return

            sb_id = f"sbx-{uuid.uuid4().hex[:8]}"
            sb_name = f"{weight['name'][:24]}-{task_id[-4:]}"
            ok_sb, sb_info, err_sb = start_managed_sandbox(
                sandbox_id=sb_id,
                machine=machine,
                weight=weight,
                base_image=base_image,
                xengine_checkout_dir=xengine_dir or None,
                gpu_indices=task.get("gpu_indices") or "0",
                served_model_name=launch_cfg.get("served_model_name") or served_model,
                launch_config=launch_cfg,
                ready_timeout_s=int(launch_cfg.get("ready_timeout_s") or 240),
                log_cb=lambda m: _append_log(task_id, m),
            )
            if not ok_sb:
                _append_log(task_id, f"ERROR: {err_sb}")
                _finish_task(task_id, "failed", "沙箱启动失败", err_sb)
                return

            now_sb = utc_now()
            auto_hours = int(launch_cfg.get("auto_stop_hours") or 4)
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
                        sb_id, sb_name, machine["id"], weight["id"], base_image["id"],
                        task.get("xengine_version_id"), (locked.get("xengine", {}).get("sha") or ""),
                        task.get("gpu_indices") or "0", sb_info["serve_port"], sb_info["served_model_name"],
                        sb_info["container_name"], sb_info["container_id"], sb_info["endpoint_url"],
                        run_dir, json.dumps(launch_cfg, ensure_ascii=False), now_sb,
                        auto_hours, compute_expiry_utc(auto_hours), now_sb, now_sb, now_sb,
                    ),
                )
                conn.execute(
                    "UPDATE pipeline_tasks SET sandbox_id = ?, sandbox_endpoint = ?, updated_at = ? WHERE id = ?",
                    (sb_id, sb_info["endpoint_url"], now_sb, task_id),
                )
                conn.commit()
                created_sandbox_row = dict(conn.execute("SELECT * FROM sandboxes WHERE id = ?", (sb_id,)).fetchone())
            finally:
                conn.close()
            created_sandbox_id = sb_id
            with _SANDBOX_MAP_LOCK:
                _TASK_CREATED_SANDBOXES[task_id] = sb_id
            active_sandbox_id = sb_id
            endpoint_origin = sb_info["endpoint_url"]
            served_model = sb_info["served_model_name"]
        else:
            msg = "未选择受管沙箱、未开启自动拉起沙箱、也未提供外部端点。"
            _append_log(task_id, f"ERROR: {msg}")
            _finish_task(task_id, "failed", "缺少沙箱端点", msg)
            return

        # Verify endpoint /v1/models and discover exact served_model_id
        ok_ep, out_ep, err_ep = _run_remote_or_local(
            machine,
            f"curl -sf --max-time 8 {shlex.quote(endpoint_origin + '/v1/models')}",
            timeout_s=15,
        )
        if not ok_ep:
            msg = f"目标机无法访问沙箱 {endpoint_origin}/v1/models：{err_ep}"
            _append_log(task_id, f"ERROR: {msg}")
            _finish_task(task_id, "failed", "沙箱不可达", msg)
            return
        try:
            m_resp = json.loads(out_ep)
            if isinstance(m_resp.get("data"), list) and m_resp["data"]:
                served_model = m_resp["data"][0].get("id") or served_model
        except Exception:
            pass
        _append_log(task_id, f"沙箱 /v1/models 校验通过：{endpoint_origin} · model={served_model}")

        if _check_cancelled(task_id, cancel_ev):
            return

        # ── Step 5: Sync locked Evalith & run `python -m evalith run` ──
        _append_log(task_id, f"准备 Evalith 裁判环境并执行真实验证（suite={suite_id}）…", step="5/5 Evalith 自动验证与报告入库")
        evalith_dir = ""
        if comp_rows.get("evalith"):
            ev_info = locked["evalith"]
            ok_esync, evalith_dir, err_esync = sync_component_version(
                machine,
                comp_rows["evalith"],
                run_dir,
                locked_sha=ev_info.get("sha") or "",
                log_cb=lambda m: _append_log(task_id, m),
            )
            if not ok_esync:
                _append_log(task_id, f"ERROR: {err_esync}")
                _finish_task(task_id, "failed", "同步 Evalith 失败", err_esync)
                return
        else:
            msg = "未选择 Evalith 版本，无法执行自动化验证。"
            _append_log(task_id, f"ERROR: {msg}")
            _finish_task(task_id, "failed", "缺少 Evalith 版本", msg)
            return

        ok_epy, evalith_py, err_epy = ensure_evalith_python(machine, log_cb=lambda m: _append_log(task_id, m))
        if not ok_epy:
            _append_log(task_id, f"ERROR: {err_epy}")
            _finish_task(task_id, "failed", "Evalith Python 环境未就绪", err_epy)
            return

        # Push incumbent raw ReceiptV1 JSON if comparing against baseline
        incumbent_remote_path = ""
        incumbent_receipt_id = ""
        if mode in ("candidate_verify", "iteration_smoke") and baseline_receipt:
            raw_inc = (baseline_receipt.get("raw_receipt_json") or "").strip()
            if raw_inc.startswith("{"):
                incumbent_remote_path = f"{run_dir}/incumbent.json"
                ok_inc, err_inc = _write_remote_file(machine, incumbent_remote_path, raw_inc)
                if ok_inc:
                    incumbent_receipt_id = baseline_receipt["id"]
                    _append_log(task_id, f"已下发基线报告 {incumbent_receipt_id} 至 {incumbent_remote_path} 作为 --incumbent 对比标尺")
                else:
                    _append_log(task_id, f"WARN: 下发基线 JSON 失败（{err_inc}），本次仅输出单次实测报告")
                    incumbent_remote_path = ""
            else:
                _append_log(task_id, f"WARN: 基线报告 {baseline_receipt['id']} 缺少 raw_receipt_json 原件，跳过 --incumbent 自动对比")

        receipt_remote_path = f"{run_dir}/receipt.json"
        md_remote_path = f"{run_dir}/report.md"
        xe_label = f"{locked.get('xengine', {}).get('name', 'xengine')}@{(locked.get('xengine', {}).get('sha') or 'dev')[:7]}"
        hw_label = f"{machine['name']}-{machine['backend']}"

        # If suite_id is a user-defined custom suite in SQLite, push its Evalith SuiteSpec JSON to the target machine
        suite_arg = suite_id
        conn_s = get_conn()
        try:
            custom_suite_row = conn_s.execute(
                "SELECT * FROM custom_evalith_suites WHERE id = ?",
                (suite_id,),
            ).fetchone()
        finally:
            conn_s.close()
        if custom_suite_row:
            cs = dict(custom_suite_row)
            spec_obj: dict[str, Any] = {
                "suite_id": cs["id"],
                "description": cs.get("description") or cs.get("name") or "",
                "cold_jit_ratio_threshold": float(cs.get("cold_jit_ratio_threshold") or 1.25),
                "gates": json.loads(cs.get("gates_json") or "[]"),
                "scenarios": json.loads(cs.get("scenarios_json") or "[]"),
            }
            at_raw = (cs.get("agent_trace_json") or "").strip()
            if at_raw.startswith("{"):
                spec_obj["agent_trace"] = json.loads(at_raw)
            suite_remote_path = f"{run_dir}/suite_{cs['id']}.json"
            ok_cs, err_cs = _write_remote_file(
                machine,
                suite_remote_path,
                json.dumps(spec_obj, ensure_ascii=False, indent=2),
            )
            if not ok_cs:
                _append_log(task_id, f"ERROR: 下发自定义评测套件 {cs['id']} 失败：{err_cs}")
                _finish_task(task_id, "failed", "下发自定义评测套件失败", err_cs)
                return
            suite_arg = suite_remote_path
            _append_log(task_id, f"已下发自定义评测套件 {cs['id']} 至 {suite_remote_path}")

        eval_cmd_parts = [
            f"PYTHONPATH={shlex.quote(evalith_dir + '/src')}",
            shlex.quote(evalith_py),
            "-m", "evalith", "run",
            "--endpoint", shlex.quote(endpoint_origin),
            "--model", shlex.quote(served_model),
            "--suite", shlex.quote(suite_arg),
            "--engine", "xengine",
            "--version", shlex.quote(xe_label),
            "--hardware", shlex.quote(hw_label),
            "--tp-size", str(world_size),
            "--save-receipt", shlex.quote(receipt_remote_path),
            "--markdown-out", shlex.quote(md_remote_path),
        ]
        if incumbent_remote_path:
            eval_cmd_parts += ["--incumbent", shlex.quote(incumbent_remote_path)]
        eval_cmd = " ".join(eval_cmd_parts) + " 2>&1"
        _append_log(task_id, f"开始执行 evalith run（suite={suite_id}，endpoint={endpoint_origin}）…")
        ok_ev, out_ev, err_ev = _run_remote_or_local(machine, eval_cmd, timeout_s=1800)

        for ln in (out_ev or "").splitlines()[-25:]:
            if ln.strip():
                _append_log(task_id, f"[evalith] {ln[:240]}")

        # Optional probes (logprob-probe / greedy-probe)
        extra_probes: dict[str, Any] = {}
        logprob_ref_saved = ""
        if task.get("enable_logprob_probe"):
            lp_out = f"{run_dir}/logprob.json"
            lp_parts = [
                f"PYTHONPATH={shlex.quote(evalith_dir + '/src')}",
                shlex.quote(evalith_py),
                "-m", "evalith", "logprob-probe",
                "--endpoint", shlex.quote(endpoint_origin),
                "--model", shlex.quote(served_model),
                "--engine", "xengine",
                "--version", shlex.quote(xe_label),
                "--save", shlex.quote(lp_out),
            ]
            if mode == "candidate_verify" and baseline_receipt and (baseline_receipt.get("logprob_ref_json") or "").strip().startswith("{"):
                ref_lp_path = f"{run_dir}/ref_logprob.json"
                if _write_remote_file(machine, ref_lp_path, baseline_receipt["logprob_ref_json"])[0]:
                    lp_parts += ["--reference", shlex.quote(ref_lp_path)]
            _append_log(task_id, "执行附加探针：evalith logprob-probe …")
            ok_lp, out_lp, _ = _run_remote_or_local(machine, " ".join(lp_parts) + " 2>&1", timeout_s=300)
            extra_probes["logprobProbe"] = {"ok": ok_lp, "output": (out_lp or "")[-800:]}
            ok_lpf, out_lpf, _ = _run_remote_or_local(machine, f"cat {shlex.quote(lp_out)} 2>/dev/null || true", timeout_s=10)
            if ok_lpf and out_lpf.strip().startswith("{"):
                logprob_ref_saved = out_lpf.strip()
                _append_log(task_id, "已采集并保存概率指纹 logprob.json。")

        if task.get("enable_greedy_probe"):
            gp_cmd = (
                f"PYTHONPATH={shlex.quote(evalith_dir + '/src')} {shlex.quote(evalith_py)} "
                f"-m evalith greedy-probe {shlex.quote(endpoint_origin)} {shlex.quote(served_model)} "
                f"{shlex.quote('Write a concise 3-step summary of binary search.')} --repeats 3 --max-tokens 64 2>&1"
            )
            _append_log(task_id, "执行附加探针：evalith greedy-probe (repeats=3)…")
            ok_gp, out_gp, _ = _run_remote_or_local(machine, gp_cmd, timeout_s=180)
            extra_probes["greedyProbe"] = {"ok": ok_gp, "output": (out_gp or "")[-800:]}

        # Fetch generated ReceiptV1 JSON & Markdown report
        ok_rcp, raw_rcp_text, _ = _run_remote_or_local(machine, f"cat {shlex.quote(receipt_remote_path)} 2>/dev/null || true", timeout_s=15)
        ok_md, md_text, _ = _run_remote_or_local(machine, f"cat {shlex.quote(md_remote_path)} 2>/dev/null || true", timeout_s=15)
        md_text = md_text if ok_md else ""

        if ok_rcp and raw_rcp_text.strip().startswith("{"):
            raw_obj = json.loads(raw_rcp_text)
            verdict_status, gain_pct = _parse_verdict_from_markdown(md_text or out_ev)
            phase_tag = "baseline" if mode == "baseline_capture" else ("smoke" if mode == "iteration_smoke" else "candidate")
            normalized = _normalize_evalith_receipt(
                raw_obj,
                fallback_id=f"run-{task_id}",
                locked=locked,
                machine=machine,
                served_model=served_model,
                world_size=world_size,
                endpoint_origin=endpoint_origin,
                task_id=task_id,
                sandbox_id=active_sandbox_id,
                phase_tag=phase_tag,
                incumbent_receipt_id=incumbent_receipt_id,
                verdict_status=verdict_status,
                weighted_tps_gain_pct=gain_pct,
                markdown_report=md_text,
                extra_probes=extra_probes,
            )
            rid = normalized["id"]
            gp = normalized["gatesPassed"]
            auto_baseline = 1 if (mode == "baseline_capture" and gp is True) else 0
            now_imp = utc_now()

            conn = get_conn()
            try:
                # Preserve existing signoff if same run_id ever re-imported; normally run_id is unique
                conn.execute(
                    """
                    INSERT INTO receipts
                    (id, schema_version, suite_id, receipt_kind, created_at_utc, engine, version,
                     model, hardware, tp_size, gates_passed, gate_case_count, gate_passed_count,
                     source_file, is_agent_baseline, signoff_status, payload_json, raw_receipt_json,
                     task_id, phase_tag, incumbent_receipt_id, verdict_status, weighted_tps_gain_pct,
                     markdown_report, sandbox_id, logprob_ref_json, campaign_id, round_id, imported_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(id) DO UPDATE SET
                      gates_passed=excluded.gates_passed,
                      gate_case_count=excluded.gate_case_count,
                      gate_passed_count=excluded.gate_passed_count,
                      payload_json=excluded.payload_json,
                      raw_receipt_json=excluded.raw_receipt_json,
                      verdict_status=excluded.verdict_status,
                      weighted_tps_gain_pct=excluded.weighted_tps_gain_pct,
                      markdown_report=excluded.markdown_report,
                      sandbox_id=excluded.sandbox_id,
                      logprob_ref_json=excluded.logprob_ref_json,
                      campaign_id=excluded.campaign_id,
                      round_id=excluded.round_id
                    """,
                    (
                        rid, normalized["schema"], normalized["suiteId"], normalized["receiptKind"],
                        normalized["createdAt"], normalized["engine"], normalized["version"],
                        normalized["model"], normalized["hardware"], normalized["tpSize"],
                        None if gp is None else (1 if gp else 0),
                        normalized["gateCaseCount"], normalized["gatePassedCount"],
                        normalized["sourceFile"], auto_baseline,
                        json.dumps(normalized, ensure_ascii=False), raw_rcp_text.strip(),
                        task_id, phase_tag, incumbent_receipt_id, verdict_status, gain_pct,
                        md_text, active_sandbox_id, logprob_ref_saved,
                        task.get("campaign_id") or "", task.get("round_id") or "", now_imp,
                    ),
                )
                conn.commit()
            finally:
                conn.close()

            _sync_campaign_after_task(
                task,
                receipt_id=rid,
                gates_passed=gp,
                verdict_status=verdict_status,
                failed=(gp is False),
            )

            _append_log(
                task_id,
                f"真实 ReceiptV1 已永久入库：{rid}（门控={'通过' if gp else '未通过'} {normalized['gatePassedCount']}/{normalized['gateCaseCount']}"
                + (f"，Verdict={verdict_status}" if verdict_status else "")
                + "）",
            )

            if _check_cancelled(task_id, cancel_ev):
                return

            # Decide whether to release newly created sandbox now or keep it alive for Human Review Desk
            keep_for_review = bool(task.get("keep_sandbox_for_review", 1))
            if mode == "baseline_capture":
                if gp and keep_for_review:
                    keep_created_sandbox_alive = True
                elif created_sandbox_id:
                    _stop_created_sandbox(machine, created_sandbox_row, task_id, "首次基线实测完毕，自动释放临时受管沙箱容器与卡槽。")
                step_lbl = "首次基线已确认入库" if gp else "首次基线门控未通过（已归档）"
                _finish_task(
                    task_id,
                    "completed" if gp else "failed",
                    step_lbl,
                    "" if gp else "首次基线阶段 Evalith 门控未通过，请查看报告详情。",
                    result_receipt_id=rid,
                    verdict_status=verdict_status or ("BASELINE_OK" if gp else "GATE_FAILED"),
                    markdown_report=md_text,
                )
            elif mode == "iteration_smoke":
                if gp and keep_for_review:
                    keep_created_sandbox_alive = True
                elif created_sandbox_id:
                    _stop_created_sandbox(machine, created_sandbox_row, task_id, "本轮迭代快检完毕，自动释放临时受管沙箱容器与卡槽。")
                step_lbl = "迭代快检通过" if gp else "迭代快检未通过（建议回滚或继续调优）"
                _finish_task(
                    task_id,
                    "completed" if gp else "failed",
                    step_lbl,
                    "" if gp else "本轮快检门控未通过，可在优化项目中记录无效与回滚原因或继续改码。",
                    result_receipt_id=rid,
                    verdict_status=verdict_status or ("SMOKE_OK" if gp else "GATE_FAILED"),
                    markdown_report=md_text,
                )
            else:
                if created_sandbox_id and keep_for_review:
                    keep_created_sandbox_alive = True
                    _append_log(task_id, f"受管沙箱 {created_sandbox_row['container_name']} 已保持在线，等待人工验收台实测签核（签核或退回后默认自动释放卡槽）。")
                _finish_task(
                    task_id,
                    "awaiting_review",
                    "待人工确认" if gp else "门控未通过 · 待人工复核/建单",
                    "" if gp else "Evalith 门控或对比判定未通过，请在人工验收台查看明细并退回建单。",
                    result_receipt_id=rid,
                    verdict_status=verdict_status or ("PASSED" if gp else "REJECTED"),
                    markdown_report=md_text,
                )
            return

        # No receipt generated -> clean up newly created sandbox so GPU isn't stranded
        if created_sandbox_id and machine:
            _stop_created_sandbox(machine, created_sandbox_row, task_id, "Evalith 执行异常未产出报告，自动清理沙箱释放 GPU。")
        err_msg = (err_ev or out_ev or "Evalith 未能产出 ReceiptV1 JSON")[-400:]
        _append_log(task_id, f"ERROR: {err_msg}")
        _finish_task(task_id, "failed", "Evalith 执行失败", err_msg)
    except Exception as exc:
        if created_sandbox_id and machine:
            _stop_created_sandbox(machine, created_sandbox_row, task_id, "任务异常终止，自动清理沙箱释放 GPU。")
        _append_log(task_id, f"FATAL: 执行器异常：{exc}")
        _finish_task(task_id, "failed", "执行器异常", str(exc))
    finally:
        try:
            if created_sandbox_id and created_sandbox_row and machine and not keep_created_sandbox_alive:
                _stop_created_sandbox(
                    machine,
                    created_sandbox_row,
                    task_id,
                    "任务失败、取消或提前退出，已自动回收临时受管沙箱并释放卡槽。",
                )
        finally:
            with _SANDBOX_MAP_LOCK:
                _TASK_CREATED_SANDBOXES.pop(task_id, None)
            _CANCEL_FLAGS.pop(task_id, None)


def _stop_created_sandbox(
    machine: dict[str, Any],
    sb_row: dict[str, Any] | None,
    task_id: str,
    reason: str,
) -> None:
    if not sb_row:
        return
    conn = get_conn()
    try:
        cur = conn.execute("SELECT status FROM sandboxes WHERE id = ?", (sb_row["id"],)).fetchone()
        if cur and cur["status"] == "stopped":
            return
    finally:
        conn.close()
    stop_managed_sandbox(machine, sb_row)
    now = utc_now()
    conn = get_conn()
    try:
        conn.execute(
            "UPDATE sandboxes SET status = 'stopped', health_ok = 0, stopped_at = ?, updated_at = ? WHERE id = ?",
            (now, now, sb_row["id"]),
        )
        conn.commit()
    finally:
        conn.close()
    _append_log(task_id, reason)
