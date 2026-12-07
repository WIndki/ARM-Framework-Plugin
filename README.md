<div align="center">

<img src="./assets/images/hero-banner.jpg" alt="ARM — Memory in the Background" width="880" />

<h3>Memory in the Background: Asynchronous Reasoner–Memorizer Framework for Long-Horizon Agents</h3>

<p>
  <a href="https://windki.github.io/ARM-Framework-Plugin/"><img src="https://img.shields.io/badge/KDD%202027-Project%20Page-2563EB" alt="KDD 2027 Project Page" /></a>
  <a href="https://github.com/WIndki/ARM-Framework"><img src="https://img.shields.io/badge/Paper%20Code-ARM--Framework-0F172A" alt="Paper Benchmark Code" /></a>
  <a href="https://www.npmjs.com/package/@windki/arm-cli"><img src="https://img.shields.io/npm/v/@windki/arm-cli?label=%40windki%2Farm-cli&color=059669" alt="npm @windki/arm-cli" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-059669.svg" alt="MIT License" /></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node-%3E%3D22.15.0-339933?logo=nodedotjs&logoColor=white" alt="Node >= 22.15.0" /></a>
</p>

<p>
  <a href="#hosts"><img src="https://img.shields.io/badge/DSH%20NEXT-Ready-2563EB" alt="DSH NEXT Ready" /></a>
  <a href="#hosts"><img src="https://img.shields.io/badge/Codex%20CLI-Ready-0F172A" alt="Codex CLI Ready" /></a>
  <a href="#hosts"><img src="https://img.shields.io/badge/Claude%20Code-Ready-D97706" alt="Claude Code Ready" /></a>
  <a href="#hosts"><img src="https://img.shields.io/badge/OpenClaw-Coming%20Soon-64748B" alt="OpenClaw Coming Soon" /></a>
  <a href="#hosts"><img src="https://img.shields.io/badge/Hermes-Coming%20Soon-64748B" alt="Hermes Coming Soon" /></a>
</p>

[Why ARM](#why-arm) · [Framework & Results](#method) · [Quick Start](#quickstart) · [Local WebUI](#webui) · [Hosts](#hosts) · [CLI & Packages](#cli) · [Citation](#citation)

<p>
  <strong>English</strong> · <a href="./README_CN.md">简体中文</a>
</p>

</div>

---

This repository is the **agent-host plugin implementation** of our KDD 2027 paper, ***Memory in the Background: Asynchronous Reasoner–Memorizer Framework for Long-Horizon Agents*** (interactive [Project Page](https://windki.github.io/ARM-Framework-Plugin/); paper benchmark reproduction: [WIndki/ARM-Framework](https://github.com/WIndki/ARM-Framework)).

It brings the ARM architecture directly into everyday coding agents — **DeepSeek Harness (DSH NEXT)**, **Codex CLI**, and **Claude Code** *(with **OpenClaw** and **Hermes** coming soon)* — backed by a plain-text Obsidian Markdown memory vault (`.arm/memories.md`) and a local inspection UI (`arm ui`).

---

<a id="why-arm"></a>

## Why ARM?

Long-horizon agents run into two recurring failure modes as interaction histories grow:

1. **Long-Context Degradation**: Keeping the full raw interaction history in the prompt makes LLMs progressively worse at locating and using relevant facts.
2. **Reasoning–Memory Context Competition**: Externalizing memory helps, but when the same foreground Reasoner must manage, update, and reorganize memory inside its task-time context, memory maintenance competes with task reasoning for the same context budget.

Human memory works differently: memory consolidation happens in the background without occupying focal attention. Following this idea, ARM adopts **Reasoning–Memory Decoupling**:

- **Foreground Reasoner** focuses strictly on solving the current task inside a compact task-time context.
- **Background Memorizer** asynchronously compresses newly accumulated trajectories into episodic and semantic memory.
- **Deterministic Harness** solves the two spatiotemporal challenges created by decoupling — **provenance** (preventing ungrounded memory loss) and **freshness** (delivering timely updates) — through **Provenance Verification** and **Delta Synchronization**.

### Key Findings from the Paper (KDD 2027)

| Evaluation | Setting | Key Result |
| :--- | :--- | :--- |
| **Context Competition** (`LongMemEval-S`, 5 → 100 sessions) | Cumulative 5 to 100 sessions (H5–H100) | ARM keeps **67.5%** accuracy at 100 sessions, vs. **48.2%** Full-Context and **37.8%** In-Context Memory Management, with roughly half of total tokens visible to the Reasoner |
| **Online Streaming** (`AgentMemoryBench`, 272 LoCoMo sessions) | Continuous sessions & queries (`Qwen3.5-Plus`) | Asynchronous background execution cuts total runtime by **49.1%** vs. synchronous `ARM-Sync` while maintaining comparable accuracy (**92.9%** Single-hop, **81.8%** Open-domain) |
| **LoCoMo Overall** (`Claude Sonnet 4.5`) | 4 question categories | Ranks **#1 on 7 of 8** quality metrics (**61.2** Single-hop F1, **52.6** Multi-hop F1, **55.7** Temporal F1) with the shortest amortized construction time (**1.02 s/turn**) |
| **Memory Grounding Audit** (Appendix Table 10, GPT-6) | 1,000 memory entries | **0 / 1,000** incorrect entries (**97.8%** episodic supported, **94.6%** semantic supported) |

> Interactive charts and the step-by-step simulator are live on the [Project Page](https://windki.github.io/ARM-Framework-Plugin/); full benchmark scripts are in [WIndki/ARM-Framework](https://github.com/WIndki/ARM-Framework).

---

<a id="method"></a>

## Framework & Architecture

<p align="center">
  <img src="./assets/images/arm-architecture.svg" alt="ARM Asynchronous Reasoner-Memorizer Framework Architecture" width="880" />
</p>

### Four-Level Hierarchical Memory

ARM organizes memory into four levels with clear visibility and update rules:

| Level | Content | Visibility | Update Rule |
| :--- | :--- | :--- | :--- |
| **Level 1 · Trajectory (`τ`)** | Raw observations and actions (read directly from host-native logs; never copied into `.arm/`) | Reasoner & Memorizer | Read-only ground truth |
| **Level 2 · Episodic Memory (`E`)** | Concrete event evidence (`^eN`) with provenance links to source trajectory entries and images | Reasoner & Memorizer | Strictly **append-only** |
| **Level 3 · Semantic Memory (`S`)** | Generalized facts (`^sM`) with explicit status and provenance links to episodic/trajectory evidence | Reasoner & Memorizer | **Status-tracked**, never silently deleted |
| **Level 4 · Working Memory (`H`)** | Active task history, synchronized semantic deltas (`Δt`), and on-demand retrieved entries | Reasoner only | Task-time context |

### Three Core Modules

1. **Incremental Compression**: Instead of reprocessing the entire history, the Memorizer reads only the newly accumulated trajectory slice since its last cursor and proposes two operations via localized `apply_patch` diffs: *Add memory* (new episodic or semantic entries) and *Revise memory status* (transitioning an existing semantic entry across `active`, `superseded`, `stale`, `contradicted`, or `downgraded`).
2. **Provenance Verification**: Before anything is committed, the deterministic Harness checks structural validity, append-only episodic constraints, direct trajectory references, and transitive `Semantic → Episodic → Trajectory` links. If any candidate entry fails, the entire candidate batch is rejected and structured validation errors are sent back to the Memorizer for regeneration. *(Honest boundary: verification guarantees structural and link integrity; factual accuracy of model summaries remains model-dependent.)*
3. **Delta Synchronization**: Rather than re-injecting the entire memory store, the Harness computes the semantic delta `Δt` since the Reasoner's last synced version `ρ` and injects only changed semantic entries through native host hooks — keeping foreground working context compact and leaving static host system prompts untouched for prompt-cache efficiency.

### Six-Step Runtime Pipeline

```mermaid
flowchart TB
    subgraph FG ["Foreground · Reasoner"]
        direction LR
        S1["1. Reason & Act (H)"] --> S2["2. Native Trajectory (τ)"]
    end

    subgraph BG ["Background · Memorizer & Harness"]
        direction LR
        S3["3. Episodic (E)"] --> S4["4. Semantic (S)"] --> S5["5. Provenance Verify"]
        S5 -. "Reject & retry" .-> S3
    end

    S2 -->|"Cursor slice"| S3
    S5 -->|"6. Commit & Delta Sync Δt"| S1

    style FG fill:#f8fafc,stroke:#cbd5e1,stroke-width:1.5px,color:#0f172a
    style BG fill:#f8fafc,stroke:#cbd5e1,stroke-width:1.5px,color:#0f172a
    style S1 fill:#eff6ff,stroke:#3b82f6,stroke-width:2px,color:#1e3a8a
    style S2 fill:#f1f5f9,stroke:#64748b,stroke-width:1.5px,color:#334155
    style S3 fill:#fffbeb,stroke:#d97706,stroke-width:1.8px,color:#78350f
    style S4 fill:#eef2ff,stroke:#6366f1,stroke-width:1.8px,color:#312e81
    style S5 fill:#ecfdf5,stroke:#059669,stroke-width:2px,color:#065f46
```

### How the Plugin Implements This in Real Coding Hosts

To make ARM practical inside real coding agents without getting in their way, this plugin adds three host-integration guarantees:

- **Zero foreground tool injection**: No custom `memory_save` or `memory_search` tools are added to the host's prompt; the foreground Reasoner inspects `.arm/memories.md` on demand with its own built-in file tools.
- **Zero trajectory duplication**: `NativeTrajectoryReader` reads each host's existing log format in place (`.jsonl`, `.v4.jsonl.zstd`, or SQLite) by cursor.
- **White-box Obsidian vault**: Episodic and semantic memory live as readable Markdown in `<workspace>/.arm/memories.md` (with automatic rollover archives `memories_001.md`, …), so both humans and agents can trace every claim deterministically:

<p align="center">
  <img src="./assets/images/provenance-drilldown.svg" alt="White-Box Obsidian Vault and Provenance Drill-Down" width="880" />
</p>

<details>
<summary><strong>Example <code>.arm/memories.md</code> and semantic status conventions</strong></summary>

```markdown
---
version: 4
status: active
prev: "[[memories_001]]"
trajectory: "codex-rollout.jsonl"
---

## Archive Index

[[memories_001]]: Initialized TypeScript monorepo layout and baseline test harness.

## Episodic

User asked to schedule future weekly syncs at 9:00 AM (codex-rollout.jsonl:L12) ^e2

Inspected architecture diagram ![[diagram.png]] and verified foreground hosts register zero memory tools (codex-rollout.jsonl:L34) ^e3

User moved weekly syncs to 3:00 PM to avoid morning standup conflicts (codex-rollout.jsonl:L58) ^e4

## Semantic

~~Weekly syncs are scheduled at 9:00 AM~~ → see [[#^s3]] (source: [[#^e2]]) ^s2

Weekly syncs are scheduled at 3:00 PM (source: [[#^e4]]) ^s3

Foreground host harnesses register zero custom memory tools and receive semantic deltas between turns (source: [[#^e3]], [[diagram.png]]) ^s4
```

| Status | Markdown Form | Meaning |
| :--- | :--- | :--- |
| `active` | `Fact text (source: [[#^e4]]) ^s3` | Current valid fact synced via `Δt` |
| `superseded` | `~~Old fact~~ → see [[#^s3]] (source: [[#^e2]]) ^s2` | Replaced by a newer active entry while keeping `^s2` intact |
| `stale` | `~~Old note~~ [stale] (source: [[#^e5]]) ^s6` | Outdated, with no replacement yet |
| `contradicted` | `~~Old claim~~ [contradicted: see [[#^s7]]] (source: [[#^e7]]) ^s5` | Directly contradicted by newer evidence |
| `downgraded` | `~~Old preference~~ [downgraded] (source: [[#^e8]]) ^s8` | Deprioritized by explicit user instructions |

</details>

---

<a id="quickstart"></a>

## Quick Start

> **Requirement**: **Node.js `>= 22.15.0`** (uses built-in `node:sqlite` and native `zstd` support).

### 1. Install `@windki/arm-cli`

```bash
pnpm add -g @windki/arm-cli
# or: npm install -g @windki/arm-cli
```

Or run the bootstrap script (checks Node.js, installs `@windki/arm-cli`, attaches detected hosts, and opens the setup UI in an interactive terminal when no API key is set):

- **Windows (PowerShell 7)**:
  ```powershell
  irm https://raw.githubusercontent.com/WIndki/ARM-Framework-Plugin/main/scripts/install.ps1 | iex
  ```
- **macOS / Linux**:
  ```sh
  curl -fsSL https://raw.githubusercontent.com/WIndki/ARM-Framework-Plugin/main/scripts/install.sh | sh
  ```

<details>
<summary><strong>Or let your coding agent install ARM for you (copy-ready prompt)</strong></summary>

```markdown
Please install and configure ARM (https://github.com/WIndki/ARM-Framework-Plugin) in this environment.
Run each step in order and report actual command outputs:

1. Confirm `node -v` is `v22.15.0` or higher and identify the current host (`dsh`, `codex`, or `claude`).
2. Install `@windki/arm-cli` globally with `pnpm add -g @windki/arm-cli` (or `npm install -g @windki/arm-cli`).
   If running inside a local `ARM-Framework-Plugin` checkout, run `pnpm install --lockfile=false && pnpm build` and use `node ./packages/cli/dist/bin.js`.
3. Preview first with `arm install <dsh|codex|claude> --dry-run`, then attach with `--no-ui`:
   - DeepSeek Harness: `arm install dsh --profile desktop --no-ui` (leaves `cordis.patch.yml` untouched)
   - Codex CLI: `arm install codex --no-ui` (writes `~/.codex/hooks.json` without modifying `config.toml`; remind me to approve trust in `/hooks`)
   - Claude Code: `arm install claude --no-ui` (add `--scope workspace` for project-scoped hooks)
4. Run `arm config show`. If no API key is configured, run `arm ui --open --workspace .` and share the local URL so I can enter Provider / Model / API Key safely.
5. Run `arm status --workspace .` to confirm setup (and `arm verify --workspace .` once a session initializes `.arm/memories.md`).
```

</details>

### 2. Attach a Host

Ready hosts today: **DeepSeek Harness (DSH NEXT)**, **Codex CLI**, and **Claude Code**. (**OpenClaw** and **Hermes** are **Coming Soon** — preview packages are published on npm, full release is in progress.)

```bash
# Preview changes without modifying files
arm install codex --dry-run

# Attach a specific host
arm install dsh --profile desktop      # DeepSeek Harness (restart or reload the profile afterward)
arm install codex                      # Codex CLI (~/.codex/hooks.json; approve trust in /hooks)
arm install claude                     # Claude Code (~/.claude/settings.json; or --scope workspace)

# Or attach all detected hosts at once
arm install all
```

> **Codex Marketplace option**: You can also install via `codex plugin marketplace add WIndki/ARM-Framework-Plugin` and `codex plugin add arm-memory@arm-memory-marketplace`. Use **either** `arm install codex` **or** Marketplace, not both.

### 3. Configure the Memorizer Model & Verify

When running `arm install` in an interactive terminal without credentials, the local WebUI opens automatically. You can launch it anytime:

```bash
arm ui --open --workspace .
```

1. Open **Settings**, choose a provider preset (**OpenAI**, **Anthropic**, or **DeepSeek / OpenAI-Compatible**), add your API key or environment variable name, and click **Test connection**.
2. Check workspace status right away — and once your first coding session initializes `.arm/memories.md`, run `arm verify` anytime to check provenance integrity:

```bash
arm status --workspace .
arm verify --workspace .    # After your first session creates .arm/memories.md
```

---

<a id="webui"></a>

## Local WebUI (`arm ui`)

`arm ui` runs a local web console on `127.0.0.1` for inspecting memory state, verifying provenance chains, and managing settings without editing JSON by hand. It supports **English / 简体中文** and **Light / Dark** themes.

```bash
arm ui --open --workspace .          # Start and open in your browser
arm ui --port 4321 --workspace .     # Bind to a specific local port
```

### Overview & Runtime Telemetry

Shows daemon status, committed memory version, active semantic count, prompt-cache hit rate, and batch latency, with **Verify** and **Drain** actions in the header.

<p align="center">
  <img src="./assets/images/webui-overview.png" alt="ARM Local WebUI — Overview and Telemetry" width="880" />
</p>

### Memory Vault & Provenance Drawer

Browse `.arm/memories.md` and rollover archives (`memories_001.md`, …), filter by lifecycle status, and click **Provenance** on any semantic block to inspect its citation chain (`Semantic → Episodic → Trajectory`) and linked assets.

<p align="center">
  <img src="./assets/images/webui-vault.png" alt="ARM Local WebUI — Memory Vault and Provenance Drawer" width="880" />
</p>

### Settings & Live Connection Test

Manage **Workspace** overrides separately from **Global** defaults, switch provider presets, adjust `reasoningEffort` (defaults to `none` for low latency and cost), and verify credentials with **Test connection** before saving.

<p align="center">
  <img src="./assets/images/webui-settings.png" alt="ARM Local WebUI — Settings and Provider Presets" width="880" />
</p>

| Page | Purpose |
| :--- | :--- |
| **Overview** | Daemon state, committed version, cache hit rate, batch latency charts, and **Verify** / **Drain** triggers |
| **Memory Vault** | Rendered or raw Markdown view of active and archived memory files, status filters, and the **Provenance** drawer |
| **Evolution** | Version-by-version history of semantic additions and status revisions (`superseded`, `stale`, `contradicted`, `downgraded`) |
| **Runtime & Telemetry** | Per-source trajectory cursors, queue lag, verification counts, and recent batch records |
| **Hosts & Setup** | Detected host adapters with copyable install and uninstall commands |
| **Settings** | Global vs. Workspace provider, model, base URL, API key / env var, reasoning effort, and advanced thresholds |

---

<a id="hosts"></a>

## Supported Host Harnesses

| Host Harness | Status | Native Trajectory Store | Integration Mechanism | Install Command |
| :--- | :---: | :--- | :--- | :--- |
| **DeepSeek Harness (DSH NEXT)** | **Ready** | `session.v4.jsonl.zstd` / `session.jsonl` | Cordis plugin in profile `package.json` (`cordis.patch.yml` untouched) | `arm install dsh --profile desktop` |
| **Codex CLI** | **Ready** | `rollout-*.jsonl` | `~/.codex/hooks.json` or Codex Marketplace (`config.toml` preserved) | `arm install codex` |
| **Claude Code** | **Ready** | Claude transcript `.jsonl` | `~/.claude/settings.json` (or workspace `.claude/settings.json`) | `arm install claude` |
| **OpenClaw** | **Coming Soon** | OpenClaw session `.jsonl` | Preview package published on npm; full launch coming soon | *Coming soon* |
| **Hermes** | **Coming Soon** | `state.db` (SQLite read-only) | Preview package (`$HERMES_HOME/plugins/arm-memory/`) on npm; full launch coming soon | *Coming soon* |

---

<a id="cli"></a>

## CLI Reference, Configuration & npm Packages

### CLI Commands

> In an interactive terminal, `arm` prints progress lines and concise summaries. Pass `--json` for strict JSON output (command reports also default to JSON when `stdout` is piped).

| Command | Description |
| :--- | :--- |
| `arm install <host\|all> [--dry-run] [--scope user\|workspace] [--profile <name>] [--no-ui]` | Attach ARM idempotently to host harnesses |
| `arm uninstall <host\|all> [--dry-run] [--scope user\|workspace] [--profile <name>]` | Remove ARM entries while preserving user-owned configs |
| `arm ui [--port <n>] [--workspace <dir>] [--open]` | Start the local WebUI console |
| `arm status [--workspace <dir>] [--session <id>]` | Show committed version, trajectory cursors, and queue lag |
| `arm verify [--workspace <dir>] [--session <id>]` | Run `ProvenanceVerifier` on `.arm/memories.md` |
| `arm drain [--workspace <dir>] [--session <id>] [--timeout <ms>]` | Wait for queued background batches to finish |
| `arm config [show\|get <key>\|set <key> <value>\|unset <key>] [--workspace <dir>]` | Read or update global (`~/.arm/config.json`) or workspace (`.arm/config.json`) settings |
| `arm daemon [start\|serve\|stop\|status]` | Manage the local `ArmDaemon` background worker |
| `arm hook <host> <pull\|notify\|drain>` | Internal host lifecycle hook entrypoint |

### Model Configuration

Global settings live at `~/.arm/config.json` (overridable via `ARM_STATE_DIR`), with optional workspace overrides at `<workspace>/.arm/config.json`. Explicit `apiKey` overrides `apiKeyEnv`.

| `memorizerProvider` | Example Model | Notes |
| :--- | :--- | :--- |
| `openai` *(default)* | `gpt-5.4-mini` | Reads `OPENAI_API_KEY` by default |
| `anthropic` | Claude models | Set `memorizerModel` and `apiKeyEnv` (`ANTHROPIC_API_KEY`) |
| `openai-compatible` | `deepseek-chat` / `deepseek-flash` | Set Chat Completions `baseUrl` (e.g., `https://api.deepseek.com`), model ID, and API key |

- **`reasoningEffort` (default `none`)**: Requests the lowest reasoning level supported by the provider to keep background consolidation fast and inexpensive. Override via `arm ui` or `arm config set reasoningEffort <none|minimal|low|medium|high|default>`.

### Published npm Packages

All 8 packages are published on npm under `@windki/arm-*`:

| Package | Status | Scope |
| :--- | :---: | :--- |
| [`@windki/arm-core`](https://www.npmjs.com/package/@windki/arm-core) | Ready | Trajectory readers, `MemorizerAgent`, `StagedMemoryTransaction`, `ProvenanceVerifier`, `AsyncScheduler`, `DeltaSynchronizer`, `ArmDaemon` |
| [`@windki/arm-cli`](https://www.npmjs.com/package/@windki/arm-cli) | Ready | `arm` CLI binary, host installers/uninstallers, hook dispatcher, and daemon commands |
| [`@windki/arm-webui`](https://www.npmjs.com/package/@windki/arm-webui) | Ready | Local WebUI server and React console |
| [`@windki/arm-dsh`](https://www.npmjs.com/package/@windki/arm-dsh) | Ready | DeepSeek Harness (DSH NEXT) Cordis plugin and `.v4.jsonl.zstd` reader |
| [`@windki/arm-codex`](https://www.npmjs.com/package/@windki/arm-codex) | Ready | Codex CLI plugin manifest, standalone `dist/hook.js`, and rollout JSONL reader |
| [`@windki/arm-claude`](https://www.npmjs.com/package/@windki/arm-claude) | Ready | Claude Code lifecycle hooks and transcript JSONL reader |
| [`@windki/arm-openclaw`](https://www.npmjs.com/package/@windki/arm-openclaw) | Coming Soon (Preview) | OpenClaw plugin hooks and session JSONL reader (preview published; full launch pending) |
| [`@windki/arm-hermes`](https://www.npmjs.com/package/@windki/arm-hermes) | Coming Soon (Preview) | Hermes `MemoryProvider` and SQLite `state.db` reader (preview published; full launch pending) |

---

## Roadmap

- [x] Four-level hierarchical Obsidian memory vault with rollover archives
- [x] Background incremental compression (`MemorizerAgent`) and deterministic `ProvenanceVerifier`
- [x] Asynchronous `ArmDaemon`, coalescing `AsyncScheduler`, and `DeltaSynchronizer`
- [x] Local WebUI (`arm ui`) for vault browsing, provenance inspection, telemetry, and configuration
- [x] Production integrations for **DeepSeek Harness (DSH NEXT)**, **Codex CLI**, and **Claude Code**
- [ ] **OpenClaw** full release (coming soon)
- [ ] **Hermes** full release (coming soon)

---

<a id="citation"></a>

## Citation

If you build on ARM in your research or projects, please cite our KDD 2027 paper:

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
