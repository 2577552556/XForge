# XForge

> **引擎验证、人工签核、报告归档与 Agent 自优化交付平台（Web UI Draft）**  
> 基于 **XEngine**（推理与镜像构建）· **Evolith**（实测驱动演化与定向修复）· **Evalith**（独立 HTTP 门控、探针与 `ReceiptV1` 裁判）三大底座构建，全面遵循 **v4.0 企业级 AI 基础设施设计规范**（见 [`docs/design.md`](./docs/design.md)）。

## 核心业务闭环

```text
选择机器/显卡/模型/基础环境
   │
   ▼
① 离线预检 (xengine_worker.capabilities --json)
   ├─ 不支持 → 启动 AI Day-0 Runner 支线把模型跑通
   ▼
② 自动验证 (Evalith: Fail-Stop Gate / Needle / APC / logprob-probe / greedy-probe / Funnel / Endurance)
   ▼
③ 人工测试确认 (Playground 交互试测 + 签核)
   ├─ 发现问题 → 直接输入自然语言反馈（无需手写优化 Prompt）
   │               └─▶ Agent 自动读取历史报告基线 → 生成最小复现探针 → Evolith 补丁演化 & AB/BA 实测 → 回归验证 → 推回人工复测
   ▼
④ 报告持久化归档 (Report Vault / ReceiptV1，自动作为下一轮 Agent 优化基线与约束)
   ▼
⑤ 成品镜像导出 (promote_patch + publish_release_image.py + bundle.py 一键部署包)
```

## 快速预览（零构建依赖）

本草稿界面采用原生 ES Modules + 语义 CSS Token 架构，无需安装 Node.js 或构建工具即可直接运行：

```bash
python3 -m http.server 8765
# 浏览器打开 http://localhost:8765
```

## 目录结构

```text
XForge/
├── index.html                        # 应用入口（56px 顶栏 + 256/48px 侧栏 + 抽屉/弹窗/通知栈）
├── docs/
│   ├── design.md                     # 唯一权威 UI/UX 与组件设计规范（v4.0）
│   ├── frontend-architecture.md      # 前端状态分层、URL 深链、RBAC 与容错规范
│   └── xengine-support-matrix.md     # XEngine 硬件 × 模型 × 精度支持矩阵
└── src/
    ├── styles/
    │   ├── tokens.css                # Light / Dark / Brand 多主题语义令牌（WCAG AA）
    │   ├── layout.css                # 256/48px 侧栏、56px 顶栏、@container 流式网格与抽屉骨架
    │   └── components.css            # v4.0 01–23 基础与扩展控件样式契约
    ├── data/
    │   ├── realData.json             # 由 scripts/build_real_data.py 提取的真实仓库资产（零拟造数据）
    │   └── store.js                  # 真实数据加载与本地人工签核/基线标记存储
    ├── components/
    │   ├── icons.js                  # Lucide 风格线性图标集（13–16px 统一描边）
    │   ├── primitives.js             # StatusTag / Alert / KVGrid / Progress / Charts / CodeBlock
    │   └── overlays.js               # 保活多 Tab Drawer (SM/MD/LG/XL)、Modal、Toast 与新建向导
    ├── pages/
    │   ├── dashboard.js              # 工作台（Bento 态势 + 全生命周期管道 + 趋势图 + 异构算力池）
    │   ├── pipelines.js              # 任务流水线（SeriesFirstView 两层头 + 5 Tab 保活详情抽屉）
    │   ├── review.js                 # 人工验收台（交互试测 Playground + 签核 / 提交问题给 Agent）
    │   ├── agent.js                  # Agent 自优化（历史报告加载 → 最小复现 → 补丁 Diff → AB/BA 实测）
    │   ├── reports.js                # 验证报告库（ReceiptV1 归档、基线开关、双报告横向对比）
    │   ├── releases.js               # 镜像交付中心（隐私扫描、EULA 边界、OCI 坐标与部署包导出）
    │   ├── compute.js                # 算力与矩阵（异构多卡槽热力图 + XEngine 支持矩阵查询）
    │   └── designSystem.js           # v4.0 设计规范实机检验面板
    └── app.js                        # 路由、URL Hash 深链、多主题切换与全局状态协调
```

## 遵循的 v4.0 设计规范要点

- **多主题令牌驱动**：全量 CSS 变量驱动 Light / Dark / 自定义品牌主色，零硬编码裸色，明暗双主题满足 WCAG AA 对比度。
- **冷静高密度骨架**：`256px / 48px` 侧栏 + `56px` 面包屑顶栏（一级页不重复页内 `<h1>`），`SeriesFirstView` 两层一体化头部（`40px` `--c-tabs-bg` 下划线 Tab + `32px` 齐平筛选栏）。
- **四级卡片与六类圆点**：严格区分 L1 托盘 / L2 主面板 / L3 嵌套子卡 / L4 交互卡与 D1–D6 指示灯，数值全量 `font-mono tabular-nums`。
- **白盒三段式排障**：所有异常、预检拒绝与待处理关注均以「现状 → 原因 → 下一步动作」呈现。
