// XForge Application Controller — 100% Real Workspace Data (Zero Fabricated Mock Records)
import { icon } from './components/icons.js';
import { closeAllOverlays, renderOverlays, showToast } from './components/overlays.js';
import { escapeHtml } from './components/primitives.js';
import { fetchRealData, loadUserRecords, resetUserRecords, saveUserRecords } from './data/store.js';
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
      { id: 'review', label: '人工验收台', icon: 'review', groupTitle: '交付流水线', badgeKey: 'pendingReview' },
      { id: 'agent', label: 'Agent 与问题库', icon: 'agent', groupTitle: '交付流水线', badgeKey: 'issuesCount', badgeInfo: true },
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
  real: {
    generatedAtUtc: '',
    devices: [],
    supportMatrix: [],
    profiles: [],
    dockerfiles: [],
    issues: [],
    receipts: [],
  },
  user: loadUserRecords(),
  ui: {
    loaded: false,
    loadError: null,
    route: parseHashRoute(),
    theme: localStorage.getItem('xforge_theme') || 'light',
    brand: localStorage.getItem('xforge_brand') || 'default',
    sidebarCollapsed: false,
    mobileMenuOpen: false,
    drawer: null,
    pipelineFilters: { pill: 'runs', backend: 'all', q: '' },
    reportFilters: { tab: 'all', schema: 'all', q: '' },
    selectedReportIds: [],
    reviewSelectedId: null,
    reviewQuery: '',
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
  if (ctx.ui.brand === 'default') document.documentElement.removeAttribute('data-brand');
  else document.documentElement.setAttribute('data-brand', ctx.ui.brand);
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
  const pendingReview = ctx.real.receipts.filter((r) => !ctx.user.signoffs[r.id]).length;
  const badges = {
    pendingReview: pendingReview > 99 ? '99+' : pendingReview,
    issuesCount: ctx.real.issues.length + ctx.user.userIssues.length,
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
    root.innerHTML = `<div class="page-body"><div class="alert-box tone-error"><div class="alert-content"><div class="alert-title">无法加载真实数据文件 realData.json</div><div class="alert-desc">${escapeHtml(ctx.ui.loadError)}</div></div></div></div>`;
    return;
  }
  if (!ctx.ui.loaded) {
    root.innerHTML = `<div class="page-body"><div class="card-l2-padded text-sm text-muted">正在加载工作区真实数据…</div></div>`;
    return;
  }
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
  if (window.location.hash !== `#${routeId}`) history.replaceState(null, '', `#${routeId}`);
  renderAll();
}

// ── Real Interactive Actions (Zero Fabrication) ──

function signoffReceipt(receiptId, status) {
  const reviewer = (document.getElementById('review-signer-input')?.value || '杨家玮').trim();
  const note = (document.getElementById('review-feedback-box')?.value || '').trim();
  ctx.user.signoffs[receiptId] = { status, reviewer, note, at: nowStamp() };
  if (status === 'approved') {
    ctx.user.baselines[receiptId] = true;
  }
  saveUserRecords(ctx.user);
  renderAll();
  showToast(
    status === 'approved'
      ? `已本地签核通过 ${receiptId} 并绑定为下轮基线`
      : `已将 ${receiptId} 标记为人工退回`,
    status === 'approved' ? 'success' : 'warning',
  );
}

function recordIssueFromReview(receiptId) {
  const r = ctx.real.receipts.find((x) => x.id === receiptId);
  const note = (document.getElementById('review-feedback-box')?.value || '').trim();
  if (!note) {
    showToast('请先填写具体遇到的问题现象再建档', 'warning');
    return;
  }
  const reviewer = (document.getElementById('review-signer-input')?.value || '杨家玮').trim();
  const server = document.getElementById('review-server-select')?.value || '';
  const dateStr = nowStamp().slice(0, 10);
  const seq = String(ctx.real.issues.length + ctx.user.userIssues.length + 1).padStart(3, '0');
  const issueId = `${dateStr}-${seq}`;

  ctx.user.signoffs[receiptId] = { status: 'rejected', reviewer, note, at: nowStamp() };
  ctx.user.userIssues.unshift({
    id: issueId,
    title: `[验收反馈] ${r ? `${r.model} (${r.id})` : receiptId}: ${note.slice(0, 48)}`,
    date: dateStr,
    status: 'open',
    stage: 'stage-eval',
    server: server || r?.hardware || '',
    tags: [r?.engine || 'xengine', 'human-review', 'evalith'].filter(Boolean),
    summary: note,
    sourceFile: '本地新建（未写入仓库）',
  });

  saveUserRecords(ctx.user);
  navigate('agent');
  showToast(`已创建问题记录 ${issueId}，可点击 .md 导出并存入仓库 issues/ 目录`, 'success');
}

async function sendRealSandboxChat(receiptId) {
  const endpointEl = document.getElementById('sandbox-endpoint-input');
  const modelEl = document.getElementById('sandbox-model-input');
  const promptEl = document.getElementById('review-chat-input');

  const endpoint = (endpointEl?.value || '').trim().replace(/\/+$/, '');
  const model = (modelEl?.value || '').trim();
  const prompt = (promptEl?.value || '').trim();

  ctx.user.sandboxEndpoint = endpoint;
  ctx.user.sandboxModel = model;
  saveUserRecords(ctx.user);

  if (!endpoint) {
    showToast('请先填写实际运行中的沙箱 Base URL（例如 http://192.168.1.200:8000/v1）', 'warning');
    return;
  }
  if (!prompt) {
    showToast('请输入测试提示词', 'warning');
    return;
  }

  if (!ctx.ui.chatHistory[receiptId]) ctx.ui.chatHistory[receiptId] = [];
  ctx.ui.chatHistory[receiptId].push({ role: 'user', text: prompt });
  renderPage();

  const t0 = performance.now();
  try {
    const resp = await fetch(`${endpoint}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: prompt }],
        temperature: 0,
        stream: false,
      }),
    });
    const elapsedMs = Math.round(performance.now() - t0);
    if (!resp.ok) {
      const errText = await resp.text();
      throw new Error(`HTTP ${resp.status}: ${errText.slice(0, 240)}`);
    }
    const data = await resp.json();
    const content = data?.choices?.[0]?.message?.content ?? JSON.stringify(data, null, 2);
    const usage = data?.usage;
    const meta = `真实响应耗时 ${elapsedMs}ms${usage ? ` · prompt=${usage.prompt_tokens} · completion=${usage.completion_tokens}` : ''}`;
    ctx.ui.chatHistory[receiptId].push({ role: 'assistant', text: content, meta });
  } catch (err) {
    ctx.ui.chatHistory[receiptId].push({
      role: 'assistant',
      text: `请求失败（零假数据，如实报错）：${err.message}\n\n请确认目标沙箱已启动、地址可达且已允许当前浏览器源跨域（CORS）。`,
      meta: `请求失败 · ${endpoint}/chat/completions`,
    });
  }
  renderPage();
}

function runMatrixPreflight() {
  const form = ctx.ui.drawer?.form;
  if (!form) return;
  const mt = form.modelType === '__custom__' ? (form.customModelType || '').trim() : form.modelType;
  const match = ctx.real.supportMatrix.find((row) => (
    row.backend === form.backend &&
    row.modelTypes.includes(mt) &&
    row.precisions.includes(form.precision)
  ));
  form.preflightResult = match ? { matched: true, ...match } : { matched: false };
  renderOverlays(ctx);
}

function saveDraftTask() {
  const form = ctx.ui.drawer?.form;
  if (!form) return;
  const mt = form.modelType === '__custom__' ? (form.customModelType || 'custom_model').trim() : form.modelType;
  const id = `draft-${Date.now().toString().slice(-6)}`;
  const preflightCmd = `python3 -m xengine_worker.capabilities --model-dir ${form.modelPath || '<MODEL_PATH>'} --backend ${form.backend} --world-size ${form.worldSize} --pp-size 1 --json`;
  ctx.user.draftTasks.unshift({
    id,
    deviceId: form.deviceId,
    backend: form.backend,
    modelType: mt,
    modelPath: form.modelPath,
    baseImage: form.baseImage,
    precision: form.precision,
    worldSize: form.worldSize,
    matchedRunner: form.preflightResult?.matched ? form.preflightResult.runner : null,
    preflightCmd,
    createdAt: nowStamp(),
  });
  saveUserRecords(ctx.user);
  ctx.ui.drawer = null;
  ctx.ui.pipelineFilters.pill = 'runs';
  navigate('pipelines');
  showToast(`已保存本地任务草稿 ${id}（未连接远端调度器，未执行）`, 'info');
}

function buildIssueMarkdown(iss) {
  return `---\nid: "${iss.id}"\ntitle: "${iss.title}"\ndate: "${iss.date}"\nstatus: "${iss.status}"\nstage: "${iss.stage}"\nserver: "${iss.server}"\ntags:\n${(iss.tags || []).map((t) => `  - ${t}`).join('\n')}\n---\n\n# [${iss.id}] ${iss.title}\n\n- **状态**：\`${iss.status}\`\n- **服务器**：\`${iss.server || '待补充'}\`\n\n## 1. 问题现象\n\n${iss.summary}\n`;
}

// ── Global Event Delegation ──

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-nav],[data-open-receipt],[data-open-issue],[data-open-compare],[data-open-new-task],[data-close-overlay],[data-drawer-tab],[data-copy],[data-pf-pill],[data-pf-backend],[data-pf-clear-all],[data-delete-draft],[data-rf-tab],[data-rf-clear],[data-toggle-baseline],[data-clear-report-sel],[data-goto-review],[data-select-review],[data-signoff-approve],[data-record-issue],[data-send-real-chat],[data-download-report],[data-export-issue-md],[data-compute-tab],[data-compute-tab-jump],[data-run-preflight],[data-create-task-submit],[data-toggle-theme],[data-set-brand]');
  if (!el) return;

  if (el.dataset.nav) {
    if (el.dataset.computeTabJump) ctx.ui.computeTab = el.dataset.computeTabJump;
    navigate(el.dataset.nav);
    return;
  }
  if (el.dataset.openReceipt) { ctx.ui.drawer = { type: 'receipt', id: el.dataset.openReceipt, tab: 'summary' }; renderOverlays(ctx); return; }
  if (el.dataset.openIssue) { ctx.ui.drawer = { type: 'issue', id: el.dataset.openIssue }; renderOverlays(ctx); return; }
  if (el.dataset.openCompare) {
    if (ctx.ui.selectedReportIds.length === 2) {
      ctx.ui.drawer = { type: 'compare', ids: [...ctx.ui.selectedReportIds] };
      renderOverlays(ctx);
    }
    return;
  }
  if (el.dataset.openNewTask) { ctx.ui.drawer = { type: 'new-task' }; renderOverlays(ctx); return; }
  if (el.dataset.closeOverlay) { closeAllOverlays(ctx); return; }
  if (el.dataset.drawerTab && ctx.ui.drawer) { ctx.ui.drawer.tab = el.dataset.drawerTab; renderOverlays(ctx); return; }

  if (el.dataset.copy) {
    navigator.clipboard?.writeText(el.dataset.copy).catch(() => {});
    showToast('已复制到剪贴板', 'success');
    return;
  }

  if (el.dataset.pfPill) { ctx.ui.pipelineFilters.pill = el.dataset.pfPill; renderPage(); return; }
  if (el.dataset.pfBackend) { ctx.ui.pipelineFilters.backend = el.dataset.pfBackend; renderPage(); return; }
  if (el.dataset.pfClearAll) { ctx.ui.pipelineFilters = { pill: ctx.ui.pipelineFilters.pill, backend: 'all', q: '' }; renderPage(); return; }
  if (el.dataset.deleteDraft) {
    ctx.user.draftTasks = ctx.user.draftTasks.filter((d) => d.id !== el.dataset.deleteDraft);
    saveUserRecords(ctx.user);
    renderAll();
    showToast('已删除本地草稿', 'info');
    return;
  }

  if (el.dataset.rfTab) { ctx.ui.reportFilters.tab = el.dataset.rfTab; renderPage(); return; }
  if (el.dataset.rfClear) { ctx.ui.reportFilters = { tab: 'all', schema: 'all', q: '' }; renderPage(); return; }
  if (el.dataset.clearReportSel) { ctx.ui.selectedReportIds = []; renderPage(); return; }

  if (el.dataset.toggleBaseline) {
    const id = el.dataset.toggleBaseline;
    ctx.user.baselines[id] = !ctx.user.baselines[id];
    saveUserRecords(ctx.user);
    renderAll();
    showToast(ctx.user.baselines[id] ? `已将 ${id} 标记为下轮基线（本地）` : `已取消 ${id} 基线标记`, 'info');
    return;
  }

  if (el.dataset.gotoReview) {
    ctx.ui.drawer = null;
    ctx.ui.reviewSelectedId = el.dataset.gotoReview;
    navigate('review');
    return;
  }
  if (el.dataset.selectReview) { ctx.ui.reviewSelectedId = el.dataset.selectReview; renderPage(); return; }
  if (el.dataset.signoffApprove) { signoffReceipt(el.dataset.signoffApprove, 'approved'); return; }
  if (el.dataset.recordIssue) { recordIssueFromReview(el.dataset.recordIssue); return; }
  if (el.dataset.sendRealChat) { sendRealSandboxChat(el.dataset.sendRealChat); return; }

  if (el.dataset.downloadReport) {
    const r = ctx.real.receipts.find((x) => x.id === el.dataset.downloadReport);
    if (r) {
      triggerFileDownload(`${r.id}.json`, JSON.stringify(r, null, 2), 'application/json');
      showToast(`已导出 ${r.id}.json`, 'success');
    }
    return;
  }

  if (el.dataset.exportIssueMd) {
    const allIssues = [...ctx.user.userIssues, ...ctx.real.issues];
    const iss = allIssues.find((x) => x.id === el.dataset.exportIssueMd);
    if (iss) {
      triggerFileDownload(`${iss.id}.md`, buildIssueMarkdown(iss), 'text/markdown');
      showToast(`已导出 ${iss.id}.md`, 'success');
    }
    return;
  }

  if (el.dataset.computeTab) { ctx.ui.computeTab = el.dataset.computeTab; renderPage(); return; }
  if (el.dataset.runPreflight) { runMatrixPreflight(); return; }
  if (el.dataset.createTaskSubmit) { saveDraftTask(); return; }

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
});

document.addEventListener('input', (e) => {
  const t = e.target;
  if (t.dataset.pfSearch) { ctx.ui.pipelineFilters.q = t.value; renderPage(); restoreFocus('[data-pf-search]', t.value.length); return; }
  if (t.dataset.rfSearch) { ctx.ui.reportFilters.q = t.value; renderPage(); restoreFocus('[data-rf-search]', t.value.length); return; }
  if (t.dataset.reviewSearch) { ctx.ui.reviewQuery = t.value; renderPage(); restoreFocus('[data-review-search]', t.value.length); return; }
  if (t.dataset.matrixSearch) { ctx.ui.matrixQuery = t.value; renderPage(); restoreFocus('[data-matrix-search]', t.value.length); return; }
  if (t.dataset.newtaskField && ctx.ui.drawer?.form) {
    ctx.ui.drawer.form[t.dataset.newtaskField] = t.value;
    ctx.ui.drawer.form.preflightResult = null;
  }
});

document.addEventListener('change', (e) => {
  const t = e.target;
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
  if (t.dataset.newtaskField && ctx.ui.drawer?.form) {
    ctx.ui.drawer.form[t.dataset.newtaskField] = t.value;
    ctx.ui.drawer.form.preflightResult = null;
    renderOverlays(ctx);
    return;
  }
  if (t.dataset.newtaskCheck && ctx.ui.drawer?.form) {
    ctx.ui.drawer.form[t.dataset.newtaskCheck] = t.checked;
    renderOverlays(ctx);
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && ctx.ui.drawer) closeAllOverlays(ctx);
  if (e.key === 'Enter' && e.target.dataset?.chatEnter) {
    e.preventDefault();
    sendRealSandboxChat(e.target.dataset.chatEnter);
  }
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

document.getElementById('topbar-reset-btn').addEventListener('click', () => {
  ctx.user = resetUserRecords();
  ctx.ui.selectedReportIds = [];
  ctx.ui.chatHistory = {};
  ctx.ui.drawer = null;
  renderAll();
  showToast('已清除本地签核与草稿记录（真实仓库报告保持不变）', 'info');
});

window.addEventListener('hashchange', () => {
  ctx.ui.route = parseHashRoute();
  renderAll();
});

// Boot: load real workspace data JSON
renderAll();
fetchRealData()
  .then((data) => {
    ctx.real = data;
    ctx.ui.loaded = true;
    renderAll();
  })
  .catch((err) => {
    ctx.ui.loadError = err.message;
    renderAll();
  });
