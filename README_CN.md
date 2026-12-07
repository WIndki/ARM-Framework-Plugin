<div align="center">

<img src="./assets/images/hero-banner.jpg" alt="ARM — 后台异步记忆框架" width="880" />

<h3>Memory in the Background: Asynchronous Reasoner–Memorizer Framework for Long-Horizon Agents<br/>前台专注推理，后台异步记忆</h3>

<p>
  <a href="https://windki.github.io/ARM-Framework-Plugin/"><img src="https://img.shields.io/badge/KDD%202027-Project%20Page-2563EB" alt="KDD 2027 Project Page" /></a>
  <a href="https://github.com/WIndki/ARM-Framework"><img src="https://img.shields.io/badge/Paper%20Code-ARM--Framework-0F172A" alt="论文实验代码" /></a>
  <a href="https://www.npmjs.com/package/@windki/arm-cli"><img src="https://img.shields.io/npm/v/@windki/arm-cli?label=%40windki%2Farm-cli&color=059669" alt="npm @windki/arm-cli" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-059669.svg" alt="MIT License" /></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node-%3E%3D22.15.0-339933?logo=nodedotjs&logoColor=white" alt="Node >= 22.15.0" /></a>
</p>

<p>
  <a href="#hosts"><img src="https://img.shields.io/badge/DSH%20NEXT-已就绪-2563EB" alt="DSH NEXT 已就绪" /></a>
  <a href="#hosts"><img src="https://img.shields.io/badge/Codex%20CLI-已就绪-0F172A" alt="Codex CLI 已就绪" /></a>
  <a href="#hosts"><img src="https://img.shields.io/badge/Claude%20Code-已就绪-D97706" alt="Claude Code 已就绪" /></a>
  <a href="#hosts"><img src="https://img.shields.io/badge/OpenClaw-Coming%20Soon-64748B" alt="OpenClaw Coming Soon" /></a>
  <a href="#hosts"><img src="https://img.shields.io/badge/Hermes-Coming%20Soon-64748B" alt="Hermes Coming Soon" /></a>
</p>

[研究动机](#why-arm) · [方法与实验结论](#method) · [快速上手](#quickstart) · [本地 WebUI](#webui) · [宿主支持](#hosts) · [CLI 与 npm 包](#cli) · [论文引用](#citation)

<p>
  <a href="./README.md">English</a> · <strong>简体中文</strong>
</p>

</div>

---

本仓库是 KDD 2027 论文 ***Memory in the Background: Asynchronous Reasoner–Memorizer Framework for Long-Horizon Agents*** 的**编码 Agent 宿主插件实现**（交互式[项目主页](https://windki.github.io/ARM-Framework-Plugin/)；论文实验复现代码：[WIndki/ARM-Framework](https://github.com/WIndki/ARM-Framework)）。

它将 ARM 框架直接带入日常编码 Agent——目前正式支持 **DeepSeek Harness (DSH NEXT)**、**Codex CLI** 与 **Claude Code**（**OpenClaw** 与 **Hermes** 即将上线），配合纯文本 Obsidian Markdown 记忆库（`.arm/memories.md`）与本地可视化控制台（`arm ui`）。

---

<a id="why-arm"></a>

## 为什么需要 ARM？

随着长程交互历史不断增长，Agent 记忆系统面临两个核心瓶颈：

1. **长上下文退化（Long-Context Degradation）**：将完整交互历史持续保留在提示词中，模型定位并利用关键信息的可靠性会明显下滑。
2. **推理—记忆上下文竞争（Reasoning–Memory Context Competition）**：引入外部记忆后，如果仍让同一个前台 Reasoner 在任务上下文内自行整理和更新记忆，记忆维护就会与当前任务推理争夺有限的上下文与注意力预算。

人类记忆并不需要占据当前注意力才能形成。受此启发，ARM 提出 **推理—记忆解耦（Reasoning–Memory Decoupling）** 原则：

- **前台 Reasoner** 在紧凑的任务上下文中专注解题；
- **后台 Memorizer** 异步将新增轨迹压缩为情景记忆与语义记忆；
- **确定性 Harness** 通过 **溯源校验（Provenance Verification）** 与 **增量同步（Delta Synchronization）**，解决解耦带来的两个时空难题——**可溯源性（Provenance）** 与 **时效性（Freshness）**。

### 论文核心实验结果（KDD 2027）

| 评估维度 | 实验设置 | 核心数据 |
| :--- | :--- | :--- |
| **上下文竞争测试**（`LongMemEval-S`，5 → 100 轮） | 5 至 100 轮累积会话（H5–H100） | 在 100 轮会话处 ARM 仍保持 **67.5%** 准确率（Full-Context 为 **48.2%**，In-Context 记忆管理降至 **37.8%**），且仅有约一半总 token 进入 Reasoner 上下文 |
| **在线流式评测**（`AgentMemoryBench`，272 个 LoCoMo 会话） | 会话与提问连续到达（`Qwen3.5-Plus`） | 异步后台执行较同步基线 `ARM-Sync` 减少 **49.1%** 总运行时间，同时保持相近准确率（单跳 **92.9%**，开放域 **81.8%**） |
| **LoCoMo 综合表现**（`Claude Sonnet 4.5`） | 4 类问题评测 | 在 8 项质量指标中取得 **7 项第一**（单跳 F1 **61.2**、多跳 F1 **52.6**、时序 F1 **55.7**），且平均每轮记忆构建耗时最短（**1.02 s/turn**） |
| **记忆溯源审计**（附录表 10，GPT-6 评估） | 1,000 条记忆条目 | 错误条目为 **0 / 1,000**（情景记忆支持率 **97.8%**，语义记忆支持率 **94.6%**） |

> 交互式实验图表与分步模拟器见 [项目主页](https://windki.github.io/ARM-Framework-Plugin/)；完整基准评测脚本见 [WIndki/ARM-Framework](https://github.com/WIndki/ARM-Framework)。

---

<a id="method"></a>

## 方法框架与架构设计

<p align="center">
  <img src="./assets/images/arm-architecture.svg" alt="ARM 异步推理—记忆框架架构图" width="880" />
</p>

### 四层层次化记忆结构

ARM 将记忆划分为四个层级，明确各自的可见范围与更新约束：

| 层级 | 内容 | 可见性 | 更新规则 |
| :--- | :--- | :--- | :--- |
| **Level 1 · 轨迹（Trajectory, `τ`）** | 原始观察与动作（直接只读宿主磁盘原生日志，不向 `.arm/` 复制） | Reasoner & Memorizer | 只读事实源 |
| **Level 2 · 情景记忆（Episodic Memory, `E`）** | 具体事件证据（`^eN`），绑定源轨迹引用与图片路径 | Reasoner & Memorizer | 严格**只追加（append-only）** |
| **Level 3 · 语义记忆（Semantic Memory, `S`）** | 归纳出的稳定事实（`^sM`），附带显式状态标签与溯源引用 | Reasoner & Memorizer | **显式状态演进**，禁止静默删除 |
| **Level 4 · 工作记忆（Working Memory, `H`）** | 当前任务历史、同步进来的语义增量（`Δt`）与按需检索内容 | 仅 Reasoner | 任务期上下文 |

### 三个核心模块

1. **增量压缩（Incremental Compression）**：Memorizer 不重跑完整历史，只消费上次游标之后的新增轨迹切片，通过局部 `apply_patch` diff 执行两类操作：*新增记忆（Add memory）* 与 *修订语义状态（Revise memory status）*（支持 `active`、`superseded`、`stale`、`contradicted`、`downgraded` 五种状态）。
2. **溯源校验（Provenance Verification）**：提交前由确定性 Harness 检查文档结构、情景记忆只追加约束、原始轨迹引用以及 `Semantic → Episodic → Trajectory` 传递引用链。只要任一条候选更新不合法，整批候选都会被拒收，并将结构化错误反馈给 Memorizer 重新生成。*（能力边界说明：校验保证结构规范与引用链完整，模型对事实本身的语义归纳准确度仍取决于底层模型。）*
3. **增量同步（Delta Synchronization）**：Harness 不重复塞入整库记忆，只计算自 Reasoner 上次同步版本 `ρ` 以来的语义增量 `Δt`，经宿主原生钩子注入工作记忆——既保持上下文紧凑，也不改写宿主静态系统提示词，保护前缀缓存命中率。

### 六步异步运行流水线

```mermaid
flowchart TB
    subgraph FG ["前台 · Reasoner"]
        direction LR
        S1["1. 任务推理 (工作记忆 H)"] --> S2["2. 原始轨迹 (τ)"]
    end

    subgraph BG ["后台 · Memorizer & Harness"]
        direction LR
        S3["3. 情景记忆 (E)"] --> S4["4. 语义记忆 (S)"] --> S5["5. 溯源校验"]
        S5 -. "拒收并重试" .-> S3
    end

    S2 -->|"游标切片"| S3
    S5 -->|"6. 提交并增量同步 Δt"| S1

    style FG fill:#f8fafc,stroke:#cbd5e1,stroke-width:1.5px,color:#0f172a
    style BG fill:#f8fafc,stroke:#cbd5e1,stroke-width:1.5px,color:#0f172a
    style S1 fill:#eff6ff,stroke:#3b82f6,stroke-width:2px,color:#1e3a8a
    style S2 fill:#f1f5f9,stroke:#64748b,stroke-width:1.5px,color:#334155
    style S3 fill:#fffbeb,stroke:#d97706,stroke-width:1.8px,color:#78350f
    style S4 fill:#eef2ff,stroke:#6366f1,stroke-width:1.8px,color:#312e81
    style S5 fill:#ecfdf5,stroke:#059669,stroke-width:2px,color:#065f46
```

### 在真实编码宿主中的落地方式

为了在不干扰现有编码 Agent 工作流的前提下落地 ARM，插件额外坚持三项实现约束：

- **前台零工具注入**：不向宿主注册 `memory_save` / `memory_search` 等额外工具，前台需要细节时直接用宿主自带文件工具读取 `.arm/memories.md`。
- **零轨迹重复保存**：`NativeTrajectoryReader` 按游标原地只读宿主日志（`.jsonl` / `.v4.jsonl.zstd` / SQLite）。
- **白盒 Obsidian 记忆库**：情景与语义记忆均以纯文本 Markdown 存于 `<workspace>/.arm/memories.md`（超长时自动归档为 `memories_001.md` 等只读卷），每条结论都可逐层追回原始日志：

<p align="center">
  <img src="./assets/images/provenance-drilldown.svg" alt="白盒 Obsidian 记忆库与确定性溯源链路" width="880" />
</p>

<details>
<summary><strong>查看 <code>.arm/memories.md</code> 示例与五态语义约定</strong></summary>

```markdown
---
version: 4
status: active
prev: "[[memories_001]]"
trajectory: "codex-rollout.jsonl"
---

## Archive Index

[[memories_001]]: 完成 TypeScript Monorepo 初始化与基础测试搭建。

## Episodic

用户要求之后的每周例会安排在上午 9:00 (codex-rollout.jsonl:L12) ^e2

查看架构图 ![[diagram.png]] 并确认前台宿主零记忆工具注入 (codex-rollout.jsonl:L34) ^e3

用户将每周例会改期至下午 3:00，避开早间站会冲突 (codex-rollout.jsonl:L58) ^e4

## Semantic

~~每周例会时间为上午 9:00~~ → see [[#^s3]] (source: [[#^e2]]) ^s2

每周例会时间为下午 3:00 (source: [[#^e4]]) ^s3

前台宿主不注入自定义记忆工具，仅在轮次间接收语义增量 (source: [[#^e3]], [[diagram.png]]) ^s4
```

| 状态 | Markdown 形式 | 含义 |
| :--- | :--- | :--- |
| `active` | `事实文本 (source: [[#^e4]]) ^s3` | 当前生效事实，参与 `Δt` 同步 |
| `superseded` | `~~旧事实~~ → see [[#^s3]] (source: [[#^e2]]) ^s2` | 已被更新事实替代，保留原锚点不断链 |
| `stale` | `~~旧备注~~ [stale] (source: [[#^e5]]) ^s6` | 已过时，暂无直接替代条目 |
| `contradicted` | `~~旧结论~~ [contradicted: see [[#^s7]]] (source: [[#^e7]]) ^s5` | 与更新证据直接冲突 |
| `downgraded` | `~~旧偏好~~ [downgraded] (source: [[#^e8]]) ^s8` | 按用户指令下调优先级 |

</details>

---

<a id="quickstart"></a>

## 快速上手

> **前置要求**：**Node.js `>= 22.15.0`**（使用内置 `node:sqlite` 与原生 `zstd` 解压）。

### 1. 安装 `@windki/arm-cli`

```bash
pnpm add -g @windki/arm-cli
# 或：npm install -g @windki/arm-cli
```

也可以直接运行一键引导脚本（检查 Node.js 版本、安装 `@windki/arm-cli`、接入检测到的宿主；在交互式终端中若尚未配置 API Key，会自动打开配置页面）：

- **Windows（PowerShell 7）**：
  ```powershell
  irm https://raw.githubusercontent.com/WIndki/ARM-Framework-Plugin/main/scripts/install.ps1 | iex
  ```
- **macOS / Linux**：
  ```sh
  curl -fsSL https://raw.githubusercontent.com/WIndki/ARM-Framework-Plugin/main/scripts/install.sh | sh
  ```

<details>
<summary><strong>或者把下面这段提示词发给你的编码 Agent 让它自动安装</strong></summary>

```markdown
请在当前环境中安装并配置 ARM（https://github.com/WIndki/ARM-Framework-Plugin）。
按顺序执行以下每一步，并回报真实命令输出：

1. 检查 `node -v` 是否 >= `v22.15.0`，确认当前宿主（`dsh`、`codex` 或 `claude`）。
2. 全局安装 `@windki/arm-cli`：`pnpm add -g @windki/arm-cli`（或 `npm install -g @windki/arm-cli`）。
   若已在本地 `ARM-Framework-Plugin` 仓库内，请运行 `pnpm install --lockfile=false && pnpm build` 并使用 `node ./packages/cli/dist/bin.js`。
3. 先用 `arm install <dsh|codex|claude> --dry-run` 预览变更，再带 `--no-ui` 执行接入：
   - DeepSeek Harness：`arm install dsh --profile desktop --no-ui`（不改写 `cordis.patch.yml`）
   - Codex CLI：`arm install codex --no-ui`（写入 `~/.codex/hooks.json`，不修改 `config.toml`；提醒我在 `/hooks` 确认信任）
   - Claude Code：`arm install claude --no-ui`（项目级接入可加 `--scope workspace`）
4. 运行 `arm config show`。若尚未配置 API Key，启动 `arm ui --open --workspace .` 并告诉我本地 URL，由我填写 Provider / Model / API Key。
5. 运行 `arm status --workspace .` 确认配置就绪（首次会话生成 `.arm/memories.md` 后再运行 `arm verify --workspace .` 校验记忆库）。
```

</details>

### 2. 接入宿主

当前已就绪：**DeepSeek Harness (DSH NEXT)**、**Codex CLI**、**Claude Code**。（**OpenClaw** 与 **Hermes** 为 **Coming Soon**，npm 预览包已发布，完整适配即将推出。）

```bash
# 先预览会修改哪些文件，不实际写入
arm install codex --dry-run

# 接入指定宿主
arm install dsh --profile desktop      # DeepSeek Harness（安装后需重启或重载对应 profile）
arm install codex                      # Codex CLI（写入 ~/.codex/hooks.json，首次需在 /hooks 确认信任）
arm install claude                     # Claude Code（写入 ~/.claude/settings.json，或加 --scope workspace）

# 或自动识别并接入已安装的宿主
arm install all
```

> **Codex Marketplace 方式**：也可以通过 `codex plugin marketplace add WIndki/ARM-Framework-Plugin` 和 `codex plugin add arm-memory@arm-memory-marketplace` 安装。请与 `arm install codex` **二选一**，不要同时启用。

### 3. 配置后台 Memorizer 模型并验证

在交互式终端中执行 `arm install` 时，若尚未配置密钥会自动打开本地 WebUI；也可以随时手动打开：

```bash
arm ui --open --workspace .
```

1. 打开左侧 **Settings（设置）**，选择预设（**OpenAI**、**Anthropic** 或 **DeepSeek / OpenAI-Compatible**），填入 API Key 或环境变量名，点击 **Test connection** 测试连通性。
2. 随时在终端或 WebUI 中查看工作区状态；首次对话生成 `.arm/memories.md` 后，也可运行 `arm verify` 校验溯源链完整性：

```bash
arm status --workspace .
arm verify --workspace .    # 首次会话生成 .arm/memories.md 后运行
```

---

<a id="webui"></a>

## 本地 WebUI（`arm ui`）

`arm ui` 会在 `127.0.0.1` 启动本地控制台，用于浏览白盒记忆、排查溯源链和修改模型设置，支持 **简体中文 / English** 与 **浅色 / 深色主题**。

```bash
arm ui --open --workspace .          # 启动并用默认浏览器打开
arm ui --port 4321 --workspace .     # 绑定到指定本地端口
```

### 概览与运行遥测（Overview）

展示守护进程状态、已提交版本、有效语义条目数、提示词缓存命中率与批处理耗时趋势，顶部提供 **Verify** 和 **Drain** 快捷操作。

<p align="center">
  <img src="./assets/images/webui-overview.png" alt="ARM 本地 WebUI — 概览与遥测" width="880" />
</p>

### 记忆库与溯源抽屉（Memory Vault & Provenance）

浏览 `.arm/memories.md` 及归档卷（`memories_001.md` 等），按状态筛选条目，点击任意语义块的 **Provenance** 即可在右侧展开 `Semantic → Episodic → 原始轨迹` 溯源图与关联素材。

<p align="center">
  <img src="./assets/images/webui-vault.png" alt="ARM 本地 WebUI — 记忆库与溯源抽屉" width="880" />
</p>

### 模型设置与连通性测试（Settings）

分别管理 **Workspace（工作区覆盖）** 与 **Global（全局默认）** 配置，提供快捷预设与 `reasoningEffort` 选择（默认 `none`，降低后台延迟与成本），保存前可点 **Test connection** 实测接口。

<p align="center">
  <img src="./assets/images/webui-settings.png" alt="ARM 本地 WebUI — 设置与预设" width="880" />
</p>

| 页面 | 用途 |
| :--- | :--- |
| **Overview（概览）** | 查看守护进程状态、版本号、缓存命中率、批处理耗时图表，并执行 **Verify / Drain** |
| **Memory Vault（记忆库）** | 以渲染或原始 Markdown 查看活跃卷与归档卷，支持状态筛选与 **Provenance** 溯源抽屉 |
| **Evolution（演进记录）** | 按版本回看语义条目的新增与状态变迁（`superseded`、`stale`、`contradicted`、`downgraded`） |
| **Runtime & Telemetry（运行时与遥测）** | 查看各轨迹源消费游标、队列滞后、校验计数与近期批处理日志 |
| **Hosts & Setup（宿主与接入）** | 展示本机宿主检测状态，复制对应的安装与卸载命令 |
| **Settings（设置）** | 管理全局与工作区级的 Provider、模型、Base URL、API Key / 环境变量、推理强度与高级阈值 |

---

<a id="hosts"></a>

## 宿主支持矩阵

| 宿主 Harness | 状态 | 原生轨迹存储 | 接入方式 | 安装命令 |
| :--- | :---: | :--- | :--- | :--- |
| **DeepSeek Harness (DSH NEXT)** | **已就绪** | `session.v4.jsonl.zstd` / `session.jsonl` | 写入 profile 的 `package.json`（不改写 `cordis.patch.yml`） | `arm install dsh --profile desktop` |
| **Codex CLI** | **已就绪** | `rollout-*.jsonl` | `~/.codex/hooks.json` 或 Codex Marketplace（保留 `config.toml`） | `arm install codex` |
| **Claude Code** | **已就绪** | Claude 对话 `.jsonl` | `~/.claude/settings.json`（或工作区 `.claude/settings.json`） | `arm install claude` |
| **OpenClaw** | **Coming Soon** | OpenClaw 会话 `.jsonl` | npm 预览包已发布，完整适配即将上线 | *即将上线* |
| **Hermes** | **Coming Soon** | `state.db`（SQLite 只读） | npm 预览包已发布（`$HERMES_HOME/plugins/arm-memory/`），完整适配即将上线 | *即将上线* |

---

<a id="cli"></a>

## CLI 参考、配置与 npm 包

### 常用命令

> 在交互式终端中输出简洁的进度提示与可读摘要；传入 `--json` 可强制输出纯净 JSON（命令报告在管道重定向 `stdout` 时也会自动切换为 JSON）。

| 命令 | 说明 |
| :--- | :--- |
| `arm install <host\|all> [--dry-run] [--scope user\|workspace] [--profile <name>] [--no-ui]` | 幂等接入宿主钩子或插件 |
| `arm uninstall <host\|all> [--dry-run] [--scope user\|workspace] [--profile <name>]` | 移除 ARM 条目，保留用户自有配置 |
| `arm ui [--port <n>] [--workspace <dir>] [--open]` | 启动本地 WebUI 控制台 |
| `arm status [--workspace <dir>] [--session <id>]` | 查看已提交版本、轨迹游标与队列滞后 |
| `arm verify [--workspace <dir>] [--session <id>]` | 对 `.arm/memories.md` 运行 `ProvenanceVerifier` 校验 |
| `arm drain [--workspace <dir>] [--session <id>] [--timeout <ms>]` | 等待后台积压批次处理完成 |
| `arm config [show\|get <key>\|set <key> <value>\|unset <key>] [--workspace <dir>]` | 查看或修改全局（`~/.arm/config.json`）与工作区（`.arm/config.json`）配置 |
| `arm daemon [start\|serve\|stop\|status]` | 管理本地 `ArmDaemon` 后台进程 |
| `arm hook <host> <pull\|notify\|drain>` | 宿主生命周期钩子入口 |

### 模型配置

全局配置位于 `~/.arm/config.json`（可通过 `ARM_STATE_DIR` 指定目录），工作区覆盖位于 `<workspace>/.arm/config.json`。显式 `apiKey` 优先级高于 `apiKeyEnv`。

| `memorizerProvider` | 示例模型 | 说明 |
| :--- | :--- | :--- |
| `openai`（默认） | `gpt-5.4-mini` | 默认读取 `OPENAI_API_KEY` |
| `anthropic` | Claude 系列模型 | 指定 `memorizerModel` 并将 `apiKeyEnv` 设为 `ANTHROPIC_API_KEY` |
| `openai-compatible` | `deepseek-chat` / `deepseek-flash` | 设置 Chat Completions `baseUrl`（如 `https://api.deepseek.com`）、模型 ID 与 API Key |

- **`reasoningEffort`（默认 `none`）**：向模型请求支持的最低推理强度，以控制后台整理耗时与费用。可通过 `arm ui` 或 `arm config set reasoningEffort <none|minimal|low|medium|high|default>` 调整。

### 已发布的 npm 包（全部 8 个 `@windki/arm-*`）

| 包名 | 状态 | 说明 |
| :--- | :---: | :--- |
| [`@windki/arm-core`](https://www.npmjs.com/package/@windki/arm-core) | 已就绪 | 轨迹读取抽象、`MemorizerAgent`、`StagedMemoryTransaction`、`ProvenanceVerifier`、`AsyncScheduler`、`DeltaSynchronizer`、`ArmDaemon` |
| [`@windki/arm-cli`](https://www.npmjs.com/package/@windki/arm-cli) | 已就绪 | `arm` 命令行入口、跨宿主安装/卸载器、钩子分发与守护进程控制 |
| [`@windki/arm-webui`](https://www.npmjs.com/package/@windki/arm-webui) | 已就绪 | 本地 WebUI 服务端与 React 控制台 |
| [`@windki/arm-dsh`](https://www.npmjs.com/package/@windki/arm-dsh) | 已就绪 | DeepSeek Harness (DSH NEXT) Cordis 插件与 `.v4.jsonl.zstd` 读取器 |
| [`@windki/arm-codex`](https://www.npmjs.com/package/@windki/arm-codex) | 已就绪 | Codex CLI 插件清单、单文件 `dist/hook.js` 与 rollout 日志读取器 |
| [`@windki/arm-claude`](https://www.npmjs.com/package/@windki/arm-claude) | 已就绪 | Claude Code 生命周期钩子与对话 `.jsonl` 读取器 |
| [`@windki/arm-openclaw`](https://www.npmjs.com/package/@windki/arm-openclaw) | Coming Soon（预览包） | OpenClaw 插件钩子与会话读取器（npm 预览包照常发布，正式版即将上线） |
| [`@windki/arm-hermes`](https://www.npmjs.com/package/@windki/arm-hermes) | Coming Soon（预览包） | Hermes `MemoryProvider` 与 SQLite `state.db` 读取器（npm 预览包照常发布，正式版即将上线） |

---

## 路线图

- [x] 四层层次化白盒 Obsidian 记忆库与归档卷
- [x] 后台增量压缩（`MemorizerAgent`）与确定性 `ProvenanceVerifier`
- [x] 异步 `ArmDaemon`、批次合并 `AsyncScheduler` 与 `DeltaSynchronizer`
- [x] 本地 WebUI（`arm ui`：记忆库浏览、溯源抽屉、演进记录、遥测与配置）
- [x] **DeepSeek Harness (DSH NEXT)**、**Codex CLI**、**Claude Code** 正式版支持
- [ ] **OpenClaw** 正式版上线（Coming Soon）
- [ ] **Hermes** 正式版上线（Coming Soon）

---

<a id="citation"></a>

## 论文引用

如果 ARM 对你的研究或项目有帮助，欢迎引用我们的 KDD 2027 论文：

```bibtex
@inproceedings{wang2027arm,
  title     = {Memory in the Background: Asynchronous Reasoner--Memorizer Framework for Long-Horizon Agents},
  author    = {Wang, Jiawei and Huang, Mianjia and Lv, Zheqi and Le, Yuquan and Fang, Junfeng and Wang, Ziyuan and Ma, Qiwei and Yuan, Shaozu and Li, Xueqi and Quan, Zhe and Chua, Tat-Seng},
  booktitle = {Proceedings of the 33rd ACM SIGKDD Conference on Knowledge Discovery and Data Mining (KDD)},
  year      = {2027},
  url       = {https://github.com/WIndki/ARM-Framework-Plugin}
}
```

---

<div align="center">

[MIT License](./LICENSE)

</div>
