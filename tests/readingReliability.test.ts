import test from "node:test";
import assert from "node:assert/strict";
import {
  attachmentDisplayTitle,
  titleFromFileName,
  type ImportAttachmentResult,
} from "../src/attachments/types.ts";
import * as attachmentApi from "../src/attachments/attachmentsApi.ts";
import {
  baseNameFromPath,
  describeImportOutcome,
  importAttachmentPaths,
  importDroppedFiles,
  summarizeImportResults,
} from "../src/attachments/importFlow.ts";
import {
  createReadingStatePersister,
  readingStateToSessionPatch,
  type ReadingStateDraft,
} from "../src/reader/readingState.ts";
import {
  SaveParticipantRegistry,
  flushParticipantsForClose,
} from "../src/core/saveRegistry.ts";

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function readingDraft(
  attachmentId: string,
  page = 1,
  overrides: Partial<ReadingStateDraft> = {}
): ReadingStateDraft {
  return {
    attachment_id: attachmentId,
    page,
    zoom: 1,
    fit_width: true,
    scroll_top: 0,
    continuous_scroll: true,
    layout: "research",
    ...overrides,
  };
}

function importResult(
  id: string,
  fileName: string,
  title: string,
  isDuplicate = false
): ImportAttachmentResult {
  return {
    is_duplicate: isDuplicate,
    associated_record_id: null,
    attachment: {
      id,
      file_name: fileName,
      title,
      author: null,
      mime_type: "application/pdf",
      file_size: 10,
      sha256_hash: `hash-${id}`,
      created_at: "2026-01-01T00:00:00.000Z",
      record_count: 0,
      file_exists: true,
    },
  };
}

test("1. Reading state debounces rapid edits and sends only the latest snapshot", async () => {
  const saves: ReadingStateDraft[] = [];
  const persister = createReadingStatePersister({
    delayMs: 20,
    save: async (input) => {
      saves.push(input);
    },
  });

  persister.schedule(readingDraft("att-debounce", 1));
  persister.schedule(readingDraft("att-debounce", 2, { scroll_top: 120 }));
  persister.schedule(readingDraft("att-debounce", 3, { scroll_top: 240 }));
  assert.equal(saves.length, 0);
  assert.equal(persister.isDirty(), true);

  await new Promise((resolve) => setTimeout(resolve, 45));
  assert.equal(saves.length, 1);
  assert.equal(saves[0].page, 3);
  assert.equal(saves[0].scroll_top, 240);
  assert.equal(await persister.flush(), true);
  assert.equal(saves.length, 1);
  assert.equal(persister.isDirty(), false);
});

test("2. Reading state serializes per attachment and drains edits made mid-save", async () => {
  const calls: Array<{
    input: ReadingStateDraft;
    resolve: () => void;
  }> = [];
  const persister = createReadingStatePersister({
    delayMs: 10_000,
    save: (input) =>
      new Promise<void>((resolve) => {
        calls.push({ input, resolve });
      }),
  });

  persister.schedule(readingDraft("att-serial", 1));
  const flushing = persister.flush("att-serial");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].input.page, 1);
  assert.equal(persister.isSaving(), true);
  assert.equal(persister.isDirty(), false);

  persister.schedule(readingDraft("att-serial", 2, { layout: "reading" }));
  assert.equal(persister.isDirty(), true);
  calls[0].resolve();
  await tick();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].input.page, 2);
  assert.equal(calls[1].input.layout, "reading");

  calls[1].resolve();
  assert.equal(await flushing, true);
  assert.equal(persister.isDirty(), false);
  assert.equal(persister.isSaving(), false);
});

test("3. Failed reading-state saves stay dirty for retry without losing progress", async () => {
  const inputs: number[] = [];
  const errors: unknown[] = [];
  let failNext = true;
  const persister = createReadingStatePersister({
    delayMs: 10_000,
    onError: (error) => errors.push(error),
    save: async (input) => {
      inputs.push(input.page);
      if (failNext) {
        failNext = false;
        throw new Error("disk full");
      }
    },
  });

  persister.schedule(readingDraft("att-fail", 7));
  assert.equal(await persister.flush(), false);
  assert.equal(errors.length, 1);
  assert.equal(persister.isDirty(), true);
  assert.equal(persister.isSaving(), false);

  assert.equal(await persister.flush(), true);
  assert.deepEqual(inputs, [7, 7]);
  assert.equal(persister.isDirty(), false);
});

test("4. A newer edit survives an older failed save, while discard cancels restoration", async () => {
  const calls: Array<{
    input: ReadingStateDraft;
    reject: (error: Error) => void;
    resolve: () => void;
  }> = [];
  const persister = createReadingStatePersister({
    delayMs: 10_000,
    save: (input) =>
      new Promise<void>((resolve, reject) => {
        calls.push({ input, reject, resolve });
      }),
  });

  persister.schedule(readingDraft("att-newer", 1));
  const firstFlush = persister.flush("att-newer");
  persister.schedule(readingDraft("att-newer", 2, { scroll_top: 500 }));
  calls[0].reject(new Error("temporary"));
  assert.equal(await firstFlush, false);
  assert.equal(persister.isDirty(), true);

  const retry = persister.flush("att-newer");
  assert.equal(calls.length, 2);
  assert.equal(calls[1].input.page, 2);
  assert.equal(calls[1].input.scroll_top, 500);
  calls[1].resolve();
  assert.equal(await retry, true);
  assert.equal(persister.isDirty(), false);

  persister.schedule(readingDraft("att-discard", 4));
  const discardedFlush = persister.flush("att-discard");
  persister.discard("att-discard");
  calls[2].reject(new Error("deleted"));
  assert.equal(await discardedFlush, false);
  assert.equal(persister.isDirty(), false);
  assert.equal(persister.isSaving(), false);
});

test("5. Save registry flushes pending reading positions before close and blocks on failure", async () => {
  const saved: number[] = [];
  const registry = new SaveParticipantRegistry();
  const persister = createReadingStatePersister({
    delayMs: 10_000,
    save: async (input) => {
      saved.push(input.page);
    },
  });
  const unregister = registry.register(persister.participant);

  persister.schedule(readingDraft("att-registry", 11));
  assert.equal(registry.isDirty(), true);
  const result = await flushParticipantsForClose(registry);
  assert.equal(result.canClose, true);
  assert.deepEqual(saved, [11]);
  assert.equal(registry.isDirty(), false);
  unregister();

  const failingRegistry = new SaveParticipantRegistry();
  const failing = createReadingStatePersister({
    delayMs: 10_000,
    save: async () => {
      throw new Error("offline");
    },
  });
  failingRegistry.register(failing.participant);
  failing.schedule(readingDraft("att-registry-fail", 3));
  const blocked = await flushParticipantsForClose(failingRegistry);
  assert.equal(blocked.canClose, false);
  assert.ok(blocked.errors.length > 0);
});

test("6. Persisted reading state maps to normalized session fields", () => {
  const patch = readingStateToSessionPatch({
    attachment_id: "att-map",
    page: 4,
    zoom: 99,
    fit_width: false,
    scroll_top: 230.5,
    continuous_scroll: false,
    layout: "writing",
    updated_at: "2026-01-01T00:00:00.000Z",
  });
  assert.deepEqual(patch, {
    currentPage: 4,
    zoom: 2.5,
    fitWidth: false,
    scrollTop: 230.5,
    continuousScroll: false,
    layout: "writing",
  });
  assert.equal(readingStateToSessionPatch(null), null);
});

test("7. Import summaries use display titles and describe duplicates and failures", () => {
  const single = summarizeImportResults([
    importResult("a1", "draft_file.pdf", "Draft Paper"),
  ]);
  assert.ok(single);
  assert.equal(single.imported, 1);
  assert.equal(single.duplicates, 0);
  assert.match(single.message, /Draft Paper/);
  assert.ok(!single.message.includes("draft_file.pdf"));

  const mixed = summarizeImportResults([
    importResult("a1", "one.pdf", "One", false),
    importResult("a2", "two.pdf", "Two", true),
    importResult("a3", "three.pdf", "Three", false),
  ]);
  assert.ok(mixed);
  assert.equal(mixed.imported, 2);
  assert.equal(mixed.duplicates, 1);
  assert.match(mixed.message, /Imported 2 documents/);
  assert.match(mixed.message, /1 already in library/);

  const allDuplicates = summarizeImportResults([
    importResult("a1", "one.pdf", "One", true),
    importResult("a2", "two.pdf", "Two", true),
  ]);
  assert.equal(allDuplicates?.imported, 0);
  assert.match(allDuplicates?.message ?? "", /already in the library/);

  const onlyFailure = describeImportOutcome({
    results: [],
    failures: [{ fileName: "bad.pdf", message: "locked" }],
  });
  assert.match(onlyFailure, /Import failed: locked/);

  const partial = describeImportOutcome({
    results: [importResult("a1", "good.pdf", "Good Paper")],
    failures: [{ fileName: "bad.pdf", message: "locked" }],
  });
  assert.match(partial, /Good Paper/);
  assert.match(partial, /Could not import 1 file/);
});

test("8. Multi-path and dropped-file imports continue after failures", async () => {
  const seenPaths: Array<{ path: string; recordId?: string }> = [];
  const outcome = await importAttachmentPaths(
    ["/tmp/first.pdf", "   ", "C:\\docs\\second.pdf"],
    async (sourcePath, recordId) => {
      seenPaths.push({ path: sourcePath, recordId });
      if (sourcePath.endsWith("first.pdf")) throw new Error("unreadable");
      return importResult("second", "second.pdf", "Second");
    },
    "rec-import"
  );
  assert.deepEqual(seenPaths, [
    { path: "/tmp/first.pdf", recordId: "rec-import" },
    { path: "C:\\docs\\second.pdf", recordId: "rec-import" },
  ]);
  assert.equal(outcome.results.length, 1);
  assert.equal(outcome.results[0].attachment.title, "Second");
  assert.equal(outcome.failures.length, 1);
  assert.equal(outcome.failures[0].fileName, "first.pdf");
  assert.equal(baseNameFromPath("C:\\docs\\paper.pdf"), "paper.pdf");

  const droppedBytes: Uint8Array[] = [];
  const dropped = await importDroppedFiles(
    [
      {
        name: "one.pdf",
        async arrayBuffer() {
          return new Uint8Array([1, 2, 3]).buffer;
        },
      },
      {
        name: "broken.pdf",
        async arrayBuffer() {
          throw new Error("cannot read");
        },
      },
      {
        name: "two.pdf",
        async arrayBuffer() {
          return new Uint8Array([4, 5]).buffer;
        },
      },
    ],
    "rec-drop",
    async (fileName, bytes, recordId) => {
      droppedBytes.push(bytes);
      assert.equal(recordId, "rec-drop");
      return importResult(fileName, fileName, fileName.replace(/\.pdf$/, ""));
    }
  );
  assert.deepEqual(dropped.results.map((item) => item.attachment.title), ["one", "two"]);
  assert.equal(dropped.failures.length, 1);
  assert.equal(dropped.failures[0].message, "cannot read");
  assert.deepEqual(droppedBytes.map((bytes) => [...bytes]), [
    [1, 2, 3],
    [4, 5],
  ]);
});

test("9. Attachment fallbacks persist raw bytes and editable title/author metadata", async () => {
  assert.equal(titleFromFileName("raw_upload.pdf"), "raw upload");
  assert.equal(titleFromFileName("deep-file_name_name.md"), "deep file name name");
  assert.equal(
    attachmentDisplayTitle({ file_name: "fallback.pdf", title: "  " }),
    "fallback.pdf"
  );
  assert.equal(
    attachmentDisplayTitle({ file_name: "fallback.pdf", title: "  Chosen Title  " }),
    "Chosen Title"
  );

  const originalBytes = new Uint8Array([37, 80, 68, 70, 45]);
  const imported = await attachmentApi.importAttachmentFromBytes(
    "raw_upload.pdf",
    originalBytes,
    "rec-bytes"
  );
  assert.equal(imported.attachment.title, "raw upload");
  assert.equal(imported.attachment.author, null);
  assert.deepEqual(
    Array.from(await attachmentApi.readAttachmentBytes(imported.attachment.id)),
    [37, 80, 68, 70, 45]
  );

  const updated = await attachmentApi.updateAttachmentMetadata(
    imported.attachment.id,
    "  Real Research Title  ",
    "  Ada Lovelace  "
  );
  assert.equal(updated.title, "Real Research Title");
  assert.equal(updated.author, "Ada Lovelace");
  const list = await attachmentApi.getRecordAttachments("rec-bytes");
  const summary = list.find((item) => item.id === imported.attachment.id);
  assert.equal(summary?.title, "Real Research Title");
  assert.equal(summary?.author, "Ada Lovelace");

  const blanked = await attachmentApi.updateAttachmentMetadata(
    imported.attachment.id,
    "   ",
    "   "
  );
  assert.equal(blanked.title, "raw upload");
  assert.equal(blanked.author, null);

  await assert.rejects(
    attachmentApi.updateAttachmentMetadata(imported.attachment.id, "x".repeat(301), null),
    /300 characters or fewer/
  );
  await assert.rejects(
    attachmentApi.updateAttachmentMetadata(
      imported.attachment.id,
      "Valid",
      "y".repeat(301)
    ),
    /300 characters or fewer/
  );

  const byPath = await attachmentApi.importAttachmentFromPath(
    "C:\\papers\\field_notes.pdf",
    "rec-path"
  );
  assert.equal(byPath.attachment.file_name, "field_notes.pdf");
  assert.equal(byPath.attachment.title, "field notes");
  assert.equal(byPath.associated_record_id, "rec-path");
});

test("10. Raw byte payload normalization accepts IPC shapes and rejects invalid data", () => {
  assert.deepEqual(
    Array.from(attachmentApi.normalizeAttachmentBytes(new Uint8Array([7, 8]))),
    [7, 8]
  );
  assert.deepEqual(
    Array.from(
      attachmentApi.normalizeAttachmentBytes(new Uint8Array([7, 8]).buffer)
    ),
    [7, 8]
  );
  const backing = new Uint8Array([0, 9, 10, 11]).buffer;
  assert.deepEqual(
    Array.from(
      attachmentApi.normalizeAttachmentBytes(new Uint8Array(backing, 1, 2))
    ),
    [9, 10]
  );
  assert.deepEqual(
    Array.from(attachmentApi.normalizeAttachmentBytes([1, 300, -1])),
    [1, 44, 255]
  );
  assert.throws(
    () => attachmentApi.normalizeAttachmentBytes([Number.NaN]),
    /finite numbers/
  );
  assert.throws(
    () => attachmentApi.normalizeAttachmentBytes("not-bytes"),
    /Unsupported/
  );
});
