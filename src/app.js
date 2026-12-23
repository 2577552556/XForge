// XForge Main Application Controller — Full Phase 1 Real FastAPI + SQLite Integration
import { icon } from './components/icons.js';
import { closeAllOverlays, renderOverlays, showToast } from './components/overlays.js';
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
import { renderReview } from './pages/review.js';
import { renderTasks } from './pages/tasks.js';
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
      { id: 'tasks', label: '任务流水线', icon: 'pipelines', groupTitle: '任务与验收', badgeKey: 'runningTasks', badgeInfo: true },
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

const ctx = {
  data: {
    serverTimeUtc: '',
    machines: [],
    weights: [],
    providers: [],
    aiModels: [],
    roleBindings: [],
    componentVersions: [],
    baseImages: [],
    tasks: [],
    receipts: [],
    issues: [],
    supportMatrix: [],
    profiles: [],
    dockerfiles: [],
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
    compTab: 'xengine',
    imgCheckMachineId: '',
    imgCheckResults: {},
    taskFilter: 'all',
    reportFilters: { tab: 'all', schema: 'all', q: '' },
    selectedReportIds: [],
    reviewSelectedId: null,
    reviewQuery: '',
    sandboxEndpoint: localStorage.getItem('xforge_sandbox_endpoint') || '',
    sandboxModel: localStorage.getItem('xforge_sandbox_model') || '',
    chatHistory: {},
    issueQuery: '',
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
        const active = ctx.ui.route === item.id;
        const cnt = item.badgeKey ? badges[item.badgeKey] : 0;
        return `
          <button type="button" class="nav-item ${active ? 'active' : ''}" data-nav="${item.id}" title="${escapeHtml(item.label)}" aria-current="${active ? 'page' : 'false'}">
            ${icon(item.icon, 16)}
            <span class="nav-item-label">${escapeHtml(item.label)}</span>
            ${cnt ? `<span class="nav-item-badge ${item.badgeInfo ? 'is-info' : ''}">${cnt}</span>` : ''}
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

function navigate(routeId) {
  if (!ALL_NAV_ITEMS.some((i) => i.id === routeId)) return;
  ctx.ui.route = routeId;
  ctx.ui.mobileMenuOpen = false;
  if (window.location.hash !== `#${routeId}`) history.replaceState(null, '', `#${routeId}`);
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

  const el = e.target.closest('[data-nav],[data-reload-all],[data-close-overlay],[data-drawer-tab],[data-copy],[data-compute-tab],[data-mf-backend],[data-open-machine-form],[data-open-machine-detail],[data-submit-machine],[data-probe-machine],[data-wf-status],[data-open-weight-form],[data-open-weight-detail],[data-submit-weight],[data-inspect-weight],[data-open-scan-weights],[data-exec-scan-weights],[data-import-scanned-weight],[data-ai-tab],[data-open-provider-form],[data-submit-provider],[data-test-provider],[data-open-aimodel-form],[data-submit-aimodel],[data-toggle-aimodel],[data-test-aimodel],[data-comp-tab],[data-open-comp-form],[data-submit-comp],[data-resolve-comp],[data-set-default-comp],[data-open-image-form],[data-submit-image],[data-set-default-img],[data-exec-check-images],[data-tf-tab],[data-open-task-form],[data-submit-task],[data-open-task-detail],[data-cancel-task],[data-rf-tab],[data-rf-clear],[data-clear-report-sel],[data-open-compare],[data-open-receipt],[data-open-import-receipt],[data-submit-import-receipt],[data-toggle-baseline],[data-download-report],[data-goto-review],[data-select-review],[data-signoff-approve],[data-record-issue],[data-send-real-chat],[data-open-issue],[data-open-issue-form],[data-submit-issue],[data-export-issue-md],[data-confirm-delete],[data-exec-delete],[data-toggle-theme],[data-set-brand]');
  if (!el) return;

  try {
    if (el.dataset.nav) { navigate(el.dataset.nav); return; }
    if (el.dataset.reloadAll) { await reloadBootstrap(); showToast('已刷新服务端最新数据', 'info'); return; }
    if (el.dataset.closeOverlay) {
      if (el.dataset.closeOverlay === 'modal') ctx.ui.modal = null;
      else ctx.ui.drawer = null;
      renderOverlays(ctx);
      return;
    }
    if (el.dataset.drawerTab && ctx.ui.drawer) { ctx.ui.drawer.tab = el.dataset.drawerTab; renderOverlays(ctx); return; }
    if (el.dataset.copy) { navigator.clipboard?.writeText(el.dataset.copy).catch(() => {}); showToast('已复制到剪贴板', 'success'); return; }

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

    // 4. AI Providers & Models CRUD + Test
    if (el.dataset.aiTab) { ctx.ui.aiTab = el.dataset.aiTab; renderPage(); return; }
    if (el.dataset.openProviderForm) { ctx.ui.drawer = { type: 'provider-form', id: el.dataset.openProviderForm }; renderOverlays(ctx); return; }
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

    // Component Versions & Base Images
    if (el.dataset.compTab) { ctx.ui.compTab = el.dataset.compTab; renderPage(); return; }
    if (el.dataset.openCompForm) { ctx.ui.drawer = { type: 'comp-form', id: el.dataset.openCompForm, kind: el.dataset.compKind }; renderOverlays(ctx); return; }
    if (el.dataset.submitComp) {
      const f = ctx.ui.drawer?.form;
      if (!f?.name?.trim() || !f?.repo_url?.trim() || !f?.git_ref?.trim()) { showToast('请完整填写版本别名、仓库地址与 Git Ref', 'warning'); return; }
      const isNew = el.dataset.submitComp === 'new';
      const payload = { component: f.component, name: f.name.trim(), repo_url: f.repo_url.trim(), git_ref: f.git_ref.trim(), is_default: Boolean(f.is_default), notes: (f.notes || '').trim() };
      if (isNew) { payload.auto_resolve = Boolean(f.auto_resolve); await api.createComponent(payload); }
      else await api.updateComponent(el.dataset.submitComp, payload);
      ctx.ui.drawer = null;
      await reloadBootstrap(true);
      showToast('组件版本配置已保存', 'success');
      return;
    }
    if (el.dataset.resolveComp) {
      const id = el.dataset.resolveComp;
      ctx.ui.busyKey = `resolve:${id}`;
      renderAll();
      const res = await api.resolveComponent(id);
      ctx.ui.busyKey = null;
      await reloadBootstrap(true);
      showToast(res.ok ? `已解析最新 Commit SHA：${res.sha.slice(0, 12)}` : `解析失败：${res.error}`, res.ok ? 'success' : 'error');
      return;
    }
    if (el.dataset.setDefaultComp) {
      await api.updateComponent(el.dataset.setDefaultComp, { is_default: true });
      await reloadBootstrap(true);
      showToast('已设为该组件默认版本', 'success');
      return;
    }
    if (el.dataset.openImageForm) { ctx.ui.drawer = { type: 'image-form', id: el.dataset.openImageForm }; renderOverlays(ctx); return; }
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

    // Pipeline Tasks
    if (el.dataset.tfTab) { ctx.ui.taskFilter = el.dataset.tfTab; renderPage(); return; }
    if (el.dataset.openTaskForm) { ctx.ui.drawer = { type: 'task-form' }; renderOverlays(ctx); return; }
    if (el.dataset.openTaskDetail) { ctx.ui.drawer = { type: 'task-detail', id: el.dataset.openTaskDetail }; renderOverlays(ctx); return; }
    if (el.dataset.submitTask) {
      const f = ctx.ui.drawer?.form;
      if (!f?.name?.trim() || !f?.machine_id || !f?.weight_id) { showToast('请完整填写任务名、算力机与模型权重', 'warning'); return; }
      const created = await api.createTask({
        name: f.name.trim(),
        task_mode: f.task_mode,
        machine_id: f.machine_id,
        gpu_indices: (f.gpu_indices || '0').trim(),
        weight_id: f.weight_id,
        base_image_id: f.base_image_id || null,
        xengine_version_id: f.xengine_version_id || null,
        evolith_version_id: f.evolith_version_id || null,
        evalith_version_id: f.evalith_version_id || null,
        baseline_receipt_id: f.baseline_receipt_id || null,
        sandbox_endpoint: (f.sandbox_endpoint || '').trim(),
      });
      await reloadBootstrap(true);
      ctx.ui.drawer = { type: 'task-detail', id: created.id };
      navigate('tasks');
      showToast(`任务 ${created.id} 已启动，正在实时回传 SSH 日志`, 'success');
      return;
    }
    if (el.dataset.cancelTask) {
      await api.cancelTask(el.dataset.cancelTask);
      await reloadBootstrap(true);
      showToast('已发送任务终止指令', 'warning');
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
      const r = ctx.data.receipts.find((x) => x.id === el.dataset.downloadReport);
      if (r) triggerFileDownload(`${r.id}.json`, JSON.stringify(r, null, 2), 'application/json');
      return;
    }

    if (el.dataset.gotoReview) { ctx.ui.drawer = null; ctx.ui.reviewSelectedId = el.dataset.gotoReview; navigate('review'); return; }
    if (el.dataset.selectReview) { ctx.ui.reviewSelectedId = el.dataset.selectReview; renderPage(); return; }

    if (el.dataset.signoffApprove) {
      const id = el.dataset.signoffApprove;
      const reviewer = (document.getElementById('review-signer-input')?.value || '杨家玮').trim();
      const note = (document.getElementById('review-feedback-box')?.value || '').trim();
      await api.signoffReceipt(id, { status: 'approved', reviewer, note, bind_baseline: true });
      await reloadBootstrap(true);
      showToast(`已签核通过 ${id} 并绑定为下轮基线（已写入 SQLite）`, 'success');
      return;
    }

    if (el.dataset.recordIssue) {
      const id = el.dataset.recordIssue;
      const r = ctx.data.receipts.find((x) => x.id === id);
      const reviewer = (document.getElementById('review-signer-input')?.value || '杨家玮').trim();
      const note = (document.getElementById('review-feedback-box')?.value || '').trim();
      const server = document.getElementById('review-server-select')?.value || '';
      if (!note) { showToast('请先填写问题现象再退回建档', 'warning'); return; }
      await api.signoffReceipt(id, { status: 'rejected', reviewer, note, bind_baseline: false });
      const created = await api.createIssue({
        title: `[验收反馈] ${r ? `${r.model} (${r.id})` : id}: ${note.slice(0, 52)}`,
        status: 'open',
        stage: 'stage-eval',
        server: server || r?.hardware || '',
        receipt_id: id,
        tags: [r?.engine || 'xengine', 'human-review', 'evalith'].filter(Boolean),
        summary: note,
      });
      await reloadBootstrap(true);
      navigate('agent');
      showToast(`已退回并创建问题单 ${created.id}`, 'success');
      return;
    }

    if (el.dataset.sendRealChat) {
      const rid = el.dataset.sendRealChat;
      const endpoint = (document.getElementById('sandbox-endpoint-input')?.value || '').trim();
      const model = (document.getElementById('sandbox-model-input')?.value || '').trim();
      const prompt = (document.getElementById('review-chat-input')?.value || '').trim();
      ctx.ui.sandboxEndpoint = endpoint;
      ctx.ui.sandboxModel = model;
      localStorage.setItem('xforge_sandbox_endpoint', endpoint);
      localStorage.setItem('xforge_sandbox_model', model);
      if (!endpoint || !prompt) { showToast('请填写沙箱 Base URL 和测试提示词', 'warning'); return; }
      if (!ctx.ui.chatHistory[rid]) ctx.ui.chatHistory[rid] = [];
      ctx.ui.chatHistory[rid].push({ role: 'user', text: prompt });
      ctx.ui.busyKey = 'sandbox';
      renderPage();
      try {
        const res = await api.sandboxChat({ endpoint, model, prompt });
        const meta = `真实响应 ${res.elapsedMs}ms${res.usage ? ` · prompt=${res.usage.prompt_tokens} · completion=${res.usage.completion_tokens}` : ''}`;
        ctx.ui.chatHistory[rid].push({ role: 'assistant', text: res.content || '(空响应)', meta });
      } catch (err) {
        ctx.ui.chatHistory[rid].push({ role: 'assistant', text: `调用失败：${err.message}`, meta: `后端代理报错` });
      } finally {
        ctx.ui.busyKey = null;
        renderPage();
      }
      return;
    }

    // 9. Issues CRUD
    if (el.dataset.openIssue) { ctx.ui.drawer = { type: 'issue', id: el.dataset.openIssue }; renderOverlays(ctx); return; }
    if (el.dataset.openIssueForm) { ctx.ui.drawer = { type: 'issue-form', id: el.dataset.openIssueForm }; renderOverlays(ctx); return; }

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
      openDeleteModal(el.dataset.confirmDelete, el.dataset.targetId, el.dataset.targetName);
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
      else if (kind === 'task') await api.deleteTask(id);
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
  if (t.dataset.rfSearch) { ctx.ui.reportFilters.q = t.value; renderPage(); restoreFocus('[data-rf-search]', t.value.length); return; }
  if (t.dataset.reviewSearch) { ctx.ui.reviewQuery = t.value; renderPage(); restoreFocus('[data-review-search]', t.value.length); return; }
  if (t.dataset.issueSearch) { ctx.ui.issueQuery = t.value; renderPage(); restoreFocus('[data-issue-search]', t.value.length); return; }
  if (t.dataset.formField && ctx.ui.drawer?.form) {
    ctx.ui.drawer.form[t.dataset.formField] = t.value;
  }
});

document.addEventListener('change', async (e) => {
  const t = e.target;
  try {
    if (t.dataset.mfAuth) { ctx.ui.machineFilters.auth = t.value; renderPage(); return; }
    if (t.dataset.wfMachine) { ctx.ui.weightFilters.machineId = t.value; renderPage(); return; }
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
    if (t.dataset.formField && ctx.ui.drawer?.form) {
      ctx.ui.drawer.form[t.dataset.formField] = t.value;
      if (['connection_mode', 'ssh_auth_type', 'task_mode', 'machine_id'].includes(t.dataset.formField)) renderOverlays(ctx);
      return;
    }
    if (t.dataset.formCheck && ctx.ui.drawer?.form) {
      ctx.ui.drawer.form[t.dataset.formCheck] = t.checked;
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
  renderAll();
});

renderAll();
reloadBootstrap();

// Live 2s polling while any pipeline task is active (pauses when tab hidden, §1 frontend-architecture)
setInterval(async () => {
  if (document.hidden) return;
  const hasRunning = (ctx.data.tasks || []).some((t) => ['queued', 'running'].includes(t.status));
  if (!hasRunning) return;
  try {
    const fresh = await api.bootstrap();
    ctx.data = fresh;
    if (ctx.ui.route === 'tasks' || ctx.ui.route === 'dashboard') renderPage();
    if (ctx.ui.drawer?.type === 'task-detail') renderOverlays(ctx);
    renderSidebar();
  } catch (_) {}
}, 2000);
