// XForge Main Application Controller — Lossless ESM Rerendering, Tiered Active Polling,
// Batched Smart-Scroll SSE, Dirty-Form Guard, URL Hash Deep Linking & Visual-Picker Event Delegation
import { icon } from './components/icons.js';
import {
  closeAllOverlays,
  renderAgentEventItem,
  renderAgentGateBar,
  renderOverlays,
  showToast,
} from './components/overlays.js';
import { analyzeSuiteCompatibility } from './components/perfCompare.js';
import { codeBlock, escapeHtml } from './components/primitives.js';
import { api } from './data/api.js';
import { computeLiveSizing } from './data/sizingEngine.js';
import { initIssueSubpageForm, renderAgent } from './pages/agent.js';
import { initAiModelSubpage, initProviderSubpage, renderAiModels } from './pages/aiModels.js';
import { initCompSubpage, renderComponents } from './pages/components.js';
import { renderDashboard } from './pages/dashboard.js';
import { renderDesignSystem } from './pages/designSystem.js';
import { initMachineForm, renderMachines } from './pages/machines.js';
import {
  applyReceiptToReleaseSubpage,
  initEvoExportSubpage,
  initReleaseImageSubpage,
  renderReleases,
} from './pages/releases.js';
import { initReportEditSubpage, initReportImportSubpage, renderReports } from './pages/reports.js';
import { PRESET_PROMPTS, renderReview, resolveReviewSandbox } from './pages/review.js';
import {
  buildSuiteScenarioTitle,
  buildSuiteSpecPayload,
  EVALITH_GATE_TEMPLATES,
  initCampaignForm,
  initCompetitorForm,
  initDay0PromptForm,
  initDay0RetryForm,
  initRoundForm,
  initSandboxForm,
  initSuiteForm,
  initTaskForm,
  MODE_CARDS,
  normalizeScenarioConcurrencies,
  normalizeScenarioPrefixRatios,
  renderCampaignActiveSlot,
  renderTasks,
  SCENARIO_QUICK_PRESETS,
  TASK_SUBPAGE_VIEWS,
} from './pages/tasks.js';
import { initWeightForm, initWeightScanForm, renderWeights } from './pages/weights.js';

// Pure 10 Business Modules in Main Navigation (U3.1); #design-system lives in .sidebar-footer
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
      { id: 'agent', label: '问题知识库', icon: 'agent', groupTitle: '任务与验收', badgeKey: 'openIssues' },
    ],
  },
  {
    label: '成品交付',
    items: [
      { id: 'releases', label: '镜像交付中心', icon: 'releases', groupTitle: '成品交付' },
    ],
  },
];

const DESIGN_SYSTEM_META = {
  id: 'design-system',
  label: '设计规范 v4.0',
  icon: 'palette',
  groupTitle: '系统工具',
};

const ALL_NAV_ITEMS = NAV_GROUPS.flatMap((g) => g.items);
const VALID_ROUTES = [...ALL_NAV_ITEMS, DESIGN_SYSTEM_META];

async function copyTextToClipboard(text, anchorEl = null) {
  const val = String(text ?? '');
  if (!val) return false;
  if (window.isSecureContext && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(val);
      return true;
    } catch {
      // Fallback below
    }
  }
  const ta = document.createElement('textarea');
  ta.value = val;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.top = '-9999px';
  ta.style.left = '-9999px';
  ta.style.opacity = '0';
  const mount = anchorEl?.closest?.('.modal-dialog, .drawer-panel') || document.body;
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
    day0Runs: [],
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
    day0PromptTemplate: null,
  },
  ui: {
    loaded: false,
    loadError: null,
    busyKey: null,
    route: 'dashboard',
    pendingDeepLink: null,
    formDirty: false,
    pickers: {},
    openRowMenuId: '',
    theme: localStorage.getItem('xforge_theme') || 'light',
    brand: localStorage.getItem('xforge_brand') || 'default',
    sidebarCollapsed: false,
    mobileMenuOpen: false,
    drawer: null,
    modal: null,
    dashboardTab: 'campaigns',
    computeTab: 'machines',
    machineFilters: { backend: 'all', auth: 'all', q: '' },
    machineSubpage: null,
    matrixQuery: '',
    weightFilters: { status: 'all', machineId: 'all', q: '' },
    weightSubpage: null,
    aiTab: 'models',
    aiQuery: '',
    aiProviderFilter: 'all',
    aiSubpage: null,
    compTab: 'packages',
    compKindFilter: 'xengine',
    compLineageFilter: 'all',
    compCompareIds: [],
    compDiffCache: {},
    compDiffLoading: {},
    compSubpage: null,
    imgCheckMachineId: '',
    imgCheckResults: {},
    envDeployMachineId: '',
    readinessMachineId: '',
    readinessResults: {},
    releaseTab: 'evolution',
    releaseSubpage: null,
    releaseContext: null,
    taskView: 'campaigns',
    campaignTab: 'rounds',
    activeCampaignId: null,
    activeTaskId: null,
    activeDay0RunId: null,
    taskWsTab: null,
    taskWsEvFilter: 'all',
    taskWsFile: '',
    taskWsReturnView: 'campaigns',
    taskForm: null,
    campaignForm: null,
    competitorForm: null,
    roundForm: null,
    suiteForm: null,
    sandboxForm: null,
    day0PromptForm: null,
    day0RetryForm: null,
    deadEndDraft: '',
    taskFilter: 'all',
    reportFilters: { tab: 'all', schema: 'all', q: '' },
    reportSubpage: null,
    selectedReportIds: [],
    reviewFilter: 'pending',
    reviewRightTab: 'metrics',
    reviewSelectedId: null,
    reviewSandboxId: undefined,
    reviewQuery: '',
    reviewKeepSandbox30m: false,
    reviewNotes: {},
    reviewChats: {},
    chatHistory: {},
    issueQuery: '',
    issueStatusFilter: 'all',
    issueStageFilter: 'all',
    issueSubpageForm: null,
    steerDrafts: {},
    resumeDraft: null,
    agentEventsByRun: {},
    agentEventsFinalSynced: {},
    agentVisibleLimitByRun: {},
    agentUnreadByRun: {},
    wsFollowTimeline: true,
    wsFollowTaskLogs: true,
    compareBaselineByReceipt: {},
    sseRetryCount: 0,
    liveCounts: null,
  },
  renderOverlays() {
    renderWithPreservation(() => renderOverlays(ctx));
    syncDay0EventStream();
  },
};

async function withBusy(key, fn) {
  ctx.ui.busyKey = key;
  renderWithPreservation(() => renderPage());
  try {
    return await fn();
  } finally {
    ctx.ui.busyKey = null;
  }
}

// ── Subpage & Dirty-Form Guard Helpers ──

function isCurrentViewSubpage() {
  const r = ctx.ui.route;
  if (r === 'machines') return Boolean(ctx.ui.machineSubpage);
  if (r === 'weights') return Boolean(ctx.ui.weightSubpage);
  if (r === 'components') return Boolean(ctx.ui.compSubpage);
  if (r === 'ai-models') return Boolean(ctx.ui.aiSubpage);
  if (r === 'tasks') return TASK_SUBPAGE_VIEWS.has(ctx.ui.taskView);
  if (r === 'reports') return Boolean(ctx.ui.reportSubpage);
  if (r === 'agent') return Boolean(ctx.ui.issueSubpageForm);
  if (r === 'releases') return Boolean(ctx.ui.releaseSubpage);
  return false;
}

function isFormSubpageActive() {
  if (!isCurrentViewSubpage()) return false;
  if (ctx.ui.route === 'tasks' && ctx.ui.taskView === 'task-detail') return false;
  return true;
}

function getCurrentSubpageLabel() {
  const r = ctx.ui.route;
  if (r === 'machines' && ctx.ui.machineSubpage) return ctx.ui.machineSubpage.editId === 'new' ? '新增算力机器' : '编辑算力机器';
  if (r === 'weights' && ctx.ui.weightSubpage) return ctx.ui.weightSubpage.mode === 'scan' ? '扫描目录批量导入' : (ctx.ui.weightSubpage.editId === 'new' ? '登记模型权重' : '编辑模型权重');
  if (r === 'components' && ctx.ui.compSubpage) {
    const map = { 'comp-form': '组件版本配置', 'init-evo-ws': '初始化演化分支', 'image-form': '基础镜像配置', 'image-scan': '扫描本地镜像', 'image-load-tar': '离线导入镜像', 'oenv-form': '离线运行依赖配置' };
    return map[ctx.ui.compSubpage.mode] || '配置子界面';
  }
  if (r === 'ai-models' && ctx.ui.aiSubpage) {
    const map = { 'provider-form': 'AI 服务商配置', 'discover-models': '在线探测导入模型', 'aimodel-form': 'AI 模型配置' };
    return map[ctx.ui.aiSubpage.mode] || '配置子界面';
  }
  if (r === 'tasks' && TASK_SUBPAGE_VIEWS.has(ctx.ui.taskView)) {
    const map = {
      'task-detail': '任务 & Agent 实时工作台',
      create: '新建执行任务',
      'campaign-form': '优化项目与部署约束',
      'competitor-form': '对标测试报告',
      'round-form': '迭代轮次配置',
      'suite-form': '自定义评测套件',
      'sandbox-form': '拉起受管沙箱',
      'day0-prompt': '提示词模板编辑',
      'day0-retry': '启动 Tool-Use Agent',
    };
    return map[ctx.ui.taskView] || '子界面';
  }
  if (r === 'reports' && ctx.ui.reportSubpage) return ctx.ui.reportSubpage.mode === 'import' ? '导入验证报告' : '编辑报告治理外壳';
  if (r === 'agent' && ctx.ui.issueSubpageForm) return ctx.ui.issueSubpageForm.id ? '编辑问题单' : '新增问题单';
  if (r === 'releases' && ctx.ui.releaseSubpage) return ctx.ui.releaseSubpage.mode === 'evo-export' ? '导出代码演化成果' : '创建成品镜像交付';
  return '';
}

let _pendingDirtyAction = null;

function guardDirtyNavigation(proceedFn) {
  if (ctx.ui.formDirty && isFormSubpageActive()) {
    _pendingDirtyAction = proceedFn;
    ctx.ui.modal = {
      size: 'sm',
      title: '放弃未保存的表单修改？',
      bodyHtml: '<div class="text-sm text-muted">当前子界面存在尚未提交保存的配置草稿，离开后未保存的修改将被丢弃。</div>',
      footerHtml: `
        <button type="button" class="btn btn-danger" data-confirm-discard-dirty="1">放弃修改并离开</button>
        <button type="button" class="btn" data-close-overlay="modal">继续编辑</button>
      `,
    };
    renderWithPreservation(() => renderOverlays(ctx));
    return false;
  }
  proceedFn();
  return true;
}

window.addEventListener('beforeunload', (e) => {
  if (ctx.ui.formDirty && isFormSubpageActive()) {
    e.preventDefault();
    e.returnValue = '';
  }
});

// ── Focus & Scroll Position Snapshot Preservation (U5.1) ──

function snapshotDomPreservation() {
  const scrollMap = new Map();
  document.querySelectorAll('[data-scroll-key]').forEach((el) => {
    const k = el.getAttribute('data-scroll-key');
    if (k) scrollMap.set(k, { top: el.scrollTop, left: el.scrollLeft });
  });
  const winScroll = { x: window.scrollX, y: window.scrollY };

  let focusSnap = null;
  const ae = document.activeElement;
  if (ae && ae !== document.body && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.hasAttribute('data-focus-key'))) {
    const fk = ae.getAttribute('data-focus-key');
    const id = ae.id;
    let selStart = null;
    let selEnd = null;
    try {
      selStart = ae.selectionStart;
      selEnd = ae.selectionEnd;
    } catch { /* number/checkbox input */ }
    if (fk || id) {
      focusSnap = { fk, id, selStart, selEnd };
    }
  }
  return { scrollMap, winScroll, focusSnap };
}

const _programmaticScrollUntil = new WeakMap();
const _lastScrollTopMap = new WeakMap();

function markProgrammaticScroll(el, durationMs = 260) {
  if (!el) return;
  _programmaticScrollUntil.set(el, performance.now() + durationMs);
}

function scrollElementSilently(el, top, left = null) {
  if (!el) return;
  markProgrammaticScroll(el, 260);
  el.scrollTop = top;
  if (left !== null && left !== undefined) el.scrollLeft = left;
  _lastScrollTopMap.set(el, el.scrollTop);
}

function scrollElementToBottomSilently(el) {
  if (!el) return;
  markProgrammaticScroll(el, 260);
  el.scrollTop = el.scrollHeight;
  _lastScrollTopMap.set(el, el.scrollTop);
}

function restoreDomPreservation(snap) {
  if (!snap) return;
  snap.scrollMap.forEach((pos, k) => {
    const el = document.querySelector(`[data-scroll-key="${CSS.escape(k)}"]`);
    if (!el) return;
    if (k.startsWith('ws-timeline:') && ctx.ui.wsFollowTimeline !== false) {
      scrollElementToBottomSilently(el);
    } else if (k.startsWith('ws-task-log:') && ctx.ui.wsFollowTaskLogs !== false) {
      scrollElementToBottomSilently(el);
    } else {
      scrollElementSilently(el, pos.top, pos.left);
    }
  });
  if (snap.focusSnap) {
    const { fk, id, selStart, selEnd } = snap.focusSnap;
    const nextEl = fk
      ? document.querySelector(`[data-focus-key="${CSS.escape(fk)}"]`)
      : (id ? document.getElementById(id) : null);
    if (nextEl && document.activeElement !== nextEl) {
      try {
        nextEl.focus({ preventScroll: true });
        if (selStart !== null && selEnd !== null && typeof nextEl.setSelectionRange === 'function') {
          nextEl.setSelectionRange(selStart, selEnd);
        }
      } catch { /* ignore */ }
    }
  }
}

function renderWithPreservation(fn) {
  const snap = snapshotDomPreservation();
  fn();
  restoreDomPreservation(snap);
}

function closeTransientMenus() {
  let changed = false;
  if (ctx.ui.openRowMenuId) {
    ctx.ui.openRowMenuId = '';
    changed = true;
  }
  Object.keys(ctx.ui.pickers || {}).forEach((k) => {
    if (ctx.ui.pickers[k]?.open) {
      ctx.ui.pickers[k].open = false;
      changed = true;
    }
  });
  return changed;
}

// ── URL Hash Deep Link Parser & Synchronizer (U5.3) ──

function applyHashToState(rawHash = window.location.hash) {
  const clean = (rawHash || '#dashboard').replace(/^#\/?/, '');
  const [pathPart, qsPart = ''] = clean.split('?');
  const [baseRaw, subRaw = ''] = pathPart.split('/');
  const route = VALID_ROUTES.some((i) => i.id === baseRaw) ? baseRaw : 'dashboard';
  const params = new URLSearchParams(qsPart);

  ctx.ui.route = route;
  ctx.ui.pendingDeepLink = { route, subview: subRaw, params: Object.fromEntries(params.entries()) };

  // Reset transient subpages on route switch unless deep-linked
  if (route === 'dashboard') {
    if (params.get('tab')) ctx.ui.dashboardTab = params.get('tab');
  } else if (route === 'machines') {
    if (params.get('tab')) ctx.ui.computeTab = params.get('tab');
    if (!subRaw) ctx.ui.machineSubpage = null;
  } else if (route === 'weights') {
    if (params.get('status')) ctx.ui.weightFilters.status = params.get('status');
    if (params.get('machine')) ctx.ui.weightFilters.machineId = params.get('machine');
    if (!subRaw) ctx.ui.weightSubpage = null;
  } else if (route === 'components') {
    if (params.get('tab')) ctx.ui.compTab = params.get('tab');
    if (!subRaw) ctx.ui.compSubpage = null;
  } else if (route === 'ai-models') {
    if (params.get('tab')) ctx.ui.aiTab = params.get('tab');
    if (!subRaw) ctx.ui.aiSubpage = null;
  } else if (route === 'tasks') {
    if (params.get('campaign')) ctx.ui.activeCampaignId = params.get('campaign');
    if (params.get('tab')) ctx.ui.campaignTab = params.get('tab');
    if (subRaw === 'workspace' || subRaw === 'task-detail') {
      ctx.ui.taskView = 'task-detail';
      if (params.get('task') || params.get('id')) ctx.ui.activeTaskId = params.get('task') || params.get('id');
      if (params.get('wstab')) ctx.ui.taskWsTab = params.get('wstab');
    } else if (subRaw === 'new' || subRaw === 'create') {
      ctx.ui.taskView = 'create';
    } else if (TASK_SUBPAGE_VIEWS.has(subRaw)) {
      ctx.ui.taskView = subRaw;
    } else {
      const viewParam = params.get('view');
      ctx.ui.taskView = ['campaigns', 'tasks', 'sandboxes', 'suites'].includes(viewParam) ? viewParam : 'campaigns';
      ctx.ui.campaignForm = null;
    }
  } else if (route === 'review') {
    if (params.get('id')) {
      ctx.ui.reviewSelectedId = params.get('id');
      const target = (ctx.data.receipts || []).find((r) => r.id === ctx.ui.reviewSelectedId);
      if (!params.get('filter') && target && target.signoff?.status !== 'pending') {
        ctx.ui.reviewFilter = 'all';
      }
    }
    if (params.get('tab')) ctx.ui.reviewRightTab = params.get('tab');
    if (params.get('filter')) ctx.ui.reviewFilter = params.get('filter');
  } else if (route === 'reports') {
    if (params.get('tab')) ctx.ui.reportFilters.tab = params.get('tab');
    if (!subRaw) ctx.ui.reportSubpage = null;
  } else if (route === 'agent') {
    if (params.get('status')) ctx.ui.issueStatusFilter = params.get('status');
    if (!subRaw) ctx.ui.issueSubpageForm = null;
  } else if (route === 'releases') {
    if (params.get('tab')) ctx.ui.releaseTab = params.get('tab');
    if (!subRaw) ctx.ui.releaseSubpage = null;
  }

  if (ctx.ui.loaded) {
    hydrateDeepLinkForms();
  }
}

function hydrateDeepLinkForms() {
  const dl = ctx.ui.pendingDeepLink;
  if (!dl) return;
  const { route, subview, params } = dl;
  ctx.ui.pendingDeepLink = null;

  if (route === 'machines' && (subview === 'new' || subview === 'edit')) {
    ctx.ui.machineSubpage = initMachineForm(ctx, subview === 'edit' ? (params.id || 'new') : 'new');
  } else if (route === 'weights') {
    if (subview === 'scan') ctx.ui.weightSubpage = initWeightScanForm(ctx);
    else if (subview === 'new' || subview === 'edit') ctx.ui.weightSubpage = initWeightForm(ctx, subview === 'edit' ? (params.id || 'new') : 'new');
  } else if (route === 'components' && subview) {
    if (subview === 'package-form') ctx.ui.compSubpage = initCompSubpage(ctx, 'comp-form', { id: params.id || 'new', kind: params.kind });
    else if (subview === 'evo-ws') ctx.ui.compSubpage = initCompSubpage(ctx, 'init-evo-ws', { compId: params.comp || '' });
    else if (subview === 'image-form') ctx.ui.compSubpage = initCompSubpage(ctx, 'image-form', { id: params.id || 'new' });
    else if (subview === 'image-scan') ctx.ui.compSubpage = initCompSubpage(ctx, 'image-scan', { machineId: params.machine });
    else if (subview === 'image-load-tar') ctx.ui.compSubpage = initCompSubpage(ctx, 'image-load-tar', { machineId: params.machine });
    else if (subview === 'oenv-form') ctx.ui.compSubpage = initCompSubpage(ctx, 'oenv-form', { id: params.id || 'new', kind: params.kind });
  } else if (route === 'ai-models' && subview) {
    if (subview === 'provider-form') ctx.ui.aiSubpage = initProviderSubpage(ctx, params.id || 'new', params.preset || '');
    else if (subview === 'model-form') ctx.ui.aiSubpage = initAiModelSubpage(ctx, params.id || 'new');
    else if (subview === 'discover' && params.id) {
      openDiscoverModelsSubpage(params.id);
    }
  } else if (route === 'tasks') {
    if (ctx.ui.taskView === 'create' && !ctx.ui.taskForm) ctx.ui.taskForm = initTaskForm(ctx, { campaign_id: params.campaign || '' });
    else if (ctx.ui.taskView === 'campaign-form' && !ctx.ui.campaignForm) ctx.ui.campaignForm = initCampaignForm(ctx, params.id || 'new', params.trigger || 'initial_onboarding');
    else if (ctx.ui.taskView === 'competitor-form' && !ctx.ui.competitorForm) ctx.ui.competitorForm = initCompetitorForm(params.campaign || ctx.ui.activeCampaignId || '');
    else if (ctx.ui.taskView === 'round-form' && !ctx.ui.roundForm) ctx.ui.roundForm = initRoundForm(ctx, params.campaign || ctx.ui.activeCampaignId || '');
    else if (ctx.ui.taskView === 'suite-form' && !ctx.ui.suiteForm) ctx.ui.suiteForm = initSuiteForm(ctx, { mode: params.id ? 'edit' : 'new', suiteId: params.id || '' });
    else if (ctx.ui.taskView === 'sandbox-form' && !ctx.ui.sandboxForm) ctx.ui.sandboxForm = initSandboxForm(ctx);
    else if (ctx.ui.taskView === 'day0-prompt' && !ctx.ui.day0PromptForm) ctx.ui.day0PromptForm = initDay0PromptForm(ctx);
  } else if (route === 'reports' && subview) {
    if (subview === 'import') ctx.ui.reportSubpage = initReportImportSubpage();
    else if (subview === 'edit' && params.id) {
      const r = (ctx.data.receipts || []).find((x) => x.id === params.id);
      if (r) ctx.ui.reportSubpage = initReportEditSubpage(r);
    }
  } else if (route === 'agent' && (subview === 'new' || subview === 'edit')) {
    const existing = subview === 'edit' && params.id ? (ctx.data.issues || []).find((x) => x.id === params.id) : null;
    ctx.ui.issueSubpageForm = initIssueSubpageForm(existing);
  } else if (route === 'releases' && subview) {
    if (subview === 'export-new') ctx.ui.releaseSubpage = initEvoExportSubpage(ctx);
    else if (subview === 'image-new') ctx.ui.releaseSubpage = initReleaseImageSubpage(ctx);
  }
}

function buildHashFromState() {
  const r = ctx.ui.route || 'dashboard';
  let sub = '';
  const qs = new URLSearchParams();

  if (r === 'dashboard') {
    if (ctx.ui.dashboardTab && ctx.ui.dashboardTab !== 'campaigns') qs.set('tab', ctx.ui.dashboardTab);
  } else if (r === 'machines') {
    if (ctx.ui.machineSubpage) {
      sub = ctx.ui.machineSubpage.editId === 'new' ? 'new' : 'edit';
      if (ctx.ui.machineSubpage.editId !== 'new') qs.set('id', ctx.ui.machineSubpage.editId);
    } else if (ctx.ui.computeTab !== 'machines') {
      qs.set('tab', ctx.ui.computeTab);
    }
  } else if (r === 'weights') {
    if (ctx.ui.weightSubpage) {
      if (ctx.ui.weightSubpage.mode === 'scan') sub = 'scan';
      else {
        sub = ctx.ui.weightSubpage.editId === 'new' ? 'new' : 'edit';
        if (ctx.ui.weightSubpage.editId !== 'new') qs.set('id', ctx.ui.weightSubpage.editId);
      }
    } else {
      if (ctx.ui.weightFilters.status !== 'all') qs.set('status', ctx.ui.weightFilters.status);
      if (ctx.ui.weightFilters.machineId !== 'all') qs.set('machine', ctx.ui.weightFilters.machineId);
    }
  } else if (r === 'components') {
    if (ctx.ui.compSubpage) {
      const m = ctx.ui.compSubpage.mode;
      const map = { 'comp-form': 'package-form', 'init-evo-ws': 'evo-ws', 'image-form': 'image-form', 'image-scan': 'image-scan', 'image-load-tar': 'image-load-tar', 'oenv-form': 'oenv-form' };
      sub = map[m] || m;
      if (ctx.ui.compSubpage.editId && ctx.ui.compSubpage.editId !== 'new') qs.set('id', ctx.ui.compSubpage.editId);
      if (ctx.ui.compSubpage.component_version_id) qs.set('comp', ctx.ui.compSubpage.component_version_id);
    } else if (ctx.ui.compTab && ctx.ui.compTab !== 'packages') {
      qs.set('tab', ctx.ui.compTab);
    }
  } else if (r === 'ai-models') {
    if (ctx.ui.aiSubpage) {
      const m = ctx.ui.aiSubpage.mode;
      sub = m === 'discover-models' ? 'discover' : (m === 'aimodel-form' ? 'model-form' : 'provider-form');
      if (ctx.ui.aiSubpage.editId && ctx.ui.aiSubpage.editId !== 'new') qs.set('id', ctx.ui.aiSubpage.editId);
      if (ctx.ui.aiSubpage.providerId) qs.set('id', ctx.ui.aiSubpage.providerId);
    } else if (ctx.ui.aiTab && ctx.ui.aiTab !== 'models') {
      qs.set('tab', ctx.ui.aiTab);
    }
  } else if (r === 'tasks') {
    const tv = ctx.ui.taskView || 'campaigns';
    if (tv === 'task-detail') {
      sub = 'workspace';
      if (ctx.ui.activeTaskId) qs.set('task', ctx.ui.activeTaskId);
      if (ctx.ui.taskWsTab) qs.set('wstab', ctx.ui.taskWsTab);
    } else if (tv === 'create') {
      sub = 'new';
    } else if (TASK_SUBPAGE_VIEWS.has(tv)) {
      sub = tv;
      if (tv === 'campaign-form' && ctx.ui.campaignForm?.editId && ctx.ui.campaignForm.editId !== 'new') qs.set('id', ctx.ui.campaignForm.editId);
      if (tv === 'suite-form' && ctx.ui.suiteForm?.editId && ctx.ui.suiteForm.editId !== 'new') qs.set('id', ctx.ui.suiteForm.editId);
    } else if (tv === 'campaigns') {
      if (ctx.ui.activeCampaignId) qs.set('campaign', ctx.ui.activeCampaignId);
      if (ctx.ui.campaignTab && ctx.ui.campaignTab !== 'rounds') qs.set('tab', ctx.ui.campaignTab);
    } else {
      qs.set('view', tv);
    }
  } else if (r === 'review') {
    if (ctx.ui.reviewSelectedId) qs.set('id', ctx.ui.reviewSelectedId);
    if (ctx.ui.reviewRightTab && ctx.ui.reviewRightTab !== 'metrics') qs.set('tab', ctx.ui.reviewRightTab);
  } else if (r === 'reports') {
    if (ctx.ui.reportSubpage) {
      sub = ctx.ui.reportSubpage.mode === 'import' ? 'import' : 'edit';
      if (ctx.ui.reportSubpage.id) qs.set('id', ctx.ui.reportSubpage.id);
    } else if (ctx.ui.reportFilters.tab !== 'all') {
      qs.set('tab', ctx.ui.reportFilters.tab);
    }
  } else if (r === 'agent') {
    if (ctx.ui.issueSubpageForm) {
      sub = ctx.ui.issueSubpageForm.id ? 'edit' : 'new';
      if (ctx.ui.issueSubpageForm.id) qs.set('id', ctx.ui.issueSubpageForm.id);
    } else if (ctx.ui.issueStatusFilter !== 'all') {
      qs.set('status', ctx.ui.issueStatusFilter);
    }
  } else if (r === 'releases') {
    if (ctx.ui.releaseSubpage) {
      sub = ctx.ui.releaseSubpage.mode === 'evo-export' ? 'export-new' : 'image-new';
    } else if (ctx.ui.releaseTab && ctx.ui.releaseTab !== 'evolution') {
      qs.set('tab', ctx.ui.releaseTab);
    }
  }

  const qsStr = qs.toString();
  return `#${r}${sub ? `/${sub}` : ''}${qsStr ? `?${qsStr}` : ''}`;
}

let _suppressHashChange = false;
function syncHashFromState() {
  const next = buildHashFromState();
  if (window.location.hash !== next) {
    _suppressHashChange = true;
    history.replaceState(null, '', next);
    setTimeout(() => { _suppressHashChange = false; }, 0);
  }
}

// ── SSE Batched Event Stream (80ms + rAF, 200 DOM Cap, Smart Auto-Scroll <= 48px, Backoff Reconnect) ──

let _day0EventSource = null;
let _day0StreamRunId = '';
let _sseReconnectTimer = null;
const _ssePendingQueues = new Map();
const _sseFlushTimers = new Map();
const SSE_RING_MAX = 2000;
const SSE_DOM_CAP = 200;

function stopDay0EventStream() {
  if (_sseReconnectTimer) {
    clearTimeout(_sseReconnectTimer);
    _sseReconnectTimer = null;
  }
  if (_day0EventSource) {
    try { _day0EventSource.close(); } catch { /* ignore */ }
    _day0EventSource = null;
  }
  _day0StreamRunId = '';
  ctx.ui.sseRetryCount = 0;
}

function isTimelineNearBottom(tl) {
  if (!tl) return true;
  return (tl.scrollHeight - tl.scrollTop - tl.clientHeight) <= 48;
}

function updateFollowBtnDom(kind, runId = '') {
  const btn = document.querySelector(`[data-toggle-ws-follow="${kind}"]`);
  if (!btn) return;
  const isOn = kind === 'timeline'
    ? ctx.ui.wsFollowTimeline !== false
    : ctx.ui.wsFollowTaskLogs !== false;
  btn.classList.toggle('is-on', isOn);
  btn.classList.toggle('is-paused', !isOn);
  btn.setAttribute('aria-pressed', String(isOn));
  const lbl = btn.querySelector(`[data-ws-follow-label="${kind}"]`);
  if (lbl) {
    if (isOn) {
      lbl.textContent = '跟随最新：开';
    } else if (kind === 'timeline') {
      const rid = runId || btn.getAttribute('data-follow-run-id') || '';
      const unread = rid ? Number((ctx.ui.agentUnreadByRun || {})[rid] || 0) : 0;
      lbl.textContent = unread > 0 ? `跟随最新：关 (+${unread})` : '跟随最新：关';
    } else {
      lbl.textContent = '跟随最新：关';
    }
  }
}

function updateUnreadPillDom(runId) {
  const pill = document.querySelector(`[data-agent-scroll-bottom="${CSS.escape(runId)}"]`);
  if (pill) {
    const unread = Number((ctx.ui.agentUnreadByRun || {})[runId] || 0);
    if (unread > 0) {
      pill.textContent = `↓ 回到最新事件 (+${unread})`;
      pill.style.display = '';
    } else {
      pill.style.display = 'none';
    }
  }
  updateFollowBtnDom('timeline', runId);
}

function flushAgentEventQueue(runId) {
  _sseFlushTimers.delete(runId);
  const batch = _ssePendingQueues.get(runId);
  if (!batch || !batch.length) return;
  _ssePendingQueues.delete(runId);

  const list = ctx.ui.agentEventsByRun[runId] || [];
  const tl = document.querySelector(`[data-agent-timeline="${CSS.escape(runId)}"]`);
  const stickBottom = ctx.ui.wsFollowTimeline !== false;

  if (tl) {
    // Clear placeholder text if first events arriving
    if (!tl.querySelector('.agent-ev')) {
      tl.innerHTML = '';
    }
    const evFilter = ctx.ui.taskWsEvFilter || 'all';
    const matching = batch.filter((ev) => {
      if (evFilter === 'all') return true;
      if (evFilter === 'diff') return ev.event_type === 'file_diff';
      if (evFilter === 'tool') return ev.event_type === 'tool_call' || ev.event_type === 'tool_result';
      if (evFilter === 'gate') return ev.event_type === 'gate_check';
      if (evFilter === 'think') return ev.event_type === 'thinking' || ev.event_type === 'assistant_text';
      return true;
    });

    if (matching.length) {
      if (stickBottom) markProgrammaticScroll(tl, 320);
      tl.insertAdjacentHTML('beforeend', matching.map((ev) => renderAgentEventItem(ev)).join(''));

      // Enforce 200 active mounted DOM nodes cap when anchored at bottom
      const curLimit = Number((ctx.ui.agentVisibleLimitByRun || {})[runId] || SSE_DOM_CAP);
      if (stickBottom) {
        const mounted = tl.querySelectorAll('.agent-ev');
        const excess = mounted.length - curLimit;
        if (excess > 0) {
          for (let i = 0; i < excess; i += 1) {
            mounted[i].remove();
          }
          let loadBtn = tl.querySelector('.agent-load-earlier-btn');
          const folded = Math.max(0, list.length - (mounted.length - excess));
          if (!loadBtn && folded > 0) {
            tl.insertAdjacentHTML('afterbegin', `<button type="button" class="agent-load-earlier-btn" data-agent-load-earlier="${escapeHtml(runId)}"></button>`);
            loadBtn = tl.querySelector('.agent-load-earlier-btn');
          }
          if (loadBtn) loadBtn.textContent = `↑ 加载更早 100 条事件（已折叠 ${folded} 条）`;
        }
        scrollElementToBottomSilently(tl);
        ctx.ui.agentUnreadByRun[runId] = 0;
        updateUnreadPillDom(runId);
      } else {
        // User scrolled up: strictly preserve scrollTop and increment unread counter!
        ctx.ui.agentUnreadByRun[runId] = Number(ctx.ui.agentUnreadByRun[runId] || 0) + matching.length;
        updateUnreadPillDom(runId);
      }
    }
  }

  const cntEl = document.querySelector(`[data-agent-ev-count="${CSS.escape(runId)}"]`);
  if (cntEl) cntEl.textContent = `${list.length} 条事件`;
  if (batch.some((ev) => ev.event_type === 'gate_check')) {
    const gb = document.querySelector(`[data-agent-gate-bar="${CSS.escape(runId)}"]`);
    if (gb) gb.innerHTML = renderAgentGateBar(list);
  }
}

function appendAgentEventToDom(runId, ev) {
  ctx.ui.agentEventsByRun = ctx.ui.agentEventsByRun || {};
  ctx.ui.agentUnreadByRun = ctx.ui.agentUnreadByRun || {};
  const list = ctx.ui.agentEventsByRun[runId] || [];
  if (list.some((x) => x.id === ev.id)) return;
  list.push(ev);
  if (list.length > SSE_RING_MAX) {
    list.splice(0, list.length - SSE_RING_MAX);
  }
  ctx.ui.agentEventsByRun[runId] = list;

  const q = _ssePendingQueues.get(runId) || [];
  q.push(ev);
  _ssePendingQueues.set(runId, q);

  if (!_sseFlushTimers.has(runId)) {
    const timerId = setTimeout(() => {
      requestAnimationFrame(() => flushAgentEventQueue(runId));
    }, 80);
    _sseFlushTimers.set(runId, timerId);
  }
}

// Capture scroll on timeline & task log viewport to sync follow-latest toggle & unread pill.
// Ignore programmatic scroll assignments and only pause auto-follow when the user genuinely scrolls upward.
document.addEventListener('scroll', (e) => {
  const target = e.target;
  if (!(target instanceof Element)) return;
  const isTl = target.hasAttribute('data-agent-timeline');
  const isLog = !isTl && target.hasAttribute('data-task-log-scroll');
  if (!isTl && !isLog) return;

  const curTop = target.scrollTop;
  const guardUntil = _programmaticScrollUntil.get(target) || 0;
  if (performance.now() < guardUntil) {
    _lastScrollTopMap.set(target, curTop);
    return;
  }

  const prevTop = _lastScrollTopMap.get(target);
  _lastScrollTopMap.set(target, curTop);
  const scrolledUp = prevTop !== undefined && curTop < prevTop - 2;
  const nearBottom = isTimelineNearBottom(target);

  if (isTl) {
    const runId = target.getAttribute('data-agent-timeline');
    if (!runId) return;
    if (scrolledUp && !nearBottom && ctx.ui.wsFollowTimeline !== false) {
      ctx.ui.wsFollowTimeline = false;
      updateFollowBtnDom('timeline', runId);
    } else if (nearBottom && ctx.ui.wsFollowTimeline === false && (curTop > 0 || (ctx.ui.agentUnreadByRun || {})[runId] > 0)) {
      ctx.ui.agentUnreadByRun[runId] = 0;
      ctx.ui.wsFollowTimeline = true;
      updateUnreadPillDom(runId);
    }
  } else if (isLog) {
    if (scrolledUp && !nearBottom && ctx.ui.wsFollowTaskLogs !== false) {
      ctx.ui.wsFollowTaskLogs = false;
      updateFollowBtnDom('logs');
    } else if (nearBottom && ctx.ui.wsFollowTaskLogs === false && curTop > 0) {
      ctx.ui.wsFollowTaskLogs = true;
      updateFollowBtnDom('logs');
    }
  }
}, true);

async function syncDay0EventStream() {
  const isFullWs = ctx.ui.route === 'tasks' && ctx.ui.taskView === 'task-detail' && Boolean(ctx.ui.activeTaskId);
  if (!isFullWs) {
    stopDay0EventStream();
    return;
  }
  const t = (ctx.data.tasks || []).find((x) => x.id === ctx.ui.activeTaskId);
  if (!t) {
    stopDay0EventStream();
    return;
  }
  const runs = (ctx.data.day0Runs || [])
    .filter((r) => r.task_id === t.id)
    .sort((a, b) => (b.attempt_no || 0) - (a.attempt_no || 0));
  const wantedRunId = ctx.ui.activeDay0RunId;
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
    ctx.ui.agentEventsFinalSynced = ctx.ui.agentEventsFinalSynced || {};
    if (!ctx.ui.agentEventsByRun[runId] || !ctx.ui.agentEventsFinalSynced[runId]) {
      ctx.ui.agentEventsFinalSynced[runId] = true;
      try {
        const evs = await api.getDay0Events(runId, 0);
        ctx.ui.agentEventsByRun[runId] = (evs || []).slice(-SSE_RING_MAX);
        if (ctx.ui.route === 'tasks' && ctx.ui.taskView === 'task-detail') {
          renderWithPreservation(() => renderPage());
        }
      } catch {
        ctx.ui.agentEventsFinalSynced[runId] = false;
      }
    }
    return;
  }
  if (ctx.ui.agentEventsFinalSynced) {
    ctx.ui.agentEventsFinalSynced[runId] = false;
  }

  if (_day0StreamRunId === runId && (_day0EventSource || _sseReconnectTimer)) return;
  stopDay0EventStream();
  _day0StreamRunId = runId;

  const openStream = () => {
    if (!(ctx.ui.route === 'tasks' && ctx.ui.taskView === 'task-detail')) {
      stopDay0EventStream();
      return;
    }
    const existing = ctx.ui.agentEventsByRun[runId] || [];
    const lastId = existing.length ? existing[existing.length - 1].id : 0;
    const es = new EventSource(api.getDay0StreamUrl(runId, lastId));
    _day0EventSource = es;

    es.onopen = () => {
      if (ctx.ui.sseRetryCount > 0) {
        ctx.ui.sseRetryCount = 0;
        if (!isInputFocused()) renderWithPreservation(() => renderPage());
      }
    };

    es.onmessage = (msg) => {
      try {
        const ev = JSON.parse(msg.data);
        appendAgentEventToDom(runId, ev);
        if (ev.event_type === 'done' || ev.event_type === 'paused') {
          stopDay0EventStream();
          reloadBootstrap(true).then(() => {
            syncDay0EventStream();
          }).catch(() => {});
        }
      } catch { /* ignore */ }
    };

    es.addEventListener('end', () => {
      stopDay0EventStream();
      reloadBootstrap(true).then(() => {
        syncDay0EventStream();
      }).catch(() => {});
    });

    es.onerror = () => {
      try { es.close(); } catch { /* ignore */ }
      _day0EventSource = null;
      const stillOpen = ctx.ui.route === 'tasks' && ctx.ui.taskView === 'task-detail';
      if (!stillOpen || _day0StreamRunId !== runId) {
        stopDay0EventStream();
        return;
      }
      ctx.ui.sseRetryCount = (ctx.ui.sseRetryCount || 0) + 1;
      const delayMs = Math.min(30000, 1000 * (2 ** Math.min(5, ctx.ui.sseRetryCount - 1)));
      if (ctx.ui.sseRetryCount > 3 && !isInputFocused()) {
        renderWithPreservation(() => renderPage());
      }
      _sseReconnectTimer = setTimeout(() => {
        _sseReconnectTimer = null;
        openStream();
      }, delayMs);
    };
  };

  openStream();
}

// ── Tiered Lightweight Polling (/api/poll/active) & Edit-Lock Guard (U5.1, U5.3) ──

let _pollTimer = null;
let _lastStateVersion = null;
let _hasActiveWork = false;
let _pollInFlight = false;

function computeHasActiveFromData() {
  return Boolean(
    (ctx.data.tasks || []).some((t) => ['queued', 'running'].includes(t.status))
    || (ctx.data.day0Runs || []).some((r) => ['queued', 'running'].includes(r.status))
    || (ctx.data.releases || []).some((rel) => ['queued', 'building'].includes(rel.status))
    || (ctx.data.sandboxes || []).some((s) => s.status === 'starting'),
  );
}

function isInputFocused() {
  const ae = document.activeElement;
  return Boolean(ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable));
}

function patchLiveSlotsOnly() {
  const pillSlot = document.querySelector('[data-live-slot="campaign-active-pill"]');
  if (pillSlot) {
    pillSlot.innerHTML = renderCampaignActiveSlot(ctx);
  }
  if (ctx.ui.route === 'tasks' && ctx.ui.taskView === 'task-detail' && ctx.ui.activeTaskId) {
    const t = (ctx.data.tasks || []).find((x) => x.id === ctx.ui.activeTaskId);
    if (t) {
      const stepSlot = document.querySelector('[data-live-slot="ws-task-step"]');
      if (stepSlot) stepSlot.textContent = t.current_step || '—';
      const logPre = document.querySelector('[data-live-slot="ws-task-logs-pre"]');
      if (logPre) {
        const prevTop = logPre.scrollTop;
        const shouldFollow = ctx.ui.wsFollowTaskLogs !== false;
        markProgrammaticScroll(logPre, 260);
        logPre.textContent = t.log_text || '等待日志输出…';
        if (shouldFollow) {
          scrollElementToBottomSilently(logPre);
        } else {
          scrollElementSilently(logPre, prevTop);
        }
      }
    }
  }
}

function stopPolling() {
  if (_pollTimer) {
    clearTimeout(_pollTimer);
    _pollTimer = null;
  }
}

function scheduleNextPoll(forceImmediateMs = null) {
  stopPolling();
  if (document.hidden || !ctx.ui.loaded) return;
  if (!_hasActiveWork && forceImmediateMs === null) return; // 0 req/s when idle!

  const onWorkspaceNoSse = ctx.ui.route === 'tasks' && ctx.ui.taskView === 'task-detail' && !_day0EventSource;
  const intervalMs = forceImmediateMs ?? (onWorkspaceNoSse ? 2000 : 5000);

  _pollTimer = setTimeout(async () => {
    _pollTimer = null;
    if (document.hidden || _pollInFlight) {
      scheduleNextPoll();
      return;
    }
    _pollInFlight = true;
    try {
      const summary = await api.pollActive();
      _hasActiveWork = Boolean(summary.has_active);
      if (summary.counts) {
        ctx.ui.liveCounts = summary.counts;
        renderSidebar();
      }
      if (summary.state_version !== undefined && summary.state_version !== _lastStateVersion) {
        const hadPrev = _lastStateVersion !== null;
        _lastStateVersion = summary.state_version;
        if (hadPrev) {
          const fresh = await api.bootstrap();
          ctx.data = fresh;
          _hasActiveWork = Boolean(summary.has_active) || computeHasActiveFromData();
          renderSidebar();

          // Edit-Lock Guard: NEVER overwrite #page-root while in any form subpage or while an INPUT/TEXTAREA is focused!
          if (isFormSubpageActive() || isInputFocused()) {
            patchLiveSlotsOnly();
          } else {
            renderWithPreservation(() => {
              renderPage();
              if (ctx.ui.drawer) renderOverlays(ctx);
            });
            syncDay0EventStream();
          }
        }
      }
    } catch { /* ignore transient network blip */ } finally {
      _pollInFlight = false;
      if (_hasActiveWork && !document.hidden) {
        scheduleNextPoll();
      }
    }
  }, intervalMs);
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    stopPolling();
  } else if (ctx.ui.loaded && (_hasActiveWork || computeHasActiveFromData())) {
    _hasActiveWork = true;
    scheduleNextPoll(400);
  }
});

// ── Core Shell Renderers ──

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

function patchEntityInData(collectionKey, item) {
  if (!item || !item.id || !ctx.data) return;
  const arr = Array.isArray(ctx.data[collectionKey]) ? [...ctx.data[collectionKey]] : [];
  const idx = arr.findIndex((x) => x && x.id === item.id);
  if (idx >= 0) arr[idx] = { ...arr[idx], ...item };
  else arr.unshift(item);
  ctx.data[collectionKey] = arr;
}

const _day0DetailLoading = new Set();
function ensureActiveDay0RunDetail(runIdOpt = '') {
  let rid = runIdOpt || ctx.ui.activeDay0RunId || '';
  if (!rid && ctx.ui.activeTaskId) {
    const runs = (ctx.data.day0Runs || []).filter((r) => r.task_id === ctx.ui.activeTaskId);
    rid = runs[0]?.id || '';
  }
  if (!rid || _day0DetailLoading.has(rid)) return;
  const runObj = (ctx.data.day0Runs || []).find((r) => r.id === rid);
  if (!runObj) return;
  const needsLoad = (runObj.generated_files || []).some((gf) => gf && gf.content_omitted && !gf.content);
  if (!needsLoad) return;
  _day0DetailLoading.add(rid);
  api.getDay0Run(rid).then((fullRun) => {
    if (fullRun && fullRun.id) {
      patchEntityInData('day0Runs', fullRun);
      renderWithPreservation(() => renderPage());
    }
  }).catch(() => {}).finally(() => {
    _day0DetailLoading.delete(rid);
  });
}

async function reloadBootstrap(silent = false) {
  try {
    ctx.data = await api.bootstrap();
    ctx.ui.loaded = true;
    ctx.ui.loadError = null;
    ctx.ui.liveCounts = null;
    hydrateDeepLinkForms();
    _hasActiveWork = computeHasActiveFromData();

    if (silent && (isFormSubpageActive() || isInputFocused())) {
      renderSidebar();
      renderTopbar();
      patchLiveSlotsOnly();
    } else {
      renderAll();
    }

    // Prime state_version & start active polling if any background work is running
    if (_hasActiveWork) {
      scheduleNextPoll(800);
    } else {
      stopPolling();
    }
  } catch (err) {
    ctx.ui.loadError = err.message;
    renderAll();
    if (!silent) showToast(`加载后端数据失败：${err.message}`, 'error');
  }
}

function renderSidebar() {
  const lc = ctx.ui.liveCounts;
  const pendingReview = lc?.pending_reviews ?? (ctx.data.receipts || []).filter((r) => !r.signoff || r.signoff.status === 'pending').length;
  const openIssues = lc?.open_issues ?? (ctx.data.issues || []).filter((i) => i.status !== 'resolved' && i.status !== 'wontfix').length;
  const runningTasks = lc?.running_tasks ?? (ctx.data.tasks || []).filter((t) => ['queued', 'running'].includes(t.status)).length;

  const badges = {
    machinesCount: (ctx.data.machines || []).length,
    weightsCount: (ctx.data.weights || []).length,
    compCount: (ctx.data.componentVersions || []).length,
    aiModelsCount: (ctx.data.aiModels || []).length,
    runningTasks,
    pendingReview: pendingReview > 99 ? '99+' : pendingReview,
    openIssues,
  };

  const navEl = document.getElementById('sidebar-nav');
  if (navEl) {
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
              ${cnt ? `<span class="nav-item-badge font-mono ${item.badgeInfo ? 'is-info' : ''}">${cnt}</span>` : ''}
            </button>
          `;
        }).join('')}
      </div>
    `).join('');
  }

  const footerEl = document.getElementById('sidebar-footer') || document.querySelector('.sidebar-footer');
  if (footerEl) {
    const dsActive = ctx.ui.route === 'design-system';
    footerEl.innerHTML = `
      <button type="button" class="nav-item ${dsActive ? 'active' : ''}" style="padding:5px 8px;height:32px;flex:1;min-width:0;" data-nav="design-system" title="设计规范 v4.0 活体自检台" aria-current="${dsActive ? 'page' : 'false'}">
        ${icon('palette', 15)}
        <span class="nav-item-label text-xs">设计规范 v4.0</span>
      </button>
      <span class="sidebar-footer-text font-mono">v1.0</span>
    `;
  }
}

function renderTopbar() {
  const item = VALID_ROUTES.find((i) => i.id === ctx.ui.route) || ALL_NAV_ITEMS[0];
  const bc = document.getElementById('topbar-breadcrumb');
  const subLabel = getCurrentSubpageLabel();
  if (bc) {
    if (subLabel) {
      bc.innerHTML = `
        <span>${escapeHtml(item.groupTitle)}</span>
        <span class="topbar-breadcrumb-sep">/</span>
        <button type="button" class="cell-primary-link" style="font-size:inherit;" data-close-active-subpage="1">${escapeHtml(item.label)}</button>
        <span class="topbar-breadcrumb-sep">/</span>
        <span class="topbar-breadcrumb-current">${escapeHtml(subLabel)}</span>
      `;
    } else {
      bc.innerHTML = item.groupTitle === item.label
        ? `<span class="topbar-breadcrumb-current">${escapeHtml(item.label)}</span>`
        : `<span>${escapeHtml(item.groupTitle)}</span><span class="topbar-breadcrumb-sep">/</span><span class="topbar-breadcrumb-current">${escapeHtml(item.label)}</span>`;
    }
  }

  const themeBtn = document.getElementById('topbar-theme-btn');
  if (themeBtn) {
    themeBtn.innerHTML = `${icon(ctx.ui.theme === 'dark' ? 'sun' : 'moon', 15)} <span>${ctx.ui.theme === 'dark' ? '亮色' : '暗色'}</span>`;
  }

  const shell = document.getElementById('app-shell');
  if (shell) {
    shell.classList.toggle('sidebar-collapsed', ctx.ui.sidebarCollapsed);
    shell.classList.toggle('mobile-sidebar-open', ctx.ui.mobileMenuOpen);
  }
}

function positionFloatingElement(el, anchorEl, alignRight = true) {
  if (!el || !anchorEl || typeof anchorEl.getBoundingClientRect !== 'function') return;
  const rect = anchorEl.getBoundingClientRect();
  const vw = window.innerWidth || 1440;
  const vh = window.innerHeight || 780;
  el.style.top = '0px';
  el.style.left = '0px';
  el.style.right = 'auto';
  el.style.bottom = 'auto';
  const mw = el.offsetWidth || (alignRight ? 184 : 320);
  const mh = el.offsetHeight || 132;
  const gap = 6;
  let left = alignRight ? (rect.right - mw) : rect.left;
  if (left + mw > vw - 12) left = vw - 12 - mw;
  if (left < 12) left = 12;
  let top = rect.bottom + gap;
  if (top + mh > vh - 12 && rect.top - gap - mh >= 12) {
    top = rect.top - gap - mh;
  }
  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(top)}px`;
}

function syncFloatingPopovers() {
  const popRoot = document.getElementById('popover-root');
  if (!popRoot) return;
  popRoot.innerHTML = '';
  const pageRoot = document.getElementById('page-root');
  if (!pageRoot) return;

  pageRoot.querySelectorAll('[data-floating-row-menu]').forEach((menuEl) => {
    const mid = menuEl.getAttribute('data-floating-row-menu') || '';
    const btn = pageRoot.querySelector(`[data-toggle-row-menu="${CSS.escape(mid)}"]`);
    popRoot.appendChild(menuEl);
    if (btn) positionFloatingElement(menuEl, btn, true);
  });

  pageRoot.querySelectorAll('[data-floating-picker]').forEach((popEl) => {
    const pid = popEl.getAttribute('data-floating-picker') || '';
    const btn = pageRoot.querySelector(`[data-picker-toggle="${CSS.escape(pid)}"]`);
    popRoot.appendChild(popEl);
    if (btn) positionFloatingElement(popEl, btn, false);
  });
}

function repositionOpenPopovers(ev) {
  if (ev && ev.target instanceof Element && ev.target.closest?.('#popover-root')) return;
  const popRoot = document.getElementById('popover-root');
  const pageRoot = document.getElementById('page-root');
  if (!popRoot || !pageRoot || !popRoot.firstElementChild) return;

  popRoot.querySelectorAll('[data-floating-row-menu]').forEach((menuEl) => {
    const mid = menuEl.getAttribute('data-floating-row-menu') || '';
    const btn = pageRoot.querySelector(`[data-toggle-row-menu="${CSS.escape(mid)}"]`);
    if (btn) positionFloatingElement(menuEl, btn, true);
  });

  popRoot.querySelectorAll('[data-floating-picker]').forEach((popEl) => {
    const pid = popEl.getAttribute('data-floating-picker') || '';
    const btn = pageRoot.querySelector(`[data-picker-toggle="${CSS.escape(pid)}"]`);
    if (btn) positionFloatingElement(popEl, btn, false);
  });
}

let _initialScrolledTimelineKey = '';
let _initialScrolledLogKey = '';

function autoScrollWorkspaceTimelineOnEnter() {
  if (!(ctx.ui.route === 'tasks' && ctx.ui.taskView === 'task-detail')) {
    _initialScrolledTimelineKey = '';
    _initialScrolledLogKey = '';
    return;
  }
  const tl = document.querySelector('#page-root [data-agent-timeline]');
  if (tl) {
    const runId = tl.getAttribute('data-agent-timeline') || '';
    const hasEvents = Boolean(tl.querySelector('.agent-ev'));
    if (runId && hasEvents) {
      const key = `${runId}:${ctx.ui.taskWsEvFilter || 'all'}`;
      if (_initialScrolledTimelineKey !== key && ctx.ui.wsFollowTimeline !== false) {
        _initialScrolledTimelineKey = key;
        markProgrammaticScroll(tl, 320);
        requestAnimationFrame(() => {
          scrollElementToBottomSilently(tl);
          if (ctx.ui.agentUnreadByRun) ctx.ui.agentUnreadByRun[runId] = 0;
          updateUnreadPillDom(runId);
        });
      }
    }
  }
  const logPre = document.querySelector('#page-root [data-task-log-scroll]');
  if (logPre && ctx.ui.wsFollowTaskLogs !== false) {
    const logKey = `${ctx.ui.activeTaskId || ''}:${ctx.ui.taskWsTab || ''}`;
    if (_initialScrolledLogKey !== logKey) {
      _initialScrolledLogKey = logKey;
      markProgrammaticScroll(logPre, 320);
      requestAnimationFrame(() => {
        scrollElementToBottomSilently(logPre);
      });
    }
  }
}

function renderPage() {
  const popRoot = document.getElementById('popover-root');
  if (popRoot) popRoot.innerHTML = '';
  const root = document.getElementById('page-root');
  if (!root) return;
  if (ctx.ui.loadError) {
    root.innerHTML = `<div class="page-body"><div class="alert-box tone-error"><div class="alert-content"><div class="alert-title">无法连接 XForge 后端服务</div><div class="alert-desc">${escapeHtml(ctx.ui.loadError)}</div></div><button type="button" class="btn btn-sm" data-reload-all="1">重试</button></div></div>`;
    return;
  }
  if (!ctx.ui.loaded) {
    root.innerHTML = `<div class="page-body"><div class="card-l2-padded text-sm text-muted">正在加载 XForge 数据库…</div></div>`;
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

  // Hard enforcement (U3.2 & Task 2): automatically hide any .page-subnav when inside any full-width subview!
  if (isCurrentViewSubpage()) {
    root.querySelectorAll('.page-subnav').forEach((el) => {
      el.style.display = 'none';
    });
  }

  syncFloatingPopovers();
  autoScrollWorkspaceTimelineOnEnter();
  renderTopbar();
  syncHashFromState();
}

function renderAll() {
  applyTheme();
  renderSidebar();
  renderWithPreservation(() => {
    renderPage();
    renderOverlays(ctx);
  });
  syncDay0EventStream();
}

function closeActiveSubpageImmediate() {
  ctx.ui.formDirty = false;
  const r = ctx.ui.route;
  if (r === 'machines') ctx.ui.machineSubpage = null;
  else if (r === 'weights') ctx.ui.weightSubpage = null;
  else if (r === 'components') ctx.ui.compSubpage = null;
  else if (r === 'ai-models') ctx.ui.aiSubpage = null;
  else if (r === 'tasks') {
    stopDay0EventStream();
    if (ctx.ui.taskView === 'campaign-form') ctx.ui.campaignForm = null;
    if (ctx.ui.taskView === 'sandbox-form') ctx.ui.taskView = 'sandboxes';
    else if (ctx.ui.taskView === 'suite-form') ctx.ui.taskView = ctx.ui.suiteForm?.returnToTask ? 'create' : 'suites';
    else if (ctx.ui.taskView === 'day0-prompt') ctx.ui.taskView = ctx.ui.day0PromptForm?.returnView || 'campaigns';
    else if (ctx.ui.taskView === 'day0-retry') ctx.ui.taskView = ctx.ui.day0RetryForm?.returnView || 'task-detail';
    else if (ctx.ui.taskView === 'task-detail') ctx.ui.taskView = ctx.ui.taskWsReturnView || 'campaigns';
    else ctx.ui.taskView = 'campaigns';
  } else if (r === 'reports') ctx.ui.reportSubpage = null;
  else if (r === 'agent') ctx.ui.issueSubpageForm = null;
  else if (r === 'releases') ctx.ui.releaseSubpage = null;
  renderAll();
}

function navigate(routeId, afterSwitchFn = null) {
  if (!VALID_ROUTES.some((i) => i.id === routeId)) return;
  guardDirtyNavigation(() => {
    ctx.ui.formDirty = false;
    closeTransientMenus();
    if (ctx.ui.route !== routeId) {
      stopDay0EventStream();
      ctx.ui.machineSubpage = null;
      ctx.ui.weightSubpage = null;
      ctx.ui.compSubpage = null;
      ctx.ui.aiSubpage = null;
      ctx.ui.reportSubpage = null;
      ctx.ui.issueSubpageForm = null;
      ctx.ui.releaseSubpage = null;
      ctx.ui.campaignForm = null;
      if (routeId === 'tasks' && TASK_SUBPAGE_VIEWS.has(ctx.ui.taskView)) {
        ctx.ui.taskView = 'campaigns';
      }
    }
    ctx.ui.route = routeId;
    ctx.ui.mobileMenuOpen = false;
    if (afterSwitchFn) afterSwitchFn();
    renderAll();
  });
}

async function openDiscoverModelsSubpage(pid) {
  ctx.ui.aiSubpage = {
    mode: 'discover-models',
    providerId: pid,
    loading: true,
    models: [],
    selectedIds: [],
    query: '',
    ok: null,
    message: '',
  };
  ctx.ui.route = 'ai-models';
  renderAll();
  try {
    const res = await api.discoverProviderModels(pid);
    await reloadBootstrap(true);
    if (ctx.ui.aiSubpage?.mode === 'discover-models' && ctx.ui.aiSubpage.providerId === pid) {
      ctx.ui.aiSubpage.loading = false;
      ctx.ui.aiSubpage.ok = res.ok;
      ctx.ui.aiSubpage.message = res.message;
      ctx.ui.aiSubpage.models = res.models || [];
      renderWithPreservation(() => renderPage());
    }
  } catch (err) {
    if (ctx.ui.aiSubpage?.mode === 'discover-models' && ctx.ui.aiSubpage.providerId === pid) {
      ctx.ui.aiSubpage.loading = false;
      ctx.ui.aiSubpage.ok = false;
      ctx.ui.aiSubpage.message = err.message;
      renderWithPreservation(() => renderPage());
    }
  }
}

function openDeleteModal(kind, id, name) {
  const descMap = {
    machine: `确定删除算力机器「${name}」？若存在关联权重、优化项目、活跃任务或沙箱，后端将返回 HTTP 409 引用清单予以保护。`,
    weight: `确定从平台解除模型权重「${name}」的登记？仅移除 SQLite 登记记录，绝不删除宿主机磁盘上的物理权重文件。`,
    provider: `确定删除 AI 服务商「${name}」？将同步级联删除其下导入的全部 AI 模型并解绑关联角色槽位。`,
    aimodel: `确定删除 AI 模型「${name}」？已绑定该模型的 Agent 角色槽位将自动置空。`,
    issue: `确定删除问题单「${name}」？删除后无法恢复。`,
    component: `确定删除组件版本「${name}」？若被优化项目或活跃任务引用将受 HTTP 409 拦截保护。`,
    image: `确定删除基础镜像登记「${name}」？（不会删除算力机本地 Docker 镜像）`,
    offline_env: `确定删除离线运行依赖「${name}」？`,
    campaign: `确定删除优化项目「${name}」？将单事务级联清理下属轮次、执行任务与 Agent 过程事件，但完整保留已生成的验证报告与问题单。`,
    competitor: `确定移除对标测试报告「${name}」？`,
    round: `确定删除 ${name}？将级联清理本轮关联执行任务与 Agent 事件，保留已归档验证报告。`,
    suite: `确定删除自定义评测套件「${name}」？历史验证报告不受影响。`,
    receipt: `确定删除验证报告「${name}」？若已被镜像交付或代码演化包引用，后端将返回 HTTP 409 拒绝删除。`,
    task: `确定删除执行任务「${name}」？运行中任务须先终止释卡；删除后将级联清理下属 Agent 运行与事件。`,
    sandbox: `确定删除受管沙箱「${name}」？（若容器仍在运行，将自动停止并释放 GPU 卡槽）`,
    release: `确定删除镜像交付记录「${name}」？（不会删除远端 OCI 仓库中已推送的镜像）`,
    evolution_export: `确定删除代码演化成果记录「${name}」？`,
  };
  ctx.ui.modal = {
    size: 'sm',
    title: '确认删除操作',
    bodyHtml: `<div class="text-sm text-muted">${escapeHtml(descMap[kind] || `确定删除 ${name}？`)}</div>`,
    footerHtml: `
      <button type="button" class="btn btn-danger" data-exec-delete="${escapeHtml(kind)}" data-delete-id="${escapeHtml(id)}">确认删除</button>
      <button type="button" class="btn" data-close-overlay="modal">取消</button>
    `,
  };
  renderWithPreservation(() => renderOverlays(ctx));
}

// ── Complete Click Action Handler (Walks DOM from innermost target upward: Zero Dead Buttons!) ──

async function dispatchClickAction(el) {
  const ds = el.dataset;
  if (!ds) return false;

  // 0. Dirty-Form Guard confirm & Breadcrumb / Subpage close
  if (ds.confirmDiscardDirty) {
    ctx.ui.formDirty = false;
    ctx.ui.modal = null;
    renderOverlays(ctx);
    const fn = _pendingDirtyAction;
    _pendingDirtyAction = null;
    if (fn) fn();
    return true;
  }
  if (ds.closeActiveSubpage || ds.closeSubpage) {
    guardDirtyNavigation(() => closeActiveSubpageImmediate());
    return true;
  }

  // 0b. SearchablePillPicker popover toggle & Row More (⋯) overflow menu toggle
  if (ds.pickerToggle) {
    const pid = ds.pickerToggle;
    const prev = Boolean(ctx.ui.pickers[pid]?.open);
    closeTransientMenus();
    ctx.ui.pickers[pid] = { ...(ctx.ui.pickers[pid] || {}), open: !prev };
    renderWithPreservation(() => renderPage());
    if (!prev) {
      const inp = document.querySelector(`[data-picker-search="${CSS.escape(pid)}"]`);
      if (inp) inp.focus({ preventScroll: true });
    }
    return true;
  }
  if (ds.toggleRowMenu) {
    const mid = ds.toggleRowMenu;
    const nextOpen = ctx.ui.openRowMenuId === mid ? '' : mid;
    closeTransientMenus();
    ctx.ui.openRowMenuId = nextOpen;
    renderWithPreservation(() => renderPage());
    return true;
  }

  // Generic Subpage Choice Card / Choice Pill picker: data-sp-pick="subpageKey:field:value"
  if (ds.spPick !== undefined) {
    const p1 = ds.spPick.indexOf(':');
    const p2 = ds.spPick.indexOf(':', p1 + 1);
    if (p1 > 0 && p2 > p1) {
      const spKey = ds.spPick.slice(0, p1);
      const field = ds.spPick.slice(p1 + 1, p2);
      const val = ds.spPick.slice(p2 + 1);
      if (ctx.ui[spKey]) {
        if (spKey === 'releaseSubpage' && field === 'receipt_id') {
          applyReceiptToReleaseSubpage(ctx, ctx.ui.releaseSubpage, val);
        } else if (spKey === 'releaseSubpage' && field === 'component') {
          ctx.ui.releaseSubpage.component = val;
          applyReceiptToReleaseSubpage(ctx, ctx.ui.releaseSubpage, ctx.ui.releaseSubpage.receipt_id);
        } else if (spKey === 'releaseSubpage' && field === 'component_version_id') {
          ctx.ui.releaseSubpage.component_version_id = val;
          ctx.ui.releaseSubpage.inspected = null;
          if (val) {
            const cv = (ctx.data.componentVersions || []).find((v) => v.id === val);
            if (cv) {
              if (cv.artifact_machine_id) ctx.ui.releaseSubpage.machine_id = cv.artifact_machine_id;
              const isArch = /\.(tar\.gz|tgz|zip|tar)$/i.test(cv.artifact_path || '');
              ctx.ui.releaseSubpage.repo_path = !isArch ? (cv.artifact_path || '') : '';
              if (cv.git_branch) ctx.ui.releaseSubpage.target_branch = cv.git_branch;
              if (cv.base_commit) ctx.ui.releaseSubpage.base_commit = cv.base_commit;
            }
          }
        } else {
          ctx.ui[spKey][field] = field === 'context_length' ? Number(val) : val;
        }
        ctx.ui.formDirty = true;
        closeTransientMenus();
        renderWithPreservation(() => renderPage());
      }
    }
    return true;
  }

  // 1. Compound Nav + Context Actions (e.g., data-select-campaign + data-nav, data-ai-tab + data-nav)
  if (ds.selectCampaign && ds.nav) {
    const cid = ds.selectCampaign;
    const targetNav = ds.nav;
    navigate(targetNav, () => {
      ctx.ui.activeCampaignId = cid;
      ctx.ui.taskView = 'campaigns';
    });
    return true;
  }
  if (ds.aiTab && ds.nav) {
    const targetTab = ds.aiTab;
    navigate(ds.nav, () => { ctx.ui.aiTab = targetTab; });
    return true;
  }
  if (ds.nav) {
    navigate(ds.nav);
    return true;
  }

  // 2. Global Shell & Overlays
  if (ds.reloadAll) {
    await reloadBootstrap();
    showToast('已同步数据库最新状态', 'info');
    return true;
  }
  if (ds.refreshLocalCatalog) {
    const comp = ds.refreshLocalCatalog;
    await withBusy(`catalog:${comp}`, async () => {
      const res = await api.refreshLocalCatalog(comp);
      await reloadBootstrap(true);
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
                : '已重新自省全部本地组件代码目录',
          'success',
        );
      }
    });
    renderWithPreservation(() => renderPage());
    return true;
  }
  if (ds.closeOverlay) {
    if (ds.closeOverlay === 'modal') ctx.ui.modal = null;
    else ctx.ui.drawer = null;
    renderWithPreservation(() => renderOverlays(ctx));
    return true;
  }
  if (ds.drawerTab && ctx.ui.drawer) {
    ctx.ui.drawer.tab = ds.drawerTab;
    renderWithPreservation(() => renderOverlays(ctx));
    return true;
  }
  if (ds.copy !== undefined) {
    const text = ds.copy === '__pre__'
      ? (el.closest('.code-block, .eng-ws-log-box')?.querySelector('pre')?.textContent ?? '')
      : ds.copy;
    if (!text) { showToast('没有可复制的内容', 'warning'); return true; }
    const ok = await copyTextToClipboard(text, el);
    showToast(ok ? '已复制到剪贴板' : '复制失败，请手动选中复制', ok ? 'success' : 'warning');
    return true;
  }
  if (ds.toggleTheme) {
    ctx.ui.theme = ctx.ui.theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem('xforge_theme', ctx.ui.theme);
    renderAll();
    return true;
  }
  if (ds.setBrand) {
    ctx.ui.brand = ds.setBrand;
    localStorage.setItem('xforge_brand', ctx.ui.brand);
    renderAll();
    return true;
  }

  // 3. Dashboard Tabs
  if (ds.dashTab) {
    ctx.ui.dashboardTab = ds.dashTab;
    renderWithPreservation(() => renderPage());
    return true;
  }

  // 4. Machines (#machines)
  if (ds.computeTab) { ctx.ui.computeTab = ds.computeTab; renderWithPreservation(() => renderPage()); return true; }
  if (ds.mfBackend) { ctx.ui.machineFilters.backend = ds.mfBackend; renderWithPreservation(() => renderPage()); return true; }
  if (ds.mfAuthPill) { ctx.ui.machineFilters.auth = ds.mfAuthPill; renderWithPreservation(() => renderPage()); return true; }
  if (ds.mfClear) { ctx.ui.machineFilters = { backend: 'all', auth: 'all', q: '' }; renderWithPreservation(() => renderPage()); return true; }
  if (ds.openMachineDetail) { closeTransientMenus(); ctx.ui.drawer = { type: 'machine-detail', id: ds.openMachineDetail }; renderWithPreservation(() => renderOverlays(ctx)); return true; }
  if (ds.openMachineForm) {
    const id = ds.openMachineForm;
    ctx.ui.drawer = null;
    ctx.ui.formDirty = false;
    ctx.ui.machineSubpage = initMachineForm(ctx, id);
    ctx.ui.route = 'machines';
    renderAll();
    return true;
  }
  if (ds.closeMachineSubpage) {
    guardDirtyNavigation(() => { ctx.ui.formDirty = false; ctx.ui.machineSubpage = null; renderAll(); });
    return true;
  }
  if (ds.submitMachine) {
    const f = ctx.ui.machineSubpage;
    if (!f?.name?.trim()) { showToast('请填写算力机器名称', 'warning'); return true; }
    if (f.connection_mode === 'ssh' && !f.ssh_host?.trim()) { showToast('SSH 模式请填写主机 IP 或域名', 'warning'); return true; }
    const isNew = ds.submitMachine === 'new';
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
    else await api.updateMachine(ds.submitMachine, payload);
    ctx.ui.formDirty = false;
    ctx.ui.machineSubpage = null;
    await reloadBootstrap(true);
    renderAll();
    showToast('算力机器配置已保存', 'success');
    return true;
  }
  if (ds.probeMachine) {
    const id = ds.probeMachine;
    ctx.ui.busyKey = `probe:${id}`;
    renderWithPreservation(() => { renderPage(); if (ctx.ui.drawer) renderOverlays(ctx); });
    const res = await api.probeMachine(id);
    ctx.ui.busyKey = null;
    if (res.machine) {
      patchEntityInData('machines', res.machine);
      if (res.ok && res.machine.last_probe) {
        const lp = res.machine.last_probe;
        if (lp.memAvailableGiB != null || (lp.mounts || []).length) {
          ctx.ui.storageProbes = {
            ...(ctx.ui.storageProbes || {}),
            [id]: {
              memTotalGiB: lp.memTotalGiB ?? null,
              memAvailableGiB: lp.memAvailableGiB ?? null,
              safeDramQuotaGiB: lp.safeDramQuotaGiB ?? (lp.memAvailableGiB != null ? Math.round(lp.memAvailableGiB * 7) / 10 : null),
              mounts: lp.mounts || [],
            },
          };
        }
      }
    }
    renderWithPreservation(() => { renderPage(); if (ctx.ui.drawer) renderOverlays(ctx); });
    showToast(res.ok ? `探测成功：${res.machine?.hardware_summary || '节点在线'}` : `探测失败：${res.error}`, res.ok ? 'success' : 'error');
    return true;
  }

  // 5. Weights (#weights)
  if (ds.wfStatus) { ctx.ui.weightFilters.status = ds.wfStatus; renderWithPreservation(() => renderPage()); return true; }
  if (ds.wfMachinePill) { closeTransientMenus(); ctx.ui.weightFilters.machineId = ds.wfMachinePill; renderWithPreservation(() => renderPage()); return true; }
  if (ds.wfClear) { ctx.ui.weightFilters = { status: 'all', machineId: 'all', q: '' }; renderWithPreservation(() => renderPage()); return true; }
  if (ds.openWeightDetail) { closeTransientMenus(); ctx.ui.drawer = { type: 'weight-detail', id: ds.openWeightDetail }; renderWithPreservation(() => renderOverlays(ctx)); return true; }
  if (ds.openWeightForm) {
    ctx.ui.drawer = null;
    ctx.ui.formDirty = false;
    ctx.ui.weightSubpage = initWeightForm(ctx, ds.openWeightForm);
    ctx.ui.route = 'weights';
    renderAll();
    return true;
  }
  if (ds.openScanWeights) {
    ctx.ui.drawer = null;
    ctx.ui.formDirty = false;
    ctx.ui.weightSubpage = initWeightScanForm(ctx);
    ctx.ui.route = 'weights';
    renderAll();
    return true;
  }
  if (ds.closeWeightSubpage) {
    guardDirtyNavigation(() => { ctx.ui.formDirty = false; ctx.ui.weightSubpage = null; renderAll(); });
    return true;
  }
  if (ds.submitWeight) {
    const f = ctx.ui.weightSubpage;
    if (!f?.name?.trim() || !f?.path?.trim() || !f?.machine_id) {
      showToast('请完整填写权重名称、所属算力机和目录绝对路径', 'warning');
      return true;
    }
    const payload = {
      name: f.name.trim(),
      machine_id: f.machine_id,
      path: f.path.trim(),
      source: f.source || 'local',
      notes: (f.notes || '').trim(),
      auto_inspect: Boolean(f.auto_inspect),
    };
    if (ds.submitWeight === 'new') await api.createWeight(payload);
    else await api.updateWeight(ds.submitWeight, payload);
    ctx.ui.formDirty = false;
    ctx.ui.weightSubpage = null;
    await reloadBootstrap(true);
    renderAll();
    showToast('模型权重登记已保存', 'success');
    return true;
  }
  if (ds.inspectWeight) {
    const id = ds.inspectWeight;
    ctx.ui.busyKey = `inspect:${id}`;
    renderWithPreservation(() => { renderPage(); if (ctx.ui.drawer) renderOverlays(ctx); });
    const res = await api.inspectWeight(id);
    ctx.ui.busyKey = null;
    if (res.weight) patchEntityInData('weights', res.weight);
    renderWithPreservation(() => { renderPage(); if (ctx.ui.drawer) renderOverlays(ctx); });
    showToast(res.ok ? `架构解析完成：${res.weight?.metadata?.modelType || '完成'}` : `解析失败：${res.error}`, res.ok ? 'success' : 'error');
    return true;
  }
  if (ds.execScanWeights) {
    const f = ctx.ui.weightSubpage;
    if (!f?.machine_id || !f?.base_dir?.trim()) { showToast('请选择算力机并填写扫描根目录', 'warning'); return true; }
    ctx.ui.busyKey = 'scan';
    renderWithPreservation(() => renderPage());
    const res = await api.scanWeights(f.machine_id, f.base_dir.trim());
    ctx.ui.busyKey = null;
    if (ctx.ui.weightSubpage?.mode === 'scan') {
      ctx.ui.weightSubpage.scanResult = res;
    }
    renderWithPreservation(() => renderPage());
    showToast(`扫描完成，发现 ${res.items?.length || 0} 个含 config.json 的模型目录`, 'success');
    return true;
  }
  if (ds.importScannedWeight) {
    await api.createWeight({
      name: ds.scannedName,
      machine_id: ds.scannedMachine,
      path: ds.importScannedWeight,
      source: 'local',
      notes: '目录扫描自动导入',
      auto_inspect: true,
    });
    await reloadBootstrap(true);
    renderWithPreservation(() => renderPage());
    showToast(`已导入并解析权重 ${ds.scannedName}`, 'success');
    return true;
  }

  // 6. Components & Offline Environments (#components)
  const ensureCompDiffLoaded = async (verId, baseId = undefined) => {
    const cv = (ctx.data.componentVersions || []).find((x) => x.id === verId);
    if (!cv) return;
    const effBase = baseId !== undefined ? baseId : (cv.parent_version_id || '');
    const key = `${verId}::${effBase}`;
    ctx.ui.compDiffCache = ctx.ui.compDiffCache || {};
    ctx.ui.compDiffLoading = ctx.ui.compDiffLoading || {};
    if (ctx.ui.compDiffCache[key] || ctx.ui.compDiffLoading[key]) return;
    ctx.ui.compDiffLoading[key] = true;
    renderWithPreservation(() => renderOverlays(ctx));
    try {
      const data = await api.getComponentLineageDiff(verId, effBase);
      ctx.ui.compDiffCache[key] = data;
    } catch (err) {
      ctx.ui.compDiffCache[key] = {
        ok: false,
        files: [],
        commits: [],
        statSummary: { filesChanged: 0, additions: 0, deletions: 0 },
        diffText: `读取 Git 谱系差异失败：${err.message || err}`,
      };
    } finally {
      ctx.ui.compDiffLoading[key] = false;
      if (ctx.ui.drawer?.type === 'comp-detail') {
        renderWithPreservation(() => renderOverlays(ctx));
      }
    }
  };

  if (ds.compTab) { closeTransientMenus(); ctx.ui.compTab = ds.compTab; renderWithPreservation(() => renderPage()); return true; }
  if (ds.compKindFilter) {
    ctx.ui.compKindFilter = ds.compKindFilter;
    ctx.ui.compCompareIds = [];
    renderWithPreservation(() => renderPage());
    return true;
  }
  if (ds.compLineageFilter) {
    ctx.ui.compLineageFilter = ds.compLineageFilter;
    renderWithPreservation(() => renderPage());
    return true;
  }
  if (ds.clearCompCompare) {
    ctx.ui.compCompareIds = [];
    renderWithPreservation(() => renderPage());
    return true;
  }
  if (ds.compareCompForks) {
    closeTransientMenus();
    const [baseId, headId] = ds.compareCompForks.split(':');
    if (baseId && headId) {
      ctx.ui.drawer = { type: 'comp-detail', id: headId, baseId, tab: 'diff', diffFile: '' };
      renderWithPreservation(() => renderOverlays(ctx));
      ensureCompDiffLoaded(headId, baseId);
    }
    return true;
  }
  if (ds.compDiffBase !== undefined && ctx.ui.drawer?.type === 'comp-detail') {
    ctx.ui.drawer.baseId = ds.compDiffBase;
    ctx.ui.drawer.diffFile = '';
    renderWithPreservation(() => renderOverlays(ctx));
    ensureCompDiffLoaded(ctx.ui.drawer.id, ds.compDiffBase);
    return true;
  }
  if (ds.compDiffFile !== undefined && ctx.ui.drawer?.type === 'comp-detail') {
    ctx.ui.drawer.diffFile = ds.compDiffFile;
    renderWithPreservation(() => renderOverlays(ctx));
    return true;
  }
  if (ds.syncCompLineage) {
    closeTransientMenus();
    await withBusy('sync-lineage', async () => {
      const res = await api.syncComponentLineage(ds.syncCompLineage, true);
      ctx.ui.compDiffCache = {};
      await reloadBootstrap(true);
      showToast(`已同步 ${res.syncedCount || 0} 个版本的 Git Commit 谱系与父子 Diff 指标`, 'success');
    });
    renderWithPreservation(() => renderPage());
    return true;
  }
  if (ds.setCompLineageStatus) {
    closeTransientMenus();
    const [vid, lst] = ds.setCompLineageStatus.split(':');
    await api.updateComponent(vid, { lineage_status: lst });
    await reloadBootstrap(true);
    renderWithPreservation(() => renderPage());
    showToast(lst === 'reverted' ? '已标记为「无效方案 · 已回滚」旁支' : '已恢复为活跃分支', 'success');
    return true;
  }
  if (ds.imgCheckMachinePill) { closeTransientMenus(); ctx.ui.imgCheckMachineId = ds.imgCheckMachinePill; ctx.ui.imgCheckResults = {}; renderWithPreservation(() => renderPage()); return true; }
  if (ds.envDeployMachinePill) { closeTransientMenus(); ctx.ui.envDeployMachineId = ds.envDeployMachinePill; renderWithPreservation(() => renderPage()); return true; }
  if (ds.readinessMachinePill) { closeTransientMenus(); ctx.ui.readinessMachineId = ds.readinessMachinePill; renderWithPreservation(() => renderPage()); return true; }
  if (ds.openCompDetail) {
    closeTransientMenus();
    const verId = ds.openCompDetail;
    ctx.ui.drawer = { type: 'comp-detail', id: verId, baseId: undefined, tab: ds.compDetailTab || 'diff', diffFile: '' };
    renderWithPreservation(() => renderOverlays(ctx));
    ensureCompDiffLoaded(verId);
    return true;
  }
  if (ds.openOenvDetail) { closeTransientMenus(); ctx.ui.drawer = { type: 'oenv-detail', id: ds.openOenvDetail }; renderWithPreservation(() => renderOverlays(ctx)); return true; }
  if (ds.closeCompSubpage) {
    guardDirtyNavigation(() => { ctx.ui.formDirty = false; ctx.ui.compSubpage = null; renderAll(); });
    return true;
  }
  if (ds.openCompForm) {
    closeTransientMenus();
    ctx.ui.drawer = null;
    ctx.ui.formDirty = false;
    ctx.ui.compSubpage = initCompSubpage(ctx, 'comp-form', {
      id: ds.openCompForm,
      kind: ds.compKind || (ctx.ui.compKindFilter !== 'all' ? ctx.ui.compKindFilter : 'xengine'),
      sourceType: ds.compSource || 'offline_archive',
    });
    ctx.ui.route = 'components';
    renderAll();
    return true;
  }
  if (ds.submitComp) {
    const f = ctx.ui.compSubpage;
    const isNew = ds.submitComp === 'new';
    if (!f?.name?.trim()) { showToast('请填写版本展示别名', 'warning'); return true; }
    if (isNew && f.source_type === 'offline_archive') {
      const fileEl = document.getElementById('comp-upload-file');
      const file = fileEl?.files?.[0];
      if (!file) { showToast('请先选择要上传的离线归档文件', 'warning'); return true; }
      ctx.ui.busyKey = 'upload-comp';
      renderWithPreservation(() => renderPage());
      const res = await api.uploadComponentArchive({
        component: f.component,
        name: f.name.trim(),
        filename: file.name,
        is_default: f.is_default ? 'true' : 'false',
        notes: (f.notes || '').trim(),
      }, file);
      if (res.version?.id && (f.parent_version_id || f.git_branch)) {
        await api.updateComponent(res.version.id, {
          parent_version_id: f.parent_version_id || '',
          git_branch: (f.git_branch || '').trim(),
        });
      }
      ctx.ui.busyKey = null;
      ctx.ui.formDirty = false;
      ctx.ui.compSubpage = null;
      ctx.ui.compDiffCache = {};
      await reloadBootstrap(true);
      renderAll();
      showToast(res.ok ? `离线包已导入并建立 Git 谱系节点：${res.detail}` : `离线包已入库但校验提示：${res.detail}`, res.ok ? 'success' : 'warning');
      return true;
    }
    if (f.source_type === 'git' && (!f.repo_url?.trim() || !f.git_ref?.trim())) {
      showToast('内网 Git 模式请完整填写仓库地址与 Ref', 'warning');
      return true;
    }
    if ((f.source_type === 'local_path' || f.source_type === 'remote_path') && !f.artifact_path?.trim()) {
      showToast('请填写本地目录或归档包绝对路径', 'warning');
      return true;
    }
    const payload = {
      component: f.component,
      name: f.name.trim(),
      source_type: f.source_type || 'local_path',
      repo_url: (f.repo_url || '').trim(),
      git_ref: (f.git_ref || 'offline').trim(),
      artifact_path: (f.artifact_path || '').trim(),
      artifact_machine_id: (f.artifact_machine_id || '').trim(),
      parent_version_id: (f.parent_version_id || '').trim(),
      git_branch: (f.git_branch || '').trim(),
      lineage_status: f.lineage_status || 'active',
      is_default: Boolean(f.is_default),
      notes: (f.notes || '').trim(),
    };
    if (isNew) {
      payload.auto_resolve = Boolean(f.auto_resolve);
      await api.createComponent(payload);
    } else {
      await api.updateComponent(ds.submitComp, payload);
    }
    ctx.ui.formDirty = false;
    ctx.ui.compSubpage = null;
    ctx.ui.compDiffCache = {};
    await reloadBootstrap(true);
    renderAll();
    showToast('组件版本与谱系关系已保存', 'success');
    return true;
  }
  if (ds.verifyComp) {
    closeTransientMenus();
    const id = ds.verifyComp;
    ctx.ui.busyKey = `verify:${id}`;
    renderWithPreservation(() => { renderPage(); if (ctx.ui.drawer) renderOverlays(ctx); });
    const res = await api.verifyComponent(id);
    ctx.ui.busyKey = null;
    ctx.ui.compDiffCache = {};
    if (res.version) patchEntityInData('componentVersions', res.version);
    renderWithPreservation(() => { renderPage(); if (ctx.ui.drawer) renderOverlays(ctx); });
    showToast(res.ok ? (res.detail || '校验通过并已同步 Git 谱系') : `校验失败：${res.error || res.detail}`, res.ok ? 'success' : 'error');
    return true;
  }
  if (ds.syncCompLocal) {
    closeTransientMenus();
    const id = ds.syncCompLocal;
    await withBusy(`sync-local:${id}`, async () => {
      const res = await api.syncComponentLocal(id);
      ctx.ui.compDiffCache = {};
      await reloadBootstrap(true);
      showToast(res.ok ? (res.detail || '已同步至本地缓存并更新目录') : (res.error || '同步失败'), res.ok ? 'success' : 'error', 4500);
    });
    renderWithPreservation(() => renderPage());
    return true;
  }
  if (ds.loadBuiltinComps) {
    await withBusy('load-builtin', async () => {
      const res = await api.loadBuiltinComponents();
      ctx.ui.compDiffCache = {};
      await reloadBootstrap(true);
      const found = (res.found || []).length;
      const missing = (res.missing || []).join(', ');
      showToast(
        found > 0
          ? `已自动载入 ${found} 个内置离线组件${missing ? `（未发现：${missing}）` : ''}`
          : `内置目录 ${res.builtinRoot || ''} 暂无组件包，请上传离线归档包`,
        found > 0 ? 'success' : 'warning',
        4500,
      );
    });
    renderWithPreservation(() => renderPage());
    return true;
  }
  if (ds.setDefaultComp) {
    await api.updateComponent(ds.setDefaultComp, { is_default: true });
    await reloadBootstrap(true);
    showToast('已设为默认组件版本', 'success');
    return true;
  }
  if (ds.openInitEvoWs) {
    closeTransientMenus();
    ctx.ui.drawer = null;
    ctx.ui.formDirty = false;
    ctx.ui.compSubpage = initCompSubpage(ctx, 'init-evo-ws', { compId: ds.openInitEvoWs });
    ctx.ui.route = 'components';
    renderAll();
    return true;
  }
  if (ds.submitInitEvoWs) {
    const f = ctx.ui.compSubpage;
    if (!f?.component_version_id || !f?.branch_name?.trim()) { showToast('请填写演化分支简称', 'warning'); return true; }
    ctx.ui.busyKey = 'init-evo-ws';
    renderWithPreservation(() => renderPage());
    const res = await api.initEvolutionWorkspace({
      component_version_id: f.component_version_id,
      branch_name: f.branch_name.trim(),
      machine_id: f.machine_id || '',
      register_component_version: f.register_component_version !== false,
      version_name: (f.version_name || '').trim(),
    });
    ctx.ui.busyKey = null;
    ctx.ui.formDirty = false;
    ctx.ui.compDiffCache = {};
    await reloadBootstrap(true);
    if (ctx.ui.compSubpage?.mode === 'init-evo-ws') {
      ctx.ui.compSubpage.createdResult = res;
    }
    renderWithPreservation(() => renderPage());
    showToast(`Git 演化分叉 ${res.branchName} 已创建并挂载入谱系树`, 'success');
    return true;
  }
  if (ds.openImageForm) {
    ctx.ui.drawer = null;
    ctx.ui.formDirty = false;
    ctx.ui.compTab = 'images';
    ctx.ui.compSubpage = initCompSubpage(ctx, 'image-form', { id: ds.openImageForm });
    ctx.ui.route = 'components';
    renderAll();
    return true;
  }
  if (ds.submitImage) {
    const f = ctx.ui.compSubpage;
    if (!f?.name?.trim() || !f?.image_uri?.trim()) { showToast('请填写镜像别名与完整镜像坐标', 'warning'); return true; }
    const payload = {
      name: f.name.trim(),
      image_uri: f.image_uri.trim(),
      backend: f.backend,
      image_role: f.image_role,
      is_default: Boolean(f.is_default),
      notes: (f.notes || '').trim(),
    };
    if (ds.submitImage === 'new') await api.createImage(payload);
    else await api.updateImage(ds.submitImage, payload);
    ctx.ui.formDirty = false;
    ctx.ui.compSubpage = null;
    await reloadBootstrap(true);
    renderAll();
    showToast('基础镜像配置已保存', 'success');
    return true;
  }
  if (ds.setDefaultImg) {
    await api.updateImage(ds.setDefaultImg, { is_default: true });
    await reloadBootstrap(true);
    showToast('已设为默认基础镜像', 'success');
    return true;
  }
  if (ds.execCheckImages) {
    const mid = ctx.ui.imgCheckMachineId || (ctx.data.machines || []).find((m) => m.auth_status !== 'forbidden')?.id;
    if (!mid) return true;
    ctx.ui.busyKey = 'check-imgs';
    renderWithPreservation(() => renderPage());
    const res = await api.checkImagesOnMachine(mid);
    ctx.ui.busyKey = null;
    ctx.ui.imgCheckResults = res.results || {};
    renderWithPreservation(() => renderPage());
    showToast(`检测完成（节点本地共 ${res.totalLocalImages} 个镜像）`, 'success');
    return true;
  }
  if (ds.openScanImages) {
    ctx.ui.drawer = null;
    ctx.ui.formDirty = false;
    ctx.ui.compTab = 'images';
    ctx.ui.compSubpage = initCompSubpage(ctx, 'image-scan', { machineId: ctx.ui.imgCheckMachineId });
    ctx.ui.route = 'components';
    renderAll();
    return true;
  }
  if (ds.scanImgPickMachine && ctx.ui.compSubpage?.mode === 'image-scan') {
    closeTransientMenus();
    ctx.ui.compSubpage.machine_id = ds.scanImgPickMachine;
    const m = (ctx.data.machines || []).find((x) => x.id === ds.scanImgPickMachine);
    if (m) ctx.ui.compSubpage.backend = m.backend;
    ctx.ui.compSubpage.scanned = false;
    ctx.ui.compSubpage.items = [];
    ctx.ui.compSubpage.selectedUris = [];
    renderWithPreservation(() => renderPage());
    return true;
  }
  if (ds.execScanImages) {
    const mid = ds.execScanImages;
    ctx.ui.busyKey = 'scan-imgs';
    renderWithPreservation(() => renderPage());
    const res = await api.scanImagesOnMachine(mid);
    ctx.ui.busyKey = null;
    if (ctx.ui.compSubpage?.mode === 'image-scan') {
      ctx.ui.compSubpage.scanned = true;
      ctx.ui.compSubpage.items = res.items || [];
      ctx.ui.compSubpage.backend = res.backend || ctx.ui.compSubpage.backend;
      ctx.ui.compSubpage.selectedUris = [];
    }
    renderWithPreservation(() => renderPage());
    showToast(`在 ${res.machineName} 扫描到 ${(res.items || []).length} 个本地 Docker 镜像`, 'success');
    return true;
  }
  if (ds.submitScanImages) {
    const f = ctx.ui.compSubpage;
    const selSet = new Set(f?.selectedUris || []);
    if (!selSet.size) return true;
    const picked = (f.items || []).filter((it) => selSet.has(it.image_uri));
    const res = await api.batchImportImages({
      machine_id: f.machine_id || '',
      backend: f.backend || 'sm120',
      image_role: f.image_role || 'xengine_runtime',
      items: picked,
    });
    ctx.ui.formDirty = false;
    ctx.ui.compSubpage = null;
    await reloadBootstrap(true);
    renderAll();
    showToast(`已批量导入 ${res.imported} 个本地镜像`, 'success');
    return true;
  }
  if (ds.openLoadTar) {
    ctx.ui.drawer = null;
    ctx.ui.formDirty = false;
    ctx.ui.compTab = 'images';
    ctx.ui.compSubpage = initCompSubpage(ctx, 'image-load-tar', { machineId: ctx.ui.imgCheckMachineId });
    ctx.ui.route = 'components';
    renderAll();
    return true;
  }
  if (ds.submitLoadTar) {
    const f = ctx.ui.compSubpage;
    if (!f?.machine_id || !f?.tar_path?.trim()) { showToast('请选择目标算力机并填写镜像归档绝对路径', 'warning'); return true; }
    ctx.ui.busyKey = 'load-tar';
    renderWithPreservation(() => renderPage());
    showToast('正在目标机执行 docker load -i，请稍候…', 'info');
    const res = await api.loadDockerTar({
      machine_id: f.machine_id,
      tar_path: f.tar_path.trim(),
      backend: f.backend || 'sm120',
      image_role: f.image_role || 'xengine_runtime',
      auto_register: Boolean(f.auto_register),
      notes: (f.notes || '').trim(),
    });
    ctx.ui.busyKey = null;
    ctx.ui.formDirty = false;
    ctx.ui.compSubpage = null;
    await reloadBootstrap(true);
    renderAll();
    showToast(`已在 ${res.machineName} 离线加载 ${(res.loaded || []).length} 个镜像，自动登记 ${res.registeredCount} 个`, 'success');
    return true;
  }
  if (ds.openOenvForm) {
    closeTransientMenus();
    ctx.ui.drawer = null;
    ctx.ui.formDirty = false;
    ctx.ui.compTab = 'offline_envs';
    ctx.ui.compSubpage = initCompSubpage(ctx, 'oenv-form', {
      id: ds.openOenvForm,
      kind: ds.oenvKind || 'wheelhouse_archive',
    });
    ctx.ui.route = 'components';
    renderAll();
    return true;
  }
  if (ds.submitOenv) {
    const f = ctx.ui.compSubpage;
    const isNew = ds.submitOenv === 'new';
    if (!f?.name?.trim()) { showToast('请填写离线依赖环境名称', 'warning'); return true; }
    if (isNew && f.env_kind === 'wheelhouse_archive') {
      const fileEl = document.getElementById('oenv-upload-file');
      const file = fileEl?.files?.[0];
      if (!file) { showToast('请选择 Wheelhouse 离线压缩包', 'warning'); return true; }
      ctx.ui.busyKey = 'upload-oenv';
      renderWithPreservation(() => renderPage());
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
      ctx.ui.formDirty = false;
      ctx.ui.compSubpage = null;
      await reloadBootstrap(true);
      renderAll();
      showToast(res.ok ? `Wheelhouse 上传并校验通过：${res.detail}` : `已上传但校验提示：${res.detail}`, res.ok ? 'success' : 'warning');
      return true;
    }
    if (!f.path?.trim()) { showToast('请填写路径或 Docker 镜像坐标', 'warning'); return true; }
    if (f.env_kind === 'prebuilt_python' && !f.machine_id) { showToast('预装 Python 模式必须选择所属算力机', 'warning'); return true; }
    const payload = {
      name: f.name.trim(),
      env_kind: f.env_kind,
      target_component: f.target_component || 'evalith',
      python_version: (f.python_version || '3.12').trim(),
      arch: f.arch || 'linux_x86_64',
      machine_id: f.machine_id || '',
      path: f.path.trim(),
      is_default: Boolean(f.is_default),
      notes: (f.notes || '').trim(),
    };
    if (isNew) {
      payload.auto_verify = true;
      await api.createOfflineEnv(payload);
    } else {
      await api.updateOfflineEnv(ds.submitOenv, payload);
    }
    ctx.ui.formDirty = false;
    ctx.ui.compSubpage = null;
    await reloadBootstrap(true);
    renderAll();
    showToast(isNew ? '离线运行依赖已登记并校验' : '离线运行依赖配置已更新', 'success');
    return true;
  }
  if (ds.verifyOenv) {
    closeTransientMenus();
    const id = ds.verifyOenv;
    ctx.ui.busyKey = `verify-oenv:${id}`;
    renderWithPreservation(() => { renderPage(); if (ctx.ui.drawer) renderOverlays(ctx); });
    const res = await api.verifyOfflineEnv(id);
    ctx.ui.busyKey = null;
    await reloadBootstrap(true);
    renderWithPreservation(() => { renderPage(); if (ctx.ui.drawer) renderOverlays(ctx); });
    showToast(res.detail || (res.ok ? '校验通过' : '校验未通过'), res.ok ? 'success' : 'warning');
    return true;
  }
  if (ds.deployOenv) {
    const id = ds.deployOenv;
    const mid = ctx.ui.envDeployMachineId || (ctx.data.machines || []).find((m) => m.auth_status !== 'forbidden')?.id;
    if (!mid) return true;
    ctx.ui.busyKey = `deploy-oenv:${id}`;
    renderWithPreservation(() => renderPage());
    showToast('正在以 --no-index 零外网模式部署离线运行环境到目标算力机…', 'info');
    const res = await api.deployOfflineEnv(id, mid);
    ctx.ui.busyKey = null;
    await reloadBootstrap(true);
    showToast(res.message || '离线部署完成', 'success');
    return true;
  }
  if (ds.setDefaultOenv) {
    await api.updateOfflineEnv(ds.setDefaultOenv, { is_default: true });
    await reloadBootstrap(true);
    showToast('已设为默认离线运行依赖', 'success');
    return true;
  }
  if (ds.execReadiness) {
    const mid = ds.execReadiness;
    ctx.ui.busyKey = `readiness:${mid}`;
    renderWithPreservation(() => renderPage());
    const res = await api.checkMachineOfflineReadiness(mid);
    ctx.ui.busyKey = null;
    ctx.ui.readinessResults = { ...(ctx.ui.readinessResults || {}), [mid]: res };
    renderWithPreservation(() => renderPage());
    showToast(res.overallReady ? `${res.machineName} 已通过全部离线就绪核验` : `${res.machineName} 巡检完成，存在待补齐项`, res.overallReady ? 'success' : 'warning');
    return true;
  }

  // 7. AI Providers, Models & Role Routing (#ai-models)
  if (ds.aiTab) { closeTransientMenus(); ctx.ui.aiTab = ds.aiTab; renderWithPreservation(() => renderPage()); return true; }
  if (ds.aiProvPill) { closeTransientMenus(); ctx.ui.aiProviderFilter = ds.aiProvPill; renderWithPreservation(() => renderPage()); return true; }
  if (ds.aiClearFilter) { ctx.ui.aiProviderFilter = 'all'; ctx.ui.aiQuery = ''; renderWithPreservation(() => renderPage()); return true; }
  if (ds.closeAiSubpage) {
    guardDirtyNavigation(() => { ctx.ui.formDirty = false; ctx.ui.aiSubpage = null; renderAll(); });
    return true;
  }
  if (ds.openProviderForm) {
    closeTransientMenus();
    ctx.ui.drawer = null;
    ctx.ui.formDirty = false;
    ctx.ui.aiSubpage = initProviderSubpage(ctx, ds.openProviderForm);
    ctx.ui.route = 'ai-models';
    renderAll();
    return true;
  }
  if (ds.openProviderPreset) {
    ctx.ui.drawer = null;
    ctx.ui.formDirty = false;
    ctx.ui.aiSubpage = initProviderSubpage(ctx, 'new', ds.openProviderPreset);
    ctx.ui.route = 'ai-models';
    renderAll();
    return true;
  }
  if (ds.applyProviderPreset && ctx.ui.aiSubpage?.mode === 'provider-form') {
    const pr = (ctx.data.providerPresets || []).find((p) => p.key === ds.applyProviderPreset);
    if (pr) {
      ctx.ui.aiSubpage.presetKey = pr.key;
      ctx.ui.aiSubpage.name = pr.name;
      ctx.ui.aiSubpage.provider_type = pr.provider_type;
      ctx.ui.aiSubpage.base_url = pr.base_url;
      ctx.ui.aiSubpage.timeout_s = pr.timeout_s || 30;
      ctx.ui.aiSubpage.notes = pr.notes || '';
      ctx.ui.aiSubpage.key_hint = pr.key_hint || 'sk-...';
      ctx.ui.formDirty = true;
      renderWithPreservation(() => renderPage());
    }
    return true;
  }
  if (ds.submitProvider) {
    const f = ctx.ui.aiSubpage;
    if (!f?.name?.trim() || !f?.base_url?.trim()) { showToast('请填写服务商名称与 Base URL', 'warning'); return true; }
    const isNew = ds.submitProvider === 'new';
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
    else await api.updateProvider(ds.submitProvider, payload);
    ctx.ui.formDirty = false;
    ctx.ui.aiSubpage = null;
    ctx.ui.aiTab = 'providers';
    await reloadBootstrap(true);
    renderAll();
    showToast('AI 服务商配置已保存', 'success');
    return true;
  }
  if (ds.testProvider) {
    closeTransientMenus();
    const id = ds.testProvider;
    ctx.ui.busyKey = `test-prov:${id}`;
    renderWithPreservation(() => renderPage());
    const res = await api.testProvider(id);
    ctx.ui.busyKey = null;
    await reloadBootstrap(true);
    showToast(res.message, res.ok ? 'success' : 'error');
    return true;
  }
  if (ds.openDiscoverModels || ds.reloadDiscoverModels) {
    closeTransientMenus();
    ctx.ui.formDirty = false;
    await openDiscoverModelsSubpage(ds.openDiscoverModels || ds.reloadDiscoverModels);
    return true;
  }
  if (ds.discoverSelectAll && ctx.ui.aiSubpage?.mode === 'discover-models') {
    const q = (ctx.ui.aiSubpage.query || '').toLowerCase();
    const matching = (ctx.ui.aiSubpage.models || []).filter((m) => (
      !m.alreadyImported && (!q || `${m.model_id} ${m.display_name} ${m.owned_by || ''}`.toLowerCase().includes(q))
    ));
    const set = new Set(ctx.ui.aiSubpage.selectedIds || []);
    matching.forEach((m) => set.add(m.model_id));
    ctx.ui.aiSubpage.selectedIds = Array.from(set);
    renderWithPreservation(() => renderPage());
    return true;
  }
  if (ds.discoverClear && ctx.ui.aiSubpage?.mode === 'discover-models') {
    ctx.ui.aiSubpage.selectedIds = [];
    renderWithPreservation(() => renderPage());
    return true;
  }
  if (ds.submitImportModels && ctx.ui.aiSubpage?.mode === 'discover-models') {
    const pid = ds.submitImportModels;
    const selSet = new Set(ctx.ui.aiSubpage.selectedIds || []);
    const toImport = (ctx.ui.aiSubpage.models || []).filter((m) => selSet.has(m.model_id));
    if (!toImport.length) { showToast('请先勾选至少一个要导入的模型', 'warning'); return true; }
    const res = await api.importProviderModels(pid, toImport);
    ctx.ui.formDirty = false;
    ctx.ui.aiSubpage = null;
    ctx.ui.aiTab = 'models';
    await reloadBootstrap(true);
    renderAll();
    showToast(`已导入 ${res.importedCount} 个 AI 模型${res.skippedCount ? `（跳过重复 ${res.skippedCount} 个）` : ''}`, 'success');
    return true;
  }
  if (ds.openAimodelForm) {
    ctx.ui.drawer = null;
    ctx.ui.formDirty = false;
    ctx.ui.aiSubpage = initAiModelSubpage(ctx, ds.openAimodelForm);
    ctx.ui.route = 'ai-models';
    renderAll();
    return true;
  }
  if (ds.submitAimodel) {
    const f = ctx.ui.aiSubpage;
    if (!f?.provider_id || !f?.model_id?.trim() || !f?.display_name?.trim()) {
      showToast('请完整填写服务商、Model ID 与展示名称', 'warning');
      return true;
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
    if (ds.submitAimodel === 'new') await api.createAiModel(payload);
    else await api.updateAiModel(ds.submitAimodel, payload);
    ctx.ui.formDirty = false;
    ctx.ui.aiSubpage = null;
    ctx.ui.aiTab = 'models';
    await reloadBootstrap(true);
    renderAll();
    showToast('AI 模型配置已保存', 'success');
    return true;
  }
  if (ds.toggleAimodel) {
    const m = (ctx.data.aiModels || []).find((x) => x.id === ds.toggleAimodel);
    if (m) {
      await api.updateAiModel(m.id, { enabled: !m.enabled });
      await reloadBootstrap(true);
    }
    return true;
  }
  if (ds.testAimodel) {
    const id = ds.testAimodel;
    ctx.ui.busyKey = `test-model:${id}`;
    renderWithPreservation(() => renderPage());
    const res = await api.testAiModel(id);
    ctx.ui.busyKey = null;
    await reloadBootstrap(true);
    showToast(res.message, res.ok ? 'success' : 'error');
    return true;
  }
  if (ds.testAllAimodels) {
    ctx.ui.busyKey = 'test-all-models';
    renderWithPreservation(() => renderPage());
    const res = await api.testAllAiModels();
    ctx.ui.busyKey = null;
    await reloadBootstrap(true);
    showToast(`批量测通完成：通过 ${res.passed} / ${res.total}，失败 ${res.failed}`, res.failed ? 'warning' : 'success');
    return true;
  }
  if (ds.rolePickPrimary !== undefined) {
    closeTransientMenus();
    const [rk, mid] = ds.rolePickPrimary.split('|');
    const role = (ctx.data.roleBindings || []).find((r) => r.role_key === rk) || {};
    await api.updateRoleBinding(rk, {
      primary_model_id: mid || null,
      fallback_model_id: role.fallback_model_id || null,
      runtime_config: role.runtime_config,
    });
    await reloadBootstrap(true);
    showToast('已更新角色默认主模型绑定', 'success');
    return true;
  }
  if (ds.rolePickFallback !== undefined) {
    closeTransientMenus();
    const [rk, mid] = ds.rolePickFallback.split('|');
    const role = (ctx.data.roleBindings || []).find((r) => r.role_key === rk) || {};
    await api.updateRoleBinding(rk, {
      primary_model_id: role.primary_model_id || null,
      fallback_model_id: mid || null,
      runtime_config: role.runtime_config,
    });
    await reloadBootstrap(true);
    showToast('已更新角色备用回退模型绑定', 'success');
    return true;
  }
  if (ds.rolePickCfg) {
    const [rk, k, v] = ds.rolePickCfg.split('|');
    const role = (ctx.data.roleBindings || []).find((r) => r.role_key === rk) || {};
    const val = (k === 'max_context_tokens' || k === 'max_steps') ? Number(v) : v;
    await api.updateRoleBinding(rk, {
      primary_model_id: role.primary_model_id || null,
      fallback_model_id: role.fallback_model_id || null,
      runtime_config: { ...(role.runtime_config || {}), [k]: val },
    });
    await reloadBootstrap(true);
    showToast('已保存角色默认运行参数', 'success');
    return true;
  }
  if (ds.resetRoleBinding) {
    const rk = ds.resetRoleBinding;
    await api.resetRoleBinding(rk);
    await reloadBootstrap(true);
    showToast(`已将角色 ${rk} 恢复为系统内置默认配置`, 'info');
    return true;
  }

  // 8. Optimization Projects, Tasks, Workspace, Sandboxes & Suites (#tasks)
  if (ds.taskView) {
    const nextView = ds.taskView;
    const proceed = () => {
      ctx.ui.formDirty = false;
      closeTransientMenus();
      if (ctx.ui.taskView === 'task-detail' && nextView !== 'task-detail') stopDay0EventStream();
      if (ctx.ui.taskView === 'campaign-form' && nextView !== 'campaign-form') ctx.ui.campaignForm = null;
      ctx.ui.taskView = nextView;
      if (nextView === 'create' && !ctx.ui.taskForm) ctx.ui.taskForm = initTaskForm(ctx);
      renderAll();
    };
    if (isFormSubpageActive() && !TASK_SUBPAGE_VIEWS.has(nextView)) guardDirtyNavigation(proceed);
    else proceed();
    return true;
  }
  if (ds.tfTab) { ctx.ui.taskFilter = ds.tfTab; renderWithPreservation(() => renderPage()); return true; }
  if (ds.selectCampaign) {
    closeTransientMenus();
    ctx.ui.activeCampaignId = ds.selectCampaign;
    ctx.ui.taskView = 'campaigns';
    renderWithPreservation(() => renderPage());
    return true;
  }
  if (ds.campaignTab) { ctx.ui.campaignTab = ds.campaignTab; renderWithPreservation(() => renderPage()); return true; }
  if (ds.openCampaignForm) {
    closeTransientMenus();
    ctx.ui.drawer = null;
    ctx.ui.formDirty = false;
    ctx.ui.campaignForm = initCampaignForm(ctx, ds.openCampaignForm, ds.campaignTrigger || 'initial_onboarding');
    ctx.ui.taskView = 'campaign-form';
    ctx.ui.route = 'tasks';
    renderAll();
    return true;
  }
  if (ds.probeStorage) {
    const id = ds.probeStorage;
    ctx.ui.busyKey = `probe-storage:${id}`;
    renderWithPreservation(() => renderPage());
    const checkPath = ctx.ui.campaignForm?.external_cache_path || '';
    const res = await api.probeMachineStorage(id, checkPath);
    ctx.ui.busyKey = null;
    if (res.ok && res.storage) {
      ctx.ui.storageProbes = { ...(ctx.ui.storageProbes || {}), [id]: res.storage };
      showToast(`存储检测完成：可用内存 ${res.storage.memAvailableGiB ?? '—'} GiB，挂载点 ${(res.storage.mounts || []).length} 个`, 'success');
    } else {
      showToast(`存储检测失败：${res.error || '无法连接目标机'}`, 'error');
    }
    renderWithPreservation(() => renderPage());
    return true;
  }
  if (ds.toggleOffload && ctx.ui.campaignForm) {
    const tier = ds.toggleOffload;
    const oc = ctx.ui.campaignForm.offload_config;
    if (oc && oc[tier]) {
      oc[tier].enabled = !oc[tier].enabled;
      ctx.ui.formDirty = true;
      const mid = ctx.ui.campaignForm.machine_id;
      if (oc[tier].enabled && mid && !(ctx.ui.storageProbes || {})[mid]) {
        ctx.ui.busyKey = `probe-storage:${mid}`;
        renderWithPreservation(() => renderPage());
        api.probeMachineStorage(mid, '').then((res) => {
          ctx.ui.busyKey = null;
          if (res.ok && res.storage) {
            ctx.ui.storageProbes = { ...(ctx.ui.storageProbes || {}), [mid]: res.storage };
          }
          renderWithPreservation(() => renderPage());
        }).catch(() => { ctx.ui.busyKey = null; renderWithPreservation(() => renderPage()); });
        return true;
      }
      renderWithPreservation(() => renderPage());
    }
    return true;
  }
  if (ds.setOffloadVal && ctx.ui.campaignForm) {
    const [tier, field, ...rest] = ds.setOffloadVal.split(':');
    const val = rest.join(':');
    const oc = ctx.ui.campaignForm.offload_config;
    if (oc && oc[tier]) {
      oc[tier][field] = (field === 'quota_gb' || field === 'bw_gbps') ? Number(val) : val;
      ctx.ui.formDirty = true;
      renderWithPreservation(() => renderPage());
    }
    return true;
  }
  if (ds.pickTierMount && ctx.ui.campaignForm) {
    const firstColon = ds.pickTierMount.indexOf(':');
    const lastColon = ds.pickTierMount.lastIndexOf(':');
    const tier = ds.pickTierMount.slice(0, firstColon);
    const mp = ds.pickTierMount.slice(firstColon + 1, lastColon);
    const safeGb = Math.floor(Number(ds.pickTierMount.slice(lastColon + 1)) || 0);
    const oc = ctx.ui.campaignForm.offload_config;
    if (oc && oc[tier]) {
      oc[tier].path = mp === '/' ? '/data/xforge-kvcache' : `${mp.replace(/\/$/, '')}/xforge-kvcache`;
      if (safeGb > 0 && (!oc[tier].quota_gb || Number(oc[tier].quota_gb) > safeGb)) {
        oc[tier].quota_gb = Math.min(safeGb, 512);
      }
      ctx.ui.formDirty = true;
      renderWithPreservation(() => renderPage());
    }
    return true;
  }
  if (ds.pickSizingTier && ctx.ui.campaignForm) {
    ctx.ui.campaignForm.sizingTier = ds.pickSizingTier;
    renderWithPreservation(() => renderPage());
    return true;
  }
  if (ds.pickSizing && ctx.ui.campaignForm?.sizing_config) {
    const idx = ds.pickSizing.indexOf(':');
    const field = ds.pickSizing.slice(0, idx);
    const raw = ds.pickSizing.slice(idx + 1);
    const boolFields = new Set(['multi_node', 'enable_speculative']);
    const numFields = new Set(['avg_input_tokens', 'max_input_tokens', 'avg_output_tokens', 'max_output_tokens', 'target_qps', 'prefix_cache_hit_rate', 'tp_size', 'pp_size', 'dp_size', 'ep_size', 'cp_size', 'kv_block_size', 'network_bw_gbps', 'kv_transfer_concurrency', 'max_num_batched_tokens']);
    const parsed = boolFields.has(field) ? (raw === 'true') : (numFields.has(field) ? Number(raw) : raw);
    ctx.ui.campaignForm.sizing_config[field] = ctx.ui.campaignForm.sizing_config[field] === parsed ? null : parsed;
    ctx.ui.formDirty = true;
    renderWithPreservation(() => renderPage());
    return true;
  }
  if (ds.toggleSizing && ctx.ui.campaignForm?.sizing_config) {
    const k = ds.toggleSizing;
    const cur = ctx.ui.campaignForm.sizing_config[k];
    ctx.ui.campaignForm.sizing_config[k] = cur === null || cur === undefined ? true : (cur === true ? false : null);
    ctx.ui.formDirty = true;
    renderWithPreservation(() => renderPage());
    return true;
  }
  if (ds.pickSubform) {
    closeTransientMenus();
    const parts = ds.pickSubform.split(':');
    const formKey = parts[0];
    const field = parts[1];
    const val = parts.slice(2).join(':');
    const target = formKey === 'campaign'
      ? ctx.ui.campaignForm
      : formKey === 'competitor'
        ? ctx.ui.competitorForm
        : ctx.ui.roundForm;
    if (target) {
      ctx.ui.formDirty = true;
      const numericFields = new Set(['target_gpu_count', 'target_context_len', 'target_concurrency', 'context_len', 'concurrency', 'external_cache_gb']);
      const optionalToggleFields = new Set(['target_gpu_count', 'parallel_strategy', 'target_context_len', 'target_concurrency', 'kv_cache_dtype']);
      const parsed = numericFields.has(field) ? Number(val) : val;
      if (formKey === 'campaign' && optionalToggleFields.has(field) && target[field] === parsed) {
        target[field] = null;
      } else if (formKey === 'round' && field === 'ladder_level' && target[field] === parsed) {
        target[field] = '';
      } else {
        target[field] = parsed;
      }
      if (formKey === 'campaign' && field === 'machine_id') {
        const mw = (ctx.data.weights || []).filter((w) => w.machine_id === val);
        if (mw.length === 0) {
          target.weight_id = '';
        } else if (!mw.some((w) => w.id === target.weight_id)) {
          target.weight_id = mw[0].id;
          if (target.editId === 'new') target.name = `${mw[0].name} 性能优化`;
        }
      }
      if (formKey === 'campaign' && field === 'weight_id' && target.editId === 'new') {
        const w = (ctx.data.weights || []).find((x) => x.id === val);
        if (w) target.name = `${w.name} 性能优化`;
      }
      renderWithPreservation(() => renderPage());
    }
    return true;
  }
  if (ds.submitCampaign) {
    const f = ctx.ui.campaignForm;
    if (!f?.name?.trim() || !f?.machine_id || !f?.weight_id) { showToast('请填写项目名称、算力机器与模型权重', 'warning'); return true; }
    const selM = (ctx.data.machines || []).find((m) => m.id === f.machine_id);
    const selW = (ctx.data.weights || []).find((w) => w.id === f.weight_id && w.machine_id === f.machine_id);
    if (!selW) { showToast('所选模型权重不属于目标算力机器，请重新选择或先登记本地权重', 'error'); return true; }
    const totalGpus = (selM?.last_probe?.gpus || []).length;
    if (totalGpus > 0 && f.target_gpu_count != null && f.target_gpu_count !== '' && Number(f.target_gpu_count) > totalGpus) {
      showToast(`部署卡数 (${f.target_gpu_count}) 超出机器 ${selM.name} 物理总卡数 (${totalGpus} 卡)`, 'error');
      return true;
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
    if (oc.cpu_ram?.enabled && st?.memAvailableGiB != null && Number(oc.cpu_ram.quota_gb || 0) > Math.max(0, st.memAvailableGiB - 16)) {
      showToast(`DRAM 配额 (${oc.cpu_ram.quota_gb} GB) 超出可用内存扣除 16 GiB 系统保底上限，已阻断防止 OOM`, 'error');
      return true;
    }
    if (oc.local_disk?.enabled && Number(oc.local_disk.quota_gb || 0) > 0) {
      const dm = findMount(oc.local_disk.path);
      if (dm && Number(oc.local_disk.quota_gb) > dm.availGiB * 0.95) {
        showToast(`本地磁盘配额超出分区 ${dm.mountpoint} 剩余空间 95% 硬上限，已阻断`, 'error');
        return true;
      }
    }
    if (oc.shared_storage?.enabled && Number(oc.shared_storage.quota_gb || 0) > 0) {
      const sm = findMount(oc.shared_storage.path);
      if (sm && Number(oc.shared_storage.quota_gb) > sm.availGiB * 0.95) {
        showToast(`共享存储配额超出挂载点 ${sm.mountpoint} 剩余空间 95% 硬上限，已阻断`, 'error');
        return true;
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
      : (cleanOffload.cpu_ram.enabled && cleanOffload.local_disk.enabled
        ? 'dram_nvme'
        : (cleanOffload.local_disk.enabled
          ? 'local_disk'
          : (cleanOffload.cpu_ram.enabled ? 'cpu_ram' : 'none')));
    const primaryExtPath = cleanOffload.shared_storage.enabled
      ? cleanOffload.shared_storage.path
      : (cleanOffload.local_disk.enabled ? cleanOffload.local_disk.path : '');

    const explicitGpuCount = numOrNull(f.target_gpu_count);
    const resolvedGpuCount = (ds.submitCampaign === 'new' && explicitGpuCount == null)
      ? (computeLiveSizing(selM, selW, f, st).recommendation?.recGpu || 1)
      : explicitGpuCount;

    const payload = {
      name: f.name.trim(),
      trigger_source: f.trigger_source || 'initial_onboarding',
      machine_id: f.machine_id,
      weight_id: f.weight_id,
      base_image_id: f.base_image_id || '',
      xengine_version_id: f.xengine_version_id || '',
      evalith_version_id: f.evalith_version_id || '',
      evolith_version_id: f.evolith_version_id || '',
      default_suite_id: f.default_suite_id || '',
      target_gpu_count: resolvedGpuCount,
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
    if (ds.submitCampaign === 'new') {
      payload.initial_report_title = (f.initial_report_title || '').trim();
      payload.initial_report_engine = (f.initial_report_engine || '').trim();
      payload.initial_report_raw_text = (f.initial_report_raw_text || '').trim();
      saved = await api.createCampaign(payload);
    } else {
      saved = await api.updateCampaign(ds.submitCampaign, payload);
    }
    ctx.ui.formDirty = false;
    ctx.ui.campaignForm = null;
    ctx.ui.activeCampaignId = saved.id;
    ctx.ui.taskView = 'campaigns';
    await reloadBootstrap(true);
    renderAll();
    showToast('优化项目与 Roofline 物理极限已更新', 'success');
    return true;
  }
  if (ds.openCompetitorForm) {
    closeTransientMenus();
    ctx.ui.formDirty = false;
    ctx.ui.competitorForm = initCompetitorForm(ds.openCompetitorForm);
    ctx.ui.taskView = 'competitor-form';
    ctx.ui.route = 'tasks';
    renderAll();
    return true;
  }
  if (ds.editCompetitor) {
    const [cid, compId] = ds.editCompetitor.split(':');
    const camp = (ctx.data.campaigns || []).find((c) => c.id === cid);
    const cb = (camp?.competitor_baselines || []).find((x) => x.id === compId);
    if (cb) {
      ctx.ui.formDirty = false;
      ctx.ui.competitorForm = {
        campaignId: cid,
        compId,
        source_type: cb.source || cb.source_type || 'tester_report',
        title: cb.label || cb.title || '',
        engine: cb.engine || '',
        ttft_ms: cb.ttft_ms ?? '',
        tpot_ms: cb.tpot_ms ?? '',
        throughput_tps: cb.throughput_tps ?? '',
        context_len: cb.context_len ?? '',
        concurrency: cb.concurrency ?? '',
        notes: cb.notes || '',
        raw_text: cb.raw_text || '',
      };
      ctx.ui.taskView = 'competitor-form';
      renderAll();
    }
    return true;
  }
  if (ds.parseTesterReport) {
    const f = ctx.ui.competitorForm;
    if (!f?.raw_text?.trim()) { showToast('请先粘贴原始测试报告内容', 'warning'); return true; }
    const res = await api.parseTesterReport(f.raw_text);
    const p = res.parsed || {};
    if (p.engine) f.engine = p.engine;
    if (p.ttft_ms != null) f.ttft_ms = p.ttft_ms;
    if (p.tpot_ms != null) f.tpot_ms = p.tpot_ms;
    if (p.throughput_tps != null) f.throughput_tps = p.throughput_tps;
    if (p.context_len != null) f.context_len = p.context_len;
    if (p.concurrency != null) f.concurrency = p.concurrency;
    renderWithPreservation(() => renderPage());
    showToast(Object.keys(p).length ? `已自动提取 ${Object.keys(p).length} 项对标指标` : '未识别到数值字段，请手动录入', Object.keys(p).length ? 'success' : 'info');
    return true;
  }
  if (ds.submitCompetitor) {
    const f = ctx.ui.competitorForm;
    if (!f?.title?.trim()) { showToast('请填写报告标题', 'warning'); return true; }
    const numOrNull = (v) => (v === '' || v === null || v === undefined ? null : Number(v));
    const payload = {
      source_type: f.source_type || 'tester_report',
      title: f.title.trim(),
      engine: (f.engine || '外部引擎').trim(),
      ttft_ms: numOrNull(f.ttft_ms),
      tpot_ms: numOrNull(f.tpot_ms),
      throughput_tps: numOrNull(f.throughput_tps),
      context_len: numOrNull(f.context_len),
      concurrency: numOrNull(f.concurrency),
      notes: (f.notes || '').trim(),
      raw_text: (f.raw_text || '').trim(),
    };
    if (f.compId) await api.updateCampaignCompetitor(ds.submitCompetitor, f.compId, payload);
    else await api.addCampaignCompetitor(ds.submitCompetitor, payload);
    ctx.ui.formDirty = false;
    ctx.ui.competitorForm = null;
    ctx.ui.taskView = 'campaigns';
    ctx.ui.campaignTab = 'benchmarks';
    await reloadBootstrap(true);
    renderAll();
    showToast(f.compId ? '已更新对标测试报告' : '已添加到项目对标标尺', 'success');
    return true;
  }
  if (ds.openRoundForm) {
    closeTransientMenus();
    ctx.ui.formDirty = false;
    ctx.ui.roundForm = initRoundForm(ctx, ds.openRoundForm);
    ctx.ui.activeCampaignId = ds.openRoundForm;
    ctx.ui.taskView = 'round-form';
    ctx.ui.route = 'tasks';
    renderAll();
    return true;
  }
  if (ds.clearRoundLadder && ctx.ui.roundForm) {
    ctx.ui.roundForm.ladder_level = '';
    ctx.ui.formDirty = true;
    renderWithPreservation(() => renderPage());
    return true;
  }
  if (ds.editRound) {
    closeTransientMenus();
    const [cid, rid] = ds.editRound.split(':');
    const camp = (ctx.data.campaigns || []).find((c) => c.id === cid);
    const rd = (camp?.rounds || []).find((x) => x.id === rid);
    if (rd) {
      ctx.ui.formDirty = false;
      ctx.ui.roundForm = {
        campaignId: cid,
        roundId: rid,
        nextNo: rd.round_no,
        ladder_level: rd.ladder_level ?? '',
        title: rd.title || '',
        hypothesis: rd.hypothesis || '',
        git_branch: rd.git_branch || '',
        git_commit: rd.git_commit || '',
      };
      ctx.ui.taskView = 'round-form';
      renderAll();
    }
    return true;
  }
  if (ds.submitRound) {
    const f = ctx.ui.roundForm;
    if (!f?.title?.trim()) { showToast('请填写本轮工程主题', 'warning'); return true; }
    const thenLaunch = ds.roundThenLaunch === '1';
    const lvl = (f.ladder_level || '').trim();
    const typeMap = { Baseline: 'onboarding_baseline', L1: 'l1_config', L2: 'l2_cache_storage', L3: 'l3_kernel_runtime', L4: 'l4_algorithm', Day0: 'day0_bringup' };
    const payload = {
      round_type: lvl ? (typeMap[lvl] || 'general') : 'general',
      ladder_level: lvl,
      title: f.title.trim(),
      hypothesis: (f.hypothesis || '').trim(),
      git_branch: (f.git_branch || '').trim(),
      git_commit: (f.git_commit || '').trim(),
    };
    let savedRound = null;
    if (f.roundId) savedRound = await api.updateCampaignRound(ds.submitRound, f.roundId, payload);
    else savedRound = await api.createCampaignRound(ds.submitRound, payload);
    ctx.ui.formDirty = false;
    ctx.ui.roundForm = null;
    await reloadBootstrap(true);
    if (thenLaunch && savedRound?.id) {
      ctx.ui.taskForm = initTaskForm(ctx, {
        campaign_id: ds.submitRound,
        round_id: savedRound.id,
        task_mode: payload.round_type === 'onboarding_baseline' ? 'onboarding_baseline' : 'iteration_smoke',
      });
      ctx.ui.taskView = 'create';
      ctx.ui.route = 'tasks';
      renderAll();
      showToast(`已创建第 ${savedRound.round_no || ''} 轮，请确认本轮执行方式后启动`, 'success');
    } else {
      ctx.ui.taskView = 'campaigns';
      ctx.ui.campaignTab = 'rounds';
      renderAll();
      showToast(f.roundId ? '已更新迭代轮次' : '已开启新一轮迭代记录', 'success');
    }
    return true;
  }
  // Dead-End / Rollback Reason <= 3 field Modal (U3.3: Action Left, Cancel Right)
  if (ds.markDeadEnd) {
    closeTransientMenus();
    const [cid, rid] = ds.markDeadEnd.split(':');
    ctx.ui.deadEndDraft = '';
    ctx.ui.modal = {
      size: 'md',
      title: '标记本轮无效方案并归档回滚原因',
      bodyHtml: `
        <div class="field-group" style="margin:0;">
          <label class="field-label">无效方案或性能退化原因（将作为结构化负样本注入后续 Agent 迭代）*</label>
          <textarea class="textarea-field" rows="4" placeholder="例如：将 KV Cache 量化至 INT4 后在 32K Needle 门控出现精度下降（3/4 未通过），已回滚该提交。" data-focus-key="modal:deadEnd" data-dead-end-field="1"></textarea>
        </div>
      `,
      footerHtml: `
        <button type="button" class="btn btn-danger" data-submit-dead-end="${escapeHtml(cid)}:${escapeHtml(rid)}">确认标记并归档回滚</button>
        <button type="button" class="btn" data-close-overlay="modal">取消</button>
      `,
    };
    renderWithPreservation(() => renderOverlays(ctx));
    return true;
  }
  if (ds.submitDeadEnd) {
    const [cid, rid] = ds.submitDeadEnd.split(':');
    const reason = (ctx.ui.deadEndDraft || '未通过门控或出现性能退化，已回滚').trim();
    await api.updateCampaignRound(cid, rid, {
      decision: 'reverted_dead_end',
      dead_end_reason: reason,
    });
    ctx.ui.deadEndDraft = '';
    ctx.ui.modal = null;
    await reloadBootstrap(true);
    renderAll();
    showToast('已归档至无效方案与回滚记录', 'success');
    return true;
  }
  if (ds.launchCampaignTask) {
    const cid = ds.launchCampaignTask;
    const mode = ds.launchMode || 'onboarding_baseline';
    const rid = ds.launchRound || '';
    ctx.ui.formDirty = false;
    ctx.ui.taskForm = initTaskForm(ctx, { campaign_id: cid, round_id: rid, task_mode: mode });
    ctx.ui.taskView = 'create';
    ctx.ui.route = 'tasks';
    renderAll();
    return true;
  }
  if (ds.openTaskForm) {
    ctx.ui.formDirty = false;
    ctx.ui.taskForm = initTaskForm(ctx);
    ctx.ui.taskView = 'create';
    ctx.ui.route = 'tasks';
    renderAll();
    return true;
  }
  if (ds.closeTaskCreate) {
    guardDirtyNavigation(() => {
      ctx.ui.formDirty = false;
      ctx.ui.taskView = 'campaigns';
      renderAll();
    });
    return true;
  }
  if (ds.selectTaskMode) {
    const f = ctx.ui.taskForm || initTaskForm(ctx);
    ctx.ui.taskForm = f;
    const modeId = ds.selectTaskMode;
    const mc = MODE_CARDS.find((c) => c.id === modeId);
    f.task_mode = modeId;
    if (mc) {
      f.keep_sandbox_for_review = mc.defaultKeepSandbox;
      if (modeId === 'onboarding_baseline') f.enable_coding_agent = false;
      else if (modeId === 'iteration_smoke' && f.round_id) f.enable_coding_agent = true;
      if (!f.nameTouched) {
        const w = (ctx.data.weights || []).find((x) => x.id === f.weight_id);
        f.name = w ? `${w.name} · ${mc.defaultNameSuffix}` : `新建${mc.defaultNameSuffix}任务`;
      }
    }
    ctx.ui.formDirty = true;
    renderWithPreservation(() => renderPage());
    return true;
  }
  if (ds.pickTask !== undefined) {
    closeTransientMenus();
    const idx = ds.pickTask.indexOf(':');
    const field = ds.pickTask.slice(0, idx);
    const val = ds.pickTask.slice(idx + 1);
    ctx.ui.formDirty = true;
    if (field === 'campaign_id') {
      ctx.ui.taskForm = initTaskForm(ctx, { campaign_id: val, task_mode: ctx.ui.taskForm?.task_mode || 'onboarding_baseline' });
      renderWithPreservation(() => renderPage());
      return true;
    }
    const f = ctx.ui.taskForm || initTaskForm(ctx);
    ctx.ui.taskForm = f;
    const numFields = new Set(['max_model_len', 'max_seqs']);
    const boolFields = new Set(['enable_coding_agent']);
    const parsed = boolFields.has(field) ? (val === 'true') : (numFields.has(field) ? Number(val) : val);
    f[field] = numFields.has(field) && f[field] === parsed ? null : parsed;
    if (field === 'round_id') {
      const c = (ctx.data.campaigns || []).find((x) => x.id === f.campaign_id);
      const rd = c ? (c.rounds || []).find((r) => r.id === val) : null;
      f.round_title = rd?.title || '';
      f.round_hypothesis = rd?.hypothesis || '';
      f.round_ladder_level = rd?.ladder_level || '';
    }
    if (field === 'machine_id') {
      const mw = (ctx.data.weights || []).filter((w) => w.machine_id === val);
      f.weight_id = mw.length ? (mw.some((w) => w.id === f.weight_id) ? f.weight_id : mw[0].id) : '';
      if (f.sandbox_id) {
        const curSbx = (ctx.data.sandboxes || []).find((s) => s.id === f.sandbox_id);
        if (!curSbx || curSbx.machine_id !== val || (f.weight_id && curSbx.weight_id !== f.weight_id)) {
          f.sandbox_id = '';
        }
      }
      const m = (ctx.data.machines || []).find((x) => x.id === val);
      const freeGpu = (m?.last_probe?.gpus || []).find((g) => (g.memUsedMiB || 0) < 4096);
      if (freeGpu) f.gpu_indices = String(freeGpu.index);
    }
    if (field === 'weight_id') {
      const w = (ctx.data.weights || []).find((x) => x.id === val);
      if (!f.nameTouched) {
        const mc = MODE_CARDS.find((c) => c.id === f.task_mode);
        if (w && mc) f.name = `${w.name} · ${mc.defaultNameSuffix}`;
      }
      if (f.sandbox_id) {
        const curSbx = (ctx.data.sandboxes || []).find((s) => s.id === f.sandbox_id);
        if (!curSbx || (val && curSbx.weight_id !== val)) f.sandbox_id = '';
      }
      if (!f.campaign_id && f.baseline_receipt_id && w?.name) {
        const curBase = (ctx.data.receipts || []).find((r) => r.id === f.baseline_receipt_id);
        if (curBase && curBase.model !== w.name) {
          f.baseline_receipt_id = (ctx.data.receipts || []).find((r) => r.isAgentBaseline && r.model === w.name)?.id || '';
        }
      }
    }
    renderWithPreservation(() => renderPage());
    return true;
  }
  if (ds.toggleNegRef) {
    const f = ctx.ui.taskForm || initTaskForm(ctx);
    ctx.ui.taskForm = f;
    const rid = String(ds.toggleNegRef);
    const cur = Array.isArray(f.negative_reference_round_ids) ? [...f.negative_reference_round_ids] : [];
    f.negative_reference_round_ids = cur.includes(rid) ? cur.filter((x) => x !== rid) : [...cur, rid];
    ctx.ui.formDirty = true;
    renderWithPreservation(() => renderPage());
    return true;
  }
  if (ds.resetNegRefs) {
    const f = ctx.ui.taskForm || initTaskForm(ctx);
    ctx.ui.taskForm = f;
    const camp = (ctx.data.campaigns || []).find((c) => c.id === f.campaign_id);
    f.negative_reference_round_ids = camp
      ? (camp.rounds || []).filter((r) => r.decision === 'reverted_dead_end' || (r.decision === 'rejected' && (Boolean(r.receipt_id) || Boolean((r.dead_end_reason || '').trim())))).map((r) => r.id)
      : [];
    ctx.ui.formDirty = true;
    renderWithPreservation(() => renderPage());
    return true;
  }
  if (ds.toggleTaskGpu !== undefined) {
    const f = ctx.ui.taskForm || initTaskForm(ctx);
    ctx.ui.taskForm = f;
    const idx = String(ds.toggleTaskGpu);
    const list = (f.gpu_indices || '').split(',').map((s) => s.trim()).filter(Boolean);
    const next = list.includes(idx) ? list.filter((x) => x !== idx) : [...list, idx];
    next.sort((a, b) => Number(a) - Number(b));
    f.gpu_indices = next.length ? next.join(',') : idx;
    ctx.ui.formDirty = true;
    renderWithPreservation(() => renderPage());
    return true;
  }
  if (ds.submitTask) {
    const f = ctx.ui.taskForm;
    if (!f?.name?.trim() || !f?.machine_id || !f?.weight_id) { showToast('请完整填写任务名称、目标算力机与模型权重', 'warning'); return true; }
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
      sizing_config: f.sizing_config || {},
      launch_config: {
        max_model_len: Number(f.max_model_len) || 32768,
        max_seqs: Number(f.max_seqs) || 16,
        kv_cache_dtype: f.kv_cache_dtype || 'auto',
        external_cache_type: f.external_cache_type || 'none',
        external_cache_path: (f.external_cache_path || '').trim(),
        sizing_config: f.sizing_config || {},
        auto_stop_hours: Number(f.auto_stop_hours) || 4,
        extra_args: (f.extra_args || '').trim(),
        enable_coding_agent: Boolean(f.enable_coding_agent && f.task_mode !== 'onboarding_baseline' && !f.only_preflight),
        agent_instruction: (f.agent_instruction || '').trim(),
        ...(f.enable_coding_agent && f.campaign_id && Array.isArray(f.negative_reference_round_ids)
          ? { negative_reference_round_ids: f.negative_reference_round_ids }
          : {}),
      },
    });
    ctx.ui.formDirty = false;
    ctx.ui.taskForm = null;
    ctx.ui.activeTaskId = created.id;
    ctx.ui.activeDay0RunId = null;
    ctx.ui.taskWsTab = null;
    ctx.ui.taskView = 'task-detail';
    await reloadBootstrap(true);
    renderAll();
    _hasActiveWork = true;
    scheduleNextPoll(1000);
    showToast(`任务 ${created.id} 已入队启动，进入全宽实时工作台`, 'success');
    return true;
  }
  if (ds.cancelTask) {
    closeTransientMenus();
    await api.cancelTask(ds.cancelTask);
    await reloadBootstrap(true);
    showToast('已发送任务终止与释卡指令', 'warning');
    return true;
  }
  if (ds.reevalTask) {
    closeTransientMenus();
    const t = (ctx.data.tasks || []).find((x) => x.id === ds.reevalTask);
    if (t) {
      const lc = t.launch_config || {};
      const camp = t.campaign_id ? (ctx.data.campaigns || []).find((c) => c.id === t.campaign_id) : null;
      const rd = camp && t.round_id ? (camp.rounds || []).find((r) => r.id === t.round_id) : null;
      const suites = ctx.data.evalithSuites || [];
      const receipts = ctx.data.receipts || [];
      const gpuList = String(t.gpu_indices || '0').split(',').map((s) => s.trim()).filter(Boolean);
      const maxLen = Number(lc.max_model_len || camp?.target_context_len || 32768);
      const maxSeqs = Number(lc.max_seqs || camp?.target_concurrency || 16);
      const isBaselineTask = ['onboarding_baseline', 'baseline_capture'].includes(t.task_mode);
      const effBaselineId = isBaselineTask
        ? ''
        : (camp?.baseline_receipt_id && camp.baseline_receipt_id !== t.result_receipt_id
          ? camp.baseline_receipt_id
          : (t.baseline_receipt_id || ''));
      const baseRcp = effBaselineId ? receipts.find((r) => r.id === effBaselineId) : null;
      const origSuite = suites.find((s) => s.id === t.suite_id) || null;
      const compat = analyzeSuiteCompatibility(origSuite, Math.max(1, gpuList.length), maxLen, maxSeqs, baseRcp);
      let nextSuiteId = t.suite_id || 'quick_smoke';
      let autoSwitchedSuite = false;
      if (compat.isBlocked) {
        nextSuiteId = suites.some((s) => s.id === compat.recommendedSuite) ? compat.recommendedSuite : 'quick_smoke';
        autoSwitchedSuite = nextSuiteId !== t.suite_id;
      }
      const wName = t.weight_name || (ctx.data.weights || []).find((w) => w.id === t.weight_id)?.name || '';
      const roundLabel = rd ? `第 ${rd.round_no} 轮 ` : '';
      const reevalName = `${wName ? `${wName} · ` : ''}${roundLabel}更新评测`;

      ctx.ui.formDirty = false;
      ctx.ui.taskForm = initTaskForm(ctx, {
        name: reevalName,
        campaign_id: t.campaign_id || '',
        round_id: t.round_id || '',
        round_title: rd?.title || t.round_title || '',
        round_hypothesis: rd?.hypothesis || t.round_hypothesis || '',
        round_ladder_level: rd?.ladder_level || t.round_ladder_level || '',
        task_mode: isBaselineTask ? 'onboarding_baseline' : (t.task_mode === 'candidate_verify' ? 'candidate_verify' : 'iteration_smoke'),
        machine_id: t.machine_id || '',
        gpu_indices: t.gpu_indices || '0',
        weight_id: t.weight_id || '',
        base_image_id: t.base_image_id || '',
        xengine_version_id: t.xengine_version_id || camp?.xengine_version_id || '',
        evalith_version_id: t.evalith_version_id || '',
        evolith_version_id: t.evolith_version_id || '',
        suite_id: nextSuiteId,
        baseline_receipt_id: effBaselineId,
        only_preflight: false,
        keep_sandbox_for_review: t.keep_sandbox_for_review !== undefined
          ? Boolean(t.keep_sandbox_for_review)
          : (lc.keep_sandbox_for_review !== undefined ? Boolean(lc.keep_sandbox_for_review) : false),
        enable_greedy_probe: Boolean(t.enable_greedy_probe),
        enable_logprob_probe: Boolean(t.enable_logprob_probe),
        max_model_len: maxLen,
        max_seqs: maxSeqs,
        kv_cache_dtype: lc.kv_cache_dtype || t.kv_cache_dtype,
        external_cache_type: lc.external_cache_type || t.external_cache_type,
        external_cache_path: lc.external_cache_path ?? t.external_cache_path,
        sizing_config: lc.sizing_config || t.sizing_config,
        extra_args: lc.extra_args || '',
        enable_coding_agent: false,
        agent_instruction: '',
      });
      stopDay0EventStream();
      ctx.ui.taskView = 'create';
      ctx.ui.route = 'tasks';
      renderAll();
      showToast(
        autoSwitchedSuite
          ? `已锁定当前代码版本（不重跑 AI 编码），并自动将超限套件切回「${nextSuiteId}」，确认后即可启动评测`
          : '已锁定当前代码版本（不重跑 AI 编码），可自由更换评测套件、基线或探针后启动更新评测',
        autoSwitchedSuite ? 'warning' : 'info',
      );
    }
    return true;
  }
  if (ds.retryTask) {
    closeTransientMenus();
    const t = (ctx.data.tasks || []).find((x) => x.id === ds.retryTask);
    if (t) {
      const lc = t.launch_config || {};
      const camp = t.campaign_id ? (ctx.data.campaigns || []).find((c) => c.id === t.campaign_id) : null;
      const suites = ctx.data.evalithSuites || [];
      const receipts = ctx.data.receipts || [];
      const gpuList = String(t.gpu_indices || '0').split(',').map((s) => s.trim()).filter(Boolean);
      const maxLen = Number(lc.max_model_len || camp?.target_context_len || 32768);
      const maxSeqs = Number(lc.max_seqs || camp?.target_concurrency || 16);
      const baseRcp = (t.baseline_receipt_id || camp?.baseline_receipt_id)
        ? receipts.find((r) => r.id === (t.baseline_receipt_id || camp?.baseline_receipt_id))
        : null;
      const origSuite = suites.find((s) => s.id === t.suite_id) || null;
      const compat = analyzeSuiteCompatibility(origSuite, Math.max(1, gpuList.length), maxLen, maxSeqs, baseRcp);
      const effSuite = compat.isBlocked
        ? (suites.some((s) => s.id === compat.recommendedSuite) ? compat.recommendedSuite : 'quick_smoke')
        : (t.suite_id || 'quick_smoke');
      const hasValidatedRun = (ctx.data.day0Runs || []).some((r) => r.task_id === t.id && r.validation_ok === true);
      ctx.ui.formDirty = false;
      ctx.ui.taskForm = initTaskForm(ctx, {
        campaign_id: t.campaign_id || '',
        round_id: t.round_id || '',
        round_title: t.round_title || '',
        round_hypothesis: t.round_hypothesis || '',
        round_ladder_level: t.round_ladder_level || '',
        task_mode: t.task_mode || 'onboarding_baseline',
        machine_id: t.machine_id || '',
        gpu_indices: t.gpu_indices || '0',
        weight_id: t.weight_id || '',
        base_image_id: t.base_image_id || '',
        xengine_version_id: t.xengine_version_id || '',
        evalith_version_id: t.evalith_version_id || '',
        evolith_version_id: t.evolith_version_id || '',
        suite_id: effSuite,
        baseline_receipt_id: t.baseline_receipt_id || '',
        only_preflight: Boolean(t.only_preflight),
        keep_sandbox_for_review: t.keep_sandbox_for_review !== undefined
          ? Boolean(t.keep_sandbox_for_review)
          : (lc.keep_sandbox_for_review !== undefined ? Boolean(lc.keep_sandbox_for_review) : undefined),
        enable_greedy_probe: Boolean(t.enable_greedy_probe),
        enable_logprob_probe: Boolean(t.enable_logprob_probe),
        max_model_len: maxLen,
        max_seqs: maxSeqs,
        kv_cache_dtype: lc.kv_cache_dtype || t.kv_cache_dtype,
        external_cache_type: lc.external_cache_type || t.external_cache_type,
        external_cache_path: lc.external_cache_path ?? t.external_cache_path,
        sizing_config: lc.sizing_config || t.sizing_config,
        extra_args: lc.extra_args || '',
        enable_coding_agent: hasValidatedRun ? false : (lc.enable_coding_agent !== undefined ? Boolean(lc.enable_coding_agent) : undefined),
        agent_instruction: lc.agent_instruction || '',
      });
      stopDay0EventStream();
      ctx.ui.taskView = 'create';
      ctx.ui.route = 'tasks';
      renderAll();
      showToast('已克隆原任务参数与所属轮次，可调整后重新启动', 'info');
    }
    return true;
  }
  if (ds.jumpCampaign) {
    stopDay0EventStream();
    ctx.ui.activeCampaignId = ds.jumpCampaign;
    ctx.ui.taskView = 'campaigns';
    ctx.ui.route = 'tasks';
    renderAll();
    return true;
  }
  if (ds.jumpComponents) {
    stopDay0EventStream();
    ctx.ui.compTab = 'packages';
    ctx.ui.compKindFilter = ['xengine', 'evalith', 'evolith'].includes(ds.jumpComponents) ? ds.jumpComponents : 'xengine';
    ctx.ui.route = 'components';
    renderAll();
    return true;
  }
  if (ds.jumpTaskIssue) {
    closeTransientMenus();
    const t = (ctx.data.tasks || []).find((x) => x.id === ds.jumpTaskIssue);
    if (t) {
      const log = t.log_text || '';
      const isDay0 = /Day-0|capabilities ERROR|does not support model_type|runner=NONE/i.test(`${t.error_message || ''}\n${log}`);
      const mType = (log.match(/model_type=([a-zA-Z0-9_.-]+)/) || log.match(/model_type='([^']+)'/) || [])[1] || '';
      const backend = (log.match(/backend=([a-zA-Z0-9_.-]+)/) || log.match(/backend='([^']+)'/) || [])[1] || '';
      const keyLines = log.split('\n').filter((l) => /\[capabilities|BLOCKED|ERROR|FAIL/i.test(l)).slice(-8).join('\n');
      const tags = [isDay0 ? 'day0' : 'task-failed', backend, mType, 'xengine'].filter(Boolean);
      stopDay0EventStream();
      ctx.ui.formDirty = false;
      ctx.ui.issueSubpageForm = initIssueSubpageForm(null, {
        title: isDay0 ? `[Day-0 阻断] ${backend || '目标后端'} 暂不支持 ${mType || t.name}` : `[任务失败] ${t.name}`,
        status: 'open',
        stage: isDay0 ? 'stage-day0' : 'stage-eval',
        server: t.machine_name || t.machine_id || '',
        tagsText: tags.join(', '),
        body_md: `关联任务：${t.id}（${t.name}）\n阻断信息：${t.error_message || '执行失败'}\n\n关键日志：\n${keyLines || log.slice(-600)}`,
      });
      ctx.ui.route = 'agent';
      renderAll();
    }
    return true;
  }

  // Task & Agent Full-Width Workspace (#tasks/workspace)
  if (ds.openTaskDetail) {
    closeTransientMenus();
    ctx.ui.drawer = null;
    ctx.ui.taskWsReturnView = ctx.ui.route === 'tasks' && ctx.ui.taskView && !TASK_SUBPAGE_VIEWS.has(ctx.ui.taskView)
      ? ctx.ui.taskView
      : 'campaigns';
    ctx.ui.activeTaskId = ds.openTaskDetail;
    ctx.ui.activeDay0RunId = null;
    ctx.ui.taskWsTab = null;
    ctx.ui.taskWsEvFilter = 'all';
    ctx.ui.resumeDraft = null;
    ctx.ui.taskView = 'task-detail';
    ctx.ui.route = 'tasks';
    renderAll();
    return true;
  }
  if (ds.closeTaskWorkspace) {
    stopDay0EventStream();
    ctx.ui.taskView = ctx.ui.taskWsReturnView || 'campaigns';
    renderAll();
    return true;
  }
  if (ds.wsTab) {
    ctx.ui.taskWsTab = ds.wsTab;
    renderWithPreservation(() => renderPage());
    if (ds.wsTab === 'code') ensureActiveDay0RunDetail();
    return true;
  }
  if (ds.wsEvFilter) { ctx.ui.taskWsEvFilter = ds.wsEvFilter; renderWithPreservation(() => renderPage()); return true; }
  if (ds.selectWsDay0) {
    ctx.ui.activeDay0RunId = ds.selectWsDay0;
    ctx.ui.resumeDraft = null;
    renderWithPreservation(() => renderPage());
    syncDay0EventStream();
    if (ctx.ui.taskWsTab === 'code') ensureActiveDay0RunDetail(ds.selectWsDay0);
    return true;
  }
  if (ds.wsPickFile) {
    ctx.ui.taskWsFile = ds.wsPickFile;
    renderWithPreservation(() => renderPage());
    ensureActiveDay0RunDetail();
    return true;
  }
  if (ds.wsOpenFile) {
    ctx.ui.taskWsFile = ds.wsOpenFile;
    ctx.ui.taskWsTab = 'code';
    renderWithPreservation(() => renderPage());
    ensureActiveDay0RunDetail();
    return true;
  }
  if (ds.agentLoadEarlier) {
    const rid = ds.agentLoadEarlier;
    const tl = document.querySelector(`[data-agent-timeline="${CSS.escape(rid)}"]`);
    const prevScrollHeight = tl ? tl.scrollHeight : 0;
    const prevScrollTop = tl ? tl.scrollTop : 0;
    ctx.ui.agentVisibleLimitByRun[rid] = Number(ctx.ui.agentVisibleLimitByRun[rid] || SSE_DOM_CAP) + 100;
    renderPage();
    const nextTl = document.querySelector(`[data-agent-timeline="${CSS.escape(rid)}"]`);
    if (nextTl && prevScrollHeight > 0) {
      nextTl.scrollTop = prevScrollTop + (nextTl.scrollHeight - prevScrollHeight);
    }
    return true;
  }
  if (ds.toggleWsFollow) {
    const kind = ds.toggleWsFollow;
    if (kind === 'timeline') {
      const next = !(ctx.ui.wsFollowTimeline !== false);
      ctx.ui.wsFollowTimeline = next;
      const rid = ds.followRunId || '';
      if (next) {
        const tl = rid
          ? document.querySelector(`[data-agent-timeline="${CSS.escape(rid)}"]`)
          : document.querySelector('[data-agent-timeline]');
        if (tl) scrollElementToBottomSilently(tl);
        if (rid && ctx.ui.agentUnreadByRun) ctx.ui.agentUnreadByRun[rid] = 0;
        if (rid) updateUnreadPillDom(rid);
      }
      updateFollowBtnDom('timeline', rid);
    } else if (kind === 'logs') {
      const next = !(ctx.ui.wsFollowTaskLogs !== false);
      ctx.ui.wsFollowTaskLogs = next;
      if (next) {
        const logPre = document.querySelector('[data-task-log-scroll]');
        if (logPre) scrollElementToBottomSilently(logPre);
      }
      updateFollowBtnDom('logs');
    }
    return true;
  }
  if (ds.pickCompareBaseline) {
    const [curId, baseId] = ds.pickCompareBaseline.split(':');
    if (curId && baseId) {
      ctx.ui.compareBaselineByReceipt = ctx.ui.compareBaselineByReceipt || {};
      ctx.ui.compareBaselineByReceipt[curId] = baseId;
      renderWithPreservation(() => {
        renderPage();
        if (ctx.ui.drawer) renderOverlays(ctx);
      });
    }
    return true;
  }
  if (ds.openComparePair) {
    const [baseId, curId] = ds.openComparePair.split(':');
    if (baseId && curId) {
      closeTransientMenus();
      ctx.ui.drawer = { type: 'compare', ids: [baseId, curId] };
      renderWithPreservation(() => renderOverlays(ctx));
    }
    return true;
  }
  if (ds.agentScrollBottom) {
    const rid = ds.agentScrollBottom;
    ctx.ui.wsFollowTimeline = true;
    const tl = document.querySelector(`[data-agent-timeline="${CSS.escape(rid)}"]`);
    if (tl) scrollElementToBottomSilently(tl);
    ctx.ui.agentUnreadByRun[rid] = 0;
    updateUnreadPillDom(rid);
    return true;
  }
  if (ds.downloadDay0Diff) {
    const rid = ds.downloadDay0Diff;
    const res = await api.getDay0DiagnosticDiff(rid);
    if (!res?.diff_text) {
      showToast('该轮次暂无可下载的诊断代码差异', 'warning');
      return true;
    }
    triggerFileDownload(res.filename || `debug-${rid}.diff`, res.diff_text, 'text/x-diff;charset=utf-8');
    showToast(`已下载脱敏诊断补丁 ${res.filename || `debug-${rid}.diff`}`, 'success');
    return true;
  }
  if (ds.sendDay0Steer) {
    const rid = ds.sendDay0Steer;
    const msg = String((ctx.ui.steerDrafts || {})[rid] || '').trim();
    if (!msg) { showToast('请输入要发送给运行中 Agent 的实时纠偏指令', 'warning'); return true; }
    await api.steerDay0Run(rid, msg);
    ctx.ui.steerDrafts[rid] = '';
    const inp = document.querySelector(`[data-day0-steer-input="${CSS.escape(rid)}"]`);
    if (inp) inp.value = '';
    showToast('已向运行中的 Agent 注入实时指令，下一轮循环立即生效', 'success');
    return true;
  }
  if (ds.pauseDay0Run) {
    await api.pauseDay0Run(ds.pauseDay0Run);
    showToast('已发送原子暂停指令，正在保存会话上下文检查点…', 'warning');
    return true;
  }
  if (ds.resumeCfgEffort) {
    ctx.ui.resumeDraft = ctx.ui.resumeDraft || {};
    ctx.ui.resumeDraft.reasoning_effort = ds.resumeCfgEffort;
    renderWithPreservation(() => renderPage());
    return true;
  }
  if (ds.resumeCfgCtx) {
    ctx.ui.resumeDraft = ctx.ui.resumeDraft || {};
    ctx.ui.resumeDraft.max_context_tokens = Number(ds.resumeCfgCtx);
    renderWithPreservation(() => renderPage());
    return true;
  }
  if (ds.resumeCfgSteps !== undefined) {
    ctx.ui.resumeDraft = ctx.ui.resumeDraft || {};
    ctx.ui.resumeDraft.max_steps = Number(ds.resumeCfgSteps);
    renderWithPreservation(() => renderPage());
    return true;
  }
  if (ds.resumeDay0Run) {
    const rid = ds.resumeDay0Run;
    if (ctx.ui.agentEventsFinalSynced) ctx.ui.agentEventsFinalSynced[rid] = false;
    const rd = ctx.ui.resumeDraft || {};
    await api.resumeDay0Run(rid, {
      instruction: (rd.instruction || '').trim(),
      runtime_config: {
        reasoning_effort: rd.reasoning_effort || 'medium',
        max_context_tokens: Number(rd.max_context_tokens || 200000),
        max_steps: Number(rd.max_steps ?? 0),
      },
    });
    if (ctx.ui.resumeDraft) ctx.ui.resumeDraft.instruction = '';
    await reloadBootstrap(true);
    renderWithPreservation(() => renderPage());
    syncDay0EventStream();
    _hasActiveWork = true;
    scheduleNextPoll(1500);
    showToast('已从检查点原地恢复 Agent 执行', 'success');
    return true;
  }
  if (ds.cancelDay0Run) {
    await api.cancelDay0Run(ds.cancelDay0Run);
    showToast('已发送中止指令，Agent 将在当前步骤安全停止', 'warning');
    return true;
  }
  if (ds.promoteDay0Run) {
    const res = await api.promoteDay0Run(ds.promoteDay0Run);
    await reloadBootstrap(true);
    ctx.ui.formDirty = false;
    if (res.autoContinued && res.taskId) {
      ctx.ui.activeTaskId = res.taskId;
      ctx.ui.taskView = 'task-detail';
      ctx.ui.taskWsTab = 'logs';
      ctx.ui.route = 'tasks';
      _hasActiveWork = true;
      scheduleNextPoll(1200);
      renderAll();
      showToast(`已升级至组件版本「${res.version?.name || 'Day-0 AI'}」，正在自动拉起沙箱并执行基线评测`, 'success', 4800);
    } else {
      ctx.ui.taskForm = initTaskForm(ctx, res.taskPreset || {});
      ctx.ui.taskView = 'create';
      ctx.ui.route = 'tasks';
      renderAll();
      showToast(`已将验证通过的 Runner 注册为组件版本「${res.version?.name || 'Day-0 AI'}」`, 'success', 4500);
    }
    return true;
  }

  // Full-Width Agent Launch / Retry & Global Prompt Template Subpages
  if (ds.openDay0Retry) {
    const tid = ds.openDay0Retry;
    const prev = await api.previewDay0Prompt(tid, '');
    stopDay0EventStream();
    ctx.ui.formDirty = false;
    ctx.ui.day0RetryForm = initDay0RetryForm(tid, prev, ctx.ui.taskView === 'task-detail' ? 'task-detail' : 'campaigns');
    ctx.ui.taskView = 'day0-retry';
    ctx.ui.route = 'tasks';
    renderAll();
    return true;
  }
  if (ds.closeDay0Retry) {
    guardDirtyNavigation(() => {
      ctx.ui.formDirty = false;
      ctx.ui.taskView = ctx.ui.day0RetryForm?.returnView || 'task-detail';
      renderAll();
    });
    return true;
  }
  if (ds.pickDay0Model !== undefined && ctx.ui.day0RetryForm) {
    closeTransientMenus();
    ctx.ui.day0RetryForm.model_pk = ds.pickDay0Model;
    ctx.ui.formDirty = true;
    renderWithPreservation(() => renderPage());
    return true;
  }
  if (ds.pickDay0Cfg && ctx.ui.day0RetryForm) {
    const [k, v] = ds.pickDay0Cfg.split(':');
    ctx.ui.day0RetryForm[k] = (k === 'max_context_tokens' || k === 'max_steps') ? Number(v) : v;
    ctx.ui.formDirty = true;
    renderWithPreservation(() => renderPage());
    return true;
  }
  if (ds.day0QuickFeedback && ctx.ui.day0RetryForm) {
    const f = ctx.ui.day0RetryForm;
    const chip = ds.day0QuickFeedback;
    f.user_feedback = f.user_feedback?.trim() ? `${f.user_feedback.trim()}\n- ${chip}` : `- ${chip}`;
    ctx.ui.formDirty = true;
    renderWithPreservation(() => renderPage());
    return true;
  }
  if (ds.day0RerenderPrompt && ctx.ui.day0RetryForm) {
    const f = ctx.ui.day0RetryForm;
    const prev = await api.previewDay0Prompt(ds.day0RerenderPrompt, f.user_feedback || '');
    f.user_prompt = prev.user_prompt || f.user_prompt;
    if (!f.system_prompt?.trim()) f.system_prompt = prev.system_prompt || '';
    renderWithPreservation(() => renderPage());
    showToast('已将最新改进反馈注入 User Prompt', 'success');
    return true;
  }
  if (ds.submitDay0Retry && ctx.ui.day0RetryForm) {
    const tid = ds.submitDay0Retry;
    const f = ctx.ui.day0RetryForm;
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
    ctx.ui.formDirty = false;
    ctx.ui.day0RetryForm = null;
    ctx.ui.activeTaskId = tid;
    ctx.ui.activeDay0RunId = created.id;
    ctx.ui.taskWsTab = 'timeline';
    ctx.ui.taskView = 'task-detail';
    await reloadBootstrap(true);
    renderAll();
    _hasActiveWork = true;
    scheduleNextPoll(1500);
    showToast(
      created.status === 'needs_model'
        ? '尚未配置可用 AI 模型，请前往「AI 模型配置」绑定后重试'
        : `已启动第 ${created.attempt_no} 次 Tool-Use Agent（${created.ai_model_label || '默认模型'}）`,
      created.status === 'needs_model' ? 'warning' : 'success',
    );
    return true;
  }
  if (ds.openDay0Prompt) {
    const tpl = await api.getDay0PromptTemplate();
    ctx.data.day0PromptTemplate = tpl;
    stopDay0EventStream();
    ctx.ui.formDirty = false;
    ctx.ui.day0PromptForm = initDay0PromptForm(ctx);
    ctx.ui.taskView = 'day0-prompt';
    ctx.ui.route = 'tasks';
    renderAll();
    return true;
  }
  if (ds.closeDay0Prompt) {
    guardDirtyNavigation(() => {
      ctx.ui.formDirty = false;
      ctx.ui.taskView = ctx.ui.day0PromptForm?.returnView || 'campaigns';
      renderAll();
    });
    return true;
  }
  if (ds.submitDay0Prompt && ctx.ui.day0PromptForm) {
    const action = ds.submitDay0Prompt;
    const f = ctx.ui.day0PromptForm;
    if (action === 'reset') {
      const saved = await api.resetDay0PromptTemplate();
      ctx.data.day0PromptTemplate = saved;
      ctx.ui.day0PromptForm.system_prompt = saved.system_prompt || '';
      ctx.ui.day0PromptForm.user_prompt_template = saved.user_prompt_template || '';
      ctx.ui.formDirty = false;
      renderWithPreservation(() => renderPage());
      showToast('已恢复内置默认提示词模板', 'info');
    } else {
      const saved = await api.updateDay0PromptTemplate({
        system_prompt: f.system_prompt || '',
        user_prompt_template: f.user_prompt_template || '',
        reset: false,
      });
      ctx.data.day0PromptTemplate = saved;
      ctx.ui.formDirty = false;
      ctx.ui.taskView = f.returnView || 'campaigns';
      renderAll();
      showToast('全局默认提示词模板已保存', 'success');
    }
    return true;
  }

  // Managed Sandboxes Full-Width Subpage (#tasks/sandbox-form)
  if (ds.openSandboxForm) {
    ctx.ui.drawer = null;
    ctx.ui.formDirty = false;
    ctx.ui.sandboxForm = initSandboxForm(ctx);
    ctx.ui.taskView = 'sandbox-form';
    ctx.ui.route = 'tasks';
    renderAll();
    return true;
  }
  if (ds.sbxPick !== undefined && ctx.ui.sandboxForm) {
    closeTransientMenus();
    const idx = ds.sbxPick.indexOf(':');
    const field = ds.sbxPick.slice(0, idx);
    const val = ds.sbxPick.slice(idx + 1);
    const numFields = new Set(['max_model_len', 'max_seqs', 'auto_stop_hours']);
    ctx.ui.sandboxForm[field] = numFields.has(field) ? Number(val) : val;
    if (field === 'machine_id') {
      const mw = (ctx.data.weights || []).filter((w) => w.machine_id === val);
      if (mw.length && !mw.some((w) => w.id === ctx.ui.sandboxForm.weight_id)) {
        ctx.ui.sandboxForm.weight_id = mw[0].id;
      }
      const m = (ctx.data.machines || []).find((x) => x.id === val);
      const freeGpu = (m?.last_probe?.gpus || []).find((g) => (g.memUsedMiB || 0) < 4096);
      if (freeGpu) ctx.ui.sandboxForm.gpu_indices = String(freeGpu.index);
    }
    ctx.ui.formDirty = true;
    renderWithPreservation(() => renderPage());
    return true;
  }
  if (ds.toggleSbxGpu !== undefined && ctx.ui.sandboxForm) {
    const idx = String(ds.toggleSbxGpu);
    const list = String(ctx.ui.sandboxForm.gpu_indices || '').split(',').map((s) => s.trim()).filter(Boolean);
    const next = list.includes(idx) ? list.filter((x) => x !== idx) : [...list, idx];
    next.sort((a, b) => Number(a) - Number(b));
    ctx.ui.sandboxForm.gpu_indices = next.length ? next.join(',') : idx;
    ctx.ui.formDirty = true;
    renderWithPreservation(() => renderPage());
    return true;
  }
  if (ds.submitSandbox && ctx.ui.sandboxForm) {
    const f = ctx.ui.sandboxForm;
    if (!f.name?.trim() || !f.machine_id || !f.weight_id || !f.base_image_id) {
      showToast('请完整填写沙箱名称、目标算力机、本地权重与基础运行镜像', 'warning');
      return true;
    }
    ctx.ui.busyKey = 'sandbox-start';
    renderWithPreservation(() => renderPage());
    showToast('正在目标机空闲卡槽拉起受管沙箱并等待 /ready 就绪…', 'info');
    const created = await api.createSandbox({
      name: f.name.trim(),
      machine_id: f.machine_id,
      weight_id: f.weight_id,
      base_image_id: f.base_image_id,
      xengine_version_id: f.xengine_version_id || null,
      gpu_indices: String(f.gpu_indices || '0').trim(),
      served_model_name: (f.served_model_name || '').trim(),
      max_model_len: Number(f.max_model_len) || 32768,
      max_seqs: Number(f.max_seqs) || 16,
      kv_cache_dtype: f.kv_cache_dtype || 'auto',
      enable_prefix_caching: f.enable_prefix_caching !== false,
      auto_stop_hours: Number(f.auto_stop_hours) || 4,
      extra_args: (f.extra_args || '').trim(),
    });
    ctx.ui.busyKey = null;
    ctx.ui.formDirty = false;
    ctx.ui.sandboxForm = null;
    ctx.ui.taskView = 'sandboxes';
    await reloadBootstrap(true);
    renderAll();
    showToast(`受管沙箱 ${created.container_name} 已就绪 (${created.endpoint_url})`, 'success');
    return true;
  }
  if (ds.checkSandbox) {
    const res = await api.checkSandboxHealth(ds.checkSandbox);
    await reloadBootstrap(true);
    showToast(res.ok ? '沙箱健康检查正常 (/ready=200)' : `沙箱健康异常：${res.error}`, res.ok ? 'success' : 'warning');
    return true;
  }
  if (ds.openSandboxLogs) {
    const sid = ds.openSandboxLogs;
    ctx.ui.drawer = { type: 'sandbox-logs', id: sid, logs: '正在拉取目标机受管容器日志…' };
    renderWithPreservation(() => renderOverlays(ctx));
    const res = await api.getSandboxLogs(sid, 160);
    if (ctx.ui.drawer?.type === 'sandbox-logs' && ctx.ui.drawer.id === sid) {
      ctx.ui.drawer.logs = res.ok ? (res.logs || '(空日志)') : `拉取日志失败：${res.error}`;
      renderWithPreservation(() => renderOverlays(ctx));
    }
    return true;
  }
  if (ds.confirmStopSandbox) {
    const sid = ds.confirmStopSandbox;
    const cname = ds.targetName || sid;
    ctx.ui.modal = {
      size: 'sm',
      title: '确认停止受管沙箱并释放 GPU',
      bodyHtml: `<div class="text-sm text-muted">将停止并清理受管容器 <code class="font-mono">${escapeHtml(cname)}</code>，立即释放其占用的加速卡显存。宿主机其他非受管容器不受影响。</div>`,
      footerHtml: `
        <button type="button" class="btn btn-danger" data-exec-stop-sandbox="${escapeHtml(sid)}">确认停止释卡</button>
        <button type="button" class="btn" data-close-overlay="modal">取消</button>
      `,
    };
    renderWithPreservation(() => renderOverlays(ctx));
    return true;
  }
  if (ds.execStopSandbox) {
    await api.stopSandbox(ds.execStopSandbox);
    ctx.ui.modal = null;
    ctx.ui.reviewSandboxId = undefined;
    await reloadBootstrap(true);
    renderAll();
    showToast('受管沙箱已停止，GPU 显存已释放', 'success');
    return true;
  }

  // Custom Evalith Suites Full-Width Subpage & Detail Drawer
  if (ds.openSuiteDetail) {
    closeTransientMenus();
    ctx.ui.drawer = { type: 'suite-detail', id: ds.openSuiteDetail };
    renderWithPreservation(() => renderOverlays(ctx));
    return true;
  }
  if (ds.openSuiteForm) {
    closeTransientMenus();
    ctx.ui.drawer = null;
    ctx.ui.formDirty = false;
    ctx.ui.suiteForm = initSuiteForm(ctx, {
      mode: ds.openSuiteForm,
      suiteId: ds.suiteId || '',
      sourceSuiteId: ds.suiteSource || '',
      campaignId: ds.suiteCampaign || '',
      returnToTask: ds.suiteReturnTask === '1',
    });
    ctx.ui.taskView = 'suite-form';
    ctx.ui.route = 'tasks';
    renderAll();
    return true;
  }
  if (ds.suiteTemplate && ctx.ui.suiteForm) {
    const idx = ds.suiteTemplate.indexOf(':');
    const kind = ds.suiteTemplate.slice(0, idx);
    const id = ds.suiteTemplate.slice(idx + 1);
    const keepReturn = Boolean(ctx.ui.suiteForm.returnToTask);
    ctx.ui.suiteForm = kind === 'campaign'
      ? initSuiteForm(ctx, { mode: 'from_campaign', campaignId: id, returnToTask: keepReturn })
      : initSuiteForm(ctx, { mode: 'clone', sourceSuiteId: id, returnToTask: keepReturn });
    ctx.ui.formDirty = true;
    renderWithPreservation(() => renderPage());
    return true;
  }
  if (ds.suitePick && ctx.ui.suiteForm) {
    const idx = ds.suitePick.indexOf(':');
    const field = ds.suitePick.slice(0, idx);
    const val = ds.suitePick.slice(idx + 1);
    ctx.ui.suiteForm[field] = field === 'cold_jit_ratio_threshold' ? Number(val) : val;
    ctx.ui.formDirty = true;
    renderWithPreservation(() => renderPage());
    return true;
  }
  if (ds.suiteToggleGate && ctx.ui.suiteForm) {
    const cid = ds.suiteToggleGate;
    const gates = ctx.ui.suiteForm.gates || [];
    const existsIdx = gates.findIndex((g) => g.case_id === cid);
    if (existsIdx >= 0) gates.splice(existsIdx, 1);
    else {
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
    ctx.ui.formDirty = true;
    renderWithPreservation(() => renderPage());
    return true;
  }
  if (ds.suiteAddGate && ctx.ui.suiteForm) {
    const kind = ds.suiteAddGate;
    const gates = ctx.ui.suiteForm.gates || [];
    const seq = gates.length + 1;
    const presets = {
      greedy_exact: { case_id: `custom_prompt_${seq}`, kind: 'greedy_exact', prompt: 'What is 128 + 256? Reply with only the final integer.', expected_substring: '384', target_tokens: 0, min_cached_tokens: 0, max_tokens: 128 },
      needle_long_cold: { case_id: `custom_needle_64k_cold_${seq}`, kind: 'needle_long_cold', prompt: '', expected_substring: '918273', target_tokens: 65536, min_cached_tokens: 0, max_tokens: 512 },
      needle_long_warm_apc: { case_id: `custom_needle_64k_warm_${seq}`, kind: 'needle_long_warm_apc', prompt: '', expected_substring: '918273', target_tokens: 65536, min_cached_tokens: 32768, max_tokens: 512 },
      misaligned_concurrent_apc: { case_id: `custom_misaligned_apc_${seq}`, kind: 'misaligned_concurrent_apc', prompt: '', expected_substring: '647382', target_tokens: 8192, min_cached_tokens: 4096, max_tokens: 512 },
    };
    gates.push(presets[kind] || presets.greedy_exact);
    ctx.ui.suiteForm.gates = gates;
    ctx.ui.formDirty = true;
    renderWithPreservation(() => renderPage());
    return true;
  }
  if (ds.suiteRemoveGate !== undefined && ctx.ui.suiteForm) {
    const idx = Number(ds.suiteRemoveGate);
    if (!Number.isNaN(idx)) {
      (ctx.ui.suiteForm.gates || []).splice(idx, 1);
      ctx.ui.formDirty = true;
      renderWithPreservation(() => renderPage());
    }
    return true;
  }
  if (ds.suiteScDup !== undefined && ctx.ui.suiteForm) {
    const idx = Number(ds.suiteScDup);
    const scList = ctx.ui.suiteForm.scenarios || [];
    const src = scList[idx];
    if (src) {
      const hits = normalizeScenarioPrefixRatios(src);
      const concs = normalizeScenarioConcurrencies(src);
      const copy = {
        ...src,
        prefix_hit_ratios: [...hits],
        prefix_hit_ratio: hits[0],
        concurrencies: [...concs],
        concurrency: concs[0],
        scenario_id: '',
        title: '',
        _orig_by_pair: {},
      };
      scList.splice(idx + 1, 0, copy);
      ctx.ui.suiteForm.scenarios = scList;
      ctx.ui.formDirty = true;
      renderWithPreservation(() => renderPage());
    }
    return true;
  }
  if (ds.suiteScToggleConc && ctx.ui.suiteForm) {
    const [idxStr, cStr] = ds.suiteScToggleConc.split(':');
    const idx = Number(idxStr);
    const cVal = Number(cStr);
    const sc = (ctx.ui.suiteForm.scenarios || [])[idx];
    if (sc && !Number.isNaN(cVal)) {
      const cur = normalizeScenarioConcurrencies(sc);
      const pos = cur.indexOf(cVal);
      if (pos >= 0) {
        if (cur.length <= 1) {
          showToast('每组至少保留 1 个并发，如需删除请点击右上角「移除」', 'warning');
          return true;
        }
        cur.splice(pos, 1);
      } else {
        cur.push(cVal);
        cur.sort((a, b) => a - b);
      }
      sc.concurrencies = cur;
      sc.concurrency = cur[0];
      const hits = normalizeScenarioPrefixRatios(sc);
      if (cur.length === 1 && hits.length === 1) {
        const pairKey = `${Math.round(hits[0] * 100)}:${cur[0]}`;
        const orig = (sc._orig_by_pair || {})[pairKey] || (sc._orig_by_conc || {})[cur[0]];
        sc.title = orig?.title || buildSuiteScenarioTitle(sc, cur[0], hits[0]);
        const hitPct = Math.round(hits[0] * 100);
        sc.scenario_id = orig?.scenario_id || `sc_${idx + 1}_${sc.input_tokens}_${hitPct > 0 ? `${hitPct}apc` : '0pct'}_c${cur[0]}`;
      }
      ctx.ui.formDirty = true;
      renderWithPreservation(() => renderPage());
    }
    return true;
  }
  if (ds.suiteScSetConcs && ctx.ui.suiteForm) {
    const [idxStr, listStr] = ds.suiteScSetConcs.split(':');
    const idx = Number(idxStr);
    const sc = (ctx.ui.suiteForm.scenarios || [])[idx];
    const next = (listStr || '').split(',').map((x) => Number(x)).filter((n) => !Number.isNaN(n) && n >= 1);
    if (sc && next.length) {
      const uniq = Array.from(new Set(next)).sort((a, b) => a - b);
      sc.concurrencies = uniq;
      sc.concurrency = uniq[0];
      ctx.ui.formDirty = true;
      renderWithPreservation(() => renderPage());
    }
    return true;
  }
  if (ds.suiteScToggleHit && ctx.ui.suiteForm) {
    const [idxStr, hStr] = ds.suiteScToggleHit.split(':');
    const idx = Number(idxStr);
    const hVal = Math.min(1, Math.max(0, Math.round((Number(hStr) || 0) * 100) / 100));
    const sc = (ctx.ui.suiteForm.scenarios || [])[idx];
    if (sc && !Number.isNaN(hVal)) {
      const cur = normalizeScenarioPrefixRatios(sc);
      const pos = cur.findIndex((x) => Math.abs(x - hVal) < 0.001);
      if (pos >= 0) {
        if (cur.length <= 1) {
          showToast('每组至少保留 1 个命中率，如需删除请点击右上角「移除」', 'warning');
          return true;
        }
        cur.splice(pos, 1);
      } else {
        cur.push(hVal);
        cur.sort((a, b) => a - b);
      }
      sc.prefix_hit_ratios = cur;
      sc.prefix_hit_ratio = cur[0];
      const concs = normalizeScenarioConcurrencies(sc);
      if (cur.length === 1 && concs.length === 1) {
        const pairKey = `${Math.round(cur[0] * 100)}:${concs[0]}`;
        const orig = (sc._orig_by_pair || {})[pairKey];
        sc.title = orig?.title || buildSuiteScenarioTitle(sc, concs[0], cur[0]);
        const hitPct = Math.round(cur[0] * 100);
        sc.scenario_id = orig?.scenario_id || `sc_${idx + 1}_${sc.input_tokens}_${hitPct > 0 ? `${hitPct}apc` : '0pct'}_c${concs[0]}`;
      }
      ctx.ui.formDirty = true;
      renderWithPreservation(() => renderPage());
    }
    return true;
  }
  if (ds.suiteScSetHits && ctx.ui.suiteForm) {
    const [idxStr, listStr] = ds.suiteScSetHits.split(':');
    const idx = Number(idxStr);
    const sc = (ctx.ui.suiteForm.scenarios || [])[idx];
    const next = (listStr || '').split(',').map((x) => Math.min(1, Math.max(0, Math.round((Number(x) || 0) * 100) / 100))).filter((n) => !Number.isNaN(n));
    if (sc && next.length) {
      const uniq = Array.from(new Set(next)).sort((a, b) => a - b);
      sc.prefix_hit_ratios = uniq;
      sc.prefix_hit_ratio = uniq[0];
      ctx.ui.formDirty = true;
      renderWithPreservation(() => renderPage());
    }
    return true;
  }
  if (ds.suiteAddScenario && ctx.ui.suiteForm) {
    const preset = SCENARIO_QUICK_PRESETS.find((p) => p.id === ds.suiteAddScenario) || SCENARIO_QUICK_PRESETS[0];
    const scList = ctx.ui.suiteForm.scenarios || [];
    const nextIdx = scList.length + 1;
    const hits = normalizeScenarioPrefixRatios(preset);
    const concs = normalizeScenarioConcurrencies(preset);
    const single = hits.length === 1 && concs.length === 1;
    const item = {
      scenario_id: single ? `sc_${nextIdx}_${preset.input_tokens}_0pct_c${concs[0]}` : '',
      input_tokens: preset.input_tokens,
      output_tokens: preset.output_tokens,
      prefix_hit_ratio: hits[0],
      prefix_hit_ratios: [...hits],
      concurrency: concs[0],
      concurrencies: [...concs],
      weight: preset.weight,
      cold_jit_check: preset.cold_jit_check,
      _orig_by_pair: {},
    };
    item.title = single ? buildSuiteScenarioTitle(item, concs[0], hits[0]) : '';
    scList.push(item);
    ctx.ui.suiteForm.scenarios = scList;
    ctx.ui.formDirty = true;
    renderWithPreservation(() => renderPage());
    return true;
  }
  if (ds.suiteRemoveScenario !== undefined && ctx.ui.suiteForm) {
    const idx = Number(ds.suiteRemoveScenario);
    if (!Number.isNaN(idx)) {
      (ctx.ui.suiteForm.scenarios || []).splice(idx, 1);
      ctx.ui.formDirty = true;
      renderWithPreservation(() => renderPage());
    }
    return true;
  }
  if (ds.suiteScPick && ctx.ui.suiteForm) {
    const parts = ds.suiteScPick.split(':');
    const idx = Number(parts[0]);
    const field = parts[1];
    const rawVal = parts.slice(2).join(':');
    const sc = (ctx.ui.suiteForm.scenarios || [])[idx];
    if (sc) {
      if (field === 'cold_jit_check') sc.cold_jit_check = rawVal === '1';
      else sc[field] = Number(rawVal);
      if (field === 'input_tokens' || field === 'prefix_hit_ratio') {
        sc._orig_by_conc = {};
        const concs = normalizeScenarioConcurrencies(sc);
        sc.title = concs.length === 1 ? buildSuiteScenarioTitle(sc, concs[0]) : '';
        sc.scenario_id = concs.length === 1 ? `sc_${idx + 1}_${sc.input_tokens}_c${concs[0]}` : '';
      }
      ctx.ui.formDirty = true;
      renderWithPreservation(() => renderPage());
    }
    return true;
  }
  if (ds.suiteToggleAgentTrace && ctx.ui.suiteForm) {
    ctx.ui.suiteForm.enable_agent_trace = !ctx.ui.suiteForm.enable_agent_trace;
    ctx.ui.formDirty = true;
    renderWithPreservation(() => renderPage());
    return true;
  }
  if (ds.submitSuite && ctx.ui.suiteForm) {
    const f = ctx.ui.suiteForm;
    const payload = buildSuiteSpecPayload(f);
    if (!payload.suite_id || !payload.name) {
      showToast('请填写套件 ID（英文标识）与展示名称', 'warning');
      return true;
    }
    const isEdit = f.editId && f.editId !== 'new';
    const saved = isEdit ? await api.updateSuite(f.editId, payload) : await api.createSuite(payload);
    if (f.campaign_id) {
      try {
        await api.updateCampaign(f.campaign_id, { default_suite_id: saved.id });
      } catch { /* ignore if campaign missing */ }
    }
    const goTask = ds.submitSuite === 'save_and_task' || f.returnToTask;
    const boundCampId = f.campaign_id || ctx.ui.activeCampaignId || '';
    const wasReturnToTask = Boolean(f.returnToTask);
    ctx.ui.formDirty = false;
    ctx.ui.suiteForm = null;
    await reloadBootstrap(true);
    if (goTask) {
      if (wasReturnToTask && ctx.ui.taskForm) {
        ctx.ui.taskForm.suite_id = saved.id;
        if (!ctx.ui.taskForm.campaign_id && boundCampId) {
          ctx.ui.taskForm = initTaskForm(ctx, { suite_id: saved.id, campaign_id: boundCampId });
        }
      } else {
        ctx.ui.taskForm = initTaskForm(ctx, { suite_id: saved.id, campaign_id: boundCampId });
      }
      ctx.ui.taskView = 'create';
    } else {
      ctx.ui.taskView = 'suites';
    }
    renderAll();
    showToast(isEdit ? `自定义评测套件 ${saved.id} 已更新` : `评测套件 ${saved.id} 已创建${f.campaign_id ? '并设为项目默认套件' : ''}`, 'success');
    return true;
  }
  if (ds.useSuiteForTask) {
    ctx.ui.formDirty = false;
    ctx.ui.taskForm = initTaskForm(ctx, { suite_id: ds.useSuiteForTask, campaign_id: ctx.ui.activeCampaignId || '' });
    ctx.ui.taskView = 'create';
    ctx.ui.route = 'tasks';
    renderAll();
    return true;
  }

  // 9. Human Review Workbench (#review) & Verification Reports (#reports)
  if (ds.gotoRelease !== undefined) {
    closeTransientMenus();
    ctx.ui.drawer = null;
    const raw = String(ds.gotoRelease || '');
    const sep = raw.indexOf(':');
    const campId = sep >= 0 ? raw.slice(0, sep) : raw;
    const rcpId = sep >= 0 ? raw.slice(sep + 1) : '';
    ctx.ui.releaseContext = { campaignId: campId, receiptId: rcpId };
    if (campId) ctx.ui.activeCampaignId = campId;
    navigate('releases');
    return true;
  }
  if (ds.gotoReview) {
    closeTransientMenus();
    ctx.ui.drawer = null;
    const target = (ctx.data.receipts || []).find((r) => r.id === ds.gotoReview);
    if (target && target.signoff?.status !== 'pending') {
      ctx.ui.reviewFilter = 'all';
    }
    ctx.ui.reviewQuery = '';
    ctx.ui.reviewSelectedId = ds.gotoReview;
    ctx.ui.reviewSandboxId = undefined;
    navigate('review');
    return true;
  }
  if (ds.reviewFilter) { ctx.ui.reviewFilter = ds.reviewFilter; ctx.ui.reviewSelectedId = null; renderWithPreservation(() => renderPage()); return true; }
  if (ds.reviewClearSearch) { ctx.ui.reviewQuery = ''; renderWithPreservation(() => renderPage()); return true; }
  if (ds.reviewRightTab) { ctx.ui.reviewRightTab = ds.reviewRightTab; renderWithPreservation(() => renderPage()); return true; }
  if (ds.pickReviewSandbox) { closeTransientMenus(); ctx.ui.reviewSandboxId = ds.pickReviewSandbox; renderWithPreservation(() => renderPage()); return true; }
  if (ds.selectReview) { ctx.ui.reviewSelectedId = ds.selectReview; ctx.ui.reviewSandboxId = undefined; renderWithPreservation(() => renderPage()); return true; }
  if (ds.signoffApprove) {
    const id = ds.signoffApprove;
    const targetRcp = (ctx.data.receipts || []).find((r) => r.id === id);
    if (targetRcp && targetRcp.gatesPassed !== true) {
      showToast('门控未通过，请退回建档或重跑验证', 'error');
      return true;
    }
    const note = String((ctx.ui.reviewNotes && ctx.ui.reviewNotes[id] !== undefined)
      ? ctx.ui.reviewNotes[id]
      : (document.getElementById('review-signoff-note')?.value || '')).trim();
    const res = await api.signoffReceipt(id, {
      status: 'approved',
      reviewer: '验收工程师',
      note,
      bind_baseline: true,
      stop_sandbox: true,
    });
    ctx.ui.reviewSandboxId = undefined;
    await reloadBootstrap(true);
    const extra = res.stoppedSandbox ? `，并已自动释放沙箱 ${res.stoppedSandbox}` : '';
    showToast(`已签核通过 ${id} 并设为回归基线${extra}`, 'success');
    return true;
  }
  if (ds.signoffReset) {
    const id = ds.signoffReset;
    await api.signoffReceipt(id, { status: 'pending', reviewer: '验收工程师', note: '', bind_baseline: false, stop_sandbox: false });
    await reloadBootstrap(true);
    showToast(`已将 ${id} 重设为待验收状态`, 'info');
    return true;
  }
  if (ds.recordIssue) {
    const id = ds.recordIssue;
    const r = (ctx.data.receipts || []).find((x) => x.id === id);
    const note = String((ctx.ui.reviewNotes && ctx.ui.reviewNotes[id] !== undefined)
      ? ctx.ui.reviewNotes[id]
      : (document.getElementById('review-signoff-note')?.value || '')).trim();
    if (!note) { showToast('请先在签核意见栏填写退回原因或异常现象', 'warning'); return true; }
    let fullSummary = note;
    const hist = ctx.ui.chatHistory[id] || [];
    if (hist.length) {
      const snippet = hist.slice(-4).map((m) => `[${m.role === 'user' ? '人工提问' : '沙箱输出'}] ${(m.content || m.text || '').slice(0, 320)}${m.meta ? ` (${m.meta})` : ''}`).join('\n');
      fullSummary += `\n\n---\n### 附带沙箱真机试测记录\n${snippet}`;
    }
    const linkedTask = r?.taskId ? (ctx.data.tasks || []).find((t) => t.id === r.taskId) : null;
    const linkedCamp = r?.campaignId
      ? (ctx.data.campaigns || []).find((c) => c.id === r.campaignId)
      : (ctx.data.campaigns || []).find((c) => c.baseline_receipt_id === id || c.best_receipt_id === id || (c.rounds || []).some((rd) => rd.receipt_id === id));
    const machineId = linkedTask?.machine_id || linkedCamp?.machine_id || '';
    const linkedMachine = (ctx.data.machines || []).find((m) => m.id === machineId);
    const keep30m = Boolean(ctx.ui.reviewKeepSandbox30m);
    const issueTitle = `[验收退回] ${r ? `${r.model} (${r.id})` : id}: ${note.slice(0, 52)}`;
    const issueTags = [r?.engine || 'xengine', 'human-review', 'evalith'].filter(Boolean);
    const signRes = await api.signoffReceipt(id, {
      status: 'rejected',
      reviewer: '验收工程师',
      note,
      bind_baseline: false,
      stop_sandbox: !keep30m,
      keep_sandbox_30m: keep30m,
      create_issue: true,
      issue_title: issueTitle,
      issue_summary: fullSummary,
      issue_server: linkedMachine?.name || r?.hardware || '',
      issue_stage: 'stage-review',
      issue_tags: issueTags,
    });
    ctx.ui.reviewKeepSandbox30m = false;
    await reloadBootstrap(true);
    navigate('agent');
    const createdIssueId = signRes?.issue?.id || signRes?.createdIssue?.id || signRes?.issueId || signRes?.issue_id || '';
    const sbxMsg = keep30m ? '（受管沙箱已保留 30 分钟供排障）' : (signRes?.stoppedSandbox ? `（已自动释放沙箱 ${signRes.stoppedSandbox}）` : '');
    showToast(`已退回并建档问题单${createdIssueId ? ` ${createdIssueId}` : ''}${sbxMsg}`, 'success');
    return true;
  }
  if (ds.sendRealChat || ds.sendPreset) {
    const isPreset = Boolean(ds.sendPreset);
    const rid = isPreset ? (ds.reviewId || ctx.ui.reviewSelectedId) : ds.sendRealChat;
    const preset = isPreset ? PRESET_PROMPTS.find((p) => p.key === ds.sendPreset) : null;
    const rcp = (ctx.data.receipts || []).find((x) => x.id === rid);
    const sbx = resolveReviewSandbox(ctx, rcp);
    const sbxId = sbx?.id || '';
    const model = sbx?.served_model_name || rcp?.model || '';
    const prompt = isPreset
      ? (preset?.prompt || '')
      : String((ctx.ui.reviewChats && ctx.ui.reviewChats[rid]) || '').trim();
    if (!sbxId) { showToast('当前无匹配该报告模型的运行中受管沙箱，请先拉起或显式选择目标沙箱', 'warning'); return true; }
    if (!prompt) { showToast('请输入测试 Prompt', 'warning'); return true; }
    if (!ctx.ui.chatHistory[rid]) ctx.ui.chatHistory[rid] = [];
    ctx.ui.chatHistory[rid].push({ role: 'user', content: isPreset ? `[预设探针 · ${preset.label}]\n${prompt}` : prompt });
    if (!isPreset && ctx.ui.reviewChats) ctx.ui.reviewChats[rid] = '';
    ctx.ui.busyKey = 'sandbox';
    renderWithPreservation(() => renderPage());
    try {
      const res = await api.sandboxChat({ sandbox_id: sbxId, endpoint: '', model, prompt });
      const via = res.viaMachine ? `SSH(${res.viaMachine})` : '回环直连';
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
      renderWithPreservation(() => renderPage());
    }
    return true;
  }

  // Reports (#reports)
  if (ds.rfTab) { ctx.ui.reportFilters.tab = ds.rfTab; renderWithPreservation(() => renderPage()); return true; }
  if (ds.rfSchemaPill) { ctx.ui.reportFilters.schema = ds.rfSchemaPill; renderWithPreservation(() => renderPage()); return true; }
  if (ds.rfClear) { ctx.ui.reportFilters = { tab: 'all', schema: 'all', q: '' }; renderWithPreservation(() => renderPage()); return true; }
  if (ds.clearReportSel) { ctx.ui.selectedReportIds = []; renderWithPreservation(() => renderPage()); return true; }
  if (ds.openReceipt) { closeTransientMenus(); ctx.ui.drawer = { type: 'receipt', id: ds.openReceipt, tab: 'summary' }; renderWithPreservation(() => renderOverlays(ctx)); return true; }
  if (ds.openCompare && ctx.ui.selectedReportIds.length === 2) {
    ctx.ui.drawer = { type: 'compare', ids: [...ctx.ui.selectedReportIds] };
    renderWithPreservation(() => renderOverlays(ctx));
    return true;
  }
  if (ds.openImportReceipt) {
    ctx.ui.drawer = null;
    ctx.ui.formDirty = false;
    ctx.ui.reportSubpage = initReportImportSubpage();
    ctx.ui.route = 'reports';
    renderAll();
    return true;
  }
  if (ds.closeReportSubpage) {
    guardDirtyNavigation(() => { ctx.ui.formDirty = false; ctx.ui.reportSubpage = null; renderAll(); });
    return true;
  }
  if (ds.submitImportReceipt) {
    const fileInput = document.getElementById('receipt-file-input');
    let rawText = String(ctx.ui.reportSubpage?.rawJson || '').trim();
    let filename = 'pasted_receipt.json';
    if (fileInput?.files?.[0]) {
      filename = fileInput.files[0].name;
      rawText = await fileInput.files[0].text();
    }
    if (!rawText) { showToast('请选择 JSON 文件或粘贴 ReceiptV1 JSON 正文', 'warning'); return true; }
    const parsed = JSON.parse(rawText);
    const imported = await api.importReceipt(filename, parsed);
    ctx.ui.formDirty = false;
    ctx.ui.reportSubpage = null;
    await reloadBootstrap(true);
    renderAll();
    showToast(`已导入验证报告 ${imported.id}`, 'success');
    return true;
  }
  if (ds.openReceiptEdit) {
    closeTransientMenus();
    const r = (ctx.data.receipts || []).find((x) => x.id === ds.openReceiptEdit);
    if (r) {
      ctx.ui.formDirty = false;
      ctx.ui.reportSubpage = initReportEditSubpage(r);
      ctx.ui.route = 'reports';
      renderAll();
    }
    return true;
  }
  if (ds.rcpEditPick && ctx.ui.reportSubpage?.mode === 'edit') {
    closeTransientMenus();
    const idx = ds.rcpEditPick.indexOf(':');
    const k = ds.rcpEditPick.slice(0, idx);
    const v = ds.rcpEditPick.slice(idx + 1);
    if (k === 'is_agent_baseline') ctx.ui.reportSubpage.is_agent_baseline = v === '1';
    else {
      ctx.ui.reportSubpage[k] = v;
      if (k === 'campaign_id') ctx.ui.reportSubpage.round_id = '';
    }
    ctx.ui.formDirty = true;
    renderWithPreservation(() => renderPage());
    return true;
  }
  if (ds.submitReceiptEdit && ctx.ui.reportSubpage?.mode === 'edit') {
    const f = ctx.ui.reportSubpage;
    const rid = ds.submitReceiptEdit;
    await api.updateReceipt(rid, {
      phase_tag: f.phase_tag || '',
      campaign_id: f.campaign_id || '',
      round_id: f.round_id || '',
      is_agent_baseline: Boolean(f.is_agent_baseline),
    });
    ctx.ui.formDirty = false;
    ctx.ui.reportSubpage = null;
    await reloadBootstrap(true);
    renderAll();
    showToast('验证报告治理外壳已更新（实测事实列保持不可变锁定）', 'success');
    return true;
  }
  if (ds.confirmBatchDeleteReceipts) {
    const ids = [...(ctx.ui.selectedReportIds || [])];
    if (!ids.length) return true;
    ctx.ui.modal = {
      size: 'sm',
      title: `确认批量删除 ${ids.length} 份验证报告`,
      bodyHtml: `<div class="text-sm text-muted">后端将先一次性核查整批报告是否存在镜像交付或代码演化包引用（若任意一份存在引用将整批返回 HTTP 409 拒绝删除，绝不删一半报错）。确认继续吗？</div>`,
      footerHtml: `
        <button type="button" class="btn btn-danger" data-exec-batch-delete-receipts="1">确认批量删除 (${ids.length})</button>
        <button type="button" class="btn" data-close-overlay="modal">取消</button>
      `,
    };
    renderWithPreservation(() => renderOverlays(ctx));
    return true;
  }
  if (ds.execBatchDeleteReceipts) {
    const ids = [...(ctx.ui.selectedReportIds || [])];
    if (!ids.length) return true;
    const res = await api.batchDeleteReceipts(ids);
    ctx.ui.modal = null;
    ctx.ui.selectedReportIds = [];
    await reloadBootstrap(true);
    renderAll();
    showToast(`已原子批量删除 ${res?.deleted_count ?? ids.length} 份验证报告`, 'success');
    return true;
  }
  if (ds.toggleBaseline) {
    const id = ds.toggleBaseline;
    const cur = ds.currentBaseline === '1';
    await api.toggleBaseline(id, !cur);
    await reloadBootstrap(true);
    showToast(!cur ? `已将 ${id} 设为回归基线` : `已取消 ${id} 基线标记`, 'info');
    return true;
  }
  if (ds.downloadReport) {
    closeTransientMenus();
    const rid = ds.downloadReport;
    const resp = await fetch(`/api/receipts/${encodeURIComponent(rid)}/raw`);
    if (resp.ok) {
      const text = await resp.text();
      triggerFileDownload(`${rid}.receipt.v1.json`, text, 'application/json');
    } else {
      const r = (ctx.data.receipts || []).find((x) => x.id === rid);
      if (r) triggerFileDownload(`${r.id}.json`, JSON.stringify(r, null, 2), 'application/json');
    }
    return true;
  }

  // 10. Issue Knowledge Base (#agent)
  if (ds.issueStatusFilter) { ctx.ui.issueStatusFilter = ds.issueStatusFilter; renderWithPreservation(() => renderPage()); return true; }
  if (ds.issueStageFilter) { ctx.ui.issueStageFilter = ds.issueStageFilter; renderWithPreservation(() => renderPage()); return true; }
  if (ds.issueClearFilter) { ctx.ui.issueStatusFilter = 'all'; ctx.ui.issueStageFilter = 'all'; ctx.ui.issueQuery = ''; renderWithPreservation(() => renderPage()); return true; }
  if (ds.quickIssueStatus) {
    const [iid, nextSt] = ds.quickIssueStatus.split(':');
    const iss = (ctx.data.issues || []).find((x) => x.id === iid);
    if (iss) {
      await api.updateIssue(iid, {
        title: iss.title,
        status: nextSt,
        stage: iss.stage || '',
        server: iss.server || '',
        receipt_id: iss.receipt_id || '',
        tags: iss.tags || [],
        summary: iss.summary || '',
      });
      await reloadBootstrap(true);
      showToast(`已将 ${iid} 状态更新为 ${nextSt}`, 'success');
    }
    return true;
  }
  if (ds.openIssue) { ctx.ui.drawer = { type: 'issue', id: ds.openIssue }; renderWithPreservation(() => renderOverlays(ctx)); return true; }
  if (ds.openIssueForm) {
    const targetId = ds.openIssueForm;
    const existing = targetId !== 'new' ? (ctx.data.issues || []).find((x) => x.id === targetId) : null;
    ctx.ui.drawer = null;
    ctx.ui.formDirty = false;
    ctx.ui.issueSubpageForm = initIssueSubpageForm(existing);
    ctx.ui.route = 'agent';
    renderAll();
    return true;
  }
  if (ds.closeIssueSubpage) {
    guardDirtyNavigation(() => { ctx.ui.formDirty = false; ctx.ui.issueSubpageForm = null; renderAll(); });
    return true;
  }
  if (ds.issueSpPick && ctx.ui.issueSubpageForm) {
    closeTransientMenus();
    const idx = ds.issueSpPick.indexOf(':');
    const k = ds.issueSpPick.slice(0, idx);
    const v = ds.issueSpPick.slice(idx + 1);
    ctx.ui.issueSubpageForm[k] = v;
    ctx.ui.formDirty = true;
    renderWithPreservation(() => renderPage());
    return true;
  }
  if (ds.submitIssueSubpage && ctx.ui.issueSubpageForm) {
    const f = ctx.ui.issueSubpageForm;
    if (!f.title?.trim()) { showToast('请填写问题标题', 'warning'); return true; }
    const tags = (f.tagsText || '').split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean);
    const payload = {
      title: f.title.trim(),
      status: f.status || 'open',
      stage: f.stage || '',
      server: (f.server || '').trim(),
      receipt_id: f.receipt_id || '',
      tags,
      summary: f.body_md || '',
    };
    if (ds.submitIssueSubpage === 'new') await api.createIssue(payload);
    else await api.updateIssue(ds.submitIssueSubpage, payload);
    ctx.ui.formDirty = false;
    ctx.ui.issueSubpageForm = null;
    await reloadBootstrap(true);
    renderAll();
    showToast('问题单已归档至问题知识库', 'success');
    return true;
  }
  if (ds.exportIssueMd) {
    const iss = (ctx.data.issues || []).find((x) => x.id === ds.exportIssueMd);
    if (iss) {
      const md = `---\nid: "${iss.id}"\ntitle: "${iss.title}"\ndate: "${iss.date}"\nstatus: "${iss.status}"\nstage: "${iss.stage}"\nserver: "${iss.server}"\ntags:\n${(iss.tags || []).map((t) => `  - ${t}`).join('\n')}\n---\n\n# [${iss.id}] ${iss.title}\n\n${iss.summary}\n`;
      triggerFileDownload(`${iss.id}.md`, md, 'text/markdown');
    }
    return true;
  }

  // 11. Releases & Evolution Exports (#releases)
  if (ds.releaseTab) { closeTransientMenus(); ctx.ui.releaseTab = ds.releaseTab; renderWithPreservation(() => renderPage()); return true; }
  if (ds.closeReleaseSubpage) {
    guardDirtyNavigation(() => { ctx.ui.formDirty = false; ctx.ui.releaseSubpage = null; renderAll(); });
    return true;
  }
  if (ds.openEvoExportForm) {
    ctx.ui.drawer = null;
    ctx.ui.formDirty = false;
    ctx.ui.releaseTab = 'evolution';
    ctx.ui.releaseSubpage = initEvoExportSubpage(ctx);
    ctx.ui.route = 'releases';
    renderAll();
    return true;
  }
  if (ds.execInspectEvoRepo && ctx.ui.releaseSubpage?.mode === 'evo-export') {
    const f = ctx.ui.releaseSubpage;
    if (!f.repo_path?.trim() && !f.component_version_id) {
      showToast('请先选择绑定演化组件版本，或填写演化 Git 仓库绝对路径', 'warning');
      return true;
    }
    ctx.ui.busyKey = 'inspect-evo-repo';
    renderWithPreservation(() => renderPage());
    const info = await api.inspectEvolutionRepo({
      repo_path: (f.repo_path || '').trim(),
      machine_id: f.machine_id || '',
      base_commit: (f.base_commit || '').trim(),
      campaign_id: f.campaign_id || '',
      component_version_id: f.component_version_id || '',
    });
    ctx.ui.busyKey = null;
    if (ctx.ui.releaseSubpage?.mode === 'evo-export') {
      ctx.ui.releaseSubpage.inspected = info;
      if (!f.base_commit && info.baseCommit) f.base_commit = info.baseCommit;
      if (!f.remote_url && info.remoteUrl) f.remote_url = info.remoteUrl;
    }
    renderWithPreservation(() => renderPage());
    showToast(`识别到 ${info.commitCount} 个新增提交（${info.branch}）`, 'success');
    return true;
  }
  if (ds.submitEvoExport && ctx.ui.releaseSubpage?.mode === 'evo-export') {
    const f = ctx.ui.releaseSubpage;
    if (!f.receipt_id) { showToast('必须绑定已人工签核通过的验证报告', 'warning'); return true; }
    if (!f.name?.trim()) { showToast('请填写演化成果名称', 'warning'); return true; }
    if (!f.repo_path?.trim() && !f.component_version_id) {
      showToast('请选择绑定演化组件版本，或填写演化 Git 仓库绝对路径', 'warning');
      return true;
    }
    ctx.ui.busyKey = 'submit-evo-export';
    renderWithPreservation(() => renderPage());
    // Fail-Closed: mandatory approved ReceiptV1 binding without privacy bypass
    const created = await api.createEvolutionExport({
      name: f.name.trim(),
      component: f.component || 'xengine',
      campaign_id: f.campaign_id || '',
      component_version_id: f.component_version_id || '',
      machine_id: f.machine_id || '',
      repo_path: (f.repo_path || '').trim(),
      base_commit: (f.base_commit || '').trim(),
      export_mode: f.export_mode || 'offline_bundle',
      receipt_id: f.receipt_id,
      remote_url: (f.remote_url || '').trim(),
      target_branch: (f.target_branch || '').trim(),
      created_by: (f.created_by || '杨家玮').trim(),
    });
    ctx.ui.busyKey = null;
    ctx.ui.formDirty = false;
    ctx.ui.releaseSubpage = null;
    ctx.ui.releaseTab = 'evolution';
    await reloadBootstrap(true);
    ctx.ui.drawer = { type: 'evo-export-detail', id: created.id };
    renderAll();
    showToast(created.export_mode === 'online_push' ? `已通过隐私门禁并推送分支 ${created.pushed_ref}` : '离线代码演化成果包已生成，可立即下载', 'success');
    return true;
  }
  if (ds.openEvoExportDetail) {
    closeTransientMenus();
    ctx.ui.drawer = { type: 'evo-export-detail', id: ds.openEvoExportDetail };
    renderWithPreservation(() => renderOverlays(ctx));
    return true;
  }
  if (ds.openReleaseForm) {
    ctx.ui.drawer = null;
    ctx.ui.formDirty = false;
    ctx.ui.releaseTab = 'images';
    ctx.ui.releaseSubpage = initReleaseImageSubpage(ctx);
    ctx.ui.route = 'releases';
    renderAll();
    return true;
  }
  if (ds.submitRelease && ctx.ui.releaseSubpage?.mode === 'release-image') {
    const f = ctx.ui.releaseSubpage;
    if (!f.receipt_id || !f.machine_id || !f.tag?.trim()) {
      showToast('请完整选择已签核报告、构建算力机与语义化版本 Tag', 'warning');
      return true;
    }
    const created = await api.createRelease({
      tag: f.tag.trim(),
      name: (f.name || '').trim(),
      campaign_id: f.campaign_id || '',
      receipt_id: f.receipt_id,
      machine_id: f.machine_id,
      registry: (f.registry || '').trim(),
      base_image_uri: (f.base_image_uri || '').trim(),
      published_by: (f.published_by || '杨家玮').trim(),
      push_now: false,
    });
    ctx.ui.formDirty = false;
    ctx.ui.releaseSubpage = null;
    ctx.ui.releaseTab = 'images';
    await reloadBootstrap(true);
    ctx.ui.drawer = { type: 'release-detail', id: created.id };
    renderAll();
    _hasActiveWork = true;
    scheduleNextPoll(1500);
    showToast(`已启动 Dry-Run 隐私扫描与许可边界校验 (${created.tag})`, 'success');
    return true;
  }
  if (ds.openReleaseDetail) {
    closeTransientMenus();
    ctx.ui.drawer = { type: 'release-detail', id: ds.openReleaseDetail };
    renderWithPreservation(() => renderOverlays(ctx));
    return true;
  }
  if (ds.confirmPublishRelease) {
    const relId = ds.confirmPublishRelease;
    const tag = ds.targetName || relId;
    ctx.ui.modal = {
      size: 'sm',
      title: '确认正式构建并推送 OCI 镜像',
      bodyHtml: `<div class="text-sm text-muted">将在构建机执行 <code class="font-mono">publish_release_image.py --push --confirm-publish</code>，为已通过 Dry-Run 校验的版本 <strong>${escapeHtml(tag)}</strong> 执行真实镜像构建与推送。</div>`,
      footerHtml: `
        <button type="button" class="btn btn-primary" data-exec-publish-release="${escapeHtml(relId)}">确认构建并推送</button>
        <button type="button" class="btn" data-close-overlay="modal">取消</button>
      `,
    };
    renderWithPreservation(() => renderOverlays(ctx));
    return true;
  }
  if (ds.execPublishRelease) {
    const relId = ds.execPublishRelease;
    await api.publishReleaseNow(relId);
    ctx.ui.modal = null;
    await reloadBootstrap(true);
    ctx.ui.drawer = { type: 'release-detail', id: relId };
    renderAll();
    _hasActiveWork = true;
    scheduleNextPoll(1500);
    showToast('已触发正式镜像构建与推送', 'success');
    return true;
  }
  if (ds.downloadCompose) {
    const rel = (ctx.data.releases || []).find((x) => x.id === ds.downloadCompose);
    if (rel?.compose_yaml) triggerFileDownload(`docker-compose.${rel.tag}.yaml`, rel.compose_yaml, 'text/yaml');
    return true;
  }

  // 12. Unified Delete Confirmation & Execution
  if (ds.confirmDelete) {
    closeTransientMenus();
    const raw = ds.confirmDelete;
    if (raw.includes(':')) {
      const idx = raw.indexOf(':');
      const k = raw.slice(0, idx);
      const tid = raw.slice(idx + 1);
      openDeleteModal(k, tid, ds.deleteLabel || ds.targetName || tid);
    } else {
      openDeleteModal(raw, ds.targetId, ds.targetName || ds.targetId);
    }
    return true;
  }
  if (ds.execDelete) {
    const kind = ds.execDelete;
    const id = ds.deleteId;
    if (kind === 'machine') await api.deleteMachine(id);
    else if (kind === 'weight') await api.deleteWeight(id);
    else if (kind === 'provider') await api.deleteProvider(id);
    else if (kind === 'aimodel') await api.deleteAiModel(id);
    else if (kind === 'issue') await api.deleteIssue(id);
    else if (kind === 'component') await api.deleteComponent(id);
    else if (kind === 'image') await api.deleteImage(id);
    else if (kind === 'offline_env') await api.deleteOfflineEnv(id);
    else if (kind === 'campaign') {
      await api.deleteCampaign(id);
      if (ctx.ui.activeCampaignId === id) ctx.ui.activeCampaignId = null;
      if (ctx.ui.campaignForm?.editId === id) ctx.ui.campaignForm = null;
      if (ctx.ui.releaseContext?.campaignId === id) ctx.ui.releaseContext = null;
    }
    else if (kind === 'competitor') {
      const [cid, compId] = String(id).split(':');
      await api.deleteCampaignCompetitor(cid, compId);
    } else if (kind === 'round') {
      const [cid, rid] = String(id).split(':');
      await api.deleteCampaignRound(cid, rid);
    } else if (kind === 'suite') await api.deleteSuite(id);
    else if (kind === 'receipt') {
      await api.deleteReceipt(id);
      ctx.ui.selectedReportIds = (ctx.ui.selectedReportIds || []).filter((x) => x !== id);
    } else if (kind === 'task') await api.deleteTask(id);
    else if (kind === 'sandbox') await api.deleteSandbox(id);
    else if (kind === 'release') await api.deleteRelease(id);
    else if (kind === 'evolution_export') await api.deleteEvolutionExport(id);
    ctx.ui.modal = null;
    ctx.ui.drawer = null;
    await reloadBootstrap(true);
    renderAll();
    showToast('已删除记录', 'success');
    return true;
  }

  return false;
}

document.addEventListener('click', async (e) => {
  // Direct backdrop click closes overlay
  if (e.target instanceof Element && e.target.dataset?.backdropClose) {
    if (e.target.dataset.backdropClose === 'modal') ctx.ui.modal = null;
    else ctx.ui.drawer = null;
    renderWithPreservation(() => renderOverlays(ctx));
    return;
  }

  // Close open picker popovers / row menus when clicking outside (including portaled #popover-root)
  const fromRowMenu = Boolean(e.target instanceof Element && e.target.closest('.row-more-menu'));
  if (e.target instanceof Element) {
    const insidePopover = e.target.closest('.searchable-picker-popover-wrap, .searchable-picker-popover');
    const insideRowMenu = e.target.closest('.row-more-wrap, .row-more-menu');
    if (!insidePopover && !insideRowMenu && closeTransientMenus()) {
      renderWithPreservation(() => renderPage());
    }
  }

  try {
    let cur = e.target instanceof Element ? e.target : null;
    while (cur && cur !== document.body) {
      // eslint-disable-next-line no-await-in-loop
      const handled = await dispatchClickAction(cur);
      if (handled) {
        if (fromRowMenu && ctx.ui.openRowMenuId) {
          ctx.ui.openRowMenuId = '';
          const popRoot = document.getElementById('popover-root');
          if (popRoot) popRoot.innerHTML = '';
        }
        return;
      }
      cur = cur.parentElement;
    }
  } catch (err) {
    ctx.ui.busyKey = null;
    try {
      renderWithPreservation(() => {
        renderPage();
        renderOverlays(ctx);
      });
    } catch (_renderErr) {
      ctx.ui.drawer = null;
      ctx.ui.modal = null;
      renderOverlays(ctx);
    }
    showToast(`操作失败：${err.message || err}`, 'error', 4800);
  }
});

// ── 100% Controlled Input & Change Event Bindings (U5.1) ──

document.addEventListener('input', (e) => {
  const t = e.target;
  if (!(t instanceof Element)) return;
  const ds = t.dataset;

  // SearchablePillPicker search input
  if (ds.pickerSearch) {
    const pid = ds.pickerSearch;
    ctx.ui.pickers[pid] = { ...(ctx.ui.pickers[pid] || {}), q: t.value };
    renderWithPreservation(() => renderPage());
    return;
  }

  // List filter search boxes (rerender with full focus & cursor preservation)
  if (ds.mfSearch) { ctx.ui.machineFilters.q = t.value; renderWithPreservation(() => renderPage()); return; }
  if (ds.matrixSearch) { ctx.ui.matrixQuery = t.value; renderWithPreservation(() => renderPage()); return; }
  if (ds.wfSearch) { ctx.ui.weightFilters.q = t.value; renderWithPreservation(() => renderPage()); return; }
  if (ds.aiSearch) { ctx.ui.aiQuery = t.value; renderWithPreservation(() => renderPage()); return; }
  if (ds.discoverSearch && ctx.ui.aiSubpage?.mode === 'discover-models') {
    ctx.ui.aiSubpage.query = t.value;
    renderWithPreservation(() => renderPage());
    return;
  }
  if (ds.rfSearch) { ctx.ui.reportFilters.q = t.value; renderWithPreservation(() => renderPage()); return; }
  if (ds.reviewSearch) { ctx.ui.reviewQuery = t.value; renderWithPreservation(() => renderPage()); return; }
  if (ds.issueSearch) { ctx.ui.issueQuery = t.value; renderWithPreservation(() => renderPage()); return; }

  // Controlled Review Workbench & Agent Live Steer / Resume Inputs
  if (ds.reviewNoteInput) {
    ctx.ui.reviewNotes[ds.reviewNoteInput] = t.value;
    return;
  }
  if (ds.reviewChatInput) {
    ctx.ui.reviewChats[ds.reviewChatInput] = t.value;
    return;
  }
  if (ds.day0SteerInput) {
    ctx.ui.steerDrafts[ds.day0SteerInput] = t.value;
    return;
  }
  if (ds.resumeInstruction) {
    ctx.ui.resumeDraft = ctx.ui.resumeDraft || {};
    ctx.ui.resumeDraft.instruction = t.value;
    return;
  }
  if (ds.deadEndField) {
    ctx.ui.deadEndDraft = t.value;
    return;
  }

  // Generic Subpage Form Inputs: data-sp-form="machineSubpage" data-sp-field="name"
  if (ds.spForm && ds.spField && ctx.ui[ds.spForm]) {
    ctx.ui[ds.spForm][ds.spField] = t.value;
    ctx.ui.formDirty = true;
    return;
  }

  // Issue Subpage Form (live markdown preview updates smoothly with focus preservation)
  if (ds.issueSpField && ctx.ui.issueSubpageForm) {
    ctx.ui.issueSubpageForm[ds.issueSpField] = t.value;
    ctx.ui.formDirty = true;
    renderWithPreservation(() => renderPage());
    return;
  }

  // Tasks, Campaign Live Sizing & Suite Builder Inputs
  if (ds.taskField && ctx.ui.taskForm) {
    ctx.ui.taskForm[ds.taskField] = t.type === 'checkbox' ? t.checked : t.value;
    if (ds.taskField === 'name') ctx.ui.taskForm.nameTouched = true;
    ctx.ui.formDirty = true;
    return;
  }
  if (ds.sizingField && ctx.ui.campaignForm?.sizing_config) {
    ctx.ui.campaignForm.sizing_config[ds.sizingField] = t.value === '' ? null : (Number(t.value) || t.value);
    ctx.ui.formDirty = true;
    renderWithPreservation(() => renderPage());
    return;
  }
  if (ds.offloadField && ctx.ui.campaignForm?.offload_config) {
    const [tier, field] = ds.offloadField.split(':');
    if (ctx.ui.campaignForm.offload_config[tier]) {
      ctx.ui.campaignForm.offload_config[tier][field] = t.value;
      ctx.ui.formDirty = true;
      renderWithPreservation(() => renderPage());
    }
    return;
  }
  if (ds.subform && ds.subField) {
    const sf = ds.subform === 'campaign'
      ? ctx.ui.campaignForm
      : ds.subform === 'competitor'
        ? ctx.ui.competitorForm
        : ctx.ui.roundForm;
    if (sf) {
      sf[ds.subField] = t.value;
      ctx.ui.formDirty = true;
      if (ds.subform === 'campaign' && ['target_context_len', 'target_concurrency', 'target_gpu_count'].includes(ds.subField)) {
        renderWithPreservation(() => renderPage());
      }
    }
    return;
  }
  if (ds.suiteField && ctx.ui.suiteForm) {
    ctx.ui.suiteForm[ds.suiteField] = t.value;
    ctx.ui.formDirty = true;
    renderWithPreservation(() => renderPage());
    return;
  }
  if (ds.suiteGateField && ctx.ui.suiteForm) {
    const [cid, field] = ds.suiteGateField.split(':');
    const g = (ctx.ui.suiteForm.gates || []).find((x) => x.case_id === cid);
    if (g) {
      g[field] = Number(t.value) || 0;
      ctx.ui.formDirty = true;
      renderWithPreservation(() => renderPage());
    }
    return;
  }
  if (ds.suiteCgateField && ctx.ui.suiteForm) {
    const [idxStr, field] = ds.suiteCgateField.split(':');
    const g = (ctx.ui.suiteForm.gates || [])[Number(idxStr)];
    if (g) {
      if (field === 'case_id' || field === 'prompt' || field === 'expected_substring') g[field] = t.value;
      else g[field] = Number(t.value) || 0;
      ctx.ui.formDirty = true;
      renderWithPreservation(() => renderPage());
    }
    return;
  }
  if (ds.suiteScField && ctx.ui.suiteForm) {
    const [idxStr, field] = ds.suiteScField.split(':');
    const sc = (ctx.ui.suiteForm.scenarios || [])[Number(idxStr)];
    if (sc) {
      if (field === 'title' || field === 'scenario_id') sc[field] = t.value;
      else if (field === 'arrival_rate_rps') sc[field] = t.value === '' ? null : Number(t.value);
      else sc[field] = Number(t.value) || 0;
      if (field === 'input_tokens' && sc.input_tokens > 0) {
        sc._orig_by_conc = {};
        const concs = normalizeScenarioConcurrencies(sc);
        sc.title = concs.length === 1 ? buildSuiteScenarioTitle(sc, concs[0]) : '';
        sc.scenario_id = concs.length === 1 ? `sc_${Number(idxStr) + 1}_${sc.input_tokens}_c${concs[0]}` : '';
      }
      ctx.ui.formDirty = true;
      renderWithPreservation(() => renderPage());
    }
    return;
  }
  if (ds.suiteAtField && ctx.ui.suiteForm?.agent_trace) {
    ctx.ui.suiteForm.agent_trace[ds.suiteAtField] = t.value === '' ? null : Number(t.value);
    ctx.ui.formDirty = true;
    renderWithPreservation(() => renderPage());
  }
});

document.addEventListener('change', (e) => {
  const t = e.target;
  if (!(t instanceof Element)) return;
  const ds = t.dataset;

  if (ds.toggleCompCompare) {
    const vid = ds.toggleCompCompare;
    const prev = (ctx.ui.compCompareIds || []).filter((x) => x !== vid);
    ctx.ui.compCompareIds = t.checked ? [...prev.slice(-1), vid] : prev;
    renderWithPreservation(() => renderPage());
    return;
  }
  if (ds.spCheck) {
    const [spKey, field] = ds.spCheck.split(':');
    if (ctx.ui[spKey]) {
      ctx.ui[spKey][field] = Boolean(t.checked);
      ctx.ui.formDirty = true;
    }
    return;
  }
  if (ds.reviewKeepSbx) {
    ctx.ui.reviewKeepSandbox30m = Boolean(t.checked);
    renderWithPreservation(() => renderPage());
    return;
  }
  if (ds.toggleDiscoverModel && ctx.ui.aiSubpage?.mode === 'discover-models') {
    const mid = ds.toggleDiscoverModel;
    const set = new Set(ctx.ui.aiSubpage.selectedIds || []);
    if (t.checked) set.add(mid);
    else set.delete(mid);
    ctx.ui.aiSubpage.selectedIds = Array.from(set);
    renderWithPreservation(() => renderPage());
    return;
  }
  if (ds.toggleScanImg && ctx.ui.compSubpage?.mode === 'image-scan') {
    const uri = ds.toggleScanImg;
    const set = new Set(ctx.ui.compSubpage.selectedUris || []);
    if (t.checked) set.add(uri);
    else set.delete(uri);
    ctx.ui.compSubpage.selectedUris = Array.from(set);
    renderWithPreservation(() => renderPage());
    return;
  }
  if (ds.toggleReportSel) {
    const id = ds.toggleReportSel;
    if (t.checked) {
      if (!ctx.ui.selectedReportIds.includes(id)) ctx.ui.selectedReportIds.push(id);
    } else {
      ctx.ui.selectedReportIds = ctx.ui.selectedReportIds.filter((x) => x !== id);
    }
    renderWithPreservation(() => renderPage());
    return;
  }
  if (ds.toggleReportSelAll) {
    const f = ctx.ui.reportFilters;
    const visibleIds = (ctx.data.receipts || []).filter((r) => {
      if (f.tab === 'passed' && r.gatesPassed !== true) return false;
      if (f.tab === 'failed' && r.gatesPassed !== false) return false;
      if (f.tab === 'signed' && r.signoff?.status !== 'approved') return false;
      if (f.tab === 'baseline' && !r.isAgentBaseline) return false;
      if (f.schema !== 'all' && r.schema !== f.schema) return false;
      if (f.q && !`${r.id} ${r.engine} ${r.version} ${r.model} ${r.hardware} ${r.suiteId || ''} ${r.sourceFile}`.toLowerCase().includes(f.q.toLowerCase())) return false;
      return true;
    }).map((r) => r.id);
    if (t.checked) {
      const merged = new Set([...(ctx.ui.selectedReportIds || []), ...visibleIds]);
      ctx.ui.selectedReportIds = Array.from(merged);
    } else {
      const visSet = new Set(visibleIds);
      ctx.ui.selectedReportIds = (ctx.ui.selectedReportIds || []).filter((id) => !visSet.has(id));
    }
    renderWithPreservation(() => renderPage());
    return;
  }
  if (ds.taskField && ctx.ui.taskForm && t.type === 'checkbox') {
    ctx.ui.taskForm[ds.taskField] = Boolean(t.checked);
    ctx.ui.formDirty = true;
    renderWithPreservation(() => renderPage());
  }
});

// Keyboard accessibility: Escape closes open popovers, menus, modals, or drawers
window.addEventListener('scroll', repositionOpenPopovers, true);
window.addEventListener('resize', repositionOpenPopovers);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (closeTransientMenus()) {
      renderWithPreservation(() => renderPage());
      return;
    }
    if (ctx.ui.modal) {
      ctx.ui.modal = null;
      renderWithPreservation(() => renderOverlays(ctx));
      return;
    }
    if (ctx.ui.drawer) {
      closeAllOverlays(ctx);
    }
  }
  if (e.key === 'Enter' && e.target instanceof Element) {
    if (e.target.dataset?.day0SteerInput) {
      e.preventDefault();
      const btn = document.querySelector(`[data-send-day0-steer="${CSS.escape(e.target.dataset.day0SteerInput)}"]`);
      if (btn) btn.click();
    } else if (e.target.id === 'review-chat-input') {
      e.preventDefault();
      const btn = document.querySelector('[data-send-real-chat]');
      if (btn) btn.click();
    }
  }
});

document.getElementById('sidebar-toggle-btn')?.addEventListener('click', () => {
  if (window.innerWidth <= 1024) ctx.ui.mobileMenuOpen = !ctx.ui.mobileMenuOpen;
  else ctx.ui.sidebarCollapsed = !ctx.ui.sidebarCollapsed;
  renderTopbar();
});

document.getElementById('mobile-backdrop')?.addEventListener('click', () => {
  ctx.ui.mobileMenuOpen = false;
  renderTopbar();
});

document.getElementById('topbar-theme-btn')?.addEventListener('click', () => {
  ctx.ui.theme = ctx.ui.theme === 'dark' ? 'light' : 'dark';
  localStorage.setItem('xforge_theme', ctx.ui.theme);
  renderAll();
});

const resetBtn = document.getElementById('topbar-reset-btn');
if (resetBtn) {
  resetBtn.title = '同步数据库最新数据';
  resetBtn.innerHTML = `${icon('refresh', 14)} <span>刷新数据</span>`;
  resetBtn.addEventListener('click', () => reloadBootstrap());
}

window.addEventListener('hashchange', () => {
  if (_suppressHashChange) return;
  applyHashToState(window.location.hash);
  renderAll();
});

// Boot application: parse initial deep-link hash, render shell, and load SQLite bootstrap
applyHashToState(window.location.hash);
renderAll();
reloadBootstrap();
