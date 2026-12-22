import test from "node:test";
import assert from "node:assert/strict";
import type { GraphEdge, GraphNode } from "../src/knowledge/types.ts";
import {
  LAYOUT,
  boundsOf,
  computeAtlasLayout,
  computeHierarchyLayout,
  computeIslandFrames,
  computeTimelineLayout,
  fitCamera,
  isolatedBlockBounds,
  nodeBox,
  prepareLayoutInput,
  reconcileAtlasLayout,
  rearrangeIsland,
  truncateLabel,
  type LayoutInput,
  type Point,
  type StoredPosition,
} from "../src/graph/graphLayout.ts";
import { node, typed, mention, semantic } from "./graphFixtures.ts";

function boxesOverlap(a: ReturnType<typeof nodeBox>, b: ReturnType<typeof nodeBox>) {
  return Math.abs(a.cx - b.cx) < a.hw + b.hw - 0.5 && Math.abs(a.cy - b.cy) < a.hh + b.hh - 0.5;
}

function assertNoOverlaps(ids: string[], positions: Map<string, Point>, input: LayoutInput) {
  for (let i = 0; i < ids.length; i += 1) {
    for (let j = i + 1; j < ids.length; j += 1) {
      const a = nodeBox(positions.get(ids[i]) as Point, input.geometry.get(ids[i])!);
      const b = nodeBox(positions.get(ids[j]) as Point, input.geometry.get(ids[j])!);
      assert.equal(boxesOverlap(a, b), false, `${ids[i]} and ${ids[j]} overlap`);
    }
  }
}

/** Smallest box-to-box gap between two sets of notes. */
function gapBetween(a: string[], b: string[], positions: Map<string, Point>, input: LayoutInput) {
  let gap = Infinity;
  for (const x of a) {
    for (const y of b) {
      const p = nodeBox(positions.get(x) as Point, input.geometry.get(x)!);
      const q = nodeBox(positions.get(y) as Point, input.geometry.get(y)!);
      const dx = Math.max(0, Math.abs(p.cx - q.cx) - p.hw - q.hw);
      const dy = Math.max(0, Math.abs(p.cy - q.cy) - p.hh - q.hh);
      gap = Math.min(gap, Math.hypot(dx, dy));
    }
  }
  return gap;
}

function library(): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  // A star island, a chain island, a triangle, and three unlinked notes.
  for (const id of ["hub", "s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8"]) nodes.push(node(id, { title: `Star ${id}` }));
  for (let i = 1; i <= 8; i += 1) edges.push(typed(`star${i}`, `s${i}`, "hub"));
  for (const id of ["c1", "c2", "c3", "c4", "c5"]) nodes.push(node(id, { title: `Chain ${id}` }));
  for (let i = 1; i < 5; i += 1) edges.push(mention(`c${i}`, `c${i + 1}`));
  for (const id of ["t1", "t2", "t3"]) nodes.push(node(id, { title: `Triangle ${id}` }));
  edges.push(typed("tr1", "t1", "t2"), typed("tr2", "t2", "t3"), typed("tr3", "t3", "t1"));
  for (const id of ["lonely1", "lonely2", "lonely3"]) nodes.push(node(id, { title: `Unlinked ${id}` }));
  // Strong meaning suggestions between islands must not pull them together.
  edges.push(semantic("hub", "c1", 0.95), semantic("t1", "lonely1", 0.97));
  return { nodes, edges };
}

test("truncated labels keep word boundaries", () => {
  assert.equal(truncateLabel("Short"), "Short");
  const long = truncateLabel("A very long note title that keeps going well past the limit");
  assert.ok(long.length <= LAYOUT.labelMaxChars);
  assert.ok(long.endsWith("…"));
  assert.equal(truncateLabel(""), "Untitled note");
});

test("atlas lays out disconnected components as separated islands", () => {
  const { nodes, edges } = library();
  const input = prepareLayoutInput(nodes, edges);
  const { positions } = computeAtlasLayout(input);
  assert.equal(positions.size, nodes.length);
  for (const point of positions.values()) assert.ok(Number.isFinite(point.x) && Number.isFinite(point.y));

  const components = input.components.components;
  for (let i = 0; i < components.length; i += 1) {
    for (let j = i + 1; j < components.length; j += 1) {
      const gap = gapBetween(components[i], components[j], positions, input);
      const bothIsolated = components[i].length === 1 && components[j].length === 1;
      assert.ok(
        gap >= (bothIsolated ? 0 : LAYOUT.islandClearance),
        `components ${components[i][0]} and ${components[j][0]} are only ${gap.toFixed(1)} apart`
      );
    }
  }
  assertNoOverlaps(nodes.map((n) => n.id), positions, input);
});

test("unlinked notes sit in their own block away from every island", () => {
  const { nodes, edges } = library();
  const input = prepareLayoutInput(nodes, edges);
  const { positions } = computeAtlasLayout(input);
  const block = isolatedBlockBounds(input, positions);
  assert.ok(block, "the unlinked block is captioned");
  for (const frame of computeIslandFrames(input, positions)) {
    const separated =
      frame.bounds.maxX < block!.minX || frame.bounds.minX > block!.maxX || frame.bounds.maxY < block!.minY || frame.bounds.minY > block!.maxY;
    assert.ok(separated, `island ${frame.key} overlaps the unlinked block`);
  }
});

test("connected notes are closer to their neighbours than to other islands", () => {
  const { nodes, edges } = library();
  const input = prepareLayoutInput(nodes, edges);
  const { positions } = computeAtlasLayout(input);
  const d = (a: string, b: string) => Math.hypot(positions.get(a)!.x - positions.get(b)!.x, positions.get(a)!.y - positions.get(b)!.y);
  assert.ok(d("hub", "s1") < d("hub", "c1"), "a meaning suggestion does not pull islands together");
  assert.ok(d("c1", "c2") < d("c1", "t1"));
});

test("layout is deterministic", () => {
  const { nodes, edges } = library();
  const first = computeAtlasLayout(prepareLayoutInput(nodes, edges)).positions;
  const second = computeAtlasLayout(prepareLayoutInput([...nodes].reverse(), [...edges].reverse())).positions;
  for (const [id, point] of first) {
    assert.ok(Math.abs(point.x - second.get(id)!.x) < 1e-6 && Math.abs(point.y - second.get(id)!.y) < 1e-6, id);
  }
});

test("dense islands keep node labels apart", () => {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  for (let i = 0; i < 40; i += 1) nodes.push(node(`n${i}`, { title: `Dense cluster note number ${i} with a long title` }));
  let e = 0;
  for (let i = 0; i < 40; i += 1) {
    for (let j = i + 1; j < 40; j += 1) {
      if ((i * 7 + j * 3) % 5 === 0) edges.push(typed(`d${e++}`, `n${i}`, `n${j}`));
    }
    edges.push(typed(`ring${i}`, `n${i}`, `n${(i + 1) % 40}`));
  }
  const input = prepareLayoutInput(nodes, edges);
  assert.equal(input.components.components.length, 1);
  const { positions } = computeAtlasLayout(input);
  assertNoOverlaps(nodes.map((n) => n.id), positions, input);
});

test("saved positions are kept and only new notes are placed", () => {
  const { nodes, edges } = library();
  const input = prepareLayoutInput(nodes, edges);
  const first = computeAtlasLayout(input).positions;

  // The user drags the star hub somewhere else.
  const stored = new Map<string, StoredPosition>([...first].map(([id, p]) => [id, { ...p }]));
  stored.get("hub")!.x += 37;
  stored.get("hub")!.y -= 21;

  const again = reconcileAtlasLayout(prepareLayoutInput(nodes, edges), stored);
  assert.equal(again.changed.size, 0, "nothing changed, nothing to save");
  for (const [id, point] of stored) {
    assert.equal(again.positions.get(id)!.x, point.x, `${id} moved`);
    assert.equal(again.positions.get(id)!.y, point.y, `${id} moved`);
  }

  // A new note linked to the triangle joins it without moving anyone else.
  const grown = [...nodes, node("t4", { title: "Triangle t4" })];
  const grownEdges = [...edges, typed("tr4", "t4", "t1")];
  const result = reconcileAtlasLayout(prepareLayoutInput(grown, grownEdges), stored);
  for (const [id, point] of stored) {
    assert.equal(result.positions.get(id)!.x, point.x, `${id} moved when a note was added`);
  }
  assert.ok(result.changed.has("t4"));
  const t4 = result.positions.get("t4")!;
  const t1 = result.positions.get("t1")!;
  assert.ok(Math.hypot(t4.x - t1.x, t4.y - t1.y) < LAYOUT.edgeLength * 2.5, "new note sits by its neighbour");
});

test("a split island is separated instead of left overlapping", () => {
  const { nodes, edges } = library();
  const stored = computeAtlasLayout(prepareLayoutInput(nodes, edges)).positions;
  // Removing the middle chain link splits c1-c2 from c3-c4-c5.
  const split = edges.filter((edge) => edge.id !== "note:c2:c3");
  const input = prepareLayoutInput(nodes, split);
  const result = reconcileAtlasLayout(input, stored);
  const small = input.components.components.find((ids) => ids.includes("c1"))!;
  const large = input.components.components.find((ids) => ids.includes("c5"))!;
  assert.notDeepEqual(small, large);
  assert.ok(gapBetween(small, large, result.positions, input) >= LAYOUT.islandClearance - 1);
  for (const id of large) assert.equal(result.positions.get(id)!.x, stored.get(id)!.x, "the larger part stays put");
});

test("a note that loses its only link moves to the unlinked block", () => {
  const { nodes, edges } = library();
  const stored = computeAtlasLayout(prepareLayoutInput(nodes, edges)).positions;
  const input = prepareLayoutInput(nodes, edges.filter((edge) => edge.id !== "star8"));
  const result = reconcileAtlasLayout(input, stored);
  const star = input.components.components.find((ids) => ids.includes("hub"))!;
  assert.ok(gapBetween(["s8"], star, result.positions, input) >= LAYOUT.islandClearance - 1);
  assert.ok(result.changed.has("s8"));
});

test("arranging one island leaves every other note where it was", () => {
  const { nodes, edges } = library();
  const input = prepareLayoutInput(nodes, edges);
  const stored = computeAtlasLayout(input).positions;
  // Scramble the chain island by hand, then ask for it to be tidied.
  const messy = new Map([...stored].map(([id, p]) => [id, { ...p }]));
  for (const id of ["c1", "c2", "c3", "c4", "c5"]) messy.get(id)!.x = messy.get("c1")!.x + 3;
  const chain = input.components.components.find((ids) => ids.includes("c1"))!;
  const result = rearrangeIsland(input, messy, chain);
  for (const [id, point] of messy) {
    if (chain.includes(id)) continue;
    assert.equal(result.positions.get(id)!.x, point.x, `${id} moved`);
  }
  assertNoOverlaps(chain, result.positions, input);
  assert.deepEqual([...result.changed].sort(), [...chain].sort());
  const others = nodes.map((n) => n.id).filter((id) => !chain.includes(id));
  assert.ok(gapBetween(chain, others, result.positions, input) >= LAYOUT.islandClearance - 1);
});

test("hierarchy layout puts parents above children and ignores loose links", () => {
  const nodes = ["root", "a", "b", "loose", ...Array.from({ length: 10 }, (_, i) => `leaf${i}`)].map((id) => node(id, { title: id }));
  const edges = [
    typed("1", "a", "root", "part_of"),
    typed("2", "b", "root", "builds_on"),
    typed("3", "loose", "root", "related_to"),
    ...Array.from({ length: 10 }, (_, i) => typed(`l${i}`, `leaf${i}`, "a", "example_of")),
  ];
  const input = prepareLayoutInput(nodes, edges);
  const layout = computeHierarchyLayout(nodes, edges, input);
  const y = (id: string) => layout.positions.get(id)!.y;
  assert.ok(y("root") < y("a") && y("a") < y("leaf0"));
  assert.ok(y("loose") > y("leaf9"), "loose notes go to the separate band below");
  assert.equal(layout.labelSide.get("leaf0"), "right", "many leaves are listed in columns");
  assert.ok(layout.captions.some((c) => c.text.startsWith("No structural links")));
  assert.equal(layout.treeEdgeIds.size, 12);
  assertNoOverlaps(["root", "a", "b"], layout.positions, input);
});

test("timeline places notes by real creation time with an undated lane", () => {
  const nodes = [
    node("old", { created_at: "2025-01-01T00:00:00Z" }),
    node("mid", { created_at: "2025-06-01T00:00:00Z" }),
    node("new", { created_at: "2026-01-01T00:00:00Z", kind: "source_note" }),
    node("nodate", { created_at: "", updated_at: "" }),
  ];
  const input = prepareLayoutInput(nodes, []);
  const layout = computeTimelineLayout(nodes, [], input);
  const x = (id: string) => layout.positions.get(id)!.x;
  assert.ok(x("old") < x("mid") && x("mid") < x("new"));
  assert.ok(layout.bands.some((band) => band.label === "No date"));
  assert.ok(layout.ticks.length >= 2);
  const scale = layout.timeScale!;
  const expectedMid = scale.x0 + ((Date.parse("2025-06-01T00:00:00Z") - scale.min) / (scale.max - scale.min)) * (scale.x1 - scale.x0);
  assert.ok(Math.abs(x("mid") - expectedMid) < 1e-6, "time is not shifted to make room");
});

test("fit camera frames the bounds", () => {
  const camera = fitCamera({ minX: -100, minY: -50, maxX: 100, maxY: 50 }, 800, 600, 50);
  assert.ok(camera.zoom > 1);
  assert.equal(camera.x, 400);
  assert.equal(camera.y, 300);
  assert.equal(fitCamera({ minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }, 800, 600).zoom, 1);
});

test("fit camera keeps fitted notes clear of overlays on each side", () => {
  const bounds = { minX: 0, minY: 0, maxX: 400, maxY: 400 };
  const insets = { top: 120, right: 380, bottom: 80, left: 160 };
  const camera = fitCamera(bounds, 1600, 1000, insets, 5);
  const screen = (x: number, y: number) => ({ x: x * camera.zoom + camera.x, y: y * camera.zoom + camera.y });
  const topLeft = screen(bounds.minX, bounds.minY);
  const bottomRight = screen(bounds.maxX, bounds.maxY);
  assert.ok(topLeft.x >= 160 - 1e-6 && topLeft.y >= 120 - 1e-6);
  assert.ok(bottomRight.x <= 1600 - 380 + 1e-6 && bottomRight.y <= 1000 - 80 + 1e-6);
  // Insets larger than a small window still leave a usable area.
  const tiny = fitCamera(bounds, 500, 300, insets, 5);
  assert.ok(tiny.zoom > 0.06);
});

test("empty graph layouts are empty", () => {
  const input = prepareLayoutInput([], []);
  assert.equal(computeAtlasLayout(input).positions.size, 0);
  assert.equal(reconcileAtlasLayout(input, new Map()).positions.size, 0);
  assert.equal(computeHierarchyLayout([], [], input).positions.size, 0);
  assert.equal(computeTimelineLayout([], [], input).positions.size, 0);
  assert.equal(isolatedBlockBounds(input, new Map()), null);
});

test("large graphs with many components lay out quickly and completely", () => {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  let seed = 7;
  const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  // 2,000 notes: one 400-note island (force layout), many small islands,
  // 300 unlinked notes and 1,500 meaning suggestions.
  for (let i = 0; i < 2000; i += 1) nodes.push(node(`n${i}`, { title: `Generated note ${i}` }));
  for (let i = 1; i < 400; i += 1) edges.push(typed(`big${i}`, `n${i}`, `n${Math.floor(random() * i)}`));
  for (let start = 400; start < 1700; start += 10) {
    for (let i = start + 1; i < start + 10; i += 1) edges.push(typed(`s${i}`, `n${i}`, `n${start + Math.floor(random() * (i - start))}`));
  }
  for (let i = 0; i < 1500; i += 1) edges.push(semantic(`n${Math.floor(random() * 2000)}`, `n${Math.floor(random() * 2000)}`, random()));

  const started = performance.now();
  const input = prepareLayoutInput(nodes, edges);
  const { positions } = computeAtlasLayout(input);
  const elapsed = performance.now() - started;
  assert.equal(positions.size, 2000);
  assert.ok(elapsed < 8000, `layout took ${elapsed.toFixed(0)}ms`);

  const reconcileStart = performance.now();
  const again = reconcileAtlasLayout(prepareLayoutInput(nodes, edges), positions);
  assert.equal(again.changed.size, 0);
  assert.ok(performance.now() - reconcileStart < 1500, "reopening a saved layout is fast");
  const bounds = boundsOf(positions.keys(), positions, input);
  assert.ok(Number.isFinite(bounds.minX) && Number.isFinite(bounds.maxY));
});
