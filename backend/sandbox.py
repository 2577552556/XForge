"""Target-machine isolated workspace, managed XEngine Docker sandbox lifecycle, and SSH chat proxy.

All operations execute real commands over SSH or locally with zero fabricated data.
Managed containers strictly use the `xforge-sbx-` prefix so pre-existing host containers are never touched.
"""
from __future__ import annotations

import base64
import json
import re
import shlex
import subprocess
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from .db import get_conn, get_db_path, utc_now
from .prober import _run_remote_or_local, build_ssh_command, probe_machine

SANDBOX_PREFIX = "xforge-sbx-"

# Built-in Evalith suites verified against evalith/src/evalith/builtin_suites/*.json
BUILTIN_EVALITH_SUITES: list[dict[str, Any]] = [
    {
        "id": "quick_smoke",
        "name": "快速冒烟 (quick_smoke)",
        "gates": 4,
        "scenarios": 2,
        "description": "greedy_math + 4.5K cold/warm APC needle + 6K 并发 APC + 2K/8K C1 单流压测（最快，约 1–2 分钟）",
    },
    {
        "id": "mimo_9b_sm120_tp1",
        "name": "MiMo-9B SM120 单卡矩阵 (mimo_9b_sm120_tp1)",
        "gates": 7,
        "scenarios": 7,
        "description": "单卡 RTX 5090 (TP=1, 32GB) MiMo-V2.6-Distill-Qwen-9B 完整门控与 2K/8K/32K/C16 压测矩阵",
    },
    {
        "id": "qwen4_plan1_plan2",
        "name": "Qwen4 标准双计划 (qwen4_plan1_plan2)",
        "gates": 7,
        "scenarios": 10,
        "description": "Evalith 默认标准矩阵：Plan 1 (8K/32K/128K-90% APC) + Plan 2 (并发/RPS) + 7 项 Fail-Stop 门控",
    },
    {
        "id": "dsv41_sm120_tp8",
        "name": "DeepSeek-V4.1 SM120 8卡 (dsv41_sm120_tp8)",
        "gates": 7,
        "scenarios": 10,
        "description": "8×RTX 5090 (TP=8) DeepSeek-V4.1-Flash 长上下文与高并发矩阵",
    },
    {
        "id": "dsv41_ascend_950pr_h2h",
        "name": "DeepSeek-V4.1 昇腾对标 (dsv41_ascend_950pr_h2h)",
        "gates": 7,
        "scenarios": 6,
        "description": "8×Ascend 950PR DeepSeek-V4.1-Flash H2H 评测矩阵",
    },
    {
        "id": "agent_trace_slo",
        "name": "编码 Agent 轨迹 SLO (agent_trace_slo)",
        "gates": 3,
        "scenarios": 0,
        "description": "多轮编码 Agent 轨迹门控与 TTFT/TPOT Goodput SLO 校验",
    },
]


def normalize_openai_origin(url: str) -> str:
    """Normalize an OpenAI-compatible URL to bare origin without trailing `/v1` or `/`."""
    u = (url or "").strip().rstrip("/")
    if u.endswith("/chat/completions"):
        u = u[: -len("/chat/completions")].rstrip("/")
    if u.endswith("/v1"):
        u = u[:-3].rstrip("/")
    return u


def sanitize_slug(text: str, fallback: str = "model") -> str:
    s = re.sub(r"[^a-zA-Z0-9._-]+", "-", (text or "").strip().lower()).strip("-._")
    return s[:64] or fallback


def get_work_root(machine: dict[str, Any]) -> str:
    root = (machine.get("work_root") or machine.get("work_dir") or "/data/xforge-work").strip().rstrip("/")
    return root or "/data/xforge-work"


def ensure_work_root(machine: dict[str, Any]) -> tuple[bool, str, str]:
    root = get_work_root(machine)
    cmd = (
        f"mkdir -p {shlex.quote(root)}/repos {shlex.quote(root)}/runs {shlex.quote(root)}/cache/kernels "
        f"&& echo OK"
    )
    ok, out, err = _run_remote_or_local(machine, cmd, timeout_s=15)
    if not ok or "OK" not in out:
        return False, root, f"无法初始化目标机工作目录 {root}：{err or out}"
    return True, root, ""


def _ensure_controller_repo_commit(
    component: str,
    repo_url: str,
    git_ref: str,
    locked_sha: str,
) -> tuple[bool, Path, str, str]:
    """Maintain a fast local shallow cache on the XForge controller (ws-200) so air-gapped / slow-GitHub targets never stall."""
    cache_dir = get_db_path().parent / "repos" / component
    cache_dir.mkdir(parents=True, exist_ok=True)
    ref_target = locked_sha or git_ref or "main"

    if not (cache_dir / ".git").exists():
        p = subprocess.run(["git", "init", str(cache_dir)], capture_output=True, text=True, timeout=15)
        if p.returncode != 0:
            return False, cache_dir, "", f"初始化控制面缓存仓失败：{p.stderr}"
        subprocess.run(["git", "-C", str(cache_dir), "remote", "add", "origin", repo_url], capture_output=True, text=True, timeout=10)
    else:
        subprocess.run(["git", "-C", str(cache_dir), "remote", "set-url", "origin", repo_url], capture_output=True, text=True, timeout=10)

    # Check if exact commit is already cached locally (0ms hit!)
    if locked_sha:
        chk = subprocess.run(
            ["git", "-C", str(cache_dir), "rev-parse", "--verify", f"{locked_sha}^{{commit}}"],
            capture_output=True,
            text=True,
            timeout=10,
        )
        if chk.returncode == 0:
            return True, cache_dir, chk.stdout.strip(), ""

    # Shallow fetch on controller (ws-200 has fast GitHub connectivity)
    fetch_targets = [ref_target] if ref_target == git_ref else [ref_target, git_ref or "main"]
    last_err = ""
    fetched = False
    for ft in fetch_targets:
        if not ft:
            continue
        p = subprocess.run(
            ["git", "-C", str(cache_dir), "fetch", "--depth", "1", "origin", ft],
            capture_output=True,
            text=True,
            timeout=300,
        )
        if p.returncode == 0:
            fetched = True
            break
        last_err = p.stderr.strip() or p.stdout.strip()

    if not fetched:
        return False, cache_dir, "", f"控制面拉取 {component} ({ref_target[:12]}) 失败：{last_err[-300:]}"

    rev = subprocess.run(
        ["git", "-C", str(cache_dir), "rev-parse", locked_sha if locked_sha else "FETCH_HEAD"],
        capture_output=True,
        text=True,
        timeout=10,
    )
    if rev.returncode != 0:
        rev = subprocess.run(["git", "-C", str(cache_dir), "rev-parse", "FETCH_HEAD"], capture_output=True, text=True, timeout=10)
    if rev.returncode != 0:
        return False, cache_dir, "", f"无法解析 {component} 提交 SHA"
    return True, cache_dir, rev.stdout.strip(), ""


def sync_component_worktree(
    machine: dict[str, Any],
    component: str,
    repo_url: str,
    git_ref: str,
    locked_sha: str,
    run_dir: str,
    log_cb=None,
) -> tuple[bool, str, str]:
    """Fetch exact shallow commit on controller, stream compact `.git` tar.gz over SSH to target, and checkout exact SHA cleanly."""
    ok_root, root, err_root = ensure_work_root(machine)
    if not ok_root:
        return False, "", err_root

    target_dir = f"{run_dir}/{component}"
    if log_cb:
        log_cb(f"在控制面缓存并推送 {component} ({(locked_sha or git_ref)[:12]}) 至目标机 {target_dir}…")

    ok_c, cache_dir, actual_sha, err_c = _ensure_controller_repo_commit(component, repo_url, git_ref, locked_sha)
    if not ok_c:
        return False, "", err_c

    # Stream shallow `.git` archive (100% compatible with --depth 1 AND preserves exact real commit SHA + clean git status)
    tar_proc = subprocess.run(
        ["tar", "-czf", "-", "-C", str(cache_dir), ".git"],
        capture_output=True,
        timeout=60,
    )
    if tar_proc.returncode != 0 or not tar_proc.stdout:
        return False, "", f"打包控制面 {component} 仓库失败：{tar_proc.stderr.decode('utf-8', errors='replace')[:240]}"
    tar_bytes = tar_proc.stdout

    remote_unpack = f"""set -e
rm -rf {shlex.quote(target_dir)}
mkdir -p {shlex.quote(target_dir)}
tar -xzf - -C {shlex.quote(target_dir)}
git -C {shlex.quote(target_dir)} checkout --detach -f {shlex.quote(actual_sha)} 2>&1
HEAD_SHA=$(git -C {shlex.quote(target_dir)} rev-parse HEAD)
echo "__SYNCED_SHA__=$HEAD_SHA"
"""
    cmd, env, build_err = build_ssh_command(machine, remote_unpack)
    if build_err:
        return False, "", build_err

    try:
        proc = subprocess.run(cmd, input=tar_bytes, capture_output=True, timeout=120, env=env)
        stdout = proc.stdout.decode("utf-8", errors="replace").strip()
        stderr = proc.stderr.decode("utf-8", errors="replace").strip()
    except subprocess.TimeoutExpired:
        return False, "", f"向目标机传输 {component} 源码包超时"
    except Exception as exc:
        return False, "", f"向目标机传输 {component} 源码包失败：{exc}"

    if proc.returncode != 0 or "__SYNCED_SHA__=" not in stdout:
        return False, "", f"目标机解包检出 {component} 失败：{(stderr or stdout)[-400:]}"

    synced_sha = [ln for ln in stdout.splitlines() if ln.startswith("__SYNCED_SHA__=")][-1].split("=", 1)[1].strip()
    if log_cb:
        mb = len(tar_bytes) / (1024 * 1024)
        log_cb(f"{component} 已检出至 {target_dir} ({mb:.1f} MB, HEAD={synced_sha[:12]})")
    return True, target_dir, ""


def sync_component_version(
    machine: dict[str, Any],
    comp_row: dict[str, Any],
    run_dir: str,
    locked_sha: str = "",
    log_cb=None,
) -> tuple[bool, str, str]:
    """Air-gapped-first component sync: supports offline_archive, local_path (controller or target), and intranet git."""
    comp_name = comp_row.get("component") or "component"
    display_dir_name = "XEngine" if comp_name == "xengine" else comp_name
    source_type = comp_row.get("source_type") or "git"

    if source_type == "git":
        return sync_component_worktree(
            machine,
            display_dir_name,
            comp_row.get("repo_url") or "",
            comp_row.get("git_ref") or "main",
            locked_sha or comp_row.get("resolved_sha") or "",
            run_dir,
            log_cb=log_cb,
        )

    ok_root, _, err_root = ensure_work_root(machine)
    if not ok_root:
        return False, "", err_root

    target_dir = f"{run_dir}/{display_dir_name}"
    art_path = (comp_row.get("artifact_path") or "").strip()
    art_mid = (comp_row.get("artifact_machine_id") or "").strip()
    if not art_path:
        return False, "", f"组件 {comp_row.get('name')} 未配置离线包或本地路径"

    # Case 1: Path already resides on the target compute machine -> zero network transfer
    if source_type in ("local_path", "remote_path") and art_mid and art_mid == machine.get("id"):
        if log_cb:
            log_cb(f"复用目标机本地 {display_dir_name} 路径 {art_path} -> {target_dir}（零外网）…")
        script = f"""set -e
SRC={shlex.quote(art_path)}
DST={shlex.quote(target_dir)}
if [ "$(realpath -m "$SRC" 2>/dev/null || echo "$SRC")" = "$(realpath -m "$DST" 2>/dev/null || echo "$DST")" ]; then
  if [ -d "$DST" ]; then
    echo "__OFFLINE_SYNC_OK__"
    exit 0
  fi
fi
rm -rf "$DST"
mkdir -p "$(dirname "$DST")"
if [ -d "$SRC" ]; then
  mkdir -p "$DST"
  tar --exclude=.git --exclude=__pycache__ -cf - -C "$SRC" . | tar -xf - -C "$DST"
elif [ -f "$SRC" ]; then
  TMP="$DST.__unpack"
  rm -rf "$TMP" && mkdir -p "$TMP" "$DST"
  case "$SRC" in
    *.zip) python3 -c "import zipfile; zipfile.ZipFile('$SRC').extractall('$TMP')" ;;
    *.bundle) git clone "$SRC" "$DST" ;;
    *.tar.gz|*.tgz) tar -xzf "$SRC" -C "$TMP" ;;
    *.tar.bz2|*.tbz2) tar -xjf "$SRC" -C "$TMP" ;;
    *.tar.xz|*.txz) tar -xJf "$SRC" -C "$TMP" ;;
    *) tar -xf "$SRC" -C "$TMP" ;;
  esac
  if [ -d "$TMP" ] && [ "$(ls -A "$TMP" | wc -l)" -eq 1 ]; then
    ONLY=$(ls -A "$TMP")
    if [ -d "$TMP/$ONLY" ]; then
      cp -a "$TMP/$ONLY/." "$DST/"
    else
      cp -a "$TMP/." "$DST/"
    fi
  elif [ -d "$TMP" ] && [ "$(ls -A "$TMP" | wc -l)" -gt 1 ]; then
    cp -a "$TMP/." "$DST/"
  fi
  rm -rf "$TMP"
else
  echo "__SRC_MISSING__"
  exit 2
fi
echo "__OFFLINE_SYNC_OK__"
"""
        ok, out, err = _run_remote_or_local(machine, script, timeout_s=120)
        if "__SRC_MISSING__" in out:
            return False, "", f"目标机本地路径不存在：{art_path}"
        if not ok or "__OFFLINE_SYNC_OK__" not in out:
            return False, "", f"准备目标机本地 {display_dir_name} 失败：{(err or out)[-300:]}"
        if log_cb:
            log_cb(f"{display_dir_name} 本地就绪：{target_dir}")
        return True, target_dir, ""

    # Case 2: Controller-hosted archive or local directory -> stream over SSH with zero internet access
    src = Path(art_path).expanduser()
    if not src.exists():
        return False, "", f"控制面离线制品不存在：{src}"

    if log_cb:
        log_cb(f"从控制面离线制品库流式下发 {display_dir_name} ({src.name}) 至 {target_dir}（零外网）…")

    low = src.name.lower()
    if src.is_dir():
        tar_proc = subprocess.run(
            ["tar", "--exclude=.git", "--exclude=__pycache__", "--exclude=node_modules", "--exclude=.venv", "-czf", "-", "-C", str(src), "."],
            capture_output=True,
            timeout=120,
        )
        if tar_proc.returncode != 0:
            return False, "", f"打包控制面本地目录失败：{tar_proc.stderr.decode('utf-8', errors='replace')[:240]}"
        payload_bytes = tar_proc.stdout
        remote_cmd = f"rm -rf {shlex.quote(target_dir)} && mkdir -p {shlex.quote(target_dir)} && tar -xzf - -C {shlex.quote(target_dir)} && echo __OFFLINE_SYNC_OK__"
    elif low.endswith(".bundle"):
        payload_bytes = src.read_bytes()
        remote_bundle = f"{run_dir}/{display_dir_name}.bundle"
        remote_cmd = (
            f"rm -rf {shlex.quote(target_dir)} {shlex.quote(remote_bundle)} && mkdir -p {shlex.quote(run_dir)} "
            f"&& cat > {shlex.quote(remote_bundle)} && git clone {shlex.quote(remote_bundle)} {shlex.quote(target_dir)} "
            f"&& rm -f {shlex.quote(remote_bundle)} && echo __OFFLINE_SYNC_OK__"
        )
    elif low.endswith(".zip"):
        payload_bytes = src.read_bytes()
        remote_zip = f"{run_dir}/{display_dir_name}.zip"
        remote_cmd = f"""set -e
rm -rf {shlex.quote(target_dir)} {shlex.quote(target_dir + '.__tmp')} && mkdir -p {shlex.quote(run_dir)} {shlex.quote(target_dir + '.__tmp')} {shlex.quote(target_dir)}
cat > {shlex.quote(remote_zip)}
python3 -c "import zipfile; zipfile.ZipFile({remote_zip!r}).extractall({(target_dir + '.__tmp')!r})"
rm -f {shlex.quote(remote_zip)}
TMP={shlex.quote(target_dir + '.__tmp')}
DST={shlex.quote(target_dir)}
if [ "$(ls -A "$TMP" | wc -l)" -eq 1 ]; then
  ONLY=$(ls -A "$TMP")
  if [ -d "$TMP/$ONLY" ]; then
    mv "$TMP/$ONLY"/* "$TMP/$ONLY"/.[!.]* "$DST"/ 2>/dev/null || mv "$TMP/$ONLY"/* "$DST"/
  else
    mv "$TMP"/* "$DST"/
  fi
else
  mv "$TMP"/* "$DST"/
fi
rm -rf "$TMP"
echo __OFFLINE_SYNC_OK__
"""
    else:
        payload_bytes = src.read_bytes()
        if payload_bytes[:2] == b"\x1f\x8b" or low.endswith((".tar.gz", ".tgz")):
            tar_flags = "-xzf"
        elif payload_bytes[:3] == b"BZh" or low.endswith((".tar.bz2", ".tbz2")):
            tar_flags = "-xjf"
        elif payload_bytes[:6] == b"\xfd7zXZ\x00" or low.endswith((".tar.xz", ".txz")):
            tar_flags = "-xJf"
        else:
            tar_flags = "-xf"
        remote_cmd = f"""set -e
TMP={shlex.quote(target_dir + '.__tmp')}
DST={shlex.quote(target_dir)}
rm -rf "$DST" "$TMP" && mkdir -p "$DST" "$TMP"
tar {tar_flags} - -C "$TMP"
if [ "$(ls -A "$TMP" | wc -l)" -eq 1 ]; then
  ONLY=$(ls -A "$TMP")
  if [ -d "$TMP/$ONLY" ]; then
    cp -a "$TMP/$ONLY/." "$DST/"
  else
    cp -a "$TMP/." "$DST/"
  fi
else
  cp -a "$TMP/." "$DST/"
fi
rm -rf "$TMP"
echo __OFFLINE_SYNC_OK__
"""

    cmd, env, build_err = build_ssh_command(machine, remote_cmd)
    if build_err:
        return False, "", build_err
    try:
        proc = subprocess.run(cmd, input=payload_bytes, capture_output=True, timeout=180, env=env)
        stdout = proc.stdout.decode("utf-8", errors="replace").strip()
        stderr = proc.stderr.decode("utf-8", errors="replace").strip()
    except subprocess.TimeoutExpired:
        return False, "", f"向目标机下发离线 {display_dir_name} 超时"
    except Exception as exc:
        return False, "", f"向目标机下发离线 {display_dir_name} 失败：{exc}"

    if proc.returncode != 0 or "__OFFLINE_SYNC_OK__" not in stdout:
        return False, "", f"目标机解包离线 {display_dir_name} 失败：{(stderr or stdout)[-400:]}"
    if log_cb:
        mb = len(payload_bytes) / (1024 * 1024)
        log_cb(f"{display_dir_name} 离线包已就绪：{target_dir} ({mb:.1f} MB)")
    return True, target_dir, ""


def ensure_evalith_python(machine: dict[str, Any], log_cb=None) -> tuple[bool, str, str]:
    """Ensure a Python >= 3.11 interpreter with Evalith's 4 lightweight deps exists (air-gapped first)."""
    ok_root, root, err_root = ensure_work_root(machine)
    if not ok_root:
        return False, "", err_root

    venv_dir = f"{root}/evalith-venv"
    venv_py = f"{venv_dir}/bin/python"
    marker_file = f"{root}/evalith-python.path"

    # Fast check: prebuilt python binding or already-initialized evalith-venv (100% offline)
    fast_chk = f"""set +e
check_py() {{
  "$1" -c "import sys, pydantic, yaml, typer, rich; assert sys.version_info >= (3, 11)" >/dev/null 2>&1
}}
if [ -f {shlex.quote(marker_file)} ]; then
  MPY=$(head -n 1 {shlex.quote(marker_file)} | tr -d '\\r')
  if [ -n "$MPY" ] && [ -x "$MPY" ] && check_py "$MPY"; then
    echo "__EVALITH_PY__=$MPY"
    exit 0
  fi
fi
if [ -x {shlex.quote(venv_py)} ] && check_py {shlex.quote(venv_py)}; then
  echo "__EVALITH_PY__={venv_py}"
  exit 0
fi
echo "__NEED_INIT__"
"""
    if log_cb:
        log_cb("检查目标机 Evalith 离线 Python 运行环境…")
    ok_f, out_f, _ = _run_remote_or_local(machine, fast_chk, timeout_s=20)
    if ok_f and "__EVALITH_PY__=" in out_f:
        py_path = [ln for ln in out_f.splitlines() if ln.startswith("__EVALITH_PY__=")][-1].split("=", 1)[1].strip()
        if log_cb:
            log_cb(f"Evalith 离线 Python 环境已就绪：{py_path}")
        return True, py_path, ""

    # Next: try configured offline_envs (prebuilt_python for this machine or default evalith wheelhouse)
    conn = get_conn()
    try:
        rows = conn.execute(
            """
            SELECT * FROM offline_envs
            WHERE target_component = 'evalith'
            ORDER BY CASE WHEN machine_id = ? THEN 0 ELSE 1 END, is_default DESC, updated_at DESC
            """,
            (machine.get("id") or "",),
        ).fetchall()
        offline_cands = [dict(r) for r in rows]
    finally:
        conn.close()

    if offline_cands:
        from .offline import deploy_offline_env_to_machine
        for cand in offline_cands:
            if cand.get("machine_id") and cand["machine_id"] != machine.get("id"):
                continue
            if log_cb:
                log_cb(f"使用已入库离线依赖包「{cand['name']}」零外网初始化 Evalith 环境…")
            ok_d, py_path, msg_d = deploy_offline_env_to_machine(cand, machine)
            if ok_d and py_path:
                if log_cb:
                    log_cb(msg_d)
                return True, py_path, ""
            if log_cb:
                log_cb(f"WARN: 离线依赖包「{cand['name']}」部署失败：{msg_d}")

    # Fallback: online uv/pip only if machine has network access
    script = f"""set -e
export PATH="$HOME/.local/bin:/usr/local/bin:$PATH"
VENV_DIR={shlex.quote(venv_dir)}
VENV_PY={shlex.quote(venv_py)}
check_py() {{
  "$1" -c "import sys, pydantic, yaml, typer, rich; assert sys.version_info >= (3, 11)" >/dev/null 2>&1
}}
UV_BIN=$(command -v uv || true)
PY311=$(command -v python3.13 || command -v python3.12 || command -v python3.11 || true)
if [ -n "$UV_BIN" ]; then
  if [ -n "$PY311" ]; then "$UV_BIN" venv --python "$PY311" "$VENV_DIR" 2>&1; else "$UV_BIN" venv --python 3.12 "$VENV_DIR" 2>&1; fi
  "$UV_BIN" pip install --python "$VENV_PY" "pydantic>=2.7,<3" "pyyaml>=6.0" "rich>=13.7" "typer>=0.12" 2>&1
elif [ -n "$PY311" ]; then
  "$PY311" -m venv "$VENV_DIR" 2>&1
  "$VENV_PY" -m pip install --quiet "pydantic>=2.7,<3" "pyyaml>=6.0" "rich>=13.7" "typer>=0.12" 2>&1
else
  echo "__NO_PY311__"
  exit 14
fi
if check_py "$VENV_PY"; then echo "__EVALITH_PY__=$VENV_PY"; else exit 15; fi
"""
    ok, out, err = _run_remote_or_local(machine, script, timeout_s=180)
    if "__NO_PY311__" in out:
        return False, "", "目标机缺少 Python >= 3.11，请在「组件与环境 → 离线运行依赖」中绑定预装 Python 路径或导入 Wheelhouse 离线包。"
    if not ok or "__EVALITH_PY__=" not in out:
        return False, "", f"目标机无外网或依赖安装失败，请先在「组件与环境 → 离线运行依赖」上传 Evalith Wheelhouse 离线包并部署：{(err or out)[-300:]}"
    py_path = [ln for ln in out.splitlines() if ln.startswith("__EVALITH_PY__=")][-1].split("=", 1)[1].strip()
    if log_cb:
        log_cb(f"Evalith Python 环境就绪：{py_path}")
    return True, py_path, ""


def pick_free_port(machine: dict[str, Any], start: int = 18100, end: int = 18999) -> tuple[bool, int, str]:
    py_code = f"""import socket
for port in range({start}, {end + 1}):
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        s.bind(("127.0.0.1", port))
        s.close()
        print(port)
        break
    except OSError:
        s.close()
"""
    b64 = base64.b64encode(py_code.encode("utf-8")).decode("ascii")
    ok, out, err = _run_remote_or_local(
        machine,
        f"python3 -c \"import base64; exec(base64.b64decode('{b64}').decode())\"",
        timeout_s=10,
    )
    if not ok or not out.strip().isdigit():
        return False, 0, f"无法在目标机分配空闲端口：{err or out}"
    return True, int(out.strip()), ""


def infer_machine_gpu_count(machine: dict[str, Any] | None) -> int | None:
    """Infer physical accelerator count on a machine from probe telemetry or hardware_summary."""
    if not machine:
        return None
    probe_obj = machine.get("last_probe")
    if not isinstance(probe_obj, dict) and machine.get("last_probe_json"):
        try:
            probe_obj = json.loads(machine["last_probe_json"])
        except Exception:
            probe_obj = None
    if isinstance(probe_obj, dict):
        gpus = probe_obj.get("gpus")
        if isinstance(gpus, list) and gpus:
            max_idx = max((int(g.get("index", 0)) for g in gpus if isinstance(g, dict) and str(g.get("index", "")).isdigit()), default=-1)
            return max(len(gpus), max_idx + 1)
    hw = str(machine.get("hardware_summary") or "")
    m = re.search(r"(\d+)\s*[×xX*]", hw)
    if m:
        cnt = int(m.group(1))
        if 1 <= cnt <= 64:
            return cnt
    return None


def parse_gpu_slot_set(spec: str | None, total_gpus: int | None = None) -> set[int]:
    """Parse GPU/NPU slot specification (e.g. '0,1', '0-3', 'device=0,1', 'all') into a set of integer indices."""
    s = (spec or "").strip().lower()
    if not s:
        return set()
    for prefix in ("device=", "gpu:", "gpus:", "npu:", "npus:"):
        if s.startswith(prefix):
            s = s[len(prefix):].strip()
    if s in ("all", "*"):
        cap = total_gpus if (total_gpus is not None and total_gpus > 0) else 64
        return set(range(min(cap, 64)))
    slots: set[int] = set()
    for tok in s.split(","):
        t = tok.strip()
        if not t:
            continue
        if "-" in t:
            parts = t.split("-", 1)
            if parts[0].strip().isdigit() and parts[1].strip().isdigit():
                lo, hi = int(parts[0].strip()), int(parts[1].strip())
                if 0 <= lo <= hi < 64:
                    slots.update(range(lo, hi + 1))
            continue
        if t.isdigit():
            idx = int(t)
            if 0 <= idx < 64:
                slots.add(idx)
    return slots


def check_host_nvidia_vram_lock(
    machine: dict[str, Any],
    gpu_indices: str,
    threshold_mib: int = 4096,
) -> tuple[bool, list[dict[str, Any]], str, bool]:
    """L2 physical VRAM precheck via fast second-level `nvidia-smi` query.

    Returns `(ok, selected_gpus, error_three_part_msg, is_vram_conflict)`.
    """
    m_name = machine.get("name") or machine.get("id") or "目标节点"
    if machine.get("auth_status") == "forbidden":
        return (
            False,
            [],
            f"现状：节点「{m_name}」禁止启动容器 → 原因：该算力机器授权状态为「禁止使用 (forbidden)」 → 下一步：请改选授权状态为可用的算力节点。",
            False,
        )

    slots_probe = parse_gpu_slot_set(gpu_indices, total_gpus=infer_machine_gpu_count(machine))
    if not slots_probe:
        return (
            False,
            [],
            "现状：加速卡槽参数无效 → 原因：未解析到合法的卡号（如 0、0,1 或 all） → 下一步：请填写有效的 GPU/NPU 卡槽编号后重试。",
            False,
        )

    if (machine.get("backend") or "sm120") not in ("sm120", ""):
        return True, [], "", False

    fast_cmd = (
        "if command -v nvidia-smi >/dev/null 2>&1; then "
        "nvidia-smi --query-gpu=index,memory.used,memory.free --format=csv,noheader,nounits; "
        "else echo '__NO_NVIDIA_SMI__'; fi"
    )
    ok_smi, out_smi, err_smi = _run_remote_or_local(machine, fast_cmd, timeout_s=8)
    if not ok_smi:
        return (
            False,
            [],
            f"现状：无法在节点「{m_name}」完成宿主机物理显存预检 → 原因：{err_smi or out_smi or 'SSH/命令执行失败'} → 下一步：请检查节点网络连通性与 SSH 凭据配置。",
            False,
        )
    if "__NO_NVIDIA_SMI__" in out_smi:
        # Local non-GPU test machine or non-NVIDIA environment without nvidia-smi
        if machine.get("connection_mode") == "local":
            return True, [], "", False
        return (
            False,
            [],
            f"现状：节点「{m_name}」未检测到 nvidia-smi 工具 → 原因：目标 SM120 节点缺少 NVIDIA 驱动环境 → 下一步：请登录目标节点修复 NVIDIA 驱动后重新探测。",
            False,
        )

    gpu_map: dict[int, dict[str, Any]] = {}
    for line in out_smi.splitlines():
        parts = [p.strip() for p in line.split(",")]
        if len(parts) < 3:
            continue
        try:
            idx = int(float(parts[0]))
            used_mib = int(float(parts[1]))
            free_mib = int(float(parts[2]))
            gpu_map[idx] = {
                "index": idx,
                "name": f"GPU {idx}",
                "memUsedMiB": used_mib,
                "memFreeMiB": free_mib,
                "memTotalMiB": used_mib + free_mib,
            }
        except ValueError:
            continue

    if not gpu_map:
        return (
            False,
            [],
            f"现状：节点「{m_name}」未返回有效 GPU 显存信息 → 原因：nvidia-smi 输出为空或无法解析 → 下一步：请先在「算力机器」页面对该节点执行硬件探测确认状态。",
            False,
        )

    req_idxs = sorted(parse_gpu_slot_set(gpu_indices, total_gpus=len(gpu_map)))
    selected: list[dict[str, Any]] = []
    busy_gpus: list[dict[str, Any]] = []
    for idx in req_idxs:
        g = gpu_map.get(idx)
        if not g:
            valid_str = ",".join(str(k) for k in sorted(gpu_map.keys()))
            return (
                False,
                [],
                f"现状：请求卡槽 GPU {idx} 在节点「{m_name}」上不存在 → 原因：该节点物理卡号范围为 [{valid_str}]（共 {len(gpu_map)} 卡） → 下一步：请改选上述范围内的有效卡槽编号。",
                False,
            )
        if g["memUsedMiB"] >= threshold_mib:
            busy_gpus.append(g)
        selected.append(g)

    if busy_gpus:
        busy_desc = "、".join(
            f"GPU {g['index']}（已占用 {g['memUsedMiB']} MiB，剩余 {g['memFreeMiB']} MiB）"
            for g in busy_gpus
        )
        free_idxs = [str(k) for k, v in sorted(gpu_map.items()) if v["memUsedMiB"] < threshold_mib]
        free_hint = (
            f"建议改选当前物理显存空闲的卡槽：{','.join(free_idxs)}。"
            if free_idxs
            else "当前节点全部物理卡槽均被占用，请先释放外部占卡进程或切换其他空闲节点。"
        )
        return (
            False,
            selected,
            f"现状：节点「{m_name}」L2 宿主机物理显存预检拦截（{busy_desc}，达到或超过阈值 {threshold_mib} MiB） → 原因：目标卡槽虽无平台沙箱登记，但已被宿主机外部非受管进程占用显存，强行启动将引发 OOM 或干扰现网进程 → 下一步：{free_hint}",
            True,
        )

    return True, selected, "", False


def check_gpus_available(
    machine: dict[str, Any],
    gpu_indices: str,
    max_used_mib: int = 4096,
) -> tuple[bool, list[dict[str, Any]], str]:
    ok, selected, err, _ = check_host_nvidia_vram_lock(machine, gpu_indices, threshold_mib=max_used_mib)
    return ok, selected, err


def start_managed_sandbox(
    *,
    sandbox_id: str,
    machine: dict[str, Any],
    weight: dict[str, Any],
    base_image: dict[str, Any],
    xengine_checkout_dir: str | None,
    gpu_indices: str,
    served_model_name: str,
    launch_config: dict[str, Any] | None = None,
    ready_timeout_s: int = 240,
    log_cb=None,
) -> tuple[bool, dict[str, Any], str]:
    """Start a managed XEngine Docker container on free GPU(s) bound to 127.0.0.1:<port> and wait until /ready is 200."""
    if machine.get("auth_status") == "forbidden":
        return False, {}, f"算力机器 {machine['name']} 禁止使用，拒绝启动沙箱。"

    ok_root, root, err_root = ensure_work_root(machine)
    if not ok_root:
        return False, {}, err_root

    ok_gpu, selected_gpus, err_gpu = check_gpus_available(machine, gpu_indices)
    if not ok_gpu:
        return False, {}, err_gpu

    ok_port, port, err_port = pick_free_port(machine)
    if not ok_port:
        return False, {}, err_port

    cfg = launch_config or {}
    sizing_cfg = cfg.get("sizing_config") if isinstance(cfg.get("sizing_config"), dict) else {}
    if selected_gpus:
        req_idxs = [str(g["index"]) for g in selected_gpus]
    else:
        parsed_slots = sorted(parse_gpu_slot_set(gpu_indices, total_gpus=infer_machine_gpu_count(machine) or 1))
        req_idxs = [str(i) for i in parsed_slots] or ["0"]
    world_size = max(1, len(req_idxs))
    container_name = f"{SANDBOX_PREFIX}{sandbox_id}"
    image_uri = base_image["image_uri"]
    model_slug = sanitize_slug(served_model_name or weight["name"], "xengine-model")
    max_model_len = int(cfg.get("max_model_len") or 32768)
    max_seqs = int(cfg.get("max_seqs") or 16)
    num_kv_pages = cfg.get("num_kv_pages")
    kv_cache_dtype = (cfg.get("kv_cache_dtype") or "auto").strip()
    if sizing_cfg.get("enable_prefix_caching") is False or cfg.get("enable_prefix_caching") is False:
        enable_prefix_caching = False
    elif sizing_cfg.get("enable_prefix_caching") is True:
        enable_prefix_caching = True
    else:
        enable_prefix_caching = bool(cfg.get("enable_prefix_caching", True))
    extra_args_str = (cfg.get("extra_args") or "").strip()

    docker_parts = [
        "docker", "run", "-d",
        "--name", container_name,
        "--ipc=host",
        "--gpus", f"device={','.join(req_idxs)}",
        "-p", f"127.0.0.1:{port}:8000",
        "--entrypoint", "/usr/local/bin/xe-server",
        "-v", f"{weight['path']}:/model:ro",
        "-v", f"{root}/cache/kernels:/root/.cache",
        "-e", "HF_HOME=/tmp/hf_cache",
        "-e", "XDG_CACHE_HOME=/tmp/xdg_cache",
        "-e", "TRITON_CACHE_DIR=/root/.cache/triton",
        "-e", "TORCHINDUCTOR_CACHE_DIR=/root/.cache/torchinductor",
        "-e", "TORCH_EXTENSIONS_DIR=/root/.cache/torch_extensions",
        "-e", "FLASHINFER_WORKSPACE_BASE=/root/.cache/flashinfer",
    ]
    if sizing_cfg.get("enable_cuda_graph") is False:
        docker_parts += ["-e", "XENGINE_DISABLE_CUDA_GRAPH=1"]

    offload_cfg = cfg.get("offload_config") if isinstance(cfg.get("offload_config"), dict) else {}
    mounted_paths: set[str] = set()
    if offload_cfg:
        cpu_c = offload_cfg.get("cpu_ram") or {}
        if cpu_c.get("enabled") and cpu_c.get("quota_gb"):
            docker_parts += ["-e", f"XENGINE_CPU_OFFLOAD_GB={cpu_c['quota_gb']}"]
        disk_c = offload_cfg.get("local_disk") or {}
        if disk_c.get("enabled") and (disk_c.get("path") or "").strip():
            dp = disk_c["path"].strip()
            if dp not in mounted_paths:
                docker_parts += ["-v", f"{dp}:{dp}"]
                mounted_paths.add(dp)
            docker_parts += ["-e", f"XENGINE_DISK_KV_DIR={dp}"]
        sh_c = offload_cfg.get("shared_storage") or {}
        if sh_c.get("enabled") and (sh_c.get("path") or "").strip():
            sp = sh_c["path"].strip()
            if sp not in mounted_paths:
                docker_parts += ["-v", f"{sp}:{sp}"]
                mounted_paths.add(sp)
            docker_parts += ["-e", f"XENGINE_SHARED_KV_DIR={sp}", "-e", f"XENGINE_EXTERNAL_KV_CACHE_TYPE={sh_c.get('vendor') or 'shared'}"]

    ext_cache_type = (cfg.get("external_cache_type") or "none").strip()
    ext_cache_path = (cfg.get("external_cache_path") or "").strip()
    if ext_cache_type != "none" and ext_cache_path and ext_cache_path not in mounted_paths:
        docker_parts += [
            "-v", f"{ext_cache_path}:{ext_cache_path}",
            "-e", f"XENGINE_EXTERNAL_KV_CACHE_TYPE={ext_cache_type}",
            "-e", f"XENGINE_EXTERNAL_KV_CACHE_DIR={ext_cache_path}",
        ]

    if xengine_checkout_dir:
        # Verified contract from XEngine analyst: mount `<checkout>/worker` to `/opt/xengine/worker`
        # and set both XENGINE_WORKER_ROOT and PYTHONPATH so xe-server & standalone python use it.
        docker_parts += [
            "-v", f"{xengine_checkout_dir}/worker:/opt/xengine/worker:ro",
            "-e", "XENGINE_WORKER_ROOT=/opt/xengine/worker",
            "-e", "PYTHONPATH=/opt/xengine/worker",
        ]

    # Check if a matching pre-compiled xe-server exists in checkout target/release (optional override)
    if xengine_checkout_dir:
        ok_bin, out_bin, _ = _run_remote_or_local(
            machine,
            f"test -x {shlex.quote(xengine_checkout_dir + '/target/release/xe-server')} && echo HAS_BIN || true",
            timeout_s=8,
        )
        if ok_bin and "HAS_BIN" in out_bin:
            docker_parts += ["-v", f"{xengine_checkout_dir}/target/release/xe-server:/usr/local/bin/xe-server:ro"]

    docker_parts.append(image_uri)

    # Verified `xe-server serve` CLI args (never pass deprecated --model or --tp)
    serve_args = [
        "serve",
        "--model-dir", "/model",
        "--served-model-name", model_slug,
        "--worker-root", "/opt/xengine/worker",
        "--host", "0.0.0.0",
        "--port", "8000",
        "--world-size", str(world_size),
        "--max-model-len", str(max_model_len),
        "--max-seqs", str(max_seqs),
    ]
    if num_kv_pages:
        serve_args += ["--num-kv-pages", str(int(num_kv_pages))]
    if kv_cache_dtype and kv_cache_dtype != "auto":
        serve_args += ["--kv-cache-dtype", kv_cache_dtype]
    if sizing_cfg.get("max_num_batched_tokens") and "--max-step-tokens" not in extra_args_str:
        try:
            mbt = max(max_seqs, int(sizing_cfg["max_num_batched_tokens"]))
            serve_args += ["--max-step-tokens", str(mbt)]
        except (TypeError, ValueError):
            pass
    if sizing_cfg.get("kv_block_size") in (16, 32, 64, 128) and "--page-block-tokens" not in extra_args_str:
        serve_args += ["--page-block-tokens", str(int(sizing_cfg["kv_block_size"]))]
    if sizing_cfg.get("dp_size") in (2, 4) and "--attention-dp-width" not in extra_args_str:
        serve_args += ["--attention-dp-width", str(int(sizing_cfg["dp_size"]))]
    if enable_prefix_caching:
        serve_args.append("--enable-prefix-caching")
    else:
        serve_args.append("--no-enable-prefix-caching")
    if extra_args_str:
        serve_args += shlex.split(extra_args_str)

    full_cmd = " ".join(shlex.quote(p) for p in (docker_parts + serve_args))
    if log_cb:
        gpu_desc = ", ".join(f"GPU {g['index']} ({g['memUsedMiB']}/{g['memTotalMiB']}MiB)" for g in selected_gpus) or gpu_indices
        log_cb(f"在空闲卡 [{gpu_desc}] 启动受管沙箱容器 {container_name} (127.0.0.1:{port} -> :8000)…")
        log_cb(f"执行命令：{full_cmd}")

    # Clean stale container with same managed name if any
    _run_remote_or_local(machine, f"docker rm -f {shlex.quote(container_name)} >/dev/null 2>&1 || true", timeout_s=15)
    ok_run, out_run, err_run = _run_remote_or_local(machine, full_cmd, timeout_s=30)
    if not ok_run or not out_run.strip():
        return False, {}, f"启动容器失败：{err_run or out_run}"
    container_id = out_run.strip().splitlines()[-1][:12]
    endpoint_origin = f"http://127.0.0.1:{port}"
    if log_cb:
        log_cb(f"容器已创建 (id={container_id})，轮询 {endpoint_origin}/ready 等待模型加载就绪（最长 {ready_timeout_s}s）…")

    # Wait for /ready == 200 (and verify container stays alive + fail-fast on fatal worker errors)
    deadline = time.time() + ready_timeout_s
    last_state = ""
    poll_idx = 0
    fatal_markers = (
        "engine launch failed",
        "worker initialization failed",
        "exited prematurely",
        "SHM magic or protocol version mismatch",
        "UnsupportedCombinationError",
        "CUDA out of memory",
        "ModuleNotFoundError:",
        "ImportError:",
        "AttributeError:",
        "SyntaxError:",
    )
    while time.time() < deadline:
        poll_idx += 1
        check_cmd = (
            f"STATE=$(docker inspect -f '{{{{.State.Status}}}}' {shlex.quote(container_name)} 2>/dev/null || echo gone); "
            f"CODE=$(curl -s -o /dev/null -w '%{{http_code}}' --max-time 3 {shlex.quote(endpoint_origin + '/ready')} || echo 000); "
            f"echo \"$STATE|$CODE\""
        )
        ok_c, out_c, _ = _run_remote_or_local(machine, check_cmd, timeout_s=10)
        parts = out_c.strip().split("|")
        c_state = parts[0] if parts else "unknown"
        http_code = parts[1] if len(parts) > 1 else "000"
        if http_code == "200":
            # Verify /v1/models responds
            ok_m, out_m, _ = _run_remote_or_local(
                machine,
                f"curl -sf --max-time 5 {shlex.quote(endpoint_origin + '/v1/models')}",
                timeout_s=10,
            )
            if ok_m:
                if log_cb:
                    log_cb(f"受管沙箱已就绪：{endpoint_origin} (model={model_slug})")
                return True, {
                    "container_name": container_name,
                    "container_id": container_id,
                    "serve_port": port,
                    "endpoint_url": endpoint_origin,
                    "served_model_name": model_slug,
                }, ""
        if c_state in ("exited", "dead", "gone"):
            _, tail_logs, _ = _run_remote_or_local(
                machine,
                f"docker logs --tail 60 {shlex.quote(container_name)} 2>&1 || true",
                timeout_s=12,
            )
            _run_remote_or_local(machine, f"docker rm -f {shlex.quote(container_name)} >/dev/null 2>&1 || true", timeout_s=12)
            return False, {}, f"沙箱容器异常退出 (state={c_state})。最后日志：\n{tail_logs[-1500:]}"

        # Fail-fast: inspect container logs every 2 polls (~10s) to catch worker crash while xe-server stays alive
        if poll_idx >= 2 and poll_idx % 2 == 0:
            _, tail_logs, _ = _run_remote_or_local(
                machine,
                f"docker logs --tail 40 {shlex.quote(container_name)} 2>&1 || true",
                timeout_s=10,
            )
            hit_marker = next((mk for mk in fatal_markers if mk in tail_logs), None)
            if hit_marker:
                if log_cb:
                    log_cb(f"[FAIL-FAST] 检测到容器致命启动异常 ({hit_marker})，立即销毁沙箱释卡：\n{tail_logs[-1200:]}")
                _run_remote_or_local(machine, f"docker rm -f {shlex.quote(container_name)} >/dev/null 2>&1 || true", timeout_s=12)
                return False, {}, f"沙箱启动失败（检测到 {hit_marker}），已自动销毁容器释放显存。容器日志：\n{tail_logs[-1500:]}"
            if log_cb and tail_logs.strip():
                last_ln = [ln.strip() for ln in tail_logs.splitlines() if ln.strip()][-1]
                log_cb(f"[沙箱加载进度] {last_ln[:220]}")

        if c_state != last_state and log_cb:
            log_cb(f"等待模型加载中 (container={c_state}, /ready={http_code})…")
            last_state = c_state
        time.sleep(5)

    # Timed out -> collect logs and stop container so GPU is never leaked
    _, tail_logs, _ = _run_remote_or_local(
        machine,
        f"docker logs --tail 50 {shlex.quote(container_name)} 2>&1 || true",
        timeout_s=12,
    )
    _run_remote_or_local(machine, f"docker rm -f {shlex.quote(container_name)} >/dev/null 2>&1 || true", timeout_s=12)
    return False, {}, f"等待沙箱就绪超时（{ready_timeout_s}s），已自动销毁容器释放显存。最后日志：\n{tail_logs[-1000:]}"


def check_sandbox_health(machine: dict[str, Any], sandbox: dict[str, Any]) -> tuple[bool, dict[str, Any], str]:
    cname = sandbox["container_name"]
    origin = normalize_openai_origin(sandbox["endpoint_url"])
    cmd = (
        f"STATE=$(docker inspect -f '{{{{.State.Status}}}}' {shlex.quote(cname)} 2>/dev/null || echo gone); "
        f"READY=$(curl -s -o /dev/null -w '%{{http_code}}' --max-time 3 {shlex.quote(origin + '/ready')} || echo 000); "
        f"MODELS=$(curl -s --max-time 4 {shlex.quote(origin + '/v1/models')} 2>/dev/null || echo ''); "
        f"echo \"STATE=$STATE\"; echo \"READY=$READY\"; echo \"MODELS=$MODELS\""
    )
    ok, out, err = _run_remote_or_local(machine, cmd, timeout_s=12)
    if not ok:
        return False, {"container_state": "unreachable", "ready_code": "000"}, err
    state = "gone"
    ready_code = "000"
    models_raw = ""
    for ln in out.splitlines():
        if ln.startswith("STATE="):
            state = ln[6:].strip()
        elif ln.startswith("READY="):
            ready_code = ln[6:].strip()
        elif ln.startswith("MODELS="):
            models_raw = ln[7:].strip()
    is_healthy = state == "running" and ready_code == "200"
    return is_healthy, {"container_state": state, "ready_code": ready_code, "models_raw": models_raw[:400]}, "" if is_healthy else f"state={state}, /ready={ready_code}"


def get_sandbox_logs(machine: dict[str, Any], sandbox: dict[str, Any], tail: int = 160) -> tuple[bool, str, str]:
    cname = sandbox["container_name"]
    ok, out, err = _run_remote_or_local(
        machine,
        f"docker logs --tail {int(tail)} {shlex.quote(cname)} 2>&1",
        timeout_s=12,
    )
    if not ok and not out:
        return False, "", err or "无法获取容器日志（容器可能已删除）"
    return True, out or err, ""


def stop_managed_sandbox(machine: dict[str, Any], sandbox: dict[str, Any]) -> tuple[bool, str]:
    cname = sandbox["container_name"]
    if not cname.startswith(SANDBOX_PREFIX):
        return False, f"安全拦截：拒绝停止非受管前缀 ({SANDBOX_PREFIX}) 的容器 {cname}"
    ok, out, err = _run_remote_or_local(
        machine,
        f"docker rm -f {shlex.quote(cname)} 2>&1 || true",
        timeout_s=20,
    )
    if not ok and "No such container" not in (err + out):
        return False, f"停止容器失败：{err or out}"
    return True, ""


def proxy_chat_via_machine(
    machine: dict[str, Any],
    endpoint_url: str,
    model: str,
    prompt: str,
    max_tokens: int = 512,
    api_key: str = "",
    timeout_s: int = 90,
) -> tuple[bool, dict[str, Any], str]:
    """Execute a real /v1/chat/completions call FROM the target machine so loopback sandboxes work without public ports."""
    origin = normalize_openai_origin(endpoint_url)
    target_url = f"{origin}/v1/chat/completions"
    req_obj = {
        "url": target_url,
        "model": model,
        "prompt": prompt,
        "max_tokens": max_tokens,
        "api_key": api_key,
        "timeout_s": timeout_s,
    }
    req_b64 = base64.b64encode(json.dumps(req_obj, ensure_ascii=False).encode("utf-8")).decode("ascii")
    py_script = f"""import base64, json, time, urllib.request, urllib.error
cfg = json.loads(base64.b64decode('{req_b64}').decode('utf-8'))
headers = {{'Content-Type': 'application/json'}}
if cfg.get('api_key'):
    headers['Authorization'] = 'Bearer ' + cfg['api_key']
payload = json.dumps({{
    'model': cfg['model'],
    'messages': [{{'role': 'user', 'content': cfg['prompt']}}],
    'max_tokens': cfg['max_tokens'],
    'temperature': 0.2,
}}, ensure_ascii=False).encode('utf-8')
req = urllib.request.Request(cfg['url'], data=payload, headers=headers, method='POST')
t0 = time.perf_counter()
try:
    with urllib.request.urlopen(req, timeout=cfg['timeout_s']) as resp:
        raw = resp.read().decode('utf-8', errors='replace')
        dt_ms = round((time.perf_counter() - t0) * 1000)
        data = json.loads(raw)
        choice = (data.get('choices') or [{{}}])[0]
        msg = choice.get('message') or {{}}
        content = msg.get('content') or ''
        reasoning = msg.get('reasoning_content') or ''
        usage = data.get('usage') or {{}}
        print(json.dumps({{
            'ok': True,
            'elapsedMs': dt_ms,
            'reply': content,
            'reasoning': reasoning,
            'finishReason': choice.get('finish_reason'),
            'usage': usage,
            'endpoint': cfg['url'],
        }}, ensure_ascii=False))
except urllib.error.HTTPError as e:
    body = e.read().decode('utf-8', errors='replace')[:400]
    print(json.dumps({{'ok': False, 'error': f'HTTP {{e.code}}: {{body}}'}}, ensure_ascii=False))
except Exception as e:
    print(json.dumps({{'ok': False, 'error': str(e)}}, ensure_ascii=False))
"""
    script_b64 = base64.b64encode(py_script.encode("utf-8")).decode("ascii")
    ok, out, err = _run_remote_or_local(
        machine,
        f"python3 -c \"import base64; exec(base64.b64decode('{script_b64}').decode())\"",
        timeout_s=timeout_s + 15,
    )
    if not ok:
        return False, {}, f"经目标机 {machine['name']} 代理请求失败：{err or out}"
    try:
        parsed = json.loads(out.strip().splitlines()[-1])
    except Exception:
        return False, {}, f"目标机返回非 JSON 响应：{out[:300]}"
    if not parsed.get("ok"):
        return False, {}, parsed.get("error") or "请求失败"
    return True, parsed, ""


def compute_expiry_utc(hours: int) -> str:
    return (datetime.now(timezone.utc) + timedelta(hours=max(1, hours))).strftime("%Y-%m-%dT%H:%M:%SZ")


def compute_expiry_utc_minutes(minutes: int) -> str:
    return (datetime.now(timezone.utc) + timedelta(minutes=max(1, int(minutes)))).strftime("%Y-%m-%dT%H:%M:%SZ")


def reap_expired_sandboxes() -> int:
    """Stop and mark any managed sandbox whose expires_at timestamp has passed."""
    now = utc_now()
    conn = get_conn()
    reaped = 0
    try:
        rows = conn.execute(
            """
            SELECT s.*, m.connection_mode, m.ssh_host, m.ssh_port, m.ssh_user,
                   m.ssh_auth_type, m.ssh_key_path, m.ssh_password, m.name AS machine_name,
                   m.auth_status, m.work_root
            FROM sandboxes s
            JOIN machines m ON m.id = s.machine_id
            WHERE s.status IN ('running', 'starting') AND s.expires_at IS NOT NULL AND s.expires_at <= ?
            """,
            (now,),
        ).fetchall()
        for r in rows:
            d = dict(r)
            machine = {
                "id": d["machine_id"],
                "name": d["machine_name"],
                "connection_mode": d["connection_mode"],
                "ssh_host": d["ssh_host"],
                "ssh_port": d["ssh_port"],
                "ssh_user": d["ssh_user"],
                "ssh_auth_type": d["ssh_auth_type"],
                "ssh_key_path": d["ssh_key_path"],
                "ssh_password": d["ssh_password"],
                "auth_status": d["auth_status"],
                "work_root": d["work_root"],
            }
            ok_stop, err_stop = stop_managed_sandbox(machine, d)
            if ok_stop:
                conn.execute(
                    "UPDATE sandboxes SET status = 'stopped', health_ok = 0, stopped_at = ?, error_message = '超过空闲超时自动回收释放 GPU', updated_at = ? WHERE id = ?",
                    (now, now, d["id"]),
                )
                reaped += 1
            else:
                conn.execute(
                    "UPDATE sandboxes SET error_message = ?, updated_at = ? WHERE id = ?",
                    (f"超时自动回收重试中（{(err_stop or 'SSH 暂不可达')[:200]}）", now, d["id"]),
                )
        conn.commit()
    finally:
        conn.close()
    return reaped
