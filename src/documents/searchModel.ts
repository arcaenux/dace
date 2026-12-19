import type { SearchResult } from "./documentTextApi.ts";

export const SEARCH_GROUPS = [
  ["documents", "Documents"],
  ["notes", "Notes"],
  ["highlights", "Highlights"],
  ["inside-documents", "Inside documents"],
] as const;

export interface GroupedSearchResults {
  category: SearchResult["category"];
  label: string;
  items: SearchResult[];
}

export function groupSearchResults(results: SearchResult[]): GroupedSearchResults[] {
  return SEARCH_GROUPS.map(([category, label]) => ({
    category,
    label,
    items: results.filter((result) => result.category === category),
  })).filter((group) => group.items.length > 0);
}

export function splitMarkedExcerpt(text: string): Array<{ text: string; marked: boolean }> {
  const parts: Array<{ text: string; marked: boolean }> = [];
  let marked = false;
  for (const part of text.split(/([\u0001\u0002])/g)) {
    if (part === "\u0001") marked = true;
    else if (part === "\u0002") marked = false;
    else if (part) parts.push({ text: part, marked });
  }
  return parts;
}
