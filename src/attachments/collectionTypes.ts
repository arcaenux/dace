/** A database-backed document group (schema v8). */
export interface Collection {
  id: string;
  name: string;
  parent_id: string | null;
  sort_order: number;
  created_at: string;
}

export interface CollectionWithSources extends Collection {
  source_ids: string[];
  source_count: number;
  note_ids?: string[];
  note_count?: number;
}

export interface CollectionSnapshot {
  collection: Collection;
  source_ids: string[];
  note_ids?: string[];
  /** Direct subgroups, which move up one level when the group is deleted. */
  child_ids: string[];
}

export interface CreateCollectionInput {
  name: string;
  parent_id?: string | null;
  sort_order?: number | null;
}

export interface RenameCollectionInput {
  collection_id: string;
  name: string;
}

export interface MoveCollectionInput {
  collection_id: string;
  parent_id?: string | null;
  /** Index among the new siblings; omitted means last. */
  position?: number | null;
}

export interface CollectionItemsInput {
  collection_id: string;
  attachment_ids: string[];
  note_ids?: string[];
}

export interface CreateCollectionFromSelectionInput extends CreateCollectionInput {
  attachment_ids: string[];
  note_ids?: string[];
}

export interface RestoreCollectionInput {
  snapshot: CollectionSnapshot;
}
