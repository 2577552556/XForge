// 镜像交付中心 — 仅对门控通过 + 人工签核版本开放；真实对接 publish_release_image.py（Dry-Run 隐私扫描 → 正式推送 + Compose 导出）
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

export function renderReleases(ctx) {
  const releases = ctx.data.releases || [];
  const dockerfiles = ctx.data.dockerfiles || [];
  const eligibleReceipts = (ctx.data.receipts || []).filter((r) => r.signoff?.status === 'approved' && r.gatesPassed === true);
  const publishedCount = releases.filter((r) => r.status === 'published').length;

  return `
    <div class="page-subnav">
      <div class="flex-row flex-wrap">
        <span class="text-sm fw-600">镜像交付中心（强门禁 · 隐私扫描 · Compose 导出）</span>
        ${statusTag(`已正式发布 ${publishedCount}`, publishedCount ? 'success' : 'neutral', false)}
        ${statusTag(`可交付签核报告 ${eligibleReceipts.length}`, eligibleReceipts.length ? 'navy' : 'neutral', false)}
      </div>
      <div class="flex-row">
        <button type="button" class="btn btn-primary" ${eligibleReceipts.length ? '' : 'disabled title="需先在人工验收台签核通过至少 1 份门控通过的验证报告"'} data-open-release-form="1">
          ${icon('plus', 14)} 基于签核报告创建交付
        </button>
      </div>
    </div>

    <div class="page-body">
      <div class="card-l2">
        <div class="card-header">
          <h2 class="card-title">成品镜像与交付记录 (${releases.length})</h2>
          <span class="text-xs text-subtle">默认先走 publish_release_image.py Dry-Run（隐私扫描 + 许可边界），人工确认后再推送 OCI 仓库</span>
        </div>
        ${releases.length === 0 ? emptyState({
          title: '尚无成品镜像交付记录（0）',
          description: eligibleReceipts.length
            ? `当前已有 ${eligibleReceipts.length} 份门控通过且人工签核的报告，可点击右上角「基于签核报告创建交付」执行隐私校验与构建导出。`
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
        <div class="card-header"><h2 class="card-title">XEngine 真实后端 Dockerfile 清单 (${dockerfiles.length})</h2></div>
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
        </div>
      </div>
    </div>
  `;
}
