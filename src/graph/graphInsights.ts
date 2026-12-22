import type { GraphEdge, GraphNode } from "../knowledge/types.ts";
import {
  buildConfirmedAdjacency,
  classifyEdge,
  detectConnectedComponents,
  edgeScore,
  type SuggestionAvailability,
} from "./graphModel.ts";

/**
 * What the map means for the next thing to do. A picture of every note is
 * mostly decoration; these questions are what a second brain should answer:
 *
 * - Which suggested links would add something new? A suggestion between two
 *   notes that are already two steps apart adds little; one that joins two
 *   separate islands, or notes three or more steps apart, can change how you
 *   think about both. Suggestions are ranked by that, not by score alone.
 * - Which notes are not part of anything yet, and where could each one go?
 * - Which single notes hold an island together (cut points)? They are the
 *   ideas whose loss, or weak wording, would split a line of thought.
 * - Which islands keep being suggested together and may belong together?
 * - What is each island about? Named after its most linked note.
 *
 * Everything here is derived from saved links and stored suggestion scores;
 * nothing is invented. Pure, so every rule is unit-tested.
 */

export type SuggestionReach = "joins-islands" | "first-link" | "far" | "near";

export interface SuggestionInsight {
  edge: GraphEdge;
  reach: SuggestionReach;
  /** Steps between the two notes over saved links, null when not connected. */
  distance: number | null;
  score: number | null;
  /** Ranking value: the stored score weighted by how much new the link adds. */
  value: number;
}

export interface IslandSummary {
  key: string;
  ids: string[];
  hubId: string;
  title: string;
}

export interface Keystone {
  id: string;
  islandKey: string;
  /** Sizes of the groups the island would split into without this note. */
  parts: number[];
}

export interface OrphanInsight {
  id: string;
  best: SuggestionInsight | null;
}

export interface RelatedIslands {
  a: IslandSummary;
  b: IslandSummary;
  suggestions: SuggestionInsight[];
}

export interface GraphInsights {
  islands: IslandSummary[];
  islandByNode: Map<string, IslandSummary>;
  /** Pending suggestions keyed by edge id, with reach and value. */
  suggestions: Map<string, SuggestionInsight>;
  /** Suggestions that would join islands or distant notes, best first. Lone notes are in `orphans`. */
  bridges: SuggestionInsight[];
  orphans: OrphanInsight[];
  keystones: Keystone[];
  relatedIslands: RelatedIslands[];
}

export interface InsightOptions {
  semanticThreshold: number;
  availability?: SuggestionAvailability;
}

const REACH_WEIGHT: Record<SuggestionReach, number> = { "joins-islands": 1.3, "first-link": 1.2, far: 1.15, near: 0.75 };
/** Below this many steps a link mostly repeats what the notes already say. */
export const FAR_DISTANCE = 3;

function componentKey(ids: string[]): string {
  return ids[0];
}

/** Steps over saved links from a to b, stopping once `limit` is passed. */
export function boundedDistance(
  adjacency: ReturnType<typeof buildConfirmedAdjacency>,
  from: string,
  to: string,
  limit: number
): number | null {
  if (from === to) return 0;
  let frontier = [from];
  const seen = new Set([from]);
  for (let depth = 1; depth <= limit && frontier.length > 0; depth += 1) {
    const next: string[] = [];
    for (const id of frontier) {
      for (const { other } of adjacency.get(id) ?? []) {
        if (other === to) return depth;
        if (!seen.has(other)) {
          seen.add(other);
          next.push(other);
        }
      }
    }
    frontier = next;
  }
  return null;
}

/**
 * Cut points of the saved-link graph (iterative Tarjan, no recursion limit).
 * For each, the sizes of the groups its island would fall into without it.
 */
export function findCutPoints(nodeIds: string[], adjacency: ReturnType<typeof buildConfirmedAdjacency>): Map<string, number[]> {
  const disc = new Map<string, number>();
  const low = new Map<string, number>();
  const subtree = new Map<string, number>();
  const parts = new Map<string, number[]>();
  let time = 0;

  for (const root of nodeIds) {
    if (disc.has(root)) continue;
    const componentStart = time;
    const stack: Array<{ id: string; parent: string | null; index: number }> = [{ id: root, parent: null, index: 0 }];
    disc.set(root, time);
    low.set(root, time);
    subtree.set(root, 1);
    time += 1;
    while (stack.length > 0) {
      const frame = stack[stack.length - 1];
      const neighbours = adjacency.get(frame.id) ?? [];
      if (frame.index < neighbours.length) {
        const other = neighbours[frame.index].other;
        frame.index += 1;
        if (other === frame.parent) continue;
        if (disc.has(other)) {
          low.set(frame.id, Math.min(low.get(frame.id)!, disc.get(other)!));
        } else {
          disc.set(other, time);
          low.set(other, time);
          subtree.set(other, 1);
          time += 1;
          stack.push({ id: other, parent: frame.id, index: 0 });
        }
        continue;
      }
      stack.pop();
      const parent = frame.parent;
      if (parent === null) continue;
      low.set(parent, Math.min(low.get(parent)!, low.get(frame.id)!));
      subtree.set(parent, subtree.get(parent)! + subtree.get(frame.id)!);
      // A child that cannot reach above its parent is cut off with it.
      if (low.get(frame.id)! >= disc.get(parent)!) {
        const list = parts.get(parent) ?? [];
        list.push(subtree.get(frame.id)!);
        parts.set(parent, list);
      }
    }
    const componentSize = time - componentStart;
    // Turn child groups into the full split, including what stays with the root side.
    for (const [id, groups] of parts) {
      if (disc.get(id)! < componentStart) continue;
      const isRoot = id === root;
      if (isRoot && groups.length < 2) {
        parts.delete(id);
        continue;
      }
      if (!isRoot) {
        const cut = groups.reduce((sum, size) => sum + size, 0);
        const rest = componentSize - 1 - cut;
        if (rest > 0) groups.push(rest);
      }
    }
  }
  return parts;
}

export function computeInsights(nodes: GraphNode[], edges: GraphEdge[], options: InsightOptions): GraphInsights {
  const availability = options.availability ?? { lexical: true, semantic: true };
  const nodeIds = new Set(nodes.map((node) => node.id));
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const liveEdges = edges.filter((edge) => nodeIds.has(edge.source) && nodeIds.has(edge.target) && edge.source !== edge.target);
  const adjacency = buildConfirmedAdjacency(liveEdges);
  const components = detectConnectedComponents(nodes, liveEdges);

  const degree = (id: string) => adjacency.get(id)?.length ?? 0;
  const islands: IslandSummary[] = [];
  const islandByNode = new Map<string, IslandSummary>();
  for (const ids of components.components) {
    if (ids.length < 2) continue;
    let hubId = ids[0];
    for (const id of ids) {
      const better = degree(id) - degree(hubId) || ((byId.get(hubId)?.title ?? "") > (byId.get(id)?.title ?? "") ? 1 : 0);
      if (better > 0) hubId = id;
    }
    const island = { key: componentKey(ids), ids, hubId, title: byId.get(hubId)?.title?.trim() || "Untitled note" };
    islands.push(island);
    for (const id of ids) islandByNode.set(id, island);
  }

  // Pending suggestions, ranked by what they would add.
  const suggestions = new Map<string, SuggestionInsight>();
  for (const edge of liveEdges) {
    const category = classifyEdge(edge);
    if (category !== "semantic" && category !== "suggestion") continue;
    if (category === "semantic" && !availability.semantic) continue;
    if (category === "suggestion" && !availability.lexical) continue;
    const score = edgeScore(edge);
    if (category === "semantic" && score !== null && score < options.semanticThreshold) continue;
    const sameComponent = components.componentByNode.get(edge.source) === components.componentByNode.get(edge.target);
    const distance = sameComponent ? boundedDistance(adjacency, edge.source, edge.target, FAR_DISTANCE) : null;
    const reach: SuggestionReach = !sameComponent
      ? islandByNode.has(edge.source) && islandByNode.has(edge.target)
        ? "joins-islands"
        : "first-link"
      : distance === null || distance >= FAR_DISTANCE
        ? "far"
        : "near";
    const value = (score ?? 0.5) * REACH_WEIGHT[reach];
    suggestions.set(edge.id, { edge, reach, distance: sameComponent ? distance ?? FAR_DISTANCE : null, score, value });
  }
  const ranked = [...suggestions.values()].sort((a, b) => b.value - a.value || (a.edge.id < b.edge.id ? -1 : 1));
  // A lone note's suggestions ("first-link") are listed with that note under orphans.
  const bridges = ranked.filter((item) => item.reach === "joins-islands" || item.reach === "far");

  // Notes outside every island, each with the best place it could go.
  const orphans: OrphanInsight[] = [];
  for (const ids of components.components) {
    if (ids.length !== 1) continue;
    const id = ids[0];
    const best = ranked.find((item) => item.edge.source === id || item.edge.target === id) ?? null;
    orphans.push({ id, best });
  }
  orphans.sort((a, b) => {
    if (Boolean(a.best) !== Boolean(b.best)) return a.best ? -1 : 1;
    if (a.best && b.best && a.best.value !== b.best.value) return b.best.value - a.best.value;
    const ta = byId.get(a.id)?.updated_at ?? "";
    const tb = byId.get(b.id)?.updated_at ?? "";
    return ta < tb ? 1 : ta > tb ? -1 : a.id < b.id ? -1 : 1;
  });

  // Notes that alone hold two real groups (two or more notes each) together.
  const keystones: Keystone[] = [];
  for (const [id, parts] of findCutPoints([...nodeIds].sort(), adjacency)) {
    const sizable = parts.filter((size) => size >= 2);
    if (sizable.length < 2) continue;
    const island = islandByNode.get(id);
    if (!island) continue;
    keystones.push({ id, islandKey: island.key, parts: [...parts].sort((a, b) => b - a) });
  }
  keystones.sort((a, b) => {
    const minA = a.parts.filter((size) => size >= 2).sort((x, y) => x - y)[0] ?? 0;
    const minB = b.parts.filter((size) => size >= 2).sort((x, y) => x - y)[0] ?? 0;
    return minB - minA || degree(b.id) - degree(a.id) || (a.id < b.id ? -1 : 1);
  });

  // Islands that keep being suggested together.
  const pairs = new Map<string, RelatedIslands>();
  for (const item of bridges) {
    if (item.reach !== "joins-islands") continue;
    const a = islandByNode.get(item.edge.source);
    const b = islandByNode.get(item.edge.target);
    if (!a || !b || a.key === b.key) continue;
    const [first, second] = a.key < b.key ? [a, b] : [b, a];
    const key = `${first.key}|${second.key}`;
    const entry = pairs.get(key) ?? { a: first, b: second, suggestions: [] };
    entry.suggestions.push(item);
    pairs.set(key, entry);
  }
  const relatedIslands = [...pairs.values()].sort(
    (x, y) => y.suggestions.length - x.suggestions.length || y.suggestions[0].value - x.suggestions[0].value
  );

  return { islands, islandByNode, suggestions, bridges, orphans, keystones, relatedIslands };
}

/** "groups of 5, 3 and 3 notes": the real groups a keystone holds together. */
export function describeKeystoneGroups(parts: number[]): string {
  const sizes = parts.filter((size) => size >= 2).sort((a, b) => b - a);
  const list = sizes.length > 1 ? `${sizes.slice(0, -1).join(", ")} and ${sizes[sizes.length - 1]}` : String(sizes[0] ?? 0);
  return `groups of ${list} notes`;
}

/** Short human wording for a suggestion's reach. */
export function describeReach(insight: Pick<SuggestionInsight, "reach" | "distance">): string {
  if (insight.reach === "joins-islands") return "Joins two separate groups";
  if (insight.reach === "first-link") return "Would be its first link";
  if (insight.reach === "far") return insight.distance !== null ? `${insight.distance}+ steps apart now` : "Far apart now";
  return insight.distance === 1 ? "Already linked another way" : `${insight.distance} steps apart already`;
}
