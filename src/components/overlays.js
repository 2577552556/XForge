// Overlays: Keep-Alive Multi-Tab Drawer (§4.11 LG 760px / XL 960px), Real Preflight Matcher, Toast
import { icon } from './icons.js';
import {
  alertBanner,
  codeBlock,
  escapeHtml,
  fmtDate,
  fmtNum,
  gateVerdictTag,
  humanSignoffTag,
  kvGrid,
  neutralTag,
  statusTag,
} from './primitives.js';

export function showToast(message, tone = 'info') {
  const stack = document.getElementById('toast-stack');
  if (!stack) return;
  const el = document.createElement('div');
  el.className = `toast-item tone-${tone}`;
  el.setAttribute('role', tone === 'error' ? 'alert' : 'status');
  const iconName = tone === 'success' ? 'checkCircle' : tone === 'error' || tone === 'warning' ? 'alertTriangle' : 'info';
  el.innerHTML = `<span style="margin-top:1px;flex-shrink:0;">${icon(iconName, 15)}</span><span>${escapeHtml(message)}</span>`;
  stack.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 180ms ease';
    setTimeout(() => el.remove(), 200);
  }, 3200);
}

export function closeAllOverlays(ctx) {
  ctx.ui.drawer = null;
  ctx.renderOverlays();
}

export function renderOverlays(ctx) {
  const drawerRoot = document.getElementById('drawer-root');
  if (!ctx.ui.drawer) {
    drawerRoot.innerHTML = '';
    return;
  }

  const d = ctx.ui.drawer;
  let content = { titleHtml: '', size: 'lg', tabs: [], bodyHtml: '', footerHtml: '' };
  if (d.type === 'receipt') content = buildReceiptDrawer(ctx, d);
  else if (d.type === 'compare') content = buildCompareDrawer(ctx, d);
  else if (d.type === 'issue') content = buildIssueDrawer(ctx, d);
  else if (d.type === 'new-task') content = buildNewTaskDrawer(ctx, d);

  drawerRoot.innerHTML = `
    <div class="overlay-backdrop open" data-close-overlay="drawer" role="dialog" aria-modal="true">
      <div class="drawer-panel drawer-${content.size}" onclick="event.stopPropagation()">
        <div class="drawer-header">
          <h2 class="drawer-title">${content.titleHtml}</h2>
          <button type="button" class="icon-btn" data-close-overlay="drawer" aria-label="关闭抽屉">${icon('x', 16)}</button>
        </div>
        ${content.tabs.length ? `
          <div class="drawer-tabs" role="tablist">
            ${content.tabs.map((t) => `
              <button type="button" role="tab" aria-selected="${d.tab === t.id}" class="underline-tab ${d.tab === t.id ? 'active' : ''}" data-drawer-tab="${t.id}">
                ${escapeHtml(t.label)}
              </button>
            `).join('')}
          </div>
        ` : ''}
        <div class="drawer-body">${content.bodyHtml}</div>
        ${content.footerHtml ? `<div class="drawer-footer">${content.footerHtml}</div>` : ''}
      </div>
    </div>
  `;
}

function buildReceiptDrawer(ctx, d) {
  const r = ctx.real.receipts.find((x) => x.id === d.id);
  if (!r) return { titleHtml: '未找到报告', size: 'xl', tabs: [], bodyHtml: '', footerHtml: '' };

  const signoff = ctx.user.signoffs[r.id];
  const isBaseline = Boolean(ctx.user.baselines[r.id]);
  const tabs = [
    { id: 'summary', label: '报告摘要与门控' },
    { id: 'scenarios', label: `压测场景 (${r.scenarios?.length || 0})` },
    { id: 'json', label: '原始结构 JSON' },
  ];
  const activeTab = d.tab || 'summary';
  d.tab = activeTab;

  let bodyHtml = '';
  if (activeTab === 'summary') {
    bodyHtml = `
      ${(r.certificationBlockReasons && r.certificationBlockReasons.length > 0) ? alertBanner({
        tone: 'error',
        title: '认证 / 门控阻断原因（来自原始 Receipt 字段）',
        fact: r.certificationBlockReasons.join('；'),
      }) : ''}
      ${kvGrid([
        { key: 'Run ID / 报告 ID', val: r.id, mono: true, copy: r.id },
        { key: 'Schema 版本', val: r.schema, mono: true },
        { key: '源文件（权威事实源）', val: r.sourceFile, mono: true, copy: r.sourceFile },
        { key: '引擎与版本', val: `${r.engine} · ${r.version}`, mono: true },
        { key: '模型', val: r.model, mono: true },
        { key: '硬件 / TP', val: `${r.hardware}${r.tpSize ? ` (TP=${r.tpSize})` : ''}` },
        { key: 'Suite ID', val: r.suiteId || '—', mono: true },
        { key: '生成时间 (UTC)', val: fmtDate(r.createdAt), mono: true },
        { key: '人工签核状态', val: signoff ? `${signoff.status === 'approved' ? '已通过' : '已退回'} · ${signoff.reviewer} (${signoff.at})` : '待人工确认' },
      ], 3)}

      <div class="card-l3 flex-between">
        <div>
          <div class="text-sm fw-600">标记为下一轮 Agent 对比基线（本地保存）</div>
          <div class="text-xs text-subtle">开启后将在「验证报告库」与新建任务向导中作为历史基线选项优先展示</div>
        </div>
        <button type="button" class="switch-track" role="switch" aria-checked="${isBaseline}" data-toggle-baseline="${escapeHtml(r.id)}">
          <span class="switch-thumb"></span>
        </button>
      </div>

      ${(r.gateCases && r.gateCases.length) ? `
        <div class="card-l2">
          <div class="card-header">
            <span class="card-title">真实门控用例结果（${r.gatePassedCount}/${r.gateCaseCount} 通过）</span>
          </div>
          <div class="table-scroll">
            <table class="data-table">
              <thead><tr><th>用例 ID</th><th>类型</th><th>结果</th><th class="col-num">耗时 (s)</th><th class="col-num">Cached Tokens</th><th>说明</th></tr></thead>
              <tbody>
                ${r.gateCases.map((c) => `
                  <tr>
                    <td class="font-mono text-xs">${escapeHtml(c.caseId)}</td>
                    <td class="text-xs text-muted">${escapeHtml(c.kind || '—')}</td>
                    <td>${c.passed === true ? statusTag('PASS', 'success', false) : c.passed === false ? statusTag('FAIL', 'error', false) : neutralTag('—')}</td>
                    <td class="col-num">${c.elapsedS != null ? c.elapsedS : '—'}</td>
                    <td class="col-num">${c.cachedTokens != null ? c.cachedTokens : '—'}</td>
                    <td class="text-xs text-muted">${escapeHtml(c.reason || '—')}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      ` : ''}

      ${(r.optimizations && r.optimizations.length) ? `
        <div class="card-l3">
          <div class="text-sm fw-600" style="margin-bottom:6px;">已记录实测优化项（来自原始 silicon receipt）</div>
          <ul style="margin:0;padding-left:18px;font-size:13px;line-height:20px;color:var(--c-ink-2);">
            ${r.optimizations.map((opt) => `<li>${escapeHtml(opt)}</li>`).join('')}
          </ul>
        </div>
      ` : ''}
    `;
  } else if (activeTab === 'scenarios') {
    bodyHtml = (r.scenarios && r.scenarios.length) ? `
      <div class="card-l2">
        <div class="table-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th>场景</th>
                <th class="col-num">TTFT Mean (ms)</th>
                <th class="col-num">TPOT Mean (ms)</th>
                <th class="col-num">ITL p99 (ms)</th>
                <th class="col-num">Output TPS</th>
                <th class="col-num">完成率</th>
              </tr>
            </thead>
            <tbody>
              ${r.scenarios.map((s) => `
                <tr>
                  <td>
                    <div class="fw-500 text-sm">${escapeHtml(s.title || s.scenarioId)}</div>
                    <div class="cell-sub font-mono">${escapeHtml(s.scenarioId)}</div>
                  </td>
                  <td class="col-num">${fmtNum(s.ttftMeanMs, '', 1)}</td>
                  <td class="col-num">${fmtNum(s.tpotMeanMs, '', 2)}</td>
                  <td class="col-num">${fmtNum(s.itlP99Ms, '', 2)}</td>
                  <td class="col-num">${fmtNum(s.outputTps, '', 1)}</td>
                  <td class="col-num">${s.completionRate != null ? `${(s.completionRate * 100).toFixed(0)}%` : '—'}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    ` : `<div class="card-l3 text-sm text-muted">该份真实 Receipt 文件不含 <code>scenarios[]</code> 压测数组字段（可能为 diagnostic / failstop / silicon evidence 类型）。</div>`;
  } else {
    bodyHtml = codeBlock({
      title: r.sourceFile,
      lang: 'json',
      content: JSON.stringify(r, null, 2),
    });
  }

  return {
    size: 'xl',
    titleHtml: `<span class="font-mono">${escapeHtml(r.id)}</span> ${gateVerdictTag(r.gatesPassed, r.receiptKind)} ${humanSignoffTag(signoff)}`,
    tabs,
    bodyHtml,
    footerHtml: `
      <button type="button" class="btn btn-primary" data-goto-review="${escapeHtml(r.id)}">${icon('review', 14)} 去人工验收台签核</button>
      <button type="button" class="btn" data-download-report="${escapeHtml(r.id)}">${icon('download', 14)} 导出 JSON</button>
      <button type="button" class="btn" data-close-overlay="drawer">关闭</button>
    `,
  };
}

function buildCompareDrawer(ctx, d) {
  const [idA, idB] = d.ids || [];
  const a = ctx.real.receipts.find((r) => r.id === idA);
  const b = ctx.real.receipts.find((r) => r.id === idB);
  if (!a || !b) return { titleHtml: '双报告对比', size: 'xl', tabs: [], bodyHtml: '', footerHtml: '' };

  const allScenarioIds = Array.from(new Set([
    ...(a.scenarios || []).map((s) => s.scenarioId),
    ...(b.scenarios || []).map((s) => s.scenarioId),
  ]));

  const bodyHtml = `
    <div class="kv-grid cols-2">
      <div class="kv-item">
        <div class="kv-key">报告 A（基准）</div>
        <div class="font-mono fw-600">${escapeHtml(a.id)}</div>
        <div class="text-xs text-muted" style="margin-top:4px;">${escapeHtml(a.engine)} · ${escapeHtml(a.version)} · ${escapeHtml(a.hardware)}</div>
      </div>
      <div class="kv-item">
        <div class="kv-key">报告 B（对比）</div>
        <div class="font-mono fw-600">${escapeHtml(b.id)}</div>
        <div class="text-xs text-muted" style="margin-top:4px;">${escapeHtml(b.engine)} · ${escapeHtml(b.version)} · ${escapeHtml(b.hardware)}</div>
      </div>
    </div>
    ${allScenarioIds.length === 0 ? `<div class="card-l3 text-sm text-muted">所选两份真实报告均不含可逐项对比的 <code>scenarios[]</code> 压测指标。</div>` : `
      <div class="card-l2">
        <div class="table-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th>压测场景</th>
                <th class="col-num">A TTFT (ms)</th>
                <th class="col-num">B TTFT (ms)</th>
                <th class="col-num">A Output TPS</th>
                <th class="col-num">B Output TPS</th>
                <th class="col-num">TPS 变化</th>
              </tr>
            </thead>
            <tbody>
              ${allScenarioIds.map((sid) => {
                const sa = (a.scenarios || []).find((s) => s.scenarioId === sid);
                const sb = (b.scenarios || []).find((s) => s.scenarioId === sid);
                let deltaHtml = '<span class="text-subtle">—</span>';
                if (sa?.outputTps && sb?.outputTps) {
                  const pct = ((sb.outputTps - sa.outputTps) / sa.outputTps) * 100;
                  const c = pct >= 0 ? 'var(--c-success-ink)' : 'var(--c-error-ink)';
                  deltaHtml = `<span class="font-mono fw-500" style="color:${c};">${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%</span>`;
                }
                return `
                  <tr>
                    <td class="font-mono text-xs">${escapeHtml(sid)}</td>
                    <td class="col-num">${fmtNum(sa?.ttftMeanMs)}</td>
                    <td class="col-num">${fmtNum(sb?.ttftMeanMs)}</td>
                    <td class="col-num">${fmtNum(sa?.outputTps)}</td>
                    <td class="col-num">${fmtNum(sb?.outputTps)}</td>
                    <td class="col-num">${deltaHtml}</td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `}
  `;

  return {
    size: 'xl',
    titleHtml: `<span>双报告真实指标对比</span> ${neutralTag(`${a.id} vs ${b.id}`)}`,
    tabs: [],
    bodyHtml,
    footerHtml: `<button type="button" class="btn" data-close-overlay="drawer">关闭</button>`,
  };
}

function buildIssueDrawer(ctx, d) {
  const allIssues = [...ctx.user.userIssues, ...ctx.real.issues];
  const item = allIssues.find((x) => x.id === d.id);
  if (!item) return { titleHtml: '问题记录', size: 'lg', tabs: [], bodyHtml: '', footerHtml: '' };

  const bodyHtml = `
    ${kvGrid([
      { key: '问题编号', val: item.id, mono: true, copy: item.id },
      { key: '状态', val: item.status },
      { key: '记录日期', val: item.date || '—', mono: true },
      { key: '所属阶段', val: item.stage || '—', mono: true },
      { key: '服务器', val: item.server || '—', mono: true },
      { key: '源文件', val: item.sourceFile || '本地新建（未写入仓库）', mono: true },
    ], 3)}
    <div class="card-l3">
      <div class="text-sm fw-600" style="margin-bottom:6px;">问题现象摘要</div>
      <div class="text-sm text-muted" style="line-height:22px;">${escapeHtml(item.summary || '—')}</div>
    </div>
    <div class="flex-row flex-wrap" style="gap:6px;">
      ${(item.tags || []).map((t) => neutralTag(t)).join('')}
    </div>
  `;

  return {
    size: 'lg',
    titleHtml: `<span class="font-mono">${escapeHtml(item.id)}</span> ${statusTag(item.status, item.status === 'resolved' ? 'success' : 'warning')}`,
    tabs: [],
    bodyHtml,
    footerHtml: `<button type="button" class="btn" data-close-overlay="drawer">关闭</button>`,
  };
}

function buildNewTaskDrawer(ctx, d) {
  const allowedDevices = ctx.real.devices.filter((dev) => dev.allowed);
  const allModelTypes = Array.from(new Set(ctx.real.supportMatrix.flatMap((m) => m.modelTypes)));

  const form = d.form || {
    deviceId: allowedDevices[0]?.id || '',
    backend: 'sm120',
    modelType: allModelTypes[0] || 'qwen4_moe',
    customModelType: '',
    modelPath: '',
    baseImage: '',
    precision: 'bf16',
    worldSize: '1',
    preflightResult: null,
    enableDay0Agent: false,
  };
  d.form = form;

  const effectiveModelType = form.modelType === '__custom__' ? (form.customModelType || '').trim() : form.modelType;

  let preflightHtml = `<div class="card-l3 text-xs text-subtle">第一步依据真实 <code>XEngine/docs/guides/support-matrix.md</code> 校验当前 <code>backend × model_type × precision</code> 是否已有已验证 Runner。</div>`;
  if (form.preflightResult) {
    if (form.preflightResult.matched) {
      preflightHtml = alertBanner({
        tone: 'success',
        title: `支持矩阵匹配通过：${form.preflightResult.runner}`,
        fact: `已验证精度：${form.preflightResult.precisions.join(', ')}；World/PP：${form.preflightResult.world}；requires_vllm=${form.preflightResult.requiresVllm}。`,
      });
    } else {
      preflightHtml = alertBanner({
        tone: 'warning',
        title: 'XEngine 支持矩阵未覆盖该组合（需 Day-0 Runner 支线）',
        fact: `当前矩阵中未找到 backend=${form.backend} 且支持 model_type=${effectiveModelType || '(未填)'} / precision=${form.precision} 的已验证 Runner。`,
        cause: 'XEngine 遵循 Fail-Loud 原则，启动前 capabilities 检查会直接拒绝未验证组合。',
        actionText: '可勾选下方「启用 AI Day-0 StepRunner 支线」，并生成标准离线预检命令到目标服务器执行。',
      });
    }
  }

  const cmdPreview = `python3 -m xengine_worker.capabilities \\\n  --model-dir ${form.modelPath || '<MODEL_PATH>'} \\\n  --backend ${form.backend} \\\n  --world-size ${form.worldSize} \\\n  --pp-size 1 --json`;

  const bodyHtml = `
    ${alertBanner({
      tone: 'info',
      title: '草稿模式说明（未接入远端 SSH 调度后端）',
      fact: '提交后仅保存为本地任务草稿并生成可复制的真实预检命令，不会伪造运行状态或虚假吞吐数据。',
    })}

    <div class="field-group">
      <label class="field-label">1. 选择已授权服务器（来源：devices/README.md）</label>
      <select class="select-ctrl" style="height:40px;" data-newtask-field="deviceId">
        ${ctx.real.devices.map((dev) => `
          <option value="${escapeHtml(dev.id)}" ${dev.id === form.deviceId ? 'selected' : ''} ${dev.allowed ? '' : 'disabled'}>
            ${escapeHtml(dev.name)} · ${escapeHtml(dev.hardware)} [${escapeHtml(dev.authStatus)}]
          </option>
        `).join('')}
      </select>
    </div>

    <div class="kv-grid cols-2">
      <div class="field-group">
        <label class="field-label">2. 目标 Backend</label>
        <select class="select-ctrl" style="height:40px;" data-newtask-field="backend">
          <option value="sm120" ${form.backend === 'sm120' ? 'selected' : ''}>sm120 (NVIDIA RTX 5090 / 6000D)</option>
          <option value="sail" ${form.backend === 'sail' ? 'selected' : ''}>sail (T-Head PPU-ZW810E)</option>
          <option value="ascend" ${form.backend === 'ascend' ? 'selected' : ''}>ascend (Huawei Ascend 910C)</option>
          <option value="dcu" ${form.backend === 'dcu' ? 'selected' : ''}>dcu (Hygon DCU BW1000_H)</option>
        </select>
      </div>
      <div class="field-group">
        <label class="field-label">3. model_type (config.json)</label>
        <select class="select-ctrl" style="height:40px;" data-newtask-field="modelType">
          ${allModelTypes.map((mt) => `<option value="${escapeHtml(mt)}" ${form.modelType === mt ? 'selected' : ''}>${escapeHtml(mt)}</option>`).join('')}
          <option value="__custom__" ${form.modelType === '__custom__' ? 'selected' : ''}>自定义 Day-0 新模型类型…</option>
        </select>
      </div>
    </div>

    ${form.modelType === '__custom__' ? `
      <div class="field-group">
        <label class="field-label">自定义 model_type 名称</label>
        <input class="input-field font-mono" value="${escapeHtml(form.customModelType)}" data-newtask-field="customModelType" placeholder="例如：qwen4_new_arch" />
      </div>
    ` : ''}

    <div class="kv-grid cols-2">
      <div class="field-group">
        <label class="field-label">精度</label>
        <select class="select-ctrl" style="height:40px;" data-newtask-field="precision">
          <option value="bf16" ${form.precision === 'bf16' ? 'selected' : ''}>bf16</option>
          <option value="fp8" ${form.precision === 'fp8' ? 'selected' : ''}>fp8</option>
          <option value="nvfp4" ${form.precision === 'nvfp4' ? 'selected' : ''}>nvfp4</option>
          <option value="mxfp4" ${form.precision === 'mxfp4' ? 'selected' : ''}>mxfp4</option>
        </select>
      </div>
      <div class="field-group">
        <label class="field-label">World Size (TP)</label>
        <select class="select-ctrl" style="height:40px;" data-newtask-field="worldSize">
          ${['1', '2', '4', '8', '16'].map((w) => `<option value="${w}" ${form.worldSize === w ? 'selected' : ''}>TP=${w}</option>`).join('')}
        </select>
      </div>
    </div>

    <div class="field-group">
      <label class="field-label">4. 模型权重路径（选填，用于生成真实预检命令）</label>
      <input class="input-field font-mono" value="${escapeHtml(form.modelPath)}" data-newtask-field="modelPath" placeholder="/data/models/..." />
    </div>

    <div class="field-group">
      <label class="field-label">5. 基础容器镜像（选填，例如 vllm/vllm-openai:v0.33.0）</label>
      <input class="input-field font-mono" value="${escapeHtml(form.baseImage)}" data-newtask-field="baseImage" placeholder="留空或填写基础镜像坐标" />
    </div>

    <div class="flex-between card-l3">
      <div>
        <div class="text-sm fw-600">对照 XEngine 真实支持矩阵做预检</div>
        <div class="text-xs text-subtle">依据 <code>XEngine/docs/guides/support-matrix.md</code> 13 条真实记录匹配</div>
      </div>
      <button type="button" class="btn" data-run-preflight="1">${icon('shieldCheck', 14)} 校验矩阵</button>
    </div>

    ${preflightHtml}

    ${(form.preflightResult && !form.preflightResult.matched) ? `
      <label class="card-l3 flex-row" style="cursor:pointer;">
        <input type="checkbox" class="checkbox-ctrl" ${form.enableDay0Agent ? 'checked' : ''} data-newtask-check="enableDay0Agent" />
        <span class="text-sm">标记为 Day-0 新模型任务（需要先编写 StepRunner 并对齐 HF Eager BF16 输出）</span>
      </label>
    ` : ''}

    ${codeBlock({ title: '目标机真实预检命令', lang: 'bash', content: cmdPreview })}
  `;

  return {
    size: 'lg',
    titleHtml: `<span>新建任务草稿与矩阵预检</span> ${neutralTag('真实矩阵校验')}`,
    tabs: [],
    bodyHtml,
    footerHtml: `
      <button type="button" class="btn btn-primary" data-create-task-submit="1">${icon('plus', 14)} 保存本地任务草稿</button>
      <button type="button" class="btn" data-close-overlay="drawer">关闭</button>
    `,
  };
}
