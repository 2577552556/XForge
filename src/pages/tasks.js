// 任务流水线 — 3 步极简发起 (#tasks/new) + 顶部实时 5 步执行进度卡 + 占卡沙箱状态条
import { icon } from '../components/icons.js';
import {
  emptyState,
  escapeHtml,
  fmtDate,
  neutralTag,
  statusTag,
} from '../components/primitives.js';

const MODE_LABELS = {
  deploy_preflight: '① 部署预检',
  preflight_only: '① 部署预检',
  day0_bringup: '① Day-0 预检',
  baseline_capture: '② 建立优化前基线',
  candidate_verify: '③ 优化后回归验收',
  evalith_verify: '③ 优化后回归验收',
  evolve_and_verify: '③ 优化后回归验收',
};

const MODE_CARDS = [
  {
    id: 'deploy_preflight',
    badge: '步骤 ①',
    title: '部署可行性预检',
    desc: '检查本地 XEngine 是否原生支持该模型（不占卡、不启容器，几秒出结果）。',
    defaultNameSuffix: '部署预检',
    defaultKeepSandbox: false,
  },
  {
    id: 'baseline_capture',
    badge: '步骤 ②',
    title: '建立优化前基线',
    desc: '自动起沙箱 → 跑 Evalith 门控与压测 → 归档为同「硬件×模型」基准标尺。',
    defaultNameSuffix: '优化前基线',
    defaultKeepSandbox: false,
  },
  {
    id: 'candidate_verify',
    badge: '步骤 ③',
    title: '优化后回归验收',
    desc: '拉新冷容器 → 对比基线跑同口径 Evalith → 保留沙箱直通「人工验收台」。',
    defaultNameSuffix: '优化后回归验收',
    defaultKeepSandbox: true,
  },
];

function taskStatusTag(st) {
  const map = {
    queued: ['排队中', 'info'],
    running: ['执行中', 'navy'],
    awaiting_review: ['待人工验收', 'warning'],
    completed: ['已完成', 'success'],
    failed: ['执行失败', 'error'],
    cancelled: ['已取消', 'neutral'],
  };
  const [lbl, tone] = map[st] || [st, 'neutral'];
  return statusTag(lbl, tone, true);
}

function verdictBadge(v) {
  if (!v) return '';
  if (v === 'ACCEPTED' || v === 'BASELINE_OK' || v === 'PASSED') return statusTag(v, 'success', false);
  if (v === 'REJECTED' || v === 'GATE_FAILED') return statusTag(v, 'error', false);
  return statusTag(v, 'warning', false);
}

function sandboxStatusTag(s) {
  const map = {
    running: ['运行中', 'success'],
    starting: ['启动中', 'navy'],
    stopped: ['已释放', 'neutral'],
    error: ['异常', 'error'],
  };
  const [lbl, tone] = map[s.status] || [s.status, 'neutral'];
  return statusTag(lbl, tone, true);
}

function deriveTaskSteps(t) {
  const isPreflight = t.task_mode === 'deploy_preflight' || t.task_mode === 'preflight_only';
  const stepNames = isPreflight
    ? ['锁定本地代码', '离线 capabilities 预检', '输出预检结论']
    : ['锁定本地代码', '离线预检', '拉起受管沙箱', 'Evalith 门控与压测', '入库推送验收'];

  const cur = (t.current_step || '').toLowerCase();
  const logs = (t.logs || '').toLowerCase();
  const combined = `${cur}\n${logs}`;
  let activeIdx = 0;

  if (isPreflight) {
    if (t.status === 'completed') activeIdx = 3;
    else if (combined.includes('capabilities') || combined.includes('预检')) activeIdx = 1;
    else activeIdx = 0;
  } else {
    if (t.status === 'completed' || t.status === 'awaiting_review') activeIdx = 5;
    else if (combined.includes('receipt') || combined.includes('入库') || combined.includes('验收')) activeIdx = 4;
    else if (combined.includes('evalith') || combined.includes('门控') || combined.includes('压测')) activeIdx = 3;
    else if (combined.includes('沙箱') || combined.includes('sandbox') || combined.includes('/ready') || combined.includes('容器')) activeIdx = 2;
    else if (combined.includes('capabilities') || combined.includes('预检')) activeIdx = 1;
    else activeIdx = 0;
  }

  return stepNames.map((label, idx) => {
    let state = 'todo';
    if (idx < activeIdx) state = 'done';
    else if (idx === activeIdx) {
      if (t.status === 'failed') state = 'error';
      else if (t.status === 'cancelled') state = 'todo';
      else if (t.status === 'completed' || t.status === 'awaiting_review') state = 'done';
      else state = 'active';
    }
    return { label, state };
  });
}

export function initTaskForm(ctx, opts = {}) {
  const allowedMachines = (ctx.data.machines || []).filter((m) => m.auth_status !== 'forbidden');
  const weights = ctx.data.weights || [];
  const images = ctx.data.baseImages || [];
  const cvs = ctx.data.componentVersions || [];
  const suites = ctx.data.evalithSuites || [];
  const runningSandboxes = (ctx.data.sandboxes || []).filter((s) => s.status === 'running');
  const baselines = (ctx.data.receipts || []).filter((r) => r.isAgentBaseline || r.phaseTag === 'baseline');
  const defComp = (c) => (cvs.find((v) => v.component === c && v.is_default) || cvs.find((v) => v.component === c))?.id || '';

  const defWeight = (opts.weightId && weights.find((w) => w.id === opts.weightId)) || weights[0];
  const defMachine = allowedMachines.find((m) => m.id === defWeight?.machine_id) || allowedMachines[0];
  const gpus = defMachine?.last_probe?.gpus || [];
  const firstFreeGpu = gpus.find((g) => (g.memUsedMiB || 0) < 1024);

  const weightBaselines = defWeight
    ? baselines.filter((r) => (r.model || '').toLowerCase().includes((defWeight.name || '').toLowerCase()))
    : baselines;
  const matchedBaseline = weightBaselines[0] || baselines[0];

  const defaultMode = opts.mode || (matchedBaseline ? 'candidate_verify' : 'baseline_capture');
  const modeMeta = MODE_CARDS.find((c) => c.id === defaultMode) || MODE_CARDS[1];
  const defSuite = suites.find((s) => s.id === 'quick_smoke')?.id || suites[0]?.id || 'quick_smoke';

  ctx.ui.taskForm = {
    name: defWeight ? `${defWeight.name} · ${modeMeta.defaultNameSuffix}` : `新建${modeMeta.defaultNameSuffix}任务`,
    nameTouched: false,
    task_mode: defaultMode,
    machine_id: defMachine?.id || '',
    gpu_indices: firstFreeGpu ? String(firstFreeGpu.index) : '0',
    weight_id: defWeight?.id || '',
    base_image_id: (images.find((i) => i.is_default) || images[0])?.id || '',
    xengine_version_id: defComp('xengine'),
    evolith_version_id: defComp('evolith'),
    evalith_version_id: defComp('evalith'),
    suite_id: defSuite,
    baseline_receipt_id: matchedBaseline?.id || '',
    sandbox_source: 'auto',
    sandbox_id: runningSandboxes[0]?.id || '',
    sandbox_endpoint: '',
    keep_sandbox_for_review: modeMeta.defaultKeepSandbox,
    enable_logprob_probe: false,
    enable_greedy_probe: false,
    max_model_len: '32768',
    kv_cache_dtype: 'auto',
    auto_stop_hours: '4',
    extra_args: '',
  };
  return ctx.ui.taskForm;
}

function renderTaskCreateSubpage(ctx) {
  const f = ctx.ui.taskForm || initTaskForm(ctx);
  const allowedMachines = (ctx.data.machines || []).filter((m) => m.auth_status !== 'forbidden');
  const weights = ctx.data.weights || [];
  const images = ctx.data.baseImages || [];
  const cvs = ctx.data.componentVersions || [];
  const suites = ctx.data.evalithSuites || [];
  const runningSandboxes = (ctx.data.sandboxes || []).filter((s) => s.status === 'running');
  const receipts = ctx.data.receipts || [];

  const selMachine = allowedMachines.find((m) => m.id === f.machine_id) || allowedMachines[0];
  const selWeight = weights.find((w) => w.id === f.weight_id);
  const selImage = images.find((i) => i.id === f.base_image_id);
  const selSuite = suites.find((s) => s.id === f.suite_id);
  const selBaseline = receipts.find((r) => r.id === f.baseline_receipt_id);
  const gpus = selMachine?.last_probe?.gpus || [];
  const selectedGpuList = String(f.gpu_indices || '0').split(',').map((s) => s.trim()).filter(Boolean);
  const tpCount = Math.max(1, selectedGpuList.length);
  const byComp = (c) => cvs.filter((v) => v.component === c);
  const selXe = cvs.find((v) => v.id === f.xengine_version_id);
  const selEv = cvs.find((v) => v.id === f.evalith_version_id);

  const isPreflight = f.task_mode === 'deploy_preflight';
  const canSubmit = Boolean(allowedMachines.length && weights.length && f.machine_id && f.weight_id);

  const tasks = ctx.data.tasks || [];
  const activeSandboxes = (ctx.data.sandboxes || []).filter((s) => s.status === 'running' || s.status === 'starting');
  const totalSandboxes = (ctx.data.sandboxes || []).length;

  const defaultSummaryText = [
    selXe ? selXe.name : '未选 XEngine',
    selEv ? selEv.name : '未选 Evalith',
    selImage ? selImage.name : '未选镜像',
    f.sandbox_source === 'auto' ? `自动冷容器 · ${f.auto_stop_hours}h 自动释卡` : (f.sandbox_source === 'existing' ? '复用已有沙箱' : '外部端点'),
  ].join(' · ');

  return `
    <div class="page-subnav">
      <div class="pill-tabs" role="tablist">
        <button type="button" class="pill-tab" data-close-task-create="1" data-task-view="tasks">
          任务流水线 <span class="tab-count">${tasks.length}</span>
        </button>
        <button type="button" class="pill-tab active" data-open-task-form="1">
          ${icon('play', 13)} 新建验证任务
        </button>
        <button type="button" class="pill-tab" data-close-task-create="1" data-task-view="sandboxes">
          受管沙箱 <span class="tab-count">${activeSandboxes.length}/${totalSandboxes}</span>
        </button>
      </div>
      <div class="flex-row">
        <button type="button" class="btn" data-close-task-create="1">取消</button>
        <button type="button" class="btn btn-primary" ${canSubmit ? '' : 'disabled'} data-submit-task="1">${icon('play', 14)} 立即启动执行</button>
      </div>
    </div>

    <div class="page-body">
      <div class="grid-bento-12">
        <!-- 左侧 8 列：3 步极简主表单 + 1 个折叠高级区 -->
        <div class="span-8 flex-col" style="gap:14px;">

          <!-- Step 1: 做什么 -->
          <div class="card-l2-padded flex-col" style="gap:10px;">
            <div class="flex-between">
              <h2 class="card-title">1. 选择要执行的阶段</h2>
              <span class="text-xs text-subtle">选好场景后，下方参数自动按默认值就绪</span>
            </div>
            <div class="kv-grid cols-3" style="gap:10px;">
              ${MODE_CARDS.map((mc) => {
                const active = f.task_mode === mc.id;
                return `
                  <button type="button" class="card-l3 flex-col" style="text-align:left;cursor:pointer;gap:5px;border:1.5px solid ${active ? 'var(--c-navy)' : 'var(--border-subtle)'};background:${active ? 'var(--bg-selected, rgba(15,23,42,0.04))' : 'var(--bg-surface)'};" data-select-task-mode="${mc.id}">
                    <div class="flex-between" style="width:100%;">
                      <span class="text-xs fw-600" style="color:${active ? 'var(--c-navy)' : 'var(--text-subtle)'};">${mc.badge}</span>
                      ${active ? statusTag('已选', 'navy', false) : ''}
                    </div>
                    <div class="fw-600 text-sm">${mc.title}</div>
                    <div class="text-xs text-muted" style="line-height:1.45;">${mc.desc}</div>
                  </button>
                `;
              }).join('')}
            </div>
          </div>

          <!-- Step 2: 测哪个模型 & 空闲卡 -->
          <div class="card-l2-padded flex-col" style="gap:12px;">
            <h2 class="card-title">2. 选择模型权重与 GPU 卡</h2>
            <div class="kv-grid cols-2">
              <div class="field-group">
                <label class="field-label">模型权重 *</label>
                <select class="select-ctrl" style="height:40px;" data-task-field="weight_id">
                  ${weights.length ? weights.map((w) => `<option value="${escapeHtml(w.id)}" ${f.weight_id === w.id ? 'selected' : ''}>${escapeHtml(w.name)} (${escapeHtml(w.machine_name || '')})</option>`).join('') : '<option value="">请先在「模型权重」扫描导入</option>'}
                </select>
                ${selWeight ? `<span class="field-help font-mono">${escapeHtml(selWeight.path)} · ${escapeHtml(selWeight.metadata?.modelType || '未解析')}</span>` : ''}
              </div>
              <div class="field-group">
                <label class="field-label">目标算力机 *</label>
                <select class="select-ctrl" style="height:40px;" data-task-field="machine_id">
                  ${allowedMachines.length ? allowedMachines.map((m) => `<option value="${escapeHtml(m.id)}" ${f.machine_id === m.id ? 'selected' : ''}>${escapeHtml(m.name)} (${escapeHtml(m.backend)})</option>`).join('') : '<option value="">请先在「算力机器」登记可用节点</option>'}
                </select>
                ${selMachine ? `<span class="field-help">${escapeHtml(selMachine.hardware_summary || selMachine.backend)} · 自动推算 TP=${tpCount}</span>` : ''}
              </div>
            </div>

            ${!isPreflight && gpus.length ? `
              <div class="field-group">
                <label class="field-label">点击选择空闲 GPU（当前已选：GPU ${escapeHtml(f.gpu_indices || '0')}，TP=${tpCount}）</label>
                <div class="flex-row flex-wrap" style="gap:6px;">
                  ${gpus.map((g) => {
                    const idx = String(g.index);
                    const picked = selectedGpuList.includes(idx);
                    const free = (g.memUsedMiB || 0) < 1024;
                    return `
                      <button type="button" class="btn btn-sm ${picked ? 'btn-primary' : ''}" data-toggle-task-gpu="${idx}" title="显存 ${g.memUsedMiB || 0}/${g.memTotalMiB || 0} MiB">
                        GPU ${idx} · ${free ? '空闲' : `${Math.round((g.memUsedMiB || 0) / 1024)}G占用`}
                      </button>
                    `;
                  }).join('')}
                </div>
              </div>
            ` : ''}
          </div>

          <!-- Step 3: 评测强度与基线（仅非预检模式） -->
          ${!isPreflight ? `
            <div class="card-l2-padded flex-col" style="gap:12px;">
              <div class="flex-between flex-wrap">
                <h2 class="card-title">3. 选择评测套件与对比基线</h2>
                <button type="button" class="btn btn-sm" ${ctx.ui.busyKey === 'catalog:evalith' ? 'disabled' : ''} data-refresh-local-catalog="evalith">${icon('refresh', 12)} 重检本地套件</button>
              </div>
              <div class="kv-grid cols-2">
                <div class="field-group">
                  <label class="field-label">Evalith 评测套件 *</label>
                  <select class="select-ctrl" style="height:40px;" data-task-field="suite_id">
                    ${suites.length ? suites.map((s) => `<option value="${escapeHtml(s.id)}" ${f.suite_id === s.id ? 'selected' : ''}>${escapeHtml(s.name)} · ${s.gates}G/${s.scenarios}S</option>`).join('') : '<option value="">未检测到本地 Evalith 套件</option>'}
                  </select>
                  <span class="field-help">${selSuite ? escapeHtml(selSuite.description) : '优先建议先用 quick_smoke（约 1–2 分钟）'}</span>
                </div>
                ${f.task_mode === 'candidate_verify' ? `
                  <div class="field-group">
                    <label class="field-label">对比基线报告 (--incumbent)</label>
                    <select class="select-ctrl" style="height:40px;" data-task-field="baseline_receipt_id">
                      <option value="">不对比基线（仅跑单次验收）</option>
                      ${receipts.map((r) => `<option value="${escapeHtml(r.id)}" ${f.baseline_receipt_id === r.id ? 'selected' : ''}>${r.isAgentBaseline ? '[基线] ' : ''}${escapeHtml(r.id)} · ${escapeHtml(r.model)}</option>`).join('')}
                    </select>
                    <span class="field-help">${selBaseline ? `将自动对标 ${selBaseline.id}` : '若暂无基线，建议先跑「步骤 ② 建立优化前基线」'}</span>
                  </div>
                ` : `
                  <div class="card-l3 flex-col" style="gap:4px;justify-content:center;">
                    <div class="text-xs fw-600">基线自动归档</div>
                    <div class="text-xs text-muted">门控通过后自动设为同「硬件×模型」基准标尺，后续优化版本将自动与之对比。</div>
                  </div>
                `}
              </div>
            </div>
          ` : ''}

          <!-- 折叠高级区：默认收起，保持页面极简 -->
          <details class="card-l2-padded">
            <summary class="flex-between flex-wrap" style="cursor:pointer;list-style:none;gap:8px;">
              <div>
                <div class="text-sm fw-600">高级参数（已按资产筹备默认就绪，点此展开微调）</div>
                <div class="text-xs text-subtle font-mono" style="margin-top:2px;">${escapeHtml(defaultSummaryText)}</div>
              </div>
              <span class="text-xs text-subtle">展开 ▾</span>
            </summary>
            <div class="flex-col" style="gap:14px;margin-top:14px;padding-top:12px;border-top:1px solid var(--border-subtle);">
              <div class="kv-grid cols-2">
                <div class="field-group">
                  <label class="field-label">任务名称</label>
                  <input class="input-field" value="${escapeHtml(f.name)}" data-task-field="name" />
                </div>
                <div class="field-group">
                  <label class="field-label">基础运行镜像</label>
                  <select class="select-ctrl" style="height:40px;" data-task-field="base_image_id">
                    ${images.map((im) => `<option value="${escapeHtml(im.id)}" ${f.base_image_id === im.id ? 'selected' : ''}>${escapeHtml(im.name)} (${escapeHtml(im.backend)})</option>`).join('')}
                  </select>
                </div>
              </div>

              <div class="kv-grid cols-3">
                <div class="field-group">
                  <label class="field-label">XEngine 版本</label>
                  <select class="select-ctrl" style="height:38px;" data-task-field="xengine_version_id">
                    ${byComp('xengine').map((v) => `<option value="${escapeHtml(v.id)}" ${f.xengine_version_id === v.id ? 'selected' : ''}>${escapeHtml(v.name)}</option>`).join('')}
                  </select>
                </div>
                <div class="field-group">
                  <label class="field-label">Evalith 版本</label>
                  <select class="select-ctrl" style="height:38px;" data-task-field="evalith_version_id">
                    ${byComp('evalith').map((v) => `<option value="${escapeHtml(v.id)}" ${f.evalith_version_id === v.id ? 'selected' : ''}>${escapeHtml(v.name)}</option>`).join('')}
                  </select>
                </div>
                <div class="field-group">
                  <label class="field-label">Evolith 版本</label>
                  <select class="select-ctrl" style="height:38px;" data-task-field="evolith_version_id">
                    ${byComp('evolith').map((v) => `<option value="${escapeHtml(v.id)}" ${f.evolith_version_id === v.id ? 'selected' : ''}>${escapeHtml(v.name)}</option>`).join('')}
                  </select>
                </div>
              </div>

              ${!isPreflight ? `
                <div class="kv-grid cols-2">
                  <div class="field-group">
                    <label class="field-label">沙箱来源</label>
                    <select class="select-ctrl" style="height:38px;" data-task-field="sandbox_source">
                      <option value="auto" ${f.sandbox_source === 'auto' ? 'selected' : ''}>自动在选定空闲 GPU 启动全新受管冷容器</option>
                      <option value="existing" ${f.sandbox_source === 'existing' ? 'selected' : ''}>复用运行中的受管沙箱 (${runningSandboxes.length})</option>
                      <option value="external" ${f.sandbox_source === 'external' ? 'selected' : ''}>连接目标机已有外部端点（如 http://127.0.0.1:8236）</option>
                    </select>
                  </div>
                  ${f.sandbox_source === 'existing' ? `
                    <div class="field-group">
                      <label class="field-label">选择运行中的受管沙箱</label>
                      <select class="select-ctrl" style="height:38px;" data-task-field="sandbox_id">
                        ${runningSandboxes.length ? runningSandboxes.map((s) => `<option value="${escapeHtml(s.id)}" ${f.sandbox_id === s.id ? 'selected' : ''}>${escapeHtml(s.name)} (${escapeHtml(s.endpoint_url)})</option>`).join('') : '<option value="">无运行中沙箱</option>'}
                      </select>
                    </div>
                  ` : f.sandbox_source === 'external' ? `
                    <div class="field-group">
                      <label class="field-label">目标机已有端点 URL</label>
                      <input class="input-field font-mono" value="${escapeHtml(f.sandbox_endpoint)}" data-task-field="sandbox_endpoint" placeholder="http://127.0.0.1:8236" />
                    </div>
                  ` : `
                    <div class="field-group">
                      <label class="field-label">最长上下文 (max_model_len)</label>
                      <input class="input-field font-mono" value="${escapeHtml(f.max_model_len)}" data-task-field="max_model_len" />
                    </div>
                  `}
                </div>

                <div class="kv-grid cols-3">
                  <div class="field-group">
                    <label class="field-label">KV Cache 精度</label>
                    <select class="select-ctrl" style="height:38px;" data-task-field="kv_cache_dtype">
                      <option value="auto" ${f.kv_cache_dtype === 'auto' ? 'selected' : ''}>auto</option>
                      <option value="bf16" ${f.kv_cache_dtype === 'bf16' ? 'selected' : ''}>bf16</option>
                      <option value="fp8" ${f.kv_cache_dtype === 'fp8' ? 'selected' : ''}>fp8</option>
                    </select>
                  </div>
                  <div class="field-group">
                    <label class="field-label">空闲自动释卡 (小时)</label>
                    <input class="input-field font-mono" type="number" min="1" max="24" value="${escapeHtml(f.auto_stop_hours)}" data-task-field="auto_stop_hours" />
                  </div>
                  <div class="field-group">
                    <label class="field-label">附加引擎参数</label>
                    <input class="input-field font-mono" value="${escapeHtml(f.extra_args)}" data-task-field="extra_args" placeholder="例如：--enable-apc" />
                  </div>
                </div>

                <div class="flex-row flex-wrap" style="gap:18px;">
                  <label class="flex-row" style="cursor:pointer;">
                    <input type="checkbox" class="checkbox-ctrl" ${f.keep_sandbox_for_review ? 'checked' : ''} data-task-check="keep_sandbox_for_review" />
                    <span class="text-sm">验证完成后保留沙箱供人工验收台直测</span>
                  </label>
                  <label class="flex-row" style="cursor:pointer;">
                    <input type="checkbox" class="checkbox-ctrl" ${f.enable_logprob_probe ? 'checked' : ''} data-task-check="enable_logprob_probe" />
                    <span class="text-sm">附加 <code>logprob-probe</code></span>
                  </label>
                  <label class="flex-row" style="cursor:pointer;">
                    <input type="checkbox" class="checkbox-ctrl" ${f.enable_greedy_probe ? 'checked' : ''} data-task-check="enable_greedy_probe" />
                    <span class="text-sm">附加 <code>greedy-probe</code></span>
                  </label>
                </div>
              ` : ''}
            </div>
          </details>
        </div>

        <!-- 右侧 4 列：精炼核对与一键启动 -->
        <div class="span-4 flex-col" style="gap:14px;">
          <div class="card-l2-padded flex-col" style="gap:12px;position:sticky;top:16px;">
            <div class="flex-between">
              <h2 class="card-title">启动前核对</h2>
              ${statusTag(MODE_LABELS[f.task_mode] || f.task_mode, 'navy', false)}
            </div>
            <div class="card-l3 flex-col" style="gap:6px;">
              <div class="flex-between text-xs"><span class="text-subtle">模型权重</span><span class="fw-500 truncate" style="max-width:190px;">${escapeHtml(selWeight?.name || '未选')}</span></div>
              <div class="flex-between text-xs"><span class="text-subtle">算力机 / GPU</span><span class="font-mono">${escapeHtml(selMachine?.name || '未选')}${isPreflight ? ' (不占卡)' : ` · GPU ${escapeHtml(f.gpu_indices || '0')} (TP=${tpCount})`}</span></div>
              <div class="flex-between text-xs"><span class="text-subtle">本地 XEngine</span><span class="font-mono truncate" style="max-width:170px;">${escapeHtml(selXe?.name || '默认')}</span></div>
              ${!isPreflight ? `
                <div class="flex-between text-xs"><span class="text-subtle">评测套件</span><span class="font-mono">${escapeHtml(f.suite_id)}</span></div>
                <div class="flex-between text-xs"><span class="text-subtle">完成后沙箱</span><span>${f.keep_sandbox_for_review ? '保留待人工试测' : '自动停机释卡'}</span></div>
              ` : ''}
            </div>
            <button type="button" class="btn btn-primary" style="width:100%;height:40px;justify-content:center;" ${canSubmit ? '' : 'disabled'} data-submit-task="1">
              ${icon('play', 14)} 立即启动执行
            </button>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderFocusTaskCard(t) {
  const steps = deriveTaskSteps(t);
  const logLines = (t.logs || '').trim().split('\n').filter(Boolean);
  const tailLogs = logLines.slice(-10).join('\n');
  const isRunning = ['queued', 'running'].includes(t.status);
  const isPreflight = t.task_mode === 'deploy_preflight' || t.task_mode === 'preflight_only';

  let nextBtnHtml = '';
  if (t.status === 'awaiting_review' && t.result_receipt_id) {
    nextBtnHtml = `<button type="button" class="btn btn-sm btn-primary" data-goto-review="${escapeHtml(t.result_receipt_id)}">${icon('review', 13)} 立即进入人工验收台试测签核</button>`;
  } else if (t.status === 'completed' && isPreflight) {
    nextBtnHtml = `<button type="button" class="btn btn-sm btn-primary" data-quick-launch-task="baseline_capture" data-weight-id="${escapeHtml(t.weight_id)}">${icon('play', 13)} 下一步：建立优化前基线</button>`;
  } else if (t.status === 'completed' && t.task_mode === 'baseline_capture') {
    nextBtnHtml = `
      ${t.result_receipt_id ? `<button type="button" class="btn btn-sm" data-open-receipt="${escapeHtml(t.result_receipt_id)}">查看基线报告</button>` : ''}
      <button type="button" class="btn btn-sm btn-primary" data-quick-launch-task="candidate_verify" data-weight-id="${escapeHtml(t.weight_id)}">${icon('play', 13)} 下一步：发起优化后回归验收</button>
    `;
  } else if (t.status === 'failed') {
    nextBtnHtml = `<button type="button" class="btn btn-sm btn-primary" data-quick-launch-task="${escapeHtml(t.task_mode)}" data-weight-id="${escapeHtml(t.weight_id)}">${icon('refresh', 13)} 重新发起</button>`;
  }

  return `
    <div class="card-l2-padded flex-col" style="gap:12px;">
      <div class="flex-between flex-wrap" style="gap:8px;">
        <div class="flex-row flex-wrap" style="gap:8px;">
          ${taskStatusTag(t.status)}
          ${verdictBadge(t.verdict_status)}
          <span class="fw-600 text-sm">${escapeHtml(t.name)}</span>
          ${neutralTag(MODE_LABELS[t.task_mode] || t.task_mode)}
          <span class="font-mono text-xs text-subtle">${escapeHtml(t.machine_name || t.machine_id)} · GPU ${escapeHtml(t.gpu_indices)}</span>
        </div>
        <div class="flex-row" style="gap:6px;">
          <button type="button" class="btn btn-sm" data-open-task-detail="${escapeHtml(t.id)}">完整日志</button>
          ${isRunning ? `<button type="button" class="btn btn-sm btn-danger-soft" data-cancel-task="${escapeHtml(t.id)}">取消任务</button>` : ''}
          ${nextBtnHtml}
        </div>
      </div>

      <div style="display:grid;grid-template-columns:repeat(${steps.length},minmax(0,1fr));gap:6px;">
        ${steps.map((st, i) => {
          const bg = st.state === 'done'
            ? 'var(--c-success-soft, rgba(16,185,129,0.12))'
            : st.state === 'active'
              ? 'var(--c-navy-soft, rgba(30,41,59,0.12))'
              : st.state === 'error'
                ? 'var(--c-error-soft, rgba(239,68,68,0.12))'
                : 'var(--bg-subtle, rgba(148,163,184,0.08))';
          const color = st.state === 'done'
            ? 'var(--c-success)'
            : st.state === 'error'
              ? 'var(--c-error)'
              : st.state === 'active'
                ? 'var(--text-primary)'
                : 'var(--text-subtle)';
          const mark = st.state === 'done' ? '✓ ' : st.state === 'error' ? '✕ ' : st.state === 'active' ? '● ' : `${i + 1}. `;
          return `<div class="text-xs font-mono" style="padding:6px 8px;border-radius:6px;background:${bg};color:${color};font-weight:${st.state === 'active' || st.state === 'done' || st.state === 'error' ? 600 : 400};">${mark}${escapeHtml(st.label)}</div>`;
        }).join('')}
      </div>

      <div class="text-xs ${t.error_message ? '' : 'text-muted'}" style="${t.error_message ? 'color:var(--c-error);font-weight:500;' : ''}">
        当前状态：${escapeHtml(t.error_message || t.current_step || '等待调度…')}
      </div>

      ${tailLogs ? `
        <details ${isRunning || t.status === 'failed' ? 'open' : ''}>
          <summary class="text-xs text-subtle" style="cursor:pointer;">实时执行日志（最近 10 行）</summary>
          <pre class="font-mono text-xs" style="margin:6px 0 0;padding:10px;border-radius:8px;background:var(--bg-code, #0f172a);color:var(--text-code, #e2e8f0);max-height:190px;overflow:auto;white-space:pre-wrap;">${escapeHtml(tailLogs)}</pre>
        </details>
      ` : ''}
    </div>
  `;
}

export function renderTasks(ctx) {
  if (ctx.ui.taskSubpage === 'new') {
    return renderTaskCreateSubpage(ctx);
  }

  const tasks = ctx.data.tasks || [];
  const sandboxes = ctx.data.sandboxes || [];
  const viewTab = ctx.ui.taskViewTab || 'tasks';
  const filter = ctx.ui.taskFilter || 'all';
  const machines = (ctx.data.machines || []).filter((m) => m.auth_status !== 'forbidden');
  const weights = ctx.data.weights || [];

  const filteredTasks = tasks.filter((t) => {
    if (filter === 'running') return ['queued', 'running'].includes(t.status);
    if (filter === 'review') return t.status === 'awaiting_review';
    if (filter === 'done') return ['completed', 'failed', 'cancelled'].includes(t.status);
    return true;
  });

  const runningSandboxes = sandboxes.filter((s) => s.status === 'running' || s.status === 'starting');
  const focusTask = tasks.find((t) => ['queued', 'running'].includes(t.status)) || tasks[0] || null;
  const canLaunch = machines.length > 0 && weights.length > 0;

  return `
    <div class="page-subnav">
      <div class="pill-tabs" role="tablist">
        <button type="button" class="pill-tab ${viewTab === 'tasks' ? 'active' : ''}" data-task-view="tasks">
          任务流水线 <span class="tab-count">${tasks.length}</span>
        </button>
        <button type="button" class="pill-tab" data-open-task-form="1">
          ${icon('play', 13)} 新建验证任务
        </button>
        <button type="button" class="pill-tab ${viewTab === 'sandboxes' ? 'active' : ''}" data-task-view="sandboxes">
          受管沙箱 <span class="tab-count">${runningSandboxes.length}/${sandboxes.length}</span>
        </button>
      </div>
      <div class="flex-row">
        ${viewTab === 'tasks' ? `
          <button type="button" class="btn btn-primary" ${canLaunch ? '' : 'disabled'} data-open-task-form="1">
            ${icon('play', 14)} 新建并启动任务
          </button>
        ` : `
          <button type="button" class="btn btn-primary" ${canLaunch ? '' : 'disabled'} data-open-sandbox-form="1">
            ${icon('plus', 14)} 手动启动沙箱
          </button>
        `}
      </div>
    </div>

    <div class="page-body">
      ${viewTab === 'tasks' ? `
        <!-- 紧凑占卡沙箱状态条（有运行中沙箱时才出现，不干扰日常视图） -->
        ${runningSandboxes.length > 0 ? `
          <div class="card-l2-padded flex-between flex-wrap" style="padding:10px 14px;gap:8px;">
            <div class="flex-row flex-wrap" style="gap:8px;">
              ${statusTag(`占卡沙箱 ${runningSandboxes.length} 个`, 'success', true)}
              ${runningSandboxes.map((s) => `
                <span class="font-mono text-xs">
                  <strong>${escapeHtml(s.machine_name || s.machine_id)} GPU ${escapeHtml(s.gpu_indices)}</strong> (${escapeHtml(s.served_model_name)})
                  <button type="button" class="btn btn-sm" style="margin-left:4px;" data-open-sandbox-logs="${escapeHtml(s.id)}">日志</button>
                  <button type="button" class="btn btn-sm btn-danger-soft" style="margin-left:2px;" data-confirm-stop-sandbox="${escapeHtml(s.id)}" data-target-name="${escapeHtml(s.container_name)}">释卡</button>
                </span>
              `).join('')}
            </div>
            <button type="button" class="btn btn-sm" data-task-view="sandboxes">管理全部沙箱 →</button>
          </div>
        ` : ''}

        <!-- 顶部焦点任务可视化 5 步进度卡 -->
        ${focusTask ? renderFocusTaskCard(focusTask) : ''}

        <div class="card-l2">
          <div class="panel-layer1">
            <div class="underline-tabs" role="tablist">
              <button type="button" class="underline-tab ${filter === 'all' ? 'active' : ''}" data-tf-tab="all">全部任务 <span class="tab-count">${tasks.length}</span></button>
              <button type="button" class="underline-tab ${filter === 'running' ? 'active' : ''}" data-tf-tab="running">执行中 <span class="tab-count">${tasks.filter((t) => ['queued', 'running'].includes(t.status)).length}</span></button>
              <button type="button" class="underline-tab ${filter === 'review' ? 'active' : ''}" data-tf-tab="review">待人工验收 <span class="tab-count">${tasks.filter((t) => t.status === 'awaiting_review').length}</span></button>
              <button type="button" class="underline-tab ${filter === 'done' ? 'active' : ''}" data-tf-tab="done">已结束 <span class="tab-count">${tasks.filter((t) => ['completed', 'failed', 'cancelled'].includes(t.status)).length}</span></button>
            </div>
            <div class="layer1-summary">
              <button type="button" class="icon-btn bordered" title="刷新任务状态" data-reload-all="1">${icon('refresh', 14)}</button>
            </div>
          </div>

          ${filteredTasks.length === 0 ? emptyState({
            title: tasks.length === 0 ? '还没有发起过验证任务' : '当前筛选下暂无任务',
            description: '点「新建并启动任务」，3 步选好模型与场景即可自动跑通（也可直接从「工作台」推进板一键发起）。',
            actionHtml: `<button type="button" class="btn btn-primary" ${canLaunch ? '' : 'disabled'} data-open-task-form="1">${icon('play', 14)} 发起第一个任务</button>`,
          }) : `
            <div class="table-scroll">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>任务 / 阶段 / 套件</th>
                    <th>模型与机器</th>
                    <th>状态与当前步骤</th>
                    <th class="col-actions">操作</th>
                  </tr>
                </thead>
                <tbody>
                  ${filteredTasks.map((t) => `
                    <tr>
                      <td>
                        <button type="button" class="cell-primary-link fw-500" data-open-task-detail="${escapeHtml(t.id)}">${escapeHtml(t.name)}</button>
                        <div class="cell-sub">${neutralTag(MODE_LABELS[t.task_mode] || t.task_mode)} ${neutralTag(t.suite_id || 'quick_smoke')} <span class="font-mono">${fmtDate(t.created_at)}</span></div>
                      </td>
                      <td>
                        <div class="text-sm truncate" style="max-width:220px;">${escapeHtml(t.weight_name || t.weight_id)}</div>
                        <div class="cell-sub font-mono">${escapeHtml(t.machine_name || t.machine_id)} · GPU ${escapeHtml(t.gpu_indices)}</div>
                      </td>
                      <td>
                        <div class="flex-row flex-wrap">${taskStatusTag(t.status)} ${verdictBadge(t.verdict_status)}</div>
                        <div class="cell-sub truncate" style="max-width:280px;" title="${escapeHtml(t.error_message || t.current_step)}">${escapeHtml(t.error_message || t.current_step)}</div>
                      </td>
                      <td class="col-actions">
                        <div class="row-actions">
                          <button type="button" class="btn btn-sm" data-open-task-detail="${escapeHtml(t.id)}">日志</button>
                          ${t.result_receipt_id ? `<button type="button" class="btn btn-sm btn-primary" data-goto-review="${escapeHtml(t.result_receipt_id)}">去验收</button>` : ''}
                          ${['queued', 'running'].includes(t.status)
                            ? `<button type="button" class="btn btn-sm" data-cancel-task="${escapeHtml(t.id)}">取消</button>`
                            : `<button type="button" class="btn btn-sm" data-confirm-delete="task" data-target-id="${escapeHtml(t.id)}" data-target-name="${escapeHtml(t.name)}">删除</button>`}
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
          <div class="card-header">
            <h2 class="card-title">受管 XEngine 沙箱容器 (${sandboxes.length})</h2>
            <span class="text-xs text-subtle">仅监听目标机 127.0.0.1 隔离端口，经 SSH 代理访问；4 小时无操作自动回收</span>
          </div>
          ${sandboxes.length === 0 ? emptyState({
            title: '当前没有受管沙箱容器',
            description: '发起基线或回归任务时会自动在空闲卡拉起受管沙箱，平时无需手动管理。',
            actionHtml: `<button type="button" class="btn btn-primary" ${canLaunch ? '' : 'disabled'} data-open-sandbox-form="1">${icon('plus', 14)} 手动启动沙箱</button>`,
          }) : `
            <div class="table-scroll">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>沙箱名 / 容器名</th>
                    <th>算力机 / GPU / 端点</th>
                    <th>模型与 XEngine</th>
                    <th>状态 / 自动回收</th>
                    <th class="col-actions">操作</th>
                  </tr>
                </thead>
                <tbody>
                  ${sandboxes.map((s) => `
                    <tr>
                      <td>
                        <div class="fw-500 text-sm">${escapeHtml(s.name)}</div>
                        <div class="cell-sub font-mono">${escapeHtml(s.container_name)}</div>
                      </td>
                      <td>
                        <div class="font-mono text-xs">${escapeHtml(s.machine_name || s.machine_id)} · GPU ${escapeHtml(s.gpu_indices)}</div>
                        <div class="cell-sub font-mono">${escapeHtml(s.endpoint_url)}</div>
                      </td>
                      <td>
                        <div class="text-sm truncate" style="max-width:200px;">${escapeHtml(s.weight_name || s.weight_id)}</div>
                        <div class="cell-sub font-mono">${s.xengine_sha ? `XE@${s.xengine_sha.slice(0, 7)}` : '镜像内置 Worker'}</div>
                      </td>
                      <td>
                        ${sandboxStatusTag(s)}
                        <div class="cell-sub font-mono">${s.status === 'running' && s.expires_at ? `自动回收：${fmtDate(s.expires_at)}` : s.stopped_at ? `已停于 ${fmtDate(s.stopped_at)}` : escapeHtml(s.error_message || '—')}</div>
                      </td>
                      <td class="col-actions">
                        <div class="row-actions">
                          <button type="button" class="btn btn-sm" data-check-sandbox="${escapeHtml(s.id)}">探测</button>
                          <button type="button" class="btn btn-sm" data-open-sandbox-logs="${escapeHtml(s.id)}">日志</button>
                          ${s.status === 'running' ? `<button type="button" class="btn btn-sm btn-danger-soft" data-confirm-stop-sandbox="${escapeHtml(s.id)}" data-target-name="${escapeHtml(s.container_name)}">停止释卡</button>` : `<button type="button" class="btn btn-sm" data-confirm-delete="sandbox" data-target-id="${escapeHtml(s.id)}" data-target-name="${escapeHtml(s.name)}">删除</button>`}
                        </div>
                      </td>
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

export { MODE_CARDS };
