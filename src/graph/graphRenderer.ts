import type { Bounds, Camera, IslandFrame, ModeLayout, Point } from "./graphLayout.ts";
import type { RenderEdge, RenderNode, Scene } from "./graphScene.ts";
import {
  KIND_INFO,
  NODE_ALPHA,
  edgeStyle,
  rgba,
  roleColor,
  type EdgeStyle,
  type GraphPalette,
} from "./graphTheme.ts";

/**
 * Canvas drawing for Connections. Everything is drawn in screen space from
 * world positions, so lines stay crisp and text stays a constant size at any
 * zoom. Off-screen work is culled, edges are stroked in batches per style,
 * and labels are placed greedily by priority so they never overlap.
 */

export interface RenderFonts {
  label: string;
  mono: string;
}

export interface DrawOptions {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  dpr: number;
  camera: Camera;
  palette: GraphPalette;
  fonts: RenderFonts;
  scene: Scene;
  positions: Map<string, Point>;
  hoveredId: string | null;
  islands: IslandFrame[] | null;
  /** Island names (its most linked note), keyed by island key. */
  islandNames?: Map<string, string> | null;
  isolatedBlock: { bounds: Bounds; count: number } | null;
  modeLayout: ModeLayout | null;
  timeCursorX: number | null;
  timeCursorLabel: string | null;
}

const LABEL_SIZE = 12;
const MAX_LABELS = 320;

export function screenRadius(node: RenderNode, zoom: number): number {
  return Math.max(2.4, Math.min(node.radius * 1.5, node.radius * zoom));
}

function toScreen(point: Point, camera: Camera): Point {
  return { x: point.x * camera.zoom + camera.x, y: point.y * camera.zoom + camera.y };
}

const measureCache = new Map<string, number>();
function measure(ctx: CanvasRenderingContext2D, font: string, text: string): number {
  const key = `${font}\u0000${text}`;
  let width = measureCache.get(key);
  if (width === undefined) {
    ctx.font = font;
    width = ctx.measureText(text).width;
    if (measureCache.size > 6000) measureCache.clear();
    measureCache.set(key, width);
  }
  return width;
}

/** Control point for a curved edge, or null for a straight one. */
function curveControl(a: Point, b: Point, curve: number, shape: Scene["edgeShape"]): Point | null {
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  if (shape === "arc") {
    const lift = Math.min(160, Math.abs(b.x - a.x) * 0.22 + 18);
    return { x: mx, y: Math.min(a.y, b.y) - lift };
  }
  if (curve === 0) return null;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = Math.hypot(dx, dy) || 1;
  return { x: mx + (-dy / length) * curve * 2, y: my + (dx / length) * curve * 2 };
}

interface EdgeGeometry {
  start: Point;
  end: Point;
  control: Point | null;
  /** Direction at the end, for arrowheads. */
  endAngle: number;
  mid: Point;
}

function edgeGeometry(edge: RenderEdge, opts: DrawOptions, style: EdgeStyle | null): EdgeGeometry | null {
  const source = opts.positions.get(edge.sourceId);
  const target = opts.positions.get(edge.targetId);
  const sourceNode = opts.scene.nodeById.get(edge.sourceId);
  const targetNode = opts.scene.nodeById.get(edge.targetId);
  if (!source || !target || !sourceNode || !targetNode) return null;
  const a = toScreen(source, opts.camera);
  const b = toScreen(target, opts.camera);
  const control = curveControl(a, b, edge.curve * opts.camera.zoom, opts.scene.edgeShape);
  const towardA = control ?? b;
  const towardB = control ?? a;
  const ra = screenRadius(sourceNode, opts.camera.zoom) + 1.5;
  const rb = screenRadius(targetNode, opts.camera.zoom) + (style?.arrow ? 2.5 : 1.5);
  const angleA = Math.atan2(towardA.y - a.y, towardA.x - a.x);
  const angleB = Math.atan2(b.y - towardB.y, b.x - towardB.x);
  const start = { x: a.x + Math.cos(angleA) * ra, y: a.y + Math.sin(angleA) * ra };
  const end = { x: b.x - Math.cos(angleB) * rb, y: b.y - Math.sin(angleB) * rb };
  const mid = control
    ? { x: 0.25 * start.x + 0.5 * control.x + 0.25 * end.x, y: 0.25 * start.y + 0.5 * control.y + 0.25 * end.y }
    : { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
  return { start, end, control, endAngle: angleB, mid };
}

function segmentVisible(g: EdgeGeometry, width: number, height: number): boolean {
  const xs = [g.start.x, g.end.x, g.control?.x ?? g.start.x];
  const ys = [g.start.y, g.end.y, g.control?.y ?? g.start.y];
  return Math.max(...xs) >= -20 && Math.min(...xs) <= width + 20 && Math.max(...ys) >= -20 && Math.min(...ys) <= height + 20;
}

function traceNodeShape(ctx: CanvasRenderingContext2D, node: RenderNode, x: number, y: number, r: number) {
  const shape = KIND_INFO[node.kind].shape;
  ctx.beginPath();
  if (shape === "square") {
    const side = r * 1.72;
    ctx.roundRect(x - side / 2, y - side / 2, side, side, Math.max(1.5, r * 0.32));
  } else if (shape === "diamond") {
    const d = r * 1.28;
    ctx.moveTo(x, y - d);
    ctx.lineTo(x + d, y);
    ctx.lineTo(x, y + d);
    ctx.lineTo(x - d, y);
    ctx.closePath();
  } else {
    ctx.arc(x, y, r, 0, Math.PI * 2);
  }
}

function drawIslands(opts: DrawOptions) {
  const { ctx, camera, palette } = opts;
  if (!opts.islands || !opts.scene.showIslands) return;
  const pad = 30 * camera.zoom;
  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  for (const frame of opts.islands) {
    if (frame.hull.length === 0) continue;
    const visible = frame.ids.some((id) => opts.scene.nodeById.has(id));
    if (!visible) continue;
    const b = frame.bounds;
    const sx0 = b.minX * camera.zoom + camera.x - pad;
    const sx1 = b.maxX * camera.zoom + camera.x + pad;
    const sy0 = b.minY * camera.zoom + camera.y - pad;
    const sy1 = b.maxY * camera.zoom + camera.y + pad;
    if (sx1 < 0 || sx0 > opts.width || sy1 < 0 || sy0 > opts.height) continue;
    ctx.beginPath();
    frame.hull.forEach((point, index) => {
      const s = toScreen(point, camera);
      if (index === 0) ctx.moveTo(s.x, s.y);
      else ctx.lineTo(s.x, s.y);
    });
    ctx.closePath();
    // Opaque tint stroked wide with round joins gives a padded, rounded
    // outline without alpha build-up where fill and stroke overlap.
    ctx.lineWidth = pad * 2 + 2;
    ctx.strokeStyle = `rgb(${palette.islandEdge})`;
    ctx.stroke();
    ctx.lineWidth = pad * 2;
    ctx.strokeStyle = `rgb(${palette.island})`;
    ctx.fillStyle = `rgb(${palette.island})`;
    ctx.stroke();
    ctx.fill();
  }
  ctx.restore();
  drawIslandNames(opts, pad);
}

/**
 * Overview names: what each island is about, above its outline. Only while
 * zoomed out, where note labels are sparse; they never overlap each other.
 */
function drawIslandNames(opts: DrawOptions, pad: number) {
  const { ctx, camera, palette, fonts } = opts;
  if (!opts.islands || !opts.islandNames || camera.zoom >= 0.85) return;
  const placed: Rect[] = [];
  ctx.save();
  ctx.font = `600 12px ${fonts.label}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  const frames = [...opts.islands].sort((a, b) => b.ids.length - a.ids.length);
  for (const frame of frames) {
    if (frame.ids.length < 3) continue;
    const name = opts.islandNames.get(frame.key);
    if (!name || !frame.ids.some((id) => opts.scene.nodeById.has(id))) continue;
    let top = Infinity;
    let minX = Infinity;
    let maxX = -Infinity;
    for (const point of frame.hull) {
      const s = toScreen(point, camera);
      top = Math.min(top, s.y);
      minX = Math.min(minX, s.x);
      maxX = Math.max(maxX, s.x);
    }
    const short = name.length > 34 ? `${name.slice(0, 33).trimEnd()}…` : name;
    const text = `${short} · ${frame.ids.length}`;
    const width = ctx.measureText(text).width;
    const x = (minX + maxX) / 2;
    const y = top - pad - 8;
    const rect = { x0: x - width / 2 - 4, y0: y - 14, x1: x + width / 2 + 4, y1: y + 4 };
    if (rect.x1 < 0 || rect.x0 > opts.width || rect.y1 < 0 || rect.y0 > opts.height) continue;
    if (placed.some((other) => intersects(rect, other))) continue;
    placed.push(rect);
    ctx.fillStyle = rgba(palette.textSecondary, 0.95);
    ctx.fillText(text, x, y);
  }
  ctx.restore();
}

function drawCaption(opts: DrawOptions, x: number, y: number, text: string, align: CanvasTextAlign = "left") {
  const { ctx, palette, fonts } = opts;
  ctx.save();
  ctx.font = `600 11px ${fonts.label}`;
  if ("letterSpacing" in ctx) (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = "0.06em";
  ctx.fillStyle = rgba(palette.textMuted, 0.95);
  ctx.textAlign = align;
  ctx.textBaseline = "alphabetic";
  ctx.fillText(text.toUpperCase(), x, y);
  ctx.restore();
}

function drawModeBackground(opts: DrawOptions) {
  const { ctx, camera, palette, modeLayout } = opts;
  if (opts.isolatedBlock && opts.scene.showIslands) {
    const s = toScreen({ x: opts.isolatedBlock.bounds.minX, y: opts.isolatedBlock.bounds.minY }, camera);
    if (camera.zoom > 0.18) drawCaption(opts, s.x, s.y - 8, `Not linked yet · ${opts.isolatedBlock.count}`);
  }
  if (!modeLayout) return;

  if (modeLayout.bands.length > 0) {
    ctx.save();
    const left = toScreen({ x: modeLayout.bounds.minX, y: 0 }, camera).x;
    const right = toScreen({ x: modeLayout.bounds.maxX, y: 0 }, camera).x;
    modeLayout.bands.forEach((band, index) => {
      const top = band.y0 * camera.zoom + camera.y;
      const bottom = band.y1 * camera.zoom + camera.y;
      if (index % 2 === 0) {
        ctx.fillStyle = `rgb(${palette.island})`;
        ctx.fillRect(left, top, right - left, bottom - top);
      }
      // Lane names sit in the gutter before the time axis when it is wide
      // enough at this zoom; otherwise in the gap just above the lane, so
      // they never run into the earliest notes.
      ctx.font = `600 11px ${opts.fonts.label}`;
      const textWidth = ctx.measureText(band.label.toUpperCase()).width * 1.08;
      const axisLeft = modeLayout.timeScale ? modeLayout.timeScale.x0 * camera.zoom + camera.x : left + 12;
      const gutter = axisLeft - left;
      if (modeLayout.timeScale && gutter >= textWidth + 28) {
        drawCaption(opts, axisLeft - 16, (top + bottom) / 2 + 4, band.label, "right");
      } else if (modeLayout.timeScale) {
        drawCaption(opts, Math.max(left + 12, 12), top - 6, band.label);
      } else {
        drawCaption(opts, Math.max(left + 12, 12), top + 16, band.label);
      }
    });
    ctx.restore();
  }

  if (modeLayout.ticks.length > 0) {
    ctx.save();
    // Keep the dates clear of a lane name drawn above the first lane.
    const firstLaneTop = modeLayout.bands.length > 0 ? modeLayout.bands[0].y0 * camera.zoom + camera.y : Infinity;
    const y = Math.min(modeLayout.axisY * camera.zoom + camera.y, firstLaneTop - 22);
    const bottom = modeLayout.bounds.maxY * camera.zoom + camera.y;
    ctx.font = `500 11px ${opts.fonts.mono}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    for (const tick of modeLayout.ticks) {
      const x = tick.x * camera.zoom + camera.x;
      if (x < -60 || x > opts.width + 60) continue;
      ctx.strokeStyle = rgba(palette.neutral, 0.16);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, y + 4);
      ctx.lineTo(Math.round(x) + 0.5, bottom);
      ctx.stroke();
      ctx.fillStyle = rgba(palette.textMuted, 0.95);
      ctx.fillText(tick.label, x, y);
    }
    ctx.restore();
  }

  for (const caption of modeLayout.captions) {
    const s = toScreen(caption, camera);
    drawCaption(opts, s.x, s.y, caption.text, caption.align === "center" ? "center" : "left");
  }
}

function drawConnectors(opts: DrawOptions) {
  const { ctx, camera, palette } = opts;
  if (opts.scene.connectors.length === 0) return;
  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  for (const emphasis of ["dim", "normal", "highlight"] as const) {
    ctx.beginPath();
    let any = false;
    for (const connector of opts.scene.connectors) {
      if (connector.emphasis !== emphasis) continue;
      any = true;
      for (let i = 0; i < connector.points.length; i += 2) {
        const x = connector.points[i] * camera.zoom + camera.x;
        const y = connector.points[i + 1] * camera.zoom + camera.y;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
    }
    if (!any) continue;
    ctx.strokeStyle =
      emphasis === "highlight" ? rgba(palette.brand, 0.9) : emphasis === "dim" ? rgba(palette.neutral, 0.14) : rgba(palette.neutral, 0.5);
    ctx.lineWidth = emphasis === "highlight" ? 2 : 1.25;
    ctx.stroke();
  }
  ctx.restore();
}

function drawArrow(ctx: CanvasRenderingContext2D, tip: Point, angle: number, size: number, color: string) {
  ctx.save();
  ctx.translate(tip.x, tip.y);
  ctx.rotate(angle);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(-size * 1.6, -size * 0.75);
  ctx.lineTo(-size * 1.25, 0);
  ctx.lineTo(-size * 1.6, size * 0.75);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawEdges(opts: DrawOptions): Array<{ edge: RenderEdge; geometry: EdgeGeometry }> {
  const { ctx, palette, camera } = opts;
  const labelled: Array<{ edge: RenderEdge; geometry: EdgeGeometry }> = [];
  const hovered = opts.hoveredId;
  const batches = new Map<string, { style: EdgeStyle; items: Array<{ edge: RenderEdge; g: EdgeGeometry }> }>();

  for (const edge of opts.scene.edges) {
    let emphasis = edge.emphasis;
    if (hovered && emphasis !== "path" && (edge.sourceId === hovered || edge.targetId === hovered)) emphasis = "highlight";
    const style = edgeStyle(edge.category, emphasis, edge.score, edge.directed);
    if (camera.zoom < 0.45) style.arrow = false;
    const g = edgeGeometry(edge, opts, style);
    if (!g || !segmentVisible(g, opts.width, opts.height)) continue;
    const key = `${style.role}|${style.width}|${style.alpha.toFixed(2)}|${style.dash.join(",")}|${style.lineCap}`;
    const batch = batches.get(key) ?? { style, items: [] };
    batch.items.push({ edge, g });
    batches.set(key, batch);
    if (edge.label && (emphasis === "highlight" || emphasis === "path")) labelled.push({ edge, geometry: g });
  }

  const ordered = [...batches.values()].sort((a, b) => a.style.alpha - b.style.alpha);
  for (const { style, items } of ordered) {
    const color = rgba(roleColor(palette, style.role), style.alpha);
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = style.width;
    ctx.lineCap = style.lineCap;
    ctx.setLineDash(style.dash);
    ctx.beginPath();
    for (const { g } of items) {
      ctx.moveTo(g.start.x, g.start.y);
      if (g.control) ctx.quadraticCurveTo(g.control.x, g.control.y, g.end.x, g.end.y);
      else ctx.lineTo(g.end.x, g.end.y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    for (const { g } of items) {
      if (style.arrow) drawArrow(ctx, g.end, g.endAngle, Math.max(2.6, style.width * 2.1), color);
      if (style.originMark) {
        ctx.fillStyle = rgba(roleColor(palette, style.originMark), Math.min(1, style.alpha + 0.3));
        ctx.beginPath();
        ctx.arc(g.mid.x, g.mid.y, Math.max(2.2, style.width * 1.7), 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }
  return labelled;
}

function drawNodes(opts: DrawOptions) {
  const { ctx, camera, palette } = opts;
  for (const node of opts.scene.nodes) {
    const point = opts.positions.get(node.id);
    if (!point) continue;
    const s = toScreen(point, camera);
    const r = screenRadius(node, camera.zoom);
    if (s.x < -r - 8 || s.x > opts.width + r + 8 || s.y < -r - 8 || s.y > opts.height + r + 8) continue;
    const hovered = opts.hoveredId === node.id;
    const alpha = hovered ? 1 : NODE_ALPHA[node.emphasis];
    const shape = KIND_INFO[node.kind].shape;

    ctx.save();
    ctx.globalAlpha = alpha;
    // A quiet halo separates focused notes from the lines around them.
    if (node.ring) {
      const ringColor = node.ring === "search" ? palette.lexical : palette.brand;
      ctx.beginPath();
      ctx.arc(s.x, s.y, r + 4.5, 0, Math.PI * 2);
      ctx.strokeStyle = rgba(ringColor, node.ring === "search" ? 0.85 : 0.55);
      ctx.lineWidth = node.ring === "search" ? 1.6 : 2;
      ctx.stroke();
    }
    traceNodeShape(ctx, node, s.x, s.y, r);
    if (node.emphasis === "focus") {
      ctx.fillStyle = `rgb(${palette.brand})`;
      ctx.strokeStyle = `rgb(${palette.surface})`;
      ctx.lineWidth = 1.6;
    } else {
      ctx.fillStyle = shape === "ring" ? `rgb(${palette.bg})` : `rgb(${palette.surface})`;
      ctx.strokeStyle =
        hovered || node.emphasis === "near"
          ? rgba(palette.textPrimary, 0.9)
          : rgba(palette.strong, node.emphasis === "context" ? 0.6 : 0.85);
      ctx.lineWidth = hovered || node.emphasis === "near" ? 1.8 : 1.4;
    }
    if (shape === "ring" && node.emphasis !== "focus") ctx.setLineDash([2.5, 2]);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
}

interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function intersects(a: Rect, b: Rect) {
  return a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
}

/** Zoom-dependent rule for which labels may compete for space. */
export function labelThreshold(zoom: number): number {
  // Collision placement already prevents overlaps, so this only decides who
  // competes for space: hubs (priority 100 + 12 per link) first.
  if (zoom >= 0.75) return 1;
  if (zoom >= 0.45) return 130;
  if (zoom >= 0.25) return 170;
  return 590;
}

function drawLabels(opts: DrawOptions, edgeLabels: Array<{ edge: RenderEdge; geometry: EdgeGeometry }>) {
  const { ctx, camera, palette, fonts } = opts;
  const placed: Rect[] = [];
  const threshold = labelThreshold(camera.zoom);

  // Node shapes reserve their own space so labels do not sit on top of notes.
  for (const node of opts.scene.nodes) {
    if (node.emphasis === "faint") continue;
    const point = opts.positions.get(node.id);
    if (!point) continue;
    const s = toScreen(point, camera);
    const r = screenRadius(node, camera.zoom);
    if (s.x < -20 || s.x > opts.width + 20 || s.y < -20 || s.y > opts.height + 20) continue;
    placed.push({ x0: s.x - r, y0: s.y - r, x1: s.x + r, y1: s.y + r });
  }
  const nodeRectCount = placed.length;

  const candidates = opts.scene.nodes
    .filter((node) => node.id === opts.hoveredId || (node.labelPriority >= threshold && node.labelPriority > 0))
    .map((node) => ({ node, priority: node.id === opts.hoveredId ? 5000 : node.labelPriority }))
    .sort((a, b) => b.priority - a.priority || b.node.degree - a.node.degree || (a.node.id < b.node.id ? -1 : 1));

  let drawn = 0;
  for (const { node, priority } of candidates) {
    if (drawn >= MAX_LABELS) break;
    const point = opts.positions.get(node.id);
    if (!point) continue;
    const s = toScreen(point, camera);
    if (s.x < -200 || s.x > opts.width + 200 || s.y < -40 || s.y > opts.height + 40) continue;
    const r = screenRadius(node, camera.zoom);
    const strong = node.emphasis === "focus" || priority >= 5000;
    const font = `${strong ? 600 : 500} ${LABEL_SIZE}px ${fonts.label}`;
    const text = priority >= 5000 || node.ring === "selected" ? node.title : node.label;
    const width = measure(ctx, font, text);
    const height = LABEL_SIZE + 6;
    const rect: Rect =
      node.labelSide === "right"
        ? { x0: s.x + r + 6, y0: s.y - height / 2, x1: s.x + r + 6 + width + 8, y1: s.y + height / 2 }
        : { x0: s.x - width / 2 - 4, y0: s.y + r + 4, x1: s.x + width / 2 + 4, y1: s.y + r + 4 + height };
    // Hovered and selected labels always show; the rest yield to them.
    const mustShow = priority >= 900;
    const blockers = mustShow ? placed.slice(nodeRectCount) : placed;
    if (!mustShow && blockers.some((other) => intersects(rect, other))) continue;
    placed.push(rect);
    drawn += 1;

    ctx.save();
    ctx.globalAlpha = node.id === opts.hoveredId ? 1 : NODE_ALPHA[node.emphasis];
    ctx.fillStyle = rgba(palette.bg, 0.86);
    ctx.beginPath();
    ctx.roundRect(rect.x0, rect.y0, rect.x1 - rect.x0, rect.y1 - rect.y0, 4);
    ctx.fill();
    ctx.font = font;
    ctx.textBaseline = "middle";
    ctx.textAlign = node.labelSide === "right" ? "left" : "center";
    ctx.fillStyle = strong ? `rgb(${palette.textPrimary})` : rgba(palette.textSecondary, 0.95);
    ctx.fillText(text, node.labelSide === "right" ? rect.x0 + 4 : s.x, (rect.y0 + rect.y1) / 2 + 0.5);
    ctx.restore();
  }

  // Relationship names on highlighted links, only where there is room.
  if (camera.zoom < 0.35) return;
  for (const { edge, geometry } of edgeLabels) {
    const text = edge.label as string;
    const font = `500 11px ${fonts.mono}`;
    const width = measure(ctx, font, text) + 10;
    const rect = { x0: geometry.mid.x - width / 2, y0: geometry.mid.y - 8, x1: geometry.mid.x + width / 2, y1: geometry.mid.y + 8 };
    if (placed.some((other) => intersects(rect, other))) continue;
    placed.push(rect);
    const role = edge.emphasis === "path" ? palette.brand : edge.category === "semantic" ? palette.semantic : edge.category === "suggestion" ? palette.lexical : palette.strong;
    ctx.save();
    ctx.fillStyle = `rgb(${palette.surface})`;
    ctx.strokeStyle = rgba(role, 0.55);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(rect.x0, rect.y0, rect.x1 - rect.x0, rect.y1 - rect.y0, 8);
    ctx.fill();
    ctx.stroke();
    ctx.font = font;
    ctx.fillStyle = `rgb(${palette.textSecondary})`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, geometry.mid.x, geometry.mid.y + 0.5);
    ctx.restore();
  }
}

function drawTimeCursor(opts: DrawOptions) {
  if (opts.timeCursorX === null || !opts.modeLayout) return;
  const { ctx, camera, palette } = opts;
  const x = opts.timeCursorX * camera.zoom + camera.x;
  if (x < 0 || x > opts.width) return;
  const top = opts.modeLayout.axisY * camera.zoom + camera.y;
  ctx.save();
  ctx.strokeStyle = rgba(palette.brand, 0.75);
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(Math.round(x) + 0.5, top);
  ctx.lineTo(Math.round(x) + 0.5, opts.height);
  ctx.stroke();
  if (opts.timeCursorLabel) {
    ctx.font = `600 11px ${opts.fonts.mono}`;
    const width = measure(ctx, ctx.font, opts.timeCursorLabel) + 12;
    ctx.fillStyle = `rgb(${palette.brand})`;
    ctx.beginPath();
    ctx.roundRect(x - width / 2, top - 22, width, 18, 9);
    ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(opts.timeCursorLabel, x, top - 12.5);
  }
  ctx.restore();
}

export function drawGraph(opts: DrawOptions) {
  const { ctx, width, height, dpr, palette } = opts;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = `rgb(${palette.bg})`;
  ctx.fillRect(0, 0, width, height);
  drawIslands(opts);
  drawModeBackground(opts);
  drawConnectors(opts);
  const edgeLabels = drawEdges(opts);
  drawNodes(opts);
  drawLabels(opts, edgeLabels);
  drawTimeCursor(opts);
}

// ---------------------------------------------------------------------------
// Hit testing (screen coordinates)

export function hitTestNode(scene: Scene, positions: Map<string, Point>, camera: Camera, sx: number, sy: number): string | null {
  let best: string | null = null;
  let bestDistance = Infinity;
  for (let i = scene.nodes.length - 1; i >= 0; i -= 1) {
    const node = scene.nodes[i];
    if (node.emphasis === "faint") continue;
    const point = positions.get(node.id);
    if (!point) continue;
    const x = point.x * camera.zoom + camera.x;
    const y = point.y * camera.zoom + camera.y;
    const distance = Math.hypot(sx - x, sy - y);
    const reach = screenRadius(node, camera.zoom) + 5;
    if (distance <= reach && distance < bestDistance) {
      best = node.id;
      bestDistance = distance;
    }
  }
  return best;
}

function distanceToSegment(px: number, py: number, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSq = dx * dx + dy * dy;
  const t = lengthSq === 0 ? 0 : Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / lengthSq));
  return Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy));
}

export function hitTestEdge(scene: Scene, positions: Map<string, Point>, camera: Camera, sx: number, sy: number): string | null {
  let best: string | null = null;
  let bestDistance = 6;
  for (const edge of scene.edges) {
    if (edge.emphasis === "dim") continue;
    const source = positions.get(edge.sourceId);
    const target = positions.get(edge.targetId);
    if (!source || !target) continue;
    const a = toScreen(source, camera);
    const b = toScreen(target, camera);
    const control = curveControl(a, b, edge.curve * camera.zoom, scene.edgeShape);
    let distance: number;
    if (!control) distance = distanceToSegment(sx, sy, a, b);
    else {
      distance = Infinity;
      let previous = a;
      for (let step = 1; step <= 14; step += 1) {
        const t = step / 14;
        const point = {
          x: (1 - t) * (1 - t) * a.x + 2 * (1 - t) * t * control.x + t * t * b.x,
          y: (1 - t) * (1 - t) * a.y + 2 * (1 - t) * t * control.y + t * t * b.y,
        };
        distance = Math.min(distance, distanceToSegment(sx, sy, previous, point));
        previous = point;
      }
    }
    if (distance < bestDistance) {
      best = edge.id;
      bestDistance = distance;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Minimap

export interface MinimapTransform {
  scale: number;
  offsetX: number;
  offsetY: number;
}

/** Overview of every visible note with the current viewport outlined. */
export function drawMinimap(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  dpr: number,
  scene: Scene,
  positions: Map<string, Point>,
  camera: Camera,
  viewWidth: number,
  viewHeight: number,
  palette: GraphPalette
): MinimapTransform | null {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const node of scene.nodes) {
    const point = positions.get(node.id);
    if (!point) continue;
    minX = Math.min(minX, point.x);
    maxX = Math.max(maxX, point.x);
    minY = Math.min(minY, point.y);
    maxY = Math.max(maxY, point.y);
  }
  if (!Number.isFinite(minX)) return null;
  const pad = 8;
  const scale = Math.min((width - pad * 2) / Math.max(1, maxX - minX), (height - pad * 2) / Math.max(1, maxY - minY));
  const offsetX = (width - (maxX - minX) * scale) / 2 - minX * scale;
  const offsetY = (height - (maxY - minY) * scale) / 2 - minY * scale;

  for (const node of scene.nodes) {
    const point = positions.get(node.id);
    if (!point) continue;
    const strong = node.emphasis === "focus" || node.ring !== null;
    ctx.fillStyle = strong
      ? `rgb(${node.ring === "search" ? palette.lexical : palette.brand})`
      : rgba(palette.strong, node.emphasis === "dim" || node.emphasis === "faint" ? 0.3 : 0.75);
    const size = strong ? 3 : 1.8;
    ctx.fillRect(point.x * scale + offsetX - size / 2, point.y * scale + offsetY - size / 2, size, size);
  }

  // The current viewport in minimap space.
  const x0 = (-camera.x / camera.zoom) * scale + offsetX;
  const y0 = (-camera.y / camera.zoom) * scale + offsetY;
  const w = (viewWidth / camera.zoom) * scale;
  const h = (viewHeight / camera.zoom) * scale;
  ctx.fillStyle = rgba(palette.brand, 0.08);
  ctx.strokeStyle = rgba(palette.brand, 0.8);
  ctx.lineWidth = 1;
  ctx.fillRect(x0, y0, w, h);
  ctx.strokeRect(Math.round(x0) + 0.5, Math.round(y0) + 0.5, Math.round(w), Math.round(h));
  return { scale, offsetX, offsetY };
}
