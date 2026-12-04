import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type {
  MemorizerRunInput,
  MemorizerRunner,
  MemorizerRunResult,
} from "@/memorizer/memorizer-runner";
import type { MemorizerTools } from "@/memorizer/tools";
import {
  type JsonlLineNormalizer,
  JsonlTrajectoryReader,
} from "@/trajectory/jsonl-reader";
import { ObsidianVault } from "@/vault/obsidian-vault";

export interface TempWorkspace {
  readonly workspaceRoot: string;
  readonly vault: ObsidianVault;
  cleanup(): Promise<void>;
}

export async function createTempWorkspace(
  options: {
    readonly memoryScope?: "workspace" | "session";
    readonly sessionId?: string;
  } = {},
): Promise<TempWorkspace> {
  const temporaryRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../.tmp",
  );
  await mkdir(temporaryRoot, { recursive: true });
  const workspaceRoot = await mkdtemp(path.join(temporaryRoot, "arm-core-"));
  let vault: ObsidianVault;
  try {
    vault = new ObsidianVault({ workspaceRoot, ...options });
  } catch (cause) {
    await rm(workspaceRoot, { recursive: true, force: true });
    throw cause;
  }
  return {
    workspaceRoot,
    vault,
    cleanup: async () => {
      for (let attempt = 0; attempt < 10; attempt += 1) {
        try {
          await rm(workspaceRoot, { recursive: true, force: true });
          return;
        } catch (cause) {
          if (
            cause !== null &&
            typeof cause === "object" &&
            "code" in cause &&
            cause.code === "EBUSY"
          ) {
            await new Promise((resolve) => setTimeout(resolve, 100));
            continue;
          }
          throw cause;
        }
      }
      await rm(workspaceRoot, { recursive: true, force: true }).catch(
        (cause: unknown) => {
          if (
            cause !== null &&
            typeof cause === "object" &&
            "code" in cause &&
            cause.code === "EBUSY"
          )
            return;
          throw cause;
        },
      );
    },
  };
}

export async function createTestTrajectoryReader(options: {
  readonly workspaceRoot: string;
  readonly sourceId?: string;
  readonly filename?: string;
  readonly records: readonly unknown[];
  readonly normalize?: JsonlLineNormalizer;
}): Promise<JsonlTrajectoryReader> {
  const filename = path.resolve(
    options.workspaceRoot,
    options.filename ?? "transcript.jsonl",
  );
  await mkdir(path.dirname(filename), { recursive: true });
  await writeFile(
    filename,
    options.records
      .flatMap((record) => [JSON.stringify(record), String.fromCharCode(10)])
      .join(""),
    "utf8",
  );
  const normalize: JsonlLineNormalizer =
    options.normalize ??
    ((record) => {
      const value = z
        .object({
          role: z.enum(["user", "assistant", "tool", "system"]),
          text: z.string(),
        })
        .safeParse(record);
      if (!value.success) return null;
      return {
        role: value.data.role,
        parts: [{ type: "text", text: value.data.text }],
      };
    });
  return new JsonlTrajectoryReader(
    options.sourceId ?? options.filename ?? "transcript.jsonl",
    filename,
    normalize,
  );
}

export async function appendTrajectory(
  filename: string,
  content: string,
): Promise<void> {
  await appendFile(filename, content, "utf8");
}

export type MemorizerTestStep = (
  input: MemorizerRunInput,
  tools: MemorizerTools | undefined,
) => Promise<MemorizerRunResult>;

export class ScriptedMemorizerRunner implements MemorizerRunner {
  private next = 0;

  constructor(private readonly steps: readonly MemorizerTestStep[]) {}

  get calls(): number {
    return this.next;
  }

  runBatch(
    input: MemorizerRunInput,
    tools: MemorizerTools | undefined,
  ): Promise<MemorizerRunResult> {
    const step = this.steps[this.next++];
    if (!step) throw new Error(`Unexpected memorizer call: ${this.next}`);
    return step(input, tools);
  }
}
