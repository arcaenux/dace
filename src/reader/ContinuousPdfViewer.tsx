import {
  FC,
  MouseEvent as ReactMouseEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import * as pdfjsLib from "pdfjs-dist";
import { Highlight, HighlightType, OutlineItem } from "./types.ts";
import type { PdfViewerProps } from "./PdfViewer.tsx";
import { FloatingSelectionToolbar } from "./FloatingSelectionToolbar.tsx";
import { ConnectExcerptModal } from "./ConnectExcerptModal.tsx";
import * as readerApi from "./readerApi.ts";
import {
  createAnchorData,
  findExistingHighlight,
  parseAnchorData,
  resolveOutlinePageNumbers,
  type PassageRect,
} from "./readerSelection.ts";
import { pdfItemsToText } from "./speedRead.ts";
import { decorateKnownIdeaTextLayer } from "./knownIdeas.ts";
import {
  buildPdfPageLayout,
  mostVisiblePdfPage,
  PDF_SURFACE_PADDING,
  visiblePdfPageRange,
  type PdfPageLayout,
  type PdfPageSize,
} from "./pdfVirtualization.ts";

interface SelectionCapture {
  text: string;
  rects: PassageRect[];
  pageNumber: number;
  toolbarPos: { top: number; left: number };
}

interface PdfCallbacks {
  onPageChange: PdfViewerProps["onPageChange"];
  onTotalPagesDetected: PdfViewerProps["onTotalPagesDetected"];
  onOutlineLoaded?: (outline: OutlineItem[]) => void;
  onPageTextLoaded?: (text: string, page: number) => void;
  onScrollTopChange?: (top: number) => void;
  onHighlightCreated: PdfViewerProps["onHighlightCreated"];
  onHighlightSelected?: PdfViewerProps["onHighlightSelected"];
  onAnnotationRequested?: PdfViewerProps["onAnnotationRequested"];
  onRecordCreatedFromExcerpt?: PdfViewerProps["onRecordCreatedFromExcerpt"];
  onExcerptAdded?: PdfViewerProps["onExcerptAdded"];
  onShowNotice: PdfViewerProps["onShowNotice"];
  onZoomChange: PdfViewerProps["onZoomChange"];
  onFitWidthChange: PdfViewerProps["onFitWidthChange"];
  onSpeedRead?: PdfViewerProps["onSpeedRead"];
}

interface PdfPageLayerProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  pageNumber: number;
  pageSize: PdfPageSize;
  scale: number;
  highlights: Highlight[];
  selectedHighlightId: string | null;
  recallMode: boolean;
  revealedHighlightIds: string[];
  onRevealHighlight?: (id: string) => void;
  searchText: string;
  knownIdeas: NonNullable<PdfViewerProps["knownIdeas"]>;
  onOpenKnownIdea?: PdfViewerProps["onOpenKnownIdea"];
  selectionRange: SelectionCapture | null;
  annotationType: HighlightType | null;
  speedReadEnabled: boolean;
  callbacksRef: React.MutableRefObject<PdfCallbacks>;
  onHighlight: (type: HighlightType) => void;
  onAddNote: () => void;
  onAddToNotes: () => void;
  onExcerpt: () => void;
  onConnectExcerpt: () => void;
  onClearSelection: () => void;
  onSelectionTextLoaded: (page: number, text: string) => void;
}

const PdfPageLayer: FC<PdfPageLayerProps> = ({
  pdfDoc,
  pageNumber,
  pageSize,
  scale,
  highlights,
  recallMode = false,
  revealedHighlightIds = [],
  onRevealHighlight,
  selectedHighlightId,
  searchText,
  knownIdeas,
  onOpenKnownIdea,
  selectionRange,
  annotationType,
  speedReadEnabled,
  callbacksRef,
  onHighlight,
  onAddNote,
  onAddToNotes,
  onExcerpt,
  onConnectExcerpt,
  onClearSelection,
  onSelectionTextLoaded,
}) => {
  const pageContainerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const [textLayerRevision, setTextLayerRevision] = useState(0);
  const [isScanned, setIsScanned] = useState(false);
  const renderedSizeRef = useRef({ width: pageSize.width * scale, height: pageSize.height * scale });

  useEffect(() => {
    let cancelled = false;
    let activePage: pdfjsLib.PDFPageProxy | null = null;
    let activeTextLayer: pdfjsLib.TextLayer | null = null;
    let renderTask: ReturnType<pdfjsLib.PDFPageProxy["render"]> | null = null;

    const renderPage = async () => {
      try {
        activePage = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;
        const viewport = activePage.getViewport({ scale });
        renderedSizeRef.current = { width: viewport.width, height: viewport.height };

        const canvas = canvasRef.current;
        const context = canvas?.getContext("2d");
        if (!canvas || !context) return;
        const dpr = window.devicePixelRatio || 1;
        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        const textLayerDiv = textLayerRef.current;
        const pageContainer = pageContainerRef.current;
        if (!textLayerDiv || !pageContainer) return;
        pageContainer.style.width = `${Math.floor(viewport.width)}px`;
        pageContainer.style.height = `${Math.floor(viewport.height)}px`;

        renderTask = activePage.render({
          canvasContext: context,
          viewport,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        });
        await renderTask.promise;
        if (cancelled) return;

        textLayerDiv.replaceChildren();
        textLayerDiv.style.width = `${Math.floor(viewport.width)}px`;
        textLayerDiv.style.height = `${Math.floor(viewport.height)}px`;
        textLayerDiv.style.setProperty("--scale-factor", `${scale}`);
        const textContent = await activePage.getTextContent();
        if (cancelled) return;
        const pageText = pdfItemsToText(
          textContent.items as Array<{ str?: string; hasEOL?: boolean }>
        );
        onSelectionTextLoaded(pageNumber, pageText);
        if (textContent.items.length === 0) {
          setIsScanned(true);
        } else {
          setIsScanned(false);
          activeTextLayer = new pdfjsLib.TextLayer({
            textContentSource: textContent,
            container: textLayerDiv,
            viewport,
          });
          await activeTextLayer.render();
          if (!cancelled) setTextLayerRevision((revision) => revision + 1);
        }
      } catch (error) {
        if (!cancelled && (error as Error)?.name !== "RenderingCancelledException") {
          console.error(`Error rendering PDF page ${pageNumber}:`, error);
        }
      }
    };

    void renderPage();
    return () => {
      cancelled = true;
      renderTask?.cancel?.();
      activeTextLayer?.cancel?.();
      activePage?.cleanup();
      if (canvasRef.current) {
        canvasRef.current.width = 0;
        canvasRef.current.height = 0;
      }
      textLayerRef.current?.replaceChildren();
    };
  }, [pdfDoc, pageNumber, scale, onSelectionTextLoaded]);

  useEffect(() => {
    const layer = textLayerRef.current;
    if (!layer) return;
    const terms = searchText.toLocaleLowerCase().split(/\s+/).filter(Boolean);
    for (const span of layer.querySelectorAll<HTMLElement>("span")) {
      const content = span.textContent?.toLocaleLowerCase() ?? "";
      span.classList.toggle("pdf-search-match", terms.some((term) => content.includes(term)));
    }
  }, [searchText, textLayerRevision]);

  useEffect(() => {
    if (!onOpenKnownIdea) return;
    const layer = textLayerRef.current;
    if (layer) decorateKnownIdeaTextLayer(layer, knownIdeas, onOpenKnownIdea);
  }, [knownIdeas, onOpenKnownIdea, textLayerRevision]);

  return (
    <div
      className="pdf-page-container pdf-continuous-page"
      ref={pageContainerRef}
      data-page-number={pageNumber}
      style={{
        width: Math.floor(renderedSizeRef.current.width),
        height: Math.floor(renderedSizeRef.current.height),
      }}
    >
      <canvas ref={canvasRef} className="pdf-canvas" />
      <div ref={textLayerRef} className="pdf-text-layer textLayer" />
      {isScanned && (
        <div className="pdf-page-scanned-label" aria-label={`Scanned page ${pageNumber}`}>
          Scanned page
        </div>
      )}
      <div className="pdf-highlights-layer">
        {highlights.filter((item) => !item.is_stale).map((highlight) => {
          const anchor = parseAnchorData(highlight.anchor_data);
          if (!anchor?.rects || !Array.isArray(anchor.rects)) return null;
          return anchor.rects.map((rect, index) => (
            <div
              key={`${highlight.id}-${index}`}
              role="button"
              tabIndex={recallMode && !revealedHighlightIds.includes(highlight.id) ? 0 : -1}
              aria-label={`Reveal ${highlight.highlight_type} highlight`}
              className={`highlight-box type-${highlight.highlight_type}${recallMode && !revealedHighlightIds.includes(highlight.id) ? " is-recall-hidden" : ""}${selectedHighlightId === highlight.id ? " is-selected" : ""}`}
              style={{
                left: `${rect.left * scale}px`,
                top: `${rect.top * scale}px`,
                width: `${rect.width * scale}px`,
                height: `${rect.height * scale}px`,
              }}
              title={`${highlight.highlight_type.toUpperCase()}: "${highlight.selected_text}"${highlight.annotation ? `\nNote: ${highlight.annotation.content}` : ""}`}
              onClick={(event: ReactMouseEvent) => {
                event.stopPropagation();
                if (recallMode && !revealedHighlightIds.includes(highlight.id)) onRevealHighlight?.(highlight.id);
                callbacksRef.current.onHighlightSelected?.(highlight.id);
              }}
              onKeyDown={(event) => {
                if ((event.key === "Enter" || event.key === " ") && recallMode && !revealedHighlightIds.includes(highlight.id)) {
                  event.preventDefault();
                  onRevealHighlight?.(highlight.id);
                }
              }}
            />
          ));
        })}
      </div>
      {selectionRange?.pageNumber === pageNumber && (
        <FloatingSelectionToolbar
          position={selectionRange.toolbarPos}
          onHighlight={onHighlight}
          onAddNote={onAddNote}
          onAddToNotes={onAddToNotes}
          onExcerpt={onExcerpt}
          onConnectExcerpt={onConnectExcerpt}
          onSpeedRead={() => callbacksRef.current.onSpeedRead?.(selectionRange.text)}
          speedReadEnabled={speedReadEnabled}
          onClose={onClearSelection}
          preferredType={annotationType}
        />
      )}
    </div>
  );
};

export const ContinuousPdfViewer: FC<PdfViewerProps> = ({
  pdfBytes,
  attachmentId,
  documentTitle,
  highlights,
  recallMode = false,
  revealedHighlightIds = [],
  onRevealHighlight,
  currentPage,
  onPageChange,
  onTotalPagesDetected,
  onOutlineLoaded,
  onHighlightCreated,
  onHighlightSelected,
  onAnnotationRequested,
  onRecordCreatedFromExcerpt,
  onExcerptAdded,
  onShowNotice,
  isDistractionFree = false,
  zoom,
  onZoomChange,
  fitWidth,
  onFitWidthChange,
  annotationType = null,
  selectedHighlightId = null,
  initialScrollTop = 0,
  onScrollTopChange,
  onPageTextLoaded,
  onSpeedRead,
  speedReadEnabled = true,
  searchText = "",
  knownIdeas = [],
  onOpenKnownIdea,
}) => {
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [pageSizes, setPageSizes] = useState<Array<PdfPageSize | null>>([]);
  const [pagesReady, setPagesReady] = useState(false);
  const [selectionRange, setSelectionRange] = useState<SelectionCapture | null>(null);
  const [connectHighlight, setConnectHighlight] = useState<Highlight | null>(null);
  const [viewportRange, setViewportRange] = useState({ first: 0, last: 4 });
  const containerRef = useRef<HTMLDivElement>(null);
  const scrollFrameRef = useRef<number | null>(null);
  const restoreFrameRef = useRef<number | null>(null);
  const didRestoreRef = useRef(false);
  const lastInitialScrollTopRef = useRef(initialScrollTop);
  const pageTextRef = useRef(new Map<number, string>());
  const currentPageRef = useRef(currentPage);
  const requestedPageRef = useRef(currentPage);
  const totalPagesRef = useRef(0);
  const highlightsRef = useRef(highlights);

  const callbacksRef = useRef<PdfCallbacks>({
    onPageChange,
    onTotalPagesDetected,
    onOutlineLoaded,
    onPageTextLoaded,
    onScrollTopChange,
    onHighlightCreated,
    onHighlightSelected,
    onAnnotationRequested,
    onRecordCreatedFromExcerpt,
    onExcerptAdded,
    onShowNotice,
    onZoomChange,
    onFitWidthChange,
    onSpeedRead,
  });
  callbacksRef.current = {
    onPageChange,
    onTotalPagesDetected,
    onOutlineLoaded,
    onPageTextLoaded,
    onScrollTopChange,
    onHighlightCreated,
    onHighlightSelected,
    onAnnotationRequested,
    onRecordCreatedFromExcerpt,
    onExcerptAdded,
    onShowNotice,
    onZoomChange,
    onFitWidthChange,
    onSpeedRead,
  };
  currentPageRef.current = currentPage;
  totalPagesRef.current = pdfDoc?.numPages ?? 0;
  highlightsRef.current = highlights;

  const fallbackPageSize = pageSizes.find((size) => size !== null) ?? { width: 612, height: 792 };
  const pageLayout = useMemo(
    () => buildPdfPageLayout(pageSizes, fallbackPageSize, zoom),
    [pageSizes, fallbackPageSize, zoom]
  );
  const pageLayoutRef = useRef<PdfPageLayout>(pageLayout);
  pageLayoutRef.current = pageLayout;
  const pageNumbers = useMemo(
    () => Array.from({ length: Math.max(0, pdfDoc?.numPages ?? 0) }, (_, index) => index + 1),
    [pdfDoc]
  );

  useEffect(() => {
    if (!pdfBytes?.byteLength) return;
    let cancelled = false;
    let loadingTask: ReturnType<typeof pdfjsLib.getDocument> | null = null;
    let loadedDoc: pdfjsLib.PDFDocumentProxy | null = null;
    didRestoreRef.current = false;
    pageTextRef.current.clear();
    setPdfDoc(null);
    setPageSizes([]);
    setPagesReady(false);

    const loadPageSizes = async (documentProxy: pdfjsLib.PDFDocumentProxy) => {
      const sizes: Array<PdfPageSize | null> = Array(documentProxy.numPages).fill(null);
      setPageSizes(sizes);
      for (let start = 1; start <= documentProxy.numPages; start += 16) {
        const end = Math.min(documentProxy.numPages, start + 15);
        const batch = await Promise.all(
          Array.from({ length: end - start + 1 }, async (_, index) => {
            const pageNumber = start + index;
            const page = await documentProxy.getPage(pageNumber);
            try {
              const viewport = page.getViewport({ scale: 1 });
              return { pageNumber, size: { width: viewport.width, height: viewport.height } };
            } finally {
              page.cleanup();
            }
          })
        );
        if (cancelled) return;
        for (const item of batch) sizes[item.pageNumber - 1] = item.size;
        setPageSizes([...sizes]);
      }
      if (!cancelled) setPagesReady(true);
    };

    const loadPdf = async () => {
      try {
        loadingTask = pdfjsLib.getDocument({ data: pdfBytes });
        const documentProxy = await loadingTask.promise;
        loadedDoc = documentProxy;
        if (cancelled) return;
        setPdfDoc(documentProxy);
        callbacksRef.current.onTotalPagesDetected(documentProxy.numPages);
        void loadPageSizes(documentProxy).catch((error) => {
          if (!cancelled) {
            console.error("Could not inspect PDF page sizes:", error);
            setPagesReady(true);
          }
        });
        try {
          const rawOutline = await documentProxy.getOutline();
          if (rawOutline && callbacksRef.current.onOutlineLoaded) {
            const parsed = await resolveOutlinePageNumbers(documentProxy, rawOutline);
            if (!cancelled) callbacksRef.current.onOutlineLoaded(parsed);
          }
        } catch (error) {
          console.warn("Could not extract PDF outline:", error);
        }
      } catch (error) {
        if (!cancelled) {
          console.error("Error loading PDF document:", error);
          callbacksRef.current.onShowNotice(`Failed to render PDF: ${(error as Error)?.message || error}`);
        }
      }
    };

    void loadPdf();
    return () => {
      cancelled = true;
      const teardown = loadedDoc?.destroy?.() || loadingTask?.destroy?.();
      void teardown?.catch?.(() => {});
      if (scrollFrameRef.current !== null) cancelAnimationFrame(scrollFrameRef.current);
      if (restoreFrameRef.current !== null) cancelAnimationFrame(restoreFrameRef.current);
    };
  }, [pdfBytes]);

  const handleScroll = useCallback(() => {
    const container = containerRef.current;
    if (!container || scrollFrameRef.current !== null) return;
    scrollFrameRef.current = requestAnimationFrame(() => {
      scrollFrameRef.current = null;
      if (!containerRef.current) return;
      const { scrollTop, clientHeight } = containerRef.current;
      const layout = pageLayoutRef.current;
      setViewportRange(visiblePdfPageRange(layout, scrollTop, clientHeight));
      const activePage = mostVisiblePdfPage(layout, scrollTop, clientHeight);
      if (activePage !== currentPageRef.current) {
        currentPageRef.current = activePage;
        requestedPageRef.current = activePage;
        callbacksRef.current.onPageChange(activePage);
        const pageText = pageTextRef.current.get(activePage);
        if (pageText !== undefined) callbacksRef.current.onPageTextLoaded?.(pageText, activePage);
      }
      callbacksRef.current.onScrollTopChange?.(scrollTop);
    });
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    container.addEventListener("scroll", handleScroll, { passive: true });
    return () => container.removeEventListener("scroll", handleScroll);
  }, [handleScroll]);

  useEffect(() => {
    if (!pdfDoc || !pagesReady || didRestoreRef.current) return;
    didRestoreRef.current = true;
    const pageTop = pageLayout.tops[Math.max(0, Math.min(pageLayout.tops.length - 1, currentPage - 1))] ?? 0;
    const target = initialScrollTop > 0 ? initialScrollTop : pageTop;
    restoreFrameRef.current = requestAnimationFrame(() => {
      restoreFrameRef.current = null;
      if (containerRef.current) containerRef.current.scrollTop = target;
      handleScroll();
    });
  }, [pdfDoc, pagesReady, pageLayout, currentPage, initialScrollTop, handleScroll]);

  useEffect(() => {
    if (lastInitialScrollTopRef.current === initialScrollTop) return;
    lastInitialScrollTopRef.current = initialScrollTop;
    if (!didRestoreRef.current || !containerRef.current) return;
    containerRef.current.scrollTop = initialScrollTop;
    handleScroll();
  }, [initialScrollTop, handleScroll]);

  useEffect(() => {
    if (!pdfDoc || !pagesReady || currentPage < 1 || currentPage > pageLayout.tops.length) return;
    if (requestedPageRef.current === currentPage) return;
    requestedPageRef.current = currentPage;
    const target = Math.max(0, pageLayout.tops[currentPage - 1] - PDF_SURFACE_PADDING);
    containerRef.current?.scrollTo({ top: target, behavior: "auto" });
    handleScroll();
  }, [currentPage, pdfDoc, pagesReady, pageLayout, handleScroll]);

  const jumpToPage = useCallback((pageNumber: number) => {
    const page = Math.min(Math.max(1, pageNumber), totalPagesRef.current);
    requestedPageRef.current = page;
    currentPageRef.current = page;
    callbacksRef.current.onPageChange(page);
    const top = pageLayoutRef.current.tops[page - 1];
    if (top !== undefined) containerRef.current?.scrollTo({ top: Math.max(0, top - PDF_SURFACE_PADDING) });
  }, []);

  const handlePageTextLoaded = useCallback((page: number, text: string) => {
    pageTextRef.current.set(page, text);
    if (page === currentPageRef.current) callbacksRef.current.onPageTextLoaded?.(text, page);
  }, []);

  const clearSelection = useCallback(() => {
    setSelectionRange(null);
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed) selection.removeAllRanges();
  }, []);

  const handleMouseUp = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement | null)?.closest?.(".floating-selection-toolbar")) return;
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !selection.toString().trim()) {
      setSelectionRange(null);
      return;
    }
    const range = selection.getRangeAt(0);
    const startPage = (range.startContainer instanceof Element
      ? range.startContainer
      : range.startContainer.parentElement)?.closest<HTMLElement>("[data-page-number]");
    const endPage = (range.endContainer instanceof Element
      ? range.endContainer
      : range.endContainer.parentElement)?.closest<HTMLElement>("[data-page-number]");
    if (!startPage || startPage !== endPage) {
      setSelectionRange(null);
      return;
    }
    const pageNumber = Number(startPage.dataset.pageNumber);
    const pageRect = startPage.getBoundingClientRect();
    const rangeRect = range.getBoundingClientRect();
    const clientRects = range.getClientRects();
    const rects: PassageRect[] = [];
    for (let index = 0; index < clientRects.length; index += 1) {
      const rect = clientRects[index];
      if (rect.width <= 0 && rect.height <= 0) continue;
      rects.push({
        left: (rect.left - pageRect.left) / zoom,
        top: (rect.top - pageRect.top) / zoom,
        width: rect.width / zoom,
        height: rect.height / zoom,
      });
    }
    setSelectionRange({
      text: selection.toString(),
      rects,
      pageNumber,
      toolbarPos: {
        top: rangeRect.top - pageRect.top,
        left: rangeRect.left - pageRect.left + rangeRect.width / 2 - 120,
      },
    });
  }, [zoom]);

  const ensureHighlight = useCallback(async (type: HighlightType, annotationContent?: string | null) => {
    const selection = selectionRange;
    if (!selection) return null;
    const identity = { attachmentId, page: selection.pageNumber, text: selection.text };
    const existing = findExistingHighlight(highlightsRef.current, identity);
    if (existing) return existing;
    const highlight = await readerApi.createHighlight({
      attachment_id: attachmentId,
      page_number: selection.pageNumber,
      selected_text: selection.text,
      anchor_data: createAnchorData({
        rects: selection.rects,
        pageNumber: selection.pageNumber,
        text: selection.text,
      }),
      highlight_type: type,
      annotation_content: annotationContent || null,
    });
    callbacksRef.current.onHighlightCreated(highlight);
    return highlight;
  }, [attachmentId, selectionRange]);

  const runSelectionAction = useCallback(async (action: () => Promise<void>) => {
    if (!selectionRange) return;
    try {
      await action();
      clearSelection();
    } catch (error) {
      console.error("Reader selection action failed:", error);
      callbacksRef.current.onShowNotice(`Selection action failed: ${(error as Error)?.message || error}`);
    }
  }, [clearSelection, selectionRange]);

  const onHighlight = useCallback((type: HighlightType) => {
    void runSelectionAction(async () => {
      const highlight = await ensureHighlight(type);
      if (highlight) callbacksRef.current.onShowNotice(`Highlighted passage as "${type}"`);
    });
  }, [ensureHighlight, runSelectionAction]);
  const onAddNote = useCallback(() => {
    void runSelectionAction(async () => {
      const highlight = await ensureHighlight(annotationType || "insight");
      if (highlight) callbacksRef.current.onAnnotationRequested?.(highlight.id);
    });
  }, [annotationType, ensureHighlight, runSelectionAction]);
  const onAddToNotes = useCallback(() => {
    void runSelectionAction(async () => {
      const highlight = await ensureHighlight(annotationType || "insight");
      if (highlight) await callbacksRef.current.onExcerptAdded?.(highlight);
    });
  }, [annotationType, ensureHighlight, runSelectionAction]);
  const onExcerpt = useCallback(() => {
    void runSelectionAction(async () => {
      const selection = selectionRange;
      if (!selection) return;
      if (findExistingHighlight(highlightsRef.current, {
        attachmentId,
        page: selection.pageNumber,
        text: selection.text,
      })) {
        callbacksRef.current.onShowNotice("Excerpt already captured");
        return;
      }
      const highlight = await ensureHighlight(annotationType || "important");
      if (highlight) callbacksRef.current.onShowNotice("Excerpt captured from this passage");
    });
  }, [annotationType, attachmentId, ensureHighlight, runSelectionAction, selectionRange]);
  const onConnectExcerpt = useCallback(() => {
    void runSelectionAction(async () => {
      const highlight = await ensureHighlight("important");
      if (highlight) setConnectHighlight(highlight);
    });
  }, [ensureHighlight, runSelectionAction]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (
        target?.getAttribute("role") === "separator" ||
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target?.isContentEditable ||
        target?.closest('button, a, [role="button"]') ||
        target?.closest('[role="dialog"]')
      ) return;
      if ((event.key === "ArrowLeft" || event.key === "PageUp") && currentPageRef.current > 1) {
        event.preventDefault();
        jumpToPage(currentPageRef.current - 1);
      } else if (
        (event.key === "ArrowRight" || event.key === "PageDown" || event.key === " ") &&
        currentPageRef.current < totalPagesRef.current
      ) {
        event.preventDefault();
        jumpToPage(currentPageRef.current + 1);
      } else if (event.key === "+" || event.key === "=") {
        event.preventDefault();
        callbacksRef.current.onZoomChange(Math.min(2.5, +(zoom + 0.15).toFixed(2)));
        callbacksRef.current.onFitWidthChange(false);
      } else if (event.key === "-" || event.key === "_") {
        event.preventDefault();
        callbacksRef.current.onZoomChange(Math.max(0.6, +(zoom - 0.15).toFixed(2)));
        callbacksRef.current.onFitWidthChange(false);
      } else if (event.key === "0") {
        event.preventDefault();
        callbacksRef.current.onFitWidthChange(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [jumpToPage, zoom]);

  useEffect(() => setSelectionRange(null), [zoom, pdfBytes]);

  const resizeObserverRef = useRef<ResizeObserver | null>(null);
  const firstPageWidth = pageSizes[currentPage - 1]?.width ?? fallbackPageSize.width;
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !fitWidth || firstPageWidth <= 0 || typeof ResizeObserver === "undefined") return;
    let timer: number | null = null;
    const fit = () => {
      if (document.body.classList.contains("reader-is-resizing")) return;
      const styles = window.getComputedStyle(container);
      const padding = (Number.parseFloat(styles.paddingLeft) || 0) + (Number.parseFloat(styles.paddingRight) || 0);
      const available = container.clientWidth - padding - 38;
      if (available <= 0) return;
      const next = Math.min(2.5, Math.max(0.6, +(available / firstPageWidth).toFixed(2)));
      if (Math.abs(next - zoom) > 0.02) callbacksRef.current.onZoomChange(next);
    };
    const observer = new ResizeObserver(() => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(fit, 140);
    });
    resizeObserverRef.current = observer;
    observer.observe(container);
    fit();
    return () => {
      observer.disconnect();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [fitWidth, firstPageWidth, zoom]);

  const markers = useMemo(() => highlights.filter((item) => !item.is_stale), [highlights]);
  const renderedPages = pageNumbers.slice(viewportRange.first, viewportRange.last + 1);
  const pageSurfaceStyle = { height: Math.max(0, pageLayout.totalHeight), width: "100%" } as const;

  return (
    <div
      className={`reader-viewport pdf-continuous-viewport${isDistractionFree ? " distraction-free" : ""}`}
      ref={containerRef}
      onMouseUp={handleMouseUp}
      aria-label="Continuous PDF pages"
    >
      {!pdfDoc && <div className="pdf-page-loading" role="status">Loading pages…</div>}
      {pdfDoc && markers.length > 0 && (
        <div className="pdf-highlight-scrollbar" aria-label="Highlight positions">
          <div className="pdf-highlight-scrollbar-track">
            {markers.map((highlight) => (
              <button
                key={highlight.id}
                type="button"
                className={`pdf-highlight-scrollbar-marker type-${highlight.highlight_type}`}
                style={{ top: `${((highlight.page_number - 1) / Math.max(1, pdfDoc.numPages - 1)) * 100}%` }}
                onClick={() => jumpToPage(highlight.page_number)}
                aria-label={`Jump to ${highlight.highlight_type} highlight on page ${highlight.page_number}`}
                title={`Page ${highlight.page_number}: ${highlight.selected_text.slice(0, 80)}`}
              />
            ))}
          </div>
        </div>
      )}
      {pdfDoc && (
        <div className="pdf-continuous-surface" style={pageSurfaceStyle}>
          {renderedPages.map((pageNumber) => {
            const index = pageNumber - 1;
            const size = pageSizes[index] ?? fallbackPageSize;
            const pageHighlights = highlights.filter((item) => item.page_number === pageNumber);
            const top = pageLayout.tops[index] ?? PDF_SURFACE_PADDING;
            const height = pageLayout.heights[index] ?? size.height * zoom;
            return (
              <div
                key={pageNumber}
                className="pdf-continuous-slot"
                style={{ top, height, width: size.width * zoom }}
              >
                <PdfPageLayer
                  pdfDoc={pdfDoc}
                  pageNumber={pageNumber}
                  pageSize={size}
                  scale={zoom}
                  highlights={pageHighlights}
                  selectedHighlightId={selectedHighlightId}
                  recallMode={recallMode}
                  revealedHighlightIds={revealedHighlightIds}
                  onRevealHighlight={onRevealHighlight}
                  searchText={searchText}
                  knownIdeas={knownIdeas}
                  onOpenKnownIdea={onOpenKnownIdea}
                  selectionRange={selectionRange}
                  annotationType={annotationType}
                  speedReadEnabled={speedReadEnabled}
                  callbacksRef={callbacksRef}
                  onHighlight={onHighlight}
                  onAddNote={onAddNote}
                  onAddToNotes={onAddToNotes}
                  onExcerpt={onExcerpt}
                  onConnectExcerpt={onConnectExcerpt}
                  onClearSelection={clearSelection}
                  onSelectionTextLoaded={handlePageTextLoaded}
                />
              </div>
            );
          })}
        </div>
      )}
      {connectHighlight && (
        <ConnectExcerptModal
          highlight={connectHighlight}
          documentTitle={documentTitle}
          onClose={() => setConnectHighlight(null)}
          onRecordCreated={(recordId) => callbacksRef.current.onRecordCreatedFromExcerpt?.(recordId)}
          onShowNotice={onShowNotice}
        />
      )}
    </div>
  );
};
