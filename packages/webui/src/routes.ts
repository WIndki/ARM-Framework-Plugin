import { access, readFile, realpath } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import {
  type ArmConfigOverrides,
  ArmConfigOverridesSchema,
  ArmConfigSchema,
  ArmDaemonClient,
  archiveFilenamePattern,
  drainWorkspace,
  hasErrorCode,
  inspectLocalHosts,
  isContained,
  loadArmConfig,
  loadArmConfigOverrides,
  normalizedPath,
  ObsidianVault,
  readBoundedJsonInput,
  readWorkspaceStatus,
  readWorkspaceTelemetry,
  SemanticChangelog,
  saveArmConfig,
  testMemorizerConnection,
  verifyWorkspaceReadonly,
} from "@windki/arm-core";
import { z } from "zod";
import {
  ArchiveResponseSchema,
  AssetQuerySchema,
  ChangelogQuerySchema,
  ChangelogResponseSchema,
  ConfigResponseSchema,
  ConfigSaveResponseSchema,
  ConfigUpdateSchema,
  ConnectionRequestSchema,
  ConnectionResponseSchema,
  DrainRequestSchema,
  DrainResponseSchema,
  HostListResponseSchema,
  LocateBlockQuerySchema,
  LocateBlockResponseSchema,
  type LocatedBlock,
  MemoryResponseSchema,
  ProvenanceQuerySchema,
  ProvenanceResponseSchema,
  RuntimeRequestSchema,
  StatusResponseSchema,
  TelemetryQuerySchema,
  TelemetryResponseSchema,
  VerifyResponseSchema,
  WorkspaceQuerySchema,
} from "@/contracts";
import { anchorTarget, linksTo } from "@/memory-links";
import { formatZodError } from "@/validation";

const imageExtensions = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const activeFile = "memories.md";
interface RouteOptions {
  readonly workspaceRoot: string;
  readonly stateRoot: string;
  readonly homeDir?: string;
  readonly vaultCache: { current?: { key: string; vault: ObsidianVault } };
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

function readBody(request: IncomingMessage): Promise<unknown> {
  return readBoundedJsonInput(request, 5000, 64 * 1024);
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
  const values = Object.fromEntries(url.searchParams);
  const route = url.pathname;
  switch (route) {
    case "/api/asset":
      return { route, params: AssetQuerySchema.parse(values) } as const;
    case "/api/changelog":
      return { route, params: ChangelogQuerySchema.parse(values) } as const;
    case "/api/telemetry":
      return { route, params: TelemetryQuerySchema.parse(values) } as const;
    case "/api/memory/provenance":
      return { route, params: ProvenanceQuerySchema.parse(values) } as const;
    case "/api/memory/locate":
      return { route, params: LocateBlockQuerySchema.parse(values) } as const;
    default:
      return {
        route: undefined,
        params: WorkspaceQuerySchema.parse(values),
      } as const;
  }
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

async function readBlocks(
  vault: ObsidianVault,
  file: string,
): Promise<LocatedBlock[]> {
  const content =
    file === activeFile
      ? await vault.readActiveContent()
      : await vault.readArchiveContent(file);
  const { semantics, episodics } = vault.parse(content, file);
  return [...semantics, ...episodics].map((block) => ({ file, block }));
}

function linkedBlockKeys({ file, block }: LocatedBlock): string[] {
  return block.wikilinks.flatMap(({ target }) => {
    const anchor = anchorTarget(target);
    return anchor ? [JSON.stringify([anchor.file ?? file, anchor.id])] : [];
  });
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
  input: {
    readonly overrides?: ArmConfigOverrides | undefined;
    readonly clearKeys?: readonly (keyof ArmConfigOverrides)[] | undefined;
    readonly clearApiKey?: boolean | undefined;
  },
): ArmConfigOverrides {
  const next = { ...current, ...input.overrides };
  if (input.clearApiKey || next.apiKey === "") delete next.apiKey;
  if (next.baseUrl === "") delete next.baseUrl;
  for (const key of input.clearKeys ?? []) delete next[key];
  return ArmConfigOverridesSchema.parse(next);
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
    const { route, params } = query(url);
    const workspaceRoot = resolve(params.workspace ?? options.workspaceRoot);
    const sessionId = params.session;
    const vaultFor = async () => {
      const { memoryScope } = await loadScopedConfig(
        workspaceRoot,
        sessionId,
        options.stateRoot,
      );
      const key = JSON.stringify([
        normalizedPath(workspaceRoot),
        memoryScope,
        memoryScope === "session" ? sessionId : null,
      ]);
      if (options.vaultCache.current?.key === key)
        return options.vaultCache.current.vault;
      const vault = new ObsidianVault({
        workspaceRoot,
        memoryScope,
        ...(sessionId !== undefined && { sessionId }),
      });
      options.vaultCache.current = { key, vault };
      return vault;
    };
    if (request.method === "GET" && url.pathname === "/api/hosts") {
      responseJson(
        response,
        200,
        HostListResponseSchema.parse({
          hosts: await inspectLocalHosts(workspaceRoot, options.homeDir),
        }),
      );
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
      responseJson(
        response,
        200,
        ConfigResponseSchema.parse({
          global: maskedOverrides(global),
          workspace: maskedOverrides(workspace),
          effective: maskedOverrides(effective, hasApiKey),
          hasApiKey,
          defaultWorkspace: options.workspaceRoot,
          workspaceRoot,
        }),
      );
      return;
    }
    if (request.method === "PUT" && url.pathname === "/api/config") {
      const input = ConfigUpdateSchema.parse(await readBody(request));
      const target =
        input.scope === "global"
          ? { stateRoot: options.stateRoot }
          : { workspaceRoot: requiredWorkspaceRoot(input.workspaceRoot) };
      const current = await loadArmConfigOverrides(target);
      const validated = updateOverrides(current, input);
      await saveArmConfig(target, validated);
      responseJson(
        response,
        200,
        ConfigSaveResponseSchema.parse({
          ok: true,
          config: maskedOverrides(validated),
        }),
      );
      return;
    }
    if (
      request.method === "POST" &&
      url.pathname === "/api/config/test-connection"
    ) {
      const input = ConnectionRequestSchema.parse(await readBody(request));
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
        ConnectionResponseSchema.parse(
          await testMemorizerConnection(config, input.timeoutMs),
        ),
      );
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/memory") {
      const vault = await vaultFor();
      const content = await vault.readActiveContent();
      responseJson(
        response,
        200,
        MemoryResponseSchema.parse({
          fileName: activeFile,
          content,
          document: vault.parse(content),
          archives: await vault.listArchiveFilenames(),
        }),
      );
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
        .regex(archiveFilenamePattern)
        .parse(rawFilename);
      const vault = await vaultFor();
      await access(vault.activeFilename);
      const content = await vault.readArchiveContent(filename);
      responseJson(
        response,
        200,
        ArchiveResponseSchema.parse({
          fileName: filename,
          content,
          document: vault.parse(content, filename),
        }),
      );
      return;
    }
    if (
      request.method === "GET" &&
      (route === "/api/memory/provenance" || route === "/api/memory/locate")
    ) {
      const vault = await vaultFor();
      const archiveNames = await vault.listArchiveFilenames();
      const findTarget = ({ block }: LocatedBlock) => block.id === params.id;
      if (route === "/api/memory/locate") {
        for (const file of [activeFile, ...archiveNames.toReversed()]) {
          const target = (await readBlocks(vault, file)).find(findTarget);
          if (target) {
            responseJson(
              response,
              200,
              LocateBlockResponseSchema.parse(target),
            );
            return;
          }
        }
        responseJson(response, 404, { error: "Memory anchor not found" });
        return;
      }
      const filenames = [activeFile, ...archiveNames];
      if (!filenames.includes(params.fileName)) {
        responseJson(response, 404, { error: "Memory file not found" });
        return;
      }
      const targetBlocks = await readBlocks(vault, params.fileName);
      const target = targetBlocks.find(findTarget);
      if (!target) {
        responseJson(response, 404, { error: "Memory anchor not found" });
        return;
      }
      const allBlocks = (
        await Promise.all(
          filenames.map((file) =>
            file === params.fileName ? targetBlocks : readBlocks(vault, file),
          ),
        )
      ).flat();
      const targetAnchor = { file: target.file, id: target.block.id };
      const outgoingKeys = new Set(linkedBlockKeys(target));
      const incoming = [];
      const outgoing = [];
      for (const entry of allBlocks) {
        if (linksTo(entry, targetAnchor)) incoming.push(entry);
        if (outgoingKeys.has(JSON.stringify([entry.file, entry.block.id])))
          outgoing.push(entry);
      }
      responseJson(
        response,
        200,
        ProvenanceResponseSchema.parse({ incoming, outgoing }),
      );
      return;
    }
    if (request.method === "GET" && route === "/api/changelog") {
      const vault = await vaultFor();
      const entries = await new SemanticChangelog(
        resolve(vault.memoryDirectory, ".state"),
      ).read();
      responseJson(
        response,
        200,
        ChangelogResponseSchema.parse(entries.slice(-params.limit)),
      );
      return;
    }
    if (request.method === "GET" && route === "/api/asset") {
      const vault = await vaultFor();
      const filename = await assetPath(vault, params.path);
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
        responseJson(response, 200, StatusResponseSchema.parse(live));
        return;
      }
      responseJson(
        response,
        200,
        StatusResponseSchema.parse(
          await readWorkspaceStatus({
            workspaceRoot,
            ...(sessionId !== undefined && { sessionId }),
            config,
            daemonRunning: false,
          }),
        ),
      );
      return;
    }
    if (request.method === "GET" && route === "/api/telemetry") {
      const config = await loadScopedConfig(
        workspaceRoot,
        sessionId,
        options.stateRoot,
      );
      const telemetry = await readWorkspaceTelemetry({
        workspaceRoot,
        ...(sessionId !== undefined && { sessionId }),
        config,
      });
      const records = params.event
        ? telemetry.filter((record) => record.event === params.event)
        : telemetry;
      responseJson(
        response,
        200,
        TelemetryResponseSchema.parse(records.slice(-params.limit)),
      );
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/verify") {
      const input = RuntimeRequestSchema.parse(await readBody(request));
      const root = resolve(input.workspaceRoot);
      const config = await loadScopedConfig(
        root,
        input.sessionId,
        options.stateRoot,
        "sessionId",
      );
      responseJson(
        response,
        200,
        VerifyResponseSchema.parse(
          await verifyWorkspaceReadonly({
            ...input,
            workspaceRoot: root,
            config,
          }),
        ),
      );
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/drain") {
      const input = DrainRequestSchema.parse(await readBody(request));
      const root = resolve(input.workspaceRoot);
      const config = await loadScopedConfig(
        root,
        input.sessionId,
        options.stateRoot,
        "sessionId",
      );
      const client = new ArmDaemonClient({ stateRoot: options.stateRoot });
      await drainWorkspace(
        {
          workspaceRoot: root,
          ...(input.sessionId !== undefined && { sessionId: input.sessionId }),
          ...(input.timeoutMs !== undefined && { timeoutMs: input.timeoutMs }),
          config,
        },
        client,
      );
      responseJson(response, 200, DrainResponseSchema.parse({ ok: true }));
      return;
    }
    responseJson(response, 404, { error: "Not found" });
  } catch (cause) {
    const status = errorStatus(cause);
    if (cause instanceof SyntaxError) {
      responseJson(response, status, { error: "Invalid JSON" });
      return;
    }
    if (cause instanceof z.ZodError) {
      responseJson(response, status, { error: formatZodError(cause) });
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
