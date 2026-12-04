import type { ArmConfigOverrides } from "@windki/arm-core";
import {
  Activity,
  Brain,
  Circle,
  Cloud,
  Cpu,
  Database,
  FlaskConical,
  Gauge,
  Globe,
  KeyRound,
  Layers,
  Save,
  SlidersHorizontal,
  Sparkles,
  Zap,
} from "lucide-react";
import type { FormEvent, ReactElement } from "react";
import { cloneElement, useId, useState } from "react";
import { Badge } from "@/app/components/ui/Badge";
import { Button } from "@/app/components/ui/Button";
import { Card, CardBody, CardHeader } from "@/app/components/ui/Card";
import { Tabs } from "@/app/components/ui/Tabs";
import { useToast } from "@/app/components/ui/Toast";
import { api } from "@/app/lib/api";
import { useI18n } from "@/app/lib/i18n";
import type {
  ConfigResponse,
  ConfigUpdate,
  ConnectionTestResult,
} from "@/app/lib/types";

const presets = [
  {
    label: "OpenAI · gpt-5.4-mini",
    icon: Sparkles,
    provider: "openai",
    model: "gpt-5.4-mini",
    env: "OPENAI_API_KEY",
    baseUrl: "https://api.openai.com/v1",
  },
  {
    label: "Anthropic · Claude",
    icon: Brain,
    provider: "anthropic",
    model: "claude-sonnet-4-5",
    env: "ANTHROPIC_API_KEY",
    baseUrl: "https://api.anthropic.com/v1",
  },
  {
    label: "DeepSeek · deepseek-flash",
    icon: Cloud,
    provider: "openai-compatible",
    model: "deepseek-flash",
    env: "DEEPSEEK_API_KEY",
    baseUrl: "https://api.deepseek.com",
  },
] as const;
const textFields = ["memorizerModel", "baseUrl", "apiKeyEnv"] as const;
const numbers = [
  "maxDeltaChars",
  "maxActiveLines",
  "maxActiveBytes",
  "maxVerificationRetries",
  "maxImageBytes",
] as const;
const providers = ["openai", "anthropic", "openai-compatible"] as const;
const memoryScopes = ["workspace", "session"] as const;
const efforts = [
  { id: "none", icon: Zap },
  { id: "minimal", icon: Circle },
  { id: "low", icon: Activity },
  { id: "medium", icon: Gauge },
  { id: "high", icon: Brain },
  { id: "default", icon: Cpu },
] as const;
const effortIds = [...efforts.map(({ id }) => id), ""] as const;
type Effort = (typeof effortIds)[number];
type Scope = ConfigUpdate["scope"];

export function SettingsPage({
  config,
  workspace,
  onSave,
}: {
  config: ConfigResponse | undefined;
  workspace: string;
  onSave: () => void;
}) {
  const { t } = useI18n();
  const [scope, setScope] = useState<Scope>("workspace");
  return (
    <>
      <Tabs
        label={t("configScope")}
        value={scope}
        onChange={setScope}
        items={[
          { id: "workspace", label: t("workspace"), icon: Layers },
          { id: "global", label: t("global"), icon: Globe },
        ]}
      />
      {config && (
        <SettingsForm
          key={scope + JSON.stringify(config[scope])}
          config={config}
          workspace={workspace}
          scope={scope}
          onSave={onSave}
        />
      )}
    </>
  );
}

function SettingsForm({
  config,
  workspace,
  scope,
  onSave,
}: {
  config: ConfigResponse;
  workspace: string;
  scope: Scope;
  onSave: () => void;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const formId = useId();
  const saved = config[scope];
  const [draft, setDraft] = useState<
    Partial<Record<keyof ArmConfigOverrides, string>>
  >({});
  const [clearApiKey, setClearApiKey] = useState(false);
  const [pending, setPending] = useState<"save" | "test">();
  const [result, setResult] = useState<ConnectionTestResult>();
  const [error, setError] = useState<string>();
  const value = (key: keyof ArmConfigOverrides) =>
    draft[key] ??
    (key !== "apiKey" && saved[key] !== undefined ? String(saved[key]) : "");
  const set = (key: keyof ArmConfigOverrides, next: string) =>
    setDraft((current) => ({ ...current, [key]: next }));
  const enabledOverride = value("enabled");
  const inheritedEnabled =
    scope === "workspace" ? (config.global.enabled ?? true) : true;
  const enabled = enabledOverride
    ? enabledOverride === "true"
    : inheritedEnabled;

  function input(): ConfigUpdate {
    const overrides: ArmConfigOverrides = {};
    const clearKeys: NonNullable<ConfigUpdate["clearKeys"]> = [];
    const read = (key: keyof ArmConfigOverrides) => {
      const current = draft[key]?.trim();
      if (current === undefined) return "";
      if (!current && key !== "apiKey" && saved[key] !== undefined)
        clearKeys.push(key);
      return current;
    };
    const enabled = read("enabled");
    if (enabled) overrides.enabled = enabled === "true";
    const provider = read("memorizerProvider");
    const providerValue = providers.find((option) => option === provider);
    if (providerValue) overrides.memorizerProvider = providerValue;
    const memoryScope = read("memoryScope");
    const memoryScopeValue = memoryScopes.find(
      (option) => option === memoryScope,
    );
    if (memoryScopeValue) overrides.memoryScope = memoryScopeValue;
    const effort = read("reasoningEffort");
    const effortValue = efforts.find(({ id }) => id === effort)?.id;
    if (effortValue) overrides.reasoningEffort = effortValue;
    for (const key of textFields) {
      const current = read(key);
      if (current) overrides[key] = current;
    }
    for (const key of numbers) {
      const current = read(key);
      if (current) overrides[key] = Number(current);
    }
    const apiKey = value("apiKey").trim();
    if (!clearApiKey && apiKey) overrides.apiKey = apiKey;
    return {
      scope,
      ...(workspace && { workspaceRoot: workspace }),
      overrides,
      clearKeys,
      clearApiKey,
    };
  }

  async function submit(action: "save" | "test") {
    setPending(action);
    setError(undefined);
    setResult(undefined);
    try {
      const update = input();
      if (action === "test") {
        const next = await api.testConnection(update);
        setResult(next);
        toast(
          t(next.ok ? "connectionOk" : "connectionFailed"),
          next.ok ? "success" : "error",
        );
      } else {
        await api.saveConfig(update);
        setDraft({});
        setClearApiKey(false);
        onSave();
        toast(t("settingsSaved"), "success");
      }
    } catch (cause) {
      setError(
        cause instanceof Error && cause.name === "ApiError"
          ? t("settingsRequestError")
          : t("unavailable"),
      );
      toast(t("settingsRequestError"), "error");
    } finally {
      setPending(undefined);
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const submitter =
      event.nativeEvent instanceof SubmitEvent
        ? event.nativeEvent.submitter
        : null;
    void submit(submitter?.getAttribute("value") === "test" ? "test" : "save");
  }

  function field(
    key: keyof ArmConfigOverrides,
    label: string,
    control: ReactElement<{ id?: string; "aria-describedby"?: string }>,
  ) {
    const effective = key !== "apiKey" ? config.effective[key] : undefined;
    const id = formId + "-" + key;
    return (
      <div key={key} className="console-field">
        <label htmlFor={id} className="font-medium">
          {label}
        </label>
        {cloneElement(control, {
          id,
          ...(effective !== undefined && {
            "aria-describedby": id + "-effective",
          }),
        })}
        {effective !== undefined && (
          <small id={id + "-effective"} className="text-muted">
            {t("effectiveValue")} ·{" "}
            {typeof effective === "boolean"
              ? t(effective ? "enabled" : "disabled")
              : String(effective)}
          </small>
        )}
      </div>
    );
  }

  return (
    <form className="grid gap-5" onSubmit={onSubmit}>
      <Card>
        <CardHeader
          icon={Cloud}
          title={t("providerPresets")}
          subtitle={t(
            scope === "workspace"
              ? "workspaceInheritance"
              : "globalInheritance",
          )}
        />
        <CardBody className="flex flex-wrap gap-2">
          {presets.map((preset) => (
            <Button
              key={preset.provider}
              icon={preset.icon}
              onClick={() =>
                setDraft((current) => ({
                  ...current,
                  memorizerProvider: preset.provider,
                  memorizerModel: preset.model,
                  apiKeyEnv: preset.env,
                  baseUrl: preset.baseUrl,
                }))
              }
            >
              {preset.label}
            </Button>
          ))}
        </CardBody>
      </Card>
      <Card>
        <CardHeader icon={SlidersHorizontal} title={t("memorizerSettings")} />
        <CardBody className="grid gap-5">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            <div className="console-field">
              <span>{t("memoryEnabled")}</span>
              <div className="flex min-h-9 flex-wrap items-center gap-2">
                <Button
                  role="switch"
                  aria-label={t("memoryEnabled")}
                  aria-checked={enabled}
                  onClick={() => set("enabled", String(!enabled))}
                >
                  {t(enabled ? "enabled" : "disabled")}
                </Button>
                {enabledOverride ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => set("enabled", "")}
                  >
                    {t("inherit")}
                  </Button>
                ) : (
                  <Badge>{t("inherit")}</Badge>
                )}
              </div>
            </div>
            {field(
              "memorizerProvider",
              t("provider"),
              <select
                value={value("memorizerProvider")}
                onChange={(event) =>
                  set("memorizerProvider", event.target.value)
                }
              >
                <option value="">{t("inherit")}</option>
                {providers.map((provider) => (
                  <option key={provider} value={provider}>
                    {provider}
                  </option>
                ))}
              </select>,
            )}
            {textFields.map((key) =>
              field(
                key,
                t(key === "memorizerModel" ? "model" : key),
                <input
                  autoComplete="off"
                  type={key === "baseUrl" ? "url" : "text"}
                  value={value(key)}
                  placeholder={t("inherit")}
                  onChange={(event) => set(key, event.target.value)}
                />,
              ),
            )}
          </div>
          <div className="grid gap-2">
            <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
              {t("reasoningEffort")}{" "}
              <Badge>
                {t("effectiveValue")} · {t(config.effective.reasoningEffort)}
              </Badge>
            </div>
            <Tabs<Effort>
              label={t("reasoningEffort")}
              value={
                effortIds.find((item) => item === value("reasoningEffort")) ??
                ""
              }
              onChange={(next) => set("reasoningEffort", next)}
              items={[
                { id: "", label: t("inherit") },
                ...efforts.map(({ id, icon }) => ({ id, label: t(id), icon })),
              ]}
            />
            <p className="text-sm text-muted">{t("reasoningHint")}</p>
          </div>
        </CardBody>
      </Card>
      <Card>
        <CardHeader icon={KeyRound} title={t("credentials")} />
        <CardBody className="grid gap-3">
          {field(
            "apiKey",
            t("apiKey"),
            <input
              type="password"
              autoComplete="new-password"
              value={value("apiKey")}
              disabled={clearApiKey}
              placeholder={
                saved.apiKeyPreview ??
                config.effective.apiKeyPreview ??
                t("noApiKey")
              }
              onChange={(event) => set("apiKey", event.target.value)}
            />,
          )}
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={clearApiKey}
              disabled={!saved.hasApiKey}
              onChange={(event) => setClearApiKey(event.target.checked)}
            />
            {t("clearApiKey")}
          </label>
        </CardBody>
      </Card>
      <details className="console-advanced">
        <summary className="console-summary">
          <Database size={16} aria-hidden />
          {t("advanced")}
        </summary>
        <div className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {field(
            "memoryScope",
            t("memoryScope"),
            <select
              value={value("memoryScope")}
              onChange={(event) => set("memoryScope", event.target.value)}
            >
              <option value="">{t("inherit")}</option>
              {memoryScopes.map((item) => (
                <option key={item} value={item}>
                  {t(item)}
                </option>
              ))}
            </select>,
          )}
          {numbers.map((key) =>
            field(
              key,
              t(key),
              <input
                type="number"
                min={key === "maxVerificationRetries" ? 0 : 1}
                step={1}
                value={value(key)}
                placeholder={t("inherit")}
                onChange={(event) => set(key, event.target.value)}
              />,
            ),
          )}
        </div>
      </details>
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          value="save"
          icon={Save}
          variant="primary"
          disabled={pending !== undefined}
          loading={pending === "save"}
        >
          {t("saveSettings")}
        </Button>
        <Button
          type="submit"
          value="test"
          icon={FlaskConical}
          disabled={pending !== undefined}
          loading={pending === "test"}
        >
          {t("testConnection")}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      {result && (
        <Card>
          <CardHeader
            icon={FlaskConical}
            title={t(result.ok ? "connectionOk" : "connectionFailed")}
            action={
              <Badge tone={result.ok ? "active" : "contradicted"}>
                {Math.round(result.latencyMs)} ms
              </Badge>
            }
          />
          <CardBody>
            <p role="status" className="wrap-anywhere text-sm text-muted">
              {result.message}
            </p>
          </CardBody>
        </Card>
      )}
    </form>
  );
}
