import { SessionIdSchema } from "@windki/arm-core/contracts";
import {
  Activity,
  BookOpen,
  Database,
  FolderOpen,
  GitCommitHorizontal,
  Languages,
  Layers,
  LayoutDashboard,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plug,
  RefreshCw,
  SlidersHorizontal,
  Sun,
} from "lucide-react";
import type { ReactNode } from "react";
import { useId, useState } from "react";
import type { StatusResponse } from "@/contracts";
import { formatZodError } from "@/validation";
import { Alert } from "../components/ui/Alert";
import { Badge } from "../components/ui/Badge";
import { Button } from "../components/ui/Button";
import { Drawer } from "../components/ui/Drawer";
import { useI18n } from "../lib/i18n";
import { useTheme } from "../lib/theme";

const groups = [
  {
    label: "monitor",
    items: [
      { id: "overview", icon: LayoutDashboard },
      { id: "runtime", icon: Activity },
    ],
  },
  {
    label: "memory",
    items: [
      { id: "vault", icon: BookOpen },
      { id: "evolution", icon: GitCommitHorizontal },
    ],
  },
  {
    label: "system",
    items: [
      { id: "hosts", icon: Plug },
      { id: "settings", icon: SlidersHorizontal },
    ],
  },
] as const;

export type Page = (typeof groups)[number]["items"][number]["id"];

export function AppShell({
  page,
  workspace,
  session,
  status,
  refreshing,
  onPage,
  onScope,
  onRefresh,
  children,
}: {
  page: Page;
  workspace: string;
  session: string;
  status: StatusResponse | undefined;
  refreshing: boolean;
  onPage: (page: Page) => void;
  onScope: (workspace: string, session: string) => void;
  onRefresh: () => void;
  children: ReactNode;
}) {
  const { t, locale, setLocale } = useI18n();
  const { theme, setTheme } = useTheme();
  const [collapsed, setCollapsed] = useState(false);
  const [mobile, setMobile] = useState(false);
  const online = status?.diagnostics.daemonRunning;
  const version = status ? `v${status.committedVersion}` : undefined;
  const daemonLabel = t(
    online === undefined
      ? "daemonUnknown"
      : online
        ? "daemonOnline"
        : "daemonOffline",
  );
  const navigation = (rail: boolean) => (
    <nav aria-label={t("navigation")} className="grid gap-5">
      {groups.map(({ label, items }) => (
        <div key={label} className="grid gap-1">
          <div
            className={rail ? "sr-only" : "px-2 text-xs font-medium text-muted"}
          >
            {t(label)}
          </div>
          {items.map(({ id, icon: Icon }) => (
            <button
              key={id}
              type="button"
              className="console-nav"
              aria-current={page === id ? "page" : undefined}
              title={rail ? t(id) : undefined}
              onClick={() => {
                onPage(id);
                setMobile(false);
              }}
            >
              <Icon size={18} aria-hidden />
              <span className={rail ? "sr-only" : undefined}>{t(id)}</span>
            </button>
          ))}
        </div>
      ))}
    </nav>
  );

  return (
    <div className="console-shell" data-rail={collapsed}>
      <aside className="console-sidebar" aria-label="ARM Memory">
        <div
          className={
            collapsed ? "mb-7 self-center" : "mb-7 flex items-center gap-2"
          }
        >
          <span className="ui-medallion">
            <Database size={18} aria-hidden />
          </span>
          {!collapsed && (
            <span className="flex-1 font-semibold">ARM Memory</span>
          )}
          {!collapsed && (
            <Button
              variant="ghost"
              size="sm"
              icon={PanelLeftClose}
              title={t("collapseNav")}
              aria-label={t("collapseNav")}
              onClick={() => setCollapsed(true)}
            />
          )}
        </div>
        {collapsed && (
          <Button
            className="mb-4 self-center"
            variant="ghost"
            size="sm"
            icon={PanelLeftOpen}
            title={t("expandNav")}
            aria-label={t("expandNav")}
            onClick={() => setCollapsed(false)}
          />
        )}
        {navigation(collapsed)}
        <div
          className={`mt-auto grid min-w-0 gap-2 border-t border-line pt-4 ${collapsed ? "justify-items-center" : "justify-items-start"}`}
          title={daemonLabel}
        >
          <Badge icon={Activity} tone={online ? "success" : "neutral"}>
            <span className={collapsed ? "sr-only" : undefined}>
              {daemonLabel}
            </span>
          </Badge>
          <span
            className="max-w-full truncate font-mono text-xs text-muted"
            title={version}
          >
            {version ?? "–"}
          </span>
        </div>
      </aside>
      <Drawer
        open={mobile}
        onClose={() => setMobile(false)}
        title="ARM Memory"
        icon={Database}
      >
        {navigation(false)}
      </Drawer>
      <div className="min-w-0">
        <header className="console-topbar">
          <div className="lg:hidden">
            <Button
              icon={Menu}
              variant="ghost"
              aria-label={t("navigation")}
              onClick={() => setMobile(true)}
            />
          </div>
          <ScopeForm
            key={JSON.stringify([workspace, session])}
            workspace={workspace}
            session={session}
            onScope={onScope}
          />
          <div className="ml-auto flex items-center gap-1">
            <Button
              icon={RefreshCw}
              variant="ghost"
              loading={refreshing}
              title={t("refresh")}
              aria-label={t("refresh")}
              onClick={onRefresh}
            />
            <Button
              icon={Languages}
              variant="ghost"
              title={t("preferredLanguage")}
              aria-label={t("preferredLanguage")}
              onClick={() => setLocale(locale === "en" ? "zh-CN" : "en")}
            >
              {locale === "en" ? "中文" : "EN"}
            </Button>
            <Button
              icon={theme === "light" ? Moon : Sun}
              variant="ghost"
              title={t(theme === "light" ? "darkMode" : "lightMode")}
              aria-label={t(theme === "light" ? "darkMode" : "lightMode")}
              onClick={() => setTheme(theme === "light" ? "dark" : "light")}
            />
          </div>
        </header>
        <main
          className="mx-auto grid max-w-[100rem] gap-6 p-4 sm:p-6 xl:p-8"
          aria-busy={refreshing}
        >
          <h1 className="text-2xl font-semibold">{t(page)}</h1>
          {children}
        </main>
      </div>
    </div>
  );
}

function ScopeForm({
  workspace,
  session,
  onScope,
}: {
  workspace: string;
  session: string;
  onScope: (workspace: string, session: string) => void;
}) {
  const { t } = useI18n();
  const [path, setPath] = useState(workspace);
  const [id, setId] = useState(session);
  const [error, setError] = useState<string>();
  const errorId = useId();
  return (
    <form
      className="console-scope"
      onSubmit={(event) => {
        event.preventDefault();
        const result = SessionIdSchema.optional().safeParse(
          id.trim() || undefined,
          { error: () => t("invalidSessionId") },
        );
        if (!result.success) {
          setError(formatZodError(result.error));
          return;
        }
        setError(undefined);
        onScope(path.trim(), result.data ?? "");
      }}
    >
      <label className="console-scope-field">
        <FolderOpen size={16} aria-hidden />
        <span className="sr-only">{t("workspace")}</span>
        <input
          value={path}
          onChange={(event) => setPath(event.target.value)}
          placeholder={t("workspace")}
          title={t("workspace")}
        />
      </label>
      <label className="console-scope-field">
        <Layers size={16} aria-hidden />
        <span className="sr-only">{t("session")}</span>
        <input
          value={id}
          onChange={(event) => {
            setId(event.target.value);
            setError(undefined);
          }}
          placeholder={t("optionalSession")}
          title={t("optionalSession")}
          aria-invalid={error !== undefined}
          aria-describedby={error ? errorId : undefined}
        />
      </label>
      <Button
        size="sm"
        type="submit"
        disabled={path.trim() === workspace && id.trim() === session}
      >
        {t("apply")}
      </Button>
      {error && (
        <div className="w-full" id={errorId}>
          <Alert>{error}</Alert>
        </div>
      )}
    </form>
  );
}
