// 工作台 — 模型推进总控台（Stage 0 折叠绿条 + 模型×硬件 5 步推进板 + 运行中沙箱与待办）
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

function computeModelJourney(weight, ctx) {
  const machines = ctx.data.machines || [];
  const tasks = ctx.data.tasks || [];
  const receipts = ctx.data.receipts || [];
  const sandboxes = ctx.data.sandboxes || [];
  const releases = ctx.data.releases || [];

  const machine = machines.find((m) => m.id === weight.machine_id);
  const wTasks = tasks.filter((t) => t.weight_id === weight.id);
  const runningTask = wTasks.find((t) => ['queued', 'running'].includes(t.status));
  const wNameLower = (weight.name || '').toLowerCase();
  const wReceipts = receipts.filter((r) => {
    const rm = (r.model || '').toLowerCase();
    return (rm && wNameLower && (rm.includes(wNameLower) || wNameLower.includes(rm)))
      || wTasks.some((t) => t.result_receipt_id === r.id);
  });
  const runningSbx = sandboxes.find((s) => s.status === 'running' && s.weight_id === weight.id);

  const preflightDone = Boolean(
    weight.metadata?.xengineCompatibility?.matchedOnTargetBackend
    || wTasks.some((t) => t.task_mode === 'deploy_preflight' && t.status === 'completed')
    || wReceipts.length > 0,
  );
  const needsDay0 = Boolean(weight.metadata?.xengineCompatibility?.needsDay0Runner && !preflightDone);
  const baselineReceipt = wReceipts.find((r) => r.isAgentBaseline || r.phaseTag === 'baseline');
  const pendingReviewReceipt = wReceipts.find((r) => !r.signoff || r.signoff.status === 'pending');
  const approvedReceipt = wReceipts.find((r) => r.signoff?.status === 'approved');
  const publishedRelease = releases.find(
    (rel) => rel.status === 'published' && wReceipts.some((r) => r.id === rel.receipt_id),
  );

  const steps = [
    { key: 'preflight', label: '① 预检', state: preflightDone ? 'done' : (needsDay0 ? 'warn' : 'todo') },
    { key: 'baseline', label: '② 立基线', state: baselineReceipt ? 'done' : (runningTask?.task_mode === 'baseline_capture' ? 'active' : 'todo') },
    { key: 'verify', label: '③ 回归验收', state: (approvedReceipt || pendingReviewReceipt) ? 'done' : (runningTask?.task_mode === 'candidate_verify' ? 'active' : 'todo') },
    { key: 'signoff', label: '④ 人工签核', state: approvedReceipt ? 'done' : (pendingReviewReceipt ? 'active' : 'todo') },
    { key: 'release', label: '⑤ 镜像交付', state: publishedRelease ? 'done' : (approvedReceipt ? 'active' : 'todo') },
  ];

  // Determine the single clearest next CTA for this model
  let nextAction = null;
  if (runningTask) {
    nextAction = { label: '查看实时进度', kind: 'open-task', target: runningTask.id, tone: 'primary' };
  } else if (pendingReviewReceipt) {
    nextAction = { label: '进入人工验收', kind: 'goto-review', target: pendingReviewReceipt.id, tone: 'primary' };
  } else if (needsDay0) {
    nextAction = { label: '执行部署预检', kind: 'quick-launch', mode: 'deploy_preflight', tone: 'default' };
  } else if (!baselineReceipt) {
    nextAction = { label: '一键建立基线', kind: 'quick-launch', mode: 'baseline_capture', tone: 'primary' };
  } else if (!approvedReceipt) {
    nextAction = { label: '发起优化后验收', kind: 'quick-launch', mode: 'candidate_verify', tone: 'primary' };
  } else if (!publishedRelease) {
    nextAction = { label: '去镜像交付', kind: 'nav', target: 'releases', tone: 'primary' };
  } else {
    nextAction = { label: '再跑新一轮验收', kind: 'quick-launch', mode: 'candidate_verify', tone: 'default' };
  }

  return {
    weight,
    machine,
    steps,
    runningTask,
    runningSbx,
    baselineReceipt,
    pendingReviewReceipt,
    approvedReceipt,
    publishedRelease,
    needsDay0,
    nextAction,
  };
}

export function renderDashboard(ctx) {
  const { machines, weights, receipts, issues, serverTimeUtc, assetReadiness } = ctx.data;
  const tasks = ctx.data.tasks || [];
  const sandboxes = ctx.data.sandboxes || [];
  const runningTasks = tasks.filter((t) => ['queued', 'running'].includes(t.status));
  const runningSandboxes = sandboxes.filter((s) => s.status === 'running' || s.status === 'starting');
  const pendingReviews = receipts.filter((r) => !r.signoff || r.signoff.status === 'pending');
  const openIssues = issues.filter((i) => i.status !== 'resolved');

  const journeys = weights.map((w) => computeModelJourney(w, ctx));

  const renderReadinessBar = () => {
    const ar = assetReadiness;
    if (!ar || !Array.isArray(ar.checks)) return '';
    if (ar.allRequiredReady) {
      return `
        <details class="card-l2-padded" style="padding:10px 14px;">
          <summary class="flex-between flex-wrap" style="cursor:pointer;list-style:none;gap:8px;">
            <div class="flex-row flex-wrap" style="gap:8px;">
              ${statusTag(`Stage 0 资产筹备已全部就绪 (${ar.readyRequired}/${ar.totalRequired})`, 'success')}
              <span class="text-xs text-muted">
                ${ar.checks.map((c) => `${c.title}：${c.summary}`).join(' · ')}
              </span>
            </div>
            <span class="text-xs text-subtle">展开明细 ▾</span>
          </summary>
          <div class="kv-grid cols-5" style="grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px;margin-top:12px;">
            ${ar.checks.map((ck) => `
              <button type="button" class="card-l3 flex-col" style="gap:4px;text-align:left;cursor:pointer;" data-nav="${escapeHtml(ck.route)}">
                <div class="flex-between" style="width:100%;">
                  <span class="text-xs fw-600">${escapeHtml(ck.title)}</span>
                  ${ck.status === 'ready' ? statusTag('就绪', 'success', false) : neutralTag(ck.status)}
                </div>
                <div class="font-mono text-xs">${escapeHtml(ck.summary)}</div>
              </button>
            `).join('')}
          </div>
        </details>
      `;
    }
    return `
      <div class="card-l2-padded flex-col" style="gap:10px;">
        <div class="flex-between flex-wrap" style="gap:8px;">
          <div class="flex-row flex-wrap" style="gap:8px;">
            ${statusTag(`Stage 0 资产筹备待完善 (${ar.readyRequired}/${ar.totalRequired})`, 'warning')}
            <span class="text-xs text-muted">点击下方卡片直达补齐前置资产（离线 & 在线双模）</span>
          </div>
          <button type="button" class="btn btn-sm" ${ctx.ui.busyKey === 'catalog:all' ? 'disabled' : ''} data-refresh-local-catalog="all">${icon('refresh', 13)} 重检本地代码</button>
        </div>
        <div class="kv-grid cols-5" style="grid-template-columns:repeat(auto-fit,minmax(195px,1fr));gap:10px;">
          ${ar.checks.map((ck) => {
            const badge = ck.status === 'ready'
              ? statusTag('就绪', 'success', false)
              : ck.status === 'warning'
                ? statusTag('待完善', 'warning', false)
                : ck.status === 'optional'
                  ? neutralTag('可选')
                  : statusTag('缺失', 'error', false);
            return `
              <button type="button" class="card-l3 flex-col" style="gap:4px;text-align:left;cursor:pointer;" data-nav="${escapeHtml(ck.route)}">
                <div class="flex-between" style="width:100%;">
                  <span class="text-xs fw-600">${escapeHtml(ck.title)}</span>
                  ${badge}
                </div>
                <div class="font-mono text-xs fw-500">${escapeHtml(ck.summary)}</div>
                <div class="text-xs text-muted">${escapeHtml(ck.detail)}</div>
              </button>
            `;
          }).join('')}
        </div>
      </div>
    `;
  };

  return `
    <div class="page-subnav">
      <div class="flex-row flex-wrap">
        <span class="text-sm fw-600">工作台 · 模型优化与验收推进总控</span>
        ${runningTasks.length ? statusTag(`执行中 ${runningTasks.length}`, 'navy') : ''}
        ${runningSandboxes.length ? statusTag(`占卡沙箱 ${runningSandboxes.length}`, 'info') : ''}
        ${pendingReviews.length ? statusTag(`待人工验收 ${pendingReviews.length}`, 'warning') : ''}
      </div>
      <div class="flex-row">
        <button type="button" class="btn" data-nav="tasks">${icon('pipelines', 14)} 任务流水线</button>
        <button type="button" class="btn btn-primary" data-open-task-form="1">${icon('play', 14)} 新建验证任务</button>
      </div>
    </div>

    <div class="page-body">
      ${renderReadinessBar()}

      <!-- 核心区：以「模型权重 × 算力机器」为主线的推进板 -->
      <div class="card-l2-padded flex-col" style="gap:14px;">
        <div class="flex-between flex-wrap" style="gap:8px;">
          <div>
            <h2 class="card-title">模型优化推进板（${journeys.length} 个已登记模型）</h2>
            <p class="card-subtitle">按每个「模型 × 算力机」自动汇总当前阶段，点击右侧推荐动作即可带齐默认参数直接推进下一步</p>
          </div>
          <button type="button" class="btn btn-sm" data-nav="weights">${icon('plus', 13)} 管理模型权重</button>
        </div>

        ${journeys.length === 0 ? emptyState({
          title: '尚未登记任何模型权重',
          description: '先在「模型权重」扫描并解析机器上的模型目录，工作台将自动为你生成推进卡片。',
          actionHtml: `<button type="button" class="btn btn-primary" data-nav="weights">前往「模型权重」</button>`,
        }) : `
          <div class="flex-col" style="gap:10px;">
            ${journeys.map((j) => {
              const na = j.nextAction;
              let ctaHtml = '';
              if (na.kind === 'quick-launch') {
                ctaHtml = `<button type="button" class="btn btn-sm ${na.tone === 'primary' ? 'btn-primary' : ''}" data-quick-launch-task="${escapeHtml(na.mode)}" data-weight-id="${escapeHtml(j.weight.id)}">${icon('play', 13)} ${escapeHtml(na.label)}</button>`;
              } else if (na.kind === 'goto-review') {
                ctaHtml = `<button type="button" class="btn btn-sm btn-primary" data-goto-review="${escapeHtml(na.target)}">${icon('review', 13)} ${escapeHtml(na.label)}</button>`;
              } else if (na.kind === 'open-task') {
                ctaHtml = `<button type="button" class="btn btn-sm btn-primary" data-open-task-detail="${escapeHtml(na.target)}">${icon('pipelines', 13)} ${escapeHtml(na.label)}</button>`;
              } else {
                ctaHtml = `<button type="button" class="btn btn-sm btn-primary" data-nav="${escapeHtml(na.target)}">${escapeHtml(na.label)}</button>`;
              }

              const mt = j.weight.metadata?.modelType || j.weight.metadata?.textModelType || '';
              const baseTps = j.baselineReceipt?.primaryMetrics?.outputTps;
              return `
                <div class="card-l3 flex-col" style="gap:10px;padding:12px 14px;">
                  <div class="flex-between flex-wrap" style="gap:8px;">
                    <div class="flex-row flex-wrap" style="gap:8px;min-width:0;">
                      <span class="fw-600 text-sm">${escapeHtml(j.weight.name)}</span>
                      ${neutralTag(j.machine ? `${j.machine.name} (${j.machine.backend})` : '未绑定机器')}
                      ${mt ? neutralTag(mt) : ''}
                      ${j.needsDay0 ? statusTag('Day-0 需适配', 'warning', false) : ''}
                      ${j.runningSbx ? statusTag(`沙箱在线 GPU ${j.runningSbx.gpu_indices}`, 'success', false) : ''}
                      ${baseTps != null ? statusTag(`基线 TPS ${fmtNum(baseTps, '', 1)}`, 'navy', false) : ''}
                    </div>
                    <div class="flex-row" style="gap:6px;">
                      ${!j.runningTask ? `<button type="button" class="btn btn-sm" data-quick-launch-task="deploy_preflight" data-weight-id="${escapeHtml(j.weight.id)}" title="快速运行一次离线部署预检">预检</button>` : ''}
                      ${ctaHtml}
                    </div>
                  </div>
                  <div style="display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:6px;">
                    ${j.steps.map((st) => {
                      const bg = st.state === 'done'
                        ? 'var(--c-success-soft, rgba(16,185,129,0.12))'
                        : st.state === 'active'
                          ? 'var(--c-navy-soft, rgba(30,41,59,0.10))'
                          : st.state === 'warn'
                            ? 'var(--c-warning-soft, rgba(245,158,11,0.12))'
                            : 'var(--bg-subtle, rgba(148,163,184,0.08))';
                      const color = st.state === 'done'
                        ? 'var(--c-success)'
                        : st.state === 'active'
                          ? 'var(--text-primary)'
                          : st.state === 'warn'
                            ? 'var(--c-warning)'
                            : 'var(--text-subtle)';
                      const mark = st.state === 'done' ? '✓ ' : st.state === 'active' ? '● ' : st.state === 'warn' ? '! ' : '';
                      return `<div class="text-xs font-mono" style="padding:5px 8px;border-radius:6px;background:${bg};color:${color};font-weight:${st.state === 'done' || st.state === 'active' ? 600 : 400};">${mark}${escapeHtml(st.label)}</div>`;
                    }).join('')}
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        `}
      </div>

      <!-- 底部双栏：左=活跃任务与占卡沙箱 / 右=待办队列 -->
      <div class="grid-bento-12">
        <div class="span-6 card-l2-padded flex-col" style="gap:12px;">
          <div class="flex-between">
            <h2 class="card-title">正在运行与占卡沙箱</h2>
            <button type="button" class="btn btn-sm" data-nav="tasks">全部流水线 →</button>
          </div>
          ${runningTasks.length === 0 && runningSandboxes.length === 0 ? `
            <div class="card-l3 text-xs text-muted">当前无正在运行的任务或占卡沙箱，所有 GPU 处于空闲状态。</div>
          ` : `
            ${runningTasks.map((t) => `
              <div class="card-l3 flex-between flex-wrap" style="gap:8px;">
                <div style="min-width:0;">
                  <div class="flex-row" style="gap:6px;">
                    ${statusTag('任务执行中', 'navy', true)}
                    <span class="text-sm fw-500 truncate">${escapeHtml(t.name)}</span>
                  </div>
                  <div class="text-xs text-muted truncate" style="margin-top:4px;">${escapeHtml(t.current_step || '执行中…')}</div>
                </div>
                <button type="button" class="btn btn-sm" data-open-task-detail="${escapeHtml(t.id)}">查看进度</button>
              </div>
            `).join('')}
            ${runningSandboxes.map((s) => `
              <div class="card-l3 flex-between flex-wrap" style="gap:8px;">
                <div style="min-width:0;">
                  <div class="flex-row" style="gap:6px;">
                    ${statusTag('沙箱占卡', 'success', true)}
                    <span class="font-mono text-xs fw-500">${escapeHtml(s.machine_name || s.machine_id)} · GPU ${escapeHtml(s.gpu_indices)}</span>
                  </div>
                  <div class="text-xs text-subtle font-mono truncate" style="margin-top:4px;">${escapeHtml(s.name)} · ${s.expires_at ? `自动回收 ${fmtDate(s.expires_at)}` : ''}</div>
                </div>
                <div class="flex-row" style="gap:6px;">
                  <button type="button" class="btn btn-sm" data-open-sandbox-logs="${escapeHtml(s.id)}">日志</button>
                  <button type="button" class="btn btn-sm btn-danger-soft" data-confirm-stop-sandbox="${escapeHtml(s.id)}" data-target-name="${escapeHtml(s.container_name)}">停止释卡</button>
                </div>
              </div>
            `).join('')}
          `}
        </div>

        <div class="span-6 card-l2-padded flex-col" style="gap:12px;">
          <div class="flex-between">
            <h2 class="card-title">待我处理的验收与问题</h2>
            <span class="text-xs text-subtle">待签核 ${pendingReviews.length} · 待修复 ${openIssues.length}</span>
          </div>
          ${pendingReviews.length === 0 && openIssues.length === 0 ? `
            <div class="card-l3 text-xs text-muted">暂无待签核报告或未关闭问题单。可在上方推进板发起新一轮基线或验收任务。</div>
          ` : `
            ${pendingReviews.slice(0, 4).map((r) => `
              <div class="card-l3 flex-between flex-wrap" style="gap:8px;">
                <div style="min-width:0;">
                  <div class="flex-row" style="gap:6px;">
                    ${humanSignoffTag(r.signoff)}
                    ${gateVerdictTag(r.gatesPassed, r.receiptKind)}
                    <span class="font-mono text-xs fw-500 truncate">${escapeHtml(r.model)}</span>
                  </div>
                  <div class="text-xs text-subtle font-mono" style="margin-top:4px;">${escapeHtml(r.id)} · ${fmtDate(r.createdAt)}</div>
                </div>
                <button type="button" class="btn btn-sm btn-primary" data-goto-review="${escapeHtml(r.id)}">去试测签核</button>
              </div>
            `).join('')}
            ${openIssues.slice(0, 3).map((iss) => `
              <div class="card-l3 flex-between flex-wrap" style="gap:8px;">
                <div style="min-width:0;">
                  <div class="flex-row" style="gap:6px;">
                    ${statusTag('待修复问题', 'error', false)}
                    <span class="text-sm fw-500 truncate">${escapeHtml(iss.title)}</span>
                  </div>
                  <div class="text-xs text-subtle font-mono" style="margin-top:4px;">${escapeHtml(iss.id)} · ${escapeHtml(iss.server || '未指定机器')}</div>
                </div>
                <button type="button" class="btn btn-sm" data-nav="agent">去问题库</button>
              </div>
            `).join('')}
          `}
        </div>
      </div>
    </div>
  `;
}
