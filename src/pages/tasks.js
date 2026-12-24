// 核心串联页：优化前准备 / 优化后回归验收流水线 + 独立新建子页面 (#tasks/new) + 受管沙箱生命周期管理
import { icon } from '../components/icons.js';
import {
  alertBanner,
  emptyState,
  escapeHtml,
  fmtDate,
  kvGrid,
  neutralTag,
  statusTag,
} from '../components/primitives.js';

const MODE_LABELS = {
  deploy_preflight: '① 优化前 · 部署预检',
  preflight_only: '① 优化前 · 部署预检',
  day0_bringup: '① 优化前 · Day-0 预检',
  baseline_capture: '② 优化前 · 建立基线',
  candidate_verify: '③ 优化后 · 回归验收',
  evalith_verify: '③ 优化后 · 回归验收',
  evolve_and_verify: '③ 优化后 · 回归验收',
};

const MODE_CARDS = [
  {
    id: 'deploy_preflight',
    badge: '阶段 ① · 优化前',
    title: '部署可行性离线预检',
    desc: '锁 SHA → 同步 XEngine 源码 → 挂载覆写执行 capabilities --json，判定原生支持或需 Day-0 Runner（不占卡、不启容器）。',
    defaultNameSuffix: '部署预检',
    defaultKeepSandbox: false,
  },
  {
    id: 'baseline_capture',
    badge: '阶段 ② · 优化前',
    title: '建立优化前基线',
    desc: '预检 → 空闲卡拉受管沙箱 → 跑 Evalith 门控与压测（+ 可选概率指纹）→ 永久入库并自动标记为同硬件×模型基线。',
    defaultNameSuffix: '优化前基线',
    defaultKeepSandbox: false,
  },
  {
    id: 'candidate_verify',
    badge: '阶段 ③ · 优化后',
    title: '优化后回归验收',
    desc: '拉全新冷容器 → 下发基线作为 --incumbent 跑同口径 Evalith 对比 → 保留沙箱在线并推入「人工验收台」直测签核。',
    defaultNameSuffix: '优化后回归验收',
    defaultKeepSandbox: true,
  },
];

function taskStatusTag(st) {
  const map = {
    queued: ['排队中', 'info'],
    running: ['执行中', 'navy'],
    awaiting_review: ['待人工确认', 'warning'],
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

export function initTaskForm(ctx) {
  const allowedMachines = (ctx.data.machines || []).filter((m) => m.auth_status !== 'forbidden');
  const weights = ctx.data.weights || [];
  const images = ctx.data.baseImages || [];
  const cvs = ctx.data.componentVersions || [];
  const runningSandboxes = (ctx.data.sandboxes || []).filter((s) => s.status === 'running');
  const baselines = (ctx.data.receipts || []).filter((r) => r.isAgentBaseline || r.phaseTag === 'baseline');
  const defComp = (c) => (cvs.find((v) => v.component === c && v.is_default) || cvs.find((v) => v.component === c))?.id || '';
  const defWeight = weights[0];
  const defMachine = allowedMachines.find((m) => m.id === defWeight?.machine_id) || allowedMachines[0];
  const gpus = defMachine?.last_probe?.gpus || [];
  const firstFreeGpu = gpus.find((g) => (g.memUsedMiB || 0) < 1024);

  const defaultMode = baselines.length > 0 ? 'candidate_verify' : 'baseline_capture';
  const modeMeta = MODE_CARDS.find((c) => c.id === defaultMode);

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
    suite_id: 'quick_smoke',
    baseline_receipt_id: baselines[0]?.id || '',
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

  const selMachine = allowedMachines.find((m) => m.id === f.machine_id);
  const gpus = selMachine?.last_probe?.gpus || [];
  const selectedGpuSet = new Set((f.gpu_indices || '').split(',').map((s) => s.trim()).filter(Boolean));
  const machineWeights = weights.filter((w) => w.machine_id === f.machine_id);
  const selWeight = weights.find((w) => w.id === f.weight_id);
  const selImage = images.find((i) => i.id === f.base_image_id);
  const selSuite = suites.find((s) => s.id === f.suite_id);
  const selXe = cvs.find((v) => v.id === f.xengine_version_id);
  const selEv = cvs.find((v) => v.id === f.evalith_version_id);
  const selBaseline = receipts.find((r) => r.id === f.baseline_receipt_id);
  const isEvalMode = f.task_mode !== 'deploy_preflight';
  const canSubmit = Boolean(f.name?.trim() && f.machine_id && f.weight_id);

  const planSteps = f.task_mode === 'deploy_preflight'
    ? [
      '1. 锁定 XEngine / Evalith 精确 Commit SHA',
      '2. 控制面缓存直传并检出至目标机 /data/xforge-work/runs/<id>',
      '3. 挂载最新 worker 执行 xengine_worker.capabilities --json',
      '4. 输出「可直接部署 / 参数超界 / Day-0 需写 Runner」结论',
    ]
    : f.task_mode === 'baseline_capture'
      ? [
        '1. 锁定三组件 SHA 并隔离检出源码至目标机',
        '2. 执行 XEngine 离线部署可行性预检',
        f.sandbox_source === 'auto' ? `3. 在空闲 GPU [${f.gpu_indices}] 拉起受管沙箱并等待 /ready` : '3. 校验所选沙箱端点 /v1/models 就绪',
        `4. 执行锁定版 evalith run (${f.suite_id}) 生成基线 ReceiptV1`,
        f.keep_sandbox_for_review ? '5. 自动标记为基线并保留沙箱供人工复核' : '5. 自动标记为基线并销毁沙箱释放 GPU',
      ]
      : [
        '1. 锁定三组件 SHA 并隔离检出优化后源码至目标机',
        '2. 执行 XEngine 离线部署可行性预检',
        f.sandbox_source === 'auto' ? `3. 在空闲 GPU [${f.gpu_indices}] 拉起全新冷容器沙箱` : '3. 校验所选沙箱端点 /v1/models 就绪',
        `4. 下发基线 JSON 执行 evalith run (${f.suite_id}) 对比并输出 Verdict`,
        '5. 报告入库、保持沙箱在线并推送至「人工验收台」直测签核',
      ];

  const tasks = ctx.data.tasks || [];
  const activeSandboxes = (ctx.data.sandboxes || []).filter((s) => s.status === 'running' || s.status === 'starting');
  const totalSandboxes = (ctx.data.sandboxes || []).length;

  return `
    <div class="page-subnav">
      <div class="pill-tabs" role="tablist">
        <button type="button" class="pill-tab" data-close-task-create="1" data-task-view="tasks">
          验证与基线任务 <span class="tab-count">${tasks.length}</span>
        </button>
        <button type="button" class="pill-tab" data-close-task-create="1" data-task-view="sandboxes">
          受管沙箱容器 <span class="tab-count">${activeSandboxes.length}/${totalSandboxes}</span>
        </button>
        <button type="button" class="pill-tab active" data-open-task-form="1">
          ${icon('play', 13)} 新建并启动任务
        </button>
      </div>
      <div class="flex-row">
        <button type="button" class="btn btn-primary" ${canSubmit ? '' : 'disabled'} data-submit-task="1">${icon('play', 14)} 立即启动真实执行</button>
        <button type="button" class="btn" data-close-task-create="1">取消</button>
      </div>
    </div>

    <div class="page-body">
      ${allowedMachines.length === 0 || weights.length === 0 ? alertBanner({
        tone: 'warning',
        title: '资产尚未就绪，暂无法启动任务',
        fact: '请先在左侧「资产筹备」完成至少 1 台可用算力机器与 1 个模型权重的登记。',
      }) : ''}

      <div class="grid-bento-12">
        <!-- 左 8 列：完整结构化配置卡片 -->
        <div class="span-8 flex-col" style="gap:16px;">
          <!-- 1. 任务阶段与名称 -->
          <div class="card-l2-padded flex-col" style="gap:14px;">
            <div class="flex-between flex-wrap">
              <div>
                <h2 class="card-title">1. 选择执行阶段与任务名称</h2>
                <p class="card-subtitle">先明确本次属于「优化前准备（预检/立基线）」还是「优化后回归验收」</p>
              </div>
            </div>
            <div class="kv-grid cols-3">
              ${MODE_CARDS.map((mc) => {
                const active = f.task_mode === mc.id;
                return `
                  <button type="button" class="card-l4 ${active ? 'selected' : ''}" style="text-align:left;cursor:pointer;padding:12px;display:flex;flex-direction:column;gap:6px;" data-select-task-mode="${mc.id}">
                    <div class="flex-between">
                      <span class="text-xs fw-600">${escapeHtml(mc.badge)}</span>
                      ${active ? statusTag('已选', 'navy', false) : ''}
                    </div>
                    <div class="text-sm fw-600">${escapeHtml(mc.title)}</div>
                    <div class="text-xs text-muted" style="line-height:1.5;">${escapeHtml(mc.desc)}</div>
                  </button>
                `;
              }).join('')}
            </div>
            <div class="field-group">
              <label class="field-label">任务名称 *</label>
              <input class="input-field" value="${escapeHtml(f.name)}" data-task-field="name" placeholder="例如：MiMo-9B · 优化前基线" />
            </div>
          </div>

          <!-- 2. 算力机器、空闲 GPU 与模型权重 -->
          <div class="card-l2-padded flex-col" style="gap:14px;">
            <div>
              <h2 class="card-title">2. 算力机器、空闲 GPU 与模型权重</h2>
              <p class="card-subtitle">自动拦截已标记「禁止使用」的机器；启动受管沙箱前将二次核验卡槽空闲显存</p>
            </div>
            <div class="kv-grid cols-2">
              <div class="field-group">
                <label class="field-label">目标算力机器 *</label>
                <select class="select-ctrl" style="height:40px;" data-task-field="machine_id">
                  ${allowedMachines.map((m) => `<option value="${escapeHtml(m.id)}" ${f.machine_id === m.id ? 'selected' : ''}>${escapeHtml(m.name)} · ${escapeHtml(m.hardware_summary || m.backend)}</option>`).join('')}
                </select>
              </div>
              <div class="field-group">
                <label class="field-label">指定 GPU 卡号（逗号分隔，自动推导 world_size）*</label>
                <input class="input-field font-mono" value="${escapeHtml(f.gpu_indices)}" data-task-field="gpu_indices" placeholder="1 或 1,2" />
              </div>
            </div>

            ${gpus.length ? `
              <div class="card-l3 flex-col" style="gap:8px;">
                <div class="flex-between">
                  <span class="text-xs fw-600">点击快捷勾选 / 取消 GPU 卡槽（基于最近一次真实探测）</span>
                  <span class="text-xs text-subtle font-mono">已选：GPU [${escapeHtml(f.gpu_indices || '未选')}] · TP=${Math.max(1, selectedGpuSet.size)}</span>
                </div>
                <div class="flex-row flex-wrap" style="gap:8px;">
                  ${gpus.map((g) => {
                    const isSelected = selectedGpuSet.has(String(g.index));
                    const isBusy = (g.memUsedMiB || 0) > 4096;
                    return `
                      <button type="button" class="card-l4 ${isSelected ? 'selected' : ''}" style="padding:6px 10px;cursor:pointer;min-width:132px;text-align:left;" data-toggle-task-gpu="${g.index}">
                        <div class="flex-between">
                          <span class="font-mono text-xs fw-600">GPU ${g.index}</span>
                          ${isBusy ? statusTag('占用', 'warning', false) : statusTag('空闲', 'success', false)}
                        </div>
                        <div class="font-mono text-xs text-subtle" style="margin-top:2px;">${g.memUsedMiB}/${g.memTotalMiB} MiB · ${g.tempC ?? '—'}°C</div>
                      </button>
                    `;
                  }).join('')}
                </div>
              </div>
            ` : ''}

            <div class="kv-grid cols-2">
              <div class="field-group">
                <label class="field-label">模型权重 *</label>
                <select class="select-ctrl" style="height:40px;" data-task-field="weight_id">
                  ${(machineWeights.length ? machineWeights : weights).map((w) => `<option value="${escapeHtml(w.id)}" ${f.weight_id === w.id ? 'selected' : ''}>${escapeHtml(w.name)} (${escapeHtml(w.metadata?.modelType || '未解析')})</option>`).join('')}
                </select>
                ${selWeight ? `<span class="field-help font-mono">路径：${escapeHtml(selWeight.path)} · 体积：${selWeight.metadata?.totalSizeGiB ?? '—'} GiB</span>` : ''}
              </div>
              <div class="field-group">
                <label class="field-label">基础运行镜像${isEvalMode && f.sandbox_source === 'auto' ? ' *' : ''}</label>
                <select class="select-ctrl" style="height:40px;" data-task-field="base_image_id">
                  <option value="">不指定镜像</option>
                  ${images.map((i) => `<option value="${escapeHtml(i.id)}" ${f.base_image_id === i.id ? 'selected' : ''}>${escapeHtml(i.name)}</option>`).join('')}
                </select>
                ${selImage ? `<span class="field-help font-mono truncate">${escapeHtml(selImage.image_uri)}</span>` : ''}
              </div>
            </div>
          </div>

          <!-- 3. 锁定三组件版本 -->
          <div class="card-l2-padded flex-col" style="gap:12px;">
            <div>
              <h2 class="card-title">3. 锁定三组件版本（保证同口径可复现）</h2>
              <p class="card-subtitle">任务启动瞬间解析最新 Commit SHA，并从控制面直传检出至目标机隔离目录 /data/xforge-work/runs/&lt;task_id&gt;</p>
            </div>
            <div class="kv-grid cols-3">
              <div class="field-group">
                <label class="field-label">XEngine 版本（被测目标）</label>
                <select class="select-ctrl" style="height:38px;" data-task-field="xengine_version_id">
                  ${cvs.filter((v) => v.component === 'xengine').map((v) => `<option value="${escapeHtml(v.id)}" ${f.xengine_version_id === v.id ? 'selected' : ''}>${escapeHtml(v.name)} (${escapeHtml(v.git_ref)})</option>`).join('')}
                </select>
                <span class="field-help font-mono">当前解析：${selXe?.resolved_sha ? selXe.resolved_sha.slice(0, 12) : '启动时解析'}</span>
              </div>
              <div class="field-group">
                <label class="field-label">Evalith 版本（独立裁判）</label>
                <select class="select-ctrl" style="height:38px;" data-task-field="evalith_version_id">
                  ${cvs.filter((v) => v.component === 'evalith').map((v) => `<option value="${escapeHtml(v.id)}" ${f.evalith_version_id === v.id ? 'selected' : ''}>${escapeHtml(v.name)} (${escapeHtml(v.git_ref)})</option>`).join('')}
                </select>
                <span class="field-help font-mono">当前解析：${selEv?.resolved_sha ? selEv.resolved_sha.slice(0, 12) : '启动时解析'}</span>
              </div>
              <div class="field-group">
                <label class="field-label">Evolith 版本（快照记录）</label>
                <select class="select-ctrl" style="height:38px;" data-task-field="evolith_version_id">
                  ${cvs.filter((v) => v.component === 'evolith').map((v) => `<option value="${escapeHtml(v.id)}" ${f.evolith_version_id === v.id ? 'selected' : ''}>${escapeHtml(v.name)} (${escapeHtml(v.git_ref)})</option>`).join('')}
                </select>
              </div>
            </div>
          </div>

          ${isEvalMode ? `
            <!-- 4. Evalith 评测套件与基线对照 -->
            <div class="card-l2-padded flex-col" style="gap:12px;">
              <div>
                <h2 class="card-title">4. Evalith 评测套件、基线对照与附加探针</h2>
                <p class="card-subtitle">任一正确性/APC 门控失败均触发 Fail-Stop，但完整报告仍永久落库供排查</p>
              </div>
              <div class="kv-grid cols-2">
                <div class="field-group">
                  <label class="field-label">评测套件 (Suite) *</label>
                  <select class="select-ctrl" style="height:40px;" data-task-field="suite_id">
                    ${suites.length ? suites.map((s) => `<option value="${escapeHtml(s.id)}" ${f.suite_id === s.id ? 'selected' : ''}>${escapeHtml(s.name)} · ${s.gates}G/${s.scenarios}S</option>`).join('') : '<option value="">未检测到本地 Evalith 套件（请先导入本地 Evalith）</option>'}
                  </select>
                  <div class="flex-between" style="gap:8px;margin-top:4px;">
                    <span class="field-help">${selSuite ? escapeHtml(selSuite.description) : escapeHtml(((ctx.data.catalogMeta || {}).evalith || {}).message || '直接从本地 Evalith 代码 builtin_suites/*.json 检测')}</span>
                    <button type="button" class="btn btn-sm" ${ctx.ui.busyKey === 'catalog:evalith' ? 'disabled' : ''} data-refresh-local-catalog="evalith">${icon('refresh', 12)} 重检本地套件</button>
                  </div>
                </div>
                ${f.task_mode === 'candidate_verify' ? `
                  <div class="field-group">
                    <label class="field-label">对比基线报告 (--incumbent)</label>
                    <select class="select-ctrl" style="height:40px;" data-task-field="baseline_receipt_id">
                      <option value="">不对比基线（仅跑单次验收）</option>
                      ${receipts.map((r) => `<option value="${escapeHtml(r.id)}" ${f.baseline_receipt_id === r.id ? 'selected' : ''}>${r.isAgentBaseline ? '[基线] ' : ''}${escapeHtml(r.id)} · ${escapeHtml(r.model)} (${escapeHtml(r.suiteId || '')})</option>`).join('')}
                    </select>
                    <span class="field-help">${selBaseline ? `将下发 ${selBaseline.id} 原始 ReceiptV1 JSON 作为 --incumbent 对标` : '若尚未建立基线，建议先跑一次「② 优化前 · 建立基线」'}</span>
                  </div>
                ` : `
                  <div class="card-l3 flex-col" style="gap:4px;justify-content:center;">
                    <div class="text-xs fw-600">优化前基线自动归档规则</div>
                    <div class="text-xs text-muted">本轮 Evalith 门控通过后，原始 ReceiptV1（含可选 logprob 概率指纹）将自动标记为同硬件×模型的基准标尺。</div>
                  </div>
                `}
              </div>
              <div class="flex-row flex-wrap" style="gap:20px;">
                <label class="flex-row" style="cursor:pointer;">
                  <input type="checkbox" class="checkbox-ctrl" ${f.enable_logprob_probe ? 'checked' : ''} data-task-check="enable_logprob_probe" />
                  <span class="text-sm">附加 <code>logprob-probe</code>（采集 / 对比概率指纹，防精度漂移）</span>
                </label>
                <label class="flex-row" style="cursor:pointer;">
                  <input type="checkbox" class="checkbox-ctrl" ${f.enable_greedy_probe ? 'checked' : ''} data-task-check="enable_greedy_probe" />
                  <span class="text-sm">附加 <code>greedy-probe</code>（3 轮确定性一致性校验）</span>
                </label>
              </div>
            </div>

            <!-- 5. 受管沙箱容器策略 -->
            <div class="card-l2-padded flex-col" style="gap:12px;">
              <div>
                <h2 class="card-title">5. 受管沙箱容器与引擎启动参数</h2>
                <p class="card-subtitle">受管沙箱仅绑定目标机 127.0.0.1 隔离端口，由 XForge 经 SSH 代理安全访问，绝不触碰宿主机已有容器</p>
              </div>
              <div class="kv-grid cols-2">
                <div class="field-group">
                  <label class="field-label">沙箱来源 *</label>
                  <select class="select-ctrl" style="height:40px;" data-task-field="sandbox_source">
                    <option value="auto" ${f.sandbox_source === 'auto' ? 'selected' : ''}>自动在选定空闲 GPU 启动全新受管冷容器（推荐）</option>
                    <option value="existing" ${f.sandbox_source === 'existing' ? 'selected' : ''}>复用已有运行中的受管沙箱 (${runningSandboxes.length})</option>
                    <option value="external" ${f.sandbox_source === 'external' ? 'selected' : ''}>连接目标机已有外部端点（如 http://127.0.0.1:8236）</option>
                  </select>
                </div>
                ${f.sandbox_source === 'existing' ? `
                  <div class="field-group">
                    <label class="field-label">选择运行中的受管沙箱 *</label>
                    <select class="select-ctrl" style="height:40px;" data-task-field="sandbox_id">
                      ${runningSandboxes.length ? runningSandboxes.map((s) => `<option value="${escapeHtml(s.id)}" ${f.sandbox_id === s.id ? 'selected' : ''}>${escapeHtml(s.name)} (${escapeHtml(s.endpoint_url)})</option>`).join('') : '<option value="">当前无运行中受管沙箱</option>'}
                    </select>
                  </div>
                ` : f.sandbox_source === 'external' ? `
                  <div class="field-group">
                    <label class="field-label">目标机已有外部端点（不含 /v1）*</label>
                    <input class="input-field font-mono" value="${escapeHtml(f.sandbox_endpoint)}" data-task-field="sandbox_endpoint" placeholder="http://127.0.0.1:8236" />
                    <span class="field-help">例如 bodesi-102 当前运行的 http://127.0.0.1:8236（Evalith 自动拼接 /v1）</span>
                  </div>
                ` : `
                  <div class="field-group">
                    <label class="field-label">空闲自动回收超时（小时）</label>
                    <input class="input-field font-mono" value="${escapeHtml(f.auto_stop_hours)}" data-task-field="auto_stop_hours" placeholder="4" />
                    <span class="field-help">签核通过后立即释放；未签核时超时自动回收防忘关占卡</span>
                  </div>
                `}
              </div>

              ${f.sandbox_source === 'auto' ? `
                <div class="kv-grid cols-3">
                  <div class="field-group">
                    <label class="field-label">max_model_len</label>
                    <input class="input-field font-mono" value="${escapeHtml(f.max_model_len)}" data-task-field="max_model_len" placeholder="32768" />
                  </div>
                  <div class="field-group">
                    <label class="field-label">KV Cache 精度 (--kv-cache-dtype)</label>
                    <select class="select-ctrl" style="height:40px;" data-task-field="kv_cache_dtype">
                      <option value="auto" ${f.kv_cache_dtype === 'auto' ? 'selected' : ''}>auto（自动识别）</option>
                      <option value="bf16" ${f.kv_cache_dtype === 'bf16' ? 'selected' : ''}>bf16</option>
                      <option value="fp8" ${f.kv_cache_dtype === 'fp8' ? 'selected' : ''}>fp8（仅 deepseek_v41）</option>
                    </select>
                  </div>
                  <div class="field-group">
                    <label class="field-label">额外 xe-server serve 参数</label>
                    <input class="input-field font-mono" value="${escapeHtml(f.extra_args)}" data-task-field="extra_args" placeholder="--num-kv-pages 8192 --max-seqs 16" />
                  </div>
                </div>
                <label class="flex-row" style="cursor:pointer;">
                  <input type="checkbox" class="checkbox-ctrl" ${f.keep_sandbox_for_review ? 'checked' : ''} data-task-check="keep_sandbox_for_review" />
                  <span class="text-sm">验证完成后保留受管沙箱在线供「人工验收台」直测（签核通过后自动销毁释放 GPU）</span>
                </label>
              ` : ''}
            </div>
          ` : ''}
        </div>

        <!-- 右 4 列：实时执行计划与核对卡 -->
        <div class="span-4 flex-col" style="gap:16px;">
          <div class="card-l2-padded flex-col" style="gap:14px;position:sticky;top:16px;">
            <div class="flex-between">
              <h2 class="card-title">执行计划与配置核对</h2>
              ${statusTag(MODE_LABELS[f.task_mode] || f.task_mode, 'navy', false)}
            </div>

            ${kvGrid([
              { key: '算力机器', val: selMachine ? `${selMachine.name} (${selMachine.backend})` : '未选择', mono: true },
              { key: 'GPU / TP', val: `GPU [${f.gpu_indices || '—'}] · TP=${Math.max(1, selectedGpuSet.size)}`, mono: true },
              { key: '模型权重', val: selWeight ? selWeight.name : '未选择' },
              { key: '模型架构', val: selWeight?.metadata?.modelType ? `${selWeight.metadata.modelType} · ${selWeight.metadata.quantization || selWeight.metadata.torchDtype || 'bf16'}` : '待解析', mono: true },
              { key: 'XEngine', val: selXe ? `${selXe.name} (${selXe.git_ref})` : '未选择', mono: true },
              { key: 'Evalith / Suite', val: isEvalMode ? `${selEv?.name || '—'} · ${f.suite_id}` : '仅预检不运行', mono: true },
            ], 2)}

            <div class="card-l3 flex-col" style="gap:8px;">
              <div class="text-xs fw-600">本次将真实执行的步骤</div>
              <div class="flex-col" style="gap:6px;">
                ${planSteps.map((st) => `<div class="text-xs text-muted" style="line-height:1.5;">${escapeHtml(st)}</div>`).join('')}
              </div>
            </div>

            ${selWeight?.metadata?.xengineCompat?.status === 'day0_runner_needed' ? alertBanner({
              tone: 'warning',
              title: '权重预检提示：可能需要 Day-0 Runner',
              fact: selWeight.metadata.xengineCompat.detail || '当前模型架构不在静态支持矩阵中，建议先跑一次「① 部署可行性预检」确认。',
            }) : ''}

            <div class="flex-row" style="padding-top:4px;border-top:1px solid var(--c-border);">
              <button type="button" class="btn btn-primary" style="flex:1;" ${canSubmit ? '' : 'disabled'} data-submit-task="1">${icon('play', 14)} 立即启动真实执行</button>
              <button type="button" class="btn" data-close-task-create="1">取消</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}

export function renderTasks(ctx) {
  if (ctx.ui.taskSubpage === 'new') {
    return renderTaskCreateSubpage(ctx);
  }

  const viewTab = ctx.ui.taskViewTab || 'tasks';
  const tasks = ctx.data.tasks || [];
  const sandboxes = ctx.data.sandboxes || [];
  const runningSandboxes = sandboxes.filter((s) => s.status === 'running' || s.status === 'starting');
  const filter = ctx.ui.taskFilter || 'all';
  const filteredTasks = tasks.filter((t) => {
    if (filter === 'running') return ['queued', 'running'].includes(t.status);
    if (filter === 'review') return t.status === 'awaiting_review';
    if (filter === 'done') return ['completed', 'failed', 'cancelled'].includes(t.status);
    return true;
  });

  const canLaunch = ctx.data.machines.some((m) => m.auth_status !== 'forbidden') && ctx.data.weights.length > 0;

  return `
    <div class="page-subnav">
      <div class="pill-tabs" role="tablist">
        <button type="button" class="pill-tab ${viewTab === 'tasks' ? 'active' : ''}" data-task-view="tasks">
          验证与基线任务 <span class="tab-count">${tasks.length}</span>
        </button>
        <button type="button" class="pill-tab ${viewTab === 'sandboxes' ? 'active' : ''}" data-task-view="sandboxes">
          受管沙箱容器 <span class="tab-count">${runningSandboxes.length}/${sandboxes.length}</span>
        </button>
        <button type="button" class="pill-tab" ${canLaunch ? '' : 'disabled title="请先配置可用算力机与至少 1 个模型权重"'} data-open-task-form="1">
          ${icon('play', 13)} 新建并启动任务
        </button>
      </div>
      <div class="flex-row">
        ${viewTab === 'tasks' ? `
          <button type="button" class="btn btn-primary" ${canLaunch ? '' : 'disabled title="请先配置可用算力机与至少 1 个模型权重"'} data-open-task-form="1">
            ${icon('play', 14)} 新建并启动任务
          </button>
        ` : `
          <button type="button" class="btn btn-primary" ${canLaunch ? '' : 'disabled'} data-open-sandbox-form="1">
            ${icon('plus', 14)} 启动受管沙箱
          </button>
        `}
      </div>
    </div>

    <div class="page-body">
      <div class="card-l1">
        <div class="flex-between flex-wrap">
          <div class="text-sm fw-600">优化前准备 → 优化后验收 · 全自动受管流程</div>
          <span class="text-xs text-subtle">隔离目录 /data/xforge-work · 仅操作 xforge-sbx-* 受管容器 · 4h 空闲自动释卡</span>
        </div>
        <div class="steps-row" style="grid-template-columns:repeat(4,minmax(0,1fr));">
          <div class="step-card is-done">
            <div class="text-xs fw-600">① 优化前 · 预检与立基线</div>
            <div class="text-xs text-muted">锁 SHA → 挂载源码预检 → 拉基线沙箱跑 Evalith → 永久归档基线</div>
          </div>
          <div class="step-card is-active">
            <div class="text-xs fw-600">② 优化后 · 冷容器回归</div>
            <div class="text-xs text-muted">同口径拉新冷容器 → 带 --incumbent 对比基线 → 保留沙箱在线</div>
          </div>
          <div class="step-card">
            <div class="text-xs fw-600">③ 人工验收台直测签核</div>
            <div class="text-xs text-muted">经 SSH 代理网页直连沙箱试测 → 通过即晋升基线并自动释卡</div>
          </div>
          <div class="step-card">
            <div class="text-xs fw-600">④ 成品镜像与部署包交付</div>
            <div class="text-xs text-muted">仅签核通过版本开放 → 隐私扫描 Dry-Run → 推送镜像导出 Compose</div>
          </div>
        </div>
      </div>

      ${viewTab === 'tasks' ? `
        <div class="card-l2">
          <div class="panel-layer1">
            <div class="underline-tabs" role="tablist">
              <button type="button" class="underline-tab ${filter === 'all' ? 'active' : ''}" data-tf-tab="all">全部任务 <span class="tab-count">${tasks.length}</span></button>
              <button type="button" class="underline-tab ${filter === 'running' ? 'active' : ''}" data-tf-tab="running">运行中 <span class="tab-count">${tasks.filter((t) => ['queued', 'running'].includes(t.status)).length}</span></button>
              <button type="button" class="underline-tab ${filter === 'review' ? 'active' : ''}" data-tf-tab="review">待人工确认 <span class="tab-count">${tasks.filter((t) => t.status === 'awaiting_review').length}</span></button>
              <button type="button" class="underline-tab ${filter === 'done' ? 'active' : ''}" data-tf-tab="done">已结束 <span class="tab-count">${tasks.filter((t) => ['completed', 'failed', 'cancelled'].includes(t.status)).length}</span></button>
            </div>
            <div class="layer1-summary">
              <span><strong>${runningSandboxes.length}</strong>运行中受管沙箱</span>
            </div>
          </div>

          ${filteredTasks.length === 0 ? emptyState({
            title: tasks.length === 0 ? '还没有发起过验证任务（0）' : '当前状态下暂无任务',
            description: '建议先发起一次「② 优化前 · 建立基线」（选 quick_smoke 套件约 1–2 分钟即可完成），后续优化新版本直接跑「③ 优化后 · 回归验收」自动对比并进入人工验收台。',
            actionHtml: `<button type="button" class="btn btn-primary" ${canLaunch ? '' : 'disabled'} data-open-task-form="1">${icon('play', 14)} 发起第一个任务</button>`,
          }) : `
            <div class="table-scroll">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>任务名称 / 阶段 / Suite</th>
                    <th>目标机与空闲卡</th>
                    <th>模型权重与镜像</th>
                    <th>锁定 SHA</th>
                    <th>状态与判定</th>
                    <th class="col-actions">操作</th>
                  </tr>
                </thead>
                <tbody>
                  ${filteredTasks.map((t) => {
                    const lv = t.locked_versions || {};
                    const shaLine = ['xengine', 'evalith']
                      .map((k) => `${k === 'xengine' ? 'XE' : 'EV'}:${lv[k]?.sha ? lv[k].sha.slice(0, 7) : '—'}`)
                      .join(' · ');
                    return `
                      <tr>
                        <td>
                          <button type="button" class="cell-primary-link fw-500" data-open-task-detail="${escapeHtml(t.id)}">${escapeHtml(t.name)}</button>
                          <div class="cell-sub">${neutralTag(MODE_LABELS[t.task_mode] || t.task_mode)} ${neutralTag(t.suite_id || 'quick_smoke')} <span class="font-mono">${fmtDate(t.created_at)}</span></div>
                        </td>
                        <td>
                          <div class="font-mono text-xs fw-500">${escapeHtml(t.machine_name || t.machine_id)}</div>
                          <div class="cell-sub font-mono">GPU ${escapeHtml(t.gpu_indices)} · ${escapeHtml(t.machine_backend || '')}</div>
                        </td>
                        <td>
                          <div class="text-sm truncate" style="max-width:200px;">${escapeHtml(t.weight_name || t.weight_id)}</div>
                          <div class="cell-sub truncate" style="max-width:200px;">${escapeHtml(t.base_image_name || '未选镜像')}</div>
                        </td>
                        <td class="font-mono text-xs">${escapeHtml(shaLine)}</td>
                        <td>
                          <div class="flex-row flex-wrap">${taskStatusTag(t.status)} ${verdictBadge(t.verdict_status)}</div>
                          <div class="cell-sub truncate" style="max-width:210px;" title="${escapeHtml(t.error_message || t.current_step)}">${escapeHtml(t.current_step)}</div>
                        </td>
                        <td class="col-actions">
                          <div class="row-actions">
                            <button type="button" class="btn btn-sm" data-open-task-detail="${escapeHtml(t.id)}">日志</button>
                            ${t.result_receipt_id ? `<button type="button" class="btn btn-sm btn-primary" data-goto-review="${escapeHtml(t.result_receipt_id)}">去验收台</button>` : ''}
                            ${['queued', 'running'].includes(t.status)
                              ? `<button type="button" class="btn btn-sm" data-cancel-task="${escapeHtml(t.id)}">取消</button>`
                              : `<button type="button" class="btn btn-sm" data-confirm-delete="task" data-target-id="${escapeHtml(t.id)}" data-target-name="${escapeHtml(t.name)}">删除</button>`}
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
          <div class="card-header">
            <h2 class="card-title">受管 XEngine 沙箱容器 (${sandboxes.length})</h2>
            <span class="text-xs text-subtle">所有受管容器均仅监听目标机 127.0.0.1 端口，由 XForge 经 SSH 安全代理访问</span>
          </div>
          ${sandboxes.length === 0 ? emptyState({
            title: '当前没有受管沙箱容器（0）',
            description: '发起验证任务时会自动在空闲卡拉起受管沙箱；你也可以点击右上角「启动受管沙箱」手动在空闲卡启一个用于多轮复测或手工试测。',
            actionHtml: `<button type="button" class="btn btn-primary" ${canLaunch ? '' : 'disabled'} data-open-sandbox-form="1">${icon('plus', 14)} 启动受管沙箱</button>`,
          }) : `
            <div class="table-scroll">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>沙箱名 / 容器名</th>
                    <th>算力机 / GPU / 端点</th>
                    <th>模型与 XEngine SHA</th>
                    <th>运行状态 / 到期自动回收</th>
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
                        <div class="cell-sub font-mono">${escapeHtml(s.endpoint_url)} · model=${escapeHtml(s.served_model_name)}</div>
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
                          <button type="button" class="btn btn-sm" data-check-sandbox="${escapeHtml(s.id)}">探测健康</button>
                          <button type="button" class="btn btn-sm" data-open-sandbox-logs="${escapeHtml(s.id)}">容器日志</button>
                          ${s.status === 'running' ? `<button type="button" class="btn btn-sm btn-danger-soft" data-confirm-stop-sandbox="${escapeHtml(s.id)}" data-target-name="${escapeHtml(s.container_name)}">停止释卡</button>` : `<button type="button" class="btn btn-sm" data-confirm-delete="sandbox" data-target-id="${escapeHtml(s.id)}" data-target-name="${escapeHtml(s.name)}">删除记录</button>`}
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
