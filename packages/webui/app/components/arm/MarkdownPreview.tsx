import { FileImage, Hash, Quote } from "lucide-react";
import { createElement, type ReactNode, useMemo } from "react";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import type { ParsedTrajectoryRef, WorkspaceScope } from "@/contracts";
import { anchorTarget, isImageAssetTarget } from "@/memory-links";
import { assetUrl } from "../../lib/api";
import type { AnchorHandler } from "../../lib/ui-types";

const markdown = unified().use(remarkParse).use(remarkGfm);
// Markdown 由 remark 解析，这里只识别文本节点中的 ARM 来源标记。
const armToken =
  /(!?)\[\[([^\]\n]+)\]\]|[（(]([^()（）\n]+?):L(\d+)(?:-L?(\d+))?[）)]|[（(]([^()（）\n]+?#session:[^()（）:]+):msg:(\d+)[）)]/gu;

interface PreviewProps {
  text: string;
  scope?: WorkspaceScope | undefined;
  onAnchor?: AnchorHandler | undefined;
  onArchive?: ((filename: string) => void) | undefined;
  onCitation?: ((citation: ParsedTrajectoryRef) => void) | undefined;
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
      const [rawTarget, rawAlias] = link.split("|");
      const target = rawTarget?.trim() ?? "";
      const alias = rawAlias?.trim();
      const anchor = anchorTarget(target);
      if (anchor) {
        const jump = props.onAnchor;
        const label = alias || target.replace(/^#/u, "");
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
      } else if (props.onArchive && /^memories_\d+(?:\.md)?$/u.test(target)) {
        const archive = target.endsWith(".md") ? target : `${target}.md`;
        const open = props.onArchive;
        result.push(
          <button
            type="button"
            className="ui-chip"
            key={end}
            onClick={() => open(archive)}
          >
            {alias || archive}
          </button>,
        );
      } else if (embed && isImageAssetTarget(target)) {
        const open = props.onAsset;
        result.push(
          open ? (
            <button
              type="button"
              key={end}
              className="ui-chip"
              onClick={() => open(target)}
            >
              <FileImage size={13} aria-hidden />
              {alias || target}
            </button>
          ) : (
            <span key={end} className="ui-chip">
              <FileImage size={13} aria-hidden />
              {alias || target}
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
  url?: string;
  alt?: string | null | undefined;
};

function render(
  node: MarkdownNode,
  key: number,
  props: PreviewProps,
): ReactNode {
  if (node.type === "text") return armText(node.value ?? "", props);
  if (node.type === "table") {
    const [head, ...body] = node.children ?? [];
    const row = (entry: MarkdownNode, index: number, Cell: "th" | "td") => (
      <tr key={index}>
        {entry.children?.map((cell, column) => (
          <Cell key={column} scope={Cell === "th" ? "col" : undefined}>
            {cell.children?.map((child, index) => render(child, index, props))}
          </Cell>
        ))}
      </tr>
    );
    return (
      <div key={key} className="overflow-x-auto">
        <table>
          {head && <thead>{row(head, 0, "th")}</thead>}
          <tbody>{body.map((entry, index) => row(entry, index, "td"))}</tbody>
        </table>
      </div>
    );
  }
  const children = node.children?.map((child, index) =>
    render(child, index, props),
  );
  switch (node.type) {
    case "paragraph":
      return <p key={key}>{children}</p>;
    case "heading": {
      const level = Math.min(
        6,
        Math.max(1, (node as MarkdownNode & { depth?: number }).depth ?? 2),
      );
      return createElement(`h${level}`, { key }, children);
    }
    case "link":
      return (
        <a key={key} href={node.url?.trim()} target="_blank" rel="noreferrer">
          {children}
        </a>
      );
    case "blockquote":
      return <blockquote key={key}>{children}</blockquote>;
    case "image": {
      const url = node.url?.trim();
      const relative = url && !/^(?:[a-z][a-z\d+.-]*:|\/\/)/iu.test(url);
      let src = url;
      if (relative && props.scope) {
        let target = url;
        try {
          target = decodeURIComponent(url);
        } catch {
          target = url;
        }
        src = assetUrl(target, props.scope);
      }
      return <img key={key} src={src} alt={node.alt ?? ""} loading="lazy" />;
    }
    case "thematicBreak":
      return <hr key={key} />;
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
      return (node as MarkdownNode & { ordered?: boolean }).ordered ? (
        <ol key={key}>{children}</ol>
      ) : (
        <ul key={key}>{children}</ul>
      );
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
