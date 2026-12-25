"""SQLite persistence layer for XForge (zero mock data; idempotent realData.json seeding)."""
from __future__ import annotations

import json
import os
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DB_PATH = REPO_ROOT / "data" / "xforge.db"
REAL_DATA_PATH = REPO_ROOT / "src" / "data" / "realData.json"


def utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def get_db_path() -> Path:
    env_path = os.environ.get("XFORGE_DB_PATH")
    p = Path(env_path) if env_path else DEFAULT_DB_PATH
    p.parent.mkdir(parents=True, exist_ok=True)
    return p


def get_conn() -> sqlite3.Connection:
    conn = sqlite3.connect(str(get_db_path()), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    return conn


def mask_secret(val: str | None) -> str:
    if not val:
        return ""
    if len(val) <= 8:
        return "****"
    return f"{val[:4]}****{val[-4:]}"


def load_static_real_data() -> dict[str, Any]:
    if not REAL_DATA_PATH.exists():
        return {
            "generatedAtUtc": "",
            "devices": [],
            "supportMatrix": [],
            "profiles": [],
            "dockerfiles": [],
            "issues": [],
            "receipts": [],
        }
    return json.loads(REAL_DATA_PATH.read_text(encoding="utf-8"))


def init_db() -> None:
    conn = get_conn()
    try:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS machines (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL UNIQUE,
                connection_mode TEXT NOT NULL DEFAULT 'ssh',
                ssh_host TEXT NOT NULL DEFAULT '',
                ssh_port INTEGER NOT NULL DEFAULT 22,
                ssh_user TEXT NOT NULL DEFAULT 'root',
                ssh_auth_type TEXT NOT NULL DEFAULT 'key_path',
                ssh_key_path TEXT NOT NULL DEFAULT '',
                ssh_password TEXT NOT NULL DEFAULT '',
                backend TEXT NOT NULL DEFAULT 'sm120',
                hardware_summary TEXT NOT NULL DEFAULT '',
                auth_status TEXT NOT NULL DEFAULT 'available',
                notes TEXT NOT NULL DEFAULT '',
                source_file TEXT NOT NULL DEFAULT '',
                last_probe_at TEXT,
                last_probe_ok INTEGER,
                last_probe_json TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS model_weights (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                machine_id TEXT NOT NULL,
                path TEXT NOT NULL,
                source TEXT NOT NULL DEFAULT 'local',
                notes TEXT NOT NULL DEFAULT '',
                inspected_at TEXT,
                inspect_status TEXT NOT NULL DEFAULT 'pending',
                inspect_error TEXT NOT NULL DEFAULT '',
                metadata_json TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                UNIQUE(machine_id, path),
                FOREIGN KEY (machine_id) REFERENCES machines(id) ON DELETE RESTRICT
            );

            CREATE TABLE IF NOT EXISTS ai_providers (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL UNIQUE,
                provider_type TEXT NOT NULL DEFAULT 'openai_compatible',
                base_url TEXT NOT NULL,
                api_key TEXT NOT NULL DEFAULT '',
                proxy_url TEXT NOT NULL DEFAULT '',
                timeout_s INTEGER NOT NULL DEFAULT 30,
                enabled INTEGER NOT NULL DEFAULT 1,
                notes TEXT NOT NULL DEFAULT '',
                last_test_at TEXT,
                last_test_ok INTEGER,
                last_test_msg TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS ai_models (
                id TEXT PRIMARY KEY,
                provider_id TEXT NOT NULL,
                model_id TEXT NOT NULL,
                display_name TEXT NOT NULL,
                context_length INTEGER,
                capabilities_json TEXT NOT NULL DEFAULT '[]',
                enabled INTEGER NOT NULL DEFAULT 1,
                notes TEXT NOT NULL DEFAULT '',
                last_test_at TEXT,
                last_test_ok INTEGER,
                last_test_latency_ms INTEGER,
                last_test_msg TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                UNIQUE(provider_id, model_id),
                FOREIGN KEY (provider_id) REFERENCES ai_providers(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS agent_role_bindings (
                role_key TEXT PRIMARY KEY,
                role_name TEXT NOT NULL,
                description TEXT NOT NULL,
                primary_model_id TEXT,
                fallback_model_id TEXT,
                updated_at TEXT NOT NULL,
                FOREIGN KEY (primary_model_id) REFERENCES ai_models(id) ON DELETE SET NULL,
                FOREIGN KEY (fallback_model_id) REFERENCES ai_models(id) ON DELETE SET NULL
            );

            CREATE TABLE IF NOT EXISTS receipts (
                id TEXT PRIMARY KEY,
                schema_version TEXT NOT NULL,
                suite_id TEXT,
                receipt_kind TEXT NOT NULL DEFAULT 'standard',
                created_at_utc TEXT NOT NULL DEFAULT '',
                engine TEXT NOT NULL DEFAULT '',
                version TEXT NOT NULL DEFAULT '',
                model TEXT NOT NULL DEFAULT '',
                hardware TEXT NOT NULL DEFAULT '',
                tp_size INTEGER,
                gates_passed INTEGER,
                gate_case_count INTEGER NOT NULL DEFAULT 0,
                gate_passed_count INTEGER NOT NULL DEFAULT 0,
                source_file TEXT NOT NULL DEFAULT '',
                is_agent_baseline INTEGER NOT NULL DEFAULT 0,
                signoff_status TEXT NOT NULL DEFAULT 'pending',
                signoff_reviewer TEXT NOT NULL DEFAULT '',
                signoff_note TEXT NOT NULL DEFAULT '',
                signoff_at TEXT,
                payload_json TEXT NOT NULL,
                imported_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS issues (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                date TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'open',
                stage TEXT NOT NULL DEFAULT '',
                server TEXT NOT NULL DEFAULT '',
                receipt_id TEXT NOT NULL DEFAULT '',
                tags_json TEXT NOT NULL DEFAULT '[]',
                summary TEXT NOT NULL DEFAULT '',
                source_file TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS component_versions (
                id TEXT PRIMARY KEY,
                component TEXT NOT NULL,
                name TEXT NOT NULL,
                repo_url TEXT NOT NULL,
                git_ref TEXT NOT NULL DEFAULT 'main',
                resolved_sha TEXT NOT NULL DEFAULT '',
                resolved_at TEXT,
                is_default INTEGER NOT NULL DEFAULT 0,
                notes TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                UNIQUE(component, name)
            );

            CREATE TABLE IF NOT EXISTS base_images (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL UNIQUE,
                image_uri TEXT NOT NULL,
                backend TEXT NOT NULL DEFAULT 'sm120',
                image_role TEXT NOT NULL DEFAULT 'xengine_runtime',
                is_default INTEGER NOT NULL DEFAULT 0,
                notes TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS app_meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS sandboxes (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                machine_id TEXT NOT NULL,
                weight_id TEXT NOT NULL,
                base_image_id TEXT,
                xengine_version_id TEXT,
                xengine_sha TEXT NOT NULL DEFAULT '',
                gpu_indices TEXT NOT NULL DEFAULT '0',
                serve_port INTEGER NOT NULL,
                served_model_name TEXT NOT NULL,
                container_name TEXT NOT NULL,
                container_id TEXT NOT NULL DEFAULT '',
                endpoint_url TEXT NOT NULL DEFAULT '',
                work_dir TEXT NOT NULL DEFAULT '',
                launch_config_json TEXT NOT NULL DEFAULT '{}',
                status TEXT NOT NULL DEFAULT 'starting',
                health_ok INTEGER,
                last_health_at TEXT,
                auto_stop_hours INTEGER NOT NULL DEFAULT 4,
                expires_at TEXT,
                error_message TEXT NOT NULL DEFAULT '',
                started_at TEXT,
                stopped_at TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY (machine_id) REFERENCES machines(id) ON DELETE RESTRICT,
                FOREIGN KEY (weight_id) REFERENCES model_weights(id) ON DELETE RESTRICT
            );

            CREATE TABLE IF NOT EXISTS releases (
                id TEXT PRIMARY KEY,
                tag TEXT NOT NULL UNIQUE,
                name TEXT NOT NULL,
                backend TEXT NOT NULL DEFAULT 'sm120',
                machine_id TEXT NOT NULL,
                receipt_id TEXT NOT NULL,
                task_id TEXT NOT NULL DEFAULT '',
                campaign_id TEXT NOT NULL DEFAULT '',
                base_image_uri TEXT NOT NULL DEFAULT '',
                registry TEXT NOT NULL DEFAULT '',
                image_ref TEXT NOT NULL DEFAULT '',
                image_digest TEXT NOT NULL DEFAULT '',
                dockerfile_path TEXT NOT NULL DEFAULT '',
                locked_versions_json TEXT NOT NULL DEFAULT '{}',
                manifest_json TEXT NOT NULL DEFAULT '{}',
                dry_run_only INTEGER NOT NULL DEFAULT 1,
                privacy_ok INTEGER,
                privacy_report TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'queued',
                build_log TEXT NOT NULL DEFAULT '',
                error_message TEXT NOT NULL DEFAULT '',
                compose_yaml TEXT NOT NULL DEFAULT '',
                published_by TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                finished_at TEXT,
                updated_at TEXT NOT NULL,
                FOREIGN KEY (machine_id) REFERENCES machines(id) ON DELETE RESTRICT,
                FOREIGN KEY (receipt_id) REFERENCES receipts(id) ON DELETE RESTRICT
            );

            CREATE TABLE IF NOT EXISTS offline_envs (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL UNIQUE,
                env_kind TEXT NOT NULL DEFAULT 'wheelhouse_archive',
                target_component TEXT NOT NULL DEFAULT 'evalith',
                python_version TEXT NOT NULL DEFAULT '3.12',
                arch TEXT NOT NULL DEFAULT 'linux_x86_64',
                machine_id TEXT NOT NULL DEFAULT '',
                path TEXT NOT NULL DEFAULT '',
                sha256 TEXT NOT NULL DEFAULT '',
                size_bytes INTEGER NOT NULL DEFAULT 0,
                package_count INTEGER NOT NULL DEFAULT 0,
                packages_summary TEXT NOT NULL DEFAULT '',
                is_default INTEGER NOT NULL DEFAULT 0,
                verify_status TEXT NOT NULL DEFAULT 'pending',
                verify_detail TEXT NOT NULL DEFAULT '',
                verified_at TEXT,
                notes TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS evolution_exports (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                component TEXT NOT NULL DEFAULT 'xengine',
                component_version_id TEXT NOT NULL DEFAULT '',
                campaign_id TEXT NOT NULL DEFAULT '',
                machine_id TEXT NOT NULL DEFAULT '',
                repo_path TEXT NOT NULL,
                base_commit TEXT NOT NULL DEFAULT '',
                head_commit TEXT NOT NULL DEFAULT '',
                branch_name TEXT NOT NULL DEFAULT '',
                commit_count INTEGER NOT NULL DEFAULT 0,
                export_mode TEXT NOT NULL DEFAULT 'offline_bundle',
                receipt_id TEXT NOT NULL DEFAULT '',
                privacy_ok INTEGER,
                privacy_report TEXT NOT NULL DEFAULT '',
                bundle_path TEXT NOT NULL DEFAULT '',
                bundle_size_bytes INTEGER NOT NULL DEFAULT 0,
                bundle_sha256 TEXT NOT NULL DEFAULT '',
                remote_url TEXT NOT NULL DEFAULT '',
                pushed_ref TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'ready',
                diff_stat TEXT NOT NULL DEFAULT '',
                commits_json TEXT NOT NULL DEFAULT '[]',
                merge_guide TEXT NOT NULL DEFAULT '',
                created_by TEXT NOT NULL DEFAULT '杨家玮',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS optimization_campaigns (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'active',
                trigger_source TEXT NOT NULL DEFAULT 'initial_onboarding',
                machine_id TEXT NOT NULL,
                weight_id TEXT NOT NULL,
                base_image_id TEXT DEFAULT '',
                xengine_version_id TEXT DEFAULT '',
                evalith_version_id TEXT DEFAULT '',
                evolith_version_id TEXT DEFAULT '',
                default_suite_id TEXT NOT NULL DEFAULT '',
                target_gpu_count INTEGER NOT NULL DEFAULT 1,
                gpu_indices TEXT NOT NULL DEFAULT '0',
                parallel_strategy TEXT NOT NULL DEFAULT 'TP',
                target_context_len INTEGER NOT NULL DEFAULT 32768,
                kv_pool_gb REAL,
                kv_cache_dtype TEXT NOT NULL DEFAULT 'bf16',
                external_cache_type TEXT NOT NULL DEFAULT 'none',
                external_cache_path TEXT NOT NULL DEFAULT '',
                external_cache_gb REAL,
                external_cache_bw_gbps REAL,
                target_concurrency INTEGER NOT NULL DEFAULT 16,
                slo_ttft_ms REAL,
                slo_tpot_ms REAL,
                slo_throughput_tps REAL,
                charter_notes TEXT NOT NULL DEFAULT '',
                baseline_receipt_id TEXT NOT NULL DEFAULT '',
                best_receipt_id TEXT NOT NULL DEFAULT '',
                competitor_baselines_json TEXT NOT NULL DEFAULT '[]',
                evo_repo_path TEXT NOT NULL DEFAULT '',
                evo_branch TEXT NOT NULL DEFAULT '',
                evo_base_commit TEXT NOT NULL DEFAULT '',
                roofline_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY (machine_id) REFERENCES machines(id) ON DELETE RESTRICT,
                FOREIGN KEY (weight_id) REFERENCES model_weights(id) ON DELETE RESTRICT
            );

            CREATE TABLE IF NOT EXISTS campaign_rounds (
                id TEXT PRIMARY KEY,
                campaign_id TEXT NOT NULL,
                round_no INTEGER NOT NULL DEFAULT 1,
                round_type TEXT NOT NULL DEFAULT 'onboarding_baseline',
                ladder_level TEXT NOT NULL DEFAULT 'Baseline',
                title TEXT NOT NULL,
                hypothesis TEXT NOT NULL DEFAULT '',
                git_branch TEXT NOT NULL DEFAULT '',
                git_commit TEXT NOT NULL DEFAULT '',
                git_diff_stat TEXT NOT NULL DEFAULT '',
                task_id TEXT NOT NULL DEFAULT '',
                receipt_id TEXT NOT NULL DEFAULT '',
                decision TEXT NOT NULL DEFAULT 'planned',
                dead_end_reason TEXT NOT NULL DEFAULT '',
                metrics_snapshot_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY (campaign_id) REFERENCES optimization_campaigns(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS custom_evalith_suites (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                base_suite_id TEXT NOT NULL DEFAULT '',
                campaign_id TEXT NOT NULL DEFAULT '',
                cold_jit_ratio_threshold REAL NOT NULL DEFAULT 1.25,
                gates_json TEXT NOT NULL DEFAULT '[]',
                scenarios_json TEXT NOT NULL DEFAULT '[]',
                agent_trace_json TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS pipeline_tasks (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                task_mode TEXT NOT NULL DEFAULT 'preflight_only',
                machine_id TEXT NOT NULL,
                gpu_indices TEXT NOT NULL DEFAULT '0',
                weight_id TEXT NOT NULL,
                base_image_id TEXT,
                xengine_version_id TEXT,
                evolith_version_id TEXT,
                evalith_version_id TEXT,
                baseline_receipt_id TEXT,
                sandbox_endpoint TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'queued',
                current_step TEXT NOT NULL DEFAULT '待启动',
                locked_versions_json TEXT,
                result_receipt_id TEXT NOT NULL DEFAULT '',
                error_message TEXT NOT NULL DEFAULT '',
                log_text TEXT NOT NULL DEFAULT '',
                agent_trace_json TEXT NOT NULL DEFAULT '[]',
                started_at TEXT,
                finished_at TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY (machine_id) REFERENCES machines(id) ON DELETE RESTRICT,
                FOREIGN KEY (weight_id) REFERENCES model_weights(id) ON DELETE RESTRICT
            );

            CREATE TABLE IF NOT EXISTS prompt_templates (
                key TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                system_prompt TEXT NOT NULL,
                user_prompt_template TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS day0_runs (
                id TEXT PRIMARY KEY,
                task_id TEXT NOT NULL,
                campaign_id TEXT NOT NULL DEFAULT '',
                machine_id TEXT NOT NULL DEFAULT '',
                weight_id TEXT NOT NULL DEFAULT '',
                attempt_no INTEGER NOT NULL DEFAULT 1,
                trigger_source TEXT NOT NULL DEFAULT 'auto_preflight',
                status TEXT NOT NULL DEFAULT 'queued',
                backend TEXT NOT NULL DEFAULT '',
                model_type TEXT NOT NULL DEFAULT '',
                precision TEXT NOT NULL DEFAULT '',
                world_size INTEGER NOT NULL DEFAULT 1,
                ai_model_pk TEXT NOT NULL DEFAULT '',
                ai_model_label TEXT NOT NULL DEFAULT '',
                system_prompt TEXT NOT NULL DEFAULT '',
                user_prompt TEXT NOT NULL DEFAULT '',
                user_feedback TEXT NOT NULL DEFAULT '',
                raw_response TEXT NOT NULL DEFAULT '',
                generated_files_json TEXT NOT NULL DEFAULT '[]',
                apply_dir TEXT NOT NULL DEFAULT '',
                applied INTEGER NOT NULL DEFAULT 0,
                validation_ok INTEGER,
                validation_summary TEXT NOT NULL DEFAULT '',
                validation_log TEXT NOT NULL DEFAULT '',
                error_message TEXT NOT NULL DEFAULT '',
                log_text TEXT NOT NULL DEFAULT '',
                agent_trace_json TEXT NOT NULL DEFAULT '[]',
                started_at TEXT,
                finished_at TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS agent_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                run_id TEXT NOT NULL,
                task_id TEXT NOT NULL DEFAULT '',
                step_no INTEGER NOT NULL DEFAULT 0,
                event_type TEXT NOT NULL,
                title TEXT NOT NULL DEFAULT '',
                payload_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_agent_events_run_id ON agent_events(run_id, id);
            """
        )

        # Lightweight schema migration for existing SQLite databases
        m_cols = {r[1] for r in conn.execute("PRAGMA table_info(machines)").fetchall()}
        if "ssh_auth_type" not in m_cols:
            conn.execute("ALTER TABLE machines ADD COLUMN ssh_auth_type TEXT NOT NULL DEFAULT 'key_path'")
        if "ssh_password" not in m_cols:
            conn.execute("ALTER TABLE machines ADD COLUMN ssh_password TEXT NOT NULL DEFAULT ''")
        if "work_root" not in m_cols:
            conn.execute("ALTER TABLE machines ADD COLUMN work_root TEXT NOT NULL DEFAULT '/data/xforge-work'")

        t_cols = {r[1] for r in conn.execute("PRAGMA table_info(pipeline_tasks)").fetchall()}
        for col_name, col_def in (
            ("suite_id", "TEXT NOT NULL DEFAULT 'quick_smoke'"),
            ("sandbox_id", "TEXT NOT NULL DEFAULT ''"),
            ("auto_create_sandbox", "INTEGER NOT NULL DEFAULT 1"),
            ("keep_sandbox_for_review", "INTEGER NOT NULL DEFAULT 1"),
            ("launch_config_json", "TEXT NOT NULL DEFAULT '{}'"),
            ("enable_greedy_probe", "INTEGER NOT NULL DEFAULT 0"),
            ("enable_logprob_probe", "INTEGER NOT NULL DEFAULT 0"),
            ("verdict_status", "TEXT NOT NULL DEFAULT ''"),
            ("markdown_report", "TEXT NOT NULL DEFAULT ''"),
            ("work_dir", "TEXT NOT NULL DEFAULT ''"),
            ("campaign_id", "TEXT NOT NULL DEFAULT ''"),
            ("round_id", "TEXT NOT NULL DEFAULT ''"),
            ("only_preflight", "INTEGER NOT NULL DEFAULT 0"),
        ):
            if col_name not in t_cols:
                conn.execute(f"ALTER TABLE pipeline_tasks ADD COLUMN {col_name} {col_def}")

        r_cols = {r[1] for r in conn.execute("PRAGMA table_info(receipts)").fetchall()}
        for col_name, col_def in (
            ("raw_receipt_json", "TEXT NOT NULL DEFAULT ''"),
            ("task_id", "TEXT NOT NULL DEFAULT ''"),
            ("phase_tag", "TEXT NOT NULL DEFAULT ''"),
            ("incumbent_receipt_id", "TEXT NOT NULL DEFAULT ''"),
            ("verdict_status", "TEXT NOT NULL DEFAULT ''"),
            ("weighted_tps_gain_pct", "REAL"),
            ("markdown_report", "TEXT NOT NULL DEFAULT ''"),
            ("sandbox_id", "TEXT NOT NULL DEFAULT ''"),
            ("logprob_ref_json", "TEXT NOT NULL DEFAULT ''"),
            ("campaign_id", "TEXT NOT NULL DEFAULT ''"),
            ("round_id", "TEXT NOT NULL DEFAULT ''"),
        ):
            if col_name not in r_cols:
                conn.execute(f"ALTER TABLE receipts ADD COLUMN {col_name} {col_def}")

        cv_cols = {r[1] for r in conn.execute("PRAGMA table_info(component_versions)").fetchall()}
        for col_name, col_def in (
            ("source_type", "TEXT NOT NULL DEFAULT 'git'"),
            ("artifact_path", "TEXT NOT NULL DEFAULT ''"),
            ("artifact_machine_id", "TEXT NOT NULL DEFAULT ''"),
            ("sha256", "TEXT NOT NULL DEFAULT ''"),
            ("size_bytes", "INTEGER NOT NULL DEFAULT 0"),
            ("detected_version", "TEXT NOT NULL DEFAULT ''"),
            ("verify_status", "TEXT NOT NULL DEFAULT 'pending'"),
            ("verify_detail", "TEXT NOT NULL DEFAULT ''"),
            ("verified_at", "TEXT"),
            ("has_git_history", "INTEGER NOT NULL DEFAULT 0"),
            ("base_commit", "TEXT NOT NULL DEFAULT ''"),
            ("parent_version_id", "TEXT NOT NULL DEFAULT ''"),
            ("git_head_sha", "TEXT NOT NULL DEFAULT ''"),
            ("git_branch", "TEXT NOT NULL DEFAULT ''"),
            ("ahead_count", "INTEGER NOT NULL DEFAULT 0"),
            ("diff_add_lines", "INTEGER NOT NULL DEFAULT 0"),
            ("diff_del_lines", "INTEGER NOT NULL DEFAULT 0"),
            ("changed_files_count", "INTEGER NOT NULL DEFAULT 0"),
            ("lineage_status", "TEXT NOT NULL DEFAULT 'active'"),
        ):
            if col_name not in cv_cols:
                conn.execute(f"ALTER TABLE component_versions ADD COLUMN {col_name} {col_def}")

        bi_cols = {r[1] for r in conn.execute("PRAGMA table_info(base_images)").fetchall()}
        d0_cols = {r[1] for r in conn.execute("PRAGMA table_info(day0_runs)").fetchall()}
        for col_name, col_def in (
            ("agent_trace_json", "TEXT NOT NULL DEFAULT '[]'"),
            ("messages_json", "TEXT NOT NULL DEFAULT '[]'"),
            ("runtime_config_json", "TEXT NOT NULL DEFAULT '{}'"),
            ("toolbox_state_json", "TEXT NOT NULL DEFAULT '{}'"),
            ("current_step", "INTEGER NOT NULL DEFAULT 0"),
            ("paused_at", "TEXT"),
            ("total_tokens_est", "INTEGER NOT NULL DEFAULT 0"),
        ):
            if d0_cols and col_name not in d0_cols:
                conn.execute(f"ALTER TABLE day0_runs ADD COLUMN {col_name} {col_def}")
        am_cols = {r[1] for r in conn.execute("PRAGMA table_info(ai_models)").fetchall()}
        if am_cols and "default_runtime_config_json" not in am_cols:
            conn.execute("ALTER TABLE ai_models ADD COLUMN default_runtime_config_json TEXT NOT NULL DEFAULT '{}'")
        arb_cols = {r[1] for r in conn.execute("PRAGMA table_info(agent_role_bindings)").fetchall()}
        if arb_cols and "runtime_config_json" not in arb_cols:
            conn.execute("ALTER TABLE agent_role_bindings ADD COLUMN runtime_config_json TEXT NOT NULL DEFAULT '{}'")
        if arb_cols and "auto_trigger_enabled" not in arb_cols:
            conn.execute("ALTER TABLE agent_role_bindings ADD COLUMN auto_trigger_enabled INTEGER NOT NULL DEFAULT 1")
        for col_name, col_def in (
            ("source_type", "TEXT NOT NULL DEFAULT 'manual'"),
            ("source_tar_path", "TEXT NOT NULL DEFAULT ''"),
            ("size_label", "TEXT NOT NULL DEFAULT ''"),
        ):
            if col_name not in bi_cols:
                conn.execute(f"ALTER TABLE base_images ADD COLUMN {col_name} {col_def}")

        camp_cols = {r[1] for r in conn.execute("PRAGMA table_info(optimization_campaigns)").fetchall()}
        if "offload_config_json" not in camp_cols:
            conn.execute("ALTER TABLE optimization_campaigns ADD COLUMN offload_config_json TEXT NOT NULL DEFAULT '{}'")
        if "sizing_config_json" not in camp_cols:
            conn.execute("ALTER TABLE optimization_campaigns ADD COLUMN sizing_config_json TEXT NOT NULL DEFAULT '{}'")
        if "default_suite_id" not in camp_cols:
            conn.execute("ALTER TABLE optimization_campaigns ADD COLUMN default_suite_id TEXT NOT NULL DEFAULT ''")

        rel_cols = {r[1] for r in conn.execute("PRAGMA table_info(releases)").fetchall()}
        if "campaign_id" not in rel_cols:
            conn.execute("ALTER TABLE releases ADD COLUMN campaign_id TEXT NOT NULL DEFAULT ''")

        evo_cols = {r[1] for r in conn.execute("PRAGMA table_info(evolution_exports)").fetchall()}
        if "campaign_id" not in evo_cols:
            conn.execute("ALTER TABLE evolution_exports ADD COLUMN campaign_id TEXT NOT NULL DEFAULT ''")

        now = utc_now()
        # Seed fixed Agent role slots (with NULL models until user configures real AI models)
        default_roles = [
            ("day0_runner", "Day-0 StepRunner 编写 Agent", "当新模型未覆盖 XEngine 支持矩阵时，用于对齐 HF Eager 并编写首个 Runner"),
            ("evolith_proposer", "Evolith 补丁演化 Coding Agent", "负责分析剖析热点并生成有界源码优化补丁与 Surgical Repair"),
            ("evalith_triage", "Evalith 异常分析与复现 Agent", "将人工测试自然语言反馈转化为最小复现探针与回归判定"),
        ]
        for rk, rn, rdesc in default_roles:
            conn.execute(
                """
                INSERT OR IGNORE INTO agent_role_bindings
                (role_key, role_name, description, primary_model_id, fallback_model_id, updated_at)
                VALUES (?, ?, ?, NULL, NULL, ?)
                """,
                (rk, rn, rdesc, now),
            )

        # Idempotent real workspace seed (only if tables are empty / INSERT OR IGNORE)
        real_data = load_static_real_data()

        if conn.execute("SELECT COUNT(*) FROM machines").fetchone()[0] == 0:
            for dev in real_data.get("devices", []):
                hw = dev.get("hardware", "")
                backend = "sail" if "PPU" in hw or "SAIL" in hw else "ascend" if "Ascend" in hw else "dcu" if "DCU" in hw else "sm120"
                auth_status = "available" if dev.get("allowed", True) else "forbidden"
                conn.execute(
                    """
                    INSERT OR IGNORE INTO machines
                    (id, name, connection_mode, ssh_host, ssh_port, ssh_user, ssh_key_path,
                     backend, hardware_summary, auth_status, notes, source_file, created_at, updated_at)
                    VALUES (?, ?, 'ssh', ?, 22, '', '', ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        dev["id"],
                        dev["name"],
                        dev["name"],
                        backend,
                        hw,
                        auth_status,
                        dev.get("notes", ""),
                        dev.get("sourceFile", "devices/README.md"),
                        now,
                        now,
                    ),
                )

        # Historical workspace receipts & issues are kept in local files / realData.json,
        # and are only auto-seeded into SQLite when explicitly opted-in via XFORGE_SEED_HISTORY=1
        # (and never re-seeded after being cleared).
        seed_history = os.environ.get("XFORGE_SEED_HISTORY", "0") == "1"
        already_seeded = conn.execute(
            "SELECT value FROM app_meta WHERE key = 'history_seeded'"
        ).fetchone()

        if seed_history and not already_seeded:
            if conn.execute("SELECT COUNT(*) FROM receipts").fetchone()[0] == 0:
                for r in real_data.get("receipts", []):
                    gp = None if r.get("gatesPassed") is None else (1 if r["gatesPassed"] else 0)
                    conn.execute(
                        """
                        INSERT OR IGNORE INTO receipts
                        (id, schema_version, suite_id, receipt_kind, created_at_utc, engine, version,
                         model, hardware, tp_size, gates_passed, gate_case_count, gate_passed_count,
                         source_file, is_agent_baseline, signoff_status, payload_json, imported_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'pending', ?, ?)
                        """,
                        (
                            r["id"],
                            r.get("schema", "evalith.receipt.v1"),
                            r.get("suiteId"),
                            r.get("receiptKind", "standard"),
                            r.get("createdAt", ""),
                            r.get("engine", ""),
                            r.get("version", ""),
                            r.get("model", ""),
                            r.get("hardware", ""),
                            r.get("tpSize"),
                            gp,
                            r.get("gateCaseCount", 0),
                            r.get("gatePassedCount", 0),
                            r.get("sourceFile", ""),
                            json.dumps(r, ensure_ascii=False),
                            now,
                        ),
                    )

            if conn.execute("SELECT COUNT(*) FROM issues").fetchone()[0] == 0:
                for iss in real_data.get("issues", []):
                    conn.execute(
                        """
                        INSERT OR IGNORE INTO issues
                        (id, title, date, status, stage, server, receipt_id, tags_json, summary, source_file, created_at, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?)
                        """,
                        (
                            iss["id"],
                            iss["title"],
                            iss.get("date", ""),
                            iss.get("status", "open"),
                            iss.get("stage", ""),
                            iss.get("server", ""),
                            json.dumps(iss.get("tags", []), ensure_ascii=False),
                            iss.get("summary", ""),
                            iss.get("sourceFile", ""),
                            now,
                            now,
                        ),
                    )

            conn.execute(
                "INSERT OR REPLACE INTO app_meta (key, value, updated_at) VALUES ('history_seeded', '1', ?)",
                (now,),
            )

        # Seed real upstream repo defaults for XEngine / Evolith / Evalith (from PROJECTS.md)
        if conn.execute("SELECT COUNT(*) FROM component_versions").fetchone()[0] == 0:
            default_comps = [
                ("ver-xengine-main", "xengine", "XEngine main", "https://github.com/EeroEternal/XEngine.git", "main", "官方主干分支（启动任务时自动锁定精确 Commit SHA）"),
                ("ver-evolith-main", "evolith", "Evolith main", "https://github.com/EeroEternal/evolith.git", "main", "官方演化优化框架主干"),
                ("ver-evalith-main", "evalith", "Evalith main", "https://github.com/EeroEternal/evalith.git", "main", "独立 HTTP 门控与 ReceiptV1 裁判主干"),
            ]
            for cid, comp, cname, repo, ref, note in default_comps:
                conn.execute(
                    """
                    INSERT OR IGNORE INTO component_versions
                    (id, component, name, repo_url, git_ref, resolved_sha, is_default, notes, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, '', 1, ?, ?, ?)
                    """,
                    (cid, comp, cname, repo, ref, note, now, now),
                )

        # Seed real verified base images observed on bodesi-102 (only if empty)
        if conn.execute("SELECT COUNT(*) FROM base_images").fetchone()[0] == 0:
            default_imgs = [
                ("img-xengine-v174-sm120", "XEngine v1.7.4 Agentic (SM120)", "crpi-gypmpeezce9cnlw4.cn-hangzhou.personal.cr.aliyuncs.com/xengine/xengine:v1.7.4-agentic-sm120", "sm120", "xengine_runtime", 1, "bodesi-102 本地已就绪 (36.5GB)"),
                ("img-xengine-slim-sm120", "XEngine Latest Slim (SM120)", "crpi-gypmpeezce9cnlw4.cn-hangzhou.personal.cr.aliyuncs.com/xengine/xengine:latest-sm120-slim", "sm120", "xengine_runtime", 0, "bodesi-102 本地已就绪 (22.5GB)"),
                ("img-vllm-033", "vLLM OpenAI v0.33.0 (基础环境)", "vllm/vllm-openai:v0.33.0", "sm120", "vllm_base", 0, "bodesi-102 本地已就绪 (35.4GB)，可作 Day-0 基础 CUDA/PyTorch 环境"),
            ]
            for iid, iname, uri, bk, role, is_def, note in default_imgs:
                conn.execute(
                    """
                    INSERT OR IGNORE INTO base_images
                    (id, name, image_uri, backend, image_role, is_default, notes, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (iid, iname, uri, bk, role, is_def, note, now, now),
                )

        conn.commit()
    finally:
        conn.close()
