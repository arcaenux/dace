import {
  FC,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { listen } from "@tauri-apps/api/event";
import {
  Crosshair,
  Focus,
  History,
  ListTree,
  Map as MapIcon,
  Maximize2,
  Minus,
  Plus,
  Route,
  Search,
  SlidersHorizontal,
  Sprout,
  Undo2,
  Wand2,
  X,
} from "lucide-react";
import type { GraphEdge, KnowledgeGraphData } from "../knowledge/types";
import * as api from "../knowledge/knowledgeApi";
import { stripMarkdownPreview } from "../knowledge/markdownFormat";
import { useDismissable } from "../core/useDismissable";
import { isTauriEnvironment } from "../focus/tauriWindow";
import { useSettings } from "../settings/SettingsContext";
import { resolveFontStacks } from "../settings/fonts";
import {
  DEFAULT_GRAPH_FILTERS,
  EDGE_CATEGORIES,
  classifyEdge,
  computeTimelineBounds,
  filterGraphNodes,
  findExplicitPaths,
  nodeKind,
  searchGraphNodes,
  type EdgeCategory,
  type GraphFilters,
  type SuggestionAvailability,
} from "./graphModel";
import {
  ZOOM_LIMITS,
  boundsOf,
  centerCameraOn,
  computeAtlasLayout,
  computeHierarchyLayout,
  computeIslandFrames,
  computeTimelineLayout,
  fitCamera,
  isEmptyBounds,
  isolatedBlockBounds,
  prepareLayoutInput,
  rearrangeIsland,
  reconcileAtlasLayout,
  type Bounds,
  type Insets,
  type Camera,
  type IslandFrame,
  type LayoutInput,
  type Point,
  type StoredPosition,
} from "./graphLayout";
import { buildScene, type GraphMode, type Scene } from "./graphScene";
import { drawGraph, drawMinimap, hitTestEdge, hitTestNode, type MinimapTransform } from "./graphRenderer";
import { readGraphPalette, KIND_INFO, type GraphPalette } from "./graphTheme";
import { loadGraphPositions, saveGraphPositions } from "./graphApi";
import { EdgeInspector, NodeInspector, PathInspector, CategorySwatch } from "./GraphInspector";
import { GraphTend } from "./GraphTend";
import { computeInsights } from "./graphInsights";
import { GraphViewPanel } from "./GraphViewPanel";

interface KnowledgeGraphViewProps {
  onOpenRecordInDesk: (recordId: string) => void;
  onShowNotice: (msg: string) => void;
  /** Compact neighbourhood view for a side rail; hides the workspace chrome. */
  embedded?: boolean;
  /** Note to select and centre when the graph opens. */
  focusRecordId?: string | null;
}

const FILTERS_KEY = "dace.connections.view.v1";

const MODES: Array<{ value: GraphMode; label: string; hint: string; Icon: typeof MapIcon }> = [
  { value: "atlas", label: "Atlas", hint: "Every note, grouped into islands of linked notes", Icon: MapIcon },
  { value: "focus", label: "Focus", hint: "One note and its neighbours, level by level", Icon: Focus },
  { value: "path", label: "Path", hint: "How two notes connect through saved links", Icon: Route },
  { value: "structure", label: "Structure", hint: "Parent and child notes from structural links", Icon: ListTree },
  { value: "timeline", label: "Timeline", hint: "Notes and links in the order they were made", Icon: History },
];

function loadFilters(): GraphFilters {
  try {
    const raw = JSON.parse(window.localStorage.getItem(FILTERS_KEY) || "null") as Partial<GraphFilters> | null;
    if (!raw) return DEFAULT_GRAPH_FILTERS;
    return {
      ...DEFAULT_GRAPH_FILTERS,
      ...raw,
      categories: { ...DEFAULT_GRAPH_FILTERS.categories, ...(raw.categories ?? {}) },
      nodeKinds: { ...DEFAULT_GRAPH_FILTERS.nodeKinds, ...(raw.nodeKinds ?? {}) },
    };
  } catch {
    return DEFAULT_GRAPH_FILTERS;
  }
}

const prefersReducedMotion = () =>
  typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

const shortDate = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });

interface GraphState {
  data: KnowledgeGraphData;
  input: LayoutInput;
}

interface DragState {
  kind: "node" | "pan" | "minimap";
  nodeIds: string[];
  startX: number;
  startY: number;
  startCamera: Camera;
  startPositions: Map<string, Point>;
  moved: boolean;
  hitNodeId: string | null;
}

export const KnowledgeGraphView: FC<KnowledgeGraphViewProps> = ({
  onOpenRecordInDesk,
  onShowNotice,
  embedded = false,
  focusRecordId = null,
}) => {
  const { settings } = useSettings();
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const minimapRef = useRef<HTMLCanvasElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchWrapRef = useRef<HTMLDivElement>(null);

  // ---- Data ---------------------------------------------------------------
  const [graph, setGraph] = useState<GraphState>(() => ({
    data: { nodes: [], edges: [] },
    input: prepareLayoutInput([], []),
  }));
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const atlasRef = useRef<Map<string, StoredPosition>>(new Map());
  const [atlasVersion, setAtlasVersion] = useState(0);
  const { data, input } = graph;
  const nodesById = useMemo(() => new Map(data.nodes.map((node) => [node.id, node])), [data.nodes]);

  // ---- View state ---------------------------------------------------------
  const [mode, setMode] = useState<GraphMode>(embedded ? "focus" : "atlas");
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [focusRootId, setFocusRootId] = useState<string | null>(embedded ? focusRecordId : null);
  const [focusDepth, setFocusDepth] = useState(1);
  const [hideOthers, setHideOthers] = useState(embedded);
  const [pathFrom, setPathFrom] = useState<string | null>(null);
  const [pathTo, setPathTo] = useState<string | null>(null);
  const [picking, setPicking] = useState<"from" | "to" | null>("from");
  const [routeIndex, setRouteIndex] = useState(0);
  const [filters, setFilters] = useState<GraphFilters>(loadFilters);
  const [isolateKey, setIsolateKey] = useState<string | null>(null);
  const [timelineCursor, setTimelineCursor] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [activeResult, setActiveResult] = useState(0);
  const [panel, setPanel] = useState<"view" | "arrange" | null>(null);
  const [tendOpen, setTendOpen] = useState(false);
  const [undoSnapshot, setUndoSnapshot] = useState<Map<string, StoredPosition> | null>(null);

  useDismissable(searchOpen && query.trim().length > 0, () => setSearchOpen(false), searchWrapRef, {
    group: "graph-dropdown",
    restoreFocus: false,
  });
  // Popovers close on Esc or an outside click; the anchor holds both the
  // toggle button and the popover, so the toggle keeps working.
  const viewAnchorRef = useRef<HTMLDivElement>(null);
  const arrangeAnchorRef = useRef<HTMLDivElement>(null);
  useDismissable(panel === "view", () => setPanel(null), viewAnchorRef, { group: "graph-popover", restoreFocus: false });
  useDismissable(panel === "arrange", () => setPanel(null), arrangeAnchorRef, { group: "graph-popover", restoreFocus: false });

  useEffect(() => {
    try {
      window.localStorage.setItem(FILTERS_KEY, JSON.stringify(filters));
    } catch {
      // Remembering filters is optional.
    }
  }, [filters]);

  const availability: SuggestionAvailability = useMemo(
    () => ({ lexical: settings.knowledge.linkSuggestions !== "off", semantic: settings.extras.relatedByMeaning }),
    [settings.knowledge.linkSuggestions, settings.extras.relatedByMeaning]
  );

  // ---- Rendering refs -----------------------------------------------------
  const cameraRef = useRef<Camera>({ x: 0, y: 0, zoom: 1 });
  const sizeRef = useRef({ width: 0, height: 0, dpr: 1 });
  const displayRef = useRef<Map<string, Point>>(atlasRef.current);
  const hoveredRef = useRef<string | null>(null);
  const framesRef = useRef<{ dirty: boolean; islands: IslandFrame[]; block: { bounds: Bounds; count: number } | null }>({
    dirty: true,
    islands: [],
    block: null,
  });
  const paletteRef = useRef<GraphPalette | null>(null);
  const rafRef = useRef<number | null>(null);
  const cameraAnimRef = useRef<number | null>(null);
  const positionAnimRef = useRef<number | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const minimapTransformRef = useRef<MinimapTransform | null>(null);
  const atlasCameraRef = useRef<Camera | null>(null);
  const fittedRef = useRef(false);
  const familyRef = useRef<"atlas" | "structure" | "timeline">("atlas");

  // Labels follow the Interface font and edge tags the Code font.
  const fontStacks = resolveFontStacks(settings.appearance);
  const labelFont = fontStacks.interface;
  const monoFont = fontStacks.code;

  // ---- Persistence --------------------------------------------------------
  const persist = useCallback(
    (ids: Iterable<string> | "all") => {
      const positions = atlasRef.current;
      const changes = new Map<string, StoredPosition>();
      if (ids === "all") positions.forEach((point, id) => changes.set(id, point));
      else for (const id of ids) {
        const point = positions.get(id);
        if (point) changes.set(id, point);
      }
      if (changes.size === 0) return;
      saveGraphPositions(changes, ids === "all").catch((error) => {
        console.warn("[Connections] Could not save the layout:", error);
        onShowNotice("Could not save the Connections layout");
      });
    },
    [onShowNotice]
  );

  // ---- Loading ------------------------------------------------------------
  const loadGraph = useCallback(
    async (initial: boolean) => {
      try {
        const [nextData, saved] = await Promise.all([
          api.getKnowledgeGraph(),
          initial ? loadGraphPositions().catch(() => new Map<string, StoredPosition>()) : Promise.resolve(null),
        ]);
        const nextInput = prepareLayoutInput(nextData.nodes, nextData.edges);
        const result = reconcileAtlasLayout(nextInput, saved ?? atlasRef.current);
        atlasRef.current = result.positions;
        setGraph({ data: nextData, input: nextInput });
        setAtlasVersion((version) => version + 1);
        if (result.changed.size > 0) persist(result.changed.size === result.positions.size ? "all" : result.changed);
        setStatus("ready");
      } catch (error) {
        console.error("[Connections] Failed to load graph data:", error);
        setStatus("error");
        onShowNotice("Could not load Connections from the local library");
      }
    },
    [onShowNotice, persist]
  );

  useEffect(() => {
    void loadGraph(true);
  }, [loadGraph]);

  // Background suggestion and index work refreshes the graph in place.
  useEffect(() => {
    if (!isTauriEnvironment()) return;
    let disposed = false;
    let timer: number | undefined;
    const stops: Array<() => void> = [];
    const scheduleReload = () => {
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (!disposed) void loadGraph(false);
      }, 250);
    };
    void Promise.all([
      listen("dace:link-suggestions-updated", scheduleReload),
      listen("dace:semantic-index-updated", scheduleReload),
    ]).then((listeners) => {
      if (disposed) listeners.forEach((stop) => stop());
      else stops.push(...listeners);
    });
    return () => {
      disposed = true;
      if (timer !== undefined) window.clearTimeout(timer);
      stops.forEach((stop) => stop());
    };
  }, [loadGraph]);

  // ---- Derived view -------------------------------------------------------
  const modeLayout = useMemo(() => {
    if (mode === "structure") return computeHierarchyLayout(data.nodes, data.edges, input);
    if (mode === "timeline") return computeTimelineLayout(data.nodes, data.edges, input);
    return null;
  }, [mode, data, input]);

  const timeline = useMemo(() => (mode === "timeline" ? computeTimelineBounds(data.nodes, data.edges) : null), [mode, data]);

  const islandIdsOf = useCallback(
    (id: string): string[] => {
      const index = input.components.componentByNode.get(id);
      return index === undefined ? [id] : input.components.components[index];
    },
    [input]
  );

  const isolateIds = useMemo(() => {
    if (!isolateKey) return null;
    const ids = input.components.components.find((component) => component[0] === isolateKey);
    return ids ? new Set(ids) : null;
  }, [isolateKey, input]);

  const routes = useMemo(
    () => (mode === "path" && pathFrom && pathTo ? findExplicitPaths(data.nodes, data.edges, pathFrom, pathTo, 3) : []),
    [mode, pathFrom, pathTo, data]
  );
  const route = routes[routeIndex] ?? routes[0] ?? null;

  const visibleForSearch = useMemo(() => filterGraphNodes(data.nodes, { ...filters }), [data.nodes, filters]);
  const searchResults = useMemo(
    () => (query.trim() ? searchGraphNodes(data.nodes, query, 30) : []),
    [data.nodes, query]
  );
  const searchMatchIds = useMemo(() => new Set(searchResults.map((result) => result.node.id)), [searchResults]);

  const scene: Scene = useMemo(
    () =>
      buildScene({
        data,
        input,
        filters,
        availability,
        mode,
        selectedNodeId,
        selectedEdgeId,
        focus: { rootId: focusRootId, depth: focusDepth, hideOthers },
        path: { from: pathFrom, to: pathTo, nodeIds: route?.nodeIds ?? [], edgeIds: route?.edges.map((edge) => edge.id) ?? [] },
        searchMatchIds,
        isolateIds,
        modeLayout,
        timelineCursor,
      }),
    [data, input, filters, availability, mode, selectedNodeId, selectedEdgeId, focusRootId, focusDepth, hideOthers, pathFrom, pathTo, route, searchMatchIds, isolateIds, modeLayout, timelineCursor]
  );
  const sceneRef = useRef(scene);
  sceneRef.current = scene;

  // What the map means: ranked suggestions, unlinked notes, keystones, island names.
  const insights = useMemo(
    () => computeInsights(data.nodes, data.edges, { semanticThreshold: filters.semanticThreshold, availability }),
    [data, filters.semanticThreshold, availability]
  );
  const islandNamesRef = useRef<Map<string, string>>(new Map());
  islandNamesRef.current = useMemo(() => new Map(insights.islands.map((island) => [island.key, island.title])), [insights]);
  const inputRef = useRef(input);
  inputRef.current = input;
  const selectedNodeIdRef = useRef(selectedNodeId);
  selectedNodeIdRef.current = selectedNodeId;
  const selectedEdgeIdRef = useRef(selectedEdgeId);
  selectedEdgeIdRef.current = selectedEdgeId;

  // ---- Drawing ------------------------------------------------------------
  const draw = useCallback(() => {
    rafRef.current = null;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const { width, height, dpr } = sizeRef.current;
    if (width === 0 || height === 0) return;
    if (!paletteRef.current) paletteRef.current = readGraphPalette();
    const palette = paletteRef.current;
    const currentScene = sceneRef.current;
    const frames = framesRef.current;
    if (frames.dirty) {
      frames.islands = currentScene.showIslands ? computeIslandFrames(inputRef.current, displayRef.current) : [];
      const block = currentScene.showIslands ? isolatedBlockBounds(inputRef.current, displayRef.current) : null;
      const isolatedCount = inputRef.current.components.components.filter((ids) => ids.length === 1).length;
      frames.block = block ? { bounds: block, count: isolatedCount } : null;
      frames.dirty = false;
    }
    let timeCursorX: number | null = null;
    let timeCursorLabel: string | null = null;
    if (modeLayoutRef.current?.timeScale && timelineCursorRef.current !== null) {
      const scale = modeLayoutRef.current.timeScale;
      timeCursorX = scale.x0 + ((timelineCursorRef.current - scale.min) / Math.max(1, scale.max - scale.min)) * (scale.x1 - scale.x0);
      timeCursorLabel = shortDate.format(timelineCursorRef.current);
    }
    drawGraph({
      ctx,
      width,
      height,
      dpr,
      camera: cameraRef.current,
      palette,
      fonts: { label: labelFontRef.current, mono: monoFontRef.current },
      scene: currentScene,
      positions: displayRef.current,
      hoveredId: hoveredRef.current,
      islands: frames.islands,
      islandNames: islandNamesRef.current,
      isolatedBlock: isolateIdsRef.current ? null : frames.block,
      modeLayout: modeLayoutRef.current,
      timeCursorX,
      timeCursorLabel,
    });
    const minimap = minimapRef.current;
    const minimapCtx = minimap?.getContext("2d");
    if (minimap && minimapCtx) {
      const mw = minimap.clientWidth;
      const mh = minimap.clientHeight;
      if (minimap.width !== Math.round(mw * dpr)) minimap.width = Math.round(mw * dpr);
      if (minimap.height !== Math.round(mh * dpr)) minimap.height = Math.round(mh * dpr);
      minimapTransformRef.current = drawMinimap(minimapCtx, mw, mh, dpr, currentScene, displayRef.current, cameraRef.current, width, height, palette);
      // The minimap only earns its space when part of the graph is off screen.
      const camera = cameraRef.current;
      let offscreen = false;
      for (const node of currentScene.nodes) {
        const point = displayRef.current.get(node.id);
        if (!point) continue;
        const sx = point.x * camera.zoom + camera.x;
        const sy = point.y * camera.zoom + camera.y;
        if (sx < 0 || sy < 0 || sx > width || sy > height) {
          offscreen = true;
          break;
        }
      }
      const idle = offscreen ? "0" : "1";
      if (minimap.dataset.idle !== idle) minimap.dataset.idle = idle;
    }
  }, []);

  const scheduleDraw = useCallback(() => {
    if (rafRef.current === null) rafRef.current = requestAnimationFrame(draw);
  }, [draw]);

  // Values the draw loop reads without re-creating it.
  const labelFontRef = useRef(labelFont);
  labelFontRef.current = labelFont;
  const monoFontRef = useRef(monoFont);
  monoFontRef.current = monoFont;
  const modeLayoutRef = useRef(modeLayout);
  modeLayoutRef.current = modeLayout;
  const timelineCursorRef = useRef(timelineCursor);
  timelineCursorRef.current = timelineCursor;
  const isolateIdsRef = useRef(isolateIds);
  isolateIdsRef.current = isolateIds;

  useEffect(() => {
    framesRef.current.dirty = true;
    scheduleDraw();
  }, [scene, scheduleDraw]);

  useEffect(() => {
    paletteRef.current = null;
    scheduleDraw();
  }, [settings.appearance.colorMode, labelFont, monoFont, scheduleDraw]);

  useEffect(
    () => () => {
      // Reset the ids too: a stale id would stop scheduleDraw from ever
      // scheduling again after a remount (React StrictMode does one).
      for (const ref of [rafRef, cameraAnimRef, positionAnimRef]) {
        if (ref.current !== null) cancelAnimationFrame(ref.current);
        ref.current = null;
      }
    },
    []
  );

  // Canvas size follows the container.
  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;
    const resize = () => {
      const rect = container.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const previous = sizeRef.current;
      sizeRef.current = { width: rect.width, height: rect.height, dpr };
      canvas.width = Math.round(rect.width * dpr);
      canvas.height = Math.round(rect.height * dpr);
      // Keep the same world point in the middle when the panel resizes.
      if (previous.width > 0) {
        const camera = cameraRef.current;
        camera.x += (rect.width - previous.width) / 2;
        camera.y += (rect.height - previous.height) / 2;
      }
      scheduleDraw();
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(container);
    return () => observer.disconnect();
  }, [scheduleDraw]);

  // ---- Camera -------------------------------------------------------------
  const animateCamera = useCallback(
    (target: Camera, duration = 380) => {
      if (cameraAnimRef.current !== null) cancelAnimationFrame(cameraAnimRef.current);
      const { width, height } = sizeRef.current;
      if (prefersReducedMotion() || width === 0) {
        cameraRef.current = target;
        scheduleDraw();
        return;
      }
      const from = { ...cameraRef.current };
      const centerOf = (camera: Camera) => ({ x: (width / 2 - camera.x) / camera.zoom, y: (height / 2 - camera.y) / camera.zoom });
      const a = centerOf(from);
      const b = centerOf(target);
      const start = performance.now();
      const step = (now: number) => {
        const t = Math.min(1, (now - start) / duration);
        const k = ease(t);
        const zoom = from.zoom * Math.pow(target.zoom / from.zoom, k);
        const cx = a.x + (b.x - a.x) * k;
        const cy = a.y + (b.y - a.y) * k;
        cameraRef.current = { x: width / 2 - cx * zoom, y: height / 2 - cy * zoom, zoom };
        draw();
        cameraAnimRef.current = t < 1 ? requestAnimationFrame(step) : null;
      };
      cameraAnimRef.current = requestAnimationFrame(step);
    },
    [draw, scheduleDraw]
  );

  /**
   * Space the floating chrome takes on each side, measured from the DOM so
   * fitted notes land in the open canvas, not under the rail, toolbar,
   * status bar or inspector.
   */
  const overlayInsets = useCallback((): Insets => {
    const pad = embedded ? 24 : 40;
    const container = containerRef.current;
    if (!container || embedded) return { top: pad, right: pad, bottom: pad, left: pad };
    const box = container.getBoundingClientRect();
    const edge = (selector: string) => container.querySelector(selector)?.getBoundingClientRect() ?? null;
    const toolbar = edge(".cx-toolbar");
    const status = edge(".cx-status") ?? edge(".cx-controls");
    const inspector = edge(".cx-inspector");
    const wantsInspector = Boolean(selectedNodeIdRef.current || selectedEdgeIdRef.current) || mode === "path";
    return {
      top: Math.max(pad, (toolbar ? toolbar.bottom - box.top : 0) + 56),
      left: Math.max(pad, (toolbar ? toolbar.left - box.left : 0) + 8),
      bottom: Math.max(pad, status ? box.bottom - status.top + 24 : 0),
      right: inspector ? box.right - inspector.left + 24 : wantsInspector && box.width > 900 ? 380 : pad,
    };
  }, [embedded, mode]);

  const fitTo = useCallback(
    (bounds: Bounds, animate = true, maxZoom = 1.2) => {
      const { width, height } = sizeRef.current;
      if (isEmptyBounds(bounds) || width === 0) return;
      const target = fitCamera(bounds, width, height, overlayInsets(), maxZoom);
      if (animate) animateCamera(target);
      else {
        cameraRef.current = target;
        scheduleDraw();
      }
    },
    [animateCamera, overlayInsets, scheduleDraw]
  );

  const fitVisible = useCallback(
    (animate = true, filter?: (id: string) => boolean) => {
      const ids = sceneRef.current.nodes.filter((node) => (filter ? filter(node.id) : node.emphasis !== "faint")).map((node) => node.id);
      fitTo(boundsOf(ids, displayRef.current, inputRef.current, 20), animate);
    },
    [fitTo]
  );

  const flyTo = useCallback(
    (id: string) => {
      const point = displayRef.current.get(id);
      const { width, height } = sizeRef.current;
      if (!point || width === 0) return;
      const inspectorRoom = !embedded && width > 900 ? 360 : 0;
      const zoom = Math.max(0.9, Math.min(cameraRef.current.zoom, 1.4));
      animateCamera(centerCameraOn(point, width - inspectorRoom, height, zoom));
    },
    [animateCamera, embedded]
  );

  const zoomBy = useCallback(
    (factor: number, anchor?: { x: number; y: number }) => {
      const camera = cameraRef.current;
      const { width, height } = sizeRef.current;
      const ax = anchor?.x ?? width / 2;
      const ay = anchor?.y ?? height / 2;
      const zoom = Math.min(ZOOM_LIMITS.max, Math.max(ZOOM_LIMITS.min, camera.zoom * factor));
      const wx = (ax - camera.x) / camera.zoom;
      const wy = (ay - camera.y) / camera.zoom;
      cameraRef.current = { x: ax - wx * zoom, y: ay - wy * zoom, zoom };
      scheduleDraw();
    },
    [scheduleDraw]
  );

  // ---- Positions per mode ---------------------------------------------------
  const transitionPositions = useCallback(
    (target: Map<string, Point>) => {
      if (positionAnimRef.current !== null) cancelAnimationFrame(positionAnimRef.current);
      const from = displayRef.current;
      if (prefersReducedMotion() || from.size === 0 || from === target) {
        displayRef.current = target;
        framesRef.current.dirty = true;
        scheduleDraw();
        return;
      }
      const start = new Map<string, Point>();
      const moving = new Map<string, Point>();
      for (const [id, point] of target) {
        const origin = from.get(id) ?? point;
        start.set(id, { x: origin.x, y: origin.y });
        moving.set(id, { x: origin.x, y: origin.y });
      }
      displayRef.current = moving;
      const began = performance.now();
      const step = (now: number) => {
        const t = Math.min(1, (now - began) / 460);
        const k = ease(t);
        for (const [id, point] of moving) {
          const a = start.get(id) as Point;
          const b = target.get(id) as Point;
          point.x = a.x + (b.x - a.x) * k;
          point.y = a.y + (b.y - a.y) * k;
        }
        framesRef.current.dirty = true;
        if (t < 1) {
          draw();
          positionAnimRef.current = requestAnimationFrame(step);
        } else {
          positionAnimRef.current = null;
          displayRef.current = target;
          draw();
        }
      };
      positionAnimRef.current = requestAnimationFrame(step);
    },
    [draw, scheduleDraw]
  );

  useEffect(() => {
    const family = mode === "structure" || mode === "timeline" ? mode : "atlas";
    const target = modeLayout ? modeLayout.positions : atlasRef.current;
    const changedFamily = familyRef.current !== family;
    if (changedFamily) {
      if (familyRef.current === "atlas") atlasCameraRef.current = { ...cameraRef.current };
      familyRef.current = family;
      transitionPositions(target);
      if (modeLayout) fitTo(modeLayout.bounds, true, 1);
      else if (atlasCameraRef.current) animateCamera(atlasCameraRef.current);
    } else if (positionAnimRef.current === null) {
      displayRef.current = target;
      framesRef.current.dirty = true;
      scheduleDraw();
    }
  }, [mode, modeLayout, atlasVersion, transitionPositions, fitTo, animateCamera, scheduleDraw]);

  // First frame: frame the whole atlas, or the requested note.
  useEffect(() => {
    if (status !== "ready" || fittedRef.current || sizeRef.current.width === 0) return;
    fittedRef.current = true;
    if (focusRecordId && nodesById.has(focusRecordId)) {
      if (embedded) setFocusRootId(focusRecordId);
      else setSelectedNodeId(focusRecordId);
      const point = displayRef.current.get(focusRecordId);
      if (point && !embedded) {
        const { width, height } = sizeRef.current;
        cameraRef.current = centerCameraOn(point, width - (width > 900 ? 360 : 0), height, 1);
        scheduleDraw();
        return;
      }
    }
    requestAnimationFrame(() => fitVisible(false));
  }, [status, focusRecordId, nodesById, embedded, fitVisible, scheduleDraw]);

  // Follow a different note when the Notes selection changes later.
  const lastFocusRecordRef = useRef(focusRecordId);
  useEffect(() => {
    if (status !== "ready" || focusRecordId === lastFocusRecordRef.current) return;
    lastFocusRecordRef.current = focusRecordId;
    if (!focusRecordId || !nodesById.has(focusRecordId)) return;
    if (embedded) setFocusRootId(focusRecordId);
    else {
      setSelectedNodeId(focusRecordId);
      flyTo(focusRecordId);
    }
  }, [focusRecordId, status, nodesById, embedded, flyTo]);

  // Focus and Path frame what they are about.
  useEffect(() => {
    if (mode !== "focus" || !focusRootId) return;
    const id = requestAnimationFrame(() =>
      fitVisible(true, (nodeId) => {
        const node = sceneRef.current.nodeById.get(nodeId);
        return Boolean(node && (node.emphasis === "focus" || node.emphasis === "near" || node.emphasis === "normal"));
      })
    );
    return () => cancelAnimationFrame(id);
  }, [mode, focusRootId, focusDepth, hideOthers, fitVisible]);

  useEffect(() => {
    if (mode !== "path" || !route) return;
    const ids = new Set(route.nodeIds);
    const id = requestAnimationFrame(() => fitVisible(true, (nodeId) => ids.has(nodeId)));
    return () => cancelAnimationFrame(id);
  }, [mode, route, fitVisible]);

  useEffect(() => {
    if (!isolateIds) return;
    const id = requestAnimationFrame(() => fitVisible(true, (nodeId) => isolateIds.has(nodeId)));
    return () => cancelAnimationFrame(id);
  }, [isolateIds, fitVisible]);

  // ---- Selection helpers --------------------------------------------------
  const clearSelection = useCallback(() => {
    setSelectedNodeId(null);
    setSelectedEdgeId(null);
  }, []);

  const changeMode = useCallback(
    (next: GraphMode) => {
      setPanel(null);
      setSelectedEdgeId(null);
      if (next === "focus") {
        setFocusRootId((current) => selectedNodeId ?? current);
      }
      if (next === "path") {
        if (selectedNodeId && !pathFrom) {
          setPathFrom(selectedNodeId);
          setPicking("to");
        } else setPicking(pathFrom ? "to" : "from");
        setRouteIndex(0);
      }
      if (next === "timeline") setTimelineCursor(null);
      setMode(next);
    },
    [selectedNodeId, pathFrom]
  );

  const ensureVisible = useCallback(
    (id: string) => {
      const node = nodesById.get(id);
      if (!node) return;
      const kind = nodeKind(node);
      if (!filters.nodeKinds[kind]) {
        setFilters((current) => ({ ...current, nodeKinds: { ...current.nodeKinds, [kind]: true } }));
        onShowNotice(`Showing ${KIND_INFO[kind].plural.toLowerCase()} again to reach this note`);
      }
      if (isolateIds && !isolateIds.has(id)) setIsolateKey(null);
    },
    [nodesById, filters.nodeKinds, isolateIds, onShowNotice]
  );

  const goTo = useCallback(
    (id: string) => {
      ensureVisible(id);
      setSelectedEdgeId(null);
      if (mode === "focus") {
        setFocusRootId(id);
        setSelectedNodeId(id);
        return;
      }
      if (mode === "path") {
        if (picking === "from") {
          setPathFrom(id);
          setPicking("to");
        } else {
          setPathTo(id);
          // Both ends are chosen: stop waiting for a click.
          setPicking(null);
        }
        setRouteIndex(0);
        return;
      }
      setSelectedNodeId(id);
      requestAnimationFrame(() => flyTo(id));
    },
    [ensureVisible, mode, picking, flyTo]
  );

  const handleNodeClick = useCallback(
    (id: string) => {
      if (mode === "focus") {
        setFocusRootId(id);
        setSelectedNodeId(id);
        setSelectedEdgeId(null);
        return;
      }
      if (mode === "path") {
        goTo(id);
        return;
      }
      setSelectedEdgeId(null);
      setSelectedNodeId(id);
    },
    [mode, goTo]
  );

  // ---- Actions ------------------------------------------------------------
  const handleDecide = useCallback(
    async (edge: GraphEdge, accept: boolean, relationType: string) => {
      try {
        await api.decideLinkSuggestion({ from_id: edge.source, to_id: edge.target }, accept, relationType);
        onShowNotice(accept ? "Link saved" : "Suggestion dismissed");
        if (selectedEdgeId === edge.id) setSelectedEdgeId(null);
        await loadGraph(false);
      } catch (error) {
        console.error("[Connections] Could not update suggestion:", error);
        onShowNotice(String(error).includes("no longer") ? "This suggestion is no longer available" : "Could not update the suggestion");
        await loadGraph(false);
      }
    },
    [loadGraph, onShowNotice, selectedEdgeId]
  );

  const applyAtlas = useCallback(
    (positions: Map<string, StoredPosition>, previous: Map<string, StoredPosition>) => {
      setUndoSnapshot(new Map([...previous].map(([id, point]) => [id, { ...point }])));
      atlasRef.current = positions;
      if (familyRef.current === "atlas") transitionPositions(positions);
      setAtlasVersion((version) => version + 1);
    },
    [transitionPositions]
  );

  const arrangeAll = useCallback(() => {
    setPanel(null);
    const previous = atlasRef.current;
    const result = computeAtlasLayout(input);
    applyAtlas(result.positions, previous);
    persist("all");
    if (mode !== "atlas") setMode("atlas");
    setIsolateKey(null);
    window.setTimeout(() => fitVisible(true), 480);
  }, [input, applyAtlas, persist, mode, fitVisible]);

  const arrangeIsland = useCallback(
    (id: string) => {
      const previous = atlasRef.current;
      const result = rearrangeIsland(input, previous, islandIdsOf(id));
      applyAtlas(result.positions, previous);
      persist(result.changed);
    },
    [input, islandIdsOf, applyAtlas, persist]
  );

  const undoArrange = useCallback(() => {
    if (!undoSnapshot) return;
    atlasRef.current = undoSnapshot;
    if (familyRef.current === "atlas") transitionPositions(undoSnapshot);
    setAtlasVersion((version) => version + 1);
    setUndoSnapshot(null);
    persist("all");
  }, [undoSnapshot, transitionPositions, persist]);

  useEffect(() => {
    if (!undoSnapshot) return;
    const timer = window.setTimeout(() => setUndoSnapshot(null), 12000);
    return () => window.clearTimeout(timer);
  }, [undoSnapshot]);

  const handleCreateNote = async () => {
    try {
      const created = await api.createRecord({ title: "", content: "" });
      onShowNotice("New note created");
      await loadGraph(false);
      onOpenRecordInDesk(created.id);
    } catch (error) {
      console.error("[Connections] Failed to create note:", error);
      onShowNotice("Could not create a note");
    }
  };

  // ---- Pointer input ------------------------------------------------------
  const localPoint = (event: { clientX: number; clientY: number }) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    return { x: event.clientX - (rect?.left ?? 0), y: event.clientY - (rect?.top ?? 0) };
  };

  const canDragNodes = mode === "atlas" || mode === "focus" || mode === "path";

  const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0) return;
    containerRef.current?.focus({ preventScroll: true });
    if (cameraAnimRef.current !== null) {
      cancelAnimationFrame(cameraAnimRef.current);
      cameraAnimRef.current = null;
    }
    const point = localPoint(event);
    const hit = hitTestNode(sceneRef.current, displayRef.current, cameraRef.current, point.x, point.y);
    const nodeIds = hit && canDragNodes && positionAnimRef.current === null ? (event.shiftKey ? islandIdsOf(hit) : [hit]) : [];
    const startPositions = new Map<string, Point>();
    for (const id of nodeIds) {
      const position = atlasRef.current.get(id);
      if (position) startPositions.set(id, { x: position.x, y: position.y });
    }
    dragRef.current = {
      kind: nodeIds.length > 0 ? "node" : "pan",
      nodeIds,
      startX: point.x,
      startY: point.y,
      startCamera: { ...cameraRef.current },
      startPositions,
      moved: false,
      hitNodeId: hit,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const point = localPoint(event);
    const drag = dragRef.current;
    if (drag) {
      const dx = point.x - drag.startX;
      const dy = point.y - drag.startY;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      drag.moved = true;
      if (drag.kind === "pan") {
        cameraRef.current = { ...drag.startCamera, x: drag.startCamera.x + dx, y: drag.startCamera.y + dy };
      } else {
        const zoom = cameraRef.current.zoom;
        for (const [id, start] of drag.startPositions) {
          const position = atlasRef.current.get(id);
          if (!position) continue;
          position.x = start.x + dx / zoom;
          position.y = start.y + dy / zoom;
        }
        framesRef.current.dirty = true;
      }
      scheduleDraw();
      return;
    }
    const hit = hitTestNode(sceneRef.current, displayRef.current, cameraRef.current, point.x, point.y);
    const overEdge = hit ? false : Boolean(hitTestEdge(sceneRef.current, displayRef.current, cameraRef.current, point.x, point.y));
    const canvas = canvasRef.current;
    if (canvas) canvas.style.cursor = hit ? (canDragNodes ? "grab" : "pointer") : overEdge ? "pointer" : "default";
    if (hit !== hoveredRef.current) {
      hoveredRef.current = hit;
      scheduleDraw();
    }
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (!drag) return;
    if (drag.moved) {
      if (drag.kind === "node") {
        // Dragged notes keep their island key so the save stays consistent.
        for (const id of drag.nodeIds) {
          const position = atlasRef.current.get(id);
          const island = islandIdsOf(id);
          if (position) position.g = island[0];
        }
        persist(drag.nodeIds);
        setUndoSnapshot(null);
      }
      return;
    }
    const point = localPoint(event);
    if (drag.hitNodeId) {
      handleNodeClick(drag.hitNodeId);
      return;
    }
    const edge = hitTestEdge(sceneRef.current, displayRef.current, cameraRef.current, point.x, point.y);
    if (edge) {
      setSelectedNodeId(null);
      setSelectedEdgeId(edge);
      return;
    }
    if (mode === "atlas" || mode === "structure" || mode === "timeline") clearSelection();
    else setSelectedEdgeId(null);
  };

  const handleDoubleClick = (event: ReactMouseEvent<HTMLCanvasElement>) => {
    const point = localPoint(event);
    const hit = hitTestNode(sceneRef.current, displayRef.current, cameraRef.current, point.x, point.y);
    if (hit) onOpenRecordInDesk(hit);
  };

  // Wheel zoom needs a non-passive listener to stop page scrolling.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
      zoomBy(Math.exp(-delta * (event.ctrlKey ? 0.01 : 0.0018)), { x: event.clientX - rect.left, y: event.clientY - rect.top });
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [zoomBy]);

  const handleLeave = () => {
    if (hoveredRef.current !== null) {
      hoveredRef.current = null;
      scheduleDraw();
    }
  };

  // Minimap: click or drag to move the view.
  const moveFromMinimap = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const transform = minimapTransformRef.current;
    const canvas = minimapRef.current;
    if (!transform || !canvas) return;
    const rect = canvas.getBoundingClientRect();
    const wx = (event.clientX - rect.left - transform.offsetX) / transform.scale;
    const wy = (event.clientY - rect.top - transform.offsetY) / transform.scale;
    const { width, height } = sizeRef.current;
    cameraRef.current = centerCameraOn({ x: wx, y: wy }, width, height, cameraRef.current.zoom);
    scheduleDraw();
  };

  // ---- Keyboard -----------------------------------------------------------
  const handleKeyDown = (event: ReactKeyboardEvent) => {
    const target = event.target as HTMLElement;
    const typing = target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT";
    if (event.key === "Escape") {
      if (searchOpen) setSearchOpen(false);
      else if (panel) setPanel(null);
      else if (selectedEdgeId || selectedNodeId) clearSelection();
      else if (tendOpen) setTendOpen(false);
      else if (isolateKey) setIsolateKey(null);
      else if (mode !== "atlas" && !embedded) changeMode("atlas");
      return;
    }
    if (typing) return;
    if (!embedded && (event.key === "/" || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f"))) {
      event.preventDefault();
      searchInputRef.current?.focus();
      // Typing replaces the previous query instead of appending to it.
      searchInputRef.current?.select();
      setSearchOpen(true);
    } else if (event.key === "f" || event.key === "F") fitVisible(true);
    else if (event.key === "+" || event.key === "=") zoomBy(1.25);
    else if (event.key === "-" || event.key === "_") zoomBy(0.8);
    else if (event.key === "Enter" && selectedNodeId) onOpenRecordInDesk(selectedNodeId);
    else if (!embedded && event.key >= "1" && event.key <= "5" && !event.ctrlKey && !event.metaKey && !event.altKey) {
      changeMode(MODES[Number(event.key) - 1].value);
    }
  };

  const chooseResult = (id: string) => {
    setSearchOpen(false);
    goTo(id);
  };

  const handleSearchKey = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveResult((index) => Math.min(index + 1, searchResults.length - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveResult((index) => Math.max(index - 1, 0));
    } else if (event.key === "Enter" && searchResults[activeResult]) {
      event.preventDefault();
      chooseResult(searchResults[activeResult].node.id);
    } else if (event.key === "Escape") {
      event.stopPropagation();
      if (query) setQuery("");
      else searchInputRef.current?.blur();
      setSearchOpen(false);
    }
  };

  // ---- Summaries ----------------------------------------------------------
  const categoryCounts = useMemo(() => {
    const counts = Object.fromEntries(EDGE_CATEGORIES.map((category) => [category, 0])) as Record<EdgeCategory, number>;
    for (const edge of data.edges) counts[classifyEdge(edge)] += 1;
    return counts;
  }, [data.edges]);

  const islandCount = input.components.components.filter((ids) => ids.length > 1).length;
  const unlinkedCount = input.components.components.filter((ids) => ids.length === 1).length;
  const selectedNode = selectedNodeId ? nodesById.get(selectedNodeId) ?? null : null;
  const selectedEdge = selectedEdgeId ? data.edges.find((edge) => edge.id === selectedEdgeId) ?? null : null;
  const focusRoot = focusRootId ? nodesById.get(focusRootId) ?? null : null;
  const hiddenByKind = data.nodes.length - visibleForSearch.length;

  useEffect(() => setActiveResult(0), [query]);
  useEffect(() => setRouteIndex(0), [pathFrom, pathTo]);
  // Drop selections that no longer exist after a reload.
  useEffect(() => {
    if (selectedNodeId && !nodesById.has(selectedNodeId)) setSelectedNodeId(null);
    if (selectedEdgeId && !data.edges.some((edge) => edge.id === selectedEdgeId)) setSelectedEdgeId(null);
  }, [nodesById, data.edges, selectedNodeId, selectedEdgeId]);

  const timelineValue = timelineCursor ?? timeline?.max ?? 0;
  const timelineCounts = useMemo(() => {
    if (mode !== "timeline") return null;
    return { notes: scene.nodes.length, links: scene.visibleConfirmed };
  }, [mode, scene]);

  const showInspector = !embedded && (mode === "path" || selectedNode || selectedEdge);
  // Tend sits where the inspector goes; choosing something from it opens the
  // inspector, and closing that brings the list back.
  const showTend = !embedded && tendOpen && !showInspector;
  const tendCount = insights.bridges.length + insights.orphans.length;

  // ---- Render ---------------------------------------------------------------
  return (
    <div
      ref={containerRef}
      className={`knowledge-graph-container cx-root ${embedded ? "embedded" : ""} ${showInspector || showTend ? "has-inspector" : ""}`}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      aria-label={embedded ? "Note connections" : "Connections workspace"}
    >
      <canvas
        ref={canvasRef}
        className="knowledge-graph-canvas"
        role="img"
        aria-label={`Connections graph: ${scene.nodes.length} notes, ${scene.visibleConfirmed} saved links and ${scene.visibleSuggestions} suggestions shown`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={() => (dragRef.current = null)}
        onPointerLeave={handleLeave}
        onDoubleClick={handleDoubleClick}
      />

      {!embedded && (
        <div className="cx-toolbar">
          <div ref={searchWrapRef} className="cx-search">
            <div className="cx-search-field">
              <Search size={15} aria-hidden="true" />
              <input
                ref={searchInputRef}
                type="text"
                value={query}
                placeholder="Find a note (/)"
                aria-label="Find a note by title, tag or text"
                aria-expanded={searchOpen && query.trim().length > 0}
                aria-controls="cx-search-results"
                onChange={(event) => {
                  setQuery(event.target.value);
                  setSearchOpen(true);
                }}
                onFocus={() => setSearchOpen(true)}
                onKeyDown={handleSearchKey}
              />
              {query && (
                <button type="button" className="cx-icon-btn is-small" onClick={() => setQuery("")} aria-label="Clear search">
                  <X size={13} aria-hidden="true" />
                </button>
              )}
            </div>
            {searchOpen && query.trim() && (
              <div id="cx-search-results" className="cx-search-results" role="listbox" aria-label="Matching notes">
                {searchResults.length === 0 ? (
                  <div className="cx-search-empty">No notes match “{query.trim()}”</div>
                ) : (
                  searchResults.map((result, index) => {
                    const kind = nodeKind(result.node);
                    return (
                      <button
                        key={result.node.id}
                        type="button"
                        role="option"
                        aria-selected={index === activeResult}
                        className={`cx-search-result ${index === activeResult ? "is-active" : ""}`}
                        onMouseEnter={() => setActiveResult(index)}
                        onClick={() => chooseResult(result.node.id)}
                      >
                        <span className="cx-result-head">
                          <span className={`cx-kind-glyph is-${KIND_INFO[kind].shape}`} aria-hidden="true" />
                          <span className="cx-result-title">{result.node.title || "Untitled note"}</span>
                          {result.matchedIn !== "title" && <span className="cx-result-where">in {result.matchedIn}</span>}
                        </span>
                        {result.snippet && <span className="cx-result-snippet">{stripMarkdownPreview(result.snippet)}</span>}
                      </button>
                    );
                  })
                )}
              </div>
            )}
          </div>

          <div className="cx-segmented cx-modes" role="tablist" aria-label="Exploration mode">
            {MODES.map(({ value, label, hint, Icon }, index) => (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={mode === value}
                className={mode === value ? "is-active" : ""}
                onClick={() => changeMode(value)}
                title={`${hint} (${index + 1})`}
              >
                <Icon size={14} aria-hidden="true" />
                <span>{label}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {!embedded && (
        <div className="cx-top-right">
          <button
            type="button"
            className={`cx-btn ${tendOpen ? "is-pressed" : ""}`}
            onClick={() => {
              if (!tendOpen && mode === "path") changeMode("atlas");
              setTendOpen(!tendOpen);
            }}
            aria-pressed={tendOpen}
            title="What to connect next"
          >
            <Sprout size={14} aria-hidden="true" /> Tend
            {tendCount > 0 && <span className="cx-count">{tendCount}</span>}
          </button>
          <div className="cx-popover-anchor" ref={viewAnchorRef}>
            <button
              type="button"
              className={`cx-btn ${panel === "view" ? "is-pressed" : ""}`}
              onClick={() => setPanel(panel === "view" ? null : "view")}
              aria-expanded={panel === "view"}
            >
              <SlidersHorizontal size={14} aria-hidden="true" /> View
            </button>
            {panel === "view" && (
              <GraphViewPanel
                filters={filters}
                availability={availability}
                belowThreshold={scene.belowThreshold}
                counts={categoryCounts}
                onChange={setFilters}
                onClose={() => setPanel(null)}
              />
            )}
          </div>
          <button type="button" className="cx-btn is-primary" onClick={() => void handleCreateNote()}>
            <Plus size={14} aria-hidden="true" /> New note
          </button>
        </div>
      )}

      {/* Mode context: what this view shows and its one or two controls. */}
      {!embedded && status === "ready" && data.nodes.length > 0 && (
        <div className="cx-context" aria-live="polite">
          {mode === "atlas" && isolateIds && (
            <span className="cx-context-row">
              Showing one island of {isolateIds.size} notes
              <button type="button" className="cx-link-btn" onClick={() => setIsolateKey(null)}>
                Show all
              </button>
            </span>
          )}
          {mode === "focus" &&
            (focusRoot ? (
              <span className="cx-context-row">
                <span className="cx-context-title">{focusRoot.title || "Untitled note"}</span>
                <span className="cx-stepper" aria-label="Relationship levels">
                  <button type="button" className="cx-icon-btn is-small" onClick={() => setFocusDepth((d) => Math.max(1, d - 1))} disabled={focusDepth <= 1} aria-label="Fewer levels">
                    <Minus size={12} aria-hidden="true" />
                  </button>
                  <span>
                    {focusDepth} {focusDepth === 1 ? "level" : "levels"}
                  </span>
                  <button type="button" className="cx-icon-btn is-small" onClick={() => setFocusDepth((d) => Math.min(6, d + 1))} disabled={focusDepth >= 6} aria-label="More levels">
                    <Plus size={12} aria-hidden="true" />
                  </button>
                </span>
                <label className="cx-check">
                  <input type="checkbox" checked={hideOthers} onChange={(event) => setHideOthers(event.target.checked)} />
                  <span className="cx-check-label">Hide other notes</span>
                </label>
              </span>
            ) : (
              <span className="cx-context-row cx-muted">Click a note, or find one, to focus on it.</span>
            ))}
          {mode === "path" && (
            <span className="cx-context-row cx-muted">
              {picking === "from" ? "Click the first note." : picking === "to" || !pathTo ? "Click the second note." : "Routes follow saved links only."}
            </span>
          )}
          {mode === "structure" && modeLayout && (
            <span className="cx-context-row cx-muted">
              {modeLayout.treeEdgeIds.size === 0
                ? "No structural links yet. Link notes with Part of, Example of, Builds on or Depends on to see them here."
                : "Built from Part of, Example of, Builds on and Depends on links. Parents sit above their notes."}
            </span>
          )}
          {mode === "timeline" && timeline && (
            <span className="cx-context-row">
              {timeline.hasTimestamps ? (
                <>
                  <input
                    className="cx-range cx-timeline-range"
                    type="range"
                    min={timeline.min}
                    max={timeline.max}
                    step={Math.max(1, Math.round((timeline.max - timeline.min) / 400))}
                    value={timelineValue}
                    aria-label="Show the graph as it was on this date"
                    onChange={(event) => {
                      const value = Number(event.target.value);
                      setTimelineCursor(value >= timeline.max ? null : value);
                    }}
                  />
                  <span className="cx-context-title">{shortDate.format(timelineValue)}</span>
                  {timelineCounts && (
                    <span className="cx-muted">
                      {timelineCounts.notes} notes · {timelineCounts.links} saved links
                    </span>
                  )}
                  {timelineCursor !== null && (
                    <button type="button" className="cx-link-btn" onClick={() => setTimelineCursor(null)}>
                      Now
                    </button>
                  )}
                </>
              ) : (
                <span className="cx-muted">These notes have no dates to place on a timeline.</span>
              )}
            </span>
          )}
        </div>
      )}

      {showTend && (
        <GraphTend
          insights={insights}
          nodesById={nodesById}
          availability={availability}
          onClose={() => setTendOpen(false)}
          // The chosen row unmounts; keep focus in the view so Esc returns here.
          onGoTo={(id) => {
            containerRef.current?.focus({ preventScroll: true });
            goTo(id);
          }}
          onSelectEdge={(id) => {
            containerRef.current?.focus({ preventScroll: true });
            setSelectedEdgeId(id);
          }}
          onDecide={handleDecide}
        />
      )}

      {/* Inspector */}
      {showInspector && mode === "path" && !selectedEdge && (
        <PathInspector
          from={pathFrom}
          to={pathTo}
          routes={routes}
          routeIndex={routeIndex}
          edges={data.edges}
          nodesById={nodesById}
          sameIsland={Boolean(pathFrom && pathTo && input.components.componentByNode.get(pathFrom) === input.components.componentByNode.get(pathTo))}
          picking={picking}
          onPick={setPicking}
          onSwap={() => {
            setPathFrom(pathTo);
            setPathTo(pathFrom);
          }}
          onRoute={setRouteIndex}
          onGoTo={(id) => flyTo(id)}
          onSelectEdge={(id) => setSelectedEdgeId(id)}
          onClose={() => changeMode("atlas")}
        />
      )}
      {showInspector && selectedEdge && (
        <EdgeInspector
          edge={selectedEdge}
          nodesById={nodesById}
          onClose={() => setSelectedEdgeId(null)}
          onOpen={onOpenRecordInDesk}
          onGoTo={(id) => {
            setSelectedEdgeId(null);
            if (mode === "path") flyTo(id);
            else goTo(id);
          }}
          onDecide={handleDecide}
        />
      )}
      {showInspector && selectedNode && !selectedEdge && mode !== "path" && (
        <NodeInspector
          node={selectedNode}
          edges={data.edges}
          nodesById={nodesById}
          islandSize={islandIdsOf(selectedNode.id).length}
          availability={availability}
          semanticThreshold={filters.semanticThreshold}
          insights={insights.suggestions}
          keystone={insights.keystones.find((keystone) => keystone.id === selectedNode.id) ?? null}
          islandName={insights.islandByNode.get(selectedNode.id)?.title ?? null}
          onClose={clearSelection}
          onOpen={onOpenRecordInDesk}
          onGoTo={goTo}
          onSelectEdge={(id) => setSelectedEdgeId(id)}
          onFocus={(id) => {
            setFocusRootId(id);
            setMode("focus");
          }}
          onPathFrom={(id) => {
            setPathFrom(id);
            setPathTo(null);
            setPicking("to");
            setMode("path");
          }}
          onIsolateIsland={(id) => {
            setIsolateKey(islandIdsOf(id)[0]);
            if (mode !== "atlas") setMode("atlas");
          }}
          onArrangeIsland={arrangeIsland}
          onDecide={handleDecide}
        />
      )}

      {/* Bottom left: view controls, minimap, status and legend */}
      <div className="cx-bottom-left">
        {!embedded && data.nodes.length > 1 && (
          <canvas
            ref={minimapRef}
            className="cx-minimap"
            aria-label="Overview map; click to move the view"
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId);
              moveFromMinimap(event);
            }}
            onPointerMove={(event) => {
              if (event.currentTarget.hasPointerCapture(event.pointerId)) moveFromMinimap(event);
            }}
          />
        )}
        <div className="cx-controls" role="toolbar" aria-label="View controls">
          <button type="button" className="cx-icon-btn" onClick={() => zoomBy(0.8)} title="Zoom out (−)" aria-label="Zoom out">
            <Minus size={15} aria-hidden="true" />
          </button>
          <button type="button" className="cx-icon-btn" onClick={() => zoomBy(1.25)} title="Zoom in (+)" aria-label="Zoom in">
            <Plus size={15} aria-hidden="true" />
          </button>
          <button type="button" className="cx-icon-btn" onClick={() => fitVisible(true)} title="Fit to screen (F)" aria-label="Fit to screen">
            <Maximize2 size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="cx-icon-btn"
            onClick={() => (selectedNodeId ? flyTo(selectedNodeId) : fitVisible(true))}
            title={selectedNodeId ? "Centre on the selected note" : "Recentre"}
            aria-label="Recentre"
          >
            <Crosshair size={14} aria-hidden="true" />
          </button>
          {!embedded && (
            <div className="cx-popover-anchor" ref={arrangeAnchorRef}>
              <button
                type="button"
                className={`cx-icon-btn ${panel === "arrange" ? "is-pressed" : ""}`}
                onClick={() => setPanel(panel === "arrange" ? null : "arrange")}
                title="Layout"
                aria-label="Layout"
                aria-expanded={panel === "arrange"}
              >
                <Wand2 size={14} aria-hidden="true" />
              </button>
              {panel === "arrange" && (
                <div className="cx-popover cx-arrange-panel" role="dialog" aria-label="Layout">
                  <p className="cx-muted">
                    Your arrangement is saved. Drag a note to move it; Shift-drag moves its whole island. New notes are placed without moving the rest.
                  </p>
                  <button type="button" className="cx-btn" onClick={arrangeAll}>
                    <Wand2 size={13} aria-hidden="true" /> Re-arrange all notes
                  </button>
                  <p className="cx-hint">Replaces every saved position with a fresh layout. You can undo it.</p>
                  {selectedNodeId && islandIdsOf(selectedNodeId).length > 1 && (
                    <button
                      type="button"
                      className="cx-btn"
                      onClick={() => {
                        setPanel(null);
                        arrangeIsland(selectedNodeId);
                      }}
                    >
                      Arrange the selected island
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
        {!embedded && status === "ready" && data.nodes.length > 0 && (
          <div className="cx-status" aria-live="polite">
            <span>
              {scene.nodes.length === data.nodes.length ? `${data.nodes.length} notes` : `${scene.nodes.length} of ${data.nodes.length} notes`}
              {mode === "atlas" && ` · ${islandCount} ${islandCount === 1 ? "island" : "islands"} · ${unlinkedCount} not linked`}
              {hiddenByKind > 0 && ` · ${hiddenByKind} hidden by kind`}
            </span>
            <span className="cx-legend" aria-label="Line styles">
              <span>
                <CategorySwatch category="explicit" /> Linked {scene.visibleConfirmed}
              </span>
              {availability.semantic && (
                <span>
                  <CategorySwatch category="semantic" /> Similar meaning
                </span>
              )}
              {availability.lexical && (
                <span>
                  <CategorySwatch category="suggestion" /> Suggested
                </span>
              )}
              <span>{scene.visibleSuggestions} suggestions shown{scene.belowThreshold > 0 ? ` · ${scene.belowThreshold} below threshold` : ""}</span>
            </span>
            {undoSnapshot && (
              <button type="button" className="cx-link-btn" onClick={undoArrange}>
                <Undo2 size={12} aria-hidden="true" /> Undo layout
              </button>
            )}
          </div>
        )}
      </div>

      {status === "ready" && data.nodes.length === 0 && (
        <div className="cx-empty">
          <div className="cx-empty-card">
            <h2>No notes yet</h2>
            <p>Notes appear here as you write them. Lines show how they link.</p>
            {!embedded && (
              <button type="button" className="cx-btn is-primary" onClick={() => void handleCreateNote()}>
                <Plus size={14} aria-hidden="true" /> New note
              </button>
            )}
          </div>
        </div>
      )}
      {status === "loading" && <div className="cx-loading">Arranging notes…</div>}
    </div>
  );
};
