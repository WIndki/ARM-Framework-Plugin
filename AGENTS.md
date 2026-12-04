# AGENTS.md

本文件规定 `H:\MemoryAgentPlugin` 仓库的工程约束、模块边界与编码规范。开始任何设计或编码任务前，先查阅 [docs/README.md](docs/README.md) 中对应领域文档。

## 1. 第一性原理与奥卡姆剃刀

1. 从明确需求、真实运行条件与实测证据推导方案，不凭臆测添加抽象层或冗余配置开关。
2. 新增代码前先检索仓库内已有实现与调用关系，明确职责归属。同一规则与共同流程必须由 `@windki/arm-core` 统一实现并经公开接口复用；各 `HostAdapter` 仅承担宿主各自差异，禁止复制粘贴核心流程后各自维护。
3. 扩展或修正共用能力时，同步更新共同实现与所有受影响调用方，及时清理无用文件与废弃代码。

## 2. ARM 四项架构红线

1. **前台零工具注入**：禁止向任何前台 Host Harness 注册自定义 MCP 工具或记忆读写工具。
2. **零轨迹重复保存**：禁止在 `.arm/` 内复制或另存宿主对话历史；读取统一经 `NativeTrajectoryReader` 对接宿主原生存储。
3. **后台自主 diff 编辑**：`MemorizerAgent` 通过 `read_file`、`grep`、`glob`、`apply_patch` 在暂存区以局部 diff 维护 `memories.md`，禁止整文件无差异覆写，提交必须经 `ProvenanceVerifier` 对真实 diff 校验通过。
4. **前缀缓存保护与诚实边界**：$\Delta_t$ 仅作为增量上下文注入，禁止修改宿主静态系统提示词；文档与注释须如实描述 `ProvenanceVerifier`（结构与引用链完整性校验）与 `DeltaSynchronizer`（在线尽最大努力时效性）的能力边界。

## 3. 统一 ESM 与 TypeScript 规范

1. 全仓库采用纯 ESM（`"type": "module"`）与严格 TypeScript（`strict`、`exactOptionalPropertyTypes`、`noUncheckedIndexedAccess`、`verbatimModuleSyntax`）。
2. 导入路径遵循以下六条规则：
   - 同组件内部使用相对路径（如 `./cursor`）；
   - 同包跨组件源码使用 `@/` 别名（映射到 `./src/*`）；
   - 跨 workspace 包必须使用 `@windki/arm-<package>` 及其 `package.json` `exports` 公开入口，禁止深路径跨包引用 `src/`；
   - 第三方包保留原始包名；
   - Node.js 内置模块强制带 `node:` 前缀（如 `node:fs/promises`、`node:sqlite`）；
   - 仅用于类型检查的导入必须使用 `import type`。
3. 严禁手动编写 YAML、Markdown AST、Unified Diff 或路径通配的字符流解析器；统一使用 `gray-matter`、`unified`、`remark-parse`、`diff`、`zod`、`tinyglobby` 等成熟依赖。
4. 后台 `Memorizer` 运行时默认经 `MemorizerRunner` 接口使用 Vercel AI SDK（`ai` + `@ai-sdk/*`）；配置、IPC 载荷与工具参数统一以 `zod` + `z.infer<>` 作为唯一类型事实源，严禁手工重复定义结构类型。
5. 开发、类型检查（`tsc --noEmit`）、构建运行（`tsdown` + `node`）与测试（`vitest`）四套环境必须全部无误解析，构建产物 `dist/` 内禁止残留未展开的 `@/` 别名。

## 4. 错误处理、测试与文件规范

1. **Fail-Fast**：无效配置、损坏状态、越界路径或违反模块边界的输入应在入口处立即校验（`zod`）并就地抛出错误，禁止以静默吞掉错误或虚假兜底掩盖缺陷。
2. **真实测试**：禁止在实现与测试中使用虚假模型返回值、跳过断言或伪造数据绕过检查；核心校验与文件操作须在真实临时目录与真实数据库上验证，端到端智能体测试须调用真实 LLM API。
3. **图形与路径**：所有架构图与流程图统一使用 Mermaid 语法，禁止使用 ASCII art；禁止在 `/tmp` 下读写文件，临时产物统一放入工作区 `.tmp/`（已加入 `.gitignore`）。
4. **注释语言**：代码注释使用简洁中文说明“为何如此设计”，所有代码标识符（类名、函数名、变量名、接口字段）保持英文原名。
