import { useEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import {
  type ChangelogEntry,
  type ConfigResponse,
  type HostStatus,
  type MemoryResponse,
  type StatusResponse,
  type TelemetryRecord,
  WorkspaceQuerySchema,
  type WorkspaceScope,
} from "@/contracts";
import { formatZodError } from "@/validation";
import { Alert } from "./components/ui/Alert";
import { useToast } from "./components/ui/Toast";
import { AppShell, type Page } from "./layouts/AppShell";
import { ApiError, api } from "./lib/api";
import { useI18n } from "./lib/i18n";
import type { AnchorTarget } from "./lib/ui-types";
import { EvolutionPage } from "./pages/EvolutionPage";
import { HostsPage } from "./pages/HostsPage";
import { OverviewPage } from "./pages/OverviewPage";
import { RuntimePage } from "./pages/RuntimePage";
import { SettingsPage } from "./pages/SettingsPage";
import { VaultPage } from "./pages/VaultPage";

function initialScope() {
  const params = new URLSearchParams(location.search);
  return {
    workspace: params.get("workspace") ?? "",
    session: params.get("session") ?? "",
  };
}

function optional<T>(request: Promise<T>, missing: T): Promise<T> {
  return request.catch((error: unknown) => {
    if (error instanceof ApiError && error.status === 404) return missing;
    throw error;
  });
}

function errorMessage(error: unknown) {
  if (error instanceof z.ZodError) return formatZodError(error);
  return error instanceof Error ? error.message : String(error);
}

interface PageData {
  readonly config?: ConfigResponse;
  readonly memory?: MemoryResponse | null;
  readonly records?: TelemetryRecord[];
  readonly changes?: ChangelogEntry[];
  readonly hosts?: HostStatus[];
  readonly needsSession: boolean;
  readonly error?: string;
}

interface LoadedPage {
  page: Page;
  scopeKey: string;
  version: number;
  data: PageData;
}

interface CachedConfig {
  resolvedKey: string;
  version: number;
  config: ConfigResponse;
}

interface ScopedStatus {
  scopeKey: string;
  version: number;
  status?: StatusResponse;
  error?: string;
}

async function loadPage(
  page: Page,
  config: ConfigResponse,
  scope: WorkspaceScope,
  needsSession: boolean,
  signal: AbortSignal,
): Promise<PageData> {
  if (page === "hosts") {
    const result = await api.hosts(scope, { signal });
    return { hosts: result.hosts, needsSession: false };
  }
  if (page === "settings") return { config, needsSession: false };
  if (needsSession) return { config, needsSession };
  if (page === "overview") {
    const [memory, records] = await Promise.all([
      optional(api.memory(scope, { signal }), null),
      api.telemetry(scope, { signal, limit: 200, event: "batch" }),
    ]);
    return { config, memory, records, needsSession };
  }
  if (page === "vault") {
    return {
      config,
      memory: await optional(api.memory(scope, { signal }), null),
      needsSession,
    };
  }
  if (page === "evolution") {
    return {
      config,
      changes: await api.changelog(scope, { signal, limit: 200 }),
      needsSession,
    };
  }
  const records = await api.telemetry(scope, { signal, limit: 200 });
  return { config, records, needsSession };
}

export function App() {
  const { t } = useI18n();
  const toast = useToast();
  const [page, setPage] = useState<Page>("overview");
  const [{ workspace, session }, setLocation] = useState(initialScope);
  const lastSearch = useRef(window.location.search);
  const scope = useMemo(
    () => ({ ...(workspace && { workspace }), ...(session && { session }) }),
    [workspace, session],
  );
  const scopeKey = JSON.stringify(scope);
  const [loaded, setLoaded] = useState<LoadedPage>();
  const resolvedLoad = useRef<LoadedPage | undefined>(undefined);
  const configCache = useRef<CachedConfig | undefined>(undefined);
  const [runtime, setRuntime] = useState<ScopedStatus>();
  const statusCache = useRef<ScopedStatus | undefined>(undefined);
  const [version, setVersion] = useState(0);
  const [anchor, setAnchor] = useState<AnchorTarget>();
  const [pending, setPending] = useState<"verify" | "drain">();
  const actionController = useRef<AbortController | undefined>(undefined);
  const data =
    loaded?.page === page && loaded.scopeKey === scopeKey
      ? loaded.data
      : undefined;
  const refreshing = data === undefined || loaded?.version !== version;
  const status =
    runtime?.scopeKey === scopeKey && runtime.version === version
      ? runtime.status
      : undefined;
  const statusError =
    runtime?.scopeKey === scopeKey && runtime.version === version
      ? runtime.error
      : undefined;

  useEffect(() => {
    const previous = resolvedLoad.current;
    resolvedLoad.current = undefined;
    if (
      previous?.page === page &&
      previous.scopeKey === scopeKey &&
      previous.version === version
    )
      return;

    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      // 避免 StrictMode 检查已取消的 effect 时发出请求。
      await Promise.resolve();
      if (signal.aborted) return;
      const requested = WorkspaceQuerySchema.parse(JSON.parse(scopeKey));
      const cached = configCache.current;
      const config =
        cached?.resolvedKey === scopeKey && cached.version === version
          ? cached.config
          : await api.config(requested, { signal });
      if (signal.aborted) return;
      const workspace = config.workspaceRoot;
      const resolved = {
        workspace,
        ...(requested.session && { session: requested.session }),
      };
      const resolvedKey = JSON.stringify(resolved);
      configCache.current = { resolvedKey, version, config };
      const needsSession =
        config.effective.memoryScope === "session" && !resolved.session;
      async function loadStatus() {
        const cached = statusCache.current;
        if (cached?.scopeKey === resolvedKey && cached.version === version)
          return;
        await api.status(resolved, { signal }).then(
          (status) => {
            if (signal.aborted) return;
            const next = { scopeKey: resolvedKey, version, status };
            statusCache.current = next;
            setRuntime(next);
          },
          (error: unknown) => {
            if (!signal.aborted) {
              statusCache.current = undefined;
              setRuntime({
                scopeKey: resolvedKey,
                version,
                error: errorMessage(error),
              });
            }
          },
        );
      }
      if (needsSession) {
        statusCache.current = undefined;
        setRuntime(undefined);
      }
      const [next] = await Promise.all([
        loadPage(page, config, resolved, needsSession, signal),
        needsSession ? undefined : loadStatus(),
      ]);
      if (signal.aborted) return;
      const result = { page, scopeKey: resolvedKey, version, data: next };
      setLoaded(result);
      if (resolvedKey !== scopeKey) {
        resolvedLoad.current = result;
        setLocation({ workspace, session: requested.session ?? "" });
      }
    }
    void load().catch((error: unknown) => {
      if (!signal.aborted)
        setLoaded({
          page,
          scopeKey,
          version,
          data: { needsSession: false, error: errorMessage(error) },
        });
    });
    return () => controller.abort();
  }, [page, scopeKey, version]);

  useEffect(() => {
    const update = () => {
      const { search } = window.location;
      if (search === lastSearch.current) return;
      actionController.current?.abort();
      lastSearch.current = search;
      setLocation(initialScope());
      setAnchor(undefined);
    };
    window.addEventListener("popstate", update);
    return () => window.removeEventListener("popstate", update);
  }, []);

  function refresh() {
    configCache.current = undefined;
    statusCache.current = undefined;
    setRuntime(undefined);
    setVersion((previous) => previous + 1);
  }
  function selectPage(next: Page) {
    actionController.current?.abort();
    if (next !== page) setAnchor(undefined);
    setPage(next);
  }
  function updateScope(path: string, id: string) {
    actionController.current?.abort();
    const url = new URL(location.href);
    if (path) url.searchParams.set("workspace", path);
    else url.searchParams.delete("workspace");
    if (id) url.searchParams.set("session", id);
    else url.searchParams.delete("session");
    history.pushState(null, "", url);
    lastSearch.current = window.location.search;
    setLocation({ workspace: path, session: id });
    setAnchor(undefined);
  }
  function openAnchor(next: AnchorTarget) {
    setAnchor(next);
    setPage("vault");
  }
  async function run(action: "verify" | "drain") {
    if (!workspace || pending) return;
    const controller = new AbortController();
    actionController.current = controller;
    setPending(action);
    try {
      const request = {
        workspaceRoot: workspace,
        ...(session && { sessionId: session }),
      };
      if (action === "verify") {
        const result = await api.verify(request, { signal: controller.signal });
        if (result.valid) toast(t("verificationOk"), "success");
        else
          toast(
            t("verificationFailed") +
              " · " +
              result.errors
                .map(({ code, message }) => `${code} ${message}`)
                .join(" · "),
            "danger",
          );
      } else {
        await api.drain(request, { signal: controller.signal });
        toast(t("drainDone"), "success");
      }
    } catch (error) {
      if (!controller.signal.aborted) toast(errorMessage(error), "danger");
    } finally {
      if (actionController.current === controller) {
        actionController.current = undefined;
        setPending(undefined);
      }
      if (!controller.signal.aborted) refresh();
    }
  }
  const actions = {
    onVerify: () => void run("verify"),
    onDrain: () => void run("drain"),
    ...(pending && { pending }),
  };
  let content = null;
  if (data?.needsSession && page !== "hosts" && page !== "settings") {
    content = (
      <p role="status" className="text-sm text-muted">
        {t("sessionRequired")}
      </p>
    );
  } else if (data?.error) {
    content = <Alert>{data.error}</Alert>;
  } else if (data) {
    switch (page) {
      case "overview":
        content = (
          <OverviewPage
            status={status}
            memory={data.memory}
            records={data.records ?? []}
            scope={scope}
            actions={actions}
            onAnchor={openAnchor}
            onArchives={() => selectPage("vault")}
          />
        );
        break;
      case "vault":
        content = (
          <VaultPage
            key={scopeKey}
            memory={data.memory}
            scope={scope}
            refreshVersion={version}
            {...(anchor && { initialAnchor: anchor })}
          />
        );
        break;
      case "evolution":
        content = (
          <EvolutionPage
            key={scopeKey}
            entries={data.changes ?? []}
            scope={scope}
            onAnchor={openAnchor}
          />
        );
        break;
      case "runtime":
        content = (
          <RuntimePage
            status={status}
            records={data.records ?? []}
            actions={actions}
          />
        );
        break;
      case "hosts":
        content = <HostsPage records={data.hosts} />;
        break;
      case "settings":
        content = (
          <SettingsPage
            config={data.config}
            workspace={workspace}
            onSave={refresh}
          />
        );
        break;
    }
  }
  return (
    <AppShell
      page={page}
      workspace={workspace}
      session={session}
      status={status}
      refreshing={refreshing}
      onPage={selectPage}
      onScope={updateScope}
      onRefresh={refresh}
    >
      {statusError !== undefined && (
        <Alert>
          {t("statusLoadFailed")} {statusError}
        </Alert>
      )}
      {!data && (
        <p role="status" className="text-sm text-muted">
          {t("loading")}
        </p>
      )}
      {content}
    </AppShell>
  );
}
