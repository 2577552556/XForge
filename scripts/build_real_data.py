#!/usr/bin/env python3
"""Extract 100% real, non-fabricated data from XEngine, Evolith, Evalith, devices/, and issues/.

Outputs src/data/realData.json for XForge. Never synthesizes or estimates missing fields.
"""
from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from pathlib import Path

REPO_DIR = Path(__file__).resolve().parents[1]
ROOT = REPO_DIR.parent
OUT_PATH = REPO_DIR / "src" / "data" / "realData.json"


def parse_support_matrix() -> list[dict]:
    path = ROOT / "XEngine" / "docs" / "guides" / "support-matrix.md"
    if not path.exists():
        return []
    rows = []
    in_table = False
    for line in path.read_text(encoding="utf-8").splitlines():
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


def parse_profiles() -> list[dict]:
    prof_dir = ROOT / "evolith" / "profiles"
    if not prof_dir.exists():
        return []
    out = []
    for p in sorted(prof_dir.glob("*.json")):
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
        except Exception:
            continue
        out.append({
            "file": f"evolith/profiles/{p.name}",
            "name": data.get("name", p.stem),
            "engine": data.get("engine"),
            "hardware": data.get("hardware"),
            "modelFamily": data.get("model_family"),
            "backend": (data.get("docker") or {}).get("backend"),
            "dockerfile": (data.get("docker") or {}).get("dockerfile"),
            "specMethod": (data.get("nebula") or {}).get("speculative_method"),
            "specTokens": (data.get("nebula") or {}).get("num_speculative_tokens"),
            "approvedPolicyPath": data.get("approved_policy_path"),
        })
    return out


def parse_dockerfiles() -> list[dict]:
    d = ROOT / "XEngine" / "deploy" / "docker"
    if not d.exists():
        return []
    out = []
    for f in sorted(d.glob("Dockerfile.*")):
        lines = f.read_text(encoding="utf-8", errors="ignore").splitlines()
        from_lines = [ln.strip() for ln in lines if ln.strip().upper().startswith("FROM ")]
        out.append({
            "name": f.name,
            "path": f"XEngine/deploy/docker/{f.name}",
            "backend": f.name.replace("Dockerfile.", ""),
            "baseFrom": from_lines[0] if from_lines else None,
            "lineCount": len(lines),
        })
    return out


def parse_devices() -> list[dict]:
    path = ROOT / "devices" / "README.md"
    if not path.exists():
        return []
    devices = []
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.startswith("|") or "服务器名称" in line or "---" in line:
            continue
        cols = [c.strip() for c in line.strip("|").split("|")]
        if len(cols) < 5:
            continue
        clean = lambda s: re.sub(r"\*\*|`", "", s).strip()
        name = clean(cols[0])
        auth_text = clean(cols[3])
        forbidden = "禁止使用" in auth_text or "无使用授权" in auth_text
        # Redact raw IP/key paths from public summary while preserving real host alias
        devices.append({
            "id": name,
            "name": name,
            "hardware": clean(cols[2]),
            "authStatus": auth_text,
            "allowed": not forbidden,
            "notes": clean(cols[4]),
            "sourceFile": f"devices/{name}/README.md",
        })
    return devices


def parse_issues() -> list[dict]:
    d = ROOT / "issues"
    if not d.exists():
        return []
    items = []
    for p in sorted(d.glob("20*.md"), reverse=True):
        text = p.read_text(encoding="utf-8")
        fm = {}
        tags = []
        m = re.match(r"^---\n(.*?)\n---\n(.*)$", text, re.S)
        body = text
        if m:
            fm_text, body = m.group(1), m.group(2)
            in_tags = False
            for ln in fm_text.splitlines():
                if re.match(r"^tags\s*:", ln):
                    in_tags = True
                    continue
                if in_tags:
                    tm = re.match(r"^\s*-\s*(.+)$", ln)
                    if tm:
                        tags.append(tm.group(1).strip().strip('"'))
                        continue
                    in_tags = False
                kv = re.match(r"^([a-zA-Z0-9_]+)\s*:\s*(.+)$", ln)
                if kv:
                    fm[kv.group(1)] = kv.group(2).strip().strip('"')
        # Extract first paragraph of section 1 if present
        sec1 = ""
        m_sec = re.search(r"##\s*1\.\s*[^\n]+\n+(.*?)(?:\n##\s|\n```|\Z)", body, re.S)
        if m_sec:
            sec1 = re.sub(r"\s+", " ", m_sec.group(1)).strip()[:280]
        items.append({
            "id": fm.get("id", p.stem),
            "title": fm.get("title", p.stem),
            "date": fm.get("date", ""),
            "status": fm.get("status", "unknown"),
            "stage": fm.get("stage", ""),
            "server": fm.get("server", ""),
            "tags": tags,
            "summary": sec1,
            "sourceFile": f"issues/{p.name}",
        })
    return items


def parse_receipts() -> list[dict]:
    sources: list[Path] = []
    sources += sorted((ROOT / "evalith" / "receipts").rglob("*.json"))
    sources += sorted((ROOT / "evolith" / "knowledge_packs" / "hygon_bw1000" / "evidence").glob("*receipt*.json"))
    sources += sorted((ROOT / "evolith" / "knowledge_packs" / "ascend_950pr_dsv41_1214" / "receipts").glob("*.json"))
    sources += sorted((ROOT / "evolith" / "knowledge_packs" / "ascend_950pr" / "receipts").glob("*.json"))

    receipts = []
    for p in sources:
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
        except Exception:
            continue
        rel = str(p.relative_to(ROOT))
        schema = data.get("schema_version", "unknown")

        if schema == "evalith.receipt.v1":
            fp = data.get("fingerprint") or {}
            gates = data.get("gates") or {}
            scenarios = data.get("scenarios") or []
            b1 = next((s for s in scenarios if s.get("scenario_id") == "b1_128_256"), scenarios[0] if scenarios else None)
            c32 = next((s for s in scenarios if s.get("scenario_id") == "c32_128_256"), None)
            receipts.append({
                "id": data.get("run_id") or p.stem,
                "schema": schema,
                "suiteId": data.get("suite_id"),
                "receiptKind": data.get("receipt_kind") or "standard",
                "createdAt": data.get("created_at_utc") or "",
                "engine": fp.get("engine") or "unknown",
                "version": fp.get("version") or "unknown",
                "model": fp.get("model") or "unknown",
                "hardware": fp.get("hardware") or "unknown",
                "tpSize": fp.get("tp_size"),
                "gatesPassed": gates.get("passed"),
                "gateCaseCount": len(gates.get("cases") or []),
                "gatePassedCount": sum(1 for c in (gates.get("cases") or []) if c.get("passed") is True),
                "gateCases": [
                    {
                        "caseId": c.get("case_id"),
                        "kind": c.get("kind"),
                        "passed": c.get("passed"),
                        "elapsedS": c.get("elapsed_s"),
                        "cachedTokens": c.get("cached_tokens"),
                        "reason": c.get("reason") or "",
                    }
                    for c in (gates.get("cases") or [])
                ],
                "certificationEligible": data.get("certification_eligible"),
                "certificationBlockReasons": data.get("certification_block_reasons") or [],
                "primaryMetrics": {
                    "scenarioId": b1.get("scenario_id") if b1 else None,
                    "ttftMeanMs": b1.get("ttft_mean_ms") if b1 else None,
                    "tpotMeanMs": b1.get("tpot_mean_ms") if b1 else None,
                    "outputTps": b1.get("output_tps") if b1 else None,
                    "itlP99Ms": b1.get("itl_p99_ms") if b1 else None,
                    "c32OutputTps": c32.get("output_tps") if c32 else None,
                },
                "scenarios": [
                    {
                        "scenarioId": s.get("scenario_id"),
                        "title": s.get("title"),
                        "ttftMeanMs": s.get("ttft_mean_ms"),
                        "tpotMeanMs": s.get("tpot_mean_ms"),
                        "itlP99Ms": s.get("itl_p99_ms"),
                        "outputTps": s.get("output_tps"),
                        "completionRate": s.get("completion_rate"),
                    }
                    for s in scenarios
                ],
                "sourceFile": rel,
            })

        elif schema == "evolith.failstop_witness.v1":
            receipts.append({
                "id": f"{data.get('run_id', p.stem)}.failstop",
                "schema": schema,
                "suiteId": data.get("suite_id"),
                "receiptKind": "failstop_witness",
                "createdAt": "",
                "engine": data.get("engine") or "unknown",
                "version": data.get("run_key") or "unknown",
                "model": data.get("model") or "unknown",
                "hardware": data.get("hardware") or "unknown",
                "tpSize": None,
                "gatesPassed": False,
                "gateCaseCount": data.get("gate_total_cases") or 0,
                "gatePassedCount": data.get("gate_passed_cases") or 0,
                "gateCases": [
                    {"caseId": cid, "kind": "failstop", "passed": False, "elapsedS": None, "cachedTokens": None, "reason": data.get("reason", "")}
                    for cid in (data.get("failed_case_ids") or [])
                ],
                "certificationEligible": False,
                "certificationBlockReasons": [data.get("reason", "gate_failstop")],
                "primaryMetrics": {
                    "scenarioId": None,
                    "ttftMeanMs": None,
                    "tpotMeanMs": None,
                    "outputTps": None,
                    "itlP99Ms": None,
                    "c32OutputTps": None,
                },
                "scenarios": [],
                "sourceFile": rel,
            })

        elif schema == "evolith.bw1000_silicon_receipt.v1":
            hw = data.get("hardware") or {}
            mdl = data.get("model") or {}
            e2e = data.get("e2e_2rep") or {}
            reg = data.get("gpu_correctness_regression") or {}
            receipts.append({
                "id": p.stem,
                "schema": schema,
                "suiteId": data.get("phase"),
                "receiptKind": "silicon_evidence",
                "createdAt": "",
                "engine": "xengine",
                "version": data.get("phase") or p.stem,
                "model": mdl.get("id") or "unknown",
                "hardware": f"{hw.get('accelerator', 'Hygon DCU BW1000')} ({hw.get('world_size', '?')}x)",
                "tpSize": hw.get("world_size"),
                "gatesPassed": True if reg else None,
                "gateCaseCount": len(reg),
                "gatePassedCount": len(reg),
                "gateCases": [
                    {"caseId": k, "kind": "silicon_regression", "passed": True, "elapsedS": None, "cachedTokens": None, "reason": str(v)}
                    for k, v in reg.items()
                ],
                "certificationEligible": None,
                "certificationBlockReasons": [],
                "primaryMetrics": {
                    "scenarioId": "e2e_2rep" if e2e else None,
                    "ttftMeanMs": None,
                    "tpotMeanMs": None,
                    "outputTps": None,
                    "itlP99Ms": None,
                    "c32OutputTps": None,
                },
                "scenarios": [],
                "optimizations": data.get("optimizations") or [],
                "sourceFile": rel,
            })

    # Sort with newest createdAt first, then failstop/silicon
    receipts.sort(key=lambda r: (r.get("createdAt") or "", r.get("id") or ""), reverse=True)
    return receipts


def main() -> None:
    payload = {
        "generatedAtUtc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "dataPolicy": "real_workspace_files_only_no_mock_data",
        "devices": parse_devices(),
        "supportMatrix": parse_support_matrix(),
        "profiles": parse_profiles(),
        "dockerfiles": parse_dockerfiles(),
        "issues": parse_issues(),
        "receipts": parse_receipts(),
    }
    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUT_PATH.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(
        f"Wrote {OUT_PATH}: "
        f"devices={len(payload['devices'])}, "
        f"matrix={len(payload['supportMatrix'])}, "
        f"profiles={len(payload['profiles'])}, "
        f"dockerfiles={len(payload['dockerfiles'])}, "
        f"issues={len(payload['issues'])}, "
        f"receipts={len(payload['receipts'])}"
    )


if __name__ == "__main__":
    main()
