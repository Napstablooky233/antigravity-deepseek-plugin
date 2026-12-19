<div align="center">
  <img src="deepseek/assets/logo.png" alt="DeepSeek Plugin Logo" width="88" height="88" />
  <h1>Antigravity DeepSeek Control Center & Co-Coding Plugin</h1>
  <p>
    <strong>DeepSeek V4.1 Flash (<code>deepseek-flash</code>) &amp; V4 Pro (<code>deepseek-v4-pro</code>) Co-Coding Agent for Google Antigravity</strong>
  </p>
  <p>
    <a href="#english">English</a> &nbsp;·&nbsp; <a href="#简体中文">简体中文</a>
  </p>
</div>

---

<a id="english"></a>

## English

A custom **Google Antigravity** MCP App & Agent plugin that turns your own **DeepSeek API** (`platform.deepseek.com`) into a real co-coding partner inside Antigravity—complete with an in-window **Control Center**, live `rules/AGENTS.md` policy sync, and an autonomous workspace-scoped coding agent.

### Key Features
- **Many-to-One DeepSeek Swarm (`deepseek_swarm`):** Fan out up to **4 parallel writer workers** with strictly non-overlapping `allowed_paths` write locks so independent modules are coded concurrently without conflicts, then consolidate verification in **1–2 centralized read-only reviewer/tester agents**.
- **Closed-Loop Workspace Co-Coding (`deepseek_agent`):** Multi-step tool loop (`list_files`, `read_file` with total line count, `search_files` with glob/regex, read-only `git_inspect`, `write_file`, strict `edit_file`, `multi_edit`, `move_file`, `delete_file`, plus optional Control Center–gated allowlisted `run_check`), transient retry backoff, and full-run token/cache-hit aggregation (up to 80 steps).
- **Cache-Friendly Compaction & Session Resume:** Strictly append-only until crossing the context watermark to maximize DeepSeek Prefix KV Cache hits, plus persistent `session_id` checkpoints with automatic external-edit drift detection.
- **DeepSeek V4.1 Flash Ready:** Defaults to `deepseek-flash` (DeepSeek V4.1 Flash) with optional **Thinking Mode** (`thinking: { type: "enabled" }`), live `GET /models` discovery (including `deepseek-v4-pro`), and custom model ID support.
- **In-Window Control Center (`panel.html`):**
  - **Master Switch:** Pause or resume DeepSeek collaboration in one click without disabling the plugin.
  - **Activation Mode:** Switch between **Auto** (automatic co-coding on coding/refactoring/debugging tasks) and **On Mention**.
  - **Fine-Grained Multi-Select Roles + Conflict Locking:** Combine `co-code`, `refactor`, `bugfix`, `architect`, `review`, and `read-only-strict` (mutually exclusive with write roles on both UI and server).
  - **Per-Stage Workload Split & 6 Scenario Presets:** One-click presets (`Balanced`, `AGY Plan · DS Code`, `DS Heavy`, `Bug Hunter`, `Read-Only Advisor`, `AGY Lead`) plus collapsible 1%-precision sliders for Planning, Coding, Debugging, and Review.
  - **Real-Time `rules/AGENTS.md` Sync:** Saving settings automatically updates the plugin's always-on collaboration rules.
- **Windows System Proxy Auto-Detection:** Automatically detects Windows HTTP/HTTPS proxy settings (`HKCU\...\Internet Settings`) or `HTTPS_PROXY`/`HTTP_PROXY` env vars.

### Quick Install

#### Windows (PowerShell)
```powershell
git clone https://github.com/Napstablooky233/antigravity-deepseek-plugin.git
cd antigravity-deepseek-plugin
.\install.ps1
```

#### macOS / Linux
```bash
git clone https://github.com/Napstablooky233/antigravity-deepseek-plugin.git
mkdir -p ~/.gemini/config/plugins
cp -r antigravity-deepseek-plugin/deepseek ~/.gemini/config/plugins/deepseek
```

### Configuration & Security
1. Open the **DeepSeek** panel from Antigravity's side pane **+** menu (or left sidebar).
2. Expand **API Key Management**, paste your `sk-...` key from [platform.deepseek.com/api_keys](https://platform.deepseek.com/api_keys), and click **Save**.
3. Your API key is saved privately in Antigravity's `${PLUGIN_DATA}/config.json` via an app-only tool (`visibility: ["app"]`) and never passes through chat context.

### Rebuild UI From Source (Optional)
```bash
cd deepseek/ui-src
npm install
npm run build
```

---

<a id="简体中文"></a>

## 简体中文

这是一个为 **Google Antigravity** 打造的 **DeepSeek 协作编码插件与控制中心**，使用你自己的官方 DeepSeek API Key（`platform.deepseek.com`），让 **DeepSeek V4.1 Flash (`deepseek-flash`)** 与 **DeepSeek V4 Pro (`deepseek-v4-pro`)** 直接融入 Antigravity 的编码工作流，而不是停留在单独的聊天窗口里。

### 核心特性
- **多对一 DeepSeek Swarm（`deepseek_swarm`）：** 支持最多 **4 个并行编写 Worker** 按严格不重叠的 `allowed_paths` 写路径锁并发开发不同模块，写完后自动收口交由 **1–2 个集中只读审测 Agent** 检查跨模块集成、diff 与边界问题。
- **工具闭环联合编码代理（`deepseek_agent`）：** 内置 `list_files`、`read_file`（返回总行数）、`search_files`（支持 glob/正则）、只读 `git_inspect`（`status`/`diff`/`log`）、`write_file`、严格单匹配 `edit_file`、`multi_edit`、`move_file`、`delete_file`，以及控制中心可开关的白名单自检 `run_check`；带 429/5xx 指数退避重试与全流程 Token 统计（最高 80 步）。
- **缓存友好长任务压缩 + 断点续跑：** 达到水位线才一次性折叠旧工具输出以保住 DeepSeek 前缀缓存命中率，同时持久化 `session_id` 检查点并自动检测外部文件改动。
- **原生适配 DeepSeek V4.1 Flash：** 默认使用 `deepseek-flash`（DeepSeek V4.1 Flash），支持开启 **深度思考模式（Thinking Mode）**、自动拉取账户可用模型（如 `deepseek-v4-pro`），并支持自定义模型 ID。
- **侧边栏控制中心（`panel.html`）：**
  - **顶部全局总开关（Master Switch）：** 一键开启或暂停 DeepSeek 协作，无需反复去插件列表禁用/启用。
  - **触发方式切换：** 自由切换 **自动激活（Auto）**（编码/重构/调试自动协同）或 **仅点名时激活（On Mention）**。
  - **6 项细粒度多选协作角色 + 互斥冲突校验：** 支持 `模块编写`、`代码重构`、`Bug 调试修复`、`架构与方案`、`代码审查` 与 `严格只读锁`（与写入类角色在前后端双重互斥校验）。
  - **工作权重比重与 6 套场景预设：** 内置 `均衡协同`、`AGY规划·DS写码`、`DS全主力`、`专攻调试排障`、`只读架构顾问`、`AGY主导轻辅` 6 套一键方案，并可按需展开 1% 精度分阶段微调滑条。
  - **实时同步 `rules/AGENTS.md`：** 点击保存后自动重写插件规则文件，立刻生效。
- **自动识别 Windows 系统代理：** 自动读取 Windows 系统代理设置或 `HTTPS_PROXY` / `HTTP_PROXY` 环境变量，避免 Node.js `fetch failed` 超时。

### 快速安装

#### Windows（PowerShell）
```powershell
git clone https://github.com/Napstablooky233/antigravity-deepseek-plugin.git
cd antigravity-deepseek-plugin
.\install.ps1
```

#### macOS / Linux
```bash
git clone https://github.com/Napstablooky233/antigravity-deepseek-plugin.git
mkdir -p ~/.gemini/config/plugins
cp -r antigravity-deepseek-plugin/deepseek ~/.gemini/config/plugins/deepseek
```

### 配置与隐私安全
1. 在 Antigravity 侧边栏点击 **+** 菜单（或左侧边栏）打开 **DeepSeek** 面板。
2. 展开 **API Key 管理**，粘贴你在 [platform.deepseek.com/api_keys](https://platform.deepseek.com/api_keys) 申请的 `sk-...` 密钥并点击保存。
3. 密钥仅通过应用私有通道（`visibility: ["app"]`）保存在本机 `${PLUGIN_DATA}/config.json` 中，绝不经过对话上下文，仓库内不包含任何个人密钥或运行时数据。

### 从源码重新构建前端面板（可选）
```bash
cd deepseek/ui-src
npm install
npm run build
```

---

## License
MIT
