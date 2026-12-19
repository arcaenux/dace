import type { KnowledgeRecordSummary } from "../knowledge/types.ts";

export interface KnownIdeaMatch {
  start: number;
  end: number;
  record: KnowledgeRecordSummary;
}

export function foldIdeaText(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase();
}

export function findKnownIdeaMatches(
  text: string,
  records: KnowledgeRecordSummary[]
): KnownIdeaMatch[] {
  let folded = "";
  const originalStarts: number[] = [];
  const originalEnds: number[] = [];
  let originalOffset = 0;
  for (const character of text) {
    const normalized = foldIdeaText(character);
    for (let index = 0; index < normalized.length; index += 1) {
      originalStarts.push(originalOffset);
      originalEnds.push(originalOffset + character.length);
    }
    folded += normalized;
    originalOffset += character.length;
  }
  const matches: KnownIdeaMatch[] = [];
  const candidates = records.flatMap((record) =>
    [record.title, ...(record.aliases ?? [])]
      .filter((term) => term.trim().length >= 4)
      .map((term) => ({ record, term: term.trim() }))
  ).sort((a, b) => b.term.length - a.term.length);
  const occupied: Array<[number, number]> = [];
  for (const candidate of candidates) {
    const needle = foldIdeaText(candidate.term);
    if (!needle) continue;
    let from = 0;
    while (from < folded.length) {
      const start = folded.indexOf(needle, from);
      if (start < 0) break;
      const foldedEnd = start + needle.length;
      const originalStart = originalStarts[start];
      const originalEnd = originalEnds[foldedEnd - 1];
      const prefix = Array.from(text.slice(0, originalStart));
      const before = prefix.length > 0 ? prefix[prefix.length - 1] : undefined;
      const after = Array.from(text.slice(originalEnd))[0];
      const word = (value: string | undefined) => Boolean(value && /[\p{L}\p{N}_]/u.test(value));
      const overlaps = occupied.some(([left, right]) => originalStart < right && originalEnd > left);
      if (!overlaps && !word(before) && !word(after)) {
        occupied.push([originalStart, originalEnd]);
        matches.push({ start: originalStart, end: originalEnd, record: candidate.record });
      }
      from = Math.max(foldedEnd, start + 1);
    }
  }
  return matches.sort((a, b) => a.start - b.start);
}

/** Wrap existing pdf.js text nodes safely; no document text is parsed as HTML. */
export function decorateKnownIdeaTextLayer(
  layer: HTMLElement,
  records: KnowledgeRecordSummary[],
  onOpen: (recordId: string) => void
): void {
  const spans = Array.from(layer.querySelectorAll<HTMLElement>("span"));
  for (const span of spans) {
    const text = span.dataset.knownIdeaSource ?? span.textContent ?? "";
    span.dataset.knownIdeaSource = text;
    span.replaceChildren(document.createTextNode(text));
    if (records.length === 0) continue;
    const matches = findKnownIdeaMatches(text, records);
    if (matches.length === 0) continue;
    const recordById = new Map(matches.map((match) => [match.record.id, match.record]));
    const pieces: Array<{ text: string; recordId?: string }> = [];
    let cursor = 0;
    for (const match of matches) {
      if (match.start > cursor) pieces.push({ text: text.slice(cursor, match.start) });
      pieces.push({ text: text.slice(match.start, match.end), recordId: match.record.id });
      cursor = match.end;
    }
    if (cursor < text.length) pieces.push({ text: text.slice(cursor) });
    span.replaceChildren(...pieces.map((piece) => {
      if (!piece.recordId) return document.createTextNode(piece.text);
      const record = recordById.get(piece.recordId)!;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "pdf-known-idea";
      button.textContent = piece.text;
      button.title = `${record.title}: ${record.preview || "Open note"}`;
      button.setAttribute("aria-label", `Open note ${record.title}. ${record.preview || ""}`);
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        onOpen(record.id);
      });
      return button;
    }));
  }
}
