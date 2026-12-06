import {
  Archive,
  BookOpen,
  ExternalLink,
  FileCode,
  Image,
  Layers,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import {
  type ArchiveResponse,
  type LocatedBlock,
  type MemoryBlock,
  type MemoryResponse,
  type ProvenanceResponse,
  type SemanticStatus,
  semanticStatuses,
  type WorkspaceScope,
} from "@/contracts";
import { MarkdownPreview } from "../components/arm/MarkdownPreview";
import { MemoryBlockCard } from "../components/arm/MemoryBlockCard";
import { ProvenanceDrawer } from "../components/arm/ProvenanceDrawer";
import { Alert } from "../components/ui/Alert";
import { Badge } from "../components/ui/Badge";
import { Card, CardBody, CardHeader } from "../components/ui/Card";
import { CopyButton } from "../components/ui/CopyButton";
import { Drawer } from "../components/ui/Drawer";
import { EmptyState } from "../components/ui/EmptyState";
import { FormField } from "../components/ui/FormField";
import { SearchInput } from "../components/ui/SearchInput";
import { Select } from "../components/ui/Select";
import { Tabs } from "../components/ui/Tabs";
import { ApiError, api, assetUrl } from "../lib/api";
import { useI18n } from "../lib/i18n";
import type { AnchorTarget } from "../lib/ui-types";

const activeFile = "memories.md";
type ArchiveResult = { entry: ArchiveResponse } | { error: string };

export function VaultPage({
  memory,
  scope,
  initialAnchor,
  refreshVersion,
}: {
  memory: MemoryResponse | null | undefined;
  scope: WorkspaceScope;
  initialAnchor?: AnchorTarget;
  refreshVersion: number;
}) {
  const { t } = useI18n();
  const archiveId = useId();
  const selectedBlockRef = useRef<HTMLDivElement>(null);
  const [file, setFile] = useState(initialAnchor?.file ?? activeFile);
  const [target, setTarget] = useState(initialAnchor);
  const [asset, setAsset] = useState<string>();
  const [view, setView] = useState<"rendered" | "raw">("rendered");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<SemanticStatus | "all">("all");
  const [archiveCache, setArchiveCache] = useState<{
    scope: WorkspaceScope;
    version: number;
    files: Record<string, ArchiveResult>;
  }>();
  const files =
    archiveCache?.scope === scope && archiveCache.version === refreshVersion
      ? archiveCache.files
      : undefined;
  const [location, setLocation] = useState<{
    scope: WorkspaceScope;
    id: string;
    version: number;
    entry?: LocatedBlock;
    error?: string;
  }>();
  const [provenance, setProvenance] = useState<{
    scope: WorkspaceScope;
    file: string;
    id: string;
    version: number;
    links?: ProvenanceResponse;
    error?: string;
  }>();
  const targetId = target?.id;
  const activeContainsTarget = Boolean(
    memory &&
      (memory.document.semantics.some((block) => block.id === targetId) ||
        memory.document.episodics.some((block) => block.id === targetId)),
  );
  const needsLookup = Boolean(
    targetId &&
      !target?.file &&
      !activeContainsTarget &&
      memory?.archives.length,
  );
  const located =
    needsLookup &&
    location?.scope === scope &&
    location?.id === targetId &&
    location?.version === refreshVersion
      ? location
      : undefined;

  useEffect(() => {
    if (!needsLookup || !targetId) return;
    const controller = new AbortController();
    const key = { scope, id: targetId, version: refreshVersion };
    void api.locateBlock(targetId, scope, { signal: controller.signal }).then(
      (entry) => {
        if (!controller.signal.aborted) setLocation({ ...key, entry });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setLocation(
          error instanceof ApiError && error.status === 404
            ? key
            : {
                ...key,
                error: error instanceof Error ? error.message : String(error),
              },
        );
      },
    );
    return () => controller.abort();
  }, [needsLookup, targetId, scope, refreshVersion]);

  const currentFile =
    target?.file ??
    located?.entry?.file ??
    (activeContainsTarget ? activeFile : file);
  const isArchive = memory?.archives.includes(currentFile) ?? false;
  const archive = isArchive ? files?.[currentFile] : undefined;
  const shown =
    currentFile === activeFile
      ? memory
      : archive && "entry" in archive
        ? archive.entry
        : undefined;
  const archiveError =
    archive && "error" in archive ? archive.error : undefined;
  const archivePending = isArchive && !archive;

  useEffect(() => {
    if (!archivePending) return;
    const controller = new AbortController();
    function store(result: ArchiveResult) {
      if (controller.signal.aborted) return;
      setArchiveCache((current) => ({
        scope,
        version: refreshVersion,
        files: {
          ...(current?.scope === scope &&
            current.version === refreshVersion &&
            current.files),
          [currentFile]: result,
        },
      }));
    }
    void api.archive(currentFile, scope, { signal: controller.signal }).then(
      (entry) => store({ entry }),
      (error: unknown) =>
        store({
          error: error instanceof Error ? error.message : String(error),
        }),
    );
    return () => controller.abort();
  }, [archivePending, currentFile, scope, refreshVersion]);

  const documents = memory
    ? [
        memory,
        ...memory.archives.flatMap((name) => {
          const cached = files?.[name];
          return cached && "entry" in cached ? [cached.entry] : [];
        }),
      ]
    : [];
  const blocks = documents.flatMap((entry) =>
    [...entry.document.semantics, ...entry.document.episodics].map((block) => ({
      file: entry.fileName,
      block,
    })),
  );
  const selected = targetId
    ? (blocks.find(
        (entry) => entry.block.id === targetId && entry.file === currentFile,
      ) ?? located?.entry)
    : undefined;
  const selectedFile = selected?.file;
  const selectedId = selected?.block.id;
  const currentProvenance =
    provenance?.scope === scope &&
    provenance?.file === selectedFile &&
    provenance?.id === selectedId &&
    provenance?.version === refreshVersion
      ? provenance
      : undefined;
  useEffect(() => {
    if (!selectedFile || !selectedId) return;
    const controller = new AbortController();
    const key = {
      scope,
      file: selectedFile,
      id: selectedId,
      version: refreshVersion,
    };
    void api
      .provenance(selectedFile, selectedId, scope, {
        signal: controller.signal,
      })
      .then(
        (links) => {
          if (!controller.signal.aborted) setProvenance({ ...key, links });
        },
        (error: unknown) => {
          if (!controller.signal.aborted)
            setProvenance({
              ...key,
              error: error instanceof Error ? error.message : String(error),
            });
        },
      );
    return () => controller.abort();
  }, [selectedFile, selectedId, scope, refreshVersion]);
  useEffect(() => {
    if (!target || !selectedId || !shown || view !== "rendered") return;
    selectedBlockRef.current?.scrollIntoView({
      block: "center",
      behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
        ? "instant"
        : "smooth",
    });
  }, [target, selectedId, shown, view]);
  if (memory === undefined) return null;
  if (memory === null)
    return (
      <EmptyState
        icon={BookOpen}
        title={t("uninitialized")}
        description={t("vaultEmpty")}
      />
    );
  const needle = query.trim().toLowerCase();
  const matches = (block: MemoryBlock) =>
    !needle ||
    [block.text, `^${block.id}`].some((value) =>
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
        id={`vault-${id}`}
        className="grid scroll-mt-32 gap-3"
        aria-label={t(id)}
      >
        <h2 className="flex items-center gap-2 font-semibold">
          <Layers size={17} aria-hidden />
          {t(id)} <Badge>{entries.length}</Badge>
        </h2>
        {entries.length ? (
          entries.map((block) => {
            const isSelected =
              selected?.file === name && selected.block.id === block.id;
            return (
              <div
                key={block.id}
                ref={isSelected ? selectedBlockRef : undefined}
                data-selected={isSelected}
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
            );
          })
        ) : (
          <EmptyState title={t("noResults")} />
        )}
      </section>
    );
  }

  return (
    <div className="console-vault">
      <aside className="grid content-start gap-4">
        <FormField id={archiveId} label={t("archives")}>
          {(props) => (
            <Select
              {...props}
              value={currentFile}
              onChange={chooseArchive}
              options={[activeFile, ...memory.archives].map((name) => ({
                value: name,
                label: name,
              }))}
            />
          )}
        </FormField>
        {view === "rendered" && (
          <>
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
                    : matched.filter(
                        (block) => (block.status ?? "active") === id,
                      ).length,
              }))}
            />
          </>
        )}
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
        {!shown &&
          (archiveError ? (
            <Alert>{archiveError}</Alert>
          ) : (
            <p role="status" className="text-sm text-muted">
              {t(archivePending ? "loading" : "unavailable")}
            </p>
          ))}
        {target &&
          !selected &&
          !archivePending &&
          (needsLookup && !located ? (
            <p role="status" className="text-sm text-muted">
              {t("loading")}
            </p>
          ) : located?.error ? (
            <Alert>
              {located.error} · ^{target.id}
            </Alert>
          ) : (
            <p role="status" className="text-sm text-muted">
              {t("anchorUnavailable")} · ^{target.id}
            </p>
          ))}
        {shown &&
          (view === "raw" ? (
            <pre className="console-code">{shown.content}</pre>
          ) : (
            <>
              {shown.document.malformedDetails.length > 0 && (
                <Alert>
                  <p className="font-semibold">{t("malformedMemory")}</p>
                  <ul className="mt-1 list-disc pl-5">
                    {shown.document.malformedDetails.map((detail, index) => (
                      <li key={index}>{detail}</li>
                    ))}
                  </ul>
                </Alert>
              )}
              {shown.document.archiveIndex.length > 0 && (
                <Card>
                  <CardHeader icon={Archive} title={t("archiveIndex")} />
                  <CardBody>
                    <MarkdownPreview
                      text={shown.document.archiveIndex.join("\n\n")}
                      scope={scope}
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
        error={currentProvenance?.error}
        loading={selected !== undefined && currentProvenance === undefined}
        provenance={currentProvenance?.links}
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
