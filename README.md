<div align="center">

<img src="./assets/images/hero-banner.jpg" alt="ARM Memory Agent Plugin" width="880" />

<h3>Reason in the Foreground. Remember in the Background.</h3>

[![npm @windki/arm-cli](https://img.shields.io/npm/v/@windki/arm-cli?label=%40windki%2Farm-cli&color=2563EB)](https://www.npmjs.com/package/@windki/arm-cli)
[![npm @windki/arm-core](https://img.shields.io/npm/v/@windki/arm-core?label=%40windki%2Farm-core&color=059669)](https://www.npmjs.com/package/@windki/arm-core)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](https://opensource.org/licenses/MIT)
[![Node](https://img.shields.io/badge/Node-%3E%3D22.15.0-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)

[![DSH NEXT](https://img.shields.io/badge/Host-DSH%20NEXT-2563EB)](#hosts)
[![Codex CLI](https://img.shields.io/badge/Host-Codex%20CLI-0F172A)](#hosts)
[![Claude Code](https://img.shields.io/badge/Host-Claude%20Code-D97706)](#hosts)
[![OpenClaw](https://img.shields.io/badge/Host-OpenClaw-059669)](#hosts)
[![Hermes](https://img.shields.io/badge/Host-Hermes-6366F1)](#hosts)

[Highlights](#highlights) · [Core Architecture](#architecture) · [White-Box Vault](#whitebox) · [Quick Start](#quickstart) · [Host Harnesses](#hosts) · [CLI & WebUI](#cli) · [npm Packages](#packages)

<div align="center">

[**English**](./README.md) · [简体中文](./README_CN.md)

</div>

</div>

---

<a id="highlights"></a>

## ✨ Highlights

> **ARM (Asynchronous Reasoner–Memorizer) = Background Async Memory Consolidation + Deterministic Provenance Verification + Prefix-Cache-Safe Delta Sync**
>
> The foreground agent focuses exclusively on reasoning and task execution with zero memory-tool clutter. In the background, `MemorizerAgent` incrementally reads host-native logs, maintains an Obsidian Markdown vault via localized diffs, verifies every citation chain deterministically, and pushes compact semantic deltas back without breaking prompt caching.

| Architectural Principle | Traditional Pitfall | ARM Engineering Design | Honest Capability Boundaries |
| --- | --- | --- | --- |
| **1. Zero Foreground Tool Injection** | Injects `memory_save` / `memory_search` tools into the host system prompt, bloating definitions and distracting reasoning | Registers zero custom memory tools on any foreground Host Harness; delivers $\Delta_t$ through native host hooks while foreground agents inspect files/images with built-in tools | Non-invasive across all supported harnesses; preserves native toolsets |
| **2. Zero Trajectory Duplication** | Copies entire conversation histories into a separate plugin database, wasting storage and causing state drift | `NativeTrajectoryReader` reads host native storage read-only by byte/primary-key cursor (`.jsonl`, `.v4.jsonl.zstd`, SQLite `state.db`) | `.arm/` only stores extracted `memories.md`, rollovers, and minimal runtime state/telemetry—never raw transcripts |
| **3. Diff-Only Background Edits & Verification** | Full-file rewrites erase historical anchors or introduce ungrounded hallucinations | `MemorizerAgent` stages localized `apply_patch` diffs inside `StagedMemoryTransaction`; `ProvenanceVerifier` validates YAML/Markdown structure and citation chains before commit, feeding structured errors back for self-repair | `ProvenanceVerifier` guarantees **structural integrity, diff rules, and provenance link validity**; semantic factual accuracy remains model-dependent |
| **4. Prefix-Cache Protection & Non-Blocking Sync** | Rewrites early system prompts every turn, busting KV prompt caches and adding latency | Static host system prompts remain untouched; only compact incremental semantic changes $\Delta_t$ enter working context | `AsyncScheduler` coalesces batches with zero blocking; `DeltaSynchronizer` provides best-effort online freshness |

---

## 📖 Why ARM?

Long-horizon coding and research agents consistently run into two structural bottlenecks:

1. **Long-Context Degradation**: As raw tool outputs, file reads, and multi-turn transcripts accumulate into hundreds of thousands of tokens, the model's reliability at recalling early constraints or pinpointing decisive details drops sharply.
2. **Reasoning–Memory Context Competition**: Traditional in-context memory loops force a single foreground `Reasoner` to solve user tasks and curate its own notes within the same context window and attention budget.

**ARM decouples foreground reasoning from background memory consolidation**: the host harness keeps running cleanly in the foreground, while an asynchronous `MemorizerAgent` (hosted by a lightweight local `ArmDaemon`) processes new host trajectory slices in the background, evolves a white-box Obsidian Markdown vault, and feeds compact semantic increments $\Delta_t$ back before the next turn.

---

## 🧠 Core Architecture

<p align="center">
  <img src="./assets/images/arm-architecture.jpg" alt="ARM 4-Layer Asynchronous Memory Architecture" width="860" />
</p>

### 4-Layer Memory Model

| Layer | Formal Representation | Visibility & Responsibility |
| --- | --- | --- |
| **Layer 1 · Native Trajectory** | $\tau_{1:t}$ | Read-only host storage on disk (`.jsonl`, `.v4.jsonl.zstd`, SQLite `state.db`); the single source of truth |
| **Layer 2 · Episodic Memory** | $\mathcal{E}_t$ | Readable by both; strictly **append-only** event summaries (`^e<N>` anchors) bound to exact trajectory line/primary-key refs and media paths |
| **Layer 3 · Semantic Memory** | $\mathcal{S}_t$ | Readable by both; distilled stable facts and user preferences (`^s<M>` anchors) evolved via an explicit five-state lifecycle without silent deletion |
| **Layer 4 · Working Context** | $\mathcal{H}_t$ | Foreground `Reasoner` only; active conversation window enriched with compact committed deltas $\Delta_t$ from `DeltaSynchronizer` |

### Semantic Five-State Lifecycle

| State | Markdown Convention | Meaning & Effect |
| --- | --- | --- |
| `active` | `Use Tailwind v4 across packages (source: [[#^e5]]) ^s2` | Current valid fact; synchronized to foreground via $\Delta_t$ |
| `superseded` | `~~Meeting is at 9:00 AM~~ → see [[#^s2]] (source: [[#^e2]]) ^s1` | Replaced by a newer fact while keeping `^s1` intact to prevent broken references |
| `stale` | `~~Temporary debug flag enabled~~ [stale] (source: [[#^e4]]) ^s3` | Outdated due to time or environment shifts with no direct replacement yet |
| `contradicted` | `~~Server listens on 3000~~ [contradicted: see [[#^s6]]] (source: [[#^e6]]) ^s4` | Directly refuted by newer high-confidence evidence |
| `downgraded` | `~~Prefer YAML over JSON~~ [downgraded] (source: [[#^e7]]) ^s5` | Priority lowered following explicit instructions or narrowed scope |

### Asynchronous Closed-Loop Pipeline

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

## 🔍 White-Box Obsidian Vault & Drill-Down

Black-box vector stores leave developers guessing when recall fails. ARM persists all consolidated memories as plain, human-readable **Obsidian Markdown** inside `<workspace>/.arm/`:

<p align="center">
  <img src="./assets/images/provenance-drilldown.svg" alt="White-Box Obsidian Vault and Provenance Drill-Down" width="860" />
</p>

### Sample `.arm/memories.md`

```markdown
---
version: 2
status: active
prev: "[[memories_001]]"
trajectory: "transcript.jsonl"
---

## Archive Index

[[memories_001]]: Inspected cube net [[puzzle_01.png]] and initial corner crops; full early trace preserved in archive volume.

## Episodic

Loaded source image ![[puzzle_01.png]] showing an unfolded 6-face cube net (transcript.jsonl:L2) ^e1

Cropped top-left corner [[crop_1.png]]; initial reading looked like letter F (transcript.jsonl:L12) ^e2

Re-cropped with higher contrast ![[crop_3.png]] and confirmed the symbol is a mirrored E (transcript.jsonl:L41) ^e3

## Semantic

~~Top-left symbol is letter F~~ → see [[#^s2]] (source: [[#^e2]]) ^s1

Top-left symbol on [[puzzle_01.png]] is a mirrored E determining initial fold orientation (source: [[#^e3]], [[crop_3.png]]) ^s2
```

### Deterministic Drill-Down & Workspace Layout

| Need | Inspect First | Deterministic Drill-Down |
| --- | --- | --- |
| Check active facts & updated preferences | `.arm/memories.md` → `## Semantic` | Follow `[[#^eN]]` to Episodic context and check whether older assertions are `superseded` / `contradicted` |
| Verify screenshots, error snippets, or exact actions | `.arm/memories.md` → `## Episodic` | Open embedded `![[image.png]]` assets or jump directly to `(transcript.jsonl:L41)` in the host log |
| Trace archived long-horizon history | `.arm/memories.md` → `## Archive Index` | Inspect frozen `.arm/memories_001.md` (globally monotonic `^eN` / `^sM` IDs never collide across rollovers) |
| Debug scheduler cursors, verification retries & telemetry | `.arm/.state/` (gitignored) | Inspect `state.json`, `semantic-changelog.jsonl`, `telemetry.jsonl`, or open `arm ui` |

---

<a id="quickstart"></a>

## 🚀 Quick Start

> **Prerequisite**: **Node.js `>= 22.15.0`** (uses built-in `node:sqlite` and native `zstd` decompression)

### Option 1: Install via npm (Recommended)

All 8 `@windki/arm-*` packages are published to the public npm registry—no repository clone required:

```bash
# 1. Install @windki/arm-cli globally (pnpm or npm)
pnpm add -g @windki/arm-cli
# or: npm install -g @windki/arm-cli

# 2. Auto-detect installed hosts and attach ARM cleanly
#    (Automatically opens the arm ui config page if LLM credentials are not set yet)
arm install all
```

Or target a specific host, scope, or preview changes safely first:

```bash
arm install codex --dry-run                # Preview exact target files without writing
arm install codex                          # User-level Codex CLI hooks
arm install dsh --profile desktop          # DeepSeek Harness desktop profile
arm install claude --scope workspace       # Workspace-scoped Claude Code hooks
arm uninstall all                          # Remove ARM cleanly while preserving user settings
```

### Option 2: One-Line Installer Scripts

The installer scripts verify Node.js `>= 22.15.0`, install `@windki/arm-cli` globally (falling back to cloning/building the repository when needed), run `arm install`, and open `arm ui` if credentials are missing:

- **Windows (PowerShell 7)**:
  ```powershell
  irm https://raw.githubusercontent.com/WIndki/ARM-Framework-Plugin/main/scripts/install.ps1 | iex
  ```
  Source: [scripts/install.ps1](./scripts/install.ps1).

- **macOS / Linux**:
  ```sh
  curl -fsSL https://raw.githubusercontent.com/WIndki/ARM-Framework-Plugin/main/scripts/install.sh | sh
  ```
  Source: [scripts/install.sh](./scripts/install.sh).

### Option 3: Let Your Agent Install It

<details>
<summary><b>Expand copy-ready Agent installation prompt (works with DSH NEXT / Codex / Claude / OpenClaw / Hermes)</b></summary>

```markdown
Please install and configure the ARM (Asynchronous Reasoner-Memorizer) workspace memory plugin in this environment. Repository: https://github.com/WIndki/ARM-Framework-Plugin

Execute these steps strictly in order and report actual command outputs at every step without skipping verification:

1. Check Prerequisites
   - Verify `node -v` is `v22.15.0` or higher.
   - Identify the current host harness (`dsh` / `codex` / `claude` / `openclaw` / `hermes`).

2. Prepare `@windki/arm-cli`
   - If already inside the `ARM-Framework-Plugin` repository, run `pnpm install --lockfile=false && pnpm build` and use `node ./packages/cli/dist/bin.js`.
   - Otherwise install `@windki/arm-cli` globally with `pnpm add -g @windki/arm-cli` (or `npm install -g @windki/arm-cli`) and use `arm`; if npm registry access is unavailable, clone the repo into `~/.arm/repo` and build it.

3. Install for Your Host (preserve existing user config; pass `--no-ui` during install so verification is non-blocking)
   - DeepSeek Harness (`dsh`):
     - Run `arm install dsh --no-ui` (add `--profile desktop` if needed).
     - Verify the profile `package.json` includes `@windki/arm-dsh` and user `cordis.patch.yml` was untouched.
   - Codex CLI (`codex`):
     - Run `arm install codex --dry-run`, then `arm install codex --no-ui` (idempotently writes nested `~/.codex/hooks.json` without touching `config.toml` `notify`).
     - Alternatively, for Codex Marketplace install (choose ONE only—never enable both `hooks.json` and Marketplace simultaneously): `codex plugin marketplace add WIndki/ARM-Framework-Plugin` and `codex plugin add arm-memory@arm-memory-marketplace`.
     - Remind the user to trust the new hooks via `/hooks` (or Codex settings).
   - Claude Code / OpenClaw / Hermes:
     - Run `arm install <claude|openclaw|hermes> --no-ui` (or `arm install all --no-ui`).

4. Configure Model & Verify
   - Run `arm config show` to check whether `apiKey` (or `apiKeyEnv`) is already configured.
   - If unconfigured, launch `arm ui --open --workspace .` and share the local URL with the user to enter Provider / Base URL / Model / API Key (never commit or store plaintext keys inside repo files).
   - Run `arm verify --workspace .` and `arm status --workspace .` to verify `.arm/memories.md` passes validation.
```

</details>

---

<a id="hosts"></a>

## 🔌 Supported Host Harnesses

| Host Harness | Adapter Package | Native Transcript Store | Integration Mechanism | $\Delta_t$ Delivery | Install Command |
| --- | --- | --- | --- | --- | --- |
| **DeepSeek Harness (DSH NEXT)** | [`@windki/arm-dsh`](https://www.npmjs.com/package/@windki/arm-dsh) | `session.v4.jsonl.zstd` / `session.jsonl` | Cordis bundle (`agent/created`, runtime lifecycle); updates profile `package.json`, **leaves `cordis.patch.yml` untouched** | Waterfall context hook (`appendDeltaMessages`) | `arm install dsh --profile desktop` |
| **Codex CLI** | [`@windki/arm-codex`](https://www.npmjs.com/package/@windki/arm-codex) | `rollout-*.jsonl` | Nested `~/.codex/hooks.json` (self-contained `dist/hook.js`); **preserves `config.toml` `notify`** | `UserPromptSubmit` → `additionalContext` | `arm install codex` |
| **Claude Code** | [`@windki/arm-claude`](https://www.npmjs.com/package/@windki/arm-claude) | Claude transcript `.jsonl` | `~/.claude/settings.json` (`UserPromptSubmit`, `PostToolUse`, `Stop`, `SessionEnd`) | `additionalContext` | `arm install claude` |
| **OpenClaw** | [`@windki/arm-openclaw`](https://www.npmjs.com/package/@windki/arm-openclaw) | OpenClaw session `.jsonl` | `~/.openclaw/openclaw.json` (`plugins.load.paths` & `entries.arm-memory`) | `prependContext` | `arm install openclaw` |
| **Hermes** | [`@windki/arm-hermes`](https://www.npmjs.com/package/@windki/arm-hermes) | `state.db` (`SQLite` read-only) | Deploys `~/.hermes/plugins/arm_memory_provider.py` + `arm_memory_config.json` | Python `MemoryProvider` context block | `arm install hermes` |

### Notes for DSH NEXT & Codex CLI

- **DSH NEXT**: After running `arm install dsh --profile desktop`, restart **DSH NEXT** (or reload the profile) to activate `@windki/arm-dsh`. When installing directly from a local monorepo checkout, `arm install dsh` automatically packs local tarballs and isolates the `@windki/arm-core` override inside `pnpm-workspace.yaml` (restored cleanly on failure or uninstall).
- **Codex CLI**: Alongside direct `~/.codex/hooks.json` registration (`arm install codex`), the repo also ships standard plugin marketplace metadata at [.agents/plugins/marketplace.json](./.agents/plugins/marketplace.json). Use **one method only** to avoid duplicate hook execution, and approve trust in Codex via `/hooks` (or settings) after first install.

---

<a id="cli"></a>

## 🛠️ CLI, Model Configuration & Local WebUI

### CLI Commands

| Command | Purpose |
| --- | --- |
| `arm install <host\|all>` | Idempotently attach host hooks/plugins (`--dry-run`, `--scope`, `--profile`, `--no-ui`), opening WebUI if credentials are missing |
| `arm uninstall <host\|all>` | Remove ARM entries cleanly without overwriting user-owned configs |
| `arm daemon [start\|serve\|stop\|status]` | Manage the local `ArmDaemon` background worker |
| `arm hook <host> <pull\|notify\|drain>` | Host lifecycle webhook entrypoint driving async queue notifications |
| `arm status [--workspace <dir>] [--session <id>]` | Inspect committed semantic version, trajectory cursors, and queue lag |
| `arm verify [--workspace <dir>] [--session <id>]` | Run deterministic `ProvenanceVerifier` checks on workspace `memories.md` |
| `arm drain [--workspace <dir>] [--session <id>] [--timeout <ms>]` | Wait for queued background consolidation to flush |
| `arm config [show\|get <key>\|set <key> <value>] [--workspace <dir>]` | Inspect or update global/workspace settings (credentials masked on output) |
| `arm ui [--port <n>] [--workspace <dir>] [--open]` | Launch the local WebUI to browse memories, edit model config, test connectivity, and view telemetry |

### Provider Configuration & Precedence

Global configuration lives at `~/.arm/config.json` (overridable via `ARM_STATE_DIR`), with optional per-workspace overrides at `<workspace>/.arm/config.json`. Explicit `apiKey` takes precedence over `apiKeyEnv`.

| `memorizerProvider` | Example Models | Configuration Notes |
| --- | --- | --- |
| `openai` (default) | `gpt-5.4-mini` | Reads `OPENAI_API_KEY` by default; customize via `memorizerModel` and `apiKeyEnv` |
| `anthropic` | Claude models | Specify model name and set `apiKeyEnv` to `ANTHROPIC_API_KEY` (or your custom env var) |
| `openai-compatible` | `deepseek-chat` / `deepseek-flash` | Set Chat Completions `baseUrl` (e.g., `https://api.deepseek.com`), model ID, and API key — or configure via `arm ui --open` and click **Test connection** |

- **Reasoning Effort (`reasoningEffort`, default `none`)**: Background memory consolidation defaults to `none` (lowest thinking / reasoning disabled where supported) to keep memory generation fast and low-cost. Override anytime via `arm config set reasoningEffort <none|minimal|low|medium|high|default>` or in `arm ui` (`default` leaves provider reasoning settings unspecified).

---

<a id="packages"></a>

## 📦 Published npm Packages

| Package | npm Registry | Responsibility |
| --- | --- | --- |
| `@windki/arm-core` | [npmjs.com/package/@windki/arm-core](https://www.npmjs.com/package/@windki/arm-core) | Trajectory reader abstractions, `MemorizerAgent`, `StagedMemoryTransaction`, `ProvenanceVerifier`, `AsyncScheduler`, `DeltaSynchronizer`, and `ArmDaemon` |
| `@windki/arm-cli` | [npmjs.com/package/@windki/arm-cli](https://www.npmjs.com/package/@windki/arm-cli) | `arm` CLI binary, cross-host installer/uninstaller, hook dispatcher, and daemon lifecycle commands |
| `@windki/arm-webui` | [npmjs.com/package/@windki/arm-webui](https://www.npmjs.com/package/@windki/arm-webui) | Local WebUI server for white-box Obsidian memory browsing, multimodal asset inspection, settings, and connection testing |
| `@windki/arm-dsh` | [npmjs.com/package/@windki/arm-dsh](https://www.npmjs.com/package/@windki/arm-dsh) | DeepSeek Harness Cordis plugin, `.v4.jsonl.zstd` read-only reader, and localized UI metadata |
| `@windki/arm-codex` | [npmjs.com/package/@windki/arm-codex](https://www.npmjs.com/package/@windki/arm-codex) | Codex CLI plugin manifest, self-contained single-file `dist/hook.js`, and rollout JSONL reader |
| `@windki/arm-claude` | [npmjs.com/package/@windki/arm-claude](https://www.npmjs.com/package/@windki/arm-claude) | Claude Code lifecycle hooks, transcript JSONL reader, and `additionalContext` injection |
| `@windki/arm-openclaw` | [npmjs.com/package/@windki/arm-openclaw](https://www.npmjs.com/package/@windki/arm-openclaw) | OpenClaw lifecycle plugin hooks, session JSONL reader, and `prependContext` injection |
| `@windki/arm-hermes` | [npmjs.com/package/@windki/arm-hermes](https://www.npmjs.com/package/@windki/arm-hermes) | Hermes read-only `SQLite` (`state.db`) reader and Python `MemoryProvider` bridge |

---

## 🧪 Development & Verification

```powershell
# Install workspace dependencies (pnpm 10 recommended)
pnpm install --lockfile=false

# Run full lint (Biome), tsdown build, strict TypeScript typecheck, and Vitest suite across all 8 packages
pnpm verify
```

Optionally run live LLM end-to-end verification (reads `~/.arm/config.json` and verifies multimodal inspection, preference updates, and verification-driven self-repair in an isolated temporary workspace):

```powershell
$env:ARM_REAL_LLM_TEST = "1"
pnpm --filter @windki/arm-core exec vitest run tests/e2e-real-llm.test.ts
Remove-Item Env:ARM_REAL_LLM_TEST
```

For engineering conventions, strict pure-ESM rules, and architectural red lines, see [AGENTS.md](./AGENTS.md).

---

<div align="center">

MIT License · Built for Asynchronous Long-Horizon Agents

</div>
