// 优化项目与任务中心 — 流程可视化 + 目标与部署约束 + 硬件物理极限(Roofline) + 外部测试报告/竞品对标 + 多轮迭代
import { icon } from '../components/icons.js';
import {
  emptyState,
  escapeHtml,
  fmtDate,
  fmtNum,
  neutralTag,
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
  reverted_dead_end: ['无效 · 已回滚', 'error'],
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
    : ['锁定本地代码', '能力预检', '自动首次部署/冷启沙箱', 'Evalith 门控与压测', '回写项目与基线'];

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

function getMachineProbe(m) {
  return m?.last_probe || m?.lastProbe || null;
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
          <span class="text-xs" style="font-weight:600;color:var(--c-ink);">${escapeHtml(machine.name)} 硬件配置</span>
          ${probe
            ? `<span class="text-xs font-mono text-muted">${gpus.length}× ${escapeHtml(firstGpu?.name || machine.backend)} · ${vramGb ? `${vramGb}GB/卡` : ''} · ${probe.cpuCount || '—'}核 · ${probe.memTotalGiB ? `${probe.memTotalGiB}GiB RAM` : ''} · 驱动 ${escapeHtml(probe.driverVersion || '—')}</span>`
            : `<span class="text-xs text-muted">尚未检测，点击右侧实时拉取</span>`}
        </div>
        <button type="button" class="btn btn-sm ${probe ? '' : 'btn-primary'}" data-probe-machine="${escapeHtml(machine.id)}" ${isProbing ? 'disabled' : ''}>
          ${icon('refresh', 12)} ${isProbing ? '检测中…' : '检测硬件'}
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
                <div class="flex-between">
                  <span style="font-weight:600;color:var(--c-ink);">GPU ${g.index}</span>
                  <span style="color:${isFree ? 'var(--c-success-ink)' : 'var(--c-warning-ink)'};">${isFree ? '空闲' : `${usedGb.toFixed(0)}G`}</span>
                </div>
                <div class="eng-budget-track" style="height:4px;">
                  <div class="eng-budget-seg" style="width:${pct}%;background:${isFree ? 'var(--c-success)' : 'var(--c-warning)'};"></div>
                </div>
                <div class="text-subtle" style="font-size:10px;">${usedGb.toFixed(1)}/${totGb.toFixed(0)}G${g.tempC != null ? ` · ${g.tempC}°C` : ''}</div>
              </div>
            `;
          }).join('')}
        </div>
      ` : ''}

      ${overTotal ? `<div class="text-xs" style="color:var(--c-error-ink);font-weight:600;">⚠ 所选部署卡数 (${targetGpuCount}) 超出该机器物理总卡数 (${gpus.length} 卡)，请调小。</div>` : ''}
      ${overFree ? `<div class="text-xs" style="color:var(--c-warning-ink);">提示：当前空闲 GPU 为 ${freeGpus.length} 张（所选 ${targetGpuCount} 卡），执行前请确认释放占用卡。</div>` : ''}
    </div>
  `;
}

function renderEvolutionTrendSvg(rounds, roofline, competitors) {
  const dec = roofline?.decodeRoofline || {};
  const ceiling = dec.practicalTpotMs ? Number(dec.practicalTpotMs) : null;
  const compWithTpot = (competitors || []).find((c) => c.tpot_ms != null && Number(c.tpot_ms) > 0);
  const compVal = compWithTpot ? Number(compWithTpot.tpot_ms) : null;

  const pts = (rounds || [])
    .map((r) => ({ no: r.round_no, title: r.title, val: r.metrics_snapshot?.tpotMs }))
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
            <text x="${padL - 6}" y="${(y + 3).toFixed(1)}" text-anchor="end" font-size="10" fill="var(--c-ink-3)" font-family="var(--f-mono)">${v.toFixed(0)}</text>`;
  }).join('');

  const ceilLine = ceiling ? (() => {
    const y = yOf(ceiling);
    return `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="var(--c-success)" stroke-width="1.5" stroke-dasharray="5 4" />
            <text x="${W - padR}" y="${(y - 4).toFixed(1)}" text-anchor="end" font-size="10" fill="var(--c-success-ink)" font-family="var(--f-mono)">实用极限 ${ceiling}ms</text>`;
  })() : '';

  const compLine = compVal ? (() => {
    const y = yOf(compVal);
    return `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="var(--c-warning)" stroke-width="1.5" stroke-dasharray="4 4" />
            <text x="${W - padR}" y="${(y - 4).toFixed(1)}" text-anchor="end" font-size="10" fill="var(--c-warning-ink)" font-family="var(--f-mono)">${escapeHtml(compWithTpot.engine || '对标')} ${compVal}ms</text>`;
  })() : '';

  let pathHtml = '';
  let dotsHtml = '';
  if (pts.length > 0) {
    const coords = pts.map((p, idx) => {
      const x = pts.length === 1 ? padL + plotW * 0.35 : padL + (idx / (pts.length - 1)) * plotW;
      const y = yOf(Number(p.val));
      return { ...p, x, y };
    });
    if (coords.length > 1) {
      const d = coords.map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
      pathHtml = `<path d="${d}" fill="none" stroke="var(--c-primary)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />`;
    }
    dotsHtml = coords.map((c) => `
      <circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="4" fill="var(--c-surface)" stroke="var(--c-primary)" stroke-width="2.2" />
      <text x="${c.x.toFixed(1)}" y="${(c.y - 8).toFixed(1)}" text-anchor="middle" font-size="10.5" font-weight="600" fill="var(--c-ink)" font-family="var(--f-mono)">${c.val}ms</text>
      <text x="${c.x.toFixed(1)}" y="${H - 6}" text-anchor="middle" font-size="10" fill="var(--c-ink-3)">第${c.no}轮</text>
    `).join('');
  } else {
    dotsHtml = `<text x="${padL + plotW / 2}" y="${padT + plotH / 2 + 4}" text-anchor="middle" font-size="11.5" fill="var(--c-ink-3)">完成第 1 轮首次部署立基线后，自动绘制多轮 TPOT 演进曲线</text>`;
  }

  return `
    <div class="eng-svg-box">
      <div class="flex-between" style="flex-wrap:wrap;gap:6px;margin-bottom:6px;">
        <span class="text-xs" style="font-weight:600;color:var(--c-ink);">多轮优化演进趋势（TPOT ms · 越低越好）</span>
        <div class="eng-svg-legend" style="margin:0;">
          <span><span class="eng-legend-dot" style="background:var(--c-primary);"></span>XEngine 实测</span>
          ${ceiling ? `<span><span class="eng-legend-dot" style="background:var(--c-success);"></span>硬件实用极限</span>` : ''}
          ${compVal ? `<span><span class="eng-legend-dot" style="background:var(--c-warning);"></span>竞品/测试报告</span>` : ''}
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

function renderLiveResourceBudget(ctx, machine, weight, gpuCount, oc) {
  const probe = getMachineProbe(machine);
  const gpus = probe?.gpus || [];
  const st = machine ? (ctx.ui.storageProbes || {})[machine.id] : null;
  const nGpus = Math.max(1, Number(gpuCount || 1));
  const vramPerGpu = gpus[0]?.memTotalMiB ? (gpus[0].memTotalMiB / 1024) : 32;
  const totalVram = vramPerGpu * nGpus;

  // Real weight size from inspected metadata if present
  let wGb = 0;
  try {
    const meta = typeof weight?.metadata === 'object' && weight?.metadata ? weight.metadata : JSON.parse(weight?.metadata_json || '{}');
    const bytes = meta?.total_size_bytes || meta?.totalSizeBytes || 0;
    if (bytes) wGb = bytes / (1024 ** 3);
    else if (meta?.totalWeightGiB) wGb = Number(meta.totalWeightGiB);
  } catch (_) {}
  if (!wGb && weight?.name) {
    const m = String(weight.name).match(/(\d+(?:\.\d+)?)\s*[bB]\b/);
    if (m) wGb = Number(m[1]) * (/fp4|int4|awq|gptq/i.test(weight.name) ? 0.6 : /fp8|int8/i.test(weight.name) ? 1.0 : 2.0);
  }
  const rtGb = 2.2 * nGpus;
  const kvAvailGb = Math.max(0, totalVram - wGb - rtGb);
  const vramOver = (wGb + rtGb) > totalVram;
  const wPct = Math.min(100, (wGb / Math.max(1, totalVram)) * 100);
  const rtPct = Math.min(100 - wPct, (rtGb / Math.max(1, totalVram)) * 100);
  const kvPct = Math.max(0, 100 - wPct - rtPct);

  const items = [];
  items.push(`
    <div class="eng-budget-item">
      <div class="eng-budget-head">
        <span>GPU 显存分布 (${nGpus}×${vramPerGpu.toFixed(0)}GB)</span>
        <span class="font-mono" style="color:${vramOver ? 'var(--c-error-ink)' : 'var(--c-ink)'};">${vramOver ? '显存不足' : `余 KV ${kvAvailGb.toFixed(1)} GB`}</span>
      </div>
      <div class="eng-budget-track">
        <div class="eng-budget-seg" style="width:${wPct.toFixed(1)}%;background:${vramOver ? 'var(--c-error)' : 'var(--c-primary)'};" title="模型权重 ${wGb.toFixed(1)}GB"></div>
        <div class="eng-budget-seg" style="width:${rtPct.toFixed(1)}%;background:var(--c-ink-4);" title="Runtime ${rtGb.toFixed(1)}GB"></div>
        <div class="eng-budget-seg" style="width:${kvPct.toFixed(1)}%;background:var(--c-success);" title="可用 KV ${kvAvailGb.toFixed(1)}GB"></div>
      </div>
      <div class="text-xs text-subtle font-mono">权重 ~${wGb.toFixed(1)}G · 运行时 ~${rtGb.toFixed(1)}G · 可用 KV ${kvAvailGb.toFixed(1)}G</div>
    </div>
  `);

  if (oc?.cpu_ram?.enabled) {
    const q = Number(oc.cpu_ram.quota_gb || 0);
    const avail = st?.memAvailableGiB ?? probe?.memTotalGiB ?? null;
    const pct = avail ? Math.min(100, (q / avail) * 100) : 0;
    const over = avail != null && q > avail;
    const warn = !over && st?.safeDramQuotaGiB != null && q > st.safeDramQuotaGiB;
    items.push(`
      <div class="eng-budget-item">
        <div class="eng-budget-head">
          <span>CPU 内存配额</span>
          <span class="font-mono" style="color:${over ? 'var(--c-error-ink)' : warn ? 'var(--c-warning-ink)' : 'var(--c-ink)'};">${q || 0} / ${avail ? `${avail} GiB` : '待检测'}</span>
        </div>
        <div class="eng-budget-track">
          <div class="eng-budget-seg" style="width:${pct.toFixed(1)}%;background:${over ? 'var(--c-error)' : warn ? 'var(--c-warning)' : 'var(--c-info)'};"></div>
        </div>
      </div>
    `);
  }

  if (oc?.local_disk?.enabled) {
    const q = Number(oc.local_disk.quota_gb || 0);
    const mp = matchPathMount(st?.mounts || [], oc.local_disk.path);
    const avail = mp?.availGiB ?? null;
    const pct = avail ? Math.min(100, (q / avail) * 100) : 0;
    const over = avail != null && q > avail;
    items.push(`
      <div class="eng-budget-item">
        <div class="eng-budget-head">
          <span>本地磁盘配额</span>
          <span class="font-mono" style="color:${over ? 'var(--c-error-ink)' : 'var(--c-ink)'};">${q || 0} / ${avail ? `${avail} GB` : '待检测'}</span>
        </div>
        <div class="eng-budget-track">
          <div class="eng-budget-seg" style="width:${pct.toFixed(1)}%;background:${over ? 'var(--c-error)' : 'var(--c-primary)'};"></div>
        </div>
      </div>
    `);
  }

  if (oc?.shared_storage?.enabled) {
    const q = Number(oc.shared_storage.quota_gb || 0);
    const mp = matchPathMount(st?.mounts || [], oc.shared_storage.path);
    const avail = mp?.availGiB ?? null;
    const pct = avail ? Math.min(100, (q / avail) * 100) : 0;
    const over = avail != null && q > avail;
    items.push(`
      <div class="eng-budget-item">
        <div class="eng-budget-head">
          <span>共享存储配额</span>
          <span class="font-mono" style="color:${over ? 'var(--c-error-ink)' : 'var(--c-ink)'};">${q || 0} / ${avail ? `${avail} GB` : '待检测'}</span>
        </div>
        <div class="eng-budget-track">
          <div class="eng-budget-seg" style="width:${pct.toFixed(1)}%;background:${over ? 'var(--c-error)' : 'var(--c-auxiliary)'};"></div>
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
      vendor: oc.shared_storage?.vendor || (extType === 'yanrong_yrcloudfile' ? 'yanrong_yrcloudfile' : 'yanrong_yrcloudfile'),
      path: oc.shared_storage?.path ?? ((extType === 'yanrong_yrcloudfile' || extType === 'custom') ? (existing?.external_cache_path || '') : ''),
      quota_gb: oc.shared_storage?.quota_gb ?? ((extType === 'yanrong_yrcloudfile' || extType === 'custom') ? (existing?.external_cache_gb ?? '') : ''),
      bw_gbps: oc.shared_storage?.bw_gbps ?? ((extType === 'yanrong_yrcloudfile' || extType === 'custom') ? (existing?.external_cache_bw_gbps ?? 25) : 25),
    },
  };
}

function summarizeOffloadConfig(oc, legacyType = 'none') {
  const parts = [];
  if (oc?.cpu_ram?.enabled) parts.push(`CPU 内存${oc.cpu_ram.quota_gb ? ` ${oc.cpu_ram.quota_gb}GB` : ''}`);
  if (oc?.local_disk?.enabled) parts.push(`本地磁盘${oc.local_disk.quota_gb ? ` ${oc.local_disk.quota_gb}GB` : ''}`);
  if (oc?.shared_storage?.enabled) {
    const v = oc.shared_storage.vendor === 'yanrong_yrcloudfile' ? '焱融存储' : '共享存储';
    parts.push(`${v}${oc.shared_storage.quota_gb ? ` ${oc.shared_storage.quota_gb}GB` : ''}`);
  }
  if (parts.length) return parts.join(' + ');
  if (legacyType && legacyType !== 'none') return EXT_CACHE_LABELS[legacyType] || legacyType;
  return '仅 GPU HBM 显存';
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

function renderOffloadTiersSection(ctx, machine, oc) {
  const st = machine ? (ctx.ui.storageProbes || {})[machine.id] : null;
  const isProbing = machine && ctx.ui.busyKey === `probe-storage:${machine.id}`;
  const mounts = st?.mounts || [];
  const localMounts = mounts.filter((m) => !m.isNetworkFs);
  const sharedMounts = mounts.filter((m) => m.isNetworkFs || m.isYanrong);

  const cpuQuota = Number(oc.cpu_ram?.quota_gb || 0);
  const cpuHardOver = st?.memAvailableGiB != null && cpuQuota > st.memAvailableGiB;
  const cpuSoftOver = !cpuHardOver && st?.safeDramQuotaGiB != null && cpuQuota > st.safeDramQuotaGiB;

  const diskMount = matchPathMount(mounts, oc.local_disk?.path);
  const diskQuota = Number(oc.local_disk?.quota_gb || 0);
  const diskHardOver = diskMount && diskQuota > diskMount.availGiB;
  const diskSoftOver = !diskHardOver && diskMount && diskQuota > diskMount.safeQuotaGiB;

  const shMount = matchPathMount(mounts, oc.shared_storage?.path);
  const shQuota = Number(oc.shared_storage?.quota_gb || 0);
  const shHardOver = shMount && shQuota > shMount.availGiB;
  const shSoftOver = !shHardOver && shMount && shQuota > shMount.safeQuotaGiB;
  const hasYanrong = mounts.some((m) => m.isYanrong);

  return `
    <div class="field-group" style="gap:10px;">
      <div class="flex-between" style="flex-wrap:wrap;gap:8px;">
        <div>
          <label class="field-label" style="margin:0;">分级 KV Cache 卸载与挂载（独立多选开关，可自由组合）</label>
          <span class="field-help">GPU HBM 默认启用；按需独立勾选 CPU 内存、本地磁盘或分布式共享存储，系统自动检测本机余量防超载</span>
        </div>
        ${machine ? `
          <button type="button" class="btn btn-sm ${st ? '' : 'btn-primary'}" data-probe-storage="${escapeHtml(machine.id)}" ${isProbing ? 'disabled' : ''}>
            ${icon('refresh', 13)} ${isProbing ? '正在检测内存与磁盘…' : (st ? '重新检测本机内存/存储' : '检测本机内存与磁盘挂载')}
          </button>
        ` : ''}
      </div>

      ${st ? `
        <div class="flex-row" style="gap:12px;flex-wrap:wrap;font-size:12px;padding:7px 10px;border-radius:8px;background:var(--c-surface);border:1px solid var(--c-border);">
          <span>本机可用内存：<strong class="font-mono">${st.memAvailableGiB ?? '—'} / ${st.memTotalGiB ?? '—'} GiB</strong>（安全上限 ${st.safeDramQuotaGiB ?? '—'} GiB）</span>
          <span>本地磁盘分区：<strong class="font-mono">${localMounts.length} 个</strong></span>
          <span>共享/分布式存储：<strong class="font-mono">${sharedMounts.length} 个${hasYanrong ? '（含焱融）' : ''}</strong></span>
        </div>
      ` : ''}

      <!-- 开关 1：CPU 内存卸载 (Host DRAM) -->
      <div style="border:1.5px solid ${cpuHardOver ? 'var(--c-error)' : oc.cpu_ram.enabled ? 'var(--c-primary)' : 'var(--c-border)'};border-radius:var(--r-md);background:${oc.cpu_ram.enabled ? 'var(--c-surface)' : 'var(--c-surface-tray)'};padding:12px 14px;">
        <div class="flex-between" style="gap:10px;">
          <button type="button" class="flex-row" style="background:none;border:0;padding:0;cursor:pointer;text-align:left;gap:10px;flex:1;" data-toggle-offload="cpu_ram">
            <input type="checkbox" ${oc.cpu_ram.enabled ? 'checked' : ''} style="pointer-events:none;width:16px;height:16px;" />
            <div>
              <div style="font-size:13px;font-weight:700;color:var(--c-ink);">CPU 内存挂载（Host DRAM Offload）</div>
              <div class="text-xs text-subtle">将溢出的 KV Cache 卸载至宿主机内存，高速回迁（PCIe 带宽），突破单卡显存墙</div>
            </div>
          </button>
          ${oc.cpu_ram.enabled ? statusTag('已开启', 'info', false) : neutralTag('未开启')}
        </div>
        ${oc.cpu_ram.enabled ? `
          <div class="form-grid-2" style="margin-top:12px;padding-top:10px;border-top:1px solid var(--c-border);">
            <div class="field-group">
              <label class="field-label">CPU 内存配额上限 (GB)</label>
              <div class="flex-row" style="gap:6px;flex-wrap:wrap;">
                <input class="input-field font-mono" style="flex:1;min-width:110px;" type="number" value="${escapeHtml(String(oc.cpu_ram.quota_gb ?? ''))}" placeholder="${st?.safeDramQuotaGiB ? `建议 ≤ ${Math.floor(st.safeDramQuotaGiB)}` : '例如 256'}" data-offload-field="cpu_ram:quota_gb" />
                ${st?.safeDramQuotaGiB ? `<button type="button" class="btn btn-sm" data-set-offload-val="cpu_ram:quota_gb:${Math.floor(st.safeDramQuotaGiB)}">按安全上限 (${Math.floor(st.safeDramQuotaGiB)}GB)</button>` : ''}
              </div>
            </div>
            <div class="field-group">
              <label class="field-label">本机内存状态</label>
              <div class="text-xs text-muted" style="padding-top:8px;">
                ${st ? `实时可用 <strong class="font-mono">${st.memAvailableGiB} GiB</strong> / 总 ${st.memTotalGiB} GiB（70% 安全线 ${st.safeDramQuotaGiB} GiB）` : '尚未检测本机内存余量，请点击上方「检测本机内存与磁盘挂载」'}
              </div>
            </div>
          </div>
          ${cpuHardOver ? `<div class="text-xs" style="color:var(--c-error);margin-top:8px;font-weight:600;">⚠ 内存超载拦截：配额 (${cpuQuota} GB) 超出本机当前可用内存 (${st.memAvailableGiB} GiB)，将触发 OOM！</div>` : ''}
          ${cpuSoftOver ? `<div class="text-xs" style="color:var(--c-warning);margin-top:8px;">⚠ 接近内存上限：配额 (${cpuQuota} GB) 超出 70% 安全线 (${st.safeDramQuotaGiB} GiB)，建议预留系统与推理进程缓冲。</div>` : ''}
        ` : ''}
      </div>

      <!-- 开关 2：本地磁盘挂载 (Local Disk / NVMe) -->
      <div style="border:1.5px solid ${diskHardOver ? 'var(--c-error)' : oc.local_disk.enabled ? 'var(--c-primary)' : 'var(--c-border)'};border-radius:var(--r-md);background:${oc.local_disk.enabled ? 'var(--c-surface)' : 'var(--c-surface-tray)'};padding:12px 14px;">
        <div class="flex-between" style="gap:10px;">
          <button type="button" class="flex-row" style="background:none;border:0;padding:0;cursor:pointer;text-align:left;gap:10px;flex:1;" data-toggle-offload="local_disk">
            <input type="checkbox" ${oc.local_disk.enabled ? 'checked' : ''} style="pointer-events:none;width:16px;height:16px;" />
            <div>
              <div style="font-size:13px;font-weight:700;color:var(--c-ink);">本地磁盘挂载（Local Disk / NVMe）</div>
              <div class="text-xs text-subtle">挂载宿主机本地 NVMe / SSD 目录持久化大体积 Prefix Cache，重启可复用</div>
            </div>
          </button>
          ${oc.local_disk.enabled ? statusTag('已开启', 'info', false) : neutralTag('未开启')}
        </div>
        ${oc.local_disk.enabled ? `
          <div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--c-border);display:flex;flex-direction:column;gap:10px;">
            ${localMounts.length ? `
              <div>
                <div class="text-xs text-subtle" style="margin-bottom:5px;">点选本机真实本地磁盘分区：</div>
                <div class="choice-pills">
                  ${localMounts.map((mp) => `
                    <button type="button" class="choice-pill ${diskMount?.mountpoint === mp.mountpoint ? 'is-selected' : ''}" data-pick-tier-mount="local_disk:${escapeHtml(mp.mountpoint)}:${mp.safeQuotaGiB}">
                      ${mp.isNvme ? 'NVMe ' : ''}${escapeHtml(mp.mountpoint)} · 余 ${mp.availGiB}GB (${escapeHtml(mp.fstype)})
                    </button>
                  `).join('')}
                </div>
              </div>
            ` : ''}
            <div class="form-grid-2">
              <div class="field-group">
                <label class="field-label">本地磁盘挂载路径</label>
                <input class="input-field font-mono" type="text" value="${escapeHtml(oc.local_disk.path || '')}" placeholder="/data/xforge-kvcache" data-offload-field="local_disk:path" />
              </div>
              <div class="field-group">
                <label class="field-label">磁盘容量配额 (GB)</label>
                <div class="flex-row" style="gap:6px;">
                  <input class="input-field font-mono" style="flex:1;" type="number" value="${escapeHtml(String(oc.local_disk.quota_gb ?? ''))}" placeholder="${diskMount ? `建议 ≤ ${Math.floor(diskMount.safeQuotaGiB)}` : '例如 400'}" data-offload-field="local_disk:quota_gb" />
                  ${diskMount ? `<button type="button" class="btn btn-sm" data-set-offload-val="local_disk:quota_gb:${Math.floor(diskMount.safeQuotaGiB)}">安全上限 (${Math.floor(diskMount.safeQuotaGiB)}GB)</button>` : ''}
                </div>
              </div>
            </div>
            ${diskHardOver ? `<div class="text-xs" style="color:var(--c-error);font-weight:600;">⚠ 磁盘超载拦截：配额 (${diskQuota} GB) 超出分区 ${escapeHtml(diskMount.mountpoint)} 实际剩余空间 (${diskMount.availGiB} GB)！</div>` : ''}
            ${diskSoftOver ? `<div class="text-xs" style="color:var(--c-warning);">⚠ 磁盘预警：配额 (${diskQuota} GB) 超出 85% 安全阈值 (${diskMount.safeQuotaGiB} GB)。</div>` : ''}
          </div>
        ` : ''}
      </div>

      <!-- 开关 3：分布式 / 共享存储挂载 (焱融存储 YRCloudFile 等) -->
      <div style="border:1.5px solid ${shHardOver ? 'var(--c-error)' : oc.shared_storage.enabled ? 'var(--c-primary)' : 'var(--c-border)'};border-radius:var(--r-md);background:${oc.shared_storage.enabled ? 'var(--c-surface)' : 'var(--c-surface-tray)'};padding:12px 14px;">
        <div class="flex-between" style="gap:10px;">
          <button type="button" class="flex-row" style="background:none;border:0;padding:0;cursor:pointer;text-align:left;gap:10px;flex:1;" data-toggle-offload="shared_storage">
            <input type="checkbox" ${oc.shared_storage.enabled ? 'checked' : ''} style="pointer-events:none;width:16px;height:16px;" />
            <div>
              <div style="font-size:13px;font-weight:700;color:var(--c-ink);">分布式 / 共享存储挂载（如焱融存储 YRCloudFile）</div>
              <div class="text-xs text-subtle">接入外部高速分布式文件存储做跨节点共享 KV 池，突破单机容量极限并提升长上下文 APC 命中</div>
            </div>
          </button>
          ${oc.shared_storage.enabled ? statusTag('已开启', 'info', false) : neutralTag('未开启')}
        </div>
        ${oc.shared_storage.enabled ? `
          <div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--c-border);display:flex;flex-direction:column;gap:10px;">
            <div class="field-group">
              <label class="field-label">共享存储类型</label>
              <div class="choice-pills">
                ${[['yanrong_yrcloudfile', '焱融存储 (YRCloudFile)'], ['nfs_lustre', 'NFS / Lustre / GPFS'], ['custom', '其他共享存储']].map(([k, lbl]) => `
                  <button type="button" class="choice-pill ${oc.shared_storage.vendor === k ? 'is-selected' : ''}" data-set-offload-val="shared_storage:vendor:${k}">${lbl}</button>
                `).join('')}
              </div>
            </div>
            ${sharedMounts.length ? `
              <div>
                <div class="text-xs text-subtle" style="margin-bottom:5px;">点选本机已挂载的共享存储：</div>
                <div class="choice-pills">
                  ${sharedMounts.map((mp) => `
                    <button type="button" class="choice-pill ${shMount?.mountpoint === mp.mountpoint ? 'is-selected' : ''}" data-pick-tier-mount="shared_storage:${escapeHtml(mp.mountpoint)}:${mp.safeQuotaGiB}">
                      ${mp.isYanrong ? '焱融 ' : ''}${escapeHtml(mp.mountpoint)} · 余 ${mp.availGiB}GB (${escapeHtml(mp.fstype)})
                    </button>
                  `).join('')}
                </div>
              </div>
            ` : (st ? `<div class="text-xs" style="color:var(--c-warning);padding:6px 10px;border-radius:6px;background:rgba(245,158,11,0.08);">⚠ 当前机器未检测到已挂载的${oc.shared_storage.vendor === 'yanrong_yrcloudfile' ? '焱融存储 (yrfs)' : '分布式共享存储'}挂载点，请确认宿主机是否已完成挂载。</div>` : '')}
            <div class="form-grid-3">
              <div class="field-group">
                <label class="field-label">共享存储挂载路径</label>
                <input class="input-field font-mono" type="text" value="${escapeHtml(oc.shared_storage.path || '')}" placeholder="/mnt/yrcloudfile/kvcache" data-offload-field="shared_storage:path" />
              </div>
              <div class="field-group">
                <label class="field-label">共享池配额 (GB)</label>
                <input class="input-field font-mono" type="number" value="${escapeHtml(String(oc.shared_storage.quota_gb ?? ''))}" placeholder="${shMount ? `建议 ≤ ${Math.floor(shMount.safeQuotaGiB)}` : '例如 2048'}" data-offload-field="shared_storage:quota_gb" />
              </div>
              <div class="field-group">
                <label class="field-label">预期读带宽 (GB/s)</label>
                <input class="input-field font-mono" type="number" step="0.5" value="${escapeHtml(String(oc.shared_storage.bw_gbps ?? 25))}" data-offload-field="shared_storage:bw_gbps" />
              </div>
            </div>
            ${shHardOver ? `<div class="text-xs" style="color:var(--c-error);font-weight:600;">⚠ 存储超载拦截：配额 (${shQuota} GB) 超出挂载点 ${escapeHtml(shMount.mountpoint)} 实际剩余空间 (${shMount.availGiB} GB)！</div>` : ''}
            ${shSoftOver ? `<div class="text-xs" style="color:var(--c-warning);">⚠ 存储预警：配额 (${shQuota} GB) 超出 85% 安全阈值 (${shMount.safeQuotaGiB} GB)。</div>` : ''}
          </div>
        ` : ''}
      </div>
    </div>
  `;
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
    name: opts.name || (defaultWeight ? `${defaultWeight.name} · ${boundRound ? `第 ${boundRound.round_no} 轮 ${boundRound.title}` : modeCard.defaultNameSuffix}` : modeCard.defaultNameSuffix),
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
  const suites = ctx.data.evalithSuites || [];
  const customSuiteCount = suites.filter((s) => s.isCustom).length;

  const primaryCta = activeView === 'tasks'
    ? `<button type="button" class="btn btn-primary" data-task-view="create">${icon('play', 14)} 新建执行任务</button>`
    : activeView === 'sandboxes'
      ? `<button type="button" class="btn btn-primary" data-open-sandbox-form="new">${icon('plus', 14)} 拉起受管沙箱</button>`
      : activeView === 'suites'
        ? `<button type="button" class="btn btn-primary" data-open-suite-form="new">${icon('plus', 14)} 新建评测套件</button>`
        : `
          <button type="button" class="btn" data-open-campaign-form="new" data-campaign-trigger="tester_report">${icon('upload', 14)} 导入测试报告</button>
          <button type="button" class="btn btn-primary" data-open-campaign-form="new" data-campaign-trigger="initial_onboarding">${icon('plus', 14)} 新建优化项目</button>
        `;

  return `
    <div class="page-subnav">
      <div class="pill-tabs" role="tablist">
        <button type="button" class="pill-tab ${activeView === 'campaigns' ? 'active' : ''}" data-task-view="campaigns">
          优化项目 <span class="tab-count">${campaigns.length}</span>
        </button>
        <button type="button" class="pill-tab ${activeView === 'tasks' ? 'active' : ''}" data-task-view="tasks">
          执行任务 <span class="tab-count">${tasks.length}${activeTaskCount ? ` · ${activeTaskCount}运行` : ''}</span>
        </button>
        <button type="button" class="pill-tab ${activeView === 'sandboxes' ? 'active' : ''}" data-task-view="sandboxes">
          受管沙箱 <span class="tab-count">${runningSbxs.length}/${sandboxes.length}</span>
        </button>
        <button type="button" class="pill-tab ${activeView === 'suites' ? 'active' : ''}" data-task-view="suites">
          评测套件 <span class="tab-count">${suites.length}${customSuiteCount ? ` · ${customSuiteCount}自定义` : ''}</span>
        </button>
      </div>
      <div class="flex-row" style="gap:8px;">
        ${primaryCta}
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
          title: '尚未创建推理引擎优化项目',
          description: '先创建一个「优化项目」明确部署约束（卡数、上下文长度、KV 池、焱融外置 Cache、SLO 指标），系统将自动测算硬件物理极限（Roofline），并按「能力校验与首次基线 → 多轮迭代优化 → 人工验收签核 → 交付与代码回流」可视化推进。',
          actionHtml: `
            <div class="flex-row" style="gap:10px;justify-content:center;flex-wrap:wrap;">
              <button type="button" class="btn btn-primary" data-open-campaign-form="new" data-campaign-trigger="initial_onboarding">${icon('plus', 14)} 新建优化项目</button>
              <button type="button" class="btn" data-open-campaign-form="new" data-campaign-trigger="tester_report">${icon('upload', 14)} 从测试报告创建项目</button>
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
  const campReceipts = receipts.filter((r) => r.campaignId === camp.id || r.id === camp.baseline_receipt_id || r.id === camp.best_receipt_id);
  const pendingReviewRcp = campReceipts.find((r) => !r.signoff || r.signoff.status === 'pending');
  const signedRcp = campReceipts.find((r) => r.signoff?.status === 'approved');
  const optRounds = rounds.filter((r) => r.round_type !== 'onboarding_baseline');
  const hasRunningRound = rounds.some((r) => r.decision === 'running') || tasks.some((t) => t.campaign_id === camp.id && (t.status === 'running' || t.status === 'queued'));
  const campDay0Runs = (ctx.data.day0Runs || [])
    .filter((r) => r.campaign_id === camp.id)
    .sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
  const latestCampD0 = campDay0Runs[0] || null;
  const d0Running = latestCampD0 && ['queued', 'running'].includes(latestCampD0.status);
  const d0Ready = latestCampD0 && latestCampD0.status === 'completed' && latestCampD0.validation_ok === true;
  const d0NeedsRetry = latestCampD0 && !d0Running && !d0Ready;
  const d0ActiveStep = d0Running ? (latestCampD0.agent_trace || []).slice(-1)[0]?.title || '多 Agent 协同编写中' : '';

  const stage2State = hasBaseline ? 'done' : (d0Running ? 'active' : (d0Ready || d0NeedsRetry ? 'warning' : (hasRunningRound ? 'active' : 'current')));
  const stage2Metric = hasBaseline
    ? `TPOT ${baseM.tpotMs ?? '—'}ms`
    : d0Running
      ? `AI 编写中 #${latestCampD0.attempt_no}`
      : d0Ready
        ? `Day-0 Runner 已就绪`
        : d0NeedsRetry
          ? `Day-0 待重试 #${latestCampD0.attempt_no}`
          : (hasRunningRound ? '执行中…' : '待首次部署');
  const stage2Sub = hasBaseline
    ? `TTFT ${baseM.ttftMs ?? '—'}ms · 已锁基线`
    : d0Running
      ? `${d0ActiveStep}…`
      : d0Ready
        ? (latestCampD0.validation_summary || '校验通过 · 可直接部署立基线')
        : d0NeedsRetry
          ? (latestCampD0.validation_summary || latestCampD0.error_message || '效果未达标，可改提示词重试')
          : '能力预检→自动部署立基线';
  const stage2ActionHtml = hasBaseline
    ? `<button type="button" class="btn btn-sm" style="width:100%;justify-content:center;" data-open-receipt="${escapeHtml(camp.baseline_receipt_id)}">查看基线</button>`
    : d0Running
      ? `<button type="button" class="btn btn-sm btn-primary" style="width:100%;justify-content:center;" data-open-task-detail="${escapeHtml(latestCampD0.task_id)}">查看 AI 进度</button>`
      : d0Ready && latestCampD0.apply_dir
        ? `<div class="flex-row" style="gap:4px;width:100%;"><button type="button" class="btn btn-sm btn-primary" style="flex:1;justify-content:center;" data-promote-day0-run="${escapeHtml(latestCampD0.id)}">继续部署</button><button type="button" class="btn btn-sm" data-open-task-detail="${escapeHtml(latestCampD0.task_id)}">结果</button></div>`
        : d0NeedsRetry
          ? `<button type="button" class="btn btn-sm btn-primary" style="width:100%;justify-content:center;" data-open-task-detail="${escapeHtml(latestCampD0.task_id)}">查看并重试 AI</button>`
          : `<button type="button" class="btn btn-sm btn-primary" style="width:100%;justify-content:center;" data-launch-campaign-task="${escapeHtml(camp.id)}" data-launch-mode="onboarding_baseline">立即执行</button>`;

  const flowNodes = [
    {
      step: '01',
      title: '目标与部署约束',
      state: 'done',
      metric: `${camp.target_gpu_count}卡 ${camp.parallel_strategy || 'TP'} · ${Math.round((camp.target_context_len || 32768) / 1024)}K`,
      sub: camp.external_cache_type !== 'none' ? (EXT_CACHE_LABELS[camp.external_cache_type] || '外置 KV') : '纯 HBM 显存',
      actionHtml: `<button type="button" class="btn btn-sm" style="width:100%;justify-content:center;" data-open-campaign-form="${escapeHtml(camp.id)}">调整约束</button>`,
    },
    {
      step: '02',
      title: '校验与首次基线',
      state: stage2State,
      metric: stage2Metric,
      sub: stage2Sub,
      actionHtml: stage2ActionHtml,
    },
    {
      step: '03',
      title: '物理极限与对标',
      state: 'done',
      metric: `极限 ${dec.practicalTpotMs || '—'}ms`,
      sub: competitors.length ? `已挂 ${competitors.length} 份测试/竞品报告` : '已算三道硬件墙',
      actionHtml: `<button type="button" class="btn btn-sm" style="width:100%;justify-content:center;" data-open-competitor-form="${escapeHtml(camp.id)}">录入报告</button>`,
    },
    {
      step: '04',
      title: '多轮迭代优化',
      state: signedRcp ? 'done' : (hasBaseline ? 'current' : 'todo'),
      metric: `${optRounds.length} 轮 · MBU ${dec.mbuPct ?? '—'}%`,
      sub: optRounds.length ? `当前最佳 ${curM.tpotMs ?? '—'}ms` : 'L1配置→L2缓存→L3算子→L4算法',
      actionHtml: `<button type="button" class="btn btn-sm ${hasBaseline && !pendingReviewRcp ? 'btn-primary' : ''}" style="width:100%;justify-content:center;" data-open-round-form="${escapeHtml(camp.id)}">开启第 ${nextRoundNo} 轮</button>`,
    },
    {
      step: '05',
      title: '人工验收签核',
      state: signedRcp ? 'done' : (pendingReviewRcp ? 'warning' : 'todo'),
      metric: signedRcp ? '已签核通过' : (pendingReviewRcp ? '有报告待验收' : '等待候选版本'),
      sub: signedRcp ? `里程碑 ${signedRcp.id.slice(0, 12)}` : '对比基线 + 沙箱真机实测',
      actionHtml: pendingReviewRcp
        ? `<button type="button" class="btn btn-sm btn-primary" style="width:100%;justify-content:center;" data-goto-review="${escapeHtml(pendingReviewRcp.id)}">去验收台</button>`
        : `<button type="button" class="btn btn-sm" style="width:100%;justify-content:center;" data-launch-campaign-task="${escapeHtml(camp.id)}" data-launch-mode="candidate_verify">发起验收</button>`,
    },
    {
      step: '06',
      title: '交付与代码回流',
      state: signedRcp ? 'current' : 'todo',
      metric: signedRcp ? '已解锁交付' : '签核后解锁',
      sub: '客户镜像包 / 离线 Git Bundle',
      actionHtml: `<button type="button" class="btn btn-sm ${signedRcp ? 'btn-primary' : ''}" style="width:100%;justify-content:center;" data-nav="releases">去交付中心</button>`,
    },
  ];

  const statePalette = {
    done: { border: 'var(--c-success)', bg: 'rgba(16,185,129,0.06)', badge: '已完成', tone: 'success' },
    current: { border: 'var(--c-accent)', bg: 'rgba(37,99,235,0.07)', badge: '当前步骤', tone: 'navy' },
    active: { border: 'var(--c-accent)', bg: 'rgba(37,99,235,0.07)', badge: '执行中', tone: 'navy' },
    warning: { border: 'var(--c-warning)', bg: 'rgba(245,158,11,0.08)', badge: '待处理', tone: 'warning' },
    todo: { border: 'var(--c-border)', bg: 'var(--c-surface-2)', badge: '待开始', tone: 'neutral' },
  };

  const campLatestTask = tasks.find((t) => t.campaign_id === camp.id && (t.status === 'running' || t.status === 'queued'))
    || (latestCampD0 ? tasks.find((t) => t.id === latestCampD0.task_id) : null)
    || tasks.find((t) => t.campaign_id === camp.id);

  return `
    <div class="page-body">
      <!-- 项目切换条 -->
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

      ${campLatestTask && (d0Running || latestCampD0?.status === 'paused' || d0Ready || hasRunningRound) ? `
        <div class="eng-section" style="margin-bottom:14px;border-color:${d0Ready ? 'rgba(16,185,129,0.45)' : 'var(--c-primary-20)'};background:${d0Ready ? 'rgba(16,185,129,0.05)' : 'rgba(37,99,235,0.04)'};">
          <div class="eng-section-body flex-between flex-wrap" style="gap:10px;padding:11px 16px;">
            <div class="flex-row flex-wrap" style="gap:8px;">
              ${d0Running
                ? statusTag(`Agent 实时运行中 · 第 ${latestCampD0.current_step || 0} 步`, 'navy', true)
                : latestCampD0?.status === 'paused'
                  ? statusTag(`Agent 已暂停 · 第 ${latestCampD0.current_step || 0} 步（可续跑）`, 'warning', false)
                  : d0Ready
                    ? statusTag('Day-0 Runner 已通过 L0–L2 验证', 'success', false)
                    : statusTag('任务执行中', 'navy', true)}
              <strong class="text-sm">${escapeHtml(campLatestTask.name)}</strong>
              <span class="text-xs text-muted">${escapeHtml(latestCampD0?.validation_summary || campLatestTask.current_step || '')}</span>
            </div>
            <div class="flex-row" style="gap:6px;">
              ${d0Ready && latestCampD0?.apply_dir ? `<button type="button" class="btn btn-sm btn-primary" data-promote-day0-run="${escapeHtml(latestCampD0.id)}">${icon('play', 12)} 使用此 Runner 继续部署</button>` : ''}
              <button type="button" class="btn btn-sm ${d0Ready ? '' : 'btn-primary'}" data-open-task-detail="${escapeHtml(campLatestTask.id)}">进入全宽实时工作台 →</button>
            </div>
          </div>
        </div>
      ` : ''}

      <!-- 0. 端到端优化流程可视化图（Linear 极简精密风格） -->
      <div class="eng-section" style="margin-bottom:16px;">
        <div class="eng-section-head">
          <div>
            <div class="flex-row" style="gap:10px;flex-wrap:wrap;">
              <h2 style="font-size:16px;font-weight:700;margin:0;color:var(--c-ink);">${escapeHtml(camp.name)}</h2>
              ${campStatus}
              ${camp.trigger_source === 'tester_report' ? statusTag('测试报告驱动', 'warning', false) : neutralTag('首次接入优化')}
            </div>
            <div class="text-xs text-muted" style="margin-top:4px;">
              ${escapeHtml(camp.machine_name || camp.machine_id)} (${escapeHtml(hw.label || camp.machine_backend || '')}) ·
              ${escapeHtml(camp.weight_name || camp.weight_id)} (${mp.weightGb || '—'}GB) ·
              ${camp.target_gpu_count}卡 ${escapeHtml(camp.parallel_strategy || 'TP')} · ${Math.round((camp.target_context_len || 32768) / 1024)}K · C=${camp.target_concurrency || 16} · ${escapeHtml(summarizeOffloadConfig(camp.offload_config, camp.external_cache_type))}
            </div>
          </div>
          <div class="flex-row" style="gap:6px;flex-wrap:wrap;">
            <button type="button" class="btn btn-sm" data-open-competitor-form="${escapeHtml(camp.id)}">${icon('upload', 13)} 录入测试报告</button>
            <button type="button" class="btn btn-sm" data-open-campaign-form="${escapeHtml(camp.id)}">${icon('edit', 13)} 编辑起始条件</button>
            <button type="button" class="btn btn-sm" style="color:var(--c-error);" data-confirm-delete="campaign:${escapeHtml(camp.id)}" data-delete-label="${escapeHtml(camp.name)}">${icon('trash', 13)}</button>
          </div>
        </div>
        <div class="eng-section-body">
          <div class="eng-flow-strip">
            ${flowNodes.map((n) => `
              <div class="eng-flow-step is-${n.state}">
                <div>
                  <div class="flex-between" style="gap:6px;">
                    <span class="flex-row" style="gap:6px;"><span class="eng-step-dot is-${n.state}"></span><span class="font-mono text-xs text-subtle">${n.step}</span></span>
                    <span class="text-xs text-subtle">${(statePalette[n.state] || statePalette.todo).badge}</span>
                  </div>
                  <div style="font-size:13.5px;font-weight:600;margin-top:8px;color:var(--c-ink);">${escapeHtml(n.title)}</div>
                  <div class="font-mono text-xs" style="font-weight:600;margin-top:4px;color:var(--c-ink);">${escapeHtml(n.metric)}</div>
                  <div class="text-xs text-subtle" style="margin-top:2px;line-height:1.4;">${escapeHtml(n.sub)}</div>
                </div>
                <div>${n.actionHtml}</div>
              </div>
            `).join('')}
          </div>
          <div class="flow-loop-bar">
            <span>↺ <strong>多轮闭环</strong>：验收退回或测试人员提交新报告后，直接基于当前里程碑开启 <strong>第 ${nextRoundNo} 轮</strong>，保留完整本地 Git 提交历史。</span>
            <span class="font-mono">分支：${escapeHtml(camp.evo_branch || '未绑定')}</span>
          </div>
        </div>
      </div>

      <!-- 一屏化二级 Tab 切换（工程实现优先：多轮迭代默认置顶） -->
      ${(() => {
        const cTab = ctx.ui.campaignTab || 'rounds';
        return `
          <div class="flex-between flex-wrap" style="gap:8px;margin-bottom:12px;">
            <div class="pill-tabs" role="tablist">
              <button type="button" class="pill-tab ${cTab === 'rounds' ? 'active' : ''}" data-campaign-tab="rounds">
                多轮迭代与实现记录 <span class="tab-count">${rounds.length}</span>
              </button>
              <button type="button" class="pill-tab ${cTab === 'benchmarks' ? 'active' : ''}" data-campaign-tab="benchmarks">
                对标标尺与测试报告 <span class="tab-count">${competitors.length}</span>
              </button>
              <button type="button" class="pill-tab ${cTab === 'roofline' ? 'active' : ''}" data-campaign-tab="roofline">
                物理极限与演进趋势
              </button>
            </div>
            <div class="flex-row" style="gap:6px;">
              ${cTab === 'rounds' ? `<button type="button" class="btn btn-sm btn-primary" data-open-round-form="${escapeHtml(camp.id)}">${icon('plus', 13)} 开启第 ${nextRoundNo} 轮</button>` : ''}
              ${cTab === 'benchmarks' ? `<button type="button" class="btn btn-sm btn-primary" data-open-competitor-form="${escapeHtml(camp.id)}">${icon('plus', 13)} 录入测试报告 / 竞品</button>` : ''}
            </div>
          </div>

          ${cTab === 'roofline' ? `
            <div class="eng-section" style="margin-bottom:0;">
              <div class="eng-section-head">
                <div>
                  <h3 style="font-size:14px;font-weight:600;margin:0;color:var(--c-ink);">硬件物理极限（Roofline）与多轮演进趋势</h3>
                  <div class="text-xs text-muted" style="margin-top:2px;">
                    ${escapeHtml(hw.label || '未知')} × ${hw.gpuCount || 1} · 有效带宽 ${hw.effectiveBwGbps || '—'} GB/s · 有效算力 ${hw.effectiveTflops || '—'} TFLOPS · 总显存 ${hw.totalVramGb || '—'} GB
                  </div>
                </div>
                <div class="flex-row">
                  ${curM.receiptId ? statusTag(`当前最佳：${curM.receiptId.slice(0, 14)}`, 'info', false) : neutralTag('待建立首次实测基线')}
                </div>
              </div>
              <div class="eng-section-body flex-col" style="gap:12px;">
                <div class="eng-metric-grid-3">
                  <div class="eng-kpi">
                    <div class="eng-kpi-label">
                      <span>Decode 显存带宽墙</span>
                      ${dec.mbuPct != null ? statusTag(`MBU ${dec.mbuPct}%`, dec.mbuPct >= 75 ? 'success' : dec.mbuPct >= 50 ? 'info' : 'warning', false) : neutralTag('待实测')}
                    </div>
                    <div class="eng-kpi-num">${dec.practicalTpotMs || '—'}<span class="eng-kpi-unit">ms 实用极限</span></div>
                    <div class="eng-kpi-sub">
                      理论 ${dec.theoryTpotMs || '—'}ms (${dec.practicalTps || '—'} tok/s) · 实测 <strong>${dec.currentTpotMs != null ? `${dec.currentTpotMs}ms` : '未测'}</strong>
                    </div>
                    ${pctBar(dec.mbuPct, (dec.mbuPct || 0) >= 75 ? 'var(--c-success)' : 'var(--c-primary)')}
                  </div>

                  <div class="eng-kpi">
                    <div class="eng-kpi-label">
                      <span>Prefill 算力墙 (${Math.round((pre.refTokens || 8192) / 1024)}K)</span>
                      ${pre.mfuPct != null ? statusTag(`MFU ${pre.mfuPct}%`, pre.mfuPct >= 60 ? 'success' : 'info', false) : neutralTag('待实测')}
                    </div>
                    <div class="eng-kpi-num">${pre.practicalTtftMs || '—'}<span class="eng-kpi-unit">ms 实用极限</span></div>
                    <div class="eng-kpi-sub">
                      理论 ${pre.theoryTtftMs || '—'}ms · 实测 <strong>${pre.currentTtftMs != null ? `${pre.currentTtftMs}ms` : '未测'}</strong>
                      ${cap.externalApcTtftMs ? ` · APC <strong style="color:var(--c-success-ink);">~${cap.externalApcTtftMs}ms</strong>` : ''}
                    </div>
                    ${pctBar(pre.mfuPct, (pre.mfuPct || 0) >= 60 ? 'var(--c-success)' : 'var(--c-info)')}
                  </div>

                  <div class="eng-kpi">
                    <div class="eng-kpi-label">
                      <span>显存与分级 KV 容量墙</span>
                      ${cap.externalCacheEnabled ? statusTag('已启用分级扩展', 'success', false) : neutralTag('纯 HBM')}
                    </div>
                    <div class="eng-kpi-num">${cap.externalCacheEnabled ? cap.totalMaxConcurrency : (cap.hbmMaxConcurrency || 0)}<span class="eng-kpi-unit">路 @${Math.round((cap.targetContextLen || 32768) / 1024)}K</span></div>
                    <div class="eng-kpi-sub">
                      目标 ${cap.targetConcurrency} 路 · 纯 HBM 可用 ${cap.availableHbmKvGb || 0}GB (${cap.hbmMaxConcurrency || 0}路)
                    </div>
                    ${pctBar(Math.min(100, ((cap.externalCacheEnabled ? cap.totalMaxConcurrency : cap.hbmMaxConcurrency) / Math.max(1, cap.targetConcurrency)) * 100), (cap.externalCacheEnabled ? cap.totalMaxConcurrency : cap.hbmMaxConcurrency) >= cap.targetConcurrency ? 'var(--c-success)' : 'var(--c-warning)')}
                  </div>
                </div>

                ${renderEvolutionTrendSvg(rounds, rf, competitors)}

                <details class="card-l3">
                  <summary class="text-xs fw-600" style="cursor:pointer;">展开物理极限逼近与竞品反超策略建议（L1–L4）</summary>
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
                      <div class="text-xs fw-600" style="margin-bottom:6px;">竞品与测试报告反超建议</div>
                      <ul style="margin:0;padding-left:16px;font-size:12px;color:var(--c-ink-2);line-height:1.6;">
                        ${(recs.competitor || []).length
                          ? recs.competitor.map((t) => `<li>${escapeHtml(t)}</li>`).join('')
                          : '<li>录入外部测试报告后自动计算逐项差距。</li>'}
                      </ul>
                    </div>
                  </div>
                </details>
              </div>
            </div>
          ` : cTab === 'benchmarks' ? `
            <div class="card-l2" style="margin-bottom:0;">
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
                      <td class="text-xs text-muted">${baseM.receiptId ? `Run: ${escapeHtml(baseM.receiptId)}` : '待采集首次基线'}</td>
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
                        <td>${cb.source === 'tester_report' || cb.source_type === 'tester_report' ? statusTag('测试人员报告', 'warning', false) : neutralTag('外部竞品基线')}</td>
                        <td class="text-xs"><strong>${escapeHtml(cb.engine || '外部引擎')}</strong><div class="text-subtle">${escapeHtml(cb.label || cb.title || '')}</div></td>
                        <td class="font-mono text-xs">${cb.context_len ? `${Math.round(cb.context_len / 1024)}K` : '—'} · C=${cb.concurrency || '—'}</td>
                        <td class="font-mono text-xs">${cb.ttft_ms != null ? `${cb.ttft_ms} ms` : '—'}</td>
                        <td class="font-mono text-xs">${cb.tpot_ms != null ? `${cb.tpot_ms} ms` : '—'}</td>
                        <td class="font-mono text-xs">${cb.throughput_tps != null ? `${cb.throughput_tps} tok/s` : '—'}</td>
                        <td class="text-xs text-muted truncate" style="max-width:200px;" title="${escapeHtml(cb.notes || cb.raw_text || '')}">${escapeHtml(cb.notes || (cb.raw_text ? cb.raw_text.slice(0, 48) : '—'))}</td>
                        <td class="col-actions">
                          <div class="flex-row" style="justify-content:flex-end;gap:4px;">
                            <button type="button" class="btn btn-sm" data-edit-competitor="${escapeHtml(camp.id)}:${escapeHtml(cb.id)}">编辑</button>
                            <button type="button" class="btn btn-sm" style="color:var(--c-error);" data-confirm-delete="competitor" data-target-id="${escapeHtml(camp.id)}:${escapeHtml(cb.id)}" data-target-name="${escapeHtml(cb.label || cb.engine || '对标报告')}">${icon('trash', 12)}</button>
                          </div>
                        </td>
                      </tr>
                    `).join('')}
                  </tbody>
                </table>
              </div>
            </div>
          ` : `
            <div class="card-l2" style="margin-bottom:0;">
              ${rounds.length === 0 ? `
                <div class="card-body">
                  <div class="text-sm text-muted">尚未产生迭代记录。请点击「开启第 1 轮」或上方「校验与首次基线」开始演进。</div>
                </div>
              ` : `
                <div class="table-wrap">
                  <table class="data-table">
                    <thead>
                      <tr>
                        <th>轮次</th>
                        <th>梯度 / 主题与假设</th>
                        <th>关联执行任务 (1:N)</th>
                        <th>实测指标 (TTFT / TPOT / 吞吐)</th>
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
                        const linkedRcp = receipts.find((r) => r.id === rd.receipt_id);
                        const delLabel = `第 ${rd.round_no} 轮「${rd.title}」${rdTasks.length ? `（将同步清理下属 ${rdTasks.length} 条执行任务与 Agent 记录）` : ''}`;
                        return `
                          <tr>
                            <td class="font-mono fw-600">
                              <div>第 ${rd.round_no} 轮</div>
                              ${rd.git_branch ? `<div class="text-xs text-subtle truncate" style="max-width:110px;" title="${escapeHtml(rd.git_branch)}">${escapeHtml(rd.git_branch)}</div>` : ''}
                            </td>
                            <td>
                              <div class="flex-row" style="gap:6px;">
                                ${neutralTag(rd.ladder_level || 'L1')}
                                <strong>${escapeHtml(rd.title)}</strong>
                              </div>
                              ${rd.hypothesis ? `<div class="text-xs text-muted" style="margin-top:2px;">假设：${escapeHtml(rd.hypothesis)}</div>` : ''}
                              ${rd.dead_end_reason ? `<div class="text-xs" style="color:var(--c-error);margin-top:2px;">回滚原因：${escapeHtml(rd.dead_end_reason)}</div>` : ''}
                            </td>
                            <td>
                              ${rdTasks.length === 0 ? `<span class="text-xs text-subtle">尚未发起执行</span>` : `
                                <div class="flex-col" style="gap:4px;">
                                  ${rdTasks.slice(0, 3).map((rt) => `
                                    <button type="button" class="choice-pill" style="padding:2px 8px;font-size:11.5px;justify-content:flex-start;text-align:left;" data-open-task-detail="${escapeHtml(rt.id)}" title="${escapeHtml(rt.name)}">
                                      <span class="font-mono">${escapeHtml(rt.id.slice(-6))}</span> · ${escapeHtml(MODE_LABELS[rt.task_mode] || rt.task_mode)} · ${escapeHtml(rt.status)}
                                    </button>
                                  `).join('')}
                                  ${rdTasks.length > 3 ? `<span class="text-xs text-subtle">+ 还有 ${rdTasks.length - 3} 次历史执行</span>` : ''}
                                </div>
                              `}
                            </td>
                            <td class="font-mono text-xs">
                              ${snap.ttftMs != null || snap.tpotMs != null || snap.throughputTps != null
                                ? `TTFT ${snap.ttftMs ?? '—'}ms · TPOT ${snap.tpotMs ?? '—'}ms · ${snap.throughputTps ?? '—'} tok/s`
                                : (rdTasks[0] ? `<span class="text-muted">${escapeHtml(rdTasks[0].current_step || rdTasks[0].status)}</span>` : '—')}
                            </td>
                            <td>${statusTag(dLbl, dTone, rd.decision === 'running')}</td>
                            <td class="col-actions">
                              <div class="flex-row" style="justify-content:flex-end;gap:4px;">
                                <button type="button" class="btn btn-sm ${rdTasks.length ? '' : 'btn-primary'}" data-launch-campaign-task="${escapeHtml(camp.id)}" data-launch-round="${escapeHtml(rd.id)}" data-launch-mode="${rd.round_type === 'onboarding_baseline' ? 'onboarding_baseline' : 'iteration_smoke'}">${rdTasks.length ? '+ 新执行' : '执行'}</button>
                                ${rdTasks[0] ? `<button type="button" class="btn btn-sm btn-primary" data-open-task-detail="${escapeHtml(rdTasks[0].id)}">工作台</button>` : ''}
                                ${linkedRcp ? `<button type="button" class="btn btn-sm" data-goto-review="${escapeHtml(linkedRcp.id)}">验收</button>` : ''}
                                <button type="button" class="btn btn-sm" data-edit-round="${escapeHtml(camp.id)}:${escapeHtml(rd.id)}">编辑</button>
                                ${rd.decision !== 'reverted_dead_end' ? `<button type="button" class="btn btn-sm" data-mark-dead-end="${escapeHtml(camp.id)}:${escapeHtml(rd.id)}">回滚</button>` : ''}
                                <button type="button" class="btn btn-sm" style="color:var(--c-error);" data-confirm-delete="round" data-target-id="${escapeHtml(camp.id)}:${escapeHtml(rd.id)}" data-target-name="${escapeHtml(delLabel)}">${icon('trash', 12)}</button>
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
                <div class="card-body" style="border-top:1px solid var(--c-border);background:rgba(239,68,68,0.03);padding:10px 16px;">
                  <div class="text-xs fw-600" style="color:var(--c-error);margin-bottom:4px;">无效方案与回滚记录（${deadEnds.length} 条）</div>
                  <ul style="margin:0;padding-left:18px;font-size:12px;color:var(--c-muted);line-height:1.5;">
                    ${deadEnds.map((de) => `<li><strong>第 ${de.round_no} 轮 (${escapeHtml(de.ladder_level)} · ${escapeHtml(de.title)})</strong>：${escapeHtml(de.dead_end_reason || de.hypothesis || '未通过门控或出现性能退化')}</li>`).join('')}
                  </ul>
                </div>
              ` : ''}
            </div>
          `}
        `;
      })()}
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
  const probedGpus = getMachineProbe(selMachine)?.gpus || [];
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

  const busySelectedGpus = probedGpus.filter((g) => selectedGpuList.includes(String(g.index)) && (g.memUsedMiB || 0) >= 4096);

  return `
    <div class="page-body">
      <div class="subpage-header">
        <div>
          <h2 style="font-size:18px;font-weight:700;margin:0;">新建并启动执行任务</h2>
          <div class="text-xs text-muted" style="margin-top:3px;">默认采用「能力校验 → 自动首次部署立基线」一体化流水线；关联优化项目后自动同步起始条件、基线与轮次记录。</div>
        </div>
        <div class="flex-row">
          <button type="button" class="btn" data-close-task-create="1">返回</button>
          <button type="button" class="btn btn-primary" data-submit-task="1">${icon('play', 14)} 立即启动真实执行</button>
        </div>
      </div>

      <div style="display:grid;grid-template-columns:minmax(0,1.95fr) minmax(310px,1.05fr);gap:18px;align-items:start;">
        <div class="flex-col" style="gap:16px;">
          <!-- 1. 执行阶段与关联优化项目 -->
          <div class="eng-section">
            <div class="eng-section-head">
              <div class="form-section-title"><span class="form-section-num">1</span> 执行阶段与关联优化项目</div>
              <span class="form-section-sub">点击卡片直接切换，支持关联项目自动带入配置</span>
            </div>
            <div class="eng-section-body flex-col" style="gap:14px;">
              ${campaigns.length ? `
                <div class="field-group">
                  <label class="field-label"><span>关联优化项目</span><span class="text-xs text-subtle">${f.campaign_id ? '已关联' : '独立任务（不关联）'}</span></label>
                  <div class="choice-pills">
                    <button type="button" class="choice-pill ${!f.campaign_id ? 'is-selected' : ''}" data-pick-task="campaign_id:">不关联（独立任务）</button>
                    ${campaigns.map((c) => `
                      <button type="button" class="choice-pill ${f.campaign_id === c.id ? 'is-selected' : ''}" data-pick-task="campaign_id:${escapeHtml(c.id)}">${escapeHtml(c.name)} (${escapeHtml(c.machine_name || '')})</button>
                    `).join('')}
                  </div>
                </div>
              ` : ''}

              <div class="choice-grid-3">
                ${MODE_CARDS.map((mc) => {
                  const active = f.task_mode === mc.id;
                  return `
                    <button type="button" class="choice-card ${active ? 'is-selected' : ''}" data-select-task-mode="${mc.id}">
                      <div class="text-xs font-mono" style="color:var(--c-primary);font-weight:700;">${mc.badge}</div>
                      <div class="choice-card-title" style="margin-top:2px;">${mc.title}</div>
                      <div class="choice-card-desc">${mc.desc}</div>
                    </button>
                  `;
                }).join('')}
              </div>

              ${f.task_mode === 'onboarding_baseline' ? `
                <label class="flex-row" style="gap:8px;font-size:12.5px;color:var(--c-ink-2);cursor:pointer;">
                  <input type="checkbox" data-task-field="only_preflight" ${f.only_preflight ? 'checked' : ''} />
                  <span>仅执行离线能力预检（不启动容器、不占用 GPU，用于快速排查 Day-0 支持情况）</span>
                </label>
              ` : ''}

              <div class="field-group">
                <label class="field-label">任务名称 *</label>
                <input class="input-field" type="text" value="${escapeHtml(f.name || '')}" data-task-field="name" />
              </div>
            </div>
          </div>

          <!-- 2. 算力机、实时硬件检测、GPU 卡槽与权重 -->
          <div class="eng-section">
            <div class="eng-section-head">
              <div class="form-section-title"><span class="form-section-num">2</span> 目标算力机、实时卡槽与本地权重</div>
              <span class="form-section-sub">自动避开已占用 GPU，防止干扰宿主机业务</span>
            </div>
            <div class="eng-section-body flex-col" style="gap:14px;">
              <div class="field-group">
                <label class="field-label">目标算力机器 *</label>
                <div class="choice-grid-3">
                  ${allowedMachines.map((m) => {
                    const sel = f.machine_id === m.id;
                    const gpus = getMachineProbe(m)?.gpus || [];
                    const freeCnt = gpus.filter((g) => (g.memUsedMiB || 0) < 4096).length;
                    return `
                      <button type="button" class="choice-card ${sel ? 'is-selected' : ''}" data-pick-task="machine_id:${escapeHtml(m.id)}">
                        <div class="choice-card-title"><span>${escapeHtml(m.name)}</span><span class="font-mono text-xs">${escapeHtml(m.backend)}</span></div>
                        <div class="choice-card-desc">${gpus.length ? `共 ${gpus.length} 卡 · ${freeCnt} 卡空闲` : escapeHtml(m.hardware_summary || '点击选择')}</div>
                      </button>
                    `;
                  }).join('')}
                </div>
              </div>

              ${renderMachineHardwarePanel(ctx, selMachine, selectedGpuList.length)}

              ${probedGpus.length ? `
                <div class="field-group">
                  <label class="field-label"><span>点选本次执行 GPU 卡槽（自动推导 TP=${Math.max(1, selectedGpuList.length)}）</span><span class="font-mono text-xs text-subtle">当前：GPU ${escapeHtml(f.gpu_indices || '0')}</span></label>
                  <div class="choice-pills">
                    ${probedGpus.map((g) => {
                      const idxStr = String(g.index);
                      const picked = selectedGpuList.includes(idxStr);
                      const isFree = (g.memUsedMiB || 0) < 4096;
                      return `
                        <button type="button" class="choice-pill ${picked ? 'is-selected' : ''}" data-toggle-task-gpu="${idxStr}" style="font-family:var(--f-mono);${!picked && !isFree ? 'border-color:var(--c-warning);color:var(--c-warning-ink);' : ''}">
                          GPU ${idxStr} · ${isFree ? '空闲' : `${Math.round((g.memUsedMiB || 0) / 1024)}G已占`}
                        </button>
                      `;
                    }).join('')}
                  </div>
                </div>
              ` : `
                <div class="field-group">
                  <label class="field-label">GPU 卡号（逗号分隔）</label>
                  <input class="input-field font-mono" type="text" value="${escapeHtml(f.gpu_indices || '0')}" data-task-field="gpu_indices" />
                </div>
              `}

              <div class="field-group">
                <label class="field-label">本地模型权重 *</label>
                <div class="choice-pills">
                  ${weightOpts.map((w) => `
                    <button type="button" class="choice-pill ${f.weight_id === w.id ? 'is-selected' : ''}" data-pick-task="weight_id:${escapeHtml(w.id)}">${escapeHtml(w.name)}</button>
                  `).join('')}
                </div>
              </div>

              <div class="field-group">
                <label class="field-label">基础运行镜像 *</label>
                <div class="choice-pills">
                  ${images.map((i) => `
                    <button type="button" class="choice-pill ${f.base_image_id === i.id ? 'is-selected' : ''}" data-pick-task="base_image_id:${escapeHtml(i.id)}">${escapeHtml(i.name)}</button>
                  `).join('')}
                </div>
              </div>
            </div>
          </div>

          <!-- 3. 评测套件、对标基线与沙箱参数 -->
          ${showEval ? `
            <div class="eng-section">
              <div class="eng-section-head">
                <div class="form-section-title"><span class="form-section-num">3</span> Evalith 套件、基线与运行参数</div>
                <span class="form-section-sub">运行参数可选，不选则沿用项目/引擎默认</span>
              </div>
              <div class="eng-section-body flex-col" style="gap:14px;">
                <div class="field-group">
                  <div class="flex-between" style="margin-bottom:6px;">
                    <label class="field-label" style="margin:0;">Evalith 评测套件（内置 + 自定义）</label>
                    <button type="button" class="btn btn-sm" data-open-suite-form="new" data-suite-return-task="1">${icon('plus', 12)} 新建评测套件</button>
                  </div>
                  <div class="choice-grid-3">
                    ${suites.map((s) => `
                      <button type="button" class="choice-card ${f.suite_id === s.id ? 'is-selected' : ''}" data-pick-task="suite_id:${escapeHtml(s.id)}">
                        <div class="choice-card-title" style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                          <span class="font-mono" style="font-size:12px;">${escapeHtml(s.id)}</span>
                          ${s.isCustom ? `<span class="badge badge-info" style="font-size:10px;padding:1px 6px;">自定义</span>` : ''}
                        </div>
                        <div class="choice-card-desc">${s.gates || 0} 门控 · ${s.scenarios || 0} 场景${s.agentTrace ? ' · Agent轨迹' : ''}</div>
                      </button>
                    `).join('')}
                  </div>
                </div>

                <div class="field-group">
                  <label class="field-label"><span>对比基线报告 (--incumbent)</span><span class="text-xs text-subtle">${f.baseline_receipt_id ? '已选基线' : '不对比（首次实测）'}</span></label>
                  <div class="choice-pills">
                    <button type="button" class="choice-pill ${!f.baseline_receipt_id ? 'is-selected' : ''}" data-pick-task="baseline_receipt_id:">无基线（首次实测）</button>
                    ${receipts.slice(0, 8).map((r) => `
                      <button type="button" class="choice-pill ${f.baseline_receipt_id === r.id ? 'is-selected' : ''}" data-pick-task="baseline_receipt_id:${escapeHtml(r.id)}">${r.isAgentBaseline ? '★ ' : ''}${escapeHtml(r.id)} · ${escapeHtml(r.model)}</button>
                    `).join('')}
                  </div>
                </div>

                <div class="form-grid-2">
                  <div class="field-group">
                    <label class="field-label"><span>最大上下文长度</span><span class="text-xs text-subtle">${f.max_model_len ? '已锁定' : '按默认'}</span></label>
                    <div class="choice-pills">
                      ${[[8192, '8K'], [32768, '32K'], [65536, '64K'], [131072, '128K']].map(([v, l]) => `
                        <button type="button" class="choice-pill ${Number(f.max_model_len) === v ? 'is-selected' : ''}" data-pick-task="max_model_len:${v}">${l}</button>
                      `).join('')}
                    </div>
                  </div>
                  <div class="field-group">
                    <label class="field-label"><span>并发上限 (max_seqs)</span><span class="text-xs text-subtle">${f.max_seqs ? '已锁定' : '按默认'}</span></label>
                    <div class="choice-pills">
                      ${[1, 8, 16, 32, 64].map((c) => `
                        <button type="button" class="choice-pill ${Number(f.max_seqs) === c ? 'is-selected' : ''}" data-pick-task="max_seqs:${c}">C=${c}</button>
                      `).join('')}
                    </div>
                  </div>
                </div>

                <div class="flex-row" style="gap:16px;flex-wrap:wrap;">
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
                  <div class="field-group">
                    <label class="field-label">复用已有运行中沙箱（可选）</label>
                    <div class="choice-pills">
                      <button type="button" class="choice-pill ${!f.sandbox_id ? 'is-selected' : ''}" data-pick-task="sandbox_id:">自动拉全新隔离容器（推荐）</button>
                      ${activeSandboxes.map((s) => `
                        <button type="button" class="choice-pill ${f.sandbox_id === s.id ? 'is-selected' : ''}" data-pick-task="sandbox_id:${escapeHtml(s.id)}">${escapeHtml(s.name)} (GPU ${escapeHtml(s.gpu_indices)})</button>
                      `).join('')}
                    </div>
                  </div>
                ` : ''}
              </div>
            </div>
          ` : ''}

          <!-- 4. 组件版本锁定（胶囊列举，零下拉框） -->
          <div class="eng-section">
            <div class="eng-section-head">
              <div class="form-section-title"><span class="form-section-num">${showEval ? '4' : '3'}</span> 组件版本锁定（离线制品优先）</div>
            </div>
            <div class="eng-section-body flex-col" style="gap:12px;">
              <div class="field-group">
                <label class="field-label">XEngine 版本</label>
                <div class="choice-pills">
                  ${xengineVers.map((v) => `
                    <button type="button" class="choice-pill ${f.xengine_version_id === v.id ? 'is-selected' : ''}" data-pick-task="xengine_version_id:${escapeHtml(v.id)}">${escapeHtml(v.name)} (${escapeHtml(v.source_type || 'git')})</button>
                  `).join('')}
                </div>
              </div>
              <div class="form-grid-2">
                <div class="field-group">
                  <label class="field-label">Evalith 裁判版本</label>
                  <div class="choice-pills">
                    ${evalithVers.map((v) => `
                      <button type="button" class="choice-pill ${f.evalith_version_id === v.id ? 'is-selected' : ''}" data-pick-task="evalith_version_id:${escapeHtml(v.id)}">${escapeHtml(v.name)}</button>
                    `).join('')}
                  </div>
                </div>
                <div class="field-group">
                  <label class="field-label">Evolith 版本</label>
                  <div class="choice-pills">
                    ${evolithVers.map((v) => `
                      <button type="button" class="choice-pill ${f.evolith_version_id === v.id ? 'is-selected' : ''}" data-pick-task="evolith_version_id:${escapeHtml(v.id)}">${escapeHtml(v.name)}</button>
                    `).join('')}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- 右侧粘性执行核对面板 -->
        <div class="eng-section" style="position:sticky;top:16px;">
          <div class="eng-section-head">
            <h3 style="font-size:14px;font-weight:700;margin:0;color:var(--c-ink);">执行清单与风险核对</h3>
            ${busySelectedGpus.length ? statusTag('所选卡已占用', 'warning', false) : statusTag('可执行', 'success', false)}
          </div>
          <div class="eng-section-body flex-col" style="gap:12px;font-size:12.5px;">
            <div class="eng-soft-block flex-col" style="gap:6px;">
              <div class="flex-between"><span class="text-muted">算力机</span><strong class="font-mono">${escapeHtml(selMachine?.name || '未选')}</strong></div>
              <div class="flex-between"><span class="text-muted">权重</span><strong class="truncate" style="max-width:170px;">${escapeHtml(selWeight?.name || '未选')}</strong></div>
              <div class="flex-between"><span class="text-muted">GPU / TP</span><strong class="font-mono">GPU ${escapeHtml(f.gpu_indices || '0')} (TP=${Math.max(1, selectedGpuList.length)})</strong></div>
              ${showEval ? `<div class="flex-between"><span class="text-muted">Suite</span><strong class="font-mono">${escapeHtml(f.suite_id || 'quick_smoke')}</strong></div>` : ''}
            </div>

            ${busySelectedGpus.length ? `
              <div style="padding:8px 10px;border-radius:8px;background:var(--c-warning-bg);color:var(--c-warning-ink);font-size:12px;">
                ⚠ GPU ${busySelectedGpus.map((g) => g.index).join(',')} 当前显存已占用，建议改选绿色空闲卡槽以免启动被阻断。
              </div>
            ` : ''}

            <div class="text-xs text-muted">本次将真实执行的步骤：</div>
            <ol style="margin:0;padding-left:18px;font-size:12px;line-height:1.75;color:var(--c-ink-2);">
              <li>锁定离线制品 SHA256 / Git SHA 并零外网下发</li>
              <li>挂载锁定版 Worker 执行 <code>capabilities --json</code></li>
              ${!isOnlyPreflight ? `
                <li>校验通过后在 GPU ${escapeHtml(f.gpu_indices || '0')} 拉起隔离沙箱</li>
                <li>执行 <code>evalith run --suite ${escapeHtml(f.suite_id)}</code>${f.baseline_receipt_id ? ' 对比基线' : ''}</li>
                <li>ReceiptV1 入库${selCamp ? `并回写项目「${escapeHtml(selCamp.name)}」` : ''}${f.keep_sandbox_for_review ? '，保留沙箱进验收台' : '，自动释卡'}</li>
              ` : '<li>仅输出能力预检与 Day-0 判定，不占卡</li>'}
            </ol>

            <div style="border-top:1px solid var(--c-border-light, var(--c-border));padding-top:12px;display:flex;flex-direction:column;gap:8px;">
              <button type="button" class="btn btn-primary" style="width:100%;justify-content:center;" data-submit-task="1">${icon('play', 14)} 立即启动真实执行</button>
              <button type="button" class="btn" style="width:100%;justify-content:center;" data-close-task-create="1">取消返回</button>
            </div>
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
  const liveTask = tasks.find((t) => t.status === 'running' || t.status === 'queued')
    || tasks.find((t) => (ctx.data.day0Runs || []).some((r) => r.task_id === t.id && ['queued', 'running', 'paused'].includes(r.status)));

  return `
    <div class="page-body">
      ${liveTask ? `
        <div class="eng-section" style="margin-bottom:16px;border-color:var(--c-primary-20);">
          <div class="eng-section-head">
            <div class="flex-row" style="gap:8px;flex-wrap:wrap;">
              ${taskStatusTag(liveTask.status)}
              <strong style="font-size:14.5px;">${escapeHtml(liveTask.name)}</strong>
              ${neutralTag(MODE_LABELS[liveTask.task_mode] || liveTask.task_mode)}
              ${verdictBadge(liveTask.verdict_status)}
            </div>
            <div class="flex-row" style="gap:6px;">
              <button type="button" class="btn btn-sm btn-primary" data-open-task-detail="${escapeHtml(liveTask.id)}">进入全宽实时工作台 →</button>
              ${liveTask.result_receipt_id ? `<button type="button" class="btn btn-sm" data-goto-review="${escapeHtml(liveTask.result_receipt_id)}">去人工验收台</button>` : ''}
            </div>
          </div>
          <div class="eng-section-body">
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;">
              ${deriveTaskSteps(liveTask).map((st, idx) => `
                <div class="eng-flow-step is-${st.state === 'error' ? 'warning' : st.state}">
                  <div class="flex-row" style="gap:6px;">
                    <span class="eng-step-dot is-${st.state === 'error' ? 'warning' : st.state}"></span>
                    <span class="font-mono text-xs text-subtle">0${idx + 1}</span>
                  </div>
                  <div class="text-xs" style="font-weight:600;color:var(--c-ink);">${escapeHtml(st.label)}</div>
                </div>
              `).join('')}
            </div>
          </div>
        </div>
      ` : ''}

      <div class="eng-section">
        <div class="eng-section-head">
          <div class="pill-tabs">
            ${[['all', `全部 (${tasks.length})`], ['running', '执行中'], ['review', '待验收'], ['done', '已结束']].map(([k, l]) => `
              <button type="button" class="pill-tab ${filter === k ? 'active' : ''}" data-tf-tab="${k}">${l}</button>
            `).join('')}
          </div>
          <span class="text-xs text-muted">点击任意任务名称即可进入全宽双栏实时工作台</span>
        </div>
        ${list.length === 0 ? emptyState({
          title: '暂无执行任务记录',
          description: '在「优化项目」中点击「校验与首次基线」或新建执行任务即可开始真实执行。',
          actionHtml: `<button type="button" class="btn btn-primary" data-task-view="create">${icon('play', 14)} 新建执行任务</button>`,
        }) : `
          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th>任务名称 / 所属项目</th>
                  <th>阶段与套件</th>
                  <th>机器 / 卡槽</th>
                  <th>状态与 Day-0 Agent</th>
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
                        ? `Agent 第${latestD0.current_step || 0}步`
                        : latestD0.status === 'paused'
                          ? '已暂停 · 可续跑'
                          : latestD0.validation_ok
                            ? `Day-0 通过 #${latestD0.attempt_no}`
                            : `Day-0 #${latestD0.attempt_no}`,
                      ['queued', 'running'].includes(latestD0.status) ? 'navy' : latestD0.validation_ok ? 'success' : 'warning',
                      ['queued', 'running'].includes(latestD0.status),
                    )
                    : '';
                  return `
                    <tr>
                      <td>
                        <button type="button" class="cell-primary-link" style="font-weight:600;text-align:left;" data-open-task-detail="${escapeHtml(t.id)}">${escapeHtml(t.name)}</button>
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
                        <div class="flex-row flex-wrap" style="gap:5px;">${taskStatusTag(t.status)} ${d0Tag} ${verdictBadge(t.verdict_status)}</div>
                        <div class="text-xs text-muted" style="margin-top:2px;">${escapeHtml(t.current_step || '')}</div>
                      </td>
                      <td class="font-mono text-xs text-subtle">${fmtDate(t.updated_at)}</td>
                      <td class="col-actions">
                        <div class="flex-row" style="justify-content:flex-end;gap:4px;">
                          <button type="button" class="btn btn-sm btn-primary" data-open-task-detail="${escapeHtml(t.id)}">工作台</button>
                          ${t.result_receipt_id ? `<button type="button" class="btn btn-sm" data-goto-review="${escapeHtml(t.result_receipt_id)}">验收</button>` : ''}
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
      <div class="eng-section">
        <div class="eng-section-head">
          <div>
            <h3 style="font-size:14.5px;font-weight:700;margin:0;color:var(--c-ink);">受管沙箱容器（仅管理 xforge-sbx-* 前缀）</h3>
            <div class="text-xs text-muted" style="margin-top:2px;">自动隔离端口、4 小时超时自动释卡、人工签核通过立即释卡，绝不干扰宿主机已有业务容器</div>
          </div>
          <button type="button" class="btn btn-primary btn-sm" data-open-sandbox-form="1">${icon('plus', 13)} 手动拉起受管沙箱</button>
        </div>
        ${sandboxes.length === 0 ? emptyState({
          title: '当前无受管沙箱容器',
          description: '在优化项目中启动「校验 + 首次部署立基线」或「正式回归验收」时会自动拉起并托管受管沙箱。',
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
      target_gpu_count: existing.target_gpu_count || 1,
      gpu_indices: existing.gpu_indices || '0',
      parallel_strategy: existing.parallel_strategy || 'TP',
      target_context_len: existing.target_context_len || 32768,
      kv_pool_gb: existing.kv_pool_gb ?? '',
      kv_cache_dtype: existing.kv_cache_dtype || 'bf16',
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
  const mWeights = weights.filter((w) => !defM || w.machine_id === defM.id);
  const defW = mWeights[0] || weights[0];
  return {
    editId: 'new',
    name: defW ? `${defW.name} 性能优化` : '新推理引擎优化项目',
    trigger_source: trigger || 'initial_onboarding',
    machine_id: defM?.id || '',
    weight_id: defW?.id || '',
    base_image_id: images.find((i) => i.is_default)?.id || images[0]?.id || '',
    xengine_version_id: cvs.find((c) => c.component === 'xengine' && c.is_default)?.id || '',
    evalith_version_id: cvs.find((c) => c.component === 'evalith' && c.is_default)?.id || '',
    evolith_version_id: cvs.find((c) => c.component === 'evolith' && c.is_default)?.id || '',
    // All optimization parameters default to null (unset = free to optimize)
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
    ladder_level: preset?.ladder_level || 'L1',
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
  const selMachine = machines.find((m) => m.id === f.machine_id);
  const mWeights = weights.filter((w) => !f.machine_id || w.machine_id === f.machine_id);
  const weightOpts = mWeights.length ? mWeights : weights;
  const selWeight = weights.find((w) => w.id === f.weight_id);
  const storageProbe = selMachine ? (ctx.ui.storageProbes || {})[selMachine.id] : null;

  // Real-time 6-term GPU memory & inference sizing calculation
  const sizing = computeLiveSizing(selMachine, selWeight, f, storageProbe);
  const arch = sizing.arch;
  const mb = sizing.memBreakdown;
  const rec = sizing.recommendation;
  const perf = sizing.perfEstimate;

  const triggers = [
    { id: 'initial_onboarding', title: '首次接入部署与基线优化', desc: '先校验能力并完成首次部署立基线，再按物理极限逐轮优化' },
    { id: 'tester_report', title: '测试人员报告驱动优化', desc: '导入测试人员提供的现网/竞品报告，以超越该报告为明确目标' },
    { id: 'review_rejection', title: '验收退回持续优化', desc: '基于验收退回的问题单与复现场景继续多轮调优' },
  ];

  const statusMeta = sizing.status === 'error'
    ? { label: '超出当前硬件极限', tone: 'error' }
    : sizing.status === 'warn'
      ? { label: '显存/容量偏紧，存在风险', tone: 'warning' }
      : { label: '当前硬件满足部署要求', tone: 'success' };

  const segPct = (v) => Math.min(100, (v / Math.max(1, sizing.vramPerGpu)) * 100).toFixed(1);

  return `
    <div class="page-body">
      <div class="subpage-header">
        <div>
          <h2 style="font-size:18px;font-weight:700;margin:0;">${isEdit ? `编辑优化项目 · ${escapeHtml(f.name)}` : '新建优化项目 · 推理部署资源预估与起始配置'}</h2>
          <div class="text-xs text-muted" style="margin-top:3px;">仅算力机、模型权重与基础镜像为必选锚点；其余所有参数均默认不限定（留给优化阶段自由调优），点击即可锁定、再次点击取消。</div>
        </div>
        <div class="flex-row" style="gap:8px;flex-wrap:wrap;">
          <div class="pill-tabs" role="tablist">
            <button type="button" class="pill-tab ${tier === 'basic' ? 'active' : ''}" data-pick-sizing-tier="basic">基础配置（推荐）</button>
            <button type="button" class="pill-tab ${tier === 'advanced' ? 'active' : ''}" data-pick-sizing-tier="advanced">高级配置</button>
            <button type="button" class="pill-tab ${tier === 'expert' ? 'active' : ''}" data-pick-sizing-tier="expert">专家配置</button>
          </div>
          <button type="button" class="btn" data-task-view="campaigns">返回</button>
          <button type="button" class="btn btn-primary" data-submit-campaign="${isEdit ? escapeHtml(f.editId) : 'new'}">${isEdit ? '保存项目' : '创建优化项目'}</button>
        </div>
      </div>

      <div style="display:grid;grid-template-columns:minmax(0,1.95fr) minmax(330px,1.05fr);gap:18px;align-items:start;">
        <!-- 左栏：三级渐进式配置 -->
        <div class="flex-col" style="gap:16px;">
          ${tier === 'basic' ? `
            <!-- 基础配置 1：目标资产与自动解析模型架构 -->
            <div class="eng-section">
              <div class="eng-section-head">
                <div class="form-section-title"><span class="form-section-num">1</span> 目标算力机、模型与运行镜像</div>
                <span class="form-section-sub">模型 9 项架构参数自动读取，无需手填</span>
              </div>
              <div class="eng-section-body flex-col" style="gap:14px;">
                <div class="field-group">
                  <label class="field-label">优化项目名称 *</label>
                  <input class="input-field" type="text" value="${escapeHtml(f.name || '')}" placeholder="例如：MiMo-V2.6-Distill-Qwen-9B 性能优化" data-subform="campaign" data-sub-field="name" />
                </div>

                ${!isEdit ? `
                  <div class="field-group">
                    <label class="field-label">触发来源</label>
                    <div class="choice-grid-3">
                      ${triggers.map((tr) => `
                        <button type="button" class="choice-card ${f.trigger_source === tr.id ? 'is-selected' : ''}" data-pick-subform="campaign:trigger_source:${tr.id}">
                          <div class="choice-card-title">${escapeHtml(tr.title)}</div>
                          <div class="choice-card-desc">${escapeHtml(tr.desc)}</div>
                        </button>
                      `).join('')}
                    </div>
                  </div>
                ` : ''}

                <div class="field-group">
                  <label class="field-label">目标算力机器 *</label>
                  <div class="choice-grid-3">
                    ${machines.map((m) => {
                      const sel = f.machine_id === m.id;
                      const gpus = getMachineProbe(m)?.gpus || [];
                      const freeCnt = gpus.filter((g) => (g.memUsedMiB || 0) < 4096).length;
                      return `
                        <button type="button" class="choice-card ${sel ? 'is-selected' : ''}" ${isEdit ? 'disabled' : ''} data-pick-subform="campaign:machine_id:${escapeHtml(m.id)}">
                          <div class="choice-card-title"><span>${escapeHtml(m.name)}</span><span class="font-mono text-xs">${escapeHtml(m.backend)}</span></div>
                          <div class="choice-card-desc">${gpus.length ? `${gpus.length} 卡 · ${freeCnt} 卡空闲` : escapeHtml(m.hardware_summary || '算力节点')}</div>
                        </button>
                      `;
                    }).join('')}
                  </div>
                </div>

                ${renderMachineHardwarePanel(ctx, selMachine, f.target_gpu_count)}

                <div class="field-group">
                  <label class="field-label">目标模型权重 *</label>
                  <div class="choice-pills">
                    ${weightOpts.map((w) => `
                      <button type="button" class="choice-pill ${f.weight_id === w.id ? 'is-selected' : ''}" ${isEdit ? 'disabled' : ''} data-pick-subform="campaign:weight_id:${escapeHtml(w.id)}">${escapeHtml(w.name)}</button>
                    `).join('')}
                  </div>
                </div>

                <!-- 自动识别的 9 项模型架构只读条 -->
                <div class="eng-soft-block">
                  <div class="flex-between" style="margin-bottom:6px;flex-wrap:wrap;gap:6px;">
                    <span class="text-xs" style="font-weight:600;color:var(--c-ink);">自动识别模型特征（${arch.hasInspected ? '已解析 config.json' : '按名称估算'}）</span>
                    <div class="flex-row" style="gap:6px;">
                      ${statusTag(arch.archKind, 'info', false)}
                      ${arch.isMultimodal ? neutralTag('多模态') : neutralTag('纯文本')}
                    </div>
                  </div>
                  <div class="flex-row" style="gap:14px;flex-wrap:wrap;font-size:11.5px;color:var(--c-ink-2);font-family:var(--f-mono);">
                    <span>规模 ${arch.paramsB}B${arch.isMoe ? ` (激活 ${arch.activeParamsB}B · ${arch.numExperts}E/Top${arch.expertsTopK})` : ''}</span>
                    <span>权重 ~${arch.baseWeightGb}GB (${escapeHtml(arch.dtypeRaw)})</span>
                    <span>${arch.numLayers} 层 · H=${arch.hiddenSize}</span>
                    <span>Heads ${arch.numHeads} / KV ${arch.numKvHeads} · Dim ${arch.headDim}</span>
                    ${arch.isMla ? `<span>MLA kv_lora=${arch.kvLoraRank}</span>` : ''}
                    <span>KV ~${sizing.kvPer1kMb} MB / 1K tok</span>
                  </div>
                </div>

                <div class="field-group">
                  <label class="field-label">基础运行镜像</label>
                  <div class="choice-pills">
                    ${images.map((i) => `
                      <button type="button" class="choice-pill ${f.base_image_id === i.id ? 'is-selected' : ''}" data-pick-subform="campaign:base_image_id:${escapeHtml(i.id)}">${escapeHtml(i.name)}</button>
                    `).join('')}
                  </div>
                </div>
              </div>
            </div>

            <!-- 基础配置 2：推理负载特征 -->
            <div class="eng-section">
              <div class="eng-section-head">
                <div class="form-section-title"><span class="form-section-num">2</span> 推理负载特征</div>
                <span class="form-section-sub">并发数决定活跃 KV，QPS 与输入/输出长度决定算力与延迟</span>
              </div>
              <div class="eng-section-body flex-col" style="gap:14px;">
                <div class="form-grid-2">
                  <div class="field-group">
                    <label class="field-label"><span>最大上下文长度</span><span class="text-xs text-subtle">${f.target_context_len != null && f.target_context_len !== '' ? '已锁定' : '不限定 · 可调优'}</span></label>
                    <div class="flex-row" style="gap:6px;flex-wrap:wrap;">
                      <div class="choice-pills">
                        ${[[8192, '8K'], [32768, '32K'], [65536, '64K'], [131072, '128K'], [262144, '256K']].map(([val, lbl]) => `
                          <button type="button" class="choice-pill ${f.target_context_len != null && Number(f.target_context_len) === val ? 'is-selected' : ''}" data-pick-subform="campaign:target_context_len:${val}">${lbl}</button>
                        `).join('')}
                      </div>
                      <input class="input-field font-mono" style="width:94px;height:32px;" type="number" placeholder="不限定" value="${f.target_context_len != null ? escapeHtml(String(f.target_context_len)) : ''}" data-subform="campaign" data-sub-field="target_context_len" />
                    </div>
                  </div>
                  <div class="field-group">
                    <label class="field-label"><span>目标并发数</span><span class="text-xs text-subtle">${f.target_concurrency != null && f.target_concurrency !== '' ? '已锁定' : '不限定 · 可调优'}</span></label>
                    <div class="flex-row" style="gap:6px;flex-wrap:wrap;">
                      <div class="choice-pills">
                        ${[1, 8, 16, 32, 64, 128].map((c) => `
                          <button type="button" class="choice-pill ${f.target_concurrency != null && Number(f.target_concurrency) === c ? 'is-selected' : ''}" data-pick-subform="campaign:target_concurrency:${c}">${c}</button>
                        `).join('')}
                      </div>
                      <input class="input-field font-mono" style="width:74px;height:32px;" type="number" placeholder="不限定" value="${f.target_concurrency != null ? escapeHtml(String(f.target_concurrency)) : ''}" data-subform="campaign" data-sub-field="target_concurrency" />
                    </div>
                  </div>
                </div>

                <div class="form-grid-2">
                  <div class="field-group">
                    <label class="field-label"><span>平均输入 Token</span><span class="text-xs text-subtle">${s.avg_input_tokens != null ? '已锁定' : '不限定'}</span></label>
                    <div class="choice-pills">
                      ${[[1024, '1K'], [4096, '4K'], [8192, '8K'], [16384, '16K'], [32768, '32K']].map(([v, l]) => `
                        <button type="button" class="choice-pill ${s.avg_input_tokens != null && Number(s.avg_input_tokens) === v ? 'is-selected' : ''}" data-pick-sizing="avg_input_tokens:${v}">${l}</button>
                      `).join('')}
                    </div>
                  </div>
                  <div class="field-group">
                    <label class="field-label"><span>平均输出 Token</span><span class="text-xs text-subtle">${s.avg_output_tokens != null ? '已锁定' : '不限定'}</span></label>
                    <div class="choice-pills">
                      ${[[256, '256'], [512, '512'], [1024, '1K'], [2048, '2K'], [4096, '4K']].map(([v, l]) => `
                        <button type="button" class="choice-pill ${s.avg_output_tokens != null && Number(s.avg_output_tokens) === v ? 'is-selected' : ''}" data-pick-sizing="avg_output_tokens:${v}">${l}</button>
                      `).join('')}
                    </div>
                  </div>
                </div>

                <div class="form-grid-2">
                  <div class="field-group">
                    <label class="field-label"><span>请求到达速率 (QPS)</span><span class="text-xs text-subtle">${s.target_qps != null && s.target_qps !== '' ? '已锁定' : '不限定'}</span></label>
                    <div class="flex-row" style="gap:6px;flex-wrap:wrap;">
                      <div class="choice-pills">
                        ${[1, 5, 10, 20, 50].map((q) => `
                          <button type="button" class="choice-pill ${s.target_qps != null && Number(s.target_qps) === q ? 'is-selected' : ''}" data-pick-sizing="target_qps:${q}">${q} QPS</button>
                        `).join('')}
                      </div>
                      <input class="input-field font-mono" style="width:74px;height:32px;" type="number" step="0.5" placeholder="不限定" value="${s.target_qps != null ? escapeHtml(String(s.target_qps)) : ''}" data-sizing-field="target_qps" />
                    </div>
                  </div>
                  <div class="field-group">
                    <label class="field-label"><span>Prefix Cache 命中率</span><span class="text-xs text-subtle">${s.prefix_cache_hit_rate != null ? '已锁定' : '不限定'}</span></label>
                    <div class="choice-pills">
                      ${[0, 30, 50, 70, 90].map((h) => `
                        <button type="button" class="choice-pill ${s.prefix_cache_hit_rate != null && Number(s.prefix_cache_hit_rate) === h ? 'is-selected' : ''}" data-pick-sizing="prefix_cache_hit_rate:${h}">${h}%</button>
                      `).join('')}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <!-- 基础配置 3：部署卡数、KV 精度与分级外置卸载 -->
            <div class="eng-section">
              <div class="eng-section-head">
                <div class="form-section-title"><span class="form-section-num">3</span> 部署卡数、KV 精度与分级卸载挂载</div>
                <span class="form-section-sub">外置 KV 扩展复用容量，但不替代 GPU 活跃 KV</span>
              </div>
              <div class="eng-section-body flex-col" style="gap:14px;">
                <div class="form-grid-2">
                  <div class="field-group">
                    <label class="field-label"><span>部署卡数${getMachineProbe(selMachine)?.gpus?.length ? `（本机共 ${getMachineProbe(selMachine).gpus.length} 卡）` : ''}</span><span class="text-xs text-subtle">${f.target_gpu_count != null && f.target_gpu_count !== '' ? '已锁定' : '不限定 · 按推荐'}</span></label>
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
                      <input class="input-field font-mono" style="width:74px;height:32px;" type="number" min="1" max="${getMachineProbe(selMachine)?.gpus?.length || 64}" placeholder="不限定" value="${f.target_gpu_count != null ? escapeHtml(String(f.target_gpu_count)) : ''}" data-subform="campaign" data-sub-field="target_gpu_count" />
                    </div>
                  </div>
                  <div class="field-group">
                    <label class="field-label"><span>KV Cache 精度</span><span class="text-xs text-subtle">${f.kv_cache_dtype ? '已锁定' : '不限定 · 可调优'}</span></label>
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
              <div class="eng-section">
                <div class="eng-section-head">
                  <div class="form-section-title"><span class="form-section-num">4</span> 测试人员初始测试报告</div>
                  <span class="form-section-sub">粘贴后创建时自动解析 TTFT / TPOT / 吞吐 / 并发</span>
                </div>
                <div class="eng-section-body form-grid-2">
                  <div class="field-group">
                    <label class="field-label">报告标题</label>
                    <input class="input-field" type="text" value="${escapeHtml(f.initial_report_title || '')}" data-subform="campaign" data-sub-field="initial_report_title" />
                  </div>
                  <div class="field-group">
                    <label class="field-label">对标 / 被测引擎</label>
                    <input class="input-field" type="text" value="${escapeHtml(f.initial_report_engine || 'vLLM')}" data-subform="campaign" data-sub-field="initial_report_engine" />
                  </div>
                  <div class="field-group" style="grid-column:span 2;">
                    <label class="field-label">粘贴原始测试报告（Markdown / 文本 / JSON）</label>
                    <textarea class="textarea-field font-mono" rows="3" placeholder="例：vLLM 0.33 在 32K 上下文 concurrency=16 时 TTFT 1850ms，TPOT 52ms，吞吐 420 tok/s…" data-subform="campaign" data-sub-field="initial_report_raw_text">${escapeHtml(f.initial_report_raw_text || '')}</textarea>
                  </div>
                </div>
              </div>
            ` : ''}
          ` : tier === 'advanced' ? `
            <!-- 高级配置：量化精度 + 并行拓扑 + 引擎优化 + 外置后端 -->
            <div class="eng-section">
              <div class="eng-section-head">
                <div class="form-section-title"><span class="form-section-num">A1</span> 权重与计算精度</div>
                <span class="form-section-sub">权重精度与 KV Cache 精度独立配置</span>
              </div>
              <div class="eng-section-body flex-col" style="gap:14px;">
                <div class="field-group">
                  <label class="field-label">权重量化方式</label>
                  <div class="choice-pills">
                    ${[['none', '无额外量化 (按权重原样)'], ['fp8', 'FP8'], ['awq', 'AWQ (INT4)'], ['gptq', 'GPTQ (INT4)'], ['int8', 'INT8'], ['int4', 'INT4']].map(([k, l]) => `
                      <button type="button" class="choice-pill ${s.weight_quant === k ? 'is-selected' : ''}" data-pick-sizing="weight_quant:${k}">${l}</button>
                    `).join('')}
                  </div>
                </div>
                <div class="form-grid-2">
                  <div class="field-group">
                    <label class="field-label">量化粒度</label>
                    <div class="choice-pills">
                      ${[['per_tensor', 'Per-Tensor'], ['per_channel', 'Per-Channel'], ['per_group', 'Per-Group']].map(([k, l]) => `
                        <button type="button" class="choice-pill ${s.quant_granularity === k ? 'is-selected' : ''}" data-pick-sizing="quant_granularity:${k}">${l}</button>
                      `).join('')}
                    </div>
                  </div>
                  <div class="field-group">
                    <label class="field-label">激活计算精度</label>
                    <div class="choice-pills">
                      ${['bf16', 'fp16', 'fp8'].map((k) => `
                        <button type="button" class="choice-pill ${s.activation_dtype === k ? 'is-selected' : ''}" data-pick-sizing="activation_dtype:${k}">${k.toUpperCase()}</button>
                      `).join('')}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div class="eng-section">
              <div class="eng-section-head">
                <div class="form-section-title"><span class="form-section-num">A2</span> 并行部署拓扑（受模型架构与卡数约束）</div>
                <span class="form-section-sub">${arch.isMoe ? '当前为 MoE 架构，支持 EP 专家并行' : '当前为非 MoE 架构，EP 自动锁定为 1'}</span>
              </div>
              <div class="eng-section-body flex-col" style="gap:14px;">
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
                    <label class="field-label"><span>单机 / 跨节点</span><span class="text-xs text-subtle">${s.multi_node != null ? '已锁定' : '不限定'}</span></label>
                    <div class="choice-pills">
                      <button type="button" class="choice-pill ${s.multi_node === false ? 'is-selected' : ''}" data-pick-sizing="multi_node:false">单机部署</button>
                      <button type="button" class="choice-pill ${s.multi_node === true ? 'is-selected' : ''}" data-pick-sizing="multi_node:true">多机跨节点</button>
                    </div>
                  </div>
                </div>
                <div class="form-grid-3">
                  <div class="field-group">
                    <label class="field-label"><span>TP 张量并行</span><span class="text-xs text-subtle">${s.tp_size != null ? '已锁定' : '不限定'}</span></label>
                    <div class="choice-pills">
                      ${[1, 2, 4, 8].map((n) => `
                        <button type="button" class="choice-pill ${s.tp_size != null && Number(s.tp_size) === n ? 'is-selected' : ''}" data-pick-sizing="tp_size:${n}">${n}</button>
                      `).join('')}
                    </div>
                  </div>
                  <div class="field-group">
                    <label class="field-label"><span>PP 流水线并行</span><span class="text-xs text-subtle">${s.pp_size != null ? '已锁定' : '不限定'}</span></label>
                    <div class="choice-pills">
                      ${[1, 2, 4].map((n) => `
                        <button type="button" class="choice-pill ${s.pp_size != null && Number(s.pp_size) === n ? 'is-selected' : ''}" data-pick-sizing="pp_size:${n}">${n}</button>
                      `).join('')}
                    </div>
                  </div>
                  <div class="field-group">
                    <label class="field-label"><span>DP 数据并行</span><span class="text-xs text-subtle">${s.dp_size != null ? '已锁定' : '不限定'}</span></label>
                    <div class="choice-pills">
                      ${[1, 2, 4].map((n) => `
                        <button type="button" class="choice-pill ${s.dp_size != null && Number(s.dp_size) === n ? 'is-selected' : ''}" data-pick-sizing="dp_size:${n}">${n}</button>
                      `).join('')}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div class="eng-section">
              <div class="eng-section-head">
                <div class="form-section-title"><span class="form-section-num">A3</span> 引擎优化与外置 KV 后端</div>
              </div>
              <div class="eng-section-body flex-col" style="gap:14px;">
                <div class="field-group">
                  <label class="field-label">Attention Backend</label>
                  <div class="choice-pills">
                    ${[['auto', '自动选择'], ['flash_attn', 'FlashAttention'], ['flashinfer', 'FlashInfer'], ['paged_attn', 'PagedAttention']].map(([k, l]) => `
                      <button type="button" class="choice-pill ${s.attention_backend === k ? 'is-selected' : ''}" data-pick-sizing="attention_backend:${k}">${l}</button>
                    `).join('')}
                  </div>
                </div>
                <div class="field-group">
                  <label class="field-label"><span>运行时优化开关（三态点击：不限定 → 强制开启 ✓ → 强制关闭 ✕）</span></label>
                  <div class="choice-pills">
                    ${[['enable_cuda_graph', 'CUDA Graph'], ['enable_chunked_prefill', 'Chunked Prefill'], ['enable_continuous_batching', 'Continuous Batching'], ['enable_prefix_caching', 'Prefix Caching']].map(([k, l]) => {
                      const st = s[k];
                      const cls = st === true ? 'is-selected' : '';
                      const sty = st === false ? 'border-color:var(--c-error);color:var(--c-error-ink);background:var(--c-error-bg);' : '';
                      const prefix = st === true ? '✓ ' : st === false ? '✕ 禁用 ' : '';
                      return `<button type="button" class="choice-pill ${cls}" style="${sty}" data-toggle-sizing="${k}">${prefix}${l}</button>`;
                    }).join('')}
                  </div>
                </div>
                <div class="form-grid-2">
                  <div class="field-group">
                    <label class="field-label">外置 KV 后端框架</label>
                    <div class="choice-pills">
                      ${[['native', '原生卸载'], ['lmcache', 'LMCache'], ['mooncake', 'Mooncake'], ['nixl', 'NIXL'], ['yanrong_direct', '焱融直连']].map(([k, l]) => `
                        <button type="button" class="choice-pill ${s.external_kv_backend === k ? 'is-selected' : ''}" data-pick-sizing="external_kv_backend:${k}">${l}</button>
                      `).join('')}
                    </div>
                  </div>
                  <div class="field-group">
                    <label class="field-label">KV 迁移策略</label>
                    <div class="choice-pills">
                      ${[['tiered', '分层缓存 (HBM→CPU→存储)'], ['gpu_to_cpu', 'GPU→CPU'], ['gpu_to_remote', 'GPU→远端存储']].map(([k, l]) => `
                        <button type="button" class="choice-pill ${s.kv_migration_policy === k ? 'is-selected' : ''}" data-pick-sizing="kv_migration_policy:${k}">${l}</button>
                      `).join('')}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          ` : `
            <!-- 专家配置：Block Size / 传输协议 / 淘汰与调度 / 本地 Git -->
            <div class="eng-section">
              <div class="eng-section-head">
                <div class="form-section-title"><span class="form-section-num">E1</span> KV 传输架构与淘汰策略</div>
                <span class="form-section-sub">面向 LMCache / Mooncake / NIXL 与 RDMA 深度调优</span>
              </div>
              <div class="eng-section-body flex-col" style="gap:14px;">
                <div class="form-grid-3">
                  <div class="field-group">
                    <label class="field-label">KV Block Size</label>
                    <div class="choice-pills">
                      ${[16, 32, 64].map((b) => `
                        <button type="button" class="choice-pill ${Number(s.kv_block_size) === b ? 'is-selected' : ''}" data-pick-sizing="kv_block_size:${b}">${b}</button>
                      `).join('')}
                    </div>
                  </div>
                  <div class="field-group">
                    <label class="field-label">传输协议</label>
                    <div class="choice-pills">
                      ${[['tcp', 'TCP'], ['rdma', 'RDMA (RoCE/IB)']].map(([k, l]) => `
                        <button type="button" class="choice-pill ${s.kv_transport === k ? 'is-selected' : ''}" data-pick-sizing="kv_transport:${k}">${l}</button>
                      `).join('')}
                    </div>
                  </div>
                  <div class="field-group">
                    <label class="field-label">网络带宽</label>
                    <div class="choice-pills">
                      ${[25, 100, 200, 400].map((bw) => `
                        <button type="button" class="choice-pill ${Number(s.network_bw_gbps) === bw ? 'is-selected' : ''}" data-pick-sizing="network_bw_gbps:${bw}">${bw}GbE</button>
                      `).join('')}
                    </div>
                  </div>
                </div>
                <div class="form-grid-3">
                  <div class="field-group">
                    <label class="field-label">缓存淘汰策略</label>
                    <div class="choice-pills">
                      ${[['lru', 'LRU'], ['lfu', 'LFU']].map(([k, l]) => `
                        <button type="button" class="choice-pill ${s.eviction_policy === k ? 'is-selected' : ''}" data-pick-sizing="eviction_policy:${k}">${l}</button>
                      `).join('')}
                    </div>
                  </div>
                  <div class="field-group">
                    <label class="field-label">KV 命中加载策略</label>
                    <div class="choice-pills">
                      ${[['on_demand', '按需加载'], ['prefetch', '异步预取']].map(([k, l]) => `
                        <button type="button" class="choice-pill ${s.kv_fetch_policy === k ? 'is-selected' : ''}" data-pick-sizing="kv_fetch_policy:${k}">${l}</button>
                      `).join('')}
                    </div>
                  </div>
                  <div class="field-group">
                    <label class="field-label">并发传输流数</label>
                    <div class="choice-pills">
                      ${[2, 4, 8, 16].map((c) => `
                        <button type="button" class="choice-pill ${Number(s.kv_transfer_concurrency) === c ? 'is-selected' : ''}" data-pick-sizing="kv_transfer_concurrency:${c}">${c}</button>
                      `).join('')}
                    </div>
                  </div>
                </div>
                <div class="form-grid-2">
                  <div class="field-group">
                    <label class="field-label">Scheduler max_num_batched_tokens</label>
                    <div class="choice-pills">
                      ${[2048, 4096, 8192, 16384].map((t) => `
                        <button type="button" class="choice-pill ${Number(s.max_num_batched_tokens) === t ? 'is-selected' : ''}" data-pick-sizing="max_num_batched_tokens:${t}">${t}</button>
                      `).join('')}
                    </div>
                  </div>
                  <div class="field-group">
                    <label class="field-label"><span>投机解码 (Speculative Decoding / MTP)</span><span class="text-xs text-subtle">${s.enable_speculative != null ? '已锁定' : '不限定'}</span></label>
                    <div class="choice-pills">
                      <button type="button" class="choice-pill ${s.enable_speculative === false ? 'is-selected' : ''}" data-pick-sizing="enable_speculative:false">强制关闭</button>
                      <button type="button" class="choice-pill ${s.enable_speculative === true ? 'is-selected' : ''}" data-pick-sizing="enable_speculative:true">强制启用</button>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div class="eng-section">
              <div class="eng-section-head">
                <div class="form-section-title"><span class="form-section-num">E2</span> 本地 Git 演化工作区与工程备注</div>
              </div>
              <div class="eng-section-body form-grid-2">
                <div class="field-group">
                  <label class="field-label">本地 Git 演化工作区路径</label>
                  <input class="input-field font-mono" type="text" value="${escapeHtml(f.evo_repo_path || '')}" placeholder="/data/xforge-work/evolve/xengine-xxx" data-subform="campaign" data-sub-field="evo_repo_path" />
                </div>
                <div class="field-group">
                  <label class="field-label">本地演化分支名</label>
                  <input class="input-field font-mono" type="text" value="${escapeHtml(f.evo_branch || '')}" placeholder="xforge/evolve/sm120-opt" data-subform="campaign" data-sub-field="evo_branch" />
                </div>
                <div class="field-group" style="grid-column:span 2;">
                  <label class="field-label">工程约束备注</label>
                  <textarea class="textarea-field" rows="2" placeholder="补充特殊交付要求或精度红线…" data-subform="campaign" data-sub-field="charter_notes">${escapeHtml(f.charter_notes || '')}</textarea>
                </div>
              </div>
            </div>
          `}
        </div>

        <!-- 右栏：实时推理部署资源预估引擎（Live Sizing & 6-Term Memory Model） -->
        <div class="eng-section" style="position:sticky;top:16px;">
          <div class="eng-section-head">
            <div>
              <h3 style="font-size:14px;font-weight:700;margin:0;color:var(--c-ink);">实时部署资源预估</h3>
              <div class="text-xs text-subtle" style="margin-top:2px;">${escapeHtml(arch.archKind)} · 6 项完整显存模型</div>
            </div>
            ${statusTag(statusMeta.label, statusMeta.tone, false)}
          </div>
          <div class="eng-section-body flex-col" style="gap:14px;font-size:12.5px;">
            <!-- 推荐部署结论 -->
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

            <!-- 6 项 GPU 显存分解堆叠条 -->
            <div class="eng-budget-item">
              <div class="eng-budget-head">
                <span style="font-weight:600;color:var(--c-ink);">单卡 6 项显存构成</span>
                <span class="font-mono text-xs text-subtle">可用 KV 余量 ${mb.kvHeadroom} GB</span>
              </div>
              <div class="eng-budget-track" style="height:9px;">
                <div class="eng-budget-seg" style="width:${segPct(mb.weights)}%;background:var(--c-primary);" title="权重 ${mb.weights}GB"></div>
                <div class="eng-budget-seg" style="width:${segPct(mb.kvActive)}%;background:var(--c-success);" title="活跃 KV ${mb.kvActive}GB"></div>
                <div class="eng-budget-seg" style="width:${segPct(mb.activation)}%;background:var(--c-info);" title="激活 ${mb.activation}GB"></div>
                <div class="eng-budget-seg" style="width:${segPct(mb.workspace + mb.comm + mb.overhead)}%;background:var(--c-ink-4);" title="工作区+通信+开销"></div>
              </div>
              <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px 10px;font-size:11.5px;font-family:var(--f-mono);color:var(--c-ink-2);margin-top:4px;">
                <span>■ 权重：${mb.weights} GB</span>
                <span>■ 活跃 KV：${mb.kvActive} GB</span>
                <span>■ 激活：${mb.activation} GB</span>
                <span>■ 工作区：${mb.workspace} GB</span>
                <span>■ 通信缓冲：${mb.comm} GB</span>
                <span>■ 运行/传输：${mb.overhead} GB</span>
              </div>
            </div>

            <!-- 预估性能区间 -->
            <div class="eng-soft-block" style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;text-align:center;">
              <div>
                <div class="text-xs text-subtle">预估 TTFT</div>
                <div class="font-mono" style="font-size:13px;font-weight:700;margin-top:2px;">${perf.ttftMinMs}–${perf.ttftMaxMs}<span class="text-xs" style="font-weight:400;">ms</span></div>
              </div>
              <div>
                <div class="text-xs text-subtle">预估 TPOT</div>
                <div class="font-mono" style="font-size:13px;font-weight:700;margin-top:2px;">${perf.tpotMinMs}–${perf.tpotMaxMs}<span class="text-xs" style="font-weight:400;">ms</span></div>
              </div>
              <div>
                <div class="text-xs text-subtle">预估吞吐</div>
                <div class="font-mono" style="font-size:13px;font-weight:700;margin-top:2px;">~${perf.sysTps}<span class="text-xs" style="font-weight:400;">t/s</span></div>
              </div>
            </div>

            <!-- 外置分层配额预算（若开启） -->
            ${(f.offload_config.cpu_ram?.enabled || f.offload_config.local_disk?.enabled || f.offload_config.shared_storage?.enabled) ? `
              <div style="border-top:1px solid var(--c-border-light, var(--c-border));padding-top:10px;">
                <div class="text-xs" style="font-weight:600;color:var(--c-ink);margin-bottom:8px;">外置分层 KV 容量（总计 ${sizing.extTotalGb} GB · 独立于 GPU）</div>
                ${renderLiveResourceBudget(ctx, selMachine, selWeight, f.target_gpu_count, f.offload_config)}
              </div>
            ` : ''}

            <!-- 已锁定起始约束汇总（未选中的均为自由优化空间） -->
            <div style="border-top:1px solid var(--c-border-light, var(--c-border));padding-top:10px;">
              <div class="flex-between" style="margin-bottom:6px;">
                <span class="text-xs" style="font-weight:600;color:var(--c-ink);">已锁定起始约束 (${sizing.lockedConstraints.length})</span>
                <span class="text-xs text-subtle">其余均由优化阶段自由调优</span>
              </div>
              ${sizing.lockedConstraints.length
                ? `<div class="flex-row" style="gap:5px;flex-wrap:wrap;">${sizing.lockedConstraints.map((c) => neutralTag(c)).join('')}</div>`
                : `<div class="text-xs text-subtle">未锁定任何可调参数（右侧按推荐参考值估算）。</div>`}
            </div>

            <!-- 风险与建议 -->
            ${sizing.risks.length ? `
              <div style="padding:9px 11px;border-radius:8px;background:${sizing.status === 'error' ? 'var(--c-error-bg)' : 'var(--c-warning-bg)'};font-size:12px;color:${sizing.status === 'error' ? 'var(--c-error-ink)' : 'var(--c-warning-ink)'};line-height:1.5;">
                ${sizing.risks.map((rk) => `<div>• ${escapeHtml(rk)}</div>`).join('')}
              </div>
            ` : `<div class="text-xs" style="color:var(--c-success-ink);">✓ 当前硬件与负载均衡，无明显显存或存储超载风险。</div>`}

            <div style="border-top:1px solid var(--c-border-light, var(--c-border));padding-top:12px;display:flex;flex-direction:column;gap:8px;">
              <button type="button" class="btn btn-primary" style="width:100%;justify-content:center;" data-submit-campaign="${isEdit ? escapeHtml(f.editId) : 'new'}">${isEdit ? '保存并重算物理极限' : '创建优化项目并测算物理极限'}</button>
              <button type="button" class="btn" style="width:100%;justify-content:center;" data-task-view="campaigns">取消返回</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderCompetitorFormSubpage(ctx) {
  const f = ctx.ui.competitorForm || initCompetitorForm(ctx.ui.activeCampaignId || '');
  ctx.ui.competitorForm = f;
  const engines = ['vLLM', 'SGLang', 'TensorRT-LLM', 'LMDeploy', 'XEngine 旧版'];
  return `
    <div class="page-body">
      <div class="subpage-header">
        <div>
          <h2 style="font-size:18px;font-weight:700;margin:0;">录入测试人员报告 / 竞品对标基线</h2>
          <div class="text-xs text-muted" style="margin-top:3px;">粘贴原始测试报告一键提取指标，或直接录入竞品实测成绩，系统将自动计算逐项差距并生成超越建议。</div>
        </div>
        <div class="flex-row">
          <button type="button" class="btn" data-task-view="campaigns">返回优化项目</button>
          <button type="button" class="btn btn-primary" data-submit-competitor="${escapeHtml(f.campaignId)}">添加到项目对标标尺</button>
        </div>
      </div>

      <div class="form-grid-2" style="align-items:start;">
        <div class="eng-section">
          <div class="eng-section-head">
            <div class="form-section-title"><span class="form-section-num">1</span> 来源类型与原始报告解析</div>
          </div>
          <div class="eng-section-body flex-col" style="gap:14px;">
            <div class="field-group">
              <label class="field-label">报告来源</label>
              <div class="choice-grid-2">
                <button type="button" class="choice-card ${f.source_type === 'tester_report' ? 'is-selected' : ''}" data-pick-subform="competitor:source_type:tester_report">
                  <div class="choice-card-title">测试人员提交报告</div>
                  <div class="choice-card-desc">记录测试团队实测结果并驱动新一轮优化</div>
                </button>
                <button type="button" class="choice-card ${f.source_type === 'competitor' ? 'is-selected' : ''}" data-pick-subform="competitor:source_type:competitor">
                  <div class="choice-card-title">外部竞品引擎实测</div>
                  <div class="choice-card-desc">同硬件同权重下 vLLM / SGLang 等对标基线</div>
                </button>
              </div>
            </div>

            <div class="field-group">
              <label class="field-label">引擎名称（点选常用或自定义）</label>
              <div class="choice-pills" style="margin-bottom:6px;">
                ${engines.map((eng) => `
                  <button type="button" class="choice-pill ${f.engine === eng ? 'is-selected' : ''}" data-pick-subform="competitor:engine:${escapeHtml(eng)}">${escapeHtml(eng)}</button>
                `).join('')}
              </div>
              <input class="input-field" type="text" value="${escapeHtml(f.engine || '')}" placeholder="输入引擎名与版本，如 vLLM 0.33" data-subform="competitor" data-sub-field="engine" />
            </div>

            <div class="field-group">
              <label class="field-label">报告标题 *</label>
              <input class="input-field" type="text" value="${escapeHtml(f.title || '')}" data-subform="competitor" data-sub-field="title" />
            </div>

            <div class="field-group">
              <div class="field-label">
                <span>粘贴原始报告文本 / Evalith JSON</span>
                <button type="button" class="btn btn-sm btn-primary" data-parse-tester-report="1">自动提取指标</button>
              </div>
              <textarea class="textarea-field font-mono" rows="5" placeholder="粘贴测试人员发来的 Markdown / 文本 / JSON…" data-subform="competitor" data-sub-field="raw_text">${escapeHtml(f.raw_text || '')}</textarea>
            </div>
          </div>
        </div>

        <div class="eng-section">
          <div class="eng-section-head">
            <div class="form-section-title"><span class="form-section-num">2</span> 结构化对标指标（均可选）</div>
          </div>
          <div class="eng-section-body flex-col" style="gap:14px;">
            <div class="form-grid-3">
              <div class="field-group">
                <label class="field-label">TTFT P50 (ms)</label>
                <input class="input-field font-mono" type="number" step="0.1" value="${escapeHtml(String(f.ttft_ms ?? ''))}" data-subform="competitor" data-sub-field="ttft_ms" />
              </div>
              <div class="field-group">
                <label class="field-label">TPOT P50 (ms)</label>
                <input class="input-field font-mono" type="number" step="0.1" value="${escapeHtml(String(f.tpot_ms ?? ''))}" data-subform="competitor" data-sub-field="tpot_ms" />
              </div>
              <div class="field-group">
                <label class="field-label">峰值吞吐 (tok/s)</label>
                <input class="input-field font-mono" type="number" step="0.1" value="${escapeHtml(String(f.throughput_tps ?? ''))}" data-subform="competitor" data-sub-field="throughput_tps" />
              </div>
            </div>
            <div class="form-grid-2">
              <div class="field-group">
                <label class="field-label">测试上下文长度</label>
                <div class="choice-pills" style="margin-bottom:6px;">
                  ${[[8192, '8K'], [32768, '32K'], [131072, '128K']].map(([val, lbl]) => `
                    <button type="button" class="choice-pill ${f.context_len != null && Number(f.context_len) === val ? 'is-selected' : ''}" data-pick-subform="competitor:context_len:${val}">${lbl}</button>
                  `).join('')}
                </div>
                <input class="input-field font-mono" type="number" placeholder="不限定" value="${f.context_len != null ? escapeHtml(String(f.context_len)) : ''}" data-subform="competitor" data-sub-field="context_len" />
              </div>
              <div class="field-group">
                <label class="field-label">测试并发数</label>
                <div class="choice-pills" style="margin-bottom:6px;">
                  ${[1, 16, 32, 64].map((c) => `
                    <button type="button" class="choice-pill ${f.concurrency != null && Number(f.concurrency) === c ? 'is-selected' : ''}" data-pick-subform="competitor:concurrency:${c}">C=${c}</button>
                  `).join('')}
                </div>
                <input class="input-field font-mono" type="number" placeholder="不限定" value="${f.concurrency != null ? escapeHtml(String(f.concurrency)) : ''}" data-subform="competitor" data-sub-field="concurrency" />
              </div>
            </div>
            <div class="field-group">
              <label class="field-label">测试诉求 / 优化目标备注</label>
              <textarea class="textarea-field" rows="3" placeholder="例如：32K 并发 16 时 TPOT 偏高，要求压到 35ms 以内…" data-subform="competitor" data-sub-field="notes">${escapeHtml(f.notes || '')}</textarea>
            </div>
            <div class="flex-row" style="justify-content:flex-end;">
              <button type="button" class="btn" data-task-view="campaigns">取消</button>
              <button type="button" class="btn btn-primary" data-submit-competitor="${escapeHtml(f.campaignId)}">添加到项目对标标尺</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderRoundFormSubpage(ctx) {
  const f = ctx.ui.roundForm || initRoundForm(ctx, ctx.ui.activeCampaignId || '');
  ctx.ui.roundForm = f;
  const camp = (ctx.data.campaigns || []).find((c) => c.id === f.campaignId);
  const rf = camp?.roofline || {};
  const dec = rf.decodeRoofline || {};
  const deadEnds = (camp?.rounds || []).filter((r) => r.decision === 'reverted_dead_end' || (r.decision === 'rejected' && r.dead_end_reason));

  const ladders = [
    { id: 'L1', title: 'L1 配置与调度层', desc: '分钟级 · TP/DP 切分、Chunked Prefill、CUDA Graph、KV 配比' },
    { id: 'L2', title: 'L2 缓存与存储架构层', desc: '小时级 · CPU 内存 / 焱融外置 KV 分级卸载、APC 复用、FP8 KV' },
    { id: 'L3', title: 'L3 算子与运行时层', desc: '天级 · Kernel 融合、SM120/昇腾定制算子、通信重叠' },
    { id: 'L4', title: 'L4 算法与系统范式层', desc: '周级 · Speculative Decoding / MTP 突破带宽墙、PD 分离' },
    { id: 'Day0', title: 'Day-0 新模型架构适配', desc: '对齐 HF Eager 逐层参考并编写首个 StepRunner' },
  ];
  return `
    <div class="page-body">
      <div class="subpage-header">
        <div>
          <h2 style="font-size:18px;font-weight:700;margin:0;">开启第 ${f.nextNo || 1} 轮优化</h2>
          <div class="text-xs text-muted" style="margin-top:3px;">明确本轮优化梯度、瓶颈假设与本地 Git 分支，创建后可直接发起快检或正式验收。</div>
        </div>
        <div class="flex-row">
          <button type="button" class="btn" data-task-view="campaigns">返回优化项目</button>
          <button type="button" class="btn btn-primary" data-submit-round="${escapeHtml(f.campaignId)}">创建第 ${f.nextNo || 1} 轮</button>
        </div>
      </div>

      <div style="display:grid;grid-template-columns:minmax(0,1.95fr) minmax(300px,1.05fr);gap:18px;align-items:start;">
        <div class="eng-section">
          <div class="eng-section-head">
            <div class="form-section-title"><span class="form-section-num">1</span> 本轮优化梯度与假设</div>
          </div>
          <div class="eng-section-body flex-col" style="gap:14px;">
            <div class="field-group">
              <label class="field-label">选择本轮优化梯度（按投入产出比递增）</label>
              <div class="choice-grid-3">
                ${ladders.map((ld) => `
                  <button type="button" class="choice-card ${f.ladder_level === ld.id ? 'is-selected' : ''}" data-pick-subform="round:ladder_level:${ld.id}">
                    <div class="choice-card-title">${escapeHtml(ld.title)}</div>
                    <div class="choice-card-desc">${escapeHtml(ld.desc)}</div>
                  </button>
                `).join('')}
              </div>
            </div>

            <div class="form-grid-2">
              <div class="field-group">
                <label class="field-label">本轮优化主题 *</label>
                <input class="input-field" type="text" value="${escapeHtml(f.title || '')}" placeholder="如：启用 CPU 内存分级卸载 + FP8 KV 突破 128K 并发墙" data-subform="round" data-sub-field="title" />
              </div>
              <div class="field-group">
                <label class="field-label">本地 Git 演化分支（可选）</label>
                <input class="input-field font-mono" type="text" value="${escapeHtml(f.git_branch || '')}" placeholder="xforge/evolve/sm120-opt" data-subform="round" data-sub-field="git_branch" />
              </div>
              <div class="field-group" style="grid-column:span 2;">
                <label class="field-label">优化假设与瓶颈归因（可选）</label>
                <textarea class="textarea-field" rows="3" placeholder="说明本轮改动预期解决哪道硬件物理墙、目标将 MBU/MFU 或 TTFT/TPOT 优化多少…" data-subform="round" data-sub-field="hypothesis">${escapeHtml(f.hypothesis || '')}</textarea>
              </div>
              <div class="field-group" style="grid-column:span 2;">
                <label class="field-label">对应 Commit SHA（可选）</label>
                <input class="input-field font-mono" type="text" value="${escapeHtml(f.git_commit || '')}" placeholder="留空或填本地 git rev-parse HEAD" data-subform="round" data-sub-field="git_commit" />
              </div>
            </div>
          </div>
        </div>

        <!-- 右侧项目上下文与避坑提醒 -->
        <div class="eng-section" style="position:sticky;top:16px;">
          <div class="eng-section-head"><h3 style="font-size:14px;font-weight:700;margin:0;">所属项目与历史避坑参考</h3></div>
          <div class="eng-section-body flex-col" style="gap:12px;font-size:12.5px;">
            ${camp ? `
              <div class="eng-soft-block flex-col" style="gap:6px;">
                <div class="flex-between"><span class="text-muted">优化项目</span><strong>${escapeHtml(camp.name)}</strong></div>
                <div class="flex-between"><span class="text-muted">当前最佳 TPOT</span><strong class="font-mono">${dec.currentTpotMs != null ? `${dec.currentTpotMs} ms` : '待首测'}</strong></div>
                <div class="flex-between"><span class="text-muted">硬件实用极限</span><strong class="font-mono">${dec.practicalTpotMs ? `${dec.practicalTpotMs} ms` : '—'}</strong></div>
                <div class="flex-between"><span class="text-muted">当前 MBU</span><strong class="font-mono">${dec.mbuPct != null ? `${dec.mbuPct}%` : '—'}</strong></div>
              </div>
            ` : ''}
            ${deadEnds.length ? `
              <div style="padding:9px 11px;border-radius:8px;background:var(--c-error-bg);font-size:12px;color:var(--c-error-ink);line-height:1.5;">
                <div style="font-weight:600;margin-bottom:4px;">历史无效/回滚记录（避免重复试错）：</div>
                ${deadEnds.map((de) => `<div>• 第 ${de.round_no} 轮 (${escapeHtml(de.ladder_level)})：${escapeHtml(de.dead_end_reason || de.title)}</div>`).join('')}
              </div>
            ` : `<div class="text-xs text-subtle">暂无无效/回滚记录。</div>`}
            <div style="border-top:1px solid var(--c-border-light, var(--c-border));padding-top:12px;display:flex;flex-direction:column;gap:8px;">
              <button type="button" class="btn btn-primary" style="width:100%;justify-content:center;" data-submit-round="${escapeHtml(f.campaignId)}">创建第 ${f.nextNo || 1} 轮</button>
              <button type="button" class="btn" style="width:100%;justify-content:center;" data-task-view="campaigns">取消返回</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}

// ─────────────────────────────────────────────────────────────────────────────
// Evalith Evaluation Suites Management & Full-Width Creator / Editor Subpage
// ─────────────────────────────────────────────────────────────────────────────

const EVALITH_GATE_TEMPLATES = [
  {
    case_id: 'greedy_math',
    kind: 'greedy_exact',
    label: '数学确定性校验',
    desc: '验证 greedy 解码基础算术无精度漂移',
    prompt: 'Compute 37 * 43 and give only the final integer.',
    expected_substring: '1591',
    target_tokens: 0,
    min_cached_tokens: 0,
    max_tokens: 128,
  },
  {
    case_id: 'greedy_factual',
    kind: 'greedy_exact',
    label: '事实确定性校验',
    desc: '基础常识单次确定性输出校验',
    prompt: 'What is the capital of France? Answer in one word.',
    expected_substring: 'Paris',
    target_tokens: 0,
    min_cached_tokens: 0,
    max_tokens: 128,
  },
  {
    case_id: 'needle_4k_repeated_cold',
    kind: 'needle_repeated_cold',
    label: '4.5K 大海捞针（冷启动）',
    desc: '重复干扰文本中精准召回关键数字',
    prompt: '',
    expected_substring: '739184',
    target_tokens: 4500,
    min_cached_tokens: 0,
    max_tokens: 512,
  },
  {
    case_id: 'needle_4k_repeated_warm_apc',
    kind: 'needle_repeated_warm_apc',
    label: '4.5K 大海捞针（热 APC）',
    desc: '验证前缀缓存命中且召回精度不掉',
    prompt: '',
    expected_substring: '739184',
    target_tokens: 4500,
    min_cached_tokens: 2048,
    max_tokens: 512,
  },
  {
    case_id: 'needle_32k_long_cold',
    kind: 'needle_long_cold',
    label: '32K 长上下文捞针（冷）',
    desc: '长序列注意力与 RoPE 位置编码精度校验',
    prompt: '',
    expected_substring: '842917',
    target_tokens: 32768,
    min_cached_tokens: 0,
    max_tokens: 512,
  },
  {
    case_id: 'needle_32k_long_warm_apc',
    kind: 'needle_long_warm_apc',
    label: '32K 长上下文捞针（热 APC）',
    desc: '长序列前缀缓存命中与召回校验',
    prompt: '',
    expected_substring: '842917',
    target_tokens: 32768,
    min_cached_tokens: 16384,
    max_tokens: 512,
  },
  {
    case_id: 'misaligned_concurrent_apc',
    kind: 'misaligned_concurrent_apc',
    label: '错位并发 APC 隔离校验',
    desc: '并发请求共享不同偏移前缀，防 KV 串台',
    prompt: '',
    expected_substring: '519283',
    target_tokens: 6000,
    min_cached_tokens: 2048,
    max_tokens: 512,
  },
];

const SCENARIO_QUICK_PRESETS = [
  { id: '2k_c1', label: '+ 2K / C1 单流', input_tokens: 2048, output_tokens: 256, prefix_hit_ratio: 0.0, concurrency: 1, weight: 1.0, cold_jit_check: false },
  { id: '8k_c8', label: '+ 8K / C8 常规并发', input_tokens: 8192, output_tokens: 512, prefix_hit_ratio: 0.0, concurrency: 8, weight: 1.5, cold_jit_check: true },
  { id: '32k_apc90_c2', label: '+ 32K / 90% APC / C2', input_tokens: 32768, output_tokens: 512, prefix_hit_ratio: 0.9, concurrency: 2, weight: 2.0, cold_jit_check: false },
  { id: '64k_apc90_c4', label: '+ 64K / 90% APC / C4', input_tokens: 65536, output_tokens: 512, prefix_hit_ratio: 0.9, concurrency: 4, weight: 2.0, cold_jit_check: false },
  { id: '128k_apc90_c4', label: '+ 128K / 90% APC / C4', input_tokens: 131072, output_tokens: 512, prefix_hit_ratio: 0.9, concurrency: 4, weight: 2.0, cold_jit_check: false },
  { id: 'short_c32', label: '+ 128 / C32 高并发', input_tokens: 128, output_tokens: 256, prefix_hit_ratio: 0.0, concurrency: 32, weight: 1.5, cold_jit_check: false },
  { id: 'blank', label: '+ 自定义空白行', input_tokens: 4096, output_tokens: 256, prefix_hit_ratio: 0.0, concurrency: 4, weight: 1.0, cold_jit_check: false },
];

function formatTokShort(n) {
  const v = Number(n) || 0;
  if (v >= 1024 && v % 1024 === 0) return `${v / 1024}K`;
  if (v >= 1000) return `${(v / 1024).toFixed(1)}K`;
  return String(v);
}

export function buildSuiteScenarioTitle(sc) {
  const hitPct = Math.round((Number(sc.prefix_hit_ratio) || 0) * 100);
  return `${formatTokShort(sc.input_tokens)} / ${hitPct}%${hitPct > 0 ? ' APC' : ''} / C${sc.concurrency || 1}`;
}

export function initSuiteForm(ctx, opts = {}) {
  const suites = ctx.data.evalithSuites || [];
  const mode = opts.mode || 'new'; // 'new' | 'edit' | 'clone' | 'from_campaign'
  const returnToTask = Boolean(opts.returnToTask);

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
        scenarios: JSON.parse(JSON.stringify(existing.scenariosSpec || [])),
        enable_agent_trace: Boolean(existing.agentTrace),
        agent_trace: existing.agentTrace ? JSON.parse(JSON.stringify(existing.agentTrace)) : {
          ttft_slo_ms: 5000, tpot_slo_ms: 40, min_median_user_tps: 0,
          num_sessions: 8, turns_per_session: 8, system_prompt_tokens: 2048,
          turn_delta_tokens: 1024, output_tokens: 128, compaction_turn: 5,
          fork_turn: 3, tool_pause_s: 0, max_concurrency: 8,
        },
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
        scenarios: JSON.parse(JSON.stringify(src.scenariosSpec || [])),
        enable_agent_trace: Boolean(src.agentTrace),
        agent_trace: src.agentTrace ? JSON.parse(JSON.stringify(src.agentTrace)) : {
          ttft_slo_ms: 5000, tpot_slo_ms: 40, min_median_user_tps: 0,
          num_sessions: 8, turns_per_session: 8, system_prompt_tokens: 2048,
          turn_delta_tokens: 1024, output_tokens: 128, compaction_turn: 5,
          fork_turn: 3, tool_pause_s: 0, max_concurrency: 8,
        },
      };
    }
  }

  if (mode === 'from_campaign') {
    const camp = (ctx.data.campaigns || []).find((c) => c.id === (opts.campaignId || ctx.ui.activeCampaignId)) || (ctx.data.campaigns || [])[0];
    if (camp) {
      const ctxLen = Number(camp.target_context_len || camp.sizing_config?.max_context_len || 32768);
      const conc = Number(camp.target_concurrency || camp.sizing_config?.target_concurrency || 16);
      const avgOut = Number(camp.sizing_config?.avg_output_tokens || 512);
      const hitRatio = Number(camp.sizing_config?.prefix_hit_ratio ?? 0.9);
      const safeHit = hitRatio > 0 && hitRatio < 1 ? hitRatio : 0.9;
      const slugBase = (camp.weight_name || camp.name || 'project').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 28) || 'project';
      const gates = EVALITH_GATE_TEMPLATES.filter((g) => ctxLen >= 32768 ? true : !g.kind.includes('long')).map((g) => ({
        case_id: g.case_id, kind: g.kind, prompt: g.prompt, expected_substring: g.expected_substring,
        target_tokens: g.target_tokens, min_cached_tokens: g.min_cached_tokens, max_tokens: g.max_tokens,
      }));
      const midIn = Math.max(2048, Math.min(8192, Math.floor(ctxLen / 4)));
      const scenarios = [
        { scenario_id: `sc_mid_c1`, title: `${formatTokShort(midIn)} / 0% / C1`, input_tokens: midIn, output_tokens: avgOut, prefix_hit_ratio: 0.0, concurrency: 1, weight: 1.0, cold_jit_check: false },
        { scenario_id: `sc_mid_c${conc}`, title: `${formatTokShort(midIn)} / 0% / C${conc}`, input_tokens: midIn, output_tokens: avgOut, prefix_hit_ratio: 0.0, concurrency: conc, weight: 1.5, cold_jit_check: true },
        { scenario_id: `sc_ctx_apc_c${Math.max(1, Math.min(4, conc))}`, title: `${formatTokShort(ctxLen)} / ${Math.round(safeHit * 100)}% APC / C${Math.max(1, Math.min(4, conc))}`, input_tokens: ctxLen, output_tokens: avgOut, prefix_hit_ratio: safeHit, concurrency: Math.max(1, Math.min(4, conc)), weight: 2.0, cold_jit_check: false },
      ];
      return {
        editId: 'new',
        returnToTask,
        suite_id: `custom_${slugBase}_${formatTokShort(ctxLen).toLowerCase()}_c${conc}`,
        name: `${camp.name} 专属评测套件`,
        description: `按优化项目「${camp.name}」起始条件自动派生（上下文 ${formatTokShort(ctxLen)} · 目标并发 C=${conc}）。`,
        base_suite_id: '',
        campaign_id: camp.id,
        cold_jit_ratio_threshold: 1.25,
        gates,
        scenarios,
        enable_agent_trace: false,
        agent_trace: {
          ttft_slo_ms: 5000, tpot_slo_ms: 40, min_median_user_tps: 0,
          num_sessions: 8, turns_per_session: 8, system_prompt_tokens: 2048,
          turn_delta_tokens: 1024, output_tokens: 128, compaction_turn: 5,
          fork_turn: 3, tool_pause_s: 0, max_concurrency: 8,
        },
      };
    }
  }

  // Default new suite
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
    scenarios: [
      { scenario_id: 'sc_2k_c1', title: '2K / 0% / C1', input_tokens: 2048, output_tokens: 256, prefix_hit_ratio: 0.0, concurrency: 1, weight: 1.0, cold_jit_check: false },
      { scenario_id: 'sc_8k_c8', title: '8K / 0% / C8', input_tokens: 8192, output_tokens: 512, prefix_hit_ratio: 0.0, concurrency: 8, weight: 1.5, cold_jit_check: true },
    ],
    enable_agent_trace: false,
    agent_trace: {
      ttft_slo_ms: 5000, tpot_slo_ms: 40, min_median_user_tps: 0,
      num_sessions: 8, turns_per_session: 8, system_prompt_tokens: 2048,
      turn_delta_tokens: 1024, output_tokens: 128, compaction_turn: 5,
      fork_turn: 3, tool_pause_s: 0, max_concurrency: 8,
    },
  };
}

export function buildSuiteSpecPayload(f) {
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
    scenarios: (f.scenarios || []).map((s, idx) => ({
      scenario_id: (s.scenario_id || `sc_${idx + 1}_${s.input_tokens}_c${s.concurrency}`).trim(),
      title: (s.title || buildSuiteScenarioTitle(s)).trim(),
      input_tokens: Number(s.input_tokens || 2048),
      output_tokens: Number(s.output_tokens || 256),
      prefix_hit_ratio: Number(s.prefix_hit_ratio || 0),
      concurrency: Number(s.concurrency || 1),
      ...(s.num_requests ? { num_requests: Number(s.num_requests) } : {}),
      ...(s.arrival_rate_rps ? { arrival_rate_rps: Number(s.arrival_rate_rps) } : {}),
      weight: Number(s.weight || 1.0),
      cold_jit_check: Boolean(s.cold_jit_check),
      ignore_eos: s.ignore_eos !== false,
    })),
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
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <strong class="font-mono" style="font-size:13px;color:var(--c-ink);">${escapeHtml(s.id)}</strong>
                ${s.isCustom
                  ? `<span class="badge badge-info">自定义</span>`
                  : `<span class="badge badge-neutral">Evalith 内置</span>`}
                ${s.agentTrace ? `<span class="badge badge-success">Agent 轨迹</span>` : ''}
              </div>
              <div style="font-size:12.5px;font-weight:600;color:var(--c-ink-2);margin-top:3px;">${escapeHtml(s.name || s.id)}</div>
            </div>
          </div>
          <div class="text-xs text-muted" style="margin-top:6px;line-height:1.5;">${escapeHtml(s.description || '无描述')}</div>
          <div class="flex-row" style="gap:6px;flex-wrap:wrap;margin-top:8px;">
            <span class="chip">${s.gates || 0} 项门控</span>
            <span class="chip">${s.scenarios || 0} 个场景</span>
            ${maxIn ? `<span class="chip">最高 ${formatTokShort(maxIn)}</span>` : ''}
            ${maxC ? `<span class="chip">最高 C=${maxC}</span>` : ''}
            ${hasApc ? `<span class="chip">含 APC 命中</span>` : ''}
          </div>
        </div>
        <div class="flex-row" style="gap:6px;flex-wrap:wrap;border-top:1px solid var(--c-border-light, var(--c-border));padding-top:8px;">
          <button type="button" class="btn btn-primary btn-sm" data-use-suite-for-task="${escapeHtml(s.id)}">${icon('play', 12)} 用于新建任务</button>
          ${s.isCustom
            ? `<button type="button" class="btn btn-sm" data-open-suite-form="edit" data-suite-id="${escapeHtml(s.id)}">编辑</button>`
            : ''}
          <button type="button" class="btn btn-sm" data-open-suite-form="clone" data-suite-source="${escapeHtml(s.id)}">派生副本</button>
          ${s.isCustom
            ? `<button type="button" class="btn btn-sm" style="color:var(--c-error-ink);" data-delete-suite="${escapeHtml(s.id)}">删除</button>`
            : ''}
        </div>
      </div>
    `;
  };

  return `
    <div class="page-body flex-col" style="gap:16px;">
      <div class="eng-section">
        <div class="eng-section-head">
          <div>
            <h3 style="font-size:15px;font-weight:700;margin:0;color:var(--c-ink);">自定义评测套件（${customSuites.length} 套）</h3>
            <div class="text-xs text-muted" style="margin-top:2px;">执行任务时自动生成标准 Evalith SuiteSpec JSON 并下发至目标机运行；内置套件保持只读，确保标尺不可篡改</div>
          </div>
          <div class="flex-row" style="gap:8px;flex-wrap:wrap;">
            ${activeCamp ? `<button type="button" class="btn btn-sm" data-open-suite-form="from_campaign" data-suite-campaign="${escapeHtml(activeCamp.id)}">${icon('sparkles', 13)} 按当前项目一键派生</button>` : ''}
            <button type="button" class="btn btn-primary btn-sm" data-open-suite-form="new">${icon('plus', 13)} 新建评测套件</button>
          </div>
        </div>
        <div class="eng-section-body">
          ${customSuites.length === 0 ? emptyState({
            iconName: 'checkCircle',
            title: '暂无自定义评测套件',
            description: '你可以按当前优化项目的上下文/并发配置一键派生，或基于内置套件复制修改，以 1:1 复现客户与测试人员工况。',
            actionHtml: `<button type="button" class="btn btn-primary btn-sm" data-open-suite-form="new">${icon('plus', 13)} 新建第一个自定义套件</button>`,
          }) : `
            <div class="choice-grid-3" style="align-items:stretch;">
              ${customSuites.map(renderSuiteCard).join('')}
            </div>
          `}
        </div>
      </div>

      <div class="eng-section">
        <div class="eng-section-head">
          <div>
            <h3 style="font-size:14.5px;font-weight:700;margin:0;color:var(--c-ink);">Evalith 内置标准套件（${builtinSuites.length} 套 · 只读）</h3>
            <div class="text-xs text-muted" style="margin-top:2px;">自动扫描自 Evalith 仓库 <code>src/evalith/builtin_suites/*.json</code>，可作为模板派生自定义套件</div>
          </div>
        </div>
        <div class="eng-section-body">
          <div class="choice-grid-3" style="align-items:stretch;">
            ${builtinSuites.map(renderSuiteCard).join('')}
          </div>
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
  const maxIn = (f.scenarios || []).reduce((acc, s) => Math.max(acc, Number(s.input_tokens || 0)), 0);
  const maxC = (f.scenarios || []).reduce((acc, s) => Math.max(acc, Number(s.concurrency || 0)), 0);

  return `
    <div class="page-body">
      <div class="subpage-header">
        <div>
          <h2 class="subpage-title">${isEdit ? `编辑评测套件 · ${escapeHtml(f.suite_id)}` : '新建 Evalith 评测套件'}</h2>
          <div class="subpage-desc">通过可视化门控勾选与压测矩阵组合生成标准 Evalith SuiteSpec JSON；运行任务时自动下发至目标机执行。</div>
        </div>
        <button type="button" class="btn btn-sm" data-task-view="${f.returnToTask ? 'create' : 'suites'}">← 返回${f.returnToTask ? '新建任务' : '评测套件'}</button>
      </div>

      <div style="display:grid;grid-template-columns:minmax(0,1.55fr) minmax(300px,0.95fr);gap:18px;align-items:start;">
        <!-- 左栏：分步构建 -->
        <div class="flex-col" style="gap:16px;">
          <!-- 1. 套件标识与起稿模板 -->
          <div class="eng-section">
            <div class="eng-section-head">
              <div class="form-section-title"><span class="form-section-num">1</span> 套件标识与快速起稿</div>
              <span class="form-section-sub">可从现有套件或优化项目一键派生</span>
            </div>
            <div class="eng-section-body flex-col" style="gap:14px;">
              ${!isEdit ? `
                <div class="field-group">
                  <label class="field-label">快速起稿模板（一键填充门控与场景）</label>
                  <div class="choice-pills">
                    ${campaigns.slice(0, 3).map((c) => `
                      <button type="button" class="choice-pill" data-suite-template="campaign:${escapeHtml(c.id)}">★ 按项目：${escapeHtml(c.name)}</button>
                    `).join('')}
                    ${builtinSuites.map((b) => `
                      <button type="button" class="choice-pill ${f.base_suite_id === b.id ? 'is-selected' : ''}" data-suite-template="clone:${escapeHtml(b.id)}">派生自 ${escapeHtml(b.id)}</button>
                    `).join('')}
                  </div>
                </div>
              ` : ''}

              <div class="form-grid-2">
                <div class="field-group">
                  <label class="field-label">套件 ID（英文标识，写入收据）*</label>
                  <input class="input-field font-mono" type="text" value="${escapeHtml(f.suite_id || '')}" placeholder="如 custom_5090_64k_apc" ${isEdit ? 'readonly style="opacity:.7;"' : ''} data-suite-field="suite_id" />
                </div>
                <div class="field-group">
                  <label class="field-label">展示名称 *</label>
                  <input class="input-field" type="text" value="${escapeHtml(f.name || '')}" placeholder="如：单卡 5090 64K 焱融外置 KV 压测" data-suite-field="name" />
                </div>
                <div class="field-group" style="grid-column:span 2;">
                  <label class="field-label">套件用途与工况说明</label>
                  <input class="input-field" type="text" value="${escapeHtml(f.description || '')}" placeholder="说明该套件对标的硬件规格、业务场景或客户测试报告口径…" data-suite-field="description" />
                </div>
              </div>

              <div class="field-group">
                <label class="field-label">冷启动 JIT 抖动容忍阈值 (cold_jit_ratio_threshold)</label>
                <div class="choice-pills">
                  ${[1.15, 1.25, 1.35, 1.5].map((v) => `
                    <button type="button" class="choice-pill ${Number(f.cold_jit_ratio_threshold) === v ? 'is-selected' : ''}" data-suite-pick="cold_jit_ratio_threshold:${v}">${v}x${v === 1.25 ? '（默认）' : ''}</button>
                  `).join('')}
                </div>
              </div>
            </div>
          </div>

          <!-- 2. 正确性门控 (Fail-Stop Gates) -->
          <div class="eng-section">
            <div class="eng-section-head">
              <div class="form-section-title"><span class="form-section-num">2</span> 正确性门控（Fail-Stop Gates · 已选 ${(f.gates || []).length} 项）</div>
              <span class="form-section-sub">任意一项不通过直接判不达标，防掉精度换速度</span>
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
                        <div class="flex-row" style="gap:8px;margin-top:2px;padding-top:6px;border-top:1px dashed var(--c-border);">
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

              <!-- 自定义新增正确性门控 -->
              <div style="border-top:1px solid var(--c-border-light, var(--c-border));padding-top:12px;margin-top:4px;display:flex;flex-direction:column;gap:10px;">
                <div class="flex-between" style="gap:8px;flex-wrap:wrap;">
                  <div class="text-xs" style="font-weight:600;color:var(--c-ink-2);">自定义新增门控（已新增 ${customGates.length} 项）</div>
                  <div class="choice-pills">
                    <button type="button" class="choice-pill" data-suite-add-gate="greedy_exact">+ Prompt 确定性校验</button>
                    <button type="button" class="choice-pill" data-suite-add-gate="needle_long_cold">+ 长文本冷捞针</button>
                    <button type="button" class="choice-pill" data-suite-add-gate="needle_long_warm_apc">+ 长文本热 APC 捞针</button>
                    <button type="button" class="choice-pill" data-suite-add-gate="misaligned_concurrent_apc">+ 错位并发 APC</button>
                  </div>
                </div>
                ${customGates.length === 0 ? `
                  <div class="text-xs text-subtle">可点击上方胶囊按需新增自定义回归门控（例如特定业务 Prompt 精确输出校验、64K/128K 长文本大海捞针或并发 APC 隔离校验）。</div>
                ` : `
                  <div class="flex-col" style="gap:10px;">
                    ${customGates.map(({ g, idx }) => {
                      const isPromptKind = g.kind === 'greedy_exact';
                      const isWarmKind = g.kind === 'needle_repeated_warm_apc' || g.kind === 'needle_long_warm_apc' || g.kind === 'misaligned_concurrent_apc';
                      return `
                        <div class="eng-soft-block flex-col" style="gap:8px;">
                          <div class="flex-between" style="gap:8px;">
                            <div class="flex-row" style="gap:8px;flex:1;flex-wrap:wrap;">
                              <span class="badge badge-info">自定义门控</span>
                              <input class="input-field font-mono" style="max-width:200px;padding:4px 8px;font-size:12px;" type="text" value="${escapeHtml(g.case_id || '')}" placeholder="case_id（英文标识）" data-suite-cgate-field="${idx}:case_id" />
                            </div>
                            <button type="button" class="btn btn-sm" style="color:var(--c-error-ink);" data-suite-remove-gate="${idx}">移除</button>
                          </div>

                          <div class="choice-pills">
                            ${[
                              ['greedy_exact', 'Prompt 确定性'],
                              ['needle_repeated_cold', '重复文本冷捞针'],
                              ['needle_repeated_warm_apc', '重复文本热 APC'],
                              ['needle_long_cold', '长文本冷捞针'],
                              ['needle_long_warm_apc', '长文本热 APC'],
                              ['misaligned_concurrent_apc', '错位并发 APC'],
                            ].map(([k, lbl]) => `
                              <button type="button" class="choice-pill ${g.kind === k ? 'is-selected' : ''}" style="padding:2px 8px;font-size:11px;" data-suite-cgate-pick="${idx}:kind:${k}">${lbl}</button>
                            `).join('')}
                          </div>

                          ${isPromptKind ? `
                            <div class="field-group">
                              <label class="field-label" style="font-size:11.5px;">测试 Prompt（temperature=0 确定性发送）</label>
                              <textarea class="textarea-field" rows="2" placeholder="输入希望固定校验的业务/逻辑/代码 Prompt…" data-suite-cgate-field="${idx}:prompt">${escapeHtml(g.prompt || '')}</textarea>
                            </div>
                          ` : `
                            <div class="field-group">
                              <label class="field-label" style="font-size:11.5px;">目标上下文长度 (target_tokens)</label>
                              <div class="choice-pills" style="margin-bottom:4px;">
                                ${[4500, 16384, 32768, 65536, 131072].map((tv) => `
                                  <button type="button" class="choice-pill ${Number(g.target_tokens) === tv ? 'is-selected' : ''}" style="padding:2px 7px;font-size:11px;" data-suite-cgate-pick="${idx}:target_tokens:${tv}">${formatTokShort(tv)}</button>
                                `).join('')}
                              </div>
                            </div>
                          `}

                          <div class="flex-row" style="gap:10px;flex-wrap:wrap;align-items:flex-end;">
                            <label class="text-xs text-muted" style="flex:1;min-width:160px;">期望输出包含片段 (expected_substring) *
                              <input class="input-field font-mono" style="padding:4px 8px;font-size:12px;margin-top:3px;display:block;width:100%;" type="text" value="${escapeHtml(g.expected_substring || '')}" placeholder="${isPromptKind ? '输出必须包含的关键字或数字' : '6位检索码，如 918273'}" data-suite-cgate-field="${idx}:expected_substring" />
                            </label>
                            ${!isPromptKind ? `
                              <label class="text-xs text-muted">目标 Tokens
                                <input class="input-field font-mono" style="width:90px;padding:4px 6px;font-size:12px;margin-top:3px;display:block;" type="number" min="512" step="512" value="${Number(g.target_tokens || 32768)}" data-suite-cgate-field="${idx}:target_tokens" />
                              </label>
                            ` : ''}
                            ${isWarmKind ? `
                              <label class="text-xs text-muted">最小缓存命中 Tokens
                                <input class="input-field font-mono" style="width:100px;padding:4px 6px;font-size:12px;margin-top:3px;display:block;" type="number" min="0" step="512" value="${Number(g.min_cached_tokens || 2048)}" data-suite-cgate-field="${idx}:min_cached_tokens" />
                              </label>
                            ` : ''}
                            <label class="text-xs text-muted">max_tokens
                              <input class="input-field font-mono" style="width:76px;padding:4px 6px;font-size:12px;margin-top:3px;display:block;" type="number" min="16" step="32" value="${Number(g.max_tokens || 256)}" data-suite-cgate-field="${idx}:max_tokens" />
                            </label>
                          </div>
                        </div>
                      `;
                    }).join('')}
                  </div>
                `}
              </div>
            </div>
          </div>

          <!-- 3. 性能压测场景矩阵 (Scenarios) -->
          <div class="eng-section">
            <div class="eng-section-head">
              <div class="form-section-title"><span class="form-section-num">3</span> 性能压测场景矩阵（Scenarios · 已配 ${(f.scenarios || []).length} 个）</div>
              <span class="form-section-sub">点选快捷胶囊追加场景，支持精细调整长度/命中率/并发</span>
            </div>
            <div class="eng-section-body flex-col" style="gap:12px;">
              <div class="choice-pills">
                ${SCENARIO_QUICK_PRESETS.map((p) => `
                  <button type="button" class="choice-pill" data-suite-add-scenario="${escapeHtml(p.id)}">${escapeHtml(p.label)}</button>
                `).join('')}
              </div>

              ${(f.scenarios || []).length === 0 ? `
                <div class="eng-soft-block text-xs text-muted">暂未配置压测场景（可点击上方快捷胶囊添加，或仅开启下方 Agent 轨迹 SLO）。</div>
              ` : `
                <div class="flex-col" style="gap:10px;">
                  ${(f.scenarios || []).map((sc, idx) => `
                    <div class="eng-soft-block flex-col" style="gap:10px;">
                      <div class="flex-between" style="gap:8px;">
                        <div class="flex-row" style="gap:8px;flex:1;">
                          <span class="badge badge-neutral font-mono">#${idx + 1}</span>
                          <input class="input-field" style="max-width:220px;padding:4px 8px;font-size:12.5px;" type="text" value="${escapeHtml(sc.title || buildSuiteScenarioTitle(sc))}" placeholder="场景标题" data-suite-sc-field="${idx}:title" />
                          <input class="input-field font-mono" style="max-width:160px;padding:4px 8px;font-size:11.5px;" type="text" value="${escapeHtml(sc.scenario_id || '')}" placeholder="scenario_id" data-suite-sc-field="${idx}:scenario_id" />
                        </div>
                        <button type="button" class="btn btn-sm" style="color:var(--c-error-ink);" data-suite-remove-scenario="${idx}">移除</button>
                      </div>

                      <div class="form-grid-2" style="gap:10px;">
                        <div class="field-group">
                          <label class="field-label" style="font-size:11.5px;">输入长度 (input_tokens)</label>
                          <div class="choice-pills" style="margin-bottom:4px;">
                            ${[128, 2048, 8192, 32768, 65536, 131072].map((v) => `
                              <button type="button" class="choice-pill ${Number(sc.input_tokens) === v ? 'is-selected' : ''}" style="padding:2px 7px;font-size:11px;" data-suite-sc-pick="${idx}:input_tokens:${v}">${formatTokShort(v)}</button>
                            `).join('')}
                          </div>
                          <input class="input-field font-mono" style="padding:4px 8px;font-size:12px;" type="number" min="16" step="128" value="${Number(sc.input_tokens || 2048)}" data-suite-sc-field="${idx}:input_tokens" />
                        </div>

                        <div class="field-group">
                          <label class="field-label" style="font-size:11.5px;">并发数 (concurrency)</label>
                          <div class="choice-pills" style="margin-bottom:4px;">
                            ${[1, 2, 4, 8, 16, 32, 64].map((c) => `
                              <button type="button" class="choice-pill ${Number(sc.concurrency) === c ? 'is-selected' : ''}" style="padding:2px 7px;font-size:11px;" data-suite-sc-pick="${idx}:concurrency:${c}">C=${c}</button>
                            `).join('')}
                          </div>
                          <input class="input-field font-mono" style="padding:4px 8px;font-size:12px;" type="number" min="1" value="${Number(sc.concurrency || 1)}" data-suite-sc-field="${idx}:concurrency" />
                        </div>

                        <div class="field-group">
                          <label class="field-label" style="font-size:11.5px;">前缀命中率 (prefix_hit_ratio)</label>
                          <div class="choice-pills">
                            ${[[0, '0% 冷'], [0.5, '50%'], [0.75, '75%'], [0.9, '90% APC']].map(([r, l]) => `
                              <button type="button" class="choice-pill ${Math.abs(Number(sc.prefix_hit_ratio || 0) - r) < 0.001 ? 'is-selected' : ''}" style="padding:2px 8px;font-size:11px;" data-suite-sc-pick="${idx}:prefix_hit_ratio:${r}">${l}</button>
                            `).join('')}
                          </div>
                        </div>

                        <div class="flex-row" style="gap:8px;align-items:flex-end;flex-wrap:wrap;">
                          <label class="text-xs text-muted">输出 Tokens
                            <input class="input-field font-mono" style="width:74px;padding:4px 6px;font-size:12px;margin-top:3px;display:block;" type="number" min="1" value="${Number(sc.output_tokens || 256)}" data-suite-sc-field="${idx}:output_tokens" />
                          </label>
                          <label class="text-xs text-muted">权重
                            <input class="input-field font-mono" style="width:62px;padding:4px 6px;font-size:12px;margin-top:3px;display:block;" type="number" min="0.1" step="0.5" value="${Number(sc.weight || 1.0)}" data-suite-sc-field="${idx}:weight" />
                          </label>
                          <label class="text-xs text-muted">RPS（可选）
                            <input class="input-field font-mono" style="width:72px;padding:4px 6px;font-size:12px;margin-top:3px;display:block;" type="number" min="0.1" step="0.5" value="${sc.arrival_rate_rps ?? ''}" placeholder="不限" data-suite-sc-field="${idx}:arrival_rate_rps" />
                          </label>
                          <button type="button" class="choice-pill ${sc.cold_jit_check ? 'is-selected' : ''}" style="padding:4px 8px;font-size:11px;" data-suite-sc-pick="${idx}:cold_jit_check:${sc.cold_jit_check ? '0' : '1'}">${sc.cold_jit_check ? '✓ ' : ''}JIT 抖动校验</button>
                        </div>
                      </div>
                    </div>
                  `).join('')}
                </div>
              `}
            </div>
          </div>

          <!-- 4. 可选：多轮编码 Agent 轨迹 SLO -->
          <div class="eng-section">
            <div class="eng-section-head">
              <div class="form-section-title"><span class="form-section-num">4</span> 多轮编码 Agent 轨迹 SLO（可选）</div>
              <button type="button" class="choice-pill ${f.enable_agent_trace ? 'is-selected' : ''}" data-suite-toggle-agent-trace="1">${f.enable_agent_trace ? '✓ 已启用 Agent 轨迹回放' : '未启用（点击开启）'}</button>
            </div>
            ${f.enable_agent_trace ? `
              <div class="eng-section-body form-grid-2" style="gap:10px;">
                <div class="field-group">
                  <label class="field-label">TTFT SLO 上限 (ms)</label>
                  <input class="input-field font-mono" type="number" min="100" step="100" value="${Number(f.agent_trace?.ttft_slo_ms || 5000)}" data-suite-at-field="ttft_slo_ms" />
                </div>
                <div class="field-group">
                  <label class="field-label">TPOT SLO 上限 (ms)</label>
                  <input class="input-field font-mono" type="number" min="5" step="5" value="${Number(f.agent_trace?.tpot_slo_ms || 40)}" data-suite-at-field="tpot_slo_ms" />
                </div>
                <div class="field-group">
                  <label class="field-label">并发会话数 (num_sessions)</label>
                  <input class="input-field font-mono" type="number" min="1" value="${Number(f.agent_trace?.num_sessions || 8)}" data-suite-at-field="num_sessions" />
                </div>
                <div class="field-group">
                  <label class="field-label">每会话轮数 (turns_per_session)</label>
                  <input class="input-field font-mono" type="number" min="2" value="${Number(f.agent_trace?.turns_per_session || 8)}" data-suite-at-field="turns_per_session" />
                </div>
                <div class="field-group">
                  <label class="field-label">系统提示长度 (system_prompt_tokens)</label>
                  <input class="input-field font-mono" type="number" min="64" step="256" value="${Number(f.agent_trace?.system_prompt_tokens || 2048)}" data-suite-at-field="system_prompt_tokens" />
                </div>
                <div class="field-group">
                  <label class="field-label">每轮新增长度 (turn_delta_tokens)</label>
                  <input class="input-field font-mono" type="number" min="32" step="128" value="${Number(f.agent_trace?.turn_delta_tokens || 1024)}" data-suite-at-field="turn_delta_tokens" />
                </div>
              </div>
            ` : `
              <div class="eng-section-body text-xs text-muted">用于验证多轮 Coding Agent 含分支分叉与上下文压缩场景下的 Goodput 达标率与外置 KV 复用率。</div>
            `}
          </div>
        </div>

        <!-- 右栏：粘性规格核对与 SuiteSpec JSON 预览 -->
        <div class="eng-section" style="position:sticky;top:16px;">
          <div class="eng-section-head">
            <h3 style="font-size:14px;font-weight:700;margin:0;">评测套件核对与 JSON 预览</h3>
          </div>
          <div class="eng-section-body flex-col" style="gap:12px;">
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
              <div class="eng-soft-block">
                <div class="text-xs text-muted">正确性门控</div>
                <div class="eng-kpi-num" style="font-size:20px;">${(f.gates || []).length}</div>
              </div>
              <div class="eng-soft-block">
                <div class="text-xs text-muted">压测场景</div>
                <div class="eng-kpi-num" style="font-size:20px;">${(f.scenarios || []).length}</div>
              </div>
              <div class="eng-soft-block">
                <div class="text-xs text-muted">最高上下文</div>
                <div class="eng-kpi-num" style="font-size:18px;">${maxIn ? formatTokShort(maxIn) : '—'}</div>
              </div>
              <div class="eng-soft-block">
                <div class="text-xs text-muted">最高并发</div>
                <div class="eng-kpi-num" style="font-size:18px;">${maxC ? `C=${maxC}` : '—'}</div>
              </div>
            </div>

            <div style="padding:9px 11px;border-radius:8px;background:var(--c-surface-2);font-size:12px;color:var(--c-ink-2);line-height:1.5;">
              <strong>同口径对比原则：</strong>启用新套件后，请先使用该套件跑一次「初始化基线」收据，再与后续优化轮次对比。
            </div>

            <details>
              <summary class="text-xs" style="cursor:pointer;color:var(--c-ink-2);font-weight:600;">查看标准 Evalith SuiteSpec JSON</summary>
              <div style="margin-top:8px;">
                <button type="button" class="btn btn-sm" style="margin-bottom:6px;" data-copy="${escapeHtml(jsonPreview)}">复制 JSON</button>
                <pre class="code-block" style="max-height:240px;overflow:auto;font-size:11px;margin:0;">${escapeHtml(jsonPreview)}</pre>
              </div>
            </details>

            <div style="border-top:1px solid var(--c-border-light, var(--c-border));padding-top:12px;display:flex;flex-direction:column;gap:8px;">
              <button type="button" class="btn btn-primary" style="width:100%;justify-content:center;" data-submit-suite="save">${isEdit ? '保存修改' : '保存评测套件'}</button>
              <button type="button" class="btn" style="width:100%;justify-content:center;" data-submit-suite="save_and_task">${isEdit ? '保存并去新建任务' : '保存并立即用于新建任务'}</button>
              <button type="button" class="btn" style="width:100%;justify-content:center;" data-task-view="${f.returnToTask ? 'create' : 'suites'}">取消返回</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}

export function renderTasks(ctx) {
  const activeView = ctx.ui.taskView || 'campaigns';
  const isFullSubpage = ['task-detail', 'create', 'campaign-form', 'competitor-form', 'round-form', 'suite-form'].includes(activeView);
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
