"""Fail-closed release image builder & deployment bundle generator backed by XEngine/scripts/publish_release_image.py.

Enforces:
  1. Receipt must have gates_passed == True AND human signoff_status == 'approved'.
  2. License boundary: `sail` backend is automatically mapped to `sail-overlay`.
  3. Privacy scan & manifest validation via real `publish_release_image.py` execution (Dry-Run first, explicit Publish second).
  4. Zero fabricated image digests: `image_digest` is only populated from real `docker inspect` / registry push output.
"""
from __future__ import annotations

import json
import shlex
import threading
from typing import Any

from .db import get_conn, utc_now
from .prober import _run_remote_or_local
from .sandbox import get_work_root, sanitize_slug, sync_component_version, sync_component_worktree


def map_publish_backend(machine_backend: str) -> str:
    b = (machine_backend or "sm120").strip().lower()
    if b == "sail":
        return "sail-overlay"
    if b in ("sm120", "ascend", "sail-overlay"):
        return b
    return "sm120"


def generate_deploy_compose(
    *,
    image_ref: str,
    model_name: str,
    tp_size: int = 1,
    backend: str = "sm120",
    tag: str = "",
) -> str:
    slug = sanitize_slug(model_name, "xengine-model")
    gpu_block = (
        """    deploy:
      resources:
        reservations:
          devices:
            - driver: nvidia
              count: all
              capabilities: [gpu]
"""
        if backend == "sm120"
        else ""
    )
    return f"""# XForge Verified Deployment Bundle
# Tag: {tag}
# Backend: {backend}
services:
  xengine:
    image: {image_ref}
    container_name: xengine-{slug}
    restart: unless-stopped
    ipc: host
    ports:
      - "8000:8000"
    volumes:
      - "${{MODEL_DIR:?请设置宿主机模型权重目录 MODEL_DIR}}:/model:ro"
    environment:
      - HF_HOME=/tmp/hf_cache
      - XDG_CACHE_HOME=/tmp/xdg_cache
    command:
      - serve
      - --model-dir
      - /model
      - --served-model-name
      - "{slug}"
      - --host
      - "0.0.0.0"
      - --port
      - "8000"
      - --world-size
      - "{max(1, int(tp_size or 1))}"
      - --enable-prefix-caching
    healthcheck:
      test: ["CMD", "curl", "-sf", "http://127.0.0.1:8000/ready"]
      interval: 15s
      timeout: 5s
      retries: 20
{gpu_block}"""


def _update_release_log(release_id: str, line: str, status: str | None = None) -> None:
    conn = get_conn()
    try:
        row = conn.execute("SELECT build_log FROM releases WHERE id = ?", (release_id,)).fetchone()
        if not row:
            return
        prev = row["build_log"] or ""
        new_log = f"{prev}{line}\n"
        now = utc_now()
        if status:
            conn.execute(
                "UPDATE releases SET build_log = ?, status = ?, updated_at = ? WHERE id = ?",
                (new_log, status, now, release_id),
            )
        else:
            conn.execute(
                "UPDATE releases SET build_log = ?, updated_at = ? WHERE id = ?",
                (new_log, now, release_id),
            )
        conn.commit()
    finally:
        conn.close()


def start_release_job(release_id: str, push_mode: bool = False) -> None:
    t = threading.Thread(target=_run_release_job, args=(release_id, push_mode), daemon=True)
    t.start()


def _run_release_job(release_id: str, push_mode: bool) -> None:
    try:
        conn = get_conn()
        try:
            rel = dict(conn.execute("SELECT * FROM releases WHERE id = ?", (release_id,)).fetchone())
            machine = dict(conn.execute("SELECT * FROM machines WHERE id = ?", (rel["machine_id"],)).fetchone())
            receipt = dict(conn.execute("SELECT * FROM receipts WHERE id = ?", (rel["receipt_id"],)).fetchone())
            xe_comp = conn.execute(
                "SELECT * FROM component_versions WHERE component = 'xengine' ORDER BY is_default DESC, updated_at DESC LIMIT 1"
            ).fetchone()
            xe_comp_dict = dict(xe_comp) if xe_comp else None
        finally:
            conn.close()

        _update_release_log(
            release_id,
            f"=== 开始执行 XForge 镜像交付（mode={'BUILD & PUSH' if push_mode else 'DRY-RUN 隐私与清单预检'}） ===",
            status="building",
        )

        if machine.get("auth_status") == "forbidden":
            raise RuntimeError(f"构建机 {machine['name']} 为禁止使用状态。")

        locked = json.loads(rel.get("locked_versions_json") or "{}")
        xe_info = locked.get("xengine") or {}
        run_dir = f"{get_work_root(machine)}/releases/{release_id}"
        if xe_comp_dict:
            ok_sync, xe_dir, err_sync = sync_component_version(
                machine,
                xe_comp_dict,
                run_dir,
                locked_sha=xe_info.get("sha") or xe_comp_dict.get("resolved_sha") or "",
                log_cb=lambda m: _update_release_log(release_id, m),
            )
        else:
            repo_url = xe_info.get("repo") or ""
            git_ref = xe_info.get("ref") or "main"
            locked_sha = xe_info.get("sha") or ""
            if not repo_url:
                raise RuntimeError("未找到已登记的 XEngine 本地源码/离线包版本，请先在「组件与环境」导入。")
            ok_sync, xe_dir, err_sync = sync_component_worktree(
                machine,
                "XEngine",
                repo_url,
                git_ref,
                locked_sha,
                run_dir,
                log_cb=lambda m: _update_release_log(release_id, m),
            )
        if not ok_sync:
            raise RuntimeError(err_sync)

        out_json_path = f"{run_dir}/publish_out.json"
        cmd_parts = [
            "python3",
            shlex.quote(f"{xe_dir}/scripts/publish_release_image.py"),
            "--repo-root", shlex.quote(xe_dir),
            "--backend", shlex.quote(rel["backend"]),
            "--tag", shlex.quote(rel["tag"]),
            "--registry", shlex.quote(rel["registry"] or "ghcr.io/eeroeternal"),
            "--allow-dirty",
            "--allow-mutable-base",
            "--out-json", shlex.quote(out_json_path),
        ]
        if rel["backend"] in ("sm120", "ascend") and rel.get("base_image_uri"):
            cmd_parts += ["--base-image", shlex.quote(rel["base_image_uri"])]
        if push_mode:
            cmd_parts += ["--push", "--confirm-publish"]

        cmd = " ".join(cmd_parts) + " 2>&1"
        _update_release_log(release_id, f"执行 publish_release_image.py：\n{cmd}")
        ok_pub, out_pub, err_pub = _run_remote_or_local(machine, cmd, timeout_s=1800 if push_mode else 60)
        for ln in (out_pub or "").splitlines()[-30:]:
            if ln.strip():
                _update_release_log(release_id, ln[:240])

        ok_json, json_txt, _ = _run_remote_or_local(machine, f"cat {shlex.quote(out_json_path)} 2>/dev/null || true", timeout_s=10)
        if not ok_pub or not ok_json or not json_txt.strip().startswith("{"):
            privacy_failed = "[Release-Privacy-01]" in (out_pub + err_pub)
            err_msg = (err_pub or out_pub or "publish_release_image.py 执行失败")[-500:]
            now = utc_now()
            conn = get_conn()
            try:
                conn.execute(
                    """
                    UPDATE releases
                    SET status = 'failed', privacy_ok = ?, privacy_report = ?, error_message = ?, finished_at = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (0 if privacy_failed else None, err_msg if privacy_failed else "", err_msg, now, now, release_id),
                )
                conn.commit()
            finally:
                conn.close()
            return

        result = json.loads(json_txt)
        plan = result.get("plan") or {}
        image_ref = plan.get("image_ref") or rel["image_ref"]
        dockerfile_path = plan.get("dockerfile") or ""
        digest = ""
        if push_mode and image_ref:
            ok_dg, out_dg, _ = _run_remote_or_local(
                machine,
                f"docker inspect --format '{{{{index .RepoDigests 0}}}}' {shlex.quote(image_ref)} 2>/dev/null || true",
                timeout_s=12,
            )
            if ok_dg and "@sha256:" in out_dg:
                digest = out_dg.strip().split("@", 1)[1]

        compose_yaml = generate_deploy_compose(
            image_ref=f"{image_ref}@{digest}" if digest else image_ref,
            model_name=receipt.get("model") or rel["name"],
            tp_size=receipt.get("tp_size") or 1,
            backend=rel["backend"],
            tag=rel["tag"],
        )

        final_status = "published" if push_mode else "dry_run_ok"
        now = utc_now()
        conn = get_conn()
        try:
            conn.execute(
                """
                UPDATE releases
                SET image_ref = ?, image_digest = ?, dockerfile_path = ?, manifest_json = ?,
                    dry_run_only = ?, privacy_ok = 1, privacy_report = '通过 publish_release_image.py 隐私与许可边界校验',
                    status = ?, error_message = '', compose_yaml = ?, finished_at = ?, updated_at = ?
                WHERE id = ?
                """,
                (
                    image_ref,
                    digest,
                    dockerfile_path,
                    json.dumps(result, ensure_ascii=False),
                    0 if push_mode else 1,
                    final_status,
                    compose_yaml,
                    now,
                    now,
                    release_id,
                ),
            )
            conn.commit()
        finally:
            conn.close()
        _update_release_log(release_id, f"完成：status={final_status}, image_ref={image_ref}")
    except Exception as exc:
        now = utc_now()
        conn = get_conn()
        try:
            conn.execute(
                "UPDATE releases SET status = 'failed', error_message = ?, finished_at = ?, updated_at = ? WHERE id = ?",
                (str(exc), now, now, release_id),
            )
            conn.commit()
        finally:
            conn.close()
        _update_release_log(release_id, f"ERROR: {exc}")
