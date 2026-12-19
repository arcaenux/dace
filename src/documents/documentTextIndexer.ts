import * as pdfjsLib from "pdfjs-dist";
import pdfjsWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import * as attachmentsApi from "../attachments/attachmentsApi.ts";
import { pdfItemsToText } from "../reader/speedRead.ts";
import {
  completeDocumentTextIndex,
  failDocumentTextIndex,
  getDocumentIndexProgress,
  listPendingDocumentIndexes,
  saveDocumentTextPages,
  type DocumentIndexUiProgress,
  type DocumentTextPage,
} from "./documentTextApi.ts";
import { splitIndexText } from "./documentTextModel.ts";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker;

const MAX_BATCH_BYTES = 7_000_000;

async function savePageBatches(attachmentId: string, pages: DocumentTextPage[], signal: AbortSignal) {
  let batch: DocumentTextPage[] = [];
  let batchBytes = 0;
  for (const page of pages) {
    if (signal.aborted) return;
    const bytes = new TextEncoder().encode(page.text).length;
    if (batch.length && (batch.length >= 20 || batchBytes + bytes > MAX_BATCH_BYTES)) {
      await saveDocumentTextPages(attachmentId, batch);
      batch = [];
      batchBytes = 0;
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (signal.aborted) return;
    }
    batch.push(page);
    batchBytes += bytes;
  }
  if (batch.length && !signal.aborted) await saveDocumentTextPages(attachmentId, batch);
}

async function indexPdf(
  attachmentId: string,
  nextPage: number,
  signal: AbortSignal
): Promise<void> {
  const bytes = await attachmentsApi.readAttachmentBytes(attachmentId);
  const loading = pdfjsLib.getDocument({ data: bytes });
  const pdf = await loading.promise;
  try {
    for (let start = Math.max(1, nextPage); start <= pdf.numPages; start += 20) {
      if (signal.aborted) return;
      const end = Math.min(pdf.numPages, start + 19);
      const pages: DocumentTextPage[] = [];
      for (let pageNumber = start; pageNumber <= end; pageNumber += 1) {
        const page = await pdf.getPage(pageNumber);
        const content = await page.getTextContent();
        pages.push({
          page: pageNumber,
          text: pdfItemsToText(content.items as Array<{ str?: string; hasEOL?: boolean }>),
        });
        page.cleanup();
      }
      await savePageBatches(attachmentId, pages, signal);
      if (signal.aborted) return;
    }
    if (!signal.aborted) await completeDocumentTextIndex(attachmentId, pdf.numPages);
  } finally {
    await pdf.destroy();
  }
}

async function indexTextDocument(
  attachmentId: string,
  signal: AbortSignal
): Promise<void> {
  const text = await attachmentsApi.readDocumentTextForIndex(attachmentId);
  const pages = splitIndexText(text);
  await savePageBatches(attachmentId, pages, signal);
  if (!signal.aborted) await completeDocumentTextIndex(attachmentId, pages.length);
}

async function indexCandidate(
  candidate: Awaited<ReturnType<typeof listPendingDocumentIndexes>>[number],
  signal: AbortSignal
): Promise<void> {
  if (candidate.is_pdf) {
    await indexPdf(candidate.attachment_id, candidate.next_page, signal);
    return;
  }
  if (candidate.next_page > 1) {
    const existing = await attachmentsApi.readDocumentTextForIndex(candidate.attachment_id);
    const pages = splitIndexText(existing);
    if (candidate.next_page > pages.length) {
      await completeDocumentTextIndex(candidate.attachment_id, pages.length);
      return;
    }
    await savePageBatches(candidate.attachment_id, pages.slice(candidate.next_page - 1), signal);
    if (!signal.aborted) await completeDocumentTextIndex(candidate.attachment_id, pages.length);
    return;
  }
  await indexTextDocument(candidate.attachment_id, signal);
}

export async function indexPendingDocuments(
  signal: AbortSignal,
  onProgress: (progress: DocumentIndexUiProgress) => void
): Promise<void> {
  let progress = await getDocumentIndexProgress();
  onProgress({ ...progress, active: progress.completed < progress.total });
  while (!signal.aborted && progress.completed < progress.total) {
    const candidates = await listPendingDocumentIndexes(2);
    if (!candidates.length) break;
    for (const candidate of candidates) {
      if (signal.aborted) return;
      onProgress({ ...progress, active: true });
      try {
        await indexCandidate(candidate, signal);
      } catch (error) {
        if (signal.aborted) return;
        const message = error instanceof Error ? error.message : String(error);
        try {
          await failDocumentTextIndex(candidate.attachment_id, message);
        } catch (markError) {
          console.error("[Dace] Could not record document indexing failure:", markError);
          return;
        }
        console.warn(`[Dace] Could not index ${candidate.file_name}:`, error);
      }
      progress = await getDocumentIndexProgress();
      onProgress({ ...progress, active: progress.completed < progress.total });
    }
  }
}

