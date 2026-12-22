export interface KnowledgeRecord {
  id: string;
  title: string;
  content: string;
  created_at: string;
  updated_at: string;
  tags: string[];
  kind: NoteKind;
  source_id: string | null;
  aliases?: string[];
}

export interface KnowledgeRecordSummary {
  id: string;
  title: string;
  preview: string;
  created_at: string;
  updated_at: string;
  tags: string[];
  kind: NoteKind;
  source_id: string | null;
  aliases?: string[];
}

export type NoteKind = "note" | "source_note" | "concept" | "inbox";

export interface CreateRecordPayload {
  title: string;
  content: string;
  tags?: string[];
  kind?: NoteKind;
  source_id?: string | null;
  aliases?: string[];
}

export interface UpdateRecordPayload {
  id: string;
  title: string;
  content: string;
  tags?: string[];
  aliases?: string[];
}

export interface TagItem {
  id: string;
  name: string;
  count: number;
}

export type SaveStatus = "saved" | "saving" | "unsaved" | "error";

export type RelationType =
  | "related_to"
  | "builds_on"
  | "depends_on"
  | "explains"
  | "example_of"
  | "part_of"
  | "contrasts_with"
  | "applies_to";

export interface RecordRelationshipItem {
  id: string;
  source_id: string;
  source_title: string;
  target_id: string;
  target_title: string;
  relation_type: string;
  description: string | null;
  created_at: string;
  is_outgoing: boolean;
}

export interface RecordRelationshipsResponse {
  outgoing: RecordRelationshipItem[];
  incoming: RecordRelationshipItem[];
}

export interface CreateRelationshipPayload {
  source_id: string;
  target_id: string;
  relation_type: string;
  description?: string | null;
}

export interface GraphNode {
  id: string;
  title: string;
  preview: string;
  tags: string[];
  updated_at: string;
  /** Record creation timestamp when supplied by the backend. */
  created_at?: string;
  /** Existing note kind: note, source_note, concept or inbox. */
  kind?: NoteKind | string;
  /** Bounded plain-text excerpt used for graph content search. */
  search_text?: string;
  connection_count: number;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  relation_type: string;
  description: string | null;
  created_at: string;
  edge_kind?: "typed" | "note" | "suggestion";
  /** Stored similarity score or suggestion heuristic score, when available. */
  score?: number;
  /**
   * Origin of the edge: manual, auto_link, mention, lexical, semantic,
   * accepted_semantic or accepted_lexical.
   */
  origin?: string;
}

export interface MentionedInItem {
  id: string;
  title: string;
  sentence: string;
  link_kind: "note" | "typed";
}

export interface KnowledgeGraphData {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface LinkSuggestionItem {
  from_id: string;
  to_id: string;
  from_title: string;
  to_title: string;
  preview: string;
  layer: 1 | 2 | 3;
  reason: string;
  score: number;
  state: "suggested" | "accepted" | "dismissed";
}
