import { homedir } from "node:os";
import path from "node:path";
import {
  ArmConfigOverridesSchema,
  ArmRuntime,
  asRecord,
  JsonlTrajectoryReader,
  type NativeTrajectoryReader,
  normalizedPath,
  normalizeStandardMessageRecord,
  RuntimeSessions,
  SessionIdSchema,
} from "@windki/arm-core";

export interface OpenClawPluginApi {
  readonly runtime?: unknown;
  readonly pluginConfig?: unknown;
  on(
    event: string,
    handler: (event: unknown, context: Record<string, unknown>) => unknown,
  ): void;
}

export interface OpenClawPluginEntry {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  register(api: OpenClawPluginApi): void;
}

export const OpenClawPluginConfigSchema = ArmConfigOverridesSchema;

export const OpenClawJsonlNormalizer = normalizeStandardMessageRecord;

export interface OpenClawTrajectoryReaderOptions {
  readonly sourceId: string;
  readonly sessionFile: string;
}
export function createOpenClawTrajectoryReader(
  options: OpenClawTrajectoryReaderOptions,
): NativeTrajectoryReader {
  return new JsonlTrajectoryReader(
    options.sourceId,
    path.resolve(options.sessionFile),
    OpenClawJsonlNormalizer,
  );
}

export function resolveOpenClawSessionFile(input: {
  readonly sessionFile?: string;
  readonly stateDir?: string;
  readonly agentId: string;
  readonly sessionId: string;
}): string {
  const sessionId = SessionIdSchema.parse(input.sessionId);
  const agentId = SessionIdSchema.parse(input.agentId);
  const sessionFile = input.sessionFile?.trim();
  if (sessionFile) return path.resolve(sessionFile);
  const stateDir =
    input.stateDir?.trim() ||
    process.env.OPENCLAW_STATE_DIR?.trim() ||
    path.join(homedir(), ".openclaw");
  return path.resolve(
    stateDir,
    "agents",
    agentId,
    "sessions",
    `${sessionId}.jsonl`,
  );
}

function contextValue(
  context: Record<string, unknown>,
  key: string,
  fallback: string,
): string {
  return typeof context[key] === "string" && context[key]
    ? context[key]
    : fallback;
}

export function definePluginEntry(runtime?: ArmRuntime): OpenClawPluginEntry {
  return {
    id: "arm-memory",
    name: "ARM Background Memory",
    description: "Asynchronous ARM memory integration",
    register(api) {
      const overrides = OpenClawPluginConfigSchema.parse(
        api.pluginConfig ?? {},
      );
      // 宿主的 api.runtime 提供 OpenClaw 接口，只有传入 ArmRuntime 时才直接复用。
      const injectedRuntime =
        api.runtime instanceof ArmRuntime ? api.runtime : runtime;
      const sessions = new RuntimeSessions(injectedRuntime, overrides);
      const readerFilenames = new WeakMap<ArmRuntime, Map<string, string>>();
      type PreTurnHook = "before_prompt_build" | "before_agent_start";
      type PulledTurn = {
        id: string;
        hook: PreTurnHook;
        paired: boolean;
        timer: ReturnType<typeof setTimeout>;
      };
      const pulledTurns = new Map<string, Map<string, PulledTurn>>();
      const sessionWorkspaces = new Map<string, Set<string>>();

      const scope = (
        event: unknown,
        context: Record<string, unknown>,
        rememberWorkspace = true,
      ) => {
        const payload = asRecord(event) ?? {};
        const sessionId = SessionIdSchema.parse(
          contextValue(
            context,
            "sessionId",
            contextValue(payload, "sessionId", "openclaw"),
          ),
        );
        const explicitWorkspace = contextValue(
          context,
          "workspaceDir",
          contextValue(context, "workspaceRoot", ""),
        );
        const trackedWorkspaces = sessionWorkspaces.get(sessionId);
        const workspaceRoot = path.resolve(
          explicitWorkspace ||
            ([...(trackedWorkspaces ?? [])].at(-1) ?? process.cwd()),
        );
        if (rememberWorkspace) {
          const workspaces = trackedWorkspaces ?? new Set<string>();
          const root = normalizedPath(workspaceRoot);
          workspaces.delete(root);
          workspaces.add(root);
          sessionWorkspaces.set(sessionId, workspaces);
        }
        const turnId =
          contextValue(context, "runId", "") ||
          contextValue(payload, "runId", "") ||
          contextValue(context, "turnId", "") ||
          contextValue(payload, "turnId", "");
        const key = JSON.stringify([normalizedPath(workspaceRoot), sessionId]);
        return { workspaceRoot, explicitWorkspace, sessionId, turnId, key };
      };

      const forgetTurn = (key: string, turn: PulledTurn | undefined) => {
        const turns = pulledTurns.get(key);
        if (!turn || !turns || turns.get(turn.id) !== turn) return;
        clearTimeout(turn.timer);
        turns.delete(turn.id);
        if (turns.size === 0) pulledTurns.delete(key);
      };

      const beforeTurn = async (
        hook: PreTurnHook,
        event: unknown,
        context: Record<string, unknown>,
      ) => {
        const { workspaceRoot, sessionId, turnId, key } = scope(event, context);
        const turns = pulledTurns.get(key) ?? new Map<string, PulledTurn>();
        const exact = turnId ? turns.get(turnId) : undefined;
        if (exact) {
          if (exact.hook !== hook) exact.paired = true;
          return;
        }
        const previous = [...turns.values()].at(-1);
        if (
          previous &&
          (!previous.id || !turnId) &&
          previous.hook !== hook &&
          !previous.paired
        ) {
          previous.paired = true;
          if (!previous.id && turnId) {
            turns.delete("");
            previous.id = turnId;
            turns.set(turnId, previous);
          }
          return;
        }
        if (!turnId) forgetTurn(key, turns.get(""));
        // 回合中止后可能没有 agent_end，定时清理与该回合关联的记录。
        const turn: PulledTurn = {
          id: turnId,
          hook,
          paired: false,
          timer: setTimeout(() => forgetTurn(key, turn), 120_000).unref(),
        };
        turns.set(turnId, turn);
        pulledTurns.set(key, turns);
        try {
          const delta = await sessions.run(workspaceRoot, sessionId, (active) =>
            active.pullDelta("openclaw", sessionId),
          );
          return delta == null ? undefined : { prependContext: delta };
        } catch (cause) {
          forgetTurn(key, turn);
          throw cause;
        }
      };
      api.on("before_prompt_build", (event, context) =>
        beforeTurn("before_prompt_build", event, context),
      );
      api.on("before_agent_start", (event, context) =>
        beforeTurn("before_agent_start", event, context),
      );
      api.on("session_end", async (event, context) => {
        const { sessionId, workspaceRoot, explicitWorkspace } = scope(
          event,
          context,
          false,
        );
        const tracked = sessionWorkspaces.get(sessionId);
        const workspaces = explicitWorkspace
          ? [workspaceRoot]
          : tracked?.size
            ? [...tracked]
            : [process.cwd()];
        if (explicitWorkspace) {
          tracked?.delete(normalizedPath(workspaceRoot));
          if (tracked?.size === 0) sessionWorkspaces.delete(sessionId);
        } else {
          sessionWorkspaces.delete(sessionId);
        }
        await Promise.all(
          workspaces.map(async (root) => {
            const key = JSON.stringify([normalizedPath(root), sessionId]);
            for (const turn of pulledTurns.get(key)?.values() ?? [])
              forgetTurn(key, turn);
            await sessions.endSession(root, sessionId, async (active) => {
              readerFilenames.delete(active);
            });
          }),
        );
      });
      api.on("agent_end", async (event, context) => {
        const { workspaceRoot, sessionId, turnId, key } = scope(event, context);
        const turns = pulledTurns.get(key);
        if (turns)
          forgetTurn(
            key,
            turnId
              ? (turns.get(turnId) ?? turns.get(""))
              : [...turns.values()].at(-1),
          );
        const agentId = contextValue(context, "agentId", "main");
        const sessionFile = contextValue(context, "sessionFile", "").trim();
        const stateDir = contextValue(context, "stateDir", "").trim();
        const filename = resolveOpenClawSessionFile({
          sessionId,
          agentId,
          ...(sessionFile && { sessionFile }),
          ...(stateDir && { stateDir }),
        });
        await sessions.run(workspaceRoot, sessionId, async (active) => {
          if (!active.config.enabled) return;
          let runtimeReaders = readerFilenames.get(active);
          if (!runtimeReaders) {
            runtimeReaders = new Map();
            readerFilenames.set(active, runtimeReaders);
          }
          if (runtimeReaders.get(key) !== filename) {
            const reader = createOpenClawTrajectoryReader({
              sourceId: sessionId,
              sessionFile: filename,
            });
            await sessions.bindReader(workspaceRoot, sessionId, reader);
            runtimeReaders.set(key, filename);
          }
          await active.notifyTrajectory(sessionId);
        });
      });
    },
  };
}

export const openclawPlugin = definePluginEntry();

export { openclawPlugin as default };
