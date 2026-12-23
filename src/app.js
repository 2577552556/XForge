// XForge Application Controller — Routing, State, URL Hash Deep Links, Multi-Theme, Interactive Actions
import { icon } from './components/icons.js';
import { closeAllOverlays, renderOverlays, showToast } from './components/overlays.js';
import { escapeHtml } from './components/primitives.js';
import { loadState, resetState, saveState } from './data/mockData.js';
import { renderAgent } from './pages/agent.js';
import { renderCompute } from './pages/compute.js';
import { renderDashboard } from './pages/dashboard.js';
import { renderDesignSystem } from './pages/designSystem.js';
import { renderPipelines } from './pages/pipelines.js';
import { renderReleases } from './pages/releases.js';
import { renderReports } from './pages/reports.js';
import { renderReview } from './pages/review.js';

const NAV_GROUPS = [
  {
    label: null,
    items: [
      { id: 'dashboard', label: '工作台', icon: 'dashboard', groupTitle: '工作台' },
    ],
  },
  {
    label: '交付流水线',
    items: [
      { id: 'pipelines', label: '任务流水线', icon: 'pipelines', groupTitle: '交付流水线' },
      { id: 'review', label: '人工验收台', icon: 'review', groupTitle: '交付流水线', badgeKey: 'awaitingReview' },
      { id: 'agent', label: 'Agent 自优化', icon: 'agent', groupTitle: '交付流水线', badgeKey: 'runningAgent', badgeInfo: true },
    ],
  },
  {
    label: '报告与交付',
    items: [
      { id: 'reports', label: '验证报告库', icon: 'reports', groupTitle: '报告与交付' },
      { id: 'releases', label: '镜像交付中心', icon: 'releases', groupTitle: '报告与交付' },
    ],
  },
  {
    label: '基础设施',
    items: [
      { id: 'compute', label: '算力与矩阵', icon: 'compute', groupTitle: '基础设施' },
      { id: 'design-system', label: '设计规范 v4.0', icon: 'palette', groupTitle: '基础设施' },
    ],
  },
];

const ALL_NAV_ITEMS = NAV_GROUPS.flatMap((g) => g.items);

const ctx = {
  state: loadState(),
  ui: {
    route: parseHashRoute(),
    theme: localStorage.getItem('xforge_theme') || 'light',
    brand: localStorage.getItem('xforge_brand') || 'default',
    sidebarCollapsed: false,
    mobileMenuOpen: false,
    drawer: null,
    modal: null,
    pipelineFilters: { pill: 'all', backend: 'all', modelFamily: 'all', q: '', onlyActionable: false },
    reportFilters: { tab: 'all', backend: 'all', q: '' },
    selectedReportIds: [],
    reviewSelectedId: null,
    agentSelectedId: null,
    computeTab: 'nodes',
    matrixQuery: '',
    chatHistory: {},
  },
  renderOverlays() {
    renderOverlays(ctx);
  },
};

function parseHashRoute() {
  const hash = (window.location.hash || '#dashboard').replace(/^#\/?/, '').split('?')[0];
  return ALL_NAV_ITEMS.some((i) => i.id === hash) ? hash : 'dashboard';
}

function applyTheme() {
  document.documentElement.setAttribute('data-theme', ctx.ui.theme);
  if (ctx.ui.brand === 'default') {
    document.documentElement.removeAttribute('data-brand');
  } else {
    document.documentElement.setAttribute('data-brand', ctx.ui.brand);
  }
}

function nowStamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function triggerFileDownload(filename, content, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function renderSidebar() {
  const badges = {
    awaitingReview: ctx.state.pipelines.filter((p) => p.stage === 'awaiting_review').length,
    runningAgent: ctx.state.agentTasks.filter((t) => t.status === 'running').length,
  };

  const navEl = document.getElementById('sidebar-nav');
  navEl.innerHTML = NAV_GROUPS.map((g) => `
    <div class="nav-group">
      ${g.label ? `<div class="nav-group-label">${escapeHtml(g.label)}</div>` : ''}
      ${g.items.map((item) => {
        const active = ctx.ui.route === item.id;
        const cnt = item.badgeKey ? badges[item.badgeKey] : 0;
        return `
          <button type="button" class="nav-item ${active ? 'active' : ''}" data-nav="${item.id}" title="${escapeHtml(item.label)}" aria-current="${active ? 'page' : 'false'}">
            ${icon(item.icon, 16)}
            <span class="nav-item-label">${escapeHtml(item.label)}</span>
            ${cnt > 0 ? `<span class="nav-item-badge ${item.badgeInfo ? 'is-info' : ''}">${cnt}</span>` : ''}
          </button>
        `;
      }).join('')}
    </div>
  `).join('');
}

function renderTopbar() {
  const item = ALL_NAV_ITEMS.find((i) => i.id === ctx.ui.route) || ALL_NAV_ITEMS[0];
  const bc = document.getElementById('topbar-breadcrumb');
  bc.innerHTML = item.groupTitle === item.label
    ? `<span class="topbar-breadcrumb-current">${escapeHtml(item.label)}</span>`
    : `<span>${escapeHtml(item.groupTitle)}</span><span class="topbar-breadcrumb-sep">/</span><span class="topbar-breadcrumb-current">${escapeHtml(item.label)}</span>`;

  const themeBtn = document.getElementById('topbar-theme-btn');
  themeBtn.innerHTML = `${icon(ctx.ui.theme === 'dark' ? 'sun' : 'moon', 15)} <span>${ctx.ui.theme === 'dark' ? '亮色' : '暗色'}</span>`;

  const shell = document.getElementById('app-shell');
  shell.classList.toggle('sidebar-collapsed', ctx.ui.sidebarCollapsed);
  shell.classList.toggle('mobile-sidebar-open', ctx.ui.mobileMenuOpen);
}

function renderPage() {
  const root = document.getElementById('page-root');
  switch (ctx.ui.route) {
    case 'dashboard': root.innerHTML = renderDashboard(ctx); break;
    case 'pipelines': root.innerHTML = renderPipelines(ctx); break;
    case 'review': root.innerHTML = renderReview(ctx); break;
    case 'agent': root.innerHTML = renderAgent(ctx); break;
    case 'reports': root.innerHTML = renderReports(ctx); break;
    case 'releases': root.innerHTML = renderReleases(ctx); break;
    case 'compute': root.innerHTML = renderCompute(ctx); break;
    case 'design-system': root.innerHTML = renderDesignSystem(ctx); break;
    default: root.innerHTML = renderDashboard(ctx);
  }
}

function renderAll() {
  applyTheme();
  renderSidebar();
  renderTopbar();
  renderPage();
  renderOverlays(ctx);
}

function navigate(routeId) {
  if (!ALL_NAV_ITEMS.some((i) => i.id === routeId)) return;
  ctx.ui.route = routeId;
  ctx.ui.mobileMenuOpen = false;
  if (window.location.hash !== `#${routeId}`) {
    history.replaceState(null, '', `#${routeId}`);
  }
  renderAll();
}

// ── Business Actions ──

function approvePipeline(pipelineId) {
  const p = ctx.state.pipelines.find((x) => x.id === pipelineId);
  if (!p) return;
  p.stage = 'approved_ready';
  p.stageProgress = 100;
  p.humanReviewStatus = 'approved';
  p.updatedAt = nowStamp();

  // Update or create ReceiptV1 in Report Vault & bind as Agent baseline
  let rep = ctx.state.reports.find((r) => r.id === p.reportId);
  if (rep) {
    rep.humanStatus = 'approved';
    rep.reviewer = '杨家玮（刚刚签核）';
    rep.isAgentBaseline = true;
    rep.summary = `人工测试确认通过并永久归档；已绑定为 ${p.hardwareLabel} · ${p.modelFamily} 下一轮 Agent 默认基线。`;
  }

  // Ensure Release entry exists
  if (!ctx.state.releases.some((r) => r.pipelineId === p.id)) {
    ctx.state.releases.unshift({
      id: `REL-${Date.now().toString().slice(-6)}`,
      pipelineId: p.id,
      reportId: p.reportId,
      name: p.release.imageTag.split('/').pop(),
      model: `${p.name} (${p.precision})`,
      backend: p.backend,
      hardware: p.hardwareLabel,
      imageUri: p.release.imageTag,
      digest: `sha256:${Math.random().toString(16).slice(2, 18)}${Math.random().toString(16).slice(2, 18)}`,
      size: p.release.sizeGb,
      privacyScan: '通过 (0 敏感路径/凭据)',
      eulaBadge: p.backend === 'sail' ? 'SAIL Overlay 增量层' : `${p.backend.toUpperCase()} 完整镜像`,
      approvedBy: '杨家玮',
      approvedAt: nowStamp(),
      tps: `${p.metrics.tps} tok/s (${p.metrics.tpsDelta > 0 ? '+' : ''}${p.metrics.tpsDelta}%)`,
      composeYaml: `services:\n  xengine-${p.backend}:\n    image: ${p.release.imageTag}\n    ports:\n      - "8000:8000"\n    volumes:\n      - ${p.modelPath}:/model:ro\n    command: xengine-serve --model-dir /model --backend ${p.backend} --enable-apc --port 8000`,
    });
  }

  saveState(ctx.state);
  ctx.ui.drawer = null;
  renderAll();
  showToast(`已签核通过 ${p.name}！报告 ${p.reportId} 已归档为下轮 Agent 基线，镜像已解锁交付。`, 'success');
}

function submitFeedbackToAgent(pipelineId, feedbackText) {
  const text = (feedbackText || '').trim();
  if (!text) {
    showToast('请先输入你在测试中遇到的问题现象', 'warning');
    return;
  }
  const p = ctx.state.pipelines.find((x) => x.id === pipelineId);
  if (!p) return;

  const newAgentId = `AGT-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${String(ctx.state.agentTasks.length + 1).padStart(2, '0')}`;
  p.stage = 'agent_optimizing';
  p.stageProgress = 58;
  p.humanReviewStatus = 'feedback_sent';
  p.gateStatus = 'running';
  p.updatedAt = nowStamp();

  const rep = ctx.state.reports.find((r) => r.id === p.baselineReportId);
  if (rep) rep.reusedByAgentCount += 1;

  ctx.state.agentTasks.unshift({
    id: newAgentId,
    pipelineId: p.id,
    title: `自动修复 ${p.name.split('·')[0].trim()} 人工反馈问题`,
    triggerSource: `人工验收反馈（杨家玮 · ${nowStamp().slice(11)}）`,
    userFeedback: text,
    status: 'running',
    loadedReports: [`${p.baselineReportId} (签核基线)`, `${p.reportId} (当前报告)`],
    currentStep: 2,
    steps: [
      { title: '自动读取历史报告与 FactLedger', status: 'done', time: nowStamp().slice(11), detail: `已自动拉取 ${p.baselineReportId} 精度/吞吐标尺及历史失败约束。` },
      { title: 'Evalith 生成最小复现探针', status: 'active', time: '进行中', detail: `正在将用户现象“${text.slice(0, 32)}…”转化为自动化 HTTP 复现探针。` },
      { title: 'Evolith Surgical Repair 与热筛 / AB-BA', status: 'pending', time: '待执行', detail: '复现锁定后生成定向补丁，在目标卡执行 3 轮冷容器配对验证。' },
      { title: 'Evalith 全量回归并推回人工确认', status: 'pending', time: '待执行', detail: '验证通过后生成新版 ReceiptV1 并通知人工复测。' },
    ],
    abbaResult: {
      roundsCompleted: 0,
      roundsTotal: 3,
      baselineItlP99: `${p.metrics.itlP99Ms} ms`,
      candidateItlP99: '待复现后测量',
      jsonTruncRate: '复现探针构建中',
      throughputImpact: `基线 ${p.metrics.tps} tok/s`,
    },
    patchDiff: `# Evalith 复现探针运行中，锁定根因后 Evolith Proposer 将自动生成补丁 Diff`,
  });

  saveState(ctx.state);
  ctx.ui.drawer = null;
  ctx.ui.agentSelectedId = newAgentId;
  navigate('agent');
  showToast(`已创建 Agent 任务 ${newAgentId}，系统将自动复现、改代码并回归，无需手写优化 Prompt。`, 'success');
}

function advanceAgentToReview(agentId) {
  const t = ctx.state.agentTasks.find((x) => x.id === agentId);
  if (!t) return;
  t.status = 'completed';
  t.currentStep = t.steps.length;
  t.steps = t.steps.map((s) => ({ ...s, status: 'done', time: s.time === '待执行' || s.time === '进行中' ? nowStamp().slice(11) : s.time }));
  t.abbaResult.roundsCompleted = 3;
  t.abbaResult.candidateItlP99 = '16.8 ms (-75.4%)';
  t.abbaResult.jsonTruncRate = '12.5% → 0.0%';

  const p = ctx.state.pipelines.find((x) => x.id === t.pipelineId);
  if (p) {
    p.stage = 'awaiting_review';
    p.stageProgress = 80;
    p.gateStatus = 'passed';
    p.humanReviewStatus = 'pending';
    p.metrics.itlP99Ms = 16.8;
    p.updatedAt = nowStamp();
    const newRepId = `RCP-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${String(ctx.state.reports.length + 43)}`;
    p.reportId = newRepId;
    ctx.state.reports.unshift({
      id: newRepId,
      pipelineId: p.id,
      title: `${p.name} · Agent 修复后回归报告`,
      engineVersion: p.engineVersion,
      backend: p.backend,
      hardware: p.hardwareLabel,
      modelFamily: p.modelFamily,
      gateVerdict: 'PASS',
      humanStatus: 'pending',
      reviewer: '待人工二次确认',
      isAgentBaseline: false,
      reusedByAgentCount: 0,
      createdAt: nowStamp(),
      metrics: { ...p.metrics },
      summary: `Agent 任务 ${t.id} 已修复用户反馈问题并通过 3 轮 AB/BA 与 Evalith 回归验证，推送回人工验收台复测。`,
    });
  }

  saveState(ctx.state);
  renderAll();
  showToast(`Agent 任务 ${t.id} 已完成回归验收，新版报告已推送至「人工验收台」等待复测！`, 'success');
}

function sendSandboxChat(pipelineId, promptText) {
  const p = ctx.state.pipelines.find((x) => x.id === pipelineId);
  const text = (promptText || '').trim();
  if (!p || !text) return;

  if (!ctx.ui.chatHistory[pipelineId]) {
    ctx.ui.chatHistory[pipelineId] = [];
  }
  ctx.ui.chatHistory[pipelineId].push({ role: 'user', text });

  const replyText = text.includes('JSON') || text.includes('工具')
    ? `{\n  "node": "${p.nodeName}",\n  "engine": "${p.engineVersion}",\n  "status": "ok",\n  "apc_hit_rate": ${p.metrics.apcHitPct},\n  "note": "constrained grammar mask verified with zero truncation"\n}`
    : `已基于 ${p.engineVersion}（${p.hardwareLabel} · ${p.precision}）完成推理响应：\n1. 前缀缓存 APC 命中率 ${p.metrics.apcHitPct}%，首字延迟稳定在 ${p.metrics.ttftMs}ms；\n2. 32K 上下文关键信息检索与格式约束校验正常；\n如你在实测中发现任何异常，可直接在下方填写现象提交给 Agent 自动修复。`;

  ctx.ui.chatHistory[pipelineId].push({
    role: 'assistant',
    text: replyText,
    metrics: {
      ttft: `${p.metrics.ttftMs + Math.round((Math.random() - 0.5) * 6)}ms`,
      tpot: `${p.metrics.tpotMs}ms`,
      tps: `${p.metrics.tps} tok/s`,
      apc: `${p.metrics.apcHitPct}%`,
    },
  });

  renderAll();
  const stream = document.getElementById('review-chat-stream');
  if (stream) stream.scrollTop = stream.scrollHeight;
}

function createNewTaskFromDrawer() {
  const form = ctx.ui.drawer?.form;
  if (!form) return;
  const node = ctx.state.nodes.find((n) => n.id === form.nodeId) || ctx.state.nodes[0];
  const newId = `xf-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${String(ctx.state.pipelines.length + 1).padStart(2, '0')}`;
  const isDay0 = form.preflightState === 'unsupported';
  const modelName = form.modelPath.split('/').filter(Boolean).pop() || form.modelType;

  const newPipe = {
    id: newId,
    name: `${modelName} · ${node.gpuModel.split(' ')[0]} ${form.precision.toUpperCase()} TP${form.worldSize}`,
    modelFamily: form.modelType.includes('qwen') ? 'Qwen4' : form.modelType.includes('deepseek') ? 'DeepSeek-V4.1' : 'Day-0 New',
    modelPath: form.modelPath,
    baseImage: form.baseImage,
    engineVersion: isDay0 ? 'XEngine main + Agent Day-0 Runner' : 'XEngine main@ff85b8d',
    nodeId: node.id,
    nodeName: node.name,
    backend: node.backend,
    hardwareLabel: `${form.worldSize}× ${node.gpuModel.replace(/\s*\(.+\)/, '')}`,
    precision: form.precision.toUpperCase(),
    stage: isDay0 ? 'agent_optimizing' : 'verifying',
    stageProgress: isDay0 ? 25 : 40,
    gateStatus: 'running',
    humanReviewStatus: 'not_ready',
    owner: '杨家玮',
    updatedAt: nowStamp(),
    reportId: `RCP-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${ctx.state.reports.length + 45}`,
    baselineReportId: form.baselineReportId,
    sandboxEndpoint: `http://${node.sshHost}:18090/v1`,
    metrics: { ttftMs: 145, ttftDelta: -10.2, tpotMs: 9.8, tpotDelta: -12.4, tps: 102.0, tpsDelta: +14.2, itlP99Ms: 18.0, apcHitPct: 92.0, logprobMaxDiff: 0.0065 },
    gates: [
      { name: '离线预检 (capabilities --json)', status: 'passed', detail: isDay0 ? '已自动切换至 AI Day-0 StepRunner 支线' : '支持矩阵匹配通过' },
      { name: 'Evalith Fail-Stop 门控与探针', status: 'running', detail: '正在沙箱容器执行 gate / needle / logprob-probe' },
    ],
    evolutionRounds: [
      { version: isDay0 ? 'v0 (Agent Day-0 Bring-up)' : 'v0 (初始候选)', status: 'running', tps: 102.0, ttft: 145, note: `关联基线 ${form.baselineReportId}` },
    ],
    patchDiff: isDay0
      ? `# AI Agent 正在基于 ${form.baseImage} 编写 ${form.modelType} 的 XEngine StepRunner 并对齐 HF Eager BF16 输出`
      : `# 等待 Evalith 基准验证完成后启动 Evolith 自动优化`,
    release: {
      imageTag: `registry.internal/xforge/xengine-${node.backend}:${modelName.toLowerCase()}`,
      privacyScan: 'pending',
      eulaPolicy: node.backend === 'sail' ? 'SAIL Overlay 增量层' : `${node.backend.toUpperCase()} 标准发布`,
      sizeGb: '≈ 24.0 GB',
    },
  };

  ctx.state.pipelines.unshift(newPipe);
  if (isDay0) {
    ctx.state.agentTasks.unshift({
      id: `AGT-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${String(ctx.state.agentTasks.length + 1).padStart(2, '0')}`,
      pipelineId: newId,
      title: `Day-0 新模型 ${modelName} 编写 StepRunner 并跑通验证闭环`,
      triggerSource: '新建任务预检兜底（Day-0 支线）',
      userFeedback: `基础镜像 ${form.baseImage} 无法直接跑通 ${form.modelType}，请先以 HF Eager BF16 对齐逐层输出编写 XEngine v0 Runner，再走 Evalith 门控。`,
      status: 'running',
      loadedReports: [form.baselineReportId],
      currentStep: 2,
      steps: [
        { title: '复用基础环境并提取 HF Eager BF16 参考 logits', status: 'done', time: nowStamp().slice(11), detail: `已在 ${form.baseImage} 容器中录得逐层基准输出。` },
        { title: 'AI 编写 XEngine StepRunner 与权重映射', status: 'active', time: '进行中', detail: `正在生成 ${form.modelType}_${node.backend}.py 并核对数值误差。` },
        { title: 'Evalith 门控验收并立 v0 标尺', status: 'pending', time: '待执行', detail: '通过 gate + logprob-probe 后签发 v0 ReceiptV1。' },
        { title: '推送至人工验收台确认', status: 'pending', time: '待执行', detail: '等待人工实测签核。' },
      ],
      abbaResult: {
        roundsCompleted: 0,
        roundsTotal: 3,
        baselineItlP99: 'Day-0 首次建标',
        candidateItlP99: '对齐中',
        jsonTruncRate: '待验证',
        throughputImpact: '对齐后建基线',
      },
      patchDiff: `+++ b/worker/xengine_worker/runners/${form.modelType}_${node.backend}.py\n+# Auto-generated Day-0 StepRunner scaffold (aligned with HF Eager BF16)`,
    });
  }

  saveState(ctx.state);
  ctx.ui.drawer = null;
  navigate(isDay0 ? 'agent' : 'pipelines');
  showToast(`任务 ${newId} 已提交并启动！`, 'success');
}

// ── Global Event Delegation ──

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-nav],[data-open-pipeline],[data-open-report],[data-open-release],[data-open-compare],[data-open-new-task],[data-close-overlay],[data-drawer-tab],[data-copy],[data-pf-pill],[data-pf-backend],[data-pf-actionable],[data-pf-clear-chip],[data-pf-clear-all],[data-rf-tab],[data-rf-clear],[data-toggle-baseline],[data-clear-report-sel],[data-approve-pipeline],[data-goto-review],[data-goto-agent],[data-dispatch-fix],[data-submit-drawer-feedback],[data-submit-review-issue],[data-select-review],[data-send-preset],[data-send-chat],[data-fill-feedback],[data-select-agent],[data-toggle-agent-pause],[data-advance-agent],[data-download-report],[data-download-release],[data-download-bundle],[data-compute-tab],[data-run-preflight],[data-create-task-submit],[data-toggle-theme],[data-set-brand],[data-refresh-toast]');
  if (!el) return;

  if (el.dataset.nav) {
    if (el.dataset.navFilter) {
      ctx.ui.pipelineFilters.pill = el.dataset.navFilter === 'verifying' ? 'running' : 'all';
    }
    navigate(el.dataset.nav);
    return;
  }

  if (el.dataset.openPipeline) {
    ctx.ui.drawer = { type: 'pipeline', id: el.dataset.openPipeline, tab: el.dataset.drawerInitTab || 'overview' };
    renderOverlays(ctx);
    return;
  }

  if (el.dataset.openReport) {
    ctx.ui.drawer = { type: 'report', id: el.dataset.openReport, tab: 'summary' };
    renderOverlays(ctx);
    return;
  }

  if (el.dataset.openRelease) {
    ctx.ui.drawer = { type: 'release', id: el.dataset.openRelease };
    renderOverlays(ctx);
    return;
  }

  if (el.dataset.openCompare) {
    if (ctx.ui.selectedReportIds.length === 2) {
      ctx.ui.drawer = { type: 'compare', ids: [...ctx.ui.selectedReportIds] };
      renderOverlays(ctx);
    }
    return;
  }

  if (el.dataset.openNewTask) {
    ctx.ui.drawer = { type: 'new-task' };
    renderOverlays(ctx);
    return;
  }

  if (el.dataset.closeOverlay) {
    if (el.dataset.closeOverlay === 'drawer') ctx.ui.drawer = null;
    if (el.dataset.closeOverlay === 'modal') ctx.ui.modal = null;
    renderOverlays(ctx);
    return;
  }

  if (el.dataset.drawerTab && ctx.ui.drawer) {
    ctx.ui.drawer.tab = el.dataset.drawerTab;
    renderOverlays(ctx);
    return;
  }

  if (el.dataset.copy) {
    navigator.clipboard?.writeText(el.dataset.copy).catch(() => {});
    showToast('已复制到剪贴板', 'success');
    return;
  }

  if (el.dataset.pfPill) { ctx.ui.pipelineFilters.pill = el.dataset.pfPill; renderPage(); return; }
  if (el.dataset.pfBackend) { ctx.ui.pipelineFilters.backend = el.dataset.pfBackend; renderPage(); return; }
  if (el.dataset.pfActionable) { ctx.ui.pipelineFilters.onlyActionable = !ctx.ui.pipelineFilters.onlyActionable; renderPage(); return; }
  if (el.dataset.pfClearChip) {
    const k = el.dataset.pfClearChip;
    if (k === 'q') ctx.ui.pipelineFilters.q = '';
    if (k === 'modelFamily') ctx.ui.pipelineFilters.modelFamily = 'all';
    if (k === 'onlyActionable') ctx.ui.pipelineFilters.onlyActionable = false;
    renderPage();
    return;
  }
  if (el.dataset.pfClearAll) {
    ctx.ui.pipelineFilters = { pill: 'all', backend: 'all', modelFamily: 'all', q: '', onlyActionable: false };
    renderPage();
    return;
  }

  if (el.dataset.rfTab) { ctx.ui.reportFilters.tab = el.dataset.rfTab; renderPage(); return; }
  if (el.dataset.rfClear) { ctx.ui.reportFilters = { tab: 'all', backend: 'all', q: '' }; renderPage(); return; }
  if (el.dataset.clearReportSel) { ctx.ui.selectedReportIds = []; renderPage(); return; }

  if (el.dataset.toggleBaseline) {
    const r = ctx.state.reports.find((x) => x.id === el.dataset.toggleBaseline);
    if (r) {
      r.isAgentBaseline = !r.isAgentBaseline;
      saveState(ctx.state);
      renderAll();
      showToast(r.isAgentBaseline ? `已将 ${r.id} 设为下轮 Agent 默认基线` : `已取消 ${r.id} 的默认基线绑定`, 'info');
    }
    return;
  }

  if (el.dataset.approvePipeline) { approvePipeline(el.dataset.approvePipeline); return; }

  if (el.dataset.gotoReview) {
    ctx.ui.drawer = null;
    ctx.ui.reviewSelectedId = el.dataset.gotoReview;
    navigate('review');
    return;
  }

  if (el.dataset.gotoAgent) {
    ctx.ui.drawer = null;
    const t = ctx.state.agentTasks.find((x) => x.pipelineId === el.dataset.gotoAgent);
    if (t) ctx.ui.agentSelectedId = t.id;
    navigate('agent');
    return;
  }

  if (el.dataset.dispatchFix) {
    const p = ctx.state.pipelines.find((x) => x.id === el.dataset.dispatchFix);
    submitFeedbackToAgent(el.dataset.dispatchFix, p?.failureDiagnostics?.fact || '修复门控 Fail-Stop 异常并重新回归验证');
    return;
  }

  if (el.dataset.submitDrawerFeedback) {
    const box = document.getElementById('drawer-feedback-input');
    submitFeedbackToAgent(el.dataset.submitDrawerFeedback, box?.value);
    return;
  }

  if (el.dataset.submitReviewIssue) {
    const box = document.getElementById('review-feedback-box');
    submitFeedbackToAgent(el.dataset.submitReviewIssue, box?.value);
    return;
  }

  if (el.dataset.selectReview) { ctx.ui.reviewSelectedId = el.dataset.selectReview; renderPage(); return; }

  if (el.dataset.sendPreset) {
    const presets = {
      needle: '请从前文 32K 日志片段中准确提取出第 4 节点在 14:22:09 的 KV Cache 驱逐原因与对应 request_id，并以 JSON 输出。',
      tool: '调用 get_gpu_telemetry(node="gpu-sm120-5090-01", slots=[0,1]) 与 check_apc_hit_rate，确保返回严格合法 JSON，无多余前后缀。',
      concurrency: '给出快速排序的 Rust 无 unsafe 实现，并解释在多线程批处理下的内存对齐注意事项（对比单路输出是否逐字一致）。',
    };
    sendSandboxChat(el.dataset.pipelineId, presets[el.dataset.sendPreset]);
    return;
  }

  if (el.dataset.sendChat) {
    const input = document.getElementById('review-chat-input');
    sendSandboxChat(el.dataset.sendChat, input?.value);
    return;
  }

  if (el.dataset.fillFeedback) {
    const box = document.getElementById('review-feedback-box');
    if (box) {
      box.value = box.value ? `${box.value}\n${el.dataset.fillFeedback}` : el.dataset.fillFeedback;
      box.focus();
    }
    return;
  }

  if (el.dataset.selectAgent) { ctx.ui.agentSelectedId = el.dataset.selectAgent; renderPage(); return; }

  if (el.dataset.toggleAgentPause) {
    const t = ctx.state.agentTasks.find((x) => x.id === el.dataset.toggleAgentPause);
    if (t) {
      t.status = t.status === 'running' ? 'paused' : 'running';
      saveState(ctx.state);
      renderAll();
      showToast(t.status === 'running' ? `已恢复 Agent 任务 ${t.id}` : `已暂停 Agent 任务 ${t.id}`, 'info');
    }
    return;
  }

  if (el.dataset.advanceAgent) { advanceAgentToReview(el.dataset.advanceAgent); return; }

  if (el.dataset.downloadReport) {
    const r = ctx.state.reports.find((x) => x.id === el.dataset.downloadReport);
    if (r) {
      triggerFileDownload(`${r.id}.receipt.v1.json`, JSON.stringify({ schema: 'evalith.receipt.v1', ...r }, null, 2), 'application/json');
      showToast(`已导出验证报告 ${r.id}.receipt.v1.json`, 'success');
    }
    return;
  }

  if (el.dataset.downloadRelease) {
    const rel = ctx.state.releases.find((x) => x.id === el.dataset.downloadRelease);
    if (rel) {
      triggerFileDownload(`${rel.name.replace(/[:/]/g, '-')}-compose.yaml`, rel.composeYaml, 'text/yaml');
      showToast(`已下载 ${rel.name} 一键部署包 (docker-compose.yaml)`, 'success');
    }
    return;
  }

  if (el.dataset.downloadBundle) {
    const p = ctx.state.pipelines.find((x) => x.id === el.dataset.downloadBundle);
    if (p) {
      const yaml = `services:\n  xengine:\n    image: ${p.release.imageTag}\n    ports:\n      - "8000:8000"\n    volumes:\n      - ${p.modelPath}:/model:ro\n    command: xengine-serve --model-dir /model --backend ${p.backend} --enable-apc --port 8000\n`;
      triggerFileDownload(`xforge-bundle-${p.id}.yaml`, yaml, 'text/yaml');
      showToast(`已导出部署包 xforge-bundle-${p.id}.yaml`, 'success');
    }
    return;
  }

  if (el.dataset.computeTab) { ctx.ui.computeTab = el.dataset.computeTab; renderPage(); return; }

  if (el.dataset.runPreflight && ctx.ui.drawer?.form) {
    const form = ctx.ui.drawer.form;
    form.preflightState = form.modelType === 'day0_new_arch_70b' ? 'unsupported' : 'passed';
    renderOverlays(ctx);
    showToast(form.preflightState === 'passed' ? '离线预检通过：XEngine 原生支持该组合' : '预检提示：Day-0 新模型需勾选 AI 编写 StepRunner 支线', form.preflightState === 'passed' ? 'success' : 'warning');
    return;
  }

  if (el.dataset.createTaskSubmit) { createNewTaskFromDrawer(); return; }

  if (el.dataset.toggleTheme) {
    ctx.ui.theme = ctx.ui.theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem('xforge_theme', ctx.ui.theme);
    renderAll();
    return;
  }

  if (el.dataset.setBrand) {
    ctx.ui.brand = el.dataset.setBrand;
    localStorage.setItem('xforge_brand', ctx.ui.brand);
    renderAll();
    showToast('已切换品牌主色令牌', 'info');
    return;
  }

  if (el.dataset.refreshToast) {
    showToast(el.dataset.refreshToast, 'info');
  }
});

// Input & Select bindings
document.addEventListener('input', (e) => {
  const t = e.target;
  if (t.dataset.pfSearch) { ctx.ui.pipelineFilters.q = t.value; renderPage(); restoreFocus('[data-pf-search]', t.value.length); return; }
  if (t.dataset.rfSearch) { ctx.ui.reportFilters.q = t.value; renderPage(); restoreFocus('[data-rf-search]', t.value.length); return; }
  if (t.dataset.matrixSearch) { ctx.ui.matrixQuery = t.value; renderPage(); restoreFocus('[data-matrix-search]', t.value.length); return; }
  if (t.dataset.newtaskField && ctx.ui.drawer?.form) {
    ctx.ui.drawer.form[t.dataset.newtaskField] = t.value;
    if (['nodeId', 'modelType', 'precision', 'worldSize'].includes(t.dataset.newtaskField)) {
      ctx.ui.drawer.form.preflightState = 'idle';
      renderOverlays(ctx);
    }
  }
});

document.addEventListener('change', (e) => {
  const t = e.target;
  if (t.dataset.pfModel) { ctx.ui.pipelineFilters.modelFamily = t.value; renderPage(); return; }
  if (t.dataset.rfBackend) { ctx.ui.reportFilters.backend = t.value; renderPage(); return; }
  if (t.dataset.toggleReportSel) {
    const id = t.dataset.toggleReportSel;
    if (t.checked) {
      if (ctx.ui.selectedReportIds.length >= 2) {
        ctx.ui.selectedReportIds.shift();
      }
      ctx.ui.selectedReportIds.push(id);
    } else {
      ctx.ui.selectedReportIds = ctx.ui.selectedReportIds.filter((x) => x !== id);
    }
    renderPage();
    return;
  }
  if (t.dataset.newtaskField && ctx.ui.drawer?.form) {
    ctx.ui.drawer.form[t.dataset.newtaskField] = t.value;
    ctx.ui.drawer.form.preflightState = 'idle';
    renderOverlays(ctx);
    return;
  }
  if (t.dataset.newtaskCheck && ctx.ui.drawer?.form) {
    ctx.ui.drawer.form[t.dataset.newtaskCheck] = t.checked;
    renderOverlays(ctx);
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && (ctx.ui.modal || ctx.ui.drawer)) {
    closeAllOverlays(ctx);
    return;
  }
  if (e.key === 'Enter' && e.target.dataset?.chatEnter) {
    e.preventDefault();
    sendSandboxChat(e.target.dataset.chatEnter, e.target.value);
  }
});

function restoreFocus(selector, caretPos) {
  const next = document.querySelector(selector);
  if (next) {
    next.focus();
    try { next.setSelectionRange(caretPos, caretPos); } catch (_) {}
  }
}

// Topbar static controls
document.getElementById('sidebar-toggle-btn').addEventListener('click', () => {
  if (window.innerWidth <= 1024) {
    ctx.ui.mobileMenuOpen = !ctx.ui.mobileMenuOpen;
  } else {
    ctx.ui.sidebarCollapsed = !ctx.ui.sidebarCollapsed;
  }
  renderTopbar();
});

document.getElementById('mobile-backdrop').addEventListener('click', () => {
  ctx.ui.mobileMenuOpen = false;
  renderTopbar();
});

document.getElementById('topbar-theme-btn').addEventListener('click', () => {
  ctx.ui.theme = ctx.ui.theme === 'dark' ? 'light' : 'dark';
  localStorage.setItem('xforge_theme', ctx.ui.theme);
  renderAll();
});

document.getElementById('topbar-reset-btn').addEventListener('click', () => {
  ctx.state = resetState();
  ctx.ui.selectedReportIds = [];
  ctx.ui.chatHistory = {};
  ctx.ui.drawer = null;
  renderAll();
  showToast('已重置演示数据至初始状态', 'info');
});

window.addEventListener('hashchange', () => {
  ctx.ui.route = parseHashRoute();
  renderAll();
});

// Initial render
renderAll();
