// Shared v4.0 UI Primitives — Zero hardcoded colors, zero native dropdowns, honest empty values ('—')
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
  if (!signoff) return statusTag('待验收', 'warning', true);
  if (signoff.status === 'approved') return statusTag('签核通过', 'success', true);
  if (signoff.status === 'rejected') return statusTag('已退回', 'error', true);
  return statusTag('待验收', 'warning', true);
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
          ${actionText ? `<br/><span><strong>下一步动作：</strong>${escapeHtml(actionText)}</span>` : ''}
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
            <span class="truncate" title="${escapeHtml(item.rawHtml ? '' : (item.val ?? '—'))}">${item.rawHtml ? item.val : escapeHtml(item.val ?? '—')}</span>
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

export function emptyState({ iconName = 'info', title, description, actionHtml = '' }) {
  return `
    <div class="empty-state">
      <div class="empty-icon-ring">${icon(iconName, 24)}</div>
      <div style="font-size:15px;font-weight:600;color:var(--c-ink);">${escapeHtml(title)}</div>
      <div class="text-sm text-muted" style="max-width:500px;">${escapeHtml(description)}</div>
      ${actionHtml ? `<div style="margin-top:6px;">${actionHtml}</div>` : ''}
    </div>
  `;
}

// ── Tier 1: Choice Cards (2–6 options with engineering descriptions, U4.1) ──
export function renderChoiceCards({
  options = [],
  value = '',
  actionAttr = 'pick-field',
  actionPrefix = '',
  cols = 3,
  disabled = false,
}) {
  const gridCls = cols === 2 ? 'choice-grid-2' : 'choice-grid-3';
  const cur = String(value ?? '');
  return `
    <div class="${gridCls}">
      ${options.map((opt) => {
        const valStr = String(opt.value ?? '');
        const isSel = cur === valStr;
        const isDis = Boolean(disabled || opt.disabled);
        return `
          <button type="button" class="choice-card ${isSel ? 'is-selected' : ''}" ${isDis ? 'disabled' : ''} data-${actionAttr}="${escapeHtml(actionPrefix + valStr)}">
            ${opt.badge ? `<div class="text-xs font-mono fw-600" style="color:var(--c-primary);">${escapeHtml(opt.badge)}</div>` : ''}
            <div class="choice-card-title" style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
              <span>${escapeHtml(opt.title ?? opt.label ?? valStr)}</span>
              ${opt.meta ? `<span class="font-mono text-xs text-subtle">${escapeHtml(opt.meta)}</span>` : ''}
            </div>
            ${opt.desc ? `<div class="choice-card-desc">${escapeHtml(opt.desc)}</div>` : ''}
          </button>
        `;
      }).join('')}
    </div>
  `;
}

// ── Tier 2: Choice Pills (≤ 10 compact options, U4.1) ──
export function renderChoicePills({
  options = [],
  value = '',
  actionAttr = 'pick-field',
  actionPrefix = '',
  size = 'md',
  disabled = false,
  mono = false,
}) {
  const cur = String(value ?? '');
  return `
    <div class="choice-pills ${size === 'sm' ? 'choice-pills-sm' : ''}">
      ${options.map((opt) => {
        const valStr = String(opt.value ?? '');
        const isSel = cur === valStr;
        const isDis = Boolean(disabled || opt.disabled);
        const warnStyle = opt.warn && !isSel
          ? 'border-color:var(--c-warning-border);color:var(--c-warning-ink);'
          : '';
        return `
          <button type="button" class="choice-pill ${isSel ? 'is-selected' : ''} ${mono || opt.mono ? 'font-mono' : ''}"
            ${isDis ? 'disabled' : ''}
            ${warnStyle ? `style="${warnStyle}"` : ''}
            data-${actionAttr}="${escapeHtml(actionPrefix + valStr)}">
            ${escapeHtml(opt.label ?? opt.title ?? valStr)}${opt.count !== undefined ? ` (${opt.count})` : ''}
          </button>
        `;
      }).join('')}
    </div>
  `;
}

// ── Tier 3: Searchable Pill Picker (> 10 dynamic entities, inline & toolbar modes, U4.1) ──
export function renderSearchablePillPicker({
  pickerId,
  options = [],
  value = '',
  actionAttr = 'pick-field',
  actionPrefix = '',
  mode = 'inline',
  pickerState = {},
  allOption = null,
  placeholder = '检索名称、ID 或标签…',
  recommendLimit,
  disabled = false,
}) {
  const st = (pickerState && pickerState[pickerId]) || {};
  const qRaw = String(st.q || '');
  const q = qRaw.trim().toLowerCase();
  const isOpen = Boolean(st.open);
  const cur = String(value ?? '');

  const selectedOpt = options.find((o) => String(o.value ?? '') === cur) || null;
  const filtered = options.filter((o) => {
    if (!q) return true;
    const hay = `${o.label ?? ''} ${o.sub ?? ''} ${o.value ?? ''} ${o.keywords ?? ''}`.toLowerCase();
    return hay.includes(q);
  });

  if (mode === 'toolbar') {
    const topLimit = recommendLimit ?? 5;
    const topOpts = options.slice(0, topLimit);
    const selectedInTop = !selectedOpt
      || (allOption && cur === String(allOption.value ?? ''))
      || topOpts.some((o) => String(o.value ?? '') === cur);
    const effAll = allOption !== false
      ? (allOption || { value: 'all', label: '全部' })
      : null;

    return `
      <div class="choice-pills choice-pills-sm" style="align-items:center;">
        ${effAll ? `
          <button type="button" class="choice-pill ${cur === String(effAll.value ?? '') ? 'is-selected' : ''}"
            ${disabled ? 'disabled' : ''}
            data-${actionAttr}="${escapeHtml(actionPrefix + String(effAll.value ?? ''))}">
            ${escapeHtml(effAll.label)}${effAll.count !== undefined ? ` (${effAll.count})` : ''}
          </button>
        ` : ''}
        ${!selectedInTop && selectedOpt ? `
          <button type="button" class="choice-pill is-selected"
            ${disabled ? 'disabled' : ''}
            data-${actionAttr}="${escapeHtml(actionPrefix + String(selectedOpt.value ?? ''))}">
            ${escapeHtml(selectedOpt.label)}
          </button>
        ` : ''}
        ${topOpts.map((opt) => {
          const valStr = String(opt.value ?? '');
          const isSel = cur === valStr;
          return `
            <button type="button" class="choice-pill ${isSel ? 'is-selected' : ''}"
              ${disabled || opt.disabled ? 'disabled' : ''}
              data-${actionAttr}="${escapeHtml(actionPrefix + valStr)}">
              ${escapeHtml(opt.label)}
            </button>
          `;
        }).join('')}
        <div class="searchable-picker-popover-wrap ${isOpen ? 'is-open open' : ''}">
          <button type="button" class="choice-pill ${isOpen ? 'is-selected' : ''}"
            ${disabled ? 'disabled' : ''}
            aria-expanded="${isOpen}"
            data-picker-toggle="${escapeHtml(pickerId)}">
            ${icon('search', 12)} 更多/检索 (${options.length})
          </button>
          ${isOpen ? `
            <div class="searchable-picker-popover is-open open" role="listbox">
              <input type="search" class="input-field searchable-picker-input"
                value="${escapeHtml(qRaw)}"
                placeholder="${escapeHtml(placeholder)}"
                data-focus-key="picker:${escapeHtml(pickerId)}"
                data-picker-search="${escapeHtml(pickerId)}" />
              <div class="searchable-picker-list" data-scroll-key="picker-list:${escapeHtml(pickerId)}">
                ${effAll ? `
                  <button type="button" class="searchable-picker-item ${cur === String(effAll.value ?? '') ? 'is-selected' : ''}"
                    data-${actionAttr}="${escapeHtml(actionPrefix + String(effAll.value ?? ''))}">
                    <span>${escapeHtml(effAll.label)}</span>
                  </button>
                ` : ''}
                ${filtered.length === 0 ? `
                  <div class="text-xs text-muted" style="padding:8px 10px;">无匹配项</div>
                ` : filtered.map((opt) => {
                  const valStr = String(opt.value ?? '');
                  const isSel = cur === valStr;
                  return `
                    <button type="button" class="searchable-picker-item ${isSel ? 'is-selected' : ''}"
                      ${opt.disabled ? 'disabled' : ''}
                      data-${actionAttr}="${escapeHtml(actionPrefix + valStr)}">
                      <span class="truncate">${escapeHtml(opt.label)}</span>
                      ${opt.sub ? `<span class="font-mono text-xs text-subtle">${escapeHtml(opt.sub)}</span>` : ''}
                    </button>
                  `;
                }).join('')}
              </div>
            </div>
          ` : ''}
        </div>
      </div>
    `;
  }

  // Default mode: 'inline' (for full-width subpages & role routing when options > 10)
  const recLimit = recommendLimit ?? 6;
  const recommended = options
    .filter((o) => !selectedOpt || String(o.value ?? '') !== cur)
    .slice(0, recLimit);

  return `
    <div class="searchable-picker">
      <div class="choice-pills" style="margin-bottom:8px;">
        ${allOption ? `
          <button type="button" class="choice-pill ${cur === String(allOption.value ?? '') ? 'is-selected' : ''}"
            ${disabled ? 'disabled' : ''}
            data-${actionAttr}="${escapeHtml(actionPrefix + String(allOption.value ?? ''))}">
            ${escapeHtml(allOption.label)}
          </button>
        ` : ''}
        ${selectedOpt ? `
          <button type="button" class="choice-pill is-selected"
            ${disabled ? 'disabled' : ''}
            data-${actionAttr}="${escapeHtml(actionPrefix + String(selectedOpt.value ?? ''))}">
            ✓ ${escapeHtml(selectedOpt.label)}
          </button>
        ` : ''}
        ${recommended.map((opt) => {
          const valStr = String(opt.value ?? '');
          return `
            <button type="button" class="choice-pill"
              ${disabled || opt.disabled ? 'disabled' : ''}
              data-${actionAttr}="${escapeHtml(actionPrefix + valStr)}">
              ${escapeHtml(opt.label)}
            </button>
          `;
        }).join('')}
      </div>
      <input type="search" class="input-field searchable-picker-input"
        style="height:32px;margin-bottom:6px;"
        value="${escapeHtml(qRaw)}"
        placeholder="${escapeHtml(placeholder)}"
        ${disabled ? 'disabled' : ''}
        data-focus-key="picker:${escapeHtml(pickerId)}"
        data-picker-search="${escapeHtml(pickerId)}" />
      <div class="searchable-picker-list" style="max-height:180px;overflow-y:auto;" data-scroll-key="picker-list:${escapeHtml(pickerId)}">
        ${filtered.length === 0 ? `
          <div class="text-xs text-muted" style="padding:8px 10px;">无匹配项（共 ${options.length} 条可选）</div>
        ` : filtered.map((opt) => {
          const valStr = String(opt.value ?? '');
          const isSel = cur === valStr;
          return `
            <button type="button" class="searchable-picker-item ${isSel ? 'is-selected' : ''}"
              ${disabled || opt.disabled ? 'disabled' : ''}
              data-${actionAttr}="${escapeHtml(actionPrefix + valStr)}">
              <span class="truncate">${isSel ? '✓ ' : ''}${escapeHtml(opt.label)}</span>
              ${opt.sub ? `<span class="font-mono text-xs text-subtle">${escapeHtml(opt.sub)}</span>` : ''}
            </button>
          `;
        }).join('')}
      </div>
    </div>
  `;
}

// Automatically switches between Tier 2 Choice Pills (<= 10) and Tier 3 Searchable Pill Picker (> 10)
export function renderAdaptivePills({
  pickerId,
  options = [],
  value = '',
  actionAttr = 'pick-field',
  actionPrefix = '',
  mode = 'inline',
  pickerState = {},
  allOption = null,
  placeholder = '检索名称或 ID…',
  disabled = false,
  mono = false,
}) {
  if (options.length > 10) {
    return renderSearchablePillPicker({
      pickerId,
      options,
      value,
      actionAttr,
      actionPrefix,
      mode,
      pickerState,
      allOption,
      placeholder,
      disabled,
    });
  }
  const fullOpts = allOption ? [allOption, ...options] : options;
  return renderChoicePills({
    options: fullOpts,
    value,
    actionAttr,
    actionPrefix,
    size: mode === 'toolbar' ? 'sm' : 'md',
    disabled,
    mono,
  });
}

// Standard Full-Width Subpage Header (single row: ← Back + 20px/600 title + status/tools, zero Primary CTA)
export function renderSubpageHeader({
  backLabel = '返回列表',
  backAttr = 'close-subpage',
  backVal = '1',
  title,
  badgeHtml = '',
  rightHtml = '',
}) {
  return `
    <div class="subpage-header">
      <div class="flex-row flex-wrap" style="gap:10px;align-items:center;min-width:0;">
        <button type="button" class="btn btn-sm" data-${backAttr}="${escapeHtml(backVal)}">
          ${icon('arrowLeft', 14)} ${escapeHtml(backLabel)}
        </button>
        <h1 style="font-size:20px;font-weight:600;line-height:1.3;margin:0;color:var(--c-ink);">${escapeHtml(title)}</h1>
        ${badgeHtml}
      </div>
      ${rightHtml ? `<div class="flex-row flex-wrap" style="gap:8px;align-items:center;">${rightHtml}</div>` : ''}
    </div>
  `;
}

// Standard Full-Width Subpage Footer (Primary submit on LEFT, Cancel on RIGHT, 8px gap, U3.3)
export function renderSubpageFooter({
  primaryHtml,
  secondaryHtml = '',
  cancelLabel = '取消',
  cancelAttr = 'close-subpage',
  cancelVal = '1',
  hintHtml = '',
}) {
  return `
    <div class="subpage-footer">
      <div class="flex-row flex-wrap" style="gap:8px;align-items:center;">
        ${primaryHtml}
        ${secondaryHtml}
        <button type="button" class="btn" data-${cancelAttr}="${escapeHtml(cancelVal)}">${escapeHtml(cancelLabel)}</button>
      </div>
      ${hintHtml ? `<div class="text-xs text-subtle">${hintHtml}</div>` : ''}
    </div>
  `;
}

// Lightweight Row Overflow Menu (keeps table row visible buttons <= 3, U4.2)
export function renderRowMoreMenu({ menuId, openMenuId = '', items = [] }) {
  const visibleItems = items.filter(Boolean);
  if (!visibleItems.length) return '';
  const isOpen = openMenuId === menuId;
  return `
    <div class="row-more-wrap ${isOpen ? 'is-open open' : ''}">
      <button type="button" class="btn btn-sm" aria-label="更多操作" aria-expanded="${isOpen}" title="更多操作" data-toggle-row-menu="${escapeHtml(menuId)}">
        ${icon('more', 14)}
      </button>
      ${isOpen ? `
        <div class="row-more-menu is-open open" role="menu">
          ${visibleItems.map((it) => {
            if (it.href) {
              return `<a role="menuitem" class="row-more-item" style="display:flex;align-items:center;gap:6px;padding:6px 10px;text-decoration:none;font-size:12.5px;color:var(--c-ink);border-radius:var(--r-md);" href="${escapeHtml(it.href)}" ${it.download ? 'download' : ''}>${escapeHtml(it.label)}</a>`;
            }
            return `
              <button type="button" role="menuitem" class="row-more-item"
                ${it.disabled ? 'disabled' : ''}
                style="display:flex;align-items:center;gap:6px;width:100%;padding:6px 10px;border:0;background:transparent;text-align:left;font-size:12.5px;cursor:pointer;border-radius:var(--r-md);color:${it.danger ? 'var(--c-error-ink)' : 'var(--c-ink)'};"
                ${it.attrs || ''}>
                ${escapeHtml(it.label)}
              </button>
            `;
          }).join('')}
        </div>
      ` : ''}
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
      <span>数据来源：最近 ${points.length} 份含真实 <code class="font-mono">b1_128_256.output_tps</code> 的 <code class="font-mono">evalith.receipt.v1</code></span>
      <span class="font-mono">单位：tok/s</span>
    </div>
  `;
}
