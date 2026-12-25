// 问题知识库与 Agent 闭环状态 — 一屏紧凑布局 + 全宽新建/编辑问题单 + 状态胶囊筛选 + 零下拉框
import { icon } from '../components/icons.js';
import {
  emptyState,
  escapeHtml,
  neutralTag,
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

export function renderAgent(ctx) {
  const issues = ctx.data.issues || [];
  const roles = ctx.data.roleBindings || [];
  const form = ctx.ui.issueSubpageForm || null;

  // Full-width Create / Edit Issue Subpage (zero drawer, zero <select>)
  if (form) {
    const isEdit = Boolean(form.id);
    return `
      <div class="page-body">
        <div class="eng-section">
          <div class="eng-section-head">
            <div class="flex-row" style="gap:8px;">
              <button type="button" class="btn btn-sm" data-close-issue-subpage="1">← 返回问题库</button>
              <strong class="text-sm">${isEdit ? `编辑问题单 · ${escapeHtml(form.id)}` : '新增问题单'}</strong>
            </div>
            <button type="button" class="btn btn-sm btn-primary" data-submit-issue-subpage="${escapeHtml(form.id || 'new')}">保存问题单</button>
          </div>
          <div class="eng-section-body flex-col" style="gap:14px;">
            <div class="field-group" style="margin:0;">
              <label class="field-label">问题标题（必填）</label>
              <input type="text" class="input-field" value="${escapeHtml(form.title || '')}" placeholder="例如：Muse-Glimmer-30B-NVFP4 在 bodesi-102 启动时出现 /model/.cache 只读异常" data-issue-sp-field="title" />
            </div>

            <div class="form-grid-2">
              <div class="field-group" style="margin:0;">
                <label class="field-label">当前状态</label>
                <div class="choice-pills" style="gap:5px;">
                  ${ISSUE_STATUS_OPTS.map(([v, lbl]) => `
                    <button type="button" class="choice-pill ${(form.status || 'open') === v ? 'is-selected' : ''}" data-issue-sp-pick="status:${v}">${lbl}</button>
                  `).join('')}
                </div>
              </div>
              <div class="field-group" style="margin:0;">
                <label class="field-label">所属阶段</label>
                <div class="choice-pills" style="gap:5px;">
                  ${ISSUE_STAGE_OPTS.map(([v, lbl]) => `
                    <button type="button" class="choice-pill ${(form.stage || 'stage-eval') === v ? 'is-selected' : ''}" data-issue-sp-pick="stage:${v}">${lbl}</button>
                  `).join('')}
                </div>
              </div>
            </div>

            <div class="form-grid-2">
              <div class="field-group" style="margin:0;">
                <label class="field-label">关联算力机器</label>
                <input type="text" class="input-field font-mono" value="${escapeHtml(form.server || '')}" placeholder="如 bodesi-102" data-issue-sp-field="server" />
              </div>
              <div class="field-group" style="margin:0;">
                <label class="field-label">标签（逗号分隔）</label>
                <input type="text" class="input-field" value="${escapeHtml(form.tagsText || '')}" placeholder="day0, sm120, nvfp4" data-issue-sp-field="tagsText" />
              </div>
            </div>

            <div class="field-group" style="margin:0;">
              <label class="field-label">现象描述、关键日志与根因 / 解决措施（支持 Markdown）</label>
              <textarea class="textarea-field font-mono" rows="9" style="font-size:12.5px;line-height:1.55;" placeholder="粘贴最小复现命令、报错栈与排查结论…" data-issue-sp-field="body_md">${escapeHtml(form.body_md || '')}</textarea>
            </div>

            <div class="flex-row" style="gap:8px;">
              <button type="button" class="btn btn-primary" data-submit-issue-subpage="${escapeHtml(form.id || 'new')}">保存问题单</button>
              <button type="button" class="btn" data-close-issue-subpage="1">取消</button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  const q = (ctx.ui.issueQuery || '').toLowerCase();
  const statusFilter = ctx.ui.issueStatusFilter || 'all';
  const boundRolesCount = roles.filter((r) => r.primary_model_id).length;

  const filtered = issues.filter((i) => {
    if (statusFilter !== 'all' && i.status !== statusFilter) return false;
    if (q && !`${i.id} ${i.title} ${i.server} ${i.status} ${(i.tags || []).join(' ')}`.toLowerCase().includes(q)) return false;
    return true;
  });

  return `
    <div class="page-subnav">
      <div class="flex-row flex-wrap" style="gap:8px;">
        <span class="text-sm fw-600">问题知识库（${issues.length} 条）</span>
        ${statusTag(`Agent 角色已绑定 ${boundRolesCount}/${roles.length}`, boundRolesCount === roles.length && roles.length > 0 ? 'success' : 'warning', false)}
      </div>
      <div class="flex-row" style="gap:8px;">
        <button type="button" class="btn btn-sm" data-nav="ai-models">${icon('sparkles', 13)} 配置 Agent 与模型</button>
        <button type="button" class="btn btn-sm btn-primary" data-open-issue-form="new">${icon('plus', 13)} 新增问题单</button>
      </div>
    </div>

    <div class="page-body" style="padding-top:12px;">
      <div class="card-l2">
        <!-- 单行紧凑筛选工具栏：状态胶囊 + 搜索 -->
        <div class="flex-between flex-wrap" style="gap:10px;padding:10px 14px;border-bottom:1px solid var(--c-border);">
          <div class="choice-pills" style="gap:4px;">
            <button type="button" class="choice-pill ${statusFilter === 'all' ? 'is-selected' : ''}" style="padding:3px 9px;font-size:12px;" data-issue-status-filter="all">全部 (${issues.length})</button>
            ${ISSUE_STATUS_OPTS.map(([val, lbl]) => {
              const cnt = issues.filter((i) => i.status === val).length;
              return `<button type="button" class="choice-pill ${statusFilter === val ? 'is-selected' : ''}" style="padding:3px 9px;font-size:12px;" data-issue-status-filter="${val}">${lbl} (${cnt})</button>`;
            }).join('')}
          </div>
          <div class="search-box" style="width:260px;">
            ${icon('search', 14)}
            <input type="search" class="search-input" placeholder="搜索编号、标题、服务器、标签…" value="${escapeHtml(ctx.ui.issueQuery || '')}" data-issue-search="1" />
          </div>
        </div>

        ${filtered.length === 0 ? emptyState({
          title: '没有匹配的问题单',
          description: '点击右上角「新增问题单」或在「人工验收台」退回报告自动建档。',
          actionHtml: `<button type="button" class="btn btn-primary" data-open-issue-form="new">${icon('plus', 14)} 新增问题单</button>`,
        }) : `
          <div class="table-scroll" style="max-height:calc(100vh - 220px);overflow:auto;">
            <table class="data-table">
              <thead>
                <tr>
                  <th>编号 / 标题</th>
                  <th>状态（点击快捷切换）</th>
                  <th>阶段 / 服务器</th>
                  <th>标签</th>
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
                        <button type="button" class="btn btn-sm" style="padding:2px 6px;border:none;background:transparent;" title="点击切换为下一状态" data-quick-issue-status="${escapeHtml(iss.id)}:${nextSt}">
                          ${statusTag(stDef[1], stDef[2], false)}
                        </button>
                      </td>
                      <td class="font-mono text-xs">
                        <div>${escapeHtml(iss.stage || '—')}</div>
                        <div class="cell-sub">${escapeHtml(iss.server || '—')}</div>
                      </td>
                      <td>
                        <div class="flex-row flex-wrap" style="gap:4px;max-width:220px;">
                          ${(iss.tags || []).slice(0, 4).map((t) => neutralTag(t)).join('')}
                          ${(iss.tags || []).length > 4 ? neutralTag(`+${iss.tags.length - 4}`) : ''}
                        </div>
                      </td>
                      <td class="col-actions">
                        <div class="row-actions">
                          <button type="button" class="btn btn-sm" data-open-issue-form="${escapeHtml(iss.id)}">编辑</button>
                          <button type="button" class="btn btn-sm" data-export-issue-md="${escapeHtml(iss.id)}">.md</button>
                          <button type="button" class="btn btn-sm" style="color:var(--c-error);" data-confirm-delete="issue" data-target-id="${escapeHtml(iss.id)}" data-target-name="${escapeHtml(iss.id)}">删除</button>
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
