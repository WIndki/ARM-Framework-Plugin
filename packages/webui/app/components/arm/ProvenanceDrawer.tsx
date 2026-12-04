import { FileImage, FileText, GitFork, Hash } from "lucide-react";
import { Drawer } from "@/app/components/ui/Drawer";
import { assetUrl } from "@/app/lib/api";
import { useI18n } from "@/app/lib/i18n";
import type { MemoryBlock, WorkspaceScope } from "@/app/lib/types";
import {
  type AnchorHandler,
  type AnchorTarget,
  anchorTarget,
} from "./MarkdownPreview";

export interface LocatedBlock {
  file: string;
  block: MemoryBlock;
}

function linksTo(from: LocatedBlock, to: AnchorTarget) {
  return from.block.wikilinks.some(({ target }) => {
    const anchor = anchorTarget(target);
    return anchor?.id === to.id && (anchor.file ?? from.file) === to.file;
  });
}

function anchorLabel({ file, id }: AnchorTarget) {
  return file ? file + " #^" + id : "^" + id;
}

export function ProvenanceDrawer({
  current,
  blocks,
  scope,
  onAnchor,
  onClose,
  onAsset,
}: {
  current: LocatedBlock | null;
  blocks: readonly LocatedBlock[];
  scope?: WorkspaceScope;
  onAnchor: AnchorHandler;
  onClose: () => void;
  onAsset?: ((asset: string) => void) | undefined;
}) {
  const { t } = useI18n();
  const anchors =
    current?.block.wikilinks.flatMap(({ target }) => {
      const anchor = anchorTarget(target);
      return anchor ? [{ ...anchor, file: anchor.file ?? current.file }] : [];
    }) ?? [];
  const incoming = current
    ? blocks.filter((entry) =>
        linksTo(entry, { file: current.file, id: current.block.id }),
      )
    : [];
  const evidence = current?.block.id.startsWith("e")
    ? current
    : blocks.find(
        ({ block, file }) =>
          block.id.startsWith("e") &&
          anchors.some(
            (anchor) => anchor.file === file && anchor.id === block.id,
          ),
      );
  const semantic = current?.block.id.startsWith("s")
    ? current
    : incoming.find(({ block }) => block.id.startsWith("s"));
  const sources = evidence?.block ?? current?.block;
  const citations = sources?.trajectoryRefs ?? [];
  const assets = [
    ...new Set(
      sources?.wikilinks
        .filter(({ target }) =>
          /\.(?:png|jpe?g|gif|webp)(?:[#|]|$)/iu.test(target),
        )
        .map(({ target }) => target),
    ),
  ];

  function graphNode(entry: LocatedBlock, x: number, label: string) {
    const target = { file: entry.file, id: entry.block.id };
    return (
      <a
        href={"#" + entry.block.id}
        aria-label={anchorLabel(target)}
        onClick={(event) => {
          event.preventDefault();
          onAnchor(target);
        }}
      >
        <rect x={x} y="12" width="118" height="58" rx="10" />
        <text x={x + 59} y="36" textAnchor="middle">
          {label}
        </text>
        <text x={x + 59} y="55" textAnchor="middle">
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
      {current && (
        <div className="grid gap-5">
          <svg
            viewBox="0 0 430 82"
            className="ui-graph"
            aria-label={t("provenance")}
          >
            <title>{t("provenance")}</title>
            {semantic && evidence && (
              <path d="M 123 41 H 155 M 130 36 L 123 41 L 130 46" />
            )}
            {evidence && (citations.length > 0 || assets.length > 0) && (
              <path d="M 273 41 H 305 M 280 36 L 273 41 L 280 46" />
            )}
            {semantic && graphNode(semantic, 5, t("semantic"))}
            {evidence && graphNode(evidence, 155, t("episodic"))}
            {(citations.length > 0 || assets.length > 0) && (
              <a href="#provenance-sources">
                <rect x="305" y="12" width="118" height="58" rx="10" />
                <text x="364" y="36" textAnchor="middle">
                  {t("trajectory")}
                </text>
                <text x="364" y="55" textAnchor="middle">
                  {t("assets")} · {assets.length}
                </text>
              </a>
            )}
          </svg>
          <section id="provenance-sources" className="grid gap-2">
            <h3 className="font-semibold">{t("outgoing")}</h3>
            {anchors.length === 0 &&
              citations.length === 0 &&
              assets.length === 0 && (
                <p className="text-sm text-muted">{t("noLinks")}</p>
              )}
            {anchors.map((anchor, index) => (
              <button
                key={anchorLabel(anchor) + index}
                type="button"
                className="ui-chip w-fit"
                onClick={() => onAnchor(anchor)}
              >
                <Hash size={14} aria-hidden />
                {anchorLabel(anchor)}
              </button>
            ))}
            {citations.map(({ source, startUnit, endUnit }, index) => (
              <span key={source + index} className="ui-chip w-fit">
                <FileText size={14} aria-hidden />
                {source} · {startUnit}
                {endUnit === undefined ? "" : "–" + endUnit}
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
                key={file + block.id}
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
