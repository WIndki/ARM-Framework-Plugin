import path from "node:path";
import {
  JsonlTrajectoryReader,
  type NativeTrajectoryReader,
} from "@windki/arm-core";
import { z } from "zod";
import { CodexJsonlNormalizer } from "./normalizer";
import { CodexRolloutResolver } from "./rollout-resolver";

export {
  CodexRolloutResolver,
  type CodexRolloutResolverOptions,
} from "./rollout-resolver";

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
