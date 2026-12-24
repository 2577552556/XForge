// 功能 1：算力机器管理（增查删改 + 真实 SSH/本地探测 + 支持矩阵对照）
import { icon } from '../components/icons.js';
import {
  emptyState,
  escapeHtml,
  fmtDate,
  neutralTag,
  statusTag,
} from '../components/primitives.js';

function authBadge(st) {
  if (st === 'available') return statusTag('可用', 'success');
  if (st === 'readonly') return statusTag('只读', 'warning');
  return statusTag('禁止使用', 'error');
}

export function renderMachines(ctx) {
  const f = ctx.ui.machineFilters;
  const tab = ctx.ui.computeTab || 'machines';
  const machines = ctx.data.machines;
  const matrix = ctx.data.supportMatrix;
  const profiles = ctx.data.profiles;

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
        <button type="button" class="pill-tab ${tab === 'machines' ? 'active' : ''}" data-compute-tab="machines">算力机器池 <span class="tab-count">${machines.length}</span></button>
        <button type="button" class="pill-tab ${tab === 'matrix' ? 'active' : ''}" data-compute-tab="matrix">XEngine 支持矩阵 <span class="tab-count">${matrix.length}</span></button>
        <button type="button" class="pill-tab ${tab === 'profiles' ? 'active' : ''}" data-compute-tab="profiles">Evolith Profiles <span class="tab-count">${profiles.length}</span></button>
      </div>
      <button type="button" class="btn btn-primary" data-open-machine-form="new">${icon('plus', 14)} 新增算力机器</button>
    </div>

    <div class="page-body">
      ${tab === 'machines' ? `
        <div class="card-l2">
          <!-- Layer 1: 40px underline backend tabs -->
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
                  ${lbl} <span class="tab-count">${cnt}</span>
                </button>
              `).join('')}
            </div>
            <div class="layer1-summary">
              <span><strong>${machines.filter((m) => m.auth_status === 'available').length}</strong>可用</span>
              <span><strong>${machines.filter((m) => m.auth_status === 'forbidden').length}</strong>禁止使用</span>
              <span><strong>${machines.filter((m) => m.last_probe_ok === true).length}</strong>已探测在线</span>
            </div>
          </div>

          <!-- Layer 2: Unified 32px filter bar -->
          <div class="panel-layer2">
            <div class="filter-left">
              <div class="search-box">
                ${icon('search', 15)}
                <input type="search" class="search-input" placeholder="搜索机器名、主机、显卡、备注…" value="${escapeHtml(f.q)}" data-mf-search="1" />
              </div>
              <select class="select-ctrl" data-mf-auth="1" aria-label="按授权状态筛选">
                <option value="all" ${f.auth === 'all' ? 'selected' : ''}>全部授权状态</option>
                <option value="available" ${f.auth === 'available' ? 'selected' : ''}>仅看可用</option>
                <option value="readonly" ${f.auth === 'readonly' ? 'selected' : ''}>只读</option>
                <option value="forbidden" ${f.auth === 'forbidden' ? 'selected' : ''}>禁止使用</option>
              </select>
            </div>
            <div class="filter-right">
              <button type="button" class="icon-btn bordered" title="刷新列表" data-reload-all="1">${icon('refresh', 15)}</button>
            </div>
          </div>

          ${filteredMachines.length === 0 ? emptyState({
            title: '没有匹配的算力机器',
            description: '请调整筛选条件，或点击右上角「新增算力机器」登记本地/SSH 算力节点。',
            actionHtml: `<button type="button" class="btn btn-primary" data-open-machine-form="new">${icon('plus', 14)} 新增算力机器</button>`,
          }) : `
            <div class="table-scroll">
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
                        <td class="text-xs text-muted" style="max-width:260px;">${escapeHtml(m.notes || '—')}</td>
                        <td class="col-actions">
                          <div class="row-actions">
                            <button type="button" class="btn btn-sm" ${probing || m.auth_status === 'forbidden' ? 'disabled' : ''} data-probe-machine="${escapeHtml(m.id)}" title="${m.auth_status === 'forbidden' ? '禁止使用的机器不可探测' : '执行真实 SSH/本地只读硬件探测'}">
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
          ? `本地检测：${xeMeta.localPath}${xeMeta.sourceFile ? ` / ${xeMeta.sourceFile}` : ''} · ${fmtDate(xeMeta.detectedAt)}`
          : (xeMeta.message || '尚未检测到本地 XEngine 代码');
        return `
        <div class="card-l2">
          <div class="panel-layer2">
            <div class="filter-left flex-wrap">
              <div class="search-box" style="width:300px;">
                ${icon('search', 15)}
                <input type="search" class="search-input" placeholder="检索 backend、model_type、Runner、精度…" value="${escapeHtml(ctx.ui.matrixQuery || '')}" data-matrix-search="1" />
              </div>
              <span class="text-xs text-subtle font-mono truncate" style="max-width:460px;" title="${escapeHtml(srcText)}">${escapeHtml(srcText)}</span>
            </div>
            <div class="filter-right">
              <button type="button" class="btn btn-sm" ${busyXe ? 'disabled' : ''} data-refresh-local-catalog="xengine">${icon('refresh', 13)} ${busyXe ? '检测中…' : '重新检测本地代码'}</button>
            </div>
          </div>
          ${matrix.length === 0 ? emptyState({
            title: '未检测到本地 XEngine 支持矩阵',
            description: xeMeta.message || '请先在「组件与环境」登记本地 XEngine 目录或上传离线源码包，然后点击重新检测。',
            actionHtml: `<div class="flex-row"><button type="button" class="btn btn-primary" data-nav="components">前往「组件与环境」导入本地代码</button><button type="button" class="btn" data-refresh-local-catalog="xengine">重新检测</button></div>`,
          }) : `
          <div class="table-scroll">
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
          ? `本地检测：${evMeta.localPath} / profiles/*.json · ${fmtDate(evMeta.detectedAt)}`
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
            description: evMeta.message || '请先在「组件与环境」登记本地 Evolith 目录或上传离线源码包，然后点击重新检测。',
            actionHtml: `<div class="flex-row"><button type="button" class="btn btn-primary" data-nav="components">前往「组件与环境」导入本地代码</button><button type="button" class="btn" data-refresh-local-catalog="evolith">重新检测</button></div>`,
          }) : `
          <div class="table-scroll">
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
