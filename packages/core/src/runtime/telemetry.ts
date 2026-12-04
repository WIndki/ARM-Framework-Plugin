import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { readOptionalText } from "@/fs/fs-utils";
import { TokenUsageSchema } from "@/memorizer/memorizer-runner";
import { WriterLock } from "./writer-lock";

const count = z.int().nonnegative();
const duration = z.number().nonnegative();
export const TelemetryRecordSchema = z.strictObject({
  timestamp: z.iso.datetime(),
  event: z.enum(["notify", "pull", "batch"]),
  sourceId: z.string().min(1).optional(),
  lineLag: count,
  committedVersionLag: count,
  foregroundHookLatencyMs: duration,
  backgroundBatchLatencyMs: duration,
  verificationPassCount: count,
  verificationRejectCount: count,
  retryCount: count,
  tokens: TokenUsageSchema,
  outcome: z.enum(["ok", "rejected", "failed"]),
});
export type TelemetryRecord = z.infer<typeof TelemetryRecordSchema>;
const emptyTokenUsage = {
  input: 0,
  output: 0,
  cachedInput: 0,
  reasoning: 0,
};

export class TelemetryCollector {
  private readonly filename: string;
  private readonly lock: WriterLock;
  constructor(private readonly directory: string) {
    this.filename = path.join(directory, "telemetry.jsonl");
    this.lock = new WriterLock(path.join(directory, "telemetry.lock"));
  }

  async append(
    event: TelemetryRecord["event"],
    fields: Partial<Omit<TelemetryRecord, "timestamp" | "event">> = {},
  ): Promise<void> {
    const record = TelemetryRecordSchema.parse({
      timestamp: new Date().toISOString(),
      event,
      lineLag: 0,
      committedVersionLag: 0,
      foregroundHookLatencyMs: 0,
      backgroundBatchLatencyMs: 0,
      verificationPassCount: 0,
      verificationRejectCount: 0,
      retryCount: 0,
      tokens: emptyTokenUsage,
      outcome: "ok",
      ...fields,
    });
    await this.lock.run(async () => {
      await mkdir(this.directory, { recursive: true });
      await appendFile(this.filename, JSON.stringify(record) + "\n", {
        encoding: "utf8",
        mode: 0o600,
      });
    });
  }

  read(): Promise<TelemetryRecord[]> {
    return this.lock.run(async () => {
      const text = await readOptionalText(this.filename);
      return (text ?? "")
        .split("\n")
        .filter(Boolean)
        .map((line) => TelemetryRecordSchema.parse(JSON.parse(line)));
    });
  }
}
