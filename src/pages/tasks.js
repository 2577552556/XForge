// 核心串联页：任务流水线（选算力机空闲卡 + 选模型权重 + 自动带出三组件版本 → 真实 SSH 执行 & 实时日志 → 人工验收）
import { icon } from '../components/icons.js';
import {
  emptyState,
  escapeHtml,
  fmtDate,
  neutralTag,
  statusTag,
} from '../components/primitives.js';

const MODE_LABELS = {
  preflight_only: '仅预检与环境核验',
  evalith_verify: 'Evalith 真实门控验证',
  evolve_and_verify: '验证 + Evolith 优化',
  day0_bringup: 'Day-0 新模型预检',
};

function taskStatusTag(st) {
  const map = {
    queued: ['排队中', 'info'],
    running: ['执行中', 'navy'],
    awaiting_review: ['待人工确认', 'warning'],
    completed: ['已完成', 'success'],
    failed: ['执行失败', 'error'],
    cancelled: ['已取消', 'neutral'],
  };
  const [lbl, tone] = map[st] || [st, 'neutral'];
  return statusTag(lbl, tone, true);
}

export function renderTasks(ctx) {
  const tasks = ctx.data.tasks || [];
  const filter = ctx.ui.taskFilter || 'all';
  const filtered = tasks.filter((t) => {
    if (filter === 'running') return ['queued', 'running'].includes(t.status);
    if (filter === 'review') return t.status === 'awaiting_review';
    if (filter === 'done') return ['completed', 'failed', 'cancelled'].includes(t.status);
    return true;
  });

  const canLaunch = ctx.data.machines.some((m) => m.auth_status !== 'forbidden') && ctx.data.weights.length > 0;

  return `
    <div class="page-subnav">
      <div class="pill-tabs" role="tablist">
        <button type="button" class="pill-tab ${filter === 'all' ? 'active' : ''}" data-tf-tab="all">全部任务 <span class="tab-count">${tasks.length}</span></button>
        <button type="button" class="pill-tab ${filter === 'running' ? 'active' : ''}" data-tf-tab="running">运行中 <span class="tab-count">${tasks.filter((t) => ['queued', 'running'].includes(t.status)).length}</span></button>
        <button type="button" class="pill-tab ${filter === 'review' ? 'active' : ''}" data-tf-tab="review">待人工确认 <span class="tab-count">${tasks.filter((t) => t.status === 'awaiting_review').length}</span></button>
        <button type="button" class="pill-tab ${filter === 'done' ? 'active' : ''}" data-tf-tab="done">已结束 <span class="tab-count">${tasks.filter((t) => ['completed', 'failed', 'cancelled'].includes(t.status)).length}</span></button>
      </div>
      <div class="flex-row">
        <button type="button" class="btn btn-primary" ${canLaunch ? '' : 'disabled title="请先在资产筹备中配置可用算力机与至少 1 个模型权重"'} data-open-task-form="1">
          ${icon('play', 14)} 新建并启动验证任务
        </button>
      </div>
    </div>

    <div class="page-body">
      <div class="card-l1">
        <div class="flex-between flex-wrap">
          <div class="text-sm fw-600">如何使用 XForge 串联跑通一次任务</div>
          <span class="text-xs text-subtle">全程真实 SSH 执行，不拟造任何日志或结果</span>
        </div>
        <div class="steps-row" style="grid-template-columns:repeat(4,minmax(0,1fr));">
          <div class="step-card is-done"><div class="text-xs fw-600">① 准备资产</div><div class="text-xs text-muted">算力机 (${ctx.data.machines.length}) · 权重 (${ctx.data.weights.length}) · 三组件版本 (${(ctx.data.componentVersions || []).length})</div></div>
          <div class="step-card is-active"><div class="text-xs fw-600">② 启动任务</div><div class="text-xs text-muted">选机器空闲卡 + 权重 + 锁定三组件 SHA，实时看 SSH 日志</div></div>
          <div class="step-card"><div class="text-xs fw-600">③ 人工验收台</div><div class="text-xs text-muted">验证报告自动入库并带出沙箱地址，人工试测签核或提问题</div></div>
          <div class="step-card"><div class="text-xs fw-600">④ 归档与交付</div><div class="text-xs text-muted">签核报告设为下轮基线，解锁镜像构建与部署包导出</div></div>
        </div>
      </div>

      <div class="card-l2">
        ${filtered.length === 0 ? emptyState({
          title: tasks.length === 0 ? '还没有发起过验证任务（0）' : '当前状态下暂无任务',
          description: '点击右上角「新建并启动验证任务」：选择已探测好的算力机（如 bodesi-102）、模型权重（如 MiMo-9B）与自动带出的 XEngine / Evolith / Evalith 默认版本即可真实下发执行。',
          actionHtml: `<button type="button" class="btn btn-primary" ${canLaunch ? '' : 'disabled'} data-open-task-form="1">${icon('play', 14)} 发起第一个验证任务</button>`,
        }) : `
          <div class="table-scroll">
            <table class="data-table">
              <thead>
                <tr>
                  <th>任务名称 / 模式</th>
                  <th>目标机器与卡号</th>
                  <th>模型权重与基础镜像</th>
                  <th>锁定三组件 SHA</th>
                  <th>当前状态与步骤</th>
                  <th class="col-actions">操作</th>
                </tr>
              </thead>
              <tbody>
                ${filtered.map((t) => {
                  const lv = t.locked_versions || {};
                  const shaLine = ['xengine', 'evolith', 'evalith']
                    .map((k) => `${k[0].toUpperCase()}:${lv[k]?.sha ? lv[k].sha.slice(0, 7) : '—'}`)
                    .join(' · ');
                  return `
                    <tr>
                      <td>
                        <button type="button" class="cell-primary-link fw-500" data-open-task-detail="${escapeHtml(t.id)}">${escapeHtml(t.name)}</button>
                        <div class="cell-sub">${neutralTag(MODE_LABELS[t.task_mode] || t.task_mode)} <span class="font-mono">${fmtDate(t.created_at)}</span></div>
                      </td>
                      <td>
                        <div class="font-mono text-xs fw-500">${escapeHtml(t.machine_name || t.machine_id)}</div>
                        <div class="cell-sub font-mono">GPU ${escapeHtml(t.gpu_indices)} · ${escapeHtml(t.machine_backend || '')}</div>
                      </td>
                      <td>
                        <div class="text-sm truncate" style="max-width:210px;">${escapeHtml(t.weight_name || t.weight_id)}</div>
                        <div class="cell-sub truncate" style="max-width:210px;">${escapeHtml(t.base_image_name || '未选镜像')}</div>
                      </td>
                      <td class="font-mono text-xs">${escapeHtml(shaLine)}</td>
                      <td>
                        ${taskStatusTag(t.status)}
                        <div class="cell-sub truncate" style="max-width:200px;" title="${escapeHtml(t.error_message || t.current_step)}">${escapeHtml(t.current_step)}</div>
                      </td>
                      <td class="col-actions">
                        <div class="row-actions">
                          <button type="button" class="btn btn-sm" data-open-task-detail="${escapeHtml(t.id)}">实时日志</button>
                          ${t.result_receipt_id ? `<button type="button" class="btn btn-sm" data-goto-review="${escapeHtml(t.result_receipt_id)}">去人工验收</button>` : ''}
                          ${['queued', 'running'].includes(t.status)
                            ? `<button type="button" class="btn btn-sm" data-cancel-task="${escapeHtml(t.id)}">取消</button>`
                            : `<button type="button" class="btn btn-sm" data-confirm-delete="task" data-target-id="${escapeHtml(t.id)}" data-target-name="${escapeHtml(t.name)}">删除</button>`}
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
