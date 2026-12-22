import {
  FC,
  DragEvent as ReactDragEvent,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  Check,
  ChevronRight,
  CornerLeftUp,
  Folder,
  FolderMinus,
  FolderPlus,
  Pencil,
  Search,
  Tag,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  addCollectionItems,
  createCollection,
  createCollectionFromSelection,
  deleteCollection,
  moveCollection,
  removeCollectionItems,
  renameCollection,
  restoreCollection,
} from "../attachments/collectionsApi.ts";
import type { CollectionWithSources } from "../attachments/collectionTypes.ts";
import type { KnowledgeRecordSummary } from "../knowledge/types.ts";
import { addAttachmentTag, deleteAttachment, removeAttachmentTag, updateSourceLibraryState } from "../attachments/attachmentsApi.ts";
import { summarizeImportResults, type ImportOutcome } from "../attachments/importFlow.ts";
import {
  attachmentDisplayTitle,
  type LibrarySource,
  type SourceStatus,
} from "../attachments/types.ts";
import type { ShowNotice } from "../core/notices.ts";
import { isTauriEnvironment } from "../focus/tauriWindow.ts";
import { discardReadingState } from "../reader/readingState.ts";
import { DeleteDocumentsDialog, GroupNameDialog } from "./DocumentDialogs.tsx";
import { DocumentMenu, MenuItem } from "./DocumentMenu.tsx";
import { documentTypeLabel, progressText, relativeTime, sourceStatusLabel } from "./documentFormat.ts";
import {
  describeGroupImport,
  importFilesIntoCollection,
  importIntoCollection,
} from "./documentImport.ts";
import {
  buildDocumentTree,
  collectionPath,
  documentsBetween,
  flattenTree,
  groupDropDestination,
  MAX_GROUP_DEPTH,
  normalizeSearchText,
  opensByDefault,
  siblingsOf,
  type DocumentRow,
  type DocumentSortKey,
  type DocumentTreeNode,
} from "./documentTree.ts";
import { getDropTarget, groupAtPoint, setDropTarget, subscribeDropTarget } from "./dropTarget.ts";
import { useDocumentDrag, type DragItem, type DropPlace } from "./useDocumentDrag.ts";
import { useDocumentTreeState } from "./useDocumentTreeState.ts";

export interface DocumentsExplorerProps {
  variant: "panel" | "full";
  sources: LibrarySource[];
  collections: CollectionWithSources[];
  loading: boolean;
  /** The document open in the Reader, if any. */
  activeSourceId: string | null;
  selectedCollectionId: string | null;
  onSelectCollection: (id: string | null) => void;
  onOpenSource: (attachmentId: string) => void;
  onShowNotice: ShowNotice;
  onReload: () => Promise<void>;
  /** Increases each time the search box should take the cursor. */
  focusSearchRequest: number;
  notes?: KnowledgeRecordSummary[];
  onOpenNote?: (id: string) => void;
  treeOnly?: boolean;
  groupsOnly?: boolean;
}

type SourceRow = DocumentRow & { type: "source" };
type GroupRow = DocumentRow & { type: "group" };

type MenuState =
  | { type: "documents"; x: number; y: number; ids: string[]; collectionId: string | null }
  | { type: "notes"; x: number; y: number; ids: string[]; collectionId: string | null }
  | { type: "group"; x: number; y: number; collectionId: string };

type DialogState =
  | { type: "new-group"; parentId: string | null; ids: string[] }
  | { type: "rename-group"; collectionId: string }
  | { type: "delete-documents"; ids: string[] }
  | { type: "add-tag"; ids: string[] };

const SORT_KEY = "dace.documents.sort";
const SORT_OPTIONS: Array<[DocumentSortKey, string]> = [
  ["title", "Title"],
  ["last_opened", "Last opened"],
  ["date_added", "Date added"],
  ["progress", "Progress"],
];

function readSort(): DocumentSortKey {
  try {
    const saved = window.localStorage.getItem(SORT_KEY);
    return SORT_OPTIONS.find(([key]) => key === saved)?.[0] ?? "title";
  } catch {
    return "title";
  }
}

const countLabel = (count: number) => `${count} document${count === 1 ? "" : "s"}`;
const indent = (depth: number) => ({ paddingLeft: 6 + depth * 14 });

export const DocumentsExplorer: FC<DocumentsExplorerProps> = ({
  variant,
  sources,
  collections,
  loading,
  activeSourceId,
  selectedCollectionId,
  onSelectCollection,
  onOpenSource,
  onShowNotice,
  onReload,
  focusSearchRequest,
  notes = [],
  onOpenNote,
  treeOnly = false,
  groupsOnly = false,
}) => {
  const isFull = variant === "full";
  const [query, setQuery] = useState("");
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const deferredQuery = useDeferredValue(query);
  const searching = normalizeSearchText(deferredQuery) !== "";
  const [sortBy, setSortBy] = useState<DocumentSortKey>(readSort);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());
  const [selectedNoteIds, setSelectedNoteIds] = useState<ReadonlySet<string>>(new Set());
  const [anchorKey, setAnchorKey] = useState<string | null>(null);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  // Opening or closing groups while searching must not change what is remembered.
  const [searchOpenState, setSearchOpenState] = useState<Record<string, boolean>>({});
  const { isOpen: isOpenSaved, setOpen: saveOpen } = useDocumentTreeState();
  const searchRef = useRef<HTMLInputElement>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  const dropTarget = useSyncExternalStore(subscribeDropTarget, getDropTarget);

  useEffect(() => setSearchOpenState({}), [deferredQuery]);
  useEffect(() => {
    if (focusSearchRequest > 0) searchRef.current?.focus();
  }, [focusSearchRequest]);
  useEffect(() => {
    const known = new Set(sources.map((source) => source.id));
    setSelectedIds((current) =>
      [...current].every((id) => known.has(id))
        ? current
        : new Set([...current].filter((id) => known.has(id)))
    );
  }, [sources]);

  const isOpen = useCallback(
    (node: DocumentTreeNode) =>
      searching
        ? (searchOpenState[node.id] ?? opensByDefault(node, true))
        : isOpenSaved(node.id, opensByDefault(node, false)),
    [searching, searchOpenState, isOpenSaved]
  );
  const setOpen = (node: DocumentTreeNode, open: boolean) => {
    if (searching) setSearchOpenState((current) => ({ ...current, [node.id]: open }));
    else saveOpen(node.id, open);
  };

  const tagNames = useMemo(() => [...new Set(sources.flatMap((source) => source.tags ?? []))].sort((a, b) => a.localeCompare(b)), [sources]);
  const filteredSources = useMemo(
    () => selectedTag ? sources.filter((source) => source.tags?.includes(selectedTag)) : sources,
    [sources, selectedTag]
  );
  const tree = useMemo(
    () => buildDocumentTree(filteredSources, collections, deferredQuery, new Date(), notes),
    [filteredSources, collections, deferredQuery, notes]
  );
  const rows = useMemo(() => {
    const visibleTree = groupsOnly
      ? tree.filter((node) => node.kind === "collection")
      : sources.length === 0 && collections.length === 0
        ? []
        : tree;
    return flattenTree(visibleTree, filteredSources, isOpen, sortBy, notes);
  }, [tree, groupsOnly, sources.length, collections.length, filteredSources, isOpen, sortBy, notes]);

  const groupLabel = (id: string) => collectionPath(id, collections).join(" › ") || "group";
  const focusRowElement = (key: string) =>
    treeRef.current?.querySelector<HTMLElement>(`[data-docs-row="${CSS.escape(key)}"]`)?.focus();

  /** Runs a change, then reloads; failures are reported and leave the tree as it was. */
  const run = async (failure: string, action: () => Promise<void>) => {
    try {
      await action();
    } catch (error: any) {
      onShowNotice(`${failure}: ${error?.message || error}`, 6000);
    } finally {
      await onReload();
    }
  };

  const addToGroup = (collectionId: string, ids: string[]) =>
    run("Could not add to group", async () => {
      await addCollectionItems({ collection_id: collectionId, attachment_ids: ids });
      setSelectedIds(new Set());
      onShowNotice(`${countLabel(ids.length)} added to ${groupLabel(collectionId)}`);
    });

  const removeFromGroup = (collectionId: string, ids: string[]) =>
    run("Could not remove from group", async () => {
      await removeCollectionItems({ collection_id: collectionId, attachment_ids: ids });
      setSelectedIds(new Set());
      onShowNotice(`${countLabel(ids.length)} removed from ${groupLabel(collectionId)}`);
    });

  const createGroup = (name: string, parentId: string | null, ids: string[]) =>
    run("Could not create group", async () => {
      const created = ids.length
        ? await createCollectionFromSelection({ name, parent_id: parentId, attachment_ids: ids })
        : await createCollection({ name, parent_id: parentId });
      if (parentId) saveOpen(`group:${parentId}`, true);
      saveOpen(`group:${created.id}`, true);
      setSelectedIds(new Set());
      onShowNotice(ids.length ? `${countLabel(ids.length)} added to ${name}` : `Created ${name}`);
    });

  const deleteGroup = (collectionId: string) =>
    run("Could not delete group", async () => {
      const snapshot = await deleteCollection(collectionId);
      if (selectedCollectionId === collectionId) onSelectCollection(null);
      onShowNotice("Deleted", 8000, {
        label: "Undo",
        onClick: () =>
          void run("Could not restore group", async () => {
            await restoreCollection(snapshot);
          }),
      });
    });

  const moveGroup = (collectionId: string, parentId: string | null, position?: number) =>
    run("Could not move group", async () => {
      await moveCollection({ collection_id: collectionId, parent_id: parentId, position });
      if (parentId) saveOpen(`group:${parentId}`, true);
    });

  const setStatus = (ids: string[], status: SourceStatus) =>
    run("Could not change status", async () => {
      for (const id of ids) await updateSourceLibraryState({ attachment_id: id, status });
    });

  const addTag = (ids: string[], name: string) =>
    run("Could not add tag", async () => {
      for (const id of ids) await addAttachmentTag(id, name);
      onShowNotice(`Tag added to ${countLabel(ids.length)}`);
    });

  const removeTag = (ids: string[], name: string) =>
    run("Could not remove tag", async () => {
      for (const id of ids) await removeAttachmentTag(id, name);
      onShowNotice(`Tag removed from ${countLabel(ids.length)}`);
    });

  const deleteDocuments = (ids: string[]) =>
    run("Could not delete", async () => {
      setIsDeleting(true);
      try {
        for (const id of ids) {
          if (!(await deleteAttachment(id))) throw new Error("the document was not found");
          // A queued reading position would fail to save once the row is gone.
          discardReadingState(id);
          window.dispatchEvent(new CustomEvent("dace:attachment-deleted", { detail: id }));
        }
        onShowNotice(`${countLabel(ids.length)} deleted from library`);
      } finally {
        setIsDeleting(false);
        setDialog(null);
      }
    });

  const importInto = (collectionId: string | null, load: () => Promise<ImportOutcome>) =>
    run("Import failed", async () => {
      const outcome = await load();
      const first = summarizeImportResults(outcome.results)?.first?.attachment;
      const message = describeGroupImport(
        outcome,
        collectionId ? groupLabel(collectionId) : undefined
      );
      if (!message) return;
      onShowNotice(
        message,
        7000,
        first && { label: "Open", onClick: () => onOpenSource(first.id) }
      );
    });

  const handleDrop = (item: DragItem, collectionId: string, place: DropPlace) => {
    if (item.kind === "documents" || item.kind === "notes") {
      if (item.kind === "notes") {
        void run("Could not add notes to group", async () => {
          await addCollectionItems({ collection_id: collectionId, attachment_ids: [], note_ids: item.ids });
          setSelectedNoteIds(new Set());
          onShowNotice(`${item.ids.length} notes added to ${groupLabel(collectionId)}`);
        });
      } else void addToGroup(collectionId, item.ids);
      return;
    }
    const destination = groupDropDestination(collections, item.id, collectionId, place);
    if (destination) void moveGroup(item.id, destination.parentId, destination.position);
  };
  const { drag, startDrag } = useDocumentDrag(treeRef, handleDrop);

  const selectDocument = (row: SourceRow, toggle: boolean, range: boolean) => {
    const id = row.source.id;
    if (range && anchorKey) {
      const between = documentsBetween(rows, anchorKey, row.key);
      if (between.length > 0) {
        setSelectedIds((current) => new Set(toggle ? [...current, ...between] : between));
        return;
      }
    }
    setAnchorKey(row.key);
    setSelectedIds((current) => {
      if (!toggle) return new Set([id]);
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };

  const handleDocumentClick = (event: ReactMouseEvent, row: SourceRow) => {
    const toggle = event.ctrlKey || event.metaKey;
    if (toggle || event.shiftKey) {
      selectDocument(row, toggle, event.shiftKey);
      return;
    }
    setAnchorKey(row.key);
    setSelectedIds(new Set());
    onOpenSource(row.source.id);
  };

  const handleNoteClick = (event: ReactMouseEvent, row: Extract<DocumentRow, { type: "note" }>) => {
    const toggle = event.ctrlKey || event.metaKey;
    if (event.shiftKey && anchorKey) {
      const from = rows.findIndex((item) => item.key === anchorKey);
      const to = rows.findIndex((item) => item.key === row.key);
      const ids = rows.slice(Math.min(from, to), Math.max(from, to) + 1)
        .flatMap((item) => item.type === "note" ? [item.note.id] : []);
      if (ids.length) setSelectedNoteIds(new Set(ids));
      return;
    }
    setAnchorKey(row.key);
    if (toggle) setSelectedNoteIds((current) => {
      const next = new Set(current);
      if (!next.delete(row.note.id)) next.add(row.note.id);
      return next;
    });
    else { setSelectedNoteIds(new Set()); onOpenNote?.(row.note.id); }
  };

  const openNoteMenu = (event: ReactMouseEvent, row: Extract<DocumentRow, { type: "note" }>) => {
    event.preventDefault();
    const ids = selectedNoteIds.has(row.note.id) ? [...selectedNoteIds] : [row.note.id];
    setMenu({ type: "notes", ids, collectionId: row.collectionId, x: event.clientX, y: event.clientY });
  };

  /** Dragging or right-clicking inside the selection acts on all of it. */
  const idsFor = (id: string) => (selectedIds.has(id) ? [...selectedIds] : [id]);

  const openRowMenu = (event: ReactMouseEvent, row: DocumentRow) => {
    event.preventDefault();
    const at = { x: event.clientX, y: event.clientY };
    if (row.type === "source") {
      const ids = idsFor(row.source.id);
      if (!selectedIds.has(row.source.id)) selectDocument(row, false, false);
      setMenu({ type: "documents", ...at, ids, collectionId: row.collectionId });
    } else if (row.type === "note") {
      const ids = selectedNoteIds.has(row.note.id) ? [...selectedNoteIds] : [row.note.id];
      setMenu({ type: "notes", ...at, ids, collectionId: row.collectionId });
    } else if (row.type === "group" && row.node.collectionId) {
      setMenu({ type: "group", ...at, collectionId: row.node.collectionId });
    }
  };

  const handleGroupClick = (node: DocumentTreeNode, open: boolean) => {
    if (!node.collectionId) {
      setOpen(node, !open);
    } else if (node.collectionId === selectedCollectionId) {
      onSelectCollection(null);
    } else {
      onSelectCollection(node.collectionId);
      if (!open) setOpen(node, true);
    }
  };

  const handleTreeKeyDown = (event: ReactKeyboardEvent) => {
    if (event.target instanceof HTMLSelectElement) return;
    const key = (event.target as HTMLElement).closest<HTMLElement>("[data-docs-row]")?.dataset
      .docsRow;
    const index = rows.findIndex((row) => row.key === key);
    const row = rows[index];
    if (!row) return;
    const focusRow = (next: DocumentRow | undefined) => {
      if (next) focusRowElement(next.key);
    };
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const next = rows[index + (event.key === "ArrowDown" ? 1 : -1)];
      focusRow(next);
      if (event.shiftKey && next?.type === "source") selectDocument(next, false, true);
    } else if (event.key === "ArrowRight" && row.type === "group") {
      if (row.open) focusRow(rows[index + 1]);
      else setOpen(row.node, true);
    } else if (event.key === "ArrowLeft") {
      if (row.type === "group" && row.open) {
        setOpen(row.node, false);
      } else {
        focusRow(
          rows
            .slice(0, index)
            .reverse()
            .find((item) => item.type === "group" && item.depth < row.depth)
        );
      }
    } else if (event.key === "Enter") {
      if (row.type === "source") onOpenSource(row.source.id);
      else if (row.type === "note") onOpenNote?.(row.note.id);
      else if (row.type === "group") setOpen(row.node, !row.open);
    } else if (event.key === " ") {
      if (row.type === "source") selectDocument(row, true, false);
      else if (row.type === "note") setSelectedNoteIds((current) => new Set([...current, row.note.id]));
      else if (row.type === "group") handleGroupClick(row.node, row.open);
    } else if (event.key === "F2" && row.type === "group" && row.node.collectionId) {
      setDialog({ type: "rename-group", collectionId: row.node.collectionId });
    } else if (event.key === "Escape" && (selectedIds.size > 0 || selectedNoteIds.size > 0)) {
      setSelectedIds(new Set());
      setSelectedNoteIds(new Set());
    } else {
      return;
    }
    event.preventDefault();
  };

  const handleSearchKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key === "Escape" && query) {
      event.preventDefault();
      setQuery("");
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "Enter") return;
    const first = rows.find((row): row is SourceRow => row.type === "source");
    const firstItem = first ?? rows.find((row): row is Extract<DocumentRow, { type: "note" }> => row.type === "note");
    if (!firstItem) return;
    event.preventDefault();
    if (event.key === "Enter" && searching) {
      if (firstItem.type === "source") onOpenSource(firstItem.source.id);
      else onOpenNote?.(firstItem.note.id);
    } else focusRowElement(firstItem.key);
  };

  // The desktop app reports dropped files to the shell with real paths; this
  // is the browser preview's equivalent.
  const acceptsFiles = (event: ReactDragEvent) =>
    !isTauriEnvironment() && event.dataTransfer.types.includes("Files");
  const handleFileDragOver = (event: ReactDragEvent) => {
    if (!acceptsFiles(event)) return;
    event.preventDefault();
    setDropTarget(groupAtPoint(event.clientX, event.clientY));
  };
  const handleFileDrop = (event: ReactDragEvent) => {
    if (!acceptsFiles(event)) return;
    event.preventDefault();
    const files = Array.from(event.dataTransfer.files);
    const target = groupAtPoint(event.clientX, event.clientY) ?? selectedCollectionId;
    setDropTarget(null);
    void importInto(target, () => importFilesIntoCollection(files, target));
  };

  const tabStop = rows.some((row) => row.key === focusedKey) ? focusedKey : rows[0]?.key;

  const renderGroupRow = (row: GroupRow) => {
    const { node, open } = row;
    const id = node.collectionId;
    const isSelected = id !== null && id === selectedCollectionId;
    const isTarget = id !== null && dropTarget === id;
    const place = drag?.item.kind === "group" ? drag.place : "into";
    const isEmpty = node.children.length === 0 && node.sourceIds.length === 0 && node.noteIds.length === 0;
    return (
      <div
        key={row.key}
        className={`docs-row docs-group is-${node.kind} ${isSelected ? "is-selected" : ""} ${
          isTarget ? `is-drop-${place}` : ""
        }`}
        style={indent(row.depth)}
        role="treeitem"
        aria-level={row.depth + 1}
        aria-expanded={open}
        aria-selected={isSelected}
        aria-label={`${node.name}, ${countLabel(node.count)}`}
        tabIndex={row.key === tabStop ? 0 : -1}
        data-docs-row={row.key}
        data-docs-group={id ?? undefined}
        data-docs-group-row={id ?? undefined}
        onFocus={() => setFocusedKey(row.key)}
        onClick={() => handleGroupClick(node, open)}
        onContextMenu={(event) => openRowMenu(event, row)}
        onPointerDown={(event) => {
          if (id) startDrag(event, { kind: "group", id }, node.name);
        }}
      >
        <button
          type="button"
          className={`docs-chevron ${open ? "is-open" : ""}`}
          tabIndex={-1}
          aria-label={`${open ? "Close" : "Open"} ${node.name}`}
          style={isEmpty ? { visibility: "hidden" } : undefined}
          onClick={(event) => {
            event.stopPropagation();
            setOpen(node, !open);
          }}
        >
          <ChevronRight size={13} strokeWidth={1.8} aria-hidden="true" />
        </button>
        <span className="docs-name">{node.name}</span>
        <span className="docs-count">{node.count}</span>
      </div>
    );
  };

  const renderDocumentRow = (row: SourceRow) => {
    const { source } = row;
    const title = attachmentDisplayTitle(source);
    const detail = source.file_exists ? source.author : "File missing";
    const isSelected = selectedIds.has(source.id);
    const isActive = source.id === activeSourceId;
    return (
      <div
        key={row.key}
        className={`docs-row docs-document ${isSelected ? "is-selected" : ""} ${
          isActive ? "is-active" : ""
        } ${source.file_exists ? "" : "is-missing"}`}
        role="treeitem"
        aria-level={row.depth + 1}
        aria-selected={isSelected}
        aria-current={isActive || undefined}
        tabIndex={row.key === tabStop ? 0 : -1}
        title={source.file_name}
        data-docs-row={row.key}
        data-docs-group={row.collectionId ?? undefined}
        onFocus={() => setFocusedKey(row.key)}
        onClick={(event) => handleDocumentClick(event, row)}
        onContextMenu={(event) => openRowMenu(event, row)}
        onPointerDown={(event) => {
          const ids = idsFor(source.id);
          const label = ids.length > 1 ? countLabel(ids.length) : title;
          startDrag(event, { kind: "documents", ids }, label);
        }}
      >
        <span className="docs-name" style={indent(row.depth + 1)}>
          {title}
          {detail && <span className="docs-detail">{detail}</span>}
          {source.tags?.length ? <span className="docs-tags" aria-label={`Tags: ${source.tags.join(", ")}`}>
            {source.tags.map((tag) => <span className="docs-tag" key={tag}>{tag}</span>)}
          </span> : null}
        </span>
        <span className="docs-type">{documentTypeLabel(source)}</span>
        {isFull && (
          <>
            <select
              className="docs-status"
              value={source.status}
              aria-label={`Status of ${title}`}
              onClick={(event) => event.stopPropagation()}
              onPointerDown={(event) => event.stopPropagation()}
              onChange={(event) =>
                void setStatus([source.id], event.target.value as SourceStatus)
              }
            >
              {(["to_read", "reading", "done"] as const).map((status) => (
                <option key={status} value={status}>
                  {sourceStatusLabel(status)}
                </option>
              ))}
            </select>
            <span className="docs-cell">{progressText(source)}</span>
            <span className="docs-cell">{relativeTime(source.last_opened_at)}</span>
            <span className="docs-cell is-number">{source.highlight_count}</span>
          </>
        )}
      </div>
    );
  };

  const renderNoteRow = (row: Extract<DocumentRow, { type: "note" }>) => {
    const selected = selectedNoteIds.has(row.note.id);
    return (
      <div key={row.key} className={`docs-row docs-note ${selected ? "is-selected" : ""}`}
        role="treeitem" aria-level={row.depth + 1} aria-selected={selected}
        tabIndex={row.key === tabStop ? 0 : -1} data-docs-row={row.key}
        data-docs-group={row.collectionId ?? undefined}
        onFocus={() => setFocusedKey(row.key)} onClick={(event) => handleNoteClick(event, row)}
        onContextMenu={(event) => openNoteMenu(event, row)}
        onPointerDown={(event) => {
          const ids = selectedNoteIds.has(row.note.id) ? [...selectedNoteIds] : [row.note.id];
          startDrag(event, { kind: "notes", ids }, `${ids.length} notes`);
        }}>
        <span className="docs-name" style={indent(row.depth + 1)}>{row.note.title.trim() || "Untitled note"}</span>
      </div>
    );
  };

  const choose = (action: () => void) => () => {
    setMenu(null);
    action();
  };

  const renderDocumentsMenu = (state: MenuState & { type: "documents" }) => {
    const { ids, collectionId } = state;
    const allDone = ids.every(
      (id) => sources.find((source) => source.id === id)?.status === "done"
    );
    return (
      <DocumentMenu
        key={`${state.x}:${state.y}`}
        x={state.x}
        y={state.y}
        label="Document actions"
        onClose={() => setMenu(null)}
      >
        {ids.length === 1 ? (
          <MenuItem icon={<BookOpen size={13} />} onSelect={choose(() => onOpenSource(ids[0]))}>
            Open in Reader
          </MenuItem>
        ) : (
          <div className="docs-menu-title">{countLabel(ids.length)}</div>
        )}
        <MenuItem
          icon={<Check size={13} />}
          onSelect={choose(() => void setStatus(ids, allDone ? "reading" : "done"))}
        >
          {allDone ? "Mark as reading" : "Mark as done"}
        </MenuItem>
        <div className="docs-menu-divider" role="separator" />
        <MenuItem
          icon={<Tag size={13} />}
          onSelect={choose(() => setDialog({ type: "add-tag", ids }))}
        >
          Add tag…
        </MenuItem>
        {[...new Set(ids.flatMap((id) => sources.find((source) => source.id === id)?.tags ?? []))].map((tag) => (
          <MenuItem key={`remove-${tag}`} icon={<X size={13} />} onSelect={choose(() => void removeTag(ids, tag))}>
            Remove “{tag}”
          </MenuItem>
        ))}
        <div className="docs-menu-divider" role="separator" />
        <div className="docs-menu-title">Add to group</div>
        <div className="docs-menu-groups">
          {collections.length === 0 && <div className="docs-menu-empty">No groups yet</div>}
          {collections.map((collection) => (
            <MenuItem
              key={collection.id}
              icon={<Folder size={13} />}
              onSelect={choose(() => void addToGroup(collection.id, ids))}
            >
              {groupLabel(collection.id)}
            </MenuItem>
          ))}
        </div>
        <MenuItem
          icon={<FolderPlus size={13} />}
          onSelect={choose(() => setDialog({ type: "new-group", parentId: null, ids }))}
        >
          New group from selection…
        </MenuItem>
        {collectionId && (
          <MenuItem
            icon={<FolderMinus size={13} />}
            onSelect={choose(() => void removeFromGroup(collectionId, ids))}
          >
            Remove from this group
          </MenuItem>
        )}
        <div className="docs-menu-divider" role="separator" />
        <MenuItem
          icon={<Trash2 size={13} />}
          danger
          onSelect={choose(() => setDialog({ type: "delete-documents", ids }))}
        >
          Delete from library…
        </MenuItem>
      </DocumentMenu>
    );
  };

  const renderNotesMenu = (state: MenuState & { type: "notes" }) => (
    <DocumentMenu key={`${state.x}:${state.y}`} x={state.x} y={state.y} label="Note group actions" onClose={() => setMenu(null)}>
      {state.ids.length === 1 && <MenuItem icon={<BookOpen size={13} />} onSelect={choose(() => onOpenNote?.(state.ids[0]))}>Open note</MenuItem>}
      <div className="docs-menu-title">Add {state.ids.length} note{state.ids.length === 1 ? "" : "s"} to group</div>
      {collections.map((collection) => <MenuItem key={collection.id} icon={<Folder size={13} />} onSelect={choose(() => void run("Could not add notes to group", async () => {
        await addCollectionItems({ collection_id: collection.id, attachment_ids: [], note_ids: state.ids });
        setSelectedNoteIds(new Set());
      }))}>{groupLabel(collection.id)}</MenuItem>)}
      {state.collectionId && <MenuItem icon={<FolderMinus size={13} />} onSelect={choose(() => void run("Could not remove notes from group", async () => {
        await removeCollectionItems({ collection_id: state.collectionId!, attachment_ids: [], note_ids: state.ids });
        setSelectedNoteIds(new Set());
      }))}>Remove from this group</MenuItem>}
    </DocumentMenu>
  );

  const renderGroupMenu = (state: MenuState & { type: "group" }) => {
    const group = collections.find((collection) => collection.id === state.collectionId);
    if (!group) return null;
    const parentId = group.parent_id ?? null;
    const parent = collections.find((collection) => collection.id === parentId);
    const siblings = siblingsOf(collections, parentId);
    const index = siblings.findIndex((item) => item.id === group.id);
    return (
      <DocumentMenu
        key={`${state.x}:${state.y}`}
        x={state.x}
        y={state.y}
        label={`${group.name} actions`}
        onClose={() => setMenu(null)}
      >
        <MenuItem
          icon={<Upload size={13} />}
          onSelect={choose(
            () => void importInto(group.id, () => importIntoCollection(group.id))
          )}
        >
          Import into this group…
        </MenuItem>
        <MenuItem
          icon={<FolderPlus size={13} />}
          disabled={collectionPath(group.id, collections).length >= MAX_GROUP_DEPTH}
          onSelect={choose(() => setDialog({ type: "new-group", parentId: group.id, ids: [] }))}
        >
          New group inside…
        </MenuItem>
        <MenuItem
          icon={<Pencil size={13} />}
          onSelect={choose(() => setDialog({ type: "rename-group", collectionId: group.id }))}
        >
          Rename…
        </MenuItem>
        <div className="docs-menu-divider" role="separator" />
        <MenuItem
          icon={<ArrowUp size={13} />}
          disabled={index <= 0}
          onSelect={choose(() => void moveGroup(group.id, parentId, index - 1))}
        >
          Move up
        </MenuItem>
        <MenuItem
          icon={<ArrowDown size={13} />}
          disabled={index >= siblings.length - 1}
          onSelect={choose(() => void moveGroup(group.id, parentId, index + 1))}
        >
          Move down
        </MenuItem>
        {parent && (
          <MenuItem
            icon={<CornerLeftUp size={13} />}
            onSelect={choose(() => void moveGroup(group.id, parent.parent_id ?? null))}
          >
            Move out of {parent.name}
          </MenuItem>
        )}
        <div className="docs-menu-divider" role="separator" />
        <MenuItem
          icon={<Trash2 size={13} />}
          danger
          onSelect={choose(() => void deleteGroup(group.id))}
        >
          Delete group
        </MenuItem>
      </DocumentMenu>
    );
  };

  const newGroupLabel = selectedIds.size + selectedNoteIds.size > 0 ? "New group from selection" : "New group";

  return (
    <div className={`docs-explorer is-${variant}`}>
      {!treeOnly && <div className="docs-toolbar">
        <label className="docs-search">
          <Search size={13} strokeWidth={1.8} aria-hidden="true" />
          <input
            ref={searchRef}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={handleSearchKeyDown}
            placeholder={variant === "panel" ? "Search documents" : "Search documents, tags and groups"}
            aria-label="Search documents, tags and groups"
          />
        </label>
        {tagNames.length > 0 && <label className="docs-tag-filter">
          Filter by tag
          <select aria-label="Filter documents by tag" value={selectedTag ?? ""} onChange={(event) => setSelectedTag(event.target.value || null)}>
            <option value="">All tags</option>
            {tagNames.map((tag) => <option key={tag} value={tag}>{tag}</option>)}
          </select>
        </label>}
        {isFull && (
          <label className="docs-sort">
            Sort by
            <select
              value={sortBy}
              onChange={(event) => {
                const next = event.target.value as DocumentSortKey;
                setSortBy(next);
                try {
                  window.localStorage.setItem(SORT_KEY, next);
                } catch {
                  // Storage unavailable: the order just isn't remembered.
                }
              }}
            >
              {SORT_OPTIONS.map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        )}
        <button
          type="button"
          className="docs-icon-btn"
          onClick={() =>
            void importInto(selectedCollectionId, () => importIntoCollection(selectedCollectionId))
          }
          title="Import documents (Ctrl+O)"
          aria-label="Import documents"
        >
          <Upload size={14} strokeWidth={1.8} aria-hidden="true" />
          {isFull && <span>Import</span>}
        </button>
        <button
          type="button"
          className="docs-icon-btn"
          onClick={() => setDialog({ type: "new-group", parentId: null, ids: [...selectedIds] })}
          title={newGroupLabel}
          aria-label={newGroupLabel}
        >
          <FolderPlus size={14} strokeWidth={1.8} aria-hidden="true" />
          {isFull && <span>New group</span>}
        </button>
      </div>}

      {isFull && !treeOnly && (
        <div className="docs-columns" aria-hidden="true">
          <span>Title</span>
          <span>Type</span>
          <span>Status</span>
          <span>Progress</span>
          <span>Last opened</span>
          <span className="is-number">Highlights</span>
        </div>
      )}

      <div
        ref={treeRef}
        className="docs-tree"
        role="tree"
        aria-label={groupsOnly ? "Groups" : "Documents and groups"}
        aria-multiselectable="true"
        onKeyDown={handleTreeKeyDown}
        onDragOver={handleFileDragOver}
        onDragLeave={() => setDropTarget(null)}
        onDrop={handleFileDrop}
      >
        {loading ? (
          <p className="docs-empty">Loading documents…</p>
        ) : rows.length === 0 ? (
          <p className="docs-empty">
            {searching
              ? `Nothing matches “${query.trim()}”.`
              : selectedTag
                ? `No documents tagged “${selectedTag}”.`
                : groupsOnly
                  ? "No groups yet."
                  : "No documents yet. Import some, or drop files here."}
          </p>
        ) : (
          rows.map((row) => row.type === "group" ? renderGroupRow(row)
            : row.type === "source" ? renderDocumentRow(row)
            : row.type === "note" ? renderNoteRow(row)
            : <div key={row.key} className="docs-section" style={indent(row.depth)} role="presentation">{row.label}</div>)
        )}
      </div>

      {!treeOnly && (selectedIds.size > 0 || selectedNoteIds.size > 0 || selectedCollectionId) && !drag && (
        <div className="docs-footer" role="status">
          <span>
            {selectedIds.size > 0
              ? `${selectedIds.size} selected. Drag onto a group, or right-click.`
              : `Imports go to ${groupLabel(selectedCollectionId!)}`}
          </span>
          <button
            type="button"
            className="docs-icon-btn"
            aria-label="Clear selection"
            title="Clear selection"
            onClick={() =>
              selectedIds.size > 0 ? setSelectedIds(new Set()) : onSelectCollection(null)
            }
          >
            <X size={12} strokeWidth={1.8} aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Groups can be far down a long list, so bring them all to the drag. */}
      {drag?.item.kind === "documents" && collections.length > 0 && (
        <div className="docs-drop-tray" aria-hidden="true">
          <div className="docs-menu-title">Drop on a group</div>
          {collections.map((collection) => (
            <div
              key={collection.id}
              className={`docs-tray-item ${dropTarget === collection.id ? "is-drop-into" : ""}`}
              data-docs-group={collection.id}
            >
              <Folder size={13} strokeWidth={1.8} />
              {groupLabel(collection.id)}
            </div>
          ))}
        </div>
      )}
      {drag && (
        <div
          className="docs-drag-ghost"
          style={{ left: drag.x + 12, top: drag.y + 10 }}
          aria-hidden="true"
        >
          {drag.label}
        </div>
      )}

      {menu?.type === "documents" && renderDocumentsMenu(menu)}
      {menu?.type === "notes" && renderNotesMenu(menu)}
      {menu?.type === "group" && renderGroupMenu(menu)}

      {dialog?.type === "new-group" && (
        <GroupNameDialog
          title={
            dialog.ids.length
              ? `New group with ${countLabel(dialog.ids.length)}`
              : dialog.parentId
                ? `New group in ${groupLabel(dialog.parentId)}`
                : "New group"
          }
          submitLabel="Create"
          onCancel={() => setDialog(null)}
          onSubmit={(name) => {
            setDialog(null);
            void createGroup(name, dialog.parentId, dialog.ids);
          }}
        />
      )}
      {dialog?.type === "rename-group" && (
        <GroupNameDialog
          title="Rename group"
          initialName={
            collections.find((collection) => collection.id === dialog.collectionId)?.name
          }
          submitLabel="Rename"
          onCancel={() => setDialog(null)}
          onSubmit={(name) => {
            setDialog(null);
            void run("Could not rename group", async () => {
              await renameCollection({ collection_id: dialog.collectionId, name });
            });
          }}
        />
      )}
      {dialog?.type === "add-tag" && (
        <GroupNameDialog
          title="Add tag"
          submitLabel="Add tag"
          inputLabel="Document tag"
          placeholder="exam"
          onCancel={() => setDialog(null)}
          onSubmit={(name) => {
            setDialog(null);
            void addTag(dialog.ids, name);
          }}
        />
      )}
      {dialog?.type === "delete-documents" && (
        <DeleteDocumentsDialog
          count={dialog.ids.length}
          title={attachmentDisplayTitle(
            sources.find((source) => source.id === dialog.ids[0]) ?? { title: "", file_name: "" }
          )}
          busy={isDeleting}
          onCancel={() => setDialog(null)}
          onConfirm={() => void deleteDocuments(dialog.ids)}
        />
      )}
    </div>
  );
};
