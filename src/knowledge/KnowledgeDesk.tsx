import { FC, useState, useEffect, useCallback, useMemo, useRef } from "react";
import { Network } from "lucide-react";
import { KnowledgeRecord, KnowledgeRecordSummary, MentionedInItem, TagItem } from "./types";
import * as api from "./knowledgeApi";
import { pickAndImportAttachments } from "../attachments/attachmentsApi";
import { listLibrarySources } from "../attachments/attachmentsApi.ts";
import { addCollectionItems, listCollections } from "../attachments/collectionsApi.ts";
import type { CollectionWithSources } from "../attachments/collectionTypes.ts";
import type { LibrarySource } from "../attachments/types.ts";
import { DocumentsExplorer } from "../documents/DocumentsExplorer.tsx";
import { summarizeImportResults } from "../attachments/importFlow";
import { RecordEditor, RecordEditorHandle } from "./RecordEditor";
import { RecordListPanel } from "./RecordListPanel";
import {
  KnowledgeContextPanel,
  extractDeskOutline,
  DeskOutlineItem,
  DESK_PANEL_VIEWS,
  type DeskPanelView,
} from "./KnowledgeContextPanel";
import { useFocusSpace } from "../focus/FocusSpaceContext";
import { useDismissable } from "../core/useDismissable";
import { useSettings } from "../settings/SettingsContext";
import type { KnowledgeDeskIntent } from "../core/appIntents.ts";
import type { SaveParticipantRegistry } from "../core/saveRegistry.ts";
import type { ShowNotice } from "../core/notices.ts";

const LIBRARY_OPEN_KEY = "dace.desk.libraryOpen";

const countWords = (text: string): number => {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
};

interface KnowledgeDeskProps {
  onShowNotice: ShowNotice;
  initialRecordId?: string | null;
  intent?: KnowledgeDeskIntent | null;
  onConsumeIntent?: (intentId: string) => void;
  saveRegistry: SaveParticipantRegistry;
  onOpenInReader?: (attachmentId: string, pageNumber: number) => void;
  onOpenGraphView?: (recordId: string) => void;
  onRecordDeleted?: (recordId: string) => void;
}

export const KnowledgeDesk: FC<KnowledgeDeskProps> = ({
  onShowNotice,
  initialRecordId,
  intent,
  onConsumeIntent,
  saveRegistry,
  onOpenInReader,
  onOpenGraphView,
  onRecordDeleted,
}) => {
  const [records, setRecords] = useState<KnowledgeRecordSummary[]>([]);
  const [allRecords, setAllRecords] = useState<KnowledgeRecordSummary[]>([]);
  const [activeRecord, setActiveRecord] = useState<KnowledgeRecord | null>(null);
  const [mentionedIn, setMentionedIn] = useState<MentionedInItem[]>([]);
  const [tags, setTags] = useState<TagItem[]>([]);
  const [collections, setCollections] = useState<CollectionWithSources[]>([]);
  const [sources, setSources] = useState<LibrarySource[]>([]);
  const [selectedCollectionId, setSelectedCollectionId] = useState<string | null>(null);
  const [isLoadingGroups, setIsLoadingGroups] = useState(true);
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  // The library docks beside the page (like a card library) and remembers
  // whether it was open; it never floats over the text.
  const [isListOpen, setIsListOpen] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    const stored = window.localStorage.getItem(LIBRARY_OPEN_KEY);
    if (stored !== null) return stored === "1";
    return window.innerWidth >= 1280;
  });
  const [searchFocusToken, setSearchFocusToken] = useState<number>(0);
  const [panelView, setPanelView] = useState<DeskPanelView | null>(() => {
    if (typeof window !== "undefined" && window.location.hash.includes("context=open")) {
      return "links";
    }
    return null;
  });
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState<boolean>(false);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const { settings } = useSettings();

  // Navigation History Stack for Relationship Back-Tracking
  const [navigationHistory, setNavigationHistory] = useState<string[]>([]);
  const [outline, setOutline] = useState<DeskOutlineItem[]>([]);

  useEffect(() => {
    window.localStorage.setItem(LIBRARY_OPEN_KEY, isListOpen ? "1" : "0");
  }, [isListOpen]);

  const [liveWordCount, setLiveWordCount] = useState<number>(0);
  const editorRef = useRef<RecordEditorHandle>(null);
  const outlineSignatureRef = useRef<string>("");
  const isSwitchingRef = useRef<boolean>(false);
  const pendingSwitchTargetRef = useRef<string | null>(null);
  const deleteDialogRef = useRef<HTMLDivElement>(null);
  const handledIntentIdsRef = useRef<Set<string>>(new Set());
  const [justCreatedId, setJustCreatedId] = useState<string | null>(null);
  // `initialRecordId` asks once to open a record (from Home, the Reader or the
  // Graph). The shell keeps passing it while the desk stays open, so it must
  // be acted on only when it changes: otherwise every click in the Library
  // was undone and the desk jumped back to that record.
  const openedInitialIdRef = useRef<string | null>(null);

  // The shell owns app close; this surface only reports its save state.
  useEffect(() => {
    const unregister = saveRegistry.register({
      isDirty: () => editorRef.current?.isDirty() ?? false,
      isSaving: () => editorRef.current?.isSaving() ?? false,
      flush: async () => (await editorRef.current?.flushSave()) ?? true,
    });
    return unregister;
  }, [saveRegistry]);

  useDismissable(
    deleteConfirmId !== null,
    () => setDeleteConfirmId(null),
    deleteDialogRef,
    { group: "desk-dialog", autoFocus: true }
  );
  const { isFocusSpace } = useFocusSpace();

  // The Outline view is derived only from headings that actually exist in the
  // active record; a signature guard avoids re-rendering on every keystroke.
  const handleContentSnapshot = useCallback((content: string) => {
    setLiveWordCount(countWords(content));
    const items = extractDeskOutline(content);
    const signature = JSON.stringify(items);
    if (signature !== outlineSignatureRef.current) {
      outlineSignatureRef.current = signature;
      setOutline(items);
    }
  }, []);

  useEffect(() => {
    if (activeRecord) {
      handleContentSnapshot(activeRecord.content);
    } else {
      outlineSignatureRef.current = "";
      setOutline([]);
    }
  }, [activeRecord?.id, activeRecord?.content, handleContentSnapshot]);

  useEffect(() => {
    let current = true;
    if (!activeRecord) {
      setMentionedIn([]);
      return;
    }
    void api.listMentionedIn(activeRecord.id)
      .then((items) => { if (current) setMentionedIn(items); })
      .catch((error) => console.error("[KnowledgeDesk] Failed to load note mentions:", error));
    return () => { current = false; };
  }, [activeRecord?.id, activeRecord?.updated_at]);

  // Load tag list from SQLite
  const refreshTags = useCallback(async () => {
    try {
      const tagList = await api.listTags();
      setTags(tagList);
    } catch (err) {
      console.error("[KnowledgeDesk] Failed to load tags:", err);
    }
  }, []);

  const refreshDocumentGroups = useCallback(async () => {
    setIsLoadingGroups(true);
    try {
      const [nextCollections, nextSources] = await Promise.all([listCollections(), listLibrarySources()]);
      setCollections(nextCollections);
      setSources(nextSources);
    } catch (err) {
      console.error("[KnowledgeDesk] Failed to load document groups:", err);
      onShowNotice("Could not load groups");
    } finally {
      setIsLoadingGroups(false);
    }
  }, [onShowNotice]);

  // Load records list from SQLite
  const loadRecords = useCallback(
    async (tagFilter: string | null = null) => {
      setIsLoading(true);
      try {
        const list = await api.listRecords(tagFilter || undefined);
        setRecords(list);
        if (!tagFilter) setAllRecords(list);
        return list;
      } catch (err) {
        console.error("[KnowledgeDesk] Failed to load records from SQLite:", err);
        onShowNotice("Error reading from database");
        return [];
      } finally {
        setIsLoading(false);
      }
    },
    [onShowNotice]
  );

  // Initial load on mount
  useEffect(() => {
    let isMounted = true;

    async function init() {
      const list = await loadRecords(null);
      await refreshTags();
      await refreshDocumentGroups();

      if (isMounted) {
        const deepLink =
          initialRecordId && openedInitialIdRef.current !== initialRecordId ? initialRecordId : null;
        if (deepLink) openedInitialIdRef.current = deepLink;
        const targetId = deepLink || (list.length > 0 ? list[0].id : null);
        if (targetId) {
          const full = await api.getRecord(targetId);
          if (full && isMounted) {
            // A record created or opened while this initial load was in
            // flight (e.g. "New record" from Home) must win; only fill an
            // empty desk. A new deep link still selects its target.
            setActiveRecord((current) => (current && !deepLink ? current : full));
          }
        }
      }
    }

    init();
    return () => {
      isMounted = false;
    };
  }, [loadRecords, refreshTags, refreshDocumentGroups, initialRecordId]);

  // Save active record with explicit recordId decoupling
  const handleSaveRecord = useCallback(
    async (
      recordId: string,
      title: string,
      content: string,
      newTags: string[]
    ): Promise<KnowledgeRecord> => {
      const oldTitle = activeRecord?.id === recordId
        ? activeRecord.title.trim()
        : allRecords.find((record) => record.id === recordId)?.title.trim() || "";
      let updateWikiTitles = false;
      if (oldTitle && oldTitle.toLocaleLowerCase() !== title.trim().toLocaleLowerCase()) {
        const count = await api.countNoteTitleLinks(oldTitle);
        if (count > 0) {
          updateWikiTitles = window.confirm(
            `Update ${count} [[${oldTitle}]] link${count === 1 ? "" : "s"} to [[${title.trim()}]]?`
          );
        }
      }
      const updated = await api.updateRecord({
        id: recordId,
        title,
        content,
        tags: newTags,
      });
      if (updateWikiTitles) {
        try {
          await api.renameNoteTitleLinks(oldTitle, title.trim());
        } catch (error) {
          console.error("[KnowledgeDesk] Could not update renamed note links:", error);
          onShowNotice("The note was renamed, but some links could not be updated");
        }
      }

      // Only update activeRecord state if the saved record is still the one on screen
      setActiveRecord((current) => (current && current.id === recordId ? updated : current));

      // Refresh summaries list in background without disturbing active editing
      const summaries = await api.listRecords(selectedTag || undefined);
      setRecords(summaries);
      setAllRecords((current) => {
        const next = current.filter((item) => item.id !== updated.id);
        return [{ id: updated.id, title: updated.title, preview: updated.content.slice(0, 140), created_at: updated.created_at, updated_at: updated.updated_at, tags: updated.tags, kind: updated.kind, source_id: updated.source_id }, ...next];
      });
      await refreshTags();
      void api.listMentionedIn(recordId).then(setMentionedIn).catch(() => {});

      return updated;
    },
    [activeRecord, allRecords, onShowNotice, refreshTags, selectedTag]
  );

  const handleSaveAliases = useCallback(async (aliases: string[]) => {
    if (!activeRecord) return;
    try {
      const saved = await api.updateRecordAliases(activeRecord.id, aliases);
      setActiveRecord((current) => current?.id === activeRecord.id ? { ...current, aliases: saved } : current);
      setAllRecords((current) => current.map((record) => record.id === activeRecord.id ? { ...record, aliases: saved } : record));
      onShowNotice("Note aliases saved");
    } catch (error) {
      onShowNotice(`Could not save note aliases: ${error instanceof Error ? error.message : error}`);
      throw error;
    }
  }, [activeRecord, onShowNotice]);

  // Select a record to edit with strict switching protection
  const handleSelectRecord = useCallback(
    async (id: string) => {
      if (activeRecord?.id === id) return;

      pendingSwitchTargetRef.current = id;
      if (isSwitchingRef.current) {
        return;
      }

      isSwitchingRef.current = true;

      try {
        while (pendingSwitchTargetRef.current !== null) {
          const nextId = pendingSwitchTargetRef.current;
          pendingSwitchTargetRef.current = null;

          // 1. Flush any pending changes on the current record
          if (editorRef.current && (editorRef.current.isDirty() || editorRef.current.isSaving())) {
            const ok = await editorRef.current.flushSave();
            if (!ok) {
              onShowNotice("Could not save changes to active note. Switch cancelled to prevent data loss.");
              pendingSwitchTargetRef.current = null;
              break;
            }
          }

          // 2. Fetch the target record
          const rec = await api.getRecord(nextId);
          if (rec) {
            setActiveRecord(rec);
          } else {
            onShowNotice("Note not found.");
          }
        }
      } catch (err) {
        console.error("[KnowledgeDesk] Error switching record:", err);
        onShowNotice("Failed to switch notes.");
      } finally {
        isSwitchingRef.current = false;
      }
    },
    [activeRecord?.id, onShowNotice]
  );

  // Open a record requested from elsewhere, once per request. Clicks in the
  // Library afterwards must not be pulled back to it.
  useEffect(() => {
    if (!initialRecordId) {
      openedInitialIdRef.current = null;
      return;
    }
    if (openedInitialIdRef.current === initialRecordId) return;
    openedInitialIdRef.current = initialRecordId;
    void handleSelectRecord(initialRecordId);
  }, [initialRecordId, handleSelectRecord]);

  // Navigate to a connected concept, preserving history
  const handleNavigateToRecord = useCallback(
    async (targetId: string) => {
      if (activeRecord && activeRecord.id !== targetId) {
        setNavigationHistory((prev) => [...prev, activeRecord.id]);
      }
      await handleSelectRecord(targetId);
    },
    [activeRecord, handleSelectRecord]
  );

  // Return to previous concept in history stack
  const handleNavigateBack = useCallback(async () => {
    if (navigationHistory.length === 0) return;
    const prevHistory = [...navigationHistory];
    const prevId = prevHistory.pop()!;
    setNavigationHistory(prevHistory);
    await handleSelectRecord(prevId);
  }, [navigationHistory, handleSelectRecord]);

  const handleCreateWikiNote = useCallback(async (title: string) => {
    try {
      const created = await api.createRecord({ title, content: "" });
      await loadRecords(selectedTag);
      await refreshTags();
      await handleNavigateToRecord(created.id);
      onShowNotice(`Created note “${created.title}”`);
    } catch (error) {
      console.error("[KnowledgeDesk] Could not create linked note:", error);
      onShowNotice("Could not create the linked note");
    }
  }, [handleNavigateToRecord, loadRecords, onShowNotice, refreshTags, selectedTag]);

  const previousRecordId =
    navigationHistory.length > 0 ? navigationHistory[navigationHistory.length - 1] : null;
  const previousRecordTitle = previousRecordId
    ? records.find((r) => r.id === previousRecordId)?.title || "Previous Concept"
    : null;

  // Create a brand new record after flushing any active dirty record
  const handleCreateNewRecord = useCallback(async () => {
    if (isSwitchingRef.current) return;
    isSwitchingRef.current = true;

    try {
      if (editorRef.current && (editorRef.current.isDirty() || editorRef.current.isSaving())) {
        const ok = await editorRef.current.flushSave();
        if (!ok) {
          onShowNotice("Could not save changes to active note. Creation cancelled to prevent data loss.");
          return;
        }
      }

      const created = await api.createRecord({
        title: "",
        content: "",
        tags: selectedTag ? [selectedTag] : [],
      });
      const createdSummary = { id: created.id, title: created.title, preview: created.content.slice(0, 140), created_at: created.created_at, updated_at: created.updated_at, tags: created.tags, kind: created.kind, source_id: created.source_id };
      setAllRecords((current) => [createdSummary, ...current.filter((item) => item.id !== created.id)]);
      setJustCreatedId(created.id);
      setActiveRecord(created);
      if (selectedCollectionId) {
        try {
          await addCollectionItems({ collection_id: selectedCollectionId, attachment_ids: [], note_ids: [created.id] });
          await refreshDocumentGroups();
        } catch (err) {
          console.error("[KnowledgeDesk] Note created but could not join its group:", err);
          onShowNotice("Note created, but could not add it to the selected group");
        }
      }
      await loadRecords(selectedTag);
      await refreshTags();
      onShowNotice("Created new note");
    } catch (err) {
      console.error("[KnowledgeDesk] Failed to create record:", err);
      onShowNotice("Error creating note in database");
    } finally {
      isSwitchingRef.current = false;
    }
  }, [loadRecords, onShowNotice, refreshTags, refreshDocumentGroups, selectedCollectionId, selectedTag]);

  // Delete active record after confirmation. Flush first so an in-flight
  // autosave cannot land after the row is gone, and always clear any stale
  // deep-link target that would otherwise reselect the deleted record.
  const handleConfirmDelete = async () => {
    if (!deleteConfirmId || isDeleting) return;
    const deletedId = deleteConfirmId;
    setIsDeleting(true);

    const clearDeletedSelection = async () => {
      setDeleteConfirmId(null);
      setNavigationHistory((prev) => prev.filter((id) => id !== deletedId));
      setAllRecords((current) => current.filter((record) => record.id !== deletedId));
      if (pendingSwitchTargetRef.current === deletedId) pendingSwitchTargetRef.current = null;
      onRecordDeleted?.(deletedId);

      const list = await loadRecords(selectedTag);
      await refreshTags();
      await refreshDocumentGroups();
      if (activeRecord?.id === deletedId) {
        const next = list.length > 0 ? await api.getRecord(list[0].id) : null;
        setActiveRecord(next);
      }
    };

    try {
      if (editorRef.current?.getRecordId() === deletedId) {
        const flushed = await editorRef.current.flushSave();
        if (!flushed) {
          onShowNotice("Could not save changes to the note. Delete cancelled.");
          return;
        }
      }

      const success = await api.deleteRecord(deletedId);
      if (!success) {
        onShowNotice("Note could not be deleted — it may already be gone. Refreshing library.");
        await clearDeletedSelection();
        return;
      }

      window.dispatchEvent(new CustomEvent("dace:record-deleted", { detail: deletedId }));
      onShowNotice("Note deleted");
      await clearDeletedSelection();
    } catch (err) {
      console.error("[KnowledgeDesk] Failed to delete record:", err);
      onShowNotice("Error deleting note from library");
    } finally {
      setIsDeleting(false);
    }
  };

  // Search records in SQLite
  const handleSearch = useCallback(
    async (query: string) => {
      try {
        const results = await api.searchRecords(query);
        setRecords(results);
      } catch (err) {
        console.error("[KnowledgeDesk] Search error:", err);
      }
    },
    []
  );

  // Filter by tag
  const handleSelectTag = (tag: string | null) => {
    setSelectedTag(tag);
    loadRecords(tag);
  };

  // Shell-owned intents from the command palette, shortcuts, and top bar.
  useEffect(() => {
    if (!intent || handledIntentIdsRef.current.has(intent.id)) return;
    handledIntentIdsRef.current.add(intent.id);
    onConsumeIntent?.(intent.id);

    if (intent.type === "new-record") {
      handleCreateNewRecord();
      return;
    }

    if (intent.type === "search-records") {
      setIsListOpen(true);
      setSearchFocusToken((token) => token + 1);
      return;
    }

    if (intent.type === "save-active") {
      void (async () => {
        const saved = await editorRef.current?.flushSave();
        if (saved === false) onShowNotice("Save failed — see the save status in the editor");
      })();
      return;
    }

    void (async () => {
      try {
        const results = await pickAndImportAttachments(activeRecord?.id);
        const summary = summarizeImportResults(results);
        if (!summary?.first) return;
        const first = summary.first.attachment;
        onShowNotice(
          summary.message,
          7000,
          onOpenInReader
            ? { label: "Open", onClick: () => onOpenInReader(first.id, 1) }
            : undefined
        );
        if (settings.documents.openImportedDocuments) {
          onOpenInReader?.(first.id, 1);
        }
      } catch (err: any) {
        onShowNotice(`Import failed: ${err?.message || err}`);
      }
    })();
  }, [
    intent,
    onConsumeIntent,
    handleCreateNewRecord,
    activeRecord?.id,
    onShowNotice,
    settings.documents.openImportedDocuments,
    onOpenInReader,
  ]);

  const visibleRecords = useMemo(() => {
    if (!selectedCollectionId) return records;
    const groupIds = new Set([selectedCollectionId]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const group of collections) {
        if (group.parent_id && groupIds.has(group.parent_id) && !groupIds.has(group.id)) {
          groupIds.add(group.id);
          changed = true;
        }
      }
    }
    const ids = new Set(collections.filter((group) => groupIds.has(group.id)).flatMap((group) => group.note_ids ?? []));
    return records.filter((record) => ids.has(record.id));
  }, [records, selectedCollectionId, collections]);

  return (
    <div className={`knowledge-desk-root kd-root ${isListOpen && !isFocusSpace ? "has-library" : ""}`}>
      {/* 1. Record Navigation Drawer / Panel */}
      <RecordListPanel
        isOpen={isListOpen && !isFocusSpace}
        onClose={() => setIsListOpen(false)}
        records={visibleRecords}
        activeRecordId={activeRecord?.id || null}
        onSelectRecord={handleSelectRecord}
        onCreateNewRecord={handleCreateNewRecord}
        onSearch={handleSearch}
        tags={tags}
        selectedTag={selectedTag}
        onSelectTag={handleSelectTag}
        isLoading={isLoading}
        searchFocusToken={searchFocusToken}
        onDeleteRecord={(id) => setDeleteConfirmId(id)}
        isFiltered={selectedCollectionId !== null}
        groupTree={
          collections.length > 0 ? (
            <DocumentsExplorer
              variant="panel"
              sources={sources}
              collections={collections}
              notes={allRecords}
              loading={isLoadingGroups}
              activeSourceId={null}
              selectedCollectionId={selectedCollectionId}
              onSelectCollection={setSelectedCollectionId}
              onOpenSource={(id) => onOpenInReader?.(id, 1)}
              onOpenNote={handleSelectRecord}
              onShowNotice={onShowNotice}
              onReload={refreshDocumentGroups}
              focusSearchRequest={0}
              treeOnly
              groupsOnly
            />
          ) : undefined
        }
      />

      {/* 2. Main Writing / Record Area */}
      <div className="knowledge-main-area">
        {activeRecord ? (
          <div className="desk-workspace">
            <RecordEditor
              ref={editorRef}
              key={activeRecord.id}
              record={activeRecord}
              autoFocusTitle={justCreatedId === activeRecord.id}
              onSaveRecord={handleSaveRecord}
              onDeleteRecord={(id) => setDeleteConfirmId(id)}
              isFocusSpace={isFocusSpace}
              onToggleRecordList={() => setIsListOpen((prev) => !prev)}
              isListOpen={isListOpen}
              onContentChange={handleContentSnapshot}
              canNavigateBack={navigationHistory.length > 0}
              onNavigateBack={handleNavigateBack}
              previousRecordTitle={previousRecordTitle}
              wikiNotes={allRecords.filter((record) => record.id !== activeRecord.id)}
              onOpenWikiNote={handleNavigateToRecord}
              onCreateWikiNote={handleCreateWikiNote}
              mentionedIn={mentionedIn}
              trailingControls={(
                <>
                  {DESK_PANEL_VIEWS.map(({ id, label, icon: Icon }) => (
                    <button
                      key={id}
                      type="button"
                      className={`kd-icon ${panelView === id ? "is-active" : ""}`}
                      onClick={() => setPanelView((current) => (current === id ? null : id))}
                      aria-pressed={panelView === id}
                      title={panelView === id ? `Hide ${label.toLowerCase()}` : label}
                      aria-label={label}
                    >
                      <Icon size={15} strokeWidth={1.6} aria-hidden="true" />
                    </button>
                  ))}
                  <button
                    type="button"
                    className="kd-icon"
                    onClick={() => onOpenGraphView?.(activeRecord.id)}
                    title="Open Connections centered on this note"
                    aria-label="Open Connections centered on this note"
                  >
                    <Network size={15} strokeWidth={1.6} aria-hidden="true" />
                  </button>
                </>
              )}
            />
            <KnowledgeContextPanel
              record={activeRecord}
              outline={outline}
              mentionedIn={mentionedIn}
              isFocusSpace={isFocusSpace}
              onNavigateToRecord={handleNavigateToRecord}
              onShowNotice={onShowNotice}
              onSaveAliases={handleSaveAliases}
              onOpenExcerptInReader={onOpenInReader}
              onJumpToLine={(line) => editorRef.current?.jumpToLine(line)}
              view={panelView}
              wordCount={liveWordCount}
              onClose={() => setPanelView(null)}
            />
          </div>
        ) : (
          <div className="kd-empty">
            <h2 className="kd-empty-title">Nothing open</h2>
          <p className="kd-empty-sub">Pick a note from the library or start a new page.</p>
            <div className="kd-empty-actions">
              <button type="button" className="kd-text-btn is-primary" onClick={handleCreateNewRecord}>
                New note <kbd>Ctrl N</kbd>
              </button>
              {records.length > 0 && !isListOpen && (
                <button type="button" className="kd-text-btn" onClick={() => setIsListOpen(true)}>
                  Show note list
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 3. Delete Confirmation Modal */}
      {deleteConfirmId && (
        <div
          className="overlay-backdrop"
          role="dialog"
          aria-modal="true"
            aria-label="Confirm Note Deletion"
        >
          <div ref={deleteDialogRef} className="delete-confirm-dialog">
            <h3 className="confirm-title">Delete this note?</h3>
            <p className="confirm-message">
              “{records.find((r) => r.id === deleteConfirmId)?.title.trim() ||
                (activeRecord?.id === deleteConfirmId ? activeRecord.title.trim() : "") ||
                "Untitled note"}” will be permanently deleted from your library. This cannot be undone.
            </p>
            <div className="confirm-actions">
              <button
                type="button"
                className="desk-btn"
                onClick={() => setDeleteConfirmId(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="desk-btn danger-solid"
                onClick={handleConfirmDelete}
                disabled={isDeleting}
              >
                {isDeleting ? "Deleting…" : "Confirm Delete"}
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
};
