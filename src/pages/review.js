// Page 3: 人工验收台 (Human Verification, Interactive Playground & Zero-Prompt Feedback to Agent)
import { icon } from '../components/icons.js';
import {
  alertBanner,
  deltaSpan,
  emptyState,
  escapeHtml,
  gateVerdictTag,
  neutralTag,
  statusTag,
} from '../components/primitives.js';

const PRESET_PROMPTS = [
  { id: 'needle', label: '32K 长上下文捞针测试', text: '请从前文 32K 日志片段中准确提取出第 4 节点在 14:22:09 的 KV Cache 驱逐原因与对应 request_id，并以 JSON 输出。' },
  { id: 'tool', label: '多轮工具调用 JSON 严谨性', text: '调用 get_gpu_telemetry(node="gpu-sm120-5090-01", slots=[0,1]) 与 check_apc_hit_rate，确保返回严格合法 JSON，无多余前后缀。' },
  { id: 'concurrency', label: '并发 32 路一致性抽查', text: '给出快速排序的 Rust 无 unsafe 实现，并解释在多线程批处理下的内存对齐注意事项（对比单路输出是否逐字一致）。' },
];

export function renderReview(ctx) {
  const candidates = ctx.state.pipelines.filter((p) => p.stage === 'awaiting_review' || p.stage === 'approved_ready');
  const awaiting = ctx.state.pipelines.filter((p) => p.stage === 'awaiting_review');

  if (!ctx.ui.reviewSelectedId || !candidates.some((p) => p.id === ctx.ui.reviewSelectedId)) {
    ctx.ui.reviewSelectedId = (awaiting[0] || candidates[0])?.id || null;
  }
  const active = candidates.find((p) => p.id === ctx.ui.reviewSelectedId);
  const messages = (active && ctx.ui.chatHistory[active.id]) || [
    {
      role: 'assistant',
      text: active
        ? `沙箱实例已就绪（${active.sandboxEndpoint}），已加载 ${active.engineVersion}。您可以直接点击上方预设测试场景或输入任意问题验证真实效果；满意即可签核归档，发现问题直接填写现象提交给 Agent 自动修复。`
        : '',
      metrics: active ? { ttft: `${active.metrics.ttftMs}ms`, tpot: `${active.metrics.tpotMs}ms`, tps: `${active.metrics.tps} tok/s`, apc: `${active.metrics.apcHitPct}%` } : null,
    },
  ];

  return `
    <div class="page-subnav">
      <div class="flex-row flex-wrap">
        <span class="text-sm fw-600">人工测试确认与问题反馈</span>
        ${statusTag(`待签核 ${awaiting.length} 项`, awaiting.length ? 'warning' : 'success')}
      </div>
      <div class="flex-row">
        ${active && active.stage === 'awaiting_review'
          ? `<button type="button" class="btn btn-primary" data-approve-pipeline="${active.id}">${icon('checkCircle', 14)} 确认通过并归档为基线</button>`
          : `<button type="button" class="btn btn-primary" data-nav="releases">${icon('releases', 14)} 前往镜像交付中心</button>`}
      </div>
    </div>

    <div class="page-body">
      ${!active ? emptyState({
        title: '当前暂无待人工确认的引擎版本',
        description: '所有已验证版本均已完成签核。您可以提交新的验证任务，或前往验证报告库查看历史归档。',
        actionHtml: `<button type="button" class="btn btn-primary" data-open-new-task="1">新建验证优化任务</button>`,
      }) : `
        <div class="grid-split-workbench">
          <!-- 左侧候选队列 -->
          <div class="card-l2">
            <div class="card-header">
              <div>
                <h2 class="card-title">已验证候选队列</h2>
                <p class="card-subtitle">已通过 Evalith 自动门控，等待人工最终确认</p>
              </div>
            </div>
            <div style="padding:10px;display:flex;flex-direction:column;gap:8px;">
              ${candidates.map((p) => {
                const isSel = p.id === active.id;
                return `
                  <button type="button" class="card-l4 ${isSel ? 'selected' : ''}" style="text-align:left;cursor:pointer;padding:12px;" data-select-review="${p.id}">
                    <div class="flex-between" style="margin-bottom:6px;">
                      ${p.stage === 'awaiting_review' ? statusTag('待人工确认', 'warning') : statusTag('已签核归档', 'success')}
                      <span class="font-mono text-xs text-subtle">${escapeHtml(p.hardwareLabel)}</span>
                    </div>
                    <div class="text-sm fw-600" style="margin-bottom:4px;">${escapeHtml(p.name)}</div>
                    <div class="text-xs text-muted font-mono">TPS ${p.metrics.tps} (${p.metrics.tpsDelta > 0 ? '+' : ''}${p.metrics.tpsDelta}%) · Logprob ${p.metrics.logprobMaxDiff.toFixed(4)}</div>
                    <div class="text-xs text-subtle" style="margin-top:4px;">报告 ${escapeHtml(p.reportId)} · 基线 ${escapeHtml(p.baselineReportId)}</div>
                  </button>
                `;
              }).join('')}
            </div>
          </div>

          <!-- 右侧交互试测与签核工作区 -->
          <div class="flex-col" style="gap:16px;min-width:0;">
            <!-- 指标对比快照 -->
            <div class="card-l2-padded">
              <div class="flex-between flex-wrap" style="margin-bottom:12px;">
                <div>
                  <div class="flex-row flex-wrap">
                    <span class="fw-600" style="font-size:15px;">${escapeHtml(active.name)}</span>
                    ${gateVerdictTag(active.gateStatus)}
                    ${neutralTag(active.precision)}
                  </div>
                  <div class="text-xs text-subtle font-mono" style="margin-top:4px;">
                    沙箱端点：${escapeHtml(active.sandboxEndpoint)} · 对比历史基线：${escapeHtml(active.baselineReportId)}
                  </div>
                </div>
                <div class="flex-row">
                  <button type="button" class="btn btn-sm" data-open-report="${active.reportId}">${icon('reports', 13)} 查看 Evalith 报告</button>
                  <button type="button" class="btn btn-sm" data-open-pipeline="${active.id}" data-drawer-init-tab="evolith">${icon('gitCommit', 13)} 看补丁 Diff</button>
                </div>
              </div>
              <div class="grid-kpi-4">
                <div class="card-l3">
                  <div class="kv-key">首字延迟 TTFT</div>
                  <div class="font-mono fw-600" style="font-size:18px;">${active.metrics.ttftMs} ms ${deltaSpan(active.metrics.ttftDelta, true)}</div>
                </div>
                <div class="card-l3">
                  <div class="kv-key">单字延迟 TPOT</div>
                  <div class="font-mono fw-600" style="font-size:18px;">${active.metrics.tpotMs} ms ${deltaSpan(active.metrics.tpotDelta, true)}</div>
                </div>
                <div class="card-l3">
                  <div class="kv-key">生成吞吐 TPS</div>
                  <div class="font-mono fw-600" style="font-size:18px;">${active.metrics.tps} ${deltaSpan(active.metrics.tpsDelta, false)}</div>
                </div>
                <div class="card-l3">
                  <div class="kv-key">ITL p99 / APC 命中</div>
                  <div class="font-mono fw-600" style="font-size:16px;">${active.metrics.itlP99Ms}ms · ${active.metrics.apcHitPct}%</div>
                </div>
              </div>
            </div>

            <!-- 交互式沙箱试测 Playground -->
            <div class="card-l2-padded flex-col" style="gap:12px;">
              <div class="flex-between flex-wrap">
                <div>
                  <h2 class="card-title">交互式沙箱实测（直连待验收候选引擎）</h2>
                  <p class="card-subtitle">发送真实业务问题抽查手感、工具调用与长文本稳定性</p>
                </div>
                <div class="flex-row flex-wrap">
                  ${PRESET_PROMPTS.map((pr) => `
                    <button type="button" class="btn btn-sm" data-send-preset="${pr.id}" data-pipeline-id="${active.id}">${escapeHtml(pr.label)}</button>
                  `).join('')}
                </div>
              </div>

              <div class="chat-stream" id="review-chat-stream">
                ${messages.map((m) => `
                  <div class="chat-msg ${m.role === 'user' ? 'is-user' : 'is-assistant'}">
                    <div style="white-space:pre-wrap;">${escapeHtml(m.text)}</div>
                    ${m.metrics ? `
                      <div class="chat-metrics-strip">
                        <span>TTFT ${escapeHtml(m.metrics.ttft)}</span>
                        <span>TPOT ${escapeHtml(m.metrics.tpot)}</span>
                        <span>TPS ${escapeHtml(m.metrics.tps)}</span>
                        <span>APC 命中 ${escapeHtml(m.metrics.apc)}</span>
                      </div>
                    ` : ''}
                  </div>
                `).join('')}
              </div>

              <div class="flex-row">
                <input type="text" id="review-chat-input" class="input-field compact" style="flex:1;height:36px;" placeholder="输入任意测试提示词，直接发往沙箱实测（回车发送）…" data-chat-enter="${active.id}" />
                <button type="button" class="btn" style="height:36px;" data-send-chat="${active.id}">${icon('send', 14)} 发送试测</button>
              </div>
            </div>

            <!-- 人工签核 or 提交问题交由 Agent 自动闭环 -->
            <div class="card-l2-padded flex-col" style="gap:12px;">
              <div class="flex-between flex-wrap">
                <div>
                  <h2 class="card-title">验收结论与问题直提（免手工写优化 Prompt）</h2>
                  <p class="card-subtitle">发现任何精度、格式或延迟问题，直接用自然语言描述即可，Agent 会自动构造复现探针、改代码并回归</p>
                </div>
                ${active.stage === 'awaiting_review'
                  ? statusTag('签核后报告将归档供下轮 Agent 复用', 'info', false)
                  : statusTag('本版本已签核通过', 'success')}
              </div>

              <div class="flex-row flex-wrap" style="gap:6px;">
                <span class="text-xs text-subtle">快捷现象标签：</span>
                ${[
                  '多轮工具调用 JSON 偶发截断',
                  '并发 32 路时首字 TTFT 抖动 > 400ms',
                  '长上下文 32K 处 APC 命中率偏低',
                  '特定中文数学题输出逻辑偏差',
                ].map((tpl) => `
                  <button type="button" class="btn btn-sm" data-fill-feedback="${escapeHtml(tpl)}">+ ${escapeHtml(tpl)}</button>
                `).join('')}
              </div>

              <textarea id="review-feedback-box" class="textarea-field" placeholder="描述遇到的问题现象（例如：并发 32 路跑长对话时，第 6 轮之后工具调用 JSON 偶发缺少右括号，且流式卡顿明显）…"></textarea>

              <div class="flex-between flex-wrap">
                <label class="flex-row text-xs text-muted" style="cursor:pointer;">
                  <input type="checkbox" class="checkbox-ctrl" checked id="review-attach-context" />
                  <span>自动附加当前试测对话上下文 + 报告 ${escapeHtml(active.reportId)} + 历史基线 ${escapeHtml(active.baselineReportId)}</span>
                </label>
                <div class="flex-row">
                  <button type="button" class="btn btn-danger-soft" data-submit-review-issue="${active.id}">
                    ${icon('bug', 14)} 发现问题 · 交由 Agent 自动修复
                  </button>
                  ${active.stage === 'awaiting_review' ? `
                    <button type="button" class="btn btn-primary" data-approve-pipeline="${active.id}">
                      ${icon('check', 14)} 确认通过并归档报告
                    </button>
                  ` : ''}
                </div>
              </div>
            </div>
          </div>
        </div>
      `}
    </div>
  `;
}
