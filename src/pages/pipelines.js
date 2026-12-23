// Page 2: 任务流水线 (Pipelines — SeriesFirstView 2-Layer Header + Keep-Alive Drawer)
import { icon } from '../components/icons.js';
import {
  deltaSpan,
  emptyState,
  escapeHtml,
  gateVerdictTag,
  humanStatusTag,
  neutralTag,
  stageMeta,
  statusTag,
} from '../components/primitives.js';

export function renderPipelines(ctx) {
  const f = ctx.ui.pipelineFilters;
  const all = ctx.state.pipelines;

  const filtered = all.filter((p) => {
    if (f.pill === 'review' && p.stage !== 'awaiting_review') return false;
    if (f.pill === 'running' && !['preflight', 'verifying', 'agent_optimizing'].includes(p.stage)) return false;
    if (f.pill === 'ready' && p.stage !== 'approved_ready') return false;
    if (f.backend !== 'all' && p.backend !== f.backend) return false;
    if (f.modelFamily !== 'all' && p.modelFamily !== f.modelFamily) return false;
    if (f.onlyActionable && !['awaiting_review', 'failed'].includes(p.stage)) return false;
    if (f.q) {
      const q = f.q.toLowerCase();
      const hay = `${p.id} ${p.name} ${p.engineVersion} ${p.nodeName} ${p.hardwareLabel}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const countByBackend = (b) => all.filter((p) => (b === 'all' ? true : p.backend === b)).length;
  const activeChips = [];
  if (f.q) activeChips.push({ key: 'q', label: `关键词: ${f.q}` });
  if (f.modelFamily !== 'all') activeChips.push({ key: 'modelFamily', label: `模型族: ${f.modelFamily}` });
  if (f.onlyActionable) activeChips.push({ key: 'onlyActionable', label: '仅看待人工处理' });

  return `
    <!-- Sticky SubNav: PillTabs left + single Primary CTA right (§3.3) -->
    <div class="page-subnav">
      <div class="pill-tabs" role="tablist" aria-label="流水线视图">
        <button type="button" class="pill-tab ${f.pill === 'all' ? 'active' : ''}" data-pf-pill="all">全部流水线 <span class="tab-count">${all.length}</span></button>
        <button type="button" class="pill-tab ${f.pill === 'review' ? 'active' : ''}" data-pf-pill="review">待人工确认 <span class="tab-count">${all.filter((p) => p.stage === 'awaiting_review').length}</span></button>
        <button type="button" class="pill-tab ${f.pill === 'running' ? 'active' : ''}" data-pf-pill="running">验证 / 优化中 <span class="tab-count">${all.filter((p) => ['preflight', 'verifying', 'agent_optimizing'].includes(p.stage)).length}</span></button>
        <button type="button" class="pill-tab ${f.pill === 'ready' ? 'active' : ''}" data-pf-pill="ready">已验收可导出 <span class="tab-count">${all.filter((p) => p.stage === 'approved_ready').length}</span></button>
      </div>
      <button type="button" class="btn btn-primary" data-open-new-task="1">${icon('plus', 14)} 新建验证优化任务</button>
    </div>

    <div class="page-body">
      <div class="card-l2">
        <!-- Layer 1: 40px --c-tabs-bg underline backend tabs + frameless summary (§3.3 & §4.8) -->
        <div class="panel-layer1">
          <div class="underline-tabs" role="tablist" aria-label="硬件后端分组">
            ${[
              ['all', '全部后端'],
              ['sm120', 'NVIDIA SM120'],
              ['sail', '平头哥 SAIL'],
              ['ascend', '华为 Ascend'],
              ['dcu', '海光 DCU'],
            ].map(([val, lbl]) => `
              <button type="button" class="underline-tab ${f.backend === val ? 'active' : ''}" data-pf-backend="${val}">
                ${lbl} <span class="tab-count">${countByBackend(val)}</span>
              </button>
            `).join('')}
          </div>
          <div class="layer1-summary">
            <span><strong>${all.filter((p) => p.stage === 'awaiting_review').length}</strong>待人工确认</span>
            <span><strong>${all.filter((p) => p.stage === 'agent_optimizing').length}</strong>Agent 修复中</span>
            <span><strong>${all.filter((p) => p.stage === 'approved_ready').length}</strong>已可导出</span>
          </div>
        </div>

        <!-- Layer 2: Unified 32px filter bar (§3.3) -->
        <div class="panel-layer2">
          <div class="filter-left">
            <div class="search-box">
              ${icon('search', 15)}
              <input type="search" class="search-input" placeholder="搜索任务名、引擎 SHA、节点…" value="${escapeHtml(f.q)}" data-pf-search="1" />
            </div>
            <select class="select-ctrl" data-pf-model="1" aria-label="按模型族筛选">
              <option value="all" ${f.modelFamily === 'all' ? 'selected' : ''}>全部模型族</option>
              <option value="Qwen4" ${f.modelFamily === 'Qwen4' ? 'selected' : ''}>Qwen4</option>
              <option value="DeepSeek-V4.1" ${f.modelFamily === 'DeepSeek-V4.1' ? 'selected' : ''}>DeepSeek-V4.1</option>
              <option value="Qwen3.5" ${f.modelFamily === 'Qwen3.5' ? 'selected' : ''}>Qwen3.5</option>
              <option value="Qwen3.8" ${f.modelFamily === 'Qwen3.8' ? 'selected' : ''}>Qwen3.8</option>
            </select>
          </div>
          <div class="filter-right">
            <label class="switch-wrap">
              <button type="button" class="switch-track" role="switch" aria-checked="${f.onlyActionable}" data-pf-actionable="1">
                <span class="switch-thumb"></span>
              </button>
              <span>仅看待处理</span>
            </label>
            <button type="button" class="icon-btn bordered" title="刷新流水线状态" data-refresh-toast="流水线状态已同步至最新">${icon('refresh', 15)}</button>
          </div>
        </div>

        <!-- Active Filter Chips (only rendered when active, §4.1) -->
        ${activeChips.length ? `
          <div class="filter-chips-bar">
            <span class="text-xs text-subtle">生效筛选：</span>
            ${activeChips.map((c) => `
              <span class="filter-chip">${escapeHtml(c.label)} <button type="button" data-pf-clear-chip="${c.key}" aria-label="清除筛选">${icon('x', 12)}</button></span>
            `).join('')}
            <button type="button" class="btn-link text-xs" data-pf-clear-all="1">清除全部</button>
          </div>
        ` : ''}

        <!-- ResourceTable -->
        ${filtered.length === 0 ? emptyState({
          title: '没有匹配当前筛选条件的流水线任务',
          description: 'XForge 严格遵守零静默降级原则：当前筛选结果为空，不会自动回退全量列表。',
          actionHtml: `<button type="button" class="btn" data-pf-clear-all="1">清除筛选条件</button>`,
        }) : `
          <div class="table-scroll">
            <table class="data-table">
              <thead>
                <tr>
                  <th>流水线名称 / 引擎版本</th>
                  <th>硬件与精度</th>
                  <th>当前阶段</th>
                  <th>Evalith 门控</th>
                  <th>人工确认态</th>
                  <th class="col-num">TTFT / TPS</th>
                  <th class="col-actions">操作</th>
                </tr>
              </thead>
              <tbody>
                ${filtered.map((p) => {
                  const sm = stageMeta(p.stage);
                  let primaryRowAction = `<button type="button" class="btn btn-sm" data-open-pipeline="${p.id}">查看详情</button>`;
                  if (p.stage === 'awaiting_review') {
                    primaryRowAction = `<button type="button" class="btn btn-sm" data-goto-review="${p.id}">去人工确认</button>`;
                  } else if (p.stage === 'approved_ready') {
                    primaryRowAction = `<button type="button" class="btn btn-sm" data-open-pipeline="${p.id}" data-drawer-init-tab="export">导出镜像</button>`;
                  } else if (p.stage === 'failed') {
                    primaryRowAction = `<button type="button" class="btn btn-sm" data-dispatch-fix="${p.id}">派发 Agent 修复</button>`;
                  } else if (p.stage === 'agent_optimizing') {
                    primaryRowAction = `<button type="button" class="btn btn-sm" data-goto-agent="${p.id}">追踪 Agent</button>`;
                  }
                  return `
                    <tr>
                      <td>
                        <button type="button" class="cell-primary-link" data-open-pipeline="${p.id}">${escapeHtml(p.name)}</button>
                        <div class="cell-sub font-mono">${escapeHtml(p.id)} · ${escapeHtml(p.engineVersion)}</div>
                      </td>
                      <td>
                        <div class="flex-row flex-wrap" style="gap:4px;">
                          ${neutralTag(p.hardwareLabel)}
                          ${neutralTag(p.precision)}
                        </div>
                        <div class="cell-sub font-mono">${escapeHtml(p.nodeName)}</div>
                      </td>
                      <td>
                        ${statusTag(sm.label, sm.tone, true)}
                        <div class="progress-track" style="width:110px;margin-top:6px;">
                          <div class="progress-fill ${p.stage === 'failed' ? 'danger' : p.stage === 'approved_ready' ? 'success' : ''}" style="width:${p.stageProgress}%;"></div>
                        </div>
                      </td>
                      <td>
                        ${gateVerdictTag(p.gateStatus)}
                        <div class="cell-sub font-mono">
                          <button type="button" class="btn-link text-xs font-mono" data-open-report="${p.reportId}">${escapeHtml(p.reportId)}</button>
                        </div>
                      </td>
                      <td>${humanStatusTag(p.humanReviewStatus)}</td>
                      <td class="col-num">
                        <div>${p.metrics.ttftMs} ms ${deltaSpan(p.metrics.ttftDelta, true)}</div>
                        <div class="cell-sub">${p.metrics.tps} tok/s ${deltaSpan(p.metrics.tpsDelta, false)}</div>
                      </td>
                      <td class="col-actions">
                        <div class="row-actions">
                          ${primaryRowAction}
                          <button type="button" class="btn btn-sm" data-open-pipeline="${p.id}">详情</button>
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
