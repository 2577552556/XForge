// 组件与环境 (#components) — 离线交付一等公民
// 4 大 Tab + 6 个全宽独立子界面（组件包 / 演化分支初始化 / 基础镜像 / 镜像扫描 / tar 加载 / 离线运行依赖含编辑）
// 全量可视化列举选择、单视口唯一 .btn-primary、表格行内动作 <= 3、零裸色
import { icon } from '../components/icons.js';
import { describeXengineVersion } from '../components/perfCompare.js';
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
  remote_path: { label: '节点固化快照', tone: 'success' },
  git: { label: '远端 Git', tone: 'neutral' },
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
        parent_version_id: existing.parent_version_id || '',
        git_branch: existing.git_branch || '',
        lineage_status: existing.lineage_status || 'active',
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
      parent_version_id: opts.parentId || '',
      git_branch: '',
      lineage_status: 'active',
      is_default: false,
      notes: '',
      auto_resolve: true,
    };
  }

  if (mode === 'init-evo-ws') {
    const cv = (ctx.data.componentVersions || []).find((x) => x.id === opts.compId);
    const shortTag = new Date().toISOString().slice(5, 10).replace('-', '');
    const defBranch = `${cv?.component || 'xengine'}-opt-${shortTag}`;
    return {
      mode: 'init-evo-ws',
      component_version_id: cv?.id || '',
      compName: cv?.name || '组件版本',
      parentSha: (cv?.git_head_sha || cv?.resolved_sha || '').slice(0, 8),
      branch_name: defBranch,
      version_name: `${cv?.name || 'XEngine'} · 分叉 ${defBranch}`,
      register_component_version: true,
      machine_id: cv?.artifact_machine_id || '',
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

              <div class="form-grid-2">
                <div class="field-group">
                  <label class="field-label">谱系派生父版本（可选，留空作为独立根节点）</label>
                  ${renderAdaptivePills({
                    pickerId: 'comp-form-parent',
                    options: (ctx.data.componentVersions || [])
                      .filter((cv) => cv.component === f.component && cv.id !== f.editId)
                      .map((cv) => ({
                        value: cv.id,
                        label: cv.name,
                        sub: (cv.git_head_sha || cv.resolved_sha || '').slice(0, 8),
                      })),
                    value: f.parent_version_id || '',
                    actionAttr: 'sp-pick',
                    actionPrefix: 'compSubpage:parent_version_id:',
                    mode: 'inline',
                    pickerState: ctx.ui.pickers,
                    allOption: { value: '', label: '无父节点（作为根基线）' },
                  })}
                </div>
                <div class="field-group">
                  <label class="field-label">Git 分支标识（可选）</label>
                  <input class="input-field font-mono" type="text" value="${escapeHtml(f.git_branch || '')}" placeholder="如 builtin 或 xforge/evolve/r2-opt" data-focus-key="comp:git_branch" data-sp-form="compSubpage" data-sp-field="git_branch" />
                </div>
              </div>

              ${isEdit ? `
                <div class="field-group">
                  <label class="field-label">分支演进状态</label>
                  ${renderChoicePills({
                    value: f.lineage_status || 'active',
                    actionAttr: 'sp-pick',
                    actionPrefix: 'compSubpage:lineage_status:',
                    options: [
                      { value: 'active', label: '活跃分支 / 主干' },
                      { value: 'promoted', label: '已晋级主线' },
                      { value: 'reverted', label: '无效方案 · 已回滚旁支' },
                    ],
                  })}
                </div>
              ` : ''}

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
          backLabel: '返回组件谱系树',
          backAttr: 'close-comp-subpage',
          title: `基于父版本创建 Git 演化分叉 · ${f.compName}`,
          badgeHtml: f.parentSha ? statusTag(`父节点 ${f.parentSha}`, 'navy', false) : '',
        })}
        <div class="eng-section" style="margin:0;">
          <div class="eng-section-body flex-col" style="gap:14px;">
            <div class="card-l3 text-xs text-muted">将以父版本 <strong>${escapeHtml(f.compName)}</strong> 为基准创建独立 Git 演化工作区，自动打上 <code>xforge-base</code> 锚点并切出新分支 <code>xforge/evolve/&lt;简称&gt;</code>，挂入当前组件 Git 谱系树供下一轮调优与跨分叉 Diff 对比。</div>
            <div class="form-grid-2">
              <div class="field-group">
                <label class="field-label">新演化分支简称 *</label>
                <input class="input-field font-mono" type="text" value="${escapeHtml(f.branch_name)}" placeholder="r2-cudagraph-opt" data-focus-key="evows:branch_name" data-sp-form="compSubpage" data-sp-field="branch_name" />
              </div>
              <div class="field-group">
                <label class="field-label">谱系树节点展示名称</label>
                <input class="input-field" type="text" value="${escapeHtml(f.version_name || '')}" placeholder="例如：XEngine R2 · CUDA Graph 分叉" data-focus-key="evows:version_name" data-sp-form="compSubpage" data-sp-field="version_name" />
              </div>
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
            <label class="flex-row" style="gap:8px;cursor:pointer;">
              <input type="checkbox" class="checkbox-ctrl" ${f.register_component_version !== false ? 'checked' : ''} data-sp-check="compSubpage:register_component_version" />
              <span class="text-sm">同步将该演化分叉挂载入组件 Git 谱系树（立即可在优化项目与任务中选用）</span>
            </label>
            ${f.createdResult ? alertBanner({
              tone: 'success',
              title: 'Git 演化分叉工作区已就绪并挂入谱系树',
              fact: `路径：${f.createdResult.repoPath} · 分支：${f.createdResult.branchName} · 父 Commit：${(f.createdResult.baseCommit || '').slice(0, 12)}`,
              actionHtml: `<button type="button" class="btn btn-sm" data-copy="${escapeHtml(f.createdResult.repoPath)}">${icon('copy', 13)} 复制工作区路径</button>`,
            }) : ''}
          </div>
        </div>
        ${renderSubpageFooter({
          primaryHtml: `<button type="button" class="btn btn-primary" ${busy ? 'disabled' : ''} data-submit-init-evo-ws="1">${icon('check', 14)} ${busy ? '创建分叉中…' : '创建 Git 演化分叉'}</button>`,
          cancelLabel: f.createdResult ? '返回谱系树查看' : '取消',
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

// ── DFS Topological Lineage Clustering & Zero-Crossing Orthogonal Rounded SVG Rails (D5) ──
function shortGitSha(v) {
  const raw = (v?.git_head_sha || v?.base_commit || v?.resolved_sha || '').trim();
  if (!raw) return '未解析';
  return raw.slice(0, 8);
}

function buildComponentLineageNodes(compVersions, ctx) {
  const campaigns = ctx.data.campaigns || [];
  const tasks = ctx.data.tasks || [];
  const receipts = ctx.data.receipts || [];
  const byId = new Map(compVersions.map((v) => [v.id, v]));

  // Enrich each version with live campaign bindings & best ReceiptV1 benchmark anchor
  const metaById = new Map();
  compVersions.forEach((v) => {
    const colKey = `${v.component}_version_id`;
    const boundCamps = campaigns.filter((c) => c[colKey] === v.id);
    const vTasks = tasks.filter((t) => t[colKey] === v.id || t.locked_versions?.[v.component]?.id === v.id);
    const taskIds = new Set(vTasks.map((t) => t.id));
    const vSha7 = (v.git_head_sha || v.resolved_sha || '').slice(0, 7);
    const vReceipts = receipts.filter(
      (r) => (r.taskId && taskIds.has(r.taskId))
        || r.lockedVersions?.[v.component]?.id === v.id
        || (vSha7.length >= 7 && String(r.version || '').includes(vSha7)),
    );
    const passRcp = vReceipts.find((r) => r.gatesPassed === true) || vReceipts[0] || null;
    const pm = passRcp?.primaryMetrics || {};
    const tpot = pm.tpotP50Ms ?? pm.tpotMeanMs ?? null;
    const tps = pm.throughputTps ?? pm.c32OutputTps ?? pm.outputTps ?? null;
    const isReverted = v.lineage_status === 'reverted';
    const isPromoted = v.lineage_status === 'promoted' || boundCamps.length > 0;
    metaById.set(v.id, {
      boundCamps,
      vTasks,
      bestReceipt: passRcp,
      tpot,
      tps,
      isReverted,
      isPromoted,
    });
  });

  // Build cycle-safe parent -> children adjacency lists
  const kidsMap = new Map();
  const validParentOf = new Map();
  compVersions.forEach((v) => {
    let pid = (v.parent_version_id || '').trim();
    if (!pid || pid === v.id || !byId.has(pid)) {
      pid = '';
    } else {
      // Guard against cycles
      const seen = new Set([v.id]);
      let cur = pid;
      while (cur) {
        if (seen.has(cur)) {
          pid = '';
          break;
        }
        seen.add(cur);
        cur = ((byId.get(cur)?.parent_version_id) || '').trim();
        if (!byId.has(cur)) break;
      }
    }
    validParentOf.set(v.id, pid);
    if (pid) {
      if (!kidsMap.has(pid)) kidsMap.set(pid, []);
      kidsMap.get(pid).push(v);
    }
  });

  const sortPriority = (v) => {
    const m = metaById.get(v.id);
    const hasKids = (kidsMap.get(v.id) || []).length > 0;
    if (m?.isReverted) return 90;
    if (m?.isPromoted) return 10;
    if (v.is_default) return 15;
    if (hasKids) return 18;
    if ((v.source_type || 'git') !== 'git') return 25;
    return 45;
  };

  const cmpNodes = (a, b) => {
    const pa = sortPriority(a);
    const pb = sortPriority(b);
    if (pa !== pb) return pa - pb;
    return String(a.created_at || '').localeCompare(String(b.created_at || ''));
  };

  const roots = compVersions.filter((v) => !validParentOf.get(v.id)).sort(cmpNodes);
  kidsMap.forEach((arr) => arr.sort(cmpNodes));

  const ordered = [];
  const visit = (v, depth, ancestorContinues, isLastSibling) => {
    const kids = kidsMap.get(v.id) || [];
    const m = metaById.get(v.id);
    const pid = validParentOf.get(v.id);
    const parentNode = pid ? byId.get(pid) : null;
    const tone = m.isReverted
      ? 'reverted'
      : m.isPromoted
        ? 'success'
        : (v.is_default || (v.source_type || 'git') !== 'git')
          ? 'primary'
          : 'neutral';

    ordered.push({
      v,
      parentNode,
      depth,
      childrenCount: kids.length,
      ancestorContinues: [...ancestorContinues],
      isLastSibling,
      hasChildren: kids.length > 0,
      tone,
      ...m,
    });

    kids.forEach((child, idx) => {
      const nextAnc = depth === 0 ? [] : [...ancestorContinues, !isLastSibling];
      visit(child, depth + 1, nextAnc, idx === kids.length - 1);
    });
  };

  roots.forEach((r, idx) => visit(r, 0, [], idx === roots.length - 1));
  return ordered;
}

function renderLineageRowSvg(item) {
  const step = 18;
  const h = 54;
  const cy = 27;
  const d = item.depth;
  const w = (d + 1) * step + 6;
  const nodeX = d * step + 10;
  const strokeCol = item.tone === 'success'
    ? 'var(--c-success-ink)'
    : item.tone === 'primary'
      ? 'var(--c-primary)'
      : item.tone === 'reverted'
        ? 'var(--c-error-ink)'
        : 'var(--c-ink-4)';

  let svg = '';
  // Columns 0 .. d-2: vertical continuation rails for outer open branches
  item.ancestorContinues.forEach((cont, colIdx) => {
    if (cont) {
      const cx = colIdx * step + 10;
      svg += `<line x1="${cx}" y1="0" x2="${cx}" y2="${h}" stroke="var(--c-border)" stroke-width="1.6" />`;
    }
  });

  // Column d-1 -> d: orthogonal rounded 90-deg fork elbow (rx = 6px, zero crossing)
  if (d > 0) {
    const parentX = (d - 1) * step + 10;
    const dash = item.isReverted ? 'stroke-dasharray="3 2"' : '';
    if (!item.isLastSibling) {
      svg += `<line x1="${parentX}" y1="0" x2="${parentX}" y2="${h}" stroke="var(--c-border)" stroke-width="1.6" />`;
    }
    svg += `<path d="M ${parentX} 0 V ${cy - 6} Q ${parentX} ${cy}, ${parentX + 6} ${cy} H ${nodeX}" fill="none" stroke="${strokeCol}" stroke-width="1.6" ${dash} />`;
  }

  // Downward trunk segment from current node if it has child forks below
  if (item.hasChildren) {
    svg += `<line x1="${nodeX}" y1="${cy}" x2="${nodeX}" y2="${h}" stroke="var(--c-border)" stroke-width="1.6" />`;
  }

  // D2 8px Commit Node Ring / Core
  if (item.tone === 'reverted') {
    svg += `<circle cx="${nodeX}" cy="${cy}" r="4.2" fill="var(--c-surface)" stroke="var(--c-error-ink)" stroke-width="1.8" />`;
  } else if (item.tone === 'neutral') {
    svg += `<circle cx="${nodeX}" cy="${cy}" r="4.2" fill="var(--c-surface)" stroke="var(--c-ink-3)" stroke-width="1.8" />`;
  } else {
    svg += `<circle cx="${nodeX}" cy="${cy}" r="4.6" fill="${strokeCol}" stroke="var(--c-surface)" stroke-width="1.8" />`;
  }

  return `<svg class="comp-tree-svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true">${svg}</svg>`;
}

function renderPackagesTab(ctx) {
  const versions = ctx.data.componentVersions || [];
  const machines = ctx.data.machines || [];
  const activeComp = ['xengine', 'evalith', 'evolith'].includes(ctx.ui.compKindFilter)
    ? ctx.ui.compKindFilter
    : 'xengine';
  const lineageFilter = ctx.ui.compLineageFilter || 'all';
  const compAll = versions.filter((v) => v.component === activeComp);
  const compActive = compAll.filter((v) => v.lineage_status !== 'reverted');
  const compReverted = compAll.filter((v) => v.lineage_status === 'reverted');

  const filteredRaw = lineageFilter === 'active'
    ? compActive
    : lineageFilter === 'reverted'
      ? compReverted
      : compAll;

  const treeRows = buildComponentLineageNodes(filteredRaw, ctx);
  const forkCount = compAll.filter((v) => Boolean((v.parent_version_id || '').trim())).length;
  const checkedIds = (ctx.ui.compCompareIds || []).filter((id) => compAll.some((v) => v.id === id));
  const syncBusy = ctx.ui.busyKey === 'sync-lineage';

  let cmpBtnHtml = '';
  if (checkedIds.length === 2) {
    const va = compAll.find((v) => v.id === checkedIds[0]);
    const vb = compAll.find((v) => v.id === checkedIds[1]);
    cmpBtnHtml = `
      <button type="button" class="btn btn-sm" data-compare-comp-forks="${escapeHtml(`${va.id}:${vb.id}`)}">
        对比所选两分叉 (<span class="font-mono">${escapeHtml(shortGitSha(va))} ↔ ${escapeHtml(shortGitSha(vb))}</span>)
      </button>
      <button type="button" class="btn btn-sm" data-clear-comp-compare="1">清除勾选</button>
    `;
  }

  return `
    <div class="card-l2">
      <div class="panel-layer1">
        <div class="underline-tabs" role="tablist">
          ${[
            ['xengine', 'XEngine 引擎', versions.filter((v) => v.component === 'xengine').length],
            ['evalith', 'Evalith 裁判', versions.filter((v) => v.component === 'evalith').length],
            ['evolith', 'Evolith 优化器', versions.filter((v) => v.component === 'evolith').length],
          ].map(([k, lbl, cnt]) => `
            <button type="button" class="underline-tab ${activeComp === k ? 'active' : ''}" data-comp-kind-filter="${k}">
              ${lbl} <span class="tab-count font-mono">${cnt}</span>
            </button>
          `).join('')}
        </div>
        <div class="layer1-summary font-mono">
          <span><strong>${compActive.length}</strong> 活跃节点</span>
          <span><strong>${forkCount}</strong> 派生分叉</span>
          ${compReverted.length ? `<span><strong>${compReverted.length}</strong> 已回滚</span>` : ''}
        </div>
      </div>

      <div class="panel-layer2">
        <div class="filter-left flex-wrap" style="gap:8px;">
          ${renderChoicePills({
            size: 'sm',
            value: lineageFilter,
            actionAttr: 'comp-lineage-filter',
            options: [
              { value: 'all', label: '全部谱系节点', count: compAll.length },
              { value: 'active', label: '仅主线与活跃分叉', count: compActive.length },
              { value: 'reverted', label: '已回滚旁支', count: compReverted.length },
            ],
          })}
          <span class="text-xs text-subtle">${checkedIds.length === 1 ? '再勾选 1 个分叉即可横向对比源码 Diff' : '勾选任意 2 个节点可跨分叉横向对比 Diff'}</span>
        </div>
        <div class="filter-right flex-wrap" style="gap:6px;">
          ${cmpBtnHtml}
          <button type="button" class="btn btn-sm" ${syncBusy ? 'disabled' : ''} data-sync-comp-lineage="${escapeHtml(activeComp)}">${icon('refresh', 13)} ${syncBusy ? '同步谱系中…' : '同步 Git 谱系'}</button>
          <button type="button" class="btn btn-sm" ${ctx.ui.busyKey === 'load-builtin' ? 'disabled' : ''} data-load-builtin-comps="1">${ctx.ui.busyKey === 'load-builtin' ? '载入中…' : '载入内置版本'}</button>
          <button type="button" class="btn btn-sm" data-open-comp-form="new" data-comp-kind="${escapeHtml(activeComp)}" data-comp-source="local_path">${icon('plus', 13)} 登记本地路径 / Git</button>
        </div>
      </div>

      ${treeRows.length === 0 ? emptyState({
        title: lineageFilter !== 'all' ? '当前筛选条件下暂无版本节点（0）' : `尚未导入 ${COMP_LABELS[activeComp]} 版本（0）`,
        description: lineageFilter !== 'all'
          ? '可切换回「全部谱系节点」查看完整组件 Git 演化树。'
          : '支持上传 .tar.gz / .zip / .bundle 离线源码包，或一键载入内置基准目录。',
        actionHtml: lineageFilter !== 'all'
          ? `<button type="button" class="btn" data-comp-lineage-filter="all">清除筛选查看全部 (${compAll.length})</button>`
          : `
            <div class="flex-row" style="gap:8px;">
              <button type="button" class="btn" data-load-builtin-comps="1">${icon('refresh', 14)} 载入内置版本</button>
              <button type="button" class="btn" data-open-comp-form="new" data-comp-kind="${escapeHtml(activeComp)}" data-comp-source="local_path">登记本地路径</button>
            </div>
          `,
      }) : `
        <div class="table-scroll" data-scroll-key="comp-packages">
          <table class="data-table comp-lineage-table">
            <thead>
              <tr>
                <th style="width:40%;">谱系拓扑轨线 / 版本与分支</th>
                <th style="width:21%;">Git 坐标与相对父版增量</th>
                <th style="width:18%;">绑定项目与实测标尺</th>
                <th style="width:52px;">默认</th>
                <th class="col-actions" style="width:162px;">操作</th>
              </tr>
            </thead>
            <tbody>
              ${treeRows.map((item) => {
                const v = item.v;
                const st = v.source_type || 'git';
                const busy = ctx.ui.busyKey === `verify:${v.id}`;
                const isChecked = checkedIds.includes(v.id);
                const hostMachine = v.artifact_machine_id ? machines.find((m) => m.id === v.artifact_machine_id) : null;
                const branchText = v.git_branch || (st === 'git' ? `origin/${v.git_ref || 'main'}` : (v.git_ref || 'builtin'));
                const hostTag = st === 'git' ? '远端仓库' : (hostMachine ? hostMachine.name : '控制面');
                const headSha = shortGitSha(v);
                const parentNode = item.parentNode || (v.parent_version_id ? versions.find((x) => x.id === v.parent_version_id) : null);
                const parentSha = parentNode ? shortGitSha(parentNode) : '';

                // Up to 2 concise badges per row: round provenance + status/gain (U4.2: <= 3 tags)
                const vInfo = describeXengineVersion(v, ctx);
                const originPill = v.component === 'xengine'
                  ? statusTag(vInfo.badge, vInfo.badgeTone, false)
                  : '';
                const gainPill = v.component === 'xengine' && vInfo.gainText
                  ? statusTag(vInfo.gainText, vInfo.gainTone, false)
                  : '';
                const primaryBadge = item.isReverted
                  ? statusTag('无效方案 · 已回滚', 'error')
                  : item.boundCamps.length > 0
                    ? statusTag('当前项目绑定', 'success')
                    : (!originPill && v.is_default)
                      ? statusTag('默认基线', 'navy', false)
                      : (!originPill && st === 'git')
                        ? neutralTag('远端 Git')
                        : (!originPill && item.childrenCount > 1)
                          ? statusTag(`1→${item.childrenCount} 分叉锚点`, 'info', false)
                          : (v.verify_status === 'error' ? statusTag('校验异常', 'error') : '');

                const addCnt = Number(v.diff_add_lines || 0);
                const delCnt = Number(v.diff_del_lines || 0);
                const fileCnt = Number(v.changed_files_count || 0);

                let bindingTitle = '未绑定活跃项目';
                let bindingHtml = `<span class="text-muted">未绑定活跃项目</span>`;
                if (item.boundCamps.length > 0) {
                  const c0 = item.boundCamps[0];
                  bindingTitle = c0.name;
                  bindingHtml = `<button type="button" class="cell-primary-link text-xs fw-600 truncate" style="max-width:210px;" data-jump-campaign="${escapeHtml(c0.id)}" title="${escapeHtml(c0.name)}">${escapeHtml(c0.name)}${item.boundCamps.length > 1 ? ` +${item.boundCamps.length - 1}` : ''}</button>`;
                } else if (v.is_default) {
                  bindingHtml = `<span class="text-xs fw-500">全局默认基线${item.childrenCount ? ` (${item.childrenCount} 下游分叉)` : ''}</span>`;
                }

                const metricSub = item.bestReceipt
                  ? `${item.tpot != null ? `TPOT ${item.tpot} ms` : ''}${item.tps != null ? `${item.tpot != null ? ' · ' : ''}${item.tps} tok/s` : ''}${item.bestReceipt.verdictStatus ? ` · ${item.bestReceipt.verdictStatus}` : ''}`
                  : (v.detected_version ? `版本 ${v.detected_version}` : (st !== 'git' && v.size_bytes ? fmtBytes(v.size_bytes) : '—'));

                return `
                  <tr class="${isChecked ? 'row-selected' : ''} ${item.isReverted ? 'comp-row-reverted' : ''}">
                    <td>
                      <div class="comp-tree-cell">
                        <input type="checkbox" class="checkbox-ctrl" ${isChecked ? 'checked' : ''} data-toggle-comp-compare="${escapeHtml(v.id)}" title="勾选与其他分叉横向对比源码 Diff" />
                        ${renderLineageRowSvg(item)}
                        <div style="min-width:0;flex:1;">
                          <div class="flex-row" style="gap:6px;min-width:0;">
                            ${originPill}
                            <button type="button" class="cell-primary-link fw-600 truncate" data-open-comp-detail="${escapeHtml(v.id)}" title="${escapeHtml(v.name)}">${escapeHtml(v.name)}</button>
                            ${gainPill || primaryBadge}
                          </div>
                          <div class="cell-sub font-mono truncate" title="${escapeHtml(`${branchText} · ${hostTag}`)}">
                            ⎇ ${escapeHtml(branchText)} · ${escapeHtml(hostTag)}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td class="font-mono text-xs">
                      <div class="flex-row flex-wrap" style="gap:5px;">
                        ${parentSha ? `<span class="text-subtle">${escapeHtml(parentSha)}</span><span>→</span>` : ''}
                        <strong style="color:var(--c-primary-ink);" title="${escapeHtml(v.git_head_sha || v.resolved_sha || '')}">${escapeHtml(headSha)}</strong>
                        ${(parentNode && (addCnt > 0 || delCnt > 0 || fileCnt > 0))
                          ? `<span class="comp-stat-add">+${addCnt}</span><span class="comp-stat-del">-${delCnt}</span>`
                          : (!parentNode && v.size_bytes ? `<span class="text-subtle">${escapeHtml(fmtBytes(v.size_bytes))}</span>` : '')}
                      </div>
                      <div class="cell-sub truncate" style="max-width:220px;" title="${escapeHtml(parentNode ? `派生自：${parentNode.name}${fileCnt ? ` (${fileCnt} 文件变更)` : ''}` : (v.notes || '根基线节点'))}">
                        ${parentNode
                          ? `父版：${escapeHtml(parentNode.name)}${fileCnt ? ` (${fileCnt} 文件)` : ''}`
                          : (st === 'git' ? '上游 Git 跟踪源' : '根基线节点 (含 .git)')}
                      </div>
                    </td>
                    <td>
                      <div class="truncate" title="${escapeHtml(bindingTitle)}">${bindingHtml}</div>
                      <div class="cell-sub font-mono truncate">${escapeHtml(metricSub || '—')}</div>
                    </td>
                    <td>
                      <button type="button" class="switch-track" role="switch" aria-checked="${v.is_default}" data-set-default-comp="${escapeHtml(v.id)}" title="设为该组件默认版本">
                        <span class="switch-thumb"></span>
                      </button>
                    </td>
                    <td class="col-actions">
                      <div class="row-actions">
                        <button type="button" class="btn btn-sm" data-open-comp-detail="${escapeHtml(v.id)}">查看 Diff</button>
                        <button type="button" class="btn btn-sm" data-open-init-evo-ws="${escapeHtml(v.id)}">分叉</button>
                        ${renderRowMoreMenu({
                          menuId: `comp:${v.id}`,
                          openMenuId: ctx.ui.openRowMenuId,
                          items: [
                            { label: '查看 Git 提交历史与指纹', attrs: `data-open-comp-detail="${escapeHtml(v.id)}" data-comp-detail-tab="commits"` },
                            st === 'git'
                              ? { label: '同步远端源码到本地缓存', attrs: `data-sync-comp-local="${escapeHtml(v.id)}"` }
                              : { label: busy ? '校验中…' : '重新校验与同步谱系', disabled: busy, attrs: `data-verify-comp="${escapeHtml(v.id)}"` },
                            { label: '编辑版本与父节点关联', attrs: `data-open-comp-form="${escapeHtml(v.id)}" data-comp-kind="${escapeHtml(v.component)}"` },
                            item.isReverted
                              ? { label: '恢复为活跃分支', attrs: `data-set-comp-lineage-status="${escapeHtml(v.id)}:active"` }
                              : (!v.is_default ? { label: '标记为无效方案 · 已回滚', attrs: `data-set-comp-lineage-status="${escapeHtml(v.id)}:reverted"` } : null),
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
