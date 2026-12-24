// 组件与环境（离线交付优先 / Air-gapped First）
// 4 大视图：引擎与工具包（离线包/本地路径/内网 Git） · 基础运行镜像（扫描/docker load） · 离线运行依赖（Wheelhouse/预装 Python） · 节点离线就绪巡检
import { icon } from '../components/icons.js';
import {
  emptyState,
  escapeHtml,
  fmtDate,
  neutralTag,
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
              ${lbl} <span class="tab-count">${cnt}</span>
            </button>
          `).join('')}
        </div>
        <div class="layer1-summary">
          <span><strong>${offlineCount}</strong>离线导入</span>
          <span><strong>${versions.filter((v) => v.verify_status === 'ok').length}</strong>校验通过</span>
        </div>
      </div>

      <div class="panel-layer2">
        <div class="filter-left">
          <span class="text-xs text-subtle">兼容离线与在线双模：断网优先「载入内置版本 / 上传离线包 / 本地目录」；在线可点「同步到本地」将远端代码拉入控制面本地缓存并自动更新支持矩阵与 Profiles。</span>
        </div>
        <div class="filter-right flex-wrap">
          <button type="button" class="btn btn-sm" ${ctx.ui.busyKey === 'load-builtin' ? 'disabled' : ''} data-load-builtin-comps="1">${icon('refresh', 13)} ${ctx.ui.busyKey === 'load-builtin' ? '载入中…' : '载入内置版本'}</button>
          <button type="button" class="btn btn-sm" data-open-comp-form="new" data-comp-kind="${filter === 'all' ? 'xengine' : filter}" data-comp-source="local_path">${icon('plus', 13)} 登记本地路径 / 内网 Git</button>
          <button type="button" class="btn btn-sm btn-primary" data-open-comp-form="new" data-comp-kind="${filter === 'all' ? 'xengine' : filter}" data-comp-source="offline_archive">${icon('upload', 13)} 上传离线包</button>
        </div>
      </div>

      ${list.length === 0 ? emptyState({
        title: '尚未导入任何离线组件制品',
        description: '支持直接上传 .tar.gz / .zip / .bundle 离线源码包，或登记控制面/算力机上已拷贝好的本地目录。',
        actionHtml: `
          <div class="flex-row">
            <button type="button" class="btn btn-primary" data-open-comp-form="new" data-comp-kind="${filter === 'all' ? 'xengine' : filter}" data-comp-source="offline_archive">${icon('upload', 14)} 上传离线包</button>
            <button type="button" class="btn" data-open-comp-form="new" data-comp-kind="${filter === 'all' ? 'xengine' : filter}" data-comp-source="local_path">登记本地路径</button>
          </div>
        `,
      }) : `
        <div class="table-scroll">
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
                        <span>${escapeHtml(v.name)}</span>
                        ${v.is_default ? statusTag('默认', 'navy', false) : ''}
                      </div>
                      ${v.notes ? `<div class="cell-sub truncate" style="max-width:260px;" title="${escapeHtml(v.notes)}">${escapeHtml(v.notes)}</div>` : ''}
                    </td>
                    <td>
                      <div class="flex-row flex-wrap" style="gap:6px;">
                        ${statusTag(sm.label, sm.tone, false)}
                        ${v.has_git_history ? statusTag('含 Git 历史', 'success', false) : ''}
                        ${v.detected_version ? `<span class="font-mono text-xs text-muted">${escapeHtml(v.detected_version)}</span>` : ''}
                      </div>
                      <div class="cell-sub font-mono truncate" style="max-width:300px;" title="${escapeHtml(locText)}">${escapeHtml(locText)}</div>
                    </td>
                    <td class="font-mono text-xs">
                      <div title="${escapeHtml(v.sha256 || v.resolved_sha || '')}">${escapeHtml(fp)}</div>
                      <div class="cell-sub">${st === 'git' ? (v.resolved_at ? fmtDate(v.resolved_at) : '—') : fmtBytes(v.size_bytes)}</div>
                    </td>
                    <td>
                      <div>${vBadge}</div>
                      ${v.verify_detail ? `<div class="cell-sub truncate" style="max-width:220px;" title="${escapeHtml(v.verify_detail)}">${escapeHtml(v.verify_detail)}</div>` : ''}
                    </td>
                    <td>
                      <button type="button" class="switch-track" role="switch" aria-checked="${v.is_default}" data-set-default-comp="${escapeHtml(v.id)}" title="设为新建任务默认版本">
                        <span class="switch-thumb"></span>
                      </button>
                    </td>
                    <td class="col-actions">
                      <div class="row-actions">
                        ${st === 'git' ? `<button type="button" class="btn btn-sm" ${ctx.ui.busyKey === `sync-local:${v.id}` ? 'disabled' : ''} data-sync-comp-local="${escapeHtml(v.id)}" title="在线/内网拉取至控制面本地缓存并刷新支持矩阵/Profiles/套件">${ctx.ui.busyKey === `sync-local:${v.id}` ? '同步中…' : '同步到本地'}</button>` : ''}
                        <button type="button" class="btn btn-sm" data-open-init-evo-ws="${escapeHtml(v.id)}" title="基于该版本拉出本地 Git 演化分支">拉出演化分支</button>
                        <button type="button" class="btn btn-sm" ${busy ? 'disabled' : ''} data-verify-comp="${escapeHtml(v.id)}">${busy ? '校验中…' : (st === 'git' ? '解析 SHA' : '完整性校验')}</button>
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
  `;
}

function renderImagesTab(ctx) {
  const images = ctx.data.baseImages || [];
  const machines = (ctx.data.machines || []).filter((m) => m.auth_status !== 'forbidden');
  const checkMachineId = ctx.ui.imgCheckMachineId || machines[0]?.id || '';
  const imgCheckMap = ctx.ui.imgCheckResults || {};

  return `
    <div class="card-l2">
      <div class="panel-layer2">
        <div class="filter-left flex-wrap">
          <span class="text-xs text-subtle">目标算力机：</span>
          <select class="select-ctrl" data-img-check-machine="1" aria-label="选择目标机">
            ${machines.map((m) => `<option value="${escapeHtml(m.id)}" ${m.id === checkMachineId ? 'selected' : ''}>${escapeHtml(m.name)} (${escapeHtml(m.backend)})</option>`).join('')}
          </select>
          <button type="button" class="btn btn-sm" ${ctx.ui.busyKey === 'check-imgs' || !checkMachineId ? 'disabled' : ''} data-exec-check-images="1">
            ${icon('shieldCheck', 13)} ${ctx.ui.busyKey === 'check-imgs' ? '检查中…' : '检测本地就绪态'}
          </button>
        </div>
        <div class="filter-right flex-wrap">
          <button type="button" class="btn btn-sm" ${!checkMachineId ? 'disabled' : ''} data-open-scan-images="1">${icon('search', 13)} 扫描节点本地镜像导入</button>
          <button type="button" class="btn btn-sm" ${!checkMachineId ? 'disabled' : ''} data-open-load-tar="1">${icon('upload', 13)} 从离线 tar 加载 (docker load)</button>
          <button type="button" class="btn btn-sm btn-primary" data-open-image-form="new">${icon('plus', 13)} 手动登记镜像</button>
        </div>
      </div>

      ${images.length === 0 ? emptyState({
        title: '尚未登记基础运行镜像',
        description: '离线环境下建议直接点击「扫描节点本地镜像导入」一键发现目标机已有的 Docker 镜像，或通过「docker load」导入镜像归档包。',
        actionHtml: `
          <div class="flex-row">
            <button type="button" class="btn btn-primary" ${!checkMachineId ? 'disabled' : ''} data-open-scan-images="1">${icon('search', 14)} 扫描节点本地镜像</button>
            <button type="button" class="btn" ${!checkMachineId ? 'disabled' : ''} data-open-load-tar="1">从离线 tar 加载</button>
          </div>
        `,
      }) : `
        <div class="table-scroll">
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

  return `
    <div class="card-l2">
      <div class="panel-layer2">
        <div class="filter-left flex-wrap">
          <span class="text-xs text-subtle">断网节点执行 Evalith 需要 Python >= 3.11 及 4 项轻量依赖（pydantic / pyyaml / rich / typer）。导入离线 Wheelhouse 或绑定节点预装 Python 后，可一键零外网部署：</span>
        </div>
        <div class="filter-right flex-wrap">
          <select class="select-ctrl" data-env-deploy-machine="1" aria-label="部署目标算力机">
            ${machines.map((m) => `<option value="${escapeHtml(m.id)}" ${m.id === deployMid ? 'selected' : ''}>部署目标：${escapeHtml(m.name)}</option>`).join('')}
          </select>
          <button type="button" class="btn btn-sm" data-open-oenv-form="new" data-oenv-kind="docker_image_python">${icon('plus', 13)} 使用镜像内置 Python</button>
          <button type="button" class="btn btn-sm" data-open-oenv-form="new" data-oenv-kind="prebuilt_python">${icon('plus', 13)} 绑定节点预装 Python</button>
          <button type="button" class="btn btn-sm btn-primary" data-open-oenv-form="new" data-oenv-kind="wheelhouse_archive">${icon('upload', 13)} 上传 Wheelhouse 离线包</button>
        </div>
      </div>

      ${envs.length === 0 ? emptyState({
        title: '尚未配置离线 Python 运行依赖',
        description: '客户服务器断网时，可在此上传包含 pydantic/pyyaml/rich/typer 的 Wheelhouse 压缩包（.tar.gz/.zip），或直接绑定目标算力机上已安装好的 Conda/Venv Python 路径。',
        actionHtml: `
          <div class="flex-row flex-wrap">
            <button type="button" class="btn btn-primary" data-open-oenv-form="new" data-oenv-kind="docker_image_python">${icon('plus', 14)} 使用镜像内置 Python（推荐）</button>
            <button type="button" class="btn" data-open-oenv-form="new" data-oenv-kind="wheelhouse_archive">${icon('upload', 14)} 上传 Wheelhouse 离线包</button>
            <button type="button" class="btn" data-open-oenv-form="new" data-oenv-kind="prebuilt_python">绑定节点预装 Python</button>
          </div>
        `,
      }) : `
        <div class="table-scroll">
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
                        <span>${escapeHtml(e.name)}</span>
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
                      <div class="cell-sub">${fmtBytes(e.size_bytes)}</div>
                    </td>
                    <td>
                      <div class="flex-row" style="gap:6px;">
                        ${vTag}
                        <span class="text-xs text-muted">${escapeHtml(e.packages_summary || '')}</span>
                      </div>
                      ${e.verify_detail ? `<div class="cell-sub truncate" style="max-width:260px;" title="${escapeHtml(e.verify_detail)}">${escapeHtml(e.verify_detail)}</div>` : ''}
                    </td>
                    <td>
                      <button type="button" class="switch-track" role="switch" aria-checked="${e.is_default}" data-set-default-oenv="${escapeHtml(e.id)}">
                        <span class="switch-thumb"></span>
                      </button>
                    </td>
                    <td class="col-actions">
                      <div class="row-actions">
                        <button type="button" class="btn btn-sm btn-primary" ${dBusy || !deployMid ? 'disabled' : ''} data-deploy-oenv="${escapeHtml(e.id)}">${dBusy ? '部署中…' : '离线部署到节点'}</button>
                        <button type="button" class="btn btn-sm" ${vBusy ? 'disabled' : ''} data-verify-oenv="${escapeHtml(e.id)}">${vBusy ? '校验中…' : '校验'}</button>
                        <button type="button" class="btn btn-sm" data-confirm-delete="offline_env" data-target-id="${escapeHtml(e.id)}" data-target-name="${escapeHtml(e.name)}">删除</button>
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
  const busy = ctx.ui.busyKey === `readiness:${mid}`;

  return `
    <div class="card-l2">
      <div class="panel-layer2">
        <div class="filter-left flex-wrap">
          <span class="text-xs text-subtle">选择算力机执行断网就绪巡检：</span>
          <select class="select-ctrl" data-readiness-machine="1" aria-label="选择巡检算力机">
            ${machines.map((m) => `<option value="${escapeHtml(m.id)}" ${m.id === mid ? 'selected' : ''}>${escapeHtml(m.name)} (${escapeHtml(m.backend)})</option>`).join('')}
          </select>
          <button type="button" class="btn btn-sm btn-primary" ${busy || !mid ? 'disabled' : ''} data-exec-readiness="${escapeHtml(mid)}">
            ${icon('shieldCheck', 13)} ${busy ? '巡检中…' : '执行离线就绪巡检'}
          </button>
        </div>
        <div class="filter-right">
          ${result ? (result.overallReady ? statusTag('该节点已具备全离线执行能力', 'success') : statusTag('存在离线缺项，请按下方提示补齐', 'warning')) : `<span class="text-xs text-subtle">只读巡检，不修改目标机任何业务服务</span>`}
        </div>
      </div>

      ${!result ? emptyState({
        title: '尚未对该节点执行离线就绪巡检',
        description: '一键核验目标算力机的 SSH 工作目录、本地 Docker 基础镜像、Evalith 离线 Python 环境、三组件离线制品、本地模型权重以及本地 AI 服务状态。',
        actionHtml: `<button type="button" class="btn btn-primary" ${busy || !mid ? 'disabled' : ''} data-exec-readiness="${escapeHtml(mid)}">${icon('shieldCheck', 14)} 立即执行离线就绪巡检</button>`,
      }) : `
        <div class="table-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th style="width:240px;">核验项</th>
                <th style="width:120px;">状态</th>
                <th>实测详情</th>
                <th class="col-actions">快捷处理</th>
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
                else if (c.key === 'ai_models') quickBtn = `<button type="button" class="btn btn-sm" data-nav="ai-models">查看本地 AI 模型</button>`;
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
  const tab = ctx.ui.compTab || 'packages';
  // Backward compatibility if old tab state was xengine/evolith/evalith
  const activeTab = ['packages', 'images', 'offline_envs', 'readiness'].includes(tab) ? tab : 'packages';
  const versions = ctx.data.componentVersions || [];
  const images = ctx.data.baseImages || [];
  const offlineEnvs = ctx.data.offlineEnvs || [];
  const offlinePkgCount = versions.filter((v) => (v.source_type || 'git') !== 'git').length;

  return `
    <div class="page-subnav">
      <div class="pill-tabs" role="tablist">
        <button type="button" class="pill-tab ${activeTab === 'packages' ? 'active' : ''}" data-comp-tab="packages">
          引擎与工具包 <span class="tab-count">${versions.length}</span>
        </button>
        <button type="button" class="pill-tab ${activeTab === 'images' ? 'active' : ''}" data-comp-tab="images">
          基础运行镜像 <span class="tab-count">${images.length}</span>
        </button>
        <button type="button" class="pill-tab ${activeTab === 'offline_envs' ? 'active' : ''}" data-comp-tab="offline_envs">
          离线运行依赖 <span class="tab-count">${offlineEnvs.length}</span>
        </button>
        <button type="button" class="pill-tab ${activeTab === 'readiness' ? 'active' : ''}" data-comp-tab="readiness">
          节点离线就绪巡检
        </button>
      </div>
      <div class="flex-row">
        ${statusTag(`离线模式 · 制品 ${offlinePkgCount} · 镜像 ${images.length} · 依赖 ${offlineEnvs.length}`, 'navy', false)}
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
