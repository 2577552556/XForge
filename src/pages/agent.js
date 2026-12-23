// Page 4: Agent 自优化与问题知识库 — Honest Empty Live Queue + Real issues/*.md Records
import { icon } from '../components/icons.js';
import {
  alertBanner,
  emptyState,
  escapeHtml,
  neutralTag,
  statusTag,
} from '../components/primitives.js';

export function renderAgent(ctx) {
  const realIssues = ctx.real.issues;
  const userIssues = ctx.user.userIssues;
  const allIssues = [...userIssues, ...realIssues];
  const resolvedCount = allIssues.filter((i) => i.status === 'resolved').length;
  const openCount = allIssues.length - resolvedCount;

  return `
    <div class="page-subnav">
      <div class="flex-row flex-wrap">
        <span class="text-sm fw-600">Agent 自优化调度与真实问题库</span>
        ${statusTag('实时运行中 0', 'neutral', false)}
        ${statusTag(`真实问题档案 ${allIssues.length}`, 'navy', false)}
      </div>
      <div class="flex-row">
        <button type="button" class="btn btn-primary" data-nav="review">${icon('bug', 14)} 前往人工验收台提交问题</button>
      </div>
    </div>

    <div class="page-body">
      ${alertBanner({
        tone: 'info',
        title: 'Agent 自动演化调度器尚未接入后端（如实显示 0 运行中任务）',
        fact: '当前无正在运行的自动修复进程，页面不虚构 AB/BA 进度条或补丁 Diff。',
        actionText: '下方已接入仓库 issues/ 目录中的全部真实实战问题记录（FactLedger），在人工验收台新记录的问题也会立即归档至此并支持导出标准 Markdown。',
      })}

      <div class="grid-kpi-4">
        <div class="kpi-card"><div class="kpi-label">运行中 Agent 进程</div><div class="kpi-value">0</div><div class="kpi-meta">待接入 Evolith / Evalith 调度后端</div></div>
        <div class="kpi-card"><div class="kpi-label">仓库真实问题档案</div><div class="kpi-value">${realIssues.length}</div><div class="kpi-meta">来源：issues/2026-12-23-*.md</div></div>
        <div class="kpi-card"><div class="kpi-label">本地新登记问题</div><div class="kpi-value">${userIssues.length}</div><div class="kpi-meta">来自人工验收台退回记录</div></div>
        <div class="kpi-card"><div class="kpi-label">已解决 / 待处理</div><div class="kpi-value">${resolvedCount} / ${openCount}</div><div class="kpi-meta">100% 来自真实问题状态字段</div></div>
      </div>

      <!-- 实时 Agent 队列（诚实空态） -->
      <div class="card-l2">
        <div class="card-header">
          <div>
            <h2 class="card-title">实时 Agent 闭环执行队列</h2>
            <p class="card-subtitle">接入后端后自动展示：历史报告加载 → 最小复现探针 → Evolith Surgical Repair → AB/BA 回归</p>
          </div>
        </div>
        ${emptyState({
          title: '当前无运行中的 Agent 自优化任务',
          description: '未连接远端 Evolith / Coding Agent 执行服务，因此不展示任何模拟进度。',
        })}
      </div>

      <!-- 真实问题记录库（来源：issues/*.md + 用户本地新增） -->
      <div class="card-l2">
        <div class="card-header">
          <div>
            <h2 class="card-title">真实问题记录库（FactLedger · 来源 issues/*.md）</h2>
            <p class="card-subtitle">点击问题编号查看完整摘要与标签；用户新登记的问题可一键导出标准 issues Markdown</p>
          </div>
        </div>
        <div class="table-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th>编号 / 标题</th>
                <th>状态</th>
                <th>阶段 / 服务器</th>
                <th>标签</th>
                <th>来源</th>
                <th class="col-actions">操作</th>
              </tr>
            </thead>
            <tbody>
              ${allIssues.map((iss) => `
                <tr>
                  <td>
                    <button type="button" class="cell-primary-link font-mono" data-open-issue="${escapeHtml(iss.id)}">${escapeHtml(iss.id)}</button>
                    <div class="cell-sub" style="max-width:420px;">${escapeHtml(iss.title)}</div>
                  </td>
                  <td>${statusTag(iss.status, iss.status === 'resolved' ? 'success' : 'warning')}</td>
                  <td class="font-mono text-xs">
                    <div>${escapeHtml(iss.stage || '—')}</div>
                    <div class="cell-sub">${escapeHtml(iss.server || '—')}</div>
                  </td>
                  <td>
                    <div class="flex-row flex-wrap" style="gap:4px;max-width:260px;">
                      ${(iss.tags || []).slice(0, 4).map((t) => neutralTag(t)).join('')}
                      ${(iss.tags || []).length > 4 ? neutralTag(`+${iss.tags.length - 4}`) : ''}
                    </div>
                  </td>
                  <td class="font-mono text-xs text-muted">${escapeHtml(iss.sourceFile || '本地新建')}</td>
                  <td class="col-actions">
                    <div class="row-actions">
                      <button type="button" class="btn btn-sm" data-open-issue="${escapeHtml(iss.id)}">详情</button>
                      <button type="button" class="btn btn-sm" data-export-issue-md="${escapeHtml(iss.id)}">${icon('download', 13)} .md</button>
                    </div>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}
