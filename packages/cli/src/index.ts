import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { parseArgs } from "node:util";
import { createClaudeTrajectoryReader } from "@arm/adapter-claude";
import { createCodexTrajectoryReader } from "@arm/adapter-codex";
import { createHermesTrajectoryReader } from "@arm/adapter-hermes";
import {
  ArmConfigOverridesSchema,
  ArmDaemon,
  ArmDaemonClient,
  ArmRuntime,
  loadArmConfig,
  loadArmConfigOverrides,
  resolveStateRoot,
  saveArmConfig,
} from "@arm/core";
import { ArmWebUiServer } from "@arm/webui";
import { z } from "zod";
import {
  createDefaultHookRegistry,
  type HookRegistry,
  readHookStdin,
} from "./hooks";

export {
  createDefaultHookRegistry,
  HookRegistry,
  readHookStdin,
} from "./hooks";

const help = [
  "Usage: arm <command>",
  "",
  "  daemon [start|serve|stop|status]",
  "  hook <host> <pull|notify|drain>",
  "  status [--workspace <dir>] [--session <id>]",
  "  drain [--workspace <dir>] [--session <id>] [--timeout <ms>]",
  "  verify [--workspace <dir>] [--session <id>]",
  "  config [show|get <key>|set <key> <value>] [--workspace <dir>]",
  "  ui [--port <n>] [--workspace <dir>]",
  "  --help | --version",
].join("\n");
const timeoutSchema = z.coerce.number().int().positive().max(2_147_483_647);
const sessionSchema = z.string().regex(/^[A-Za-z0-9_-]+$/u);
const packageConfig = z.object({ version: z.string() });

export interface CliOptions {
  readonly entrypoint?: string;
  readonly stateRoot?: string;
  readonly cwd?: string;
  readonly stdin?: Readable;
  readonly stdout?: (value: string) => void;
  readonly hooks?: HookRegistry;
}

export async function runCli(
  args: readonly string[],
  options: CliOptions = {},
): Promise<number> {
  const write =
    options.stdout ?? ((value) => process.stdout.write(`${value}\n`));
  const print = (value: unknown) => write(JSON.stringify(value, null, 2));
  const parsed = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" },
      version: { type: "boolean" },
      workspace: { type: "string" },
      session: { type: "string" },
      timeout: { type: "string" },
      port: { type: "string" },
    },
  });
  const [command, action, ...rest] = parsed.positionals;
  if (parsed.values.help || (!command && !parsed.values.version)) {
    write(help);
    return 0;
  }
  if (parsed.values.version) {
    const metadata = packageConfig.parse(
      JSON.parse(
        await readFile(new URL("../package.json", import.meta.url), "utf8"),
      ),
    );
    write(metadata.version);
    return 0;
  }
  const stateRoot = options.stateRoot ?? resolveStateRoot();
  const workspaceRoot = path.resolve(
    options.cwd ?? process.cwd(),
    parsed.values.workspace ?? ".",
  );
  const sessionId = sessionSchema.optional().parse(parsed.values.session);
  const scope = {
    workspaceRoot,
    ...(sessionId !== undefined && { sessionId }),
  };
  const timeout = timeoutSchema.optional().parse(parsed.values.timeout);
  const port = z.coerce
    .number()
    .int()
    .min(0)
    .max(65535)
    .optional()
    .parse(parsed.values.port);
  const client = new ArmDaemonClient({
    stateRoot,
    ...(options.entrypoint !== undefined && { entrypoint: options.entrypoint }),
  });
  switch (command) {
    case "ui": {
      if (action !== undefined || rest.length)
        throw new Error("Unexpected ui command arguments");
      const webUi = new ArmWebUiServer({
        workspaceRoot,
        stateRoot,
        ...(port !== undefined ? { port } : {}),
      });
      const url = await webUi.start();
      write(url);
      await new Promise<void>((resolve, reject) => {
        const close = () => {
          process.removeListener("SIGINT", close);
          process.removeListener("SIGTERM", close);
          void webUi.close().then(resolve, reject);
        };
        process.once("SIGINT", close);
        process.once("SIGTERM", close);
      });
      return 0;
    }
    case "daemon": {
      if (rest.length) throw new Error("Unexpected daemon arguments");
      const operation = z
        .enum(["start", "serve", "stop", "status"])
        .parse(action ?? "status");
      if (operation === "serve") {
        const idle = timeoutSchema
          .optional()
          .parse(process.env.ARM_DAEMON_IDLE_MS);
        const daemon = new ArmDaemon(stateRoot, idle);
        daemon.registerReaderFactory("claude", async (input) =>
          createClaudeTrajectoryReader({
            sourceId: input.sourceId,
            transcriptPath: input.filename,
          }),
        );
        daemon.registerReaderFactory("codex", async (input) =>
          createCodexTrajectoryReader({
            sourceId: input.sourceId,
            filename: input.filename,
          }),
        );
        daemon.registerReaderFactory("hermes", async (input) =>
          createHermesTrajectoryReader({
            sourceId: input.sourceId,
            sessionId: input.readerOptions?.sessionId ?? input.sourceId,
            ...(input.readerOptions?.dbPath !== undefined
              ? { dbPath: input.readerOptions.dbPath }
              : input.filename !== "state.db"
                ? { dbPath: path.resolve(input.workspaceRoot, input.filename) }
                : {}),
          }),
        );
        await daemon.start();
      } else if (operation === "stop") {
        print({ stopped: await client.stop() });
      } else {
        const info =
          operation === "start" ? await client.start() : await client.status();
        print(
          info
            ? { running: true, pid: info.pid, port: info.port }
            : { running: false },
        );
      }
      return 0;
    }
    case "hook": {
      const host = z
        .string()
        .min(1)
        .regex(/^[^:]+$/u)
        .parse(action);
      if (rest.length > 2) throw new Error("Unexpected hook arguments");
      const event = z.string().min(1).parse(rest[0]);
      const payload: unknown =
        rest[1] !== undefined
          ? JSON.parse(rest[1])
          : await readHookStdin(options.stdin ?? process.stdin, timeout);
      print(
        await (options.hooks ?? createDefaultHookRegistry()).run(
          host,
          event,
          payload,
          client,
        ),
      );
      return 0;
    }
    case "status":
    case "verify":
    case "drain": {
      if (action !== undefined) throw new Error("Unexpected command arguments");
      if (command === "status") {
        const live = await client.runtimeStatus(scope);
        if (live) {
          print(live);
          return 0;
        }
      }
      if (command === "drain" && (await client.status())) {
        await client.drain({
          ...scope,
          ...(timeout !== undefined && { timeoutMs: timeout }),
        });
        print({ ok: true });
        return 0;
      }
      const runtime = await ArmRuntime.create({ ...scope, stateRoot });
      if (command === "verify") {
        const result = await runtime.verify();
        print(result);
        return result.valid ? 0 : 1;
      }
      if (command === "status") print(await runtime.status());
      else {
        await runtime.drain(timeout);
        print({ ok: true });
      }
      return 0;
    }
    case "config": {
      const operation = z.enum(["show", "get", "set"]).parse(action ?? "show");
      if (operation === "set") {
        const [key, raw] = z
          .tuple([ArmConfigOverridesSchema.keyof(), z.string()])
          .parse(rest);
        const target =
          parsed.values.workspace === undefined
            ? { stateRoot }
            : { workspaceRoot };
        const current = await loadArmConfigOverrides(target);
        const direct = ArmConfigOverridesSchema.shape[key].safeParse(raw);
        const value: unknown = direct.success ? direct.data : JSON.parse(raw);
        await saveArmConfig(
          target,
          ArmConfigOverridesSchema.parse({ ...current, [key]: value }),
        );
      } else {
        const config = await loadArmConfig(workspaceRoot, stateRoot);
        const masked = {
          ...config,
          ...(config.apiKey !== undefined && { apiKey: "***" }),
        };
        if (operation === "get")
          print(
            masked[
              z.tuple([ArmConfigOverridesSchema.keyof()]).parse(rest)[0]
            ] ?? null,
          );
        else {
          z.tuple([]).parse(rest);
          print(masked);
        }
      }
      return 0;
    }
    default:
      throw new Error(`Unknown command: ${command}`);
  }
}
