// Page 7: 算力与矩阵 — Real Registered Devices (devices/README.md) + Real XEngine Support Matrix + Profiles
import { icon } from '../components/icons.js';
import {
  alertBanner,
  escapeHtml,
  neutralTag,
  statusTag,
} from '../components/primitives.js';

export function renderCompute(ctx) {
  const tab = ctx.ui.computeTab || 'nodes';
  const q = (ctx.ui.matrixQuery || '').toLowerCase();
  const devices = ctx.real.devices;
  const profiles = ctx.real.profiles;
  const matrixRows = ctx.real.supportMatrix.filter((row) => {
    if (!q) return true;
    return `${row.backend} ${row.hardware} ${row.modelTypes.join(' ')} ${row.runner} ${row.precisions.join(' ')} ${row.evidence}`.toLowerCase().includes(q);
  });

  return `
    <div class="page-subnav">
      <div class="pill-tabs" role="tablist">
        <button type="button" class="pill-tab ${tab === 'nodes' ? 'active' : ''}" data-compute-tab="nodes">已注册服务器 <span class="tab-count">${devices.length}</span></button>
        <button type="button" class="pill-tab ${tab === 'matrix' ? 'active' : ''}" data-compute-tab="matrix">XEngine 支持矩阵 <span class="tab-count">${ctx.real.supportMatrix.length}</span></button>
        <button type="button" class="pill-tab ${tab === 'profiles' ? 'active' : ''}" data-compute-tab="profiles">Evolith Profiles <span class="tab-count">${profiles.length}</span></button>
      </div>
      <button type="button" class="btn btn-primary" data-open-new-task="1">${icon('plus', 14)} 矩阵预检与任务草稿</button>
    </div>

    <div class="page-body">
      ${tab === 'nodes' ? `
        ${alertBanner({
          tone: 'warning',
          title: '服务器资产来源与遥测边界（严禁伪造实时 GPU 数据）',
          fact: `当前展示的 ${devices.length} 台服务器档案全部提取自 devices/README.md；未接入 SSH 实时采集，因此不显示任何模拟温度、显存占比或虚假占用卡槽。`,
          actionText: '注意：bodesi-101 明确标记为「无使用授权（禁止使用）」，新建任务向导已默认禁用该节点。',
        })}

        <div class="card-l2">
          <div class="table-scroll">
            <table class="data-table">
              <thead>
                <tr>
                  <th>服务器名称</th>
                  <th>硬件配置</th>
                  <th>授权状态</th>
                  <th>关键约束与备注</th>
                  <th>实时卡槽遥测</th>
                  <th>档案源文件</th>
                </tr>
              </thead>
              <tbody>
                ${devices.map((dev) => `
                  <tr>
                    <td class="font-mono fw-600">${escapeHtml(dev.name)}</td>
                    <td class="text-sm">${escapeHtml(dev.hardware)}</td>
                    <td>${dev.allowed ? statusTag(dev.authStatus, 'success') : statusTag(dev.authStatus, 'error')}</td>
                    <td class="text-xs text-muted" style="max-width:340px;">${escapeHtml(dev.notes)}</td>
                    <td>${neutralTag('未接入实时采集')}</td>
                    <td class="font-mono text-xs text-subtle">${escapeHtml(dev.sourceFile)}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      ` : tab === 'matrix' ? `
        <div class="card-l2">
          <div class="panel-layer2">
            <div class="filter-left">
              <div class="search-box" style="width:320px;">
                ${icon('search', 15)}
                <input type="search" class="search-input" placeholder="检索 backend、model_type、Runner、精度…" value="${escapeHtml(ctx.ui.matrixQuery || '')}" data-matrix-search="1" />
              </div>
            </div>
            <div class="filter-right">
              <span class="text-xs text-subtle font-mono">来源：XEngine/docs/guides/support-matrix.md（${matrixRows.length}/${ctx.real.supportMatrix.length}）</span>
            </div>
          </div>
          <div class="table-scroll">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Backend</th>
                  <th>硬件目标</th>
                  <th>model_type</th>
                  <th>StepRunner</th>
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
                    <td class="text-xs">${escapeHtml(m.hardware)}</td>
                    <td class="font-mono text-xs">${m.modelTypes.map((t) => escapeHtml(t)).join(', ')}</td>
                    <td class="font-mono text-xs fw-500">${escapeHtml(m.runner)}</td>
                    <td><div class="flex-row flex-wrap" style="gap:4px;">${m.precisions.map((p) => neutralTag(p)).join('')}</div></td>
                    <td class="font-mono text-xs">${escapeHtml(m.world)}</td>
                    <td class="text-xs">${m.apc === 'Yes' ? statusTag('APC', 'success', false) : neutralTag(m.apc)} <span class="font-mono text-subtle">${escapeHtml(m.spec.join('/'))}</span></td>
                    <td class="text-xs text-muted">${escapeHtml(m.multimodal)}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      ` : `
        <div class="card-l2">
          <div class="card-header">
            <div>
              <h2 class="card-title">Evolith 真实配置档案（${profiles.length} 份）</h2>
              <p class="card-subtitle">直接解析自 evolith/profiles/*.json</p>
            </div>
          </div>
          <div class="table-scroll">
            <table class="data-table">
              <thead>
                <tr><th>Profile 名称</th><th>硬件</th><th>模型族</th><th>Backend</th><th>Dockerfile</th><th>投机解码</th></tr>
              </thead>
              <tbody>
                ${profiles.map((p) => `
                  <tr>
                    <td>
                      <div class="font-mono text-sm fw-500">${escapeHtml(p.name)}</div>
                      <div class="cell-sub font-mono">${escapeHtml(p.file)}</div>
                    </td>
                    <td class="font-mono text-xs">${escapeHtml(p.hardware || '—')}</td>
                    <td class="font-mono text-xs">${escapeHtml(p.modelFamily || '—')}</td>
                    <td>${neutralTag(p.backend || '—')}</td>
                    <td class="font-mono text-xs text-muted">${escapeHtml(p.dockerfile || '—')}</td>
                    <td class="font-mono text-xs">${escapeHtml(p.specMethod || 'none')}${p.specTokens ? ` (K=${p.specTokens})` : ''}</td>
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
