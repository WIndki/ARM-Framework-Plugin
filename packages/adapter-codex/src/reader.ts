import { access, readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  JsonlTrajectoryReader,
  type NativeTrajectoryReader,
} from "@windki/arm-core";
import { z } from "zod";
import { CodexJsonlNormalizer } from "./normalizer";

export interface CodexRolloutResolverOptions {
  readonly codexHome?: string;
}

export class CodexRolloutResolver {
  private readonly cache = new Map<string, string>();
  private readonly codexHome: string;

  constructor(options: CodexRolloutResolverOptions = {}) {
    this.codexHome = path.resolve(
      options.codexHome ??
        process.env.CODEX_HOME ??
        path.join(os.homedir(), ".codex"),
    );
  }

  async resolve(sessionId: string): Promise<string> {
    z.string().trim().min(1).parse(sessionId);
    const cached = this.cache.get(sessionId);
    if (cached) {
      try {
        await access(cached);
        return cached;
      } catch (cause) {
        if (
          !(
            cause instanceof Error &&
            "code" in cause &&
            cause.code === "ENOENT"
          )
        )
          throw cause;
        this.cache.delete(sessionId);
      }
    }
    const sessions = path.join(this.codexHome, "sessions");
    const dates: string[] = [];
    const years = await readdir(sessions, { withFileTypes: true }).catch(
      () => [],
    );
    for (const year of years) {
      if (!year.isDirectory()) continue;
      const months = await readdir(path.join(sessions, year.name), {
        withFileTypes: true,
      }).catch(() => []);
      for (const month of months) {
        if (!month.isDirectory()) continue;
        const days = await readdir(path.join(sessions, year.name, month.name), {
          withFileTypes: true,
        }).catch(() => []);
        for (const day of days)
          if (day.isDirectory())
            dates.push(path.join(sessions, year.name, month.name, day.name));
      }
    }
    const candidates: string[] = [];
    for (const directory of dates) {
      const entries = await readdir(directory, { withFileTypes: true }).catch(
        () => [],
      );
      for (const entry of entries) {
        if (
          entry.isFile() &&
          entry.name.startsWith("rollout-") &&
          entry.name.endsWith(`-${sessionId}.jsonl`)
        )
          candidates.push(path.join(directory, entry.name));
      }
    }
    const result = candidates.sort().at(-1);
    if (!result)
      throw new Error(`Codex rollout was not found for session ${sessionId}`);
    this.cache.set(sessionId, result);
    return result;
  }
}

export interface CodexTrajectoryReaderOptions {
  readonly sourceId?: string;
  readonly sessionId?: string;
  readonly filename?: string;
  readonly codexHome?: string;
}

export async function createCodexTrajectoryReader(
  options: CodexTrajectoryReaderOptions,
): Promise<NativeTrajectoryReader> {
  const sourceId = z
    .string()
    .trim()
    .min(1)
    .parse(options.sourceId ?? options.sessionId ?? "codex");
  const filename =
    options.filename ??
    (options.sessionId === undefined
      ? undefined
      : await new CodexRolloutResolver(
          options.codexHome === undefined
            ? {}
            : { codexHome: options.codexHome },
        ).resolve(options.sessionId));
  if (!filename)
    throw new Error("Codex trajectory filename or sessionId is required");
  return new JsonlTrajectoryReader(
    sourceId,
    path.resolve(filename),
    CodexJsonlNormalizer,
  );
}
