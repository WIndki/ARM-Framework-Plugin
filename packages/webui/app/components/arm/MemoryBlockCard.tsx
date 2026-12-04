import { FileImage, GitFork, Hash } from "lucide-react";
import { SemanticStatusBadge } from "@/app/components/ui/Badge";
import { Button } from "@/app/components/ui/Button";
import { Card, CardBody } from "@/app/components/ui/Card";
import { CopyButton } from "@/app/components/ui/CopyButton";
import { assetUrl } from "@/app/lib/api";
import { useI18n } from "@/app/lib/i18n";
import type { MemoryBlock, WorkspaceScope } from "@/app/lib/types";
import type { AnchorHandler } from "./MarkdownPreview";
import { MarkdownPreview } from "./MarkdownPreview";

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
        .filter(
          ({ target, embed }) =>
            embed && /\.(?:png|jpe?g|webp|gif)(?:[#|]|$)/iu.test(target),
        )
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
