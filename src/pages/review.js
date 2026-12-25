// 人工验收台 — 一屏化双栏工作台（四维对标 + SLO 红线 + 胶囊沙箱真机试测 + 吸底签核/撤销/退回闭环）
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

function pickMetric(pm, ...keys) {
  for (const k of keys) {
    if (pm && pm[k] !== null && pm[k] !== undefined) return pm[k];
  }
  return null;
}

export function renderReview(ctx) {
  const receipts = ctx.data.receipts || [];
  const machines = ctx.data.machines || [];
  const sandboxes = ctx.data.sandboxes || [];
  const campaigns = ctx.data.campaigns || [];
  const runningSandboxes = sandboxes.filter((s) => s.status === 'running');
  const q = (ctx.ui.reviewQuery || '').toLowerCase();
  const filterMode = ctx.ui.reviewFilter || 'pending';
  const rightTab = ctx.ui.reviewRightTab || 'metrics';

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
      sloItems.push({ label: 'TTFT 红线', target: `≤${linkedCamp.slo_ttft_ms}ms`, actual: curTtft != null ? `${curTtft}ms` : '—', passed: ok });
    }
    if (linkedCamp?.slo_tpot_ms) {
      const ok = curTpot != null ? curTpot <= linkedCamp.slo_tpot_ms : null;
      sloItems.push({ label: 'TPOT 红线', target: `≤${linkedCamp.slo_tpot_ms}ms`, actual: curTpot != null ? `${curTpot}ms` : '—', passed: ok });
    }
    if (linkedCamp?.slo_throughput_tps) {
      const ok = curTps != null ? curTps >= linkedCamp.slo_throughput_tps : null;
      sloItems.push({ label: '吞吐红线', target: `≥${linkedCamp.slo_throughput_tps}`, actual: curTps != null ? `${curTps} tok/s` : '—', passed: ok });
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
      <div class="flex-row" style="gap:8px;">
        ${linkedCamp ? `<button type="button" class="btn btn-sm" data-select-campaign="${escapeHtml(linkedCamp.id)}" data-nav="tasks">回到所属项目</button>` : ''}
        <button type="button" class="btn btn-sm" data-nav="reports">查看验证报告库</button>
      </div>
    </div>

    <div class="page-body" style="padding-top:12px;">
      ${!active ? emptyState({
        title: filterMode === 'pending' && receipts.length > 0 ? '当前所有待验收报告已清零' : '暂无待验收的验证报告（0）',
        description: filterMode === 'pending' && receipts.length > 0
          ? `已有 ${approvedCount} 份报告完成签核归档。可切换「全部验证报告」回看，或前往「镜像交付中心」导出交付包。`
          : '请先在「优化项目」中完成基线或正式回归验收，达标后会自动保留沙箱并推送至此签核。',
        actionHtml: filterMode === 'pending' && receipts.length > 0
          ? `<div class="flex-row" style="justify-content:center;gap:8px;"><button type="button" class="btn btn-primary" data-nav="releases">去交付中心</button><button type="button" class="btn" data-review-filter="all">查看全部 (${receipts.length})</button></div>`
          : `<button type="button" class="btn btn-primary" data-nav="tasks">${icon('play', 14)} 前往优化项目</button>`,
      }) : `
        <div class="grid-split-workbench" style="align-items:start;">
          <!-- 左栏：紧凑报告队列 -->
          <div class="card-l2">
            <div class="card-header" style="flex-direction:column;align-items:stretch;gap:8px;padding:10px 12px;">
              <div class="flex-between">
                <h2 class="card-title" style="font-size:13.5px;">验证报告队列 (${list.length})</h2>
              </div>
              <div class="search-box" style="width:100%;">
                ${icon('search', 14)}
                <input type="search" class="search-input" placeholder="筛选 Run ID / 模型 / 硬件…" value="${escapeHtml(ctx.ui.reviewQuery || '')}" data-review-search="1" />
              </div>
            </div>
            <div style="max-height:calc(100vh - 235px);overflow:auto;">
              ${list.map((r) => {
                const isAct = r.id === active.id;
                const rCamp = r.campaignId ? campaigns.find((c) => c.id === r.campaignId) : null;
                return `
                  <div data-select-review="${escapeHtml(r.id)}" style="padding:10px 12px;border-bottom:1px solid var(--c-border);cursor:pointer;background:${isAct ? 'rgba(37,99,235,0.06)' : 'transparent'};border-left:3px solid ${isAct ? 'var(--c-accent)' : 'transparent'};">
                    <div class="flex-between" style="gap:6px;">
                      <span class="font-mono text-xs fw-600">${escapeHtml(r.id)}</span>
                      ${humanSignoffTag(r.signoff)}
                    </div>
                    <div class="text-sm fw-600 truncate" style="margin-top:3px;">${escapeHtml(r.model || '—')}</div>
                    <div class="text-xs text-muted truncate" style="margin-top:2px;">${escapeHtml(r.version || '')} · ${escapeHtml(r.hardware || '')}</div>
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

          <!-- 右栏：一屏化主验收区（顶部紧凑摘要 + 内部 2 Tab 切换 + 底部吸底签核条） -->
          <div class="card-l2 flex-col" style="margin:0;">
            <!-- 顶部紧凑报告摘要与 Tab 栏 -->
            <div class="card-header" style="flex-wrap:wrap;gap:8px;padding:12px 16px;">
              <div style="min-width:0;flex:1;">
                <div class="flex-row flex-wrap" style="gap:6px;">
                  <h2 class="card-title" style="font-size:15px;">${escapeHtml(active.model)} · ${escapeHtml(active.version)}</h2>
                  ${gateVerdictTag(active.gatesPassed, active.receiptKind)}
                  ${humanSignoffTag(active.signoff)}
                  ${linkedRound ? neutralTag(`第 ${linkedRound.round_no} 轮 · ${linkedRound.ladder_level}`) : ''}
                </div>
                <div class="text-xs text-muted font-mono" style="margin-top:3px;">
                  ${escapeHtml(active.id)} · ${escapeHtml(active.hardware)} · ${fmtDate(active.createdAt)}
                </div>
              </div>
              <div class="flex-row flex-wrap" style="gap:6px;">
                <div class="choice-pills" style="gap:4px;">
                  <button type="button" class="choice-pill ${rightTab === 'metrics' ? 'is-selected' : ''}" data-review-right-tab="metrics">指标对标与报告</button>
                  <button type="button" class="choice-pill ${rightTab === 'sandbox' ? 'is-selected' : ''}" data-review-right-tab="sandbox">沙箱真机试测${runningSandboxes.length ? ` (${runningSandboxes.length})` : ''}</button>
                </div>
                <button type="button" class="btn btn-sm" data-open-receipt="${escapeHtml(active.id)}">原件</button>
                <button type="button" class="btn btn-sm" style="color:var(--c-error);" data-confirm-delete="receipt" data-target-id="${escapeHtml(active.id)}" data-target-name="${escapeHtml(active.id)}">${icon('trash', 12)}</button>
              </div>
            </div>

            <!-- 中部滚动视口（一屏内完整呈现） -->
            <div class="card-body" style="max-height:calc(100vh - 340px);overflow:auto;padding:14px 16px;">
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
                      <div class="eng-kpi-num">${curTtft != null ? curTtft : '—'}<span class="eng-kpi-unit">ms</span></div>
                      <div class="eng-kpi-sub">基线 ${incTtft ?? '—'}ms · 竞品 ${primaryComp?.ttft_ms ?? '—'}ms · 极限 ${pre.practicalTtftMs ?? '—'}ms</div>
                    </div>
                    <div class="eng-kpi">
                      <div class="eng-kpi-label"><span>TPOT（越低越好）</span>${fmtDelta(curTpot, incTpot, false)}</div>
                      <div class="eng-kpi-num">${curTpot != null ? curTpot : '—'}<span class="eng-kpi-unit">ms</span></div>
                      <div class="eng-kpi-sub">基线 ${incTpot ?? '—'}ms · 竞品 ${primaryComp?.tpot_ms ?? '—'}ms · 极限 ${dec.practicalTpotMs ?? '—'}ms</div>
                    </div>
                    <div class="eng-kpi">
                      <div class="eng-kpi-label"><span>吞吐（越高越好）</span>${fmtDelta(curTps, incTps, true)}</div>
                      <div class="eng-kpi-num">${curTps != null ? curTps : '—'}<span class="eng-kpi-unit">tok/s</span></div>
                      <div class="eng-kpi-sub">基线 ${incTps ?? '—'} · 竞品 ${primaryComp?.throughput_tps ?? '—'} tok/s</div>
                    </div>
                  </div>

                  ${active.markdownReport ? `
                    <details open>
                      <summary class="text-xs fw-600" style="cursor:pointer;color:var(--c-accent);">Evalith 对比报告 (report.md)</summary>
                      <div style="margin-top:8px;">${codeBlock({ title: 'Evalith Report', lang: 'markdown', content: active.markdownReport })}</div>
                    </details>
                  ` : `<div class="text-xs text-muted">该报告无附加 Markdown 对比正文，可点击右上角「原件」查看完整 ReceiptV1 JSON。</div>`}
                </div>
              ` : `
                <div class="flex-col" style="gap:10px;">
                  <div class="flex-between flex-wrap" style="gap:8px;">
                    <div class="flex-row flex-wrap" style="gap:6px;align-items:center;">
                      <span class="text-xs fw-600">目标受管沙箱：</span>
                      ${runningSandboxes.length ? `
                        <div class="choice-pills" style="gap:4px;">
                          ${runningSandboxes.map((s) => `
                            <button type="button" class="choice-pill ${s.id === selectedSbxId ? 'is-selected' : ''}" style="padding:2px 9px;font-size:11.5px;" data-pick-review-sandbox="${escapeHtml(s.id)}">
                              ${escapeHtml(s.name)} (${escapeHtml(s.machine_name || '')} · GPU ${escapeHtml(s.gpu_indices)})
                            </button>
                          `).join('')}
                        </div>
                      ` : statusTag('当前无运行中受管沙箱', 'neutral', false)}
                    </div>
                    ${selectedSbx ? `<button type="button" class="btn btn-sm btn-danger-soft" data-confirm-stop-sandbox="${escapeHtml(selectedSbx.id)}" data-target-name="${escapeHtml(selectedSbx.container_name)}">释放沙箱</button>` : ''}
                  </div>

                  <div class="flex-row flex-wrap" style="gap:6px;align-items:center;">
                    <span class="text-xs text-muted">一键试测预设：</span>
                    ${PRESET_PROMPTS.map((p) => `<button type="button" class="btn btn-sm" data-send-preset="${p.key}" data-review-id="${escapeHtml(active.id)}">${escapeHtml(p.label)}</button>`).join('')}
                  </div>

                  <div style="min-height:180px;max-height:260px;overflow:auto;border:1px solid var(--c-border);border-radius:var(--r-md);padding:10px;background:var(--c-surface-2);">
                    ${chatHistory.length === 0
                      ? '<div class="text-xs text-muted">尚未发送试测对话。点击上方预设按钮或输入业务 Prompt 通过 SSH 隧道直连验证真实输出。</div>'
                      : chatHistory.map((msg) => `
                        <div style="margin-bottom:8px;padding-bottom:8px;border-bottom:1px dashed var(--c-border);">
                          <div class="flex-between text-xs">
                            <strong>${msg.role === 'user' ? '验收工程师' : 'XEngine 沙箱输出'}</strong>
                            <span class="font-mono text-subtle">${msg.latencyMs ? `${msg.latencyMs}ms` : ''}${msg.tokens ? ` · ${msg.tokens} tok` : ''}${msg.meta ? ` · ${escapeHtml(msg.meta)}` : ''}</span>
                          </div>
                          <pre style="margin:4px 0 0;white-space:pre-wrap;font-size:12px;font-family:var(--f-mono);color:${msg.error ? 'var(--c-error)' : 'var(--c-ink)'};">${escapeHtml(msg.content || msg.text || '')}</pre>
                        </div>
                      `).join('')}
                  </div>

                  <div class="flex-row" style="gap:8px;">
                    <input id="review-chat-input" class="input-field" style="flex:1;height:36px;" type="text" placeholder="${selectedSbx ? `向 ${selectedSbx.name} 发送真实测试 Prompt…` : '当前无运行中沙箱，请先在执行任务/受管沙箱拉起'}" />
                    <button type="button" class="btn btn-primary btn-sm" data-send-real-chat="${escapeHtml(active.id)}" ${!selectedSbx && !machines.length ? 'disabled' : ''}>发送实测</button>
                  </div>
                </div>
              `}
            </div>

            <!-- 底部吸底签核决策栏（始终一屏可见） -->
            <div style="padding:10px 16px;border-top:1px solid var(--c-border);background:var(--c-surface-tray);display:flex;flex-direction:column;gap:8px;">
              <input id="review-signoff-note" class="input-field" style="width:100%;height:34px;font-size:12.5px;" type="text" value="${escapeHtml(active.signoff?.note || '')}" placeholder="签核意见 / 退回原因（退回时自动附带试测记录写入问题库）…" />
              <div class="flex-between flex-wrap" style="gap:8px;">
                <div class="flex-row flex-wrap" style="gap:6px;">
                  <button type="button" class="btn btn-sm btn-primary" data-signoff-approve="${escapeHtml(active.id)}">
                    ${icon('checkCircle', 13)} 签核通过${linkedSandbox?.status === 'running' ? '并释放沙箱' : ''}
                  </button>
                  <button type="button" class="btn btn-sm" style="color:var(--c-error);border-color:var(--c-error);" data-record-issue="${escapeHtml(active.id)}">
                    ${icon('alertTriangle', 13)} 退回并建档问题库
                  </button>
                  ${active.signoff && active.signoff.status !== 'pending' ? `
                    <button type="button" class="btn btn-sm" data-signoff-reset="${escapeHtml(active.id)}">撤销签核（重设待验收）</button>
                  ` : ''}
                </div>
                <div class="flex-row flex-wrap" style="gap:6px;">
                  ${linkedCamp ? `<button type="button" class="btn btn-sm" data-open-round-form="${escapeHtml(linkedCamp.id)}">${icon('plus', 13)} 开启第 ${(linkedCamp.rounds || []).length + 1} 轮</button>` : ''}
                  ${active.signoff?.status === 'approved' ? `<button type="button" class="btn btn-sm" data-nav="releases">${icon('releases', 13)} 去交付中心</button>` : ''}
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
