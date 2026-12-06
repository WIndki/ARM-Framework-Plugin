import {
  ArchiveResponseSchema,
  ChangelogResponseSchema,
  ConfigResponseSchema,
  ConfigSaveResponseSchema,
  type ConfigUpdate,
  type ConnectionRequest,
  ConnectionResponseSchema,
  type DrainRequest,
  DrainResponseSchema,
  HostListResponseSchema,
  LocateBlockResponseSchema,
  MemoryResponseSchema,
  ProvenanceResponseSchema,
  type RuntimeRequest,
  StatusResponseSchema,
  type TelemetryQuery,
  TelemetryResponseSchema,
  VerifyResponseSchema,
  type WorkspaceScope,
} from "@/contracts";

interface RequestOptions {
  readonly signal?: AbortSignal;
}

interface ListOptions extends RequestOptions {
  readonly limit?: number;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function request<T>(
  url: string,
  schema: { parse: (data: unknown) => T },
  options?: RequestInit,
): Promise<T> {
  const response = await fetch(url, { ...options, cache: "no-store" });
  if (!response.ok) {
    const type = response.headers.get("content-type");
    const body: unknown = type?.startsWith("application/json")
      ? await response.json().catch(() => undefined)
      : undefined;
    const message =
      body &&
      typeof body === "object" &&
      "error" in body &&
      typeof body.error === "string"
        ? body.error
        : response.statusText;
    throw new ApiError(response.status, message || "Request failed");
  }
  return schema.parse(await response.json());
}

function scoped(
  route: string,
  { workspace, session }: WorkspaceScope,
  params = new URLSearchParams(),
) {
  if (workspace) params.set("workspace", workspace);
  if (session) params.set("session", session);
  return params.size ? `${route}?${params}` : route;
}

function json(method: "POST" | "PUT", body: unknown): RequestInit {
  return {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

export function assetUrl(path: string, scope: WorkspaceScope = {}): string {
  return scoped("/api/asset", scope, new URLSearchParams({ path }));
}

export const api = {
  config: (scope: WorkspaceScope = {}, options?: RequestOptions) =>
    request(scoped("/api/config", scope), ConfigResponseSchema, options),
  saveConfig: (input: ConfigUpdate, options?: RequestOptions) =>
    request("/api/config", ConfigSaveResponseSchema, {
      ...json("PUT", input),
      ...options,
    }),
  testConnection: (input: ConnectionRequest, options?: RequestOptions) =>
    request("/api/config/test-connection", ConnectionResponseSchema, {
      ...json("POST", input),
      ...options,
    }),
  memory: (scope: WorkspaceScope = {}, options?: RequestOptions) =>
    request(scoped("/api/memory", scope), MemoryResponseSchema, options),
  archive: (
    filename: string,
    scope: WorkspaceScope = {},
    options?: RequestOptions,
  ) =>
    request(
      scoped(`/api/memory/archive/${encodeURIComponent(filename)}`, scope),
      ArchiveResponseSchema,
      options,
    ),
  provenance: (
    fileName: string,
    id: string,
    scope: WorkspaceScope = {},
    options?: RequestOptions,
  ) =>
    request(
      scoped(
        "/api/memory/provenance",
        scope,
        new URLSearchParams({ fileName, id }),
      ),
      ProvenanceResponseSchema,
      options,
    ),
  locateBlock: (
    id: string,
    scope: WorkspaceScope = {},
    options?: RequestOptions,
  ) =>
    request(
      scoped("/api/memory/locate", scope, new URLSearchParams({ id })),
      LocateBlockResponseSchema,
      options,
    ),
  changelog: (
    scope: WorkspaceScope = {},
    { limit = 200, ...options }: ListOptions = {},
  ) =>
    request(
      scoped(
        "/api/changelog",
        scope,
        new URLSearchParams({ limit: String(limit) }),
      ),
      ChangelogResponseSchema,
      options,
    ),
  status: (scope: WorkspaceScope = {}, options?: RequestOptions) =>
    request(scoped("/api/status", scope), StatusResponseSchema, options),
  telemetry: (
    scope: WorkspaceScope = {},
    {
      limit = 200,
      event,
      ...options
    }: ListOptions & Pick<TelemetryQuery, "event"> = {},
  ) => {
    const params = new URLSearchParams({ limit: String(limit) });
    if (event !== undefined) params.set("event", event);
    return request(
      scoped("/api/telemetry", scope, params),
      TelemetryResponseSchema,
      options,
    );
  },
  hosts: (scope: WorkspaceScope = {}, options?: RequestOptions) =>
    request(scoped("/api/hosts", scope), HostListResponseSchema, options),
  verify: (input: RuntimeRequest, options?: RequestOptions) =>
    request("/api/verify", VerifyResponseSchema, {
      ...json("POST", input),
      ...options,
    }),
  drain: (input: DrainRequest, options?: RequestOptions) =>
    request("/api/drain", DrainResponseSchema, {
      ...json("POST", input),
      ...options,
    }),
};
