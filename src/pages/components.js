// 组件与环境版本管理（XEngine / Evolith / Evalith 版本 + 基础运行镜像 CRUD）
import { icon } from '../components/icons.js';
import {
  emptyState,
  escapeHtml,
  fmtDate,
  neutralTag,
  statusTag,
} from '../components/primitives.js';

const COMP_META = {
  xengine: { title: 'XEngine 引擎版本', desc: '被测与被优化的目标推理引擎仓库、分支或 Tag（启动任务时自动锁定精确 SHA）' },
  evolith: { title: 'Evolith 优化器版本', desc: '演化控制器、硬件微架构先验与 Proposer 策略仓库版本' },
  evalith: { title: 'Evalith 裁判版本', desc: '独立 HTTP 门控、探针与 ReceiptV1 评测标准版本（保障同口径对比）' },
};

const ROLE_LABELS = {
  xengine_runtime: 'XEngine 运行镜像',
  vllm_base: 'vLLM 基础环境',
  vendor_base: '厂商基础镜像',
};

export function renderComponents(ctx) {
  const tab = ctx.ui.compTab || 'xengine';
  const versions = ctx.data.componentVersions || [];
  const images = ctx.data.baseImages || [];
  const machines = ctx.data.machines.filter((m) => m.auth_status !== 'forbidden');
  const checkMachineId = ctx.ui.imgCheckMachineId || machines[0]?.id || '';
  const imgCheckMap = ctx.ui.imgCheckResults || {};

  const isImgTab = tab === 'images';
  const compList = isImgTab ? [] : versions.filter((v) => v.component === tab);

  return `
    <div class="page-subnav">
      <div class="pill-tabs" role="tablist">
        <button type="button" class="pill-tab ${tab === 'xengine' ? 'active' : ''}" data-comp-tab="xengine">XEngine 版本 <span class="tab-count">${versions.filter((v) => v.component === 'xengine').length}</span></button>
        <button type="button" class="pill-tab ${tab === 'evolith' ? 'active' : ''}" data-comp-tab="evolith">Evolith 版本 <span class="tab-count">${versions.filter((v) => v.component === 'evolith').length}</span></button>
        <button type="button" class="pill-tab ${tab === 'evalith' ? 'active' : ''}" data-comp-tab="evalith">Evalith 版本 <span class="tab-count">${versions.filter((v) => v.component === 'evalith').length}</span></button>
        <button type="button" class="pill-tab ${tab === 'images' ? 'active' : ''}" data-comp-tab="images">基础运行镜像 <span class="tab-count">${images.length}</span></button>
      </div>
      <div class="flex-row">
        ${isImgTab
          ? `<button type="button" class="btn btn-primary" data-open-image-form="new">${icon('plus', 14)} 新增基础镜像</button>`
          : `<button type="button" class="btn btn-primary" data-open-comp-form="new" data-comp-kind="${tab}">${icon('plus', 14)} 新增 ${tab.toUpperCase()} 版本</button>`}
      </div>
    </div>

    <div class="page-body">
      ${!isImgTab ? `
        <div class="card-l2">
          <div class="card-header">
            <div>
              <h2 class="card-title">${escapeHtml(COMP_META[tab].title)}</h2>
              <p class="card-subtitle">${escapeHtml(COMP_META[tab].desc)}</p>
            </div>
            <span class="text-xs text-subtle">标记「默认」的版本将在新建任务时自动带出</span>
          </div>
          ${compList.length === 0 ? emptyState({
            title: `尚未配置 ${tab.toUpperCase()} 版本`,
            description: '点击右上角新增 Git 仓库分支、Tag 或固定 Commit SHA。',
            actionHtml: `<button type="button" class="btn btn-primary" data-open-comp-form="new" data-comp-kind="${tab}">新增版本</button>`,
          }) : `
            <div class="table-scroll">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>版本别名 / 仓库地址</th>
                    <th>Git Ref</th>
                    <th>最近解析 Commit SHA</th>
                    <th>默认版本</th>
                    <th>备注</th>
                    <th class="col-actions">操作</th>
                  </tr>
                </thead>
                <tbody>
                  ${compList.map((v) => {
                    const busy = ctx.ui.busyKey === `resolve:${v.id}`;
                    return `
                      <tr>
                        <td>
                          <div class="fw-500 flex-row" style="gap:6px;">
                            <span>${escapeHtml(v.name)}</span>
                            ${v.is_default ? statusTag('默认', 'navy', false) : ''}
                          </div>
                          <div class="cell-sub font-mono truncate" style="max-width:300px;" title="${escapeHtml(v.repo_url)}">${escapeHtml(v.repo_url)}</div>
                        </td>
                        <td class="font-mono text-xs">${neutralTag(v.git_ref)}</td>
                        <td class="font-mono text-xs">
                          ${v.resolved_sha
                            ? `<span title="${escapeHtml(v.resolved_sha)}">${escapeHtml(v.resolved_sha.slice(0, 12))}</span><div class="cell-sub">${fmtDate(v.resolved_at)}</div>`
                            : `<span class="text-subtle">未解析（点击右侧解析）</span>`}
                        </td>
                        <td>
                          <button type="button" class="switch-track" role="switch" aria-checked="${v.is_default}" data-set-default-comp="${escapeHtml(v.id)}" title="设为新建任务默认版本">
                            <span class="switch-thumb"></span>
                          </button>
                        </td>
                        <td class="text-xs text-muted" style="max-width:240px;">${escapeHtml(v.notes || '—')}</td>
                        <td class="col-actions">
                          <div class="row-actions">
                            <button type="button" class="btn btn-sm" ${busy ? 'disabled' : ''} data-resolve-comp="${escapeHtml(v.id)}">${busy ? '解析中…' : '解析 SHA'}</button>
                            <button type="button" class="btn btn-sm" data-open-comp-form="${escapeHtml(v.id)}" data-comp-kind="${v.component}">编辑</button>
                            <button type="button" class="btn btn-sm" data-confirm-delete="component" data-target-id="${escapeHtml(v.id)}" data-target-name="${escapeHtml(v.name)}">删除</button>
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
      ` : `
        <div class="card-l2">
          <div class="panel-layer2">
            <div class="filter-left">
              <span class="text-xs text-subtle">在目标机检查镜像是否存在：</span>
              <select class="select-ctrl" data-img-check-machine="1" aria-label="选择检查机器">
                ${machines.map((m) => `<option value="${escapeHtml(m.id)}" ${m.id === checkMachineId ? 'selected' : ''}>${escapeHtml(m.name)} (${escapeHtml(m.backend)})</option>`).join('')}
              </select>
              <button type="button" class="btn btn-sm" ${ctx.ui.busyKey === 'check-imgs' || !checkMachineId ? 'disabled' : ''} data-exec-check-images="1">
                ${icon('shieldCheck', 13)} ${ctx.ui.busyKey === 'check-imgs' ? '检查中…' : '检测节点就绪态'}
              </button>
            </div>
            <div class="filter-right">
              <span class="text-xs text-subtle">共 ${images.length} 个基础镜像</span>
            </div>
          </div>

          ${images.length === 0 ? emptyState({
            title: '尚未登记基础运行镜像',
            description: '登记 XEngine 运行镜像或 vLLM 基础环境镜像坐标，新建任务时可直接下拉选用。',
            actionHtml: `<button type="button" class="btn btn-primary" data-open-image-form="new">新增基础镜像</button>`,
          }) : `
            <div class="table-scroll">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>名称 / 镜像坐标</th>
                    <th>后端 / 类型</th>
                    <th>默认</th>
                    <th>节点本地状态</th>
                    <th>备注</th>
                    <th class="col-actions">操作</th>
                  </tr>
                </thead>
                <tbody>
                  ${images.map((img) => {
                    const chk = imgCheckMap[img.image_uri];
                    const nodeStatus = chk
                      ? (chk.exists ? statusTag(`已就绪 (${chk.size})`, 'success') : statusTag('节点未拉取', 'warning'))
                      : neutralTag('未检测');
                    return `
                      <tr>
                        <td>
                          <div class="fw-500 flex-row" style="gap:6px;">
                            <span>${escapeHtml(img.name)}</span>
                            ${img.is_default ? statusTag('默认', 'navy', false) : ''}
                          </div>
                          <div class="cell-sub font-mono truncate" style="max-width:360px;" title="${escapeHtml(img.image_uri)}">${escapeHtml(img.image_uri)}</div>
                        </td>
                        <td>
                          <div class="flex-row flex-wrap" style="gap:4px;">
                            ${neutralTag(img.backend)}
                            ${neutralTag(ROLE_LABELS[img.image_role] || img.image_role)}
                          </div>
                        </td>
                        <td>
                          <button type="button" class="switch-track" role="switch" aria-checked="${img.is_default}" data-set-default-img="${escapeHtml(img.id)}">
                            <span class="switch-thumb"></span>
                          </button>
                        </td>
                        <td>${nodeStatus}</td>
                        <td class="text-xs text-muted" style="max-width:220px;">${escapeHtml(img.notes || '—')}</td>
                        <td class="col-actions">
                          <div class="row-actions">
                            <button type="button" class="btn btn-sm" data-open-image-form="${escapeHtml(img.id)}">编辑</button>
                            <button type="button" class="btn btn-sm" data-confirm-delete="image" data-target-id="${escapeHtml(img.id)}" data-target-name="${escapeHtml(img.name)}">删除</button>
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
      `}
    </div>
  `;
}
