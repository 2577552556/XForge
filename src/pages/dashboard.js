// 工作台 — 100% Real SQLite Counts & Measured Receipts (Zero Fabricated Data)
import { icon } from '../components/icons.js';
import {
  escapeHtml,
  fmtDate,
  fmtNum,
  gateVerdictTag,
  humanSignoffTag,
  neutralTag,
  renderMeasuredTpsChart,
  statusTag,
} from '../components/primitives.js';

export function renderDashboard(ctx) {
  const { machines, weights, providers, aiModels, receipts, issues, supportMatrix, dockerfiles, serverTimeUtc } = ctx.data;

  const passedReceipts = receipts.filter((r) => r.gatesPassed === true);
  const failedReceipts = receipts.filter((r) => r.gatesPassed === false);
  const signedCount = receipts.filter((r) => r.signoff?.status === 'approved').length;
  const pendingReviewCount = receipts.filter((r) => !r.signoff || r.signoff.status === 'pending').length;
  const inspectedWeights = weights.filter((w) => w.inspect_status === 'ok').length;

  const measuredPoints = receipts
    .filter((r) => r.createdAt && r.primaryMetrics?.outputTps != null)
    .slice()
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .slice(-18)
    .map((r) => ({
      id: r.id,
      version: r.version,
      createdAt: r.createdAt,
      b1Tps: r.primaryMetrics.outputTps,
    }));

  return `
    <div class="page-subnav">
      <div class="flex-row flex-wrap">
        <span class="text-sm fw-600">XForge 平台态势总览（SQLite 真实数据）</span>
        ${neutralTag(`服务端时间：${fmtDate(serverTimeUtc)}`)}
      </div>
      <div class="flex-row">
        <button type="button" class="btn" data-nav="components">${icon('gitCommit', 14)} 组件与环境</button>
        <button type="button" class="btn btn-primary" data-open-task-form="1">${icon('play', 14)} 新建并启动任务</button>
      </div>
    </div>

    <div class="page-body">
      <!-- Stage 0 资产筹备就绪检查（离线 & 在线双模） -->
      ${(() => {
        const ar = ctx.data.assetReadiness;
        if (!ar || !Array.isArray(ar.checks)) return '';
        return `
          <div class="card-l2-padded flex-col" style="gap:12px;">
            <div class="flex-between flex-wrap" style="gap:8px;">
              <div>
                <h2 class="card-title">Stage 0 · 资产筹备就绪检查（兼容离线 & 在线双模）</h2>
                <p class="card-subtitle">必选前置资产已就绪 <strong>${ar.readyRequired}/${ar.totalRequired}</strong> 项；点击任意卡片直达配置或修复</p>
              </div>
              <div class="flex-row">
                ${ar.allRequiredReady ? statusTag('全部前置资产就绪', 'success') : statusTag('存在待完善项', 'warning')}
                <button type="button" class="btn btn-sm" ${ctx.ui.busyKey === 'catalog:all' ? 'disabled' : ''} data-refresh-local-catalog="all">${icon('refresh', 13)} 重新检测本地代码</button>
              </div>
            </div>
            <div class="kv-grid cols-5" style="grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px;">
              ${ar.checks.map((ck) => {
                const badge = ck.status === 'ready'
                  ? statusTag('就绪', 'success', false)
                  : ck.status === 'warning'
                    ? statusTag('待完善', 'warning', false)
                    : ck.status === 'optional'
                      ? neutralTag('可选')
                      : statusTag('缺失', 'error', false);
                return `
                  <button type="button" class="card-l3 flex-col" style="gap:6px;text-align:left;cursor:pointer;" data-nav="${escapeHtml(ck.route)}">
                    <div class="flex-between" style="width:100%;">
                      <span class="text-sm fw-600">${escapeHtml(ck.title)}</span>
                      ${badge}
                    </div>
                    <div class="font-mono text-xs fw-500">${escapeHtml(ck.summary)}</div>
                    <div class="text-xs text-muted">${escapeHtml(ck.detail)}</div>
                  </button>
                `;
              }).join('')}
            </div>
          </div>
        `;
      })()}

      <!-- 6 阶段真实资产与交付计数 -->
      <div class="card-l1">
        <div class="flex-between">
          <div class="text-sm fw-600">全生命周期资产与验收态势（点击直达各主工作台）</div>
          <span class="text-xs text-subtle">全部数据实时来自后端 SQLite，零拟造</span>
        </div>
        <div class="pipeline-strip">
          <button type="button" class="pipeline-node" data-nav="machines">
            <div class="pipeline-node-top"><span>① 算力机器</span>${icon('compute', 14)}</div>
            <div class="pipeline-node-count">${machines.length}</div>
            <div class="text-xs text-subtle">可用 ${machines.filter((m) => m.auth_status === 'available').length} · 禁调 ${machines.filter((m) => m.auth_status === 'forbidden').length}</div>
          </button>
          <button type="button" class="pipeline-node" data-nav="weights">
            <div class="pipeline-node-top"><span>② 模型权重</span>${icon('server', 14)}</div>
            <div class="pipeline-node-count">${weights.length}</div>
            <div class="text-xs text-subtle">已解析关键信息 ${inspectedWeights}</div>
          </button>
          <button type="button" class="pipeline-node" data-nav="components">
            <div class="pipeline-node-top"><span>③ 三组件与镜像</span>${icon('gitCommit', 14)}</div>
            <div class="pipeline-node-count">${(ctx.data.componentVersions || []).length}</div>
            <div class="text-xs text-subtle">镜像 ${(ctx.data.baseImages || []).length} · AI 模型 ${aiModels.length}</div>
          </button>
          <button type="button" class="pipeline-node" data-nav="tasks">
            <div class="pipeline-node-top"><span>④ 任务与沙箱</span>${icon('pipelines', 14)}</div>
            <div class="pipeline-node-count">${(ctx.data.tasks || []).length}</div>
            <div class="text-xs text-subtle">运行中沙箱 ${(ctx.data.sandboxes || []).filter((s) => s.status === 'running').length} · 待验收 ${pendingReviewCount}</div>
          </button>
          <button type="button" class="pipeline-node" data-nav="reports">
            <div class="pipeline-node-top"><span>⑤ 验证报告库</span>${icon('reports', 14)}</div>
            <div class="pipeline-node-count">${receipts.length}</div>
            <div class="text-xs text-subtle">PASS ${passedReceipts.length} · 已签核 ${signedCount}</div>
          </button>
          <button type="button" class="pipeline-node" data-nav="releases">
            <div class="pipeline-node-top"><span>⑥ 镜像与问题</span>${icon('releases', 14)}</div>
            <div class="pipeline-node-count">${(ctx.data.releases || []).length}</div>
            <div class="text-xs text-subtle">已发布 ${(ctx.data.releases || []).filter((r) => r.status === 'published').length} · 问题单 ${issues.length}</div>
          </button>
        </div>
      </div>

      <!-- 12 列 Bento 主体 -->
      <div class="grid-bento-12">
        <div class="span-8 flex-col" style="gap:16px;">
          <div class="card-l2">
            <div class="card-header">
              <div>
                <h2 class="card-title">最近归档验证报告（ReceiptV1）</h2>
                <p class="card-subtitle">持久化于 SQLite，点击 Run ID 查看门控用例与完整指标</p>
              </div>
              <button type="button" class="btn btn-sm" data-nav="reports">查看全部 (${receipts.length}) ${icon('arrowRight', 13)}</button>
            </div>
            <div class="table-scroll">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>Run ID / 引擎版本</th>
                    <th>模型与硬件</th>
                    <th>门控结果</th>
                    <th>人工签核</th>
                    <th class="col-num">主场景 Output TPS</th>
                    <th class="col-actions">操作</th>
                  </tr>
                </thead>
                <tbody>
                  ${receipts.slice(0, 6).map((r) => `
                    <tr>
                      <td>
                        <button type="button" class="cell-primary-link font-mono" data-open-receipt="${escapeHtml(r.id)}">${escapeHtml(r.id)}</button>
                        <div class="cell-sub font-mono truncate" style="max-width:210px;">${escapeHtml(r.engine)} · ${escapeHtml(r.version)}</div>
                      </td>
                      <td>
                        <div class="text-sm truncate" style="max-width:200px;">${escapeHtml(r.model)}</div>
                        <div class="cell-sub">${escapeHtml(r.hardware)}</div>
                      </td>
                      <td>${gateVerdictTag(r.gatesPassed, r.receiptKind)}</td>
                      <td>${humanSignoffTag(r.signoff)}</td>
                      <td class="col-num">${fmtNum(r.primaryMetrics?.outputTps, ' tok/s', 1)}</td>
                      <td class="col-actions">
                        <button type="button" class="btn btn-sm" data-goto-review="${escapeHtml(r.id)}">人工签核</button>
                      </td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          </div>

          <div class="card-l2-padded">
            <div class="flex-between" style="margin-bottom:12px;">
              <div>
                <h2 class="card-title">真实 Receipt B1 吞吐实测序列</h2>
                <p class="card-subtitle">仅绘制真实包含 <code>b1_128_256.output_tps</code> 的归档报告，支持矩阵共 ${supportMatrix.length} 条</p>
              </div>
            </div>
            ${renderMeasuredTpsChart(measuredPoints)}
          </div>
        </div>

        <div class="span-4 flex-col" style="gap:16px;">
          <div class="card-l2">
            <div class="card-header">
              <div>
                <h2 class="card-title">算力机器池 (${machines.length})</h2>
                <p class="card-subtitle">支持增查删改与真实 SSH/本地探测</p>
              </div>
              <button type="button" class="btn btn-sm" data-nav="machines">管理</button>
            </div>
            <div style="padding:12px 16px;display:flex;flex-direction:column;gap:10px;">
              ${machines.slice(0, 5).map((m) => `
                <div class="card-l3" style="padding:10px 12px;">
                  <div class="flex-between" style="margin-bottom:4px;">
                    <button type="button" class="cell-primary-link font-mono text-sm fw-600" data-open-machine-detail="${escapeHtml(m.id)}">${escapeHtml(m.name)}</button>
                    ${m.auth_status === 'available' ? statusTag('可用', 'success') : m.auth_status === 'readonly' ? statusTag('只读', 'warning') : statusTag('禁止使用', 'error')}
                  </div>
                  <div class="text-xs text-muted">${escapeHtml(m.hardware_summary || '未探测硬件')}</div>
                  <div class="text-xs text-subtle font-mono" style="margin-top:4px;">
                    ${m.last_probe_ok === true ? `在线 · ${m.last_probe?.gpus?.length ?? 0} 卡` : m.last_probe_ok === false ? '最近探测失败' : '尚未探测'}
                  </div>
                </div>
              `).join('')}
            </div>
          </div>

          <div class="card-l2">
            <div class="card-header">
              <div>
                <h2 class="card-title">近期问题知识库 (${issues.length})</h2>
                <p class="card-subtitle">持久化于 SQLite，兼容 issues/*.md</p>
              </div>
              <button type="button" class="btn btn-sm" data-nav="agent">全部</button>
            </div>
            <div style="padding:10px 14px;display:flex;flex-direction:column;gap:8px;">
              ${issues.slice(0, 4).map((iss) => `
                <button type="button" class="card-l3" style="text-align:left;cursor:pointer;" data-open-issue="${escapeHtml(iss.id)}">
                  <div class="flex-between" style="margin-bottom:4px;">
                    <span class="font-mono text-xs fw-600" style="color:var(--c-primary-ink);">${escapeHtml(iss.id)}</span>
                    ${statusTag(iss.status, iss.status === 'resolved' ? 'success' : 'warning', false)}
                  </div>
                  <div class="text-xs fw-500" style="line-height:17px;">${escapeHtml(iss.title)}</div>
                </button>
              `).join('')}
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}
