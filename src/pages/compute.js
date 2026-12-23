// Page 7: 算力与矩阵 (Heterogeneous GPU Slot Pool + Authoritative XEngine Support Matrix)
import { icon } from '../components/icons.js';
import {
  backendLabel,
  escapeHtml,
  neutralTag,
  statusTag,
} from '../components/primitives.js';

export function renderCompute(ctx) {
  const tab = ctx.ui.computeTab || 'nodes';
  const q = (ctx.ui.matrixQuery || '').toLowerCase();
  const matrixRows = ctx.state.supportMatrix.filter((row) => {
    if (!q) return true;
    return `${row.backend} ${row.hardware} ${row.modelTypes.join(' ')} ${row.runner} ${row.precisions.join(' ')}`.toLowerCase().includes(q);
  });

  const totalCards = ctx.state.nodes.reduce((s, n) => s + n.totalCards, 0);
  const freeCards = ctx.state.nodes.reduce((s, n) => s + n.freeCards, 0);

  return `
    <div class="page-subnav">
      <div class="pill-tabs" role="tablist">
        <button type="button" class="pill-tab ${tab === 'nodes' ? 'active' : ''}" data-compute-tab="nodes">异构算力节点与卡槽 <span class="tab-count">${ctx.state.nodes.length}</span></button>
        <button type="button" class="pill-tab ${tab === 'matrix' ? 'active' : ''}" data-compute-tab="matrix">XEngine 支持矩阵 <span class="tab-count">${ctx.state.supportMatrix.length}</span></button>
      </div>
      <button type="button" class="btn btn-primary" data-open-new-task="1">${icon('plus', 14)} 占用空闲卡发起任务</button>
    </div>

    <div class="page-body">
      ${tab === 'nodes' ? `
        <div class="grid-kpi-4">
          <div class="kpi-card"><div class="kpi-label">纳管验证节点</div><div class="kpi-value">${ctx.state.nodes.length}</div><div class="kpi-meta">覆盖 4 类异构加速芯片</div></div>
          <div class="kpi-card"><div class="kpi-label">总计加速卡槽</div><div class="kpi-value">${totalCards}</div><div class="kpi-meta">SSH 免密托管 + 独占锁防冲突</div></div>
          <div class="kpi-card"><div class="kpi-label">当前空闲可用卡</div><div class="kpi-value" style="color:var(--c-success-ink);">${freeCards}</div><div class="kpi-meta">可直接用于冷容器 AB/BA 与沙箱</div></div>
          <div class="kpi-card"><div class="kpi-label">运行中独占任务</div><div class="kpi-value">${totalCards - freeCards}</div><div class="kpi-meta">自动隔离防显存互相干扰</div></div>
        </div>

        <div class="flex-col" style="gap:14px;">
          ${ctx.state.nodes.map((n) => `
            <div class="card-l2-padded flex-col" style="gap:12px;">
              <div class="flex-between flex-wrap">
                <div class="flex-row flex-wrap">
                  <span class="dot-d2 ${n.freeCards > 0 ? 'dot-success' : 'dot-warning'}"></span>
                  <span class="fw-600 font-mono">${escapeHtml(n.name)}</span>
                  ${neutralTag(n.gpuModel)}
                  ${neutralTag(backendLabel(n.backend))}
                  ${statusTag(`空闲 ${n.freeCards}/${n.totalCards} 卡`, n.freeCards > 0 ? 'success' : 'warning', false)}
                </div>
                <span class="text-xs text-subtle font-mono">${escapeHtml(n.sshHost)} · ${escapeHtml(n.driver)}</span>
              </div>

              <div class="gpu-slots-grid">
                ${n.slots.map((slot) => `
                  <div class="gpu-slot is-${slot.state}" title="Card #${slot.idx} · ${escapeHtml(slot.task)} · 显存 ${slot.vramPct}% · ${slot.temp}°C">
                    <div class="font-mono text-xs fw-600">GPU ${slot.idx}</div>
                    <div class="font-mono text-xs" style="margin-top:2px;">${slot.vramPct}% · ${slot.temp}°C</div>
                    <div class="text-xs text-subtle truncate" style="margin-top:2px;">${slot.state === 'idle' ? '空闲' : escapeHtml(slot.task)}</div>
                  </div>
                `).join('')}
              </div>
            </div>
          `).join('')}
        </div>
      ` : `
        <div class="card-l2">
          <div class="panel-layer2">
            <div class="filter-left">
              <div class="search-box" style="width:300px;">
                ${icon('search', 15)}
                <input type="search" class="search-input" placeholder="检索 backend、model_type、Runner、精度…" value="${escapeHtml(ctx.ui.matrixQuery || '')}" data-matrix-search="1" />
              </div>
            </div>
            <div class="filter-right">
              <span class="text-xs text-subtle font-mono">单一事实源：worker/xengine_worker/capabilities.py (requires_vllm=False)</span>
            </div>
          </div>
          <div class="table-scroll">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Backend</th>
                  <th>硬件目标</th>
                  <th>model_type (config.json)</th>
                  <th>XEngine StepRunner</th>
                  <th>已验证精度</th>
                  <th>World / PP</th>
                  <th>APC / 投机解码</th>
                  <th>多模态</th>
                </tr>
              </thead>
              <tbody>
                ${matrixRows.map((m) => `
                  <tr>
                    <td>${neutralTag(m.backend)}</td>
                    <td class="text-sm">${escapeHtml(m.hardware)}</td>
                    <td class="font-mono text-xs">${m.modelTypes.map((t) => `<code>${escapeHtml(t)}</code>`).join(', ')}</td>
                    <td class="font-mono text-xs fw-500">${escapeHtml(m.runner)}</td>
                    <td>${m.precisions.map((p) => neutralTag(p)).join(' ')}</td>
                    <td class="font-mono text-xs">${escapeHtml(m.world)}</td>
                    <td class="text-xs">${m.apc ? statusTag('APC', 'success', false) : neutralTag('无 APC')} <span class="font-mono text-subtle">${escapeHtml(m.spec.join('/'))}</span></td>
                    <td class="text-xs text-muted">${escapeHtml(m.multimodal)}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      `}
    </div>
  `;
}
