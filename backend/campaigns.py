"""Optimization Campaigns, Hardware Roofline Physics Engine, Charter Constraints & External Test Report Benchmarks.

All roofline calculations derive from real probed GPU hardware specs + real inspected model weight metadata
+ explicit engineering charter constraints (GPU count, context length, KV pool, Yanrong YRCloudFile external cache, SLO).
"""
from __future__ import annotations

import json
import re
from typing import Any

# Verified peak hardware specs per single accelerator (memory GB, HBM/GDDR bandwidth GB/s, BF16 TFLOPS, FP8 TFLOPS)
GPU_HARDWARE_SPECS: list[tuple[str, dict[str, Any]]] = [
    ("rtx 5090", {"label": "NVIDIA RTX 5090 (SM120)", "vram_gb": 32.0, "bw_gbps": 1792.0, "bf16_tflops": 209.5, "fp8_tflops": 419.0, "interconnect": "PCIe 5.0"}),
    ("5090", {"label": "NVIDIA RTX 5090 (SM120)", "vram_gb": 32.0, "bw_gbps": 1792.0, "bf16_tflops": 209.5, "fp8_tflops": 419.0, "interconnect": "PCIe 5.0"}),
    ("rtx 4090", {"label": "NVIDIA RTX 4090 (SM89)", "vram_gb": 24.0, "bw_gbps": 1008.0, "bf16_tflops": 165.2, "fp8_tflops": 330.3, "interconnect": "PCIe 4.0"}),
    ("h200", {"label": "NVIDIA H200 SXM", "vram_gb": 141.0, "bw_gbps": 4800.0, "bf16_tflops": 989.0, "fp8_tflops": 1979.0, "interconnect": "NVLink 4.0"}),
    ("h100", {"label": "NVIDIA H100 SXM", "vram_gb": 80.0, "bw_gbps": 3350.0, "bf16_tflops": 989.0, "fp8_tflops": 1979.0, "interconnect": "NVLink 4.0"}),
    ("h20", {"label": "NVIDIA H20", "vram_gb": 96.0, "bw_gbps": 4000.0, "bf16_tflops": 148.0, "fp8_tflops": 296.0, "interconnect": "NVLink"}),
    ("a100", {"label": "NVIDIA A100 80GB", "vram_gb": 80.0, "bw_gbps": 2039.0, "bf16_tflops": 312.0, "fp8_tflops": 312.0, "interconnect": "NVLink 3.0"}),
    ("a800", {"label": "NVIDIA A800 80GB", "vram_gb": 80.0, "bw_gbps": 2039.0, "bf16_tflops": 312.0, "fp8_tflops": 312.0, "interconnect": "NVLink"}),
    ("l40s", {"label": "NVIDIA L40S", "vram_gb": 48.0, "bw_gbps": 864.0, "bf16_tflops": 362.0, "fp8_tflops": 733.0, "interconnect": "PCIe 4.0"}),
    ("950pr", {"label": "Huawei Ascend 950PR", "vram_gb": 128.0, "bw_gbps": 3200.0, "bf16_tflops": 512.0, "fp8_tflops": 1024.0, "interconnect": "HCCS"}),
    ("910b", {"label": "Huawei Ascend 910B", "vram_gb": 64.0, "bw_gbps": 1600.0, "bf16_tflops": 320.0, "fp8_tflops": 320.0, "interconnect": "HCCS"}),
    ("dcu", {"label": "Hygon DCU", "vram_gb": 64.0, "bw_gbps": 1600.0, "bf16_tflops": 240.0, "fp8_tflops": 480.0, "interconnect": "PCIe / xLink"}),
    ("ppu", {"label": "T-Head PPU (SAIL)", "vram_gb": 96.0, "bw_gbps": 2400.0, "bf16_tflops": 320.0, "fp8_tflops": 640.0, "interconnect": "High-Speed Fabric"}),
]


def _safe_json(raw: str | None, default: Any) -> Any:
    if not raw:
        return default
    try:
        return json.loads(raw)
    except Exception:
        return default


def _detect_gpu_spec(machine: dict[str, Any] | None) -> tuple[dict[str, Any], bool]:
    """Match probed GPU model or machine hardware_summary against known specs."""
    machine = machine or {}
    raw_probe = machine.get("last_probe") if isinstance(machine.get("last_probe"), dict) else machine.get("last_probe_json")
    probe = raw_probe if isinstance(raw_probe, dict) else _safe_json(raw_probe, {})
    gpus = probe.get("gpus") if isinstance(probe, dict) else []
    gpu_names = " ".join(str(g.get("name") or "") for g in (gpus or []) if isinstance(g, dict))
    haystack = f"{gpu_names} {machine.get('hardware_summary') or ''} {machine.get('backend') or ''}".lower()

    probed_vram_gb = None
    if gpus and isinstance(gpus[0], dict):
        mem_mib = (
            gpus[0].get("memTotalMiB")
            or gpus[0].get("memory_total_mib")
            or gpus[0].get("memoryTotalMib")
        )
        if mem_mib:
            try:
                probed_vram_gb = round(float(mem_mib) / 1024.0, 1)
            except Exception:
                probed_vram_gb = None

    for needle, spec in GPU_HARDWARE_SPECS:
        if needle in haystack:
            out = dict(spec)
            if probed_vram_gb and probed_vram_gb > 4:
                out["vram_gb"] = probed_vram_gb
            return out, True

    # Honest fallback estimate when hardware model is unknown
    vram = probed_vram_gb or 32.0
    return {
        "label": machine.get("hardware_summary") or "未识别算力卡（按显存保守估算）",
        "vram_gb": vram,
        "bw_gbps": 1200.0 if vram >= 48 else 900.0,
        "bf16_tflops": 200.0,
        "fp8_tflops": 400.0,
        "interconnect": "PCIe",
    }, False


def _extract_model_physics(weight: dict[str, Any] | None) -> dict[str, Any]:
    """Extract real parameter count, weight bytes, and per-token KV cache bytes from weight metadata."""
    weight = weight or {}
    raw_meta = weight.get("metadata") if isinstance(weight.get("metadata"), dict) else weight.get("metadata_json")
    meta = raw_meta if isinstance(raw_meta, dict) else _safe_json(raw_meta, {})
    if not isinstance(meta, dict):
        meta = {}
    cfg = meta.get("config") if isinstance(meta.get("config"), dict) else meta

    def _pick(*keys: str) -> Any:
        for k in keys:
            v = cfg.get(k)
            if v is not None and v != "":
                return v
            v2 = meta.get(k)
            if v2 is not None and v2 != "":
                return v2
        return None

    # Weight bytes on disk (compatible with both prober camelCase & raw snake_case)
    total_bytes = int(_pick("total_size_bytes", "totalSizeBytes") or 0)
    total_weight_gib = float(_pick("totalWeightGiB", "total_size_gb") or 0.0)
    if not total_bytes and total_weight_gib > 0:
        total_bytes = int(total_weight_gib * (1024 ** 3))

    # Architecture dimensions (prober camelCase + HuggingFace config.json snake_case)
    raw_layers = _pick("numHiddenLayers", "num_hidden_layers", "n_layer")
    num_layers = int(raw_layers or 36)
    hidden_size = int(_pick("hiddenSize", "hidden_size", "n_embd") or 4096)
    num_heads = int(_pick("numAttentionHeads", "num_attention_heads", "n_head") or 32)
    num_kv_heads = int(_pick("numKeyValueHeads", "num_key_value_heads", "num_kv_heads") or max(1, num_heads // 4))
    head_dim = int(_pick("headDim", "head_dim") or (hidden_size // max(1, num_heads)))

    raw_dtype = str(_pick("torchDtype", "torch_dtype", "dtype") or "bfloat16")
    quant_cfg = _pick("quantConfig", "quantization_config")
    quant_method = str(
        _pick("quantMethod", "quant_method")
        or (quant_cfg.get("quant_method") or quant_cfg.get("quant_algo") or quant_cfg.get("format") if isinstance(quant_cfg, dict) else "")
        or ""
    )
    weight_name = str(weight.get("name") or weight.get("path") or "")
    dtype_str = f"{raw_dtype} {quant_method} {weight_name}".strip().lower()

    # Bytes per parameter (test 4-bit / 8-bit quantization before base torch_dtype=bfloat16)
    if any(k in dtype_str for k in ("fp4", "nvfp4", "int4", "awq", "gptq", "w4a16")):
        weight_bpp = 0.55
    elif any(k in dtype_str for k in ("fp8", "float8", "int8", "w8a8")):
        weight_bpp = 1.0
    else:
        weight_bpp = 2.0

    # Estimate parameter count if not directly present
    weight_gb = (total_bytes / (1024 ** 3)) if total_bytes else total_weight_gib
    if weight_gb <= 0.1:
        m = re.search(r"(\d+(?:\.\d+)?)\s*[bB]\b", weight_name)
        params_b = float(m.group(1)) if m else 9.0
        weight_gb = round(params_b * weight_bpp, 2)
    else:
        params_b = round(weight_gb / max(0.5, weight_bpp), 2)

    # Active params (MoE vs MLA vs Hybrid vs Dense)
    num_experts = int(_pick("numExperts", "num_experts", "num_local_experts", "n_routed_experts") or 0)
    num_experts_per_tok = int(_pick("expertsPerTok", "num_experts_per_tok") or 0)
    is_moe = num_experts > 1 and num_experts_per_tok > 0

    kv_lora_rank = int(_pick("kvLoraRank", "kv_lora_rank") or 0)
    qk_rope_head_dim = int(_pick("qkRopeHeadDim", "qk_rope_head_dim") or 0)
    has_mla = bool(_pick("hasMla", "q_lora_rank") or kv_lora_rank > 0)
    if has_mla and kv_lora_rank <= 0:
        kv_lora_rank = 512
    is_mla = has_mla or kv_lora_rank > 0

    model_type_str = str(_pick("textModelType", "modelType", "model_type") or "").lower()
    has_layer_types = bool(_pick("hasLinearAttention", "layerTypes", "layer_types", "linear_num_key_heads"))
    is_hybrid = any(k in model_type_str for k in ("qwen3_5", "jamba", "mamba", "hybrid", "minimax", "bamba")) or has_layer_types
    is_multimodal = bool(_pick("hasVision", "vision_config", "visual", "audio_config") or "vl" in model_type_str)

    if is_mla and is_moe:
        arch_kind = "MoE + MLA"
    elif is_mla:
        arch_kind = "MLA"
    elif is_hybrid:
        arch_kind = "Hybrid"
    elif is_moe:
        arch_kind = "MoE"
    else:
        arch_kind = "Dense"

    if is_moe:
        active_ratio = min(1.0, max(0.08, (num_experts_per_tok / num_experts) * 1.15))
        active_params_b = round(params_b * active_ratio, 2)
        active_weight_gb = round(weight_gb * active_ratio, 2)
    else:
        active_params_b = params_b
        active_weight_gb = weight_gb

    return {
        "modelName": weight.get("name") or "未绑定权重",
        "archKind": arch_kind,
        "weightGb": round(weight_gb, 2),
        "activeWeightGb": round(active_weight_gb, 2),
        "paramsB": round(params_b, 2),
        "activeParamsB": round(active_params_b, 2),
        "isMoe": is_moe,
        "isMla": is_mla,
        "isHybrid": is_hybrid,
        "isMultimodal": is_multimodal,
        "numExperts": num_experts,
        "expertsTopK": num_experts_per_tok,
        "kvLoraRank": kv_lora_rank,
        "qkRopeHeadDim": qk_rope_head_dim,
        "numLayers": num_layers,
        "hiddenSize": hidden_size,
        "numHeads": num_heads,
        "numKvHeads": num_kv_heads,
        "headDim": head_dim,
        "weightDtype": dtype_str,
        "hasInspectedMeta": bool(total_bytes or total_weight_gib > 0 or raw_layers),
    }


def _pick_metric_num(d: dict[str, Any] | None, *keys: str) -> float | None:
    if not isinstance(d, dict):
        return None
    for k in keys:
        v = d.get(k)
        if v is not None and v != "":
            try:
                return float(v)
            except (TypeError, ValueError):
                continue
    return None


def _is_c1_scenario(sc: dict[str, Any]) -> bool:
    if not isinstance(sc, dict):
        return False
    conc = sc.get("concurrency")
    if conc is not None:
        try:
            return int(conc) == 1
        except (TypeError, ValueError):
            pass
    sid = str(sc.get("scenarioId") or sc.get("scenario_id") or "")
    title = str(sc.get("title") or "")
    if sid.lower().startswith("b1_"):
        return True
    return bool(re.search(r"(?:^|[_\s/=-])(?:b1|c1)(?!\d)", f"{sid} {title}", re.I))


def _infer_scenario_prefill_tokens_and_hit(sc: dict[str, Any] | None, fallback_sid: str = "") -> tuple[int | None, float]:
    sc = sc if isinstance(sc, dict) else {}
    in_toks = _pick_metric_num(
        sc,
        "inputTokens",
        "input_tokens",
        "promptTokens",
        "prompt_tokens",
        "systemPromptTokens",
        "system_prompt_tokens",
    )
    hit_ratio = _pick_metric_num(
        sc,
        "prefixHitRatio",
        "prefix_hit_ratio",
        "apcHitRate",
        "apc_hit_rate",
        "cacheHitRatio",
        "cache_hit_ratio",
    )
    sid = str(sc.get("scenarioId") or sc.get("scenario_id") or fallback_sid or "")
    title = str(sc.get("title") or "")
    label = f"{sid} {title}".strip()

    if in_toks is None and label:
        m_arrow = re.search(r"(\d+)\s*->\s*\d+", title) or re.search(r"(?:^|[A-Za-z]\d+_)(\d+)_(\d+)(?:$|_)", sid)
        if m_arrow:
            in_toks = float(m_arrow.group(1))
        else:
            m_k = re.search(r"(?<![A-Za-z0-9_.])(\d+(?:\.\d+)?)\s*[kK](?![A-Za-z0-9_])", label)
            if m_k:
                in_toks = float(m_k.group(1)) * 1024.0

    if hit_ratio is None and label:
        m_pct = re.search(r"(\d+(?:\.\d+)?)\s*(?:%|pct)\b", label, re.I)
        if m_pct:
            hit_ratio = float(m_pct.group(1)) / 100.0

    norm_hit = 0.0
    if hit_ratio is not None:
        norm_hit = hit_ratio / 100.0 if hit_ratio > 1.0 else hit_ratio
        norm_hit = max(0.0, min(0.99, norm_hit))

    norm_toks = int(round(in_toks)) if (in_toks is not None and in_toks > 0) else None
    return norm_toks, round(norm_hit, 4)


def extract_receipt_metrics(receipt_row: dict[str, Any] | None) -> dict[str, Any]:
    """Pull canonical single-stream TTFT / TPOT, peak throughput, and prefill token caliber from a stored receipt row."""
    if not receipt_row:
        return {}
    payload = _safe_json(receipt_row.get("payload_json"), {})
    if not isinstance(payload, dict):
        payload = {}
    fp = payload.get("fingerprint") if isinstance(payload.get("fingerprint"), dict) else {}
    pm = (payload.get("primaryMetrics") or payload.get("primary_metrics") or {}) if isinstance(payload.get("primaryMetrics") or payload.get("primary_metrics"), dict) else {}
    raw_scenarios = payload.get("scenarios") if isinstance(payload.get("scenarios"), list) else []
    scenarios = [s for s in raw_scenarios if isinstance(s, dict)]
    agent_trace = (payload.get("agentTrace") or payload.get("agent_trace") or {}) if isinstance(payload.get("agentTrace") or payload.get("agent_trace"), dict) else {}

    def _ttft(d: dict[str, Any]) -> float | None:
        return _pick_metric_num(d, "ttftP50Ms", "ttftMeanMs", "ttft_p50_ms", "ttft_mean_ms", "medianTtftMs", "median_ttft_ms", "ttftMs", "ttft_ms")

    def _tpot(d: dict[str, Any]) -> float | None:
        return _pick_metric_num(d, "tpotP50Ms", "tpotMeanMs", "tpot_p50_ms", "tpot_mean_ms", "medianTpotMs", "median_tpot_ms", "tpotMs", "tpot_ms")

    def _tps(d: dict[str, Any]) -> float | None:
        return _pick_metric_num(d, "throughputTps", "outputTps", "throughput_tps", "output_tps")

    c1_sc = next((s for s in scenarios if _is_c1_scenario(s)), None)

    # 1. Single-stream TPOT / C1 TPS: always prioritize C=1 scenario over high-concurrency queuing TPOT
    tpot_ms: float | None = None
    if c1_sc is not None and _tpot(c1_sc) is not None:
        tpot_ms = _tpot(c1_sc)
    elif _tpot(pm) is not None:
        tpot_ms = _tpot(pm)
    elif scenarios:
        for s in scenarios:
            if _tpot(s) is not None:
                tpot_ms = _tpot(s)
                break
    elif agent_trace:
        tpot_ms = _tpot(agent_trace)

    # 2. TTFT & matched TTFT scenario for same-caliber MFU calculation
    ttft_ms: float | None = None
    ttft_sc: dict[str, Any] | None = None
    pm_sid = str(pm.get("scenarioId") or pm.get("scenario_id") or "")
    pm_matched_sc = next((s for s in scenarios if pm_sid and str(s.get("scenarioId") or s.get("scenario_id") or "") == pm_sid), None)

    if c1_sc is not None and _ttft(c1_sc) is not None and (pm_matched_sc is None or not _is_c1_scenario(pm_matched_sc)):
        # If primaryMetrics points to a queued C>1 scenario (or has no matching scenario), prefer single-stream C=1 TTFT
        if _ttft(pm) is not None and pm_matched_sc is None:
            ttft_ms = _ttft(pm)
            ttft_sc = c1_sc
        else:
            ttft_ms = _ttft(c1_sc)
            ttft_sc = c1_sc
    elif _ttft(pm) is not None:
        ttft_ms = _ttft(pm)
        ttft_sc = pm_matched_sc or c1_sc or (scenarios[0] if scenarios else pm)
    elif scenarios:
        ttft_sc = next((s for s in scenarios if _ttft(s) is not None), scenarios[0])
        ttft_ms = _ttft(ttft_sc)
    elif agent_trace:
        ttft_ms = _ttft(agent_trace)
        ttft_sc = agent_trace

    ttft_in_tokens, ttft_hit_ratio = _infer_scenario_prefill_tokens_and_hit(ttft_sc, fallback_sid=pm_sid)

    # 3. Peak throughput TPS: max across primaryMetrics, all scenarios, and agentTrace
    tps_candidates: list[float] = []
    for k in ("c32OutputTps", "c32_output_tps", "throughputTps", "outputTps", "throughput_tps", "output_tps"):
        v = _pick_metric_num(pm, k)
        if v is not None and v > 0:
            tps_candidates.append(v)
    for s in scenarios:
        sv = _tps(s)
        if sv is not None and sv > 0:
            tps_candidates.append(sv)
    if agent_trace:
        for k in ("medianUserTps", "median_user_tps", "outputTps", "output_tps", "throughputTps", "throughput_tps"):
            av = _pick_metric_num(agent_trace, k)
            if av is not None and av > 0:
                tps_candidates.append(av)
    tps = max(tps_candidates) if tps_candidates else None

    apc_hit = _pick_metric_num(pm, "apcHitRate", "apc_hit_rate", "prefixHitRatio", "prefix_hit_ratio")
    if apc_hit is None and scenarios:
        hits = [
            h for h in (_pick_metric_num(s, "apcHitRate", "apc_hit_rate", "prefixHitRatio", "prefix_hit_ratio") for s in scenarios)
            if h is not None
        ]
        if hits:
            apc_hit = max(hits)

    c1_tps = round(1000.0 / tpot_ms, 1) if (tpot_ms and tpot_ms > 0) else None
    chosen_sid = (
        str((ttft_sc or {}).get("scenarioId") or (ttft_sc or {}).get("scenario_id") or "")
        or pm_sid
    )
    return {
        "receiptId": receipt_row.get("id", ""),
        "engine": receipt_row.get("engine") or payload.get("engine") or fp.get("engine") or "XEngine",
        "version": receipt_row.get("version") or payload.get("version") or fp.get("version") or "",
        "gatesPassed": receipt_row.get("gates_passed"),
        "ttftMs": round(float(ttft_ms), 1) if ttft_ms is not None else None,
        "tpotMs": round(float(tpot_ms), 2) if tpot_ms is not None else None,
        "c1Tps": c1_tps,
        "throughputTps": round(float(tps), 1) if tps is not None else None,
        "apcHitRate": round(float(apc_hit), 3) if apc_hit is not None else None,
        "ttftInputTokens": ttft_in_tokens,
        "ttftPrefixHitRatio": ttft_hit_ratio,
        "scenarioId": chosen_sid,
    }


def compute_roofline(
    machine: dict[str, Any] | None,
    weight: dict[str, Any] | None,
    charter: dict[str, Any],
    best_receipt: dict[str, Any] | None = None,
    baseline_receipt: dict[str, Any] | None = None,
    competitors: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Compute hardware roofline limits, current utilization (MBU/MFU), and approaching/expanding strategies."""
    gpu_spec, spec_exact = _detect_gpu_spec(machine)
    model_phys = dict(_extract_model_physics(weight))

    raw_sizing = charter.get("sizing_config") if charter.get("sizing_config") is not None else charter.get("sizing_config_json")
    sizing = raw_sizing if isinstance(raw_sizing, dict) else (_safe_json(raw_sizing, {}) if isinstance(raw_sizing, str) else {})
    if not isinstance(sizing, dict):
        sizing = {}

    # Apply weight_quant override from sizing_config if configured
    wq = str(sizing.get("weight_quant") or "").strip().lower()
    quant_bpp_map = {
        "fp8": 1.0,
        "float8": 1.0,
        "int8": 1.0,
        "w8a8": 1.0,
        "awq": 0.56,
        "gptq": 0.56,
        "int4": 0.56,
        "w4a16": 0.56,
        "fp4": 0.55,
        "nvfp4": 0.55,
    }
    if wq in quant_bpp_map:
        q_bpp = quant_bpp_map[wq]
        act_ratio = model_phys["activeParamsB"] / max(0.1, model_phys["paramsB"])
        q_weight_gb = round(model_phys["paramsB"] * q_bpp, 2)
        model_phys["weightGb"] = q_weight_gb
        model_phys["activeWeightGb"] = round(q_weight_gb * act_ratio, 2)
        model_phys["weightDtype"] = wq

    gpu_count = max(1, int(charter.get("target_gpu_count") or 1))
    parallel = str(charter.get("parallel_strategy") or "TP").strip().upper()

    # Resolve true TP / PP / DP sizes so single-stream bandwidth & single-request TFLOPS scale ONLY with TP
    m_tp = re.search(r"TP\s*[:=]?\s*(\d+)", parallel)
    m_dp = re.search(r"DP\s*[:=]?\s*(\d+)", parallel)
    m_pp = re.search(r"PP\s*[:=]?\s*(\d+)", parallel)
    raw_tp = sizing.get("tp_size")
    raw_dp = sizing.get("dp_size")
    raw_pp = sizing.get("pp_size")

    pp_size = max(1, min(gpu_count, int(raw_pp or (m_pp.group(1) if m_pp else 1))))
    if raw_dp or m_dp:
        dp_size = max(1, min(max(1, gpu_count // pp_size), int(raw_dp or m_dp.group(1))))
    elif parallel == "DP":
        dp_size = max(1, gpu_count // pp_size)
    elif "DP" in parallel and not (raw_tp or m_tp):
        dp_size = 2 if (gpu_count // pp_size) >= 2 else 1
    else:
        dp_size = 1

    if raw_tp or m_tp:
        tp_size = max(1, min(gpu_count, int(raw_tp or m_tp.group(1))))
        if not (raw_dp or m_dp) and "DP" in parallel:
            dp_size = max(1, gpu_count // max(1, tp_size * pp_size))
    elif parallel == "PP":
        pp_size = gpu_count
        tp_size = 1
    elif "PP" in parallel and not (raw_pp or m_pp) and (gpu_count // dp_size) >= 2:
        pp_size = 2
        tp_size = max(1, gpu_count // max(1, dp_size * pp_size))
    else:
        tp_size = max(1, gpu_count // max(1, dp_size * pp_size))

    ctx_len = max(1024, int(charter.get("target_context_len") or 32768))
    concurrency = max(1, int(charter.get("target_concurrency") or 16))
    kv_dtype = (charter.get("kv_cache_dtype") or "bf16").lower()
    kv_bytes_per_elem = 1.0 if ("fp8" in kv_dtype or "int8" in kv_dtype) else 2.0

    # Architecture-aware per-token KV cache bytes across all layers
    if model_phys.get("isMla"):
        # MLA stores compressed latent KV + RoPE key per layer
        kv_dim = max(64, model_phys["kvLoraRank"] + (model_phys["qkRopeHeadDim"] or 64))
        kv_bytes_per_token = float(model_phys["numLayers"] * kv_dim) * kv_bytes_per_elem
    elif model_phys.get("isHybrid"):
        # Hybrid (e.g. Qwen3.5 linear+full attention): ~25% full-attention KV layers
        full_attn_layers = max(1, int(round(model_phys["numLayers"] * 0.25)))
        kv_bytes_per_token = 2.0 * full_attn_layers * model_phys["numKvHeads"] * model_phys["headDim"] * kv_bytes_per_elem
    else:
        kv_bytes_per_token = 2.0 * model_phys["numLayers"] * model_phys["numKvHeads"] * model_phys["headDim"] * kv_bytes_per_elem
    kv_mb_per_1k = (kv_bytes_per_token * 1024.0) / (1024 ** 2)

    # 1. Decode Memory-Bandwidth Roofline (single stream C=1 scales ONLY with TP, never DP!)
    tp_eff = 1.0 if tp_size == 1 else (0.86 if "nvlink" in gpu_spec["interconnect"].lower() or "hccs" in gpu_spec["interconnect"].lower() else 0.74)
    total_bw_gbps = gpu_spec["bw_gbps"] * tp_size * tp_eff
    practical_bw_gbps = total_bw_gbps * 0.80  # 80% sustainable HBM/GDDR bandwidth ceiling

    # Single decode step reads active weights + ~4K-8K average active KV
    avg_kv_read_gb = (kv_bytes_per_token * min(ctx_len, 8192)) / (1024 ** 3)
    decode_read_gb = max(0.2, model_phys["activeWeightGb"] + avg_kv_read_gb)
    decode_theory_tps = round(total_bw_gbps / decode_read_gb, 1)
    decode_practical_tps = round(practical_bw_gbps / decode_read_gb, 1)
    decode_theory_tpot_ms = round(1000.0 / max(1.0, decode_theory_tps), 2)
    decode_practical_tpot_ms = round(1000.0 / max(1.0, decode_practical_tps), 2)

    # 2. Prefill Compute Roofline (single-request compute wall scales ONLY with TP)
    use_fp8_compute = "fp8" in model_phys["weightDtype"] or "float8" in model_phys["weightDtype"]
    peak_tflops_per_gpu = gpu_spec["fp8_tflops"] if use_fp8_compute else gpu_spec["bf16_tflops"]
    total_tflops = peak_tflops_per_gpu * tp_size * tp_eff
    practical_tflops = total_tflops * 0.68  # 68% sustainable MFU ceiling

    ref_prefill_tokens = min(ctx_len, 8192)
    prefill_flops_t = (2.0 * model_phys["activeParamsB"] * 1e9 * ref_prefill_tokens) / 1e12
    prefill_theory_ttft_ms = round((prefill_flops_t / max(1.0, total_tflops)) * 1000.0, 1)
    prefill_practical_ttft_ms = round((prefill_flops_t / max(1.0, practical_tflops)) * 1000.0, 1)

    # 3. Capacity Roofline (HBM active working-set wall vs External KV cached pool)
    total_vram_gb = gpu_spec["vram_gb"] * gpu_count
    replica_gpus = max(1, min(gpu_count, tp_size * pp_size))
    replicas = max(1, min(dp_size, gpu_count // replica_gpus))
    per_replica_vram_gb = gpu_spec["vram_gb"] * replica_gpus
    per_replica_kv_hbm_gb = max(0.0, per_replica_vram_gb - model_phys["weightGb"] - 2.2 * replica_gpus)
    available_kv_hbm_gb = per_replica_kv_hbm_gb * replicas

    configured_kv_pool_gb = float(charter.get("kv_pool_gb")) if charter.get("kv_pool_gb") else round(available_kv_hbm_gb * 0.9, 1)
    effective_hbm_kv_gb = min(available_kv_hbm_gb, configured_kv_pool_gb) if available_kv_hbm_gb > 0 else 0.0
    hbm_max_kv_tokens = int((effective_hbm_kv_gb * (1024 ** 3)) / max(1.0, kv_bytes_per_token))
    hbm_max_concurrency_at_ctx = round(hbm_max_kv_tokens / max(1, ctx_len), 1)
    active_max_concurrency = hbm_max_concurrency_at_ctx

    raw_offload = charter.get("offload_config") if charter.get("offload_config") is not None else charter.get("offload_config_json")
    offload = raw_offload if isinstance(raw_offload, dict) else (_safe_json(raw_offload, {}) if isinstance(raw_offload, str) else {})
    if not isinstance(offload, dict):
        offload = {}
    cpu_cfg = offload.get("cpu_ram") or {}
    disk_cfg = offload.get("local_disk") or {}
    shared_cfg = offload.get("shared_storage") or {}

    tier_gb_sum = 0.0
    tier_bws: list[float] = []
    tier_labels: list[str] = []
    if cpu_cfg.get("enabled") and float(cpu_cfg.get("quota_gb") or 0) > 0:
        tier_gb_sum += float(cpu_cfg["quota_gb"])
        tier_bws.append(40.0)
        tier_labels.append(f"CPU内存 {float(cpu_cfg['quota_gb']):.0f}GB")
    if disk_cfg.get("enabled") and float(disk_cfg.get("quota_gb") or 0) > 0:
        tier_gb_sum += float(disk_cfg["quota_gb"])
        tier_bws.append(6.0)
        tier_labels.append(f"本地磁盘 {float(disk_cfg['quota_gb']):.0f}GB")
    if shared_cfg.get("enabled") and float(shared_cfg.get("quota_gb") or 0) > 0:
        tier_gb_sum += float(shared_cfg["quota_gb"])
        tier_bws.append(float(shared_cfg.get("bw_gbps") or 25.0))
        v_lbl = "焱融存储" if shared_cfg.get("vendor") == "yanrong_yrcloudfile" else "共享存储"
        tier_labels.append(f"{v_lbl} {float(shared_cfg['quota_gb']):.0f}GB")

    ext_type = (charter.get("external_cache_type") or "none").lower()
    if tier_gb_sum > 0:
        ext_enabled = True
        ext_gb = tier_gb_sum
        ext_bw_gbps = max(tier_bws) if tier_bws else 25.0
        ext_type = " + ".join(tier_labels)
    else:
        ext_gb = float(charter.get("external_cache_gb") or 0)
        ext_bw_gbps = float(charter.get("external_cache_bw_gbps") or (25.0 if ext_type == "yanrong_yrcloudfile" else 12.0))
        ext_enabled = ext_type != "none" and ext_gb > 0
    ext_max_kv_tokens = int((ext_gb * (1024 ** 3)) / max(1.0, kv_bytes_per_token)) if ext_enabled else 0
    total_max_kv_tokens = hbm_max_kv_tokens + ext_max_kv_tokens
    ext_total_concurrency = round(total_max_kv_tokens / max(1, ctx_len), 1)

    avg_in = max(128, int(sizing.get("avg_input_tokens") or 4096))
    avg_out = max(64, int(sizing.get("avg_output_tokens") or 1024))
    active_working_tokens = min(ctx_len, max(4096, avg_in + avg_out))
    if ext_enabled:
        raw_active_offload_conc = round(hbm_max_kv_tokens / max(1, active_working_tokens), 1)
        active_with_offload_concurrency = min(ext_total_concurrency, max(active_max_concurrency, raw_active_offload_conc))
        total_online_max_concurrency = active_with_offload_concurrency
    else:
        active_with_offload_concurrency = active_max_concurrency
        total_online_max_concurrency = active_max_concurrency

    # If APC hits external cache (e.g. Yanrong YRCloudFile), 8K KV load time = KV_GB / ext_bw_gbps
    ref_kv_gb = (kv_bytes_per_token * ref_prefill_tokens) / (1024 ** 3)
    ext_apc_load_ttft_ms = round((ref_kv_gb / max(0.5, ext_bw_gbps)) * 1000.0 + 18.0, 1) if ext_enabled else None

    # 4. Compare against actual best receipt & compute same-caliber MBU / MFU
    cur_m = extract_receipt_metrics(best_receipt or baseline_receipt)
    base_m = extract_receipt_metrics(baseline_receipt)
    mbu_pct = None
    mfu_pct = None
    if cur_m.get("c1Tps") and decode_theory_tps > 0:
        mbu_pct = round(min(100.0, (cur_m["c1Tps"] / decode_theory_tps) * 100.0), 1)
    if cur_m.get("ttftMs") and cur_m["ttftMs"] > 0 and total_tflops > 0:
        measured_in_toks = cur_m.get("ttftInputTokens") or 0
        measured_hit = float(cur_m.get("ttftPrefixHitRatio") or 0.0)
        if measured_in_toks > 0:
            eff_prefill_toks = max(64.0, float(measured_in_toks) * (1.0 - min(0.95, max(0.0, measured_hit))))
            caliber_flops_t = (2.0 * model_phys["activeParamsB"] * 1e9 * eff_prefill_toks) / 1e12
            caliber_theory_ttft_ms = (caliber_flops_t / max(1.0, total_tflops)) * 1000.0
        else:
            caliber_theory_ttft_ms = prefill_theory_ttft_ms
        if caliber_theory_ttft_ms > 0:
            mfu_pct = round(min(100.0, (caliber_theory_ttft_ms / cur_m["ttftMs"]) * 100.0), 1)

    # 5. Dynamic Engineering Recommendations: Approaching vs Expanding vs Beating Competitors
    approaching_tips: list[str] = []
    expanding_tips: list[str] = []
    competitor_tips: list[str] = []

    if available_kv_hbm_gb < 2.0:
        approaching_tips.append(
            f"显存紧张：当前 {gpu_count}×{gpu_spec['label']} 总显存 {total_vram_gb:.0f}GB，模型权重占 {model_phys['weightGb']:.1f}GB，剩余 KV 空间不足 2GB，建议增加卡数（TP）或采用 FP8/INT4 权重量化。"
        )
    if mbu_pct is None:
        approaching_tips.append("尚未采集 XEngine 实测基线：建议先执行「首次校验与部署立基线」，锁定当前 MBU（显存带宽利用率）与 MFU（算力利用率）。")
    elif mbu_pct < 55.0:
        approaching_tips.append(
            f"Decode 带宽利用率（MBU≈{mbu_pct}%）偏低，距离实用上限（~80%，{decode_practical_tpot_ms}ms TPOT）空间较大：优先检查 L1 CUDA Graph / Host 调度气泡，再推进 L3 Decode Kernel 融合。"
        )
    elif mbu_pct < 75.0:
        approaching_tips.append(
            f"Decode MBU≈{mbu_pct}% 处于中上区间：通过 L3 定制算子（如 SM120 GEMV / RMSNorm+RoPE 融合）与通信重叠可进一步逼近 {decode_practical_tpot_ms}ms 实用极限。"
        )
    else:
        approaching_tips.append(
            f"Decode MBU≈{mbu_pct}% 已逼近单卡显存带宽天花板（{decode_practical_tpot_ms}ms）：纯算子抠优收益递减，建议转向下方「扩展物理极限」方案。"
        )

    if mfu_pct is not None and mfu_pct < 45.0:
        approaching_tips.append(
            f"Prefill 算力利用率（MFU≈{mfu_pct}%）仍有提升空间：优先调整 L1 Chunked Prefill 步长与 FlashAttention Tile 配置。"
        )

    # Expanding ceiling tips
    if ext_enabled:
        expanding_tips.append(
            f"已启用外置 KV Cache 池（{ext_type} · {ext_gb:.0f}GB @ {ext_bw_gbps:.1f}GB/s）：总缓存池扩展至 {total_max_kv_tokens // 1000}K tokens（跨会话可缓存 {ext_total_concurrency:.1f} 路 {ctx_len // 1024}K 上下文，受 HBM 活跃工作集约束单步在线并发上限 {total_online_max_concurrency:.1f} 路）；APC 命中时 {ref_prefill_tokens // 1024}K Prefill 理论 TTFT 可压低至 ~{ext_apc_load_ttft_ms}ms。"
        )
    elif hbm_max_concurrency_at_ctx < concurrency:
        expanding_tips.append(
            f"纯 HBM 仅支持约 {hbm_max_concurrency_at_ctx:.1f} 路 {ctx_len // 1024}K 并发（低于目标 {concurrency} 路）：强烈建议接入 L2「焱融存储 YRCloudFile 外置 KV Cache 池」或启用 FP8 KV 量化，成倍扩展上下文容量墙。"
        )
    if kv_bytes_per_elem >= 2.0:
        expanding_tips.append("当前 KV Cache 为 BF16/FP16：开启 L2 FP8/INT8 KV 量化可直接将 HBM KV 容量翻倍，并将长上下文 Decode 访存减半。")
    expanding_tips.append(
        "若单流 Decode 已逼近带宽墙（MBU > 75%），可通过 L4 投机解码（Speculative Decoding / MTP）把单步访存摊薄到多 token，突破单流理论 TPOT 上限。"
    )

    # Competitor / tester report gap analysis
    for comp in (competitors or []):
        cname = comp.get("engine") or comp.get("title") or "外部基线"
        c_tpot = comp.get("tpot_ms")
        c_ttft = comp.get("ttft_ms")
        c_tps = comp.get("throughput_tps")
        gaps = []
        if c_tpot and cur_m.get("tpotMs"):
            diff = ((cur_m["tpotMs"] - float(c_tpot)) / float(c_tpot)) * 100.0
            gaps.append(f"TPOT {'落后' if diff > 0 else '领先'} {abs(diff):.1f}%（当前 {cur_m['tpotMs']}ms vs {c_tpot}ms）")
        if c_ttft and cur_m.get("ttftMs"):
            diff = ((cur_m["ttftMs"] - float(c_ttft)) / float(c_ttft)) * 100.0
            gaps.append(f"TTFT {'落后' if diff > 0 else '领先'} {abs(diff):.1f}%（当前 {cur_m['ttftMs']}ms vs {c_ttft}ms）")
        if c_tps and cur_m.get("throughputTps"):
            diff = ((cur_m["throughputTps"] - float(c_tps)) / float(c_tps)) * 100.0
            gaps.append(f"吞吐 {'领先' if diff >= 0 else '落后'} {abs(diff):.1f}%（当前 {cur_m['throughputTps']} vs {c_tps} tok/s）")
        if gaps:
            competitor_tips.append(f"对标 [{cname}]：{'；'.join(gaps)}。")
        else:
            competitor_tips.append(f"已登记对标 [{cname}]（目标 TTFT={c_ttft or '—'}ms / TPOT={c_tpot or '—'}ms / 吞吐={c_tps or '—'} tok/s），跑完首次基线即可自动计算差距。")

    # SLO compliance checklist against current best receipt
    slo_checks = []
    if charter.get("slo_ttft_ms"):
        target = float(charter["slo_ttft_ms"])
        val = cur_m.get("ttftMs")
        slo_checks.append({"key": "TTFT SLO", "target": f"≤ {target:.0f} ms", "actual": f"{val} ms" if val is not None else "待测", "passed": (val <= target) if val is not None else None})
    if charter.get("slo_tpot_ms"):
        target = float(charter["slo_tpot_ms"])
        val = cur_m.get("tpotMs")
        slo_checks.append({"key": "TPOT SLO", "target": f"≤ {target:.1f} ms", "actual": f"{val} ms" if val is not None else "待测", "passed": (val <= target) if val is not None else None})
    if charter.get("slo_throughput_tps"):
        target = float(charter["slo_throughput_tps"])
        val = cur_m.get("throughputTps")
        slo_checks.append({"key": "吞吐 SLO", "target": f"≥ {target:.0f} tok/s", "actual": f"{val} tok/s" if val is not None else "待测", "passed": (val >= target) if val is not None else None})

    return {
        "hardware": {
            "label": gpu_spec["label"],
            "specExact": spec_exact,
            "gpuCount": gpu_count,
            "tpSize": tp_size,
            "ppSize": pp_size,
            "dpSize": dp_size,
            "parallelStrategy": parallel,
            "vramPerGpuGb": gpu_spec["vram_gb"],
            "totalVramGb": round(total_vram_gb, 1),
            "effectiveBwGbps": round(total_bw_gbps, 1),
            "effectiveTflops": round(total_tflops, 1),
            "interconnect": gpu_spec["interconnect"],
        },
        "model": model_phys,
        "decodeRoofline": {
            "theoryTps": decode_theory_tps,
            "practicalTps": decode_practical_tps,
            "theoryTpotMs": decode_theory_tpot_ms,
            "practicalTpotMs": decode_practical_tpot_ms,
            "currentTpotMs": cur_m.get("tpotMs"),
            "currentC1Tps": cur_m.get("c1Tps"),
            "mbuPct": mbu_pct,
        },
        "prefillRoofline": {
            "refTokens": ref_prefill_tokens,
            "theoryTtftMs": prefill_theory_ttft_ms,
            "practicalTtftMs": prefill_practical_ttft_ms,
            "currentTtftMs": cur_m.get("ttftMs"),
            "mfuPct": mfu_pct,
        },
        "capacityRoofline": {
            "kvMbPer1kTokens": round(kv_mb_per_1k, 2),
            "availableHbmKvGb": round(available_kv_hbm_gb, 1),
            "configuredKvPoolGb": round(effective_hbm_kv_gb, 1),
            "hbmMaxKvTokens": hbm_max_kv_tokens,
            "hbmMaxConcurrency": hbm_max_concurrency_at_ctx,
            "activeMaxConcurrency": active_max_concurrency,
            "activeWorkingTokens": active_working_tokens,
            "targetContextLen": ctx_len,
            "targetConcurrency": concurrency,
            "externalCacheEnabled": ext_enabled,
            "externalCacheType": ext_type,
            "externalCacheGb": ext_gb,
            "externalCacheBwGbps": ext_bw_gbps if ext_enabled else 0,
            "totalMaxKvTokens": total_max_kv_tokens,
            "totalMaxConcurrency": total_online_max_concurrency,
            "cachedPoolConcurrency": ext_total_concurrency,
            "externalApcTtftMs": ext_apc_load_ttft_ms,
        },
        "currentMetrics": cur_m,
        "baselineMetrics": base_m,
        "sloChecks": slo_checks,
        "recommendations": {
            "approaching": approaching_tips,
            "expanding": expanding_tips,
            "competitor": competitor_tips,
        },
    }


def parse_tester_report_text(raw_text: str) -> dict[str, Any]:
    """Best-effort extraction of metrics from a tester-provided report (Evalith JSON or free-form Markdown/text)."""
    txt = (raw_text or "").strip()
    out: dict[str, Any] = {}
    if not txt:
        return out

    # Try JSON first (e.g., Evalith ReceiptV1 or XForge camelCase receipt JSON)
    if txt.startswith("{"):
        try:
            obj = json.loads(txt)
            if isinstance(obj, dict):
                fp = obj.get("fingerprint") if isinstance(obj.get("fingerprint"), dict) else {}
                eng = obj.get("engine") or fp.get("engine")
                if eng:
                    out["engine"] = str(eng)

                pm = (obj.get("primaryMetrics") or obj.get("primary_metrics") or {}) if isinstance(obj.get("primaryMetrics") or obj.get("primary_metrics"), dict) else {}
                raw_sc = obj.get("scenarios") if isinstance(obj.get("scenarios"), list) else []
                sc = [s for s in raw_sc if isinstance(s, dict)]
                at = (obj.get("agentTrace") or obj.get("agent_trace") or {}) if isinstance(obj.get("agentTrace") or obj.get("agent_trace"), dict) else {}

                c1 = next((s for s in sc if _is_c1_scenario(s)), sc[0] if sc else None)
                ttft_v = (
                    _pick_metric_num(c1, "ttft_p50_ms", "ttft_mean_ms", "ttftP50Ms", "ttftMeanMs", "ttft_ms", "ttftMs")
                    if c1 is not None
                    else None
                )
                if ttft_v is None:
                    ttft_v = (
                        _pick_metric_num(pm, "ttftP50Ms", "ttftMeanMs", "ttft_p50_ms", "ttft_mean_ms", "ttftMs", "ttft_ms")
                        or _pick_metric_num(at, "ttftP50Ms", "ttftMeanMs", "ttft_p50_ms", "ttft_mean_ms", "medianTtftMs", "median_ttft_ms")
                    )
                if ttft_v is not None:
                    out["ttft_ms"] = round(ttft_v, 1)

                tpot_v = (
                    _pick_metric_num(c1, "tpot_p50_ms", "tpot_mean_ms", "tpotP50Ms", "tpotMeanMs", "tpot_ms", "tpotMs")
                    if c1 is not None
                    else None
                )
                if tpot_v is None:
                    tpot_v = (
                        _pick_metric_num(pm, "tpotP50Ms", "tpotMeanMs", "tpot_p50_ms", "tpot_mean_ms", "tpotMs", "tpot_ms")
                        or _pick_metric_num(at, "tpotP50Ms", "tpotMeanMs", "tpot_p50_ms", "tpot_mean_ms", "medianTpotMs", "median_tpot_ms")
                    )
                if tpot_v is not None:
                    out["tpot_ms"] = round(tpot_v, 2)

                tps_vals: list[float] = []
                for k in ("c32OutputTps", "c32_output_tps", "throughputTps", "outputTps", "throughput_tps", "output_tps"):
                    pv = _pick_metric_num(pm, k)
                    if pv is not None and pv > 0:
                        tps_vals.append(pv)
                for s in sc:
                    sv = _pick_metric_num(s, "throughput_tps", "output_tps", "throughputTps", "outputTps")
                    if sv is not None and sv > 0:
                        tps_vals.append(sv)
                for k in ("medianUserTps", "median_user_tps", "outputTps", "output_tps", "throughputTps", "throughput_tps"):
                    av = _pick_metric_num(at, k)
                    if av is not None and av > 0:
                        tps_vals.append(av)
                if tps_vals:
                    out["throughput_tps"] = round(max(tps_vals), 1)

                ctx_v = _pick_metric_num(fp, "max_model_len", "maxModelLen") or _pick_metric_num(obj, "context_len", "max_model_len")
                if ctx_v is not None and ctx_v > 0:
                    out["context_len"] = int(ctx_v)
                conc_vals = [int(c) for c in (_pick_metric_num(s, "concurrency") for s in sc) if c is not None and c > 0]
                if conc_vals:
                    out["concurrency"] = max(conc_vals)
                return out
        except Exception:
            pass

    # Regex extraction from free-form Markdown / CSV / QA report
    # Explicitly skip P50/P90/P95/P99/Mean/Avg/平均/中位数 statistical modifiers before matching value
    stat_mod = r"(?:[\s_-]*[\(/\[（]?\s*(?:p\d{2}|mean|avg|median|中位数|均值|平均)\s*[\)/\]）]?)?"
    m_ttft = re.search(rf"ttft{stat_mod}[^\d\n]{{0,16}}(\d+(?:\.\d+)?)\s*(ms|s)\b", txt, re.I)
    if m_ttft:
        v = float(m_ttft.group(1))
        out["ttft_ms"] = round(v * 1000.0 if m_ttft.group(2).lower() == "s" else v, 1)
    else:
        m_ttft_col = re.search(rf"ttft{stat_mod}\s*\(ms\)\s*[:=|]\s*(\d+(?:\.\d+)?)", txt, re.I)
        if m_ttft_col:
            out["ttft_ms"] = round(float(m_ttft_col.group(1)), 1)

    m_tpot = re.search(rf"tpot{stat_mod}[^\d\n]{{0,16}}(\d+(?:\.\d+)?)\s*(ms|s)\b", txt, re.I)
    if m_tpot:
        v = float(m_tpot.group(1))
        out["tpot_ms"] = round(v * 1000.0 if m_tpot.group(2).lower() == "s" else v, 2)
    else:
        m_tpot_col = re.search(rf"tpot{stat_mod}\s*\(ms\)\s*[:=|]\s*(\d+(?:\.\d+)?)", txt, re.I)
        if m_tpot_col:
            out["tpot_ms"] = round(float(m_tpot_col.group(1)), 2)

    m_tps = re.search(r"(?:throughput|吞吐|tps|tok/s|tokens/s)[^\d\n]{0,20}(\d+(?:\.\d+)?)", txt, re.I)
    if not m_tps:
        m_tps = re.search(r"(\d+(?:\.\d+)?)\s*(?:tok/s|tokens/s|tps)\b", txt, re.I)
    if m_tps:
        out["throughput_tps"] = round(float(m_tps.group(1)), 1)

    m_ctx = (
        re.search(r"(?<![A-Za-z0-9_.])(\d+)\s*([kK])\s*(?:context|上下文|ctx|prompt|seq)", txt, re.I)
        or re.search(r"(?:context|上下文|ctx|prompt|max_model_len)[^\d\n]{0,16}(\d+)\s*([kK])?(?![A-Za-z0-9_])", txt, re.I)
        or re.search(r"(?<![A-Za-z0-9_.])(\d+)\s*([kK])(?![A-Za-z0-9_])(?!\s*(?:tok/s|tokens/s|tps|/s))", txt)
    )
    if m_ctx:
        v = int(m_ctx.group(1))
        out["context_len"] = v * 1024 if (m_ctx.group(2) or v <= 512) else v

    m_conc = re.search(r"(?:concurrency|并发|(?<![A-Za-z])c\s*=)\s*[:=]?\s*(\d+)", txt, re.I)
    if m_conc:
        out["concurrency"] = int(m_conc.group(1))

    for eng in ("vLLM", "SGLang", "TensorRT-LLM", "TRT-LLM", "XEngine", "LMDeploy"):
        if eng.lower() in txt.lower():
            out["engine"] = eng
            break

    return out
