"""Zero-dependency Python stdio MCP Server exposing XForge's remote target-machine tools to OpenCode.

Protocol: JSON-RPC 2.0 over stdin/stdout (MCP 2024-11-05 compatible).
Reads isolated task/machine/workspace context from `XFORGE_MCP_CONTEXT_FILE`,
reuses `TargetWorkspaceToolbox`, emits live `file_diff` / `gate_check` events to
`agent_events`, and persists toolbox state to `XFORGE_MCP_STATE_FILE` after each tool call.
"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import json
import os
import sys
import threading
from pathlib import Path
from typing import Any

from .agent_runtime import TargetWorkspaceToolbox

MCP_TOOLS: list[dict[str, Any]] = [
    {
        "name": "xforge_list_files",
        "description": "列出远端目标算力机上 XEngine 隔离工作区或只读模型权重目录中的文件。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "scope": {"type": "string", "enum": ["xengine", "model"], "description": "xengine=目标机XEngine源码目录; model=只读模型权重目录"},
                "rel_path": {"type": "string", "description": "相对路径，如 worker/xengine_worker/models 或空字符串"},
            },
            "required": ["scope"],
        },
    },
    {
        "name": "xforge_read_file",
        "description": "读取远端目标机 XEngine 源码或模型目录文件（如 config.json、参考 StepRunner、shm_bridge.py）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "scope": {"type": "string", "enum": ["xengine", "model"]},
                "rel_path": {"type": "string"},
                "start_line": {"type": "integer", "default": 1},
                "end_line": {"type": "integer"},
            },
            "required": ["scope", "rel_path"],
        },
    },
    {
        "name": "xforge_grep_search",
        "description": "在远端目标机 XEngine 工作区内正则检索符号、类或参考实现。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "pattern": {"type": "string"},
                "rel_path": {"type": "string", "default": "worker/xengine_worker"},
            },
            "required": ["pattern"],
        },
    },
    {
        "name": "xforge_write_file",
        "description": "在远端目标机 XEngine 工作区创建或写入文件（核心文件 capabilities.py 与 models/__init__.py 受保护，注册请用 xforge_register_capability）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "rel_path": {"type": "string"},
                "content": {"type": "string"},
            },
            "required": ["rel_path", "content"],
        },
    },
    {
        "name": "xforge_edit_file",
        "description": "对远端目标机 XEngine 工作区文件执行精准局部替换（old_str 必须唯一匹配），自动产出 diff。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "rel_path": {"type": "string"},
                "old_str": {"type": "string"},
                "new_str": {"type": "string"},
            },
            "required": ["rel_path", "old_str", "new_str"],
        },
    },
    {
        "name": "xforge_register_capability",
        "description": "幂等安全地将 BackendCapability(...) 注入 capabilities.py，并将 runner_class 注册进 models/__init__.py。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "capability_code": {"type": "string"},
                "runner_class": {"type": "string"},
                "module_stem": {"type": "string"},
            },
            "required": ["capability_code", "runner_class", "module_stem"],
        },
    },
    {
        "name": "xforge_run_container_python",
        "description": "在远端目标机基础运行镜像容器内真实执行 Python 诊断或验证脚本（挂载 worker 与只读 /model，可选挂载空闲 GPU）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "code": {"type": "string"},
                "use_gpu": {"type": "boolean", "default": False},
                "timeout_s": {"type": "integer", "default": 45},
            },
            "required": ["code"],
        },
    },
    {
        "name": "xforge_verify_ladder",
        "description": "执行阶梯式真机门控验证：L0=py_compile+capabilities --json；L1=L0+容器导入与接口签名；L2=L1+模型权重与初始化核验。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "level": {"type": "string", "enum": ["L0", "L1", "L2"], "default": "L2"},
            },
            "required": ["level"],
        },
    },
]


_WRITE_LOCK = threading.Lock()
_MCP_OUT = sys.stdout


def _send(msg: dict[str, Any]) -> None:
    line = json.dumps(msg, ensure_ascii=False) + "\n"
    with _WRITE_LOCK:
        _MCP_OUT.write(line)
        _MCP_OUT.flush()


def _isolate_stdio_protocol_fds():
    """Duplicate fd 0/1 onto private non-inheritable fds, redirect fd 0 -> /dev/null and fd 1 -> stderr.

    Prevents child processes (especially ssh) from reading OpenCode's JSON-RPC stdin stream
    and prevents accidental print() calls from corrupting JSON-RPC stdout.
    """
    global _MCP_OUT
    in_fd = os.dup(0)
    out_fd = os.dup(1)
    try:
        os.set_inheritable(in_fd, False)
        os.set_inheritable(out_fd, False)
    except Exception:
        pass
    devnull_fd = os.open(os.devnull, os.O_RDONLY)
    try:
        os.dup2(devnull_fd, 0)
    finally:
        os.close(devnull_fd)
    os.dup2(2, 1)
    mcp_in = os.fdopen(in_fd, "r", encoding="utf-8", buffering=1)
    _MCP_OUT = os.fdopen(out_fd, "w", encoding="utf-8", buffering=1)
    sys.stdout = sys.stderr
    return mcp_in


def main() -> None:
    mcp_in = _isolate_stdio_protocol_fds()
    ctx_file = os.environ.get("XFORGE_MCP_CONTEXT_FILE") or ""
    state_file = os.environ.get("XFORGE_MCP_STATE_FILE") or ""
    if not ctx_file or not Path(ctx_file).is_file():
        sys.stderr.write("XFORGE_MCP_CONTEXT_FILE missing\n")
        sys.exit(1)

    ctx = json.loads(Path(ctx_file).read_text(encoding="utf-8"))
    restored = {}
    if state_file and Path(state_file).is_file():
        try:
            restored = json.loads(Path(state_file).read_text(encoding="utf-8"))
        except Exception:
            restored = {}

    toolbox = TargetWorkspaceToolbox(
        run_id=ctx["run_id"],
        task_id=ctx.get("task_id") or "",
        machine=ctx["machine"],
        xengine_dir=ctx["xengine_dir"],
        weight=ctx.get("weight"),
        base_image=ctx.get("base_image"),
        backend=ctx.get("backend") or "sm120",
        model_type=ctx.get("model_type") or "",
        world_size=int(ctx.get("world_size") or 1),
        gpu_indices=ctx.get("gpu_indices") or "0",
        restored_state=restored,
    )
    counter_lock = threading.Lock()
    mutate_lock = threading.Lock()
    state_lock = threading.Lock()
    call_counter = int(restored.get("mcp_call_counter") or 0)

    def _next_call_id() -> int:
        nonlocal call_counter
        with counter_lock:
            call_counter += 1
            return call_counter

    def _save_state() -> None:
        if not state_file:
            return
        with state_lock:
            st = toolbox.export_state()
            st["mcp_call_counter"] = call_counter
            target = Path(state_file)
            tmp = target.with_suffix(".tmp")
            tmp.write_text(json.dumps(st, ensure_ascii=False), encoding="utf-8")
            os.replace(tmp, target)

    def _handle_tool_call(req_id: Any, params: dict[str, Any]) -> None:
        name = params.get("name") or ""
        args = params.get("arguments") or {}
        seq_no = _next_call_id()
        try:
            if name == "xforge_list_files":
                ok, out = toolbox.list_files(args.get("scope", "xengine"), args.get("rel_path", ""))
            elif name == "xforge_read_file":
                ok, out = toolbox.read_file(
                    args.get("scope", "xengine"),
                    args.get("rel_path", ""),
                    args.get("start_line", 1),
                    args.get("end_line"),
                )
            elif name == "xforge_grep_search":
                ok, out = toolbox.grep_search(args.get("pattern", ""), args.get("rel_path", "worker/xengine_worker"))
            elif name == "xforge_run_container_python":
                ok, out = toolbox.run_container_python(
                    args.get("code", ""),
                    bool(args.get("use_gpu", False)),
                    int(args.get("timeout_s", 45)),
                )
            elif name == "xforge_write_file":
                with mutate_lock:
                    ok, out = toolbox.write_file(seq_no, args.get("rel_path", ""), args.get("content", ""))
            elif name == "xforge_edit_file":
                with mutate_lock:
                    ok, out = toolbox.edit_file(seq_no, args.get("rel_path", ""), args.get("old_str", ""), args.get("new_str", ""))
            elif name == "xforge_register_capability":
                with mutate_lock:
                    ok, out = toolbox.register_capability(
                        seq_no,
                        args.get("capability_code", ""),
                        args.get("runner_class", ""),
                        args.get("module_stem", ""),
                    )
            elif name == "xforge_verify_ladder":
                with mutate_lock:
                    ok, out = toolbox.verify_ladder(seq_no, args.get("level", "L2"))
            else:
                ok, out = False, f"未知工具：{name}"
        except Exception as exc:
            ok, out = False, f"工具执行异常：{exc}"
        _save_state()
        _send({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "content": [{"type": "text", "text": str(out)}],
                "isError": not ok,
            },
        })

    executor = ThreadPoolExecutor(max_workers=6, thread_name_prefix="xf-mcp")
    try:
        while True:
            raw_line = mcp_in.readline()
            if not raw_line:
                break
            line = raw_line.strip()
            if not line:
                continue
            try:
                req = json.loads(line)
            except Exception:
                continue

            req_id = req.get("id")
            method = req.get("method") or ""
            params = req.get("params") or {}

            if method == "initialize":
                _send({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "protocolVersion": params.get("protocolVersion") or "2024-11-05",
                        "capabilities": {"tools": {}},
                        "serverInfo": {"name": "xforge-remote-tools", "version": "1.1.0"},
                    },
                })
            elif method in ("notifications/initialized", "initialized"):
                continue
            elif method == "ping":
                _send({"jsonrpc": "2.0", "id": req_id, "result": {}})
            elif method == "tools/list":
                _send({"jsonrpc": "2.0", "id": req_id, "result": {"tools": MCP_TOOLS}})
            elif method == "tools/call":
                executor.submit(_handle_tool_call, req_id, params)
            elif req_id is not None:
                _send({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "error": {"code": -32601, "message": f"Method not found: {method}"},
                })
    finally:
        executor.shutdown(wait=True)


if __name__ == "__main__":
    main()
