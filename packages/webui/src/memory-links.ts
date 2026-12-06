import type { LocatedBlock } from "@/contracts";

export interface AnchorTarget {
  id: string;
  file?: string;
}

export function anchorTarget(target: string): AnchorTarget | undefined {
  const [link = ""] = target.split("|", 1);
  const match = /^(?:(memories(?:_\d+)?)(?:\.md)?)?#\^([es][1-9]\d*)$/u.exec(
    link.trim(),
  );
  const id = match?.[2];
  if (id) return { id, ...(match[1] && { file: `${match[1]}.md` }) };
}

export function linksTo(from: LocatedBlock, to: AnchorTarget): boolean {
  return from.block.wikilinks.some(({ target }) => {
    const anchor = anchorTarget(target);
    return anchor?.id === to.id && (anchor.file ?? from.file) === to.file;
  });
}

export function anchorLabel({ file, id }: AnchorTarget): string {
  return file ? `${file} #^${id}` : `^${id}`;
}

export function isImageAssetTarget(target: string): boolean {
  const [file = ""] = target.split(/[#|]/u, 1);
  return /\.(?:png|jpe?g|gif|webp)$/iu.test(file.trim());
}
