// Full-Width Dual-Pane Task & Tool-Use Agent Live Workspace (Replaces narrow 780px drawer)
import { icon } from '../components/icons.js';
import { renderAgentEventItem, renderAgentGateBar } from '../components/overlays.js';
import { alertBanner, codeBlock, escapeHtml, neutralTag, statusTag } from '../components/primitives.js';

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
  if (!run) return statusTag('未触发', 'neutral', false);
  if (run.status === 'running' || run.status === 'queued') return statusTag(`Agent 运行中 · 第 ${run.current_step || 0} 步`, 'navy', true);
  if (run.status === 'paused') return statusTag(`已暂停 · 第 ${run.current_step || 0} 步（可续跑）`, 'warning', false);
  if (run.status === 'completed' && run.validation_ok === true) return statusTag(`已通过验证 #${run.attempt_no}`, 'success', false);
  if (run.status === 'completed') return statusTag(`已完成 #${run.attempt_no}`, 'info', false);
  if (run.status === 'cancelled') return statusTag(`已中止 #${run.attempt_no}`, 'neutral', false);
  if (run.status === 'needs_retry') return statusTag(`未达标 · 可续跑 #${run.attempt_no}`, 'warning', false);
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
          <div><button type="button" class="btn btn-sm" data-close-task-workspace="1">返回任务列表</button></div>
        </div>
      </div>
    `;
  }

  const lv = t.locked_versions || {};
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
  const genFiles = activeRun?.generated_files || [];
  const selectedFilePath = ctx.ui.taskWsFile && genFiles.some((f) => f.path === ctx.ui.taskWsFile)
    ? ctx.ui.taskWsFile
    : (genFiles[0]?.path || '');
  const selectedFile = genFiles.find((f) => f.path === selectedFilePath) || null;

  const canAiRepair = blk.isDay0 || day0Runs.length > 0 || /GATE_FAILED|门控未通过|沙箱启动失败|worker initialization failed|Traceback|ImportError|AttributeError|RuntimeError/i.test(`${t.verdict_status || ''}\n${t.error_message || ''}\n${t.log_text || ''}`);

  const taskTone = t.status === 'completed' ? 'success' : t.status === 'failed' ? 'error' : t.status === 'awaiting_review' ? 'warning' : 'navy';
  const taskLbl = t.status === 'running' ? '执行中' : t.status === 'awaiting_review' ? '待人工确认' : t.status === 'completed' ? '已完成' : t.status === 'failed' ? '失败' : t.status;

  // Left main pane content by selected tab
  let leftBodyHtml = '';
  if (wsTab === 'timeline') {
    leftBodyHtml = `
      ${!activeRun ? `
        <div class="eng-section-body flex-col" style="gap:12px;">
          <div class="text-sm text-muted">
            当前任务尚未启动 Tool-Use Agent。点击下方按钮即可启动具备真实工作区读写、容器执行与 L0–L2 阶梯验证能力的 AI 工程师。
          </div>
          <div class="flex-row flex-wrap" style="gap:8px;">
            <button type="button" class="btn btn-primary" data-open-day0-retry="${escapeHtml(t.id)}">${icon('sparkles', 14)} 启动 Tool-Use Agent 编写 / 修复</button>
            <button type="button" class="btn" data-open-day0-prompt="1">修改默认提示词模板</button>
          </div>
        </div>
      ` : `
        <div class="eng-section-body flex-col" style="gap:10px;">
          <div class="flex-between flex-wrap" style="gap:8px;">
            <div class="flex-row flex-wrap" style="gap:6px;">
              ${day0Runs.map((r) => `
                <button type="button" class="choice-pill ${r.id === activeRun.id ? 'is-selected' : ''}" style="padding:3px 10px;font-size:12px;" data-select-ws-day0="${escapeHtml(r.id)}">
                  #${r.attempt_no} ${r.trigger_source === 'auto_preflight' ? '自动' : '手动'} · ${r.status === 'paused' ? '已暂停' : r.validation_ok ? '通过' : r.status}
                </button>
              `).join('')}
            </div>
            <div class="choice-pills" style="gap:4px;">
              ${[
                ['all', `全部 (${activeRunEvents.length})`],
                ['diff', '代码 Diff'],
                ['tool', '工具调用'],
                ['gate', '真机门控'],
                ['think', '思考推理'],
              ].map(([k, lbl]) => `
                <button type="button" class="choice-pill ${evFilter === k ? 'is-selected' : ''}" style="padding:2px 9px;font-size:11.5px;" data-ws-ev-filter="${k}">${lbl}</button>
              `).join('')}
            </div>
          </div>

          <div class="agent-timeline eng-ws-timeline" data-agent-timeline="${escapeHtml(activeRun.id)}">
            ${filteredEvents.length
              ? filteredEvents.map((ev) => renderAgentEventItem(ev)).join('')
              : `<div class="text-xs text-muted" style="padding:14px;">${activeRunIsRunning ? '正在建立 SSE 实时事件流，等待 Agent 输出…' : '当前过滤条件下暂无事件。'}</div>`}
          </div>

          ${activeRunIsRunning ? `
            <div class="agent-steer-bar">
              <input type="text" class="input-ctrl" style="flex:1;height:36px;font-size:13px;" data-day0-steer-input="${escapeHtml(activeRun.id)}" placeholder="运行中实时插话纠偏（下一轮立即生效），或点击右侧「暂停」保存上下文后从容下达新指令…" />
              <button type="button" class="btn btn-sm btn-primary" data-send-day0-steer="${escapeHtml(activeRun.id)}">发送实时指令</button>
              <button type="button" class="btn btn-sm" data-pause-day0-run="${escapeHtml(activeRun.id)}">暂停并保存检查点</button>
              <button type="button" class="btn btn-sm btn-danger-soft" data-cancel-day0-run="${escapeHtml(activeRun.id)}">中止</button>
            </div>
          ` : activeRun.can_resume ? `
            <div class="eng-soft-block flex-col" style="gap:10px;padding:12px 14px;border:1px solid var(--c-primary-20);">
              <div class="flex-between flex-wrap" style="gap:8px;">
                <strong class="text-xs" style="color:var(--c-ink);">${icon('play', 13)} 从中断处无缝继续（保留完整 ${activeRun.messages_count || 0} 条上下文消息，第 ${activeRun.current_step || 0} 步起续跑）</strong>
                <span class="text-xs text-subtle">可动态调整下方思考强度 / 上下文 / 步数后继续</span>
              </div>
              <textarea class="input-ctrl" rows="2" style="width:100%;font-size:13px;padding:8px 10px;" data-resume-instruction="${escapeHtml(activeRun.id)}" placeholder="输入下一步指令或纠偏要求（留空则按原计划从中断处继续执行）…">${escapeHtml(resumeDraft.instruction || '')}</textarea>
              <div class="flex-between flex-wrap" style="gap:10px;">
                <div class="flex-row flex-wrap" style="gap:10px;align-items:center;">
                  <div class="flex-row" style="gap:4px;align-items:center;">
                    <span class="text-xs text-muted">思考强度：</span>
                    ${[['low', '低'], ['medium', '中'], ['high', '高'], ['max', '极限']].map(([val, lbl]) => `
                      <button type="button" class="choice-pill ${resumeDraft.reasoning_effort === val ? 'is-selected' : ''}" style="padding:2px 8px;font-size:11.5px;" data-resume-cfg-effort="${val}">${lbl}</button>
                    `).join('')}
                  </div>
                  <div class="flex-row" style="gap:4px;align-items:center;">
                    <span class="text-xs text-muted">最高上下文：</span>
                    ${[[128000, '128K'], [200000, '200K'], [256000, '256K'], [1000000, '1M']].map(([val, lbl]) => `
                      <button type="button" class="choice-pill ${Number(resumeDraft.max_context_tokens) === val ? 'is-selected' : ''}" style="padding:2px 8px;font-size:11.5px;" data-resume-cfg-ctx="${val}">${lbl}</button>
                    `).join('')}
                  </div>
                  <div class="flex-row" style="gap:4px;align-items:center;">
                    <span class="text-xs text-muted">步数上限：</span>
                    ${[[0, '无限制'], [15, '15步'], [30, '30步'], [60, '60步']].map(([val, lbl]) => `
                      <button type="button" class="choice-pill ${Number(resumeDraft.max_steps) === val ? 'is-selected' : ''}" style="padding:2px 8px;font-size:11.5px;" data-resume-cfg-steps="${val}">${lbl}</button>
                    `).join('')}
                  </div>
                </div>
                <div class="flex-row" style="gap:6px;">
                  <button type="button" class="btn btn-sm" data-open-day0-retry="${escapeHtml(t.id)}">开启新一轮 / 改提示词</button>
                  <button type="button" class="btn btn-sm btn-primary" data-resume-day0-run="${escapeHtml(activeRun.id)}">${icon('play', 13)} 从中断处继续执行</button>
                </div>
              </div>
            </div>
          ` : `
            <div class="flex-between flex-wrap" style="gap:8px;padding:8px 10px;border-radius:var(--r-md);background:var(--c-surface-tray);">
              <span class="text-xs text-muted">该历史记录未包含可恢复的检查点，可开启新一轮 Tool-Use Agent 编写与验证。</span>
              <button type="button" class="btn btn-sm btn-primary" data-open-day0-retry="${escapeHtml(t.id)}">${icon('sparkles', 13)} 再次触发 AI 编写</button>
            </div>
          `}
        </div>
      `}
    `;
  } else if (wsTab === 'code') {
    leftBodyHtml = `
      <div class="eng-section-body flex-col" style="gap:10px;">
        ${!genFiles.length ? `<div class="text-xs text-muted">暂无 AI 生成或修改的源码文件。</div>` : `
          <div class="choice-pills" style="gap:6px;">
            ${genFiles.map((gf) => `
              <button type="button" class="choice-pill ${gf.path === selectedFilePath ? 'is-selected' : ''}" style="font-size:12px;" data-ws-pick-file="${escapeHtml(gf.path)}">${escapeHtml(gf.path)}</button>
            `).join('')}
          </div>
          ${selectedFile ? codeBlock({ title: `${selectedFile.path}${activeRun?.apply_dir ? ` · ${activeRun.apply_dir}` : ''}`, lang: 'python', content: selectedFile.content }) : ''}
        `}
      </div>
    `;
  } else if (wsTab === 'report') {
    leftBodyHtml = `
      <div class="eng-section-body">
        ${t.markdown_report
          ? codeBlock({ title: 'Evalith 对比报告 (report.md)', lang: 'markdown', content: t.markdown_report })
          : `<div class="text-xs text-muted">该任务尚未生成 Evalith 对比报告。</div>`}
      </div>
    `;
  } else {
    leftBodyHtml = `
      <div class="eng-section-body flex-col" style="gap:10px;">
        ${codeBlock({ title: `任务真实执行日志（${isActive ? '每 2 秒自动刷新中' : '已结束'}）`, lang: 'log', content: t.log_text || '等待日志输出…' })}
        ${activeRun?.validation_log ? codeBlock({ title: 'L0–L2 真机校验日志', lang: 'log', content: activeRun.validation_log }) : ''}
      </div>
    `;
  }

  return `
    <div class="flex-col" style="gap:14px;">
      <!-- Top Sticky Workspace Header -->
      <div class="eng-section" style="margin:0;">
        <div class="eng-section-head" style="padding:12px 16px;">
          <div class="flex-row flex-wrap" style="gap:8px;align-items:center;">
            <button type="button" class="btn btn-sm" data-close-task-workspace="1">← 返回</button>
            <strong class="text-sm" style="font-size:15px;">${escapeHtml(t.name)}</strong>
            ${statusTag(taskLbl, taskTone, isActive)}
            ${activeRun ? day0StatusTag(activeRun) : ''}
            ${camp ? `<button type="button" class="choice-pill" style="padding:2px 9px;font-size:11.5px;" data-jump-campaign="${escapeHtml(camp.id)}">项目：${escapeHtml(camp.name)}</button>` : ''}
          </div>
          <div class="flex-row flex-wrap" style="gap:6px;">
            ${activeRun?.validation_ok && activeRun?.apply_dir ? `<button type="button" class="btn btn-sm btn-primary" data-promote-day0-run="${escapeHtml(activeRun.id)}">${icon('play', 13)} 使用此 Runner 继续部署立基线</button>` : ''}
            ${t.result_receipt_id ? `<button type="button" class="btn btn-sm btn-primary" data-goto-review="${escapeHtml(t.result_receipt_id)}">${icon('review', 13)} 去人工验收台</button>` : ''}
            ${canAiRepair && !anyDay0Running ? `<button type="button" class="btn btn-sm ${activeRun?.validation_ok ? '' : 'btn-primary'}" data-open-day0-retry="${escapeHtml(t.id)}">${icon('sparkles', 13)} ${day0Runs.length ? '开启新一轮 AI / 改提示词' : '启动 AI 编写'}</button>` : ''}
            <button type="button" class="btn btn-sm" data-open-day0-prompt="1">全局提示词</button>
            ${!isActive && t.status === 'failed' ? `<button type="button" class="btn btn-sm" data-retry-task="${escapeHtml(t.id)}">调整参数重跑</button>` : ''}
            ${isActive ? `<button type="button" class="btn btn-sm btn-danger-soft" data-cancel-task="${escapeHtml(t.id)}">终止任务</button>` : ''}
          </div>
        </div>
      </div>

      ${t.error_message && !activeRun?.validation_ok ? alertBanner({
        tone: 'error',
        title: blk.isDay0 ? '离线预检阻断 · 需 Day-0 Runner 适配' : '任务阻断 / 报错信息',
        fact: t.error_message,
        cause: blk.isDay0
          ? `后端 ${blk.backend || '当前目标机'} 暂未内置 ${blk.mType || '该模型'} 的 StepRunner。下方 Tool-Use Agent 实时工作台可直接读取目标机源码与权重、编写并完成 L0–L2 真机验证。`
          : '',
      }) : ''}

      <!-- Full-Width Dual-Pane Workspace -->
      <div class="eng-ws-grid">
        <!-- Left Main Workspace -->
        <div class="eng-section" style="margin:0;min-width:0;">
          <div class="eng-section-head">
            <div class="choice-pills" style="gap:6px;">
              ${[
                ['timeline', `实时 Agent 时间轴${activeRunEvents.length ? ` (${activeRunEvents.length})` : ''}`],
                ['logs', '任务执行日志'],
                ...(genFiles.length ? [['code', `生成源码 (${genFiles.length})`]] : []),
                ...(t.markdown_report ? [['report', 'Evalith 报告']] : []),
              ].map(([k, lbl]) => `
                <button type="button" class="choice-pill ${wsTab === k ? 'is-selected' : ''}" data-ws-tab="${k}">${lbl}</button>
              `).join('')}
            </div>
            <div class="flex-row" style="gap:8px;align-items:center;">
              ${activeRunIsRunning ? `<span class="text-xs" style="color:var(--c-primary);font-weight:600;">● SSE 实时连接中</span>` : ''}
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
                <strong class="text-xs">L0–L2 阶梯真机门控</strong>
                ${day0StatusTag(activeRun)}
              </div>
              <div class="eng-section-body flex-col" style="gap:10px;">
                <div class="flex-row flex-wrap" style="gap:6px;" data-agent-gate-bar="${escapeHtml(activeRun.id)}">
                  ${renderAgentGateBar(activeRunEvents)}
                </div>
                <div class="text-xs text-muted" style="line-height:1.5;">
                  ${escapeHtml(activeRun.validation_summary || activeRun.error_message || (activeRunIsRunning ? 'Agent 正在执行工具循环与验证…' : '等待验证'))}
                </div>
              </div>
            </div>

            <div class="eng-section" style="margin:0;">
              <div class="eng-section-head">
                <strong class="text-xs">Agent 运行参数与上下文预算</strong>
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
                    <span class="text-muted">上下文使用量</span>
                    <span class="font-mono">${fmtTokens(tokEst)} / ${fmtTokens(maxCtx)} (${ctxPct}%)</span>
                  </div>
                  <div class="eng-ws-ctx-bar"><div class="eng-ws-ctx-fill" style="width:${ctxPct}%;background:${ctxPct >= 80 ? 'var(--c-warning)' : 'var(--c-primary)'};"></div></div>
                </div>
              </div>
            </div>
          ` : ''}

          ${genFiles.length ? `
            <div class="eng-section" style="margin:0;">
              <div class="eng-section-head">
                <strong class="text-xs">AI 修改 / 生成文件（${genFiles.length}）</strong>
              </div>
              <div class="eng-section-body flex-col" style="gap:6px;">
                ${genFiles.map((gf) => `
                  <button type="button" class="btn btn-sm" style="justify-content:space-between;text-align:left;font-family:var(--f-mono);font-size:11.5px;" data-ws-open-file="${escapeHtml(gf.path)}">
                    <span class="truncate">${escapeHtml(gf.path)}</span>
                    <span class="text-subtle">查看 →</span>
                  </button>
                `).join('')}
              </div>
            </div>
          ` : ''}

          <div class="eng-section" style="margin:0;">
            <div class="eng-section-head">
              <strong class="text-xs">任务资产与环境锁定</strong>
              <span class="font-mono text-xs text-subtle">${escapeHtml(t.id)}</span>
            </div>
            <div class="eng-section-body flex-col" style="gap:7px;font-size:12px;">
              <div class="flex-between"><span class="text-muted">当前步骤</span><span>${escapeHtml(t.current_step || '—')}</span></div>
              <div class="flex-between"><span class="text-muted">目标机 / GPU</span><span class="font-mono">${escapeHtml(t.machine_name || t.machine_id)} · GPU ${escapeHtml(t.gpu_indices || '0')}</span></div>
              <div class="flex-between"><span class="text-muted">评测套件</span><span class="font-mono">${escapeHtml(t.suite_id || '—')}</span></div>
              <div class="flex-between"><span class="text-muted">XEngine 版本</span><span class="font-mono truncate" style="max-width:190px;">${escapeHtml(lv.xengine?.name || '默认')}</span></div>
              <div class="flex-between"><span class="text-muted">关联沙箱</span><span class="font-mono">${sbx ? `${escapeHtml(sbx.container_name)} (${escapeHtml(sbx.status)})` : '无'}</span></div>
              <div class="flex-row flex-wrap" style="gap:6px;margin-top:6px;">
                ${sbx?.status === 'running' ? `<button type="button" class="btn btn-sm btn-danger-soft" data-confirm-stop-sandbox="${escapeHtml(sbx.id)}" data-target-name="${escapeHtml(sbx.container_name)}">停止沙箱释卡</button>` : ''}
                ${!isActive && t.status === 'failed' ? `<button type="button" class="btn btn-sm" data-jump-task-issue="${escapeHtml(t.id)}">建档到问题库</button>` : ''}
                ${blk.isDay0 ? `<button type="button" class="btn btn-sm" data-jump-components="xengine">切换 XEngine 版本</button>` : ''}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}
