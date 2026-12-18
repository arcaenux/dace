import { Fragment, memo, type FC, type ReactNode } from "react";
import { parseInline, parseMarkdownBlocks, type InlinePiece, type ListItem } from "./markdownBlocks.ts";

const STYLE_TAGS: Record<string, keyof HTMLElementTagNameMap> = {
  bold: "strong",
  italic: "em",
  code: "code",
  underline: "u",
  mark: "mark",
  strike: "s",
  link: "span",
};

function renderPiece(piece: InlinePiece, key: number): ReactNode {
  // Line breaks inside a paragraph are kept.
  const parts = piece.text.split("\n");
  let node: ReactNode = parts.map((part, index) => (
    <Fragment key={index}>
      {index > 0 && <br />}
      {part}
    </Fragment>
  ));
  // Innermost style last, so nesting reads in source order.
  for (const style of [...piece.styles].reverse()) {
    const Tag = STYLE_TAGS[style] as "span";
    node = <Tag className={style === "link" ? "fmt-link" : undefined}>{node}</Tag>;
  }
  return <Fragment key={key}>{node}</Fragment>;
}

function Inline({ text }: { text: string }) {
  return <>{parseInline(text).map(renderPiece)}</>;
}

/** Nest flat list items (each with an indent level) into <ul>/<ol> trees. */
function renderList(items: ListItem[], ordered: boolean, start: number, level: number): [ReactNode, number] {
  const Tag = ordered ? "ol" : "ul";
  const children: ReactNode[] = [];
  let i = start;
  while (i < items.length && items[i].level >= level) {
    const item = items[i];
    if (item.level > level) {
      const [nested, next] = renderList(items, ordered, i, item.level);
      children.push(<li key={`n${i}`} className="fmt-nested">{nested}</li>);
      i = next;
      continue;
    }
    let nested: ReactNode = null;
    let next = i + 1;
    if (next < items.length && items[next].level > level) {
      [nested, next] = renderList(items, ordered, next, items[next].level);
    }
    children.push(
      <li key={i} className={item.checked !== undefined ? "fmt-task" : undefined}>
        {item.checked !== undefined && (
          <input type="checkbox" checked={item.checked} readOnly tabIndex={-1} aria-label={item.checked ? "Done" : "Not done"} />
        )}
        <Inline text={item.text} />
        {nested}
      </li>
    );
    i = next;
  }
  return [<Tag key={`l${start}`}>{children}</Tag>, i];
}

/**
 * Markdown shown formatted for reading: headings, lists, tables, quotes and
 * inline styles. Rendered as React elements only, never as injected HTML.
 */
export const FormattedText: FC<{ content: string }> = memo(function FormattedText({ content }) {
  const blocks = parseMarkdownBlocks(content);
  return (
    <div className="fmt-doc">
      {blocks.map((block, index) => {
        switch (block.kind) {
          case "heading": {
            const Tag = `h${Math.min(block.level, 4)}` as "h1";
            return (
              <Tag key={index} className={`fmt-h${block.level}`}>
                <Inline text={block.text} />
              </Tag>
            );
          }
          case "paragraph":
            return (
              <p key={index}>
                <Inline text={block.text} />
              </p>
            );
          case "list":
            return <Fragment key={index}>{renderList(block.items, block.ordered, 0, block.items[0]?.level ?? 0)[0]}</Fragment>;
          case "table":
            return (
              <div key={index} className="fmt-table-wrap">
                <table className="fmt-table">
                  <thead>
                    <tr>
                      {block.header.map((cell, c) => (
                        <th key={c}>
                          <Inline text={cell} />
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, r) => (
                      <tr key={r}>
                        {row.map((cell, c) => (
                          <td key={c}>
                            <Inline text={cell} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case "quote":
            return (
              <blockquote key={index}>
                <Inline text={block.text} />
              </blockquote>
            );
          case "code":
            return (
              <pre key={index} className="fmt-code">
                <code>{block.text}</code>
              </pre>
            );
          case "rule":
            return <hr key={index} />;
          default:
            return null;
        }
      })}
    </div>
  );
});
