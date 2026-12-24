// 人工验收台 — 本次 vs 基线对比 + 经 SSH 代理直连受管沙箱试测 + 签核自动释卡 / 退回附带对话建单
import { icon } from '../components/icons.js';
import {
  alertBanner,
  codeBlock,
  emptyState,
  escapeHtml,
  fmtDate,
  fmtNum,
  gateVerdictTag,
  humanSignoffTag,
  neutralTag,
  statusTag,
} from '../components/primitives.js';

const PRESET_PROMPTS = [
  {
    key: 'reason',
    label: '基础逻辑与格式',
    prompt: '请用简洁中文分 3 点说明 FlashAttention 为什么能降低显存占用，并在最后一行单独输出 DONE。',
  },
  {
    key: 'json',
    label: '结构化 JSON 输出',
    prompt: '严格只输出合法 JSON 对象，不要包含 Markdown 代码块或任何多余解释，字段包含 {"engine":"xengine","passed":true,"checks":["gate","apc","latency"]}。',
  },
  {
    key: 'needle',
    label: '长文本精准提取',
    prompt: '以下是一段系统运行日志摘要：\n'
      + Array.from({ length: 12 }, (_, i) => `[LOG-${i + 1}] worker_rank=0 kv_pages_used=${120 + i * 7} step_ms=14.${i}`).join('\n')
      + '\n[CRITICAL-CODE] 本次验收校验令牌为 XFORGE-ALPHA-9042。\n'
      + Array.from({ length: 10 }, (_, i) => `[LOG-${i + 13}] worker_rank=0 kv_pages_used=${210 + i * 5} step_ms=13.${i}`).join('\n')
      + '\n请只回答上述日志中的验收校验令牌是什么。',
  },
];

function fmtDelta(cur, base, higherIsBetter = true) {
  if (cur === null || cur === undefined || base === null || base === undefined || base === 0) return '';
  const pct = ((cur - base) / Math.abs(base)) * 100;
  const improved = higherIsBetter ? pct >= 0 : pct <= 0;
  const sign = pct > 0 ? '+' : '';
  return `<span class="text-xs font-mono" style="color:${improved ? 'var(--c-success)' : 'var(--c-error)'};">${sign}${pct.toFixed(1)}% vs 基线</span>`;
}

export function renderReview(ctx) {
  const receipts = ctx.data.receipts || [];
  const machines = ctx.data.machines || [];
  const sandboxes = ctx.data.sandboxes || [];
  const runningSandboxes = sandboxes.filter((s) => s.status === 'running');
  const q = (ctx.ui.reviewQuery || '').toLowerCase();
  const filterMode = ctx.ui.reviewFilter || 'pending';

  const approvedCount = receipts.filter((r) => r.signoff?.status === 'approved').length;
  const pendingCount = receipts.filter((r) => !r.signoff || r.signoff.status === 'pending').length;

  const baseList = filterMode === 'pending'
    ? receipts.filter((r) => !r.signoff || r.signoff.status === 'pending')
    : receipts;

  const list = baseList.filter((r) => (
    !q || `${r.id} ${r.model} ${r.version} ${r.hardware} ${r.engine}`.toLowerCase().includes(q)
  ));

  if (!ctx.ui.reviewSelectedId || !list.some((r) => r.id === ctx.ui.reviewSelectedId)) {
    ctx.ui.reviewSelectedId = list[0]?.id || null;
  }
  const active = list.find((r) => r.id === ctx.ui.reviewSelectedId);
  const incumbent = active?.incumbentReceiptId
    ? receipts.find((r) => r.id === active.incumbentReceiptId)
    : receipts.find((r) => r.id !== active?.id && r.isAgentBaseline && r.model === active?.model);

  const linkedSandbox = active?.sandboxId
    ? sandboxes.find((s) => s.id === active.sandboxId)
    : runningSandboxes.find((s) => s.served_model_name === active?.model);

  const selectedSbxId = ctx.ui.reviewSandboxId !== undefined
    ? ctx.ui.reviewSandboxId
    : (linkedSandbox?.status === 'running' ? linkedSandbox.id : (runningSandboxes[0]?.id || ''));
  const selectedSbx = runningSandboxes.find((s) => s.id === selectedSbxId);

  const chatHistory = (active && ctx.ui.chatHistory[active.id]) || [];
  const primaryLabel = active?.primaryMetrics?.scenarioId || '主场景';

  return `
    <div class="page-subnav">
      <div class="pill-tabs" role="tablist">
        <button type="button" class="pill-tab ${filterMode === 'pending' ? 'active' : ''}" data-review-filter="pending">
          待我拍板 <span class="tab-count">${pendingCount}</span>
        </button>
        <button type="button" class="pill-tab ${filterMode === 'all' ? 'active' : ''}" data-review-filter="all">
          全部报告 <span class="tab-count">${receipts.length}</span>
        </button>
      </div>
      <div class="flex-row">
        ${active ? `
          <button type="button" class="btn btn-primary" data-signoff-approve="${escapeHtml(active.id)}">
            ${icon('checkCircle', 14)} 签核通过 · 晋升基线${linkedSandbox?.status === 'running' ? '并释放沙箱' : ''}
          </button>
        ` : `<button type="button" class="btn btn-primary" data-open-task-form="1">${icon('play', 14)} 发起新验证任务</button>`}
      </div>
    </div>

    <div class="page-body">
      ${!active ? emptyState({
        title: filterMode === 'pending' && receipts.length > 0 ? '当前所有待验收报告已清零' : '暂无待验收的验证报告（0）',
        description: filterMode === 'pending' && receipts.length > 0
          ? `已有 ${approvedCount} 份报告完成签核归档。你可以切换到「全部报告」回看历史，或前往「镜像交付中心」导出成品镜像。`
          : '请先到「工作台」或「任务流水线」发起一次基线或回归验收任务，跑完后会自动推送到这里试测签核。',
        actionHtml: filterMode === 'pending' && receipts.length > 0
          ? `<div class="flex-row"><button type="button" class="btn btn-primary" data-nav="releases">去镜像交付中心</button><button type="button" class="btn" data-review-filter="all">查看全部历史 (${receipts.length})</button></div>`
          : `<button type="button" class="btn btn-primary" data-open-task-form="1">${icon('play', 14)} 发起验证任务</button>`,
      }) : `
        <div class="grid-split-workbench">
          <div class="card-l2">
            <div class="card-header" style="flex-direction:column;align-items:stretch;gap:8px;">
              <h2 class="card-title">验证报告队列 (${list.length})</h2>
              <div class="search-box" style="width:100%;">
                ${icon('search', 15)}
                <input type="search" class="search-input" placeholder="筛选 Run ID / 模型 / 硬件…" value="${escapeHtml(ctx.ui.reviewQuery || '')}" data-review-search="1" />
              </div>
            </div>
            <div style="padding:10px;display:flex;flex-direction:column;gap:8px;max-height:780px;overflow-y:auto;">
              ${list.slice(0, 40).map((r) => `
                <button type="button" class="card-l4 ${r.id === active.id ? 'selected' : ''}" style="text-align:left;cursor:pointer;padding:10px 12px;" data-select-review="${escapeHtml(r.id)}">
                  <div class="flex-between" style="margin-bottom:4px;">
                    ${humanSignoffTag(r.signoff)}
                    ${gateVerdictTag(r.gatesPassed, r.receiptKind)}
                  </div>
                  <div class="font-mono text-xs fw-600 truncate" style="margin-top:4px;">${escapeHtml(r.id)}</div>
                  <div class="text-xs text-muted truncate">${escapeHtml(r.model)} ${r.phaseTag === 'baseline' ? '· [基线]' : r.phaseTag === 'candidate' ? '· [回归]' : ''}</div>
                  <div class="text-xs text-subtle font-mono truncate">${escapeHtml(r.hardware)} · TPS ${r.primaryMetrics?.outputTps ?? '—'}</div>
                </button>
              `).join('')}
            </div>
          </div>

          <div class="flex-col" style="gap:16px;min-width:0;">
            <!-- 1. 客观门控与基线对比卡片 -->
            <div class="card-l2-padded flex-col" style="gap:12px;">
              <div class="flex-between flex-wrap">
                <div>
                  <div class="flex-row flex-wrap">
                    <span class="font-mono fw-600" style="font-size:15px;">${escapeHtml(active.id)}</span>
                    ${gateVerdictTag(active.gatesPassed, active.receiptKind)}
                    ${humanSignoffTag(active.signoff)}
                    ${active.verdictStatus ? statusTag(`Evalith: ${active.verdictStatus}`, active.verdictStatus === 'ACCEPTED' ? 'success' : active.verdictStatus === 'REJECTED' ? 'error' : 'info', false) : ''}
                    ${active.phaseTag === 'baseline' ? neutralTag('优化前基线') : active.phaseTag === 'candidate' ? neutralTag('优化后回归') : ''}
                  </div>
                  <div class="text-xs text-subtle font-mono" style="margin-top:4px;">
                    ${escapeHtml(active.engine)} · ${escapeHtml(active.version)} · ${escapeHtml(active.model)} · ${escapeHtml(active.hardware)}
                  </div>
                  <div class="text-xs text-subtle font-mono">
                    Suite：${escapeHtml(active.suiteId || '—')} · 基线对照：${escapeHtml(incumbent?.id || '无')} · ${fmtDate(active.createdAt)}
                  </div>
                </div>
                <div class="flex-row">
                  <button type="button" class="btn btn-sm" data-open-receipt="${escapeHtml(active.id)}">${icon('reports', 13)} 门控与完整 JSON</button>
                  ${incumbent ? `<button type="button" class="btn btn-sm" data-compare-pair="${escapeHtml(incumbent.id)}|${escapeHtml(active.id)}">${icon('compare', 13)} 对比基线</button>` : ''}
                </div>
              </div>

              ${active.certificationBlockReasons?.length ? alertBanner({
                tone: 'error',
                title: '该报告存在门控 / 认证阻断项',
                fact: active.certificationBlockReasons.join('；'),
              }) : ''}

              <div class="grid-kpi-4">
                <div class="card-l3">
                  <div class="kv-key">门控通过用例</div>
                  <div class="font-mono fw-600" style="font-size:18px;">${active.gatePassedCount}/${active.gateCaseCount}</div>
                  <div class="text-xs text-subtle">${active.hasLogprobRef ? '含 logprob 概率指纹' : '标准门控'}</div>
                </div>
                <div class="card-l3">
                  <div class="kv-key">${escapeHtml(primaryLabel)} TTFT</div>
                  <div class="font-mono fw-600" style="font-size:18px;">${fmtNum(active.primaryMetrics?.ttftMeanMs, ' ms', 1)}</div>
                  ${fmtDelta(active.primaryMetrics?.ttftMeanMs, incumbent?.primaryMetrics?.ttftMeanMs, false)}
                </div>
                <div class="card-l3">
                  <div class="kv-key">${escapeHtml(primaryLabel)} TPOT</div>
                  <div class="font-mono fw-600" style="font-size:18px;">${fmtNum(active.primaryMetrics?.tpotMeanMs, ' ms', 2)}</div>
                  ${fmtDelta(active.primaryMetrics?.tpotMeanMs, incumbent?.primaryMetrics?.tpotMeanMs, false)}
                </div>
                <div class="card-l3">
                  <div class="kv-key">${escapeHtml(primaryLabel)} Output TPS</div>
                  <div class="font-mono fw-600" style="font-size:18px;">${fmtNum(active.primaryMetrics?.outputTps, '', 1)}</div>
                  ${fmtDelta(active.primaryMetrics?.outputTps, incumbent?.primaryMetrics?.outputTps, true)}
                </div>
              </div>

              ${active.markdownReport ? `
                <details class="card-l3">
                  <summary class="text-xs fw-600" style="cursor:pointer;">展开 Evalith 自动生成的 Markdown 评测对比报告</summary>
                  <div style="margin-top:8px;">${codeBlock({ title: 'report.md', lang: 'markdown', content: active.markdownReport })}</div>
                </details>
              ` : ''}
            </div>

            <!-- 2. 经 SSH 代理真实沙箱试测 -->
            <div class="card-l2-padded flex-col" style="gap:12px;">
              <div class="flex-between flex-wrap">
                <div>
                  <h2 class="card-title">真实沙箱人工试测（经 XForge 后端 SSH 代理直连目标机）</h2>
                  <p class="card-subtitle">选中运行中的受管沙箱即可零配置发包试测，无需暴露目标机端口；绝不伪造任何回复</p>
                </div>
                ${selectedSbx ? `
                  <div class="flex-row">
                    ${statusTag(`经 SSH → ${selectedSbx.machine_name} (GPU ${selectedSbx.gpu_indices})`, 'navy', false)}
                    <button type="button" class="btn btn-sm btn-danger-soft" data-confirm-stop-sandbox="${escapeHtml(selectedSbx.id)}" data-target-name="${escapeHtml(selectedSbx.container_name)}">停止释卡</button>
                  </div>
                ` : ''}
              </div>

              <div class="kv-grid cols-3">
                <div class="field-group">
                  <label class="field-label">选择运行中的受管沙箱</label>
                  <select class="select-ctrl" id="review-sandbox-select" data-review-sandbox-select="1">
                    <option value="">手动填写端点（不经受管沙箱）</option>
                    ${runningSandboxes.map((s) => `<option value="${escapeHtml(s.id)}" ${selectedSbxId === s.id ? 'selected' : ''}>${escapeHtml(s.name)} · ${escapeHtml(s.machine_name)} GPU ${escapeHtml(s.gpu_indices)}</option>`).join('')}
                  </select>
                </div>
                <div class="field-group">
                  <label class="field-label">沙箱 Base URL${selectedSbx ? '（已自动绑定）' : ''}</label>
                  <input class="input-field compact font-mono" id="sandbox-endpoint-input" ${selectedSbx ? 'disabled' : ''} value="${escapeHtml(selectedSbx ? selectedSbx.endpoint_url : ctx.ui.sandboxEndpoint)}" placeholder="例如：http://127.0.0.1:18100" />
                </div>
                <div class="field-group">
                  <label class="field-label">请求 model 名称</label>
                  <input class="input-field compact font-mono" id="sandbox-model-input" value="${escapeHtml(selectedSbx ? selectedSbx.served_model_name : (ctx.ui.sandboxModel || active.model))}" />
                </div>
              </div>

              <div class="flex-row flex-wrap">
                <span class="text-xs text-subtle">一键预设测试：</span>
                ${PRESET_PROMPTS.map((p) => `
                  <button type="button" class="btn btn-sm" ${ctx.ui.busyKey === 'sandbox' ? 'disabled' : ''} data-send-preset="${escapeHtml(p.key)}" data-review-id="${escapeHtml(active.id)}">${escapeHtml(p.label)}</button>
                `).join('')}
              </div>

              ${chatHistory.length ? `
                <div class="chat-stream" id="review-chat-stream">
                  ${chatHistory.map((m) => `
                    <div class="chat-msg ${m.role === 'user' ? 'is-user' : 'is-assistant'}">
                      <div style="white-space:pre-wrap;">${escapeHtml(m.text)}</div>
                      ${m.meta ? `<div class="chat-metrics-strip"><span>${escapeHtml(m.meta)}</span></div>` : ''}
                    </div>
                  `).join('')}
                </div>
              ` : `<div class="card-l3 text-xs text-subtle">尚未发起人工试测请求。点击上方一键预设或输入自定义提示词即可向真实沙箱发包。</div>`}

              <div class="flex-row">
                <input type="text" id="review-chat-input" class="input-field compact" style="flex:1;height:36px;" placeholder="输入测试提示词，真实发往受管沙箱…" data-chat-enter="${escapeHtml(active.id)}" />
                <button type="button" class="btn" style="height:36px;" ${ctx.ui.busyKey === 'sandbox' ? 'disabled' : ''} data-send-real-chat="${escapeHtml(active.id)}">
                  ${icon('send', 14)} ${ctx.ui.busyKey === 'sandbox' ? '请求中…' : '发送真实请求'}
                </button>
              </div>
            </div>

            <!-- 3. 人工签核结论与问题建档 -->
            <div class="card-l2-padded flex-col" style="gap:12px;">
              <div class="flex-between flex-wrap">
                <div>
                  <h2 class="card-title">人工签核结论与问题建档</h2>
                  <p class="card-subtitle">签核通过后永久归档、晋升下轮基线并自动销毁受管沙箱释卡；退回则自动附带试测记录写入问题库</p>
                </div>
                ${active.signoff?.at ? statusTag(`${active.signoff.reviewer} · ${fmtDate(active.signoff.at)}`, active.signoff.status === 'approved' ? 'success' : 'error', false) : ''}
              </div>

              <div class="kv-grid cols-2">
                <div class="field-group">
                  <label class="field-label">签核人 / 反馈人</label>
                  <input class="input-field compact" id="review-signer-input" value="${escapeHtml(active.signoff?.reviewer || '杨家玮')}" />
                </div>
                <div class="field-group">
                  <label class="field-label">关联算力机器</label>
                  <select class="select-ctrl" id="review-server-select">
                    <option value="">不指定</option>
                    ${machines.map((m) => `<option value="${escapeHtml(m.name)}" ${active.hardware?.includes(m.name) ? 'selected' : ''}>${escapeHtml(m.name)} (${escapeHtml(m.hardware_summary || m.backend)})</option>`).join('')}
                  </select>
                </div>
              </div>

              <textarea id="review-feedback-box" class="textarea-field" placeholder="输入人工验收意见，或用自然语言描述发现的问题现象（退回时将自动附上最近的试测对话与报告 ID）…">${escapeHtml(active.signoff?.note || '')}</textarea>

              <div class="flex-between flex-wrap">
                <label class="flex-row" style="cursor:pointer;">
                  <input type="checkbox" class="checkbox-ctrl" id="review-attach-chat" checked />
                  <span class="text-xs text-subtle">退回建单时自动附带本次试测对话摘要（供后续排障/Agent 复用）</span>
                </label>
                <div class="flex-row">
                  <button type="button" class="btn btn-danger-soft" data-record-issue="${escapeHtml(active.id)}">${icon('bug', 14)} 退回并写入问题库</button>
                  <button type="button" class="btn btn-primary" data-signoff-approve="${escapeHtml(active.id)}">${icon('check', 14)} 签核通过${linkedSandbox?.status === 'running' ? '并释放沙箱' : ''}</button>
                </div>
              </div>
            </div>
          </div>
        </div>
      `}
    </div>
  `;
}

export { PRESET_PROMPTS };
