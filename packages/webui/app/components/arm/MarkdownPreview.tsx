import { FileImage, Hash, Quote } from "lucide-react";
import type { ReactNode } from "react";
import { useMemo } from "react";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import type { MemoryBlock } from "@/app/lib/types";

export interface AnchorTarget {
  id: string;
  file?: string;
}
export type AnchorHandler = (target: AnchorTarget) => void;
export type Citation = MemoryBlock["trajectoryRefs"][number];

export function anchorTarget(target: string): AnchorTarget | undefined {
  const [link] = target.split("|", 1);
  const match = /^(?:(memories(?:_\d+)?)(?:\.md)?)?#\^([es][1-9]\d*)$/u.exec(
    link ?? "",
  );
  const id = match?.[2];
  if (id) return { id, ...(match[1] && { file: match[1] + ".md" }) };
}

const markdown = unified().use(remarkParse).use(remarkGfm);
// Markdown 由 remark 解析，这里只识别文本节点中的 ARM 来源标记。
const armToken =
  /(!?)\[\[([^\]\n]+)\]\]|[（(]([^()（）\n]+?):L(\d+)(?:-L?(\d+))?[）)]|[（(]([^()（）\n]+?#session:[^()（）:]+):msg:(\d+)[）)]/gu;

interface PreviewProps {
  text: string;
  onAnchor?: AnchorHandler | undefined;
  onArchive?: ((filename: string) => void) | undefined;
  onCitation?: ((citation: Citation) => void) | undefined;
  onAsset?: ((asset: string) => void) | undefined;
}

function armText(text: string, props: PreviewProps): ReactNode[] {
  const result: ReactNode[] = [];
  let end = 0;
  for (const match of text.matchAll(armToken)) {
    const [raw, embed, link, source, start, finish, session, message] = match;
    result.push(text.slice(end, match.index));
    end = match.index + raw.length;
    if (link) {
      const anchor = anchorTarget(link);
      if (anchor) {
        const jump = props.onAnchor;
        const label = link.split("|")[1] ?? link.replace(/^#/u, "");
        result.push(
          jump ? (
            <button
              type="button"
              key={end}
              className="ui-chip"
              onClick={() => jump(anchor)}
            >
              <Hash size={13} aria-hidden />
              {label}
            </button>
          ) : (
            <span key={end} className="ui-chip">
              <Hash size={13} aria-hidden />
              {label}
            </span>
          ),
        );
      } else if (
        props.onArchive &&
        /^memories_\d+(?:\.md)?$/u.test(link.split("|")[0] ?? "")
      ) {
        const [filename = "", alias] = link.split("|");
        const archive = filename.endsWith(".md") ? filename : filename + ".md";
        const open = props.onArchive;
        result.push(
          <button
            type="button"
            className="ui-chip"
            key={end}
            onClick={() => open(archive)}
          >
            {alias ?? archive}
          </button>,
        );
      } else if (embed && /\.(?:png|jpe?g|gif|webp)(?:[#|]|$)/iu.test(link)) {
        const open = props.onAsset;
        result.push(
          open ? (
            <button
              type="button"
              key={end}
              className="ui-chip"
              onClick={() => open(link)}
            >
              <FileImage size={13} aria-hidden />
              {link}
            </button>
          ) : (
            <span key={end} className="ui-chip">
              <FileImage size={13} aria-hidden />
              {link}
            </span>
          ),
        );
      } else result.push(raw);
    } else if (source || session) {
      const citation = {
        source: source ?? session ?? "",
        startUnit: Number(start ?? message),
        ...(finish && { endUnit: Number(finish) }),
      };
      const inspect = props.onCitation;
      result.push(
        inspect ? (
          <button
            type="button"
            key={end}
            className="ui-chip"
            onClick={() => inspect(citation)}
          >
            <Quote size={13} aria-hidden />
            {raw}
          </button>
        ) : (
          <span key={end} className="ui-chip">
            <Quote size={13} aria-hidden />
            {raw}
          </span>
        ),
      );
    }
  }
  result.push(text.slice(end));
  return result;
}

type MarkdownNode = {
  type: string;
  value?: string;
  children?: readonly MarkdownNode[];
};

function render(
  node: MarkdownNode,
  key: number,
  props: PreviewProps,
): ReactNode {
  if (node.type === "text") return armText(node.value ?? "", props);
  const children = node.children?.map((child, index) =>
    render(child, index, props),
  );
  switch (node.type) {
    case "paragraph":
      return <p key={key}>{children}</p>;
    case "delete":
      return <del key={key}>{children}</del>;
    case "inlineCode":
      return <code key={key}>{node.value}</code>;
    case "code":
      return (
        <pre key={key}>
          <code>{node.value}</code>
        </pre>
      );
    case "strong":
      return <strong key={key}>{children}</strong>;
    case "emphasis":
      return <em key={key}>{children}</em>;
    case "break":
      return <br key={key} />;
    case "list":
      return <ul key={key}>{children}</ul>;
    case "listItem":
      return <li key={key}>{children}</li>;
    default:
      return children ?? node.value ?? null;
  }
}

export function MarkdownPreview(props: PreviewProps) {
  const tree = useMemo(() => markdown.parse(props.text), [props.text]);
  return <div className="arm-markdown">{render(tree, 0, props)}</div>;
}
