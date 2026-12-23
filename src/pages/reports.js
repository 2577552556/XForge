// Page 5: 验证报告库 — All 89 Real Receipts from evalith/receipts & evolith/knowledge_packs
import { icon } from '../components/icons.js';
import {
  emptyState,
  escapeHtml,
  fmtDate,
  fmtNum,
  gateVerdictTag,
  humanSignoffTag,
  neutralTag,
  statusTag,
} from '../components/primitives.js';

export function renderReports(ctx) {
  const f = ctx.ui.reportFilters;
  const all = ctx.real.receipts;
  const signoffs = ctx.user.signoffs;
  const baselines = ctx.user.baselines;
  const selectedIds = ctx.ui.selectedReportIds;

  const filtered = all.filter((r) => {
    if (f.tab === 'passed' && r.gatesPassed !== true) return false;
    if (f.tab === 'failed' && r.gatesPassed !== false) return false;
    if (f.tab === 'signed' && signoffs[r.id]?.status !== 'approved') return false;
    if (f.tab === 'baseline' && !baselines[r.id]) return false;
    if (f.schema !== 'all' && r.schema !== f.schema) return false;
    if (f.q) {
      const q = f.q.toLowerCase();
      if (!`${r.id} ${r.engine} ${r.version} ${r.model} ${r.hardware} ${r.sourceFile}`.toLowerCase().includes(q)) return false;
    }
    return true;
  });

  const baselineCount = Object.values(baselines).filter(Boolean).length;
  const schemas = Array.from(new Set(all.map((r) => r.schema)));

  return `
    <div class="page-subnav">
      <div class="flex-row flex-wrap">
        <span class="text-sm fw-600">真实归档验证报告库（${all.length} 份）</span>
        ${statusTag(`已标记基线 ${baselineCount}`, 'navy', false)}
      </div>
      <div class="flex-row">
        <button type="button" class="btn btn-primary" ${selectedIds.length === 2 ? '' : 'disabled title="请在下方勾选 2 份含压测场景的真实报告进行对比"'} data-open-compare="1">
          ${icon('compare', 14)} 横向对比所选报告 (${selectedIds.length}/2)
        </button>
      </div>
    </div>

    <div class="page-body">
      <div class="card-l2">
        <div class="panel-layer1">
          <div class="underline-tabs" role="tablist">
            ${[
              ['all', '全部报告', all.length],
              ['passed', '门控通过', all.filter((r) => r.gatesPassed === true).length],
              ['failed', 'Fail-Stop / 未通过', all.filter((r) => r.gatesPassed === false).length],
              ['signed', '人工已签核', Object.values(signoffs).filter((s) => s.status === 'approved').length],
              ['baseline', 'Agent 下轮基线', baselineCount],
            ].map(([val, lbl, cnt]) => `
              <button type="button" class="underline-tab ${f.tab === val ? 'active' : ''}" data-rf-tab="${val}">
                ${lbl} <span class="tab-count">${cnt}</span>
              </button>
            `).join('')}
          </div>
          <div class="layer1-summary">
            <span><strong>${filtered.length}</strong>匹配条数</span>
          </div>
        </div>

        <div class="panel-layer2">
          <div class="filter-left">
            <div class="search-box" style="width:280px;">
              ${icon('search', 15)}
              <input type="search" class="search-input" placeholder="搜索 Run ID、模型、版本、硬件、路径…" value="${escapeHtml(f.q)}" data-rf-search="1" />
            </div>
            <select class="select-ctrl" data-rf-schema="1" aria-label="按 Schema 筛选">
              <option value="all" ${f.schema === 'all' ? 'selected' : ''}>全部 Schema</option>
              ${schemas.map((sc) => `<option value="${escapeHtml(sc)}" ${f.schema === sc ? 'selected' : ''}>${escapeHtml(sc)}</option>`).join('')}
            </select>
          </div>
          <div class="filter-right">
            <span class="text-xs text-subtle">勾选任意 2 份报告可打开 XL 横向对比抽屉</span>
          </div>
        </div>

        ${selectedIds.length > 0 ? `
          <div class="table-batch-bar">
            <span>已选择 <strong class="font-mono">${selectedIds.length}</strong> 份报告（${selectedIds.join(' · ')}）</span>
            <div class="flex-row">
              <button type="button" class="btn btn-sm btn-primary" ${selectedIds.length === 2 ? '' : 'disabled'} data-open-compare="1">${icon('compare', 13)} 打开双报告对比</button>
              <button type="button" class="btn btn-sm" data-clear-report-sel="1">取消选择</button>
            </div>
          </div>
        ` : ''}

        ${filtered.length === 0 ? emptyState({
          title: '没有匹配的真实归档报告',
          description: '当前筛选结果为空，不会静默回退全量列表。',
          actionHtml: `<button type="button" class="btn" data-rf-clear="1">重置筛选</button>`,
        }) : `
          <div class="table-scroll">
            <table class="data-table">
              <thead>
                <tr>
                  <th style="width:36px;"></th>
                  <th>Run ID / 引擎版本</th>
                  <th>模型与硬件</th>
                  <th>门控结果</th>
                  <th>人工签核</th>
                  <th class="col-num">B1 TTFT</th>
                  <th class="col-num">B1 Output TPS</th>
                  <th>设为基线</th>
                  <th class="col-actions">操作</th>
                </tr>
              </thead>
              <tbody>
                ${filtered.map((r) => {
                  const checked = selectedIds.includes(r.id);
                  const isBase = Boolean(baselines[r.id]);
                  return `
                    <tr class="${checked ? 'row-selected' : ''}">
                      <td>
                        <input type="checkbox" class="checkbox-ctrl" ${checked ? 'checked' : ''} data-toggle-report-sel="${escapeHtml(r.id)}" aria-label="选择报告 ${escapeHtml(r.id)}" />
                      </td>
                      <td>
                        <button type="button" class="cell-primary-link font-mono" data-open-receipt="${escapeHtml(r.id)}">${escapeHtml(r.id)}</button>
                        <div class="cell-sub font-mono truncate" style="max-width:240px;" title="${escapeHtml(r.version)}">${escapeHtml(r.engine)} · ${escapeHtml(r.version)}</div>
                      </td>
                      <td>
                        <div class="text-sm truncate" style="max-width:210px;" title="${escapeHtml(r.model)}">${escapeHtml(r.model)}</div>
                        <div class="cell-sub">${neutralTag(r.hardware)} <span class="font-mono">${fmtDate(r.createdAt)}</span></div>
                      </td>
                      <td>
                        ${gateVerdictTag(r.gatesPassed, r.receiptKind)}
                        <div class="cell-sub font-mono">${r.gatePassedCount}/${r.gateCaseCount} 用例</div>
                      </td>
                      <td>${humanSignoffTag(signoffs[r.id])}</td>
                      <td class="col-num">${fmtNum(r.primaryMetrics?.ttftMeanMs, ' ms', 1)}</td>
                      <td class="col-num">${fmtNum(r.primaryMetrics?.outputTps, '', 1)}</td>
                      <td>
                        <button type="button" class="switch-track" role="switch" aria-checked="${isBase}" data-toggle-baseline="${escapeHtml(r.id)}">
                          <span class="switch-thumb"></span>
                        </button>
                      </td>
                      <td class="col-actions">
                        <div class="row-actions">
                          <button type="button" class="btn btn-sm" data-open-receipt="${escapeHtml(r.id)}">详情</button>
                          <button type="button" class="btn btn-sm" data-download-report="${escapeHtml(r.id)}">${icon('download', 13)} JSON</button>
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
