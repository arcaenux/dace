import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { CollectionWithSources } from "../src/attachments/collectionTypes.ts";
import type { LibrarySource } from "../src/attachments/types.ts";
import * as collectionsApi from "../src/attachments/collectionsApi.ts";
import { addAttachmentTag, importAttachmentFromBytes, listAttachmentTags, listLibrarySources, removeAttachmentTag, updateSourceLibraryState } from "../src/attachments/attachmentsApi.ts";
import { buildCommandList, type CommandContext } from "../src/core/commandRegistry.ts";
import { isAppShortcutInTerminal } from "../src/core/keyRules.ts";
import { compactProgress, progressText } from "../src/documents/documentFormat.ts";
import { importFilesIntoCollection } from "../src/documents/documentImport.ts";
import {
  buildDocumentTree,
  collectionPathsForSource,
  documentsBetween,
  flattenTree,
  groupDropDestination,
  matchesText,
  matchesDocument,
  opensByDefault,
  type DocumentTreeNode,
} from "../src/documents/documentTree.ts";
import { ACTIVITY_NAMES, isWorkspaceActivity } from "../src/workspace/workspaceNavigation.ts";

const read = (path: string) => readFileSync(path, "utf8");
const NOW = new Date("2026-12-18T12:00:00Z");

function doc(id: string, extra: Partial<LibrarySource> = {}): LibrarySource {
  return {
    id,
    file_name: `${id}.pdf`,
    title: id,
    author: null,
    mime_type: extra.file_name ? "" : "application/pdf",
    file_size: 1,
    sha256_hash: id,
    created_at: "2026-01-01T00:00:00Z",
    record_count: 0,
    file_exists: true,
    status: "to_read",
    page_count: null,
    last_opened_at: null,
    last_page: null,
    progress_percent: null,
    highlight_count: 0,
    ...extra,
  };
}

function group(id: string, name: string, source_ids: string[], extra: Partial<CollectionWithSources> = {}): CollectionWithSources {
  return { id, name, parent_id: null, sort_order: 0, created_at: "", source_ids, source_count: source_ids.length, ...extra };
}

const sources = [
  doc("tfa", { title: "Things Fall Apart", author: "Chinua Achebe", status: "reading", last_opened_at: "2026-12-10T00:00:00Z" }),
  doc("cafe", { title: "Café Society", file_name: "cafe.docx", created_at: "2026-12-10T00:00:00Z" }),
  doc("slides", { title: "Week 1", file_name: "lecture.pptx" }),
  doc("notes", { title: "Notes", file_name: "notes.md", status: "done" }),
  doc("loose", { title: "Loose paper" }),
];
const collections = [
  group("novels", "Novels", ["tfa"], { sort_order: 1 }),
  group("african", "African", ["tfa"], { parent_id: "novels" }),
  group("course", "Course", ["slides", "notes"], { sort_order: 0 }),
];
const find = (nodes: DocumentTreeNode[], id: string): DocumentTreeNode | undefined =>
  nodes.flatMap((node) => [node, ...node.children, ...node.children.flatMap((child) => child.children)]).find((node) => node.id === id);

test("1. Library, Quick Open and the documents panel are discoverable", () => {
  assert.equal(isWorkspaceActivity("library"), true);
  assert.equal(ACTIVITY_NAMES.library, "Library");
  let toggled = 0;
  const noop = async () => {};
  const context: CommandContext = {
    activeActivity: "library",
    setActiveActivity: () => {},
    requestIntent: () => {},
    onToggleDocuments: () => (toggled += 1),
    isFocusSpace: false,
    enterFocusSpace: noop,
    exitFocusSpace: noop,
    toggleFocusSpace: noop,
    openOverlay: () => {},
    closeOverlay: () => {},
    setNotice: () => {},
  };
  const commands = buildCommandList(context);
  assert.equal(commands.find((item) => item.id === "nav:quick-open")?.shortcut, "Ctrl+P");
  const toggle = commands.find((item) => item.id === "documents:toggle-panel");
  assert.equal(toggle?.shortcut, "Ctrl+Shift+E");
  void toggle?.execute();
  assert.equal(toggled, 1);
  const key = { key: "E", code: "KeyE", ctrlKey: true, metaKey: false, shiftKey: true, altKey: false };
  assert.equal(isAppShortcutInTerminal(key), true);
  assert.match(read("src/workspace/WorkspaceRail.tsx"), /id: "library", label: "Library"/);
  assert.match(read("src/workspace/WorkspaceTopBar.tsx"), /Documents panel \(Ctrl\+Shift\+E\)/);
});

test("2. Automatic groups are worked out from the documents", () => {
  const tree = buildDocumentTree(sources, collections, "", NOW);
  assert.deepEqual(
    tree.map((node) => node.name),
    ["Continue reading", "Recently added", "Not in any group", "By type", "Done", "Course", "Novels"]
  );
  assert.deepEqual(find(tree, "auto-continue")?.sourceIds, ["tfa"]);
  assert.deepEqual(find(tree, "auto-recent")?.sourceIds, ["cafe"]);
  assert.deepEqual(find(tree, "auto-ungrouped")?.sourceIds, ["cafe", "loose"]);
  assert.deepEqual(find(tree, "auto-done")?.sourceIds, ["notes"]);
  assert.deepEqual(find(tree, "auto-type")?.children.map((node) => [node.name, node.count]), [
    ["PDFs", 2], ["Slides", 1], ["Word", 1], ["Text", 1],
  ]);
});

test("3. Groups nest, and count each document once", () => {
  const tree = buildDocumentTree(sources, collections, "", NOW);
  const novels = find(tree, "group:novels");
  assert.equal(novels?.count, 1, "tfa is in Novels and in African, but is one document");
  assert.equal(novels?.children[0].name, "African");
  assert.deepEqual(collectionPathsForSource(collections, "tfa"), ["Novels", "Novels › African"]);
  const orphan = buildDocumentTree(sources, [group("x", "Lost", [], { parent_id: "gone" })], "", NOW);
  assert.ok(find(orphan, "group:x"), "a group whose parent is missing must still show");
});

test("4. Search ignores case and accents and keeps documents in their groups", () => {
  assert.ok(matchesText("Café Society", "CAFE"));
  assert.ok(matchesText("cafe", "café"));
  assert.ok(matchesText("Things Fall Apart Chinua Achebe", "achebe things"));
  assert.ok(!matchesText("Things Fall Apart", "thx"));

  const byAuthor = buildDocumentTree(sources, collections, "ach", NOW);
  assert.deepEqual(find(byAuthor, "group:novels")?.sourceIds, ["tfa"]);
  assert.deepEqual(find(byAuthor, "group:african")?.sourceIds, ["tfa"]);
  assert.equal(find(byAuthor, "group:course"), undefined, "groups without a match are hidden");

  const byFile = buildDocumentTree(sources, collections, "lecture", NOW);
  assert.deepEqual(find(byFile, "group:course")?.sourceIds, ["slides"]);

  const byGroup = buildDocumentTree(sources, collections, "course", NOW);
  assert.deepEqual(find(byGroup, "group:course")?.sourceIds, ["slides", "notes"], "a matching group keeps everything");
});

test("document tags are searchable and mixed groups expose labelled document and note sections", () => {
  const tagged = doc("exam-doc", { title: "Practice paper", tags: ["exam"] });
  assert.equal(matchesDocument(tagged, "EXAM"), true);
  const note = { id: "note-1", title: "Revision note", preview: "", created_at: "", updated_at: "", tags: [] };
  const groupWithBoth = group("study", "Study", [tagged.id], { note_ids: [note.id] });
  const tree = buildDocumentTree([tagged], [groupWithBoth], "", NOW, [note]);
  const rows = flattenTree(tree, [tagged], (node) => node.id === "group:study", "title", [note]);
  assert.deepEqual(rows.filter((row) => row.type === "section").map((row) => row.label), ["Documents", "Notes"]);
  assert.equal(rows.some((row) => row.type === "note" && row.note.id === note.id), true);
});

test("5. Every search result is visible without opening anything", () => {
  for (const query of ["thi", "caf", "loo", "wee"]) {
    const tree = buildDocumentTree(sources, collections, query, NOW);
    const rows = flattenTree(tree, sources, (node) => opensByDefault(node, true), "title");
    assert.ok(rows.some((row) => row.type === "source"), query);
  }
});

test("6. Shift-selection follows the rows on screen", () => {
  const many = ["10", "9", "1"].map((id) => doc(id, { title: `Book ${id}` }));
  const rows = flattenTree(buildDocumentTree(many, [], "", NOW), many, (node) => node.id === "auto-ungrouped", "title");
  const documents = rows.filter((row) => row.type === "source");
  assert.deepEqual(documents.map((row) => row.source.title), ["Book 1", "Book 9", "Book 10"]);
  assert.deepEqual(documentsBetween(rows, "auto-ungrouped/10", "auto-ungrouped/1"), ["1", "9", "10"]);
  assert.deepEqual(documentsBetween(rows, "gone", "auto-ungrouped/1"), []);
});

test("7. Dropping a group before, after or into another gives the right place", () => {
  const list = ["a", "b", "c"].map((id, sort_order) => group(id, id, [], { sort_order }));
  assert.deepEqual(groupDropDestination(list, "c", "a", "before"), { parentId: null, position: 0 });
  assert.deepEqual(groupDropDestination(list, "a", "b", "after"), { parentId: null, position: 1 });
  assert.deepEqual(groupDropDestination(list, "a", "b", "into"), { parentId: "b" });
  assert.equal(groupDropDestination(list, "a", "a", "into"), null);
});

test("8. Importing into a group adds the files; delete and Undo keep documents", async () => {
  const novels = await collectionsApi.createCollection({ name: " Novels " });
  const inner = await collectionsApi.createCollection({ name: "Inner", parent_id: novels.id });
  const file = (name: string) => ({ name, arrayBuffer: async () => new ArrayBuffer(1) });
  await importFilesIntoCollection([file("one.md"), file("two.md")], novels.id);
  const stored = async (id: string) => (await collectionsApi.listCollections()).find((item) => item.id === id);
  assert.equal((await stored(novels.id))?.source_count, 2);

  const snapshot = await collectionsApi.deleteCollection(novels.id);
  assert.equal((await listLibrarySources()).length, 2, "documents are never removed");
  assert.equal((await stored(inner.id))?.parent_id, null);
  await collectionsApi.restoreCollection(snapshot);
  assert.equal((await stored(novels.id))?.source_count, 2);
  assert.equal((await stored(inner.id))?.parent_id, novels.id);
});

test("9. Opening a finished document keeps it Done", async () => {
  const { attachment } = await importAttachmentFromBytes("done.md", new Uint8Array(1));
  const status = async () => (await listLibrarySources()).find((item) => item.id === attachment.id)?.status;
  await updateSourceLibraryState({ attachment_id: attachment.id, status: "done" });
  await updateSourceLibraryState({ attachment_id: attachment.id, status: "reading", keep_done: true });
  assert.equal(await status(), "done");
  await updateSourceLibraryState({ attachment_id: attachment.id, status: "reading" });
  assert.equal(await status(), "reading");
});

test("document tags persist in the library list and note memberships survive group Undo", async () => {
  const { attachment } = await importAttachmentFromBytes("tagged.pdf", new Uint8Array([1]));
  assert.deepEqual(await addAttachmentTag(attachment.id, "exam"), ["exam"]);
  assert.deepEqual(await listAttachmentTags(attachment.id), ["exam"]);
  assert.deepEqual((await listLibrarySources()).find((item) => item.id === attachment.id)?.tags, ["exam"]);
  assert.deepEqual(await removeAttachmentTag(attachment.id, "exam"), []);

  const collection = await collectionsApi.createCollection({ name: "Revision" });
  await collectionsApi.addCollectionItems({ collection_id: collection.id, attachment_ids: [], note_ids: ["note-a", "note-b"] });
  const before = (await collectionsApi.listCollections()).find((item) => item.id === collection.id);
  assert.deepEqual(before?.note_ids, ["note-a", "note-b"]);
  const snapshot = await collectionsApi.deleteCollection(collection.id);
  assert.deepEqual(snapshot.note_ids, ["note-a", "note-b"]);
  await collectionsApi.restoreCollection(snapshot);
  assert.deepEqual((await collectionsApi.listCollections()).find((item) => item.id === collection.id)?.note_ids, ["note-a", "note-b"]);
});

test("10. Progress shows pages only for documents that have them", () => {
  assert.equal(progressText(doc("a", { last_page: 50, page_count: 200 })), "p. 50 / 200 · 25%");
  assert.equal(progressText(doc("a", { last_page: 1, status: "reading" })), "Reading");
  assert.equal(progressText(doc("a")), "Not started");
  assert.equal(compactProgress(doc("a", { last_page: 5, page_count: 9, status: "done" })), "Done");
});

test("11. The Library and the panel are one component, and nothing uses HTML5 dragging", () => {
  assert.match(read("src/library/LibraryView.tsx"), /<DocumentsExplorer variant="full"/);
  assert.match(read("src/documents/DocumentsPanel.tsx"), /<DocumentsExplorer variant="panel"/);
  // Tauri intercepts HTML5 drag and drop on Windows, so draggable rows would
  // work in the browser preview and silently fail in the app.
  assert.doesNotMatch(read("src/documents/DocumentsExplorer.tsx"), /\bdraggable\b|onDragStart/);
  assert.doesNotMatch(read("src/reader/ReaderToolbar.tsx"), /No document|listbox/);
  assert.match(read("src/documents/DocumentsExplorer.tsx"), /onShowNotice\("Deleted", 8000, \{\s*label: "Undo"/);
});

test("12. Documents open at the saved place, and each request is applied once", () => {
  const shell = read("src/workspace/WorkspaceShell.tsx");
  assert.doesNotMatch(shell, /pageNumber: 1\b/);
  const reader = read("src/reader/ResearchReaderView.tsx");
  assert.match(reader, /handledTargetRef\.current !== openRequestId/);
  assert.match(reader, /keep_done: true/);
});
