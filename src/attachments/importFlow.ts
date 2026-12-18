import { attachmentDisplayTitle, type ImportAttachmentResult } from "./types.ts";
import * as attachmentsApi from "./attachmentsApi.ts";

export interface ImportSummary {
  total: number;
  imported: number;
  duplicates: number;
  first: ImportAttachmentResult | null;
  message: string;
}

export interface ImportFailure {
  fileName: string;
  message: string;
}

export interface ImportOutcome {
  results: ImportAttachmentResult[];
  failures: ImportFailure[];
}

export interface DroppedFileLike {
  name: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export function baseNameFromPath(sourcePath: string): string {
  const cleaned = sourcePath.trim().replace(/[\\/]+$/, "");
  const parts = cleaned.split(/[\\/]/);
  return parts[parts.length - 1] || "Untitled document";
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error.trim()) return error;
  return "Import failed";
}

export function summarizeImportResults(
  results: ImportAttachmentResult[]
): ImportSummary | null {
  if (!results.length) return null;
  const duplicates = results.filter((result) => result.is_duplicate).length;
  const imported = results.length - duplicates;
  const first = results[0];
  let message: string;
  if (results.length === 1) {
    const title = attachmentDisplayTitle(first.attachment);
    message = first.is_duplicate
      ? `Already in library: "${title}"`
      : `Imported "${title}" into managed storage`;
  } else if (imported === 0) {
    message = `All ${results.length} documents are already in the library`;
  } else {
    const base = `Imported ${imported} ${imported === 1 ? "document" : "documents"} into managed storage`;
    message = duplicates > 0
      ? `${base} (${duplicates} already in library)`
      : base;
  }
  return { total: results.length, imported, duplicates, first, message };
}

export function describeImportOutcome(outcome: ImportOutcome): string {
  const summary = summarizeImportResults(outcome.results);
  if (!summary) {
    if (outcome.failures.length === 0) return "";
    if (outcome.failures.length === 1) {
      return `Import failed: ${outcome.failures[0].message}`;
    }
    return `Import failed for ${outcome.failures.length} files: ${outcome.failures[0].message}`;
  }
  if (outcome.failures.length > 0) {
    return `${summary.message}. Could not import ${outcome.failures.length} ${
      outcome.failures.length === 1 ? "file" : "files"
    }.`;
  }
  return summary.message;
}

export async function importAttachmentPaths(
  paths: string[],
  importer: (
    sourcePath: string,
    recordId?: string
  ) => Promise<ImportAttachmentResult> = attachmentsApi.importAttachmentFromPath,
  recordId?: string
): Promise<ImportOutcome> {
  const results: ImportAttachmentResult[] = [];
  const failures: ImportFailure[] = [];
  for (const rawPath of paths) {
    const sourcePath = rawPath.trim();
    if (!sourcePath) continue;
    try {
      results.push(await importer(sourcePath, recordId));
    } catch (error) {
      failures.push({
        fileName: baseNameFromPath(sourcePath),
        message: errorMessage(error),
      });
    }
  }
  return { results, failures };
}

export async function importDroppedFiles(
  files: ArrayLike<DroppedFileLike>,
  recordId?: string,
  importer: (
    fileName: string,
    data: Uint8Array,
    recordId?: string
  ) => Promise<ImportAttachmentResult> = attachmentsApi.importAttachmentFromBytes
): Promise<ImportOutcome> {
  const results: ImportAttachmentResult[] = [];
  const failures: ImportFailure[] = [];
  for (let index = 0; index < files.length; index += 1) {
    const file = files[index];
    try {
      const data = new Uint8Array(await file.arrayBuffer());
      results.push(await importer(file.name, data, recordId));
    } catch (error) {
      failures.push({ fileName: file.name, message: errorMessage(error) });
    }
  }
  return { results, failures };
}
