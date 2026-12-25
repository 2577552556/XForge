// 组件与环境 (#components) — 离线交付一等公民
// 4 大 Tab + 6 个全宽独立子界面（组件包 / 演化分支初始化 / 基础镜像 / 镜像扫描 / tar 加载 / 离线运行依赖含编辑）
// 全量可视化列举选择、单视口唯一 .btn-primary、表格行内动作 <= 3、零裸色
import { icon } from '../components/icons.js';
import {
  alertBanner,
  emptyState,
  escapeHtml,
  fmtDate,
  neutralTag,
  renderAdaptivePills,
  renderChoiceCards,
  renderChoicePills,
  renderRowMoreMenu,
  renderSubpageFooter,
  renderSubpageHeader,
  statusTag,
} from '../components/primitives.js';

const COMP_LABELS = {
  xengine: 'XEngine 引擎',
  evolith: 'Evolith 优化器',
  evalith: 'Evalith 裁判',
};

const SOURCE_LABELS = {
  offline_archive: { label: '离线归档包', tone: 'navy' },
  local_path: { label: '本地路径', tone: 'success' },
  git: { label: '内网/Git', tone: 'neutral' },
};

const ROLE_LABELS = {
  xengine_runtime: 'XEngine 运行镜像',
  vllm_base: 'vLLM 基础环境',
  vendor_base: '厂商基础镜像',
};

const IMG_SOURCE_LABELS = {
  local_scan: '节点扫描',
  tar_load: 'tar 离线加载',
  manual: '手动登记',
};

const ENV_KIND_LABELS = {
  wheelhouse_archive: 'Wheelhouse 离线包',
  wheelhouse_dir: '本地 Wheelhouse 目录',
  prebuilt_python: '节点预装 Python',
  docker_image_python: '镜像内置 Python',
};

function fmtBytes(bytes) {
  const n = Number(bytes || 0);
  if (!n) return '—';
  if (n >= 1024 * 1024 * 1024) return `${(n / (1024 ** 3)).toFixed(2)} GiB`;
  if (n >= 1024 * 1024) return `${(n / (1024 ** 2)).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${n} B`;
}

export function initCompSubpage(ctx, mode, opts = {}) {
  const machines = (ctx.data.machines || []).filter((m) => m.auth_status !== 'forbidden');
  const images = ctx.data.baseImages || [];

  if (mode === 'comp-form') {
    const existing = opts.id && opts.id !== 'new' ? (ctx.data.componentVersions || []).find((x) => x.id === opts.id) : null;
    if (existing) {
      return {
        mode: 'comp-form',
        editId: existing.id,
        component: existing.component || 'xengine',
        name: existing.name || '',
        source_type: existing.source_type || 'local_path',
        artifact_path: existing.artifact_path || '',
        artifact_machine_id: existing.artifact_machine_id || '',
        repo_url: existing.repo_url || '',
        git_ref: existing.git_ref || 'main',
        is_default: Boolean(existing.is_default),
        notes: existing.notes || '',
        auto_resolve: false,
      };
    }
    return {
      mode: 'comp-form',
      editId: 'new',
      component: opts.kind || 'xengine',
      name: '',
      source_type: opts.sourceType || 'offline_archive',
      artifact_path: '',
      artifact_machine_id: '',
      repo_url: '',
      git_ref: 'main',
      is_default: false,
      notes: '',
      auto_resolve: true,
    };
  }

  if (mode === 'init-evo-ws') {
    const cv = (ctx.data.componentVersions || []).find((x) => x.id === opts.compId);
    return {
      mode: 'init-evo-ws',
      component_version_id: cv?.id || '',
      compName: cv?.name || '组件版本',
      branch_name: `${cv?.component || 'xengine'}-opt-${new Date().toISOString().slice(5, 10).replace('-', '')}`,
      machine_id: '',
      createdResult: null,
    };
  }

  if (mode === 'image-form') {
    const existing = opts.id && opts.id !== 'new' ? images.find((x) => x.id === opts.id) : null;
    if (existing) {
      return {
        mode: 'image-form',
        editId: existing.id,
        name: existing.name || '',
        image_uri: existing.image_uri || '',
        backend: existing.backend || 'sm120',
        image_role: existing.image_role || 'xengine_runtime',
        is_default: Boolean(existing.is_default),
        notes: existing.notes || '',
      };
    }
    return {
      mode: 'image-form',
      editId: 'new',
      name: '',
      image_uri: '',
      backend: 'sm120',
      image_role: 'xengine_runtime',
      is_default: false,
      notes: '',
    };
  }

  if (mode === 'image-scan') {
    const mid = opts.machineId || ctx.ui.imgCheckMachineId || machines[0]?.id || '';
    const selM = machines.find((m) => m.id === mid);
    return {
      mode: 'image-scan',
      machine_id: mid,
      backend: selM?.backend || 'sm120',
      image_role: 'xengine_runtime',
      scanned: false,
      items: [],
      selectedUris: [],
    };
  }

  if (mode === 'image-load-tar') {
    const mid = opts.machineId || ctx.ui.imgCheckMachineId || machines[0]?.id || '';
    const selM = machines.find((m) => m.id === mid);
    return {
      mode: 'image-load-tar',
      machine_id: mid,
      tar_path: '',
      backend: selM?.backend || 'sm120',
      image_role: 'xengine_runtime',
      auto_register: true,
      notes: '',
    };
  }

  // oenv-form (create or edit!)
  const existingEnv = opts.id && opts.id !== 'new' ? (ctx.data.offlineEnvs || []).find((x) => x.id === opts.id) : null;
  if (existingEnv) {
    return {
      mode: 'oenv-form',
      editId: existingEnv.id,
      name: existingEnv.name || '',
      env_kind: existingEnv.env_kind || 'docker_image_python',
      target_component: existingEnv.target_component || 'evalith',
      python_version: existingEnv.python_version || '3.12',
      arch: existingEnv.arch || 'linux_x86_64',
      machine_id: existingEnv.machine_id || '',
      path: existingEnv.path || '',
      is_default: Boolean(existingEnv.is_default),
      notes: existingEnv.notes || '',
    };
  }
  const initKind = opts.kind || 'docker_image_python';
  return {
    mode: 'oenv-form',
    editId: 'new',
    name: initKind === 'docker_image_python' && images[0] ? `${images[0].name} 内置 Python` : '',
    env_kind: initKind,
    target_component: 'evalith',
    python_version: '3.12',
    arch: 'linux_x86_64',
    machine_id: (initKind === 'prebuilt_python' || initKind === 'docker_image_python') ? (machines[0]?.id || '') : '',
    path: initKind === 'docker_image_python' && images[0] ? images[0].image_uri : '',
    is_default: true,
    notes: '',
  };
}

function renderCompSubpage(ctx, f) {
  const machines = (ctx.data.machines || []).filter((m) => m.auth_status !== 'forbidden');
  const images = ctx.data.baseImages || [];
  const machineOpts = machines.map((m) => ({ value: m.id, label: `${m.name} (${m.backend})`, sub: m.ssh_host || 'local' }));

  if (f.mode === 'comp-form') {
    const isEdit = f.editId && f.editId !== 'new';
    const busy = ctx.ui.busyKey === 'upload-comp';
    return `
      <div class="page-body">
        ${renderSubpageHeader({
          backLabel: '返回引擎与工具包',
          backAttr: 'close-comp-subpage',
          title: isEdit ? `编辑组件版本 · ${f.name}` : '导入 / 登记组件版本',
        })}
        <div style="display:grid;grid-template-columns:minmax(0,1.9fr) minmax(300px,1fr);gap:18px;align-items:start;">
          <div class="eng-section" style="margin:0;">
            <div class="eng-section-head">
              <div class="form-section-title"><span class="form-section-num">1</span> 组件归属与导入来源</div>
            </div>
            <div class="eng-section-body flex-col" style="gap:14px;">
              <div class="field-group">
                <label class="field-label">所属核心组件 *</label>
                ${renderChoiceCards({
                  cols: 3,
                  disabled: isEdit,
                  value: f.component,
                  actionAttr: 'sp-pick',
                  actionPrefix: 'compSubpage:component:',
                  options: [
                    { value: 'xengine', title: 'XEngine 推理引擎', desc: '推理运行时、后端 StepRunner 与 Dockerfile 目录' },
                    { value: 'evalith', title: 'Evalith 评测裁判', desc: '独立 HTTP 门控、压测漏斗与 ReceiptV1 签发器' },
                    { value: 'evolith', title: 'Evolith 演化器', desc: '实测驱动代码演化与硬件 Profiles 目录' },
                  ],
                })}
              </div>

              <div class="field-group">
                <label class="field-label">版本展示别名 *</label>
                <input class="input-field" type="text" value="${escapeHtml(f.name)}" placeholder="例如：XEngine v1.8.0 离线交付包" data-focus-key="comp:name" data-sp-form="compSubpage" data-sp-field="name" />
              </div>

              ${!isEdit ? `
                <div class="field-group">
                  <label class="field-label">导入方式 *</label>
                  ${renderChoiceCards({
                    cols: 3,
                    value: f.source_type,
                    actionAttr: 'sp-pick',
                    actionPrefix: 'compSubpage:source_type:',
                    options: [
                      { value: 'offline_archive', title: '上传离线归档包', desc: '上传 .tar.gz / .zip / .bundle，控制面自动算 SHA-256 并分发' },
                      { value: 'local_path', title: '登记服务器本地路径', desc: '直接引用控制面或目标算力机上已就位的源码目录/归档包' },
                      { value: 'git', title: '内网 Git 仓库', desc: '对接内网 GitLab / Gitea 分支或 Tag 并锁定 Commit SHA' },
                    ],
                  })}
                </div>
              ` : ''}

              ${f.source_type === 'offline_archive' && !isEdit ? `
                <div class="field-group">
                  <label class="field-label">选择离线归档文件 (.tar.gz / .zip / .bundle) *</label>
                  <input type="file" id="comp-upload-file" class="input-field" style="padding:8px;" accept=".tar.gz,.tgz,.tar,.zip,.bundle,.tar.xz" />
                </div>
              ` : f.source_type === 'git' ? `
                <div class="form-grid-2">
                  <div class="field-group">
                    <label class="field-label">内网 Git 仓库地址 *</label>
                    <input class="input-field font-mono" type="text" value="${escapeHtml(f.repo_url)}" placeholder="http://10.0.0.10/team/XEngine.git" data-focus-key="comp:repo_url" data-sp-form="compSubpage" data-sp-field="repo_url" />
                  </div>
                  <div class="field-group">
                    <label class="field-label">Branch / Tag / Commit SHA *</label>
                    <input class="input-field font-mono" type="text" value="${escapeHtml(f.git_ref)}" placeholder="main 或 v1.8.0" data-focus-key="comp:git_ref" data-sp-form="compSubpage" data-sp-field="git_ref" />
                  </div>
                </div>
              ` : `
                <div class="field-group">
                  <label class="field-label">所在节点</label>
                  ${renderAdaptivePills({
                    pickerId: 'comp-form-machine',
                    options: machineOpts,
                    value: f.artifact_machine_id,
                    actionAttr: 'sp-pick',
                    actionPrefix: 'compSubpage:artifact_machine_id:',
                    mode: 'inline',
                    pickerState: ctx.ui.pickers,
                    allOption: { value: '', label: 'XForge 控制面本机（统一分发）' },
                    disabled: f.source_type === 'offline_archive' && isEdit,
                  })}
                </div>
                <div class="field-group">
                  <label class="field-label">本地目录或归档包绝对路径 *</label>
                  <input class="input-field font-mono" type="text" value="${escapeHtml(f.artifact_path)}" placeholder="/data/offline/XEngine-v1.8.0" ${f.source_type === 'offline_archive' && isEdit ? 'readonly' : ''} data-focus-key="comp:artifact_path" data-sp-form="compSubpage" data-sp-field="artifact_path" />
                </div>
              `}

              <div class="field-group">
                <label class="field-label">备注</label>
                <textarea class="textarea-field" rows="2" placeholder="适用客户节点、补丁说明等" data-focus-key="comp:notes" data-sp-form="compSubpage" data-sp-field="notes">${escapeHtml(f.notes)}</textarea>
              </div>

              <div class="flex-col" style="gap:8px;">
                <label class="flex-row" style="gap:8px;cursor:pointer;">
                  <input type="checkbox" class="checkbox-ctrl" ${f.is_default ? 'checked' : ''} data-sp-check="compSubpage:is_default" />
                  <span class="text-sm">设为该组件的默认版本（新建优化项目与执行任务自动带出）</span>
                </label>
                ${!isEdit && f.source_type !== 'offline_archive' ? `
                  <label class="flex-row" style="gap:8px;cursor:pointer;">
                    <input type="checkbox" class="checkbox-ctrl" ${f.auto_resolve ? 'checked' : ''} data-sp-check="compSubpage:auto_resolve" />
                    <span class="text-sm">保存时立即执行 SHA-256 完整性与本地代码目录自省</span>
                  </label>
                ` : ''}
              </div>
            </div>
          </div>

          <div class="eng-section" style="margin:0;position:sticky;top:16px;">
            <div class="eng-section-head"><strong class="text-xs">本地代码真源与离线分发说明</strong></div>
            <div class="eng-section-body flex-col" style="gap:10px;font-size:12.5px;">
              <div class="card-l3 text-xs text-muted">导入 XEngine / Evolith / Evalith 源码包后，平台会自动执行 AST 与目录自省，实时更新支持矩阵、Dockerfile 清单与内置评测套件，绝不使用静态快照充数。</div>
              <div class="card-l3 text-xs text-muted">执行任务时，控制面经 SSH 流式直推已锁定的离线制品至目标机任务隔离区，算力机无需外网或 Git 凭据。</div>
            </div>
          </div>
        </div>
        ${renderSubpageFooter({
          primaryHtml: `<button type="button" class="btn btn-primary" ${busy ? 'disabled' : ''} data-submit-comp="${isEdit ? escapeHtml(f.editId) : 'new'}">${icon('check', 14)} ${busy ? '上传并校验中…' : (isEdit ? '保存修改' : '确认导入并校验')}</button>`,
          cancelAttr: 'close-comp-subpage',
        })}
      </div>
    `;
  }

  if (f.mode === 'init-evo-ws') {
    const busy = ctx.ui.busyKey === 'init-evo-ws';
    return `
      <div class="page-body">
        ${renderSubpageHeader({
          backLabel: '返回引擎与工具包',
          backAttr: 'close-comp-subpage',
          title: `初始化本地 Git 演化分支 · ${f.compName}`,
        })}
        <div class="eng-section" style="margin:0;">
          <div class="eng-section-body flex-col" style="gap:14px;">
            <div class="card-l3 text-xs text-muted">将在目标节点创建独立本地 Git 演化工作区，自动标记 <code>xforge-base</code> 基线并切出分支 <code>xforge/evolve/&lt;name&gt;</code>，供多轮迭代与交付中心导出 <code>evolution.bundle</code>。</div>
            <div class="field-group">
              <label class="field-label">演化分支简称 *</label>
              <input class="input-field font-mono" type="text" value="${escapeHtml(f.branch_name)}" placeholder="mimo9b-sm120-kv-opt" data-focus-key="evows:branch_name" data-sp-form="compSubpage" data-sp-field="branch_name" />
            </div>
            <div class="field-group">
              <label class="field-label">工作区所在节点</label>
              ${renderAdaptivePills({
                pickerId: 'evows-machine',
                options: machineOpts,
                value: f.machine_id,
                actionAttr: 'sp-pick',
                actionPrefix: 'compSubpage:machine_id:',
                mode: 'inline',
                pickerState: ctx.ui.pickers,
                allOption: { value: '', label: 'XForge 控制面本机' },
              })}
            </div>
            ${f.createdResult ? alertBanner({
              tone: 'success',
              title: '本地 Git 演化工作区已创建就绪',
              fact: `路径：${f.createdResult.repoPath} · 分支：${f.createdResult.branchName} · 基线 SHA：${(f.createdResult.baseCommit || '').slice(0, 12)}`,
              actionHtml: `<button type="button" class="btn btn-sm" data-copy="${escapeHtml(f.createdResult.repoPath)}">${icon('copy', 13)} 复制工作区路径</button>`,
            }) : ''}
          </div>
        </div>
        ${renderSubpageFooter({
          primaryHtml: `<button type="button" class="btn btn-primary" ${busy ? 'disabled' : ''} data-submit-init-evo-ws="1">${icon('check', 14)} ${busy ? '初始化中…' : '创建演化工作区'}</button>`,
          cancelLabel: f.createdResult ? '完成并返回' : '取消',
          cancelAttr: 'close-comp-subpage',
        })}
      </div>
    `;
  }

  if (f.mode === 'image-form') {
    const isEdit = f.editId && f.editId !== 'new';
    return `
      <div class="page-body">
        ${renderSubpageHeader({
          backLabel: '返回基础运行镜像',
          backAttr: 'close-comp-subpage',
          title: isEdit ? `编辑基础镜像 · ${f.name}` : '登记基础运行镜像',
        })}
        <div class="eng-section" style="margin:0;">
          <div class="eng-section-body flex-col" style="gap:14px;">
            <div class="form-grid-2">
              <div class="field-group">
                <label class="field-label">镜像展示别名 *</label>
                <input class="input-field" type="text" value="${escapeHtml(f.name)}" placeholder="例如：XEngine v1.7.4 SM120 运行镜像" data-focus-key="img:name" data-sp-form="compSubpage" data-sp-field="name" />
              </div>
              <div class="field-group">
                <label class="field-label">完整镜像坐标 (Repository:Tag) *</label>
                <input class="input-field font-mono" type="text" value="${escapeHtml(f.image_uri)}" placeholder="xengine:v1.7.4-sm120" data-focus-key="img:image_uri" data-sp-form="compSubpage" data-sp-field="image_uri" />
              </div>
            </div>
            <div class="field-group">
              <label class="field-label">适用硬件后端</label>
              ${renderChoicePills({
                value: f.backend,
                actionAttr: 'sp-pick',
                actionPrefix: 'compSubpage:backend:',
                options: [
                  { value: 'sm120', label: 'NVIDIA SM120' },
                  { value: 'ascend', label: '华为 Ascend' },
                  { value: 'sail', label: '平头哥 SAIL' },
                  { value: 'dcu', label: '海光 DCU' },
                  { value: 'all', label: '通用 (all)' },
                ],
              })}
            </div>
            <div class="field-group">
              <label class="field-label">镜像角色用途</label>
              ${renderChoiceCards({
                cols: 3,
                value: f.image_role,
                actionAttr: 'sp-pick',
                actionPrefix: 'compSubpage:image_role:',
                options: [
                  { value: 'xengine_runtime', title: 'XEngine 运行镜像', desc: '用于拉起受管沙箱与真机门控评测' },
                  { value: 'vllm_base', title: 'vLLM 基础环境', desc: '用于对标测试或复用底层 CUDA/PyTorch 环境' },
                  { value: 'vendor_base', title: '厂商基础镜像', desc: '昇腾 CANN / 海光 DTK / NVIDIA NGC 官方底层镜像' },
                ],
              })}
            </div>
            <div class="field-group">
              <label class="field-label">备注</label>
              <textarea class="textarea-field" rows="2" data-focus-key="img:notes" data-sp-form="compSubpage" data-sp-field="notes">${escapeHtml(f.notes)}</textarea>
            </div>
            <label class="flex-row" style="gap:8px;cursor:pointer;">
              <input type="checkbox" class="checkbox-ctrl" ${f.is_default ? 'checked' : ''} data-sp-check="compSubpage:is_default" />
              <span class="text-sm">设为该后端默认基础运行镜像</span>
            </label>
          </div>
        </div>
        ${renderSubpageFooter({
          primaryHtml: `<button type="button" class="btn btn-primary" data-submit-image="${isEdit ? escapeHtml(f.editId) : 'new'}">${icon('check', 14)} ${isEdit ? '保存修改' : '确认登记镜像'}</button>`,
          cancelAttr: 'close-comp-subpage',
        })}
      </div>
    `;
  }

  if (f.mode === 'image-scan') {
    const busy = ctx.ui.busyKey === 'scan-imgs';
    const selSet = new Set(f.selectedUris || []);
    return `
      <div class="page-body">
        ${renderSubpageHeader({
          backLabel: '返回基础运行镜像',
          backAttr: 'close-comp-subpage',
          title: '扫描算力机本地 Docker 镜像并批量导入',
          rightHtml: `<button type="button" class="btn btn-sm" data-open-load-tar="1">${icon('upload', 13)} 切换至离线 .tar 加载</button>`,
        })}
        <div class="eng-section" style="margin:0;">
          <div class="eng-section-body flex-col" style="gap:14px;">
            <div class="field-group">
              <label class="field-label">目标算力机 *</label>
              ${renderAdaptivePills({
                pickerId: 'scan-img-machine',
                options: machineOpts,
                value: f.machine_id,
                actionAttr: 'scan-img-pick-machine',
                mode: 'inline',
                pickerState: ctx.ui.pickers,
              })}
            </div>
            <div class="form-grid-2">
              <div class="field-group">
                <label class="field-label">导入后归属后端</label>
                ${renderChoicePills({
                  value: f.backend,
                  actionAttr: 'sp-pick',
                  actionPrefix: 'compSubpage:backend:',
                  options: ['sm120', 'ascend', 'sail', 'dcu', 'all'].map((b) => ({ value: b, label: b })),
                })}
              </div>
              <div class="field-group">
                <label class="field-label">默认镜像用途</label>
                ${renderChoicePills({
                  value: f.image_role,
                  actionAttr: 'sp-pick',
                  actionPrefix: 'compSubpage:image_role:',
                  options: [
                    { value: 'xengine_runtime', label: 'XEngine 运行镜像' },
                    { value: 'vllm_base', label: 'vLLM 基础环境' },
                    { value: 'vendor_base', label: '厂商基础镜像' },
                  ],
                })}
              </div>
            </div>
            <div class="flex-between">
              <span class="text-xs text-subtle">直接读取目标机本地 <code>docker images</code>，断网环境零公网依赖。</span>
              <button type="button" class="btn btn-sm" ${busy || !f.machine_id ? 'disabled' : ''} data-exec-scan-images="${escapeHtml(f.machine_id)}">
                ${icon('search', 13)} ${busy ? '扫描中…' : '扫描本地镜像'}
              </button>
            </div>
          </div>
        </div>

        ${f.scanned ? ((f.items || []).length === 0 ? `<div class="card-l3 text-xs text-muted">未在该算力机发现带 Tag 的本地 Docker 镜像。</div>` : `
          <div class="card-l2">
            <div class="table-scroll" style="max-height:380px;" data-scroll-key="scan-images-table">
              <table class="data-table">
                <thead><tr><th style="width:36px;">选</th><th>本地镜像坐标 (Repository:Tag)</th><th class="col-num">体积</th><th>登记状态</th></tr></thead>
                <tbody>
                  ${(f.items || []).map((it) => `
                    <tr class="${selSet.has(it.image_uri) ? 'row-selected' : ''}">
                      <td>
                        <input type="checkbox" class="checkbox-ctrl"
                          ${it.alreadyRegistered ? 'disabled checked' : (selSet.has(it.image_uri) ? 'checked' : '')}
                          data-toggle-scan-img="${escapeHtml(it.image_uri)}" />
                      </td>
                      <td class="font-mono text-xs">${escapeHtml(it.image_uri)}</td>
                      <td class="col-num font-mono text-xs">${escapeHtml(it.size || '—')}</td>
                      <td>${it.alreadyRegistered ? statusTag('已登记', 'success', false) : neutralTag('可导入')}</td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          </div>
        `) : ''}

        ${renderSubpageFooter({
          primaryHtml: f.scanned
            ? `<button type="button" class="btn btn-primary" ${selSet.size === 0 ? 'disabled' : ''} data-submit-scan-images="1">${icon('check', 14)} 批量导入已选镜像 (${selSet.size})</button>`
            : `<button type="button" class="btn btn-primary" ${busy || !f.machine_id ? 'disabled' : ''} data-exec-scan-images="${escapeHtml(f.machine_id)}">${icon('search', 14)} ${busy ? '扫描中…' : '立即扫描本地镜像'}</button>`,
          cancelAttr: 'close-comp-subpage',
        })}
      </div>
    `;
  }

  if (f.mode === 'image-load-tar') {
    const busy = ctx.ui.busyKey === 'load-tar';
    return `
      <div class="page-body">
        ${renderSubpageHeader({
          backLabel: '返回基础运行镜像',
          backAttr: 'close-comp-subpage',
          title: '从离线 .tar 归档加载镜像 (docker load)',
          rightHtml: `<button type="button" class="btn btn-sm" data-open-scan-images="1">${icon('search', 13)} 切换至节点本地镜像扫描</button>`,
        })}
        <div class="eng-section" style="margin:0;">
          <div class="eng-section-body flex-col" style="gap:14px;">
            <div class="card-l3 text-xs text-muted">适用于 10–30 GiB 大体积离线镜像包：拷贝至算力机后填入绝对路径，由控制面远程执行 <code>docker load -i</code> 并自动登记解析出的镜像标签。</div>
            <div class="field-group">
              <label class="field-label">目标算力机 *</label>
              ${renderAdaptivePills({
                pickerId: 'load-tar-machine',
                options: machineOpts,
                value: f.machine_id,
                actionAttr: 'sp-pick',
                actionPrefix: 'compSubpage:machine_id:',
                mode: 'inline',
                pickerState: ctx.ui.pickers,
              })}
            </div>
            <div class="field-group">
              <label class="field-label">目标机上的镜像归档绝对路径 (.tar / .tar.gz) *</label>
              <input class="input-field font-mono" type="text" value="${escapeHtml(f.tar_path)}" placeholder="/data/offline/xengine-v1.8.0-sm120.tar.gz" data-focus-key="tar:tar_path" data-sp-form="compSubpage" data-sp-field="tar_path" />
            </div>
            <div class="form-grid-2">
              <div class="field-group">
                <label class="field-label">适用硬件后端</label>
                ${renderChoicePills({
                  value: f.backend,
                  actionAttr: 'sp-pick',
                  actionPrefix: 'compSubpage:backend:',
                  options: ['sm120', 'ascend', 'sail', 'dcu', 'all'].map((b) => ({ value: b, label: b })),
                })}
              </div>
              <div class="field-group">
                <label class="field-label">镜像用途</label>
                ${renderChoicePills({
                  value: f.image_role,
                  actionAttr: 'sp-pick',
                  actionPrefix: 'compSubpage:image_role:',
                  options: [
                    { value: 'xengine_runtime', label: 'XEngine 运行镜像' },
                    { value: 'vllm_base', label: 'vLLM 基础环境' },
                    { value: 'vendor_base', label: '厂商基础镜像' },
                  ],
                })}
              </div>
            </div>
            <div class="field-group">
              <label class="field-label">备注</label>
              <input class="input-field" type="text" value="${escapeHtml(f.notes)}" placeholder="离线交付基础镜像说明" data-focus-key="tar:notes" data-sp-form="compSubpage" data-sp-field="notes" />
            </div>
            <label class="flex-row" style="gap:8px;cursor:pointer;">
              <input type="checkbox" class="checkbox-ctrl" ${f.auto_register ? 'checked' : ''} data-sp-check="compSubpage:auto_register" />
              <span class="text-sm">加载成功后自动登记所有解析出的 Repository:Tag 到基础镜像库</span>
            </label>
          </div>
        </div>
        ${renderSubpageFooter({
          primaryHtml: `<button type="button" class="btn btn-primary" ${busy ? 'disabled' : ''} data-submit-load-tar="1">${icon('upload', 14)} ${busy ? '正在执行 docker load…' : '执行离线 docker load'}</button>`,
          cancelAttr: 'close-comp-subpage',
        })}
      </div>
    `;
  }

  // oenv-form (Create & Edit!)
  const isEdit = f.editId && f.editId !== 'new';
  const busy = ctx.ui.busyKey === 'upload-oenv';
  const imageOpts = images.map((im) => ({ value: im.image_uri, label: im.name, sub: im.image_uri }));

  return `
    <div class="page-body">
      ${renderSubpageHeader({
        backLabel: '返回离线运行依赖',
        backAttr: 'close-comp-subpage',
        title: isEdit ? `编辑离线运行依赖 · ${f.name}` : '导入 / 登记离线 Python 运行依赖',
      })}
      <div class="eng-section" style="margin:0;">
        <div class="eng-section-body flex-col" style="gap:14px;">
          <div class="field-group">
            <label class="field-label">依赖供给方式 *</label>
            ${renderChoiceCards({
              cols: 2,
              disabled: isEdit && f.env_kind === 'wheelhouse_archive',
              value: f.env_kind,
              actionAttr: 'sp-pick',
              actionPrefix: 'compSubpage:env_kind:',
              options: [
                { value: 'docker_image_python', title: '镜像内置 Python 环境（推荐）', desc: '复用算力机本地 Docker 镜像内 Python，彻底免除宿主机依赖' },
                { value: 'wheelhouse_archive', title: '上传 Wheelhouse 离线压缩包', desc: '上传 .tar.gz / .zip（含 pydantic/pyyaml/rich/typer），支持跨节点 --no-index 部署' },
                { value: 'wheelhouse_dir', title: '登记本地 Wheelhouse 目录', desc: '引用控制面或算力机上已存放的离线 wheel 目录路径' },
                { value: 'prebuilt_python', title: '绑定算力机预装 Python 路径', desc: '直接指定目标机已有 Conda / Venv Python 解释器可执行路径' },
              ],
            })}
          </div>

          <div class="form-grid-2">
            <div class="field-group">
              <label class="field-label">依赖环境名称 *</label>
              <input class="input-field" type="text" value="${escapeHtml(f.name)}" placeholder="例如：Evalith Py3.12 x86_64 离线环境" data-focus-key="oenv:name" data-sp-form="compSubpage" data-sp-field="name" />
            </div>
            <div class="field-group">
              <label class="field-label">Python 版本</label>
              <input class="input-field font-mono" type="text" value="${escapeHtml(f.python_version)}" placeholder="3.12" data-focus-key="oenv:python_version" data-sp-form="compSubpage" data-sp-field="python_version" />
            </div>
          </div>

          <div class="form-grid-2">
            <div class="field-group">
              <label class="field-label">适用组件</label>
              ${renderChoicePills({
                value: f.target_component,
                actionAttr: 'sp-pick',
                actionPrefix: 'compSubpage:target_component:',
                options: [
                  { value: 'evalith', label: 'Evalith 评测裁判' },
                  { value: 'xengine_tools', label: 'XEngine 辅助工具' },
                  { value: 'general', label: '通用离线环境' },
                ],
              })}
            </div>
            <div class="field-group">
              <label class="field-label">目标 CPU 架构</label>
              ${renderChoicePills({
                value: f.arch,
                actionAttr: 'sp-pick',
                actionPrefix: 'compSubpage:arch:',
                options: [
                  { value: 'linux_x86_64', label: 'linux_x86_64' },
                  { value: 'linux_aarch64', label: 'linux_aarch64 (ARM64)' },
                ],
              })}
            </div>
          </div>

          ${f.env_kind === 'wheelhouse_archive' && !isEdit ? `
            <div class="field-group">
              <label class="field-label">选择 Wheelhouse 离线包 (.tar.gz / .zip) *</label>
              <input type="file" id="oenv-upload-file" class="input-field" style="padding:8px;" accept=".tar.gz,.tgz,.tar,.zip" />
            </div>
          ` : f.env_kind === 'docker_image_python' ? `
            <div class="field-group">
              <label class="field-label">所在算力机 *</label>
              ${renderAdaptivePills({
                pickerId: 'oenv-docker-machine',
                options: machineOpts,
                value: f.machine_id,
                actionAttr: 'sp-pick',
                actionPrefix: 'compSubpage:machine_id:',
                mode: 'inline',
                pickerState: ctx.ui.pickers,
              })}
            </div>
            ${imageOpts.length ? `
              <div class="field-group">
                <label class="field-label">点选已登记基础镜像自动填充</label>
                ${renderAdaptivePills({
                  pickerId: 'oenv-docker-img',
                  options: imageOpts,
                  value: f.path,
                  actionAttr: 'sp-pick',
                  actionPrefix: 'compSubpage:path:',
                  mode: 'inline',
                  pickerState: ctx.ui.pickers,
                })}
              </div>
            ` : ''}
            <div class="field-group">
              <label class="field-label">Docker 镜像坐标（可选附加 ::/path/to/python）*</label>
              <input class="input-field font-mono" type="text" value="${escapeHtml(f.path)}" placeholder="xengine:v1.7.4-sm120" data-focus-key="oenv:path" data-sp-form="compSubpage" data-sp-field="path" />
            </div>
          ` : `
            <div class="field-group">
              <label class="field-label">所在节点 ${f.env_kind === 'prebuilt_python' ? '*' : ''}</label>
              ${renderAdaptivePills({
                pickerId: 'oenv-node-machine',
                options: machineOpts,
                value: f.machine_id,
                actionAttr: 'sp-pick',
                actionPrefix: 'compSubpage:machine_id:',
                mode: 'inline',
                pickerState: ctx.ui.pickers,
                allOption: f.env_kind === 'prebuilt_python' ? null : { value: '', label: 'XForge 控制面本机' },
              })}
            </div>
            <div class="field-group">
              <label class="field-label">${f.env_kind === 'prebuilt_python' ? 'Python 可执行文件绝对路径 *' : 'Wheelhouse 目录或归档路径 *'}</label>
              <input class="input-field font-mono" type="text" value="${escapeHtml(f.path)}" placeholder="${f.env_kind === 'prebuilt_python' ? '/opt/conda/envs/evalith/bin/python' : '/data/offline/wheelhouse'}" ${f.env_kind === 'wheelhouse_archive' && isEdit ? 'readonly' : ''} data-focus-key="oenv:path" data-sp-form="compSubpage" data-sp-field="path" />
            </div>
          `}

          <div class="field-group">
            <label class="field-label">备注</label>
            <input class="input-field" type="text" value="${escapeHtml(f.notes)}" placeholder="可选备注" data-focus-key="oenv:notes" data-sp-form="compSubpage" data-sp-field="notes" />
          </div>
          <label class="flex-row" style="gap:8px;cursor:pointer;">
            <input type="checkbox" class="checkbox-ctrl" ${f.is_default ? 'checked' : ''} data-sp-check="compSubpage:is_default" />
            <span class="text-sm">设为默认离线运行依赖（执行评测任务时自动优先选用）</span>
          </label>
        </div>
      </div>
      ${renderSubpageFooter({
        primaryHtml: `<button type="button" class="btn btn-primary" ${busy ? 'disabled' : ''} data-submit-oenv="${isEdit ? escapeHtml(f.editId) : 'new'}">${icon('check', 14)} ${busy ? '上传并校验中…' : (isEdit ? '保存修改' : '保存并校验')}</button>`,
        cancelAttr: 'close-comp-subpage',
      })}
    </div>
  `;
}

function renderPackagesTab(ctx) {
  const versions = ctx.data.componentVersions || [];
  const machines = ctx.data.machines || [];
  const filter = ctx.ui.compKindFilter || 'all';
  const list = filter === 'all' ? versions : versions.filter((v) => v.component === filter);
  const offlineCount = versions.filter((v) => (v.source_type || 'git') !== 'git').length;

  return `
    <div class="card-l2">
      <div class="panel-layer1">
        <div class="underline-tabs" role="tablist">
          ${[
            ['all', '全部组件', versions.length],
            ['xengine', 'XEngine 引擎', versions.filter((v) => v.component === 'xengine').length],
            ['evalith', 'Evalith 裁判', versions.filter((v) => v.component === 'evalith').length],
            ['evolith', 'Evolith 优化器', versions.filter((v) => v.component === 'evolith').length],
          ].map(([k, lbl, cnt]) => `
            <button type="button" class="underline-tab ${filter === k ? 'active' : ''}" data-comp-kind-filter="${k}">
              ${lbl} <span class="tab-count font-mono">${cnt}</span>
            </button>
          `).join('')}
        </div>
        <div class="layer1-summary font-mono">
          <span><strong>${offlineCount}</strong> 离线制品</span>
          <span><strong>${versions.filter((v) => v.verify_status === 'ok').length}</strong> 校验通过</span>
        </div>
      </div>

      <div class="panel-layer2">
        <div class="filter-left">
          <span class="text-xs text-subtle">断网优先「载入内置版本 / 上传离线包 / 登记本地路径」；导入后自动自省更新支持矩阵、Dockerfile 与内置套件。</span>
        </div>
        <div class="filter-right flex-wrap">
          <button type="button" class="btn btn-sm" ${ctx.ui.busyKey === 'load-builtin' ? 'disabled' : ''} data-load-builtin-comps="1">${icon('refresh', 13)} ${ctx.ui.busyKey === 'load-builtin' ? '载入中…' : '载入内置版本'}</button>
          <button type="button" class="btn btn-sm" data-open-comp-form="new" data-comp-kind="${filter === 'all' ? 'xengine' : filter}" data-comp-source="local_path">${icon('plus', 13)} 登记本地路径 / 内网 Git</button>
        </div>
      </div>

      ${list.length === 0 ? emptyState({
        title: '尚未导入任何组件版本（0）',
        description: '支持上传 .tar.gz / .zip / .bundle 离线源码包，或一键载入内置基准目录。',
        actionHtml: `
          <div class="flex-row" style="gap:8px;">
            <button type="button" class="btn" data-load-builtin-comps="1">${icon('refresh', 14)} 载入内置版本</button>
            <button type="button" class="btn" data-open-comp-form="new" data-comp-kind="${filter === 'all' ? 'xengine' : filter}" data-comp-source="local_path">登记本地路径</button>
          </div>
        `,
      }) : `
        <div class="table-scroll" data-scroll-key="comp-packages">
          <table class="data-table">
            <thead>
              <tr>
                <th>组件 / 版本别名</th>
                <th>导入方式与位置</th>
                <th>制品指纹 / 体积</th>
                <th>完整性校验</th>
                <th>默认</th>
                <th class="col-actions">操作</th>
              </tr>
            </thead>
            <tbody>
              ${list.map((v) => {
                const st = v.source_type || 'git';
                const sm = SOURCE_LABELS[st] || SOURCE_LABELS.git;
                const busy = ctx.ui.busyKey === `verify:${v.id}`;
                const hostMachine = v.artifact_machine_id ? machines.find((m) => m.id === v.artifact_machine_id) : null;
                const locText = st === 'git'
                  ? `${v.repo_url} (${v.git_ref})`
                  : `${hostMachine ? `[${hostMachine.name}] ` : '[控制面] '}${v.artifact_path || '—'}`;
                const fp = v.sha256 ? `sha256:${v.sha256.slice(0, 12)}` : (v.resolved_sha ? `git:${v.resolved_sha.slice(0, 12)}` : '未生成');
                const vBadge = v.verify_status === 'ok'
                  ? statusTag('校验通过', 'success')
                  : v.verify_status === 'error'
                    ? statusTag('校验异常', 'error')
                    : neutralTag('待校验');

                return `
                  <tr>
                    <td>
                      <div class="fw-500 flex-row flex-wrap" style="gap:6px;">
                        ${neutralTag(COMP_LABELS[v.component] || v.component)}
                        <button type="button" class="cell-primary-link fw-500" data-open-comp-detail="${escapeHtml(v.id)}">${escapeHtml(v.name)}</button>
                        ${v.is_default ? statusTag('默认', 'navy', false) : ''}
                      </div>
                      ${v.notes ? `<div class="cell-sub truncate" style="max-width:260px;">${escapeHtml(v.notes)}</div>` : ''}
                    </td>
                    <td>
                      <div class="flex-row flex-wrap" style="gap:6px;">
                        ${statusTag(sm.label, sm.tone, false)}
                        ${v.has_git_history ? statusTag('含 Git 历史', 'success', false) : ''}
                      </div>
                      <div class="cell-sub font-mono truncate" style="max-width:280px;" title="${escapeHtml(locText)}">${escapeHtml(locText)}</div>
                    </td>
                    <td class="font-mono text-xs">
                      <div title="${escapeHtml(v.sha256 || v.resolved_sha || '')}">${escapeHtml(fp)}</div>
                      <div class="cell-sub">${st === 'git' ? (v.resolved_at ? fmtDate(v.resolved_at) : '—') : fmtBytes(v.size_bytes)}</div>
                    </td>
                    <td>
                      <div>${vBadge}</div>
                      ${v.verify_detail ? `<div class="cell-sub truncate" style="max-width:200px;" title="${escapeHtml(v.verify_detail)}">${escapeHtml(v.verify_detail)}</div>` : ''}
                    </td>
                    <td>
                      <button type="button" class="switch-track" role="switch" aria-checked="${v.is_default}" data-set-default-comp="${escapeHtml(v.id)}" title="设为默认版本">
                        <span class="switch-thumb"></span>
                      </button>
                    </td>
                    <td class="col-actions">
                      <div class="row-actions">
                        <button type="button" class="btn btn-sm" ${busy ? 'disabled' : ''} data-verify-comp="${escapeHtml(v.id)}">${busy ? '校验中…' : '校验'}</button>
                        <button type="button" class="btn btn-sm" data-open-comp-form="${escapeHtml(v.id)}" data-comp-kind="${escapeHtml(v.component)}">编辑</button>
                        ${renderRowMoreMenu({
                          menuId: `comp:${v.id}`,
                          openMenuId: ctx.ui.openRowMenuId,
                          items: [
                            { label: '拉出本地 Git 演化分支', attrs: `data-open-init-evo-ws="${escapeHtml(v.id)}"` },
                            st === 'git' ? { label: '同步到本地代码缓存', attrs: `data-sync-comp-local="${escapeHtml(v.id)}"` } : null,
                            { label: '查看校验详情', attrs: `data-open-comp-detail="${escapeHtml(v.id)}"` },
                            { label: '删除组件版本', danger: true, attrs: `data-confirm-delete="component" data-target-id="${escapeHtml(v.id)}" data-target-name="${escapeHtml(v.name)}"` },
                          ],
                        })}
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
  `;
}

function renderImagesTab(ctx) {
  const images = ctx.data.baseImages || [];
  const machines = (ctx.data.machines || []).filter((m) => m.auth_status !== 'forbidden');
  const checkMachineId = ctx.ui.imgCheckMachineId || machines[0]?.id || '';
  const imgCheckMap = ctx.ui.imgCheckResults || {};
  const machineOpts = machines.map((m) => ({ value: m.id, label: m.name, sub: m.backend }));

  return `
    <div class="card-l2">
      <div class="panel-layer2">
        <div class="filter-left flex-wrap" style="gap:8px;">
          <span class="text-xs text-subtle">核验目标算力机：</span>
          ${renderAdaptivePills({
            pickerId: 'comp-img-check-machine',
            options: machineOpts,
            value: checkMachineId,
            actionAttr: 'img-check-machine-pill',
            mode: 'toolbar',
            pickerState: ctx.ui.pickers,
            allOption: false,
          })}
          <button type="button" class="btn btn-sm" ${ctx.ui.busyKey === 'check-imgs' || !checkMachineId ? 'disabled' : ''} data-exec-check-images="1">
            ${icon('shieldCheck', 13)} ${ctx.ui.busyKey === 'check-imgs' ? '核验中…' : '检测节点就绪态'}
          </button>
        </div>
        <div class="filter-right flex-wrap" style="gap:6px;">
          <button type="button" class="btn btn-sm" ${!checkMachineId ? 'disabled' : ''} data-open-scan-images="1">${icon('search', 13)} 扫描算力机镜像</button>
          <button type="button" class="btn btn-sm" ${!checkMachineId ? 'disabled' : ''} data-open-load-tar="1">${icon('upload', 13)} 离线导入 .tar</button>
        </div>
      </div>

      ${images.length === 0 ? emptyState({
        title: '尚未登记基础运行镜像（0）',
        description: '离线环境下建议点击「扫描算力机镜像」一键发现目标机已有 Docker 镜像，或通过「离线导入 .tar」执行 docker load。',
        actionHtml: `
          <div class="flex-row" style="gap:8px;">
            <button type="button" class="btn" ${!checkMachineId ? 'disabled' : ''} data-open-scan-images="1">${icon('search', 14)} 扫描算力机镜像</button>
            <button type="button" class="btn" ${!checkMachineId ? 'disabled' : ''} data-open-load-tar="1">离线导入 .tar</button>
          </div>
        `,
      }) : `
        <div class="table-scroll" data-scroll-key="comp-images">
          <table class="data-table">
            <thead>
              <tr>
                <th>名称 / 镜像坐标</th>
                <th>后端 / 用途 / 来源</th>
                <th>默认</th>
                <th>目标节点本地状态</th>
                <th>备注</th>
                <th class="col-actions">操作</th>
              </tr>
            </thead>
            <tbody>
              ${images.map((img) => {
                const chk = imgCheckMap[img.image_uri];
                const nodeStatus = chk
                  ? (chk.exists ? statusTag(`已就绪 (${chk.size})`, 'success') : statusTag('节点缺失（需 docker load）', 'warning'))
                  : (img.size_label ? neutralTag(`已登记 · ${img.size_label}`) : neutralTag('未检测'));
                return `
                  <tr>
                    <td>
                      <div class="fw-500 flex-row" style="gap:6px;">
                        <span>${escapeHtml(img.name)}</span>
                        ${img.is_default ? statusTag('默认', 'navy', false) : ''}
                      </div>
                      <div class="cell-sub font-mono truncate" style="max-width:340px;" title="${escapeHtml(img.image_uri)}">${escapeHtml(img.image_uri)}</div>
                    </td>
                    <td>
                      <div class="flex-row flex-wrap" style="gap:4px;">
                        ${neutralTag(img.backend)}
                        ${neutralTag(ROLE_LABELS[img.image_role] || img.image_role)}
                        ${neutralTag(IMG_SOURCE_LABELS[img.source_type] || '手动登记')}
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
    `;
}

function renderOfflineEnvsTab(ctx) {
  const envs = ctx.data.offlineEnvs || [];
  const machines = (ctx.data.machines || []).filter((m) => m.auth_status !== 'forbidden');
  const deployMid = ctx.ui.envDeployMachineId || machines[0]?.id || '';
  const machineOpts = machines.map((m) => ({ value: m.id, label: m.name, sub: m.backend }));

  return `
    <div class="card-l2">
      <div class="panel-layer2">
        <div class="filter-left flex-wrap" style="gap:8px;">
          <span class="text-xs text-subtle">离线部署目标机：</span>
          ${renderAdaptivePills({
            pickerId: 'comp-env-deploy-machine',
            options: machineOpts,
            value: deployMid,
            actionAttr: 'env-deploy-machine-pill',
            mode: 'toolbar',
            pickerState: ctx.ui.pickers,
            allOption: false,
          })}
        </div>
        <div class="filter-right flex-wrap" style="gap:6px;">
          <button type="button" class="btn btn-sm" data-open-oenv-form="new" data-oenv-kind="docker_image_python">${icon('plus', 13)} 镜像内置 Python</button>
          <button type="button" class="btn btn-sm" data-open-oenv-form="new" data-oenv-kind="prebuilt_python">${icon('plus', 13)} 绑定节点预装 Python</button>
        </div>
      </div>

      ${envs.length === 0 ? emptyState({
        title: '尚未配置离线 Python 运行依赖（0）',
        description: '断网节点执行 Evalith 评测需 Python >= 3.11 与轻量依赖包。支持复用镜像内置 Python、上传离线 Wheelhouse 或绑定节点预装 Python。',
        actionHtml: `
          <div class="flex-row flex-wrap" style="gap:8px;">
            <button type="button" class="btn" data-open-oenv-form="new" data-oenv-kind="docker_image_python">${icon('plus', 14)} 使用镜像内置 Python</button>
            <button type="button" class="btn" data-open-oenv-form="new" data-oenv-kind="prebuilt_python">绑定节点预装 Python</button>
          </div>
        `,
      }) : `
        <div class="table-scroll" data-scroll-key="comp-offline-envs">
          <table class="data-table">
            <thead>
              <tr>
                <th>依赖环境名称 / 路径</th>
                <th>类型 / Python / 架构</th>
                <th>包清单与校验</th>
                <th>默认</th>
                <th class="col-actions">操作</th>
              </tr>
            </thead>
            <tbody>
              ${envs.map((e) => {
                const vBusy = ctx.ui.busyKey === `verify-oenv:${e.id}`;
                const dBusy = ctx.ui.busyKey === `deploy-oenv:${e.id}`;
                const vTag = e.verify_status === 'ok'
                  ? statusTag('校验通过', 'success')
                  : e.verify_status === 'error'
                    ? statusTag('校验异常', 'error')
                    : neutralTag('待校验');
                return `
                  <tr>
                    <td>
                      <div class="fw-500 flex-row" style="gap:6px;">
                        <button type="button" class="cell-primary-link fw-500" data-open-oenv-detail="${escapeHtml(e.id)}">${escapeHtml(e.name)}</button>
                        ${e.is_default ? statusTag('默认', 'navy', false) : ''}
                      </div>
                      <div class="cell-sub font-mono truncate" style="max-width:340px;" title="${escapeHtml(e.path)}">
                        ${e.machine_name ? `[${escapeHtml(e.machine_name)}] ` : '[控制面] '}${escapeHtml(e.path)}
                      </div>
                    </td>
                    <td>
                      <div class="flex-row flex-wrap" style="gap:4px;">
                        ${neutralTag(ENV_KIND_LABELS[e.env_kind] || e.env_kind)}
                        ${neutralTag(`Py ${e.python_version}`)}
                        ${neutralTag(e.arch)}
                      </div>
                      <div class="cell-sub font-mono">${fmtBytes(e.size_bytes)}</div>
                    </td>
                    <td>
                      <div class="flex-row" style="gap:6px;">
                        ${vTag}
                        <span class="text-xs text-muted">${escapeHtml(e.packages_summary || '')}</span>
                      </div>
                      ${e.verify_detail ? `<div class="cell-sub truncate" style="max-width:240px;" title="${escapeHtml(e.verify_detail)}">${escapeHtml(e.verify_detail)}</div>` : ''}
                    </td>
                    <td>
                      <button type="button" class="switch-track" role="switch" aria-checked="${e.is_default}" data-set-default-oenv="${escapeHtml(e.id)}">
                        <span class="switch-thumb"></span>
                      </button>
                    </td>
                    <td class="col-actions">
                      <div class="row-actions">
                        <button type="button" class="btn btn-sm" ${dBusy || !deployMid ? 'disabled' : ''} data-deploy-oenv="${escapeHtml(e.id)}">${dBusy ? '部署中…' : '离线部署'}</button>
                        <button type="button" class="btn btn-sm" data-open-oenv-form="${escapeHtml(e.id)}">编辑</button>
                        ${renderRowMoreMenu({
                          menuId: `oenv:${e.id}`,
                          openMenuId: ctx.ui.openRowMenuId,
                          items: [
                            { label: vBusy ? '正在校验…' : '完整性校验', disabled: vBusy, attrs: `data-verify-oenv="${escapeHtml(e.id)}"` },
                            { label: '查看核验详情', attrs: `data-open-oenv-detail="${escapeHtml(e.id)}"` },
                            { label: '删除离线依赖', danger: true, attrs: `data-confirm-delete="offline_env" data-target-id="${escapeHtml(e.id)}" data-target-name="${escapeHtml(e.name)}"` },
                          ],
                        })}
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
  `;
}

function renderReadinessTab(ctx) {
  const machines = (ctx.data.machines || []).filter((m) => m.auth_status !== 'forbidden');
  const mid = ctx.ui.readinessMachineId || machines[0]?.id || '';
  const result = mid ? (ctx.ui.readinessResults || {})[mid] : null;
  const machineOpts = machines.map((m) => ({ value: m.id, label: m.name, sub: m.backend }));

  return `
    <div class="card-l2">
      <div class="panel-layer2">
        <div class="filter-left flex-wrap" style="gap:8px;">
          <span class="text-xs text-subtle">巡检目标算力机：</span>
          ${renderAdaptivePills({
            pickerId: 'comp-readiness-machine',
            options: machineOpts,
            value: mid,
            actionAttr: 'readiness-machine-pill',
            mode: 'toolbar',
            pickerState: ctx.ui.pickers,
            allOption: false,
          })}
        </div>
        <div class="filter-right">
          ${result
            ? (result.overallReady ? statusTag('该节点已具备全离线执行能力', 'success') : statusTag('存在离线缺项，请按下方指引补齐', 'warning'))
            : `<span class="text-xs text-subtle">只读巡检，不修改目标机业务进程</span>`}
        </div>
      </div>

      ${!result ? emptyState({
        iconName: 'shieldCheck',
        title: '尚未对该节点执行离线就绪巡检',
        description: '点击右上角「执行离线就绪巡检」，一键核验目标算力机 SSH 工作区、本地基础镜像、Evalith 离线 Python 环境、三组件制品与模型权重。',
      }) : `
        <div class="table-scroll" data-scroll-key="comp-readiness">
          <table class="data-table">
            <thead>
              <tr>
                <th style="width:240px;">核验项</th>
                <th style="width:120px;">状态</th>
                <th>实测详情</th>
                <th class="col-actions">直达处理</th>
              </tr>
            </thead>
            <tbody>
              ${(result.checks || []).map((c) => {
                const tag = c.status === 'ok'
                  ? statusTag('已就绪', 'success')
                  : c.status === 'error'
                    ? statusTag('缺失/阻断', 'error')
                    : c.status === 'warning'
                      ? statusTag('需补齐', 'warning')
                      : neutralTag('可选');
                let quickBtn = '<span class="text-xs text-subtle">—</span>';
                if (c.key === 'docker' && c.status !== 'ok') quickBtn = `<button type="button" class="btn btn-sm" data-comp-tab="images">去导入镜像</button>`;
                else if (c.key === 'evalith_py' && c.status !== 'ok') quickBtn = `<button type="button" class="btn btn-sm" data-comp-tab="offline_envs">去部署依赖</button>`;
                else if (c.key === 'components' && c.status !== 'ok') quickBtn = `<button type="button" class="btn btn-sm" data-comp-tab="packages">去导入组件</button>`;
                else if (c.key === 'weights' && c.status !== 'ok') quickBtn = `<button type="button" class="btn btn-sm" data-nav="weights">去扫描权重</button>`;
                else if (c.key === 'ai_models') quickBtn = `<button type="button" class="btn btn-sm" data-nav="ai-models">查看 AI 模型</button>`;
                return `
                  <tr>
                    <td class="fw-500">${escapeHtml(c.label)}</td>
                    <td>${tag}</td>
                    <td class="text-xs text-muted">${escapeHtml(c.detail)}</td>
                    <td class="col-actions">${quickBtn}</td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      `}
    </div>
  `;
}

export function renderComponents(ctx) {
  if (ctx.ui.compSubpage) {
    return renderCompSubpage(ctx, ctx.ui.compSubpage);
  }

  const tab = ctx.ui.compTab || 'packages';
  const activeTab = ['packages', 'images', 'offline_envs', 'readiness'].includes(tab) ? tab : 'packages';
  const versions = ctx.data.componentVersions || [];
  const images = ctx.data.baseImages || [];
  const offlineEnvs = ctx.data.offlineEnvs || [];
  const machines = (ctx.data.machines || []).filter((m) => m.auth_status !== 'forbidden');
  const readinessMid = ctx.ui.readinessMachineId || machines[0]?.id || '';
  const readinessBusy = ctx.ui.busyKey === `readiness:${readinessMid}`;

  const primaryCta = activeTab === 'packages'
    ? `<button type="button" class="btn btn-primary" data-open-comp-form="new" data-comp-kind="${ctx.ui.compKindFilter && ctx.ui.compKindFilter !== 'all' ? escapeHtml(ctx.ui.compKindFilter) : 'xengine'}" data-comp-source="offline_archive">${icon('upload', 14)} 上传离线组件包</button>`
    : activeTab === 'images'
      ? `<button type="button" class="btn btn-primary" data-open-image-form="new">${icon('plus', 14)} 登记基础镜像</button>`
      : activeTab === 'offline_envs'
        ? `<button type="button" class="btn btn-primary" data-open-oenv-form="new" data-oenv-kind="wheelhouse_archive">${icon('upload', 14)} 上传 Wheelhouse 离线包</button>`
        : `<button type="button" class="btn btn-primary" ${readinessBusy || !readinessMid ? 'disabled' : ''} data-exec-readiness="${escapeHtml(readinessMid)}">${icon('shieldCheck', 14)} ${readinessBusy ? '巡检中…' : '执行离线就绪巡检'}</button>`;

  return `
    <div class="page-subnav">
      <div class="pill-tabs" role="tablist">
        <button type="button" class="pill-tab ${activeTab === 'packages' ? 'active' : ''}" data-comp-tab="packages">
          引擎与工具包 <span class="tab-count font-mono">${versions.length}</span>
        </button>
        <button type="button" class="pill-tab ${activeTab === 'images' ? 'active' : ''}" data-comp-tab="images">
          基础运行镜像 <span class="tab-count font-mono">${images.length}</span>
        </button>
        <button type="button" class="pill-tab ${activeTab === 'offline_envs' ? 'active' : ''}" data-comp-tab="offline_envs">
          离线运行依赖 <span class="tab-count font-mono">${offlineEnvs.length}</span>
        </button>
        <button type="button" class="pill-tab ${activeTab === 'readiness' ? 'active' : ''}" data-comp-tab="readiness">
          节点离线就绪巡检
        </button>
      </div>
      <div class="flex-row" style="gap:8px;">
        ${primaryCta}
      </div>
    </div>

    <div class="page-body">
      ${activeTab === 'packages' ? renderPackagesTab(ctx)
        : activeTab === 'images' ? renderImagesTab(ctx)
        : activeTab === 'offline_envs' ? renderOfflineEnvsTab(ctx)
        : renderReadinessTab(ctx)}
    </div>
  `;
}
