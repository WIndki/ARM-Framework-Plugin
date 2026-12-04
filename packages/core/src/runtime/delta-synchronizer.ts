import path from "node:path";
import { z } from "zod";
import { memoryVersion } from "@/harness/arm-harness";
import type { SemanticChange } from "@/types/domain";
import type { ObsidianVault } from "@/vault/obsidian-vault";
import type { SemanticChangelog } from "./semantic-changelog";
import type { StateStore } from "./state-store";
import type { TelemetryCollector } from "./telemetry";

function priority(change: SemanticChange): number {
  if (change.status === "active") return 0;
  if (change.status === "superseded" || change.status === "contradicted")
    return 1;
  return 2;
}

export class DeltaSynchronizer {
  constructor(
    private readonly vault: ObsidianVault,
    private readonly state: StateStore,
    private readonly changelog: SemanticChangelog,
    private readonly telemetry: TelemetryCollector,
    private readonly maxChars = 6000,
  ) {}

  async pullDelta(host: string, sessionId: string): Promise<string | null> {
    z.string()
      .min(1)
      .regex(/^[^:]+$/u)
      .parse(host);
    z.string().min(1).parse(sessionId);
    const key = host + ":" + sessionId;
    const started = performance.now();
    const { delta, lag } = await this.state.transaction(async (state) => {
      const from = state.syncCursors[key] ?? 0;
      const to = state.committedVersion;
      if (from === to) return { delta: null, lag: 0 };
      let changes: SemanticChange[];
      if (from === 0) {
        const snapshot = await this.vault.readSnapshot();
        if (memoryVersion(snapshot.activeContent) !== to)
          throw new Error("Memory version differs from scheduler state");
        changes = this.vault
          .parse(snapshot.activeContent)
          .semantics.filter((block) => block.status === "active")
          .map(({ id, text }) => ({ id, text, status: "active" }));
      } else {
        const folded = new Map<string, SemanticChange>();
        const entries = (await this.changelog.read()).filter(
          ({ version }) => version > from && version <= to,
        );
        if (
          entries.length !== to - from ||
          entries.some(({ version }, index) => version !== from + index + 1)
        )
          throw new Error("Semantic changelog has a version gap");
        for (const entry of entries)
          for (const change of entry.changes) {
            folded.delete(change.id);
            folded.set(change.id, change);
          }
        changes = [...folded.values()];
      }
      const delta = this.render(from, to, changes);
      state.syncCursors[key] = to;
      return { delta, lag: to - from };
    });
    await this.telemetry.append("pull", {
      committedVersionLag: lag,
      foregroundHookLatencyMs: performance.now() - started,
    });
    return delta;
  }

  private render(
    from: number,
    to: number,
    changes: SemanticChange[],
  ): string | null {
    if (!changes.length) return null;
    const memoryPath = path
      .relative(this.vault.workspaceRoot, this.vault.activeFilename)
      .replaceAll("\\", "/");
    const start = "<!-- arm:delta:start version=" + to + " -->\n";
    const end = "\n<!-- arm:delta:end -->";
    const header =
      "[ARM Memory Update · " +
      memoryPath +
      " (v" +
      from +
      " → v" +
      to +
      ")]\n";
    const hint = "\nSee " + memoryPath + " for full memory and sources.";
    if (start.length + end.length > this.maxChars) return null;
    const available = this.maxChars - start.length - end.length;
    if (header.length + hint.length > available)
      return start + hint.trimStart().slice(0, available) + end;
    let body = header;
    const ordered = changes
      .reverse()
      .sort((left, right) => priority(left) - priority(right));
    for (const change of ordered) {
      const line =
        "- " +
        change.text.replaceAll("<!-- arm:delta:", "&lt;!-- arm:delta:") +
        "\n";
      if (body.length + line.length + hint.length <= available) body += line;
    }
    return start + body.trimEnd() + hint + end;
  }
}
