// Turns the Markdown the Reader shows (Markdown files, and Word or PowerPoint
// files converted to text) into simple blocks and inline pieces, so it can be
// drawn formatted instead of as raw "#", "|" and "**" characters.
//
// Pure functions only: the Reader renders the result as React elements, so no
// HTML from a document is ever injected into the page.

export type InlineStyle = "bold" | "italic" | "code" | "underline" | "mark" | "strike" | "link";

export interface InlinePiece {
  text: string;
  styles: InlineStyle[];
}

export interface ListItem {
  level: number;
  text: string;
  checked?: boolean;
}

export type MarkdownBlock =
  | { kind: "heading"; level: number; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "list"; ordered: boolean; items: ListItem[] }
  | { kind: "table"; header: string[]; rows: string[][] }
  | { kind: "quote"; text: string }
  | { kind: "code"; text: string }
  | { kind: "rule" };

const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const BULLET = /^(\s*)[-*+]\s+(?:\[([ xX])\]\s+)?(.*)$/;
const NUMBERED = /^(\s*)\d+[.)]\s+(.*)$/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

function splitTableRow(line: string): string[] {
  let body = line.trim();
  if (body.startsWith("|")) body = body.slice(1);
  if (body.endsWith("|") && !body.endsWith("\\|")) body = body.slice(0, -1);
  const cells: string[] = [];
  let current = "";
  for (let i = 0; i < body.length; i += 1) {
    const char = body[i];
    if (char === "\\" && body[i + 1] === "|") {
      current += "|";
      i += 1;
    } else if (char === "|") {
      cells.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  cells.push(current.trim());
  return cells;
}

function isTableRow(line: string): boolean {
  return line.trim().startsWith("|") && line.trim().length > 1;
}

function indentLevel(spaces: string): number {
  const width = spaces.replace(/\t/g, "    ").length;
  return Math.min(6, Math.floor(width / 2));
}

export function parseMarkdownBlocks(source: string): MarkdownBlock[] {
  // Hidden excerpt markers and other HTML comments are not reading text.
  const lines = source.replace(/<!--[\s\S]*?-->/g, "").replace(/\r\n?/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) {
      i += 1;
      continue;
    }

    if (/^\s*```/.test(line)) {
      const code: string[] = [];
      i += 1;
      while (i < lines.length && !/^\s*```/.test(lines[i])) {
        code.push(lines[i]);
        i += 1;
      }
      i += 1; // closing fence
      blocks.push({ kind: "code", text: code.join("\n") });
      continue;
    }

    const heading = HEADING.exec(line.trim());
    if (heading) {
      blocks.push({ kind: "heading", level: heading[1].length, text: heading[2] });
      i += 1;
      continue;
    }

    if (RULE.test(line)) {
      blocks.push({ kind: "rule" });
      i += 1;
      continue;
    }

    if (isTableRow(line) && i + 1 < lines.length && TABLE_SEPARATOR.test(lines[i + 1])) {
      const header = splitTableRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && isTableRow(lines[i])) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      blocks.push({ kind: "table", header, rows });
      continue;
    }

    if (/^\s*>/.test(line)) {
      const quote: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) {
        quote.push(lines[i].replace(/^\s*>\s?/, ""));
        i += 1;
      }
      blocks.push({ kind: "quote", text: quote.join("\n") });
      continue;
    }

    const bullet = BULLET.exec(line);
    const numbered = bullet ? null : NUMBERED.exec(line);
    if (bullet || numbered) {
      const ordered = Boolean(numbered);
      const items: ListItem[] = [];
      while (i < lines.length) {
        const b = BULLET.exec(lines[i]);
        const n = b ? null : NUMBERED.exec(lines[i]);
        if (ordered ? !n : !b) break;
        if (b) {
          items.push({
            level: indentLevel(b[1]),
            text: b[3],
            ...(b[2] !== undefined ? { checked: b[2].toLowerCase() === "x" } : {}),
          });
        } else if (n) {
          items.push({ level: indentLevel(n[1]), text: n[2] });
        }
        i += 1;
      }
      blocks.push({ kind: "list", ordered, items });
      continue;
    }

    // Paragraph: consecutive lines that start no other block.
    const paragraph: string[] = [line.trim()];
    i += 1;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !HEADING.test(lines[i].trim()) &&
      !BULLET.test(lines[i]) &&
      !NUMBERED.test(lines[i]) &&
      !/^\s*>/.test(lines[i]) &&
      !/^\s*```/.test(lines[i]) &&
      !isTableRow(lines[i])
    ) {
      paragraph.push(lines[i].trim());
      i += 1;
    }
    blocks.push({ kind: "paragraph", text: paragraph.join("\n") });
  }

  return blocks;
}

// Inline markers, longest first so "**" wins over "*".
const INLINE_TOKENS: { open: string; close: string; style: InlineStyle }[] = [
  { open: "**", close: "**", style: "bold" },
  { open: "__", close: "__", style: "bold" },
  { open: "~~", close: "~~", style: "strike" },
  { open: "==", close: "==", style: "mark" },
  { open: "<u>", close: "</u>", style: "underline" },
  { open: "<mark>", close: "</mark>", style: "mark" },
  { open: "`", close: "`", style: "code" },
  { open: "*", close: "*", style: "italic" },
  { open: "_", close: "_", style: "italic" },
];

/** Split one line of text into styled pieces. Unmatched markers stay as text. */
export function parseInline(text: string, inherited: InlineStyle[] = []): InlinePiece[] {
  const pieces: InlinePiece[] = [];
  let plain = "";
  const flush = () => {
    if (plain) pieces.push({ text: plain, styles: inherited });
    plain = "";
  };

  let i = 0;
  while (i < text.length) {
    const char = text[i];

    if (char === "\\" && i + 1 < text.length && /[\\`*_{}[\]()#+\-.!=~|>]/.test(text[i + 1])) {
      plain += text[i + 1];
      i += 2;
      continue;
    }

    if (char === "[") {
      const link = /^\[([^\]]+)\]\(([^)\s]*)[^)]*\)/.exec(text.slice(i));
      if (link) {
        flush();
        pieces.push(...parseInline(link[1], [...inherited, "link"]));
        i += link[0].length;
        continue;
      }
    }

    let matched = false;
    if (!inherited.includes("code")) {
      for (const token of INLINE_TOKENS) {
        if (!text.startsWith(token.open, i)) continue;
        // "_" and "*" inside words (snake_case, 2*3*4) are not emphasis.
        const single = token.open.length === 1 && token.style === "italic";
        if (single && (/\w/.test(text[i - 1] ?? "") || /\s/.test(text[i + 1] ?? " "))) continue;
        const end = text.indexOf(token.close, i + token.open.length);
        // No closing marker, or nothing between the markers.
        if (end === -1 || end === i + token.open.length) continue;
        if (single && (/\s/.test(text[end - 1]) || /\w/.test(text[end + 1] ?? ""))) continue;
        flush();
        const inner = text.slice(i + token.open.length, end);
        if (token.style === "code") {
          pieces.push({ text: inner, styles: [...inherited, "code"] });
        } else {
          pieces.push(...parseInline(inner, [...inherited, token.style]));
        }
        i = end + token.close.length;
        matched = true;
        break;
      }
    }
    if (matched) continue;

    // Other inline HTML tags used for formatting are dropped, keeping their text.
    if (char === "<") {
      const tag = /^<\/?(?:span|sub|sup|kbd|ins|s|del|em|strong|b|i|br)(?:\s[^>]*)?\/?>/i.exec(text.slice(i));
      if (tag) {
        if (/^<br/i.test(tag[0])) plain += "\n";
        i += tag[0].length;
        continue;
      }
    }

    plain += char;
    i += 1;
  }
  flush();
  return pieces;
}
