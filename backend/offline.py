"""Air-gapped / offline-first artifact verification, Docker tar load, offline Python Wheelhouse deployment,
and per-machine offline readiness audit for XForge.

Zero mock data; all checks execute real filesystem or SSH inspection.
"""
from __future__ import annotations

import hashlib
import os
import re
import shlex
import subprocess
import tarfile
import zipfile
from pathlib import Path
from typing import Any

from .db import get_db_path
from .prober import _run_remote_or_local, build_ssh_command
from .sandbox import ensure_work_root, get_work_root


def get_artifacts_root() -> Path:
    root = get_db_path().parent / "artifacts"
    root.mkdir(parents=True, exist_ok=True)
    return root


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def _detect_component_markers(component: str, rel_paths: list[str]) -> tuple[bool, str]:
    norm = [p.strip("./").replace("\\", "/") for p in rel_paths if p]
    if component == "xengine":
        has_worker = any("xengine_worker/" in p or p.endswith("xengine_worker") for p in norm)
        has_pyproj = any(p.endswith("pyproject.toml") or p.endswith("setup.py") or p.endswith("Cargo.toml") for p in norm)
        if has_worker:
            return True, "校验通过（检测到 xengine_worker 核心模块）"
        if has_pyproj:
            return True, "校验通过（检测到项目工程文件）"
        return False, "未在包内检测到 xengine_worker 目录或工程配置，请确认是否传错组件包"
    if component == "evalith":
        has_mod = any("evalith/__init__.py" in p or "src/evalith/" in p or p.endswith("evalith/cli.py") for p in norm)
        if has_mod:
            return True, "校验通过（检测到 evalith 评测裁判模块）"
        return False, "未在包内检测到 src/evalith 模块，请确认是否为 Evalith 源码包"
    if component == "evolith":
        has_mod = any("evolith/" in p or "knowledge_packs/" in p or p.endswith("pyproject.toml") for p in norm)
        if has_mod:
            return True, "校验通过（检测到 evolith 优化器 / 知识包结构）"
        return False, "未在包内检测到 evolith 目录或工程文件"
    return True, "已通过基础文件存在性校验"


def _extract_version_from_text(text: str) -> str:
    m = re.search(r'(?m)^\s*version\s*=\s*["\']([^"\']+)["\']', text)
    return m.group(1).strip() if m else ""


def inspect_local_component_artifact(component: str, raw_path: str) -> dict[str, Any]:
    """Inspect a local archive (.tar.gz/.tgz/.tar/.zip/.bundle) or directory on the XForge controller."""
    p = Path(raw_path).expanduser()
    if not p.exists():
        return {
            "ok": False,
            "size_bytes": 0,
            "sha256": "",
            "detected_version": "",
            "detail": f"控制面本地路径不存在：{p}",
        }

    if p.is_dir():
        rel_paths: list[str] = []
        total_size = 0
        detected_ver = ""
        file_count = 0
        for root_d, dirs, files in os.walk(p):
            dirs[:] = [d for d in dirs if d not in (".git", "__pycache__", "node_modules", ".venv", "target")]
            rel_root = os.path.relpath(root_d, p)
            for fn in files:
                fp = Path(root_d) / fn
                rel = fn if rel_root == "." else f"{rel_root}/{fn}"
                rel_paths.append(rel)
                file_count += 1
                try:
                    total_size += fp.stat().st_size
                except OSError:
                    pass
                if not detected_ver and fn == "pyproject.toml" and rel.count("/") <= 1:
                    try:
                        detected_ver = _extract_version_from_text(fp.read_text(encoding="utf-8", errors="ignore"))
                    except OSError:
                        pass
                if file_count >= 15000:
                    break
            if file_count >= 15000:
                break

        git_sha = ""
        if (p / ".git").exists():
            try:
                proc = subprocess.run(["git", "-C", str(p), "rev-parse", "HEAD"], capture_output=True, text=True, timeout=5)
                if proc.returncode == 0:
                    git_sha = proc.stdout.strip()
            except Exception:
                pass

        digest_seed = f"dir:{p.resolve()}:{file_count}:{total_size}:{git_sha}"
        pseudo_sha = hashlib.sha256(digest_seed.encode("utf-8")).hexdigest()
        ok_m, detail = _detect_component_markers(component, rel_paths)
        if git_sha:
            detected_ver = f"{detected_ver} ({git_sha[:12]})".strip() if detected_ver else git_sha[:12]
        return {
            "ok": ok_m,
            "size_bytes": total_size,
            "sha256": pseudo_sha,
            "resolved_sha": git_sha or pseudo_sha[:40],
            "has_git_history": bool(git_sha),
            "base_commit": git_sha,
            "detected_version": detected_ver or "local-dir",
            "detail": f"{detail}（目录共 {file_count} 个文件{' · 含完整 Git 历史' if git_sha else ''}）",
        }

    # Archive or git bundle file
    size_bytes = p.stat().st_size
    digest = sha256_file(p)
    low = p.name.lower()

    if low.endswith(".bundle"):
        try:
            proc = subprocess.run(["git", "bundle", "list-heads", str(p)], capture_output=True, text=True, timeout=15)
            if proc.returncode != 0:
                return {
                    "ok": False,
                    "size_bytes": size_bytes,
                    "sha256": digest,
                    "detected_version": "",
                    "detail": f"Git Bundle 校验失败：{proc.stderr.strip() or proc.stdout.strip()}",
                }
            heads = [ln.strip() for ln in proc.stdout.splitlines() if ln.strip()]
            first_sha = heads[0].split()[0] if heads else digest[:40]
            return {
                "ok": True,
                "size_bytes": size_bytes,
                "sha256": digest,
                "resolved_sha": first_sha,
                "has_git_history": True,
                "base_commit": first_sha,
                "detected_version": first_sha[:12],
                "detail": f"Git Bundle 校验通过（含完整 Git 历史与 {len(heads)} 个引用，HEAD={first_sha[:12]}）",
            }
        except Exception as exc:
            return {"ok": False, "size_bytes": size_bytes, "sha256": digest, "detected_version": "", "detail": str(exc)}

    members: list[str] = []
    detected_ver = ""
    try:
        if low.endswith((".tar.gz", ".tgz", ".tar", ".tar.xz", ".tar.bz2")):
            with tarfile.open(p, "r:*") as tf:
                for m in tf.getmembers():
                    members.append(m.name)
                    if not detected_ver and m.isfile() and m.name.endswith("pyproject.toml") and m.name.count("/") <= 2:
                        f = tf.extractfile(m)
                        if f:
                            detected_ver = _extract_version_from_text(f.read(65536).decode("utf-8", errors="ignore"))
                    if len(members) >= 12000:
                        break
        elif low.endswith(".zip"):
            with zipfile.ZipFile(p, "r") as zf:
                names = zf.namelist()
                members = names[:12000]
                for nm in names[:500]:
                    if nm.endswith("pyproject.toml") and nm.count("/") <= 2:
                        detected_ver = _extract_version_from_text(zf.read(nm)[:65536].decode("utf-8", errors="ignore"))
                        break
        else:
            return {
                "ok": False,
                "size_bytes": size_bytes,
                "sha256": digest,
                "detected_version": "",
                "detail": "不支持的归档格式，请使用 .tar.gz / .tgz / .tar / .zip / .bundle",
            }
    except Exception as exc:
        return {
            "ok": False,
            "size_bytes": size_bytes,
            "sha256": digest,
            "detected_version": "",
            "detail": f"归档文件损坏或无法解析：{exc}",
        }

    ok_m, detail = _detect_component_markers(component, members)
    has_git = any("/.git/" in f"/{m.strip('./')}" or m.strip("./").startswith(".git/") for m in members)
    return {
        "ok": ok_m,
        "size_bytes": size_bytes,
        "sha256": digest,
        "resolved_sha": digest[:40],
        "has_git_history": has_git,
        "base_commit": "",
        "detected_version": detected_ver or p.stem,
        "detail": f"{detail}（归档共 {len(members)} 项{' · 含 .git 历史' if has_git else ' · 纯源码包'}）",
    }


def inspect_remote_component_path(machine: dict[str, Any], component: str, remote_path: str) -> dict[str, Any]:
    """Inspect a local directory or archive file located directly on a target compute machine."""
    if machine.get("auth_status") == "forbidden":
        return {"ok": False, "size_bytes": 0, "sha256": "", "detected_version": "", "detail": "目标机器禁止访问"}
    py_probe = f"""import hashlib, json, os, pathlib, subprocess, tarfile, zipfile
p = pathlib.Path({remote_path!r}).expanduser()
if not p.exists():
    print(json.dumps({{"ok": False, "detail": f"目标机路径不存在：{{p}}"}}))
    raise SystemExit(0)
if p.is_dir():
    cnt = 0
    sz = 0
    rels = []
    for rd, ds, fs in os.walk(p):
        ds[:] = [d for d in ds if d not in ('.git', '__pycache__', 'node_modules', '.venv', 'target')]
        rr = os.path.relpath(rd, p)
        for fn in fs:
            rel = fn if rr == '.' else f"{{rr}}/{{fn}}"
            rels.append(rel)
            cnt += 1
            try: sz += (pathlib.Path(rd)/fn).stat().st_size
            except OSError: pass
            if cnt >= 8000: break
        if cnt >= 8000: break
    gsha = ''
    if (p / '.git').exists():
        pr = subprocess.run(['git', '-C', str(p), 'rev-parse', 'HEAD'], capture_output=True, text=True)
        if pr.returncode == 0: gsha = pr.stdout.strip()
    digest = hashlib.sha256(f"remote-dir:{{p}}:{{cnt}}:{{sz}}:{{gsha}}".encode()).hexdigest()
    print(json.dumps({{"ok": True, "kind": "dir", "size_bytes": sz, "sha256": digest, "git_sha": gsha, "count": cnt, "sample": rels[:400]}}))
else:
    sz = p.stat().st_size
    h = hashlib.sha256()
    with p.open('rb') as f:
        for ch in iter(lambda: f.read(1024*1024), b''): h.update(ch)
    digest = h.hexdigest()
    sample = []
    low = p.name.lower()
    try:
        if low.endswith(('.tar.gz', '.tgz', '.tar', '.tar.xz')):
            with tarfile.open(p, 'r:*') as tf:
                sample = [m.name for m in tf.getmembers()[:400]]
        elif low.endswith('.zip'):
            with zipfile.ZipFile(p, 'r') as zf:
                sample = zf.namelist()[:400]
    except Exception as e:
        print(json.dumps({{"ok": False, "size_bytes": sz, "sha256": digest, "detail": f"压缩包解析失败：{{e}}"}}))
        raise SystemExit(0)
    print(json.dumps({{"ok": True, "kind": "file", "size_bytes": sz, "sha256": digest, "git_sha": "", "count": len(sample), "sample": sample}}))
"""
    cmd = f"python3 -c {shlex.quote(py_probe)}"
    ok, out, err = _run_remote_or_local(machine, cmd, timeout_s=45)
    if not ok or not out.strip():
        return {"ok": False, "size_bytes": 0, "sha256": "", "detected_version": "", "detail": f"SSH 校验失败：{err or out}"}
    try:
        import json as _json
        data = _json.loads(out.splitlines()[-1])
    except Exception as exc:
        return {"ok": False, "size_bytes": 0, "sha256": "", "detected_version": "", "detail": f"解析校验输出失败：{exc}"}
    if not data.get("ok"):
        return {
            "ok": False,
            "size_bytes": int(data.get("size_bytes") or 0),
            "sha256": str(data.get("sha256") or ""),
            "detected_version": "",
            "detail": str(data.get("detail") or "路径校验失败"),
        }
    ok_m, detail = _detect_component_markers(component, data.get("sample") or [])
    gsha = str(data.get("git_sha") or "")
    sha = str(data.get("sha256") or "")
    return {
        "ok": ok_m,
        "size_bytes": int(data.get("size_bytes") or 0),
        "sha256": sha,
        "resolved_sha": gsha or sha[:40],
        "has_git_history": bool(gsha),
        "base_commit": gsha,
        "detected_version": gsha[:12] if gsha else Path(remote_path).name,
        "detail": f"{detail}（位于 {machine['name']} · {'目录' if data.get('kind') == 'dir' else '离线包'}{' · 含 Git 历史' if gsha else ''}）",
    }


def load_docker_image_tar_on_machine(machine: dict[str, Any], tar_path: str) -> tuple[bool, list[dict[str, str]], str]:
    """Execute `docker load -i <tar_path>` on target machine and return loaded image URIs + sizes."""
    if machine.get("auth_status") == "forbidden":
        return False, [], "目标算力机器授权状态为「禁止使用」，已阻断操作。"
    tp = (tar_path or "").strip()
    if not tp:
        return False, [], "请提供目标机上的镜像归档路径（如 /data/offline/xengine.tar.gz）"

    script = f"""set -e
TAR_PATH={shlex.quote(tp)}
if [ ! -f "$TAR_PATH" ]; then
  echo "__ERR_NOT_FOUND__"
  exit 2
fi
OUT=$(docker load -i "$TAR_PATH" 2>&1)
echo "$OUT"
echo "__IMAGES_BEGIN__"
docker images --format "{{{{.Repository}}}}:{{{{.Tag}}}}|{{{{.Size}}}}"
"""
    ok, out, err = _run_remote_or_local(machine, script, timeout_s=600)
    if "__ERR_NOT_FOUND__" in out:
        return False, [], f"目标机未找到镜像归档文件：{tp}"
    if not ok:
        return False, [], f"docker load 执行失败：{(err or out)[-400:]}"

    loaded_uris: list[str] = []
    size_map: dict[str, str] = {}
    in_imgs = False
    for ln in out.splitlines():
        s = ln.strip()
        if s == "__IMAGES_BEGIN__":
            in_imgs = True
            continue
        if in_imgs:
            if "|" in s:
                u, sz = s.split("|", 1)
                size_map[u.strip()] = sz.strip()
        else:
            m = re.search(r"Loaded image:\s*(\S+)", s)
            if m:
                loaded_uris.append(m.group(1).strip())

    if not loaded_uris:
        return False, [], f"docker load 已完成，但未解析到 Repository:Tag（可能为无 Tag 的 image ID）：{out[:260]}"

    items = [{"image_uri": u, "size": size_map.get(u, "")} for u in loaded_uris]
    return True, items, ""


def _parse_docker_python_spec(raw_path: str) -> tuple[str, str]:
    """Parse '<image_uri>' or '<image_uri>::<python_bin>' into (image_uri, python_bin)."""
    raw = (raw_path or "").strip()
    if "::" in raw:
        img, py_bin = raw.split("::", 1)
        return img.strip(), (py_bin.strip() or "python3")
    return raw, "python3"


def inspect_offline_env(env_row: dict[str, Any], machine: dict[str, Any] | None = None) -> dict[str, Any]:
    """Verify an offline Python wheelhouse archive/directory, prebuilt Python, or Docker image Python."""
    kind = env_row.get("env_kind") or "wheelhouse_archive"
    raw_path = (env_row.get("path") or "").strip()
    if not raw_path:
        return {"ok": False, "size_bytes": 0, "sha256": "", "package_count": 0, "packages_summary": "", "detail": "路径为空"}

    required_pkgs = ("pydantic", "pyyaml", "rich", "typer")

    if kind == "docker_image_python":
        if not machine:
            return {"ok": False, "size_bytes": 0, "sha256": "", "package_count": 0, "packages_summary": "", "detail": "镜像内置 Python 环境必须指定所属算力机"}
        if machine.get("auth_status") == "forbidden":
            return {"ok": False, "size_bytes": 0, "sha256": "", "package_count": 0, "packages_summary": "", "detail": "目标算力机禁止使用"}
        image_uri, py_bin = _parse_docker_python_spec(raw_path)
        if not image_uri:
            return {"ok": False, "size_bytes": 0, "sha256": "", "package_count": 0, "packages_summary": "", "detail": "Docker 镜像名称为空"}
        py_probe = (
            "import sys, json; mods=[]; "
            "exec('for m in (\"pydantic\",\"yaml\",\"rich\",\"typer\"):\\n try: __import__(m); mods.append(m)\\n except Exception: pass'); "
            "print(json.dumps({'py': f'{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}', 'ok311': sys.version_info >= (3,11), 'mods': mods}))"
        )
        cmd = (
            f"docker image inspect {shlex.quote(image_uri)} >/dev/null 2>&1 || {{ echo '__IMG_MISSING__'; exit 12; }}; "
            f"docker run --rm --entrypoint {shlex.quote(py_bin)} {shlex.quote(image_uri)} -c {shlex.quote(py_probe)}"
        )
        ok, out, err = _run_remote_or_local(machine, cmd, timeout_s=35)
        if "__IMG_MISSING__" in (out or ""):
            return {"ok": False, "size_bytes": 0, "sha256": "", "package_count": 0, "packages_summary": "", "detail": f"目标机本地未找到镜像：{image_uri}"}
        if not ok or not out.strip():
            return {"ok": False, "size_bytes": 0, "sha256": "", "package_count": 0, "packages_summary": "", "detail": f"在镜像 {image_uri} 内执行 {py_bin} 失败：{(err or out)[-260:]}"}
        try:
            import json as _json
            info = _json.loads(out.splitlines()[-1])
        except Exception as exc:
            return {"ok": False, "size_bytes": 0, "sha256": "", "package_count": 0, "packages_summary": "", "detail": f"解析镜像 Python 探针输出失败：{exc}"}
        mods = info.get("mods") or []
        ok311 = bool(info.get("ok311"))
        py_ver = info.get("py") or ""
        missing = [m for m in ("pydantic", "yaml", "rich", "typer") if m not in mods]
        if env_row.get("target_component") != "evalith" and ok311:
            return {
                "ok": True,
                "size_bytes": 0,
                "sha256": "",
                "package_count": len(mods),
                "packages_summary": f"Docker({image_uri}) · Python {py_ver}",
                "detail": f"镜像 {image_uri} 内置 Python {py_ver} 可用（{py_bin}）",
            }
        if ok311 and not missing:
            return {
                "ok": True,
                "size_bytes": 0,
                "sha256": "",
                "package_count": len(mods),
                "packages_summary": f"Docker({image_uri}) · Py {py_ver} · 已就绪: {', '.join(mods)}",
                "detail": f"镜像 {image_uri} 内置 Python {py_ver} 离线校验通过（Evalith 4 项依赖齐备）",
            }
        return {
            "ok": False,
            "size_bytes": 0,
            "sha256": "",
            "package_count": len(mods),
            "packages_summary": f"Docker({image_uri}) · Py {py_ver} · 缺失: {', '.join(missing) or 'Python<3.11'}",
            "detail": f"镜像 {image_uri} 内置 Python {py_ver} 不满足 Evalith 要求（需 >=3.11 且包含 pydantic/yaml/rich/typer，当前缺失：{', '.join(missing) or '版本过低'}）",
        }

    if kind == "docker_image_python":
        chk = inspect_offline_env(env_row, target_machine)
        if not chk.get("ok"):
            return False, "", chk.get("detail") or "镜像内置 Python 校验失败"
        image_uri, py_bin = _parse_docker_python_spec(raw_path)
        wrapper = f"{root}/evalith-docker-python.sh"
        marker = f"{root}/evalith-python.path"
        wrapper_body = (
            "#!/usr/bin/env bash\n"
            "set -e\n"
            "ENV_ARGS=()\n"
            'if [ -n "${PYTHONPATH:-}" ]; then ENV_ARGS+=(-e "PYTHONPATH=${PYTHONPATH}"); fi\n'
            f"exec docker run --rm --network host -v {shlex.quote(root)}:{shlex.quote(root)} "
            '"${ENV_ARGS[@]}" '
            f"--entrypoint {shlex.quote(py_bin)} {shlex.quote(image_uri)} \"$@\"\n"
        )
        setup_cmd = (
            f"cat <<'__XFORGE_EOF__' > {shlex.quote(wrapper)}\n"
            f"{wrapper_body}"
            "__XFORGE_EOF__\n"
            f"chmod +x {shlex.quote(wrapper)} && printf '%s\\n' {shlex.quote(wrapper)} > {shlex.quote(marker)} && echo OK"
        )
        ok, out, err = _run_remote_or_local(target_machine, setup_cmd, timeout_s=20)
        if not ok or "OK" not in out:
            return False, "", f"写入镜像 Python 代理脚本失败：{(err or out)[-260:]}"
        return True, wrapper, f"已将 {target_machine['name']} 的 Evalith 离线运行环境绑定为镜像内置 Python：{image_uri} ({py_bin})"

    if kind == "prebuilt_python":
        if not machine:
            return {"ok": False, "size_bytes": 0, "sha256": "", "package_count": 0, "packages_summary": "", "detail": "预装 Python 环境必须指定所属算力机"}
        if machine.get("auth_status") == "forbidden":
            return {"ok": False, "size_bytes": 0, "sha256": "", "package_count": 0, "packages_summary": "", "detail": "目标算力机禁止使用"}
        cmd = (
            f"{shlex.quote(raw_path)} -c "
            "\"import sys, json; mods=[]; "
            "exec('for m in (\\\"pydantic\\\",\\\"yaml\\\",\\\"rich\\\",\\\"typer\\\"):\\n try: __import__(m); mods.append(m)\\n except Exception: pass'); "
            "print(json.dumps({'py': f'{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}', 'ok311': sys.version_info >= (3,11), 'mods': mods}))\""
        )
        ok, out, err = _run_remote_or_local(machine, cmd, timeout_s=20)
        if not ok or not out.strip():
            return {"ok": False, "size_bytes": 0, "sha256": "", "package_count": 0, "packages_summary": "", "detail": f"无法执行 {raw_path}：{(err or out)[-260:]}"}
        try:
            import json as _json
            info = _json.loads(out.splitlines()[-1])
        except Exception as exc:
            return {"ok": False, "size_bytes": 0, "sha256": "", "package_count": 0, "packages_summary": "", "detail": f"解析 Python 探针输出失败：{exc}"}
        mods = info.get("mods") or []
        ok311 = bool(info.get("ok311"))
        py_ver = info.get("py") or ""
        missing = [m for m in ("pydantic", "yaml", "rich", "typer") if m not in mods]
        if ok311 and not missing:
            return {
                "ok": True,
                "size_bytes": 0,
                "sha256": "",
                "package_count": len(mods),
                "packages_summary": f"Python {py_ver} · 已就绪: {', '.join(mods)}",
                "detail": f"目标机预装 Python {py_ver} 离线校验通过（Evalith 4 项依赖齐备）",
            }
        return {
            "ok": False,
            "size_bytes": 0,
            "sha256": "",
            "package_count": len(mods),
            "packages_summary": f"Python {py_ver} · 缺失: {', '.join(missing) or 'Python<3.11'}",
            "detail": f"Python {py_ver} 不满足要求（需 >=3.11 且包含 pydantic/yaml/rich/typer，当前缺失：{', '.join(missing) or '版本过低'}）",
        }

    # wheelhouse_archive or wheelhouse_dir on controller (when machine is None)
    if machine is None:
        p = Path(raw_path).expanduser()
        if not p.exists():
            return {"ok": False, "size_bytes": 0, "sha256": "", "package_count": 0, "packages_summary": "", "detail": f"控制面路径不存在：{p}"}
        whl_names: list[str] = []
        size_bytes = 0
        digest = ""
        if p.is_dir():
            for fp in p.rglob("*.whl"):
                whl_names.append(fp.name)
                try:
                    size_bytes += fp.stat().st_size
                except OSError:
                    pass
            digest = hashlib.sha256(f"whldir:{p}:{len(whl_names)}:{size_bytes}".encode()).hexdigest()
        else:
            size_bytes = p.stat().st_size
            digest = sha256_file(p)
            low = p.name.lower()
            try:
                if low.endswith((".tar.gz", ".tgz", ".tar")):
                    with tarfile.open(p, "r:*") as tf:
                        whl_names = [Path(m.name).name for m in tf.getmembers() if m.name.endswith(".whl")]
                elif low.endswith(".zip"):
                    with zipfile.ZipFile(p, "r") as zf:
                        whl_names = [Path(n).name for n in zf.namelist() if n.endswith(".whl")]
                else:
                    return {"ok": False, "size_bytes": size_bytes, "sha256": digest, "package_count": 0, "packages_summary": "", "detail": "仅支持 .tar.gz / .tgz / .zip 格式的 Wheelhouse 离线包"}
            except Exception as exc:
                return {"ok": False, "size_bytes": size_bytes, "sha256": digest, "package_count": 0, "packages_summary": "", "detail": f"解析 Wheelhouse 压缩包失败：{exc}"}

        low_whls = [w.lower() for w in whl_names]
        found_req = [r for r in required_pkgs if any(w.startswith(r) or f"-{r}" in w for w in low_whls)]
        missing_req = [r for r in required_pkgs if r not in found_req]
        ok_w = len(whl_names) > 0 and (env_row.get("target_component") != "evalith" or len(missing_req) == 0)
        summary = f"{len(whl_names)} 个 .whl" + (f" · 核心齐备({', '.join(found_req)})" if not missing_req else f" · 缺 {', '.join(missing_req)}")
        return {
            "ok": ok_w,
            "size_bytes": size_bytes,
            "sha256": digest,
            "package_count": len(whl_names),
            "packages_summary": summary,
            "detail": f"Wheelhouse 校验通过（{summary}）" if ok_w else f"Wheelhouse 不完整：{summary}",
        }

    # Remote wheelhouse on a specific machine
    py_code = f"""import json, pathlib, tarfile, zipfile
p = pathlib.Path({raw_path!r}).expanduser()
if not p.exists():
    print(json.dumps({{"ok": False, "detail": f"目标机路径不存在：{{p}}"}})); raise SystemExit(0)
whls = []
sz = 0
if p.is_dir():
    for fp in p.rglob('*.whl'):
        whls.append(fp.name); sz += fp.stat().st_size
else:
    sz = p.stat().st_size
    low = p.name.lower()
    if low.endswith(('.tar.gz', '.tgz', '.tar')):
        with tarfile.open(p, 'r:*') as tf: whls = [pathlib.Path(m.name).name for m in tf.getmembers() if m.name.endswith('.whl')]
    elif low.endswith('.zip'):
        with zipfile.ZipFile(p, 'r') as zf: whls = [pathlib.Path(n).name for n in zf.namelist() if n.endswith('.whl')]
print(json.dumps({{"ok": True, "size_bytes": sz, "whls": whls[:300]}}))
"""
    ok, out, err = _run_remote_or_local(machine, f"python3 -c {shlex.quote(py_code)}", timeout_s=30)
    if not ok or not out.strip():
        return {"ok": False, "size_bytes": 0, "sha256": "", "package_count": 0, "packages_summary": "", "detail": f"SSH 校验失败：{err or out}"}
    import json as _json
    data = _json.loads(out.splitlines()[-1])
    if not data.get("ok"):
        return {"ok": False, "size_bytes": 0, "sha256": "", "package_count": 0, "packages_summary": "", "detail": data.get("detail", "路径不存在")}
    whls = data.get("whls") or []
    low_whls = [w.lower() for w in whls]
    missing_req = [r for r in required_pkgs if not any(w.startswith(r) for w in low_whls)]
    ok_w = len(whls) > 0 and (env_row.get("target_component") != "evalith" or len(missing_req) == 0)
    summary = f"{len(whls)} 个 .whl" + (" · Evalith 核心齐备" if not missing_req else f" · 缺 {', '.join(missing_req)}")
    return {
        "ok": ok_w,
        "size_bytes": int(data.get("size_bytes") or 0),
        "sha256": "",
        "package_count": len(whls),
        "packages_summary": summary,
        "detail": f"目标机 Wheelhouse 校验通过（{summary}）" if ok_w else f"目标机 Wheelhouse 缺失依赖：{summary}",
    }


def deploy_offline_env_to_machine(
    env_row: dict[str, Any],
    target_machine: dict[str, Any],
) -> tuple[bool, str, str]:
    """Deploy an offline Wheelhouse or bind a prebuilt Python to `<work_root>/evalith-venv` with ZERO internet access."""
    if target_machine.get("auth_status") == "forbidden":
        return False, "", "目标算力机器授权状态为「禁止使用」"
    ok_root, root, err_root = ensure_work_root(target_machine)
    if not ok_root:
        return False, "", err_root

    kind = env_row.get("env_kind") or "wheelhouse_archive"
    raw_path = (env_row.get("path") or "").strip()

    if kind == "docker_image_python":
        chk = inspect_offline_env(env_row, target_machine)
        if not chk.get("ok"):
            return False, "", chk.get("detail") or "镜像内置 Python 校验失败"
        image_uri, py_bin = _parse_docker_python_spec(raw_path)
        wrapper = f"{root}/evalith-docker-python.sh"
        marker = f"{root}/evalith-python.path"
        wrapper_body = (
            "#!/usr/bin/env bash\n"
            "set -e\n"
            "ENV_ARGS=()\n"
            'if [ -n "${PYTHONPATH:-}" ]; then ENV_ARGS+=(-e "PYTHONPATH=${PYTHONPATH}"); fi\n'
            f"exec docker run --rm --network host -v {shlex.quote(root)}:{shlex.quote(root)} "
            '"${ENV_ARGS[@]}" '
            f"--entrypoint {shlex.quote(py_bin)} {shlex.quote(image_uri)} \"$@\"\n"
        )
        setup_cmd = (
            f"cat <<'__XFORGE_EOF__' > {shlex.quote(wrapper)}\n"
            f"{wrapper_body}"
            "__XFORGE_EOF__\n"
            f"chmod +x {shlex.quote(wrapper)} && printf '%s\\n' {shlex.quote(wrapper)} > {shlex.quote(marker)} && echo OK"
        )
        ok, out, err = _run_remote_or_local(target_machine, setup_cmd, timeout_s=20)
        if not ok or "OK" not in out:
            return False, "", f"写入镜像 Python 代理脚本失败：{(err or out)[-260:]}"
        return True, wrapper, f"已将 {target_machine['name']} 的 Evalith 离线运行环境绑定为镜像内置 Python：{image_uri} ({py_bin})"

    if kind == "prebuilt_python":
        chk = inspect_offline_env(env_row, target_machine)
        if not chk.get("ok"):
            return False, "", chk.get("detail") or "预装 Python 校验失败"
        marker = f"{root}/evalith-python.path"
        ok, _, err = _run_remote_or_local(
            target_machine,
            f"printf '%s\\n' {shlex.quote(raw_path)} > {shlex.quote(marker)} && echo OK",
            timeout_s=15,
        )
        if not ok:
            return False, "", f"写入离线 Python 绑定标记失败：{err}"
        return True, raw_path, f"已将 {target_machine['name']} 的 Evalith 运行环境绑定为预装 Python：{raw_path}"

    # Push wheelhouse from controller if machine_id is empty, otherwise use path on target machine directly
    remote_wh_dir = f"{root}/wheelhouse"
    if not env_row.get("machine_id"):
        src = Path(raw_path).expanduser()
        if not src.exists():
            return False, "", f"控制面 Wheelhouse 不存在：{src}"
        if src.is_dir():
            tar_proc = subprocess.run(["tar", "-czf", "-", "-C", str(src), "."], capture_output=True, timeout=60)
            if tar_proc.returncode != 0:
                return False, "", f"打包控制面 Wheelhouse 目录失败：{tar_proc.stderr.decode('utf-8', errors='replace')[:200]}"
            payload_bytes = tar_proc.stdout
            unpack_cmd = f"rm -rf {shlex.quote(remote_wh_dir)} && mkdir -p {shlex.quote(remote_wh_dir)} && tar -xzf - -C {shlex.quote(remote_wh_dir)} && echo UNPACK_OK"
        elif src.name.lower().endswith((".tar.gz", ".tgz", ".tar")):
            payload_bytes = src.read_bytes()
            unpack_cmd = f"rm -rf {shlex.quote(remote_wh_dir)} && mkdir -p {shlex.quote(remote_wh_dir)} && tar -xzf - -C {shlex.quote(remote_wh_dir)} && echo UNPACK_OK"
        else:
            payload_bytes = src.read_bytes()
            remote_zip = f"{root}/wheelhouse.zip"
            unpack_cmd = (
                f"rm -rf {shlex.quote(remote_wh_dir)} && mkdir -p {shlex.quote(remote_wh_dir)} "
                f"&& cat > {shlex.quote(remote_zip)} "
                f"&& python3 -c \"import zipfile; zipfile.ZipFile({remote_zip!r}).extractall({remote_wh_dir!r})\" "
                f"&& rm -f {shlex.quote(remote_zip)} && echo UNPACK_OK"
            )

        cmd, env, build_err = build_ssh_command(target_machine, unpack_cmd)
        if build_err:
            return False, "", build_err
        proc = subprocess.run(cmd, input=payload_bytes, capture_output=True, timeout=180, env=env)
        out = proc.stdout.decode("utf-8", errors="replace")
        err = proc.stderr.decode("utf-8", errors="replace")
        if proc.returncode != 0 or "UNPACK_OK" not in out:
            return False, "", f"推送 Wheelhouse 至目标机失败：{(err or out)[-300:]}"
    else:
        if env_row.get("machine_id") != target_machine.get("id"):
            return False, "", "该 Wheelhouse 登记在另一台算力机上；如需跨机分发，请导入到控制面制品库。"
        prep = f"""set -e
SRC={shlex.quote(raw_path)}
DST={shlex.quote(remote_wh_dir)}
rm -rf "$DST" && mkdir -p "$DST"
if [ -d "$SRC" ]; then
  cp -r "$SRC"/. "$DST"/
elif [[ "$SRC" == *.zip ]]; then
  python3 -c "import zipfile; zipfile.ZipFile('$SRC').extractall('$DST')"
else
  tar -xzf "$SRC" -C "$DST"
fi
echo UNPACK_OK
"""
        ok_p, out_p, err_p = _run_remote_or_local(target_machine, prep, timeout_s=120)
        if not ok_p or "UNPACK_OK" not in out_p:
            return False, "", f"在目标机准备 Wheelhouse 失败：{(err_p or out_p)[-300:]}"

    venv_dir = f"{root}/evalith-venv"
    venv_py = f"{venv_dir}/bin/python"
    install_script = f"""set -e
WH_DIR={shlex.quote(remote_wh_dir)}
VENV_DIR={shlex.quote(venv_dir)}
VENV_PY={shlex.quote(venv_py)}
# Locate directory actually containing .whl files (handle single top-level folder inside archive)
WH_ACTUAL=$(find "$WH_DIR" -name "*.whl" -printf "%h\\n" 2>/dev/null | head -n 1 || true)
if [ -z "$WH_ACTUAL" ]; then
  WH_ACTUAL="$WH_DIR"
fi
PY311=$(command -v python3.13 || command -v python3.12 || command -v python3.11 || true)
if [ -z "$PY311" ] && [ -x "$VENV_PY" ]; then
  PY311="$VENV_PY"
fi
if [ -z "$PY311" ]; then
  echo "__NO_PY311__"
  exit 14
fi
if [ ! -x "$VENV_PY" ]; then
  "$PY311" -m venv "$VENV_DIR" 2>&1
fi
"$VENV_PY" -m pip install --no-index --find-links "$WH_ACTUAL" "pydantic>=2.7,<3" "pyyaml>=6.0" "rich>=13.7" "typer>=0.12" 2>&1
"$VENV_PY" -c "import sys, pydantic, yaml, typer, rich; assert sys.version_info >= (3, 11)"
rm -f {shlex.quote(root + '/evalith-python.path')}
echo "__OFFLINE_VENV_OK__=$VENV_PY"
"""
    ok_i, out_i, err_i = _run_remote_or_local(target_machine, install_script, timeout_s=180)
    if "__NO_PY311__" in out_i:
        return False, "", "目标机缺少本地 Python >= 3.11 解释器（python3.11 / 3.12 / 3.13），请先安装或在「离线运行依赖」中绑定已有 Conda/Python 路径。"
    if not ok_i or "__OFFLINE_VENV_OK__=" not in out_i:
        return False, "", f"离线 pip 安装失败（--no-index）：{(err_i or out_i)[-400:]}"
    py_path = [ln for ln in out_i.splitlines() if ln.startswith("__OFFLINE_VENV_OK__=")][-1].split("=", 1)[1].strip()
    return True, py_path, f"已在 {target_machine['name']} 完成零外网离线部署：{py_path}"


def check_machine_offline_readiness(
    machine: dict[str, Any],
    components: list[dict[str, Any]],
    base_images: list[dict[str, Any]],
    offline_envs: list[dict[str, Any]],
    weights: list[dict[str, Any]],
    ai_models: list[dict[str, Any]],
) -> dict[str, Any]:
    """Run a comprehensive read-only air-gapped readiness audit on a target compute machine."""
    if machine.get("auth_status") == "forbidden":
        return {
            "machineId": machine["id"],
            "machineName": machine["name"],
            "overallReady": False,
            "checks": [
                {"key": "auth", "label": "机器授权状态", "status": "error", "detail": "该算力机当前标记为「禁止使用」，已阻断巡检。"}
            ],
        }

    root = get_work_root(machine)
    probe_script = f"""set +e
ROOT={shlex.quote(root)}
mkdir -p "$ROOT" 2>/dev/null
WORK_WRITABLE=$([ -w "$ROOT" ] && echo 1 || echo 0)
DOCKER_OK=$(docker info >/dev/null 2>&1 && echo 1 || echo 0)
IMGS=$(docker images --format "{{{{.Repository}}}}:{{{{.Tag}}}}" 2>/dev/null | tr '\\n' ',' || true)
MARKER_PY=""
if [ -f "$ROOT/evalith-python.path" ]; then
  MARKER_PY=$(head -n 1 "$ROOT/evalith-python.path" | tr -d '\\r')
fi
EVALITH_PY=""
for cand in "$MARKER_PY" "$ROOT/evalith-venv/bin/python"; do
  if [ -n "$cand" ] && [ -x "$cand" ] && "$cand" -c "import sys, pydantic, yaml, typer, rich; assert sys.version_info >= (3,11)" >/dev/null 2>&1; then
    EVALITH_PY="$cand"
    break
  fi
done
PY311_BIN=$(command -v python3.13 || command -v python3.12 || command -v python3.11 || true)
echo "WORK_WRITABLE=$WORK_WRITABLE"
echo "DOCKER_OK=$DOCKER_OK"
echo "EVALITH_PY=$EVALITH_PY"
echo "PY311_BIN=$PY311_BIN"
echo "IMGS=$IMGS"
"""
    ok, out, err = _run_remote_or_local(machine, probe_script, timeout_s=20)
    kv: dict[str, str] = {}
    for ln in out.splitlines():
        if "=" in ln:
            k, v = ln.split("=", 1)
            kv[k.strip()] = v.strip()

    checks: list[dict[str, Any]] = []
    if not ok:
        checks.append({
            "key": "ssh",
            "label": "SSH 连通性与工作目录",
            "status": "error",
            "detail": f"无法连接 {machine['name']}：{(err or out)[-220:]}",
        })
        return {"machineId": machine["id"], "machineName": machine["name"], "overallReady": False, "checks": checks}

    checks.append({
        "key": "ssh",
        "label": "SSH 连通性与隔离工作目录",
        "status": "ok" if kv.get("WORK_WRITABLE") == "1" else "error",
        "detail": f"SSH 可达 · 工作目录 {root} {'可写' if kv.get('WORK_WRITABLE') == '1' else '不可写'}",
    })

    # Base images check
    local_imgs = {x.strip() for x in (kv.get("IMGS") or "").split(",") if x.strip()}
    backend_imgs = [img for img in base_images if img.get("backend") in (machine.get("backend"), "all")]
    ready_imgs = [img for img in backend_imgs if img.get("image_uri") in local_imgs]
    if kv.get("DOCKER_OK") != "1":
        checks.append({"key": "docker", "label": "本地基础运行镜像 (Docker)", "status": "error", "detail": "目标机 Docker 不可用或无执行权限"})
    elif not backend_imgs:
        checks.append({"key": "docker", "label": "本地基础运行镜像 (Docker)", "status": "warning", "detail": f"尚未登记适用于 {machine.get('backend')} 的基础镜像（建议点击「扫描节点本地镜像导入」）"})
    elif not ready_imgs:
        checks.append({"key": "docker", "label": "本地基础运行镜像 (Docker)", "status": "error", "detail": f"已登记 {len(backend_imgs)} 个镜像，但该节点本地均未就绪（请通过 docker load 导入或扫描本机已有镜像）"})
    else:
        checks.append({
            "key": "docker",
            "label": "本地基础运行镜像 (Docker)",
            "status": "ok",
            "detail": f"{len(ready_imgs)}/{len(backend_imgs)} 个适用镜像已在本地就绪（{', '.join(i['name'] for i in ready_imgs[:3])}）",
        })

    # Evalith offline Python runtime
    evalith_py = kv.get("EVALITH_PY") or ""
    py311_bin = kv.get("PY311_BIN") or ""
    if evalith_py:
        checks.append({
            "key": "evalith_py",
            "label": "Evalith 离线 Python 运行环境",
            "status": "ok",
            "detail": f"已离线就绪：{evalith_py}（Python>=3.11 + pydantic/yaml/rich/typer 齐备，无需联网）",
        })
    else:
        has_wh = any(e.get("verify_status") == "ok" for e in offline_envs)
        checks.append({
            "key": "evalith_py",
            "label": "Evalith 离线 Python 运行环境",
            "status": "warning" if (py311_bin and has_wh) else "error",
            "detail": (
                f"节点尚未初始化 evalith-venv（检测到 {py311_bin}，可在「离线运行依赖」一键断网部署）"
                if (py311_bin and has_wh)
                else f"节点尚未就绪（本地 Python3.11+: {py311_bin or '未找到'}；已入库离线依赖包: {len(offline_envs)} 个）"
            ),
        })

    # Default components offline availability
    comp_msgs = []
    comp_ok = True
    for ck in ("xengine", "evalith", "evolith"):
        cands = [c for c in components if c.get("component") == ck]
        chosen = next((c for c in cands if c.get("is_default")), cands[0] if cands else None)
        if not chosen:
            if ck in ("xengine", "evalith"):
                comp_ok = False
            comp_msgs.append(f"{ck.upper()}: 未配置")
            continue
        st = chosen.get("source_type") or "git"
        if st in ("offline_archive", "local_path"):
            ok_v = chosen.get("verify_status") == "ok"
            if not ok_v and ck in ("xengine", "evalith"):
                comp_ok = False
            comp_msgs.append(f"{ck.upper()}: {'离线就绪' if ok_v else '离线包待校验'}({chosen['name']})")
        else:
            # Check if controller repo cache already exists for air-gapped push
            cached = (get_db_path().parent / "repos" / ck / ".git").exists()
            comp_msgs.append(f"{ck.upper()}: Git({'控制面已缓存' if cached else '需联网首次拉取'})")
            if not cached and ck in ("xengine", "evalith"):
                comp_ok = False
    checks.append({
        "key": "components",
        "label": "三组件离线代码制品 (XEngine / Evalith / Evolith)",
        "status": "ok" if comp_ok else "warning",
        "detail": " · ".join(comp_msgs),
    })

    # Local model weights on this machine
    m_weights = [w for w in weights if w.get("machine_id") == machine["id"]]
    parsed_w = [w for w in m_weights if w.get("inspect_status") == "ok"]
    checks.append({
        "key": "weights",
        "label": "本地部署模型权重",
        "status": "ok" if parsed_w else ("warning" if m_weights else "warning"),
        "detail": (
            f"已登记 {len(m_weights)} 个本地权重，其中 {len(parsed_w)} 个已解析 config.json"
            if m_weights
            else "该算力机尚未登记本地模型权重（请前往「模型权重」扫描 /data/models）"
        ),
    })

    # Local/intranet AI models configured
    enabled_ai = [m for m in ai_models if m.get("enabled")]
    local_ai = [
        m for m in enabled_ai
        if any(tok in str(m.get("provider_base_url") or "") for tok in ("127.0.0.1", "localhost", "10.", "192.168.", "172."))
    ]
    checks.append({
        "key": "ai_models",
        "label": "本地/内网 AI 辅助模型（Agent 可选）",
        "status": "ok" if local_ai else "neutral",
        "detail": (
            f"已配置 {len(local_ai)} 个本地/内网 AI 模型（总计 {len(enabled_ai)} 个可用）"
            if local_ai
            else f"当前未配置本机/内网 AI 端点（总计 {len(enabled_ai)} 个模型；纯人工验收可不配）"
        ),
    })

    overall = all(c["status"] == "ok" for c in checks if c["key"] in ("ssh", "docker", "evalith_py", "components"))
    return {
        "machineId": machine["id"],
        "machineName": machine["name"],
        "backend": machine.get("backend"),
        "overallReady": overall,
        "checks": checks,
    }
