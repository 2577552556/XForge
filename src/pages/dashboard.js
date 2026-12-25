// 工作台 (#dashboard) — 一屏化架构：单行紧凑 Stage 0 五维离线就绪条 (<= 44px) + 主面板 underline Tabs
// 对齐 OptimizationCampaign 真源，零重复页头、零瀑布流、单视口唯一 .btn-primary、零裸色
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

export function renderDashboard(ctx) {
  const campaigns = ctx.data.campaigns || [];
  const tasks = ctx.data.tasks || [];
  const day0Runs = ctx.data.day0Runs || [];
  const sandboxes = ctx.data.sandboxes || [];
  const receipts = ctx.data.receipts || [];
  const issues = ctx.data.issues || [];
  const ar = ctx.data.assetReadiness;

  const activeCampaigns = campaigns.filter((c) => c.status !== 'archived');
  const pendingReviews = receipts.filter((r) => !r.signoff || r.signoff.status === 'pending');
  const openIssues = issues.filter((i) => i.status !== 'resolved' && i.status !== 'wontfix');
  const runningSandboxes = sandboxes.filter((s) => s.status === 'running' || s.status === 'starting');

  const dashTab = ctx.ui.dashboardTab || 'campaigns';
  const todoTotal = pendingReviews.length + openIssues.length;

  // Single-row compact Stage 0 5-dimension offline asset readiness bar (<= 44px)
  const readinessBarHtml = (ar && Array.isArray(ar.checks)) ? `
    <div class="card-l2" style="padding:6px 12px;min-height:40px;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
      <div class="flex-row flex-wrap" style="gap:6px;align-items:center;">
        ${ar.allRequiredReady
          ? statusTag(`Stage 0 就绪 ${ar.readyRequired}/${ar.totalRequired}`, 'success', true)
          : statusTag(`Stage 0 待完善 ${ar.readyRequired}/${ar.totalRequired}`, 'warning', true)}
        <div class="choice-pills choice-pills-sm" style="gap:4px;">
          ${ar.checks.map((ck) => {
            const mark = ck.status === 'ready' ? '✓' : ck.status === 'optional' ? '○' : '!';
            const warn = ck.status !== 'ready' && ck.status !== 'optional';
            return `
              <button type="button" class="choice-pill font-mono"
                ${warn ? 'style="border-color:var(--c-warning-border);color:var(--c-warning-ink);"' : ''}
                title="${escapeHtml(ck.detail || ck.summary)}"
                data-nav="${escapeHtml(ck.route)}">
                ${mark} ${escapeHtml(ck.title)} · ${escapeHtml(ck.summary)}
              </button>
            `;
          }).join('')}
        </div>
      </div>
      <button type="button" class="btn btn-sm" ${ctx.ui.busyKey === 'catalog:all' ? 'disabled' : ''} data-refresh-local-catalog="all">
        ${icon('refresh', 13)} ${ctx.ui.busyKey === 'catalog:all' ? '重检中…' : '重检本地代码'}
      </button>
    </div>
  ` : '';

  let tabBodyHtml = '';
  if (dashTab === 'campaigns') {
    tabBodyHtml = activeCampaigns.length === 0 ? emptyState({
      iconName: 'pipelines',
      title: '暂无进行中的优化项目（0）',
      description: '建立优化项目以锁定目标算力机、本地权重与部署约束，系统将自动核算 Roofline 三道物理墙并驱动多轮迭代优化与人工签核。',
      actionHtml: `
        <div class="flex-row" style="gap:8px;justify-content:center;">
          <button type="button" class="btn" data-open-campaign-form="new" data-campaign-trigger="tester_report">${icon('upload', 14)} 从测试报告创建</button>
          <button type="button" class="btn" data-nav="weights">扫描或登记模型权重</button>
        </div>
      `,
    }) : `
      <div class="table-scroll" data-scroll-key="dashboard-campaigns">
        <table class="data-table">
          <thead>
            <tr>
              <th>优化项目名称</th>
              <th>算力机器 · 模型权重</th>
              <th>部署约束</th>
              <th>迭代进度与活跃任务</th>
              <th class="col-num">基线 → 当前最佳 TPOT</th>
              <th class="col-actions">操作</th>
            </tr>
          </thead>
          <tbody>
            ${activeCampaigns.map((c) => {
              const rf = c.roofline || {};
              const baseM = rf.baselineMetrics || {};
              const curM = rf.currentMetrics || {};
              const dec = rf.decodeRoofline || {};
              const rounds = c.rounds || [];
              const cTasks = tasks.filter((t) => t.campaign_id === c.id);
              const liveTask = cTasks.find((t) => ['queued', 'running'].includes(t.status));
              const campD0Runs = day0Runs
                .filter((dr) => dr.campaign_id === c.id || cTasks.some((t) => t.id === dr.task_id))
                .sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
              const activeD0 = campD0Runs.find((dr) => ['queued', 'running', 'paused'].includes(dr.status)) || null;
              const latestD0 = campD0Runs[0] || null;
              const d0Running = Boolean(activeD0 && ['queued', 'running'].includes(activeD0.status));
              const d0Paused = Boolean(activeD0 && activeD0.status === 'paused');
              const d0Ready = Boolean(!activeD0 && latestD0 && latestD0.status === 'completed' && latestD0.validation_ok === true);
              const failedBaselineTask = !c.baseline_receipt_id
                ? cTasks.find((t) => t.status === 'failed' || (latestD0 && t.id === latestD0.task_id))
                : null;
              const d0TargetTaskId = activeD0?.task_id || latestD0?.task_id || failedBaselineTask?.id || cTasks[0]?.id || '';
              const existingBaselineRound = rounds.find((rd) => rd.round_type === 'onboarding_baseline' || rd.ladder_level === 'Baseline');

              const campReceipts = receipts.filter((r) => r.campaignId === c.id || r.id === c.baseline_receipt_id || r.id === c.best_receipt_id);
              const pendingReviewRcp = campReceipts.find(
                (r) => r.signoff?.status === 'pending' && !['baseline', 'smoke'].includes(r.phaseTag) && r.id !== c.baseline_receipt_id,
              );
              const signedRcp = campReceipts.find(
                (r) => r.signoff?.status === 'approved' && r.gatesPassed === true && r.phaseTag !== 'baseline' && r.id !== c.baseline_receipt_id,
              );
              const hasDelivered = Boolean(c.has_delivered)
                || (ctx.data.releases || []).some((rel) => rel.status === 'published' && (rel.campaign_id === c.id || (signedRcp && rel.receipt_id === signedRcp.id)))
                || (ctx.data.evolutionExports || []).some((ex) => ['ready', 'pushed'].includes(ex.status) && (ex.campaign_id === c.id || (signedRcp && ex.receipt_id === signedRcp.id)));

              const constraintText = [
                `${c.target_gpu_count || 1}卡 ${c.parallel_strategy || 'TP'}`,
                c.target_context_len ? `${Math.round(c.target_context_len / 1024)}K` : '',
                c.target_concurrency ? `C=${c.target_concurrency}` : '',
              ].filter(Boolean).join(' · ');

              let primaryRowActionHtml = '';
              if (activeD0 && d0TargetTaskId) {
                primaryRowActionHtml = `<button type="button" class="btn btn-sm" data-open-task-detail="${escapeHtml(d0TargetTaskId)}">${d0Paused ? '待续跑 · 工作台' : 'AI 编码中 · 工作台'}</button>`;
              } else if (liveTask) {
                primaryRowActionHtml = `<button type="button" class="btn btn-sm" data-open-task-detail="${escapeHtml(liveTask.id)}">实时工作台</button>`;
              } else if (pendingReviewRcp) {
                primaryRowActionHtml = `<button type="button" class="btn btn-sm" data-goto-review="${escapeHtml(pendingReviewRcp.id)}">去验收台</button>`;
              } else if (!c.baseline_receipt_id) {
                if (d0Ready && latestD0?.apply_dir) {
                  primaryRowActionHtml = `<button type="button" class="btn btn-sm" data-promote-day0-run="${escapeHtml(latestD0.id)}">部署立基线</button>`;
                } else if (failedBaselineTask) {
                  primaryRowActionHtml = `<button type="button" class="btn btn-sm" data-open-task-detail="${escapeHtml(failedBaselineTask.id)}">排障工作台</button>`;
                } else {
                  primaryRowActionHtml = `<button type="button" class="btn btn-sm" data-launch-campaign-task="${escapeHtml(c.id)}" ${existingBaselineRound ? `data-launch-round="${escapeHtml(existingBaselineRound.id)}"` : ''} data-launch-mode="onboarding_baseline">建立基线</button>`;
                }
              } else if (signedRcp && !hasDelivered) {
                primaryRowActionHtml = `<button type="button" class="btn btn-sm" data-goto-release="${escapeHtml(c.id)}:${escapeHtml(signedRcp.id)}">去交付</button>`;
              } else {
                primaryRowActionHtml = `<button type="button" class="btn btn-sm" data-open-round-form="${escapeHtml(c.id)}">+ 第 ${rounds.length + 1} 轮</button>`;
              }

              return `
                <tr>
                  <td>
                    <button type="button" class="cell-primary-link fw-600" data-select-campaign="${escapeHtml(c.id)}" data-nav="tasks">${escapeHtml(c.name)}</button>
                    <div class="cell-sub font-mono">${escapeHtml(c.id)} · ${hasDelivered ? '已完成交付' : signedRcp ? '已达里程碑签核' : '演进中'}</div>
                  </td>
                  <td>
                    <div class="text-sm fw-500">${escapeHtml(c.weight_name || c.weight_id)}</div>
                    <div class="cell-sub font-mono">${escapeHtml(c.machine_name || c.machine_id)} (${escapeHtml(c.machine_backend || '—')})</div>
                  </td>
                  <td class="font-mono text-xs">${escapeHtml(constraintText)}</td>
                  <td>
                    <div class="flex-row flex-wrap" style="gap:5px;">
                      ${neutralTag(`共 ${rounds.length} 轮`)}
                      ${d0Running ? statusTag('AI 编码中', 'navy', true) : ''}
                      ${d0Paused ? statusTag('待续跑', 'warning', true) : ''}
                      ${!activeD0 && liveTask ? statusTag('任务执行中', 'navy', true) : ''}
                      ${pendingReviewRcp ? statusTag('待人工验收', 'warning', true) : ''}
                      ${!pendingReviewRcp && hasDelivered ? statusTag('已完成交付', 'success', false) : (!pendingReviewRcp && signedRcp ? statusTag('已签核待交付', 'success', false) : '')}
                      ${!c.baseline_receipt_id && !liveTask && !activeD0 ? (d0Ready ? statusTag('Runner 已就绪', 'success', false) : failedBaselineTask ? statusTag('基线待排障', 'warning', false) : statusTag('待立基线', 'neutral', false)) : ''}
                    </div>
                  </td>
                  <td class="col-num font-mono text-xs">
                    <div>${baseM.tpotMs != null ? `${baseM.tpotMs}ms` : '—'} → <strong>${curM.tpotMs != null ? `${curM.tpotMs}ms` : '—'}</strong></div>
                    <div class="cell-sub">极限 ${dec.practicalTpotMs ? `${dec.practicalTpotMs}ms` : '—'}${dec.mbuPct != null ? ` · MBU ${dec.mbuPct}%` : ''}</div>
                  </td>
                  <td class="col-actions">
                    <div class="row-actions">
                      ${primaryRowActionHtml}
                      <button type="button" class="btn btn-sm" data-select-campaign="${escapeHtml(c.id)}" data-nav="tasks">进入项目</button>
                    </div>
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    `;
  } else if (dashTab === 'todos') {
    tabBodyHtml = todoTotal === 0 ? emptyState({
      iconName: 'checkCircle',
      title: '当前无待验收报告或待修问题（0）',
      description: '所有验证报告已完成签核，且问题知识库中无待排查问题单。',
      actionHtml: `<button type="button" class="btn" data-nav="reports">查看全部历史验证报告</button>`,
    }) : `
      <div class="table-scroll" data-scroll-key="dashboard-todos">
        <table class="data-table">
          <thead>
            <tr>
              <th>待办类型</th>
              <th>编号 / 标题或模型</th>
              <th>环境与阶段</th>
              <th>门控 / 状态</th>
              <th>时间</th>
              <th class="col-actions">操作</th>
            </tr>
          </thead>
          <tbody>
            ${pendingReviews.map((r) => `
              <tr>
                <td>${humanSignoffTag(r.signoff)}</td>
                <td>
                  <button type="button" class="cell-primary-link font-mono fw-600" data-goto-review="${escapeHtml(r.id)}">${escapeHtml(r.id)}</button>
                  <div class="cell-sub">${escapeHtml(r.model || '—')} · ${escapeHtml(r.version || '')}</div>
                </td>
                <td class="font-mono text-xs">${escapeHtml(r.hardware || '—')}</td>
                <td>${gateVerdictTag(r.gatesPassed, r.receiptKind)}</td>
                <td class="font-mono text-xs text-muted">${fmtDate(r.createdAt)}</td>
                <td class="col-actions">
                  <div class="row-actions">
                    <button type="button" class="btn btn-sm" data-goto-review="${escapeHtml(r.id)}">去验收签核</button>
                    <button type="button" class="btn btn-sm" data-open-receipt="${escapeHtml(r.id)}">原件</button>
                  </div>
                </td>
              </tr>
            `).join('')}
            ${openIssues.map((iss) => `
              <tr>
                <td>${statusTag(iss.status === 'in-progress' ? '处理中问题' : '待排查问题', iss.status === 'in-progress' ? 'info' : 'error', true)}</td>
                <td>
                  <button type="button" class="cell-primary-link font-mono fw-600" data-open-issue="${escapeHtml(iss.id)}">${escapeHtml(iss.id)}</button>
                  <div class="cell-sub truncate" style="max-width:340px;">${escapeHtml(iss.title)}</div>
                </td>
                <td class="font-mono text-xs">${escapeHtml(iss.server || '—')} · ${escapeHtml(iss.stage || '—')}</td>
                <td><div class="flex-row flex-wrap" style="gap:4px;">${(iss.tags || []).slice(0, 3).map((t) => neutralTag(t)).join('')}</div></td>
                <td class="font-mono text-xs text-muted">${escapeHtml(iss.date || '—')}</td>
                <td class="col-actions">
                  <div class="row-actions">
                    <button type="button" class="btn btn-sm" data-open-issue-form="${escapeHtml(iss.id)}">编辑处理</button>
                    <button type="button" class="btn btn-sm" data-nav="agent">问题知识库</button>
                  </div>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    `;
  } else {
    tabBodyHtml = runningSandboxes.length === 0 ? emptyState({
      iconName: 'compute',
      title: '当前无占卡受管沙箱（0）',
      description: '所有平台受管容器已释放，加速卡显存处于空闲可调度状态。',
      actionHtml: `<button type="button" class="btn" data-open-sandbox-form="new">手动拉起受管沙箱</button>`,
    }) : `
      <div class="table-scroll" data-scroll-key="dashboard-sandboxes">
        <table class="data-table">
          <thead>
            <tr>
              <th>沙箱名称 / 容器</th>
              <th>算力机器 / 卡槽</th>
              <th>内网回环端点</th>
              <th>状态</th>
              <th>TTL 自动回收时间</th>
              <th class="col-actions">操作</th>
            </tr>
          </thead>
          <tbody>
            ${runningSandboxes.map((s) => `
              <tr>
                <td>
                  <div class="fw-600">${escapeHtml(s.name)}</div>
                  <div class="cell-sub font-mono">${escapeHtml(s.container_name)}</div>
                </td>
                <td class="font-mono text-xs">${escapeHtml(s.machine_name || s.machine_id)} · GPU ${escapeHtml(s.gpu_indices)}</td>
                <td class="font-mono text-xs">${escapeHtml(s.endpoint_url || '—')}</td>
                <td>${statusTag(s.status === 'starting' ? '启动中' : '运行中', s.status === 'starting' ? 'navy' : 'success', true)}</td>
                <td class="font-mono text-xs text-muted">${fmtDate(s.expires_at)}</td>
                <td class="col-actions">
                  <div class="row-actions">
                    <button type="button" class="btn btn-sm" data-check-sandbox="${escapeHtml(s.id)}">健康探测</button>
                    <button type="button" class="btn btn-sm" data-open-sandbox-logs="${escapeHtml(s.id)}">日志</button>
                    <button type="button" class="btn btn-sm btn-danger-soft" data-confirm-stop-sandbox="${escapeHtml(s.id)}" data-target-name="${escapeHtml(s.container_name)}">停止释卡</button>
                  </div>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  return `
    <div class="page-body" style="padding-top:12px;">
      ${readinessBarHtml}

      <div class="card-l2">
        <div class="panel-layer1">
          <div class="underline-tabs" role="tablist">
            <button type="button" role="tab" aria-selected="${dashTab === 'campaigns'}" class="underline-tab ${dashTab === 'campaigns' ? 'active' : ''}" data-dash-tab="campaigns">
              进行中优化项目 <span class="tab-count font-mono">${activeCampaigns.length}</span>
            </button>
            <button type="button" role="tab" aria-selected="${dashTab === 'todos'}" class="underline-tab ${dashTab === 'todos' ? 'active' : ''}" data-dash-tab="todos">
              待验收与待修问题 <span class="tab-count font-mono">${todoTotal}</span>
            </button>
            <button type="button" role="tab" aria-selected="${dashTab === 'sandboxes'}" class="underline-tab ${dashTab === 'sandboxes' ? 'active' : ''}" data-dash-tab="sandboxes">
              占卡受管沙箱 <span class="tab-count font-mono">${runningSandboxes.length}</span>
            </button>
          </div>
          <div class="flex-row" style="gap:8px;">
            <button type="button" class="btn btn-sm" data-open-task-form="1">${icon('play', 13)} 新建执行任务</button>
            <button type="button" class="btn btn-sm btn-primary" data-open-campaign-form="new" data-campaign-trigger="initial_onboarding">${icon('plus', 13)} 新建优化项目</button>
          </div>
        </div>

        ${tabBodyHtml}
      </div>
    </div>
  `;
}
