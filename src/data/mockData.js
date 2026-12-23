// XForge domain dataset grounded in XEngine, Evolith, and Evalith

export const INITIAL_STATE = {
  nodes: [
    {
      id: 'node-5090-01',
      name: 'gpu-sm120-5090-01',
      backend: 'sm120',
      vendor: 'NVIDIA',
      gpuModel: 'RTX 5090 (32GB)',
      arch: 'SM120 (CC 12.0)',
      totalCards: 8,
      freeCards: 3,
      sshHost: '10.24.18.51',
      driver: 'CUDA 12.8 · Driver 570.124',
      slots: [
        { idx: 0, state: 'busy', vramPct: 78, temp: 66, task: 'xf-20261223-01 (TP2 沙箱)' },
        { idx: 1, state: 'busy', vramPct: 76, temp: 64, task: 'xf-20261223-01 (TP2 沙箱)' },
        { idx: 2, state: 'busy', vramPct: 86, temp: 71, task: 'xf-20261222-05 (Endurance)' },
        { idx: 3, state: 'busy', vramPct: 85, temp: 70, task: 'xf-20261222-05 (Endurance)' },
        { idx: 4, state: 'busy', vramPct: 84, temp: 69, task: 'xf-20261222-05 (Endurance)' },
        { idx: 5, state: 'idle', vramPct: 2, temp: 34, task: '空闲可分配' },
        { idx: 6, state: 'idle', vramPct: 2, temp: 33, task: '空闲可分配' },
        { idx: 7, state: 'idle', vramPct: 1, temp: 33, task: '空闲可分配' },
      ],
    },
    {
      id: 'node-6000d-01',
      name: 'gpu-sm120-6000d-01',
      backend: 'sm120',
      vendor: 'NVIDIA',
      gpuModel: 'RTX 6000D (96GB)',
      arch: 'SM120 (CC 12.0)',
      totalCards: 8,
      freeCards: 0,
      sshHost: '10.24.18.60',
      driver: 'CUDA 12.8 · Driver 570.124',
      slots: Array.from({ length: 8 }, (_, idx) => ({
        idx,
        state: idx < 4 ? 'hot' : 'busy',
        vramPct: 88 + (idx % 3),
        temp: 74 + (idx % 4),
        task: 'xf-20261223-02 (Evolith AB/BA)',
      })),
    },
    {
      id: 'node-ppu-02',
      name: 'ppu-zw810e-02',
      backend: 'sail',
      vendor: 'T-Head 平头哥',
      gpuModel: 'PPU-ZW810E (96GB)',
      arch: 'SAIL (CC 8.0)',
      totalCards: 8,
      freeCards: 6,
      sshHost: '10.24.22.12',
      driver: 'SAIL Runtime 2.4.1',
      slots: [
        { idx: 0, state: 'busy', vramPct: 72, temp: 58, task: 'xf-20261223-03 (TP2 人工试测)' },
        { idx: 1, state: 'busy', vramPct: 71, temp: 57, task: 'xf-20261223-03 (TP2 人工试测)' },
        ...Array.from({ length: 6 }, (_, i) => ({
          idx: i + 2,
          state: 'idle',
          vramPct: 1,
          temp: 32,
          task: '空闲可分配',
        })),
      ],
    },
    {
      id: 'node-ascend-01',
      name: 'npu-ascend-910c-01',
      backend: 'ascend',
      vendor: '华为昇腾',
      gpuModel: 'Ascend 910C (64GB)',
      arch: 'CANN 9.3',
      totalCards: 8,
      freeCards: 8,
      sshHost: '10.24.30.11',
      driver: 'CANN 9.3.RC1 · torch_npu',
      slots: Array.from({ length: 8 }, (_, idx) => ({
        idx,
        state: 'idle',
        vramPct: 3,
        temp: 36,
        task: '空闲可分配',
      })),
    },
    {
      id: 'node-dcu-03',
      name: 'dcu-bw1000-03',
      backend: 'dcu',
      vendor: '海光 DCU',
      gpuModel: 'DCU BW1000_H (64GB)',
      arch: 'gfx936 · DTK 26.10',
      totalCards: 8,
      freeCards: 4,
      sshHost: '10.24.41.03',
      driver: 'DTK 26.10 · HIPGraph',
      slots: [
        { idx: 0, state: 'busy', vramPct: 68, temp: 62, task: '常驻回归池 (Qwen4 TP4)' },
        { idx: 1, state: 'busy', vramPct: 68, temp: 61, task: '常驻回归池 (Qwen4 TP4)' },
        { idx: 2, state: 'busy', vramPct: 67, temp: 62, task: '常驻回归池 (Qwen4 TP4)' },
        { idx: 3, state: 'busy', vramPct: 67, temp: 61, task: '常驻回归池 (Qwen4 TP4)' },
        ...Array.from({ length: 4 }, (_, i) => ({
          idx: i + 4,
          state: 'idle',
          vramPct: 2,
          temp: 35,
          task: '空闲可分配',
        })),
      ],
    },
  ],

  supportMatrix: [
    { backend: 'sm120', hardware: 'NVIDIA RTX 6000D (CC 12.0)', modelTypes: ['deepseek_v41'], runner: 'DeepSeekV41Sm120StepRunner', precisions: ['fp8', 'mxfp4', 'bf16'], world: '4, 8 / PP=1', apc: true, spec: ['dspark', 'ngram'], multimodal: 'image' },
    { backend: 'sm120', hardware: 'NVIDIA RTX 5090 / 6000D', modelTypes: ['qwen4_moe', 'qwen4_exp'], runner: 'Qwen4StepRunner', precisions: ['bf16', 'fp8', 'nvfp4', 'modelopt'], world: '1, 2, 4, 8 / PP=1', apc: true, spec: ['mtp', 'ngram'], multimodal: 'image, video' },
    { backend: 'sm120', hardware: 'NVIDIA RTX 5090 / 6000D', modelTypes: ['qwen3_5', 'qwen3_5_text'], runner: 'Qwen35DenseSm120StepRunner', precisions: ['bf16'], world: '1, 2, 4 / PP=1', apc: true, spec: ['ngram'], multimodal: 'image, video' },
    { backend: 'sm120', hardware: 'NVIDIA RTX 6000D (CC 12.0)', modelTypes: ['hy_v4_flash', 'hy4_flash'], runner: 'Hy4FlashStepRunner', precisions: ['fp8', 'bf16'], world: '1, 2, 4, 8 / PP=1', apc: false, spec: ['dfly2', 'ngram'], multimodal: 'text-only' },
    { backend: 'sail', hardware: 'T-Head PPU-ZW810E (CC 8.0)', modelTypes: ['deepseek_v41'], runner: 'DeepSeekV41SailStepRunner', precisions: ['fp8', 'bf16'], world: '8 / PP=1', apc: true, spec: ['dspark', 'ngram'], multimodal: 'image' },
    { backend: 'sail', hardware: 'T-Head PPU-ZW810E (CC 8.0)', modelTypes: ['qwen4_moe', 'qwen4_exp'], runner: 'Qwen4ExpSailStepRunner', precisions: ['fp8', 'bf16'], world: '2, 4, 8 / PP=1', apc: true, spec: ['mtp'], multimodal: 'image, video' },
    { backend: 'sail', hardware: 'T-Head PPU-ZW810E (CC 8.0)', modelTypes: ['qwen3_5', 'qwen3_5_text'], runner: 'Qwen35DenseSailStepRunner', precisions: ['bf16'], world: '1, 2, 4 / PP=1', apc: true, spec: ['ngram'], multimodal: 'image, video' },
    { backend: 'ascend', hardware: 'Huawei Ascend 910C (CANN 9.3)', modelTypes: ['deepseek_v41'], runner: 'DeepSeekV41AscendStepRunner', precisions: ['bf16', 'fp8', 'mxfp4'], world: '1, 2, 4, 8, 16 / PP=1', apc: true, spec: ['dspark', 'ngram'], multimodal: 'image' },
    { backend: 'ascend', hardware: 'Huawei Ascend 910C (CANN 9.3)', modelTypes: ['qwen4_moe', 'qwen4_exp'], runner: 'Qwen4AscendStepRunner', precisions: ['bf16'], world: '1, 2, 4, 8, 16 / PP=1', apc: true, spec: ['mtp', 'ngram'], multimodal: 'image, video' },
    { backend: 'dcu', hardware: 'Hygon DCU BW1000_H (DTK 26.10)', modelTypes: ['qwen4_moe', 'qwen4_exp'], runner: 'Qwen4DcuStepRunner', precisions: ['bf16'], world: '1, 2, 4, 8 / PP=1', apc: true, spec: ['mtp'], multimodal: 'text-only' },
    { backend: 'dcu', hardware: 'Hygon DCU BW1000_H (DTK 26.10)', modelTypes: ['qwen3_5_moe', 'qwen3_5'], runner: 'Qwen35MoeDcuStepRunner', precisions: ['bf16'], world: '1, 2, 4, 8 / PP=1', apc: false, spec: ['none'], multimodal: 'text-only' },
  ],

  pipelines: [
    {
      id: 'xf-20261223-01',
      name: 'Qwen4-35B-A3B · RTX 5090 FP8 TP2',
      modelFamily: 'Qwen4',
      modelPath: '/models/Qwen4-35B-A3B-FP8',
      baseImage: 'vllm/vllm-openai:v0.33.0',
      engineVersion: 'XEngine main@ff85b8d + patch#e14',
      nodeId: 'node-5090-01',
      nodeName: 'gpu-sm120-5090-01',
      backend: 'sm120',
      hardwareLabel: '2× RTX 5090',
      precision: 'FP8 + MTP-3',
      stage: 'awaiting_review', // preflight | verifying | awaiting_review | agent_optimizing | approved_ready | failed
      stageProgress: 75,
      gateStatus: 'passed',
      humanReviewStatus: 'pending',
      owner: '杨家玮',
      updatedAt: '2026-12-23 16:48',
      reportId: 'RCP-20261223-041',
      baselineReportId: 'RCP-20261219-012',
      sandboxEndpoint: 'http://10.24.18.51:18081/v1',
      metrics: {
        ttftMs: 118,
        ttftDelta: -29.3,
        tpotMs: 7.4,
        tpotDelta: -34.1,
        tps: 135.1,
        tpsDelta: +51.4,
        itlP99Ms: 14.2,
        apcHitPct: 96.4,
        logprobMaxDiff: 0.0084,
      },
      gates: [
        { name: '基础贪婪与格式校验 (gate)', status: 'passed', detail: '24/24 用例精确匹配，零乱码/截断' },
        { name: '4.5K 重复填充捞针', status: 'passed', detail: '线性注意力数值稳定，100% 命中' },
        { name: '32K 长上下文捞针 + 热 APC', status: 'passed', detail: 'APC 命中率 96.4%，首字加速 5.8×' },
        { name: 'logprob-probe (对比 BF16 基线)', status: 'passed', detail: 'max_abs_diff = 0.0084 (阈值 ≤ 0.030)' },
        { name: 'greedy-probe (并发 16 路漂移)', status: 'passed', detail: '串行与并发输出 100% 一致' },
        { name: '6 阶段 Agent 耐久压测', status: 'passed', detail: '无 KV 泄漏，热缓存尾延迟波动 < 3%' },
      ],
      evolutionRounds: [
        { version: 'v0 (基线)', status: 'baseline', tps: 89.2, ttft: 167, note: 'XEngine 保守基线（读取历史报告 RCP-20261219-012）' },
        { version: 'v1 (补丁 #e11)', status: 'kept', tps: 112.6, ttft: 139, note: 'SM120 FP8 MoE fused gate+up GEMM + CUDA Graph capture' },
        { version: 'v2 (补丁 #e14)', status: 'winner', tps: 135.1, ttft: 118, note: 'Auto-Compose 合并 MTP-3 投机草稿重叠，AB/BA 3 轮 p < 0.01' },
      ],
      patchDiff: `--- a/worker/xengine_worker/runners/qwen4_sm120.py
+++ b/worker/xengine_worker/runners/qwen4_sm120.py
@@ -412,8 +412,11 @@ class Qwen4StepRunner:
-        hidden = self.moe_gate_up_fallback(normed, router_logits)
+        hidden = flashinfer_sm120_fp8_moe_fused(
+            normed, self.w13_fp8, self.w13_scale, router_logits,
+            block_m=64, enable_pdl=True
+        )
@@ -528,4 +531,5 @@ class Qwen4StepRunner:
-        self.mtp_draft_steps = 1
+        self.mtp_draft_steps = 3
+        self.overlap_device_tokens = not step.has_constrained_grammar`,
      release: {
        imageTag: 'registry.internal/xforge/xengine-sm120:qwen4-fp8-e14',
        privacyScan: 'passed',
        eulaPolicy: 'SM120 标准发布（基于固定 digest 基础镜像）',
        sizeGb: '22.4 GB',
      },
    },
    {
      id: 'xf-20261223-02',
      name: 'DeepSeek-V4.1-Flash · RTX 6000D MXFP4 TP8',
      modelFamily: 'DeepSeek-V4.1',
      modelPath: '/models/DeepSeek-V4.1-Flash-MXFP4',
      baseImage: 'nvcr.io/nvidia/pytorch:25.02-py3',
      engineVersion: 'XEngine main@ff85b8d + agent-fix#22',
      nodeId: 'node-6000d-01',
      nodeName: 'gpu-sm120-6000d-01',
      backend: 'sm120',
      hardwareLabel: '8× RTX 6000D',
      precision: 'MXFP4 + DSpark K=5',
      stage: 'agent_optimizing',
      stageProgress: 62,
      gateStatus: 'running',
      humanReviewStatus: 'feedback_sent',
      owner: '李鹏',
      updatedAt: '2026-12-23 16:54',
      reportId: 'RCP-20261223-039',
      baselineReportId: 'RCP-20261220-019',
      sandboxEndpoint: 'http://10.24.18.60:18082/v1',
      metrics: {
        ttftMs: 242,
        ttftDelta: -18.5,
        tpotMs: 11.2,
        tpotDelta: -22.4,
        tps: 89.3,
        tpsDelta: +31.0,
        itlP99Ms: 68.4,
        apcHitPct: 91.2,
        logprobMaxDiff: 0.0142,
      },
      gates: [
        { name: '基础贪婪与格式校验 (gate)', status: 'passed', detail: '24/24 通过' },
        { name: '32K 长上下文捞针 + 热 APC', status: 'passed', detail: 'APC 命中率 91.2%' },
        { name: '人工反馈最小复现探针 (并发 32 路工具调用)', status: 'running', detail: 'Agent 补丁 #22 已修复 bitmask 重叠，正在跑 3 轮 AB/BA' },
        { name: 'greedy-probe (并发漂移)', status: 'passed', detail: '修复后 0 漂移' },
      ],
      evolutionRounds: [
        { version: 'v0 (基线)', status: 'baseline', tps: 68.1, ttft: 297, note: '自动加载历史签核报告 RCP-20261220-019' },
        { version: 'v1 (补丁 #19)', status: 'rejected', tps: 89.3, ttft: 242, note: '人工试测反馈：并发 32 路工具调用 JSON 截断，ITL p99 达 68ms' },
        { version: 'v2 (Agent Surgical Repair #22)', status: 'running', tps: 87.9, ttft: 236, note: '自动修正 constrained step 下的 STEP_FLAG_DEVICE_TOKENS 隔离，ITL p99 降至 19.4ms' },
      ],
      patchDiff: `--- a/crates/xe-scheduler/src/step_plan.rs
+++ b/crates/xe-scheduler/src/step_plan.rs
@@ -184,6 +184,9 @@ impl StepPlanner {
     let mut flags = StepFlags::DEVICE_TOKENS;
+    if batch.iter().any(|r| r.has_tool_grammar() || r.response_format.is_some()) {
+        flags.remove(StepFlags::DEVICE_TOKENS);
+        flags.insert(StepFlags::SYNC_GRAMMAR_MASK);
+    }`,
      release: {
        imageTag: '待回归验证与人工二次确认后生成',
        privacyScan: 'pending',
        eulaPolicy: 'SM120 标准发布',
        sizeGb: '≈ 28.6 GB',
      },
    },
    {
      id: 'xf-20261223-03',
      name: 'StartLux-Decision-27B · PPU-ZW810E BF16 TP2',
      modelFamily: 'Qwen3.5',
      modelPath: '/models/StartLux-Decision-v1.1-27B-AutoThink',
      baseImage: 'sail-vendor/ppu-runtime:2.4.1',
      engineVersion: 'XEngine main@ff85b8d + patch#s08',
      nodeId: 'node-ppu-02',
      nodeName: 'ppu-zw810e-02',
      backend: 'sail',
      hardwareLabel: '2× PPU-ZW810E',
      precision: 'BF16 + Vision',
      stage: 'awaiting_review',
      stageProgress: 75,
      gateStatus: 'passed',
      humanReviewStatus: 'pending',
      owner: '杨家玮',
      updatedAt: '2026-12-23 15:30',
      reportId: 'RCP-20261223-038',
      baselineReportId: 'RCP-20261218-009',
      sandboxEndpoint: 'http://10.24.22.12:18083/v1',
      metrics: {
        ttftMs: 184,
        ttftDelta: -21.0,
        tpotMs: 14.8,
        tpotDelta: -19.6,
        tps: 67.5,
        tpsDelta: +24.3,
        itlP99Ms: 21.6,
        apcHitPct: 94.2,
        logprobMaxDiff: 0.0021,
      },
      gates: [
        { name: '基础贪婪与多模态图文校验', status: 'passed', detail: '文本 + 视觉输入全部通过' },
        { name: '32K 长上下文捞针 + 热 APC', status: 'passed', detail: 'APC 命中率 94.2%' },
        { name: 'logprob-probe (对比参考)', status: 'passed', detail: 'max_abs_diff = 0.0021' },
        { name: 'greedy-probe (并发 8 路)', status: 'passed', detail: '100% 一致' },
      ],
      evolutionRounds: [
        { version: 'v0 (基线)', status: 'baseline', tps: 54.3, ttft: 233, note: 'SAIL BF16 初始基线' },
        { version: 'v1 (补丁 #s08)', status: 'winner', tps: 67.5, ttft: 184, note: 'PPU GDN recurrent state 显存合并访存 + SAIL Graph 固化' },
      ],
      patchDiff: `--- a/worker/xengine_worker/runners/qwen35_sail.py
+++ b/worker/xengine_worker/runners/qwen35_sail.py
@@ -220,4 +220,6 @@ class Qwen35DenseSailStepRunner:
-        out = self.gdn_chunk_ref(q, k, v, state)
+        out = sail_fused_gdn_chunk_bf16(
+            q, k, v, state, coalesce_state_store=True
+        )`,
      release: {
        imageTag: 'registry.internal/xforge/xengine-sail-overlay:startlux-27b-s08',
        privacyScan: 'passed',
        eulaPolicy: 'SAIL EULA 保护：仅允许导出 sail-overlay 增量层（禁止导出完整厂商镜像）',
        sizeGb: '3.8 GB (Overlay)',
      },
    },
    {
      id: 'xf-20261222-04',
      name: 'MiMo-V2.6-Distill-Qwen-9B · RTX 5090 BF16 TP1',
      modelFamily: 'Qwen3.5',
      modelPath: '/models/MiMo-V2.6-Distill-Qwen-9B',
      baseImage: 'vllm/vllm-openai:v0.33.0',
      engineVersion: 'XEngine main@576da29 + patch#m04',
      nodeId: 'node-5090-01',
      nodeName: 'gpu-sm120-5090-01',
      backend: 'sm120',
      hardwareLabel: '1× RTX 5090',
      precision: 'BF16',
      stage: 'approved_ready',
      stageProgress: 100,
      gateStatus: 'passed',
      humanReviewStatus: 'approved',
      owner: '杨家玮',
      updatedAt: '2026-12-22 21:15',
      reportId: 'RCP-20261222-036',
      baselineReportId: 'RCP-20261221-021',
      sandboxEndpoint: 'http://10.24.18.51:18084/v1',
      metrics: {
        ttftMs: 42,
        ttftDelta: -38.2,
        tpotMs: 4.1,
        tpotDelta: -29.3,
        tps: 243.9,
        tpsDelta: +41.5,
        itlP99Ms: 7.8,
        apcHitPct: 98.1,
        logprobMaxDiff: 0.0014,
      },
      gates: [
        { name: '基础贪婪与视觉多模态校验', status: 'passed', detail: '24/24 通过' },
        { name: '32K 长上下文捞针 + 热 APC', status: 'passed', detail: 'APC 命中率 98.1%' },
        { name: 'logprob-probe / greedy-probe', status: 'passed', detail: 'max_abs_diff = 0.0014，0 并发漂移' },
        { name: '人工验收签核', status: 'passed', detail: '杨家玮于 2026-12-22 21:10 签核通过并入库基线' },
      ],
      evolutionRounds: [
        { version: 'v0 (基线)', status: 'baseline', tps: 172.4, ttft: 68, note: '单卡 5090 BF16 基线' },
        { version: 'v1 (补丁 #m04)', status: 'winner', tps: 243.9, ttft: 42, note: 'Dense SwiGLU + Gated GQA 融合与静态 CUDA Graph' },
      ],
      patchDiff: `--- a/worker/xengine_worker/runners/qwen35_dense_sm120.py
+++ b/worker/xengine_worker/runners/qwen35_dense_sm120.py
@@ -165,3 +165,4 @@ class Qwen35DenseSm120StepRunner:
-        y = self.swiglu_eager(x)
+        y = triton_fused_swiglu_bf16(x, sm_arch=120)`,
      release: {
        imageTag: 'registry.internal/xforge/xengine-sm120:mimo-9b-m04',
        privacyScan: 'passed',
        eulaPolicy: 'SM120 标准发布（含 docker-compose 部署包）',
        sizeGb: '21.8 GB',
      },
    },
    {
      id: 'xf-20261222-05',
      name: 'Qwen3.8-Flash-Next · RTX 5090 NVFP4 TP4',
      modelFamily: 'Qwen3.8',
      modelPath: '/models/Qwen3.8-Flash-Next-NVFP4',
      baseImage: 'vllm/vllm-openai:v0.33.0',
      engineVersion: 'XEngine main@ff85b8d',
      nodeId: 'node-5090-01',
      nodeName: 'gpu-sm120-5090-01',
      backend: 'sm120',
      hardwareLabel: '4× RTX 5090',
      precision: 'NVFP4 + MTP',
      stage: 'verifying',
      stageProgress: 48,
      gateStatus: 'running',
      humanReviewStatus: 'not_ready',
      owner: '李鹏',
      updatedAt: '2026-12-23 16:50',
      reportId: 'RCP-20261223-042',
      baselineReportId: 'RCP-20261219-012',
      sandboxEndpoint: 'http://10.24.18.51:18085/v1',
      metrics: {
        ttftMs: 96,
        ttftDelta: -31.4,
        tpotMs: 6.2,
        tpotDelta: -27.0,
        tps: 161.3,
        tpsDelta: +37.2,
        itlP99Ms: 12.1,
        apcHitPct: 95.0,
        logprobMaxDiff: 0.0112,
      },
      gates: [
        { name: '基础贪婪与 4.5K/32K 捞针', status: 'passed', detail: '全部通过' },
        { name: 'logprob-probe / greedy-probe', status: 'passed', detail: 'max_abs_diff = 0.0112' },
        { name: '6 阶段长上下文 Agent 耐久压测', status: 'running', detail: '正在执行阶段 4/6（64K 交叉会话驱逐恢复）' },
      ],
      evolutionRounds: [
        { version: 'v0 (候选构建)', status: 'running', tps: 161.3, ttft: 96, note: '等待 Evalith Endurance 验收完成进入人工确认队列' },
      ],
      patchDiff: `# 首次接入验证中，尚无增量演化补丁`,
      release: {
        imageTag: '待验证与人工确认后生成',
        privacyScan: 'pending',
        eulaPolicy: 'SM120 标准发布',
        sizeGb: '≈ 23.1 GB',
      },
    },
    {
      id: 'xf-20261221-06',
      name: 'Qwen4-35B-A3B · Hygon DCU BW1000 BF16 TP8',
      modelFamily: 'Qwen4',
      modelPath: '/models/Qwen4-35B-A3B-BF16',
      baseImage: 'hygon/dtk:26.10-hip',
      engineVersion: 'XEngine main@ff85b8d + patch#d11',
      nodeId: 'node-dcu-03',
      nodeName: 'dcu-bw1000-03',
      backend: 'dcu',
      hardwareLabel: '8× DCU BW1000_H',
      precision: 'BF16 + HIPGraph MTP-3',
      stage: 'approved_ready',
      stageProgress: 100,
      gateStatus: 'passed',
      humanReviewStatus: 'approved',
      owner: '李鹏',
      updatedAt: '2026-12-22 18:30',
      reportId: 'RCP-20261221-028',
      baselineReportId: 'RCP-20261215-004',
      sandboxEndpoint: 'http://10.24.41.03:18086/v1',
      metrics: {
        ttftMs: 162,
        ttftDelta: -24.6,
        tpotMs: 12.6,
        tpotDelta: -31.8,
        tps: 79.4,
        tpsDelta: +46.7,
        itlP99Ms: 19.2,
        apcHitPct: 95.8,
        logprobMaxDiff: 0.0019,
      },
      gates: [
        { name: '基础贪婪与 Bit-Exact Hybrid APC', status: 'passed', detail: '24/24 parity 通过' },
        { name: 'HIPGraph MTP-1/2/3 回归', status: 'passed', detail: '平均接收率 2.41 tokens/step' },
        { name: '人工验收签核', status: 'passed', detail: '李鹏于 2026-12-22 18:25 签核通过' },
      ],
      evolutionRounds: [
        { version: 'v0 (基线)', status: 'baseline', tps: 54.1, ttft: 215, note: 'DCU DTK 26.10 初始基线' },
        { version: 'v1 (补丁 #d11)', status: 'winner', tps: 79.4, ttft: 162, note: 'SkinnyGEMV C5 cliff 修复 (#117) + MMAC MoE 并行 QSA' },
      ],
      patchDiff: `--- a/worker/xengine_worker/kernels/dcu_skinny_gemv.hip
+++ b/worker/xengine_worker/kernels/dcu_skinny_gemv.hip
@@ -88,4 +88,5 @@ __global__ void skinny_gemv_bf16(...) {
-  constexpr int kWaveTile = 32;
+  constexpr int kWaveTile = 64; // Fix BW1000 C5 occupancy cliff`,
      release: {
        imageTag: 'registry.internal/xforge/xengine-dcu:qwen4-bf16-d11',
        privacyScan: 'passed',
        eulaPolicy: 'DCU DTK 标准发布',
        sizeGb: '25.2 GB',
      },
    },
    {
      id: 'xf-20261221-07',
      name: 'DeepSeek-V4.1 · Ascend 910C FP8-KV TP8',
      modelFamily: 'DeepSeek-V4.1',
      modelPath: '/models/DeepSeek-V4.1-Ascend',
      baseImage: 'ascend/cann:9.3-rc1',
      engineVersion: 'XEngine main@ff85b8d + exp-fp8kv',
      nodeId: 'node-ascend-01',
      nodeName: 'npu-ascend-910c-01',
      backend: 'ascend',
      hardwareLabel: '8× Ascend 910C',
      precision: 'BF16 + FP8 KV',
      stage: 'failed',
      stageProgress: 38,
      gateStatus: 'failed',
      humanReviewStatus: 'blocked',
      owner: '杨家玮',
      updatedAt: '2026-12-22 14:12',
      reportId: 'RCP-20261222-033',
      baselineReportId: 'RCP-20261217-007',
      sandboxEndpoint: '已停止（Fail-Stop）',
      failureDiagnostics: {
        fact: 'Evalith logprob-probe 触发 Fail-Stop 阻断：max_abs_diff = 0.084（阈值 ≤ 0.030）。',
        cause: 'Ascend 910C 上实验性 FP8 KV Cache 缩放因子在 32K MLA 压缩投影段产生下溢，导致第 47 层后概率漂移。',
        action: '建议点击「派发 Agent 定向修复」切换为每头动态 scale 或回退 BF16 KV，并自动重跑 logprob-probe。',
      },
      metrics: {
        ttftMs: 215,
        ttftDelta: -12.0,
        tpotMs: 14.1,
        tpotDelta: -16.5,
        tps: 70.9,
        tpsDelta: +19.8,
        itlP99Ms: 28.4,
        apcHitPct: 89.4,
        logprobMaxDiff: 0.084,
      },
      gates: [
        { name: '基础贪婪校验', status: 'passed', detail: '短句输出未见乱码' },
        { name: 'logprob-probe (对比 BF16 参考)', status: 'failed', detail: 'max_abs_diff = 0.084 > 0.030（Fail-Stop 一票否决）' },
      ],
      evolutionRounds: [
        { version: 'v0 (基线)', status: 'baseline', tps: 59.2, ttft: 244, note: 'Ascend 910C BF16 KV 签核基线 RCP-20261217-007' },
        { version: 'v1 (exp-fp8kv)', status: 'failed', tps: 70.9, ttft: 215, note: '精度漂移被 Evalith 拦截，未进入人工确认队列' },
      ],
      patchDiff: `# 失败补丁已隔离保存于 RCP-20261222-033，等待 Agent 定向修复`,
      release: {
        imageTag: '门控未通过，禁止导出镜像',
        privacyScan: 'blocked',
        eulaPolicy: 'Ascend CANN 标准发布',
        sizeGb: '—',
      },
    },
  ],

  reports: [
    {
      id: 'RCP-20261223-041',
      pipelineId: 'xf-20261223-01',
      title: 'Qwen4-35B-A3B · SM120 5090 FP8 TP2 验收报告',
      engineVersion: 'XEngine main@ff85b8d + patch#e14',
      backend: 'sm120',
      hardware: '2× RTX 5090',
      modelFamily: 'Qwen4',
      gateVerdict: 'PASS',
      humanStatus: 'pending', // approved | pending | rejected | auto_only
      reviewer: '待人工签核',
      isAgentBaseline: false,
      reusedByAgentCount: 0,
      createdAt: '2026-12-23 16:45',
      metrics: { ttftMs: 118, tpotMs: 7.4, tps: 135.1, itlP99Ms: 14.2, apcHitPct: 96.4, logprobMaxDiff: 0.0084 },
      summary: '全套 Fail-Stop 门控 + 6 阶段 Endurance 通过；对比基线 RCP-20261219-012 吞吐提升 +51.4%，待人工最终试测签核。',
    },
    {
      id: 'RCP-20261223-039',
      pipelineId: 'xf-20261223-02',
      title: 'DeepSeek-V4.1-Flash · RTX 6000D MXFP4 并发问题留档',
      engineVersion: 'XEngine main@ff85b8d + patch#19',
      backend: 'sm120',
      hardware: '8× RTX 6000D',
      modelFamily: 'DeepSeek-V4.1',
      gateVerdict: 'WARN',
      humanStatus: 'rejected',
      reviewer: '李鹏（退回 Agent 修复）',
      isAgentBaseline: false,
      reusedByAgentCount: 2,
      createdAt: '2026-12-23 15:52',
      metrics: { ttftMs: 242, tpotMs: 11.2, tps: 89.3, itlP99Ms: 68.4, apcHitPct: 91.2, logprobMaxDiff: 0.0142 },
      summary: '人工试测发现 32 路并发下工具调用 JSON 截断与 ITL p99 抖动（68.4ms），已作为负样本注入 Agent FactLedger。',
    },
    {
      id: 'RCP-20261223-038',
      pipelineId: 'xf-20261223-03',
      title: 'StartLux-Decision-27B · PPU-ZW810E BF16 TP2',
      engineVersion: 'XEngine main@ff85b8d + patch#s08',
      backend: 'sail',
      hardware: '2× PPU-ZW810E',
      modelFamily: 'Qwen3.5',
      gateVerdict: 'PASS',
      humanStatus: 'pending',
      reviewer: '待人工签核',
      isAgentBaseline: false,
      reusedByAgentCount: 0,
      createdAt: '2026-12-23 15:25',
      metrics: { ttftMs: 184, tpotMs: 14.8, tps: 67.5, itlP99Ms: 21.6, apcHitPct: 94.2, logprobMaxDiff: 0.0021 },
      summary: 'SAIL GDN 合并访存补丁通过全部多模态与 APC 校验，吞吐 +24.3%，待人工确认后导出 sail-overlay。',
    },
    {
      id: 'RCP-20261222-036',
      pipelineId: 'xf-20261222-04',
      title: 'MiMo-V2.6-Distill-9B · RTX 5090 BF16 TP1 签核报告',
      engineVersion: 'XEngine main@576da29 + patch#m04',
      backend: 'sm120',
      hardware: '1× RTX 5090',
      modelFamily: 'Qwen3.5',
      gateVerdict: 'PASS',
      humanStatus: 'approved',
      reviewer: '杨家玮',
      isAgentBaseline: true,
      reusedByAgentCount: 4,
      createdAt: '2026-12-22 21:10',
      metrics: { ttftMs: 42, tpotMs: 4.1, tps: 243.9, itlP99Ms: 7.8, apcHitPct: 98.1, logprobMaxDiff: 0.0014 },
      summary: '人工确认通过并设为 RTX 5090 Qwen3.5 Dense 家族默认基线，后续新版本自动以此报告为精度和速度标尺。',
    },
    {
      id: 'RCP-20261222-033',
      pipelineId: 'xf-20261221-07',
      title: 'DeepSeek-V4.1 · Ascend 910C FP8-KV Fail-Stop 留档',
      engineVersion: 'XEngine main@ff85b8d + exp-fp8kv',
      backend: 'ascend',
      hardware: '8× Ascend 910C',
      modelFamily: 'DeepSeek-V4.1',
      gateVerdict: 'FAIL',
      humanStatus: 'rejected',
      reviewer: 'Evalith 自动阻断',
      isAgentBaseline: false,
      reusedByAgentCount: 1,
      createdAt: '2026-12-22 14:12',
      metrics: { ttftMs: 215, tpotMs: 14.1, tps: 70.9, itlP99Ms: 28.4, apcHitPct: 89.4, logprobMaxDiff: 0.084 },
      summary: 'logprob-probe 检出 0.084 概率漂移触发 Fail-Stop；留档供 Agent 规避同类型静态 scale 量化错误。',
    },
    {
      id: 'RCP-20261221-028',
      pipelineId: 'xf-20261221-06',
      title: 'Qwen4-35B-A3B · Hygon DCU BW1000 BF16 TP8 签核报告',
      engineVersion: 'XEngine main@ff85b8d + patch#d11',
      backend: 'dcu',
      hardware: '8× DCU BW1000_H',
      modelFamily: 'Qwen4',
      gateVerdict: 'PASS',
      humanStatus: 'approved',
      reviewer: '李鹏',
      isAgentBaseline: true,
      reusedByAgentCount: 3,
      createdAt: '2026-12-22 18:25',
      metrics: { ttftMs: 162, tpotMs: 12.6, tps: 79.4, itlP99Ms: 19.2, apcHitPct: 95.8, logprobMaxDiff: 0.0019 },
      summary: '修复 SkinnyGEMV C5 cliff 后吞吐 +46.7%，人工验收通过并设为 DCU Qwen4 下一轮优化默认基线。',
    },
    {
      id: 'RCP-20261220-019',
      pipelineId: 'xf-20261223-02',
      title: 'DeepSeek-V4.1-Flash · RTX 6000D 上一轮签核基线',
      engineVersion: 'XEngine v1.6.4@77c4ce5',
      backend: 'sm120',
      hardware: '8× RTX 6000D',
      modelFamily: 'DeepSeek-V4.1',
      gateVerdict: 'PASS',
      humanStatus: 'approved',
      reviewer: '李鹏',
      isAgentBaseline: true,
      reusedByAgentCount: 6,
      createdAt: '2026-12-20 19:40',
      metrics: { ttftMs: 297, tpotMs: 14.4, tps: 68.1, itlP99Ms: 23.1, apcHitPct: 90.4, logprobMaxDiff: 0.0091 },
      summary: '上一轮生产基线，已被 Agent 自动读取 6 次用于对比新一代 MXFP4 + DSpark K=5 演进收益。',
    },
    {
      id: 'RCP-20261219-012',
      pipelineId: 'xf-20261223-01',
      title: 'Qwen4-35B-A3B · RTX 5090 上一轮签核基线',
      engineVersion: 'XEngine v1.6.4@77c4ce5',
      backend: 'sm120',
      hardware: '2× RTX 5090',
      modelFamily: 'Qwen4',
      gateVerdict: 'PASS',
      humanStatus: 'approved',
      reviewer: '杨家玮',
      isAgentBaseline: true,
      reusedByAgentCount: 5,
      createdAt: '2026-12-19 17:10',
      metrics: { ttftMs: 167, tpotMs: 11.2, tps: 89.2, itlP99Ms: 19.6, apcHitPct: 93.1, logprobMaxDiff: 0.0072 },
      summary: 'RTX 5090 Qwen4 家族历史签核基线，已作为本轮 Agent 自动验证与提速判定标尺。',
    },
  ],

  agentTasks: [
    {
      id: 'AGT-20261223-01',
      pipelineId: 'xf-20261223-02',
      title: '修复 DeepSeek-V4.1 并发 32 路工具调用 JSON 截断与 ITL 抖动',
      triggerSource: '人工验收反馈（李鹏 · 16:08）',
      userFeedback: '并发 32 路长对话测试中，第 6 轮之后工具调用 JSON 偶发少闭合括号，且流式输出尾延迟 ITL p99 抖动到 68ms，无法上线。',
      status: 'running', // running | paused | completed | failed
      loadedReports: ['RCP-20261220-019 (签核基线)', 'RCP-20261223-039 (失败留档)'],
      currentStep: 3,
      steps: [
        { title: '自动读取历史报告与 FactLedger', status: 'done', time: '16:08:14', detail: '已加载 RCP-20261220-019 精度/性能基线与 2 条历史 constrained-decoding 教训。' },
        { title: 'Evalith 生成最小复现探针', status: 'done', time: '16:12:40', detail: '自动构造 32 并发 8 轮工具调用复现脚本，3/3 复现截断，定位到 STEP_FLAG_DEVICE_TOKENS 与 grammar bitmask 竞争。' },
        { title: 'Evolith Surgical Repair 与热筛 / AB-BA', status: 'active', time: '16:29:05', detail: '生成补丁 #22（隔离 constrained step 异步 token 重叠），热筛通过，正在 8×6000D 跑第 2/3 轮冷容器 AB/BA 验证。' },
        { title: 'Evalith 全量回归并推回人工确认', status: 'pending', time: '待执行', detail: '回归通过后自动生成新 ReceiptV1 并通知提交人重新人工试测。' },
      ],
      abbaResult: {
        roundsCompleted: 2,
        roundsTotal: 3,
        baselineItlP99: '68.4 ms',
        candidateItlP99: '19.4 ms (-71.6%)',
        jsonTruncRate: '12.5% → 0.0%',
        throughputImpact: '89.3 → 87.9 tok/s (-1.5%, 远优于基线 68.1)',
      },
      patchDiff: `--- a/crates/xe-scheduler/src/step_plan.rs
+++ b/crates/xe-scheduler/src/step_plan.rs
@@ -184,6 +184,10 @@ impl StepPlanner {
     let mut flags = StepFlags::DEVICE_TOKENS;
+    // Agent Fix #22: Disable async device-token overlap when active tool/JSON grammar mask exists
+    if batch.iter().any(|r| r.has_tool_grammar() || r.response_format.is_some()) {
+        flags.remove(StepFlags::DEVICE_TOKENS);
+        flags.insert(StepFlags::SYNC_GRAMMAR_MASK);
+    }`,
    },
    {
      id: 'AGT-20261222-09',
      pipelineId: 'xf-20261223-01',
      title: 'Qwen4-35B-A3B RTX 5090 新版本发布后自动验证与提速演化',
      triggerSource: '新版本发布触发（XEngine main@ff85b8d）',
      userFeedback: '自动流程：对比历史基线 RCP-20261219-012 完成全量验证并搜索 SM120 FP8 吞吐优化空间，达标后推入人工验收台。',
      status: 'completed',
      loadedReports: ['RCP-20261219-012 (签核基线)'],
      currentStep: 4,
      steps: [
        { title: '自动读取历史报告与基线约束', status: 'done', time: '12-23 11:02', detail: '锁定基线 TTFT ≤ 167ms、TPS ≥ 89.2、logprob ≤ 0.030。' },
        { title: 'Evalith 基准验证与瓶颈剖析', status: 'done', time: '12-23 11:34', detail: 'StepPhaseMap 显示 Decode MoE gate+up 占 41% 耗时。' },
        { title: 'Evolith 自动补丁演化 (#e11 → #e14)', status: 'done', time: '12-23 14:50', detail: '热筛淘汰 6 个无效补丁，Auto-Compose 合并 FP8 MoE + MTP-3，AB/BA 3 轮提速 +51.4%。' },
        { title: 'Evalith 全量验收并推入人工确认', status: 'done', time: '12-23 16:45', detail: '签发 RCP-20261223-041，已推送至人工验收台等待签核。' },
      ],
      abbaResult: {
        roundsCompleted: 3,
        roundsTotal: 3,
        baselineItlP99: '19.6 ms',
        candidateItlP99: '14.2 ms (-27.6%)',
        jsonTruncRate: '0.0% → 0.0%',
        throughputImpact: '89.2 → 135.1 tok/s (+51.4%)',
      },
      patchDiff: `--- a/worker/xengine_worker/runners/qwen4_sm120.py
+++ b/worker/xengine_worker/runners/qwen4_sm120.py
@@ -412,8 +412,11 @@ class Qwen4StepRunner:
-        hidden = self.moe_gate_up_fallback(normed, router_logits)
+        hidden = flashinfer_sm120_fp8_moe_fused(
+            normed, self.w13_fp8, self.w13_scale, router_logits,
+            block_m=64, enable_pdl=True
+        )`,
    },
  ],

  releases: [
    {
      id: 'REL-20261222-01',
      pipelineId: 'xf-20261222-04',
      reportId: 'RCP-20261222-036',
      name: 'xengine-sm120:mimo-9b-m04',
      model: 'MiMo-V2.6-Distill-Qwen-9B (BF16)',
      backend: 'sm120',
      hardware: '1× RTX 5090',
      imageUri: 'registry.internal/xforge/xengine-sm120:mimo-9b-m04',
      digest: 'sha256:9f84b1e7c3a04d2188e9a3c41f72b10e',
      size: '21.8 GB',
      privacyScan: '通过 (0 敏感路径/凭据)',
      eulaBadge: 'SM120 完整镜像',
      approvedBy: '杨家玮',
      approvedAt: '2026-12-22 21:15',
      tps: '243.9 tok/s (+41.5%)',
      composeYaml: `services:
  xengine-mimo-9b:
    image: registry.internal/xforge/xengine-sm120:mimo-9b-m04
    runtime: nvidia
    deploy:
      resources:
        reservations:
          devices:
            - driver: nvidia
              count: 1
              capabilities: [gpu]
    ports:
      - "8000:8000"
    volumes:
      - /models/MiMo-V2.6-Distill-Qwen-9B:/model:ro
    command: >
      xengine-serve --model-dir /model --backend sm120 --world-size 1
      --precision bf16 --enable-apc --cuda-graph --port 8000`,
    },
    {
      id: 'REL-20261222-02',
      pipelineId: 'xf-20261221-06',
      reportId: 'RCP-20261221-028',
      name: 'xengine-dcu:qwen4-bf16-d11',
      model: 'Qwen4-35B-A3B (BF16 + MTP-3)',
      backend: 'dcu',
      hardware: '8× DCU BW1000_H',
      imageUri: 'registry.internal/xforge/xengine-dcu:qwen4-bf16-d11',
      digest: 'sha256:4c21a098fd72e6b1124f887d92e51b3a',
      size: '25.2 GB',
      privacyScan: '通过 (0 敏感路径/凭据)',
      eulaBadge: 'DCU DTK 镜像',
      approvedBy: '李鹏',
      approvedAt: '2026-12-22 18:30',
      tps: '79.4 tok/s (+46.7%)',
      composeYaml: `services:
  xengine-qwen4-dcu:
    image: registry.internal/xforge/xengine-dcu:qwen4-bf16-d11
    devices:
      - /dev/kfd:/dev/kfd
      - /dev/mkfd:/dev/mkfd
      - /dev/dri:/dev/dri
    ports:
      - "8000:8000"
    volumes:
      - /models/Qwen4-35B-A3B-BF16:/model:ro
    command: >
      xengine-serve --model-dir /model --backend dcu --world-size 8
      --precision bf16 --spec-method mtp --mtp-steps 3 --enable-apc --port 8000`,
    },
  ],

  trendSeries: [
    { label: 'v1.6.2', qwen4Tps: 74.0, dsTps: 56.2, dcuTps: 48.0 },
    { label: 'v1.6.4', qwen4Tps: 89.2, dsTps: 68.1, dcuTps: 54.1 },
    { label: 'r#08', qwen4Tps: 104.5, dsTps: 75.4, dcuTps: 63.8 },
    { label: 'r#11', qwen4Tps: 112.6, dsTps: 81.0, dcuTps: 79.4 },
    { label: 'r#14', qwen4Tps: 135.1, dsTps: 87.9, dcuTps: 79.4 },
  ],
};

const STORAGE_KEY = 'xforge_state_v1';

export function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.pipelines) && Array.isArray(parsed.reports)) {
        return parsed;
      }
    }
  } catch (_) {
    // ignore storage errors
  }
  return structuredClone(INITIAL_STATE);
}

export function saveState(state) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (_) {
    // ignore quota errors
  }
}

export function resetState() {
  localStorage.removeItem(STORAGE_KEY);
  return structuredClone(INITIAL_STATE);
}
