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
    probe = _safe_json(machine.get("last_probe_json"), {})
    gpus = probe.get("gpus") if isinstance(probe, dict) else []
    gpu_names = " ".join(str(g.get("name") or "") for g in (gpus or []) if isinstance(g, dict))
    haystack = f"{gpu_names} {machine.get('hardware_summary') or ''} {machine.get('backend') or ''}".lower()

    probed_vram_gb = None
    if gpus and isinstance(gpus[0], dict):
        mem_mib = gpus[0].get("memory_total_mib") or gpus[0].get("memoryTotalMib")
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
    meta = _safe_json(weight.get("metadata_json"), {})
    cfg = meta.get("config") if isinstance(meta.get("config"), dict) else meta

    # Weight bytes on disk (most accurate for actual memory footprint)
    total_bytes = meta.get("total_size_bytes") or meta.get("totalSizeBytes") or 0
    if not total_bytes and meta.get("total_size_gb"):
        total_bytes = int(float(meta["total_size_gb"]) * (1024 ** 3))

    # Architecture dimensions
    num_layers = int(cfg.get("num_hidden_layers") or cfg.get("n_layer") or 36)
    hidden_size = int(cfg.get("hidden_size") or cfg.get("n_embd") or 4096)
    num_heads = int(cfg.get("num_attention_heads") or cfg.get("n_head") or 32)
    num_kv_heads = int(cfg.get("num_key_value_heads") or cfg.get("num_kv_heads") or max(1, num_heads // 4))
    head_dim = int(cfg.get("head_dim") or (hidden_size // max(1, num_heads)))
    dtype_str = str(cfg.get("torch_dtype") or meta.get("dtype") or "bfloat16").lower()

    # Bytes per parameter
    if "fp8" in dtype_str or "float8" in dtype_str or "int8" in dtype_str:
        weight_bpp = 1.0
    elif "int4" in dtype_str or "awq" in dtype_str or "gptq" in dtype_str or "fp4" in dtype_str:
        weight_bpp = 0.55
    else:
        weight_bpp = 2.0

    # Estimate parameter count if not directly present
    weight_gb = (total_bytes / (1024 ** 3)) if total_bytes else 0.0
    if weight_gb <= 0.1:
        # Try parsing "9B", "32B", "72B", "671B" from name
        m = re.search(r"(\d+(?:\.\d+)?)\s*[bB]\b", str(weight.get("name") or ""))
        params_b = float(m.group(1)) if m else 9.0
        weight_gb = round(params_b * weight_bpp, 2)
    else:
        params_b = round(weight_gb / max(0.5, weight_bpp), 2)

    # Active params (MoE vs MLA vs Hybrid vs Dense)
    num_experts = int(cfg.get("num_local_experts") or cfg.get("n_routed_experts") or 0)
    num_experts_per_tok = int(cfg.get("num_experts_per_tok") or 0)
    is_moe = num_experts > 1 and num_experts_per_tok > 0
    kv_lora_rank = int(cfg.get("kv_lora_rank") or 0)
    qk_rope_head_dim = int(cfg.get("qk_rope_head_dim") or 0)
    is_mla = kv_lora_rank > 0
    model_type_str = str(cfg.get("model_type") or meta.get("modelType") or "").lower()
    is_hybrid = any(k in model_type_str for k in ("qwen3_5", "jamba", "mamba", "hybrid", "minimax", "bamba")) or bool(cfg.get("layer_types"))
    is_multimodal = bool(cfg.get("vision_config") or cfg.get("audio_config") or "vl" in model_type_str)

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
        "hasInspectedMeta": bool(total_bytes or cfg.get("num_hidden_layers")),
    }


def extract_receipt_metrics(receipt_row: dict[str, Any] | None) -> dict[str, Any]:
    """Pull canonical TTFT / TPOT / throughput / APC metrics from a stored receipt row."""
    if not receipt_row:
        return {}
    payload = _safe_json(receipt_row.get("payload_json"), {})
    pm = payload.get("primaryMetrics") or {}
    scenarios = payload.get("scenarios") or []

    ttft_ms = pm.get("ttftP50Ms") if pm.get("ttftP50Ms") is not None else pm.get("ttftMeanMs")
    tpot_ms = pm.get("tpotP50Ms") if pm.get("tpotP50Ms") is not None else pm.get("tpotMeanMs")
    tps = (
        pm.get("throughputTps")
        if pm.get("throughputTps") is not None
        else (pm.get("c32OutputTps") if pm.get("c32OutputTps") is not None else pm.get("outputTps"))
    )
    apc_hit = pm.get("apcHitRate")

    if scenarios:
        # Also locate C1 decode and highest-throughput scenario
        c1 = next((s for s in scenarios if s.get("concurrency") == 1 or "c1" in str(s.get("scenarioId") or "").lower()), scenarios[0])
        if tpot_ms is None:
            tpot_ms = c1.get("tpotP50Ms") if c1.get("tpotP50Ms") is not None else c1.get("tpotMeanMs")
        if ttft_ms is None:
            ttft_ms = c1.get("ttftP50Ms") if c1.get("ttftP50Ms") is not None else c1.get("ttftMeanMs")
        if tps is None:
            tps = max(
                ((s.get("throughputTps") if s.get("throughputTps") is not None else (s.get("outputTps") or 0)) for s in scenarios),
                default=None,
            ) or None
        if apc_hit is None:
            hits = [s.get("apcHitRate") for s in scenarios if s.get("apcHitRate") is not None]
            if hits:
                apc_hit = max(hits)

    c1_tps = round(1000.0 / tpot_ms, 1) if (tpot_ms and tpot_ms > 0) else None
    return {
        "receiptId": receipt_row.get("id", ""),
        "engine": receipt_row.get("engine") or payload.get("engine") or "XEngine",
        "version": receipt_row.get("version") or payload.get("version") or "",
        "gatesPassed": receipt_row.get("gates_passed"),
        "ttftMs": round(float(ttft_ms), 1) if ttft_ms is not None else None,
        "tpotMs": round(float(tpot_ms), 2) if tpot_ms is not None else None,
        "c1Tps": c1_tps,
        "throughputTps": round(float(tps), 1) if tps is not None else None,
        "apcHitRate": round(float(apc_hit), 3) if apc_hit is not None else None,
        "scenarioId": pm.get("scenarioId") or "",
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
    model_phys = _extract_model_physics(weight)

    gpu_count = max(1, int(charter.get("target_gpu_count") or 1))
    parallel = (charter.get("parallel_strategy") or "TP").upper()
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

    # 1. Decode Memory-Bandwidth Roofline (single stream C=1)
    # Effective bandwidth scales with TP count, discounted by AllReduce / interconnect overhead
    tp_eff = 1.0 if gpu_count == 1 else (0.86 if "nvlink" in gpu_spec["interconnect"].lower() or "hccs" in gpu_spec["interconnect"].lower() else 0.74)
    total_bw_gbps = gpu_spec["bw_gbps"] * gpu_count * tp_eff
    practical_bw_gbps = total_bw_gbps * 0.80  # 80% sustainable HBM/GDDR bandwidth ceiling

    # Single decode step reads active weights + ~4K average active KV
    avg_kv_read_gb = (kv_bytes_per_token * min(ctx_len, 8192)) / (1024 ** 3)
    decode_read_gb = max(0.2, model_phys["activeWeightGb"] + avg_kv_read_gb)
    decode_theory_tps = round(total_bw_gbps / decode_read_gb, 1)
    decode_practical_tps = round(practical_bw_gbps / decode_read_gb, 1)
    decode_theory_tpot_ms = round(1000.0 / max(1.0, decode_theory_tps), 2)
    decode_practical_tpot_ms = round(1000.0 / max(1.0, decode_practical_tps), 2)

    # 2. Prefill Compute Roofline (8K reference prompt & target context)
    use_fp8_compute = "fp8" in model_phys["weightDtype"]
    peak_tflops_per_gpu = gpu_spec["fp8_tflops"] if use_fp8_compute else gpu_spec["bf16_tflops"]
    total_tflops = peak_tflops_per_gpu * gpu_count * tp_eff
    practical_tflops = total_tflops * 0.68  # 68% sustainable MFU ceiling

    ref_prefill_tokens = min(ctx_len, 8192)
    prefill_flops_t = (2.0 * model_phys["activeParamsB"] * 1e9 * ref_prefill_tokens) / 1e12
    prefill_theory_ttft_ms = round((prefill_flops_t / max(1.0, total_tflops)) * 1000.0, 1)
    prefill_practical_ttft_ms = round((prefill_flops_t / max(1.0, practical_tflops)) * 1000.0, 1)

    # 3. Capacity Roofline (HBM-only vs External KV Cache e.g. Yanrong YRCloudFile)
    total_vram_gb = gpu_spec["vram_gb"] * gpu_count
    runtime_overhead_gb = 2.2 * gpu_count
    available_kv_hbm_gb = max(0.0, total_vram_gb - model_phys["weightGb"] - runtime_overhead_gb)
    configured_kv_pool_gb = float(charter.get("kv_pool_gb")) if charter.get("kv_pool_gb") else round(available_kv_hbm_gb * 0.9, 1)
    effective_hbm_kv_gb = min(available_kv_hbm_gb, configured_kv_pool_gb) if available_kv_hbm_gb > 0 else 0.0
    hbm_max_kv_tokens = int((effective_hbm_kv_gb * (1024 ** 3)) / max(1.0, kv_bytes_per_token))
    hbm_max_concurrency_at_ctx = round(hbm_max_kv_tokens / max(1, ctx_len), 1)

    offload = charter.get("offload_config") if isinstance(charter.get("offload_config"), dict) else {}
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
    # If APC hits external cache (e.g. Yanrong YRCloudFile), 8K KV load time = KV_GB / ext_bw_gbps
    ref_kv_gb = (kv_bytes_per_token * ref_prefill_tokens) / (1024 ** 3)
    ext_apc_load_ttft_ms = round((ref_kv_gb / max(0.5, ext_bw_gbps)) * 1000.0 + 18.0, 1) if ext_enabled else None

    # 4. Compare against actual best receipt & compute MBU / MFU
    cur_m = extract_receipt_metrics(best_receipt or baseline_receipt)
    base_m = extract_receipt_metrics(baseline_receipt)
    mbu_pct = None
    mfu_pct = None
    if cur_m.get("c1Tps") and decode_theory_tps > 0:
        mbu_pct = round(min(100.0, (cur_m["c1Tps"] / decode_theory_tps) * 100.0), 1)
    if cur_m.get("ttftMs") and prefill_theory_ttft_ms > 0:
        mfu_pct = round(min(100.0, (prefill_theory_ttft_ms / cur_m["ttftMs"]) * 100.0), 1)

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
            f"已启用外置 KV Cache 池（{ext_type} · {ext_gb:.0f}GB @ {ext_bw_gbps:.1f}GB/s）：有效 KV 容量扩展至 {total_max_kv_tokens // 1000}K tokens（支持 {ext_total_concurrency:.1f}×{ctx_len // 1024}K 并发）；APC 命中时 {ref_prefill_tokens // 1024}K Prefill 理论 TTFT 可压低至 ~{ext_apc_load_ttft_ms}ms。"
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
            "targetContextLen": ctx_len,
            "targetConcurrency": concurrency,
            "externalCacheEnabled": ext_enabled,
            "externalCacheType": ext_type,
            "externalCacheGb": ext_gb,
            "externalCacheBwGbps": ext_bw_gbps if ext_enabled else 0,
            "totalMaxKvTokens": total_max_kv_tokens,
            "totalMaxConcurrency": ext_total_concurrency,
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

    # Try JSON first (e.g., Evalith ReceiptV1 or benchmark JSON)
    if txt.startswith("{"):
        try:
            obj = json.loads(txt)
            if isinstance(obj, dict):
                if obj.get("engine"):
                    out["engine"] = str(obj["engine"])
                sc = obj.get("scenarios") or []
                if isinstance(sc, list) and sc:
                    first = sc[0]
                    if first.get("ttft_p50_ms") is not None:
                        out["ttft_ms"] = float(first["ttft_p50_ms"])
                    if first.get("tpot_p50_ms") is not None:
                        out["tpot_ms"] = float(first["tpot_p50_ms"])
                    tps_vals = [float(s.get("throughput_tps") or s.get("output_tps") or 0) for s in sc]
                    if max(tps_vals, default=0) > 0:
                        out["throughput_tps"] = round(max(tps_vals), 1)
                return out
        except Exception:
            pass

    # Regex extraction from free-form Markdown / CSV / QA report
    m_ttft = re.search(r"ttft[^\d]{0,20}(\d+(?:\.\d+)?)\s*(ms|s)\b", txt, re.I)
    if m_ttft:
        v = float(m_ttft.group(1))
        out["ttft_ms"] = round(v * 1000.0 if m_ttft.group(2).lower() == "s" else v, 1)

    m_tpot = re.search(r"tpot[^\d]{0,20}(\d+(?:\.\d+)?)\s*(ms|s)\b", txt, re.I)
    if m_tpot:
        v = float(m_tpot.group(1))
        out["tpot_ms"] = round(v * 1000.0 if m_tpot.group(2).lower() == "s" else v, 2)

    m_tps = re.search(r"(?:throughput|吞吐|tps|tok/s|tokens/s)[^\d]{0,20}(\d+(?:\.\d+)?)", txt, re.I)
    if m_tps:
        out["throughput_tps"] = round(float(m_tps.group(1)), 1)

    m_ctx = (
        re.search(r"(\d+)\s*(k)\s*(?:context|上下文|ctx|prompt)", txt, re.I)
        or re.search(r"(?:context|上下文|ctx|prompt)[^\d]{0,16}(\d+)\s*(k)?\b", txt, re.I)
    )
    if m_ctx:
        v = int(m_ctx.group(1))
        out["context_len"] = v * 1024 if (m_ctx.group(2) or v <= 512) else v

    m_conc = re.search(r"(?:concurrency|并发|c=)\s*[:=]?\s*(\d+)", txt, re.I)
    if m_conc:
        out["concurrency"] = int(m_conc.group(1))

    for eng in ("vLLM", "SGLang", "TensorRT-LLM", "TRT-LLM", "XEngine", "LMDeploy"):
        if eng.lower() in txt.lower():
            out["engine"] = eng
            break

    return out
