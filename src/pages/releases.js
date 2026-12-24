// 交付中心 — 双出口：
// 1. 代码演化成果带出与回合（离线导出 git bundle + format-patch 成果包供带出合并上游；在线直接 git push 演化分支）
// 2. 成品镜像构建与部署包（强门禁对接 publish_release_image.py：Dry-Run 隐私扫描 → 正式推送 + Compose 导出）
import { icon } from '../components/icons.js';
import {
  emptyState,
  escapeHtml,
  fmtDate,
  neutralTag,
  statusTag,
} from '../components/primitives.js';

function releaseStatusTag(st) {
  const map = {
    queued: ['排队中', 'info'],
    building: ['执行中', 'navy'],
    dry_run_ok: ['Dry-Run 校验通过', 'warning'],
    published: ['已构建发布', 'success'],
    failed: ['校验/构建失败', 'error'],
  };
  const [lbl, tone] = map[st] || [st, 'neutral'];
  return statusTag(lbl, tone, true);
}

function exportModeTag(mode) {
  if (mode === 'online_push') return statusTag('在线推送分支', 'success', false);
  if (mode === 'squash_patch') return statusTag('离线单补丁 (.patch)', 'navy', false);
  return statusTag('离线成果包 (.bundle + .patch)', 'navy', false);
}

function fmtBytes(bytes) {
  const n = Number(bytes || 0);
  if (!n) return '—';
  if (n >= 1024 * 1024) return `${(n / (1024 ** 2)).toFixed(2)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

function renderEvolutionExportsTab(ctx) {
  const exportsList = ctx.data.evolutionExports || [];
  return `
    <div class="card-l2">
      <div class="card-header">
        <div>
          <h2 class="card-title">本地 Git 演化成果带出与在线回合 (${exportsList.length})</h2>
          <p class="card-subtitle">无论离线客户机还是在线研发节点，均在同一套本地 Git 分支上演化：离线导出经隐私扫描的 <code>.bundle + .patch</code> 成果包带回合并上游；在线直接 <code>git push</code> 分支回合。</p>
        </div>
        <button type="button" class="btn btn-primary" data-open-evo-export-form="1">${icon('upload', 14)} 导出代码成果 / 在线推送</button>
      </div>

      ${exportsList.length === 0 ? emptyState({
        title: '尚未导出任何代码演化成果（0）',
        description: '本地工程师或 Agent 在离线/在线节点完成 Git 分支优化后，可在此一键执行隐私脱敏扫描并导出 `.tar.gz` 成果带出包（含 git bundle + format-patch + 回合指引），或直接推送分支至上游仓库。',
        actionHtml: `<button type="button" class="btn btn-primary" data-open-evo-export-form="1">${icon('upload', 14)} 立即导出 / 推送演化成果</button>`,
      }) : `
        <div class="table-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th>成果名称 / 组件</th>
                <th>基线 → 优化后 Commit</th>
                <th>出口模式 / 隐私门禁</th>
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
                      ${neutralTag(ex.component.toUpperCase())}
                      <span class="font-mono">${escapeHtml(ex.machine_name || '控制面')} · ${ex.commit_count} 个提交</span>
                    </div>
                  </td>
                  <td class="font-mono text-xs">
                    <div>${escapeHtml((ex.base_commit || '').slice(0, 10))} → <strong>${escapeHtml((ex.head_commit || '').slice(0, 10))}</strong></div>
                    <div class="cell-sub">${escapeHtml(ex.branch_name || '—')}</div>
                  </td>
                  <td>
                    <div class="flex-row flex-wrap" style="gap:4px;">
                      ${exportModeTag(ex.export_mode)}
                      ${ex.privacy_ok === true ? statusTag('隐私扫描通过', 'success', false) : statusTag('含强制豁免项', 'warning', false)}
                    </div>
                  </td>
                  <td class="font-mono text-xs">
                    ${ex.export_mode === 'online_push'
                      ? `<div class="truncate" style="max-width:240px;" title="${escapeHtml(ex.remote_url)}">${escapeHtml(ex.pushed_ref || ex.branch_name)}</div><div class="cell-sub truncate" style="max-width:240px;">${escapeHtml(ex.remote_url)}</div>`
                      : `<div>${fmtBytes(ex.bundle_size_bytes)}</div><div class="cell-sub">sha256:${escapeHtml((ex.bundle_sha256 || '').slice(0, 12))}</div>`}
                  </td>
                  <td class="font-mono text-xs text-muted">${fmtDate(ex.created_at)}</td>
                  <td class="col-actions">
                    <div class="row-actions">
                      ${ex.export_mode !== 'online_push' && ex.bundle_path ? `<a class="btn btn-sm btn-primary" href="/api/evolution/exports/${encodeURIComponent(ex.id)}/download" download>${icon('download', 13)} 下载成果包</a>` : ''}
                      <button type="button" class="btn btn-sm" data-open-evo-export-detail="${escapeHtml(ex.id)}">回合指引 / Diff</button>
                      <button type="button" class="btn btn-sm" data-confirm-delete="evolution_export" data-target-id="${escapeHtml(ex.id)}" data-target-name="${escapeHtml(ex.name)}">删除</button>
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
  const dockerfiles = ctx.data.dockerfiles || [];
  const eligibleReceipts = (ctx.data.receipts || []).filter((r) => r.signoff?.status === 'approved' && r.gatesPassed === true);

  return `
    <div class="card-l2">
      <div class="card-header">
        <div>
          <h2 class="card-title">成品镜像与交付记录 (${releases.length})</h2>
          <p class="card-subtitle">默认先走 publish_release_image.py Dry-Run（隐私扫描 + 许可边界），人工确认后再推送 OCI 仓库。</p>
        </div>
        <button type="button" class="btn btn-primary" ${eligibleReceipts.length ? '' : 'disabled title="需先在人工验收台签核通过至少 1 份门控通过的验证报告"'} data-open-release-form="1">
          ${icon('plus', 14)} 基于签核报告创建镜像交付
        </button>
      </div>
      ${releases.length === 0 ? emptyState({
        title: '尚无成品镜像交付记录（0）',
        description: eligibleReceipts.length
          ? `当前已有 ${eligibleReceipts.length} 份门控通过且人工签核的报告，可点击右上角「基于签核报告创建镜像交付」执行隐私校验与构建导出。`
          : '交付中心实行强门禁：需先完成 Evalith 门控验证并在「人工验收台」签核通过后，才允许构建并导出成品镜像与 docker-compose 部署包。',
        actionHtml: eligibleReceipts.length
          ? `<button type="button" class="btn btn-primary" data-open-release-form="1">${icon('plus', 14)} 立即创建交付</button>`
          : `<button type="button" class="btn" data-nav="review">${icon('review', 14)} 前往人工验收台</button>`,
      }) : `
        <div class="table-scroll">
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
                    ${rel.privacy_ok === true ? statusTag('隐私扫描通过', 'success', false) : rel.privacy_ok === false ? statusTag('命中隐私拦截', 'error', false) : statusTag('待校验', 'neutral', false)}
                  </td>
                  <td>
                    ${releaseStatusTag(rel.status)}
                    <div class="cell-sub font-mono">${fmtDate(rel.finished_at || rel.created_at)}</div>
                  </td>
                  <td class="col-actions">
                    <div class="row-actions">
                      <button type="button" class="btn btn-sm" data-open-release-detail="${escapeHtml(rel.id)}">详情 / 日志</button>
                      ${rel.status === 'dry_run_ok' ? `<button type="button" class="btn btn-sm btn-primary" data-confirm-publish-release="${escapeHtml(rel.id)}" data-target-name="${escapeHtml(rel.tag)}">正式构建推送</button>` : ''}
                      ${rel.compose_yaml ? `<button type="button" class="btn btn-sm" data-download-compose="${escapeHtml(rel.id)}">${icon('download', 13)} Compose</button>` : ''}
                      <button type="button" class="btn btn-sm" data-confirm-delete="release" data-target-id="${escapeHtml(rel.id)}" data-target-name="${escapeHtml(rel.tag)}">删除</button>
                    </div>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `}
    </div>

    <div class="card-l2">
      <div class="card-header">
        <div>
          <h2 class="card-title">XEngine 真实后端 Dockerfile 清单 (${dockerfiles.length})</h2>
          <p class="card-subtitle font-mono">${escapeHtml(((ctx.data.catalogMeta || {}).xengine || {}).status === 'ok' ? `本地检测：${ctx.data.catalogMeta.xengine.localPath}/deploy/docker/` : (((ctx.data.catalogMeta || {}).xengine || {}).message || '未检测到本地 XEngine 代码目录'))}</p>
        </div>
        <button type="button" class="btn btn-sm" ${ctx.ui.busyKey === 'catalog:xengine' ? 'disabled' : ''} data-refresh-local-catalog="xengine">${icon('refresh', 13)} ${ctx.ui.busyKey === 'catalog:xengine' ? '检测中…' : '重新检测本地代码'}</button>
      </div>
      ${dockerfiles.length === 0 ? emptyState({
        title: '未检测到本地 XEngine Dockerfile',
        description: '请先在「组件与环境」登记本地 XEngine 目录或上传离线包，系统将自动扫描 deploy/docker/Dockerfile.*。',
        actionHtml: `<button type="button" class="btn btn-primary" data-nav="components">前往「组件与环境」</button>`,
      }) : `
      <div class="table-scroll">
        <table class="data-table">
          <thead><tr><th>Dockerfile</th><th>后端</th><th>首条 FROM 基础镜像</th><th class="col-num">行数</th><th class="col-actions">命令</th></tr></thead>
          <tbody>
            ${dockerfiles.map((df) => {
              const cmd = `python3 XEngine/scripts/publish_release_image.py --backend ${df.backend}`;
              return `
                <tr>
                  <td><div class="font-mono fw-500">${escapeHtml(df.name)}</div><div class="cell-sub font-mono">${escapeHtml(df.path)}</div></td>
                  <td>${neutralTag(df.backend)}</td>
                  <td class="font-mono text-xs text-muted">${escapeHtml(df.baseFrom || '—')}</td>
                  <td class="col-num">${df.lineCount}</td>
                  <td class="col-actions"><button type="button" class="btn btn-sm" data-copy="${escapeHtml(cmd)}">${icon('copy', 13)} 复制构建命令</button></td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>`}
    </div>
  `;
}

export function renderReleases(ctx) {
  const tab = ctx.ui.releaseTab || 'evolution';
  const exportsList = ctx.data.evolutionExports || [];
  const releases = ctx.data.releases || [];

  return `
    <div class="page-subnav">
      <div class="pill-tabs" role="tablist">
        <button type="button" class="pill-tab ${tab === 'evolution' ? 'active' : ''}" data-release-tab="evolution">
          代码演化成果带出与回合 <span class="tab-count">${exportsList.length}</span>
        </button>
        <button type="button" class="pill-tab ${tab === 'images' ? 'active' : ''}" data-release-tab="images">
          成品镜像构建与部署包 <span class="tab-count">${releases.length}</span>
        </button>
      </div>
      <div class="flex-row">
        ${tab === 'evolution'
          ? `<button type="button" class="btn btn-primary" data-open-evo-export-form="1">${icon('upload', 14)} 导出代码成果 / 在线推送</button>`
          : ''}
      </div>
    </div>

    <div class="page-body">
      ${tab === 'evolution' ? renderEvolutionExportsTab(ctx) : renderImageReleasesTab(ctx)}
    </div>
  `;
}
