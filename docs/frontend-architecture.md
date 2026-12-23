# 前端工程与运行时架构规范（Frontend Architecture Conventions）

> **层**：L4（`.agents/knowledge/conventions/`）。与仓库根 [`design.md`](../../../design.md)（v3.1，视觉与交互唯一权威）配套使用，补齐前端状态分层、URL 深链、RBAC/多站点降级、分级容错、性能预算与共享组件台账六大工程设计标准。

---

## 1. 状态分层与数据流架构

前端状态严禁混放（例如把筛选条件只放内存导致刷新丢失，或把轮询数据塞进全局上下文导致整树重渲染），统一按以下 5 层归口：

| 状态层 | 承载机制 | 适用范围 | 硬约束 |
|---|---|---|---|
| **1. URL Query / Route Params** | `@umijs/max` `history` / `useSearchParams` / `useParams` | 一级 Tab、时间窗（`from`/`to`）、分页与排序、核心筛选条件、深链抽屉定位（`drawer`/`drawerTab`） | 保证刷新不丢、可复制 URL 还原排障现场；无效参数自动规范化回退 |
| **2. 服务端数据与轮询层** | `ahooks` `useRequest` + `@/hooks/useAutoCancelRequest` + `@/hooks/usePageVisible` | 列表查询、详情数据、状态轮询、下拉枚举 | 切后台标签页自动暂停轮询（`usePageVisible`）；`success: false` 或网络异常时自动取消后续轮询（`useAutoCancelRequest`）；轮询刷新**严禁重置**用户已打开的弹窗/抽屉表单值 |
| **3. 实时流（SSE / Stream）** | `EventSource` / `fetch` ReadableStream + `@/hooks/useScrollBottomDetection` | 运行日志、容器拉取流、试验场流式生成、实时卡指标 | 组件卸载必 `abort()` / `close()`；按 `50–100ms` 节流批渲染；非底部时暂停自动滚底 |
| **4. 全局客户端状态** | Umi `initialState` / `localStorage` / 轻量 Store（如 `designStore.ts`） | 登录态与权限、当前主题（`light`/`dark`/OEM）、五语种、侧栏折叠态、当前 Region 站点、页面方案变体 | 严禁在全局 Store 缓存大体积业务列表；切换账号或 Region 时须清理关联业务缓存 |
| **5. 局部交互与表单态** | React `useState` / AntD `Form` | 表单草稿、勾选行、临时搜索词（需防抖）、抽屉内局部筛选 | 搜索输入必加 `250–300ms` 防抖；保存表单严禁静默清空未挂载 Tab 的字段 |

---

## 2. URL 深链（Deep Link）与跨页上下文协议

凡涉及跨页跳转（如「引擎仓库 → 去部署」「监控 → Trace 详情」「工作台 → 异常实例」）或可分享的筛选视图，统一遵循以下 Query 参数命名规范，确保目标页真实解析并预填：

| 类别 | 推荐参数名 | 示例与约定 |
|---|---|---|
| **一级页内视图** | 路由段 `:tab` 或 `?tab=` | `/models/engines/images`、`?tab=registry`（参考引擎仓库 `ENGINE_TABS` 校验与自动 `history.replace`） |
| **时间窗** | `?from=&to=` 或 `?range=` | 毫秒时间戳或预设枚举（`15m`/`1h`/`6h`/`24h`/`7d`），监控多页共享同一口径 |
| **检索与筛选** | `?q=`、`?status=`、`?node=`、`?engine=`、`?model_type=` | 仅写入非默认激活项；点击「清除筛选」时同步清理 URL Query |
| **抽屉定位** | `?drawer=<id>&drawerTab=<tab>` | 支持直达某实体详情抽屉及指定 Tab，关闭抽屉时移除对应参数 |
| **带参创建预填** | `?model_engine=&engine=&image=&model_type=` | 参考 `VersionRowActions` 跳转 `/models/instances/deploy`，目标表单解析后自动回填且不触发重复校验报错 |
| **单次请求排障** | `?request_id=` / `?trace_id=` | 对话监控、实例日志与 Trace 详情统一识别，支持全站跨实例直达 |

---

## 3. RBAC、多站点（Region）与特性开关的 UI 降级契约

### 3.1 权限控制边界（对齐 `ROUTER_ACCESS_MAP`）

> 现行路由权限已从废弃的 `src/access.ts` 迁至 `@/constants/index` 的 `ROUTER_ACCESS_MAP` 与 `app.tsx` `getInitialState`。

- **菜单与路由级**：无页面访问权限时，侧栏**隐藏**该菜单项；若用户通过收藏夹或手动输入 URL 直达，则渲染全站统一的 `<PermissionDenied />`（说明缺少的角色/权限 + 返回工作台按钮），禁止白屏或反复跳登录页死循环。
- **页面内操作级**：
  - **破坏性/管理类按钮**（如删除、修改系统配置、停用节点）：若用户有该页只读权但无操作权，统一采用**置灰禁用（`disabled`）+ `Tooltip` 说明所需权限**，让用户清楚能力存在及原因，而非神秘消失。
  - **纯个人不相关的管理入口**（如普通用户视角下的系统级「用户管理」快捷跳转）：直接隐藏，减少界面噪音。
- **特性开关（Feature Flag）**：未启用的实验能力或环境不支持的模块（如非 K8s 运行时的 K8s 专属项，见 `useK8sRuntime`）在入口层即收敛隐藏，不暴露必报错的死按钮。

### 3.2 会话失效与许可证异常（对齐 `requestErrorConfig.ts`）

- **401 未认证 / Token 过期**：
  - 若当前位于只读页，跳转登录页并携带 `?redirect=<encodedPath>`，登录后回到原页。
  - 若当前处于**长表单编辑/部署配置中**（存在未保存草稿），优先弹出**轻量重新登录模态框**（或提示草稿已暂存 `sessionStorage`），严禁直接强制刷新页面清空用户已填参数。
- **521 / 522 / 523 许可证异常**：保持现有拦截器约定，通过 `eventBus.emit('showModal', { visible: true, modalName: 'licenseModal' })` 统一拉起 `<LicenseModal />`。

### 3.3 多站点（Region）切换一致性

- 通过 `RegionSwitcher` 切换目标站点时，必须：
  1. 取消当前页面所有在途请求与 SSE 连接；
  2. 清空跨站点不可复用的客户端列表/详情缓存；
  3. 若当前停留在站点专属实体的二级详情页（如某站点单实例详情 `/models/instances/:id`），自动回退至该模块的列表页，避免新站点报 404。

---

## 4. 分级容错与弱网韧性设计

1. **组件级 ErrorBoundary（禁止单卡崩全页）**：
   - 工作台 Bento 卡片、监控独立图表、Markdown/JSON 渲染区、YAML 编辑器必须包裹局部 `ErrorBoundary`，单块渲染异常时仅在该卡片内展示紧凑 `<ErrorState />` 与「重试」按钮，不影响页面其余区块与导航操作。
2. **错误通道统一（Theme-Safe）**：
   - 业务接口 `success: false` 或 HTTP 4xx/5xx 错误统一通过 `App.useApp()` 提供的 `message` / `notification` 与 `@/utils/formatApiError`（`stringifyDetail` / `humanizeEngineImageError`）转为三段式可读文案；**逐步替换** `requestErrorConfig.ts` 中的静态 `notification.error`，避免暗色主题下弹出白底通知框。
   - 同一时间窗口（`3s` 内）相同错误码或相同接口的并发失败自动去重合并，严禁页面初始化并发 5 个接口时连续弹出 5 条相同报错。
3. **SSE 与轮询断线恢复**：
   - SSE 断连后采用**指数退避重连**（`1s → 2s → 4s → 8s → 最大 30s`），重连超过 3 次仍失败时在页顶展示 L3 态势横幅（说明断连现状 + 「立即重连」按钮），不再静默停在旧数据上。
   - 后端升级/维护返回 `502`/`503` 时展示统一维护态提示与自动恢复探测。

---

## 5. 性能预算与大屏长挂治理

| 维度 | 基线指标 / 阈值 | 实现手段 |
|---|---|---|
| **重依赖隔离** | Monaco Editor、ECharts/Recharts、Swagger UI、Syntax Highlighter 不打入首屏主包 | 路由级与抽屉级 `React.lazy` / 动态 `import()` 按需加载，配合 `<SectionLoading />` |
| **大列表与日志渲染** | 单页渲染超过 `200` 条表格行或 `500` 行实时日志时启用虚拟化 | 表格优先走服务端分页（`asServerPageRows`）；长日志流、节点大矩阵使用仓库已内置的 `react-window` 虚拟滚动 |
| **高频页面 24h 挂屏** | 监控大屏与日志页长挂不发生内存持续攀升或掉帧 | 日志缓冲区设硬上限（如保留最近 `5,000` 行环形裁剪）；图表点位超 `500` 点降采样；组件卸载必清理 `setInterval` / `EventSource` / `ResizeObserver` / `eventBus` 监听 |
| **搜索与筛选交互** | 击键不触发同步全表重算或连续发包 | 远程搜索 `300ms` 防抖 + `AbortController` 取消过期请求；本地筛选依赖 `useMemo` |

---

## 6. 共享组件生命周期台账（Component Inventory）

基于 `frontend/src/components/index.ts` 与引擎仓库基准（`SeriesFirstView`）盘点当前共享组件，新开发与重构页面**必须优先复用推荐底座**，禁止再新增同义重复组件：

| 类别 | v3.1 唯一推荐底座 | 存量兼容 / 待收敛组件 | 收敛与使用规则 |
|---|---|---|---|
| **页面骨架** | `PageContainer` + `PillTabs` | — | 一级页用 `subNav` 承接 `PillTabs` 与页级主操作；禁用重复页内 `<h1>` |
| **筛选与 Chips** | `FilterBar` + `ActiveFilterChips` | 各页手写筛选条 | Layer 2 统一 `size="small"`（`28px`）；激活筛选统一展示可单删/全清的 Chips 条 |
| **图标** | `lucide-react` | `IconFont`、`Icons/`、`@ant-design/icons` | 新代码一律用 `lucide-react`（13–16px）；`IconFont` 仅存量兼容，禁止新增图标字形 |
| **状态徽标** | `StatusTag`（语义 Badge 风格） | `DeviceStatus` | 状态词一律带语义底色+边框+状态点；`DeviceStatus` 逐步统一视觉 token |
| **空态 / 错态 / 加载** | `EmptyState`、`ErrorState`、`PageSkeleton`、`SectionLoading` | `DataEmpty`、`Loading` | **禁止新代码引入 `DataEmpty` 与 `Loading`**，统一迁移至 `EmptyState` 与 `PageSkeleton`/`SectionLoading` |
| **权限拦截** | `PermissionDenied` | — | 路由无权直达统一渲染此组件，附带缺失权限说明与返回入口 |
| **行操作与确认** | 各模块唯一共用 `*RowActions`（参考 `VersionRowActions`）+ `App.useApp().modal` | `ActionWithPopover`、`ActionWithTips` | 破坏性操作前须查询下游引用并内嵌 `<Alert type="warning">`；多方案变体必须共用同一 `*RowActions` |
| **表单与输入** | `InputNumberWithSlider`、`RadioButtonGroup` | — | `Form.Item` 直接包裹 `Switch`/`Checkbox`；配合实时行内校验与 Dirty Guard |
| **硬件/算力专用** | `GpuTable`、`WaveProgressBar`、`DotPulse`、`LogText` | — | 统一消费 `variables.less` 语义变量，全面使用 `font-mono tabular-nums` |
| **内容渲染** | `ReactMarkdown` | — | 约束最大阅读宽度 `840–1040px`，代码块走主题变量不写死白底 |
