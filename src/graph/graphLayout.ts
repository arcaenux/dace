import type { GraphEdge, GraphNode } from "../knowledge/types.ts";
import {
  buildConfirmedAdjacency,
  buildHierarchyForest,
  computeDegrees,
  computeTimelineBounds,
  detectConnectedComponents,
  nodeKind,
  nodeTimestamp,
  type ComponentAnalysis,
  type NodeKindKey,
} from "./graphModel.ts";

/**
 * Layout engine for Connections.
 *
 * Atlas (the default view) is component-aware:
 *   1. Confirmed relationships define islands; suggestions never do.
 *   2. Each island is laid out on its own with stress majorization over
 *      degree-weighted graph distances (force-directed with a grid for very
 *      large islands), seeded by a radial BFS tree so results are deterministic.
 *   3. Label-aware box overlap removal keeps every title readable.
 *   4. Islands are shelf-packed with a wide gap; notes with no confirmed
 *      relationship go to a separate "not linked yet" block, so nearness
 *      never suggests a connection that does not exist.
 *   5. Saved positions win. Reconciliation only moves islands whose membership
 *      changed (a split, a merge, new notes) and only when they would
 *      otherwise sit against another island.
 *
 * Coordinates are world units; at zoom 1 one unit is one CSS pixel.
 */

export interface Point {
  x: number;
  y: number;
}

/** A saved Atlas position. `g` is the island key when it was saved. */
export interface StoredPosition {
  x: number;
  y: number;
  g?: string;
}

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface NodeGeometry {
  id: string;
  title: string;
  kind: NodeKindKey;
  degree: number;
  radius: number;
  /** Estimated width of the (truncated) label at the canvas label size. */
  labelWidth: number;
}

export interface LayoutInput {
  geometry: Map<string, NodeGeometry>;
  components: ComponentAnalysis;
  /** Unique confirmed neighbours per note, sorted. */
  neighbors: Map<string, string[]>;
}

export const LAYOUT = {
  edgeLength: 150,
  islandGap: 130,
  /** Clearance a changed island must keep from other islands. */
  islandClearance: 80,
  isolatedCellWidth: 200,
  isolatedCellHeight: 76,
  labelFontSize: 12,
  labelMaxChars: 28,
  stressMaxNodes: 350,
} as const;

export function truncateLabel(title: string, maxChars: number = LAYOUT.labelMaxChars): string {
  const clean = (title || "Untitled note").replace(/\s+/g, " ").trim() || "Untitled note";
  if (clean.length <= maxChars) return clean;
  const cut = clean.slice(0, maxChars - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > maxChars * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** Width estimate used for spacing; the renderer measures real text. */
export function estimateLabelWidth(title: string, fontSize: number = LAYOUT.labelFontSize): number {
  return Math.round(truncateLabel(title).length * fontSize * 0.56) + 10;
}

export function nodeRadius(kind: NodeKindKey, degree: number): number {
  const base = kind === "source_note" ? 7.5 : 7;
  // Square-root growth keeps hubs readable without extreme size differences.
  return base + Math.min(6, Math.sqrt(Math.max(0, degree)) * 1.6);
}

export function prepareLayoutInput(nodes: GraphNode[], edges: GraphEdge[]): LayoutInput {
  const degrees = computeDegrees(nodes, edges);
  const geometry = new Map<string, NodeGeometry>();
  for (const node of nodes) {
    const kind = nodeKind(node);
    const degree = degrees.get(node.id) ?? 0;
    geometry.set(node.id, {
      id: node.id,
      title: node.title,
      kind,
      degree,
      radius: nodeRadius(kind, degree),
      labelWidth: estimateLabelWidth(node.title),
    });
  }
  const neighbors = new Map<string, string[]>();
  for (const [id, list] of buildConfirmedAdjacency(edges)) {
    if (!geometry.has(id)) continue;
    neighbors.set(id, [...new Set(list.map((entry) => entry.other).filter((other) => geometry.has(other)))].sort());
  }
  return { geometry, components: detectConnectedComponents(nodes, edges), neighbors };
}

// ---------------------------------------------------------------------------
// Geometry helpers

interface Box {
  cx: number;
  cy: number;
  hw: number;
  hh: number;
}

/** Node plus its label underneath, the space a note needs to stay readable. */
export function nodeBox(point: Point, geometry: NodeGeometry, margin = 0): Box {
  const labelHeight = 16;
  const top = point.y - geometry.radius - 4;
  const bottom = point.y + geometry.radius + 6 + labelHeight;
  return {
    cx: point.x,
    cy: (top + bottom) / 2,
    hw: Math.max(geometry.radius, geometry.labelWidth / 2) + 8 + margin,
    hh: (bottom - top) / 2 + margin,
  };
}

export function emptyBounds(): Bounds {
  return { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
}

export function isEmptyBounds(bounds: Bounds): boolean {
  return !Number.isFinite(bounds.minX) || !Number.isFinite(bounds.maxX);
}

export function boundsOf(ids: Iterable<string>, positions: Map<string, Point>, input: LayoutInput, padding = 0): Bounds {
  const bounds = emptyBounds();
  for (const id of ids) {
    const point = positions.get(id);
    const geometry = input.geometry.get(id);
    if (!point || !geometry) continue;
    const box = nodeBox(point, geometry);
    bounds.minX = Math.min(bounds.minX, box.cx - box.hw);
    bounds.maxX = Math.max(bounds.maxX, box.cx + box.hw);
    bounds.minY = Math.min(bounds.minY, box.cy - box.hh);
    bounds.maxY = Math.max(bounds.maxY, box.cy + box.hh);
  }
  if (isEmptyBounds(bounds)) return bounds;
  return {
    minX: bounds.minX - padding,
    minY: bounds.minY - padding,
    maxX: bounds.maxX + padding,
    maxY: bounds.maxY + padding,
  };
}

function hashUnit(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return ((hash >>> 0) % 100000) / 100000;
}

/** Spatial hash of node boxes, used for overlap and free-space queries. */
class BoxIndex {
  private cells = new Map<string, Array<{ id: string; owner: string; box: Box }>>();
  private cellSize: number;
  constructor(cellSize = 180) {
    this.cellSize = cellSize;
  }

  private range(box: Box) {
    const size = this.cellSize;
    return {
      x0: Math.floor((box.cx - box.hw) / size),
      x1: Math.floor((box.cx + box.hw) / size),
      y0: Math.floor((box.cy - box.hh) / size),
      y1: Math.floor((box.cy + box.hh) / size),
    };
  }

  add(id: string, owner: string, box: Box) {
    const { x0, x1, y0, y1 } = this.range(box);
    for (let x = x0; x <= x1; x += 1) {
      for (let y = y0; y <= y1; y += 1) {
        const key = `${x}:${y}`;
        const list = this.cells.get(key);
        if (list) list.push({ id, owner, box });
        else this.cells.set(key, [{ id, owner, box }]);
      }
    }
  }

  /** True when `box` overlaps any indexed box not owned by `exceptOwner`. */
  hits(box: Box, exceptOwner?: string): boolean {
    const { x0, x1, y0, y1 } = this.range(box);
    for (let x = x0; x <= x1; x += 1) {
      for (let y = y0; y <= y1; y += 1) {
        for (const entry of this.cells.get(`${x}:${y}`) ?? []) {
          if (entry.owner === exceptOwner) continue;
          if (
            Math.abs(entry.box.cx - box.cx) < entry.box.hw + box.hw &&
            Math.abs(entry.box.cy - box.cy) < entry.box.hh + box.hh
          ) {
            return true;
          }
        }
      }
    }
    return false;
  }
}

// ---------------------------------------------------------------------------
// Island layout

/** Preferred length of one relationship; hubs get more room for their leaves. */
function edgeLength(a: NodeGeometry, b: NodeGeometry): number {
  const hub = Math.max(a.degree, b.degree, 1);
  return LAYOUT.edgeLength * (0.75 + 0.3 * Math.sqrt(hub));
}

/** Radial BFS tree from the best-connected note; a stable, crossing-light seed. */
function radialSeed(ids: string[], input: LayoutInput): Map<string, Point> {
  const positions = new Map<string, Point>();
  const idSet = new Set(ids);
  const root = [...ids].sort((a, b) => {
    const da = input.geometry.get(a)?.degree ?? 0;
    const db = input.geometry.get(b)?.degree ?? 0;
    return db - da || (a < b ? -1 : 1);
  })[0];

  const parent = new Map<string, string | null>([[root, null]]);
  const children = new Map<string, string[]>();
  const order = [root];
  for (let head = 0; head < order.length; head += 1) {
    const current = order[head];
    for (const next of input.neighbors.get(current) ?? []) {
      if (!idSet.has(next) || parent.has(next)) continue;
      parent.set(next, current);
      const list = children.get(current) ?? [];
      list.push(next);
      children.set(current, list);
      order.push(next);
    }
  }

  const leafCount = new Map<string, number>();
  for (let i = order.length - 1; i >= 0; i -= 1) {
    const id = order[i];
    const kids = children.get(id) ?? [];
    leafCount.set(id, kids.length === 0 ? 1 : kids.reduce((sum, kid) => sum + (leafCount.get(kid) ?? 1), 0));
  }

  const place = (id: string, depth: number, start: number, end: number) => {
    const angle = (start + end) / 2;
    const radius = depth * LAYOUT.edgeLength;
    positions.set(id, { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius });
    const kids = children.get(id) ?? [];
    const total = kids.reduce((sum, kid) => sum + (leafCount.get(kid) ?? 1), 0);
    let cursor = start;
    for (const kid of kids) {
      const span = ((end - start) * (leafCount.get(kid) ?? 1)) / Math.max(1, total);
      place(kid, depth + 1, cursor, cursor + span);
      cursor += span;
    }
  };
  place(root, 0, 0, Math.PI * 2);

  // Anything unreachable (should not happen inside a component) gets a slot.
  ids.forEach((id, index) => {
    if (!positions.has(id)) positions.set(id, { x: index * 40, y: -LAYOUT.edgeLength });
  });
  return positions;
}

class MinHeap {
  private keys: number[] = [];
  private values: number[] = [];
  get size() {
    return this.keys.length;
  }
  push(key: number, value: number) {
    this.keys.push(key);
    this.values.push(value);
    let i = this.keys.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.keys[p] <= this.keys[i]) break;
      [this.keys[p], this.keys[i]] = [this.keys[i], this.keys[p]];
      [this.values[p], this.values[i]] = [this.values[i], this.values[p]];
      i = p;
    }
  }
  pop(): [number, number] {
    const top: [number, number] = [this.keys[0], this.values[0]];
    const lastKey = this.keys.pop() as number;
    const lastValue = this.values.pop() as number;
    if (this.keys.length > 0) {
      this.keys[0] = lastKey;
      this.values[0] = lastValue;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < this.keys.length && this.keys[l] < this.keys[m]) m = l;
        if (r < this.keys.length && this.keys[r] < this.keys[m]) m = r;
        if (m === i) break;
        [this.keys[m], this.keys[i]] = [this.keys[i], this.keys[m]];
        [this.values[m], this.values[i]] = [this.values[i], this.values[m]];
        i = m;
      }
    }
    return top;
  }
}

/** Stress majorization (localized SMACOF) for small and medium islands. */
function stressLayout(ids: string[], input: LayoutInput, seed: Map<string, Point>): Map<string, Point> {
  const n = ids.length;
  const index = new Map(ids.map((id, i) => [id, i]));
  const adjacency: Array<Array<[number, number]>> = ids.map((id) => {
    const a = input.geometry.get(id) as NodeGeometry;
    return (input.neighbors.get(id) ?? [])
      .filter((other) => index.has(other))
      .map((other) => [index.get(other) as number, edgeLength(a, input.geometry.get(other) as NodeGeometry)]);
  });

  // All-pairs weighted graph distances (Dijkstra from every note).
  const dist = new Float64Array(n * n).fill(Infinity);
  for (let s = 0; s < n; s += 1) {
    const heap = new MinHeap();
    dist[s * n + s] = 0;
    heap.push(0, s);
    while (heap.size > 0) {
      const [d, u] = heap.pop();
      if (d > dist[s * n + u]) continue;
      for (const [v, w] of adjacency[u]) {
        const next = d + w;
        if (next < dist[s * n + v]) {
          dist[s * n + v] = next;
          heap.push(next, v);
        }
      }
    }
  }

  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  ids.forEach((id, i) => {
    const point = seed.get(id) as Point;
    // A tiny deterministic offset breaks perfect symmetry in the seed.
    xs[i] = point.x + (hashUnit(id) - 0.5) * 2;
    ys[i] = point.y + (hashUnit(`${id}:y`) - 0.5) * 2;
  });

  const iterations = n <= 60 ? 260 : n <= 160 ? 160 : 90;
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    let movement = 0;
    for (let i = 0; i < n; i += 1) {
      let sx = 0;
      let sy = 0;
      let sw = 0;
      for (let j = 0; j < n; j += 1) {
        if (i === j) continue;
        const d = dist[i * n + j];
        if (!Number.isFinite(d) || d <= 0) continue;
        const w = 1 / (d * d);
        const dx = xs[i] - xs[j];
        const dy = ys[i] - ys[j];
        const len = Math.hypot(dx, dy) || 1e-6;
        sx += w * (xs[j] + (d * dx) / len);
        sy += w * (ys[j] + (d * dy) / len);
        sw += w;
      }
      if (sw === 0) continue;
      const nx = sx / sw;
      const ny = sy / sw;
      movement += Math.abs(nx - xs[i]) + Math.abs(ny - ys[i]);
      xs[i] = nx;
      ys[i] = ny;
    }
    if (movement / n < 0.05) break;
  }

  const positions = new Map<string, Point>();
  ids.forEach((id, i) => positions.set(id, { x: xs[i], y: ys[i] }));
  return positions;
}

/** Grid-accelerated force-directed layout for very large islands. */
function forceLayout(ids: string[], input: LayoutInput, seed: Map<string, Point>): Map<string, Point> {
  const n = ids.length;
  const index = new Map(ids.map((id, i) => [id, i]));
  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  ids.forEach((id, i) => {
    const point = seed.get(id) as Point;
    xs[i] = point.x;
    ys[i] = point.y;
  });
  const links: Array<[number, number, number]> = [];
  ids.forEach((id, i) => {
    for (const other of input.neighbors.get(id) ?? []) {
      const j = index.get(other);
      if (j === undefined || j <= i) continue;
      links.push([i, j, edgeLength(input.geometry.get(id) as NodeGeometry, input.geometry.get(other) as NodeGeometry)]);
    }
  });

  const k = LAYOUT.edgeLength;
  const cell = k * 2;
  const dispX = new Float64Array(n);
  const dispY = new Float64Array(n);
  const iterations = 220;
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const temperature = k * 0.6 * (1 - iteration / iterations) + 1;
    dispX.fill(0);
    dispY.fill(0);
    const grid = new Map<string, number[]>();
    for (let i = 0; i < n; i += 1) {
      const key = `${Math.floor(xs[i] / cell)}:${Math.floor(ys[i] / cell)}`;
      const list = grid.get(key);
      if (list) list.push(i);
      else grid.set(key, [i]);
    }
    for (let i = 0; i < n; i += 1) {
      const gx = Math.floor(xs[i] / cell);
      const gy = Math.floor(ys[i] / cell);
      for (let ox = -1; ox <= 1; ox += 1) {
        for (let oy = -1; oy <= 1; oy += 1) {
          for (const j of grid.get(`${gx + ox}:${gy + oy}`) ?? []) {
            if (j === i) continue;
            const dx = xs[i] - xs[j];
            const dy = ys[i] - ys[j];
            const d2 = Math.max(dx * dx + dy * dy, 0.01);
            const force = (k * k) / d2;
            dispX[i] += dx * force;
            dispY[i] += dy * force;
          }
        }
      }
    }
    for (const [i, j, length] of links) {
      const dx = xs[i] - xs[j];
      const dy = ys[i] - ys[j];
      const d = Math.hypot(dx, dy) || 0.01;
      const force = (d * d) / length / d;
      dispX[i] -= dx * force;
      dispY[i] -= dy * force;
      dispX[j] += dx * force;
      dispY[j] += dy * force;
    }
    for (let i = 0; i < n; i += 1) {
      const len = Math.hypot(dispX[i], dispY[i]);
      if (len < 1e-6) continue;
      const step = Math.min(len, temperature);
      xs[i] += (dispX[i] / len) * step;
      ys[i] += (dispY[i] / len) * step;
    }
  }
  const positions = new Map<string, Point>();
  ids.forEach((id, i) => positions.set(id, { x: xs[i], y: ys[i] }));
  return positions;
}

/**
 * Pushes overlapping node+label boxes apart along their smaller overlap,
 * using a spatial grid so large islands stay fast. Ids in `fixed` never move.
 */
export function removeOverlaps(
  ids: string[],
  positions: Map<string, Point>,
  input: LayoutInput,
  fixed: Set<string> = new Set(),
  margin = 6,
  maxPasses = 80
): void {
  const items = ids
    .map((id) => ({ id, point: positions.get(id), geometry: input.geometry.get(id) }))
    .filter((item): item is { id: string; point: Point; geometry: NodeGeometry } => Boolean(item.point && item.geometry));
  const cell = 220;
  for (let pass = 0; pass < maxPasses; pass += 1) {
    let moved = false;
    const grid = new Map<string, number[]>();
    const boxes = items.map((item) => nodeBox(item.point, item.geometry, margin / 2));
    boxes.forEach((box, i) => {
      const key = `${Math.floor(box.cx / cell)}:${Math.floor(box.cy / cell)}`;
      const list = grid.get(key);
      if (list) list.push(i);
      else grid.set(key, [i]);
    });
    for (let i = 0; i < items.length; i += 1) {
      const a = boxes[i];
      const gx = Math.floor(a.cx / cell);
      const gy = Math.floor(a.cy / cell);
      for (let ox = -1; ox <= 1; ox += 1) {
        for (let oy = -1; oy <= 1; oy += 1) {
          for (const j of grid.get(`${gx + ox}:${gy + oy}`) ?? []) {
            if (j <= i) continue;
            const b = boxes[j];
            const dx = b.cx - a.cx;
            const dy = b.cy - a.cy;
            const overlapX = a.hw + b.hw - Math.abs(dx);
            const overlapY = a.hh + b.hh - Math.abs(dy);
            if (overlapX <= 0 || overlapY <= 0) continue;
            const fixedA = fixed.has(items[i].id);
            const fixedB = fixed.has(items[j].id);
            if (fixedA && fixedB) continue;
            const shareA = fixedA ? 0 : fixedB ? 1 : 0.5;
            const shareB = 1 - shareA;
            if (overlapX < overlapY) {
              const sign = dx !== 0 ? Math.sign(dx) : items[i].id < items[j].id ? 1 : -1;
              const shift = overlapX + 0.5;
              items[i].point.x -= sign * shift * shareA;
              items[j].point.x += sign * shift * shareB;
              a.cx -= sign * shift * shareA;
              b.cx += sign * shift * shareB;
            } else {
              const sign = dy !== 0 ? Math.sign(dy) : items[i].id < items[j].id ? 1 : -1;
              const shift = overlapY + 0.5;
              items[i].point.y -= sign * shift * shareA;
              items[j].point.y += sign * shift * shareB;
              a.cy -= sign * shift * shareA;
              b.cy += sign * shift * shareB;
            }
            moved = true;
          }
        }
      }
    }
    if (!moved) break;
  }
}

function centerOn(ids: string[], positions: Map<string, Point>, input: LayoutInput, x = 0, y = 0) {
  const bounds = boundsOf(ids, positions, input);
  if (isEmptyBounds(bounds)) return;
  const shiftX = x - (bounds.minX + bounds.maxX) / 2;
  const shiftY = y - (bounds.minY + bounds.maxY) / 2;
  for (const id of ids) {
    const point = positions.get(id);
    if (!point) continue;
    point.x += shiftX;
    point.y += shiftY;
  }
}

/** Lays out one island in local coordinates centred on (0, 0). */
export function layoutIsland(ids: string[], input: LayoutInput): Map<string, Point> {
  if (ids.length === 0) return new Map();
  if (ids.length === 1) return new Map([[ids[0], { x: 0, y: 0 }]]);
  const sorted = [...ids].sort();
  const seed = radialSeed(sorted, input);
  const positions = sorted.length <= LAYOUT.stressMaxNodes ? stressLayout(sorted, input, seed) : forceLayout(sorted, input, seed);
  removeOverlaps(sorted, positions, input);
  centerOn(sorted, positions, input);
  return positions;
}

// ---------------------------------------------------------------------------
// Atlas: fresh layout

function componentKey(ids: string[]): string {
  return ids[0];
}

function isolatedSort(input: LayoutInput) {
  return (a: string, b: string) => {
    const ta = (input.geometry.get(a)?.title ?? "").toLocaleLowerCase();
    const tb = (input.geometry.get(b)?.title ?? "").toLocaleLowerCase();
    return ta !== tb ? (ta < tb ? -1 : 1) : a < b ? -1 : 1;
  };
}

/** Grid block for notes with no confirmed relationship, titles sorted A–Z. */
function placeIsolatedBlock(ids: string[], input: LayoutInput, left: number, top: number, columns: number, out: Map<string, StoredPosition>) {
  [...ids].sort(isolatedSort(input)).forEach((id, index) => {
    out.set(id, {
      x: left + (index % columns) * LAYOUT.isolatedCellWidth + LAYOUT.isolatedCellWidth / 2,
      y: top + Math.floor(index / columns) * LAYOUT.isolatedCellHeight + 20,
      g: id,
    });
  });
}

export interface AtlasResult {
  positions: Map<string, StoredPosition>;
  /** Notes whose saved position or island key changed and should be saved. */
  changed: Set<string>;
}

/** Complete automatic layout: every island laid out and packed from scratch. */
export function computeAtlasLayout(input: LayoutInput): AtlasResult {
  const positions = new Map<string, StoredPosition>();
  const islands = input.components.components.filter((ids) => ids.length > 1);
  const isolated = input.components.components.filter((ids) => ids.length === 1).map((ids) => ids[0]);

  const items = islands.map((ids) => {
    const local = layoutIsland(ids, input);
    const bounds = boundsOf(ids, local, input);
    return { ids, local, bounds, width: bounds.maxX - bounds.minX, height: bounds.maxY - bounds.minY };
  });

  // Shelf packing, tallest islands first, aiming for a landscape atlas.
  const gap = LAYOUT.islandGap;
  const totalArea = items.reduce((sum, item) => sum + (item.width + gap) * (item.height + gap), 0);
  const widest = items.reduce((max, item) => Math.max(max, item.width), 0);
  const rowWidth = Math.max(widest, Math.sqrt(totalArea * 1.7));
  const order = [...items].sort((a, b) => b.height - a.height || b.ids.length - a.ids.length || (a.ids[0] < b.ids[0] ? -1 : 1));

  let cursorX = 0;
  let cursorY = 0;
  let shelfHeight = 0;
  let packedWidth = 0;
  for (const item of order) {
    if (cursorX > 0 && cursorX + item.width > rowWidth) {
      cursorX = 0;
      cursorY += shelfHeight + gap;
      shelfHeight = 0;
    }
    const offsetX = cursorX - item.bounds.minX;
    const offsetY = cursorY - item.bounds.minY;
    const key = componentKey(item.ids);
    for (const id of item.ids) {
      const point = item.local.get(id) as Point;
      positions.set(id, { x: point.x + offsetX, y: point.y + offsetY, g: key });
    }
    cursorX += item.width + gap;
    packedWidth = Math.max(packedWidth, cursorX - gap);
    shelfHeight = Math.max(shelfHeight, item.height);
  }

  if (isolated.length > 0) {
    const cell = LAYOUT.isolatedCellWidth * LAYOUT.isolatedCellHeight;
    const blockWidth = items.length > 0 ? Math.max(packedWidth, LAYOUT.isolatedCellWidth * 3) : Math.sqrt(isolated.length * cell * 2.2);
    const columns = Math.max(1, Math.min(isolated.length, Math.floor(blockWidth / LAYOUT.isolatedCellWidth)));
    const top = items.length > 0 ? cursorY + shelfHeight + gap * 1.3 : 0;
    const left = items.length > 0 ? (packedWidth - columns * LAYOUT.isolatedCellWidth) / 2 : 0;
    placeIsolatedBlock(isolated, input, left, top, columns, positions);
  }

  // Centre the whole atlas on the origin.
  const all = [...positions.keys()];
  const bounds = boundsOf(all, positions, input);
  if (!isEmptyBounds(bounds)) {
    const shiftX = -(bounds.minX + bounds.maxX) / 2;
    const shiftY = -(bounds.minY + bounds.maxY) / 2;
    for (const point of positions.values()) {
      point.x += shiftX;
      point.y += shiftY;
    }
  }
  return { positions, changed: new Set(all) };
}

// ---------------------------------------------------------------------------
// Atlas: reconcile saved positions with the current graph

/**
 * Keeps every saved position that still makes sense and places only what
 * changed. An island is kept untouched when its membership is unchanged,
 * even if the user dragged it somewhere unusual. Islands that split, merged
 * or gained notes keep their anchor part in place; they are only re-laid out
 * when they would otherwise press against another island.
 */
export function reconcileAtlasLayout(input: LayoutInput, stored: Map<string, StoredPosition>): AtlasResult {
  const known = input.components.components.flat().filter((id) => stored.has(id));
  if (known.length === 0) return computeAtlasLayout(input);

  const positions = new Map<string, StoredPosition>();
  const changed = new Set<string>();
  const index = new BoxIndex();
  const clearance = LAYOUT.islandClearance / 2;

  // How many current islands each saved island key is spread across.
  const keySpread = new Map<string, Set<number>>();
  input.components.components.forEach((ids, componentIndex) => {
    for (const id of ids) {
      const g = stored.get(id)?.g;
      if (!g) continue;
      const set = keySpread.get(g) ?? new Set();
      set.add(componentIndex);
      keySpread.set(g, set);
    }
  });

  const accept = (ids: string[], key: string) => {
    for (const id of ids) {
      const point = positions.get(id) as StoredPosition;
      if (point.g !== key) {
        point.g = key;
        changed.add(id);
      }
      index.add(id, key, nodeBox(point, input.geometry.get(id) as NodeGeometry, clearance));
    }
  };

  const intrudes = (ids: string[], key: string, local?: Map<string, Point>, dx = 0, dy = 0) =>
    ids.some((id) => {
      const point = local ? local.get(id) : positions.get(id);
      if (!point) return false;
      return index.hits(nodeBox({ x: point.x + dx, y: point.y + dy }, input.geometry.get(id) as NodeGeometry, clearance), key);
    });

  const pendingIslands: Array<{ ids: string[]; preferred: Point | null }> = [];
  const pendingIsolated: string[] = [];

  input.components.components.forEach((ids) => {
    const key = componentKey(ids);
    const storedIds = ids.filter((id) => stored.has(id));
    if (storedIds.length === 0) {
      if (ids.length === 1) pendingIsolated.push(ids[0]);
      else pendingIslands.push({ ids, preferred: null });
      return;
    }

    // Anchor: the largest group of notes that were saved as one island.
    const groups = new Map<string, string[]>();
    for (const id of storedIds) {
      const g = stored.get(id)?.g ?? `?${id}`;
      const list = groups.get(g) ?? [];
      list.push(id);
      groups.set(g, list);
    }
    const [anchorKey, anchorIds] = [...groups.entries()].sort((a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : 1))[0];
    const unchanged =
      storedIds.length === ids.length &&
      groups.size === 1 &&
      !anchorKey.startsWith("?") &&
      (keySpread.get(anchorKey)?.size ?? 0) === 1;

    for (const id of anchorIds) {
      const saved = stored.get(id) as StoredPosition;
      positions.set(id, { x: saved.x, y: saved.y, g: saved.g });
    }

    if (unchanged) {
      accept(ids, key);
      return;
    }

    const anchorBounds = boundsOf(anchorIds, positions, input);
    const preferred = { x: (anchorBounds.minX + anchorBounds.maxX) / 2, y: (anchorBounds.minY + anchorBounds.maxY) / 2 };
    const newcomers = ids.filter((id) => !anchorIds.includes(id));

    if (ids.length === 1) {
      // A note that lost its last link: keep it only if it is not sitting
      // against an island it no longer belongs to.
      if (intrudes(ids, key)) {
        positions.delete(ids[0]);
        pendingIsolated.push(ids[0]);
      } else {
        accept(ids, key);
      }
      return;
    }

    if (newcomers.length <= Math.max(3, Math.ceil(anchorIds.length * 0.25))) {
      attachNewcomers(newcomers, anchorIds, positions, input);
      for (const id of newcomers) changed.add(id);
      if (!intrudes(ids, key)) {
        accept(ids, key);
        return;
      }
    }
    for (const id of ids) positions.delete(id);
    pendingIslands.push({ ids, preferred });
  });

  // Islands that need a fresh local layout go to the nearest free space,
  // preferring where their anchor used to be.
  const placed = [...positions.values()];
  const centroid = placed.length > 0
    ? { x: placed.reduce((s, p) => s + p.x, 0) / placed.length, y: placed.reduce((s, p) => s + p.y, 0) / placed.length }
    : { x: 0, y: 0 };
  for (const { ids, preferred } of pendingIslands) {
    const key = componentKey(ids);
    const local = layoutIsland(ids, input);
    const spot = findFreeSpot(ids, local, preferred ?? centroid, (dx, dy) => intrudes(ids, key, local, dx, dy));
    for (const id of ids) {
      const point = local.get(id) as Point;
      positions.set(id, { x: point.x + spot.x, y: point.y + spot.y, g: key });
      changed.add(id);
    }
    accept(ids, key);
  }

  if (pendingIsolated.length > 0) {
    placeIntoIsolatedBlock(pendingIsolated, positions, input, index, clearance);
    for (const id of pendingIsolated) changed.add(id);
  }
  return { positions, changed };
}

/**
 * Re-lays out one island where it is, leaving every other note untouched. If
 * the new arrangement is larger and would touch a neighbour, the island moves
 * to the nearest free space instead.
 */
export function rearrangeIsland(input: LayoutInput, current: Map<string, StoredPosition>, islandIds: string[]): AtlasResult {
  const ids = [...islandIds].sort();
  const key = componentKey(ids);
  const positions = new Map<string, StoredPosition>([...current].map(([id, point]) => [id, { ...point }]));
  const before = boundsOf(ids, positions, input);
  const center = isEmptyBounds(before) ? { x: 0, y: 0 } : { x: (before.minX + before.maxX) / 2, y: (before.minY + before.maxY) / 2 };
  const clearance = LAYOUT.islandClearance / 2;
  const index = new BoxIndex();
  const inIsland = new Set(ids);
  for (const [id, point] of positions) {
    if (inIsland.has(id)) continue;
    const geometry = input.geometry.get(id);
    if (!geometry) continue;
    const owner = input.components.components[input.components.componentByNode.get(id) ?? -1]?.[0] ?? id;
    index.add(id, owner, nodeBox(point, geometry, clearance));
  }
  const local = layoutIsland(ids, input);
  const spot = findFreeSpot(ids, local, center, (dx, dy) =>
    ids.some((id) => {
      const point = local.get(id) as Point;
      return index.hits(nodeBox({ x: point.x + dx, y: point.y + dy }, input.geometry.get(id) as NodeGeometry, clearance), key);
    })
  );
  for (const id of ids) {
    const point = local.get(id) as Point;
    positions.set(id, { x: point.x + spot.x, y: point.y + spot.y, g: key });
  }
  return { positions, changed: new Set(ids) };
}

/** Puts a few new notes beside their already-placed neighbours. */
function attachNewcomers(newcomers: string[], anchorIds: string[], positions: Map<string, StoredPosition>, input: LayoutInput) {
  const placed = new Set(anchorIds);
  const remaining = new Set(newcomers);
  const fixed = new Set(anchorIds);
  let guard = newcomers.length * 2 + 2;
  while (remaining.size > 0 && guard > 0) {
    guard -= 1;
    for (const id of [...remaining].sort()) {
      const anchors = (input.neighbors.get(id) ?? []).filter((other) => placed.has(other));
      if (anchors.length === 0) continue;
      const ax = anchors.reduce((s, other) => s + (positions.get(other) as Point).x, 0) / anchors.length;
      const ay = anchors.reduce((s, other) => s + (positions.get(other) as Point).y, 0) / anchors.length;
      // Try directions around the neighbour; keep the one with most room.
      let best: Point = { x: ax + LAYOUT.edgeLength, y: ay };
      let bestScore = -Infinity;
      const start = hashUnit(id) * Math.PI * 2;
      for (let step = 0; step < 16; step += 1) {
        const angle = start + (step / 16) * Math.PI * 2;
        const candidate = { x: ax + Math.cos(angle) * LAYOUT.edgeLength, y: ay + Math.sin(angle) * LAYOUT.edgeLength };
        let nearest = Infinity;
        for (const other of placed) {
          const point = positions.get(other) as Point;
          nearest = Math.min(nearest, Math.hypot(point.x - candidate.x, point.y - candidate.y));
        }
        if (nearest > bestScore) {
          bestScore = nearest;
          best = candidate;
        }
      }
      positions.set(id, { x: best.x, y: best.y });
      placed.add(id);
      remaining.delete(id);
    }
  }
  for (const id of remaining) positions.set(id, { x: 0, y: 0 });
  removeOverlaps([...placed, ...remaining], positions, input, fixed);
}

/** Spiral search for the nearest offset where an island fits without touching others. */
function findFreeSpot(ids: string[], local: Map<string, Point>, preferred: Point, blocked: (dx: number, dy: number) => boolean): Point {
  if (!blocked(preferred.x, preferred.y)) return preferred;
  let extent = 0;
  for (const id of ids) {
    const point = local.get(id) as Point;
    extent = Math.max(extent, Math.abs(point.x), Math.abs(point.y));
  }
  const step = Math.max(60, extent / 3);
  for (let ring = 1; ring < 80; ring += 1) {
    const radius = ring * step;
    const samples = Math.max(8, Math.round((Math.PI * 2 * radius) / step));
    for (let s = 0; s < samples; s += 1) {
      const angle = (s / samples) * Math.PI * 2;
      const x = preferred.x + Math.cos(angle) * radius;
      const y = preferred.y + Math.sin(angle) * radius;
      if (!blocked(x, y)) return { x, y };
    }
  }
  return { x: preferred.x + 80 * step, y: preferred.y };
}

/** Adds newly unlinked notes to the free slots of the "not linked yet" block. */
function placeIntoIsolatedBlock(
  ids: string[],
  positions: Map<string, StoredPosition>,
  input: LayoutInput,
  index: BoxIndex,
  clearance: number
) {
  const isolatedPlaced = input.components.components
    .filter((component) => component.length === 1 && positions.has(component[0]))
    .map((component) => component[0]);
  const cellW = LAYOUT.isolatedCellWidth;
  const cellH = LAYOUT.isolatedCellHeight;
  let left: number;
  let top: number;
  let columns: number;
  if (isolatedPlaced.length > 0) {
    const xs = isolatedPlaced.map((id) => (positions.get(id) as Point).x);
    const ys = isolatedPlaced.map((id) => (positions.get(id) as Point).y);
    left = Math.min(...xs) - cellW / 2;
    top = Math.min(...ys) - 20;
    columns = Math.max(3, Math.round((Math.max(...xs) - Math.min(...xs)) / cellW) + 1);
  } else {
    const all = boundsOf(positions.keys(), positions, input);
    left = isEmptyBounds(all) ? 0 : all.minX;
    top = isEmptyBounds(all) ? 0 : all.maxY + LAYOUT.islandGap * 1.3;
    const width = isEmptyBounds(all) ? cellW * 4 : Math.max(cellW * 3, all.maxX - all.minX);
    columns = Math.max(1, Math.floor(width / cellW));
  }
  let slot = 0;
  for (const id of [...ids].sort(isolatedSort(input))) {
    const geometry = input.geometry.get(id) as NodeGeometry;
    for (let guard = 0; guard < 100000; guard += 1, slot += 1) {
      const point = { x: left + (slot % columns) * cellW + cellW / 2, y: top + Math.floor(slot / columns) * cellH + 20 };
      // Indexed boxes already carry the island clearance; compare the raw
      // slot against them so neighbouring grid cells stay usable.
      if (index.hits(nodeBox(point, geometry, -clearance + 2))) continue;
      positions.set(id, { ...point, g: id });
      index.add(id, id, nodeBox(point, geometry, clearance));
      slot += 1;
      break;
    }
  }
}

// ---------------------------------------------------------------------------
// Island outlines

export interface IslandFrame {
  key: string;
  ids: string[];
  hull: Point[];
  bounds: Bounds;
}

export function convexHull(points: Point[]): Point[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (sorted.length <= 2) return sorted;
  const cross = (o: Point, a: Point, b: Point) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Point[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Point[] = [];
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

export function computeIslandFrames(input: LayoutInput, positions: Map<string, Point>): IslandFrame[] {
  return input.components.components
    .filter((ids) => ids.length > 1)
    .map((ids) => {
      const points = ids.map((id) => positions.get(id)).filter((point): point is Point => Boolean(point));
      // Include the label area so outlines wrap titles, not just dots.
      const expanded = points.flatMap((point) => [point, { x: point.x, y: point.y + 22 }]);
      return { key: componentKey(ids), ids, hull: convexHull(expanded), bounds: boundsOf(ids, positions, input) };
    });
}

/** Bounds of the "not linked yet" block when its notes still sit together. */
export function isolatedBlockBounds(input: LayoutInput, positions: Map<string, Point>): Bounds | null {
  const ids = input.components.components.filter((ids) => ids.length === 1).map((ids) => ids[0]);
  if (ids.length === 0) return null;
  const bounds = boundsOf(ids, positions, input, 14);
  if (isEmptyBounds(bounds)) return null;
  // Only caption the block if no island sits inside it.
  const islands = computeIslandFrames(input, positions);
  const overlapping = islands.some(
    (frame) =>
      frame.bounds.minX < bounds.maxX && frame.bounds.maxX > bounds.minX && frame.bounds.minY < bounds.maxY && frame.bounds.maxY > bounds.minY
  );
  return overlapping ? null : bounds;
}

// ---------------------------------------------------------------------------
// Structure (hierarchy) and Timeline layouts

export type LabelSide = "below" | "right";

export interface Connector {
  /** Relationship this line stands for, for highlighting. */
  edgeId: string;
  points: number[];
}

export interface Caption {
  x: number;
  y: number;
  text: string;
  align?: "left" | "center";
}

export interface ModeLayout {
  positions: Map<string, Point>;
  labelSide: Map<string, LabelSide>;
  connectors: Connector[];
  captions: Caption[];
  bands: Array<{ y0: number; y1: number; label: string }>;
  ticks: Array<{ x: number; label: string }>;
  timeScale: { min: number; max: number; x0: number; x1: number } | null;
  axisY: number;
  bounds: Bounds;
  /** Ids drawn in this mode; others are hidden. */
  included: Set<string>;
  /** Structural edges outside the tree (second parents). */
  extraEdgeIds: Set<string>;
  treeEdgeIds: Set<string>;
}

function emptyModeLayout(): ModeLayout {
  return {
    positions: new Map(),
    labelSide: new Map(),
    connectors: [],
    captions: [],
    bands: [],
    ticks: [],
    timeScale: null,
    axisY: 0,
    bounds: emptyBounds(),
    included: new Set(),
    extraEdgeIds: new Set(),
    treeEdgeIds: new Set(),
  };
}

const TREE_ROW = 132;
const LIST_ROW = 34;
const LIST_ROWS_PER_COLUMN = 9;
const LIST_THRESHOLD = 6;

/**
 * Tidy top-down tree built only from structural relations. Many leaf children
 * are listed in columns under their parent (like an outline) so wide
 * branches stay readable.
 */
export function computeHierarchyLayout(nodes: GraphNode[], edges: GraphEdge[], input: LayoutInput): ModeLayout {
  const layout = emptyModeLayout();
  const forest = buildHierarchyForest(nodes, edges);
  const edgeByChild = new Map<string, string>();
  for (const edge of forest.treeEdges) {
    edgeByChild.set(edge.source, edge.id);
    layout.treeEdgeIds.add(edge.id);
  }
  for (const edge of forest.extraEdges) layout.extraEdgeIds.add(edge.id);

  const slotWidth = (id: string) => Math.max(120, (input.geometry.get(id)?.labelWidth ?? 120) + 28);
  const listColumnWidth = (ids: string[]) => Math.max(...ids.map((id) => (input.geometry.get(id)?.labelWidth ?? 100) + 44), 150);

  const measure = new Map<string, number>();
  const widthOf = (id: string): number => {
    const cached = measure.get(id);
    if (cached !== undefined) return cached;
    const kids = forest.childrenByNode.get(id) ?? [];
    const leaves = kids.filter((kid) => !forest.childrenByNode.has(kid));
    const branches = kids.filter((kid) => forest.childrenByNode.has(kid));
    let width: number;
    if (kids.length === 0) width = slotWidth(id);
    else if (leaves.length > LIST_THRESHOLD) {
      let listWidth = 0;
      for (let c = 0; c < leaves.length; c += LIST_ROWS_PER_COLUMN) listWidth += listColumnWidth(leaves.slice(c, c + LIST_ROWS_PER_COLUMN));
      width = Math.max(slotWidth(id), branches.reduce((s, kid) => s + widthOf(kid), 0) + listWidth);
    } else {
      width = Math.max(slotWidth(id), kids.reduce((s, kid) => s + widthOf(kid), 0));
    }
    measure.set(id, width);
    return width;
  };

  const place = (id: string, depth: number, left: number) => {
    const y = depth * TREE_ROW;
    const width = widthOf(id);
    const kids = forest.childrenByNode.get(id) ?? [];
    const leaves = kids.filter((kid) => !forest.childrenByNode.has(kid));
    const listMode = leaves.length > LIST_THRESHOLD;
    const rowKids = listMode ? kids.filter((kid) => forest.childrenByNode.has(kid)) : kids;
    let listWidth = 0;
    if (listMode) {
      for (let c = 0; c < leaves.length; c += LIST_ROWS_PER_COLUMN) listWidth += listColumnWidth(leaves.slice(c, c + LIST_ROWS_PER_COLUMN));
    }
    const contentWidth = rowKids.reduce((s, kid) => s + widthOf(kid), 0) + listWidth;
    let cursor = left + (width - contentWidth) / 2;
    const x = left + width / 2;
    layout.positions.set(id, { x, y });
    layout.included.add(id);
    const radius = input.geometry.get(id)?.radius ?? 8;
    const busY = y + TREE_ROW * 0.5;

    for (const kid of rowKids) {
      const kidWidth = widthOf(kid);
      place(kid, depth + 1, cursor);
      const kidPoint = layout.positions.get(kid) as Point;
      const kidRadius = input.geometry.get(kid)?.radius ?? 8;
      layout.connectors.push({
        edgeId: edgeByChild.get(kid) ?? "",
        points: [x, y + radius + 24, x, busY, kidPoint.x, busY, kidPoint.x, kidPoint.y - kidRadius - 4],
      });
      cursor += kidWidth;
    }

    if (listMode) {
      for (let c = 0; c < leaves.length; c += LIST_ROWS_PER_COLUMN) {
        const column = leaves.slice(c, c + LIST_ROWS_PER_COLUMN);
        const spineX = cursor + 14;
        column.forEach((kid, row) => {
          const kidY = y + TREE_ROW * 0.78 + row * LIST_ROW;
          const kidX = spineX + 22;
          layout.positions.set(kid, { x: kidX, y: kidY });
          layout.labelSide.set(kid, "right");
          layout.included.add(kid);
          layout.connectors.push({
            edgeId: edgeByChild.get(kid) ?? "",
            points: [x, y + radius + 24, x, busY, spineX, busY, spineX, kidY, kidX - (input.geometry.get(kid)?.radius ?? 7) - 3, kidY],
          });
        });
        cursor += listColumnWidth(column);
      }
    }
  };

  const roots = [...forest.roots].sort((a, b) => widthOf(b) - widthOf(a) || (a < b ? -1 : 1));
  let left = 0;
  for (const root of roots) {
    place(root, 0, left);
    left += widthOf(root) + 64;
  }

  let treeBottom = -Infinity;
  for (const id of layout.included) {
    const point = layout.positions.get(id) as Point;
    treeBottom = Math.max(treeBottom, point.y + (layout.labelSide.get(id) === "right" ? 20 : 40));
  }
  const treeWidth = Math.max(left - 64, LAYOUT.isolatedCellWidth * 3);

  if (forest.orphans.length > 0) {
    const columns = Math.max(1, Math.min(forest.orphans.length, Math.floor(treeWidth / LAYOUT.isolatedCellWidth)));
    const top = Number.isFinite(treeBottom) ? treeBottom + 110 : 0;
    const blockLeft = (treeWidth - columns * LAYOUT.isolatedCellWidth) / 2;
    forest.orphans.forEach((id, index) => {
      layout.positions.set(id, {
        x: blockLeft + (index % columns) * LAYOUT.isolatedCellWidth + LAYOUT.isolatedCellWidth / 2,
        y: top + Math.floor(index / columns) * LAYOUT.isolatedCellHeight + 20,
      });
      layout.included.add(id);
    });
    layout.captions.push({ x: blockLeft, y: top - 24, text: `No structural links · ${forest.orphans.length}`, align: "left" });
  }

  layout.bounds = boundsOf(layout.included, layout.positions, input, 40);
  return layout;
}

const LANE_ORDER: Array<NodeKindKey | "undated"> = ["source_note", "note", "concept", "inbox", "undated"];
export const LANE_LABELS: Record<NodeKindKey | "undated", string> = {
  source_note: "Source notes",
  note: "Notes",
  concept: "Concepts",
  inbox: "Inbox",
  undated: "No date",
};

const DAY = 86_400_000;

function niceTicks(min: number, max: number, x0: number, x1: number): Array<{ x: number; label: string }> {
  const span = Math.max(1, max - min);
  const target = Math.max(2, Math.floor((x1 - x0) / 150));
  const units: Array<{ ms: number; kind: "day" | "week" | "month" | "quarter" | "year" }> = [
    { ms: DAY, kind: "day" },
    { ms: DAY * 7, kind: "week" },
    { ms: DAY * 30.4, kind: "month" },
    { ms: DAY * 91, kind: "quarter" },
    { ms: DAY * 365, kind: "year" },
  ];
  const unit = units.find((candidate) => span / candidate.ms <= target) ?? units[units.length - 1];
  const scale = (t: number) => x0 + ((t - min) / span) * (x1 - x0);
  const ticks: Array<{ x: number; label: string }> = [];
  const start = new Date(min);
  let cursor: Date;
  if (unit.kind === "day" || unit.kind === "week") {
    cursor = new Date(start.getFullYear(), start.getMonth(), start.getDate());
    if (unit.kind === "week") cursor.setDate(cursor.getDate() - ((cursor.getDay() + 6) % 7));
  } else if (unit.kind === "year") {
    cursor = new Date(start.getFullYear(), 0, 1);
  } else {
    const month = unit.kind === "quarter" ? Math.floor(start.getMonth() / 3) * 3 : start.getMonth();
    cursor = new Date(start.getFullYear(), month, 1);
  }
  const dayFormat = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });
  const monthFormat = new Intl.DateTimeFormat(undefined, { month: "short", year: "numeric" });
  for (let guard = 0; guard < 400 && cursor.getTime() <= max; guard += 1) {
    if (cursor.getTime() >= min) {
      const label =
        unit.kind === "year"
          ? String(cursor.getFullYear())
          : unit.kind === "day" || unit.kind === "week"
            ? dayFormat.format(cursor)
            : monthFormat.format(cursor);
      ticks.push({ x: scale(cursor.getTime()), label });
    }
    if (unit.kind === "day") cursor.setDate(cursor.getDate() + 1);
    else if (unit.kind === "week") cursor.setDate(cursor.getDate() + 7);
    else if (unit.kind === "month") cursor.setMonth(cursor.getMonth() + 1);
    else if (unit.kind === "quarter") cursor.setMonth(cursor.getMonth() + 3);
    else cursor.setFullYear(cursor.getFullYear() + 1);
  }
  return ticks;
}

/**
 * Notes on a real creation-time axis, one lane per note kind. Notes created
 * close together stack into sub-rows instead of being shifted in time; notes
 * without a timestamp go to a separate lane instead of being given a date.
 */
export function computeTimelineLayout(nodes: GraphNode[], edges: GraphEdge[], input: LayoutInput): ModeLayout {
  const layout = emptyModeLayout();
  const bounds = computeTimelineBounds(nodes, edges);
  const span = Math.max(DAY, bounds.max - bounds.min);
  const width = Math.max(960, Math.min(9000, nodes.length * 70));
  const x0 = 0;
  const x1 = width;
  const minSpacing = 150;
  const subRowHeight = 54;
  const laneGap = 46;
  const maxSubRows = 8;

  const lanes = new Map<NodeKindKey | "undated", Array<{ id: string; time: number | null }>>();
  for (const node of nodes) {
    const time = nodeTimestamp(node);
    const lane = time === null ? "undated" : nodeKind(node);
    const list = lanes.get(lane) ?? [];
    list.push({ id: node.id, time });
    lanes.set(lane, list);
  }

  let laneTop = 0;
  for (const lane of LANE_ORDER) {
    const entries = lanes.get(lane);
    if (!entries || entries.length === 0) continue;
    entries.sort((a, b) => (a.time ?? 0) - (b.time ?? 0) || (a.id < b.id ? -1 : 1));
    const lastX: number[] = [];
    const rowOf = new Map<string, { x: number; row: number }>();
    entries.forEach((entry, index) => {
      const exactX = entry.time === null ? x0 + index * minSpacing : x0 + ((entry.time - bounds.min) / span) * (x1 - x0);
      let row = lastX.findIndex((last) => exactX - last >= minSpacing);
      let x = exactX;
      if (row === -1) {
        if (lastX.length < maxSubRows) row = lastX.length;
        else {
          row = lastX.indexOf(Math.min(...lastX));
          x = lastX[row] + minSpacing;
        }
      }
      lastX[row] = x;
      rowOf.set(entry.id, { x, row });
    });
    const rows = Math.max(1, lastX.length);
    for (const entry of entries) {
      const { x, row } = rowOf.get(entry.id) as { x: number; row: number };
      layout.positions.set(entry.id, { x, y: laneTop + 30 + row * subRowHeight });
      layout.included.add(entry.id);
    }
    const laneBottom = laneTop + 30 + (rows - 1) * subRowHeight + 34;
    layout.bands.push({ y0: laneTop, y1: laneBottom, label: LANE_LABELS[lane] });
    laneTop = laneBottom + laneGap;
  }

  if (bounds.hasTimestamps) {
    layout.timeScale = { min: bounds.min, max: bounds.min + span, x0, x1 };
    layout.ticks = niceTicks(bounds.min, bounds.min + span, x0, x1);
  }
  layout.axisY = -34;
  const nodeBounds = boundsOf(layout.included, layout.positions, input, 40);
  layout.bounds = isEmptyBounds(nodeBounds)
    ? nodeBounds
    : { minX: Math.min(nodeBounds.minX, x0 - 150), minY: layout.axisY - 40, maxX: Math.max(nodeBounds.maxX, x1 + 40), maxY: nodeBounds.maxY };
  return layout;
}

// ---------------------------------------------------------------------------
// Camera

export interface Camera {
  /** Screen position of the world origin. */
  x: number;
  y: number;
  zoom: number;
}

export const ZOOM_LIMITS = { min: 0.06, max: 2.5 };

export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/**
 * Camera that shows `bounds` inside the viewport minus `padding`. Padding is
 * either uniform or per side, so overlays (toolbar, rail, inspector, status)
 * never cover what was just fitted.
 */
export function fitCamera(bounds: Bounds, width: number, height: number, padding: number | Insets = 64, maxZoom = 1.25): Camera {
  if (isEmptyBounds(bounds) || width <= 0 || height <= 0) return { x: width / 2, y: height / 2, zoom: 1 };
  const inset = typeof padding === "number" ? { top: padding, right: padding, bottom: padding, left: padding } : padding;
  // Never let the insets eat the whole viewport on a small window.
  const availWidth = Math.max(width * 0.35, width - inset.left - inset.right);
  const availHeight = Math.max(height * 0.35, height - inset.top - inset.bottom);
  const left = Math.min(inset.left, width - availWidth);
  const top = Math.min(inset.top, height - availHeight);
  const boundsWidth = Math.max(1, bounds.maxX - bounds.minX);
  const boundsHeight = Math.max(1, bounds.maxY - bounds.minY);
  const zoom = Math.min(maxZoom, Math.max(ZOOM_LIMITS.min, Math.min(availWidth / boundsWidth, availHeight / boundsHeight)));
  const cx = (bounds.minX + bounds.maxX) / 2;
  const cy = (bounds.minY + bounds.maxY) / 2;
  return { x: left + availWidth / 2 - cx * zoom, y: top + availHeight / 2 - cy * zoom, zoom };
}

export function centerCameraOn(point: Point, width: number, height: number, zoom: number): Camera {
  return { x: width / 2 - point.x * zoom, y: height / 2 - point.y * zoom, zoom };
}
