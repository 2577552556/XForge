// 模型权重管理 (#weights) — 消除重复标题横幅 + 全宽登记/编辑子界面 + 全宽目录扫描导入子界面
// 全量可视化列举选择、单视口唯一 .btn-primary、零裸色
import { icon } from '../components/icons.js';
import {
  emptyState,
  escapeHtml,
  fmtDate,
  kvGrid,
  neutralTag,
  renderAdaptivePills,
  renderChoicePills,
  renderSubpageFooter,
  renderSubpageHeader,
  statusTag,
} from '../components/primitives.js';

export function initWeightForm(ctx, id = 'new') {
  const existing = id && id !== 'new' ? (ctx.data.weights || []).find((x) => x.id === id) : null;
  const machines = ctx.data.machines || [];
  if (existing) {
    return {
      mode: 'form',
      editId: existing.id,
      name: existing.name || '',
      machine_id: existing.machine_id || '',
      path: existing.path || '',
      source: existing.source || 'local',
      notes: existing.notes || '',
      auto_inspect: false,
    };
  }
  const defM = machines.find((m) => m.auth_status !== 'forbidden') || machines[0];
  return {
    mode: 'form',
    editId: 'new',
    name: '',
    machine_id: defM?.id || '',
    path: '',
    source: 'local',
    notes: '',
    auto_inspect: true,
  };
}

export function initWeightScanForm(ctx) {
  const machines = (ctx.data.machines || []).filter((m) => m.auth_status !== 'forbidden');
  return {
    mode: 'scan',
    machine_id: machines[0]?.id || '',
    base_dir: '/data/models',
    scanResult: null,
  };
}

function renderWeightFormSubpage(ctx, f) {
  const isEdit = f.editId && f.editId !== 'new';
  const machines = ctx.data.machines || [];
  const existing = isEdit ? (ctx.data.weights || []).find((w) => w.id === f.editId) : null;
  const machineOpts = machines.map((m) => ({
    value: m.id,
    label: `${m.name} (${m.backend})`,
    sub: m.connection_mode === 'local' ? 'local' : (m.ssh_host || 'ssh'),
    disabled: m.auth_status === 'forbidden',
  }));

  return `
    <div class="page-body">
      ${renderSubpageHeader({
        backLabel: '返回模型权重',
        backAttr: 'close-weight-subpage',
        title: isEdit ? `编辑模型权重 · ${f.name || f.editId}` : '登记模型权重',
      })}

      <div style="display:grid;grid-template-columns:minmax(0,1.9fr) minmax(300px,1fr);gap:18px;align-items:start;">
        <div class="eng-section" style="margin:0;">
          <div class="eng-section-head">
            <div class="form-section-title"><span class="form-section-num">1</span> 权重位置与归属算力机器</div>
          </div>
          <div class="eng-section-body flex-col" style="gap:14px;">
            <div class="field-group">
              <label class="field-label">权重展示名称 *</label>
              <input class="input-field" type="text" value="${escapeHtml(f.name)}" placeholder="例如：MiMo-V2.6-Distill-Qwen-9B" data-focus-key="weight:name" data-sp-form="weightSubpage" data-sp-field="name" />
            </div>

            <div class="field-group">
              <label class="field-label">所属算力机器 *</label>
              ${renderAdaptivePills({
                pickerId: 'weight-form-machine',
                options: machineOpts,
                value: f.machine_id,
                actionAttr: 'sp-pick',
                actionPrefix: 'weightSubpage:machine_id:',
                mode: 'inline',
                pickerState: ctx.ui.pickers,
                placeholder: '检索算力机器名称或 IP…',
              })}
            </div>

            <div class="field-group">
              <label class="field-label">权重目录绝对路径 *</label>
              <input class="input-field font-mono" type="text" value="${escapeHtml(f.path)}" placeholder="/data/models/Qwen3.5-32B" data-focus-key="weight:path" data-sp-form="weightSubpage" data-sp-field="path" />
              <span class="field-help">目标机目录内须包含 <code>config.json</code> 及 <code>.safetensors / .bin</code> 权重分片。</span>
            </div>

            <div class="field-group">
              <label class="field-label">权重来源标记</label>
              ${renderChoicePills({
                value: f.source,
                actionAttr: 'sp-pick',
                actionPrefix: 'weightSubpage:source:',
                options: [
                  { value: 'local', label: '本地已有权重' },
                  { value: 'huggingface', label: 'HuggingFace' },
                  { value: 'modelscope', label: 'ModelScope' },
                ],
              })}
            </div>

            <div class="field-group">
              <label class="field-label">备注说明</label>
              <textarea class="textarea-field" rows="3" placeholder="量化方案、词表说明或交付约束…" data-focus-key="weight:notes" data-sp-form="weightSubpage" data-sp-field="notes">${escapeHtml(f.notes)}</textarea>
            </div>

            ${!isEdit ? `
              <label class="flex-row" style="gap:8px;cursor:pointer;">
                <input type="checkbox" class="checkbox-ctrl" ${f.auto_inspect ? 'checked' : ''} data-sp-check="weightSubpage:auto_inspect" />
                <span class="text-sm">保存后立即自动读取远端目录解析架构参数（<code>config.json</code> / 分片体积 / XEngine 兼容预检）</span>
              </label>
            ` : ''}
          </div>
        </div>

        <div class="eng-section" style="margin:0;position:sticky;top:16px;">
          <div class="eng-section-head"><strong class="text-xs">架构解析与物理磁盘安全契约</strong></div>
          <div class="eng-section-body flex-col" style="gap:12px;font-size:12.5px;">
            <div class="card-l3 flex-col" style="gap:6px;">
              <div class="fw-600 text-xs">只读架构探查</div>
              <div class="text-xs text-muted">解析器仅读取目标目录下的 <code>config.json</code>、<code>tokenizer_config.json</code> 与分片文件字节数，自动识别 Dense / MoE / MLA / 线性注意力特征并与本地 XEngine 支持矩阵比对。</div>
            </div>
            <div class="card-l3 flex-col" style="gap:6px;">
              <div class="fw-600 text-xs">物理磁盘 100% 安全</div>
              <div class="text-xs text-muted">从平台删除权重记录仅解除 SQLite 登记，绝不删除宿主机磁盘上的任何物理权重文件。</div>
            </div>
            ${existing?.metadata ? kvGrid([
              { key: '已解析 model_type', val: existing.metadata.modelType || '—', mono: true },
              { key: '物理分片 / 体积', val: `${existing.metadata.shardCount} 片 · ${existing.metadata.totalWeightGiB} GiB`, mono: true },
            ], 2) : ''}
          </div>
        </div>
      </div>

      ${renderSubpageFooter({
        primaryHtml: `<button type="button" class="btn btn-primary" data-submit-weight="${isEdit ? escapeHtml(f.editId) : 'new'}">${icon('check', 14)} ${isEdit ? '保存修改' : '保存并登记权重'}</button>`,
        cancelAttr: 'close-weight-subpage',
      })}
    </div>
  `;
}

function renderWeightScanSubpage(ctx, f) {
  const machines = (ctx.data.machines || []).filter((m) => m.auth_status !== 'forbidden');
  const registeredPaths = new Set((ctx.data.weights || []).filter((w) => w.machine_id === f.machine_id).map((w) => w.path));
  const scanRes = f.scanResult;
  const busy = ctx.ui.busyKey === 'scan';
  const machineOpts = machines.map((m) => ({
    value: m.id,
    label: `${m.name} (${m.backend})`,
    sub: m.connection_mode === 'local' ? 'local' : (m.ssh_host || 'ssh'),
  }));

  return `
    <div class="page-body">
      ${renderSubpageHeader({
        backLabel: '返回模型权重',
        backAttr: 'close-weight-subpage',
        title: '扫描算力机目录批量导入权重',
      })}

      <div class="eng-section" style="margin:0;">
        <div class="eng-section-head">
          <div class="form-section-title"><span class="form-section-num">1</span> 选择目标算力机与扫描根目录</div>
          <span class="form-section-sub">自动查找含 config.json 的模型子目录并汇总真实分片大小</span>
        </div>
        <div class="eng-section-body flex-col" style="gap:14px;">
          <div class="field-group">
            <label class="field-label">目标算力机器 *</label>
            ${renderAdaptivePills({
              pickerId: 'scan-weight-machine',
              options: machineOpts,
              value: f.machine_id,
              actionAttr: 'sp-pick',
              actionPrefix: 'weightSubpage:machine_id:',
              mode: 'inline',
              pickerState: ctx.ui.pickers,
            })}
          </div>
          <div class="field-group">
            <label class="field-label">扫描根目录绝对路径 *</label>
            <input class="input-field font-mono" type="text" value="${escapeHtml(f.base_dir)}" placeholder="/data/models" data-focus-key="scanWeight:base_dir" data-sp-form="weightSubpage" data-sp-field="base_dir" />
          </div>
        </div>
      </div>

      ${scanRes ? (scanRes.items?.length ? `
        <div class="card-l2">
          <div class="card-header">
            <span class="card-title">扫描发现的模型目录（共 ${scanRes.items.length} 个）</span>
          </div>
          <div class="table-scroll" data-scroll-key="scan-weights-results">
            <table class="data-table">
              <thead><tr><th>目录名称 / 路径</th><th>model_type</th><th class="col-num">分片 / 体积</th><th>登记状态</th><th class="col-actions">操作</th></tr></thead>
              <tbody>
                ${scanRes.items.map((it) => {
                  const already = registeredPaths.has(it.path);
                  return `
                    <tr>
                      <td><div class="fw-500">${escapeHtml(it.name)}</div><div class="cell-sub font-mono">${escapeHtml(it.path)}</div></td>
                      <td class="font-mono text-xs">${escapeHtml(it.modelType || '—')}</td>
                      <td class="col-num font-mono">${it.shardCount} 片 · ${it.sizeGiB} GiB</td>
                      <td>${already ? statusTag('已登记', 'success', false) : neutralTag('未登记')}</td>
                      <td class="col-actions">
                        <button type="button" class="btn btn-sm" ${already ? 'disabled' : ''} data-import-scanned-weight="${escapeHtml(it.path)}" data-scanned-name="${escapeHtml(it.name)}" data-scanned-machine="${escapeHtml(f.machine_id)}">
                          ${already ? '已在库中' : '导入并解析'}
                        </button>
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        </div>
      ` : `<div class="card-l3 text-sm text-muted">目录 <code class="font-mono">${escapeHtml(scanRes.baseDir)}</code> 下未发现包含 <code>config.json</code> 的模型子目录。</div>`) : ''}

      ${renderSubpageFooter({
        primaryHtml: `<button type="button" class="btn btn-primary" ${busy || !f.machine_id ? 'disabled' : ''} data-exec-scan-weights="1">${icon('search', 14)} ${busy ? '正在扫描远端目录…' : '开始扫描目录'}</button>`,
        cancelLabel: '返回模型权重',
        cancelAttr: 'close-weight-subpage',
      })}
    </div>
  `;
}

export function renderWeights(ctx) {
  if (ctx.ui.weightSubpage) {
    return ctx.ui.weightSubpage.mode === 'scan'
      ? renderWeightScanSubpage(ctx, ctx.ui.weightSubpage)
      : renderWeightFormSubpage(ctx, ctx.ui.weightSubpage);
  }

  const f = ctx.ui.weightFilters;
  const weights = ctx.data.weights || [];
  const machines = ctx.data.machines || [];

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

  const machineFilterOpts = machines.map((m) => ({
    value: m.id,
    label: m.name,
    sub: m.backend,
  }));

  return `
    <div class="page-body" style="padding-top:12px;">
      <div class="card-l2">
        <!-- Layer 1: Status underline tabs + Right CTAs (zero duplicate page title banner) -->
        <div class="panel-layer1">
          <div class="underline-tabs" role="tablist">
            ${[
              ['all', '全部权重', weights.length],
              ['ok', '已解析', weights.filter((w) => w.inspect_status === 'ok').length],
              ['pending', '待解析', weights.filter((w) => w.inspect_status === 'pending').length],
              ['error', '解析异常', weights.filter((w) => w.inspect_status === 'error').length],
            ].map(([val, lbl, cnt]) => `
              <button type="button" class="underline-tab ${f.status === val ? 'active' : ''}" data-wf-status="${val}">
                ${lbl} <span class="tab-count font-mono">${cnt}</span>
              </button>
            `).join('')}
          </div>
          <div class="flex-row" style="gap:8px;align-items:center;">
            <span class="text-xs text-subtle font-mono">原生支持 ${weights.filter((w) => w.metadata?.xengineCompatibility?.matchedOnTargetBackend).length} · Day-0 ${weights.filter((w) => w.metadata?.xengineCompatibility?.needsDay0Runner).length}</span>
            <button type="button" class="btn btn-sm" data-open-scan-weights="1">${icon('search', 13)} 扫描目录导入</button>
            <button type="button" class="btn btn-sm btn-primary" data-open-weight-form="new">${icon('plus', 13)} 登记模型权重</button>
          </div>
        </div>

        <!-- Layer 2: 32px Search + Machine Choice Pills / Toolbar Searchable Picker -->
        <div class="panel-layer2">
          <div class="filter-left flex-wrap" style="gap:8px;">
            <div class="search-box">
              ${icon('search', 15)}
              <input type="search" class="search-input" placeholder="搜索权重名称、路径、model_type…" value="${escapeHtml(f.q)}" data-focus-key="weights:search" data-wf-search="1" />
            </div>
            ${renderAdaptivePills({
              pickerId: 'weights-toolbar-machine',
              options: machineFilterOpts,
              value: f.machineId,
              actionAttr: 'wf-machine-pill',
              mode: 'toolbar',
              pickerState: ctx.ui.pickers,
              allOption: { value: 'all', label: '全部算力机' },
              placeholder: '检索算力机器…',
            })}
          </div>
          <div class="filter-right">
            <button type="button" class="icon-btn bordered" title="刷新列表" data-reload-all="1">${icon('refresh', 15)}</button>
          </div>
        </div>

        ${filtered.length === 0 ? emptyState({
          title: weights.length === 0 ? '尚未登记任何模型权重（0）' : '没有匹配的模型权重记录',
          description: weights.length === 0
            ? '点击右上角「登记模型权重」手动录入目录，或点击「扫描目录导入」批量发现目标算力机上的模型并解析 config.json。'
            : '当前筛选条件下无匹配结果，可清除筛选条件重试。',
          actionHtml: weights.length === 0
            ? `<button type="button" class="btn" data-open-scan-weights="1">${icon('search', 14)} 扫描算力机目录导入</button>`
            : `<button type="button" class="btn" data-wf-clear="1">清除筛选条件</button>`,
        }) : `
          <div class="table-scroll" data-scroll-key="weights-table">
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
                    : `<span class="text-xs text-subtle">待获取架构信息</span>`;

                  const sizeCell = meta
                    ? `<div class="font-mono">${meta.totalWeightGiB} GiB</div><div class="cell-sub font-mono">${meta.shardCount} 片${meta.missingShards?.length ? ` · 缺 ${meta.missingShards.length} 片` : ''}</div>`
                    : '<span class="text-subtle">—</span>';

                  const compatCell = compat
                    ? (compat.matchedOnTargetBackend
                      ? `${statusTag('原生支持', 'success')}<div class="cell-sub font-mono">${escapeHtml(compat.matchedRunners[0] || '')}</div>`
                      : `${statusTag('Day-0 需适配', 'warning')}<div class="cell-sub font-mono">≈ ${compat.estimatedMinVramGiB ?? '—'} GiB</div>`)
                    : '<span class="text-subtle">—</span>';

                  const stCell = w.inspect_status === 'ok'
                    ? `${statusTag('已解析', 'success')}<div class="cell-sub font-mono">${fmtDate(w.inspected_at)}</div>`
                    : w.inspect_status === 'error'
                      ? `${statusTag('解析异常', 'error')}<div class="cell-sub truncate" style="max-width:170px;" title="${escapeHtml(w.inspect_error)}">${escapeHtml(w.inspect_error)}</div>`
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
                          <button type="button" class="btn btn-sm" ${busy ? 'disabled' : ''} data-inspect-weight="${escapeHtml(w.id)}">${busy ? '解析中…' : '解析架构'}</button>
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
