// 核心串联页：优化前准备 / 优化后回归验收流水线 + 受管沙箱生命周期管理
import { icon } from '../components/icons.js';
import {
  emptyState,
  escapeHtml,
  fmtDate,
  neutralTag,
  statusTag,
} from '../components/primitives.js';

const MODE_LABELS = {
  deploy_preflight: '① 优化前 · 部署预检',
  preflight_only: '① 优化前 · 部署预检',
  day0_bringup: '① 优化前 · Day-0 预检',
  baseline_capture: '② 优化前 · 建立基线',
  candidate_verify: '③ 优化后 · 回归验收',
  evalith_verify: '③ 优化后 · 回归验收',
  evolve_and_verify: '③ 优化后 · 回归验收',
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

function verdictBadge(v) {
  if (!v) return '';
  if (v === 'ACCEPTED' || v === 'BASELINE_OK' || v === 'PASSED') return statusTag(v, 'success', false);
  if (v === 'REJECTED' || v === 'GATE_FAILED') return statusTag(v, 'error', false);
  return statusTag(v, 'warning', false);
}

function sandboxStatusTag(s) {
  const map = {
    running: ['运行中', 'success'],
    starting: ['启动中', 'navy'],
    stopped: ['已释放', 'neutral'],
    error: ['异常', 'error'],
  };
  const [lbl, tone] = map[s.status] || [s.status, 'neutral'];
  return statusTag(lbl, tone, true);
}

export function renderTasks(ctx) {
  const viewTab = ctx.ui.taskViewTab || 'tasks';
  const tasks = ctx.data.tasks || [];
  const sandboxes = ctx.data.sandboxes || [];
  const runningSandboxes = sandboxes.filter((s) => s.status === 'running' || s.status === 'starting');
  const filter = ctx.ui.taskFilter || 'all';
  const filteredTasks = tasks.filter((t) => {
    if (filter === 'running') return ['queued', 'running'].includes(t.status);
    if (filter === 'review') return t.status === 'awaiting_review';
    if (filter === 'done') return ['completed', 'failed', 'cancelled'].includes(t.status);
    return true;
  });

  const canLaunch = ctx.data.machines.some((m) => m.auth_status !== 'forbidden') && ctx.data.weights.length > 0;

  return `
    <div class="page-subnav">
      <div class="pill-tabs" role="tablist">
        <button type="button" class="pill-tab ${viewTab === 'tasks' ? 'active' : ''}" data-task-view="tasks">
          验证与基线任务 <span class="tab-count">${tasks.length}</span>
        </button>
        <button type="button" class="pill-tab ${viewTab === 'sandboxes' ? 'active' : ''}" data-task-view="sandboxes">
          受管沙箱容器 <span class="tab-count">${runningSandboxes.length}/${sandboxes.length}</span>
        </button>
      </div>
      <div class="flex-row">
        ${viewTab === 'tasks' ? `
          <button type="button" class="btn btn-primary" ${canLaunch ? '' : 'disabled title="请先配置可用算力机与至少 1 个模型权重"'} data-open-task-form="1">
            ${icon('play', 14)} 新建并启动任务
          </button>
        ` : `
          <button type="button" class="btn btn-primary" ${canLaunch ? '' : 'disabled'} data-open-sandbox-form="1">
            ${icon('plus', 14)} 启动受管沙箱
          </button>
        `}
      </div>
    </div>

    <div class="page-body">
      <div class="card-l1">
        <div class="flex-between flex-wrap">
          <div class="text-sm fw-600">优化前准备 → 优化后验收 · 全自动受管流程</div>
          <span class="text-xs text-subtle">隔离目录 /data/xforge-work · 仅操作 xforge-sbx-* 受管容器 · 4h 空闲自动释卡</span>
        </div>
        <div class="steps-row" style="grid-template-columns:repeat(4,minmax(0,1fr));">
          <div class="step-card is-done">
            <div class="text-xs fw-600">① 优化前 · 预检与立基线</div>
            <div class="text-xs text-muted">锁 SHA → 挂载源码预检 → 拉基线沙箱跑 Evalith → 永久归档基线</div>
          </div>
          <div class="step-card is-active">
            <div class="text-xs fw-600">② 优化后 · 冷容器回归</div>
            <div class="text-xs text-muted">同口径拉新冷容器 → 带 --incumbent 对比基线 → 保留沙箱在线</div>
          </div>
          <div class="step-card">
            <div class="text-xs fw-600">③ 人工验收台直测签核</div>
            <div class="text-xs text-muted">经 SSH 代理网页直连沙箱试测 → 通过即晋升基线并自动释卡</div>
          </div>
          <div class="step-card">
            <div class="text-xs fw-600">④ 成品镜像与部署包交付</div>
            <div class="text-xs text-muted">仅签核通过版本开放 → 隐私扫描 Dry-Run → 推送镜像导出 Compose</div>
          </div>
        </div>
      </div>

      ${viewTab === 'tasks' ? `
        <div class="card-l2">
          <div class="panel-layer1">
            <div class="underline-tabs" role="tablist">
              <button type="button" class="underline-tab ${filter === 'all' ? 'active' : ''}" data-tf-tab="all">全部任务 <span class="tab-count">${tasks.length}</span></button>
              <button type="button" class="underline-tab ${filter === 'running' ? 'active' : ''}" data-tf-tab="running">运行中 <span class="tab-count">${tasks.filter((t) => ['queued', 'running'].includes(t.status)).length}</span></button>
              <button type="button" class="underline-tab ${filter === 'review' ? 'active' : ''}" data-tf-tab="review">待人工确认 <span class="tab-count">${tasks.filter((t) => t.status === 'awaiting_review').length}</span></button>
              <button type="button" class="underline-tab ${filter === 'done' ? 'active' : ''}" data-tf-tab="done">已结束 <span class="tab-count">${tasks.filter((t) => ['completed', 'failed', 'cancelled'].includes(t.status)).length}</span></button>
            </div>
            <div class="layer1-summary">
              <span><strong>${runningSandboxes.length}</strong>运行中受管沙箱</span>
            </div>
          </div>

          ${filteredTasks.length === 0 ? emptyState({
            title: tasks.length === 0 ? '还没有发起过验证任务（0）' : '当前状态下暂无任务',
            description: '建议先发起一次「② 优化前 · 建立基线」（选 quick_smoke 套件约 1–2 分钟即可完成），后续优化新版本直接跑「③ 优化后 · 回归验收」自动对比并进入人工验收台。',
            actionHtml: `<button type="button" class="btn btn-primary" ${canLaunch ? '' : 'disabled'} data-open-task-form="1">${icon('play', 14)} 发起第一个任务</button>`,
          }) : `
            <div class="table-scroll">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>任务名称 / 阶段 / Suite</th>
                    <th>目标机与空闲卡</th>
                    <th>模型权重与镜像</th>
                    <th>锁定 SHA</th>
                    <th>状态与判定</th>
                    <th class="col-actions">操作</th>
                  </tr>
                </thead>
                <tbody>
                  ${filteredTasks.map((t) => {
                    const lv = t.locked_versions || {};
                    const shaLine = ['xengine', 'evalith']
                      .map((k) => `${k === 'xengine' ? 'XE' : 'EV'}:${lv[k]?.sha ? lv[k].sha.slice(0, 7) : '—'}`)
                      .join(' · ');
                    return `
                      <tr>
                        <td>
                          <button type="button" class="cell-primary-link fw-500" data-open-task-detail="${escapeHtml(t.id)}">${escapeHtml(t.name)}</button>
                          <div class="cell-sub">${neutralTag(MODE_LABELS[t.task_mode] || t.task_mode)} ${neutralTag(t.suite_id || 'quick_smoke')} <span class="font-mono">${fmtDate(t.created_at)}</span></div>
                        </td>
                        <td>
                          <div class="font-mono text-xs fw-500">${escapeHtml(t.machine_name || t.machine_id)}</div>
                          <div class="cell-sub font-mono">GPU ${escapeHtml(t.gpu_indices)} · ${escapeHtml(t.machine_backend || '')}</div>
                        </td>
                        <td>
                          <div class="text-sm truncate" style="max-width:200px;">${escapeHtml(t.weight_name || t.weight_id)}</div>
                          <div class="cell-sub truncate" style="max-width:200px;">${escapeHtml(t.base_image_name || '未选镜像')}</div>
                        </td>
                        <td class="font-mono text-xs">${escapeHtml(shaLine)}</td>
                        <td>
                          <div class="flex-row flex-wrap">${taskStatusTag(t.status)} ${verdictBadge(t.verdict_status)}</div>
                          <div class="cell-sub truncate" style="max-width:210px;" title="${escapeHtml(t.error_message || t.current_step)}">${escapeHtml(t.current_step)}</div>
                        </td>
                        <td class="col-actions">
                          <div class="row-actions">
                            <button type="button" class="btn btn-sm" data-open-task-detail="${escapeHtml(t.id)}">日志</button>
                            ${t.result_receipt_id ? `<button type="button" class="btn btn-sm btn-primary" data-goto-review="${escapeHtml(t.result_receipt_id)}">去验收台</button>` : ''}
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
      ` : `
        <div class="card-l2">
          <div class="card-header">
            <h2 class="card-title">受管 XEngine 沙箱容器 (${sandboxes.length})</h2>
            <span class="text-xs text-subtle">所有受管容器均仅监听目标机 127.0.0.1 端口，由 XForge 经 SSH 安全代理访问</span>
          </div>
          ${sandboxes.length === 0 ? emptyState({
            title: '当前没有受管沙箱容器（0）',
            description: '发起验证任务时会自动在空闲卡拉起受管沙箱；你也可以点击右上角「启动受管沙箱」手动在空闲卡启一个用于多轮复测或手工试测。',
            actionHtml: `<button type="button" class="btn btn-primary" ${canLaunch ? '' : 'disabled'} data-open-sandbox-form="1">${icon('plus', 14)} 启动受管沙箱</button>`,
          }) : `
            <div class="table-scroll">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>沙箱名 / 容器名</th>
                    <th>算力机 / GPU / 端点</th>
                    <th>模型与 XEngine SHA</th>
                    <th>运行状态 / 到期自动回收</th>
                    <th class="col-actions">操作</th>
                  </tr>
                </thead>
                <tbody>
                  ${sandboxes.map((s) => `
                    <tr>
                      <td>
                        <div class="fw-500 text-sm">${escapeHtml(s.name)}</div>
                        <div class="cell-sub font-mono">${escapeHtml(s.container_name)}</div>
                      </td>
                      <td>
                        <div class="font-mono text-xs">${escapeHtml(s.machine_name || s.machine_id)} · GPU ${escapeHtml(s.gpu_indices)}</div>
                        <div class="cell-sub font-mono">${escapeHtml(s.endpoint_url)} · model=${escapeHtml(s.served_model_name)}</div>
                      </td>
                      <td>
                        <div class="text-sm truncate" style="max-width:200px;">${escapeHtml(s.weight_name || s.weight_id)}</div>
                        <div class="cell-sub font-mono">${s.xengine_sha ? `XE@${s.xengine_sha.slice(0, 7)}` : '镜像内置 Worker'}</div>
                      </td>
                      <td>
                        ${sandboxStatusTag(s)}
                        <div class="cell-sub font-mono">${s.status === 'running' && s.expires_at ? `自动回收：${fmtDate(s.expires_at)}` : s.stopped_at ? `已停于 ${fmtDate(s.stopped_at)}` : escapeHtml(s.error_message || '—')}</div>
                      </td>
                      <td class="col-actions">
                        <div class="row-actions">
                          <button type="button" class="btn btn-sm" data-check-sandbox="${escapeHtml(s.id)}">探测健康</button>
                          <button type="button" class="btn btn-sm" data-open-sandbox-logs="${escapeHtml(s.id)}">容器日志</button>
                          ${s.status === 'running' ? `<button type="button" class="btn btn-sm btn-danger-soft" data-confirm-stop-sandbox="${escapeHtml(s.id)}" data-target-name="${escapeHtml(s.container_name)}">停止释卡</button>` : `<button type="button" class="btn btn-sm" data-confirm-delete="sandbox" data-target-id="${escapeHtml(s.id)}" data-target-name="${escapeHtml(s.name)}">删除记录</button>`}
                        </div>
                      </td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          `}
        </div>
      `}
    </div>
  `;
}
