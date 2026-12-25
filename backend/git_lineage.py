"""Real Git Lineage, Parent-Child Commit DAG & Cross-Fork Diff Engine for XForge Component Versions.

Maintains a canonical controller-side Git lineage mirror per component (`<data>/lineage/<component>`)
where every local archive, built-in package, intranet Git ref, Day-0 AI snapshot, or evolution fork
is anchored to an immutable Git ref `refs/xforge/<ver_id>`.

Capabilities:
  - Extracts real `.git` HEAD commits from `.tar.gz / .zip / .bundle` archives (decoupled from archive `sha256`)
  - Seals uncommitted working-tree changes in baseline archives or Day-0 / Round snapshots as real Git commits
    both on the target compute machine and in the controller lineage repository
  - Computes exact `ahead_count`, `changed_files_count`, `+add / -del` line stats, `git log` history,
    and unified `git diff` between ANY parent-child pair or ANY two sibling forks in milliseconds
"""
from __future__ import annotations

import hashlib
import os
import re
import shlex
import shutil
import sqlite3
import subprocess
import tarfile
import tempfile
import zipfile
from pathlib import Path
from typing import Any

from .db import get_conn, get_db_path, utc_now
from .prober import _run_remote_or_local, build_ssh_command

_GIT_ENV = {
    **os.environ,
    "GIT_AUTHOR_NAME": "XForge Lineage",
    "GIT_AUTHOR_EMAIL": "lineage@xforge.local",
    "GIT_COMMITTER_NAME": "XForge Lineage",
    "GIT_COMMITTER_EMAIL": "lineage@xforge.local",
}

_EXCLUDE_PATTERNS = (".git", "__pycache__", "node_modules", ".venv", "target", "*.pyc", "*.py.orig")


def get_lineage_root() -> Path:
    root = get_db_path().parent / "lineage"
    root.mkdir(parents=True, exist_ok=True)
    return root


def _ensure_component_lineage_repo(component: str) -> Path:
    repo = get_lineage_root() / component
    if not (repo / ".git").is_dir():
        repo.mkdir(parents=True, exist_ok=True)
        subprocess.run(["git", "-C", str(repo), "init", "-q"], check=True, env=_GIT_ENV, timeout=15)
        subprocess.run(["git", "-C", str(repo), "config", "user.name", "XForge Lineage"], check=True, timeout=10)
        subprocess.run(["git", "-C", str(repo), "config", "user.email", "lineage@xforge.local"], check=True, timeout=10)
    return repo


def _ref_sha(repo: Path, ref_name: str) -> str:
    p = subprocess.run(
        ["git", "-C", str(repo), "rev-parse", "--verify", "-q", ref_name],
        capture_output=True,
        text=True,
        timeout=8,
    )
    return p.stdout.strip() if p.returncode == 0 and len(p.stdout.strip()) >= 7 else ""


def _is_probable_git_sha(val: str) -> bool:
    s = (val or "").strip()
    return bool(re.fullmatch(r"[0-9a-f]{7,40}", s))


def _unpack_local_source_to_dir(src: Path, dst: Path) -> bool:
    """Unpack a local archive (.tar.gz/.zip/.bundle) or copy a local directory into `dst`."""
    dst.mkdir(parents=True, exist_ok=True)
    low = src.name.lower()
    if src.is_dir():
        tar_p = subprocess.run(
            ["tar", "--exclude=__pycache__", "--exclude=node_modules", "--exclude=.venv", "--exclude=target", "--exclude=*.py.orig", "-cf", "-", "-C", str(src), "."],
            capture_output=True,
            timeout=120,
        )
        if tar_p.returncode != 0:
            return False
        un_p = subprocess.run(["tar", "-xf", "-", "-C", str(dst)], input=tar_p.stdout, capture_output=True, timeout=120)
        return un_p.returncode == 0

    if low.endswith(".bundle"):
        cl = subprocess.run(["git", "clone", "-q", str(src), str(dst)], capture_output=True, timeout=90)
        return cl.returncode == 0

    with tempfile.TemporaryDirectory(prefix="xforge-unpk-") as tmpd:
        tmp_path = Path(tmpd)
        if low.endswith(".zip"):
            with zipfile.ZipFile(src, "r") as zf:
                zf.extractall(tmp_path)
        else:
            with tarfile.open(src, "r:*") as tf:
                tf.extractall(tmp_path)
        entries = [e for e in tmp_path.iterdir() if e.name != "__MACOSX"]
        root_src = entries[0] if (len(entries) == 1 and entries[0].is_dir()) else tmp_path
        tar_p = subprocess.run(
            ["tar", "--exclude=__pycache__", "--exclude=node_modules", "--exclude=.venv", "--exclude=target", "--exclude=*.py.orig", "-cf", "-", "-C", str(root_src), "."],
            capture_output=True,
            timeout=120,
        )
        if tar_p.returncode != 0:
            return False
        un_p = subprocess.run(["tar", "-xf", "-", "-C", str(dst)], input=tar_p.stdout, capture_output=True, timeout=120)
        return un_p.returncode == 0


def _fetch_remote_dir_to_local(machine: dict[str, Any], remote_path: str, dst: Path) -> tuple[bool, str]:
    """Stream a remote directory or archive over SSH into `dst` (excluding build caches & .py.orig backups)."""
    if machine.get("auth_status") == "forbidden":
        return False, "目标机器禁止访问"
    dst.mkdir(parents=True, exist_ok=True)
    remote_cmd = (
        f"test -d {shlex.quote(remote_path)} && "
        f"tar --exclude=__pycache__ --exclude=node_modules --exclude=.venv --exclude=target --exclude='*.py.orig' --exclude='*.pyc' "
        f"-czf - -C {shlex.quote(remote_path)} ."
    )
    cmd, env, err = build_ssh_command(machine, remote_cmd)
    if err:
        return False, err
    try:
        proc = subprocess.run(cmd, capture_output=True, timeout=120, env=env)
        if proc.returncode != 0 or not proc.stdout:
            return False, (proc.stderr.decode("utf-8", errors="replace") or "远程打包为空")[:240]
        un = subprocess.run(["tar", "-xzf", "-", "-C", str(dst)], input=proc.stdout, capture_output=True, timeout=90)
        if un.returncode != 0:
            return False, un.stderr.decode("utf-8", errors="replace")[:240]
        return True, ""
    except Exception as exc:
        return False, str(exc)


def seal_remote_workspace_git_commit(
    machine: dict[str, Any],
    remote_dir: str,
    branch_name: str,
    commit_message: str,
) -> tuple[bool, str]:
    """Ensure a target-machine component snapshot directory has a clean Git commit on `branch_name`."""
    if not machine or machine.get("auth_status") == "forbidden" or not remote_dir:
        return False, ""
    script = f"""set -e
REPO={shlex.quote(remote_dir)}
test -d "$REPO"
rm -f "$REPO"/worker/xengine_worker/*.py.orig "$REPO"/worker/xengine_worker/models/*.py.orig 2>/dev/null || true
if [ ! -d "$REPO/.git" ]; then
  git -C "$REPO" init -q
fi
git -C "$REPO" config user.name "XForge Lineage"
git -C "$REPO" config user.email "lineage@xforge.local"
git -C "$REPO" checkout -B {shlex.quote(branch_name)} >/dev/null 2>&1 || true
if [ -n "$(git -C "$REPO" status --porcelain 2>/dev/null)" ]; then
  git -C "$REPO" add -A
  git -C "$REPO" commit -q -m {shlex.quote(commit_message)}
fi
git -C "$REPO" rev-parse HEAD
"""
    ok, out, _ = _run_remote_or_local(machine, script, timeout_s=45)
    if ok and out.strip():
        cand = out.strip().splitlines()[-1].strip()
        if _is_probable_git_sha(cand):
            return True, cand
    return False, ""


def _import_tree_into_lineage_repo(
    *,
    repo: Path,
    ver_id: str,
    tree_dir: Path,
    parent_ref_sha: str,
    commit_message: str,
) -> tuple[str, str]:
    """Import `tree_dir` into `repo` under `refs/xforge/<ver_id>`.

    Returns `(git_head_sha, upstream_base_sha)`.
    - If `parent_ref_sha` is empty and `tree_dir/.git` exists: fetches its native git history first,
      records its native `HEAD` as `upstream_base_sha`, and if `tree_dir` had extra dirty files,
      creates one clean sealed baseline commit on top so child diffs are 100% noise-free!
    - If `parent_ref_sha` is provided: writes `tree_dir`'s exact working tree on top of `parent_ref_sha`
      using a temporary git index (`git write-tree` + `git commit-tree -p <parent_ref_sha>`),
      never clobbering concurrent refs!
    """
    upstream_sha = ""
    inner_git = tree_dir / ".git"
    if not parent_ref_sha and inner_git.is_dir():
        p_head = subprocess.run(["git", "-C", str(tree_dir), "rev-parse", "HEAD"], capture_output=True, text=True, timeout=10)
        if p_head.returncode == 0 and _is_probable_git_sha(p_head.stdout.strip()):
            upstream_sha = p_head.stdout.strip()
            subprocess.run(
                ["git", "-C", str(repo), "fetch", "-q", str(tree_dir), f"{upstream_sha}:refs/xforge-upstream/{ver_id}"],
                capture_output=True,
                timeout=60,
            )
            parent_ref_sha = _ref_sha(repo, f"refs/xforge-upstream/{ver_id}")

    # Remove nested .git and .py.orig before snapshotting the working tree into a Git tree object
    if inner_git.exists():
        shutil.rmtree(inner_git, ignore_errors=True)
    for orig_f in tree_dir.rglob("*.py.orig"):
        orig_f.unlink(missing_ok=True)

    with tempfile.NamedTemporaryFile(prefix=f"xf-idx-{ver_id}-", delete=False) as tf:
        tmp_idx = tf.name
    try:
        os.unlink(tmp_idx)
        idx_env = {
            **_GIT_ENV,
            "GIT_INDEX_FILE": tmp_idx,
            "GIT_WORK_TREE": str(tree_dir),
            "GIT_DIR": str(repo / ".git"),
        }
        subprocess.run(["git", "add", "-A"], check=True, env=idx_env, cwd=str(tree_dir), capture_output=True, timeout=60)
        wt = subprocess.run(["git", "write-tree"], check=True, env=idx_env, cwd=str(tree_dir), capture_output=True, text=True, timeout=30)
        tree_sha = wt.stdout.strip()

        # If tree matches parent's tree identically, reuse parent commit directly!
        if parent_ref_sha:
            pt = subprocess.run(
                ["git", "-C", str(repo), "rev-parse", f"{parent_ref_sha}^{{tree}}"],
                capture_output=True,
                text=True,
                timeout=10,
            )
            if pt.returncode == 0 and pt.stdout.strip() == tree_sha:
                subprocess.run(["git", "-C", str(repo), "update-ref", f"refs/xforge/{ver_id}", parent_ref_sha], check=True, timeout=10)
                return parent_ref_sha, upstream_sha or parent_ref_sha

        ct_cmd = ["git", "-C", str(repo), "commit-tree", tree_sha]
        if parent_ref_sha:
            ct_cmd.extend(["-p", parent_ref_sha])
        ct_cmd.extend(["-m", commit_message])
        ct = subprocess.run(ct_cmd, check=True, env=_GIT_ENV, capture_output=True, text=True, timeout=20)
        commit_sha = ct.stdout.strip()
        subprocess.run(["git", "-C", str(repo), "update-ref", f"refs/xforge/{ver_id}", commit_sha], check=True, timeout=10)
        return commit_sha, upstream_sha or commit_sha
    finally:
        Path(tmp_idx).unlink(missing_ok=True)


def compute_ref_diff_stats(repo: Path, base_sha: str, head_sha: str) -> dict[str, int]:
    """Compute exact `{ahead_count, changed_files_count, diff_add_lines, diff_del_lines}` between two commits."""
    if not base_sha or not head_sha or base_sha == head_sha:
        return {"ahead_count": 0, "changed_files_count": 0, "diff_add_lines": 0, "diff_del_lines": 0}
    ahead = 1
    cnt_p = subprocess.run(
        ["git", "-C", str(repo), "rev-list", "--count", f"{base_sha}..{head_sha}"],
        capture_output=True,
        text=True,
        timeout=10,
    )
    if cnt_p.returncode == 0 and cnt_p.stdout.strip().isdigit():
        ahead = max(1, int(cnt_p.stdout.strip()))

    num_p = subprocess.run(
        ["git", "-C", str(repo), "diff", "--numstat", base_sha, head_sha],
        capture_output=True,
        text=True,
        timeout=20,
    )
    files_cnt = 0
    adds = 0
    dels = 0
    if num_p.returncode == 0:
        for ln in num_p.stdout.splitlines():
            parts = ln.split("\t")
            if len(parts) >= 3:
                files_cnt += 1
                if parts[0].isdigit():
                    adds += int(parts[0])
                if parts[1].isdigit():
                    dels += int(parts[1])
    return {
        "ahead_count": ahead,
        "changed_files_count": files_cnt,
        "diff_add_lines": adds,
        "diff_del_lines": dels,
    }


def sync_single_version_lineage(conn: sqlite3.Connection, ver_id: str, force: bool = False) -> dict[str, Any]:
    """Ensure `ver_id` is materialized in `<data>/lineage/<component>` and its DB lineage stats are up-to-date."""
    row = conn.execute("SELECT * FROM component_versions WHERE id = ?", (ver_id,)).fetchone()
    if not row:
        return {"ok": False, "error": f"未找到组件版本：{ver_id}"}
    v = dict(row)
    comp = v["component"]
    repo = _ensure_component_lineage_repo(comp)
    src_type = v.get("source_type") or "git"
    parent_id = (v.get("parent_version_id") or "").strip()

    # Auto-infer parent for Day-0 / Opt AI versions created before D5 if parent_version_id was empty
    if not parent_id and (ver_id.startswith("ver-day0-") or ver_id.startswith("ver-opt-")):
        builtin_row = conn.execute(
            "SELECT id FROM component_versions WHERE component = ? AND id != ? AND (id LIKE 'ver-builtin-%' OR is_default = 1) ORDER BY is_default DESC, created_at ASC LIMIT 1",
            (comp, ver_id),
        ).fetchone()
        if builtin_row:
            parent_id = builtin_row["id"]
            conn.execute("UPDATE component_versions SET parent_version_id = ? WHERE id = ?", (parent_id, ver_id))
            conn.commit()
            v["parent_version_id"] = parent_id

    # Ensure parent is synced first so child commit links directly to parent's Git tree commit
    parent_sha = ""
    if parent_id and parent_id != ver_id:
        parent_sha = _ref_sha(repo, f"refs/xforge/{parent_id}")
        if not parent_sha:
            p_res = sync_single_version_lineage(conn, parent_id, force=False)
            parent_sha = str(p_res.get("git_head_sha") or "")

    existing_ref = _ref_sha(repo, f"refs/xforge/{ver_id}")
    git_branch = (v.get("git_branch") or "").strip()
    if not git_branch:
        if src_type == "git":
            git_branch = f"origin/{v.get('git_ref') or 'main'}"
        elif ver_id.startswith("ver-day0-"):
            raw_ref = (v.get("git_ref") or "day0/custom").strip()
            git_branch = raw_ref if raw_ref.startswith("xforge/") else f"xforge/{raw_ref}"
        elif ver_id.startswith("ver-builtin-"):
            git_branch = "builtin"
        else:
            git_branch = v.get("git_ref") or "local"

    # Remote uncached Git reference (e.g. GitHub main): check local controller repo cache if present, else keep resolved_sha
    if src_type == "git":
        cache_map = {"xengine": "XEngine", "evalith": "evalith", "evolith": "evolith"}
        cache_repo = get_db_path().parent / "repos" / cache_map.get(comp, comp)
        head_sha = (v.get("git_head_sha") or "").strip()
        if not _is_probable_git_sha(head_sha) and _is_probable_git_sha(v.get("resolved_sha") or ""):
            head_sha = v["resolved_sha"]
        if (cache_repo / ".git").is_dir() and (force or not existing_ref):
            p_c = subprocess.run(["git", "-C", str(cache_repo), "rev-parse", "HEAD"], capture_output=True, text=True, timeout=8)
            if p_c.returncode == 0 and _is_probable_git_sha(p_c.stdout.strip()):
                head_sha = p_c.stdout.strip()
                subprocess.run(
                    ["git", "-C", str(repo), "fetch", "-q", str(cache_repo), f"{head_sha}:refs/xforge/{ver_id}"],
                    capture_output=True,
                    timeout=45,
                )
                existing_ref = _ref_sha(repo, f"refs/xforge/{ver_id}")
        final_sha = existing_ref or head_sha
        conn.execute(
            """
            UPDATE component_versions
            SET git_head_sha = ?, git_branch = ?, base_commit = CASE WHEN base_commit = '' THEN ? ELSE base_commit END, updated_at = ?
            WHERE id = ?
            """,
            (final_sha, git_branch, final_sha, utc_now(), ver_id),
        )
        conn.commit()
        return {"ok": True, "ver_id": ver_id, "git_head_sha": final_sha, "git_branch": git_branch}

    head_sha = existing_ref
    upstream_sha = (v.get("base_commit") or "").strip()

    if force or not head_sha:
        art_path = (v.get("artifact_path") or "").strip()
        art_mid = (v.get("artifact_machine_id") or "").strip()
        if not art_path:
            return {"ok": False, "error": f"版本 {ver_id} 未配置制品路径"}

        with tempfile.TemporaryDirectory(prefix=f"xforge-lin-{ver_id}-") as tmpd:
            work_tree = Path(tmpd) / "tree"
            if art_mid:
                m_row = conn.execute("SELECT * FROM machines WHERE id = ?", (art_mid,)).fetchone()
                if not m_row:
                    return {"ok": False, "error": f"找不到版本所在节点：{art_mid}"}
                m_dict = dict(m_row)
                # Also seal clean git commit on the remote snapshot directory itself if it's a directory
                seal_remote_workspace_git_commit(
                    m_dict,
                    art_path,
                    git_branch,
                    f"feat(xforge): snapshot {v['name']} ({ver_id})",
                )
                ok_f, err_f = _fetch_remote_dir_to_local(m_dict, art_path, work_tree)
                if not ok_f:
                    return {"ok": False, "error": f"拉取远端节点快照失败：{err_f}"}
            else:
                src_p = Path(art_path).expanduser()
                if not src_p.exists():
                    return {"ok": False, "error": f"本地制品不存在：{src_p}"}
                if not _unpack_local_source_to_dir(src_p, work_tree):
                    return {"ok": False, "error": f"解包本地制品失败：{src_p}"}

            commit_msg = (
                f"feat({comp}): {v['name']} [{ver_id}]\n\n{v.get('notes') or ''}".strip()
                if parent_sha
                else f"chore({comp}): baseline snapshot {v['name']} [{ver_id}]"
            )
            head_sha, upstream_sha = _import_tree_into_lineage_repo(
                repo=repo,
                ver_id=ver_id,
                tree_dir=work_tree,
                parent_ref_sha=parent_sha,
                commit_message=commit_msg,
            )

    stats = compute_ref_diff_stats(repo, parent_sha, head_sha) if (parent_sha and head_sha) else {
        "ahead_count": 0,
        "changed_files_count": 0,
        "diff_add_lines": 0,
        "diff_del_lines": 0,
    }
    now = utc_now()
    conn.execute(
        """
        UPDATE component_versions
        SET parent_version_id = ?,
            git_head_sha = ?,
            git_branch = ?,
            has_git_history = 1,
            base_commit = ?,
            ahead_count = ?,
            changed_files_count = ?,
            diff_add_lines = ?,
            diff_del_lines = ?,
            updated_at = ?
        WHERE id = ?
        """,
        (
            parent_id,
            head_sha,
            git_branch,
            parent_sha or upstream_sha or head_sha,
            stats["ahead_count"],
            stats["changed_files_count"],
            stats["diff_add_lines"],
            stats["diff_del_lines"],
            now,
            ver_id,
        ),
    )
    conn.commit()
    return {"ok": True, "ver_id": ver_id, "git_head_sha": head_sha, "parent_version_id": parent_id, **stats}


def reconcile_all_component_lineages(conn: sqlite3.Connection | None = None, component: str = "", force: bool = False) -> dict[str, Any]:
    """Backfill and synchronize Git lineage commits & parent-child diff stats across registered component versions."""
    close_after = conn is None
    if conn is None:
        conn = get_conn()
    try:
        sql = "SELECT id, parent_version_id FROM component_versions"
        params: tuple[Any, ...] = ()
        if component:
            sql += " WHERE component = ?"
            params = (component,)
        sql += " ORDER BY CASE WHEN parent_version_id = '' THEN 0 ELSE 1 END, created_at ASC"
        rows = conn.execute(sql, params).fetchall()
        synced: list[str] = []
        errors: list[dict[str, str]] = []
        for r in rows:
            try:
                res = sync_single_version_lineage(conn, r["id"], force=force)
                if res.get("ok"):
                    synced.append(r["id"])
                else:
                    errors.append({"id": r["id"], "error": str(res.get("error") or "")})
            except Exception as exc:
                errors.append({"id": r["id"], "error": str(exc)})
        return {"ok": True, "syncedCount": len(synced), "synced": synced, "errors": errors}
    finally:
        if close_after:
            conn.close()


def get_version_lineage_diff(
    conn: sqlite3.Connection,
    ver_id: str,
    base_ver_id: str = "",
    max_diff_chars: int = 120000,
) -> dict[str, Any]:
    """Return real `git log`, changed files list, and unified `git diff` between `ver_id` and its parent (or `base_ver_id`)."""
    row = conn.execute("SELECT * FROM component_versions WHERE id = ?", (ver_id,)).fetchone()
    if not row:
        raise ValueError(f"未找到组件版本：{ver_id}")
    v = dict(row)
    comp = v["component"]
    repo = _ensure_component_lineage_repo(comp)

    head_ref = _ref_sha(repo, f"refs/xforge/{ver_id}")
    if not head_ref and v.get("source_type") != "git":
        sync_single_version_lineage(conn, ver_id, force=False)
        row = conn.execute("SELECT * FROM component_versions WHERE id = ?", (ver_id,)).fetchone()
        v = dict(row)
        head_ref = _ref_sha(repo, f"refs/xforge/{ver_id}")

    eff_base_id = (base_ver_id or v.get("parent_version_id") or "").strip()
    base_v: dict[str, Any] | None = None
    base_ref = ""
    if eff_base_id and eff_base_id != ver_id:
        b_row = conn.execute("SELECT * FROM component_versions WHERE id = ?", (eff_base_id,)).fetchone()
        if b_row:
            base_v = dict(b_row)
            base_ref = _ref_sha(repo, f"refs/xforge/{eff_base_id}")
            if not base_ref and base_v.get("source_type") != "git":
                sync_single_version_lineage(conn, eff_base_id, force=False)
                base_ref = _ref_sha(repo, f"refs/xforge/{eff_base_id}")

    commits: list[dict[str, str]] = []
    log_target = head_ref or _ref_sha(repo, f"refs/xforge-upstream/{ver_id}")
    if log_target:
        # Also pull native upstream history if present so root baseline shows real upstream PR history!
        up_ref = _ref_sha(repo, f"refs/xforge-upstream/{ver_id}")
        for ref_to_log, limit_n in ([(log_target, 15)] if not up_ref or up_ref == log_target else [(log_target, 5), (up_ref, 12)]):
            lp = subprocess.run(
                ["git", "-C", str(repo), "log", f"-n{limit_n}", "--date=iso-strict", "--pretty=format:%H%x09%h%x09%an%x09%ad%x09%s", ref_to_log],
                capture_output=True,
                text=True,
                timeout=12,
            )
            if lp.returncode == 0:
                for ln in lp.stdout.splitlines():
                    parts = ln.split("\t", 4)
                    if len(parts) == 5 and not any(c["sha"] == parts[0] for c in commits):
                        commits.append({
                            "sha": parts[0],
                            "shortSha": parts[1],
                            "author": parts[2],
                            "date": parts[3],
                            "subject": parts[4],
                        })

    files: list[dict[str, Any]] = []
    diff_text = ""
    additions = 0
    deletions = 0

    if head_ref and base_ref:
        ns = subprocess.run(
            ["git", "-C", str(repo), "diff", "--numstat", base_ref, head_ref],
            capture_output=True,
            text=True,
            timeout=20,
        )
        st_map: dict[str, str] = {}
        ns_status = subprocess.run(
            ["git", "-C", str(repo), "diff", "--name-status", base_ref, head_ref],
            capture_output=True,
            text=True,
            timeout=15,
        )
        if ns_status.returncode == 0:
            for ln in ns_status.stdout.splitlines():
                ps = ln.split("\t")
                if len(ps) >= 2:
                    st_map[ps[-1]] = ps[0][:1]
        if ns.returncode == 0:
            for ln in ns.stdout.splitlines():
                ps = ln.split("\t")
                if len(ps) >= 3:
                    a_n = int(ps[0]) if ps[0].isdigit() else 0
                    d_n = int(ps[1]) if ps[1].isdigit() else 0
                    additions += a_n
                    deletions += d_n
                    files.append({
                        "path": ps[2],
                        "status": st_map.get(ps[2], "M"),
                        "additions": a_n,
                        "deletions": d_n,
                    })
        dp = subprocess.run(
            ["git", "-C", str(repo), "diff", "--unified=3", base_ref, head_ref],
            capture_output=True,
            text=True,
            errors="replace",
            timeout=25,
        )
        if dp.returncode == 0:
            raw_d = dp.stdout
            if len(raw_d) > max_diff_chars:
                diff_text = raw_d[:max_diff_chars] + f"\n\n... [Diff 输出已截断，共 {len(raw_d):,} 字符] ..."
            else:
                diff_text = raw_d
    elif not head_ref and v.get("source_type") == "git":
        diff_text = (
            f"# 该版本为远端 Git 引用（{v.get('repo_url')} @ {v.get('git_ref')}）\n"
            "# 点击操作菜单中的「同步到本地代码缓存」拉取源码后即可直接与任意本地/离线分叉进行源码级 git diff。"
        )
    elif head_ref and not base_ref:
        diff_text = (
            f"# 当前节点「{v['name']}」（HEAD={(v.get('git_head_sha') or head_ref)[:12]}）为该分支树的根基线节点（无上游父组件版本）。\n"
            "# 可切换到「Git 提交链」Tab 查看内置仓库上游提交历史，或在主表勾选此节点与任意子分叉进行跨版本横向 Diff 对比。"
        )

    return {
        "ok": True,
        "version": {
            "id": v["id"],
            "component": comp,
            "name": v["name"],
            "source_type": v.get("source_type") or "git",
            "git_head_sha": v.get("git_head_sha") or head_ref or v.get("resolved_sha") or "",
            "git_branch": v.get("git_branch") or v.get("git_ref") or "",
            "parent_version_id": v.get("parent_version_id") or "",
            "sha256": v.get("sha256") or "",
            "artifact_path": v.get("artifact_path") or "",
            "repo_url": v.get("repo_url") or "",
            "lineage_status": v.get("lineage_status") or "active",
            "verify_detail": v.get("verify_detail") or "",
        },
        "baseVersion": {
            "id": base_v["id"],
            "name": base_v["name"],
            "git_head_sha": base_v.get("git_head_sha") or base_ref or base_v.get("resolved_sha") or "",
            "git_branch": base_v.get("git_branch") or base_v.get("git_ref") or "",
        } if base_v else None,
        "statSummary": {
            "filesChanged": len(files),
            "additions": additions,
            "deletions": deletions,
        },
        "files": files,
        "commits": commits,
        "diffText": diff_text,
    }
