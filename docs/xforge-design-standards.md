# XForge 功能设计标准与前端设计标准（v1.0 正式版 · 活文档）

> **权威声明（Single Source of Truth & Supersede Clause）**
> 本标准是 **XForge（异构大模型推理引擎自优化、真机评测裁判、人工签核与离线成品交付平台）** 功能设计、领域实体生命周期、前端交互架构与视觉实现的**最高唯一权威规范**。
> - 仓库内原 [`docs/design.md`](./design.md)（源自通用推理运维平台 XInfer v4.0）与 [`docs/frontend-architecture.md`](./frontend-architecture.md) 降级为底层视觉原子参考；**凡旧文档与本标准存在冲突之处（如 `<select>` 下拉框、抽屉承载表单、React/Umi/AntD/五语种门禁等），一律以本标准第四部分《与仓库旧规范（源自 XInfer）的权威覆盖与裁剪矩阵》及正文条款为准**。
> - 本标准经 **主架构师 × `Standards Co-Designer`（设计共创挑战官）× `Goal & Style Guardian`（项目目标与设计风格独立督导官）** 多轮交叉研讨与合规终审定稿，随平台演进持续迭代维护。

---

## 第一部分：XForge 功能设计标准（Functional Design Standards）

### F1. 平台定位、北极星边界与「工程实现优先」准则
1. **唯一核心用户与北极星目标**：XForge 专为**推理引擎研发与性能优化工程师**打造，围绕 **XEngine（推理与镜像构建）· Evolith（实测驱动代码演化）· Evalith（独立 HTTP 门控与 `ReceiptV1` 裁判）· 可插拔 Coding Agent（OpenCode CLI / 内置 Python Runtime）** 四大底座构建。唯一核心目标是**在异构算力硬件上把模型跑通、跑快、严格验证位精确/无损，并安全离线交付**。
2. **明确排除的非目标（Scope Guardrails）**：
   - **不做**面向终端租户的云推理 SaaS 门户（不引入计费账单、多站点 Region 控制台、商业 License 拦截弹窗）；
   - **不做**重展示轻实现的汇报型 BI 大屏（严禁 3D 硬件拓扑、装饰性渐变插画、占半屏的静态角色说明卡）；
   - **不做**跳过真机门控与人工签核的“一键黑盒自动优化发版”，也不做拖拽式低代码节点连线画布。
3. **主干工程闭环唯一性**：全站功能严格服务于同一条确定性研发闭环：
   `Stage 0 五维离线资产与算力就绪体检 → 建立优化项目（锁定机器/权重/部署约束/Roofline 极限）→ 开启迭代轮次（提出工程假设）→ 执行任务 & Agent 增量编码调优 → L0–L3 阶梯真机自检 → L4 Evalith 独立裁判签发 ReceiptV1 → 人工验收台真机试测与签核（通过则自动释卡；未达标则退回建档问题知识库或沉淀无效方案回滚记录，驱动第 N+1 轮迭代）→ Fail-Closed 成品镜像 / Git 演化包交付`。
4. **工程实现优先于数据展示（Implementation First）**：当同一页面存在多维信息时，**多轮迭代与实现记录、1:N 关联执行任务、实时 Agent 代码工作台、阶梯真机门控与排障操作**永远占据首屏第一顺位与默认激活 Tab；理论物理极限曲线与宏观演进图表作为辅助参考置于次级 Tab，绝不喧宾夺主。

---

### F2. 全量 20 核心业务实体归属拓扑与「四分类 CRUD 及引用保护」标准
1. **单向归属真源与 1:N 聚合契约**：
   - 核心执行域严格遵循单向归属树（以子表外键为唯一真源）：
     `OptimizationCampaign (1) → CampaignRound (N) → PipelineTask (N) → AgentRun (N) → AgentEvent (N)`。
   - 单个迭代轮次原生支持 1:N 聚合多次执行任务（预检、Agent 修复、快检、正式回归验收），并在轮次行内直接展示全部执行任务胶囊与 `+ 新执行` 入口；同时兼容不挂载项目的独立单次诊断任务（`campaign_id = ''`, `round_id = ''`）。
   - 优化项目内嵌的「外部对标测试报告（`competitor_baselines_json`）」子集合须同样提供完整的**新增、查看、编辑、二次确认删除**闭环。
2. **20 核心业务实体（21 张 SQLite 表）四分类 CRUD 与 `HTTP 409` 引用保护矩阵**：
   > 严禁机械套用一刀切 CRUD 导致篡改审计证据或触发未捕获的 `sqlite3.IntegrityError`（HTTP 500）。全量 21 张表（20 张业务表 + 系统元信息表 `app_meta`）严格按以下四类契约实现：

| 实体分类 | 覆盖表（20 业务表 + `app_meta`） | Create（增） | Read / Filter（查） | Update（改）精确边界 | Delete（删）与前置 `409` 拦截 / 级联契约 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Ⅰ. 资产与工程配置型**<br>*(标准全量 CRUD，11 表)* | `machines`、`model_weights`、`component_versions`、`base_images`、`offline_envs`、`ai_providers`、`ai_models`、`optimization_campaigns`、`campaign_rounds`、`custom_evalith_suites`、`issues` | 全宽独立子界面创建 + 目录扫描/在线探测批量导入 | 列表检索 + 状态/后端胶囊过滤 + 只读详情抽屉 | **人工编辑与系统探测双通道分离**：<br>① 人工元信息编辑走全宽子界面**安全局部更新**（未露出字段如 `slo_*`、`offload_config_json` 必须原样保留，严禁静默覆盖为 `null`）；<br>② 连通/架构/SHA 核验走独立 `POST .../probe\|inspect\|verify\|test` 端点，仅更新探测状态列。 | **强制应用层前置引用探查（严禁裸抛 SQLite 500）**：<br>• 删 `machine` 前必查 `weights / campaigns / tasks / sandboxes / releases`；<br>• 删 `weight / base_image / component_version / offline_env` 前必查关联 `campaigns` 及活跃 `tasks / sandboxes`；存在引用一律返回 **`HTTP 409 Conflict`** 并按三段式列出具体占用清单；<br>• 删 `ai_provider` 前在确认框明示级联删除下属 `ai_models` 及解绑的角色槽位；<br>• 删 `campaign / round`：拦截活跃任务与占卡沙箱，单事务级联清理下属 `pipeline_tasks → agent_runs → agent_events`，**保留已生成 `receipts / issues`（仅置空外键解绑）**；<br>• **物理磁盘安全**：删 `weight / base_image` 仅解除平台登记，绝不删除宿主机物理权重或容器镜像；仅平台托管目录（`artifacts/`）同步清理上传归档包。 |
| **Ⅱ. 有状态容器与异步作业型**<br>*(状态机驱动，5 表)* | `sandboxes`、`pipeline_tasks`、`day0_runs`（泛化为 `agent_runs`）、`releases`、`evolution_exports` | 创建即入队、拉起沙箱或执行 Dry-Run | 实时状态流 + 工作台时间轴/构建日志 | **锁定运行时物理锚点**（已启动任务/沙箱的机器、权重、卡槽禁改）；`Update` 严格定义为**显式状态机跃迁**：<br>• `sandbox`：`health` / `extend_ttl` / `stop`（释卡）；<br>• `task`：`cancel`（必联动释卡）/ `retry`（克隆参数新建）；<br>• `agent_run`：`pause` / `steer` / `resume`（仅热改思考强度、上下文预算、步数阈值与追加指令）/ `cancel` / `promote`；<br>• `release`：`dry_run` → `publish`。 | • `queued / starting / running / building` 态**默认硬拦截直接删除**（须先 `cancel / stop`；受管沙箱支持在确认框显式执行「停止容器释放 GPU 并删除记录」）；<br>• 删 `task` 单事务级联清理下属 `agent_runs + agent_events`，并自动重算回退所属 `round` 的最新任务引用与状态。 |
| **Ⅲ. 不可变评测收据 + 可变治理外壳型**<br>*(防篡改审计实体，1 表)* | `receipts` | Evalith 真机运行自动签发，或校验导入合法 `ReceiptV1 JSON`（标记 `imported`） | 状态/Schema 胶囊过滤 + 双报告并排对比 + 原件下载 | **实测事实列永久只读锁死**：`raw_receipt_json`、`gates_passed`、`gate_cases`、各场景 `ttft/tpot/tps` 及实测指纹（`engine/version/model/hardware/tp_size`）**严禁任何接口篡改**！<br>**仅开放治理外壳更新**：`signoff_status/reviewer/note`、`is_agent_baseline`、`phase_tag`、`campaign_id/round_id` 归属绑定，且 DB 列与序列化视图必须 100% 一致。 | • **硬拦截**：凡已被 `releases` 或正式 `evolution_exports` 引用的 `receipt`，拒绝删除并返回 `409`（指明关联交付 Tag）；<br>• 未被交付引用的报告支持单删与批删（**批删必须先一次性完成整批前置引用核查，严禁删一半报错**），删除时单事务清理 `campaigns / rounds / tasks` 上的关联指针。 |
| **Ⅳ. 审计事件流与系统固定槽位型**<br>*(Append-Only / 可重置，3 表 + `app_meta`)* | `agent_events`、`agent_role_bindings`、`prompt_templates`（及内部 `app_meta`） | `agent_events` 仅由运行时追加写入；角色槽位与提示词模板系统幂等初始化 | 事件流按类别胶囊过滤；角色与提示词配置实时读取 | • `agent_events`：**纯只读（Immutable Append-Only）**；<br>• `agent_role_bindings` 与 `prompt_templates`：支持完整编辑保存及一键**「恢复内置默认（Reset to Default）」**。 | • `agent_events`：禁止单条删除，仅随父 `agent_run / task` 事务级联清理；<br>• `agent_role_bindings` / `prompt_templates`：**禁止删除核心槽位**，以“解绑模型 / 恢复默认模板”替代。 |

---

### F3. 可插拔 Tool-Use Agent 运行时、全周期演化与负样本记忆标准
1. **真实 Tool-Use 铁律（严禁回退单发 Prompt 胶水层）**：
   - 一切引擎架构适配、配置/缓存调优、算子修改与故障复现，**必须运行在具备真实文件探查、增量 Patch 编辑、容器内命令执行与阶梯门控工具闭环的 Tool-Use Agent Runtime 上**，严禁回退到“无状态单发 HTTP Prompt + 正则切块全量覆盖落盘”的黑盒模式。
2. **控制面集中托管、算力机零安装**：
   - 支持双执行引擎一键切换：**`OpenCode CLI`（默认主引擎）** + **`内置纯 Python Tool-Use Runtime`（零外部二进制依赖兜底）**。
   - 执行引擎统一驻留控制面，经由**纯 Python 标准库零依赖 stdio MCP 工具桥 + SSH + 容器运行时**远程操作任意架构目标算力机（`x86_64` / `ARM64` 昇腾 / 海光 DCU），实现目标算力机 **0 安装、断网可用**。
3. **无硬上限强杀 + 秒级原子暂停 / 热改参原地续跑**：
   - 默认无迭代步数硬上限（`max_steps = 0`）；若工程师显式设定步数阈值，到达时自动转入安全 `paused` 检查点态，严禁直接强杀丢弃成果。
   - 运行中支持任意时刻秒级暂停（`POST .../pause`），原子持久化完整会话状态（`messages_json` / `opencode_session_id` / `toolbox_state_json` / `current_step` / `total_tokens_est`，严格保护 `assistant(tool_calls) → tool` 协议边界）；支持注入新指令并热切换思考强度（`auto / low / medium / high / max`）与最高上下文（`128K / 200K / 256K / 1M`，水位达 `85%` 自动分级折叠早期工具长输出并推送压缩事件）后原地 `resume`，无缝接续同一条 SSE 时间轴。
4. **Day-0 → L1–L4 全周期 `AgentRun` 泛化与「负样本记忆（Dead-End Memory）」闭环**：
   - 统一 `AgentRun` 运行时模型支持全生命周期角色：
     - `day0_runner`（Day-0 新模型架构适配与 `StepRunner` 跑通：`L0→L2` 对齐后一键立基线）；
     - `evolith_proposer`（`L1` 引擎参数、`L2` 多级缓存、`L3` CUDA/Triton/AscendC 算子与运行时、`L4` 无损压缩/投机解码演化：自动注入项目 `Roofline` 三道墙瓶颈、基线 `Receipt` 与本轮 `hypothesis`）；
     - `evalith_triage`（验收退回与问题单最小复现探针生成：支持将复现探针沉淀入项目自定义评测套件门控）。
   - **负样本强制注入机制**：开启第 `N+1` 轮 `AgentRun` 时，自动提取该项目前序轮次中所有**「无效方案与回滚记录（`reverted_dead_end` + `dead_end_reason`）」**及关联未解决 **`Issues`**，作为结构化负样本硬约束注入系统提示词，防止多轮迭代重复踏入同一劣化路径。
   - **隔离工作区与核心写保护**：Agent 仅可在任务专属隔离工作目录/演化分支内增量修改受控源码，引擎核心入口与 Evalith 裁判脚本实施硬写保护。

---

### F4. 真机分层验证、本地真源、三级卡槽锁与 Fail-Closed 交付标准
1. **零拟造数据与本地代码自省唯一真源（Zero-Mock & Local-First Code Truth）**：
   - 前后端严禁伪造任何评测数值、硬件遥测、AI 输出或构建摘要；未采集时如实返回空态与 `—`。
   - 硬件支持矩阵（`supportMatrix`）、Dockerfile 目录、`Evolith Profiles` 与 `Evalith 内置套件` **必须从本地实际检出的组件代码树或已导入的离线源码归档包动态 AST/目录自省提取**，严禁读取过期静态快照充数；未导入组件时诚实返回 `not_found`，并提供 `<data>/builtin/` 内置离线基准包一键载入。
2. **分层渐进真机门控（L0 → L4）与裁判不可篡改铁律**：
   - 严格按 `L0 语法与能力注册` → `L1 容器内权重与 Runner 实例化` → `L2 单步前向/greedy logits 对齐` → `L3 受管沙箱 /ready 健康就绪` → `L4 Evalith 独立门控（logprob-probe / greedy-probe / Needle / APC / 并发漏斗压测）` 逐级递进，并封装为 Agent 可自主调用的标准命令行自检工具。
   - **防改考卷保护**：Evalith 内置评测套件强制只读，用户仅可通过“派生副本”创建自定义评测套件（`custom_evalith_suites`）。
   - **原件保真回归**：每份 `ReceiptV1` 必须完整持久化原始不可变 `raw_receipt_json`，确保后续轮次 `evalith run --incumbent` 100% 同口径反序列化回归对比。
3. **算力机禁碰红线、宿主机两级防超载护栏、三级卡槽锁与重启自愈**：
   - **禁碰节点硬阻断**：`machines.auth_status = 'forbidden'` 的算力机在后端硬拦截一切 SSH 探测、文件下发与容器调度。
   - **外置分层 KV Cache 两级防超载护栏**：对比宿主机实时探测余量执行分级保护：
     - *软预警（Warning）*：外置 DRAM 缓存配额 `> 当前可用内存 (MemAvailable) × 70%`，或磁盘缓存配额 `> 目标挂载点剩余可用空间 × 85%`；
     - *硬阻断（Hard Block `HTTP 400/409`）*：外置 DRAM 缓存配额 `> max(0, 当前可用内存 - 16 GiB 系统保底)`，或目标挂载点预计总磁盘使用率 `> 85%`（或配额 `> 剩余可用空间 × 95%`），严防宿主机 OOM 或打满客户磁盘。
   - **受管沙箱回环绑定、签核默认释卡与 TTL 回收**：沙箱容器仅监听目标机 `127.0.0.1:<port>`（由控制面经 SSH 隧道代理人工试测，禁裸露公网端口），强制配 `expires_at` 超时自动回收；人工验收台**「签核通过」与「退回建档」默认均自动停止关联受管沙箱释卡**（退回区仅提供显式可选勾选“保留沙箱 30 分钟供复现排障”），防止退回后占卡死锁下一轮。
   - **三级 GPU/NPU 卡槽冲突锁（显式同源复用豁免）**：
     - `L1 平台事务逻辑锁`：发起占卡沙箱或非纯预检任务时，在 SQLite `BEGIN IMMEDIATE` 事务内校验同 `machine_id` 下活跃 `sandboxes (starting/running)` 与活跃占卡 `pipeline_tasks (queued/running)` 的 `gpu_indices` 交集（**若任务显式指定绑定复用已就绪的目标受管沙箱 `sandbox_id` 执行快检或回归验证，则识别为合法同源复用予以放行**）；存在冲突一律返回 **`HTTP 409 Conflict`** 并按三段式输出排障指引（若占卡者为无活跃任务绑定的待机沙箱，直接提供「停止该待机沙箱并继续启动」一键动作）；
     - `L2 宿主机物理显存预检锁`：`docker run` 拉起前实时执行秒级 `nvidia-smi / npu-smi / hy-smi` 探针，若非复用模式下目标卡已被宿主机外部进程占用 `≥ 4096 MiB` 或剩余显存不足权重估算体积，立即阻断并报告外部进程详情；
     - `L3 异常/取消全路径释卡与控制面重启自愈（Startup Reconciliation）`：任务失败、超时或取消（`cancel`）时必须在 `finally` 路径自动停止本次拉起的临时沙箱；**后端进程启动（`startup`）时自动执行孤儿作业自愈**——将中断前已保存检查点的 `agent_runs` 优雅置为 `paused`（可一键续跑），无检查点的中断作业（`agent_runs / pipeline_tasks / releases`）收敛为 `failed`（注明服务重启中断）并清理未就绪临时容器，确保重启后 `0` 僵尸卡槽锁。
4. **Fail-Closed 双出口交付、隐私零后门与工作区调试补丁隔离**：
   - **镜像交付中心（`#releases`）双出口 100% Fail-Closed**：
     1. **成品 OCI 镜像交付**：强绑 `gates_passed = true` 且人工签核 `signoff_status = 'approved'` 的 `ReceiptV1`；强制先执行 `Dry-Run` 门禁与许可边界扫描，经人工二次确认后才允许正式构建推送。
     2. **代码演化包交付（`evolution.bundle` / 在线推送）**：完整保留 Git Commit DAG 历史以支持上游 `git fetch / merge` 无损回合，同样强制绑定 `approved ReceiptV1`。
   - **彻底废除隐私豁免后门**：严禁提供 `force_ignore_privacy` 绕过开关！隐私扫描一旦命中**私钥块、明文 API Key/Token、内网私有 IP（`10.x` / `172.16-31.x` / `192.168.x`）、客户权重绝对路径或宿主机个人路径**，一律物理硬阻断交付；严禁将 `data/*.db`、`data/keys/` 提交至任何 Git 仓库。
   - **工作区诊断补丁物理隔离**：开发排障期在「任务 & Agent 实时工作台」内仅允许查看/下载单次运行纯文本差异补丁（`debug-<run_id>.diff`，禁导 `.bundle`、不写 `evolution_exports` 表），首行强制注入 `# [XFORGE-WIP-UNVERIFIED] Diagnostic diff only — NOT certified for release` 声明，并自动将匹配到的私钥/Token 掩码替换为 `[REDACTED_SECRET]`。

---

### F5. 离线/断网一等公民与异构硬件平权标准
1. **Stage 0 五维离线就绪闭环**：算力机器、模型权重、组件源码归档（`.tar.gz / .bundle`）、基础运行镜像（`.tar` 离线导入与远端核验）、离线 Python Wheelhouse 依赖包及内网 OpenAI 兼容模型网关，均原生支持断网 SHA-256 校验、一键远端部署与 Stage 0 五维就绪体检，零公网强依赖。
2. **异构加速卡一等公民**：NVIDIA CUDA（SM80/SM90/SM120）、昇腾 Ascend NPU（910B/910C/950PR）、海光 DCU 等后端在设备探针、容器设备挂载、卡槽拓扑解析、精度支持矩阵与 Roofline 三道墙核算上采用统一平权抽象。

---

## 第二部分：XForge 前端设计标准（Frontend Design Standards）

### U1. 零构建原生技术底座与 v4.0 多主题视觉令牌标准
1. **零构建原生 ESM 架构红线**：
   - 前端坚持**零构建原生 ES Modules（`src/pages/*.js`、`src/components/*.js`）+ 原生 CSS Custom Properties（`tokens.css` / `layout.css` / `components.css`）+ 原生内联 SVG 图表/图标**，由 FastAPI 直接静态直出，零 Node/Webpack/Vite/React/AntD/Tailwind 编译链依赖。
2. **100% 语义 Token 驱动与明暗双主题 WCAG AA**：
   - **零裸色与零未定义变量铁律**：业务 JS 模板与 `layout.css / components.css` 中**严禁写死任何 `#hex`、`rgb()`、`rgba()` 裸色**（`tokens.css` 完整提供主色及 `success / warning / error / info / auxiliary` 五类状态色的 `-bg / -hover / -border / -ink` 标准四元组与 `--c-diff-add-bg / --c-diff-del-bg`），且严禁引用未定义变量（如误写 `--f-mono`、`--c-border-subtle`）。
   - **多主题对比度红线**：原生支持 `light`（默认品牌蓝 `#2744A5`）、`dark`（三层深灰表面 `#0F1117 / #171923 / #12141C`，**严禁 `#000000` 纯黑底或高饱和赛博霓虹发光边框**）与 `brand` 主题；所有正文、表头、次级说明与状态徽标对比度 `≥ 4.5:1`（WCAG AA）。
3. **四级卡片盒模型（`L1–L4`）与六类状态指示点（`D1–D6`）**：
   - **L1 区块托盘**：`--c-surface-tray`、圆角 `16px`（`--r-xl`）、`1px solid var(--c-border)`、无阴影；
   - **L2 主工作面板**：`--c-surface`、圆角 `12px`（`--r-panel`）、`1px solid var(--c-border)`、**默认无静态阴影**；
   - **L3 嵌套子卡**：`--c-surface-tray`、圆角 `8px`（`--r-lg`）、`1px solid var(--c-border-light)`、无阴影（**严禁 L2 内白卡叠白卡**）；
   - **L4 可交互选择卡**：`--c-surface`、圆角 `12px`、默认 `--c-border`，**仅 Hover 时浮现 `--shadow-card` 与 `--c-primary-20` 描边**，选中态 `--c-primary` 描边 + `--c-primary-light` 轻底。
   - **D1–D6 圆点纪律**：禁用 `≥ 10px` 大圆点与无标签裸圆点；`D1 (6px)` 嵌于 `StatusTag` 内；`D2 (8px)` 独立静态状态点配文字；**`D3 (8px 核 + 14px 1.8s 呼吸环)` 严格仅限 SSE 实时流连接中 / Agent 流式推理中 / 后台传输中使用，严禁给静态 `Running / Ready` 状态滥加闪烁**；`D4 (8px)` 图例色点绑 `--chart-1..7`；`D5 (4px×3)` 仅限试测等待 TTFT 首字；`D6 (6px×N)` 节点覆盖点阵。
4. **排版阶梯、等宽数字、线性图标与四档动效**：
   - 字号严格收束于 `12px–24px`（大卡主值 `24px/600`、页标题/KPI `20px/600`、确认框标题 `18px/600`、抽屉/弹窗/分区标题 `16px/600`、正文与表头 `14px`、标签/元信息 `12px`）；所有弹层根节点显式继承 `14px` 基准字号。
   - **等宽数字强制覆盖**：一切延迟（TTFT/TPOT）、吞吐（tok/s）、显存（GiB/MiB）、百分比、Token 水位、步数、端口、卡槽号、Commit SHA、耗时与时间戳一律强制 `font-mono tabular-nums`，缺失值统一展示 `—`。
   - **冷静线性图标与空态禁令**：统一使用单色线性 SVG 图标（行内/胶囊 `13–14px`、导航/页头 `16px`、空状态中心 `28–36px` 置于中性圆环底托），**严禁花哨渐变插画、卡通形象或装饰大图**。
   - **原生 SVG 图表与四档动效**：图表消费 `--chart-1..7`，空值区间真实断开（禁填 `0`），文案禁提颜色名称；动效遵守 `120ms / 150ms / 200ms / 260ms` 四档并在 `@media (prefers-reduced-motion: reduce)` 下自动静止降级。

---

### U2. 「一屏原则」量化像素预算与「核心流程可视化」标准
1. **一屏纵向像素硬预算与活跃态零高度融合（基准视口 `1440 × 780`，兼容 `740px–850px` 净高，`CLS = 0`）**：
   - `Topbar` 固定 **`56px`**；一级页吸顶 `.page-subnav` 固定单行 **`≤ 48px`**（进入任何全宽子界面时强制隐藏为 **`0px`**）；
   - 主数据表或主工作区上方的**全部切换/流程/筛选控制区总高度恒定硬上限 `≤ 180px`**：
     - **活跃执行态零高度内嵌融合（Zero-Height Active Status Fusion）**：取消单独占高 `44px` 的独立横幅行，将运行中/暂停可续跑的直通胶囊（`D3` 呼吸点 + 步数/状态 + `进入工作台 →`）直接内嵌于项目/页面顶栏右侧，并同步高亮紧凑流程条中的活跃阶段节点（既守住 `≤ 180px` 恒定顶高，又实现任务启停瞬间 **`CLS = 0` 零布局跳动**）。
   - **首屏有效产出硬指标**：一级列表页首屏必须直接完整露出主数据表 **`≥ 6` 行真实数据**（`740–780px` 视口下实得 `8–10` 行）；双栏工作台（人工验收台、任务 & Agent 实时工作台）首屏核心交互视口净高 **`≥ 460px`** 且底部签核/纠偏栏固定同屏可见，严禁超过 `1.5` 屏的纵向卡片瀑布流（多维业务切面一律通过 `40px` `underline Tabs` 横向切换）。
2. **紧凑阶段流程可视化强制标准（落实 `AGENTS.md` 流程可视化规范）**：
   - 凡涉及多阶段推进或多轮迭代闭环的核心视图（如「优化项目」6 步工程流、执行流水线、验收→交付流），**必须提供单行紧凑阶段流程可视化条（总高严控 `≤ 84px`，含底部回环与分支信息带）**。
   - 流程可视化组件必须同时具备**四大要素**：
     1. **动态语义状态着色**：实时区分已完成（Success）、进行中（Primary 高亮）、告警阻断/待验收（Warning/Error）与未开始（Muted）；
     2. **节点内等宽关键数据摘要**：直接呈现当前阶段核心量化事实（如 `2×5090`、`基线 91.8 tok/s`、`第 3 轮 +34.9%`、`待签核 1`）；
     3. **节点直达操作入口**：点击阶段节点或内置动作胶囊直达对应全宽子界面/工作台/Tab；
     4. **显式退回与迭代回环标识**：直观标示闭环回流路径（`人工验收退回 / 识别瓶颈 ──▶ 建档问题知识库或标记无效回滚 ──▶ 开启第 N+1 轮优化迭代`）。

---

### U3. 全局外壳、单层页头与「全宽独立子界面 / 抽屉 / 弹窗」职责边界
1. **流式满宽外壳、纯粹业务导航与 `@container` 响应**：
   - `256px`（折叠 `48px`）侧栏 + `56px` 顶栏（仅放侧栏开关、纯文本面包屑、环境/主题状态，**严禁放业务 CTA 或多方案实验切换器**）+ `w-full` 流式主画布（严禁 `max-w-* mx-auto` 外侧大留白）。
   - 复杂网格统一基于 `@container main-content` 按内容区实际净宽响应，在 **`1280px / 1440px / 1920px / 2560px+`** 全断点平滑自适应，`1280px` 下零横向滚动溢出。
   - **主导航 10 大业务模块纯粹化**：原 `#agent`「问题库与 Agent」规范命名为职责清晰的 **「问题知识库」**（与任务内实时 Agent 工作台解耦）；内部自检台「设计规范 v4.0 (`#design-system`)」下沉至侧栏底栏（`.sidebar-footer`）工具入口，侧栏第四分组名收束为 **「成品交付」**。
2. **彻底消除双层重复头部**：
   - 一级页正文与 `.page-subnav` **严禁重复渲染与顶栏面包屑同名的页标题或文字副标题横幅**；
   - 进入任何**全宽独立子界面**时，**强制自动隐藏父级 `.page-subnav`**，仅渲染单行子页头（`← 返回父列表` + `20px/600` 子页标题 + 状态标签/辅助操作）。
3. **三类容器的刚性边界与按钮/焦点解剖规格**：
   - **① 全宽独立子界面（Full-Width Subview — 强制承载一切新建、多字段编辑与重型工作台）**：
     - 覆盖全站 10 大业务模块的全部新建表单、多字段编辑表单、目录扫描/模型探测导入向导、受管沙箱创建、代码演化/镜像发布向导、验证报告导入与外壳编辑，以及**任务 & Agent 实时双栏工作台（`taskWorkspace`）**。**严禁将任何新建或多字段编辑表单塞进右侧抽屉**！
     - 标准骨架：长表单采用「左分段表单（表单控件标准高 `40px`）+ 右固定实时估算/显存校核/防超载/隐私扫描侧栏 + 吸底提交栏」；Agent 工作台采用「左宽屏时间轴/无折行代码 Diff/源码/报告 + 底部粘性暂停/续跑/纠偏栏，右 L0–L4 门控 + `200K+` Token 水位 + 变更文件切换 + 锁定环境」。
   - **② 右侧保活抽屉（Read-Only Detail Drawer — 仅限轻量只读详情速览）**：
     - 仅用于不脱离主表上下文的只读明细检视；四档宽度固定为 **`SM 480px` / `MD 640px` / `LG 760px` / `XL min(1080px, 94vw)`**（窄屏统一 `min(Xpx, 94vw)`，禁百分比），左侧圆角固定 **`16px`（`--r-xl`）**，多 Tab 保活不重拉；**严禁双层抽屉叠放**。
   - **③ 模态弹窗与确认框（Modal / Alert Dialog — 仅限二次确认与 `≤ 3` 字段瞬时动作）**：
     - 仅用于破坏性删除/回滚原因录入/停止占卡沙箱/正式推送确认；宽 `420px（SM）/ 600px（MD）`，圆角 `8px`（`--r-lg`），最大高 `85vh`（内容滚动、底栏固定），Alert Dialog 标题 `18px/600`、Modal/Drawer 标题 `16px/600`。
   - **确定性按钮顺序与键盘无障碍**：子界面底栏、Modal、Alert Dialog、Drawer Footer 统一遵循 **「主操作 / 确认 / 危险操作在左，取消在右（间距 `8px`）」**；弹层 Header 禁放实心 Primary CTA；全站保留 `2px :focus-visible` 焦点环（禁裸 `outline: none`），弹层支持 Focus Trap 与 `Esc` 关闭并归还焦点。

---

### U4. 三级可视化列举直选（100% 零原生 `<select>`）与单一主按钮标准
1. **100% 禁用原生 `<select>`，按选项规模与所处容器实行三级列举分档**：
   - **第 1 档：`Choice Card`（带工程说明的可视化列举卡片）**
     - 适用：**`2–6` 项**核心模式、任务类型、硬件后端、交付模式、演化梯度选择；最多 `2` 行，单卡紧凑高 **`≤ 84px`**。
   - **第 2 档：`Choice Pills`（紧凑胶囊按钮组）**
     - 适用：**`≤ 10` 项**状态过滤、Schema/阶段过滤、思考强度（`auto..max`）、上下文预算（`128K..1M`）、步数策略、执行引擎切换（`OpenCode CLI` vs `内置 Runtime`）、受管沙箱切换、问题单状态流转；最多折 **`≤ 2` 行**，表单标准档 `36–40px`、列表筛选栏紧凑档统一 **`32px` 高度齐平**（Switch 固定 `36×20px`）。
   - **第 3 档：`Searchable Pill Picker`（`> 10` 项动态实体检索胶囊器 — 双场景高度保护）**
     - 适用：当已导入 AI 模型、多机权重、历史收据或节点列表 **`> 10` 条**时自动启用；
     - **全宽新建/编辑子界面形态**：外露「已选实体胶囊 + 前 `≤ 6` 颗高频推荐胶囊 + 内联 `32px` 即时过滤框与限高 `≤ 180px` 平铺单选列表」；
     - **一级列表页顶栏 `32px` 筛选条形态**：严禁在列表顶栏常驻展开 `180px` 面板撑爆一屏，仅单行外露「`全部` + 已选胶囊 + 前 `≤ 5` 颗高频胶囊 + `更多/检索 (N)` 触发胶囊（点击弹出 `320px` 宽轻浮层检索面板）」。
2. **单视口唯一实心 `.btn-primary`、行内动作预算与「计数即列表」**：
   - **单视口唯一实心主按钮**：任意当前可见视口（Viewport）内实心 `.btn-primary` 总数严格 **`≤ 1`**（例如在「优化项目」页：无项目空态时 `.page-subnav`「新建优化项目」为 `.btn-primary`；已选中项目时 `.page-subnav` 按钮自动降为线框 `.btn`，将全场唯一 `.btn-primary` 赋予当前项目的主推进动作如「立即建立基线」或「+ 开启第 N 轮」）；**数据表行内与列表卡片内严禁出现实心 `.btn-primary`**。
   - **表格单行密度预算**：单行外露操作按钮 **`≤ 3` 个**（`28px` 线框），其余低频操作收进 `⋯` 轻量菜单（`≤ 5` 项）；单行语义标签 **`≤ 3` 个**（超出 `+N` 折叠）；名称列可进工作台/详情的一律用真实主色可点击链接，不可点文本禁伪装链接。
   - **计数即列表铁律**：所有侧栏角标、Tab 计数、流程节点数字与实际过滤列表条数 **100% 数学相等**；筛选无结果必展示含「清除筛选」动作的 `EmptyState`，严禁静默回退全量列表。

---

### U5. 原生 ESM 无损重渲染、SSE 实时流、分级轮询与标准工程文案标准
1. **原生 ES Modules「无损重渲染与输入保活」四项技术契约**：
   - **受控输入绑定（Zero Uncontrolled Inputs）**：全站所有 `<input> / <textarea>`（含签核备注、沙箱对话、Agent 实时插话纠偏框、搜索框）必须通过 `input` 事件实时写入 `ctx.ui` 状态树，严禁仅在提交时临时读 DOM `.value`。
   - **活跃编辑态防重绘锁（Edit-Lock Guard）**：当处于任何全宽新建/编辑子界面，或 `document.activeElement` 位于页面/弹层内的输入控件时，后台轮询**严禁调用全量 `renderPage()` 覆写 `#page-root` `innerHTML`**，仅允许更新内存数据、侧栏角标及标记了 `[data-live-slot]` 的局部状态位/进度条/日志容器。
   - **焦点与滚动位置快照恢复（`renderWithPreservation`）**：主动重绘视图时，在同一同步帧内保存并还原所有 `[data-scroll-key]` 容器的 `scrollTop/scrollLeft` 与当前 `[data-focus-key]` 元素的光标选区（`selectionStart/End`）。
   - **未保存草稿离开拦截（Dirty-Form Guard）**：全宽新建/编辑子界面存在未提交修改（`isDirty`）时，点击返回或切换导航必须弹出二次确认。
2. **SSE 实时时间轴性能与智能滚底契约**：
   - SSE 事件按 **`80ms` / `requestAnimationFrame` 帧级批合并追加**，时间轴活跃挂载 DOM 节点上限 **`200` 条**（更早事件自动折叠为顶部「加载更早 100 条」按钮，内存环形缓存上限 `2000` 条）；离开工作台必调 `EventSource.close()`；断连指数退避重连（`1s→30s`），超 3 次展示重连提示条。
   - **智能底部锚定**：仅当 `scrollHeight - scrollTop - clientHeight ≤ 48px` 时自动滚底；用户上滚 `> 48px` 回看历史 Diff 或报错堆栈时立即锁定视口并浮现「↓ 回到最新事件（+N）」胶囊，**严禁无条件写 `scrollTop = scrollHeight` 打断排障阅读**。
3. **增量分级轮询与 URL Hash 完整深链协议**：
   - **严禁高频全量轮询 `/api/bootstrap`**：后台采用轻量活跃摘要轮询（载荷 `< 8KB`，不含大段日志与原始收据 JSON）；工作台无 SSE 时 `2s`、其余列表页有后台活跃作业时 `5s`、**无活跃作业或 `document.hidden === true` 时降至 `0 req/s`**。
   - **URL Hash 深链还原**：统一遵循 `#<route>[/<subview>][?id=<id>&tab=<tab>]`（如 `#tasks?campaign=camp-01&tab=rounds`、`#tasks/workspace?task=task-09`、`#review?id=rcp-03&tab=sandbox`），刷新或分享链接 100% 原地还原。
4. **标准研发工程命名与白盒三段式排障**：
   - **工程术语红线**：全站统一使用克制、标准的研发工程术语（「优化项目」「部署约束」「第 N 轮」「无效方案与回滚记录」「待验收」「签核通过」「问题知识库」），**严禁出现「战役」「死胡同」「拍板」「大招」「炼丹」「满血」等军事化、游戏化或口语化造词**。
   - **三段式排障文案**：一切预检阻断、卡槽冲突（`409`）、外键引用拦截（`409`）、门控失败、SSH/容器异常均须结构化展示 **`现状（Fact） → 原因（Cause） → 下一步可执行动作（Action + 直达入口）`**。

---

## 第三部分：全站 10+1 页面一屏布局与容器对标矩阵

| 导航模块（路由） | 首屏第一焦点（露出 `≥ 6` 行主表或 `≥ 460px` 工作区） | 一屏顶部紧凑控制区（恒定总高 `≤ 180px`） | 全宽独立子界面（强制隐藏父 `.page-subnav`） | 只读抽屉（Drawer）与确认弹窗（Modal）边界 |
| :--- | :--- | :--- | :--- | :--- |
| **1. 工作台**<br>(`#dashboard`) | **优化项目推进与活跃执行总表**（对齐 `OptimizationCampaign` 真源） | 单行 Stage 0 五维离线资产就绪条（`≤ 44px`）+ `underline Tabs`（进行中优化项目 / 待验收与待修问题 / 占卡受管沙箱） | 点击项目/任务直跳 `#tasks` 对应工作台或新建子界面 | Drawer：沙箱只读日志速览；Modal：停止沙箱释卡确认 |
| **2. 算力机器**<br>(`#machines`) | **异构算力机器池状态与 GPU/NPU 空闲主表** | `.page-subnav`（算力机器池 / XEngine 支持矩阵 / Evolith Profiles +「新增算力机器」）+ 后端 `underline Tabs` + 搜索与授权态 `Choice Pills` | **新增/编辑算力机器子界面**（左连接鉴权与硬件后端 `Choice Card`；右 SSH 连通与 GPU/DRAM/存储实时探针预览） | Drawer（只读 XL）：卡槽遥测、挂载点与离线就绪明细；Modal：删除机器 `409` 引用核查确认 |
| **3. 模型权重**<br>(`#weights`) | **模型权重与架构解析兼容性主表** | 状态 `underline Tabs`（全部/已解析/待解析/异常 + 右侧「登记模型权重」与「扫描目录导入」）+ 搜索与算力机 `Choice Pills / 顶栏轻浮层检索胶囊` | **1. 登记/编辑模型权重子界面**<br>**2. 扫描算力机目录批量导入子界面** | Drawer（只读 XL）：`config.json` 架构参数与 XEngine 预检明细；Modal：解除登记确认（明示不删磁盘文件 + 引用核查） |
| **4. 组件与环境**<br>(`#components`) | **当前 Tab 的离线组件包 / 基础镜像 / Wheelhouse 依赖 / 节点巡检主表** | `.page-subnav`（4 个 `PillTabs` + 当前 Tab 唯一主 CTA）+ 搜索与分类/机器 `Choice Pills`（含离线依赖编辑入口） | **1. 上传/登记/编辑组件版本子界面**<br>**2. 登记/编辑/扫描/离线导入基础镜像子界面**<br>**3. 上传/编辑离线运行依赖子界面** | Drawer（只读）：SHA-256 校验、依赖包清单与巡检日志；Modal：删除确认（含引用拦截） |
| **5. AI 模型配置**<br>(`#ai-models`) | **可用 AI 模型表 / 服务商表 / 3 大 Agent 角色路由面板** | `.page-subnav`（可用模型 / 服务商配置 / Agent 角色路由 + 当前唯一主 CTA）+ 服务商 `Choice Pills`（角色绑定在模型 `> 10` 个时启用内联 `Searchable Pill Picker`） | **1. 新增/编辑 AI 服务商子界面**（平铺预设 `Choice Card` + 实时测通）<br>**2. 在线探测勾选导入模型子界面**<br>**3. 手动新增/编辑 AI 模型子界面** | Drawer（只读）：模型测通延迟与响应诊断；Modal：删除服务商级联影响确认 |
| **6. 优化项目**<br>(`#tasks`) | **多轮迭代与 1:N 执行记录主表**（默认首 Tab，实现优先） / 执行任务表 / 受管沙箱表 / 评测套件网格 | `.page-subnav`（4 个 `PillTabs` + 动态降级新建按钮）+ 项目切换条（**右侧零高度内嵌活跃执行/暂停直通胶囊**）+ **单行紧凑 6 步流程可视化条（`≤ 84px` 含回环带）** + 二级 `underline Tabs`（①多轮迭代与实现记录 ②对标标尺与测试报告 ③物理极限与演进趋势） | **7 个全宽子界面**：<br>1. 任务 & Agent 实时双栏工作台 (`taskWorkspace`)<br>2. 新建/编辑优化项目（左配置 + 右显存/防超载/Roofline 实时核算）<br>3. 开启/编辑迭代轮次<br>4. 新建执行任务<br>5. 拉起受管沙箱（含卡槽冲突预检）<br>6. 录入/编辑对标测试报告<br>7. 新建/编辑自定义评测套件 | Drawer（只读 XL）：沙箱容器日志速览、内置套件只读规格速览；Modal：标记无效回滚原因录入、停止沙箱释卡、删除项目/轮次/任务事务级联确认 |
| **7. 人工验收台**<br>(`#review`) | **双栏一屏验收工作台**（左 `280px` 待验收队列；右指标对标 / 沙箱真机试测 + 底部固定签核决策栏） | `.page-subnav`（待验收 / 全部报告 + 返回项目入口）；右栏内部 `指标对标与报告 \| 沙箱真机试测` 切换 + 沙箱 `Choice Pills`，整页一屏零瀑布流 | 签核退回自动建档问题单（默认同步释卡）并支持一键跳开启下一轮子界面 | Drawer（只读 XL）：`ReceiptV1` 原始 JSON 与门控明细；Modal：删除未引用报告确认、手动释卡确认 |
| **8. 验证报告库**<br>(`#reports`) | **Evalith 验证报告检索、治理与横向对比主表** | 单行紧凑工具栏：状态 `Choice Pills` + Schema `Choice Pills` + 搜索框 + 右侧唯一主按钮「导入验证报告」；多选浮现对比/批删条 | **1. 导入外部 ReceiptV1 JSON 子界面**<br>**2. 编辑报告治理外壳子界面**（仅开放阶段标签、项目/轮次归属与备注，严锁实测事实只读） | Drawer（只读 XL）：单报告明细、双报告并排 Diff 对比抽屉；Modal：单删/批删前置整批引用核查确认 |
| **9. 问题知识库**<br>(`#agent`) | **工程问题单、复现探针与根因归档主表** | 单行紧凑工具栏：状态 `Choice Pills`（全部/待排查/处理中/已解决/已知限制）+ 阶段胶囊 + 搜索框 + 右侧唯一主按钮「新增问题单」（角色状态压为单行紧凑条） | **新增/编辑问题单子界面**（状态/阶段 `Choice Pills` + 关联报告/项目检索胶囊 + Markdown 复现摘要双栏预览） | Drawer（只读 XL）：问题单完整 Markdown 与关联收据速览；Modal：删除问题单确认 |
| **10. 镜像交付中心**<br>(`#releases`，分组「成品交付」) | **当前激活 Tab 的单一主表**（彻底消除镜像表与 Dockerfile 表纵向堆叠） | `.page-subnav` 拆为 **3 个 `PillTabs`**：`代码演化成果导出` / `成品镜像构建交付` / `后端 Dockerfile 目录` + 当前唯一主 CTA | **1. 导出代码演化成果子界面**（强绑已签核 Receipt + 右侧 Commit 预览与 Fail-Closed 隐私扫描报告）<br>**2. 创建成品镜像交付子界面**（左绑已签核 Receipt + 右预览锁定版本与 `docker-compose.yaml`） | Drawer（只读 XL）：构建日志、隐私扫描明细、离线回合命令；Modal：Dry-Run 通过后正式推送 OCI 确认、删除记录确认 |
| **附：设计规范 v4.0**<br>(`#design-system`) | **XForge 令牌、双主题对比度与组件活体自检台**（位于侧栏底栏 `.sidebar-footer` 工具入口） | 实时渲染 Light/Dark 语义 Token、L1–L4 卡片、D1–D6 圆点、三级列举选择器、紧凑 6 步流程条与 WCAG AA 自检结果 | 无 | 无 |

---

## 第四部分：与仓库旧规范（源自 XInfer）的权威覆盖与裁剪矩阵

| 规范维度 | 旧文档条款（`docs/design.md` & `docs/frontend-architecture.md`） | 本标准权威裁决 |
| :--- | :--- | :--- |
| **选择器控件** | 筛选栏与表单放置 `Select` 下拉框 | **强制覆盖**：100% 废止原生 `<select>`，全面执行 `U4.1` 三级可视化列举直选（`Choice Card` / `Choice Pills` / `Searchable Pill Picker`）。 |
| **新建/编辑容器** | `> 5` 字段表单或复杂交互使用右侧 `Drawer` | **强制覆盖**：一切新建、多字段编辑、导入向导与任务/Agent 工作台强制采用**全宽独立子界面**（自动隐藏父 `.page-subnav`）；`Drawer` 仅限只读详情速览。 |
| **前端框架与构建链** | 绑定 React / Umi / AntD / Less / Tailwind / Monaco / Recharts | **全量裁剪**：锁死**零构建原生 ES Modules + 原生 CSS Tokens + 原生 SVG**。 |
| **多语种门禁** | 强制五语种 `locales` 与源码禁写中文 | **全量裁剪**：统一使用**标准中文研发工程术语 + 精确英文专业缩写**，门禁重心转为拦截游戏化/军事化/口语化造词。 |
| **无关业务域与顶栏变体开关** | 微调、HAMi 切片、多站点 Region、521 许可证弹窗、顶栏多方案切换器 `TBD-02` | **全量裁剪**：聚焦异构推理引擎研发优化、真机评测签核与离线交付主航道；`56px` 顶栏严禁塞实验变体切换器。 |
| **v4.0 核心视觉原子** | 明暗/Brand 语义色板、WCAG AA、`12–24px` 字阶、`tabular-nums`、`256/48px` 侧栏、`56px` 顶栏、`@container` 流式满宽、L1–L4 卡片、D1–D6 圆点、左主右次按钮序、三段式排障 | **100% 继承并固化入本标准 `U1–U5`**。 |

---

## 第五部分：确定性研发与设计验收门禁（Definition of Done）

每次新增或重构 XForge 功能与界面，必须逐项通过以下 **9 条硬门禁** 方可提交合并并同步部署 `ws-200` 与 `origin/main`：

1. **语法与零构建校验**：后端 `python3 -m py_compile backend/*.py` 零报错；前端全部 ES Module 通过 `node --input-type=module --check` 语法校验。
2. **零裸色与零未定义 Token 静态扫描**：`src/pages/*.js`、`src/components/*.js` 与 `src/styles/layout.css`、`components.css` 中零硬编码 `#hex / rgb() / rgba()` 裸色，且引用的所有 `var(--*)` 100% 在 `tokens.css` 中有精确定义。
3. **术语合规扫描**：前后端源码与提示词中零残留禁用造词（「战役」「死胡同」「拍板」「大招」「炼丹」「满血」等）。
4. **零 `<select>`、容器边界与单主按钮核查**：页面 DOM 中 `<select>` 数量为 **`0`**；所有新建/多字段编辑入口均路由至全宽独立子界面且父 `.page-subnav` 自动隐藏；任意可见视口内实心 `.btn-primary` 总数 **`≤ 1`**（表格行内为 **`0`**）。
5. **交互委派零悬空死按钮校验**：前端模板中所有 `[data-action]` 及业务 `data-*` 触发属性在 `app.js` 事件委派层 **100% 存在对应处理分支**。
6. **一屏预算、零布局跳动与双主题实机探针**：在 `1440×780`（兼容 `1280px / 1920px` 宽与 `740px` 净高）Light / Dark 双主题下，零横向溢出、对比度达 WCAG AA，顶部控制区恒定 `≤ 180px`（活跃态内嵌融合 `CLS = 0`），列表首屏完整露出 `≥ 6` 行数据（工作台交互净高 `≥ 460px`）。
7. **无损输入与 SSE 智能滚底验证**：在后台存在活跃任务轮询或 SSE 高频推送事件时，于输入框键入草稿、上滚时间轴 `> 48px` 停留 `10s`，验证**零输入清空、零失焦、零强制拉回底部**。
8. **四分类 CRUD、卡槽 `409` 锁与事务级联实测**：对应实体增/查/改/删接口实测通过；存在下游引用或卡槽冲突时返回三段式 `HTTP 409`（绝不裸抛 `500`）；删除项目/轮次/任务后 `0` 孤儿过程记录且已归档 `Receipt` 完好保留。
9. **三端同步与活文档归档**：确保本地工作区、`ws-200` 线上节点与 GitHub `2577552556/XForge (origin/main)` 代码一致，并将关键设计/实体变更同步更新至 `/Users/yangjiawei/xengine/notes/` 活文档与 `README.md` 索引。
