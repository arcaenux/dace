import { invoke } from "@tauri-apps/api/core";
import { isTauriEnvironment } from "../focus/tauriWindow.ts";
import type {
  CollectionItemsInput,
  CollectionSnapshot,
  CollectionWithSources,
  CreateCollectionFromSelectionInput,
  CreateCollectionInput,
  MoveCollectionInput,
  RenameCollectionInput,
  RestoreCollectionInput,
} from "./collectionTypes.ts";

// Browser-only development fallback. The real app always reads and writes the
// backed-up SQLite database through Tauri commands.
let fallbackCollections: CollectionWithSources[] = [];
let fallbackSequence = 0;

function emptyGroup(name: string, parentId: string | null = null): CollectionWithSources {
  fallbackSequence += 1;
  return {
    id: `fallback-group-${Date.now()}-${fallbackSequence}`,
    name,
    parent_id: parentId,
    sort_order: fallbackCollections.length,
    created_at: new Date().toISOString(),
    source_ids: [],
    source_count: 0,
    note_ids: [],
    note_count: 0,
  };
}

function findGroup(id: string): CollectionWithSources | undefined {
  return fallbackCollections.find((group) => group.id === id);
}

function requireGroup(id: string): CollectionWithSources {
  const group = findGroup(id);
  if (!group) throw new Error(`Group ${id} does not exist`);
  return group;
}

function addItems(group: CollectionWithSources, ids: string[], noteIds: string[] = []): CollectionWithSources {
  const next = new Set(group.source_ids);
  ids.forEach((id) => {
    const trimmed = id.trim();
    if (trimmed) next.add(trimmed);
  });
  group.source_ids = [...next];
  group.source_count = group.source_ids.length;
  group.note_ids = [...new Set([...(group.note_ids ?? []), ...noteIds])];
  group.note_count = group.note_ids.length;
  return group;
}

function removeItems(group: CollectionWithSources, ids: string[], noteIds: string[] = []): CollectionWithSources {
  const discard = new Set(ids);
  group.source_ids = group.source_ids.filter((id) => !discard.has(id));
  group.source_count = group.source_ids.length;
  const discardNotes = new Set(noteIds);
  group.note_ids = (group.note_ids ?? []).filter((id) => !discardNotes.has(id));
  group.note_count = group.note_ids.length;
  return group;
}

function cloneGroup(group: CollectionWithSources): CollectionWithSources {
  return { ...group, source_ids: [...group.source_ids], note_ids: [...(group.note_ids ?? [])] };
}

export async function listCollections(): Promise<CollectionWithSources[]> {
  if (!isTauriEnvironment()) return fallbackCollections.map(cloneGroup);
  return invoke<CollectionWithSources[]>("list_collections");
}

export async function createCollection(input: CreateCollectionInput): Promise<CollectionWithSources> {
  if (!isTauriEnvironment()) {
    const name = input.name.trim();
    if (!name) throw new Error("Group name is required");
    const group = emptyGroup(name, input.parent_id ?? null);
    group.sort_order = input.sort_order ?? group.sort_order;
    fallbackCollections.push(group);
    return cloneGroup(group);
  }
  return invoke<CollectionWithSources>("create_collection", { input });
}

export async function renameCollection(input: RenameCollectionInput): Promise<CollectionWithSources> {
  if (!isTauriEnvironment()) {
    const group = requireGroup(input.collection_id);
    const name = input.name.trim();
    if (!name) throw new Error("Group name is required");
    group.name = name;
    return cloneGroup(group);
  }
  return invoke<CollectionWithSources>("rename_collection", { input });
}

export async function moveCollection(input: MoveCollectionInput): Promise<CollectionWithSources[]> {
  if (!isTauriEnvironment()) {
    const group = requireGroup(input.collection_id);
    const parentId = input.parent_id ?? null;
    for (let cursor = parentId; cursor; cursor = findGroup(cursor)?.parent_id ?? null) {
      if (cursor === group.id) throw new Error("A group cannot be moved inside itself");
    }
    const siblings = fallbackCollections
      .filter((item) => item.parent_id === parentId && item.id !== group.id)
      .sort((a, b) => a.sort_order - b.sort_order);
    siblings.splice(input.position ?? siblings.length, 0, group);
    group.parent_id = parentId;
    siblings.forEach((item, index) => {
      item.sort_order = index;
    });
    return listCollections();
  }
  return invoke<CollectionWithSources[]>("move_collection", { input });
}

export async function deleteCollection(collectionId: string): Promise<CollectionSnapshot> {
  if (!isTauriEnvironment()) {
    const { source_ids, source_count: _count, note_ids = [], note_count: _noteCount, ...collection } = cloneGroup(requireGroup(collectionId));
    const children = fallbackCollections.filter((item) => item.parent_id === collectionId);
    children.forEach((item) => {
      item.parent_id = collection.parent_id;
    });
    fallbackCollections = fallbackCollections.filter((item) => item.id !== collectionId);
    return { collection, source_ids, note_ids, child_ids: children.map((item) => item.id) };
  }
  return invoke<CollectionSnapshot>("delete_collection", { collectionId });
}

export async function restoreCollection(snapshot: CollectionSnapshot): Promise<CollectionWithSources> {
  if (!isTauriEnvironment()) {
    const { collection, source_ids, note_ids = [], child_ids } = snapshot;
    if (!findGroup(collection.id)) {
      fallbackCollections.push({
        ...collection,
        source_ids: [...source_ids],
        source_count: source_ids.length,
        note_ids: [...note_ids],
        note_count: note_ids.length,
      });
      child_ids.forEach((id) => {
        const child = findGroup(id);
        if (child && child.parent_id === collection.parent_id) child.parent_id = collection.id;
      });
    }
    return cloneGroup(requireGroup(collection.id));
  }
  const input: RestoreCollectionInput = { snapshot };
  return invoke<CollectionWithSources>("restore_collection", { input });
}

export async function addCollectionItems(input: CollectionItemsInput): Promise<CollectionWithSources> {
  if (!isTauriEnvironment()) return cloneGroup(addItems(requireGroup(input.collection_id), input.attachment_ids, input.note_ids));
  return invoke<CollectionWithSources>("add_collection_items", { input });
}

export async function removeCollectionItems(input: CollectionItemsInput): Promise<CollectionWithSources> {
  if (!isTauriEnvironment()) return cloneGroup(removeItems(requireGroup(input.collection_id), input.attachment_ids, input.note_ids));
  return invoke<CollectionWithSources>("remove_collection_items", { input });
}

export async function createCollectionFromSelection(
  input: CreateCollectionFromSelectionInput
): Promise<CollectionWithSources> {
  if (!isTauriEnvironment()) {
    const name = input.name.trim();
    if (!name) throw new Error("Group name is required");
    const group = emptyGroup(name, input.parent_id ?? null);
    addItems(group, input.attachment_ids, input.note_ids);
    fallbackCollections.push(group);
    return cloneGroup(group);
  }
  return invoke<CollectionWithSources>("create_collection_from_selection", { input });
}
