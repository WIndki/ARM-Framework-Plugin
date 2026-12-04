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
import { Badge } from "@/app/components/ui/Badge";
import { Card, CardBody, CardHeader } from "@/app/components/ui/Card";
import { CopyButton } from "@/app/components/ui/CopyButton";
import { EmptyState } from "@/app/components/ui/EmptyState";
import { useI18n } from "@/app/lib/i18n";
import type { HostStatus } from "@/app/lib/types";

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
              <Badge icon={CircleCheck} tone="active">
                {t("installed")} ·{" "}
                {records.filter((host) => host.installed).length}
              </Badge>
              <Badge icon={Radar}>
                {t("detected")} ·{" "}
                {records.filter((host) => host.detected).length}
              </Badge>
            </div>
          }
          action={<CopyButton value="arm install all" />}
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
                        ? "active"
                        : host.detected
                          ? "neutral"
                          : "stale"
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
      <CopyButton value={value} />
    </div>
  );
}
