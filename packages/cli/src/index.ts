import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { parseArgs } from "node:util";
import { createClaudeTrajectoryReader } from "@windki/arm-claude";
import { createCodexTrajectoryReader } from "@windki/arm-codex";
import {
  ArmConfigOverridesSchema,
  ArmDaemon,
  ArmDaemonClient,
  ArmRuntime,
  loadArmConfig,
  loadArmConfigOverrides,
  resolveStateRoot,
  saveArmConfig,
} from "@windki/arm-core";
import { createDshTrajectoryReader } from "@windki/arm-dsh";
import { createHermesTrajectoryReader } from "@windki/arm-hermes";
import { ArmWebUiServer } from "@windki/arm-webui";
import { z } from "zod";
import { openBrowser } from "./browser";
import {
  createDefaultHookRegistry,
  type HookRegistry,
  readHookStdin,
} from "./hooks";
import {
  type InstallEnvironment,
  InstallScopeSchema,
  InstallTargetSchema,
  runInstallCommand,
} from "./install";

export { openBrowser } from "./browser";
export {
  createDefaultHookRegistry,
  HookRegistry,
  readHookStdin,
} from "./hooks";
export {
  type CommandExecution,
  type InstallCommandOptions,
  type InstallEnvironment,
  type InstallHost,
  type InstallHostReport,
  InstallHostSchema,
  type InstallScope,
  InstallScopeSchema,
  type InstallSummary,
  type InstallTarget,
  InstallTargetSchema,
  resolvePackageDir,
  runInstallCommand,
} from "./install";

const help = [
  "Usage: arm <command>",
  "",
  "  install <dsh|codex|claude|openclaw|hermes|all> [--scope user|workspace] [--profile <name>] [--workspace <dir>] [--dry-run] [--no-ui]",
  "  uninstall <dsh|codex|claude|openclaw|hermes|all> [--scope user|workspace] [--profile <name>] [--workspace <dir>] [--dry-run]",
  "  daemon [start|serve|stop|status]",
  "  hook <host> <pull|notify|drain>",
  "  status [--workspace <dir>] [--session <id>]",
  "  drain [--workspace <dir>] [--session <id>] [--timeout <ms>]",
  "  verify [--workspace <dir>] [--session <id>]",
  "  config [show|get <key>|set <key> <value>] [--workspace <dir>]",
  "  ui [--port <n>] [--workspace <dir>] [--open]",
  "  --help | --version",
].join("\n");
const nonEmptyInt = z.string().regex(/^\d+$/u).transform(Number);
const timeoutSchema = nonEmptyInt.pipe(
  z.number().int().positive().max(2_147_483_647),
);
const portSchema = nonEmptyInt.pipe(z.number().int().min(0).max(65535));
const sessionSchema = z.string().regex(/^[A-Za-z0-9_-]+$/u);
const packageConfig = z.object({ version: z.string() });

export interface CliOptions {
  readonly entrypoint?: string;
  readonly stateRoot?: string;
  readonly cwd?: string;
  readonly stdin?: Readable;
  readonly stdout?: (value: string) => void;
  readonly hooks?: HookRegistry;
  readonly installEnv?: InstallEnvironment;
  readonly openUrl?: (url: string) => Promise<void>;
}

async function serveWebUi(
  options: {
    workspaceRoot: string;
    stateRoot: string;
    port?: number;
    open: boolean;
    openUrl?: (url: string) => Promise<void>;
  },
  write: (value: string) => void,
): Promise<void> {
  const webUi = new ArmWebUiServer({
    workspaceRoot: options.workspaceRoot,
    stateRoot: options.stateRoot,
    ...(options.port !== undefined ? { port: options.port } : {}),
  });
  const url = await webUi.start();
  write(url);
  if (options.open) {
    await (options.openUrl ?? openBrowser)(url).catch(() => undefined);
  }
  await new Promise<void>((resolve, reject) => {
    const close = () => {
      process.removeListener("SIGINT", close);
      process.removeListener("SIGTERM", close);
      void webUi.close().then(resolve, reject);
    };
    process.once("SIGINT", close);
    process.once("SIGTERM", close);
  });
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
      scope: { type: "string" },
      profile: { type: "string" },
      "dry-run": { type: "boolean" },
      "no-ui": { type: "boolean" },
      open: { type: "boolean" },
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
  const port = portSchema.optional().parse(parsed.values.port);
  const client = new ArmDaemonClient({
    stateRoot,
    ...(options.entrypoint !== undefined && { entrypoint: options.entrypoint }),
  });
  switch (command) {
    case "install":
    case "uninstall": {
      if (rest.length) throw new Error(`Unexpected ${command} arguments`);
      const target = InstallTargetSchema.parse(action ?? "all");
      const installScope = InstallScopeSchema.parse(
        parsed.values.scope ?? "user",
      );
      const dryRun = parsed.values["dry-run"] ?? false;
      const noUi = parsed.values["no-ui"] ?? false;
      const summary = await runInstallCommand({
        action: command,
        target,
        scope: installScope,
        workspaceRoot,
        ...(parsed.values.profile !== undefined && {
          profile: parsed.values.profile,
        }),
        dryRun,
        env: { stateRoot, ...options.installEnv },
      });
      print(summary);
      if (command === "install" && !dryRun && !noUi && summary.needsConfig) {
        await serveWebUi(
          {
            workspaceRoot,
            stateRoot,
            ...(port !== undefined && { port }),
            open: true,
            ...(options.openUrl !== undefined && {
              openUrl: options.openUrl,
            }),
          },
          write,
        );
      }
      return 0;
    }
    case "ui": {
      if (action !== undefined || rest.length)
        throw new Error("Unexpected ui command arguments");
      await serveWebUi(
        {
          workspaceRoot,
          stateRoot,
          ...(port !== undefined && { port }),
          open: parsed.values.open ?? false,
          ...(options.openUrl !== undefined && {
            openUrl: options.openUrl,
          }),
        },
        write,
      );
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
        daemon.registerReaderFactory("dsh", async (input) =>
          createDshTrajectoryReader({
            sourceId: input.sourceId,
            filename: input.filename,
          }),
        );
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
      if (command === "status") {
        const status = await runtime.status();
        print({
          ...status,
          diagnostics: { ...status.diagnostics, daemonRunning: false },
        });
      } else {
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
