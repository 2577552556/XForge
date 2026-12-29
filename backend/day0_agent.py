"""Multi-Agent Day-0 StepRunner AI coding, verification & surgical repair pipeline for XForge.

Architecture (3 Collaborative Agents):
  1. Architect Agent (`evalith_triage` role binding):
     Inspects model config.json, quantization/precision, target backend, and existing
     XEngine StepRunner conventions to produce a concrete adaptation blueprint.
  2. Coder Agent (`day0_runner` role binding):
     Uses the Architect blueprint + user-editable System/User prompts (+ user feedback
     or Reviewer repair instructions) to write the complete StepRunner Python module
     and `BackendCapability` registration entry.
  3. Reviewer / Verifier Agent (`evolith_proposer` role binding):
     Applies generated files to the target machine's isolated XEngine workspace
     (safely restoring `capabilities.py.orig` before each patch), executes real
     `py_compile` + `docker run ... python3 -m xengine_worker.capabilities --json`.
     If verification fails, Reviewer diagnoses the exact root cause and automatically
     loops back to Coder for surgical repair (up to MAX_AUTO_REPAIR_ROUNDS).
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

from .agent_events import emit_event
from .agent_runtime import DEFAULT_RUNTIME_CONFIG, merge_runtime_config, run_tool_use_day0_agent
from .db import get_conn, utc_now
from .local_catalog import get_builtin_root
from .opencode_executor import detect_opencode_binary, run_opencode_day0_agent
from .prober import _run_remote_or_local
from .sandbox import get_work_root

DEFAULT_DAY0_PROMPT_KEY = "day0_runner"
MAX_AUTO_REPAIR_ROUNDS = 2

ARCHITECT_SYSTEM_PROMPT = """你是 XEngine 推理引擎架构分析 Agent（Architect Agent）。
你的职责是根据目标模型的 config.json 元数据、量化精度、目标硬件后端（SM120/Ascend/DCU/Sail）以及 XEngine 能力矩阵规范，输出一份精炼、准确、可执行的 Day-0 StepRunner 适配蓝图（不超过 600 字）：
1. 明确 `BackendCapability` 的精确字段：`backend`、`model_types`、`runner_class`、`supported_precisions`（必须包含实测 precision）、`supported_world_sizes`（必须包含当前 world_size）、`supported_pp_sizes`。
2. 指出模型架构要点（Dense / MoE / MLA / Hybrid、层数、Attention/GQA、RoPE、量化格式如 modelopt/NVFP4/FP8/BF16）与权重加载注意事项。
3. 指出与参考 Runner 的核心差异及最容易导致 `py_compile` 或 `capabilities --json` 失败的坑。"""

REVIEWER_SYSTEM_PROMPT = """你是 XEngine 代码审查与自动修复诊断 Agent（Reviewer / Verifier Agent）。
刚才的代码编写 Agent 生成了 Day-0 StepRunner 与 BackendCapability 注册项，但在目标机自动校验（`py_compile` 或 `xengine_worker.capabilities --json`）中未通过。
请根据报错日志给出极度具体、可直接执行的 Surgical Repair 修复指令（不超过 400 字）：
1. 定位精确根因（例如语法错误行号、缺失字段、`supported_precisions` 未包含 `modelopt`、`supported_world_sizes` 未包含 `1`、`model_types` 拼写不一致等）；
2. 明确告诉代码编写 Agent 需要修改哪几处代码和 `BackendCapability` 字段，确保下一轮校验 100% 通过。"""

DEFAULT_DAY0_SYSTEM_PROMPT = """你是一位精通 XEngine 推理引擎架构（SM120 / Ascend / DCU / Sail）的资深 GPU/NPU 推理系统工程师，负责为新模型编写 Day-0 StepRunner。

请严格遵守以下工程规范：
1. 必须生成可直接落盘运行、语法完整的 Python 代码，严禁省略关键逻辑或使用 `...` / `pass` 占位符。
2. 优先对齐 Hugging Face Eager 逐层前向语义（Embedding → Transformer Layers / MoE / Attention / RoPE / Norm → LM Head），确保 greedy logits 与参考实现一致。
3. 必须同时提供：
   - 新的 StepRunner 实现文件（放在 `worker/xengine_worker/models/<slug>_<backend>.py`）；
   - 需要添加到 `worker/xengine_worker/capabilities.py` 中 `CAPABILITY_MATRIX` 的 `BackendCapability(...)` 声明片段（放在 `===CAPABILITY_ENTRY=== ... ===END_CAPABILITY_ENTRY===` 块中，其中 `supported_precisions` 必须包含当前模型实测 precision，`supported_world_sizes` 必须包含当前 world_size，`model_types` 必须包含当前 model_type）。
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


def _save_agent_trace(run_id: str, trace: list[dict[str, Any]]) -> None:
    conn = get_conn()
    try:
        conn.execute(
            "UPDATE day0_runs SET agent_trace_json = ?, updated_at = ? WHERE id = ?",
            (json.dumps(trace, ensure_ascii=False), utc_now(), run_id),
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


def resolve_role_ai_model(
    conn,
    role_key: str = "day0_runner",
    override_model_pk: str = "",
) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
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

    for rk in (role_key, "day0_runner"):
        role = conn.execute(
            "SELECT primary_model_id, fallback_model_id FROM agent_role_bindings WHERE role_key = ?",
            (rk,),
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


def resolve_day0_ai_model(conn, override_model_pk: str = "") -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
    return resolve_role_ai_model(conn, "day0_runner", override_model_pk)


def _read_reference_excerpt(backend: str) -> str:
    root = get_builtin_root() / "XEngine" / "worker" / "xengine_worker"
    parts: list[str] = [
        "# --- XEngine Real StepRunner Contract (MUST FOLLOW EXACTLY, DO NOT import non-existent xengine_worker.core) ---\n"
        "# instantiate_step_runner calls: RunnerClass(model_dir=Path, rank=int, bridge=ShmBridge, dist_init_file=str,\n"
        "#   allreduce_name=str, allreduce_blocks=int, allreduce_threads=int, num_kv_pages=int, runtime_config=WorkerRuntimeConfig)\n"
        "# Required attributes: self.device (torch.device), self.calibrated_kv_pages (int), self.calibrated_swa_pages (int)\n"
        "# Required methods:\n"
        "#   def launch(self, plan: StepPlanView, header: StepHeader) -> Any\n"
        "#   def finish(self, step: Any) -> tuple[list[SeqResult], int]\n"
        "#   def execute(self, plan: StepPlanView, header: StepHeader) -> tuple[list[SeqResult], int]\n"
        "#   def close(self, *, abort: bool = False) -> None\n"
        "# Types live in: from xengine_worker.shm_bridge import SeqResult, StepHeader, StepPlanView\n"
    ]
    cap_file = root / "capabilities.py"
    if cap_file.is_file():
        try:
            lines = cap_file.read_text(encoding="utf-8", errors="ignore").splitlines()
            parts.append("# --- capabilities.py (excerpt) ---\n" + "\n".join(lines[28:78]))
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
                parts.append(f"# --- models/{cf.name} (first 55 lines) ---\n" + "\n".join(lines[:55]))
                break
            except Exception:
                continue
    return "\n\n".join(parts)


def _extract_diag_from_task(task: dict[str, Any], weight: dict[str, Any] | None, machine: dict[str, Any] | None) -> dict[str, Any]:
    log = task.get("log_text") or ""
    meta: dict[str, Any] = {}
    if weight and weight.get("metadata_json"):
        try:
            meta = json.loads(weight["metadata_json"])
        except Exception:
            meta = {}
    m_type = re.search(r"model_type='([^']+)'", log) or re.search(r"model_type=([a-zA-Z0-9_.-]+)", log)
    backend_m = re.search(r"backend='([^']+)'", log) or re.search(r"backend=([a-zA-Z0-9_.-]+)", log)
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


def _format_negative_round_metrics(
    conn: sqlite3.Connection,
    rd: dict[str, Any],
    camp_row: dict[str, Any],
) -> tuple[str, str]:
    """Return (metrics_comparison_line, regression_diagnostic_note) for a negative-sample round."""
    from .campaigns import extract_receipt_metrics

    rcp_id = (rd.get("receipt_id") or "").strip()
    rcp_row = conn.execute("SELECT * FROM receipts WHERE id = ?", (rcp_id,)).fetchone() if rcp_id else None
    rcp_d = dict(rcp_row) if rcp_row else None

    cur_m: dict[str, Any] = {}
    if rcp_d:
        cur_m = extract_receipt_metrics(rcp_d)
    if not cur_m and rd.get("metrics_snapshot_json"):
        try:
            snap = json.loads(rd["metrics_snapshot_json"] or "{}")
            if isinstance(snap, dict):
                cur_m = snap
        except Exception:
            cur_m = {}

    if not cur_m:
        return "", ""

    # Pick reference baseline to compare against (prefer receipt's incumbent, then campaign best, then campaign baseline)
    ref_rcp_id = ""
    if rcp_d and (rcp_d.get("incumbent_receipt_id") or "").strip() and rcp_d["incumbent_receipt_id"] != rcp_id:
        ref_rcp_id = str(rcp_d["incumbent_receipt_id"]).strip()
    elif (camp_row.get("best_receipt_id") or "").strip() and camp_row["best_receipt_id"] != rcp_id:
        ref_rcp_id = str(camp_row["best_receipt_id"]).strip()
    elif (camp_row.get("baseline_receipt_id") or "").strip() and camp_row["baseline_receipt_id"] != rcp_id:
        ref_rcp_id = str(camp_row["baseline_receipt_id"]).strip()

    ref_m: dict[str, Any] = {}
    if ref_rcp_id:
        ref_row = conn.execute("SELECT * FROM receipts WHERE id = ?", (ref_rcp_id,)).fetchone()
        if ref_row:
            ref_m = extract_receipt_metrics(dict(ref_row))

    def _fmt_pair(label: str, key: str, unit: str, higher_better: bool) -> str:
        cv = cur_m.get(key)
        if cv is None:
            return ""
        cv_f = float(cv)
        rv = ref_m.get(key)
        if rv is not None and float(rv) > 0:
            rv_f = float(rv)
            pct = (cv_f - rv_f) / rv_f * 100.0
            sign = "+" if pct >= 0 else ""
            bad = (pct < -1.0) if higher_better else (pct > 1.0)
            mark = " [劣化]" if bad else ""
            return f"{label} {rv_f:.2f}→{cv_f:.2f}{unit} ({sign}{pct:.1f}%{mark})"
        return f"{label} {cv_f:.2f}{unit}"

    parts = [
        _fmt_pair("TTFT", "ttftMs", "ms", higher_better=False),
        _fmt_pair("TPOT", "tpotMs", "ms", higher_better=False),
        _fmt_pair("整机吞吐", "throughputTps", " tok/s", higher_better=True),
    ]
    if rcp_d and rcp_d.get("weighted_tps_gain_pct") is not None:
        g = float(rcp_d["weighted_tps_gain_pct"])
        parts.append(f"Evalith 综合增益 {'+' if g >= 0 else ''}{g:.1f}%")
    if cur_m.get("apcHitRate") is not None:
        parts.append(f"APC 命中率 {float(cur_m['apcHitRate']) * 100.0:.1f}%")
    parts = [p for p in parts if p]
    if not parts:
        return "", ""

    ref_tag = f"（vs 对比基线 {ref_rcp_id}）" if ref_rcp_id else ""
    metrics_line = f"  - 实测指标{ref_tag}：{' | '.join(parts)}"

    diag_note = ""
    cur_tpot = cur_m.get("tpotMs")
    ref_tpot = ref_m.get("tpotMs")
    cur_ttft = cur_m.get("ttftMs")
    ref_ttft = ref_m.get("ttftMs")
    cur_tps = cur_m.get("throughputTps")
    ref_tps = ref_m.get("throughputTps")
    tpot_improved = bool(cur_tpot is not None and ref_tpot is not None and float(cur_tpot) < float(ref_tpot) * 0.95)
    ttft_regressed = bool(cur_ttft is not None and ref_ttft is not None and float(cur_ttft) > float(ref_ttft) * 1.15)
    tps_regressed = bool(cur_tps is not None and ref_tps is not None and float(cur_tps) < float(ref_tps) * 0.95)
    if tpot_improved and (ttft_regressed or tps_regressed):
        diag_note = (
            "  - ⚠️ 退化根因警示：该轮虽压低了单步 Decode TPOT，但导致 Prefill TTFT 显著暴涨或整机吞吐大幅回落。"
            "本轮优化严禁以破坏 Prefill 速度、APC 前缀缓存命中率或整体吞吐为代价换取单点 TPOT 下降！"
        )
    elif ttft_regressed or tps_regressed:
        diag_note = "  - ⚠️ 退化根因警示：该轮导致关键端到端指标（TTFT 或整机吞吐）较已晋级基线倒退，严禁复用其劣化实现。"
    return metrics_line, diag_note


def _summarize_negative_round_diff(
    conn: sqlite3.Connection,
    round_id: str,
    max_diff_chars: int = 2400,
) -> list[str]:
    """Extract the code version, changed files, and condensed git diff of a reverted/rejected round."""
    if not round_id:
        return []
    t_rows = conn.execute(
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
        (round_id,),
    ).fetchone()
    if not t_rows:
        return []
    ver_id = str(t_rows["xengine_version_id"]).strip()
    if not ver_id.startswith(("ver-opt-", "ver-fork-", "ver-day0-")):
        return []

    try:
        from .git_lineage import get_version_lineage_diff
        diff_info = get_version_lineage_diff(conn, ver_id, max_diff_chars=18000)
    except Exception:
        return []

    v = diff_info.get("version") or {}
    bv = diff_info.get("baseVersion") or {}
    st = diff_info.get("statSummary") or {}
    files = diff_info.get("files") or []
    raw_diff = (diff_info.get("diffText") or "").strip()

    out: list[str] = []
    sha_s = (v.get("git_head_sha") or "")[:8]
    base_s = f"基于 {bv.get('id')} ({(bv.get('git_head_sha') or '')[:8]})" if bv.get("id") else ""
    stat_s = f"改动 {st.get('filesChanged', len(files))} 个文件 (+{st.get('additions', 0)}/-{st.get('deletions', 0)})" if files else ""
    header_parts = [p for p in [f"{ver_id} @ {sha_s}" if sha_s else ver_id, base_s, stat_s] if p]
    out.append(f"  - 关联退化代码版本：{' · '.join(header_parts)}")

    if files:
        file_bits = [f"`{f['path']}` (+{f.get('additions', 0)}/-{f.get('deletions', 0)})" for f in files[:6]]
        out.append(f"  - 退化版本改动文件：{', '.join(file_bits)}")

    if raw_diff and not raw_diff.startswith("#"):
        # Prioritize file headers, hunk headers (function signatures), and added/removed lines
        condensed: list[str] = []
        used = 0
        for ln in raw_diff.splitlines():
            if ln.startswith(("diff --git ", "+++ ", "--- ", "@@ ")) or (
                ln.startswith(("+", "-")) and not ln.startswith(("+++", "---"))
            ):
                clipped = ln[:180]
                if used + len(clipped) + 1 > max_diff_chars:
                    condensed.append("... [更多退化 Diff 已截断，严禁重复上述劣化改法] ...")
                    break
                condensed.append(clipped)
                used += len(clipped) + 1
        if condensed:
            out.append("  - 退化代码改动摘要（反面参考，请仔细分析其导致退化的机制并规避）：")
            out.append("```diff")
            out.extend(condensed)
            out.append("```")
    return out


def build_campaign_negative_memory_block(
    conn=None,
    campaign_id: str = "",
    machine_name: str = "",
    reference_round_ids: list[str] | None = None,
) -> str:
    """Query reverted/rejected rounds (with real metrics delta & Git diff) and unresolved issues for a campaign (F3.4).

    - When `reference_round_ids` is `None`: automatically selects all `reverted_dead_end` and `rejected` rounds.
    - When `reference_round_ids` is a list: uses the explicitly selected rounds (empty list disables round injection).
    """
    cid = (campaign_id or "").strip()
    if not cid:
        return ""
    close_after = conn is None
    if conn is None:
        conn = get_conn()
    try:
        camp_row_raw = conn.execute(
            "SELECT id, name, baseline_receipt_id, best_receipt_id, xengine_version_id FROM optimization_campaigns WHERE id = ?",
            (cid,),
        ).fetchone()
        if not camp_row_raw:
            return ""
        camp_row = dict(camp_row_raw)

        if reference_round_ids is None:
            dead_end_rows = conn.execute(
                """
                SELECT id, round_no, ladder_level, title, hypothesis, decision, dead_end_reason, receipt_id, metrics_snapshot_json
                FROM campaign_rounds
                WHERE campaign_id = ?
                  AND (
                    decision = 'reverted_dead_end'
                    OR (decision = 'rejected' AND (COALESCE(receipt_id, '') != '' OR COALESCE(dead_end_reason, '') != ''))
                  )
                ORDER BY round_no ASC, created_at ASC
                """,
                (cid,),
            ).fetchall()
        elif len(reference_round_ids) == 0:
            dead_end_rows = []
        else:
            clean_ids = [str(x).strip() for x in reference_round_ids if str(x).strip()]
            if clean_ids:
                ph = ",".join("?" for _ in clean_ids)
                dead_end_rows = conn.execute(
                    f"""
                    SELECT id, round_no, ladder_level, title, hypothesis, decision, dead_end_reason, receipt_id, metrics_snapshot_json
                    FROM campaign_rounds
                    WHERE campaign_id = ? AND id IN ({ph})
                    ORDER BY round_no ASC, created_at ASC
                    """,
                    (cid, *clean_ids),
                ).fetchall()
            else:
                dead_end_rows = []

        camp_receipt_ids: set[str] = set()
        for rid_col in (camp_row["baseline_receipt_id"], camp_row["best_receipt_id"]):
            if rid_col:
                camp_receipt_ids.add(str(rid_col).strip())
        for rr in conn.execute("SELECT receipt_id FROM campaign_rounds WHERE campaign_id = ? AND receipt_id != ''", (cid,)).fetchall():
            camp_receipt_ids.add(str(rr["receipt_id"]).strip())
        for tr in conn.execute(
            "SELECT result_receipt_id, baseline_receipt_id FROM pipeline_tasks WHERE campaign_id = ?",
            (cid,),
        ).fetchall():
            if tr["result_receipt_id"]:
                camp_receipt_ids.add(str(tr["result_receipt_id"]).strip())
            if tr["baseline_receipt_id"]:
                camp_receipt_ids.add(str(tr["baseline_receipt_id"]).strip())
        for rcp in conn.execute("SELECT id FROM receipts WHERE campaign_id = ?", (cid,)).fetchall():
            camp_receipt_ids.add(str(rcp["id"]).strip())
        camp_receipt_ids.discard("")

        open_issues: list[dict[str, Any]] = []
        for iss in conn.execute(
            "SELECT * FROM issues WHERE status NOT IN ('resolved', 'wontfix') ORDER BY date DESC, created_at DESC"
        ).fetchall():
            iss_d = dict(iss)
            rcp_ref = (iss_d.get("receipt_id") or "").strip()
            tags_str = iss_d.get("tags_json") or ""
            title_str = iss_d.get("title") or ""
            sum_str = iss_d.get("summary") or ""
            srv_str = (iss_d.get("server") or "").strip()
            if (
                (rcp_ref and rcp_ref in camp_receipt_ids)
                or (cid in tags_str)
                or (cid in title_str or cid in sum_str)
                or (machine_name and srv_str == machine_name and not rcp_ref)
            ):
                open_issues.append(iss_d)

        if not dead_end_rows and not open_issues:
            return ""

        lines: list[str] = [
            "### 【历史退化方案与待决问题负样本硬约束（严禁重复踏入同一劣化路径）】",
            f"当前任务归属优化项目「{camp_row['name']}」({cid})。以下为已实测证伪的性能退化/回滚记录及未解决缺陷（附实测指标对比与退化版本代码改动摘要），生成代码或调优策略时**严禁重复采用相同劣化路径**：",
        ]
        if dead_end_rows:
            lines.append("#### 1. 历史性能退化、无效回滚与人工验收退回轮次（reverted_dead_end / rejected）")
            per_round_diff_budget = max(1200, min(2600, 5200 // max(1, len(dead_end_rows))))
            for rd_raw in dead_end_rows:
                rd = dict(rd_raw)
                r_no = rd["round_no"]
                lvl = (rd.get("ladder_level") or "").strip()
                lvl_tag = f" · {lvl}" if lvl else ""
                dec_tag = " · 验收退回" if rd.get("decision") == "rejected" else (" · 无效回滚" if rd.get("decision") == "reverted_dead_end" else " · 人工指定反面参考")
                title = (rd.get("title") or "未命名轮次").strip()
                hyp = (rd.get("hypothesis") or "未记录").strip()
                reason = (rd.get("dead_end_reason") or "实测门控未通过或性能劣化，已执行回滚").strip()
                lines.append(f"- **[第 {r_no} 轮{lvl_tag}{dec_tag}]** 标题：{title} | 原假设：{hyp} | 退回/无效原因：{reason}")
                metrics_ln, diag_ln = _format_negative_round_metrics(conn, rd, camp_row)
                if metrics_ln:
                    lines.append(metrics_ln)
                if diag_ln:
                    lines.append(diag_ln)
                diff_lines = _summarize_negative_round_diff(conn, str(rd.get("id") or ""), max_diff_chars=per_round_diff_budget)
                if diff_lines:
                    lines.extend(diff_lines)
        if open_issues:
            lines.append("#### 2. 关联未解决问题单（Open / In-Progress Issues）")
            for iss_d in open_issues[:12]:
                summary = (iss_d.get("summary") or "").strip()
                sum_seg = f" | 现象摘要：{summary[:220]}" if summary else ""
                lines.append(f"- [{iss_d['id']} · {iss_d['status']}] {iss_d['title']}{sum_seg}")
        return "\n".join(lines)
    finally:
        if close_after:
            conn.close()


DEFAULT_OPT_ROUND_SYSTEM_PROMPT = """你是一位精通 XEngine 推理引擎架构（SM120 / Ascend / DCU / Sail）与 GPU/NPU 底层性能优化的资深推理系统工程师。
当前目标工作区中**已经包含可正常运行的模型 StepRunner**，你的职责是在**不破坏数值精度、接口契约与 APC 前缀缓存语义**的前提下，围绕本轮优化主题与实测瓶颈对现有源码实施有界性能优化。

请严格遵守以下工程规范：
1. 先用工具读取现有 StepRunner 与相关模块源码，定位真实热点（如 52 层 Eager Python 调度发射开销、未捕获 CUDA Graph、逐层小算子读写、KV 分页访存或量化 GEMM 调度参数）。
2. 增量修改现有文件，严禁删除 `capabilities.py` / `models/__init__.py` 中已有的架构注册，严禁使用占位符或破坏 `launch / finish / execute / close` 契约。
3. 若引入 CUDA Graph 或融合算子，必须妥善处理动态 batch / prefill vs decode 分支（例如对固定 batch Decode 捕获 CUDA Graph，Prefill 或未命中形状安全回退 Eager）。
4. 必须通过 `xforge_run_container_python` 在真实 GPU 容器中实测对比修改前后的 greedy top-1/logits 一致性与单步耗时，最后调用 `xforge_verify_ladder(level='L2')` 确保 L0+L1+L2 真机门控全部通过（退出后平台将自动拉起受管沙箱运行 Evalith 端到端对比基线）。"""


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

    launch_cfg: dict[str, Any] = {}
    if task.get("launch_config_json"):
        try:
            launch_cfg = json.loads(task["launch_config_json"])
        except Exception:
            launch_cfg = {}

    camp_d: dict[str, Any] | None = None
    round_d: dict[str, Any] | None = None
    conn_ctx = get_conn()
    try:
        if (task.get("campaign_id") or "").strip():
            cr = conn_ctx.execute("SELECT * FROM optimization_campaigns WHERE id = ?", (task["campaign_id"],)).fetchone()
            if cr:
                camp_d = dict(cr)
        if (task.get("round_id") or "").strip():
            rr = conn_ctx.execute("SELECT * FROM campaign_rounds WHERE id = ?", (task["round_id"],)).fetchone()
            if rr:
                round_d = dict(rr)
    finally:
        conn_ctx.close()

    is_opt_round = (
        bool(d.get("is_opt_round"))
        or (task.get("task_mode") in ("iteration_smoke", "candidate_verify"))
        or bool(round_d and int(round_d.get("round_no") or 1) >= 2 and round_d.get("round_type") != "day0_bringup")
    )

    tpl = template or get_day0_prompt_template()
    backend = d["backend"]
    model_type = d["model_type"]
    slug = _slugify(model_type)
    suggested_file = f"worker/xengine_worker/models/{slug}_{_slugify(backend)}.py"
    suggested_class = str(d.get("runner_class") or "") or _camel_case(f"{slug}_{backend}", "StepRunner")

    prev_summary = "（首次尝试，无历史记录）"
    if previous_run:
        prev_summary = (
            f"上一次为第 {previous_run.get('attempt_no')} 次尝试（状态={previous_run.get('status')}，"
            f"模型={previous_run.get('ai_model_label') or '未知'}）：\n"
            f"- 校验结论：{previous_run.get('validation_summary') or previous_run.get('error_message') or '未通过'}\n"
        )
        if previous_run.get("validation_log"):
            prev_summary += f"- 校验日志片段：\n```\n{str(previous_run['validation_log'])[-1200:]}\n```\n"

    eff_feedback = (user_feedback or "").strip() or str(launch_cfg.get("agent_instruction") or "").strip()
    fb_block = f"用户本轮补充要求：\n{eff_feedback}" if eff_feedback else "（无额外人工补充指令，请按本轮工程主题与假设执行优化）"

    neg_ref_ids: list[str] | None = None
    if "negative_reference_round_ids" in launch_cfg and isinstance(launch_cfg.get("negative_reference_round_ids"), list):
        neg_ref_ids = [str(x).strip() for x in launch_cfg["negative_reference_round_ids"] if str(x).strip()]

    if is_opt_round:
        rf: dict[str, Any] = {}
        if camp_d and camp_d.get("roofline_json"):
            try:
                rf = json.loads(camp_d["roofline_json"])
            except Exception:
                rf = {}
        dec = rf.get("decodeRoofline") or {}
        pre = rf.get("prefillRoofline") or {}
        r_no = int((round_d or {}).get("round_no") or 2)
        r_lvl = ((round_d or {}).get("ladder_level") or "").strip() or "综合调优"
        r_title = ((round_d or {}).get("title") or task.get("name") or f"第 {r_no} 轮性能优化").strip()
        r_hyp = ((round_d or {}).get("hypothesis") or "识别并消除当前单步 Decode / Prefill 瓶颈，压降 TPOT / TTFT").strip()
        neg_memory = build_campaign_negative_memory_block(
            campaign_id=str(task.get("campaign_id") or ""),
            machine_name=str((machine or {}).get("name") or ""),
            reference_round_ids=neg_ref_ids,
        )
        eff_incumbent_ref = (
            task.get("baseline_receipt_id")
            or (camp_d or {}).get("best_receipt_id")
            or (camp_d or {}).get("baseline_receipt_id")
            or "未绑定"
        )
        opt_user_prompt = (
            f"当前任务为优化项目「{(camp_d or {}).get('name') or task.get('name')}」的 **第 {r_no} 轮性能优化**（目标工作区内已有通过验证的 `{suggested_class}`，无需从零重写架构）。\n\n"
            f"### 1. 目标环境与现有 Runner\n"
            f"- 模型名称：{(weight or {}).get('name') or task.get('name') or model_type}\n"
            f"- 模型路径：{(weight or {}).get('path') or '/model'}\n"
            f"- 目标后端 (backend)：{backend}\n"
            f"- 模型架构标识 (model_type)：{model_type}\n"
            f"- 权重量化/精度 (precision)：{d.get('precision') or 'bf16'}\n"
            f"- 部署卡数 (world_size / TP)：{d.get('world_size') or 1}\n"
            f"- 当前代码起点 XEngine 版本：{task.get('xengine_version_id') or (camp_d or {}).get('xengine_version_id') or '默认版本'}\n"
            f"- 现有 Runner 文件路径（优先探查）：{suggested_file}\n"
            f"- 现有 Runner 类名：{suggested_class}\n\n"
            f"### 2. 本轮优化主题与工程假设\n"
            f"- 所属轮次：第 {r_no} 轮（演化梯度：{r_lvl}）\n"
            f"- 本轮工程主题：{r_title}\n"
            f"- 工程假设与归因：{r_hyp}\n"
            f"- {fb_block}\n\n"
            f"### 3. 当前实测基线与硬件物理极限标尺\n"
            f"- 本轮对比基线报告 ID：{eff_incumbent_ref}\n"
            f"- 当前最佳 Decode TPOT：{dec.get('currentTpotMs') if dec.get('currentTpotMs') is not None else '待测'} ms"
            f"（硬件实用极限：{dec.get('practicalTpotMs') or '—'} ms，当前带宽利用率 MBU：{dec.get('mbuPct') if dec.get('mbuPct') is not None else '—'}%）\n"
            f"- 当前最佳 Prefill TTFT：{pre.get('currentTtftMs') if pre.get('currentTtftMs') is not None else '待测'} ms"
            f"（硬件实用极限：{pre.get('practicalTtftMs') or '—'} ms）\n"
            f"- 优化硬底线：本轮改动必须在**不劣化 Prefill TTFT、APC 前缀缓存命中率与整机吞吐**的前提下推进优化，必须同时关注 Prefill 与 Decode 端到端收益。\n\n"
            f"### 4. 前次尝试记录\n{prev_summary}\n"
        )
        if neg_memory:
            opt_user_prompt = f"{opt_user_prompt}\n{neg_memory}"
        return DEFAULT_OPT_ROUND_SYSTEM_PROMPT, opt_user_prompt, d

    fb_day0 = f"用户本轮补充要求：\n{eff_feedback}" if eff_feedback else "（无额外人工反馈）"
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
        "{{model_config_json}}": json.dumps(d.get("model_config") or {}, ensure_ascii=False, indent=2)[:2500],
        "{{reference_excerpt}}": _read_reference_excerpt(backend)[:2800],
        "{{previous_attempt_summary}}": prev_summary,
        "{{user_feedback}}": fb_day0,
    }
    user_prompt = tpl["user_prompt_template"]
    for k, v in replacements.items():
        user_prompt = user_prompt.replace(k, v)

    neg_memory = build_campaign_negative_memory_block(
        campaign_id=str(task.get("campaign_id") or ""),
        machine_name=str((machine or {}).get("name") or ""),
        reference_round_ids=neg_ref_ids,
    )
    if neg_memory:
        user_prompt = f"{user_prompt}\n\n{neg_memory}"

    return tpl["system_prompt"], user_prompt, d


def call_llm_sync(
    provider: dict[str, Any],
    model: dict[str, Any],
    system_prompt: str,
    user_prompt: str,
    max_tokens: int = 16384,
) -> tuple[bool, str, str]:
    """Call configured AI provider (OpenAI-compatible / Anthropic / Gemini / local_xengine)."""
    ptype = provider.get("provider_type", "openai_compatible")
    base_url = (provider.get("base_url") or "").rstrip("/")
    api_key = provider.get("api_key") or ""
    proxy_url = (provider.get("proxy_url") or "").strip()
    timeout_s = max(float(provider.get("timeout_s") or 60), 240.0)
    model_id = model["model_id"]

    if not base_url:
        return False, "", "AI Provider Base URL 为空"

    client_kwargs: dict[str, Any] = {"timeout": timeout_s}
    if proxy_url:
        client_kwargs["proxy"] = proxy_url

    def _invoke(tok_limit: int, extra_nudge: str = "") -> tuple[bool, str, str, str]:
        up = f"{user_prompt}\n\n{extra_nudge}" if extra_nudge else user_prompt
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
                        "max_tokens": min(tok_limit, 8192),
                        "system": system_prompt,
                        "messages": [{"role": "user", "content": up}],
                    },
                )
            elif ptype == "gemini":
                url = f"{base_url}/models/{model_id}:generateContent" + (f"?key={api_key}" if api_key else "")
                resp = client.post(
                    url,
                    headers={"Content-Type": "application/json"},
                    json={
                        "systemInstruction": {"parts": [{"text": system_prompt}]},
                        "contents": [{"role": "user", "parts": [{"text": up}]}],
                        "generationConfig": {"temperature": 0.2, "maxOutputTokens": tok_limit},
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
                            {"role": "user", "content": up},
                        ],
                        "temperature": 0.2,
                        "max_tokens": tok_limit,
                    },
                )

        if resp.status_code >= 400:
            return False, "", f"HTTP {resp.status_code}: {resp.text[:320]}", ""

        data = resp.json()
        text = ""
        reasoning = ""
        finish_reason = ""
        if "choices" in data and data["choices"]:
            ch0 = data["choices"][0]
            finish_reason = str(ch0.get("finish_reason") or "")
            msg = ch0.get("message") or {}
            text = str(msg.get("content") or "")
            reasoning = str(msg.get("reasoning_content") or "")
        elif "content" in data and isinstance(data["content"], list):
            text = "\n".join(str(b.get("text") or "") for b in data["content"] if b.get("type") == "text")
        elif "candidates" in data and data["candidates"]:
            parts = (data["candidates"][0].get("content") or {}).get("parts") or []
            text = "\n".join(str(p.get("text") or "") for p in parts)

        if text.strip():
            return True, text, "", finish_reason
        if reasoning.strip():
            return False, reasoning, f"思考过程耗尽 max_tokens={tok_limit} (finish_reason={finish_reason})，未输出最终正文", finish_reason
        return False, "", f"AI 模型返回内容为空 (finish_reason={finish_reason or 'unknown'})", finish_reason

    try:
        ok, text, err, fin = _invoke(max_tokens)
        if ok:
            return True, text, ""
        # Auto-retry once with larger token budget & concise-reasoning nudge when reasoning exhausts max_tokens
        if fin == "length" or "耗尽 max_tokens" in err:
            retry_tokens = min(max(max_tokens * 2, 16384), 32768)
            ok2, text2, err2, _ = _invoke(
                retry_tokens,
                extra_nudge="【重要】请大幅精简内部思考过程，立即直接输出最终结果与代码，不要冗长推演。",
            )
            if ok2:
                return True, text2, ""
            return False, "", err2 or err
        return False, "", err
    except Exception as exc:
        return False, "", f"调用 AI 模型失败：{exc}"


def parse_generated_artifacts(raw_text: str, backend: str, model_type: str) -> tuple[list[dict[str, str]], str]:
    files: list[dict[str, str]] = []
    for m in re.finditer(r"===FILE:\s*([^\n=]+?)\s*===\s*\n(.*?)===END_FILE===", raw_text, re.S):
        rel = m.group(1).strip().lstrip("/")
        code = m.group(2).strip()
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
    protected_files = {
        "worker/xengine_worker/models/__init__.py",
        "worker/xengine_worker/capabilities.py",
    }
    for fobj in files:
        rel = fobj["path"]
        if rel in protected_files:
            logs.append(f"[PROTECTED SKIP] 跳过 AI 对核心文件 {rel} 的整文件覆写（由平台增量安全注入维护）")
            continue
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

    # Patch capabilities.py cleanly from a preserved .orig backup so retries never duplicate entries
    runner_cls_name = ""
    if cap_entry and "BackendCapability(" in cap_entry:
        m_rcls = re.search(r'runner_class\s*=\s*["\']([A-Za-z0-9_]+)["\']', cap_entry)
        if m_rcls:
            runner_cls_name = m_rcls.group(1)
        cap_path = f"{xengine_dir}/worker/xengine_worker/capabilities.py"
        b64_cap = base64.b64encode(cap_entry.encode("utf-8")).decode("ascii")
        patch_script = (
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
        ok_p, out_p, err_p = _run_remote(machine, f"python3 -c {shlex.quote(patch_script)}", timeout_s=15)
        if ok_p:
            logs.append(f"[PATCHED] {cap_path}")
            written_py.append(cap_path)
        else:
            logs.append(f"[PATCH WARN] capabilities.py 自动注入失败：{err_p or out_p}")

    # Patch models/__init__.py __getattr__ so instantiate_step_runner can import the generated Runner class
    model_py_files = [
        f for f in files
        if f["path"].startswith("worker/xengine_worker/models/")
        and f["path"].endswith(".py")
        and f["path"] != "worker/xengine_worker/models/__init__.py"
    ]
    if runner_cls_name and model_py_files:
        mod_stem = Path(model_py_files[0]["path"]).stem
        init_path = f"{xengine_dir}/worker/xengine_worker/models/__init__.py"
        init_patch = (
            "import pathlib, re; "
            f"p=pathlib.Path({init_path!r}); "
            "orig=p.with_suffix('.py.orig'); "
            "src=orig.read_text(encoding='utf-8') if orig.is_file() else p.read_text(encoding='utf-8'); "
            "orig.is_file() or orig.write_text(src, encoding='utf-8'); "
            "m=re.search(r'(def __getattr__\\(name:\\s*str\\):\\n)', src); "
            "assert m, '__getattr__ anchor not found'; "
            f"snippet='    if name == {runner_cls_name!r}:\\n        from xengine_worker.models.{mod_stem} import {runner_cls_name}\\n        return {runner_cls_name}\\n'; "
            "p.write_text(src[:m.end()] + snippet + src[m.end():], encoding='utf-8'); "
            "print('PATCHED models/__init__.py')"
        )
        ok_ip, out_ip, err_ip = _run_remote(machine, f"python3 -c {shlex.quote(init_patch)}", timeout_s=15)
        if ok_ip:
            logs.append(f"[PATCHED] {init_path} ({runner_cls_name} -> {mod_stem})")
            written_py.append(init_path)
        else:
            logs.append(f"[PATCH WARN] models/__init__.py 自动注入失败：{err_ip or out_ip}")

    # Step A: py_compile syntax check
    if written_py:
        py_args = " ".join(shlex.quote(p) for p in written_py)
        ok_syn, out_syn, err_syn = _run_remote(machine, f"python3 -m py_compile {py_args}", timeout_s=20)
        if not ok_syn:
            logs.append(f"[PY_COMPILE FAIL] {err_syn or out_syn}")
            return True, xengine_dir, False, "Python 语法校验未通过", "\n".join(logs)
        logs.append(f"[PY_COMPILE OK] 已通过 {len(written_py)} 个 Python 文件语法校验")

    # Step B: Re-run capabilities --json + Runner class import & interface check inside base image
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
        logs.append(f"[CAPABILITIES RE-CHECK] {(raw_json or err_cap or out_cap)[:700]}")
        if raw_json:
            try:
                diag = json.loads(raw_json)
                if diag.get("ok") and diag.get("runner_class"):
                    rcls = diag.get("runner_class")
                    # Step C: Real container import + StepRunner interface verification
                    imp_code = (
                        f"import xengine_worker.models as m; "
                        f"from xengine_worker.models import instantiate_step_runner, resolve_step_runner_spec; "
                        f"cls = getattr(m, {rcls!r}); "
                        f"missing = [k for k in ('launch','finish','execute','close') if not hasattr(cls, k)]; "
                        f"assert not missing, f'Missing required StepRunner methods: {{missing}}'; "
                        f"print('IMPORT_AND_INTERFACE_OK', cls.__name__)"
                    )
                    imp_cmd = (
                        f"docker run --rm --entrypoint python3 "
                        f"-v {shlex.quote(xengine_dir + '/worker')}:/opt/xengine/worker:ro "
                        f"-e PYTHONPATH=/opt/xengine/worker "
                        f"{shlex.quote(image_uri)} -c {shlex.quote(imp_code)}"
                    )
                    ok_imp, out_imp, err_imp = _run_remote(machine, imp_cmd, timeout_s=30)
                    logs.append(f"[RUNNER IMPORT CHECK] {(out_imp or err_imp).strip()[:500]}")
                    if not ok_imp or "IMPORT_AND_INTERFACE_OK" not in out_imp:
                        return (
                            True,
                            xengine_dir,
                            False,
                            f"Runner 导入或接口校验失败（{rcls}）：{(err_imp or out_imp).strip()[-220:]}",
                            "\n".join(logs),
                        )
                    return (
                        True,
                        xengine_dir,
                        True,
                        f"语法、Runner 导入接口与 capabilities 复检全部通过（Runner={rcls}）",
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
        is_opt = (
            run_d.get("trigger_source") == "auto_opt_round"
            or task_d.get("task_mode") in ("iteration_smoke", "candidate_verify")
        )
        primary_role = "evolith_proposer" if is_opt else "day0_runner"
        arch_prov, arch_model = resolve_role_ai_model(conn, "evalith_triage", run_d.get("ai_model_pk") or "")
        coder_prov, coder_model = resolve_role_ai_model(conn, primary_role, run_d.get("ai_model_pk") or "")
        rev_prov, rev_model = resolve_role_ai_model(conn, "evolith_proposer", run_d.get("ai_model_pk") or "")
        now = utc_now()
        conn.execute(
            "UPDATE day0_runs SET status = 'running', started_at = ?, updated_at = ? WHERE id = ?",
            (now, now, run_id),
        )
        conn.commit()
    finally:
        conn.close()

    if not coder_prov or not coder_model:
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

    trace: list[dict[str, Any]] = []
    coder_label = f"{coder_model.get('display_name') or coder_model['model_id']} ({coder_prov.get('name') or ''})"
    arch_label = f"{arch_model.get('display_name') or arch_model['model_id']} ({arch_prov.get('name') or ''})" if (arch_prov and arch_model) else coder_label
    rev_label = f"{rev_model.get('display_name') or rev_model['model_id']} ({rev_prov.get('name') or ''})" if (rev_prov and rev_model) else coder_label

    # Prefer True Tool-Use ReAct Agent Runtime when target workspace is ready and provider is OpenAI-compatible
    ptype = coder_prov.get("provider_type", "openai_compatible")
    can_tool_use = bool(
        auto_apply
        and machine_d
        and (task_d.get("work_dir") or "").strip()
        and ptype in ("openai_compatible", "local_xengine", "openai", "deepseek")
    )
    if can_tool_use:
        # Resolve effective runtime config: global default -> model default -> role default -> run override
        conn_rc = get_conn()
        try:
            role_row = conn_rc.execute("SELECT runtime_config_json FROM agent_role_bindings WHERE role_key = 'day0_runner'").fetchone()
            role_cfg = role_row["runtime_config_json"] if role_row else "{}"
        finally:
            conn_rc.close()
        eff_cfg = merge_runtime_config(
            DEFAULT_RUNTIME_CONFIG,
            coder_model.get("default_runtime_config_json") if coder_model else "{}",
            role_cfg,
            run_d.get("runtime_config_json") or "{}",
        )
        use_opencode = (eff_cfg.get("executor") == "opencode") and bool(detect_opencode_binary().get("available"))
        _append_run_log(
            run_id,
            f"启动第 {run_d['attempt_no']} 次 {'OpenCode CLI' if use_opencode else '内置 Python'} Agent（模型={coder_label}，思考={eff_cfg['reasoning_effort']}，"
            f"上下文={eff_cfg['max_context_tokens'] // 1000}K，步数={'无限制' if eff_cfg['max_steps'] == 0 else eff_cfg['max_steps']}）",
        )
        runner_fn = run_opencode_day0_agent if use_opencode else run_tool_use_day0_agent
        res = runner_fn(
            run_id=run_id,
            task=task_d,
            machine=machine_d,
            weight=weight_d,
            base_image=base_image,
            provider=coder_prov,
            model=coder_model,
            backend=run_d["backend"],
            model_type=run_d["model_type"],
            precision=run_d.get("precision") or "bf16",
            world_size=int(run_d.get("world_size") or 1),
            system_prompt=run_d["system_prompt"],
            user_prompt=run_d["user_prompt"],
            runtime_config=eff_cfg,
            log_cb=lambda m: _append_run_log(run_id, m),
        )
        _finalize_tool_use_run(run_id, run_d, res)
        return

    _append_run_log(
        run_id,
        f"启动第 {run_d['attempt_no']} 次多 Agent Day-0 协同编写（Architect={arch_label} → Coder={coder_label} → Reviewer={rev_label}）",
    )

    # ── Stage 1: Architect Agent ──
    blueprint = ""
    if arch_prov and arch_model:
        step_arch = {
            "agent": "architect",
            "title": "Agent 1 · 架构分析 Agent",
            "model": arch_label,
            "status": "running",
            "elapsed_s": 0.0,
            "summary": "正在分析模型 config.json、精度与 XEngine 能力矩阵约束…",
        }
        trace.append(step_arch)
        _save_agent_trace(run_id, trace)
        _append_run_log(run_id, f"[Agent 1 · Architect] 开始分析 {run_d['model_type']} ({run_d['backend']}, precision={run_d['precision']})…")
        t0 = time.perf_counter()
        ok_a, txt_a, err_a = call_llm_sync(
            provider=arch_prov,
            model=arch_model,
            system_prompt=ARCHITECT_SYSTEM_PROMPT,
            user_prompt=run_d["user_prompt"][:7000] + "\n\n请直接输出精炼的架构蓝图（不要冗长思考）。",
            max_tokens=6144,
        )
        step_arch["elapsed_s"] = round(time.perf_counter() - t0, 1)
        if ok_a:
            blueprint = txt_a.strip()
            step_arch["status"] = "completed"
            step_arch["summary"] = blueprint[:600]
            _append_run_log(run_id, f"[Agent 1 · Architect] 架构蓝图完成 ({step_arch['elapsed_s']}s，{len(blueprint)} 字符)")
        else:
            step_arch["status"] = "warning"
            step_arch["summary"] = f"架构分析跳过（{err_a}），直接进入编写阶段"
            _append_run_log(run_id, f"[Agent 1 · Architect WARN] {err_a}")
        _save_agent_trace(run_id, trace)

    # ── Stage 2 & 3: Coder Agent <-> Reviewer/Verifier Agent (Auto Surgical Repair Loop) ──
    repair_instruction = ""
    final_raw_text = ""
    final_files: list[dict[str, str]] = []
    applied = False
    apply_dir = ""
    val_ok: bool | None = None
    val_summary = "未执行校验"
    val_log = ""

    max_loops = (1 + MAX_AUTO_REPAIR_ROUNDS) if auto_apply else 1
    for loop_idx in range(1, max_loops + 1):
        # Agent 2: Coder
        step_coder = {
            "agent": "coder",
            "title": f"Agent 2 · 代码编写 Agent（第 {loop_idx} 轮）",
            "model": coder_label,
            "status": "running",
            "elapsed_s": 0.0,
            "summary": "正在生成 StepRunner 源码与 BackendCapability 注册项…" if loop_idx == 1 else "正在根据 Reviewer 诊断执行自动修复…",
        }
        trace.append(step_coder)
        _save_agent_trace(run_id, trace)
        _append_run_log(run_id, f"[Agent 2 · Coder #{loop_idx}] 调用 {coder_label} 生成 StepRunner 代码…")

        coder_prompt = run_d["user_prompt"]
        if blueprint:
            coder_prompt += f"\n\n### Architect Agent 架构蓝图\n{blueprint}\n"
        if repair_instruction:
            coder_prompt += (
                f"\n\n### Reviewer Agent 自动修复指令（第 {loop_idx - 1} 轮校验未通过，请严格按此修正）\n"
                f"{repair_instruction}\n"
                f"上轮校验日志：\n```\n{val_log[-1500:]}\n```\n"
            )

        t1 = time.perf_counter()
        ok_c, raw_text, err_c = call_llm_sync(
            provider=coder_prov,
            model=coder_model,
            system_prompt=run_d["system_prompt"],
            user_prompt=coder_prompt + "\n\n【重要】请精简思考过程，直接输出完整的 ===FILE:...=== 与 ===CAPABILITY_ENTRY=== 代码块。",
            max_tokens=16384,
        )
        step_coder["elapsed_s"] = round(time.perf_counter() - t1, 1)
        if not ok_c:
            step_coder["status"] = "failed"
            step_coder["summary"] = f"AI 调用失败：{err_c}"
            _save_agent_trace(run_id, trace)
            _append_run_log(run_id, f"[Agent 2 · Coder #{loop_idx}] 调用失败 ({step_coder['elapsed_s']}s)：{err_c}")
            _append_task_log_note(run_d["task_id"], f"[Day-0 多Agent #{run_d['attempt_no']}] Coder 调用失败：{err_c}")
            conn = get_conn()
            try:
                conn.execute(
                    "UPDATE day0_runs SET status = 'failed', error_message = ?, finished_at = ?, updated_at = ? WHERE id = ?",
                    (err_c, utc_now(), utc_now(), run_id),
                )
                conn.commit()
            finally:
                conn.close()
            return

        final_raw_text = raw_text
        files, cap_entry = parse_generated_artifacts(raw_text, run_d["backend"], run_d["model_type"])
        if cap_entry:
            files.append({"path": "worker/xengine_worker/capabilities.patch.py", "content": cap_entry + "\n"})
        final_files = files

        if not files:
            step_coder["status"] = "failed"
            step_coder["summary"] = "返回内容中未解析到 Python 代码块"
            _save_agent_trace(run_id, trace)
            _append_run_log(run_id, f"[Agent 2 · Coder #{loop_idx}] 未解析到代码块")
            val_ok = False
            val_summary = "AI 返回内容中未解析到 Python 代码块"
            val_log = raw_text[:800]
        else:
            step_coder["status"] = "completed"
            step_coder["summary"] = f"已生成 {len(files)} 个文件：" + ", ".join(f["path"] for f in files)
            _save_agent_trace(run_id, trace)
            _append_run_log(run_id, f"[Agent 2 · Coder #{loop_idx}] 生成完成 ({step_coder['elapsed_s']}s)：{step_coder['summary']}")

            if not auto_apply:
                val_ok = None
                val_summary = "已生成源码（未开启自动落盘校验）"
                break

            # Agent 3: Reviewer & Target-Machine Verifier
            step_rev = {
                "agent": "reviewer",
                "title": f"Agent 3 · 审查与验证 Agent（第 {loop_idx} 轮）",
                "model": rev_label,
                "status": "running",
                "elapsed_s": 0.0,
                "summary": "正在写入目标机隔离工作区并执行 py_compile + capabilities --json 复检…",
            }
            trace.append(step_rev)
            _save_agent_trace(run_id, trace)
            t2 = time.perf_counter()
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
            _append_run_log(run_id, f"[Agent 3 · Reviewer #{loop_idx}] 校验结果：{val_summary}")

            if val_ok is not False:
                step_rev["elapsed_s"] = round(time.perf_counter() - t2, 1)
                step_rev["status"] = "completed"
                step_rev["summary"] = val_summary
                _save_agent_trace(run_id, trace)
                break

            # Validation failed -> ask Reviewer LLM for Surgical Repair diagnosis if more loops remain
            if loop_idx < max_loops and rev_prov and rev_model:
                _append_run_log(run_id, f"[Agent 3 · Reviewer #{loop_idx}] 校验未通过，正在生成自动修复诊断并回传 Coder…")
                ok_r, diag_txt, err_r = call_llm_sync(
                    provider=rev_prov,
                    model=rev_model,
                    system_prompt=REVIEWER_SYSTEM_PROMPT,
                    user_prompt=(
                        f"目标：backend={run_d['backend']}, model_type={run_d['model_type']}, "
                        f"precision={run_d['precision']}, world_size={run_d['world_size']}\n"
                        f"校验结论：{val_summary}\n"
                        f"校验日志：\n```\n{val_log[-2000:]}\n```\n"
                        f"生成的 Capability Entry：\n```python\n{cap_entry}\n```\n"
                        "请精简思考，直接输出精炼的 Surgical Repair 修复指令。"
                    ),
                    max_tokens=6144,
                )
                step_rev["elapsed_s"] = round(time.perf_counter() - t2, 1)
                step_rev["status"] = "warning"
                repair_instruction = diag_txt.strip() if ok_r else f"校验失败：{val_summary}。请直接修复上述错误并确保 capabilities --json 返回 ok=True。"
                step_rev["summary"] = f"{val_summary} → 已生成修复指令并触发第 {loop_idx + 1} 轮自动修复"
                _save_agent_trace(run_id, trace)
                _append_run_log(run_id, f"[Agent 3 · Reviewer #{loop_idx}] 修复指令已下发，自动进入第 {loop_idx + 1} 轮编写")
            else:
                step_rev["elapsed_s"] = round(time.perf_counter() - t2, 1)
                step_rev["status"] = "failed"
                step_rev["summary"] = val_summary
                _save_agent_trace(run_id, trace)
                break

        if loop_idx < max_loops and not files:
            repair_instruction = "上一轮输出缺少 `===FILE: ...===` 与 `===CAPABILITY_ENTRY===` 定界符，请严格按格式输出完整 Python 代码块。"

    final_status = "completed" if val_ok is not False else "needs_retry"
    _append_task_log_note(
        run_d["task_id"],
        f"[Day-0 多Agent #{run_d['attempt_no']}] 已结束（状态={final_status}，{val_summary}）",
    )

    conn = get_conn()
    try:
        cur_d0 = conn.execute("SELECT status FROM day0_runs WHERE id = ?", (run_id,)).fetchone()
        cur_tk = conn.execute("SELECT status FROM pipeline_tasks WHERE id = ?", (run_d["task_id"],)).fetchone() if run_d.get("task_id") else None
        if (cur_d0 and cur_d0["status"] == "cancelled") or (cur_tk and cur_tk["status"] == "cancelled"):
            final_status = "cancelled"
        conn.execute(
            """
            UPDATE day0_runs
            SET status = ?, raw_response = ?, generated_files_json = ?,
                apply_dir = ?, applied = ?, validation_ok = ?,
                validation_summary = ?, validation_log = ?,
                agent_trace_json = ?,
                finished_at = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                final_status,
                final_raw_text,
                json.dumps(final_files, ensure_ascii=False),
                apply_dir,
                1 if applied else 0,
                None if val_ok is None else (1 if val_ok else 0),
                val_summary,
                val_log,
                json.dumps(trace, ensure_ascii=False),
                utc_now(),
                utc_now(),
                run_id,
            ),
        )
        conn.commit()
    finally:
        conn.close()

    _handle_day0_post_completion(
        run_id=run_id,
        run_d=run_d,
        final_status=final_status,
        val_ok=val_ok,
        val_summary=val_summary,
        current_step=len(trace),
    )


def promote_day0_run_version(run_id: str, conn=None) -> dict[str, Any]:
    """Snapshot a passing Day-0 XEngine workspace into a permanent component_version and bind campaign + task."""
    close_after = conn is None
    if conn is None:
        conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM day0_runs WHERE id = ?", (run_id,)).fetchone()
        if not row:
            raise ValueError(f"未找到 Day-0 记录：{run_id}")
        r = row_to_day0_run(row)
        apply_dir = (r.get("apply_dir") or "").strip()
        if not apply_dir:
            raise ValueError("该次 Day-0 记录尚未写入目标机工作目录，无法固化组件版本")

        task_row = conn.execute("SELECT * FROM pipeline_tasks WHERE id = ?", (r["task_id"],)).fetchone()
        task_d = dict(task_row) if task_row else {}
        machine_id = r.get("machine_id") or task_d.get("machine_id") or ""
        machine_row = conn.execute("SELECT * FROM machines WHERE id = ?", (machine_id,)).fetchone() if machine_id else None
        machine_d = dict(machine_row) if machine_row else None

        round_no = 0
        if (task_d.get("round_id") or "").strip():
            rr = conn.execute("SELECT round_no, round_type FROM campaign_rounds WHERE id = ?", (task_d["round_id"],)).fetchone()
            if rr and rr["round_type"] != "day0_bringup":
                round_no = int(rr["round_no"] or 0)
        is_opt_ver = (
            r.get("trigger_source") == "auto_opt_round"
            or task_d.get("task_mode") in ("iteration_smoke", "candidate_verify")
            or round_no >= 2
        )

        m_type = r.get("model_type") or "custom"
        attempt_idx = r.get("attempt_no") or 1
        if is_opt_ver:
            r_tag = f"R{round_no}" if round_no >= 2 else "Opt"
            ver_id = f"ver-opt-{run_id[-6:]}"
            ver_name = (
                f"XEngine 第 {round_no} 轮优化 ({m_type} · #{attempt_idx})"
                if round_no >= 2
                else f"XEngine AI 优化 ({m_type} · #{attempt_idx})"
            )
            resolved_sha = f"opt-{run_id[-8:]}"
            git_ref_val = f"opt/{r_tag.lower()}/{m_type}"
            det_ver = f"1.7.4+opt.{r_tag.lower()}.{m_type}"
        else:
            ver_id = f"ver-day0-{run_id[-6:]}"
            ver_name = (
                f"XEngine 第 {round_no} 轮 Day-0 ({m_type} · #{attempt_idx})"
                if round_no >= 1
                else f"XEngine Day-0 适配 ({m_type} · #{attempt_idx})"
            )
            resolved_sha = f"day0-{run_id[-8:]}"
            git_ref_val = f"day0/{m_type}"
            det_ver = f"1.7.4+day0.{m_type}"
        snapshot_dir = apply_dir

        # Create an immutable component snapshot outside transient /runs/<task_id> on the target machine
        if machine_d:
            work_root = get_work_root(machine_d)
            perm_dir = f"{work_root}/components/{ver_id}/XEngine"
            snap_cmd = (
                f"set -e && test -d {shlex.quote(apply_dir)} "
                f"&& rm -rf {shlex.quote(perm_dir)} && mkdir -p {shlex.quote(perm_dir)} "
                f"&& tar --exclude=__pycache__ -cf - -C {shlex.quote(apply_dir)} . | tar -xf - -C {shlex.quote(perm_dir)} "
                f"&& echo __SNAP_OK__"
            )
            ok_s, out_s, err_s = _run_remote_or_local(machine_d, snap_cmd, timeout_s=45)
            if not ok_s or "__SNAP_OK__" not in out_s:
                detail = (err_s or out_s or "快照拷贝未返回成功标记").strip()[-300:]
                raise RuntimeError(f"固化 XEngine 组件快照至 {perm_dir} 失败（源目录 {apply_dir}）：{detail}")
            snapshot_dir = perm_dir

        now = utc_now()
        val_sum = r.get("validation_summary") or "L0–L2 阶梯真机验证通过"
        notes = (
            f"由性能优化 Agent ({run_id}) 自动调优并通过真机门控：{val_sum}"
            if is_opt_ver
            else f"由 Day-0 Agent ({run_id}) 自动适配生成并通过真机门控：{val_sum}"
        )

        # Determine true parent component version before binding ver_id to task/campaign
        existing_ver = conn.execute("SELECT parent_version_id FROM component_versions WHERE id = ?", (ver_id,)).fetchone()
        parent_ver_id = (existing_ver["parent_version_id"] if existing_ver else "") or ""
        if not parent_ver_id:
            cand_parents: list[str] = []
            if task_d.get("xengine_version_id"):
                cand_parents.append(str(task_d["xengine_version_id"]).strip())
            try:
                lv_pre = json.loads(task_d.get("locked_versions_json") or "{}")
                if isinstance(lv_pre.get("xengine"), dict) and lv_pre["xengine"].get("id"):
                    cand_parents.append(str(lv_pre["xengine"]["id"]).strip())
            except Exception:
                pass
            camp_id_pre = (r.get("campaign_id") or task_d.get("campaign_id") or "").strip()
            if camp_id_pre:
                c_row = conn.execute("SELECT xengine_version_id FROM optimization_campaigns WHERE id = ?", (camp_id_pre,)).fetchone()
                if c_row and c_row["xengine_version_id"]:
                    cand_parents.append(str(c_row["xengine_version_id"]).strip())
            def_row = conn.execute(
                "SELECT id FROM component_versions WHERE component = 'xengine' AND id != ? ORDER BY is_default DESC, created_at ASC LIMIT 1",
                (ver_id,),
            ).fetchone()
            if def_row:
                cand_parents.append(str(def_row["id"]).strip())
            for cp in cand_parents:
                if cp and cp != ver_id:
                    parent_ver_id = cp
                    break

        git_branch_val = f"xforge/{git_ref_val}"
        base_ver_name = ver_name
        dup_idx = 2
        while conn.execute(
            "SELECT 1 FROM component_versions WHERE component = 'xengine' AND name = ? AND id != ?",
            (ver_name, ver_id),
        ).fetchone():
            suffix = run_id[-4:] if dup_idx == 2 else f"{run_id[-4:]}-{dup_idx}"
            ver_name = f"{base_ver_name} ({suffix})"
            dup_idx += 1

        conn.execute(
            """
            INSERT INTO component_versions
            (id, component, name, repo_url, git_ref, resolved_sha, resolved_at, is_default, notes,
             source_type, artifact_path, artifact_machine_id, detected_version,
             parent_version_id, git_branch, lineage_status,
             verify_status, verify_detail, verified_at, created_at, updated_at)
            VALUES (?, 'xengine', ?, '', ?, ?, ?, 0, ?, 'remote_path', ?, ?, ?, ?, ?, 'active', 'ok', ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                artifact_path = excluded.artifact_path,
                artifact_machine_id = excluded.artifact_machine_id,
                detected_version = excluded.detected_version,
                parent_version_id = CASE WHEN component_versions.parent_version_id != '' THEN component_versions.parent_version_id ELSE excluded.parent_version_id END,
                git_branch = excluded.git_branch,
                verify_status = 'ok',
                verify_detail = excluded.verify_detail,
                verified_at = excluded.verified_at,
                updated_at = excluded.updated_at
            """,
            (
                ver_id,
                ver_name,
                git_ref_val,
                resolved_sha,
                now,
                notes,
                snapshot_dir,
                machine_id,
                det_ver,
                parent_ver_id,
                git_branch_val,
                val_sum,
                now,
                now,
                now,
            ),
        )
        conn.commit()

        # Seal real Git commit on target machine & sync controller lineage mirror + diff stats
        try:
            from .git_lineage import sync_single_version_lineage
            lin_res = sync_single_version_lineage(conn, ver_id, force=True)
            if lin_res.get("git_head_sha"):
                resolved_sha = str(lin_res["git_head_sha"])
        except Exception:
            pass

        camp_id = (r.get("campaign_id") or task_d.get("campaign_id") or "").strip()
        if camp_id:
            # Only bind Day-0 bringup or initial empty campaign version immediately;
            # optimization rounds (ver-opt-*) only advance the campaign's default base version
            # after Evalith passes without regression (or manual signoff approval), preventing
            # unverified/regressed code from hijacking the next round's starting code base.
            cur_camp = conn.execute(
                "SELECT xengine_version_id FROM optimization_campaigns WHERE id = ?",
                (camp_id,),
            ).fetchone()
            cur_camp_ver = (cur_camp["xengine_version_id"] or "").strip() if cur_camp else ""
            if ver_id.startswith("ver-day0-") or not cur_camp_ver:
                conn.execute(
                    "UPDATE optimization_campaigns SET xengine_version_id = ?, updated_at = ? WHERE id = ?",
                    (ver_id, now, camp_id),
                )

        if task_d.get("id"):
            try:
                locked = json.loads(task_d.get("locked_versions_json") or "{}")
            except Exception:
                locked = {}
            locked["xengine"] = {
                "id": ver_id,
                "name": ver_name,
                "source_type": "remote_path",
                "artifact_path": snapshot_dir,
                "ref": git_branch_val,
                "sha": resolved_sha,
            }
            conn.execute(
                """
                UPDATE pipeline_tasks
                SET xengine_version_id = ?, locked_versions_json = ?, updated_at = ?
                WHERE id = ?
                """,
                (ver_id, json.dumps(locked, ensure_ascii=False), now, task_d["id"]),
            )

        conn.commit()
        ver_row = dict(conn.execute("SELECT * FROM component_versions WHERE id = ?", (ver_id,)).fetchone())
        return {
            "ok": True,
            "version": ver_row,
            "task": task_d,
            "taskPreset": {
                "campaign_id": camp_id,
                "task_mode": task_d.get("task_mode") or "onboarding_baseline",
                "machine_id": machine_id,
                "gpu_indices": task_d.get("gpu_indices") or "0",
                "weight_id": r.get("weight_id") or task_d.get("weight_id") or "",
                "base_image_id": task_d.get("base_image_id") or "",
                "xengine_version_id": ver_id,
                "suite_id": task_d.get("suite_id") or "quick_smoke",
                "only_preflight": False,
            },
        }
    finally:
        if close_after:
            conn.close()


def _handle_day0_post_completion(
    *,
    run_id: str,
    run_d: dict[str, Any],
    final_status: str,
    val_ok: bool | None,
    val_summary: str,
    current_step: int = 0,
) -> None:
    """Automatically promote verified XEngine version & seamlessly continue blocked pipeline tasks."""
    task_id = (run_d.get("task_id") or "").strip()
    if not task_id:
        return
    from .runner import _canonical_mode, _sync_campaign_after_task, continue_pipeline_after_day0

    conn = get_conn()
    try:
        t_row = conn.execute("SELECT * FROM pipeline_tasks WHERE id = ?", (task_id,)).fetchone()
        if not t_row:
            return
        task = dict(t_row)
    finally:
        conn.close()

    if task.get("status") == "cancelled":
        _append_task_log_note(
            task_id,
            f"[Day-0 闭环] 父任务已处于取消状态 (cancelled)，跳过 Day-0 ({run_id}) 自动固化版本与后续流水线接续。",
        )
        _append_run_log(run_id, f"父任务 {task_id} 已取消，停止自动版本固化与后续任务接续。")
        return

    # Do not overwrite tasks that have already generated an Evalith receipt
    if (task.get("result_receipt_id") or "").strip():
        if final_status == "completed" and val_ok is True:
            try:
                promote_day0_run_version(run_id)
            except Exception:
                pass
        return

    now = utc_now()
    if final_status == "completed" and val_ok is True:
        try:
            prom = promote_day0_run_version(run_id)
            ver = prom["version"]
            _append_task_log_note(
                task_id,
                f"[Day-0 闭环] 已自动注册新 XEngine 组件版本「{ver['name']}」({ver['id']} -> {ver['artifact_path']})，并同步更新项目与任务版本绑定。",
            )
            mode = _canonical_mode(task["task_mode"], int(task.get("only_preflight") or 0))
            if mode == "deploy_preflight":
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
                        (f"Day-0 适配通过（已更新至 {ver['name']}）", now, now, task_id),
                    )
                    conn.commit()
                finally:
                    conn.close()
                _sync_campaign_after_task(task, gates_passed=True, verdict_status="PASSED", failed=False)
            else:
                conn_chk = get_conn()
                try:
                    latest_t = conn_chk.execute("SELECT status FROM pipeline_tasks WHERE id = ?", (task_id,)).fetchone()
                finally:
                    conn_chk.close()
                if latest_t and latest_t["status"] == "cancelled":
                    _append_task_log_note(task_id, f"[Day-0 闭环] 父任务已取消，跳过后续沙箱接续 ({run_id})。")
                    return
                continue_pipeline_after_day0(task_id, run_id, ver)
        except Exception as exc:
            _append_task_log_note(task_id, f"[Day-0 闭环 WARN] 自动升级版本或接续任务异常：{exc}")
        return

    if final_status == "paused":
        conn = get_conn()
        try:
            conn.execute(
                """
                UPDATE pipeline_tasks
                SET status = 'failed',
                    current_step = ?,
                    error_message = ?,
                    updated_at = ?
                WHERE id = ?
                """,
                (
                    f"Day-0 AI 已暂停（第 {current_step} 步 · 待续跑）",
                    val_summary or "Day-0 Agent 已在检查点暂停，可在工作台输入指令原地续跑。",
                    now,
                    task_id,
                ),
            )
            conn.commit()
        finally:
            conn.close()
        return

    # Failed / cancelled / needs_retry without passing gates
    end_status = "cancelled" if final_status == "cancelled" else "failed"
    conn = get_conn()
    try:
        conn.execute(
            """
            UPDATE pipeline_tasks
            SET status = ?,
                current_step = 'Day-0 AI 适配未通过（可续跑或重试）',
                error_message = ?,
                finished_at = ?,
                updated_at = ?
            WHERE id = ?
            """,
            (end_status, val_summary or "Day-0 Agent 未通过阶梯验证门控", now, now, task_id),
        )
        conn.commit()
    finally:
        conn.close()
    _sync_campaign_after_task(task, gates_passed=False, failed=True)


def _finalize_tool_use_run(run_id: str, run_d: dict[str, Any], res: dict[str, Any]) -> None:
    final_status = res.get("status") or ("completed" if res.get("ok") else "needs_retry")
    val_summary = res.get("validation_summary") or res.get("error") or ""
    now = utc_now()
    _append_task_log_note(
        run_d["task_id"],
        f"[Day-0 Agent #{run_d['attempt_no']}] {'已暂停' if final_status == 'paused' else '已结束'}（状态={final_status}，第 {res.get('current_step') or 0} 步，{val_summary[:160]}）",
    )
    conn = get_conn()
    try:
        cur_d0 = conn.execute("SELECT status FROM day0_runs WHERE id = ?", (run_id,)).fetchone()
        cur_tk = conn.execute("SELECT status FROM pipeline_tasks WHERE id = ?", (run_d["task_id"],)).fetchone() if run_d.get("task_id") else None
        if (cur_d0 and cur_d0["status"] == "cancelled") or (cur_tk and cur_tk["status"] == "cancelled"):
            final_status = "cancelled"
        conn.execute(
            """
            UPDATE day0_runs
            SET status = ?, raw_response = ?, generated_files_json = ?,
                apply_dir = ?, applied = ?, validation_ok = ?,
                validation_summary = ?, validation_log = ?, error_message = ?,
                agent_trace_json = ?, messages_json = ?, toolbox_state_json = ?,
                runtime_config_json = ?, current_step = ?, total_tokens_est = ?,
                paused_at = ?, finished_at = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                final_status,
                res.get("raw_response") or "",
                json.dumps(res.get("files") or [], ensure_ascii=False),
                res.get("apply_dir") or "",
                1 if res.get("applied") else 0,
                None if res.get("validation_ok") is None else (1 if res.get("validation_ok") else 0),
                val_summary,
                res.get("validation_log") or "",
                res.get("error") or "",
                json.dumps(res.get("trace") or [], ensure_ascii=False),
                json.dumps(res.get("messages") or [], ensure_ascii=False),
                json.dumps(res.get("toolbox_state") or {}, ensure_ascii=False),
                json.dumps(res.get("runtime_config") or {}, ensure_ascii=False),
                int(res.get("current_step") or 0),
                int(res.get("total_tokens_est") or 0),
                now if final_status == "paused" else None,
                None if final_status == "paused" else now,
                now,
                run_id,
            ),
        )
        conn.commit()
    finally:
        conn.close()

    _handle_day0_post_completion(
        run_id=run_id,
        run_d=run_d,
        final_status=final_status,
        val_ok=None if res.get("validation_ok") is None else bool(res.get("validation_ok")),
        val_summary=val_summary,
        current_step=int(res.get("current_step") or 0),
    )


def row_to_day0_run(row, *, compact: bool = False) -> dict[str, Any]:
    d = dict(row)
    try:
        raw_files = json.loads(d.pop("generated_files_json", "[]") or "[]")
        seen_paths: dict[str, dict[str, Any]] = {}
        for item in raw_files:
            if isinstance(item, dict) and item.get("path"):
                norm_p = Path(str(item["path"]).lstrip("/")).as_posix()
                if compact:
                    content_str = str(item.get("content") or "")
                    seen_paths[norm_p] = {
                        "path": norm_p,
                        "action": item.get("action") or "write",
                        "summary": item.get("summary") or "",
                        "size_bytes": len(content_str.encode("utf-8")) if content_str else int(item.get("size_bytes") or 0),
                        "lines": content_str.count("\n") + 1 if content_str else int(item.get("lines") or 0),
                        "content_omitted": bool(content_str),
                    }
                else:
                    seen_paths[norm_p] = {**item, "path": norm_p}
        d["generated_files"] = list(seen_paths.values())
    except Exception:
        d["generated_files"] = []
    raw_trace = d.pop("agent_trace_json", "[]") or "[]"
    if compact:
        d["agent_trace"] = []
        if isinstance(d.get("raw_response"), str) and len(d["raw_response"]) > 800:
            d["raw_response"] = d["raw_response"][:800] + "\n... [详情请进入工作台按需加载]"
        if isinstance(d.get("user_prompt"), str) and len(d["user_prompt"]) > 1600:
            d["user_prompt"] = d["user_prompt"][:1600] + "\n... [详情请进入工作台按需加载]"
        if isinstance(d.get("system_prompt"), str) and len(d["system_prompt"]) > 800:
            d["system_prompt"] = d["system_prompt"][:800] + "\n... [详情请进入工作台按需加载]"
    else:
        try:
            d["agent_trace"] = json.loads(raw_trace)
        except Exception:
            d["agent_trace"] = []
    try:
        d["runtime_config"] = merge_runtime_config(d.pop("runtime_config_json", "{}") or "{}")
    except Exception:
        d["runtime_config"] = dict(DEFAULT_RUNTIME_CONFIG)
    raw_msgs = d.pop("messages_json", "[]") or "[]"
    try:
        msgs_len = len(json.loads(raw_msgs))
    except Exception:
        msgs_len = 0
    d["messages_count"] = msgs_len
    d.pop("toolbox_state_json", None)
    d["applied"] = bool(d.get("applied"))
    d["validation_ok"] = None if d.get("validation_ok") is None else bool(d["validation_ok"])
    d["current_step"] = int(d.get("current_step") or 0)
    d["total_tokens_est"] = int(d.get("total_tokens_est") or 0)
    d["has_session"] = bool(msgs_len > 0)
    is_passed_done = d.get("status") == "completed" and d["validation_ok"] is True
    d["can_resume"] = bool(
        msgs_len > 0
        and not is_passed_done
        and d.get("status") in ("paused", "cancelled", "needs_retry", "failed", "completed")
    )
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
    runtime_config: dict[str, Any] | None = None,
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
        neg_header = "【历史无效方案与待决问题负样本约束（严禁重复踏入同一劣化路径）】"
        if neg_header not in final_usr and (task_d.get("campaign_id") or "").strip():
            neg_blk = build_campaign_negative_memory_block(
                conn=conn,
                campaign_id=str(task_d.get("campaign_id") or ""),
                machine_name=str((machine_d or {}).get("name") or ""),
            )
            if neg_blk:
                final_usr = f"{final_usr}\n\n{neg_blk}"

        if save_as_default_prompt and (system_prompt.strip() or user_prompt.strip()):
            save_day0_prompt_template(
                system_prompt=final_sys,
                user_prompt_template=(user_prompt.strip() or tpl["user_prompt_template"]),
            )

        is_opt_trig = (
            trigger_source == "auto_opt_round"
            or task_d.get("task_mode") in ("iteration_smoke", "candidate_verify")
        )
        pref_role = "evolith_proposer" if is_opt_trig else "day0_runner"
        provider, model = resolve_role_ai_model(conn, pref_role, model_pk)
        role_row = conn.execute("SELECT runtime_config_json FROM agent_role_bindings WHERE role_key = ?", (pref_role,)).fetchone()
        if not role_row:
            role_row = conn.execute("SELECT runtime_config_json FROM agent_role_bindings WHERE role_key = 'day0_runner'").fetchone()
        eff_cfg = merge_runtime_config(
            DEFAULT_RUNTIME_CONFIG,
            model.get("default_runtime_config_json") if model else "{}",
            role_row["runtime_config_json"] if role_row else "{}",
            runtime_config or {},
        )
        ai_model_pk = model["id"] if model else ""
        ai_model_label = f"{model.get('display_name') or model['model_id']} ({provider.get('name') or ''})" if (provider and model) else ""
        initial_status = "queued" if (provider and model) else "needs_model"
        init_err = "" if (provider and model) else "尚未配置或启用可用 AI 模型，请前往「AI 模型配置」绑定后点击再次触发。"

        run_id = f"day0-{uuid.uuid4().hex[:8]}"
        now = utc_now()
        init_log = (
            f"[{_now_hhmmss()}] 创建第 {attempt_no} 次 Day-0 Agent 任务（来源={trigger_source}，"
            f"backend={resolved_diag['backend']}，model_type={resolved_diag['model_type']}"
            + (f"，模型={ai_model_label}" if ai_model_label else "，未绑定可用 AI 模型")
            + f"，思考={eff_cfg['reasoning_effort']}，上下文={eff_cfg['max_context_tokens'] // 1000}K，"
            + f"步数={'无限制' if eff_cfg['max_steps'] == 0 else eff_cfg['max_steps']}）"
        )
        conn.execute(
            """
            INSERT INTO day0_runs
            (id, task_id, campaign_id, machine_id, weight_id, attempt_no, trigger_source, status,
             backend, model_type, precision, world_size, ai_model_pk, ai_model_label,
             system_prompt, user_prompt, user_feedback, error_message, log_text,
             agent_trace_json, runtime_config_json, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?)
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
                json.dumps(eff_cfg, ensure_ascii=False),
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


def _execute_resume_day0_run(run_id: str, instruction: str, override_cfg: dict[str, Any], override_model_pk: str) -> None:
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
        coder_prov, coder_model = resolve_role_ai_model(conn, "day0_runner", override_model_pk or run_d.get("ai_model_pk") or "")
    finally:
        conn.close()

    if not coder_prov or not coder_model or not machine_d:
        emit_event(run_id, run_d.get("task_id") or "", int(run_d.get("current_step") or 0), "error", "无法续跑：缺少可用 AI 模型或目标机器信息", {})
        return

    try:
        prev_msgs = json.loads(run_d.get("messages_json") or "[]")
    except Exception:
        prev_msgs = []
    try:
        prev_tb = json.loads(run_d.get("toolbox_state_json") or "{}")
    except Exception:
        prev_tb = {}
    try:
        prev_trace = json.loads(run_d.get("agent_trace_json") or "[]")
    except Exception:
        prev_trace = []

    eff_cfg = merge_runtime_config(run_d.get("runtime_config_json") or "{}", override_cfg)
    has_oc_session = bool(prev_tb.get("opencode_session_id"))
    use_opencode = (has_oc_session or eff_cfg.get("executor") == "opencode") and bool(detect_opencode_binary().get("available"))
    runner_fn = run_opencode_day0_agent if use_opencode else run_tool_use_day0_agent
    res = runner_fn(
        run_id=run_id,
        task=task_d,
        machine=machine_d,
        weight=weight_d,
        base_image=base_image,
        provider=coder_prov,
        model=coder_model,
        backend=run_d["backend"],
        model_type=run_d["model_type"],
        precision=run_d.get("precision") or "bf16",
        world_size=int(run_d.get("world_size") or 1),
        system_prompt=run_d["system_prompt"],
        user_prompt=run_d["user_prompt"],
        runtime_config=eff_cfg,
        resume_state={
            "messages": prev_msgs,
            "toolbox_state": prev_tb,
            "current_step": int(run_d.get("current_step") or 0),
            "total_tokens_est": int(run_d.get("total_tokens_est") or 0),
            "trace": prev_trace,
            "instruction": instruction,
        },
        log_cb=lambda m: _append_run_log(run_id, m),
    )
    _finalize_tool_use_run(run_id, run_d, res)


def resume_day0_run(
    run_id: str,
    instruction: str = "",
    model_pk: str = "",
    runtime_config: dict[str, Any] | None = None,
) -> dict[str, Any]:
    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM day0_runs WHERE id = ?", (run_id,)).fetchone()
        if not row:
            raise ValueError(f"未找到 Agent 运行记录：{run_id}")
        run_d = dict(row)
        if run_d["status"] in ("queued", "running"):
            raise RuntimeError("当前 Agent 正在运行中，请先暂停或直接发送实时纠偏指令。")
        try:
            prev_msgs = json.loads(run_d.get("messages_json") or "[]")
        except Exception:
            prev_msgs = []
        if not prev_msgs:
            raise RuntimeError("该历史记录未保存可恢复的对话检查点，请使用「再次触发 AI」开启新一轮。")

        eff_cfg = merge_runtime_config(run_d.get("runtime_config_json") or "{}", runtime_config or {})
        provider, model = resolve_role_ai_model(conn, "day0_runner", model_pk or run_d.get("ai_model_pk") or "")
        if not provider or not model:
            raise RuntimeError("尚未配置或启用可用 AI 模型。")
        ai_model_pk = model["id"]
        ai_model_label = f"{model.get('display_name') or model['model_id']} ({provider.get('name') or ''})"
        now = utc_now()
        conn.execute(
            """
            UPDATE day0_runs
            SET status = 'running', paused_at = NULL, finished_at = NULL,
                ai_model_pk = ?, ai_model_label = ?, runtime_config_json = ?, updated_at = ?
            WHERE id = ?
            """,
            (ai_model_pk, ai_model_label, json.dumps(eff_cfg, ensure_ascii=False), now, run_id),
        )
        if run_d.get("task_id"):
            conn.execute(
                """
                UPDATE pipeline_tasks
                SET status = 'running',
                    current_step = ?,
                    error_message = '',
                    finished_at = NULL,
                    updated_at = ?
                WHERE id = ? AND (result_receipt_id IS NULL OR result_receipt_id = '') AND status IN ('failed', 'cancelled')
                """,
                (f"3/5 Day-0 AI 从检查点续跑适配中 ({run_id})", now, run_d["task_id"]),
            )
        conn.commit()
        updated = row_to_day0_run(conn.execute("SELECT * FROM day0_runs WHERE id = ?", (run_id,)).fetchone())
    finally:
        conn.close()

    if (instruction or "").strip():
        emit_event(
            run_id,
            run_d.get("task_id") or "",
            int(run_d.get("current_step") or 0),
            "user_steer",
            "从中断处恢复 · 新指令注入",
            {"message": instruction.strip(), "resumed": True},
        )
    th = threading.Thread(
        target=_execute_resume_day0_run,
        args=(run_id, (instruction or "").strip(), runtime_config or {}, model_pk or ""),
        daemon=True,
    )
    th.start()
    return updated
