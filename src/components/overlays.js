// Overlays: Keep-Alive Multi-Tab Drawer (§4.11 LG 760px / XL 960px), Modal (§4.13 #10), Toast (§4.6)
import { icon } from './icons.js';
import {
  alertBanner,
  backendLabel,
  codeBlock,
  deltaSpan,
  escapeHtml,
  gateVerdictTag,
  humanStatusTag,
  kvGrid,
  neutralTag,
  stageMeta,
  statusTag,
} from './primitives.js';

export function showToast(message, tone = 'info') {
  const stack = document.getElementById('toast-stack');
  if (!stack) return;
  const el = document.createElement('div');
  el.className = `toast-item tone-${tone}`;
  el.setAttribute('role', tone === 'error' ? 'alert' : 'status');
  const iconName = tone === 'success' ? 'checkCircle' : tone === 'error' || tone === 'warning' ? 'alertTriangle' : 'info';
  el.innerHTML = `<span style="margin-top:1px;flex-shrink:0;">${icon(iconName, 15)}</span><span>${escapeHtml(message)}</span>`;
  stack.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 180ms ease';
    setTimeout(() => el.remove(), 200);
  }, 3200);
}

export function closeAllOverlays(ctx) {
  ctx.ui.drawer = null;
  ctx.ui.modal = null;
  ctx.renderOverlays();
}

export function renderOverlays(ctx) {
  const drawerRoot = document.getElementById('drawer-root');
  const modalRoot = document.getElementById('modal-root');

  // Render Drawer
  if (!ctx.ui.drawer) {
    drawerRoot.innerHTML = '';
  } else {
    const d = ctx.ui.drawer;
    let content = { titleHtml: '', size: 'lg', tabs: [], bodyHtml: '', footerHtml: '' };
    if (d.type === 'pipeline') content = buildPipelineDrawer(ctx, d);
    else if (d.type === 'report') content = buildReportDrawer(ctx, d);
    else if (d.type === 'compare') content = buildCompareDrawer(ctx, d);
    else if (d.type === 'release') content = buildReleaseDrawer(ctx, d);
    else if (d.type === 'new-task') content = buildNewTaskDrawer(ctx, d);

    drawerRoot.innerHTML = `
      <div class="overlay-backdrop open" data-close-overlay="drawer" role="dialog" aria-modal="true">
        <div class="drawer-panel drawer-${content.size}" onclick="event.stopPropagation()">
          <div class="drawer-header">
            <h2 class="drawer-title">${content.titleHtml}</h2>
            <button type="button" class="icon-btn" data-close-overlay="drawer" aria-label="关闭抽屉">${icon('x', 16)}</button>
          </div>
          ${content.tabs.length ? `
            <div class="drawer-tabs" role="tablist">
              ${content.tabs.map((t) => `
                <button type="button" role="tab" aria-selected="${d.tab === t.id}" class="underline-tab ${d.tab === t.id ? 'active' : ''}" data-drawer-tab="${t.id}">
                  ${escapeHtml(t.label)}
                </button>
              `).join('')}
            </div>
          ` : ''}
          <div class="drawer-body">${content.bodyHtml}</div>
          ${content.footerHtml ? `<div class="drawer-footer">${content.footerHtml}</div>` : ''}
        </div>
      </div>
    `;
  }

  // Render Modal
  if (!ctx.ui.modal) {
    modalRoot.innerHTML = '';
  } else {
    const m = ctx.ui.modal;
    modalRoot.innerHTML = `
      <div class="modal-backdrop open" data-close-overlay="modal" role="dialog" aria-modal="true">
        <div class="modal-dialog modal-${m.size || 'sm'}" onclick="event.stopPropagation()">
          <div class="modal-header">
            <h3 class="modal-title">${escapeHtml(m.title)}</h3>
            <button type="button" class="icon-btn" data-close-overlay="modal" aria-label="关闭弹窗">${icon('x', 16)}</button>
          </div>
          <div class="modal-body">${m.bodyHtml}</div>
          <div class="modal-footer">${m.footerHtml}</div>
        </div>
      </div>
    `;
  }
}

function buildPipelineDrawer(ctx, d) {
  const p = ctx.state.pipelines.find((x) => x.id === d.id);
  if (!p) return { titleHtml: '未找到流水线', size: 'lg', tabs: [], bodyHtml: '', footerHtml: '' };

  const sm = stageMeta(p.stage);
  const tabs = [
    { id: 'overview', label: '流程总览' },
    { id: 'evalith', label: 'Evalith 验证报告' },
    { id: 'review', label: '人工试测与签核' },
    { id: 'evolith', label: 'Agent 演化记录' },
    { id: 'export', label: '镜像交付' },
  ];
  const activeTab = d.tab || 'overview';
  d.tab = activeTab;

  let bodyHtml = '';
  if (activeTab === 'overview') {
    const stepStates = [
      { label: '① 环境预检', st: 'is-done', sub: 'capabilities 通过' },
      { label: '② Evalith 验证', st: p.stage === 'failed' ? 'is-error' : p.stage === 'verifying' ? 'is-active' : 'is-done', sub: p.gateStatus === 'passed' ? '全部门控 PASS' : p.gateStatus === 'failed' ? 'Fail-Stop 阻断' : '执行中' },
      { label: '③ 人工测试确认', st: p.humanReviewStatus === 'approved' ? 'is-done' : p.stage === 'awaiting_review' ? 'is-active' : '', sub: p.humanReviewStatus === 'approved' ? '已签核归档' : p.stage === 'awaiting_review' ? '等待人工确认' : '待前序完成' },
      { label: '④ Agent 自优化', st: p.stage === 'agent_optimizing' ? 'is-active' : p.evolutionRounds.length > 1 ? 'is-done' : '', sub: `${p.evolutionRounds.length} 轮记录` },
      { label: '⑤ 镜像导出', st: p.stage === 'approved_ready' ? 'is-done' : '', sub: p.stage === 'approved_ready' ? '已就绪可拿走' : '签核后解锁' },
    ];
    bodyHtml = `
      ${p.failureDiagnostics ? alertBanner({
        tone: 'error',
        title: '验证门控触发 Fail-Stop 阻断',
        fact: p.failureDiagnostics.fact,
        cause: p.failureDiagnostics.cause,
        actionText: p.failureDiagnostics.action,
        actionHtml: `<button type="button" class="btn btn-sm btn-primary" data-dispatch-fix="${p.id}">${icon('sparkles', 13)} 派发 Agent 修复</button>`,
      }) : ''}
      <div class="steps-row">
        ${stepStates.map((s) => `
          <div class="step-card ${s.st}">
            <div class="text-xs fw-600">${s.label}</div>
            <div class="text-xs text-muted">${s.sub}</div>
          </div>
        `).join('')}
      </div>
      ${kvGrid([
        { key: '任务 ID', val: p.id, mono: true, copy: p.id },
        { key: '引擎版本与补丁', val: p.engineVersion, mono: true, copy: p.engineVersion },
        { key: '目标节点 / 加速卡', val: `${p.nodeName} · ${p.hardwareLabel}` },
        { key: '模型路径', val: p.modelPath, mono: true, copy: p.modelPath },
        { key: '基础容器环境', val: p.baseImage, mono: true },
        { key: '关联历史基线报告', val: p.baselineReportId, mono: true, copy: p.baselineReportId },
        { key: '本轮 ReceiptV1 报告', val: p.reportId, mono: true, copy: p.reportId },
        { key: '沙箱试测 Endpoint', val: p.sandboxEndpoint, mono: true, copy: p.sandboxEndpoint },
        { key: '负责人 / 更新时间', val: `${p.owner} · ${p.updatedAt}` },
      ], 3)}
      <div class="card-l3">
        <div class="flex-between" style="margin-bottom:10px;">
          <span class="text-sm fw-600">核心收益快照（对比历史基线 ${escapeHtml(p.baselineReportId)}）</span>
          <span class="text-xs text-subtle">所有指标均来自 Evalith 独立裁判</span>
        </div>
        <div class="grid-kpi-4">
          <div class="kv-item" style="background:var(--c-surface);">
            <div class="kv-key">首字延迟 TTFT</div>
            <div class="font-mono fw-600" style="font-size:18px;">${p.metrics.ttftMs} ms ${deltaSpan(p.metrics.ttftDelta, true)}</div>
          </div>
          <div class="kv-item" style="background:var(--c-surface);">
            <div class="kv-key">单字延迟 TPOT</div>
            <div class="font-mono fw-600" style="font-size:18px;">${p.metrics.tpotMs} ms ${deltaSpan(p.metrics.tpotDelta, true)}</div>
          </div>
          <div class="kv-item" style="background:var(--c-surface);">
            <div class="kv-key">生成吞吐 TPS</div>
            <div class="font-mono fw-600" style="font-size:18px;">${p.metrics.tps} tok/s ${deltaSpan(p.metrics.tpsDelta, false)}</div>
          </div>
          <div class="kv-item" style="background:var(--c-surface);">
            <div class="kv-key">Logprob 最大偏差</div>
            <div class="font-mono fw-600" style="font-size:18px;">${p.metrics.logprobMaxDiff.toFixed(4)}</div>
          </div>
        </div>
      </div>
    `;
  } else if (activeTab === 'evalith') {
    bodyHtml = `
      <div class="flex-between">
        <div>
          <div class="fw-600">Evalith Fail-Stop 门控与探针明细</div>
          <div class="text-xs text-subtle">纯 HTTP 外部客户端执行 · 关联归档报告 <span class="font-mono">${escapeHtml(p.reportId)}</span></div>
        </div>
        <button type="button" class="btn btn-sm" data-open-report="${p.reportId}">${icon('reports', 13)} 查看完整 ReceiptV1</button>
      </div>
      <div class="card-l2">
        <table class="data-table">
          <thead>
            <tr><th>检查项 / 探针</th><th>判定</th><th>实测详情</th></tr>
          </thead>
          <tbody>
            ${p.gates.map((g) => `
              <tr>
                <td class="fw-500">${escapeHtml(g.name)}</td>
                <td>${gateVerdictTag(g.status)}</td>
                <td class="text-sm text-muted">${escapeHtml(g.detail)}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
      ${kvGrid([
        { key: '流式尾延迟 ITL p99', val: `${p.metrics.itlP99Ms} ms`, mono: true },
        { key: '热前缀缓存 APC 命中率', val: `${p.metrics.apcHitPct}%`, mono: true },
        { key: 'Logprob Max Abs Diff', val: `${p.metrics.logprobMaxDiff.toFixed(4)} (阈值 ≤ 0.030)`, mono: true },
      ], 3)}
    `;
  } else if (activeTab === 'review') {
    bodyHtml = `
      ${alertBanner({
        tone: p.stage === 'awaiting_review' ? 'warning' : 'info',
        title: p.stage === 'awaiting_review' ? '等待人工测试确认' : '人工签核记录与问题反馈入口',
        fact: `沙箱实例 ${p.sandboxEndpoint} 已就绪，您可以直接发送测试问题验证体验，或在下方输入遇到的问题交由 Agent 自动修复。`,
        actionHtml: `<button type="button" class="btn btn-sm" data-goto-review="${p.id}">${icon('review', 13)} 前往人工验收台</button>`,
      })}
      <div class="card-l3 flex-col" style="gap:10px;">
        <div class="fw-600 text-sm">直接提交问题给 Agent（无需人工手写优化提示词）</div>
        <textarea id="drawer-feedback-input" class="textarea-field" placeholder="描述你在测试中看到的现象即可，例如：32 路并发下多轮工具调用偶发截断，或长上下文首字等待超过 500ms…"></textarea>
        <div class="flex-between">
          <span class="text-xs text-subtle">提交后系统自动关联报告 ${escapeHtml(p.reportId)} 与历史基线 ${escapeHtml(p.baselineReportId)}</span>
          <button type="button" class="btn btn-sm" data-submit-drawer-feedback="${p.id}">${icon('bug', 13)} 提交问题并触发 Agent 修复</button>
        </div>
      </div>
    `;
  } else if (activeTab === 'evolith') {
    bodyHtml = `
      <div class="fw-600">Evolith 演化谱系（自动读取历史报告基线）</div>
      <div class="card-l2">
        <table class="data-table">
          <thead>
            <tr><th>候选版本</th><th>状态</th><th class="col-num">TPS</th><th class="col-num">TTFT</th><th>改动说明</th></tr>
          </thead>
          <tbody>
            ${p.evolutionRounds.map((r) => `
              <tr>
                <td class="font-mono fw-500">${escapeHtml(r.version)}</td>
                <td>${statusTag(r.status === 'winner' ? '获胜晋级' : r.status === 'baseline' ? '历史基线' : r.status === 'running' ? 'AB/BA 验证中' : r.status === 'kept' ? '保留' : '已淘汰', r.status === 'winner' ? 'success' : r.status === 'running' ? 'auxiliary' : r.status === 'rejected' || r.status === 'failed' ? 'error' : 'neutral')}</td>
                <td class="col-num">${r.tps} tok/s</td>
                <td class="col-num">${r.ttft} ms</td>
                <td class="text-sm text-muted">${escapeHtml(r.note)}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
      ${codeBlock({ title: '最新候选补丁 Diff (Evolith Proposer)', lang: 'diff', content: p.patchDiff, isDiff: true })}
    `;
  } else if (activeTab === 'export') {
    const canExport = p.stage === 'approved_ready';
    bodyHtml = `
      ${!canExport ? alertBanner({
        tone: 'warning',
        title: '尚未完成人工确认，暂不可导出正式镜像',
        fact: '为保障生产质量，所有优化后的引擎版本须先通过 Evalith 门控并由人工确认签核后，才允许执行镜像发布。',
        actionText: '请先切到「人工试测与签核」或点击下方「通过人工确认」。',
      }) : alertBanner({
        tone: 'success',
        title: '已通过门控与人工签核，可直接导出成品镜像',
        fact: `镜像 ${p.release.imageTag} 已完成隐私扫描与许可边界核验。`,
      })}
      ${kvGrid([
        { key: '目标镜像坐标', val: p.release.imageTag, mono: true, copy: p.release.imageTag },
        { key: '隐私与凭据扫描', val: p.release.privacyScan === 'passed' ? '已通过 (0 风险)' : '待执行' },
        { key: '预计镜像体积', val: p.release.sizeGb, mono: true },
        { key: '许可合规边界', val: p.release.eulaPolicy },
      ], 2)}
      ${codeBlock({
        title: 'XEngine 发布与部署包构建命令',
        lang: 'bash',
        content: `python scripts/publish_release_image.py \\\n  --backend ${p.backend} \\\n  --base-image ${p.baseImage} \\\n  --tag ${p.release.imageTag}\npython evolith/deploy/agentic/bundle.py --pipeline ${p.id} --out ./xforge-bundle-${p.id}.zip`,
      })}
    `;
  }

  let footerPrimary = '';
  if (p.stage === 'awaiting_review') {
    footerPrimary = `<button type="button" class="btn btn-primary" data-approve-pipeline="${p.id}">${icon('check', 14)} 通过人工确认并归档</button>`;
  } else if (p.stage === 'approved_ready') {
    footerPrimary = `<button type="button" class="btn btn-primary" data-download-bundle="${p.id}">${icon('download', 14)} 导出部署包 (.yaml)</button>`;
  } else if (p.stage === 'failed') {
    footerPrimary = `<button type="button" class="btn btn-primary" data-dispatch-fix="${p.id}">${icon('sparkles', 14)} 派发 Agent 自动修复</button>`;
  } else {
    footerPrimary = `<button type="button" class="btn btn-primary" data-goto-agent="${p.id}">${icon('agent', 14)} 追踪 Agent 执行</button>`;
  }

  return {
    size: 'lg',
    titleHtml: `<span>${escapeHtml(p.name)}</span> ${statusTag(sm.label, sm.tone, true)}`,
    tabs,
    bodyHtml,
    footerHtml: `${footerPrimary}<button type="button" class="btn" data-close-overlay="drawer">关闭</button>`,
  };
}

function buildReportDrawer(ctx, d) {
  const r = ctx.state.reports.find((x) => x.id === d.id);
  if (!r) return { titleHtml: '未找到报告', size: 'xl', tabs: [], bodyHtml: '', footerHtml: '' };

  const tabs = [
    { id: 'summary', label: '报告摘要与指标' },
    { id: 'json', label: 'ReceiptV1 原文' },
    { id: 'lineage', label: 'Agent 复用轨迹' },
  ];
  const activeTab = d.tab || 'summary';
  d.tab = activeTab;

  const receiptJson = JSON.stringify({
    schema: 'evalith.receipt.v1',
    receipt_id: r.id,
    pipeline_id: r.pipelineId,
    engine_version: r.engineVersion,
    hardware: { backend: r.backend, target: r.hardware },
    model_family: r.modelFamily,
    verdict: r.gateVerdict,
    human_signoff: { status: r.humanStatus, reviewer: r.reviewer },
    agent_baseline: r.isAgentBaseline,
    metrics: r.metrics,
    created_at: r.createdAt,
    sanitized: true,
  }, null, 2);

  let bodyHtml = '';
  if (activeTab === 'summary') {
    bodyHtml = `
      ${kvGrid([
        { key: '报告 ID (ReceiptV1)', val: r.id, mono: true, copy: r.id },
        { key: '引擎版本', val: r.engineVersion, mono: true, copy: r.engineVersion },
        { key: '硬件 / 后端', val: `${r.hardware} (${backendLabel(r.backend)})` },
        { key: '人工签核状态', val: r.reviewer },
        { key: 'Agent 下轮基线', val: r.isAgentBaseline ? '已启用（下一轮自动引用）' : '未设为默认基线' },
        { key: '历史被 Agent 复用次数', val: `${r.reusedByAgentCount} 次`, mono: true },
      ], 3)}
      <div class="card-l3">
        <div class="text-sm fw-600" style="margin-bottom:6px;">验收结论摘要</div>
        <div class="text-sm text-muted">${escapeHtml(r.summary)}</div>
      </div>
      <div class="grid-kpi-4">
        <div class="kpi-card"><div class="kpi-label">TTFT</div><div class="kpi-value" style="font-size:20px;">${r.metrics.ttftMs} ms</div></div>
        <div class="kpi-card"><div class="kpi-label">TPOT</div><div class="kpi-value" style="font-size:20px;">${r.metrics.tpotMs} ms</div></div>
        <div class="kpi-card"><div class="kpi-label">吞吐 TPS</div><div class="kpi-value" style="font-size:20px;">${r.metrics.tps}</div></div>
        <div class="kpi-card"><div class="kpi-label">Logprob Max-Diff</div><div class="kpi-value" style="font-size:20px;">${r.metrics.logprobMaxDiff.toFixed(4)}</div></div>
      </div>
    `;
  } else if (activeTab === 'json') {
    bodyHtml = codeBlock({ title: `${r.id}.receipt.v1.json`, lang: 'json', content: receiptJson });
  } else {
    bodyHtml = `
      ${alertBanner({
        tone: 'info',
        title: '报告持久保存并自动驱动下一轮 Agent 闭环',
        fact: `本报告已安全归档，累计被 Agent 读取 ${r.reusedByAgentCount} 次用于精度防回归与速度对比判定。`,
        actionText: '开启「设为下轮基线」后，下次同硬件+模型发布新引擎时 Agent 会自动加载此报告作为标尺。',
      })}
      <div class="card-l3 flex-between">
        <div>
          <div class="fw-600 text-sm">作为同硬件/模型族的下一轮 Agent 默认基线</div>
          <div class="text-xs text-subtle">开启后，Evolith 与 Evalith 在下一轮自动验证时直接引用此 ReceiptV1</div>
        </div>
        <button type="button" class="switch-track" role="switch" aria-checked="${r.isAgentBaseline}" data-toggle-baseline="${r.id}">
          <span class="switch-thumb"></span>
        </button>
      </div>
    `;
  }

  return {
    size: 'xl',
    titleHtml: `<span class="font-mono">${escapeHtml(r.id)}</span> ${gateVerdictTag(r.gateVerdict)} ${humanStatusTag(r.humanStatus)}`,
    tabs,
    bodyHtml,
    footerHtml: `
      <button type="button" class="btn btn-primary" data-download-report="${r.id}">${icon('download', 14)} 下载 ReceiptV1 JSON</button>
      <button type="button" class="btn" data-close-overlay="drawer">关闭</button>
    `,
  };
}

function buildCompareDrawer(ctx, d) {
  const [idA, idB] = d.ids || [];
  const a = ctx.state.reports.find((r) => r.id === idA);
  const b = ctx.state.reports.find((r) => r.id === idB);
  if (!a || !b) return { titleHtml: '请选择两份报告对比', size: 'xl', tabs: [], bodyHtml: '', footerHtml: '' };

  const rows = [
    { label: '首字延迟 TTFT (ms)', va: a.metrics.ttftMs, vb: b.metrics.ttftMs, lower: true },
    { label: '单字延迟 TPOT (ms)', va: a.metrics.tpotMs, vb: b.metrics.tpotMs, lower: true },
    { label: '生成吞吐 TPS (tok/s)', va: a.metrics.tps, vb: b.metrics.tps, lower: false },
    { label: '流式尾延迟 ITL p99 (ms)', va: a.metrics.itlP99Ms, vb: b.metrics.itlP99Ms, lower: true },
    { label: 'APC 前缀缓存命中 (%)', va: a.metrics.apcHitPct, vb: b.metrics.apcHitPct, lower: false },
    { label: 'Logprob Max-Diff', va: a.metrics.logprobMaxDiff, vb: b.metrics.logprobMaxDiff, lower: true, rawDiff: true },
  ];

  const bodyHtml = `
    <div class="kv-grid cols-2">
      <div class="kv-item">
        <div class="kv-key">基线报告 A</div>
        <div class="fw-600 font-mono">${escapeHtml(a.id)}</div>
        <div class="text-xs text-muted" style="margin-top:4px;">${escapeHtml(a.title)} · ${escapeHtml(a.engineVersion)}</div>
      </div>
      <div class="kv-item">
        <div class="kv-key">对比报告 B</div>
        <div class="fw-600 font-mono">${escapeHtml(b.id)}</div>
        <div class="text-xs text-muted" style="margin-top:4px;">${escapeHtml(b.title)} · ${escapeHtml(b.engineVersion)}</div>
      </div>
    </div>
    <div class="card-l2">
      <table class="data-table">
        <thead>
          <tr><th>评测维度</th><th class="col-num">报告 A (${escapeHtml(a.id)})</th><th class="col-num">报告 B (${escapeHtml(b.id)})</th><th class="col-num">变化 (B vs A)</th></tr>
        </thead>
        <tbody>
          ${rows.map((row) => {
            const pct = row.va ? ((row.vb - row.va) / row.va) * 100 : 0;
            const diffHtml = row.rawDiff
              ? `<span class="font-mono text-xs">${(row.vb - row.va) >= 0 ? '+' : ''}${(row.vb - row.va).toFixed(4)}</span>`
              : deltaSpan(pct, row.lower);
            return `
              <tr>
                <td class="fw-500">${row.label}</td>
                <td class="col-num">${row.va}</td>
                <td class="col-num">${row.vb}</td>
                <td class="col-num">${diffHtml}</td>
              </tr>
            `;
          }).join('')}
        </tbody>
      </table>
    </div>
  `;

  return {
    size: 'xl',
    titleHtml: `<span>双报告横向对比</span> ${neutralTag(`${a.id} vs ${b.id}`)}`,
    tabs: [],
    bodyHtml,
    footerHtml: `<button type="button" class="btn" data-close-overlay="drawer">关闭</button>`,
  };
}

function buildReleaseDrawer(ctx, d) {
  const rel = ctx.state.releases.find((x) => x.id === d.id);
  if (!rel) return { titleHtml: '镜像详情', size: 'lg', tabs: [], bodyHtml: '', footerHtml: '' };

  const bodyHtml = `
    ${alertBanner({
      tone: 'success',
      title: '已完成门控验收、人工签核与隐私扫描',
      fact: `${rel.imageUri}（${rel.eulaBadge}），签核人 ${rel.approvedBy}（${rel.approvedAt}）。`,
    })}
    ${kvGrid([
      { key: '镜像坐标 (OCI)', val: rel.imageUri, mono: true, copy: rel.imageUri },
      { key: 'Digest 校验值', val: rel.digest, mono: true, copy: rel.digest },
      { key: '关联验收报告', val: rel.reportId, mono: true, copy: rel.reportId },
      { key: '镜像体积', val: rel.size, mono: true },
      { key: '隐私扫描', val: rel.privacyScan },
      { key: '实测吞吐收益', val: rel.tps, mono: true },
    ], 2)}
    ${codeBlock({ title: '拉取镜像命令', lang: 'bash', content: `docker pull ${rel.imageUri}` })}
    ${codeBlock({ title: 'docker-compose.yaml（bundle.py 生成）', lang: 'yaml', content: rel.composeYaml })}
  `;

  return {
    size: 'lg',
    titleHtml: `<span class="font-mono">${escapeHtml(rel.name)}</span> ${statusTag('可导出部署', 'success')}`,
    tabs: [],
    bodyHtml,
    footerHtml: `
      <button type="button" class="btn btn-primary" data-download-release="${rel.id}">${icon('download', 14)} 下载 docker-compose.yaml</button>
      <button type="button" class="btn" data-close-overlay="drawer">关闭</button>
    `,
  };
}

function buildNewTaskDrawer(ctx, d) {
  const form = d.form || {
    nodeId: 'node-5090-01',
    modelPath: '/models/Qwen4-35B-A3B-FP8',
    modelType: 'qwen4_moe',
    baseImage: 'vllm/vllm-openai:v0.33.0',
    precision: 'fp8',
    worldSize: '2',
    baselineReportId: 'RCP-20261219-012',
    preflightState: 'idle', // idle | passed | unsupported
    enableDay0Agent: false,
    autoAgentOptimize: true,
  };
  d.form = form;

  const selectedNode = ctx.state.nodes.find((n) => n.id === form.nodeId) || ctx.state.nodes[0];
  const approvedReports = ctx.state.reports.filter((r) => r.humanStatus === 'approved');

  const preflightHtml = form.preflightState === 'passed'
    ? alertBanner({
        tone: 'success',
        title: '离线预检通过（xengine_worker.capabilities --json）',
        fact: `匹配到已验证 Runner，backend=${selectedNode.backend}，precision=${form.precision}，world_size=${form.worldSize}，可直接进入自动验证与优化流水线。`,
      })
    : form.preflightState === 'unsupported'
      ? alertBanner({
          tone: 'warning',
          title: 'XEngine 当前支持矩阵未覆盖该新模型（Day-0 场景）',
          fact: `模型架构 ${form.modelType} 在 ${selectedNode.backend} 上暂无现成 StepRunner，且基础镜像 ${form.baseImage} 仅作为 CUDA/PyTorch 运行环境。`,
          cause: 'XEngine 遵循 Fail-Loud 原则，禁止静默降级运行未验证组合。',
          actionText: '请勾选下方「启用 AI Agent 自动编写 Day-0 StepRunner」，先对齐 HF Eager BF16 逐层输出跑通 v0，再自动接管验证与优化。',
        })
      : `<div class="card-l3 text-xs text-subtle">第一步必须先执行 <code>xengine_worker.capabilities --json</code> 校验当前机器与基础镜像能否直接部署 XEngine。</div>`;

  const bodyHtml = `
    <div class="field-group">
      <label class="field-label">1. 选择目标机器与加速卡</label>
      <select class="select-ctrl" style="height:40px;" data-newtask-field="nodeId">
        ${ctx.state.nodes.map((n) => `
          <option value="${n.id}" ${n.id === form.nodeId ? 'selected' : ''}>
            ${escapeHtml(n.name)} · ${escapeHtml(n.gpuModel)} (空闲 ${n.freeCards}/${n.totalCards} 卡 · ${n.backend})
          </option>
        `).join('')}
      </select>
    </div>

    <div class="kv-grid cols-2">
      <div class="field-group">
        <label class="field-label">2. 模型类型 (config.json model_type)</label>
        <select class="select-ctrl" style="height:40px;" data-newtask-field="modelType">
          <option value="qwen4_moe" ${form.modelType === 'qwen4_moe' ? 'selected' : ''}>qwen4_moe (已验证)</option>
          <option value="deepseek_v41" ${form.modelType === 'deepseek_v41' ? 'selected' : ''}>deepseek_v41 (已验证)</option>
          <option value="qwen3_5" ${form.modelType === 'qwen3_5' ? 'selected' : ''}>qwen3_5 Dense (已验证)</option>
          <option value="day0_new_arch_70b" ${form.modelType === 'day0_new_arch_70b' ? 'selected' : ''}>day0_new_arch_70b (全新未适配模型 · 演练 Day-0)</option>
        </select>
      </div>
      <div class="field-group">
        <label class="field-label">目标精度与并行</label>
        <div class="flex-row">
          <select class="select-ctrl" style="height:40px;flex:1;" data-newtask-field="precision">
            <option value="fp8" ${form.precision === 'fp8' ? 'selected' : ''}>FP8</option>
            <option value="bf16" ${form.precision === 'bf16' ? 'selected' : ''}>BF16</option>
            <option value="nvfp4" ${form.precision === 'nvfp4' ? 'selected' : ''}>NVFP4</option>
            <option value="mxfp4" ${form.precision === 'mxfp4' ? 'selected' : ''}>MXFP4</option>
          </select>
          <select class="select-ctrl" style="height:40px;width:96px;" data-newtask-field="worldSize">
            <option value="1" ${form.worldSize === '1' ? 'selected' : ''}>TP=1</option>
            <option value="2" ${form.worldSize === '2' ? 'selected' : ''}>TP=2</option>
            <option value="4" ${form.worldSize === '4' ? 'selected' : ''}>TP=4</option>
            <option value="8" ${form.worldSize === '8' ? 'selected' : ''}>TP=8</option>
          </select>
        </div>
      </div>
    </div>

    <div class="field-group">
      <label class="field-label">3. 模型权重地址（节点本地路径）</label>
      <input class="input-field font-mono" value="${escapeHtml(form.modelPath)}" data-newtask-field="modelPath" placeholder="/models/Qwen4-35B-A3B-FP8" />
    </div>

    <div class="field-group">
      <label class="field-label">4. 基础容器环境（可填 vLLM 0.33 等现成 CUDA 环境）</label>
      <input class="input-field font-mono" value="${escapeHtml(form.baseImage)}" data-newtask-field="baseImage" placeholder="vllm/vllm-openai:v0.33.0" />
      <span class="field-help">即使 vLLM 跑不通最新模型，XEngine 也可直接复用其现成 PyTorch / CUDA / Triton 基础环境。</span>
    </div>

    <div class="flex-between card-l3">
      <div>
        <div class="text-sm fw-600">环境与支持矩阵离线预检</div>
        <div class="text-xs text-subtle font-mono">xengine_worker.capabilities --backend ${selectedNode.backend} --world-size ${form.worldSize} --json</div>
      </div>
      <button type="button" class="btn" data-run-preflight="1">${icon('shieldCheck', 14)} 执行预检</button>
    </div>

    ${preflightHtml}

    ${form.preflightState === 'unsupported' ? `
      <label class="card-l3 flex-row" style="cursor:pointer;border-color:var(--c-primary-20);background:var(--c-primary-light);">
        <input type="checkbox" class="checkbox-ctrl" ${form.enableDay0Agent ? 'checked' : ''} data-newtask-check="enableDay0Agent" />
        <div>
          <div class="text-sm fw-600" style="color:var(--c-primary-ink);">启用 AI Agent 自动编写 Day-0 StepRunner 支线</div>
          <div class="text-xs text-muted">自动拉起 HF Eager BF16 对齐逐层输出 → 写出 XEngine v0 Runner → 通过 Evalith 门控后转入演化优化</div>
        </div>
      </label>
    ` : ''}

    <div class="field-group">
      <label class="field-label">5. 关联历史验证报告作为本轮对比基线</label>
      <select class="select-ctrl" style="height:40px;" data-newtask-field="baselineReportId">
        <option value="AUTO_V0" ${form.baselineReportId === 'AUTO_V0' ? 'selected' : ''}>无历史报告：以本轮保守版 XEngine v0 自动立标尺</option>
        ${approvedReports.map((r) => `
          <option value="${r.id}" ${form.baselineReportId === r.id ? 'selected' : ''}>
            ${escapeHtml(r.id)} · ${escapeHtml(r.title)} (${r.metrics.tps} tok/s)
          </option>
        `).join('')}
      </select>
    </div>

    <label class="flex-row" style="cursor:pointer;">
      <input type="checkbox" class="checkbox-ctrl" ${form.autoAgentOptimize ? 'checked' : ''} data-newtask-check="autoAgentOptimize" />
      <span class="text-sm">验证完成后自动进入 Evolith 优化循环，达标后自动推送至「人工验收台」等待签核</span>
    </label>
  `;

  const canSubmit = form.preflightState === 'passed' || (form.preflightState === 'unsupported' && form.enableDay0Agent);

  return {
    size: 'lg',
    titleHtml: `<span>新建验证与优化任务</span> ${neutralTag('先预检 · 后验证优化')}`,
    tabs: [],
    bodyHtml,
    footerHtml: `
      <button type="button" class="btn btn-primary" ${canSubmit ? '' : 'disabled title="请先执行离线预检；若为 Day-0 新模型请勾选启用 AI 编写 Runner"'} data-create-task-submit="1">
        ${icon('play', 14)} 提交并启动流水线
      </button>
      <button type="button" class="btn" data-close-overlay="drawer">取消</button>
    `,
  };
}
