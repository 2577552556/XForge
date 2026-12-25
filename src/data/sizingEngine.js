// Real-time LLM Inference Deployment Sizing & Optimization Engine
// Complete 6-term GPU memory model:
//   M_GPU = M_weights + M_KV_active + M_activation + M_workspace + M_communication + M_overhead
// Architecture-aware: Dense / MoE / MLA / Hybrid; separates GPU active KV from CPU / Disk / Shared external KV tiers.

const GPU_SPEC_TABLE = [
  { match: '5090', label: 'RTX 5090 (SM120)', vramGb: 32, bwGbps: 1792, bf16Tflops: 209.5, fp8Tflops: 419, interconnect: 'PCIe 5.0' },
  { match: '4090', label: 'RTX 4090 (SM89)', vramGb: 24, bwGbps: 1008, bf16Tflops: 165.2, fp8Tflops: 330.3, interconnect: 'PCIe 4.0' },
  { match: 'h200', label: 'H200 SXM', vramGb: 141, bwGbps: 4800, bf16Tflops: 989, fp8Tflops: 1979, interconnect: 'NVLink 4.0' },
  { match: 'h100', label: 'H100 SXM', vramGb: 80, bwGbps: 3350, bf16Tflops: 989, fp8Tflops: 1979, interconnect: 'NVLink 4.0' },
  { match: 'h20', label: 'H20', vramGb: 96, bwGbps: 4000, bf16Tflops: 148, fp8Tflops: 296, interconnect: 'NVLink' },
  { match: 'a100', label: 'A100 80GB', vramGb: 80, bwGbps: 2039, bf16Tflops: 312, fp8Tflops: 312, interconnect: 'NVLink 3.0' },
  { match: 'a800', label: 'A800 80GB', vramGb: 80, bwGbps: 2039, bf16Tflops: 312, fp8Tflops: 312, interconnect: 'NVLink' },
  { match: 'l40s', label: 'L40S', vramGb: 48, bwGbps: 864, bf16Tflops: 362, fp8Tflops: 733, interconnect: 'PCIe 4.0' },
  { match: '950pr', label: 'Ascend 950PR', vramGb: 128, bwGbps: 3200, bf16Tflops: 512, fp8Tflops: 1024, interconnect: 'HCCS' },
  { match: '910b', label: 'Ascend 910B', vramGb: 64, bwGbps: 1600, bf16Tflops: 320, fp8Tflops: 320, interconnect: 'HCCS' },
  { match: 'dcu', label: 'Hygon DCU', vramGb: 64, bwGbps: 1600, bf16Tflops: 240, fp8Tflops: 480, interconnect: 'PCIe / xLink' },
  { match: 'ppu', label: 'PPU (SAIL)', vramGb: 96, bwGbps: 2400, bf16Tflops: 320, fp8Tflops: 640, interconnect: 'High-Speed Fabric' },
];

export function defaultSizingConfig(existing = null) {
  const s = existing?.sizing_config || {};
  return {
    // All optional dimensions default to null (unset = free to optimize)
    avg_input_tokens: s.avg_input_tokens ?? null,
    max_input_tokens: s.max_input_tokens ?? null,
    avg_output_tokens: s.avg_output_tokens ?? null,
    max_output_tokens: s.max_output_tokens ?? null,
    target_qps: s.target_qps ?? null,
    prefix_cache_hit_rate: s.prefix_cache_hit_rate ?? null,
    weight_precision: s.weight_precision ?? null,
    weight_quant: s.weight_quant ?? null,
    quant_granularity: s.quant_granularity ?? null,
    activation_dtype: s.activation_dtype ?? null,
    tp_size: s.tp_size ?? null,
    pp_size: s.pp_size ?? null,
    dp_size: s.dp_size ?? null,
    ep_size: s.ep_size ?? null,
    cp_size: s.cp_size ?? null,
    replicas: s.replicas ?? null,
    multi_node: s.multi_node ?? null,
    attention_backend: s.attention_backend ?? null,
    enable_cuda_graph: s.enable_cuda_graph ?? null,
    enable_chunked_prefill: s.enable_chunked_prefill ?? null,
    enable_continuous_batching: s.enable_continuous_batching ?? null,
    enable_prefix_caching: s.enable_prefix_caching ?? null,
    external_kv_backend: s.external_kv_backend ?? null,
    kv_migration_policy: s.kv_migration_policy ?? null,
    kv_block_size: s.kv_block_size ?? null,
    kv_transport: s.kv_transport ?? null,
    network_bw_gbps: s.network_bw_gbps ?? null,
    eviction_policy: s.eviction_policy ?? null,
    kv_fetch_policy: s.kv_fetch_policy ?? null,
    kv_transfer_concurrency: s.kv_transfer_concurrency ?? null,
    enable_speculative: s.enable_speculative ?? null,
    max_num_batched_tokens: s.max_num_batched_tokens ?? null,
  };
}

export function extractModelArchitecture(weight) {
  let meta = {};
  try {
    meta = typeof weight?.metadata === 'object' && weight?.metadata
      ? weight.metadata
      : JSON.parse(weight?.metadata_json || '{}');
  } catch (_) {}
  const cfg = (meta && typeof meta.config === 'object' && meta.config) ? meta.config : meta;

  const numLayers = Number(cfg.numHiddenLayers || cfg.num_hidden_layers || meta.numHiddenLayers || cfg.n_layer || 36);
  const hiddenSize = Number(cfg.hiddenSize || cfg.hidden_size || meta.hiddenSize || cfg.n_embd || 4096);
  const numHeads = Number(cfg.numAttentionHeads || cfg.num_attention_heads || meta.numAttentionHeads || cfg.n_head || 32);
  const numKvHeads = Number(
    cfg.numKeyValueHeads || cfg.num_key_value_heads || meta.numKeyValueHeads || cfg.num_kv_heads
    || Math.max(1, Math.floor(numHeads / 4)),
  );
  const headDim = Number(cfg.headDim || cfg.head_dim || meta.headDim || Math.floor(hiddenSize / Math.max(1, numHeads)));
  const numExperts = Number(cfg.numExperts || cfg.num_local_experts || cfg.n_routed_experts || meta.numExperts || 0);
  const expertsTopK = Number(cfg.expertsPerTok || cfg.num_experts_per_tok || meta.expertsPerTok || 0);
  const rawKvLoraRank = Number(cfg.kvLoraRank || cfg.kv_lora_rank || meta.kvLoraRank || 0);
  const hasMlaFlag = Boolean(cfg.hasMla || meta.hasMla);
  const kvLoraRank = rawKvLoraRank > 0 ? rawKvLoraRank : (hasMlaFlag ? 512 : 0);
  const qkRopeHeadDim = Number(cfg.qkRopeHeadDim || cfg.qk_rope_head_dim || meta.qkRopeHeadDim || 0);
  const modelType = String(cfg.textModelType || meta.textModelType || cfg.modelType || cfg.model_type || meta.modelType || '').toLowerCase();
  const quantMethod = String(
    cfg.quantMethod || cfg.quant_method || meta.quantMethod
    || cfg.quantConfig?.quant_method || cfg.quantization_config?.quant_method || '',
  ).toLowerCase();
  const torchDtypeRaw = String(cfg.torchDtype || cfg.torch_dtype || meta.torchDtype || meta.dtype || 'bfloat16').toLowerCase();
  const dtypeRaw = quantMethod ? `${torchDtypeRaw}/${quantMethod}` : torchDtypeRaw;

  const isMoe = numExperts > 1 && expertsTopK > 0;
  const isMla = kvLoraRank > 0 || hasMlaFlag;
  const rawLayerTypes = cfg.layerTypes || cfg.layer_types || meta.layerTypes;
  const hasLayerTypes = Array.isArray(rawLayerTypes) ? rawLayerTypes.length > 0 : Boolean(rawLayerTypes);
  const isHybrid = /(qwen3_5|jamba|mamba|hybrid|minimax|bamba)/.test(modelType)
    || Boolean(cfg.hasLinearAttention || meta.hasLinearAttention)
    || hasLayerTypes;
  const isMultimodal = Boolean(cfg.hasVision || meta.hasVision || cfg.vision_config || cfg.audio_config || modelType.includes('vl'));

  const archKind = isMla && isMoe
    ? 'MoE + MLA'
    : isMla ? 'MLA' : isHybrid ? 'Hybrid' : isMoe ? 'MoE' : 'Dense';

  const totalBytes = Number(meta.total_size_bytes || meta.totalSizeBytes || 0);
  let baseWeightGb = totalBytes > 0
    ? totalBytes / (1024 ** 3)
    : Number(meta.totalWeightGiB || meta.total_size_gb || 0);

  const quantHay = `${torchDtypeRaw} ${quantMethod} ${weight?.name || ''}`.toLowerCase();
  const detectedBpp = /fp4|int4|awq|gptq|nvfp4/.test(quantHay)
    ? 0.55
    : /fp8|float8|int8/.test(quantHay)
      ? 1.0
      : 2.0;

  let paramsB = 0;
  if (baseWeightGb > 0.1) {
    paramsB = baseWeightGb / Math.max(0.5, detectedBpp);
  } else {
    const m = String(weight?.name || '').match(/(\d+(?:\.\d+)?)\s*[bB]\b/);
    paramsB = m ? Number(m[1]) : 9.0;
    baseWeightGb = paramsB * detectedBpp;
  }

  const activeRatio = isMoe ? Math.min(1.0, Math.max(0.08, (expertsTopK / numExperts) * 1.15)) : 1.0;

  return {
    name: weight?.name || '未选择模型',
    archKind,
    modelType: modelType || 'auto',
    paramsB: Number(paramsB.toFixed(1)),
    activeParamsB: Number((paramsB * activeRatio).toFixed(1)),
    baseWeightGb: Number(baseWeightGb.toFixed(1)),
    detectedBpp,
    dtypeRaw,
    quantMethod,
    numLayers,
    hiddenSize,
    numHeads,
    numKvHeads,
    headDim,
    isMoe,
    numExperts,
    expertsTopK,
    isMla,
    kvLoraRank,
    qkRopeHeadDim,
    isHybrid,
    isMultimodal,
    hasInspected: Boolean(totalBytes || meta.totalWeightGiB || cfg.numHiddenLayers || cfg.num_hidden_layers || meta.numHiddenLayers),
  };
}

export function detectGpuHardware(machine) {
  const probe = machine?.last_probe || machine?.lastProbe || null;
  const gpus = probe?.gpus || [];
  const hay = `${gpus.map((g) => g.name || '').join(' ')} ${machine?.hardware_summary || ''} ${machine?.backend || ''}`.toLowerCase();
  const probedVramGb = gpus[0]?.memTotalMiB ? Number((gpus[0].memTotalMiB / 1024).toFixed(1)) : null;

  let spec = GPU_SPEC_TABLE.find((s) => hay.includes(s.match));
  if (!spec) {
    const v = probedVramGb || 32;
    spec = { label: machine?.hardware_summary || '通用算力卡', vramGb: v, bwGbps: v >= 48 ? 1400 : 900, bf16Tflops: 200, fp8Tflops: 400, interconnect: 'PCIe' };
  } else if (probedVramGb && probedVramGb > 4) {
    spec = { ...spec, vramGb: probedVramGb };
  }

  return {
    ...spec,
    totalGpus: gpus.length || 8,
    probedGpus: gpus.length,
    freeGpus: gpus.filter((g) => (g.memUsedMiB || 0) < 4096).length,
    cpuCount: probe?.cpuCount || null,
    memTotalGiB: probe?.memTotalGiB || null,
  };
}

export function computeLiveSizing(machine, weight, form, storageProbe = null) {
  const hw = detectGpuHardware(machine);
  const arch = extractModelArchitecture(weight);
  const s = form?.sizing_config || defaultSizingConfig(null);
  const oc = form?.offload_config || {};

  const gpuCount = Math.max(1, Number(form?.target_gpu_count || 1));
  const tp = Math.max(1, Math.min(gpuCount, Number(s.tp_size || gpuCount)));
  const pp = Math.max(1, Number(s.pp_size || 1));
  const dp = Math.max(1, Number(s.dp_size || 1));
  const ep = arch.isMoe ? Math.max(1, Number(s.ep_size || 1)) : 1;

  const ctxLen = Math.max(1024, Number(form?.target_context_len || 32768));
  const avgIn = Math.max(128, Number(s.avg_input_tokens || 4096));
  const avgOut = Math.max(64, Number(s.avg_output_tokens || 1024));
  const conc = Math.max(1, Number(form?.target_concurrency || 16));
  const qps = Math.max(0.1, Number(s.target_qps || 10));
  const apcHit = Math.min(95, Math.max(0, Number(s.prefix_cache_hit_rate ?? 30))) / 100.0;

  // 1. M_weights (with quantization override if selected)
  const quantBppMap = { none: null, fp8: 1.0, int8: 1.0, awq: 0.56, gptq: 0.56, int4: 0.55 };
  const overrideBpp = quantBppMap[s.weight_quant || 'none'];
  const effectiveBpp = overrideBpp || arch.detectedBpp;
  const totalWeightGb = overrideBpp ? (arch.paramsB * effectiveBpp) : arch.baseWeightGb;
  const activeWeightGb = totalWeightGb * (arch.activeParamsB / Math.max(0.1, arch.paramsB));
  const mWeightsPerGpu = totalWeightGb / Math.max(1, tp * pp);

  // 2. M_KV_active (architecture-aware: Dense / MoE / MLA / Hybrid)
  const kvDtype = String(form?.kv_cache_dtype || 'bf16').toLowerCase();
  const kvBytesElem = (kvDtype === 'fp8' || kvDtype === 'int8') ? 1.0 : 2.0;
  let kvBytesPerToken = 0;
  if (arch.isMla) {
    kvBytesPerToken = arch.numLayers * Math.max(64, arch.kvLoraRank + (arch.qkRopeHeadDim || 64)) * kvBytesElem;
  } else if (arch.isHybrid) {
    const fullAttnLayers = Math.max(1, Math.round(arch.numLayers * 0.25));
    kvBytesPerToken = 2 * fullAttnLayers * arch.numKvHeads * arch.headDim * kvBytesElem;
  } else {
    kvBytesPerToken = 2 * arch.numLayers * arch.numKvHeads * arch.headDim * kvBytesElem;
  }
  // Effective active tokens per concurrent sequence in GPU HBM
  // Note: External KV does NOT eliminate active GPU KV; GPU still holds active working set + transfer buffer.
  const activeSeqTokens = Math.min(ctxLen, avgIn + avgOut);
  const blockFactor = 1.0 + (Number(s.kv_block_size || 16) >= 64 ? 0.06 : 0.03);
  const totalActiveKvGb = (conc * activeSeqTokens * kvBytesPerToken * blockFactor) / (1024 ** 3);
  const mKvActivePerGpu = totalActiveKvGb / Math.max(1, tp * pp);

  // 3. M_activation (prefill/chunked-prefill activations)
  const batchTok = s.enable_chunked_prefill ? Math.min(Number(s.max_num_batched_tokens || 8192), avgIn * 2) : Math.min(ctxLen, avgIn * Math.min(4, conc));
  const mActivationPerGpu = Math.min(4.5, Math.max(0.35, (batchTok * arch.hiddenSize * 8) / (1024 ** 3) / Math.max(1, tp)));

  // 4. M_workspace (cuBLAS / FlashAttention / CUDA Graph capture pool)
  const mWorkspacePerGpu = 0.8 + (s.enable_cuda_graph ? 0.9 : 0.2) + (arch.isHybrid ? 0.6 : 0);

  // 5. M_communication (NCCL / HCCL AllReduce buffers when TP/EP/PP > 1)
  const mCommPerGpu = (tp > 1 || pp > 1 || ep > 1) ? (0.45 + 0.12 * Math.min(8, tp)) : 0.0;

  // 6. M_overhead (PyTorch CUDA context + external KV transfer buffer if enabled)
  const hasExternal = Boolean(oc.cpu_ram?.enabled || oc.local_disk?.enabled || oc.shared_storage?.enabled);
  const extTransferBufGb = hasExternal ? (0.35 * Math.min(4, Number(s.kv_transfer_concurrency || 4) / 2)) : 0.0;
  const mOverheadPerGpu = 1.1 + extTransferBufGb;

  const mTotalPerGpu = mWeightsPerGpu + mKvActivePerGpu + mActivationPerGpu + mWorkspacePerGpu + mCommPerGpu + mOverheadPerGpu;
  const vramPerGpu = hw.vramGb;
  const vramUtilPct = (mTotalPerGpu / Math.max(1, vramPerGpu)) * 100;
  const kvHeadroomPerGpu = Math.max(0, vramPerGpu - (mWeightsPerGpu + mActivationPerGpu + mWorkspacePerGpu + mCommPerGpu + mOverheadPerGpu));

  // Recommend minimum GPUs needed so mTotalPerGpu <= 90% VRAM
  const minGpuNeeded = Math.max(1, Math.ceil((totalWeightGb + totalActiveKvGb + 3.2) / Math.max(4, vramPerGpu * 0.86)));
  const recGpu = [1, 2, 4, 8, 16].find((n) => n >= minGpuNeeded) || minGpuNeeded;
  const recParallel = recGpu === 1 ? '单卡 (TP=1)' : (arch.isMoe && recGpu >= 4 ? `TP=${recGpu} / EP=${recGpu}` : `TP=${recGpu}`);

  // External tiers summary & overload checks
  const mounts = storageProbe?.mounts || [];
  const findMount = (pStr) => {
    const p = (pStr || '').trim();
    let best = null;
    let bestLen = -1;
    for (const mp of mounts) {
      if (p && (p === mp.mountpoint || p.startsWith(mp.mountpoint.replace(/\/$/, '') + '/') || mp.mountpoint === '/')) {
        if (mp.mountpoint.length > bestLen) { bestLen = mp.mountpoint.length; best = mp; }
      }
    }
    return best;
  };

  const cpuQuotaGb = oc.cpu_ram?.enabled ? Number(oc.cpu_ram.quota_gb || 0) : 0;
  const diskQuotaGb = oc.local_disk?.enabled ? Number(oc.local_disk.quota_gb || 0) : 0;
  const sharedQuotaGb = oc.shared_storage?.enabled ? Number(oc.shared_storage.quota_gb || 0) : 0;
  const extTotalGb = cpuQuotaGb + diskQuotaGb + sharedQuotaGb;

  // Estimated performance range (TTFT / TPOT / Throughput)
  const tpEff = tp === 1 ? 1.0 : (/(nvlink|hccs)/i.test(hw.interconnect) ? 0.86 : 0.74);
  const effBw = hw.bwGbps * tp * tpEff * 0.78;
  const effTflops = (effectiveBpp <= 1.0 ? hw.fp8Tflops : hw.bf16Tflops) * tp * tpEff * 0.62;
  const singleStepReadGb = Math.max(0.2, activeWeightGb + (kvBytesPerToken * Math.min(ctxLen, avgIn)) / (1024 ** 3));
  const estTpotMin = Math.max(1.5, (singleStepReadGb / Math.max(10, effBw)) * 1000);
  const estTpotMax = estTpotMin * (1.28 + Math.min(0.65, conc * 0.012));

  const effectivePrefillTokens = avgIn * (1.0 - apcHit * 0.85);
  const prefillFlopsT = (2 * arch.activeParamsB * 1e9 * effectivePrefillTokens) / 1e12;
  const estTtftMin = Math.max(18, (prefillFlopsT / Math.max(10, effTflops)) * 1000);
  const estTtftMax = estTtftMin * (1.35 + Math.min(0.8, (qps * 0.02)));
  const estSysTps = Math.round((1000 / ((estTpotMin + estTpotMax) * 0.5)) * Math.min(conc, 24) * dp);

  // Risks & Constraint Warnings
  const risks = [];
  let status = 'ok'; // ok | warn | error
  if (hw.probedGpus > 0 && gpuCount > hw.probedGpus) {
    status = 'error';
    risks.push(`部署卡数 (${gpuCount}) 超过机器物理总卡数 (${hw.probedGpus} 卡)。`);
  }
  if (mTotalPerGpu > vramPerGpu) {
    status = 'error';
    risks.push(`单卡预估显存 ${mTotalPerGpu.toFixed(1)}GB 超出 ${vramPerGpu}GB 物理显存：建议增至 ${recGpu} 卡、开启 FP8 KV 或启用权重量化。`);
  } else if (vramUtilPct > 88) {
    if (status === 'ok') status = 'warn';
    risks.push(`单卡显存占用率达 ${vramUtilPct.toFixed(0)}%，长尾并发存在 OOM 风险，建议开启 FP8 KV 或预留更多卡数。`);
  }
  if (tp > 1 && arch.numKvHeads > 1 && arch.numKvHeads % tp !== 0 && tp > arch.numKvHeads) {
    if (status === 'ok') status = 'warn';
    risks.push(`TP=${tp} 大于模型 KV Heads (${arch.numKvHeads})，将触发 KV Head 复制开销。`);
  }
  if (oc.cpu_ram?.enabled && storageProbe?.memAvailableGiB != null) {
    const cpuHardLimit = Math.max(0, storageProbe.memAvailableGiB - 16);
    if (cpuQuotaGb > cpuHardLimit) {
      status = 'error';
      risks.push(`CPU 内存配额 (${cpuQuotaGb}GB) 超出可用内存扣除 16GiB 系统保底上限 (${cpuHardLimit}GiB)。`);
    } else if (storageProbe.safeDramQuotaGiB != null && cpuQuotaGb > storageProbe.safeDramQuotaGiB) {
      if (status === 'ok') status = 'warn';
      risks.push(`CPU 内存配额 (${cpuQuotaGb}GB) 超出 70% 安全预警线 (${storageProbe.safeDramQuotaGiB}GiB)。`);
    }
  }
  if (oc.local_disk?.enabled && diskQuotaGb > 0) {
    const dm = findMount(oc.local_disk.path);
    if (dm && diskQuotaGb > dm.availGiB * 0.95) {
      status = 'error';
      risks.push(`本地磁盘配额 (${diskQuotaGb}GB) 超出 ${dm.mountpoint} 剩余空间 95% 硬上限 (${Number((dm.availGiB * 0.95).toFixed(1))}GB)。`);
    } else if (dm && dm.safeQuotaGiB != null && diskQuotaGb > dm.safeQuotaGiB) {
      if (status === 'ok') status = 'warn';
      risks.push(`本地磁盘配额 (${diskQuotaGb}GB) 超出 ${dm.mountpoint} 85% 安全预警线 (${dm.safeQuotaGiB}GB)。`);
    }
  }
  if (oc.shared_storage?.enabled && sharedQuotaGb > 0) {
    const sm = findMount(oc.shared_storage.path);
    if (sm && sharedQuotaGb > sm.availGiB * 0.95) {
      status = 'error';
      risks.push(`共享存储配额 (${sharedQuotaGb}GB) 超出 ${sm.mountpoint} 剩余空间 95% 硬上限 (${Number((sm.availGiB * 0.95).toFixed(1))}GB)。`);
    } else if (sm && sm.safeQuotaGiB != null && sharedQuotaGb > sm.safeQuotaGiB) {
      if (status === 'ok') status = 'warn';
      risks.push(`共享存储配额 (${sharedQuotaGb}GB) 超出 ${sm.mountpoint} 85% 安全预警线 (${sm.safeQuotaGiB}GB)。`);
    }
  }
  if (!hasExternal && apcHit >= 0.5 && totalActiveKvGb > kvHeadroomPerGpu * tp * 0.8) {
    if (status === 'ok') status = 'warn';
    risks.push(`Prefix Cache 命中率预期 ${(apcHit * 100).toFixed(0)}%，建议开启 CPU 内存或焱融共享存储卸载以保留更多复用前缀。`);
  }

  // Collect explicitly locked constraints (everything else is free to optimize)
  const lockedConstraints = [];
  if (form?.target_gpu_count != null && form.target_gpu_count !== '') lockedConstraints.push(`${form.target_gpu_count}卡`);
  if (form?.parallel_strategy) lockedConstraints.push(`并行:${form.parallel_strategy}`);
  if (form?.target_context_len != null && form.target_context_len !== '') lockedConstraints.push(`上下文:${Math.round(Number(form.target_context_len) / 1024)}K`);
  if (form?.target_concurrency != null && form.target_concurrency !== '') lockedConstraints.push(`并发:${form.target_concurrency}`);
  if (form?.kv_cache_dtype) lockedConstraints.push(`KV:${String(form.kv_cache_dtype).toUpperCase()}`);
  if (s.avg_input_tokens != null) lockedConstraints.push(`输入:${Math.round(s.avg_input_tokens / 1024)}K`);
  if (s.avg_output_tokens != null) lockedConstraints.push(`输出:${s.avg_output_tokens}`);
  if (s.target_qps != null && s.target_qps !== '') lockedConstraints.push(`${s.target_qps} QPS`);
  if (s.prefix_cache_hit_rate != null) lockedConstraints.push(`APC:${s.prefix_cache_hit_rate}%`);
  if (s.weight_quant) lockedConstraints.push(`量化:${s.weight_quant.toUpperCase()}`);
  if (s.tp_size != null) lockedConstraints.push(`TP=${s.tp_size}`);
  if (s.pp_size != null) lockedConstraints.push(`PP=${s.pp_size}`);
  if (s.dp_size != null) lockedConstraints.push(`DP=${s.dp_size}`);
  if (s.attention_backend) lockedConstraints.push(`Attn:${s.attention_backend}`);
  if (s.external_kv_backend) lockedConstraints.push(`外置后端:${s.external_kv_backend}`);
  if (oc.cpu_ram?.enabled) lockedConstraints.push(`CPU内存${oc.cpu_ram.quota_gb ? ` ${oc.cpu_ram.quota_gb}G` : ''}`);
  if (oc.local_disk?.enabled) lockedConstraints.push(`本地磁盘${oc.local_disk.quota_gb ? ` ${oc.local_disk.quota_gb}G` : ''}`);
  if (oc.shared_storage?.enabled) lockedConstraints.push(`共享存储${oc.shared_storage.quota_gb ? ` ${oc.shared_storage.quota_gb}G` : ''}`);

  return {
    status,
    lockedConstraints,
    hw,
    arch,
    gpuCount,
    vramPerGpu,
    vramUtilPct: Number(vramUtilPct.toFixed(1)),
    memBreakdown: {
      weights: Number(mWeightsPerGpu.toFixed(2)),
      kvActive: Number(mKvActivePerGpu.toFixed(2)),
      activation: Number(mActivationPerGpu.toFixed(2)),
      workspace: Number(mWorkspacePerGpu.toFixed(2)),
      comm: Number(mCommPerGpu.toFixed(2)),
      overhead: Number(mOverheadPerGpu.toFixed(2)),
      total: Number(mTotalPerGpu.toFixed(2)),
      kvHeadroom: Number(kvHeadroomPerGpu.toFixed(2)),
    },
    kvPer1kMb: Number(((kvBytesPerToken * 1024) / (1024 ** 2)).toFixed(2)),
    totalActiveKvGb: Number(totalActiveKvGb.toFixed(1)),
    extTotalGb: Number(extTotalGb.toFixed(1)),
    recommendation: {
      minGpuNeeded,
      recGpu,
      recParallel,
      needsExternalKv: totalActiveKvGb > kvHeadroomPerGpu * gpuCount * 0.75 || apcHit >= 0.5,
    },
    perfEstimate: {
      ttftMinMs: Math.round(estTtftMin),
      ttftMaxMs: Math.round(estTtftMax),
      tpotMinMs: Number(estTpotMin.toFixed(1)),
      tpotMaxMs: Number(estTpotMax.toFixed(1)),
      sysTps: estSysTps,
    },
    risks,
  };
}
