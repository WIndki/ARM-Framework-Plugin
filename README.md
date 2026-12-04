# ARM Memory Agent Plugin

ARM（Asynchronous Reasoner–Memorizer）为智能体宿主提供异步工作区记忆。前台宿主继续处理用户任务，后台模型读取新增的原生会话记录，并维护 Obsidian 格式的记忆。

## 架构原则

1. **前台零工具注入**。适配器通过宿主回调交接记忆增量，前台按需使用宿主已有的文件和图片工具查看来源。
2. **零轨迹重复保存**。后台通过 `NativeTrajectoryReader` 从宿主的 JSONL 或 SQLite 原生存储按游标读取新增记录。ARM 在工作区保存提取后的记忆、运行状态和遥测。
3. **后台通过局部 diff 编辑**。`MemorizerAgent` 使用 `apply_patch` 暂存改动。`ProvenanceVerifier` 校验结构、变更约束和来源引用。从来源推导事实的正确性仍由模型判断。
4. **保护前缀缓存**。适配器通过宿主的增量上下文入口传入 $\Delta_t$，保留静态系统提示词。后台异步处理会话记录，前台每次获取当时已提交的语义变更。

## Workspace 包

| 包 | 职责 |
| --- | --- |
| `@arm/core` | 轨迹读取抽象、后台模型、记忆校验与提交、调度、增量同步和本地 daemon |
| `@arm/cli` | `arm` 命令、宿主 Hook 入口和 daemon 管理 |
| `@arm/webui` | 本地记忆浏览、配置编辑、模型连接测试和运行状态查看 |
| `@arm/adapter-dsh` | DeepSeek Harness 的 Cordis 回调和会话 JSONL 读取 |
| `@arm/adapter-claude` | Claude Code 插件 Hook、轨迹 JSONL 读取和 `additionalContext` 输出 |
| `@arm/adapter-codex` | Codex Hook 和通知入口，以及 rollout JSONL 定位与读取 |
| `@arm/adapter-openclaw` | OpenClaw 生命周期回调、会话 JSONL 读取和 `prependContext` 注入 |
| `@arm/adapter-hermes` | Hermes SQLite 只读轨迹读取和 Python `MemoryProvider` 接口 |

## 本地使用

使用 Node.js 22.13 或更新版本及 pnpm 10.19。从仓库根目录运行以下命令。

```powershell
pnpm install --lockfile=false
pnpm build
node packages/cli/dist/bin.js --help
node packages/cli/dist/bin.js ui --workspace .
```

CLI 安装到 `PATH` 后，可以用 `arm` 执行相同命令。`arm ui` 打印本地地址，默认监听 `127.0.0.1:4318`。在浏览器中可查看当前记忆和历史归档，管理全局或工作区配置，并测试模型连接。

| 命令 | 用途 |
| --- | --- |
| `arm daemon [start\|serve\|stop\|status]` | 启动、前台运行、停止或检查 daemon |
| `arm hook <host> <pull\|notify\|drain>` | 接收宿主 Hook 事件 |
| `arm status [--workspace <dir>] [--session <id>]` | 查看提交版本和轨迹游标 |
| `arm verify [--workspace <dir>] [--session <id>]` | 校验已提交的记忆 |
| `arm drain [--workspace <dir>] [--session <id>] [--timeout <ms>]` | 等待后台队列完成 |
| `arm config [show\|get <key>\|set <key> <value>] [--workspace <dir>]` | 查看或修改配置 |
| `arm ui [--port <n>] [--workspace <dir>]` | 启动本地 WebUI |

宿主接入与记忆引用规则详见文档。[Host Harnesses](docs/adapters/HOST_HARNESSES.md) · [Obsidian 记忆格式](docs/spec/OBSIDIAN_MEMORY_FORMAT.md)

## 配置模型

全局配置位于 `$ARM_STATE_DIR/config.json`，默认使用用户主目录下的 `.arm/config.json`。运行时允许工作区的 `.arm/config.json` 覆盖全局设置。`apiKey` 优先于 `apiKeyEnv` 指定的环境变量。

| `memorizerProvider` | 配置 |
| --- | --- |
| `openai`（默认） | 默认模型 `gpt-5.4-mini`，默认读取 `OPENAI_API_KEY`。可通过 `memorizerModel` 和 `apiKeyEnv` 修改。 |
| `anthropic` | 指定 Claude 模型，并将 `apiKeyEnv` 设为 `ANTHROPIC_API_KEY` 或实际使用的环境变量名。 |
| `openai-compatible` | 指定兼容 Chat Completions 的 `baseUrl`（例如服务商的 `https://…/v1`）、模型和 `apiKeyEnv`。 |

## 验证与测试

`pnpm verify` 在根目录依次执行 lint、构建、各包的 TypeScript 类型检查和测试。也可分别执行 `pnpm lint`、`pnpm build`、`pnpm typecheck`、`pnpm test`。

真实 LLM 测试读取全局配置中的服务商、模型、地址和凭据设置，在临时工作区测试图片排查、偏好更新时间与校验后的自修复。选择支持图像输入与工具调用的模型。启用后会向所配置的服务发送测试轨迹与生成的图片，并产生 API 用量。

```powershell
# 从环境或密钥管理器加载配置所需的 API Key。
$env:ARM_REAL_LLM_TEST = "1"
pnpm --filter @arm/core exec vitest run tests/e2e-real-llm.test.ts
Remove-Item Env:ARM_REAL_LLM_TEST
```

POSIX shell 可在测试命令前加 `ARM_REAL_LLM_TEST=1`。常规测试默认跳过这三个场景。

工程文档见 [docs/README.md](docs/README.md)。
