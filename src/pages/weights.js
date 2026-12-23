// 功能 2 & 3：模型权重管理（增查删改 + 扫描节点目录导入 + 权重关键信息真实获取与 XEngine 预检）
import { icon } from '../components/icons.js';
import {
  emptyState,
  escapeHtml,
  fmtDate,
  neutralTag,
  statusTag,
} from '../components/primitives.js';

export function renderWeights(ctx) {
  const f = ctx.ui.weightFilters;
  const weights = ctx.data.weights;
  const machines = ctx.data.machines;

  const filtered = weights.filter((w) => {
    if (f.status === 'ok' && w.inspect_status !== 'ok') return false;
    if (f.status === 'pending' && w.inspect_status !== 'pending') return false;
    if (f.status === 'error' && w.inspect_status !== 'error') return false;
    if (f.machineId !== 'all' && w.machine_id !== f.machineId) return false;
    if (f.q) {
      const q = f.q.toLowerCase();
      const mt = w.metadata?.modelType || '';
      if (!`${w.name} ${w.path} ${w.machine_name || ''} ${mt}`.toLowerCase().includes(q)) return false;
    }
    return true;
  });

  return `
    <div class="page-subnav">
      <div class="flex-row flex-wrap">
        <span class="text-sm fw-600">模型权重资产与关键信息解析</span>
        ${statusTag(`已解析 ${weights.filter((w) => w.inspect_status === 'ok').length}/${weights.length}`, 'navy', false)}
      </div>
      <div class="flex-row">
        <button type="button" class="btn" data-open-scan-weights="1">${icon('search', 14)} 扫描机器目录导入</button>
        <button type="button" class="btn btn-primary" data-open-weight-form="new">${icon('plus', 14)} 登记模型权重</button>
      </div>
    </div>

    <div class="page-body">
      <div class="card-l2">
        <!-- Layer 1 -->
        <div class="panel-layer1">
          <div class="underline-tabs" role="tablist">
            ${[
              ['all', '全部权重', weights.length],
              ['ok', '已获取关键信息', weights.filter((w) => w.inspect_status === 'ok').length],
              ['pending', '待解析', weights.filter((w) => w.inspect_status === 'pending').length],
              ['error', '解析失败', weights.filter((w) => w.inspect_status === 'error').length],
            ].map(([val, lbl, cnt]) => `
              <button type="button" class="underline-tab ${f.status === val ? 'active' : ''}" data-wf-status="${val}">
                ${lbl} <span class="tab-count">${cnt}</span>
              </button>
            `).join('')}
          </div>
          <div class="layer1-summary">
            <span><strong>${weights.filter((w) => w.metadata?.xengineCompatibility?.matchedOnTargetBackend).length}</strong>XEngine 原生支持</span>
            <span><strong>${weights.filter((w) => w.metadata?.xengineCompatibility?.needsDay0Runner).length}</strong>需 Day-0 Runner</span>
          </div>
        </div>

        <!-- Layer 2 -->
        <div class="panel-layer2">
          <div class="filter-left">
            <div class="search-box">
              ${icon('search', 15)}
              <input type="search" class="search-input" placeholder="搜索权重名称、路径、model_type…" value="${escapeHtml(f.q)}" data-wf-search="1" />
            </div>
            <select class="select-ctrl" data-wf-machine="1" aria-label="按所属机器筛选">
              <option value="all" ${f.machineId === 'all' ? 'selected' : ''}>全部算力机器</option>
              ${machines.map((m) => `<option value="${escapeHtml(m.id)}" ${f.machineId === m.id ? 'selected' : ''}>${escapeHtml(m.name)}</option>`).join('')}
            </select>
          </div>
          <div class="filter-right">
            <button type="button" class="icon-btn bordered" title="刷新列表" data-reload-all="1">${icon('refresh', 15)}</button>
          </div>
        </div>

        ${filtered.length === 0 ? emptyState({
          title: weights.length === 0 ? '尚未登记任何模型权重（0）' : '没有匹配的模型权重记录',
          description: weights.length === 0
            ? '点击「登记模型权重」手动录入路径，或点击「扫描机器目录导入」直接扫描目标机 /data/models 下的权重并自动解析 config.json。'
            : '请调整搜索词或机器筛选条件。',
          actionHtml: `
            <div class="flex-row">
              <button type="button" class="btn btn-primary" data-open-weight-form="new">${icon('plus', 14)} 登记模型权重</button>
              <button type="button" class="btn" data-open-scan-weights="1">${icon('search', 14)} 扫描机器目录</button>
            </div>
          `,
        }) : `
          <div class="table-scroll">
            <table class="data-table">
              <thead>
                <tr>
                  <th>权重名称 / 磁盘路径</th>
                  <th>所属机器</th>
                  <th>架构与精度 (config.json)</th>
                  <th class="col-num">体积 / 分片</th>
                  <th>XEngine 兼容预检</th>
                  <th>解析状态</th>
                  <th class="col-actions">操作</th>
                </tr>
              </thead>
              <tbody>
                ${filtered.map((w) => {
                  const meta = w.metadata;
                  const compat = meta?.xengineCompatibility;
                  const busy = ctx.ui.busyKey === `inspect:${w.id}`;
                  const archCell = meta
                    ? `<div class="flex-row flex-wrap" style="gap:4px;">
                        ${neutralTag(meta.modelType || 'unknown')}
                        ${meta.quantMethod ? neutralTag(meta.quantMethod) : meta.torchDtype ? neutralTag(meta.torchDtype) : ''}
                        ${meta.hasVision ? statusTag('多模态', 'auxiliary', false) : ''}
                       </div>
                       <div class="cell-sub font-mono">L=${meta.numHiddenLayers ?? '—'} · H=${meta.hiddenSize ?? '—'} · Ctx=${meta.maxPositionEmbeddings ?? '—'}${meta.numExperts ? ` · MoE ${meta.numExperts}E` : ''}</div>`
                    : `<span class="text-xs text-subtle">未获取（点击「解析信息」）</span>`;

                  const sizeCell = meta
                    ? `<div>${meta.totalWeightGiB} GiB</div><div class="cell-sub">${meta.shardCount} 片${meta.missingShards?.length ? ` · 缺 ${meta.missingShards.length} 片` : ''}</div>`
                    : '<span class="text-subtle">—</span>';

                  const compatCell = compat
                    ? (compat.matchedOnTargetBackend
                      ? `${statusTag('原生支持', 'success')}<div class="cell-sub font-mono">${escapeHtml(compat.matchedRunners[0] || '')}</div>`
                      : `${statusTag('Day-0 需写 Runner', 'warning')}<div class="cell-sub">≈ 显存需求 ${compat.estimatedMinVramGiB ?? '—'} GiB</div>`)
                    : '<span class="text-subtle">—</span>';

                  const stCell = w.inspect_status === 'ok'
                    ? `${statusTag('已解析', 'success')}<div class="cell-sub font-mono">${fmtDate(w.inspected_at)}</div>`
                    : w.inspect_status === 'error'
                      ? `${statusTag('解析失败', 'error')}<div class="cell-sub truncate" style="max-width:170px;" title="${escapeHtml(w.inspect_error)}">${escapeHtml(w.inspect_error)}</div>`
                      : statusTag('待解析', 'neutral', false);

                  return `
                    <tr>
                      <td>
                        <button type="button" class="cell-primary-link fw-500" data-open-weight-detail="${escapeHtml(w.id)}">${escapeHtml(w.name)}</button>
                        <div class="cell-sub font-mono truncate" style="max-width:260px;" title="${escapeHtml(w.path)}">${escapeHtml(w.path)}</div>
                      </td>
                      <td>
                        <div class="font-mono text-xs fw-500">${escapeHtml(w.machine_name || w.machine_id)}</div>
                        <div class="cell-sub">${neutralTag(w.machine_backend || '—')}</div>
                      </td>
                      <td>${archCell}</td>
                      <td class="col-num">${sizeCell}</td>
                      <td>${compatCell}</td>
                      <td>${stCell}</td>
                      <td class="col-actions">
                        <div class="row-actions">
                          <button type="button" class="btn btn-sm" ${busy ? 'disabled' : ''} data-inspect-weight="${escapeHtml(w.id)}">${busy ? '解析中…' : '获取信息'}</button>
                          <button type="button" class="btn btn-sm" data-open-weight-form="${escapeHtml(w.id)}">编辑</button>
                          <button type="button" class="btn btn-sm" data-confirm-delete="weight" data-target-id="${escapeHtml(w.id)}" data-target-name="${escapeHtml(w.name)}">删除</button>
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
    </div>
  `;
}
