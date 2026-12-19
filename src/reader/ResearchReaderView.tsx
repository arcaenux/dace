import { ArrowLeft } from "lucide-react";
import { FC, Suspense, lazy, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import {
  attachmentDisplayTitle,
  AttachmentSummary,
  getViewerType,
  isOfficeViewer,
  isTextViewer,
} from "../attachments/types.ts";
import * as attApi from "../attachments/attachmentsApi.ts";
import { summarizeImportResults } from "../attachments/importFlow.ts";
import type { CollectionWithSources } from "../attachments/collectionTypes.ts";
import { collectionPathsForSource } from "../documents/documentTree.ts";
import { notifyDocumentsChanged } from "../documents/useDocumentTreeState.ts";
import type { ShowNotice } from "../core/notices.ts";
import * as readerApi from "./readerApi.ts";
import { Highlight, OutlineItem } from "./types.ts";
import { PdfViewer } from "./PdfViewer.tsx";
import { MarkdownReader } from "./MarkdownReader.tsx";
import { ReaderDrawer } from "./ReaderDrawer.tsx";
import { ReaderToolbar } from "./ReaderToolbar.tsx";
import { ReaderDivider } from "./ReaderDivider.tsx";
import { ConnectExcerptModal } from "./ConnectExcerptModal.tsx";
import { useSettings } from "../settings/SettingsContext.tsx";
import * as knowledgeApi from "../knowledge/knowledgeApi.ts";
import type { KnowledgeRecord, KnowledgeRecordSummary } from "../knowledge/types.ts";
import { loadSpeedReadExtra } from "../extras/registry.ts";
import { useAdaptiveReaderLayout } from "./useAdaptiveReaderLayout.ts";
import { useReaderNote } from "./useReaderNote.ts";
import { parseNoteExcerpts } from "./noteExcerpts.ts";
import { DEFAULT_SPLIT_RATIO, ReaderChromeState, ReaderMode } from "./readerLayout.ts";
import {
  ensureReaderSession,
  getReaderSession,
  normalizeReaderSession,
  ReaderDrawerTab,
  saveReaderSession,
} from "./readerSession.ts";

import {
  discardReadingState,
  readingStateToSessionPatch,
  scheduleReadingStateSave,
} from "./readingState.ts";
import { visibleNoteTags } from "./noteSaveState.ts";
import type { ResearchReaderIntent } from "../core/appIntents.ts";
import type { SaveParticipantRegistry } from "../core/saveRegistry.ts";

const SpeedReadExtra = lazy(() => loadSpeedReadExtra().then((module) => ({ default: module.SpeedReadExtra })));

interface ResearchReaderViewProps {
  documents: AttachmentSummary[];
  collections: CollectionWithSources[];
  initialAttachmentId?: string | null;
  initialPage?: number | null;
  initialSearchText?: string;
  /** Changes with every open request, even for the same document. */
  openRequestId: number;
  documentsLoading: boolean;
  isDocumentsPanelOpen: boolean;
  onActiveDocumentChange?: (attachmentId: string | null) => void;
  onToggleDocuments: () => void;
  onDocumentsChanged: () => Promise<void>;
  intent?: ResearchReaderIntent | null;
  onConsumeIntent?: (intentId: string) => void;
  saveRegistry: SaveParticipantRegistry;
  onNavigateToRecord?: (recordId: string) => void;
  onShowNotice: ShowNotice;
  isFocusSpace?: boolean;
  onToggleFocus?: () => void;
  onChromeChange?: (chrome: ReaderChromeState) => void;
}

interface ReadingSnapshot {
  page: number;
  zoom: number;
  fit_width: boolean;
  scroll_top: number;
  continuous_scroll: boolean;
  layout: ReaderMode;
}

function readingSnapshotKey(attachmentId: string, snapshot: ReadingSnapshot): string {
  return [
    attachmentId,
    snapshot.page,
    snapshot.zoom,
    snapshot.fit_width ? 1 : 0,
    snapshot.scroll_top,
    snapshot.continuous_scroll ? 1 : 0,
    snapshot.layout,
  ].join("|");
}

function outlineFromText(content: string): OutlineItem[] {
  const outline: OutlineItem[] = [];
  const stack: OutlineItem[] = [];

  content.split("\n").forEach((line) => {
    const match = /^(#{1,4})\s+(.+)$/.exec(line.trim());
    if (!match) return;
    const level = match[1].length;
    const item: OutlineItem = { title: match[2].trim(), pageNumber: 1, items: [] };
    if (level === 1) {
      outline.push(item);
      stack.length = 0;
      stack.push(item);
      return;
    }
    const parent = stack[Math.min(level - 2, stack.length - 1)];
    if (parent) {
      parent.items = parent.items || [];
      parent.items.push(item);
      stack[level - 1] = item;
      stack.length = level;
    } else {
      outline.push(item);
    }
  });

  return outline;
}

export const ResearchReaderView: FC<ResearchReaderViewProps> = ({
  documents,
  collections,
  initialAttachmentId,
  initialPage,
  initialSearchText,
  openRequestId,
  documentsLoading,
  isDocumentsPanelOpen,
  onActiveDocumentChange,
  onToggleDocuments,
  onDocumentsChanged,
  intent,
  onConsumeIntent,
  saveRegistry,
  onNavigateToRecord,
  onShowNotice,
  isFocusSpace = false,
  onToggleFocus,
  onChromeChange,
}) => {
  const { settings } = useSettings();
  const speedReadEnabled = settings.extras.speedRead;
  const [knownIdeas, setKnownIdeas] = useState<KnowledgeRecordSummary[]>([]);
  const [knownIdeaNote, setKnownIdeaNote] = useState<KnowledgeRecord | null>(null);
  const [activeAttachment, setActiveAttachment] = useState<AttachmentSummary | null>(null);

  const [pdfBytes, setPdfBytes] = useState<Uint8Array | null>(null);
  const [textContent, setTextContent] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [currentPage, setCurrentPage] = useState<number>(initialPage || 1);
  const [searchText, setSearchText] = useState("");
  const [totalPages, setTotalPages] = useState<number>(1);
  const [highlights, setHighlights] = useState<Highlight[]>([]);
  const [outline, setOutline] = useState<OutlineItem[]>([]);
  const [selectedHighlightId, setSelectedHighlightId] = useState<string | null>(null);
  const [recallMode, setRecallMode] = useState(false);
  const [revealedHighlightIds, setRevealedHighlightIds] = useState<string[]>([]);
  const [annotationRequestId, setAnnotationRequestId] = useState<string | null>(null);
  const [pdfPageText, setPdfPageText] = useState<{ page: number; text: string } | null>(null);
  const [speedRead, setSpeedRead] = useState<{ text: string; label: string } | null>(null);
  const [isDocumentInfoOpen, setIsDocumentInfoOpen] = useState(false);

  const [drawerTab, setDrawerTab] = useState<ReaderDrawerTab>("highlights");
  const [connectHighlight, setConnectHighlight] = useState<Highlight | null>(null);
  const [zoom, setZoom] = useState<number>(1);
  const [fitWidth, setFitWidth] = useState<boolean>(true);
  const [continuousScroll, setContinuousScroll] = useState(true);
  const [annotationType, setAnnotationType] = useState<Highlight["highlight_type"] | null>(null);

  const handledTargetRef = useRef<number | null>(null);
  const openTargetRef = useRef({ attachmentId: initialAttachmentId, page: initialPage });
  openTargetRef.current = { attachmentId: initialAttachmentId, page: initialPage };

  useEffect(() => {
    if (!initialSearchText) {
      setSearchText("");
      return;
    }
    setSearchText(initialSearchText);
    const timeout = window.setTimeout(() => setSearchText(""), 5_000);
    return () => window.clearTimeout(timeout);
  }, [openRequestId, initialSearchText]);
  const hydratedAttachmentRef = useRef<string | null>(null);
  const diskHydratedIdsRef = useRef<Set<string>>(new Set());
  const sessionHydratedIdRef = useRef<string | null>(null);
  const readingStateReadyIdRef = useRef<string | null>(null);
  const [initialPdfScrollTop, setInitialPdfScrollTop] = useState<number>(0);
  const initialWritingScrollTopRef = useRef(0);
  const scrollTopRef = useRef(0);
  const activeAttachmentIdRef = useRef<string | null>(null);
  const pendingJumpPagesRef = useRef<Map<string, number>>(new Map());
  const lastScheduledReadingStateKeyRef = useRef<string>("");
  const readingSnapshotRef = useRef<ReadingSnapshot>({
    page: initialPage || 1,
    zoom: 1,
    fit_width: true,
    scroll_top: 0,
    continuous_scroll: true,
    layout: "research",
  });
  const handledIntentIdsRef = useRef<Set<string>>(new Set());

  const layout = useAdaptiveReaderLayout(onChromeChange);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const setReaderMode = layout.setMode;

  useEffect(() => {
    let cancelled = false;
    if (!settings.knowledge.knownIdeasInReader) {
      setKnownIdeas([]);
      return () => { cancelled = true; };
    }
    void knowledgeApi.listRecords(undefined, 5000, 0)
      .then((records) => { if (!cancelled) setKnownIdeas(records); })
      .catch(() => { if (!cancelled) setKnownIdeas([]); });
    return () => { cancelled = true; };
  }, [settings.knowledge.knownIdeasInReader]);

  const handleOpenKnownIdea = useCallback(async (recordId: string) => {
    try {
      const record = await knowledgeApi.getRecord(recordId);
      if (!record) return;
      setKnownIdeaNote(record);
      setDrawerTab("highlights");
      if (!layout.isNarrow) layout.setMode("research");
      else layout.setMode("writing");
    } catch (error) {
      onShowNotice(error instanceof Error ? error.message : "Could not open note");
    }
  }, [layout.isNarrow, layout.setMode, onShowNotice]);
  const note = useReaderNote(activeAttachment, { onSaveError: onShowNotice });
  // Excerpt markers are scanned over the whole note. Defer that work so a
  // long document never blocks the keystroke that produced the update.
  const deferredNoteContent = useDeferredValue(note.content);
  const noteExcerpts = useMemo(
    () => parseNoteExcerpts(deferredNoteContent),
    [deferredNoteContent]
  );

  activeAttachmentIdRef.current = activeAttachment?.id ?? null;
  readingSnapshotRef.current = {
    page: currentPage,
    zoom,
    fit_width: fitWidth,
    scroll_top: scrollTopRef.current,
    continuous_scroll: continuousScroll,
    layout: layout.mode,
  };

  const scheduleCurrentReadingState = useCallback(() => {
    const attachmentId = activeAttachmentIdRef.current;
    if (!attachmentId || readingStateReadyIdRef.current !== attachmentId) return;
    const snapshot = readingSnapshotRef.current;
    const key = readingSnapshotKey(attachmentId, snapshot);
    if (key === lastScheduledReadingStateKeyRef.current) return;
    lastScheduledReadingStateKeyRef.current = key;
    scheduleReadingStateSave({
      attachment_id: attachmentId,
      page: snapshot.page,
      zoom: snapshot.zoom,
      fit_width: snapshot.fit_width,
      scroll_top: snapshot.scroll_top,
      continuous_scroll: snapshot.continuous_scroll,
      layout: snapshot.layout,
    });
  }, []);

  useEffect(() => {
    const unregister = saveRegistry.register({
      isDirty: () => note.isDirty(),
      isSaving: () => note.isSaving(),
      flush: async () => (await note.flushSave()) !== "error",
    });
    return unregister;
  }, [saveRegistry, note.isDirty, note.isSaving, note.flushSave]);

  const viewerType = activeAttachment
    ? getViewerType(activeAttachment.mime_type, activeAttachment.file_name)
    : "pdf";
  const effectiveOutline = useMemo(
    () => (viewerType === "pdf" ? outline : outlineFromText(textContent || "")),
    [viewerType, outline, textContent]
  );

  // Documents come from the one shared library owned by WorkspaceShell. Each
  // open request is applied once: later library reloads must not pull the
  // Reader back after it moved on to another document by itself.
  useEffect(() => {
    if (documentsLoading) return;
    const isNewTarget =
      Boolean(initialAttachmentId) && handledTargetRef.current !== openRequestId;
    const target = isNewTarget
      ? documents.find((doc) => doc.id === initialAttachmentId)
      : undefined;
    if (isNewTarget) handledTargetRef.current = openRequestId;
    setActiveAttachment((current) => {
      if (target) return target;
      return documents.find((doc) => doc.id === current?.id) ?? documents[0] ?? null;
    });
    if (documents.length === 0) setIsLoading(false);
  }, [initialAttachmentId, openRequestId, documents, documentsLoading]);

  useEffect(() => {
    onActiveDocumentChange?.(activeAttachment?.id ?? null);
  }, [activeAttachment?.id, onActiveDocumentChange]);

  // Restore a per-document session from memory immediately, then hydrate the
  // disk-persisted reading_state row once per document. Saving stays gated
  // until hydration settles so defaults cannot overwrite saved progress.
  useEffect(() => {
    const attachmentId = activeAttachment?.id;
    if (!attachmentId || hydratedAttachmentRef.current === attachmentId) return;
    hydratedAttachmentRef.current = attachmentId;

    const cached = normalizeReaderSession(getReaderSession(attachmentId));
    const openTarget = openTargetRef.current;
    const deepLinkPage =
      openTarget.attachmentId === attachmentId && openTarget.page && openTarget.page > 0
        ? openTarget.page
        : null;
    const pendingJumpPage = pendingJumpPagesRef.current.get(attachmentId);
    const targetPage = pendingJumpPage || deepLinkPage;

    const applySessionValues = (session: ReturnType<typeof normalizeReaderSession>) => {
      setCurrentPage(session.currentPage);
      setZoom(session.zoom);
      setFitWidth(session.fitWidth);
      setDrawerTab(session.drawerTab);
      setSelectedHighlightId(session.selectedHighlightId);
      setInitialPdfScrollTop(session.scrollTop);
      setContinuousScroll(session.continuousScroll);
      scrollTopRef.current = session.scrollTop;
      initialWritingScrollTopRef.current = session.writingScrollTop;
    };

    const markHydrated = (
      session: ReturnType<typeof normalizeReaderSession>,
      mode: ReaderMode
    ) => {
      readingStateReadyIdRef.current = attachmentId;
      sessionHydratedIdRef.current = attachmentId;
      lastScheduledReadingStateKeyRef.current = readingSnapshotKey(attachmentId, {
        page: session.currentPage,
        zoom: session.zoom,
        fit_width: session.fitWidth,
        scroll_top: scrollTopRef.current,
        continuous_scroll: session.continuousScroll,
        layout: mode,
      });
    };

    const cachedWithTarget = normalizeReaderSession({
      ...cached,
      currentPage: targetPage || cached.currentPage,
    });
    const cachedMode = layoutRef.current.applyDocumentMode(cachedWithTarget.layout);
    applySessionValues(cachedWithTarget);

    if (diskHydratedIdsRef.current.has(attachmentId)) {
      pendingJumpPagesRef.current.delete(attachmentId);
      markHydrated(cachedWithTarget, cachedMode);
      return;
    }

    readingStateReadyIdRef.current = null;
    sessionHydratedIdRef.current = null;
    let cancelled = false;

    void (async () => {
      let finalSession = cachedWithTarget;
      let finalMode = cachedMode;
      try {
        const saved = await readerApi.getReadingState(attachmentId);
        if (cancelled) return;
        const patch = readingStateToSessionPatch(saved);
        if (patch) {
          finalSession = normalizeReaderSession({
            ...cached,
            ...patch,
            currentPage: targetPage || patch.currentPage || cached.currentPage,
          });
          finalMode = layoutRef.current.applyDocumentMode(patch.layout ?? null);
          saveReaderSession(attachmentId, {
            currentPage: finalSession.currentPage,
            zoom: finalSession.zoom,
            fitWidth: finalSession.fitWidth,
            scrollTop: finalSession.scrollTop,
            continuousScroll: finalSession.continuousScroll,
            layout: finalSession.layout,
          });
          applySessionValues(finalSession);
        } else if (targetPage) {
          finalSession = cachedWithTarget;
          setCurrentPage(finalSession.currentPage);
        }
        pendingJumpPagesRef.current.delete(attachmentId);
      } catch (error) {
        if (cancelled) return;
        console.error("[ResearchReaderView] Failed to load persisted reading state:", error);
        // Keep cached in-memory state available; mark hydrated only after the
        // load attempt settles so opening keeps working offline or on errors.
      } finally {
        if (!cancelled) {
          diskHydratedIdsRef.current.add(attachmentId);
          markHydrated(finalSession, finalMode);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeAttachment?.id]);

  // A link to another page of the document that is already open.
  useEffect(() => {
    const { attachmentId, page } = openTargetRef.current;
    if (attachmentId && page && page > 0 && attachmentId === activeAttachmentIdRef.current) {
      setCurrentPage(page);
    }
  }, [openRequestId]);

  useEffect(() => {
    const attachmentId = activeAttachment?.id;
    if (!attachmentId || sessionHydratedIdRef.current !== attachmentId) return;
    saveReaderSession(attachmentId, {
      currentPage,
      zoom,
      fitWidth,
      drawerTab,
      selectedHighlightId,
      continuousScroll,
      layout: layout.mode,
    });
  }, [
    activeAttachment?.id,
    currentPage,
    zoom,
    fitWidth,
    drawerTab,
    selectedHighlightId,
    continuousScroll,
    layout.mode,
  ]);

  useEffect(() => {
    const attachmentId = activeAttachment?.id;
    if (!attachmentId || readingStateReadyIdRef.current !== attachmentId) return;
    scheduleCurrentReadingState();
  }, [
    activeAttachment?.id,
    currentPage,
    zoom,
    fitWidth,
    continuousScroll,
    layout.mode,
    scheduleCurrentReadingState,
  ]);

  useEffect(() => {
    if (!activeAttachment) return;
    let isMounted = true;
    setIsLoading(true);
    setLoadError(null);
    setPdfBytes(null);
    setTextContent(null);
    setPdfPageText(null);
    setSpeedRead(null);
    setSelectedHighlightId(null);
    setAnnotationRequestId(null);
    setOutline([]);
    setTotalPages(1);

    async function loadContent() {
      try {
        const attachment = activeAttachment!;
        const type = getViewerType(attachment.mime_type, attachment.file_name);
        if (type === "markdown" || type === "text") {
          const text = await attApi.readAttachmentText(attachment.id);
          if (isMounted) setTextContent(text);
        } else if (isOfficeViewer(type)) {
          const text = await attApi.readAttachmentDocumentText(attachment.id);
          if (isMounted) setTextContent(text);
        } else if (type === "pdf") {
          const bytes = await attApi.readAttachmentBytes(attachment.id);
          if (isMounted) setPdfBytes(bytes);
        } else {
          if (isMounted) setLoadError("This attachment type cannot be shown in the Reader.");
        }
        const savedHighlights = await readerApi.getAttachmentHighlights(attachment.id);
        if (isMounted) setHighlights(savedHighlights);
      } catch (err: any) {
        console.error("Failed to load document content:", err);
        if (isMounted) setLoadError(err?.message || "Failed to load document from storage");
      } finally {
        if (isMounted) setIsLoading(false);
      }
    }

    void loadContent();
    return () => {
      isMounted = false;
    };
  }, [activeAttachment?.id]);

  const handleToggleFocus = useCallback(() => {
    onToggleFocus?.();
  }, [onToggleFocus]);

  const handleSaveNote = useCallback(async () => {
    const result = await note.flushSave();
    if (result === "saved") onShowNotice("Note saved");
    else if (result === "skipped") onShowNotice("Note is already saved");
    else onShowNotice("Note save failed — see the save status in the notes pane");
  }, [note.flushSave, onShowNotice]);

  useEffect(() => {
    if (!intent || handledIntentIdsRef.current.has(intent.id)) return;
    handledIntentIdsRef.current.add(intent.id);
    onConsumeIntent?.(intent.id);

    if (intent.type === "save-active") {
      void handleSaveNote();
      return;
    }

    if (intent.type === "import-attachment") {
      void handleImportRef.current();
      return;
    }

    setReaderMode(intent.mode);
  }, [intent, onConsumeIntent, handleSaveNote, setReaderMode]);

  const handleImport = async () => {
    try {
      const results = await attApi.pickAndImportAttachments();
      const summary = summarizeImportResults(results);
      if (!summary?.first) return;
      const first = summary.first.attachment;
      await onDocumentsChanged();
      // Never clobber a session for an already-imported document.
      ensureReaderSession(first.id);
      setActiveAttachment(first);
      onShowNotice(summary.message, 7000, {
        label: "Open",
        onClick: () => {
          ensureReaderSession(first.id);
          setActiveAttachment(first);
        },
      });
    } catch (err: any) {
      console.error("Import error:", err);
      onShowNotice(`Import failed: ${err?.message || err}`);
    }
  };

  const handleImportRef = useRef(handleImport);
  handleImportRef.current = handleImport;

  const revealWriting = useCallback(() => {
    setDrawerTab("highlights");
    if (layout.mode === "reading") {
      layout.setMode(layout.isNarrow ? "writing" : "research");
    }
  }, [layout.isNarrow, layout.mode, layout.setMode]);

  const handleHighlightCreated = useCallback((highlight: Highlight) => {
    setHighlights((current) =>
      current.some((item) => item.id === highlight.id) ? current : [...current, highlight]
    );
  }, []);

  const handleExcerptAdded = useCallback(
    async (highlight: Highlight) => {
      if (!activeAttachment) return;
      try {
        const result = await note.insertExcerpt(highlight, attachmentDisplayTitle(activeAttachment));
        if (result === "inserted") revealWriting();
        onShowNotice(result === "inserted" ? "Passage added to notes" : "Passage is already in notes");
      } catch (err: any) {
        console.error("Failed to add excerpt to notes:", err);
        onShowNotice(`Could not add passage to notes: ${err?.message || err}`);
      }
    },
    [activeAttachment, note.insertExcerpt, onShowNotice, revealWriting]
  );

  const activeAttachmentId = activeAttachment?.id;
  const handleDocumentScrollTop = useCallback(
    (top: number) => {
      const safeTop = Number.isFinite(top) ? Math.max(0, top) : 0;
      scrollTopRef.current = safeTop;
      if (activeAttachmentId) saveReaderSession(activeAttachmentId, { scrollTop: safeTop });
      readingSnapshotRef.current = { ...readingSnapshotRef.current, scroll_top: safeTop };
      scheduleCurrentReadingState();
    },
    [activeAttachmentId, scheduleCurrentReadingState]
  );
  const handleWritingScrollTop = useCallback(
    (top: number) => {
      if (activeAttachmentId) saveReaderSession(activeAttachmentId, { writingScrollTop: top });
    },
    [activeAttachmentId]
  );

  useEffect(() => {
    if (!activeAttachmentId) return;
    void attApi.updateSourceLibraryState({
      attachment_id: activeAttachmentId,
      status: "reading",
      keep_done: true,
      last_opened_at: new Date().toISOString(),
    })
      .then(notifyDocumentsChanged)
      .catch((error) => console.error("[ResearchReaderView] Could not record opening:", error));
  }, [activeAttachmentId]);

  const handleHighlightDeleted = useCallback((id: string) => {
    setHighlights((current) => current.filter((item) => item.id !== id));
    note.removeExcerpt(id);
    setSelectedHighlightId((current) => (current === id ? null : current));
  }, [note.removeExcerpt]);
  const handleDeleteDocument = useCallback(
    async (attachmentId: string): Promise<boolean> => {
      try {
        const deleted = await attApi.deleteAttachment(attachmentId);
        if (!deleted) {
          onShowNotice("Could not delete document");
          return false;
        }
        discardReadingState(attachmentId);
        pendingJumpPagesRef.current.delete(attachmentId);
        if (activeAttachment?.id === attachmentId) {
          setActiveAttachment(null);
          hydratedAttachmentRef.current = null;
          readingStateReadyIdRef.current = null;
          sessionHydratedIdRef.current = null;
          diskHydratedIdsRef.current.delete(attachmentId);
        }
        window.dispatchEvent(new CustomEvent("dace:attachment-deleted", { detail: attachmentId }));
        await onDocumentsChanged();
        onShowNotice("Document permanently deleted from library");
        return true;
      } catch (err: any) {
        console.error("Failed to delete document:", err);
        await onDocumentsChanged();
        onShowNotice(`Delete failed: ${err?.message || err}`);
        return false;
      }
    },
    [activeAttachment?.id, onDocumentsChanged, onShowNotice]
  );
  const handleDeleteNote = useCallback(async (): Promise<boolean> => {
    const deleted = await note.deleteNote();
    if (deleted) onShowNotice("Note deleted");
    return deleted;
  }, [note.deleteNote, onShowNotice]);
  const handleHighlightUpdated = useCallback((updated: Highlight) => {
    setHighlights((current) =>
      current.map((item) => (item.id === updated.id ? updated : item))
    );
  }, []);

  const handleResetLayout = () => {
    // The layout hook batches these into one settings write.
    layout.setRatio(DEFAULT_SPLIT_RATIO);
    layout.setMode("research");
    setZoom(1);
    setFitWidth(true);
  };

  const handleViewerHighlightSelected = useCallback(
    (id: string) => {
      setSelectedHighlightId(id);
      setAnnotationRequestId(null);
      revealWriting();
      setDrawerTab("passages");
    },
    [revealWriting]
  );

  const handleAnnotationRequested = useCallback(
    (id: string) => {
      setSelectedHighlightId(id);
      setAnnotationRequestId(id);
      revealWriting();
      setDrawerTab("passages");
    },
    [revealWriting]
  );

  const handleJumpToPage = useCallback(
    (page: number, attachmentId?: string) => {
      const target = attachmentId || activeAttachment?.id;
      if (!target) return;
      if (attachmentId && attachmentId !== activeAttachment?.id) {
        pendingJumpPagesRef.current.set(attachmentId, Math.max(1, page));
        saveReaderSession(attachmentId, { currentPage: page });
        setActiveAttachment(documents.find((doc) => doc.id === attachmentId) || activeAttachment);
      }
      setCurrentPage(Math.max(1, page));
      if (layout.mode === "writing") layout.setMode("research");
      else if (layout.isNarrow && layout.mode === "research") layout.setMode("reading");
    },
    [activeAttachment, documents, layout.isNarrow, layout.mode, layout.setMode]
  );

  const handleTotalPagesDetected = useCallback((total: number) => {
    setTotalPages(total);
    setCurrentPage((page) => Math.min(Math.max(1, page), Math.max(1, total)));
    // Recorded here, not from totalPages, which still describes the previous
    // document while the next one loads.
    const attachmentId = activeAttachmentIdRef.current;
    if (!attachmentId || total < 1) return;
    void attApi
      .updateSourceLibraryState({ attachment_id: attachmentId, page_count: total })
      .catch((error) => console.error("[ResearchReaderView] Could not record page count:", error));
  }, []);

  const handlePageChange = useCallback(
    (page: number) => {
      setCurrentPage(Math.min(totalPages, Math.max(1, page)));
    },
    [totalPages]
  );

  const handleContinuousScrollChange = useCallback((continuous: boolean) => {
    if (continuous === continuousScroll) return;
    setContinuousScroll(continuous);
    scrollTopRef.current = 0;
    setInitialPdfScrollTop(0);
    const attachmentId = activeAttachmentIdRef.current;
    if (attachmentId) {
      saveReaderSession(attachmentId, { continuousScroll: continuous, scrollTop: 0 });
    }
    readingSnapshotRef.current = {
      ...readingSnapshotRef.current,
      continuous_scroll: continuous,
      scroll_top: 0,
    };
    lastScheduledReadingStateKeyRef.current = "";
    scheduleCurrentReadingState();
  }, [continuousScroll, scheduleCurrentReadingState]);

  const handleZoomChange = useCallback((next: number) => {
    setZoom(Math.min(2.5, Math.max(0.6, +next.toFixed(2))));
  }, []);

  const handlePageTextLoaded = useCallback((text: string, page: number) => {
    setPdfPageText({ page, text });
  }, []);

  const handleSpeedRead = useCallback(
    (text?: string) => {
      if (!speedReadEnabled) return;
      const selected = text?.trim();
      if (selected) {
        setSpeedRead({ text: selected, label: "Selected passage" });
        return;
      }

      if (isTextViewer(viewerType) && textContent?.trim()) {
        setSpeedRead({
          text: textContent,
          label: activeAttachment
            ? `Full text — ${attachmentDisplayTitle(activeAttachment)}`
            : "Full text",
        });
        return;
      }

      const highlightText = highlights
        .map((highlight) => highlight.selected_text?.trim())
        .filter((value): value is string => Boolean(value))
        .join("\n\n");
      if (highlightText) {
        setSpeedRead({ text: highlightText, label: "Saved highlights" });
        return;
      }

      const pageText = pdfPageText?.page === currentPage ? pdfPageText.text.trim() : "";
      if (viewerType === "pdf" && pageText) {
        setSpeedRead({
          text: pageText,
          label: activeAttachment
            ? `Page ${currentPage} — ${attachmentDisplayTitle(activeAttachment)}`
            : `Page ${currentPage}`,
        });
        return;
      }

      onShowNotice(
        "Select some text, add a highlight, or open a text-based document to use Speed Read."
      );
    },
    [activeAttachment, currentPage, highlights, onShowNotice, pdfPageText, speedReadEnabled, textContent, viewerType]
  );

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        !speedReadEnabled ||
        speedRead ||
        !(event.ctrlKey || event.metaKey) ||
        !event.shiftKey ||
        event.altKey ||
        event.key.toLowerCase() !== "r"
      ) {
        return;
      }
      // Always claim the key here, or the browser engine hard-reloads the app.
      event.preventDefault();
      if (!speedReadEnabled) {
        onShowNotice("Enable Speed Read in Settings → Extras to use this shortcut.");
        return;
      }
      if (!activeAttachment) {
        onShowNotice("Open a document first to use Speed Read.");
        return;
      }
      handleSpeedRead();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [activeAttachment, handleSpeedRead, onShowNotice, speedRead, speedReadEnabled]);

  const handleUpdateAttachmentMetadata = useCallback(
    async (
      attachmentId: string,
      title: string,
      author: string | null
    ): Promise<AttachmentSummary | null> => {
      const updated = await attApi.updateAttachmentMetadata(attachmentId, title, author);
      const base =
        documents.find((document) => document.id === attachmentId) ??
        (activeAttachment?.id === attachmentId ? activeAttachment : null);
      const next = base
        ? { ...base, title: updated.title, author: updated.author }
        : null;
      setActiveAttachment((current) =>
        current && current.id === attachmentId
          ? { ...current, title: updated.title, author: updated.author }
          : current
      );
      await onDocumentsChanged();
      onShowNotice("Document title and author saved");
      return next;
    },
    [activeAttachment, documents, onDocumentsChanged, onShowNotice]
  );

  const activeCollectionPaths = useMemo(
    () => (activeAttachment ? collectionPathsForSource(collections, activeAttachment.id) : []),
    [collections, activeAttachment?.id]
  );

  const showDocument = layout.mode !== "writing";
  // Narrow layouts still need a writing workspace: research shows the
  // document with a switch, writing shows the notes full width.
  const showWriting = layout.mode === "writing" || (layout.mode === "research" && !layout.isNarrow);
  const showDivider = Boolean(activeAttachment) && layout.mode === "research" && !layout.isNarrow;
  const gridColumns =
    showDivider
      ? `minmax(0, ${layout.ratio}fr) 10px minmax(0, ${1 - layout.ratio}fr)`
      : "minmax(0, 1fr)";

  return (
    <div className="research-reader-container">
      <div
        ref={layout.containerRef}
        className={`reader-shell mode-${layout.mode} ${layout.isNarrow ? "is-narrow" : ""} ${
          isFocusSpace ? "is-focus" : ""
        }`}
        data-reader-mode={layout.mode}
      >
        <div className={isFocusSpace ? "reader-toolbar-focus-wrap" : "reader-toolbar-wrap"}>
          <ReaderToolbar
            hasDocument={activeAttachment !== null}
            isDocumentsPanelOpen={isDocumentsPanelOpen}
            onToggleDocuments={onToggleDocuments}
            mode={layout.mode}
            onModeChange={layout.setMode}
            currentPage={currentPage}
            totalPages={totalPages}
            onPageChange={handlePageChange}
            continuousScroll={continuousScroll}
            onContinuousScrollChange={handleContinuousScrollChange}
            zoom={zoom}
            onZoomChange={(next) => {
              handleZoomChange(next);
              setFitWidth(false);
            }}
            annotationType={annotationType}
            onAnnotationTypeChange={setAnnotationType}
            isFocusSpace={isFocusSpace}
            showBrand={isFocusSpace || layout.chrome.header === "hidden"}
            onToggleFocus={handleToggleFocus}
            showRestoreNavigation={layout.chrome.navigation !== "full"}
            onRestoreNavigation={layout.restoreNavigation}
            onResetLayout={handleResetLayout}
            onSaveNote={() => void handleSaveNote()}
            onOpenDocumentInfo={() => setIsDocumentInfoOpen(true)}
            onSpeedRead={() => handleSpeedRead()}
            showSpeedRead={speedReadEnabled}
            isNarrow={layout.isNarrow}
            recallMode={recallMode}
            onRecallModeChange={(enabled) => { setRecallMode(enabled); setRevealedHighlightIds([]); }}
          />
        </div>

        <div className="reader-adaptive-body" style={{ gridTemplateColumns: gridColumns }}>
          <div
            key="reader-document-pane"
            className="reader-document-pane"
            style={{ display: showDocument ? undefined : "none" }}
          >
            {isLoading ? (
              <div className="reader-surface-state">Loading document…</div>
            ) : loadError ? (
              <div className="reader-surface-state error">
                <strong>Could not load document:</strong>
                <p>{loadError}</p>
              </div>
            ) : !activeAttachment ? (
              <div className="reader-surface-state">
                <h2>No documents yet</h2>
                <p>Import a PDF, Word, PowerPoint, Markdown or text file to read, highlight and write beside it.</p>
                <button type="button" className="reader-primary-btn" onClick={handleImport}>
                  Import document <kbd>Ctrl O</kbd>
                </button>
              </div>
            ) : isTextViewer(viewerType) ? (
              <MarkdownReader
                key={activeAttachment.id}
                content={textContent || ""}
                format={viewerType === "text" ? "plain" : "markdown"}
                attachmentId={activeAttachment.id}
                documentTitle={attachmentDisplayTitle(activeAttachment)}
                highlights={highlights}
                onHighlightCreated={handleHighlightCreated}
                onHighlightSelected={handleViewerHighlightSelected}
                onAnnotationRequested={handleAnnotationRequested}
                onRecordCreatedFromExcerpt={(recordId) => onNavigateToRecord?.(recordId)}
                onExcerptAdded={handleExcerptAdded}
                onShowNotice={onShowNotice}
                zoom={zoom}
                annotationType={annotationType}
                onSpeedRead={handleSpeedRead}
                speedReadEnabled={speedReadEnabled}
              />
            ) : viewerType === "pdf" && pdfBytes ? (
              <PdfViewer
                key={activeAttachment.id}
                pdfBytes={pdfBytes}
                attachmentId={activeAttachment.id}
                documentTitle={attachmentDisplayTitle(activeAttachment)}
                highlights={highlights}
                recallMode={recallMode}
                revealedHighlightIds={revealedHighlightIds}
                onRevealHighlight={(id: string) => setRevealedHighlightIds((current) => current.includes(id) ? current : [...current, id])}
                currentPage={currentPage}
                totalPages={totalPages}
                onPageChange={handlePageChange}
                onTotalPagesDetected={handleTotalPagesDetected}
                onOutlineLoaded={setOutline}
                onHighlightCreated={handleHighlightCreated}
                onHighlightSelected={handleViewerHighlightSelected}
                onAnnotationRequested={handleAnnotationRequested}
                onRecordCreatedFromExcerpt={(recordId) => onNavigateToRecord?.(recordId)}
                onExcerptAdded={handleExcerptAdded}
                onShowNotice={onShowNotice}
                zoom={zoom}
                onZoomChange={handleZoomChange}
                fitWidth={fitWidth}
                onFitWidthChange={setFitWidth}
                annotationType={annotationType}
                selectedHighlightId={selectedHighlightId}
                initialScrollTop={initialPdfScrollTop}
                onScrollTopChange={handleDocumentScrollTop}
                onPageTextLoaded={handlePageTextLoaded}
                searchText={searchText}
                onSpeedRead={handleSpeedRead}
                speedReadEnabled={speedReadEnabled}
                continuousScroll={continuousScroll}
                onContinuousScrollChange={handleContinuousScrollChange}
                knownIdeas={knownIdeas}
                onOpenKnownIdea={handleOpenKnownIdea}
              />
            ) : (
              <div className="reader-surface-state">
                This attachment cannot be displayed in the Reader.
              </div>
            )}
          </div>

          <div
            key="reader-divider-slot"
            style={{ display: showDivider ? undefined : "none", height: showDivider ? "100%" : undefined }}
          >
            <ReaderDivider
              ratio={layout.ratio}
              containerRef={layout.containerRef}
              onRatioChange={layout.setRatio}
            />
          </div>

          {activeAttachment && (
            <div
              key="reader-writing-pane"
              className="reader-writing-pane"
              style={{ display: showWriting ? undefined : "none" }}
            >
              {layout.mode === "writing" && activeAttachment && (
                <div className="reader-writing-source">
                  <button
                    type="button"
                    onClick={() => layout.setMode(layout.isNarrow ? "reading" : "research")}
                    title={`Back to document — ${attachmentDisplayTitle(activeAttachment)}`}
                    aria-label="Back to document"
                    data-tauri-drag-region="false"
                  >
                    <ArrowLeft size={13} strokeWidth={1.8} aria-hidden="true" />
                    <span>{attachmentDisplayTitle(activeAttachment)}</span>
                  </button>
                </div>
              )}
              <ReaderDrawer
                isOpen
                onClose={() => layout.setMode("reading")}
                activeTab={drawerTab}
                onTabChange={setDrawerTab}
                highlights={highlights}
                outline={effectiveOutline}
                attachment={activeAttachment}
                collectionPaths={activeCollectionPaths}
                selectedHighlightId={selectedHighlightId}
                onSelectHighlight={setSelectedHighlightId}
                onJumpToPage={handleJumpToPage}
                onOpenConnectModal={setConnectHighlight}
                onHighlightDeleted={handleHighlightDeleted}
                onHighlightUpdated={handleHighlightUpdated}
                onNavigateToRecord={onNavigateToRecord}
                onShowNotice={onShowNotice}
                hasNote={note.hasNote}
                noteTitle={note.title}
                noteContent={note.content}
                noteTags={visibleNoteTags(note.tags)}
                noteSaveStatus={note.saveStatus}
                noteError={note.error}
                noteExcerpts={noteExcerpts}
                noteContentRef={note.contentRef}
                annotationRequestId={annotationRequestId}
                initialScrollTop={initialWritingScrollTopRef.current}
                onScrollTopChange={handleWritingScrollTop}
                onStartNote={() => void note.startNote()}
                onNoteTitleChange={note.setTitle}
                onNoteContentChange={note.setContent}
                onNoteTagsChange={note.setTags}
                onSaveNote={() => void handleSaveNote()}
                onDeleteNote={handleDeleteNote}
                onInsertMarkdown={note.insertMarkdown}
                onDeleteDocument={handleDeleteDocument}
                onUpdateAttachmentMetadata={handleUpdateAttachmentMetadata}
                isDocumentInfoOpen={isDocumentInfoOpen}
                onCloseDocumentInfo={() => setIsDocumentInfoOpen(false)}
                knownIdeaNote={knownIdeaNote}
                onCloseKnownIdea={() => setKnownIdeaNote(null)}
              />
            </div>
          )}

          {layout.isNarrow && layout.mode === "research" && activeAttachment && (
            <button className="reader-narrow-switch" onClick={() => layout.setMode("writing")}>
              Open writing workspace
            </button>
          )}
        </div>

        {connectHighlight && activeAttachment && (
          <ConnectExcerptModal
            highlight={connectHighlight}
            documentTitle={attachmentDisplayTitle(activeAttachment)}
            onClose={() => setConnectHighlight(null)}
            onRecordCreated={(recordId) => onNavigateToRecord?.(recordId)}
            onShowNotice={onShowNotice}
          />
        )}

        {speedReadEnabled && speedRead && (
          <Suspense fallback={null}>
            <SpeedReadExtra text={speedRead.text} sourceLabel={speedRead.label} onClose={() => setSpeedRead(null)} />
          </Suspense>
        )}
      </div>
    </div>
  );
};
