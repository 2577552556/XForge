"""True Tool-Use ReAct Agent Runtime for XForge.

Upgraded capabilities:
  - Unlimited iterations by default (`max_steps = 0`); if user sets N > 0, safely pauses at N steps
  - Instant Pause / Cancel mid-stream with atomic message-boundary checkpointing (`messages_json`,
    `toolbox_state_json`, `current_step`, `total_tokens_est`)
  - Seamless Resume from interruption with new user instruction and optional hot-updated
    runtime config (model, reasoning_effort, max_context_tokens, max_steps) on the same SSE timeline
  - Configurable Reasoning Effort (`auto | low | medium | high | max`) with protocol passthrough,
    automatic 400 fallback stripping, and coordinated system prompt guidance
  - Configurable Max Context Window (default 200,000 tokens = 200K+) with live token budget
    tracking and automatic staged compaction at 85% watermark
  - Sandboxed target-machine tools & L0 -> L1 -> L2 verification ladder
"""
from __future__ import annotations

import base64
import difflib
import json
import shlex
import time
from pathlib import Path
from typing import Any

import httpx

from .agent_events import (
    _RunControl,
    emit_event,
    pop_steer_messages,
    register_run_control,
    unregister_run_control,
)
from .db import get_conn, utc_now
from .prober import _run_remote_or_local

PROTECTED_CORE_FILES = {
    "worker/xengine_worker/models/__init__.py",
    "worker/xengine_worker/capabilities.py",
}

DEFAULT_RUNTIME_CONFIG: dict[str, Any] = {
    "executor": "opencode",         # opencode（推荐·成熟Agent） | builtin（零依赖纯Python兜底）
    "max_steps": 0,                 # 0 = 无限制（推荐默认），用户可随时手动暂停并输入新指令续跑
    "reasoning_effort": "medium",   # auto | low | medium | high | max
    "max_context_tokens": 200000,   # 默认 200K Agent 级上下文预算
    "max_output_tokens": 16384,     # 单步最大输出 token
    "temperature": 0.2,
    "context_compact_ratio": 0.85,
}


def merge_runtime_config(*layers: dict[str, Any] | str | None) -> dict[str, Any]:
    cfg = dict(DEFAULT_RUNTIME_CONFIG)
    for layer in layers:
        if not layer:
            continue
        obj = layer
        if isinstance(layer, str):
            try:
                obj = json.loads(layer)
            except Exception:
                continue
        if not isinstance(obj, dict):
            continue
        for k, v in obj.items():
            if v is None or v == "":
                continue
            if k == "max_steps":
                try:
                    cfg[k] = max(0, int(v))
                except Exception:
                    pass
            elif k in ("max_context_tokens", "max_output_tokens"):
                try:
                    val = int(v)
                    if val > 0:
                        cfg[k] = val
                except Exception:
                    pass
            elif k == "temperature":
                try:
                    cfg[k] = max(0.0, min(1.5, float(v)))
                except Exception:
                    pass
            elif k == "executor":
                ex = str(v).strip().lower()
                if ex in ("opencode", "builtin"):
                    cfg[k] = ex
            elif k == "reasoning_effort":
                eff = str(v).strip().lower()
                if eff in ("auto", "low", "medium", "high", "max"):
                    cfg[k] = eff
            elif k == "context_compact_ratio":
                try:
                    cfg[k] = max(0.5, min(0.95, float(v)))
                except Exception:
                    pass
    return cfg


def _reasoning_guidance(effort: str) -> str:
    if effort == "low":
        return "【思考强度：低】请保持极度精炼的思考，快速定位关键接口并立即修改验证，避免冗长推演。"
    if effort == "high":
        return "【思考强度：高】请深入审计模型 config.json、safetensors 张量命名、量化反量化、shape/dtype 与边界条件，充分验证后再结单。"
    if effort == "max":
        return "【思考强度：极限】请进行最全面严谨的系统级推演与逐层核验，不放过任何潜在运行时/精度/显存边界隐患。"
    return "【思考强度：标准】先查明真实接口与权重结构再编码，保持推理清晰高效。"


TOOL_SCHEMAS: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "list_files",
            "description": "列出目标机 XEngine 隔离工作区或模型权重目录中的文件。",
            "parameters": {
                "type": "object",
                "properties": {
                    "scope": {
                        "type": "string",
                        "enum": ["xengine", "model"],
                        "description": "xengine=目标机 XEngine 源码目录；model=只读模型权重目录",
                    },
                    "rel_path": {
                        "type": "string",
                        "description": "相对路径，如 'worker/xengine_worker/models' 或 ''（根目录）",
                    },
                },
                "required": ["scope"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "read_file",
            "description": "读取 XEngine 工作区源码或模型目录文件（如 config.json、参考 StepRunner、shm_bridge.py）。",
            "parameters": {
                "type": "object",
                "properties": {
                    "scope": {"type": "string", "enum": ["xengine", "model"]},
                    "rel_path": {"type": "string", "description": "相对路径"},
                    "start_line": {"type": "integer", "description": "起始行号（1-indexed，默认 1）"},
                    "end_line": {"type": "integer", "description": "结束行号（默认 start_line+150，最多一次 260 行）"},
                },
                "required": ["scope", "rel_path"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "grep_search",
            "description": "在 XEngine 隔离工作区内用正则表达式搜索符号、函数定义或参考实现。",
            "parameters": {
                "type": "object",
                "properties": {
                    "pattern": {"type": "string", "description": "搜索关键词或正则"},
                    "rel_path": {"type": "string", "description": "相对目录或文件，默认 'worker/xengine_worker'"},
                },
                "required": ["pattern"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "write_file",
            "description": "在 XEngine 工作区创建或完整写入源码文件（禁止直接覆写 capabilities.py 与 models/__init__.py，注册请调用 register_capability）。",
            "parameters": {
                "type": "object",
                "properties": {
                    "rel_path": {"type": "string", "description": "相对路径，如 worker/xengine_worker/models/xxx_sm120.py"},
                    "content": {"type": "string", "description": "完整文件内容"},
                },
                "required": ["rel_path", "content"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "edit_file",
            "description": "对 XEngine 工作区内的文件执行精准局部替换（old_str 必须唯一匹配），自动生成 diff。",
            "parameters": {
                "type": "object",
                "properties": {
                    "rel_path": {"type": "string", "description": "相对路径"},
                    "old_str": {"type": "string", "description": "原文件中精确匹配的一段代码"},
                    "new_str": {"type": "string", "description": "替换后的新代码"},
                },
                "required": ["rel_path", "old_str", "new_str"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "register_capability",
            "description": "安全、幂等地将新的 BackendCapability(...) 注入 capabilities.py，并将 runner_class 注册进 models/__init__.py 的延迟导入。",
            "parameters": {
                "type": "object",
                "properties": {
                    "capability_code": {
                        "type": "string",
                        "description": "完整的 BackendCapability(...) Python 表达式片段",
                    },
                    "runner_class": {"type": "string", "description": "Runner 类名，如 MuseGlimmerSm120StepRunner"},
                    "module_stem": {"type": "string", "description": "models 下的模块文件名（不含 .py），如 muse_glimmer_sm120"},
                },
                "required": ["capability_code", "runner_class", "module_stem"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "run_container_python",
            "description": "在目标机基础运行镜像容器内真实执行 Python 诊断或验证脚本（挂载当前工作区 worker 与只读 /model，可选挂载空闲 GPU）。",
            "parameters": {
                "type": "object",
                "properties": {
                    "code": {"type": "string", "description": "要执行的 Python 代码"},
                    "use_gpu": {"type": "boolean", "description": "是否挂载当前任务分配的 GPU（默认 false）"},
                    "timeout_s": {"type": "integer", "description": "超时秒数（默认 45，最大 120）"},
                },
                "required": ["code"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "verify_ladder",
            "description": "执行阶梯式真机验收门控：L0=py_compile+capabilities --json；L1=L0+容器内真实导入与StepRunner接口核验；L2=L1+模型权重与初始化签名核验。",
            "parameters": {
                "type": "object",
                "properties": {
                    "level": {
                        "type": "string",
                        "enum": ["L0", "L1", "L2"],
                        "description": "验收级别，完成任务前必须至少通过 L1（推荐 L2）",
                    },
                },
                "required": ["level"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "finish_task",
            "description": "在通过 verify_ladder(L1 或 L2) 后调用此工具正式结单，提交最终工程总结。",
            "parameters": {
                "type": "object",
                "properties": {
                    "summary": {"type": "string", "description": "精炼的工程完成总结（实现要点、已通过验证级别与后续建议）"},
                },
                "required": ["summary"],
            },
        },
    },
]


def _sanitize_rel_path(rel_path: str) -> str:
    p = (rel_path or "").strip().lstrip("/")
    norm = Path(p).as_posix() if p else ""
    if not norm or norm == "." or ".." in Path(norm).parts:
        raise ValueError(f"非法相对路径：{rel_path!r}")
    return norm


def _truncate(text: str, limit: int = 4000) -> str:
    if len(text) <= limit:
        return text
    head = int(limit * 0.65)
    tail = limit - head
    return text[:head] + f"\n... [truncated {len(text) - limit} chars] ...\n" + text[-tail:]


def estimate_text_tokens(text: str) -> int:
    if not text:
        return 0
    ascii_cnt = sum(1 for c in text if ord(c) < 128)
    non_ascii = len(text) - ascii_cnt
    return int(ascii_cnt / 3.8 + non_ascii / 1.5) + 4


def estimate_messages_tokens(messages: list[dict[str, Any]]) -> int:
    total = 1800  # TOOL_SCHEMAS baseline
    for m in messages:
        total += 12
        if m.get("content"):
            total += estimate_text_tokens(str(m["content"]))
        if m.get("reasoning_content"):
            total += estimate_text_tokens(str(m["reasoning_content"]))
        if m.get("tool_calls"):
            total += estimate_text_tokens(json.dumps(m["tool_calls"], ensure_ascii=False))
    return total


def compact_messages_if_needed(
    *,
    messages: list[dict[str, Any]],
    max_context_tokens: int,
    max_output_tokens: int,
    compact_ratio: float,
    run_id: str,
    task_id: str,
    step_no: int,
) -> tuple[int, bool]:
    """Ensure conversation stays within configured context budget (default 200K+) without breaking tool pairs."""
    input_budget = max(16384, int(max_context_tokens) - int(max_output_tokens))
    threshold = int(input_budget * compact_ratio)
    est = estimate_messages_tokens(messages)
    if est < threshold:
        return est, False

    before = est
    keep_tail = 6
    safe_end = max(2, len(messages) - keep_tail)
    # Align safe_end so we never split an assistant(tool_calls) -> tool* group
    while safe_end > 2 and messages[safe_end].get("role") == "tool":
        safe_end -= 1

    # Stage 1: Strip old reasoning_content outside tail
    for i in range(2, safe_end):
        if messages[i].get("reasoning_content"):
            messages[i].pop("reasoning_content", None)

    est = estimate_messages_tokens(messages)
    if est >= threshold:
        # Stage 2: Compact long old tool outputs
        for i in range(2, safe_end):
            if messages[i].get("role") == "tool":
                c = str(messages[i].get("content") or "")
                if len(c) > 900:
                    messages[i]["content"] = (
                        f"[上下文自动折叠：原工具输出 {len(c)} 字符]\n"
                        f"{c[:280]}\n...\n{c[-220:]}"
                    )
        est = estimate_messages_tokens(messages)

    if est >= threshold and safe_end > 4:
        # Stage 3: Drop middle turns while preserving system[0], initial_user[1], and tail
        dropped = safe_end - 2
        summary_msg = {
            "role": "user",
            "content": (
                f"[系统上下文压缩提示] 为保持对话在最高上下文预算（{max_context_tokens:,} tokens）内，"
                f"已自动折叠早期 {dropped} 条历史探索消息。请基于当前工作区真实文件与近期验证结果继续推进。"
            ),
        }
        messages[2:safe_end] = [summary_msg]
        est = estimate_messages_tokens(messages)

    emit_event(
        run_id,
        task_id,
        step_no,
        "status",
        f"触发上下文自动压缩：{before:,} → {est:,} tokens（预算上限 {max_context_tokens:,}）",
        {"before_tokens": before, "after_tokens": est, "max_context_tokens": max_context_tokens},
    )
    return est, True


def sanitize_messages_tail(messages: list[dict[str, Any]]) -> None:
    """Guarantee messages ends at a valid OpenAI/Anthropic boundary (no dangling tool_calls)."""
    if not messages:
        return
    last = messages[-1]
    if last.get("role") == "assistant" and last.get("tool_calls"):
        for tc in last["tool_calls"]:
            tc_id = tc.get("id") or "call_interrupted"
            messages.append(
                {
                    "role": "tool",
                    "tool_call_id": tc_id,
                    "content": "[上次运行在此处被手动暂停，该工具调用未执行]",
                }
            )


class TargetWorkspaceToolbox:
    """Sandboxed target-machine engineering tools bound to one isolated XEngine workspace."""

    def __init__(
        self,
        *,
        run_id: str,
        task_id: str,
        machine: dict[str, Any],
        xengine_dir: str,
        weight: dict[str, Any] | None,
        base_image: dict[str, Any] | None,
        backend: str,
        model_type: str,
        world_size: int,
        gpu_indices: str,
        restored_state: dict[str, Any] | None = None,
    ) -> None:
        self.run_id = run_id
        self.task_id = task_id
        self.machine = machine
        self.xengine_dir = xengine_dir.rstrip("/")
        self.weight = weight or {}
        self.model_dir = (self.weight.get("path") or "").rstrip("/")
        self.image_uri = (base_image or {}).get("image_uri") or ""
        self.backend = backend
        self.model_type = model_type
        self.world_size = int(world_size or 1)
        self.gpu_indices = (gpu_indices or "0").strip()

        st = restored_state or {}
        self.touched_files: dict[str, str] = dict(st.get("touched_files") or {})
        self.cap_entry: str = str(st.get("cap_entry") or "")
        self.gate_state: dict[str, dict[str, Any]] = dict(st.get("gate_state") or {})
        self.last_validation_log: str = str(st.get("last_validation_log") or "")
        self.last_validation_summary: str = str(st.get("last_validation_summary") or "")
        self.last_validation_ok: bool | None = st.get("last_validation_ok")
        self.finished_summary: str = ""

    def export_state(self) -> dict[str, Any]:
        return {
            "touched_files": self.touched_files,
            "cap_entry": self.cap_entry,
            "gate_state": self.gate_state,
            "last_validation_log": self.last_validation_log[-4000:],
            "last_validation_summary": self.last_validation_summary,
            "last_validation_ok": self.last_validation_ok,
        }

    def _exec(self, cmd: str, timeout_s: int = 45) -> tuple[bool, str, str]:
        return _run_remote_or_local(self.machine, cmd, timeout_s=timeout_s)

    def _read_remote_text(self, abs_path: str) -> tuple[bool, str]:
        py = (
            f"import pathlib; p=pathlib.Path({abs_path!r}); "
            "print(p.read_text(encoding='utf-8', errors='replace') if p.is_file() else '__MISSING__')"
        )
        ok, out, err = self._exec(f"python3 -c {shlex.quote(py)}", timeout_s=20)
        if not ok:
            return False, err or out
        if out.strip() == "__MISSING__":
            return False, "__MISSING__"
        return True, out

    def list_files(self, scope: str = "xengine", rel_path: str = "") -> tuple[bool, str]:
        base = self.xengine_dir if scope == "xengine" else self.model_dir
        if not base:
            return False, f"目录未配置（scope={scope}）"
        sub = ""
        if rel_path and rel_path.strip() not in (".", "/"):
            sub = _sanitize_rel_path(rel_path)
        target = f"{base}/{sub}" if sub else base
        py = (
            f"import pathlib; root=pathlib.Path({target!r}); "
            "assert root.exists(), f'Not found: {root}'; "
            "items=sorted(root.iterdir(), key=lambda x: (not x.is_dir(), x.name))[:160]; "
            "print('\\n'.join((f'{p.name}/' if p.is_dir() else f'{p.name} ({p.stat().st_size} B)') for p in items))"
        )
        ok, out, err = self._exec(f"python3 -c {shlex.quote(py)}", timeout_s=15)
        return (True, _truncate(out, 3500)) if ok else (False, _truncate(err or out, 1500))

    def read_file(self, scope: str, rel_path: str, start_line: int = 1, end_line: int | None = None) -> tuple[bool, str]:
        base = self.xengine_dir if scope == "xengine" else self.model_dir
        if not base:
            return False, f"目录未配置（scope={scope}）"
        rel = _sanitize_rel_path(rel_path)
        abs_path = f"{base}/{rel}"
        s = max(1, int(start_line or 1))
        e = min(s + 259, int(end_line or (s + 149)))
        if e < s:
            e = s + 149
        py = (
            "import pathlib; "
            f"p=pathlib.Path({abs_path!r}); "
            "assert p.is_file(), f'File not found: {p}'; "
            "lines=p.read_text(encoding='utf-8', errors='replace').splitlines(); "
            "tot=len(lines); "
            f"s={s}; e={e}; chunk=lines[s-1:e]; "
            f"print(f'=== {rel} (lines {{s}}-{{min(e, tot)}} of {{tot}}) ==='); "
            "print('\\n'.join(f'{i}: {ln}' for i, ln in enumerate(chunk, start=s)))"
        )
        ok, out, err = self._exec(f"python3 -c {shlex.quote(py)}", timeout_s=20)
        return (True, _truncate(out, 6000)) if ok else (False, _truncate(err or out, 1500))

    def grep_search(self, pattern: str, rel_path: str = "worker/xengine_worker") -> tuple[bool, str]:
        if not (pattern or "").strip():
            return False, "pattern 不能为空"
        rel = _sanitize_rel_path(rel_path) if (rel_path or "").strip() else "worker/xengine_worker"
        target = f"{self.xengine_dir}/{rel}"
        cmd = f"grep -rn -E {shlex.quote(pattern)} {shlex.quote(target)} 2>/dev/null | head -n 60"
        ok, out, err = self._exec(cmd, timeout_s=20)
        cleaned = out.replace(self.xengine_dir + "/", "")
        if not cleaned.strip():
            return True, "（无匹配结果）"
        return True, _truncate(cleaned, 4500)

    def write_file(self, step_no: int, rel_path: str, content: str) -> tuple[bool, str]:
        rel = _sanitize_rel_path(rel_path)
        if rel in PROTECTED_CORE_FILES:
            return False, f"禁止直接覆写核心文件 {rel}，请使用 register_capability 工具安全注入。"
        abs_path = f"{self.xengine_dir}/{rel}"
        had_old, old_text = self._read_remote_text(abs_path)
        if not had_old:
            old_text = ""

        b64 = base64.b64encode(content.encode("utf-8")).decode("ascii")
        py = (
            f"import base64, pathlib; p=pathlib.Path({abs_path!r}); "
            "p.parent.mkdir(parents=True, exist_ok=True); "
            f"p.write_bytes(base64.b64decode({b64!r})); print('WROTE', p, p.stat().st_size)"
        )
        ok, out, err = self._exec(f"python3 -c {shlex.quote(py)}", timeout_s=20)
        if not ok:
            return False, f"写入失败：{err or out}"

        self.touched_files[rel] = content
        diff_lines = list(
            difflib.unified_diff(
                old_text.splitlines(),
                content.splitlines(),
                fromfile=f"a/{rel}",
                tofile=f"b/{rel}",
                lineterm="",
                n=2,
            )
        )
        diff_txt = "\n".join(diff_lines[:220])
        if len(diff_lines) > 220:
            diff_txt += f"\n... (+{len(diff_lines) - 220} more diff lines)"
        emit_event(
            self.run_id,
            self.task_id,
            step_no,
            "file_diff",
            f"{'更新' if had_old else '新建'}文件 {rel}",
            {"path": rel, "action": "update" if had_old else "create", "bytes": len(content.encode("utf-8")), "diff": diff_txt},
        )
        return True, f"已写入 {rel}（{len(content.splitlines())} 行，{len(content.encode('utf-8'))} 字节）"

    def edit_file(self, step_no: int, rel_path: str, old_str: str, new_str: str) -> tuple[bool, str]:
        rel = _sanitize_rel_path(rel_path)
        if rel in PROTECTED_CORE_FILES:
            return False, f"禁止直接编辑核心文件 {rel}，请使用 register_capability 工具安全注入。"
        abs_path = f"{self.xengine_dir}/{rel}"
        ok_r, old_text = self._read_remote_text(abs_path)
        if not ok_r:
            return False, f"读取 {rel} 失败：{old_text}"
        cnt = old_text.count(old_str)
        if cnt == 0:
            return False, f"在 {rel} 中未找到精确匹配的 old_str（请先 read_file 核对上下文）。"
        if cnt > 1:
            return False, f"old_str 在 {rel} 中出现了 {cnt} 次，请补充更多上下文确保唯一匹配。"
        new_text = old_text.replace(old_str, new_str, 1)
        return self.write_file(step_no, rel, new_text)

    def register_capability(self, step_no: int, capability_code: str, runner_class: str, module_stem: str) -> tuple[bool, str]:
        cap_entry = (capability_code or "").strip()
        if "BackendCapability(" not in cap_entry:
            return False, "capability_code 必须包含完整的 BackendCapability(...) 表达式。"
        rcls = (runner_class or "").strip()
        mstem = (module_stem or "").strip().removesuffix(".py")
        if not rcls or not mstem:
            return False, "runner_class 与 module_stem 不能为空。"

        cap_path = f"{self.xengine_dir}/worker/xengine_worker/capabilities.py"
        b64_cap = base64.b64encode(cap_entry.encode("utf-8")).decode("ascii")
        patch_cap = (
            "import base64, pathlib, re; "
            f"p=pathlib.Path({cap_path!r}); "
            "orig=p.with_suffix('.py.orig'); "
            "src=orig.read_text(encoding='utf-8') if orig.is_file() else p.read_text(encoding='utf-8'); "
            "orig.is_file() or orig.write_text(src, encoding='utf-8'); "
            f"entry=base64.b64decode({b64_cap!r}).decode('utf-8').strip().rstrip(',') + ',\\n'; "
            "m=re.search(r'(CAPABILITY_MATRIX\\s*:\\s*tuple\\[BackendCapability,\\s*\\.\\.\\.\\]\\s*=\\s*\\()', src); "
            "assert m, 'CAPABILITY_MATRIX anchor not found'; "
            "idx=m.end(); "
            "indented='\\n'.join(('    '+ln if ln.strip() else '') for ln in entry.splitlines()) + '\\n'; "
            "p.write_text(src[:idx] + '\\n' + indented + src[idx:], encoding='utf-8'); "
            "print('PATCHED capabilities.py')"
        )
        ok_p, out_p, err_p = self._exec(f"python3 -c {shlex.quote(patch_cap)}", timeout_s=15)
        if not ok_p:
            return False, f"注入 capabilities.py 失败：{err_p or out_p}"

        init_path = f"{self.xengine_dir}/worker/xengine_worker/models/__init__.py"
        init_snippet = (
            f"    if name == {rcls!r}:\n"
            f"        from xengine_worker.models.{mstem} import {rcls}\n"
            f"        return {rcls}\n"
        )
        b64_init_snip = base64.b64encode(init_snippet.encode("utf-8")).decode("ascii")
        patch_init = (
            "import base64, pathlib, re; "
            f"p=pathlib.Path({init_path!r}); "
            "orig=p.with_suffix('.py.orig'); "
            "src=orig.read_text(encoding='utf-8') if orig.is_file() else p.read_text(encoding='utf-8'); "
            "orig.is_file() or orig.write_text(src, encoding='utf-8'); "
            "m=re.search(r'(def __getattr__\\(name:\\s*str\\)[^:]*:\\n)', src); "
            "assert m, '__getattr__ anchor not found'; "
            f"snippet=base64.b64decode({b64_init_snip!r}).decode('utf-8'); "
            "p.write_text(src[:m.end()] + snippet + src[m.end():], encoding='utf-8'); "
            "print('PATCHED models/__init__.py')"
        )
        ok_i, out_i, err_i = self._exec(f"python3 -c {shlex.quote(patch_init)}", timeout_s=15)
        if not ok_i:
            return False, f"注入 models/__init__.py 失败：{err_i or out_i}"

        self.cap_entry = cap_entry
        self.touched_files["worker/xengine_worker/capabilities.patch.py"] = cap_entry + "\n"
        emit_event(
            self.run_id,
            self.task_id,
            step_no,
            "file_diff",
            f"安全注册 {rcls} → capabilities.py & models/__init__.py",
            {
                "path": "worker/xengine_worker/capabilities.py",
                "action": "patch",
                "diff": "\n".join(f"+ {ln}" for ln in cap_entry.splitlines()),
            },
        )
        return True, f"已安全注入 capabilities.py 与 models/__init__.py（{rcls} -> xengine_worker.models.{mstem}）"

    def run_container_python(self, code: str, use_gpu: bool = False, timeout_s: int = 45) -> tuple[bool, str]:
        if not self.image_uri:
            return False, "当前任务未配置基础运行镜像，无法执行容器内 Python 验证。"
        t_s = max(10, min(int(timeout_s or 45), 120))
        gpu_flag = f'--gpus {shlex.quote(f"device={self.gpu_indices}")} ' if use_gpu else ""
        model_mount = f"-v {shlex.quote(self.model_dir)}:/model:ro " if self.model_dir else ""
        b64_code = base64.b64encode(code.encode("utf-8")).decode("ascii")
        runner_snippet = f"import base64; exec(compile(base64.b64decode({b64_code!r}).decode('utf-8'), '<agent_check>', 'exec'))"
        cmd = (
            f"docker run --rm --entrypoint python3 "
            f"{gpu_flag}"
            f"-v {shlex.quote(self.xengine_dir + '/worker')}:/opt/xengine/worker:ro "
            f"-e PYTHONPATH=/opt/xengine/worker "
            f"-e FLASHINFER_WORKSPACE_BASE=/tmp/flashinfer_cache "
            f"{model_mount}"
            f"{shlex.quote(self.image_uri)} -c {shlex.quote(runner_snippet)}"
        )
        ok, out, err = self._exec(cmd, timeout_s=t_s)
        combined = ""
        if out.strip():
            combined += f"[STDOUT]\n{out.strip()}\n"
        if err.strip():
            combined += f"[STDERR]\n{err.strip()}\n"
        return ok, _truncate(combined or ("（无输出）" if ok else "执行失败且无输出"), 4500)

    def verify_ladder(self, step_no: int, level: str = "L1") -> tuple[bool, str]:
        target_lvl = level if level in ("L0", "L1", "L2") else "L1"
        logs: list[str] = []

        py_files = [
            f"{self.xengine_dir}/{rel}"
            for rel in self.touched_files
            if rel.endswith(".py") and rel != "worker/xengine_worker/capabilities.patch.py"
        ]
        py_files.extend([
            f"{self.xengine_dir}/worker/xengine_worker/capabilities.py",
            f"{self.xengine_dir}/worker/xengine_worker/models/__init__.py",
        ])
        py_args = " ".join(shlex.quote(p) for p in dict.fromkeys(py_files))
        ok_syn, out_syn, err_syn = self._exec(f"python3 -m py_compile {py_args}", timeout_s=20)
        if not ok_syn:
            msg = f"L0 语法校验失败：{err_syn or out_syn}"
            logs.append(f"[L0 PY_COMPILE FAIL] {err_syn or out_syn}")
            self._record_gate(step_no, "L0", False, msg, "\n".join(logs))
            return False, msg
        logs.append("[L0 PY_COMPILE OK] Python 语法校验通过")

        if not self.image_uri or not self.model_dir:
            msg = "缺少基础镜像或模型路径，仅通过本地语法检查"
            self._record_gate(step_no, "L0", False, msg, "\n".join(logs))
            return False, msg

        cap_cmd = (
            f"docker run --rm --entrypoint python3 "
            f"-v {shlex.quote(self.xengine_dir + '/worker')}:/opt/xengine/worker:ro "
            f"-e PYTHONPATH=/opt/xengine/worker "
            f"-e FLASHINFER_WORKSPACE_BASE=/tmp/flashinfer_cache "
            f"-v {shlex.quote(self.model_dir)}:/model:ro "
            f"{shlex.quote(self.image_uri)} "
            f"-m xengine_worker.capabilities --model-dir /model "
            f"--backend {shlex.quote(self.backend)} --world-size {self.world_size} --pp-size 1 --json"
        )
        ok_cap, out_cap, err_cap = self._exec(cap_cmd, timeout_s=45)
        raw_json = out_cap.strip() if out_cap.strip().startswith("{") else (out_cap[out_cap.find("{"):] if "{" in out_cap else "")
        logs.append(f"[L0 CAPABILITIES] {(raw_json or err_cap or out_cap)[:800]}")
        diag: dict[str, Any] = {}
        try:
            diag = json.loads(raw_json) if raw_json else {}
        except Exception:
            diag = {}

        if not (diag.get("ok") and diag.get("runner_class")):
            errs = "；".join(diag.get("errors") or []) or (err_cap or out_cap or "capabilities 未返回 ok=True")
            msg = f"L0 capabilities 复检未通过：{errs[:300]}"
            self._record_gate(step_no, "L0", False, msg, "\n".join(logs))
            return False, msg

        rcls = str(diag["runner_class"])
        self._record_gate(step_no, "L0", True, f"L0 语法与 capabilities 通过（Runner={rcls}）", "\n".join(logs))
        if target_lvl == "L0":
            return True, f"L0 通过：Runner={rcls}\n" + "\n".join(logs)

        imp_code = (
            "import inspect, xengine_worker.models as m\n"
            "from xengine_worker.models import instantiate_step_runner\n"
            f"cls = getattr(m, {rcls!r})\n"
            "missing = [k for k in ('launch', 'finish', 'execute', 'close') if not hasattr(cls, k)]\n"
            "assert not missing, f'Missing StepRunner methods: {missing}'\n"
            "sig = inspect.signature(cls.__init__)\n"
            "params = set(sig.parameters.keys())\n"
            "has_kw = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values())\n"
            "req = {'model_dir', 'rank', 'bridge', 'num_kv_pages'}\n"
            "if not has_kw:\n"
            "    miss_p = req - params\n"
            "    assert not miss_p, f'__init__ missing params: {miss_p}; got {sorted(params)}'\n"
            "print('L1_IMPORT_AND_SIGNATURE_OK', cls.__name__, sorted(params))\n"
        )
        ok_imp, out_imp = self.run_container_python(imp_code, use_gpu=False, timeout_s=35)
        logs.append(f"[L1 IMPORT & INTERFACE]\n{out_imp}")
        if not ok_imp or "L1_IMPORT_AND_SIGNATURE_OK" not in out_imp:
            msg = f"L1 容器导入或接口签名校验失败（{rcls}）：{out_imp[-400:]}"
            self._record_gate(step_no, "L1", False, msg, "\n".join(logs))
            return False, msg

        self._record_gate(step_no, "L1", True, f"L1 容器导入、StepRunner 接口与 __init__ 签名全部通过（{rcls}）", "\n".join(logs))
        if target_lvl == "L1":
            return True, f"L0+L1 全部通过（Runner={rcls}）\n" + "\n".join(logs)

        l2_code = (
            "import json, pathlib\n"
            "m = pathlib.Path('/model')\n"
            "cfg = json.loads((m / 'config.json').read_text())\n"
            "st_files = sorted(p.name for p in m.glob('*.safetensors'))\n"
            "print('CONFIG_MODEL_TYPE:', cfg.get('model_type'), 'SAFETENSORS_COUNT:', len(st_files))\n"
            "if st_files:\n"
            "    from safetensors import safe_open\n"
            "    with safe_open(str(m / st_files[0]), framework='pt', device='cpu') as f:\n"
            "        ks = list(f.keys())[:12]\n"
            "        print('SAMPLE_KEYS:', ks)\n"
            "import xengine_worker.models as xm\n"
            f"cls = getattr(xm, {rcls!r})\n"
            "print('L2_MODEL_SANITY_OK', cls.__name__)\n"
        )
        ok_l2, out_l2 = self.run_container_python(l2_code, use_gpu=False, timeout_s=45)
        logs.append(f"[L2 WEIGHT & MODEL SANITY]\n{out_l2}")
        if not ok_l2 or "L2_MODEL_SANITY_OK" not in out_l2:
            msg = f"L2 权重与模块容器检查失败：{out_l2[-400:]}"
            self._record_gate(step_no, "L2", False, msg, "\n".join(logs))
            return False, msg

        self._record_gate(step_no, "L2", True, f"L0+L1+L2 阶梯验证全部通过（Runner={rcls}）", "\n".join(logs))
        return True, f"L0+L1+L2 全部通过（Runner={rcls}）\n" + "\n".join(logs)

    def _record_gate(self, step_no: int, level: str, ok: bool, summary: str, log_text: str) -> None:
        self.gate_state[level] = {"ok": ok, "summary": summary}
        self.last_validation_ok = ok
        self.last_validation_summary = summary
        self.last_validation_log = log_text
        emit_event(
            self.run_id,
            self.task_id,
            step_no,
            "gate_check",
            f"[{level}] {'通过' if ok else '未通过'} · {summary}",
            {"level": level, "ok": ok, "summary": summary, "log": _truncate(log_text, 2500)},
        )


def _checkpoint_run(
    run_id: str,
    messages: list[dict[str, Any]],
    toolbox: TargetWorkspaceToolbox,
    trace: list[dict[str, Any]],
    step_no: int,
    tokens_est: int,
    runtime_cfg: dict[str, Any],
) -> None:
    generated_files = [{"path": k, "content": v} for k, v in toolbox.touched_files.items()]
    conn = get_conn()
    try:
        conn.execute(
            """
            UPDATE day0_runs
            SET messages_json = ?, toolbox_state_json = ?, runtime_config_json = ?,
                current_step = ?, total_tokens_est = ?,
                generated_files_json = ?, apply_dir = ?, applied = ?,
                validation_ok = ?, validation_summary = ?, validation_log = ?,
                agent_trace_json = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                json.dumps(messages, ensure_ascii=False),
                json.dumps(toolbox.export_state(), ensure_ascii=False),
                json.dumps(runtime_cfg, ensure_ascii=False),
                int(step_no),
                int(tokens_est),
                json.dumps(generated_files, ensure_ascii=False),
                toolbox.xengine_dir,
                1 if generated_files else 0,
                None if toolbox.last_validation_ok is None else (1 if toolbox.last_validation_ok else 0),
                toolbox.last_validation_summary,
                toolbox.last_validation_log,
                json.dumps(trace, ensure_ascii=False),
                utc_now(),
                run_id,
            ),
        )
        conn.commit()
    finally:
        conn.close()


def _stream_openai_turn(
    *,
    provider: dict[str, Any],
    model: dict[str, Any],
    messages: list[dict[str, Any]],
    tools: list[dict[str, Any]],
    run_id: str,
    task_id: str,
    step_no: int,
    runtime_cfg: dict[str, Any],
    ctrl: _RunControl,
) -> tuple[bool, dict[str, Any], str]:
    """Stream one OpenAI-compatible turn with reasoning_effort passthrough, instant pause/cancel & 400 fallback."""
    base_url = (provider.get("base_url") or "").rstrip("/")
    api_key = provider.get("api_key") or ""
    proxy_url = (provider.get("proxy_url") or "").strip()
    timeout_s = max(float(provider.get("timeout_s") or 60), 240.0)
    model_id = model["model_id"]

    if not base_url:
        return False, {}, "AI Provider Base URL 为空"

    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    effort = str(runtime_cfg.get("reasoning_effort") or "medium").lower()
    max_out = int(runtime_cfg.get("max_output_tokens") or 16384)
    temp = float(runtime_cfg.get("temperature") if runtime_cfg.get("temperature") is not None else 0.2)

    def _build_payload(include_effort: bool, include_temp: bool) -> dict[str, Any]:
        p: dict[str, Any] = {
            "model": model_id,
            "messages": messages,
            "tools": tools,
            "tool_choice": "auto",
            "max_tokens": max_out,
            "stream": True,
        }
        if include_temp:
            p["temperature"] = temp
        if include_effort and effort in ("low", "medium", "high", "max"):
            p["reasoning_effort"] = "high" if effort == "max" else effort
        return p

    client_kwargs: dict[str, Any] = {"timeout": timeout_s}
    if proxy_url:
        client_kwargs["proxy"] = proxy_url

    def _do_stream(payload: dict[str, Any]) -> tuple[int, dict[str, Any], str]:
        content_parts: list[str] = []
        reasoning_parts: list[str] = []
        tc_acc: dict[int, dict[str, Any]] = {}
        finish_reason = ""
        usage_tokens = 0
        last_heartbeat = time.monotonic()

        with httpx.Client(**client_kwargs) as client:
            with client.stream("POST", f"{base_url}/chat/completions", headers=headers, json=payload) as resp:
                if resp.status_code >= 400:
                    err_body = resp.read().decode("utf-8", errors="replace")[:450]
                    return resp.status_code, {}, f"HTTP {resp.status_code}: {err_body}"
                for raw_line in resp.iter_lines():
                    if ctrl.pause_event.is_set() or ctrl.cancel_event.is_set():
                        return 200, {
                            "interrupted": True,
                            "interrupted_by": "cancel" if ctrl.cancel_event.is_set() else "pause",
                            "reasoning": "".join(reasoning_parts),
                            "content": "".join(content_parts),
                        }, ""
                    if not raw_line:
                        continue
                    line = raw_line.strip()
                    if not line.startswith("data:"):
                        continue
                    data_str = line[5:].strip()
                    if data_str == "[DONE]":
                        break
                    try:
                        chunk = json.loads(data_str)
                    except Exception:
                        continue
                    u = chunk.get("usage")
                    if isinstance(u, dict) and u.get("total_tokens"):
                        usage_tokens = int(u["total_tokens"])
                    choices = chunk.get("choices") or []
                    if not choices:
                        continue
                    ch0 = choices[0]
                    if ch0.get("finish_reason"):
                        finish_reason = str(ch0["finish_reason"])
                    delta = ch0.get("delta") or {}
                    rc = delta.get("reasoning_content")
                    if rc:
                        reasoning_parts.append(str(rc))
                    ct = delta.get("content")
                    if ct:
                        content_parts.append(str(ct))
                    for tc in delta.get("tool_calls") or []:
                        idx = int(tc.get("index", 0))
                        entry = tc_acc.setdefault(
                            idx,
                            {"id": "", "type": "function", "function": {"name": "", "arguments": ""}},
                        )
                        if tc.get("id"):
                            entry["id"] = str(tc["id"])
                        fn = tc.get("function") or {}
                        if fn.get("name"):
                            entry["function"]["name"] += str(fn["name"])
                        if fn.get("arguments"):
                            entry["function"]["arguments"] += str(fn["arguments"])

                    now_m = time.monotonic()
                    if now_m - last_heartbeat >= 4.0:
                        last_heartbeat = now_m
                        r_len = sum(len(x) for x in reasoning_parts)
                        c_len = sum(len(x) for x in content_parts)
                        t_cnt = len(tc_acc)
                        emit_event(
                            run_id,
                            task_id,
                            step_no,
                            "status",
                            f"Step {step_no} 模型实时生成中…（思考 {r_len} 字 / 正文 {c_len} 字 / 工具调用 {t_cnt}）",
                            {"reasoning_chars": r_len, "content_chars": c_len, "tool_calls_count": t_cnt},
                        )

        reasoning = "".join(reasoning_parts)
        content = "".join(content_parts)
        tool_calls = [tc_acc[i] for i in sorted(tc_acc.keys()) if tc_acc[i]["function"]["name"]]
        if not content.strip() and not tool_calls:
            return 200, {"reasoning": reasoning}, f"模型未输出正文或工具调用（finish_reason={finish_reason or 'unknown'}，思考长度={len(reasoning)}）"

        assistant_msg: dict[str, Any] = {"role": "assistant", "content": content or None}
        if reasoning:
            assistant_msg["reasoning_content"] = reasoning
        if tool_calls:
            assistant_msg["tool_calls"] = tool_calls
        return 200, {
            "message": assistant_msg,
            "reasoning": reasoning,
            "content": content,
            "tool_calls": tool_calls,
            "finish_reason": finish_reason,
            "usage_tokens": usage_tokens,
        }, ""

    try:
        code, data, err = _do_stream(_build_payload(include_effort=True, include_temp=True))
        if code == 400 and ("reasoning_effort" in err or "temperature" in err or "Unknown" in err or "invalid" in err.lower()):
            # Auto-fallback without optional effort/temp fields if gateway doesn't support them
            code, data, err = _do_stream(_build_payload(include_effort=False, include_temp=False))
        if err:
            return False, data, err
        return True, data, ""
    except Exception as exc:
        return False, {}, f"流式调用模型失败：{exc}"


def run_tool_use_day0_agent(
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
    """Execute or resume a Tool-Use ReAct Agent loop with unlimited steps, pause/resume & 200K+ context budget."""
    work_dir = (task.get("work_dir") or "").strip()
    xengine_dir = f"{work_dir}/XEngine" if work_dir else ""
    task_id = task.get("id") or ""
    model_label = f"{model.get('display_name') or model['model_id']} ({provider.get('name') or ''})"

    cfg = merge_runtime_config(runtime_config)
    max_steps = int(cfg.get("max_steps") or 0)  # 0 = 无限制
    max_ctx = int(cfg.get("max_context_tokens") or 200000)
    max_out = int(cfg.get("max_output_tokens") or 16384)
    effort = str(cfg.get("reasoning_effort") or "medium")
    compact_ratio = float(cfg.get("context_compact_ratio") or 0.85)

    def _log(msg: str) -> None:
        if log_cb:
            log_cb(msg)

    if not xengine_dir:
        err = "目标机工作目录为空，无法启动 Tool-Use Agent Runtime"
        emit_event(run_id, task_id, 0, "error", err, {})
        return {"ok": False, "status": "failed", "error": err, "files": [], "trace": [], "runtime_config": cfg}

    ok_dir, _, _ = _run_remote_or_local(machine, f"test -d {shlex.quote(xengine_dir)} && echo OK", timeout_s=10)
    if not ok_dir:
        err = f"目标机工作目录不存在：{xengine_dir}"
        emit_event(run_id, task_id, 0, "error", err, {})
        return {"ok": False, "status": "failed", "error": err, "files": [], "trace": [], "runtime_config": cfg}

    ctrl = register_run_control(run_id)
    toolbox = TargetWorkspaceToolbox(
        run_id=run_id,
        task_id=task_id,
        machine=machine,
        xengine_dir=xengine_dir,
        weight=weight,
        base_image=base_image,
        backend=backend,
        model_type=model_type,
        world_size=world_size,
        gpu_indices=task.get("gpu_indices") or "0",
        restored_state=(resume_state or {}).get("toolbox_state"),
    )

    tool_system_prompt = (
        f"{system_prompt}\n\n"
        "【Tool-Use Agent Runtime 工程规范（必须严格遵守）】\n"
        "你现在拥有真实的目标机工作区工具（list_files / read_file / grep_search / write_file / edit_file / register_capability / run_container_python / verify_ladder / finish_task）。\n"
        "请像资深系统工程师一样工作，严禁盲猜接口：\n"
        "1. 先用 list_files + read_file 检查 `/model/config.json` 与权重文件清单，并阅读 1 个同后端参考 StepRunner 和 `worker/xengine_worker/shm_bridge.py`，确认真实接口签名。\n"
        "2. 用 write_file 编写完整的 StepRunner 模块，并用 register_capability 安全注入 capabilities.py 与 models/__init__.py。\n"
        "3. 立即调用 `verify_ladder(level='L2')` 在目标机容器内做真实语法、capabilities、导入、接口签名与权重检查；若任何一级失败，根据真实报错用 `edit_file` 精准修复后再验。\n"
        "4. 只有当 `verify_ladder` 至少通过 L1（推荐 L2）后，才调用 `finish_task` 结单。\n"
        "5. 严禁输出 `===FILE:...===` 纯文本应付，必须通过工具真实落盘并验证。\n"
        f"{_reasoning_guidance(effort)}"
    )

    is_resume = bool(resume_state and (resume_state.get("messages") or []))
    if is_resume:
        messages: list[dict[str, Any]] = list(resume_state["messages"])
        messages[0] = {"role": "system", "content": tool_system_prompt}
        sanitize_messages_tail(messages)
        resume_inst = str(resume_state.get("instruction") or "").strip()
        if resume_inst:
            messages.append({"role": "user", "content": resume_inst})
        start_step = int(resume_state.get("current_step") or 0)
        trace: list[dict[str, Any]] = list(resume_state.get("trace") or [])
    else:
        messages = [
            {"role": "system", "content": tool_system_prompt},
            {"role": "user", "content": user_prompt},
        ]
        start_step = 0
        trace = []

    step_no = start_step
    steps_in_session = 0
    tokens_est = estimate_messages_tokens(messages)
    final_status = "needs_retry"
    final_err = ""
    pause_reason = ""

    limit_lbl = "无限制（可随时手动暂停）" if max_steps == 0 else f"本轮上限 {max_steps} 步"
    emit_event(
        run_id,
        task_id,
        step_no,
        "status",
        (
            f"从第 {start_step} 步无缝续跑 Tool-Use Agent（模型={model_label}，思考={effort}，上下文={max_ctx // 1000}K，{limit_lbl}）"
            if is_resume
            else f"已启动 Tool-Use Agent Runtime（模型={model_label}，思考={effort}，上下文={max_ctx // 1000}K，{limit_lbl}）"
        ),
        {"model": model_label, "xengine_dir": xengine_dir, "runtime_config": cfg, "resumed": is_resume, "tokens_est": tokens_est},
    )
    _log(f"{'续跑' if is_resume else '启动'} Tool-Use Agent（模型={model_label}，思考={effort}，上下文={max_ctx // 1000}K，{limit_lbl}）")

    try:
        while True:
            if ctrl.cancel_event.is_set():
                final_status = "cancelled"
                final_err = "用户手动中止了 Agent 执行"
                break
            if ctrl.pause_event.is_set():
                final_status = "paused"
                pause_reason = f"已在第 {step_no} 步手动暂停，完整对话上下文已保存，输入新指令即可原地续跑"
                break
            if max_steps > 0 and steps_in_session >= max_steps:
                final_status = "paused"
                pause_reason = f"已完成本轮设定的 {max_steps} 步预算（累计第 {step_no} 步），已自动暂停等待确认或输入新指令继续"
                break

            step_no += 1
            steps_in_session += 1

            for s_msg in pop_steer_messages(ctrl):
                messages.append({"role": "user", "content": f"【人工实时纠偏指令】{s_msg}"})
                _log(f"[Step {step_no}] 收到人工实时指令：{s_msg}")

            tokens_est, _ = compact_messages_if_needed(
                messages=messages,
                max_context_tokens=max_ctx,
                max_output_tokens=max_out,
                compact_ratio=compact_ratio,
                run_id=run_id,
                task_id=task_id,
                step_no=step_no,
            )

            t0 = time.perf_counter()
            step_rec = {
                "agent": f"step_{step_no}",
                "title": f"Step {step_no} · ReAct 工具循环",
                "model": model_label,
                "status": "running",
                "elapsed_s": 0.0,
                "summary": "模型正在分析上下文并决策下一步工具调用…",
            }
            trace.append(step_rec)

            ok_llm, res, err_llm = _stream_openai_turn(
                provider=provider,
                model=model,
                messages=messages,
                tools=TOOL_SCHEMAS,
                run_id=run_id,
                task_id=task_id,
                step_no=step_no,
                runtime_cfg=cfg,
                ctrl=ctrl,
            )
            elapsed_llm = round(time.perf_counter() - t0, 1)

            if res.get("interrupted"):
                step_no -= 1  # Keep step_no at last completed step
                trace.pop()
                if res.get("interrupted_by") == "cancel":
                    final_status = "cancelled"
                    final_err = "用户在模型生成期间手动中止了 Agent"
                else:
                    final_status = "paused"
                    pause_reason = f"已在第 {step_no} 步安全暂停（中断了进行中的生成），输入新指令即可原地续跑"
                break

            if not ok_llm:
                step_rec["status"] = "failed"
                step_rec["elapsed_s"] = elapsed_llm
                step_rec["summary"] = err_llm
                emit_event(run_id, task_id, step_no, "error", f"Step {step_no} 模型调用失败：{err_llm}", {"elapsed_s": elapsed_llm})
                _log(f"[Step {step_no}] 模型调用失败 ({elapsed_llm}s)：{err_llm}")
                final_err = err_llm
                final_status = "paused"
                pause_reason = f"Step {step_no} 调用模型失败（{err_llm[:120]}），已保留检查点，可切换模型或重试续跑"
                break

            reasoning = res.get("reasoning") or ""
            content = res.get("content") or ""
            tool_calls = res.get("tool_calls") or []
            messages.append(res["message"])
            tokens_est = int(res.get("usage_tokens") or 0) or estimate_messages_tokens(messages)

            if reasoning.strip():
                emit_event(
                    run_id,
                    task_id,
                    step_no,
                    "thinking",
                    f"Step {step_no} 思考推理（{len(reasoning)} 字 · {elapsed_llm}s）",
                    {"text": _truncate(reasoning, 3000), "elapsed_s": elapsed_llm, "tokens_est": tokens_est},
                )
            if content.strip():
                emit_event(
                    run_id,
                    task_id,
                    step_no,
                    "assistant_text",
                    f"Step {step_no} 工程师说明",
                    {"text": _truncate(content, 2500), "tokens_est": tokens_est},
                )

            if not tool_calls:
                l1_ok = bool((toolbox.gate_state.get("L1") or {}).get("ok"))
                if l1_ok:
                    step_rec["status"] = "completed"
                    step_rec["elapsed_s"] = elapsed_llm
                    step_rec["summary"] = content[:240] or "已完成并通过 L1 验证"
                    final_status = "completed"
                    _checkpoint_run(run_id, messages, toolbox, trace, step_no, tokens_est, cfg)
                    break
                step_rec["status"] = "warning"
                step_rec["elapsed_s"] = elapsed_llm
                step_rec["summary"] = "模型未调用工具且尚未通过 L1 验证，已自动督促继续调用工具验证"
                messages.append({
                    "role": "user",
                    "content": "你还没有调用工具完成落盘并通过 `verify_ladder(level='L2')`。请立即调用工具检查、写入或验证代码，完成后调用 `finish_task`。",
                })
                _checkpoint_run(run_id, messages, toolbox, trace, step_no, tokens_est, cfg)
                continue

            tool_summaries: list[str] = []
            did_finish = False
            paused_mid_tools = False
            for idx_tc, tc in enumerate(tool_calls):
                tc_id = tc.get("id") or f"call_{step_no}_{idx_tc}"
                fn_name = tc["function"]["name"]

                if ctrl.pause_event.is_set() or ctrl.cancel_event.is_set():
                    messages.append({
                        "role": "tool",
                        "tool_call_id": tc_id,
                        "content": "[用户手动暂停/中止，该工具调用已跳过]",
                    })
                    paused_mid_tools = True
                    continue

                raw_args = tc["function"].get("arguments") or "{}"
                try:
                    args = json.loads(raw_args) if isinstance(raw_args, str) else (raw_args or {})
                except Exception:
                    args = {}

                preview_args = {k: (_truncate(str(v), 180) if isinstance(v, str) else v) for k, v in args.items()}
                emit_event(
                    run_id,
                    task_id,
                    step_no,
                    "tool_call",
                    f"调用工具 {fn_name}",
                    {"tool": fn_name, "args": preview_args},
                )
                _log(f"[Step {step_no}] 调用工具 {fn_name}({json.dumps(preview_args, ensure_ascii=False)[:180]})")

                t_tool = time.perf_counter()
                try:
                    if fn_name == "list_files":
                        t_ok, t_out = toolbox.list_files(args.get("scope", "xengine"), args.get("rel_path", ""))
                    elif fn_name == "read_file":
                        t_ok, t_out = toolbox.read_file(
                            args.get("scope", "xengine"),
                            args.get("rel_path", ""),
                            args.get("start_line", 1),
                            args.get("end_line"),
                        )
                    elif fn_name == "grep_search":
                        t_ok, t_out = toolbox.grep_search(args.get("pattern", ""), args.get("rel_path", "worker/xengine_worker"))
                    elif fn_name == "write_file":
                        t_ok, t_out = toolbox.write_file(step_no, args.get("rel_path", ""), args.get("content", ""))
                    elif fn_name == "edit_file":
                        t_ok, t_out = toolbox.edit_file(
                            step_no, args.get("rel_path", ""), args.get("old_str", ""), args.get("new_str", "")
                        )
                    elif fn_name == "register_capability":
                        t_ok, t_out = toolbox.register_capability(
                            step_no,
                            args.get("capability_code", ""),
                            args.get("runner_class", ""),
                            args.get("module_stem", ""),
                        )
                    elif fn_name == "run_container_python":
                        t_ok, t_out = toolbox.run_container_python(
                            args.get("code", ""),
                            bool(args.get("use_gpu", False)),
                            int(args.get("timeout_s", 45)),
                        )
                    elif fn_name == "verify_ladder":
                        t_ok, t_out = toolbox.verify_ladder(step_no, args.get("level", "L1"))
                    elif fn_name == "finish_task":
                        l1_ok = bool((toolbox.gate_state.get("L1") or {}).get("ok"))
                        if not l1_ok:
                            t_ok = False
                            t_out = "拒绝结单：尚未通过 verify_ladder(level='L1') 或更高级别真机验证，请先调用 verify_ladder 并修复所有报错。"
                        else:
                            toolbox.finished_summary = str(args.get("summary") or "").strip()
                            t_ok = True
                            t_out = "已通过阶梯验证门控，正式结单。"
                            did_finish = True
                    else:
                        t_ok, t_out = False, f"未知工具：{fn_name}"
                except Exception as exc_t:
                    t_ok, t_out = False, f"工具执行异常：{exc_t}"

                dt_tool = round(time.perf_counter() - t_tool, 2)
                emit_event(
                    run_id,
                    task_id,
                    step_no,
                    "tool_result",
                    f"{fn_name} {'成功' if t_ok else '失败'}（{dt_tool}s）",
                    {"tool": fn_name, "ok": t_ok, "elapsed_s": dt_tool, "output": _truncate(t_out, 3000)},
                )
                tool_summaries.append(f"{fn_name}({'OK' if t_ok else 'FAIL'})")
                messages.append({
                    "role": "tool",
                    "tool_call_id": tc_id,
                    "content": t_out,
                })

            tokens_est = estimate_messages_tokens(messages)
            step_rec["elapsed_s"] = round(time.perf_counter() - t0, 1)
            step_rec["status"] = "completed"
            step_rec["summary"] = " → ".join(tool_summaries)
            _checkpoint_run(run_id, messages, toolbox, trace, step_no, tokens_est, cfg)

            if did_finish:
                final_status = "completed"
                break
            if paused_mid_tools:
                if ctrl.cancel_event.is_set():
                    final_status = "cancelled"
                    final_err = "用户手动中止了 Agent 执行"
                else:
                    final_status = "paused"
                    pause_reason = f"已在第 {step_no} 步安全暂停，完整对话上下文已保存，输入新指令即可原地续跑"
                break

    finally:
        unregister_run_control(run_id)

    _checkpoint_run(run_id, messages, toolbox, trace, step_no, tokens_est, cfg)
    generated_files = [{"path": k, "content": v} for k, v in toolbox.touched_files.items()]
    val_ok = toolbox.last_validation_ok
    val_summary = (
        pause_reason
        if final_status == "paused"
        else (toolbox.finished_summary or toolbox.last_validation_summary or final_err or "执行结束")
    )

    if final_status == "paused":
        emit_event(
            run_id,
            task_id,
            step_no,
            "paused",
            f"Agent 已暂停（第 {step_no} 步 · {tokens_est:,}/{max_ctx:,} tokens）：{pause_reason}",
            {
                "status": "paused",
                "current_step": step_no,
                "tokens_est": tokens_est,
                "max_context_tokens": max_ctx,
                "reason": pause_reason,
                "gates": toolbox.gate_state,
            },
        )
    else:
        emit_event(
            run_id,
            task_id,
            step_no,
            "done",
            f"Agent 执行结束：{final_status} · {val_summary[:180]}",
            {
                "status": final_status,
                "current_step": step_no,
                "tokens_est": tokens_est,
                "max_context_tokens": max_ctx,
                "validation_ok": val_ok,
                "validation_summary": val_summary,
                "gates": toolbox.gate_state,
                "files_count": len(generated_files),
            },
        )

    return {
        "ok": final_status == "completed",
        "status": final_status,
        "error": final_err,
        "files": generated_files,
        "apply_dir": xengine_dir,
        "applied": bool(generated_files),
        "validation_ok": val_ok,
        "validation_summary": val_summary,
        "validation_log": toolbox.last_validation_log,
        "trace": trace,
        "raw_response": toolbox.finished_summary or "",
        "messages": messages,
        "toolbox_state": toolbox.export_state(),
        "current_step": step_no,
        "total_tokens_est": tokens_est,
        "runtime_config": cfg,
    }
