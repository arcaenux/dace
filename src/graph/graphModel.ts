import type { GraphEdge, GraphNode } from "../knowledge/types.ts";

/**
 * Pure graph semantics for the Connections workspace: how edges are
 * classified, which ones count as real knowledge, filtering, connected
 * components, explicit paths, focus neighbourhoods, structure (hierarchy),
 * timeline bounds and search. Nothing here touches the DOM, so every rule is
 * unit-tested directly.
 *
 * The one rule everything else follows: only confirmed relationships connect
 * notes. Pending suggestions (rule-based or by meaning) are drawn, filtered
 * and inspected, but never merge islands, never form paths and never move
 * notes closer together.
 */

export type EdgeCategory =
  | "explicit"
  | "mention"
  | "accepted_semantic"
  | "accepted_lexical"
  | "semantic"
  | "suggestion";

export type RelationshipView = "all" | "confirmed" | "suggested";

export type NodeKindKey = "note" | "source_note" | "concept" | "inbox";

export interface GraphFilters {
  relationshipView: RelationshipView;
  categories: Record<EdgeCategory, boolean>;
  /** Minimum similarity score (0..1) for pending meaning suggestions. */
  semanticThreshold: number;
  /** "all" or one stored relation type such as "builds_on". */
  relationType: string;
  nodeKinds: Record<NodeKindKey, boolean>;
  showEdges: boolean;
}

/** Which suggestion sources the user's settings allow at all. */
export interface SuggestionAvailability {
  lexical: boolean;
  semantic: boolean;
}

export const EDGE_CATEGORIES: EdgeCategory[] = [
  "explicit",
  "mention",
  "accepted_semantic",
  "accepted_lexical",
  "semantic",
  "suggestion",
];

export const NODE_KINDS: NodeKindKey[] = ["note", "source_note", "concept", "inbox"];

export const DEFAULT_SEMANTIC_THRESHOLD = 0.5;

export const DEFAULT_GRAPH_FILTERS: GraphFilters = {
  relationshipView: "all",
  categories: {
    explicit: true,
    mention: true,
    accepted_semantic: true,
    accepted_lexical: true,
    semantic: true,
    suggestion: true,
  },
  semanticThreshold: DEFAULT_SEMANTIC_THRESHOLD,
  relationType: "all",
  nodeKinds: { note: true, source_note: true, concept: true, inbox: true },
  showEdges: true,
};

/** Relation types whose direction carries no meaning; drawn without arrows. */
export const SYMMETRIC_RELATIONS = new Set(["related_to", "contrasts_with", "suggested", "mentions"]);

export function nodeKind(node: Pick<GraphNode, "kind">): NodeKindKey {
  const kind = (node.kind ?? "").trim();
  return kind === "source_note" || kind === "concept" || kind === "inbox" ? kind : "note";
}

export function classifyEdge(edge: GraphEdge): EdgeCategory {
  const origin = (edge.origin ?? "").toLowerCase();
  const kind = edge.edge_kind;
  const relationType = (edge.relation_type ?? "").toLowerCase();

  if (kind === "note" || origin === "mention" || relationType === "mentions") return "mention";

  if (kind === "suggestion" || relationType === "suggested") {
    return origin === "semantic" ? "semantic" : "suggestion";
  }

  // Typed relationships are stored knowledge. Accepted suggestions keep their
  // origin so the graph can show where a confirmed link came from.
  if (origin === "accepted_semantic") return "accepted_semantic";
  if (origin === "accepted_lexical") return "accepted_lexical";
  return "explicit";
}

export function isConfirmedCategory(category: EdgeCategory): boolean {
  return category !== "semantic" && category !== "suggestion";
}

export function isSuggestionCategory(category: EdgeCategory): boolean {
  return category === "semantic" || category === "suggestion";
}

export function isConfirmedEdge(edge: GraphEdge): boolean {
  return isConfirmedCategory(classifyEdge(edge));
}

export function edgeScore(edge: Pick<GraphEdge, "score">): number | null {
  return typeof edge.score === "number" && Number.isFinite(edge.score) ? edge.score : null;
}

/** Unordered pair key; used to bundle parallel edges between two notes. */
export function edgePairKey(a: string, b: string): string {
  return a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`;
}

export interface EdgeFilterResult {
  edges: GraphEdge[];
  /** Pending meaning suggestions hidden only because of the threshold. */
  belowThreshold: number;
}

export function filterGraphEdges(
  edges: GraphEdge[],
  filters: GraphFilters,
  availability: SuggestionAvailability = { lexical: true, semantic: true },
  visibleNodeIds?: Set<string>
): EdgeFilterResult {
  if (!filters.showEdges) return { edges: [], belowThreshold: 0 };
  let belowThreshold = 0;

  const kept = edges.filter((edge) => {
    if (visibleNodeIds && (!visibleNodeIds.has(edge.source) || !visibleNodeIds.has(edge.target))) {
      return false;
    }
    const category = classifyEdge(edge);
    if (category === "semantic" && !availability.semantic) return false;
    if (category === "suggestion" && !availability.lexical) return false;
    if (!filters.categories[category]) return false;
    if (filters.relationshipView === "confirmed" && !isConfirmedCategory(category)) return false;
    if (filters.relationshipView === "suggested" && !isSuggestionCategory(category)) return false;
    // Relation types belong to confirmed links; suggestions have none yet.
    if (filters.relationType !== "all" && isConfirmedCategory(category) && edge.relation_type !== filters.relationType) {
      return false;
    }
    if (category === "semantic") {
      const score = edgeScore(edge);
      if (score === null || score < filters.semanticThreshold) {
        belowThreshold += 1;
        return false;
      }
    }
    return true;
  });

  return { edges: kept, belowThreshold };
}

export function filterGraphNodes(nodes: GraphNode[], filters: GraphFilters): GraphNode[] {
  return nodes.filter((node) => filters.nodeKinds[nodeKind(node)] !== false);
}

export function computeDegrees(nodes: Pick<GraphNode, "id">[], edges: GraphEdge[]): Map<string, number> {
  const degrees = new Map<string, number>();
  for (const node of nodes) degrees.set(node.id, 0);
  const seen = new Set<string>();
  for (const edge of edges) {
    if (!isConfirmedEdge(edge) || edge.source === edge.target) continue;
    if (!degrees.has(edge.source) || !degrees.has(edge.target)) continue;
    // A note that both mentions and links another counts that neighbour once.
    const key = edgePairKey(edge.source, edge.target);
    if (seen.has(key)) continue;
    seen.add(key);
    degrees.set(edge.source, (degrees.get(edge.source) ?? 0) + 1);
    degrees.set(edge.target, (degrees.get(edge.target) ?? 0) + 1);
  }
  return degrees;
}

interface AdjacentEdge {
  edge: GraphEdge;
  other: string;
}

export function buildConfirmedAdjacency(edges: GraphEdge[]): Map<string, AdjacentEdge[]> {
  const adjacency = new Map<string, AdjacentEdge[]>();
  for (const edge of edges) {
    if (!edge.source || !edge.target || edge.source === edge.target) continue;
    if (!isConfirmedEdge(edge)) continue;
    const sourceList = adjacency.get(edge.source) ?? [];
    sourceList.push({ edge, other: edge.target });
    adjacency.set(edge.source, sourceList);
    const targetList = adjacency.get(edge.target) ?? [];
    targetList.push({ edge, other: edge.source });
    adjacency.set(edge.target, targetList);
  }
  // Stable neighbour order keeps paths and layouts deterministic.
  for (const list of adjacency.values()) {
    list.sort((a, b) => (a.other !== b.other ? (a.other < b.other ? -1 : 1) : a.edge.id < b.edge.id ? -1 : a.edge.id > b.edge.id ? 1 : 0));
  }
  return adjacency;
}

export interface ComponentAnalysis {
  /** Components, largest first; ids inside each are sorted. */
  components: string[][];
  componentByNode: Map<string, number>;
}

/**
 * Connected components over confirmed relationships only (typed, accepted and
 * [[mentions]]). Pending suggestions never merge two islands.
 */
export function detectConnectedComponents(nodes: Pick<GraphNode, "id">[], edges: GraphEdge[]): ComponentAnalysis {
  const adjacency = buildConfirmedAdjacency(edges);
  const nodeIds = nodes.map((node) => node.id).sort();
  const nodeSet = new Set(nodeIds);
  const visited = new Set<string>();
  const components: string[][] = [];

  for (const start of nodeIds) {
    if (visited.has(start)) continue;
    const stack = [start];
    const component: string[] = [];
    visited.add(start);
    while (stack.length > 0) {
      const current = stack.pop() as string;
      component.push(current);
      for (const neighbor of adjacency.get(current) ?? []) {
        if (!nodeSet.has(neighbor.other) || visited.has(neighbor.other)) continue;
        visited.add(neighbor.other);
        stack.push(neighbor.other);
      }
    }
    component.sort();
    components.push(component);
  }

  components.sort((a, b) => (b.length !== a.length ? b.length - a.length : a[0] < b[0] ? -1 : 1));
  const componentByNode = new Map<string, number>();
  components.forEach((component, index) => component.forEach((id) => componentByNode.set(id, index)));
  return { components, componentByNode };
}

export interface ExplicitPath {
  nodeIds: string[];
  edges: GraphEdge[];
}

function bfsPath(
  adjacency: Map<string, AdjacentEdge[]>,
  nodeSet: Set<string>,
  fromId: string,
  toId: string,
  bannedEdges: Set<string>,
  bannedNodes: Set<string>
): ExplicitPath | null {
  const previous = new Map<string, { node: string; edge: GraphEdge }>();
  const visited = new Set<string>([fromId]);
  const queue: string[] = [fromId];
  for (let head = 0; head < queue.length; head += 1) {
    const current = queue[head];
    if (current === toId) break;
    for (const neighbor of adjacency.get(current) ?? []) {
      if (bannedEdges.has(neighbor.edge.id) || bannedNodes.has(neighbor.other)) continue;
      if (!nodeSet.has(neighbor.other) || visited.has(neighbor.other)) continue;
      visited.add(neighbor.other);
      previous.set(neighbor.other, { node: current, edge: neighbor.edge });
      queue.push(neighbor.other);
    }
  }
  if (!visited.has(toId)) return null;
  const nodeIds = [toId];
  const pathEdges: GraphEdge[] = [];
  let cursor = toId;
  while (cursor !== fromId) {
    const step = previous.get(cursor);
    if (!step) return null;
    pathEdges.push(step.edge);
    nodeIds.push(step.node);
    cursor = step.node;
  }
  return { nodeIds: nodeIds.reverse(), edges: pathEdges.reverse() };
}

/**
 * Shortest path over confirmed relationships only. Similarity is never used to
 * invent a route between notes.
 */
export function shortestExplicitPath(
  nodes: Pick<GraphNode, "id">[],
  edges: GraphEdge[],
  fromId: string,
  toId: string
): ExplicitPath | null {
  return findExplicitPaths(nodes, edges, fromId, toId, 1)[0] ?? null;
}

/**
 * Up to `maxPaths` distinct confirmed paths, shortest first (a small Yen-style
 * search). Alternatives longer than the shortest path + `maxExtraSteps` are
 * dropped because they rarely explain anything.
 */
export function findExplicitPaths(
  nodes: Pick<GraphNode, "id">[],
  edges: GraphEdge[],
  fromId: string,
  toId: string,
  maxPaths = 3,
  maxExtraSteps = 2
): ExplicitPath[] {
  const nodeSet = new Set(nodes.map((node) => node.id));
  if (!nodeSet.has(fromId) || !nodeSet.has(toId)) return [];
  if (fromId === toId) return [{ nodeIds: [fromId], edges: [] }];

  const adjacency = buildConfirmedAdjacency(edges);
  const first = bfsPath(adjacency, nodeSet, fromId, toId, new Set(), new Set());
  if (!first) return [];

  const found: ExplicitPath[] = [first];
  const signatures = new Set([first.nodeIds.join(">")]);
  const candidates: ExplicitPath[] = [];
  const limit = first.edges.length + maxExtraSteps;

  for (let k = 0; k < found.length && found.length < maxPaths; k += 1) {
    const base = found[k];
    for (let i = 0; i < base.nodeIds.length - 1; i += 1) {
      const spur = base.nodeIds[i];
      const rootNodes = base.nodeIds.slice(0, i + 1);
      const bannedEdges = new Set<string>();
      for (const path of found) {
        if (path.nodeIds.slice(0, i + 1).join(">") === rootNodes.join(">")) {
          // Ban every parallel edge between the same two notes, not just one.
          const a = path.nodeIds[i];
          const b = path.nodeIds[i + 1];
          for (const n of adjacency.get(a) ?? []) if (n.other === b) bannedEdges.add(n.edge.id);
        }
      }
      const bannedNodes = new Set(rootNodes.slice(0, -1));
      const spurPath = bfsPath(adjacency, nodeSet, spur, toId, bannedEdges, bannedNodes);
      if (!spurPath) continue;
      const candidate: ExplicitPath = {
        nodeIds: [...rootNodes.slice(0, -1), ...spurPath.nodeIds],
        edges: [...base.edges.slice(0, i), ...spurPath.edges],
      };
      const signature = candidate.nodeIds.join(">");
      if (signatures.has(signature) || candidate.edges.length > limit) continue;
      signatures.add(signature);
      candidates.push(candidate);
    }
    if (candidates.length === 0) break;
    candidates.sort((a, b) => a.edges.length - b.edges.length || (a.nodeIds.join(">") < b.nodeIds.join(">") ? -1 : 1));
    found.push(candidates.shift() as ExplicitPath);
  }
  return found.slice(0, maxPaths);
}

/** Pending suggestions directly between two notes (shown separately from paths). */
export function findSuggestionsBetween(edges: GraphEdge[], a: string, b: string): GraphEdge[] {
  return edges.filter(
    (edge) =>
      isSuggestionCategory(classifyEdge(edge)) &&
      ((edge.source === a && edge.target === b) || (edge.source === b && edge.target === a))
  );
}

export interface FocusNeighborhood {
  rootId: string | null;
  /** Hop distance from the root over confirmed relationships. */
  distances: Map<string, number>;
  nodeIds: Set<string>;
  edgeIds: Set<string>;
  depth: number;
  /** True when a deeper level would add more notes. */
  canExpand: boolean;
}

export function focusNeighborhood(
  nodes: Pick<GraphNode, "id">[],
  edges: GraphEdge[],
  rootId: string | null,
  depth: number
): FocusNeighborhood {
  const empty: FocusNeighborhood = {
    rootId: null,
    distances: new Map(),
    nodeIds: new Set(),
    edgeIds: new Set(),
    depth: 0,
    canExpand: false,
  };
  if (!rootId || !nodes.some((node) => node.id === rootId)) return empty;

  const maxDepth = Math.max(1, Math.min(Math.floor(depth), 6));
  const adjacency = buildConfirmedAdjacency(edges);
  const distances = new Map<string, number>([[rootId, 0]]);
  const queue: string[] = [rootId];
  let canExpand = false;
  for (let head = 0; head < queue.length; head += 1) {
    const current = queue[head];
    const distance = distances.get(current) ?? 0;
    for (const neighbor of adjacency.get(current) ?? []) {
      if (distances.has(neighbor.other)) continue;
      if (distance >= maxDepth) {
        canExpand = true;
        continue;
      }
      distances.set(neighbor.other, distance + 1);
      queue.push(neighbor.other);
    }
  }
  const nodeIds = new Set(distances.keys());
  const edgeIds = new Set<string>();
  for (const edge of edges) {
    if (isConfirmedEdge(edge) && nodeIds.has(edge.source) && nodeIds.has(edge.target)) edgeIds.add(edge.id);
  }
  return { rootId, distances, nodeIds, edgeIds, depth: maxDepth, canExpand };
}

/**
 * Typed relations that already express a parent/child direction.
 * "A part_of B" and "A example_of B" put B above A; "A builds_on B" and
 * "A depends_on B" put the foundation B above A. Symmetric or loose relations
 * (related_to, contrasts_with, explains, applies_to) are never forced into a
 * tree, and neither are mentions or suggestions.
 */
export const HIERARCHY_RELATIONS: Record<string, "target_parent"> = {
  part_of: "target_parent",
  example_of: "target_parent",
  builds_on: "target_parent",
  depends_on: "target_parent",
};

export interface HierarchyForest {
  parentByNode: Map<string, string>;
  childrenByNode: Map<string, string[]>;
  roots: string[];
  /** Notes with no structural relationship at all. */
  orphans: string[];
  /** Edges used as tree links. */
  treeEdges: GraphEdge[];
  /** Structural edges left out of the tree (second parents, cycles). */
  extraEdges: GraphEdge[];
}

function byTitleThenId(titleById: Map<string, string>) {
  return (a: string, b: string) => {
    const titleA = (titleById.get(a) ?? "").toLocaleLowerCase();
    const titleB = (titleById.get(b) ?? "").toLocaleLowerCase();
    if (titleA !== titleB) return titleA < titleB ? -1 : 1;
    return a < b ? -1 : a > b ? 1 : 0;
  };
}

export function buildHierarchyForest(nodes: Pick<GraphNode, "id" | "title">[], edges: GraphEdge[]): HierarchyForest {
  const nodeIds = new Set(nodes.map((node) => node.id));
  const titleById = new Map(nodes.map((node) => [node.id, node.title]));
  const parentByNode = new Map<string, string>();
  const treeEdges: GraphEdge[] = [];
  const extraEdges: GraphEdge[] = [];
  const participating = new Set<string>();

  const candidates = edges
    .filter(
      (edge) =>
        isConfirmedEdge(edge) &&
        classifyEdge(edge) !== "mention" &&
        HIERARCHY_RELATIONS[edge.relation_type] !== undefined &&
        nodeIds.has(edge.source) &&
        nodeIds.has(edge.target) &&
        edge.source !== edge.target
    )
    .sort((a, b) => (a.created_at !== b.created_at ? (a.created_at < b.created_at ? -1 : 1) : a.id < b.id ? -1 : 1));

  const wouldCreateCycle = (parent: string, child: string): boolean => {
    let cursor: string | undefined = parent;
    const seen = new Set<string>();
    while (cursor && !seen.has(cursor)) {
      if (cursor === child) return true;
      seen.add(cursor);
      cursor = parentByNode.get(cursor);
    }
    return false;
  };

  for (const edge of candidates) {
    const parent = edge.target;
    const child = edge.source;
    participating.add(parent);
    participating.add(child);
    if (parentByNode.has(child) || wouldCreateCycle(parent, child)) {
      extraEdges.push(edge);
      continue;
    }
    parentByNode.set(child, parent);
    treeEdges.push(edge);
  }

  const sort = byTitleThenId(titleById);
  const childrenByNode = new Map<string, string[]>();
  for (const [child, parent] of parentByNode.entries()) {
    const list = childrenByNode.get(parent) ?? [];
    list.push(child);
    childrenByNode.set(parent, list);
  }
  for (const list of childrenByNode.values()) list.sort(sort);

  const roots = [...participating].filter((id) => !parentByNode.has(id)).sort(sort);
  const orphans = nodes.map((node) => node.id).filter((id) => !participating.has(id)).sort(sort);
  return { parentByNode, childrenByNode, roots, orphans, treeEdges, extraEdges };
}

export function parseTimestamp(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** When the note was created; never guessed from other notes. */
export function nodeTimestamp(node: Pick<GraphNode, "created_at" | "updated_at">): number | null {
  return parseTimestamp(node.created_at) ?? parseTimestamp(node.updated_at);
}

export interface TimelineBounds {
  min: number;
  max: number;
  hasTimestamps: boolean;
  nodeTimes: Map<string, number | null>;
  edgeTimes: Map<string, number | null>;
}

/** Bounds over notes and confirmed relationships, which carry real creation times. */
export function computeTimelineBounds(
  nodes: Pick<GraphNode, "id" | "created_at" | "updated_at">[],
  edges: GraphEdge[]
): TimelineBounds {
  const nodeTimes = new Map<string, number | null>();
  const edgeTimes = new Map<string, number | null>();
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const node of nodes) {
    const time = nodeTimestamp(node);
    nodeTimes.set(node.id, time);
    if (time !== null) {
      min = Math.min(min, time);
      max = Math.max(max, time);
    }
  }
  for (const edge of edges) {
    if (!isConfirmedEdge(edge)) continue;
    const time = parseTimestamp(edge.created_at);
    edgeTimes.set(edge.id, time);
    if (time !== null) {
      min = Math.min(min, time);
      max = Math.max(max, time);
    }
  }
  const hasTimestamps = Number.isFinite(min) && Number.isFinite(max);
  return { min: hasTimestamps ? min : 0, max: hasTimestamps ? max : 0, hasTimestamps, nodeTimes, edgeTimes };
}

export interface GraphSearchMatch {
  node: GraphNode;
  score: number;
  snippet: string;
  matchedIn: "title" | "tags" | "content";
}

function normalizeSearch(value: string): string {
  return value.toLocaleLowerCase().replace(/\s+/g, " ").trim();
}

function makeSnippet(text: string, term: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return "";
  const index = term ? clean.toLocaleLowerCase().indexOf(term) : -1;
  if (index < 0) return clean.length > 140 ? `${clean.slice(0, 137)}…` : clean;
  const start = Math.max(0, index - 50);
  const end = Math.min(clean.length, index + term.length + 80);
  return `${start > 0 ? "…" : ""}${clean.slice(start, end).trim()}${end < clean.length ? "…" : ""}`;
}

/**
 * Searches titles, tags and the indexed content excerpt. Every term must match
 * somewhere; title matches rank first, then title prefixes, then tags.
 */
export function searchGraphNodes(nodes: GraphNode[], query: string, limit = 50): GraphSearchMatch[] {
  const normalized = normalizeSearch(query);
  if (!normalized) return [];
  const terms = normalized.split(" ").filter(Boolean);
  const matches: GraphSearchMatch[] = [];

  for (const node of nodes) {
    const titleLower = normalizeSearch(node.title ?? "");
    const tagsLower = normalizeSearch((node.tags ?? []).join(" "));
    const content = node.search_text || node.preview || "";
    const contentLower = normalizeSearch(`${content} ${node.preview ?? ""}`);
    if (!terms.every((term) => titleLower.includes(term) || tagsLower.includes(term) || contentLower.includes(term))) {
      continue;
    }
    let score = 0;
    for (const term of terms) {
      if (titleLower.includes(term)) score += titleLower.startsWith(term) ? 16 : 12;
      else if (tagsLower.includes(term)) score += 6;
      else score += 2;
    }
    if (titleLower === normalized) score += 20;
    const matchedIn: GraphSearchMatch["matchedIn"] = terms.every((term) => titleLower.includes(term))
      ? "title"
      : terms.some((term) => tagsLower.includes(term))
        ? "tags"
        : "content";
    const contentTerm = terms.find((term) => contentLower.includes(term)) ?? terms[0];
    matches.push({ node, score, matchedIn, snippet: makeSnippet(content || node.preview || "", contentTerm) });
  }

  matches.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const titleA = a.node.title.toLocaleLowerCase();
    const titleB = b.node.title.toLocaleLowerCase();
    if (titleA !== titleB) return titleA < titleB ? -1 : 1;
    return a.node.id < b.node.id ? -1 : 1;
  });
  return matches.slice(0, limit);
}
