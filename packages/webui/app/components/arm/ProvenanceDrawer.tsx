import { FileImage, FileText, GitFork, Hash } from "lucide-react";
import type {
  LocatedBlock,
  ProvenanceResponse,
  WorkspaceScope,
} from "@/contracts";
import { anchorLabel, isImageAssetTarget } from "@/memory-links";
import { assetUrl } from "../../lib/api";
import { useI18n } from "../../lib/i18n";
import type { AnchorHandler } from "../../lib/ui-types";
import { Alert } from "../ui/Alert";
import { Drawer } from "../ui/Drawer";

function hasSources(block: LocatedBlock["block"]): boolean {
  return (
    block.trajectoryRefs.length > 0 ||
    block.wikilinks.some(({ target }) => isImageAssetTarget(target))
  );
}

export function ProvenanceDrawer({
  current,
  error,
  loading,
  provenance,
  scope,
  onAnchor,
  onClose,
  onAsset,
}: {
  current: LocatedBlock | null;
  error?: string | undefined;
  loading: boolean;
  provenance?: ProvenanceResponse | undefined;
  scope?: WorkspaceScope;
  onAnchor: AnchorHandler;
  onClose: () => void;
  onAsset?: ((asset: string) => void) | undefined;
}) {
  const { t } = useI18n();
  const incoming = provenance?.incoming ?? [];
  const outgoing = provenance?.outgoing ?? [];
  const evidence = current?.block.id.startsWith("e")
    ? [current]
    : outgoing.filter(({ block }) => block.id.startsWith("e"));
  const semantics = current?.block.id.startsWith("s")
    ? [current]
    : incoming.filter(({ block }) => block.id.startsWith("s"));
  const sources =
    current && !evidence.includes(current) ? [...evidence, current] : evidence;
  const citations = [
    ...new Map(
      sources
        .flatMap(({ block }) => block.trajectoryRefs)
        .map((citation) => [
          JSON.stringify([
            citation.source,
            citation.startUnit,
            citation.endUnit,
          ]),
          citation,
        ]),
    ).values(),
  ];
  const assets = [
    ...new Set(
      sources
        .flatMap(({ block }) => block.wikilinks)
        .filter(({ target }) => isImageAssetTarget(target))
        .map(({ target }) => target),
    ),
  ];

  const nodeHeight = 58;
  const rowHeight = 76;
  const graphHeight =
    Math.max(semantics.length, evidence.length, 1) * rowHeight + 6;
  const center = graphHeight / 2;
  const nodeY = (index: number, count: number) =>
    center + (index - (count - 1) / 2) * rowHeight;
  const showSources = citations.length > 0 || assets.length > 0;
  const semanticDirectSources = Boolean(
    current?.block.id.startsWith("s") && hasSources(current.block),
  );

  function graphNode(entry: LocatedBlock, x: number, y: number, label: string) {
    const target = { file: entry.file, id: entry.block.id };
    return (
      <a
        key={JSON.stringify([entry.file, entry.block.id])}
        href={`#${entry.block.id}`}
        aria-label={anchorLabel(target)}
        onClick={(event) => {
          event.preventDefault();
          onAnchor(target);
        }}
      >
        <rect
          x={x}
          y={y - nodeHeight / 2}
          width="118"
          height={nodeHeight}
          rx="10"
        />
        <text x={x + 59} y={y - 5} textAnchor="middle">
          {label}
        </text>
        <text x={x + 59} y={y + 14} textAnchor="middle">
          ^{entry.block.id}
        </text>
      </a>
    );
  }

  return (
    <Drawer
      open={current !== null}
      onClose={onClose}
      title={t("provenance")}
      icon={GitFork}
    >
      {error && <Alert>{error}</Alert>}
      {loading && (
        <p role="status" className="text-sm text-muted">
          {t("loading")}
        </p>
      )}
      {current && provenance && (
        <div className="grid gap-5">
          <svg
            viewBox={`0 0 430 ${graphHeight}`}
            className="ui-graph"
            aria-label={t("provenance")}
          >
            <title>{t("provenance")}</title>
            {semantics.map((entry, index) =>
              graphNode(
                entry,
                5,
                nodeY(index, semantics.length),
                t("semantic"),
              ),
            )}
            {evidence.map((entry, index) => {
              const y = nodeY(index, evidence.length);
              return (
                <g key={JSON.stringify([entry.file, entry.block.id])}>
                  {semantics.map((semantic, position) => (
                    <path
                      key={JSON.stringify([semantic.file, semantic.block.id])}
                      d={`M 123 ${nodeY(position, semantics.length)} L 155 ${y}`}
                    />
                  ))}
                  {hasSources(entry.block) && (
                    <path d={`M 273 ${y} L 305 ${center}`} />
                  )}
                  {graphNode(entry, 155, y, t("episodic"))}
                </g>
              );
            })}
            {semanticDirectSources && (
              <path
                d={
                  evidence.length === 0
                    ? `M 123 ${center} L 305 ${center}`
                    : `M 123 ${center} Q 214 ${graphHeight - 4} 305 ${center}`
                }
              />
            )}
            {showSources && (
              <a href="#provenance-sources">
                <rect
                  x="305"
                  y={center - nodeHeight / 2}
                  width="118"
                  height={nodeHeight}
                  rx="10"
                />
                <text x="364" y={center - 5} textAnchor="middle">
                  {t("trajectory")} · {citations.length}
                </text>
                <text x="364" y={center + 14} textAnchor="middle">
                  {t("assets")} · {assets.length}
                </text>
              </a>
            )}
          </svg>
          <section id="provenance-sources" className="grid gap-2">
            <h3 className="font-semibold">{t("outgoing")}</h3>
            {outgoing.length === 0 &&
              citations.length === 0 &&
              assets.length === 0 && (
                <p className="text-sm text-muted">{t("noLinks")}</p>
              )}
            {outgoing.map(({ file, block }) => (
              <button
                key={JSON.stringify([file, block.id])}
                type="button"
                className="ui-chip w-fit"
                onClick={() => onAnchor({ file, id: block.id })}
              >
                <Hash size={14} aria-hidden />
                {anchorLabel({ file, id: block.id })}
              </button>
            ))}
            {citations.map(({ source, startUnit, endUnit }, index) => (
              <span key={source + index} className="ui-chip w-fit">
                <FileText size={14} aria-hidden />
                {source} · {startUnit}
                {endUnit === undefined ? "" : `–${endUnit}`}
              </span>
            ))}
            {assets.map((target) =>
              onAsset ? (
                <button
                  key={target}
                  type="button"
                  className="ui-chip w-fit"
                  onClick={() => onAsset(target)}
                >
                  <FileImage size={14} aria-hidden />
                  {target}
                </button>
              ) : (
                <a
                  key={target}
                  href={assetUrl(target, scope)}
                  target="_blank"
                  rel="noreferrer"
                  className="ui-chip w-fit"
                >
                  <FileImage size={14} aria-hidden />
                  {target}
                </a>
              ),
            )}
          </section>
          <section className="grid gap-2">
            <h3 className="font-semibold">{t("incoming")}</h3>
            {!incoming.length && (
              <p className="text-sm text-muted">{t("noLinks")}</p>
            )}
            {incoming.map(({ file, block }) => (
              <button
                key={JSON.stringify([file, block.id])}
                type="button"
                className="ui-chip w-fit"
                onClick={() => onAnchor({ file, id: block.id })}
              >
                <Hash size={14} aria-hidden />
                {anchorLabel({ id: block.id, file })}
              </button>
            ))}
          </section>
        </div>
      )}
    </Drawer>
  );
}
