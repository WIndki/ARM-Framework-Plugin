import { FileImage, GitFork, Hash } from "lucide-react";
import type { MemoryBlock, WorkspaceScope } from "@/contracts";
import { isImageAssetTarget } from "@/memory-links";
import { assetUrl } from "../../lib/api";
import { useI18n } from "../../lib/i18n";
import type { AnchorHandler } from "../../lib/ui-types";
import { Button } from "../ui/Button";
import { Card, CardBody } from "../ui/Card";
import { CopyButton } from "../ui/CopyButton";
import { MarkdownPreview } from "./MarkdownPreview";
import { SemanticStatusBadge } from "./StatusBadges";

export function MemoryBlockCard({
  block,
  file,
  scope,
  onAnchor,
  onInspect,
  onAsset,
}: {
  block: MemoryBlock;
  file?: string;
  scope?: WorkspaceScope;
  onAnchor: AnchorHandler;
  onInspect: () => void;
  onAsset: (asset: string) => void;
}) {
  const { t } = useI18n();
  const images = [
    ...new Set(
      block.wikilinks
        .filter(({ target, embed }) => embed && isImageAssetTarget(target))
        .map(({ target }) => target),
    ),
  ];
  return (
    <Card>
      <CardBody className="grid gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="ui-chip"
            onClick={() => onAnchor({ id: block.id, ...(file && { file }) })}
          >
            <Hash size={14} aria-hidden />
            {block.id}
          </button>
          {block.status && <SemanticStatusBadge status={block.status} />}
          <div className="ml-auto flex gap-1">
            <Button
              variant="ghost"
              size="sm"
              icon={GitFork}
              onClick={onInspect}
            >
              {t("provenance")}
            </Button>
            <CopyButton value={block.text} />
          </div>
        </div>
        <MarkdownPreview
          text={block.text}
          scope={scope}
          onAnchor={onAnchor}
          onCitation={onInspect}
          onAsset={onAsset}
        />
        {images.length > 0 && (
          <div className="flex flex-wrap gap-3">
            {images.map((target) => (
              <button
                key={target}
                type="button"
                onClick={() => onAsset(target)}
                className="ui-image"
              >
                <img
                  src={assetUrl(target, scope)}
                  alt={target}
                  loading="lazy"
                />
                <span>
                  <FileImage size={13} aria-hidden />
                  {target}
                </span>
              </button>
            ))}
          </div>
        )}
      </CardBody>
    </Card>
  );
}
