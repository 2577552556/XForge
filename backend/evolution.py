"""Unified Local-Git Evolution Workspace, Air-Gapped Export Bundle (.bundle + .patch + Privacy Gate),
and Online Upstream Branch Push for XForge.

Both offline (air-gapped) and online environments share the exact same local Git evolution engine:
  - Offline: import bundle/archive -> evolve on local Git branch -> privacy scan -> export `.tar.gz` bundle -> merge upstream
  - Online:  fetch remote Git -> evolve on local Git branch -> privacy scan -> `git push` to upstream remote
"""
from __future__ import annotations

import hashlib
import io
import json
import re
import shlex
import subprocess
import tarfile
import tempfile
from pathlib import Path
from typing import Any

from .db import get_conn, get_db_path, utc_now
from .git_lineage import _ensure_component_lineage_repo, _ref_sha, sync_single_version_lineage
from .offline import sha256_file
from .prober import _run_remote_or_local, build_ssh_command
from .sandbox import ensure_work_root, get_work_root, sanitize_slug, sync_component_version

_EMPTY_GIT_TREE_SHA = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"


def get_exports_root() -> Path:
    p = get_db_path().parent / "exports"
    p.mkdir(parents=True, exist_ok=True)
    return p


def get_workspaces_root() -> Path:
    p = get_db_path().parent / "evolution_workspaces"
    p.mkdir(parents=True, exist_ok=True)
    return p


# ── Privacy & Leakage Scanner (Fail-Closed Gate before Export / Push) ──

_PRIVACY_RULES: list[tuple[str, re.Pattern[str]]] = [
    ("私钥块", re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----")),
    (
        "API Key / Bearer Token",
        re.compile(
            r"(?:\b(?:sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{12,}|github_pat_[A-Za-z0-9_]{12,}|gho_[A-Za-z0-9]{12,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16})\b|Bearer\s+[A-Za-z0-9._-]{12,})"
        ),
    ),
    ("内网/公网敏感 IP", re.compile(r"\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|117\.160\.\d{1,3}\.\d{1,3})\b")),
    ("宿主机个人目录路径", re.compile(r"(?:/Users/[A-Za-z0-9._-]+/|/home/[A-Za-z0-9._-]+/\.ssh/|/root/\.ssh/)")),
    ("明文密码赋值", re.compile(r"(?i)(?:ssh_password|db_password|api_secret|secret_key)\s*[:=]\s*['\"][^'\"]{6,}['\"]")),
]


def mask_diagnostic_secrets(text: str) -> str:
    """Redact PEM private keys, API keys, Bearer tokens, and secret assignments for WIP diagnostic diffs."""
    if not text:
        return ""
    masked = re.sub(
        r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----",
        "[REDACTED_SECRET]",
        text,
    )
    masked = re.sub(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----", "[REDACTED_SECRET]", masked)
    masked = re.sub(r"Bearer\s+[A-Za-z0-9._-]{12,}", "[REDACTED_SECRET]", masked)
    masked = re.sub(r"\bsk-[A-Za-z0-9_-]{12,}\b", "[REDACTED_SECRET]", masked)
    masked = re.sub(
        r"\b(?:ghp_[A-Za-z0-9]{12,}|github_pat_[A-Za-z0-9_]{12,}|gho_[A-Za-z0-9]{12,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16})\b",
        "[REDACTED_SECRET]",
        masked,
    )
    masked = re.sub(
        r"(?i)((?:ssh_password|db_password|api_secret|secret_key|api_key|access_token|password)\s*[:=]\s*['\"])([^'\"]{6,})(['\"])",
        r"\1[REDACTED_SECRET]\3",
        masked,
    )
    return masked


def scan_diff_for_privacy(diff_text: str) -> dict[str, Any]:
    """Scan added lines (`+...`) of a git diff/patch for customer IPs, host paths, or secrets."""
    findings: list[dict[str, str]] = []
    cur_file = ""
    for raw_ln in (diff_text or "").splitlines():
        if raw_ln.startswith("+++ b/"):
            cur_file = raw_ln[6:].strip()
            continue
        if not raw_ln.startswith("+") or raw_ln.startswith("+++"):
            continue
        added = raw_ln[1:]
        for label, pat in _PRIVACY_RULES:
            m = pat.search(added)
            if m:
                findings.append({
                    "rule": label,
                    "file": cur_file or "(patch)",
                    "sample": m.group(0)[:64],
                })
                if len(findings) >= 25:
                    break
        if len(findings) >= 25:
            break

    if not findings:
        return {"ok": True, "findings": [], "report": "隐私脱敏扫描通过：未在新增变更中发现内网 IP、宿主机私钥路径或明文密钥。"}
    lines = [f"拦截到 {len(findings)} 处潜在敏感信息："]
    for f in findings[:12]:
        lines.append(f"- [{f['rule']}] {f['file']}: `{f['sample']}`")
    return {"ok": False, "findings": findings, "report": "\n".join(lines)}


def _run_git_cmd(repo_path: str, git_args: str, machine: dict[str, Any] | None = None, timeout_s: int = 30) -> tuple[bool, str, str]:
    cmd = f"git -C {shlex.quote(repo_path)} {git_args}"
    if machine is None:
        try:
            proc = subprocess.run(["bash", "-lc", cmd], capture_output=True, text=True, timeout=timeout_s)
            return proc.returncode == 0, proc.stdout, proc.stderr
        except subprocess.TimeoutExpired:
            return False, "", f"git 命令执行超时（>{timeout_s}s）"
        except Exception as exc:
            return False, "", str(exc)
    return _run_remote_or_local(machine, cmd, timeout_s=timeout_s)


def _lookup_version_id_by_artifact_path(repo_path: str, machine: dict[str, Any] | None = None) -> str:
    """Reverse-lookup `component_versions.id` when user passed a snapshot `repo_path` without `component_version_id`."""
    norm = (repo_path or "").strip().rstrip("/")
    if not norm:
        return ""
    mid = str((machine or {}).get("id") or "").strip()
    conn = get_conn()
    try:
        row = conn.execute(
            """
            SELECT id FROM component_versions
            WHERE RTRIM(artifact_path, '/') = ?
            ORDER BY CASE WHEN artifact_machine_id = ? THEN 0 ELSE 1 END, updated_at DESC
            LIMIT 1
            """,
            (norm, mid),
        ).fetchone()
        return str(row["id"]) if row else ""
    finally:
        conn.close()


def _inspect_component_version_lineage(ver_id: str, base_commit: str = "") -> dict[str, Any]:
    """Inspect a registered `component_version_id` directly from controller `<data>/lineage/<component>` mirror."""
    vid = (ver_id or "").strip()
    if not vid:
        return {"ok": False, "error": "组件版本 ID 为空"}

    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM component_versions WHERE id = ?", (vid,)).fetchone()
        if not row:
            return {"ok": False, "error": f"未找到组件版本：{vid}"}

        sync_res = sync_single_version_lineage(conn, vid, force=False)
        row = conn.execute("SELECT * FROM component_versions WHERE id = ?", (vid,)).fetchone()
        v = dict(row)
        comp = v["component"]
        lineage_repo = _ensure_component_lineage_repo(comp)
        head_ref = f"refs/xforge/{vid}"
        head_sha = _ref_sha(lineage_repo, head_ref)
        if not head_sha:
            return {
                "ok": False,
                "error": str(sync_res.get("error") or f"组件版本 {vid} 尚未同步到本地 Git 谱系库"),
            }

        def _resolve_lineage_base(v_dict: dict[str, Any]) -> tuple[str, bool]:
            req_base = (base_commit or "").strip()
            if req_base:
                if req_base.startswith("ver-"):
                    b_ver_sha = _ref_sha(lineage_repo, f"refs/xforge/{req_base}")
                    if not b_ver_sha:
                        sync_single_version_lineage(conn, req_base, force=False)
                        b_ver_sha = _ref_sha(lineage_repo, f"refs/xforge/{req_base}")
                    if b_ver_sha:
                        return b_ver_sha, False
                b_explicit = _ref_sha(lineage_repo, f"{req_base}^{{commit}}")
                if b_explicit and b_explicit != head_sha:
                    return b_explicit, False

            parent_id = str(v_dict.get("parent_version_id") or "").strip()
            if parent_id and parent_id != vid:
                p_sha = _ref_sha(lineage_repo, f"refs/xforge/{parent_id}")
                if not p_sha:
                    sync_single_version_lineage(conn, parent_id, force=False)
                    p_sha = _ref_sha(lineage_repo, f"refs/xforge/{parent_id}")
                if p_sha:
                    return p_sha, False

            up_sha = _ref_sha(lineage_repo, f"refs/xforge-upstream/{vid}")
            if up_sha and up_sha != head_sha:
                return up_sha, False

            db_base = str(v_dict.get("base_commit") or "").strip()
            if db_base:
                b_db = _ref_sha(lineage_repo, f"{db_base}^{{commit}}")
                if b_db and b_db != head_sha:
                    return b_db, False

            p1 = _ref_sha(lineage_repo, f"{head_sha}^")
            if p1:
                return p1, False

            if up_sha:
                return up_sha, False

            # Orphan snapshot without cached parent ref (e.g. Day-0 / Opt snapshot whose parent was uncached remote git)
            if vid.startswith(("ver-day0-", "ver-opt-", "ver-fork-")) or parent_id:
                return _EMPTY_GIT_TREE_SHA, True

            return head_sha, False

        base_sha, is_root_export = _resolve_lineage_base(v)
        if not is_root_export and base_sha == head_sha and (v.get("source_type") or "git") != "git":
            # Re-sync once with force=True in case new edits/commits were written to artifact_path after registration
            sync_single_version_lineage(conn, vid, force=True)
            row = conn.execute("SELECT * FROM component_versions WHERE id = ?", (vid,)).fetchone()
            v = dict(row)
            head_sha = _ref_sha(lineage_repo, head_ref) or head_sha
            base_sha, is_root_export = _resolve_lineage_base(v)

        remote_url = str(v.get("repo_url") or "").strip()
        if not remote_url:
            def_row = conn.execute(
                "SELECT repo_url FROM component_versions WHERE component = ? AND repo_url != '' ORDER BY is_default DESC, created_at ASC LIMIT 1",
                (comp,),
            ).fetchone()
            if def_row:
                remote_url = str(def_row["repo_url"] or "").strip()
    finally:
        conn.close()

    log_range = head_ref if is_root_export else f"{base_sha}..{head_ref}"
    lp = subprocess.run(
        ["git", "-C", str(lineage_repo), "log", "--format=%H|%h|%an|%ai|%s", log_range],
        capture_output=True,
        text=True,
        timeout=15,
    )
    commits: list[dict[str, str]] = []
    if lp.returncode == 0:
        for ln in lp.stdout.splitlines():
            parts = ln.split("|", 4)
            if len(parts) == 5:
                commits.append({
                    "sha": parts[0],
                    "short": parts[1],
                    "author": parts[2],
                    "date": parts[3],
                    "subject": parts[4],
                })

    sp = subprocess.run(
        ["git", "-C", str(lineage_repo), "diff", "--stat", f"{base_sha}..{head_ref}"],
        capture_output=True,
        text=True,
        timeout=15,
    )
    diff_stat = sp.stdout.strip() if sp.returncode == 0 else ""

    raw_branch = str(v.get("git_branch") or v.get("git_ref") or "").strip()
    if not raw_branch or raw_branch in ("HEAD", "detached", "local", "builtin"):
        branch = f"xforge/{vid}"
    else:
        branch = raw_branch

    return {
        "ok": True,
        "repoPath": str(lineage_repo),
        "machineName": "XForge 控制面 (Git 谱系库)",
        "componentVersionId": vid,
        "headRef": head_ref,
        "isRootExport": is_root_export,
        "branch": branch,
        "baseCommit": base_sha,
        "headCommit": head_sha,
        "remoteUrl": remote_url,
        "dirtyCount": 0,
        "commitCount": len(commits),
        "commits": commits,
        "diffStat": diff_stat,
    }


def inspect_git_repo(
    repo_path: str = "",
    machine: dict[str, Any] | None = None,
    base_commit: str = "",
    component_version_id: str = "",
) -> dict[str, Any]:
    """Inspect a local/SSH Git repository or fall back seamlessly to controller Git lineage via `component_version_id`."""
    rp = (repo_path or "").strip()
    vid = (component_version_id or "").strip()

    if not rp:
        if vid:
            return _inspect_component_version_lineage(vid, base_commit=base_commit)
        return {"ok": False, "error": "仓库路径为空"}

    base = (base_commit or "").strip()
    probe = f"""set -e
REPO={shlex.quote(rp)}
if [ ! -d "$REPO/.git" ] && [ ! -f "$REPO/.git" ]; then
  echo "__NOT_GIT__"
  exit 2
fi
HEAD_SHA=$(git -C "$REPO" rev-parse HEAD)
BRANCH=$(git -C "$REPO" rev-parse --abbrev-ref HEAD 2>/dev/null || echo "detached")
DIRTY=$(git -C "$REPO" status --porcelain | wc -l | tr -d ' ')
REMOTE_URL=$(git -C "$REPO" remote get-url origin 2>/dev/null || true)
BASE_REQ={shlex.quote(base)}
if [ -n "$BASE_REQ" ]; then
  BASE_SHA=$(git -C "$REPO" rev-parse "$BASE_REQ^{{commit}}" 2>/dev/null || true)
else
  # Prefer xforge-base tag, then origin/main merge-base, then root commit
  BASE_SHA=$(git -C "$REPO" rev-parse "refs/tags/xforge-base^{{commit}}" 2>/dev/null || true)
  if [ -z "$BASE_SHA" ]; then
    BASE_SHA=$(git -C "$REPO" merge-base HEAD origin/main 2>/dev/null || git -C "$REPO" merge-base HEAD origin/master 2>/dev/null || true)
  fi
  if [ -z "$BASE_SHA" ] || [ "$BASE_SHA" = "$HEAD_SHA" ]; then
    BASE_SHA=$(git -C "$REPO" rev-list --max-parents=0 HEAD | tail -n 1)
  fi
fi
if [ -z "$BASE_SHA" ]; then
  echo "__BAD_BASE__"
  exit 3
fi
echo "__HEAD__=$HEAD_SHA"
echo "__BASE__=$BASE_SHA"
echo "__BRANCH__=$BRANCH"
echo "__DIRTY__=$DIRTY"
echo "__REMOTE__=$REMOTE_URL"
echo "__COMMITS_BEGIN__"
git -C "$REPO" log --format="%H|%h|%an|%ai|%s" "$BASE_SHA..$HEAD_SHA" 2>/dev/null || true
echo "__COMMITS_END__"
echo "__STAT_BEGIN__"
git -C "$REPO" diff --stat "$BASE_SHA..$HEAD_SHA" 2>/dev/null || true
echo "__STAT_END__"
"""
    if machine is None:
        proc = subprocess.run(["bash", "-lc", probe], capture_output=True, text=True, timeout=25)
        ok, out, err = proc.returncode == 0, proc.stdout, proc.stderr
    else:
        ok, out, err = _run_remote_or_local(machine, probe, timeout_s=25)

    direct_res: dict[str, Any]
    if "__NOT_GIT__" in out:
        direct_res = {"ok": False, "error": f"目录 {rp} 不是有效的 Git 仓库（缺少 .git）"}
    elif "__BAD_BASE__" in out:
        direct_res = {"ok": False, "error": f"无法解析指定的基线 Commit：{base}"}
    elif not ok:
        direct_res = {"ok": False, "error": f"检查 Git 仓库失败：{(err or out)[-300:]}"}
    else:
        head_sha = base_sha = branch = remote_url = ""
        dirty = 0
        commits: list[dict[str, str]] = []
        stat_lines: list[str] = []
        mode = None
        for ln in out.splitlines():
            if ln == "__COMMITS_BEGIN__":
                mode = "commits"; continue
            if ln == "__COMMITS_END__":
                mode = None; continue
            if ln == "__STAT_BEGIN__":
                mode = "stat"; continue
            if ln == "__STAT_END__":
                mode = None; continue
            if mode == "commits":
                parts = ln.split("|", 4)
                if len(parts) == 5:
                    commits.append({"sha": parts[0], "short": parts[1], "author": parts[2], "date": parts[3], "subject": parts[4]})
            elif mode == "stat":
                stat_lines.append(ln)
            elif ln.startswith("__HEAD__="):
                head_sha = ln.split("=", 1)[1].strip()
            elif ln.startswith("__BASE__="):
                base_sha = ln.split("=", 1)[1].strip()
            elif ln.startswith("__BRANCH__="):
                branch = ln.split("=", 1)[1].strip()
            elif ln.startswith("__DIRTY__="):
                dirty = int(ln.split("=", 1)[1].strip() or "0")
            elif ln.startswith("__REMOTE__="):
                remote_url = ln.split("=", 1)[1].strip()

        direct_res = {
            "ok": True,
            "repoPath": rp,
            "machineName": machine["name"] if machine else "XForge 控制面",
            "branch": branch,
            "baseCommit": base_sha,
            "headCommit": head_sha,
            "remoteUrl": remote_url,
            "dirtyCount": dirty,
            "commitCount": len(commits),
            "commits": commits,
            "diffStat": "\n".join(stat_lines).strip(),
        }

    if direct_res.get("ok") and int(direct_res.get("commitCount") or 0) > 0:
        return direct_res

    # Fallback to controller Git lineage repository when component_version_id is given or repo_path is registered in component_versions
    fallback_vid = vid or _lookup_version_id_by_artifact_path(rp, machine=machine)
    if fallback_vid:
        lin_res = _inspect_component_version_lineage(fallback_vid, base_commit=base_commit)
        if lin_res.get("ok") and (not direct_res.get("ok") or int(lin_res.get("commitCount") or 0) > 0):
            return lin_res

    return direct_res


def init_evolution_workspace(
    comp_row: dict[str, Any],
    branch_name: str,
    target_machine: dict[str, Any] | None = None,
) -> tuple[bool, dict[str, Any], str]:
    """Initialize a clean local Git evolution workspace & branch from any component version (offline or online)."""
    comp_name = comp_row.get("component") or "xengine"
    slug = sanitize_slug(branch_name or f"{comp_name}-opt", fallback="opt")
    git_branch = f"xforge/evolve/{slug}"

    if target_machine is not None:
        if target_machine.get("auth_status") == "forbidden":
            return False, {}, "目标算力机禁止使用"
        ok_root, root, err_root = ensure_work_root(target_machine)
        if not ok_root:
            return False, {}, err_root
        run_dir = f"{root}/evolution/{slug}"
        ok_s, repo_dir, err_s = sync_component_version(
            target_machine,
            comp_row,
            run_dir,
            locked_sha=comp_row.get("resolved_sha") or "",
        )
        if not ok_s:
            return False, {}, err_s

        init_script = f"""set -e
REPO={shlex.quote(repo_dir)}
if [ ! -d "$REPO/.git" ]; then
  git -C "$REPO" init
  git -C "$REPO" config user.name "XForge Local"
  git -C "$REPO" config user.email "xforge@local"
  git -C "$REPO" add -A
  git -C "$REPO" commit -m "chore: import offline baseline {comp_row.get('name', comp_name)}"
fi
BASE_SHA=$(git -C "$REPO" rev-parse HEAD)
git -C "$REPO" tag -f xforge-base "$BASE_SHA" >/dev/null 2>&1 || true
git -C "$REPO" checkout -B {shlex.quote(git_branch)} "$BASE_SHA"
echo "__BASE__=$BASE_SHA"
echo "__BRANCH__={git_branch}"
echo "__REPO__=$REPO"
"""
        ok_i, out_i, err_i = _run_remote_or_local(target_machine, init_script, timeout_s=60)
        if not ok_i or "__BASE__=" not in out_i:
            return False, {}, f"在目标机初始化演化 Git 分支失败：{(err_i or out_i)[-300:]}"
        base_sha = [ln for ln in out_i.splitlines() if ln.startswith("__BASE__=")][-1].split("=", 1)[1].strip()
        return True, {
            "repoPath": repo_dir,
            "branchName": git_branch,
            "baseCommit": base_sha,
            "machineId": target_machine["id"],
            "machineName": target_machine["name"],
        }, ""

    # Initialize on XForge controller local filesystem
    ws_dir = get_workspaces_root() / f"{comp_name}-{slug}"
    if ws_dir.exists():
        return False, {}, f"演化工作区目录已存在：{ws_dir}，请换一个新的分支名"

    src_type = comp_row.get("source_type") or "git"
    art_path = (comp_row.get("artifact_path") or "").strip()

    try:
        if src_type == "git":
            repo_url = comp_row.get("repo_url") or ""
            git_ref = comp_row.get("resolved_sha") or comp_row.get("git_ref") or "main"
            cache_dir = get_db_path().parent / "repos" / comp_name
            if (cache_dir / ".git").exists():
                subprocess.run(["git", "clone", str(cache_dir), str(ws_dir)], check=True, capture_output=True, text=True, timeout=60)
                if repo_url:
                    subprocess.run(["git", "-C", str(ws_dir), "remote", "set-url", "origin", repo_url], capture_output=True, timeout=10)
            else:
                subprocess.run(["git", "clone", "--depth", "1", repo_url, str(ws_dir)], check=True, capture_output=True, text=True, timeout=120)
            subprocess.run(["git", "-C", str(ws_dir), "checkout", "--detach", git_ref], capture_output=True, timeout=20)
        else:
            src = Path(art_path).expanduser()
            if not src.exists():
                return False, {}, f"控制面离线制品不存在：{src}"
            if src.name.lower().endswith(".bundle"):
                subprocess.run(["git", "clone", str(src), str(ws_dir)], check=True, capture_output=True, text=True, timeout=90)
            elif src.is_dir():
                if (src / ".git").exists():
                    subprocess.run(["git", "clone", str(src), str(ws_dir)], check=True, capture_output=True, text=True, timeout=90)
                else:
                    ws_dir.mkdir(parents=True, exist_ok=True)
                    subprocess.run(["cp", "-a", f"{src}/.", str(ws_dir)], check=True, capture_output=True, timeout=90)
            else:
                ws_dir.mkdir(parents=True, exist_ok=True)
                with tempfile.TemporaryDirectory() as tmpd:
                    if src.name.lower().endswith(".zip"):
                        import zipfile
                        with zipfile.ZipFile(src, "r") as zf:
                            zf.extractall(tmpd)
                    else:
                        with tarfile.open(src, "r:*") as tf:
                            tf.extractall(tmpd)
                    entries = list(Path(tmpd).iterdir())
                    src_root = entries[0] if (len(entries) == 1 and entries[0].is_dir()) else Path(tmpd)
                    subprocess.run(["cp", "-a", f"{src_root}/.", str(ws_dir)], check=True, capture_output=True, timeout=90)

        if not (ws_dir / ".git").exists():
            subprocess.run(["git", "-C", str(ws_dir), "init"], check=True, capture_output=True, timeout=15)
            subprocess.run(["git", "-C", str(ws_dir), "config", "user.name", "XForge Local"], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(ws_dir), "config", "user.email", "xforge@local"], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(ws_dir), "add", "-A"], check=True, capture_output=True, timeout=30)
            subprocess.run(
                ["git", "-C", str(ws_dir), "commit", "-m", f"chore: import offline baseline {comp_row.get('name', comp_name)}"],
                check=True,
                capture_output=True,
                timeout=30,
            )

        base_sha = subprocess.check_output(["git", "-C", str(ws_dir), "rev-parse", "HEAD"], text=True, timeout=10).strip()
        subprocess.run(["git", "-C", str(ws_dir), "tag", "-f", "xforge-base", base_sha], capture_output=True, timeout=10)
        subprocess.run(["git", "-C", str(ws_dir), "checkout", "-B", git_branch, base_sha], check=True, capture_output=True, timeout=15)
        return True, {
            "repoPath": str(ws_dir),
            "branchName": git_branch,
            "baseCommit": base_sha,
            "machineId": "",
            "machineName": "XForge 控制面",
        }, ""
    except Exception as exc:
        return False, {}, f"初始化本地 Git 演化工作区失败：{exc}"


def _build_merge_guide(
    *,
    component: str,
    export_id: str,
    export_mode: str,
    branch_name: str,
    base_commit: str,
    head_commit: str,
    commit_count: int,
    remote_url: str = "",
    pushed_ref: str = "",
) -> str:
    if export_mode == "online_push":
        return f"""# 在线分支合并指引 ({component} · {export_id})

该演化分支已通过隐私脱敏门禁并推送至上游仓库：

- **上游仓库**：`{remote_url}`
- **推送分支**：`{pushed_ref}`
- **基线 Commit**：`{base_commit}`
- **优化后 HEAD**：`{head_commit}`（共 `{commit_count}` 个提交）

## 合并回主干命令
```bash
git fetch origin {pushed_ref}
git checkout main
git merge --no-ff origin/{pushed_ref} -m "merge: {component} evolution {export_id}"
```
"""

    if export_mode == "squash_patch":
        return f"""# 离线演化单补丁回合上游指引 ({component} · {export_id})

- **基线 Commit**：`{base_commit}`
- **优化后 HEAD**：`{head_commit}`（原 `{commit_count}` 个提交已汇总为单个补丁）

## 在有网环境合并到上游仓库
```bash
tar -xzf {export_id}-{component}-evolution.tar.gz
cd <你的上游 {component} 仓库>
git checkout -b merge/{export_id} {base_commit}
git apply --3way ../evolution-squashed.patch
git add -A && git commit -m "feat({component}): merge offline evolution {export_id}"
# 随后合入 main 或提交 Pull Request
```
"""

    return f"""# 离线演化成果包回合上游指引 ({component} · {export_id})

本成果包包含完整 Git Bundle（`evolution.bundle`）与标准补丁集（`patches/*.patch`），可零冲突无损回合到在线上游仓库。

- **演化分支**：`{branch_name}`
- **基线 Commit**：`{base_commit}`
- **优化后 HEAD**：`{head_commit}`（共 `{commit_count}` 个提交）

## 方式一：使用 `git bundle` 完整保留 Commit 历史（推荐）
```bash
tar -xzf {export_id}-{component}-evolution.tar.gz
cd <你的上游 {component} 仓库>
git fetch ../evolution.bundle {branch_name}:refs/heads/merge/{export_id}
git checkout main
git merge --no-ff merge/{export_id} -m "merge: offline {component} evolution {export_id}"
```

## 方式二：使用 `git format-patch` 逐条审阅并合入
```bash
cd <你的上游 {component} 仓库>
git checkout -b merge/{export_id} {base_commit}
git am --3way ../patches/*.patch
```
"""


def _sanitize_receipt_summary(receipt_row: dict[str, Any] | None) -> dict[str, Any] | None:
    if not receipt_row:
        return None
    payload = json.loads(receipt_row.get("payload_json") or "{}")
    return {
        "receipt_id": receipt_row.get("id"),
        "suite_id": receipt_row.get("suite_id"),
        "engine": receipt_row.get("engine"),
        "version": receipt_row.get("version"),
        "model": receipt_row.get("model"),
        "tp_size": receipt_row.get("tp_size"),
        "gates_passed": bool(receipt_row.get("gates_passed")),
        "gate_passed_count": receipt_row.get("gate_passed_count"),
        "gate_case_count": receipt_row.get("gate_case_count"),
        "signoff_status": receipt_row.get("signoff_status"),
        "signoff_reviewer": receipt_row.get("signoff_reviewer"),
        "verdict_status": receipt_row.get("verdict_status"),
        "weighted_tps_gain_pct": receipt_row.get("weighted_tps_gain_pct"),
        "primary_metrics": payload.get("primaryMetrics"),
    }


def create_offline_export_bundle(
    *,
    export_id: str,
    component: str,
    repo_path: str = "",
    base_commit: str = "",
    export_mode: str = "offline_bundle",
    machine: dict[str, Any] | None = None,
    receipt_row: dict[str, Any] | None = None,
    component_version_id: str = "",
) -> tuple[bool, dict[str, Any], str]:
    """Create a downloadable air-gapped `.tar.gz` evolution export bundle (bundle + patches + manifest + guide)."""
    info = inspect_git_repo(
        repo_path,
        machine=machine,
        base_commit=base_commit,
        component_version_id=component_version_id,
    )
    if not info.get("ok"):
        return False, {}, info.get("error") or "仓库检查失败"
    if info["commitCount"] == 0:
        return False, {}, f"基线 {info['baseCommit'][:12]} 到当前 HEAD 之间没有新的 Git 提交，请先在演化分支提交优化代码。"

    base_sha = info["baseCommit"]
    head_sha = info["headCommit"]
    lineage_head_ref = str(info.get("headRef") or "").strip()
    is_root_export = bool(info.get("isRootExport"))

    if lineage_head_ref:
        eff_repo_path = info["repoPath"]
        eff_machine = None
        branch_name = info["branch"] if info["branch"] not in ("HEAD", "detached", "") else f"xforge-export-{export_id}"
        bundle_ref = lineage_head_ref
    else:
        eff_repo_path = info["repoPath"]
        eff_machine = machine
        is_detached = info["branch"] in ("HEAD", "detached", "")
        branch_name = f"xforge-export-{export_id}" if is_detached else info["branch"]
        bundle_ref = "HEAD" if is_detached else branch_name

    # 1. Fetch full diff for 100% Fail-Closed privacy scan (zero bypass allowed)
    ok_d, diff_text, err_d = _run_git_cmd(
        eff_repo_path,
        f"diff {shlex.quote(base_sha)}..{shlex.quote(head_sha)}",
        machine=eff_machine,
        timeout_s=45,
    )
    if not ok_d:
        return False, {}, f"提取 Git Diff 失败：{err_d}"

    privacy = scan_diff_for_privacy(diff_text)
    if not privacy["ok"]:
        flat_report = "；".join(ln.strip() for ln in privacy["report"].splitlines() if ln.strip())
        return False, {
            **info,
            "privacy_ok": False,
            "privacy_report": privacy["report"],
            "blocked": True,
        }, (
            f"现状：代码成果导出被隐私脱敏门禁硬阻断 → 原因：{flat_report} → "
            "下一步：请先在演化分支中清除硬编码密钥、内网敏感 IP 或宿主机个人路径并重新提交后再导出（仅本地排障可使用掩码诊断补丁 diagnostic-diff）。"
        )

    # 2. Generate bundle & patches (locally or streamed from target machine)
    raw_bundle_bytes = b""
    patch_files: list[tuple[str, bytes]] = []

    if export_mode == "squash_patch":
        patch_files.append(("evolution-squashed.patch", diff_text.encode("utf-8")))
    else:
        if eff_machine is None:
            with tempfile.TemporaryDirectory() as tmpd:
                tmp_p = Path(tmpd)
                b_path = tmp_p / "evolution.bundle"
                p_dir = tmp_p / "patches"
                p_dir.mkdir()
                bundle_spec = bundle_ref if is_root_export else f"{base_sha}..{bundle_ref}"
                subprocess.run(
                    ["git", "-C", eff_repo_path, "bundle", "create", str(b_path), bundle_spec],
                    check=True,
                    capture_output=True,
                    text=True,
                    timeout=60,
                )
                fp_cmd = (
                    ["git", "-C", eff_repo_path, "format-patch", "--root", "-o", str(p_dir), head_sha]
                    if is_root_export
                    else ["git", "-C", eff_repo_path, "format-patch", "-o", str(p_dir), f"{base_sha}..{head_sha}"]
                )
                subprocess.run(
                    fp_cmd,
                    check=True,
                    capture_output=True,
                    text=True,
                    timeout=60,
                )
                raw_bundle_bytes = b_path.read_bytes()
                for pf in sorted(p_dir.glob("*.patch")):
                    patch_files.append((f"patches/{pf.name}", pf.read_bytes()))
        else:
            # Build git bundle + format-patch on remote machine and stream tar.gz back over SSH
            remote_script = f"""set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/patches"
git -C {shlex.quote(eff_repo_path)} bundle create "$TMP/evolution.bundle" {shlex.quote(base_sha + '..' + bundle_ref)} >/dev/null 2>&1
git -C {shlex.quote(eff_repo_path)} format-patch -o "$TMP/patches" {shlex.quote(base_sha + '..' + head_sha)} >/dev/null 2>&1
tar -czf - -C "$TMP" evolution.bundle patches
"""
            cmd, env, berr = build_ssh_command(eff_machine, remote_script)
            if berr:
                return False, {}, berr
            proc = subprocess.run(cmd, capture_output=True, timeout=120, env=env)
            if proc.returncode != 0 or not proc.stdout:
                return False, {}, f"在目标机打包 Git Bundle 失败：{proc.stderr.decode('utf-8', errors='replace')[-300:]}"
            with tarfile.open(fileobj=io.BytesIO(proc.stdout), mode="r:gz") as rtf:
                for mem in rtf.getmembers():
                    if not mem.isfile():
                        continue
                    fobj = rtf.extractfile(mem)
                    if not fobj:
                        continue
                    data = fobj.read()
                    nm = mem.name.lstrip("./")
                    if nm == "evolution.bundle":
                        raw_bundle_bytes = data
                    elif nm.startswith("patches/"):
                        patch_files.append((nm, data))

    merge_guide = _build_merge_guide(
        component=component,
        export_id=export_id,
        export_mode=export_mode,
        branch_name=bundle_ref,
        base_commit=base_sha,
        head_commit=head_sha,
        commit_count=info["commitCount"],
    )
    manifest = {
        "schema": "xforge.evolution_export.v1",
        "export_id": export_id,
        "component": component,
        "export_mode": export_mode,
        "created_at_utc": utc_now(),
        "branch_name": branch_name,
        "base_commit": base_sha,
        "head_commit": head_sha,
        "commit_count": info["commitCount"],
        "commits": info["commits"],
        "diff_stat": info["diffStat"],
        "privacy_ok": privacy["ok"],
        "receipt_summary": _sanitize_receipt_summary(receipt_row),
    }

    out_path = get_exports_root() / f"{export_id}-{component}-evolution.tar.gz"
    with tarfile.open(out_path, "w:gz") as out_tf:
        def _add_bytes(arcname: str, data: bytes) -> None:
            ti = tarfile.TarInfo(arcname)
            ti.size = len(data)
            out_tf.addfile(ti, io.BytesIO(data))

        _add_bytes("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2).encode("utf-8"))
        _add_bytes("MERGE_GUIDE.md", merge_guide.encode("utf-8"))
        _add_bytes("full.diff", diff_text.encode("utf-8"))
        if raw_bundle_bytes:
            _add_bytes("evolution.bundle", raw_bundle_bytes)
        for p_name, p_bytes in patch_files:
            _add_bytes(p_name, p_bytes)
        if manifest["receipt_summary"]:
            _add_bytes("receipt_summary.json", json.dumps(manifest["receipt_summary"], ensure_ascii=False, indent=2).encode("utf-8"))

    size_bytes = out_path.stat().st_size
    digest = sha256_file(out_path)
    return True, {
        **info,
        "branch": branch_name,
        "privacy_ok": privacy["ok"],
        "privacy_report": privacy["report"],
        "bundle_path": str(out_path),
        "bundle_size_bytes": size_bytes,
        "bundle_sha256": digest,
        "merge_guide": merge_guide,
    }, ""


def push_evolution_branch_online(
    *,
    export_id: str,
    component: str,
    repo_path: str = "",
    base_commit: str = "",
    remote_url: str = "",
    target_branch: str = "",
    machine: dict[str, Any] | None = None,
    component_version_id: str = "",
) -> tuple[bool, dict[str, Any], str]:
    """Run 100% Fail-Closed privacy gate and push local evolution branch directly to an online upstream Git remote."""
    info = inspect_git_repo(
        repo_path,
        machine=machine,
        base_commit=base_commit,
        component_version_id=component_version_id,
    )
    if not info.get("ok"):
        return False, {}, info.get("error") or "仓库检查失败"
    if info["commitCount"] == 0:
        return False, {}, f"基线 {info['baseCommit'][:12]} 到当前 HEAD 之间没有新的 Git 提交。"

    rem = (remote_url or info.get("remoteUrl") or "").strip()
    if not rem:
        return False, {}, "请提供在线推送目标 Git 仓库地址 (remote_url)"

    lineage_head_ref = str(info.get("headRef") or "").strip()
    eff_repo_path = info["repoPath"]
    eff_machine = None if lineage_head_ref else machine
    push_src_ref = lineage_head_ref or "HEAD"

    ok_d, diff_text, err_d = _run_git_cmd(
        eff_repo_path,
        f"diff {shlex.quote(info['baseCommit'])}..{shlex.quote(info['headCommit'])}",
        machine=eff_machine,
        timeout_s=45,
    )
    if not ok_d:
        return False, {}, f"提取 Git Diff 失败：{err_d}"

    privacy = scan_diff_for_privacy(diff_text)
    if not privacy["ok"]:
        flat_report = "；".join(ln.strip() for ln in privacy["report"].splitlines() if ln.strip())
        return False, {
            **info,
            "privacy_ok": False,
            "privacy_report": privacy["report"],
            "blocked": True,
        }, (
            f"现状：在线分支推送被隐私脱敏门禁硬阻断 → 原因：{flat_report} → "
            "下一步：请先在演化分支中清除硬编码密钥、内网敏感 IP 或宿主机个人路径并重新提交后再推送。"
        )

    ref_branch = (target_branch or info["branch"] or f"xforge/evolve/{export_id}").strip()
    if ref_branch in ("main", "master", "HEAD", "detached") or ref_branch.startswith("origin/"):
        ref_branch = f"xforge/evolve/{export_id}"

    ok_p, out_p, err_p = _run_git_cmd(
        eff_repo_path,
        f"push {shlex.quote(rem)} {shlex.quote(push_src_ref)}:refs/heads/{shlex.quote(ref_branch)}",
        machine=eff_machine,
        timeout_s=90,
    )
    if not ok_p:
        return False, {}, f"在线推送分支失败（请确认凭据/网络可达）：{(err_p or out_p)[-360:]}"

    merge_guide = _build_merge_guide(
        component=component,
        export_id=export_id,
        export_mode="online_push",
        branch_name=ref_branch,
        base_commit=info["baseCommit"],
        head_commit=info["headCommit"],
        commit_count=info["commitCount"],
        remote_url=rem,
        pushed_ref=ref_branch,
    )
    return True, {
        **info,
        "branch": ref_branch,
        "remote_url": rem,
        "pushed_ref": ref_branch,
        "privacy_ok": privacy["ok"],
        "privacy_report": privacy["report"],
        "merge_guide": merge_guide,
    }, ""
