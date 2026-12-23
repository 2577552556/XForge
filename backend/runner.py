"""Real asynchronous SSH/local pipeline executor for XForge Phase 2.

Executes real commands (git ls-remote SHA locking, target GPU & Docker check,
xengine_worker.capabilities offline preflight, and real Evalith gate verification),
streaming timestamped logs into SQLite with zero fabricated outputs.
"""
from __future__ import annotations

import json
import shlex
import threading
from datetime import datetime, timezone
from typing import Any

from .db import get_conn, load_static_real_data, utc_now
from .prober import _run_remote_or_local, probe_machine
from .versions import resolve_git_ref

_CANCEL_FLAGS: dict[str, threading.Event] = {}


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
) -> None:
    conn = get_conn()
    try:
        now = utc_now()
        conn.execute(
            """
            UPDATE pipeline_tasks
            SET status = ?, current_step = ?, error_message = ?,
                result_receipt_id = CASE WHEN ? != '' THEN ? ELSE result_receipt_id END,
                finished_at = ?, updated_at = ?
            WHERE id = ?
            """,
            (status, step, error_message, result_receipt_id, result_receipt_id, now, now, task_id),
        )
        conn.commit()
    finally:
        conn.close()


def cancel_pipeline_task(task_id: str) -> bool:
    ev = _CANCEL_FLAGS.get(task_id)
    if ev:
        ev.set()
    _append_log(task_id, "收到人工取消指令，正在终止后续步骤…", status="cancelled")
    _finish_task(task_id, "cancelled", "已取消", "任务被用户手动取消")
    return True


def start_pipeline_task(task_id: str) -> None:
    ev = threading.Event()
    _CANCEL_FLAGS[task_id] = ev
    t = threading.Thread(target=_execute_task, args=(task_id, ev), daemon=True)
    t.start()


def _check_cancelled(task_id: str, ev: threading.Event) -> bool:
    if ev.is_set():
        _finish_task(task_id, "cancelled", "已取消", "任务被用户手动取消")
        return True
    return False


def _execute_task(task_id: str, cancel_ev: threading.Event) -> None:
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
            comp_rows = {}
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
            conn.execute(
                "UPDATE pipeline_tasks SET status = 'running', started_at = ?, updated_at = ? WHERE id = ?",
                (now, now, task_id),
            )
            conn.commit()
        finally:
            conn.close()

        _append_log(task_id, f"任务启动：{task['name']}（模式={task['task_mode']}）", step="1/4 锁定三组件 Commit SHA")

        if machine.get("auth_status") == "forbidden":
            err = f"算力机器 {machine['name']} 授权状态为禁止使用，任务已阻断。"
            _append_log(task_id, f"ERROR: {err}")
            _finish_task(task_id, "failed", "授权拦截", err)
            return

        # Step 1: Lock exact Git SHAs for XEngine, Evolith, Evalith
        locked: dict[str, Any] = {}
        for cname in ("xengine", "evolith", "evalith"):
            if _check_cancelled(task_id, cancel_ev):
                return
            cv = comp_rows.get(cname)
            if not cv:
                locked[cname] = {"name": "未选择", "sha": None}
                continue
            ok, sha, err = resolve_git_ref(cv["repo_url"], cv["git_ref"], timeout_s=15)
            if ok and sha:
                locked[cname] = {"id": cv["id"], "name": cv["name"], "repo": cv["repo_url"], "ref": cv["git_ref"], "sha": sha}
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
                locked[cname] = {"id": cv["id"], "name": cv["name"], "repo": cv["repo_url"], "ref": cv["git_ref"], "sha": cv.get("resolved_sha"), "warn": err}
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

        # Step 2: Real target machine GPU / Docker / weight directory check
        _append_log(task_id, f"连接目标机 {machine['name']} 检查空闲卡槽、权重目录与基础镜像…", step="2/4 目标机环境与卡槽核验")
        ok_probe, probe_data, probe_err = probe_machine(machine)
        if not ok_probe or not probe_data:
            err = f"无法探测目标机 {machine['name']}：{probe_err}"
            _append_log(task_id, f"ERROR: {err}")
            _finish_task(task_id, "failed", "目标机不可达", err)
            return

        gpus = probe_data.get("gpus") or []
        req_idxs = [int(x.strip()) for x in (task.get("gpu_indices") or "").split(",") if x.strip().isdigit()]
        if gpus and req_idxs:
            for idx in req_idxs:
                g = next((x for x in gpus if x["index"] == idx), None)
                if not g:
                    err = f"所选卡号 GPU {idx} 不存在于目标机（共 {len(gpus)} 卡）"
                    _append_log(task_id, f"ERROR: {err}")
                    _finish_task(task_id, "failed", "卡号无效", err)
                    return
                _append_log(task_id, f"GPU {idx} ({g['name']}): 已用 {g['memUsedMiB']}/{g['memTotalMiB']} MiB, 温度 {g.get('tempC')}°C")
                if g["memUsedMiB"] > 4096 and task["task_mode"] != "evalith_verify":
                    _append_log(task_id, f"WARN: GPU {idx} 当前已占用 {g['memUsedMiB']} MiB，注意是否存在其他运行中容器")

        # Check weight path on target machine
        ok_w, out_w, err_w = _run_remote_or_local(
            machine,
            f"test -f {shlex.quote(weight['path'] + '/config.json')} && echo OK",
            timeout_s=10,
        )
        if not ok_w or "OK" not in out_w:
            err = f"目标机上未找到模型配置文件：{weight['path']}/config.json（{err_w}）"
            _append_log(task_id, f"ERROR: {err}")
            _finish_task(task_id, "failed", "权重路径缺失", err)
            return
        _append_log(task_id, f"模型权重目录校验通过：{weight['path']}")

        # Check base Docker image presence if configured
        image_uri = base_image["image_uri"] if base_image else ""
        if image_uri:
            ok_img, out_img, _ = _run_remote_or_local(
                machine,
                f"docker images -q {shlex.quote(image_uri)}",
                timeout_s=10,
            )
            if ok_img and out_img.strip():
                _append_log(task_id, f"基础镜像本地已就绪：{image_uri} (id={out_img.strip()[:12]})")
            else:
                _append_log(task_id, f"WARN: 目标机本地尚未拉取镜像 {image_uri}（需提前 docker pull）")

        if _check_cancelled(task_id, cancel_ev):
            return

        # Step 3: Real XEngine capabilities preflight
        _append_log(task_id, "执行 XEngine 离线能力预检（capabilities --json）…", step="3/4 XEngine 离线预检")
        world_size = max(1, len(req_idxs))
        preflight_ok = False
        if image_uri:
            docker_cmd = (
                f"docker run --rm --entrypoint python3 "
                f"-v {shlex.quote(weight['path'])}:/model:ro "
                f"{shlex.quote(image_uri)} "
                f"-m xengine_worker.capabilities --model-dir /model --backend {shlex.quote(machine['backend'])} "
                f"--world-size {world_size} --pp-size 1 --json"
            )
            ok_cap, out_cap, err_cap = _run_remote_or_local(machine, docker_cmd, timeout_s=35)
            if ok_cap and out_cap:
                _append_log(task_id, f"[xengine-preflight] 容器内预检通过：{out_cap[:360]}")
                preflight_ok = True
            else:
                _append_log(task_id, f"[xengine-preflight] 容器内预检未直接通过：{(err_cap or out_cap)[:300]}")

        if not preflight_ok:
            # Fallback to static support-matrix verification so user sees exact matrix verdict
            meta = json.loads(weight["metadata_json"]) if weight.get("metadata_json") else {}
            mt = meta.get("modelType") or meta.get("textModelType")
            static_matrix = load_static_real_data().get("supportMatrix", [])
            matched = [r for r in static_matrix if r.get("backend") == machine["backend"] and mt in (r.get("modelTypes") or [])]
            if matched:
                _append_log(task_id, f"[support-matrix] 匹配已验证 Runner：{matched[0]['runner']}（precisions={matched[0]['precisions']}）")
                preflight_ok = True
            else:
                _append_log(task_id, f"[support-matrix] model_type={mt or '未知'} 在 {machine['backend']} 暂无现成 Runner，属于 Day-0 新模型场景。")

        if task["task_mode"] == "preflight_only":
            if preflight_ok:
                _append_log(task_id, "仅预检模式执行完毕：全部预检通过。")
                _finish_task(task_id, "completed", "预检通过")
            else:
                msg = "预检未覆盖该模型架构（Day-0 场景）：需先编写 XEngine StepRunner 并以 HF Eager 对齐。"
                _append_log(task_id, f"RESULT: {msg}")
                _finish_task(task_id, "failed", "需 Day-0 Runner", msg)
            return

        if _check_cancelled(task_id, cancel_ev):
            return

        # Step 4: Real Evalith Verification against provided live sandbox endpoint
        _append_log(task_id, "进入 Evalith 真实门控验证阶段…", step="4/4 Evalith 真实验证与报告入库")
        endpoint = (task.get("sandbox_endpoint") or "").strip().rstrip("/")
        if not endpoint:
            msg = (
                "未填写已运行的沙箱 OpenAI 端点（例如 http://127.0.0.1:8236/v1）。"
                "当前阶段不自动覆盖目标机生产容器，请先在空闲卡启动推理服务或填入现有沙箱地址后重试。"
            )
            _append_log(task_id, f"BLOCKED: {msg}")
            _finish_task(task_id, "failed", "待提供沙箱端点", msg)
            return

        # Verify endpoint /models reachability on target machine
        ok_ep, out_ep, err_ep = _run_remote_or_local(
            machine,
            f"curl -sf --max-time 6 {shlex.quote(endpoint + '/models')}",
            timeout_s=12,
        )
        if not ok_ep:
            msg = f"目标机无法访问沙箱端点 {endpoint}/models：{err_ep}"
            _append_log(task_id, f"ERROR: {msg}")
            _finish_task(task_id, "failed", "沙箱端点不可达", msg)
            return

        served_model = weight["name"]
        try:
            models_resp = json.loads(out_ep)
            if isinstance(models_resp.get("data"), list) and models_resp["data"]:
                served_model = models_resp["data"][0].get("id") or served_model
        except Exception:
            pass
        _append_log(task_id, f"沙箱端点连通正常：{endpoint} · 服务模型={served_model}")

        # Run real evalith gate if installed on target machine (e.g. ~/mimo-9b-work/evalith or PATH)
        out_receipt_path = f"/tmp/xforge_receipt_{task_id}.json"
        evalith_cmd = (
            f"EVALITH_BIN=$(command -v evalith || true); "
            f"if [ -n \"$EVALITH_BIN\" ]; then "
            f"  \"$EVALITH_BIN\" gate --url {shlex.quote(endpoint)} --model {shlex.quote(served_model)} --out {shlex.quote(out_receipt_path)}; "
            f"elif [ -d \"$HOME/mimo-9b-work/evalith/src\" ]; then "
            f"  PYTHONPATH=\"$HOME/mimo-9b-work/evalith/src\" python3 -m evalith.cli gate --url {shlex.quote(endpoint)} --model {shlex.quote(served_model)} --out {shlex.quote(out_receipt_path)}; "
            f"else "
            f"  echo '__NO_EVALITH__'; exit 12; "
            f"fi"
        )
        ok_ev, out_ev, err_ev = _run_remote_or_local(machine, evalith_cmd, timeout_s=180)
        if "__NO_EVALITH__" in out_ev:
            msg = "目标机未安装 evalith CLI，请在目标机安装 evalith 后重试（pip install -e evalith）。"
            _append_log(task_id, f"ERROR: {msg}")
            _finish_task(task_id, "failed", "缺少 evalith CLI", msg)
            return

        if out_ev:
            for ln in out_ev.splitlines()[-12:]:
                _append_log(task_id, f"[evalith] {ln}")

        # Try reading generated receipt JSON from target machine
        ok_rcp, out_rcp, _ = _run_remote_or_local(machine, f"cat {shlex.quote(out_receipt_path)} 2>/dev/null || true", timeout_s=10)
        if ok_rcp and out_rcp.strip().startswith("{"):
            raw = json.loads(out_rcp)
            rid = str(raw.get("run_id") or f"run-{task_id}")
            gates = raw.get("gates") or {}
            gp = gates.get("passed")
            normalized = {
                "id": rid,
                "schema": raw.get("schema_version", "evalith.receipt.v1"),
                "suiteId": raw.get("suite_id") or "xforge_gate",
                "receiptKind": raw.get("receipt_kind") or "gate_run",
                "createdAt": raw.get("created_at_utc") or utc_now(),
                "engine": (raw.get("fingerprint") or {}).get("engine") or "xengine",
                "version": f"{locked.get('xengine', {}).get('name', 'xengine')}@{(locked.get('xengine', {}).get('sha') or 'unknown')[:7]}",
                "model": served_model,
                "hardware": f"{machine['name']} ({machine['backend']})",
                "tpSize": world_size,
                "gatesPassed": gp,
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
                "lockedVersions": locked,
                "sandboxEndpoint": endpoint,
                "primaryMetrics": {"scenarioId": None, "ttftMeanMs": None, "tpotMeanMs": None, "outputTps": None, "itlP99Ms": None},
                "scenarios": [],
                "sourceFile": f"task:{task_id}",
            }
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
                        rid, normalized["schema"], normalized["suiteId"], normalized["receiptKind"],
                        normalized["createdAt"], normalized["engine"], normalized["version"],
                        normalized["model"], normalized["hardware"], world_size,
                        None if gp is None else (1 if gp else 0),
                        normalized["gateCaseCount"], normalized["gatePassedCount"],
                        normalized["sourceFile"], json.dumps(normalized, ensure_ascii=False), utc_now(),
                    ),
                )
                conn.commit()
            finally:
                conn.close()
            _append_log(task_id, f"真实 Evalith 报告已入库：{rid}，已推送至「人工验收台」等待确认。")
            _finish_task(task_id, "awaiting_review", "待人工确认", result_receipt_id=rid)
            return

        if not ok_ev:
            err_msg = (err_ev or out_ev or "Evalith 执行失败")[:360]
            _append_log(task_id, f"ERROR: Evalith 执行退出非零：{err_msg}")
            _finish_task(task_id, "failed", "Evalith 验证失败", err_msg)
            return

        _append_log(task_id, "Evalith 门控命令执行完成（未生成 --out JSON，详见日志）。")
        _finish_task(task_id, "awaiting_review", "待人工确认")
    except Exception as exc:
        _append_log(task_id, f"FATAL: 执行器异常：{exc}")
        _finish_task(task_id, "failed", "执行器异常", str(exc))
    finally:
        _CANCEL_FLAGS.pop(task_id, None)
