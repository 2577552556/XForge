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
            """
        )

        # Lightweight schema migration for existing SQLite databases
        m_cols = {r[1] for r in conn.execute("PRAGMA table_info(machines)").fetchall()}
        if "ssh_auth_type" not in m_cols:
            conn.execute("ALTER TABLE machines ADD COLUMN ssh_auth_type TEXT NOT NULL DEFAULT 'key_path'")
        if "ssh_password" not in m_cols:
            conn.execute("ALTER TABLE machines ADD COLUMN ssh_password TEXT NOT NULL DEFAULT ''")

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

        conn.commit()
    finally:
        conn.close()
