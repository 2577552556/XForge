// Full-Width Dual-Pane Task & Tool-Use Agent Live Workspace (#tasks/workspace)
// Supports diagnostic .diff download, 200 DOM node cap + load earlier 100 button, smart auto-scroll pill (+N),
// 100% controlled inputs, single .btn-primary per viewport, zero hardcoded colors
import { icon } from '../components/icons.js';
import { renderAgentEventItem, renderAgentGateBar } from '../components/overlays.js';
import {
  describeXengineVersion,
  renderBaselineComparisonPanel,
  renderXengineVersionBadge,
} from '../components/perfCompare.js';
import {
  alertBanner,
  codeBlock,
  escapeHtml,
  neutralTag,
  renderChoicePills,
  renderSubpageHeader,
  statusTag,
} from '../components/primitives.js';

function parseTaskBlockInfo(t) {
  const err = t.error_message || '';
  const log = t.log_text || '';
  const combined = `${err}\n${log}`;
  const isDay0 = /Day-0|capabilities ERROR|does not support model_type|runner=NONE/i.test(combined);
  const mType = (log.match(/model_type=([a-zA-Z0-9_.-]+)/) || log.match(/model_type='([^']+)'/) || [])[1] || '';
  const backend = (log.match(/backend=([a-zA-Z0-9_.-]+)/) || log.match(/backend='([^']+)'/) || [])[1] || '';
  return { isDay0, mType, backend };
}

function day0StatusTag(run) {
  if (!run) return statusTag('未触发 Agent', 'neutral', false);
  if (run.status === 'running' || run.status === 'queued') return statusTag(`Agent 运行中 · 第 ${run.current_step || 0} 步`, 'navy', true);
  if (run.status === 'paused') return statusTag(`已暂停 · 第 ${run.current_step || 0} 步（可续跑）`, 'warning', false);
  if (run.status === 'completed' && run.validation_ok === true) return statusTag(`已通过验证 #${run.attempt_no}`, 'success', false);
  if (run.status === 'completed') return statusTag(`已完成 #${run.attempt_no}`, 'info', false);
  if (run.status === 'cancelled') return statusTag(`已中止 #${run.attempt_no}`, 'neutral', false);
  if (run.status === 'needs_retry') return statusTag(`未达标 · 可重试 #${run.attempt_no}`, 'warning', false);
  if (run.status === 'needs_model') return statusTag('待配置 AI 模型', 'warning', false);
  return statusTag(`失败 #${run.attempt_no}`, 'error', false);
}

function fmtTokens(n) {
  const v = Number(n || 0);
  if (v >= 1000000) return `${(v / 1000000).toFixed(2)}M`;
  if (v >= 1000) return `${(v / 1000).toFixed(1)}K`;
  return String(v);
}

export function renderTaskWorkspace(ctx) {
  const tid = ctx.ui.activeTaskId;
  const t = (ctx.data.tasks || []).find((x) => x.id === tid);
  if (!t) {
    return `
      <div class="eng-section">
        <div class="eng-section-body flex-col" style="gap:12px;">
          <div class="text-sm fw-600">未找到该任务（${escapeHtml(tid || '未知')}）</div>
          <div><button type="button" class="btn btn-sm" data-close-task-workspace="1">← 返回任务列表</button></div>
        </div>
      </div>
    `;
  }

  const lv = t.locked_versions || {};
  const boundXeVer = (ctx.data.componentVersions || []).find((v) => v.id === t.xengine_version_id);
  const xeVerInfo = describeXengineVersion(boundXeVer, ctx);
  const xeDisplayName = boundXeVer?.name || lv.xengine?.name || '默认';
  const xeDisplayWithBadge = boundXeVer ? `${xeVerInfo.badge} · ${xeDisplayName}` : xeDisplayName;
  const followTimeline = ctx.ui.wsFollowTimeline !== false;
  const followTaskLogs = ctx.ui.wsFollowTaskLogs !== false;
  const isActive = ['queued', 'running'].includes(t.status);
  const sbx = t.sandbox_id ? (ctx.data.sandboxes || []).find((s) => s.id === t.sandbox_id) : null;
  const camp = t.campaign_id ? (ctx.data.campaigns || []).find((c) => c.id === t.campaign_id) : null;
  const blk = parseTaskBlockInfo(t);

  const day0Runs = (ctx.data.day0Runs || [])
    .filter((r) => r.task_id === t.id)
    .sort((a, b) => (b.attempt_no || 0) - (a.attempt_no || 0));
  const activeRunId = ctx.ui.activeDay0RunId && day0Runs.some((r) => r.id === ctx.ui.activeDay0RunId)
    ? ctx.ui.activeDay0RunId
    : day0Runs[0]?.id;
  const activeRun = day0Runs.find((r) => r.id === activeRunId) || null;
  const anyDay0Running = day0Runs.some((r) => ['queued', 'running'].includes(r.status));
  const activeRunIsRunning = Boolean(activeRun && ['queued', 'running'].includes(activeRun.status));
  const activeRunEvents = activeRun ? ((ctx.ui.agentEventsByRun || {})[activeRun.id] || []) : [];

  const wsTab = ctx.ui.taskWsTab || ((blk.isDay0 || day0Runs.length > 0) ? 'timeline' : 'logs');
  const evFilter = ctx.ui.taskWsEvFilter || 'all';
  const filteredEvents = activeRunEvents.filter((ev) => {
    if (evFilter === 'all') return true;
    if (evFilter === 'diff') return ev.event_type === 'file_diff';
    if (evFilter === 'tool') return ev.event_type === 'tool_call' || ev.event_type === 'tool_result';
    if (evFilter === 'gate') return ev.event_type === 'gate_check';
    if (evFilter === 'think') return ev.event_type === 'thinking' || ev.event_type === 'assistant_text';
    return true;
  });

  // Enforce active DOM node mount cap (default 200; expandable in 100-item chunks on demand)
  const visibleLimit = activeRun
    ? Number((ctx.ui.agentVisibleLimitByRun || {})[activeRun.id] || 200)
    : 200;
  const hiddenEarlierCount = Math.max(0, filteredEvents.length - visibleLimit);
  const visibleEvents = hiddenEarlierCount > 0
    ? filteredEvents.slice(filteredEvents.length - visibleLimit)
    : filteredEvents;
  const unreadCount = activeRun ? Number((ctx.ui.agentUnreadByRun || {})[activeRun.id] || 0) : 0;
  const steerDraft = activeRun ? String((ctx.ui.steerDrafts || {})[activeRun.id] || '') : '';
  const sseRetryCount = Number(ctx.ui.sseRetryCount || 0);

  const cfg = activeRun?.runtime_config || {
    max_steps: 0,
    reasoning_effort: 'medium',
    max_context_tokens: 200000,
    max_output_tokens: 16384,
  };
  const resumeDraft = ctx.ui.resumeDraft || {
    reasoning_effort: cfg.reasoning_effort || 'medium',
    max_context_tokens: Number(cfg.max_context_tokens || 200000),
    max_steps: Number(cfg.max_steps || 0),
    instruction: '',
  };
  ctx.ui.resumeDraft = resumeDraft;

  const tokEst = Number(activeRun?.total_tokens_est || 0);
  const maxCtx = Number(cfg.max_context_tokens || 200000);
  const ctxPct = Math.min(100, Math.round((tokEst / Math.max(1, maxCtx)) * 100));
  const rawGenFiles = activeRun?.generated_files || [];
  const seenFileMap = new Map();
  rawGenFiles.forEach((gf) => {
    const cleanPath = String(gf.path || '').replace(/\/\.\//g, '/').replace(/^\.\//, '');
    if (cleanPath) seenFileMap.set(cleanPath, { ...gf, path: cleanPath });
  });
  const genFiles = Array.from(seenFileMap.values());
  const selectedFilePath = ctx.ui.taskWsFile && genFiles.some((f) => f.path === ctx.ui.taskWsFile)
    ? ctx.ui.taskWsFile
    : (genFiles[0]?.path || '');
  const selectedFile = genFiles.find((f) => f.path === selectedFilePath) || null;

  const taskFinished = t.status === 'completed' || Boolean(t.result_receipt_id);
  const linkedReceipt = t.result_receipt_id
    ? (ctx.data.receipts || []).find((r) => r.id === t.result_receipt_id)
    : null;
  const hasNewerValidatedRun = Boolean(
    t.result_receipt_id
    && activeRun?.validation_ok === true
    && activeRun?.finished_at
    && linkedReceipt?.createdAt
    && (
      (Date.parse(activeRun.finished_at) && Date.parse(linkedReceipt.createdAt))
        ? Date.parse(activeRun.finished_at) > Date.parse(linkedReceipt.createdAt)
        : String(activeRun.finished_at) > String(linkedReceipt.createdAt)
    ),
  );
  const hasCurrentReceipt = Boolean(t.result_receipt_id && !hasNewerValidatedRun);
  const isOptRoundTask = t.task_mode === 'iteration_smoke' || t.task_mode === 'candidate_verify' || activeRun?.trigger_source === 'auto_opt_round';
  const plannedNextRound = camp ? (camp.rounds || []).find((r) => r.decision === 'planned') : null;
  const nextRoundNo = camp ? (camp.rounds || []).length + 1 : 2;

  const canAiRepair = !taskFinished && (
    blk.isDay0
    || day0Runs.length > 0
    || /GATE_FAILED|门控未通过|沙箱启动失败|worker initialization failed|Traceback|ImportError|AttributeError|RuntimeError/i.test(`${t.verdict_status || ''}\n${t.error_message || ''}\n${t.log_text || ''}`)
  );

  const activeRunPassed = Boolean(activeRun?.status === 'completed' && activeRun?.validation_ok === true);
  const alreadyPromotedVer = Boolean(
    activeRun?.id
    && t.xengine_version_id
    && (t.xengine_version_id === `ver-opt-${activeRun.id.slice(-6)}` || t.xengine_version_id === `ver-day0-${activeRun.id.slice(-6)}`),
  );
  const evalFailedAfterPromote = Boolean(activeRunPassed && alreadyPromotedVer && t.status === 'failed' && !hasCurrentReceipt);
  const canPromoteContinue = Boolean(activeRunPassed && activeRun?.apply_dir && !isActive && !hasCurrentReceipt && !alreadyPromotedVer);
  const isDay0Adapting = anyDay0Running && (blk.isDay0 || day0Runs.length > 0);
  const isDay0Passed = !isActive && t.status === 'failed' && (blk.isDay0 || day0Runs.length > 0) && day0Runs.some((r) => r.validation_ok === true);
  const isDay0Paused = !isActive && t.status === 'failed' && (blk.isDay0 || day0Runs.length > 0) && day0Runs.some((r) => r.status === 'paused');
  const taskTone = t.status === 'completed' || (isDay0Passed && !evalFailedAfterPromote)
    ? 'success'
    : (isDay0Adapting || isActive)
      ? 'navy'
      : (t.status === 'awaiting_review' || isDay0Paused)
        ? 'warning'
        : t.status === 'failed'
          ? 'error'
          : 'navy';
  const taskLbl = isDay0Adapting
    ? (isOptRoundTask ? 'AI 编码调优中' : 'Day-0 AI 适配中')
    : (isActive && activeRunPassed)
      ? (isOptRoundTask ? 'AI 调优通过 · 回归评测中' : 'Day-0 已通过 · 部署立基线中')
      : evalFailedAfterPromote
        ? '代码已过门控 · 评测失败'
        : isDay0Passed
          ? (isOptRoundTask ? 'AI 调优通过 · 待评测' : 'Day-0 适配通过 · 待立基线')
          : isDay0Paused
            ? '检查点挂起 · 待续跑'
            : t.status === 'running'
              ? '执行中'
              : t.status === 'queued'
                ? '排队中'
                : t.status === 'awaiting_review'
                  ? '待验收'
                  : t.status === 'completed'
                    ? '已完成'
                    : t.status === 'failed'
                      ? '失败'
                      : t.status;

  const displayStep = (!isActive && isDay0Passed && /预检阻断/.test(t.current_step || ''))
    ? 'Day-0 适配已通过（待拉起沙箱立基线）'
    : (t.current_step || '—');

  // Compute single primary CTA slot across the entire workspace viewport (U4.2: <= 1 .btn-primary)
  const primarySlot = (wsTab === 'timeline' && activeRunIsRunning)
    ? 'steer'
    : (wsTab === 'timeline' && activeRun?.can_resume && !activeRunPassed)
      ? 'resume'
      : evalFailedAfterPromote
        ? 'reeval'
        : canPromoteContinue
          ? 'promote'
          : (hasNewerValidatedRun && !isActive)
            ? 're_eval'
            : hasCurrentReceipt
              ? 'review'
              : (!isActive && canAiRepair && !anyDay0Running && !activeRunPassed)
                ? 'launch_ai'
                : '';

  let leftBodyHtml = '';
  if (wsTab === 'timeline') {
    leftBodyHtml = `
      ${!activeRun ? `
        <div class="eng-section-body flex-col" style="gap:12px;">
          <div class="text-sm text-muted">
            当前任务尚未启动 Tool-Use Agent。点击下方按钮即可启动具备真实工作区文件探查、增量 Patch 编辑、容器命令执行与 L0–L4 阶梯验证闭环的 Agent 工程师。
          </div>
          <div class="flex-row flex-wrap" style="gap:8px;">
            <button type="button" class="btn ${primarySlot === 'launch_ai' ? 'btn-primary' : ''}" data-open-day0-retry="${escapeHtml(t.id)}">${icon('sparkles', 14)} 启动 Tool-Use Agent 编写 / 修复</button>
            <button type="button" class="btn" data-open-day0-prompt="1">编辑提示词模板</button>
          </div>
        </div>
      ` : `
        <div class="eng-section-body flex-col" style="gap:10px;">
          ${sseRetryCount > 3 ? alertBanner({
            tone: 'warning',
            title: `SSE 实时流断连重连中（第 ${sseRetryCount} 次指数退避）`,
            fact: '网络波动或后端流暂时中断，系统正按 1s→30s 退避自动恢复连接，已缓存事件不会丢失。',
          }) : ''}

          <div class="flex-between flex-wrap" style="gap:8px;">
            <div class="choice-pills choice-pills-sm" style="gap:5px;">
              ${day0Runs.map((r) => `
                <button type="button" class="choice-pill font-mono ${r.id === activeRun.id ? 'is-selected' : ''}" data-select-ws-day0="${escapeHtml(r.id)}">
                  #${r.attempt_no} ${r.trigger_source === 'auto_preflight' ? '自动' : '手动'} · ${r.status === 'paused' ? '已暂停' : r.validation_ok ? '通过' : r.status}
                </button>
              `).join('')}
            </div>
            <div class="flex-row flex-wrap" style="gap:8px;align-items:center;">
              ${renderChoicePills({
                size: 'sm',
                value: evFilter,
                actionAttr: 'ws-ev-filter',
                options: [
                  { value: 'all', label: '全部', count: activeRunEvents.length },
                  { value: 'diff', label: '代码 Diff' },
                  { value: 'tool', label: '工具调用' },
                  { value: 'gate', label: '真机门控' },
                  { value: 'think', label: '思考推理' },
                ],
              })}
              <button type="button" class="ws-follow-btn ${followTimeline ? 'is-on' : 'is-paused'}" data-toggle-ws-follow="timeline" data-follow-run-id="${escapeHtml(activeRun.id)}" aria-pressed="${followTimeline}" title="${followTimeline ? '已开启自动跟随最新日志，点击暂停跟随' : '已暂停自动跟随，点击开启并滚至最新'}">
                <span class="ws-follow-dot" aria-hidden="true"></span>
                <span data-ws-follow-label="timeline">${followTimeline ? '跟随最新：开' : (unreadCount > 0 ? `跟随最新：关 (+${unreadCount})` : '跟随最新：关')}</span>
              </button>
            </div>
          </div>

          <div style="position:relative;">
            <div class="agent-timeline eng-ws-timeline" style="min-height:360px;" data-scroll-key="ws-timeline:${escapeHtml(activeRun.id)}" data-agent-timeline="${escapeHtml(activeRun.id)}">
              ${hiddenEarlierCount > 0 ? `
                <button type="button" class="agent-load-earlier-btn" data-agent-load-earlier="${escapeHtml(activeRun.id)}">
                  ↑ 加载更早 100 条事件（已折叠 ${hiddenEarlierCount} 条）
                </button>
              ` : ''}
              ${visibleEvents.length
                ? visibleEvents.map((ev, idx) => renderAgentEventItem(ev, { autoOpen: idx >= visibleEvents.length - 2 })).join('')
                : `<div class="text-xs text-muted" style="padding:14px;">${activeRunIsRunning ? '正在建立 SSE 实时事件流，等待 Agent 输出首个事件…' : '当前过滤条件下暂无事件。'}</div>`}
            </div>
            <button type="button" class="agent-scroll-bottom-pill" style="${unreadCount > 0 ? '' : 'display:none;'}" data-agent-scroll-bottom="${escapeHtml(activeRun.id)}">
              ↓ 回到最新事件 (+${unreadCount})
            </button>
          </div>

          ${activeRunIsRunning ? `
            <div class="agent-steer-bar">
              <input type="text" class="input-field" style="flex:1;height:36px;font-size:13px;" value="${escapeHtml(steerDraft)}" data-focus-key="ws:steer:${escapeHtml(activeRun.id)}" data-day0-steer-input="${escapeHtml(activeRun.id)}" placeholder="运行中实时插话纠偏（下一轮立即生效），或点击「暂停」保存检查点后下达新指令…" />
              <button type="button" class="btn btn-sm ${primarySlot === 'steer' ? 'btn-primary' : ''}" data-send-day0-steer="${escapeHtml(activeRun.id)}">发送实时指令</button>
              <button type="button" class="btn btn-sm" data-pause-day0-run="${escapeHtml(activeRun.id)}">${icon('pause', 13)} 暂停保存检查点</button>
              <button type="button" class="btn btn-sm btn-danger-soft" data-cancel-day0-run="${escapeHtml(activeRun.id)}">中止</button>
            </div>
          ` : activeRunPassed ? `
            <div class="eng-soft-block flex-between flex-wrap" style="gap:10px;padding:10px 14px;border:1px solid ${isActive ? 'var(--c-primary-20)' : evalFailedAfterPromote ? 'var(--c-error-border)' : hasNewerValidatedRun ? 'var(--c-warning-border)' : 'var(--c-success-border)'};background:${isActive ? 'var(--c-primary-light)' : evalFailedAfterPromote ? 'var(--c-error-bg)' : hasNewerValidatedRun ? 'var(--c-warning-bg)' : 'var(--c-success-bg)'};">
              <div class="flex-col" style="gap:3px;min-width:0;">
                <strong class="text-xs" style="color:var(--c-ink);">
                  ${isActive
                    ? `✓ ${isOptRoundTask ? 'AI 性能优化补丁' : 'Day-0 新架构适配'}已通过门控并升级至「${escapeHtml(xeDisplayWithBadge)}」，正在自动接续执行沙箱部署与真机评测…`
                    : evalFailedAfterPromote
                      ? `⚠ 代码已通过 L0–L2 门控并固化为「${escapeHtml(xeDisplayWithBadge)}」，但 Evalith 评测失败（${escapeHtml(t.error_message || t.current_step || '执行失败')}）`
                      : hasCurrentReceipt
                        ? `✓ ${isOptRoundTask ? 'AI 性能优化' : 'Day-0 适配'}与真机评测已全链路完成（${escapeHtml(xeDisplayWithBadge)}）`
                        : hasNewerValidatedRun
                          ? '新代码已通过门控并固化，请发起评测生成新收据'
                          : `✓ ${isOptRoundTask ? '优化后源码' : 'Day-0 StepRunner'} 已通过 L0–L2 真机门控，可立即升级 XEngine 版本并拉起沙箱完成验证`}
                </strong>
                <span class="text-xs text-muted">
                  ${isActive
                    ? `当前流水线步骤：${escapeHtml(displayStep)}（点击右侧可切换查看沙箱启动与 Evalith 实时执行日志）`
                    : evalFailedAfterPromote
                      ? '无需重跑 AI 编码，点击右侧「重新评测当前代码」即可改选匹配套件或参数重新生成验证报告。'
                      : hasCurrentReceipt
                        ? `已产出实测验证报告 ${escapeHtml(t.result_receipt_id)}，项目指标与组件版本已同步更新；也可随时「更新评测」换套件重测。`
                        : hasNewerValidatedRun
                          ? `关联收据 ${escapeHtml(t.result_receipt_id)} 产出于本次新代码固化之前，请发起新一轮真机评测以生成最新验证报告。`
                          : '系统将自动固化当前工作区为独立 XEngine 组件版本、更新项目绑定，并在目标 GPU 上继续执行沙箱部署与 Evalith 实测。'}
                </span>
              </div>
              <div class="flex-row flex-wrap" style="gap:6px;">
                ${isActive
                  ? `<button type="button" class="btn btn-sm btn-primary" data-ws-tab="logs">查看沙箱与评测日志 →</button>`
                  : evalFailedAfterPromote
                    ? `<button type="button" class="btn btn-sm" data-reeval-task="${escapeHtml(t.id)}">${icon('play', 13)} 重新评测当前代码</button>`
                    : hasNewerValidatedRun
                      ? (!canPromoteContinue
                        ? `<button type="button" class="btn btn-sm ${primarySlot === 're_eval' ? 'btn-primary' : ''}" data-reeval-task="${escapeHtml(t.id)}">${icon('play', 13)} 发起评测生成新收据</button>`
                        : '')
                      : hasCurrentReceipt
                        ? `<button type="button" class="btn btn-sm" data-open-receipt="${escapeHtml(t.result_receipt_id)}">查看验证报告</button><button type="button" class="btn btn-sm" data-reeval-task="${escapeHtml(t.id)}">${icon('refresh', 13)} 更新评测</button>`
                        : ''}
                <button type="button" class="btn btn-sm" data-download-day0-diff="${escapeHtml(activeRun.id)}">${icon('download', 13)} 诊断 .diff</button>
                ${!isActive ? (
                  camp
                    ? (plannedNextRound
                      ? `<button type="button" class="btn btn-sm" data-launch-campaign-task="${escapeHtml(camp.id)}" data-launch-round="${escapeHtml(plannedNextRound.id)}" data-launch-mode="iteration_smoke">${icon('play', 13)} 发起第 ${plannedNextRound.round_no} 轮执行</button>`
                      : `<button type="button" class="btn btn-sm" data-open-round-form="${escapeHtml(camp.id)}">${icon('plus', 13)} 开启第 ${nextRoundNo} 轮优化</button>`)
                    : `<button type="button" class="btn btn-sm" data-open-task-form="1">${icon('plus', 13)} 新建调优验证任务</button>`
                ) : ''}
              </div>
            </div>
            ${hasCurrentReceipt && linkedReceipt ? renderBaselineComparisonPanel(linkedReceipt, ctx, { compact: true }) : ''}
          ` : activeRun.can_resume ? `
            <div class="eng-soft-block flex-col" style="gap:10px;padding:12px 14px;border:1px solid var(--c-primary-20);">
              <div class="flex-between flex-wrap" style="gap:8px;">
                <strong class="text-xs" style="color:var(--c-ink);">${icon('play', 13)} 从检查点原地续跑（保留 ${activeRun.messages_count || 0} 条消息上下文，自第 ${activeRun.current_step || 0} 步接续）</strong>
                <span class="text-xs text-subtle">支持热调整思考强度、上下文预算与步数阈值</span>
              </div>
              <textarea class="textarea-field" rows="2" style="width:100%;font-size:13px;padding:8px 10px;" data-focus-key="ws:resume:${escapeHtml(activeRun.id)}" data-resume-instruction="${escapeHtml(activeRun.id)}" placeholder="追加下一步指令或纠偏要求（留空则按原计划继续执行）…">${escapeHtml(resumeDraft.instruction || '')}</textarea>
              <div class="flex-between flex-wrap" style="gap:10px;">
                <div class="flex-row flex-wrap" style="gap:10px;align-items:center;">
                  <div class="flex-row" style="gap:4px;align-items:center;">
                    <span class="text-xs text-muted">思考强度：</span>
                    ${renderChoicePills({
                      size: 'sm',
                      value: resumeDraft.reasoning_effort,
                      actionAttr: 'resume-cfg-effort',
                      options: [['auto', '自动'], ['low', '低'], ['medium', '中'], ['high', '高'], ['max', '最高']].map(([v, l]) => ({ value: v, label: l })),
                    })}
                  </div>
                  <div class="flex-row" style="gap:4px;align-items:center;">
                    <span class="text-xs text-muted">上下文：</span>
                    ${renderChoicePills({
                      size: 'sm',
                      value: String(resumeDraft.max_context_tokens),
                      actionAttr: 'resume-cfg-ctx',
                      options: [[128000, '128K'], [200000, '200K'], [256000, '256K'], [1000000, '1M']].map(([v, l]) => ({ value: String(v), label: l })),
                    })}
                  </div>
                  <div class="flex-row" style="gap:4px;align-items:center;">
                    <span class="text-xs text-muted">步数阈值：</span>
                    ${renderChoicePills({
                      size: 'sm',
                      value: String(resumeDraft.max_steps),
                      actionAttr: 'resume-cfg-steps',
                      options: [[0, '无限制'], [15, '15步'], [30, '30步'], [60, '60步']].map(([v, l]) => ({ value: String(v), label: l })),
                    })}
                  </div>
                </div>
                <div class="flex-row" style="gap:6px;">
                  <button type="button" class="btn btn-sm" data-open-day0-retry="${escapeHtml(t.id)}">重新配置并重试 (#${(activeRun.attempt_no || 1) + 1})</button>
                  <button type="button" class="btn btn-sm ${primarySlot === 'resume' ? 'btn-primary' : ''}" data-resume-day0-run="${escapeHtml(activeRun.id)}">${icon('play', 13)} 从中断处继续执行</button>
                </div>
              </div>
            </div>
          ` : `
            <div class="flex-between flex-wrap" style="gap:8px;padding:8px 10px;border-radius:var(--r-md);background:var(--c-surface-tray);">
              <span class="text-xs text-muted">${taskFinished ? '该次历史执行记录已归档，可下载诊断补丁查看改动差异。' : '本次 Agent 执行未通过门控，可下载诊断补丁排障或补充反馈后重试。'}</span>
              <div class="flex-row" style="gap:6px;">
                <button type="button" class="btn btn-sm" data-download-day0-diff="${escapeHtml(activeRun.id)}">${icon('download', 13)} 下载诊断 .diff</button>
                ${!taskFinished ? `<button type="button" class="btn btn-sm" data-open-day0-retry="${escapeHtml(t.id)}">${icon('sparkles', 13)} 重新配置并重试 (#${(day0Runs[0]?.attempt_no || 1) + 1})</button>` : ''}
              </div>
            </div>
          `}
        </div>
      `}
    `;
  } else if (wsTab === 'code') {
    leftBodyHtml = `
      <div class="eng-section-body flex-col" style="gap:10px;">
        <div class="flex-between flex-wrap" style="gap:8px;">
          ${genFiles.length ? `
            <div class="choice-pills choice-pills-sm" style="gap:6px;">
              ${genFiles.map((gf) => `
                <button type="button" class="choice-pill font-mono ${gf.path === selectedFilePath ? 'is-selected' : ''}" data-ws-pick-file="${escapeHtml(gf.path)}">${escapeHtml(gf.path)}</button>
              `).join('')}
            </div>
          ` : `<span class="text-xs text-muted">暂无 Agent 生成或修改的源码文件。</span>`}
          ${activeRun ? `<button type="button" class="btn btn-sm" data-download-day0-diff="${escapeHtml(activeRun.id)}">${icon('download', 13)} 下载诊断 .diff</button>` : ''}
        </div>
        ${selectedFile ? codeBlock({
          title: `${selectedFile.path}${activeRun?.apply_dir ? ` · ${activeRun.apply_dir}` : ''}`,
          lang: 'python',
          content: selectedFile.content_omitted && !selectedFile.content ? '# 正在按需加载完整源码…' : (selectedFile.content || ''),
        }) : ''}
      </div>
    `;
  } else if (wsTab === 'report') {
    leftBodyHtml = `
      <div class="eng-section-body flex-col" style="gap:12px;">
        ${linkedReceipt ? renderBaselineComparisonPanel(linkedReceipt, ctx, { compact: false }) : ''}
        ${t.markdown_report
          ? codeBlock({ title: 'Evalith 对比报告 (report.md)', lang: 'markdown', content: t.markdown_report })
          : (!linkedReceipt ? `<div class="text-xs text-muted">该任务尚未生成 Evalith 对比报告。</div>` : '')}
      </div>
    `;
  } else {
    leftBodyHtml = `
      <div class="eng-section-body flex-col" style="gap:10px;">
        ${hasCurrentReceipt && linkedReceipt ? renderBaselineComparisonPanel(linkedReceipt, ctx, { compact: true }) : ''}
        <div class="eng-ws-log-box">
          <div class="eng-ws-log-head">
            <span class="font-mono">任务真实执行日志（${isActive ? '自动增量刷新中' : '已结束'}）<span class="text-subtle"> · log</span></span>
            <div class="flex-row" style="gap:6px;align-items:center;">
              <button type="button" class="ws-follow-btn ${followTaskLogs ? 'is-on' : 'is-paused'}" data-toggle-ws-follow="logs" aria-pressed="${followTaskLogs}" title="${followTaskLogs ? '已开启自动跟随最新日志，点击暂停跟随' : '已暂停自动跟随，点击开启并滚至底部'}">
                <span class="ws-follow-dot" aria-hidden="true"></span>
                <span data-ws-follow-label="logs">${followTaskLogs ? '跟随最新：开' : '跟随最新：关'}</span>
              </button>
              <button type="button" class="btn btn-sm" data-copy="__pre__">${icon('copy', 13)} 复制</button>
            </div>
          </div>
          <pre class="eng-ws-log-scroll" data-live-slot="ws-task-logs-pre" data-task-log-scroll="1" data-scroll-key="ws-task-log:${escapeHtml(t.id)}">${escapeHtml(t.log_text || '等待日志输出…')}</pre>
        </div>
        ${activeRun?.validation_log ? codeBlock({ title: 'L0–L2 真机校验日志', lang: 'log', content: activeRun.validation_log }) : ''}
      </div>
    `;
  }

  return `
    <div class="flex-col" style="gap:12px;">
      ${renderSubpageHeader({
        backLabel: '返回',
        backAttr: 'close-task-workspace',
        title: t.name,
        badgeHtml: `
          ${statusTag(taskLbl, taskTone, isActive)}
          ${activeRun ? day0StatusTag(activeRun) : ''}
          ${camp ? `<button type="button" class="choice-pill" style="padding:2px 9px;font-size:11.5px;" data-jump-campaign="${escapeHtml(camp.id)}">项目：${escapeHtml(camp.name)}</button>` : ''}
        `,
        rightHtml: `
          ${evalFailedAfterPromote ? `<button type="button" class="btn btn-sm ${primarySlot === 'reeval' ? 'btn-primary' : ''}" data-reeval-task="${escapeHtml(t.id)}">${icon('play', 13)} 重新评测当前代码</button>` : ''}
          ${canPromoteContinue ? `<button type="button" class="btn btn-sm ${primarySlot === 'promote' ? 'btn-primary' : ''}" data-promote-day0-run="${escapeHtml(activeRun.id)}">${icon('play', 13)} ${hasNewerValidatedRun ? '固化新代码并发起评测' : '升级版本并继续部署立基线'}</button>` : ''}
          ${t.result_receipt_id ? `<button type="button" class="btn btn-sm ${primarySlot === 'review' ? 'btn-primary' : ''}" data-goto-review="${escapeHtml(t.result_receipt_id)}">${icon('review', 13)} ${hasNewerValidatedRun ? '查看旧收据' : '去人工验收台签核'}</button>` : ''}
          ${!isActive && !evalFailedAfterPromote && !canPromoteContinue && t.xengine_version_id ? `<button type="button" class="btn btn-sm" data-reeval-task="${escapeHtml(t.id)}">${icon('refresh', 13)} 更新评测</button>` : ''}
          ${activeRun ? `<button type="button" class="btn btn-sm" data-download-day0-diff="${escapeHtml(activeRun.id)}" title="下载带未认证头声明与脱敏掩码的排障差异补丁">${icon('download', 13)} 下载诊断 .diff</button>` : ''}
          ${canAiRepair && !anyDay0Running && !isActive && wsTab !== 'timeline' ? `<button type="button" class="btn btn-sm ${primarySlot === 'launch_ai' ? 'btn-primary' : ''}" data-open-day0-retry="${escapeHtml(t.id)}">${icon('sparkles', 13)} 启动 Agent</button>` : ''}
          <button type="button" class="btn btn-sm" data-open-day0-prompt="1">提示词模板</button>
          ${!isActive && t.status === 'failed' && !canPromoteContinue && !evalFailedAfterPromote ? `<button type="button" class="btn btn-sm" data-retry-task="${escapeHtml(t.id)}">调整参数重跑</button>` : ''}
          ${isActive ? `<button type="button" class="btn btn-sm btn-danger-soft" data-cancel-task="${escapeHtml(t.id)}">终止任务</button>` : ''}
        `,
      })}

      ${t.error_message && (!activeRun?.validation_ok || evalFailedAfterPromote) ? alertBanner({
        tone: anyDay0Running ? 'info' : (isDay0Paused ? 'warning' : 'error'),
        title: evalFailedAfterPromote
          ? `代码已通过 L0–L2 门控并固化为「${xeDisplayName}」，但后续 Evalith 评测阶段失败`
          : blk.isDay0
            ? (anyDay0Running ? '离线预检触发 Day-0 自动适配 · AI 工程师正在编写并真机验证 StepRunner' : '离线能力预检挂起 · 需完成 Day-0 Runner 架构适配')
            : '任务执行阻断 / 报错信息',
        fact: evalFailedAfterPromote
          ? `${t.current_step || 'Evalith 执行失败'}：${t.error_message}（本次评测套件：${t.suite_id || '—'}，GPU ${t.gpu_indices || '0'}）`
          : anyDay0Running
            ? `首轮离线能力校验发现新架构未内置，平台已自动拦截盲目拉起沙箱并无缝转入 Day-0 Tool-Use Agent 实时适配（当前第 ${activeRun?.current_step || 0} 步）。`
            : t.error_message,
        cause: evalFailedAfterPromote
          ? 'AI 编码成果已完整保留，无需重新跑 Agent 编码；只需改选与当前卡数/上下文匹配的评测套件（如 quick_smoke）即可重新生成实测报告与基线对比。'
          : blk.isDay0
            ? `后端 ${blk.backend || '当前目标机'} 暂未内置 ${blk.mType || '该模型'} 的 StepRunner。下方时间轴实时展示每次源码读写、容器 GPU 实测与 L0–L2 门控进度，跑通后一键即可继续立基线。`
            : '',
        actionHtml: evalFailedAfterPromote
          ? `<button type="button" class="btn btn-sm" data-reeval-task="${escapeHtml(t.id)}">${icon('play', 13)} 一键重新评测当前代码（自动纠偏套件）</button><button type="button" class="btn btn-sm" data-ws-tab="logs">查看执行日志</button>`
          : '',
      }) : ''}

      <div class="eng-ws-grid">
        <!-- Left Main Workspace -->
        <div class="eng-section" style="margin:0;min-width:0;">
          <div class="eng-section-head">
            ${renderChoicePills({
              size: 'sm',
              value: wsTab,
              actionAttr: 'ws-tab',
              options: [
                { value: 'timeline', label: '实时 Agent 时间轴', count: activeRunEvents.length || undefined },
                { value: 'logs', label: '任务执行日志' },
                ...(genFiles.length ? [{ value: 'code', label: '变更源码', count: genFiles.length }] : []),
                ...((linkedReceipt || t.markdown_report) ? [{ value: 'report', label: '性能对比与报告' }] : []),
              ],
            })}
            <div class="flex-row" style="gap:8px;align-items:center;">
              ${activeRunIsRunning ? `<span class="flex-row text-xs fw-600" style="gap:6px;color:var(--c-primary);"><span class="dot-d3" aria-hidden="true"></span> SSE 实时连接中</span>` : ''}
              <span class="font-mono text-xs text-subtle" data-agent-ev-count="${escapeHtml(activeRun?.id || '')}">${activeRunEvents.length} 条事件</span>
            </div>
          </div>
          ${leftBodyHtml}
        </div>

        <!-- Right Sticky Control & Telemetry Sidebar -->
        <div class="flex-col" style="gap:12px;min-width:0;">
          ${activeRun ? `
            <div class="eng-section" style="margin:0;">
              <div class="eng-section-head">
                <strong class="text-xs">L0–L4 阶梯真机门控</strong>
                ${day0StatusTag(activeRun)}
              </div>
              <div class="eng-section-body flex-col" style="gap:10px;">
                <div class="flex-row flex-wrap" style="gap:6px;" data-agent-gate-bar="${escapeHtml(activeRun.id)}">
                  ${renderAgentGateBar(activeRunEvents, activeRun, t, ctx.data.receipts)}
                </div>
                <div class="text-xs text-muted" style="line-height:1.5;">
                  ${escapeHtml(activeRun.validation_summary || activeRun.error_message || (activeRunIsRunning ? 'Agent 正在执行工具循环与分层真机验证…' : '等待验证'))}
                </div>
              </div>
            </div>

            <div class="eng-section" style="margin:0;">
              <div class="eng-section-head">
                <strong class="text-xs">Agent 运行参数与 Token 水位</strong>
                <span class="font-mono text-xs text-subtle">第 ${activeRun.current_step || 0} 步 / ${Number(cfg.max_steps || 0) === 0 ? '无限制' : `${cfg.max_steps} 步`}</span>
              </div>
              <div class="eng-section-body flex-col" style="gap:8px;">
                <div class="flex-between text-xs">
                  <span class="text-muted">执行引擎 / 模型</span>
                  <span class="font-mono fw-500">${cfg.executor === 'opencode' ? 'OpenCode CLI' : '内置 Python'} · ${escapeHtml(activeRun.ai_model_label || '未绑定')}</span>
                </div>
                <div class="flex-between text-xs">
                  <span class="text-muted">思考强度 / 单步输出</span>
                  <span class="font-mono">${escapeHtml(String(cfg.reasoning_effort || 'medium').toUpperCase())} · ${fmtTokens(cfg.max_output_tokens || 16384)}</span>
                </div>
                <div class="flex-col" style="gap:4px;">
                  <div class="flex-between text-xs">
                    <span class="text-muted">上下文水位（85% 自动折叠压缩）</span>
                    <span class="font-mono">${fmtTokens(tokEst)} / ${fmtTokens(maxCtx)} (${ctxPct}%)</span>
                  </div>
                  <div class="eng-ws-ctx-bar"><div class="eng-ws-ctx-fill" style="width:${ctxPct}%;background:${ctxPct >= 85 ? 'var(--c-warning-ink)' : 'var(--c-primary)'};"></div></div>
                </div>
              </div>
            </div>
          ` : ''}

          ${genFiles.length ? `
            <div class="eng-section" style="margin:0;">
              <div class="eng-section-head">
                <strong class="text-xs">变更源码文件 (<span class="font-mono">${genFiles.length}</span>)</strong>
                ${activeRun ? `<button type="button" class="btn btn-sm" data-download-day0-diff="${escapeHtml(activeRun.id)}">.diff</button>` : ''}
              </div>
              <div class="eng-section-body flex-col" style="gap:6px;">
                ${genFiles.map((gf) => `
                  <button type="button" class="btn btn-sm" style="justify-content:space-between;text-align:left;font-family:var(--font-mono);font-size:11.5px;" data-ws-open-file="${escapeHtml(gf.path)}">
                    <span class="truncate">${escapeHtml(gf.path)}</span>
                    <span class="text-subtle">查看 →</span>
                  </button>
                `).join('')}
              </div>
            </div>
          ` : ''}

          <div class="eng-section" style="margin:0;">
            <div class="eng-section-head">
              <strong class="text-xs">任务锁定环境与快捷动作</strong>
              <span class="font-mono text-xs text-subtle">${escapeHtml(t.id)}</span>
            </div>
            <div class="eng-section-body flex-col" style="gap:7px;font-size:12px;">
              <div class="flex-between"><span class="text-muted">当前步骤</span><span data-live-slot="ws-task-step">${escapeHtml(displayStep)}</span></div>
              <div class="flex-between"><span class="text-muted">目标机 / GPU</span><span class="font-mono">${escapeHtml(t.machine_name || t.machine_id)} · GPU ${escapeHtml(t.gpu_indices || '0')}</span></div>
              <div class="flex-between"><span class="text-muted">评测套件</span><span class="font-mono">${escapeHtml(t.suite_id || '—')}</span></div>
              <div class="flex-between" style="gap:6px;align-items:flex-start;">
                <span class="text-muted" style="flex-shrink:0;">XEngine 版本</span>
                <div class="flex-col" style="align-items:flex-end;gap:3px;min-width:0;">
                  ${boundXeVer ? renderXengineVersionBadge(boundXeVer, ctx, { showGain: false }) : ''}
                  <span class="font-mono truncate" style="max-width:200px;" title="${escapeHtml(xeDisplayName)}">${escapeHtml(xeDisplayName)}</span>
                </div>
              </div>
              <div class="flex-between"><span class="text-muted">关联沙箱</span><span class="font-mono">${sbx ? `${escapeHtml(sbx.container_name)} (${escapeHtml(sbx.status)})` : '无'}</span></div>
              <div class="flex-row flex-wrap" style="gap:6px;margin-top:6px;">
                ${sbx?.status === 'running' ? `<button type="button" class="btn btn-sm btn-danger-soft" data-confirm-stop-sandbox="${escapeHtml(sbx.id)}" data-target-name="${escapeHtml(sbx.container_name)}">停止沙箱释卡</button>` : ''}
                ${!isActive && t.status === 'failed' && !isDay0Passed ? `<button type="button" class="btn btn-sm" data-jump-task-issue="${escapeHtml(t.id)}">建档入问题知识库</button>` : ''}
                <button type="button" class="btn btn-sm" data-jump-components="xengine">管理组件版本</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}
