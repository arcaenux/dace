import { getViewerType, type LibrarySource } from "../attachments/types.ts";
import type { CollectionWithSources } from "../attachments/collectionTypes.ts";
import type { KnowledgeRecordSummary } from "../knowledge/types.ts";

export const MAX_GROUP_DEPTH = 3;
const RECENT_DAYS = 14;

export type DocumentSortKey = "title" | "last_opened" | "date_added" | "progress";

/** Groups worked out from the documents themselves; never stored. */
export type AutomaticGroupId =
  | "auto-continue"
  | "auto-recent"
  | "auto-ungrouped"
  | "auto-type"
  | "auto-pdf"
  | "auto-slides"
  | "auto-word"
  | "auto-text"
  | "auto-done";

export interface DocumentTreeNode {
  /** Stable row id, also used to remember the open/closed state. */
  id: string;
  name: string;
  kind: "automatic" | "collection";
  /** Database id for a stored group, null for an automatic one. */
  collectionId: string | null;
  sourceIds: string[];
  noteIds: string[];
  children: DocumentTreeNode[];
  /** Documents here and in subgroups, each counted once. */
  count: number;
  depth: number;
  /** True when the search text matches this group's own name. */
  nameMatches: boolean;
}

export type DocumentRow =
  | { key: string; type: "group"; node: DocumentTreeNode; open: boolean; depth: number }
  | {
      key: string;
      type: "source";
      source: LibrarySource;
      collectionId: string | null;
      depth: number;
    }
  | { key: string; type: "note"; note: KnowledgeRecordSummary; collectionId: string | null; depth: number }
  | { key: string; type: "section"; label: "Documents" | "Notes"; depth: number };

/** Case- and accent-insensitive search key. */
export function normalizeSearchText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLocaleLowerCase()
    .trim();
}

/** Every word of the query must appear, in any order. */
export function matchesText(text: string, query: string): boolean {
  const haystack = normalizeSearchText(text);
  return normalizeSearchText(query)
    .split(/\s+/)
    .every((word) => haystack.includes(word));
}

export function matchesDocument(source: LibrarySource, query: string): boolean {
  return matchesText(`${source.title} ${source.author ?? ""} ${source.file_name} ${(source.tags ?? []).join(" ")}`, query);
}

/** Group names from the top level down, e.g. `["Novels", "African"]`. */
export function collectionPath(
  collectionId: string,
  collections: CollectionWithSources[]
): string[] {
  const byId = new Map(collections.map((collection) => [collection.id, collection]));
  const parts: string[] = [];
  const seen = new Set<string>();
  let cursor = byId.get(collectionId);
  while (cursor && !seen.has(cursor.id)) {
    seen.add(cursor.id);
    parts.unshift(cursor.name);
    cursor = cursor.parent_id ? byId.get(cursor.parent_id) : undefined;
  }
  return parts;
}

/** One label per group the document belongs to, e.g. `Novels › African`. */
export function collectionPathsForSource(
  collections: CollectionWithSources[],
  sourceId: string
): string[] {
  return collections
    .filter((collection) => collection.source_ids.includes(sourceId))
    .map((collection) => collectionPath(collection.id, collections).join(" › "));
}

export function siblingsOf(
  collections: CollectionWithSources[],
  parentId: string | null
): CollectionWithSources[] {
  return collections
    .filter((collection) => (collection.parent_id ?? null) === parentId)
    .sort((a, b) => a.sort_order - b.sort_order);
}

function documentType(source: LibrarySource): AutomaticGroupId | null {
  switch (getViewerType(source.mime_type, source.file_name)) {
    case "pdf":
      return "auto-pdf";
    case "slides":
      return "auto-slides";
    case "word":
      return "auto-word";
    case "text":
    case "markdown":
      return "auto-text";
    default:
      return null;
  }
}

/**
 * The one tree behind the documents panel and the Library: automatic groups
 * first, then the stored groups. Search keeps matching documents inside their
 * groups; a group whose own name matches keeps everything in it.
 */
export function buildDocumentTree(
  sources: LibrarySource[],
  collections: CollectionWithSources[],
  query = "",
  now: Date = new Date(),
  notes: KnowledgeRecordSummary[] = []
): DocumentTreeNode[] {
  const searching = normalizeSearchText(query) !== "";
  const known = new Set(sources.map((source) => source.id));
  const matching = new Set(
    searching
      ? sources.filter((source) => matchesDocument(source, query)).map((source) => source.id)
      : known
  );
  const knownNotes = new Set(notes.map((note) => note.id));
  const matchingNotes = new Set(searching
    ? notes.filter((note) => matchesText(`${note.title} ${note.preview}`, query)).map((note) => note.id)
    : knownNotes);

  const makeNode = (
    id: string,
    name: string,
    collectionId: string | null,
    ids: string[],
    depth: number,
    inheritedMatch: boolean,
    buildChildren: (keepAll: boolean) => DocumentTreeNode[]
  ): DocumentTreeNode => {
    const nameMatches = searching && matchesText(name, query);
    const keepAll = inheritedMatch || nameMatches;
    const sourceIds = ids.filter((sourceId) => known.has(sourceId) && (keepAll || matching.has(sourceId)));
    const collectionNotes = collectionId ? collections.find((item) => item.id === collectionId)?.note_ids ?? [] : [];
    const noteIds = collectionNotes.filter((id) => knownNotes.has(id) && (keepAll || matchingNotes.has(id)));
    const children = buildChildren(keepAll).filter(
      (child) => !searching || child.count > 0 || child.nameMatches
    );
    const all = new Set(sourceIds);
    noteIds.forEach((id) => all.add(`note:${id}`));
    const collect = (node: DocumentTreeNode) => {
      node.sourceIds.forEach((sourceId) => all.add(sourceId));
      node.noteIds.forEach((noteId) => all.add(`note:${noteId}`));
      node.children.forEach(collect);
    };
    children.forEach(collect);
    return {
      id,
      name,
      kind: collectionId ? "collection" : "automatic",
      collectionId,
      sourceIds,
      noteIds,
      children,
      count: all.size,
      depth,
      nameMatches,
    };
  };

  const pick = (test: (source: LibrarySource) => boolean) =>
    sources.filter(test).map((source) => source.id);
  const automatic = (
    id: AutomaticGroupId,
    name: string,
    test: (source: LibrarySource) => boolean,
    depth = 0,
    inherited = false
  ) => makeNode(id, name, null, pick(test), depth, inherited, () => []);

  const grouped = new Set(collections.flatMap((collection) => collection.source_ids));
  const recentSince = now.getTime() - RECENT_DAYS * 24 * 60 * 60 * 1000;

  const automaticNodes = [
    automatic(
      "auto-continue",
      "Continue reading",
      (source) => source.status === "reading" || (source.status !== "done" && Boolean(source.last_page))
    ),
    automatic("auto-recent", "Recently added", (source) => Date.parse(source.created_at) >= recentSince),
    automatic("auto-ungrouped", "Not in any group", (source) => !grouped.has(source.id)),
    makeNode("auto-type", "By type", null, [], 0, false, (keepAll) =>
      (
        [
          ["auto-pdf", "PDFs"],
          ["auto-slides", "Slides"],
          ["auto-word", "Word"],
          ["auto-text", "Text"],
        ] as const
      ).map(([id, name]) => automatic(id, name, (source) => documentType(source) === id, 1, keepAll))
    ),
    automatic("auto-done", "Done", (source) => source.status === "done"),
  ];

  const ids = new Set(collections.map((collection) => collection.id));
  // A group whose parent is missing still shows, at the top level.
  const reachable = collections.map((collection) =>
    collection.parent_id && !ids.has(collection.parent_id)
      ? { ...collection, parent_id: null }
      : collection
  );
  const groupNodes = (parentId: string | null, depth: number, keepAll: boolean): DocumentTreeNode[] =>
    siblingsOf(reachable, parentId).map((collection) =>
      makeNode(
        `group:${collection.id}`,
        collection.name,
        collection.id,
        collection.source_ids,
        depth,
        keepAll,
        (childKeepAll) =>
          depth + 1 < MAX_GROUP_DEPTH ? groupNodes(collection.id, depth + 1, childKeepAll) : []
      )
    );

  return [...automaticNodes, ...groupNodes(null, 0, false)].filter(
    (node) => !searching || node.count > 0 || node.nameMatches
  );
}

/**
 * Whether a group starts open. While searching, stored groups and "Not in any
 * group" together hold every match exactly where it lives, so those open and
 * the other automatic groups stay shut instead of repeating the same results.
 */
export function opensByDefault(node: DocumentTreeNode, searching: boolean): boolean {
  if (searching) {
    return node.kind === "collection" || node.id === "auto-ungrouped" || node.nameMatches;
  }
  return node.id === "auto-continue" || node.id === "auto-ungrouped";
}

export function sortDocuments(sources: LibrarySource[], sortBy: DocumentSortKey): LibrarySource[] {
  const byTitle = (a: LibrarySource, b: LibrarySource) =>
    a.title.localeCompare(b.title, undefined, { sensitivity: "base", numeric: true });
  const progress = (source: LibrarySource) =>
    source.status === "done" ? 100 : source.progress_percent ?? -1;
  return [...sources].sort((a, b) => {
    let order = 0;
    if (sortBy === "last_opened") {
      order = (b.last_opened_at ?? "").localeCompare(a.last_opened_at ?? "");
    } else if (sortBy === "date_added") {
      order = b.created_at.localeCompare(a.created_at);
    } else if (sortBy === "progress") {
      order = progress(b) - progress(a);
    }
    return order || byTitle(a, b);
  });
}

/** The rows on screen, top to bottom. Selection ranges use this same order. */
export function flattenTree(
  tree: DocumentTreeNode[],
  sources: LibrarySource[],
  isOpen: (node: DocumentTreeNode) => boolean,
  sortBy: DocumentSortKey,
  notes: KnowledgeRecordSummary[] = []
): DocumentRow[] {
  const byId = new Map(sources.map((source) => [source.id, source]));
  const notesById = new Map(notes.map((note) => [note.id, note]));
  const rows: DocumentRow[] = [];
  const walk = (node: DocumentTreeNode) => {
    const open = isOpen(node);
    rows.push({ key: node.id, type: "group", node, open, depth: node.depth });
    if (!open) return;
    node.children.forEach(walk);
    const nodeSort: DocumentSortKey =
      node.id === "auto-continue" ? "last_opened" : node.id === "auto-recent" ? "date_added" : sortBy;
    const documents = node.sourceIds
      .map((id) => byId.get(id))
      .filter((source): source is LibrarySource => Boolean(source));
    if (node.noteIds.length) rows.push({ key: `${node.id}/section-documents`, type: "section", label: "Documents", depth: node.depth + 1 });
    sortDocuments(documents, nodeSort).forEach((source) =>
      rows.push({
        key: `${node.id}/${source.id}`,
        type: "source",
        source,
        collectionId: node.collectionId,
        depth: node.depth + 1,
      })
    );
    if (node.noteIds.length) {
      rows.push({ key: `${node.id}/section-notes`, type: "section", label: "Notes", depth: node.depth + 1 });
      node.noteIds.map((id) => notesById.get(id)).filter((note): note is KnowledgeRecordSummary => Boolean(note))
        .sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base", numeric: true }))
        .forEach((note) => rows.push({ key: `${node.id}/note:${note.id}`, type: "note", note, collectionId: node.collectionId, depth: node.depth + 1 }));
    }
  };
  tree.forEach(walk);
  return rows;
}

/** Documents between two rows, inclusive, each once. */
export function documentsBetween(rows: DocumentRow[], fromKey: string, toKey: string): string[] {
  const from = rows.findIndex((row) => row.key === fromKey);
  const to = rows.findIndex((row) => row.key === toKey);
  if (from < 0 || to < 0) return [];
  const ids = rows
    .slice(Math.min(from, to), Math.max(from, to) + 1)
    .flatMap((row) => (row.type === "source" ? [row.source.id] : []));
  return [...new Set(ids)];
}

/** Where a group lands when dropped before, after or into another one. */
export function groupDropDestination(
  collections: CollectionWithSources[],
  draggedId: string,
  targetId: string,
  place: "before" | "after" | "into"
): { parentId: string | null; position?: number } | null {
  if (draggedId === targetId) return null;
  const target = collections.find((collection) => collection.id === targetId);
  if (!target) return null;
  if (place === "into") return { parentId: target.id };
  const parentId = target.parent_id ?? null;
  const siblings = siblingsOf(collections, parentId).filter((item) => item.id !== draggedId);
  const index = siblings.findIndex((item) => item.id === targetId);
  return { parentId, position: place === "before" ? index : index + 1 };
}
