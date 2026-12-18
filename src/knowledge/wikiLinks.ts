export interface WikiLinkMatch {
  title: string;
  from: number;
  to: number;
}

export function parseWikiLinkAt(text: string, offset: number): WikiLinkMatch | null {
  const boundedOffset = Math.max(0, Math.min(offset, text.length));
  const expression = /\[\[([^\]\n]+)\]\]/g;
  for (const match of text.matchAll(expression)) {
    const from = match.index ?? 0;
    const to = from + match[0].length;
    if (boundedOffset >= from && boundedOffset <= to) {
      return { title: match[1].trim(), from, to };
    }
  }
  return null;
}

export function parseWikiQuery(text: string, offset: number): { query: string; from: number; to: number } | null {
  const boundedOffset = Math.max(0, Math.min(offset, text.length));
  const prefix = text.slice(0, boundedOffset);
  const start = prefix.lastIndexOf("[[");
  if (start < 0 || prefix.slice(start + 2).includes("]]")) return null;
  const query = prefix.slice(start + 2);
  if (query.includes("\n")) return null;
  return { query, from: start, to: boundedOffset };
}

export function filterWikiSuggestions<T extends { title: string }>(notes: T[], query: string, limit = 8): T[] {
  const clean = query.trim().toLocaleLowerCase();
  return notes
    .filter((note) => note.title.toLocaleLowerCase().includes(clean))
    .sort((a, b) => a.title.localeCompare(b.title))
    .slice(0, limit);
}

export function replaceWikiTitle(content: string, oldTitle: string, newTitle: string): string {
  const escaped = oldTitle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return content.replace(new RegExp(`\\[\\[${escaped}\\]\\]`, "gi"), `[[${newTitle}]]`);
}
