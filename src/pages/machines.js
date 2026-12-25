// 算力机器管理 (#machines) — 增查删改（全宽独立子界面） + 真实 SSH/本地只读探测 + 支持矩阵对照
// 全量可视化列举选择、单视口唯一 .btn-primary、零裸色
import { icon } from '../components/icons.js';
import {
  emptyState,
  escapeHtml,
  fmtDate,
  kvGrid,
  neutralTag,
  renderChoiceCards,
  renderChoicePills,
  renderSubpageFooter,
  renderSubpageHeader,
  statusTag,
} from '../components/primitives.js';

function authBadge(st) {
  if (st === 'available') return statusTag('可用', 'success');
  if (st === 'readonly') return statusTag('只读', 'warning');
  return statusTag('禁止使用', 'error');
}

export function initMachineForm(ctx, id = 'new') {
  const existing = id && id !== 'new' ? (ctx.data.machines || []).find((x) => x.id === id) : null;
  if (existing) {
    return {
      editId: existing.id,
      name: existing.name || '',
      connection_mode: existing.connection_mode || 'ssh',
      ssh_host: existing.ssh_host || '',
      ssh_port: existing.ssh_port || 22,
      ssh_user: existing.ssh_user || 'root',
      ssh_auth_type: existing.ssh_auth_type || 'key_path',
      ssh_key_path: existing.ssh_key_path || '',
      ssh_key_content: '',
      ssh_password: '',
      backend: existing.backend || 'sm120',
      hardware_summary: existing.hardware_summary || '',
      auth_status: existing.auth_status || 'available',
      notes: existing.notes || '',
      has_managed_key: Boolean(existing.has_managed_key),
      has_ssh_password: Boolean(existing.has_ssh_password),
    };
  }
  return {
    editId: 'new',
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
    has_managed_key: false,
    has_ssh_password: false,
  };
}

function renderMachineFormSubpage(ctx) {
  const f = ctx.ui.machineSubpage;
  const isEdit = f.editId && f.editId !== 'new';
  const existing = isEdit ? (ctx.data.machines || []).find((x) => x.id === f.editId) : null;

  return `
    <div class="page-body">
      ${renderSubpageHeader({
        backLabel: '返回算力机器',
        backAttr: 'close-machine-subpage',
        title: isEdit ? `编辑算力机器 · ${f.name || f.editId}` : '新增算力机器',
        badgeHtml: authBadge(f.auth_status),
      })}

      <div style="display:grid;grid-template-columns:minmax(0,1.9fr) minmax(300px,1fr);gap:18px;align-items:start;">
        <div class="flex-col" style="gap:16px;">
          <div class="eng-section" style="margin:0;">
            <div class="eng-section-head">
              <div class="form-section-title"><span class="form-section-num">1</span> 连接方式与 SSH 鉴权</div>
              <span class="form-section-sub">私钥以 0600 权限在控制面安全托管，绝不明文回显</span>
            </div>
            <div class="eng-section-body flex-col" style="gap:14px;">
              <div class="field-group">
                <label class="field-label">机器名称 *</label>
                <input class="input-field" type="text" value="${escapeHtml(f.name)}" placeholder="例如：ws-200 或 bodesi-102" data-focus-key="machine:name" data-sp-form="machineSubpage" data-sp-field="name" />
              </div>

              <div class="field-group">
                <label class="field-label">连接模式 *</label>
                ${renderChoiceCards({
                  cols: 2,
                  value: f.connection_mode,
                  actionAttr: 'sp-pick',
                  actionPrefix: 'machineSubpage:connection_mode:',
                  options: [
                    { value: 'ssh', title: 'SSH 远端算力节点', desc: '经标准 SSH 隧道执行硬件探针、容器调度与日志采集，目标机零安装' },
                    { value: 'local', title: '本机直连 (Local)', desc: '直接在 XForge 控制面所在宿主机上执行只读硬件探测与权重解析' },
                  ],
                })}
              </div>

              ${f.connection_mode === 'ssh' ? `
                <div class="form-grid-2">
                  <div class="field-group">
                    <label class="field-label">SSH 主机 IP / 域名 *</label>
                    <input class="input-field font-mono" type="text" value="${escapeHtml(f.ssh_host)}" placeholder="例如：10.16.20.102" data-focus-key="machine:ssh_host" data-sp-form="machineSubpage" data-sp-field="ssh_host" />
                    <span class="field-help">请填控制面可解析的真实 IP 或域名</span>
                  </div>
                  <div class="field-group">
                    <label class="field-label">SSH 端口 / 登录用户</label>
                    <div class="flex-row" style="gap:8px;">
                      <input class="input-field font-mono" style="width:96px;" type="number" value="${escapeHtml(String(f.ssh_port || 22))}" data-focus-key="machine:ssh_port" data-sp-form="machineSubpage" data-sp-field="ssh_port" />
                      <input class="input-field font-mono" style="flex:1;" type="text" value="${escapeHtml(f.ssh_user)}" placeholder="root" data-focus-key="machine:ssh_user" data-sp-form="machineSubpage" data-sp-field="ssh_user" />
                    </div>
                  </div>
                </div>

                <div class="field-group">
                  <label class="field-label">SSH 认证方式</label>
                  ${renderChoiceCards({
                    cols: 3,
                    value: f.ssh_auth_type,
                    actionAttr: 'sp-pick',
                    actionPrefix: 'machineSubpage:ssh_auth_type:',
                    options: [
                      { value: 'key_paste', title: '粘贴私钥托管', desc: '控制面 0600 落盘托管，不回显明文' },
                      { value: 'key_path', title: '服务器私钥路径', desc: '引用控制面宿主机已有密钥文件' },
                      { value: 'password', title: 'SSH 密码认证', desc: '通过 sshpass 免交互登录' },
                    ],
                  })}
                </div>

                ${f.ssh_auth_type === 'key_paste' ? `
                  <div class="field-group">
                    <label class="field-label">SSH 私钥内容 ${f.has_managed_key ? '（已托管密钥，留空保持不变）' : '*'}</label>
                    <textarea class="textarea-field font-mono" style="min-height:110px;" placeholder="-----BEGIN OPENSSH PRIVATE KEY-----" data-focus-key="machine:ssh_key_content" data-sp-form="machineSubpage" data-sp-field="ssh_key_content">${escapeHtml(f.ssh_key_content)}</textarea>
                  </div>
                ` : f.ssh_auth_type === 'password' ? `
                  <div class="field-group">
                    <label class="field-label">SSH 密码 ${f.has_ssh_password ? '（已保存密码，留空保持不变）' : '*'}</label>
                    <input class="input-field font-mono" type="password" value="${escapeHtml(f.ssh_password)}" placeholder="${f.has_ssh_password ? '留空表示不修改已存密码' : '输入 SSH 登录密码'}" data-focus-key="machine:ssh_password" data-sp-form="machineSubpage" data-sp-field="ssh_password" />
                  </div>
                ` : `
                  <div class="field-group">
                    <label class="field-label">控制面宿主机私钥路径（留空走默认密钥）</label>
                    <input class="input-field font-mono" type="text" value="${escapeHtml(f.ssh_key_path)}" placeholder="/root/.ssh/id_ed25519" data-focus-key="machine:ssh_key_path" data-sp-form="machineSubpage" data-sp-field="ssh_key_path" />
                  </div>
                `}
              ` : ''}
            </div>
          </div>

          <div class="eng-section" style="margin:0;">
            <div class="eng-section-head">
              <div class="form-section-title"><span class="form-section-num">2</span> 异构加速卡后端与调度授权</div>
            </div>
            <div class="eng-section-body flex-col" style="gap:14px;">
              <div class="field-group">
                <label class="field-label">加速卡后端 (Backend) *</label>
                ${renderChoiceCards({
                  cols: 2,
                  value: f.backend,
                  actionAttr: 'sp-pick',
                  actionPrefix: 'machineSubpage:backend:',
                  options: [
                    { value: 'sm120', title: 'NVIDIA CUDA / Blackwell (sm120)', meta: 'nvidia-smi', desc: '支持 RTX 5090 / H100 / A100 等 CUDA 加速卡' },
                    { value: 'ascend', title: '华为昇腾 Ascend NPU', meta: 'npu-smi', desc: '支持 Ascend 910B / 910C / 950PR 异构算力' },
                    { value: 'sail', title: '平头哥 PPU (SAIL)', meta: 'ppu-smi', desc: '支持 PPU-ZW810E 专用推理加速卡' },
                    { value: 'dcu', title: '海光 DCU', meta: 'hy-smi', desc: '支持海光 DCU BW1000 加速节点' },
                  ],
                })}
              </div>

              <div class="field-group">
                <label class="field-label">授权与调度边界 *</label>
                ${renderChoicePills({
                  value: f.auth_status,
                  actionAttr: 'sp-pick',
                  actionPrefix: 'machineSubpage:auth_status:',
                  options: [
                    { value: 'available', label: '可用（允许探测与容器调度）' },
                    { value: 'readonly', label: '只读（仅允许探测，禁止跑任务）' },
                    { value: 'forbidden', label: '禁止使用（后端物理硬阻断一切连接）' },
                  ],
                })}
              </div>

              <div class="field-group">
                <label class="field-label">硬件配置摘要（探测后自动回填）</label>
                <input class="input-field" type="text" value="${escapeHtml(f.hardware_summary)}" placeholder="例如：8× NVIDIA RTX 5090 (32 GiB/卡)" data-focus-key="machine:hardware_summary" data-sp-form="machineSubpage" data-sp-field="hardware_summary" />
              </div>

              <div class="field-group">
                <label class="field-label">运维约束与备注</label>
                <textarea class="textarea-field" rows="2" placeholder="例如：避开客户业务卡槽、内网挂载约定等" data-focus-key="machine:notes" data-sp-form="machineSubpage" data-sp-field="notes">${escapeHtml(f.notes)}</textarea>
              </div>
            </div>
          </div>
        </div>

        <!-- Right Sticky Safety & Probe Specification Sidebar -->
        <div class="eng-section" style="margin:0;position:sticky;top:16px;">
          <div class="eng-section-head">
            <strong class="text-xs">算力机接入安全与探针契约</strong>
          </div>
          <div class="eng-section-body flex-col" style="gap:12px;font-size:12.5px;">
            <div class="card-l3 flex-col" style="gap:6px;">
              <div class="fw-600 text-xs">1. 算力机零安装与只读探针</div>
              <div class="text-xs text-muted">硬件探测仅在远端执行只读 <code>nvidia-smi / npu-smi / hy-smi</code>、<code>lscpu</code> 与 <code>df -PT</code>，不修改任何系统配置。</div>
            </div>
            <div class="card-l3 flex-col" style="gap:6px;">
              <div class="fw-600 text-xs">2. 禁碰节点硬阻断（Fail-Closed）</div>
              <div class="text-xs text-muted">当授权状态设为「禁止使用」时，后端在应用层硬拦截一切 SSH 连接、目录扫描与容器调度请求。</div>
            </div>
            <div class="card-l3 flex-col" style="gap:6px;">
              <div class="fw-600 text-xs">3. 三级卡槽冲突锁与回环隔离</div>
              <div class="text-xs text-muted">受管沙箱仅绑定目标机 <code>127.0.0.1</code> 回环端口并命名 <code>xforge-sbx-*</code>，启动前实时核验卡槽显存占用（<code>&ge; 4096 MiB</code> 立即阻断保护外部进程）。</div>
            </div>
            ${existing?.last_probe ? kvGrid([
              { key: '最近探测状态', val: existing.last_probe_ok ? '在线正常' : '探测异常' },
              { key: '探测时间', val: fmtDate(existing.last_probe_at), mono: true },
            ], 2) : ''}
          </div>
        </div>
      </div>

      ${renderSubpageFooter({
        primaryHtml: `<button type="button" class="btn btn-primary" data-submit-machine="${isEdit ? escapeHtml(f.editId) : 'new'}">${icon('check', 14)} ${isEdit ? '保存修改' : '确认新增算力机器'}</button>`,
        cancelAttr: 'close-machine-subpage',
      })}
    </div>
  `;
}

export function renderMachines(ctx) {
  if (ctx.ui.machineSubpage) {
    return renderMachineFormSubpage(ctx);
  }

  const f = ctx.ui.machineFilters;
  const tab = ctx.ui.computeTab || 'machines';
  const machines = ctx.data.machines || [];
  const matrix = ctx.data.supportMatrix || [];
  const profiles = ctx.data.profiles || [];

  const filteredMachines = machines.filter((m) => {
    if (f.backend !== 'all' && m.backend !== f.backend) return false;
    if (f.auth !== 'all' && m.auth_status !== f.auth) return false;
    if (f.q) {
      const q = f.q.toLowerCase();
      if (!`${m.name} ${m.ssh_host} ${m.hardware_summary} ${m.notes}`.toLowerCase().includes(q)) return false;
    }
    return true;
  });

  const qm = (ctx.ui.matrixQuery || '').toLowerCase();
  const filteredMatrix = matrix.filter((row) => (
    !qm || `${row.backend} ${row.hardware} ${row.modelTypes.join(' ')} ${row.runner} ${row.precisions.join(' ')}`.toLowerCase().includes(qm)
  ));

  return `
    <div class="page-subnav">
      <div class="pill-tabs" role="tablist">
        <button type="button" class="pill-tab ${tab === 'machines' ? 'active' : ''}" data-compute-tab="machines">算力机器池 <span class="tab-count font-mono">${machines.length}</span></button>
        <button type="button" class="pill-tab ${tab === 'matrix' ? 'active' : ''}" data-compute-tab="matrix">XEngine 支持矩阵 <span class="tab-count font-mono">${matrix.length}</span></button>
        <button type="button" class="pill-tab ${tab === 'profiles' ? 'active' : ''}" data-compute-tab="profiles">Evolith Profiles <span class="tab-count font-mono">${profiles.length}</span></button>
      </div>
      <button type="button" class="btn btn-primary" data-open-machine-form="new">${icon('plus', 14)} 新增算力机器</button>
    </div>

    <div class="page-body">
      ${tab === 'machines' ? `
        <div class="card-l2">
          <div class="panel-layer1">
            <div class="underline-tabs" role="tablist">
              ${[
                ['all', '全部后端', machines.length],
                ['sm120', 'NVIDIA SM120', machines.filter((m) => m.backend === 'sm120').length],
                ['sail', '平头哥 SAIL', machines.filter((m) => m.backend === 'sail').length],
                ['ascend', '华为 Ascend', machines.filter((m) => m.backend === 'ascend').length],
                ['dcu', '海光 DCU', machines.filter((m) => m.backend === 'dcu').length],
              ].map(([val, lbl, cnt]) => `
                <button type="button" class="underline-tab ${f.backend === val ? 'active' : ''}" data-mf-backend="${val}">
                  ${lbl} <span class="tab-count font-mono">${cnt}</span>
                </button>
              `).join('')}
            </div>
            <div class="layer1-summary font-mono">
              <span><strong>${machines.filter((m) => m.auth_status === 'available').length}</strong> 可用</span>
              <span><strong>${machines.filter((m) => m.auth_status === 'forbidden').length}</strong> 禁用</span>
              <span><strong>${machines.filter((m) => m.last_probe_ok === true).length}</strong> 在线</span>
            </div>
          </div>

          <div class="panel-layer2">
            <div class="filter-left flex-wrap" style="gap:8px;">
              <div class="search-box">
                ${icon('search', 15)}
                <input type="search" class="search-input" placeholder="搜索机器名、主机、显卡、备注…" value="${escapeHtml(f.q)}" data-focus-key="machines:search" data-mf-search="1" />
              </div>
              ${renderChoicePills({
                size: 'sm',
                value: f.auth,
                actionAttr: 'mf-auth-pill',
                options: [
                  { value: 'all', label: '全部状态' },
                  { value: 'available', label: '可用' },
                  { value: 'readonly', label: '只读' },
                  { value: 'forbidden', label: '禁止使用' },
                ],
              })}
            </div>
            <div class="filter-right">
              <button type="button" class="icon-btn bordered" title="刷新列表" data-reload-all="1">${icon('refresh', 15)}</button>
            </div>
          </div>

          ${filteredMachines.length === 0 ? emptyState({
            title: machines.length === 0 ? '尚未登记任何算力机器（0）' : '没有匹配的算力机器',
            description: machines.length === 0
              ? '点击右上角「新增算力机器」登记本地或 SSH 异构算力节点。'
              : '当前筛选条件下无匹配结果，可清除筛选条件重试。',
            actionHtml: machines.length === 0
              ? ''
              : `<button type="button" class="btn" data-mf-clear="1">清除筛选条件</button>`,
          }) : `
            <div class="table-scroll" data-scroll-key="machines-table">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>机器名称 / 连接方式</th>
                    <th>后端与硬件配置</th>
                    <th>授权状态</th>
                    <th>最近真实探测</th>
                    <th>备注约束</th>
                    <th class="col-actions">操作</th>
                  </tr>
                </thead>
                <tbody>
                  ${filteredMachines.map((m) => {
                    const probing = ctx.ui.busyKey === `probe:${m.id}`;
                    const gpuCount = m.last_probe?.gpus?.length;
                    const probeCell = m.last_probe_at
                      ? (m.last_probe_ok
                        ? `${statusTag(gpuCount != null ? `在线 · ${gpuCount} 卡` : '探测成功', 'success')}
                           <div class="cell-sub font-mono">${fmtDate(m.last_probe_at)}</div>`
                        : `${statusTag('探测失败', 'error')}
                           <div class="cell-sub truncate" style="max-width:200px;" title="${escapeHtml(m.last_probe?.error || '')}">${escapeHtml(m.last_probe?.error || '连接失败')}</div>`)
                      : `${neutralTag('未探测')}<div class="cell-sub">点击探测获取真实硬件</div>`;
                    const connText = m.connection_mode === 'local'
                      ? '本机直连 (local)'
                      : `${m.ssh_user ? `${m.ssh_user}@` : ''}${m.ssh_host || '未填主机'}:${m.ssh_port}`;
                    return `
                      <tr>
                        <td>
                          <button type="button" class="cell-primary-link font-mono fw-500" data-open-machine-detail="${escapeHtml(m.id)}">${escapeHtml(m.name)}</button>
                          <div class="cell-sub font-mono">${escapeHtml(connText)}</div>
                        </td>
                        <td>
                          <div class="flex-row" style="gap:6px;">
                            ${neutralTag(m.backend)}
                            <span class="text-sm">${escapeHtml(m.hardware_summary || '未填写（探测后自动回填）')}</span>
                          </div>
                        </td>
                        <td>${authBadge(m.auth_status)}</td>
                        <td>${probeCell}</td>
                        <td class="text-xs text-muted" style="max-width:240px;">${escapeHtml(m.notes || '—')}</td>
                        <td class="col-actions">
                          <div class="row-actions">
                            <button type="button" class="btn btn-sm" ${probing || m.auth_status === 'forbidden' ? 'disabled' : ''} data-probe-machine="${escapeHtml(m.id)}">
                              ${probing ? '探测中…' : '探测硬件'}
                            </button>
                            <button type="button" class="btn btn-sm" data-open-machine-form="${escapeHtml(m.id)}">编辑</button>
                            <button type="button" class="btn btn-sm" data-confirm-delete="machine" data-target-id="${escapeHtml(m.id)}" data-target-name="${escapeHtml(m.name)}">删除</button>
                          </div>
                        </td>
                      </tr>
                    `;
                  }).join('')}
                </tbody>
              </table>
            </div>
          `}
        </div>
      ` : tab === 'matrix' ? (() => {
        const xeMeta = (ctx.data.catalogMeta || {}).xengine || {};
        const busyXe = ctx.ui.busyKey === 'catalog:xengine';
        const srcText = xeMeta.status === 'ok'
          ? `本地代码真源：${xeMeta.localPath}${xeMeta.sourceFile ? ` / ${xeMeta.sourceFile}` : ''} · ${fmtDate(xeMeta.detectedAt)}`
          : (xeMeta.message || '尚未检测到本地 XEngine 代码');
        return `
        <div class="card-l2">
          <div class="panel-layer2">
            <div class="filter-left flex-wrap">
              <div class="search-box" style="width:300px;">
                ${icon('search', 15)}
                <input type="search" class="search-input" placeholder="检索 backend、model_type、Runner、精度…" value="${escapeHtml(ctx.ui.matrixQuery || '')}" data-focus-key="machines:matrixSearch" data-matrix-search="1" />
              </div>
              <span class="text-xs text-subtle font-mono truncate" style="max-width:460px;" title="${escapeHtml(srcText)}">${escapeHtml(srcText)}</span>
            </div>
            <div class="filter-right">
              <button type="button" class="btn btn-sm" ${busyXe ? 'disabled' : ''} data-refresh-local-catalog="xengine">${icon('refresh', 13)} ${busyXe ? '检测中…' : '重新检测本地代码'}</button>
            </div>
          </div>
          ${matrix.length === 0 ? emptyState({
            title: '未检测到本地 XEngine 支持矩阵',
            description: xeMeta.message || '请先在「组件与环境」导入本地 XEngine 目录或离线源码包，然后点击重新检测。',
            actionHtml: `<div class="flex-row" style="gap:8px;"><button type="button" class="btn" data-nav="components">前往「组件与环境」</button><button type="button" class="btn" data-refresh-local-catalog="xengine">重新检测</button></div>`,
          }) : `
          <div class="table-scroll" data-scroll-key="machines-matrix">
            <table class="data-table">
              <thead>
                <tr><th>Backend</th><th>硬件目标</th><th>model_type</th><th>StepRunner</th><th>已验证精度</th><th>World / PP</th><th>APC / 投机</th></tr>
              </thead>
              <tbody>
                ${filteredMatrix.map((r) => `
                  <tr>
                    <td>${neutralTag(r.backend)}</td>
                    <td class="text-xs">${escapeHtml(r.hardware)}</td>
                    <td class="font-mono text-xs">${escapeHtml(r.modelTypes.join(', '))}</td>
                    <td class="font-mono text-xs fw-500">${escapeHtml(r.runner)}</td>
                    <td><div class="flex-row flex-wrap" style="gap:4px;">${r.precisions.map((p) => neutralTag(p)).join('')}</div></td>
                    <td class="font-mono text-xs">${escapeHtml(r.world)}</td>
                    <td class="text-xs">${r.apc === 'Yes' ? statusTag('APC', 'success', false) : neutralTag(r.apc)} <span class="font-mono text-subtle">${escapeHtml(r.spec.join('/'))}</span></td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>`}
        </div>
      `;
      })() : (() => {
        const evMeta = (ctx.data.catalogMeta || {}).evolith || {};
        const busyEv = ctx.ui.busyKey === 'catalog:evolith';
        const srcText = evMeta.status === 'ok'
          ? `本地代码真源：${evMeta.localPath} / profiles/*.json · ${fmtDate(evMeta.detectedAt)}`
          : (evMeta.message || '尚未检测到本地 Evolith 代码');
        return `
        <div class="card-l2">
          <div class="panel-layer2">
            <div class="filter-left">
              <span class="text-xs text-subtle font-mono truncate" style="max-width:600px;" title="${escapeHtml(srcText)}">${escapeHtml(srcText)}</span>
            </div>
            <div class="filter-right">
              <button type="button" class="btn btn-sm" ${busyEv ? 'disabled' : ''} data-refresh-local-catalog="evolith">${icon('refresh', 13)} ${busyEv ? '检测中…' : '重新检测本地代码'}</button>
            </div>
          </div>
          ${profiles.length === 0 ? emptyState({
            title: '未检测到本地 Evolith Profiles',
            description: evMeta.message || '请先在「组件与环境」导入本地 Evolith 目录或离线源码包，然后点击重新检测。',
            actionHtml: `<div class="flex-row" style="gap:8px;"><button type="button" class="btn" data-nav="components">前往「组件与环境」</button><button type="button" class="btn" data-refresh-local-catalog="evolith">重新检测</button></div>`,
          }) : `
          <div class="table-scroll" data-scroll-key="machines-profiles">
            <table class="data-table">
              <thead><tr><th>Profile</th><th>硬件</th><th>模型族</th><th>Backend</th><th>Dockerfile</th><th>投机解码</th></tr></thead>
              <tbody>
                ${profiles.map((p) => `
                  <tr>
                    <td><div class="font-mono text-sm fw-500">${escapeHtml(p.name)}</div><div class="cell-sub font-mono">${escapeHtml(p.file)}</div></td>
                    <td class="font-mono text-xs">${escapeHtml(p.hardware || '—')}</td>
                    <td class="font-mono text-xs">${escapeHtml(p.modelFamily || '—')}</td>
                    <td>${neutralTag(p.backend || '—')}</td>
                    <td class="font-mono text-xs text-muted">${escapeHtml(p.dockerfile || '—')}</td>
                    <td class="font-mono text-xs">${escapeHtml(p.specMethod || 'none')}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>`}
        </div>
      `;
      })()}
    </div>
  `;
}
