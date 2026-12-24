// 优化战役与任务中心 — 约束任务书 + 硬件物理极限(Roofline) + 外部测试报告/竞品对标 + 多轮本地Git迭代 + 一体化校验立基线流水线
import { icon } from '../components/icons.js';
import {
  emptyState,
  escapeHtml,
  fmtDate,
  fmtNum,
  neutralTag,
  statusTag,
} from '../components/primitives.js';

const MODE_LABELS = {
  onboarding_baseline: '① 校验 + 首次部署立基线',
  baseline_capture: '① 校验 + 首次部署立基线',
  deploy_preflight: '① 仅离线能力预检',
  preflight_only: '① 仅离线能力预检',
  day0_bringup: '① Day-0 能力预检',
  iteration_smoke: '② 多轮迭代快检 (Smoke)',
  candidate_verify: '③ 正式回归验收',
  evalith_verify: '③ 正式回归验收',
  evolve_and_verify: '③ 正式回归验收',
};

const MODE_CARDS = [
  {
    id: 'onboarding_baseline',
    badge: '阶段 ① · 默认一体化',
    title: '能力校验 + 首次部署立基线',
    desc: '先跑 capabilities 能力校验，通过后直接自动拉起受管沙箱完成首次部署并跑 Evalith 立基线（无需分两次手动发起）。',
    defaultNameSuffix: '首次校验与基线确认',
    defaultKeepSandbox: false,
  },
  {
    id: 'iteration_smoke',
    badge: '阶段 ② · 多轮快检',
    title: '多轮演化迭代快检 (Smoke)',
    desc: '针对本地 Git 演化分支的本轮改动做分钟级快检对比基线，快速淘汰精度异常或性能退化，跑完自动释卡。',
    defaultNameSuffix: '迭代快检',
    defaultKeepSandbox: false,
  },
  {
    id: 'candidate_verify',
    badge: '阶段 ③ · 正式验收',
    title: '优化后正式回归验收',
    desc: '冷容器按约束任务书跑全量 Evalith 对比基线与物理极限，保留沙箱直推「人工验收台」真机试测签核。',
    defaultNameSuffix: '正式回归验收',
    defaultKeepSandbox: true,
  },
];

const EXT_CACHE_LABELS = {
  none: '仅 GPU HBM 显存',
  yanrong_yrcloudfile: '焱融存储 (YRCloudFile) 外置 KV 池',
  dram_nvme: '主机 DRAM + NVMe 分级卸载',
  custom: '自定义外置存储 KV 池',
};

const ROUND_DECISION_MAP = {
  planned: ['待执行', 'neutral'],
  running: ['验证中', 'navy'],
  awaiting_review: ['待人工验收', 'warning'],
  promoted: ['已晋级基线', 'success'],
  kept: ['保留有效', 'info'],
  reverted_dead_end: ['死胡同 · 已回滚', 'error'],
  rejected: ['未达标 / 退回', 'error'],
};

function taskStatusTag(st) {
  const map = {
    queued: ['排队中', 'info'],
    running: ['执行中', 'navy'],
    awaiting_review: ['待人工验收', 'warning'],
    completed: ['已完成', 'success'],
    failed: ['执行失败', 'error'],
    cancelled: ['已取消', 'neutral'],
  };
  const [lbl, tone] = map[st] || [st, 'neutral'];
  return statusTag(lbl, tone, true);
}

function verdictBadge(v) {
  if (!v) return '';
  if (v === 'ACCEPTED' || v === 'BASELINE_OK' || v === 'PASSED' || v === 'SMOKE_OK') return statusTag(v, 'success', false);
  if (v === 'REJECTED' || v === 'GATE_FAILED') return statusTag(v, 'error', false);
  return statusTag(v, 'warning', false);
}

function sandboxStatusTag(s) {
  const map = {
    running: ['运行中', 'success'],
    starting: ['启动中', 'navy'],
    stopped: ['已释放', 'neutral'],
    error: ['异常', 'error'],
  };
  const [lbl, tone] = map[s.status] || [s.status, 'neutral'];
  return statusTag(lbl, tone, true);
}

function deriveTaskSteps(t) {
  const isPreflight = t.only_preflight || t.task_mode === 'deploy_preflight' || t.task_mode === 'preflight_only';
  const stepNames = isPreflight
    ? ['锁定本地代码', '离线 capabilities 预检', '输出预检结论']
    : ['锁定本地代码', '能力预检', '自动首次部署/冷启沙箱', 'Evalith 门控与压测', '回写战役与基线'];

  const cur = (t.current_step || '').toLowerCase();
  const logs = (t.logs || '').toLowerCase();
  const combined = `${cur}\n${logs}`;
  let activeIdx = 0;

  if (isPreflight) {
    if (t.status === 'completed') activeIdx = 3;
    else if (combined.includes('capabilities') || combined.includes('预检')) activeIdx = 1;
    else activeIdx = 0;
  } else {
    if (t.status === 'completed' || t.status === 'awaiting_review') activeIdx = 5;
    else if (combined.includes('receipt') || combined.includes('入库') || combined.includes('验收')) activeIdx = 4;
    else if (combined.includes('evalith') || combined.includes('门控') || combined.includes('压测')) activeIdx = 3;
    else if (combined.includes('沙箱') || combined.includes('sandbox') || combined.includes('/ready') || combined.includes('容器')) activeIdx = 2;
    else if (combined.includes('capabilities') || combined.includes('预检')) activeIdx = 1;
    else activeIdx = 0;
  }

  return stepNames.map((label, idx) => {
    let state = 'todo';
    if (idx < activeIdx) state = 'done';
    else if (idx === activeIdx) {
      if (t.status === 'failed') state = 'error';
      else if (t.status === 'cancelled') state = 'todo';
      else if (t.status === 'completed' || t.status === 'awaiting_review') state = 'done';
      else state = 'active';
    }
    return { label, state };
  });
}

function pctBar(pct, tone = 'var(--c-accent)') {
  const v = Math.max(0, Math.min(100, Number(pct || 0)));
  return `
    <div style="height:6px;border-radius:999px;background:var(--c-surface-2);overflow:hidden;margin-top:6px;">
      <div style="height:100%;width:${v}%;background:${tone};border-radius:999px;transition:width .25s;"></div>
    </div>
  `;
}

export function initTaskForm(ctx, opts = {}) {
  const allowedMachines = (ctx.data.machines || []).filter((m) => m.auth_status !== 'forbidden');
  const weights = ctx.data.weights || [];
  const images = ctx.data.baseImages || [];
  const cvs = ctx.data.componentVersions || [];
  const suites = ctx.data.evalithSuites || [];
  const receipts = ctx.data.receipts || [];
  const campaigns = ctx.data.campaigns || [];

  const boundCamp = opts.campaign_id ? campaigns.find((c) => c.id === opts.campaign_id) : null;
  const boundRound = boundCamp && opts.round_id ? (boundCamp.rounds || []).find((r) => r.id === opts.round_id) : null;

  const defaultMachineId = opts.machine_id || boundCamp?.machine_id || allowedMachines[0]?.id || '';
  const defaultMachine = allowedMachines.find((m) => m.id === defaultMachineId);
  const machineWeights = weights.filter((w) => w.machine_id === defaultMachineId);
  const defaultWeight = weights.find((w) => w.id === (opts.weight_id || boundCamp?.weight_id)) || machineWeights[0] || weights[0];
  const defaultImg = images.find((i) => i.id === boundCamp?.base_image_id)
    || images.find((i) => i.is_default && (!defaultMachine || i.backend === defaultMachine.backend))
    || images.find((i) => i.is_default)
    || images[0];

  const mode = opts.task_mode || 'onboarding_baseline';
  const modeCard = MODE_CARDS.find((c) => c.id === mode) || MODE_CARDS[0];

  let defaultGpu = boundCamp?.gpu_indices || '0';
  if (!boundCamp?.gpu_indices && defaultMachine?.lastProbe?.gpus?.length) {
    const freeGpu = defaultMachine.lastProbe.gpus.find((g) => (g.memUsedMiB || 0) < 4096);
    if (freeGpu !== undefined) defaultGpu = String(freeGpu.index);
  }

  const defBase = boundCamp?.baseline_receipt_id
    || receipts.find((r) => r.isAgentBaseline && r.hasRawReceipt)?.id
    || receipts.find((r) => r.isAgentBaseline)?.id
    || '';

  return {
    campaign_id: boundCamp?.id || '',
    round_id: boundRound?.id || '',
    round_title: opts.round_title || boundRound?.title || '',
    round_hypothesis: opts.round_hypothesis || boundRound?.hypothesis || '',
    round_ladder_level: opts.round_ladder_level || boundRound?.ladder_level || (mode === 'onboarding_baseline' ? 'Baseline' : 'L1'),
    name: opts.name || (defaultWeight ? `${defaultWeight.name} · ${boundRound ? `Round #${boundRound.round_no} ${boundRound.title}` : modeCard.defaultNameSuffix}` : modeCard.defaultNameSuffix),
    task_mode: mode,
    only_preflight: Boolean(opts.only_preflight),
    machine_id: defaultMachineId,
    gpu_indices: opts.gpu_indices || defaultGpu,
    weight_id: defaultWeight?.id || '',
    base_image_id: defaultImg?.id || '',
    xengine_version_id: boundCamp?.xengine_version_id || cvs.find((c) => c.component === 'xengine' && c.is_default)?.id || cvs.find((c) => c.component === 'xengine')?.id || '',
    evolith_version_id: boundCamp?.evolith_version_id || cvs.find((c) => c.component === 'evolith' && c.is_default)?.id || cvs.find((c) => c.component === 'evolith')?.id || '',
    evalith_version_id: boundCamp?.evalith_version_id || cvs.find((c) => c.component === 'evalith' && c.is_default)?.id || cvs.find((c) => c.component === 'evalith')?.id || '',
    baseline_receipt_id: defBase,
    suite_id: opts.suite_id || (mode === 'iteration_smoke' ? 'quick_smoke' : (suites[0]?.id || 'quick_smoke')),
    auto_create_sandbox: true,
    keep_sandbox_for_review: modeCard.defaultKeepSandbox,
    sandbox_id: '',
    sandbox_endpoint: '',
    enable_greedy_probe: false,
    enable_logprob_probe: false,
    max_model_len: boundCamp?.target_context_len || 32768,
    max_seqs: boundCamp?.target_concurrency || 16,
    kv_cache_dtype: boundCamp?.kv_cache_dtype || 'auto',
    external_cache_type: boundCamp?.external_cache_type || 'none',
    external_cache_path: boundCamp?.external_cache_path || '',
    extra_args: '',
    showAdvanced: false,
  };
}

function renderTaskSubnav(ctx, activeView) {
  const campaigns = ctx.data.campaigns || [];
  const tasks = ctx.data.tasks || [];
  const sandboxes = ctx.data.sandboxes || [];
  const runningSbxs = sandboxes.filter((s) => s.status === 'running' || s.status === 'starting');
  const activeTaskCount = tasks.filter((t) => t.status === 'running' || t.status === 'queued').length;

  return `
    <div class="page-subnav">
      <div class="pill-tabs" role="tablist">
        <button type="button" class="pill-tab ${activeView === 'campaigns' ? 'active' : ''}" data-task-view="campaigns">
          优化战役与物理极限 <span class="tab-count">${campaigns.length}</span>
        </button>
        <button type="button" class="pill-tab ${activeView === 'tasks' ? 'active' : ''}" data-task-view="tasks">
          执行任务队列 <span class="tab-count">${tasks.length}${activeTaskCount ? ` · ${activeTaskCount}运行` : ''}</span>
        </button>
        <button type="button" class="pill-tab ${activeView === 'sandboxes' ? 'active' : ''}" data-task-view="sandboxes">
          受管沙箱容器 <span class="tab-count">${runningSbxs.length}/${sandboxes.length}</span>
        </button>
        <button type="button" class="pill-tab ${activeView === 'create' ? 'active' : ''}" data-task-view="create">
          ${icon('play', 13)} 新建执行任务
        </button>
      </div>
      <div class="flex-row">
        <button type="button" class="btn" data-open-campaign-form="new" data-campaign-trigger="tester_report">
          ${icon('upload', 14)} 导入测试报告发起优化
        </button>
        <button type="button" class="btn btn-primary" data-open-campaign-form="new" data-campaign-trigger="initial_onboarding">
          ${icon('plus', 14)} 新建优化战役
        </button>
      </div>
    </div>
  `;
}

function renderCampaignOverview(ctx) {
  const campaigns = ctx.data.campaigns || [];
  const receipts = ctx.data.receipts || [];
  const tasks = ctx.data.tasks || [];

  if (campaigns.length === 0) {
    return `
      <div class="page-body">
        ${emptyState({
          title: '尚未建立推理引擎优化战役',
          description: '建议先创建一个「优化战役」：明确工程约束任务书（卡数、上下文长度、KV 池大小、是否启用焱融存储外置 Cache、SLO 红线），系统将自动计算这台机器的硬件物理极限（Roofline），并引导完成「能力校验 → 首次部署立基线 → 多轮本地 Git 迭代优化 → 人工验收签核」。',
          actionHtml: `
            <div class="flex-row" style="gap:10px;justify-content:center;flex-wrap:wrap;">
              <button type="button" class="btn btn-primary" data-open-campaign-form="new" data-campaign-trigger="initial_onboarding">${icon('plus', 14)} 创建首个优化战役（约束任务书 + 物理极限）</button>
              <button type="button" class="btn" data-open-campaign-form="new" data-campaign-trigger="tester_report">${icon('upload', 14)} 从测试人员报告发起优化</button>
              <button type="button" class="btn" data-task-view="create">${icon('play', 14)} 直接发起单次任务</button>
            </div>
          `,
        })}
      </div>
    `;
  }

  if (!ctx.ui.activeCampaignId || !campaigns.some((c) => c.id === ctx.ui.activeCampaignId)) {
    ctx.ui.activeCampaignId = campaigns[0].id;
  }
  const camp = campaigns.find((c) => c.id === ctx.ui.activeCampaignId) || campaigns[0];
  const rf = camp.roofline || {};
  const hw = rf.hardware || {};
  const mp = rf.model || {};
  const dec = rf.decodeRoofline || {};
  const pre = rf.prefillRoofline || {};
  const cap = rf.capacityRoofline || {};
  const curM = rf.currentMetrics || {};
  const baseM = rf.baselineMetrics || {};
  const recs = rf.recommendations || {};
  const sloChecks = rf.sloChecks || [];
  const competitors = camp.competitor_baselines || [];
  const rounds = camp.rounds || [];
  const deadEnds = rounds.filter((r) => r.decision === 'reverted_dead_end' || (r.decision === 'rejected' && r.dead_end_reason));

  const campStatus = camp.status === 'milestone_signed'
    ? statusTag('阶段签核达标 · 可继续迭代', 'success', true)
    : camp.status === 'archived'
      ? statusTag('已归档', 'neutral', false)
      : statusTag('优化演进中', 'navy', true);

  const hasBaseline = Boolean(camp.baseline_receipt_id);
  const nextRoundNo = rounds.length + 1;

  return `
    <div class="page-body">
      <!-- 战役选择器 -->
      <div class="flex-row" style="gap:8px;flex-wrap:wrap;margin-bottom:14px;">
        ${campaigns.map((c) => {
          const isAct = c.id === camp.id;
          return `
            <button type="button" class="btn ${isAct ? 'btn-primary' : ''}" data-select-campaign="${escapeHtml(c.id)}" style="gap:6px;">
              <span>${escapeHtml(c.name)}</span>
              <span class="text-xs font-mono" style="opacity:0.85;">${escapeHtml(c.machine_name || '')} · ${c.target_gpu_count}卡 · ${(c.rounds || []).length}轮</span>
            </button>
          `;
        }).join('')}
      </div>

      <!-- 1. 战役总览 & 工程约束任务书 (Optimization Charter) -->
      <div class="card-l2" style="margin-bottom:16px;">
        <div class="card-header" style="flex-wrap:wrap;gap:10px;">
          <div>
            <div class="flex-row" style="gap:8px;flex-wrap:wrap;">
              <h2 class="card-title" style="font-size:17px;">${escapeHtml(camp.name)}</h2>
              ${campStatus}
              ${camp.trigger_source === 'tester_report' ? statusTag('测试报告驱动', 'warning', false) : neutralTag('首次接入优化')}
              ${camp.external_cache_type && camp.external_cache_type !== 'none' ? statusTag(EXT_CACHE_LABELS[camp.external_cache_type] || camp.external_cache_type, 'info', false) : ''}
            </div>
            <div class="card-subtitle" style="margin-top:4px;">
              算力机：<strong>${escapeHtml(camp.machine_name || camp.machine_id)}</strong>（${escapeHtml(hw.label || camp.machine_backend || '')}） ·
              模型权重：<strong>${escapeHtml(camp.weight_name || camp.weight_id)}</strong>（${mp.weightGb || '—'} GB · ${mp.weightDtype || ''}） ·
              ${camp.evo_branch ? `本地演化分支：<code class="font-mono">${escapeHtml(camp.evo_branch)}</code>` : '尚未绑定本地 Git 演化分支'}
            </div>
          </div>
          <div class="flex-row" style="gap:6px;flex-wrap:wrap;">
            ${!hasBaseline ? `
              <button type="button" class="btn btn-primary" data-launch-campaign-task="${escapeHtml(camp.id)}" data-launch-mode="onboarding_baseline">
                ${icon('play', 14)} ① 校验并首次部署立基线
              </button>
            ` : `
              <button type="button" class="btn btn-primary" data-open-round-form="${escapeHtml(camp.id)}">
                ${icon('plus', 14)} 开启 Round #${nextRoundNo} 优化
              </button>
              <button type="button" class="btn" data-launch-campaign-task="${escapeHtml(camp.id)}" data-launch-mode="candidate_verify">
                ${icon('checkCircle', 14)} 发起正式回归验收
              </button>
            `}
            <button type="button" class="btn" data-open-competitor-form="${escapeHtml(camp.id)}">
              ${icon('upload', 14)} 录入测试报告 / 竞品基线
            </button>
            <button type="button" class="btn" data-open-campaign-form="${escapeHtml(camp.id)}">
              ${icon('edit', 14)} 编辑约束任务书
            </button>
            <button type="button" class="btn btn-sm" style="color:var(--c-error);" data-confirm-delete="campaign:${escapeHtml(camp.id)}" data-delete-label="${escapeHtml(camp.name)}">
              ${icon('trash', 13)}
            </button>
          </div>
        </div>

        <div class="card-body">
          <!-- 约束任务书核心参数条 -->
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(175px,1fr));gap:10px;margin-bottom:12px;">
            <div style="padding:10px 12px;border:1px solid var(--c-border);border-radius:var(--r-md);background:var(--c-surface-2);">
              <div class="text-xs text-muted">部署卡数与并行拓扑</div>
              <div class="font-mono" style="font-size:15px;font-weight:700;margin-top:3px;">${camp.target_gpu_count} 卡 · ${escapeHtml(camp.parallel_strategy || 'TP')}</div>
              <div class="text-xs text-subtle">GPU 卡槽：${escapeHtml(camp.gpu_indices || '0')}</div>
            </div>
            <div style="padding:10px 12px;border:1px solid var(--c-border);border-radius:var(--r-md);background:var(--c-surface-2);">
              <div class="text-xs text-muted">目标上下文与并发</div>
              <div class="font-mono" style="font-size:15px;font-weight:700;margin-top:3px;">${Math.round((camp.target_context_len || 32768) / 1024)}K · C=${camp.target_concurrency || 16}</div>
              <div class="text-xs text-subtle">KV 精度：${escapeHtml((camp.kv_cache_dtype || 'bf16').toUpperCase())} · 池 ${camp.kv_pool_gb ? `${camp.kv_pool_gb} GB` : '自动推导'}</div>
            </div>
            <div style="padding:10px 12px;border:1px solid var(--c-border);border-radius:var(--r-md);background:var(--c-surface-2);">
              <div class="text-xs text-muted">外置 KV Cache 存储期望</div>
              <div style="font-size:13px;font-weight:700;margin-top:3px;">${escapeHtml(EXT_CACHE_LABELS[camp.external_cache_type] || '仅 HBM')}</div>
              <div class="text-xs text-subtle truncate" title="${escapeHtml(camp.external_cache_path || '')}">
                ${camp.external_cache_type !== 'none' ? `${camp.external_cache_gb || 0} GB @ ${camp.external_cache_bw_gbps || 25} GB/s · ${escapeHtml(camp.external_cache_path || '未填挂载路径')}` : '纯 GPU 显存模式'}
              </div>
            </div>
            <div style="padding:10px 12px;border:1px solid var(--c-border);border-radius:var(--r-md);background:var(--c-surface-2);">
              <div class="text-xs text-muted">SLO 验收红线</div>
              <div class="font-mono" style="font-size:13px;font-weight:600;margin-top:4px;">
                TTFT ${camp.slo_ttft_ms ? `≤${camp.slo_ttft_ms}ms` : '未设'} · TPOT ${camp.slo_tpot_ms ? `≤${camp.slo_tpot_ms}ms` : '未设'}
              </div>
              <div class="text-xs text-subtle">吞吐 ${camp.slo_throughput_tps ? `≥${camp.slo_throughput_tps} tok/s` : '未设'}</div>
            </div>
          </div>

          ${sloChecks.length ? `
            <div class="flex-row" style="gap:8px;flex-wrap:wrap;margin-bottom:8px;">
              <span class="text-xs text-muted">当前最佳 vs SLO 红线：</span>
              ${sloChecks.map((sc) => statusTag(
                `${sc.key} ${sc.actual} (要求 ${sc.target})`,
                sc.passed === true ? 'success' : sc.passed === false ? 'error' : 'neutral',
                false,
              )).join('')}
            </div>
          ` : ''}

          ${camp.charter_notes ? `<div class="text-xs text-muted" style="padding:8px 10px;border-left:3px solid var(--c-accent);background:var(--c-surface-2);border-radius:4px;">工程期望备注：${escapeHtml(camp.charter_notes)}</div>` : ''}
        </div>
      </div>

      <!-- 2. 硬件物理极限 (Roofline) + 逼近与扩展物理极限路径 -->
      <div class="card-l2" style="margin-bottom:16px;">
        <div class="card-header">
          <div>
            <h3 class="card-title">硬件物理极限（Roofline）与天花板突破分析</h3>
            <div class="card-subtitle">
              基于实测硬件 ${escapeHtml(hw.label || '未知')} × ${hw.gpuCount || 1}（有效带宽 ${hw.effectiveBwGbps || '—'} GB/s · 有效算力 ${hw.effectiveTflops || '—'} TFLOPS · 总显存 ${hw.totalVramGb || '—'} GB）与模型真实元数据计算${hw.specExact ? '' : '（估算值）'}
            </div>
          </div>
          <div class="flex-row">
            ${curM.receiptId ? statusTag(`当前最佳：${curM.receiptId.slice(0, 14)}`, 'info', false) : statusTag('待建立首次实测基线', 'warning', false)}
          </div>
        </div>
        <div class="card-body">
          <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin-bottom:14px;">
            <!-- Decode 带宽墙 -->
            <div style="padding:12px;border:1px solid var(--c-border);border-radius:var(--r-md);">
              <div class="flex-between">
                <span class="text-xs text-muted" style="font-weight:600;">① Decode 显存带宽墙 (单流)</span>
                ${dec.mbuPct != null ? statusTag(`MBU ${dec.mbuPct}%`, dec.mbuPct >= 75 ? 'success' : dec.mbuPct >= 50 ? 'info' : 'warning', false) : neutralTag('待实测')}
              </div>
              <div class="font-mono" style="font-size:18px;font-weight:700;margin-top:6px;">
                ${dec.practicalTpotMs || '—'} ms <span class="text-xs text-muted" style="font-weight:400;">实用极限 (理论 ${dec.theoryTpotMs || '—'}ms)</span>
              </div>
              <div class="text-xs text-subtle" style="margin-top:3px;">
                极限单流：${dec.practicalTps || '—'} tok/s · 当前实测：<strong>${dec.currentTpotMs != null ? `${dec.currentTpotMs} ms (${dec.currentC1Tps} tok/s)` : '尚未实测'}</strong>
              </div>
              ${pctBar(dec.mbuPct, (dec.mbuPct || 0) >= 75 ? 'var(--c-success)' : 'var(--c-accent)')}
            </div>

            <!-- Prefill 算力墙 -->
            <div style="padding:12px;border:1px solid var(--c-border);border-radius:var(--r-md);">
              <div class="flex-between">
                <span class="text-xs text-muted" style="font-weight:600;">② Prefill 算力墙 (${Math.round((pre.refTokens || 8192) / 1024)}K 提示)</span>
                ${pre.mfuPct != null ? statusTag(`MFU ${pre.mfuPct}%`, pre.mfuPct >= 60 ? 'success' : 'info', false) : neutralTag('待实测')}
              </div>
              <div class="font-mono" style="font-size:18px;font-weight:700;margin-top:6px;">
                ${pre.practicalTtftMs || '—'} ms <span class="text-xs text-muted" style="font-weight:400;">实用极限 (理论 ${pre.theoryTtftMs || '—'}ms)</span>
              </div>
              <div class="text-xs text-subtle" style="margin-top:3px;">
                当前实测 TTFT：<strong>${pre.currentTtftMs != null ? `${pre.currentTtftMs} ms` : '尚未实测'}</strong>
                ${cap.externalApcTtftMs ? ` · 焱融 APC 命中突破值：<strong style="color:var(--c-success);">~${cap.externalApcTtftMs}ms</strong>` : ''}
              </div>
              ${pctBar(pre.mfuPct, (pre.mfuPct || 0) >= 60 ? 'var(--c-success)' : 'var(--c-info)')}
            </div>

            <!-- 容量与并发墙 -->
            <div style="padding:12px;border:1px solid var(--c-border);border-radius:var(--r-md);">
              <div class="flex-between">
                <span class="text-xs text-muted" style="font-weight:600;">③ 显存与外置 KV 容量墙</span>
                ${cap.externalCacheEnabled ? statusTag('已扩展外置池', 'success', false) : neutralTag('纯 HBM')}
              </div>
              <div class="font-mono" style="font-size:18px;font-weight:700;margin-top:6px;">
                ${cap.externalCacheEnabled ? `${cap.totalMaxConcurrency} 路` : `${cap.hbmMaxConcurrency || 0} 路`}
                <span class="text-xs text-muted" style="font-weight:400;">@${Math.round((cap.targetContextLen || 32768) / 1024)}K (目标 ${cap.targetConcurrency} 路)</span>
              </div>
              <div class="text-xs text-subtle" style="margin-top:3px;">
                纯 HBM 可用 KV ${cap.availableHbmKvGb || 0}GB (${cap.hbmMaxConcurrency || 0}路) · 每 1K token 占 ${cap.kvMbPer1kTokens || '—'} MB
              </div>
              ${pctBar(Math.min(100, ((cap.externalCacheEnabled ? cap.totalMaxConcurrency : cap.hbmMaxConcurrency) / Math.max(1, cap.targetConcurrency)) * 100), (cap.externalCacheEnabled ? cap.totalMaxConcurrency : cap.hbmMaxConcurrency) >= cap.targetConcurrency ? 'var(--c-success)' : 'var(--c-warning)')}
            </div>
          </div>

          <!-- 逼近极限 vs 扩展极限 vs 竞品反超 -->
          <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;">
            <div style="padding:10px 12px;border-radius:var(--r-md);background:var(--c-surface-2);border:1px solid var(--c-border);">
              <div class="text-xs" style="font-weight:700;color:var(--c-ink);margin-bottom:6px;">如何逼近当前物理极限（L1 / L3）</div>
              <ul style="margin:0;padding-left:16px;font-size:12px;color:var(--c-muted);line-height:1.6;">
                ${(recs.approaching || []).map((t) => `<li>${escapeHtml(t)}</li>`).join('') || '<li>采集首次基线后自动生成诊断建议</li>'}
              </ul>
            </div>
            <div style="padding:10px 12px;border-radius:var(--r-md);background:var(--c-surface-2);border:1px solid var(--c-border);">
              <div class="text-xs" style="font-weight:700;color:var(--c-ink);margin-bottom:6px;">如何扩展/突破物理极限（L2 / L4）</div>
              <ul style="margin:0;padding-left:16px;font-size:12px;color:var(--c-muted);line-height:1.6;">
                ${(recs.expanding || []).map((t) => `<li>${escapeHtml(t)}</li>`).join('')}
              </ul>
            </div>
            <div style="padding:10px 12px;border-radius:var(--r-md);background:var(--c-surface-2);border:1px solid var(--c-border);">
              <div class="text-xs" style="font-weight:700;color:var(--c-ink);margin-bottom:6px;">竞品对标与测试报告反超策略</div>
              <ul style="margin:0;padding-left:16px;font-size:12px;color:var(--c-muted);line-height:1.6;">
                ${(recs.competitor || []).length
                  ? recs.competitor.map((t) => `<li>${escapeHtml(t)}</li>`).join('')
                  : '<li>点击右上角「录入测试报告 / 竞品基线」导入 vLLM/SGLang 或测试人员报告，系统将自动计算逐项差距。</li>'}
              </ul>
            </div>
          </div>
        </div>
      </div>

      <!-- 3. 外部测试报告 / 竞品基线对标表 -->
      <div class="card-l2" style="margin-bottom:16px;">
        <div class="card-header">
          <div>
            <h3 class="card-title">多维性能标尺对照（初始基线 vs 外部测试报告/竞品 vs 当前最佳 vs 物理极限）</h3>
            <div class="card-subtitle">支持测试人员随时提交新的测试报告，驱动新一轮定向优化</div>
          </div>
          <button type="button" class="btn btn-sm" data-open-competitor-form="${escapeHtml(camp.id)}">${icon('plus', 13)} 录入测试报告 / 竞品</button>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>标尺来源</th>
                <th>引擎 / 版本</th>
                <th>上下文 / 并发</th>
                <th>TTFT P50</th>
                <th>TPOT P50</th>
                <th>峰值吞吐</th>
                <th>说明 / 备注</th>
                <th class="col-actions">操作</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>${statusTag('硬件实用极限', 'navy', false)}</td>
                <td class="text-xs">${escapeHtml(hw.label || '—')} × ${hw.gpuCount || 1}</td>
                <td class="font-mono text-xs">${Math.round((cap.targetContextLen || 32768) / 1024)}K · C=${cap.targetConcurrency}</td>
                <td class="font-mono text-xs">${pre.practicalTtftMs ? `${pre.practicalTtftMs} ms` : '—'}</td>
                <td class="font-mono text-xs">${dec.practicalTpotMs ? `${dec.practicalTpotMs} ms` : '—'}</td>
                <td class="font-mono text-xs">单流 ${dec.practicalTps || '—'} tok/s</td>
                <td class="text-xs text-muted">80% 带宽 / 68% 算力实用天花板</td>
                <td class="col-actions">—</td>
              </tr>
              <tr>
                <td>${statusTag('XEngine 初始基线', baseM.receiptId ? 'info' : 'neutral', false)}</td>
                <td class="font-mono text-xs">${escapeHtml(baseM.version || '尚未采集')}</td>
                <td class="font-mono text-xs">${Math.round((camp.target_context_len || 32768) / 1024)}K · C=${camp.target_concurrency}</td>
                <td class="font-mono text-xs">${baseM.ttftMs != null ? `${baseM.ttftMs} ms` : '—'}</td>
                <td class="font-mono text-xs">${baseM.tpotMs != null ? `${baseM.tpotMs} ms` : '—'}</td>
                <td class="font-mono text-xs">${baseM.throughputTps != null ? `${baseM.throughputTps} tok/s` : '—'}</td>
                <td class="text-xs text-muted">${baseM.receiptId ? `Run: ${escapeHtml(baseM.receiptId)}` : '请点击「① 校验并首次部署立基线」'}</td>
                <td class="col-actions">
                  ${baseM.receiptId
                    ? `<button type="button" class="btn btn-sm" data-open-receipt="${escapeHtml(baseM.receiptId)}">查看报告</button>`
                    : `<button type="button" class="btn btn-sm btn-primary" data-launch-campaign-task="${escapeHtml(camp.id)}" data-launch-mode="onboarding_baseline">立即立基线</button>`}
                </td>
              </tr>
              ${curM.receiptId && curM.receiptId !== baseM.receiptId ? `
                <tr style="background:rgba(16,185,129,0.05);">
                  <td>${statusTag('XEngine 当前最佳', 'success', false)}</td>
                  <td class="font-mono text-xs">${escapeHtml(curM.version || 'XEngine')}</td>
                  <td class="font-mono text-xs">${Math.round((camp.target_context_len || 32768) / 1024)}K · C=${camp.target_concurrency}</td>
                  <td class="font-mono text-xs"><strong>${curM.ttftMs != null ? `${curM.ttftMs} ms` : '—'}</strong></td>
                  <td class="font-mono text-xs"><strong>${curM.tpotMs != null ? `${curM.tpotMs} ms` : '—'}</strong></td>
                  <td class="font-mono text-xs"><strong>${curM.throughputTps != null ? `${curM.throughputTps} tok/s` : '—'}</strong></td>
                  <td class="text-xs text-muted">Run: ${escapeHtml(curM.receiptId)} · MBU ${dec.mbuPct ?? '—'}%</td>
                  <td class="col-actions"><button type="button" class="btn btn-sm" data-open-receipt="${escapeHtml(curM.receiptId)}">查看报告</button></td>
                </tr>
              ` : ''}
              ${competitors.map((cb) => `
                <tr>
                  <td>${cb.source_type === 'tester_report' ? statusTag('测试人员报告', 'warning', false) : neutralTag('外部竞品基线')}</td>
                  <td class="text-xs"><strong>${escapeHtml(cb.engine || '外部引擎')}</strong><div class="text-subtle">${escapeHtml(cb.title || '')}</div></td>
                  <td class="font-mono text-xs">${cb.context_len ? `${Math.round(cb.context_len / 1024)}K` : '—'} · C=${cb.concurrency || '—'}</td>
                  <td class="font-mono text-xs">${cb.ttft_ms != null ? `${cb.ttft_ms} ms` : '—'}</td>
                  <td class="font-mono text-xs">${cb.tpot_ms != null ? `${cb.tpot_ms} ms` : '—'}</td>
                  <td class="font-mono text-xs">${cb.throughput_tps != null ? `${cb.throughput_tps} tok/s` : '—'}</td>
                  <td class="text-xs text-muted truncate" style="max-width:200px;" title="${escapeHtml(cb.notes || cb.raw_text || '')}">${escapeHtml(cb.notes || (cb.raw_text ? cb.raw_text.slice(0, 48) : '—'))}</td>
                  <td class="col-actions">
                    <button type="button" class="btn btn-sm" style="color:var(--c-error);" data-delete-competitor="${escapeHtml(camp.id)}:${escapeHtml(cb.id)}">${icon('trash', 12)}</button>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>

      <!-- 4. 多轮迭代优化时间线 (Round 1 .. N) & 失败经验库 -->
      <div class="card-l2">
        <div class="card-header">
          <div>
            <h3 class="card-title">多轮优化迭代演进记录（Round 1 .. ${rounds.length || 1}）</h3>
            <div class="card-subtitle">按 L1 配置 → L2 缓存/焱融存储 → L3 算子运行时 → L4 算法范式逐轮演进，支持无限多轮持续优化与死胡同留痕</div>
          </div>
          <div class="flex-row">
            <button type="button" class="btn btn-primary btn-sm" data-open-round-form="${escapeHtml(camp.id)}">${icon('plus', 13)} 开启 Round #${nextRoundNo}</button>
          </div>
        </div>
        ${rounds.length === 0 ? `
          <div class="card-body">
            <div class="text-sm text-muted">尚未产生迭代记录。请先点击「① 校验并首次部署立基线」完成 Round #1 首次性能基线确认，或手动开启新一轮优化。</div>
          </div>
        ` : `
          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th>轮次</th>
                  <th>梯度 / 主题与假设</th>
                  <th>本地 Git 分支 / Commit</th>
                  <th>实测指标 (TTFT / TPOT / 吞吐)</th>
                  <th>本轮结论</th>
                  <th class="col-actions">操作</th>
                </tr>
              </thead>
              <tbody>
                ${rounds.map((rd) => {
                  const [dLbl, dTone] = ROUND_DECISION_MAP[rd.decision] || [rd.decision, 'neutral'];
                  const snap = rd.metrics_snapshot || {};
                  const linkedTask = tasks.find((t) => t.id === rd.task_id);
                  const linkedRcp = receipts.find((r) => r.id === rd.receipt_id);
                  return `
                    <tr>
                      <td class="font-mono" style="font-weight:700;">#${rd.round_no}</td>
                      <td>
                        <div class="flex-row" style="gap:6px;">
                          ${neutralTag(rd.ladder_level || 'L1')}
                          <strong>${escapeHtml(rd.title)}</strong>
                        </div>
                        ${rd.hypothesis ? `<div class="text-xs text-muted" style="margin-top:3px;">假设：${escapeHtml(rd.hypothesis)}</div>` : ''}
                        ${rd.dead_end_reason ? `<div class="text-xs" style="color:var(--c-error);margin-top:3px;">死胡同教训：${escapeHtml(rd.dead_end_reason)}</div>` : ''}
                      </td>
                      <td class="font-mono text-xs">
                        ${rd.git_branch ? `<div>${escapeHtml(rd.git_branch)}</div>` : '<span class="text-subtle">未绑定</span>'}
                        ${rd.git_commit ? `<div class="text-subtle">${escapeHtml(rd.git_commit.slice(0, 10))}</div>` : ''}
                      </td>
                      <td class="font-mono text-xs">
                        ${snap.ttftMs != null || snap.tpotMs != null || snap.throughputTps != null
                          ? `TTFT ${snap.ttftMs ?? '—'}ms · TPOT ${snap.tpotMs ?? '—'}ms · ${snap.throughputTps ?? '—'} tok/s`
                          : (linkedTask ? `<span class="text-muted">${escapeHtml(linkedTask.current_step || linkedTask.status)}</span>` : '—')}
                      </td>
                      <td>${statusTag(dLbl, dTone, rd.decision === 'running')}</td>
                      <td class="col-actions">
                        <div class="flex-row" style="justify-content:flex-end;gap:4px;">
                          ${!rd.task_id ? `
                            <button type="button" class="btn btn-sm btn-primary" data-launch-campaign-task="${escapeHtml(camp.id)}" data-launch-round="${escapeHtml(rd.id)}" data-launch-mode="${rd.round_type === 'onboarding_baseline' ? 'onboarding_baseline' : 'iteration_smoke'}">执行快检</button>
                            <button type="button" class="btn btn-sm" data-launch-campaign-task="${escapeHtml(camp.id)}" data-launch-round="${escapeHtml(rd.id)}" data-launch-mode="candidate_verify">正式验收</button>
                          ` : ''}
                          ${rd.task_id ? `<button type="button" class="btn btn-sm" data-open-task-detail="${escapeHtml(rd.task_id)}">日志</button>` : ''}
                          ${linkedRcp ? `<button type="button" class="btn btn-sm" data-goto-review="${escapeHtml(linkedRcp.id)}">验收台</button>` : ''}
                          ${rd.decision !== 'reverted_dead_end' ? `<button type="button" class="btn btn-sm" data-mark-dead-end="${escapeHtml(camp.id)}:${escapeHtml(rd.id)}">记死胡同</button>` : ''}
                        </div>
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        `}
        ${deadEnds.length ? `
          <div class="card-body" style="border-top:1px solid var(--c-border);background:rgba(239,68,68,0.03);">
            <div class="text-xs" style="font-weight:700;color:var(--c-error);margin-bottom:6px;">失败经验库（Dead-End Memory · ${deadEnds.length} 条，避免工程师或 Agent 重复踩坑）</div>
            <ul style="margin:0;padding-left:18px;font-size:12px;color:var(--c-muted);line-height:1.6;">
              ${deadEnds.map((de) => `<li><strong>Round #${de.round_no} (${escapeHtml(de.ladder_level)} · ${escapeHtml(de.title)})</strong>：${escapeHtml(de.dead_end_reason || de.hypothesis || '未通过门控或出现性能退化')}</li>`).join('')}
            </ul>
          </div>
        ` : ''}
      </div>
    </div>
  `;
}

function renderTaskCreateSubpage(ctx) {
  const allowedMachines = (ctx.data.machines || []).filter((m) => m.auth_status !== 'forbidden');
  const weights = ctx.data.weights || [];
  const images = ctx.data.baseImages || [];
  const cvs = ctx.data.componentVersions || [];
  const suites = ctx.data.evalithSuites || [];
  const receipts = ctx.data.receipts || [];
  const campaigns = ctx.data.campaigns || [];
  const activeSandboxes = (ctx.data.sandboxes || []).filter((s) => s.status === 'running');

  if (!ctx.ui.taskForm) {
    ctx.ui.taskForm = initTaskForm(ctx);
  }
  const f = ctx.ui.taskForm;
  const selMachine = allowedMachines.find((m) => m.id === f.machine_id);
  const probedGpus = selMachine?.lastProbe?.gpus || [];
  const selectedGpuList = (f.gpu_indices || '').split(',').map((s) => s.trim()).filter(Boolean);
  const machineWeights = weights.filter((w) => !f.machine_id || w.machine_id === f.machine_id);
  const weightOpts = machineWeights.length ? machineWeights : weights;
  const selWeight = weights.find((w) => w.id === f.weight_id);
  const selCamp = campaigns.find((c) => c.id === f.campaign_id);
  const isOnlyPreflight = Boolean(f.only_preflight) || f.task_mode === 'deploy_preflight';
  const showEval = !isOnlyPreflight;

  const xengineVers = cvs.filter((c) => c.component === 'xengine');
  const evalithVers = cvs.filter((c) => c.component === 'evalith');
  const evolithVers = cvs.filter((c) => c.component === 'evolith');

  return `
    <div class="page-body">
      <div class="flex-between" style="margin-bottom:14px;">
        <div>
          <h2 style="font-size:18px;font-weight:700;margin:0;">新建并启动执行任务</h2>
          <div class="text-xs text-muted" style="margin-top:3px;">默认采用「能力校验 → 自动首次部署立基线」一体化流水线，绑定优化战役后自动透传约束任务书（卡数、上下文、焱融外置 Cache 等）。</div>
        </div>
        <div class="flex-row">
          <button type="button" class="btn" data-close-task-create="1">返回战役总览</button>
          <button type="button" class="btn btn-primary" data-submit-task="1">${icon('play', 14)} 立即启动真实执行</button>
        </div>
      </div>

      <div style="display:grid;grid-template-columns:minmax(0,2fr) minmax(300px,1fr);gap:16px;align-items:start;">
        <div style="display:flex;flex-direction:column;gap:14px;">
          <!-- 1. 绑定优化战役 & 执行模式 -->
          <div class="card-l2">
            <div class="card-header"><h3 class="card-title">1. 选择执行阶段与关联优化战役</h3></div>
            <div class="card-body">
              ${campaigns.length ? `
                <div class="field" style="margin-bottom:12px;">
                  <label class="field-label">关联优化战役（自动注入约束任务书、基线与轮次记录）</label>
                  <select class="select" data-task-field="campaign_id">
                    <option value="">不绑定战役（独立任务）</option>
                    ${campaigns.map((c) => `<option value="${escapeHtml(c.id)}" ${f.campaign_id === c.id ? 'selected' : ''}>${escapeHtml(c.name)} (${escapeHtml(c.machine_name || '')} · ${c.target_gpu_count}卡 · ${Math.round((c.target_context_len || 32768) / 1024)}K)</option>`).join('')}
                  </select>
                </div>
              ` : ''}

              <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;">
                ${MODE_CARDS.map((mc) => {
                  const active = f.task_mode === mc.id;
                  return `
                    <button type="button" data-select-task-mode="${mc.id}" style="text-align:left;padding:12px;border-radius:var(--r-md);border:2px solid ${active ? 'var(--c-accent)' : 'var(--c-border)'};background:${active ? 'rgba(37,99,235,0.06)' : 'var(--c-surface)'};cursor:pointer;">
                      <div class="text-xs font-mono" style="color:var(--c-accent);font-weight:700;">${mc.badge}</div>
                      <div style="font-size:13.5px;font-weight:700;margin:4px 0;color:var(--c-ink);">${mc.title}</div>
                      <div class="text-xs text-muted" style="line-height:1.5;">${mc.desc}</div>
                    </button>
                  `;
                }).join('')}
              </div>

              ${f.task_mode === 'onboarding_baseline' ? `
                <label class="flex-row" style="gap:8px;margin-top:10px;font-size:12.5px;color:var(--c-muted);cursor:pointer;">
                  <input type="checkbox" data-task-field="only_preflight" ${f.only_preflight ? 'checked' : ''} />
                  <span>仅执行离线能力预检（不启动容器、不占用 GPU，用于快速排查 Day-0 支持情况）</span>
                </label>
              ` : ''}

              <div class="field" style="margin-top:12px;">
                <label class="field-label">任务名称</label>
                <input class="input" type="text" value="${escapeHtml(f.name || '')}" data-task-field="name" />
              </div>
            </div>
          </div>

          <!-- 2. 算力机、GPU 卡槽与权重 -->
          <div class="card-l2">
            <div class="card-header"><h3 class="card-title">2. 目标算力机、GPU 卡槽与本地权重</h3></div>
            <div class="card-body">
              <div class="form-grid">
                <div class="field">
                  <label class="field-label">算力机器</label>
                  <select class="select" data-task-field="machine_id">
                    ${allowedMachines.map((m) => `<option value="${escapeHtml(m.id)}" ${f.machine_id === m.id ? 'selected' : ''}>${escapeHtml(m.name)} (${escapeHtml(m.backend)})</option>`).join('')}
                  </select>
                </div>
                <div class="field">
                  <label class="field-label">本地模型权重</label>
                  <select class="select" data-task-field="weight_id">
                    ${weightOpts.map((w) => `<option value="${escapeHtml(w.id)}" ${f.weight_id === w.id ? 'selected' : ''}>${escapeHtml(w.name)} (${escapeHtml(w.path)})</option>`).join('')}
                  </select>
                </div>
                <div class="field">
                  <label class="field-label">基础运行镜像</label>
                  <select class="select" data-task-field="base_image_id">
                    ${images.map((i) => `<option value="${escapeHtml(i.id)}" ${f.base_image_id === i.id ? 'selected' : ''}>${escapeHtml(i.name)}</option>`).join('')}
                  </select>
                </div>
                <div class="field">
                  <label class="field-label">GPU 卡号（逗号分隔，自动推导 TP）</label>
                  <input class="input font-mono" type="text" value="${escapeHtml(f.gpu_indices || '0')}" data-task-field="gpu_indices" />
                </div>
              </div>

              ${probedGpus.length ? `
                <div style="margin-top:10px;">
                  <div class="text-xs text-muted" style="margin-bottom:6px;">点选空闲卡槽（绿=空闲可安全拉起沙箱）：</div>
                  <div class="flex-row" style="gap:6px;flex-wrap:wrap;">
                    ${probedGpus.map((g) => {
                      const idxStr = String(g.index);
                      const picked = selectedGpuList.includes(idxStr);
                      const isFree = (g.memUsedMiB || 0) < 4096;
                      return `
                        <button type="button" class="btn btn-sm ${picked ? 'btn-primary' : ''}" data-toggle-task-gpu="${idxStr}" style="font-family:var(--f-mono);border-color:${isFree ? 'var(--c-success)' : 'var(--c-warning)'};">
                          GPU ${idxStr} · ${Math.round((g.memUsedMiB || 0) / 1024)}/${Math.round((g.memTotalMiB || 0) / 1024)}GB
                        </button>
                      `;
                    }).join('')}
                  </div>
                </div>
              ` : ''}
            </div>
          </div>

          <!-- 3. 评测套件、基线与沙箱策略 -->
          ${showEval ? `
            <div class="card-l2">
              <div class="card-header"><h3 class="card-title">3. Evalith 门控套件、对标基线与沙箱/外置 Cache 参数</h3></div>
              <div class="card-body">
                <div class="form-grid">
                  <div class="field">
                    <label class="field-label">Evalith 内置 Suite</label>
                    <select class="select" data-task-field="suite_id">
                      ${suites.map((s) => `<option value="${escapeHtml(s.id)}" ${f.suite_id === s.id ? 'selected' : ''}>${escapeHtml(s.name || s.id)} (${s.gates || 0}门控/${s.scenarios || 0}场景)</option>`).join('')}
                    </select>
                  </div>
                  <div class="field">
                    <label class="field-label">对比基线报告 (--incumbent)</label>
                    <select class="select" data-task-field="baseline_receipt_id">
                      <option value="">无基线（首次实测）</option>
                      ${receipts.map((r) => `<option value="${escapeHtml(r.id)}" ${f.baseline_receipt_id === r.id ? 'selected' : ''}>${r.isAgentBaseline ? '★ ' : ''}${escapeHtml(r.id)} · ${escapeHtml(r.model)} (${escapeHtml(r.version)})</option>`).join('')}
                    </select>
                  </div>
                  <div class="field">
                    <label class="field-label">最大上下文长度 (max_model_len)</label>
                    <input class="input font-mono" type="number" value="${escapeHtml(String(f.max_model_len || 32768))}" data-task-field="max_model_len" />
                  </div>
                  <div class="field">
                    <label class="field-label">目标并发 / max_seqs</label>
                    <input class="input font-mono" type="number" value="${escapeHtml(String(f.max_seqs || 16))}" data-task-field="max_seqs" />
                  </div>
                  <div class="field">
                    <label class="field-label">外置 KV Cache 池类型</label>
                    <select class="select" data-task-field="external_cache_type">
                      ${Object.entries(EXT_CACHE_LABELS).map(([k, v]) => `<option value="${k}" ${f.external_cache_type === k ? 'selected' : ''}>${escapeHtml(v)}</option>`).join('')}
                    </select>
                  </div>
                  <div class="field">
                    <label class="field-label">外置 Cache 宿主机挂载路径（如焱融 /mnt/yrcloudfile/kv）</label>
                    <input class="input font-mono" type="text" value="${escapeHtml(f.external_cache_path || '')}" placeholder="/mnt/yrcloudfile/kvcache" data-task-field="external_cache_path" />
                  </div>
                </div>

                <div class="flex-row" style="gap:16px;flex-wrap:wrap;margin-top:12px;">
                  <label class="flex-row" style="gap:6px;font-size:12.5px;cursor:pointer;">
                    <input type="checkbox" data-task-field="keep_sandbox_for_review" ${f.keep_sandbox_for_review ? 'checked' : ''} />
                    <span>跑完后保留受管沙箱供「人工验收台」直连实测</span>
                  </label>
                  <label class="flex-row" style="gap:6px;font-size:12.5px;cursor:pointer;">
                    <input type="checkbox" data-task-field="enable_logprob_probe" ${f.enable_logprob_probe ? 'checked' : ''} />
                    <span>附加 logprob 概率指纹探针</span>
                  </label>
                  <label class="flex-row" style="gap:6px;font-size:12.5px;cursor:pointer;">
                    <input type="checkbox" data-task-field="enable_greedy_probe" ${f.enable_greedy_probe ? 'checked' : ''} />
                    <span>附加 greedy 一致性探针</span>
                  </label>
                </div>

                ${activeSandboxes.length ? `
                  <div class="field" style="margin-top:12px;">
                    <label class="field-label">复用已有运行中沙箱（可选；留空则自动拉全新隔离容器）</label>
                    <select class="select" data-task-field="sandbox_id">
                      <option value="">自动拉起全新隔离受管沙箱（推荐）</option>
                      ${activeSandboxes.map((s) => `<option value="${escapeHtml(s.id)}" ${f.sandbox_id === s.id ? 'selected' : ''}>${escapeHtml(s.name)} (${escapeHtml(s.endpoint_url)} · GPU ${escapeHtml(s.gpu_indices)})</option>`).join('')}
                    </select>
                  </div>
                ` : ''}
              </div>
            </div>
          ` : ''}

          <!-- 4. 组件版本锁定 -->
          <div class="card-l2">
            <div class="card-header"><h3 class="card-title">${showEval ? '4' : '3'}. 组件版本锁定（离线制品优先）</h3></div>
            <div class="card-body">
              <div class="form-grid" style="grid-template-columns:repeat(3,minmax(0,1fr));">
                <div class="field">
                  <label class="field-label">XEngine 版本</label>
                  <select class="select" data-task-field="xengine_version_id">
                    ${xengineVers.map((v) => `<option value="${escapeHtml(v.id)}" ${f.xengine_version_id === v.id ? 'selected' : ''}>${escapeHtml(v.name)} (${escapeHtml(v.source_type || 'git')})</option>`).join('')}
                  </select>
                </div>
                <div class="field">
                  <label class="field-label">Evalith 裁判版本</label>
                  <select class="select" data-task-field="evalith_version_id">
                    ${evalithVers.map((v) => `<option value="${escapeHtml(v.id)}" ${f.evalith_version_id === v.id ? 'selected' : ''}>${escapeHtml(v.name)}</option>`).join('')}
                  </select>
                </div>
                <div class="field">
                  <label class="field-label">Evolith 版本</label>
                  <select class="select" data-task-field="evolith_version_id">
                    ${evolithVers.map((v) => `<option value="${escapeHtml(v.id)}" ${f.evolith_version_id === v.id ? 'selected' : ''}>${escapeHtml(v.name)}</option>`).join('')}
                  </select>
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- 右侧粘性核对卡 -->
        <div class="card-l2" style="position:sticky;top:16px;">
          <div class="card-header"><h3 class="card-title">执行清单核对</h3></div>
          <div class="card-body" style="display:flex;flex-direction:column;gap:10px;">
            <div class="text-xs text-muted">本次将真实执行的步骤：</div>
            <ol style="margin:0;padding-left:18px;font-size:12.5px;line-height:1.75;color:var(--c-ink);">
              <li>锁定离线制品 SHA256 / Git SHA 并零外网下发至目标机</li>
              <li>挂载锁定版 Worker 执行 <code>capabilities --json</code> 能力校验</li>
              ${!isOnlyPreflight ? `
                <li>校验通过后自动分配空闲 GPU（${escapeHtml(f.gpu_indices || '0')}）拉起隔离沙箱${f.external_cache_type !== 'none' ? `并挂载 ${escapeHtml(EXT_CACHE_LABELS[f.external_cache_type])}` : ''}</li>
                <li>执行 <code>evalith run --suite ${escapeHtml(f.suite_id)}</code>${f.baseline_receipt_id ? ' 对比基线' : ''}</li>
                <li>真实 ReceiptV1 入库${selCamp ? `并回写战役「${escapeHtml(selCamp.name)}」及重算物理极限` : ''}${f.keep_sandbox_for_review ? '，保留沙箱直通人工验收台' : '，自动释放沙箱 GPU'}</li>
              ` : '<li>仅输出预检与 Day-0 判定结果，不占卡</li>'}
            </ol>
            <div style="border-top:1px solid var(--c-border);padding-top:10px;font-size:12px;color:var(--c-muted);">
              <div>算力机：<strong>${escapeHtml(selMachine?.name || '未选')}</strong></div>
              <div>权重：<strong>${escapeHtml(selWeight?.name || '未选')}</strong></div>
              <div>TP / 上下文：<strong class="font-mono">TP=${Math.max(1, selectedGpuList.length)} · ${Math.round((f.max_model_len || 32768) / 1024)}K</strong></div>
            </div>
            <button type="button" class="btn btn-primary" style="width:100%;justify-content:center;" data-submit-task="1">${icon('play', 14)} 立即启动真实执行</button>
            <button type="button" class="btn" style="width:100%;justify-content:center;" data-close-task-create="1">取消返回</button>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderTaskQueue(ctx) {
  const tasks = ctx.data.tasks || [];
  const campaigns = ctx.data.campaigns || [];
  const filter = ctx.ui.taskFilter || 'all';
  const list = tasks.filter((t) => {
    if (filter === 'running') return t.status === 'running' || t.status === 'queued';
    if (filter === 'review') return t.status === 'awaiting_review';
    if (filter === 'done') return t.status === 'completed' || t.status === 'failed' || t.status === 'cancelled';
    return true;
  });
  const liveTask = tasks.find((t) => t.status === 'running' || t.status === 'queued') || tasks[0];

  return `
    <div class="page-body">
      ${liveTask ? `
        <div class="card-l2" style="margin-bottom:16px;">
          <div class="card-header">
            <div class="flex-row" style="gap:8px;flex-wrap:wrap;">
              ${taskStatusTag(liveTask.status)}
              <strong style="font-size:14.5px;">${escapeHtml(liveTask.name)}</strong>
              ${neutralTag(MODE_LABELS[liveTask.task_mode] || liveTask.task_mode)}
              ${verdictBadge(liveTask.verdict_status)}
            </div>
            <div class="flex-row">
              <button type="button" class="btn btn-sm" data-open-task-detail="${escapeHtml(liveTask.id)}">查看实时日志</button>
              ${liveTask.result_receipt_id ? `<button type="button" class="btn btn-sm btn-primary" data-goto-review="${escapeHtml(liveTask.result_receipt_id)}">去人工验收台</button>` : ''}
            </div>
          </div>
          <div class="card-body">
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              ${deriveTaskSteps(liveTask).map((st, idx) => `
                <div style="flex:1;min-width:130px;padding:8px 10px;border-radius:var(--r-md);border:1px solid ${st.state === 'error' ? 'var(--c-error)' : st.state === 'active' ? 'var(--c-accent)' : st.state === 'done' ? 'var(--c-success)' : 'var(--c-border)'};background:${st.state === 'active' ? 'rgba(37,99,235,0.06)' : st.state === 'done' ? 'rgba(16,185,129,0.06)' : st.state === 'error' ? 'rgba(239,68,68,0.06)' : 'var(--c-surface-2)'};">
                  <div class="text-xs font-mono" style="color:${st.state === 'error' ? 'var(--c-error)' : st.state === 'done' ? 'var(--c-success)' : 'var(--c-muted)'};">步骤 ${idx + 1}</div>
                  <div class="text-xs" style="font-weight:600;margin-top:2px;">${escapeHtml(st.label)}</div>
                </div>
              `).join('')}
            </div>
            ${liveTask.error_message ? `<div class="text-xs" style="color:var(--c-error);margin-top:8px;">当前阻断：${escapeHtml(liveTask.error_message)}</div>` : ''}
          </div>
        </div>
      ` : ''}

      <div class="card-l2">
        <div class="card-header">
          <div class="pill-tabs">
            ${[['all', `全部 (${tasks.length})`], ['running', '执行中'], ['review', '待验收'], ['done', '已结束']].map(([k, l]) => `
              <button type="button" class="pill-tab ${filter === k ? 'active' : ''}" data-tf-tab="${k}">${l}</button>
            `).join('')}
          </div>
          <button type="button" class="btn btn-primary btn-sm" data-task-view="create">${icon('play', 13)} 新建执行任务</button>
        </div>
        ${list.length === 0 ? emptyState({
          title: '暂无执行任务记录',
          description: '在「优化战役与物理极限」中点击「① 校验并首次部署立基线」或新建执行任务即可开始真实执行。',
          actionHtml: `<button type="button" class="btn btn-primary" data-task-view="create">${icon('play', 14)} 新建执行任务</button>`,
        }) : `
          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th>任务名称 / 所属战役</th>
                  <th>阶段与套件</th>
                  <th>机器 / 卡槽</th>
                  <th>状态与当前步骤</th>
                  <th>更新时间</th>
                  <th class="col-actions">操作</th>
                </tr>
              </thead>
              <tbody>
                ${list.map((t) => {
                  const camp = campaigns.find((c) => c.id === t.campaign_id);
                  return `
                    <tr>
                      <td>
                        <div style="font-weight:600;">${escapeHtml(t.name)}</div>
                        <div class="text-xs text-subtle font-mono">${escapeHtml(t.id)}${camp ? ` · 战役：${escapeHtml(camp.name)}` : ''}</div>
                      </td>
                      <td>
                        ${neutralTag(MODE_LABELS[t.task_mode] || t.task_mode)}
                        <div class="text-xs font-mono text-subtle" style="margin-top:2px;">${escapeHtml(t.suite_id || 'quick_smoke')}</div>
                      </td>
                      <td class="font-mono text-xs">${escapeHtml(t.machine_name || t.machine_id)} · GPU ${escapeHtml(t.gpu_indices || '0')}</td>
                      <td>
                        <div class="flex-row" style="gap:6px;">${taskStatusTag(t.status)} ${verdictBadge(t.verdict_status)}</div>
                        <div class="text-xs text-muted" style="margin-top:2px;">${escapeHtml(t.current_step || '')}</div>
                      </td>
                      <td class="font-mono text-xs text-subtle">${fmtDate(t.updated_at)}</td>
                      <td class="col-actions">
                        <div class="flex-row" style="justify-content:flex-end;gap:4px;">
                          <button type="button" class="btn btn-sm" data-open-task-detail="${escapeHtml(t.id)}">日志</button>
                          ${t.result_receipt_id ? `<button type="button" class="btn btn-sm btn-primary" data-goto-review="${escapeHtml(t.result_receipt_id)}">验收</button>` : ''}
                          ${t.status === 'running' || t.status === 'queued' ? `<button type="button" class="btn btn-sm" data-cancel-task="${escapeHtml(t.id)}">取消</button>` : ''}
                          <button type="button" class="btn btn-sm" style="color:var(--c-error);" data-confirm-delete="task:${escapeHtml(t.id)}" data-delete-label="${escapeHtml(t.name)}">${icon('trash', 12)}</button>
                        </div>
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        `}
      </div>
    </div>
  `;
}

function renderSandboxesTab(ctx) {
  const sandboxes = ctx.data.sandboxes || [];
  return `
    <div class="page-body">
      <div class="card-l2">
        <div class="card-header">
          <div>
            <h3 class="card-title">受管沙箱容器（仅管理 xforge-sbx-* 前缀）</h3>
            <div class="card-subtitle">自动隔离端口、4 小时超时自动释卡、人工签核通过立即释卡，绝不干扰宿主机已有业务容器</div>
          </div>
          <button type="button" class="btn btn-primary btn-sm" data-open-sandbox-form="1">${icon('plus', 13)} 手动拉起受管沙箱</button>
        </div>
        ${sandboxes.length === 0 ? emptyState({
          title: '当前无受管沙箱容器',
          description: '在优化战役中启动「校验 + 首次部署立基线」或「正式回归验收」时会自动拉起并托管受管沙箱。',
          actionHtml: `<button type="button" class="btn btn-primary" data-open-sandbox-form="1">${icon('plus', 14)} 手动拉起沙箱</button>`,
        }) : `
          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th>容器 / 模型</th>
                  <th>机器 / GPU</th>
                  <th>内网端点</th>
                  <th>状态</th>
                  <th>自动回收时间</th>
                  <th class="col-actions">操作</th>
                </tr>
              </thead>
              <tbody>
                ${sandboxes.map((s) => `
                  <tr>
                    <td>
                      <div style="font-weight:600;">${escapeHtml(s.name)}</div>
                      <div class="font-mono text-xs text-subtle">${escapeHtml(s.container_name)}</div>
                    </td>
                    <td class="font-mono text-xs">${escapeHtml(s.machine_name || s.machine_id)} · GPU ${escapeHtml(s.gpu_indices)}</td>
                    <td class="font-mono text-xs">${escapeHtml(s.endpoint_url || '—')}</td>
                    <td>${sandboxStatusTag(s)}</td>
                    <td class="font-mono text-xs text-subtle">${fmtDate(s.expires_at)}</td>
                    <td class="col-actions">
                      <div class="flex-row" style="justify-content:flex-end;gap:4px;">
                        <button type="button" class="btn btn-sm" data-check-sandbox="${escapeHtml(s.id)}">探测</button>
                        <button type="button" class="btn btn-sm" data-open-sandbox-logs="${escapeHtml(s.id)}">日志</button>
                        ${s.status === 'running' || s.status === 'starting' ? `<button type="button" class="btn btn-sm" style="color:var(--c-error);" data-confirm-stop-sandbox="${escapeHtml(s.id)}">释卡停止</button>` : `<button type="button" class="btn btn-sm" style="color:var(--c-error);" data-confirm-delete="sandbox:${escapeHtml(s.id)}" data-delete-label="${escapeHtml(s.name)}">${icon('trash', 12)}</button>`}
                      </div>
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        `}
      </div>
    </div>
  `;
}

export function renderTasks(ctx) {
  const activeView = ctx.ui.taskView || 'campaigns';
  return `
    ${renderTaskSubnav(ctx, activeView)}
    ${activeView === 'create'
      ? renderTaskCreateSubpage(ctx)
      : activeView === 'tasks'
        ? renderTaskQueue(ctx)
        : activeView === 'sandboxes'
          ? renderSandboxesTab(ctx)
          : renderCampaignOverview(ctx)}
  `;
}

export { MODE_CARDS, EXT_CACHE_LABELS };
