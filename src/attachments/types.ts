export interface AttachmentSummary {
  id: string;
  file_name: string;
  title: string;
  author: string | null;
  tags?: string[];
  mime_type: string;
  file_size: number;
  sha256_hash: string;
  created_at: string;
  record_count: number;
  file_exists: boolean;
}

export interface AttachmentDetails {
  id: string;
  file_name: string;
  title: string;
  author: string | null;
  mime_type: string;
  file_size: number;
  sha256_hash: string;
  storage_path: string;
  created_at: string;
  updated_at: string;
  file_exists: boolean;
  integrity_ok: boolean;
  associated_records: string[];
  search_text_status: "indexing" | "ready" | "no-text" | "error" | "not-applicable";
}

export interface UpdateAttachmentMetadataInput {
  attachment_id: string;
  title: string;
  author: string | null;
}

export interface ImportAttachmentResult {
  attachment: AttachmentSummary;
  is_duplicate: boolean;
  associated_record_id?: string | null;
}

export type SourceStatus = "to_read" | "reading" | "done";

/** A document as the Library and the documents panel show it. */
export interface LibrarySource extends AttachmentSummary {
  status: SourceStatus;
  page_count: number | null;
  last_opened_at: string | null;
  last_page: number | null;
  progress_percent: number | null;
  highlight_count: number;
}

export type SupportedViewerType =
  | "pdf"
  | "markdown"
  | "text"
  | "word"
  | "slides"
  | "image"
  | "generic";

const WORD_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const SLIDES_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

/** Derive a friendly title from a filename, matching the backend fallback. */
export function titleFromFileName(fileName: string): string {
  const trimmed = fileName.trim();
  if (!trimmed) return "Untitled document";
  const slash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  const base = trimmed.slice(slash + 1);
  const dot = base.lastIndexOf(".");
  const rawStem = dot > 0 ? base.slice(0, dot) : base;
  const stem = rawStem.trim() || base;
  const spaced = stem.replace(/[_-]/g, " ");
  const collapsed = spaced.split(/\s+/).filter(Boolean).join(" ");
  return collapsed || trimmed;
}

/** Every user-facing document label uses the title, with a filename fallback. */
export function attachmentDisplayTitle(
  attachment: Pick<AttachmentSummary, "title" | "file_name">
): string {
  const title = typeof attachment.title === "string" ? attachment.title.trim() : "";
  return title || attachment.file_name.trim() || "Untitled document";
}

export function getViewerType(mimeType: string, fileName: string): SupportedViewerType {
  const lowerName = fileName.toLowerCase();
  // By name first: Word and PowerPoint files are zip archives, and older
  // imports may carry a generic zip or binary type.
  if (lowerName.endsWith(".docx") || (mimeType === WORD_MIME && !lowerName.endsWith(".doc"))) {
    return "word";
  }
  if (lowerName.endsWith(".pptx") || (mimeType === SLIDES_MIME && !lowerName.endsWith(".ppt"))) {
    return "slides";
  }
  if (mimeType === "application/pdf" || lowerName.endsWith(".pdf")) {
    return "pdf";
  }
  if (
    mimeType === "text/markdown" ||
    lowerName.endsWith(".md") ||
    lowerName.endsWith(".markdown")
  ) {
    return "markdown";
  }
  if (
    mimeType.startsWith("text/") ||
    lowerName.endsWith(".txt") ||
    lowerName.endsWith(".json") ||
    lowerName.endsWith(".csv") ||
    lowerName.endsWith(".yaml") ||
    lowerName.endsWith(".yml") ||
    lowerName.endsWith(".toml")
  ) {
    return "text";
  }
  if (
    mimeType.startsWith("image/") ||
    lowerName.endsWith(".png") ||
    lowerName.endsWith(".jpg") ||
    lowerName.endsWith(".jpeg") ||
    lowerName.endsWith(".webp") ||
    lowerName.endsWith(".gif") ||
    lowerName.endsWith(".svg")
  ) {
    return "image";
  }
  return "generic";
}

/** Shown as text in Dace; Word and PowerPoint files are converted to text first. */
export function isTextViewer(type: SupportedViewerType): boolean {
  return type === "markdown" || type === "text" || type === "word" || type === "slides";
}

export function isOfficeViewer(type: SupportedViewerType): boolean {
  return type === "word" || type === "slides";
}

/** Short label for file badges. */
export function viewerTypeLabel(type: SupportedViewerType): string {
  if (type === "word") return "WORD";
  if (type === "slides") return "SLIDES";
  return type.toUpperCase();
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
