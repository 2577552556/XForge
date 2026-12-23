// Page 4: Agent 自优化 (Autonomous Issue-to-Fix & Next-Round Evolution Loop)
import { icon } from '../components/icons.js';
import {
  alertBanner,
  codeBlock,
  escapeHtml,
  kvGrid,
  neutralTag,
  statusTag,
} from '../components/primitives.js';

export function renderAgent(ctx) {
  const tasks = ctx.state.agentTasks;
  if (!ctx.ui.agentSelectedId || !tasks.some((t) => t.id === ctx.ui.agentSelectedId)) {
    ctx.ui.agentSelectedId = tasks[0]?.id || null;
  }
  const active = tasks.find((t) => t.id === ctx.ui.agentSelectedId);
  const runningCount = tasks.filter((t) => t.status === 'running').length;
  const completedCount = tasks.filter((t) => t.status === 'completed').length;

  return `
    <div class="page-subnav">
      <div class="flex-row flex-wrap">
        <span class="text-sm fw-600">Agent 自动验证与自优化闭环</span>
        ${statusTag(`运行中 ${runningCount}`, runningCount ? 'auxiliary' : 'neutral')}
      </div>
      <div class="flex-row">
        <button type="button" class="btn btn-primary" data-nav="review">${icon('bug', 14)} 提交新问题触发 Agent</button>
      </div>
    </div>

    <div class="page-body">
      <div class="grid-kpi-4">
        <div class="kpi-card">
          <div class="kpi-label"><span>运行中 Agent 闭环</span><span class="dot-d3 is-primary"></span></div>
          <div class="kpi-value">${runningCount}</div>
          <div class="kpi-meta"><span>自动串联 Evalith 探针与 Evolith 补丁</span></div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>已自动闭环解决</span>${statusTag('推回人工复测', 'success', false)}</div>
          <div class="kpi-value">${completedCount}</div>
          <div class="kpi-meta"><span>平均无需人工编写 1 行优化 Prompt</span></div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>历史报告自动读取</span>${neutralTag('Report Vault')}</div>
          <div class="kpi-value">${ctx.state.reports.reduce((s, r) => s + r.reusedByAgentCount, 0)}</div>
          <div class="kpi-meta"><span>每轮自动加载签核基线与负样本教训</span></div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>冷容器 AB/BA 门控</span>${neutralTag('3 轮配对')}</div>
          <div class="kpi-value">100%</div>
          <div class="kpi-meta"><span>统计显著 + 零精度漂移方允许晋级</span></div>
        </div>
      </div>

      ${active ? `
        <div class="grid-split-workbench">
          <!-- 左侧 Agent 任务列表 -->
          <div class="card-l2">
            <div class="card-header">
              <div>
                <h2 class="card-title">Agent 执行队列</h2>
                <p class="card-subtitle">按触发来源自动排程（新版本发布 / 人工反馈）</p>
              </div>
            </div>
            <div style="padding:10px;display:flex;flex-direction:column;gap:8px;">
              ${tasks.map((t) => {
                const isSel = t.id === active.id;
                const stMeta = t.status === 'running'
                  ? statusTag('演化运行中', 'auxiliary')
                  : t.status === 'paused'
                    ? statusTag('已暂停', 'warning')
                    : statusTag('已完成 · 已推回验收', 'success');
                return `
                  <button type="button" class="card-l4 ${isSel ? 'selected' : ''}" style="text-align:left;cursor:pointer;padding:12px;" data-select-agent="${t.id}">
                    <div class="flex-between" style="margin-bottom:6px;">
                      ${stMeta}
                      <span class="font-mono text-xs text-subtle">${escapeHtml(t.id)}</span>
                    </div>
                    <div class="text-sm fw-600" style="margin-bottom:4px;">${escapeHtml(t.title)}</div>
                    <div class="text-xs text-muted">${escapeHtml(t.triggerSource)}</div>
                    <div class="text-xs text-subtle" style="margin-top:4px;">步骤 ${t.currentStep}/${t.steps.length} · 读取 ${t.loadedReports.length} 份历史报告</div>
                  </button>
                `;
              }).join('')}
            </div>
          </div>

          <!-- 右侧白盒执行追踪 -->
          <div class="flex-col" style="gap:16px;min-width:0;">
            <div class="card-l2-padded flex-col" style="gap:14px;">
              <div class="flex-between flex-wrap">
                <div>
                  <div class="flex-row flex-wrap">
                    <span class="fw-600" style="font-size:15px;">${escapeHtml(active.title)}</span>
                    ${active.status === 'running'
                      ? statusTag('运行中 · 正在执行 AB/BA 验证', 'auxiliary')
                      : active.status === 'paused'
                        ? statusTag('已暂停', 'warning')
                        : statusTag('已完成并推回人工验收台', 'success')}
                  </div>
                  <div class="text-xs text-subtle" style="margin-top:4px;">
                    触发来源：${escapeHtml(active.triggerSource)} · 关联流水线：<button type="button" class="btn-link text-xs font-mono" data-open-pipeline="${active.pipelineId}">${escapeHtml(active.pipelineId)}</button>
                  </div>
                </div>
                <div class="flex-row">
                  ${active.status !== 'completed' ? `
                    <button type="button" class="btn btn-sm" data-toggle-agent-pause="${active.id}">
                      ${active.status === 'running' ? `${icon('pause', 13)} 暂停` : `${icon('play', 13)} 继续运行`}
                    </button>
                    <button type="button" class="btn btn-sm btn-primary" data-advance-agent="${active.id}">
                      ${icon('checkCircle', 13)} 模拟完成回归并推回人工确认
                    </button>
                  ` : `
                    <button type="button" class="btn btn-sm" data-goto-review="${active.pipelineId}">${icon('review', 13)} 前往人工验收台复测</button>
                  `}
                </div>
              </div>

              <!-- 原始人工反馈（零 Prompt 转换说明） -->
              ${alertBanner({
                tone: 'info',
                title: '人工原始问题输入（Agent 已自动结构化为验证探针与修复约束）',
                fact: active.userFeedback,
                actionText: `自动加载历史归档报告：${active.loadedReports.join('、')}`,
              })}

              <!-- 4 阶段白盒时间线 -->
              <div class="flex-col" style="gap:8px;">
                ${active.steps.map((s, idx) => `
                  <div class="card-l3 flex-between" style="align-items:flex-start;border-left:3px solid ${s.status === 'done' ? 'var(--c-success)' : s.status === 'active' ? 'var(--c-primary)' : 'var(--c-border)'};">
                    <div>
                      <div class="flex-row" style="gap:8px;margin-bottom:4px;">
                        <span class="font-mono text-xs fw-600">0${idx + 1}</span>
                        <span class="text-sm fw-600">${escapeHtml(s.title)}</span>
                        ${s.status === 'done' ? statusTag('已完成', 'success', false) : s.status === 'active' ? statusTag('执行中', 'navy') : neutralTag('待执行')}
                      </div>
                      <div class="text-xs text-muted">${escapeHtml(s.detail)}</div>
                    </div>
                    <span class="font-mono text-xs text-subtle" style="white-space:nowrap;">${escapeHtml(s.time)}</span>
                  </div>
                `).join('')}
              </div>
            </div>

            <!-- AB/BA 实测对比 + 补丁 Diff -->
            <div class="card-l2-padded flex-col" style="gap:12px;">
              <div class="flex-between">
                <h2 class="card-title">冷容器配对验证（AB/BA）与补丁 Diff</h2>
                <span class="font-mono text-xs text-subtle">已完成 ${active.abbaResult.roundsCompleted}/${active.abbaResult.roundsTotal} 轮交错验证</span>
              </div>
              ${kvGrid([
                { key: '问题指标 ITL p99 变化', val: `${active.abbaResult.baselineItlP99} → ${active.abbaResult.candidateItlP99}`, mono: true },
                { key: '工具调用 JSON 截断率', val: active.abbaResult.jsonTruncRate, mono: true },
                { key: '整体吞吐影响', val: active.abbaResult.throughputImpact, mono: true },
              ], 3)}
              ${codeBlock({ title: 'Agent 自动生成的修复补丁 (Surgical Repair)', lang: 'diff', content: active.patchDiff, isDiff: true })}
            </div>
          </div>
        </div>
      ` : ''}
    </div>
  `;
}
