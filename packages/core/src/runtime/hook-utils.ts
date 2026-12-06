import { Buffer } from "node:buffer";
import type { Readable } from "node:stream";
import { z } from "zod";
import { TimeoutMsSchema } from "@/types/request";
import { resolveArmCliEntrypoint } from "./arm-command";
import { ArmDaemonClient } from "./daemon-client";
import { sanitizeErrorMessage } from "./error-sanitize";

const MAX_HOOK_BYTES = 2 * 1024 * 1024;

export function hookDeltaOutput(delta: string | null) {
  return delta === null
    ? {}
    : {
        hookSpecificOutput: {
          hookEventName: "UserPromptSubmit",
          additionalContext: delta,
        },
      };
}

export async function readBoundedJsonInput(
  stream: Readable,
  timeoutMs = 5000,
  maxBytes = MAX_HOOK_BYTES,
): Promise<unknown> {
  TimeoutMsSchema.parse(timeoutMs);
  z.int().positive().parse(maxBytes);
  const read = (async () => {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of stream.iterator({ destroyOnReturn: false })) {
      const buffer = Buffer.from(chunk);
      size += buffer.length;
      if (size > maxBytes)
        throw new RangeError(
          `Hook input exceeds ${maxBytes / 1024} KiB byte limit`,
        );
      chunks.push(buffer);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  })();
  // 超时销毁流后保留内部读取分支的异常吞并，防止变成未捕获 Promise 拒绝。
  void read.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      read,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error("Timed out reading hook stdin"));
          stream.destroy();
        }, timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function readHookJsonInput(
  stream: Readable,
  argument?: string,
  timeoutMs?: number,
): Promise<unknown> {
  if (argument === undefined) return readBoundedJsonInput(stream, timeoutMs);
  if (Buffer.byteLength(argument) > MAX_HOOK_BYTES)
    throw new RangeError("Hook input exceeds 2048 KiB byte limit");
  return JSON.parse(argument) as unknown;
}

export async function runDaemonHookProcess<
  Action extends string,
  Input,
>(options: {
  pluginRoot: string;
  action: z.ZodType<Action>;
  input: z.ZodType<Input>;
  execute: (
    action: Action,
    input: Input,
    client: ArmDaemonClient,
  ) => Promise<ReturnType<typeof hookDeltaOutput> | { ok: true }>;
}): Promise<void> {
  try {
    const action = options.action.parse(process.argv[2]);
    const input = options.input.parse(
      await readHookJsonInput(process.stdin, process.argv[3]),
    );
    const client = new ArmDaemonClient({
      entrypoint: () => resolveArmCliEntrypoint(options.pluginRoot),
    });
    const output = await options.execute(action, input, client);
    if ("hookSpecificOutput" in output)
      process.stdout.write(JSON.stringify(output));
  } catch (cause) {
    process.stderr.write(
      `${JSON.stringify({ error: sanitizeErrorMessage(cause) })}\n`,
    );
    process.exitCode = 1;
  }
}
