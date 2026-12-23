// Page 3: 人工验收台 — Real Receipts Sign-off + Real OpenAI-Compatible Endpoint Tester (Zero Fake Replies)
import { icon } from '../components/icons.js';
import {
  alertBanner,
  emptyState,
  escapeHtml,
  fmtDate,
  fmtNum,
  gateVerdictTag,
  humanSignoffTag,
  neutralTag,
  statusTag,
} from '../components/primitives.js';

export function renderReview(ctx) {
  const receipts = ctx.real.receipts;
  const signoffs = ctx.user.signoffs;
  const q = (ctx.ui.reviewQuery || '').toLowerCase();

  const list = receipts.filter((r) => {
    if (!q) return true;
    return `${r.id} ${r.model} ${r.version} ${r.hardware} ${r.engine}`.toLowerCase().includes(q);
  });

  if (!ctx.ui.reviewSelectedId || !receipts.some((r) => r.id === ctx.ui.reviewSelectedId)) {
    ctx.ui.reviewSelectedId = receipts[0]?.id || null;
  }
  const active = receipts.find((r) => r.id === ctx.ui.reviewSelectedId);
  const activeSignoff = active ? signoffs[active.id] : null;
  const chatHistory = (active && ctx.ui.chatHistory[active.id]) || [];

  const approvedCount = Object.values(signoffs).filter((s) => s.status === 'approved').length;
  const pendingCount = receipts.length - Object.keys(signoffs).length;

  return `
    <div class="page-subnav">
      <div class="flex-row flex-wrap">
        <span class="text-sm fw-600">人工测试确认与问题建档</span>
        ${statusTag(`待签核 ${pendingCount}`, 'warning')}
        ${statusTag(`本地已签核 ${approvedCount}`, 'success')}
      </div>
      <div class="flex-row">
        ${active ? `
          <button type="button" class="btn btn-primary" data-signoff-approve="${escapeHtml(active.id)}">
            ${icon('checkCircle', 14)} 签核通过并绑定为下轮基线
          </button>
        ` : ''}
      </div>
    </div>

    <div class="page-body">
      ${!active ? emptyState({
        title: '暂无可验收的真实 Receipt',
        description: '运行 Evalith 验证并导入 realData.json 后，报告将自动出现在此处供人工确认。',
      }) : `
        <div class="grid-split-workbench">
          <!-- 左侧：真实归档报告队列 -->
          <div class="card-l2">
            <div class="card-header" style="flex-direction:column;align-items:stretch;gap:8px;">
              <div class="flex-between">
                <h2 class="card-title">真实待验报告 (${list.length})</h2>
              </div>
              <div class="search-box" style="width:100%;">
                ${icon('search', 15)}
                <input type="search" class="search-input" placeholder="筛选 Run ID / 模型 / 硬件…" value="${escapeHtml(ctx.ui.reviewQuery || '')}" data-review-search="1" />
              </div>
            </div>
            <div style="padding:10px;display:flex;flex-direction:column;gap:8px;max-height:720px;overflow-y:auto;">
              ${list.slice(0, 30).map((r) => {
                const isSel = r.id === active.id;
                return `
                  <button type="button" class="card-l4 ${isSel ? 'selected' : ''}" style="text-align:left;cursor:pointer;padding:10px 12px;" data-select-review="${escapeHtml(r.id)}">
                    <div class="flex-between" style="margin-bottom:4px;">
                      ${humanSignoffTag(signoffs[r.id])}
                      ${gateVerdictTag(r.gatesPassed, r.receiptKind)}
                    </div>
                    <div class="font-mono text-xs fw-600 truncate" style="margin-top:4px;">${escapeHtml(r.id)}</div>
                    <div class="text-xs text-muted truncate" title="${escapeHtml(r.model)}">${escapeHtml(r.model)}</div>
                    <div class="text-xs text-subtle font-mono truncate">${escapeHtml(r.hardware)} · TPS ${r.primaryMetrics?.outputTps ?? '—'}</div>
                  </button>
                `;
              }).join('')}
            </div>
          </div>

          <!-- 右侧：真实报告详情 + 真实 HTTP 端点试测 + 签核/建档 -->
          <div class="flex-col" style="gap:16px;min-width:0;">
            <div class="card-l2-padded flex-col" style="gap:12px;">
              <div class="flex-between flex-wrap">
                <div>
                  <div class="flex-row flex-wrap">
                    <span class="font-mono fw-600" style="font-size:15px;">${escapeHtml(active.id)}</span>
                    ${gateVerdictTag(active.gatesPassed, active.receiptKind)}
                    ${humanSignoffTag(activeSignoff)}
                  </div>
                  <div class="text-xs text-subtle font-mono" style="margin-top:4px;">
                    ${escapeHtml(active.engine)} · ${escapeHtml(active.version)} · ${escapeHtml(active.model)} · ${escapeHtml(active.hardware)}
                  </div>
                  <div class="text-xs text-subtle font-mono">源文件：${escapeHtml(active.sourceFile)} · 生成于 ${fmtDate(active.createdAt)}</div>
                </div>
                <button type="button" class="btn btn-sm" data-open-receipt="${escapeHtml(active.id)}">${icon('reports', 13)} 查看完整门控与 JSON</button>
              </div>

              ${active.certificationBlockReasons?.length ? alertBanner({
                tone: 'error',
                title: '该报告包含认证 / 门控阻断项（来自原始 Receipt）',
                fact: active.certificationBlockReasons.join('；'),
              }) : ''}

              <div class="grid-kpi-4">
                <div class="card-l3">
                  <div class="kv-key">门控用例通过</div>
                  <div class="font-mono fw-600" style="font-size:18px;">${active.gatePassedCount}/${active.gateCaseCount}</div>
                </div>
                <div class="card-l3">
                  <div class="kv-key">B1 TTFT Mean</div>
                  <div class="font-mono fw-600" style="font-size:18px;">${fmtNum(active.primaryMetrics?.ttftMeanMs, ' ms', 1)}</div>
                </div>
                <div class="card-l3">
                  <div class="kv-key">B1 TPOT Mean</div>
                  <div class="font-mono fw-600" style="font-size:18px;">${fmtNum(active.primaryMetrics?.tpotMeanMs, ' ms', 2)}</div>
                </div>
                <div class="card-l3">
                  <div class="kv-key">B1 Output TPS</div>
                  <div class="font-mono fw-600" style="font-size:18px;">${fmtNum(active.primaryMetrics?.outputTps, '', 1)}</div>
                </div>
              </div>
            </div>

            <!-- 真实 HTTP 沙箱试测（零假回复，直连用户填写的 OpenAI 兼容地址） -->
            <div class="card-l2-padded flex-col" style="gap:12px;">
              <div>
                <h2 class="card-title">真实 OpenAI 兼容沙箱试测（不伪造任何回复）</h2>
                <p class="card-subtitle">填写当前实际运行中的 XEngine / vLLM 地址，浏览器将直接向 <code>/v1/chat/completions</code> 发起真实请求并统计实际耗时</p>
              </div>
              <div class="kv-grid cols-2">
                <div class="field-group">
                  <label class="field-label">沙箱 Base URL</label>
                  <input class="input-field compact font-mono" id="sandbox-endpoint-input" value="${escapeHtml(ctx.user.sandboxEndpoint)}" placeholder="例如：http://192.168.1.200:8000/v1" />
                </div>
                <div class="field-group">
                  <label class="field-label">请求 model 名称</label>
                  <input class="input-field compact font-mono" id="sandbox-model-input" value="${escapeHtml(ctx.user.sandboxModel || active.model)}" placeholder="例如：mimo-v2.6-distill-qwen-9b" />
                </div>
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
              ` : `
                <div class="card-l3 text-xs text-subtle">
                  尚未发起实测请求。填写上方真实运行中的端点 URL 后发送提示词；若未启动沙箱或跨域受限，将直接报错提示，不会生成模拟回复。
                </div>
              `}

              <div class="flex-row">
                <input type="text" id="review-chat-input" class="input-field compact" style="flex:1;height:36px;" placeholder="输入测试提示词，向真实端点发起 /v1/chat/completions…" data-chat-enter="${escapeHtml(active.id)}" />
                <button type="button" class="btn" style="height:36px;" data-send-real-chat="${escapeHtml(active.id)}">${icon('send', 14)} 发送真实请求</button>
              </div>
            </div>

            <!-- 人工签核结论 & 问题建档 -->
            <div class="card-l2-padded flex-col" style="gap:12px;">
              <div class="flex-between flex-wrap">
                <div>
                  <h2 class="card-title">人工签核与问题建档（遵循 issues/TEMPLATE.md）</h2>
                  <p class="card-subtitle">签核状态保存在本地浏览器；提交问题可同步导出为标准 Markdown 放入仓库 <code>issues/</code> 目录供 Agent 消费</p>
                </div>
                ${activeSignoff ? statusTag(`${activeSignoff.reviewer} · ${activeSignoff.at}`, activeSignoff.status === 'approved' ? 'success' : 'error', false) : ''}
              </div>

              <div class="kv-grid cols-2">
                <div class="field-group">
                  <label class="field-label">签核人 / 反馈人</label>
                  <input class="input-field compact" id="review-signer-input" value="${escapeHtml(activeSignoff?.reviewer || '杨家玮')}" />
                </div>
                <div class="field-group">
                  <label class="field-label">关联服务器（来自 devices/README.md）</label>
                  <select class="select-ctrl" id="review-server-select">
                    <option value="">不指定</option>
                    ${ctx.real.devices.map((dev) => `<option value="${escapeHtml(dev.name)}">${escapeHtml(dev.name)} (${escapeHtml(dev.hardware)})</option>`).join('')}
                  </select>
                </div>
              </div>

              <textarea id="review-feedback-box" class="textarea-field" placeholder="填写人工验收备注，或描述遇到的问题现象（点击右侧按钮生成标准化问题记录并可导出 .md 文件）…">${escapeHtml(activeSignoff?.note || '')}</textarea>

              <div class="flex-between flex-wrap">
                <span class="text-xs text-subtle">当前为前端本地存储；接入后端后将写入数据库并自动触发 Agent 优化流程</span>
                <div class="flex-row">
                  <button type="button" class="btn btn-danger-soft" data-record-issue="${escapeHtml(active.id)}">
                    ${icon('bug', 14)} 退回并记录问题 (.md)
                  </button>
                  <button type="button" class="btn btn-primary" data-signoff-approve="${escapeHtml(active.id)}">
                    ${icon('check', 14)} 确认通过并绑定基线
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      `}
    </div>
  `;
}
