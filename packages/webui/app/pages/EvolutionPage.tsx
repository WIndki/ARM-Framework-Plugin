import { ArrowRight, GitCommitHorizontal } from "lucide-react";
import { useState } from "react";
import type { AnchorHandler } from "@/app/components/arm/MarkdownPreview";
import { MarkdownPreview } from "@/app/components/arm/MarkdownPreview";
import { Badge, SemanticStatusBadge } from "@/app/components/ui/Badge";
import { Button } from "@/app/components/ui/Button";
import { Card, CardBody, CardHeader } from "@/app/components/ui/Card";
import { EmptyState } from "@/app/components/ui/EmptyState";
import { SearchInput } from "@/app/components/ui/SearchInput";
import { Tabs } from "@/app/components/ui/Tabs";
import { useI18n } from "@/app/lib/i18n";
import type { ChangelogEntry, SemanticStatus } from "@/app/lib/types";
import { semanticStatuses } from "@/app/lib/types";

export function EvolutionPage({
  entries,
  onAnchor,
}: {
  entries: readonly ChangelogEntry[];
  onAnchor: AnchorHandler;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<SemanticStatus | "all">("all");
  const needle = query.trim().toLowerCase();
  const filtered = entries
    .toSorted((a, b) => b.version - a.version)
    .map(({ version, changes }) => ({
      version,
      changes: changes.filter(
        (change) =>
          (status === "all" || change.status === status) &&
          (!needle ||
            [change.text, "^" + change.id, "v" + version].some((value) =>
              value.toLowerCase().includes(needle),
            )),
      ),
    }))
    .filter(({ changes }) => changes.length || (status === "all" && !needle));
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <SearchInput
          value={query}
          onChange={setQuery}
          label={t("searchChanges")}
        />
        <Tabs
          label={t("statusFilter")}
          value={status}
          onChange={setStatus}
          items={(["all", ...semanticStatuses] as const).map((id) => ({
            id,
            label: t(id),
          }))}
        />
      </div>
      {filtered.length ? (
        <ol className="console-timeline grid gap-4">
          {filtered.map(({ version, changes }) => (
            <li key={version}>
              <Card>
                <CardHeader
                  icon={GitCommitHorizontal}
                  title={"v" + version}
                  action={
                    <Badge>
                      {t("changes")} · {changes.length}
                    </Badge>
                  }
                />
                {changes.length > 0 && (
                  <CardBody>
                    <ul className="divide-y divide-line">
                      {changes.map((change) => (
                        <li
                          key={change.id}
                          className="grid gap-2 py-3 first:pt-0 last:pb-0"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              size="sm"
                              icon={ArrowRight}
                              onClick={() => onAnchor({ id: change.id })}
                            >
                              ^{change.id}
                            </Button>
                            {change.previousStatus ? (
                              <>
                                <SemanticStatusBadge
                                  status={change.previousStatus}
                                />
                                <ArrowRight size={14} aria-hidden />
                              </>
                            ) : (
                              <>
                                <span aria-hidden>+</span>
                                <span className="sr-only">{t("added")}</span>
                              </>
                            )}
                            <SemanticStatusBadge status={change.status} />
                          </div>
                          <MarkdownPreview text={change.text} />
                        </li>
                      ))}
                    </ul>
                  </CardBody>
                )}
              </Card>
            </li>
          ))}
        </ol>
      ) : (
        <EmptyState
          icon={GitCommitHorizontal}
          title={t(entries.length ? "noResults" : "noChanges")}
          description={t(entries.length ? "adjustFilters" : "changelogEmpty")}
        />
      )}
    </>
  );
}
