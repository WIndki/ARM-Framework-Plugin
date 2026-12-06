import {
  Bot,
  CircleCheck,
  CircleMinus,
  Download,
  FolderCog,
  Plug,
  Radar,
  Terminal,
  Unplug,
  Waves,
  Workflow,
} from "lucide-react";
import type { HostStatus } from "@/contracts";
import { Alert } from "../components/ui/Alert";
import { Badge } from "../components/ui/Badge";
import { Card, CardBody, CardHeader } from "../components/ui/Card";
import { CopyButton } from "../components/ui/CopyButton";
import { EmptyState } from "../components/ui/EmptyState";
import { useI18n } from "../lib/i18n";

const hosts = {
  dsh: { icon: Waves, note: "dshSetup" },
  codex: { icon: Terminal, note: "codexSetup" },
  claude: { icon: Bot, note: "claudeSetup" },
  openclaw: { icon: Workflow, note: "openclawSetup" },
  hermes: { icon: Plug, note: "hermesSetup" },
} as const;

export function HostsPage({
  records,
}: {
  records: readonly HostStatus[] | undefined;
}) {
  const { t } = useI18n();
  if (!records?.length)
    return (
      <EmptyState
        icon={Plug}
        title={t(records ? "noHosts" : "hostsUnavailable")}
      />
    );
  return (
    <>
      <Card>
        <CardHeader
          icon={Download}
          title={t("installAll")}
          subtitle={
            <div className="flex flex-wrap gap-2">
              <Badge icon={CircleCheck} tone="success">
                {t("installed")} ·{" "}
                {records.filter((host) => host.installed).length}
              </Badge>
              <Badge icon={Radar}>
                {t("detected")} ·{" "}
                {records.filter((host) => host.detected).length}
              </Badge>
            </div>
          }
          action={
            <CopyButton
              value="arm install all"
              label={t("copyInstallCommand")}
            />
          }
        />
        <CardBody>
          <code className="text-sm">arm install all</code>
        </CardBody>
      </Card>
      <div className="grid gap-4 xl:grid-cols-2">
        {records.map((host) => {
          const { icon, note } = hosts[host.id];
          return (
            <Card key={host.id}>
              <CardHeader
                icon={icon}
                title={host.name}
                action={
                  <Badge
                    tone={
                      host.installed
                        ? "success"
                        : host.detected
                          ? "warning"
                          : "neutral"
                    }
                    icon={
                      host.installed
                        ? CircleCheck
                        : host.detected
                          ? Radar
                          : CircleMinus
                    }
                  >
                    {t(
                      host.installed
                        ? "installed"
                        : host.detected
                          ? "detected"
                          : "notDetected",
                    )}
                  </Badge>
                }
              />
              <CardBody className="grid gap-3">
                <p className="text-sm text-muted">{t(note)}</p>
                {host.note && <Alert>{host.note}</Alert>}
                <Command
                  label={t("targetPath")}
                  icon={FolderCog}
                  value={host.targetPath}
                />
                <Command
                  label={t("install")}
                  icon={Download}
                  value={host.installCommand}
                />
                <Command
                  label={t("uninstall")}
                  icon={Unplug}
                  value={host.uninstallCommand}
                />
              </CardBody>
            </Card>
          );
        })}
      </div>
    </>
  );
}

function Command({
  label,
  value,
  icon: Icon,
}: {
  label: string;
  value: string;
  icon: typeof Terminal;
}) {
  return (
    <div className="console-command">
      <Icon size={16} aria-hidden />
      <div className="min-w-0">
        <div className="text-xs font-medium text-muted">{label}</div>
        <code className="wrap-anywhere text-xs">{value}</code>
      </div>
      <CopyButton value={value} label={label} />
    </div>
  );
}
