"""Local-first code catalog scanner for XForge (air-gapped first, zero external network calls).

Extracts live metadata directly from the actual local XEngine / Evolith / Evalith
source directories, offline archives (.tar.gz/.tgz/.tar/.zip), remote-machine local paths,
or existing controller-local git caches — never from static realData.json snapshots and
never by contacting remote GitHub.

Extracted artifacts:
  - XEngine  -> supportMatrix (parsed via AST from worker/xengine_worker/capabilities.py,
                               with fallback to docs/guides/support-matrix.md)
             -> dockerfiles   (scanned from deploy/docker/Dockerfile.*)
  - Evolith  -> profiles      (scanned from profiles/*.json)
  - Evalith  -> evalithSuites (scanned from src/evalith/builtin_suites/*.json)
"""
from __future__ import annotations

import ast
import json
import shlex
import subprocess
import tarfile
import zipfile
from pathlib import Path
from typing import Any

from .db import get_conn, get_db_path, utc_now
from .prober import _run_remote_or_local

CATALOG_META_KEY = "local_code_catalog_v1"

_COMP_CACHE_DIRNAME = {
    "xengine": "XEngine",
    "evolith": "evolith",
    "evalith": "evalith",
}

# Friendly display titles for well-known built-in suites (still strictly discovered from local JSON)
_SUITE_TITLE_HINTS = {
    "quick_smoke": "快速冒烟",
    "mimo_9b_sm120_tp1": "MiMo-9B SM120 单卡矩阵",
    "qwen4_plan1_plan2": "Qwen4 标准双计划",
    "dsv41_sm120_tp8": "DeepSeek-V4.1 SM120 8卡",
    "dsv41_ascend_950pr_h2h": "DeepSeek-V4.1 昇腾对标",
    "agent_trace_slo": "编码 Agent 轨迹 SLO",
}


# ---------------------------------------------------------------------------
# Pure text parsers (used identically for local dir, archive bytes, remote SSH)
# ---------------------------------------------------------------------------

def _ast_const(node: ast.AST) -> Any:
    if isinstance(node, ast.Constant):
        return node.value
    if isinstance(node, (ast.Tuple, ast.List)):
        return [_ast_const(e) for e in node.elts]
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.USub) and isinstance(node.operand, ast.Constant):
        return -node.operand.value
    return None


def parse_capabilities_py(text: str) -> list[dict[str, Any]]:
    """Safely parse CAPABILITY_MATRIX from worker/xengine_worker/capabilities.py via AST."""
    try:
        tree = ast.parse(text)
    except SyntaxError:
        return []

    matrix_node: ast.AST | None = None
    for stmt in tree.body:
        if isinstance(stmt, ast.AnnAssign) and isinstance(stmt.target, ast.Name) and stmt.target.id == "CAPABILITY_MATRIX":
            matrix_node = stmt.value
            break
        if isinstance(stmt, ast.Assign):
            for tgt in stmt.targets:
                if isinstance(tgt, ast.Name) and tgt.id == "CAPABILITY_MATRIX":
                    matrix_node = stmt.value
                    break
            if matrix_node is not None:
                break

    if not isinstance(matrix_node, (ast.Tuple, ast.List)):
        return []

    rows: list[dict[str, Any]] = []
    for elem in matrix_node.elts:
        if not isinstance(elem, ast.Call):
            continue
        kw: dict[str, Any] = {}
        for k in elem.keywords:
            if k.arg:
                kw[k.arg] = _ast_const(k.value)
        backend = str(kw.get("backend") or "").strip()
        runner = str(kw.get("runner_class") or "").strip()
        if not backend or not runner:
            continue
        world_sizes = kw.get("supported_world_sizes") or []
        pp_sizes = kw.get("supported_pp_sizes") or [1]
        ws_str = ",".join(str(x) for x in world_sizes) if world_sizes else "—"
        pp_str = ",".join(str(x) for x in pp_sizes) if pp_sizes else "1"
        mm = kw.get("supports_multimodal") or []
        pbt = kw.get("required_page_block_tokens")
        rows.append({
            "backend": backend,
            "hardware": str(kw.get("hardware_target") or ""),
            "modelTypes": [str(x) for x in (kw.get("model_types") or [])],
            "runner": runner,
            "precisions": [str(x) for x in (kw.get("supported_precisions") or [])],
            "world": f"{ws_str} / PP={pp_str}",
            "pageBlock": str(pbt) if pbt is not None else "runner-defined",
            "cudaGraph": "Yes" if kw.get("supports_cuda_graph") else "No",
            "apc": "Yes" if kw.get("supports_apc") else "No",
            "spec": [str(x) for x in (kw.get("supports_spec_methods") or [])],
            "multimodal": ", ".join(str(x) for x in mm) if mm else "text-only",
            "toolCalling": "Yes" if kw.get("supports_tool_calling") else "No",
            "requiresVllm": "Yes" if kw.get("requires_vllm") else "No",
            "evidence": str(kw.get("verified_evidence") or ""),
        })
    return rows


def parse_support_matrix_md(text: str) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    in_table = False
    for line in text.splitlines():
        if "<!-- BEGIN GENERATED SUPPORT MATRIX -->" in line:
            in_table = True
            continue
        if "<!-- END GENERATED SUPPORT MATRIX -->" in line:
            break
        if not in_table or not line.startswith("|"):
            continue
        cols = [c.strip() for c in line.strip("|").split("|")]
        if len(cols) < 14 or cols[0] == "Backend" or cols[0].startswith("---"):
            continue
        clean = lambda s: s.replace("`", "").replace("**", "").strip()
        rows.append({
            "backend": clean(cols[0]),
            "hardware": clean(cols[1]),
            "modelTypes": [x.strip() for x in clean(cols[2]).split(",") if x.strip()],
            "runner": clean(cols[3]),
            "precisions": [x.strip() for x in clean(cols[4]).split(",") if x.strip()],
            "world": clean(cols[5]),
            "pageBlock": clean(cols[6]),
            "cudaGraph": clean(cols[7]),
            "apc": clean(cols[8]),
            "spec": [x.strip() for x in clean(cols[9]).split(",") if x.strip()],
            "multimodal": clean(cols[10]),
            "toolCalling": clean(cols[12]),
            "requiresVllm": clean(cols[13]),
            "evidence": clean(cols[14]) if len(cols) > 14 else "",
        })
    return rows


def parse_dockerfile_entry(name: str, rel_path: str, text: str) -> dict[str, Any]:
    lines = text.splitlines()
    from_lines = [ln.strip() for ln in lines if ln.strip().upper().startswith("FROM ")]
    return {
        "name": name,
        "path": rel_path,
        "backend": name.replace("Dockerfile.", "", 1),
        "baseFrom": from_lines[0] if from_lines else None,
        "lineCount": len(lines),
    }


def parse_profile_entry(filename: str, text: str) -> dict[str, Any] | None:
    try:
        data = json.loads(text)
    except Exception:
        return None
    if not isinstance(data, dict):
        return None
    stem = filename[:-5] if filename.endswith(".json") else filename
    return {
        "file": f"profiles/{filename}",
        "name": str(data.get("name") or stem),
        "engine": data.get("engine"),
        "hardware": data.get("hardware"),
        "modelFamily": data.get("model_family"),
        "backend": (data.get("docker") or {}).get("backend"),
        "dockerfile": (data.get("docker") or {}).get("dockerfile"),
        "specMethod": (data.get("nebula") or {}).get("speculative_method"),
        "specTokens": (data.get("nebula") or {}).get("num_speculative_tokens"),
        "approvedPolicyPath": data.get("approved_policy_path"),
    }


def parse_suite_entry(filename: str, text: str) -> dict[str, Any] | None:
    try:
        data = json.loads(text)
    except Exception:
        return None
    if not isinstance(data, dict):
        return None
    stem = filename[:-5] if filename.endswith(".json") else filename
    sid = str(data.get("suite_id") or stem).strip()
    if not sid:
        return None
    gates = data.get("gates") if isinstance(data.get("gates"), list) else []
    scenarios = data.get("scenarios") if isinstance(data.get("scenarios"), list) else []
    agent_trace = data.get("agent_trace") if isinstance(data.get("agent_trace"), dict) else None
    hint = _SUITE_TITLE_HINTS.get(sid)
    display_name = f"{hint} ({sid})" if hint else sid
    return {
        "id": sid,
        "name": display_name,
        "gates": len(gates),
        "scenarios": len(scenarios),
        "description": str(data.get("description") or "").strip(),
        "file": f"src/evalith/builtin_suites/{filename}",
        "isCustom": False,
        "coldJitRatioThreshold": float(data.get("cold_jit_ratio_threshold") or 1.25),
        "gatesSpec": gates,
        "scenariosSpec": scenarios,
        "agentTrace": agent_trace,
    }


# ---------------------------------------------------------------------------
# Readers for (1) local directory, (2) local archive, (3) remote machine dir
# ---------------------------------------------------------------------------

def _git_pick_ref(root: Path, preferred_ref: str = "") -> str | None:
    if not ((root / ".git").exists() or (root / "HEAD").is_file()):
        return None
    candidates = [r for r in (preferred_ref, "HEAD", "refs/heads/main", "refs/heads/master", "FETCH_HEAD") if r]
    for ref in candidates:
        try:
            proc = subprocess.run(
                ["git", "-C", str(root), "rev-parse", "--verify", f"{ref}^{{commit}}"],
                capture_output=True,
                text=True,
                timeout=5,
            )
            if proc.returncode == 0 and proc.stdout.strip():
                return proc.stdout.strip()
        except Exception:
            continue
    return None


def _git_show_file(root: Path, ref: str, rel_path: str) -> str:
    try:
        proc = subprocess.run(
            ["git", "-C", str(root), "show", f"{ref}:{rel_path}"],
            capture_output=True,
            text=True,
            timeout=5,
        )
        if proc.returncode == 0:
            return proc.stdout
    except Exception:
        pass
    return ""


def _git_list_dir(root: Path, ref: str, rel_dir: str) -> list[str]:
    try:
        proc = subprocess.run(
            ["git", "-C", str(root), "ls-tree", "--name-only", ref, f"{rel_dir.rstrip('/')}/"],
            capture_output=True,
            text=True,
            timeout=5,
        )
        if proc.returncode == 0:
            return [ln.strip() for ln in proc.stdout.splitlines() if ln.strip()]
    except Exception:
        pass
    return []


def _scan_xengine_dir(root: Path, preferred_ref: str = "") -> tuple[list[dict[str, Any]], list[dict[str, Any]], str]:
    cap_path = root / "worker" / "xengine_worker" / "capabilities.py"
    md_path = root / "docs" / "guides" / "support-matrix.md"
    matrix: list[dict[str, Any]] = []
    source_file = ""
    if cap_path.is_file():
        matrix = parse_capabilities_py(cap_path.read_text(encoding="utf-8", errors="ignore"))
        if matrix:
            source_file = "worker/xengine_worker/capabilities.py"
    if not matrix and md_path.is_file():
        matrix = parse_support_matrix_md(md_path.read_text(encoding="utf-8", errors="ignore"))
        if matrix:
            source_file = "docs/guides/support-matrix.md"

    dockerfiles: list[dict[str, Any]] = []
    docker_dir = root / "deploy" / "docker"
    if docker_dir.is_dir():
        for f in sorted(docker_dir.glob("Dockerfile.*")):
            if f.is_file():
                dockerfiles.append(
                    parse_dockerfile_entry(
                        f.name,
                        f"deploy/docker/{f.name}",
                        f.read_text(encoding="utf-8", errors="ignore"),
                    )
                )

    # Fallback for no-checkout / bare local git repo caches (zero network)
    if not matrix and not dockerfiles:
        ref = _git_pick_ref(root, preferred_ref)
        if ref:
            cap_text = _git_show_file(root, ref, "worker/xengine_worker/capabilities.py")
            if cap_text:
                matrix = parse_capabilities_py(cap_text)
                if matrix:
                    source_file = f"git:{ref[:12]}:worker/xengine_worker/capabilities.py"
            if not matrix:
                md_text = _git_show_file(root, ref, "docs/guides/support-matrix.md")
                if md_text:
                    matrix = parse_support_matrix_md(md_text)
                    if matrix:
                        source_file = f"git:{ref[:12]}:docs/guides/support-matrix.md"
            for rel in sorted(_git_list_dir(root, ref, "deploy/docker")):
                fname = rel.rsplit("/", 1)[-1]
                if fname.startswith("Dockerfile."):
                    txt = _git_show_file(root, ref, rel)
                    if txt:
                        dockerfiles.append(parse_dockerfile_entry(fname, rel, txt))
    return matrix, dockerfiles, source_file


def _scan_evolith_dir(root: Path, preferred_ref: str = "") -> list[dict[str, Any]]:
    prof_dir = root / "profiles"
    if prof_dir.is_dir():
        out: list[dict[str, Any]] = []
        for p in sorted(prof_dir.glob("*.json")):
            if not p.is_file():
                continue
            entry = parse_profile_entry(p.name, p.read_text(encoding="utf-8", errors="ignore"))
            if entry:
                out.append(entry)
        return out
    ref = _git_pick_ref(root, preferred_ref)
    if ref:
        out = []
        for rel in sorted(_git_list_dir(root, ref, "profiles")):
            if rel.endswith(".json"):
                entry = parse_profile_entry(rel.rsplit("/", 1)[-1], _git_show_file(root, ref, rel))
                if entry:
                    out.append(entry)
        return out
    return []


def _scan_evalith_dir(root: Path, preferred_ref: str = "") -> list[dict[str, Any]]:
    for cand in (root / "src" / "evalith" / "builtin_suites", root / "evalith" / "builtin_suites"):
        if cand.is_dir():
            out: list[dict[str, Any]] = []
            for p in sorted(cand.glob("*.json")):
                if not p.is_file():
                    continue
                entry = parse_suite_entry(p.name, p.read_text(encoding="utf-8", errors="ignore"))
                if entry:
                    out.append(entry)
            return out
    ref = _git_pick_ref(root, preferred_ref)
    if ref:
        for rel_dir in ("src/evalith/builtin_suites", "evalith/builtin_suites"):
            rels = [r for r in sorted(_git_list_dir(root, ref, rel_dir)) if r.endswith(".json")]
            if rels:
                out = []
                for rel in rels:
                    entry = parse_suite_entry(rel.rsplit("/", 1)[-1], _git_show_file(root, ref, rel))
                    if entry:
                        out.append(entry)
                return out
    return []


def _iter_archive_files(archive_path: Path) -> list[tuple[str, bytes]]:
    """Read only the small metadata files we care about from a tar/zip archive."""
    wanted_suffixes = (
        "worker/xengine_worker/capabilities.py",
        "docs/guides/support-matrix.md",
    )
    results: list[tuple[str, bytes]] = []

    def _is_wanted(norm: str) -> bool:
        if any(norm == s or norm.endswith("/" + s) for s in wanted_suffixes):
            return True
        if "/deploy/docker/Dockerfile." in ("/" + norm):
            return True
        if "/profiles/" in ("/" + norm) and norm.endswith(".json"):
            return True
        if "/builtin_suites/" in ("/" + norm) and norm.endswith(".json"):
            return True
        return False

    name_lower = archive_path.name.lower()
    if name_lower.endswith(".zip"):
        with zipfile.ZipFile(archive_path, "r") as zf:
            for info in zf.infolist():
                if info.is_dir():
                    continue
                norm = info.filename.lstrip("./")
                if _is_wanted(norm):
                    results.append((norm, zf.read(info.filename)))
    elif tarfile.is_tarfile(archive_path):
        with tarfile.open(archive_path, "r:*") as tf:
            for member in tf.getmembers():
                if not member.isfile():
                    continue
                norm = member.name.lstrip("./")
                if _is_wanted(norm):
                    f = tf.extractfile(member)
                    if f is not None:
                        results.append((norm, f.read()))
    return results


def _scan_archive(component: str, archive_path: Path) -> dict[str, Any]:
    files = _iter_archive_files(archive_path)
    if component == "xengine":
        cap_text = ""
        md_text = ""
        dockerfiles: list[dict[str, Any]] = []
        for norm, raw in sorted(files, key=lambda x: x[0]):
            text = raw.decode("utf-8", errors="ignore")
            if norm.endswith("worker/xengine_worker/capabilities.py"):
                cap_text = text
            elif norm.endswith("docs/guides/support-matrix.md"):
                md_text = text
            elif "/deploy/docker/Dockerfile." in ("/" + norm):
                fname = norm.rsplit("/", 1)[-1]
                dockerfiles.append(parse_dockerfile_entry(fname, f"deploy/docker/{fname}", text))
        matrix = parse_capabilities_py(cap_text) if cap_text else []
        source_file = "worker/xengine_worker/capabilities.py" if matrix else ""
        if not matrix and md_text:
            matrix = parse_support_matrix_md(md_text)
            source_file = "docs/guides/support-matrix.md" if matrix else ""
        return {"supportMatrix": matrix, "dockerfiles": dockerfiles, "sourceFile": source_file}
    if component == "evolith":
        profiles: list[dict[str, Any]] = []
        for norm, raw in sorted(files, key=lambda x: x[0]):
            if "/profiles/" in ("/" + norm) and norm.endswith(".json"):
                fname = norm.rsplit("/", 1)[-1]
                entry = parse_profile_entry(fname, raw.decode("utf-8", errors="ignore"))
                if entry:
                    profiles.append(entry)
        return {"profiles": profiles, "sourceFile": "profiles/*.json"}
    if component == "evalith":
        suites: list[dict[str, Any]] = []
        for norm, raw in sorted(files, key=lambda x: x[0]):
            if "/builtin_suites/" in ("/" + norm) and norm.endswith(".json"):
                fname = norm.rsplit("/", 1)[-1]
                entry = parse_suite_entry(fname, raw.decode("utf-8", errors="ignore"))
                if entry:
                    suites.append(entry)
        return {"evalithSuites": suites, "sourceFile": "src/evalith/builtin_suites/*.json"}
    return {}


def _scan_remote_dir(machine: dict[str, Any], component: str, remote_path: str) -> tuple[bool, dict[str, Any], str]:
    """Read target metadata files directly from a local directory on a remote compute machine over SSH."""
    if machine.get("auth_status") == "forbidden":
        return False, {}, f"算力机 {machine.get('name')} 处于禁止使用状态"

    py_script = r"""
import json, sys
from pathlib import Path

comp = sys.argv[1]
root = Path(sys.argv[2]).expanduser()
if not root.is_dir():
    print(json.dumps({"ok": False, "error": f"远端本地目录不存在: {root}"}))
    sys.exit(0)

files = {}
if comp == "xengine":
    for rel in ("worker/xengine_worker/capabilities.py", "docs/guides/support-matrix.md"):
        p = root / rel
        if p.is_file():
            files[rel] = p.read_text(encoding="utf-8", errors="ignore")
    dd = root / "deploy" / "docker"
    if dd.is_dir():
        for f in sorted(dd.glob("Dockerfile.*")):
            if f.is_file():
                files[f"deploy/docker/{f.name}"] = f.read_text(encoding="utf-8", errors="ignore")
elif comp == "evolith":
    pd = root / "profiles"
    if pd.is_dir():
        for f in sorted(pd.glob("*.json")):
            if f.is_file():
                files[f"profiles/{f.name}"] = f.read_text(encoding="utf-8", errors="ignore")
elif comp == "evalith":
    for cand in (root / "src" / "evalith" / "builtin_suites", root / "evalith" / "builtin_suites"):
        if cand.is_dir():
            for f in sorted(cand.glob("*.json")):
                if f.is_file():
                    files[f"src/evalith/builtin_suites/{f.name}"] = f.read_text(encoding="utf-8", errors="ignore")
            break

print(json.dumps({"ok": True, "files": files}))
"""
    cmd = f"python3 -c {shlex.quote(py_script)} {shlex.quote(component)} {shlex.quote(remote_path)}"
    ok, out, err = _run_remote_or_local(machine, cmd, timeout_s=20)
    if not ok:
        return False, {}, f"SSH 读取远端目录失败：{err}"
    try:
        payload = json.loads(out.strip().splitlines()[-1])
    except Exception:
        return False, {}, "远端目录扫描输出解析失败"
    if not payload.get("ok"):
        return False, {}, str(payload.get("error") or "远端目录扫描失败")

    files: dict[str, str] = payload.get("files") or {}
    if component == "xengine":
        cap_text = files.get("worker/xengine_worker/capabilities.py", "")
        md_text = files.get("docs/guides/support-matrix.md", "")
        matrix = parse_capabilities_py(cap_text) if cap_text else []
        source_file = "worker/xengine_worker/capabilities.py" if matrix else ""
        if not matrix and md_text:
            matrix = parse_support_matrix_md(md_text)
            source_file = "docs/guides/support-matrix.md" if matrix else ""
        dockerfiles = [
            parse_dockerfile_entry(k.rsplit("/", 1)[-1], k, v)
            for k, v in sorted(files.items())
            if k.startswith("deploy/docker/Dockerfile.")
        ]
        return True, {"supportMatrix": matrix, "dockerfiles": dockerfiles, "sourceFile": source_file}, ""
    if component == "evolith":
        profiles = []
        for k, v in sorted(files.items()):
            if k.startswith("profiles/") and k.endswith(".json"):
                entry = parse_profile_entry(k.rsplit("/", 1)[-1], v)
                if entry:
                    profiles.append(entry)
        return True, {"profiles": profiles, "sourceFile": "profiles/*.json"}, ""
    if component == "evalith":
        suites = []
        for k, v in sorted(files.items()):
            if k.endswith(".json"):
                entry = parse_suite_entry(k.rsplit("/", 1)[-1], v)
                if entry:
                    suites.append(entry)
        return True, {"evalithSuites": suites, "sourceFile": "src/evalith/builtin_suites/*.json"}, ""
    return True, {}, ""


# ---------------------------------------------------------------------------
# Locate active local component source & refresh persisted SQLite catalog
# ---------------------------------------------------------------------------

def get_builtin_root() -> Path:
    root = get_db_path().parent / "builtin"
    root.mkdir(parents=True, exist_ok=True)
    return root


def _default_controller_cache(component: str) -> Path:
    return get_db_path().parent / "repos" / _COMP_CACHE_DIRNAME[component]


def _find_builtin_artifact(component: str) -> Path | None:
    """Locate a built-in directory or archive under <data>/builtin for air-gapped out-of-the-box usage."""
    broot = get_builtin_root()
    names = [_COMP_CACHE_DIRNAME[component], component, component.upper()]
    for n in names:
        d = broot / n
        if d.is_dir():
            return d
        for ext in (".tar.gz", ".tgz", ".tar", ".zip", ".bundle"):
            f = broot / f"{n}{ext}"
            if f.is_file():
                return f
    # Also match prefixed archive names like xengine-v1.8.tar.gz / evolith-*.tar.gz
    for p in sorted(broot.iterdir()):
        low = p.name.lower()
        if low.startswith(component) and (p.is_dir() or low.endswith((".tar.gz", ".tgz", ".tar", ".zip"))):
            return p
    return None


def _scan_one_component(conn, component: str) -> tuple[dict[str, Any], dict[str, Any]]:
    """Scan local source for a single component. Returns (extracted_data, source_meta)."""
    now = utc_now()
    row = conn.execute(
        """
        SELECT * FROM component_versions
        WHERE component = ?
        ORDER BY is_default DESC, updated_at DESC
        LIMIT 1
        """,
        (component,),
    ).fetchone()

    meta: dict[str, Any] = {
        "component": component,
        "status": "not_found",
        "versionId": row["id"] if row else None,
        "versionName": row["name"] if row else None,
        "sourceType": (row["source_type"] or "git") if row else None,
        "localPath": "",
        "sourceFile": "",
        "detectedAt": now,
        "message": "",
    }
    empty_data: dict[str, Any] = {
        "xengine": {"supportMatrix": [], "dockerfiles": []},
        "evolith": {"profiles": []},
        "evalith": {"evalithSuites": []},
    }[component]

    # Candidate resolution strictly from local paths/archives/controller cache (zero network!)
    if row is not None:
        st = (row["source_type"] or "git").strip()
        art_path = (row["artifact_path"] or "").strip()
        art_mid = (row["artifact_machine_id"] or "").strip()
        repo_url = (row["repo_url"] or "").strip()

        # Case 1: local_path on a specific compute machine
        if st == "local_path" and art_mid and art_path:
            m = conn.execute("SELECT * FROM machines WHERE id = ?", (art_mid,)).fetchone()
            if not m:
                meta["status"] = "error"
                meta["message"] = f"关联算力机不存在（{art_mid}）"
                return empty_data, meta
            meta["localPath"] = f"[{m['name']}] {art_path}"
            ok, data, err = _scan_remote_dir(dict(m), component, art_path)
            if not ok:
                meta["status"] = "error"
                meta["message"] = err
                return empty_data, meta
            meta["status"] = "ok"
            meta["sourceFile"] = data.pop("sourceFile", "")
            meta["message"] = f"已从节点本地目录实时检测（{meta['localPath']}）"
            return data, meta

        # Case 2: local_path or offline_archive on controller host
        if st in ("local_path", "offline_archive") and art_path:
            p = Path(art_path).expanduser()
            meta["localPath"] = str(p)
            if not p.exists():
                meta["status"] = "error"
                meta["message"] = f"控制面本地路径不存在：{p}"
                return empty_data, meta
            if p.is_dir():
                if component == "xengine":
                    matrix, dockerfiles, src_f = _scan_xengine_dir(p)
                    meta["status"] = "ok"
                    meta["sourceFile"] = src_f
                    meta["message"] = f"已从控制面本地目录实时检测（{p}）"
                    return {"supportMatrix": matrix, "dockerfiles": dockerfiles}, meta
                if component == "evolith":
                    profiles = _scan_evolith_dir(p)
                    meta["status"] = "ok"
                    meta["sourceFile"] = "profiles/*.json"
                    meta["message"] = f"已从控制面本地目录实时检测（{p}）"
                    return {"profiles": profiles}, meta
                if component == "evalith":
                    suites = _scan_evalith_dir(p)
                    meta["status"] = "ok"
                    meta["sourceFile"] = "src/evalith/builtin_suites/*.json"
                    meta["message"] = f"已从控制面本地目录实时检测（{p}）"
                    return {"evalithSuites": suites}, meta
            else:
                try:
                    data = _scan_archive(component, p)
                    meta["status"] = "ok"
                    meta["sourceFile"] = data.pop("sourceFile", "")
                    meta["message"] = f"已从本地离线归档包实时检测（{p.name}）"
                    return data, meta
                except Exception as exc:
                    meta["status"] = "error"
                    meta["message"] = f"解析本地离线归档包失败：{exc}"
                    return empty_data, meta

        # Case 3: source_type == 'git' -> check if repo_url itself is a local path, else controller local cache
        local_candidates: list[Path] = []
        if repo_url and not repo_url.startswith(("http://", "https://", "git@", "ssh://")):
            local_candidates.append(Path(repo_url).expanduser())
        local_candidates.append(_default_controller_cache(component))
        builtin_cand = _find_builtin_artifact(component)
        if builtin_cand is not None:
            local_candidates.append(builtin_cand)

        pref_ref = (row["resolved_sha"] or row["git_ref"] or "").strip()
        for cand in local_candidates:
            if cand.is_dir():
                meta["localPath"] = str(cand)
                if component == "xengine":
                    matrix, dockerfiles, src_f = _scan_xengine_dir(cand, pref_ref)
                    meta["status"] = "ok"
                    meta["sourceFile"] = src_f
                    meta["message"] = f"已从控制面本地源码缓存实时检测（{cand}）"
                    return {"supportMatrix": matrix, "dockerfiles": dockerfiles}, meta
                if component == "evolith":
                    profiles = _scan_evolith_dir(cand, pref_ref)
                    meta["status"] = "ok"
                    meta["sourceFile"] = "profiles/*.json"
                    meta["message"] = f"已从控制面本地源码缓存实时检测（{cand}）"
                    return {"profiles": profiles}, meta
                if component == "evalith":
                    suites = _scan_evalith_dir(cand, pref_ref)
                    meta["status"] = "ok"
                    meta["sourceFile"] = "src/evalith/builtin_suites/*.json"
                    meta["message"] = f"已从控制面本地源码缓存实时检测（{cand}）"
                    return {"evalithSuites": suites}, meta
            elif cand.is_file():
                meta["localPath"] = str(cand)
                try:
                    data = _scan_archive(component, cand)
                    meta["status"] = "ok"
                    meta["sourceFile"] = data.pop("sourceFile", "")
                    meta["message"] = f"已从内置离线包实时检测（{cand.name}）"
                    return data, meta
                except Exception as exc:
                    meta["status"] = "error"
                    meta["message"] = f"解析内置离线包失败：{exc}"
                    return empty_data, meta

        meta["status"] = "not_found"
        meta["message"] = (
            f"未检测到 {component} 的本地源码目录或离线包。"
            f"在线环境可在「组件与环境」点击「同步到本地」；离线环境请上传离线包或放入 {get_builtin_root()} 后点「载入内置版本」。"
        )
        return empty_data, meta

    # No component version registered at all -> still check controller local cache if present
    cache_dir = _default_controller_cache(component)
    if cache_dir.is_dir():
        meta["localPath"] = str(cache_dir)
        if component == "xengine":
            matrix, dockerfiles, src_f = _scan_xengine_dir(cache_dir)
            meta["status"] = "ok"
            meta["sourceFile"] = src_f
            meta["message"] = f"已从控制面本地目录检测（{cache_dir}）"
            return {"supportMatrix": matrix, "dockerfiles": dockerfiles}, meta
        if component == "evolith":
            profiles = _scan_evolith_dir(cache_dir)
            meta["status"] = "ok"
            meta["sourceFile"] = "profiles/*.json"
            meta["message"] = f"已从控制面本地目录检测（{cache_dir}）"
            return {"profiles": profiles}, meta
        if component == "evalith":
            suites = _scan_evalith_dir(cache_dir)
            meta["status"] = "ok"
            meta["sourceFile"] = "src/evalith/builtin_suites/*.json"
            meta["message"] = f"已从控制面本地目录检测（{cache_dir}）"
            return {"evalithSuites": suites}, meta

    meta["status"] = "not_found"
    meta["message"] = f"尚未在「组件与环境」导入或登记本地 {component} 代码。"
    return empty_data, meta


def load_cached_local_catalog(conn=None) -> dict[str, Any]:
    """Read last locally-scanned catalog from SQLite meta table (auto-scans once if missing)."""
    own = conn is None
    if own:
        conn = get_conn()
    try:
        row = conn.execute("SELECT value FROM app_meta WHERE key = ?", (CATALOG_META_KEY,)).fetchone()
        if row and row["value"]:
            try:
                data = json.loads(row["value"])
                if isinstance(data, dict) and "supportMatrix" in data and "meta" in data:
                    return data
            except Exception:
                pass
        return refresh_local_catalog(component="all", conn=conn)
    finally:
        if own:
            conn.close()


def refresh_local_catalog(component: str = "all", conn=None) -> dict[str, Any]:
    """Re-scan local source code for one or all components and persist to SQLite meta table."""
    own = conn is None
    if own:
        conn = get_conn()
    try:
        current: dict[str, Any] = {
            "supportMatrix": [],
            "dockerfiles": [],
            "profiles": [],
            "evalithSuites": [],
            "meta": {},
            "updatedAt": utc_now(),
        }
        row = conn.execute("SELECT value FROM app_meta WHERE key = ?", (CATALOG_META_KEY,)).fetchone()
        if row and row["value"]:
            try:
                parsed = json.loads(row["value"])
                if isinstance(parsed, dict):
                    current.update(parsed)
            except Exception:
                pass

        targets = ["xengine", "evolith", "evalith"] if component == "all" else [component]
        meta_map = dict(current.get("meta") or {})
        for comp in targets:
            if comp not in _COMP_CACHE_DIRNAME:
                continue
            data, m = _scan_one_component(conn, comp)
            current.update(data)
            meta_map[comp] = m

        current["meta"] = meta_map
        current["updatedAt"] = utc_now()
        conn.execute(
            "INSERT OR REPLACE INTO app_meta (key, value, updated_at) VALUES (?, ?, ?)",
            (CATALOG_META_KEY, json.dumps(current, ensure_ascii=False), current["updatedAt"]),
        )
        if own:
            conn.commit()
        return current
    finally:
        if own:
            conn.close()


def scan_and_register_builtin_versions(conn, *, promote_builtin_default: bool = True, ensure_default_offline_env: bool = True) -> dict[str, Any]:
    """Discover built-in offline artifacts under <data>/builtin and idempotently register them.

    Also ensures a default offline Python runtime environment (either bundled wheelhouse or
    docker_image_python from an already-registered base image on an available machine).
    """
    from .offline import inspect_local_component_artifact, inspect_offline_env

    broot = get_builtin_root()
    now = utc_now()
    found: list[dict[str, Any]] = []
    missing: list[str] = []

    for comp in ("xengine", "evolith", "evalith"):
        art = _find_builtin_artifact(comp)
        if art is None:
            missing.append(comp)
            continue
        source_type = "local_path" if art.is_dir() else "offline_archive"
        res = inspect_local_component_artifact(comp, str(art))
        vid = f"ver-builtin-{comp}"
        display = f"{_COMP_CACHE_DIRNAME[comp]} 内置版本"
        existing = conn.execute("SELECT id, is_default FROM component_versions WHERE id = ?", (vid,)).fetchone()
        cur_def = conn.execute(
            "SELECT id, source_type, verify_status FROM component_versions WHERE component = ? AND is_default = 1 LIMIT 1",
            (comp,),
        ).fetchone()
        promote_default = bool(promote_builtin_default) or cur_def is None or (
            cur_def["source_type"] == "git" and not _default_controller_cache(comp).is_dir()
        )
        if promote_default:
            conn.execute("UPDATE component_versions SET is_default = 0 WHERE component = ?", (comp,))

        rsha = res.get("resolved_sha") or (res.get("sha256") or "")[:40]
        if existing:
            conn.execute(
                """
                UPDATE component_versions
                SET source_type = ?, artifact_path = ?, artifact_machine_id = '',
                    sha256 = ?, size_bytes = ?, detected_version = ?, resolved_sha = ?,
                    resolved_at = ?, has_git_history = ?, base_commit = ?,
                    verify_status = ?, verify_detail = ?, verified_at = ?,
                    is_default = CASE WHEN ? = 1 THEN 1 ELSE is_default END,
                    updated_at = ?
                WHERE id = ?
                """,
                (
                    source_type,
                    str(art),
                    res.get("sha256") or "",
                    int(res.get("size_bytes") or 0),
                    res.get("detected_version") or "",
                    rsha,
                    now if res.get("ok") else None,
                    1 if res.get("has_git_history") else 0,
                    res.get("base_commit") or "",
                    "ok" if res.get("ok") else "error",
                    res.get("detail") or "",
                    now,
                    1 if promote_default else 0,
                    now,
                    vid,
                ),
            )
        else:
            conn.execute(
                """
                INSERT INTO component_versions
                (id, component, name, source_type, repo_url, git_ref, artifact_path, artifact_machine_id,
                 sha256, size_bytes, detected_version, resolved_sha, resolved_at,
                 has_git_history, base_commit, is_default, notes, verify_status, verify_detail, verified_at,
                 created_at, updated_at)
                VALUES (?, ?, ?, ?, '', 'builtin', ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    vid,
                    comp,
                    display,
                    source_type,
                    str(art),
                    res.get("sha256") or "",
                    int(res.get("size_bytes") or 0),
                    res.get("detected_version") or "",
                    rsha,
                    now if res.get("ok") else None,
                    1 if res.get("has_git_history") else 0,
                    res.get("base_commit") or "",
                    1 if promote_default else 0,
                    f"随控制面内置环境包自动导入（{broot}），离线环境开箱即用",
                    "ok" if res.get("ok") else "error",
                    res.get("detail") or "",
                    now,
                    now,
                    now,
                ),
            )
        found.append({"component": comp, "id": vid, "path": str(art), "ok": bool(res.get("ok")), "detail": res.get("detail") or ""})

    # Optional: auto-register default offline Python runtime env if none exists yet
    offline_env_registered = None
    if ensure_default_offline_env:
        existing_oenv_cnt = conn.execute("SELECT COUNT(*) FROM offline_envs").fetchone()[0]
        if existing_oenv_cnt == 0:
            # 1) Prefer bundled wheelhouse under <data>/builtin/
            wh_cand = None
            for p in sorted(broot.iterdir()):
                if "wheelhouse" in p.name.lower() and (p.is_dir() or p.name.lower().endswith((".tar.gz", ".tgz", ".zip"))):
                    wh_cand = p
                    break
            if wh_cand is not None:
                ekind = "wheelhouse_dir" if wh_cand.is_dir() else "wheelhouse_archive"
                chk = inspect_offline_env({"env_kind": ekind, "target_component": "evalith", "path": str(wh_cand)}, None)
                oid = "oenv-builtin-wheelhouse"
                conn.execute(
                    """
                    INSERT OR REPLACE INTO offline_envs
                    (id, name, env_kind, target_component, python_version, arch, machine_id, path,
                     sha256, size_bytes, package_count, packages_summary, verify_status, verify_detail, verified_at,
                     is_default, notes, created_at, updated_at)
                    VALUES (?, 'Evalith 内置 Wheelhouse 离线包', ?, 'evalith', '3.12', 'linux_x86_64', '', ?,
                            ?, ?, ?, ?, ?, ?, ?, 1, '随内置环境包自动导入', ?, ?)
                    """,
                    (
                        oid, ekind, str(wh_cand),
                        chk.get("sha256") or "", int(chk.get("size_bytes") or 0),
                        int(chk.get("package_count") or 0), chk.get("packages_summary") or "",
                        "ok" if chk.get("ok") else "error", chk.get("detail") or "", now, now, now,
                    ),
                )
                offline_env_registered = {"id": oid, "kind": ekind, "ok": bool(chk.get("ok")), "detail": chk.get("detail") or ""}
            else:
                # 2) Fallback: auto-bind default base image's built-in Python on an available machine
                m_row = conn.execute(
                    "SELECT * FROM machines WHERE auth_status != 'forbidden' ORDER BY last_probe_ok DESC, created_at ASC LIMIT 1"
                ).fetchone()
                img_rows = conn.execute(
                    "SELECT * FROM base_images ORDER BY is_default DESC, created_at ASC"
                ).fetchall()
                if m_row and img_rows:
                    m_dict = dict(m_row)
                    for img_row in img_rows:
                        img_uri = img_row["image_uri"]
                        chk = inspect_offline_env(
                            {"env_kind": "docker_image_python", "target_component": "evalith", "path": img_uri},
                            m_dict,
                        )
                        if chk.get("ok"):
                            oid = "oenv-builtin-docker-py"
                            conn.execute(
                                """
                                INSERT OR REPLACE INTO offline_envs
                                (id, name, env_kind, target_component, python_version, arch, machine_id, path,
                                 sha256, size_bytes, package_count, packages_summary, verify_status, verify_detail, verified_at,
                                 is_default, notes, created_at, updated_at)
                                VALUES (?, ?, 'docker_image_python', 'evalith', '3.12', 'linux_x86_64', ?, ?,
                                        '', 0, ?, ?, 'ok', ?, ?, 1, '自动绑定基础镜像内置 Python 环境，免宿主机依赖', ?, ?)
                                """,
                                (
                                    oid,
                                    f"{img_row['name']} 内置 Python（默认）",
                                    m_dict["id"],
                                    img_uri,
                                    int(chk.get("package_count") or 0),
                                    chk.get("packages_summary") or "",
                                    chk.get("detail") or "",
                                    now,
                                    now,
                                    now,
                                ),
                            )
                            offline_env_registered = {"id": oid, "kind": "docker_image_python", "ok": True, "detail": chk.get("detail") or ""}
                            break

    catalog = refresh_local_catalog("all", conn=conn)
    conn.commit()
    return {
        "ok": True,
        "builtinRoot": str(broot),
        "found": found,
        "missing": missing,
        "offlineEnv": offline_env_registered,
        "catalogMeta": catalog.get("meta", {}),
    }


def compute_asset_readiness(conn, catalog: dict[str, Any]) -> dict[str, Any]:
    """Compute Stage 0 Asset Preparation readiness across all 5 pillars (air-gapped & online compatible)."""
    machines = [dict(r) for r in conn.execute("SELECT id, name, auth_status, last_probe_ok FROM machines").fetchall()]
    avail_machines = [m for m in machines if m.get("auth_status") != "forbidden"]
    online_machines = [m for m in avail_machines if m.get("last_probe_ok") == 1]

    weights = [dict(r) for r in conn.execute("SELECT id, inspect_status FROM model_weights").fetchall()]
    ok_weights = [w for w in weights if w.get("inspect_status") == "ok"]

    images = [dict(r) for r in conn.execute("SELECT id FROM base_images").fetchall()]
    oenvs = [dict(r) for r in conn.execute("SELECT id, verify_status FROM offline_envs").fetchall()]
    ok_oenvs = [e for e in oenvs if e.get("verify_status") == "ok"]

    ai_models = [dict(r) for r in conn.execute("SELECT id, enabled, last_test_ok FROM ai_models").fetchall()]
    enabled_ai = [m for m in ai_models if m.get("enabled") == 1]
    tested_ai = [m for m in enabled_ai if m.get("last_test_ok") == 1]

    cmeta = catalog.get("meta") or {}
    comp_status = {
        c: (cmeta.get(c) or {}).get("status") == "ok"
        for c in ("xengine", "evalith", "evolith")
    }
    comp_ready_cnt = sum(1 for v in comp_status.values() if v)
    missing_comps = [c for c, ok in comp_status.items() if not ok]

    checks = [
        {
            "key": "machines",
            "title": "算力机器",
            "route": "machines",
            "status": "ready" if online_machines else ("warning" if avail_machines else "missing"),
            "summary": f"{len(online_machines)} 台在线 / 共 {len(avail_machines)} 台可用",
            "detail": "已完成 SSH/本地 GPU 探测，可直接分配空闲卡" if online_machines else "请先登记算力机器并执行一次硬件探测",
            "required": True,
        },
        {
            "key": "weights",
            "title": "模型权重",
            "route": "weights",
            "status": "ready" if ok_weights else ("warning" if weights else "missing"),
            "summary": f"{len(ok_weights)} 份已解析 / 共 {len(weights)} 份",
            "detail": "已读取 config.json 并匹配本地 XEngine 支持矩阵" if ok_weights else "请扫描或登记模型权重并执行关键信息解析",
            "required": True,
        },
        {
            "key": "components",
            "title": "三组件本地代码",
            "route": "components",
            "status": "ready" if comp_ready_cnt == 3 else ("warning" if comp_ready_cnt > 0 else "missing"),
            "summary": f"{comp_ready_cnt}/3 本地就绪（矩阵 {len(catalog.get('supportMatrix', []))} · Profiles {len(catalog.get('profiles', []))} · 套件 {len(catalog.get('evalithSuites', []))}）",
            "detail": "XEngine / Evalith / Evolith 均已本地就绪，兼容离线与在线执行" if comp_ready_cnt == 3 else f"缺少本地代码：{', '.join(missing_comps)}（在线可点「同步到本地」，离线可上传包或「载入内置版本」）",
            "required": True,
        },
        {
            "key": "runtime",
            "title": "基础镜像与离线依赖",
            "route": "components",
            "status": "ready" if (images and ok_oenvs) else ("warning" if images else "missing"),
            "summary": f"镜像 {len(images)} 个 · 离线 Python/Wheelhouse {len(ok_oenvs)} 套",
            "detail": "基础镜像与离线 Python 依赖均已就绪" if (images and ok_oenvs) else (
                "基础镜像已就绪；纯断网节点建议在「离线运行依赖」补充 Wheelhouse 或预装 Python" if images else "请扫描节点本地 Docker 镜像或从离线 tar 加载基础镜像"
            ),
            "required": True,
        },
        {
            "key": "ai",
            "title": "AI 模型与角色路由",
            "route": "ai-models",
            "status": "ready" if tested_ai else ("warning" if enabled_ai else "optional"),
            "summary": f"已测通 {len(tested_ai)} / 启用 {len(enabled_ai)} 个",
            "detail": "支持 Agent 自动修复、Day-0 Runner 与 Evolith 自优化" if tested_ai else "仅跑基线/人工验收时可选；启用 Agent 自优化前请配置并测通本地或在线 AI 模型",
            "required": False,
        },
    ]

    required_checks = [c for c in checks if c["required"]]
    ready_required = sum(1 for c in required_checks if c["status"] == "ready")
    return {
        "readyRequired": ready_required,
        "totalRequired": len(required_checks),
        "allRequiredReady": ready_required == len(required_checks),
        "checks": checks,
    }
