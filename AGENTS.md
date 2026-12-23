# XForge Repository Rules

## 代码变更与 GitHub 同步规范

- **每次修改 `XForge` 代码并完成验证后，必须立即 `git commit` 并同步推送到 GitHub（`origin/main`，仓库 `2577552556/XForge`）**，不得只停留在本地或仅部署到远端服务器而遗漏推送。
- 若同时更新线上运行实例（如 `ws-200:/data/xforge`），须保证本地工作区、`ws-200` 与 GitHub `origin/main` 三处代码版本一致。
- **严禁将私钥、明文 API Key、SQLite 数据库文件（`data/*.db`）或 `data/keys/` 提交至 Git 仓库**。
- **严禁拟造任何评测指标、硬件遥测、AI 回复或构建产物数据**，未采集/未接入后端时必须如实展示空态或 `—`。
- 所有前端界面与交互改动须遵循 [`docs/design.md`](./docs/design.md)（v4.0）与 [`docs/frontend-architecture.md`](./docs/frontend-architecture.md)。
