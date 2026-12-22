import type { GraphEdge, GraphNode } from "../src/knowledge/types.ts";

/** Graph fixtures shared by the Connections tests. */

export function node(id: string, extra: Partial<GraphNode> = {}): GraphNode {
  return {
    id,
    title: extra.title ?? `Note ${id}`,
    preview: extra.preview ?? "",
    tags: extra.tags ?? [],
    updated_at: extra.updated_at ?? "2026-01-01T00:00:00Z",
    created_at: extra.created_at ?? "2026-01-01T00:00:00Z",
    kind: extra.kind ?? "note",
    search_text: extra.search_text ?? "",
    connection_count: extra.connection_count ?? 0,
  };
}

export function typed(id: string, source: string, target: string, relation = "related_to", extra: Partial<GraphEdge> = {}): GraphEdge {
  return {
    id,
    source,
    target,
    relation_type: relation,
    description: null,
    created_at: "2026-01-02T00:00:00Z",
    edge_kind: "typed",
    origin: "manual",
    ...extra,
  };
}

export function mention(source: string, target: string): GraphEdge {
  return {
    id: `note:${source}:${target}`,
    source,
    target,
    relation_type: "mentions",
    description: null,
    created_at: "2026-01-03T00:00:00Z",
    edge_kind: "note",
    origin: "mention",
  };
}

export function semantic(source: string, target: string, score: number): GraphEdge {
  return {
    id: `semantic-suggestion:${source}:${target}`,
    source,
    target,
    relation_type: "suggested",
    description: "similar meaning",
    created_at: "2026-01-04T00:00:00Z",
    edge_kind: "suggestion",
    origin: "semantic",
    score,
  };
}

export function lexical(source: string, target: string, reason = "same group", score = 0.65): GraphEdge {
  return {
    id: `suggestion:${source}:${target}`,
    source,
    target,
    relation_type: "suggested",
    description: reason,
    created_at: "2026-01-04T00:00:00Z",
    edge_kind: "suggestion",
    origin: "lexical",
    score,
  };
}
