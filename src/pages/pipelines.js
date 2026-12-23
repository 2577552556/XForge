// Page 2: 任务流水线 — Honest Empty State for Live Runs + Real Evolith Profiles & Local Drafts
import { icon } from '../components/icons.js';
import {
  alertBanner,
  emptyState,
  escapeHtml,
  neutralTag,
  statusTag,
} from '../components/primitives.js';

export function renderPipelines(ctx) {
  const f = ctx.ui.pipelineFilters;
  const drafts = ctx.user.draftTasks;
  const profiles = ctx.real.profiles;

  const filteredProfiles = profiles.filter((p) => {
    if (f.backend !== 'all' && p.backend !== f.backend) return false;
    if (f.q) {
      const q = f.q.toLowerCase();
      if (!`${p.name} ${p.hardware} ${p.modelFamily} ${p.backend} ${p.file}`.toLowerCase().includes(q)) return false;
    }
    return true;
  });

  const countByBackend = (b) => profiles.filter((p) => (b === 'all' ? true : p.backend === b)).length;

  return `
    <div class="page-subnav">
      <div class="pill-tabs" role="tablist">
        <button type="button" class="pill-tab ${f.pill === 'runs' ? 'active' : ''}" data-pf-pill="runs">
          运行中与本地草稿 <span class="tab-count">${drafts.length}</span>
        </button>
        <button type="button" class="pill-tab ${f.pill === 'profiles' ? 'active' : ''}" data-pf-pill="profiles">
          真实 Evolith Profile 模板 <span class="tab-count">${profiles.length}</span>
        </button>
      </div>
      <button type="button" class="btn btn-primary" data-open-new-task="1">${icon('plus', 14)} 新建任务草稿与预检</button>
    </div>

    <div class="page-body">
      ${f.pill === 'runs' ? `
        ${alertBanner({
          tone: 'info',
          title: '未接入远端调度执行后端（当前无虚假运行中任务）',
          fact: 'XForge 当前为前端控制面草稿，尚未连接 SSH / Celery / Temporal 执行器，因此不展示任何模拟运行中的流水线。',
          actionText: '点击右上角「新建任务草稿与预检」可依据真实 XEngine 支持矩阵生成离线预检命令并保存本地草稿。',
        })}

        <div class="card-l2">
          ${drafts.length === 0 ? emptyState({
            title: '当前没有运行中的流水线任务（0）',
            description: '接入 Evolith / Evalith 后端执行器后，此处将实时展示远程冷容器验证与演化进度；现在您也可以先对照真实支持矩阵创建任务草稿。',
            actionHtml: `
              <div class="flex-row">
                <button type="button" class="btn btn-primary" data-open-new-task="1">${icon('plus', 14)} 新建任务草稿</button>
                <button type="button" class="btn" data-pf-pill="profiles">浏览真实 Evolith Profiles (${profiles.length})</button>
              </div>
            `,
          }) : `
            <div class="table-scroll">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>草稿 ID / 模型类型</th>
                    <th>目标服务器与后端</th>
                    <th>精度 / 并行</th>
                    <th>矩阵预检结论</th>
                    <th>状态</th>
                    <th class="col-actions">操作</th>
                  </tr>
                </thead>
                <tbody>
                  ${drafts.map((d) => `
                    <tr>
                      <td>
                        <div class="font-mono fw-500">${escapeHtml(d.id)}</div>
                        <div class="cell-sub font-mono">${escapeHtml(d.modelType)} · ${escapeHtml(d.modelPath || '未填路径')}</div>
                      </td>
                      <td>
                        <div>${escapeHtml(d.deviceId || '—')}</div>
                        <div class="cell-sub">${neutralTag(d.backend)}</div>
                      </td>
                      <td class="font-mono text-xs">${escapeHtml(d.precision)} · TP=${escapeHtml(d.worldSize)}</td>
                      <td>${d.matchedRunner ? statusTag(`匹配 ${d.matchedRunner}`, 'success') : statusTag('未覆盖 · Day-0 支线', 'warning')}</td>
                      <td>${statusTag('本地草稿 · 未派发', 'neutral', false)}</td>
                      <td class="col-actions">
                        <div class="row-actions">
                          <button type="button" class="btn btn-sm" data-copy="${escapeHtml(d.preflightCmd)}">${icon('copy', 13)} 复制预检命令</button>
                          <button type="button" class="btn btn-sm" data-delete-draft="${escapeHtml(d.id)}">删除</button>
                        </div>
                      </td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          `}
        </div>
      ` : `
        <div class="card-l2">
          <div class="panel-layer1">
            <div class="underline-tabs" role="tablist">
              ${[
                ['all', '全部后端'],
                ['sm120', 'sm120'],
                ['sail', 'sail'],
                ['ascend', 'ascend'],
                ['dcu', 'dcu'],
              ].map(([val, lbl]) => `
                <button type="button" class="underline-tab ${f.backend === val ? 'active' : ''}" data-pf-backend="${val}">
                  ${lbl} <span class="tab-count">${countByBackend(val)}</span>
                </button>
              `).join('')}
            </div>
            <div class="layer1-summary">
              <span><strong>${profiles.length}</strong>真实 Profile（来源：evolith/profiles/*.json）</span>
            </div>
          </div>

          <div class="panel-layer2">
            <div class="filter-left">
              <div class="search-box">
                ${icon('search', 15)}
                <input type="search" class="search-input" placeholder="搜索 Profile 名、硬件、模型族…" value="${escapeHtml(f.q)}" data-pf-search="1" />
              </div>
            </div>
          </div>

          ${filteredProfiles.length === 0 ? emptyState({
            title: '没有匹配的真实 Evolith Profile',
            description: '请清除搜索条件后查看全部真实档案。',
            actionHtml: `<button type="button" class="btn" data-pf-clear-all="1">清除筛选</button>`,
          }) : `
            <div class="table-scroll">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>Profile 名称 / 源文件</th>
                    <th>引擎 / Backend</th>
                    <th>硬件目标</th>
                    <th>模型族</th>
                    <th>投机解码</th>
                    <th>Dockerfile</th>
                  </tr>
                </thead>
                <tbody>
                  ${filteredProfiles.map((p) => `
                    <tr>
                      <td>
                        <div class="font-mono fw-500 text-sm">${escapeHtml(p.name)}</div>
                        <div class="cell-sub font-mono">${escapeHtml(p.file)}</div>
                      </td>
                      <td>${neutralTag(p.engine || '—')} ${neutralTag(p.backend || '—')}</td>
                      <td class="font-mono text-xs">${escapeHtml(p.hardware || '—')}</td>
                      <td class="font-mono text-xs">${escapeHtml(p.modelFamily || '—')}</td>
                      <td class="font-mono text-xs">${escapeHtml(p.specMethod || 'none')}${p.specTokens ? ` (K=${p.specTokens})` : ''}</td>
                      <td class="font-mono text-xs text-muted">${escapeHtml(p.dockerfile || '—')}</td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          `}
        </div>
      `}
    </div>
  `;
}
