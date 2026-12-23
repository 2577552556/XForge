// 人工验收台 — Real SQLite Sign-off + Server-Proxied Real Sandbox Chat + Issue Creation
import { icon } from '../components/icons.js';
import {
  alertBanner,
  emptyState,
  escapeHtml,
  fmtDate,
  fmtNum,
  gateVerdictTag,
  humanSignoffTag,
  statusTag,
} from '../components/primitives.js';

export function renderReview(ctx) {
  const receipts = ctx.data.receipts;
  const machines = ctx.data.machines;
  const q = (ctx.ui.reviewQuery || '').toLowerCase();

  const list = receipts.filter((r) => (
    !q || `${r.id} ${r.model} ${r.version} ${r.hardware} ${r.engine}`.toLowerCase().includes(q)
  ));

  if (!ctx.ui.reviewSelectedId || !receipts.some((r) => r.id === ctx.ui.reviewSelectedId)) {
    ctx.ui.reviewSelectedId = receipts[0]?.id || null;
  }
  const active = receipts.find((r) => r.id === ctx.ui.reviewSelectedId);
  const chatHistory = (active && ctx.ui.chatHistory[active.id]) || [];

  const approvedCount = receipts.filter((r) => r.signoff?.status === 'approved').length;
  const pendingCount = receipts.filter((r) => !r.signoff || r.signoff.status === 'pending').length;

  return `
    <div class="page-subnav">
      <div class="flex-row flex-wrap">
        <span class="text-sm fw-600">人工测试确认与问题建档（SQLite 持久化）</span>
        ${statusTag(`待签核 ${pendingCount}`, 'warning')}
        ${statusTag(`已签核 ${approvedCount}`, 'success')}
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
        title: '暂无可验收的验证报告',
        description: '请在「验证报告库」导入真实 Evalith ReceiptV1 JSON 后进行人工确认。',
      }) : `
        <div class="grid-split-workbench">
          <div class="card-l2">
            <div class="card-header" style="flex-direction:column;align-items:stretch;gap:8px;">
              <h2 class="card-title">归档待验报告 (${list.length})</h2>
              <div class="search-box" style="width:100%;">
                ${icon('search', 15)}
                <input type="search" class="search-input" placeholder="筛选 Run ID / 模型 / 硬件…" value="${escapeHtml(ctx.ui.reviewQuery || '')}" data-review-search="1" />
              </div>
            </div>
            <div style="padding:10px;display:flex;flex-direction:column;gap:8px;max-height:720px;overflow-y:auto;">
              ${list.slice(0, 35).map((r) => `
                <button type="button" class="card-l4 ${r.id === active.id ? 'selected' : ''}" style="text-align:left;cursor:pointer;padding:10px 12px;" data-select-review="${escapeHtml(r.id)}">
                  <div class="flex-between" style="margin-bottom:4px;">
                    ${humanSignoffTag(r.signoff)}
                    ${gateVerdictTag(r.gatesPassed, r.receiptKind)}
                  </div>
                  <div class="font-mono text-xs fw-600 truncate" style="margin-top:4px;">${escapeHtml(r.id)}</div>
                  <div class="text-xs text-muted truncate">${escapeHtml(r.model)}</div>
                  <div class="text-xs text-subtle font-mono truncate">${escapeHtml(r.hardware)} · TPS ${r.primaryMetrics?.outputTps ?? '—'}</div>
                </button>
              `).join('')}
            </div>
          </div>

          <div class="flex-col" style="gap:16px;min-width:0;">
            <div class="card-l2-padded flex-col" style="gap:12px;">
              <div class="flex-between flex-wrap">
                <div>
                  <div class="flex-row flex-wrap">
                    <span class="font-mono fw-600" style="font-size:15px;">${escapeHtml(active.id)}</span>
                    ${gateVerdictTag(active.gatesPassed, active.receiptKind)}
                    ${humanSignoffTag(active.signoff)}
                  </div>
                  <div class="text-xs text-subtle font-mono" style="margin-top:4px;">
                    ${escapeHtml(active.engine)} · ${escapeHtml(active.version)} · ${escapeHtml(active.model)} · ${escapeHtml(active.hardware)}
                  </div>
                  <div class="text-xs text-subtle font-mono">源文件：${escapeHtml(active.sourceFile)} · ${fmtDate(active.createdAt)}</div>
                </div>
                <button type="button" class="btn btn-sm" data-open-receipt="${escapeHtml(active.id)}">${icon('reports', 13)} 查看门控与 JSON</button>
              </div>

              ${active.certificationBlockReasons?.length ? alertBanner({
                tone: 'error',
                title: '该报告存在门控 / 认证阻断项',
                fact: active.certificationBlockReasons.join('；'),
              }) : ''}

              <div class="grid-kpi-4">
                <div class="card-l3"><div class="kv-key">门控通过用例</div><div class="font-mono fw-600" style="font-size:18px;">${active.gatePassedCount}/${active.gateCaseCount}</div></div>
                <div class="card-l3"><div class="kv-key">B1 TTFT Mean</div><div class="font-mono fw-600" style="font-size:18px;">${fmtNum(active.primaryMetrics?.ttftMeanMs, ' ms', 1)}</div></div>
                <div class="card-l3"><div class="kv-key">B1 TPOT Mean</div><div class="font-mono fw-600" style="font-size:18px;">${fmtNum(active.primaryMetrics?.tpotMeanMs, ' ms', 2)}</div></div>
                <div class="card-l3"><div class="kv-key">B1 Output TPS</div><div class="font-mono fw-600" style="font-size:18px;">${fmtNum(active.primaryMetrics?.outputTps, '', 1)}</div></div>
              </div>
            </div>

            <!-- 服务端代理真实沙箱试测（无 CORS 问题，零假回复） -->
            <div class="card-l2-padded flex-col" style="gap:12px;">
              <div>
                <h2 class="card-title">真实沙箱试测（经 XForge 后端代理直连 /v1/chat/completions）</h2>
                <p class="card-subtitle">填写实际运行中的 XEngine / vLLM 端点 URL，由后端直连发包并返回真实响应与耗时，绝不伪造回复</p>
              </div>
              <div class="kv-grid cols-2">
                <div class="field-group">
                  <label class="field-label">沙箱 Base URL</label>
                  <input class="input-field compact font-mono" id="sandbox-endpoint-input" value="${escapeHtml(ctx.ui.sandboxEndpoint)}" placeholder="例如：http://127.0.0.1:8000/v1" />
                </div>
                <div class="field-group">
                  <label class="field-label">请求 model 名称</label>
                  <input class="input-field compact font-mono" id="sandbox-model-input" value="${escapeHtml(ctx.ui.sandboxModel || active.model)}" />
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
              ` : `<div class="card-l3 text-xs text-subtle">尚未发起试测请求。输入真实运行中的沙箱地址并发送问题即可实测。</div>`}

              <div class="flex-row">
                <input type="text" id="review-chat-input" class="input-field compact" style="flex:1;height:36px;" placeholder="输入测试提示词，发往真实端点…" data-chat-enter="${escapeHtml(active.id)}" />
                <button type="button" class="btn" style="height:36px;" ${ctx.ui.busyKey === 'sandbox' ? 'disabled' : ''} data-send-real-chat="${escapeHtml(active.id)}">
                  ${icon('send', 14)} ${ctx.ui.busyKey === 'sandbox' ? '请求中…' : '发送真实请求'}
                </button>
              </div>
            </div>

            <!-- 人工签核与问题建档（落库 SQLite） -->
            <div class="card-l2-padded flex-col" style="gap:12px;">
              <div class="flex-between flex-wrap">
                <div>
                  <h2 class="card-title">人工签核结论与问题建档</h2>
                  <p class="card-subtitle">结果实时写入后端 SQLite，所有成员同步可见；退回时自动创建问题单供后续 Agent 闭环消费</p>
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
                    ${machines.map((m) => `<option value="${escapeHtml(m.name)}">${escapeHtml(m.name)} (${escapeHtml(m.hardware_summary || m.backend)})</option>`).join('')}
                  </select>
                </div>
              </div>

              <textarea id="review-feedback-box" class="textarea-field" placeholder="输入人工测试验收备注，或描述遇到的问题现象（退回将自动生成问题单存入数据库）…">${escapeHtml(active.signoff?.note || '')}</textarea>

              <div class="flex-between flex-wrap">
                <span class="text-xs text-subtle">签核通过时默认勾选为同硬件×模型下一轮基线参考</span>
                <div class="flex-row">
                  <button type="button" class="btn btn-danger-soft" data-record-issue="${escapeHtml(active.id)}">${icon('bug', 14)} 退回并写入问题库</button>
                  <button type="button" class="btn btn-primary" data-signoff-approve="${escapeHtml(active.id)}">${icon('check', 14)} 确认通过并绑定基线</button>
                </div>
              </div>
            </div>
          </div>
        </div>
      `}
    </div>
  `;
}
