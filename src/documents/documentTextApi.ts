import { invoke } from "@tauri-apps/api/core";
import { isTauriEnvironment } from "../focus/tauriWindow.ts";

export interface DocumentTextPage {
  page: number;
  text: string;
}

export interface DocumentIndexCandidate {
  attachment_id: string;
  file_name: string;
  mime_type: string;
  next_page: number;
  is_pdf: boolean;
}

export interface DocumentIndexProgress {
  completed: number;
  total: number;
}

export interface DocumentIndexUiProgress extends DocumentIndexProgress {
  active: boolean;
}

export interface SearchResult {
  id: string;
  category: "documents" | "notes" | "highlights" | "inside-documents";
  title: string;
  subtitle: string;
  excerpt: string;
  attachment_id: string | null;
  page_number: number | null;
}

export async function listPendingDocumentIndexes(limit = 2): Promise<DocumentIndexCandidate[]> {
  if (!isTauriEnvironment()) return [];
  return await invoke<DocumentIndexCandidate[]>("list_pending_document_indexes", { limit });
}

export async function getDocumentIndexProgress(): Promise<DocumentIndexProgress> {
  if (!isTauriEnvironment()) return { completed: 0, total: 0 };
  return await invoke<DocumentIndexProgress>("get_document_index_progress");
}

export async function saveDocumentTextPages(
  attachmentId: string,
  pages: DocumentTextPage[]
): Promise<void> {
  if (!isTauriEnvironment()) return;
  await invoke("save_document_text_pages", { attachmentId, pages });
}

export async function completeDocumentTextIndex(
  attachmentId: string,
  pageCount: number
): Promise<void> {
  if (!isTauriEnvironment()) return;
  await invoke("complete_document_text_index", { attachmentId, pageCount });
}

export async function failDocumentTextIndex(attachmentId: string, reason: string): Promise<void> {
  if (!isTauriEnvironment()) return;
  await invoke("fail_document_text_index", { attachmentId, reason });
}

export async function searchEverything(query: string, byMeaning = false): Promise<SearchResult[]> {
  if (!isTauriEnvironment()) return [];
  if (byMeaning) return await invoke<SearchResult[]>("semantic_search", { query });
  return await invoke<SearchResult[]>("search_everything", { query });
}
