// 优化项目与执行中心 (#tasks)
// 一屏紧凑 <= 180px 顶控预算 + 零高度内嵌活跃状态胶囊 (CLS=0) + <= 84px 单行 6 步流程可视化与回环带
// 9 个全宽独立子界面（实时工作台 / 新建项目 / 开启轮次 / 新建任务 / 拉起受管沙箱 / 对标报告 / 评测套件 / 提示词模板 / 启动 Agent）
// 全量可视化列举选择、单视口唯一 .btn-primary（选中项目时顶栏新建自动降级为线框 .btn）、行内动作 <= 3、零裸色与未定义变量
import { icon } from '../components/icons.js';
import {
  analyzeSuiteCompatibility,
  computeReceiptComparison,
  describeReceiptOrigin,
  describeXengineVersion,
  renderXengineVersionPicker,
  resolveBaselineReceipt,
} from '../components/perfCompare.js';
import {
  alertBanner,
  emptyState,
  escapeHtml,
  fmtDate,
  kvGrid,
  neutralTag,
  renderAdaptivePills,
  renderChoiceCards,
  renderChoicePills,
  renderRowMoreMenu,
  renderSubpageFooter,
  renderSubpageHeader,
  statusTag,
} from '../components/primitives.js';
import { computeLiveSizing, defaultSizingConfig } from '../data/sizingEngine.js';
import { renderTaskWorkspace } from './taskWorkspace.js';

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
    desc: '先跑 capabilities 能力校验，通过后自动拉起受管沙箱完成首次部署并执行 Evalith 立基线。',
    defaultNameSuffix: '首次校验与基线确认',
    defaultKeepSandbox: false,
  },
  {
    id: 'iteration_smoke',
    badge: '阶段 ② · 多轮快检',
    title: '多轮演化迭代快检 (Smoke)',
    desc: '针对本地 Git 演化分支的本轮改动做分钟级快检对比基线，跑完自动释卡。',
    defaultNameSuffix: '迭代快检',
    defaultKeepSandbox: false,
  },
  {
    id: 'candidate_verify',
    badge: '阶段 ③ · 正式验收',
    title: '优化后正式回归验收',
    desc: '冷容器按部署约束跑全量 Evalith 对比基线与物理极限，保留沙箱推送至人工验收台签核。',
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
  awaiting_review: ['待验收', 'warning'],
  promoted: ['已晋级基线', 'success'],
  kept: ['保留有效', 'info'],
  reverted_dead_end: ['无效方案 · 已回滚', 'error'],
  rejected: ['未达标 · 已退回', 'error'],
};

function taskStatusTag(st, latestD0 = null, t = null) {
  if (st === 'failed' && latestD0 && /Day-0|预检阻断|capabilities ERROR/i.test(`${t?.current_step || ''} ${t?.error_message || ''}`)) {
    if (['queued', 'running'].includes(latestD0.status)) return statusTag('Day-0 适配中', 'navy', true);
    if (latestD0.validation_ok === true) return statusTag('Day-0 已跑通', 'success', true);
    if (latestD0.status === 'paused') return statusTag('预检挂起', 'warning', true);
  }
  const map = {
    queued: ['排队中', 'info'],
    running: ['执行中', 'navy'],
    awaiting_review: ['待验收', 'warning'],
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

function getMachineProbe(m) {
  return m?.last_probe || m?.lastProbe || null;
}

function pctBar(pct, colorToken = 'var(--c-primary)') {
  const v = Math.max(0, Math.min(100, Number(pct || 0)));
  return `
    <div style="height:6px;border-radius:999px;background:var(--c-surface-tray);overflow:hidden;margin-top:6px;">
      <div style="height:100%;width:${v}%;background:${colorToken};border-radius:999px;transition:width 200ms ease;"></div>
    </div>
  `;
}

function renderMachineHardwarePanel(ctx, machine, targetGpuCount = null) {
  if (!machine) return '';
  const probe = getMachineProbe(machine);
  const gpus = probe?.gpus || [];
  const isProbing = ctx.ui.busyKey === `probe:${machine.id}`;
  const freeGpus = gpus.filter((g) => (g.memUsedMiB || 0) < 4096);
  const firstGpu = gpus[0];
  const vramGb = firstGpu?.memTotalMiB ? (firstGpu.memTotalMiB / 1024).toFixed(1) : null;
  const overTotal = targetGpuCount != null && gpus.length > 0 && Number(targetGpuCount) > gpus.length;
  const overFree = targetGpuCount != null && gpus.length > 0 && !overTotal && Number(targetGpuCount) > freeGpus.length;

  return `
    <div class="eng-soft-block" style="display:flex;flex-direction:column;gap:10px;">
      <div class="flex-between" style="flex-wrap:wrap;gap:8px;">
        <div class="flex-row" style="gap:8px;flex-wrap:wrap;">
          <span class="eng-step-dot ${probe ? 'is-done' : 'is-warning'}"></span>
          <span class="text-xs" style="font-weight:600;color:var(--c-ink);">${escapeHtml(machine.name)} 硬件状态</span>
          ${probe
            ? `<span class="text-xs font-mono text-muted">${gpus.length}× ${escapeHtml(firstGpu?.name || machine.backend)} · ${vramGb ? `${vramGb}GB/卡` : ''} · ${probe.cpuCount || '—'}核 · ${probe.memTotalGiB ? `${probe.memTotalGiB}GiB RAM` : ''}</span>`
            : `<span class="text-xs text-muted">尚未探测硬件遥测</span>`}
        </div>
        <button type="button" class="btn btn-sm" data-probe-machine="${escapeHtml(machine.id)}" ${isProbing ? 'disabled' : ''}>
          ${icon('refresh', 12)} ${isProbing ? '探测中…' : '探测硬件'}
        </button>
      </div>

      ${gpus.length ? `
        <div class="eng-gpu-strip">
          ${gpus.map((g) => {
            const usedGb = (g.memUsedMiB || 0) / 1024;
            const totGb = Math.max(1, (g.memTotalMiB || 1) / 1024);
            const pct = Math.min(100, Math.round((usedGb / totGb) * 100));
            const isFree = (g.memUsedMiB || 0) < 4096;
            return `
              <div class="eng-gpu-chip">
                <div class="flex-between font-mono">
                  <span style="font-weight:600;color:var(--c-ink);">GPU ${g.index}</span>
                  <span style="color:${isFree ? 'var(--c-success-ink)' : 'var(--c-warning-ink)'};">${isFree ? '空闲' : `${usedGb.toFixed(0)}G`}</span>
                </div>
                <div class="eng-budget-track" style="height:4px;">
                  <div class="eng-budget-seg" style="width:${pct}%;background:${isFree ? 'var(--c-success-ink)' : 'var(--c-warning-ink)'};"></div>
                </div>
                <div class="text-subtle font-mono" style="font-size:10px;">${usedGb.toFixed(1)}/${totGb.toFixed(0)}G${g.tempC != null ? ` · ${g.tempC}°C` : ''}</div>
              </div>
            `;
          }).join('')}
        </div>
      ` : ''}

      ${overTotal ? `<div class="text-xs" style="color:var(--c-error-ink);font-weight:600;">所选部署卡数 (${targetGpuCount}) 超出该机器物理总卡数 (${gpus.length} 卡)，请调小。</div>` : ''}
      ${overFree ? `<div class="text-xs" style="color:var(--c-warning-ink);">提示：当前空闲加速卡为 ${freeGpus.length} 张（所选 ${targetGpuCount} 卡），启动前请释放占卡容器。</div>` : ''}
    </div>
  `;
}

function renderEvolutionTrendSvg(rounds, roofline, competitors) {
  const dec = roofline?.decodeRoofline || {};
  const ceiling = dec.practicalTpotMs ? Number(dec.practicalTpotMs) : null;
  const compWithTpot = (competitors || []).find((c) => c.tpot_ms != null && Number(c.tpot_ms) > 0);
  const compVal = compWithTpot ? Number(compWithTpot.tpot_ms) : null;

  const pts = (rounds || [])
    .map((r) => ({
      no: r.round_no,
      title: r.title,
      val: r.metrics_snapshot?.tpotMs,
      isReverted: ['reverted_dead_end', 'rejected'].includes(r.decision),
    }))
    .filter((p) => p.val != null && Number(p.val) > 0);

  const vals = [...pts.map((p) => Number(p.val))];
  if (ceiling) vals.push(ceiling);
  if (compVal) vals.push(compVal);
  const maxVal = Math.max(10, ...(vals.length ? vals : [50])) * 1.18;
  const W = 540;
  const H = 138;
  const padL = 42;
  const padR = 18;
  const padT = 14;
  const padB = 24;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const yOf = (v) => padT + plotH - Math.min(1, Math.max(0, v / maxVal)) * plotH;

  const gridYs = [0, 0.5, 1].map((t) => {
    const v = maxVal * t;
    const y = yOf(v);
    return `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="var(--c-border)" stroke-width="1" stroke-dasharray="2 3" />
            <text x="${padL - 6}" y="${(y + 3).toFixed(1)}" text-anchor="end" font-size="10" fill="var(--c-ink-3)" font-family="var(--font-mono)">${v.toFixed(0)}</text>`;
  }).join('');

  const ceilLine = ceiling ? (() => {
    const y = yOf(ceiling);
    return `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="var(--chart-2)" stroke-width="1.5" stroke-dasharray="5 4" />
            <text x="${W - padR}" y="${(y - 4).toFixed(1)}" text-anchor="end" font-size="10" fill="var(--c-success-ink)" font-family="var(--font-mono)">实用极限 ${ceiling}ms</text>`;
  })() : '';

  const compLine = compVal ? (() => {
    const y = yOf(compVal);
    return `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="var(--chart-3)" stroke-width="1.5" stroke-dasharray="4 4" />
            <text x="${W - padR}" y="${(y - 4).toFixed(1)}" text-anchor="end" font-size="10" fill="var(--c-warning-ink)" font-family="var(--font-mono)">${escapeHtml(compWithTpot.engine || '对标')} ${compVal}ms</text>`;
  })() : '';

  let pathHtml = '';
  let dotsHtml = '';
  const hasRevertedPts = pts.some((p) => p.isReverted);
  if (pts.length > 0) {
    const coords = pts.map((p, idx) => {
      const x = pts.length === 1 ? padL + plotW * 0.35 : padL + (idx / (pts.length - 1)) * plotW;
      const y = yOf(Number(p.val));
      return { ...p, x, y };
    });
    const validCoords = coords.filter((c) => !c.isReverted);
    if (validCoords.length > 1) {
      const d = validCoords.map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
      pathHtml = `<path d="${d}" fill="none" stroke="var(--chart-1)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />`;
    }
    dotsHtml = coords.map((c) => (c.isReverted ? `
      <circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="4" fill="var(--c-surface)" stroke="var(--c-ink-4)" stroke-width="1.6" stroke-dasharray="2 1.5">
        <title>第${c.no}轮（已回滚/退回）${escapeHtml(c.title || '')}: ${c.val}ms</title>
      </circle>
      <text x="${c.x.toFixed(1)}" y="${(c.y - 8).toFixed(1)}" text-anchor="middle" font-size="10" fill="var(--c-ink-4)" font-family="var(--font-mono)">${c.val}ms</text>
      <text x="${c.x.toFixed(1)}" y="${H - 6}" text-anchor="middle" font-size="10" fill="var(--c-ink-4)">第${c.no}轮</text>
    ` : `
      <circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="4" fill="var(--c-surface)" stroke="var(--chart-1)" stroke-width="2.2">
        <title>第${c.no}轮 ${escapeHtml(c.title || '')}: ${c.val}ms</title>
      </circle>
      <text x="${c.x.toFixed(1)}" y="${(c.y - 8).toFixed(1)}" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--c-ink)" font-family="var(--font-mono)">${c.val}ms</text>
      <text x="${c.x.toFixed(1)}" y="${H - 6}" text-anchor="middle" font-size="10" fill="var(--c-ink-3)">第${c.no}轮</text>
    `)).join('');
  } else {
    dotsHtml = `<text x="${padL + plotW / 2}" y="${padT + plotH / 2 + 4}" text-anchor="middle" font-size="11.5" fill="var(--c-ink-3)">完成第 1 轮首次部署立基线后，自动绘制真实多轮 TPOT 演进折线</text>`;
  }

  return `
    <div class="eng-svg-box">
      <div class="flex-between" style="flex-wrap:wrap;gap:6px;margin-bottom:6px;">
        <span class="text-xs" style="font-weight:600;color:var(--c-ink);">多轮优化演进趋势（TPOT ms · 越低越好）</span>
        <div class="eng-svg-legend" style="margin:0;">
          <span><span class="eng-legend-dot" style="background:var(--chart-1);"></span>XEngine 有效轮次</span>
          ${hasRevertedPts ? `<span><span class="eng-legend-dot" style="background:var(--c-surface);border:1.5px dashed var(--c-ink-4);"></span>回滚/退回轮次</span>` : ''}
          ${ceiling ? `<span><span class="eng-legend-dot" style="background:var(--chart-2);"></span>实用物理极限</span>` : ''}
          ${compVal ? `<span><span class="eng-legend-dot" style="background:var(--chart-3);"></span>外部对标报告</span>` : ''}
        </div>
      </div>
      <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block;" role="img" aria-label="多轮优化趋势图">
        ${gridYs}
        ${ceilLine}
        ${compLine}
        ${pathHtml}
        ${dotsHtml}
      </svg>
    </div>
  `;
}

function matchPathMount(mounts, pathStr) {
  const p = (pathStr || '').trim();
  if (!p || !mounts?.length) return null;
  let matched = null;
  let bestLen = -1;
  for (const mp of mounts) {
    const m = mp.mountpoint;
    if (p === m || p.startsWith(m.replace(/\/$/, '') + '/') || m === '/') {
      if (m.length > bestLen) { bestLen = m.length; matched = mp; }
    }
  }
  return matched;
}

function renderLiveResourceBudget(ctx, machine, oc) {
  const probe = getMachineProbe(machine);
  const st = machine ? (ctx.ui.storageProbes || {})[machine.id] : null;
  const items = [];

  if (oc?.cpu_ram?.enabled) {
    const q = Number(oc.cpu_ram.quota_gb || 0);
    const avail = st?.memAvailableGiB ?? probe?.memTotalGiB ?? null;
    const pct = avail ? Math.min(100, (q / avail) * 100) : 0;
    const over = avail != null && q > Math.max(0, avail - 16);
    const warn = !over && st?.safeDramQuotaGiB != null && q > st.safeDramQuotaGiB;
    items.push(`
      <div class="eng-budget-item">
        <div class="eng-budget-head">
          <span>CPU 内存配额</span>
          <span class="font-mono" style="color:${over ? 'var(--c-error-ink)' : warn ? 'var(--c-warning-ink)' : 'var(--c-ink)'};">${q || 0} / ${avail ? `${avail} GiB` : '待检测'}</span>
        </div>
        <div class="eng-budget-track">
          <div class="eng-budget-seg" style="width:${pct.toFixed(1)}%;background:${over ? 'var(--c-error-ink)' : warn ? 'var(--c-warning-ink)' : 'var(--c-info-ink)'};"></div>
        </div>
      </div>
    `);
  }

  if (oc?.local_disk?.enabled) {
    const q = Number(oc.local_disk.quota_gb || 0);
    const mp = matchPathMount(st?.mounts || [], oc.local_disk.path);
    const avail = mp?.availGiB ?? null;
    const pct = avail ? Math.min(100, (q / avail) * 100) : 0;
    const over = avail != null && q > avail * 0.95;
    items.push(`
      <div class="eng-budget-item">
        <div class="eng-budget-head">
          <span>本地磁盘配额</span>
          <span class="font-mono" style="color:${over ? 'var(--c-error-ink)' : 'var(--c-ink)'};">${q || 0} / ${avail ? `${avail} GB` : '待检测'}</span>
        </div>
        <div class="eng-budget-track">
          <div class="eng-budget-seg" style="width:${pct.toFixed(1)}%;background:${over ? 'var(--c-error-ink)' : 'var(--c-primary)'};"></div>
        </div>
      </div>
    `);
  }

  if (oc?.shared_storage?.enabled) {
    const q = Number(oc.shared_storage.quota_gb || 0);
    const mp = matchPathMount(st?.mounts || [], oc.shared_storage.path);
    const avail = mp?.availGiB ?? null;
    const pct = avail ? Math.min(100, (q / avail) * 100) : 0;
    const over = avail != null && q > avail * 0.95;
    items.push(`
      <div class="eng-budget-item">
        <div class="eng-budget-head">
          <span>共享存储配额</span>
          <span class="font-mono" style="color:${over ? 'var(--c-error-ink)' : 'var(--c-ink)'};">${q || 0} / ${avail ? `${avail} GB` : '待检测'}</span>
        </div>
        <div class="eng-budget-track">
          <div class="eng-budget-seg" style="width:${pct.toFixed(1)}%;background:${over ? 'var(--c-error-ink)' : 'var(--c-auxiliary-ink)'};"></div>
        </div>
      </div>
    `);
  }

  return `<div class="flex-col" style="gap:12px;">${items.join('')}</div>`;
}

function defaultOffloadConfig(existing = null) {
  const oc = existing?.offload_config || {};
  const extType = existing?.external_cache_type || 'none';
  return {
    cpu_ram: {
      enabled: Boolean(oc.cpu_ram?.enabled || extType === 'dram_nvme'),
      quota_gb: oc.cpu_ram?.quota_gb ?? '',
    },
    local_disk: {
      enabled: Boolean(oc.local_disk?.enabled || extType === 'dram_nvme'),
      path: oc.local_disk?.path ?? (extType === 'dram_nvme' ? (existing?.external_cache_path || '') : ''),
      quota_gb: oc.local_disk?.quota_gb ?? '',
    },
    shared_storage: {
      enabled: Boolean(oc.shared_storage?.enabled || extType === 'yanrong_yrcloudfile' || extType === 'custom'),
      vendor: oc.shared_storage?.vendor || 'yanrong_yrcloudfile',
      path: oc.shared_storage?.path ?? ((extType === 'yanrong_yrcloudfile' || extType === 'custom') ? (existing?.external_cache_path || '') : ''),
      quota_gb: oc.shared_storage?.quota_gb ?? ((extType === 'yanrong_yrcloudfile' || extType === 'custom') ? (existing?.external_cache_gb ?? '') : ''),
      bw_gbps: oc.shared_storage?.bw_gbps ?? ((extType === 'yanrong_yrcloudfile' || extType === 'custom') ? (existing?.external_cache_bw_gbps ?? 25) : 25),
    },
  };
}

function summarizeOffloadConfig(oc, legacyType = 'none') {
  const parts = [];
  if (oc?.cpu_ram?.enabled) parts.push(`DRAM${oc.cpu_ram.quota_gb ? ` ${oc.cpu_ram.quota_gb}G` : ''}`);
  if (oc?.local_disk?.enabled) parts.push(`NVMe${oc.local_disk.quota_gb ? ` ${oc.local_disk.quota_gb}G` : ''}`);
  if (oc?.shared_storage?.enabled) {
    const v = oc.shared_storage.vendor === 'yanrong_yrcloudfile' ? '焱融KV' : '共享KV';
    parts.push(`${v}${oc.shared_storage.quota_gb ? ` ${oc.shared_storage.quota_gb}G` : ''}`);
  }
  if (parts.length) return parts.join('+');
  if (legacyType && legacyType !== 'none') return EXT_CACHE_LABELS[legacyType] || legacyType;
  return '纯 HBM';
}

function renderOffloadTiersSection(ctx, machine, oc) {
  const st = machine ? (ctx.ui.storageProbes || {})[machine.id] : null;
  const isProbing = machine && ctx.ui.busyKey === `probe-storage:${machine.id}`;
  const mounts = st?.mounts || [];
  const localMounts = mounts.filter((m) => !m.isNetworkFs);
  const sharedMounts = mounts.filter((m) => m.isNetworkFs || m.isYanrong);

  const cpuQuota = Number(oc.cpu_ram?.quota_gb || 0);
  const cpuHardLimit = st?.memAvailableGiB != null ? Math.max(0, st.memAvailableGiB - 16) : null;
  const cpuHardOver = cpuHardLimit != null && cpuQuota > cpuHardLimit;
  const cpuSoftOver = !cpuHardOver && st?.safeDramQuotaGiB != null && cpuQuota > st.safeDramQuotaGiB;

  const diskMount = matchPathMount(mounts, oc.local_disk?.path);
  const diskQuota = Number(oc.local_disk?.quota_gb || 0);
  const diskHardOver = diskMount && diskQuota > diskMount.availGiB * 0.95;
  const diskSoftOver = !diskHardOver && diskMount && diskQuota > diskMount.safeQuotaGiB;

  const shMount = matchPathMount(mounts, oc.shared_storage?.path);
  const shQuota = Number(oc.shared_storage?.quota_gb || 0);
  const shHardOver = shMount && shQuota > shMount.availGiB * 0.95;
  const shSoftOver = !shHardOver && shMount && shQuota > shMount.safeQuotaGiB;

  return `
    <div class="field-group" style="gap:10px;">
      <div class="flex-between" style="flex-wrap:wrap;gap:8px;">
        <div>
          <label class="field-label" style="margin:0;">外置分层 KV Cache 卸载与两级防超载护栏</label>
          <span class="field-help">GPU HBM 默认启用；按需勾选 DRAM / 本地磁盘 / 共享存储，系统自动保留宿主机 16 GiB 系统保底防超载</span>
        </div>
        ${machine ? `
          <button type="button" class="btn btn-sm" data-probe-storage="${escapeHtml(machine.id)}" ${isProbing ? 'disabled' : ''}>
            ${icon('refresh', 13)} ${isProbing ? '正在检测…' : '检测宿主机内存与挂载点'}
          </button>
        ` : ''}
      </div>

      ${st ? `
        <div class="flex-row font-mono" style="gap:12px;flex-wrap:wrap;font-size:12px;padding:7px 10px;border-radius:var(--r-md);background:var(--c-surface);border:1px solid var(--c-border-light);">
          <span>可用内存：<strong>${st.memAvailableGiB ?? '—'} / ${st.memTotalGiB ?? '—'} GiB</strong>（70% 预警线 ${st.safeDramQuotaGiB ?? '—'} GiB）</span>
          <span>本地分区：<strong>${localMounts.length} 个</strong></span>
          <span>共享挂载：<strong>${sharedMounts.length} 个</strong></span>
        </div>
      ` : ''}

      <!-- Tier 1: Host DRAM -->
      <div style="border:1.5px solid ${cpuHardOver ? 'var(--c-error-border)' : oc.cpu_ram.enabled ? 'var(--c-primary)' : 'var(--c-border)'};border-radius:var(--r-md);background:${oc.cpu_ram.enabled ? 'var(--c-surface)' : 'var(--c-surface-tray)'};padding:12px 14px;">
        <div class="flex-between" style="gap:10px;">
          <button type="button" class="flex-row" style="background:none;border:0;padding:0;cursor:pointer;text-align:left;gap:10px;flex:1;" data-toggle-offload="cpu_ram">
            <input type="checkbox" ${oc.cpu_ram.enabled ? 'checked' : ''} style="pointer-events:none;width:16px;height:16px;" />
            <div>
              <div style="font-size:13px;font-weight:600;color:var(--c-ink);">CPU 内存挂载（Host DRAM Offload）</div>
              <div class="text-xs text-subtle">将溢出 KV Cache 卸载至宿主机内存（PCIe 高速回迁），预留 16 GiB 系统保底</div>
            </div>
          </button>
          ${oc.cpu_ram.enabled ? statusTag('已开启', 'info', false) : neutralTag('未开启')}
        </div>
        ${oc.cpu_ram.enabled ? `
          <div class="form-grid-2" style="margin-top:12px;padding-top:10px;border-top:1px solid var(--c-border-light);">
            <div class="field-group">
              <label class="field-label">DRAM 配额上限 (GB)</label>
              <div class="flex-row" style="gap:6px;flex-wrap:wrap;">
                <input class="input-field font-mono" style="flex:1;min-width:110px;" type="number" value="${escapeHtml(String(oc.cpu_ram.quota_gb ?? ''))}" placeholder="${st?.safeDramQuotaGiB ? `建议 ≤ ${Math.floor(st.safeDramQuotaGiB)}` : '例如 128'}" data-focus-key="offload:cpu_quota" data-offload-field="cpu_ram:quota_gb" />
                ${st?.safeDramQuotaGiB ? `<button type="button" class="btn btn-sm" data-set-offload-val="cpu_ram:quota_gb:${Math.floor(st.safeDramQuotaGiB)}">按 70% 安全线 (${Math.floor(st.safeDramQuotaGiB)}G)</button>` : ''}
              </div>
            </div>
            <div class="field-group">
              <label class="field-label">宿主机内存余量</label>
              <div class="text-xs text-muted font-mono" style="padding-top:8px;">
                ${st ? `可用 ${st.memAvailableGiB} GiB / 硬阻断上限 ${cpuHardLimit} GiB` : '点击上方按钮实时检测宿主机余量'}
              </div>
            </div>
          </div>
          ${cpuHardOver ? `<div class="text-xs" style="color:var(--c-error-ink);margin-top:8px;font-weight:600;">内存硬阻断：配额 (${cpuQuota} GB) 超出可用内存扣除 16 GiB 系统保底 (${cpuHardLimit} GiB)！</div>` : ''}
          ${cpuSoftOver ? `<div class="text-xs" style="color:var(--c-warning-ink);margin-top:8px;">内存软预警：配额 (${cpuQuota} GB) 超出可用内存 70% (${st.safeDramQuotaGiB} GiB)。</div>` : ''}
        ` : ''}
      </div>

      <!-- Tier 2: Local Disk -->
      <div style="border:1.5px solid ${diskHardOver ? 'var(--c-error-border)' : oc.local_disk.enabled ? 'var(--c-primary)' : 'var(--c-border)'};border-radius:var(--r-md);background:${oc.local_disk.enabled ? 'var(--c-surface)' : 'var(--c-surface-tray)'};padding:12px 14px;">
        <div class="flex-between" style="gap:10px;">
          <button type="button" class="flex-row" style="background:none;border:0;padding:0;cursor:pointer;text-align:left;gap:10px;flex:1;" data-toggle-offload="local_disk">
            <input type="checkbox" ${oc.local_disk.enabled ? 'checked' : ''} style="pointer-events:none;width:16px;height:16px;" />
            <div>
              <div style="font-size:13px;font-weight:600;color:var(--c-ink);">本地磁盘挂载（Local NVMe / SSD）</div>
              <div class="text-xs text-subtle">持久化大体积 Prefix Cache，防止打满宿主机分区（85% 预警 / 95% 硬阻断）</div>
            </div>
          </button>
          ${oc.local_disk.enabled ? statusTag('已开启', 'info', false) : neutralTag('未开启')}
        </div>
        ${oc.local_disk.enabled ? `
          <div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--c-border-light);display:flex;flex-direction:column;gap:10px;">
            ${localMounts.length ? `
              <div class="choice-pills">
                ${localMounts.map((mp) => `
                  <button type="button" class="choice-pill font-mono ${diskMount?.mountpoint === mp.mountpoint ? 'is-selected' : ''}" data-pick-tier-mount="local_disk:${escapeHtml(mp.mountpoint)}:${mp.safeQuotaGiB}">
                    ${mp.isNvme ? 'NVMe ' : ''}${escapeHtml(mp.mountpoint)} · 余 ${mp.availGiB}GB
                  </button>
                `).join('')}
              </div>
            ` : ''}
            <div class="form-grid-2">
              <div class="field-group">
                <label class="field-label">本地挂载路径</label>
                <input class="input-field font-mono" type="text" value="${escapeHtml(oc.local_disk.path || '')}" placeholder="/data/xforge-kvcache" data-focus-key="offload:disk_path" data-offload-field="local_disk:path" />
              </div>
              <div class="field-group">
                <label class="field-label">磁盘容量配额 (GB)</label>
                <div class="flex-row" style="gap:6px;">
                  <input class="input-field font-mono" style="flex:1;" type="number" value="${escapeHtml(String(oc.local_disk.quota_gb ?? ''))}" placeholder="${diskMount ? `建议 ≤ ${Math.floor(diskMount.safeQuotaGiB)}` : '例如 400'}" data-focus-key="offload:disk_quota" data-offload-field="local_disk:quota_gb" />
                  ${diskMount ? `<button type="button" class="btn btn-sm" data-set-offload-val="local_disk:quota_gb:${Math.floor(diskMount.safeQuotaGiB)}">85% 安全线</button>` : ''}
                </div>
              </div>
            </div>
            ${diskHardOver ? `<div class="text-xs" style="color:var(--c-error-ink);font-weight:600;">磁盘硬阻断：配额超出分区 ${escapeHtml(diskMount.mountpoint)} 剩余空间 95% (${diskMount.availGiB} GB)！</div>` : ''}
            ${diskSoftOver ? `<div class="text-xs" style="color:var(--c-warning-ink);">磁盘软预警：配额超出分区 85% 安全阈值 (${diskMount.safeQuotaGiB} GB)。</div>` : ''}
          </div>
        ` : ''}
      </div>

      <!-- Tier 3: Shared Storage -->
      <div style="border:1.5px solid ${shHardOver ? 'var(--c-error-border)' : oc.shared_storage.enabled ? 'var(--c-primary)' : 'var(--c-border)'};border-radius:var(--r-md);background:${oc.shared_storage.enabled ? 'var(--c-surface)' : 'var(--c-surface-tray)'};padding:12px 14px;">
        <div class="flex-between" style="gap:10px;">
          <button type="button" class="flex-row" style="background:none;border:0;padding:0;cursor:pointer;text-align:left;gap:10px;flex:1;" data-toggle-offload="shared_storage">
            <input type="checkbox" ${oc.shared_storage.enabled ? 'checked' : ''} style="pointer-events:none;width:16px;height:16px;" />
            <div>
              <div style="font-size:13px;font-weight:600;color:var(--c-ink);">分布式共享存储挂载（如焱融 YRCloudFile）</div>
              <div class="text-xs text-subtle">接入分布式高速文件存储做跨节点共享 KV 池，突破单机容量极限</div>
            </div>
          </button>
          ${oc.shared_storage.enabled ? statusTag('已开启', 'info', false) : neutralTag('未开启')}
        </div>
        ${oc.shared_storage.enabled ? `
          <div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--c-border-light);display:flex;flex-direction:column;gap:10px;">
            <div class="field-group">
              <label class="field-label">共享存储类型</label>
              ${renderChoicePills({
                value: oc.shared_storage.vendor,
                actionAttr: 'set-offload-val',
                actionPrefix: 'shared_storage:vendor:',
                options: [
                  { value: 'yanrong_yrcloudfile', label: '焱融存储 (YRCloudFile)' },
                  { value: 'nfs_lustre', label: 'NFS / Lustre / GPFS' },
                  { value: 'custom', label: '其他共享存储' },
                ],
              })}
            </div>
            ${sharedMounts.length ? `
              <div class="choice-pills">
                ${sharedMounts.map((mp) => `
                  <button type="button" class="choice-pill font-mono ${shMount?.mountpoint === mp.mountpoint ? 'is-selected' : ''}" data-pick-tier-mount="shared_storage:${escapeHtml(mp.mountpoint)}:${mp.safeQuotaGiB}">
                    ${mp.isYanrong ? '焱融 ' : ''}${escapeHtml(mp.mountpoint)} · 余 ${mp.availGiB}GB
                  </button>
                `).join('')}
              </div>
            ` : (st ? `<div class="text-xs" style="color:var(--c-warning-ink);padding:6px 10px;border-radius:var(--r-md);background:var(--c-warning-bg);border:1px solid var(--c-warning-border);">当前机器未检测到已挂载的共享存储挂载点，请确认宿主机挂载状态。</div>` : '')}
            <div class="form-grid-3">
              <div class="field-group">
                <label class="field-label">共享存储挂载路径</label>
                <input class="input-field font-mono" type="text" value="${escapeHtml(oc.shared_storage.path || '')}" placeholder="/mnt/yrcloudfile/kvcache" data-focus-key="offload:sh_path" data-offload-field="shared_storage:path" />
              </div>
              <div class="field-group">
                <label class="field-label">共享池配额 (GB)</label>
                <input class="input-field font-mono" type="number" value="${escapeHtml(String(oc.shared_storage.quota_gb ?? ''))}" placeholder="${shMount ? `建议 ≤ ${Math.floor(shMount.safeQuotaGiB)}` : '例如 2048'}" data-focus-key="offload:sh_quota" data-offload-field="shared_storage:quota_gb" />
              </div>
              <div class="field-group">
                <label class="field-label">预期读带宽 (GB/s)</label>
                <input class="input-field font-mono" type="number" step="0.5" value="${escapeHtml(String(oc.shared_storage.bw_gbps ?? 25))}" data-focus-key="offload:sh_bw" data-offload-field="shared_storage:bw_gbps" />
              </div>
            </div>
            ${shHardOver ? `<div class="text-xs" style="color:var(--c-error-ink);font-weight:600;">存储硬阻断：配额超出挂载点 ${escapeHtml(shMount.mountpoint)} 剩余空间 95%！</div>` : ''}
            ${shSoftOver ? `<div class="text-xs" style="color:var(--c-warning-ink);">存储软预警：配额超出 85% 安全阈值 (${shMount.safeQuotaGiB} GB)。</div>` : ''}
          </div>
        ` : ''}
      </div>
    </div>
  `;
}

function isVersionReverted(v) {
  if (!v) return false;
  return Boolean(
    v.lineage_status === 'reverted'
    || ['reverted_dead_end', 'rejected'].includes(v.origin_round_decision)
    || v.origin_metrics?.signoffStatus === 'rejected',
  );
}

export function resolveSafeCampaignXengineVersionId(camp, ctx) {
  const cvs = (ctx.data.componentVersions || []).filter((c) => c.component === 'xengine');
  const tasks = ctx.data.tasks || [];
  const receipts = ctx.data.receipts || [];
  const byId = new Map(cvs.map((v) => [v.id, v]));

  const verFromReceipt = (rcpId) => {
    if (!rcpId) return '';
    const r = receipts.find((x) => x.id === rcpId);
    if (r?.taskId) {
      const t = tasks.find((x) => x.id === r.taskId);
      if (t?.xengine_version_id) return t.xengine_version_id;
    }
    const t2 = tasks.find((x) => x.result_receipt_id === rcpId && x.xengine_version_id);
    return t2?.xengine_version_id || '';
  };

  if (camp) {
    const candidates = [];
    if (camp.xengine_version_id) candidates.push(camp.xengine_version_id);
    if (camp.best_receipt_id) candidates.push(verFromReceipt(camp.best_receipt_id));
    const promotedRounds = [...(camp.rounds || [])]
      .filter((r) => r.decision === 'promoted')
      .sort((a, b) => Number(b.round_no || 0) - Number(a.round_no || 0));
    for (const pr of promotedRounds) {
      if (pr.receipt_id) candidates.push(verFromReceipt(pr.receipt_id));
      const rt = (pr.tasks || []).find((x) => x.xengine_version_id)
        || tasks.find((x) => x.round_id === pr.id && x.xengine_version_id);
      if (rt?.xengine_version_id) candidates.push(rt.xengine_version_id);
    }
    if (camp.baseline_receipt_id) candidates.push(verFromReceipt(camp.baseline_receipt_id));

    for (const cid of candidates) {
      if (!cid) continue;
      const vObj = byId.get(cid);
      if (vObj && !isVersionReverted(vObj)) return vObj.id;
    }
  }
  return cvs.find((c) => c.is_default)?.id || cvs[0]?.id || '';
}

function isSubstantiveNegativeRound(r) {
  if (!r) return false;
  if (r.decision === 'reverted_dead_end') return true;
  if (r.decision === 'rejected' && (Boolean(r.receipt_id) || Boolean((r.dead_end_reason || '').trim()))) return true;
  return false;
}

export function getDefaultNegativeRefRoundIds(camp) {
  if (!camp) return [];
  return (camp.rounds || [])
    .filter((r) => isSubstantiveNegativeRound(r))
    .map((r) => r.id);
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
  const defaultWeight = weights.find((w) => w.id === (opts.weight_id || boundCamp?.weight_id) && (!defaultMachineId || w.machine_id === defaultMachineId))
    || machineWeights[0]
    || null;
  const defaultImg = images.find((i) => i.id === boundCamp?.base_image_id)
    || images.find((i) => i.is_default && (!defaultMachine || i.backend === defaultMachine.backend))
    || images.find((i) => i.is_default)
    || images[0];

  const mode = opts.task_mode || 'onboarding_baseline';
  const modeCard = MODE_CARDS.find((c) => c.id === mode) || MODE_CARDS[0];

  const reqCount = Math.max(1, Number(boundCamp?.target_gpu_count || 1));
  let defaultGpu = '0';
  const defProbe = getMachineProbe(defaultMachine);
  if (defProbe?.gpus?.length) {
    const freeGpus = defProbe.gpus.filter((g) => (g.memUsedMiB || 0) < 4096);
    if (freeGpus.length >= reqCount) {
      defaultGpu = freeGpus.slice(0, reqCount).map((g) => g.index).join(',');
    } else if (freeGpus.length > 0) {
      defaultGpu = freeGpus.map((g) => g.index).join(',');
    }
  }

  const sameModelBaselineId = defaultWeight?.name
    ? (
      receipts.find((r) => r.isAgentBaseline && r.hasRawReceipt && r.model === defaultWeight.name)?.id
      || receipts.find((r) => r.isAgentBaseline && r.model === defaultWeight.name)?.id
      || ''
    )
    : '';
  const isOptCompareMode = mode === 'iteration_smoke' || mode === 'candidate_verify';
  const campAutoBaselineId = isOptCompareMode
    ? (boundCamp?.best_receipt_id || boundCamp?.baseline_receipt_id || '')
    : (boundCamp?.baseline_receipt_id || '');
  const effBaselineId = opts.baseline_receipt_id !== undefined
    ? opts.baseline_receipt_id
    : (campAutoBaselineId || sameModelBaselineId || '');
  const effBaselineRcp = effBaselineId ? receipts.find((r) => r.id === effBaselineId) : null;

  const targetCtxLen = Number(boundCamp?.target_context_len || 32768);
  const campSuiteId = boundCamp?.default_suite_id
    || (boundCamp ? suites.find((s) => s.isCustom && s.campaignId === boundCamp.id)?.id : '')
    || '';
  const autoDefaultSuiteId = (() => {
    if (effBaselineRcp?.suiteId && suites.some((s) => s.id === effBaselineRcp.suiteId)) {
      return effBaselineRcp.suiteId;
    }
    if (campSuiteId) return campSuiteId;
    if (mode === 'iteration_smoke') return 'quick_smoke';
    if (reqCount >= 8 && targetCtxLen >= 131072 && suites.some((s) => s.id === 'dsv41_sm120_tp8')) {
      return 'dsv41_sm120_tp8';
    }
    if (suites.some((s) => s.id === 'quick_smoke')) return 'quick_smoke';
    return suites[0]?.id || 'quick_smoke';
  })();

  const autoEnableCoding = opts.enable_coding_agent !== undefined
    ? Boolean(opts.enable_coding_agent)
    : (mode === 'iteration_smoke' && Boolean(boundRound || boundCamp));
  // If launching a new AI coding optimization from a round that already has a receipt,
  // auto-target the next/planned round instead of inheriting the old round's ID & title.
  const shouldAutoAdvanceRound = Boolean(boundCamp && boundRound && boundRound.receipt_id && autoEnableCoding && mode !== 'onboarding_baseline');
  const effBoundRound = shouldAutoAdvanceRound ? null : boundRound;
  const campRoundsAll = boundCamp ? (boundCamp.rounds || []) : [];
  const nextAutoNo = campRoundsAll.reduce((mx, r) => Math.max(mx, Number(r.round_no || 0)), 0) + 1;
  const plannedEmptyRd = campRoundsAll.find((r) => r.decision === 'planned' && !r.receipt_id);
  const autoRoundLabel = plannedEmptyRd
    ? `第 ${plannedEmptyRd.round_no} 轮优化`
    : `第 ${nextAutoNo} 轮优化`;
  const buildDefaultTaskName = () => {
    const wName = defaultWeight?.name || '';
    if (effBoundRound) {
      const rTitle = String(effBoundRound.title || '').trim();
      const hasModelPrefix = wName && rTitle.startsWith(wName);
      const hasRoundPrefix = new RegExp(`第\\s*${effBoundRound.round_no}\\s*轮`).test(rTitle);
      if (hasModelPrefix) return rTitle;
      if (hasRoundPrefix) return wName ? `${wName} · ${rTitle}` : rTitle;
      return wName ? `${wName} · 第 ${effBoundRound.round_no} 轮 ${rTitle}` : `第 ${effBoundRound.round_no} 轮 ${rTitle}`;
    }
    if (shouldAutoAdvanceRound) return wName ? `${wName} · ${autoRoundLabel}` : autoRoundLabel;
    return wName ? `${wName} · ${modeCard.defaultNameSuffix}` : modeCard.defaultNameSuffix;
  };

  return {
    campaign_id: boundCamp?.id || '',
    round_id: effBoundRound?.id || '',
    round_title: opts.round_title || effBoundRound?.title || '',
    round_hypothesis: opts.round_hypothesis || effBoundRound?.hypothesis || '',
    round_ladder_level: opts.round_ladder_level ?? effBoundRound?.ladder_level ?? (mode === 'onboarding_baseline' ? 'Baseline' : ''),
    name: opts.name || buildDefaultTaskName(),
    task_mode: mode,
    only_preflight: Boolean(opts.only_preflight),
    enable_coding_agent: autoEnableCoding,
    agent_instruction: opts.agent_instruction || '',
    negative_reference_round_ids: Array.isArray(opts.negative_reference_round_ids)
      ? opts.negative_reference_round_ids
      : getDefaultNegativeRefRoundIds(boundCamp),
    machine_id: defaultMachineId,
    gpu_indices: opts.gpu_indices || defaultGpu,
    weight_id: defaultWeight?.id || '',
    base_image_id: opts.base_image_id || defaultImg?.id || '',
    xengine_version_id: opts.xengine_version_id || resolveSafeCampaignXengineVersionId(boundCamp, ctx) || '',
    evolith_version_id: opts.evolith_version_id || boundCamp?.evolith_version_id || cvs.find((c) => c.component === 'evolith' && c.is_default)?.id || cvs.find((c) => c.component === 'evolith')?.id || '',
    evalith_version_id: opts.evalith_version_id || boundCamp?.evalith_version_id || cvs.find((c) => c.component === 'evalith' && c.is_default)?.id || cvs.find((c) => c.component === 'evalith')?.id || '',
    baseline_receipt_id: effBaselineId,
    suite_id: opts.suite_id || autoDefaultSuiteId,
    auto_create_sandbox: true,
    keep_sandbox_for_review: opts.keep_sandbox_for_review !== undefined ? Boolean(opts.keep_sandbox_for_review) : modeCard.defaultKeepSandbox,
    sandbox_id: '',
    sandbox_endpoint: '',
    enable_greedy_probe: opts.enable_greedy_probe !== undefined ? Boolean(opts.enable_greedy_probe) : false,
    enable_logprob_probe: opts.enable_logprob_probe !== undefined ? Boolean(opts.enable_logprob_probe) : false,
    max_model_len: opts.max_model_len || boundCamp?.target_context_len || 32768,
    max_seqs: opts.max_seqs || boundCamp?.target_concurrency || 16,
    kv_cache_dtype: opts.kv_cache_dtype || boundCamp?.kv_cache_dtype || 'auto',
    external_cache_type: opts.external_cache_type || boundCamp?.external_cache_type || 'none',
    external_cache_path: opts.external_cache_path ?? (boundCamp?.external_cache_path || ''),
    sizing_config: opts.sizing_config || boundCamp?.sizing_config || {},
    extra_args: opts.extra_args || '',
  };
}

export function initSandboxForm(ctx) {
  const allowedMachines = (ctx.data.machines || []).filter((m) => m.auth_status !== 'forbidden');
  const weights = ctx.data.weights || [];
  const images = ctx.data.baseImages || [];
  const xes = (ctx.data.componentVersions || []).filter((v) => v.component === 'xengine');
  const defWeight = weights[0];
  const mid = defWeight?.machine_id || allowedMachines[0]?.id || '';
  const selM = allowedMachines.find((m) => m.id === mid);
  const freeGpu = (getMachineProbe(selM)?.gpus || []).find((g) => (g.memUsedMiB || 0) < 4096);
  return {
    name: defWeight ? `${defWeight.name.slice(0, 24)}-sandbox` : 'xengine-sandbox',
    machine_id: mid,
    gpu_indices: freeGpu ? String(freeGpu.index) : '0',
    weight_id: defWeight?.id || '',
    base_image_id: (images.find((i) => i.is_default) || images[0])?.id || '',
    xengine_version_id: (xes.find((v) => v.is_default) || xes[0])?.id || '',
    served_model_name: '',
    max_model_len: 32768,
    max_seqs: 16,
    kv_cache_dtype: 'auto',
    enable_prefix_caching: true,
    auto_stop_hours: 4,
    extra_args: '',
  };
}

export function initDay0PromptForm(ctx) {
  const tpl = ctx.data.day0PromptTemplate || {};
  return {
    system_prompt: tpl.system_prompt || '',
    user_prompt_template: tpl.user_prompt_template || '',
    returnView: ctx.ui.taskView && ctx.ui.taskView !== 'day0-prompt' ? ctx.ui.taskView : 'campaigns',
  };
}

export function initDay0RetryForm(taskId, preview = {}, returnView = 'task-detail') {
  return {
    taskId,
    returnView,
    model_pk: '',
    executor: 'opencode',
    reasoning_effort: 'medium',
    max_context_tokens: 200000,
    max_steps: 0,
    user_feedback: '',
    system_prompt: preview.system_prompt || '',
    user_prompt: preview.user_prompt || '',
    auto_apply: true,
    save_as_default_prompt: false,
    next_attempt_no: preview.next_attempt_no || 1,
  };
}

function renderTaskSubnav(ctx, activeView) {
  const campaigns = ctx.data.campaigns || [];
  const tasks = ctx.data.tasks || [];
  const sandboxes = ctx.data.sandboxes || [];
  const runningSbxs = sandboxes.filter((s) => s.status === 'running' || s.status === 'starting');
  const activeTaskCount = tasks.filter((t) => t.status === 'running' || t.status === 'queued').length;
  const suites = ctx.data.evalithSuites || [];
  const customSuiteCount = suites.filter((s) => s.isCustom).length;

  // Task 4 & U4.2: When on 'campaigns' view and a campaign exists, downgrade '新建优化项目' in .page-subnav to wireframe .btn!
  const hasSelectedCampaign = activeView === 'campaigns' && campaigns.length > 0;

  const rightCta = activeView === 'tasks'
    ? `<button type="button" class="btn btn-primary" data-open-task-form="1">${icon('play', 14)} 新建执行任务</button>`
    : activeView === 'sandboxes'
      ? `<button type="button" class="btn btn-primary" data-open-sandbox-form="new">${icon('plus', 14)} 拉起受管沙箱</button>`
      : activeView === 'suites'
        ? `<button type="button" class="btn btn-primary" data-open-suite-form="new">${icon('plus', 14)} 新建评测套件</button>`
        : `
          <button type="button" class="btn" data-open-campaign-form="new" data-campaign-trigger="tester_report">${icon('upload', 14)} 导入测试报告</button>
          <button type="button" class="btn ${hasSelectedCampaign ? '' : 'btn-primary'}" data-open-campaign-form="new" data-campaign-trigger="initial_onboarding">${icon('plus', 14)} 新建优化项目</button>
        `;

  return `
    <div class="page-subnav">
      <div class="pill-tabs" role="tablist">
        <button type="button" class="pill-tab ${activeView === 'campaigns' ? 'active' : ''}" data-task-view="campaigns">
          优化项目 <span class="tab-count font-mono">${campaigns.length}</span>
        </button>
        <button type="button" class="pill-tab ${activeView === 'tasks' ? 'active' : ''}" data-task-view="tasks">
          执行任务 <span class="tab-count font-mono">${tasks.length}${activeTaskCount ? ` · ${activeTaskCount}` : ''}</span>
        </button>
        <button type="button" class="pill-tab ${activeView === 'sandboxes' ? 'active' : ''}" data-task-view="sandboxes">
          受管沙箱 <span class="tab-count font-mono">${runningSbxs.length}/${sandboxes.length}</span>
        </button>
        <button type="button" class="pill-tab ${activeView === 'suites' ? 'active' : ''}" data-task-view="suites">
          评测套件 <span class="tab-count font-mono">${suites.length}${customSuiteCount ? ` · ${customSuiteCount}` : ''}</span>
        </button>
      </div>
      <div class="flex-row" style="gap:8px;">
        ${rightCta}
      </div>
    </div>
  `;
}

// Exported so Edit-Lock background polling can patch [data-live-slot="campaign-active-pill"] without full page repaint
export function renderCampaignActiveSlot(ctx, campArg = null) {
  const campaigns = ctx.data.campaigns || [];
  const camp = campArg || campaigns.find((c) => c.id === ctx.ui.activeCampaignId) || campaigns[0];
  if (!camp) return '';

  const tasks = ctx.data.tasks || [];
  const rounds = camp.rounds || [];
  const hasRunningRound = rounds.some((r) => r.decision === 'running')
    || tasks.some((t) => t.campaign_id === camp.id && (t.status === 'running' || t.status === 'queued'));
  const campDay0Runs = (ctx.data.day0Runs || [])
    .filter((r) => r.campaign_id === camp.id)
    .sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
  const latestCampD0 = campDay0Runs[0] || null;
  const d0Running = Boolean(latestCampD0 && ['queued', 'running'].includes(latestCampD0.status));
  const d0Paused = Boolean(latestCampD0 && latestCampD0.status === 'paused');
  const d0Ready = Boolean(latestCampD0 && latestCampD0.status === 'completed' && latestCampD0.validation_ok === true);

  const campLatestTask = tasks.find((t) => t.campaign_id === camp.id && (t.status === 'running' || t.status === 'queued'))
    || (latestCampD0 ? tasks.find((t) => t.id === latestCampD0.task_id) : null)
    || tasks.find((t) => t.campaign_id === camp.id);

  if (campLatestTask && (d0Running || hasRunningRound)) {
    const stepText = d0Running ? `Agent 推理中 · S${latestCampD0.current_step || 0}` : `任务执行中 · ${campLatestTask.current_step || '运行中'}`;
    return `
      <button type="button" class="choice-pill is-selected font-mono" style="height:32px;gap:6px;" data-open-task-detail="${escapeHtml(campLatestTask.id)}">
        <span class="dot-d3" aria-hidden="true"></span>
        <span>${escapeHtml(stepText)}</span>
        <span>· 进入工作台 →</span>
      </button>
    `;
  }
  if (campLatestTask && d0Paused) {
    return `
      <button type="button" class="choice-pill font-mono" style="height:32px;gap:6px;border-color:var(--c-warning-border);color:var(--c-warning-ink);" data-open-task-detail="${escapeHtml(campLatestTask.id)}">
        <span class="dot-d1" style="background:var(--c-warning-ink);" aria-hidden="true"></span>
        <span>Agent 已暂停 · S${latestCampD0.current_step || 0}</span>
        <span>· 续跑 →</span>
      </button>
    `;
  }
  if (campLatestTask && d0Ready && campLatestTask.status === 'failed') {
    const failHint = campLatestTask.error_message ? `（${campLatestTask.error_message.slice(0, 18)}）` : '';
    return `
      <button type="button" class="choice-pill font-mono" style="height:32px;gap:6px;border-color:var(--c-error-border);background:var(--c-error-bg);color:var(--c-error-ink);" data-reeval-task="${escapeHtml(campLatestTask.id)}" title="${escapeHtml(campLatestTask.error_message || '代码已通过 L0–L2 门控，点击重新评测')}">
        <span>代码已过门控 · 评测失败${escapeHtml(failHint)}</span>
        <span>· 重新评测 →</span>
      </button>
    `;
  }
  if (campLatestTask && d0Ready && campLatestTask.status !== 'completed' && !campLatestTask.result_receipt_id) {
    return `
      <button type="button" class="choice-pill font-mono" style="height:32px;gap:6px;border-color:var(--c-success-border);color:var(--c-success-ink);" data-open-task-detail="${escapeHtml(campLatestTask.id)}">
        <span>✓ L0–L2 门控已通过</span>
        <span>· 工作台 →</span>
      </button>
    `;
  }
  return `
    <span class="text-xs text-subtle font-mono">
      ${escapeHtml(camp.machine_name || camp.machine_id)} · ${camp.target_gpu_count || 1}卡 ${escapeHtml(camp.parallel_strategy || 'TP')} · ${Math.round((camp.target_context_len || 32768) / 1024)}K · C=${camp.target_concurrency || 16} · ${escapeHtml(summarizeOffloadConfig(camp.offload_config, camp.external_cache_type))}
    </span>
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
          iconName: 'pipelines',
          title: '尚未创建推理引擎优化项目（0）',
          description: '先创建一个「优化项目」明确部署约束（卡数、上下文、分级 KV Cache、SLO），系统将自动核算硬件物理极限（Roofline），并按 6 步确定性研发闭环推进。',
          actionHtml: `
            <div class="flex-row" style="gap:10px;justify-content:center;flex-wrap:wrap;">
              <button type="button" class="btn" data-open-campaign-form="new" data-campaign-trigger="tester_report">${icon('upload', 14)} 从测试报告创建项目</button>
              <button type="button" class="btn" data-open-task-form="1">${icon('play', 14)} 直接发起单次诊断任务</button>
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
  const dec = rf.decodeRoofline || {};
  const pre = rf.prefillRoofline || {};
  const cap = rf.capacityRoofline || {};
  const curM = rf.currentMetrics || {};
  const baseM = rf.baselineMetrics || {};
  const recs = rf.recommendations || {};
  const competitors = camp.competitor_baselines || [];
  const rounds = camp.rounds || [];
  const deadEnds = rounds.filter((r) => isSubstantiveNegativeRound(r));

  const hasBaseline = Boolean(camp.baseline_receipt_id);
  const nextRoundNo = rounds.length + 1;
  const campReceipts = receipts.filter((r) => r.campaignId === camp.id || r.id === camp.baseline_receipt_id || r.id === camp.best_receipt_id);
  const pendingReviewList = campReceipts.filter(
    (r) => r.signoff?.status === 'pending' && !['baseline', 'smoke'].includes(r.phaseTag) && r.id !== camp.baseline_receipt_id,
  );
  const pendingReviewRcp = pendingReviewList[0] || null;
  const signedRcp = campReceipts.find(
    (r) => r.signoff?.status === 'approved' && r.gatesPassed === true && r.phaseTag !== 'baseline' && r.id !== camp.baseline_receipt_id,
  );
  const hasDelivered = Boolean(camp.has_delivered)
    || (ctx.data.releases || []).some((rel) => rel.status === 'published' && (rel.campaign_id === camp.id || (signedRcp && rel.receipt_id === signedRcp.id)))
    || (ctx.data.evolutionExports || []).some((ex) => ['ready', 'pushed'].includes(ex.status) && (ex.campaign_id === camp.id || (signedRcp && ex.receipt_id === signedRcp.id)));
  const optRounds = rounds.filter((r) => r.round_type !== 'onboarding_baseline');
  const hasRunningRound = rounds.some((r) => r.decision === 'running') || tasks.some((t) => t.campaign_id === camp.id && (t.status === 'running' || t.status === 'queued'));
  const campDay0Runs = (ctx.data.day0Runs || [])
    .filter((r) => r.campaign_id === camp.id)
    .sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
  const latestCampD0 = campDay0Runs[0] || null;
  const d0Running = Boolean(latestCampD0 && ['queued', 'running'].includes(latestCampD0.status));
  const d0Ready = Boolean(latestCampD0 && latestCampD0.status === 'completed' && latestCampD0.validation_ok === true);
  const d0NeedsRetry = Boolean(latestCampD0 && !d0Running && !d0Ready);

  const stage2State = hasBaseline ? 'done' : (d0Running || hasRunningRound ? 'active' : (d0Ready || d0NeedsRetry ? 'warning' : 'current'));
  const stage2Metric = hasBaseline
    ? `TPOT ${baseM.tpotMs ?? '—'}ms`
    : d0Running
      ? `Agent S${latestCampD0.current_step || 0}`
      : d0Ready
        ? 'Runner 已就绪'
        : d0NeedsRetry
          ? `待重试 #${latestCampD0.attempt_no}`
          : (hasRunningRound ? '执行中' : '待立基线');

  const sloChecks = rf.sloChecks || [];
  const stage3State = (hasBaseline && sloChecks.some((s) => s.passed === false))
    ? 'warning'
    : (!competitors.length && !camp.slo_ttft_ms && !camp.slo_tpot_ms && !camp.slo_throughput_tps ? 'current' : 'done');

  const flowNodes = [
    {
      step: '01',
      title: '部署约束',
      state: 'done',
      metric: `${camp.target_gpu_count || 1}卡 ${camp.parallel_strategy || 'TP'} · ${Math.round((camp.target_context_len || 32768) / 1024)}K`,
      actionLabel: '调整',
      actionAttrs: `data-open-campaign-form="${escapeHtml(camp.id)}"`,
    },
    {
      step: '02',
      title: '首次基线',
      state: stage2State,
      metric: stage2Metric,
      actionLabel: hasBaseline ? '查看' : (d0Running || d0NeedsRetry ? '工作台' : (d0Ready && latestCampD0?.apply_dir ? '部署' : '立基线')),
      actionAttrs: hasBaseline
        ? `data-open-receipt="${escapeHtml(camp.baseline_receipt_id)}"`
        : (d0Running || d0NeedsRetry)
          ? `data-open-task-detail="${escapeHtml(latestCampD0.task_id)}"`
          : (d0Ready && latestCampD0?.apply_dir)
            ? `data-promote-day0-run="${escapeHtml(latestCampD0.id)}"`
            : `data-launch-campaign-task="${escapeHtml(camp.id)}" data-launch-mode="onboarding_baseline"`,
    },
    {
      step: '03',
      title: '极限对标',
      state: stage3State,
      metric: `${hasBaseline && sloChecks.some((s) => s.passed === false) ? 'SLO未达标 · ' : ''}极限 ${dec.practicalTpotMs || '—'}ms · ${competitors.length}对标`,
      actionLabel: '录入',
      actionAttrs: `data-open-competitor-form="${escapeHtml(camp.id)}"`,
    },
    {
      step: '04',
      title: '多轮迭代',
      state: (hasDelivered || (signedRcp && !pendingReviewRcp)) ? 'done' : (hasBaseline ? 'current' : 'todo'),
      metric: `${optRounds.length}轮 · MBU ${dec.mbuPct ?? '—'}%`,
      actionLabel: `+第${nextRoundNo}轮`,
      actionAttrs: `data-open-round-form="${escapeHtml(camp.id)}"`,
    },
    {
      step: '05',
      title: '人工签核',
      state: pendingReviewRcp ? 'warning' : (signedRcp ? 'done' : 'todo'),
      metric: pendingReviewRcp ? `待验收 ${pendingReviewList.length}` : (signedRcp ? '已签核' : '待候选'),
      actionLabel: pendingReviewRcp ? '去签核' : '发起验收',
      actionAttrs: pendingReviewRcp
        ? `data-goto-review="${escapeHtml(pendingReviewRcp.id)}"`
        : `data-launch-campaign-task="${escapeHtml(camp.id)}" data-launch-mode="candidate_verify"`,
    },
    {
      step: '06',
      title: '成品交付',
      state: hasDelivered ? 'done' : (signedRcp ? 'current' : 'todo'),
      metric: hasDelivered ? '已完成交付' : (signedRcp ? '已解锁交付' : '签核解锁'),
      actionLabel: '交付',
      actionAttrs: `data-goto-release="${escapeHtml(camp.id)}:${escapeHtml(signedRcp?.id || '')}"`,
    },
  ];

  const flowStyleMap = {
    done: { border: 'var(--c-success-border)', bg: 'var(--c-success-bg)', dot: 'var(--c-success-ink)' },
    current: { border: 'var(--c-primary)', bg: 'var(--c-primary-light)', dot: 'var(--c-primary)' },
    active: { border: 'var(--c-primary)', bg: 'var(--c-primary-light)', dot: 'var(--c-primary)' },
    warning: { border: 'var(--c-warning-border)', bg: 'var(--c-warning-bg)', dot: 'var(--c-warning-ink)' },
    todo: { border: 'var(--c-border-light)', bg: 'var(--c-surface-tray)', dot: 'var(--c-ink-4)' },
  };

  const cTab = ctx.ui.campaignTab || 'rounds';
  const campOpts = campaigns.map((c) => ({
    value: c.id,
    label: `${c.name} (${(c.rounds || []).length}轮)`,
    sub: `${c.machine_name || ''} · ${c.target_gpu_count || 1}卡`,
  }));

  // Single .btn-primary in the entire viewport for the selected campaign's main advancing action (U4.2)
  let primaryAdvancingHtml = '';
  if (!hasBaseline && !d0Running && !hasRunningRound) {
    if (d0Ready && latestCampD0?.apply_dir) {
      primaryAdvancingHtml = `
        <button type="button" class="btn btn-sm" data-open-round-form="${escapeHtml(camp.id)}">+ 开启第 ${nextRoundNo} 轮</button>
        <button type="button" class="btn btn-sm btn-primary" data-promote-day0-run="${escapeHtml(latestCampD0.id)}">${icon('play', 13)} 使用此 Runner 立基线</button>
      `;
    } else {
      primaryAdvancingHtml = `
        <button type="button" class="btn btn-sm" data-open-round-form="${escapeHtml(camp.id)}">+ 开启第 ${nextRoundNo} 轮</button>
        <button type="button" class="btn btn-sm btn-primary" data-launch-campaign-task="${escapeHtml(camp.id)}" data-launch-mode="onboarding_baseline">${icon('play', 13)} 立即建立基线</button>
      `;
    }
  } else if (pendingReviewRcp) {
    primaryAdvancingHtml = `
      <button type="button" class="btn btn-sm" data-open-round-form="${escapeHtml(camp.id)}">+ 开启第 ${nextRoundNo} 轮</button>
      <button type="button" class="btn btn-sm btn-primary" data-goto-review="${escapeHtml(pendingReviewRcp.id)}">${icon('review', 13)} 去人工验收台签核</button>
    `;
  } else if (cTab === 'benchmarks') {
    primaryAdvancingHtml = `<button type="button" class="btn btn-sm btn-primary" data-open-competitor-form="${escapeHtml(camp.id)}">${icon('plus', 13)} 录入对标测试报告</button>`;
  } else if (signedRcp && !hasDelivered) {
    primaryAdvancingHtml = `
      <button type="button" class="btn btn-sm" data-open-round-form="${escapeHtml(camp.id)}">+ 开启第 ${nextRoundNo} 轮</button>
      <button type="button" class="btn btn-sm btn-primary" data-goto-release="${escapeHtml(camp.id)}:${escapeHtml(signedRcp.id)}">${icon('releases', 13)} 前往成品交付</button>
    `;
  } else {
    primaryAdvancingHtml = `<button type="button" class="btn btn-sm btn-primary" data-open-round-form="${escapeHtml(camp.id)}">${icon('plus', 13)} 开启第 ${nextRoundNo} 轮</button>`;
  }

  return `
    <div class="page-body" style="padding-top:8px;">
      <!-- Control Row 1 (36px, CLS = 0): Project Switcher + Inline Actions Left; Zero-Height Active Status Fusion Right -->
      <div class="flex-between flex-wrap" style="min-height:36px;gap:8px;margin-bottom:6px;align-items:center;">
        <div class="flex-row flex-wrap" style="gap:6px;align-items:center;">
          ${renderAdaptivePills({
            pickerId: 'tasks-campaign-switcher',
            options: campOpts,
            value: camp.id,
            actionAttr: 'select-campaign',
            mode: 'toolbar',
            pickerState: ctx.ui.pickers,
            allOption: false,
            placeholder: '检索优化项目…',
          })}
          <button type="button" class="btn btn-sm" data-open-campaign-form="${escapeHtml(camp.id)}" title="调整部署约束与 SLO">${icon('edit', 12)} 约束</button>
          ${renderRowMoreMenu({
            menuId: `camp-head:${camp.id}`,
            openMenuId: ctx.ui.openRowMenuId,
            items: [
              { label: '录入外部对标测试报告', attrs: `data-open-competitor-form="${escapeHtml(camp.id)}"` },
              { label: '按当前项目派生评测套件', attrs: `data-open-suite-form="from_campaign" data-suite-campaign="${escapeHtml(camp.id)}"` },
              { label: '删除当前优化项目', danger: true, attrs: `data-confirm-delete="campaign:${escapeHtml(camp.id)}" data-delete-label="${escapeHtml(camp.name)}"` },
            ],
          })}
        </div>
        <div class="flex-row" style="gap:6px;align-items:center;" data-live-slot="campaign-active-pill">
          ${renderCampaignActiveSlot(ctx, camp)}
        </div>
      </div>

      <!-- Control Row 2 (<= 84px): Single-Row Compact 6-Step Stage Flow Strip + Loop Bar (U2.2 4 Mandatory Elements) -->
      <div style="margin-bottom:8px;">
        <div style="display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:6px;">
          ${flowNodes.map((n) => {
            const st = flowStyleMap[n.state] || flowStyleMap.todo;
            return `
              <button type="button" style="display:flex;flex-direction:column;gap:3px;padding:6px 9px;border-radius:var(--r-md);border:1px solid ${st.border};background:${st.bg};cursor:pointer;text-align:left;min-width:0;" ${n.actionAttrs}>
                <div class="flex-between" style="gap:4px;width:100%;">
                  <span class="flex-row" style="gap:5px;min-width:0;">
                    <span style="width:7px;height:7px;border-radius:999px;background:${st.dot};flex-shrink:0;"></span>
                    <span class="font-mono text-xs text-subtle">${n.step}</span>
                    <span class="text-xs fw-600 truncate" style="color:var(--c-ink);">${escapeHtml(n.title)}</span>
                  </span>
                  <span class="text-xs fw-500" style="color:var(--c-primary);flex-shrink:0;">${escapeHtml(n.actionLabel)} →</span>
                </div>
                <div class="font-mono text-xs truncate" style="color:var(--c-ink-2);width:100%;">${escapeHtml(n.metric)}</div>
              </button>
            `;
          }).join('')}
        </div>
        <div class="flex-between flex-wrap text-xs text-subtle" style="margin-top:4px;padding:3px 10px;border-radius:var(--r-md);background:var(--c-surface-tray);border:1px solid var(--c-border-light);min-height:24px;">
          <span>↺ <strong>迭代回环</strong>：人工验收退回 / 识别三道墙瓶颈 ──▶ 建档问题知识库或沉淀无效方案回滚记录 ──▶ 开启 <strong>第 ${nextRoundNo} 轮</strong> 调优</span>
          <span class="font-mono">演化分支：${escapeHtml(camp.evo_branch || '未绑定')}</span>
        </div>
      </div>

      <!-- Control Row 3 (40px) + Primary First-Screen Data Table -->
      <div class="card-l2">
        <div class="panel-layer1">
          <div class="underline-tabs" role="tablist">
            <button type="button" role="tab" aria-selected="${cTab === 'rounds'}" class="underline-tab ${cTab === 'rounds' ? 'active' : ''}" data-campaign-tab="rounds">
              多轮迭代与实现记录 <span class="tab-count font-mono">${rounds.length}</span>
            </button>
            <button type="button" role="tab" aria-selected="${cTab === 'benchmarks'}" class="underline-tab ${cTab === 'benchmarks' ? 'active' : ''}" data-campaign-tab="benchmarks">
              对标标尺与测试报告 <span class="tab-count font-mono">${competitors.length}</span>
            </button>
            <button type="button" role="tab" aria-selected="${cTab === 'roofline'}" class="underline-tab ${cTab === 'roofline' ? 'active' : ''}" data-campaign-tab="roofline">
              物理极限与演进趋势
            </button>
          </div>
          <div class="flex-row" style="gap:6px;">
            ${primaryAdvancingHtml}
          </div>
        </div>

        ${cTab === 'roofline' ? `
          <div class="card-body flex-col" style="gap:12px;padding:14px 16px;">
            <div class="flex-between flex-wrap" style="gap:8px;">
              <div class="text-xs text-muted font-mono">
                ${escapeHtml(hw.label || '未知硬件')} × ${hw.gpuCount || 1} · 有效带宽 ${hw.effectiveBwGbps || '—'} GB/s · 有效算力 ${hw.effectiveTflops || '—'} TFLOPS · 总显存 ${hw.totalVramGb || '—'} GB
              </div>
              <div class="flex-row flex-wrap" style="gap:6px;align-items:center;">
                ${(rf.sloChecks || []).map((sc) => statusTag(
                  `${sc.key}：${sc.actual} (${sc.target})`,
                  sc.passed === true ? 'success' : sc.passed === false ? 'error' : 'neutral',
                  sc.passed !== null && sc.passed !== undefined,
                )).join('')}
                ${curM.receiptId ? statusTag(`当前最佳：${curM.receiptId.slice(0, 14)}`, 'info', false) : neutralTag('待建立首次实测基线')}
              </div>
            </div>

            <div class="eng-metric-grid-3">
              <div class="eng-kpi">
                <div class="eng-kpi-label">
                  <span>Decode 显存带宽墙</span>
                  ${dec.mbuPct != null ? statusTag(`MBU ${dec.mbuPct}%`, dec.mbuPct >= 75 ? 'success' : dec.mbuPct >= 50 ? 'info' : 'warning', false) : neutralTag('待实测')}
                </div>
                <div class="eng-kpi-num font-mono">${dec.practicalTpotMs || '—'}<span class="eng-kpi-unit">ms 实用极限</span></div>
                <div class="eng-kpi-sub font-mono">
                  理论 ${dec.theoryTpotMs || '—'}ms (${dec.practicalTps || '—'} tok/s) · 实测 <strong>${dec.currentTpotMs != null ? `${dec.currentTpotMs}ms` : '—'}</strong>
                </div>
                ${pctBar(dec.mbuPct, (dec.mbuPct || 0) >= 75 ? 'var(--c-success-ink)' : 'var(--c-primary)')}
              </div>

              <div class="eng-kpi">
                <div class="eng-kpi-label">
                  <span>Prefill 算力墙 (${Math.round((pre.refTokens || 8192) / 1024)}K)</span>
                  ${pre.mfuPct != null ? statusTag(`MFU ${pre.mfuPct}%`, pre.mfuPct >= 60 ? 'success' : 'info', false) : neutralTag('待实测')}
                </div>
                <div class="eng-kpi-num font-mono">${pre.practicalTtftMs || '—'}<span class="eng-kpi-unit">ms 实用极限</span></div>
                <div class="eng-kpi-sub font-mono">
                  理论 ${pre.theoryTtftMs || '—'}ms · 实测 <strong>${pre.currentTtftMs != null ? `${pre.currentTtftMs}ms` : '—'}</strong>
                  ${cap.externalApcTtftMs ? ` · APC <strong style="color:var(--c-success-ink);">~${cap.externalApcTtftMs}ms</strong>` : ''}
                </div>
                ${pctBar(pre.mfuPct, (pre.mfuPct || 0) >= 60 ? 'var(--c-success-ink)' : 'var(--c-info-ink)')}
              </div>

              <div class="eng-kpi">
                <div class="eng-kpi-label">
                  <span>显存与分级 KV 容量墙</span>
                  ${cap.externalCacheEnabled ? statusTag('已启用分级扩展', 'success', false) : neutralTag('纯 HBM')}
                </div>
                <div class="eng-kpi-num font-mono">${cap.activeMaxConcurrency ?? cap.hbmMaxConcurrency ?? 0}<span class="eng-kpi-unit">路活跃 @${Math.round((cap.targetContextLen || 32768) / 1024)}K</span></div>
                <div class="eng-kpi-sub font-mono">
                  目标 ${cap.targetConcurrency} 路 · HBM 可用 ${cap.availableHbmKvGb || 0}GB${cap.externalCacheEnabled ? ` · 外置分级缓存池可容纳 ${cap.cachedPoolConcurrency ?? cap.totalMaxConcurrency ?? 0} 路跨会话上下文` : ''}
                </div>
                ${pctBar(Math.min(100, (((cap.activeMaxConcurrency ?? cap.hbmMaxConcurrency ?? 0)) / Math.max(1, cap.targetConcurrency)) * 100), (cap.activeMaxConcurrency ?? cap.hbmMaxConcurrency ?? 0) >= cap.targetConcurrency ? 'var(--c-success-ink)' : 'var(--c-warning-ink)')}
              </div>
            </div>

            ${renderEvolutionTrendSvg(rounds, rf, competitors)}

            <details class="card-l3">
              <summary class="text-xs fw-600" style="cursor:pointer;">展开物理极限逼近与对标反超建议（L1–L4）</summary>
              <div class="eng-metric-grid-3" style="margin-top:10px;">
                <div class="eng-soft-block">
                  <div class="text-xs fw-600" style="margin-bottom:6px;">逼近当前物理极限（L1 / L3）</div>
                  <ul style="margin:0;padding-left:16px;font-size:12px;color:var(--c-ink-2);line-height:1.6;">
                    ${(recs.approaching || []).map((t) => `<li>${escapeHtml(t)}</li>`).join('') || '<li>采集首次基线后自动生成诊断建议</li>'}
                  </ul>
                </div>
                <div class="eng-soft-block">
                  <div class="text-xs fw-600" style="margin-bottom:6px;">扩展与突破物理极限（L2 / L4）</div>
                  <ul style="margin:0;padding-left:16px;font-size:12px;color:var(--c-ink-2);line-height:1.6;">
                    ${(recs.expanding || []).map((t) => `<li>${escapeHtml(t)}</li>`).join('')}
                  </ul>
                </div>
                <div class="eng-soft-block">
                  <div class="text-xs fw-600" style="margin-bottom:6px;">外部对标报告差距建议</div>
                  <ul style="margin:0;padding-left:16px;font-size:12px;color:var(--c-ink-2);line-height:1.6;">
                    ${(recs.competitor || []).length
                      ? recs.competitor.map((t) => `<li>${escapeHtml(t)}</li>`).join('')
                      : '<li>录入外部测试报告后自动核算逐项差距。</li>'}
                  </ul>
                </div>
              </div>
            </details>
          </div>
        ` : cTab === 'benchmarks' ? `
          <div class="table-scroll" data-scroll-key="camp-benchmarks">
            <table class="data-table">
              <thead>
                <tr>
                  <th>标尺来源</th>
                  <th>引擎 / 版本</th>
                  <th>上下文 / 并发</th>
                  <th class="col-num">TTFT P50</th>
                  <th class="col-num">TPOT P50</th>
                  <th class="col-num">峰值吞吐</th>
                  <th>说明 / 备注</th>
                  <th class="col-actions">操作</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>${statusTag('硬件实用极限', 'navy', false)}</td>
                  <td class="text-xs">${escapeHtml(hw.label || '—')} × ${hw.gpuCount || 1}</td>
                  <td class="font-mono text-xs">${Math.round((cap.targetContextLen || 32768) / 1024)}K · C=${cap.targetConcurrency}</td>
                  <td class="col-num font-mono text-xs">${pre.practicalTtftMs ? `${pre.practicalTtftMs} ms` : '—'}</td>
                  <td class="col-num font-mono text-xs">${dec.practicalTpotMs ? `${dec.practicalTpotMs} ms` : '—'}</td>
                  <td class="col-num font-mono text-xs">单流 ${dec.practicalTps || '—'} tok/s</td>
                  <td class="text-xs text-muted">80% 带宽 / 68% 算力实用上界</td>
                  <td class="col-actions"><span class="text-subtle">—</span></td>
                </tr>
                <tr>
                  <td>${statusTag('XEngine 初始基线', baseM.receiptId ? 'info' : 'neutral', false)}</td>
                  <td class="font-mono text-xs">${escapeHtml(baseM.version || '尚未采集')}</td>
                  <td class="font-mono text-xs">${Math.round((camp.target_context_len || 32768) / 1024)}K · C=${camp.target_concurrency || 16}</td>
                  <td class="col-num font-mono text-xs">${baseM.ttftMs != null ? `${baseM.ttftMs} ms` : '—'}</td>
                  <td class="col-num font-mono text-xs">${baseM.tpotMs != null ? `${baseM.tpotMs} ms` : '—'}</td>
                  <td class="col-num font-mono text-xs">${baseM.throughputTps != null ? `${baseM.throughputTps} tok/s` : '—'}</td>
                  <td class="text-xs text-muted font-mono">${baseM.receiptId ? `Run: ${escapeHtml(baseM.receiptId)}` : '待采集首次基线'}</td>
                  <td class="col-actions">
                    ${baseM.receiptId
                      ? `<button type="button" class="btn btn-sm" data-open-receipt="${escapeHtml(baseM.receiptId)}">查看报告</button>`
                      : `<button type="button" class="btn btn-sm" data-launch-campaign-task="${escapeHtml(camp.id)}" data-launch-mode="onboarding_baseline">建立基线</button>`}
                  </td>
                </tr>
                ${curM.receiptId && curM.receiptId !== baseM.receiptId ? `
                  <tr style="background:var(--c-success-bg);">
                    <td>${statusTag('XEngine 当前最佳', 'success', false)}</td>
                    <td class="font-mono text-xs">${escapeHtml(curM.version || 'XEngine')}</td>
                    <td class="font-mono text-xs">${Math.round((camp.target_context_len || 32768) / 1024)}K · C=${camp.target_concurrency || 16}</td>
                    <td class="col-num font-mono text-xs"><strong>${curM.ttftMs != null ? `${curM.ttftMs} ms` : '—'}</strong></td>
                    <td class="col-num font-mono text-xs"><strong>${curM.tpotMs != null ? `${curM.tpotMs} ms` : '—'}</strong></td>
                    <td class="col-num font-mono text-xs"><strong>${curM.throughputTps != null ? `${curM.throughputTps} tok/s` : '—'}</strong></td>
                    <td class="text-xs text-muted font-mono">Run: ${escapeHtml(curM.receiptId)} · MBU ${dec.mbuPct ?? '—'}%</td>
                    <td class="col-actions"><button type="button" class="btn btn-sm" data-open-receipt="${escapeHtml(curM.receiptId)}">查看报告</button></td>
                  </tr>
                ` : ''}
                ${competitors.map((cb) => `
                  <tr>
                    <td>${cb.source === 'tester_report' || cb.source_type === 'tester_report' ? statusTag('测试人员报告', 'warning', false) : neutralTag('外部竞品基线')}</td>
                    <td class="text-xs"><strong>${escapeHtml(cb.engine || '外部引擎')}</strong><div class="text-subtle">${escapeHtml(cb.title || cb.label || '')}</div></td>
                    <td class="font-mono text-xs">${cb.context_len ? `${Math.round(cb.context_len / 1024)}K` : '—'} · C=${cb.concurrency || '—'}</td>
                    <td class="col-num font-mono text-xs">${cb.ttft_ms != null ? `${cb.ttft_ms} ms` : '—'}</td>
                    <td class="col-num font-mono text-xs">${cb.tpot_ms != null ? `${cb.tpot_ms} ms` : '—'}</td>
                    <td class="col-num font-mono text-xs">${cb.throughput_tps != null ? `${cb.throughput_tps} tok/s` : '—'}</td>
                    <td class="text-xs text-muted truncate" style="max-width:200px;" title="${escapeHtml(cb.notes || cb.raw_text || '')}">${escapeHtml(cb.notes || (cb.raw_text ? cb.raw_text.slice(0, 48) : '—'))}</td>
                    <td class="col-actions">
                      <div class="row-actions">
                        <button type="button" class="btn btn-sm" data-edit-competitor="${escapeHtml(camp.id)}:${escapeHtml(cb.id)}">编辑</button>
                        <button type="button" class="btn btn-sm btn-danger-soft" data-confirm-delete="competitor" data-target-id="${escapeHtml(camp.id)}:${escapeHtml(cb.id)}" data-target-name="${escapeHtml(cb.title || cb.label || cb.engine || '对标报告')}">删除</button>
                      </div>
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        ` : `
          ${rounds.length === 0 ? emptyState({
            iconName: 'pipelines',
            title: '当前项目尚无迭代轮次记录（0）',
            description: '点击右上角主按钮建立首次实测基线或开启第 1 轮迭代，每轮原生支持 1:N 聚合预检、Agent 编码调优与正式回归验收。',
          }) : `
            <div class="table-scroll" data-scroll-key="camp-rounds">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>轮次</th>
                    <th>梯度 / 工程主题与假设</th>
                    <th>关联执行任务 (1:N)</th>
                    <th class="col-num">实测指标 (TTFT / TPOT / 吞吐)</th>
                    <th>本轮结论</th>
                    <th class="col-actions">操作</th>
                  </tr>
                </thead>
                <tbody>
                  ${rounds.map((rd) => {
                    const [dLbl, dTone] = ROUND_DECISION_MAP[rd.decision] || [rd.decision, 'neutral'];
                    const snap = rd.metrics_snapshot || {};
                    const rdTasks = (rd.tasks && rd.tasks.length)
                      ? rd.tasks
                      : tasks.filter((t) => t.round_id === rd.id || (rd.task_id && t.id === rd.task_id));
                    const latestRdTask = rdTasks[0] || null;
                    const latestRdD0 = latestRdTask
                      ? (ctx.data.day0Runs || []).find((dr) => dr.task_id === latestRdTask.id)
                      : null;
                    const latestEvalFailedAfterCodePass = Boolean(
                      latestRdTask
                      && latestRdTask.status === 'failed'
                      && (latestRdD0?.validation_ok || String(latestRdTask.xengine_version_id || '').startsWith('ver-opt-') || String(latestRdTask.xengine_version_id || '').startsWith('ver-day0-')),
                    );
                    const latestFailedNoReceipt = Boolean(latestRdTask && latestRdTask.status === 'failed' && !latestRdTask.result_receipt_id);
                    const reevalTargetTask = latestRdTask && !['queued', 'running'].includes(latestRdTask.status) ? latestRdTask : null;
                    const linkedRcp = receipts.find((r) => r.id === rd.receipt_id);
                    const delLabel = `第 ${rd.round_no} 轮「${rd.title}」`;
                    return `
                      <tr>
                        <td class="font-mono fw-600">
                          <div>第 ${rd.round_no} 轮</div>
                          ${rd.git_branch ? `<div class="text-xs text-subtle truncate" style="max-width:110px;" title="${escapeHtml(rd.git_branch)}">${escapeHtml(rd.git_branch)}</div>` : ''}
                        </td>
                        <td>
                          <div class="flex-row" style="gap:6px;">
                            ${rd.ladder_level ? neutralTag(rd.ladder_level) : neutralTag('综合调优')}
                            <strong>${escapeHtml(rd.title)}</strong>
                          </div>
                          ${rd.hypothesis ? `<div class="text-xs text-muted" style="margin-top:2px;">假设：${escapeHtml(rd.hypothesis)}</div>` : ''}
                          ${rd.dead_end_reason ? `<div class="text-xs" style="color:var(--c-error-ink);margin-top:2px;">回滚记录：${escapeHtml(rd.dead_end_reason)}</div>` : ''}
                        </td>
                        <td>
                          ${rdTasks.length === 0 ? `<span class="text-xs text-subtle">尚未发起执行</span>` : `
                            <div class="choice-pills choice-pills-sm" style="gap:4px;">
                              ${rdTasks.slice(0, 3).map((rt) => {
                                const rtD0 = (ctx.data.day0Runs || []).find((dr) => dr.task_id === rt.id);
                                const isCodePassEvalFail = rt.status === 'failed' && Boolean(rtD0?.validation_ok);
                                const isFailed = rt.status === 'failed';
                                const stTxt = (rt.status === 'running' || (rtD0 && ['queued', 'running'].includes(rtD0.status)))
                                  ? '执行中'
                                  : rt.status === 'queued'
                                    ? '排队中'
                                    : rt.status === 'completed'
                                      ? '已完成'
                                      : rt.status === 'awaiting_review'
                                        ? '待验收'
                                        : isCodePassEvalFail
                                          ? '代码已过/评测失败'
                                          : isFailed
                                            ? '失败'
                                            : rt.status === 'cancelled'
                                              ? '已取消'
                                              : rt.status;
                                const pillStyle = isFailed
                                  ? 'border-color:var(--c-error-border);background:var(--c-error-bg);color:var(--c-error-ink);'
                                  : '';
                                const tipTxt = isFailed && rt.error_message
                                  ? `${rt.name} — 失败原因：${rt.error_message}`
                                  : rt.name;
                                return `
                                  <button type="button" class="choice-pill font-mono" style="${pillStyle}" data-open-task-detail="${escapeHtml(rt.id)}" title="${escapeHtml(tipTxt)}">
                                    ${escapeHtml(rt.id.slice(-6))} · ${escapeHtml(stTxt)}
                                  </button>
                                `;
                              }).join('')}
                              ${rdTasks.length > 3 ? `<span class="text-xs text-subtle font-mono">+${rdTasks.length - 3}</span>` : ''}
                            </div>
                          `}
                        </td>
                        <td class="col-num font-mono text-xs">
                          ${(() => {
                            const hasSnap = snap.ttftMs != null || snap.tpotMs != null || snap.throughputTps != null;
                            const baseInfo = linkedRcp ? resolveBaselineReceipt(linkedRcp, ctx) : { baseline: null };
                            const cmp = (linkedRcp && baseInfo.baseline) ? computeReceiptComparison(linkedRcp, baseInfo.baseline) : null;
                            const gainPct = cmp?.headlineGainPct;
                            const gainChip = gainPct != null
                              ? `<div style="margin-top:3px;"><button type="button" class="perf-delta-chip font-mono ${gainPct >= 0 ? 'perf-delta-good' : 'perf-delta-bad'}" style="cursor:pointer;" data-open-compare-pair="${escapeHtml(baseInfo.baseline.id)}:${escapeHtml(linkedRcp.id)}" title="点击查看与测试基线的逐场景对比">vs 基线 ${gainPct >= 0 ? '+' : ''}${gainPct.toFixed(1)}%</button></div>`
                              : (linkedRcp && camp.baseline_receipt_id === linkedRcp.id ? `<div style="margin-top:3px;">${neutralTag('项目测试基线')}</div>` : '');
                            const failNote = latestFailedNoReceipt
                              ? `<div style="margin-top:4px;color:var(--c-error-ink);" title="${escapeHtml(latestRdTask.error_message || latestRdTask.current_step || '评测失败')}">最新 ${escapeHtml(latestRdTask.id.slice(-6))} 评测失败：${escapeHtml((latestRdTask.error_message || latestRdTask.current_step || '执行失败').slice(0, 22))}</div>`
                              : '';
                            return hasSnap
                              ? `<div>${snap.ttftMs ?? '—'}ms / ${snap.tpotMs ?? '—'}ms / ${snap.throughputTps ?? '—'}</div>${gainChip}${failNote}`
                              : (latestFailedNoReceipt
                                ? `<div style="color:var(--c-error-ink);">${escapeHtml(latestRdTask.current_step || '评测失败')}</div>${failNote}`
                                : (rdTasks[0] ? `<span class="text-muted">${escapeHtml(rdTasks[0].current_step || rdTasks[0].status)}</span>` : '—'));
                          })()}
                        </td>
                        <td>
                          ${statusTag(dLbl, dTone, rd.decision === 'running')}
                          ${latestEvalFailedAfterCodePass ? `<div style="margin-top:3px;">${statusTag('最新待重测', 'warning', false)}</div>` : ''}
                        </td>
                        <td class="col-actions">
                          <div class="row-actions">
                            ${latestEvalFailedAfterCodePass
                              ? `<button type="button" class="btn btn-sm" data-reeval-task="${escapeHtml(latestRdTask.id)}" title="保留已通过门控的代码版本，直接重新执行 Evalith 评测">重新评测</button>`
                              : `<button type="button" class="btn btn-sm" data-launch-campaign-task="${escapeHtml(camp.id)}" data-launch-round="${escapeHtml(rd.id)}" data-launch-mode="${rd.round_type === 'onboarding_baseline' ? 'onboarding_baseline' : 'iteration_smoke'}">${rdTasks.length ? '+ 新执行' : '发起执行'}</button>`}
                            ${rdTasks[0]
                              ? `<button type="button" class="btn btn-sm" data-open-task-detail="${escapeHtml(rdTasks[0].id)}">工作台</button>`
                              : (linkedRcp ? `<button type="button" class="btn btn-sm" data-goto-review="${escapeHtml(linkedRcp.id)}">验收</button>` : '')}
                            ${renderRowMoreMenu({
                              menuId: `round:${rd.id}`,
                              openMenuId: ctx.ui.openRowMenuId,
                              items: [
                                reevalTargetTask ? { label: '更新评测（对当前代码重新评测）', attrs: `data-reeval-task="${escapeHtml(reevalTargetTask.id)}"` } : null,
                                latestEvalFailedAfterCodePass ? { label: '+ 新执行（发起新一轮 AI 调优）', attrs: `data-launch-campaign-task="${escapeHtml(camp.id)}" data-launch-round="${escapeHtml(rd.id)}" data-launch-mode="iteration_smoke"` } : null,
                                linkedRcp ? { label: '进入人工验收台', attrs: `data-goto-review="${escapeHtml(linkedRcp.id)}"` } : null,
                                { label: '编辑轮次信息', attrs: `data-edit-round="${escapeHtml(camp.id)}:${escapeHtml(rd.id)}"` },
                                rd.decision !== 'reverted_dead_end' ? { label: '标记无效方案并归档回滚原因', attrs: `data-mark-dead-end="${escapeHtml(camp.id)}:${escapeHtml(rd.id)}"` } : null,
                                { label: '删除本轮及下属过程记录', danger: true, attrs: `data-confirm-delete="round" data-target-id="${escapeHtml(camp.id)}:${escapeHtml(rd.id)}" data-target-name="${escapeHtml(delLabel)}"` },
                              ],
                            })}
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
            <div style="border-top:1px solid var(--c-border-light);background:var(--c-error-bg);padding:8px 16px;">
              <div class="text-xs fw-600" style="color:var(--c-error-ink);margin-bottom:3px;">无效方案与回滚记录（${deadEnds.length} 条 · 开启后续 Agent 轮次时自动作为负样本硬约束注入，含实测指标对比与代码 Diff 摘要）</div>
              <div class="text-xs" style="color:var(--c-ink-2);line-height:1.5;">
                ${deadEnds.map((de) => {
                  const dm = de.metrics_snapshot || {};
                  const mParts = [
                    dm.ttftMs != null ? `TTFT ${Number(dm.ttftMs).toFixed(0)}ms` : '',
                    dm.tpotMs != null ? `TPOT ${Number(dm.tpotMs).toFixed(2)}ms` : '',
                    dm.throughputTps != null ? `${Number(dm.throughputTps).toFixed(1)} tok/s` : '',
                  ].filter(Boolean).join(' / ');
                  return `<span>• <strong>第 ${de.round_no} 轮${de.ladder_level ? ` (${escapeHtml(de.ladder_level)})` : ''}</strong>：${escapeHtml(de.dead_end_reason || de.title)}${mParts ? `（${escapeHtml(mParts)}）` : ''}</span>`;
                }).join(' &nbsp;|&nbsp; ')}
              </div>
            </div>
          ` : ''}
        `}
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
  const liveTask = tasks.find((t) => t.status === 'running' || t.status === 'queued')
    || tasks.find((t) => (ctx.data.day0Runs || []).some((r) => r.task_id === t.id && ['queued', 'running', 'paused'].includes(r.status)));

  return `
    <div class="page-body" style="padding-top:10px;">
      <div class="card-l2">
        <!-- Zero-Height Active Task Fusion in panel-layer1 (CLS = 0) -->
        <div class="panel-layer1">
          <div class="underline-tabs" role="tablist">
            ${[
              ['all', '全部任务', tasks.length],
              ['running', '执行中', tasks.filter((t) => t.status === 'running' || t.status === 'queued').length],
              ['review', '待验收', tasks.filter((t) => t.status === 'awaiting_review').length],
              ['done', '已结束', tasks.filter((t) => ['completed', 'failed', 'cancelled'].includes(t.status)).length],
            ].map(([k, l, cnt]) => `
              <button type="button" class="underline-tab ${filter === k ? 'active' : ''}" data-tf-tab="${k}">
                ${l} <span class="tab-count font-mono">${cnt}</span>
              </button>
            `).join('')}
          </div>
          <div class="flex-row" style="gap:8px;align-items:center;">
            ${liveTask ? `
              <button type="button" class="choice-pill is-selected font-mono" style="height:30px;gap:6px;" data-open-task-detail="${escapeHtml(liveTask.id)}">
                <span class="dot-d3" aria-hidden="true"></span>
                <span class="truncate" style="max-width:200px;">${escapeHtml(liveTask.name)}</span>
                <span>· 工作台 →</span>
              </button>
            ` : `<span class="text-xs text-subtle">点击任务名直达全宽实时双栏工作台</span>`}
          </div>
        </div>

        ${list.length === 0 ? emptyState({
          iconName: 'pipelines',
          title: tasks.length === 0 ? '暂无执行任务记录（0）' : '当前筛选下无匹配任务',
          description: tasks.length === 0
            ? '在「优化项目」发起基线/迭代验证或点击右上角「新建执行任务」即可启动真机流水线。'
            : '请切换任务状态筛选标签。',
          actionHtml: tasks.length === 0 ? '' : `<button type="button" class="btn" data-tf-tab="all">查看全部任务</button>`,
        }) : `
          <div class="table-scroll" data-scroll-key="tasks-queue-table">
            <table class="data-table">
              <thead>
                <tr>
                  <th>任务名称 / 所属优化项目</th>
                  <th>执行阶段与套件</th>
                  <th>机器 / 卡槽</th>
                  <th>状态与 Agent 进度</th>
                  <th>更新时间</th>
                  <th class="col-actions">操作</th>
                </tr>
              </thead>
              <tbody>
                ${list.map((t) => {
                  const camp = campaigns.find((c) => c.id === t.campaign_id);
                  const latestD0 = (ctx.data.day0Runs || [])
                    .filter((r) => r.task_id === t.id)
                    .sort((a, b) => (b.attempt_no || 0) - (a.attempt_no || 0))[0];
                  const d0Tag = latestD0
                    ? statusTag(
                      ['queued', 'running'].includes(latestD0.status)
                        ? `Agent S${latestD0.current_step || 0}`
                        : latestD0.status === 'paused'
                          ? '已暂停 · 可续跑'
                          : latestD0.validation_ok
                            ? `Day-0 通过 #${latestD0.attempt_no}`
                            : `Agent #${latestD0.attempt_no}`,
                      ['queued', 'running'].includes(latestD0.status) ? 'navy' : latestD0.validation_ok ? 'success' : 'warning',
                      ['queued', 'running'].includes(latestD0.status),
                    )
                    : '';
                  const isRunning = t.status === 'running' || t.status === 'queued';
                  return `
                    <tr>
                      <td>
                        <button type="button" class="cell-primary-link fw-600" style="text-align:left;" data-open-task-detail="${escapeHtml(t.id)}">${escapeHtml(t.name)}</button>
                        <div class="text-xs text-subtle font-mono">
                          ${escapeHtml(t.id)}${camp ? ` · <button type="button" class="cell-primary-link text-xs" style="font-weight:500;" data-jump-campaign="${escapeHtml(camp.id)}">项目：${escapeHtml(camp.name)}</button>` : ''}
                        </div>
                      </td>
                      <td>
                        ${neutralTag(MODE_LABELS[t.task_mode] || t.task_mode)}
                        <div class="text-xs font-mono text-subtle" style="margin-top:2px;">${escapeHtml(t.suite_id || 'quick_smoke')}</div>
                      </td>
                      <td class="font-mono text-xs">${escapeHtml(t.machine_name || t.machine_id)} · GPU ${escapeHtml(t.gpu_indices || '0')}</td>
                      <td>
                        <div class="flex-row flex-wrap" style="gap:5px;">${taskStatusTag(t.status, latestD0, t)} ${d0Tag} ${verdictBadge(t.verdict_status)}</div>
                        <div class="text-xs text-muted" style="margin-top:2px;">${escapeHtml(t.current_step || '')}</div>
                        ${t.status === 'failed' && t.error_message ? `<div class="text-xs truncate" style="max-width:260px;margin-top:2px;color:var(--c-error-ink);" title="${escapeHtml(t.error_message)}">原因：${escapeHtml(t.error_message)}</div>` : ''}
                      </td>
                      <td class="font-mono text-xs text-subtle">${fmtDate(t.updated_at)}</td>
                      <td class="col-actions">
                        <div class="row-actions">
                          <button type="button" class="btn btn-sm" data-open-task-detail="${escapeHtml(t.id)}">工作台</button>
                          ${t.result_receipt_id
                            ? `<button type="button" class="btn btn-sm" data-goto-review="${escapeHtml(t.result_receipt_id)}">验收</button>`
                            : isRunning
                              ? `<button type="button" class="btn btn-sm btn-danger-soft" data-cancel-task="${escapeHtml(t.id)}">终止</button>`
                              : `<button type="button" class="btn btn-sm" data-reeval-task="${escapeHtml(t.id)}" title="保留当前锁定代码版本，直接重新评测">重新评测</button>`}
                          ${renderRowMoreMenu({
                            menuId: `task:${t.id}`,
                            openMenuId: ctx.ui.openRowMenuId,
                            items: [
                              !isRunning ? { label: '更新评测（对当前代码重新评测）', attrs: `data-reeval-task="${escapeHtml(t.id)}"` } : null,
                              !isRunning ? { label: '克隆全部参数重跑任务', attrs: `data-retry-task="${escapeHtml(t.id)}"` } : null,
                              !isRunning && t.status === 'failed' ? { label: '建档至问题知识库', attrs: `data-jump-task-issue="${escapeHtml(t.id)}"` } : null,
                              isRunning ? { label: '终止并释放临时沙箱', danger: true, attrs: `data-cancel-task="${escapeHtml(t.id)}"` } : null,
                              !isRunning ? { label: '删除任务及过程事件', danger: true, attrs: `data-confirm-delete="task:${escapeHtml(t.id)}" data-delete-label="${escapeHtml(t.name)}"` } : null,
                            ],
                          })}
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
    <div class="page-body" style="padding-top:10px;">
      <div class="card-l2">
        <div class="panel-layer2">
          <div class="filter-left">
            <span class="text-xs text-subtle">受管沙箱仅管理 <code>xforge-sbx-*</code> 容器并绑定目标机 <code>127.0.0.1</code> 回环端口，强制 TTL 自动回收，签核后默认自动释卡。</span>
          </div>
        </div>
        ${sandboxes.length === 0 ? emptyState({
          iconName: 'compute',
          title: '当前无受管沙箱记录（0）',
          description: '执行基线或正式回归验收任务时会自动拉起受管沙箱，也可点击右上角「拉起受管沙箱」手动启动独立调试容器。',
        }) : `
          <div class="table-scroll" data-scroll-key="sandboxes-table">
            <table class="data-table">
              <thead>
                <tr>
                  <th>沙箱名称 / 容器标识</th>
                  <th>机器 / GPU 卡槽</th>
                  <th>回环端点</th>
                  <th>状态</th>
                  <th>TTL 自动回收时间</th>
                  <th class="col-actions">操作</th>
                </tr>
              </thead>
              <tbody>
                ${sandboxes.map((s) => `
                  <tr>
                    <td>
                      <div class="fw-600">${escapeHtml(s.name)}</div>
                      <div class="font-mono text-xs text-subtle">${escapeHtml(s.container_name)}</div>
                    </td>
                    <td class="font-mono text-xs">${escapeHtml(s.machine_name || s.machine_id)} · GPU ${escapeHtml(s.gpu_indices)}</td>
                    <td class="font-mono text-xs">${escapeHtml(s.endpoint_url || '—')}</td>
                    <td>${sandboxStatusTag(s)}</td>
                    <td class="font-mono text-xs text-subtle">${fmtDate(s.expires_at)}</td>
                    <td class="col-actions">
                      <div class="row-actions">
                        <button type="button" class="btn btn-sm" data-check-sandbox="${escapeHtml(s.id)}">探测</button>
                        <button type="button" class="btn btn-sm" data-open-sandbox-logs="${escapeHtml(s.id)}">日志</button>
                        ${s.status === 'running' || s.status === 'starting'
                          ? `<button type="button" class="btn btn-sm btn-danger-soft" data-confirm-stop-sandbox="${escapeHtml(s.id)}" data-target-name="${escapeHtml(s.container_name)}">停止释卡</button>`
                          : `<button type="button" class="btn btn-sm btn-danger-soft" data-confirm-delete="sandbox:${escapeHtml(s.id)}" data-delete-label="${escapeHtml(s.name)}">删除</button>`}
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

// ── Full-Width Subpage: Create Managed Sandbox (#tasks/sandbox-form) ──
function renderSandboxFormSubpage(ctx) {
  const f = ctx.ui.sandboxForm || initSandboxForm(ctx);
  ctx.ui.sandboxForm = f;
  const allowedMachines = (ctx.data.machines || []).filter((m) => m.auth_status !== 'forbidden');
  const weights = ctx.data.weights || [];
  const images = ctx.data.baseImages || [];
  const xes = (ctx.data.componentVersions || []).filter((v) => v.component === 'xengine');
  const selMachine = allowedMachines.find((m) => m.id === f.machine_id);
  const probedGpus = getMachineProbe(selMachine)?.gpus || [];
  const selectedGpuList = String(f.gpu_indices || '0').split(',').map((s) => s.trim()).filter(Boolean);
  const machineWeights = weights.filter((w) => !f.machine_id || w.machine_id === f.machine_id);
  const weightOpts = (machineWeights.length ? machineWeights : weights).map((w) => ({ value: w.id, label: w.name, sub: w.path }));
  const imageOpts = images.map((im) => ({ value: im.id, label: im.name, sub: im.image_uri }));
  const xeOpts = xes.map((v) => ({ value: v.id, label: `${v.name} (${v.git_ref || v.source_type || 'local'})` }));
  const busy = ctx.ui.busyKey === 'sandbox-start';

  // L1 logical slot conflict preview
  const activeMachineSbxs = (ctx.data.sandboxes || []).filter((s) => s.machine_id === f.machine_id && ['starting', 'running'].includes(s.status));
  const occupiedIndices = new Set();
  activeMachineSbxs.forEach((s) => String(s.gpu_indices || '').split(',').map((x) => x.trim()).filter(Boolean).forEach((x) => occupiedIndices.add(x)));
  const conflictGpus = selectedGpuList.filter((idx) => occupiedIndices.has(idx));

  return `
    <div class="page-body">
      ${renderSubpageHeader({
        backLabel: '返回受管沙箱',
        backAttr: 'task-view',
        backVal: 'sandboxes',
        title: '拉起受管 XEngine 沙箱',
        badgeHtml: neutralTag('127.0.0.1 回环绑定 · TTL 自动回收'),
      })}

      <div style="display:grid;grid-template-columns:minmax(0,1.9fr) minmax(300px,1fr);gap:18px;align-items:start;">
        <div class="flex-col" style="gap:16px;">
          <div class="eng-section" style="margin:0;">
            <div class="eng-section-head">
              <div class="form-section-title"><span class="form-section-num">1</span> 目标算力机、空闲卡槽与模型权重</div>
            </div>
            <div class="eng-section-body flex-col" style="gap:14px;">
              <div class="field-group">
                <label class="field-label">沙箱名称 *</label>
                <input class="input-field" type="text" value="${escapeHtml(f.name)}" data-focus-key="sbx:name" data-sp-form="sandboxForm" data-sp-field="name" />
              </div>

              <div class="field-group">
                <label class="field-label">目标算力机器 *</label>
                ${allowedMachines.length <= 6 ? renderChoiceCards({
                  cols: 3,
                  value: f.machine_id,
                  actionAttr: 'sbx-pick',
                  actionPrefix: 'machine_id:',
                  options: allowedMachines.map((m) => {
                    const gpus = getMachineProbe(m)?.gpus || [];
                    const freeCnt = gpus.filter((g) => (g.memUsedMiB || 0) < 4096).length;
                    return {
                      value: m.id,
                      title: m.name,
                      meta: m.backend,
                      desc: gpus.length ? `${gpus.length} 卡 · ${freeCnt} 卡空闲` : (m.hardware_summary || '点击选择'),
                    };
                  }),
                }) : renderAdaptivePills({
                  pickerId: 'sbx-machine-picker',
                  options: allowedMachines.map((m) => ({ value: m.id, label: `${m.name} (${m.backend})`, sub: m.ssh_host || 'local' })),
                  value: f.machine_id,
                  actionAttr: 'sbx-pick',
                  actionPrefix: 'machine_id:',
                  mode: 'inline',
                  pickerState: ctx.ui.pickers,
                })}
              </div>

              ${renderMachineHardwarePanel(ctx, selMachine, selectedGpuList.length)}

              ${probedGpus.length ? `
                <div class="field-group">
                  <label class="field-label"><span>点选空闲加速卡槽（支持多卡 TP=${Math.max(1, selectedGpuList.length)}）</span><span class="font-mono text-xs text-subtle">已选：GPU ${escapeHtml(f.gpu_indices || '0')}</span></label>
                  <div class="choice-pills">
                    ${probedGpus.map((g) => {
                      const idxStr = String(g.index);
                      const picked = selectedGpuList.includes(idxStr);
                      const isFree = (g.memUsedMiB || 0) < 4096 && !occupiedIndices.has(idxStr);
                      return `
                        <button type="button" class="choice-pill font-mono ${picked ? 'is-selected' : ''}"
                          ${!picked && !isFree ? 'style="border-color:var(--c-warning-border);color:var(--c-warning-ink);"' : ''}
                          data-toggle-sbx-gpu="${idxStr}">
                          GPU ${idxStr} · ${occupiedIndices.has(idxStr) ? '沙箱已占' : (isFree ? '空闲' : `${Math.round((g.memUsedMiB || 0) / 1024)}G已占`)}
                        </button>
                      `;
                    }).join('')}
                  </div>
                </div>
              ` : `
                <div class="field-group">
                  <label class="field-label">GPU 卡槽号（逗号分隔）*</label>
                  <input class="input-field font-mono" type="text" value="${escapeHtml(f.gpu_indices)}" data-focus-key="sbx:gpu_indices" data-sp-form="sandboxForm" data-sp-field="gpu_indices" />
                </div>
              `}

              <div class="field-group">
                <label class="field-label">本地模型权重 *</label>
                ${renderAdaptivePills({
                  pickerId: 'sbx-weight-picker',
                  options: weightOpts,
                  value: f.weight_id,
                  actionAttr: 'sbx-pick',
                  actionPrefix: 'weight_id:',
                  mode: 'inline',
                  pickerState: ctx.ui.pickers,
                  placeholder: '检索模型权重名称或路径…',
                })}
              </div>
            </div>
          </div>

          <div class="eng-section" style="margin:0;">
            <div class="eng-section-head">
              <div class="form-section-title"><span class="form-section-num">2</span> 运行镜像、XEngine 挂载版本与服务参数</div>
            </div>
            <div class="eng-section-body flex-col" style="gap:14px;">
              <div class="field-group">
                <label class="field-label">基础运行镜像 *</label>
                ${renderAdaptivePills({
                  pickerId: 'sbx-image-picker',
                  options: imageOpts,
                  value: f.base_image_id,
                  actionAttr: 'sbx-pick',
                  actionPrefix: 'base_image_id:',
                  mode: 'inline',
                  pickerState: ctx.ui.pickers,
                })}
              </div>

              <div class="field-group">
                <label class="field-label"><span>挂载覆盖 XEngine 源码版本（可选）</span>${f.xengine_version_id ? `<button type="button" class="btn btn-sm" style="height:22px;padding:0 8px;font-size:11px;" data-sbx-pick="xengine_version_id:">改用基础镜像内置 Worker</button>` : '<span class="text-xs text-subtle">当前使用基础镜像内置 Worker</span>'}</label>
                ${renderXengineVersionPicker({
                  pickerId: 'sbx-xengine-picker',
                  versions: xes,
                  value: f.xengine_version_id,
                  actionAttr: 'sbx-pick',
                  actionPrefix: 'xengine_version_id:',
                  ctx,
                })}
              </div>

              <div class="form-grid-3">
                <div class="field-group">
                  <label class="field-label">最大上下文 (max_model_len)</label>
                  ${renderChoicePills({
                    size: 'sm',
                    value: String(f.max_model_len || 32768),
                    actionAttr: 'sbx-pick',
                    actionPrefix: 'max_model_len:',
                    options: [[8192, '8K'], [32768, '32K'], [65536, '64K'], [131072, '128K']].map(([v, l]) => ({ value: String(v), label: l })),
                  })}
                </div>
                <div class="field-group">
                  <label class="field-label">并发序列 (max_seqs)</label>
                  ${renderChoicePills({
                    size: 'sm',
                    value: String(f.max_seqs || 16),
                    actionAttr: 'sbx-pick',
                    actionPrefix: 'max_seqs:',
                    options: [1, 8, 16, 32, 64].map((v) => ({ value: String(v), label: `C=${v}` })),
                  })}
                </div>
                <div class="field-group">
                  <label class="field-label">超时自动回收 (TTL)</label>
                  ${renderChoicePills({
                    size: 'sm',
                    value: String(f.auto_stop_hours || 4),
                    actionAttr: 'sbx-pick',
                    actionPrefix: 'auto_stop_hours:',
                    options: [['1', '1h'], ['2', '2h'], ['4', '4h'], ['8', '8h']].map(([v, l]) => ({ value: v, label: l })),
                  })}
                </div>
              </div>

              <div class="field-group">
                <label class="field-label">附加 xe-server 启动参数（可选）</label>
                <input class="input-field font-mono" type="text" value="${escapeHtml(f.extra_args)}" placeholder="--num-kv-pages 8192" data-focus-key="sbx:extra_args" data-sp-form="sandboxForm" data-sp-field="extra_args" />
              </div>
            </div>
          </div>
        </div>

        <div class="eng-section" style="margin:0;position:sticky;top:16px;">
          <div class="eng-section-head">
            <strong class="text-xs">三级卡槽锁与沙箱安全校核</strong>
            ${conflictGpus.length ? statusTag('卡槽冲突', 'error', false) : statusTag('可安全拉起', 'success', false)}
          </div>
          <div class="eng-section-body flex-col" style="gap:10px;font-size:12.5px;">
            ${conflictGpus.length ? alertBanner({
              tone: 'error',
              title: `L1 平台事务锁预警：GPU ${conflictGpus.join(',')} 已被活跃沙箱占用`,
              fact: '同算力机活跃受管沙箱卡槽存在交集。',
              actionText: '请改选空闲卡槽，或先停止已有待机受管沙箱后再启动。',
            }) : ''}
            <div class="card-l3 text-xs text-muted">容器仅监听目标机 <code>127.0.0.1:&lt;port&gt;</code>，由控制面经 SSH 隧道代理人工验收试测，绝不裸露公网端口。</div>
            <div class="card-l3 text-xs text-muted">启动前后端实时执行 L2 宿主机显存预检，若目标卡被外部进程占用 <code>&ge; 4096 MiB</code> 将立即拦截返回 <code>HTTP 409</code>。</div>
          </div>
        </div>
      </div>

      ${renderSubpageFooter({
        primaryHtml: `<button type="button" class="btn btn-primary" ${busy ? 'disabled' : ''} data-submit-sandbox="1">${icon('play', 14)} ${busy ? '正在拉起并等待 /ready 就绪…' : '确认拉起受管沙箱'}</button>`,
        cancelAttr: 'task-view',
        cancelVal: 'sandboxes',
      })}
    </div>
  `;
}

// ── Full-Width Subpage: Day-0 / Agent Global Prompt Template Editor (#tasks/day0-prompt) ──
function renderDay0PromptSubpage(ctx) {
  const f = ctx.ui.day0PromptForm || initDay0PromptForm(ctx);
  ctx.ui.day0PromptForm = f;
  const vars = [
    '{{model_name}}', '{{model_path}}', '{{backend}}', '{{model_type}}',
    '{{precision}}', '{{world_size}}', '{{suggested_file_path}}', '{{suggested_class_name}}',
    '{{capabilities_error}}', '{{model_config_json}}', '{{reference_excerpt}}',
    '{{previous_attempt_summary}}', '{{user_feedback}}',
  ];

  return `
    <div class="page-body">
      ${renderSubpageHeader({
        backLabel: '返回',
        backAttr: 'close-day0-prompt',
        title: '编辑全局 Tool-Use Agent / Day-0 提示词模板',
        badgeHtml: neutralTag('支持一键恢复内置默认'),
      })}

      <div style="display:grid;grid-template-columns:minmax(0,1.95fr) minmax(300px,1fr);gap:18px;align-items:start;">
        <div class="eng-section" style="margin:0;">
          <div class="eng-section-body flex-col" style="gap:14px;">
            <div class="field-group">
              <label class="field-label">默认 System Prompt（系统角色、工具边界与门控契约）</label>
              <textarea class="textarea-field font-mono" rows="10" style="font-size:12px;line-height:1.55;" data-focus-key="prompt:system_prompt" data-sp-form="day0PromptForm" data-sp-field="system_prompt">${escapeHtml(f.system_prompt || '')}</textarea>
            </div>
            <div class="field-group">
              <label class="field-label">默认 User Prompt 模板（支持右侧上下文变量）</label>
              <textarea class="textarea-field font-mono" rows="14" style="font-size:12px;line-height:1.55;" data-focus-key="prompt:user_prompt_template" data-sp-form="day0PromptForm" data-sp-field="user_prompt_template">${escapeHtml(f.user_prompt_template || '')}</textarea>
            </div>
          </div>
        </div>

        <div class="eng-section" style="margin:0;position:sticky;top:16px;">
          <div class="eng-section-head"><strong class="text-xs">可用上下文变量与负样本注入说明</strong></div>
          <div class="eng-section-body flex-col" style="gap:10px;font-size:12.5px;">
            <div class="text-xs text-muted">点击任意变量可复制至剪贴板：</div>
            <div class="choice-pills choice-pills-sm" style="gap:5px;">
              ${vars.map((v) => `<button type="button" class="choice-pill font-mono" data-copy="${escapeHtml(v)}">${escapeHtml(v)}</button>`).join('')}
            </div>
            <div class="card-l3 text-xs text-muted">除上述模板外，当任务挂载于优化项目时，运行时还会自动把前序轮次「无效方案与回滚记录」及未解决「问题知识库」条目作为结构化负样本注入上下文。</div>
          </div>
        </div>
      </div>

      ${renderSubpageFooter({
        primaryHtml: `<button type="button" class="btn btn-primary" data-submit-day0-prompt="save">${icon('check', 14)} 保存为全局默认模板</button>`,
        secondaryHtml: `<button type="button" class="btn" data-submit-day0-prompt="reset">${icon('rotateCcw', 14)} 恢复内置默认</button>`,
        cancelAttr: 'close-day0-prompt',
      })}
    </div>
  `;
}

// ── Full-Width Subpage: Trigger / Retry Tool-Use Agent Run (#tasks/agent-launch) ──
function renderDay0RetrySubpage(ctx) {
  const f = ctx.ui.day0RetryForm;
  if (!f) return `<div class="page-body"><button type="button" class="btn btn-sm" data-task-view="tasks">← 返回执行任务</button></div>`;
  const t = (ctx.data.tasks || []).find((x) => x.id === f.taskId);
  const isOptRound = Boolean(t && (t.task_mode === 'iteration_smoke' || t.task_mode === 'candidate_verify'));
  const models = (ctx.data.aiModels || []).filter((m) => m.enabled);
  const roleBinding = (ctx.data.roleBindings || []).find((r) => r.role_key === (isOptRound ? 'evolith_proposer' : 'day0_runner'))
    || (ctx.data.roleBindings || []).find((r) => r.role_key === 'day0_runner');
  const quickChips = isOptRound ? [
    '为 Decode 单步执行路径启用 CUDA Graph 消除 52 层 Python 发射开销',
    '融合 RMSNorm / QKV 投影 / 激活算子减少中间显存读写',
    '优化 KV Cache 分页访存与 FlashInfer 算子调度参数',
    '确保 L2 greedy/logprob 与首轮基线严格一致不退化',
  ] : [
    '补齐 NVFP4 / FP8 量化权重加载与反量化逻辑',
    '修复 py_compile 语法或模块导入错误',
    '确保 capabilities.py 注册项与 model_type 完全匹配',
    '严格对齐 Hugging Face Eager 逐层前向与 RoPE / Norm 语义',
  ];
  const modelOpts = models.map((m) => {
    const isBound = roleBinding && (roleBinding.primary_model_id === m.id || roleBinding.fallback_model_id === m.id);
    return {
      value: m.id,
      label: `${m.display_name || m.model_id}${isBound ? ' · 角色默认' : ''}`,
      sub: m.provider_name || m.model_id,
    };
  });

  return `
    <div class="page-body">
      ${renderSubpageHeader({
        backLabel: '返回任务实时工作台',
        backAttr: 'close-day0-retry',
        title: isOptRound
          ? `启动第 ${f.next_attempt_no || 1} 次 AI 性能优化编码与真机验证`
          : `启动第 ${f.next_attempt_no || 1} 次 Day-0 架构适配重试与真机验证`,
        badgeHtml: t ? neutralTag(t.name) : '',
        rightHtml: `<button type="button" class="btn btn-sm" data-open-day0-prompt="1">编辑全局默认模板</button>`,
      })}

      ${models.length === 0 ? alertBanner({
        tone: 'warning',
        title: '尚未配置已启用的 AI 模型',
        fact: '当前无已启用 AI 模型，启动后 Agent 将无法调用大模型推理。',
        actionHtml: `<button type="button" class="btn btn-sm" data-nav="ai-models">前往 AI 模型配置</button>`,
      }) : ''}

      <div class="eng-section" style="margin:0;">
        <div class="eng-section-body flex-col" style="gap:14px;">
          <div class="field-group">
            <label class="field-label">选用编码大模型（不选则自动沿用角色路由主模型）</label>
            ${renderAdaptivePills({
              pickerId: 'day0-retry-model-picker',
              options: modelOpts,
              value: f.model_pk || '',
              actionAttr: 'pick-day0-model',
              mode: 'inline',
              pickerState: ctx.ui.pickers,
              allOption: { value: '', label: '自动沿用角色路由主模型' },
              placeholder: '检索可用 AI 模型…',
            })}
          </div>

          <div class="form-grid-2">
            <div class="field-group">
              <label class="field-label">执行引擎 (Executor)</label>
              ${renderChoicePills({
                value: f.executor || 'opencode',
                actionAttr: 'pick-day0-cfg',
                actionPrefix: 'executor:',
                options: [
                  { value: 'opencode', label: `OpenCode CLI（推荐${ctx.data.opencodeStatus?.available ? ` · v${ctx.data.opencodeStatus.version}` : ''}）` },
                  { value: 'builtin', label: '内置 Python Runtime（零依赖兜底）' },
                ],
              })}
            </div>
            <div class="field-group">
              <label class="field-label">迭代步数策略（到达阈值安全转暂停）</label>
              ${renderChoicePills({
                value: String(f.max_steps ?? 0),
                actionAttr: 'pick-day0-cfg',
                actionPrefix: 'max_steps:',
                options: [[0, '无限制'], [20, '20 步暂停'], [50, '50 步暂停']].map(([v, l]) => ({ value: String(v), label: l })),
              })}
            </div>
          </div>

          <div class="form-grid-2">
            <div class="field-group">
              <label class="field-label">模型思考强度</label>
              ${renderChoicePills({
                value: f.reasoning_effort || 'medium',
                actionAttr: 'pick-day0-cfg',
                actionPrefix: 'reasoning_effort:',
                options: [['auto', '自动'], ['low', '低'], ['medium', '中'], ['high', '高'], ['max', '最高']].map(([v, l]) => ({ value: v, label: l })),
              })}
            </div>
            <div class="field-group">
              <label class="field-label">最高上下文预算</label>
              ${renderChoicePills({
                value: String(f.max_context_tokens || 200000),
                actionAttr: 'pick-day0-cfg',
                actionPrefix: 'max_context_tokens:',
                options: [[128000, '128K'], [200000, '200K'], [256000, '256K'], [1000000, '1M']].map(([v, l]) => ({ value: String(v), label: l })),
              })}
            </div>
          </div>

          <div class="field-group">
            <div class="flex-between" style="margin-bottom:6px;">
              <label class="field-label" style="margin:0;">本轮改进要求 / 纠偏反馈（可选）</label>
              <button type="button" class="btn btn-sm" data-day0-rerender-prompt="${escapeHtml(f.taskId)}">按反馈重新注入提示词</button>
            </div>
            <div class="choice-pills choice-pills-sm" style="margin-bottom:8px;">
              ${quickChips.map((chip) => `
                <button type="button" class="choice-pill" data-day0-quick-feedback="${escapeHtml(chip)}">+ ${escapeHtml(chip)}</button>
              `).join('')}
            </div>
            <textarea class="textarea-field" rows="3" placeholder="描述上一轮未达标原因或期望参考的实现路径…" data-focus-key="day0retry:user_feedback" data-sp-form="day0RetryForm" data-sp-field="user_feedback">${escapeHtml(f.user_feedback || '')}</textarea>
          </div>

          <div class="field-group">
            <label class="field-label">System Prompt</label>
            <textarea class="textarea-field font-mono" rows="6" style="font-size:12px;line-height:1.55;" data-focus-key="day0retry:system_prompt" data-sp-form="day0RetryForm" data-sp-field="system_prompt">${escapeHtml(f.system_prompt || '')}</textarea>
          </div>

          <div class="field-group">
            <label class="field-label">本次发送 User Prompt</label>
            <textarea class="textarea-field font-mono" rows="11" style="font-size:12px;line-height:1.55;" data-focus-key="day0retry:user_prompt" data-sp-form="day0RetryForm" data-sp-field="user_prompt">${escapeHtml(f.user_prompt || '')}</textarea>
          </div>

          <div class="flex-col" style="gap:8px;">
            <label class="flex-row" style="gap:8px;cursor:pointer;">
              <input type="checkbox" class="checkbox-ctrl" ${f.auto_apply !== false ? 'checked' : ''} data-sp-check="day0RetryForm:auto_apply" />
              <span class="text-sm">写入目标机任务隔离工作区并自动执行 L0–L2 真机门控复检</span>
            </label>
            <label class="flex-row" style="gap:8px;cursor:pointer;">
              <input type="checkbox" class="checkbox-ctrl" ${f.save_as_default_prompt ? 'checked' : ''} data-sp-check="day0RetryForm:save_as_default_prompt" />
              <span class="text-sm">同步将当前 System Prompt 更新为全局默认模板</span>
            </label>
          </div>
        </div>
      </div>

      ${renderSubpageFooter({
        primaryHtml: `<button type="button" class="btn btn-primary" data-submit-day0-retry="${escapeHtml(f.taskId)}">${icon('sparkles', 14)} 立即启动第 ${f.next_attempt_no || 1} 次 Agent 执行</button>`,
        cancelAttr: 'close-day0-retry',
      })}
    </div>
  `;
}

// ── Full-Width Subpage: Create Execution Task (#tasks/new) ──
function renderTaskCreateSubpage(ctx) {
  const allowedMachines = (ctx.data.machines || []).filter((m) => m.auth_status !== 'forbidden');
  const weights = ctx.data.weights || [];
  const images = ctx.data.baseImages || [];
  const cvs = ctx.data.componentVersions || [];
  const suites = ctx.data.evalithSuites || [];
  const receipts = ctx.data.receipts || [];
  const campaigns = ctx.data.campaigns || [];

  if (!ctx.ui.taskForm) {
    ctx.ui.taskForm = initTaskForm(ctx);
  }
  const f = ctx.ui.taskForm;
  const selMachine = allowedMachines.find((m) => m.id === f.machine_id);
  const probedGpus = getMachineProbe(selMachine)?.gpus || [];
  const selectedGpuList = (f.gpu_indices || '').split(',').map((s) => s.trim()).filter(Boolean);
  const machineWeights = weights.filter((w) => w.machine_id === f.machine_id);
  if (machineWeights.length === 0) {
    f.weight_id = '';
  } else if (!machineWeights.some((w) => w.id === f.weight_id)) {
    f.weight_id = machineWeights[0].id;
  }
  const weightOpts = machineWeights.map((w) => ({ value: w.id, label: w.name, sub: w.path }));
  const selWeight = machineWeights.find((w) => w.id === f.weight_id) || null;
  const selCamp = campaigns.find((c) => c.id === f.campaign_id);
  const campRounds = selCamp?.rounds || [];
  const selRoundObj = campRounds.find((r) => r.id === f.round_id) || null;
  const emptyPlannedRound = campRounds.find((r) => r.decision === 'planned' && !r.task_id && !r.receipt_id && !(r.tasks && r.tasks.length)) || null;
  const nextAutoRoundNo = emptyPlannedRound
    ? emptyPlannedRound.round_no
    : (campRounds.reduce((mx, r) => Math.max(mx, Number(r.round_no || 0)), 0) + 1);
  const willAutoSplitRound = Boolean(
    selRoundObj
    && selRoundObj.receipt_id
    && f.enable_coding_agent
    && f.task_mode !== 'onboarding_baseline',
  );
  const effectiveRoundSummary = !selCamp
    ? '独立任务（不挂轮次）'
    : (!selRoundObj || willAutoSplitRound)
      ? (emptyPlannedRound ? `复用第 ${emptyPlannedRound.round_no} 轮（待执行）` : `自动新建第 ${nextAutoRoundNo} 轮`)
      : `第 ${selRoundObj.round_no} 轮 · ${selRoundObj.title}`;
  const activeSandboxes = (ctx.data.sandboxes || []).filter(
    (s) => s.status === 'running' && s.machine_id === f.machine_id && (!f.weight_id || s.weight_id === f.weight_id),
  );
  if (f.sandbox_id && !activeSandboxes.some((s) => s.id === f.sandbox_id)) {
    f.sandbox_id = '';
  }
  const compatibleReceipts = receipts.filter(
    (r) => (f.campaign_id && r.campaignId === f.campaign_id)
      || (selCamp?.baseline_receipt_id && r.id === selCamp.baseline_receipt_id)
      || (selWeight?.name && r.model === selWeight.name)
      || (f.baseline_receipt_id && r.id === f.baseline_receipt_id),
  );
  const isOnlyPreflight = Boolean(f.only_preflight) || f.task_mode === 'deploy_preflight';
  const showEval = !isOnlyPreflight;

  const xengineVerObjs = cvs.filter((c) => c.component === 'xengine');
  const selXengineVer = xengineVerObjs.find((v) => v.id === f.xengine_version_id) || null;
  const selXengineInfo = describeXengineVersion(selXengineVer, ctx);
  const safeCampXengineVerId = selCamp ? resolveSafeCampaignXengineVersionId(selCamp, ctx) : '';
  const safeCampXengineVer = safeCampXengineVerId ? xengineVerObjs.find((v) => v.id === safeCampXengineVerId) : null;
  const negRefIds = Array.isArray(f.negative_reference_round_ids)
    ? f.negative_reference_round_ids
    : getDefaultNegativeRefRoundIds(selCamp);
  const negEligibleRounds = selCamp
    ? campRounds.filter((rd) => isSubstantiveNegativeRound(rd) || Boolean(rd.receipt_id))
    : [];
  const defaultDeadEndRounds = selCamp
    ? campRounds.filter((rd) => isSubstantiveNegativeRound(rd))
    : [];
  const selectedNegRounds = negEligibleRounds.filter((rd) => negRefIds.includes(rd.id));
  const evalithVers = cvs.filter((c) => c.component === 'evalith').map((v) => ({ value: v.id, label: v.name }));
  const evolithVers = cvs.filter((c) => c.component === 'evolith').map((v) => ({ value: v.id, label: v.name }));

  const busySelectedGpus = probedGpus.filter((g) => selectedGpuList.includes(String(g.index)) && (g.memUsedMiB || 0) >= 4096);
  const selSuiteObj = suites.find((s) => s.id === f.suite_id) || null;
  const selBaselineRcp = f.baseline_receipt_id ? receipts.find((r) => r.id === f.baseline_receipt_id) : null;
  const suiteCompat = showEval
    ? analyzeSuiteCompatibility(
      selSuiteObj,
      Math.max(1, selectedGpuList.length),
      Number(f.max_model_len || 32768),
      Number(f.max_seqs || 16),
      selBaselineRcp,
    )
    : { isBlocked: false, blockers: [], warnings: [], baselineMismatch: false, recommendedSuite: 'quick_smoke' };

  return `
    <div class="page-body">
      ${renderSubpageHeader({
        backLabel: '返回优化项目',
        backAttr: 'close-task-create',
        title: '新建并启动执行任务',
        badgeHtml: selCamp ? statusTag(`项目：${selCamp.name}`, 'info', false) : neutralTag('独立执行任务'),
      })}

      <div style="display:grid;grid-template-columns:minmax(0,1.95fr) minmax(310px,1.05fr);gap:18px;align-items:start;">
        <div class="flex-col" style="gap:16px;">
          <div class="eng-section" style="margin:0;">
            <div class="eng-section-head">
              <div class="form-section-title"><span class="form-section-num">1</span> 执行阶段与关联优化项目</div>
            </div>
            <div class="eng-section-body flex-col" style="gap:14px;">
              ${campaigns.length ? `
                <div class="field-group">
                  <label class="field-label"><span>关联优化项目</span><span class="text-xs text-subtle">${f.campaign_id ? '已关联项目约束' : '独立诊断任务'}</span></label>
                  ${renderAdaptivePills({
                    pickerId: 'task-create-campaign',
                    options: campaigns.map((c) => ({ value: c.id, label: `${c.name} (${c.machine_name || ''})` })),
                    value: f.campaign_id || '',
                    actionAttr: 'pick-task',
                    actionPrefix: 'campaign_id:',
                    mode: 'inline',
                    pickerState: ctx.ui.pickers,
                    allOption: { value: '', label: '不关联（独立任务）' },
                  })}
                </div>
                ${selCamp ? `
                  <div class="field-group">
                    <label class="field-label">
                      <span>所属迭代轮次</span>
                      <span class="text-xs" style="color:${willAutoSplitRound ? 'var(--c-warning-ink)' : 'var(--c-ink-3)'};">
                        ${willAutoSplitRound
                          ? `第 ${selRoundObj.round_no} 轮已有成果，开启 AI 编码将自动归入第 ${nextAutoRoundNo} 轮（避免两代重叠）`
                          : effectiveRoundSummary}
                      </span>
                    </label>
                    ${renderAdaptivePills({
                      pickerId: 'task-create-round',
                      options: campRounds.map((rd) => ({
                        value: rd.id,
                        label: `第 ${rd.round_no} 轮${rd.receipt_id ? ' · 已有成果' : (rd.decision === 'planned' ? ' · 待执行' : '')}`,
                        sub: rd.title,
                      })),
                      value: f.round_id || '',
                      actionAttr: 'pick-task',
                      actionPrefix: 'round_id:',
                      mode: 'inline',
                      pickerState: ctx.ui.pickers,
                      allOption: {
                        value: '',
                        label: emptyPlannedRound
                          ? `自动复用第 ${emptyPlannedRound.round_no} 轮（空计划轮）`
                          : `自动开启第 ${nextAutoRoundNo} 轮（推荐）`,
                      },
                    })}
                  </div>
                ` : ''}
              ` : ''}

              ${renderChoiceCards({
                cols: 3,
                value: f.task_mode,
                actionAttr: 'select-task-mode',
                options: MODE_CARDS.map((mc) => ({
                  value: mc.id,
                  badge: mc.badge,
                  title: mc.title,
                  desc: mc.desc,
                })),
              })}

              ${f.task_mode === 'onboarding_baseline' ? `
                <label class="flex-row" style="gap:8px;font-size:12.5px;color:var(--c-ink-2);cursor:pointer;">
                  <input type="checkbox" class="checkbox-ctrl" data-task-field="only_preflight" ${f.only_preflight ? 'checked' : ''} />
                  <span>仅执行离线能力预检（不拉起容器、不占 GPU，快速验证 Day-0 支持情况）</span>
                </label>
              ` : `
                <div class="field-group">
                  <label class="field-label"><span>本轮代码执行方式</span><span class="text-xs text-subtle">${f.enable_coding_agent ? '先由 OpenCode Agent 改码过 L0–L2 门控，再自动固化新版本跑 Evalith 对比基线' : '不改源码，直接评测下方选定的 XEngine 版本与运行参数'}</span></label>
                  ${renderChoiceCards({
                    cols: 2,
                    value: f.enable_coding_agent ? 'true' : 'false',
                    actionAttr: 'pick-task',
                    actionPrefix: 'enable_coding_agent:',
                    options: [
                      {
                        value: 'true',
                        badge: 'OpenCode Tool-Use',
                        title: 'AI 自动编码调优 + 真机评测',
                        desc: '按本轮工程主题、首轮基线瓶颈与回滚负样本自动优化源码，通过门控后自动接续 Evalith 评测',
                      },
                      {
                        value: 'false',
                        badge: '仅评测验证',
                        title: '直接评测锁定代码版本',
                        desc: '已有改好的本地分支/组件版本或仅调整启动参数，直接拉起沙箱执行 Evalith 对比评测',
                      },
                    ],
                  })}
                </div>
                ${f.enable_coding_agent ? `
                  ${selCamp && negEligibleRounds.length ? `
                    <div class="field-group">
                      <div class="flex-between flex-wrap" style="gap:8px;margin-bottom:4px;">
                        <label class="field-label" style="margin:0;">
                          <span>历史退化与负样本参考（自动注入 AI 硬约束，防退化再现）</span>
                        </label>
                        ${defaultDeadEndRounds.length && !defaultDeadEndRounds.every((rd) => negRefIds.includes(rd.id))
                          ? `<button type="button" class="cell-primary-link text-xs" data-reset-neg-refs="1">一键恢复全选所有退化轮次 (${defaultDeadEndRounds.length})</button>`
                          : `<span class="text-xs" style="color:${selectedNegRounds.length ? 'var(--c-error-ink)' : 'var(--c-ink-3)'};">${selectedNegRounds.length ? `已自动锁定 ${selectedNegRounds.length} 条负样本（含实测退化对比 + Git Diff 摘要）` : '当前未勾选负样本参考'}</span>`}
                      </div>
                      <div class="choice-pills" style="gap:8px;">
                        ${negEligibleRounds.map((rd) => {
                          const picked = negRefIds.includes(rd.id);
                          const isReg = ['reverted_dead_end', 'rejected'].includes(rd.decision);
                          const dm = rd.metrics_snapshot || {};
                          const mBit = [
                            dm.ttftMs != null ? `TTFT ${Number(dm.ttftMs).toFixed(0)}ms` : '',
                            dm.tpotMs != null ? `TPOT ${Number(dm.tpotMs).toFixed(2)}ms` : '',
                            dm.throughputTps != null ? `${Number(dm.throughputTps).toFixed(1)} tok/s` : '',
                          ].filter(Boolean).join(' / ');
                          const rcpObj = rd.receipt_id ? receipts.find((x) => x.id === rd.receipt_id) : null;
                          const gBit = rcpObj?.weightedTpsGainPct != null
                            ? `${rcpObj.weightedTpsGainPct >= 0 ? '+' : ''}${Number(rcpObj.weightedTpsGainPct).toFixed(1)}%`
                            : '';
                          const reasonBit = rd.dead_end_reason ? ` · 原因：${rd.dead_end_reason}` : '';
                          const styleAttr = picked && isReg
                            ? 'border-color:var(--c-error-border);background:var(--c-error-bg);color:var(--c-error-ink);'
                            : (isReg ? 'border-color:var(--c-error-border);color:var(--c-error-ink);' : '');
                          return `
                            <button type="button" class="choice-pill ${picked ? 'is-selected' : ''}" data-toggle-neg-ref="${escapeHtml(rd.id)}" style="${styleAttr}">
                              <span>${picked ? '✓ ' : ''}第 ${rd.round_no} 轮${isReg ? ' [退化·已退回]' : ' [历史参考]'}${reasonBit}${mBit ? ` · ${mBit}` : ''}${gBit ? ` (${gBit})` : ''}</span>
                            </button>
                          `;
                        }).join('')}
                      </div>
                      <div class="text-xs text-subtle" style="margin-top:4px;">默认自动勾选所有已退回/回滚轮次；启动 AI 编码时将自动注入退化指标对比（TTFT/TPOT/吞吐）与对应退化代码版本的改动文件及 Git Diff 摘要，防止重复踩坑。</div>
                    </div>
                  ` : ''}
                  <div class="field-group">
                    <label class="field-label">补充给 Coding Agent 的具体调优要求（可选 · 留空自动采用本轮工程主题与假设）</label>
                    <textarea class="textarea-field" rows="2" placeholder="例如：优先为 Decode 单步启用 CUDA Graph 捕获，保留 Eager fallback，目标将 TPOT 从 98ms 压降…" data-focus-key="task:agent_instruction" data-task-field="agent_instruction">${escapeHtml(f.agent_instruction || '')}</textarea>
                  </div>
                ` : ''}
              `}

              <div class="field-group">
                <label class="field-label">任务名称 *</label>
                <input class="input-field" type="text" value="${escapeHtml(f.name || '')}" data-focus-key="task:name" data-task-field="name" />
              </div>
            </div>
          </div>

          <div class="eng-section" style="margin:0;">
            <div class="eng-section-head">
              <div class="form-section-title"><span class="form-section-num">2</span> 目标算力机、空闲卡槽与本地权重</div>
            </div>
            <div class="eng-section-body flex-col" style="gap:14px;">
              <div class="field-group">
                <label class="field-label">目标算力机器 *</label>
                ${allowedMachines.length <= 6 ? renderChoiceCards({
                  cols: 3,
                  value: f.machine_id,
                  actionAttr: 'pick-task',
                  actionPrefix: 'machine_id:',
                  options: allowedMachines.map((m) => {
                    const gpus = getMachineProbe(m)?.gpus || [];
                    const freeCnt = gpus.filter((g) => (g.memUsedMiB || 0) < 4096).length;
                    return {
                      value: m.id,
                      title: m.name,
                      meta: m.backend,
                      desc: gpus.length ? `共 ${gpus.length} 卡 · ${freeCnt} 卡空闲` : (m.hardware_summary || '算力节点'),
                    };
                  }),
                }) : renderAdaptivePills({
                  pickerId: 'task-create-machine',
                  options: allowedMachines.map((m) => ({ value: m.id, label: `${m.name} (${m.backend})` })),
                  value: f.machine_id,
                  actionAttr: 'pick-task',
                  actionPrefix: 'machine_id:',
                  mode: 'inline',
                  pickerState: ctx.ui.pickers,
                })}
              </div>

              ${renderMachineHardwarePanel(ctx, selMachine, selectedGpuList.length)}

              ${probedGpus.length ? `
                <div class="field-group">
                  <label class="field-label"><span>点选执行 GPU 卡槽（自动推导 TP=${Math.max(1, selectedGpuList.length)}）</span><span class="font-mono text-xs text-subtle">当前：GPU ${escapeHtml(f.gpu_indices || '0')}</span></label>
                  <div class="choice-pills">
                    ${probedGpus.map((g) => {
                      const idxStr = String(g.index);
                      const picked = selectedGpuList.includes(idxStr);
                      const isFree = (g.memUsedMiB || 0) < 4096;
                      return `
                        <button type="button" class="choice-pill font-mono ${picked ? 'is-selected' : ''}" data-toggle-task-gpu="${idxStr}" style="${!picked && !isFree ? 'border-color:var(--c-warning-border);color:var(--c-warning-ink);' : ''}">
                          GPU ${idxStr} · ${isFree ? '空闲' : `${Math.round((g.memUsedMiB || 0) / 1024)}G已占`}
                        </button>
                      `;
                    }).join('')}
                  </div>
                </div>
              ` : `
                <div class="field-group">
                  <label class="field-label">GPU 卡号（逗号分隔）</label>
                  <input class="input-field font-mono" type="text" value="${escapeHtml(f.gpu_indices || '0')}" data-focus-key="task:gpu_indices" data-task-field="gpu_indices" />
                </div>
              `}

              <div class="field-group">
                <label class="field-label">本地模型权重 *</label>
                ${machineWeights.length ? renderAdaptivePills({
                  pickerId: 'task-create-weight',
                  options: weightOpts,
                  value: f.weight_id,
                  actionAttr: 'pick-task',
                  actionPrefix: 'weight_id:',
                  mode: 'inline',
                  pickerState: ctx.ui.pickers,
                }) : alertBanner({
                  tone: 'warning',
                  title: '所选算力机器尚无已登记的模型权重',
                  fact: `机器「${selMachine?.name || f.machine_id || '未选择'}」名下暂无登记权重，请先登记本地权重后再启动任务。`,
                  actionHtml: `<button type="button" class="btn btn-sm" data-nav="weights">${icon('plus', 13)} 前往模型权重登记</button>`,
                })}
              </div>

              <div class="field-group">
                <label class="field-label">基础运行镜像 *</label>
                ${renderAdaptivePills({
                  pickerId: 'task-create-image',
                  options: images.map((i) => ({ value: i.id, label: i.name, sub: i.image_uri })),
                  value: f.base_image_id,
                  actionAttr: 'pick-task',
                  actionPrefix: 'base_image_id:',
                  mode: 'inline',
                  pickerState: ctx.ui.pickers,
                })}
              </div>
            </div>
          </div>

          ${showEval ? `
            <div class="eng-section" style="margin:0;">
              <div class="eng-section-head">
                <div class="form-section-title"><span class="form-section-num">3</span> Evalith 评测套件、对比基线与运行参数</div>
              </div>
              <div class="eng-section-body flex-col" style="gap:14px;">
                <div class="field-group">
                  <div class="flex-between" style="margin-bottom:6px;">
                    <label class="field-label" style="margin:0;">Evalith 评测套件（内置只读 + 自定义派生）</label>
                    <button type="button" class="btn btn-sm" data-open-suite-form="new" data-suite-return-task="1">${icon('plus', 12)} 新建评测套件</button>
                  </div>
                  ${suites.length <= 6 ? renderChoiceCards({
                    cols: 3,
                    value: f.suite_id,
                    actionAttr: 'pick-task',
                    actionPrefix: 'suite_id:',
                    options: suites.map((s) => {
                      const sc = analyzeSuiteCompatibility(
                        s,
                        Math.max(1, selectedGpuList.length),
                        Number(f.max_model_len || 32768),
                        Number(f.max_seqs || 16),
                        selBaselineRcp,
                      );
                      return {
                        value: s.id,
                        title: s.id,
                        meta: sc.metaHint || (s.isCustom ? '自定义' : '内置'),
                        desc: `${s.gates || 0} 门控 · ${s.scenarios || 0} 场景${sc.isBlocked ? ' · ⚠ 超出当前卡数/上下文' : (s.agentTrace ? ' · Agent轨迹' : '')}`,
                      };
                    }),
                  }) : renderAdaptivePills({
                    pickerId: 'task-create-suite',
                    options: suites.map((s) => ({ value: s.id, label: `${s.id} (${s.gates || 0}门控/${s.scenarios || 0}场景)`, sub: s.name })),
                    value: f.suite_id,
                    actionAttr: 'pick-task',
                    actionPrefix: 'suite_id:',
                    mode: 'inline',
                    pickerState: ctx.ui.pickers,
                  })}
                  ${suiteCompat.isBlocked ? `
                    <div style="margin-top:8px;">
                      ${alertBanner({
                        tone: 'error',
                        title: `评测套件「${f.suite_id}」与当前硬件/上下文不匹配（启动将被拦截）`,
                        fact: suiteCompat.blockers.join('；'),
                        actionText: `建议立即切换为与当前卡数及基线匹配的「${suiteCompat.recommendedSuite}」套件，避免 30 分钟超时失败。`,
                        actionHtml: suites.some((s) => s.id === suiteCompat.recommendedSuite)
                          ? `<button type="button" class="btn btn-sm" data-pick-task="suite_id:${escapeHtml(suiteCompat.recommendedSuite)}">一键切换为 ${escapeHtml(suiteCompat.recommendedSuite)}</button>`
                          : '',
                      })}
                    </div>
                  ` : suiteCompat.warnings.length ? `
                    <div style="margin-top:8px;">
                      ${alertBanner({
                        tone: 'warning',
                        title: '评测口径与运行约束提醒',
                        fact: suiteCompat.warnings.join('；'),
                        actionHtml: suiteCompat.baselineMismatch && suites.some((s) => s.id === suiteCompat.recommendedSuite)
                          ? `<button type="button" class="btn btn-sm" data-pick-task="suite_id:${escapeHtml(suiteCompat.recommendedSuite)}">对齐基线同口径套件 (${escapeHtml(suiteCompat.recommendedSuite)})</button>`
                          : '',
                      })}
                    </div>
                  ` : ''}
                </div>

                <div class="field-group">
                  <label class="field-label"><span>对比基线报告 (--incumbent)</span><span class="text-xs text-subtle">优化完成后将自动与所选基线生成性能对比表</span></label>
                  ${renderAdaptivePills({
                    pickerId: 'task-create-incumbent',
                    options: compatibleReceipts.map((r) => {
                      const ro = describeReceiptOrigin(r, ctx);
                      return {
                        value: r.id,
                        label: `${r.isAgentBaseline ? '★ ' : ''}${ro.shortTag ? `[${ro.shortTag}] ` : ''}${r.id}${ro.metricText ? ` · ${ro.metricText}` : ` · ${r.model}`}`,
                        sub: `${r.version || r.engine || ''} · ${r.suiteId || ''}`,
                      };
                    }),
                    value: f.baseline_receipt_id || '',
                    actionAttr: 'pick-task',
                    actionPrefix: 'baseline_receipt_id:',
                    mode: 'inline',
                    pickerState: ctx.ui.pickers,
                    allOption: { value: '', label: '无基线（首次实测）' },
                  })}
                </div>

                <div class="form-grid-2">
                  <div class="field-group">
                    <label class="field-label">最大上下文长度</label>
                    ${renderChoicePills({
                      value: String(f.max_model_len || ''),
                      actionAttr: 'pick-task',
                      actionPrefix: 'max_model_len:',
                      options: [[8192, '8K'], [32768, '32K'], [65536, '64K'], [131072, '128K']].map(([v, l]) => ({ value: String(v), label: l })),
                    })}
                  </div>
                  <div class="field-group">
                    <label class="field-label">并发上限 (max_seqs)</label>
                    ${renderChoicePills({
                      value: String(f.max_seqs || ''),
                      actionAttr: 'pick-task',
                      actionPrefix: 'max_seqs:',
                      options: [1, 8, 16, 32, 64].map((c) => ({ value: String(c), label: `C=${c}` })),
                    })}
                  </div>
                </div>

                <div class="flex-row" style="gap:16px;flex-wrap:wrap;">
                  <label class="flex-row" style="gap:6px;font-size:12.5px;cursor:pointer;">
                    <input type="checkbox" class="checkbox-ctrl" data-task-field="keep_sandbox_for_review" ${f.keep_sandbox_for_review ? 'checked' : ''} />
                    <span>完成后保留受管沙箱推送至「人工验收台」真机试测</span>
                  </label>
                  <label class="flex-row" style="gap:6px;font-size:12.5px;cursor:pointer;">
                    <input type="checkbox" class="checkbox-ctrl" data-task-field="enable_logprob_probe" ${f.enable_logprob_probe ? 'checked' : ''} />
                    <span>启用 logprob 概率指纹探针</span>
                  </label>
                  <label class="flex-row" style="gap:6px;font-size:12.5px;cursor:pointer;">
                    <input type="checkbox" class="checkbox-ctrl" data-task-field="enable_greedy_probe" ${f.enable_greedy_probe ? 'checked' : ''} />
                    <span>启用 greedy 位一致性探针</span>
                  </label>
                </div>

                ${activeSandboxes.length ? `
                  <div class="field-group">
                    <label class="field-label">同源复用已有运行中受管沙箱（显式复用豁免 L1 卡槽锁）</label>
                    ${renderAdaptivePills({
                      pickerId: 'task-create-reuse-sbx',
                      options: activeSandboxes.map((s) => ({ value: s.id, label: `${s.name} (GPU ${s.gpu_indices})` })),
                      value: f.sandbox_id || '',
                      actionAttr: 'pick-task',
                      actionPrefix: 'sandbox_id:',
                      mode: 'inline',
                      pickerState: ctx.ui.pickers,
                      allOption: { value: '', label: '自动拉起全新隔离容器（推荐）' },
                    })}
                  </div>
                ` : ''}
              </div>
            </div>
          ` : ''}

          <div class="eng-section" style="margin:0;">
            <div class="eng-section-head">
              <div class="form-section-title"><span class="form-section-num">${showEval ? '4' : '3'}</span> 组件版本锁定（离线制品优先）</div>
            </div>
            <div class="eng-section-body flex-col" style="gap:12px;">
              <div class="field-group">
                <label class="field-label"><span>XEngine 版本（按轮次成果与谱系清晰区分）</span><span class="text-xs text-subtle">${selXengineVer ? `已选：${selXengineInfo.badge}` : '请选择版本'}</span></label>
                ${renderXengineVersionPicker({
                  pickerId: 'task-create-xe',
                  versions: xengineVerObjs,
                  value: f.xengine_version_id,
                  actionAttr: 'pick-task',
                  actionPrefix: 'xengine_version_id:',
                  ctx,
                  campaignId: f.campaign_id,
                })}
                ${selXengineInfo.isReverted && f.enable_coding_agent ? `
                  <div style="margin-top:8px;">
                    ${alertBanner({
                      tone: 'error',
                      title: `当前代码起点「${selXengineVer?.name || f.xengine_version_id}」为已退回的性能退化版本`,
                      fact: `直接基于退化代码继续调优容易继承导致性能倒退的改动${selXengineInfo.deadEndReason ? `（退回原因：${selXengineInfo.deadEndReason}）` : ''}。`,
                      actionText: '建议改用当前已晋级的最佳安全版本作为代码起点，并将该退化轮次保留在上方「负样本参考」中作为反面约束注入 AI。',
                      actionHtml: safeCampXengineVer && safeCampXengineVer.id !== f.xengine_version_id
                        ? `<button type="button" class="btn btn-sm" data-pick-task="xengine_version_id:${escapeHtml(safeCampXengineVer.id)}">一键切换回安全最佳版本（${escapeHtml(describeXengineVersion(safeCampXengineVer, ctx).badge)}）</button>`
                        : '',
                    })}
                  </div>
                ` : ''}
              </div>
              <div class="form-grid-2">
                <div class="field-group">
                  <label class="field-label">Evalith 裁判版本</label>
                  ${renderAdaptivePills({
                    pickerId: 'task-create-evalith',
                    options: evalithVers,
                    value: f.evalith_version_id,
                    actionAttr: 'pick-task',
                    actionPrefix: 'evalith_version_id:',
                    mode: 'inline',
                    pickerState: ctx.ui.pickers,
                  })}
                </div>
                <div class="field-group">
                  <label class="field-label">Evolith 演化器版本</label>
                  ${renderAdaptivePills({
                    pickerId: 'task-create-evolith',
                    options: evolithVers,
                    value: f.evolith_version_id,
                    actionAttr: 'pick-task',
                    actionPrefix: 'evolith_version_id:',
                    mode: 'inline',
                    pickerState: ctx.ui.pickers,
                  })}
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- Right Sticky Execution Checklist -->
        <div class="eng-section" style="margin:0;position:sticky;top:16px;">
          <div class="eng-section-head">
            <strong class="text-xs">执行清单与卡槽风险核对</strong>
            ${suiteCompat.isBlocked
              ? statusTag('套件与硬件不匹配', 'error', false)
              : (busySelectedGpus.length && !f.sandbox_id ? statusTag('卡槽显存已占', 'warning', false) : statusTag('就绪可执行', 'success', false))}
          </div>
          <div class="eng-section-body flex-col" style="gap:12px;font-size:12.5px;">
            ${kvGrid([
              { key: '算力机', val: selMachine?.name || '未选', mono: true },
              { key: '模型权重', val: selWeight?.name || '未选' },
              { key: 'GPU / TP', val: `GPU ${f.gpu_indices || '0'} (TP=${Math.max(1, selectedGpuList.length)})`, mono: true },
              { key: '所属轮次', val: effectiveRoundSummary },
              { key: '评测套件', val: showEval ? (f.suite_id || 'quick_smoke') : '仅能力预检', mono: true },
              { key: 'XEngine 版本', val: selXengineVer ? `${selXengineInfo.badge}${selXengineInfo.isReverted ? ' [已退回]' : ''} · ${selXengineVer.name}` : '默认版本' },
              { key: '对比基线', val: f.baseline_receipt_id ? describeReceiptOrigin(receipts.find((r) => r.id === f.baseline_receipt_id), ctx).label : '首次实测（无基线）' },
              ...(f.enable_coding_agent ? [{
                key: '负样本防退化',
                val: selectedNegRounds.length
                  ? `自动注入第 ${selectedNegRounds.map((r) => r.round_no).join('、')} 轮（含指标对比与 Diff）`
                  : '无历史退化约束',
              }] : []),
            ], 2)}

            ${busySelectedGpus.length && !f.sandbox_id ? `
              <div style="padding:8px 10px;border-radius:var(--r-md);background:var(--c-warning-bg);border:1px solid var(--c-warning-border);color:var(--c-warning-ink);font-size:12px;">
                GPU ${busySelectedGpus.map((g) => g.index).join(',')} 当前显存占用 &ge; 4096 MiB，若非显式复用已有沙箱将被 L2 预检锁拦截，请优先改选空闲卡槽。
              </div>
            ` : ''}

            <ol style="margin:0;padding-left:18px;font-size:12px;line-height:1.7;color:var(--c-ink-2);">
              <li>锁定离线制品 SHA-256 / Git SHA 并零外网下发</li>
              <li>执行 <code>capabilities --json</code> 架构预检</li>
              ${!isOnlyPreflight ? `
                <li>在 GPU ${escapeHtml(f.gpu_indices || '0')} 拉起/复用回环受管沙箱</li>
                <li>执行 <code>evalith run --suite ${escapeHtml(f.suite_id)}</code></li>
                <li>不可变 ReceiptV1 入库${f.keep_sandbox_for_review ? '并推送至人工验收台' : '并自动释卡'}</li>
              ` : '<li>输出能力预检与 Day-0 判定，不占加速卡</li>'}
            </ol>
          </div>
        </div>
      </div>

      ${renderSubpageFooter({
        primaryHtml: `<button type="button" class="btn btn-primary" ${!machineWeights.length || !f.weight_id || suiteCompat.isBlocked ? 'disabled' : ''} data-submit-task="1">${icon('play', 14)} 立即启动真实执行</button>`,
        cancelAttr: 'close-task-create',
      })}
    </div>
  `;
}

// ── Campaign Form, Competitor Form, Round Form & Suite Form Subpages ──

export function initCampaignForm(ctx, id = 'new', trigger = 'initial_onboarding') {
  const existing = id && id !== 'new' ? (ctx.data.campaigns || []).find((c) => c.id === id) : null;
  const machines = (ctx.data.machines || []).filter((m) => m.auth_status !== 'forbidden');
  const weights = ctx.data.weights || [];
  const images = ctx.data.baseImages || [];
  const cvs = ctx.data.componentVersions || [];
  if (existing) {
    return {
      editId: existing.id,
      name: existing.name,
      trigger_source: existing.trigger_source || 'initial_onboarding',
      machine_id: existing.machine_id,
      weight_id: existing.weight_id,
      base_image_id: existing.base_image_id || '',
      xengine_version_id: existing.xengine_version_id || '',
      evalith_version_id: existing.evalith_version_id || '',
      evolith_version_id: existing.evolith_version_id || '',
      default_suite_id: existing.default_suite_id || '',
      target_gpu_count: existing.target_gpu_count || 1,
      gpu_indices: existing.gpu_indices || '0',
      parallel_strategy: existing.parallel_strategy || 'TP',
      target_context_len: existing.target_context_len || 32768,
      kv_pool_gb: existing.kv_pool_gb ?? '',
      kv_cache_dtype: (!existing.kv_cache_dtype || existing.kv_cache_dtype === 'auto') ? null : existing.kv_cache_dtype,
      external_cache_type: existing.external_cache_type || 'none',
      external_cache_path: existing.external_cache_path || '',
      external_cache_gb: existing.external_cache_gb ?? '',
      external_cache_bw_gbps: existing.external_cache_bw_gbps ?? 25,
      offload_config: defaultOffloadConfig(existing),
      sizing_config: defaultSizingConfig(existing),
      sizingTier: 'basic',
      target_concurrency: existing.target_concurrency || 16,
      slo_ttft_ms: existing.slo_ttft_ms ?? '',
      slo_tpot_ms: existing.slo_tpot_ms ?? '',
      slo_throughput_tps: existing.slo_throughput_tps ?? '',
      charter_notes: existing.charter_notes || '',
      evo_repo_path: existing.evo_repo_path || '',
      evo_branch: existing.evo_branch || '',
    };
  }
  const defM = machines[0];
  const machineWeights = weights.filter((w) => w.machine_id === (defM?.id || ''));
  const defW = machineWeights[0] || null;
  return {
    editId: 'new',
    name: defW ? `${defW.name} 性能优化` : '新推理引擎优化项目',
    trigger_source: trigger || 'initial_onboarding',
    machine_id: defM?.id || '',
    weight_id: defW?.id || '',
    base_image_id: images.find((i) => i.is_default)?.id || images[0]?.id || '',
    xengine_version_id: cvs.find((c) => c.component === 'xengine' && c.is_default)?.id || cvs.find((c) => c.component === 'xengine')?.id || '',
    evalith_version_id: cvs.find((c) => c.component === 'evalith' && c.is_default)?.id || cvs.find((c) => c.component === 'evalith')?.id || '',
    evolith_version_id: cvs.find((c) => c.component === 'evolith' && c.is_default)?.id || cvs.find((c) => c.component === 'evolith')?.id || '',
    default_suite_id: '',
    target_gpu_count: null,
    parallel_strategy: null,
    target_context_len: null,
    kv_cache_dtype: null,
    external_cache_type: 'none',
    external_cache_path: '',
    external_cache_gb: '',
    external_cache_bw_gbps: 25,
    offload_config: defaultOffloadConfig(null),
    sizing_config: defaultSizingConfig(null),
    sizingTier: 'basic',
    target_concurrency: null,
    slo_ttft_ms: '',
    slo_tpot_ms: '',
    slo_throughput_tps: '',
    charter_notes: '',
    evo_repo_path: '',
    evo_branch: '',
    initial_report_title: trigger === 'tester_report' ? '测试人员提交性能报告' : '',
    initial_report_engine: 'vLLM',
    initial_report_raw_text: '',
  };
}

export function initCompetitorForm(campaignId) {
  return {
    campaignId,
    source_type: 'tester_report',
    title: '测试人员提交性能报告',
    engine: 'vLLM',
    ttft_ms: '',
    tpot_ms: '',
    throughput_tps: '',
    context_len: 32768,
    concurrency: 16,
    notes: '',
    raw_text: '',
  };
}

export function initRoundForm(ctx, campaignId, preset = null) {
  const camp = (ctx.data.campaigns || []).find((c) => c.id === campaignId);
  const nextNo = (camp?.rounds || []).length + 1;
  return {
    campaignId,
    nextNo,
    ladder_level: preset?.ladder_level ?? '',
    title: preset?.title || `第 ${nextNo} 轮优化`,
    hypothesis: preset?.hypothesis || '',
    git_branch: preset?.git_branch || camp?.evo_branch || '',
    git_commit: preset?.git_commit || '',
  };
}

function renderCampaignFormSubpage(ctx) {
  const f = ctx.ui.campaignForm || initCampaignForm(ctx);
  ctx.ui.campaignForm = f;
  if (!f.offload_config) f.offload_config = defaultOffloadConfig(null);
  if (!f.sizing_config) f.sizing_config = defaultSizingConfig(null);
  const tier = f.sizingTier || 'basic';
  const s = f.sizing_config;
  const isEdit = f.editId && f.editId !== 'new';
  const machines = (ctx.data.machines || []).filter((m) => m.auth_status !== 'forbidden');
  const weights = ctx.data.weights || [];
  const images = ctx.data.baseImages || [];
  const cvs = ctx.data.componentVersions || [];
  const suites = ctx.data.evalithSuites || [];
  const selMachine = machines.find((m) => m.id === f.machine_id);
  const machineWeights = weights.filter((w) => w.machine_id === f.machine_id);
  if (machineWeights.length === 0) {
    f.weight_id = '';
  } else if (!isEdit && !machineWeights.some((w) => w.id === f.weight_id)) {
    f.weight_id = machineWeights[0].id;
  }
  const weightOpts = machineWeights.map((w) => ({ value: w.id, label: w.name, sub: w.path }));
  const selWeight = machineWeights.find((w) => w.id === f.weight_id) || null;
  const storageProbe = selMachine ? (ctx.ui.storageProbes || {})[selMachine.id] : null;
  const isLineageForkVer = (v) => Boolean(v.parent_version_id || /^(ver-day0-|ver-opt-|ver-fork-)/.test(v.id || ''));
  const xeVerOpts = cvs
    .filter((v) => v.component === 'xengine')
    .sort((a, b) => Number(isLineageForkVer(b)) - Number(isLineageForkVer(a)))
    .map((v) => ({
      value: v.id,
      label: `${isLineageForkVer(v) ? '★ ' : ''}${v.name}${v.git_branch ? ` [${v.git_branch}]` : ''}`,
      sub: `${v.id}${(v.git_head_sha || v.resolved_sha) ? ` · ${(v.git_head_sha || v.resolved_sha).slice(0, 8)}` : ''}`,
    }));
  const evalithVerOpts = cvs.filter((v) => v.component === 'evalith').map((v) => ({ value: v.id, label: v.name, sub: v.id }));
  const evolithVerOpts = cvs.filter((v) => v.component === 'evolith').map((v) => ({ value: v.id, label: v.name, sub: v.id }));
  const suiteOpts = suites.map((stItem) => ({
    value: stItem.id,
    label: `${stItem.isCustom ? '★ ' : ''}${stItem.id}`,
    sub: stItem.name || `${stItem.gates || 0}门控/${stItem.scenarios || 0}场景`,
  }));

  const sizing = computeLiveSizing(selMachine, selWeight, f, storageProbe);
  const arch = sizing.arch;
  const mb = sizing.memBreakdown;
  const rec = sizing.recommendation;
  const perf = sizing.perfEstimate;

  const triggers = [
    { value: 'initial_onboarding', title: '首次接入部署与基线优化', desc: '先校验能力并建立首次实测基线，再按三道物理墙逐轮调优' },
    { value: 'tester_report', title: '外部测试报告驱动优化', desc: '导入现网或竞品实测报告，以超越该标尺为验收目标' },
    { value: 'review_rejection', title: '验收退回持续优化', desc: '基于验收退回的问题单与最小复现探针继续多轮迭代' },
  ];

  const statusMeta = sizing.status === 'error'
    ? { label: '超出当前硬件上限', tone: 'error' }
    : sizing.status === 'warn'
      ? { label: '显存/容量偏紧', tone: 'warning' }
      : { label: '满足硬件部署预算', tone: 'success' };

  const segPct = (v) => Math.min(100, (v / Math.max(1, sizing.vramPerGpu)) * 100).toFixed(1);

  return `
    <div class="page-body">
      ${renderSubpageHeader({
        backLabel: '返回优化项目',
        backAttr: 'task-view',
        backVal: 'campaigns',
        title: isEdit ? `编辑优化项目 · ${f.name}` : '新建优化项目 · 部署约束与物理极限核算',
        rightHtml: `
          <div class="pill-tabs" role="tablist">
            <button type="button" class="pill-tab ${tier === 'basic' ? 'active' : ''}" data-pick-sizing-tier="basic">基础配置</button>
            <button type="button" class="pill-tab ${tier === 'advanced' ? 'active' : ''}" data-pick-sizing-tier="advanced">高级拓扑</button>
            <button type="button" class="pill-tab ${tier === 'expert' ? 'active' : ''}" data-pick-sizing-tier="expert">专家与 SLO</button>
          </div>
        `,
      })}

      <div style="display:grid;grid-template-columns:minmax(0,1.95fr) minmax(330px,1.05fr);gap:18px;align-items:start;">
        <div class="flex-col" style="gap:16px;">
          ${tier === 'basic' ? `
            <div class="eng-section" style="margin:0;">
              <div class="eng-section-head">
                <div class="form-section-title"><span class="form-section-num">1</span> 目标算力机、本地权重与运行镜像</div>
              </div>
              <div class="eng-section-body flex-col" style="gap:14px;">
                <div class="field-group">
                  <label class="field-label">优化项目名称 *</label>
                  <input class="input-field" type="text" value="${escapeHtml(f.name || '')}" placeholder="例如：MiMo-V2.6-Distill-Qwen-9B 性能优化" data-focus-key="camp:name" data-subform="campaign" data-sub-field="name" />
                </div>

                ${!isEdit ? `
                  <div class="field-group">
                    <label class="field-label">触发来源</label>
                    ${renderChoiceCards({
                      cols: 3,
                      value: f.trigger_source,
                      actionAttr: 'pick-subform',
                      actionPrefix: 'campaign:trigger_source:',
                      options: triggers,
                    })}
                  </div>
                ` : ''}

                <div class="field-group">
                  <label class="field-label">目标算力机器 *</label>
                  ${machines.length <= 6 ? renderChoiceCards({
                    cols: 3,
                    disabled: isEdit,
                    value: f.machine_id,
                    actionAttr: 'pick-subform',
                    actionPrefix: 'campaign:machine_id:',
                    options: machines.map((m) => {
                      const gpus = getMachineProbe(m)?.gpus || [];
                      const freeCnt = gpus.filter((g) => (g.memUsedMiB || 0) < 4096).length;
                      return {
                        value: m.id,
                        title: m.name,
                        meta: m.backend,
                        desc: gpus.length ? `${gpus.length} 卡 · ${freeCnt} 卡空闲` : (m.hardware_summary || '算力节点'),
                      };
                    }),
                  }) : renderAdaptivePills({
                    pickerId: 'camp-form-machine',
                    options: machines.map((m) => ({ value: m.id, label: `${m.name} (${m.backend})` })),
                    value: f.machine_id,
                    actionAttr: 'pick-subform',
                    actionPrefix: 'campaign:machine_id:',
                    mode: 'inline',
                    pickerState: ctx.ui.pickers,
                    disabled: isEdit,
                  })}
                </div>

                ${renderMachineHardwarePanel(ctx, selMachine, f.target_gpu_count)}

                <div class="field-group">
                  <label class="field-label">目标模型权重 *</label>
                  ${machineWeights.length > 0 ? renderAdaptivePills({
                    pickerId: 'camp-form-weight',
                    options: weightOpts,
                    value: f.weight_id,
                    actionAttr: 'pick-subform',
                    actionPrefix: 'campaign:weight_id:',
                    mode: 'inline',
                    pickerState: ctx.ui.pickers,
                    disabled: isEdit,
                  }) : alertBanner({
                    tone: 'warning',
                    title: '当前所选算力机器尚无已登记的本地模型权重',
                    fact: `机器「${selMachine?.name || f.machine_id || '未选择'}」名下暂无登记权重，禁止跨机器回退绑定其他节点的权重路径。`,
                    actionHtml: `<button type="button" class="btn btn-sm" data-nav="weights">${icon('plus', 13)} 前往模型权重登记</button>`,
                  })}
                </div>

                <div class="eng-soft-block">
                  <div class="flex-between" style="margin-bottom:6px;flex-wrap:wrap;gap:6px;">
                    <span class="text-xs" style="font-weight:600;color:var(--c-ink);">自动解析模型特征（${arch.hasInspected ? '真实 config.json' : '按名称推算'}）</span>
                    <div class="flex-row" style="gap:6px;">
                      ${statusTag(arch.archKind, 'info', false)}
                      ${arch.isMultimodal ? neutralTag('多模态') : neutralTag('纯文本')}
                    </div>
                  </div>
                  <div class="flex-row font-mono" style="gap:14px;flex-wrap:wrap;font-size:11.5px;color:var(--c-ink-2);">
                    <span>规模 ${arch.paramsB}B${arch.isMoe ? ` (激活 ${arch.activeParamsB}B · ${arch.numExperts}E/Top${arch.expertsTopK})` : ''}</span>
                    <span>权重 ~${arch.baseWeightGb}GB (${escapeHtml(arch.dtypeRaw)})</span>
                    <span>${arch.numLayers} 层 · H=${arch.hiddenSize}</span>
                    <span>Heads ${arch.numHeads} / KV ${arch.numKvHeads}</span>
                    <span>KV ~${sizing.kvPer1kMb} MB / 1K tok</span>
                  </div>
                </div>

                <div class="field-group">
                  <label class="field-label">基础运行镜像</label>
                  ${renderAdaptivePills({
                    pickerId: 'camp-form-image',
                    options: images.map((i) => ({ value: i.id, label: i.name, sub: i.image_uri })),
                    value: f.base_image_id,
                    actionAttr: 'pick-subform',
                    actionPrefix: 'campaign:base_image_id:',
                    mode: 'inline',
                    pickerState: ctx.ui.pickers,
                  })}
                </div>
              </div>
            </div>

            <div class="eng-section" style="margin:0;">
              <div class="eng-section-head">
                <div class="form-section-title"><span class="form-section-num">2</span> 推理负载特征（点击锁定，再次点击恢复自由调优）</div>
              </div>
              <div class="eng-section-body flex-col" style="gap:14px;">
                <div class="form-grid-2">
                  <div class="field-group">
                    <label class="field-label"><span>最大上下文长度</span><span class="text-xs text-subtle">${f.target_context_len != null && f.target_context_len !== '' ? '已锁定' : '自由调优'}</span></label>
                    <div class="flex-row" style="gap:6px;flex-wrap:wrap;">
                      <div class="choice-pills">
                        ${[[8192, '8K'], [32768, '32K'], [65536, '64K'], [131072, '128K'], [262144, '256K']].map(([val, lbl]) => `
                          <button type="button" class="choice-pill ${f.target_context_len != null && Number(f.target_context_len) === val ? 'is-selected' : ''}" data-pick-subform="campaign:target_context_len:${val}">${lbl}</button>
                        `).join('')}
                      </div>
                      <input class="input-field font-mono" style="width:94px;height:32px;" type="number" placeholder="不限定" value="${f.target_context_len != null ? escapeHtml(String(f.target_context_len)) : ''}" data-focus-key="camp:ctx_len" data-subform="campaign" data-sub-field="target_context_len" />
                    </div>
                  </div>
                  <div class="field-group">
                    <label class="field-label"><span>目标并发数</span><span class="text-xs text-subtle">${f.target_concurrency != null && f.target_concurrency !== '' ? '已锁定' : '自由调优'}</span></label>
                    <div class="flex-row" style="gap:6px;flex-wrap:wrap;">
                      <div class="choice-pills">
                        ${[1, 8, 16, 32, 64, 128].map((c) => `
                          <button type="button" class="choice-pill ${f.target_concurrency != null && Number(f.target_concurrency) === c ? 'is-selected' : ''}" data-pick-subform="campaign:target_concurrency:${c}">${c}</button>
                        `).join('')}
                      </div>
                      <input class="input-field font-mono" style="width:74px;height:32px;" type="number" placeholder="不限定" value="${f.target_concurrency != null ? escapeHtml(String(f.target_concurrency)) : ''}" data-focus-key="camp:conc" data-subform="campaign" data-sub-field="target_concurrency" />
                    </div>
                  </div>
                </div>

                <div class="form-grid-2">
                  <div class="field-group">
                    <label class="field-label">平均输入 Token</label>
                    <div class="choice-pills">
                      ${[[1024, '1K'], [4096, '4K'], [8192, '8K'], [16384, '16K'], [32768, '32K']].map(([v, l]) => `
                        <button type="button" class="choice-pill ${s.avg_input_tokens != null && Number(s.avg_input_tokens) === v ? 'is-selected' : ''}" data-pick-sizing="avg_input_tokens:${v}">${l}</button>
                      `).join('')}
                    </div>
                  </div>
                  <div class="field-group">
                    <label class="field-label">平均输出 Token</label>
                    <div class="choice-pills">
                      ${[[256, '256'], [512, '512'], [1024, '1K'], [2048, '2K'], [4096, '4K']].map(([v, l]) => `
                        <button type="button" class="choice-pill ${s.avg_output_tokens != null && Number(s.avg_output_tokens) === v ? 'is-selected' : ''}" data-pick-sizing="avg_output_tokens:${v}">${l}</button>
                      `).join('')}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div class="eng-section" style="margin:0;">
              <div class="eng-section-head">
                <div class="form-section-title"><span class="form-section-num">3</span> 部署卡数、KV 精度与外置分级卸载</div>
              </div>
              <div class="eng-section-body flex-col" style="gap:14px;">
                <div class="form-grid-2">
                  <div class="field-group">
                    <label class="field-label"><span>部署卡数</span><span class="text-xs text-subtle">${f.target_gpu_count != null && f.target_gpu_count !== '' ? '已锁定' : '按推荐'}</span></label>
                    <div class="flex-row" style="gap:6px;flex-wrap:wrap;">
                      <div class="choice-pills">
                        ${(() => {
                          const totalG = getMachineProbe(selMachine)?.gpus?.length || 8;
                          const opts = [1, 2, 4, 8].filter((n) => n <= totalG);
                          if (!opts.includes(totalG) && totalG > 0 && totalG <= 16) opts.push(totalG);
                          return opts;
                        })().map((n) => `
                          <button type="button" class="choice-pill ${f.target_gpu_count != null && Number(f.target_gpu_count) === n ? 'is-selected' : ''}" data-pick-subform="campaign:target_gpu_count:${n}">${n} 卡</button>
                        `).join('')}
                      </div>
                      <input class="input-field font-mono" style="width:74px;height:32px;" type="number" min="1" max="${getMachineProbe(selMachine)?.gpus?.length || 64}" placeholder="不限定" value="${f.target_gpu_count != null ? escapeHtml(String(f.target_gpu_count)) : ''}" data-focus-key="camp:gpu_cnt" data-subform="campaign" data-sub-field="target_gpu_count" />
                    </div>
                  </div>
                  <div class="field-group">
                    <label class="field-label"><span>KV Cache 精度</span><span class="text-xs text-subtle">${f.kv_cache_dtype ? '已锁定' : '自由调优'}</span></label>
                    <div class="choice-pills">
                      ${['bf16', 'fp16', 'fp8', 'int8'].map((k) => `
                        <button type="button" class="choice-pill ${f.kv_cache_dtype === k ? 'is-selected' : ''}" data-pick-subform="campaign:kv_cache_dtype:${k}">${k.toUpperCase()}</button>
                      `).join('')}
                    </div>
                  </div>
                </div>

                ${renderOffloadTiersSection(ctx, selMachine, f.offload_config)}
              </div>
            </div>

            ${!isEdit && f.trigger_source === 'tester_report' ? `
              <div class="eng-section" style="margin:0;">
                <div class="eng-section-head">
                  <div class="form-section-title"><span class="form-section-num">4</span> 测试人员初始测试报告</div>
                </div>
                <div class="eng-section-body form-grid-2">
                  <div class="field-group">
                    <label class="field-label">报告标题</label>
                    <input class="input-field" type="text" value="${escapeHtml(f.initial_report_title || '')}" data-focus-key="camp:init_title" data-subform="campaign" data-sub-field="initial_report_title" />
                  </div>
                  <div class="field-group">
                    <label class="field-label">对标引擎</label>
                    <input class="input-field" type="text" value="${escapeHtml(f.initial_report_engine || 'vLLM')}" data-focus-key="camp:init_eng" data-subform="campaign" data-sub-field="initial_report_engine" />
                  </div>
                  <div class="field-group" style="grid-column:span 2;">
                    <label class="field-label">粘贴原始测试报告（创建时自动解析 TTFT / TPOT / 吞吐 / 并发）</label>
                    <textarea class="textarea-field font-mono" rows="3" placeholder="例：vLLM 0.33 在 32K concurrency=16 时 TTFT 1850ms，TPOT 52ms，吞吐 420 tok/s…" data-focus-key="camp:init_raw" data-subform="campaign" data-sub-field="initial_report_raw_text">${escapeHtml(f.initial_report_raw_text || '')}</textarea>
                  </div>
                </div>
              </div>
            ` : ''}
          ` : tier === 'advanced' ? `
            <div class="eng-section" style="margin:0;">
              <div class="eng-section-head">
                <div class="form-section-title"><span class="form-section-num">A1</span> 权重量化与并行拓扑</div>
              </div>
              <div class="eng-section-body flex-col" style="gap:14px;">
                <div class="field-group">
                  <label class="field-label">权重量化方式</label>
                  <div class="choice-pills">
                    ${[['none', '按权重原样'], ['fp8', 'FP8'], ['awq', 'AWQ (INT4)'], ['gptq', 'GPTQ (INT4)'], ['int8', 'INT8'], ['int4', 'INT4']].map(([k, l]) => `
                      <button type="button" class="choice-pill ${s.weight_quant === k ? 'is-selected' : ''}" data-pick-sizing="weight_quant:${k}">${l}</button>
                    `).join('')}
                  </div>
                </div>
                <div class="form-grid-2">
                  <div class="field-group">
                    <label class="field-label">并行策略主模式</label>
                    <div class="choice-pills">
                      ${['TP', 'DP+TP', 'EP', 'PP+TP'].map((p) => `
                        <button type="button" class="choice-pill ${f.parallel_strategy === p ? 'is-selected' : ''}" ${p === 'EP' && !arch.isMoe ? 'disabled title="非 MoE 模型不支持 EP"' : ''} data-pick-subform="campaign:parallel_strategy:${p}">${p}</button>
                      `).join('')}
                    </div>
                  </div>
                  <div class="field-group">
                    <label class="field-label">Attention Backend</label>
                    <div class="choice-pills">
                      ${[['auto', '自动'], ['flash_attn', 'FlashAttention'], ['flashinfer', 'FlashInfer'], ['paged_attn', 'PagedAttention']].map(([k, l]) => `
                        <button type="button" class="choice-pill ${s.attention_backend === k ? 'is-selected' : ''}" data-pick-sizing="attention_backend:${k}">${l}</button>
                      `).join('')}
                    </div>
                  </div>
                </div>
                <div class="field-group">
                  <label class="field-label">运行时优化三态开关（点击循环：不限定 → 强制开启 ✓ → 强制禁用 ✕）</label>
                  <div class="choice-pills">
                    ${[['enable_cuda_graph', 'CUDA Graph'], ['enable_chunked_prefill', 'Chunked Prefill'], ['enable_continuous_batching', 'Continuous Batching'], ['enable_prefix_caching', 'Prefix Caching']].map(([k, l]) => {
                      const st = s[k];
                      const cls = st === true ? 'is-selected' : '';
                      const sty = st === false ? 'border-color:var(--c-error-border);color:var(--c-error-ink);background:var(--c-error-bg);' : '';
                      const prefix = st === true ? '✓ ' : st === false ? '✕ 禁用 ' : '';
                      return `<button type="button" class="choice-pill ${cls}" style="${sty}" data-toggle-sizing="${k}">${prefix}${l}</button>`;
                    }).join('')}
                  </div>
                </div>
              </div>
            </div>

            <div class="eng-section" style="margin:0;">
              <div class="eng-section-head">
                <div class="form-section-title"><span class="form-section-num">A2</span> 组件版本与项目默认评测套件绑定</div>
              </div>
              <div class="eng-section-body flex-col" style="gap:14px;">
                <div class="field-group">
                  <label class="field-label"><span>XEngine 组件版本（按轮次成果与谱系清晰区分）</span>${f.xengine_version_id ? `<button type="button" class="btn btn-sm" style="height:22px;padding:0 8px;font-size:11px;" data-pick-subform="campaign:xengine_version_id:">取消绑定</button>` : '<span class="text-xs text-subtle">未绑定（使用基础镜像内置）</span>'}</label>
                  ${renderXengineVersionPicker({
                    pickerId: 'camp-form-xe-ver',
                    versions: cvs.filter((v) => v.component === 'xengine'),
                    value: f.xengine_version_id || '',
                    actionAttr: 'pick-subform',
                    actionPrefix: 'campaign:xengine_version_id:',
                    ctx,
                    campaignId: isEdit ? f.editId : '',
                  })}
                </div>
                <div class="field-group">
                  <label class="field-label">项目默认评测套件</label>
                  ${renderAdaptivePills({
                    pickerId: 'camp-form-default-suite',
                    options: suiteOpts,
                    value: f.default_suite_id || '',
                    actionAttr: 'pick-subform',
                    actionPrefix: 'campaign:default_suite_id:',
                    mode: 'inline',
                    pickerState: ctx.ui.pickers,
                    allOption: { value: '', label: '按任务阶段自动匹配' },
                    placeholder: '检索内置或自定义评测套件…',
                  })}
                </div>
                <div class="form-grid-2">
                  <div class="field-group">
                    <label class="field-label">Evalith 裁判版本</label>
                    ${renderAdaptivePills({
                      pickerId: 'camp-form-evalith-ver',
                      options: evalithVerOpts,
                      value: f.evalith_version_id || '',
                      actionAttr: 'pick-subform',
                      actionPrefix: 'campaign:evalith_version_id:',
                      mode: 'inline',
                      pickerState: ctx.ui.pickers,
                      allOption: { value: '', label: '未绑定' },
                    })}
                  </div>
                  <div class="field-group">
                    <label class="field-label">Evolith 演化器版本</label>
                    ${renderAdaptivePills({
                      pickerId: 'camp-form-evolith-ver',
                      options: evolithVerOpts,
                      value: f.evolith_version_id || '',
                      actionAttr: 'pick-subform',
                      actionPrefix: 'campaign:evolith_version_id:',
                      mode: 'inline',
                      pickerState: ctx.ui.pickers,
                      allOption: { value: '', label: '未绑定' },
                    })}
                  </div>
                </div>
              </div>
            </div>
          ` : `
            <div class="eng-section" style="margin:0;">
              <div class="eng-section-head">
                <div class="form-section-title"><span class="form-section-num">E1</span> SLO 验收红线、本地 Git 演化分支与工程备注</div>
              </div>
              <div class="eng-section-body flex-col" style="gap:14px;">
                <div class="form-grid-3">
                  <div class="field-group">
                    <label class="field-label">TTFT P50 上限 (ms)</label>
                    <input class="input-field font-mono" type="number" value="${escapeHtml(String(f.slo_ttft_ms ?? ''))}" placeholder="如 1500" data-focus-key="camp:slo_ttft" data-subform="campaign" data-sub-field="slo_ttft_ms" />
                  </div>
                  <div class="field-group">
                    <label class="field-label">TPOT P50 上限 (ms)</label>
                    <input class="input-field font-mono" type="number" step="0.5" value="${escapeHtml(String(f.slo_tpot_ms ?? ''))}" placeholder="如 35" data-focus-key="camp:slo_tpot" data-subform="campaign" data-sub-field="slo_tpot_ms" />
                  </div>
                  <div class="field-group">
                    <label class="field-label">峰值吞吐下限 (tok/s)</label>
                    <input class="input-field font-mono" type="number" value="${escapeHtml(String(f.slo_throughput_tps ?? ''))}" placeholder="如 1200" data-focus-key="camp:slo_tps" data-subform="campaign" data-sub-field="slo_throughput_tps" />
                  </div>
                </div>
                <div class="form-grid-2">
                  <div class="field-group">
                    <label class="field-label">本地 Git 演化工作区路径</label>
                    <input class="input-field font-mono" type="text" value="${escapeHtml(f.evo_repo_path || '')}" placeholder="/data/xforge-work/evolve/xengine-xxx" data-focus-key="camp:evo_repo" data-subform="campaign" data-sub-field="evo_repo_path" />
                  </div>
                  <div class="field-group">
                    <label class="field-label">默认优化候选分支名（可选 · 优化后改动所在分支）</label>
                    <input class="input-field font-mono" type="text" value="${escapeHtml(f.evo_branch || '')}" placeholder="如 xforge/evolve/sm120-opt（优化前基线由组件版本自动锁定）" data-focus-key="camp:evo_branch" data-subform="campaign" data-sub-field="evo_branch" />
                  </div>
                  <div class="field-group" style="grid-column:span 2;">
                    <label class="field-label">工程约束备注</label>
                    <textarea class="textarea-field" rows="2" placeholder="补充特殊交付要求或精度红线…" data-focus-key="camp:notes" data-subform="campaign" data-sub-field="charter_notes">${escapeHtml(f.charter_notes || '')}</textarea>
                  </div>
                </div>
              </div>
            </div>
          `}
        </div>

        <!-- Right Sticky Live Sizing Engine -->
        <div class="eng-section" style="margin:0;position:sticky;top:16px;">
          <div class="eng-section-head">
            <div>
              <strong class="text-xs">实时部署资源与显存核算</strong>
              <div class="text-xs text-subtle">${escapeHtml(arch.archKind)} · 6 项显存模型</div>
            </div>
            ${statusTag(statusMeta.label, statusMeta.tone, false)}
          </div>
          <div class="eng-section-body flex-col" style="gap:14px;font-size:12.5px;">
            <div class="eng-soft-block" style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
              <div>
                <div class="text-xs text-subtle">推荐卡数与并行</div>
                <div class="font-mono" style="font-size:15px;font-weight:700;margin-top:2px;color:var(--c-ink);">${rec.recGpu} 卡 · ${escapeHtml(rec.recParallel)}</div>
              </div>
              <div>
                <div class="text-xs text-subtle">单卡显存预估</div>
                <div class="font-mono" style="font-size:15px;font-weight:700;margin-top:2px;color:${sizing.vramUtilPct > 100 ? 'var(--c-error-ink)' : sizing.vramUtilPct > 88 ? 'var(--c-warning-ink)' : 'var(--c-ink)'};">
                  ${mb.total} / ${sizing.vramPerGpu} GB (${sizing.vramUtilPct}%)
                </div>
              </div>
            </div>

            <div class="eng-budget-item">
              <div class="eng-budget-head">
                <span style="font-weight:600;color:var(--c-ink);">单卡 6 项显存构成</span>
                <span class="font-mono text-xs text-subtle">KV 余量 ${mb.kvHeadroom} GB</span>
              </div>
              <div class="eng-budget-track" style="height:9px;">
                <div class="eng-budget-seg" style="width:${segPct(mb.weights)}%;background:var(--chart-1);"></div>
                <div class="eng-budget-seg" style="width:${segPct(mb.kvActive)}%;background:var(--chart-2);"></div>
                <div class="eng-budget-seg" style="width:${segPct(mb.activation)}%;background:var(--chart-4);"></div>
                <div class="eng-budget-seg" style="width:${segPct(mb.workspace + mb.comm + mb.overhead)}%;background:var(--c-ink-4);"></div>
              </div>
              <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px 10px;font-size:11.5px;font-family:var(--font-mono);color:var(--c-ink-2);margin-top:4px;">
                <span>权重：${mb.weights} GB</span>
                <span>活跃 KV：${mb.kvActive} GB</span>
                <span>激活：${mb.activation} GB</span>
                <span>工作区：${mb.workspace} GB</span>
                <span>通信缓冲：${mb.comm} GB</span>
                <span>运行时：${mb.overhead} GB</span>
              </div>
            </div>

            <div class="eng-soft-block" style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;text-align:center;">
              <div>
                <div class="text-xs text-subtle">预估 TTFT</div>
                <div class="font-mono" style="font-size:13px;font-weight:700;margin-top:2px;">${perf.ttftMinMs}–${perf.ttftMaxMs}<span class="text-xs">ms</span></div>
              </div>
              <div>
                <div class="text-xs text-subtle">预估 TPOT</div>
                <div class="font-mono" style="font-size:13px;font-weight:700;margin-top:2px;">${perf.tpotMinMs}–${perf.tpotMaxMs}<span class="text-xs">ms</span></div>
              </div>
              <div>
                <div class="text-xs text-subtle">预估吞吐</div>
                <div class="font-mono" style="font-size:13px;font-weight:700;margin-top:2px;">~${perf.sysTps}<span class="text-xs">t/s</span></div>
              </div>
            </div>

            ${(f.offload_config.cpu_ram?.enabled || f.offload_config.local_disk?.enabled || f.offload_config.shared_storage?.enabled) ? `
              <div style="border-top:1px solid var(--c-border-light);padding-top:10px;">
                <div class="text-xs" style="font-weight:600;color:var(--c-ink);margin-bottom:8px;">外置分层 KV 容量（总计 ${sizing.extTotalGb} GB）</div>
                ${renderLiveResourceBudget(ctx, selMachine, f.offload_config)}
              </div>
            ` : ''}

            ${sizing.risks.length ? `
              <div style="padding:9px 11px;border-radius:var(--r-md);background:${sizing.status === 'error' ? 'var(--c-error-bg)' : 'var(--c-warning-bg)'};border:1px solid ${sizing.status === 'error' ? 'var(--c-error-border)' : 'var(--c-warning-border)'};font-size:12px;color:${sizing.status === 'error' ? 'var(--c-error-ink)' : 'var(--c-warning-ink)'};line-height:1.5;">
                ${sizing.risks.map((rk) => `<div>• ${escapeHtml(rk)}</div>`).join('')}
              </div>
            ` : `<div class="text-xs" style="color:var(--c-success-ink);">✓ 当前硬件与负载均衡，无显存或外置存储超载风险。</div>`}
          </div>
        </div>
      </div>

      ${renderSubpageFooter({
        primaryHtml: `<button type="button" class="btn btn-primary" ${!machineWeights.length || !f.weight_id ? 'disabled' : ''} data-submit-campaign="${isEdit ? escapeHtml(f.editId) : 'new'}">${icon('check', 14)} ${isEdit ? '保存部署约束并重算极限' : '创建优化项目并核算物理极限'}</button>`,
        cancelAttr: 'task-view',
        cancelVal: 'campaigns',
      })}
    </div>
  `;
}

function renderCompetitorFormSubpage(ctx) {
  const f = ctx.ui.competitorForm || initCompetitorForm(ctx.ui.activeCampaignId || '');
  ctx.ui.competitorForm = f;
  const engines = ['vLLM', 'SGLang', 'TensorRT-LLM', 'LMDeploy', 'XEngine 旧版'];
  const isEdit = Boolean(f.compId);

  return `
    <div class="page-body">
      ${renderSubpageHeader({
        backLabel: '返回优化项目',
        backAttr: 'task-view',
        backVal: 'campaigns',
        title: isEdit ? '编辑对标测试报告' : '录入外部测试报告 / 竞品对标基线',
      })}

      <div class="form-grid-2" style="align-items:start;">
        <div class="eng-section" style="margin:0;">
          <div class="eng-section-head">
            <div class="form-section-title"><span class="form-section-num">1</span> 来源类型与原始报告自动提取</div>
          </div>
          <div class="eng-section-body flex-col" style="gap:14px;">
            <div class="field-group">
              <label class="field-label">报告来源</label>
              ${renderChoiceCards({
                cols: 2,
                value: f.source_type,
                actionAttr: 'pick-subform',
                actionPrefix: 'competitor:source_type:',
                options: [
                  { value: 'tester_report', title: '测试人员提交报告', desc: '记录测试团队实测结果并驱动迭代优化' },
                  { value: 'competitor', title: '外部竞品引擎实测', desc: '同硬件同权重下 vLLM / SGLang 等对标基线' },
                ],
              })}
            </div>

            <div class="field-group">
              <label class="field-label">引擎名称</label>
              ${renderChoicePills({
                size: 'sm',
                value: f.engine,
                actionAttr: 'pick-subform',
                actionPrefix: 'competitor:engine:',
                options: engines.map((eng) => ({ value: eng, label: eng })),
              })}
              <input class="input-field" style="margin-top:6px;" type="text" value="${escapeHtml(f.engine || '')}" placeholder="输入引擎名与版本，如 vLLM 0.33" data-focus-key="comp_base:engine" data-subform="competitor" data-sub-field="engine" />
            </div>

            <div class="field-group">
              <label class="field-label">报告标题 *</label>
              <input class="input-field" type="text" value="${escapeHtml(f.title || '')}" data-focus-key="comp_base:title" data-subform="competitor" data-sub-field="title" />
            </div>

            <div class="field-group">
              <div class="flex-between" style="margin-bottom:4px;">
                <label class="field-label" style="margin:0;">粘贴原始报告文本 / JSON</label>
                <button type="button" class="btn btn-sm" data-parse-tester-report="1">自动提取指标</button>
              </div>
              <textarea class="textarea-field font-mono" rows="5" placeholder="粘贴测试报告 Markdown / 文本 / JSON…" data-focus-key="comp_base:raw" data-subform="competitor" data-sub-field="raw_text">${escapeHtml(f.raw_text || '')}</textarea>
            </div>
          </div>
        </div>

        <div class="eng-section" style="margin:0;">
          <div class="eng-section-head">
            <div class="form-section-title"><span class="form-section-num">2</span> 结构化对标指标</div>
          </div>
          <div class="eng-section-body flex-col" style="gap:14px;">
            <div class="form-grid-3">
              <div class="field-group">
                <label class="field-label">TTFT P50 (ms)</label>
                <input class="input-field font-mono" type="number" step="0.1" value="${escapeHtml(String(f.ttft_ms ?? ''))}" data-focus-key="comp_base:ttft" data-subform="competitor" data-sub-field="ttft_ms" />
              </div>
              <div class="field-group">
                <label class="field-label">TPOT P50 (ms)</label>
                <input class="input-field font-mono" type="number" step="0.1" value="${escapeHtml(String(f.tpot_ms ?? ''))}" data-focus-key="comp_base:tpot" data-subform="competitor" data-sub-field="tpot_ms" />
              </div>
              <div class="field-group">
                <label class="field-label">峰值吞吐 (tok/s)</label>
                <input class="input-field font-mono" type="number" step="0.1" value="${escapeHtml(String(f.throughput_tps ?? ''))}" data-focus-key="comp_base:tps" data-subform="competitor" data-sub-field="throughput_tps" />
              </div>
            </div>
            <div class="form-grid-2">
              <div class="field-group">
                <label class="field-label">测试上下文长度</label>
                <input class="input-field font-mono" type="number" value="${f.context_len != null ? escapeHtml(String(f.context_len)) : ''}" data-focus-key="comp_base:ctx" data-subform="competitor" data-sub-field="context_len" />
              </div>
              <div class="field-group">
                <label class="field-label">测试并发数</label>
                <input class="input-field font-mono" type="number" value="${f.concurrency != null ? escapeHtml(String(f.concurrency)) : ''}" data-focus-key="comp_base:conc" data-subform="competitor" data-sub-field="concurrency" />
              </div>
            </div>
            <div class="field-group">
              <label class="field-label">测试诉求 / 优化目标备注</label>
              <textarea class="textarea-field" rows="3" placeholder="记录关键对比条件或目标压降诉求…" data-focus-key="comp_base:notes" data-subform="competitor" data-sub-field="notes">${escapeHtml(f.notes || '')}</textarea>
            </div>
          </div>
        </div>
      </div>

      ${renderSubpageFooter({
        primaryHtml: `<button type="button" class="btn btn-primary" data-submit-competitor="${escapeHtml(f.campaignId)}">${icon('check', 14)} ${isEdit ? '保存对标报告修改' : '添加到项目对标标尺'}</button>`,
        cancelAttr: 'task-view',
        cancelVal: 'campaigns',
      })}
    </div>
  `;
}

function renderRoundFormSubpage(ctx) {
  const f = ctx.ui.roundForm || initRoundForm(ctx, ctx.ui.activeCampaignId || '');
  ctx.ui.roundForm = f;
  const isEdit = Boolean(f.roundId);
  const camp = (ctx.data.campaigns || []).find((c) => c.id === f.campaignId);
  const rf = camp?.roofline || {};
  const dec = rf.decodeRoofline || {};
  const deadEnds = (camp?.rounds || []).filter((r) => isSubstantiveNegativeRound(r));

  const ladders = [
    { value: 'L1', title: 'L1 配置与调度层', desc: '分钟级 · TP/DP 切分、Chunked Prefill、CUDA Graph、KV 配比' },
    { value: 'L2', title: 'L2 缓存与存储架构层', desc: '小时级 · DRAM / 焱融外置 KV 分级卸载、APC 复用、FP8 KV' },
    { value: 'L3', title: 'L3 算子与运行时层', desc: '天级 · Kernel 融合、SM120/昇腾定制算子、通信重叠' },
    { value: 'L4', title: 'L4 算法与系统范式层', desc: '周级 · 投机解码 / MTP 突破带宽墙、PD 分离' },
    { value: 'Day0', title: 'Day-0 新模型架构适配', desc: '对齐 HF Eager 逐层参考并实现首个 StepRunner' },
  ];

  return `
    <div class="page-body">
      ${renderSubpageHeader({
        backLabel: '返回优化项目',
        backAttr: 'task-view',
        backVal: 'campaigns',
        title: isEdit ? `编辑迭代轮次 · ${f.title}` : `开启第 ${f.nextNo || 1} 轮优化`,
      })}

      <div style="display:grid;grid-template-columns:minmax(0,1.95fr) minmax(300px,1.05fr);gap:18px;align-items:start;">
        <div class="eng-section" style="margin:0;">
          <div class="eng-section-head">
            <div class="form-section-title"><span class="form-section-num">1</span> 本轮演化梯度与工程假设</div>
          </div>
          <div class="eng-section-body flex-col" style="gap:14px;">
            <div class="field-group">
              <div class="flex-between flex-wrap" style="gap:8px;align-items:center;">
                <label class="field-label" style="margin:0;">选择本轮演化梯度（可选，可不选；再次点击已选卡片即可取消）</label>
                ${f.ladder_level
                  ? `<button type="button" class="cell-primary-link text-xs" data-clear-round-ladder="1">取消选择（已选 ${escapeHtml(f.ladder_level)}）</button>`
                  : `<span class="text-xs text-subtle">当前：未指定特定梯度（综合 / 自由调优）</span>`}
              </div>
              ${renderChoiceCards({
                cols: 3,
                value: f.ladder_level,
                actionAttr: 'pick-subform',
                actionPrefix: 'round:ladder_level:',
                options: ladders,
              })}
            </div>

            <div class="form-grid-2">
              <div class="field-group">
                <label class="field-label">本轮工程主题 *</label>
                <input class="input-field" type="text" value="${escapeHtml(f.title || '')}" placeholder="如：启用 CUDA Graph + 算子融合降低单步 Decode 开销" data-focus-key="round:title" data-subform="round" data-sub-field="title" />
              </div>
              <div class="field-group">
                <label class="field-label">本轮候选代码分支记录（可选 · 记录优化后分支名）</label>
                <input class="input-field font-mono" type="text" value="${escapeHtml(f.git_branch || '')}" placeholder="留空即可；若有独立优化分支可记录，如 xforge/evolve/r2-cudagraph" data-focus-key="round:branch" data-subform="round" data-sub-field="git_branch" />
              </div>
              <div class="field-group" style="grid-column:span 2;">
                <label class="field-label">工程假设与三道墙瓶颈归因</label>
                <textarea class="textarea-field" rows="3" placeholder="说明本轮改动预期突破哪道物理墙、目标将 MBU/MFU 或 TTFT/TPOT 改善多少…" data-focus-key="round:hyp" data-subform="round" data-sub-field="hypothesis">${escapeHtml(f.hypothesis || '')}</textarea>
              </div>
              <div class="field-group" style="grid-column:span 2;">
                <label class="field-label">对应候选 Commit SHA（可选 · 优化前基线已由绑定组件版本自动锁定）</label>
                <input class="input-field font-mono" type="text" value="${escapeHtml(f.git_commit || '')}" placeholder="留空即可；用于追溯本轮改动提交，便于后续导出补丁或回滚" data-focus-key="round:sha" data-subform="round" data-sub-field="git_commit" />
              </div>
            </div>
          </div>
        </div>

        <div class="eng-section" style="margin:0;position:sticky;top:16px;">
          <div class="eng-section-head"><strong class="text-xs">项目当前标尺与负样本记忆</strong></div>
          <div class="eng-section-body flex-col" style="gap:12px;font-size:12.5px;">
            ${camp ? kvGrid([
              { key: '优化项目', val: camp.name },
              { key: '当前最佳 TPOT', val: dec.currentTpotMs != null ? `${dec.currentTpotMs} ms` : '待首测', mono: true },
              { key: '硬件实用极限', val: dec.practicalTpotMs ? `${dec.practicalTpotMs} ms` : '—', mono: true },
              { key: '当前带宽利用率', val: dec.mbuPct != null ? `MBU ${dec.mbuPct}%` : '—', mono: true },
            ], 2) : ''}
            ${deadEnds.length ? `
              <div style="padding:9px 11px;border-radius:var(--r-md);background:var(--c-error-bg);border:1px solid var(--c-error-border);font-size:12px;color:var(--c-error-ink);line-height:1.5;">
                <div style="font-weight:600;margin-bottom:4px;">前序无效方案与回滚记录（防重复劣化）：</div>
                ${deadEnds.map((de) => `<div>• 第 ${de.round_no} 轮${de.ladder_level ? ` (${escapeHtml(de.ladder_level)})` : ''}：${escapeHtml(de.dead_end_reason || de.title)}</div>`).join('')}
              </div>
            ` : `<div class="text-xs text-subtle">当前项目暂无无效与回滚记录。</div>`}
          </div>
        </div>
      </div>

      ${renderSubpageFooter({
        primaryHtml: isEdit
          ? `<button type="button" class="btn btn-primary" data-submit-round="${escapeHtml(f.campaignId)}">${icon('check', 14)} 保存轮次修改</button>`
          : `<button type="button" class="btn btn-primary" data-submit-round="${escapeHtml(f.campaignId)}" data-round-then-launch="1">${icon('play', 14)} 创建第 ${f.nextNo || 1} 轮并配置执行 →</button>`,
        secondaryHtml: !isEdit
          ? `<button type="button" class="btn" data-submit-round="${escapeHtml(f.campaignId)}">${icon('check', 14)} 仅创建轮次记录</button>`
          : '',
        cancelAttr: 'task-view',
        cancelVal: 'campaigns',
      })}
    </div>
  `;
}

// ── Evalith Evaluation Suites Management & Full-Width Subpage ──

const EVALITH_GATE_TEMPLATES = [
  { case_id: 'greedy_math', kind: 'greedy_exact', label: '数学确定性校验', desc: '验证 greedy 解码基础算术无精度漂移', prompt: 'Compute 37 * 43 and give only the final integer.', expected_substring: '1591', target_tokens: 0, min_cached_tokens: 0, max_tokens: 128 },
  { case_id: 'greedy_factual', kind: 'greedy_exact', label: '事实确定性校验', desc: '基础常识单次确定性输出校验', prompt: 'What is the capital of France? Answer in one word.', expected_substring: 'Paris', target_tokens: 0, min_cached_tokens: 0, max_tokens: 128 },
  { case_id: 'needle_4k_repeated_cold', kind: 'needle_repeated_cold', label: '4.5K 大海捞针（冷启动）', desc: '重复干扰文本中精准召回关键数字', prompt: '', expected_substring: '739184', target_tokens: 4500, min_cached_tokens: 0, max_tokens: 512 },
  { case_id: 'needle_4k_repeated_warm_apc', kind: 'needle_repeated_warm_apc', label: '4.5K 大海捞针（热 APC）', desc: '验证前缀缓存命中且召回精度不掉', prompt: '', expected_substring: '739184', target_tokens: 4500, min_cached_tokens: 2048, max_tokens: 512 },
  { case_id: 'needle_32k_long_cold', kind: 'needle_long_cold', label: '32K 长上下文捞针（冷）', desc: '长序列注意力与 RoPE 位置编码精度校验', prompt: '', expected_substring: '842917', target_tokens: 32768, min_cached_tokens: 0, max_tokens: 512 },
  { case_id: 'needle_32k_long_warm_apc', kind: 'needle_long_warm_apc', label: '32K 长上下文捞针（热 APC）', desc: '长序列前缀缓存命中与召回校验', prompt: '', expected_substring: '842917', target_tokens: 32768, min_cached_tokens: 16384, max_tokens: 512 },
  { case_id: 'misaligned_concurrent_apc', kind: 'misaligned_concurrent_apc', label: '错位并发 APC 隔离校验', desc: '并发请求共享不同偏移前缀，防 KV 串台', prompt: '', expected_substring: '519283', target_tokens: 6000, min_cached_tokens: 2048, max_tokens: 512 },
];

const SUITE_INPUT_LENGTHS = [128, 1024, 2048, 4096, 8192, 16384, 32768, 65536, 131072, 262144];

const SCENARIO_QUICK_PRESETS = SUITE_INPUT_LENGTHS.map((tok) => ({
  id: `in_${tok}`,
  label: `+ ${tok >= 1024 && tok % 1024 === 0 ? `${tok / 1024}K` : tok}`,
  input_tokens: tok,
  output_tokens: 256,
  prefix_hit_ratio: 0.0,
  prefix_hit_ratios: [0.0],
  concurrencies: [1],
  weight: tok >= 32768 ? 1.5 : 1.0,
  cold_jit_check: false,
}));

function formatTokShort(n) {
  const v = Number(n) || 0;
  if (v >= 1024 && v % 1024 === 0) return `${v / 1024}K`;
  if (v >= 1000) return `${(v / 1024).toFixed(1)}K`;
  return String(v);
}

export function normalizeScenarioConcurrencies(sc) {
  const raw = Array.isArray(sc?.concurrencies) && sc.concurrencies.length
    ? sc.concurrencies
    : [Number(sc?.concurrency || 1)];
  const uniq = Array.from(new Set(raw.map((x) => Math.max(1, Number(x) || 1)))).sort((a, b) => a - b);
  return uniq.length ? uniq : [1];
}

export function normalizeScenarioPrefixRatios(sc) {
  const raw = Array.isArray(sc?.prefix_hit_ratios) && sc.prefix_hit_ratios.length
    ? sc.prefix_hit_ratios
    : [Number(sc?.prefix_hit_ratio ?? 0)];
  const cleaned = raw
    .map((x) => Math.min(1, Math.max(0, Math.round((Number(x) || 0) * 100) / 100)))
    .filter((n) => !Number.isNaN(n));
  const uniq = Array.from(new Set(cleaned)).sort((a, b) => a - b);
  return uniq.length ? uniq : [0];
}

export function buildSuiteScenarioTitle(sc, concOverride = null, hitOverride = null) {
  const hitVal = hitOverride != null ? Number(hitOverride) : normalizeScenarioPrefixRatios(sc)[0];
  const hitPct = Math.round((Number(hitVal) || 0) * 100);
  const cVal = concOverride != null ? Number(concOverride) : normalizeScenarioConcurrencies(sc)[0];
  return `${formatTokShort(sc.input_tokens)} / ${hitPct}%${hitPct > 0 ? ' APC' : ''} / C${cVal}`;
}

function buildScenarioGroupSummaryTitle(sc) {
  const hits = normalizeScenarioPrefixRatios(sc);
  const concs = normalizeScenarioConcurrencies(sc);
  const hitText = hits.map((h) => {
    const pct = Math.round(h * 100);
    return `${pct}%${pct > 0 ? ' APC' : ''}`;
  }).join(', ');
  const cText = concs.map((c) => `C${c}`).join(', ');
  return `${formatTokShort(sc.input_tokens)} / ${hits.length > 1 ? `[${hitText}]` : hitText} · ${cText}`;
}

function buildScenarioIdForConc(sc, conc, groupIdx, hitOverride = null) {
  const tokSlug = formatTokShort(sc.input_tokens).toLowerCase();
  const hitVal = hitOverride != null ? Number(hitOverride) : normalizeScenarioPrefixRatios(sc)[0];
  const hitPct = Math.round((Number(hitVal) || 0) * 100);
  const hitSlug = hitPct > 0 ? `${hitPct}apc` : '0pct';
  return `sc_${groupIdx + 1}_${tokSlug}_${hitSlug}_c${conc}`;
}

function groupFlatScenarios(flatList) {
  // Pass 1: group same (input_tokens, output_tokens, prefix_hit_ratio) across concurrencies
  const pass1 = [];
  const byKey = new Map();
  for (const raw of (flatList || [])) {
    const inTok = Number(raw.input_tokens || 2048);
    const outTok = Number(raw.output_tokens || 256);
    const hits = normalizeScenarioPrefixRatios(raw);
    const concs = normalizeScenarioConcurrencies(raw);
    const hitKey = hits.map((h) => Math.round(h * 100)).join(',');
    const key = `${inTok}:${outTok}:${hitKey}`;
    if (byKey.has(key)) {
      const grp = byKey.get(key);
      concs.forEach((c) => {
        if (!grp.concurrencies.includes(c)) grp.concurrencies.push(c);
        hits.forEach((h) => {
          const pk = `${Math.round(h * 100)}:${c}`;
          if (raw.scenario_id) grp._orig_by_pair[pk] = { scenario_id: raw.scenario_id, title: raw.title || '' };
        });
      });
      grp.concurrencies.sort((a, b) => a - b);
      grp.concurrency = grp.concurrencies[0];
      if (raw.cold_jit_check) grp.cold_jit_check = true;
    } else {
      const origPair = {};
      if (hits.length === 1 && concs.length === 1 && raw.scenario_id) {
        origPair[`${Math.round(hits[0] * 100)}:${concs[0]}`] = { scenario_id: raw.scenario_id, title: raw.title || '' };
      }
      const grp = {
        scenario_id: raw.scenario_id || '',
        title: raw.title || '',
        input_tokens: inTok,
        output_tokens: outTok,
        prefix_hit_ratio: hits[0],
        prefix_hit_ratios: [...hits],
        concurrency: concs[0],
        concurrencies: [...concs],
        weight: Number(raw.weight || 1.0),
        cold_jit_check: Boolean(raw.cold_jit_check),
        ...(raw.num_requests ? { num_requests: Number(raw.num_requests) } : {}),
        ...(raw.arrival_rate_rps ? { arrival_rate_rps: Number(raw.arrival_rate_rps) } : {}),
        ignore_eos: raw.ignore_eos !== false,
        _orig_by_pair: origPair,
      };
      byKey.set(key, grp);
      pass1.push(grp);
    }
  }

  // Pass 2: losslessly merge groups with identical (input_tokens, output_tokens, cold_jit_check, concurrencies) across prefix_hit_ratios
  const merged = [];
  const byMergeKey = new Map();
  for (const grp of pass1) {
    const mKey = `${grp.input_tokens}:${grp.output_tokens}:${grp.cold_jit_check ? 1 : 0}:${grp.concurrencies.join(',')}`;
    if (byMergeKey.has(mKey)) {
      const tgt = byMergeKey.get(mKey);
      grp.prefix_hit_ratios.forEach((h) => {
        if (!tgt.prefix_hit_ratios.includes(h)) tgt.prefix_hit_ratios.push(h);
      });
      tgt.prefix_hit_ratios.sort((a, b) => a - b);
      tgt.prefix_hit_ratio = tgt.prefix_hit_ratios[0];
      Object.assign(tgt._orig_by_pair, grp._orig_by_pair || {});
    } else {
      byMergeKey.set(mKey, grp);
      merged.push(grp);
    }
  }
  return merged;
}

export function initSuiteForm(ctx, opts = {}) {
  const suites = ctx.data.evalithSuites || [];
  const mode = opts.mode || 'new';
  const returnToTask = Boolean(opts.returnToTask);
  const defTrace = {
    ttft_slo_ms: 5000, tpot_slo_ms: 40, min_median_user_tps: 0,
    num_sessions: 8, turns_per_session: 8, system_prompt_tokens: 2048,
    turn_delta_tokens: 1024, output_tokens: 128, compaction_turn: 5,
    fork_turn: 3, tool_pause_s: 0, max_concurrency: 8,
  };

  if (mode === 'edit' && opts.suiteId) {
    const existing = suites.find((s) => s.id === opts.suiteId && s.isCustom);
    if (existing) {
      return {
        editId: existing.id,
        returnToTask,
        suite_id: existing.id,
        name: existing.name || existing.id,
        description: existing.description || '',
        base_suite_id: existing.baseSuiteId || '',
        campaign_id: existing.campaignId || '',
        cold_jit_ratio_threshold: existing.coldJitRatioThreshold || 1.25,
        gates: JSON.parse(JSON.stringify(existing.gatesSpec || [])),
        scenarios: groupFlatScenarios(JSON.parse(JSON.stringify(existing.scenariosSpec || []))),
        enable_agent_trace: Boolean(existing.agentTrace),
        agent_trace: existing.agentTrace ? JSON.parse(JSON.stringify(existing.agentTrace)) : defTrace,
      };
    }
  }

  if (mode === 'clone' && opts.sourceSuiteId) {
    const src = suites.find((s) => s.id === opts.sourceSuiteId);
    if (src) {
      const slug = `custom_${src.id.replace(/^custom_/, '')}`.slice(0, 56);
      return {
        editId: 'new',
        returnToTask,
        suite_id: `${slug}_v1`,
        name: `${src.name || src.id} · 自定义派生`,
        description: src.description || `派生自 ${src.id}`,
        base_suite_id: src.id,
        campaign_id: ctx.ui.activeCampaignId || '',
        cold_jit_ratio_threshold: src.coldJitRatioThreshold || 1.25,
        gates: JSON.parse(JSON.stringify(src.gatesSpec || EVALITH_GATE_TEMPLATES.slice(0, 4))),
        scenarios: groupFlatScenarios(JSON.parse(JSON.stringify(src.scenariosSpec || []))),
        enable_agent_trace: Boolean(src.agentTrace),
        agent_trace: src.agentTrace ? JSON.parse(JSON.stringify(src.agentTrace)) : defTrace,
      };
    }
  }

  if (mode === 'from_campaign') {
    const camp = (ctx.data.campaigns || []).find((c) => c.id === (opts.campaignId || ctx.ui.activeCampaignId)) || (ctx.data.campaigns || [])[0];
    if (camp) {
      const ctxLen = Number(camp.target_context_len || camp.sizing_config?.max_context_len || 32768);
      const conc = Number(camp.target_concurrency || camp.sizing_config?.target_concurrency || 16);
      const avgOut = Number(camp.sizing_config?.avg_output_tokens || 512);
      const rawHitPct = camp.sizing_config?.prefix_cache_hit_rate ?? camp.sizing_config?.prefix_hit_ratio;
      let safeHit = 0.9;
      if (rawHitPct !== null && rawHitPct !== undefined && rawHitPct !== '') {
        const numHit = Number(rawHitPct);
        if (!Number.isNaN(numHit)) {
          safeHit = numHit > 1
            ? Math.min(0.95, Math.max(0, Number((numHit / 100).toFixed(2))))
            : Math.min(0.95, Math.max(0, numHit));
        }
      }
      const slugBase = (camp.weight_name || camp.name || 'project').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 28) || 'project';
      const ctxSlug = formatTokShort(ctxLen).toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '');
      const cleanSuiteId = `custom_${slugBase}_${ctxSlug}_c${conc}`.toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '');
      const gates = EVALITH_GATE_TEMPLATES.filter((g) => (ctxLen >= 32768 ? true : !g.kind.includes('long'))).map((g) => ({
        case_id: g.case_id, kind: g.kind, prompt: g.prompt, expected_substring: g.expected_substring,
        target_tokens: g.target_tokens, min_cached_tokens: g.min_cached_tokens, max_tokens: g.max_tokens,
      }));
      const midIn = Math.max(2048, Math.min(8192, Math.floor(ctxLen / 4)));
      const scenarios = groupFlatScenarios([
        { scenario_id: 'sc_mid_c1', title: `${formatTokShort(midIn)} / 0% / C1`, input_tokens: midIn, output_tokens: avgOut, prefix_hit_ratio: 0.0, concurrency: 1, weight: 1.0, cold_jit_check: false },
        { scenario_id: `sc_mid_c${conc}`, title: `${formatTokShort(midIn)} / 0% / C${conc}`, input_tokens: midIn, output_tokens: avgOut, prefix_hit_ratio: 0.0, concurrency: conc, weight: 1.5, cold_jit_check: true },
        { scenario_id: `sc_ctx_apc_c${Math.max(1, Math.min(4, conc))}`, title: `${formatTokShort(ctxLen)} / ${Math.round(safeHit * 100)}% APC / C${Math.max(1, Math.min(4, conc))}`, input_tokens: ctxLen, output_tokens: avgOut, prefix_hit_ratio: safeHit, concurrency: Math.max(1, Math.min(4, conc)), weight: 2.0, cold_jit_check: false },
      ]);
      return {
        editId: 'new',
        returnToTask,
        suite_id: cleanSuiteId,
        name: `${camp.name} 专属评测套件`,
        description: `按优化项目「${camp.name}」部署约束自动派生（上下文 ${formatTokShort(ctxLen)} · 并发 C=${conc}）。`,
        base_suite_id: '',
        campaign_id: camp.id,
        cold_jit_ratio_threshold: 1.25,
        gates,
        scenarios,
        enable_agent_trace: false,
        agent_trace: defTrace,
      };
    }
  }

  return {
    editId: 'new',
    returnToTask,
    suite_id: `custom_suite_${new Date().toISOString().slice(5, 10).replace('-', '')}`,
    name: '',
    description: '',
    base_suite_id: '',
    campaign_id: ctx.ui.activeCampaignId || '',
    cold_jit_ratio_threshold: 1.25,
    gates: EVALITH_GATE_TEMPLATES.slice(0, 4).map((g) => ({
      case_id: g.case_id, kind: g.kind, prompt: g.prompt, expected_substring: g.expected_substring,
      target_tokens: g.target_tokens, min_cached_tokens: g.min_cached_tokens, max_tokens: g.max_tokens,
    })),
    scenarios: groupFlatScenarios([
      { scenario_id: 'sc_2k_c1', title: '2K / 0% / C1', input_tokens: 2048, output_tokens: 256, prefix_hit_ratio: 0.0, concurrency: 1, weight: 1.0, cold_jit_check: false },
      { scenario_id: 'sc_8k_c8', title: '8K / 0% / C8', input_tokens: 8192, output_tokens: 512, prefix_hit_ratio: 0.0, concurrency: 8, weight: 1.5, cold_jit_check: true },
    ]),
    enable_agent_trace: false,
    agent_trace: defTrace,
  };
}

export function buildSuiteSpecPayload(f) {
  const expandedScenarios = [];
  const usedIds = new Set();
  (f.scenarios || []).forEach((s, grpIdx) => {
    const hits = normalizeScenarioPrefixRatios(s);
    const concs = normalizeScenarioConcurrencies(s);
    const single = hits.length === 1 && concs.length === 1;
    hits.forEach((hitVal) => {
      const hitPct = Math.round(hitVal * 100);
      concs.forEach((cVal) => {
        const pairKey = `${hitPct}:${cVal}`;
        const orig = (s._orig_by_pair || {})[pairKey] || (hits.length === 1 ? (s._orig_by_conc || {})[cVal] : null);
        let sid = (single && (s.scenario_id || '').trim())
          || (orig?.scenario_id || '').trim()
          || buildScenarioIdForConc(s, cVal, grpIdx, hitVal);
        if (usedIds.has(sid)) {
          let suffix = 2;
          while (usedIds.has(`${sid}_${suffix}`)) suffix += 1;
          sid = `${sid}_${suffix}`;
        }
        usedIds.add(sid);
        const title = (single && (s.title || '').trim())
          || (orig?.title || '').trim()
          || buildSuiteScenarioTitle(s, cVal, hitVal);
        expandedScenarios.push({
          scenario_id: sid,
          title,
          input_tokens: Number(s.input_tokens || 2048),
          output_tokens: Number(s.output_tokens || 256),
          prefix_hit_ratio: Number(hitVal),
          concurrency: Number(cVal),
          ...(s.num_requests ? { num_requests: Number(s.num_requests) } : {}),
          ...(s.arrival_rate_rps ? { arrival_rate_rps: Number(s.arrival_rate_rps) } : {}),
          weight: Number(s.weight || 1.0),
          cold_jit_check: Boolean(s.cold_jit_check),
          ignore_eos: s.ignore_eos !== false,
        });
      });
    });
  });

  return {
    suite_id: (f.suite_id || '').trim().toLowerCase(),
    name: (f.name || f.suite_id || '').trim(),
    description: (f.description || '').trim(),
    base_suite_id: f.base_suite_id || '',
    campaign_id: f.campaign_id || '',
    cold_jit_ratio_threshold: Number(f.cold_jit_ratio_threshold || 1.25),
    gates: (f.gates || []).map((g) => ({
      case_id: g.case_id,
      kind: g.kind,
      target_tokens: Number(g.target_tokens || 0),
      max_tokens: Number(g.max_tokens || 256),
      min_cached_tokens: Number(g.min_cached_tokens || 0),
      expected_substring: g.expected_substring || '',
      prompt: g.prompt || '',
    })),
    scenarios: expandedScenarios,
    agent_trace: f.enable_agent_trace ? {
      ttft_slo_ms: Number(f.agent_trace?.ttft_slo_ms || 5000),
      tpot_slo_ms: Number(f.agent_trace?.tpot_slo_ms || 40),
      min_median_user_tps: Number(f.agent_trace?.min_median_user_tps || 0),
      num_sessions: Number(f.agent_trace?.num_sessions || 8),
      turns_per_session: Number(f.agent_trace?.turns_per_session || 8),
      system_prompt_tokens: Number(f.agent_trace?.system_prompt_tokens || 2048),
      turn_delta_tokens: Number(f.agent_trace?.turn_delta_tokens || 1024),
      output_tokens: Number(f.agent_trace?.output_tokens || 128),
      compaction_turn: f.agent_trace?.compaction_turn ? Number(f.agent_trace.compaction_turn) : null,
      fork_turn: f.agent_trace?.fork_turn ? Number(f.agent_trace.fork_turn) : null,
      tool_pause_s: Number(f.agent_trace?.tool_pause_s || 0),
      max_concurrency: Number(f.agent_trace?.max_concurrency || 8),
    } : null,
  };
}

function renderSuitesTab(ctx) {
  const suites = ctx.data.evalithSuites || [];
  const customSuites = suites.filter((s) => s.isCustom);
  const builtinSuites = suites.filter((s) => !s.isCustom);
  const activeCamp = (ctx.data.campaigns || []).find((c) => c.id === ctx.ui.activeCampaignId) || (ctx.data.campaigns || [])[0];

  const renderSuiteCard = (s) => {
    const scList = s.scenariosSpec || [];
    const maxIn = scList.reduce((acc, x) => Math.max(acc, Number(x.input_tokens || 0)), 0);
    const maxC = scList.reduce((acc, x) => Math.max(acc, Number(x.concurrency || 0)), 0);
    const hasApc = scList.some((x) => Number(x.prefix_hit_ratio || 0) > 0);
    return `
      <div class="eng-soft-block flex-col" style="gap:10px;justify-content:space-between;">
        <div>
          <div class="flex-between" style="gap:8px;align-items:flex-start;">
            <div>
              <div class="flex-row flex-wrap" style="gap:6px;">
                <button type="button" class="cell-primary-link font-mono fw-600" data-open-suite-detail="${escapeHtml(s.id)}">${escapeHtml(s.id)}</button>
                ${s.isCustom ? statusTag('自定义', 'info', false) : neutralTag('内置只读')}
                ${s.agentTrace ? statusTag('Agent 轨迹', 'success', false) : ''}
              </div>
              <div style="font-size:12.5px;font-weight:600;color:var(--c-ink-2);margin-top:3px;">${escapeHtml(s.name || s.id)}</div>
            </div>
          </div>
          <div class="text-xs text-muted" style="margin-top:6px;line-height:1.5;">${escapeHtml(s.description || '无描述')}</div>
          <div class="flex-row font-mono" style="gap:6px;flex-wrap:wrap;margin-top:8px;">
            ${neutralTag(`${Array.isArray(s.gates) ? s.gates.length : (s.gates || 0)} 门控`)}
            ${neutralTag(`${Array.isArray(s.scenarios) ? s.scenarios.length : (s.scenarios || 0)} 场景`)}
            ${maxIn ? neutralTag(`${formatTokShort(maxIn)}${maxC ? ` / C=${maxC}` : ''}${hasApc ? ' / APC' : ''}`) : ''}
          </div>
        </div>
        <div class="flex-row" style="gap:6px;flex-wrap:wrap;border-top:1px solid var(--c-border-light);padding-top:8px;">
          <button type="button" class="btn btn-sm" data-use-suite-for-task="${escapeHtml(s.id)}">${icon('play', 12)} 用于任务</button>
          ${s.isCustom
            ? `<button type="button" class="btn btn-sm" data-open-suite-form="edit" data-suite-id="${escapeHtml(s.id)}">编辑</button>`
            : `<button type="button" class="btn btn-sm" data-open-suite-form="clone" data-suite-source="${escapeHtml(s.id)}">派生副本</button>`}
          ${s.isCustom ? renderRowMoreMenu({
            menuId: `suite:${s.id}`,
            openMenuId: ctx.ui.openRowMenuId,
            items: [
              { label: '派生新副本', attrs: `data-open-suite-form="clone" data-suite-source="${escapeHtml(s.id)}"` },
              { label: '查看完整 JSON 规格', attrs: `data-open-suite-detail="${escapeHtml(s.id)}"` },
              { label: '删除自定义套件', danger: true, attrs: `data-confirm-delete="suite:${escapeHtml(s.id)}" data-delete-label="${escapeHtml(s.id)}"` },
            ],
          }) : `<button type="button" class="btn btn-sm" data-open-suite-detail="${escapeHtml(s.id)}">只读规格</button>`}
        </div>
      </div>
    `;
  };

  return `
    <div class="page-body flex-col" style="gap:14px;padding-top:10px;">
      <div class="eng-section" style="margin:0;">
        <div class="eng-section-head">
          <div>
            <h3 style="font-size:14.5px;font-weight:600;margin:0;color:var(--c-ink);">自定义评测套件（<span class="font-mono">${customSuites.length}</span> 套）</h3>
            <div class="text-xs text-muted" style="margin-top:2px;">内置套件强制只读防改考卷；自定义套件由内置模板或优化项目派生</div>
          </div>
          <div class="flex-row" style="gap:8px;flex-wrap:wrap;">
            ${activeCamp ? `<button type="button" class="btn btn-sm" data-open-suite-form="from_campaign" data-suite-campaign="${escapeHtml(activeCamp.id)}">${icon('sparkles', 13)} 按当前项目派生</button>` : ''}
          </div>
        </div>
        <div class="eng-section-body">
          ${customSuites.length === 0 ? emptyState({
            iconName: 'checkCircle',
            title: '暂无自定义评测套件（0）',
            description: '可点击右上角「新建评测套件」或从下方内置套件点击「派生副本」定制专属压测工况。',
          }) : `
            <div class="choice-grid-3" style="align-items:stretch;">
              ${customSuites.map(renderSuiteCard).join('')}
            </div>
          `}
        </div>
      </div>

      <div class="eng-section" style="margin:0;">
        <div class="eng-section-head">
          <div>
            <h3 style="font-size:14.5px;font-weight:600;margin:0;color:var(--c-ink);">Evalith 内置标准套件（<span class="font-mono">${builtinSuites.length}</span> 套 · 只读）</h3>
            <div class="text-xs text-muted" style="margin-top:2px;">自省提取自本地 Evalith 代码树 <code>src/evalith/builtin_suites/*.json</code></div>
          </div>
          <button type="button" class="btn btn-sm" ${ctx.ui.busyKey === 'catalog:evalith' ? 'disabled' : ''} data-refresh-local-catalog="evalith">${icon('refresh', 13)} 重新检测本地套件</button>
        </div>
        <div class="eng-section-body">
          ${builtinSuites.length === 0 ? emptyState({
            title: '尚未检测到本地 Evalith 内置套件',
            description: '请在「组件与环境」导入本地 Evalith 代码包后重新检测。',
            actionHtml: `<button type="button" class="btn" data-nav="components">前往「组件与环境」</button>`,
          }) : `
            <div class="choice-grid-3" style="align-items:stretch;">
              ${builtinSuites.map(renderSuiteCard).join('')}
            </div>
          `}
        </div>
      </div>
    </div>
  `;
}

function renderSuiteFormSubpage(ctx) {
  const f = ctx.ui.suiteForm || initSuiteForm(ctx, { mode: 'new' });
  ctx.ui.suiteForm = f;
  const isEdit = f.editId && f.editId !== 'new';
  const builtinSuites = (ctx.data.evalithSuites || []).filter((s) => !s.isCustom);
  const campaigns = ctx.data.campaigns || [];
  const activeGateMap = new Map((f.gates || []).map((g) => [g.case_id, g]));
  const builtinGateIds = new Set(EVALITH_GATE_TEMPLATES.map((t) => t.case_id));
  const customGates = (f.gates || [])
    .map((g, idx) => ({ g, idx }))
    .filter(({ g }) => !builtinGateIds.has(g.case_id));

  const payload = buildSuiteSpecPayload(f);
  const evalithJsonObj = {
    suite_id: payload.suite_id || 'custom_suite',
    description: payload.description || payload.name,
    cold_jit_ratio_threshold: payload.cold_jit_ratio_threshold,
    gates: payload.gates,
    scenarios: payload.scenarios,
    ...(payload.agent_trace ? { agent_trace: payload.agent_trace } : {}),
  };
  const jsonPreview = JSON.stringify(evalithJsonObj, null, 2);
  const maxIn = (payload.scenarios || []).reduce((acc, s) => Math.max(acc, Number(s.input_tokens || 0)), 0);
  const maxC = (payload.scenarios || []).reduce((acc, s) => Math.max(acc, Number(s.concurrency || 0)), 0);

  return `
    <div class="page-body">
      ${renderSubpageHeader({
        backLabel: `返回${f.returnToTask ? '新建任务' : '评测套件'}`,
        backAttr: 'task-view',
        backVal: f.returnToTask ? 'create' : 'suites',
        title: isEdit ? `编辑自定义评测套件 · ${f.suite_id}` : '新建自定义评测套件',
      })}

      <div style="display:grid;grid-template-columns:minmax(0,1.65fr) minmax(300px,0.95fr);gap:18px;align-items:start;">
        <div class="flex-col" style="gap:16px;">
          <div class="eng-section" style="margin:0;">
            <div class="eng-section-head">
              <div class="form-section-title"><span class="form-section-num">1</span> 套件标识与派生模板</div>
            </div>
            <div class="eng-section-body flex-col" style="gap:14px;">
              ${!isEdit ? `
                <div class="field-group">
                  <label class="field-label">一键派生起稿模板</label>
                  <div class="choice-pills">
                    ${campaigns.slice(0, 3).map((c) => `
                      <button type="button" class="choice-pill" data-suite-template="campaign:${escapeHtml(c.id)}">★ 按项目：${escapeHtml(c.name)}</button>
                    `).join('')}
                    ${builtinSuites.map((b) => `
                      <button type="button" class="choice-pill font-mono ${f.base_suite_id === b.id ? 'is-selected' : ''}" data-suite-template="clone:${escapeHtml(b.id)}">派生自 ${escapeHtml(b.id)}</button>
                    `).join('')}
                  </div>
                </div>
              ` : ''}

              <div class="form-grid-2">
                <div class="field-group">
                  <label class="field-label">套件 ID（英文标识）*</label>
                  <input class="input-field font-mono" type="text" value="${escapeHtml(f.suite_id || '')}" ${isEdit ? 'readonly' : ''} data-focus-key="suite:id" data-suite-field="suite_id" />
                </div>
                <div class="field-group">
                  <label class="field-label">展示名称 *</label>
                  <input class="input-field" type="text" value="${escapeHtml(f.name || '')}" placeholder="如：单卡 5090 64K 焱融外置 KV 压测" data-focus-key="suite:name" data-suite-field="name" />
                </div>
                <div class="field-group" style="grid-column:span 2;">
                  <label class="field-label">工况说明</label>
                  <input class="input-field" type="text" value="${escapeHtml(f.description || '')}" data-focus-key="suite:desc" data-suite-field="description" />
                </div>
              </div>

              <div class="field-group">
                <label class="field-label">冷启动 JIT 抖动容忍阈值 (cold_jit_ratio_threshold)</label>
                ${renderChoicePills({
                  value: String(f.cold_jit_ratio_threshold),
                  actionAttr: 'suite-pick',
                  actionPrefix: 'cold_jit_ratio_threshold:',
                  options: [1.15, 1.25, 1.35, 1.5].map((v) => ({ value: String(v), label: `${v}x${v === 1.25 ? '（默认）' : ''}` })),
                })}
              </div>
            </div>
          </div>

          <div class="eng-section" style="margin:0;">
            <div class="eng-section-head">
              <div class="form-section-title"><span class="form-section-num">2</span> 正确性门控（Fail-Stop Gates · 已选 ${(f.gates || []).length} 项）</div>
            </div>
            <div class="eng-section-body flex-col" style="gap:10px;">
              <div class="choice-grid-2">
                ${EVALITH_GATE_TEMPLATES.map((tpl) => {
                  const cur = activeGateMap.get(tpl.case_id);
                  const active = Boolean(cur);
                  return `
                    <div class="choice-card ${active ? 'is-selected' : ''}" style="cursor:default;display:flex;flex-direction:column;gap:6px;">
                      <button type="button" style="all:unset;cursor:pointer;display:block;width:100%;" data-suite-toggle-gate="${escapeHtml(tpl.case_id)}">
                        <div class="flex-between" style="gap:6px;">
                          <span class="choice-card-title">${active ? '✓ ' : ''}${escapeHtml(tpl.label)}</span>
                          <span class="font-mono text-xs text-subtle">${escapeHtml(tpl.kind)}</span>
                        </div>
                        <div class="choice-card-desc">${escapeHtml(tpl.desc)}</div>
                      </button>
                      ${active && tpl.target_tokens > 0 ? `
                        <div class="flex-row" style="gap:8px;margin-top:2px;padding-top:6px;border-top:1px dashed var(--c-border-light);">
                          <label class="text-xs text-muted">目标 Tokens
                            <input class="input-field font-mono" style="width:84px;padding:3px 6px;font-size:11.5px;margin-left:4px;" type="number" min="512" step="512" value="${Number(cur.target_tokens || tpl.target_tokens)}" data-suite-gate-field="${escapeHtml(tpl.case_id)}:target_tokens" />
                          </label>
                          ${tpl.min_cached_tokens > 0 ? `
                            <label class="text-xs text-muted">最小缓存命中
                              <input class="input-field font-mono" style="width:84px;padding:3px 6px;font-size:11.5px;margin-left:4px;" type="number" min="0" step="512" value="${Number(cur.min_cached_tokens || tpl.min_cached_tokens)}" data-suite-gate-field="${escapeHtml(tpl.case_id)}:min_cached_tokens" />
                            </label>
                          ` : ''}
                        </div>
                      ` : ''}
                    </div>
                  `;
                }).join('')}
              </div>

              <div style="border-top:1px solid var(--c-border-light);padding-top:12px;margin-top:4px;display:flex;flex-direction:column;gap:10px;">
                <div class="flex-between" style="gap:8px;flex-wrap:wrap;">
                  <div class="text-xs fw-600">自定义新增门控（${customGates.length} 项）</div>
                  <div class="choice-pills choice-pills-sm">
                    <button type="button" class="choice-pill" data-suite-add-gate="greedy_exact">+ Prompt 确定性</button>
                    <button type="button" class="choice-pill" data-suite-add-gate="needle_long_cold">+ 长文本冷捞针</button>
                    <button type="button" class="choice-pill" data-suite-add-gate="needle_long_warm_apc">+ 长文本热 APC</button>
                    <button type="button" class="choice-pill" data-suite-add-gate="misaligned_concurrent_apc">+ 错位并发 APC</button>
                  </div>
                </div>
                ${customGates.map(({ g, idx }) => {
                  const isPromptKind = g.kind === 'greedy_exact';
                  const isWarmKind = g.kind === 'needle_repeated_warm_apc' || g.kind === 'needle_long_warm_apc' || g.kind === 'misaligned_concurrent_apc';
                  return `
                    <div class="eng-soft-block flex-col" style="gap:8px;">
                      <div class="flex-between" style="gap:8px;">
                        <input class="input-field font-mono" style="max-width:220px;height:32px;font-size:12px;" type="text" value="${escapeHtml(g.case_id || '')}" placeholder="case_id" data-suite-cgate-field="${idx}:case_id" />
                        <button type="button" class="btn btn-sm btn-danger-soft" data-suite-remove-gate="${idx}">移除</button>
                      </div>
                      ${isPromptKind ? `
                        <textarea class="textarea-field" rows="2" placeholder="temperature=0 确定性测试 Prompt…" data-suite-cgate-field="${idx}:prompt">${escapeHtml(g.prompt || '')}</textarea>
                      ` : ''}
                      <div class="flex-row" style="gap:10px;flex-wrap:wrap;align-items:flex-end;">
                        <label class="text-xs text-muted" style="flex:1;min-width:160px;">期望输出子串 (expected_substring) *
                          <input class="input-field font-mono" style="height:32px;font-size:12px;margin-top:3px;" type="text" value="${escapeHtml(g.expected_substring || '')}" data-suite-cgate-field="${idx}:expected_substring" />
                        </label>
                        ${!isPromptKind ? `
                          <label class="text-xs text-muted">target_tokens
                            <input class="input-field font-mono" style="width:90px;height:32px;font-size:12px;margin-top:3px;" type="number" min="512" step="512" value="${Number(g.target_tokens || 32768)}" data-suite-cgate-field="${idx}:target_tokens" />
                          </label>
                        ` : ''}
                        ${isWarmKind ? `
                          <label class="text-xs text-muted">min_cached
                            <input class="input-field font-mono" style="width:90px;height:32px;font-size:12px;margin-top:3px;" type="number" min="0" step="512" value="${Number(g.min_cached_tokens || 2048)}" data-suite-cgate-field="${idx}:min_cached_tokens" />
                          </label>
                        ` : ''}
                      </div>
                    </div>
                  `;
                }).join('')}
              </div>
            </div>
          </div>

          <div class="eng-section" style="margin:0;">
            <div class="eng-section-head">
              <div class="form-section-title">
                <span class="form-section-num">3</span> 性能压测场景矩阵（<span class="font-mono">${(f.scenarios || []).length}</span> 组 · 共 <span class="font-mono">${(payload.scenarios || []).length}</span> 个场景）
              </div>
              <span class="form-section-sub">每组锁定输入长度，concurrency 与 prefix_hit_ratio 均支持多选自动展开为笛卡尔积评测场景</span>
            </div>
            <div class="eng-section-body flex-col" style="gap:12px;">
              <div class="flex-row flex-wrap" style="gap:6px;align-items:center;">
                <span class="text-xs text-muted" style="flex-shrink:0;">添加输入长度：</span>
                <div class="choice-pills choice-pills-sm">
                  ${SCENARIO_QUICK_PRESETS.map((p) => `
                    <button type="button" class="choice-pill font-mono" data-suite-add-scenario="${escapeHtml(p.id)}">${escapeHtml(p.label)}</button>
                  `).join('')}
                </div>
              </div>

              ${(f.scenarios || []).map((sc, idx) => {
                const hits = normalizeScenarioPrefixRatios(sc);
                const concs = normalizeScenarioConcurrencies(sc);
                const totalCombos = hits.length * concs.length;
                const isMulti = totalCombos > 1;
                const tokSlug = formatTokShort(sc.input_tokens).toLowerCase();
                const hitSlugs = hits.map((h) => {
                  const p = Math.round(h * 100);
                  return p > 0 ? `${p}apc` : '0pct';
                });
                const hitSlugPreview = hitSlugs.length > 1 ? `{${hitSlugs.join(',')}}` : hitSlugs[0];
                const concSlugPreview = concs.length > 1 ? `{${concs.join(',')}}` : String(concs[0]);
                const idPreview = `sc_${idx + 1}_${tokSlug}_${hitSlugPreview}_c${concSlugPreview}`;
                const comboBadgeText = hits.length > 1 && concs.length > 1
                  ? `${hits.length} 命中率 × ${concs.length} 并发 = ${totalCombos} 场景`
                  : (hits.length > 1 ? `× ${hits.length} 个命中率场景` : `× ${concs.length} 个并发场景`);
                const baseHitOptions = [[0, '0% 冷'], [0.5, '50%'], [0.75, '75%'], [0.9, '90% APC']];
                const extraHits = hits.filter((h) => !baseHitOptions.some(([r]) => Math.abs(r - h) < 0.001));
                const allHitOptions = [
                  ...baseHitOptions,
                  ...extraHits.map((h) => [h, `${Math.round(h * 100)}%${h > 0 ? ' APC' : ''}`]),
                ].sort((a, b) => a[0] - b[0]);
                return `
                  <div class="eng-soft-block flex-col" style="gap:9px;">
                    <div class="flex-between flex-wrap" style="gap:8px;">
                      <div class="flex-row flex-wrap" style="gap:8px;flex:1;align-items:center;min-width:0;">
                        <span class="font-mono text-xs text-subtle">#${idx + 1}</span>
                        ${isMulti ? `
                          <strong class="text-xs font-mono">${escapeHtml(buildScenarioGroupSummaryTitle(sc))}</strong>
                          ${statusTag(comboBadgeText, 'info', false)}
                          <span class="font-mono text-xs text-subtle truncate" title="${escapeHtml(idPreview)}">${escapeHtml(idPreview)}</span>
                        ` : `
                          <input class="input-field" style="max-width:220px;height:32px;font-size:12.5px;" type="text" value="${escapeHtml(sc.title || buildSuiteScenarioTitle(sc, concs[0], hits[0]))}" data-suite-sc-field="${idx}:title" />
                          <input class="input-field font-mono" style="max-width:170px;height:32px;font-size:11.5px;" type="text" value="${escapeHtml(sc.scenario_id || buildScenarioIdForConc(sc, concs[0], idx, hits[0]))}" data-suite-sc-field="${idx}:scenario_id" />
                        `}
                      </div>
                      <div class="flex-row" style="gap:6px;">
                        <button type="button" class="btn btn-sm" data-suite-sc-dup="${idx}" title="复制当前工况组">复制</button>
                        <button type="button" class="btn btn-sm btn-danger-soft" data-suite-remove-scenario="${idx}">移除</button>
                      </div>
                    </div>
                    <div class="form-grid-2" style="gap:12px;">
                      <div>
                        <div class="flex-between" style="margin-bottom:4px;gap:6px;">
                          <span class="text-xs text-muted">input_tokens</span>
                          <label class="flex-row text-xs text-subtle" style="gap:4px;align-items:center;">
                            <span>自定义</span>
                            <input class="input-field font-mono" style="width:76px;height:22px;padding:0 6px;font-size:11px;text-align:right;" type="number" min="1" value="${Number(sc.input_tokens || 2048)}" data-focus-key="suite:sc-in:${idx}" data-suite-sc-field="${idx}:input_tokens" />
                          </label>
                        </div>
                        <div class="choice-pills choice-pills-sm">
                          ${SUITE_INPUT_LENGTHS.map((v) => `
                            <button type="button" class="choice-pill font-mono ${Number(sc.input_tokens) === v ? 'is-selected' : ''}" data-suite-sc-pick="${idx}:input_tokens:${v}">${formatTokShort(v)}</button>
                          `).join('')}
                        </div>
                      </div>
                      <div>
                        <div class="flex-between" style="margin-bottom:4px;gap:6px;">
                          <span class="text-xs text-muted">concurrency（可多选 · 已选 <strong class="font-mono">${concs.length}</strong> 个）</span>
                          <button type="button" class="choice-pill font-mono" style="height:22px;padding:0 7px;font-size:10.5px;" data-suite-sc-set-concs="${idx}:1,4,8,16" title="一键勾选 C=1,4,8,16 四个常用并发">常用 C1/4/8/16</button>
                        </div>
                        <div class="choice-pills choice-pills-sm">
                          ${[1, 2, 4, 8, 16, 32, 64].map((c) => {
                            const picked = concs.includes(c);
                            return `
                              <button type="button" class="choice-pill font-mono ${picked ? 'is-selected' : ''}" aria-pressed="${picked}" data-suite-sc-toggle-conc="${idx}:${c}">${picked ? '✓ ' : ''}C=${c}</button>
                            `;
                          }).join('')}
                        </div>
                      </div>
                    </div>
                    <div class="flex-between flex-wrap" style="gap:8px;align-items:flex-end;">
                      <div>
                        <div class="flex-row" style="margin-bottom:4px;gap:8px;align-items:center;">
                          <span class="text-xs text-muted">prefix_hit_ratio（可多选 · 已选 <strong class="font-mono">${hits.length}</strong> 个）</span>
                          <button type="button" class="choice-pill font-mono" style="height:22px;padding:0 7px;font-size:10.5px;" data-suite-sc-set-hits="${idx}:0,0.9" title="一键勾选 0% 冷启动 + 90% APC 热命中对比">冷热 0%/90%</button>
                        </div>
                        <div class="choice-pills choice-pills-sm">
                          ${allHitOptions.map(([r, l]) => {
                            const picked = hits.some((h) => Math.abs(h - r) < 0.001);
                            return `
                              <button type="button" class="choice-pill ${picked ? 'is-selected' : ''}" aria-pressed="${picked}" data-suite-sc-toggle-hit="${idx}:${r}">${picked ? '✓ ' : ''}${l}</button>
                            `;
                          }).join('')}
                        </div>
                      </div>
                      <div class="flex-row" style="gap:8px;align-items:center;">
                        <span class="text-xs text-muted">输出 Tokens:</span>
                        <input class="input-field font-mono" style="width:72px;height:30px;font-size:12px;" type="number" min="1" value="${Number(sc.output_tokens || 256)}" data-suite-sc-field="${idx}:output_tokens" />
                        <button type="button" class="choice-pill ${sc.cold_jit_check ? 'is-selected' : ''}" style="height:30px;font-size:11px;" data-suite-sc-pick="${idx}:cold_jit_check:${sc.cold_jit_check ? '0' : '1'}">${sc.cold_jit_check ? '✓ ' : ''}JIT 校验</button>
                      </div>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          </div>

          <div class="eng-section" style="margin:0;">
            <div class="eng-section-head">
              <div class="form-section-title"><span class="form-section-num">4</span> 多轮编码 Agent 轨迹 SLO（可选）</div>
              <button type="button" class="choice-pill ${f.enable_agent_trace ? 'is-selected' : ''}" data-suite-toggle-agent-trace="1">${f.enable_agent_trace ? '✓ 已启用 Agent 轨迹回放' : '点击开启'}</button>
            </div>
            ${f.enable_agent_trace ? `
              <div class="eng-section-body form-grid-2" style="gap:10px;">
                <div class="field-group">
                  <label class="field-label">TTFT SLO 上限 (ms)</label>
                  <input class="input-field font-mono" type="number" value="${Number(f.agent_trace?.ttft_slo_ms || 5000)}" data-suite-at-field="ttft_slo_ms" />
                </div>
                <div class="field-group">
                  <label class="field-label">TPOT SLO 上限 (ms)</label>
                  <input class="input-field font-mono" type="number" value="${Number(f.agent_trace?.tpot_slo_ms || 40)}" data-suite-at-field="tpot_slo_ms" />
                </div>
                <div class="field-group">
                  <label class="field-label">并发会话数 (num_sessions)</label>
                  <input class="input-field font-mono" type="number" value="${Number(f.agent_trace?.num_sessions || 8)}" data-suite-at-field="num_sessions" />
                </div>
                <div class="field-group">
                  <label class="field-label">每会话轮数 (turns_per_session)</label>
                  <input class="input-field font-mono" type="number" value="${Number(f.agent_trace?.turns_per_session || 8)}" data-suite-at-field="turns_per_session" />
                </div>
              </div>
            ` : ''}
          </div>
        </div>

        <div class="eng-section" style="margin:0;position:sticky;top:16px;">
          <div class="eng-section-head"><strong class="text-xs">SuiteSpec 规格核对与 JSON 预览</strong></div>
          <div class="eng-section-body flex-col" style="gap:12px;">
            ${kvGrid([
              { key: '正确性门控', val: `${(f.gates || []).length} 项`, mono: true },
              { key: '压测场景', val: `${(payload.scenarios || []).length} 个`, mono: true },
              { key: '最高上下文', val: maxIn ? formatTokShort(maxIn) : '—', mono: true },
              { key: '最高并发', val: maxC ? `C=${maxC}` : '—', mono: true },
            ], 2)}
            <div class="card-l3 text-xs text-muted">启用新自定义套件后，请先使用同一套件采集一次初始基线收据，确保回归验证 100% 同口径。</div>
            <details open>
              <summary class="text-xs fw-600" style="cursor:pointer;">标准 Evalith SuiteSpec JSON</summary>
              <div style="margin-top:8px;">
                <pre class="code-block font-mono" style="max-height:240px;overflow:auto;font-size:11px;margin:0;padding:8px;">${escapeHtml(jsonPreview)}</pre>
              </div>
            </details>
          </div>
        </div>
      </div>

      ${renderSubpageFooter({
        primaryHtml: `<button type="button" class="btn btn-primary" data-submit-suite="save">${icon('check', 14)} ${isEdit ? '保存套件修改' : '保存评测套件'}</button>`,
        secondaryHtml: `<button type="button" class="btn" data-submit-suite="save_and_task">保存并用于新建任务</button>`,
        cancelAttr: 'task-view',
        cancelVal: f.returnToTask ? 'create' : 'suites',
      })}
    </div>
  `;
}

export const TASK_SUBPAGE_VIEWS = new Set([
  'task-detail',
  'create',
  'campaign-form',
  'competitor-form',
  'round-form',
  'suite-form',
  'sandbox-form',
  'day0-prompt',
  'day0-retry',
]);

export function renderTasks(ctx) {
  const activeView = ctx.ui.taskView || 'campaigns';
  const isFullSubpage = TASK_SUBPAGE_VIEWS.has(activeView);
  return `
    ${isFullSubpage ? '' : renderTaskSubnav(ctx, activeView)}
    ${activeView === 'task-detail'
      ? `<div class="page-body">${renderTaskWorkspace(ctx)}</div>`
      : activeView === 'create'
        ? renderTaskCreateSubpage(ctx)
        : activeView === 'campaign-form'
          ? renderCampaignFormSubpage(ctx)
          : activeView === 'competitor-form'
            ? renderCompetitorFormSubpage(ctx)
            : activeView === 'round-form'
              ? renderRoundFormSubpage(ctx)
              : activeView === 'suite-form'
                ? renderSuiteFormSubpage(ctx)
                : activeView === 'sandbox-form'
                  ? renderSandboxFormSubpage(ctx)
                  : activeView === 'day0-prompt'
                    ? renderDay0PromptSubpage(ctx)
                    : activeView === 'day0-retry'
                      ? renderDay0RetrySubpage(ctx)
                      : activeView === 'suites'
                        ? renderSuitesTab(ctx)
                        : activeView === 'tasks'
                          ? renderTaskQueue(ctx)
                          : activeView === 'sandboxes'
                            ? renderSandboxesTab(ctx)
                            : renderCampaignOverview(ctx)}
  `;
}

export { MODE_CARDS, EXT_CACHE_LABELS, EVALITH_GATE_TEMPLATES, SCENARIO_QUICK_PRESETS };
