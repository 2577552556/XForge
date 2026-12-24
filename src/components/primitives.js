// Shared v4.0 UI Primitives — Zero hardcoded colors, honest empty values ('—')
import { icon } from './icons.js';

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function fmtNum(val, suffix = '', digits = 1) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) {
    return '<span class="text-subtle">—</span>';
  }
  return `${Number(val).toFixed(digits)}${suffix}`;
}

export function fmtDate(iso) {
  if (!iso) return '—';
  return String(iso).replace('T', ' ').replace('+00:00', ' UTC').slice(0, 20);
}

export function statusTag(label, tone = 'neutral', withDot = true) {
  const dotHtml = withDot ? '<span class="dot-d1" aria-hidden="true"></span>' : '';
  return `<span class="status-tag tone-${tone}">${dotHtml}${escapeHtml(label)}</span>`;
}

export function neutralTag(label) {
  return `<span class="status-tag">${escapeHtml(label)}</span>`;
}

export function gateVerdictTag(passed, kind = '') {
  if (kind === 'failstop_witness' || passed === false) {
    return statusTag('Fail-Stop / 未通过', 'error', true);
  }
  if (passed === true) {
    return statusTag('门控通过', 'success', true);
  }
  return statusTag('未记录门控', 'neutral', false);
}

export function humanSignoffTag(signoff) {
  if (!signoff) return statusTag('待人工确认', 'warning', true);
  if (signoff.status === 'approved') return statusTag('人工已签核', 'success', true);
  if (signoff.status === 'rejected') return statusTag('人工已退回', 'error', true);
  return statusTag('待人工确认', 'warning', true);
}

export function alertBanner({ tone = 'info', title, fact, cause, actionText, actionHtml = '' }) {
  const iconName = tone === 'error' || tone === 'warning' ? 'alertTriangle' : tone === 'success' ? 'checkCircle' : 'info';
  return `
    <div class="alert-box tone-${tone}" role="${tone === 'error' ? 'alert' : 'status'}" style="flex-wrap:wrap;align-items:flex-start;">
      <div class="alert-content" style="min-width:240px;flex:1;">
        <div class="alert-title">${icon(iconName, 15)} <span>${escapeHtml(title)}</span></div>
        <div class="alert-desc">
          ${fact ? `<span><strong>现状：</strong>${escapeHtml(fact)}</span>` : ''}
          ${cause ? `<br/><span><strong>原因：</strong>${escapeHtml(cause)}</span>` : ''}
          ${actionText ? `<br/><span><strong>建议：</strong>${escapeHtml(actionText)}</span>` : ''}
        </div>
        ${actionHtml ? `<div style="margin-top:8px;display:flex;flex-wrap:wrap;gap:6px;align-items:center;">${actionHtml}</div>` : ''}
      </div>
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
            <span class="truncate" title="${escapeHtml(item.val ?? '—')}">${item.rawHtml ? item.val : escapeHtml(item.val ?? '—')}</span>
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

export function codeBlock({ title, lang = 'text', content }) {
  return `
    <div class="code-block">
      <div class="code-block-header">
        <span class="font-mono">${escapeHtml(title)} <span class="text-subtle">· ${escapeHtml(lang)}</span></span>
        <button type="button" class="btn btn-sm" data-copy="__pre__">
          ${icon('copy', 13)} 复制
        </button>
      </div>
      <pre>${escapeHtml(content)}</pre>
    </div>
  `;
}

export function emptyState({ title, description, actionHtml = '' }) {
  return `
    <div class="empty-state">
      <div class="empty-icon-ring">${icon('info', 22)}</div>
      <div style="font-size:15px;font-weight:600;color:var(--c-ink);">${escapeHtml(title)}</div>
      <div class="text-sm text-muted" style="max-width:480px;">${escapeHtml(description)}</div>
      ${actionHtml ? `<div style="margin-top:6px;">${actionHtml}</div>` : ''}
    </div>
  `;
}

// Render real measured throughput points from actual Evalith receipts (zero synthetic interpolation)
export function renderMeasuredTpsChart(points) {
  if (!points || points.length < 2) {
    return emptyState({
      title: '暂无足够实测时间序列点位',
      description: '需要至少 2 份含 scenarios.output_tps 字段的真实 Evalith Receipt 才会绘制折线图。',
    });
  }
  const w = 680;
  const h = 210;
  const padL = 48;
  const padR = 20;
  const padT = 18;
  const padB = 34;
  const maxVal = Math.ceil(Math.max(...points.map((p) => p.b1Tps || 0)) / 50) * 50 || 200;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const xAt = (i) => padL + (i / (points.length - 1)) * plotW;
  const yAt = (v) => padT + plotH - (v / maxVal) * plotH;
  const ticks = [0, Math.round(maxVal / 2), maxVal];
  const poly = points.map((p, i) => `${xAt(i).toFixed(1)},${yAt(p.b1Tps).toFixed(1)}`).join(' ');

  return `
    <svg viewBox="0 0 ${w} ${h}" style="width:100%;height:auto;display:block;" role="img" aria-label="真实归档 Receipt 的 B1 Output TPS 实测趋势">
      ${ticks.map((t) => {
        const y = yAt(t).toFixed(1);
        return `
          <line x1="${padL}" y1="${y}" x2="${w - padR}" y2="${y}" stroke="var(--c-border)" stroke-dasharray="${t === 0 ? '' : '3 3'}" />
          <text x="${padL - 8}" y="${Number(y) + 4}" text-anchor="end" fill="var(--c-ink-3)" font-size="11" font-family="var(--font-mono)">${t}</text>
        `;
      }).join('')}
      <polyline fill="none" stroke="var(--chart-1)" stroke-width="2" points="${poly}" />
      ${points.map((p, i) => {
        const x = xAt(i).toFixed(1);
        const y = yAt(p.b1Tps).toFixed(1);
        const showLbl = i === 0 || i === points.length - 1 || i % Math.max(1, Math.floor(points.length / 5)) === 0;
        return `
          <circle cx="${x}" cy="${y}" r="3.2" fill="var(--c-surface)" stroke="var(--chart-1)" stroke-width="1.8">
            <title>${escapeHtml(p.id)} (${escapeHtml(p.version)}): ${p.b1Tps} tok/s · ${escapeHtml(p.createdAt)}</title>
          </circle>
          ${showLbl ? `<text x="${x}" y="${h - 10}" text-anchor="middle" fill="var(--c-ink-3)" font-size="10" font-family="var(--font-mono)">${escapeHtml(p.id.slice(0, 8))}</text>` : ''}
        `;
      }).join('')}
    </svg>
    <div class="flex-between flex-wrap text-xs text-subtle" style="margin-top:8px;">
      <span>数据来源：最近 ${points.length} 份含真实 <code class="font-mono">b1_128_256.output_tps</code> 的 <code class="font-mono">evalith.receipt.v1</code>（悬停点位查看 run_id 与版本号）</span>
      <span class="font-mono">单位：tok/s</span>
    </div>
  `;
}
