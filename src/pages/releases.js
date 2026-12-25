// 镜像交付中心 (#releases，分组「成品交付」)
// 3 个独立 PillTabs（代码演化成果导出 | 成品镜像构建交付 | 后端 Dockerfile 目录），彻底消除两表纵向堆叠瀑布流
// 2 个全宽独立子界面（导出代码演化成果 & 创建成品镜像交付）：100% Fail-Closed 强绑已签核 approved ReceiptV1，无任何隐私豁免后门
import { icon } from '../components/icons.js';
import {
  alertBanner,
  emptyState,
  escapeHtml,
  fmtDate,
  kvGrid,
  neutralTag,
  renderAdaptivePills,
  renderChoiceCards,
  renderRowMoreMenu,
  renderSubpageFooter,
  renderSubpageHeader,
  statusTag,
} from '../components/primitives.js';

function releaseStatusTag(st) {
  const map = {
    queued: ['排队中', 'info'],
    building: ['执行中', 'navy'],
    dry_run_ok: ['Dry-Run 通过 · 待推送', 'warning'],
    published: ['已构建交付', 'success'],
    failed: ['校验/构建阻断', 'error'],
  };
  const [lbl, tone] = map[st] || [st, 'neutral'];
  return statusTag(lbl, tone, true);
}

function exportModeTag(mode) {
  if (mode === 'online_push') return statusTag('在线推送分支', 'success', false);
  if (mode === 'squash_patch') return statusTag('离线单补丁 (.patch)', 'navy', false);
  return statusTag('离线演化包 (.bundle)', 'navy', false);
}

function fmtBytes(bytes) {
  const n = Number(bytes || 0);
  if (!n) return '—';
  if (n >= 1024 * 1024) return `${(n / (1024 ** 2)).toFixed(2)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

function getEligibleApprovedReceipts(ctx) {
  return (ctx.data.receipts || []).filter((r) => r.signoff?.status === 'approved' && r.gatesPassed === true);
}

export function resolveReleasePreset(ctx, opts = {}) {
  const eligible = getEligibleApprovedReceipts(ctx);
  const campaigns = ctx.data.campaigns || [];
  const tasks = ctx.data.tasks || [];
  const machines = (ctx.data.machines || []).filter((m) => m.auth_status !== 'forbidden');
  const images = ctx.data.baseImages || [];
  const componentVersions = ctx.data.componentVersions || [];

  const wantedRcpId = opts.receiptId !== undefined ? opts.receiptId : (ctx.ui.releaseContext?.receiptId || '');
  const wantedCampId = opts.campaignId !== undefined ? opts.campaignId : (ctx.ui.releaseContext?.campaignId || ctx.ui.activeCampaignId || '');

  const rcp = (wantedRcpId ? eligible.find((r) => r.id === wantedRcpId) : null)
    || (wantedCampId ? eligible.find((r) => (
      (r.campaignId === wantedCampId || campaigns.some((c) => c.id === wantedCampId && (c.best_receipt_id === r.id || (c.rounds || []).some((rd) => rd.receipt_id === r.id))))
      && r.phaseTag !== 'baseline'
    )) : null)
    || (wantedCampId ? eligible.find((r) => r.campaignId === wantedCampId) : null)
    || eligible[0]
    || null;

  const camp = (rcp?.campaignId ? campaigns.find((c) => c.id === rcp.campaignId) : null)
    || (rcp ? campaigns.find((c) => c.best_receipt_id === rcp.id || c.baseline_receipt_id === rcp.id || (c.rounds || []).some((rd) => rd.receipt_id === rcp.id)) : null)
    || (wantedCampId ? campaigns.find((c) => c.id === wantedCampId) : null)
    || null;

  const linkedTask = (rcp?.taskId ? tasks.find((t) => t.id === rcp.taskId) : null)
    || (rcp ? tasks.find((t) => t.result_receipt_id === rcp.id) : null);

  const compKind = opts.component || 'xengine';
  const campCompField = `${compKind}_version_id`;
  const lockedVerId = rcp?.lockedVersions?.[compKind]?.id
    || rcp?.locked_versions?.[compKind]?.id
    || linkedTask?.[campCompField]
    || linkedTask?.locked_versions?.[compKind]?.id
    || camp?.[campCompField]
    || '';
  const cv = lockedVerId ? componentVersions.find((v) => v.id === lockedVerId) : null;

  const machineId = camp?.machine_id || linkedTask?.machine_id || cv?.artifact_machine_id || machines[0]?.id || '';
  const isArchiveFile = /\.(tar\.gz|tgz|zip|tar)$/i.test(cv?.artifact_path || '');
  const repoPath = camp?.evo_repo_path || (!isArchiveFile ? (cv?.artifact_path || '') : '') || '';
  const targetBranch = camp?.evo_branch || cv?.git_branch || '';
  const baseCommit = cv?.base_commit || '';

  const boundImg = (linkedTask?.base_image_id ? images.find((i) => i.id === linkedTask.base_image_id) : null)
    || (camp?.base_image_id ? images.find((i) => i.id === camp.base_image_id) : null)
    || images.find((i) => i.is_default)
    || images[0];

  return {
    rcp,
    camp,
    cv,
    campaign_id: camp?.id || rcp?.campaignId || '',
    machine_id: machineId,
    component_version_id: lockedVerId,
    repo_path: repoPath,
    target_branch: targetBranch,
    base_commit: baseCommit,
    base_image_uri: boundImg?.image_uri || '',
  };
}

export function applyReceiptToReleaseSubpage(ctx, f, receiptId) {
  if (!f) return;
  const preset = resolveReleasePreset(ctx, { receiptId, campaignId: '', component: f.component || 'xengine' });
  const dateSuffix = new Date().toISOString().slice(0, 10);
  f.receipt_id = preset.rcp?.id || receiptId || '';
  f.campaign_id = preset.campaign_id;
  f.machine_id = preset.machine_id;
  if (f.mode === 'evo-export') {
    f.component_version_id = preset.component_version_id;
    f.repo_path = preset.repo_path;
    f.target_branch = preset.target_branch;
    f.base_commit = preset.base_commit;
    f.name = preset.rcp?.model
      ? `${preset.rcp.model} · ${(f.component || 'xengine').toUpperCase()} 代码演化交付包-${dateSuffix}`
      : `XEngine 代码演化交付包-${dateSuffix}`;
    f.inspected = null;
  } else if (f.mode === 'release-image') {
    if (preset.base_image_uri) f.base_image_uri = preset.base_image_uri;
    f.name = preset.rcp ? `${preset.rcp.model} 正式交付镜像` : f.name;
  }
}

export function initEvoExportSubpage(ctx, opts = {}) {
  const preset = resolveReleasePreset(ctx, { ...opts, component: opts.component || 'xengine' });
  const dateSuffix = new Date().toISOString().slice(0, 10);
  return {
    mode: 'evo-export',
    name: preset.rcp?.model
      ? `${preset.rcp.model} · XEngine 代码演化交付包-${dateSuffix}`
      : `XEngine 代码演化交付包-${dateSuffix}`,
    component: opts.component || 'xengine',
    campaign_id: preset.campaign_id,
    component_version_id: preset.component_version_id,
    machine_id: preset.machine_id,
    repo_path: preset.repo_path,
    base_commit: preset.base_commit,
    export_mode: 'offline_bundle',
    receipt_id: preset.rcp?.id || '',
    remote_url: '',
    target_branch: preset.target_branch,
    created_by: '杨家玮',
    inspected: null,
  };
}

export function initReleaseImageSubpage(ctx, opts = {}) {
  const preset = resolveReleasePreset(ctx, opts);
  return {
    mode: 'release-image',
    campaign_id: preset.campaign_id,
    receipt_id: preset.rcp?.id || '',
    machine_id: preset.machine_id,
    tag: 'v1.7.5',
    name: preset.rcp ? `${preset.rcp.model} 正式交付镜像` : '',
    registry: 'crpi-gypmpeezce9cnlw4.cn-hangzhou.personal.cr.aliyuncs.com/xengine',
    base_image_uri: preset.base_image_uri,
    published_by: '杨家玮',
  };
}

function renderEvoExportSubpage(ctx, f) {
  const eligible = getEligibleApprovedReceipts(ctx);
  const machines = (ctx.data.machines || []).filter((m) => m.auth_status !== 'forbidden');
  const inspectBusy = ctx.ui.busyKey === 'inspect-evo-repo';
  const submitBusy = ctx.ui.busyKey === 'submit-evo-export';
  const info = f.inspected;

  const receiptOpts = eligible.map((r) => ({
    value: r.id,
    label: `${r.id} · ${r.model}`,
    sub: `${r.version} · ${r.hardware}`,
  }));
  const machineOpts = machines.map((m) => ({ value: m.id, label: `${m.name} (${m.backend})`, sub: m.ssh_host || 'local' }));
  const isLineageForkVer = (v) => Boolean(v.parent_version_id || /^(ver-day0-|ver-opt-|ver-fork-)/.test(v.id || ''));
  const compVerOpts = (ctx.data.componentVersions || [])
    .filter((v) => v.component === (f.component || 'xengine'))
    .sort((a, b) => Number(isLineageForkVer(b)) - Number(isLineageForkVer(a)))
    .map((v) => ({
      value: v.id,
      label: `${isLineageForkVer(v) ? '★ ' : ''}${v.name}${v.git_branch ? ` [${v.git_branch}]` : ''}`,
      sub: `${v.id}${(v.git_head_sha || v.resolved_sha) ? ` · ${(v.git_head_sha || v.resolved_sha).slice(0, 8)}` : ''}`,
    }));
  const selectedCompVer = (ctx.data.componentVersions || []).find((v) => v.id === f.component_version_id) || null;

  return `
    <div class="page-body">
      ${renderSubpageHeader({
        backLabel: '返回代码演化成果导出',
        backAttr: 'close-release-subpage',
        title: '导出代码演化成果（Fail-Closed 门禁）',
      })}

      ${eligible.length === 0 ? alertBanner({
        tone: 'warning',
        title: '当前无满足交付门禁的签核报告',
        fact: '代码演化包导出强制要求绑定 gates_passed=true 且人工签核通过 (approved) 的 ReceiptV1。',
        cause: '报告库中尚无已完成人工签核通过的门控达标报告。',
        actionHtml: `<button type="button" class="btn btn-sm" data-nav="review">${icon('review', 13)} 前往人工验收台签核</button>`,
      }) : ''}

      <div style="display:grid;grid-template-columns:minmax(0,1.9fr) minmax(310px,1fr);gap:18px;align-items:start;">
        <div class="flex-col" style="gap:16px;">
          <div class="eng-section" style="margin:0;">
            <div class="eng-section-head">
              <div class="form-section-title"><span class="form-section-num">1</span> 绑定已签核验证报告与交付模式</div>
            </div>
            <div class="eng-section-body flex-col" style="gap:14px;">
              <div class="field-group">
                <label class="field-label">绑定已人工签核通过的 ReceiptV1（必选）*</label>
                ${eligible.length ? renderAdaptivePills({
                  pickerId: 'evo-export-receipt',
                  options: receiptOpts,
                  value: f.receipt_id,
                  actionAttr: 'sp-pick',
                  actionPrefix: 'releaseSubpage:receipt_id:',
                  mode: 'inline',
                  pickerState: ctx.ui.pickers,
                  placeholder: '检索已签核 Run ID 或模型…',
                }) : '<div class="text-xs text-muted">暂无可选签核报告</div>'}
              </div>

              <div class="field-group">
                <label class="field-label">演化成果名称 *</label>
                <input class="input-field" type="text" value="${escapeHtml(f.name)}" data-focus-key="evo:name" data-sp-form="releaseSubpage" data-sp-field="name" />
              </div>

              <div class="field-group">
                <label class="field-label">所属组件 *</label>
                ${renderChoiceCards({
                  cols: 3,
                  value: f.component,
                  actionAttr: 'sp-pick',
                  actionPrefix: 'releaseSubpage:component:',
                  options: [
                    { value: 'xengine', title: 'XEngine 推理引擎', desc: 'StepRunner / 算子 / 调度与缓存演化' },
                    { value: 'evalith', title: 'Evalith 评测裁判', desc: '门控探针与评测工具链扩展' },
                    { value: 'evolith', title: 'Evolith 演化器', desc: '硬件 Profile 与调优策略演化' },
                  ],
                })}
              </div>

              <div class="field-group">
                <label class="field-label">交付出口模式 *</label>
                ${renderChoiceCards({
                  cols: 3,
                  value: f.export_mode,
                  actionAttr: 'sp-pick',
                  actionPrefix: 'releaseSubpage:export_mode:',
                  options: [
                    { value: 'offline_bundle', title: '离线演化包 (.bundle)', desc: '完整保留 Git Commit DAG 历史，支持上游 git fetch / merge 无损回合' },
                    { value: 'squash_patch', title: '离线单补丁 (.patch)', desc: '合并为单一精简补丁，便于离线代码评审' },
                    { value: 'online_push', title: '在线推送分支', desc: '经隐私门禁扫描通过后直接 git push 回上游仓库' },
                  ],
                })}
              </div>
            </div>
          </div>

          <div class="eng-section" style="margin:0;">
            <div class="eng-section-head">
              <div class="form-section-title"><span class="form-section-num">2</span> 本地 Git 演化仓库与分支坐标</div>
            </div>
            <div class="eng-section-body flex-col" style="gap:14px;">
              <div class="field-group">
                <label class="field-label">绑定演化组件版本（可直接从 Git 谱系库一键导出 Day-0 / 多轮快照）</label>
                ${compVerOpts.length ? renderAdaptivePills({
                  pickerId: 'evo-export-compver',
                  options: compVerOpts,
                  value: f.component_version_id || '',
                  actionAttr: 'sp-pick',
                  actionPrefix: 'releaseSubpage:component_version_id:',
                  mode: 'inline',
                  pickerState: ctx.ui.pickers,
                  allOption: { value: '', label: '不绑定版本（手动填写 Git 仓库路径）' },
                  placeholder: '检索谱系分叉版本、Day-0 快照或分支…',
                }) : '<div class="text-xs text-muted">当前组件暂无已登记版本，请在下方填写 Git 仓库绝对路径。</div>'}
                ${selectedCompVer ? `<span class="field-help">已绑定谱系版本 <code class="font-mono">${escapeHtml(selectedCompVer.id)}</code>（${escapeHtml(selectedCompVer.name)}）：下方仓库路径允许留空，后端将直接从控制面谱系库导出 <code>.bundle / .patch</code>。</span>` : ''}
              </div>

              <div class="field-group">
                <label class="field-label">演化仓库所在节点</label>
                ${renderAdaptivePills({
                  pickerId: 'evo-export-machine',
                  options: machineOpts,
                  value: f.machine_id,
                  actionAttr: 'sp-pick',
                  actionPrefix: 'releaseSubpage:machine_id:',
                  mode: 'inline',
                  pickerState: ctx.ui.pickers,
                  allOption: { value: '', label: 'XForge 控制面本机' },
                })}
              </div>

              <div class="field-group">
                <label class="field-label">演化 Git 仓库绝对路径 ${f.component_version_id ? '（已选组件版本时可留空）' : '*'}</label>
                <div class="flex-row" style="gap:8px;">
                  <input class="input-field font-mono" style="flex:1;" type="text" value="${escapeHtml(f.repo_path)}" placeholder="${f.component_version_id ? '留空自动使用所选组件版本的控制面 Git 谱系库' : '/data/xforge-work/evolution/mimo9b-opt/XEngine'}" data-focus-key="evo:repo_path" data-sp-form="releaseSubpage" data-sp-field="repo_path" />
                  <button type="button" class="btn" ${inspectBusy ? 'disabled' : ''} data-exec-inspect-evo-repo="1">${inspectBusy ? '检查中…' : '预览提交与 Diff'}</button>
                </div>
              </div>

              <div class="form-grid-2">
                <div class="field-group">
                  <label class="field-label">基线 Commit / Tag（留空自动识别 xforge-base）</label>
                  <input class="input-field font-mono" type="text" value="${escapeHtml(f.base_commit)}" placeholder="留空自动识别 xforge-base" data-focus-key="evo:base_commit" data-sp-form="releaseSubpage" data-sp-field="base_commit" />
                </div>
                <div class="field-group">
                  <label class="field-label">交付负责人</label>
                  <input class="input-field" type="text" value="${escapeHtml(f.created_by)}" data-focus-key="evo:created_by" data-sp-form="releaseSubpage" data-sp-field="created_by" />
                </div>
              </div>

              ${f.export_mode === 'online_push' ? `
                <div class="form-grid-2">
                  <div class="field-group">
                    <label class="field-label">上游远端仓库 URL（留空使用 origin）</label>
                    <input class="input-field font-mono" type="text" value="${escapeHtml(f.remote_url)}" placeholder="git@github.com:org/XEngine.git" data-focus-key="evo:remote_url" data-sp-form="releaseSubpage" data-sp-field="remote_url" />
                  </div>
                  <div class="field-group">
                    <label class="field-label">目标推送分支名（留空自动生成）</label>
                    <input class="input-field font-mono" type="text" value="${escapeHtml(f.target_branch)}" placeholder="xforge/evolve/mimo9b-opt" data-focus-key="evo:target_branch" data-sp-form="releaseSubpage" data-sp-field="target_branch" />
                  </div>
                </div>
              ` : ''}
            </div>
          </div>
        </div>

        <!-- Right Sticky Commit Preview & Zero-Backdoor Privacy Gate -->
        <div class="eng-section" style="margin:0;position:sticky;top:16px;">
          <div class="eng-section-head"><strong class="text-xs">Commit DAG 预览与隐私零后门门禁</strong></div>
          <div class="eng-section-body flex-col" style="gap:12px;font-size:12.5px;">
            ${info ? `
              <div class="card-l3 flex-col" style="gap:6px;">
                <div class="flex-between">
                  <span class="text-xs fw-600">分支 <code class="font-mono">${escapeHtml(info.branch)}</code></span>
                  <span class="font-mono text-xs">${info.commitCount} commits</span>
                </div>
                <div class="font-mono text-xs text-muted">${escapeHtml((info.baseCommit || '').slice(0, 10))} → ${escapeHtml((info.headCommit || '').slice(0, 10))}</div>
                ${info.commits?.length ? `
                  <div class="font-mono text-xs" style="max-height:140px;overflow:auto;display:flex;flex-direction:column;gap:4px;margin-top:4px;">
                    ${info.commits.slice(0, 10).map((c) => `<div><strong>${escapeHtml(c.short)}</strong> ${escapeHtml(c.subject)}</div>`).join('')}
                  </div>
                ` : '<div class="text-xs text-muted">基线与 HEAD 之间暂无新增提交。</div>'}
                ${info.diffStat ? `<pre class="font-mono text-xs text-subtle" style="margin:6px 0 0;white-space:pre-wrap;">${escapeHtml(info.diffStat)}</pre>` : ''}
              </div>
            ` : `<div class="card-l3 text-xs text-muted">选择绑定演化组件版本或填入演化 Git 仓库路径后点击「预览提交与 Diff」，可在此核验即将导出的 Commit 历史与变更文件统计。</div>`}

            <div class="card-l3 flex-col" style="gap:6px;">
              <div class="fw-600 text-xs">Fail-Closed 隐私零后门</div>
              <div class="text-xs text-muted">平台彻底取消任何隐私豁免绕过开关。扫描一旦命中私钥块、明文 API Key/Token、内网私有 IP（<code>10.x / 172.16-31.x / 192.168.x</code>）或客户权重宿主机绝对路径，将立即物理硬阻断导出。</div>
            </div>
          </div>
        </div>
      </div>

      ${renderSubpageFooter({
        primaryHtml: `<button type="button" class="btn btn-primary" ${submitBusy || !eligible.length || !f.receipt_id ? 'disabled' : ''} data-submit-evo-export="1">${icon('upload', 14)} ${submitBusy ? '正在执行隐私门禁与打包…' : (f.export_mode === 'online_push' ? '执行隐私门禁并推送分支' : '执行隐私门禁并生成成果包')}</button>`,
        cancelAttr: 'close-release-subpage',
      })}
    </div>
  `;
}

function renderReleaseImageSubpage(ctx, f) {
  const eligible = getEligibleApprovedReceipts(ctx);
  const machines = (ctx.data.machines || []).filter((m) => m.auth_status !== 'forbidden');
  const images = ctx.data.baseImages || [];
  const selectedReceipt = eligible.find((r) => r.id === f.receipt_id);
  const selectedMachine = machines.find((m) => m.id === f.machine_id);

  const receiptOpts = eligible.map((r) => ({
    value: r.id,
    label: `${r.id} · ${r.model}`,
    sub: `${r.version} · ${r.hardware}`,
  }));
  const machineOpts = machines.map((m) => ({ value: m.id, label: `${m.name} (${m.backend})`, sub: m.ssh_host || 'local' }));
  const isLineageForkVer = (v) => Boolean(v.parent_version_id || /^(ver-day0-|ver-opt-|ver-fork-)/.test(v.id || ''));
  const compVerOpts = (ctx.data.componentVersions || [])
    .filter((v) => v.component === (f.component || 'xengine'))
    .sort((a, b) => Number(isLineageForkVer(b)) - Number(isLineageForkVer(a)))
    .map((v) => ({
      value: v.id,
      label: `${isLineageForkVer(v) ? '★ ' : ''}${v.name}${v.git_branch ? ` [${v.git_branch}]` : ''}`,
      sub: `${v.id}${(v.git_head_sha || v.resolved_sha) ? ` · ${(v.git_head_sha || v.resolved_sha).slice(0, 8)}` : ''}`,
    }));
  const selectedCompVer = (ctx.data.componentVersions || []).find((v) => v.id === f.component_version_id) || null;
  const imageOpts = images.map((im) => ({ value: im.image_uri, label: im.name, sub: im.image_uri }));

  return `
    <div class="page-body">
      ${renderSubpageHeader({
        backLabel: '返回成品镜像构建交付',
        backAttr: 'close-release-subpage',
        title: '创建成品镜像交付（先执行 Dry-Run 门禁）',
      })}

      ${eligible.length === 0 ? alertBanner({
        tone: 'warning',
        title: '当前无满足发布门禁的签核报告',
        fact: '成品 OCI 镜像交付强制绑定 gates_passed=true 且人工签核通过 (approved) 的 ReceiptV1。',
        actionHtml: `<button type="button" class="btn btn-sm" data-nav="review">${icon('review', 13)} 前往人工验收台签核</button>`,
      }) : ''}

      <div style="display:grid;grid-template-columns:minmax(0,1.9fr) minmax(310px,1fr);gap:18px;align-items:start;">
        <div class="eng-section" style="margin:0;">
          <div class="eng-section-head">
            <div class="form-section-title"><span class="form-section-num">1</span> 签核报告、构建节点与目标 OCI 坐标</div>
          </div>
          <div class="eng-section-body flex-col" style="gap:14px;">
            <div class="field-group">
              <label class="field-label">1. 选择已人工签核通过的验证报告 *</label>
              ${eligible.length ? renderAdaptivePills({
                pickerId: 'release-form-receipt',
                options: receiptOpts,
                value: f.receipt_id,
                actionAttr: 'sp-pick',
                actionPrefix: 'releaseSubpage:receipt_id:',
                mode: 'inline',
                pickerState: ctx.ui.pickers,
                placeholder: '检索已签核 Run ID 或模型…',
              }) : '<div class="text-xs text-muted">暂无已签核通过的报告</div>'}
            </div>

            <div class="field-group">
              <label class="field-label">2. 选择镜像构建算力机 *</label>
              ${renderAdaptivePills({
                pickerId: 'release-form-machine',
                options: machineOpts,
                value: f.machine_id,
                actionAttr: 'sp-pick',
                actionPrefix: 'releaseSubpage:machine_id:',
                mode: 'inline',
                pickerState: ctx.ui.pickers,
              })}
            </div>

            <div class="form-grid-2">
              <div class="field-group">
                <label class="field-label">3. 语义化版本 Tag *</label>
                <input class="input-field font-mono" type="text" value="${escapeHtml(f.tag)}" placeholder="v1.7.5" data-focus-key="rel:tag" data-sp-form="releaseSubpage" data-sp-field="tag" />
                <span class="field-help">须满足 semver 格式（如 v1.7.5 或 v1.7.5-rc1）</span>
              </div>
              <div class="field-group">
                <label class="field-label">交付显示名称</label>
                <input class="input-field" type="text" value="${escapeHtml(f.name)}" placeholder="客户节点正式交付包" data-focus-key="rel:name" data-sp-form="releaseSubpage" data-sp-field="name" />
              </div>
            </div>

            <div class="field-group">
              <label class="field-label">目标 OCI 仓库前缀 *</label>
              <input class="input-field font-mono" type="text" value="${escapeHtml(f.registry)}" data-focus-key="rel:registry" data-sp-form="releaseSubpage" data-sp-field="registry" />
            </div>

            ${imageOpts.length ? `
              <div class="field-group">
                <label class="field-label">快速点选已登记基础镜像</label>
                ${renderAdaptivePills({
                  pickerId: 'release-form-baseimg',
                  options: imageOpts,
                  value: f.base_image_uri,
                  actionAttr: 'sp-pick',
                  actionPrefix: 'releaseSubpage:base_image_uri:',
                  mode: 'inline',
                  pickerState: ctx.ui.pickers,
                })}
              </div>
            ` : ''}

            <div class="form-grid-2">
              <div class="field-group">
                <label class="field-label">基础镜像坐标 (--base-image)</label>
                <input class="input-field font-mono" type="text" value="${escapeHtml(f.base_image_uri)}" data-focus-key="rel:base_image_uri" data-sp-form="releaseSubpage" data-sp-field="base_image_uri" />
              </div>
              <div class="field-group">
                <label class="field-label">发布负责人</label>
                <input class="input-field" type="text" value="${escapeHtml(f.published_by)}" data-focus-key="rel:published_by" data-sp-form="releaseSubpage" data-sp-field="published_by" />
              </div>
            </div>
          </div>
        </div>

        <div class="eng-section" style="margin:0;position:sticky;top:16px;">
          <div class="eng-section-head"><strong class="text-xs">两阶段 Fail-Closed 构建与交付预览</strong></div>
          <div class="eng-section-body flex-col" style="gap:12px;font-size:12.5px;">
            ${kvGrid([
              { key: '绑定签核报告', val: selectedReceipt?.id || '未选择', mono: true },
              { key: '验证模型 / 引擎', val: selectedReceipt ? `${selectedReceipt.model} (${selectedReceipt.version})` : '—', mono: true },
              { key: '构建机 / 后端', val: selectedMachine ? `${selectedMachine.name} (${selectedMachine.backend})` : '—', mono: true },
              { key: '产物镜像预览', val: `${f.registry || 'registry'}:${f.tag || 'v0.0.0'}`, mono: true },
            ], 2)}
            <div class="card-l3 text-xs text-muted">首次提交仅运行 <code>publish_release_image.py</code> Dry-Run（执行敏感信息扫描、版本一致性核验与硬件许可边界检查）并生成标准 <code>docker-compose.yaml</code>；校验通过后，由人工二次确认才执行真实 OCI 构建与推送。</div>
          </div>
        </div>
      </div>

      ${renderSubpageFooter({
        primaryHtml: `<button type="button" class="btn btn-primary" ${!eligible.length || !f.receipt_id ? 'disabled' : ''} data-submit-release="1">${icon('shieldCheck', 14)} 执行隐私扫描与 Dry-Run</button>`,
        cancelAttr: 'close-release-subpage',
      })}
    </div>
  `;
}

function renderEvolutionExportsTab(ctx) {
  const exportsList = ctx.data.evolutionExports || [];
  return `
    <div class="card-l2">
      ${exportsList.length === 0 ? emptyState({
        iconName: 'releases',
        title: '尚未导出任何代码演化成果（0）',
        description: '完成本地 Git 演化分支调优并在「人工验收台」签核通过后，点击右上角「导出代码演化成果」执行零后门隐私扫描并生成离线 git bundle 成果包或推送上游分支。',
      }) : `
        <div class="table-scroll" data-scroll-key="releases-evo-table">
          <table class="data-table">
            <thead>
              <tr>
                <th>成果名称 / 组件</th>
                <th>基线 → 优化后 Commit</th>
                <th>关联签核报告 / 出口模式</th>
                <th>产物 / 目标分支</th>
                <th>创建时间</th>
                <th class="col-actions">操作</th>
              </tr>
            </thead>
            <tbody>
              ${exportsList.map((ex) => `
                <tr>
                  <td>
                    <button type="button" class="cell-primary-link fw-500" data-open-evo-export-detail="${escapeHtml(ex.id)}">${escapeHtml(ex.name)}</button>
                    <div class="cell-sub flex-row" style="gap:6px;">
                      ${neutralTag((ex.component || 'xengine').toUpperCase())}
                      <span class="font-mono">${escapeHtml(ex.machine_name || '控制面')} · ${ex.commit_count} commits</span>
                    </div>
                  </td>
                  <td class="font-mono text-xs">
                    <div>${escapeHtml((ex.base_commit || '').slice(0, 10))} → <strong>${escapeHtml((ex.head_commit || '').slice(0, 10))}</strong></div>
                    <div class="cell-sub">${escapeHtml(ex.branch_name || '—')}</div>
                  </td>
                  <td>
                    <div class="flex-row flex-wrap" style="gap:4px;">
                      ${exportModeTag(ex.export_mode)}
                      ${ex.privacy_ok === true ? statusTag('隐私门禁通过', 'success', false) : statusTag('隐私门禁阻断', 'error', false)}
                    </div>
                    ${ex.receipt_id ? `<div class="cell-sub font-mono">签核：${escapeHtml(ex.receipt_id)}</div>` : ''}
                  </td>
                  <td class="font-mono text-xs">
                    ${ex.export_mode === 'online_push'
                      ? `<div class="truncate" style="max-width:240px;" title="${escapeHtml(ex.remote_url)}">${escapeHtml(ex.pushed_ref || ex.branch_name)}</div><div class="cell-sub truncate" style="max-width:240px;">${escapeHtml(ex.remote_url)}</div>`
                      : `<div>${fmtBytes(ex.bundle_size_bytes)}</div><div class="cell-sub">sha256:${escapeHtml((ex.bundle_sha256 || '').slice(0, 12))}</div>`}
                  </td>
                  <td class="font-mono text-xs text-muted">${fmtDate(ex.created_at)}</td>
                  <td class="col-actions">
                    <div class="row-actions">
                      ${ex.export_mode !== 'online_push' && ex.bundle_path ? `<a class="btn btn-sm" href="/api/evolution/exports/${encodeURIComponent(ex.id)}/download" download>${icon('download', 13)} 下载包</a>` : ''}
                      <button type="button" class="btn btn-sm" data-open-evo-export-detail="${escapeHtml(ex.id)}">回合指引</button>
                      <button type="button" class="btn btn-sm btn-danger-soft" data-confirm-delete="evolution_export" data-target-id="${escapeHtml(ex.id)}" data-target-name="${escapeHtml(ex.name)}">删除</button>
                    </div>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `}
    </div>
  `;
}

function renderImageReleasesTab(ctx) {
  const releases = ctx.data.releases || [];
  const eligibleReceipts = getEligibleApprovedReceipts(ctx);

  return `
    <div class="card-l2">
      ${releases.length === 0 ? emptyState({
        iconName: 'releases',
        title: '尚无成品镜像构建交付记录（0）',
        description: eligibleReceipts.length
          ? `当前已有 ${eligibleReceipts.length} 份门控通过且人工签核的报告，点击右上角「创建成品镜像交付」即可执行 Dry-Run 隐私扫描与镜像构建。`
          : '成品镜像交付实行 Fail-Closed 强门禁：需先完成 Evalith 门控并在「人工验收台」签核通过后解锁创建。',
        actionHtml: eligibleReceipts.length
          ? ''
          : `<button type="button" class="btn" data-nav="review">${icon('review', 14)} 前往人工验收台</button>`,
      }) : `
        <div class="table-scroll" data-scroll-key="releases-images-table">
          <table class="data-table">
            <thead>
              <tr>
                <th>版本 Tag / 名称</th>
                <th>关联签核报告 / 构建机</th>
                <th>目标镜像坐标 / Digest</th>
                <th>隐私与许可校验</th>
                <th>交付状态</th>
                <th class="col-actions">操作</th>
              </tr>
            </thead>
            <tbody>
              ${releases.map((rel) => `
                <tr>
                  <td>
                    <button type="button" class="cell-primary-link font-mono fw-600" data-open-release-detail="${escapeHtml(rel.id)}">${escapeHtml(rel.tag)}</button>
                    <div class="cell-sub">${neutralTag(rel.backend)} <span>${escapeHtml(rel.name)}</span></div>
                  </td>
                  <td>
                    <div class="font-mono text-xs">${escapeHtml(rel.receipt_id)}</div>
                    <div class="cell-sub">${escapeHtml(rel.machine_name || rel.machine_id)} · 签核：${escapeHtml(rel.receipt_reviewer || rel.published_by || '—')}</div>
                  </td>
                  <td>
                    <div class="font-mono text-xs truncate" style="max-width:260px;" title="${escapeHtml(rel.image_ref || '待生成')}">${escapeHtml(rel.image_ref || '待生成')}</div>
                    <div class="cell-sub font-mono">${rel.image_digest ? escapeHtml(rel.image_digest.slice(0, 22) + '…') : '未推送（无 Digest）'}</div>
                  </td>
                  <td>
                    ${rel.privacy_ok === true ? statusTag('隐私扫描通过', 'success', false) : rel.privacy_ok === false ? statusTag('命中隐私阻断', 'error', false) : statusTag('待校验', 'neutral', false)}
                  </td>
                  <td>
                    ${releaseStatusTag(rel.status)}
                    <div class="cell-sub font-mono">${fmtDate(rel.finished_at || rel.created_at)}</div>
                  </td>
                  <td class="col-actions">
                    <div class="row-actions">
                      ${rel.status === 'dry_run_ok'
                        ? `<button type="button" class="btn btn-sm" data-confirm-publish-release="${escapeHtml(rel.id)}" data-target-name="${escapeHtml(rel.tag)}">正式构建推送</button>`
                        : `<button type="button" class="btn btn-sm" data-open-release-detail="${escapeHtml(rel.id)}">详情 / 日志</button>`}
                      ${rel.compose_yaml ? `<button type="button" class="btn btn-sm" data-download-compose="${escapeHtml(rel.id)}">${icon('download', 13)} Compose</button>` : ''}
                      ${renderRowMoreMenu({
                        menuId: `rel:${rel.id}`,
                        openMenuId: ctx.ui.openRowMenuId,
                        items: [
                          { label: '查看构建日志与清单', attrs: `data-open-release-detail="${escapeHtml(rel.id)}"` },
                          { label: '删除交付记录', danger: true, attrs: `data-confirm-delete="release" data-target-id="${escapeHtml(rel.id)}" data-target-name="${escapeHtml(rel.tag)}"` },
                        ],
                      })}
                    </div>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `}
    </div>
  `;
}

function renderDockerfilesTab(ctx) {
  const dockerfiles = ctx.data.dockerfiles || [];
  const xeMeta = (ctx.data.catalogMeta || {}).xengine || {};
  const srcText = xeMeta.status === 'ok'
    ? `本地代码真源：${xeMeta.localPath}/deploy/docker/ · ${fmtDate(xeMeta.detectedAt)}`
    : (xeMeta.message || '尚未检测到本地 XEngine 代码目录');

  return `
    <div class="card-l2">
      <div class="panel-layer2">
        <div class="filter-left">
          <span class="text-xs text-subtle font-mono truncate" style="max-width:680px;" title="${escapeHtml(srcText)}">${escapeHtml(srcText)}</span>
        </div>
      </div>
      ${dockerfiles.length === 0 ? emptyState({
        title: '未检测到本地 XEngine Dockerfile 清单（0）',
        description: '请先在「组件与环境」导入本地 XEngine 目录或离线源码包，系统将自动自省扫描 deploy/docker/Dockerfile.*。',
        actionHtml: `<button type="button" class="btn" data-nav="components">前往「组件与环境」</button>`,
      }) : `
        <div class="table-scroll" data-scroll-key="releases-dockerfiles-table">
          <table class="data-table">
            <thead><tr><th>Dockerfile</th><th>硬件后端</th><th>首条 FROM 基础镜像</th><th class="col-num">行数</th><th class="col-actions">操作</th></tr></thead>
            <tbody>
              ${dockerfiles.map((df) => {
                const cmd = `python3 XEngine/scripts/publish_release_image.py --backend ${df.backend}`;
                return `
                  <tr>
                    <td><div class="font-mono fw-500">${escapeHtml(df.name)}</div><div class="cell-sub font-mono">${escapeHtml(df.path)}</div></td>
                    <td>${neutralTag(df.backend)}</td>
                    <td class="font-mono text-xs text-muted">${escapeHtml(df.baseFrom || '—')}</td>
                    <td class="col-num font-mono">${df.lineCount}</td>
                    <td class="col-actions"><button type="button" class="btn btn-sm" data-copy="${escapeHtml(cmd)}">${icon('copy', 13)} 复制构建命令</button></td>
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

export function renderReleases(ctx) {
  if (ctx.ui.releaseSubpage) {
    return ctx.ui.releaseSubpage.mode === 'evo-export'
      ? renderEvoExportSubpage(ctx, ctx.ui.releaseSubpage)
      : renderReleaseImageSubpage(ctx, ctx.ui.releaseSubpage);
  }

  const rawTab = ctx.ui.releaseTab || 'evolution';
  const tab = ['evolution', 'images', 'dockerfiles'].includes(rawTab) ? rawTab : 'evolution';
  const exportsList = ctx.data.evolutionExports || [];
  const releases = ctx.data.releases || [];
  const dockerfiles = ctx.data.dockerfiles || [];
  const busyXe = ctx.ui.busyKey === 'catalog:xengine';

  const subnavCta = tab === 'evolution'
    ? `<button type="button" class="btn btn-primary" data-open-evo-export-form="1">${icon('upload', 14)} 导出代码演化成果</button>`
    : tab === 'images'
      ? `<button type="button" class="btn btn-primary" data-open-release-form="1">${icon('plus', 14)} 创建成品镜像交付</button>`
      : `<button type="button" class="btn" ${busyXe ? 'disabled' : ''} data-refresh-local-catalog="xengine">${icon('refresh', 14)} ${busyXe ? '检测中…' : '重新检测本地代码'}</button>`;

  return `
    <div class="page-subnav">
      <div class="pill-tabs" role="tablist">
        <button type="button" class="pill-tab ${tab === 'evolution' ? 'active' : ''}" data-release-tab="evolution">
          代码演化成果导出 <span class="tab-count font-mono">${exportsList.length}</span>
        </button>
        <button type="button" class="pill-tab ${tab === 'images' ? 'active' : ''}" data-release-tab="images">
          成品镜像构建交付 <span class="tab-count font-mono">${releases.length}</span>
        </button>
        <button type="button" class="pill-tab ${tab === 'dockerfiles' ? 'active' : ''}" data-release-tab="dockerfiles">
          后端 Dockerfile 目录 <span class="tab-count font-mono">${dockerfiles.length}</span>
        </button>
      </div>
      <div class="flex-row" style="gap:8px;">
        ${subnavCta}
      </div>
    </div>

    <div class="page-body">
      ${tab === 'evolution'
        ? renderEvolutionExportsTab(ctx)
        : tab === 'images'
          ? renderImageReleasesTab(ctx)
          : renderDockerfilesTab(ctx)}
    </div>
  `;
}
