// Page 1: 工作台 (Dashboard — Bento Grid + Lifecycle Strip + Three-Part Attention)
import { icon } from '../components/icons.js';
import {
  alertBanner,
  deltaSpan,
  escapeHtml,
  gateVerdictTag,
  neutralTag,
  renderTrendSvg,
  stageMeta,
  statusTag,
} from '../components/primitives.js';

export function renderDashboard(ctx) {
  const { pipelines, reports, agentTasks, nodes, releases, trendSeries } = ctx.state;
  const awaitingReview = pipelines.filter((p) => p.stage === 'awaiting_review');
  const activeAgent = agentTasks.filter((t) => t.status === 'running');
  const failedList = pipelines.filter((p) => p.stage === 'failed');
  const baselineReports = reports.filter((r) => r.isAgentBaseline);

  const stageCounts = {
    preflight: pipelines.filter((p) => p.stage === 'preflight').length,
    verifying: pipelines.filter((p) => p.stage === 'verifying').length,
    awaiting_review: awaitingReview.length,
    agent_optimizing: pipelines.filter((p) => p.stage === 'agent_optimizing').length,
    reports: reports.length,
    releases: releases.length,
  };

  return `
    <div class="page-subnav">
      <div class="flex-row flex-wrap">
        <span class="text-sm fw-600">引擎验证与自优化态势总览</span>
        <span class="text-xs text-subtle">底座：XEngine · Evolith · Evalith</span>
      </div>
      <div class="flex-row">
        <button type="button" class="btn btn-primary" data-open-new-task="1">${icon('plus', 14)} 新建验证优化任务</button>
      </div>
    </div>

    <div class="page-body">
      ${(awaitingReview.length > 0 || failedList.length > 0) ? alertBanner({
        tone: failedList.length > 0 ? 'warning' : 'info',
        title: '平台态势关注（需人工介入或关注）',
        fact: `当前有 ${awaitingReview.length} 个已通过 Evalith 门控的引擎版本等待人工测试确认，${activeAgent.length} 个问题修复任务由 Agent 自动演化中${failedList.length ? `，${failedList.length} 个任务触发 Fail-Stop 阻断` : ''}。`,
        cause: '所有验证通过的引擎版本均需人工最终签核后方可归档为下轮 Agent 基线并解锁镜像导出。',
        actionText: '优先前往「人工验收台」完成试测确认；如有异常直接提交现象，无需手工编写优化提示词。',
        actionHtml: `
          <button type="button" class="btn btn-sm" data-nav="review">${icon('review', 13)} 去人工验收 (${awaitingReview.length})</button>
          <button type="button" class="btn btn-sm" data-nav="agent">${icon('agent', 13)} 查看 Agent</button>
        `,
      }) : ''}

      <!-- 全生命周期流转管道条 (§0.6) -->
      <div class="card-l1">
        <div class="flex-between">
          <div class="text-sm fw-600">全链路闭环流转（点击任意环节直达对应工作台）</div>
          <span class="text-xs text-subtle">验证报告持久保存 · 下一轮 Agent 自动加载基线</span>
        </div>
        <div class="pipeline-strip">
          <button type="button" class="pipeline-node" data-open-new-task="1">
            <div class="pipeline-node-top"><span>① 提交与预检</span>${icon('shieldCheck', 14)}</div>
            <div class="pipeline-node-count">${stageCounts.preflight}</div>
            <div class="text-xs text-subtle">capabilities 预检 / Day-0</div>
          </button>
          <button type="button" class="pipeline-node" data-nav="pipelines" data-nav-filter="verifying">
            <div class="pipeline-node-top"><span>② Evalith 验证</span>${icon('activity', 14)}</div>
            <div class="pipeline-node-count">${stageCounts.verifying}</div>
            <div class="text-xs text-subtle">门控 / 漂移探针 / 耐久</div>
          </button>
          <button type="button" class="pipeline-node" data-nav="review">
            <div class="pipeline-node-top"><span>③ 人工测试确认</span>${icon('review', 14)}</div>
            <div class="pipeline-node-count" style="color:var(--c-warning-ink);">${stageCounts.awaiting_review}</div>
            <div class="text-xs text-subtle">试测签核或提交反馈</div>
          </button>
          <button type="button" class="pipeline-node" data-nav="agent">
            <div class="pipeline-node-top"><span>④ Agent 自优化</span>${icon('agent', 14)}</div>
            <div class="pipeline-node-count" style="color:var(--c-auxiliary-ink);">${stageCounts.agent_optimizing}</div>
            <div class="text-xs text-subtle">Evolith 补丁 &amp; AB/BA</div>
          </button>
          <button type="button" class="pipeline-node" data-nav="reports">
            <div class="pipeline-node-top"><span>⑤ 报告归档库</span>${icon('reports', 14)}</div>
            <div class="pipeline-node-count">${stageCounts.reports}</div>
            <div class="text-xs text-subtle">${baselineReports.length} 份已设为 Agent 基线</div>
          </button>
          <button type="button" class="pipeline-node" data-nav="releases">
            <div class="pipeline-node-top"><span>⑥ 成品镜像交付</span>${icon('releases', 14)}</div>
            <div class="pipeline-node-count" style="color:var(--c-success-ink);">${stageCounts.releases}</div>
            <div class="text-xs text-subtle">OCI 镜像 + 部署包</div>
          </button>
        </div>
      </div>

      <!-- 4 核心 KPI 卡 -->
      <div class="grid-kpi-4">
        <div class="kpi-card">
          <div class="kpi-label"><span>待人工测试确认</span>${statusTag('优先处理', 'warning', false)}</div>
          <div class="kpi-value">${awaitingReview.length}</div>
          <div class="kpi-meta"><span>已过 Evalith 门控，等待人工试测签核</span></div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>Agent 闭环演化中</span><span class="dot-d3 is-primary" title="运行中"></span></div>
          <div class="kpi-value">${activeAgent.length}</div>
          <div class="kpi-meta"><span>免手写 Prompt · 自动复现与 AB/BA 验证</span></div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>归档 ReceiptV1 报告</span>${neutralTag('永久留存')}</div>
          <div class="kpi-value">${reports.length}</div>
          <div class="kpi-meta"><span>含 <strong class="font-mono">${baselineReports.length}</strong> 份下轮基线 · 累计复用 <strong class="font-mono">${reports.reduce((s, r) => s + r.reusedByAgentCount, 0)}</strong> 次</span></div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>已签核平均吞吐提速</span>${statusTag('对比历史基线', 'success', false)}</div>
          <div class="kpi-value" style="color:var(--c-success-ink);">+42.8%</div>
          <div class="kpi-meta"><span>统计范围：SM120 / SAIL / DCU 已通过版本</span></div>
        </div>
      </div>

      <!-- 12 列 Bento 主体 -->
      <div class="grid-bento-12">
        <div class="span-8 flex-col" style="gap:16px;">
          <!-- 活跃任务流水线 -->
          <div class="card-l2">
            <div class="card-header">
              <div>
                <h2 class="card-title">最近引擎验证与优化流水线</h2>
                <p class="card-subtitle">点击任务名打开右侧 5-Tab 详情抽屉，查看门控、补丁 Diff 与签核操作</p>
              </div>
              <button type="button" class="btn btn-sm" data-nav="pipelines">查看全部 (${pipelines.length}) ${icon('arrowRight', 13)}</button>
            </div>
            <div class="table-scroll">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>任务 / 模型与引擎</th>
                    <th>硬件</th>
                    <th>当前阶段</th>
                    <th>Evalith 门控</th>
                    <th class="col-num">吞吐 TPS</th>
                    <th class="col-actions">操作</th>
                  </tr>
                </thead>
                <tbody>
                  ${pipelines.slice(0, 5).map((p) => {
                    const sm = stageMeta(p.stage);
                    const actionBtn = p.stage === 'awaiting_review'
                      ? `<button type="button" class="btn btn-sm" data-goto-review="${p.id}">去人工确认</button>`
                      : p.stage === 'agent_optimizing'
                        ? `<button type="button" class="btn btn-sm" data-goto-agent="${p.id}">看 Agent 进展</button>`
                        : p.stage === 'approved_ready'
                          ? `<button type="button" class="btn btn-sm" data-open-pipeline="${p.id}" data-drawer-init-tab="export">导出镜像</button>`
                          : `<button type="button" class="btn btn-sm" data-open-pipeline="${p.id}">查看详情</button>`;
                    return `
                      <tr>
                        <td>
                          <button type="button" class="cell-primary-link" data-open-pipeline="${p.id}">${escapeHtml(p.name)}</button>
                          <div class="cell-sub font-mono">${escapeHtml(p.engineVersion)}</div>
                        </td>
                        <td>${neutralTag(p.hardwareLabel)}</td>
                        <td>${statusTag(sm.label, sm.tone, true)}</td>
                        <td>${gateVerdictTag(p.gateStatus)}</td>
                        <td class="col-num">${p.metrics.tps} ${deltaSpan(p.metrics.tpsDelta, false)}</td>
                        <td class="col-actions">${actionBtn}</td>
                      </tr>
                    `;
                  }).join('')}
                </tbody>
              </table>
            </div>
          </div>

          <!-- 性能演进趋势图 -->
          <div class="card-l2-padded">
            <div class="flex-between" style="margin-bottom:12px;">
              <div>
                <h2 class="card-title">多轮优化吞吐演进趋势（来自归档 ReceiptV1 基线）</h2>
                <p class="card-subtitle">Agent 每一轮自动读取上一轮签核报告，持续拉升单卡/多卡生成吞吐</p>
              </div>
              <button type="button" class="btn btn-sm" data-nav="reports">${icon('reports', 13)} 报告归档库</button>
            </div>
            ${renderTrendSvg(trendSeries)}
          </div>
        </div>

        <div class="span-4 flex-col" style="gap:16px;">
          <!-- 异构算力池健康 -->
          <div class="card-l2">
            <div class="card-header">
              <div>
                <h2 class="card-title">异构验证算力池</h2>
                <p class="card-subtitle">SM120 · SAIL · Ascend · DCU 一等纳管</p>
              </div>
              <button type="button" class="btn btn-sm" data-nav="compute">卡槽矩阵</button>
            </div>
            <div style="padding:12px 16px;display:flex;flex-direction:column;gap:10px;">
              ${nodes.map((n) => {
                const used = n.totalCards - n.freeCards;
                const pct = Math.round((used / n.totalCards) * 100);
                const fillCls = pct >= 85 ? 'danger' : pct >= 70 ? 'warn' : '';
                return `
                  <div class="card-l3" style="padding:10px 12px;">
                    <div class="flex-between" style="margin-bottom:6px;">
                      <span class="flex-row" style="gap:6px;">
                        <span class="dot-d2 ${n.freeCards > 0 ? 'dot-success' : 'dot-warning'}"></span>
                        <span class="text-sm fw-500">${escapeHtml(n.gpuModel)}</span>
                      </span>
                      <span class="font-mono text-xs text-muted">空闲 ${n.freeCards}/${n.totalCards}</span>
                    </div>
                    <div class="progress-track">
                      <div class="progress-fill ${fillCls}" style="width:${pct}%;"></div>
                    </div>
                    <div class="flex-between text-xs text-subtle" style="margin-top:6px;">
                      <span class="font-mono">${escapeHtml(n.name)}</span>
                      <span>${escapeHtml(n.backend.toUpperCase())}</span>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          </div>

          <!-- 最近归档报告 -->
          <div class="card-l2">
            <div class="card-header">
              <div>
                <h2 class="card-title">最近归档报告 (ReceiptV1)</h2>
                <p class="card-subtitle">供下一轮 Agent 自动读取对比</p>
              </div>
              <button type="button" class="btn btn-sm" data-nav="reports">全部</button>
            </div>
            <div style="padding:10px 14px;display:flex;flex-direction:column;gap:8px;">
              ${reports.slice(0, 4).map((r) => `
                <button type="button" class="card-l3" style="text-align:left;cursor:pointer;border:1px solid var(--c-border-light);" data-open-report="${r.id}">
                  <div class="flex-between" style="margin-bottom:4px;">
                    <span class="font-mono text-xs fw-600" style="color:var(--c-primary-ink);">${escapeHtml(r.id)}</span>
                    ${r.isAgentBaseline ? statusTag('Agent 基线', 'navy', false) : gateVerdictTag(r.gateVerdict)}
                  </div>
                  <div class="text-xs fw-500 truncate">${escapeHtml(r.title)}</div>
                  <div class="text-xs text-subtle font-mono" style="margin-top:4px;">TPS ${r.metrics.tps} · TTFT ${r.metrics.ttftMs}ms · 复用 ${r.reusedByAgentCount} 次</div>
                </button>
              `).join('')}
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}
