"""Local-first git version resolver and Docker image checker."""
from __future__ import annotations

from pathlib import Path
import subprocess
from typing import Any

from .prober import _run_remote_or_local


def resolve_git_ref(repo_url: str, git_ref: str, timeout_s: int = 15) -> tuple[bool, str | None, str]:
    repo = (repo_url or "").strip()
    ref = (git_ref or "HEAD").strip()
    if not repo:
        return False, None, "Git 仓库地址为空"
    # Local directory git repo first (air-gapped safe)
    local_dir = Path(repo).expanduser()
    if local_dir.is_dir():
        try:
            proc = subprocess.run(
                ["git", "-C", str(local_dir), "rev-parse", f"{ref}^{{commit}}"],
                capture_output=True,
                text=True,
                timeout=timeout_s,
            )
            if proc.returncode == 0 and proc.stdout.strip():
                return True, proc.stdout.strip(), ""
            err = proc.stderr.strip() or proc.stdout.strip() or f"exit code {proc.returncode}"
            return False, None, f"本地 Git 仓库解析失败：{err}"
        except Exception as exc:
            return False, None, str(exc)

    # If user already entered a full 40-char hex SHA, keep as-is after verifying repo reachability
    is_full_sha = len(ref) == 40 and all(c in "0123456789abcdefABCDEF" for c in ref)
    target_ref = "HEAD" if is_full_sha else ref
    try:
        proc = subprocess.run(
            ["git", "ls-remote", repo, target_ref],
            capture_output=True,
            text=True,
            timeout=timeout_s,
        )
        if proc.returncode != 0:
            err = proc.stderr.strip() or proc.stdout.strip() or f"exit code {proc.returncode}"
            return False, None, f"git ls-remote 失败（离线环境请改用本地路径或离线包）：{err}"
        if is_full_sha:
            return True, ref.lower(), ""
        lines = [ln.strip() for ln in proc.stdout.splitlines() if ln.strip()]
        if not lines:
            return False, None, f"远端仓库未找到分支/Tag：{ref}"
        # Prefer refs/heads/<ref> or refs/tags/<ref> exact match
        chosen = lines[0].split()[0]
        for ln in lines:
            parts = ln.split()
            if len(parts) >= 2 and parts[1] in (f"refs/heads/{ref}", f"refs/tags/{ref}", ref):
                chosen = parts[0]
                break
        return True, chosen, ""
    except subprocess.TimeoutExpired:
        return False, None, f"git ls-remote 超时（>{timeout_s}s）"
    except Exception as exc:
        return False, None, str(exc)


def check_docker_images_on_machine(machine: dict[str, Any], image_uris: list[str]) -> tuple[bool, dict[str, Any], str]:
    if machine.get("auth_status") == "forbidden":
        return False, {}, "目标算力机器授权状态为「禁止使用」，已阻断检查。"
    cmd = 'docker images --format "{{.Repository}}:{{.Tag}}|{{.Size}}"'
    ok, out, err = _run_remote_or_local(machine, cmd, timeout_s=15)
    if not ok:
        return False, {}, f"查询 Docker 镜像失败：{err}"
    present: dict[str, str] = {}
    for ln in out.splitlines():
        if "|" in ln:
            uri, sz = ln.split("|", 1)
            present[uri.strip()] = sz.strip()
    results = {}
    for uri in image_uris:
        results[uri] = {"exists": uri in present, "size": present.get(uri)}
    return True, {"results": results, "totalLocalImages": len(present)}, ""


def list_docker_images_on_machine(machine: dict[str, Any]) -> tuple[bool, list[dict[str, str]], str]:
    if machine.get("auth_status") == "forbidden":
        return False, [], "目标算力机器授权状态为「禁止使用」，已阻断扫描。"
    cmd = 'docker images --format "{{.Repository}}:{{.Tag}}|{{.Size}}"'
    ok, out, err = _run_remote_or_local(machine, cmd, timeout_s=15)
    if not ok:
        return False, [], f"扫描 Docker 镜像失败：{err}"
    items = []
    seen = set()
    for ln in out.splitlines():
        if "|" not in ln:
            continue
        uri, sz = ln.split("|", 1)
        uri = uri.strip()
        if not uri or uri.endswith(":<none>") or uri in seen:
            continue
        seen.add(uri)
        items.append({"image_uri": uri, "size": sz.strip()})
    return True, items, ""
