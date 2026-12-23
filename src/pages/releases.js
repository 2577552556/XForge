// 镜像与部署模板中心 — Honest Empty OCI Releases + Real XEngine Dockerfiles
import { icon } from '../components/icons.js';
import {
  alertBanner,
  emptyState,
  escapeHtml,
  neutralTag,
  statusTag,
} from '../components/primitives.js';

export function renderReleases(ctx) {
  const dockerfiles = ctx.data.dockerfiles;
  const signedCount = ctx.data.receipts.filter((r) => r.signoff?.status === 'approved').length;

  return `
    <div class="page-subnav">
      <div class="flex-row flex-wrap">
        <span class="text-sm fw-600">镜像交付中心（第二阶段接入构建流水线）</span>
        ${statusTag('已发布镜像 0', 'neutral', false)}
        ${statusTag(`已签核报告 ${signedCount}`, signedCount ? 'success' : 'neutral', false)}
      </div>
      <div class="flex-row">
        <button type="button" class="btn btn-primary" data-nav="review">${icon('review', 14)} 去人工验收台签核</button>
      </div>
    </div>

    <div class="page-body">
      ${alertBanner({
        tone: 'info',
        title: '第二阶段将对接 publish_release_image.py 与 bundle.py',
        fact: '当前未推送任何正式 OCI 镜像，页面不伪造镜像 Digest 或下载链接；下方展示 XEngine 仓库真实存在的 6 份后端构建模板。',
      })}

      <div class="card-l2">
        <div class="card-header"><h2 class="card-title">已发布成品镜像（0）</h2></div>
        ${emptyState({
          title: '尚无已构建发布的成品镜像',
          description: '完成第二阶段任务编排与仓库构建对接后，通过人工签核的候选版本可在此一键构建并导出 OCI 坐标与 docker-compose 部署包。',
        })}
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
