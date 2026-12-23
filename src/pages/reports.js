// 验证报告库 — SQLite Persistent ReceiptV1 Vault + Import JSON + Baseline Binding + Compare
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
  const all = ctx.data.receipts || [];
  const selectedIds = ctx.ui.selectedReportIds;

  const filtered = all.filter((r) => {
    if (f.tab === 'passed' && r.gatesPassed !== true) return false;
    if (f.tab === 'failed' && r.gatesPassed !== false) return false;
    if (f.tab === 'signed' && r.signoff?.status !== 'approved') return false;
    if (f.tab === 'baseline' && !r.isAgentBaseline) return false;
    if (f.schema !== 'all' && r.schema !== f.schema) return false;
    if (f.q) {
      const q = f.q.toLowerCase();
      if (!`${r.id} ${r.engine} ${r.version} ${r.model} ${r.hardware} ${r.suiteId || ''} ${r.sourceFile}`.toLowerCase().includes(q)) return false;
    }
    return true;
  });

  const baselineCount = all.filter((r) => r.isAgentBaseline).length;
  const schemas = Array.from(new Set(all.map((r) => r.schema)));

  return `
    <div class="page-subnav">
      <div class="flex-row flex-wrap">
        <span class="text-sm fw-600">验证报告库（SQLite 永久归档 · ${all.length} 份）</span>
        ${statusTag(`已设为下轮基线 ${baselineCount}`, 'navy', false)}
      </div>
      <div class="flex-row">
        <button type="button" class="btn" ${selectedIds.length === 2 ? '' : 'disabled title="请先勾选 2 份报告"'} data-open-compare="1">
          ${icon('compare', 14)} 横向对比 (${selectedIds.length}/2)
        </button>
        <button type="button" class="btn btn-primary" data-open-import-receipt="1">${icon('plus', 14)} 导入 Receipt JSON</button>
      </div>
    </div>

    <div class="page-body">
      <div class="card-l2">
        <div class="panel-layer1">
          <div class="underline-tabs" role="tablist">
            ${[
              ['all', '全部报告', all.length],
              ['passed', '门控通过', all.filter((r) => r.gatesPassed === true).length],
              ['failed', 'Fail-Stop / 失败', all.filter((r) => r.gatesPassed === false).length],
              ['signed', '人工已签核', all.filter((r) => r.signoff?.status === 'approved').length],
              ['baseline', '优化基线', baselineCount],
            ].map(([val, lbl, cnt]) => `
              <button type="button" class="underline-tab ${f.tab === val ? 'active' : ''}" data-rf-tab="${val}">
                ${lbl} <span class="tab-count">${cnt}</span>
              </button>
            `).join('')}
          </div>
          <div class="layer1-summary">
            <span><strong>${filtered.length}</strong>当前匹配</span>
          </div>
        </div>

        <div class="panel-layer2">
          <div class="filter-left">
            <div class="search-box" style="width:280px;">
              ${icon('search', 15)}
              <input type="search" class="search-input" placeholder="搜索 Run ID、模型、版本、Suite、硬件…" value="${escapeHtml(f.q)}" data-rf-search="1" />
            </div>
            <select class="select-ctrl" data-rf-schema="1" aria-label="按 Schema 筛选">
              <option value="all" ${f.schema === 'all' ? 'selected' : ''}>全部 Schema</option>
              ${schemas.map((sc) => `<option value="${escapeHtml(sc)}" ${f.schema === sc ? 'selected' : ''}>${escapeHtml(sc)}</option>`).join('')}
            </select>
          </div>
          <div class="filter-right">
            <span class="text-xs text-subtle">保留原始 ReceiptV1 JSON，可直接作为下轮 --incumbent 对比基线</span>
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
          title: all.length === 0 ? '验证报告库为空（0）' : '没有匹配的验证报告',
          description: all.length === 0
            ? '在「任务流水线」完成优化前基线或优化后回归验收后，真实 Evalith ReceiptV1 报告会自动永久归档于此；也可点击右上角手动导入。'
            : '请重置筛选条件或点击右上角导入新的 Evalith Receipt JSON。',
          actionHtml: all.length === 0
            ? `<button type="button" class="btn btn-primary" data-nav="tasks">${icon('play', 14)} 去发起验证任务</button>`
            : `<button type="button" class="btn" data-rf-clear="1">重置筛选</button>`,
        }) : `
          <div class="table-scroll">
            <table class="data-table">
              <thead>
                <tr>
                  <th style="width:36px;"></th>
                  <th>Run ID / 引擎版本 / 阶段</th>
                  <th>模型 · Suite · 硬件</th>
                  <th>门控与判定</th>
                  <th>人工签核</th>
                  <th class="col-num">主场景 TTFT</th>
                  <th class="col-num">主场景 Output TPS</th>
                  <th>设为基线</th>
                  <th class="col-actions">操作</th>
                </tr>
              </thead>
              <tbody>
                ${filtered.map((r) => {
                  const checked = selectedIds.includes(r.id);
                  return `
                    <tr class="${checked ? 'row-selected' : ''}">
                      <td><input type="checkbox" class="checkbox-ctrl" ${checked ? 'checked' : ''} data-toggle-report-sel="${escapeHtml(r.id)}" /></td>
                      <td>
                        <button type="button" class="cell-primary-link font-mono" data-open-receipt="${escapeHtml(r.id)}">${escapeHtml(r.id)}</button>
                        <div class="cell-sub font-mono truncate" style="max-width:250px;" title="${escapeHtml(r.version)}">
                          ${escapeHtml(r.engine)} · ${escapeHtml(r.version)}
                          ${r.phaseTag === 'baseline' ? ' · [基线]' : r.phaseTag === 'candidate' ? ' · [回归]' : ''}
                        </div>
                      </td>
                      <td>
                        <div class="text-sm truncate" style="max-width:210px;">${escapeHtml(r.model)}</div>
                        <div class="cell-sub">${neutralTag(r.suiteId || '—')} ${neutralTag(r.hardware)} <span class="font-mono">${fmtDate(r.createdAt)}</span></div>
                      </td>
                      <td>
                        <div class="flex-row flex-wrap">${gateVerdictTag(r.gatesPassed, r.receiptKind)} ${r.verdictStatus ? statusTag(r.verdictStatus, r.verdictStatus === 'ACCEPTED' ? 'success' : r.verdictStatus === 'REJECTED' ? 'error' : 'info', false) : ''}</div>
                        <div class="cell-sub font-mono">${r.gatePassedCount}/${r.gateCaseCount} 用例${r.hasRawReceipt ? ' · 原件就绪' : ''}</div>
                      </td>
                      <td>${humanSignoffTag(r.signoff)}</td>
                      <td class="col-num">
                        ${fmtNum(r.primaryMetrics?.ttftMeanMs, ' ms', 1)}
                        <div class="cell-sub font-mono">${escapeHtml(r.primaryMetrics?.scenarioId || '')}</div>
                      </td>
                      <td class="col-num">${fmtNum(r.primaryMetrics?.outputTps, '', 1)}</td>
                      <td>
                        <button type="button" class="switch-track" role="switch" aria-checked="${r.isAgentBaseline}" data-toggle-baseline="${escapeHtml(r.id)}" data-current-baseline="${r.isAgentBaseline ? '1' : '0'}">
                          <span class="switch-thumb"></span>
                        </button>
                      </td>
                      <td class="col-actions">
                        <div class="row-actions">
                          <button type="button" class="btn btn-sm" data-open-receipt="${escapeHtml(r.id)}">详情</button>
                          <button type="button" class="btn btn-sm" data-goto-review="${escapeHtml(r.id)}">验收台</button>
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
