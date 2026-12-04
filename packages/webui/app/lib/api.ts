import type {
  ArchiveResponse,
  ChangelogEntry,
  ConfigResponse,
  ConfigUpdate,
  ConnectionRequest,
  ConnectionTestResult,
  HostStatus,
  MemoryResponse,
  RuntimeRequest,
  StatusResponse,
  TelemetryRecord,
  VerificationResult,
  WorkspaceScope,
} from "./types";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function request<T>(url: string, options?: RequestInit): Promise<T> {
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
  return response.json();
}

function scoped(
  route: string,
  { workspace, session }: WorkspaceScope,
  asset?: string,
) {
  const params = new URLSearchParams();
  if (workspace) params.set("workspace", workspace);
  if (session) params.set("session", session);
  if (asset !== undefined) params.set("path", asset);
  return params.size ? route + "?" + params.toString() : route;
}

function json(method: "POST" | "PUT", body: unknown): RequestInit {
  return {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

export function assetUrl(path: string, scope: WorkspaceScope = {}): string {
  return scoped("/api/asset", scope, path);
}

export const api = {
  config: (scope: WorkspaceScope = {}) =>
    request<ConfigResponse>(scoped("/api/config", scope)),
  saveConfig: (input: ConfigUpdate) =>
    request<{ ok: true; config: ConfigResponse["global"] }>(
      "/api/config",
      json("PUT", input),
    ),
  testConnection: (input: ConnectionRequest) =>
    request<ConnectionTestResult>(
      "/api/config/test-connection",
      json("POST", input),
    ),
  memory: (scope: WorkspaceScope = {}) =>
    request<MemoryResponse>(scoped("/api/memory", scope)),
  archive: (filename: string, scope: WorkspaceScope = {}) =>
    request<ArchiveResponse>(
      scoped("/api/memory/archive/" + encodeURIComponent(filename), scope),
    ),
  changelog: (scope: WorkspaceScope = {}) =>
    request<ChangelogEntry[]>(scoped("/api/changelog", scope)),
  status: (scope: WorkspaceScope = {}) =>
    request<StatusResponse>(scoped("/api/status", scope)),
  telemetry: (scope: WorkspaceScope = {}) =>
    request<TelemetryRecord[]>(scoped("/api/telemetry", scope)),
  hosts: (scope: WorkspaceScope = {}) =>
    request<{ hosts: HostStatus[] }>(scoped("/api/hosts", scope)),
  verify: (input: RuntimeRequest) =>
    request<VerificationResult>("/api/verify", json("POST", input)),
  drain: (input: RuntimeRequest & { timeoutMs?: number }) =>
    request<{ ok: true }>("/api/drain", json("POST", input)),
};
