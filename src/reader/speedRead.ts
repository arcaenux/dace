/** Pure text helpers for the Research Reader's speed-reading mode. */

/**
 * Markup that would otherwise flash past as "words": heading hashes, list
 * bullets, quote markers, table pipes and rules, emphasis marks and link
 * targets. Markdown notes and converted Word/PowerPoint files are full of it.
 */
function stripReadingMarkup(text: string): string {
  return text
    .split("\n")
    .map((line) =>
      line
        // Table separator rows and horizontal rules carry no words.
        .replace(/^\s*\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{0,}:?\s*$/, "")
        .replace(/^\s*([-*_])(\s*\1){2,}\s*$/, "")
        // Block markers at the start of a line.
        .replace(/^\s*#{1,6}\s+/, "")
        .replace(/^\s*(>\s*)+/, "")
        .replace(/^\s*([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/, "")
        // Table cell borders.
        .replace(/\s*\|\s*/g, " ")
    )
    .join("\n")
    // Hidden markers and inline formatting tags such as <u>…</u>.
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<\/?(?:u|ins|s|del|mark|sub|sup|kbd|span|em|strong|b|i|br)(?:\s[^>]*)?\/?>/gi, "")
    // Links and images: keep the visible text.
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    // Emphasis, code and highlight marks.
    .replace(/(\*\*|__|~~|==|`)/g, "")
    // Single * or _ around a word (not inside words such as snake_case).
    .replace(/(^|\s)[*_]+(?=\S)/g, "$1")
    .replace(/(\S)[*_]+(?=\s|$|[.,;:!?])/g, "$1");
}

export function normalizeSpeedText(text: string): string {
  return stripReadingMarkup(text).replace(/\s+/g, " ").trim();
}

export function speedWordCount(text: string): number {
  const normalized = normalizeSpeedText(text);
  return normalized ? normalized.split(" ").length : 0;
}

export function tokenizeSpeedText(text: string, chunkSize = 1): string[][] {
  const size = Math.max(1, Math.min(5, Math.floor(chunkSize) || 1));
  const words = normalizeSpeedText(text).split(" ").filter(Boolean);
  const chunks: string[][] = [];

  for (let index = 0; index < words.length; index += size) {
    chunks.push(words.slice(index, index + size));
  }

  return chunks;
}

export interface SpeedFocusSplit {
  before: string;
  focus: string;
  after: string;
}

/**
 * Locate the optimal recognition point so each word can be aligned to one
 * fixed visual anchor. Short words anchor near the start; longer words shift
 * the anchor right, capped at the fifth character.
 */
export function speedFocusSplit(word: string): SpeedFocusSplit {
  const characters = Array.from(word);
  if (characters.length === 0) return { before: "", focus: "", after: "" };

  const length = characters.length;
  const index = length <= 2 ? 0 : length <= 5 ? 1 : length <= 9 ? 2 : length <= 13 ? 3 : 4;
  const safeIndex = Math.min(index, length - 1);

  return {
    before: characters.slice(0, safeIndex).join(""),
    focus: characters[safeIndex] ?? "",
    after: characters.slice(safeIndex + 1).join(""),
  };
}

/** Interval for one displayed chunk, keeping WPM measured in words rather than chunks. */
export function speedChunkIntervalMs(wpm: number, chunkSize = 1): number {
  const size = Math.max(1, Math.min(5, Math.floor(chunkSize) || 1));
  if (!Number.isFinite(wpm) || wpm <= 0) return 0;
  return Math.max(1, Math.round((60000 * size) / wpm));
}

/**
 * How long to hold one chunk. Pauses at the end of a sentence or clause and
 * on long words give the reader time to take in the phrase, the way the eye
 * naturally lingers there; plain words stay on the base WPM interval.
 */
export function speedChunkDelayMs(chunk: string[], wpm: number, chunkSize = chunk.length): number {
  const base = speedChunkIntervalMs(wpm, chunkSize);
  if (base === 0 || chunk.length === 0) return base;
  const last = chunk[chunk.length - 1];
  const longest = Math.max(...chunk.map((word) => Array.from(word).length));
  let factor = 1;
  if (/[.!?…]["'”’)\]]*$/.test(last)) factor = 2;
  else if (/[,;:—–]["'”’)\]]*$/.test(last)) factor = 1.5;
  if (longest >= 12) factor += 0.4;
  else if (longest >= 9) factor += 0.2;
  return Math.round(base * factor);
}

export function estimateSpeedMinutes(wordCount: number, wpm: number): number {
  if (wordCount <= 0 || wpm <= 0) return 0;
  return wordCount / wpm;
}

export function formatSpeedDuration(minutes: number): string {
  if (minutes <= 0) return "0 sec";
  const totalSeconds = Math.max(1, Math.round(minutes * 60));
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  if (mins === 0) return `${secs} sec`;
  return `${mins}m ${String(secs).padStart(2, "0")}s`;
}

/** Convert pdf.js text items into readable plain text without changing layout logic. */
export function pdfItemsToText(items: Array<{ str?: string; hasEOL?: boolean }>): string {
  return items
    .map((item) => `${item.str ?? ""}${item.hasEOL ? "\n" : " "}`)
    .join("")
    .replace(/[ \t]+/g, " ")
    .replace(/ +\n/g, "\n")
    .replace(/\n +/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
