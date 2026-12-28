// Overlays — Read-Only Detail Drawers (XL/LG) + Short Confirm / Reason Modals + Agent Event Renderers
// Zero create/edit form drawers (all migrated to full-width subpages, U3.3), zero native dropdowns, zero hardcoded colors
import { icon } from './icons.js';
import {
  computeReceiptComparison,
  describeReceiptOrigin,
  renderBaselineComparisonPanel,
} from './perfCompare.js';
import {
  alertBanner,
  codeBlock,
  escapeHtml,
  fmtDate,
  fmtNum,
  gateVerdictTag,
  humanSignoffTag,
  kvGrid,
  neutralTag,
  renderChoicePills,
  statusTag,
} from './primitives.js';

export function showToast(message, tone = 'info', durationMs = 3400) {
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
  }, durationMs);
}

export function closeAllOverlays(ctx) {
  ctx.ui.drawer = null;
  ctx.ui.modal = null;
  ctx.renderOverlays();
}

export function renderOverlays(ctx) {
  const drawerRoot = document.getElementById('drawer-root');
  const modalRoot = document.getElementById('modal-root');

  if (!ctx.ui.drawer) {
    if (drawerRoot) drawerRoot.innerHTML = '';
  } else if (drawerRoot) {
    const d = ctx.ui.drawer;
    let c = { titleHtml: '', size: 'xl', tabs: [], bodyHtml: '', footerHtml: '' };
    if (d.type === 'machine-detail') c = buildMachineDetail(ctx, d);
    else if (d.type === 'weight-detail') c = buildWeightDetail(ctx, d);
    else if (d.type === 'comp-detail') c = buildCompDetail(ctx, d);
    else if (d.type === 'oenv-detail') c = buildOenvDetail(ctx, d);
    else if (d.type === 'suite-detail') c = buildSuiteDetail(ctx, d);
    else if (d.type === 'receipt') c = buildReceiptDrawer(ctx, d);
    else if (d.type === 'compare') c = buildCompareDrawer(ctx, d);
    else if (d.type === 'issue') c = buildIssueDetail(ctx, d);
    else if (d.type === 'sandbox-logs') c = buildSandboxLogs(ctx, d);
    else if (d.type === 'release-detail') c = buildReleaseDetail(ctx, d);
    else if (d.type === 'evo-export-detail') c = buildEvoExportDetail(ctx, d);

    drawerRoot.innerHTML = `
      <div class="overlay-backdrop open" data-backdrop-close="drawer" role="dialog" aria-modal="true">
        <div class="drawer-panel drawer-${c.size}">
          <div class="drawer-header">
            <h2 class="drawer-title">${c.titleHtml}</h2>
            <button type="button" class="icon-btn" data-close-overlay="drawer" aria-label="关闭抽屉">${icon('x', 16)}</button>
          </div>
          ${c.tabs.length ? `
            <div class="drawer-tabs" role="tablist">
              ${c.tabs.map((t) => `
                <button type="button" role="tab" aria-selected="${d.tab === t.id}" class="underline-tab ${d.tab === t.id ? 'active' : ''}" data-drawer-tab="${t.id}">
                  ${escapeHtml(t.label)}
                </button>
              `).join('')}
            </div>
          ` : ''}
          <div class="drawer-body" data-scroll-key="drawer-body:${escapeHtml(d.type)}">${c.bodyHtml}</div>
          ${c.footerHtml ? `<div class="drawer-footer">${c.footerHtml}</div>` : ''}
        </div>
      </div>
    `;
  }

  if (!ctx.ui.modal) {
    if (modalRoot) modalRoot.innerHTML = '';
  } else if (modalRoot) {
    const m = ctx.ui.modal;
    const sizeCls = m.size === 'md' ? 'modal-md' : 'modal-sm';
    modalRoot.innerHTML = `
      <div class="modal-backdrop open" data-backdrop-close="modal" role="dialog" aria-modal="true">
        <div class="modal-dialog ${sizeCls}">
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

// ── 1. Read-Only Machine Telemetry Detail Drawer ──
function buildMachineDetail(ctx, d) {
  const m = (ctx.data.machines || []).find((x) => x.id === d.id);
  if (!m) return { titleHtml: '算力机器详情', size: 'xl', tabs: [], bodyHtml: '', footerHtml: '<button type="button" class="btn" data-close-overlay="drawer">关闭</button>' };

  const probe = m.last_probe;
  const gpus = probe?.gpus || [];
  const procs = probe?.processes || [];

  return {
    size: 'xl',
    titleHtml: `<span class="font-mono">${escapeHtml(m.name)}</span> ${neutralTag(m.backend)} ${m.auth_status === 'available' ? statusTag('可用', 'success') : m.auth_status === 'readonly' ? statusTag('只读', 'warning') : statusTag('禁止使用', 'error')}`,
    tabs: [],
    bodyHtml: `
      ${kvGrid([
        { key: '连接模式', val: m.connection_mode === 'local' ? '本机直连 (local)' : 'SSH 远端节点' },
        { key: 'SSH 地址', val: m.connection_mode === 'local' ? 'localhost' : `${m.ssh_user ? `${m.ssh_user}@` : ''}${m.ssh_host}:${m.ssh_port}`, mono: true },
        { key: '硬件摘要', val: m.hardware_summary || '—' },
        { key: '最近探测时间', val: fmtDate(m.last_probe_at), mono: true },
        { key: '主机名 / 架构', val: probe?.hostname ? `${probe.hostname} (${probe.arch})` : '—', mono: true },
        { key: 'CPU / 内存 / 驱动', val: probe?.cpuCount ? `${probe.cpuCount} 核 · ${probe.memTotalGiB ?? '—'} GiB · ${probe.driverVersion || probe.acceleratorTool || '—'}` : '—', mono: true },
      ], 3)}

      ${m.last_probe_ok === false ? alertBanner({
        tone: 'error',
        title: '最近一次硬件探测失败',
        fact: probe?.error || '连接或命令执行失败',
        actionText: '请检查 SSH 连通性或认证配置后重新执行探测。',
      }) : ''}

      ${gpus.length ? `
        <div class="card-l2">
          <div class="card-header"><span class="card-title">加速卡实时遥测（${escapeHtml(probe.acceleratorTool || 'smi')}）</span></div>
          <div class="table-scroll">
            <table class="data-table">
              <thead><tr><th>卡槽</th><th>型号</th><th class="col-num">已用 / 总显存 (MiB)</th><th class="col-num">剩余 (MiB)</th><th class="col-num">利用率</th><th class="col-num">温度</th></tr></thead>
              <tbody>
                ${gpus.map((g) => `
                  <tr>
                    <td class="font-mono fw-600">GPU ${g.index}</td>
                    <td class="text-sm">${escapeHtml(g.name)}</td>
                    <td class="col-num font-mono">${g.memUsedMiB} / ${g.memTotalMiB}</td>
                    <td class="col-num font-mono">${g.memFreeMiB}</td>
                    <td class="col-num font-mono">${g.utilPct != null ? `${g.utilPct}%` : '—'}</td>
                    <td class="col-num font-mono">${g.tempC != null ? `${g.tempC}°C` : '—'}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      ` : probe?.rawSummary ? codeBlock({ title: probe.acceleratorTool || 'smi', lang: 'text', content: probe.rawSummary }) : `<div class="card-l3 text-xs text-muted">暂无加速卡探测记录。点击下方「立即探测硬件」执行只读采集。</div>`}

      ${procs.length ? `
        <div class="card-l2">
          <div class="card-header"><span class="card-title">当前占用显存进程 (${procs.length})</span></div>
          <div class="table-scroll">
            <table class="data-table">
              <thead><tr><th>PID</th><th>进程名</th><th class="col-num">显存占用 (MiB)</th></tr></thead>
              <tbody>
                ${procs.map((p) => `<tr><td class="font-mono">${escapeHtml(p.pid)}</td><td class="font-mono text-xs">${escapeHtml(p.name)}</td><td class="col-num font-mono">${escapeHtml(p.usedMemMiB)}</td></tr>`).join('')}
              </tbody>
            </table>
          </div>
        </div>
      ` : ''}
    `,
    footerHtml: `
      <button type="button" class="btn" ${m.auth_status === 'forbidden' ? 'disabled' : ''} data-probe-machine="${escapeHtml(m.id)}">${icon('refresh', 14)} 立即探测硬件</button>
      <button type="button" class="btn" data-open-machine-form="${escapeHtml(m.id)}">${icon('edit', 14)} 编辑配置</button>
      <button type="button" class="btn" data-close-overlay="drawer">关闭</button>
    `,
  };
}

// ── 2. Read-Only Weight Architecture Detail Drawer ──
function buildWeightDetail(ctx, d) {
  const w = (ctx.data.weights || []).find((x) => x.id === d.id);
  if (!w) return { titleHtml: '权重架构详情', size: 'xl', tabs: [], bodyHtml: '', footerHtml: '<button type="button" class="btn" data-close-overlay="drawer">关闭</button>' };

  const meta = w.metadata;
  const compat = meta?.xengineCompatibility;

  return {
    size: 'xl',
    titleHtml: `<span>${escapeHtml(w.name)}</span> ${neutralTag(w.machine_name || w.machine_id)}`,
    tabs: [],
    bodyHtml: `
      ${w.inspect_status === 'error' ? alertBanner({
        tone: 'error',
        title: '获取权重架构信息失败',
        fact: w.inspect_error,
        actionText: '请确认目录路径存在且所属算力机可连通后重新解析。',
      }) : ''}

      ${compat ? alertBanner({
        tone: compat.matchedOnTargetBackend ? 'success' : 'warning',
        title: compat.matchedOnTargetBackend
          ? `XEngine 支持矩阵预检通过（${compat.targetBackend}）`
          : `XEngine 当前 ${compat.targetBackend} 矩阵暂未覆盖此架构（需 Day-0 Runner 适配）`,
        fact: compat.matchedOnTargetBackend
          ? `匹配 Runner：${compat.matchedRunners.join(', ')}；已验证精度：${compat.matchedPrecisions.join(', ')}。`
          : `model_type=${meta.modelType || 'unknown'} 在 ${compat.targetBackend} 暂无已验证 Runner${compat.matchedOtherBackends?.length ? `（其他后端已支持：${compat.matchedOtherBackends.join(', ')}）` : ''}。`,
        actionText: compat.estimatedMinVramGiB ? `权重物理体积 ${meta.totalWeightGiB} GiB，估算最低显存需求 ≈ ${compat.estimatedMinVramGiB} GiB。` : undefined,
      }) : ''}

      ${meta ? `
        ${kvGrid([
          { key: 'model_type / text_model_type', val: `${meta.modelType || '—'}${meta.textModelType && meta.textModelType !== meta.modelType ? ` / ${meta.textModelType}` : ''}`, mono: true },
          { key: 'Architectures', val: (meta.architectures || []).join(', ') || '—', mono: true },
          { key: '数据类型 / 量化方案', val: `${meta.torchDtype || '—'} / ${meta.quantMethod || '无量化配置'}`, mono: true },
          { key: '层数 / 隐藏维 (L / H)', val: `${meta.numHiddenLayers ?? '—'} / ${meta.hiddenSize ?? '—'}`, mono: true },
          { key: 'Attention Heads (Q / KV)', val: `${meta.numAttentionHeads ?? '—'} / ${meta.numKeyValueHeads ?? '—'}`, mono: true },
          { key: '最大上下文长度', val: meta.maxPositionEmbeddings ? `${meta.maxPositionEmbeddings.toLocaleString()} tokens` : '—', mono: true },
          { key: 'MoE 专家数 / 激活数', val: meta.numExperts ? `${meta.numExperts} / ${meta.expertsPerTok ?? '—'}` : 'Dense（非 MoE）', mono: true },
          { key: '特殊架构特性', val: [meta.hasVision && '视觉多模态', meta.hasLinearAttention && '线性注意力/GDN', meta.hasMla && 'MLA'].filter(Boolean).join(' · ') || '标准 Transformer' },
          { key: '物理格式 / 分片 / 体积', val: `${meta.weightFormat} · ${meta.shardCount} 片 · ${meta.totalWeightGiB} GiB`, mono: true },
          { key: '分片完整度校验', val: meta.missingShards?.length ? `缺失 ${meta.missingShards.length} 片: ${meta.missingShards.join(', ')}` : (meta.tensorCount ? `完整 (${meta.tensorCount} tensors)` : '已扫描本地文件') },
          { key: 'Tokenizer / Chat Template', val: `${meta.tokenizerClass || '—'} · ${meta.hasChatTemplate ? '含对话模板' : '无模板'}` },
          { key: '目录绝对路径', val: w.path, mono: true, copy: w.path },
        ], 3)}
        ${codeBlock({ title: '完整解析 JSON (config + shards + compatibility)', lang: 'json', content: JSON.stringify(meta, null, 2) })}
      ` : `<div class="card-l3 text-sm text-muted">尚未解析该权重的关键信息。点击下方「立即解析架构信息」读取目标机 <code>config.json</code> 与分片清单。</div>`}
    `,
    footerHtml: `
      <button type="button" class="btn" data-inspect-weight="${escapeHtml(w.id)}">${icon('refresh', 14)} 立即解析架构信息</button>
      <button type="button" class="btn" data-open-weight-form="${escapeHtml(w.id)}">${icon('edit', 14)} 编辑登记</button>
      <button type="button" class="btn" data-close-overlay="drawer">关闭</button>
    `,
  };
}

// ── 3. Read-Only Component Git Lineage, Cross-Fork Diff & Offline Env Detail Drawers ──
function buildCompDetail(ctx, d) {
  const v = (ctx.data.componentVersions || []).find((x) => x.id === d.id);
  if (!v) return { titleHtml: '组件谱系与 Diff 详情', size: 'xl', tabs: [], bodyHtml: '', footerHtml: '<button type="button" class="btn" data-close-overlay="drawer">关闭</button>' };

  const tab = d.tab || 'diff';
  d.tab = tab;
  const peers = (ctx.data.componentVersions || []).filter((x) => x.component === v.component && x.id !== v.id);
  const effBaseId = d.baseId !== undefined ? d.baseId : (v.parent_version_id || '');
  const cacheKey = `${v.id}::${effBaseId}`;
  const diffData = (ctx.ui.compDiffCache || {})[cacheKey] || null;
  const isLoading = Boolean((ctx.ui.compDiffLoading || {})[cacheKey]);

  const headShaShort = (v.git_head_sha || v.resolved_sha || '').slice(0, 8) || '—';
  const baseVer = effBaseId ? peers.find((x) => x.id === effBaseId) : null;
  const baseShaShort = baseVer ? ((baseVer.git_head_sha || baseVer.resolved_sha || '').slice(0, 8) || '—') : '无父基线';

  let bodyHtml = '';
  if (tab === 'diff') {
    const files = diffData?.files || [];
    const stat = diffData?.statSummary || { filesChanged: 0, additions: 0, deletions: 0 };
    const selectedFile = d.diffFile || '';
    let shownDiff = diffData?.diffText || '';
    if (selectedFile && shownDiff.includes('diff --git ')) {
      const chunks = shownDiff.split(/(?=^diff --git )/m);
      const hit = chunks.find((ch) => ch.includes(` b/${selectedFile}`) || ch.includes(` a/${selectedFile}`));
      if (hit) shownDiff = hit;
    }

    bodyHtml = `
      <div class="flex-col" style="gap:12px;">
        <div class="card-l3 flex-between flex-wrap" style="gap:8px;padding:10px 12px;">
          <div class="flex-row flex-wrap" style="gap:6px;align-items:center;">
            <span class="text-xs text-muted">对比基准节点：</span>
            ${renderChoicePills({
              size: 'sm',
              value: effBaseId,
              actionAttr: 'comp-diff-base',
              options: [
                ...(v.parent_version_id ? [] : [{ value: '', label: '无（根基线）' }]),
                ...peers.map((p) => ({
                  value: p.id,
                  label: `${p.id === v.parent_version_id ? '父版 · ' : ''}${p.name} (${(p.git_head_sha || p.resolved_sha || '').slice(0, 7)})`,
                })),
              ],
            })}
          </div>
          <div class="font-mono text-xs">
            <span class="text-muted">${escapeHtml(baseShaShort)}</span>
            <span> → </span>
            <strong style="color:var(--c-primary-ink);">${escapeHtml(headShaShort)}</strong>
            ${diffData ? ` · <span>${stat.filesChanged} 文件</span> <span class="comp-stat-add">+${stat.additions}</span> <span class="comp-stat-del">-${stat.deletions}</span>` : ''}
          </div>
        </div>

        ${isLoading && !diffData ? `
          <div class="card-l3 text-xs text-muted" style="padding:16px;">正在读取本地 Git 谱系仓库计算源码差异…</div>
        ` : files.length > 0 ? `
          <div class="choice-pills choice-pills-sm" style="gap:5px;flex-wrap:wrap;">
            <button type="button" class="choice-pill font-mono ${!selectedFile ? 'is-selected' : ''}" data-comp-diff-file="">全部变更文件 (${files.length})</button>
            ${files.slice(0, 18).map((f) => `
              <button type="button" class="choice-pill font-mono ${selectedFile === f.path ? 'is-selected' : ''}" data-comp-diff-file="${escapeHtml(f.path)}">
                ${escapeHtml(f.status)} · ${escapeHtml(f.path.split('/').slice(-2).join('/'))} (+${f.additions}/-${f.deletions})
              </button>
            `).join('')}
          </div>
          <div class="code-block">
            <div class="code-block-header">
              <span class="font-mono">git diff ${escapeHtml(baseShaShort)}..${escapeHtml(headShaShort)}${selectedFile ? ` -- ${escapeHtml(selectedFile)}` : ''}</span>
            </div>
            <pre class="font-mono" style="max-height:460px;overflow:auto;line-height:1.55;">${formatDiffHtml(shownDiff || '（无文本差异）')}</pre>
          </div>
        ` : `
          ${codeBlock({
            title: `源码变更摘要 (${baseShaShort} → ${headShaShort})`,
            lang: 'diff',
            content: shownDiff || '当前两节点工作树内容一致（0 文件差异）。',
          })}
        `}
      </div>
    `;
  } else if (tab === 'commits') {
    const commits = diffData?.commits || [];
    bodyHtml = commits.length === 0
      ? `<div class="card-l3 text-xs text-muted" style="padding:14px;">${isLoading ? '正在读取 Git 提交历史…' : '暂无本地 Git 提交历史（远端引用可先同步到本地缓存）。'}</div>`
      : `
        <div class="card-l2">
          <table class="data-table">
            <thead>
              <tr>
                <th style="width:110px;">Commit SHA</th>
                <th>提交说明 (git log)</th>
                <th style="width:130px;">作者</th>
                <th style="width:155px;">时间</th>
              </tr>
            </thead>
            <tbody>
              ${commits.map((c, idx) => `
                <tr>
                  <td class="font-mono text-xs">
                    <strong style="color:${idx === 0 ? 'var(--c-primary-ink)' : 'var(--c-ink-2)'};">${escapeHtml(c.shortSha || c.sha.slice(0, 8))}</strong>
                  </td>
                  <td class="text-xs fw-500">${escapeHtml(c.subject)}</td>
                  <td class="text-xs text-muted">${escapeHtml(c.author || '—')}</td>
                  <td class="font-mono text-xs text-subtle">${escapeHtml(fmtDate(c.date))}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `;
  } else {
    bodyHtml = `
      ${kvGrid([
        { key: '版本标识', val: v.id, mono: true, copy: v.id },
        { key: '所属组件', val: v.component, mono: true },
        { key: 'Git 分支', val: v.git_branch || v.git_ref || '—', mono: true },
        { key: '真实 Git Commit SHA', val: v.git_head_sha || v.resolved_sha || '—', mono: true, copy: v.git_head_sha || v.resolved_sha || '' },
        { key: '派生父版本 ID', val: v.parent_version_id || '无（根节点）', mono: true },
        { key: '归档包 SHA-256 指纹', val: v.sha256 || '目录/Git 模式', mono: true, copy: v.sha256 || '' },
        { key: '制品路径 / 仓库地址', val: v.artifact_path || v.repo_url || '—', mono: true, copy: v.artifact_path || v.repo_url || '' },
        { key: '校验时间', val: fmtDate(v.verified_at || v.resolved_at || v.updated_at), mono: true },
      ], 2)}
      ${v.verify_detail ? codeBlock({ title: '完整性与目录结构校验输出', lang: 'log', content: v.verify_detail }) : ''}
      ${v.notes ? `<div class="card-l3 text-xs text-muted">${escapeHtml(v.notes)}</div>` : ''}
    `;
  }

  return {
    size: 'xl',
    titleHtml: `
      <span>${escapeHtml(v.name)}</span>
      ${neutralTag(`⎇ ${v.git_branch || v.git_ref || v.component}`)}
      ${v.lineage_status === 'reverted' ? statusTag('无效方案 · 已回滚', 'error') : (v.verify_status === 'ok' ? statusTag('校验通过', 'success') : neutralTag(v.verify_status || '待校验'))}
    `,
    tabs: [
      { id: 'diff', label: '源码变更 Diff' },
      { id: 'commits', label: 'Git 提交链 (git log)' },
      { id: 'meta', label: '制品与校验指纹' },
    ],
    bodyHtml,
    footerHtml: `
      <button type="button" class="btn" data-open-init-evo-ws="${escapeHtml(v.id)}">基于此版新建分叉</button>
      <button type="button" class="btn" data-verify-comp="${escapeHtml(v.id)}">${icon('refresh', 14)} 重新校验</button>
      <button type="button" class="btn" data-open-comp-form="${escapeHtml(v.id)}" data-comp-kind="${escapeHtml(v.component)}">${icon('edit', 14)} 编辑</button>
      <button type="button" class="btn" data-close-overlay="drawer">关闭</button>
    `,
  };
}

function buildOenvDetail(ctx, d) {
  const e = (ctx.data.offlineEnvs || []).find((x) => x.id === d.id);
  if (!e) return { titleHtml: '离线运行依赖详情', size: 'lg', tabs: [], bodyHtml: '', footerHtml: '<button type="button" class="btn" data-close-overlay="drawer">关闭</button>' };
  return {
    size: 'lg',
    titleHtml: `<span>${escapeHtml(e.name)}</span> ${neutralTag(`Py ${e.python_version || '3.12'}`)} ${neutralTag(e.arch || 'linux_x86_64')}`,
    tabs: [],
    bodyHtml: `
      ${kvGrid([
        { key: '环境 ID', val: e.id, mono: true, copy: e.id },
        { key: '依赖方式', val: e.env_kind, mono: true },
        { key: '目标组件', val: e.target_component || 'evalith', mono: true },
        { key: '所属算力机', val: e.machine_name || '控制面托管' },
        { key: '路径 / 镜像坐标', val: e.path, mono: true, copy: e.path },
        { key: '包清单摘要', val: e.packages_summary || '—', mono: true },
      ], 2)}
      ${e.verify_detail ? codeBlock({ title: '依赖完整性核验结果', lang: 'log', content: e.verify_detail }) : ''}
    `,
    footerHtml: `
      <button type="button" class="btn" data-verify-oenv="${escapeHtml(e.id)}">${icon('refresh', 14)} 重新校验</button>
      <button type="button" class="btn" data-open-oenv-form="${escapeHtml(e.id)}">${icon('edit', 14)} 编辑</button>
      <button type="button" class="btn" data-close-overlay="drawer">关闭</button>
    `,
  };
}

function buildSuiteDetail(ctx, d) {
  const s = (ctx.data.evalithSuites || []).find((x) => x.id === d.id);
  if (!s) return { titleHtml: '评测套件规格', size: 'lg', tabs: [], bodyHtml: '', footerHtml: '<button type="button" class="btn" data-close-overlay="drawer">关闭</button>' };
  const specObj = {
    suite_id: s.id,
    name: s.name,
    description: s.description,
    is_custom: Boolean(s.isCustom),
    cold_jit_ratio_threshold: s.coldJitRatioThreshold,
    gates: s.gatesSpec || [],
    scenarios: s.scenariosSpec || [],
    ...(s.agentTrace ? { agent_trace: s.agentTrace } : {}),
  };
  return {
    size: 'lg',
    titleHtml: `<span class="font-mono">${escapeHtml(s.id)}</span> ${s.isCustom ? statusTag('自定义套件', 'info', false) : neutralTag('Evalith 内置只读')}`,
    tabs: [],
    bodyHtml: `
      <div class="card-l3 text-xs text-muted">${escapeHtml(s.description || s.name || s.id)}</div>
      ${codeBlock({ title: `${s.id}.json`, lang: 'json', content: JSON.stringify(specObj, null, 2) })}
    `,
    footerHtml: `
      <button type="button" class="btn" data-open-suite-form="clone" data-suite-source="${escapeHtml(s.id)}">派生自定义副本</button>
      <button type="button" class="btn" data-close-overlay="drawer">关闭</button>
    `,
  };
}

// ── 4. Receipt Detail & Side-by-Side Diff Compare Drawers ──
function buildReceiptDrawer(ctx, d) {
  const r = (ctx.data.receipts || []).find((x) => x.id === d.id);
  if (!r) return { titleHtml: '未找到验证报告', size: 'xl', tabs: [], bodyHtml: '', footerHtml: '<button type="button" class="btn" data-close-overlay="drawer">关闭</button>' };

  const tabs = [
    { id: 'summary', label: '报告摘要与门控' },
    { id: 'scenarios', label: `压测场景 (${r.scenarios?.length || 0})` },
    { id: 'json', label: '不可变原件 JSON' },
  ];
  const activeTab = d.tab || 'summary';
  d.tab = activeTab;

  let bodyHtml = '';
  if (activeTab === 'summary') {
    bodyHtml = `
      ${r.certificationBlockReasons?.length ? alertBanner({ tone: 'error', title: '认证 / 门控阻断原因', fact: r.certificationBlockReasons.join('；') }) : ''}
      ${renderBaselineComparisonPanel(r, ctx, { compact: true, showOpenPairBtn: true })}
      ${kvGrid([
        { key: 'Run ID', val: r.id, mono: true, copy: r.id },
        { key: 'Schema', val: r.schema, mono: true },
        { key: '源文件', val: r.sourceFile, mono: true, copy: r.sourceFile },
        { key: '引擎与版本（只读事实）', val: `${r.engine} · ${r.version}`, mono: true },
        { key: '模型（只读事实）', val: r.model, mono: true },
        { key: '硬件 / TP（只读事实）', val: `${r.hardware}${r.tpSize ? ` (TP=${r.tpSize})` : ''}`, mono: true },
      ], 3)}
      ${(r.gateCases && r.gateCases.length) ? `
        <div class="card-l2">
          <div class="card-header"><span class="card-title">门控用例明细（${r.gatePassedCount}/${r.gateCaseCount} 通过）</span></div>
          <div class="table-scroll">
            <table class="data-table">
              <thead><tr><th>用例 ID</th><th>类型</th><th>结果</th><th class="col-num">耗时 (s)</th><th class="col-num">Cached Tokens</th><th>说明</th></tr></thead>
              <tbody>
                ${r.gateCases.map((c) => `
                  <tr>
                    <td class="font-mono text-xs">${escapeHtml(c.caseId)}</td>
                    <td class="text-xs text-muted">${escapeHtml(c.kind || '—')}</td>
                    <td>${c.passed === true ? statusTag('PASS', 'success', false) : c.passed === false ? statusTag('FAIL', 'error', false) : neutralTag('—')}</td>
                    <td class="col-num font-mono">${c.elapsedS != null ? c.elapsedS : '—'}</td>
                    <td class="col-num font-mono">${c.cachedTokens != null ? c.cachedTokens : '—'}</td>
                    <td class="text-xs text-muted">${escapeHtml(c.reason || '—')}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      ` : ''}
    `;
  } else if (activeTab === 'scenarios') {
    bodyHtml = r.scenarios?.length ? `
      <div class="card-l2">
        <table class="data-table">
          <thead><tr><th>场景</th><th class="col-num">TTFT Mean</th><th class="col-num">TPOT Mean</th><th class="col-num">ITL p99</th><th class="col-num">Output TPS</th><th class="col-num">完成率</th></tr></thead>
          <tbody>
            ${r.scenarios.map((s) => `
              <tr>
                <td><div class="fw-500 text-sm">${escapeHtml(s.title || s.scenarioId)}</div><div class="cell-sub font-mono">${escapeHtml(s.scenarioId)}</div></td>
                <td class="col-num font-mono">${fmtNum(s.ttftMeanMs, ' ms', 1)}</td>
                <td class="col-num font-mono">${fmtNum(s.tpotMeanMs, ' ms', 2)}</td>
                <td class="col-num font-mono">${fmtNum(s.itlP99Ms, ' ms', 2)}</td>
                <td class="col-num font-mono">${fmtNum(s.outputTps, '', 1)}</td>
                <td class="col-num font-mono">${s.completionRate != null ? `${(s.completionRate * 100).toFixed(0)}%` : '—'}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    ` : `<div class="card-l3 text-sm text-muted">该份报告不含 scenarios[] 压测数组字段。</div>`;
  } else {
    bodyHtml = codeBlock({ title: r.sourceFile || `${r.id}.json`, lang: 'json', content: JSON.stringify(r, null, 2) });
  }

  return {
    size: 'xl',
    titleHtml: `<span class="font-mono">${escapeHtml(r.id)}</span> ${gateVerdictTag(r.gatesPassed, r.receiptKind)} ${humanSignoffTag(r.signoff)}`,
    tabs,
    bodyHtml,
    footerHtml: `
      <button type="button" class="btn" data-goto-review="${escapeHtml(r.id)}">${icon('review', 14)} 去人工验收台签核</button>
      <button type="button" class="btn" data-download-report="${escapeHtml(r.id)}">${icon('download', 14)} 导出 JSON</button>
      <button type="button" class="btn" data-close-overlay="drawer">关闭</button>
    `,
  };
}

function buildCompareDrawer(ctx, d) {
  const [idA, idB] = d.ids || [];
  const a = (ctx.data.receipts || []).find((r) => r.id === idA);
  const b = (ctx.data.receipts || []).find((r) => r.id === idB);
  if (!a || !b) return { titleHtml: '双报告并排对比', size: 'xl', tabs: [], bodyHtml: '', footerHtml: '<button type="button" class="btn" data-close-overlay="drawer">关闭</button>' };

  const cmp = computeReceiptComparison(b, a);
  const aOrigin = describeReceiptOrigin(a, ctx);
  const bOrigin = describeReceiptOrigin(b, ctx);
  const fmtChip = (delta) => {
    if (!delta || delta.pct === null) return '<span class="text-subtle">—</span>';
    const sign = delta.pct > 0 ? '+' : '';
    const cls = delta.improved === true ? 'perf-delta-good' : delta.improved === false ? 'perf-delta-bad' : 'perf-delta-flat';
    const sp = delta.speedup != null && delta.speedup >= 1.05 ? ` · ${delta.speedup.toFixed(2)}×` : '';
    return `<span class="perf-delta-chip font-mono ${cls}">${sign}${delta.pct.toFixed(1)}%${sp}</span>`;
  };
  return {
    size: 'xl',
    titleHtml: `<span>双报告实测指标对比</span> ${neutralTag(`${a.id} vs ${b.id}`)} ${cmp?.headlineGainPct != null ? statusTag(`综合吞吐 ${cmp.headlineGainPct >= 0 ? '+' : ''}${cmp.headlineGainPct.toFixed(1)}%`, cmp.headlineGainPct >= 0 ? 'success' : 'error', false) : ''}`,
    tabs: [],
    bodyHtml: `
      <div class="kv-grid cols-2">
        <div class="kv-item">
          <div class="kv-key">报告 A（对比基线${aOrigin.shortTag ? ` · ${escapeHtml(aOrigin.shortTag)}` : ''}）</div>
          <div class="font-mono fw-600">${escapeHtml(a.id)}</div>
          <div class="text-xs text-muted">${escapeHtml(a.engine)} · ${escapeHtml(a.version)}</div>
        </div>
        <div class="kv-item">
          <div class="kv-key">报告 B（优化候选${bOrigin.shortTag ? ` · ${escapeHtml(bOrigin.shortTag)}` : ''}）</div>
          <div class="font-mono fw-600">${escapeHtml(b.id)}</div>
          <div class="text-xs text-muted">${escapeHtml(b.engine)} · ${escapeHtml(b.version)}</div>
        </div>
      </div>
      ${cmp?.rows?.length ? `
        <div class="card-l2">
          <table class="data-table">
            <thead>
              <tr>
                <th>场景</th>
                <th class="col-num">TTFT (A → B)</th>
                <th class="col-num">TPOT (A → B)</th>
                <th class="col-num">ITL p99 (A → B)</th>
                <th class="col-num">Output TPS (A → B)</th>
                <th class="col-num">吞吐变化</th>
              </tr>
            </thead>
            <tbody>
              ${cmp.rows.map((row) => `
                <tr>
                  <td>
                    <div class="text-xs fw-600">${escapeHtml(row.title)}</div>
                    <div class="font-mono text-xs text-subtle">${escapeHtml(row.scenarioId)}</div>
                  </td>
                  <td class="col-num font-mono text-xs">
                    <span class="text-subtle">${fmtNum(row.ttftBase, '', 1)}</span> → <strong>${fmtNum(row.ttftCur, 'ms', 1)}</strong>
                    ${row.ttftDelta.pct !== null ? `<div style="margin-top:2px;">${fmtChip(row.ttftDelta)}</div>` : ''}
                  </td>
                  <td class="col-num font-mono text-xs">
                    <span class="text-subtle">${fmtNum(row.tpotBase, '', 2)}</span> → <strong>${fmtNum(row.tpotCur, 'ms', 2)}</strong>
                    ${row.tpotDelta.pct !== null ? `<div style="margin-top:2px;">${fmtChip(row.tpotDelta)}</div>` : ''}
                  </td>
                  <td class="col-num font-mono text-xs">
                    <span class="text-subtle">${fmtNum(row.itlBase, '', 2)}</span> → <strong>${fmtNum(row.itlCur, 'ms', 2)}</strong>
                  </td>
                  <td class="col-num font-mono text-xs">
                    <span class="text-subtle">${fmtNum(row.tpsBase, '', 1)}</span> → <strong>${fmtNum(row.tpsCur, ' tok/s', 1)}</strong>
                  </td>
                  <td class="col-num">${fmtChip(row.tpsDelta)}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      ` : `<div class="card-l3 text-sm text-muted">所选两份报告均无 scenarios[] 压测指标。</div>`}
    `,
    footerHtml: `<button type="button" class="btn" data-close-overlay="drawer">关闭</button>`,
  };
}

// ── 5. Read-Only Issue Detail Drawer ──
function buildIssueDetail(ctx, d) {
  const item = (ctx.data.issues || []).find((x) => x.id === d.id);
  if (!item) return { titleHtml: '问题单详情', size: 'xl', tabs: [], bodyHtml: '', footerHtml: '<button type="button" class="btn" data-close-overlay="drawer">关闭</button>' };
  return {
    size: 'xl',
    titleHtml: `<span class="font-mono">${escapeHtml(item.id)}</span> ${statusTag(item.status, item.status === 'resolved' ? 'success' : 'warning')}`,
    tabs: [],
    bodyHtml: `
      ${kvGrid([
        { key: '问题编号', val: item.id, mono: true, copy: item.id },
        { key: '状态', val: item.status, mono: true },
        { key: '日期', val: item.date || '—', mono: true },
        { key: '阶段', val: item.stage || '—', mono: true },
        { key: '算力机器', val: item.server || '—', mono: true },
        { key: '关联报告', val: item.receipt_id || '—', mono: true },
      ], 3)}
      <div class="card-l3"><div class="text-sm fw-600" style="margin-bottom:6px;">问题标题</div><div class="text-sm">${escapeHtml(item.title)}</div></div>
      <div class="card-l3"><div class="text-sm fw-600" style="margin-bottom:6px;">问题现象、复现探针与根因摘要</div><div class="text-sm text-muted font-mono" style="white-space:pre-wrap;">${escapeHtml(item.summary || '—')}</div></div>
      <div class="flex-row flex-wrap" style="gap:6px;">${(item.tags || []).map((t) => neutralTag(t)).join('')}</div>
    `,
    footerHtml: `
      <button type="button" class="btn" data-open-issue-form="${escapeHtml(item.id)}">${icon('edit', 14)} 编辑问题单</button>
      <button type="button" class="btn" data-export-issue-md="${escapeHtml(item.id)}">${icon('download', 14)} 导出 Markdown</button>
      <button type="button" class="btn" data-close-overlay="drawer">关闭</button>
    `,
  };
}

// ── 6. Sandbox Logs, Release Detail & Evolution Export Detail Drawers ──
function buildSandboxLogs(ctx, d) {
  const s = (ctx.data.sandboxes || []).find((x) => x.id === d.id);
  return {
    size: 'xl',
    titleHtml: `<span>受管沙箱日志 · ${escapeHtml(s?.container_name || d.id)}</span>`,
    tabs: [],
    bodyHtml: `
      ${s ? kvGrid([
        { key: '容器名', val: s.container_name, mono: true },
        { key: '目标机 / GPU', val: `${s.machine_name || s.machine_id} · GPU ${s.gpu_indices}`, mono: true },
        { key: '内部回环端点', val: `${s.endpoint_url} (${s.served_model_name})`, mono: true },
      ], 3) : ''}
      ${codeBlock({ title: 'docker logs --tail 160', lang: 'log', content: d.logs || '加载中…' })}
    `,
    footerHtml: `
      <button type="button" class="btn" data-open-sandbox-logs="${escapeHtml(d.id)}">${icon('refresh', 14)} 刷新日志</button>
      <button type="button" class="btn" data-close-overlay="drawer">关闭</button>
    `,
  };
}

function buildReleaseDetail(ctx, d) {
  const rel = (ctx.data.releases || []).find((x) => x.id === d.id);
  if (!rel) return { titleHtml: '镜像交付详情', size: 'xl', tabs: [], bodyHtml: '', footerHtml: '<button type="button" class="btn" data-close-overlay="drawer">关闭</button>' };
  const pullCmd = rel.image_ref ? `docker pull ${rel.image_ref}${rel.image_digest ? `@${rel.image_digest}` : ''}` : '';

  return {
    size: 'xl',
    titleHtml: `<span class="font-mono">镜像交付 · ${escapeHtml(rel.tag)}</span> ${neutralTag(rel.backend)}`,
    tabs: [],
    bodyHtml: `
      ${rel.error_message ? alertBanner({ tone: 'error', title: '校验或构建阻断', fact: rel.error_message }) : ''}
      ${kvGrid([
        { key: '发布 Tag', val: rel.tag, mono: true },
        { key: '关联签核报告', val: rel.receipt_id, mono: true },
        { key: '构建机 / 后端', val: `${rel.machine_name || rel.machine_id} · ${rel.backend}`, mono: true },
        { key: '目标镜像坐标', val: rel.image_ref || '待生成', mono: true, copy: pullCmd },
        { key: '镜像 Digest', val: rel.image_digest || '未推送（仅 Dry-Run）', mono: true },
        { key: '隐私与许可校验', val: rel.privacy_report || '等待校验' },
      ], 3)}
      ${rel.compose_yaml ? codeBlock({ title: '可交付 docker-compose.yaml', lang: 'yaml', content: rel.compose_yaml }) : ''}
      ${codeBlock({ title: 'publish_release_image.py 执行日志', lang: 'log', content: rel.build_log || '等待输出…' })}
    `,
    footerHtml: `
      ${rel.status === 'dry_run_ok' ? `<button type="button" class="btn" data-confirm-publish-release="${escapeHtml(rel.id)}" data-target-name="${escapeHtml(rel.tag)}">确认正式构建并推送镜像</button>` : ''}
      ${rel.compose_yaml ? `<button type="button" class="btn" data-download-compose="${escapeHtml(rel.id)}">${icon('download', 14)} 下载 docker-compose.yaml</button>` : ''}
      <button type="button" class="btn" data-close-overlay="drawer">关闭</button>
    `,
  };
}

function buildEvoExportDetail(ctx, d) {
  const ex = (ctx.data.evolutionExports || []).find((x) => x.id === d.id);
  if (!ex) return { titleHtml: '代码演化成果详情', size: 'xl', tabs: [], bodyHtml: '', footerHtml: '<button type="button" class="btn" data-close-overlay="drawer">关闭</button>' };

  return {
    size: 'xl',
    titleHtml: `<span>${escapeHtml(ex.name)}</span> ${neutralTag((ex.component || 'xengine').toUpperCase())}`,
    tabs: [],
    bodyHtml: `
      ${kvGrid([
        { key: '导出 ID', val: ex.id, mono: true, copy: ex.id },
        { key: '演化分支', val: ex.branch_name || '—', mono: true },
        { key: '提交范围', val: `${(ex.base_commit || '').slice(0, 12)} → ${(ex.head_commit || '').slice(0, 12)} (${ex.commit_count} commits)`, mono: true },
        { key: '来源节点 / 仓库', val: `${ex.machine_name || '控制面'} · ${ex.repo_path}`, mono: true },
        { key: '关联签核报告', val: ex.receipt_id || '—', mono: true },
        { key: '产物指纹 / 远端', val: ex.export_mode === 'online_push' ? `${ex.remote_url} (${ex.pushed_ref})` : (ex.bundle_sha256 ? `sha256:${ex.bundle_sha256.slice(0, 16)}` : '—'), mono: true },
      ], 3)}
      ${ex.privacy_report ? alertBanner({ tone: ex.privacy_ok ? 'success' : 'error', title: 'Fail-Closed 隐私脱敏扫描结果', fact: ex.privacy_report }) : ''}
      ${ex.merge_guide ? codeBlock({ title: '合并回上游原版本指引 (MERGE_GUIDE.md)', lang: 'markdown', content: ex.merge_guide }) : ''}
      ${ex.diff_stat ? codeBlock({ title: '变更文件统计 (git diff --stat)', lang: 'text', content: ex.diff_stat }) : ''}
      ${ex.commits?.length ? `
        <div class="card-l2">
          <div class="card-header"><span class="card-title">包含的本地 Git 提交 (${ex.commits.length})</span></div>
          <div class="table-scroll">
            <table class="data-table">
              <thead><tr><th>SHA</th><th>提交说明</th><th>作者</th><th>时间</th></tr></thead>
              <tbody>
                ${ex.commits.map((c) => `<tr><td class="font-mono text-xs">${escapeHtml(c.short)}</td><td class="text-sm">${escapeHtml(c.subject)}</td><td class="text-xs text-muted">${escapeHtml(c.author)}</td><td class="font-mono text-xs text-subtle">${escapeHtml((c.date || '').slice(0, 19))}</td></tr>`).join('')}
              </tbody>
            </table>
          </div>
        </div>
      ` : ''}
    `,
    footerHtml: `
      ${ex.export_mode !== 'online_push' && ex.bundle_path ? `<a class="btn" href="/api/evolution/exports/${encodeURIComponent(ex.id)}/download" download>${icon('download', 14)} 下载离线成果包 (.tar.gz)</a>` : ''}
      <button type="button" class="btn" data-close-overlay="drawer">关闭</button>
    `,
  };
}

// ── Shared Tool-Use Agent Timeline & L0–L4 Gate Bar Renderers ──
function formatDiffHtml(diffText) {
  return String(diffText || '')
    .split('\n')
    .map((ln) => {
      const esc = escapeHtml(ln);
      if (ln.startsWith('+') && !ln.startsWith('+++')) return `<span class="agent-diff-line-add">${esc}</span>`;
      if (ln.startsWith('-') && !ln.startsWith('---')) return `<span class="agent-diff-line-del">${esc}</span>`;
      if (ln.startsWith('@@')) return `<span class="agent-diff-line-hunk">${esc}</span>`;
      return `<span>${esc}</span>\n`;
    })
    .join('');
}

function cleanAgentToolTitle(rawTitle) {
  const s = String(rawTitle || '');
  const map = {
    run_container_python: 'run_container_python（容器 GPU 执行）',
    read_file: 'read_file（读取文件）',
    write_file: 'write_file（落盘源码）',
    edit_file: 'edit_file（增量修改）',
    list_files: 'list_files（浏览目录）',
    grep_search: 'grep_search（检索源码）',
    verify_ladder: 'verify_ladder（L0–L2 阶梯门控）',
    register_capability: 'register_capability（注册模型能力）',
    finish_task: 'finish_task（提交完成）',
  };
  let cleaned = s.replace(/\bxforge_xforge_/g, '').replace(/\bxforge_/g, '');
  Object.entries(map).forEach(([k, v]) => {
    if (cleaned.startsWith(`${k} `)) cleaned = v + cleaned.slice(k.length);
    else if (cleaned === k) cleaned = v;
  });
  return cleaned;
}

function summarizeEventPreview(rawText, maxLen = 180) {
  const lines = String(rawText || '')
    .replace(/\[STDOUT\]|\[STDERR\]/g, '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('import base64; exec(compile('));
  if (!lines.length) return '';
  const joined = lines.slice(0, 2).join(' · ');
  return joined.length > maxLen ? `${joined.slice(0, maxLen)}…` : joined;
}

export function renderAgentEventItem(ev, opts = {}) {
  const et = ev.event_type || 'status';
  const p = ev.payload || {};
  const autoOpen = Boolean(opts.autoOpen);
  const isFail = (et === 'tool_result' && p.ok === false) || (et === 'gate_check' && p.ok === false) || et === 'error';
  const badgeMap = {
    thinking: ['思考', 'navy'],
    assistant_text: ['说明', 'neutral'],
    tool_call: ['工具调用', 'navy'],
    tool_result: [p.ok === false ? '工具失败' : '工具输出', p.ok === false ? 'error' : 'success'],
    file_diff: ['代码变更', 'warning'],
    gate_check: [p.ok ? '门控通过' : '门控未过', p.ok ? 'success' : 'error'],
    user_steer: ['人工纠偏', 'navy'],
    paused: ['检查点暂停', 'warning'],
    error: ['异常', 'error'],
    done: ['结束', p.status === 'completed' ? 'success' : 'warning'],
    status: ['状态', 'neutral'],
  };
  const [bLbl, bTone] = badgeMap[et] || ['事件', 'neutral'];
  const ts = ev.created_at ? String(ev.created_at).slice(11, 19) : '';
  const displayTitle = cleanAgentToolTitle(ev.title || et);

  let bodyHtml = '';
  if (et === 'file_diff' && p.diff) {
    bodyHtml = `<details ${autoOpen ? 'open' : ''}><summary class="text-xs text-muted" style="cursor:pointer;margin-top:4px;">查看代码 Diff：${escapeHtml(p.path || '')}（${Number(p.bytes || 0)} B）</summary><div class="agent-ev-body font-mono">${formatDiffHtml(p.diff)}</div></details>`;
  } else if (et === 'thinking' && p.text) {
    const prev = summarizeEventPreview(p.text, 200);
    bodyHtml = `<details ${autoOpen ? 'open' : ''}><summary class="text-xs" style="cursor:pointer;margin-top:4px;color:var(--c-ink-2);line-height:1.45;">${escapeHtml(prev || '展开模型思考过程')}</summary><div class="agent-ev-body">${escapeHtml(p.text)}</div></details>`;
  } else if (et === 'tool_call' && p.args) {
    bodyHtml = `<div class="agent-ev-body font-mono">${escapeHtml(JSON.stringify(p.args, null, 2))}</div>`;
  } else if (et === 'tool_result' && p.output) {
    const prev = summarizeEventPreview(p.output, 190);
    bodyHtml = `<details ${p.ok === false || autoOpen ? 'open' : ''}><summary class="text-xs font-mono" style="cursor:pointer;margin-top:4px;color:${p.ok === false ? 'var(--c-error-ink)' : 'var(--c-ink-2)'};line-height:1.45;">${escapeHtml(prev || (p.ok === false ? '查看报错输出' : '展开工具输出'))}</summary><div class="agent-ev-body font-mono">${escapeHtml(p.output)}</div></details>`;
  } else if (et === 'gate_check' && p.log) {
    bodyHtml = `<details ${p.ok === false || autoOpen ? 'open' : ''}><summary class="text-xs text-muted" style="cursor:pointer;margin-top:4px;">${escapeHtml(p.summary || `查看 ${p.level || ''} 校验详情`)}</summary><div class="agent-ev-body font-mono">${escapeHtml(p.log)}</div></details>`;
  } else if (et === 'assistant_text' && p.text) {
    bodyHtml = `<div class="agent-ev-body" style="font-family:inherit;">${escapeHtml(p.text)}</div>`;
  } else if (et === 'user_steer' && p.message) {
    bodyHtml = `<div class="agent-ev-body" style="font-family:inherit;">${escapeHtml(p.message)}</div>`;
  }

  return `
    <div class="agent-ev ev-${escapeHtml(et)} ${isFail ? 'is-fail' : ''}" data-agent-ev-id="${Number(ev.id || 0)}">
      <div class="agent-ev-head">
        <div class="flex-row flex-wrap" style="gap:6px;">
          ${ev.step_no ? `<span class="font-mono text-xs text-subtle">S${ev.step_no}</span>` : ''}
          ${statusTag(bLbl, bTone, false)}
          <strong class="text-xs">${escapeHtml(displayTitle)}</strong>
        </div>
        <span class="font-mono text-xs text-subtle">${escapeHtml(ts)}</span>
      </div>
      ${bodyHtml}
    </div>
  `;
}

export function renderAgentGateBar(events, activeRun = null, task = null, receipts = []) {
  const gates = {};
  for (const ev of (events || [])) {
    if (ev.event_type === 'gate_check' && ev.payload?.level) {
      gates[ev.payload.level] = ev.payload;
    }
  }
  if (activeRun?.validation_ok === true) {
    const vSum = String(activeRun.validation_summary || '');
    if (!gates.L0) gates.L0 = { level: 'L0', ok: true };
    if (!gates.L1) gates.L1 = { level: 'L1', ok: true };
    if (!gates.L2 && (/L2|阶梯验证全部通过/i.test(vSum) || vSum.includes('Runner='))) {
      gates.L2 = { level: 'L2', ok: true };
    }
  }
  if (task?.sandbox_id && !gates.L3) {
    gates.L3 = { level: 'L3', ok: true };
  }
  if (task?.result_receipt_id && !gates.L4) {
    const rcp = (receipts || []).find((r) => r.id === task.result_receipt_id);
    gates.L4 = { level: 'L4', ok: rcp ? rcp.gatesPassed !== false : task.status !== 'failed' };
  }
  const defs = [
    ['L0', 'L0 语法与能力'],
    ['L1', 'L1 容器与实例化'],
    ['L2', 'L2 前向对齐'],
    ...(gates.L3 ? [['L3', 'L3 沙箱 /ready']] : []),
    ...(gates.L4 ? [['L4', 'L4 Evalith 门控']] : []),
  ];
  return defs.map(([lvl, label]) => {
    const g = gates[lvl];
    const cls = g ? (g.ok ? 'is-ok' : 'is-fail') : '';
    const mark = g ? (g.ok ? '✓' : '✕') : '○';
    return `<span class="agent-gate-pill ${cls}">${mark} ${escapeHtml(label)}</span>`;
  }).join('');
}
