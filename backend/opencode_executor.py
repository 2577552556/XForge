"""OpenCode CLI Executor Adapter for XForge.

Runs OpenCode (`opencode run --format json --thinking --auto --pure`) on the control plane,
attached to XForge's zero-dependency `xforge_mcp_server` so target compute machines require
ZERO installation and work across all CPU/OS architectures (x86_64, ARM64 Ascend, air-gapped).

Features:
  - Streams OpenCode JSON events live into XForge `agent_events` SSE timeline
  - Captures OpenCode `sessionID` for native pause & resume (`opencode run -s <sessionID>`)
  - Maps XForge `reasoning_effort`, `max_context_tokens`, `max_output_tokens`, and custom
    OpenAI-compatible / DeepSeek / local vLLM providers into isolated per-run `opencode.json`
  - Supports instant Pause/Cancel via subprocess SIGTERM with full checkpoint preservation
"""
from __future__ import annotations

import json
import os
import shlex
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Any

from .agent_events import (
    emit_event,
    pop_steer_messages,
    register_run_control,
    unregister_run_control,
)
from .agent_runtime import DEFAULT_RUNTIME_CONFIG, merge_runtime_config
from .db import REPO_ROOT, get_conn, utc_now
from .prober import _run_remote_or_local


_OPENCODE_DETECT_CACHE: dict[str, Any] = {"ts": 0.0, "val": None}


def detect_opencode_binary(force: bool = False) -> dict[str, Any]:
    now_m = time.monotonic()
    cached = _OPENCODE_DETECT_CACHE.get("val")
    if not force and cached is not None and (now_m - float(_OPENCODE_DETECT_CACHE.get("ts") or 0.0)) < 120.0:
        return dict(cached)
    candidates = [
        shutil.which("opencode"),
        "/usr/local/lib/nodejs/node-v22.21.0-linux-x64/bin/opencode",
        "/usr/local/bin/opencode",
        str(Path.home() / ".opencode" / "bin" / "opencode"),
    ]
    res = {"available": False, "path": "", "version": ""}
    for c in candidates:
        if c and Path(c).is_file():
            try:
                p = subprocess.run([c, "--version"], capture_output=True, text=True, timeout=5)
                ver = (p.stdout or p.stderr or "").strip().splitlines()[0] if (p.stdout or p.stderr) else ""
                res = {"available": True, "path": c, "version": ver}
                break
            except Exception:
                res = {"available": True, "path": c, "version": ""}
                break
    _OPENCODE_DETECT_CACHE["ts"] = now_m
    _OPENCODE_DETECT_CACHE["val"] = res
    return dict(res)


def _truncate(text: str, limit: int = 3000) -> str:
    if len(text) <= limit:
        return text
    return text[: int(limit * 0.65)] + f"\n... [truncated {len(text) - limit} chars] ...\n" + text[-int(limit * 0.35) :]


def _has_pending_steer(steer_queue: Any) -> bool:
    if steer_queue is None:
        return False
    if hasattr(steer_queue, "empty"):
        return not steer_queue.empty()
    return bool(steer_queue)


def run_opencode_day0_agent(
    *,
    run_id: str,
    task: dict[str, Any],
    machine: dict[str, Any],
    weight: dict[str, Any] | None,
    base_image: dict[str, Any] | None,
    provider: dict[str, Any],
    model: dict[str, Any],
    backend: str,
    model_type: str,
    precision: str,
    world_size: int,
    system_prompt: str,
    user_prompt: str,
    runtime_config: dict[str, Any] | None = None,
    resume_state: dict[str, Any] | None = None,
    log_cb=None,
) -> dict[str, Any]:
    oc_info = detect_opencode_binary()
    cfg = merge_runtime_config(runtime_config)
    cfg["executor"] = "opencode"
    task_id = task.get("id") or ""
    work_dir = (task.get("work_dir") or "").strip()
    xengine_dir = f"{work_dir}/XEngine" if work_dir else ""
    model_label = f"{model.get('display_name') or model['model_id']} ({provider.get('name') or ''})"

    def _log(msg: str) -> None:
        if log_cb:
            log_cb(msg)

    if not oc_info.get("available"):
        err = "控制机未安装 OpenCode CLI，请安装 opencode-ai 或切换至内置 Python Runtime"
        emit_event(run_id, task_id, 0, "error", err, {})
        return {"ok": False, "status": "failed", "error": err, "files": [], "trace": [], "runtime_config": cfg}

    if not xengine_dir:
        err = "目标机工作目录为空，无法启动 OpenCode Agent"
        emit_event(run_id, task_id, 0, "error", err, {})
        return {"ok": False, "status": "failed", "error": err, "files": [], "trace": [], "runtime_config": cfg}

    ok_dir, _, _ = _run_remote_or_local(machine, f"test -d {shlex.quote(xengine_dir)} && echo OK", timeout_s=10)
    if not ok_dir:
        err = f"目标机工作目录不存在：{xengine_dir}"
        emit_event(run_id, task_id, 0, "error", err, {})
        return {"ok": False, "status": "failed", "error": err, "files": [], "trace": [], "runtime_config": cfg}

    max_ctx = int(cfg.get("max_context_tokens") or 200000)
    max_out = int(cfg.get("max_output_tokens") or 16384)
    effort = str(cfg.get("reasoning_effort") or "medium")
    max_steps = int(cfg.get("max_steps") or 0)

    prev_tb = (resume_state or {}).get("toolbox_state") or {}
    prev_session_id = str(prev_tb.get("opencode_session_id") or "")
    is_resume = bool(resume_state and prev_session_id)
    start_step = int((resume_state or {}).get("current_step") or 0)
    trace: list[dict[str, Any]] = list((resume_state or {}).get("trace") or [])

    # Prepare isolated per-run temp directory for opencode.json + MCP context/state
    run_tmp = Path(tempfile.mkdtemp(prefix=f"xforge-oc-{run_id}-"))
    ctx_file = run_tmp / "mcp_context.json"
    state_file = run_tmp / "mcp_state.json"
    cfg_file = run_tmp / "opencode.json"

    ctx_file.write_text(
        json.dumps(
            {
                "run_id": run_id,
                "task_id": task_id,
                "machine": machine,
                "xengine_dir": xengine_dir,
                "weight": weight,
                "base_image": base_image,
                "backend": backend,
                "model_type": model_type,
                "world_size": world_size,
                "gpu_indices": task.get("gpu_indices") or "0",
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    if prev_tb:
        state_file.write_text(json.dumps(prev_tb, ensure_ascii=False), encoding="utf-8")

    # Configure OpenCode provider + XForge remote MCP server
    mid = model["model_id"]
    oc_cfg = {
        "$schema": "https://opencode.ai/config.json",
        "provider": {
            "xforge": {
                "npm": "@ai-sdk/openai-compatible",
                "name": provider.get("name") or "XForge",
                "options": {
                    "baseURL": (provider.get("base_url") or "").rstrip("/"),
                    "apiKey": provider.get("api_key") or "dummy",
                },
                "models": {
                    mid: {
                        "name": model.get("display_name") or mid,
                        "limit": {"context": max_ctx, "output": max_out},
                    }
                },
            }
        },
        "mcp": {
            "xforge": {
                "type": "local",
                "timeout": 180000,
                "command": [sys.executable, "-m", "backend.xforge_mcp_server"],
                "environment": {
                    "PYTHONPATH": str(REPO_ROOT),
                    "XFORGE_MCP_CONTEXT_FILE": str(ctx_file),
                    "XFORGE_MCP_STATE_FILE": str(state_file),
                },
            }
        },
    }
    cfg_file.write_text(json.dumps(oc_cfg, ensure_ascii=False, indent=2), encoding="utf-8")

    if is_resume:
        inst = str((resume_state or {}).get("instruction") or "").strip()
        prompt_text = inst or "请从上次暂停处继续完成当前 XEngine 源码编写/性能调优，并确保调用 xforge_verify_ladder(level='L2') 全部通过。"
    else:
        prompt_text = (
            f"{system_prompt}\n\n"
            "【重要环境说明 — 你正在通过 XForge 控制面远程操作目标 GPU/NPU 算力机】\n"
            "目标机上的 XEngine 工作区与模型权重不在你本地目录中，请**务必使用 MCP 工具 `xforge_*`** 操作远端目标机：\n"
            "- `xforge_list_files` / `xforge_read_file` / `xforge_grep_search`：查看远端源码与 `/model/config.json`、权重列表\n"
            "- `xforge_write_file` / `xforge_edit_file`：在远端工作区编写或局部修改代码\n"
            "- `xforge_register_capability`：安全注册 `capabilities.py` 与 `models/__init__.py`\n"
            "- `xforge_run_container_python`：在远端基础镜像容器内真实执行 Python 诊断（可选挂载 GPU）\n"
            "- `xforge_verify_ladder(level='L2')`：执行 L0(语法+capabilities) → L1(容器导入+接口) → L2(权重与初始化) 阶梯真机门控\n"
            "完成编写与注册后，必须调用 `xforge_verify_ladder(level='L2')` 确认全部通过再给出最终总结。\n\n"
            f"---\n{user_prompt}"
        )

    base_cmd = [
        oc_info["path"],
        "run",
        "--format", "json",
        "--thinking",
        "--auto",
        "--pure",
        "-m", f"xforge/{mid}",
    ]
    if effort in ("low", "medium", "high", "max"):
        base_cmd.extend(["--variant", effort])

    env = os.environ.copy()
    env["OPENCODE_CONFIG"] = str(cfg_file)
    if provider.get("proxy_url"):
        env["HTTPS_PROXY"] = provider["proxy_url"]
        env["HTTP_PROXY"] = provider["proxy_url"]

    ctrl = register_run_control(run_id)
    step_no = start_step
    steps_in_session = 0
    tokens_est = int((resume_state or {}).get("total_tokens_est") or 0)
    session_id = prev_session_id
    cur_session_id = prev_session_id if is_resume else ""
    cur_prompt = prompt_text
    last_text = ""
    final_status = "completed"
    final_err = ""
    pause_reason = ""

    limit_lbl = "无限制（可随时手动暂停）" if max_steps == 0 else f"本轮上限 {max_steps} 步"
    emit_event(
        run_id,
        task_id,
        step_no,
        "status",
        (
            f"从第 {start_step} 步无缝续跑 OpenCode {oc_info.get('version', '')}（会话={prev_session_id[:16]}…，思考={effort}，上下文={max_ctx // 1000}K）"
            if is_resume
            else f"已启动 OpenCode {oc_info.get('version', '')} 执行引擎（模型={model_label}，思考={effort}，上下文={max_ctx // 1000}K，{limit_lbl}）"
        ),
        {"executor": "opencode", "version": oc_info.get("version", ""), "model": model_label, "runtime_config": cfg},
    )
    _log(f"{'续跑' if is_resume else '启动'} OpenCode {oc_info.get('version', '')}（模型={model_label}，思考={effort}，上下文={max_ctx // 1000}K）")

    proc: subprocess.Popen[str] | None = None
    stderr_lines: list[str] = []

    def _drain_stderr(pipe) -> None:
        try:
            for ln in pipe:
                if ln.strip():
                    stderr_lines.append(ln.strip())
                    if len(stderr_lines) > 80:
                        stderr_lines.pop(0)
        except Exception:
            pass

    try:
        while True:
            cmd = list(base_cmd)
            if cur_session_id:
                cmd.extend(["-s", cur_session_id])
            cmd.append(cur_prompt)

            stderr_lines.clear()
            steered_interrupt = False

            def _watch_control(p: subprocess.Popen[str]) -> None:
                nonlocal steered_interrupt
                while p.poll() is None:
                    if ctrl.pause_event.is_set() or ctrl.cancel_event.is_set():
                        try:
                            p.terminate()
                        except Exception:
                            pass
                        break
                    if session_id and _has_pending_steer(ctrl.steer_queue):
                        steered_interrupt = True
                        try:
                            p.terminate()
                        except Exception:
                            pass
                        break
                    time.sleep(0.2)

            proc = subprocess.Popen(
                cmd,
                cwd=str(run_tmp),
                env=env,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                bufsize=1,
            )
            t_err = threading.Thread(target=_drain_stderr, args=(proc.stderr,), daemon=True)
            t_err.start()
            t_ctl = threading.Thread(target=_watch_control, args=(proc,), daemon=True)
            t_ctl.start()

            assert proc.stdout is not None
            for raw_line in proc.stdout:
                line = raw_line.strip()
                if not line or not line.startswith("{"):
                    continue
                try:
                    ev = json.loads(line)
                except Exception:
                    continue

                if ev.get("sessionID"):
                    session_id = str(ev["sessionID"])
                    if (
                        not steered_interrupt
                        and not ctrl.pause_event.is_set()
                        and not ctrl.cancel_event.is_set()
                        and _has_pending_steer(ctrl.steer_queue)
                    ):
                        steered_interrupt = True
                        try:
                            proc.terminate()
                        except Exception:
                            pass
                        break

                ev_type = str(ev.get("type") or "")
                part = ev.get("part") or {}

                if ev_type == "step_start":
                    step_no += 1
                    steps_in_session += 1
                    if max_steps > 0 and steps_in_session > max_steps:
                        pause_reason = f"已完成本轮设定的 {max_steps} 步预算（累计第 {step_no - 1} 步），已自动暂停"
                        ctrl.pause_event.set()
                        try:
                            proc.terminate()
                        except Exception:
                            pass
                        break
                elif ev_type in ("reasoning", "thinking"):
                    txt = str(part.get("text") or ev.get("text") or "").strip()
                    if txt:
                        emit_event(
                            run_id, task_id, step_no, "thinking",
                            f"Step {step_no} OpenCode 思考推理（{len(txt)} 字）",
                            {"text": _truncate(txt, 3000)},
                        )
                elif ev_type == "text":
                    txt = str(part.get("text") or ev.get("text") or "").strip()
                    if txt:
                        last_text = txt
                        emit_event(
                            run_id, task_id, step_no, "assistant_text",
                            f"Step {step_no} OpenCode 工程师说明",
                            {"text": _truncate(txt, 2500)},
                        )
                elif ev_type == "tool_use":
                    tname = str(part.get("tool") or part.get("name") or "tool")
                    state = part.get("state") or {}
                    tstatus = str(state.get("status") or "")
                    tinput = state.get("input") or {}
                    toutput = str(state.get("output") or state.get("error") or "")
                    if tstatus in ("pending", "running") or not toutput:
                        emit_event(
                            run_id, task_id, step_no, "tool_call",
                            f"OpenCode 调用工具 {tname}",
                            {"tool": tname, "args": tinput},
                        )
                        _log(f"[Step {step_no}] OpenCode 调用 {tname}")
                    if toutput:
                        ok_t = tstatus != "error"
                        emit_event(
                            run_id, task_id, step_no, "tool_result",
                            f"{tname} {'成功' if ok_t else '失败'}",
                            {"tool": tname, "ok": ok_t, "output": _truncate(toutput, 3000)},
                        )
                elif ev_type == "step_finish":
                    toks = part.get("tokens") or {}
                    if toks.get("total"):
                        tokens_est = int(toks["total"])
                    trace.append({
                        "agent": f"opencode_s{step_no}",
                        "title": f"Step {step_no} · OpenCode",
                        "model": model_label,
                        "status": "completed",
                        "elapsed_s": 0.0,
                        "summary": f"tokens={tokens_est:,} · reason={part.get('reason') or 'step'}",
                    })
                    # Persist lightweight checkpoint each step
                    conn_cp = get_conn()
                    try:
                        conn_cp.execute(
                            "UPDATE day0_runs SET current_step = ?, total_tokens_est = ?, updated_at = ? WHERE id = ?",
                            (step_no, tokens_est, utc_now(), run_id),
                        )
                        conn_cp.commit()
                    finally:
                        conn_cp.close()

            try:
                rc = proc.wait(timeout=15)
            except subprocess.TimeoutExpired:
                try:
                    proc.kill()
                except Exception:
                    pass
                rc = proc.wait(timeout=5)

            if ctrl.cancel_event.is_set():
                final_status = "cancelled"
                final_err = "用户手动中止了 OpenCode 执行"
                break
            if ctrl.pause_event.is_set():
                final_status = "paused"
                if not pause_reason:
                    pause_reason = f"已在第 {step_no} 步手动暂停 OpenCode（会话 {session_id[:16]}…），输入新指令即可无缝续跑"
                break

            if session_id and (steered_interrupt or _has_pending_steer(ctrl.steer_queue)):
                steer_msgs = pop_steer_messages(ctrl)
                if steer_msgs:
                    joined_steer = "\n".join(f"- {m}" if len(steer_msgs) > 1 else m for m in steer_msgs)
                    emit_event(
                        run_id,
                        task_id,
                        step_no,
                        "status",
                        "已热注入人工实时纠偏指令，无缝接续 OpenCode 会话",
                        {"session_id": session_id, "steer_messages": steer_msgs, "hot_steered": True},
                    )
                    _log(f"[Step {step_no}] 已热注入人工实时纠偏指令，无缝接续 OpenCode 会话 ({session_id[:16]}…)")
                    cur_session_id = session_id
                    cur_prompt = (
                        "【人工实时纠偏指令 — 请立即在下一步采纳并继续完成验证】\n"
                        f"{joined_steer}"
                    )
                    continue

            if rc != 0:
                err_tail = "\n".join(stderr_lines[-8:]) or f"OpenCode 退出码 {rc}"
                final_status = "paused" if session_id else "failed"
                final_err = err_tail[:400]
                if final_status == "paused":
                    pause_reason = f"OpenCode 执行异常中断（{final_err[:120]}），已保留会话检查点，可输入指令续跑"
            else:
                final_status = "completed"
                final_err = ""
            break
    except Exception as exc:
        final_status = "failed"
        final_err = f"启动 OpenCode 失败：{exc}"
        emit_event(run_id, task_id, step_no, "error", final_err, {})
    finally:
        unregister_run_control(run_id)
        if proc and proc.poll() is None:
            try:
                proc.kill()
            except Exception:
                pass

    # Load final toolbox state written by xforge_mcp_server
    tb_state: dict[str, Any] = dict(prev_tb)
    if state_file.is_file():
        try:
            tb_state.update(json.loads(state_file.read_text(encoding="utf-8")))
        except Exception:
            pass
    if session_id:
        tb_state["opencode_session_id"] = session_id

    touched = tb_state.get("touched_files") or {}
    generated_files = [{"path": k, "content": v} for k, v in touched.items()]
    val_ok = tb_state.get("last_validation_ok")
    val_summary = (
        pause_reason
        if final_status == "paused"
        else (tb_state.get("last_validation_summary") or last_text[:260] or final_err or "OpenCode 执行完成")
    )
    if final_status == "completed" and val_ok is False:
        final_status = "needs_retry"

    if final_status == "paused":
        emit_event(
            run_id, task_id, step_no, "paused",
            f"OpenCode 已暂停（第 {step_no} 步 · {tokens_est:,}/{max_ctx:,} tokens）：{pause_reason}",
            {"status": "paused", "session_id": session_id, "current_step": step_no, "tokens_est": tokens_est},
        )
    else:
        emit_event(
            run_id, task_id, step_no, "done",
            f"OpenCode 执行结束：{final_status} · {val_summary[:180]}",
            {"status": final_status, "session_id": session_id, "validation_ok": val_ok, "files_count": len(generated_files)},
        )

    # Marker message so `can_resume` is true whenever an OpenCode session_id exists
    resume_msgs = [{"role": "system", "content": f"opencode_session:{session_id}"}] if session_id else []
    return {
        "ok": final_status == "completed",
        "status": final_status,
        "error": final_err,
        "files": generated_files,
        "apply_dir": xengine_dir,
        "applied": bool(generated_files),
        "validation_ok": val_ok,
        "validation_summary": val_summary,
        "validation_log": tb_state.get("last_validation_log") or "",
        "trace": trace,
        "raw_response": last_text,
        "messages": resume_msgs,
        "toolbox_state": tb_state,
        "current_step": step_no,
        "total_tokens_est": tokens_est,
        "runtime_config": cfg,
    }


run_opencode_agent_loop = run_opencode_day0_agent
