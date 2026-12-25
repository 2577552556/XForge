// 验证报告库 (#reports) — 消除重复标题横幅 + 全宽导入子界面 + 全宽治理外壳编辑子界面（实测事实列永久只读）
// 原子批量删除 (api.batchDeleteReceipts)、全量可视化列举选择、单视口唯一 .btn-primary、行内动作 <= 3、零裸色
import { icon } from '../components/icons.js';
import {
  emptyState,
  escapeHtml,
  fmtDate,
  fmtNum,
  gateVerdictTag,
  humanSignoffTag,
  kvGrid,
  neutralTag,
  renderAdaptivePills,
  renderChoicePills,
  renderRowMoreMenu,
  renderSubpageFooter,
  renderSubpageHeader,
  statusTag,
} from '../components/primitives.js';

export function initReportImportSubpage() {
  return {
    mode: 'import',
    filename: '',
    rawJson: '',
  };
}

export function initReportEditSubpage(receipt) {
  return {
    mode: 'edit',
    id: receipt.id,
    phase_tag: receipt.phaseTag || '',
    campaign_id: receipt.campaignId || '',
    round_id: receipt.roundId || '',
    is_agent_baseline: Boolean(receipt.isAgentBaseline),
  };
}

function renderImportReceiptSubpage(ctx, f) {
  return `
    <div class="page-body">
      ${renderSubpageHeader({
        backLabel: '返回验证报告库',
        backAttr: 'close-report-subpage',
        title: '导入外部验证报告 (ReceiptV1 JSON)',
      })}

      <div style="display:grid;grid-template-columns:minmax(0,1.9fr) minmax(300px,1fr);gap:18px;align-items:start;">
        <div class="eng-section" style="margin:0;">
          <div class="eng-section-head">
            <div class="form-section-title"><span class="form-section-num">1</span> 上传本地 JSON 文件或粘贴原始 ReceiptV1</div>
          </div>
          <div class="eng-section-body flex-col" style="gap:14px;">
            <div class="field-group">
              <label class="field-label">方式 A：选择本地 ReceiptV1 JSON 文件 (.json)</label>
              <input type="file" id="receipt-file-input" accept=".json,application/json" class="input-field" style="padding:8px;" />
            </div>
            <div class="field-group">
              <label class="field-label">方式 B：直接粘贴原始 ReceiptV1 JSON 正文</label>
              <textarea id="receipt-json-textarea" class="textarea-field font-mono" style="min-height:240px;font-size:12px;" placeholder='{"schema_version": "evalith.receipt.v1", "run_id": "...", ...}' data-focus-key="report:rawJson" data-sp-form="reportSubpage" data-sp-field="rawJson">${escapeHtml(f.rawJson || '')}</textarea>
            </div>
          </div>
        </div>

        <div class="eng-section" style="margin:0;position:sticky;top:16px;">
          <div class="eng-section-head"><strong class="text-xs">不可变评测收据审计契约</strong></div>
          <div class="eng-section-body flex-col" style="gap:10px;font-size:12.5px;">
            <div class="card-l3 text-xs text-muted">导入的收据将自动校验 <code>evalith.receipt.v1</code> 结构并标记为外部导入来源，完整保留不可变原件 <code>raw_receipt_json</code> 供同口径 <code>--incumbent</code> 回归比对。</div>
            <div class="card-l3 text-xs text-muted">入库后，引擎、版本、模型、硬件、门控结果及压测数值等实测事实列永久只读锁死，仅允许维护阶段标签与项目归属等治理外壳。</div>
          </div>
        </div>
      </div>

      ${renderSubpageFooter({
        primaryHtml: `<button type="button" class="btn btn-primary" data-submit-import-receipt="1">${icon('check', 14)} 解析并导入报告库</button>`,
        cancelAttr: 'close-report-subpage',
      })}
    </div>
  `;
}

function renderEditReceiptSubpage(ctx, f) {
  const r = (ctx.data.receipts || []).find((x) => x.id === f.id);
  if (!r) {
    return `<div class="page-body"><div class="card-l2-padded text-sm text-muted">未找到验证报告 ${escapeHtml(f.id)}。<button type="button" class="btn btn-sm" data-close-report-subpage="1">返回</button></div></div>`;
  }
  const campaigns = ctx.data.campaigns || [];
  const selectedCamp = campaigns.find((c) => c.id === f.campaign_id);
  const campRounds = selectedCamp?.rounds || [];

  const campOpts = campaigns.map((c) => ({
    value: c.id,
    label: c.name,
    sub: `${c.machine_name || ''} · ${c.weight_name || ''}`,
  }));

  return `
    <div class="page-body">
      ${renderSubpageHeader({
        backLabel: '返回验证报告库',
        backAttr: 'close-report-subpage',
        title: `编辑报告治理外壳 · ${r.id}`,
        badgeHtml: `${gateVerdictTag(r.gatesPassed, r.receiptKind)} ${humanSignoffTag(r.signoff)}`,
      })}

      <div style="display:grid;grid-template-columns:minmax(0,1.9fr) minmax(300px,1fr);gap:18px;align-items:start;">
        <div class="flex-col" style="gap:16px;">
          <!-- Section 1: Immutable Measured Facts (Read-Only) -->
          <div class="eng-section" style="margin:0;">
            <div class="eng-section-head">
              <div class="form-section-title"><span class="form-section-num">1</span> 不可变实测事实指纹（防篡改只读锁定）</div>
              ${neutralTag('Immutable Audit Facts')}
            </div>
            <div class="eng-section-body">
              ${kvGrid([
                { key: 'Run ID', val: r.id, mono: true, copy: r.id },
                { key: 'Schema', val: r.schema || 'evalith.receipt.v1', mono: true },
                { key: '推理引擎（只读）', val: r.engine || '—', mono: true },
                { key: '引擎版本 / Commit（只读）', val: r.version || '—', mono: true },
                { key: '模型名称（只读）', val: r.model || '—', mono: true },
                { key: '硬件规格 / TP（只读）', val: `${r.hardware || '—'}${r.tpSize ? ` (TP=${r.tpSize})` : ''}`, mono: true },
              ], 3)}
            </div>
          </div>

          <!-- Section 2: Mutable Governance Shell -->
          <div class="eng-section" style="margin:0;">
            <div class="eng-section-head">
              <div class="form-section-title"><span class="form-section-num">2</span> 可变治理外壳配置</div>
              <span class="form-section-sub">仅更新组织归属、阶段标记与回归基线指针</span>
            </div>
            <div class="eng-section-body flex-col" style="gap:14px;">
              <div class="field-group">
                <label class="field-label">验证阶段标签 (phase_tag)</label>
                ${renderChoicePills({
                  value: f.phase_tag || '',
                  actionAttr: 'rcp-edit-pick',
                  actionPrefix: 'phase_tag:',
                  options: [
                    { value: '', label: '未标记' },
                    { value: 'baseline', label: '初始基线 (baseline)' },
                    { value: 'candidate', label: '候选回归 (candidate)' },
                    { value: 'smoke', label: '快速冒烟 (smoke)' },
                    { value: 'release_cert', label: '交付认证 (release_cert)' },
                  ],
                })}
              </div>

              <div class="field-group">
                <label class="field-label">关联优化项目 (campaign_id)</label>
                ${renderAdaptivePills({
                  pickerId: 'receipt-edit-campaign',
                  options: campOpts,
                  value: f.campaign_id || '',
                  actionAttr: 'rcp-edit-pick',
                  actionPrefix: 'campaign_id:',
                  mode: 'inline',
                  pickerState: ctx.ui.pickers,
                  allOption: { value: '', label: '不关联优化项目' },
                  placeholder: '检索优化项目名称…',
                })}
              </div>

              ${selectedCamp ? `
                <div class="field-group">
                  <label class="field-label">关联迭代轮次 (round_id)</label>
                  ${renderChoicePills({
                    value: f.round_id || '',
                    actionAttr: 'rcp-edit-pick',
                    actionPrefix: 'round_id:',
                    options: [
                      { value: '', label: '不绑定特定轮次' },
                      ...campRounds.map((rd) => ({
                        value: rd.id,
                        label: `第 ${rd.round_no} 轮${rd.ladder_level ? ` · ${rd.ladder_level}` : ''} · ${rd.title}`,
                      })),
                    ],
                  })}
                </div>
              ` : ''}

              <div class="field-group">
                <label class="field-label">Agent 回归对比基线开关 (is_agent_baseline)</label>
                ${renderChoicePills({
                  value: f.is_agent_baseline ? '1' : '0',
                  actionAttr: 'rcp-edit-pick',
                  actionPrefix: 'is_agent_baseline:',
                  options: [
                    { value: '0', label: '普通归档报告' },
                    { value: '1', label: '★ 设为 Agent 回归对比基线 (--incumbent)' },
                  ],
                })}
              </div>
            </div>
          </div>
        </div>

        <div class="eng-section" style="margin:0;position:sticky;top:16px;">
          <div class="eng-section-head"><strong class="text-xs">治理外壳与引用保护边界</strong></div>
          <div class="eng-section-body flex-col" style="gap:10px;font-size:12.5px;">
            <div class="card-l3 text-xs text-muted">系统严格区分「不可变评测事实」与「可变治理外壳」：任何人工编辑均不会触碰 <code>raw_receipt_json</code>、门控判定与各场景延迟/吞吐实测数据。</div>
            <div class="card-l3 text-xs text-muted">已被成品镜像或代码演化包交付引用的收据受 <code>HTTP 409</code> 引用锁保护，不可被误删。</div>
          </div>
        </div>
      </div>

      ${renderSubpageFooter({
        primaryHtml: `<button type="button" class="btn btn-primary" data-submit-receipt-edit="${escapeHtml(r.id)}">${icon('check', 14)} 保存治理外壳</button>`,
        cancelAttr: 'close-report-subpage',
      })}
    </div>
  `;
}

export function renderReports(ctx) {
  if (ctx.ui.reportSubpage) {
    return ctx.ui.reportSubpage.mode === 'import'
      ? renderImportReceiptSubpage(ctx, ctx.ui.reportSubpage)
      : renderEditReceiptSubpage(ctx, ctx.ui.reportSubpage);
  }

  const f = ctx.ui.reportFilters;
  const all = ctx.data.receipts || [];
  const selectedIds = ctx.ui.selectedReportIds || [];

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
  const allFilteredSelected = filtered.length > 0 && filtered.every((r) => selectedIds.includes(r.id));

  return `
    <div class="page-body" style="padding-top:12px;">
      <div class="card-l2">
        <!-- 单行紧凑工具栏（零重复页头、状态胶囊 + Schema 胶囊 + 搜索 + 唯一主按钮） -->
        <div class="panel-layer2" style="padding:10px 14px;gap:10px;">
          <div class="filter-left flex-wrap" style="gap:8px;">
            ${renderChoicePills({
              size: 'sm',
              value: f.tab,
              actionAttr: 'rf-tab',
              options: [
                { value: 'all', label: '全部', count: all.length },
                { value: 'passed', label: '门控通过', count: all.filter((r) => r.gatesPassed === true).length },
                { value: 'failed', label: '未通过', count: all.filter((r) => r.gatesPassed === false).length },
                { value: 'signed', label: '已签核', count: all.filter((r) => r.signoff?.status === 'approved').length },
                { value: 'baseline', label: '基线', count: baselineCount },
              ],
            })}
            ${schemas.length > 1 ? renderChoicePills({
              size: 'sm',
              value: f.schema,
              actionAttr: 'rf-schema-pill',
              options: [
                { value: 'all', label: '全部格式' },
                ...schemas.map((sc) => ({ value: sc, label: sc })),
              ],
            }) : ''}
          </div>
          <div class="filter-right flex-wrap" style="gap:8px;">
            <div class="search-box" style="width:220px;">
              ${icon('search', 14)}
              <input type="search" class="search-input" placeholder="搜索 Run ID / 模型 / 硬件…" value="${escapeHtml(f.q)}" data-focus-key="reports:search" data-rf-search="1" />
            </div>
            <button type="button" class="btn btn-sm" ${selectedIds.length === 2 ? '' : 'disabled title="勾选恰好 2 份报告可进行并排 Diff 对比"'} data-open-compare="1">
              ${icon('compare', 13)} 双报告对比 (${selectedIds.length}/2)
            </button>
            <button type="button" class="btn btn-sm btn-primary" data-open-import-receipt="1">${icon('upload', 13)} 导入验证报告</button>
          </div>
        </div>

        ${selectedIds.length > 0 ? `
          <div class="table-batch-bar">
            <span>已勾选 <strong class="font-mono">${selectedIds.length}</strong> 份验证报告</span>
            <div class="flex-row" style="gap:6px;">
              <button type="button" class="btn btn-sm" ${selectedIds.length === 2 ? '' : 'disabled title="勾选恰好 2 份报告可并排对比"'} data-open-compare="1">${icon('compare', 13)} 双报告对比</button>
              <button type="button" class="btn btn-sm btn-danger-soft" data-confirm-batch-delete-receipts="1">${icon('trash', 12)} 批量删除 (${selectedIds.length})</button>
              <button type="button" class="btn btn-sm" data-clear-report-sel="1">取消选择</button>
            </div>
          </div>
        ` : ''}

        ${filtered.length === 0 ? emptyState({
          iconName: 'reports',
          title: all.length === 0 ? '验证报告库为空（0）' : '没有匹配的验证报告',
          description: all.length === 0
            ? '在「优化项目」完成基线或正式回归验证后，Evalith ReceiptV1 报告将自动永久归档于此；也可点击右上角「导入验证报告」录入外部 JSON。'
            : '当前筛选条件下无匹配结果，可清除筛选条件重试。',
          actionHtml: all.length === 0
            ? `<button type="button" class="btn" data-nav="tasks">${icon('play', 14)} 前往优化项目</button>`
            : `<button type="button" class="btn" data-rf-clear="1">清除筛选条件</button>`,
        }) : `
          <div class="table-scroll" style="max-height:calc(100vh - 190px);overflow:auto;" data-scroll-key="reports-table">
            <table class="data-table">
              <thead>
                <tr>
                  <th style="width:36px;">
                    <input type="checkbox" class="checkbox-ctrl" ${allFilteredSelected ? 'checked' : ''} data-toggle-report-sel-all="1" aria-label="全选当前列表报告" />
                  </th>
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
                          <button type="button" class="btn btn-sm" data-open-receipt-edit="${escapeHtml(r.id)}">编辑外壳</button>
                          ${renderRowMoreMenu({
                            menuId: `rcp:${r.id}`,
                            openMenuId: ctx.ui.openRowMenuId,
                            items: [
                              { label: '查看原件与门控明细', attrs: `data-open-receipt="${escapeHtml(r.id)}"` },
                              { label: '导出原始 JSON', attrs: `data-download-report="${escapeHtml(r.id)}"` },
                              { label: '删除报告（引用核查）', danger: true, attrs: `data-confirm-delete="receipt" data-target-id="${escapeHtml(r.id)}" data-target-name="${escapeHtml(r.id)}"` },
                            ],
                          })}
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
