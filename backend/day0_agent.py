"""Autonomous & user-steerable Day-0 StepRunner AI coding agent for XForge.

When offline preflight (`xengine_worker.capabilities --json`) reports that the target
`(backend, model_type)` lacks a verified StepRunner:
1. Automatically triggers an AI coding run using the bound `day0_runner` model
   (falling back to any enabled coding/general AI model).
2. Allows users to inspect generated code, view py_compile + capabilities re-check
   validation, edit the system/user prompt template (globally or per-attempt), provide
   structured feedback when the result is unsatisfactory, and manually re-trigger
   subsequent iterations.
"""
from __future__ import annotations

import base64
import json
import re
import shlex
import threading
import time
import uuid
from pathlib import Path
from typing import Any

import httpx

from .db import get_conn, utc_now
from .local_catalog import get_builtin_root
from .prober import _run_remote_or_local

DEFAULT_DAY0_PROMPT_KEY = "day0_runner"

DEFAULT_DAY0_SYSTEM_PROMPT = """你是一位精通 XEngine 推理引擎架构（SM120 / Ascend / DCU / Sail）的资深 GPU/NPU 推理系统工程师，负责为新模型编写 Day-0 StepRunner。

请严格遵守以下工程规范：
1. 必须生成可直接落盘运行、语法完整的 Python 代码，严禁省略关键逻辑或使用 `...` / `pass` 占位符。
2. 优先对齐 Hugging Face Eager 逐层前向语义（Embedding → Transformer Layers / MoE / Attention / RoPE / Norm → LM Head），确保 greedy logits 与参考实现一致。
3. 必须同时提供：
   - 新的 StepRunner 实现文件（放在 `worker/xengine_worker/models/<slug>_<backend>.py`）；
   - 需要添加到 `worker/xengine_worker/capabilities.py` 中 `CAPABILITY_MATRIX` 的 `BackendCapability(...)` 声明片段（放在 `===CAPABILITY_ENTRY=== ... ===END_CAPABILITY_ENTRY===` 块中，便于平台自动注册并复检 `capabilities --json`）。
4. 输出格式必须严格使用以下文件定界符，方便系统自动落盘与语法校验：

===FILE: worker/xengine_worker/models/<filename>.py===
<完整 Python 源码>
===END_FILE===

===CAPABILITY_ENTRY===
BackendCapability(
    backend="...",
    model_types=("...",),
    runner_class="...",
    hardware_target="...",
    supported_precisions=("...",),
    supported_world_sizes=(1, 2, 4, 8),
    supported_pp_sizes=(1,),
    supports_cuda_graph=False,
    supports_apc=True,
    supports_spec_methods=("none",),
    supports_response_format=True,
    supports_tool_calling=True,
    requires_vllm=False,
    notes="Day-0 AI generated StepRunner",
)
===END_CAPABILITY_ENTRY===
"""

DEFAULT_DAY0_USER_PROMPT_TEMPLATE = """当前 XEngine 离线能力预检检测到目标后端缺少对应模型的 StepRunner，请为其编写 Day-0 StepRunner 并给出 `BackendCapability` 注册项。

### 1. 目标环境与模型信息
- 模型名称：{{model_name}}
- 模型路径：{{model_path}}
- 目标后端（backend）：{{backend}}
- 模型架构标识（model_type）：{{model_type}}
- 权重量化/精度（precision）：{{precision}}
- 部署卡数（world_size / TP）：{{world_size}}
- 建议 Runner 文件路径：{{suggested_file_path}}
- 建议 Runner 类名：{{suggested_class_name}}

### 2. 离线预检报错信息
```
{{capabilities_error}}
```

### 3. 模型配置（config.json / 探测元数据）
```json
{{model_config_json}}
```

### 4. XEngine 现有能力矩阵与参考 Runner 结构节选
```python
{{reference_excerpt}}
```

### 5. 上一轮结果与人工改进要求（如有）
{{previous_attempt_summary}}
{{user_feedback}}

请直接输出完整的 `===FILE: ...===` 代码块与 `===CAPABILITY_ENTRY===` 注册块，并在末尾用简短中文列出实现要点与后续精度验证建议。"""


def _now_hhmmss() -> str:
    return time.strftime("%H:%M:%S", time.localtime())


def _append_run_log(run_id: str, line: str) -> None:
    entry = f"[{_now_hhmmss()}] {line}"
    conn = get_conn()
    try:
        row = conn.execute("SELECT log_text FROM day0_runs WHERE id = ?", (run_id,)).fetchone()
        existing = (row["log_text"] if row else "") or ""
        new_log = (existing + "\n" + entry).strip() if existing else entry
        conn.execute(
            "UPDATE day0_runs SET log_text = ?, updated_at = ? WHERE id = ?",
            (new_log, utc_now(), run_id),
        )
        conn.commit()
    finally:
        conn.close()


def _append_task_log_note(task_id: str, line: str) -> None:
    if not task_id:
        return
    entry = f"[{_now_hhmmss()}] {line}"
    conn = get_conn()
    try:
        row = conn.execute("SELECT log_text FROM pipeline_tasks WHERE id = ?", (task_id,)).fetchone()
        if not row:
            return
        existing = row["log_text"] or ""
        new_log = (existing + "\n" + entry).strip() if existing else entry
        conn.execute(
            "UPDATE pipeline_tasks SET log_text = ?, updated_at = ? WHERE id = ?",
            (new_log, utc_now(), task_id),
        )
        conn.commit()
    finally:
        conn.close()


def _slugify(val: str, fallback: str = "custom_model") -> str:
    s = re.sub(r"[^a-zA-Z0-9]+", "_", (val or "").strip().lower()).strip("_")
    return s or fallback


def _camel_case(val: str, suffix: str = "StepRunner") -> str:
    parts = [p for p in re.split(r"[^a-zA-Z0-9]+", (val or "").strip()) if p]
    if not parts:
        return f"Custom{suffix}"
    return "".join(p[:1].upper() + p[1:] for p in parts) + suffix


def get_day0_prompt_template(conn=None) -> dict[str, Any]:
    close_after = conn is None
    if conn is None:
        conn = get_conn()
    try:
        row = conn.execute(
            "SELECT * FROM prompt_templates WHERE key = ?",
            (DEFAULT_DAY0_PROMPT_KEY,),
        ).fetchone()
        if row:
            return {
                "key": row["key"],
                "title": row["title"],
                "system_prompt": row["system_prompt"],
                "user_prompt_template": row["user_prompt_template"],
                "updated_at": row["updated_at"],
                "is_default": (
                    row["system_prompt"] == DEFAULT_DAY0_SYSTEM_PROMPT
                    and row["user_prompt_template"] == DEFAULT_DAY0_USER_PROMPT_TEMPLATE
                ),
            }
        now = utc_now()
        conn.execute(
            """
            INSERT OR IGNORE INTO prompt_templates (key, title, system_prompt, user_prompt_template, updated_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (
                DEFAULT_DAY0_PROMPT_KEY,
                "Day-0 StepRunner 自动编写提示词模板",
                DEFAULT_DAY0_SYSTEM_PROMPT,
                DEFAULT_DAY0_USER_PROMPT_TEMPLATE,
                now,
            ),
        )
        conn.commit()
        return {
            "key": DEFAULT_DAY0_PROMPT_KEY,
            "title": "Day-0 StepRunner 自动编写提示词模板",
            "system_prompt": DEFAULT_DAY0_SYSTEM_PROMPT,
            "user_prompt_template": DEFAULT_DAY0_USER_PROMPT_TEMPLATE,
            "updated_at": now,
            "is_default": True,
        }
    finally:
        if close_after:
            conn.close()


def save_day0_prompt_template(
    system_prompt: str | None = None,
    user_prompt_template: str | None = None,
    reset: bool = False,
) -> dict[str, Any]:
    now = utc_now()
    sp = DEFAULT_DAY0_SYSTEM_PROMPT if reset else (system_prompt or "").strip() or DEFAULT_DAY0_SYSTEM_PROMPT
    up = (
        DEFAULT_DAY0_USER_PROMPT_TEMPLATE
        if reset
        else (user_prompt_template or "").strip() or DEFAULT_DAY0_USER_PROMPT_TEMPLATE
    )
    conn = get_conn()
    try:
        conn.execute(
            """
            INSERT INTO prompt_templates (key, title, system_prompt, user_prompt_template, updated_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET
                system_prompt = excluded.system_prompt,
                user_prompt_template = excluded.user_prompt_template,
                updated_at = excluded.updated_at
            """,
            (DEFAULT_DAY0_PROMPT_KEY, "Day-0 StepRunner 自动编写提示词模板", sp, up, now),
        )
        conn.commit()
        return get_day0_prompt_template(conn)
    finally:
        conn.close()


def resolve_day0_ai_model(conn, override_model_pk: str = "") -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
    def _load_pair(model_pk: str):
        if not model_pk:
            return None, None
        m = conn.execute(
            "SELECT * FROM ai_models WHERE id = ? AND enabled = 1",
            (model_pk,),
        ).fetchone()
        if not m:
            return None, None
        p = conn.execute(
            "SELECT * FROM ai_providers WHERE id = ? AND enabled = 1",
            (m["provider_id"],),
        ).fetchone()
        if not p:
            return None, None
        return dict(p), dict(m)

    if override_model_pk:
        p, m = _load_pair(override_model_pk)
        if p and m:
            return p, m

    role = conn.execute(
        "SELECT primary_model_id, fallback_model_id FROM agent_role_bindings WHERE role_key = 'day0_runner'"
    ).fetchone()
    if role:
        for cand in (role["primary_model_id"], role["fallback_model_id"]):
            if cand:
                p, m = _load_pair(cand)
                if p and m:
                    return p, m

    rows = conn.execute(
        """
        SELECT am.id, am.capabilities_json
        FROM ai_models am
        JOIN ai_providers ap ON ap.id = am.provider_id
        WHERE am.enabled = 1 AND ap.enabled = 1
        ORDER BY am.last_test_ok DESC, am.updated_at DESC
        """
    ).fetchall()
    for r in rows:
        try:
            caps = json.loads(r["capabilities_json"] or "[]")
        except Exception:
            caps = []
        if "coding" in caps:
            p, m = _load_pair(r["id"])
            if p and m:
                return p, m
    for r in rows:
        p, m = _load_pair(r["id"])
        if p and m:
            return p, m
    return None, None


def _read_reference_excerpt(backend: str) -> str:
    root = get_builtin_root() / "XEngine" / "worker" / "xengine_worker"
    parts: list[str] = []
    cap_file = root / "capabilities.py"
    if cap_file.is_file():
        try:
            lines = cap_file.read_text(encoding="utf-8", errors="ignore").splitlines()
            parts.append("# --- capabilities.py (excerpt) ---\n" + "\n".join(lines[:90]))
        except Exception:
            pass
    models_dir = root / "models"
    if models_dir.is_dir():
        cands = sorted(models_dir.glob(f"*{backend}*.py")) or sorted(models_dir.glob("*.py"))
        for cf in cands:
            if cf.name.startswith("_"):
                continue
            try:
                lines = cf.read_text(encoding="utf-8", errors="ignore").splitlines()
                parts.append(f"# --- models/{cf.name} (first 80 lines) ---\n" + "\n".join(lines[:80]))
                break
            except Exception:
                continue
    return "\n\n".join(parts) or "# (未检测到本地 XEngine 源码参考，请遵循标准 XEngine StepRunner 接口)"


def _extract_diag_from_task(task: dict[str, Any], weight: dict[str, Any] | None, machine: dict[str, Any] | None) -> dict[str, Any]:
    log = task.get("log_text") or ""
    meta: dict[str, Any] = {}
    if weight and weight.get("metadata_json"):
        try:
            meta = json.loads(weight["metadata_json"])
        except Exception:
            meta = {}
    m_type = (
        (re.search(r"model_type='([^']+)'", log) or re.search(r"model_type=([a-zA-Z0-9_.-]+)", log))
    )
    backend_m = (
        (re.search(r"backend='([^']+)'", log) or re.search(r"backend=([a-zA-Z0-9_.-]+)", log))
    )
    prec_m = re.search(r"precision=([a-zA-Z0-9_.-]+)", log)
    tp_m = re.search(r"tp=(\d+)", log)
    cap_err_lines = [l.strip() for l in log.splitlines() if "[capabilities ERROR]" in l or "BLOCKED:" in l]

    backend = (backend_m.group(1) if backend_m else "") or (machine or {}).get("backend") or "sm120"
    model_type = (
        (m_type.group(1) if m_type else "")
        or meta.get("modelType")
        or meta.get("textModelType")
        or _slugify((weight or {}).get("name") or task.get("name") or "unknown_model")
    )
    precision = (prec_m.group(1) if prec_m else "") or meta.get("precision") or "bf16"
    world_size = int(tp_m.group(1)) if tp_m else max(1, len([x for x in (task.get("gpu_indices") or "0").split(",") if x.strip()]))
    return {
        "backend": backend,
        "model_type": model_type,
        "precision": precision,
        "world_size": world_size,
        "capabilities_error": "\n".join(cap_err_lines) or (task.get("error_message") or "未检测到适配当前后端的 StepRunner"),
        "model_config": meta,
    }


def build_rendered_day0_prompt(
    task: dict[str, Any],
    machine: dict[str, Any] | None,
    weight: dict[str, Any] | None,
    diag: dict[str, Any] | None = None,
    template: dict[str, Any] | None = None,
    previous_run: dict[str, Any] | None = None,
    user_feedback: str = "",
) -> tuple[str, str, dict[str, Any]]:
    d = dict(_extract_diag_from_task(task, weight, machine))
    if diag:
        for k, v in diag.items():
            if v not in (None, ""):
                d[k] = v

    tpl = template or get_day0_prompt_template()
    backend = d["backend"]
    model_type = d["model_type"]
    slug = _slugify(model_type)
    suggested_file = f"worker/xengine_worker/models/{slug}_{_slugify(backend)}.py"
    suggested_class = _camel_case(f"{slug}_{backend}", "StepRunner")

    prev_summary = "（首次尝试，无历史记录）"
    if previous_run:
        prev_summary = (
            f"上一次为第 {previous_run.get('attempt_no')} 次尝试（状态={previous_run.get('status')}，"
            f"模型={previous_run.get('ai_model_label') or '未知'}）：\n"
            f"- 校验结论：{previous_run.get('validation_summary') or previous_run.get('error_message') or '未通过'}\n"
        )
        if previous_run.get("validation_log"):
            prev_summary += f"- 校验日志片段：\n```\n{str(previous_run['validation_log'])[-1200:]}\n```\n"

    fb_block = f"用户本轮补充要求：\n{user_feedback.strip()}" if (user_feedback or "").strip() else "（无额外人工反馈）"

    replacements = {
        "{{model_name}}": (weight or {}).get("name") or task.get("name") or model_type,
        "{{model_path}}": (weight or {}).get("path") or "/model",
        "{{backend}}": backend,
        "{{model_type}}": model_type,
        "{{precision}}": str(d.get("precision") or "bf16"),
        "{{world_size}}": str(d.get("world_size") or 1),
        "{{suggested_file_path}}": suggested_file,
        "{{suggested_class_name}}": suggested_class,
        "{{capabilities_error}}": str(d.get("capabilities_error") or ""),
        "{{model_config_json}}": json.dumps(d.get("model_config") or {}, ensure_ascii=False, indent=2)[:4000],
        "{{reference_excerpt}}": _read_reference_excerpt(backend)[:5000],
        "{{previous_attempt_summary}}": prev_summary,
        "{{user_feedback}}": fb_block,
    }
    user_prompt = tpl["user_prompt_template"]
    for k, v in replacements.items():
        user_prompt = user_prompt.replace(k, v)
    return tpl["system_prompt"], user_prompt, d


def call_llm_sync(
    provider: dict[str, Any],
    model: dict[str, Any],
    system_prompt: str,
    user_prompt: str,
    max_tokens: int = 8192,
) -> tuple[bool, str, str]:
    """Call configured AI provider (OpenAI-compatible / Anthropic / Gemini / local_xengine)."""
    ptype = provider.get("provider_type", "openai_compatible")
    base_url = (provider.get("base_url") or "").rstrip("/")
    api_key = provider.get("api_key") or ""
    proxy_url = (provider.get("proxy_url") or "").strip()
    timeout_s = max(float(provider.get("timeout_s") or 60), 180.0)
    model_id = model["model_id"]

    if not base_url:
        return False, "", "AI Provider Base URL 为空"

    client_kwargs: dict[str, Any] = {"timeout": timeout_s}
    if proxy_url:
        client_kwargs["proxy"] = proxy_url

    try:
        with httpx.Client(**client_kwargs) as client:
            if ptype == "anthropic":
                url = f"{base_url}/messages" if base_url.endswith("/v1") else f"{base_url}/v1/messages"
                resp = client.post(
                    url,
                    headers={
                        "x-api-key": api_key,
                        "anthropic-version": "2023-06-01",
                        "Content-Type": "application/json",
                    },
                    json={
                        "model": model_id,
                        "max_tokens": max_tokens,
                        "system": system_prompt,
                        "messages": [{"role": "user", "content": user_prompt}],
                    },
                )
            elif ptype == "gemini":
                url = f"{base_url}/models/{model_id}:generateContent" + (f"?key={api_key}" if api_key else "")
                resp = client.post(
                    url,
                    headers={"Content-Type": "application/json"},
                    json={
                        "systemInstruction": {"parts": [{"text": system_prompt}]},
                        "contents": [{"role": "user", "parts": [{"text": user_prompt}]}],
                        "generationConfig": {"temperature": 0.2, "maxOutputTokens": max_tokens},
                    },
                )
            else:
                headers = {"Content-Type": "application/json"}
                if api_key:
                    headers["Authorization"] = f"Bearer {api_key}"
                resp = client.post(
                    f"{base_url}/chat/completions",
                    headers=headers,
                    json={
                        "model": model_id,
                        "messages": [
                            {"role": "system", "content": system_prompt},
                            {"role": "user", "content": user_prompt},
                        ],
                        "temperature": 0.2,
                        "max_tokens": max_tokens,
                    },
                )

        if resp.status_code >= 400:
            return False, "", f"HTTP {resp.status_code}: {resp.text[:320]}"

        data = resp.json()
        text = ""
        if "choices" in data and data["choices"]:
            msg = data["choices"][0].get("message") or {}
            text = str(msg.get("content") or "")
        elif "content" in data and isinstance(data["content"], list):
            text = "\n".join(str(b.get("text") or "") for b in data["content"] if b.get("type") == "text")
        elif "candidates" in data and data["candidates"]:
            parts = (data["candidates"][0].get("content") or {}).get("parts") or []
            text = "\n".join(str(p.get("text") or "") for p in parts)

        if not text.strip():
            return False, "", "AI 模型返回内容为空"
        return True, text, ""
    except Exception as exc:
        return False, "", f"调用 AI 模型失败：{exc}"


def parse_generated_artifacts(raw_text: str, backend: str, model_type: str) -> tuple[list[dict[str, str]], str]:
    files: list[dict[str, str]] = []
    for m in re.finditer(r"===FILE:\s*([^\n=]+?)\s*===\s*\n(.*?)===END_FILE===", raw_text, re.S):
        rel = m.group(1).strip().lstrip("/")
        code = m.group(2).strip()
        # Strip optional markdown code fences inside FILE block
        fence = re.match(r"^```[a-zA-Z0-9_-]*\n(.*?)\n```$", code, re.S)
        if fence:
            code = fence.group(1).strip()
        if rel and code and ".." not in Path(rel).parts:
            files.append({"path": rel, "content": code + "\n"})

    cap_match = re.search(r"===CAPABILITY_ENTRY===\s*\n(.*?)===END_CAPABILITY_ENTRY===", raw_text, re.S)
    cap_entry = cap_match.group(1).strip() if cap_match else ""
    if cap_entry:
        fence = re.match(r"^```[a-zA-Z0-9_-]*\n(.*?)\n```$", cap_entry, re.S)
        if fence:
            cap_entry = fence.group(1).strip()

    # Fallback: if the model used standard ```python fences instead of ===FILE:===
    if not files:
        py_blocks = re.findall(r"```python\s*\n(.*?)```", raw_text, re.S)
        if py_blocks:
            slug = _slugify(model_type)
            rel = f"worker/xengine_worker/models/{slug}_{_slugify(backend)}.py"
            files.append({"path": rel, "content": py_blocks[0].strip() + "\n"})

    return files, cap_entry


def _run_remote(machine: dict[str, Any], cmd: str, timeout_s: int = 45) -> tuple[bool, str, str]:
    ok, out, err = _run_remote_or_local(machine, cmd, timeout_s=timeout_s)
    return ok, out, err


def _apply_and_validate(
    run_id: str,
    task: dict[str, Any],
    machine: dict[str, Any] | None,
    weight: dict[str, Any] | None,
    base_image: dict[str, Any] | None,
    files: list[dict[str, str]],
    cap_entry: str,
    backend: str,
    world_size: int,
) -> tuple[bool, str, bool | None, str, str]:
    """Write generated files into task's isolated XEngine workspace and validate with py_compile + capabilities."""
    work_dir = (task.get("work_dir") or "").strip()
    if not work_dir or not machine:
        return False, "", None, "未绑定目标机工作目录，仅保存生成源码供人工检视", ""

    xengine_dir = f"{work_dir}/XEngine"
    ok_dir, _, _ = _run_remote(machine, f"test -d {shlex.quote(xengine_dir)} && echo OK", timeout_s=10)
    if not ok_dir:
        return False, xengine_dir, None, f"目标机工作目录 {xengine_dir} 不存在，仅保存生成源码", ""

    logs: list[str] = []
    written_py: list[str] = []
    for fobj in files:
        rel = fobj["path"]
        b64 = base64.b64encode(fobj["content"].encode("utf-8")).decode("ascii")
        target_path = f"{xengine_dir}/{rel}"
        write_cmd = (
            f"python3 -c \"import base64, pathlib; p=pathlib.Path({target_path!r}); "
            f"p.parent.mkdir(parents=True, exist_ok=True); "
            f"p.write_bytes(base64.b64decode({b64!r})); print('WROTE', p)\""
        )
        ok_w, out_w, err_w = _run_remote(machine, write_cmd, timeout_s=20)
        if not ok_w:
            logs.append(f"[WRITE ERROR] {rel}: {err_w or out_w}")
            return False, xengine_dir, False, f"写入目标机文件失败：{rel}", "\n".join(logs)
        logs.append(f"[WROTE] {target_path}")
        if rel.endswith(".py"):
            written_py.append(target_path)

    # Optionally inject BackendCapability entry into work_dir/XEngine/worker/xengine_worker/capabilities.py
    if cap_entry and "BackendCapability(" in cap_entry:
        cap_path = f"{xengine_dir}/worker/xengine_worker/capabilities.py"
        b64_cap = base64.b64encode(cap_entry.encode("utf-8")).decode("ascii")
        patch_script = (
            "import base64, pathlib, re; "
            f"p=pathlib.Path({cap_path!r}); "
            "src=p.read_text(encoding='utf-8'); "
            f"entry=base64.b64decode({b64_cap!r}).decode('utf-8').strip().rstrip(',') + ',\\n'; "
            "m=re.search(r'(CAPABILITY_MATRIX\\s*:\\s*tuple\\[BackendCapability,\\s*\\.\\.\\.\\]\\s*=\\s*\\()', src); "
            "assert m, 'CAPABILITY_MATRIX anchor not found'; "
            "idx=m.end(); "
            "indented='\\n'.join(('    '+ln if ln.strip() else '') for ln in entry.splitlines()) + '\\n'; "
            "p.write_text(src[:idx] + '\\n' + indented + src[idx:], encoding='utf-8'); "
            "print('PATCHED capabilities.py')"
        )
        ok_p, out_p, err_p = _run_remote(machine, f"python3 -c {shlex.quote(patch_script)}", timeout_s=15)
        if ok_p:
            logs.append(f"[PATCHED] {cap_path}")
            written_py.append(cap_path)
        else:
            logs.append(f"[PATCH WARN] capabilities.py 自动注入失败：{err_p or out_p}")

    # Step A: py_compile syntax check
    if written_py:
        py_args = " ".join(shlex.quote(p) for p in written_py)
        ok_syn, out_syn, err_syn = _run_remote(machine, f"python3 -m py_compile {py_args}", timeout_s=20)
        if not ok_syn:
            logs.append(f"[PY_COMPILE FAIL] {err_syn or out_syn}")
            return True, xengine_dir, False, "Python 语法校验未通过（请查看校验日志并再次触发 AI 修复）", "\n".join(logs)
        logs.append(f"[PY_COMPILE OK] 已通过 {len(written_py)} 个 Python 文件语法校验")

    # Step B: Re-run capabilities --json inside base image
    image_uri = (base_image or {}).get("image_uri") or ""
    if image_uri and weight and weight.get("path"):
        cap_cmd = (
            f"docker run --rm --entrypoint python3 "
            f"-v {shlex.quote(xengine_dir + '/worker')}:/opt/xengine/worker:ro "
            f"-e PYTHONPATH=/opt/xengine/worker "
            f"-v {shlex.quote(weight['path'])}:/model:ro "
            f"{shlex.quote(image_uri)} "
            f"-m xengine_worker.capabilities --model-dir /model "
            f"--backend {shlex.quote(backend)} --world-size {int(world_size)} --pp-size 1 --json"
        )
        ok_cap, out_cap, err_cap = _run_remote(machine, cap_cmd, timeout_s=45)
        raw_json = out_cap.strip() if out_cap.strip().startswith("{") else ""
        if not raw_json and "{" in out_cap:
            raw_json = out_cap[out_cap.find("{") :]
        logs.append(f"[CAPABILITIES RE-CHECK] {(raw_json or err_cap or out_cap)[:500]}")
        if raw_json:
            try:
                diag = json.loads(raw_json)
                if diag.get("ok") and diag.get("runner_class"):
                    return (
                        True,
                        xengine_dir,
                        True,
                        f"语法校验与 capabilities 复检通过（Runner={diag.get('runner_class')}）",
                        "\n".join(logs),
                    )
                errs = "；".join(diag.get("errors") or []) or "capabilities 仍未通过"
                return True, xengine_dir, False, f"capabilities 复检未通过：{errs}", "\n".join(logs)
            except Exception:
                pass
        return True, xengine_dir, False, "capabilities 复检未返回有效通过结果", "\n".join(logs)

    return True, xengine_dir, True, "已写入隔离工作区并通过 py_compile 语法校验", "\n".join(logs)


def _execute_day0_run(run_id: str, auto_apply: bool = True) -> None:
    conn = get_conn()
    try:
        run = conn.execute("SELECT * FROM day0_runs WHERE id = ?", (run_id,)).fetchone()
        if not run:
            return
        run_d = dict(run)
        task = conn.execute("SELECT * FROM pipeline_tasks WHERE id = ?", (run_d["task_id"],)).fetchone()
        task_d = dict(task) if task else {}
        machine = conn.execute("SELECT * FROM machines WHERE id = ?", (run_d["machine_id"],)).fetchone()
        machine_d = dict(machine) if machine else None
        weight = conn.execute("SELECT * FROM model_weights WHERE id = ?", (run_d["weight_id"],)).fetchone()
        weight_d = dict(weight) if weight else None
        base_image = None
        if task_d.get("base_image_id"):
            bi = conn.execute("SELECT * FROM base_images WHERE id = ?", (task_d["base_image_id"],)).fetchone()
            base_image = dict(bi) if bi else None
        provider, model = resolve_day0_ai_model(conn, run_d.get("ai_model_pk") or "")
        now = utc_now()
        conn.execute(
            "UPDATE day0_runs SET status = 'running', started_at = ?, updated_at = ? WHERE id = ?",
            (now, now, run_id),
        )
        conn.commit()
    finally:
        conn.close()

    if not provider or not model:
        msg = "尚未配置或启用可用 AI 模型，请前往「AI 模型配置」添加模型并绑定至 Day-0 StepRunner 编写 Agent 后重试。"
        _append_run_log(run_id, f"BLOCKED: {msg}")
        conn = get_conn()
        try:
            conn.execute(
                "UPDATE day0_runs SET status = 'needs_model', error_message = ?, finished_at = ?, updated_at = ? WHERE id = ?",
                (msg, utc_now(), utc_now(), run_id),
            )
            conn.commit()
        finally:
            conn.close()
        return

    model_label = f"{model.get('display_name') or model['model_id']} ({provider.get('name') or ''})"
    _append_run_log(
        run_id,
        f"开始第 {run_d['attempt_no']} 次 Day-0 StepRunner AI 编写（模型={model_label}，backend={run_d['backend']}，model_type={run_d['model_type']}）…",
    )

    t0 = time.perf_counter()
    ok_llm, raw_text, err_llm = call_llm_sync(
        provider=provider,
        model=model,
        system_prompt=run_d["system_prompt"],
        user_prompt=run_d["user_prompt"],
    )
    elapsed_s = round(time.perf_counter() - t0, 1)

    if not ok_llm:
        _append_run_log(run_id, f"AI 调用失败 ({elapsed_s}s)：{err_llm}")
        _append_task_log_note(run_d["task_id"], f"[Day-0 AI #{run_d['attempt_no']}] 调用失败：{err_llm}")
        conn = get_conn()
        try:
            conn.execute(
                "UPDATE day0_runs SET status = 'failed', error_message = ?, finished_at = ?, updated_at = ? WHERE id = ?",
                (err_llm, utc_now(), utc_now(), run_id),
            )
            conn.commit()
        finally:
            conn.close()
        return

    _append_run_log(run_id, f"AI 生成完成 ({elapsed_s}s，返回 {len(raw_text)} 字符)，解析生成文件…")
    files, cap_entry = parse_generated_artifacts(raw_text, run_d["backend"], run_d["model_type"])
    if cap_entry:
        files.append({"path": "worker/xengine_worker/capabilities.patch.py", "content": cap_entry + "\n"})

    if not files:
        msg = "AI 返回内容中未解析到 Python 代码块，可修改提示词后手动再次触发。"
        _append_run_log(run_id, f"WARN: {msg}")
        conn = get_conn()
        try:
            conn.execute(
                """
                UPDATE day0_runs
                SET status = 'failed', raw_response = ?, error_message = ?, finished_at = ?, updated_at = ?
                WHERE id = ?
                """,
                (raw_text, msg, utc_now(), utc_now(), run_id),
            )
            conn.commit()
        finally:
            conn.close()
        return

    _append_run_log(run_id, f"解析到 {len(files)} 个生成文件：" + ", ".join(f["path"] for f in files))

    applied = False
    apply_dir = ""
    val_ok: bool | None = None
    val_summary = "已生成源码（未自动写入目标机）"
    val_log = ""

    if auto_apply:
        _append_run_log(run_id, "正在写入目标机隔离工作区并执行 py_compile + capabilities 复检…")
        code_files = [f for f in files if f["path"] != "worker/xengine_worker/capabilities.patch.py"]
        applied, apply_dir, val_ok, val_summary, val_log = _apply_and_validate(
            run_id=run_id,
            task=task_d,
            machine=machine_d,
            weight=weight_d,
            base_image=base_image,
            files=code_files,
            cap_entry=cap_entry,
            backend=run_d["backend"],
            world_size=int(run_d.get("world_size") or 1),
        )
        _append_run_log(run_id, f"校验结果：{val_summary}")

    final_status = "completed" if val_ok is not False else "needs_retry"
    _append_task_log_note(
        run_d["task_id"],
        f"[Day-0 AI #{run_d['attempt_no']}] 已结束（状态={final_status}，{val_summary}）",
    )

    conn = get_conn()
    try:
        conn.execute(
            """
            UPDATE day0_runs
            SET status = ?, raw_response = ?, generated_files_json = ?,
                apply_dir = ?, applied = ?, validation_ok = ?,
                validation_summary = ?, validation_log = ?,
                finished_at = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                final_status,
                raw_text,
                json.dumps(files, ensure_ascii=False),
                apply_dir,
                1 if applied else 0,
                None if val_ok is None else (1 if val_ok else 0),
                val_summary,
                val_log,
                utc_now(),
                utc_now(),
                run_id,
            ),
        )
        conn.commit()
    finally:
        conn.close()


def row_to_day0_run(row) -> dict[str, Any]:
    d = dict(row)
    try:
        d["generated_files"] = json.loads(d.pop("generated_files_json", "[]") or "[]")
    except Exception:
        d["generated_files"] = []
    d["applied"] = bool(d.get("applied"))
    d["validation_ok"] = None if d.get("validation_ok") is None else bool(d["validation_ok"])
    return d


def trigger_day0_run(
    task_id: str,
    trigger_source: str = "auto_preflight",
    diag: dict[str, Any] | None = None,
    model_pk: str = "",
    system_prompt: str = "",
    user_prompt: str = "",
    user_feedback: str = "",
    auto_apply: bool = True,
    save_as_default_prompt: bool = False,
) -> dict[str, Any]:
    conn = get_conn()
    try:
        task = conn.execute("SELECT * FROM pipeline_tasks WHERE id = ?", (task_id,)).fetchone()
        if not task:
            raise ValueError(f"任务不存在：{task_id}")
        task_d = dict(task)
        machine = conn.execute("SELECT * FROM machines WHERE id = ?", (task_d["machine_id"],)).fetchone()
        machine_d = dict(machine) if machine else None
        weight = conn.execute("SELECT * FROM model_weights WHERE id = ?", (task_d["weight_id"],)).fetchone()
        weight_d = dict(weight) if weight else None

        prev_row = conn.execute(
            "SELECT * FROM day0_runs WHERE task_id = ? ORDER BY attempt_no DESC LIMIT 1",
            (task_id,),
        ).fetchone()
        prev_d = row_to_day0_run(prev_row) if prev_row else None
        attempt_no = (prev_d["attempt_no"] + 1) if prev_d else 1

        tpl = get_day0_prompt_template(conn)
        rendered_sys, rendered_usr, resolved_diag = build_rendered_day0_prompt(
            task=task_d,
            machine=machine_d,
            weight=weight_d,
            diag=diag,
            template=tpl,
            previous_run=prev_d,
            user_feedback=user_feedback,
        )
        final_sys = (system_prompt or "").strip() or rendered_sys
        final_usr = (user_prompt or "").strip() or rendered_usr

        if save_as_default_prompt and (system_prompt.strip() or user_prompt.strip()):
            save_day0_prompt_template(
                system_prompt=final_sys,
                user_prompt_template=(user_prompt.strip() or tpl["user_prompt_template"]),
            )

        provider, model = resolve_day0_ai_model(conn, model_pk)
        ai_model_pk = model["id"] if model else ""
        ai_model_label = f"{model.get('display_name') or model['model_id']} ({provider.get('name') or ''})" if (provider and model) else ""
        initial_status = "queued" if (provider and model) else "needs_model"
        init_err = "" if (provider and model) else "尚未配置或启用可用 AI 模型，请前往「AI 模型配置」绑定后点击再次触发。"

        run_id = f"day0-{uuid.uuid4().hex[:8]}"
        now = utc_now()
        init_log = (
            f"[{_now_hhmmss()}] 创建第 {attempt_no} 次 Day-0 AI 编写任务（来源={trigger_source}，"
            f"backend={resolved_diag['backend']}，model_type={resolved_diag['model_type']}"
            + (f"，模型={ai_model_label}" if ai_model_label else "，未绑定可用 AI 模型")
            + "）"
        )
        conn.execute(
            """
            INSERT INTO day0_runs
            (id, task_id, campaign_id, machine_id, weight_id, attempt_no, trigger_source, status,
             backend, model_type, precision, world_size, ai_model_pk, ai_model_label,
             system_prompt, user_prompt, user_feedback, error_message, log_text, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                run_id,
                task_id,
                task_d.get("campaign_id") or "",
                task_d.get("machine_id") or "",
                task_d.get("weight_id") or "",
                attempt_no,
                trigger_source,
                initial_status,
                resolved_diag["backend"],
                resolved_diag["model_type"],
                str(resolved_diag.get("precision") or "bf16"),
                int(resolved_diag.get("world_size") or 1),
                ai_model_pk,
                ai_model_label,
                final_sys,
                final_usr,
                (user_feedback or "").strip(),
                init_err,
                init_log,
                now,
                now,
            ),
        )
        conn.commit()
        created = row_to_day0_run(conn.execute("SELECT * FROM day0_runs WHERE id = ?", (run_id,)).fetchone())
    finally:
        conn.close()

    if initial_status == "queued":
        th = threading.Thread(target=_execute_day0_run, args=(run_id, auto_apply), daemon=True)
        th.start()
    return created
