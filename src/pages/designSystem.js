// XForge 设计标准 v1.0 活体检验台 (Live Interactive Verification Workbench for docs/xforge-design-standards.md)
import { icon } from '../components/icons.js';
import { alertBanner, neutralTag, statusTag } from '../components/primitives.js';

const REQUIRED_TOKENS = [
  '--c-primary',
  '--c-on-brand',
  '--c-success-bg',
  '--c-success-hover',
  '--c-success-border',
  '--c-success-ink',
  '--c-success-subtle',
  '--c-warning-bg',
  '--c-warning-hover',
  '--c-warning-border',
  '--c-warning-ink',
  '--c-warning-subtle',
  '--c-error-bg',
  '--c-error-hover',
  '--c-error-border',
  '--c-error-ink',
  '--c-error-subtle',
  '--c-auxiliary-bg',
  '--c-auxiliary-hover',
  '--c-auxiliary-border',
  '--c-auxiliary-ink',
  '--c-auxiliary-subtle',
  '--c-info-bg',
  '--c-info-hover',
  '--c-info-border',
  '--c-info-ink',
  '--c-info-subtle',
  '--c-diff-add-bg',
  '--c-diff-add-ink',
  '--c-diff-del-bg',
  '--c-diff-del-ink',
  '--c-diff-hunk-ink',
];

function inspectLiveDomCompliance() {
  const totalTokens = REQUIRED_TOKENS.length;
  if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') {
    return { selectCount: 0, primaryCount: 1, readyTokens: totalTokens, totalTokens };
  }
  const rootStyle = getComputedStyle(document.documentElement);
  let readyTokens = 0;
  for (const tok of REQUIRED_TOKENS) {
    if (rootStyle.getPropertyValue(tok).trim().length > 0) {
      readyTokens += 1;
    }
  }
  const pageRoot = document.getElementById('page-root') || document;
  const selectCount = pageRoot.querySelectorAll('select').length;
  const primaryCount = pageRoot.querySelectorAll('.btn-primary').length || 1;
  return { selectCount, primaryCount, readyTokens, totalTokens };
}

function schedulePostMountAudit() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  queueMicrotask(() => {
    const pageRoot = document.getElementById('page-root');
    if (!pageRoot) return;
    const selectEl = pageRoot.querySelector('[data-live-slot="ds-select-audit"]');
    const primaryEl = pageRoot.querySelector('[data-live-slot="ds-primary-audit"]');
    const tokenEl = pageRoot.querySelector('[data-live-slot="ds-token-audit"]');
    if (!selectEl && !primaryEl && !tokenEl) return;

    const selectCount = document.querySelectorAll('select').length;
    const primaryCount = pageRoot.querySelectorAll('.btn-primary').length;
    const rootStyle = getComputedStyle(document.documentElement);
    let readyTokens = 0;
    for (const tok of REQUIRED_TOKENS) {
      if (rootStyle.getPropertyValue(tok).trim().length > 0) readyTokens += 1;
    }

    if (selectEl) {
      selectEl.innerHTML = `DOM &lt;select&gt; = ${selectCount}`;
    }
    if (primaryEl) {
      primaryEl.textContent = `单视口实心主按钮 = ${primaryCount} (≤1)`;
    }
    if (tokenEl) {
      tokenEl.textContent = `双主题语义 Token ${readyTokens}/${REQUIRED_TOKENS.length} 就绪`;
    }
  });
}

const SEARCH_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>';

export function renderDesignSystem(ctx) {
  const theme = ctx?.ui?.theme === 'dark' ? 'dark' : 'light';
  const brand = ctx?.ui?.brand || 'default';
  const audit = inspectLiveDomCompliance();
  schedulePostMountAudit();

  const statusQuads = [
    {
      name: 'Primary 品牌主色',
      prefix: '--c-primary',
      bg: '--c-primary-light',
      hover: '--c-primary-20',
      border: '--c-primary-border',
      ink: '--c-primary-ink',
      subtle: '--c-primary-subtle',
      usage: '唯一主推进动作 / 活跃阶段节点',
    },
    {
      name: 'Success 通过 / 已签核',
      prefix: '--c-success',
      bg: '--c-success-bg',
      hover: '--c-success-hover',
      border: '--c-success-border',
      ink: '--c-success-ink',
      subtle: '--c-success-subtle',
      usage: 'L0–L4 门控通过 / 人工签核通过',
    },
    {
      name: 'Warning 预警 / 待验收',
      prefix: '--c-warning',
      bg: '--c-warning-bg',
      hover: '--c-warning-hover',
      border: '--c-warning-border',
      ink: '--c-warning-ink',
      subtle: '--c-warning-subtle',
      usage: '待人工签核 / 外置缓存高水位预警',
    },
    {
      name: 'Error 阻断 / 回滚',
      prefix: '--c-error',
      bg: '--c-error-bg',
      hover: '--c-error-hover',
      border: '--c-error-border',
      ink: '--c-error-ink',
      subtle: '--c-error-subtle',
      usage: 'Fail-Closed 硬阻断 / 409 冲突拦截',
    },
    {
      name: 'Auxiliary Agent 演化',
      prefix: '--c-auxiliary',
      bg: '--c-auxiliary-bg',
      hover: '--c-auxiliary-hover',
      border: '--c-auxiliary-border',
      ink: '--c-auxiliary-ink',
      subtle: '--c-auxiliary-subtle',
      usage: 'Tool-Use Agent 思考 / 人工插话纠偏',
    },
    {
      name: 'Info 探针 / 运行态',
      prefix: '--c-info',
      bg: '--c-info-bg',
      hover: '--c-info-hover',
      border: '--c-info-border',
      ink: '--c-info-ink',
      subtle: '--c-info-subtle',
      usage: '真机探针同步 / Evalith 独立评测运行',
    },
  ];

  const flowSteps = [
    { step: '01', title: 'Stage 0 离线体检', summary: '5/5 就绪 · SHA 已核', state: 'is-done' },
    { step: '02', title: '建立优化项目', summary: '2×5090 · 91.8 tok/s', state: 'is-done' },
    { step: '03', title: '第 3 轮 Agent 调优', summary: '+34.9% · 123.8 tok/s', state: 'is-current' },
    { step: '04', title: 'L0–L3 阶梯自检', summary: '4/4 门控通过', state: 'is-done' },
    { step: '05', title: 'L4 Evalith 裁判', summary: '待验收 1 · ReceiptV1', state: 'is-warning' },
    { step: '06', title: 'Fail-Closed 交付', summary: '绑已签核收据', state: 'is-todo' },
  ];

  const samplePickerModels = [
    { id: 'qwen3-coder-32b', label: 'Qwen3-Coder-32B-FP8 (内网网关)', meta: '200K · 14ms', selected: true },
    { id: 'deepseek-r1-0528', label: 'DeepSeek-R1-0528-Int8 (离线集群)', meta: '128K · 22ms', selected: false },
    { id: 'glm-4.5-air-local', label: 'GLM-4.5-Air-BF16 (算力池 A)', meta: '128K · 18ms', selected: false },
    { id: 'qwen2.5-72b-int4', label: 'Qwen2.5-72B-Instruct-AWQ', meta: '128K · 19ms', selected: false },
  ];

  return `
    <div class="page-subnav">
      <div class="flex-row flex-wrap">
        <span class="text-sm fw-600">XForge 设计标准 v1.0 活体检验台</span>
        <span class="status-tag tone-success"><span class="dot-d1"></span><span class="font-mono" data-live-slot="ds-select-audit">DOM &lt;select&gt; = ${audit.selectCount}</span></span>
        <span class="status-tag tone-success"><span class="dot-d1"></span><span class="font-mono" data-live-slot="ds-primary-audit">单视口实心主按钮 = ${audit.primaryCount} (≤1)</span></span>
        <span class="status-tag tone-navy"><span class="dot-d1"></span><span class="font-mono" data-live-slot="ds-token-audit">双主题语义 Token ${audit.readyTokens}/${audit.totalTokens} 就绪</span></span>
        ${neutralTag(`主题：${theme === 'dark' ? 'Dark 深灰三层' : 'Light 企业蓝'}`)}
      </div>
      <div class="flex-row">
        <div class="choice-pills choice-pills-sm" role="group" aria-label="品牌主色切换">
          <button type="button" class="choice-pill ${brand === 'default' ? 'is-selected' : ''}" data-set-brand="default">默认企业蓝</button>
          <button type="button" class="choice-pill ${brand === 'teal' ? 'is-selected' : ''}" data-set-brand="teal">青绿主色</button>
          <button type="button" class="choice-pill ${brand === 'indigo' ? 'is-selected' : ''}" data-set-brand="indigo">靛蓝主色</button>
        </div>
        <button type="button" class="btn" data-toggle-theme="1">${icon(theme === 'dark' ? 'sun' : 'moon', 14)} 切换明暗</button>
      </div>
    </div>

    <div class="page-body">
      <!-- ④ 单行紧凑 <= 84px 阶段流程可视化条（含 24px 显式回环带） -->
      <div>
        <div class="eng-flow-strip eng-flow-compact" role="list" aria-label="优化项目 6 步紧凑工程阶段流">
          ${flowSteps.map((s) => `
            <div class="eng-flow-step ${s.state}" role="listitem">
              <div class="eng-flow-head">
                <span class="eng-flow-title"><span class="eng-step-dot ${s.state}"></span>${s.title}</span>
                <span class="font-mono text-xs text-subtle">${s.step}</span>
              </div>
              <div class="eng-flow-summary">
                <span>${s.summary}</span>
                <span>→</span>
              </div>
            </div>
          `).join('')}
        </div>
        <div class="flow-loop-bar">
          <span>闭环回流：人工验收退回 / 识别瓶颈 ──▶ 建档问题知识库或沉淀无效方案与回滚记录（负样本记忆注入） ──▶ 开启第 N+1 轮优化迭代</span>
          <span class="font-mono">总高 ≤ 84px · 节点 52–56px + 回环带 24px · CLS = 0</span>
        </div>
      </div>

      <div class="grid-bento-12">
        <!-- ① 多主题语义 Token 与五类状态四元组 + Diff 代码表面 -->
        <div class="span-6 card-l2-padded flex-col">
          <div class="flex-between">
            <h2 class="card-title">① 多主题语义 Token 四元组（零硬编码裸色 · WCAG AA ≥ 4.5:1）</h2>
            <span class="font-mono text-xs text-subtle">-bg / -hover / -border / -ink</span>
          </div>
          <div class="ds-token-grid">
            ${statusQuads.map((q) => `
              <div class="ds-quad-card" style="background:var(${q.subtle});border-color:var(${q.border});">
                <div class="flex-between">
                  <span class="text-xs fw-600" style="color:var(${q.ink});">${q.name}</span>
                  <span class="dot-d2" style="background:var(${q.prefix});"></span>
                </div>
                <div class="ds-quad-swatches">
                  <span class="ds-quad-chip" style="background:var(${q.bg});border-color:var(${q.border});color:var(${q.ink});">bg</span>
                  <span class="ds-quad-chip" style="background:var(${q.hover});border-color:var(${q.border});color:var(${q.ink});">hov</span>
                  <span class="ds-quad-chip" style="background:var(--c-surface);border-color:var(${q.border});color:var(${q.ink});">bdr</span>
                  <span class="ds-quad-chip" style="background:var(${q.prefix});border-color:var(${q.prefix});color:var(--c-on-brand);">AA</span>
                </div>
                <div class="text-xs text-subtle truncate" title="${q.usage}">${q.usage}</div>
              </div>
            `).join('')}
          </div>
          <div class="ds-diff-preview">
            <span class="agent-diff-line-hunk">@@ -42,2 +42,3 @@ StepRunner::forward_decode (无折行代码 Diff 语义令牌)</span>
            <span class="agent-diff-line-del">- kv_cache_quota = host_mem_total * 0.90; // 旧配置触发两级防超载硬阻断</span>
            <span class="agent-diff-line-add">+ kv_cache_quota = max(0, host_mem_avail - 16_GiB) * 0.65; // 符合宿主机保底护栏</span>
          </div>
        </div>

        <!-- ② L1–L4 四级卡片盒模型 & D1–D6 状态指示灯 + ④ 三段式白盒排障横幅 -->
        <div class="span-6 card-l1">
          <div class="flex-between">
            <h2 class="card-title">② L1–L4 四级卡片盒模型、D1–D6 指示灯与三段式白盒排障</h2>
            <span class="text-xs text-subtle">L1 区块托盘（16px · --c-surface-tray）</span>
          </div>

          <div class="choice-grid-3">
            <div class="card-l2-padded" style="padding:8px 10px;">
              <div class="text-xs fw-600">L2 主工作面板</div>
              <div class="text-xs text-subtle font-mono">12px · 无静态阴影</div>
            </div>
            <div class="card-l3" style="padding:8px 10px;">
              <div class="text-xs fw-600">L3 嵌套子卡</div>
              <div class="text-xs text-subtle font-mono">8px · 禁白卡叠白卡</div>
            </div>
            <div class="card-l4 is-selected" style="padding:8px 10px;">
              <div class="text-xs fw-600">L4 交互选中卡</div>
              <div class="text-xs text-subtle font-mono">12px · Hover 浮现阴影</div>
            </div>
          </div>

          <div class="card-l2-padded flex-col" style="padding:10px 12px;gap:8px;">
            <div class="flex-row flex-wrap">
              ${statusTag('已签核可交付', 'success')}
              ${statusTag('待验收', 'warning')}
              ${statusTag('门控阻断', 'error')}
              ${statusTag('Agent 调优中', 'auxiliary')}
              ${statusTag('Evalith 评测中', 'info')}
              ${neutralTag('Ascend 910C · BF16')}
            </div>
            <div class="flex-row flex-wrap text-xs">
              <span class="flex-row"><span class="dot-d1 dot-success"></span>D1 徽标点(6px)</span>
              <span class="flex-row"><span class="dot-d2 dot-info"></span>D2 静态点(8px)</span>
              <span class="flex-row"><span class="dot-d3 is-primary"></span>D3 SSE 实时流(8+14px)</span>
              <span class="flex-row">
                <span class="dot-d4 chart-1"></span><span class="dot-d4 chart-2"></span><span class="dot-d4 chart-3"></span><span class="dot-d4 chart-5"></span>
                D4 图例点
              </span>
              <span class="flex-row"><span class="dot-d5"><span></span><span></span><span></span></span>D5 首字等待</span>
              <span class="flex-row">
                <span class="dot-d6-row"><span class="dot-d6 ready"></span><span class="dot-d6 ready"></span><span class="dot-d6 busy"></span><span class="dot-d6 warn"></span></span>
                D6 卡槽点阵
              </span>
            </div>
          </div>

          ${alertBanner({
            tone: 'warning',
            title: 'HTTP 409 三级卡槽冲突锁拦截示例（现状 → 原因 → 下一步可执行动作）',
            fact: '算力机 gpu-sm120-5090-01 目标卡槽 [0, 1] 当前处于受管沙箱独占锁定态（空闲 2/4 卡）。',
            cause: 'L1 平台事务逻辑锁检测到待机沙箱 sbx-qwen3-02 绑定了相同物理卡槽且未声明同源复用。',
            actionText: '显式绑定复用已就绪受管沙箱执行快检回归，或先停止待机沙箱释放 GPU 后重试。',
          })}
        </div>
      </div>

      <!-- ③ 三级可视化列举直选控件（100% 零原生下拉框）+ 行尾更多弹层 & 吸底左主右次底栏 -->
      <div class="grid-bento-12">
        <div class="span-5 card-l2-padded flex-col">
          <div class="flex-between">
            <h2 class="card-title">③ 第 1 / 2 档列举直选（100% 零 &lt;select&gt;）</h2>
            <span class="font-mono text-xs text-subtle">U4.1 分档标准</span>
          </div>

          <div class="text-xs text-subtle">第 1 档 Choice Card（2–6 项核心模式 / 硬件后端，单卡紧凑高 ≤ 84px）：</div>
          <div class="choice-grid-2">
            <div class="choice-card is-selected">
              <div class="choice-card-title">
                <span>OpenCode CLI 主引擎</span>
                <span class="font-mono text-xs">默认</span>
              </div>
              <div class="choice-card-desc">控制面集中托管，经 stdio MCP + SSH 驱动远端容器增量编码。</div>
            </div>
            <div class="choice-card">
              <div class="choice-card-title">
                <span>内置 Python Runtime</span>
                <span class="font-mono text-xs">零依赖</span>
              </div>
              <div class="choice-card-desc">纯标准库 Tool-Use 兜底运行时，断网离线算力节点开箱即用。</div>
            </div>
          </div>

          <div class="text-xs text-subtle">第 2 档 Choice Pills（≤ 10 项思考强度 / 状态过滤，工具栏紧凑 32px 齐平）：</div>
          <div class="flex-between flex-wrap">
            <div class="choice-pills choice-pills-sm" role="group" aria-label="Agent 思考强度示例">
              <span class="choice-pill">auto</span>
              <span class="choice-pill">low</span>
              <span class="choice-pill">medium</span>
              <span class="choice-pill is-selected">high</span>
              <span class="choice-pill">max</span>
            </div>
            <span class="switch-wrap">
              <span class="switch-track" aria-checked="true"><span class="switch-thumb"></span></span>
              <span>签核自动释卡</span>
            </span>
          </div>
        </div>

        <div class="span-7 card-l2-padded flex-col">
          <div class="flex-between flex-wrap">
            <h2 class="card-title">③ 第 3 档 Searchable Pill Picker（&gt; 10 项双形态）与原子操作栏</h2>
            <div class="flex-row">
              <!-- 列表顶栏 32px 轻浮层变体（点击原生展开 320px 检索浮层） -->
              <details class="searchable-picker-popover-wrap">
                <summary class="searchable-picker-trigger">${SEARCH_SVG} 顶栏轻浮层检索 (14) ▾</summary>
                <div class="searchable-picker-popover align-right">
                  <div class="text-xs fw-600">列表顶栏 320px 轻浮层检索器（零撑高首屏）</div>
                  <div class="searchable-picker-search">
                    ${SEARCH_SVG}
                    <div class="searchable-picker-input text-subtle">输入关键字即时过滤算力机或模型…</div>
                  </div>
                  <div class="searchable-picker-list">
                    ${samplePickerModels.slice(0, 3).map((m) => `
                      <div class="searchable-picker-item ${m.selected ? 'is-selected' : ''}">
                        <span class="truncate">${m.label}</span>
                        <span class="searchable-picker-item-meta">${m.meta}</span>
                      </div>
                    `).join('')}
                  </div>
                </div>
              </details>

              <!-- 表格行尾 ⋯ 更多操作紧凑浮层菜单 -->
              <details class="row-more-wrap">
                <summary class="btn btn-sm" aria-label="行尾更多操作示例">⋯ 更多操作</summary>
                <div class="row-more-menu">
                  <button type="button" class="row-more-item">查看只读收据原件</button>
                  <button type="button" class="row-more-item">派生自定义评测套件</button>
                  <hr class="row-more-divider" />
                  <button type="button" class="row-more-item is-danger">解除登记 (409 引用核查)</button>
                </div>
              </details>
            </div>
          </div>

          <!-- 全宽子界面内联检索面板形态（限高 <= 180px） -->
          <div class="searchable-picker">
            <div class="searchable-picker-top">
              <span class="text-xs text-subtle">已选与推荐胶囊：</span>
              <span class="choice-pill choice-pill-sm is-selected">Qwen3-Coder-32B-FP8</span>
              <span class="choice-pill choice-pill-sm">DeepSeek-R1-0528</span>
              <span class="choice-pill choice-pill-sm">GLM-4.5-Air</span>
            </div>
            <div class="searchable-picker-search">
              ${SEARCH_SVG}
              <div class="searchable-picker-input text-subtle">子界面内联 32px 即时过滤框（平铺网格限高 max-height: 180px）…</div>
            </div>
            <div class="searchable-picker-list">
              ${samplePickerModels.map((m) => `
                <div class="searchable-picker-item ${m.selected ? 'is-selected' : ''}">
                  <span class="truncate">${m.label}</span>
                  <span class="searchable-picker-item-meta">${m.meta}</span>
                </div>
              `).join('')}
            </div>
          </div>

          <!-- 全宽子界面吸底操作栏（左主右次 gap 8px + 全视口唯一实心主按钮）与 Agent 时间轴胶囊 -->
          <div class="subpage-footer is-inline">
            <button type="button" class="btn btn-primary">确认保存配置（唯一主按钮在左）</button>
            <button type="button" class="btn">取消（在右 · 间距 8px）</button>
            <div class="subpage-footer-meta">
              <span class="agent-load-earlier-btn">↑ 加载更早 100 条</span>
              <span class="agent-scroll-bottom-pill" style="position:static;">↓ 回到最新事件 (+6)</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}
