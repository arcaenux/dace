import * as attachmentsApi from "../attachments/attachmentsApi.ts";
import { addCollectionItems } from "../attachments/collectionsApi.ts";
import {
  describeImportOutcome,
  importAttachmentPaths,
  importDroppedFiles,
  type DroppedFileLike,
  type ImportOutcome,
} from "../attachments/importFlow.ts";

async function addImportedToCollection(
  collectionId: string | null,
  outcome: ImportOutcome
): Promise<void> {
  if (!collectionId || outcome.results.length === 0) return;
  const ids = outcome.results.map((result) => result.attachment.id);
  await addCollectionItems({ collection_id: collectionId, attachment_ids: ids });
}

/** Imports picked files, into the group when one is given. */
export async function importIntoCollection(
  collectionId: string | null
): Promise<ImportOutcome> {
  const results = await attachmentsApi.pickAndImportAttachments();
  const outcome: ImportOutcome = { results, failures: [] };
  await addImportedToCollection(collectionId, outcome);
  return outcome;
}

export async function importPathsIntoCollection(
  paths: string[],
  collectionId: string | null
): Promise<ImportOutcome> {
  const outcome = await importAttachmentPaths(paths);
  await addImportedToCollection(collectionId, outcome);
  return outcome;
}

export async function importFilesIntoCollection(
  files: ArrayLike<DroppedFileLike>,
  collectionId: string | null
): Promise<ImportOutcome> {
  const outcome = await importDroppedFiles(files);
  await addImportedToCollection(collectionId, outcome);
  return outcome;
}

export function describeGroupImport(outcome: ImportOutcome, groupName?: string): string {
  const base = describeImportOutcome(outcome);
  if (!base) return "";
  if (!groupName || outcome.results.length === 0) return base;
  return `${base} · added to ${groupName}`;
}
