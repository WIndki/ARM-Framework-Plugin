<div align="center">

<img src="./assets/images/hero-banner.jpg" alt="ARM Memory Agent Plugin" width="880" />

<h3>Reason in the Foreground. Remember in the Background.<br/>前台专注推理，后台异步记忆</h3>

[![npm @windki/arm-cli](https://img.shields.io/npm/v/@windki/arm-cli?label=%40windki%2Farm-cli&color=2563EB)](https://www.npmjs.com/package/@windki/arm-cli)
[![npm @windki/arm-core](https://img.shields.io/npm/v/@windki/arm-core?label=%40windki%2Farm-core&color=059669)](https://www.npmjs.com/package/@windki/arm-core)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](https://opensource.org/licenses/MIT)
[![Node](https://img.shields.io/badge/Node-%3E%3D22.15.0-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)

[![DSH NEXT](https://img.shields.io/badge/Host-DSH%20NEXT-2563EB)](#hosts)
[![Codex CLI](https://img.shields.io/badge/Host-Codex%20CLI-0F172A)](#hosts)
[![Claude Code](https://img.shields.io/badge/Host-Claude%20Code-D97706)](#hosts)
[![OpenClaw](https://img.shields.io/badge/Host-OpenClaw-059669)](#hosts)
[![Hermes](https://img.shields.io/badge/Host-Hermes-6366F1)](#hosts)

[核心亮点](#highlights) · [核心架构](#architecture) · [白盒记忆与溯源](#whitebox) · [快速开始](#quickstart) · [五大宿主](#hosts) · [CLI 与 WebUI](#cli) · [npm 包一览](#packages)

<div align="center">

[English](./README.md) · [**简体中文**](./README_CN.md)

</div>

</div>

---

<a id="highlights"></a>

## ✨ 核心亮点

> **ARM（Asynchronous Reasoner–Memorizer）= 后台异步记忆归纳 + 确定性溯源校验 + 前缀缓存友好增量同步**
>
> 前台智能体无需调用任何“记笔记”工具即可专注完成编码与推理任务；后台 `MemorizerAgent` 通过宿主的只读原始轨迹增量构建 Obsidian Markdown 记忆库，并以可控 diff 与全链路校验确保每条结论都可追溯回原始证据。

| 架构原则 | 传统方案痛点 | ARM 的工程实现 | 能力与诚实边界 |
| --- | --- | --- | --- |
| **1. 前台零工具注入** | 注册一堆 `memory_save` / `memory_search` 工具，污染系统提示词并分散模型注意力 | 不向前台 Host Harness 注入任何自定义记忆工具；仅经宿主原生钩子回传 $\Delta_t$，前台按需用宿主自带的 `read_file` / `grep` / 图片工具回溯 | 对所有受支持宿主保持系统提示词工具表零侵入 |
| **2. 零轨迹重复保存** | 把宿主对话历史整份拷贝进插件私有库，既占空间又容易出现双份状态分叉 | 统一由 `NativeTrajectoryReader` 按字节/主键游标只读宿主原生日志（`.jsonl` / `.v4.jsonl.zstd` / `state.db`） | `.arm/` 仅存提取后的 `memories.md`、归档卷与最小状态/指标，不复制对话原文 |
| **3. 后台局部 Diff 编辑与确定性校验** | 整文件覆盖式总结，容易丢失历史锚点或产生“无中生有”的记忆幻觉 | `MemorizerAgent` 在 `StagedMemoryTransaction` 暂存区以局部 `apply_patch` diff 演进记忆，提交前经 `ProvenanceVerifier` 强校验，失败则带着错误反馈自动重试自修复 | `ProvenanceVerifier` 保证**结构规范、diff 约束与引用链完整性**；从原文推导事实的语义准确度由模型负责 |
| **4. 保护前缀缓存与非阻塞同步** | 每轮重写前沿系统提示词，导致 KV Prompt Cache 频繁失效、延迟飙升 | 绝不修改静态系统提示词；仅将上次提交后的增量语义变更 $\Delta_t$ 增量注入工作上下文 | `AsyncScheduler` 合并轨迹批次实现零阻塞触发；`DeltaSynchronizer` 提供在线尽最大努力（best-effort）时效性 |

---

## 📖 为什么需要 ARM？

随着长程交互与多轮工具调用推进，Agent 记忆往往面临两个根本矛盾：

1. **Long-Context Degradation（长程退化）**：当原始会话、工具日志和中间产物膨胀到数十万 tokens 后，模型在上下文中准确召回早期约束与关键细节的可靠性急剧下降。
2. **Reasoning–Memory Context Competition（推理与记忆竞争注意力）**：传统的“在对话内自我整理记忆”模式（如在前台让同一个模型既做任务推理、又显式调用记忆更新工具），会让“写记忆”与“解当前问题”争夺有限的上下文窗口和注意力预算。

**ARM 采用类似人类大脑后台记忆固化的架构**：前台 `Reasoner` 只管专注推理与交付；后台独立的 `MemorizerAgent`（可通过本地守护进程 `ArmDaemon` 常驻运行）在空闲时按增量消费原始轨迹，将事件沉淀为可回溯的 Obsidian 笔记，再通过轻量增量 $\Delta_t$ 无痛同步给下一轮推理。

---

<a id="architecture"></a>

## 🧠 核心架构

<p align="center">
  <img src="./assets/images/arm-architecture.jpg" alt="ARM 4-Layer Asynchronous Memory Architecture" width="860" />
</p>

### 四层记忆模型

| 层级 | 形式化表示 | 可见性与核心职责 |
| --- | --- | --- |
| **Layer 1 · Native Trajectory** | $\tau_{1:t}$ | 双方只读宿主磁盘原生存储（`.jsonl` / `.v4.jsonl.zstd` / `SQLite`），作为全部高层记忆的唯一事实源头 |
| **Layer 2 · Episodic Memory** | $\mathcal{E}_t$ | 双方可读；严格 **append-only** 的阶段性事件摘要（`^e<N>` 锚点），每条必须绑定原始轨迹行号/主键引用与多模态图片路径 |
| **Layer 3 · Semantic Memory** | $\mathcal{S}_t$ | 双方可读；提炼出的稳定事实与用户偏好（`^s<M>` 锚点），禁止静默抹除历史结论，必须通过五态状态机演进 |
| **Layer 4 · Working Context** | $\mathcal{H}_t$ | 仅前台 `Reasoner` 可见；由当前会话上下文与 `DeltaSynchronizer` 按版本号推回的紧凑语义增量 $\Delta_t$ 组成 |

### Semantic 显式五态生命周期

| 状态 | Markdown 表达习惯 | 含义与作用 |
| --- | --- | --- |
| `active` | `确认采用 Tailwind v4（来源：[[#^e5]]） ^s2` | 当前生效事实，默认参与 $\Delta_t$ 同步 |
| `superseded` | `~~原定会议为 9:00~~ → 见 [[#^s2]]（来源：[[#^e2]]） ^s1` | 已被更新结论替代，保留原 `^s1` 锚点防止断链并告知前台已变更 |
| `stale` | `~~临时调试开关已启用~~ [stale]（来源：[[#^e4]]） ^s3` | 随时间或环境变化已过时，尚无替代新结论 |
| `contradicted` | `~~端口固定为 3000~~ [contradicted: 见 [[#^s6]]]（来源：[[#^e6]]） ^s4` | 与高置信新记录存在明确冲突，避免前台误用旧断言 |
| `downgraded` | `~~倾向使用 YAML 配置~~ [downgraded]（来源：[[#^e7]]） ^s5` | 因明确指令或范围收缩而降级优先级 |

### 异步闭环数据流

```mermaid
flowchart LR
    FG["Host Harness (Reasoner)"] -->|"Write Native Transcript"| TR["NativeTrajectoryReader (Read-Only)"]
    TR -->|"Incremental Slice"| SCH["AsyncScheduler (Coalescing)"]
    SCH -->|"Batch Job"| MEM["MemorizerAgent (apply_patch)"]
    WS["Workspace & Media"] -.->|"read_file / grep / glob"| MEM
    MEM -->|"Unified Diff"| TX["StagedMemoryTransaction"]
    TX -->|"Validate Diff & Provenance"| PV["ProvenanceVerifier"]
    PV -->|"Fail: Structured Errors"| MEM
    PV -->|"Pass: Atomic Commit + Rollover"| OB["Obsidian Vault (.arm/memories.md)"]
    OB -->|"Committed Semantic Diff Δ_t"| DS["DeltaSynchronizer"]
    DS -->|"Inject Increment (Zero Cache Bust)"| FG
    FG -.->|"On-Demand Native read_file / grep"| OB
```

---

<a id="whitebox"></a>

## 🔍 白盒可审计的 Obsidian 记忆库

记忆系统最怕成为无法排查的黑盒：召回错了却只看到一串向量相似度分数。ARM 将全部沉淀记忆以纯人类可读的 **Obsidian Markdown** 保存在工作区 `<workspace>/.arm/` 中：

<p align="center">
  <img src="./assets/images/provenance-drilldown.svg" alt="White-Box Obsidian Vault and Provenance Drill-Down" width="860" />
</p>

### 真实文件结构示例（`.arm/memories.md`）

```markdown
---
version: 2
status: active
prev: "[[memories_001]]"
trajectory: "transcript.jsonl"
---

## Archive Index

[[memories_001]]：完成原图 [[puzzle_01.png]] 6 面展开结构确认与前期局部排查，完整裁切记录见归档文件。

## Episodic

读入原图 ![[puzzle_01.png]]，确认是带符号的 6 面立方体展开图（transcript.jsonl:L2） ^e1

裁切左上区域 [[crop_1.png]]，初判符号像字母 F（transcript.jsonl:L12） ^e2

提高对比度重新裁切同一区域 ![[crop_3.png]]，确认实际是镜像 E（transcript.jsonl:L41） ^e3

## Semantic

~~左上符号是字母 F~~ → 见 [[#^s2]]（来源：[[#^e2]]） ^s1

[[puzzle_01.png]] 左上符号为镜像 E，作为折叠后的起始朝向依据（来源：[[#^e3]]、[[crop_3.png]]） ^s2
```

### 可确定性下钻与目录布局

| 需求场景 | 优先查看位置 | 下钻与证据回溯方式 |
| --- | --- | --- |
| 了解当前有效事实与用户偏好 | `.arm/memories.md` → `## Semantic` | 沿 `[[#^eN]]` 跳转到对应 Episodic 事件，再看历史是否 `superseded` / `contradicted` |
| 核对截图、报错细节或代码改动经过 | `.arm/memories.md` → `## Episodic` | 查看 `![[image.png]]` 原图或按 `(transcript.jsonl:L41)` 定位宿主原始日志 |
| 追溯超长历史归档上下文 | `.arm/memories.md` → `## Archive Index` | 打开只读冻结的 `.arm/memories_001.md`（全局递增的 `^eN` / `^sM` 永不冲突） |
| 排查调度游标、校验重试与遥测指标 | `.arm/.state/`（默认 `.gitignore` 忽略） | 检查 `state.json`、`semantic-changelog.jsonl`、`telemetry.jsonl` 或直接打开 `arm ui` |

---

<a id="quickstart"></a>

## 🚀 快速开始

> **环境要求**：`Node.js >= 22.15.0`（使用了内置 `node:sqlite` 与原生 `zstd` 解压支持）

### 方式 1：通过 npm 全局安装（推荐）

全部 8 个 `@windki/arm-*` 包已发布至 npm 公开仓库，无需拉取源码即可直接部署：

```bash
# 1. 全局安装 @windki/arm-cli（pnpm 或 npm 均可）
pnpm add -g @windki/arm-cli
# 或者：npm install -g @windki/arm-cli

# 2. 自动检测并幂等接入本机已有宿主（若尚未配置 LLM 凭据，会自动弹出 arm ui 网页）
arm install all
```

也可以指定单个宿主、作用域或预览变更：

```bash
arm install codex --dry-run                # 仅预览将修改的目标路径与内容
arm install codex                          # 用户级接入 Codex CLI
arm install dsh --profile desktop          # 接入 DSH NEXT desktop profile
arm install claude --scope workspace       # 为当前工作区写入 Claude Code 配置
arm uninstall all                          # 无损卸载 ARM 钩子/插件，保留用户原有配置
```

### 方式 2：一键远程安装脚本

脚本会自动校验 Node.js 版本、优先尝试全局安装 `@windki/arm-cli`（若处于网络受限或源码模式则自动拉取并构建仓库），随后执行 `arm install` 并在缺少 API Key 时自动打开网页配置界面：

- **Windows（PowerShell 7）**：
  ```powershell
  irm https://raw.githubusercontent.com/WIndki/ARM-Framework-Plugin/main/scripts/install.ps1 | iex
  ```
  源码入口见 [scripts/install.ps1](./scripts/install.ps1)。

- **macOS / Linux**：
  ```sh
  curl -fsSL https://raw.githubusercontent.com/WIndki/ARM-Framework-Plugin/main/scripts/install.sh | sh
  ```
  源码入口见 [scripts/install.sh](./scripts/install.sh)。

### 方式 3：复制提示词让 Agent 自己安装

<details>
<summary><b>点击展开 Agent 自动安装提示词（支持直接发送给 DSH / Codex / Claude / OpenClaw / Hermes）</b></summary>

```markdown
请帮我在当前环境中安装并配置 ARM（Asynchronous Reasoner-Memorizer）工作区记忆插件，仓库地址：https://github.com/WIndki/ARM-Framework-Plugin 。

请严格按以下顺序执行，并在每一步向我汇报实际输出，不要跳过验证：

1. 检查基础环境
   - 检查 `node -v` 是否为 `v22.15.0` 或更高版本。
   - 确认当前所处宿主类型（`dsh` / `codex` / `claude` / `openclaw` / `hermes`）。

2. 准备 `@windki/arm-cli`
   - 如果当前已经在 `ARM-Framework-Plugin` 仓库目录内，先执行 `pnpm install --lockfile=false && pnpm build`，CLI 入口为 `node ./packages/cli/dist/bin.js`。
   - 否则优先安装全局包 `pnpm add -g @windki/arm-cli`（或 `npm install -g @windki/arm-cli`），安装后使用 `arm` 命令；若当前无法直连 npm，则克隆仓库到 `~/.arm/repo` 并构建。

3. 按宿主安装插件（保持现有用户配置不被覆盖；安装阶段加 `--no-ui` 避免阻塞后续验证）
   - 如果你在 DeepSeek Harness (`dsh`) 中：
     - 运行 `arm install dsh --no-ui`（可按需加 `--profile desktop`）。
     - 安装后检查当前 profile 的 `package.json` 已包含 `@windki/arm-dsh`，且未改写我的 `cordis.patch.yml`。
   - 如果你在 Codex 中：
     - 先运行 `arm install codex --dry-run` 确认目标路径，再执行 `arm install codex --no-ui`（幂等写入嵌套 `~/.codex/hooks.json`，绝不改动 `config.toml` 的现有 `notify`）。
     - 若改为通过 Codex Marketplace 插件安装（注意二选一，勿与 `hooks.json` 重复启用）：运行 `codex plugin marketplace add WIndki/ARM-Framework-Plugin` 与 `codex plugin add arm-memory@arm-memory-marketplace`。
     - 安装完毕后提醒我在 Codex 内运行 `/hooks`（或设置页面）信任新接入的 hooks。
   - 如果你在 Claude Code / OpenClaw / Hermes 中：
     - 直接运行对应安装命令：`arm install <claude|openclaw|hermes> --no-ui`（或运行 `arm install all --no-ui` 自动识别本机已装宿主）。

4. 配置模型与验证
   - 运行 `arm config show` 检查是否已有 `apiKey`（或对应 `apiKeyEnv`）。
   - 如果尚未配置，请运行 `arm ui --open --workspace .` 打开浏览器配置页，并将本地 URL 发给我让我填入服务商 / BaseURL / 模型 / API Key（切勿在仓库任何目录写入明文 Key）。
   - 运行 `arm verify --workspace .` 和 `arm status --workspace .` 验证 `.arm/memories.md` 校验通过。
```

</details>

---

<a id="hosts"></a>

## 🔌 五大宿主接入指南

| 宿主 Harness | Adapter 包 | 原生轨迹存储 | 接入机制 | $\Delta_t$ 注入方式 | 一键安装命令 |
| --- | --- | --- | --- | --- | --- |
| **DeepSeek Harness (DSH NEXT)** | [`@windki/arm-dsh`](https://www.npmjs.com/package/@windki/arm-dsh) | `session.v4.jsonl.zstd` / `session.jsonl` | Cordis 插件包（支持 `agent/created` 等事件）；更新 profile `package.json`，**不改写 `cordis.patch.yml`** | 上下文瀑布流 `appendDeltaMessages` | `arm install dsh --profile desktop` |
| **Codex CLI** | [`@windki/arm-codex`](https://www.npmjs.com/package/@windki/arm-codex) | `rollout-*.jsonl` | 写入嵌套 `~/.codex/hooks.json`（自包含 `dist/hook.js`）；**不改写 `config.toml` `notify`** | `UserPromptSubmit` → `additionalContext` | `arm install codex` |
| **Claude Code** | [`@windki/arm-claude`](https://www.npmjs.com/package/@windki/arm-claude) | Claude transcript `.jsonl` | `~/.claude/settings.json` 挂载 `UserPromptSubmit` / `PostToolUse` / `Stop` / `SessionEnd` | `additionalContext` | `arm install claude` |
| **OpenClaw** | [`@windki/arm-openclaw`](https://www.npmjs.com/package/@windki/arm-openclaw) | OpenClaw session `.jsonl` | `~/.openclaw/openclaw.json` 注册 `plugins.load.paths` 与 `entries.arm-memory` | `prependContext` | `arm install openclaw` |
| **Hermes** | [`@windki/arm-hermes`](https://www.npmjs.com/package/@windki/arm-hermes) | `state.db` (`SQLite` 只读) | 部署 `~/.hermes/plugins/arm_memory_provider.py` 与 `arm_memory_config.json` | Python `MemoryProvider` 上下文块 | `arm install hermes` |

### DSH NEXT & Codex 使用提示

- **DSH NEXT**：执行 `arm install dsh --profile desktop` 后，重启 **DSH NEXT** 或重载 profile 即可生效。若直接从源码仓本地安装，`arm install` 会自动打包离线 tarball 并通过 `pnpm-workspace.yaml` 隔离本地 `@windki/arm-core` 覆盖项，卸载时自动清除。
- **Codex CLI**：除了 `arm install codex` 自动写入 `~/.codex/hooks.json` 外，仓库根目录下也提供了标准插件市场清单元数据（[.agents/plugins/marketplace.json](./.agents/plugins/marketplace.json)）。**两种方式请二选一**，避免同一事件双倍触发 Hook；首次启用 Hook 时需在 Codex 中通过 `/hooks`（或设置页）确认信任。

---

<a id="cli"></a>

## 🛠️ CLI、模型配置与本地 WebUI

### CLI 命令速览

| 命令 | 职责 |
| --- | --- |
| `arm install <host\|all>` | 幂等挂载宿主 Hook/插件（支持 `--dry-run`、`--scope`、`--profile`、`--no-ui`），缺少凭据时自动开启 WebUI |
| `arm uninstall <host\|all>` | 清理 ARM 挂载项并保留用户已有配置 |
| `arm daemon [start\|serve\|stop\|status]` | 启动、前台常驻、停止或查看本地守护进程 `ArmDaemon` |
| `arm hook <host> <pull\|notify\|drain>` | 接收宿主生命周期 Hook 载荷并异步驱动调度器 |
| `arm status [--workspace <dir>] [--session <id>]` | 查看当前已提交语义版本、轨迹游标与队列延迟 |
| `arm verify [--workspace <dir>] [--session <id>]` | 立即对工作区 `memories.md` 运行 `ProvenanceVerifier` 确定性校验 |
| `arm drain [--workspace <dir>] [--session <id>] [--timeout <ms>]` | 等待后台记忆队列排空 |
| `arm config [show\|get <key>\|set <key> <value>] [--workspace <dir>]` | 查看或更新全局 / 工作区级配置（输出自动脱敏凭据） |
| `arm ui [--port <n>] [--workspace <dir>] [--open]` | 启动本地记忆浏览、配置编辑、连接测试与运行遥测面板 |

### 模型服务商配置与作用域分层

全局配置默认保存在 `~/.arm/config.json`（可通过 `ARM_STATE_DIR` 覆盖），每个项目工作区可在 `<workspace>/.arm/config.json` 中单独覆盖配置；显式 `apiKey` 优先级高于环境变量 `apiKeyEnv`。

| `memorizerProvider` | 典型模型示例 | 配置要点 |
| --- | --- | --- |
| `openai`（默认） | `gpt-5.4-mini` | 默认读取 `OPENAI_API_KEY`，可通过 `memorizerModel` 与 `apiKeyEnv` 自定义 |
| `anthropic` | Claude 系列模型 | 设置对应模型名并将 `apiKeyEnv` 指向 `ANTHROPIC_API_KEY` |
| `openai-compatible` | `deepseek-chat` / `deepseek-flash` | 填写兼容 Chat Completions 的 `baseUrl`（例如 `https://api.deepseek.com`）、模型名及 API Key（推荐直接运行 `arm ui --open` 在网页中填入并点击 **Test connection** 测试连通性） |

- **思考强度（`reasoningEffort`，默认 `none`）**：后台记忆总结默认采用 `none`（最低思考强度或关闭思考链）以加速记忆生成并节省成本。可通过 `arm config set reasoningEffort <none|minimal|low|medium|high|default>` 或 `arm ui` 按需调节（`default` 表示不显式传参、交由服务端默认策略决定）。

---

<a id="packages"></a>

## 📦 Published npm Packages

| 包名 | npm 地址 | 职责定位 |
| --- | --- | --- |
| `@windki/arm-core` | [npmjs.com/package/@windki/arm-core](https://www.npmjs.com/package/@windki/arm-core) | 原生轨迹读取抽象、后台 `MemorizerAgent`、`StagedMemoryTransaction`、`ProvenanceVerifier`、`AsyncScheduler`、`DeltaSynchronizer` 与本地 `ArmDaemon` |
| `@windki/arm-cli` | [npmjs.com/package/@windki/arm-cli](https://www.npmjs.com/package/@windki/arm-cli) | 全局 `arm` CLI、跨宿主安装器 `install/uninstall`、Hook 分发与守护进程控制 |
| `@windki/arm-webui` | [npmjs.com/package/@windki/arm-webui](https://www.npmjs.com/package/@windki/arm-webui) | 本地 WebUI 服务：白盒浏览 Obsidian 记忆库、多模态素材预览、配置持久化与连通性测试 |
| `@windki/arm-dsh` | [npmjs.com/package/@windki/arm-dsh](https://www.npmjs.com/package/@windki/arm-dsh) | DeepSeek Harness Cordis 插件、`.v4.jsonl.zstd` 原生解压缩读取与多语言元数据 |
| `@windki/arm-codex` | [npmjs.com/package/@windki/arm-codex](https://www.npmjs.com/package/@windki/arm-codex) | Codex CLI 插件 manifest、单文件自包含 `dist/hook.js` 与 rollout JSONL 读取器 |
| `@windki/arm-claude` | [npmjs.com/package/@windki/arm-claude](https://www.npmjs.com/package/@windki/arm-claude) | Claude Code 生命周期 Hook、transcript 读取与 `additionalContext` 注入 |
| `@windki/arm-openclaw` | [npmjs.com/package/@windki/arm-openclaw](https://www.npmjs.com/package/@windki/arm-openclaw) | OpenClaw 生命周期集成、会话 JSONL 读取与 `prependContext` 注入 |
| `@windki/arm-hermes` | [npmjs.com/package/@windki/arm-hermes](https://www.npmjs.com/package/@windki/arm-hermes) | Hermes `state.db` (`SQLite`) 只读轨迹读取器与 Python `MemoryProvider` |

---

## 🧪 本地开发与验证

```powershell
# 克隆仓库并安装依赖（推荐 pnpm 10）
pnpm install --lockfile=false

# 全仓库依次执行 Biome 检查、tsdown 构建、TypeScript 严格类型检查与 Vitest 测试
pnpm verify
```

可选运行真实 LLM 端到端测试（读取 `~/.arm/config.json` 配置，在临时工作区实测多模态图片排查、偏好更新时间覆写与校验拒绝后的 diff 自修复）：

```powershell
$env:ARM_REAL_LLM_TEST = "1"
pnpm --filter @windki/arm-core exec vitest run tests/e2e-real-llm.test.ts
Remove-Item Env:ARM_REAL_LLM_TEST
```

工程规范、纯 ESM 导入规则与架构红线见 [AGENTS.md](./AGENTS.md)。

---

<div align="center">

MIT License · Built for Asynchronous Long-Horizon Agents

</div>
