// Shared v4.0 UI Primitives (strictly consuming design tokens, zero hardcoded hex)
import { icon } from './icons.js';

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function statusTag(label, tone = 'neutral', withDot = true) {
  const dotHtml = withDot ? '<span class="dot-d1" aria-hidden="true"></span>' : '';
  return `<span class="status-tag tone-${tone}">${dotHtml}${escapeHtml(label)}</span>`;
}

export function neutralTag(label) {
  return `<span class="status-tag">${escapeHtml(label)}</span>`;
}

export function stageMeta(stage) {
  const map = {
    preflight: { label: '环境预检中', tone: 'info', dot: true },
    verifying: { label: 'Evalith 验证中', tone: 'navy', dot: true },
    awaiting_review: { label: '待人工确认', tone: 'warning', dot: true },
    agent_optimizing: { label: 'Agent 自优化中', tone: 'auxiliary', dot: true },
    approved_ready: { label: '已验收可导出', tone: 'success', dot: true },
    failed: { label: '门控阻断', tone: 'error', dot: true },
  };
  return map[stage] || { label: stage, tone: 'neutral', dot: true };
}

export function gateVerdictTag(verdict) {
  const map = {
    PASS: { label: '门控通过', tone: 'success' },
    passed: { label: '门控通过', tone: 'success' },
    WARN: { label: '存在异常', tone: 'warning' },
    FAIL: { label: 'Fail-Stop 阻断', tone: 'error' },
    failed: { label: 'Fail-Stop 阻断', tone: 'error' },
    running: { label: '验证执行中', tone: 'info' },
  };
  const m = map[verdict] || { label: verdict, tone: 'neutral' };
  return statusTag(m.label, m.tone, true);
}

export function humanStatusTag(status) {
  const map = {
    approved: { label: '人工已签核', tone: 'success' },
    pending: { label: '待人工确认', tone: 'warning' },
    rejected: { label: '已退回修复', tone: 'error' },
    feedback_sent: { label: '已反馈给 Agent', tone: 'auxiliary' },
    blocked: { label: '门控拦截', tone: 'error' },
    not_ready: { label: '待验证完成', tone: 'neutral' },
  };
  const m = map[status] || { label: status, tone: 'neutral' };
  return statusTag(m.label, m.tone, true);
}

export function backendLabel(backend) {
  const map = {
    sm120: 'NVIDIA SM120',
    sail: '平头哥 SAIL',
    ascend: '华为 Ascend',
    dcu: '海光 DCU',
  };
  return map[backend] || backend;
}

export function alertBanner({ tone = 'info', title, fact, cause, actionText, actionHtml = '' }) {
  const iconName = tone === 'error' || tone === 'warning' ? 'alertTriangle' : tone === 'success' ? 'checkCircle' : 'info';
  return `
    <div class="alert-box tone-${tone}" role="${tone === 'error' ? 'alert' : 'status'}">
      <div class="alert-content">
        <div class="alert-title">${icon(iconName, 15)} <span>${escapeHtml(title)}</span></div>
        <div class="alert-desc">
          ${fact ? `<span><strong>现状：</strong>${escapeHtml(fact)}</span>` : ''}
          ${cause ? `<br/><span><strong>原因：</strong>${escapeHtml(cause)}</span>` : ''}
          ${actionText ? `<br/><span><strong>建议：</strong>${escapeHtml(actionText)}</span>` : ''}
        </div>
      </div>
      ${actionHtml ? `<div style="flex-shrink:0;display:flex;gap:8px;align-items:center;">${actionHtml}</div>` : ''}
    </div>
  `;
}

export function kvGrid(items, cols = 3) {
  return `
    <div class="kv-grid ${cols === 2 ? 'cols-2' : ''}">
      ${items.map((item) => `
        <div class="kv-item">
          <div class="kv-key">${escapeHtml(item.key)}</div>
          <div class="kv-val ${item.mono ? 'font-mono' : ''}">
            <span class="truncate" title="${escapeHtml(item.val)}">${item.rawHtml ? item.val : escapeHtml(item.val)}</span>
            ${item.copy ? `
              <button type="button" class="icon-btn" style="width:24px;height:24px;" data-copy="${escapeHtml(item.copy)}" title="复制">
                ${icon('copy', 13)}
              </button>
            ` : ''}
          </div>
        </div>
      `).join('')}
    </div>
  `;
}

export function codeBlock({ title, lang = 'text', content, isDiff = false }) {
  const bodyHtml = isDiff
    ? content.split('\n').map((line) => {
        const safe = escapeHtml(line);
        if (line.startsWith('+') && !line.startsWith('+++')) return `<span class="diff-line-add">${safe}</span>`;
        if (line.startsWith('-') && !line.startsWith('---')) return `<span class="diff-line-del">${safe}</span>`;
        return safe;
      }).join('\n')
    : escapeHtml(content);

  return `
    <div class="code-block">
      <div class="code-block-header">
        <span class="font-mono">${escapeHtml(title)} <span class="text-subtle">· ${escapeHtml(lang)}</span></span>
        <button type="button" class="btn btn-sm" data-copy="${escapeHtml(content)}">
          ${icon('copy', 13)} 复制
        </button>
      </div>
      <pre>${bodyHtml}</pre>
    </div>
  `;
}

export function deltaSpan(val, lowerIsBetter = false, suffix = '%') {
  if (val === undefined || val === null) return '<span class="text-subtle">—</span>';
  const good = lowerIsBetter ? val < 0 : val > 0;
  const sign = val > 0 ? '+' : '';
  const colorVar = good ? 'var(--c-success-ink)' : 'var(--c-error-ink)';
  return `<span class="font-mono" style="color:${colorVar};font-size:12px;font-weight:500;">${sign}${val.toFixed(1)}${suffix}</span>`;
}

export function renderTrendSvg(series) {
  const w = 640;
  const h = 196;
  const padL = 42;
  const padR = 18;
  const padT = 18;
  const padB = 30;
  const maxVal = 150;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const xAt = (i) => padL + (i / (series.length - 1)) * plotW;
  const yAt = (v) => padT + plotH - (v / maxVal) * plotH;

  const polyline = (key) => series.map((d, i) => `${xAt(i).toFixed(1)},${yAt(d[key]).toFixed(1)}`).join(' ');

  const gridTicks = [0, 50, 100, 150];
  return `
    <svg viewBox="0 0 ${w} ${h}" style="width:100%;height:auto;display:block;" role="img" aria-label="引擎各轮次吞吐演进趋势图">
      ${gridTicks.map((t) => {
        const y = yAt(t).toFixed(1);
        return `
          <line x1="${padL}" y1="${y}" x2="${w - padR}" y2="${y}" stroke="var(--c-border)" stroke-dasharray="${t === 0 ? '' : '3 3'}" />
          <text x="${padL - 8}" y="${Number(y) + 4}" text-anchor="end" fill="var(--c-ink-3)" font-size="11" font-family="var(--font-mono)">${t}</text>
        `;
      }).join('')}

      ${series.map((d, i) => `
        <text x="${xAt(i).toFixed(1)}" y="${h - 8}" text-anchor="middle" fill="var(--c-ink-3)" font-size="11" font-family="var(--font-mono)">${escapeHtml(d.label)}</text>
      `).join('')}

      <polyline fill="none" stroke="var(--chart-1)" stroke-width="2.2" points="${polyline('qwen4Tps')}" />
      <polyline fill="none" stroke="var(--chart-4)" stroke-width="2.2" points="${polyline('dsTps')}" />
      <polyline fill="none" stroke="var(--chart-2)" stroke-width="2.2" points="${polyline('dcuTps')}" />

      ${series.map((d, i) => `
        <circle cx="${xAt(i).toFixed(1)}" cy="${yAt(d.qwen4Tps).toFixed(1)}" r="3.5" fill="var(--c-surface)" stroke="var(--chart-1)" stroke-width="2"><title>Qwen4 5090: ${d.qwen4Tps} tok/s</title></circle>
        <circle cx="${xAt(i).toFixed(1)}" cy="${yAt(d.dsTps).toFixed(1)}" r="3.5" fill="var(--c-surface)" stroke="var(--chart-4)" stroke-width="2"><title>DeepSeek-V4.1 6000D: ${d.dsTps} tok/s</title></circle>
        <circle cx="${xAt(i).toFixed(1)}" cy="${yAt(d.dcuTps).toFixed(1)}" r="3.5" fill="var(--c-surface)" stroke="var(--chart-2)" stroke-width="2"><title>Qwen4 DCU: ${d.dcuTps} tok/s</title></circle>
      `).join('')}
    </svg>
    <div class="flex-row flex-wrap" style="margin-top:8px;gap:16px;font-size:12px;color:var(--c-ink-2);">
      <span class="flex-row" style="gap:6px;"><span style="width:8px;height:8px;border-radius:99px;background:var(--chart-1);display:inline-block;"></span>Qwen4-35B · 5090 FP8 (tok/s)</span>
      <span class="flex-row" style="gap:6px;"><span style="width:8px;height:8px;border-radius:99px;background:var(--chart-4);display:inline-block;"></span>DeepSeek-V4.1 · 6000D MXFP4 (tok/s)</span>
      <span class="flex-row" style="gap:6px;"><span style="width:8px;height:8px;border-radius:99px;background:var(--chart-2);display:inline-block;"></span>Qwen4-35B · DCU BW1000 BF16 (tok/s)</span>
    </div>
  `;
}

export function emptyState({ title, description, actionHtml = '' }) {
  return `
    <div class="empty-state">
      <div class="empty-icon-ring">${icon('search', 22)}</div>
      <div style="font-size:15px;font-weight:600;color:var(--c-ink);">${escapeHtml(title)}</div>
      <div class="text-sm text-muted" style="max-width:420px;">${escapeHtml(description)}</div>
      ${actionHtml ? `<div style="margin-top:6px;">${actionHtml}</div>` : ''}
    </div>
  `;
}
