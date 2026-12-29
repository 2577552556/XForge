// Shared XEngine Version Provenance Picker & Automatic Baseline Performance Comparison Panel
// 100% token-driven (zero hardcoded colors), zero mocked metrics, strict engineering terminology
import { icon } from './icons.js';
import {
  escapeHtml,
  fmtNum,
  gateVerdictTag,
  neutralTag,
  renderAdaptivePills,
  statusTag,
} from './primitives.js';

function pickReceiptMetric(rcp, primaryKeys, scenarioKey) {
  if (!rcp) return null;
  const pm = rcp.primaryMetrics || {};
  for (const k of primaryKeys) {
    if (pm[k] !== null && pm[k] !== undefined && !Number.isNaN(Number(pm[k]))) {
      return Number(pm[k]);
    }
  }
  const scs = rcp.scenarios || [];
  if (scs.length && scenarioKey) {
    const vals = scs
      .map((s) => s[scenarioKey])
      .filter((v) => v !== null && v !== undefined && !Number.isNaN(Number(v)))
      .map(Number);
    if (vals.length) {
      return vals.reduce((a, b) => a + b, 0) / vals.length;
    }
  }
  return null;
}

export function describeReceiptOrigin(rcp, ctx) {
  if (!rcp) return { roundNo: null, label: '未知报告', shortTag: '' };
  const campaigns = ctx?.data?.campaigns || [];
  const camp = rcp.campaignId
    ? campaigns.find((c) => c.id === rcp.campaignId)
    : campaigns.find((c) => c.baseline_receipt_id === rcp.id || c.best_receipt_id === rcp.id || (c.rounds || []).some((rd) => rd.receipt_id === rcp.id));
  const round = camp
    ? (camp.rounds || []).find((rd) => rd.id === rcp.roundId || rd.receipt_id === rcp.id)
    : null;
  const isCampBase = Boolean(camp && camp.baseline_receipt_id === rcp.id);
  const isCampBest = Boolean(camp && camp.best_receipt_id === rcp.id);
  const roundNo = round?.round_no ? Number(round.round_no) : null;

  let shortTag = '';
  if (isCampBest && !isCampBase) {
    shortTag = roundNo ? `第 ${roundNo} 轮 · 当前最佳基线` : '当前最佳基线';
  } else if (isCampBase || rcp.phaseTag === 'baseline') {
    shortTag = roundNo ? `第 ${roundNo} 轮 · 项目初始基线` : '测试基线';
  } else if (roundNo) {
    shortTag = `第 ${roundNo} 轮${round?.ladder_level ? ` (${round.ladder_level})` : ''}`;
  } else if (rcp.isAgentBaseline) {
    shortTag = '回归基线';
  } else if (rcp.phaseTag === 'candidate') {
    shortTag = '正式候选';
  } else if (rcp.phaseTag === 'smoke') {
    shortTag = '迭代快检';
  }

  const tps = pickReceiptMetric(rcp, ['throughputTps', 'outputTps'], 'outputTps');
  const tpot = pickReceiptMetric(rcp, ['tpotP50Ms', 'tpotMeanMs'], 'tpotMeanMs');
  const metricText = [
    tpot != null ? `TPOT ${tpot.toFixed(1)}ms` : '',
    tps != null ? `${tps.toFixed(1)} tok/s` : '',
  ].filter(Boolean).join(' · ');

  return {
    camp,
    round,
    roundNo,
    isCampBase,
    shortTag,
    metricText,
    label: `${shortTag ? `[${shortTag}] ` : ''}${rcp.id}${metricText ? ` · ${metricText}` : ''}`,
  };
}

export function describeXengineVersion(v, ctx) {
  if (!v) {
    return {
      originKind: 'custom',
      badge: '未指定版本',
      badgeTone: 'neutral',
      roundNo: null,
      roundTitle: '',
      shortSha: '—',
      parentLabel: '',
      diffStat: '',
      metricsLine: '',
      gainText: '',
      gainTone: 'neutral',
      campaignName: '',
      sourceText: '',
      sortRank: 99,
    };
  }

  const allVers = ctx?.data?.componentVersions || [];
  const parentNode = v.parent_version_id ? allVers.find((x) => x.id === v.parent_version_id) : null;
  const originKind = v.origin_kind || (
    (v.id || '').startsWith('ver-opt-') ? 'round_opt'
      : (v.id || '').startsWith('ver-day0-') ? 'day0'
        : ((v.id || '').startsWith('ver-builtin-') || v.git_branch === 'builtin') ? 'builtin'
          : v.source_type === 'git' ? 'upstream_git'
            : v.parent_version_id ? 'fork' : 'custom'
  );

  let roundNo = v.origin_round_no != null ? Number(v.origin_round_no) : null;
  if (!roundNo) {
    const m = String(`${v.git_branch || ''} ${v.name || ''}`).match(/(?:^|\/|\b)r(\d+)(?:\/|\b)/i)
      || String(v.name || '').match(/第\s*(\d+)\s*轮/);
    if (m) roundNo = Number(m[1]);
  }

  const badge = v.origin_badge || (
    originKind === 'round_opt'
      ? (roundNo ? `第 ${roundNo} 轮优化成果` : 'AI 优化成果')
      : originKind === 'day0'
        ? (roundNo ? `第 ${roundNo} 轮 · Day-0 适配` : 'Day-0 架构适配')
        : originKind === 'builtin'
          ? '内置离线基线'
          : originKind === 'upstream_git'
            ? '上游 Git 主干'
            : originKind === 'fork'
              ? (roundNo ? `第 ${roundNo} 轮分叉` : '演化分叉')
              : '本地版本'
  );

  const isReverted = Boolean(
    v.lineage_status === 'reverted'
    || ['reverted_dead_end', 'rejected'].includes(v.origin_round_decision)
    || v.origin_metrics?.signoffStatus === 'rejected',
  );
  const deadEndReason = String(v.origin_round_dead_end_reason || '').trim();

  const badgeTone = isReverted
    ? 'error'
    : (originKind === 'round_opt'
      ? 'success'
      : originKind === 'day0'
        ? 'info'
        : originKind === 'builtin'
          ? 'navy'
          : originKind === 'fork'
            ? 'warning'
            : 'neutral');

  const rawSha = String(v.git_head_sha || v.resolved_sha || v.sha256 || '').trim();
  const shortSha = rawSha ? rawSha.slice(0, 8) : '—';

  const addCnt = Number(v.diff_add_lines || 0);
  const delCnt = Number(v.diff_del_lines || 0);
  const diffStat = (addCnt > 0 || delCnt > 0) ? `+${addCnt}/-${delCnt}` : '';

  const om = v.origin_metrics || null;
  let gainText = '';
  let gainTone = 'neutral';
  if (om && om.weightedTpsGainPct !== null && om.weightedTpsGainPct !== undefined) {
    const g = Number(om.weightedTpsGainPct);
    gainText = `${g >= 0 ? '+' : ''}${g.toFixed(1)}%`;
    gainTone = g >= 0 ? 'success' : 'error';
  }

  const metricsLine = om
    ? [
      om.tpotMs != null ? `TPOT ${Number(om.tpotMs).toFixed(1)}ms` : '',
      om.outputTps != null ? `${Number(om.outputTps).toFixed(1)} tok/s` : '',
    ].filter(Boolean).join(' · ')
    : '';

  const parentDesc = parentNode
    ? (parentNode.origin_badge || parentNode.name || parentNode.id)
    : '';

  const sourceMap = {
    offline_archive: '离线包',
    remote_path: '节点快照',
    local_path: '本地目录',
    git: 'Git',
  };
  const sourceText = sourceMap[v.source_type] || v.source_type || 'local';

  // Ordering: active promoted optimizations first, then Day-0, then forks, then reverted/regressed versions, then builtin/upstream
  let sortRank = 50;
  if (originKind === 'round_opt') sortRank = 10 - Math.min(9, (roundNo || 1) * 0.1);
  else if (originKind === 'day0') sortRank = 20;
  else if (originKind === 'fork') sortRank = 30;
  else if (originKind === 'builtin') sortRank = 40;
  else if (originKind === 'upstream_git') sortRank = 60;
  if (isReverted) sortRank += 25;

  const createdShort = v.created_at ? String(v.created_at).replace('T', ' ').slice(5, 16) : '';
  const isUntested = (originKind === 'round_opt' || originKind === 'day0') && !v.origin_receipt_id;

  return {
    originKind,
    badge,
    badgeTone,
    roundNo,
    roundTitle: v.origin_round_title || '',
    shortSha,
    parentLabel: parentDesc,
    diffStat,
    metricsLine,
    gainText,
    gainTone,
    campaignName: v.origin_campaign_name || '',
    receiptId: v.origin_receipt_id || '',
    sourceText,
    createdShort,
    isUntested,
    isReverted,
    deadEndReason,
    sortRank,
  };
}

export function renderXengineVersionBadge(v, ctx, { showGain = true } = {}) {
  const info = describeXengineVersion(v, ctx);
  const gainHtml = showGain && info.gainText
    ? ` ${statusTag(`vs 基线 ${info.gainText}`, info.gainTone, false)}`
    : '';
  return `${statusTag(info.badge, info.badgeTone, false)}${gainHtml}`;
}

export function renderXengineVersionPicker({
  pickerId,
  versions = [],
  value = '',
  actionAttr = 'pick-task',
  actionPrefix = 'xengine_version_id:',
  ctx,
  campaignId = '',
}) {
  const cur = String(value ?? '');
  const sorted = [...versions].sort((a, b) => {
    const da = describeXengineVersion(a, ctx);
    const db = describeXengineVersion(b, ctx);
    const campMatchA = campaignId && a.origin_campaign_id === campaignId ? 0 : 1;
    const campMatchB = campaignId && b.origin_campaign_id === campaignId ? 0 : 1;
    if (campMatchA !== campMatchB) return campMatchA - campMatchB;
    if (da.sortRank !== db.sortRank) return da.sortRank - db.sortRank;
    return String(b.created_at || '').localeCompare(String(a.created_at || ''));
  });

  if (sorted.length > 6) {
    return renderAdaptivePills({
      pickerId,
      options: sorted.map((v) => {
        const d = describeXengineVersion(v, ctx);
        const subParts = [d.isReverted ? (d.deadEndReason ? `已退回：${d.deadEndReason}` : '已退回/退化') : '', d.metricsLine, d.gainText ? `vs基线 ${d.gainText}` : '', d.shortSha !== '—' ? d.shortSha : '', d.parentLabel ? `基于 ${d.parentLabel}` : ''].filter(Boolean);
        return {
          value: v.id,
          label: `${d.isReverted ? '[退化·已退回] ' : ''}[${d.badge}] ${v.name}`,
          sub: subParts.join(' · '),
        };
      }),
      value: cur,
      actionAttr,
      actionPrefix,
      mode: 'inline',
      pickerState: ctx?.ui?.pickers || {},
      placeholder: '按轮次、名称或 Git SHA 检索 XEngine 版本…',
    });
  }

  return `
    <div class="xe-ver-grid">
      ${sorted.map((v) => {
        const d = describeXengineVersion(v, ctx);
        const isSel = cur === String(v.id);
        const isReverted = d.isReverted;
        const lineageLine = [
          d.parentLabel ? `基于 ${d.parentLabel}` : (d.originKind === 'builtin' ? '内置离线基准源码' : d.sourceText),
          d.diffStat,
          v.git_branch ? `⎇ ${v.git_branch}` : '',
          isReverted && d.deadEndReason ? `退回原因：${d.deadEndReason}` : '',
        ].filter(Boolean).join(' · ');
        const metaLine = [
          d.metricsLine,
          d.roundTitle && !d.metricsLine ? d.roundTitle : '',
        ].filter(Boolean).join(' · ');

        return `
          <button type="button" class="xe-ver-card ${isSel ? 'is-selected' : ''} ${isReverted ? 'is-reverted' : ''}" data-${actionAttr}="${escapeHtml(actionPrefix + v.id)}">
            <div class="xe-ver-top">
              <div class="flex-row flex-wrap" style="gap:5px;min-width:0;">
                ${statusTag(d.badge, d.badgeTone, false)}
                ${d.gainText ? statusTag(d.gainText, d.gainTone, false) : (d.isUntested ? statusTag('待评测', 'warning', false) : '')}
                ${isReverted ? statusTag(v.origin_round_decision === 'rejected' ? '性能退化 · 已退回' : '无效 · 已回滚', 'error', false) : ''}
                ${v.is_default ? neutralTag('默认') : ''}
              </div>
              <span class="font-mono text-xs text-subtle" style="flex-shrink:0;">${escapeHtml(d.shortSha)}${d.createdShort ? ` · ${escapeHtml(d.createdShort)}` : ''}</span>
            </div>
            <div class="xe-ver-title truncate" title="${escapeHtml(v.name)}">${escapeHtml(v.name)}</div>
            <div class="xe-ver-meta">
              <span class="truncate" title="${escapeHtml(lineageLine)}">${escapeHtml(lineageLine)}</span>
              ${metaLine ? `<span class="font-mono fw-600 xe-ver-perf" style="flex-shrink:0;">${escapeHtml(metaLine)}</span>` : ''}
            </div>
          </button>
        `;
      }).join('')}
    </div>
  `;
}

// ── Evalith Suite Hardware & Baseline Compatibility Analysis ──

export function analyzeSuiteCompatibility(suite, gpuCount = 1, maxModelLen = 32768, maxSeqs = 16, baselineReceipt = null) {
  const sid = String(suite?.id || '').trim();
  const sidLower = sid.toLowerCase();
  const tpMatch = sidLower.match(/(?:^|[_\-])tp(\d+)(?:$|[_\-])/);
  const reqTp = tpMatch ? Math.max(1, Number(tpMatch[1])) : 1;

  let reqMaxCtx = 0;
  let reqMaxConc = 0;
  for (const sc of (suite?.scenariosSpec || [])) {
    const scId = String(sc.scenario_id || sc.id || '').toLowerCase();
    for (const k of ['prompt_tokens', 'context_len', 'max_context_len', 'input_tokens']) {
      if (sc[k] != null && !Number.isNaN(Number(sc[k]))) {
        reqMaxCtx = Math.max(reqMaxCtx, Number(sc[k]));
      }
    }
    const km = scId.match(/(?:^|[_\-])(\d+)k(?:$|[_\-])/);
    if (km) reqMaxCtx = Math.max(reqMaxCtx, Number(km[1]) * 1024);
    if (sc.concurrency != null && !Number.isNaN(Number(sc.concurrency))) {
      reqMaxConc = Math.max(reqMaxConc, Number(sc.concurrency));
    }
  }
  if (!reqMaxCtx && sidLower.includes('dsv41') && reqTp >= 8) reqMaxCtx = 131072;

  const blockers = [];
  const warnings = [];
  if (reqTp >= 2 && gpuCount < reqTp) {
    blockers.push(`该套件面向 ${reqTp} 卡（TP=${reqTp}）设计，当前仅选 ${gpuCount} 卡，强行运行极易超时（>1800s）`);
  }
  if (reqMaxCtx > 0 && maxModelLen > 0 && reqMaxCtx > maxModelLen * 2) {
    blockers.push(`套件含 ${Math.round(reqMaxCtx / 1024)}K 超长场景，超出当前最大上下文（${Math.round(maxModelLen / 1024)}K）`);
  } else if (reqMaxCtx > 0 && maxModelLen > 0 && reqMaxCtx > maxModelLen) {
    warnings.push(`套件最高场景上下文为 ${Math.round(reqMaxCtx / 1024)}K，略高于当前配置 ${Math.round(maxModelLen / 1024)}K`);
  }
  if (reqMaxConc > 0 && maxSeqs > 0 && reqMaxConc > maxSeqs) {
    warnings.push(`套件最高并发 C=${reqMaxConc} 大于当前 max_seqs=${maxSeqs}`);
  }

  const baseSuiteId = String(baselineReceipt?.suiteId || '').trim();
  const baselineMismatch = Boolean(baseSuiteId && sid && baseSuiteId !== sid);
  if (baselineMismatch) {
    warnings.push(`所选对比基线为 ${baseSuiteId}，异口径套件将无法直接执行 --incumbent 同口径对比`);
  }

  const tagParts = [];
  if (reqTp >= 2) tagParts.push(`需 ${reqTp} 卡`);
  if (reqMaxCtx >= 32768) tagParts.push(`${Math.round(reqMaxCtx / 1024)}K`);
  if (baseSuiteId && baseSuiteId === sid) tagParts.push('★ 基线同口径');

  return {
    reqTp,
    reqMaxCtx,
    reqMaxConc,
    blockers,
    warnings,
    isBlocked: blockers.length > 0,
    baselineMismatch,
    recommendedSuite: baseSuiteId || 'quick_smoke',
    metaHint: tagParts.join(' · '),
  };
}

// ── Automatic Baseline Performance Comparison ──

export function resolveBaselineReceipt(curReceipt, ctx, overrideBaselineId = '') {
  if (!curReceipt) return { baseline: null, candidates: [], reason: '' };
  const receipts = ctx?.data?.receipts || [];
  const campaigns = ctx?.data?.campaigns || [];
  const camp = curReceipt.campaignId
    ? campaigns.find((c) => c.id === curReceipt.campaignId)
    : campaigns.find((c) => c.baseline_receipt_id === curReceipt.id || c.best_receipt_id === curReceipt.id || (c.rounds || []).some((rd) => rd.receipt_id === curReceipt.id));

  const others = receipts.filter((r) => r.id !== curReceipt.id);
  // Candidate baselines: same campaign or same model, sorted with baseline first
  const candidates = others
    .filter((r) => (
      (curReceipt.incumbentReceiptId && r.id === curReceipt.incumbentReceiptId)
      || (camp && (r.id === camp.baseline_receipt_id || r.campaignId === camp.id))
      || (curReceipt.model && r.model && r.model.toLowerCase() === curReceipt.model.toLowerCase())
    ))
    .sort((a, b) => {
      const score = (r) => {
        let s = 0;
        if (camp && r.id === camp.baseline_receipt_id) s -= 100;
        if (curReceipt.incumbentReceiptId && r.id === curReceipt.incumbentReceiptId) s -= 80;
        if (r.phaseTag === 'baseline') s -= 50;
        if (r.isAgentBaseline) s -= 20;
        if (curReceipt.suiteId && r.suiteId === curReceipt.suiteId) s -= 10;
        return s;
      };
      const diff = score(a) - score(b);
      if (diff !== 0) return diff;
      return String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
    });

  if (overrideBaselineId && overrideBaselineId !== curReceipt.id) {
    const manual = others.find((r) => r.id === overrideBaselineId);
    if (manual) return { baseline: manual, candidates, camp, reason: '手动指定对比基线' };
  }

  // If current receipt itself is the project's primary baseline and has no incumbent, do not compare against a newer round by default
  const isSelfBaseline = Boolean(
    !curReceipt.incumbentReceiptId
    && ((camp && camp.baseline_receipt_id === curReceipt.id) || curReceipt.phaseTag === 'baseline'),
  );
  if (isSelfBaseline) {
    return { baseline: null, candidates, camp, reason: '当前报告为测试基线' };
  }

  if (curReceipt.incumbentReceiptId) {
    const inc = others.find((r) => r.id === curReceipt.incumbentReceiptId);
    if (inc) return { baseline: inc, candidates, camp, reason: 'Evalith 实测绑定基线' };
  }
  if (camp?.baseline_receipt_id && camp.baseline_receipt_id !== curReceipt.id) {
    const cb = others.find((r) => r.id === camp.baseline_receipt_id);
    if (cb) return { baseline: cb, candidates, camp, reason: '项目锁定测试基线' };
  }
  const autoBase = candidates.find((r) => r.phaseTag === 'baseline' || r.isAgentBaseline) || null;
  if (autoBase) {
    return { baseline: autoBase, candidates, camp, reason: '同模型历史测试基线' };
  }
  return { baseline: null, candidates, camp, reason: '暂无可对比基线' };
}

function calcMetricDelta(curVal, baseVal, higherIsBetter) {
  if (curVal == null || baseVal == null || Number(baseVal) === 0) {
    return { pct: null, speedup: null, improved: null };
  }
  const c = Number(curVal);
  const b = Number(baseVal);
  const pct = ((c - b) / Math.abs(b)) * 100;
  const speedup = higherIsBetter ? (c / b) : (b / Math.max(1e-6, c));
  const improved = Math.abs(pct) < 0.05 ? null : (higherIsBetter ? pct > 0 : pct < 0);
  return { pct, speedup, improved };
}

function renderDeltaChip(delta, { showSpeedup = true } = {}) {
  if (!delta || delta.pct === null) return '<span class="text-xs text-subtle font-mono">—</span>';
  const sign = delta.pct > 0 ? '+' : '';
  const cls = delta.improved === true
    ? 'perf-delta-good'
    : delta.improved === false
      ? 'perf-delta-bad'
      : 'perf-delta-flat';
  const spText = showSpeedup && delta.speedup != null && delta.speedup >= 1.05
    ? ` · ${delta.speedup.toFixed(2)}×`
    : '';
  return `<span class="perf-delta-chip font-mono ${cls}">${sign}${delta.pct.toFixed(1)}%${spText}</span>`;
}

export function computeReceiptComparison(cur, base) {
  if (!cur || !base) return null;
  const curScens = cur.scenarios || [];
  const baseScens = base.scenarios || [];
  const baseById = new Map(baseScens.map((s) => [s.scenarioId, s]));
  const allSids = Array.from(new Set([...curScens.map((s) => s.scenarioId), ...baseScens.map((s) => s.scenarioId)]));

  const rows = allSids.map((sid) => {
    const cs = curScens.find((s) => s.scenarioId === sid) || null;
    const bs = baseById.get(sid) || null;
    return {
      scenarioId: sid,
      title: cs?.title || bs?.title || sid,
      ttftBase: bs?.ttftMeanMs ?? null,
      ttftCur: cs?.ttftMeanMs ?? null,
      ttftDelta: calcMetricDelta(cs?.ttftMeanMs, bs?.ttftMeanMs, false),
      tpotBase: bs?.tpotMeanMs ?? null,
      tpotCur: cs?.tpotMeanMs ?? null,
      tpotDelta: calcMetricDelta(cs?.tpotMeanMs, bs?.tpotMeanMs, false),
      itlBase: bs?.itlP99Ms ?? null,
      itlCur: cs?.itlP99Ms ?? null,
      itlDelta: calcMetricDelta(cs?.itlP99Ms, bs?.itlP99Ms, false),
      tpsBase: bs?.outputTps ?? null,
      tpsCur: cs?.outputTps ?? null,
      tpsDelta: calcMetricDelta(cs?.outputTps, bs?.outputTps, true),
    };
  });

  const matchedRows = rows.filter((r) => r.tpsBase != null && r.tpsCur != null);
  const avg = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);

  const curTps = matchedRows.length
    ? avg(matchedRows.map((r) => Number(r.tpsCur)))
    : pickReceiptMetric(cur, ['throughputTps', 'outputTps'], 'outputTps');
  const baseTps = matchedRows.length
    ? avg(matchedRows.map((r) => Number(r.tpsBase)))
    : pickReceiptMetric(base, ['throughputTps', 'outputTps'], 'outputTps');

  const curTpot = matchedRows.length
    ? avg(matchedRows.filter((r) => r.tpotCur != null).map((r) => Number(r.tpotCur)))
    : pickReceiptMetric(cur, ['tpotP50Ms', 'tpotMeanMs'], 'tpotMeanMs');
  const baseTpot = matchedRows.length
    ? avg(matchedRows.filter((r) => r.tpotBase != null).map((r) => Number(r.tpotBase)))
    : pickReceiptMetric(base, ['tpotP50Ms', 'tpotMeanMs'], 'tpotMeanMs');

  const curTtft = matchedRows.length
    ? avg(matchedRows.filter((r) => r.ttftCur != null).map((r) => Number(r.ttftCur)))
    : pickReceiptMetric(cur, ['ttftP50Ms', 'ttftMeanMs'], 'ttftMeanMs');
  const baseTtft = matchedRows.length
    ? avg(matchedRows.filter((r) => r.ttftBase != null).map((r) => Number(r.ttftBase)))
    : pickReceiptMetric(base, ['ttftP50Ms', 'ttftMeanMs'], 'ttftMeanMs');

  const curItl = matchedRows.length
    ? avg(matchedRows.filter((r) => r.itlCur != null).map((r) => Number(r.itlCur)))
    : pickReceiptMetric(cur, ['itlP99Ms'], 'itlP99Ms');
  const baseItl = matchedRows.length
    ? avg(matchedRows.filter((r) => r.itlBase != null).map((r) => Number(r.itlBase)))
    : pickReceiptMetric(base, ['itlP99Ms'], 'itlP99Ms');

  const tpsDelta = calcMetricDelta(curTps, baseTps, true);
  const tpotDelta = calcMetricDelta(curTpot, baseTpot, false);
  const ttftDelta = calcMetricDelta(curTtft, baseTtft, false);
  const itlDelta = calcMetricDelta(curItl, baseItl, false);

  let headlineGainPct = null;
  if (cur.incumbentReceiptId === base.id && cur.weightedTpsGainPct !== null && cur.weightedTpsGainPct !== undefined) {
    headlineGainPct = Number(cur.weightedTpsGainPct);
  } else if (matchedRows.length) {
    const pcts = matchedRows.map((r) => r.tpsDelta.pct).filter((p) => p !== null);
    if (pcts.length) headlineGainPct = pcts.reduce((a, b) => a + b, 0) / pcts.length;
  } else if (tpsDelta.pct !== null) {
    headlineGainPct = tpsDelta.pct;
  }

  return {
    sameSuite: Boolean(!cur.suiteId || !base.suiteId || cur.suiteId === base.suiteId),
    headlineGainPct,
    summary: {
      tps: { base: baseTps, cur: curTps, delta: tpsDelta },
      tpot: { base: baseTpot, cur: curTpot, delta: tpotDelta },
      ttft: { base: baseTtft, cur: curTtft, delta: ttftDelta },
      itl: { base: baseItl, cur: curItl, delta: itlDelta },
    },
    rows,
  };
}

export function renderBaselineComparisonPanel(curReceipt, ctx, opts = {}) {
  if (!curReceipt) return '';
  const {
    title = '优化前后性能自动对比（vs 测试基线）',
    compact = false,
    showSwitcher = true,
    showOpenPairBtn = true,
  } = opts;

  const overrideMap = ctx?.ui?.compareBaselineByReceipt || {};
  const overrideId = overrideMap[curReceipt.id] || '';
  const { baseline, candidates, reason } = resolveBaselineReceipt(curReceipt, ctx, overrideId);
  const curOrigin = describeReceiptOrigin(curReceipt, ctx);

  if (!baseline) {
    const curTps = pickReceiptMetric(curReceipt, ['throughputTps', 'outputTps'], 'outputTps');
    const curTpot = pickReceiptMetric(curReceipt, ['tpotP50Ms', 'tpotMeanMs'], 'tpotMeanMs');
    const curTtft = pickReceiptMetric(curReceipt, ['ttftP50Ms', 'ttftMeanMs'], 'ttftMeanMs');
    return `
      <div class="perf-cmp-panel">
        <div class="perf-cmp-head">
          <div class="flex-row flex-wrap" style="gap:6px;align-items:center;">
            <strong class="text-xs">${icon('compare', 13)} ${escapeHtml(reason === '当前报告为测试基线' ? '首次测试基线实测指标' : '实测性能结果（暂无可对比基线）')}</strong>
            ${gateVerdictTag(curReceipt.gatesPassed, curReceipt.receiptKind)}
            ${curOrigin.shortTag ? neutralTag(curOrigin.shortTag) : ''}
          </div>
          ${showSwitcher && candidates.length ? `
            <div class="flex-row flex-wrap" style="gap:4px;align-items:center;">
              <span class="text-xs text-subtle">手动对比历史报告：</span>
              ${candidates.slice(0, 3).map((c) => {
                const co = describeReceiptOrigin(c, ctx);
                return `<button type="button" class="choice-pill font-mono" style="height:24px;padding:0 8px;font-size:11px;" data-pick-compare-baseline="${escapeHtml(curReceipt.id)}:${escapeHtml(c.id)}">${escapeHtml(co.shortTag || c.id.slice(0, 8))}</button>`;
              }).join('')}
            </div>
          ` : ''}
        </div>
        <div class="perf-cmp-body">
          <div class="perf-cmp-kpi-grid">
            <div class="perf-cmp-kpi">
              <div class="perf-cmp-kpi-lbl">输出吞吐 (Output TPS)</div>
              <div class="perf-cmp-kpi-val font-mono">${curTps != null ? `${curTps.toFixed(1)} tok/s` : '—'}</div>
              <div class="perf-cmp-kpi-sub font-mono">套件 ${escapeHtml(curReceipt.suiteId || '—')}</div>
            </div>
            <div class="perf-cmp-kpi">
              <div class="perf-cmp-kpi-lbl">单步延迟 (TPOT)</div>
              <div class="perf-cmp-kpi-val font-mono">${curTpot != null ? `${curTpot.toFixed(2)} ms` : '—'}</div>
              <div class="perf-cmp-kpi-sub font-mono">越低越好</div>
            </div>
            <div class="perf-cmp-kpi">
              <div class="perf-cmp-kpi-lbl">首字延迟 (TTFT)</div>
              <div class="perf-cmp-kpi-val font-mono">${curTtft != null ? `${curTtft.toFixed(1)} ms` : '—'}</div>
              <div class="perf-cmp-kpi-sub font-mono">越低越好</div>
            </div>
            <div class="perf-cmp-kpi">
              <div class="perf-cmp-kpi-lbl">门控用例通过</div>
              <div class="perf-cmp-kpi-val font-mono">${curReceipt.gateCaseCount ? `${curReceipt.gatePassedCount}/${curReceipt.gateCaseCount}` : '—'}</div>
              <div class="perf-cmp-kpi-sub font-mono">${escapeHtml(curReceipt.id)}</div>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  const cmp = computeReceiptComparison(curReceipt, baseline);
  const baseOrigin = describeReceiptOrigin(baseline, ctx);
  const s = cmp.summary;
  const gainBannerTone = cmp.headlineGainPct != null
    ? (cmp.headlineGainPct >= 0 ? 'success' : 'error')
    : 'info';

  return `
    <div class="perf-cmp-panel">
      <div class="perf-cmp-head">
        <div class="flex-row flex-wrap" style="gap:6px;align-items:center;min-width:0;">
          <strong class="text-xs">${icon('compare', 13)} ${escapeHtml(title)}</strong>
          ${cmp.headlineGainPct != null ? statusTag(`综合吞吐 ${cmp.headlineGainPct >= 0 ? '+' : ''}${cmp.headlineGainPct.toFixed(1)}%`, gainBannerTone, false) : ''}
          ${curReceipt.verdictStatus ? statusTag(curReceipt.verdictStatus, curReceipt.verdictStatus === 'ACCEPTED' ? 'success' : 'warning', false) : ''}
          ${curReceipt.gateCaseCount ? statusTag(`门控 ${curReceipt.gatePassedCount}/${curReceipt.gateCaseCount}`, curReceipt.gatesPassed === true ? 'success' : curReceipt.gatesPassed === false ? 'error' : 'neutral', false) : ''}
          ${!cmp.sameSuite ? statusTag(`异口径：${baseline.suiteId} vs ${curReceipt.suiteId}`, 'warning', false) : ''}
        </div>
        <div class="flex-row flex-wrap" style="gap:6px;align-items:center;">
          ${showSwitcher && candidates.length > 1 ? `
            <div class="flex-row flex-wrap" style="gap:4px;align-items:center;">
              <span class="text-xs text-subtle">基准：</span>
              ${candidates.slice(0, 3).map((c) => {
                const co = describeReceiptOrigin(c, ctx);
                const isAct = c.id === baseline.id;
                return `<button type="button" class="choice-pill font-mono ${isAct ? 'is-selected' : ''}" style="height:24px;padding:0 8px;font-size:11px;" data-pick-compare-baseline="${escapeHtml(curReceipt.id)}:${escapeHtml(c.id)}" title="${escapeHtml(co.label)}">${escapeHtml(co.shortTag || c.id.slice(0, 8))}</button>`;
              }).join('')}
            </div>
          ` : ''}
          ${showOpenPairBtn ? `<button type="button" class="btn btn-sm" style="height:24px;padding:0 8px;font-size:11.5px;" data-open-compare-pair="${escapeHtml(baseline.id)}:${escapeHtml(curReceipt.id)}">完整 Diff →</button>` : ''}
        </div>
      </div>

      <div class="perf-cmp-body">
        <div class="perf-cmp-meta-strip font-mono text-xs">
          <span><strong>基线</strong>：${escapeHtml(baseOrigin.shortTag || '基线')} · ${escapeHtml(baseline.id)}（${escapeHtml(baseline.version || baseline.engine || '—')}）</span>
          <span class="text-subtle">→</span>
          <span><strong>本次优化</strong>：${escapeHtml(curOrigin.shortTag || '本次')} · ${escapeHtml(curReceipt.id)}（${escapeHtml(curReceipt.version || curReceipt.engine || '—')}）</span>
        </div>

        <div class="perf-cmp-kpi-grid">
          <div class="perf-cmp-kpi">
            <div class="perf-cmp-kpi-lbl">
              <span>输出吞吐 (TPS)</span>
              ${renderDeltaChip(s.tps.delta)}
            </div>
            <div class="perf-cmp-kpi-val font-mono">
              <span class="perf-cmp-old">${s.tps.base != null ? s.tps.base.toFixed(1) : '—'}</span>
              <span class="perf-cmp-arrow">→</span>
              <strong>${s.tps.cur != null ? s.tps.cur.toFixed(1) : '—'}</strong>
              <span class="perf-cmp-unit">tok/s</span>
            </div>
          </div>
          <div class="perf-cmp-kpi">
            <div class="perf-cmp-kpi-lbl">
              <span>单步延迟 (TPOT)</span>
              ${renderDeltaChip(s.tpot.delta)}
            </div>
            <div class="perf-cmp-kpi-val font-mono">
              <span class="perf-cmp-old">${s.tpot.base != null ? s.tpot.base.toFixed(2) : '—'}</span>
              <span class="perf-cmp-arrow">→</span>
              <strong>${s.tpot.cur != null ? s.tpot.cur.toFixed(2) : '—'}</strong>
              <span class="perf-cmp-unit">ms</span>
            </div>
          </div>
          <div class="perf-cmp-kpi">
            <div class="perf-cmp-kpi-lbl">
              <span>首字延迟 (TTFT)</span>
              ${renderDeltaChip(s.ttft.delta)}
            </div>
            <div class="perf-cmp-kpi-val font-mono">
              <span class="perf-cmp-old">${s.ttft.base != null ? s.ttft.base.toFixed(1) : '—'}</span>
              <span class="perf-cmp-arrow">→</span>
              <strong>${s.ttft.cur != null ? s.ttft.cur.toFixed(1) : '—'}</strong>
              <span class="perf-cmp-unit">ms</span>
            </div>
          </div>
          <div class="perf-cmp-kpi">
            <div class="perf-cmp-kpi-lbl">
              <span>尾部延迟 (ITL p99)</span>
              ${renderDeltaChip(s.itl.delta)}
            </div>
            <div class="perf-cmp-kpi-val font-mono">
              <span class="perf-cmp-old">${s.itl.base != null ? s.itl.base.toFixed(2) : '—'}</span>
              <span class="perf-cmp-arrow">→</span>
              <strong>${s.itl.cur != null ? s.itl.cur.toFixed(2) : '—'}</strong>
              <span class="perf-cmp-unit">ms</span>
            </div>
          </div>
        </div>

        ${cmp.rows.length ? `
          <div class="table-scroll perf-cmp-table-wrap">
            <table class="data-table perf-cmp-table">
              <thead>
                <tr>
                  <th>评测场景</th>
                  <th class="col-num">TTFT (基线 → 优化)</th>
                  <th class="col-num">TPOT (基线 → 优化)</th>
                  ${!compact ? '<th class="col-num">ITL p99 (基线 → 优化)</th>' : ''}
                  <th class="col-num">输出吞吐 (基线 → 优化)</th>
                  <th class="col-num">吞吐变化</th>
                </tr>
              </thead>
              <tbody>
                ${cmp.rows.map((row) => `
                  <tr>
                    <td>
                      <div class="text-xs fw-600">${escapeHtml(row.title)}</div>
                      <div class="font-mono text-xs text-subtle">${escapeHtml(row.scenarioId)}</div>
                    </td>
                    <td class="col-num font-mono text-xs">
                      <span class="text-subtle">${fmtNum(row.ttftBase, '', 1)}</span> → <strong>${fmtNum(row.ttftCur, 'ms', 1)}</strong>
                      ${row.ttftDelta.pct !== null ? `<div style="margin-top:2px;">${renderDeltaChip(row.ttftDelta, { showSpeedup: false })}</div>` : ''}
                    </td>
                    <td class="col-num font-mono text-xs">
                      <span class="text-subtle">${fmtNum(row.tpotBase, '', 2)}</span> → <strong>${fmtNum(row.tpotCur, 'ms', 2)}</strong>
                      ${row.tpotDelta.pct !== null ? `<div style="margin-top:2px;">${renderDeltaChip(row.tpotDelta, { showSpeedup: true })}</div>` : ''}
                    </td>
                    ${!compact ? `
                      <td class="col-num font-mono text-xs">
                        <span class="text-subtle">${fmtNum(row.itlBase, '', 2)}</span> → <strong>${fmtNum(row.itlCur, 'ms', 2)}</strong>
                        ${row.itlDelta.pct !== null ? `<div style="margin-top:2px;">${renderDeltaChip(row.itlDelta, { showSpeedup: false })}</div>` : ''}
                      </td>
                    ` : ''}
                    <td class="col-num font-mono text-xs">
                      <span class="text-subtle">${fmtNum(row.tpsBase, '', 1)}</span> → <strong>${fmtNum(row.tpsCur, ' tok/s', 1)}</strong>
                    </td>
                    <td class="col-num">${renderDeltaChip(row.tpsDelta, { showSpeedup: true })}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        ` : ''}
      </div>
    </div>
  `;
}
