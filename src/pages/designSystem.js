// Page 8: v4.0 设计规范检验页 (Live Interactive Verification of docs/design.md v4.0)
import { icon } from '../components/icons.js';
import { alertBanner, neutralTag, statusTag } from '../components/primitives.js';

export function renderDesignSystem(ctx) {
  const theme = ctx.ui.theme;
  const brand = ctx.ui.brand;

  const swatches = [
    { name: 'Primary', token: '--c-primary', desc: '主操作 / 选中态' },
    { name: 'Success', token: '--c-success', desc: '门控通过 / 已签核' },
    { name: 'Warning', token: '--c-warning', desc: '待人工确认 / 高水位' },
    { name: 'Destructive', token: '--c-error', desc: 'Fail-Stop / 危险操作' },
    { name: 'Auxiliary', token: '--c-auxiliary', desc: 'Agent 自优化状态' },
    { name: 'Info', token: '--c-info', desc: '执行中 / 同步提示' },
  ];

  return `
    <div class="page-subnav">
      <div class="flex-row flex-wrap">
        <span class="text-sm fw-600">XForge 视觉与组件规范（继承 XInfer Design System v4.0）</span>
        ${neutralTag(`当前主题：${theme === 'dark' ? 'Dark' : 'Light'}`)}
      </div>
      <div class="flex-row">
        <button type="button" class="btn btn-sm ${brand === 'default' ? 'btn-primary' : ''}" data-set-brand="default">默认企业蓝</button>
        <button type="button" class="btn btn-sm ${brand === 'teal' ? 'btn-primary' : ''}" data-set-brand="teal">OEM 青绿</button>
        <button type="button" class="btn btn-sm ${brand === 'indigo' ? 'btn-primary' : ''}" data-set-brand="indigo">OEM 靛蓝</button>
        <button type="button" class="btn btn-sm" data-toggle-theme="1">${icon(theme === 'dark' ? 'sun' : 'moon', 13)} 切换明暗</button>
      </div>
    </div>

    <div class="page-body">
      <div class="card-l1">
        <div class="text-sm fw-600">L1 区块托盘 + 语义色板（零硬编码裸色，明暗双主题 WCAG AA ≥ 4.5:1）</div>
        <div class="grid-kpi-4" style="grid-template-columns:repeat(auto-fit,minmax(170px,1fr));">
          ${swatches.map((s) => `
            <div class="card-l2-padded flex-row" style="padding:12px;">
              <span style="width:28px;height:28px;border-radius:var(--r-md);background:var(${s.token});flex-shrink:0;"></span>
              <div>
                <div class="text-sm fw-600">${s.name}</div>
                <div class="text-xs text-subtle font-mono">${s.token}</div>
              </div>
            </div>
          `).join('')}
        </div>
      </div>

      <div class="grid-bento-12">
        <div class="span-6 card-l2-padded flex-col" style="gap:14px;">
          <div class="card-title">01 按钮阶梯 &amp; 08 语义标签（4px 圆角 + D1 6px 状态点）</div>
          <div class="flex-row flex-wrap">
            <button type="button" class="btn btn-lg btn-primary">40px 表单主按钮</button>
            <button type="button" class="btn btn-primary">32px 页级主按钮</button>
            <button type="button" class="btn">32px 线框次按钮</button>
            <button type="button" class="btn btn-sm">28px 表格行操作</button>
            <button type="button" class="btn btn-danger">实心危险按钮</button>
          </div>
          <div class="flex-row flex-wrap">
            ${statusTag('已验收可导出', 'success')}
            ${statusTag('待人工确认', 'warning')}
            ${statusTag('Fail-Stop 阻断', 'error')}
            ${statusTag('Agent 自优化中', 'auxiliary')}
            ${statusTag('Evalith 验证中', 'info')}
            ${neutralTag('NVIDIA SM120')}
          </div>
        </div>

        <div class="span-6 card-l2-padded flex-col" style="gap:14px;">
          <div class="card-title">D1–D6 状态圆点原子 &amp; 三段式异常排障规范</div>
          <div class="flex-row flex-wrap" style="gap:16px;font-size:12px;">
            <span class="flex-row"><span class="dot-d1 dot-success"></span> D1 徽标内点 (6px)</span>
            <span class="flex-row"><span class="dot-d2 dot-success"></span> D2 独立状态点 (8px)</span>
            <span class="flex-row"><span class="dot-d3 is-primary"></span> D3 实时心跳点 (8+14px)</span>
            <span class="flex-row">
              <span class="dot-d6-row"><span class="dot-d6 ready"></span><span class="dot-d6 ready"></span><span class="dot-d6 busy"></span><span class="dot-d6"></span></span>
              D6 覆盖点阵
            </span>
          </div>
          ${alertBanner({
            tone: 'warning',
            title: '三段式异常模板示例（现状 → 原因 → 下一步动作）',
            fact: 'gpu-sm120-6000d-01 显存不足，当前空闲 0/8 卡。',
            cause: '正在执行 DeepSeek-V4.1 3 轮冷容器 AB/BA 独占验证。',
            actionText: '等待当前轮次释放或改选空闲的 gpu-sm120-5090-01。',
          })}
        </div>
      </div>
    </div>
  `;
}
