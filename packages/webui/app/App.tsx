import { useEffect, useMemo, useState } from "react";
import type { AnchorTarget } from "@/app/components/arm/MarkdownPreview";
import { useToast } from "@/app/components/ui/Toast";
import { AppShell, type Page } from "@/app/layouts/AppShell";
import { ApiError, api } from "@/app/lib/api";
import { useI18n } from "@/app/lib/i18n";
import type {
  ChangelogEntry,
  ConfigResponse,
  HostStatus,
  MemoryResponse,
  StatusResponse,
  TelemetryRecord,
  WorkspaceScope,
} from "@/app/lib/types";
import { EvolutionPage } from "@/app/pages/EvolutionPage";
import { HostsPage } from "@/app/pages/HostsPage";
import { OverviewPage } from "@/app/pages/OverviewPage";
import { RuntimePage } from "@/app/pages/RuntimePage";
import { SettingsPage } from "@/app/pages/SettingsPage";
import { VaultPage } from "@/app/pages/VaultPage";

const defaultWorkspace =
  document.querySelector<HTMLMetaElement>('meta[name="arm-workspace"]')
    ?.content ?? "";

function initialScope() {
  const params = new URLSearchParams(location.search);
  return {
    workspace: params.get("workspace") || defaultWorkspace,
    session: params.get("session") ?? "",
  };
}

function optional<T, F>(request: Promise<T>, missing: F): Promise<T | F> {
  return request.catch((error: unknown) => {
    if (error instanceof ApiError && error.status === 404) return missing;
    throw error;
  });
}

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

interface ConsoleData {
  config: ConfigResponse | undefined;
  status: StatusResponse | undefined;
  memory: MemoryResponse | null | undefined;
  records: TelemetryRecord[];
  changes: ChangelogEntry[];
  hosts: HostStatus[] | undefined;
  needsSession: boolean;
  errors: Partial<Record<Page, string[]>>;
}

async function loadConsole(scope: WorkspaceScope): Promise<ConsoleData> {
  const [config, hosts] = await Promise.allSettled([
    api.config(scope),
    api.hosts(scope),
  ]);
  const data: ConsoleData = {
    config: undefined,
    status: undefined,
    memory: undefined,
    records: [],
    changes: [],
    hosts: undefined,
    needsSession: false,
    errors: {},
  };
  function read<T>(
    result: PromiseSettledResult<T>,
    pages: readonly Page[],
  ): T | undefined {
    if (result.status === "fulfilled") return result.value;
    for (const page of pages) {
      const errors = data.errors[page] ?? [];
      data.errors[page] = [...errors, message(result.reason)];
    }
  }
  data.config = read(config, ["settings"]);
  data.hosts = read(hosts, ["hosts"])?.hosts;
  data.needsSession =
    data.config?.effective.memoryScope === "session" && !scope.session;
  if (data.needsSession) return data;
  const [status, memory, records, changes] = await Promise.allSettled([
    api.status(scope),
    optional(api.memory(scope), null),
    optional(api.telemetry(scope), []),
    optional(api.changelog(scope), []),
  ]);
  data.status = read(status, ["overview", "runtime"]);
  data.memory = read(memory, ["overview", "vault"]);
  data.records = read(records, ["overview", "runtime"]) ?? [];
  data.changes = read(changes, ["evolution"]) ?? [];
  return data;
}

export function App() {
  const { t } = useI18n();
  const toast = useToast();
  const [page, setPage] = useState<Page>("overview");
  const [{ workspace, session }, setLocation] = useState(initialScope);
  const scope = useMemo(
    () => ({ ...(workspace && { workspace }), ...(session && { session }) }),
    [workspace, session],
  );
  const [loaded, setLoaded] = useState<{
    scope: WorkspaceScope;
    version: number;
    data: ConsoleData;
  }>();
  const [version, setVersion] = useState(0);
  const [anchor, setAnchor] = useState<AnchorTarget>();
  const [pending, setPending] = useState<"verify" | "drain">();
  const data = loaded?.scope === scope ? loaded.data : undefined;
  const refreshing = loaded?.scope !== scope || loaded.version !== version;

  useEffect(() => {
    let active = true;
    void loadConsole(scope).then((data) => {
      if (active) setLoaded({ scope, version, data });
    });
    return () => {
      active = false;
    };
  }, [scope, version]);

  useEffect(() => {
    const update = () => {
      setLocation(initialScope());
      setAnchor(undefined);
    };
    window.addEventListener("popstate", update);
    return () => window.removeEventListener("popstate", update);
  }, []);

  const refresh = () => setVersion((previous) => previous + 1);
  function selectPage(next: Page) {
    if (next !== page) setAnchor(undefined);
    setPage(next);
  }
  function updateScope(path: string, id: string) {
    const url = new URL(location.href);
    if (path) url.searchParams.set("workspace", path);
    else url.searchParams.delete("workspace");
    if (id) url.searchParams.set("session", id);
    else url.searchParams.delete("session");
    history.pushState(null, "", url);
    setLocation({ workspace: path || defaultWorkspace, session: id });
    setAnchor(undefined);
  }
  function openAnchor(next: AnchorTarget) {
    setAnchor(next);
    setPage("vault");
  }
  async function run(action: "verify" | "drain") {
    if (!workspace || pending) return;
    setPending(action);
    try {
      const request = {
        workspaceRoot: workspace,
        ...(session && { sessionId: session }),
      };
      if (action === "verify") {
        const result = await api.verify(request);
        if (result.valid) toast(t("verificationOk"), "success");
        else
          toast(
            t("verificationFailed") +
              " · " +
              result.errors
                .map(({ code, message }) => code + " " + message)
                .join(" · "),
            "error",
          );
      } else {
        await api.drain(request);
        toast(t("drainDone"), "success");
      }
    } catch (error) {
      toast(message(error), "error");
    } finally {
      setPending(undefined);
      refresh();
    }
  }
  const actions = {
    onVerify: () => void run("verify"),
    onDrain: () => void run("drain"),
    ...(pending && { pending }),
  };
  const scopeKey = JSON.stringify([workspace, session]);
  const content =
    data &&
    (data.needsSession && page !== "hosts" && page !== "settings" ? (
      <p role="status" className="text-sm text-muted">
        {t("sessionRequired")}
      </p>
    ) : (
      {
        overview: (
          <OverviewPage
            status={data.status}
            memory={data.memory}
            records={data.records}
            actions={actions}
            onAnchor={openAnchor}
            onArchives={() => selectPage("vault")}
          />
        ),
        vault: (
          <VaultPage
            key={scopeKey}
            memory={data.memory}
            scope={scope}
            {...(anchor && { initialAnchor: anchor })}
          />
        ),
        evolution: (
          <EvolutionPage
            key={scopeKey}
            entries={data.changes}
            onAnchor={openAnchor}
          />
        ),
        runtime: (
          <RuntimePage
            status={data.status}
            records={data.records}
            actions={actions}
            onRefresh={refresh}
            refreshing={refreshing}
          />
        ),
        hosts: <HostsPage records={data.hosts} />,
        settings: (
          <SettingsPage
            key={scopeKey}
            config={data.config}
            workspace={workspace}
            onSave={refresh}
          />
        ),
      }[page]
    ));
  return (
    <AppShell
      page={page}
      workspace={workspace}
      session={session}
      status={data?.status}
      refreshing={refreshing}
      onPage={selectPage}
      onScope={updateScope}
      onRefresh={refresh}
    >
      {!data && (
        <p role="status" className="text-sm text-muted">
          {t("loading")}
        </p>
      )}
      {data?.errors[page]?.map((error, index) => (
        <p
          key={error + index}
          role="alert"
          className="wrap-anywhere rounded-lg bg-danger-soft p-3 text-sm text-danger"
        >
          {error}
        </p>
      ))}
      {content}
    </AppShell>
  );
}
