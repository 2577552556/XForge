// 问题知识库 (#agent) — 消除重复标题横幅 + 单行紧凑筛选栏 + 全宽新建/编辑问题单双栏子界面
// 全量可视化列举选择、单视口唯一 .btn-primary、行内动作 <= 3、零裸色
import { icon } from '../components/icons.js';
import {
  emptyState,
  escapeHtml,
  neutralTag,
  renderAdaptivePills,
  renderChoicePills,
  renderSubpageFooter,
  renderSubpageHeader,
  statusTag,
} from '../components/primitives.js';

const ISSUE_STATUS_OPTS = [
  ['open', '待排查', 'warning'],
  ['in-progress', '处理中', 'info'],
  ['resolved', '已解决', 'success'],
  ['wontfix', '已知限制', 'neutral'],
];

const ISSUE_STAGE_OPTS = [
  ['stage-day0', 'Day-0 架构适配'],
  ['stage-eval', 'Evalith 门控与压测'],
  ['stage-opt', '多轮性能优化'],
  ['stage-review', '人工验收退回'],
  ['stage-release', '镜像交付'],
];

export function initIssueSubpageForm(existing = null, preset = null) {
  if (existing) {
    return {
      id: existing.id,
      title: existing.title || '',
      status: existing.status || 'open',
      stage: existing.stage || 'stage-eval',
      server: existing.server || '',
      receipt_id: existing.receipt_id || '',
      tagsText: (existing.tags || []).join(', '),
      body_md: existing.summary || '',
    };
  }
  return {
    id: '',
    title: preset?.title || '',
    status: preset?.status || 'open',
    stage: preset?.stage || 'stage-eval',
    server: preset?.server || '',
    receipt_id: preset?.receipt_id || '',
    tagsText: preset?.tagsText || '',
    body_md: preset?.body_md || preset?.summary || '',
  };
}

export function renderAgent(ctx) {
  const issues = ctx.data.issues || [];
  const roles = ctx.data.roleBindings || [];
  const receipts = ctx.data.receipts || [];
  const machines = ctx.data.machines || [];
  const form = ctx.ui.issueSubpageForm || null;

  if (form) {
    const isEdit = Boolean(form.id);
    const receiptOpts = receipts.map((r) => ({
      value: r.id,
      label: `${r.id} · ${r.model || ''}`,
      sub: r.hardware || '',
    }));
    const machineNames = machines.map((m) => ({ value: m.name, label: m.name, sub: m.backend }));
    const parsedTags = (form.tagsText || '').split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean);

    return `
      <div class="page-body">
        ${renderSubpageHeader({
          backLabel: '返回问题知识库',
          backAttr: 'close-issue-subpage',
          title: isEdit ? `编辑问题单 · ${form.id}` : '新增问题单',
        })}

        <div style="display:grid;grid-template-columns:minmax(0,1.65fr) minmax(300px,1fr);gap:18px;align-items:start;">
          <div class="eng-section" style="margin:0;">
            <div class="eng-section-head">
              <div class="form-section-title"><span class="form-section-num">1</span> 问题定位、阶段归属与最小复现记录</div>
            </div>
            <div class="eng-section-body flex-col" style="gap:14px;">
              <div class="field-group">
                <label class="field-label">问题标题 *</label>
                <input type="text" class="input-field" value="${escapeHtml(form.title || '')}" placeholder="例如：Qwen3.5-32B 在 SM120 开启 FP8 KV 时 32K Needle 门控精度下降" data-focus-key="issue:title" data-issue-sp-field="title" />
              </div>

              <div class="form-grid-2">
                <div class="field-group">
                  <label class="field-label">当前状态</label>
                  ${renderChoicePills({
                    value: form.status || 'open',
                    actionAttr: 'issue-sp-pick',
                    actionPrefix: 'status:',
                    options: ISSUE_STATUS_OPTS.map(([v, lbl]) => ({ value: v, label: lbl })),
                  })}
                </div>
                <div class="field-group">
                  <label class="field-label">所属研发阶段</label>
                  ${renderChoicePills({
                    value: form.stage || 'stage-eval',
                    actionAttr: 'issue-sp-pick',
                    actionPrefix: 'stage:',
                    options: ISSUE_STAGE_OPTS.map(([v, lbl]) => ({ value: v, label: lbl })),
                  })}
                </div>
              </div>

              <div class="field-group">
                <label class="field-label">关联验证报告 (ReceiptV1)</label>
                ${renderAdaptivePills({
                  pickerId: 'issue-form-receipt',
                  options: receiptOpts,
                  value: form.receipt_id || '',
                  actionAttr: 'issue-sp-pick',
                  actionPrefix: 'receipt_id:',
                  mode: 'inline',
                  pickerState: ctx.ui.pickers,
                  allOption: { value: '', label: '不关联特定报告' },
                  placeholder: '检索 Run ID 或模型名…',
                })}
              </div>

              <div class="form-grid-2">
                <div class="field-group">
                  <label class="field-label">关联算力机器</label>
                  ${machineNames.length ? `<div style="margin-bottom:6px;">${renderAdaptivePills({
                    pickerId: 'issue-form-machine',
                    options: machineNames,
                    value: form.server || '',
                    actionAttr: 'issue-sp-pick',
                    actionPrefix: 'server:',
                    mode: 'toolbar',
                    pickerState: ctx.ui.pickers,
                    allOption: { value: '', label: '未指定' },
                  })}</div>` : ''}
                  <input type="text" class="input-field font-mono" value="${escapeHtml(form.server || '')}" placeholder="如 ws-200 或 bodesi-102" data-focus-key="issue:server" data-issue-sp-field="server" />
                </div>
                <div class="field-group">
                  <label class="field-label">工程标签（逗号分隔）</label>
                  <input type="text" class="input-field font-mono" value="${escapeHtml(form.tagsText || '')}" placeholder="day0, sm120, fp8, accuracy" data-focus-key="issue:tagsText" data-issue-sp-field="tagsText" />
                </div>
              </div>

              <div class="field-group">
                <label class="field-label">现象描述、最小复现探针与根因结论（Markdown）</label>
                <textarea class="textarea-field font-mono" rows="10" style="font-size:12.5px;line-height:1.55;" placeholder="按「现状 → 原因 → 修复/规避措施」记录最小复现命令与关键报错堆栈…" data-focus-key="issue:body_md" data-issue-sp-field="body_md">${escapeHtml(form.body_md || '')}</textarea>
              </div>
            </div>
          </div>

          <!-- Right Live Markdown & Dead-End Memory Preview -->
          <div class="eng-section" style="margin:0;position:sticky;top:16px;">
            <div class="eng-section-head"><strong class="text-xs">问题单预览与负样本记忆闭环</strong></div>
            <div class="eng-section-body flex-col" style="gap:12px;font-size:12.5px;">
              <div class="card-l3 flex-col" style="gap:6px;">
                <div class="fw-600 text-sm">${escapeHtml(form.title || '（未填标题）')}</div>
                <div class="flex-row flex-wrap" style="gap:4px;">
                  ${neutralTag(form.stage || 'stage-eval')}
                  ${form.server ? neutralTag(form.server) : ''}
                  ${parsedTags.slice(0, 4).map((t) => neutralTag(t)).join('')}
                </div>
                <pre class="font-mono text-xs text-muted" style="margin:6px 0 0;white-space:pre-wrap;max-height:240px;overflow:auto;">${escapeHtml(form.body_md || '填写左侧复现详情后在此实时预览…')}</pre>
              </div>
              <div class="text-xs text-subtle">未解决的问题单将在关联项目开启第 N+1 轮 Tool-Use Agent 时作为结构化负样本约束自动注入系统提示词，避免重复踩坑。</div>
            </div>
          </div>
        </div>

        ${renderSubpageFooter({
          primaryHtml: `<button type="button" class="btn btn-primary" data-submit-issue-subpage="${escapeHtml(form.id || 'new')}">${icon('check', 14)} ${isEdit ? '保存问题单修改' : '创建问题单'}</button>`,
          cancelAttr: 'close-issue-subpage',
        })}
      </div>
    `;
  }

  const q = (ctx.ui.issueQuery || '').toLowerCase();
  const statusFilter = ctx.ui.issueStatusFilter || 'all';
  const stageFilter = ctx.ui.issueStageFilter || 'all';
  const boundRolesCount = roles.filter((r) => r.primary_model_id).length;

  const filtered = issues.filter((i) => {
    if (statusFilter !== 'all' && i.status !== statusFilter) return false;
    if (stageFilter !== 'all' && i.stage !== stageFilter) return false;
    if (q && !`${i.id} ${i.title} ${i.server} ${i.status} ${(i.tags || []).join(' ')}`.toLowerCase().includes(q)) return false;
    return true;
  });

  return `
    <div class="page-body" style="padding-top:12px;">
      <div class="card-l2">
        <!-- 单行紧凑工具栏（零重复页头：状态胶囊 + 阶段胶囊 + 搜索 + 角色状态紧凑入口 + 唯一主按钮） -->
        <div class="panel-layer2" style="padding:10px 14px;gap:10px;">
          <div class="filter-left flex-wrap" style="gap:8px;">
            ${renderChoicePills({
              size: 'sm',
              value: statusFilter,
              actionAttr: 'issue-status-filter',
              options: [
                { value: 'all', label: '全部', count: issues.length },
                ...ISSUE_STATUS_OPTS.map(([val, lbl]) => ({
                  value: val,
                  label: lbl,
                  count: issues.filter((i) => i.status === val).length,
                })),
              ],
            })}
            ${renderChoicePills({
              size: 'sm',
              value: stageFilter,
              actionAttr: 'issue-stage-filter',
              options: [
                { value: 'all', label: '全部阶段' },
                ...ISSUE_STAGE_OPTS.map(([val, lbl]) => ({ value: val, label: lbl })),
              ],
            })}
          </div>
          <div class="filter-right flex-wrap" style="gap:8px;">
            <button type="button" class="choice-pill font-mono" style="height:32px;font-size:12px;" data-ai-tab="roles" data-nav="ai-models" title="查看或配置 Agent 角色模型路由">
              ${icon('sparkles', 12)} 角色路由 ${boundRolesCount}/${roles.length}
            </button>
            <div class="search-box" style="width:230px;">
              ${icon('search', 14)}
              <input type="search" class="search-input" placeholder="搜索编号、标题、机器、标签…" value="${escapeHtml(ctx.ui.issueQuery || '')}" data-focus-key="agent:search" data-issue-search="1" />
            </div>
            <button type="button" class="btn btn-sm btn-primary" data-open-issue-form="new">${icon('plus', 13)} 新增问题单</button>
          </div>
        </div>

        ${filtered.length === 0 ? emptyState({
          iconName: 'agent',
          title: issues.length === 0 ? '问题知识库暂无记录（0）' : '没有匹配的问题单',
          description: issues.length === 0
            ? '点击右上角「新增问题单」手动归档排障经验，或在「人工验收台」退回报告自动建档。'
            : '当前筛选条件下无匹配结果，可清除筛选条件重试。',
          actionHtml: issues.length === 0
            ? ''
            : `<button type="button" class="btn" data-issue-clear-filter="1">清除筛选条件</button>`,
        }) : `
          <div class="table-scroll" style="max-height:calc(100vh - 190px);overflow:auto;" data-scroll-key="issues-table">
            <table class="data-table">
              <thead>
                <tr>
                  <th>编号 / 问题标题</th>
                  <th>状态（点击快捷流转）</th>
                  <th>研发阶段 / 算力机</th>
                  <th>工程标签</th>
                  <th class="col-actions">操作</th>
                </tr>
              </thead>
              <tbody>
                ${filtered.map((iss) => {
                  const stDef = ISSUE_STATUS_OPTS.find(([v]) => v === iss.status) || ['open', iss.status, 'warning'];
                  const nextSt = iss.status === 'open' ? 'in-progress' : iss.status === 'in-progress' ? 'resolved' : 'open';
                  return `
                    <tr>
                      <td>
                        <button type="button" class="cell-primary-link font-mono" data-open-issue="${escapeHtml(iss.id)}">${escapeHtml(iss.id)}</button>
                        <div class="cell-sub" style="max-width:440px;">${escapeHtml(iss.title)}</div>
                      </td>
                      <td>
                        <button type="button" class="btn btn-sm" style="padding:2px 6px;border:none;background:transparent;" title="点击切换至下一状态" data-quick-issue-status="${escapeHtml(iss.id)}:${nextSt}">
                          ${statusTag(stDef[1], stDef[2], false)}
                        </button>
                      </td>
                      <td class="font-mono text-xs">
                        <div>${escapeHtml(iss.stage || '—')}</div>
                        <div class="cell-sub">${escapeHtml(iss.server || '—')}</div>
                      </td>
                      <td>
                        <div class="flex-row flex-wrap" style="gap:4px;max-width:220px;">
                          ${(iss.tags || []).slice(0, 3).map((t) => neutralTag(t)).join('')}
                          ${(iss.tags || []).length > 3 ? neutralTag(`+${iss.tags.length - 3}`) : ''}
                        </div>
                      </td>
                      <td class="col-actions">
                        <div class="row-actions">
                          <button type="button" class="btn btn-sm" data-open-issue-form="${escapeHtml(iss.id)}">编辑</button>
                          <button type="button" class="btn btn-sm" data-export-issue-md="${escapeHtml(iss.id)}">.md</button>
                          <button type="button" class="btn btn-sm btn-danger-soft" data-confirm-delete="issue" data-target-id="${escapeHtml(iss.id)}" data-target-name="${escapeHtml(iss.id)}">删除</button>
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
