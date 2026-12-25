// Overlays — All Phase 1 CRUD Drawers (Machines, Weights, Weight Inspector, Scan, AI Providers, AI Models, Receipts, Issues) + Confirm Modal
import { icon } from './icons.js';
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
  }, 3400);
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
    drawerRoot.innerHTML = '';
  } else {
    const d = ctx.ui.drawer;
    let c = { titleHtml: '', size: 'lg', tabs: [], bodyHtml: '', footerHtml: '' };
    if (d.type === 'machine-form') c = buildMachineForm(ctx, d);
    else if (d.type === 'machine-detail') c = buildMachineDetail(ctx, d);
    else if (d.type === 'weight-form') c = buildWeightForm(ctx, d);
    else if (d.type === 'weight-detail') c = buildWeightDetail(ctx, d);
    else if (d.type === 'scan-weights') c = buildScanWeightsDrawer(ctx, d);
    else if (d.type === 'provider-form') c = buildProviderForm(ctx, d);
    else if (d.type === 'discover-models') c = buildDiscoverModelsDrawer(ctx, d);
    else if (d.type === 'aimodel-form') c = buildAiModelForm(ctx, d);
    else if (d.type === 'receipt') c = buildReceiptDrawer(ctx, d);
    else if (d.type === 'compare') c = buildCompareDrawer(ctx, d);
    else if (d.type === 'import-receipt') c = buildImportReceiptDrawer(ctx, d);
    else if (d.type === 'issue') c = buildIssueDetail(ctx, d);
    else if (d.type === 'issue-form') c = buildIssueForm(ctx, d);
    else if (d.type === 'comp-form') c = buildComponentForm(ctx, d);
    else if (d.type === 'image-form') c = buildImageForm(ctx, d);
    else if (d.type === 'image-scan') c = buildImageScanDrawer(ctx, d);
    else if (d.type === 'image-load-tar') c = buildImageLoadTarDrawer(ctx, d);
    else if (d.type === 'oenv-form') c = buildOfflineEnvForm(ctx, d);
    else if (d.type === 'task-detail') c = buildTaskDetail(ctx, d);
    else if (d.type === 'day0-retry') c = buildDay0RetryDrawer(ctx, d);
    else if (d.type === 'day0-prompt') c = buildDay0PromptDrawer(ctx, d);
    else if (d.type === 'sandbox-form') c = buildSandboxForm(ctx, d);
    else if (d.type === 'sandbox-logs') c = buildSandboxLogs(ctx, d);
    else if (d.type === 'release-form') c = buildReleaseForm(ctx, d);
    else if (d.type === 'release-detail') c = buildReleaseDetail(ctx, d);
    else if (d.type === 'init-evo-ws') c = buildInitEvoWsDrawer(ctx, d);
    else if (d.type === 'evo-export-form') c = buildEvoExportForm(ctx, d);
    else if (d.type === 'evo-export-detail') c = buildEvoExportDetail(ctx, d);
    else if (d.type === 'campaign-form') c = buildCampaignForm(ctx, d);
    else if (d.type === 'competitor-form') c = buildCompetitorForm(ctx, d);
    else if (d.type === 'round-form') c = buildRoundForm(ctx, d);
    else if (d.type === 'dead-end-form') c = buildDeadEndForm(ctx, d);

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
          <div class="drawer-body">${c.bodyHtml}</div>
          ${c.footerHtml ? `<div class="drawer-footer">${c.footerHtml}</div>` : ''}
        </div>
      </div>
    `;
  }

  if (!ctx.ui.modal) {
    modalRoot.innerHTML = '';
  } else {
    const m = ctx.ui.modal;
    modalRoot.innerHTML = `
      <div class="modal-backdrop open" data-backdrop-close="modal" role="dialog" aria-modal="true">
        <div class="modal-dialog modal-sm">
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

// ── 1. Machine Form & Detail ──

function buildMachineForm(ctx, d) {
  const existing = d.id && d.id !== 'new' ? ctx.data.machines.find((x) => x.id === d.id) : null;
  const f = d.form || (existing ? {
    ...existing,
    ssh_auth_type: existing.ssh_auth_type || 'key_path',
    ssh_key_content: '',
    ssh_password: '',
  } : {
    name: '',
    connection_mode: 'ssh',
    ssh_host: '',
    ssh_port: 22,
    ssh_user: 'root',
    ssh_auth_type: 'key_paste',
    ssh_key_path: '',
    ssh_key_content: '',
    ssh_password: '',
    backend: 'sm120',
    hardware_summary: '',
    auth_status: 'available',
    notes: '',
  });
  d.form = f;

  return {
    size: 'md',
    titleHtml: `<span>${existing ? '编辑算力机器' : '新增算力机器'}</span>`,
    tabs: [],
    bodyHtml: `
      <div class="kv-grid cols-2">
        <div class="field-group">
          <label class="field-label">机器名称 *</label>
          <input class="input-field" value="${escapeHtml(f.name)}" data-form-field="name" placeholder="例如：ws-200 或 bodesi-102" />
        </div>
        <div class="field-group">
          <label class="field-label">连接方式 *</label>
          <select class="select-ctrl" style="height:40px;" data-form-field="connection_mode">
            <option value="ssh" ${f.connection_mode === 'ssh' ? 'selected' : ''}>SSH 远端节点</option>
            <option value="local" ${f.connection_mode === 'local' ? 'selected' : ''}>本机直连（XForge 所在宿主机）</option>
          </select>
        </div>
      </div>

      ${f.connection_mode === 'ssh' ? `
        <div class="kv-grid cols-2">
          <div class="field-group">
            <label class="field-label">SSH 主机 IP / 域名 *</label>
            <input class="input-field font-mono" value="${escapeHtml(f.ssh_host)}" data-form-field="ssh_host" placeholder="例如：117.160.123.99" />
            <span class="field-help">须填后端宿主机可解析的真实 IP/域名，勿只填本机 SSH 别名</span>
          </div>
          <div class="field-group">
            <label class="field-label">SSH 端口 / 用户</label>
            <div class="flex-row">
              <input type="number" class="input-field font-mono" style="width:96px;" value="${escapeHtml(f.ssh_port)}" data-form-field="ssh_port" />
              <input class="input-field font-mono" style="flex:1;" value="${escapeHtml(f.ssh_user)}" data-form-field="ssh_user" placeholder="root" />
            </div>
          </div>
        </div>
        <div class="field-group">
          <label class="field-label">SSH 认证方式</label>
          <select class="select-ctrl" style="height:40px;" data-form-field="ssh_auth_type">
            <option value="key_paste" ${f.ssh_auth_type === 'key_paste' ? 'selected' : ''}>粘贴私钥内容（后端 0600 托管，不回显明文）</option>
            <option value="key_path" ${f.ssh_auth_type === 'key_path' ? 'selected' : ''}>指定后端服务器已有私钥文件路径</option>
            <option value="password" ${f.ssh_auth_type === 'password' ? 'selected' : ''}>SSH 密码认证（sshpass）</option>
          </select>
        </div>
        ${f.ssh_auth_type === 'key_paste' ? `
          <div class="field-group">
            <label class="field-label">SSH 私钥内容 ${existing?.has_managed_key ? '（已托管私钥，留空保持不变）' : ''}</label>
            <textarea class="textarea-field font-mono" style="min-height:96px;" data-form-field="ssh_key_content" placeholder="-----BEGIN OPENSSH PRIVATE KEY-----&#10;...">${escapeHtml(f.ssh_key_content)}</textarea>
          </div>
        ` : f.ssh_auth_type === 'password' ? `
          <div class="field-group">
            <label class="field-label">SSH 密码 ${existing?.has_ssh_password ? '（已保存密码，留空保持不变）' : ''}</label>
            <input type="password" class="input-field font-mono" value="${escapeHtml(f.ssh_password)}" data-form-field="ssh_password" placeholder="${existing?.has_ssh_password ? '留空表示不修改密码' : '输入 SSH 登录密码'}" />
          </div>
        ` : `
          <div class="field-group">
            <label class="field-label">后端服务器私钥路径（可选，留空走默认 SSH 密钥）</label>
            <input class="input-field font-mono" value="${escapeHtml(f.ssh_key_path)}" data-form-field="ssh_key_path" placeholder="/root/.ssh/5090.txt" />
          </div>
        `}
      ` : `<div class="card-l3 text-xs text-muted">选择「本机直连」后，硬件探测与模型权重解析将直接在 XForge 后端所在宿主机上执行只读命令。</div>`}

      <div class="kv-grid cols-2">
        <div class="field-group">
          <label class="field-label">加速卡后端 (Backend) *</label>
          <select class="select-ctrl" style="height:40px;" data-form-field="backend">
            <option value="sm120" ${f.backend === 'sm120' ? 'selected' : ''}>sm120 (NVIDIA Blackwell)</option>
            <option value="sail" ${f.backend === 'sail' ? 'selected' : ''}>sail (平头哥 PPU-ZW810E)</option>
            <option value="ascend" ${f.backend === 'ascend' ? 'selected' : ''}>ascend (华为昇腾 910C/950PR)</option>
            <option value="dcu" ${f.backend === 'dcu' ? 'selected' : ''}>dcu (海光 DCU BW1000)</option>
          </select>
        </div>
        <div class="field-group">
          <label class="field-label">授权与可用状态 *</label>
          <select class="select-ctrl" style="height:40px;" data-form-field="auth_status">
            <option value="available" ${f.auth_status === 'available' ? 'selected' : ''}>可用（允许探测与调度）</option>
            <option value="readonly" ${f.auth_status === 'readonly' ? 'selected' : ''}>只读（仅允许探测，禁止跑任务）</option>
            <option value="forbidden" ${f.auth_status === 'forbidden' ? 'selected' : ''}>禁止使用（彻底阻断连接）</option>
          </select>
        </div>
      </div>

      <div class="field-group">
        <label class="field-label">硬件配置摘要（探测后也会自动回填）</label>
        <input class="input-field" value="${escapeHtml(f.hardware_summary)}" data-form-field="hardware_summary" placeholder="例如：8× NVIDIA RTX 5090 (32 GiB/卡)" />
      </div>

      <div class="field-group">
        <label class="field-label">关键约束与备注</label>
        <textarea class="textarea-field" data-form-field="notes" placeholder="例如：使用前需避开 CI 任务、VPN 要求等">${escapeHtml(f.notes)}</textarea>
      </div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-primary" data-submit-machine="${existing ? escapeHtml(existing.id) : 'new'}">${icon('check', 14)} ${existing ? '保存修改' : '确认新增'}</button>
      <button type="button" class="btn" data-close-overlay="drawer">取消</button>
    `,
  };
}

function buildMachineDetail(ctx, d) {
  const m = ctx.data.machines.find((x) => x.id === d.id);
  if (!m) return { titleHtml: '算力机器详情', size: 'lg', tabs: [], bodyHtml: '', footerHtml: '' };

  const probe = m.last_probe;
  const gpus = probe?.gpus || [];
  const procs = probe?.processes || [];

  return {
    size: 'lg',
    titleHtml: `<span class="font-mono">${escapeHtml(m.name)}</span> ${neutralTag(m.backend)} ${m.auth_status === 'available' ? statusTag('可用', 'success') : m.auth_status === 'readonly' ? statusTag('只读', 'warning') : statusTag('禁止使用', 'error')}`,
    tabs: [],
    bodyHtml: `
      ${kvGrid([
        { key: '连接模式', val: m.connection_mode === 'local' ? '本机直连 (local)' : 'SSH 远端' },
        { key: 'SSH 地址', val: m.connection_mode === 'local' ? 'localhost' : `${m.ssh_user ? `${m.ssh_user}@` : ''}${m.ssh_host}:${m.ssh_port}`, mono: true },
        { key: '硬件摘要', val: m.hardware_summary || '—' },
        { key: '最近探测时间', val: fmtDate(m.last_probe_at), mono: true },
        { key: '主机名 / 架构', val: probe?.hostname ? `${probe.hostname} (${probe.arch})` : '—', mono: true },
        { key: 'CPU / 内存 / 驱动', val: probe?.cpuCount ? `${probe.cpuCount} 核 · ${probe.memTotalGiB ?? '—'} GiB · ${probe.driverVersion || probe.acceleratorTool || '—'}` : '—', mono: true },
      ], 3)}

      ${m.last_probe_ok === false ? alertBanner({
        tone: 'error',
        title: '最近一次真实探测失败',
        fact: probe?.error || '连接或执行失败',
      }) : ''}

      ${gpus.length ? `
        <div class="card-l2">
          <div class="card-header"><span class="card-title">真实加速卡实时遥测（来自 ${escapeHtml(probe.acceleratorTool || 'smi')}）</span></div>
          <div class="table-scroll">
            <table class="data-table">
              <thead><tr><th>卡号</th><th>型号</th><th class="col-num">已用 / 总显存 (MiB)</th><th class="col-num">剩余 (MiB)</th><th class="col-num">利用率</th><th class="col-num">温度</th></tr></thead>
              <tbody>
                ${gpus.map((g) => `
                  <tr>
                    <td class="font-mono fw-600">GPU ${g.index}</td>
                    <td class="text-sm">${escapeHtml(g.name)}</td>
                    <td class="col-num">${g.memUsedMiB} / ${g.memTotalMiB}</td>
                    <td class="col-num">${g.memFreeMiB}</td>
                    <td class="col-num">${g.utilPct != null ? `${g.utilPct}%` : '—'}</td>
                    <td class="col-num">${g.tempC != null ? `${g.tempC}°C` : '—'}</td>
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
                ${procs.map((p) => `<tr><td class="font-mono">${escapeHtml(p.pid)}</td><td class="font-mono text-xs">${escapeHtml(p.name)}</td><td class="col-num">${escapeHtml(p.usedMemMiB)}</td></tr>`).join('')}
              </tbody>
            </table>
          </div>
        </div>
      ` : ''}
    `,
    footerHtml: `
      <button type="button" class="btn btn-primary" ${m.auth_status === 'forbidden' ? 'disabled' : ''} data-probe-machine="${escapeHtml(m.id)}">${icon('refresh', 14)} 立即探测硬件</button>
      <button type="button" class="btn" data-open-machine-form="${escapeHtml(m.id)}">编辑配置</button>
      <button type="button" class="btn" data-close-overlay="drawer">关闭</button>
    `,
  };
}

// ── 2 & 3. Model Weights Form, Detail (Key Metadata), Directory Scanner ──

function buildWeightForm(ctx, d) {
  const existing = d.id && d.id !== 'new' ? ctx.data.weights.find((x) => x.id === d.id) : null;
  const machines = ctx.data.machines;
  const f = d.form || (existing ? { ...existing, auto_inspect: false } : {
    name: '',
    machine_id: machines.find((m) => m.auth_status !== 'forbidden')?.id || machines[0]?.id || '',
    path: '',
    source: 'local',
    notes: '',
    auto_inspect: true,
  });
  d.form = f;

  return {
    size: 'md',
    titleHtml: `<span>${existing ? '编辑模型权重' : '登记模型权重'}</span>`,
    tabs: [],
    bodyHtml: `
      <div class="field-group">
        <label class="field-label">权重展示名称 *</label>
        <input class="input-field" value="${escapeHtml(f.name)}" data-form-field="name" placeholder="例如：MiMo-V2.6-Distill-Qwen-9B" />
      </div>
      <div class="field-group">
        <label class="field-label">所属算力机器 *</label>
        <select class="select-ctrl" style="height:40px;" data-form-field="machine_id">
          ${machines.map((m) => `
            <option value="${escapeHtml(m.id)}" ${f.machine_id === m.id ? 'selected' : ''}>
              ${escapeHtml(m.name)} (${escapeHtml(m.backend)} · ${m.connection_mode === 'local' ? '本机' : m.ssh_host || 'SSH'})
            </option>
          `).join('')}
        </select>
      </div>
      <div class="field-group">
        <label class="field-label">权重目录绝对路径 *</label>
        <input class="input-field font-mono" value="${escapeHtml(f.path)}" data-form-field="path" placeholder="/data/models/Qwen4-35B-A3B" />
        <span class="field-help">目录内应包含 <code>config.json</code> 及 <code>.safetensors</code> / <code>.bin</code> 权重文件。</span>
      </div>
      <div class="field-group">
        <label class="field-label">来源标记</label>
        <select class="select-ctrl" style="height:40px;" data-form-field="source">
          <option value="local" ${f.source === 'local' ? 'selected' : ''}>本地已有权重</option>
          <option value="huggingface" ${f.source === 'huggingface' ? 'selected' : ''}>HuggingFace</option>
          <option value="modelscope" ${f.source === 'modelscope' ? 'selected' : ''}>ModelScope</option>
        </select>
      </div>
      <div class="field-group">
        <label class="field-label">备注</label>
        <textarea class="textarea-field" data-form-field="notes" placeholder="用途、量化来源、校验记录等">${escapeHtml(f.notes)}</textarea>
      </div>
      ${!existing ? `
        <label class="flex-row" style="cursor:pointer;">
          <input type="checkbox" class="checkbox-ctrl" ${f.auto_inspect ? 'checked' : ''} data-form-check="auto_inspect" />
          <span class="text-sm">保存后立即自动读取远端目录解析关键信息（config.json / 分片 / XEngine 预检）</span>
        </label>
      ` : ''}
    `,
    footerHtml: `
      <button type="button" class="btn btn-primary" data-submit-weight="${existing ? escapeHtml(existing.id) : 'new'}">${icon('check', 14)} ${existing ? '保存修改' : '保存并登记'}</button>
      <button type="button" class="btn" data-close-overlay="drawer">取消</button>
    `,
  };
}

function buildWeightDetail(ctx, d) {
  const w = ctx.data.weights.find((x) => x.id === d.id);
  if (!w) return { titleHtml: '权重详情', size: 'lg', tabs: [], bodyHtml: '', footerHtml: '' };

  const meta = w.metadata;
  const compat = meta?.xengineCompatibility;

  return {
    size: 'lg',
    titleHtml: `<span>${escapeHtml(w.name)}</span> ${neutralTag(w.machine_name || w.machine_id)}`,
    tabs: [],
    bodyHtml: `
      ${w.inspect_status === 'error' ? alertBanner({
        tone: 'error',
        title: '获取权重关键信息失败',
        fact: w.inspect_error,
        actionText: '请确认目录路径存在且所在机器可连通后重新点击「重新获取关键信息」。',
      }) : ''}

      ${compat ? alertBanner({
        tone: compat.matchedOnTargetBackend ? 'success' : 'warning',
        title: compat.matchedOnTargetBackend
          ? `XEngine 支持矩阵预检通过（${compat.targetBackend}）`
          : `XEngine 当前 ${compat.targetBackend} 矩阵未覆盖此模型（需 Day-0 Runner）`,
        fact: compat.matchedOnTargetBackend
          ? `匹配 Runner：${compat.matchedRunners.join(', ')}；已验证精度：${compat.matchedPrecisions.join(', ')}。`
          : `model_type=${meta.modelType || 'unknown'} 在 ${compat.targetBackend} 暂无已验证 Runner${compat.matchedOtherBackends?.length ? `（其他后端已支持：${compat.matchedOtherBackends.join(', ')}）` : ''}。`,
        actionText: compat.estimatedMinVramGiB ? `权重物理体积 ${meta.totalWeightGiB} GiB，粗略估算最低显存需求 ≈ ${compat.estimatedMinVramGiB} GiB（含 KV/开销）。` : undefined,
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
          { key: 'Tool Call 模板特征', val: (meta.toolCallHints || []).join(', ') || '未检测到显式标签', mono: true },
        ], 3)}
        ${codeBlock({ title: '完整解析 JSON (config + shards + compatibility)', lang: 'json', content: JSON.stringify(meta, null, 2) })}
      ` : `<div class="card-l3 text-sm text-muted">尚未解析该权重的真实关键信息。点击下方「立即获取关键信息」将读取目标机上的 <code>config.json</code>、<code>tokenizer_config.json</code> 与分片清单。</div>`}
    `,
    footerHtml: `
      <button type="button" class="btn btn-primary" data-inspect-weight="${escapeHtml(w.id)}">${icon('refresh', 14)} 立即获取关键信息</button>
      <button type="button" class="btn" data-open-weight-form="${escapeHtml(w.id)}">编辑登记</button>
      <button type="button" class="btn" data-close-overlay="drawer">关闭</button>
    `,
  };
}

function buildScanWeightsDrawer(ctx, d) {
  const machines = ctx.data.machines.filter((m) => m.auth_status !== 'forbidden');
  const f = d.form || { machine_id: machines[0]?.id || '', base_dir: '/data/models' };
  d.form = f;
  const scanRes = d.scanResult;

  return {
    size: 'lg',
    titleHtml: `<span>扫描算力机器目录并导入权重</span>`,
    tabs: [],
    bodyHtml: `
      <div class="kv-grid cols-2">
        <div class="field-group">
          <label class="field-label">目标机器 *</label>
          <select class="select-ctrl" style="height:40px;" data-form-field="machine_id">
            ${machines.map((m) => `<option value="${escapeHtml(m.id)}" ${f.machine_id === m.id ? 'selected' : ''}>${escapeHtml(m.name)} (${m.connection_mode === 'local' ? '本机' : m.ssh_host})</option>`).join('')}
          </select>
        </div>
        <div class="field-group">
          <label class="field-label">扫描根目录 *</label>
          <input class="input-field font-mono" value="${escapeHtml(f.base_dir)}" data-form-field="base_dir" placeholder="/data/models" />
        </div>
      </div>
      <div class="flex-row">
        <button type="button" class="btn btn-primary" ${ctx.ui.busyKey === 'scan' ? 'disabled' : ''} data-exec-scan-weights="1">${icon('search', 14)} ${ctx.ui.busyKey === 'scan' ? '扫描中…' : '开始扫描目录'}</button>
        <span class="text-xs text-subtle">自动查找含 <code>config.json</code> 的子目录并统计真实分片大小</span>
      </div>
      ${scanRes ? (scanRes.items?.length ? `
        <div class="card-l2">
          <table class="data-table">
            <thead><tr><th>目录名 / 路径</th><th>model_type</th><th class="col-num">分片 / 体积</th><th class="col-actions">操作</th></tr></thead>
            <tbody>
              ${scanRes.items.map((it) => `
                <tr>
                  <td><div class="fw-500">${escapeHtml(it.name)}</div><div class="cell-sub font-mono">${escapeHtml(it.path)}</div></td>
                  <td class="font-mono text-xs">${escapeHtml(it.modelType || '—')}</td>
                  <td class="col-num">${it.shardCount} 片 · ${it.sizeGiB} GiB</td>
                  <td class="col-actions">
                    <button type="button" class="btn btn-sm" data-import-scanned-weight="${escapeHtml(it.path)}" data-scanned-name="${escapeHtml(it.name)}" data-scanned-machine="${escapeHtml(f.machine_id)}">导入并解析</button>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      ` : `<div class="card-l3 text-sm text-muted">目录 <code>${escapeHtml(scanRes.baseDir)}</code> 下未发现包含 <code>config.json</code> 的模型子目录。</div>`) : ''}
    `,
    footerHtml: `<button type="button" class="btn" data-close-overlay="drawer">关闭</button>`,
  };
}

// ── 4. AI Provider & AI Model Forms ──

function buildProviderForm(ctx, d) {
  const existing = d.id && d.id !== 'new' ? ctx.data.providers.find((x) => x.id === d.id) : null;
  const presets = ctx.data.providerPresets || [];
  const initPreset = !existing && d.presetKey ? presets.find((p) => p.key === d.presetKey) : null;
  const f = d.form || (existing ? {
    name: existing.name,
    provider_type: existing.provider_type,
    base_url: existing.base_url,
    api_key: '',
    proxy_url: existing.proxy_url,
    timeout_s: existing.timeout_s,
    enabled: existing.enabled,
    notes: existing.notes,
    key_hint: 'sk-...',
  } : initPreset ? {
    name: initPreset.name,
    provider_type: initPreset.provider_type,
    base_url: initPreset.base_url,
    api_key: '',
    proxy_url: '',
    timeout_s: initPreset.timeout_s || 30,
    enabled: true,
    notes: initPreset.notes || '',
    key_hint: initPreset.key_hint || 'sk-...',
  } : {
    name: '',
    provider_type: 'openai_compatible',
    base_url: 'https://api.openai.com/v1',
    api_key: '',
    proxy_url: '',
    timeout_s: 30,
    enabled: true,
    notes: '',
    key_hint: 'sk-...',
  });
  d.form = f;

  return {
    size: 'md',
    titleHtml: `<span>${existing ? '编辑 AI 服务商' : '新增 AI 服务商'}</span>`,
    tabs: [],
    bodyHtml: `
      ${!existing && presets.length ? `
        <div class="card-l3 flex-col" style="gap:8px;">
          <div class="text-xs fw-600">快速套用内置常见供应商模板（自动填协议与官方 Base URL）</div>
          <div class="flex-row flex-wrap" style="gap:6px;">
            ${presets.map((pr) => `
              <button type="button" class="btn btn-sm ${f.base_url === pr.base_url ? 'btn-primary' : ''}" data-apply-provider-preset="${escapeHtml(pr.key)}">${escapeHtml(pr.name)}</button>
            `).join('')}
          </div>
        </div>
      ` : ''}
      <div class="kv-grid cols-2">
        <div class="field-group">
          <label class="field-label">服务商名称 *</label>
          <input class="input-field" value="${escapeHtml(f.name)}" data-form-field="name" placeholder="例如：DeepSeek / Kimi / 内网 XEngine" />
        </div>
        <div class="field-group">
          <label class="field-label">接口协议 *</label>
          <select class="select-ctrl" style="height:40px;" data-form-field="provider_type">
            <option value="openai_compatible" ${f.provider_type === 'openai_compatible' ? 'selected' : ''}>OpenAI 兼容 (/v1)</option>
            <option value="anthropic" ${f.provider_type === 'anthropic' ? 'selected' : ''}>Anthropic (/v1/messages)</option>
            <option value="gemini" ${f.provider_type === 'gemini' ? 'selected' : ''}>Google Gemini (v1beta)</option>
            <option value="local_xengine" ${f.provider_type === 'local_xengine' ? 'selected' : ''}>本地 XEngine / vLLM / Ollama</option>
          </select>
        </div>
      </div>
      <div class="field-group">
        <label class="field-label">Base URL *</label>
        <input class="input-field font-mono" value="${escapeHtml(f.base_url)}" data-form-field="base_url" placeholder="https://api.moonshot.cn/v1" />
      </div>
      <div class="field-group">
        <label class="field-label">API Key ${existing?.has_api_key ? `（已保存：${existing.api_key_masked}，留空保持不变）` : '（可选，本地端点可留空）'}</label>
        <input type="password" class="input-field font-mono" value="${escapeHtml(f.api_key)}" data-form-field="api_key" placeholder="${existing?.has_api_key ? '留空表示不修改已存密钥' : escapeHtml(f.key_hint || 'sk-...')}" />
      </div>
      <div class="kv-grid cols-2">
        <div class="field-group">
          <label class="field-label">HTTP 代理（可选）</label>
          <input class="input-field font-mono" value="${escapeHtml(f.proxy_url)}" data-form-field="proxy_url" placeholder="http://127.0.0.1:7890" />
        </div>
        <div class="field-group">
          <label class="field-label">超时秒数</label>
          <input type="number" class="input-field font-mono" value="${escapeHtml(f.timeout_s)}" data-form-field="timeout_s" />
        </div>
      </div>
      <div class="field-group">
        <label class="field-label">备注</label>
        <textarea class="textarea-field" data-form-field="notes">${escapeHtml(f.notes)}</textarea>
      </div>
      <label class="flex-row" style="cursor:pointer;">
        <input type="checkbox" class="checkbox-ctrl" ${f.enabled ? 'checked' : ''} data-form-check="enabled" />
        <span class="text-sm">启用此 AI 服务商</span>
      </label>
    `,
    footerHtml: `
      <button type="button" class="btn btn-primary" data-submit-provider="${existing ? escapeHtml(existing.id) : 'new'}">${icon('check', 14)} ${existing ? '保存修改' : '保存并可检测模型'}</button>
      <button type="button" class="btn" data-close-overlay="drawer">取消</button>
    `,
  };
}

function buildDiscoverModelsDrawer(ctx, d) {
  const prov = ctx.data.providers.find((p) => p.id === d.id);
  const loading = Boolean(d.loading);
  const items = d.models || [];
  const q = (d.query || '').toLowerCase();
  const selectedSet = new Set(d.selectedIds || []);
  const filtered = items.filter((m) => (
    !q || `${m.model_id} ${m.display_name} ${m.owned_by || ''}`.toLowerCase().includes(q)
  ));
  const newCount = items.filter((m) => !m.alreadyImported).length;

  return {
    size: 'lg',
    titleHtml: `<span>检测可用模型 · ${escapeHtml(prov?.name || d.id)}</span> ${d.ok === true ? statusTag(`共 ${items.length} 个`, 'success', false) : d.ok === false ? statusTag('检测失败', 'error', false) : ''}`,
    tabs: [],
    bodyHtml: `
      ${prov ? kvGrid([
        { key: '服务商名称', val: prov.name },
        { key: '接口协议', val: prov.provider_type, mono: true },
        { key: 'Base URL', val: prov.base_url, mono: true },
      ], 3) : ''}
      ${d.message ? alertBanner({
        tone: d.ok ? 'success' : 'error',
        title: d.ok ? '远端模型接口检测成功' : '远端模型接口检测失败',
        fact: d.message,
      }) : ''}
      ${loading ? `
        <div class="card-l3 text-sm text-muted">正在向 ${escapeHtml(prov?.base_url || '')} 发送真实 /models 检测请求…</div>
      ` : items.length === 0 ? `
        <div class="card-l3 text-sm text-muted">未检测到模型列表。部分中转站或私有接入点可能不开放 <code>/models</code>，你仍可关闭抽屉后手动点击「新增可用 AI 模型」录入 Model ID。</div>
      ` : `
        <div class="flex-between flex-wrap" style="gap:8px;">
          <div class="search-box" style="flex:1;min-width:200px;">
            ${icon('search', 15)}
            <input type="search" class="search-input" placeholder="筛选 Model ID（如 deepseek / claude / gpt / qwen）…" value="${escapeHtml(d.query || '')}" data-discover-search="1" />
          </div>
          <div class="flex-row">
            <button type="button" class="btn btn-sm" data-discover-select-all="1">全选当前未导入 (${filtered.filter((m) => !m.alreadyImported).length})</button>
            <button type="button" class="btn btn-sm" data-discover-clear="1">清空勾选</button>
          </div>
        </div>
        <div class="table-scroll" style="max-height:460px;overflow-y:auto;">
          <table class="data-table">
            <thead>
              <tr>
                <th style="width:36px;"></th>
                <th>Model ID / 展示名</th>
                <th>推断能力</th>
                <th class="col-num">上下文</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              ${filtered.map((m) => {
                const checked = selectedSet.has(m.model_id);
                return `
                  <tr class="${checked ? 'row-selected' : ''}">
                    <td>
                      <input type="checkbox" class="checkbox-ctrl" ${m.alreadyImported ? 'disabled checked' : checked ? 'checked' : ''} data-toggle-discover-model="${escapeHtml(m.model_id)}" />
                    </td>
                    <td>
                      <div class="font-mono text-xs fw-600">${escapeHtml(m.model_id)}</div>
                      ${m.display_name !== m.model_id ? `<div class="cell-sub">${escapeHtml(m.display_name)}</div>` : ''}
                    </td>
                    <td><div class="flex-row flex-wrap" style="gap:4px;">${(m.capabilities || []).map((c) => neutralTag(c)).join('')}</div></td>
                    <td class="col-num">${m.context_length ? `${Math.round(m.context_length / 1024)}K` : '—'}</td>
                    <td>${m.alreadyImported ? statusTag('已导入', 'neutral', false) : statusTag('可导入', 'success', false)}</td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
        <div class="text-xs text-subtle">共检测到 ${items.length} 个模型（其中 ${newCount} 个尚未导入），已勾选 ${selectedSet.size} 个。</div>
      `}
    `,
    footerHtml: `
      <button type="button" class="btn btn-primary" ${selectedSet.size === 0 || loading ? 'disabled' : ''} data-submit-import-models="${escapeHtml(d.id)}">${icon('check', 14)} 导入选中模型 (${selectedSet.size})</button>
      <button type="button" class="btn" ${loading ? 'disabled' : ''} data-reload-discover-models="${escapeHtml(d.id)}">${icon('refresh', 14)} 重新检测</button>
      <button type="button" class="btn" data-close-overlay="drawer">关闭</button>
    `,
  };
}

function buildAiModelForm(ctx, d) {
  const existing = d.id && d.id !== 'new' ? ctx.data.aiModels.find((x) => x.id === d.id) : null;
  const providers = ctx.data.providers;
  const f = d.form || (existing ? {
    provider_id: existing.provider_id,
    model_id: existing.model_id,
    display_name: existing.display_name,
    context_length: existing.context_length || '',
    capabilitiesText: (existing.capabilities || []).join(', '),
    enabled: existing.enabled,
    notes: existing.notes,
  } : {
    provider_id: providers[0]?.id || '',
    model_id: '',
    display_name: '',
    context_length: 131072,
    capabilitiesText: 'coding, reasoning',
    enabled: true,
    notes: '',
  });
  d.form = f;

  return {
    size: 'md',
    titleHtml: `<span>${existing ? '编辑可用 AI 模型' : '新增可用 AI 模型'}</span>`,
    tabs: [],
    bodyHtml: `
      <div class="field-group">
        <label class="field-label">所属 AI 服务商 *</label>
        <select class="select-ctrl" style="height:40px;" data-form-field="provider_id">
          ${providers.map((p) => `<option value="${escapeHtml(p.id)}" ${f.provider_id === p.id ? 'selected' : ''}>${escapeHtml(p.name)} (${escapeHtml(p.base_url)})</option>`).join('')}
        </select>
      </div>
      <div class="kv-grid cols-2">
        <div class="field-group">
          <label class="field-label">Model ID（API 真实传参名）*</label>
          <input class="input-field font-mono" value="${escapeHtml(f.model_id)}" data-form-field="model_id" placeholder="例如：kimi-k2-thinking / deepseek-reasoner" />
        </div>
        <div class="field-group">
          <label class="field-label">展示名称 *</label>
          <input class="input-field" value="${escapeHtml(f.display_name)}" data-form-field="display_name" placeholder="例如：Kimi K2 Coding" />
        </div>
      </div>
      <div class="kv-grid cols-2">
        <div class="field-group">
          <label class="field-label">上下文长度 (tokens)</label>
          <input type="number" class="input-field font-mono" value="${escapeHtml(f.context_length)}" data-form-field="context_length" placeholder="131072" />
        </div>
        <div class="field-group">
          <label class="field-label">能力标签（逗号分隔）</label>
          <input class="input-field font-mono" value="${escapeHtml(f.capabilitiesText)}" data-form-field="capabilitiesText" placeholder="coding, reasoning, triage" />
        </div>
      </div>
      <div class="field-group">
        <label class="field-label">备注</label>
        <textarea class="textarea-field" data-form-field="notes">${escapeHtml(f.notes)}</textarea>
      </div>
      <label class="flex-row" style="cursor:pointer;">
        <input type="checkbox" class="checkbox-ctrl" ${f.enabled ? 'checked' : ''} data-form-check="enabled" />
        <span class="text-sm">启用该模型（启用后可在「Agent 角色路由」中被选用）</span>
      </label>
    `,
    footerHtml: `
      <button type="button" class="btn btn-primary" data-submit-aimodel="${existing ? escapeHtml(existing.id) : 'new'}">${icon('check', 14)} ${existing ? '保存修改' : '确认新增'}</button>
      <button type="button" class="btn" data-close-overlay="drawer">取消</button>
    `,
  };
}

// ── Receipt Detail, Compare, Import ──

function buildReceiptDrawer(ctx, d) {
  const r = ctx.data.receipts.find((x) => x.id === d.id);
  if (!r) return { titleHtml: '未找到报告', size: 'xl', tabs: [], bodyHtml: '', footerHtml: '' };

  const tabs = [
    { id: 'summary', label: '报告摘要与门控' },
    { id: 'scenarios', label: `压测场景 (${r.scenarios?.length || 0})` },
    { id: 'json', label: '原始结构 JSON' },
  ];
  const activeTab = d.tab || 'summary';
  d.tab = activeTab;

  let bodyHtml = '';
  if (activeTab === 'summary') {
    bodyHtml = `
      ${r.certificationBlockReasons?.length ? alertBanner({ tone: 'error', title: '认证 / 门控阻断原因', fact: r.certificationBlockReasons.join('；') }) : ''}
      ${kvGrid([
        { key: 'Run ID', val: r.id, mono: true, copy: r.id },
        { key: 'Schema', val: r.schema, mono: true },
        { key: '源文件', val: r.sourceFile, mono: true, copy: r.sourceFile },
        { key: '引擎与版本', val: `${r.engine} · ${r.version}`, mono: true },
        { key: '模型', val: r.model, mono: true },
        { key: '硬件 / TP', val: `${r.hardware}${r.tpSize ? ` (TP=${r.tpSize})` : ''}` },
      ], 3)}
      ${(r.gateCases && r.gateCases.length) ? `
        <div class="card-l2">
          <div class="card-header"><span class="card-title">真实门控用例（${r.gatePassedCount}/${r.gateCaseCount} 通过）</span></div>
          <div class="table-scroll">
            <table class="data-table">
              <thead><tr><th>用例 ID</th><th>类型</th><th>结果</th><th class="col-num">耗时 (s)</th><th class="col-num">Cached Tokens</th><th>说明</th></tr></thead>
              <tbody>
                ${r.gateCases.map((c) => `
                  <tr>
                    <td class="font-mono text-xs">${escapeHtml(c.caseId)}</td>
                    <td class="text-xs text-muted">${escapeHtml(c.kind || '—')}</td>
                    <td>${c.passed === true ? statusTag('PASS', 'success', false) : c.passed === false ? statusTag('FAIL', 'error', false) : neutralTag('—')}</td>
                    <td class="col-num">${c.elapsedS != null ? c.elapsedS : '—'}</td>
                    <td class="col-num">${c.cachedTokens != null ? c.cachedTokens : '—'}</td>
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
                <td class="col-num">${fmtNum(s.ttftMeanMs, ' ms', 1)}</td>
                <td class="col-num">${fmtNum(s.tpotMeanMs, ' ms', 2)}</td>
                <td class="col-num">${fmtNum(s.itlP99Ms, ' ms', 2)}</td>
                <td class="col-num">${fmtNum(s.outputTps, '', 1)}</td>
                <td class="col-num">${s.completionRate != null ? `${(s.completionRate * 100).toFixed(0)}%` : '—'}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    ` : `<div class="card-l3 text-sm text-muted">该份报告不含 scenarios[] 压测数组字段。</div>`;
  } else {
    bodyHtml = codeBlock({ title: r.sourceFile, lang: 'json', content: JSON.stringify(r, null, 2) });
  }

  return {
    size: 'xl',
    titleHtml: `<span class="font-mono">${escapeHtml(r.id)}</span> ${gateVerdictTag(r.gatesPassed, r.receiptKind)} ${humanSignoffTag(r.signoff)}`,
    tabs,
    bodyHtml,
    footerHtml: `
      <button type="button" class="btn btn-primary" data-goto-review="${escapeHtml(r.id)}">${icon('review', 14)} 去人工验收台签核</button>
      <button type="button" class="btn" data-download-report="${escapeHtml(r.id)}">${icon('download', 14)} 导出 JSON</button>
      <button type="button" class="btn" data-close-overlay="drawer">关闭</button>
    `,
  };
}

function buildCompareDrawer(ctx, d) {
  const [idA, idB] = d.ids || [];
  const a = ctx.data.receipts.find((r) => r.id === idA);
  const b = ctx.data.receipts.find((r) => r.id === idB);
  if (!a || !b) return { titleHtml: '双报告对比', size: 'xl', tabs: [], bodyHtml: '', footerHtml: '' };

  const allSids = Array.from(new Set([...(a.scenarios || []).map((s) => s.scenarioId), ...(b.scenarios || []).map((s) => s.scenarioId)]));
  return {
    size: 'xl',
    titleHtml: `<span>双报告真实指标对比</span> ${neutralTag(`${a.id} vs ${b.id}`)}`,
    tabs: [],
    bodyHtml: `
      <div class="kv-grid cols-2">
        <div class="kv-item"><div class="kv-key">报告 A</div><div class="font-mono fw-600">${escapeHtml(a.id)}</div><div class="text-xs text-muted">${escapeHtml(a.engine)} · ${escapeHtml(a.version)}</div></div>
        <div class="kv-item"><div class="kv-key">报告 B</div><div class="font-mono fw-600">${escapeHtml(b.id)}</div><div class="text-xs text-muted">${escapeHtml(b.engine)} · ${escapeHtml(b.version)}</div></div>
      </div>
      ${allSids.length ? `
        <div class="card-l2">
          <table class="data-table">
            <thead><tr><th>场景</th><th class="col-num">A TTFT</th><th class="col-num">B TTFT</th><th class="col-num">A TPS</th><th class="col-num">B TPS</th><th class="col-num">TPS 变化</th></tr></thead>
            <tbody>
              ${allSids.map((sid) => {
                const sa = (a.scenarios || []).find((s) => s.scenarioId === sid);
                const sb = (b.scenarios || []).find((s) => s.scenarioId === sid);
                let delta = '<span class="text-subtle">—</span>';
                if (sa?.outputTps && sb?.outputTps) {
                  const pct = ((sb.outputTps - sa.outputTps) / sa.outputTps) * 100;
                  delta = `<span class="font-mono fw-500" style="color:${pct >= 0 ? 'var(--c-success-ink)' : 'var(--c-error-ink)'};">${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%</span>`;
                }
                return `<tr><td class="font-mono text-xs">${escapeHtml(sid)}</td><td class="col-num">${fmtNum(sa?.ttftMeanMs)}</td><td class="col-num">${fmtNum(sb?.ttftMeanMs)}</td><td class="col-num">${fmtNum(sa?.outputTps)}</td><td class="col-num">${fmtNum(sb?.outputTps)}</td><td class="col-num">${delta}</td></tr>`;
              }).join('')}
            </tbody>
          </table>
        </div>
      ` : `<div class="card-l3 text-sm text-muted">所选两份报告均无 scenarios[] 压测指标。</div>`}
    `,
    footerHtml: `<button type="button" class="btn" data-close-overlay="drawer">关闭</button>`,
  };
}

function buildImportReceiptDrawer() {
  return {
    size: 'md',
    titleHtml: `<span>导入 Evalith Receipt JSON</span>`,
    tabs: [],
    bodyHtml: `
      <div class="field-group">
        <label class="field-label">选择本地 Receipt JSON 文件</label>
        <input type="file" id="receipt-file-input" accept=".json,application/json" class="input-field" style="padding:7px 10px;" />
      </div>
      <div class="field-group">
        <label class="field-label">或直接粘贴原始 ReceiptV1 JSON 内容</label>
        <textarea id="receipt-json-textarea" class="textarea-field font-mono" style="min-height:220px;" placeholder='{"schema_version": "evalith.receipt.v1", "run_id": "...", ...}'></textarea>
      </div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-primary" data-submit-import-receipt="1">${icon('check', 14)} 解析并写入报告库</button>
      <button type="button" class="btn" data-close-overlay="drawer">取消</button>
    `,
  };
}

// ── Issue Detail & Form ──

function buildIssueDetail(ctx, d) {
  const item = ctx.data.issues.find((x) => x.id === d.id);
  if (!item) return { titleHtml: '问题详情', size: 'lg', tabs: [], bodyHtml: '', footerHtml: '' };
  return {
    size: 'lg',
    titleHtml: `<span class="font-mono">${escapeHtml(item.id)}</span> ${statusTag(item.status, item.status === 'resolved' ? 'success' : 'warning')}`,
    tabs: [],
    bodyHtml: `
      ${kvGrid([
        { key: '问题编号', val: item.id, mono: true, copy: item.id },
        { key: '状态', val: item.status },
        { key: '日期', val: item.date || '—', mono: true },
        { key: '阶段', val: item.stage || '—', mono: true },
        { key: '服务器', val: item.server || '—', mono: true },
        { key: '来源', val: item.source_file || 'xforge_db', mono: true },
      ], 3)}
      <div class="card-l3"><div class="text-sm fw-600" style="margin-bottom:6px;">问题标题</div><div class="text-sm">${escapeHtml(item.title)}</div></div>
      <div class="card-l3"><div class="text-sm fw-600" style="margin-bottom:6px;">问题现象与根因摘要</div><div class="text-sm text-muted" style="white-space:pre-wrap;">${escapeHtml(item.summary || '—')}</div></div>
      <div class="flex-row flex-wrap" style="gap:6px;">${(item.tags || []).map((t) => neutralTag(t)).join('')}</div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-primary" data-open-issue-form="${escapeHtml(item.id)}">编辑问题单</button>
      <button type="button" class="btn" data-close-overlay="drawer">关闭</button>
    `,
  };
}

function buildIssueForm(ctx, d) {
  const existing = d.id && d.id !== 'new' ? ctx.data.issues.find((x) => x.id === d.id) : null;
  const f = d.form || (existing ? {
    title: existing.title,
    status: existing.status,
    stage: existing.stage,
    server: existing.server,
    tagsText: (existing.tags || []).join(', '),
    summary: existing.summary,
  } : {
    title: '',
    status: 'open',
    stage: 'stage-eval',
    server: '',
    tagsText: 'xengine, evalith',
    summary: '',
  });
  d.form = f;

  return {
    size: 'md',
    titleHtml: `<span>${existing ? `编辑问题单 ${existing.id}` : '新增问题单'}</span>`,
    tabs: [],
    bodyHtml: `
      <div class="field-group">
        <label class="field-label">问题标题 *</label>
        <input class="input-field" value="${escapeHtml(f.title)}" data-form-field="title" placeholder="简洁描述异常现象与定位" />
      </div>
      <div class="kv-grid cols-2">
        <div class="field-group">
          <label class="field-label">状态</label>
          <select class="select-ctrl" style="height:40px;" data-form-field="status">
            <option value="open" ${f.status === 'open' ? 'selected' : ''}>open (待排查)</option>
            <option value="in-progress" ${f.status === 'in-progress' ? 'selected' : ''}>in-progress (修复中)</option>
            <option value="resolved" ${f.status === 'resolved' ? 'selected' : ''}>resolved (已解决)</option>
            <option value="wontfix" ${f.status === 'wontfix' ? 'selected' : ''}>wontfix (已知限制)</option>
          </select>
        </div>
        <div class="field-group">
          <label class="field-label">所属阶段</label>
          <input class="input-field font-mono" value="${escapeHtml(f.stage)}" data-form-field="stage" placeholder="stage-eval / stage-evolve" />
        </div>
      </div>
      <div class="kv-grid cols-2">
        <div class="field-group">
          <label class="field-label">服务器</label>
          <input class="input-field font-mono" value="${escapeHtml(f.server)}" data-form-field="server" placeholder="bodesi-102" />
        </div>
        <div class="field-group">
          <label class="field-label">标签（逗号分隔）</label>
          <input class="input-field font-mono" value="${escapeHtml(f.tagsText)}" data-form-field="tagsText" placeholder="sm120, qwen3.5, accuracy" />
        </div>
      </div>
      <div class="field-group">
        <label class="field-label">问题现象与复现详情</label>
        <textarea class="textarea-field" style="min-height:130px;" data-form-field="summary">${escapeHtml(f.summary)}</textarea>
      </div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-primary" data-submit-issue="${existing ? escapeHtml(existing.id) : 'new'}">${icon('check', 14)} ${existing ? '保存修改' : '确认创建'}</button>
      <button type="button" class="btn" data-close-overlay="drawer">取消</button>
    `,
  };
}

// ── Component Version Form, Base Image Form, Pipeline Task Launcher & Live Log Drawer ──

function buildComponentForm(ctx, d) {
  const existing = d.id && d.id !== 'new' ? (ctx.data.componentVersions || []).find((x) => x.id === d.id) : null;
  const machines = (ctx.data.machines || []).filter((m) => m.auth_status !== 'forbidden');
  const f = d.form || (existing ? { ...existing, source_type: existing.source_type || 'git', auto_resolve: false } : {
    component: d.kind || 'xengine',
    name: '',
    source_type: d.sourceType || 'offline_archive',
    artifact_path: '',
    artifact_machine_id: '',
    repo_url: '',
    git_ref: 'main',
    is_default: false,
    notes: '',
    auto_resolve: true,
  });
  d.form = f;
  const busy = ctx.ui.busyKey === 'upload-comp';

  return {
    size: 'md',
    titleHtml: `<span>${existing ? '编辑组件版本' : `导入 ${f.component.toUpperCase()} 组件版本`}</span>`,
    tabs: [],
    bodyHtml: `
      <div class="kv-grid cols-2">
        <div class="field-group">
          <label class="field-label">所属组件 *</label>
          <select class="select-ctrl" style="height:40px;" ${existing ? 'disabled' : ''} data-form-field="component">
            <option value="xengine" ${f.component === 'xengine' ? 'selected' : ''}>XEngine 推理引擎</option>
            <option value="evalith" ${f.component === 'evalith' ? 'selected' : ''}>Evalith 评测裁判</option>
            <option value="evolith" ${f.component === 'evolith' ? 'selected' : ''}>Evolith 优化器</option>
          </select>
        </div>
        <div class="field-group">
          <label class="field-label">版本别名 *</label>
          <input class="input-field" value="${escapeHtml(f.name)}" data-form-field="name" placeholder="例如：XEngine v1.8.0 离线交付包" />
        </div>
      </div>

      ${!existing ? `
        <div class="field-group">
          <label class="field-label">导入方式 *</label>
          <select class="select-ctrl" style="height:40px;" data-form-field="source_type" data-rerender-drawer="1">
            <option value="offline_archive" ${f.source_type === 'offline_archive' ? 'selected' : ''}>浏览器上传离线压缩包（.tar.gz / .zip / .bundle，推荐）</option>
            <option value="local_path" ${f.source_type === 'local_path' ? 'selected' : ''}>登记服务器本地目录或离线包路径（控制面 / 算力机）</option>
            <option value="git" ${f.source_type === 'git' ? 'selected' : ''}>内网 Git 仓库（GitLab / Gitea，可选）</option>
          </select>
        </div>
      ` : `<div class="card-l3 text-xs text-muted">当前来源模式：<strong>${f.source_type === 'offline_archive' ? '离线归档包' : f.source_type === 'local_path' ? '服务器本地路径' : '内网/Git 仓库'}</strong></div>`}

      ${f.source_type === 'offline_archive' && !existing ? `
        <div class="field-group">
          <label class="field-label">选择离线归档文件 *</label>
          <input type="file" id="comp-upload-file" class="input-field" style="padding:8px;" accept=".tar.gz,.tgz,.tar,.zip,.bundle,.tar.xz" />
          <span class="field-help">上传至控制面制品库并自动计算 SHA256 与校验目录结构（最大 2 GiB）；运行任务时由控制面零外网直推算力机。</span>
        </div>
      ` : f.source_type === 'local_path' || (f.source_type === 'offline_archive' && existing) ? `
        <div class="field-group">
          <label class="field-label">所在节点</label>
          <select class="select-ctrl" style="height:40px;" data-form-field="artifact_machine_id" ${f.source_type === 'offline_archive' ? 'disabled' : ''}>
            <option value="" ${!f.artifact_machine_id ? 'selected' : ''}>XForge 控制面本机（跨算力机统一分发）</option>
            ${machines.map((m) => `<option value="${escapeHtml(m.id)}" ${f.artifact_machine_id === m.id ? 'selected' : ''}>算力机：${escapeHtml(m.name)} (${escapeHtml(m.backend)})</option>`).join('')}
          </select>
        </div>
        <div class="field-group">
          <label class="field-label">本地目录或压缩包绝对路径 *</label>
          <input class="input-field font-mono" value="${escapeHtml(f.artifact_path || '')}" data-form-field="artifact_path" placeholder="/data/offline/XEngine-v1.8.0 或 /data/offline/evalith.tar.gz" ${f.source_type === 'offline_archive' ? 'readonly' : ''} />
        </div>
      ` : `
        <div class="field-group">
          <label class="field-label">内网 Git 仓库地址 *</label>
          <input class="input-field font-mono" value="${escapeHtml(f.repo_url || '')}" data-form-field="repo_url" placeholder="http://10.x.x.x/team/XEngine.git" />
        </div>
        <div class="field-group">
          <label class="field-label">Branch / Tag / Commit SHA *</label>
          <input class="input-field font-mono" value="${escapeHtml(f.git_ref || 'main')}" data-form-field="git_ref" placeholder="main 或 v1.8.0" />
        </div>
      `}

      <div class="field-group">
        <label class="field-label">备注</label>
        <textarea class="textarea-field" data-form-field="notes" placeholder="例如：适配客户 950PR 离线交付版、含某补丁等">${escapeHtml(f.notes || '')}</textarea>
      </div>
      <label class="flex-row" style="cursor:pointer;">
        <input type="checkbox" class="checkbox-ctrl" ${f.is_default ? 'checked' : ''} data-form-check="is_default" />
        <span class="text-sm">设为该组件的默认版本（新建任务时自动带出）</span>
      </label>
      ${!existing && f.source_type !== 'offline_archive' ? `
        <label class="flex-row" style="cursor:pointer;">
          <input type="checkbox" class="checkbox-ctrl" ${f.auto_resolve ? 'checked' : ''} data-form-check="auto_resolve" />
          <span class="text-sm">保存时立即执行完整性与结构校验</span>
        </label>
      ` : ''}
    `,
    footerHtml: `
      <button type="button" class="btn btn-primary" ${busy ? 'disabled' : ''} data-submit-comp="${existing ? escapeHtml(existing.id) : 'new'}">
        ${icon('check', 14)} ${busy ? '上传并校验中…' : (existing ? '保存修改' : (f.source_type === 'offline_archive' ? '上传并校验入库' : '确认登记'))}
      </button>
      <button type="button" class="btn" data-close-overlay="drawer">取消</button>
    `,
  };
}

function buildImageScanDrawer(ctx, d) {
  const machines = (ctx.data.machines || []).filter((m) => m.auth_status !== 'forbidden');
  const mid = d.machineId || ctx.ui.imgCheckMachineId || machines[0]?.id || '';
  d.machineId = mid;
  const selMachine = machines.find((m) => m.id === mid);
  const items = d.items || [];
  const selected = d.selectedUris || new Set();
  d.selectedUris = selected;
  const role = d.image_role || 'xengine_runtime';
  d.image_role = role;
  const backend = d.backend || selMachine?.backend || 'sm120';
  d.backend = backend;
  const busy = ctx.ui.busyKey === 'scan-imgs';

  return {
    size: 'lg',
    titleHtml: `<span>扫描节点本地 Docker 镜像并批量导入</span>`,
    tabs: [],
    bodyHtml: `
      <div class="kv-grid cols-3">
        <div class="field-group">
          <label class="field-label">目标算力机</label>
          <select class="select-ctrl" style="height:40px;" data-scan-img-machine="1">
            ${machines.map((m) => `<option value="${escapeHtml(m.id)}" ${m.id === mid ? 'selected' : ''}>${escapeHtml(m.name)} (${escapeHtml(m.backend)})</option>`).join('')}
          </select>
        </div>
        <div class="field-group">
          <label class="field-label">导入后归属后端</label>
          <select class="select-ctrl" style="height:40px;" data-scan-img-backend="1">
            ${['sm120', 'sail', 'ascend', 'dcu', 'all'].map((b) => `<option value="${b}" ${backend === b ? 'selected' : ''}>${b}</option>`).join('')}
          </select>
        </div>
        <div class="field-group">
          <label class="field-label">默认镜像用途</label>
          <select class="select-ctrl" style="height:40px;" data-scan-img-role="1">
            <option value="xengine_runtime" ${role === 'xengine_runtime' ? 'selected' : ''}>XEngine 运行镜像</option>
            <option value="vllm_base" ${role === 'vllm_base' ? 'selected' : ''}>vLLM 基础环境</option>
            <option value="vendor_base" ${role === 'vendor_base' ? 'selected' : ''}>厂商基础镜像</option>
          </select>
        </div>
      </div>

      <div class="flex-row" style="justify-content:space-between;">
        <span class="text-xs text-subtle">直接读取目标机本地 <code>docker images</code>，无需联网即可勾选入库。</span>
        <button type="button" class="btn btn-sm btn-primary" ${busy || !mid ? 'disabled' : ''} data-exec-scan-images="${escapeHtml(mid)}">
          ${icon('search', 13)} ${busy ? '扫描中…' : '立即扫描本地镜像'}
        </button>
      </div>

      ${d.scanned ? (items.length === 0 ? `<div class="card-l3 text-xs text-muted">未在该算力机发现带 Tag 的本地 Docker 镜像。</div>` : `
        <div class="table-scroll" style="max-height:420px;">
          <table class="data-table">
            <thead>
              <tr>
                <th style="width:36px;">选</th>
                <th>本地镜像坐标 (Repository:Tag)</th>
                <th>体积</th>
                <th>登记状态</th>
              </tr>
            </thead>
            <tbody>
              ${items.map((it) => `
                <tr>
                  <td>
                    <input type="checkbox" class="checkbox-ctrl"
                      ${it.alreadyRegistered ? 'disabled' : ''}
                      ${selected.has(it.image_uri) ? 'checked' : ''}
                      data-toggle-scan-img="${escapeHtml(it.image_uri)}" />
                  </td>
                  <td class="font-mono text-xs">${escapeHtml(it.image_uri)}</td>
                  <td class="font-mono text-xs">${escapeHtml(it.size || '—')}</td>
                  <td>${it.alreadyRegistered ? statusTag('已登记', 'success') : neutralTag('未登记')}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `) : `<div class="card-l3 text-xs text-muted">点击上方「立即扫描本地镜像」列出目标机所有离线可用镜像。</div>`}
    `,
    footerHtml: `
      <button type="button" class="btn btn-primary" ${selected.size === 0 ? 'disabled' : ''} data-submit-scan-images="1">
        ${icon('check', 14)} 批量导入已选镜像 (${selected.size})
      </button>
      <button type="button" class="btn" data-close-overlay="drawer">关闭</button>
    `,
  };
}

function buildImageLoadTarDrawer(ctx, d) {
  const machines = (ctx.data.machines || []).filter((m) => m.auth_status !== 'forbidden');
  const defaultMid = ctx.ui.imgCheckMachineId || machines[0]?.id || '';
  const defM = machines.find((m) => m.id === defaultMid);
  const f = d.form || {
    machine_id: defaultMid,
    tar_path: '',
    backend: defM?.backend || 'sm120',
    image_role: 'xengine_runtime',
    auto_register: true,
    notes: '',
  };
  d.form = f;
  const busy = ctx.ui.busyKey === 'load-tar';

  return {
    size: 'md',
    titleHtml: `<span>从离线 tar 包加载镜像 (docker load)</span>`,
    tabs: [],
    bodyHtml: `
      <div class="card-l3 text-xs text-muted">适用于大体积离线 Docker 镜像包（10–30 GB）：通过 U 盘/堡垒机拷贝至算力机后，在此填入目标机上的 <code>.tar / .tar.gz</code> 路径，一键执行 <code>docker load -i</code> 并自动登记到基础镜像库。</div>
      <div class="kv-grid cols-2">
        <div class="field-group">
          <label class="field-label">目标算力机 *</label>
          <select class="select-ctrl" style="height:40px;" data-form-field="machine_id">
            ${machines.map((m) => `<option value="${escapeHtml(m.id)}" ${f.machine_id === m.id ? 'selected' : ''}>${escapeHtml(m.name)} (${escapeHtml(m.backend)})</option>`).join('')}
          </select>
        </div>
        <div class="field-group">
          <label class="field-label">适用后端</label>
          <select class="select-ctrl" style="height:40px;" data-form-field="backend">
            ${['sm120', 'sail', 'ascend', 'dcu', 'all'].map((b) => `<option value="${b}" ${f.backend === b ? 'selected' : ''}>${b}</option>`).join('')}
          </select>
        </div>
      </div>
      <div class="field-group">
        <label class="field-label">目标机上的镜像归档绝对路径 *</label>
        <input class="input-field font-mono" value="${escapeHtml(f.tar_path)}" data-form-field="tar_path" placeholder="/data/offline/xengine-v1.8.0-sm120.tar.gz" />
      </div>
      <div class="field-group">
        <label class="field-label">镜像用途</label>
        <select class="select-ctrl" style="height:40px;" data-form-field="image_role">
          <option value="xengine_runtime" ${f.image_role === 'xengine_runtime' ? 'selected' : ''}>XEngine 运行镜像</option>
          <option value="vllm_base" ${f.image_role === 'vllm_base' ? 'selected' : ''}>vLLM 基础环境</option>
          <option value="vendor_base" ${f.image_role === 'vendor_base' ? 'selected' : ''}>厂商基础镜像</option>
        </select>
      </div>
      <div class="field-group">
        <label class="field-label">备注</label>
        <input class="input-field" value="${escapeHtml(f.notes)}" data-form-field="notes" placeholder="例如：2026-12 离线交付基础镜像" />
      </div>
      <label class="flex-row" style="cursor:pointer;">
        <input type="checkbox" class="checkbox-ctrl" ${f.auto_register ? 'checked' : ''} data-form-check="auto_register" />
        <span class="text-sm">加载成功后自动登记所有解析出的 Repository:Tag 到基础镜像库</span>
      </label>
    `,
    footerHtml: `
      <button type="button" class="btn btn-primary" ${busy ? 'disabled' : ''} data-submit-load-tar="1">${icon('upload', 14)} ${busy ? '正在目标机执行 docker load（请稍候）…' : '执行离线 docker load'}</button>
      <button type="button" class="btn" data-close-overlay="drawer">取消</button>
    `,
  };
}

function buildOfflineEnvForm(ctx, d) {
  const machines = (ctx.data.machines || []).filter((m) => m.auth_status !== 'forbidden');
  const images = ctx.data.baseImages || [];
  const initKind = d.kind || 'docker_image_python';
  const f = d.form || {
    name: initKind === 'docker_image_python' && images[0] ? `${images[0].name} 内置 Python` : '',
    env_kind: initKind,
    target_component: 'evalith',
    python_version: '3.12',
    arch: 'linux_x86_64',
    machine_id: (initKind === 'prebuilt_python' || initKind === 'docker_image_python') ? (machines[0]?.id || '') : '',
    path: initKind === 'docker_image_python' && images[0] ? images[0].image_uri : '',
    is_default: true,
    notes: '',
    auto_verify: true,
  };
  d.form = f;
  if ((f.env_kind === 'prebuilt_python' || f.env_kind === 'docker_image_python') && !f.machine_id && machines[0]) {
    f.machine_id = machines[0].id;
  }
  const busy = ctx.ui.busyKey === 'upload-oenv';

  return {
    size: 'md',
    titleHtml: `<span>导入离线 Python 运行依赖</span>`,
    tabs: [],
    bodyHtml: `
      <div class="field-group">
        <label class="field-label">依赖方式 *</label>
        <select class="select-ctrl" style="height:40px;" data-form-field="env_kind" data-rerender-drawer="1">
          <option value="docker_image_python" ${f.env_kind === 'docker_image_python' ? 'selected' : ''}>使用算力机本地 Docker 镜像内置 Python 环境（推荐，零宿主机依赖）</option>
          <option value="wheelhouse_archive" ${f.env_kind === 'wheelhouse_archive' ? 'selected' : ''}>上传 Wheelhouse 离线依赖包（.tar.gz / .zip，可跨节点分发）</option>
          <option value="wheelhouse_dir" ${f.env_kind === 'wheelhouse_dir' ? 'selected' : ''}>登记服务器本地 Wheelhouse 目录或压缩包路径</option>
          <option value="prebuilt_python" ${f.env_kind === 'prebuilt_python' ? 'selected' : ''}>直接绑定算力机已预装的宿主机 Python 解释器路径（如 Conda/Venv）</option>
        </select>
      </div>

      <div class="kv-grid cols-2">
        <div class="field-group">
          <label class="field-label">环境名称 *</label>
          <input class="input-field" value="${escapeHtml(f.name)}" data-form-field="name" placeholder="${f.env_kind === 'docker_image_python' ? '例如：XEngine SM120 镜像内置 Python' : '例如：Evalith Py3.12 x86_64 离线包'}" />
        </div>
        <div class="field-group">
          <label class="field-label">适用组件</label>
          <select class="select-ctrl" style="height:40px;" data-form-field="target_component">
            <option value="evalith" ${f.target_component === 'evalith' ? 'selected' : ''}>Evalith 评测裁判（pydantic/yaml/rich/typer）</option>
            <option value="xengine_tools" ${f.target_component === 'xengine_tools' ? 'selected' : ''}>XEngine 辅助工具</option>
            <option value="general" ${f.target_component === 'general' ? 'selected' : ''}>通用离线环境</option>
          </select>
        </div>
      </div>

      <div class="kv-grid cols-2">
        <div class="field-group">
          <label class="field-label">Python 版本</label>
          <input class="input-field font-mono" value="${escapeHtml(f.python_version)}" data-form-field="python_version" placeholder="3.12" />
        </div>
        <div class="field-group">
          <label class="field-label">目标架构</label>
          <select class="select-ctrl" style="height:40px;" data-form-field="arch">
            <option value="linux_x86_64" ${f.arch === 'linux_x86_64' ? 'selected' : ''}>linux_x86_64</option>
            <option value="linux_aarch64" ${f.arch === 'linux_aarch64' ? 'selected' : ''}>linux_aarch64 (ARM64 / 昇腾)</option>
          </select>
        </div>
      </div>

      ${f.env_kind === 'wheelhouse_archive' ? `
        <div class="field-group">
          <label class="field-label">选择 Wheelhouse 离线包 (.tar.gz / .zip) *</label>
          <input type="file" id="oenv-upload-file" class="input-field" style="padding:8px;" accept=".tar.gz,.tgz,.tar,.zip" />
          <span class="field-help">制作方法（在任意同架构联网机执行）：<code>pip download -d wheelhouse "pydantic>=2.7,<3" "pyyaml>=6.0" "rich>=13.7" "typer>=0.12" && tar -czf evalith-wheels.tar.gz wheelhouse</code></span>
        </div>
      ` : f.env_kind === 'docker_image_python' ? `
        <div class="field-group">
          <label class="field-label">所在算力机 *</label>
          <select class="select-ctrl" style="height:40px;" data-form-field="machine_id">
            ${machines.map((m) => `<option value="${escapeHtml(m.id)}" ${f.machine_id === m.id ? 'selected' : ''}>算力机：${escapeHtml(m.name)} (${escapeHtml(m.backend)})</option>`).join('')}
          </select>
        </div>
        ${images.length > 0 ? `
          <div class="field-group">
            <label class="field-label">快速选择已登记基础镜像</label>
            <select class="select-ctrl" style="height:40px;" data-form-field="path" data-rerender-drawer="1">
              <option value="${escapeHtml(f.path)}">— 可从下方直接选用，或在下方输入框手动填写 —</option>
              ${images.map((im) => `<option value="${escapeHtml(im.image_uri)}" ${f.path === im.image_uri ? 'selected' : ''}>${escapeHtml(im.name)} (${escapeHtml(im.image_uri)})</option>`).join('')}
            </select>
          </div>
        ` : ''}
        <div class="field-group">
          <label class="field-label">Docker 镜像名（可选附加 ::python路径）*</label>
          <input class="input-field font-mono" value="${escapeHtml(f.path)}" data-form-field="path" placeholder="例如：xengine:v1.7.4-agentic-sm120 或 image:tag::/opt/venv/bin/python" />
          <span class="field-help">默认调用镜像内 <code>python3</code>；若需指定镜像内特定路径请用 <code>镜像名::/path/to/python</code>。部署时将在目标机生成轻量 <code>docker run --rm --network host</code> 代理脚本，彻底免除宿主机 Python 依赖。</span>
        </div>
      ` : `
        <div class="field-group">
          <label class="field-label">所在节点 ${f.env_kind === 'prebuilt_python' ? '*' : ''}</label>
          <select class="select-ctrl" style="height:40px;" data-form-field="machine_id">
            ${f.env_kind === 'prebuilt_python' ? '' : `<option value="" ${!f.machine_id ? 'selected' : ''}>XForge 控制面本机</option>`}
            ${machines.map((m) => `<option value="${escapeHtml(m.id)}" ${f.machine_id === m.id ? 'selected' : ''}>算力机：${escapeHtml(m.name)} (${escapeHtml(m.backend)})</option>`).join('')}
          </select>
        </div>
        <div class="field-group">
          <label class="field-label">${f.env_kind === 'prebuilt_python' ? '目标机 Python 可执行文件绝对路径 *' : '本地 Wheelhouse 目录或压缩包路径 *'}</label>
          <input class="input-field font-mono" value="${escapeHtml(f.path)}" data-form-field="path" placeholder="${f.env_kind === 'prebuilt_python' ? '/opt/conda/envs/evalith/bin/python' : '/data/offline/evalith-wheelhouse'}" />
        </div>
      `}

      <div class="field-group">
        <label class="field-label">备注</label>
        <input class="input-field" value="${escapeHtml(f.notes)}" data-form-field="notes" placeholder="可选说明" />
      </div>
      <label class="flex-row" style="cursor:pointer;">
        <input type="checkbox" class="checkbox-ctrl" ${f.is_default ? 'checked' : ''} data-form-check="is_default" />
        <span class="text-sm">设为默认离线依赖包（任务执行自动优先使用）</span>
      </label>
    `,
    footerHtml: `
      <button type="button" class="btn btn-primary" ${busy ? 'disabled' : ''} data-submit-oenv="new">
        ${icon('check', 14)} ${busy ? '上传并校验中…' : (f.env_kind === 'wheelhouse_archive' ? '上传并校验' : '保存并校验')}
      </button>
      <button type="button" class="btn" data-close-overlay="drawer">取消</button>
    `,
  };
}

function buildImageForm(ctx, d) {
  const existing = d.id && d.id !== 'new' ? (ctx.data.baseImages || []).find((x) => x.id === d.id) : null;
  const f = d.form || (existing ? { ...existing } : {
    name: '',
    image_uri: '',
    backend: 'sm120',
    image_role: 'xengine_runtime',
    is_default: false,
    notes: '',
  });
  d.form = f;

  return {
    size: 'md',
    titleHtml: `<span>${existing ? '编辑基础镜像' : '新增基础运行镜像'}</span>`,
    tabs: [],
    bodyHtml: `
      <div class="field-group">
        <label class="field-label">镜像别名 *</label>
        <input class="input-field" value="${escapeHtml(f.name)}" data-form-field="name" placeholder="例如：XEngine v1.7.4 SM120 / vLLM 0.33" />
      </div>
      <div class="field-group">
        <label class="field-label">完整镜像坐标 (Repository:Tag) *</label>
        <input class="input-field font-mono" value="${escapeHtml(f.image_uri)}" data-form-field="image_uri" placeholder="vllm/vllm-openai:v0.33.0" />
      </div>
      <div class="kv-grid cols-2">
        <div class="field-group">
          <label class="field-label">适用后端</label>
          <select class="select-ctrl" style="height:40px;" data-form-field="backend">
            <option value="sm120" ${f.backend === 'sm120' ? 'selected' : ''}>sm120</option>
            <option value="sail" ${f.backend === 'sail' ? 'selected' : ''}>sail</option>
            <option value="ascend" ${f.backend === 'ascend' ? 'selected' : ''}>ascend</option>
            <option value="dcu" ${f.backend === 'dcu' ? 'selected' : ''}>dcu</option>
            <option value="all" ${f.backend === 'all' ? 'selected' : ''}>通用</option>
          </select>
        </div>
        <div class="field-group">
          <label class="field-label">镜像用途</label>
          <select class="select-ctrl" style="height:40px;" data-form-field="image_role">
            <option value="xengine_runtime" ${f.image_role === 'xengine_runtime' ? 'selected' : ''}>XEngine 运行镜像</option>
            <option value="vllm_base" ${f.image_role === 'vllm_base' ? 'selected' : ''}>vLLM 基础环境</option>
            <option value="vendor_base" ${f.image_role === 'vendor_base' ? 'selected' : ''}>厂商基础镜像</option>
          </select>
        </div>
      </div>
      <div class="field-group">
        <label class="field-label">备注</label>
        <textarea class="textarea-field" data-form-field="notes">${escapeHtml(f.notes)}</textarea>
      </div>
      <label class="flex-row" style="cursor:pointer;">
        <input type="checkbox" class="checkbox-ctrl" ${f.is_default ? 'checked' : ''} data-form-check="is_default" />
        <span class="text-sm">设为该后端的默认基础镜像</span>
      </label>
    `,
    footerHtml: `
      <button type="button" class="btn btn-primary" data-submit-image="${existing ? escapeHtml(existing.id) : 'new'}">${icon('check', 14)} ${existing ? '保存修改' : '确认新增'}</button>
      <button type="button" class="btn" data-close-overlay="drawer">取消</button>
    `,
  };
}

function parseTaskBlockInfo(t) {
  const err = t.error_message || '';
  const log = t.log_text || '';
  const combined = `${err}\n${log}`;
  const isDay0 = /Day-0|capabilities ERROR|does not support model_type|runner=NONE/i.test(combined);
  const mType = (log.match(/model_type=([a-zA-Z0-9_.-]+)/) || log.match(/model_type='([^']+)'/) || [])[1] || '';
  const backend = (log.match(/backend=([a-zA-Z0-9_.-]+)/) || log.match(/backend='([^']+)'/) || [])[1] || '';
  const capErrLine = (log.split('\n').find((l) => l.includes('[capabilities ERROR]')) || '').trim();
  return { isDay0, mType, backend, capErrLine };
}

function day0StatusTag(run) {
  if (!run) return statusTag('未触发', 'neutral', false);
  if (run.status === 'running' || run.status === 'queued') return statusTag(`AI 编写中 #${run.attempt_no}`, 'navy', true);
  if (run.status === 'completed' && run.validation_ok === true) return statusTag(`已生成 · 校验通过 #${run.attempt_no}`, 'success', false);
  if (run.status === 'completed') return statusTag(`已生成 #${run.attempt_no}`, 'info', false);
  if (run.status === 'needs_retry') return statusTag(`效果未达标 · 可重试 #${run.attempt_no}`, 'warning', false);
  if (run.status === 'needs_model') return statusTag('待配置 AI 模型', 'warning', false);
  return statusTag(`编写失败 #${run.attempt_no}`, 'error', false);
}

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

export function renderAgentEventItem(ev) {
  const et = ev.event_type || 'status';
  const p = ev.payload || {};
  const isFail = (et === 'tool_result' && p.ok === false) || (et === 'gate_check' && p.ok === false) || et === 'error';
  const badgeMap = {
    thinking: ['思考', 'navy'],
    assistant_text: ['说明', 'neutral'],
    tool_call: ['工具调用', 'navy'],
    tool_result: [p.ok === false ? '工具失败' : '工具输出', p.ok === false ? 'error' : 'success'],
    file_diff: ['代码变更', 'warning'],
    gate_check: [p.ok ? '门控通过' : '门控未过', p.ok ? 'success' : 'error'],
    user_steer: ['人工纠偏', 'navy'],
    error: ['异常', 'error'],
    done: ['结束', p.status === 'completed' ? 'success' : 'warning'],
    status: ['状态', 'neutral'],
  };
  const [bLbl, bTone] = badgeMap[et] || ['事件', 'neutral'];
  const ts = ev.created_at ? String(ev.created_at).slice(11, 19) : '';

  let bodyHtml = '';
  if (et === 'file_diff' && p.diff) {
    bodyHtml = `<details open><summary class="text-xs text-muted" style="cursor:pointer;margin-top:4px;">查看 Diff (${escapeHtml(p.path || '')})</summary><div class="agent-ev-body">${formatDiffHtml(p.diff)}</div></details>`;
  } else if (et === 'thinking' && p.text) {
    bodyHtml = `<details><summary class="text-xs text-muted" style="cursor:pointer;margin-top:4px;">展开模型思考过程</summary><div class="agent-ev-body">${escapeHtml(p.text)}</div></details>`;
  } else if (et === 'tool_call' && p.args) {
    bodyHtml = `<div class="agent-ev-body">${escapeHtml(JSON.stringify(p.args, null, 2))}</div>`;
  } else if (et === 'tool_result' && p.output) {
    bodyHtml = `<details ${p.ok === false ? 'open' : ''}><summary class="text-xs text-muted" style="cursor:pointer;margin-top:4px;">${p.ok === false ? '查看报错输出' : '展开工具输出'}</summary><div class="agent-ev-body">${escapeHtml(p.output)}</div></details>`;
  } else if (et === 'gate_check' && p.log) {
    bodyHtml = `<details ${p.ok === false ? 'open' : ''}><summary class="text-xs text-muted" style="cursor:pointer;margin-top:4px;">查看 ${escapeHtml(p.level || '')} 校验详情</summary><div class="agent-ev-body">${escapeHtml(p.log)}</div></details>`;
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
          ${statusTag(bLbl, bTone)}
          <strong class="text-xs">${escapeHtml(ev.title || et)}</strong>
        </div>
        <span class="font-mono text-xs text-subtle">${escapeHtml(ts)}</span>
      </div>
      ${bodyHtml}
    </div>
  `;
}

export function renderAgentGateBar(events) {
  const gates = {};
  for (const ev of (events || [])) {
    if (ev.event_type === 'gate_check' && ev.payload?.level) {
      gates[ev.payload.level] = ev.payload;
    }
  }
  const defs = [
    ['L0', 'L0 语法与能力'],
    ['L1', 'L1 容器导入与接口'],
    ['L2', 'L2 权重与初始化'],
  ];
  return defs.map(([lvl, label]) => {
    const g = gates[lvl];
    const cls = g ? (g.ok ? 'is-ok' : 'is-fail') : '';
    const mark = g ? (g.ok ? '✓' : '✕') : '○';
    return `<span class="agent-gate-pill ${cls}">${mark} ${escapeHtml(label)}</span>`;
  }).join('');
}

function buildTaskDetail(ctx, d) {
  const t = (ctx.data.tasks || []).find((x) => x.id === d.id);
  if (!t) return { titleHtml: '任务详情', size: 'xl', tabs: [], bodyHtml: '', footerHtml: '' };

  const lv = t.locked_versions || {};
  const isActive = ['queued', 'running'].includes(t.status);
  const sbx = t.sandbox_id ? (ctx.data.sandboxes || []).find((s) => s.id === t.sandbox_id) : null;
  const blk = parseTaskBlockInfo(t);
  const camp = t.campaign_id ? (ctx.data.campaigns || []).find((c) => c.id === t.campaign_id) : null;
  const day0Runs = (ctx.data.day0Runs || [])
    .filter((r) => r.task_id === t.id)
    .sort((a, b) => (b.attempt_no || 0) - (a.attempt_no || 0));
  const activeRunId = d.day0RunId && day0Runs.some((r) => r.id === d.day0RunId) ? d.day0RunId : day0Runs[0]?.id;
  const activeRun = day0Runs.find((r) => r.id === activeRunId) || null;
  const anyDay0Running = day0Runs.some((r) => ['queued', 'running'].includes(r.status));

  const canAiRepair = blk.isDay0 || /GATE_FAILED|门控未通过|沙箱启动失败|worker initialization failed|engine launch failed|Traceback|ImportError|AttributeError|RuntimeError/i.test(`${t.verdict_status || ''}\n${t.error_message || ''}\n${t.log_text || ''}`);
  const blockActionHtml = t.error_message ? `
    <div class="flex-row flex-wrap" style="gap:6px;">
      ${canAiRepair ? `<button type="button" class="btn btn-sm btn-primary" data-open-day0-retry="${escapeHtml(t.id)}">${icon('sparkles', 13)} ${day0Runs.length ? '不达标 · 再次触发 AI 编写' : (blk.isDay0 ? '立即触发 AI 编写 Runner' : '携带报错触发 AI 修复')}</button>` : ''}
      ${canAiRepair ? `<button type="button" class="btn btn-sm" data-open-day0-prompt="1">修改提示词</button>` : ''}
      ${blk.isDay0 && t.campaign_id ? `<button type="button" class="btn btn-sm" data-jump-day0-round="${escapeHtml(t.id)}">${icon('plus', 13)} 发起 Day-0 适配轮次</button>` : ''}
      ${blk.isDay0 ? `<button type="button" class="btn btn-sm" data-jump-components="xengine">切换 XEngine 版本</button>` : ''}
      <button type="button" class="btn btn-sm" data-retry-task="${escapeHtml(t.id)}">调整参数重跑</button>
      <button type="button" class="btn btn-sm" data-jump-task-issue="${escapeHtml(t.id)}">建档到问题库</button>
      ${t.campaign_id ? `<button type="button" class="btn btn-sm" data-jump-campaign="${escapeHtml(t.campaign_id)}">查看所属项目</button>` : ''}
    </div>
  ` : '';

  const activeRunEvents = activeRun ? ((ctx.ui.agentEventsByRun || {})[activeRun.id] || []) : [];
  const activeRunIsRunning = Boolean(activeRun && ['queued', 'running'].includes(activeRun.status));

  const day0PanelHtml = (blk.isDay0 || day0Runs.length > 0) ? `
    <div class="eng-section" style="margin:0;">
      <div class="eng-section-head">
        <div class="flex-row flex-wrap" style="gap:8px;">
          <strong class="text-sm">${icon('sparkles', 14)} Day-0 Tool-Use Agent 实时工作台</strong>
          ${day0StatusTag(activeRun)}
          ${day0Runs.length > 1 ? `
            <div class="choice-pills" style="gap:4px;">
              ${day0Runs.map((r) => `
                <button type="button" class="choice-pill ${r.id === activeRun?.id ? 'is-selected' : ''}" style="padding:2px 8px;font-size:11.5px;" data-select-day0-attempt="${escapeHtml(r.id)}">
                  #${r.attempt_no} ${r.trigger_source === 'auto_preflight' ? '自动' : '手动'}
                </button>
              `).join('')}
            </div>
          ` : ''}
        </div>
        <div class="flex-row flex-wrap" style="gap:6px;">
          ${activeRunIsRunning ? `<button type="button" class="btn btn-sm btn-danger-soft" data-cancel-day0-run="${escapeHtml(activeRun.id)}">中止 Agent</button>` : ''}
          ${activeRun?.validation_ok && activeRun?.apply_dir ? `<button type="button" class="btn btn-sm btn-primary" data-promote-day0-run="${escapeHtml(activeRun.id)}">${icon('play', 13)} 使用此 Runner 继续部署立基线</button>` : ''}
          <button type="button" class="btn btn-sm" data-open-day0-prompt="1">修改默认提示词</button>
          <button type="button" class="btn btn-sm ${activeRun?.validation_ok ? '' : 'btn-primary'}" data-open-day0-retry="${escapeHtml(t.id)}" ${anyDay0Running ? 'disabled' : ''}>
            ${icon('sparkles', 13)} ${day0Runs.length ? '效果不达标 · 再次触发 AI' : '手动触发 AI 编写'}
          </button>
        </div>
      </div>
      <div class="eng-section-body flex-col" style="gap:10px;">
        ${!activeRun ? `
          <div class="text-xs text-muted">
            检测到当前后端（<code>${escapeHtml(blk.backend || '未知')}</code>）缺少 <code>${escapeHtml(blk.model_type || '该模型')}</code> 的 StepRunner。新任务在离线预检发现缺少 Runner 时会自动启动 Tool-Use Agent 编写并验证；您也可以点击右上角按钮立即手动触发或修改提示词。
          </div>
        ` : `
          <div class="kv-grid cols-3" style="margin:0;">
            <div class="kv-item">
              <div class="kv-key">使用 AI 模型</div>
              <div class="kv-val text-xs font-mono">${escapeHtml(activeRun.ai_model_label || '尚未绑定可用模型')}</div>
            </div>
            <div class="kv-item">
              <div class="kv-key">触发方式 / 目标</div>
              <div class="kv-val text-xs font-mono">${activeRun.trigger_source === 'auto_preflight' ? '预检自动触发' : '人工手动触发'} · ${escapeHtml(activeRun.backend)} / ${escapeHtml(activeRun.model_type)}</div>
            </div>
            <div class="kv-item">
              <div class="kv-key">校验结论</div>
              <div class="kv-val text-xs">${escapeHtml(activeRun.validation_summary || activeRun.error_message || (activeRunIsRunning ? 'Tool-Use Agent 正在实时读取源码、编写并验证…' : '—'))}</div>
            </div>
          </div>
          <div class="agent-gate-bar">
            <span class="text-xs fw-600" style="color:var(--c-ink);">阶梯式真机门控：</span>
            <div class="flex-row flex-wrap" style="gap:6px;" data-agent-gate-bar="${escapeHtml(activeRun.id)}">
              ${renderAgentGateBar(activeRunEvents)}
            </div>
            ${activeRunIsRunning ? `<span class="text-xs text-subtle" style="margin-left:auto;">● SSE 实时流已连接</span>` : ''}
          </div>
          ${activeRun.status === 'needs_model' ? `
            <div class="flex-between flex-wrap" style="gap:8px;padding:8px 10px;border-radius:var(--r-md);background:var(--c-warning-bg);border:1px solid var(--c-warning-border);">
              <span class="text-xs" style="color:var(--c-warning-ink);">${escapeHtml(activeRun.error_message || '尚未配置可用 AI 模型')}</span>
              <button type="button" class="btn btn-sm btn-primary" data-nav="ai-models">前往 AI 模型配置</button>
            </div>
          ` : ''}
          ${activeRun.user_feedback ? `
            <div class="text-xs" style="padding:8px 10px;border-radius:var(--r-md);background:var(--c-bg-soft);color:var(--c-ink);">
              <strong>本轮人工改进要求：</strong>${escapeHtml(activeRun.user_feedback)}
            </div>
          ` : ''}
          <div class="flex-col" style="gap:6px;">
            <div class="flex-between">
              <span class="text-xs fw-600" style="color:var(--c-ink);">实时透明执行时间轴（思考 / 工具调用 / Diff / 真机门控）</span>
              <span class="font-mono text-xs text-subtle" data-agent-ev-count="${escapeHtml(activeRun.id)}">${activeRunEvents.length} 条事件</span>
            </div>
            <div class="agent-timeline" data-agent-timeline="${escapeHtml(activeRun.id)}">
              ${activeRunEvents.length
                ? activeRunEvents.map((ev) => renderAgentEventItem(ev)).join('')
                : `<div class="text-xs text-muted" style="padding:8px;">${activeRunIsRunning ? '正在建立 SSE 实时流，等待 Agent 输出首个事件…' : '该轮次暂无结构化时间轴事件（历史旧版流水线记录请展开下方日志）。'}</div>`}
            </div>
          </div>
          ${activeRunIsRunning ? `
            <div class="agent-steer-bar">
              <input type="text" class="input-ctrl" style="flex:1;height:34px;font-size:12.5px;" data-day0-steer-input="${escapeHtml(activeRun.id)}" placeholder="运行中实时插话纠偏：例如“参考 qwen35_dense_sm120.py 的权重加载方式”…" />
              <button type="button" class="btn btn-sm btn-primary" data-send-day0-steer="${escapeHtml(activeRun.id)}">发送指令</button>
            </div>
          ` : ''}
          ${(activeRun.generated_files || []).length ? `
            <details class="card-l3">
              <summary class="text-xs fw-600" style="cursor:pointer;">
                AI 生成源码（${activeRun.generated_files.length} 个文件${activeRun.applied && activeRun.apply_dir ? ` · 已写入 ${escapeHtml(activeRun.apply_dir)}` : ''}）
              </summary>
              <div class="flex-col" style="gap:8px;margin-top:8px;">
                ${activeRun.generated_files.map((gf) => codeBlock({ title: gf.path, lang: 'python', content: gf.content })).join('')}
              </div>
            </details>
          ` : ''}
          ${activeRun.validation_log ? `
            <details class="card-l3">
              <summary class="text-xs fw-600" style="cursor:pointer;">自动校验日志（L0→L2 真机复检）</summary>
              <div style="margin-top:8px;">${codeBlock({ title: 'validation.log', lang: 'log', content: activeRun.validation_log })}</div>
            </details>
          ` : ''}
          <details class="card-l3">
            <summary class="text-xs fw-600" style="cursor:pointer;">底层执行日志（${activeRunIsRunning ? '实时刷新中' : '已结束'}）</summary>
            <div style="margin-top:8px;">${codeBlock({ title: `day0-${activeRun.attempt_no}.log`, lang: 'log', content: activeRun.log_text || '等待输出…' })}</div>
          </details>
        `}
      </div>
    </div>
  ` : '';

  return {
    size: 'xl',
    titleHtml: `<span>${escapeHtml(t.name)}</span> ${statusTag(t.status === 'running' ? '执行中' : t.status === 'awaiting_review' ? '待人工确认' : t.status === 'completed' ? '已完成' : t.status === 'failed' ? '失败' : t.status, t.status === 'completed' ? 'success' : t.status === 'failed' ? 'error' : t.status === 'awaiting_review' ? 'warning' : 'navy')}`,
    tabs: [],
    bodyHtml: `
      ${t.error_message ? alertBanner({
        tone: 'error',
        title: blk.isDay0 ? '离线预检阻断 · 需 Day-0 架构适配' : '任务阻断 / 报错信息',
        fact: t.error_message,
        cause: blk.isDay0
          ? `后端 ${blk.backend || '当前目标机'} 锁定的 XEngine 版本暂未支持 ${blk.mType || '该模型架构'}。系统在检测到缺少 Runner 时会自动触发 AI 编写；若效果不达标，可修改提示词并手动再次触发。`
          : '',
        actionHtml: blockActionHtml,
      }) : ''}
      ${day0PanelHtml}
      ${kvGrid([
        { key: '任务 ID', val: t.id, mono: true, copy: t.id },
        { key: '当前步骤 / Verdict', val: `${t.current_step}${t.verdict_status ? ` · ${t.verdict_status}` : ''}` },
        { key: '目标机 / 卡号 / Suite', val: `${t.machine_name || t.machine_id} · GPU ${t.gpu_indices} · ${t.suite_id || '—'}`, mono: true },
        { key: 'XEngine 锁定 SHA', val: lv.xengine?.sha ? `${lv.xengine.name} @ ${lv.xengine.sha.slice(0, 12)}` : '待锁定', mono: true },
        { key: 'Evalith 锁定 SHA', val: lv.evalith?.sha ? `${lv.evalith.name} @ ${lv.evalith.sha.slice(0, 12)}` : '待锁定', mono: true },
        { key: '关联沙箱 / 所属项目', val: sbx ? `${sbx.container_name} (${sbx.status})` : (camp ? camp.name : (t.sandbox_endpoint || '无')), mono: Boolean(sbx) },
      ], 3)}
      ${t.markdown_report ? `
        <details class="card-l3" open>
          <summary class="text-xs fw-600" style="cursor:pointer;">Evalith 自动对比报告 (report.md)</summary>
          <div style="margin-top:8px;">${codeBlock({ title: 'report.md', lang: 'markdown', content: t.markdown_report })}</div>
        </details>
      ` : ''}
      ${codeBlock({ title: `真实执行日志（${isActive ? '每 2 秒自动刷新中' : '已结束'}）`, lang: 'log', content: t.log_text || '等待日志输出…' })}
    `,
    footerHtml: `
      ${t.result_receipt_id ? `<button type="button" class="btn btn-primary" data-goto-review="${escapeHtml(t.result_receipt_id)}">${icon('review', 14)} 去人工验收台试测与签核</button>` : ''}
      ${!isActive && blk.isDay0 ? `<button type="button" class="btn btn-primary" data-open-day0-retry="${escapeHtml(t.id)}" ${anyDay0Running ? 'disabled' : ''}>${icon('sparkles', 14)} ${day0Runs.length ? '再次触发 AI 编写' : '触发 AI 编写 Runner'}</button>` : ''}
      ${!isActive && blk.isDay0 && t.campaign_id ? `<button type="button" class="btn" data-jump-day0-round="${escapeHtml(t.id)}">${icon('plus', 14)} 发起 Day-0 适配轮次</button>` : ''}
      ${!isActive && t.status === 'failed' ? `<button type="button" class="btn" data-retry-task="${escapeHtml(t.id)}">${icon('play', 14)} 调整参数重跑</button>` : ''}
      ${!isActive && t.status === 'failed' ? `<button type="button" class="btn" data-jump-task-issue="${escapeHtml(t.id)}">${icon('agent', 14)} 建档问题单</button>` : ''}
      ${!isActive && t.campaign_id ? `<button type="button" class="btn" data-jump-campaign="${escapeHtml(t.campaign_id)}">回到所属项目</button>` : ''}
      ${sbx?.status === 'running' ? `<button type="button" class="btn btn-danger-soft" data-confirm-stop-sandbox="${escapeHtml(sbx.id)}" data-target-name="${escapeHtml(sbx.container_name)}">停止沙箱释卡</button>` : ''}
      ${isActive ? `<button type="button" class="btn btn-danger-soft" data-cancel-task="${escapeHtml(t.id)}">终止任务</button>` : ''}
      <button type="button" class="btn" data-close-overlay="drawer">关闭</button>
    `,
  };
}

function buildDay0RetryDrawer(ctx, d) {
  const t = (ctx.data.tasks || []).find((x) => x.id === d.taskId);
  const f = d.form || {
    model_pk: '',
    user_feedback: '',
    system_prompt: '',
    user_prompt: '',
    auto_apply: true,
    save_as_default_prompt: false,
    next_attempt_no: 1,
  };
  d.form = f;
  const models = (ctx.data.aiModels || []).filter((m) => m.enabled);
  const roleBinding = (ctx.data.roleBindings || []).find((r) => r.role_key === 'day0_runner');
  const quickChips = [
    '补齐 NVFP4 / FP8 量化权重加载与反量化逻辑',
    '修复 py_compile 语法或模块导入错误',
    '确保 capabilities.py 的 BackendCapability 注册项与 model_type 完全匹配',
    '严格对齐 Hugging Face Eager 逐层前向与 RoPE / Norm 语义',
  ];

  return {
    size: 'xl',
    titleHtml: `<span>${icon('sparkles', 16)} 手动触发第 ${f.next_attempt_no || 1} 次 Day-0 AI 编写</span> ${t ? neutralTag(t.name) : ''}`,
    tabs: [],
    bodyHtml: `
      ${models.length === 0 ? alertBanner({
        tone: 'warning',
        title: '尚未配置可用 AI 模型',
        fact: '当前没有已启用的 AI 模型，触发后将无法直接调用 LLM。',
        actionHtml: `<button type="button" class="btn btn-sm btn-primary" data-nav="ai-models">前往 AI 模型配置</button>`,
      }) : ''}

      <div class="field-group">
        <label class="field-label">选择编写模型（不选则自动使用 Day-0 Agent 绑定模型）</label>
        <div class="choice-pills">
          <button type="button" class="choice-pill ${!f.model_pk ? 'is-selected' : ''}" data-pick-day0-model="">
            自动选择（Day-0 Agent 默认）
          </button>
          ${models.map((m) => {
            const isBound = roleBinding && (roleBinding.primary_model_id === m.id || roleBinding.fallback_model_id === m.id);
            return `
              <button type="button" class="choice-pill ${f.model_pk === m.id ? 'is-selected' : ''}" data-pick-day0-model="${escapeHtml(m.id)}">
                ${escapeHtml(m.display_name || m.model_id)}${isBound ? ' · 已绑定' : ''}
              </button>
            `;
          }).join('')}
        </div>
      </div>

      <div class="field-group" style="margin:0;">
        <label class="field-label">执行引擎（Executor）</label>
        <div class="choice-pills" style="gap:6px;">
          ${[
            ['opencode', `OpenCode CLI（推荐 · 成熟开源 Agent${ctx.data.opencodeStatus?.available ? ` · v${ctx.data.opencodeStatus.version}` : ''}）`],
            ['builtin', '内置 Python Runtime（零依赖兜底）'],
          ].map(([v, lbl]) => `
            <button type="button" class="choice-pill ${(f.executor || 'opencode') === v ? 'is-selected' : ''}" style="padding:3px 10px;font-size:12px;" data-pick-day0-cfg="executor:${v}">${escapeHtml(lbl)}</button>
          `).join('')}
        </div>
      </div>

      <div class="form-grid-3">
        <div class="field-group" style="margin:0;">
          <label class="field-label">模型思考强度（Reasoning Effort）</label>
          <div class="choice-pills" style="gap:4px;">
            ${[['auto', '自动'], ['low', '低'], ['medium', '中'], ['high', '高'], ['max', '极限']].map(([v, lbl]) => `
              <button type="button" class="choice-pill ${(f.reasoning_effort || 'medium') === v ? 'is-selected' : ''}" style="padding:3px 9px;font-size:12px;" data-pick-day0-cfg="reasoning_effort:${v}">${lbl}</button>
            `).join('')}
          </div>
        </div>
        <div class="field-group" style="margin:0;">
          <label class="field-label">最高上下文预算（默认 200K）</label>
          <div class="choice-pills" style="gap:4px;">
            ${[[128000, '128K'], [200000, '200K'], [256000, '256K'], [1000000, '1M']].map(([v, lbl]) => `
              <button type="button" class="choice-pill ${Number(f.max_context_tokens || 200000) === v ? 'is-selected' : ''}" style="padding:3px 9px;font-size:12px;" data-pick-day0-cfg="max_context_tokens:${v}">${lbl}</button>
            `).join('')}
          </div>
        </div>
        <div class="field-group" style="margin:0;">
          <label class="field-label">迭代步数策略（默认无限制）</label>
          <div class="choice-pills" style="gap:4px;">
            ${[[0, '无限制'], [20, '20 步暂停'], [50, '50 步暂停']].map(([v, lbl]) => `
              <button type="button" class="choice-pill ${Number(f.max_steps ?? 0) === v ? 'is-selected' : ''}" style="padding:3px 9px;font-size:12px;" data-pick-day0-cfg="max_steps:${v}">${lbl}</button>
            `).join('')}
          </div>
        </div>
      </div>

      <div class="field-group">
        <div class="flex-between" style="margin-bottom:6px;">
          <label class="field-label" style="margin:0;">效果不达标原因 / 本轮改进要求（可选，会注入上下文）</label>
          <button type="button" class="btn btn-sm" data-day0-rerender-prompt="${escapeHtml(d.taskId)}">按反馈重新生成提示词</button>
        </div>
        <div class="choice-pills" style="margin-bottom:8px;">
          ${quickChips.map((chip) => `
            <button type="button" class="choice-pill" style="font-size:11.5px;padding:3px 9px;" data-day0-quick-feedback="${escapeHtml(chip)}">+ ${escapeHtml(chip)}</button>
          `).join('')}
        </div>
        <textarea class="textarea-field" rows="3" placeholder="例如：上一版缺少 modelopt NVFP4 权重解析，或 capabilities 复检仍报错，请重点修正…" data-form-field="user_feedback">${escapeHtml(f.user_feedback || '')}</textarea>
      </div>

      <div class="field-group">
        <div class="flex-between" style="margin-bottom:4px;">
          <label class="field-label" style="margin:0;">System Prompt（系统提示词 · 可直接修改）</label>
          <button type="button" class="btn btn-sm" data-open-day0-prompt="1">编辑全局模板</button>
        </div>
        <textarea class="textarea-field font-mono" rows="6" style="font-size:12px;line-height:1.55;" data-form-field="system_prompt">${escapeHtml(f.system_prompt || '')}</textarea>
      </div>

      <div class="field-group">
        <label class="field-label">User Prompt（本次发送给 AI 的完整提示词 · 可直接任意修改）</label>
        <textarea class="textarea-field font-mono" rows="12" style="font-size:12px;line-height:1.55;" data-form-field="user_prompt">${escapeHtml(f.user_prompt || '')}</textarea>
      </div>

      <div class="flex-col" style="gap:8px;">
        <label class="flex-row" style="cursor:pointer;">
          <input type="checkbox" class="checkbox-ctrl" ${f.auto_apply !== false ? 'checked' : ''} data-form-check="auto_apply" />
          <span class="text-sm">生成后自动写入目标机隔离工作区并执行 <code>py_compile</code> + <code>capabilities --json</code> 复检</span>
        </label>
        <label class="flex-row" style="cursor:pointer;">
          <input type="checkbox" class="checkbox-ctrl" ${f.save_as_default_prompt ? 'checked' : ''} data-form-check="save_as_default_prompt" />
          <span class="text-sm">同步将当前 System Prompt 保存为全局默认 Day-0 提示词</span>
        </label>
      </div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-primary" data-submit-day0-retry="${escapeHtml(d.taskId)}">${icon('sparkles', 14)} 立即触发第 ${f.next_attempt_no || 1} 次 AI 编写</button>
      <button type="button" class="btn" data-open-task-detail="${escapeHtml(d.taskId)}">返回任务日志</button>
      <button type="button" class="btn" data-close-overlay="drawer">取消</button>
    `,
  };
}

function buildDay0PromptDrawer(ctx, d) {
  const tpl = ctx.data.day0PromptTemplate || {};
  const f = d.form || {
    system_prompt: tpl.system_prompt || '',
    user_prompt_template: tpl.user_prompt_template || '',
  };
  d.form = f;
  const vars = [
    '{{model_name}}', '{{model_path}}', '{{backend}}', '{{model_type}}',
    '{{precision}}', '{{world_size}}', '{{suggested_file_path}}', '{{suggested_class_name}}',
    '{{capabilities_error}}', '{{model_config_json}}', '{{reference_excerpt}}',
    '{{previous_attempt_summary}}', '{{user_feedback}}',
  ];

  return {
    size: 'xl',
    titleHtml: `<span>编辑全局默认 Day-0 提示词模板</span> ${neutralTag('自动触发 & 手动重试共用')}`,
    tabs: [],
    bodyHtml: `
      <div class="text-xs text-muted" style="line-height:1.6;">
        当离线预检检测到目标后端缺少 Runner 时，系统会使用此模板自动渲染上下文并触发 AI 编写。可用模板变量：
        <div class="flex-row flex-wrap" style="gap:4px;margin-top:6px;">
          ${vars.map((v) => `<code style="padding:2px 6px;border-radius:4px;background:var(--c-bg-soft);font-size:11px;">${escapeHtml(v)}</code>`).join('')}
        </div>
      </div>
      <div class="field-group">
        <label class="field-label">默认 System Prompt（系统角色与输出格式规范）</label>
        <textarea class="textarea-field font-mono" rows="9" style="font-size:12px;line-height:1.55;" data-form-field="system_prompt">${escapeHtml(f.system_prompt || '')}</textarea>
      </div>
      <div class="field-group">
        <label class="field-label">默认 User Prompt 模板（支持上方模板变量）</label>
        <textarea class="textarea-field font-mono" rows="13" style="font-size:12px;line-height:1.55;" data-form-field="user_prompt_template">${escapeHtml(f.user_prompt_template || '')}</textarea>
      </div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-primary" data-submit-day0-prompt="save">${icon('check', 14)} 保存为全局默认</button>
      <button type="button" class="btn" data-submit-day0-prompt="reset">恢复内置默认</button>
      <button type="button" class="btn" data-close-overlay="drawer">关闭</button>
    `,
  };
}

function buildSandboxForm(ctx, d) {
  const allowedMachines = ctx.data.machines.filter((m) => m.auth_status !== 'forbidden');
  const weights = ctx.data.weights || [];
  const images = ctx.data.baseImages || [];
  const xes = (ctx.data.componentVersions || []).filter((v) => v.component === 'xengine');
  const defWeight = weights[0];
  const f = d.form || {
    name: defWeight ? `${defWeight.name.slice(0, 24)}-sandbox` : 'xengine-sandbox',
    machine_id: defWeight?.machine_id || allowedMachines[0]?.id || '',
    gpu_indices: '1',
    weight_id: defWeight?.id || '',
    base_image_id: (images.find((i) => i.is_default) || images[0])?.id || '',
    xengine_version_id: (xes.find((v) => v.is_default) || xes[0])?.id || '',
    served_model_name: '',
    max_model_len: '32768',
    max_seqs: '16',
    kv_cache_dtype: 'auto',
    enable_prefix_caching: true,
    auto_stop_hours: '4',
    extra_args: '',
  };
  d.form = f;
  const selMachine = allowedMachines.find((m) => m.id === f.machine_id);
  const gpus = selMachine?.last_probe?.gpus || [];
  const machineWeights = weights.filter((w) => w.machine_id === f.machine_id);

  return {
    size: 'md',
    titleHtml: `<span>启动受管 XEngine 沙箱</span> ${neutralTag('127.0.0.1 隔离端口')}`,
    tabs: [],
    bodyHtml: `
      <div class="field-group">
        <label class="field-label">沙箱名称 *</label>
        <input class="input-field" value="${escapeHtml(f.name)}" data-form-field="name" />
      </div>
      <div class="kv-grid cols-2">
        <div class="field-group">
          <label class="field-label">目标算力机 *</label>
          <select class="select-ctrl" style="height:40px;" data-form-field="machine_id">
            ${allowedMachines.map((m) => `<option value="${escapeHtml(m.id)}" ${f.machine_id === m.id ? 'selected' : ''}>${escapeHtml(m.name)}</option>`).join('')}
          </select>
        </div>
        <div class="field-group">
          <label class="field-label">空闲 GPU 卡号 *</label>
          <input class="input-field font-mono" value="${escapeHtml(f.gpu_indices)}" data-form-field="gpu_indices" />
          ${gpus.length ? `<span class="field-help font-mono">空闲：${gpus.filter((g) => g.memUsedMiB < 1024).map((g) => `GPU ${g.index}`).join(', ') || '无'}</span>` : ''}
        </div>
      </div>
      <div class="field-group">
        <label class="field-label">模型权重 *</label>
        <select class="select-ctrl" style="height:40px;" data-form-field="weight_id">
          ${(machineWeights.length ? machineWeights : weights).map((w) => `<option value="${escapeHtml(w.id)}" ${f.weight_id === w.id ? 'selected' : ''}>${escapeHtml(w.name)}</option>`).join('')}
        </select>
      </div>
      <div class="kv-grid cols-2">
        <div class="field-group">
          <label class="field-label">基础运行镜像 *</label>
          <select class="select-ctrl" style="height:40px;" data-form-field="base_image_id">
            ${images.map((i) => `<option value="${escapeHtml(i.id)}" ${f.base_image_id === i.id ? 'selected' : ''}>${escapeHtml(i.name)}</option>`).join('')}
          </select>
        </div>
        <div class="field-group">
          <label class="field-label">挂载覆盖 XEngine 版本</label>
          <select class="select-ctrl" style="height:40px;" data-form-field="xengine_version_id">
            <option value="">使用基础镜像内置 Worker</option>
            ${xes.map((v) => `<option value="${escapeHtml(v.id)}" ${f.xengine_version_id === v.id ? 'selected' : ''}>${escapeHtml(v.name)} (${escapeHtml(v.git_ref)})</option>`).join('')}
          </select>
        </div>
      </div>
      <div class="kv-grid cols-3">
        <div class="field-group">
          <label class="field-label">max_model_len</label>
          <input class="input-field font-mono" value="${escapeHtml(f.max_model_len)}" data-form-field="max_model_len" />
        </div>
        <div class="field-group">
          <label class="field-label">max_seqs</label>
          <input class="input-field font-mono" value="${escapeHtml(f.max_seqs)}" data-form-field="max_seqs" />
        </div>
        <div class="field-group">
          <label class="field-label">超时自动回收(h)</label>
          <input class="input-field font-mono" value="${escapeHtml(f.auto_stop_hours)}" data-form-field="auto_stop_hours" />
        </div>
      </div>
      <div class="field-group">
        <label class="field-label">额外 xe-server serve 参数（可选）</label>
        <input class="input-field font-mono" value="${escapeHtml(f.extra_args)}" data-form-field="extra_args" placeholder="--num-kv-pages 8192" />
      </div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-primary" ${ctx.ui.busyKey === 'sandbox-start' ? 'disabled' : ''} data-submit-sandbox="1">${icon('play', 14)} ${ctx.ui.busyKey === 'sandbox-start' ? '启动等待就绪中…' : '确认启动受管沙箱'}</button>
      <button type="button" class="btn" data-close-overlay="drawer">取消</button>
    `,
  };
}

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
        { key: '内部端点', val: `${s.endpoint_url} (${s.served_model_name})`, mono: true },
      ], 3) : ''}
      ${codeBlock({ title: 'docker logs --tail 160', lang: 'log', content: d.logs || '加载中…' })}
    `,
    footerHtml: `
      <button type="button" class="btn" data-open-sandbox-logs="${escapeHtml(d.id)}">${icon('refresh', 14)} 刷新日志</button>
      <button type="button" class="btn" data-close-overlay="drawer">关闭</button>
    `,
  };
}

function buildReleaseForm(ctx, d) {
  const eligible = (ctx.data.receipts || []).filter((r) => r.signoff?.status === 'approved' && r.gatesPassed === true);
  const machines = ctx.data.machines.filter((m) => m.auth_status !== 'forbidden');
  const images = ctx.data.baseImages || [];
  const f = d.form || {
    receipt_id: eligible[0]?.id || '',
    machine_id: machines[0]?.id || '',
    tag: 'v1.7.5',
    name: eligible[0] ? `${eligible[0].model} 正式交付` : '',
    registry: 'crpi-gypmpeezce9cnlw4.cn-hangzhou.personal.cr.aliyuncs.com/xengine',
    base_image_uri: (images.find((i) => i.is_default) || images[0])?.image_uri || '',
    published_by: '杨家玮',
  };
  d.form = f;

  return {
    size: 'md',
    titleHtml: `<span>创建成品镜像交付（先执行 Dry-Run 隐私扫描）</span>`,
    tabs: [],
    bodyHtml: `
      ${alertBanner({
        tone: 'info',
        title: 'Fail-Closed 发布门禁',
        fact: '首次提交仅运行 publish_release_image.py Dry-Run（执行隐私泄露扫描、版本一致性与 SAIL 许可边界检查），校验通过后再由你点击确认推送镜像。',
      })}
      <div class="field-group">
        <label class="field-label">1. 选择已人工签核通过的验证报告 *</label>
        <select class="select-ctrl" style="height:40px;" data-form-field="receipt_id">
          ${eligible.map((r) => `<option value="${escapeHtml(r.id)}" ${f.receipt_id === r.id ? 'selected' : ''}>${escapeHtml(r.id)} · ${escapeHtml(r.model)} · ${escapeHtml(r.hardware)}</option>`).join('')}
        </select>
      </div>
      <div class="kv-grid cols-2">
        <div class="field-group">
          <label class="field-label">2. 语义化版本 Tag *</label>
          <input class="input-field font-mono" value="${escapeHtml(f.tag)}" data-form-field="tag" placeholder="例如：v1.7.5" />
          <span class="field-help">须满足 semver 格式，如 v1.7.5 或 v1.7.5-rc1</span>
        </div>
        <div class="field-group">
          <label class="field-label">3. 构建算力机 *</label>
          <select class="select-ctrl" style="height:40px;" data-form-field="machine_id">
            ${machines.map((m) => `<option value="${escapeHtml(m.id)}" ${f.machine_id === m.id ? 'selected' : ''}>${escapeHtml(m.name)} (${escapeHtml(m.backend)})</option>`).join('')}
          </select>
        </div>
      </div>
      <div class="field-group">
        <label class="field-label">目标 OCI 仓库前缀 *</label>
        <input class="input-field font-mono" value="${escapeHtml(f.registry)}" data-form-field="registry" />
      </div>
      <div class="field-group">
        <label class="field-label">基础镜像坐标 (--base-image)</label>
        <input class="input-field font-mono" value="${escapeHtml(f.base_image_uri)}" data-form-field="base_image_uri" />
      </div>
      <div class="kv-grid cols-2">
        <div class="field-group">
          <label class="field-label">交付名称</label>
          <input class="input-field" value="${escapeHtml(f.name)}" data-form-field="name" />
        </div>
        <div class="field-group">
          <label class="field-label">发布负责人</label>
          <input class="input-field" value="${escapeHtml(f.published_by)}" data-form-field="published_by" />
        </div>
      </div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-primary" data-submit-release="1">${icon('check', 14)} 运行隐私扫描与 Dry-Run</button>
      <button type="button" class="btn" data-close-overlay="drawer">取消</button>
    `,
  };
}

function buildReleaseDetail(ctx, d) {
  const rel = (ctx.data.releases || []).find((x) => x.id === d.id);
  if (!rel) return { titleHtml: '交付详情', size: 'xl', tabs: [], bodyHtml: '', footerHtml: '' };
  const pullCmd = rel.image_ref ? `docker pull ${rel.image_ref}${rel.image_digest ? `@${rel.image_digest}` : ''}` : '';

  return {
    size: 'xl',
    titleHtml: `<span>镜像交付 · ${escapeHtml(rel.tag)}</span> ${neutralTag(rel.backend)}`,
    tabs: [],
    bodyHtml: `
      ${rel.error_message ? alertBanner({ tone: 'error', title: '校验或构建失败', fact: rel.error_message }) : ''}
      ${kvGrid([
        { key: '发布 Tag', val: rel.tag, mono: true },
        { key: '关联签核报告', val: rel.receipt_id, mono: true },
        { key: '构建机 / 后端', val: `${rel.machine_name || rel.machine_id} · ${rel.backend}`, mono: true },
        { key: '目标镜像坐标', val: rel.image_ref || '待生成', mono: true, copy: pullCmd },
        { key: '真实 Digest', val: rel.image_digest || '未推送（仅 Dry-Run）', mono: true },
        { key: '隐私与许可校验', val: rel.privacy_report || '等待校验' },
      ], 3)}
      ${rel.compose_yaml ? codeBlock({ title: '可交付 docker-compose.yaml', lang: 'yaml', content: rel.compose_yaml }) : ''}
      ${codeBlock({ title: 'publish_release_image.py 执行日志', lang: 'log', content: rel.build_log || '等待输出…' })}
    `,
    footerHtml: `
      ${rel.status === 'dry_run_ok' ? `<button type="button" class="btn btn-primary" data-confirm-publish-release="${escapeHtml(rel.id)}" data-target-name="${escapeHtml(rel.tag)}">确认正式构建并推送镜像</button>` : ''}
      ${rel.compose_yaml ? `<button type="button" class="btn" data-download-compose="${escapeHtml(rel.id)}">${icon('download', 14)} 下载 docker-compose.yaml</button>` : ''}
      <button type="button" class="btn" data-close-overlay="drawer">关闭</button>
    `,
  };
}

// ── Local-Git Evolution Workspace & Air-Gapped Export / Online Push Drawers ──

function buildInitEvoWsDrawer(ctx, d) {
  const cv = (ctx.data.componentVersions || []).find((x) => x.id === d.compId);
  const machines = (ctx.data.machines || []).filter((m) => m.auth_status !== 'forbidden');
  const f = d.form || {
    component_version_id: cv?.id || '',
    branch_name: `${cv?.component || 'xengine'}-opt-${new Date().toISOString().slice(5, 10).replace('-', '')}`,
    machine_id: '',
  };
  d.form = f;
  const busy = ctx.ui.busyKey === 'init-evo-ws';

  return {
    size: 'md',
    titleHtml: `<span>基于「${escapeHtml(cv?.name || '组件')}」初始化本地 Git 演化分支</span>`,
    tabs: [],
    bodyHtml: `
      <div class="card-l3 text-xs text-muted">
        将在所选节点创建独立的本地 Git 演化工作区，自动打上 <code>xforge-base</code> 基线标签并切出新分支 <code>xforge/evolve/&lt;name&gt;</code>。无论来源是离线压缩包、本地目录还是在线 Git，优化完成后均可在「镜像交付中心 → 代码演化成果带出」中一键打包带出或推送回合。
      </div>
      <div class="field-group">
        <label class="field-label">演化分支简称 *</label>
        <input class="input-field font-mono" value="${escapeHtml(f.branch_name)}" data-form-field="branch_name" placeholder="例如：mimo9b-sm120-kv-opt" />
      </div>
      <div class="field-group">
        <label class="field-label">工作区所在节点</label>
        <select class="select-ctrl" style="height:40px;" data-form-field="machine_id">
          <option value="" ${!f.machine_id ? 'selected' : ''}>XForge 控制面本机</option>
          ${machines.map((m) => `<option value="${escapeHtml(m.id)}" ${f.machine_id === m.id ? 'selected' : ''}>算力机：${escapeHtml(m.name)} (${escapeHtml(m.backend)})</option>`).join('')}
        </select>
      </div>
      ${d.createdResult ? alertBanner({
        tone: 'success',
        title: '本地 Git 演化工作区已就绪',
        fact: `路径：${d.createdResult.repoPath} · 分支：${d.createdResult.branchName} · 基线 SHA：${(d.createdResult.baseCommit || '').slice(0, 12)}`,
      }) : ''}
    `,
    footerHtml: `
      ${d.createdResult
        ? `<button type="button" class="btn btn-primary" data-copy="${escapeHtml(d.createdResult.repoPath)}">${icon('copy', 14)} 复制工作区路径</button>`
        : `<button type="button" class="btn btn-primary" ${busy ? 'disabled' : ''} data-submit-init-evo-ws="1">${icon('check', 14)} ${busy ? '初始化中…' : '创建演化工作区'}</button>`}
      <button type="button" class="btn" data-close-overlay="drawer">关闭</button>
    `,
  };
}

function buildEvoExportForm(ctx, d) {
  const machines = (ctx.data.machines || []).filter((m) => m.auth_status !== 'forbidden');
  const receipts = ctx.data.receipts || [];
  const f = d.form || {
    name: `XEngine 离线优化成果-${new Date().toISOString().slice(0, 10)}`,
    component: 'xengine',
    machine_id: '',
    repo_path: '',
    base_commit: '',
    export_mode: 'offline_bundle',
    receipt_id: receipts[0]?.id || '',
    remote_url: '',
    target_branch: '',
    force_ignore_privacy: false,
    created_by: '杨家玮',
  };
  d.form = f;
  const inspectBusy = ctx.ui.busyKey === 'inspect-evo-repo';
  const submitBusy = ctx.ui.busyKey === 'submit-evo-export';
  const info = d.inspected;

  return {
    size: 'lg',
    titleHtml: `<span>导出本地 Git 演化成果 / 在线推送回合</span>`,
    tabs: [],
    bodyHtml: `
      <div class="kv-grid cols-2">
        <div class="field-group">
          <label class="field-label">成果名称 *</label>
          <input class="input-field" value="${escapeHtml(f.name)}" data-form-field="name" />
        </div>
        <div class="field-group">
          <label class="field-label">所属组件 *</label>
          <select class="select-ctrl" style="height:40px;" data-form-field="component">
            <option value="xengine" ${f.component === 'xengine' ? 'selected' : ''}>XEngine</option>
            <option value="evalith" ${f.component === 'evalith' ? 'selected' : ''}>Evalith</option>
            <option value="evolith" ${f.component === 'evolith' ? 'selected' : ''}>Evolith</option>
          </select>
        </div>
      </div>

      <div class="kv-grid cols-2">
        <div class="field-group">
          <label class="field-label">本地 Git 演化仓所在节点</label>
          <select class="select-ctrl" style="height:40px;" data-form-field="machine_id">
            <option value="" ${!f.machine_id ? 'selected' : ''}>XForge 控制面本机</option>
            ${machines.map((m) => `<option value="${escapeHtml(m.id)}" ${f.machine_id === m.id ? 'selected' : ''}>算力机：${escapeHtml(m.name)} (${escapeHtml(m.backend)})</option>`).join('')}
          </select>
        </div>
        <div class="field-group">
          <label class="field-label">基线 Commit / Tag（留空自动识别 xforge-base）</label>
          <input class="input-field font-mono" value="${escapeHtml(f.base_commit)}" data-form-field="base_commit" placeholder="留空自动识别 xforge-base 或 origin/main" />
        </div>
      </div>

      <div class="field-group">
        <label class="field-label">演化 Git 仓库绝对路径 *</label>
        <div class="flex-row" style="gap:8px;">
          <input class="input-field font-mono" style="flex:1;" value="${escapeHtml(f.repo_path)}" data-form-field="repo_path" placeholder="/data/xforge-work/evolution/mimo9b-opt/XEngine" />
          <button type="button" class="btn" ${inspectBusy ? 'disabled' : ''} data-exec-inspect-evo-repo="1">${inspectBusy ? '检查中…' : '预览提交与 Diff'}</button>
        </div>
      </div>

      ${info ? `
        <div class="card-l3">
          <div class="flex-row" style="justify-content:space-between;margin-bottom:8px;">
            <span class="text-xs fw-600">仓库预览：<code>${escapeHtml(info.branch)}</code> · ${info.commitCount} 个新增提交</span>
            <span class="font-mono text-xs text-muted">${escapeHtml((info.baseCommit || '').slice(0, 10))} → ${escapeHtml((info.headCommit || '').slice(0, 10))}${info.dirtyCount ? ` · 未提交改动 ${info.dirtyCount} 项` : ''}</span>
          </div>
          ${info.commits?.length ? `
            <div class="text-xs font-mono" style="max-height:110px;overflow:auto;display:flex;flex-direction:column;gap:4px;">
              ${info.commits.slice(0, 10).map((c) => `<div><strong>${escapeHtml(c.short)}</strong> ${escapeHtml(c.subject)} <span class="text-subtle">(${escapeHtml(c.author)})</span></div>`).join('')}
            </div>
          ` : `<div class="text-xs text-muted">基线与当前 HEAD 之间暂无新增提交。</div>`}
          ${info.diffStat ? `<pre class="font-mono text-xs" style="margin-top:8px;white-space:pre-wrap;opacity:0.85;">${escapeHtml(info.diffStat)}</pre>` : ''}
        </div>
      ` : ''}

      <div class="kv-grid cols-2">
        <div class="field-group">
          <label class="field-label">出口模式 *</label>
          <select class="select-ctrl" style="height:40px;" data-form-field="export_mode" data-rerender-drawer="1">
            <option value="offline_bundle" ${f.export_mode === 'offline_bundle' ? 'selected' : ''}>离线成果带出包（git bundle + format-patch，保留完整历史）</option>
            <option value="squash_patch" ${f.export_mode === 'squash_patch' ? 'selected' : ''}>离线单补丁包（Squashed .patch，适合精简评审）</option>
            <option value="online_push" ${f.export_mode === 'online_push' ? 'selected' : ''}>在线环境直接推送分支（git push 回上游远端）</option>
          </select>
        </div>
        <div class="field-group">
          <label class="field-label">附带脱敏验收报告（可选）</label>
          <select class="select-ctrl" style="height:40px;" data-form-field="receipt_id">
            <option value="">不附带</option>
            ${receipts.map((r) => `<option value="${escapeHtml(r.id)}" ${f.receipt_id === r.id ? 'selected' : ''}>${escapeHtml(r.id)} · ${escapeHtml(r.model || '')}</option>`).join('')}
          </select>
        </div>
      </div>

      ${f.export_mode === 'online_push' ? `
        <div class="kv-grid cols-2">
          <div class="field-group">
            <label class="field-label">上游远端仓库 URL（留空使用 origin）</label>
            <input class="input-field font-mono" value="${escapeHtml(f.remote_url)}" data-form-field="remote_url" placeholder="git@github.com:org/XEngine.git" />
          </div>
          <div class="field-group">
            <label class="field-label">目标推送分支名（留空自动生成）</label>
            <input class="input-field font-mono" value="${escapeHtml(f.target_branch)}" data-form-field="target_branch" placeholder="xforge/evolve/mimo9b-opt" />
          </div>
        </div>
      ` : ''}

      <label class="flex-row" style="cursor:pointer;">
        <input type="checkbox" class="checkbox-ctrl" ${f.force_ignore_privacy ? 'checked' : ''} data-form-check="force_ignore_privacy" />
        <span class="text-xs text-muted">若命中隐私告警（内网 IP / 宿主机路径），经人工复核确认为误报后允许强制导出</span>
      </label>
    `,
    footerHtml: `
      <button type="button" class="btn btn-primary" ${submitBusy ? 'disabled' : ''} data-submit-evo-export="1">
        ${icon('upload', 14)} ${submitBusy ? '正在扫描并处理…' : (f.export_mode === 'online_push' ? '扫描隐私并推送分支' : '扫描隐私并生成带出包')}
      </button>
      <button type="button" class="btn" data-close-overlay="drawer">取消</button>
    `,
  };
}

function buildEvoExportDetail(ctx, d) {
  const ex = (ctx.data.evolutionExports || []).find((x) => x.id === d.id);
  if (!ex) return { titleHtml: '演化成果详情', size: 'lg', tabs: [], bodyHtml: '', footerHtml: '' };

  return {
    size: 'lg',
    titleHtml: `<span>${escapeHtml(ex.name)}</span> ${neutralTag(ex.component.toUpperCase())}`,
    tabs: [],
    bodyHtml: `
      ${kvGrid([
        { key: '导出 ID', val: ex.id, mono: true, copy: ex.id },
        { key: '演化分支', val: ex.branch_name || '—', mono: true },
        { key: '提交范围', val: `${(ex.base_commit || '').slice(0, 12)} → ${(ex.head_commit || '').slice(0, 12)} (${ex.commit_count} commits)`, mono: true },
        { key: '来源节点 / 仓库', val: `${ex.machine_name || '控制面'} · ${ex.repo_path}`, mono: true },
        { key: '隐私脱敏门禁', val: ex.privacy_ok ? '通过（零敏感信息）' : '含豁免项' },
        { key: '产物指纹 / 远端', val: ex.export_mode === 'online_push' ? `${ex.remote_url} (${ex.pushed_ref})` : (ex.bundle_sha256 ? `sha256:${ex.bundle_sha256.slice(0, 16)}` : '—'), mono: true },
      ], 3)}
      ${ex.privacy_report ? alertBanner({ tone: ex.privacy_ok ? 'info' : 'warning', title: '隐私脱敏扫描结果', fact: ex.privacy_report }) : ''}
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
      ${ex.export_mode !== 'online_push' && ex.bundle_path ? `<a class="btn btn-primary" href="/api/evolution/exports/${encodeURIComponent(ex.id)}/download" download>${icon('download', 14)} 下载离线成果带出包 (.tar.gz)</a>` : ''}
      <button type="button" class="btn" data-close-overlay="drawer">关闭</button>
    `,
  };
}

// ── 13. Optimization Campaign & Charter Drawer ──

function buildCampaignForm(ctx, d) {
  const existing = d.id && d.id !== 'new' ? (ctx.data.campaigns || []).find((c) => c.id === d.id) : null;
  const machines = (ctx.data.machines || []).filter((m) => m.auth_status !== 'forbidden');
  const weights = ctx.data.weights || [];
  const images = ctx.data.baseImages || [];
  const cvs = ctx.data.componentVersions || [];

  const f = d.form || (existing ? {
    name: existing.name,
    trigger_source: existing.trigger_source || 'initial_onboarding',
    machine_id: existing.machine_id,
    weight_id: existing.weight_id,
    base_image_id: existing.base_image_id || '',
    xengine_version_id: existing.xengine_version_id || '',
    evalith_version_id: existing.evalith_version_id || '',
    evolith_version_id: existing.evolith_version_id || '',
    target_gpu_count: existing.target_gpu_count || 1,
    gpu_indices: existing.gpu_indices || '0',
    parallel_strategy: existing.parallel_strategy || 'TP',
    target_context_len: existing.target_context_len || 32768,
    kv_pool_gb: existing.kv_pool_gb ?? '',
    kv_cache_dtype: existing.kv_cache_dtype || 'bf16',
    external_cache_type: existing.external_cache_type || 'none',
    external_cache_path: existing.external_cache_path || '',
    external_cache_gb: existing.external_cache_gb ?? '',
    external_cache_bw_gbps: existing.external_cache_bw_gbps ?? '',
    target_concurrency: existing.target_concurrency || 16,
    slo_ttft_ms: existing.slo_ttft_ms ?? '',
    slo_tpot_ms: existing.slo_tpot_ms ?? '',
    slo_throughput_tps: existing.slo_throughput_tps ?? '',
    charter_notes: existing.charter_notes || '',
    evo_repo_path: existing.evo_repo_path || '',
    evo_branch: existing.evo_branch || '',
  } : {
    name: weights[0] ? `${weights[0].name} 性能优化` : '新推理引擎优化项目',
    trigger_source: d.trigger || 'initial_onboarding',
    machine_id: machines[0]?.id || '',
    weight_id: weights[0]?.id || '',
    base_image_id: images.find((i) => i.is_default)?.id || images[0]?.id || '',
    xengine_version_id: cvs.find((c) => c.component === 'xengine' && c.is_default)?.id || '',
    evalith_version_id: cvs.find((c) => c.component === 'evalith' && c.is_default)?.id || '',
    evolith_version_id: cvs.find((c) => c.component === 'evolith' && c.is_default)?.id || '',
    target_gpu_count: 1,
    gpu_indices: '0',
    parallel_strategy: 'TP',
    target_context_len: 32768,
    kv_pool_gb: '',
    kv_cache_dtype: 'bf16',
    external_cache_type: 'none',
    external_cache_path: '/mnt/yrcloudfile/kvcache',
    external_cache_gb: 512,
    external_cache_bw_gbps: 25,
    target_concurrency: 16,
    slo_ttft_ms: 1500,
    slo_tpot_ms: 40,
    slo_throughput_tps: '',
    charter_notes: '',
    evo_repo_path: '',
    evo_branch: '',
    initial_report_title: d.trigger === 'tester_report' ? '测试人员提交报告' : '',
    initial_report_engine: 'vLLM',
    initial_report_raw_text: '',
    initial_report_ttft_ms: '',
    initial_report_tpot_ms: '',
    initial_report_throughput_tps: '',
  });
  d.form = f;

  return {
    size: 'xl',
    titleHtml: existing ? `编辑优化项目与约束 · ${escapeHtml(existing.name)}` : '新建优化项目（目标与部署约束）',
    tabs: [],
    bodyHtml: `
      <div class="flex-col" style="gap:16px;">
        <!-- 分区 1：基础资产绑定 -->
        <div class="form-section-card">
          <div class="form-section-head">
            <div class="form-section-title"><span class="form-section-num">1</span> 基础信息与目标资产</div>
            <span class="form-section-sub">锁定算力机、本地权重与基础运行镜像</span>
          </div>
          <div class="form-grid-2">
            <div class="field-group" style="grid-column:span 2;">
              <label class="field-label">优化项目名称 *</label>
              <input class="input-field" type="text" value="${escapeHtml(f.name || '')}" placeholder="例如：MiMo-V2.6-Distill-Qwen-9B 性能优化" data-form-field="name" />
            </div>
            <div class="field-group">
              <label class="field-label">触发来源</label>
              <select class="select-ctrl" data-form-field="trigger_source" ${existing ? 'disabled' : ''}>
                <option value="initial_onboarding" ${f.trigger_source === 'initial_onboarding' ? 'selected' : ''}>首次接入部署与基线优化</option>
                <option value="tester_report" ${f.trigger_source === 'tester_report' ? 'selected' : ''}>测试人员提交报告驱动优化</option>
                <option value="review_rejection" ${f.trigger_source === 'review_rejection' ? 'selected' : ''}>验收退回持续优化</option>
              </select>
            </div>
            <div class="field-group">
              <label class="field-label">目标算力机器 *</label>
              <select class="select-ctrl" data-form-field="machine_id" ${existing ? 'disabled' : ''}>
                ${machines.map((m) => `<option value="${escapeHtml(m.id)}" ${f.machine_id === m.id ? 'selected' : ''}>${escapeHtml(m.name)} (${escapeHtml(m.backend)})</option>`).join('')}
              </select>
            </div>
            <div class="field-group">
              <label class="field-label">目标模型权重 *</label>
              <select class="select-ctrl" data-form-field="weight_id" ${existing ? 'disabled' : ''}>
                ${weights.map((w) => `<option value="${escapeHtml(w.id)}" ${f.weight_id === w.id ? 'selected' : ''}>${escapeHtml(w.name)}</option>`).join('')}
              </select>
            </div>
            <div class="field-group">
              <label class="field-label">基础运行镜像</label>
              <select class="select-ctrl" data-form-field="base_image_id">
                ${images.map((i) => `<option value="${escapeHtml(i.id)}" ${f.base_image_id === i.id ? 'selected' : ''}>${escapeHtml(i.name)}</option>`).join('')}
              </select>
            </div>
          </div>
        </div>

        <!-- 分区 2：部署约束与外置 KV 池 -->
        <div class="form-section-card">
          <div class="form-section-head">
            <div class="form-section-title"><span class="form-section-num">2</span> 部署约束与外置 KV Cache 期望</div>
            <span class="form-section-sub">自动参与硬件物理极限（Roofline）测算并透传给沙箱</span>
          </div>
          <div class="form-grid-3">
            <div class="field-group">
              <label class="field-label">部署卡数</label>
              <input class="input-field font-mono" type="number" min="1" max="64" value="${escapeHtml(String(f.target_gpu_count || 1))}" data-form-field="target_gpu_count" />
            </div>
            <div class="field-group">
              <label class="field-label">默认 GPU 卡槽</label>
              <input class="input-field font-mono" type="text" value="${escapeHtml(f.gpu_indices || '0')}" placeholder="0 或 0,1" data-form-field="gpu_indices" />
            </div>
            <div class="field-group">
              <label class="field-label">并行拓扑策略</label>
              <select class="select-ctrl" data-form-field="parallel_strategy">
                ${['TP', 'DP+TP', 'EP', 'PP+TP'].map((p) => `<option value="${p}" ${f.parallel_strategy === p ? 'selected' : ''}>${p}</option>`).join('')}
              </select>
            </div>
            <div class="field-group">
              <label class="field-label">目标上下文长度 (tokens)</label>
              <input class="input-field font-mono" type="number" value="${escapeHtml(String(f.target_context_len || 32768))}" data-form-field="target_context_len" />
            </div>
            <div class="field-group">
              <label class="field-label">目标并发数 (Concurrency)</label>
              <input class="input-field font-mono" type="number" value="${escapeHtml(String(f.target_concurrency || 16))}" data-form-field="target_concurrency" />
            </div>
            <div class="field-group">
              <label class="field-label">KV Cache 精度</label>
              <select class="select-ctrl" data-form-field="kv_cache_dtype">
                ${['bf16', 'fp16', 'fp8', 'int8', 'auto'].map((k) => `<option value="${k}" ${f.kv_cache_dtype === k ? 'selected' : ''}>${k.toUpperCase()}</option>`).join('')}
              </select>
            </div>
          </div>

          <div class="form-grid-2">
            <div class="field-group">
              <label class="field-label">HBM KV 池大小 (GB)</label>
              <input class="input-field font-mono" type="number" step="0.5" value="${escapeHtml(String(f.kv_pool_gb ?? ''))}" placeholder="留空则按剩余显存自动推导" data-form-field="kv_pool_gb" />
            </div>
            <div class="field-group">
              <label class="field-label">外置 KV Cache 管理方式（如焱融存储）</label>
              <select class="select-ctrl" data-form-field="external_cache_type">
                <option value="none" ${f.external_cache_type === 'none' ? 'selected' : ''}>不使用外置存储（纯 GPU HBM）</option>
                <option value="yanrong_yrcloudfile" ${f.external_cache_type === 'yanrong_yrcloudfile' ? 'selected' : ''}>焱融存储 (YRCloudFile) 外置 KV 池</option>
                <option value="dram_nvme" ${f.external_cache_type === 'dram_nvme' ? 'selected' : ''}>主机 DRAM + NVMe 分级卸载</option>
                <option value="custom" ${f.external_cache_type === 'custom' ? 'selected' : ''}>自定义外置共享存储</option>
              </select>
            </div>
          </div>

          ${f.external_cache_type && f.external_cache_type !== 'none' ? `
            <div class="form-grid-3">
              <div class="field-group">
                <label class="field-label">外置 Cache 挂载路径</label>
                <input class="input-field font-mono" type="text" value="${escapeHtml(f.external_cache_path || '')}" placeholder="/mnt/yrcloudfile/kvcache" data-form-field="external_cache_path" />
              </div>
              <div class="field-group">
                <label class="field-label">外置容量配额 (GB)</label>
                <input class="input-field font-mono" type="number" value="${escapeHtml(String(f.external_cache_gb ?? 512))}" data-form-field="external_cache_gb" />
              </div>
              <div class="field-group">
                <label class="field-label">预期读带宽 (GB/s)</label>
                <input class="input-field font-mono" type="number" step="0.5" value="${escapeHtml(String(f.external_cache_bw_gbps ?? 25))}" data-form-field="external_cache_bw_gbps" />
              </div>
            </div>
          ` : ''}
        </div>

        <!-- 分区 3：SLO 验收目标 -->
        <div class="form-section-card">
          <div class="form-section-head">
            <div class="form-section-title"><span class="form-section-num">3</span> SLO 性能验收目标</div>
            <span class="form-section-sub">自动在项目总览与人工验收台逐项核验达标状态</span>
          </div>
          <div class="form-grid-3">
            <div class="field-group">
              <label class="field-label">TTFT P50 上限 (ms)</label>
              <input class="input-field font-mono" type="number" value="${escapeHtml(String(f.slo_ttft_ms ?? ''))}" placeholder="如 1500" data-form-field="slo_ttft_ms" />
            </div>
            <div class="field-group">
              <label class="field-label">TPOT P50 上限 (ms)</label>
              <input class="input-field font-mono" type="number" step="0.5" value="${escapeHtml(String(f.slo_tpot_ms ?? ''))}" placeholder="如 35" data-form-field="slo_tpot_ms" />
            </div>
            <div class="field-group">
              <label class="field-label">峰值吞吐下限 (tok/s)</label>
              <input class="input-field font-mono" type="number" value="${escapeHtml(String(f.slo_throughput_tps ?? ''))}" placeholder="如 1200" data-form-field="slo_throughput_tps" />
            </div>
          </div>
        </div>

        ${!existing && f.trigger_source === 'tester_report' ? `
          <div class="form-section-card">
            <div class="form-section-head">
              <div class="form-section-title"><span class="form-section-num">4</span> 测试人员初始测试报告</div>
              <span class="form-section-sub">粘贴后创建时自动解析 TTFT / TPOT / 吞吐 / 并发</span>
            </div>
            <div class="form-grid-2">
              <div class="field-group">
                <label class="field-label">报告标题</label>
                <input class="input-field" type="text" value="${escapeHtml(f.initial_report_title || '')}" data-form-field="initial_report_title" />
              </div>
              <div class="field-group">
                <label class="field-label">对标 / 被测引擎</label>
                <input class="input-field" type="text" value="${escapeHtml(f.initial_report_engine || 'vLLM')}" data-form-field="initial_report_engine" />
              </div>
              <div class="field-group" style="grid-column:span 2;">
                <label class="field-label">粘贴原始测试报告（Markdown / 文本 / JSON）</label>
                <textarea class="textarea-field font-mono" rows="3" placeholder="例：vLLM 0.33 在 32K 上下文 concurrency=16 时 TTFT 1850ms，TPOT 52ms，吞吐 420 tok/s…" data-form-field="initial_report_raw_text">${escapeHtml(f.initial_report_raw_text || '')}</textarea>
              </div>
            </div>
          </div>
        ` : ''}

        <!-- 折叠高级选项：本地 Git 演化分支与备注 -->
        <details class="form-details-box" ${f.evo_repo_path || f.evo_branch || f.charter_notes ? 'open' : ''}>
          <summary>
            <span>高级选项：本地 Git 演化分支绑定与工程备注（可选）</span>
            <span class="text-xs text-subtle">点击展开/收起</span>
          </summary>
          <div class="form-grid-2">
            <div class="field-group">
              <label class="field-label">本地 Git 演化工作区路径</label>
              <input class="input-field font-mono" type="text" value="${escapeHtml(f.evo_repo_path || '')}" placeholder="/data/xforge-work/evolve/xengine-xxx" data-form-field="evo_repo_path" />
            </div>
            <div class="field-group">
              <label class="field-label">本地演化分支名</label>
              <input class="input-field font-mono" type="text" value="${escapeHtml(f.evo_branch || '')}" placeholder="xforge/evolve/sm120-opt" data-form-field="evo_branch" />
            </div>
            <div class="field-group" style="grid-column:span 2;">
              <label class="field-label">工程约束备注（精度、Tool Calling、推理协议等）</label>
              <textarea class="textarea-field" rows="2" placeholder="补充特殊交付要求或精度红线…" data-form-field="charter_notes">${escapeHtml(f.charter_notes || '')}</textarea>
            </div>
          </div>
        </details>
      </div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-primary" data-submit-campaign="${existing ? escapeHtml(existing.id) : 'new'}">${existing ? '保存约束并重算物理极限' : '创建优化项目并测算物理极限'}</button>
      <button type="button" class="btn" data-close-overlay="drawer">取消</button>
    `,
  };
}

function buildCompetitorForm(ctx, d) {
  const f = d.form || {
    source_type: 'tester_report',
    title: '测试人员提交性能报告',
    engine: 'vLLM',
    ttft_ms: '',
    tpot_ms: '',
    throughput_tps: '',
    context_len: 32768,
    concurrency: 16,
    notes: '',
    raw_text: '',
  };
  d.form = f;
  return {
    size: 'lg',
    titleHtml: '录入测试人员报告 / 竞品对标基线',
    tabs: [],
    bodyHtml: `
      <div class="flex-col" style="gap:16px;">
        <div class="form-section-card">
          <div class="form-grid-2">
            <div class="field-group">
              <label class="field-label">基线来源类型</label>
              <select class="select-ctrl" data-form-field="source_type">
                <option value="tester_report" ${f.source_type === 'tester_report' ? 'selected' : ''}>测试人员提交报告（驱动优化）</option>
                <option value="competitor" ${f.source_type === 'competitor' ? 'selected' : ''}>外部竞品引擎实测（vLLM / SGLang 等）</option>
              </select>
            </div>
            <div class="field-group">
              <label class="field-label">引擎名称</label>
              <input class="input-field" type="text" value="${escapeHtml(f.engine || '')}" placeholder="如 vLLM 0.33 / SGLang" data-form-field="engine" />
            </div>
            <div class="field-group" style="grid-column:span 2;">
              <label class="field-label">报告标题 *</label>
              <input class="input-field" type="text" value="${escapeHtml(f.title || '')}" data-form-field="title" />
            </div>
            <div class="field-group" style="grid-column:span 2;">
              <div class="field-label">
                <span>粘贴原始报告文本 / Evalith JSON（支持自动提取指标）</span>
                <button type="button" class="btn btn-sm" data-parse-tester-report="1">自动提取指标</button>
              </div>
              <textarea class="textarea-field font-mono" rows="4" placeholder="粘贴测试人员发来的 Markdown / 文本 / JSON…" data-form-field="raw_text">${escapeHtml(f.raw_text || '')}</textarea>
            </div>
          </div>
        </div>

        <div class="form-section-card">
          <div class="form-grid-3">
            <div class="field-group">
              <label class="field-label">TTFT P50 (ms)</label>
              <input class="input-field font-mono" type="number" step="0.1" value="${escapeHtml(String(f.ttft_ms ?? ''))}" data-form-field="ttft_ms" />
            </div>
            <div class="field-group">
              <label class="field-label">TPOT P50 (ms)</label>
              <input class="input-field font-mono" type="number" step="0.1" value="${escapeHtml(String(f.tpot_ms ?? ''))}" data-form-field="tpot_ms" />
            </div>
            <div class="field-group">
              <label class="field-label">峰值吞吐 (tok/s)</label>
              <input class="input-field font-mono" type="number" step="0.1" value="${escapeHtml(String(f.throughput_tps ?? ''))}" data-form-field="throughput_tps" />
            </div>
          </div>
          <div class="form-grid-2">
            <div class="field-group">
              <label class="field-label">测试上下文长度 (tokens)</label>
              <input class="input-field font-mono" type="number" value="${escapeHtml(String(f.context_len ?? ''))}" placeholder="32768" data-form-field="context_len" />
            </div>
            <div class="field-group">
              <label class="field-label">并发数 (Concurrency)</label>
              <input class="input-field font-mono" type="number" value="${escapeHtml(String(f.concurrency ?? ''))}" placeholder="16" data-form-field="concurrency" />
            </div>
            <div class="field-group" style="grid-column:span 2;">
              <label class="field-label">测试诉求 / 备注</label>
              <textarea class="textarea-field" rows="2" data-form-field="notes">${escapeHtml(f.notes || '')}</textarea>
            </div>
          </div>
        </div>
      </div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-primary" data-submit-competitor="${escapeHtml(d.campaignId)}">添加到项目对标标尺</button>
      <button type="button" class="btn" data-close-overlay="drawer">取消</button>
    `,
  };
}

function buildRoundForm(ctx, d) {
  const camp = (ctx.data.campaigns || []).find((c) => c.id === d.campaignId);
  const nextNo = (camp?.rounds || []).length + 1;
  const f = d.form || {
    round_type: 'l1_config',
    ladder_level: 'L1',
    title: `第 ${nextNo} 轮优化`,
    hypothesis: '',
    git_branch: camp?.evo_branch || '',
    git_commit: '',
  };
  d.form = f;
  return {
    size: 'md',
    titleHtml: `开启第 ${nextNo} 轮优化`,
    tabs: [],
    bodyHtml: `
      <div class="form-section-card">
        <div class="form-grid-2">
          <div class="field-group">
            <label class="field-label">优化梯度（按 ROI 递增）</label>
            <select class="select-ctrl" data-form-field="ladder_level">
              <option value="L1" ${f.ladder_level === 'L1' ? 'selected' : ''}>L1 配置与调度层（TP/Chunked Prefill/CUDA Graph）</option>
              <option value="L2" ${f.ladder_level === 'L2' ? 'selected' : ''}>L2 缓存与存储架构层（焱融外置 KV / APC / KV 量化）</option>
              <option value="L3" ${f.ladder_level === 'L3' ? 'selected' : ''}>L3 算子与运行时层（Kernel 融合 / SM120 定制 / Overlap）</option>
              <option value="L4" ${f.ladder_level === 'L4' ? 'selected' : ''}>L4 算法与系统范式层（MTP 投机解码 / PD 分离）</option>
              <option value="Day0" ${f.ladder_level === 'Day0' ? 'selected' : ''}>Day-0 新模型架构适配</option>
            </select>
          </div>
          <div class="field-group">
            <label class="field-label">本地 Git 演化分支</label>
            <input class="input-field font-mono" type="text" value="${escapeHtml(f.git_branch || '')}" placeholder="xforge/evolve/sm120-opt" data-form-field="git_branch" />
          </div>
          <div class="field-group" style="grid-column:span 2;">
            <label class="field-label">本轮优化主题 *</label>
            <input class="input-field" type="text" value="${escapeHtml(f.title || '')}" placeholder="如：启用焱融外置 KV Cache 池 + FP8 KV 量化突破 128K 并发墙" data-form-field="title" />
          </div>
          <div class="field-group" style="grid-column:span 2;">
            <label class="field-label">优化假设与瓶颈归因</label>
            <textarea class="textarea-field" rows="3" placeholder="说明本轮改动预期解决哪道物理墙、目标将 MBU/MFU 或 TTFT/TPOT 优化多少…" data-form-field="hypothesis">${escapeHtml(f.hypothesis || '')}</textarea>
          </div>
          <div class="field-group" style="grid-column:span 2;">
            <label class="field-label">对应 Commit SHA（可选）</label>
            <input class="input-field font-mono" type="text" value="${escapeHtml(f.git_commit || '')}" placeholder="留空或填本地 git rev-parse HEAD" data-form-field="git_commit" />
          </div>
        </div>
      </div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-primary" data-submit-round="${escapeHtml(d.campaignId)}">创建第 ${nextNo} 轮</button>
      <button type="button" class="btn" data-close-overlay="drawer">取消</button>
    `,
  };
}

function buildDeadEndForm(ctx, d) {
  const f = d.form || { dead_end_reason: '' };
  d.form = f;
  return {
    size: 'sm',
    titleHtml: '标记本轮无效 / 回滚原因',
    tabs: [],
    bodyHtml: `
      <div class="form-section-card">
        <div class="field-group">
          <label class="field-label">回滚或无效原因（沉淀记录，避免后续重复试错）</label>
          <textarea class="textarea-field" rows="4" placeholder="例：将 KV 量化到 INT4 后在 32K Needle 门控出现精度崩坏（3/4 失败），已回滚该提交。" data-form-field="dead_end_reason">${escapeHtml(f.dead_end_reason || '')}</textarea>
        </div>
      </div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-primary" data-submit-dead-end="${escapeHtml(d.campaignId)}:${escapeHtml(d.roundId)}">确认标记并归档</button>
      <button type="button" class="btn" data-close-overlay="drawer">取消</button>
    `,
  };
}
