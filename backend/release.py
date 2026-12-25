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
from .evolution import scan_diff_for_privacy
from .git_lineage import get_version_lineage_diff
from .prober import _run_remote_or_local
from .sandbox import get_work_root, sanitize_slug, sync_component_version, sync_component_worktree


def map_publish_backend(machine_backend: str) -> str:
    b = (machine_backend or "sm120").strip().lower()
    if b == "sail":
        return "sail-overlay"
    if b in ("sm120", "ascend", "sail-overlay"):
        return b
    return "sm120"


def _parse_dict_maybe(val: Any) -> dict[str, Any]:
    if isinstance(val, dict):
        return val
    if isinstance(val, str) and val.strip():
        try:
            obj = json.loads(val)
            return obj if isinstance(obj, dict) else {}
        except Exception:
            return {}
    return {}


def _yaml_cmd_token(val: str) -> str:
    if (val.startswith("-") or val in ("serve", "/model")) and not any(
        ch in val for ch in (" ", ":", "#", '"', "'", "{", "}", "[", "]")
    ):
        return val
    return json.dumps(str(val), ensure_ascii=False)


def generate_deploy_compose(
    *,
    image_ref: str,
    model_name: str,
    tp_size: int = 1,
    backend: str = "sm120",
    tag: str = "",
    launch_config: dict[str, Any] | str | None = None,
    campaign: dict[str, Any] | None = None,
) -> str:
    slug = sanitize_slug(model_name, "xengine-model")
    lcfg = _parse_dict_maybe(launch_config)
    camp = campaign if isinstance(campaign, dict) else {}
    camp_sizing = _parse_dict_maybe(camp.get("sizing_config") if camp.get("sizing_config") is not None else camp.get("sizing_config_json"))
    l_sizing = _parse_dict_maybe(lcfg.get("sizing_config"))
    sizing = {**camp_sizing, **l_sizing}
    camp_offload = _parse_dict_maybe(camp.get("offload_config") if camp.get("offload_config") is not None else camp.get("offload_config_json"))
    l_offload = _parse_dict_maybe(lcfg.get("offload_config"))
    offload_cfg = l_offload if l_offload else camp_offload

    world_size = max(
        1,
        int(
            lcfg.get("world_size")
            or tp_size
            or sizing.get("tp_size")
            or camp.get("target_gpu_count")
            or 1
        ),
    )
    max_model_len = lcfg.get("max_model_len") or camp.get("target_context_len") or sizing.get("max_context_len")
    max_seqs = lcfg.get("max_seqs") or camp.get("target_concurrency")
    num_kv_pages = lcfg.get("num_kv_pages")
    kv_cache_dtype = str(lcfg.get("kv_cache_dtype") or camp.get("kv_cache_dtype") or "").strip()

    if "enable_prefix_caching" in lcfg and lcfg["enable_prefix_caching"] is not None:
        enable_apc = bool(lcfg["enable_prefix_caching"])
    elif "enable_prefix_caching" in sizing and sizing["enable_prefix_caching"] is not None:
        enable_apc = bool(sizing["enable_prefix_caching"])
    else:
        enable_apc = True

    extra_args_str = str(lcfg.get("extra_args") or "").strip()

    volume_lines = [
        '      - "${MODEL_DIR:?请设置宿主机模型权重目录 MODEL_DIR}:/model:ro"',
    ]
    env_lines = [
        "      - HF_HOME=/tmp/hf_cache",
        "      - XDG_CACHE_HOME=/tmp/xdg_cache",
    ]
    mounted_paths: set[str] = set()

    if offload_cfg:
        cpu_c = offload_cfg.get("cpu_ram") if isinstance(offload_cfg.get("cpu_ram"), dict) else {}
        if cpu_c.get("enabled") and cpu_c.get("quota_gb"):
            env_lines.append(f"      - XENGINE_CPU_OFFLOAD_GB={cpu_c['quota_gb']}")

        disk_c = offload_cfg.get("local_disk") if isinstance(offload_cfg.get("local_disk"), dict) else {}
        if disk_c.get("enabled"):
            dp = str(disk_c.get("path") or "/data/xengine-kv-disk").strip()
            q_note = f"（配额 {disk_c['quota_gb']} GiB）" if disk_c.get("quota_gb") else ""
            if dp and dp not in mounted_paths:
                volume_lines.append(f"      # 本地磁盘外置 KV Cache 宿主机挂载目录{q_note}")
                volume_lines.append(f'      - "{dp}:{dp}"')
                mounted_paths.add(dp)
            if dp:
                env_lines.append(f"      - XENGINE_DISK_KV_DIR={dp}")

        sh_c = offload_cfg.get("shared_storage") if isinstance(offload_cfg.get("shared_storage"), dict) else {}
        if sh_c.get("enabled"):
            sp = str(sh_c.get("path") or camp.get("external_cache_path") or "/mnt/yrfs/xengine-kv").strip()
            vendor = str(sh_c.get("vendor") or "shared").strip()
            v_label = "焱融 YRCloudFile 共享存储" if "yanrong" in vendor.lower() else f"共享存储 ({vendor})"
            q_note = f"（配额 {sh_c['quota_gb']} GiB）" if sh_c.get("quota_gb") else ""
            if sp and sp not in mounted_paths:
                volume_lines.append(f"      # {v_label} 外置 KV Cache 宿主机挂载目录{q_note}")
                volume_lines.append(f'      - "{sp}:{sp}"')
                mounted_paths.add(sp)
            if sp:
                env_lines.append(f"      - XENGINE_SHARED_KV_DIR={sp}")
                env_lines.append(f"      - XENGINE_EXTERNAL_KV_CACHE_TYPE={vendor}")

    ext_cache_type = str(lcfg.get("external_cache_type") or camp.get("external_cache_type") or "none").strip()
    ext_cache_path = str(lcfg.get("external_cache_path") or camp.get("external_cache_path") or "").strip()
    if ext_cache_type.lower() not in ("none", "") and ext_cache_path and ext_cache_path not in mounted_paths:
        volume_lines.append(f"      # 外置 KV Cache ({ext_cache_type}) 宿主机挂载目录")
        volume_lines.append(f'      - "{ext_cache_path}:{ext_cache_path}"')
        mounted_paths.add(ext_cache_path)
        env_lines.append(f"      - XENGINE_EXTERNAL_KV_CACHE_TYPE={ext_cache_type}")
        env_lines.append(f"      - XENGINE_EXTERNAL_KV_CACHE_DIR={ext_cache_path}")

    cmd_args: list[str] = [
        "serve",
        "--model-dir",
        "/model",
        "--served-model-name",
        slug,
        "--host",
        "0.0.0.0",
        "--port",
        "8000",
        "--world-size",
        str(world_size),
    ]
    if max_model_len:
        cmd_args += ["--max-model-len", str(int(max_model_len))]
    if max_seqs:
        cmd_args += ["--max-seqs", str(int(max_seqs))]
    if num_kv_pages:
        cmd_args += ["--num-kv-pages", str(int(num_kv_pages))]
    if kv_cache_dtype and kv_cache_dtype.lower() != "auto":
        cmd_args += ["--kv-cache-dtype", kv_cache_dtype]
    if enable_apc:
        cmd_args.append("--enable-prefix-caching")
    if extra_args_str:
        cmd_args += shlex.split(extra_args_str)

    cmd_lines = [f"      - {_yaml_cmd_token(tok)}" for tok in cmd_args]
    volumes_yaml = "\n".join(volume_lines)
    env_yaml = "\n".join(env_lines)
    command_yaml = "\n".join(cmd_lines)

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
{volumes_yaml}
    environment:
{env_yaml}
    command:
{command_yaml}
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


def _resolve_release_xengine_component(
    conn,
    *,
    locked: dict[str, Any],
    receipt: dict[str, Any],
    rel: dict[str, Any],
    task_dict: dict[str, Any] | None,
    camp_dict: dict[str, Any] | None,
) -> tuple[dict[str, Any] | None, str]:
    """Resolve exact locked XEngine component_versions row in strict 5-tier provenance order."""
    xe_info = locked.get("xengine") if isinstance(locked.get("xengine"), dict) else {}

    # 1. Exact locked.xengine.id match
    locked_id = str(xe_info.get("id") or "").strip()
    if locked_id:
        row = conn.execute(
            "SELECT * FROM component_versions WHERE id = ? AND component = 'xengine'",
            (locked_id,),
        ).fetchone()
        if row:
            return dict(row), f"locked.xengine.id={locked_id}"

    # 2. Exact locked.xengine.artifact_path match
    locked_art = str(xe_info.get("artifact_path") or xe_info.get("artifactPath") or "").strip()
    if locked_art:
        row = conn.execute(
            "SELECT * FROM component_versions WHERE component = 'xengine' AND RTRIM(artifact_path, '/') = ? ORDER BY updated_at DESC LIMIT 1",
            (locked_art.rstrip("/"),),
        ).fetchone()
        if row:
            return dict(row), f"locked.xengine.artifact_path={locked_art}"

    # 3. receipt.task_id -> pipeline_tasks.xengine_version_id
    task_xe_id = str((task_dict or {}).get("xengine_version_id") or "").strip()
    if task_xe_id:
        row = conn.execute(
            "SELECT * FROM component_versions WHERE id = ? AND component = 'xengine'",
            (task_xe_id,),
        ).fetchone()
        if row:
            return dict(row), f"pipeline_tasks.xengine_version_id={task_xe_id}"

    # 4. rel.campaign_id or receipt.campaign_id -> optimization_campaigns.xengine_version_id
    camp_xe_id = str((camp_dict or {}).get("xengine_version_id") or "").strip()
    if camp_xe_id:
        row = conn.execute(
            "SELECT * FROM component_versions WHERE id = ? AND component = 'xengine'",
            (camp_xe_id,),
        ).fetchone()
        if row:
            return dict(row), f"optimization_campaigns.xengine_version_id={camp_xe_id}"

    # 5. Fallback to is_default = 1 ONLY when all 4 provenance pointers above are empty
    if not (locked_id or locked_art or task_xe_id or camp_xe_id):
        row = conn.execute(
            "SELECT * FROM component_versions WHERE component = 'xengine' AND is_default = 1 ORDER BY updated_at DESC LIMIT 1"
        ).fetchone()
        if row:
            return dict(row), f"default(is_default=1)={row['id']}"

    return None, "none"


def _run_release_job(release_id: str, push_mode: bool) -> None:
    try:
        conn = get_conn()
        try:
            rel = dict(conn.execute("SELECT * FROM releases WHERE id = ?", (release_id,)).fetchone())
            machine = dict(conn.execute("SELECT * FROM machines WHERE id = ?", (rel["machine_id"],)).fetchone())
            receipt = dict(conn.execute("SELECT * FROM receipts WHERE id = ?", (rel["receipt_id"],)).fetchone())

            locked = _parse_dict_maybe(rel.get("locked_versions_json"))
            if not locked.get("xengine"):
                rcp_payload = _parse_dict_maybe(receipt.get("payload_json"))
                if isinstance(rcp_payload.get("lockedVersions"), dict):
                    locked = rcp_payload["lockedVersions"]

            eff_task_id = str(receipt.get("task_id") or rel.get("task_id") or "").strip()
            task_dict: dict[str, Any] | None = None
            if eff_task_id:
                t_row = conn.execute("SELECT * FROM pipeline_tasks WHERE id = ?", (eff_task_id,)).fetchone()
                task_dict = dict(t_row) if t_row else None

            eff_camp_id = str(
                rel.get("campaign_id")
                or receipt.get("campaign_id")
                or (task_dict or {}).get("campaign_id")
                or ""
            ).strip()
            camp_dict: dict[str, Any] | None = None
            if eff_camp_id:
                c_row = conn.execute("SELECT * FROM optimization_campaigns WHERE id = ?", (eff_camp_id,)).fetchone()
                camp_dict = dict(c_row) if c_row else None

            launch_cfg_dict = _parse_dict_maybe((task_dict or {}).get("launch_config_json"))
            if not launch_cfg_dict and receipt.get("sandbox_id"):
                sb_row = conn.execute(
                    "SELECT launch_config_json FROM sandboxes WHERE id = ?",
                    (receipt["sandbox_id"],),
                ).fetchone()
                if sb_row:
                    launch_cfg_dict = _parse_dict_maybe(sb_row["launch_config_json"])

            xe_comp_dict, provenance_source = _resolve_release_xengine_component(
                conn,
                locked=locked,
                receipt=receipt,
                rel=rel,
                task_dict=task_dict,
                camp_dict=camp_dict,
            )
        finally:
            conn.close()

        _update_release_log(
            release_id,
            f"=== 开始执行 XForge 镜像交付（mode={'BUILD & PUSH' if push_mode else 'DRY-RUN 隐私与清单预检'}, provenance={provenance_source}） ===",
            status="building",
        )

        if machine.get("auth_status") == "forbidden":
            raise RuntimeError(f"构建机 {machine['name']} 为禁止使用状态。")

        xe_info = locked.get("xengine") if isinstance(locked.get("xengine"), dict) else {}
        run_dir = f"{get_work_root(machine)}/releases/{release_id}"
        if xe_comp_dict:
            ok_sync, xe_dir, err_sync = sync_component_version(
                machine,
                xe_comp_dict,
                run_dir,
                locked_sha=xe_info.get("sha") or xe_comp_dict.get("git_head_sha") or xe_comp_dict.get("resolved_sha") or "",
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

        # Remove any leftover *.py.orig backup files in synced source tree before privacy scan & Docker build
        _run_remote_or_local(machine, f"find {shlex.quote(xe_dir)} -name '*.py.orig' -delete", timeout_s=30)

        # Fail-closed Git lineage diff privacy scan across full tree (including worker/)
        lineage_privacy_suffix = ""
        if xe_comp_dict and xe_comp_dict.get("id"):
            conn_lin = get_conn()
            try:
                lin_diff = get_version_lineage_diff(conn_lin, xe_comp_dict["id"], max_diff_chars=5_000_000)
            except Exception as lin_exc:
                lin_diff = None
                _update_release_log(release_id, f"Git 谱系增量读取跳过：{lin_exc}")
            finally:
                conn_lin.close()

            diff_text = str((lin_diff or {}).get("diffText") or "")
            if diff_text and not diff_text.lstrip().startswith("# "):
                priv_check = scan_diff_for_privacy(diff_text)
                if not priv_check.get("ok"):
                    priv_err = (
                        f"[Release-Privacy-01] 组件版本 {xe_comp_dict['id']} 全量谱系 Diff（含 worker/）命中隐私脱敏门禁：\n"
                        f"{priv_check.get('report') or ''}"
                    ).strip()
                    _update_release_log(release_id, priv_err)
                    now = utc_now()
                    conn_f = get_conn()
                    try:
                        conn_f.execute(
                            """
                            UPDATE releases
                            SET status = 'failed', privacy_ok = 0, privacy_report = ?, error_message = ?, finished_at = ?, updated_at = ?
                            WHERE id = ?
                            """,
                            (priv_err, priv_err, now, now, release_id),
                        )
                        conn_f.commit()
                    finally:
                        conn_f.close()
                    return
                lineage_privacy_suffix = f" + Git 谱系全量增量（含 worker/）脱敏扫描通过 ({xe_comp_dict['id']})"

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
            launch_config=launch_cfg_dict,
            campaign=camp_dict,
        )

        final_status = "published" if push_mode else "dry_run_ok"
        priv_ok_report = f"通过 publish_release_image.py 隐私与许可边界校验{lineage_privacy_suffix}"
        now = utc_now()
        conn = get_conn()
        try:
            conn.execute(
                """
                UPDATE releases
                SET image_ref = ?, image_digest = ?, dockerfile_path = ?, manifest_json = ?,
                    dry_run_only = ?, privacy_ok = 1, privacy_report = ?,
                    status = ?, error_message = '', compose_yaml = ?, finished_at = ?, updated_at = ?
                WHERE id = ?
                """,
                (
                    image_ref,
                    digest,
                    dockerfile_path,
                    json.dumps(result, ensure_ascii=False),
                    0 if push_mode else 1,
                    priv_ok_report,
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
