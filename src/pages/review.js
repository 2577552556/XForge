// 人工验收台 (#review) — 一屏化双栏工作台（四维对标 + SLO 红线 + 沙箱真机试测 + 吸底签核/退回闭环）
// 签核通过与退回默认均自动释卡 (stop_sandbox: true)，退回支持可选勾选保留沙箱 30 分钟排障
// 100% 受控输入、单视口唯一 .btn-primary、全量可视化列举选择、零裸色与未定义变量
import { icon } from '../components/icons.js';
import { renderBaselineComparisonPanel } from '../components/perfCompare.js';
import {
  codeBlock,
  emptyState,
  escapeHtml,
  fmtDate,
  gateVerdictTag,
  humanSignoffTag,
  neutralTag,
  renderAdaptivePills,
  renderChoicePills,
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
  return `<span class="text-xs font-mono" style="color:${improved ? 'var(--c-success-ink)' : 'var(--c-error-ink)'};">${sign}${pct.toFixed(1)}%</span>`;
}

function pickMetric(pm, ...keys) {
  for (const k of keys) {
    if (pm && pm[k] !== null && pm[k] !== undefined) return pm[k];
  }
  return null;
}

export function resolveReviewSandbox(ctx, active) {
  const sandboxes = ctx.data.sandboxes || [];
  const runningSandboxes = sandboxes.filter((s) => s.status === 'running');
  if (!runningSandboxes.length) return null;

  if (ctx.ui.reviewSandboxId) {
    const explicit = runningSandboxes.find((s) => s.id === ctx.ui.reviewSandboxId);
    if (explicit) return explicit;
  }
  if (!active) return null;

  if (active.sandboxId) {
    const byId = runningSandboxes.find((s) => s.id === active.sandboxId);
    if (byId) return byId;
  }

  const tasks = ctx.data.tasks || [];
  const campaigns = ctx.data.campaigns || [];
  const weights = ctx.data.weights || [];
  const linkedTask = (active.taskId ? tasks.find((t) => t.id === active.taskId) : null)
    || tasks.find((t) => t.result_receipt_id === active.id);
  const linkedCamp = active.campaignId
    ? campaigns.find((c) => c.id === active.campaignId)
    : campaigns.find((c) => c.baseline_receipt_id === active.id || c.best_receipt_id === active.id || (c.rounds || []).some((rd) => rd.receipt_id === active.id));
  const activeWeightId = active.weightId || active.weight_id || linkedTask?.weight_id || linkedCamp?.weight_id || '';

  return runningSandboxes.find((s) => {
    if (activeWeightId && s.weight_id && s.weight_id === activeWeightId) return true;
    if (active.model) {
      if (s.served_model_name === active.model || s.weight_name === active.model) return true;
      const sw = s.weight_id ? weights.find((w) => w.id === s.weight_id) : null;
      if (sw && sw.name === active.model) return true;
    }
    return false;
  }) || null;
}

export function renderReview(ctx) {
  const receipts = ctx.data.receipts || [];
  const sandboxes = ctx.data.sandboxes || [];
  const campaigns = ctx.data.campaigns || [];
  const runningSandboxes = sandboxes.filter((s) => s.status === 'running');
  const q = (ctx.ui.reviewQuery || '').toLowerCase();
  const filterMode = ctx.ui.reviewFilter || 'pending';
  const rightTab = ctx.ui.reviewRightTab || 'metrics';

  const approvedReceipts = receipts.filter((r) => r.signoff?.status === 'approved');
  const approvedCount = approvedReceipts.length;
  const latestApproved = approvedReceipts.find((r) => r.gatesPassed === true) || approvedReceipts[0] || null;
  const latestApprovedCamp = latestApproved
    ? (latestApproved.campaignId
      ? campaigns.find((c) => c.id === latestApproved.campaignId)
      : campaigns.find((c) => c.best_receipt_id === latestApproved.id || (c.rounds || []).some((rd) => rd.receipt_id === latestApproved.id)))
    : null;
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

      const selectedSbx = resolveReviewSandbox(ctx, active);
  const selectedSbxId = selectedSbx?.id || '';

  const chatHistory = (active && ctx.ui.chatHistory[active.id]) || [];
  const noteDraft = active
    ? ((ctx.ui.reviewNotes && ctx.ui.reviewNotes[active.id] !== undefined)
      ? ctx.ui.reviewNotes[active.id]
      : (active.signoff?.note || ''))
    : '';
  const chatDraft = active ? ((ctx.ui.reviewChats && ctx.ui.reviewChats[active.id]) || '') : '';
  const keepSbx30m = Boolean(ctx.ui.reviewKeepSandbox30m);

  const rf = linkedCamp?.roofline || {};
  const dec = rf.decodeRoofline || {};
  const pre = rf.prefillRoofline || {};
  const competitors = linkedCamp?.competitor_baselines || [];
  const primaryComp = competitors[0] || null;

  const curPm = active?.primaryMetrics || {};
  const incPm = incumbent?.primaryMetrics || {};
  const curTtft = pickMetric(curPm, 'ttftP50Ms', 'ttftMeanMs');
  const incTtft = pickMetric(incPm, 'ttftP50Ms', 'ttftMeanMs');
  const curTpot = pickMetric(curPm, 'tpotP50Ms', 'tpotMeanMs');
  const incTpot = pickMetric(incPm, 'tpotP50Ms', 'tpotMeanMs');
  const curTps = pickMetric(curPm, 'throughputTps', 'outputTps');
  const incTps = pickMetric(incPm, 'throughputTps', 'outputTps');

  const sloItems = [];
  if (active) {
    sloItems.push({
      label: 'Evalith 门控',
      target: '100%',
      actual: active.gatesPassed === true ? `${active.gatePassedCount}/${active.gateCaseCount} 通过` : active.gatesPassed === false ? `${active.gatePassedCount}/${active.gateCaseCount} 失败` : '待检',
      passed: active.gatesPassed,
    });
    if (linkedCamp?.slo_ttft_ms) {
      const ok = curTtft != null ? curTtft <= linkedCamp.slo_ttft_ms : null;
      sloItems.push({ label: 'TTFT 目标', target: `≤${linkedCamp.slo_ttft_ms}ms`, actual: curTtft != null ? `${curTtft}ms` : '—', passed: ok });
    }
    if (linkedCamp?.slo_tpot_ms) {
      const ok = curTpot != null ? curTpot <= linkedCamp.slo_tpot_ms : null;
      sloItems.push({ label: 'TPOT 目标', target: `≤${linkedCamp.slo_tpot_ms}ms`, actual: curTpot != null ? `${curTpot}ms` : '—', passed: ok });
    }
    if (linkedCamp?.slo_throughput_tps) {
      const ok = curTps != null ? curTps >= linkedCamp.slo_throughput_tps : null;
      sloItems.push({ label: '吞吐目标', target: `≥${linkedCamp.slo_throughput_tps}`, actual: curTps != null ? `${curTps} tok/s` : '—', passed: ok });
    }
  }

  return `
    <div class="page-subnav">
      <div class="pill-tabs" role="tablist">
        <button type="button" class="pill-tab ${filterMode === 'pending' ? 'active' : ''}" data-review-filter="pending">
          待验收 <span class="tab-count font-mono">${pendingCount}</span>
        </button>
        <button type="button" class="pill-tab ${filterMode === 'all' ? 'active' : ''}" data-review-filter="all">
          全部验证报告 <span class="tab-count font-mono">${receipts.length}</span>
        </button>
      </div>
      <div class="flex-row" style="gap:8px;">
        ${linkedCamp ? `<button type="button" class="btn btn-sm" data-select-campaign="${escapeHtml(linkedCamp.id)}" data-nav="tasks">回到所属项目</button>` : ''}
        <button type="button" class="btn btn-sm" data-nav="reports">查看验证报告库</button>
      </div>
    </div>

    <div class="page-body" style="padding-top:12px;">
      ${!active ? emptyState({
        iconName: 'review',
        title: filterMode === 'pending' && receipts.length > 0 ? '当前所有待验收报告已处理完毕' : (q ? '没有匹配的验证报告' : '暂无待验收的验证报告（0）'),
        description: q
          ? '当前搜索词未匹配到验证报告，请清除搜索条件。'
          : filterMode === 'pending' && receipts.length > 0
            ? `已有 ${approvedCount} 份报告完成签核归档。可切换「全部验证报告」回看，或前往「镜像交付中心」导出交付成果。`
            : '请先在「优化项目」完成基线或正式回归验证，产出的 ReceiptV1 将自动推送至此等待试测与签核。',
        actionHtml: q
          ? `<button type="button" class="btn btn-primary" data-review-clear-search="1">清除搜索</button>`
          : filterMode === 'pending' && receipts.length > 0
            ? `<div class="flex-row" style="justify-content:center;gap:8px;"><button type="button" class="btn btn-primary" data-goto-release="${escapeHtml(latestApprovedCamp?.id || latestApproved?.campaignId || '')}:${escapeHtml(latestApproved?.id || '')}">去镜像交付中心</button><button type="button" class="btn" data-review-filter="all">查看全部 (${receipts.length})</button></div>`
            : `<button type="button" class="btn btn-primary" data-nav="tasks">${icon('play', 14)} 前往优化项目</button>`,
      }) : `
        <div class="grid-split-workbench" style="align-items:start;">
          <!-- 左栏：280px 待验收队列 -->
          <div class="card-l2">
            <div class="card-header" style="flex-direction:column;align-items:stretch;gap:8px;padding:10px 12px;">
              <div class="flex-between">
                <span class="card-title" style="font-size:13.5px;">验证报告队列 (<span class="font-mono">${list.length}</span>)</span>
              </div>
              <div class="search-box" style="width:100%;">
                ${icon('search', 14)}
                <input type="search" class="search-input" placeholder="筛选 Run ID / 模型 / 硬件…" value="${escapeHtml(ctx.ui.reviewQuery || '')}" data-focus-key="review:search" data-review-search="1" />
              </div>
            </div>
            <div style="max-height:calc(100vh - 230px);overflow:auto;" data-scroll-key="review-queue">
              ${list.map((r) => {
                const isAct = r.id === active.id;
                const rCamp = r.campaignId ? campaigns.find((c) => c.id === r.campaignId) : null;
                return `
                  <div data-select-review="${escapeHtml(r.id)}" style="padding:10px 12px;border-bottom:1px solid var(--c-border-light);cursor:pointer;background:${isAct ? 'var(--c-primary-light)' : 'transparent'};border-left:3px solid ${isAct ? 'var(--c-primary)' : 'transparent'};">
                    <div class="flex-between" style="gap:6px;">
                      <span class="font-mono text-xs fw-600">${escapeHtml(r.id)}</span>
                      ${humanSignoffTag(r.signoff)}
                    </div>
                    <div class="text-sm fw-600 truncate" style="margin-top:3px;">${escapeHtml(r.model || '—')}</div>
                    <div class="text-xs text-muted font-mono truncate" style="margin-top:2px;">${escapeHtml(r.version || '')} · ${escapeHtml(r.hardware || '')}</div>
                    <div class="flex-row flex-wrap" style="gap:4px;margin-top:5px;">
                      ${gateVerdictTag(r.gatesPassed, r.receiptKind)}
                      ${r.phaseTag ? neutralTag(r.phaseTag) : ''}
                      ${rCamp ? neutralTag(rCamp.name.slice(0, 12)) : ''}
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          </div>

          <!-- 右栏：一屏化双 Tab 主验收区 + 固定吸底签核决策栏 -->
          <div class="card-l2 flex-col" style="margin:0;min-height:480px;justify-content:space-between;">
            <div>
              <div class="card-header" style="flex-wrap:wrap;gap:8px;padding:10px 16px;">
                <div style="min-width:0;flex:1;">
                  <div class="flex-row flex-wrap" style="gap:6px;">
                    <h2 class="card-title" style="font-size:15px;">${escapeHtml(active.model)} · <span class="font-mono">${escapeHtml(active.version)}</span></h2>
                    ${gateVerdictTag(active.gatesPassed, active.receiptKind)}
                    ${humanSignoffTag(active.signoff)}
                    ${linkedRound ? neutralTag(`第 ${linkedRound.round_no} 轮${linkedRound.ladder_level ? ` · ${linkedRound.ladder_level}` : ''}`) : ''}
                  </div>
                  <div class="text-xs text-muted font-mono" style="margin-top:2px;">
                    ${escapeHtml(active.id)} · ${escapeHtml(active.hardware)} · ${fmtDate(active.createdAt)}
                  </div>
                </div>
                <div class="flex-row flex-wrap" style="gap:6px;">
                  ${renderChoicePills({
                    size: 'sm',
                    value: rightTab,
                    actionAttr: 'review-right-tab',
                    options: [
                      { value: 'metrics', label: '指标对标与报告' },
                      { value: 'sandbox', label: `沙箱真机试测`, count: runningSandboxes.length },
                    ],
                  })}
                  <button type="button" class="btn btn-sm" data-open-receipt="${escapeHtml(active.id)}">原件</button>
                  <button type="button" class="btn btn-sm btn-danger-soft" title="删除未引用报告" data-confirm-delete="receipt" data-target-id="${escapeHtml(active.id)}" data-target-name="${escapeHtml(active.id)}">${icon('trash', 12)}</button>
                </div>
              </div>

              <div class="card-body" style="max-height:calc(100vh - 340px);min-height:300px;overflow:auto;padding:12px 16px;" data-scroll-key="review-main-pane">
                ${rightTab === 'metrics' ? `
                  <div class="flex-col" style="gap:12px;">
                    <div class="flex-row flex-wrap" style="gap:6px;">
                      ${sloItems.map((si) => statusTag(
                        `${si.label}：${si.actual} (${si.target})`,
                        si.passed === true ? 'success' : si.passed === false ? 'error' : 'neutral',
                        false,
                      )).join('')}
                    </div>

                    <div class="eng-metric-grid-3">
                      <div class="eng-kpi">
                        <div class="eng-kpi-label"><span>TTFT（越低越好）</span>${fmtDelta(curTtft, incTtft, false)}</div>
                        <div class="eng-kpi-num font-mono">${curTtft != null ? curTtft : '—'}<span class="eng-kpi-unit">ms</span></div>
                        <div class="eng-kpi-sub font-mono">基线 ${incTtft ?? '—'}ms · 对标 ${primaryComp?.ttft_ms ?? '—'}ms · 极限 ${pre.practicalTtftMs ?? '—'}ms</div>
                      </div>
                      <div class="eng-kpi">
                        <div class="eng-kpi-label"><span>TPOT（越低越好）</span>${fmtDelta(curTpot, incTpot, false)}</div>
                        <div class="eng-kpi-num font-mono">${curTpot != null ? curTpot : '—'}<span class="eng-kpi-unit">ms</span></div>
                        <div class="eng-kpi-sub font-mono">基线 ${incTpot ?? '—'}ms · 对标 ${primaryComp?.tpot_ms ?? '—'}ms · 极限 ${dec.practicalTpotMs ?? '—'}ms</div>
                      </div>
                      <div class="eng-kpi">
                        <div class="eng-kpi-label"><span>吞吐（越高越好）</span>${fmtDelta(curTps, incTps, true)}</div>
                        <div class="eng-kpi-num font-mono">${curTps != null ? curTps : '—'}<span class="eng-kpi-unit">tok/s</span></div>
                        <div class="eng-kpi-sub font-mono">基线 ${incTps ?? '—'} · 对标 ${primaryComp?.throughput_tps ?? '—'} tok/s</div>
                      </div>
                    </div>

                    ${renderBaselineComparisonPanel(active, ctx, {
                      title: '优化前后逐场景性能对比（vs 测试基线）',
                      compact: false,
                    })}

                    ${active.markdownReport ? `
                      <details>
                        <summary class="text-xs fw-600" style="cursor:pointer;color:var(--c-primary);">展开原始 Evalith 对比报告 (report.md)</summary>
                        <div style="margin-top:8px;">${codeBlock({ title: 'Evalith Report', lang: 'markdown', content: active.markdownReport })}</div>
                      </details>
                    ` : `<div class="text-xs text-muted">该报告无附加 Markdown 对比正文，可点击右上角「原件」查看完整不可变 ReceiptV1 JSON。</div>`}
                  </div>
                ` : `
                  <div class="flex-col" style="gap:10px;">
                    <div class="flex-between flex-wrap" style="gap:8px;">
                      <div class="flex-row flex-wrap" style="gap:6px;align-items:center;">
                        <span class="text-xs fw-600">目标受管沙箱：</span>
                        ${runningSandboxes.length ? renderAdaptivePills({
                          pickerId: 'review-sandbox-picker',
                          options: runningSandboxes.map((s) => ({
                            value: s.id,
                            label: `${s.name} (${s.machine_name || ''} · GPU ${s.gpu_indices})`,
                          })),
                          value: selectedSbxId,
                          actionAttr: 'pick-review-sandbox',
                          mode: 'toolbar',
                          pickerState: ctx.ui.pickers,
                          allOption: false,
                        }) : statusTag('当前无运行中受管沙箱', 'neutral', false)}
                      </div>
                      ${selectedSbx ? `<button type="button" class="btn btn-sm btn-danger-soft" data-confirm-stop-sandbox="${escapeHtml(selectedSbx.id)}" data-target-name="${escapeHtml(selectedSbx.container_name)}">手动释放沙箱</button>` : ''}
                    </div>

                    <div class="flex-row flex-wrap" style="gap:6px;align-items:center;">
                      <span class="text-xs text-muted">快速试测探针：</span>
                      ${PRESET_PROMPTS.map((p) => `<button type="button" class="btn btn-sm" ${!selectedSbx || ctx.ui.busyKey === 'sandbox' ? 'disabled' : ''} data-send-preset="${p.key}" data-review-id="${escapeHtml(active.id)}">${escapeHtml(p.label)}</button>`).join('')}
                    </div>

                    <div style="min-height:170px;max-height:240px;overflow:auto;border:1px solid var(--c-border-light);border-radius:var(--r-lg);padding:10px;background:var(--c-surface-tray);" data-scroll-key="review-chat:${escapeHtml(active.id)}">
                      ${chatHistory.length === 0
                        ? '<div class="text-xs text-muted">尚未发起试测对话。点击上方预设探针或输入业务 Prompt 经 SSH 隧道回环验证模型真实输出。</div>'
                        : chatHistory.map((msg) => `
                          <div style="margin-bottom:8px;padding-bottom:8px;border-bottom:1px dashed var(--c-border-light);">
                            <div class="flex-between text-xs">
                              <strong>${msg.role === 'user' ? '验收工程师' : 'XEngine 受管沙箱'}</strong>
                              <span class="font-mono text-subtle">${msg.latencyMs ? `${msg.latencyMs}ms` : ''}${msg.tokens ? ` · ${msg.tokens} tok` : ''}${msg.meta ? ` · ${escapeHtml(msg.meta)}` : ''}</span>
                            </div>
                            <pre style="margin:4px 0 0;white-space:pre-wrap;font-size:12px;font-family:var(--font-mono);color:${msg.error ? 'var(--c-error-ink)' : 'var(--c-ink)'};">${escapeHtml(msg.content || msg.text || '')}</pre>
                          </div>
                        `).join('')}
                    </div>

                    <div class="flex-row" style="gap:8px;">
                      <input id="review-chat-input" class="input-field" style="flex:1;height:36px;" type="text" value="${escapeHtml(chatDraft)}" placeholder="${selectedSbx ? `向 ${selectedSbx.name} 发送真机试测 Prompt…` : '当前无同模型运行中沙箱，请先拉起或显式选择目标沙箱'}" data-focus-key="review:chat" data-review-chat-input="${escapeHtml(active.id)}" />
                      <button type="button" class="btn btn-sm" data-send-real-chat="${escapeHtml(active.id)}" ${!selectedSbx || ctx.ui.busyKey === 'sandbox' ? 'disabled' : ''}>${icon('send', 13)} ${ctx.ui.busyKey === 'sandbox' ? '试测中…' : '发送实测'}</button>
                    </div>
                  </div>
                `}
              </div>
            </div>

            <!-- 固定吸底签核决策栏（始终同屏可见，全场唯一 .btn-primary） -->
            <div style="padding:10px 16px;border-top:1px solid var(--c-border);background:var(--c-surface-tray);display:flex;flex-direction:column;gap:8px;">
              <div class="flex-between flex-wrap" style="gap:8px;">
                <input id="review-signoff-note" class="input-field" style="flex:1;min-width:260px;height:34px;font-size:12.5px;" type="text" value="${escapeHtml(noteDraft)}" placeholder="签核意见 / 退回原因（退回时自动附带试测上下文建档入问题知识库）…" data-focus-key="review:note" data-review-note-input="${escapeHtml(active.id)}" />
                <label class="flex-row text-xs text-muted" style="gap:6px;cursor:pointer;user-select:none;" title="默认不勾选：签核通过与退回建档默认均自动停止关联受管沙箱释放 GPU">
                  <input type="checkbox" class="checkbox-ctrl" ${keepSbx30m ? 'checked' : ''} data-review-keep-sbx="1" />
                  <span>退回时保留受管沙箱 30 分钟供复现排障</span>
                </label>
              </div>
              <div class="flex-between flex-wrap" style="gap:8px;">
                <div class="flex-row flex-wrap" style="gap:8px;align-items:center;">
                  <button type="button" class="btn btn-sm btn-primary" ${active.gatesPassed !== true ? 'disabled title="门控未通过，请退回建档或重跑验证"' : ''} data-signoff-approve="${escapeHtml(active.id)}">
                    ${icon('checkCircle', 13)} 签核通过（自动释卡）
                  </button>
                  <button type="button" class="btn btn-sm btn-danger-soft" data-record-issue="${escapeHtml(active.id)}">
                    ${icon('alertTriangle', 13)} 退回并建档问题知识库${keepSbx30m ? '（保留 30m）' : '（自动释卡）'}
                  </button>
                  ${active.signoff && active.signoff.status !== 'pending' ? `
                    <button type="button" class="btn btn-sm" data-signoff-reset="${escapeHtml(active.id)}">撤销签核（重设待验收）</button>
                  ` : ''}
                  ${active.gatesPassed !== true ? `<span class="text-xs" style="color:var(--c-error-ink);">门控未通过，请退回建档或重跑验证</span>` : ''}
                </div>
                <div class="flex-row flex-wrap" style="gap:6px;">
                  ${linkedCamp ? `<button type="button" class="btn btn-sm" data-open-round-form="${escapeHtml(linkedCamp.id)}">${icon('plus', 13)} 开启第 ${(linkedCamp.rounds || []).length + 1} 轮</button>` : ''}
                  ${active.signoff?.status === 'approved' ? `<button type="button" class="btn btn-sm" data-goto-release="${escapeHtml(linkedCamp?.id || active?.campaignId || '')}:${escapeHtml(active.id)}">${icon('releases', 13)} 去镜像交付中心</button>` : ''}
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
