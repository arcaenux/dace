import { invoke } from "@tauri-apps/api/core";
import { isTauriEnvironment } from "../focus/tauriWindow.ts";
import {
  attachmentDisplayTitle,
  titleFromFileName,
  type AttachmentDetails,
  type AttachmentSummary,
  type ImportAttachmentResult,
  type LibrarySource,
  type SourceStatus,
  type UpdateAttachmentMetadataInput,
} from "./types.ts";

// In-memory fallback storage for standard browser dev testing when Tauri IPC is unavailable
let fallbackAttachments: AttachmentDetails[] = [];
const fallbackBytes = new Map<string, Uint8Array>();
let fallbackSequence = 0;
const fallbackDocumentTags = new Map<string, string[]>();

const MAX_EXPLICIT_METADATA_CHARS = 300;

function mimeTypeForFileName(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "text/markdown";
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".txt")) return "text/plain";
  if (lower.endsWith(".json")) return "application/json";
  if (lower.endsWith(".csv")) return "text/csv";
  if (lower.endsWith(".docx")) {
    return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  }
  if (lower.endsWith(".pptx")) {
    return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
  }
  return "application/octet-stream";
}

function baseNameFromPath(sourcePath: string): string {
  const cleaned = sourcePath.trim().replace(/[\\/]+$/, "");
  const parts = cleaned.split(/[\\/]/);
  return parts[parts.length - 1] || "Untitled document";
}

function summaryFromDetails(details: AttachmentDetails): AttachmentSummary {
  return {
    id: details.id,
    file_name: details.file_name,
    title: details.title,
    author: details.author,
    mime_type: details.mime_type,
    file_size: details.file_size,
    sha256_hash: details.sha256_hash,
    created_at: details.created_at,
    record_count: details.associated_records.length,
    file_exists: details.file_exists,
  };
}

function cloneDetails(details: AttachmentDetails): AttachmentDetails {
  return {
    ...details,
    associated_records: [...details.associated_records],
  };
}

function createFallbackImport(options: {
  fileName: string;
  size: number;
  recordId?: string;
  mimeType?: string;
  title?: string;
  author?: string | null;
  bytes?: Uint8Array;
}): ImportAttachmentResult {
  const now = new Date().toISOString();
  fallbackSequence += 1;
  const id = `web-att-${Date.now()}-${fallbackSequence}`;
  const fileName = options.fileName;
  const mimeType = options.mimeType || mimeTypeForFileName(fileName);
  const sha256 = `samplehash-${Date.now()}-${fallbackSequence}`;
  const title = options.title?.trim() || titleFromFileName(fileName);
  const author = options.author?.trim() || null;
  const extension = fileName.includes(".") ? fileName.split(".").pop() || "bin" : "bin";
  const summary: AttachmentSummary = {
    id,
    file_name: fileName,
    title,
    author,
    mime_type: mimeType,
    file_size: options.size,
    sha256_hash: sha256,
    created_at: now,
    record_count: options.recordId ? 1 : 0,
    file_exists: true,
  };
  const details: AttachmentDetails = {
    ...summary,
    storage_path: `${sha256.slice(0, 2)}/${sha256}.${extension}`,
    updated_at: now,
    integrity_ok: true,
    associated_records: options.recordId ? [options.recordId] : [],
    search_text_status: "indexing",
  };
  fallbackAttachments.unshift(details);
  if (options.bytes) {
    fallbackBytes.set(id, new Uint8Array(options.bytes));
  }
  return {
    attachment: summary,
    is_duplicate: false,
    associated_record_id: options.recordId || null,
  };
}

/** Normalize IPC/raw byte payloads (ArrayBuffer, typed view or number array). */
export function normalizeAttachmentBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return value;
  if (
    value instanceof ArrayBuffer ||
    Object.prototype.toString.call(value) === "[object ArrayBuffer]"
  ) {
    return new Uint8Array(value as ArrayBuffer);
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(
      value.buffer as ArrayBuffer,
      value.byteOffset,
      value.byteLength
    );
  }
  if (Array.isArray(value)) {
    return Uint8Array.from(value, (entry) => {
      if (typeof entry !== "number" || !Number.isFinite(entry)) {
        throw new TypeError("Attachment bytes must be finite numbers");
      }
      return Math.trunc(entry) & 0xff;
    });
  }
  if (value == null) return new Uint8Array(0);
  throw new TypeError("Unsupported attachment byte payload");
}

export async function pickAndImportAttachments(
  recordId?: string
): Promise<ImportAttachmentResult[]> {
  if (isTauriEnvironment()) {
    return await invoke<ImportAttachmentResult[]>("pick_and_import_attachments", {
      recordId: recordId || null,
    });
  }

  return [
    createFallbackImport({
      fileName: "sample_paper.pdf",
      size: Math.round(1024 * 1024 * 2.4),
      mimeType: "application/pdf",
      recordId,
    }),
  ];
}

export async function pickAndImportAttachment(
  recordId?: string
): Promise<ImportAttachmentResult | null> {
  if (isTauriEnvironment()) {
    return await invoke<ImportAttachmentResult | null>("pick_and_import_attachment", {
      recordId: recordId || null,
    });
  }

  const results = await pickAndImportAttachments(recordId);
  return results[0] ?? null;
}

export async function importAttachmentFromPath(
  sourcePath: string,
  recordId?: string
): Promise<ImportAttachmentResult> {
  if (isTauriEnvironment()) {
    return await invoke<ImportAttachmentResult>("import_attachment_from_path", {
      sourcePath,
      recordId: recordId || null,
    });
  }

  const fileName = baseNameFromPath(sourcePath);
  return createFallbackImport({
    fileName,
    size: 0,
    recordId,
    bytes: new Uint8Array(0),
  });
}

export async function importAttachmentFromBytes(
  fileName: string,
  data: Uint8Array,
  recordId?: string
): Promise<ImportAttachmentResult> {
  if (isTauriEnvironment()) {
    return await invoke<ImportAttachmentResult>("import_attachment_from_bytes", {
      fileName,
      data: Array.from(data),
      recordId: recordId || null,
    });
  }

  const bytes = new Uint8Array(data);
  return createFallbackImport({
    fileName,
    size: bytes.length,
    recordId,
    bytes,
  });
}

export async function getRecordAttachments(recordId: string): Promise<AttachmentSummary[]> {
  if (isTauriEnvironment()) {
    return await invoke<AttachmentSummary[]>("get_record_attachments", { recordId });
  }

  return fallbackAttachments
    .filter((a) => a.associated_records.includes(recordId))
    .map(summaryFromDetails);
}

export async function listAllAttachments(): Promise<AttachmentSummary[]> {
  if (isTauriEnvironment()) {
    return await invoke<AttachmentSummary[]>("list_all_attachments");
  }

  return fallbackAttachments.map(summaryFromDetails);
}

export async function getAttachmentDetails(attachmentId: string): Promise<AttachmentDetails> {
  if (isTauriEnvironment()) {
    return await invoke<AttachmentDetails>("get_attachment_details", { attachmentId });
  }

  const found = fallbackAttachments.find((a) => a.id === attachmentId);
  if (!found) {
    throw new Error(`Attachment ${attachmentId} not found`);
  }
  return cloneDetails(found);
}

export async function updateAttachmentMetadata(
  attachmentId: string,
  title: string,
  author: string | null
): Promise<AttachmentDetails> {
  if (isTauriEnvironment()) {
    const input: UpdateAttachmentMetadataInput = {
      attachment_id: attachmentId,
      title,
      author,
    };
    return await invoke<AttachmentDetails>("update_attachment_metadata", { input });
  }

  const found = fallbackAttachments.find((a) => a.id === attachmentId);
  if (!found) {
    throw new Error(`Attachment ${attachmentId} not found`);
  }
  const trimmedTitle = title.trim();
  const nextTitle = trimmedTitle || titleFromFileName(found.file_name);
  if ([...nextTitle].length > MAX_EXPLICIT_METADATA_CHARS) {
    throw new Error(
      `Title must be ${MAX_EXPLICIT_METADATA_CHARS} characters or fewer`
    );
  }
  const nextAuthor = author?.trim() || null;
  if (nextAuthor && [...nextAuthor].length > MAX_EXPLICIT_METADATA_CHARS) {
    throw new Error(
      `Author must be ${MAX_EXPLICIT_METADATA_CHARS} characters or fewer`
    );
  }
  const updated: AttachmentDetails = {
    ...found,
    title: nextTitle,
    author: nextAuthor,
    updated_at: new Date().toISOString(),
  };
  fallbackAttachments = fallbackAttachments.map((item) =>
    item.id === attachmentId ? updated : item
  );
  return cloneDetails(updated);
}

export async function associateAttachmentWithRecord(
  recordId: string,
  attachmentId: string
): Promise<void> {
  if (isTauriEnvironment()) {
    return await invoke<void>("associate_attachment_with_record", { recordId, attachmentId });
  }

  const found = fallbackAttachments.find((a) => a.id === attachmentId);
  if (found && !found.associated_records.includes(recordId)) {
    found.associated_records.push(recordId);
  }
}

export async function disassociateAttachmentFromRecord(
  recordId: string,
  attachmentId: string
): Promise<boolean> {
  if (isTauriEnvironment()) {
    return await invoke<boolean>("disassociate_attachment_from_record", {
      recordId,
      attachmentId,
    });
  }

  const found = fallbackAttachments.find((a) => a.id === attachmentId);
  if (found) {
    const before = found.associated_records.length;
    found.associated_records = found.associated_records.filter((id) => id !== recordId);
    return found.associated_records.length < before;
  }
  return false;
}

export async function deleteAttachment(attachmentId: string): Promise<boolean> {
  if (isTauriEnvironment()) {
    return await invoke<boolean>("delete_attachment", { attachmentId });
  }

  const before = fallbackAttachments.length;
  fallbackAttachments = fallbackAttachments.filter((a) => a.id !== attachmentId);
  fallbackBytes.delete(attachmentId);
  return fallbackAttachments.length < before;
}

export async function readAttachmentText(attachmentId: string): Promise<string> {
  if (isTauriEnvironment()) {
    return await invoke<string>("read_attachment_text", { attachmentId });
  }

  return "# Sample Markdown note\n\nThis is a fallback document reading surface in Dace.";
}

/** Word (.docx) and PowerPoint (.pptx) files as Markdown-style text. */
export async function readAttachmentDocumentText(attachmentId: string): Promise<string> {
  if (isTauriEnvironment()) {
    return await invoke<string>("read_attachment_document_text", { attachmentId });
  }

  return [
    "# Slide 1: Sample presentation",
    "- Converted from PowerPoint in the desktop app",
    "# Slide 2: Next steps",
    "- Highlight, outline and speed read work as for Markdown",
  ].join("\n\n");
}

export async function readAttachmentBytes(attachmentId: string): Promise<Uint8Array> {
  if (isTauriEnvironment()) {
    const result = await invoke<unknown>("read_attachment_bytes", { attachmentId });
    return normalizeAttachmentBytes(result);
  }

  const stored = fallbackBytes.get(attachmentId);
  return stored ? new Uint8Array(stored) : new Uint8Array(0);
}

export async function readDocumentTextForIndex(attachmentId: string): Promise<string> {
  if (isTauriEnvironment()) {
    return await invoke<string>("read_document_text_for_index", { attachmentId });
  }
  return "";
}

export async function readAttachmentDataUrl(attachmentId: string): Promise<string> {
  if (isTauriEnvironment()) {
    return await invoke<string>("read_attachment_data_url", { attachmentId });
  }

  return "";
}

export async function openAttachmentInSystem(attachmentId: string): Promise<void> {
  if (isTauriEnvironment()) {
    return await invoke<void>("open_attachment_in_system", { attachmentId });
  }

  console.log(`[openAttachmentInSystem] Fallback open in system for ${attachmentId}`);
}

// Keep the display helper reachable for fallback consumers/tests.
export { attachmentDisplayTitle };

type FallbackLibraryState = Pick<LibrarySource, "status" | "page_count" | "last_opened_at">;
const fallbackLibraryState = new Map<string, FallbackLibraryState>();
const NEW_LIBRARY_STATE: FallbackLibraryState = {
  status: "to_read",
  page_count: null,
  last_opened_at: null,
};

export async function listLibrarySources(): Promise<LibrarySource[]> {
  if (isTauriEnvironment()) {
    return await invoke<LibrarySource[]>("list_library_sources");
  }
  return fallbackAttachments.map((details) => ({
    ...summaryFromDetails(details),
    ...(fallbackLibraryState.get(details.id) ?? NEW_LIBRARY_STATE),
    last_page: null,
    progress_percent: null,
    highlight_count: 0,
    tags: [...(fallbackDocumentTags.get(details.id) ?? [])],
  }));
}

export async function listAttachmentTags(attachmentId: string): Promise<string[]> {
  if (isTauriEnvironment()) return invoke<string[]>("list_attachment_tags", { attachmentId });
  return [...(fallbackDocumentTags.get(attachmentId) ?? [])];
}

export async function addAttachmentTag(attachmentId: string, tagName: string): Promise<string[]> {
  const name = tagName.trim();
  if (!attachmentId.trim() || !name || [...name].length > 80) throw new Error("Tag must contain 1 to 80 characters");
  if (isTauriEnvironment()) {
    return invoke<string[]>("add_attachment_tag", { input: { attachment_id: attachmentId, tag_name: name } });
  }
  const tags = fallbackDocumentTags.get(attachmentId) ?? [];
  if (!tags.some((tag) => tag.toLocaleLowerCase() === name.toLocaleLowerCase())) tags.push(name);
  fallbackDocumentTags.set(attachmentId, tags);
  return [...tags];
}

export async function removeAttachmentTag(attachmentId: string, tagName: string): Promise<string[]> {
  if (isTauriEnvironment()) {
    return invoke<string[]>("remove_attachment_tag", { input: { attachment_id: attachmentId, tag_name: tagName } });
  }
  const tags = (fallbackDocumentTags.get(attachmentId) ?? []).filter((tag) => tag !== tagName);
  fallbackDocumentTags.set(attachmentId, tags);
  return [...tags];
}

export async function updateSourceLibraryState(input: {
  attachment_id: string;
  status?: SourceStatus;
  /** Set when merely opening a document, so a finished one stays Done. */
  keep_done?: boolean;
  page_count?: number;
  last_opened_at?: string;
}): Promise<void> {
  if (isTauriEnvironment()) {
    await invoke<void>("update_source_library_state", { input });
    return;
  }
  const current = fallbackLibraryState.get(input.attachment_id) ?? NEW_LIBRARY_STATE;
  const keepStatus = input.keep_done && current.status === "done";
  fallbackLibraryState.set(input.attachment_id, {
    status: keepStatus ? current.status : input.status ?? current.status,
    page_count: input.page_count ?? current.page_count,
    last_opened_at: input.last_opened_at ?? current.last_opened_at,
  });
}
