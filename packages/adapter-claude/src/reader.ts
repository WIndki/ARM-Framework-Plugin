import path from "node:path";
import {
  JsonlTrajectoryReader,
  type NativeTrajectoryReader,
  normalizeStandardMessageRecord,
} from "@windki/arm-core";

export interface ClaudeTrajectoryReaderOptions {
  readonly sourceId: string;
  readonly transcriptPath: string;
}
export function createClaudeTrajectoryReader(
  options: ClaudeTrajectoryReaderOptions,
): NativeTrajectoryReader {
  return new JsonlTrajectoryReader(
    options.sourceId,
    path.resolve(options.transcriptPath),
    normalizeStandardMessageRecord,
  );
}
