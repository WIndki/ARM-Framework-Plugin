import type {
  ArmConfig,
  ArmConfigOverrides,
  ParsedMemoryDocument,
  RuntimeStatus,
  SemanticChangelogEntry,
  testMemorizerConnection,
} from "@windki/arm-core";
import type { HostStatus } from "@/hosts";

export type {
  MemoryBlock,
  RuntimeDiagnostics,
  SemanticStatus,
  TelemetryRecord,
  TrajectoryCursor,
  VerificationResult,
} from "@windki/arm-core";
export type { HostStatus };
export const semanticStatuses = [
  "active",
  "superseded",
  "stale",
  "contradicted",
  "downgraded",
] as const;
export type MemoryDocument = ParsedMemoryDocument;
export type StatusResponse = RuntimeStatus;
export type ChangelogEntry = SemanticChangelogEntry;
export type ConnectionTestResult = Awaited<
  ReturnType<typeof testMemorizerConnection>
>;

type MaskedConfig<T> = Omit<T, "apiKey"> & {
  hasApiKey: boolean;
  apiKeyPreview: string | null;
};

export interface ConfigResponse {
  global: MaskedConfig<ArmConfigOverrides>;
  workspace: MaskedConfig<ArmConfigOverrides>;
  effective: MaskedConfig<ArmConfig>;
  hasApiKey: boolean;
}

export interface ArchiveResponse {
  fileName: string;
  content: string;
  document: MemoryDocument;
}

export interface MemoryResponse extends ArchiveResponse {
  archives: string[];
}

export interface WorkspaceScope {
  workspace?: string;
  session?: string;
}

export interface RuntimeRequest {
  workspaceRoot: string;
  sessionId?: string;
}

export interface ConfigUpdate {
  scope: "global" | "workspace";
  workspaceRoot?: string;
  overrides: ArmConfigOverrides;
  clearKeys?: (keyof ArmConfigOverrides)[];
  clearApiKey?: boolean;
}

export interface ConnectionRequest {
  workspaceRoot?: string;
  overrides?: ArmConfigOverrides;
  timeoutMs?: number;
  scope?: ConfigUpdate["scope"];
  clearKeys?: ConfigUpdate["clearKeys"];
  clearApiKey?: boolean;
}
