// XForge Main Application Controller — Full Phase 1 Real FastAPI + SQLite Integration
import { icon } from './components/icons.js';
import {
  closeAllOverlays,
  renderAgentEventItem,
  renderAgentGateBar,
  renderOverlays,
  showToast,
} from './components/overlays.js';
import { escapeHtml } from './components/primitives.js';
import { api } from './data/api.js';
import { renderAgent } from './pages/agent.js';
import { renderAiModels } from './pages/aiModels.js';
import { renderComponents } from './pages/components.js';
import { renderDashboard } from './pages/dashboard.js';
import { renderDesignSystem } from './pages/designSystem.js';
import { renderMachines } from './pages/machines.js';
import { renderReleases } from './pages/releases.js';
import { renderReports } from './pages/reports.js';
import { PRESET_PROMPTS, renderReview } from './pages/review.js';
import {
  buildSuiteScenarioTitle,
  buildSuiteSpecPayload,
  EVALITH_GATE_TEMPLATES,
  initCampaignForm,
  initCompetitorForm,
  initRoundForm,
  initSuiteForm,
  initTaskForm,
  MODE_CARDS,
  renderTasks,
  SCENARIO_QUICK_PRESETS,
} from './pages/tasks.js';
import { renderWeights } from './pages/weights.js';

const NAV_GROUPS = [
  {
    label: null,
    items: [
      { id: 'dashboard', label: '工作台', icon: 'dashboard', groupTitle: '工作台' },
    ],
  },
  {
    label: '资产筹备',
    items: [
      { id: 'machines', label: '算力机器', icon: 'compute', groupTitle: '资产筹备', badgeKey: 'machinesCount', badgeInfo: true },
      { id: 'weights', label: '模型权重', icon: 'server', groupTitle: '资产筹备', badgeKey: 'weightsCount', badgeInfo: true },
      { id: 'components', label: '组件与环境', icon: 'gitCommit', groupTitle: '资产筹备', badgeKey: 'compCount', badgeInfo: true },
      { id: 'ai-models', label: 'AI 模型配置', icon: 'sparkles', groupTitle: '资产筹备', badgeKey: 'aiModelsCount', badgeInfo: true },
    ],
  },
  {
    label: '任务与验收',
    items: [
      { id: 'tasks', label: '优化项目', icon: 'pipelines', groupTitle: '任务与验收', badgeKey: 'runningTasks', badgeInfo: true },
      { id: 'review', label: '人工验收台', icon: 'review', groupTitle: '任务与验收', badgeKey: 'pendingReview' },
      { id: 'reports', label: '验证报告库', icon: 'reports', groupTitle: '任务与验收' },
      { id: 'agent', label: '问题库与 Agent', icon: 'agent', groupTitle: '任务与验收', badgeKey: 'openIssues' },
    ],
  },
  {
    label: '交付与规范',
    items: [
      { id: 'releases', label: '镜像交付中心', icon: 'releases', groupTitle: '交付与规范' },
      { id: 'design-system', label: '设计规范 v4.0', icon: 'palette', groupTitle: '交付与规范' },
    ],
  },
];

const ALL_NAV_ITEMS = NAV_GROUPS.flatMap((g) => g.items);

async function copyTextToClipboard(text, anchorEl = null) {
  const val = String(text ?? '');
  if (!val) return false;
  if (window.isSecureContext && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(val);
      return true;
    } catch {
      // Fallback to execCommand below
    }
  }
  const ta = document.createElement('textarea');
  ta.value = val;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.top = '-9999px';
  ta.style.left = '-9999px';
  ta.style.opacity = '0';
  const mount = anchorEl?.closest?.('.modal, .drawer') || document.body;
  mount.appendChild(ta);
  let ok = false;
  try {
    ta.focus({ preventScroll: true });
    ta.select();
    ta.setSelectionRange(0, val.length);
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  } finally {
    ta.remove();
  }
  return ok;
}

const ctx = {
  data: {
    serverTimeUtc: '',
    machines: [],
    weights: [],
    providers: [],
    providerPresets: [],
    aiModels: [],
    roleBindings: [],
    componentVersions: [],
    baseImages: [],
    offlineEnvs: [],
    evolutionExports: [],
    campaigns: [],
    tasks: [],
    sandboxes: [],
    releases: [],
    evalithSuites: [],
    receipts: [],
    issues: [],
    supportMatrix: [],
    profiles: [],
    dockerfiles: [],
    catalogMeta: {},
    catalogUpdatedAt: null,
    assetReadiness: null,
    builtinRoot: '',
  },
  ui: {
    loaded: false,
    loadError: null,
    busyKey: null,
    route: parseHashRoute(),
    theme: localStorage.getItem('xforge_theme') || 'light',
    brand: localStorage.getItem('xforge_brand') || 'default',
    sidebarCollapsed: false,
    mobileMenuOpen: false,
    drawer: null,
    modal: null,
    computeTab: 'machines',
    machineFilters: { backend: 'all', auth: 'all', q: '' },
    matrixQuery: '',
    weightFilters: { status: 'all', machineId: 'all', q: '' },
    aiTab: 'models',
    aiQuery: '',
    aiProviderFilter: 'all',
    compTab: 'packages',
    compKindFilter: 'all',
    imgCheckMachineId: '',
    imgCheckResults: {},
    envDeployMachineId: '',
    readinessMachineId: '',
    readinessResults: {},
    releaseTab: 'evolution',
    taskView: parseTaskSubpage() === 'new' ? 'create' : 'campaigns',
    taskSubpage: parseTaskSubpage(),
    activeCampaignId: null,
    taskForm: null,
    taskFilter: 'all',
    reportFilters: { tab: 'all', schema: 'all', q: '' },
    selectedReportIds: [],
    reviewSelectedId: null,
    reviewSandboxId: undefined,
    reviewQuery: '',
    sandboxEndpoint: localStorage.getItem('xforge_sandbox_endpoint') || '',
    sandboxModel: localStorage.getItem('xforge_sandbox_model') || '',
    chatHistory: {},
    issueQuery: '',
    agentEventsByRun: {},
  },
  renderOverlays() {
    renderOverlays(ctx);
    syncDay0EventStream();
  },
};

let _day0EventSource = null;
let _day0StreamRunId = '';

function stopDay0EventStream() {
  if (_day0EventSource) {
    try { _day0EventSource.close(); } catch { /* ignore */ }
    _day0EventSource = null;
  }
  _day0StreamRunId = '';
}

function appendAgentEventToDom(runId, ev) {
  ctx.ui.agentEventsByRun = ctx.ui.agentEventsByRun || {};
  const list = ctx.ui.agentEventsByRun[runId] || [];
  if (list.some((x) => x.id === ev.id)) return;
  list.push(ev);
  ctx.ui.agentEventsByRun[runId] = list;

  const tl = document.querySelector(`[data-agent-timeline="${CSS.escape(runId)}"]`);
  if (tl) {
    if (list.length === 1) tl.innerHTML = '';
    tl.insertAdjacentHTML('beforeend', renderAgentEventItem(ev));
    tl.scrollTop = tl.scrollHeight;
  }
  const cntEl = document.querySelector(`[data-agent-ev-count="${CSS.escape(runId)}"]`);
  if (cntEl) cntEl.textContent = `${list.length} 条事件`;
  if (ev.event_type === 'gate_check') {
    const gb = document.querySelector(`[data-agent-gate-bar="${CSS.escape(runId)}"]`);
    if (gb) gb.innerHTML = renderAgentGateBar(list);
  }
}

async function syncDay0EventStream() {
  const isFullWs = ctx.ui.route === 'tasks' && ctx.ui.taskView === 'task-detail' && Boolean(ctx.ui.activeTaskId);
  const isDrawer = ctx.ui.drawer?.type === 'task-detail';
  if (!isFullWs && !isDrawer) {
    stopDay0EventStream();
    return;
  }
  const taskId = isFullWs ? ctx.ui.activeTaskId : ctx.ui.drawer.id;
  const t = (ctx.data.tasks || []).find((x) => x.id === taskId);
  if (!t) {
    stopDay0EventStream();
    return;
  }
  const runs = (ctx.data.day0Runs || [])
    .filter((r) => r.task_id === t.id)
    .sort((a, b) => (b.attempt_no || 0) - (a.attempt_no || 0));
  const wantedRunId = isFullWs ? ctx.ui.activeDay0RunId : ctx.ui.drawer?.day0RunId;
  const activeRunId = wantedRunId && runs.some((r) => r.id === wantedRunId)
    ? wantedRunId
    : runs[0]?.id;
  const activeRun = runs.find((r) => r.id === activeRunId);
  if (!activeRun) {
    stopDay0EventStream();
    return;
  }

  const runId = activeRun.id;
  const isRunning = ['queued', 'running'].includes(activeRun.status);

  if (!isRunning) {
    if (_day0StreamRunId === runId) stopDay0EventStream();
    if (!ctx.ui.agentEventsByRun[runId]) {
      try {
        const evs = await api.getDay0Events(runId, 0);
        ctx.ui.agentEventsByRun[runId] = evs || [];
        if (ctx.ui.route === 'tasks' && ctx.ui.taskView === 'task-detail') renderPage();
        else if (ctx.ui.drawer?.type === 'task-detail') renderOverlays(ctx);
      } catch { /* ignore */ }
    }
    return;
  }

  if (_day0StreamRunId === runId && _day0EventSource) return;
  stopDay0EventStream();
  _day0StreamRunId = runId;

  const existing = ctx.ui.agentEventsByRun[runId] || [];
  const lastId = existing.length ? existing[existing.length - 1].id : 0;
  const es = new EventSource(api.getDay0StreamUrl(runId, lastId));
  _day0EventSource = es;

  es.onmessage = (msg) => {
    try {
      const ev = JSON.parse(msg.data);
      appendAgentEventToDom(runId, ev);
      if (ev.event_type === 'done' || ev.event_type === 'paused') {
        stopDay0EventStream();
        reloadBootstrap(true).then(() => {
          if (ctx.ui.route === 'tasks' && ctx.ui.taskView === 'task-detail') renderPage();
          else if (ctx.ui.drawer?.type === 'task-detail') renderOverlays(ctx);
          syncDay0EventStream();
        }).catch(() => {});
      }
    } catch { /* ignore */ }
  };
  es.addEventListener('end', () => {
    stopDay0EventStream();
    reloadBootstrap(true).then(() => {
      if (ctx.ui.route === 'tasks' && ctx.ui.taskView === 'task-detail') renderPage();
      else if (ctx.ui.drawer?.type === 'task-detail') renderOverlays(ctx);
    }).catch(() => {});
  });
  es.onerror = () => {
    const stillOpen = (ctx.ui.route === 'tasks' && ctx.ui.taskView === 'task-detail') || ctx.ui.drawer?.type === 'task-detail';
    if (!stillOpen) stopDay0EventStream();
  };
}

function parseHashRoute() {
  const hash = (window.location.hash || '#dashboard').replace(/^#\/?/, '').split('?')[0];
  const base = hash.split('/')[0];
  return ALL_NAV_ITEMS.some((i) => i.id === base) ? base : 'dashboard';
}

function parseTaskSubpage() {
  const hash = (window.location.hash || '').replace(/^#\/?/, '').split('?')[0];
  return hash === 'tasks/new' ? 'new' : null;
}

function applyTheme() {
  document.documentElement.setAttribute('data-theme', ctx.ui.theme);
  if (ctx.ui.brand === 'default') document.documentElement.removeAttribute('data-brand');
  else document.documentElement.setAttribute('data-brand', ctx.ui.brand);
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

async function reloadBootstrap(silent = false) {
  try {
    ctx.data = await api.bootstrap();
    ctx.ui.loaded = true;
    ctx.ui.loadError = null;
    renderAll();
  } catch (err) {
    ctx.ui.loadError = err.message;
    renderAll();
    if (!silent) showToast(`加载后端数据失败：${err.message}`, 'error');
  }
}

function renderSidebar() {
  const pendingReview = ctx.data.receipts.filter((r) => !r.signoff || r.signoff.status === 'pending').length;
  const openIssues = ctx.data.issues.filter((i) => i.status !== 'resolved').length;
  const badges = {
    machinesCount: ctx.data.machines.length,
    weightsCount: ctx.data.weights.length,
    compCount: (ctx.data.componentVersions || []).length,
    aiModelsCount: ctx.data.aiModels.length,
    runningTasks: (ctx.data.tasks || []).filter((t) => ['queued', 'running'].includes(t.status)).length,
    pendingReview: pendingReview > 99 ? '99+' : pendingReview,
    openIssues,
  };

  document.getElementById('sidebar-nav').innerHTML = NAV_GROUPS.map((g) => `
    <div class="nav-group">
      ${g.label ? `<div class="nav-group-label">${escapeHtml(g.label)}</div>` : ''}
      ${g.items.map((item) => {
        const active = ctx.ui.route === item.id && !(item.id === 'tasks' && ctx.ui.taskSubpage === 'new');
        const cnt = item.badgeKey ? badges[item.badgeKey] : 0;
        const subHtml = item.id === 'tasks' ? `
          <button type="button" class="nav-item nav-subitem ${ctx.ui.route === 'tasks' && ctx.ui.taskSubpage === 'new' ? 'active' : ''}" data-open-task-form="1" title="新建并启动任务" aria-current="${ctx.ui.route === 'tasks' && ctx.ui.taskSubpage === 'new' ? 'page' : 'false'}">
            ${icon('play', 13)}
            <span class="nav-item-label">新建并启动任务</span>
          </button>
        ` : '';
        return `
          <button type="button" class="nav-item ${active ? 'active' : ''}" data-nav="${item.id}" title="${escapeHtml(item.label)}" aria-current="${active ? 'page' : 'false'}">
            ${icon(item.icon, 16)}
            <span class="nav-item-label">${escapeHtml(item.label)}</span>
            ${cnt ? `<span class="nav-item-badge ${item.badgeInfo ? 'is-info' : ''}">${cnt}</span>` : ''}
          </button>
          ${subHtml}
        `;
      }).join('')}
    </div>
  `).join('');
}

function renderTopbar() {
  const item = ALL_NAV_ITEMS.find((i) => i.id === ctx.ui.route) || ALL_NAV_ITEMS[0];
  const bc = document.getElementById('topbar-breadcrumb');
  if (ctx.ui.route === 'tasks' && ctx.ui.taskSubpage === 'new') {
    bc.innerHTML = `<span>${escapeHtml(item.groupTitle)}</span><span class="topbar-breadcrumb-sep">/</span><button type="button" class="cell-primary-link" style="font-size:inherit;" data-close-task-create="1">${escapeHtml(item.label)}</button><span class="topbar-breadcrumb-sep">/</span><span class="topbar-breadcrumb-current">新建并启动任务</span>`;
  } else {
    bc.innerHTML = item.groupTitle === item.label
      ? `<span class="topbar-breadcrumb-current">${escapeHtml(item.label)}</span>`
      : `<span>${escapeHtml(item.groupTitle)}</span><span class="topbar-breadcrumb-sep">/</span><span class="topbar-breadcrumb-current">${escapeHtml(item.label)}</span>`;
  }

  document.getElementById('topbar-theme-btn').innerHTML = `${icon(ctx.ui.theme === 'dark' ? 'sun' : 'moon', 15)} <span>${ctx.ui.theme === 'dark' ? '亮色' : '暗色'}</span>`;

  const shell = document.getElementById('app-shell');
  shell.classList.toggle('sidebar-collapsed', ctx.ui.sidebarCollapsed);
  shell.classList.toggle('mobile-sidebar-open', ctx.ui.mobileMenuOpen);
}

function renderPage() {
  const root = document.getElementById('page-root');
  if (ctx.ui.loadError) {
    root.innerHTML = `<div class="page-body"><div class="alert-box tone-error"><div class="alert-content"><div class="alert-title">无法连接 XForge 后端 API</div><div class="alert-desc">${escapeHtml(ctx.ui.loadError)}</div></div><button type="button" class="btn btn-sm" data-reload-all="1">重试</button></div></div>`;
    return;
  }
  if (!ctx.ui.loaded) {
    root.innerHTML = `<div class="page-body"><div class="card-l2-padded text-sm text-muted">正在加载 XForge SQLite 数据库…</div></div>`;
    return;
  }
  switch (ctx.ui.route) {
    case 'dashboard': root.innerHTML = renderDashboard(ctx); break;
    case 'machines': root.innerHTML = renderMachines(ctx); break;
    case 'weights': root.innerHTML = renderWeights(ctx); break;
    case 'components': root.innerHTML = renderComponents(ctx); break;
    case 'ai-models': root.innerHTML = renderAiModels(ctx); break;
    case 'tasks': root.innerHTML = renderTasks(ctx); break;
    case 'review': root.innerHTML = renderReview(ctx); break;
    case 'reports': root.innerHTML = renderReports(ctx); break;
    case 'agent': root.innerHTML = renderAgent(ctx); break;
    case 'releases': root.innerHTML = renderReleases(ctx); break;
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

function navigate(routeId, subpage = null) {
  if (!ALL_NAV_ITEMS.some((i) => i.id === routeId)) return;
  ctx.ui.route = routeId;
  ctx.ui.taskSubpage = routeId === 'tasks' ? subpage : null;
  if (routeId === 'tasks') {
    if (subpage === 'new') ctx.ui.taskView = 'create';
    else if (ctx.ui.taskView === 'create') ctx.ui.taskView = 'campaigns';
  }
  ctx.ui.mobileMenuOpen = false;
  const targetHash = routeId === 'tasks' && subpage === 'new' ? '#tasks/new' : `#${routeId}`;
  if (window.location.hash !== targetHash) history.replaceState(null, '', targetHash);
  renderAll();
}

function openDeleteModal(kind, id, name) {
  const descMap = {
    machine: `确定删除算力机器「${name}」？若其下仍关联模型权重，后端会拦截删除以保护引用完整性。`,
    weight: `确定从平台解除模型权重「${name}」的登记？此操作仅删除数据库记录，不会删除服务器磁盘上的权重文件。`,
    provider: `确定删除 AI 服务商「${name}」？其下挂载的全部可用 AI 模型配置也将一并删除。`,
    aimodel: `确定删除可用 AI 模型「${name}」？已绑定的 Agent 角色将自动置空。`,
    issue: `确定删除问题单「${name}」？删除后无法恢复。`,
    component: `确定删除组件版本「${name}」？`,
    image: `确定删除基础镜像配置「${name}」？（不会删除节点磁盘上的 Docker 镜像）`,
    task: `确定删除任务记录「${name}」？`,
    sandbox: `确定删除受管沙箱记录「${name}」？（若容器仍在运行，将一并停止并释放 GPU）`,
    release: `确定删除镜像交付记录「${name}」？（不会删除远端 OCI 仓库中已推送的镜像）`,
  };
  ctx.ui.modal = {
    title: '确认删除操作',
    bodyHtml: `<div class="text-sm text-muted">${escapeHtml(descMap[kind] || `确定删除 ${name}？`)}</div>`,
    footerHtml: `
      <button type="button" class="btn btn-danger" data-exec-delete="${kind}" data-delete-id="${escapeHtml(id)}">确认删除</button>
      <button type="button" class="btn" data-close-overlay="modal">取消</button>
    `,
  };
  renderOverlays(ctx);
}

// ── Global Event Delegation ──

document.addEventListener('click', async (e) => {
  // Backdrop direct click closes overlay without blocking child button clicks
  if (e.target && e.target.dataset && e.target.dataset.backdropClose) {
    if (e.target.dataset.backdropClose === 'modal') ctx.ui.modal = null;
    else ctx.ui.drawer = null;
    renderOverlays(ctx);
    return;
  }

  const el = e.target.closest('[data-nav],[data-reload-all],[data-refresh-local-catalog],[data-close-overlay],[data-drawer-tab],[data-copy],[data-compute-tab],[data-mf-backend],[data-open-machine-form],[data-open-machine-detail],[data-submit-machine],[data-probe-machine],[data-probe-storage],[data-pick-mount],[data-toggle-offload],[data-set-offload-val],[data-pick-tier-mount],[data-pick-sizing-tier],[data-pick-sizing],[data-toggle-sizing],[data-wf-status],[data-open-weight-form],[data-open-weight-detail],[data-submit-weight],[data-inspect-weight],[data-open-scan-weights],[data-exec-scan-weights],[data-import-scanned-weight],[data-ai-tab],[data-open-provider-form],[data-open-provider-preset],[data-apply-provider-preset],[data-submit-provider],[data-test-provider],[data-open-discover-models],[data-reload-discover-models],[data-discover-select-all],[data-discover-clear],[data-submit-import-models],[data-open-aimodel-form],[data-submit-aimodel],[data-toggle-aimodel],[data-test-aimodel],[data-test-all-aimodels],[data-comp-tab],[data-comp-kind-filter],[data-open-comp-form],[data-submit-comp],[data-resolve-comp],[data-verify-comp],[data-sync-comp-local],[data-load-builtin-comps],[data-set-default-comp],[data-open-image-form],[data-submit-image],[data-set-default-img],[data-exec-check-images],[data-open-scan-images],[data-exec-scan-images],[data-submit-scan-images],[data-open-load-tar],[data-submit-load-tar],[data-open-oenv-form],[data-submit-oenv],[data-verify-oenv],[data-deploy-oenv],[data-set-default-oenv],[data-exec-readiness],[data-open-init-evo-ws],[data-submit-init-evo-ws],[data-release-tab],[data-open-evo-export-form],[data-exec-inspect-evo-repo],[data-submit-evo-export],[data-open-evo-export-detail],[data-open-campaign-form],[data-select-campaign],[data-campaign-tab],[data-submit-campaign],[data-open-competitor-form],[data-edit-competitor],[data-parse-tester-report],[data-submit-competitor],[data-delete-competitor],[data-open-round-form],[data-edit-round],[data-submit-round],[data-mark-dead-end],[data-submit-dead-end],[data-launch-campaign-task],[data-open-suite-form],[data-suite-template],[data-suite-pick],[data-suite-toggle-gate],[data-suite-add-gate],[data-suite-remove-gate],[data-suite-cgate-pick],[data-suite-add-scenario],[data-suite-remove-scenario],[data-suite-sc-pick],[data-suite-toggle-agent-trace],[data-submit-suite],[data-delete-suite],[data-use-suite-for-task],[data-pick-subform],[data-pick-task],[data-task-view],[data-tf-tab],[data-open-task-form],[data-quick-launch-task],[data-close-task-create],[data-select-task-mode],[data-toggle-task-gpu],[data-submit-task],[data-open-task-detail],[data-close-task-workspace],[data-ws-tab],[data-ws-ev-filter],[data-select-ws-day0],[data-ws-pick-file],[data-ws-open-file],[data-select-day0-attempt],[data-promote-day0-run],[data-pause-day0-run],[data-resume-day0-run],[data-resume-cfg-effort],[data-resume-cfg-ctx],[data-resume-cfg-steps],[data-cancel-day0-run],[data-send-day0-steer],[data-open-day0-retry],[data-pick-day0-model],[data-pick-day0-cfg],[data-role-pick-primary],[data-role-pick-fallback],[data-role-pick-cfg],[data-day0-quick-feedback],[data-day0-rerender-prompt],[data-submit-day0-retry],[data-open-day0-prompt],[data-submit-day0-prompt],[data-jump-day0-round],[data-jump-task-issue],[data-retry-task],[data-jump-campaign],[data-jump-components],[data-cancel-task],[data-open-sandbox-form],[data-submit-sandbox],[data-check-sandbox],[data-open-sandbox-logs],[data-confirm-stop-sandbox],[data-exec-stop-sandbox],[data-open-release-form],[data-submit-release],[data-open-release-detail],[data-confirm-publish-release],[data-exec-publish-release],[data-download-compose],[data-rf-tab],[data-rf-schema-pill],[data-rf-clear],[data-clear-report-sel],[data-open-compare],[data-compare-pair],[data-open-receipt],[data-open-receipt-edit],[data-close-receipt-edit],[data-rcp-edit-pick],[data-submit-receipt-edit],[data-batch-delete-receipts],[data-open-import-receipt],[data-submit-import-receipt],[data-toggle-baseline],[data-download-report],[data-goto-review],[data-review-filter],[data-review-right-tab],[data-pick-review-sandbox],[data-select-review],[data-signoff-approve],[data-signoff-reset],[data-record-issue],[data-send-real-chat],[data-send-preset],[data-open-issue],[data-open-issue-form],[data-close-issue-subpage],[data-issue-sp-pick],[data-submit-issue-subpage],[data-issue-status-filter],[data-quick-issue-status],[data-submit-issue],[data-export-issue-md],[data-confirm-delete],[data-exec-delete],[data-toggle-theme],[data-set-brand]');
  if (!el) return;

  try {
    if (el.dataset.nav) { navigate(el.dataset.nav); return; }
    if (el.dataset.reloadAll) { await reloadBootstrap(); showToast('已刷新服务端最新数据', 'info'); return; }
    if (el.dataset.refreshLocalCatalog) {
      const comp = el.dataset.refreshLocalCatalog;
      await withBusy(`catalog:${comp}`, async () => {
        const res = await api.refreshLocalCatalog(comp);
        await reloadBootstrap();
        const m = (res.catalogMeta || {})[comp];
        if (comp !== 'all' && m && m.status !== 'ok') {
          showToast(m.message || '未检测到本地代码目录', 'warning', 4500);
        } else {
          showToast(
            comp === 'xengine'
              ? `已重新检测本地 XEngine：支持矩阵 ${res.supportMatrixCount} 条 · Dockerfile ${res.dockerfilesCount} 个`
              : comp === 'evolith'
                ? `已重新检测本地 Evolith：Profiles ${res.profilesCount} 条`
                : comp === 'evalith'
                  ? `已重新检测本地 Evalith：内置套件 ${res.evalithSuitesCount} 套`
                  : `已重新检测本地全部组件代码`,
            'success',
          );
        }
      });
      return;
    }
    if (el.dataset.closeOverlay) {
      if (el.dataset.closeOverlay === 'modal') ctx.ui.modal = null;
      else { ctx.ui.drawer = null; stopDay0EventStream(); }
      renderOverlays(ctx);
      return;
    }
    if (el.dataset.drawerTab && ctx.ui.drawer) { ctx.ui.drawer.tab = el.dataset.drawerTab; renderOverlays(ctx); return; }
    if (el.dataset.copy !== undefined) {
      const text = el.dataset.copy === '__pre__'
        ? (el.closest('.code-block')?.querySelector('pre')?.textContent ?? '')
        : el.dataset.copy;
      if (!text) { showToast('没有可复制的内容', 'warning'); return; }
      copyTextToClipboard(text, el).then((ok) => {
        showToast(ok ? '已复制到剪贴板' : '复制失败，请手动选中复制', ok ? 'success' : 'warning');
      });
      return;
    }

    // 1. Machines CRUD + Probe
    if (el.dataset.computeTab) { ctx.ui.computeTab = el.dataset.computeTab; renderPage(); return; }
    if (el.dataset.mfBackend) { ctx.ui.machineFilters.backend = el.dataset.mfBackend; renderPage(); return; }
    if (el.dataset.openMachineForm) { ctx.ui.drawer = { type: 'machine-form', id: el.dataset.openMachineForm }; renderOverlays(ctx); return; }
    if (el.dataset.openMachineDetail) { ctx.ui.drawer = { type: 'machine-detail', id: el.dataset.openMachineDetail }; renderOverlays(ctx); return; }

    if (el.dataset.submitMachine) {
      const f = ctx.ui.drawer?.form;
      if (!f?.name?.trim()) { showToast('请填写算力机器名称', 'warning'); return; }
      const isNew = el.dataset.submitMachine === 'new';
      const payload = {
        name: f.name.trim(),
        connection_mode: f.connection_mode,
        ssh_host: (f.ssh_host || '').trim(),
        ssh_port: Number(f.ssh_port) || 22,
        ssh_user: (f.ssh_user || '').trim(),
        ssh_auth_type: f.ssh_auth_type || 'key_path',
        backend: f.backend,
        hardware_summary: (f.hardware_summary || '').trim(),
        auth_status: f.auth_status,
        notes: (f.notes || '').trim(),
      };
      if (f.ssh_auth_type === 'key_path') payload.ssh_key_path = (f.ssh_key_path || '').trim();
      if (f.ssh_auth_type === 'key_paste' && (f.ssh_key_content || '').trim()) payload.ssh_key_content = f.ssh_key_content;
      if (f.ssh_auth_type === 'password' && (f.ssh_password || '').trim()) payload.ssh_password = f.ssh_password;
      if (isNew) await api.createMachine(payload);
      else await api.updateMachine(el.dataset.submitMachine, payload);
      ctx.ui.drawer = null;
      await reloadBootstrap(true);
      showToast('算力机器配置已保存到 SQLite', 'success');
      return;
    }

    if (el.dataset.probeMachine) {
      const id = el.dataset.probeMachine;
      ctx.ui.busyKey = `probe:${id}`;
      renderAll();
      const res = await api.probeMachine(id);
      ctx.ui.busyKey = null;
      await reloadBootstrap(true);
      showToast(res.ok ? `探测成功：${res.machine.hardware_summary || '节点在线'}` : `探测失败：${res.error}`, res.ok ? 'success' : 'error');
      return;
    }
    if (el.dataset.probeStorage) {
      const id = el.dataset.probeStorage;
      ctx.ui.busyKey = `probe-storage:${id}`;
      renderPage();
      const checkPath = ctx.ui.campaignForm?.external_cache_path || ctx.ui.taskForm?.external_cache_path || '';
      const res = await api.probeMachineStorage(id, checkPath);
      ctx.ui.busyKey = null;
      if (res.ok && res.storage) {
        ctx.ui.storageProbes = { ...(ctx.ui.storageProbes || {}), [id]: res.storage };
        showToast(`存储检测完成：可用内存 ${res.storage.memAvailableGiB ?? '—'} GiB，发现 ${(res.storage.mounts || []).length} 个可用挂载点`, 'success');
      } else {
        showToast(`存储检测失败：${res.error || '无法连接目标机'}`, 'error');
      }
      renderPage();
      return;
    }
    if (el.dataset.toggleOffload && ctx.ui.campaignForm) {
      const tier = el.dataset.toggleOffload;
      const oc = ctx.ui.campaignForm.offload_config;
      if (oc && oc[tier]) {
        oc[tier].enabled = !oc[tier].enabled;
        const mid = ctx.ui.campaignForm.machine_id;
        if (oc[tier].enabled && mid && !(ctx.ui.storageProbes || {})[mid]) {
          ctx.ui.busyKey = `probe-storage:${mid}`;
          renderPage();
          api.probeMachineStorage(mid, '').then((res) => {
            ctx.ui.busyKey = null;
            if (res.ok && res.storage) {
              ctx.ui.storageProbes = { ...(ctx.ui.storageProbes || {}), [mid]: res.storage };
            }
            renderPage();
          }).catch(() => { ctx.ui.busyKey = null; renderPage(); });
          return;
        }
        renderPage();
      }
      return;
    }
    if (el.dataset.setOffloadVal && ctx.ui.campaignForm) {
      const [tier, field, ...rest] = el.dataset.setOffloadVal.split(':');
      const val = rest.join(':');
      const oc = ctx.ui.campaignForm.offload_config;
      if (oc && oc[tier]) {
        oc[tier][field] = (field === 'quota_gb' || field === 'bw_gbps') ? Number(val) : val;
        renderPage();
      }
      return;
    }
    if (el.dataset.pickSizingTier && ctx.ui.campaignForm) {
      ctx.ui.campaignForm.sizingTier = el.dataset.pickSizingTier;
      renderPage();
      return;
    }
    if (el.dataset.pickSizing && ctx.ui.campaignForm?.sizing_config) {
      const idx = el.dataset.pickSizing.indexOf(':');
      const field = el.dataset.pickSizing.slice(0, idx);
      const raw = el.dataset.pickSizing.slice(idx + 1);
      const boolFields = new Set(['multi_node', 'enable_speculative']);
      const numFields = new Set(['avg_input_tokens', 'max_input_tokens', 'avg_output_tokens', 'max_output_tokens', 'target_qps', 'prefix_cache_hit_rate', 'tp_size', 'pp_size', 'dp_size', 'ep_size', 'cp_size', 'kv_block_size', 'network_bw_gbps', 'kv_transfer_concurrency', 'max_num_batched_tokens']);
      const parsed = boolFields.has(field)
        ? (raw === 'true')
        : numFields.has(field) ? Number(raw) : raw;
      // Clicking an already selected option unsets it back to null (free to optimize)
      ctx.ui.campaignForm.sizing_config[field] = (ctx.ui.campaignForm.sizing_config[field] === parsed) ? null : parsed;
      renderPage();
      return;
    }
    if (el.dataset.toggleSizing && ctx.ui.campaignForm?.sizing_config) {
      const k = el.dataset.toggleSizing;
      const cur = ctx.ui.campaignForm.sizing_config[k];
      // 3-state cycle: null (unset) -> true (force on) -> false (force off) -> null
      ctx.ui.campaignForm.sizing_config[k] = cur === null || cur === undefined ? true : cur === true ? false : null;
      renderPage();
      return;
    }
    if (el.dataset.pickTierMount && ctx.ui.campaignForm) {
      const firstColon = el.dataset.pickTierMount.indexOf(':');
      const lastColon = el.dataset.pickTierMount.lastIndexOf(':');
      const tier = el.dataset.pickTierMount.slice(0, firstColon);
      const mp = el.dataset.pickTierMount.slice(firstColon + 1, lastColon);
      const safeGb = Math.floor(Number(el.dataset.pickTierMount.slice(lastColon + 1)) || 0);
      const oc = ctx.ui.campaignForm.offload_config;
      if (oc && oc[tier]) {
        oc[tier].path = mp === '/' ? '/data/xforge-kvcache' : `${mp.replace(/\/$/, '')}/xforge-kvcache`;
        if (safeGb > 0 && (!oc[tier].quota_gb || Number(oc[tier].quota_gb) > safeGb)) {
          oc[tier].quota_gb = Math.min(safeGb, 512);
        }
        renderPage();
      }
      return;
    }

    // 2 & 3. Weights CRUD + Inspect + Scan
    if (el.dataset.wfStatus) { ctx.ui.weightFilters.status = el.dataset.wfStatus; renderPage(); return; }
    if (el.dataset.openWeightForm) { ctx.ui.drawer = { type: 'weight-form', id: el.dataset.openWeightForm }; renderOverlays(ctx); return; }
    if (el.dataset.openWeightDetail) { ctx.ui.drawer = { type: 'weight-detail', id: el.dataset.openWeightDetail }; renderOverlays(ctx); return; }

    if (el.dataset.submitWeight) {
      const f = ctx.ui.drawer?.form;
      if (!f?.name?.trim() || !f?.path?.trim() || !f?.machine_id) {
        showToast('请完整填写权重名称、所属机器和绝对路径', 'warning');
        return;
      }
      const payload = {
        name: f.name.trim(),
        machine_id: f.machine_id,
        path: f.path.trim(),
        source: f.source || 'local',
        notes: (f.notes || '').trim(),
        auto_inspect: Boolean(f.auto_inspect),
      };
      if (el.dataset.submitWeight === 'new') await api.createWeight(payload);
      else await api.updateWeight(el.dataset.submitWeight, payload);
      ctx.ui.drawer = null;
      await reloadBootstrap(true);
      showToast('模型权重登记已保存', 'success');
      return;
    }

    if (el.dataset.inspectWeight) {
      const id = el.dataset.inspectWeight;
      ctx.ui.busyKey = `inspect:${id}`;
      renderAll();
      const res = await api.inspectWeight(id);
      ctx.ui.busyKey = null;
      await reloadBootstrap(true);
      showToast(res.ok ? `已解析权重关键信息：${res.weight.metadata?.modelType || '完成'}` : `解析失败：${res.error}`, res.ok ? 'success' : 'error');
      return;
    }

    if (el.dataset.openScanWeights) { ctx.ui.drawer = { type: 'scan-weights' }; renderOverlays(ctx); return; }

    if (el.dataset.execScanWeights) {
      const f = ctx.ui.drawer?.form;
      if (!f?.machine_id || !f?.base_dir?.trim()) { showToast('请选择机器并填写目录路径', 'warning'); return; }
      ctx.ui.busyKey = 'scan';
      renderOverlays(ctx);
      const res = await api.scanWeights(f.machine_id, f.base_dir.trim());
      ctx.ui.busyKey = null;
      if (ctx.ui.drawer) ctx.ui.drawer.scanResult = res;
      renderOverlays(ctx);
      showToast(`扫描完成，发现 ${res.items?.length || 0} 个含 config.json 的权重目录`, 'success');
      return;
    }

    if (el.dataset.importScannedWeight) {
      await api.createWeight({
        name: el.dataset.scannedName,
        machine_id: el.dataset.scannedMachine,
        path: el.dataset.importScannedWeight,
        source: 'local',
        notes: '目录扫描自动导入',
        auto_inspect: true,
      });
      await reloadBootstrap(true);
      showToast(`已导入并解析权重 ${el.dataset.scannedName}`, 'success');
      return;
    }

    // 4. AI Providers & Models CRUD + Presets + Live Discovery + Batch Test
    if (el.dataset.aiTab) { ctx.ui.aiTab = el.dataset.aiTab; renderPage(); return; }
    if (el.dataset.openProviderForm) { ctx.ui.drawer = { type: 'provider-form', id: el.dataset.openProviderForm }; renderOverlays(ctx); return; }
    if (el.dataset.openProviderPreset) {
      ctx.ui.drawer = { type: 'provider-form', id: 'new', presetKey: el.dataset.openProviderPreset };
      renderOverlays(ctx);
      return;
    }
    if (el.dataset.applyProviderPreset && ctx.ui.drawer?.type === 'provider-form') {
      const pr = (ctx.data.providerPresets || []).find((p) => p.key === el.dataset.applyProviderPreset);
      if (pr && ctx.ui.drawer.form) {
        ctx.ui.drawer.form.name = pr.name;
        ctx.ui.drawer.form.provider_type = pr.provider_type;
        ctx.ui.drawer.form.base_url = pr.base_url;
        ctx.ui.drawer.form.timeout_s = pr.timeout_s || 30;
        ctx.ui.drawer.form.notes = pr.notes || '';
        ctx.ui.drawer.form.key_hint = pr.key_hint || 'sk-...';
        renderOverlays(ctx);
      }
      return;
    }
    if (el.dataset.openDiscoverModels || el.dataset.reloadDiscoverModels) {
      const pid = el.dataset.openDiscoverModels || el.dataset.reloadDiscoverModels;
      ctx.ui.drawer = { type: 'discover-models', id: pid, loading: true, models: [], selectedIds: [], query: '', ok: null, message: '' };
      renderOverlays(ctx);
      const res = await api.discoverProviderModels(pid);
      await reloadBootstrap(true);
      if (ctx.ui.drawer?.type === 'discover-models' && ctx.ui.drawer.id === pid) {
        ctx.ui.drawer.loading = false;
        ctx.ui.drawer.ok = res.ok;
        ctx.ui.drawer.message = res.message;
        ctx.ui.drawer.models = res.models || [];
        renderOverlays(ctx);
      }
      return;
    }
    if (el.dataset.discoverSelectAll && ctx.ui.drawer?.type === 'discover-models') {
      const q = (ctx.ui.drawer.query || '').toLowerCase();
      const matching = (ctx.ui.drawer.models || []).filter((m) => (
        !m.alreadyImported && (!q || `${m.model_id} ${m.display_name} ${m.owned_by || ''}`.toLowerCase().includes(q))
      ));
      const set = new Set(ctx.ui.drawer.selectedIds || []);
      matching.forEach((m) => set.add(m.model_id));
      ctx.ui.drawer.selectedIds = Array.from(set);
      renderOverlays(ctx);
      return;
    }
    if (el.dataset.discoverClear && ctx.ui.drawer?.type === 'discover-models') {
      ctx.ui.drawer.selectedIds = [];
      renderOverlays(ctx);
      return;
    }
    if (el.dataset.submitImportModels && ctx.ui.drawer?.type === 'discover-models') {
      const pid = el.dataset.submitImportModels;
      const selSet = new Set(ctx.ui.drawer.selectedIds || []);
      const toImport = (ctx.ui.drawer.models || []).filter((m) => selSet.has(m.model_id));
      if (!toImport.length) { showToast('请先勾选至少一个模型', 'warning'); return; }
      const res = await api.importProviderModels(pid, toImport);
      ctx.ui.drawer = null;
      ctx.ui.aiTab = 'models';
      await reloadBootstrap(true);
      showToast(`已成功导入 ${res.importedCount} 个可用 AI 模型${res.skippedCount ? `（跳过重复 ${res.skippedCount} 个）` : ''}`, 'success');
      return;
    }
    if (el.dataset.testAllAimodels) {
      ctx.ui.busyKey = 'test-all-models';
      renderPage();
      const res = await api.testAllAiModels();
      ctx.ui.busyKey = null;
      await reloadBootstrap(true);
      showToast(`批量测通完成：通过 ${res.passed} / ${res.total}，失败 ${res.failed}`, res.failed ? 'warning' : 'success');
      return;
    }
    if (el.dataset.openAimodelForm) { ctx.ui.drawer = { type: 'aimodel-form', id: el.dataset.openAimodelForm }; renderOverlays(ctx); return; }

    if (el.dataset.submitProvider) {
      const f = ctx.ui.drawer?.form;
      if (!f?.name?.trim() || !f?.base_url?.trim()) { showToast('请填写服务商名称与 Base URL', 'warning'); return; }
      const isNew = el.dataset.submitProvider === 'new';
      const payload = {
        name: f.name.trim(),
        provider_type: f.provider_type,
        base_url: f.base_url.trim(),
        proxy_url: (f.proxy_url || '').trim(),
        timeout_s: Number(f.timeout_s) || 30,
        enabled: Boolean(f.enabled),
        notes: (f.notes || '').trim(),
      };
      if (isNew || (f.api_key && f.api_key.trim())) payload.api_key = (f.api_key || '').trim();
      if (isNew) await api.createProvider(payload);
      else await api.updateProvider(el.dataset.submitProvider, payload);
      ctx.ui.drawer = null;
      await reloadBootstrap(true);
      showToast('AI 服务商配置已保存', 'success');
      return;
    }

    if (el.dataset.testProvider) {
      const id = el.dataset.testProvider;
      ctx.ui.busyKey = `test-prov:${id}`;
      renderAll();
      const res = await api.testProvider(id);
      ctx.ui.busyKey = null;
      await reloadBootstrap(true);
      showToast(res.message, res.ok ? 'success' : 'error');
      return;
    }

    if (el.dataset.submitAimodel) {
      const f = ctx.ui.drawer?.form;
      if (!f?.provider_id || !f?.model_id?.trim() || !f?.display_name?.trim()) {
        showToast('请完整填写服务商、Model ID 与展示名称', 'warning');
        return;
      }
      const caps = (f.capabilitiesText || '').split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean);
      const payload = {
        provider_id: f.provider_id,
        model_id: f.model_id.trim(),
        display_name: f.display_name.trim(),
        context_length: f.context_length ? Number(f.context_length) : null,
        capabilities: caps,
        enabled: Boolean(f.enabled),
        notes: (f.notes || '').trim(),
      };
      if (el.dataset.submitAimodel === 'new') await api.createAiModel(payload);
      else await api.updateAiModel(el.dataset.submitAimodel, payload);
      ctx.ui.drawer = null;
      await reloadBootstrap(true);
      showToast('可用 AI 模型已保存', 'success');
      return;
    }

    if (el.dataset.toggleAimodel) {
      const m = ctx.data.aiModels.find((x) => x.id === el.dataset.toggleAimodel);
      if (m) {
        await api.updateAiModel(m.id, { enabled: !m.enabled });
        await reloadBootstrap(true);
      }
      return;
    }

    if (el.dataset.testAimodel) {
      const id = el.dataset.testAimodel;
      ctx.ui.busyKey = `test-model:${id}`;
      renderAll();
      const res = await api.testAiModel(id);
      ctx.ui.busyKey = null;
      await reloadBootstrap(true);
      showToast(res.message, res.ok ? 'success' : 'error');
      return;
    }

    // Component Versions (Offline-first) & Base Images & Offline Envs & Readiness
    if (el.dataset.compTab) { ctx.ui.compTab = el.dataset.compTab; renderPage(); return; }
    if (el.dataset.compKindFilter) { ctx.ui.compKindFilter = el.dataset.compKindFilter; renderPage(); return; }
    if (el.dataset.openCompForm) {
      ctx.ui.drawer = {
        type: 'comp-form',
        id: el.dataset.openCompForm,
        kind: el.dataset.compKind || 'xengine',
        sourceType: el.dataset.compSource || 'offline_archive',
      };
      renderOverlays(ctx);
      return;
    }
    if (el.dataset.submitComp) {
      const f = ctx.ui.drawer?.form;
      const isNew = el.dataset.submitComp === 'new';
      if (!f?.name?.trim()) { showToast('请填写版本别名', 'warning'); return; }
      if (isNew && f.source_type === 'offline_archive') {
        const fileEl = document.getElementById('comp-upload-file');
        const file = fileEl?.files?.[0];
        if (!file) { showToast('请先选择要上传的离线归档包（.tar.gz / .zip / .bundle）', 'warning'); return; }
        ctx.ui.busyKey = 'upload-comp';
        renderOverlays(ctx);
        const res = await api.uploadComponentArchive({
          component: f.component,
          name: f.name.trim(),
          filename: file.name,
          is_default: f.is_default ? 'true' : 'false',
          notes: (f.notes || '').trim(),
        }, file);
        ctx.ui.busyKey = null;
        ctx.ui.drawer = null;
        await reloadBootstrap(true);
        showToast(res.ok ? `离线包已导入并校验通过：${res.detail}` : `离线包已入库但校验告警：${res.detail}`, res.ok ? 'success' : 'warning');
        return;
      }
      if (f.source_type === 'git' && (!f.repo_url?.trim() || !f.git_ref?.trim())) {
        showToast('内网 Git 模式请填写仓库地址与 Ref', 'warning');
        return;
      }
      if (f.source_type === 'local_path' && !f.artifact_path?.trim()) {
        showToast('请填写服务器本地目录或归档包绝对路径', 'warning');
        return;
      }
      const payload = {
        component: f.component,
        name: f.name.trim(),
        source_type: f.source_type || 'local_path',
        repo_url: (f.repo_url || '').trim(),
        git_ref: (f.git_ref || 'offline').trim(),
        artifact_path: (f.artifact_path || '').trim(),
        artifact_machine_id: (f.artifact_machine_id || '').trim(),
        is_default: Boolean(f.is_default),
        notes: (f.notes || '').trim(),
      };
      if (isNew) {
        payload.auto_resolve = Boolean(f.auto_resolve);
        await api.createComponent(payload);
      } else {
        await api.updateComponent(el.dataset.submitComp, payload);
      }
      ctx.ui.drawer = null;
      await reloadBootstrap(true);
      showToast('组件版本配置已保存', 'success');
      return;
    }
    if (el.dataset.verifyComp || el.dataset.resolveComp) {
      const id = el.dataset.verifyComp || el.dataset.resolveComp;
      ctx.ui.busyKey = `verify:${id}`;
      renderAll();
      const res = await api.verifyComponent(id);
      ctx.ui.busyKey = null;
      await reloadBootstrap(true);
      showToast(res.ok ? (res.detail || `校验通过`) : `校验失败：${res.error || res.detail}`, res.ok ? 'success' : 'error');
      return;
    }
    if (el.dataset.syncCompLocal) {
      const id = el.dataset.syncCompLocal;
      await withBusy(`sync-local:${id}`, async () => {
        const res = await api.syncComponentLocal(id);
        await reloadBootstrap();
        showToast(res.ok ? (res.detail || '已同步至本地缓存并刷新目录') : (res.error || '同步本地缓存失败'), res.ok ? 'success' : 'error', 5000);
      });
      return;
    }
    if (el.dataset.loadBuiltinComps) {
      await withBusy('load-builtin', async () => {
        const res = await api.loadBuiltinComponents();
        await reloadBootstrap();
        const found = (res.found || []).length;
        const missing = (res.missing || []).join(', ');
        showToast(
          found > 0
            ? `已自动载入 ${found} 个内置本地组件${missing ? `（未发现：${missing}）` : '，全部就绪'}`
            : `内置目录 ${res.builtinRoot || ''} 暂无组件包，请上传离线包或点击「同步到本地」`,
          found > 0 ? 'success' : 'warning',
          5000,
        );
      });
      return;
    }
    if (el.dataset.setDefaultComp) {
      await api.updateComponent(el.dataset.setDefaultComp, { is_default: true });
      await reloadBootstrap(true);
      showToast('已设为该组件默认版本', 'success');
      return;
    }
    if (el.dataset.openImageForm) { ctx.ui.drawer = { type: 'image-form', id: el.dataset.openImageForm }; renderOverlays(ctx); return; }
    if (el.dataset.openScanImages) { ctx.ui.drawer = { type: 'image-scan', machineId: ctx.ui.imgCheckMachineId }; renderOverlays(ctx); return; }
    if (el.dataset.execScanImages) {
      const mid = el.dataset.execScanImages;
      ctx.ui.busyKey = 'scan-imgs';
      renderOverlays(ctx);
      const res = await api.scanImagesOnMachine(mid);
      ctx.ui.busyKey = null;
      if (ctx.ui.drawer?.type === 'image-scan') {
        ctx.ui.drawer.scanned = true;
        ctx.ui.drawer.items = res.items || [];
        ctx.ui.drawer.backend = res.backend || ctx.ui.drawer.backend;
        ctx.ui.drawer.selectedUris = new Set();
        renderOverlays(ctx);
      }
      showToast(`在 ${res.machineName} 扫描到 ${(res.items || []).length} 个本地 Docker 镜像`, 'success');
      return;
    }
    if (el.dataset.submitScanImages) {
      const d = ctx.ui.drawer;
      if (d?.type !== 'image-scan' || !d.selectedUris?.size) return;
      const picked = (d.items || []).filter((it) => d.selectedUris.has(it.image_uri));
      const res = await api.batchImportImages({
        machine_id: d.machineId || '',
        backend: d.backend || 'sm120',
        image_role: d.image_role || 'xengine_runtime',
        items: picked,
      });
      ctx.ui.drawer = null;
      await reloadBootstrap(true);
      showToast(`已导入 ${res.imported} 个本地镜像（跳过重复 ${res.skipped} 个）`, 'success');
      return;
    }
    if (el.dataset.openLoadTar) { ctx.ui.drawer = { type: 'image-load-tar' }; renderOverlays(ctx); return; }
    if (el.dataset.submitLoadTar) {
      const f = ctx.ui.drawer?.form;
      if (!f?.machine_id || !f?.tar_path?.trim()) { showToast('请选择目标机并填写镜像 tar 路径', 'warning'); return; }
      ctx.ui.busyKey = 'load-tar';
      renderOverlays(ctx);
      showToast('正在目标机执行 docker load -i，大镜像可能需要 1–5 分钟…', 'info');
      const res = await api.loadDockerTar({
        machine_id: f.machine_id,
        tar_path: f.tar_path.trim(),
        backend: f.backend || 'sm120',
        image_role: f.image_role || 'xengine_runtime',
        auto_register: Boolean(f.auto_register),
        notes: (f.notes || '').trim(),
      });
      ctx.ui.busyKey = null;
      ctx.ui.drawer = null;
      await reloadBootstrap(true);
      showToast(`已在 ${res.machineName} 离线加载 ${(res.loaded || []).length} 个镜像，自动登记 ${res.registeredCount} 个`, 'success');
      return;
    }
    if (el.dataset.submitImage) {
      const f = ctx.ui.drawer?.form;
      if (!f?.name?.trim() || !f?.image_uri?.trim()) { showToast('请填写镜像别名与完整镜像坐标', 'warning'); return; }
      const payload = { name: f.name.trim(), image_uri: f.image_uri.trim(), backend: f.backend, image_role: f.image_role, is_default: Boolean(f.is_default), notes: (f.notes || '').trim() };
      if (el.dataset.submitImage === 'new') await api.createImage(payload);
      else await api.updateImage(el.dataset.submitImage, payload);
      ctx.ui.drawer = null;
      await reloadBootstrap(true);
      showToast('基础镜像配置已保存', 'success');
      return;
    }
    if (el.dataset.setDefaultImg) {
      await api.updateImage(el.dataset.setDefaultImg, { is_default: true });
      await reloadBootstrap(true);
      showToast('已设为默认基础镜像', 'success');
      return;
    }
    if (el.dataset.execCheckImages) {
      const mid = ctx.ui.imgCheckMachineId || ctx.data.machines.find((m) => m.auth_status !== 'forbidden')?.id;
      if (!mid) return;
      ctx.ui.busyKey = 'check-imgs';
      renderPage();
      const res = await api.checkImagesOnMachine(mid);
      ctx.ui.busyKey = null;
      ctx.ui.imgCheckResults = res.results || {};
      renderPage();
      showToast(`检测完成（节点本地共 ${res.totalLocalImages} 个 Docker 镜像）`, 'success');
      return;
    }

    // Offline Runtime Envs (Wheelhouse / Prebuilt Python) & Node Readiness Audit
    if (el.dataset.openOenvForm) {
      ctx.ui.drawer = { type: 'oenv-form', kind: el.dataset.oenvKind || 'wheelhouse_archive' };
      renderOverlays(ctx);
      return;
    }
    if (el.dataset.submitOenv) {
      const f = ctx.ui.drawer?.form;
      if (!f?.name?.trim()) { showToast('请填写离线依赖环境名称', 'warning'); return; }
      if (f.env_kind === 'wheelhouse_archive') {
        const fileEl = document.getElementById('oenv-upload-file');
        const file = fileEl?.files?.[0];
        if (!file) { showToast('请选择 Wheelhouse 离线压缩包（.tar.gz / .zip）', 'warning'); return; }
        ctx.ui.busyKey = 'upload-oenv';
        renderOverlays(ctx);
        const res = await api.uploadOfflineEnvArchive({
          name: f.name.trim(),
          target_component: f.target_component || 'evalith',
          python_version: (f.python_version || '3.12').trim(),
          arch: f.arch || 'linux_x86_64',
          filename: file.name,
          is_default: f.is_default ? 'true' : 'false',
          notes: (f.notes || '').trim(),
        }, file);
        ctx.ui.busyKey = null;
        ctx.ui.drawer = null;
        await reloadBootstrap(true);
        showToast(res.ok ? `Wheelhouse 上传并校验通过：${res.detail}` : `已上传但校验告警：${res.detail}`, res.ok ? 'success' : 'warning');
        return;
      }
      if (!f.path?.trim()) { showToast('请填写本地目录或 Python 绝对路径', 'warning'); return; }
      if (f.env_kind === 'prebuilt_python' && !f.machine_id) { showToast('预装 Python 模式必须选择所属算力机', 'warning'); return; }
      await api.createOfflineEnv({
        name: f.name.trim(),
        env_kind: f.env_kind,
        target_component: f.target_component || 'evalith',
        python_version: (f.python_version || '3.12').trim(),
        arch: f.arch || 'linux_x86_64',
        machine_id: f.machine_id || '',
        path: f.path.trim(),
        is_default: Boolean(f.is_default),
        notes: (f.notes || '').trim(),
        auto_verify: true,
      });
      ctx.ui.drawer = null;
      await reloadBootstrap(true);
      showToast('离线运行依赖已登记并完成校验', 'success');
      return;
    }
    if (el.dataset.verifyOenv) {
      const id = el.dataset.verifyOenv;
      ctx.ui.busyKey = `verify-oenv:${id}`;
      renderPage();
      const res = await api.verifyOfflineEnv(id);
      ctx.ui.busyKey = null;
      await reloadBootstrap(true);
      showToast(res.detail || (res.ok ? '校验通过' : '校验未通过'), res.ok ? 'success' : 'warning');
      return;
    }
    if (el.dataset.deployOenv) {
      const id = el.dataset.deployOenv;
      const mid = ctx.ui.envDeployMachineId || ctx.data.machines.find((m) => m.auth_status !== 'forbidden')?.id;
      if (!mid) return;
      ctx.ui.busyKey = `deploy-oenv:${id}`;
      renderPage();
      showToast('正在以 --no-index 零外网模式部署离线运行环境到目标算力机…', 'info');
      const res = await api.deployOfflineEnv(id, mid);
      ctx.ui.busyKey = null;
      await reloadBootstrap(true);
      showToast(res.message || '离线部署完成', 'success');
      return;
    }
    if (el.dataset.setDefaultOenv) {
      await api.updateOfflineEnv(el.dataset.setDefaultOenv, { is_default: true });
      await reloadBootstrap(true);
      showToast('已设为默认离线依赖包', 'success');
      return;
    }
    if (el.dataset.execReadiness) {
      const mid = el.dataset.execReadiness;
      ctx.ui.busyKey = `readiness:${mid}`;
      renderPage();
      const res = await api.checkMachineOfflineReadiness(mid);
      ctx.ui.busyKey = null;
      ctx.ui.readinessResults = { ...(ctx.ui.readinessResults || {}), [mid]: res };
      renderPage();
      showToast(res.overallReady ? `${res.machineName} 已通过全部离线就绪核验` : `${res.machineName} 巡检完成，存在待补齐项`, res.overallReady ? 'success' : 'warning');
      return;
    }

    // Enumerated choice card/pill pickers for full-width subpages
    if (el.dataset.pickSubform) {
      const parts = el.dataset.pickSubform.split(':');
      const formKey = parts[0];
      const field = parts[1];
      const val = parts.slice(2).join(':');
      const target = formKey === 'campaign'
        ? ctx.ui.campaignForm
        : formKey === 'competitor'
          ? ctx.ui.competitorForm
          : ctx.ui.roundForm;
      if (target) {
        const numericFields = new Set(['target_gpu_count', 'target_context_len', 'target_concurrency', 'context_len', 'concurrency', 'external_cache_gb']);
        const optionalToggleFields = new Set(['target_gpu_count', 'parallel_strategy', 'target_context_len', 'target_concurrency', 'kv_cache_dtype']);
        const parsed = numericFields.has(field) ? Number(val) : val;
        if (formKey === 'campaign' && optionalToggleFields.has(field) && target[field] === parsed) {
          target[field] = null;
        } else {
          target[field] = parsed;
        }
        if (formKey === 'campaign' && field === 'external_cache_type' && val !== 'none') {
          if (val === 'yanrong_yrcloudfile') target.external_cache_bw_gbps = target.external_cache_bw_gbps || 25;
          else if (val === 'dram_nvme') target.external_cache_bw_gbps = 12;
          const mid = target.machine_id;
          if (mid && !(ctx.ui.storageProbes || {})[mid]) {
            ctx.ui.busyKey = `probe-storage:${mid}`;
            renderPage();
            api.probeMachineStorage(mid, target.external_cache_path || '').then((res) => {
              ctx.ui.busyKey = null;
              if (res.ok && res.storage) {
                ctx.ui.storageProbes = { ...(ctx.ui.storageProbes || {}), [mid]: res.storage };
              }
              renderPage();
            }).catch(() => { ctx.ui.busyKey = null; renderPage(); });
            return;
          }
        }
        if (formKey === 'campaign' && field === 'machine_id') {
          const mw = (ctx.data.weights || []).filter((w) => w.machine_id === val);
          if (mw.length && !mw.some((w) => w.id === target.weight_id)) {
            target.weight_id = mw[0].id;
            if (target.editId === 'new') target.name = `${mw[0].name} 性能优化`;
          }
          const m = (ctx.data.machines || []).find((x) => x.id === val);
          const freeGpu = (m?.last_probe?.gpus || m?.lastProbe?.gpus || []).find((g) => (g.memUsedMiB || 0) < 4096);
          if (freeGpu) target.gpu_indices = String(freeGpu.index);
        }
        if (formKey === 'campaign' && field === 'weight_id' && target.editId === 'new') {
          const w = (ctx.data.weights || []).find((x) => x.id === val);
          if (w) target.name = `${w.name} 性能优化`;
        }
        if (formKey === 'campaign' && field === 'target_gpu_count') {
          const cnt = Math.max(1, Number(val) || 1);
          const m = (ctx.data.machines || []).find((x) => x.id === target.machine_id);
          const freeGpus = (m?.last_probe?.gpus || m?.lastProbe?.gpus || []).filter((g) => (g.memUsedMiB || 0) < 4096).slice(0, cnt);
          if (freeGpus.length === cnt) target.gpu_indices = freeGpus.map((g) => g.index).join(',');
        }
        renderPage();
      }
      return;
    }
    if (el.dataset.pickTask) {
      const idx = el.dataset.pickTask.indexOf(':');
      const field = el.dataset.pickTask.slice(0, idx);
      const val = el.dataset.pickTask.slice(idx + 1);
      if (field === 'campaign_id') {
        ctx.ui.taskForm = initTaskForm(ctx, { campaign_id: val, task_mode: ctx.ui.taskForm?.task_mode || 'onboarding_baseline' });
        renderPage();
        return;
      }
      const f = ctx.ui.taskForm || initTaskForm(ctx);
      ctx.ui.taskForm = f;
      const numFields = new Set(['max_model_len', 'max_seqs']);
      const toggleOffFields = new Set(['max_model_len', 'max_seqs']);
      const parsed = numFields.has(field) ? Number(val) : val;
      if (toggleOffFields.has(field) && f[field] === parsed) {
        f[field] = null;
      } else {
        f[field] = parsed;
      }
      if (field === 'machine_id') {
        const mw = (ctx.data.weights || []).filter((w) => w.machine_id === val);
        if (mw.length && !mw.some((w) => w.id === f.weight_id)) f.weight_id = mw[0].id;
        const m = (ctx.data.machines || []).find((x) => x.id === val);
        const freeGpu = (m?.last_probe?.gpus || m?.lastProbe?.gpus || []).find((g) => (g.memUsedMiB || 0) < 4096);
        if (freeGpu) f.gpu_indices = String(freeGpu.index);
      }
      if (field === 'weight_id' && !f.nameTouched) {
        const w = (ctx.data.weights || []).find((x) => x.id === val);
        const mc = MODE_CARDS.find((c) => c.id === f.task_mode);
        if (w && mc) f.name = `${w.name} · ${mc.defaultNameSuffix}`;
      }
      renderPage();
      return;
    }

    // Optimization Campaigns, Roofline Physics, Rounds & External Test Reports (Full-Width Subpages)
    if (el.dataset.selectCampaign) {
      ctx.ui.activeCampaignId = el.dataset.selectCampaign;
      ctx.ui.taskView = 'campaigns';
      if (el.dataset.nav) navigate(el.dataset.nav, null);
      else renderPage();
      return;
    }
    if (el.dataset.openCampaignForm) {
      ctx.ui.campaignForm = initCampaignForm(ctx, el.dataset.openCampaignForm, el.dataset.campaignTrigger || 'initial_onboarding');
      ctx.ui.taskView = 'campaign-form';
      ctx.ui.drawer = null;
      if (ctx.ui.route !== 'tasks') navigate('tasks', null);
      else renderPage();
      return;
    }
    if (el.dataset.submitCampaign) {
      const f = ctx.ui.campaignForm || ctx.ui.drawer?.form;
      if (!f?.name?.trim() || !f?.machine_id || !f?.weight_id) { showToast('请填写项目名称、算力机器与模型权重', 'warning'); return; }
      // Hard overload guard against probed machine capacity
      const selM = (ctx.data.machines || []).find((m) => m.id === f.machine_id);
      const totalGpus = (selM?.last_probe?.gpus || []).length;
      if (totalGpus > 0 && Number(f.target_gpu_count) > totalGpus) {
        showToast(`部署卡数 (${f.target_gpu_count}) 超出机器 ${selM.name} 物理总卡数 (${totalGpus} 卡)，请调小后再创建`, 'error');
        return;
      }
      const oc = f.offload_config || {};
      const st = (ctx.ui.storageProbes || {})[f.machine_id];
      const mounts = st?.mounts || [];
      const findMount = (pStr) => {
        const p = (pStr || '').trim();
        let matched = null;
        let bestLen = -1;
        for (const mp of mounts) {
          if (p && (p === mp.mountpoint || p.startsWith(mp.mountpoint.replace(/\/$/, '') + '/') || mp.mountpoint === '/')) {
            if (mp.mountpoint.length > bestLen) { bestLen = mp.mountpoint.length; matched = mp; }
          }
        }
        return matched;
      };
      if (oc.cpu_ram?.enabled && st?.memAvailableGiB != null && Number(oc.cpu_ram.quota_gb || 0) > st.memAvailableGiB) {
        showToast(`CPU 内存配额 (${oc.cpu_ram.quota_gb} GB) 超出本机可用内存 (${st.memAvailableGiB} GiB)，已阻断防止 OOM`, 'error');
        return;
      }
      if (oc.local_disk?.enabled && Number(oc.local_disk.quota_gb || 0) > 0) {
        const dm = findMount(oc.local_disk.path);
        if (dm && Number(oc.local_disk.quota_gb) > dm.availGiB) {
          showToast(`本地磁盘配额 (${oc.local_disk.quota_gb} GB) 超出分区 ${dm.mountpoint} 实际剩余 (${dm.availGiB} GB)，已阻断`, 'error');
          return;
        }
      }
      if (oc.shared_storage?.enabled && Number(oc.shared_storage.quota_gb || 0) > 0) {
        const sm = findMount(oc.shared_storage.path);
        if (sm && Number(oc.shared_storage.quota_gb) > sm.availGiB) {
          showToast(`共享存储配额 (${oc.shared_storage.quota_gb} GB) 超出挂载点 ${sm.mountpoint} 实际剩余 (${sm.availGiB} GB)，已阻断`, 'error');
          return;
        }
      }
      const numOrNull = (v) => (v === '' || v === null || v === undefined ? null : Number(v));
      const cleanOffload = {
        cpu_ram: { enabled: Boolean(oc.cpu_ram?.enabled), quota_gb: numOrNull(oc.cpu_ram?.quota_gb) },
        local_disk: { enabled: Boolean(oc.local_disk?.enabled), path: (oc.local_disk?.path || '').trim(), quota_gb: numOrNull(oc.local_disk?.quota_gb) },
        shared_storage: {
          enabled: Boolean(oc.shared_storage?.enabled),
          vendor: oc.shared_storage?.vendor || 'yanrong_yrcloudfile',
          path: (oc.shared_storage?.path || '').trim(),
          quota_gb: numOrNull(oc.shared_storage?.quota_gb),
          bw_gbps: numOrNull(oc.shared_storage?.bw_gbps),
        },
      };
      const extSumGb = (cleanOffload.cpu_ram.enabled ? (cleanOffload.cpu_ram.quota_gb || 0) : 0)
        + (cleanOffload.local_disk.enabled ? (cleanOffload.local_disk.quota_gb || 0) : 0)
        + (cleanOffload.shared_storage.enabled ? (cleanOffload.shared_storage.quota_gb || 0) : 0);
      const primaryExtType = cleanOffload.shared_storage.enabled
        ? cleanOffload.shared_storage.vendor
        : (cleanOffload.cpu_ram.enabled || cleanOffload.local_disk.enabled ? 'dram_nvme' : 'none');
      const primaryExtPath = cleanOffload.shared_storage.enabled
        ? cleanOffload.shared_storage.path
        : (cleanOffload.local_disk.enabled ? cleanOffload.local_disk.path : '');
      const payload = {
        name: f.name.trim(),
        trigger_source: f.trigger_source || 'initial_onboarding',
        machine_id: f.machine_id,
        weight_id: f.weight_id,
        base_image_id: f.base_image_id || '',
        xengine_version_id: f.xengine_version_id || '',
        evalith_version_id: f.evalith_version_id || '',
        evolith_version_id: f.evolith_version_id || '',
        target_gpu_count: numOrNull(f.target_gpu_count),
        gpu_indices: '',
        parallel_strategy: f.parallel_strategy || null,
        target_context_len: numOrNull(f.target_context_len),
        kv_pool_gb: null,
        kv_cache_dtype: f.kv_cache_dtype || null,
        external_cache_type: primaryExtType,
        external_cache_path: primaryExtPath,
        external_cache_gb: extSumGb > 0 ? extSumGb : null,
        external_cache_bw_gbps: cleanOffload.shared_storage.enabled ? cleanOffload.shared_storage.bw_gbps : null,
        offload_config: cleanOffload,
        sizing_config: f.sizing_config || {},
        target_concurrency: numOrNull(f.target_concurrency),
        slo_ttft_ms: numOrNull(f.slo_ttft_ms),
        slo_tpot_ms: numOrNull(f.slo_tpot_ms),
        slo_throughput_tps: numOrNull(f.slo_throughput_tps),
        charter_notes: (f.charter_notes || '').trim(),
        evo_repo_path: (f.evo_repo_path || '').trim(),
        evo_branch: (f.evo_branch || '').trim(),
      };
      let saved;
      if (el.dataset.submitCampaign === 'new') {
        payload.initial_report_title = (f.initial_report_title || '').trim();
        payload.initial_report_engine = (f.initial_report_engine || '').trim();
        payload.initial_report_raw_text = (f.initial_report_raw_text || '').trim();
        saved = await api.createCampaign(payload);
      } else {
        saved = await api.updateCampaign(el.dataset.submitCampaign, payload);
      }
      ctx.ui.drawer = null;
      ctx.ui.campaignForm = null;
      ctx.ui.activeCampaignId = saved.id;
      ctx.ui.taskView = 'campaigns';
      await reloadBootstrap(true);
      showToast('优化项目与硬件物理极限已更新', 'success');
      return;
    }
    if (el.dataset.openCompetitorForm) {
      ctx.ui.competitorForm = initCompetitorForm(el.dataset.openCompetitorForm);
      ctx.ui.taskView = 'competitor-form';
      ctx.ui.drawer = null;
      if (ctx.ui.route !== 'tasks') navigate('tasks', null);
      else renderPage();
      return;
    }
    if (el.dataset.parseTesterReport) {
      const f = ctx.ui.competitorForm || ctx.ui.drawer?.form;
      if (!f?.raw_text?.trim()) { showToast('请先粘贴测试报告内容', 'warning'); return; }
      const res = await api.parseTesterReport(f.raw_text);
      const p = res.parsed || {};
      if (p.engine) f.engine = p.engine;
      if (p.ttft_ms != null) f.ttft_ms = p.ttft_ms;
      if (p.tpot_ms != null) f.tpot_ms = p.tpot_ms;
      if (p.throughput_tps != null) f.throughput_tps = p.throughput_tps;
      if (p.context_len != null) f.context_len = p.context_len;
      if (p.concurrency != null) f.concurrency = p.concurrency;
      renderPage();
      showToast(Object.keys(p).length ? `已自动提取 ${Object.keys(p).length} 项指标，可复核后保存` : '未识别到标准数值字段，请手动填写', Object.keys(p).length ? 'success' : 'info');
      return;
    }
    if (el.dataset.campaignTab) {
      ctx.ui.campaignTab = el.dataset.campaignTab;
      renderPage();
      return;
    }
    if (el.dataset.editCompetitor) {
      const [cid, compId] = el.dataset.editCompetitor.split(':');
      const camp = (ctx.data.campaigns || []).find((c) => c.id === cid);
      const cb = (camp?.competitor_baselines || []).find((x) => x.id === compId);
      if (cb) {
        ctx.ui.competitorForm = {
          campaignId: cid,
          compId,
          source_type: cb.source || cb.source_type || 'tester_report',
          title: cb.label || cb.title || '',
          engine: cb.engine || '',
          version: cb.version || '',
          ttft_ms: cb.ttft_ms ?? '',
          tpot_ms: cb.tpot_ms ?? '',
          throughput_tps: cb.throughput_tps ?? '',
          context_len: cb.context_len ?? '',
          concurrency: cb.concurrency ?? '',
          notes: cb.notes || '',
          raw_text: cb.raw_text || '',
        };
        ctx.ui.taskView = 'competitor-form';
        ctx.ui.drawer = null;
        renderPage();
      }
      return;
    }
    if (el.dataset.submitCompetitor) {
      const f = ctx.ui.competitorForm || ctx.ui.drawer?.form;
      if (!f?.title?.trim()) { showToast('请填写报告标题', 'warning'); return; }
      const numOrNull = (v) => (v === '' || v === null || v === undefined ? null : Number(v));
      const payload = {
        source: f.source_type || 'tester_report',
        label: f.title.trim(),
        engine: (f.engine || '外部引擎').trim(),
        version: (f.version || '').trim(),
        ttft_ms: numOrNull(f.ttft_ms),
        tpot_ms: numOrNull(f.tpot_ms),
        throughput_tps: numOrNull(f.throughput_tps),
        context_len: numOrNull(f.context_len),
        concurrency: numOrNull(f.concurrency),
        notes: (f.notes || '').trim(),
        raw_text: (f.raw_text || '').trim(),
      };
      if (f.compId) {
        await api.updateCampaignCompetitor(el.dataset.submitCompetitor, f.compId, payload);
      } else {
        await api.addCampaignCompetitor(el.dataset.submitCompetitor, payload);
      }
      ctx.ui.drawer = null;
      ctx.ui.competitorForm = null;
      ctx.ui.taskView = 'campaigns';
      ctx.ui.campaignTab = 'benchmarks';
      await reloadBootstrap(true);
      showToast(f.compId ? '已更新对标报告并重算差距分析' : '已添加到项目对标标尺并重算差距分析', 'success');
      return;
    }
    if (el.dataset.deleteCompetitor) {
      const [cid, compId] = el.dataset.deleteCompetitor.split(':');
      await api.deleteCampaignCompetitor(cid, compId);
      await reloadBootstrap(true);
      showToast('已移除该对标记录', 'success');
      return;
    }
    if (el.dataset.openRoundForm) {
      ctx.ui.roundForm = initRoundForm(ctx, el.dataset.openRoundForm);
      ctx.ui.taskView = 'round-form';
      ctx.ui.drawer = null;
      if (ctx.ui.route !== 'tasks') navigate('tasks', null);
      else renderPage();
      return;
    }
    if (el.dataset.editRound) {
      const [cid, rid] = el.dataset.editRound.split(':');
      const camp = (ctx.data.campaigns || []).find((c) => c.id === cid);
      const rd = (camp?.rounds || []).find((x) => x.id === rid);
      if (rd) {
        ctx.ui.roundForm = {
          campaignId: cid,
          roundId: rid,
          ladder_level: rd.ladder_level || 'L1',
          title: rd.title || '',
          hypothesis: rd.hypothesis || '',
          git_branch: rd.git_branch || '',
          git_commit: rd.git_commit || '',
        };
        ctx.ui.taskView = 'round-form';
        ctx.ui.drawer = null;
        renderPage();
      }
      return;
    }
    if (el.dataset.submitRound) {
      const f = ctx.ui.roundForm || ctx.ui.drawer?.form;
      if (!f?.title?.trim()) { showToast('请填写本轮优化主题', 'warning'); return; }
      const lvl = f.ladder_level || 'L1';
      const typeMap = { Baseline: 'onboarding_baseline', L1: 'l1_config', L2: 'l2_cache_storage', L3: 'l3_kernel_runtime', L4: 'l4_algorithm', Day0: 'day0_bringup' };
      const payload = {
        round_type: typeMap[lvl] || 'l1_config',
        ladder_level: lvl,
        title: f.title.trim(),
        hypothesis: (f.hypothesis || '').trim(),
        git_branch: (f.git_branch || '').trim(),
        git_commit: (f.git_commit || '').trim(),
      };
      if (f.roundId) {
        await api.updateCampaignRound(el.dataset.submitRound, f.roundId, payload);
      } else {
        await api.createCampaignRound(el.dataset.submitRound, payload);
      }
      ctx.ui.drawer = null;
      ctx.ui.roundForm = null;
      ctx.ui.taskView = 'campaigns';
      ctx.ui.campaignTab = 'rounds';
      await reloadBootstrap(true);
      showToast(f.roundId ? '已更新优化轮次记录' : '已开启新一轮优化记录', 'success');
      return;
    }
    if (el.dataset.markDeadEnd) {
      const [cid, rid] = el.dataset.markDeadEnd.split(':');
      ctx.ui.drawer = { type: 'dead-end-form', campaignId: cid, roundId: rid };
      renderOverlays(ctx);
      return;
    }
    if (el.dataset.submitDeadEnd) {
      const [cid, rid] = el.dataset.submitDeadEnd.split(':');
      const f = ctx.ui.drawer?.form;
      await api.updateCampaignRound(cid, rid, {
        decision: 'reverted_dead_end',
        dead_end_reason: (f?.dead_end_reason || '未通过门控或性能退化，已回滚').trim(),
      });
      ctx.ui.drawer = null;
      await reloadBootstrap(true);
      showToast('已标记为无效/回滚并归档记录', 'success');
      return;
    }
    if (el.dataset.launchCampaignTask) {
      const cid = el.dataset.launchCampaignTask;
      const mode = el.dataset.launchMode || 'onboarding_baseline';
      const rid = el.dataset.launchRound || '';
      ctx.ui.taskForm = initTaskForm(ctx, { campaign_id: cid, round_id: rid, task_mode: mode });
      ctx.ui.taskView = 'create';
      navigate('tasks', 'new');
      return;
    }

    // Custom Evalith Evaluation Suites Management & Full-Width Subpage
    if (el.dataset.openSuiteForm) {
      const mode = el.dataset.openSuiteForm;
      ctx.ui.suiteForm = initSuiteForm(ctx, {
        mode,
        suiteId: el.dataset.suiteId || '',
        sourceSuiteId: el.dataset.suiteSource || '',
        campaignId: el.dataset.suiteCampaign || '',
        returnToTask: el.dataset.suiteReturnTask === '1',
      });
      ctx.ui.taskView = 'suite-form';
      if (ctx.ui.route !== 'tasks') navigate('tasks', null);
      else renderPage();
      return;
    }
    if (el.dataset.suiteTemplate && ctx.ui.suiteForm) {
      const idx = el.dataset.suiteTemplate.indexOf(':');
      const kind = el.dataset.suiteTemplate.slice(0, idx);
      const id = el.dataset.suiteTemplate.slice(idx + 1);
      const keepReturn = Boolean(ctx.ui.suiteForm.returnToTask);
      if (kind === 'campaign') {
        ctx.ui.suiteForm = initSuiteForm(ctx, { mode: 'from_campaign', campaignId: id, returnToTask: keepReturn });
      } else if (kind === 'clone') {
        ctx.ui.suiteForm = initSuiteForm(ctx, { mode: 'clone', sourceSuiteId: id, returnToTask: keepReturn });
      }
      renderPage();
      return;
    }
    if (el.dataset.suitePick && ctx.ui.suiteForm) {
      const idx = el.dataset.suitePick.indexOf(':');
      const field = el.dataset.suitePick.slice(0, idx);
      const val = el.dataset.suitePick.slice(idx + 1);
      ctx.ui.suiteForm[field] = field === 'cold_jit_ratio_threshold' ? Number(val) : val;
      renderPage();
      return;
    }
    if (el.dataset.suiteToggleGate && ctx.ui.suiteForm) {
      const cid = el.dataset.suiteToggleGate;
      const gates = ctx.ui.suiteForm.gates || [];
      const existsIdx = gates.findIndex((g) => g.case_id === cid);
      if (existsIdx >= 0) {
        gates.splice(existsIdx, 1);
      } else {
        const tpl = EVALITH_GATE_TEMPLATES.find((t) => t.case_id === cid);
        if (tpl) {
          gates.push({
            case_id: tpl.case_id,
            kind: tpl.kind,
            prompt: tpl.prompt,
            expected_substring: tpl.expected_substring,
            target_tokens: tpl.target_tokens,
            min_cached_tokens: tpl.min_cached_tokens,
            max_tokens: tpl.max_tokens,
          });
        }
      }
      ctx.ui.suiteForm.gates = gates;
      renderPage();
      return;
    }
    if (el.dataset.suiteAddGate && ctx.ui.suiteForm) {
      const kind = el.dataset.suiteAddGate;
      const gates = ctx.ui.suiteForm.gates || [];
      const seq = gates.length + 1;
      const presets = {
        greedy_exact: {
          case_id: `custom_prompt_${seq}`,
          kind: 'greedy_exact',
          prompt: 'What is 128 + 256? Reply with only the final integer.',
          expected_substring: '384',
          target_tokens: 0,
          min_cached_tokens: 0,
          max_tokens: 128,
        },
        needle_long_cold: {
          case_id: `custom_needle_64k_cold_${seq}`,
          kind: 'needle_long_cold',
          prompt: '',
          expected_substring: '918273',
          target_tokens: 65536,
          min_cached_tokens: 0,
          max_tokens: 512,
        },
        needle_long_warm_apc: {
          case_id: `custom_needle_64k_warm_${seq}`,
          kind: 'needle_long_warm_apc',
          prompt: '',
          expected_substring: '918273',
          target_tokens: 65536,
          min_cached_tokens: 32768,
          max_tokens: 512,
        },
        misaligned_concurrent_apc: {
          case_id: `custom_misaligned_apc_${seq}`,
          kind: 'misaligned_concurrent_apc',
          prompt: '',
          expected_substring: '647382',
          target_tokens: 8192,
          min_cached_tokens: 4096,
          max_tokens: 512,
        },
      };
      gates.push(presets[kind] || presets.greedy_exact);
      ctx.ui.suiteForm.gates = gates;
      renderPage();
      return;
    }
    if (el.dataset.suiteRemoveGate !== undefined && ctx.ui.suiteForm) {
      const idx = Number(el.dataset.suiteRemoveGate);
      if (!Number.isNaN(idx)) {
        (ctx.ui.suiteForm.gates || []).splice(idx, 1);
        renderPage();
      }
      return;
    }
    if (el.dataset.suiteCgatePick && ctx.ui.suiteForm) {
      const parts = el.dataset.suiteCgatePick.split(':');
      const idx = Number(parts[0]);
      const field = parts[1];
      const rawVal = parts.slice(2).join(':');
      const g = (ctx.ui.suiteForm.gates || [])[idx];
      if (g) {
        if (field === 'kind') {
          g.kind = rawVal;
          if (rawVal === 'greedy_exact') {
            g.target_tokens = 0;
            g.min_cached_tokens = 0;
          } else {
            if (!g.target_tokens) g.target_tokens = rawVal.includes('long') ? 32768 : 4500;
            if (rawVal.includes('warm') || rawVal === 'misaligned_concurrent_apc') {
              if (!g.min_cached_tokens) g.min_cached_tokens = Math.floor(g.target_tokens / 2);
            } else {
              g.min_cached_tokens = 0;
            }
          }
        } else {
          g[field] = Number(rawVal);
          if (field === 'target_tokens' && (g.kind.includes('warm') || g.kind === 'misaligned_concurrent_apc')) {
            g.min_cached_tokens = Math.floor(Number(rawVal) / 2);
          }
        }
        renderPage();
      }
      return;
    }
    if (el.dataset.suiteAddScenario && ctx.ui.suiteForm) {
      const preset = SCENARIO_QUICK_PRESETS.find((p) => p.id === el.dataset.suiteAddScenario) || SCENARIO_QUICK_PRESETS[0];
      const scList = ctx.ui.suiteForm.scenarios || [];
      const nextIdx = scList.length + 1;
      const item = {
        scenario_id: `sc_${nextIdx}_${preset.input_tokens}_c${preset.concurrency}`,
        input_tokens: preset.input_tokens,
        output_tokens: preset.output_tokens,
        prefix_hit_ratio: preset.prefix_hit_ratio,
        concurrency: preset.concurrency,
        weight: preset.weight,
        cold_jit_check: preset.cold_jit_check,
      };
      item.title = buildSuiteScenarioTitle(item);
      scList.push(item);
      ctx.ui.suiteForm.scenarios = scList;
      renderPage();
      return;
    }
    if (el.dataset.suiteRemoveScenario !== undefined && ctx.ui.suiteForm) {
      const idx = Number(el.dataset.suiteRemoveScenario);
      if (!Number.isNaN(idx)) {
        (ctx.ui.suiteForm.scenarios || []).splice(idx, 1);
        renderPage();
      }
      return;
    }
    if (el.dataset.suiteScPick && ctx.ui.suiteForm) {
      const parts = el.dataset.suiteScPick.split(':');
      const idx = Number(parts[0]);
      const field = parts[1];
      const rawVal = parts.slice(2).join(':');
      const sc = (ctx.ui.suiteForm.scenarios || [])[idx];
      if (sc) {
        if (field === 'cold_jit_check') sc.cold_jit_check = rawVal === '1';
        else sc[field] = Number(rawVal);
        sc.title = buildSuiteScenarioTitle(sc);
        sc.scenario_id = `sc_${idx + 1}_${sc.input_tokens}_c${sc.concurrency}`;
        renderPage();
      }
      return;
    }
    if (el.dataset.suiteToggleAgentTrace && ctx.ui.suiteForm) {
      ctx.ui.suiteForm.enable_agent_trace = !ctx.ui.suiteForm.enable_agent_trace;
      renderPage();
      return;
    }
    if (el.dataset.submitSuite && ctx.ui.suiteForm) {
      const f = ctx.ui.suiteForm;
      const payload = buildSuiteSpecPayload(f);
      if (!payload.suite_id || !payload.name) {
        showToast('请填写套件 ID（英文标识）与展示名称', 'warning');
        return;
      }
      const isEdit = f.editId && f.editId !== 'new';
      const saved = isEdit
        ? await api.updateSuite(f.editId, payload)
        : await api.createSuite(payload);
      const goTask = el.dataset.submitSuite === 'save_and_task' || f.returnToTask;
      ctx.ui.suiteForm = null;
      await reloadBootstrap(true);
      if (goTask) {
        ctx.ui.taskForm = ctx.ui.taskForm || initTaskForm(ctx, { suite_id: saved.id });
        ctx.ui.taskForm.suite_id = saved.id;
        ctx.ui.taskView = 'create';
        navigate('tasks', 'new');
      } else {
        ctx.ui.taskView = 'suites';
        renderPage();
      }
      showToast(isEdit ? `评测套件 ${saved.id} 已更新` : `评测套件 ${saved.id} 已创建并可直接用于验证任务`, 'success');
      return;
    }
    if (el.dataset.deleteSuite) {
      const sid = el.dataset.deleteSuite;
      if (!window.confirm(`确认删除自定义评测套件「${sid}」？历史收据记录不会被删除。`)) return;
      await api.deleteSuite(sid);
      await reloadBootstrap(true);
      showToast(`已删除自定义评测套件 ${sid}`, 'success');
      return;
    }
    if (el.dataset.useSuiteForTask) {
      const sid = el.dataset.useSuiteForTask;
      ctx.ui.taskForm = initTaskForm(ctx, { suite_id: sid, campaign_id: ctx.ui.activeCampaignId || '' });
      ctx.ui.taskView = 'create';
      navigate('tasks', 'new');
      return;
    }

    // Pipeline Tasks & Create Subpage (#tasks/new)
    if (el.dataset.closeTaskCreate) {
      ctx.ui.taskView = 'campaigns';
      navigate('tasks', null);
      return;
    }
    if (el.dataset.taskView) {
      ctx.ui.taskView = el.dataset.taskView;
      if (ctx.ui.taskView === 'create' && !ctx.ui.taskForm) ctx.ui.taskForm = initTaskForm(ctx);
      renderPage();
      return;
    }
    if (el.dataset.tfTab) { ctx.ui.taskFilter = el.dataset.tfTab; renderPage(); return; }
    if (el.dataset.openTaskForm) {
      ctx.ui.taskForm = initTaskForm(ctx);
      ctx.ui.taskView = 'create';
      navigate('tasks', 'new');
      return;
    }
    if (el.dataset.quickLaunchTask) {
      const mode = el.dataset.quickLaunchTask;
      const weightId = el.dataset.weightId || '';
      ctx.ui.taskForm = initTaskForm(ctx, { task_mode: mode, weight_id: weightId });
      ctx.ui.taskView = 'create';
      navigate('tasks', 'new');
      return;
    }
    if (el.dataset.selectTaskMode) {
      const f = ctx.ui.taskForm || initTaskForm(ctx);
      const modeId = el.dataset.selectTaskMode;
      const mc = MODE_CARDS.find((c) => c.id === modeId);
      f.task_mode = modeId;
      if (mc) {
        f.keep_sandbox_for_review = mc.defaultKeepSandbox;
        if (!f.nameTouched) {
          const w = ctx.data.weights.find((x) => x.id === f.weight_id);
          f.name = w ? `${w.name} · ${mc.defaultNameSuffix}` : `新建${mc.defaultNameSuffix}任务`;
        }
      }
      renderPage();
      return;
    }
    if (el.dataset.toggleTaskGpu !== undefined) {
      const f = ctx.ui.taskForm || initTaskForm(ctx);
      const idx = String(el.dataset.toggleTaskGpu);
      const list = (f.gpu_indices || '').split(',').map((s) => s.trim()).filter(Boolean);
      const exists = list.includes(idx);
      const next = exists ? list.filter((x) => x !== idx) : [...list, idx];
      next.sort((a, b) => Number(a) - Number(b));
      f.gpu_indices = next.length ? next.join(',') : idx;
      renderPage();
      return;
    }
    if (el.dataset.openTaskDetail) {
      ctx.ui.drawer = null;
      ctx.ui.taskWsReturnView = ctx.ui.taskView && ctx.ui.taskView !== 'task-detail' ? ctx.ui.taskView : 'tasks';
      ctx.ui.activeTaskId = el.dataset.openTaskDetail;
      ctx.ui.activeDay0RunId = null;
      ctx.ui.taskWsTab = null;
      ctx.ui.taskWsEvFilter = 'all';
      ctx.ui.resumeDraft = null;
      ctx.ui.taskView = 'task-detail';
      if (ctx.ui.route !== 'tasks') {
        navigate('tasks');
      } else {
        renderPage();
      }
      renderOverlays(ctx);
      syncDay0EventStream();
      return;
    }
    if (el.dataset.closeTaskWorkspace) {
      stopDay0EventStream();
      ctx.ui.taskView = ctx.ui.taskWsReturnView || 'tasks';
      renderPage();
      return;
    }
    if (el.dataset.wsTab) {
      ctx.ui.taskWsTab = el.dataset.wsTab;
      renderPage();
      return;
    }
    if (el.dataset.wsEvFilter) {
      ctx.ui.taskWsEvFilter = el.dataset.wsEvFilter;
      renderPage();
      return;
    }
    if (el.dataset.selectWsDay0) {
      ctx.ui.activeDay0RunId = el.dataset.selectWsDay0;
      ctx.ui.resumeDraft = null;
      renderPage();
      syncDay0EventStream();
      return;
    }
    if (el.dataset.wsPickFile) {
      ctx.ui.taskWsFile = el.dataset.wsPickFile;
      renderPage();
      return;
    }
    if (el.dataset.wsOpenFile) {
      ctx.ui.taskWsFile = el.dataset.wsOpenFile;
      ctx.ui.taskWsTab = 'code';
      renderPage();
      return;
    }
    if (el.dataset.resumeCfgEffort) {
      ctx.ui.resumeDraft = ctx.ui.resumeDraft || {};
      ctx.ui.resumeDraft.reasoning_effort = el.dataset.resumeCfgEffort;
      renderPage();
      return;
    }
    if (el.dataset.resumeCfgCtx) {
      ctx.ui.resumeDraft = ctx.ui.resumeDraft || {};
      ctx.ui.resumeDraft.max_context_tokens = Number(el.dataset.resumeCfgCtx);
      renderPage();
      return;
    }
    if (el.dataset.resumeCfgSteps !== undefined) {
      ctx.ui.resumeDraft = ctx.ui.resumeDraft || {};
      ctx.ui.resumeDraft.max_steps = Number(el.dataset.resumeCfgSteps);
      renderPage();
      return;
    }
    if (el.dataset.pauseDay0Run) {
      const rid = el.dataset.pauseDay0Run;
      await api.pauseDay0Run(rid);
      showToast('已发送暂停指令，正在保存完整上下文检查点…', 'warning');
      return;
    }
    if (el.dataset.resumeDay0Run) {
      const rid = el.dataset.resumeDay0Run;
      const ta = document.querySelector(`[data-resume-instruction="${CSS.escape(rid)}"]`);
      const inst = (ta?.value || '').trim();
      const rd = ctx.ui.resumeDraft || {};
      await api.resumeDay0Run(rid, {
        instruction: inst,
        runtime_config: {
          reasoning_effort: rd.reasoning_effort || 'medium',
          max_context_tokens: Number(rd.max_context_tokens || 200000),
          max_steps: Number(rd.max_steps ?? 0),
        },
      });
      if (ctx.ui.resumeDraft) ctx.ui.resumeDraft.instruction = '';
      await reloadBootstrap(true);
      renderPage();
      syncDay0EventStream();
      showToast('已从中断处无缝恢复 Agent 执行', 'success');
      return;
    }
    if (el.dataset.pickDay0Cfg && ctx.ui.drawer?.type === 'day0-retry') {
      const [k, v] = el.dataset.pickDay0Cfg.split(':');
      ctx.ui.drawer.form[k] = (k === 'max_context_tokens' || k === 'max_steps') ? Number(v) : v;
      renderOverlays(ctx);
      return;
    }
    if (el.dataset.rolePickPrimary) {
      const [rk, mid] = el.dataset.rolePickPrimary.split('|');
      const role = (ctx.data.roleBindings || []).find((r) => r.role_key === rk) || {};
      await api.updateRoleBinding(rk, {
        primary_model_id: mid || null,
        fallback_model_id: role.fallback_model_id || null,
      });
      await reloadBootstrap(true);
      renderPage();
      showToast('已更新 Agent 角色主模型绑定', 'success');
      return;
    }
    if (el.dataset.rolePickFallback) {
      const [rk, mid] = el.dataset.rolePickFallback.split('|');
      const role = (ctx.data.roleBindings || []).find((r) => r.role_key === rk) || {};
      await api.updateRoleBinding(rk, {
        primary_model_id: role.primary_model_id || null,
        fallback_model_id: mid || null,
      });
      await reloadBootstrap(true);
      renderPage();
      showToast('已更新 Agent 角色备用模型绑定', 'success');
      return;
    }
    if (el.dataset.rolePickCfg) {
      const [rk, k, v] = el.dataset.rolePickCfg.split('|');
      const role = (ctx.data.roleBindings || []).find((r) => r.role_key === rk) || {};
      const val = (k === 'max_context_tokens' || k === 'max_steps') ? Number(v) : v;
      await api.updateRoleBinding(rk, {
        primary_model_id: role.primary_model_id || null,
        fallback_model_id: role.fallback_model_id || null,
        runtime_config: { ...(role.runtime_config || {}), [k]: val },
      });
      await reloadBootstrap(true);
      renderPage();
      showToast('已保存 Agent 角色默认运行参数', 'success');
      return;
    }
    if (el.dataset.selectDay0Attempt && ctx.ui.drawer?.type === 'task-detail') {
      ctx.ui.drawer.day0RunId = el.dataset.selectDay0Attempt;
      renderOverlays(ctx);
      syncDay0EventStream();
      return;
    }
    if (el.dataset.cancelDay0Run) {
      const rid = el.dataset.cancelDay0Run;
      await api.cancelDay0Run(rid);
      showToast('已发送中止指令，Agent 将在当前步骤安全停止', 'warning');
      return;
    }
    if (el.dataset.sendDay0Steer) {
      const rid = el.dataset.sendDay0Steer;
      const inp = document.querySelector(`[data-day0-steer-input="${CSS.escape(rid)}"]`);
      const msg = (inp?.value || '').trim();
      if (!msg) { showToast('请输入要发送给运行中 Agent 的指令', 'warning'); return; }
      await api.steerDay0Run(rid, msg);
      if (inp) inp.value = '';
      showToast('已向运行中的 Agent 注入实时指令，下一轮立即生效', 'success');
      return;
    }
    if (el.dataset.promoteDay0Run) {
      const rid = el.dataset.promoteDay0Run;
      const res = await api.promoteDay0Run(rid);
      await reloadBootstrap(true);
      ctx.ui.taskForm = initTaskForm(ctx, res.taskPreset || {});
      ctx.ui.taskView = 'create';
      ctx.ui.drawer = null;
      renderOverlays(ctx);
      navigate('tasks', 'new');
      showToast(`已将 AI 生成的 Runner 注册为组件版本「${res.version?.name || 'Day-0 AI'}」，可直接启动部署与基线验证`, 'success', 4500);
      return;
    }
    if (el.dataset.openDay0Retry) {
      const tid = el.dataset.openDay0Retry;
      const prev = await api.previewDay0Prompt(tid, '');
      ctx.ui.drawer = {
        type: 'day0-retry',
        taskId: tid,
        form: {
          model_pk: '',
          user_feedback: '',
          system_prompt: prev.system_prompt || '',
          user_prompt: prev.user_prompt || '',
          auto_apply: true,
          save_as_default_prompt: false,
          next_attempt_no: prev.next_attempt_no || 1,
        },
      };
      renderOverlays(ctx);
      return;
    }
    if (el.dataset.pickDay0Model !== undefined && ctx.ui.drawer?.type === 'day0-retry') {
      ctx.ui.drawer.form.model_pk = el.dataset.pickDay0Model;
      renderOverlays(ctx);
      return;
    }
    if (el.dataset.day0QuickFeedback && ctx.ui.drawer?.type === 'day0-retry') {
      const f = ctx.ui.drawer.form;
      const chip = el.dataset.day0QuickFeedback;
      f.user_feedback = f.user_feedback?.trim() ? `${f.user_feedback.trim()}\n- ${chip}` : `- ${chip}`;
      renderOverlays(ctx);
      return;
    }
    if (el.dataset.day0RerenderPrompt && ctx.ui.drawer?.type === 'day0-retry') {
      const tid = el.dataset.day0RerenderPrompt;
      const f = ctx.ui.drawer.form;
      const prev = await api.previewDay0Prompt(tid, f.user_feedback || '');
      f.user_prompt = prev.user_prompt || f.user_prompt;
      if (!f.system_prompt?.trim()) f.system_prompt = prev.system_prompt || '';
      renderOverlays(ctx);
      showToast('已将最新改进反馈注入提示词', 'success');
      return;
    }
    if (el.dataset.submitDay0Retry && ctx.ui.drawer?.type === 'day0-retry') {
      const tid = el.dataset.submitDay0Retry;
      const f = ctx.ui.drawer.form || {};
      const created = await api.triggerDay0Run(tid, {
        model_pk: f.model_pk || '',
        system_prompt: f.system_prompt || '',
        user_prompt: f.user_prompt || '',
        user_feedback: f.user_feedback || '',
        auto_apply: f.auto_apply !== false,
        save_as_default_prompt: Boolean(f.save_as_default_prompt),
        runtime_config: {
          executor: f.executor || 'opencode',
          reasoning_effort: f.reasoning_effort || 'medium',
          max_context_tokens: Number(f.max_context_tokens || 200000),
          max_steps: Number(f.max_steps ?? 0),
        },
      });
      ctx.ui.drawer = null;
      ctx.ui.activeTaskId = tid;
      ctx.ui.activeDay0RunId = created.id;
      ctx.ui.taskView = 'task-detail';
      await reloadBootstrap(true);
      renderOverlays(ctx);
      renderPage();
      syncDay0EventStream();
      showToast(
        created.status === 'needs_model'
          ? '尚未配置可用 AI 模型，请前往「AI 模型配置」绑定后重试'
          : `已触发第 ${created.attempt_no} 次 Day-0 AI 编写（${created.ai_model_label || '默认模型'}）`,
        created.status === 'needs_model' ? 'warning' : 'success',
      );
      return;
    }
    if (el.dataset.openDay0Prompt) {
      const tpl = await api.getDay0PromptTemplate();
      ctx.data.day0PromptTemplate = tpl;
      ctx.ui.drawer = {
        type: 'day0-prompt',
        form: {
          system_prompt: tpl.system_prompt || '',
          user_prompt_template: tpl.user_prompt_template || '',
        },
      };
      renderOverlays(ctx);
      return;
    }
    if (el.dataset.submitDay0Prompt && ctx.ui.drawer?.type === 'day0-prompt') {
      const action = el.dataset.submitDay0Prompt;
      const f = ctx.ui.drawer.form || {};
      const saved = await api.updateDay0PromptTemplate(
        action === 'reset'
          ? { reset: true }
          : { system_prompt: f.system_prompt || '', user_prompt_template: f.user_prompt_template || '', reset: false },
      );
      ctx.data.day0PromptTemplate = saved;
      if (action === 'reset') {
        ctx.ui.drawer.form = {
          system_prompt: saved.system_prompt,
          user_prompt_template: saved.user_prompt_template,
        };
        renderOverlays(ctx);
        showToast('已恢复内置默认 Day-0 提示词模板', 'info');
      } else {
        ctx.ui.drawer = null;
        renderOverlays(ctx);
        showToast('全局默认 Day-0 提示词模板已保存', 'success');
      }
      return;
    }
    if (el.dataset.jumpDay0Round) {
      const t = (ctx.data.tasks || []).find((x) => x.id === el.dataset.jumpDay0Round);
      if (t && t.campaign_id) {
        const log = t.log_text || '';
        const mType = (log.match(/model_type=([a-zA-Z0-9_.-]+)/) || log.match(/model_type='([^']+)'/) || [])[1] || '';
        const backend = (log.match(/backend=([a-zA-Z0-9_.-]+)/) || log.match(/backend='([^']+)'/) || [])[1] || '';
        const capErr = (log.split('\n').find((l) => l.includes('[capabilities ERROR]')) || t.error_message || '').trim();
        const w = (ctx.data.weights || []).find((x) => x.id === t.weight_id);
        const targetLabel = mType || w?.name || t.name;
        ctx.ui.activeCampaignId = t.campaign_id;
        ctx.ui.roundForm = initRoundForm(ctx, t.campaign_id, {
          ladder_level: 'Day0',
          title: `Day-0 架构适配：${targetLabel}${backend ? ` (${backend})` : ''}`,
          hypothesis: `来源任务 ${t.id} 离线预检阻断：\n${capErr}\n\n本轮目标：对齐 HF Eager 逐层参考，在 ${backend || '目标后端'} 注册并实现 ${targetLabel} StepRunner 后重新执行能力预检与首次基线确认。`,
        });
        ctx.ui.taskView = 'round-form';
        ctx.ui.drawer = null;
        if (ctx.ui.route !== 'tasks') navigate('tasks', null);
        else { renderOverlays(ctx); renderPage(); }
        showToast('已预填 Day-0 架构适配轮次，确认后即可创建', 'info');
      }
      return;
    }
    if (el.dataset.jumpTaskIssue) {
      const t = (ctx.data.tasks || []).find((x) => x.id === el.dataset.jumpTaskIssue);
      if (t) {
        const log = t.log_text || '';
        const isDay0 = /Day-0|capabilities ERROR|does not support model_type|runner=NONE/i.test(`${t.error_message || ''}\n${log}`);
        const mType = (log.match(/model_type=([a-zA-Z0-9_.-]+)/) || log.match(/model_type='([^']+)'/) || [])[1] || '';
        const backend = (log.match(/backend=([a-zA-Z0-9_.-]+)/) || log.match(/backend='([^']+)'/) || [])[1] || '';
        const keyLines = log.split('\n').filter((l) => /\[capabilities|BLOCKED|ERROR|FAIL/i.test(l)).slice(-8).join('\n');
        const tags = [isDay0 ? 'day0' : 'task-failed', backend, mType, 'xengine'].filter(Boolean);
        ctx.ui.drawer = {
          type: 'issue-form',
          id: 'new',
          form: {
            title: isDay0
              ? `[Day-0 阻断] ${backend || '目标后端'} 暂不支持 ${mType || t.name}`
              : `[任务失败] ${t.name}`,
            status: 'open',
            stage: isDay0 ? 'stage-day0' : 'stage-eval',
            server: t.machine_name || t.machine_id || '',
            tagsText: tags.join(', '),
            summary: `关联任务：${t.id}（${t.name}）\n阻断信息：${t.error_message || '执行失败'}\n\n关键日志：\n${keyLines || log.slice(-600)}`,
          },
        };
        renderOverlays(ctx);
      }
      return;
    }
    if (el.dataset.retryTask) {
      const t = (ctx.data.tasks || []).find((x) => x.id === el.dataset.retryTask);
      if (t) {
        ctx.ui.taskForm = initTaskForm(ctx, {
          campaign_id: t.campaign_id || '',
          task_mode: t.task_mode || 'onboarding_baseline',
          machine_id: t.machine_id || '',
          gpu_indices: t.gpu_indices || '0',
          weight_id: t.weight_id || '',
          base_image_id: t.base_image_id || '',
          xengine_version_id: t.xengine_version_id || '',
          evalith_version_id: t.evalith_version_id || '',
          evolith_version_id: t.evolith_version_id || '',
          suite_id: t.suite_id || 'quick_smoke',
          baseline_receipt_id: t.baseline_receipt_id || '',
          only_preflight: Boolean(t.only_preflight),
        });
        ctx.ui.taskView = 'create';
        ctx.ui.drawer = null;
        if (ctx.ui.route !== 'tasks') navigate('tasks', 'new');
        else { renderOverlays(ctx); renderPage(); }
        showToast('已回填原任务参数，可切换 XEngine 版本、镜像或卡槽后重跑', 'info');
      }
      return;
    }
    if (el.dataset.jumpCampaign) {
      ctx.ui.activeCampaignId = el.dataset.jumpCampaign;
      ctx.ui.taskView = 'campaigns';
      ctx.ui.drawer = null;
      if (ctx.ui.route !== 'tasks') navigate('tasks', null);
      else { renderOverlays(ctx); renderPage(); }
      return;
    }
    if (el.dataset.jumpComponents) {
      ctx.ui.compTab = 'versions';
      ctx.ui.compKindFilter = el.dataset.jumpComponents || 'all';
      ctx.ui.drawer = null;
      renderOverlays(ctx);
      navigate('components');
      return;
    }
    if (el.dataset.submitTask) {
      const f = ctx.ui.taskForm;
      if (!f?.name?.trim() || !f?.machine_id || !f?.weight_id) { showToast('请完整填写任务名、算力机与模型权重', 'warning'); return; }
      const useExistingSbx = Boolean(f.sandbox_id);
      const created = await api.createTask({
        name: f.name.trim(),
        task_mode: f.task_mode || 'onboarding_baseline',
        only_preflight: Boolean(f.only_preflight),
        campaign_id: f.campaign_id || '',
        round_id: f.round_id || '',
        round_title: f.round_title || '',
        round_hypothesis: f.round_hypothesis || '',
        round_ladder_level: f.round_ladder_level || '',
        machine_id: f.machine_id,
        gpu_indices: (f.gpu_indices || '0').trim(),
        weight_id: f.weight_id,
        base_image_id: f.base_image_id || null,
        xengine_version_id: f.xengine_version_id || null,
        evolith_version_id: f.evolith_version_id || null,
        evalith_version_id: f.evalith_version_id || null,
        baseline_receipt_id: f.baseline_receipt_id || null,
        suite_id: f.suite_id || 'quick_smoke',
        auto_create_sandbox: !useExistingSbx,
        sandbox_id: useExistingSbx ? f.sandbox_id : null,
        sandbox_endpoint: (f.sandbox_endpoint || '').trim(),
        keep_sandbox_for_review: Boolean(f.keep_sandbox_for_review),
        enable_logprob_probe: Boolean(f.enable_logprob_probe),
        enable_greedy_probe: Boolean(f.enable_greedy_probe),
        launch_config: {
          max_model_len: Number(f.max_model_len) || 32768,
          max_seqs: Number(f.max_seqs) || 16,
          kv_cache_dtype: f.kv_cache_dtype || 'auto',
          external_cache_type: f.external_cache_type || 'none',
          external_cache_path: (f.external_cache_path || '').trim(),
          auto_stop_hours: Number(f.auto_stop_hours) || 4,
          extra_args: (f.extra_args || '').trim(),
        },
      });
      ctx.ui.taskForm = null;
      await reloadBootstrap(true);
      ctx.ui.taskView = 'tasks';
      navigate('tasks', null);
      ctx.ui.drawer = { type: 'task-detail', id: created.id };
      renderOverlays(ctx);
      showToast(`任务 ${created.id} 已启动，正在实时回传 SSH 日志`, 'success');
      return;
    }
    if (el.dataset.cancelTask) {
      await api.cancelTask(el.dataset.cancelTask);
      await reloadBootstrap(true);
      showToast('已发送任务终止指令', 'warning');
      return;
    }

    // Managed Sandboxes
    if (el.dataset.openSandboxForm) { ctx.ui.drawer = { type: 'sandbox-form' }; renderOverlays(ctx); return; }
    if (el.dataset.submitSandbox) {
      const f = ctx.ui.drawer?.form;
      if (!f?.name?.trim() || !f?.machine_id || !f?.weight_id || !f?.base_image_id) {
        showToast('请完整填写沙箱名、算力机、权重与基础镜像', 'warning');
        return;
      }
      ctx.ui.busyKey = 'sandbox-start';
      renderOverlays(ctx);
      showToast('正在目标机空闲卡拉起受管沙箱并等待 /ready 就绪（约 30–120 秒）…', 'info');
      const created = await api.createSandbox({
        name: f.name.trim(),
        machine_id: f.machine_id,
        weight_id: f.weight_id,
        base_image_id: f.base_image_id,
        xengine_version_id: f.xengine_version_id || null,
        gpu_indices: (f.gpu_indices || '0').trim(),
        served_model_name: (f.served_model_name || '').trim(),
        max_model_len: Number(f.max_model_len) || 32768,
        max_seqs: Number(f.max_seqs) || 16,
        kv_cache_dtype: f.kv_cache_dtype || 'auto',
        enable_prefix_caching: f.enable_prefix_caching !== false,
        auto_stop_hours: Number(f.auto_stop_hours) || 4,
        extra_args: (f.extra_args || '').trim(),
      });
      ctx.ui.busyKey = null;
      ctx.ui.drawer = null;
      await reloadBootstrap(true);
      showToast(`受管沙箱 ${created.container_name} 已就绪 (${created.endpoint_url})`, 'success');
      return;
    }
    if (el.dataset.checkSandbox) {
      const res = await api.checkSandboxHealth(el.dataset.checkSandbox);
      await reloadBootstrap(true);
      showToast(res.ok ? `沙箱健康正常 (/ready=200)` : `沙箱状态异常：${res.error}`, res.ok ? 'success' : 'warning');
      return;
    }
    if (el.dataset.openSandboxLogs) {
      const sid = el.dataset.openSandboxLogs;
      ctx.ui.drawer = { type: 'sandbox-logs', id: sid, logs: '正在拉取目标机容器日志…' };
      renderOverlays(ctx);
      const res = await api.getSandboxLogs(sid, 160);
      if (ctx.ui.drawer?.type === 'sandbox-logs' && ctx.ui.drawer.id === sid) {
        ctx.ui.drawer.logs = res.ok ? (res.logs || '(空日志)') : `拉取日志失败：${res.error}`;
        renderOverlays(ctx);
      }
      return;
    }
    if (el.dataset.confirmStopSandbox) {
      const sid = el.dataset.confirmStopSandbox;
      const cname = el.dataset.targetName || sid;
      ctx.ui.modal = {
        title: '确认停止受管沙箱并释放 GPU',
        bodyHtml: `<div class="text-sm text-muted">将执行 <code>docker rm -f ${escapeHtml(cname)}</code> 停止并清理该受管容器，立即释放其占用的 GPU 显存。宿主机上其他非受管容器不受影响。</div>`,
        footerHtml: `
          <button type="button" class="btn btn-danger" data-exec-stop-sandbox="${escapeHtml(sid)}">确认停止释卡</button>
          <button type="button" class="btn" data-close-overlay="modal">取消</button>
        `,
      };
      renderOverlays(ctx);
      return;
    }
    if (el.dataset.execStopSandbox) {
      const sid = el.dataset.execStopSandbox;
      await api.stopSandbox(sid);
      ctx.ui.modal = null;
      ctx.ui.reviewSandboxId = undefined;
      await reloadBootstrap(true);
      showToast('受管沙箱已停止，GPU 显存已释放', 'success');
      return;
    }

    // Releases & Local-Git Evolution Exports (Air-Gapped Bundle + Online Push)
    if (el.dataset.releaseTab) { ctx.ui.releaseTab = el.dataset.releaseTab; renderPage(); return; }
    if (el.dataset.openInitEvoWs) { ctx.ui.drawer = { type: 'init-evo-ws', compId: el.dataset.openInitEvoWs }; renderOverlays(ctx); return; }
    if (el.dataset.submitInitEvoWs) {
      const f = ctx.ui.drawer?.form;
      if (!f?.component_version_id || !f?.branch_name?.trim()) { showToast('请填写演化分支简称', 'warning'); return; }
      ctx.ui.busyKey = 'init-evo-ws';
      renderOverlays(ctx);
      const res = await api.initEvolutionWorkspace({
        component_version_id: f.component_version_id,
        branch_name: f.branch_name.trim(),
        machine_id: f.machine_id || '',
      });
      ctx.ui.busyKey = null;
      if (ctx.ui.drawer?.type === 'init-evo-ws') {
        ctx.ui.drawer.createdResult = res;
        renderOverlays(ctx);
      }
      showToast(`本地 Git 演化分支 ${res.branchName} 已就绪`, 'success');
      return;
    }
    if (el.dataset.openEvoExportForm) { ctx.ui.drawer = { type: 'evo-export-form' }; renderOverlays(ctx); return; }
    if (el.dataset.openEvoExportDetail) { ctx.ui.drawer = { type: 'evo-export-detail', id: el.dataset.openEvoExportDetail }; renderOverlays(ctx); return; }
    if (el.dataset.execInspectEvoRepo) {
      const f = ctx.ui.drawer?.form;
      if (!f?.repo_path?.trim()) { showToast('请先填写演化 Git 仓库绝对路径', 'warning'); return; }
      ctx.ui.busyKey = 'inspect-evo-repo';
      renderOverlays(ctx);
      const info = await api.inspectEvolutionRepo({
        repo_path: f.repo_path.trim(),
        machine_id: f.machine_id || '',
        base_commit: (f.base_commit || '').trim(),
      });
      ctx.ui.busyKey = null;
      if (ctx.ui.drawer?.type === 'evo-export-form') {
        ctx.ui.drawer.inspected = info;
        if (!f.base_commit && info.baseCommit) f.base_commit = info.baseCommit;
        if (!f.remote_url && info.remoteUrl) f.remote_url = info.remoteUrl;
        renderOverlays(ctx);
      }
      showToast(`识别到 ${info.commitCount} 个新增提交（${info.branch}）`, 'success');
      return;
    }
    if (el.dataset.submitEvoExport) {
      const f = ctx.ui.drawer?.form;
      if (!f?.name?.trim() || !f?.repo_path?.trim()) { showToast('请填写成果名称与演化 Git 仓库路径', 'warning'); return; }
      ctx.ui.busyKey = 'submit-evo-export';
      renderOverlays(ctx);
      const created = await api.createEvolutionExport({
        name: f.name.trim(),
        component: f.component || 'xengine',
        machine_id: f.machine_id || '',
        repo_path: f.repo_path.trim(),
        base_commit: (f.base_commit || '').trim(),
        export_mode: f.export_mode || 'offline_bundle',
        receipt_id: f.receipt_id || '',
        remote_url: (f.remote_url || '').trim(),
        target_branch: (f.target_branch || '').trim(),
        force_ignore_privacy: Boolean(f.force_ignore_privacy),
        created_by: (f.created_by || '杨家玮').trim(),
      });
      ctx.ui.busyKey = null;
      await reloadBootstrap(true);
      ctx.ui.releaseTab = 'evolution';
      ctx.ui.drawer = { type: 'evo-export-detail', id: created.id };
      renderAll();
      showToast(created.export_mode === 'online_push' ? `已推送分支 ${created.pushed_ref} 至上游仓库` : `离线演化成果带出包已生成，可立即下载`, 'success');
      return;
    }

    // Releases (Fail-Closed Publish & Compose Export)
    if (el.dataset.openReleaseForm) { ctx.ui.drawer = { type: 'release-form' }; renderOverlays(ctx); return; }
    if (el.dataset.openReleaseDetail) { ctx.ui.drawer = { type: 'release-detail', id: el.dataset.openReleaseDetail }; renderOverlays(ctx); return; }
    if (el.dataset.submitRelease) {
      const f = ctx.ui.drawer?.form;
      if (!f?.receipt_id || !f?.machine_id || !f?.tag?.trim()) {
        showToast('请完整填写签核报告、版本 Tag 与构建机', 'warning');
        return;
      }
      const created = await api.createRelease({
        tag: f.tag.trim(),
        name: (f.name || '').trim(),
        receipt_id: f.receipt_id,
        machine_id: f.machine_id,
        registry: (f.registry || '').trim(),
        base_image_uri: (f.base_image_uri || '').trim(),
        published_by: (f.published_by || '杨家玮').trim(),
        push_now: false,
      });
      await reloadBootstrap(true);
      ctx.ui.drawer = { type: 'release-detail', id: created.id };
      navigate('releases');
      showToast(`已启动 Dry-Run 隐私扫描与发布清单校验 (${created.tag})`, 'success');
      return;
    }
    if (el.dataset.confirmPublishRelease) {
      const relId = el.dataset.confirmPublishRelease;
      const tag = el.dataset.targetName || relId;
      ctx.ui.modal = {
        title: '确认正式构建并推送镜像',
        bodyHtml: `<div class="text-sm text-muted">将在构建机上运行 <code>publish_release_image.py --push --confirm-publish</code> 为版本 <strong>${escapeHtml(tag)}</strong> 执行真实镜像构建与推送。请确保构建机已完成目标仓库 <code>docker login</code>。</div>`,
        footerHtml: `
          <button type="button" class="btn btn-primary" data-exec-publish-release="${escapeHtml(relId)}">确认构建并推送</button>
          <button type="button" class="btn" data-close-overlay="modal">取消</button>
        `,
      };
      renderOverlays(ctx);
      return;
    }
    if (el.dataset.execPublishRelease) {
      const relId = el.dataset.execPublishRelease;
      await api.publishReleaseNow(relId);
      ctx.ui.modal = null;
      await reloadBootstrap(true);
      ctx.ui.drawer = { type: 'release-detail', id: relId };
      renderOverlays(ctx);
      showToast('已触发正式镜像构建与推送，日志实时刷新中', 'success');
      return;
    }
    if (el.dataset.downloadCompose) {
      const rel = (ctx.data.releases || []).find((x) => x.id === el.dataset.downloadCompose);
      if (rel?.compose_yaml) triggerFileDownload(`docker-compose.${rel.tag}.yaml`, rel.compose_yaml, 'text/yaml');
      return;
    }

    // 7 & 8. Receipts, Sign-off, Sandbox Proxy
    if (el.dataset.rfTab) { ctx.ui.reportFilters.tab = el.dataset.rfTab; renderPage(); return; }
    if (el.dataset.rfClear) { ctx.ui.reportFilters = { tab: 'all', schema: 'all', q: '' }; renderPage(); return; }
    if (el.dataset.clearReportSel) { ctx.ui.selectedReportIds = []; renderPage(); return; }
    if (el.dataset.openReceipt) { ctx.ui.drawer = { type: 'receipt', id: el.dataset.openReceipt, tab: 'summary' }; renderOverlays(ctx); return; }
    if (el.dataset.openCompare && ctx.ui.selectedReportIds.length === 2) {
      ctx.ui.drawer = { type: 'compare', ids: [...ctx.ui.selectedReportIds] };
      renderOverlays(ctx);
      return;
    }
    if (el.dataset.comparePair) {
      const pair = el.dataset.comparePair.split('|').filter(Boolean);
      if (pair.length === 2) {
        ctx.ui.drawer = { type: 'compare', ids: pair };
        renderOverlays(ctx);
      }
      return;
    }
    if (el.dataset.openImportReceipt) { ctx.ui.drawer = { type: 'import-receipt' }; renderOverlays(ctx); return; }

    if (el.dataset.submitImportReceipt) {
      const fileInput = document.getElementById('receipt-file-input');
      const textArea = document.getElementById('receipt-json-textarea');
      let rawText = (textArea?.value || '').trim();
      let filename = 'pasted_receipt.json';
      if (fileInput?.files?.[0]) {
        filename = fileInput.files[0].name;
        rawText = await fileInput.files[0].text();
      }
      if (!rawText) { showToast('请选择文件或粘贴 JSON 内容', 'warning'); return; }
      const parsed = JSON.parse(rawText);
      const imported = await api.importReceipt(filename, parsed);
      ctx.ui.drawer = null;
      await reloadBootstrap(true);
      showToast(`已导入报告 ${imported.id} 至 SQLite 报告库`, 'success');
      return;
    }

    if (el.dataset.toggleBaseline) {
      const id = el.dataset.toggleBaseline;
      const cur = el.dataset.currentBaseline === '1';
      await api.toggleBaseline(id, !cur);
      await reloadBootstrap(true);
      showToast(!cur ? `已将 ${id} 设为下轮基线` : `已取消 ${id} 基线标记`, 'info');
      return;
    }

    if (el.dataset.downloadReport) {
      const rid = el.dataset.downloadReport;
      const resp = await fetch(`/api/receipts/${encodeURIComponent(rid)}/raw`);
      if (resp.ok) {
        const text = await resp.text();
        triggerFileDownload(`${rid}.receipt.v1.json`, text, 'application/json');
      } else {
        const r = ctx.data.receipts.find((x) => x.id === rid);
        if (r) triggerFileDownload(`${r.id}.json`, JSON.stringify(r, null, 2), 'application/json');
      }
      return;
    }

    if (el.dataset.rfSchemaPill) {
      ctx.ui.reportFilters.schema = el.dataset.rfSchemaPill;
      renderPage();
      return;
    }
    if (el.dataset.openReceiptEdit) {
      const r = (ctx.data.receipts || []).find((x) => x.id === el.dataset.openReceiptEdit);
      if (r) {
        ctx.ui.editingReceiptForm = {
          id: r.id,
          engine: r.engine || '',
          version: r.version || '',
          model: r.model || '',
          hardware: r.hardware || '',
          phase_tag: r.phaseTag || '',
        };
        renderPage();
      }
      return;
    }
    if (el.dataset.closeReceiptEdit) {
      ctx.ui.editingReceiptForm = null;
      renderPage();
      return;
    }
    if (el.dataset.rcpEditPick && ctx.ui.editingReceiptForm) {
      const [k, v] = el.dataset.rcpEditPick.split(':');
      ctx.ui.editingReceiptForm[k] = v;
      renderPage();
      return;
    }
    if (el.dataset.submitReceiptEdit && ctx.ui.editingReceiptForm) {
      const f = ctx.ui.editingReceiptForm;
      await api.updateReceipt(el.dataset.submitReceiptEdit, {
        engine: (f.engine || '').trim(),
        version: (f.version || '').trim(),
        model: (f.model || '').trim(),
        hardware: (f.hardware || '').trim(),
        phase_tag: f.phase_tag || '',
      });
      ctx.ui.editingReceiptForm = null;
      await reloadBootstrap(true);
      showToast('验证报告元数据已更新', 'success');
      return;
    }
    if (el.dataset.batchDeleteReceipts) {
      const ids = [...(ctx.ui.selectedReportIds || [])];
      if (!ids.length) return;
      for (const id of ids) {
        await api.deleteReceipt(id);
      }
      ctx.ui.selectedReportIds = [];
      await reloadBootstrap(true);
      showToast(`已批量删除 ${ids.length} 份验证报告`, 'success');
      return;
    }

    if (el.dataset.gotoReview) { ctx.ui.drawer = null; ctx.ui.reviewSelectedId = el.dataset.gotoReview; ctx.ui.reviewSandboxId = undefined; navigate('review'); return; }
    if (el.dataset.reviewFilter) {
      ctx.ui.reviewFilter = el.dataset.reviewFilter;
      ctx.ui.reviewSelectedId = null;
      renderPage();
      return;
    }
    if (el.dataset.reviewRightTab) {
      ctx.ui.reviewRightTab = el.dataset.reviewRightTab;
      renderPage();
      return;
    }
    if (el.dataset.pickReviewSandbox) {
      ctx.ui.reviewSandboxId = el.dataset.pickReviewSandbox;
      renderPage();
      return;
    }
    if (el.dataset.selectReview) { ctx.ui.reviewSelectedId = el.dataset.selectReview; ctx.ui.reviewSandboxId = undefined; renderPage(); return; }

    if (el.dataset.signoffApprove) {
      const id = el.dataset.signoffApprove;
      const reviewer = '验收工程师';
      const note = (document.getElementById('review-signoff-note')?.value || '').trim();
      const res = await api.signoffReceipt(id, { status: 'approved', reviewer, note, bind_baseline: true, stop_sandbox: true });
      ctx.ui.reviewSandboxId = undefined;
      await reloadBootstrap(true);
      const extra = res.stoppedSandbox ? `，并已自动释放沙箱 ${res.stoppedSandbox}` : '';
      showToast(`已签核通过 ${id} 并晋升为下轮基线${extra}`, 'success');
      return;
    }

    if (el.dataset.signoffReset) {
      const id = el.dataset.signoffReset;
      await api.signoffReceipt(id, { status: 'pending', reviewer: '验收工程师', note: '', bind_baseline: false, stop_sandbox: false });
      await reloadBootstrap(true);
      showToast(`已撤销 ${id} 的签核状态，恢复为待验收`, 'success');
      return;
    }

    if (el.dataset.recordIssue) {
      const id = el.dataset.recordIssue;
      const r = ctx.data.receipts.find((x) => x.id === id);
      const reviewer = '验收工程师';
      const note = (document.getElementById('review-signoff-note')?.value || '').trim();
      if (!note) { showToast('请先在底部输入框填写退回原因或问题现象', 'warning'); return; }
      let fullSummary = note;
      const hist = ctx.ui.chatHistory[id] || [];
      if (hist.length) {
        const snippet = hist.slice(-4).map((m) => `[${m.role === 'user' ? '人工提问' : '沙箱回复'}] ${(m.content || m.text || '').slice(0, 320)}${m.meta ? ` (${m.meta})` : ''}`).join('\n');
        fullSummary += `\n\n---\n### 附带人工试测上下文\n${snippet}`;
      }
      await api.signoffReceipt(id, { status: 'rejected', reviewer, note, bind_baseline: false, stop_sandbox: false });
      const created = await api.createIssue({
        title: `[验收退回] ${r ? `${r.model} (${r.id})` : id}: ${note.slice(0, 52)}`,
        status: 'open',
        stage: 'stage-review',
        server: r?.hardware || '',
        receipt_id: id,
        tags: [r?.engine || 'xengine', 'human-review', 'evalith'].filter(Boolean),
        summary: fullSummary,
      });
      await reloadBootstrap(true);
      navigate('agent');
      showToast(`已退回并创建问题单 ${created.id}`, 'success');
      return;
    }

    if (el.dataset.sendRealChat || el.dataset.sendPreset) {
      const isPreset = Boolean(el.dataset.sendPreset);
      const rid = isPreset ? (el.dataset.reviewId || ctx.ui.reviewSelectedId) : el.dataset.sendRealChat;
      const preset = isPreset ? PRESET_PROMPTS.find((p) => p.key === el.dataset.sendPreset) : null;
      const runningSbxs = (ctx.data.sandboxes || []).filter((s) => s.status === 'running');
      const sbxId = ctx.ui.reviewSandboxId || runningSbxs[0]?.id || '';
      const sbx = runningSbxs.find((s) => s.id === sbxId);
      const rcp = (ctx.data.receipts || []).find((x) => x.id === rid);
      const model = sbx?.served_model_name || rcp?.model || '';
      const prompt = isPreset ? (preset?.prompt || '') : (document.getElementById('review-chat-input')?.value || '').trim();
      if (!sbxId) { showToast('当前没有运行中的受管沙箱，请先在执行任务或受管沙箱页拉起', 'warning'); return; }
      if (!prompt) { showToast('请输入测试提示词', 'warning'); return; }
      if (!ctx.ui.chatHistory[rid]) ctx.ui.chatHistory[rid] = [];
      ctx.ui.chatHistory[rid].push({ role: 'user', content: isPreset ? `[预设 · ${preset.label}]\n${prompt}` : prompt });
      ctx.ui.busyKey = 'sandbox';
      renderPage();
      try {
        const res = await api.sandboxChat({ sandbox_id: sbxId, endpoint: '', model, prompt });
        const via = res.viaMachine ? `经 SSH(${res.viaMachine})` : '直连';
        const replyBody = res.reasoning ? `[思考过程]\n${res.reasoning}\n\n[正式回答]\n${res.content || '(空)'}` : (res.content || '(空响应)');
        ctx.ui.chatHistory[rid].push({
          role: 'assistant',
          content: replyBody,
          latencyMs: res.elapsedMs,
          tokens: res.usage?.completion_tokens || 0,
          meta: via,
        });
      } catch (err) {
        ctx.ui.chatHistory[rid].push({ role: 'assistant', content: `调用失败：${err.message}`, error: true, meta: '代理报错' });
      } finally {
        ctx.ui.busyKey = null;
        renderPage();
      }
      return;
    }

    // 9. Issues CRUD (Full-width subpage + quick status filter/toggle)
    if (el.dataset.issueStatusFilter) {
      ctx.ui.issueStatusFilter = el.dataset.issueStatusFilter;
      renderPage();
      return;
    }
    if (el.dataset.quickIssueStatus) {
      const [iid, nextSt] = el.dataset.quickIssueStatus.split(':');
      const iss = (ctx.data.issues || []).find((x) => x.id === iid);
      if (iss) {
        await api.updateIssue(iid, {
          title: iss.title,
          status: nextSt,
          stage: iss.stage || '',
          server: iss.server || '',
          tags: iss.tags || [],
          summary: iss.summary || '',
        });
        await reloadBootstrap(true);
        showToast(`已将 ${iid} 状态切换为 ${nextSt}`, 'success');
      }
      return;
    }
    if (el.dataset.openIssue) { ctx.ui.drawer = { type: 'issue', id: el.dataset.openIssue }; renderOverlays(ctx); return; }
    if (el.dataset.openIssueForm) {
      const targetId = el.dataset.openIssueForm;
      const existing = targetId !== 'new' ? (ctx.data.issues || []).find((x) => x.id === targetId) : null;
      ctx.ui.issueSubpageForm = existing
        ? {
            id: existing.id,
            title: existing.title || '',
            status: existing.status || 'open',
            stage: existing.stage || 'stage-eval',
            server: existing.server || '',
            tagsText: (existing.tags || []).join(', '),
            body_md: existing.summary || '',
          }
        : { id: '', title: '', status: 'open', stage: 'stage-eval', server: '', tagsText: '', body_md: '' };
      ctx.ui.drawer = null;
      if (ctx.ui.route !== 'agent') navigate('agent');
      else renderPage();
      return;
    }
    if (el.dataset.closeIssueSubpage) {
      ctx.ui.issueSubpageForm = null;
      renderPage();
      return;
    }
    if (el.dataset.issueSpPick && ctx.ui.issueSubpageForm) {
      const [k, v] = el.dataset.issueSpPick.split(':');
      ctx.ui.issueSubpageForm[k] = v;
      renderPage();
      return;
    }
    if (el.dataset.submitIssueSubpage && ctx.ui.issueSubpageForm) {
      const f = ctx.ui.issueSubpageForm;
      if (!f.title?.trim()) { showToast('请填写问题标题', 'warning'); return; }
      const tags = (f.tagsText || '').split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean);
      const payload = { title: f.title.trim(), status: f.status || 'open', stage: f.stage || '', server: (f.server || '').trim(), tags, summary: f.body_md || '' };
      if (el.dataset.submitIssueSubpage === 'new') await api.createIssue(payload);
      else await api.updateIssue(el.dataset.submitIssueSubpage, payload);
      ctx.ui.issueSubpageForm = null;
      await reloadBootstrap(true);
      showToast('问题单已保存', 'success');
      return;
    }

    if (el.dataset.submitIssue) {
      const f = ctx.ui.drawer?.form;
      if (!f?.title?.trim()) { showToast('请填写问题标题', 'warning'); return; }
      const tags = (f.tagsText || '').split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean);
      const payload = { title: f.title.trim(), status: f.status, stage: f.stage || '', server: f.server || '', tags, summary: f.summary || '' };
      if (el.dataset.submitIssue === 'new') await api.createIssue(payload);
      else await api.updateIssue(el.dataset.submitIssue, payload);
      ctx.ui.drawer = null;
      await reloadBootstrap(true);
      showToast('问题单已保存', 'success');
      return;
    }

    if (el.dataset.exportIssueMd) {
      const iss = ctx.data.issues.find((x) => x.id === el.dataset.exportIssueMd);
      if (iss) {
        const md = `---\nid: "${iss.id}"\ntitle: "${iss.title}"\ndate: "${iss.date}"\nstatus: "${iss.status}"\nstage: "${iss.stage}"\nserver: "${iss.server}"\ntags:\n${(iss.tags || []).map((t) => `  - ${t}`).join('\n')}\n---\n\n# [${iss.id}] ${iss.title}\n\n${iss.summary}\n`;
        triggerFileDownload(`${iss.id}.md`, md, 'text/markdown');
      }
      return;
    }

    // Confirm & Execute Delete
    if (el.dataset.confirmDelete) {
      const raw = el.dataset.confirmDelete;
      if (raw.includes(':')) {
        const [k, tid] = raw.split(':');
        openDeleteModal(k, tid, el.dataset.deleteLabel || el.dataset.targetName || tid);
      } else {
        openDeleteModal(raw, el.dataset.targetId, el.dataset.targetName);
      }
      return;
    }
    if (el.dataset.execDelete) {
      const kind = el.dataset.execDelete;
      const id = el.dataset.deleteId;
      if (kind === 'machine') await api.deleteMachine(id);
      else if (kind === 'weight') await api.deleteWeight(id);
      else if (kind === 'provider') await api.deleteProvider(id);
      else if (kind === 'aimodel') await api.deleteAiModel(id);
      else if (kind === 'issue') await api.deleteIssue(id);
      else if (kind === 'component') await api.deleteComponent(id);
      else if (kind === 'image') await api.deleteImage(id);
      else if (kind === 'offline_env') await api.deleteOfflineEnv(id);
      else if (kind === 'campaign') await api.deleteCampaign(id);
      else if (kind === 'competitor') {
        const [cid, compId] = String(id).split(':');
        await api.deleteCampaignCompetitor(cid, compId);
      } else if (kind === 'round') {
        const [cid, rid] = String(id).split(':');
        await api.deleteCampaignRound(cid, rid);
      } else if (kind === 'receipt') {
        await api.deleteReceipt(id);
        ctx.ui.selectedReportIds = (ctx.ui.selectedReportIds || []).filter((x) => x !== id);
      } else if (kind === 'task') await api.deleteTask(id);
      else if (kind === 'sandbox') await api.deleteSandbox(id);
      else if (kind === 'release') await api.deleteRelease(id);
      else if (kind === 'evolution_export') await api.deleteEvolutionExport(id);
      ctx.ui.modal = null;
      ctx.ui.drawer = null;
      await reloadBootstrap(true);
      showToast('已删除记录', 'success');
      return;
    }

    // Theme / Brand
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
    }
  } catch (err) {
    ctx.ui.busyKey = null;
    renderAll();
    showToast(`操作失败：${err.message}`, 'error');
  }
});

// Input & Change bindings
document.addEventListener('input', (e) => {
  const t = e.target;
  if (t.dataset.mfSearch) { ctx.ui.machineFilters.q = t.value; renderPage(); restoreFocus('[data-mf-search]', t.value.length); return; }
  if (t.dataset.matrixSearch) { ctx.ui.matrixQuery = t.value; renderPage(); restoreFocus('[data-matrix-search]', t.value.length); return; }
  if (t.dataset.wfSearch) { ctx.ui.weightFilters.q = t.value; renderPage(); restoreFocus('[data-wf-search]', t.value.length); return; }
  if (t.dataset.aiSearch) { ctx.ui.aiQuery = t.value; renderPage(); restoreFocus('[data-ai-search]', t.value.length); return; }
  if (t.dataset.discoverSearch && ctx.ui.drawer?.type === 'discover-models') {
    ctx.ui.drawer.query = t.value;
    renderOverlays(ctx);
    restoreFocus('[data-discover-search]', t.value.length);
    return;
  }
  if (t.dataset.rfSearch) { ctx.ui.reportFilters.q = t.value; renderPage(); restoreFocus('[data-rf-search]', t.value.length); return; }
  if (t.dataset.reviewSearch) { ctx.ui.reviewQuery = t.value; renderPage(); restoreFocus('[data-review-search]', t.value.length); return; }
  if (t.dataset.issueSearch) { ctx.ui.issueQuery = t.value; renderPage(); restoreFocus('[data-issue-search]', t.value.length); return; }
  if (t.dataset.rcpEditField && ctx.ui.editingReceiptForm) {
    ctx.ui.editingReceiptForm[t.dataset.rcpEditField] = t.value;
    return;
  }
  if (t.dataset.issueSpField && ctx.ui.issueSubpageForm) {
    ctx.ui.issueSubpageForm[t.dataset.issueSpField] = t.value;
    return;
  }
  if (t.dataset.formField && ctx.ui.drawer?.form) {
    ctx.ui.drawer.form[t.dataset.formField] = t.value;
  }
  if (t.dataset.taskField && ctx.ui.taskForm) {
    ctx.ui.taskForm[t.dataset.taskField] = t.value;
    if (t.dataset.taskField === 'name') ctx.ui.taskForm.nameTouched = true;
  }
  if (t.dataset.sizingField && ctx.ui.campaignForm?.sizing_config) {
    ctx.ui.campaignForm.sizing_config[t.dataset.sizingField] = Number(t.value) || t.value;
  }
  if (t.dataset.offloadField && ctx.ui.campaignForm?.offload_config) {
    const [tier, field] = t.dataset.offloadField.split(':');
    if (ctx.ui.campaignForm.offload_config[tier]) {
      ctx.ui.campaignForm.offload_config[tier][field] = t.value;
    }
  }
  if (t.dataset.subform && t.dataset.subField) {
    const sf = t.dataset.subform === 'campaign'
      ? ctx.ui.campaignForm
      : t.dataset.subform === 'competitor'
        ? ctx.ui.competitorForm
        : ctx.ui.roundForm;
    if (sf) sf[t.dataset.subField] = t.value;
  }
  if (t.dataset.suiteField && ctx.ui.suiteForm) {
    ctx.ui.suiteForm[t.dataset.suiteField] = t.value;
  }
  if (t.dataset.suiteGateField && ctx.ui.suiteForm) {
    const [cid, field] = t.dataset.suiteGateField.split(':');
    const g = (ctx.ui.suiteForm.gates || []).find((x) => x.case_id === cid);
    if (g) g[field] = Number(t.value) || 0;
  }
  if (t.dataset.suiteCgateField && ctx.ui.suiteForm) {
    const [idxStr, field] = t.dataset.suiteCgateField.split(':');
    const g = (ctx.ui.suiteForm.gates || [])[Number(idxStr)];
    if (g) {
      if (field === 'case_id' || field === 'prompt' || field === 'expected_substring') g[field] = t.value;
      else g[field] = Number(t.value) || 0;
    }
  }
  if (t.dataset.suiteScField && ctx.ui.suiteForm) {
    const [idxStr, field] = t.dataset.suiteScField.split(':');
    const sc = (ctx.ui.suiteForm.scenarios || [])[Number(idxStr)];
    if (sc) {
      if (field === 'title' || field === 'scenario_id') sc[field] = t.value;
      else if (field === 'arrival_rate_rps') sc[field] = t.value === '' ? null : Number(t.value);
      else sc[field] = Number(t.value) || 0;
    }
  }
  if (t.dataset.suiteAtField && ctx.ui.suiteForm?.agent_trace) {
    ctx.ui.suiteForm.agent_trace[t.dataset.suiteAtField] = t.value === '' ? null : Number(t.value);
  }
});

document.addEventListener('change', async (e) => {
  const t = e.target;
  try {
    if (t.dataset.mfAuth) { ctx.ui.machineFilters.auth = t.value; renderPage(); return; }
    if (t.dataset.wfMachine) { ctx.ui.weightFilters.machineId = t.value; renderPage(); return; }
    if (t.dataset.aiProvFilter) { ctx.ui.aiProviderFilter = t.value; renderPage(); return; }
    if (t.dataset.toggleDiscoverModel && ctx.ui.drawer?.type === 'discover-models') {
      const mid = t.dataset.toggleDiscoverModel;
      const set = new Set(ctx.ui.drawer.selectedIds || []);
      if (t.checked) set.add(mid);
      else set.delete(mid);
      ctx.ui.drawer.selectedIds = Array.from(set);
      renderOverlays(ctx);
      return;
    }
    if (t.dataset.rfSchema) { ctx.ui.reportFilters.schema = t.value; renderPage(); return; }
    if (t.dataset.toggleReportSel) {
      const id = t.dataset.toggleReportSel;
      if (t.checked) {
        if (ctx.ui.selectedReportIds.length >= 2) ctx.ui.selectedReportIds.shift();
        ctx.ui.selectedReportIds.push(id);
      } else {
        ctx.ui.selectedReportIds = ctx.ui.selectedReportIds.filter((x) => x !== id);
      }
      renderPage();
      return;
    }
    if (t.dataset.imgCheckMachine) { ctx.ui.imgCheckMachineId = t.value; ctx.ui.imgCheckResults = {}; renderPage(); return; }
    if (t.dataset.envDeployMachine) { ctx.ui.envDeployMachineId = t.value; renderPage(); return; }
    if (t.dataset.readinessMachine) { ctx.ui.readinessMachineId = t.value; renderPage(); return; }
    if (t.dataset.scanImgMachine && ctx.ui.drawer?.type === 'image-scan') {
      ctx.ui.drawer.machineId = t.value;
      const m = ctx.data.machines.find((x) => x.id === t.value);
      if (m) ctx.ui.drawer.backend = m.backend;
      ctx.ui.drawer.scanned = false;
      ctx.ui.drawer.items = [];
      ctx.ui.drawer.selectedUris = new Set();
      renderOverlays(ctx);
      return;
    }
    if (t.dataset.scanImgBackend && ctx.ui.drawer?.type === 'image-scan') { ctx.ui.drawer.backend = t.value; return; }
    if (t.dataset.scanImgRole && ctx.ui.drawer?.type === 'image-scan') { ctx.ui.drawer.image_role = t.value; return; }
    if (t.dataset.toggleScanImg && ctx.ui.drawer?.type === 'image-scan') {
      const uri = t.dataset.toggleScanImg;
      if (t.checked) ctx.ui.drawer.selectedUris.add(uri);
      else ctx.ui.drawer.selectedUris.delete(uri);
      renderOverlays(ctx);
      return;
    }
    if (t.dataset.reviewSandboxSelect) { ctx.ui.reviewSandboxId = t.value; renderPage(); return; }
    if (t.dataset.formField && ctx.ui.drawer?.form) {
      ctx.ui.drawer.form[t.dataset.formField] = t.type === 'checkbox' ? t.checked : t.value;
      if (t.dataset.rerenderDrawer || ['connection_mode', 'ssh_auth_type', 'task_mode', 'machine_id', 'sandbox_source', 'source_type', 'env_kind', 'export_mode', 'external_cache_type', 'trigger_source'].includes(t.dataset.formField)) renderOverlays(ctx);
      return;
    }
    if (t.dataset.formCheck && ctx.ui.drawer?.form) {
      ctx.ui.drawer.form[t.dataset.formCheck] = t.checked;
      return;
    }
    if (t.dataset.taskField && ctx.ui.taskForm) {
      const field = t.dataset.taskField;
      if (field === 'campaign_id') {
        ctx.ui.taskForm = initTaskForm(ctx, { campaign_id: t.value, task_mode: ctx.ui.taskForm.task_mode });
        renderPage();
        return;
      }
      ctx.ui.taskForm[field] = t.type === 'checkbox' ? t.checked : t.value;
      if (field === 'machine_id') {
        const mw = ctx.data.weights.filter((w) => w.machine_id === t.value);
        if (mw.length && !mw.some((w) => w.id === ctx.ui.taskForm.weight_id)) {
          ctx.ui.taskForm.weight_id = mw[0].id;
        }
        const m = ctx.data.machines.find((x) => x.id === t.value);
        const freeGpu = (m?.lastProbe?.gpus || m?.last_probe?.gpus || []).find((g) => (g.memUsedMiB || 0) < 4096);
        if (freeGpu) ctx.ui.taskForm.gpu_indices = String(freeGpu.index);
      }
      if (field === 'weight_id' && !ctx.ui.taskForm.nameTouched) {
        const w = ctx.data.weights.find((x) => x.id === t.value);
        const mc = MODE_CARDS.find((c) => c.id === ctx.ui.taskForm.task_mode);
        if (w && mc) ctx.ui.taskForm.name = `${w.name} · ${mc.defaultNameSuffix}`;
      }
      renderPage();
      return;
    }
    if (t.dataset.taskCheck && ctx.ui.taskForm) {
      ctx.ui.taskForm[t.dataset.taskCheck] = t.checked;
      renderPage();
      return;
    }
    if (t.dataset.sizingField && ctx.ui.campaignForm?.sizing_config) {
      ctx.ui.campaignForm.sizing_config[t.dataset.sizingField] = Number(t.value) || t.value;
      renderPage();
      return;
    }
    if (t.dataset.offloadField && ctx.ui.campaignForm?.offload_config) {
      const [tier, field] = t.dataset.offloadField.split(':');
      if (ctx.ui.campaignForm.offload_config[tier]) {
        ctx.ui.campaignForm.offload_config[tier][field] = t.value;
        renderPage();
      }
      return;
    }
    if (t.dataset.subform && t.dataset.subField) {
      const sf = t.dataset.subform === 'campaign'
        ? ctx.ui.campaignForm
        : t.dataset.subform === 'competitor'
          ? ctx.ui.competitorForm
          : ctx.ui.roundForm;
      if (sf) {
        sf[t.dataset.subField] = t.value;
        renderPage();
      }
      return;
    }
    if (t.dataset.suiteField && ctx.ui.suiteForm) {
      ctx.ui.suiteForm[t.dataset.suiteField] = t.value;
      renderPage();
      return;
    }
    if (t.dataset.suiteGateField && ctx.ui.suiteForm) {
      const [cid, field] = t.dataset.suiteGateField.split(':');
      const g = (ctx.ui.suiteForm.gates || []).find((x) => x.case_id === cid);
      if (g) { g[field] = Number(t.value) || 0; renderPage(); }
      return;
    }
    if (t.dataset.suiteCgateField && ctx.ui.suiteForm) {
      const [idxStr, field] = t.dataset.suiteCgateField.split(':');
      const g = (ctx.ui.suiteForm.gates || [])[Number(idxStr)];
      if (g) {
        if (field === 'case_id' || field === 'prompt' || field === 'expected_substring') g[field] = t.value;
        else g[field] = Number(t.value) || 0;
        renderPage();
      }
      return;
    }
    if (t.dataset.suiteScField && ctx.ui.suiteForm) {
      const [idxStr, field] = t.dataset.suiteScField.split(':');
      const sc = (ctx.ui.suiteForm.scenarios || [])[Number(idxStr)];
      if (sc) {
        if (field === 'title' || field === 'scenario_id') sc[field] = t.value;
        else if (field === 'arrival_rate_rps') sc[field] = t.value === '' ? null : Number(t.value);
        else sc[field] = Number(t.value) || 0;
        renderPage();
      }
      return;
    }
    if (t.dataset.suiteAtField && ctx.ui.suiteForm?.agent_trace) {
      ctx.ui.suiteForm.agent_trace[t.dataset.suiteAtField] = t.value === '' ? null : Number(t.value);
      renderPage();
      return;
    }
    if (t.dataset.rolePrimary || t.dataset.roleFallback) {
      const roleKey = t.dataset.rolePrimary || t.dataset.roleFallback;
      const existing = ctx.data.roleBindings.find((r) => r.role_key === roleKey);
      const payload = {
        primary_model_id: t.dataset.rolePrimary ? (t.value || null) : (existing?.primary_model_id || null),
        fallback_model_id: t.dataset.roleFallback ? (t.value || null) : (existing?.fallback_model_id || null),
      };
      await api.updateRoleBinding(roleKey, payload);
      await reloadBootstrap(true);
      showToast(`已更新 ${roleKey} 角色模型绑定`, 'success');
    }
  } catch (err) {
    showToast(`更新失败：${err.message}`, 'error');
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && (ctx.ui.modal || ctx.ui.drawer)) closeAllOverlays(ctx);
});

function restoreFocus(selector, pos) {
  const el = document.querySelector(selector);
  if (el) {
    el.focus();
    try { el.setSelectionRange(pos, pos); } catch (_) {}
  }
}

document.getElementById('sidebar-toggle-btn').addEventListener('click', () => {
  if (window.innerWidth <= 1024) ctx.ui.mobileMenuOpen = !ctx.ui.mobileMenuOpen;
  else ctx.ui.sidebarCollapsed = !ctx.ui.sidebarCollapsed;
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

// Replace topbar reset button with Refresh DB button
const resetBtn = document.getElementById('topbar-reset-btn');
if (resetBtn) {
  resetBtn.title = '刷新数据库最新数据';
  resetBtn.innerHTML = `${icon('refresh', 14)} <span>刷新数据</span>`;
  resetBtn.addEventListener('click', () => reloadBootstrap());
}

window.addEventListener('hashchange', () => {
  ctx.ui.route = parseHashRoute();
  ctx.ui.taskSubpage = parseTaskSubpage();
  if (ctx.ui.route === 'tasks' && ctx.ui.taskSubpage === 'new') {
    ctx.ui.taskView = 'create';
    if (!ctx.ui.taskForm) ctx.ui.taskForm = initTaskForm(ctx);
  }
  renderAll();
});

renderAll();
reloadBootstrap();

// Live 2s polling while any pipeline task, Day-0 AI run, or release build is active (pauses when tab hidden, §1 frontend-architecture)
setInterval(async () => {
  if (document.hidden) return;
  const hasRunning = (ctx.data.tasks || []).some((t) => ['queued', 'running'].includes(t.status))
    || (ctx.data.day0Runs || []).some((r) => ['queued', 'running'].includes(r.status))
    || (ctx.data.releases || []).some((r) => ['queued', 'building'].includes(r.status));
  if (!hasRunning) return;
  try {
    const fresh = await api.bootstrap();
    ctx.data = fresh;
    if (['tasks', 'dashboard', 'releases', 'review', 'reports'].includes(ctx.ui.route)) renderPage();
    if (['task-detail', 'release-detail'].includes(ctx.ui.drawer?.type)) renderOverlays(ctx);
    renderSidebar();
  } catch (_) {}
}, 2000);
