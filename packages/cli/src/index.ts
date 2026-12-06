import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  ArmConfigOverridesSchema,
  ArmDaemon,
  ArmDaemonClient,
  drainWorkspace,
  HostIdSchema,
  hasErrorCode,
  loadArmConfig,
  loadArmConfigOverrides,
  readWorkspaceStatus,
  resolveStateRoot,
  SessionIdSchema,
  saveArmConfig,
  TimeoutMsSchema,
  verifyWorkspaceReadonly,
} from "@windki/arm-core";
import { z } from "zod";
import { openBrowser } from "./browser";
import {
  formatConfigEntry,
  formatConfigUpdate,
  formatDaemon,
  formatDaemonStop,
  formatInstallProgress,
  formatInstallSummary,
  formatStatus,
  formatVerification,
  formatWebUi,
} from "./format";
import type { HookRegistry } from "./hooks";
import {
  type InstallEnvironment,
  InstallScopeSchema,
  InstallTargetSchema,
  runInstallCommand,
} from "./install/index";

export { openBrowser } from "./browser";
export { formatCliError } from "./format";
export { createDefaultHookRegistry, HookRegistry } from "./hooks";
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
} from "./install/index";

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
  "  config [show|get <key>|set <key> <value>|unset <key>] [--workspace <dir>]",
  "  ui [--port <n>] [--workspace <dir>] [--open]",
  "  --json    Use machine-readable output in a terminal.",
  "  --help | --version",
].join("\n");
const nonEmptyInt = z.string().regex(/^\d+$/u).transform(Number);
const timeoutSchema = nonEmptyInt.pipe(TimeoutMsSchema);
const portSchema = nonEmptyInt.pipe(z.int().min(0).max(65535));
const packageConfig = z.object({ version: z.string() });
const configOperationSchema = z.enum(["show", "get", "set", "unset"]);
const configKeyArgs = z.tuple([ArmConfigOverridesSchema.keyof()]);
const configSetArgs = z.tuple([ArmConfigOverridesSchema.keyof(), z.string()]);
const configShowArgs = z.tuple([]);
const hookUsage = "Usage: arm hook <host> <pull|notify|drain>";

function parseCliInput<T>(
  schema: z.ZodType<T>,
  input: unknown,
  message: string,
): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new Error(message);
  return result.data;
}

export interface CliOptions {
  readonly entrypoint?: string;
  readonly stateRoot?: string;
  readonly cwd?: string;
  readonly stdin?: Readable;
  readonly write?: (value: string) => void;
  readonly stdout?: (value: string) => void;
  readonly stderr?: (value: string) => void;
  readonly interactive?: boolean;
  readonly hooks?: HookRegistry;
  readonly installEnv?: InstallEnvironment;
  readonly openUrl?: (url: string) => Promise<void>;
}

async function serveWebUi(
  options: {
    workspaceRoot: string;
    stateRoot: string;
    port?: number;
    retryDefaultPort?: boolean;
    open: boolean;
    openUrl?: (url: string) => Promise<void>;
  },
  write: (value: string) => void,
): Promise<void> {
  const { ArmWebUiServer } = await import("@windki/arm-webui");
  const createWebUi = (port: number | undefined) =>
    new ArmWebUiServer({
      workspaceRoot: options.workspaceRoot,
      stateRoot: options.stateRoot,
      ...(port !== undefined && { port }),
    });
  let webUi = createWebUi(options.port);
  const url = await webUi.start().catch((cause: unknown) => {
    if (
      !options.retryDefaultPort ||
      options.port !== undefined ||
      !hasErrorCode(cause, "EADDRINUSE")
    )
      throw cause;
    webUi = createWebUi(0);
    return webUi.start();
  });
  const stopped = new Promise<void>((resolve, reject) => {
    const close = () => {
      process.removeListener("SIGINT", close);
      process.removeListener("SIGTERM", close);
      void webUi.close().then(resolve, reject);
    };
    process.once("SIGINT", close);
    process.once("SIGTERM", close);
  });
  write(url);
  if (options.open) {
    await (options.openUrl ?? openBrowser)(url).catch(() => undefined);
  }
  await stopped;
}

export async function runCli(
  args: readonly string[],
  options: CliOptions = {},
): Promise<number> {
  const output = options.write ?? options.stdout;
  const write = output ?? ((value) => process.stdout.write(`${value}\n`));
  const stderr =
    options.stderr ?? ((value) => process.stderr.write(`${value}\n`));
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
      json: { type: "boolean" },
    },
  });
  const [command, action, ...rest] = parsed.positionals;
  const human =
    (options.interactive ??
      (output === undefined && Boolean(process.stdout.isTTY))) &&
    !parsed.values.json;
  const writeResult = <T>(value: T, format: (value: T) => string) => {
    if (human) write(format(value));
    else print(value);
  };
  const writeUiUrl = (url: string) => {
    if (parsed.values.json) write(JSON.stringify({ url }));
    else write(human ? formatWebUi(url) : url);
  };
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
  const stateRoot =
    options.stateRoot ??
    options.installEnv?.stateRoot ??
    resolveStateRoot(options.installEnv?.env);
  const workspaceRoot = path.resolve(
    options.cwd ?? process.cwd(),
    parsed.values.workspace ?? ".",
  );
  const sessionId = parseCliInput(
    SessionIdSchema.optional(),
    parsed.values.session,
    "--session must contain only letters (A-Z, a-z), digits, underscores, or hyphens.",
  );
  const scope = {
    workspaceRoot,
    ...(sessionId !== undefined && { sessionId }),
  };
  const timeout = parseCliInput(
    timeoutSchema.optional(),
    parsed.values.timeout,
    "--timeout must be a positive whole number of milliseconds within the supported range.",
  );
  const port = parseCliInput(
    portSchema.optional(),
    parsed.values.port,
    "--port must be a whole number from 0 to 65535.",
  );
  const client = new ArmDaemonClient({
    stateRoot,
    ...(options.entrypoint !== undefined && { entrypoint: options.entrypoint }),
  });
  switch (command) {
    case "install":
    case "uninstall": {
      if (rest.length) throw new Error(`Unexpected ${command} arguments`);
      const target = parseCliInput(
        InstallTargetSchema,
        action ?? "all",
        `Usage: arm ${command} <${InstallTargetSchema.options.join("|")}>`,
      );
      const installScope = parseCliInput(
        InstallScopeSchema,
        parsed.values.scope ?? "user",
        `--scope must be one of ${InstallScopeSchema.options.join(", ")}.`,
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
        env: { ...options.installEnv, stateRoot },
        ...(human && {
          onProgress: (step) => stderr(formatInstallProgress(step)),
        }),
      });
      const failed = summary.results.some(({ status }) => status === "failed");
      const openUi =
        command === "install" &&
        !dryRun &&
        !noUi &&
        !failed &&
        summary.needsConfig &&
        ((human && process.stdout.isTTY) ||
          port !== undefined ||
          options.openUrl !== undefined);
      writeResult(summary, (result) => formatInstallSummary(result, openUi));
      if (openUi) {
        await serveWebUi(
          {
            workspaceRoot,
            stateRoot,
            ...(port !== undefined && { port }),
            retryDefaultPort: true,
            open: true,
            ...(options.openUrl !== undefined && {
              openUrl: options.openUrl,
            }),
          },
          (url) => stderr(human ? formatWebUi(url) : url),
        );
      }
      return failed ? 1 : 0;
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
        writeUiUrl,
      );
      return 0;
    }
    case "daemon": {
      if (rest.length) throw new Error("Unexpected daemon arguments");
      const operation = parseCliInput(
        z.enum(["start", "serve", "stop", "status"]),
        action ?? "status",
        "Usage: arm daemon [start|serve|stop|status]",
      );
      if (operation === "serve") {
        const [
          { createClaudeTrajectoryReader },
          { createCodexTrajectoryReader },
          { createDshTrajectoryReader },
          { createHermesTrajectoryReader },
          { createOpenClawTrajectoryReader },
        ] = await Promise.all([
          import("@windki/arm-claude"),
          import("@windki/arm-codex"),
          import("@windki/arm-dsh"),
          import("@windki/arm-hermes"),
          import("@windki/arm-openclaw"),
        ]);
        const idle = timeoutSchema
          .optional()
          .parse(process.env.ARM_DAEMON_IDLE_MS);
        const daemon = new ArmDaemon(stateRoot, idle);
        daemon.registerReaderFactory("dsh", async (input) =>
          createDshTrajectoryReader({
            sourceId: input.sourceId,
            filename: path.resolve(input.workspaceRoot, input.filename),
          }),
        );
        daemon.registerReaderFactory("claude", async (input) =>
          createClaudeTrajectoryReader({
            sourceId: input.sourceId,
            transcriptPath: path.resolve(input.workspaceRoot, input.filename),
          }),
        );
        daemon.registerReaderFactory("codex", async (input) =>
          createCodexTrajectoryReader({
            sourceId: input.sourceId,
            filename: path.resolve(input.workspaceRoot, input.filename),
          }),
        );
        daemon.registerReaderFactory("openclaw", (input) =>
          createOpenClawTrajectoryReader({
            sourceId: input.sourceId,
            sessionFile: path.resolve(input.workspaceRoot, input.filename),
          }),
        );
        daemon.registerReaderFactory("hermes", (input) =>
          createHermesTrajectoryReader({
            sourceId: input.sourceId,
            sessionId:
              input.readerOptions?.sessionId ??
              input.sourceId.replace(/^state\.db#session:/u, ""),
            ...(input.readerOptions?.dbPath !== undefined
              ? {
                  dbPath: path.resolve(
                    input.workspaceRoot,
                    input.readerOptions.dbPath,
                  ),
                }
              : input.filename !== "state.db"
                ? { dbPath: path.resolve(input.workspaceRoot, input.filename) }
                : {}),
          }),
        );
        await daemon.start();
        const shutdown = async (signal: AbortSignal) => {
          try {
            while (!signal.aborted) {
              if (await daemon.stop(2000, signal)) return;
              await delay(50, undefined, { signal });
            }
          } catch (cause) {
            process.emitWarning(String(cause));
          }
          await daemon.stop(500, undefined, { force: true });
        };
        let stopping = false;
        const onSignal = () => {
          if (stopping) return;
          stopping = true;
          void shutdown(AbortSignal.timeout(10_000)).catch((cause: unknown) => {
            stopping = false;
            process.emitWarning(String(cause));
            process.exitCode = 1;
          });
        };
        process.on("SIGINT", onSignal);
        process.on("SIGTERM", onSignal);
        daemon.stoppedSignal.addEventListener(
          "abort",
          () => {
            process.off("SIGINT", onSignal);
            process.off("SIGTERM", onSignal);
          },
          { once: true },
        );
      } else if (operation === "stop") {
        const stopped = await client.stop();
        const running = human && !stopped && Boolean(await client.status());
        writeResult({ stopped }, () => formatDaemonStop(stopped, running));
      } else {
        const info =
          operation === "start" ? await client.start() : await client.status();
        writeResult(
          info
            ? { running: true, pid: info.pid, port: info.port }
            : { running: false },
          () => formatDaemon(info),
        );
      }
      return 0;
    }
    case "hook": {
      if (rest.length > 2) throw new Error("Unexpected hook arguments");
      const host = parseCliInput(
        HostIdSchema,
        action,
        `${hookUsage} (hosts: ${HostIdSchema.options.join(", ")}).`,
      );
      const event = parseCliInput(z.string().min(1), rest[0], hookUsage);
      const { readHookJsonInput } = await import(
        "@windki/arm-core/daemon-client"
      );
      const payload = await readHookJsonInput(
        options.stdin ?? process.stdin,
        rest[1],
        timeout,
      );
      const hooks =
        options.hooks ?? (await import("./hooks")).createDefaultHookRegistry();
      print(await hooks.run(host, event, payload, client));
      return 0;
    }
    case "status":
    case "verify":
    case "drain": {
      if (action !== undefined) throw new Error("Unexpected command arguments");
      if (command === "status") {
        const live = await client.runtimeStatus(scope);
        const config = human
          ? await loadArmConfig(workspaceRoot, stateRoot)
          : undefined;
        const status =
          live ??
          (await readWorkspaceStatus({
            ...scope,
            stateRoot,
            daemonRunning: false,
            ...(config && { config }),
          }));
        if (config)
          write(
            formatStatus(status, workspaceRoot, config.memoryScope, sessionId),
          );
        else print(status);
        return 0;
      }
      if (command === "verify") {
        const result = await verifyWorkspaceReadonly({ ...scope, stateRoot });
        writeResult(result, formatVerification);
        return result.valid ? 0 : 1;
      }
      if (human) stderr("Draining background memorizer...");
      await drainWorkspace(
        {
          ...scope,
          stateRoot,
          ...(timeout !== undefined && { timeoutMs: timeout }),
        },
        client,
      );
      writeResult({ ok: true }, () => "✓ Background memorizer drained");
      return 0;
    }
    case "config": {
      const operation = parseCliInput(
        configOperationSchema,
        action ?? "show",
        "Usage: arm config [show|get <key>|set <key> <value>|unset <key>]",
      );
      const target =
        parsed.values.workspace === undefined
          ? { stateRoot }
          : { workspaceRoot };
      if (operation === "set") {
        const [key, raw] = parseCliInput(
          configSetArgs,
          rest,
          "Usage: arm config set <key> <value> (use a supported configuration key).",
        );
        const current = await loadArmConfigOverrides(target);
        let value: unknown = raw;
        if (!ArmConfigOverridesSchema.shape[key].safeParse(raw).success) {
          try {
            value = JSON.parse(raw);
          } catch (cause) {
            if (!(cause instanceof SyntaxError)) throw cause;
          }
        }
        await saveArmConfig(
          target,
          parseCliInput(
            ArmConfigOverridesSchema,
            { ...current, [key]: value },
            key === "apiKeyEnv"
              ? "Invalid apiKeyEnv: expected an environment variable name (letters, digits, and underscores, starting with a letter or underscore)."
              : `Invalid value for configuration key ${key}.`,
          ),
        );
        writeResult({ key, value: key === "apiKey" ? "***" : value }, () =>
          formatConfigUpdate(key),
        );
      } else if (operation === "unset") {
        const [key] = parseCliInput(
          configKeyArgs,
          rest,
          "Usage: arm config unset <key> (use a supported configuration key).",
        );
        const current = await loadArmConfigOverrides(target);
        const removed = Object.hasOwn(current, key);
        if (removed) {
          delete current[key];
          await saveArmConfig(target, current);
        }
        writeResult({ key, removed }, () => formatConfigUpdate(key, removed));
      } else {
        const [key] =
          operation === "get"
            ? parseCliInput(
                configKeyArgs,
                rest,
                "Usage: arm config get <key> (use a supported configuration key).",
              )
            : parseCliInput(configShowArgs, rest, "Usage: arm config show");
        const config = await loadArmConfig(workspaceRoot, stateRoot);
        const masked = {
          ...config,
          ...(config.apiKey !== undefined && { apiKey: "***" }),
        };
        if (key !== undefined) {
          writeResult(masked[key] ?? null, (value) =>
            formatConfigEntry([key, value]),
          );
        } else {
          writeResult(masked, (config) =>
            Object.entries(config).map(formatConfigEntry).join("\n"),
          );
        }
      }
      return 0;
    }
    default:
      throw new Error(`Unknown command: ${command}`);
  }
}
