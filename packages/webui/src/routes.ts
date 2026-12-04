import { access, readFile, realpath } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  type ArmConfig,
  type ArmConfigOverrides,
  ArmConfigOverridesSchema,
  ArmConfigSchema,
  ArmDaemonClient,
  ArmRuntime,
  hasErrorCode,
  isContained,
  loadArmConfig,
  loadArmConfigOverrides,
  ObsidianVault,
  SemanticChangelog,
  StateStore,
  saveArmConfig,
  summarizeRuntimeDiagnostics,
  TelemetryCollector,
  testMemorizerConnection,
} from "@windki/arm-core";
import { z } from "zod";
import { inspectLocalHosts } from "./hosts";

const workspaceQuery = z.strictObject({
  workspace: z.string().trim().min(1).optional(),
  session: z
    .string()
    .regex(/^[A-Za-z0-9_-]+$/u)
    .optional(),
});
const assetQuerySchema = workspaceQuery.extend({
  path: z.string().trim().min(1),
});
const configUpdate = z.strictObject({
  scope: z.enum(["global", "workspace"]),
  workspaceRoot: z.string().trim().min(1).optional(),
  overrides: ArmConfigOverridesSchema.extend({
    apiKey: z.string().optional(),
    baseUrl: z.string().optional(),
  }),
  clearKeys: z.array(ArmConfigOverridesSchema.keyof()).optional(),
  clearApiKey: z.boolean().optional(),
});
const connectionRequest = z.strictObject({
  workspaceRoot: z.string().trim().min(1).optional(),
  overrides: ArmConfigOverridesSchema.optional(),
  timeoutMs: z.int().positive().max(60_000).optional(),
  scope: configUpdate.shape.scope.optional(),
  clearKeys: configUpdate.shape.clearKeys,
  clearApiKey: configUpdate.shape.clearApiKey,
});
const runtimeRequest = z.strictObject({
  workspaceRoot: z.string().trim().min(1),
  sessionId: z
    .string()
    .regex(/^[A-Za-z0-9_-]+$/u)
    .optional(),
});
const drainRequest = runtimeRequest.extend({
  timeoutMs: z.int().positive().max(2_147_483_647).optional(),
});
const imageExtensions = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);

export interface RouteOptions {
  readonly workspaceRoot: string;
  readonly stateRoot: string;
  readonly homeDir?: string;
}

function responseJson(
  response: ServerResponse,
  status: number,
  value: unknown,
) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(JSON.stringify(value));
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.from(chunk);
    size += buffer.length;
    if (size > 64 * 1024) throw new RangeError("Request body exceeds 64 KiB");
    chunks.push(buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function requiredWorkspaceRoot(value: string | undefined): string {
  if (value === undefined)
    throw new z.ZodError([
      {
        code: "custom",
        path: ["workspaceRoot"],
        message: "workspaceRoot is required",
      },
    ]);
  return resolve(value);
}

function query(url: URL) {
  return workspaceQuery.parse(Object.fromEntries(url.searchParams));
}

async function loadScopedConfig(
  workspaceRoot: string,
  sessionId: string | undefined,
  stateRoot: string,
  sessionField = "session",
) {
  const config = await loadArmConfig(workspaceRoot, stateRoot);
  if (config.memoryScope === "session" && sessionId === undefined)
    throw new z.ZodError([
      {
        code: "custom",
        path: [sessionField],
        message: "A session is required for session-scoped memory",
      },
    ]);
  return config;
}

function scopedVault(
  workspaceRoot: string,
  sessionId: string | undefined,
  config: ArmConfig,
) {
  return new ObsidianVault({
    workspaceRoot,
    memoryScope: config.memoryScope,
    ...(sessionId !== undefined ? { sessionId } : {}),
  });
}

async function vaultFor(
  workspaceRoot: string,
  sessionId: string | undefined,
  stateRoot: string,
) {
  const config = await loadScopedConfig(workspaceRoot, sessionId, stateRoot);
  return scopedVault(workspaceRoot, sessionId, config);
}

function workspaceFrom(
  params: z.infer<typeof workspaceQuery>,
  fallback: string,
) {
  return resolve(params.workspace ?? fallback);
}

function maskedOverrides(
  overrides: ArmConfigOverrides,
  hasApiKey = overrides.apiKey !== undefined,
) {
  const safe = { ...overrides };
  delete safe.apiKey;
  return {
    ...safe,
    hasApiKey,
    apiKeyPreview: hasApiKey ? "••••••••" : null,
  };
}

function updateOverrides(
  current: ArmConfigOverrides,
  input: Pick<
    z.infer<typeof connectionRequest>,
    "overrides" | "clearKeys" | "clearApiKey"
  >,
): ArmConfigOverrides {
  const next = { ...current, ...input.overrides };
  if (input.clearApiKey || next.apiKey === "") delete next.apiKey;
  if (next.baseUrl === "") delete next.baseUrl;
  for (const key of input.clearKeys ?? []) delete next[key];
  return ArmConfigOverridesSchema.parse(next);
}

function runtimeFor(
  workspaceRoot: string,
  sessionId: string | undefined,
  stateRoot: string,
) {
  return ArmRuntime.create({
    workspaceRoot,
    ...(sessionId !== undefined ? { sessionId } : {}),
    stateRoot,
  });
}

function forbiddenAssetSegment(segment: string) {
  return ["..", ".git", ".state", "config.json"].includes(
    segment.toLowerCase(),
  );
}

async function assetPath(vault: ObsidianVault, rawPath: string) {
  const normalized = rawPath.replaceAll("\\", "/");
  const targetPath = normalized.split(/[|#]/u, 1)[0] ?? "";
  if (
    isAbsolute(targetPath) ||
    targetPath.split("/").some(forbiddenAssetSegment)
  )
    throw Object.assign(new Error("Asset path is forbidden"), {
      statusCode: 403,
    });
  if (!imageExtensions.has(extname(targetPath).toLowerCase()))
    throw new RangeError("Only image assets are available");
  const candidate = await vault.resolveAsset(rawPath);
  const root = await realpath(vault.workspaceRoot);
  const target = await realpath(candidate);
  if (!isContained(root, target))
    throw Object.assign(new Error("Asset path escapes workspace"), {
      statusCode: 403,
    });
  const resolvedSegments = relative(root, target).split(sep).filter(Boolean);
  if (
    resolvedSegments.some(forbiddenAssetSegment) ||
    !imageExtensions.has(extname(target).toLowerCase())
  )
    throw Object.assign(new Error("Resolved asset path is forbidden"), {
      statusCode: 403,
    });
  return target;
}

export async function handleApiRequest(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  options: RouteOptions,
): Promise<void> {
  try {
    const assetQuery =
      url.pathname === "/api/asset"
        ? assetQuerySchema.parse(Object.fromEntries(url.searchParams))
        : undefined;
    const params = assetQuery ?? query(url);
    const workspaceRoot = workspaceFrom(params, options.workspaceRoot);
    const sessionId = params.session;
    if (request.method === "GET" && url.pathname === "/api/hosts") {
      responseJson(response, 200, {
        hosts: await inspectLocalHosts(workspaceRoot, options.homeDir),
      });
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/config") {
      const [global, workspace] = await Promise.all([
        loadArmConfigOverrides({ stateRoot: options.stateRoot }),
        loadArmConfigOverrides({ workspaceRoot }),
      ]);
      const effective = ArmConfigSchema.parse({ ...global, ...workspace });
      const environmentKey = process.env[effective.apiKeyEnv];
      const hasApiKey =
        effective.apiKey !== undefined || Boolean(environmentKey);
      responseJson(response, 200, {
        global: maskedOverrides(global),
        workspace: maskedOverrides(workspace),
        effective: maskedOverrides(effective, hasApiKey),
        hasApiKey,
      });
      return;
    }
    if (request.method === "PUT" && url.pathname === "/api/config") {
      const input = configUpdate.parse(await readBody(request));
      const target =
        input.scope === "global"
          ? { stateRoot: options.stateRoot }
          : { workspaceRoot: requiredWorkspaceRoot(input.workspaceRoot) };
      const current = await loadArmConfigOverrides(target);
      const validated = updateOverrides(current, input);
      await saveArmConfig(target, validated);
      responseJson(response, 200, {
        ok: true,
        config: maskedOverrides(validated),
      });
      return;
    }
    if (
      request.method === "POST" &&
      url.pathname === "/api/config/test-connection"
    ) {
      const input = connectionRequest.parse(await readBody(request));
      const root = resolve(input.workspaceRoot ?? options.workspaceRoot);
      const [global, workspace] = await Promise.all([
        loadArmConfigOverrides({ stateRoot: options.stateRoot }),
        input.scope === "global"
          ? {}
          : loadArmConfigOverrides({ workspaceRoot: root }),
      ]);
      const config = ArmConfigSchema.parse(
        input.scope === "global"
          ? updateOverrides(global, input)
          : { ...global, ...updateOverrides(workspace, input) },
      );
      responseJson(
        response,
        200,
        await testMemorizerConnection(config, input.timeoutMs),
      );
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/memory") {
      const vault = await vaultFor(workspaceRoot, sessionId, options.stateRoot);
      const snapshot = await vault.readSnapshot();
      responseJson(response, 200, {
        fileName: "memories.md",
        content: snapshot.activeContent,
        document: vault.parse(snapshot.activeContent),
        archives: Object.keys(snapshot.archives).sort(),
      });
      return;
    }
    if (
      request.method === "GET" &&
      url.pathname.startsWith("/api/memory/archive/")
    ) {
      const rawFilename = decodeURIComponent(
        url.pathname.slice("/api/memory/archive/".length),
      );
      const filename = z
        .string()
        .regex(/^memories_\d+\.md$/u)
        .parse(rawFilename);
      const vault = await vaultFor(workspaceRoot, sessionId, options.stateRoot);
      await access(vault.activeFilename);
      const content = await readFile(
        await vault.resolveAsset(filename),
        "utf8",
      );
      responseJson(response, 200, {
        fileName: filename,
        content,
        document: vault.parse(content),
      });
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/changelog") {
      const vault = await vaultFor(workspaceRoot, sessionId, options.stateRoot);
      responseJson(
        response,
        200,
        await new SemanticChangelog(
          resolve(vault.memoryDirectory, ".state"),
        ).read(),
      );
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/asset") {
      if (!assetQuery) throw new Error("Asset path is required");
      const vault = await vaultFor(workspaceRoot, sessionId, options.stateRoot);
      const filename = await assetPath(vault, assetQuery.path);
      const content = await readFile(filename);
      const extension = extname(filename).toLowerCase();
      response.writeHead(200, {
        "content-type":
          extension === ".png"
            ? "image/png"
            : extension === ".gif"
              ? "image/gif"
              : extension === ".webp"
                ? "image/webp"
                : "image/jpeg",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      });
      response.end(content);
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/status") {
      const config = await loadScopedConfig(
        workspaceRoot,
        sessionId,
        options.stateRoot,
      );
      const client = new ArmDaemonClient({ stateRoot: options.stateRoot });
      const live = await client.runtimeStatus({
        workspaceRoot,
        ...(sessionId !== undefined ? { sessionId } : {}),
      });
      if (live) {
        responseJson(response, 200, live);
        return;
      }
      const vault = scopedVault(workspaceRoot, sessionId, config);
      const stateDirectory = join(vault.memoryDirectory, ".state");
      const [state, records] = await Promise.all([
        new StateStore(stateDirectory).readReadonly(),
        new TelemetryCollector(stateDirectory).readReadonly(),
      ]);
      responseJson(response, 200, {
        enabled: config.enabled,
        busy: false,
        ...state,
        diagnostics: summarizeRuntimeDiagnostics({
          enabled: config.enabled,
          busy: false,
          state,
          records,
          daemonRunning: false,
        }),
      });
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/telemetry") {
      const vault = await vaultFor(workspaceRoot, sessionId, options.stateRoot);
      responseJson(
        response,
        200,
        await new TelemetryCollector(
          resolve(vault.memoryDirectory, ".state"),
        ).read(),
      );
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/verify") {
      const input = runtimeRequest.parse(await readBody(request));
      await loadScopedConfig(
        input.workspaceRoot,
        input.sessionId,
        options.stateRoot,
        "sessionId",
      );
      const runtime = await runtimeFor(
        input.workspaceRoot,
        input.sessionId,
        options.stateRoot,
      );
      responseJson(response, 200, await runtime.verify());
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/drain") {
      const input = drainRequest.parse(await readBody(request));
      await loadScopedConfig(
        input.workspaceRoot,
        input.sessionId,
        options.stateRoot,
        "sessionId",
      );
      const client = new ArmDaemonClient({ stateRoot: options.stateRoot });
      if (await client.status()) {
        await client.drain({
          workspaceRoot: input.workspaceRoot,
          ...(input.sessionId !== undefined
            ? { sessionId: input.sessionId }
            : {}),
          ...(input.timeoutMs !== undefined
            ? { timeoutMs: input.timeoutMs }
            : {}),
        });
      } else {
        const runtime = await runtimeFor(
          input.workspaceRoot,
          input.sessionId,
          options.stateRoot,
        );
        await runtime.drain(input.timeoutMs);
      }
      responseJson(response, 200, { ok: true });
      return;
    }
    responseJson(response, 404, { error: "Not found" });
  } catch (cause) {
    const status = errorStatus(cause);
    if (cause instanceof SyntaxError) {
      responseJson(response, status, { error: "Invalid JSON" });
      return;
    }
    responseJson(response, status, {
      error:
        status < 500 && cause instanceof Error
          ? cause.message
          : "Request failed",
    });
  }
}

function errorStatus(cause: unknown): number {
  if (
    hasErrorCode(cause, "ENOENT") ||
    hasErrorCode(cause, "MISSING_ASSET_FILE")
  )
    return 404;
  if (
    cause instanceof z.ZodError ||
    cause instanceof SyntaxError ||
    cause instanceof RangeError ||
    cause instanceof URIError ||
    hasErrorCode(cause, "EISDIR")
  )
    return 400;
  if (
    cause instanceof Error &&
    "statusCode" in cause &&
    typeof cause.statusCode === "number"
  )
    return cause.statusCode;
  return 500;
}
