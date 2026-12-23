// 问题知识库与 Agent 就绪态 — Full SQLite Issues CRUD + Bound AI Role Summary
import { icon } from '../components/icons.js';
import {
  emptyState,
  escapeHtml,
  neutralTag,
  statusTag,
} from '../components/primitives.js';

export function renderAgent(ctx) {
  const issues = ctx.data.issues;
  const roles = ctx.data.roleBindings;
  const models = ctx.data.aiModels;
  const q = (ctx.ui.issueQuery || '').toLowerCase();

  const filtered = issues.filter((i) => (
    !q || `${i.id} ${i.title} ${i.server} ${i.status} ${(i.tags || []).join(' ')}`.toLowerCase().includes(q)
  ));

  const findModelLabel = (mid) => {
    if (!mid) return null;
    const m = models.find((x) => x.id === mid);
    return m ? `${m.display_name} (${m.model_id})` : null;
  };

  return `
    <div class="page-subnav">
      <div class="flex-row flex-wrap">
        <span class="text-sm fw-600">问题知识库（Issues）与 Agent 闭环状态</span>
        ${statusTag(`问题档案 ${issues.length}`, 'navy', false)}
      </div>
      <div class="flex-row">
        <button type="button" class="btn" data-nav="ai-models">${icon('sparkles', 14)} 配置 Agent AI 模型</button>
        <button type="button" class="btn btn-primary" data-open-issue-form="new">${icon('plus', 14)} 新增问题单</button>
      </div>
    </div>

    <div class="page-body">
      <!-- Agent 角色当前绑定状态（直连真实 ai_models 配置） -->
      <div class="card-l1">
        <div class="flex-between">
          <div class="text-sm fw-600">Agent 角色当前绑定的 AI 模型（第三阶段自动闭环底座）</div>
          <button type="button" class="btn btn-sm" data-nav="ai-models">前往绑定</button>
        </div>
        <div class="grid-cards-auto">
          ${roles.map((r) => {
            const prim = findModelLabel(r.primary_model_id);
            return `
              <div class="card-l2-padded" style="padding:12px;">
                <div class="flex-between" style="margin-bottom:4px;">
                  <span class="text-sm fw-600">${escapeHtml(r.role_name)}</span>
                  ${prim ? statusTag('已绑定', 'success', false) : statusTag('未绑定', 'warning', false)}
                </div>
                <div class="text-xs text-muted font-mono">${escapeHtml(prim || '尚未绑定可用 AI 模型')}</div>
              </div>
            `;
          }).join('')}
        </div>
      </div>

      <!-- 真实问题单 CRUD 表 -->
      <div class="card-l2">
        <div class="panel-layer2">
          <div class="filter-left">
            <div class="search-box" style="width:280px;">
              ${icon('search', 15)}
              <input type="search" class="search-input" placeholder="搜索问题编号、标题、服务器、标签…" value="${escapeHtml(ctx.ui.issueQuery || '')}" data-issue-search="1" />
            </div>
          </div>
          <div class="filter-right">
            <span class="text-xs text-subtle">共 ${filtered.length} 条（已解决 ${issues.filter((i) => i.status === 'resolved').length} · 待处理 ${issues.filter((i) => i.status !== 'resolved').length}）</span>
          </div>
        </div>

        ${filtered.length === 0 ? emptyState({
          title: '没有匹配的问题单',
          description: '点击右上角「新增问题单」或在「人工验收台」退回报告自动建档。',
        }) : `
          <div class="table-scroll">
            <table class="data-table">
              <thead>
                <tr>
                  <th>编号 / 标题</th>
                  <th>状态</th>
                  <th>阶段 / 服务器</th>
                  <th>标签</th>
                  <th class="col-actions">操作</th>
                </tr>
              </thead>
              <tbody>
                ${filtered.map((iss) => `
                  <tr>
                    <td>
                      <button type="button" class="cell-primary-link font-mono" data-open-issue="${escapeHtml(iss.id)}">${escapeHtml(iss.id)}</button>
                      <div class="cell-sub" style="max-width:440px;">${escapeHtml(iss.title)}</div>
                    </td>
                    <td>${statusTag(iss.status, iss.status === 'resolved' ? 'success' : iss.status === 'in-progress' ? 'info' : 'warning')}</td>
                    <td class="font-mono text-xs">
                      <div>${escapeHtml(iss.stage || '—')}</div>
                      <div class="cell-sub">${escapeHtml(iss.server || '—')}</div>
                    </td>
                    <td>
                      <div class="flex-row flex-wrap" style="gap:4px;max-width:240px;">
                        ${(iss.tags || []).slice(0, 4).map((t) => neutralTag(t)).join('')}
                        ${(iss.tags || []).length > 4 ? neutralTag(`+${iss.tags.length - 4}`) : ''}
                      </div>
                    </td>
                    <td class="col-actions">
                      <div class="row-actions">
                        <button type="button" class="btn btn-sm" data-open-issue-form="${escapeHtml(iss.id)}">编辑</button>
                        <button type="button" class="btn btn-sm" data-export-issue-md="${escapeHtml(iss.id)}">${icon('download', 13)} .md</button>
                        <button type="button" class="btn btn-sm" data-confirm-delete="issue" data-target-id="${escapeHtml(iss.id)}" data-target-name="${escapeHtml(iss.id)}">删除</button>
                      </div>
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        `}
      </div>
    </div>
  `;
}
