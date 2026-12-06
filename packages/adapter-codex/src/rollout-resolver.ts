import { readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { hasErrorCode, SessionIdSchema } from "@windki/arm-core/daemon-client";

export interface CodexRolloutResolverOptions {
  readonly codexHome?: string;
}

export class CodexRolloutResolver {
  private readonly codexHome: string;

  constructor(options: CodexRolloutResolverOptions = {}) {
    this.codexHome = path.resolve(
      options.codexHome ??
        process.env.CODEX_HOME ??
        path.join(os.homedir(), ".codex"),
    );
  }

  async resolve(sessionId: string): Promise<string> {
    SessionIdSchema.parse(sessionId);
    const filename = await this.findRollout(
      path.join(this.codexHome, "sessions"),
      `-${sessionId}.jsonl`,
      3,
    );
    if (filename) return filename;
    throw new Error(`Codex rollout was not found for session ${sessionId}`);
  }

  private async findRollout(
    directory: string,
    suffix: string,
    depth: number,
  ): Promise<string | undefined> {
    const entries = await readdir(directory, { withFileTypes: true }).catch(
      (cause: unknown) => {
        if (hasErrorCode(cause, "ENOENT")) return [];
        throw cause;
      },
    );
    entries.sort((left, right) => right.name.localeCompare(left.name));
    if (depth === 0) {
      const entry = entries.find(
        (entry) =>
          entry.isFile() &&
          entry.name.startsWith("rollout-") &&
          entry.name.endsWith(suffix),
      );
      return entry && path.join(directory, entry.name);
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const found = await this.findRollout(
        path.join(directory, entry.name),
        suffix,
        depth - 1,
      );
      if (found) return found;
    }
  }
}
