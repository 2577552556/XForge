// Page 1: 工作台 — 100% Real Workspace Counts & Measured Receipts (Zero Fabricated Metrics)
import { icon } from '../components/icons.js';
import {
  alertBanner,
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
  const { devices, supportMatrix, profiles, receipts, issues, dockerfiles, generatedAtUtc } = ctx.real;
  const { signoffs, baselines, draftTasks, userIssues } = ctx.user;

  const passedReceipts = receipts.filter((r) => r.gatesPassed === true);
  const failedReceipts = receipts.filter((r) => r.gatesPassed === false);
  const signedCount = Object.values(signoffs).filter((s) => s.status === 'approved').length;
  const pendingReviewCount = receipts.filter((r) => !signoffs[r.id]).length;
  const baselineCount = Object.values(baselines).filter(Boolean).length;
  const allIssues = [...userIssues, ...issues];
  const allowedDevices = devices.filter((d) => d.allowed);

  // Extract genuine chronological measured b1_128_256 output_tps from real receipts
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
        <span class="text-sm fw-600">XForge 真实工作区态势总览</span>
        ${neutralTag(`数据提取时间：${fmtDate(generatedAtUtc)}`)}
      </div>
      <div class="flex-row">
        <button type="button" class="btn btn-primary" data-open-new-task="1">${icon('plus', 14)} 新建任务草稿与预检</button>
      </div>
    </div>

    <div class="page-body">
      ${alertBanner({
        tone: 'info',
        title: '数据真实性声明（零拟造数据）',
        fact: `当前界面展示的全部 ${receipts.length} 份验证报告、${issues.length} 条问题记录、${devices.length} 台服务器档案、${supportMatrix.length} 条 XEngine 支持矩阵与 ${profiles.length} 份 Evolith Profile 均直接提取自仓库真实文件。`,
        cause: '尚未接入实时任务调度 / SSH 遥测 / Agent 执行后端，因此运行中流水线、实时 GPU 温度显存、与已发布 OCI 镜像均按真实状态显示为空（0）。',
        actionText: '您可以直接在「验证报告库」和「人工验收台」查阅真实 Receipt 并完成人工签核记录，或在「新建任务」中对照真实支持矩阵生成预检命令。',
        actionHtml: `<button type="button" class="btn btn-sm" data-nav="reports">${icon('reports', 13)} 查看真实报告 (${receipts.length})</button>`,
      })}

      <!-- 6 阶段真实计数管道条 -->
      <div class="card-l1">
        <div class="flex-between">
          <div class="text-sm fw-600">全链路资产与状态分布（仅展示真实计数）</div>
          <span class="text-xs text-subtle">未接入调度器的环节如实显示 0</span>
        </div>
        <div class="pipeline-strip">
          <button type="button" class="pipeline-node" data-nav="compute" data-compute-tab-jump="profiles">
            <div class="pipeline-node-top"><span>① 真实配置档案</span>${icon('shieldCheck', 14)}</div>
            <div class="pipeline-node-count">${profiles.length}</div>
            <div class="text-xs text-subtle">evolith/profiles/*.json</div>
          </button>
          <button type="button" class="pipeline-node" data-nav="pipelines">
            <div class="pipeline-node-top"><span>② 运行中流水线</span>${icon('pipelines', 14)}</div>
            <div class="pipeline-node-count">${draftTasks.length}</div>
            <div class="text-xs text-subtle">${draftTasks.length ? '本地草稿（未执行）' : '无运行中任务'}</div>
          </button>
          <button type="button" class="pipeline-node" data-nav="review">
            <div class="pipeline-node-top"><span>③ 待人工签核</span>${icon('review', 14)}</div>
            <div class="pipeline-node-count" style="color:var(--c-warning-ink);">${pendingReviewCount}</div>
            <div class="text-xs text-subtle">已签核 ${signedCount} 份</div>
          </button>
          <button type="button" class="pipeline-node" data-nav="agent">
            <div class="pipeline-node-top"><span>④ 真实问题归档</span>${icon('agent', 14)}</div>
            <div class="pipeline-node-count">${allIssues.length}</div>
            <div class="text-xs text-subtle">Agent 调度器未接入</div>
          </button>
          <button type="button" class="pipeline-node" data-nav="reports">
            <div class="pipeline-node-top"><span>⑤ 真实报告库</span>${icon('reports', 14)}</div>
            <div class="pipeline-node-count">${receipts.length}</div>
            <div class="text-xs text-subtle">PASS ${passedReceipts.length} · FAIL ${failedReceipts.length}</div>
          </button>
          <button type="button" class="pipeline-node" data-nav="releases">
            <div class="pipeline-node-top"><span>⑥ 后端构建模板</span>${icon('releases', 14)}</div>
            <div class="pipeline-node-count">${dockerfiles.length}</div>
            <div class="text-xs text-subtle">已发布镜像 0 个</div>
          </button>
        </div>
      </div>

      <!-- 4 真实 KPI 卡 -->
      <div class="grid-kpi-4">
        <div class="kpi-card">
          <div class="kpi-label"><span>真实归档 Receipt</span>${neutralTag('evalith / evolith')}</div>
          <div class="kpi-value">${receipts.length}</div>
          <div class="kpi-meta"><span>通过 ${passedReceipts.length} · 阻断/失败 ${failedReceipts.length} · 基线标记 ${baselineCount}</span></div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>XEngine 已验证矩阵</span>${neutralTag('support-matrix.md')}</div>
          <div class="kpi-value">${supportMatrix.length}</div>
          <div class="kpi-meta"><span>覆盖 sm120 / sail / ascend / dcu 四类后端</span></div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>已注册验证服务器</span>${neutralTag('devices/README.md')}</div>
          <div class="kpi-value">${devices.length}</div>
          <div class="kpi-meta"><span>可用 ${allowedDevices.length} 台 · 禁止使用 ${devices.length - allowedDevices.length} 台</span></div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>实战问题知识库</span>${neutralTag('issues/*.md')}</div>
          <div class="kpi-value">${allIssues.length}</div>
          <div class="kpi-meta"><span>已解决 ${allIssues.filter((i) => i.status === 'resolved').length} · 待处理 ${allIssues.filter((i) => i.status !== 'resolved').length}</span></div>
        </div>
      </div>

      <!-- 12 列 Bento 主体 -->
      <div class="grid-bento-12">
        <div class="span-8 flex-col" style="gap:16px;">
          <!-- 最新真实 Receipt 列表 -->
          <div class="card-l2">
            <div class="card-header">
              <div>
                <h2 class="card-title">最新真实归档验证报告（Evalith / Evolith Receipts）</h2>
                <p class="card-subtitle">点击 Run ID 打开 XL 960px 抽屉查看完整门控用例、场景指标与源文件 JSON</p>
              </div>
              <button type="button" class="btn btn-sm" data-nav="reports">查看全部 (${receipts.length}) ${icon('arrowRight', 13)}</button>
            </div>
            <div class="table-scroll">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>Run ID / 版本</th>
                    <th>模型与硬件</th>
                    <th>门控结果</th>
                    <th>人工签核</th>
                    <th class="col-num">B1 Output TPS</th>
                    <th class="col-actions">操作</th>
                  </tr>
                </thead>
                <tbody>
                  ${receipts.slice(0, 6).map((r) => `
                    <tr>
                      <td>
                        <button type="button" class="cell-primary-link font-mono" data-open-receipt="${escapeHtml(r.id)}">${escapeHtml(r.id)}</button>
                        <div class="cell-sub font-mono truncate" style="max-width:210px;" title="${escapeHtml(r.version)}">${escapeHtml(r.engine)} · ${escapeHtml(r.version)}</div>
                      </td>
                      <td>
                        <div class="text-sm truncate" style="max-width:200px;" title="${escapeHtml(r.model)}">${escapeHtml(r.model)}</div>
                        <div class="cell-sub">${escapeHtml(r.hardware)}</div>
                      </td>
                      <td>${gateVerdictTag(r.gatesPassed, r.receiptKind)}</td>
                      <td>${humanSignoffTag(signoffs[r.id])}</td>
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

          <!-- 真实实测点位图 -->
          <div class="card-l2-padded">
            <div class="flex-between" style="margin-bottom:12px;">
              <div>
                <h2 class="card-title">真实 Receipt B1 吞吐实测序列（按 created_at_utc 排序）</h2>
                <p class="card-subtitle">仅绘制真实存在 <code>b1_128_256.output_tps</code> 数值的归档文件，无任何插值或虚拟曲线</p>
              </div>
            </div>
            ${renderMeasuredTpsChart(measuredPoints)}
          </div>
        </div>

        <div class="span-4 flex-col" style="gap:16px;">
          <!-- 真实注册服务器档案 -->
          <div class="card-l2">
            <div class="card-header">
              <div>
                <h2 class="card-title">已注册服务器档案</h2>
                <p class="card-subtitle">来源：devices/README.md（未接入实时卡槽遥测）</p>
              </div>
              <button type="button" class="btn btn-sm" data-nav="compute">详情</button>
            </div>
            <div style="padding:12px 16px;display:flex;flex-direction:column;gap:10px;">
              ${devices.map((dev) => `
                <div class="card-l3" style="padding:10px 12px;">
                  <div class="flex-between" style="margin-bottom:4px;">
                    <span class="font-mono text-sm fw-600">${escapeHtml(dev.name)}</span>
                    ${dev.allowed ? statusTag('已授权可用', 'success') : statusTag('禁止使用', 'error')}
                  </div>
                  <div class="text-xs text-muted">${escapeHtml(dev.hardware)}</div>
                  <div class="text-xs text-subtle" style="margin-top:4px;">${escapeHtml(dev.notes)}</div>
                </div>
              `).join('')}
            </div>
          </div>

          <!-- 真实实战问题记录 -->
          <div class="card-l2">
            <div class="card-header">
              <div>
                <h2 class="card-title">近期真实问题记录</h2>
                <p class="card-subtitle">来源：issues/*.md</p>
              </div>
              <button type="button" class="btn btn-sm" data-nav="agent">全部</button>
            </div>
            <div style="padding:10px 14px;display:flex;flex-direction:column;gap:8px;">
              ${allIssues.slice(0, 4).map((iss) => `
                <button type="button" class="card-l3" style="text-align:left;cursor:pointer;" data-open-issue="${escapeHtml(iss.id)}">
                  <div class="flex-between" style="margin-bottom:4px;">
                    <span class="font-mono text-xs fw-600" style="color:var(--c-primary-ink);">${escapeHtml(iss.id)}</span>
                    ${statusTag(iss.status, iss.status === 'resolved' ? 'success' : 'warning', false)}
                  </div>
                  <div class="text-xs fw-500" style="line-height:17px;">${escapeHtml(iss.title)}</div>
                  <div class="text-xs text-subtle font-mono" style="margin-top:4px;">${escapeHtml(iss.server || '—')} · ${escapeHtml(iss.stage || '—')}</div>
                </button>
              `).join('')}
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}
