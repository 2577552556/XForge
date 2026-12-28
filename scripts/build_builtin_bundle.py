#!/usr/bin/env python3
"""Build a clean, air-gapped XForge built-in environment bundle (XEngine + Evolith + Evalith).

Produces clean .tar.gz archives (excluding macOS ._* metadata, .venv, __pycache__, target/,
node_modules/, build/) while preserving .git history so offline Git evolution works out of the box.

Usage:
  python3 scripts/build_builtin_bundle.py --workspace /Users/yangjiawei/xforge --out /tmp/xforge-builtin
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import subprocess
import tarfile
from datetime import datetime, timezone
from pathlib import Path

EXCLUDE_DIRS = {
    ".venv",
    "venv",
    "__pycache__",
    "node_modules",
    "target",
    ".mypy_cache",
    ".pytest_cache",
    ".ruff_cache",
    "dist",
    "build",
    ".eggs",
    ".DS_Store",
}

EXCLUDE_SUFFIXES = (".pyc", ".pyo", ".so.tmp", ".swp")

COMPONENTS = [
    ("xengine", "XEngine", "XEngine-builtin.tar.gz"),
    ("evolith", "evolith", "evolith-builtin.tar.gz"),
    ("evalith", "evalith", "evalith-builtin.tar.gz"),
]


def git_head_sha(repo_dir: Path) -> str:
    try:
        proc = subprocess.run(
            ["git", "-C", str(repo_dir), "rev-parse", "HEAD"],
            capture_output=True,
            text=True,
            timeout=10,
        )
        if proc.returncode == 0:
            return proc.stdout.strip()
    except Exception:
        pass
    return ""


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def pack_repo(src_dir: Path, out_tar: Path, top_name: str, include_git: bool = True) -> dict:
    if not src_dir.is_dir():
        raise FileNotFoundError(f"Source directory not found: {src_dir}")

    file_count = 0
    with tarfile.open(out_tar, "w:gz", compresslevel=6) as tf:
        for root_str, dirs, files in os.walk(src_dir):
            root_path = Path(root_str)
            rel_root = root_path.relative_to(src_dir)

            # Prune excluded directories
            pruned = []
            for d in sorted(dirs):
                if d in EXCLUDE_DIRS or d.startswith("._"):
                    continue
                if not include_git and d == ".git":
                    continue
                pruned.append(d)
            dirs[:] = pruned

            for fn in sorted(files):
                if fn == ".DS_Store" or fn.startswith("._") or fn.endswith(EXCLUDE_SUFFIXES):
                    continue
                fp = root_path / fn
                if fp.is_symlink():
                    continue
                arcname = f"{top_name}/{fn}" if str(rel_root) == "." else f"{top_name}/{rel_root.as_posix()}/{fn}"
                try:
                    tf.add(fp, arcname=arcname, recursive=False)
                    file_count += 1
                except OSError:
                    continue

    return {
        "file": out_tar.name,
        "size_bytes": out_tar.stat().st_size,
        "sha256": sha256_file(out_tar),
        "git_sha": git_head_sha(src_dir),
        "file_count": file_count,
    }


def main() -> None:
    repo_dir = Path(__file__).resolve().parents[1]
    default_ws = str(repo_dir.parent)
    default_out = str(repo_dir / "data" / "builtin")
    parser = argparse.ArgumentParser(description="Build XForge air-gapped built-in bundle")
    parser.add_argument("--workspace", default=default_ws, help="Workspace root containing XEngine/evolith/evalith")
    parser.add_argument("--out", default=default_out, help="Output directory")
    parser.add_argument("--no-git", action="store_true", help="Exclude .git directories for smaller archives")
    args = parser.parse_args()

    ws = Path(args.workspace).expanduser().resolve()
    out_dir = Path(args.out).expanduser().resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    manifest = {
        "built_at_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "include_git": not args.no_git,
        "components": {},
    }

    for comp_key, dirname, tar_name in COMPONENTS:
        src = ws / dirname
        out_tar = out_dir / tar_name
        print(f"Packing {comp_key} from {src} -> {out_tar} ...")
        info = pack_repo(src, out_tar, dirname, include_git=not args.no_git)
        manifest["components"][comp_key] = info
        print(f"  OK: {info['size_bytes'] / (1024 * 1024):.2f} MB, {info['file_count']} files, git={info['git_sha'][:12]}")

    manifest_path = out_dir / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Manifest written to {manifest_path}")


if __name__ == "__main__":
    main()
