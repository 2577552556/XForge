// Page 6: 镜像交付中心 — Honest Empty Release Registry + Real XEngine Dockerfiles Inventory
import { icon } from '../components/icons.js';
import {
  alertBanner,
  emptyState,
  escapeHtml,
  neutralTag,
  statusTag,
} from '../components/primitives.js';

export function renderReleases(ctx) {
  const dockerfiles = ctx.real.dockerfiles;
  const signedReceipts = ctx.real.receipts.filter((r) => ctx.user.signoffs[r.id]?.status === 'approved');

  return `
    <div class="page-subnav">
      <div class="flex-row flex-wrap">
        <span class="text-sm fw-600">镜像交付中心</span>
        ${statusTag('已推送 OCI 镜像 0 个', 'neutral', false)}
        ${statusTag(`真实 Dockerfile 模板 ${dockerfiles.length}`, 'navy', false)}
      </div>
      <div class="flex-row">
        <button type="button" class="btn btn-primary" data-nav="review">${icon('review', 14)} 前往人工验收台签核</button>
      </div>
    </div>

    <div class="page-body">
      ${alertBanner({
        tone: 'info',
        title: '尚未连接镜像构建与 OCI 仓库后端（不伪造虚假镜像坐标或 Digest）',
        fact: '当前已构建并推送至仓库的成品镜像为 0 个；接入 XEngine/scripts/publish_release_image.py 与私仓后，此处将列出真实带 sha256 校验的镜像资产。',
        actionText: '下方列出 XEngine 仓库中真实存在的 6 份多后端 Dockerfile 构建模板，以及您在本地完成人工签核的 Receipt 清单。',
      })}

      <div class="card-l2">
        <div class="card-header">
          <div>
            <h2 class="card-title">已发布 OCI 镜像清单（0）</h2>
            <p class="card-subtitle">仅当后端完成隐私扫描、许可边界校验并成功推送后显示</p>
          </div>
        </div>
        ${emptyState({
          title: '尚无已发布的成品镜像',
          description: signedReceipts.length
            ? `您当前已在本地签核通过 ${signedReceipts.length} 份真实报告，待接入后端构建服务后即可触发 publish_release_image.py 产出真实镜像。`
            : '请先在「人工验收台」完成版本签核，待后端构建流水线接入后即可在此导出真实镜像与部署包。',
        })}
      </div>

      <div class="card-l2">
        <div class="card-header">
          <div>
            <h2 class="card-title">XEngine 真实后端构建模板（来源：XEngine/deploy/docker/）</h2>
            <p class="card-subtitle">直接扫描自 XEngine 仓库，用于后续自动化镜像构建</p>
          </div>
        </div>
        <div class="table-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th>Dockerfile</th>
                <th>目标后端</th>
                <th>基础镜像声明 (首条 FROM)</th>
                <th class="col-num">文件行数</th>
                <th class="col-actions">标准构建命令</th>
              </tr>
            </thead>
            <tbody>
              ${dockerfiles.map((df) => {
                const buildCmd = `python3 XEngine/scripts/publish_release_image.py --backend ${df.backend}`;
                return `
                  <tr>
                    <td>
                      <div class="font-mono fw-500">${escapeHtml(df.name)}</div>
                      <div class="cell-sub font-mono">${escapeHtml(df.path)}</div>
                    </td>
                    <td>${neutralTag(df.backend)}</td>
                    <td class="font-mono text-xs text-muted">${escapeHtml(df.baseFrom || '—')}</td>
                    <td class="col-num">${df.lineCount}</td>
                    <td class="col-actions">
                      <button type="button" class="btn btn-sm" data-copy="${escapeHtml(buildCmd)}">${icon('copy', 13)} 复制构建命令</button>
                    </td>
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
