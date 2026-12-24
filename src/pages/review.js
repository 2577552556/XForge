// 人工验收台 — 四维对标（初始基线 vs 竞品/测试报告 vs 本轮候选 vs 硬件物理极限）+ SLO 核验 + SSH 代理直连沙箱试测 + 签核/续优化闭环
import { icon } from '../components/icons.js';
import {
  codeBlock,
  emptyState,
  escapeHtml,
  fmtDate,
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
  return `<span class="text-xs font-mono" style="color:${improved ? 'var(--c-success)' : 'var(--c-error)'};">${sign}${pct.toFixed(1)}%</span>`;
}

export function renderReview(ctx) {
  const receipts = ctx.data.receipts || [];
  const machines = ctx.data.machines || [];
  const sandboxes = ctx.data.sandboxes || [];
  const campaigns = ctx.data.campaigns || [];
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
  const linkedCamp = active?.campaignId
    ? campaigns.find((c) => c.id === active.campaignId)
    : campaigns.find((c) => c.baseline_receipt_id === active?.id || c.best_receipt_id === active?.id || (c.rounds || []).some((rd) => rd.receipt_id === active?.id));
  const linkedRound = linkedCamp ? (linkedCamp.rounds || []).find((rd) => rd.id === active?.roundId || rd.receipt_id === active?.id) : null;

  const incumbent = active?.incumbentReceiptId
    ? receipts.find((r) => r.id === active.incumbentReceiptId)
    : (linkedCamp?.baseline_receipt_id && linkedCamp.baseline_receipt_id !== active?.id
      ? receipts.find((r) => r.id === linkedCamp.baseline_receipt_id)
      : receipts.find((r) => r.id !== active?.id && r.isAgentBaseline && r.model === active?.model));

  const linkedSandbox = active?.sandboxId
    ? sandboxes.find((s) => s.id === active.sandboxId)
    : runningSandboxes.find((s) => s.served_model_name === active?.model);

  const selectedSbxId = ctx.ui.reviewSandboxId !== undefined
    ? ctx.ui.reviewSandboxId
    : (linkedSandbox?.status === 'running' ? linkedSandbox.id : (runningSandboxes[0]?.id || ''));
  const selectedSbx = runningSandboxes.find((s) => s.id === selectedSbxId);

  const chatHistory = (active && ctx.ui.chatHistory[active.id]) || [];
  const rf = linkedCamp?.roofline || {};
  const dec = rf.decodeRoofline || {};
  const pre = rf.prefillRoofline || {};
  const competitors = linkedCamp?.competitor_baselines || [];
  const primaryComp = competitors[0] || null;

  const curPm = active?.primaryMetrics || {};
  const incPm = incumbent?.primaryMetrics || {};

  // Build SLO compliance checks for this specific candidate receipt
  const sloItems = [];
  if (active) {
    sloItems.push({
      label: 'Evalith 正确性门控 (Fail-Stop)',
      target: '100% 通过',
      actual: active.gatesPassed === true ? `${active.gatePassedCount}/${active.gateCaseCount} 通过` : active.gatesPassed === false ? `${active.gatePassedCount}/${active.gateCaseCount} 失败` : '待检',
      passed: active.gatesPassed,
    });
    if (linkedCamp?.slo_ttft_ms) {
      const ok = curPm.ttftP50Ms != null ? curPm.ttftP50Ms <= linkedCamp.slo_ttft_ms : null;
      sloItems.push({ label: 'TTFT P50 红线', target: `≤ ${linkedCamp.slo_ttft_ms} ms`, actual: curPm.ttftP50Ms != null ? `${curPm.ttftP50Ms} ms` : '—', passed: ok });
    }
    if (linkedCamp?.slo_tpot_ms) {
      const ok = curPm.tpotP50Ms != null ? curPm.tpotP50Ms <= linkedCamp.slo_tpot_ms : null;
      sloItems.push({ label: 'TPOT P50 红线', target: `≤ ${linkedCamp.slo_tpot_ms} ms`, actual: curPm.tpotP50Ms != null ? `${curPm.tpotP50Ms} ms` : '—', passed: ok });
    }
    if (linkedCamp?.slo_throughput_tps) {
      const ok = curPm.throughputTps != null ? curPm.throughputTps >= linkedCamp.slo_throughput_tps : null;
      sloItems.push({ label: '吞吐红线', target: `≥ ${linkedCamp.slo_throughput_tps} tok/s`, actual: curPm.throughputTps != null ? `${curPm.throughputTps} tok/s` : '—', passed: ok });
    }
    if (linkedCamp?.external_cache_type && linkedCamp.external_cache_type !== 'none') {
      sloItems.push({ label: '外置 KV Cache 池', target: linkedCamp.external_cache_path || linkedCamp.external_cache_type, actual: '已按任务书注入', passed: true });
    }
  }

  return `
    <div class="page-subnav">
      <div class="pill-tabs" role="tablist">
        <button type="button" class="pill-tab ${filterMode === 'pending' ? 'active' : ''}" data-review-filter="pending">
          待验收 <span class="tab-count">${pendingCount}</span>
        </button>
        <button type="button" class="pill-tab ${filterMode === 'all' ? 'active' : ''}" data-review-filter="all">
          全部验证报告 <span class="tab-count">${receipts.length}</span>
        </button>
      </div>
      <div class="flex-row">
        ${linkedCamp ? `<button type="button" class="btn" data-select-campaign="${escapeHtml(linkedCamp.id)}" data-nav="tasks">回到所属项目</button>` : ''}
        ${active ? `
          <button type="button" class="btn btn-primary" data-signoff-approve="${escapeHtml(active.id)}">
            ${icon('checkCircle', 14)} 签核通过 · 晋升基线${linkedSandbox?.status === 'running' ? '并释放沙箱' : ''}
          </button>
        ` : `<button type="button" class="btn btn-primary" data-nav="tasks">${icon('play', 14)} 前往优化项目发起验证</button>`}
      </div>
    </div>

    <div class="page-body">
      ${!active ? emptyState({
        title: filterMode === 'pending' && receipts.length > 0 ? '当前所有待验收报告已清零' : '暂无待验收的验证报告（0）',
        description: filterMode === 'pending' && receipts.length > 0
          ? `已有 ${approvedCount} 份报告完成签核归档。你可以切换到「全部验证报告」回看历史，去「镜像交付中心」导出交付包/Git Bundle，或在优化项目中开启下一轮迭代。`
          : '请先在「优化项目」中完成「校验与首次基线」或「正式回归验收」，达标后会自动保留沙箱并推送到这里试测签核。',
        actionHtml: filterMode === 'pending' && receipts.length > 0
          ? `<div class="flex-row" style="justify-content:center;gap:8px;"><button type="button" class="btn btn-primary" data-nav="releases">去交付中心</button><button type="button" class="btn" data-review-filter="all">查看全部 (${receipts.length})</button></div>`
          : `<button type="button" class="btn btn-primary" data-nav="tasks">${icon('play', 14)} 前往优化项目</button>`,
      }) : `
        <div class="grid-split-workbench">
          <!-- 左栏：验证报告队列 -->
          <div class="card-l2">
            <div class="card-header" style="flex-direction:column;align-items:stretch;gap:8px;">
              <h2 class="card-title">验证报告队列 (${list.length})</h2>
              <div class="search-box" style="width:100%;">
                ${icon('search', 15)}
                <input type="search" class="search-input" placeholder="筛选 Run ID / 模型 / 硬件…" value="${escapeHtml(ctx.ui.reviewQuery || '')}" data-review-search="1" />
              </div>
            </div>
            <div style="max-height:74vh;overflow:auto;">
              ${list.map((r) => {
                const isAct = r.id === active.id;
                const rCamp = r.campaignId ? campaigns.find((c) => c.id === r.campaignId) : null;
                return `
                  <div data-select-review="${escapeHtml(r.id)}" style="padding:12px 14px;border-bottom:1px solid var(--c-border);cursor:pointer;background:${isAct ? 'rgba(37,99,235,0.06)' : 'transparent'};border-left:3px solid ${isAct ? 'var(--c-accent)' : 'transparent'};">
                    <div class="flex-between" style="gap:6px;">
                      <span class="font-mono text-xs" style="font-weight:700;">${escapeHtml(r.id)}</span>
                      ${humanSignoffTag(r.signoff?.status)}
                    </div>
                    <div style="font-size:13px;font-weight:600;margin-top:4px;">${escapeHtml(r.model || '—')}</div>
                    <div class="text-xs text-muted" style="margin-top:2px;">${escapeHtml(r.version || '')} · ${escapeHtml(r.hardware || '')}</div>
                    <div class="flex-row" style="gap:6px;margin-top:6px;flex-wrap:wrap;">
                      ${gateVerdictTag(r.gatesPassed, r.gatePassedCount, r.gateCaseCount)}
                      ${r.phaseTag ? neutralTag(r.phaseTag) : ''}
                      ${rCamp ? neutralTag(rCamp.name.slice(0, 14)) : ''}
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          </div>

          <!-- 右栏：四维对标 + SLO 红线 + 受管沙箱直连实测 + 签核闭环 -->
          <div style="display:flex;flex-direction:column;gap:14px;">
            <!-- 1. 验收概览与 SLO 红线核验 -->
            <div class="card-l2">
              <div class="card-header" style="flex-wrap:wrap;gap:8px;">
                <div>
                  <div class="flex-row" style="gap:8px;flex-wrap:wrap;">
                    <h2 class="card-title">${escapeHtml(active.model)} · ${escapeHtml(active.version)}</h2>
                    ${gateVerdictTag(active.gatesPassed, active.gatePassedCount, active.gateCaseCount)}
                    ${humanSignoffTag(active.signoff?.status)}
                    ${linkedRound ? neutralTag(`第 ${linkedRound.round_no} 轮 · ${linkedRound.ladder_level}`) : ''}
                  </div>
                  <div class="card-subtitle" style="margin-top:4px;">
                    Run ID：<span class="font-mono">${escapeHtml(active.id)}</span> · 硬件：${escapeHtml(active.hardware)} (TP=${active.tpSize || 1}) · 生成于 ${fmtDate(active.createdAt)}
                  </div>
                </div>
                <div class="flex-row" style="gap:6px;">
                  <button type="button" class="btn btn-sm" data-open-receipt="${escapeHtml(active.id)}">查看完整 Receipt</button>
                  ${linkedSandbox?.status === 'running' ? `<button type="button" class="btn btn-sm" style="color:var(--c-error);" data-confirm-stop-sandbox="${escapeHtml(linkedSandbox.id)}">释放沙箱</button>` : ''}
                </div>
              </div>
              <div class="card-body">
                <!-- SLO 红线核验条 -->
                <div class="flex-row" style="gap:8px;flex-wrap:wrap;margin-bottom:12px;">
                  ${sloItems.map((si) => statusTag(
                    `${si.label}：${si.actual} (${si.target})`,
                    si.passed === true ? 'success' : si.passed === false ? 'error' : 'neutral',
                    false,
                  )).join('')}
                </div>

                <!-- 四维核心指标横向对标 -->
                <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;">
                  <div style="padding:10px 12px;border:1px solid var(--c-border);border-radius:var(--r-md);background:var(--c-surface-2);">
                    <div class="text-xs text-muted">TTFT P50（越低越好）</div>
                    <div class="font-mono" style="font-size:18px;font-weight:700;margin-top:4px;">
                      ${curPm.ttftP50Ms != null ? `${curPm.ttftP50Ms} ms` : '—'}
                      ${fmtDelta(curPm.ttftP50Ms, incPm.ttftP50Ms, false)}
                    </div>
                    <div class="text-xs text-subtle" style="margin-top:4px;">
                      基线 ${incPm.ttftP50Ms ?? '—'}ms · 竞品 ${primaryComp?.ttft_ms ?? '—'}ms · 极限 ${pre.practicalTtftMs ?? '—'}ms
                    </div>
                  </div>
                  <div style="padding:10px 12px;border:1px solid var(--c-border);border-radius:var(--r-md);background:var(--c-surface-2);">
                    <div class="text-xs text-muted">TPOT P50（越低越好）</div>
                    <div class="font-mono" style="font-size:18px;font-weight:700;margin-top:4px;">
                      ${curPm.tpotP50Ms != null ? `${curPm.tpotP50Ms} ms` : '—'}
                      ${fmtDelta(curPm.tpotP50Ms, incPm.tpotP50Ms, false)}
                    </div>
                    <div class="text-xs text-subtle" style="margin-top:4px;">
                      基线 ${incPm.tpotP50Ms ?? '—'}ms · 竞品 ${primaryComp?.tpot_ms ?? '—'}ms · 极限 ${dec.practicalTpotMs ?? '—'}ms (MBU ${dec.mbuPct ?? '—'}%)
                    </div>
                  </div>
                  <div style="padding:10px 12px;border:1px solid var(--c-border);border-radius:var(--r-md);background:var(--c-surface-2);">
                    <div class="text-xs text-muted">峰值吞吐（越高越好）</div>
                    <div class="font-mono" style="font-size:18px;font-weight:700;margin-top:4px;">
                      ${curPm.throughputTps != null ? `${curPm.throughputTps} tok/s` : '—'}
                      ${fmtDelta(curPm.throughputTps, incPm.throughputTps, true)}
                    </div>
                    <div class="text-xs text-subtle" style="margin-top:4px;">
                      基线 ${incPm.throughputTps ?? '—'} · 竞品 ${primaryComp?.throughput_tps ?? '—'} tok/s
                    </div>
                  </div>
                </div>

                ${active.markdownReport ? `
                  <details style="margin-top:12px;">
                    <summary class="text-xs" style="cursor:pointer;font-weight:600;color:var(--c-accent);">展开 Evalith 官方对比 Markdown 报告</summary>
                    <div style="margin-top:8px;">${codeBlock({ title: 'Evalith Report', lang: 'markdown', content: active.markdownReport })}</div>
                  </details>
                ` : ''}
              </div>
            </div>

            <!-- 2. 受管沙箱真机交互试测 (经后端 SSH 代理) -->
            <div class="card-l2">
              <div class="card-header" style="flex-wrap:wrap;gap:8px;">
                <div>
                  <h3 class="card-title">受管沙箱真机试测（SSH 隧道直连，零外网端口暴露）</h3>
                  <div class="card-subtitle">发送真实业务 Prompt 核验生成质量、格式遵循与长文本提取准确性</div>
                </div>
                <div class="flex-row" style="gap:6px;">
                  ${runningSandboxes.length ? `
                    <select class="select-ctrl" style="width:auto;min-width:220px;" data-review-sandbox-select="1">
                      ${runningSandboxes.map((s) => `<option value="${escapeHtml(s.id)}" ${s.id === selectedSbxId ? 'selected' : ''}>${escapeHtml(s.name)} (${escapeHtml(s.machine_name || '')} · GPU ${escapeHtml(s.gpu_indices)})</option>`).join('')}
                    </select>
                  ` : statusTag('当前无运行中受管沙箱', 'neutral', false)}
                </div>
              </div>
              <div class="card-body">
                <div class="flex-row" style="gap:6px;flex-wrap:wrap;margin-bottom:10px;">
                  <span class="text-xs text-muted">一键验收预设：</span>
                  ${PRESET_PROMPTS.map((p) => `<button type="button" class="btn btn-sm" data-send-preset="${p.key}">${escapeHtml(p.label)}</button>`).join('')}
                </div>

                <div style="max-height:240px;overflow:auto;border:1px solid var(--c-border);border-radius:var(--r-md);padding:10px;background:var(--c-surface-2);margin-bottom:10px;">
                  ${chatHistory.length === 0
                    ? '<div class="text-xs text-muted">尚未发送试测对话。点击上方预设按钮或输入自定义业务 Prompt 验证真实输出。</div>'
                    : chatHistory.map((msg, idx) => `
                      <div style="margin-bottom:10px;padding-bottom:8px;border-bottom:1px dashed var(--c-border);">
                        <div class="flex-between text-xs">
                          <strong>${msg.role === 'user' ? '验收工程师' : 'XEngine 沙箱输出'}</strong>
                          <span class="font-mono text-subtle">${msg.latencyMs ? `${msg.latencyMs}ms` : ''}${msg.tokens ? ` · ${msg.tokens} tok` : ''}</span>
                        </div>
                        <pre style="margin:4px 0 0;white-space:pre-wrap;font-size:12px;font-family:var(--f-mono);color:${msg.error ? 'var(--c-error)' : 'var(--c-ink)'};">${escapeHtml(msg.content)}</pre>
                      </div>
                    `).join('')}
                </div>

                <div class="flex-row" style="gap:8px;">
                  <input id="review-chat-input" class="input-field" style="flex:1;" type="text" placeholder="${selectedSbx ? `向 ${selectedSbx.name} 发送真实测试 Prompt…` : '可输入自定义 Prompt（若无运行中沙箱请先在任务页拉起）'}" />
                  <button type="button" class="btn btn-primary" data-send-real-chat="${escapeHtml(active.id)}" ${!selectedSbx && !machines.length ? 'disabled' : ''}>发送实测</button>
                </div>
              </div>
            </div>

            <!-- 3. 人工签核与持续优化闭环 -->
            <div class="card-l2">
              <div class="card-header"><h3 class="card-title">人工签核与持续优化闭环</h3></div>
              <div class="card-body">
                <div class="field-group" style="margin-bottom:12px;">
                  <label class="field-label">签核意见 / 退回原因（退回时自动附带上方失败试测对话写入问题库）</label>
                  <textarea id="review-signoff-note" class="textarea-field" rows="2" placeholder="如：32K 上下文精度与吞吐均达到 SLO 且超越 vLLM 18%，准予签核发布；或：长文本提取出现幻觉，退回进入下一轮优化。">${escapeHtml(active.signoff?.note || '')}</textarea>
                </div>
                <div class="flex-row" style="gap:8px;flex-wrap:wrap;">
                  <button type="button" class="btn btn-primary" data-signoff-approve="${escapeHtml(active.id)}">
                    ${icon('checkCircle', 14)} 签核通过 · 晋升里程碑基线并释放沙箱
                  </button>
                  <button type="button" class="btn" style="color:var(--c-error);border-color:var(--c-error);" data-record-issue="${escapeHtml(active.id)}">
                    ${icon('alertTriangle', 14)} 验收退回 · 写入问题库
                  </button>
                  ${linkedCamp ? `
                    <button type="button" class="btn" data-open-round-form="${escapeHtml(linkedCamp.id)}">
                      ${icon('plus', 14)} 开启第 ${(linkedCamp.rounds || []).length + 1} 轮优化
                    </button>
                  ` : ''}
                  ${active.signoff?.status === 'approved' ? `
                    <button type="button" class="btn" data-nav="releases">
                      ${icon('releases', 14)} 去交付中心（导出镜像 / Git Bundle）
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

export { PRESET_PROMPTS };
