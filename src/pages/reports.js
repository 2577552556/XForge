// 验证报告库 — 一屏紧凑布局 + 零下拉框 + 完整 CRUD（导入/检索/编辑/删除/双报告对比/基线切换）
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
  const selectedIds = ctx.ui.selectedReportIds || [];
  const editRec = ctx.ui.editingReceiptForm || null;

  if (editRec) {
    return `
      <div class="page-body">
        <div class="eng-section">
          <div class="eng-section-head">
            <div class="flex-row" style="gap:8px;">
              <button type="button" class="btn btn-sm" data-close-receipt-edit="1">← 返回报告库</button>
              <strong class="text-sm">编辑验证报告元数据</strong>
              <span class="font-mono text-xs text-subtle">${escapeHtml(editRec.id)}</span>
            </div>
            <button type="button" class="btn btn-sm btn-primary" data-submit-receipt-edit="${escapeHtml(editRec.id)}">保存修改</button>
          </div>
          <div class="eng-section-body flex-col" style="gap:14px;">
            <div class="form-grid-2">
              <div class="field-group" style="margin:0;">
                <label class="field-label">推理引擎</label>
                <input type="text" class="input-field" value="${escapeHtml(editRec.engine || '')}" data-rcp-edit-field="engine" />
              </div>
              <div class="field-group" style="margin:0;">
                <label class="field-label">引擎版本 / Commit</label>
                <input type="text" class="input-field font-mono" value="${escapeHtml(editRec.version || '')}" data-rcp-edit-field="version" />
              </div>
              <div class="field-group" style="margin:0;">
                <label class="field-label">模型名称</label>
                <input type="text" class="input-field" value="${escapeHtml(editRec.model || '')}" data-rcp-edit-field="model" />
              </div>
              <div class="field-group" style="margin:0;">
                <label class="field-label">硬件规格</label>
                <input type="text" class="input-field" value="${escapeHtml(editRec.hardware || '')}" data-rcp-edit-field="hardware" />
              </div>
            </div>
            <div class="field-group" style="margin:0;">
              <label class="field-label">验证阶段标签（Phase Tag）</label>
              <div class="choice-pills" style="gap:6px;">
                ${[['', '未标记'], ['baseline', '初始基线 (baseline)'], ['candidate', '候选回归 (candidate)'], ['smoke', '快速冒烟 (smoke)']].map(([val, lbl]) => `
                  <button type="button" class="choice-pill ${(editRec.phase_tag || '') === val ? 'is-selected' : ''}" data-rcp-edit-pick="phase_tag:${val}">${lbl}</button>
                `).join('')}
              </div>
            </div>
            <div class="flex-row" style="gap:8px;">
              <button type="button" class="btn btn-primary" data-submit-receipt-edit="${escapeHtml(editRec.id)}">保存修改</button>
              <button type="button" class="btn" data-close-receipt-edit="1">取消</button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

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
  const schemas = Array.from(new Set(all.map((r) => r.schema).filter(Boolean)));

  return `
    <div class="page-subnav">
      <div class="flex-row flex-wrap" style="gap:8px;">
        <span class="text-sm fw-600">验证报告库（${all.length} 份）</span>
        ${statusTag(`已设基线 ${baselineCount}`, 'navy', false)}
      </div>
      <div class="flex-row" style="gap:8px;">
        <button type="button" class="btn btn-sm" ${selectedIds.length === 2 ? '' : 'disabled title="请先勾选 2 份报告"'} data-open-compare="1">
          ${icon('compare', 13)} 横向对比 (${selectedIds.length}/2)
        </button>
        <button type="button" class="btn btn-sm btn-primary" data-open-import-receipt="1">${icon('plus', 13)} 导入 Receipt JSON</button>
      </div>
    </div>

    <div class="page-body" style="padding-top:12px;">
      <div class="card-l2">
        <!-- 单行紧凑工具栏（状态胶囊 + 搜索 + Schema 胶囊，零下拉框） -->
        <div class="flex-between flex-wrap" style="gap:10px;padding:10px 14px;border-bottom:1px solid var(--c-border);">
          <div class="choice-pills" style="gap:4px;">
            ${[
              ['all', `全部 (${all.length})`],
              ['passed', `门控通过 (${all.filter((r) => r.gatesPassed === true).length})`],
              ['failed', `失败 (${all.filter((r) => r.gatesPassed === false).length})`],
              ['signed', `已签核 (${all.filter((r) => r.signoff?.status === 'approved').length})`],
              ['baseline', `基线 (${baselineCount})`],
            ].map(([val, lbl]) => `
              <button type="button" class="choice-pill ${f.tab === val ? 'is-selected' : ''}" style="padding:3px 9px;font-size:12px;" data-rf-tab="${val}">${lbl}</button>
            `).join('')}
          </div>
          <div class="flex-row flex-wrap" style="gap:8px;align-items:center;">
            ${schemas.length > 1 ? `
              <div class="choice-pills" style="gap:4px;">
                <button type="button" class="choice-pill ${f.schema === 'all' ? 'is-selected' : ''}" style="padding:2px 8px;font-size:11.5px;" data-rf-schema-pill="all">全部格式</button>
                ${schemas.map((sc) => `
                  <button type="button" class="choice-pill ${f.schema === sc ? 'is-selected' : ''}" style="padding:2px 8px;font-size:11.5px;" data-rf-schema-pill="${escapeHtml(sc)}">${escapeHtml(sc)}</button>
                `).join('')}
              </div>
            ` : ''}
            <div class="search-box" style="width:230px;">
              ${icon('search', 14)}
              <input type="search" class="search-input" placeholder="搜索 Run ID / 模型 / 硬件…" value="${escapeHtml(f.q)}" data-rf-search="1" />
            </div>
          </div>
        </div>

        ${selectedIds.length > 0 ? `
          <div class="table-batch-bar">
            <span>已选择 <strong class="font-mono">${selectedIds.length}</strong> 份报告</span>
            <div class="flex-row" style="gap:6px;">
              <button type="button" class="btn btn-sm btn-primary" ${selectedIds.length === 2 ? '' : 'disabled'} data-open-compare="1">${icon('compare', 13)} 双报告对比</button>
              <button type="button" class="btn btn-sm" style="color:var(--c-error);" data-batch-delete-receipts="1">${icon('trash', 12)} 批量删除 (${selectedIds.length})</button>
              <button type="button" class="btn btn-sm" data-clear-report-sel="1">取消选择</button>
            </div>
          </div>
        ` : ''}

        ${filtered.length === 0 ? emptyState({
          title: all.length === 0 ? '验证报告库为空（0）' : '没有匹配的验证报告',
          description: all.length === 0
            ? '在「优化项目」完成基线或回归验收后，Evalith ReceiptV1 报告会自动永久归档于此；也可点击右上角手动导入。'
            : '请重置筛选条件或导入新的 Receipt JSON。',
          actionHtml: all.length === 0
            ? `<button type="button" class="btn btn-primary" data-nav="tasks">${icon('play', 14)} 前往优化项目</button>`
            : `<button type="button" class="btn" data-rf-clear="1">重置筛选</button>`,
        }) : `
          <div class="table-scroll" style="max-height:calc(100vh - 230px);overflow:auto;">
            <table class="data-table">
              <thead>
                <tr>
                  <th style="width:32px;"></th>
                  <th>Run ID / 引擎版本</th>
                  <th>模型 · 硬件</th>
                  <th>门控与签核</th>
                  <th class="col-num">TTFT / Output TPS</th>
                  <th>基线</th>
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
                        <div class="cell-sub font-mono truncate" style="max-width:230px;">${escapeHtml(r.engine)} · ${escapeHtml(r.version)}${r.phaseTag ? ` · [${escapeHtml(r.phaseTag)}]` : ''}</div>
                      </td>
                      <td>
                        <div class="text-sm truncate" style="max-width:200px;">${escapeHtml(r.model)}</div>
                        <div class="cell-sub">${neutralTag(r.hardware)} <span class="font-mono">${fmtDate(r.createdAt)}</span></div>
                      </td>
                      <td>
                        <div class="flex-row flex-wrap" style="gap:4px;">${gateVerdictTag(r.gatesPassed, r.receiptKind)} ${humanSignoffTag(r.signoff)}</div>
                      </td>
                      <td class="col-num font-mono text-xs">
                        <div>${fmtNum(r.primaryMetrics?.ttftMeanMs ?? r.primaryMetrics?.ttftP50Ms, ' ms', 1)}</div>
                        <div class="cell-sub">${fmtNum(r.primaryMetrics?.outputTps ?? r.primaryMetrics?.throughputTps, ' tok/s', 1)}</div>
                      </td>
                      <td>
                        <button type="button" class="switch-track" role="switch" aria-checked="${r.isAgentBaseline}" data-toggle-baseline="${escapeHtml(r.id)}" data-current-baseline="${r.isAgentBaseline ? '1' : '0'}">
                          <span class="switch-thumb"></span>
                        </button>
                      </td>
                      <td class="col-actions">
                        <div class="row-actions">
                          <button type="button" class="btn btn-sm" data-goto-review="${escapeHtml(r.id)}">验收</button>
                          <button type="button" class="btn btn-sm" data-open-receipt-edit="${escapeHtml(r.id)}">编辑</button>
                          <button type="button" class="btn btn-sm" data-download-report="${escapeHtml(r.id)}">JSON</button>
                          <button type="button" class="btn btn-sm" style="color:var(--c-error);" data-confirm-delete="receipt" data-target-id="${escapeHtml(r.id)}" data-target-name="${escapeHtml(r.id)}">${icon('trash', 12)}</button>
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
