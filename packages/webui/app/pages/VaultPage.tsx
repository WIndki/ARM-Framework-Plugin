import {
  Archive,
  BookOpen,
  ExternalLink,
  FileCode,
  Image,
  Layers,
} from "lucide-react";
import { useEffect, useState } from "react";
import {
  type AnchorTarget,
  MarkdownPreview,
} from "@/app/components/arm/MarkdownPreview";
import { MemoryBlockCard } from "@/app/components/arm/MemoryBlockCard";
import { ProvenanceDrawer } from "@/app/components/arm/ProvenanceDrawer";
import { Badge } from "@/app/components/ui/Badge";
import { Card, CardBody, CardHeader } from "@/app/components/ui/Card";
import { CopyButton } from "@/app/components/ui/CopyButton";
import { Drawer } from "@/app/components/ui/Drawer";
import { EmptyState } from "@/app/components/ui/EmptyState";
import { SearchInput } from "@/app/components/ui/SearchInput";
import { Tabs } from "@/app/components/ui/Tabs";
import { api, assetUrl } from "@/app/lib/api";
import { useI18n } from "@/app/lib/i18n";
import {
  type ArchiveResponse,
  type MemoryBlock,
  type MemoryResponse,
  type SemanticStatus,
  semanticStatuses,
  type WorkspaceScope,
} from "@/app/lib/types";

const activeFile = "memories.md";

export function VaultPage({
  memory,
  scope,
  initialAnchor,
}: {
  memory: MemoryResponse | null | undefined;
  scope: WorkspaceScope;
  initialAnchor?: AnchorTarget;
}) {
  const { t } = useI18n();
  const [file, setFile] = useState(initialAnchor?.file ?? activeFile);
  const [target, setTarget] = useState(initialAnchor);
  const [asset, setAsset] = useState<string>();
  const [view, setView] = useState<"rendered" | "raw">("rendered");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<SemanticStatus | "all">("all");
  const [archives, setArchives] = useState<{
    files: Record<string, ArchiveResponse>;
    errors: Record<string, string>;
  }>();
  useEffect(() => {
    if (!memory?.archives.length) return;
    let active = true;
    void Promise.allSettled(
      memory.archives.map((name) => api.archive(name, scope)),
    ).then((results) => {
      if (!active) return;
      const files: Record<string, ArchiveResponse> = {};
      const errors: Record<string, string> = {};
      for (const [index, result] of results.entries()) {
        const name = memory.archives[index];
        if (!name) continue;
        if (result.status === "fulfilled") files[name] = result.value;
        else
          errors[name] =
            result.reason instanceof Error
              ? result.reason.message
              : String(result.reason);
      }
      setArchives({ files, errors });
    });
    return () => {
      active = false;
    };
  }, [memory, scope]);

  if (memory === undefined) return null;
  if (memory === null)
    return (
      <EmptyState
        icon={BookOpen}
        title={t("uninitialized")}
        description={t("vaultEmpty")}
      />
    );
  const documents = [
    memory,
    ...memory.archives.flatMap((name) => archives?.files[name] ?? []),
  ];
  const blocks = documents.flatMap((entry) =>
    [...entry.document.semantics, ...entry.document.episodics].map((block) => ({
      file: entry.fileName,
      block,
    })),
  );
  const selected =
    target &&
    blocks.find(
      (entry) =>
        entry.block.id === target.id &&
        (!target.file || target.file === entry.file),
    );
  const currentFile = target && !target.file && selected ? selected.file : file;
  const shown = documents.find((entry) => entry.fileName === currentFile);
  const needle = query.trim().toLowerCase();
  const matches = (block: MemoryBlock) =>
    !needle ||
    [block.text, "^" + block.id].some((value) =>
      value.toLowerCase().includes(needle),
    );
  const matched = shown?.document.semantics.filter(matches) ?? [];
  const semantics = matched.filter(
    (block) => filter === "all" || (block.status ?? "active") === filter,
  );
  const episodics = shown?.document.episodics.filter(matches) ?? [];
  const frontmatter = shown?.document.frontmatter;
  const image = asset ? assetUrl(asset, scope) : undefined;

  function chooseArchive(name: string) {
    setTarget(undefined);
    setFile(name);
    setFilter("all");
    setView("rendered");
  }

  function jump(next: AnchorTarget, from: string) {
    const name = next.file ?? from;
    setFile(name);
    setTarget({ id: next.id, file: name });
    setQuery("");
    setFilter("all");
    setView("rendered");
  }

  function section(
    id: "semantic" | "episodic",
    entries: readonly MemoryBlock[],
    name: string,
  ) {
    return (
      <section
        id={"vault-" + id}
        className="grid scroll-mt-32 gap-3"
        aria-label={t(id)}
      >
        <h2 className="flex items-center gap-2 font-semibold">
          <Layers size={17} aria-hidden />
          {t(id)} <Badge>{entries.length}</Badge>
        </h2>
        {entries.length ? (
          entries.map((block) => (
            <div
              key={block.id}
              data-selected={
                selected?.file === name && selected.block.id === block.id
              }
              className="console-memory-block"
            >
              <MemoryBlockCard
                block={block}
                file={name}
                scope={scope}
                onAnchor={(next) => jump(next, name)}
                onInspect={() => jump({ id: block.id }, name)}
                onAsset={setAsset}
              />
            </div>
          ))
        ) : (
          <EmptyState title={t("noResults")} />
        )}
      </section>
    );
  }

  return (
    <div className="console-vault">
      <aside className="grid content-start gap-4">
        <label className="console-field">
          <span>{t("archives")}</span>
          <select
            value={currentFile}
            onChange={(event) => chooseArchive(event.target.value)}
          >
            {[activeFile, ...memory.archives].map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </label>
        <SearchInput
          value={query}
          onChange={setQuery}
          label={t("searchMemories")}
        />
        <Tabs
          label={t("statusFilter")}
          value={filter}
          onChange={setFilter}
          items={(["all", ...semanticStatuses] as const).map((id) => ({
            id,
            label: t(id),
            count:
              id === "all"
                ? matched.length
                : matched.filter((block) => (block.status ?? "active") === id)
                    .length,
          }))}
        />
        {view === "rendered" && shown && (
          <div className="grid gap-2">
            <a href="#vault-semantic" className="ui-chip">
              {t("semantic")} <Badge>{semantics.length}</Badge>
            </a>
            <a href="#vault-episodic" className="ui-chip">
              {t("episodic")} <Badge>{episodics.length}</Badge>
            </a>
          </div>
        )}
      </aside>
      <div className="grid min-w-0 content-start gap-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Tabs
            label={t("memoryView")}
            items={[
              { id: "rendered", label: t("rendered"), icon: BookOpen },
              { id: "raw", label: t("rawMarkdown"), icon: FileCode },
            ]}
            value={view}
            onChange={setView}
          />
          {view === "raw" && shown && <CopyButton value={shown.content} />}
        </div>
        {frontmatter && (
          <section
            className="flex flex-wrap gap-2"
            aria-label={t("frontmatter")}
          >
            {(["version", "status", "prev", "trajectory"] as const).map(
              (key) => {
                const value = frontmatter[key];
                return value === undefined ? null : (
                  <Badge key={key}>
                    {t(key)} ·{" "}
                    {typeof value === "string" || typeof value === "number"
                      ? value
                      : JSON.stringify(value)}
                  </Badge>
                );
              },
            )}
          </section>
        )}
        {!shown && (
          <p
            role={archives ? "alert" : "status"}
            className="text-sm text-muted"
          >
            {archives?.errors[currentFile] ??
              t(archives ? "unavailable" : "loading")}
          </p>
        )}
        {target && !selected && (archives || memory.archives.length === 0) && (
          <p role="status" className="text-sm text-muted">
            {t("anchorUnavailable")} · ^{target.id}
          </p>
        )}
        {shown &&
          (view === "raw" ? (
            <pre className="console-code">{shown.content}</pre>
          ) : (
            <>
              {shown.document.archiveIndex.length > 0 && (
                <Card>
                  <CardHeader icon={Archive} title={t("archiveIndex")} />
                  <CardBody>
                    <MarkdownPreview
                      text={shown.document.archiveIndex.join("\n\n")}
                      onArchive={chooseArchive}
                      onAnchor={(next) => jump(next, shown.fileName)}
                    />
                  </CardBody>
                </Card>
              )}
              {section("semantic", semantics, shown.fileName)}
              {section("episodic", episodics, shown.fileName)}
            </>
          ))}
      </div>
      <ProvenanceDrawer
        current={selected ?? null}
        blocks={blocks}
        scope={scope}
        onAnchor={(next) => jump(next, currentFile)}
        onAsset={setAsset}
        onClose={() => {
          setFile(currentFile);
          setTarget(undefined);
        }}
      />
      <Drawer
        open={image !== undefined}
        icon={Image}
        title={t("assetPreview")}
        onClose={() => setAsset(undefined)}
      >
        {image && (
          <div className="grid gap-4">
            <img
              className="max-h-[70vh] w-full rounded-lg bg-subtle object-contain"
              src={image}
              alt={asset}
            />
            <code className="wrap-anywhere text-sm text-muted">{asset}</code>
            <a
              className="ui-chip w-fit"
              href={image}
              target="_blank"
              rel="noreferrer"
            >
              <ExternalLink size={16} aria-hidden />
              {t("openImage")}
            </a>
          </div>
        )}
      </Drawer>
    </div>
  );
}
