import type { DocumentTextPage } from "./documentTextApi.ts";

export const MAX_INDEX_TEXT_CHARS = 80_000;

export function splitIndexText(text: string): DocumentTextPage[] {
  const pages: DocumentTextPage[] = [];
  for (let start = 0, page = 1; start < text.length; start += MAX_INDEX_TEXT_CHARS, page += 1) {
    pages.push({ page, text: text.slice(start, start + MAX_INDEX_TEXT_CHARS) });
  }
  return pages.length ? pages : [{ page: 1, text: "" }];
}
