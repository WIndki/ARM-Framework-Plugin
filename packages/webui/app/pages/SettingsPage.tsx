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
import type { FormEvent, ReactNode } from "react";
import { useEffect, useId, useRef, useState } from "react";
import {
  type ArmConfigOverrides,
  type ConfigResponse,
  type ConfigUpdate,
  type ConnectionTestResult,
  Efforts,
  MemoryScopes,
  Providers,
} from "@/contracts";
import { Alert } from "../components/ui/Alert";
import { Badge } from "../components/ui/Badge";
import { Button } from "../components/ui/Button";
import { Card, CardBody, CardHeader } from "../components/ui/Card";
import { ConfigSection } from "../components/ui/ConfigSection";
import { FormField } from "../components/ui/FormField";
import { Select } from "../components/ui/Select";
import { Tabs } from "../components/ui/Tabs";
import { useToast } from "../components/ui/Toast";
import { api } from "../lib/api";
import { localizeConnectionMessage, useI18n } from "../lib/i18n";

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
const effortIcons = {
  none: Zap,
  minimal: Circle,
  low: Activity,
  medium: Gauge,
  high: Brain,
  default: Cpu,
};
type Effort = (typeof Efforts)[number] | "";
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
  return config ? (
    <SettingsForm config={config} workspace={workspace} onSave={onSave} />
  ) : null;
}

function SettingsForm({
  config,
  workspace,
  onSave,
}: {
  config: ConfigResponse;
  workspace: string;
  onSave: () => void;
}) {
  const { t, locale } = useI18n();
  const toast = useToast();
  const formId = useId();
  const clearApiKeyId = `${formId}-clear-api-key`;
  const [scope, setScope] = useState<Scope>("workspace");
  const [lastSave, setLastSave] = useState<{
    previous: ConfigResponse;
    scope: Scope;
    overrides: ConfigResponse[Scope];
  }>();
  const saved =
    lastSave?.previous === config && lastSave.scope === scope
      ? lastSave.overrides
      : config[scope];
  const [draft, setDraft] = useState<
    Partial<Record<keyof ArmConfigOverrides, string>>
  >({});
  const [clearApiKey, setClearApiKey] = useState(false);
  const [pending, setPending] = useState<"save" | "test">();
  const locked = pending !== undefined;
  const [result, setResult] = useState<ConnectionTestResult>();
  const [error, setError] = useState<string>();
  const submitController = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => submitController.current?.abort(), []);
  function changeScope(next: Scope) {
    if (next === scope || submitController.current) return;
    setScope(next);
    setDraft({});
    setClearApiKey(false);
    setResult(undefined);
    setError(undefined);
  }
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
    const providerValue = Providers.find((option) => option === provider);
    if (providerValue) overrides.memorizerProvider = providerValue;
    const memoryScope = read("memoryScope");
    const memoryScopeValue = MemoryScopes.find(
      (option) => option === memoryScope,
    );
    if (memoryScopeValue) overrides.memoryScope = memoryScopeValue;
    const effort = read("reasoningEffort");
    const effortValue = Efforts.find((option) => option === effort);
    if (effortValue) overrides.reasoningEffort = effortValue;
    for (const key of textFields) {
      const current = read(key);
      if (current) overrides[key] = current;
    }
    for (const key of numbers) {
      const current = read(key);
      if (current) {
        const parsed = Number(current);
        if (
          !/^\d+$/u.test(current) ||
          !Number.isSafeInteger(parsed) ||
          parsed < (key === "maxVerificationRetries" ? 0 : 1)
        )
          throw new RangeError(`${t("settingsRequestError")} · ${t(key)}`);
        overrides[key] = parsed;
      }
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
    if (submitController.current) return;
    const controller = new AbortController();
    submitController.current = controller;
    setPending(action);
    setError(undefined);
    setResult(undefined);
    try {
      const update = input();
      if (action === "test") {
        const next = await api.testConnection(update, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setResult(next);
        toast(
          t(next.ok ? "connectionOk" : "connectionFailed"),
          next.ok ? "success" : "danger",
        );
      } else {
        const { config: overrides } = await api.saveConfig(update, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setLastSave({ previous: config, scope, overrides });
        setDraft({});
        setClearApiKey(false);
        onSave();
        toast(t("settingsSaved"), "success");
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        const message = cause instanceof Error ? cause.message : String(cause);
        setError(message);
        toast(message, "danger");
      }
    } finally {
      if (submitController.current === controller) {
        submitController.current = undefined;
        if (!controller.signal.aborted) setPending(undefined);
      }
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submit("save");
  }

  function field(
    key: keyof ArmConfigOverrides,
    label: string,
    control: (props: {
      id: string;
      "aria-describedby"?: string;
      disabled: boolean;
    }) => ReactNode,
  ) {
    const effective = key !== "apiKey" ? config.effective[key] : undefined;
    const id = `${formId}-${key}`;
    return (
      <FormField
        key={key}
        id={id}
        label={label}
        effective={
          effective === undefined
            ? undefined
            : t("effectiveValue") +
              " · " +
              (typeof effective === "boolean"
                ? t(effective ? "enabled" : "disabled")
                : key === "memoryScope"
                  ? t(config.effective.memoryScope)
                  : String(effective))
        }
      >
        {(props) => control({ ...props, disabled: locked })}
      </FormField>
    );
  }

  return (
    <>
      <Tabs
        label={t("configScope")}
        value={scope}
        onChange={changeScope}
        disabled={locked}
        items={[
          { id: "workspace", label: t("workspace"), icon: Layers },
          { id: "global", label: t("global"), icon: Globe },
        ]}
      />
      <form className="grid gap-5" noValidate onSubmit={onSubmit}>
        <ConfigSection
          icon={Cloud}
          title={t("providerPresets")}
          subtitle={t(
            scope === "workspace"
              ? "workspaceInheritance"
              : "globalInheritance",
          )}
          className="flex flex-wrap gap-2"
        >
          {presets.map((preset) => (
            <Button
              key={preset.label}
              icon={preset.icon}
              disabled={locked}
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
        </ConfigSection>
        <ConfigSection icon={SlidersHorizontal} title={t("memorizerSettings")}>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {field("enabled", t("memoryEnabled"), (props) => (
              <div className="flex min-h-9 flex-wrap items-center gap-2">
                <button
                  {...props}
                  type="button"
                  role="switch"
                  aria-checked={enabled}
                  className="ui-switch"
                  onClick={() => set("enabled", String(!enabled))}
                >
                  <span className="ui-switch-thumb" aria-hidden />
                </button>
                <span className="text-muted" aria-hidden>
                  {t(enabled ? "enabled" : "disabled")}
                </span>
                {enabledOverride ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={locked}
                    onClick={() => set("enabled", "")}
                  >
                    {t("resetToInherit")}
                  </Button>
                ) : (
                  <Badge>{t("inherit")}</Badge>
                )}
              </div>
            ))}
            {field("memorizerProvider", t("provider"), (props) => (
              <Select
                {...props}
                value={value("memorizerProvider")}
                onChange={(provider) => set("memorizerProvider", provider)}
                options={[
                  { value: "", label: t("inherit") },
                  ...Providers.map((provider) => ({
                    value: provider,
                    label: provider,
                  })),
                ]}
              />
            ))}
            {textFields.map((key) =>
              field(
                key,
                t(key === "memorizerModel" ? "model" : key),
                (props) => (
                  <input
                    {...props}
                    autoComplete="off"
                    type="text"
                    inputMode={key === "baseUrl" ? "url" : undefined}
                    value={value(key)}
                    placeholder={t("inherit")}
                    onChange={(event) => set(key, event.target.value)}
                  />
                ),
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
              disabled={locked}
              value={
                Efforts.find((item) => item === value("reasoningEffort")) ?? ""
              }
              onChange={(next) => set("reasoningEffort", next)}
              items={[
                { id: "", label: t("inherit") },
                ...Efforts.map((id) => ({
                  id,
                  label: t(id),
                  icon: effortIcons[id],
                })),
              ]}
            />
            <p className="text-sm text-muted">{t("reasoningHint")}</p>
          </div>
        </ConfigSection>
        <ConfigSection icon={KeyRound} title={t("credentials")}>
          {field("apiKey", t("apiKey"), (props) => (
            <input
              {...props}
              type="password"
              autoComplete="new-password"
              value={value("apiKey")}
              disabled={clearApiKey || locked}
              placeholder={
                saved.apiKeyPreview ??
                config.effective.apiKeyPreview ??
                t("noApiKey")
              }
              onChange={(event) => set("apiKey", event.target.value)}
            />
          ))}
          <div className="flex items-center gap-2 text-sm">
            <button
              type="button"
              role="switch"
              aria-checked={clearApiKey}
              id={clearApiKeyId}
              className="ui-switch"
              disabled={!saved.hasApiKey || locked}
              onClick={() => setClearApiKey((current) => !current)}
            >
              <span className="ui-switch-thumb" aria-hidden />
            </button>
            <label htmlFor={clearApiKeyId} className="cursor-pointer">
              {t("clearApiKey")}
            </label>
          </div>
        </ConfigSection>
        <details className="console-advanced">
          <summary className="console-summary">
            <Database size={16} aria-hidden />
            {t("advanced")}
          </summary>
          <div className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {field("memoryScope", t("memoryScope"), (props) => (
              <Select
                {...props}
                value={value("memoryScope")}
                onChange={(next) => set("memoryScope", next)}
                options={[
                  { value: "", label: t("inherit") },
                  ...MemoryScopes.map((item) => ({
                    value: item,
                    label: t(item),
                  })),
                ]}
              />
            ))}
            {numbers.map((key) =>
              field(key, t(key), (props) => (
                <input
                  {...props}
                  type="text"
                  inputMode="numeric"
                  value={value(key)}
                  placeholder={t("inherit")}
                  onChange={(event) => set(key, event.target.value)}
                />
              )),
            )}
          </div>
        </details>
        <div className="flex flex-wrap gap-2">
          <Button
            type="submit"
            icon={Save}
            variant="primary"
            disabled={locked}
            loading={pending === "save"}
          >
            {t("saveSettings")}
          </Button>
          <Button
            type="button"
            icon={FlaskConical}
            disabled={locked}
            loading={pending === "test"}
            onClick={() => void submit("test")}
          >
            {t("testConnection")}
          </Button>
        </div>
        {error && <Alert>{error}</Alert>}
        {result && (
          <Card>
            <CardHeader
              icon={FlaskConical}
              title={t(result.ok ? "connectionOk" : "connectionFailed")}
              subtitle={`${result.provider} · ${result.model}`}
              action={
                <Badge tone={result.ok ? "success" : "danger"}>
                  {Math.round(result.latencyMs)} {t("milliseconds")}
                </Badge>
              }
            />
            <CardBody>
              <p role="status" className="wrap-anywhere text-sm text-muted">
                {localizeConnectionMessage(result.message, t, locale)}
              </p>
            </CardBody>
          </Card>
        )}
      </form>
    </>
  );
}
