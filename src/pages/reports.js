// Page 5: 验证报告库 (Persistent ReceiptV1 Vault + Agent Baseline Binding + Side-by-Side Diff)
import { icon } from '../components/icons.js';
import {
  backendLabel,
  emptyState,
  escapeHtml,
  gateVerdictTag,
  humanStatusTag,
  neutralTag,
  statusTag,
} from '../components/primitives.js';

export function renderReports(ctx) {
  const f = ctx.ui.reportFilters;
  const all = ctx.state.reports;
  const selectedIds = ctx.ui.selectedReportIds;

  const filtered = all.filter((r) => {
    if (f.tab === 'approved' && r.humanStatus !== 'approved') return false;
    if (f.tab === 'pending' && r.humanStatus !== 'pending') return false;
    if (f.tab === 'baseline' && !r.isAgentBaseline) return false;
    if (f.tab === 'rejected' && r.humanStatus !== 'rejected') return false;
    if (f.backend !== 'all' && r.backend !== f.backend) return false;
    if (f.q) {
      const q = f.q.toLowerCase();
      if (!`${r.id} ${r.title} ${r.engineVersion} ${r.hardware} ${r.reviewer}`.toLowerCase().includes(q)) return false;
    }
    return true;
  });

  const baselineCount = all.filter((r) => r.isAgentBaseline).length;

  return `
    <div class="page-subnav">
      <div class="flex-row flex-wrap">
        <span class="text-sm fw-600">验证报告持久归档库（ReceiptV1）</span>
        ${statusTag(`${baselineCount} 份已绑定为 Agent 下轮基线`, 'navy', false)}
      </div>
      <div class="flex-row">
        <button type="button" class="btn btn-primary" ${selectedIds.length === 2 ? '' : 'disabled title="请在下方勾选 2 份报告进行横向对比"'} data-open-compare="1">
          ${icon('compare', 14)} 横向对比所选报告 (${selectedIds.length}/2)
        </button>
      </div>
    </div>

    <div class="page-body">
      <div class="card-l2">
        <!-- Layer 1: 40px underline tabs + summary -->
        <div class="panel-layer1">
          <div class="underline-tabs" role="tablist">
            ${[
              ['all', '全部报告', all.length],
              ['approved', '人工已签核', all.filter((r) => r.humanStatus === 'approved').length],
              ['baseline', 'Agent 下轮基线', baselineCount],
              ['pending', '待人工签核', all.filter((r) => r.humanStatus === 'pending').length],
              ['rejected', '失败 / 退回留档', all.filter((r) => r.humanStatus === 'rejected').length],
            ].map(([val, lbl, cnt]) => `
              <button type="button" class="underline-tab ${f.tab === val ? 'active' : ''}" data-rf-tab="${val}">
                ${lbl} <span class="tab-count">${cnt}</span>
              </button>
            `).join('')}
          </div>
          <div class="layer1-summary">
            <span><strong>${all.length}</strong>永久归档</span>
            <span><strong>${all.reduce((s, r) => s + r.reusedByAgentCount, 0)}</strong>Agent 累计读取次数</span>
          </div>
        </div>

        <!-- Layer 2: 32px unified filter bar -->
        <div class="panel-layer2">
          <div class="filter-left">
            <div class="search-box">
              ${icon('search', 15)}
              <input type="search" class="search-input" placeholder="搜索 Receipt ID、引擎版本、签核人…" value="${escapeHtml(f.q)}" data-rf-search="1" />
            </div>
            <select class="select-ctrl" data-rf-backend="1" aria-label="按后端筛选">
              <option value="all" ${f.backend === 'all' ? 'selected' : ''}>全部硬件后端</option>
              <option value="sm120" ${f.backend === 'sm120' ? 'selected' : ''}>NVIDIA SM120</option>
              <option value="sail" ${f.backend === 'sail' ? 'selected' : ''}>平头哥 SAIL</option>
              <option value="ascend" ${f.backend === 'ascend' ? 'selected' : ''}>华为 Ascend</option>
              <option value="dcu" ${f.backend === 'dcu' ? 'selected' : ''}>海光 DCU</option>
            </select>
          </div>
          <div class="filter-right">
            <span class="text-xs text-subtle">勾选任意 2 份报告可进行双报告指标对比</span>
          </div>
        </div>

        <!-- Batch bar when rows selected (§4.14 #16) -->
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
          title: '没有匹配的归档验证报告',
          description: '请调整筛选条件或重置搜索关键词。',
          actionHtml: `<button type="button" class="btn" data-rf-clear="1">重置筛选</button>`,
        }) : `
          <div class="table-scroll">
            <table class="data-table">
              <thead>
                <tr>
                  <th style="width:36px;"></th>
                  <th>报告 ID / 标题</th>
                  <th>硬件与引擎</th>
                  <th>门控 / 人工签核</th>
                  <th class="col-num">TTFT / TPS</th>
                  <th class="col-num">Logprob 漂移</th>
                  <th>Agent 下轮基线</th>
                  <th class="col-num">Agent 复用</th>
                  <th class="col-actions">操作</th>
                </tr>
              </thead>
              <tbody>
                ${filtered.map((r) => {
                  const checked = selectedIds.includes(r.id);
                  return `
                    <tr class="${checked ? 'row-selected' : ''}">
                      <td>
                        <input type="checkbox" class="checkbox-ctrl" ${checked ? 'checked' : ''} data-toggle-report-sel="${r.id}" aria-label="选择报告 ${escapeHtml(r.id)}" />
                      </td>
                      <td>
                        <button type="button" class="cell-primary-link font-mono" data-open-report="${r.id}">${escapeHtml(r.id)}</button>
                        <div class="cell-sub">${escapeHtml(r.title)}</div>
                      </td>
                      <td>
                        <div class="flex-row flex-wrap" style="gap:4px;">
                          ${neutralTag(r.hardware)}
                          ${neutralTag(backendLabel(r.backend))}
                        </div>
                        <div class="cell-sub font-mono">${escapeHtml(r.engineVersion)}</div>
                      </td>
                      <td>
                        <div class="flex-row flex-wrap" style="gap:4px;">
                          ${gateVerdictTag(r.gateVerdict)}
                          ${humanStatusTag(r.humanStatus)}
                        </div>
                        <div class="cell-sub">${escapeHtml(r.reviewer)} · ${escapeHtml(r.createdAt)}</div>
                      </td>
                      <td class="col-num">
                        <div>${r.metrics.ttftMs} ms</div>
                        <div class="cell-sub">${r.metrics.tps} tok/s</div>
                      </td>
                      <td class="col-num" style="color:${r.metrics.logprobMaxDiff > 0.03 ? 'var(--c-error-ink)' : 'var(--c-ink)'};">
                        ${r.metrics.logprobMaxDiff.toFixed(4)}
                      </td>
                      <td>
                        <button type="button" class="switch-track" role="switch" aria-checked="${r.isAgentBaseline}" data-toggle-baseline="${r.id}" title="开启后 Agent 下一轮自动引用该报告作为基线">
                          <span class="switch-thumb"></span>
                        </button>
                      </td>
                      <td class="col-num">${r.reusedByAgentCount} 次</td>
                      <td class="col-actions">
                        <div class="row-actions">
                          <button type="button" class="btn btn-sm" data-open-report="${r.id}">详情</button>
                          <button type="button" class="btn btn-sm" data-download-report="${r.id}">${icon('download', 13)} JSON</button>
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
