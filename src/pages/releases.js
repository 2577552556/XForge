// Page 6: 镜像交付中心 (Release Image Export + Privacy & EULA Guard + Bundle Download)
import { icon } from '../components/icons.js';
import {
  alertBanner,
  backendLabel,
  escapeHtml,
  neutralTag,
  statusTag,
} from '../components/primitives.js';

export function renderReleases(ctx) {
  const releases = ctx.state.releases;
  const awaitingReviewCount = ctx.state.pipelines.filter((p) => p.stage === 'awaiting_review').length;

  return `
    <div class="page-subnav">
      <div class="flex-row flex-wrap">
        <span class="text-sm fw-600">成品镜像交付与一键部署包</span>
        ${statusTag(`可导出镜像 ${releases.length} 个`, 'success')}
      </div>
      <div class="flex-row">
        <button type="button" class="btn btn-primary" data-nav="review">${icon('review', 14)} 去签核待发布版本 (${awaitingReviewCount})</button>
      </div>
    </div>

    <div class="page-body">
      ${alertBanner({
        tone: 'info',
        title: '镜像导出安全与许可边界（publish_release_image.py + bundle.py）',
        fact: '仅完成 Evalith Fail-Stop 门控、人工签核通过且通过隐私扫描的版本可出现在交付中心。',
        actionText: '针对厂商专有基础镜像（如 SAIL），平台自动强制以 sail-overlay 增量层导出并附带 docker-compose.yaml 部署包。',
      })}

      <div class="grid-cards-auto">
        ${releases.map((rel) => `
          <div class="card-l4 flex-col" style="gap:12px;">
            <div class="flex-between">
              ${statusTag('已验收可拿走', 'success')}
              ${neutralTag(rel.eulaBadge)}
            </div>
            <div>
              <button type="button" class="cell-primary-link font-mono fw-600" style="font-size:15px;" data-open-release="${rel.id}">${escapeHtml(rel.name)}</button>
              <div class="text-xs text-muted" style="margin-top:4px;">${escapeHtml(rel.model)}</div>
            </div>
            <div class="flex-row flex-wrap" style="gap:6px;">
              ${neutralTag(rel.hardware)}
              ${neutralTag(backendLabel(rel.backend))}
              ${neutralTag(rel.size)}
            </div>
            <div class="card-l3 flex-col" style="gap:4px;font-size:12px;">
              <div class="flex-between"><span class="text-subtle">验收报告</span><button type="button" class="btn-link text-xs font-mono" data-open-report="${rel.reportId}">${escapeHtml(rel.reportId)}</button></div>
              <div class="flex-between"><span class="text-subtle">实测吞吐</span><span class="font-mono fw-600" style="color:var(--c-success-ink);">${escapeHtml(rel.tps)}</span></div>
              <div class="flex-between"><span class="text-subtle">隐私扫描</span><span>${escapeHtml(rel.privacyScan)}</span></div>
              <div class="flex-between"><span class="text-subtle">人工签核</span><span>${escapeHtml(rel.approvedBy)} · ${escapeHtml(rel.approvedAt)}</span></div>
            </div>
            <div class="flex-between" style="padding-top:10px;border-top:1px solid var(--c-border-light);">
              <button type="button" class="btn btn-sm" data-copy="docker pull ${escapeHtml(rel.imageUri)}">${icon('copy', 13)} 复制拉取命令</button>
              <div class="flex-row" style="gap:6px;">
                <button type="button" class="btn btn-sm" data-download-release="${rel.id}">${icon('download', 13)} 部署包</button>
                <button type="button" class="btn btn-sm" data-open-release="${rel.id}">详情</button>
              </div>
            </div>
          </div>
        `).join('')}
      </div>
    </div>
  `;
}
