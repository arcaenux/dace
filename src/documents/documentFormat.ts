import { getViewerType, type LibrarySource, type SourceStatus } from "../attachments/types.ts";

export function relativeTime(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
  return date.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
}

export function progressText(source: LibrarySource): string {
  // Text documents have no pages, so only their status means anything.
  if (!source.page_count) return source.status === "to_read" ? "Not started" : sourceStatusLabel(source.status);
  if (source.last_page) {
    const pct = Math.round(Math.min(100, Math.max(0, (source.last_page / source.page_count) * 100)));
    return `p. ${source.last_page} / ${source.page_count} · ${pct}%`;
  }
  return source.status === "done" ? "Done" : "Not started";
}

export function compactProgress(source: LibrarySource): string {
  if (source.status !== "done" && source.last_page && source.page_count) {
    return `p. ${source.last_page}/${source.page_count}`;
  }
  return sourceStatusLabel(source.status);
}

export function sourceStatusLabel(status: SourceStatus): string {
  if (status === "reading") return "Reading";
  if (status === "done") return "Done";
  return "To read";
}

/** "PDF", "Slides", "Word", "Markdown"… */
export function documentTypeLabel(source: LibrarySource): string {
  const type = getViewerType(source.mime_type, source.file_name);
  return type === "pdf" ? "PDF" : type[0].toUpperCase() + type.slice(1);
}
