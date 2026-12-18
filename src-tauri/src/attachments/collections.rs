//! Database-backed document groups (schema v8).
//!
//! Collections are ordinary rows in the backed-up database. Membership is
//! polymorphic so notes can join groups later without another migration. All
//! mutations here preserve documents: deleting a group only removes the
//! grouping rows, and a snapshot is returned so the UI can offer Undo.

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use tauri::State;

use crate::db::Database;

const MAX_NAME_CHARS: usize = 80;
const MAX_DEPTH: usize = 3;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Collection {
    pub id: String,
    pub name: String,
    pub parent_id: Option<String>,
    pub sort_order: i64,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CollectionWithSources {
    #[serde(flatten)]
    pub collection: Collection,
    pub source_ids: Vec<String>,
    pub source_count: usize,
    #[serde(default)]
    pub note_ids: Vec<String>,
    #[serde(default)]
    pub note_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CollectionSnapshot {
    pub collection: Collection,
    pub source_ids: Vec<String>,
    #[serde(default)]
    pub note_ids: Vec<String>,
    /// Direct subgroups, which move up one level when the group is deleted.
    #[serde(default)]
    pub child_ids: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub struct CreateCollectionInput {
    pub name: String,
    pub parent_id: Option<String>,
    pub sort_order: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct RenameCollectionInput {
    pub collection_id: String,
    pub name: String,
}

#[derive(Debug, Deserialize)]
pub struct MoveCollectionInput {
    pub collection_id: String,
    pub parent_id: Option<String>,
    /// Index among the new siblings; omitted means last.
    pub position: Option<usize>,
}

#[derive(Debug, Deserialize)]
pub struct CollectionItemsInput {
    pub collection_id: String,
    #[serde(default)]
    pub attachment_ids: Vec<String>,
    #[serde(default)]
    pub note_ids: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub struct CreateCollectionFromSelectionInput {
    pub name: String,
    pub parent_id: Option<String>,
    pub attachment_ids: Vec<String>,
    #[serde(default)]
    pub note_ids: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub struct RestoreCollectionInput {
    pub snapshot: CollectionSnapshot,
}

#[derive(Debug, Deserialize)]
pub struct AttachmentTagInput {
    pub attachment_id: String,
    pub tag_name: String,
}

fn attachment_tags_in(conn: &Connection, attachment_id: &str) -> Result<Vec<String>, String> {
    let id = attachment_id.trim();
    if id.is_empty() {
        return Err("Attachment id is required".into());
    }
    let mut stmt = conn
        .prepare(
            "SELECT t.name FROM attachment_tags at JOIN tags t ON t.id = at.tag_id
         WHERE at.attachment_id = ?1 ORDER BY t.name COLLATE NOCASE",
        )
        .map_err(|e| format!("Failed to query document tags: {}", e))?;
    stmt.query_map(params![id], |row| row.get(0))
        .map_err(|e| format!("Failed to read document tags: {}", e))?
        .collect::<Result<Vec<String>, _>>()
        .map_err(|e| format!("Failed to collect document tags: {}", e))
}

#[tauri::command]
pub fn list_attachment_tags(
    db: State<'_, Database>,
    attachment_id: String,
) -> Result<Vec<String>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    attachment_tags_in(&conn, &attachment_id)
}

#[tauri::command]
pub fn add_attachment_tag(
    db: State<'_, Database>,
    input: AttachmentTagInput,
) -> Result<Vec<String>, String> {
    let attachment_id = input.attachment_id.trim();
    let name = input.tag_name.trim();
    if attachment_id.is_empty() {
        return Err("Attachment id is required".into());
    }
    if name.is_empty() || name.chars().count() > MAX_NAME_CHARS {
        return Err(format!(
            "Tag must contain 1 to {} characters",
            MAX_NAME_CHARS
        ));
    }
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM attachments WHERE id = ?1)",
            params![attachment_id],
            |r| r.get(0),
        )
        .map_err(|e| format!("Failed to verify document: {}", e))?;
    if !exists {
        return Err(format!("Document {} does not exist", attachment_id));
    }
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("Failed to start tag update: {}", e))?;
    let tag_id: Option<String> = tx
        .query_row(
            "SELECT id FROM tags WHERE name = ?1 COLLATE NOCASE",
            params![name],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| format!("Failed to find tag: {}", e))?;
    let tag_id = match tag_id {
        Some(id) => id,
        None => {
            let id = uuid::Uuid::new_v4().to_string();
            tx.execute(
                "INSERT INTO tags (id, name, created_at) VALUES (?1, ?2, ?3)",
                params![id, name, now_rfc3339()],
            )
            .map_err(|e| format!("Failed to create tag: {}", e))?;
            id
        }
    };
    tx.execute("INSERT OR IGNORE INTO attachment_tags (attachment_id, tag_id, created_at) VALUES (?1, ?2, ?3)", params![attachment_id, tag_id, now_rfc3339()])
        .map_err(|e| format!("Failed to tag document: {}", e))?;
    tx.commit()
        .map_err(|e| format!("Failed to commit document tag: {}", e))?;
    attachment_tags_in(&conn, attachment_id)
}

#[tauri::command]
pub fn remove_attachment_tag(
    db: State<'_, Database>,
    input: AttachmentTagInput,
) -> Result<Vec<String>, String> {
    let attachment_id = input.attachment_id.trim();
    let name = input.tag_name.trim();
    if attachment_id.is_empty() || name.is_empty() {
        return Err("Attachment id and tag name are required".into());
    }
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("Failed to start tag update: {}", e))?;
    tx.execute(
        "DELETE FROM attachment_tags WHERE attachment_id = ?1 AND tag_id IN (SELECT id FROM tags WHERE name = ?2 COLLATE NOCASE)",
        params![attachment_id, name],
    ).map_err(|e| format!("Failed to remove document tag: {}", e))?;
    tx.commit()
        .map_err(|e| format!("Failed to commit document tag removal: {}", e))?;
    attachment_tags_in(&conn, attachment_id)
}

fn now_rfc3339() -> String {
    chrono::Utc::now().to_rfc3339()
}

fn clean_name(name: &str) -> Result<String, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("Group name is required".to_string());
    }
    if name.chars().count() > MAX_NAME_CHARS {
        return Err(format!(
            "Group name must be {} characters or fewer",
            MAX_NAME_CHARS
        ));
    }
    Ok(name.to_string())
}

fn get_collection(conn: &Connection, id: &str) -> Result<Option<Collection>, String> {
    match conn.query_row(
        "SELECT id, name, parent_id, sort_order, created_at FROM collections WHERE id = ?1",
        params![id],
        |row| {
            Ok(Collection {
                id: row.get(0)?,
                name: row.get(1)?,
                parent_id: row.get(2)?,
                sort_order: row.get(3)?,
                created_at: row.get(4)?,
            })
        },
    ) {
        Ok(collection) => Ok(Some(collection)),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(e) => Err(format!("Failed to read collection: {}", e)),
    }
}

/// Depth of a collection: a root is 1, its child 2, its grandchild 3.
fn depth_of(conn: &Connection, id: &str) -> Result<usize, String> {
    let mut current = Some(id.to_string());
    let mut seen = HashSet::new();
    let mut depth = 0;
    while let Some(node) = current {
        if !seen.insert(node.clone()) {
            return Err("Collection hierarchy contains a cycle".to_string());
        }
        depth += 1;
        if depth > MAX_DEPTH {
            return Err("Groups can be nested up to 3 levels deep".to_string());
        }
        current = conn
            .query_row(
                "SELECT parent_id FROM collections WHERE id = ?1",
                params![node],
                |row| row.get::<_, Option<String>>(0),
            )
            .map_err(|e| format!("Failed to read collection parent: {}", e))?;
    }
    Ok(depth)
}

fn parent_depth(conn: &Connection, parent_id: Option<&str>) -> Result<usize, String> {
    match parent_id {
        Some(id) if !id.trim().is_empty() => {
            if get_collection(conn, id)?.is_none() {
                return Err(format!("Parent group {} does not exist", id));
            }
            depth_of(conn, id)
        }
        _ => Ok(0),
    }
}

fn validate_new_parent(conn: &Connection, parent_id: Option<&str>) -> Result<(), String> {
    if parent_depth(conn, parent_id)? + 1 > MAX_DEPTH {
        return Err("Groups can be nested up to 3 levels deep".to_string());
    }
    Ok(())
}

fn descendant_ids(conn: &Connection, id: &str) -> Result<HashSet<String>, String> {
    let mut found = HashSet::new();
    let mut pending = vec![id.to_string()];
    while let Some(parent) = pending.pop() {
        let mut stmt = conn
            .prepare("SELECT id FROM collections WHERE parent_id = ?1")
            .map_err(|e| format!("Failed to query child collections: {}", e))?;
        let children: Vec<String> = stmt
            .query_map(params![parent], |row| row.get(0))
            .map_err(|e| format!("Failed to read child collections: {}", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Failed to collect child collections: {}", e))?;
        drop(stmt);
        for child in children {
            if found.insert(child.clone()) {
                pending.push(child);
            }
        }
    }
    Ok(found)
}

fn subtree_height(conn: &Connection, id: &str) -> Result<usize, String> {
    let mut max = 1;
    for descendant in descendant_ids(conn, id)? {
        max = max.max(depth_of(conn, &descendant)?);
    }
    // depth_of is absolute; convert to a height relative to this subtree root.
    let root_depth = depth_of(conn, id)?;
    Ok(max.saturating_sub(root_depth - 1))
}

fn next_sort_order(conn: &Connection, parent_id: Option<&str>) -> Result<i64, String> {
    let next: Option<i64> = match parent_id {
        Some(id) => conn.query_row(
            "SELECT MAX(sort_order) + 1 FROM collections WHERE parent_id = ?1",
            params![id],
            |row| row.get(0),
        ),
        None => conn.query_row(
            "SELECT MAX(sort_order) + 1 FROM collections WHERE parent_id IS NULL",
            [],
            |row| row.get(0),
        ),
    }
    .map_err(|e| format!("Failed to determine group order: {}", e))?;
    Ok(next.unwrap_or(0))
}

fn source_ids_for(conn: &Connection, id: &str) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT item_id FROM collection_items
             WHERE collection_id = ?1 AND item_type = 'source'
               AND EXISTS (SELECT 1 FROM attachments a WHERE a.id = item_id)
             ORDER BY created_at, item_id",
        )
        .map_err(|e| format!("Failed to query group members: {}", e))?;
    let ids = stmt
        .query_map(params![id], |row| row.get(0))
        .map_err(|e| format!("Failed to read group members: {}", e))?
        .collect::<Result<Vec<String>, _>>()
        .map_err(|e| format!("Failed to collect group members: {}", e))?;
    Ok(ids)
}

fn note_ids_for(conn: &Connection, id: &str) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT ci.item_id FROM collection_items ci
         JOIN records r ON r.id = ci.item_id
         WHERE ci.collection_id = ?1 AND ci.item_type = 'note'
         ORDER BY ci.created_at, ci.item_id",
        )
        .map_err(|e| format!("Failed to query group notes: {}", e))?;
    stmt.query_map(params![id], |row| row.get(0))
        .map_err(|e| format!("Failed to read group notes: {}", e))?
        .collect::<Result<Vec<String>, _>>()
        .map_err(|e| format!("Failed to collect group notes: {}", e))
}

fn with_sources(
    conn: &Connection,
    collection: Collection,
) -> Result<CollectionWithSources, String> {
    let source_ids = source_ids_for(conn, &collection.id)?;
    let source_count = source_ids.len();
    let note_ids = note_ids_for(conn, &collection.id)?;
    let note_count = note_ids.len();
    Ok(CollectionWithSources {
        collection,
        source_ids,
        source_count,
        note_ids,
        note_count,
    })
}

fn list_all(conn: &Connection) -> Result<Vec<CollectionWithSources>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, name, parent_id, sort_order, created_at
             FROM collections ORDER BY sort_order, created_at, id",
        )
        .map_err(|e| format!("Failed to list collections: {}", e))?;
    let rows = stmt
        .query_map([], |row| {
            Ok(Collection {
                id: row.get(0)?,
                name: row.get(1)?,
                parent_id: row.get(2)?,
                sort_order: row.get(3)?,
                created_at: row.get(4)?,
            })
        })
        .map_err(|e| format!("Failed to read collections: {}", e))?;
    let mut list = Vec::new();
    for row in rows {
        list.push(with_sources(
            conn,
            row.map_err(|e| format!("Row error: {}", e))?,
        )?);
    }
    Ok(list)
}

fn verify_attachments(conn: &Connection, ids: &[String]) -> Result<(), String> {
    for id in ids {
        let exists: bool = conn
            .query_row(
                "SELECT 1 FROM attachments WHERE id = ?1",
                params![id.trim()],
                |_| Ok(true),
            )
            .unwrap_or(false);
        if !exists {
            return Err(format!("Document {} does not exist", id));
        }
    }
    Ok(())
}

fn create_in(
    conn: &Connection,
    name: &str,
    parent_id: Option<&str>,
    sort_order: Option<i64>,
) -> Result<Collection, String> {
    let name = clean_name(name)?;
    validate_new_parent(conn, parent_id)?;
    let parent_id = parent_id.map(str::trim).filter(|id| !id.is_empty());
    let id = uuid::Uuid::new_v4().to_string();
    let created_at = now_rfc3339();
    let order = sort_order
        .or_else(|| next_sort_order(conn, parent_id).ok())
        .unwrap_or(0);
    conn.execute(
        "INSERT INTO collections (id, name, parent_id, sort_order, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![id, name, parent_id, order, created_at],
    )
    .map_err(|e| format!("Failed to create group: {}", e))?;
    get_collection(conn, &id)?.ok_or_else(|| "Group disappeared after creation".to_string())
}

fn add_items_in(
    conn: &Connection,
    collection_id: &str,
    attachment_ids: &[String],
    note_ids: &[String],
) -> Result<(), String> {
    if get_collection(conn, collection_id)?.is_none() {
        return Err(format!("Group {} does not exist", collection_id));
    }
    verify_attachments(conn, attachment_ids)?;
    for id in note_ids {
        let exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM records WHERE id = ?1)",
                params![id.trim()],
                |r| r.get(0),
            )
            .map_err(|e| format!("Failed to verify note: {}", e))?;
        if !exists {
            return Err(format!("Note {} does not exist", id));
        }
    }
    let created_at = now_rfc3339();
    for id in attachment_ids {
        conn.execute(
            "INSERT OR IGNORE INTO collection_items (collection_id, item_type, item_id, created_at)
             VALUES (?1, 'source', ?2, ?3)",
            params![collection_id, id.trim(), created_at],
        )
        .map_err(|e| format!("Failed to add document to group: {}", e))?;
    }
    for id in note_ids {
        conn.execute(
            "INSERT OR IGNORE INTO collection_items (collection_id, item_type, item_id, created_at)
             VALUES (?1, 'note', ?2, ?3)",
            params![collection_id, id.trim(), created_at],
        )
        .map_err(|e| format!("Failed to add note to group: {}", e))?;
    }
    Ok(())
}

fn child_ids_of(conn: &Connection, parent_id: Option<&str>) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id FROM collections WHERE parent_id IS ?1
             ORDER BY sort_order, created_at, id",
        )
        .map_err(|e| format!("Failed to query groups: {}", e))?;
    let ids = stmt
        .query_map(params![parent_id], |row| row.get(0))
        .map_err(|e| format!("Failed to read groups: {}", e))?
        .collect::<Result<Vec<String>, _>>()
        .map_err(|e| format!("Failed to collect groups: {}", e))?;
    Ok(ids)
}

/// Moves a group (with its subgroups) and renumbers its new siblings, so the
/// order is always unambiguous.
fn move_in(
    conn: &Connection,
    id: &str,
    parent_id: Option<&str>,
    position: Option<usize>,
) -> Result<(), String> {
    if get_collection(conn, id)?.is_none() {
        return Err(format!("Group {} does not exist", id));
    }
    let parent = parent_id.map(str::trim).filter(|id| !id.is_empty());
    if parent == Some(id) {
        return Err("A group cannot be its own parent".to_string());
    }
    if let Some(parent_id) = parent
        && descendant_ids(conn, id)?.contains(parent_id)
    {
        return Err("A group cannot be moved inside itself".to_string());
    }
    if parent_depth(conn, parent)? + subtree_height(conn, id)? > MAX_DEPTH {
        return Err("Groups can be nested up to 3 levels deep".to_string());
    }
    let mut siblings: Vec<String> = child_ids_of(conn, parent)?
        .into_iter()
        .filter(|sibling| sibling != id)
        .collect();
    let index = position.unwrap_or(siblings.len()).min(siblings.len());
    siblings.insert(index, id.to_string());

    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("Failed to start move: {}", e))?;
    tx.execute(
        "UPDATE collections SET parent_id = ?1 WHERE id = ?2",
        params![parent, id],
    )
    .map_err(|e| format!("Failed to move group: {}", e))?;
    for (order, sibling) in siblings.iter().enumerate() {
        tx.execute(
            "UPDATE collections SET sort_order = ?1 WHERE id = ?2",
            params![order as i64, sibling],
        )
        .map_err(|e| format!("Failed to reorder groups: {}", e))?;
    }
    tx.commit()
        .map_err(|e| format!("Failed to commit move: {}", e))
}

/// Removes a group only: documents stay in the library and subgroups move up
/// to the deleted group's parent.
fn delete_in(conn: &Connection, id: &str) -> Result<CollectionSnapshot, String> {
    let collection =
        get_collection(conn, id)?.ok_or_else(|| format!("Group {} does not exist", id))?;
    let snapshot = CollectionSnapshot {
        source_ids: source_ids_for(conn, id)?,
        note_ids: note_ids_for(conn, id)?,
        child_ids: child_ids_of(conn, Some(id))?,
        collection,
    };
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("Failed to start delete: {}", e))?;
    tx.execute(
        "UPDATE collections SET parent_id = ?1 WHERE parent_id = ?2",
        params![snapshot.collection.parent_id, id],
    )
    .map_err(|e| format!("Failed to keep subgroups: {}", e))?;
    tx.execute(
        "DELETE FROM collection_items WHERE collection_id = ?1",
        params![id],
    )
    .map_err(|e| format!("Failed to delete group members: {}", e))?;
    tx.execute("DELETE FROM collections WHERE id = ?1", params![id])
        .map_err(|e| format!("Failed to delete group: {}", e))?;
    tx.commit()
        .map_err(|e| format!("Failed to commit delete: {}", e))?;
    Ok(snapshot)
}

/// Undo for `delete_in`: same id, place, members and subgroups.
fn restore_in(conn: &Connection, snapshot: &CollectionSnapshot) -> Result<(), String> {
    let group = &snapshot.collection;
    if get_collection(conn, &group.id)?.is_some() {
        return Ok(());
    }
    // If the former parent is gone, or now sits too deep, restore at the top.
    let parent_id = match group.parent_id.as_deref() {
        Some(id) if get_collection(conn, id)?.is_some() && depth_of(conn, id)? < MAX_DEPTH => {
            Some(id)
        }
        _ => None,
    };
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("Failed to start restore: {}", e))?;
    tx.execute(
        "INSERT INTO collections (id, name, parent_id, sort_order, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![
            group.id,
            group.name,
            parent_id,
            group.sort_order,
            group.created_at
        ],
    )
    .map_err(|e| format!("Failed to restore group: {}", e))?;
    let restored_at = now_rfc3339();
    for source_id in &snapshot.source_ids {
        // Skips documents deleted from the library in the meantime.
        tx.execute(
            "INSERT OR IGNORE INTO collection_items (collection_id, item_type, item_id, created_at)
             SELECT ?1, 'source', id, ?3 FROM attachments WHERE id = ?2",
            params![group.id, source_id, restored_at],
        )
        .map_err(|e| format!("Failed to restore group members: {}", e))?;
    }
    for note_id in &snapshot.note_ids {
        tx.execute(
            "INSERT OR IGNORE INTO collection_items (collection_id, item_type, item_id, created_at)
             SELECT ?1, 'note', id, ?3 FROM records WHERE id = ?2",
            params![group.id, note_id, restored_at],
        )
        .map_err(|e| format!("Failed to restore group notes: {}", e))?;
    }
    let depth = depth_of(&tx, &group.id)?;
    for child_id in &snapshot.child_ids {
        let Some(child) = get_collection(&tx, child_id)? else {
            continue;
        };
        // Leave subgroups alone if they were moved somewhere else since.
        if child.parent_id != group.parent_id || depth + subtree_height(&tx, child_id)? > MAX_DEPTH
        {
            continue;
        }
        tx.execute(
            "UPDATE collections SET parent_id = ?1 WHERE id = ?2",
            params![group.id, child_id],
        )
        .map_err(|e| format!("Failed to restore subgroups: {}", e))?;
    }
    tx.commit()
        .map_err(|e| format!("Failed to commit restore: {}", e))
}

fn remove_items_in(
    conn: &Connection,
    collection_id: &str,
    attachment_ids: &[String],
    note_ids: &[String],
) -> Result<(), String> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("Failed to start update: {}", e))?;
    for id in attachment_ids {
        tx.execute(
            "DELETE FROM collection_items
             WHERE collection_id = ?1 AND item_type = 'source' AND item_id = ?2",
            params![collection_id, id.trim()],
        )
        .map_err(|e| format!("Failed to remove document from group: {}", e))?;
    }
    for id in note_ids {
        tx.execute(
            "DELETE FROM collection_items WHERE collection_id = ?1 AND item_type = 'note' AND item_id = ?2",
            params![collection_id, id.trim()],
        ).map_err(|e| format!("Failed to remove note from group: {}", e))?;
    }
    tx.commit()
        .map_err(|e| format!("Failed to commit update: {}", e))
}

#[tauri::command]
pub fn list_collections(db: State<'_, Database>) -> Result<Vec<CollectionWithSources>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    list_all(&conn)
}

#[tauri::command]
pub fn create_collection(
    db: State<'_, Database>,
    input: CreateCollectionInput,
) -> Result<CollectionWithSources, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    let collection = create_in(
        &conn,
        &input.name,
        input.parent_id.as_deref(),
        input.sort_order,
    )?;
    with_sources(&conn, collection)
}

#[tauri::command]
pub fn rename_collection(
    db: State<'_, Database>,
    input: RenameCollectionInput,
) -> Result<CollectionWithSources, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    let name = clean_name(&input.name)?;
    let rows = conn
        .execute(
            "UPDATE collections SET name = ?1 WHERE id = ?2",
            params![name, input.collection_id],
        )
        .map_err(|e| format!("Failed to rename group: {}", e))?;
    if rows == 0 {
        return Err(format!("Group {} does not exist", input.collection_id));
    }
    with_sources(
        &conn,
        get_collection(&conn, &input.collection_id)?
            .ok_or_else(|| "Group disappeared after rename".to_string())?,
    )
}

#[tauri::command]
pub fn move_collection(
    db: State<'_, Database>,
    input: MoveCollectionInput,
) -> Result<Vec<CollectionWithSources>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    move_in(
        &conn,
        &input.collection_id,
        input.parent_id.as_deref(),
        input.position,
    )?;
    list_all(&conn)
}

#[tauri::command]
pub fn delete_collection(
    db: State<'_, Database>,
    collection_id: String,
) -> Result<CollectionSnapshot, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    delete_in(&conn, &collection_id)
}

#[tauri::command]
pub fn restore_collection(
    db: State<'_, Database>,
    input: RestoreCollectionInput,
) -> Result<CollectionWithSources, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    restore_in(&conn, &input.snapshot)?;
    with_sources(
        &conn,
        get_collection(&conn, &input.snapshot.collection.id)?
            .ok_or_else(|| "Group disappeared after update".to_string())?,
    )
}

#[tauri::command]
pub fn add_collection_items(
    db: State<'_, Database>,
    input: CollectionItemsInput,
) -> Result<CollectionWithSources, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("Failed to start update: {}", e))?;
    add_items_in(
        &tx,
        &input.collection_id,
        &input.attachment_ids,
        &input.note_ids,
    )?;
    tx.commit()
        .map_err(|e| format!("Failed to commit update: {}", e))?;
    with_sources(
        &conn,
        get_collection(&conn, &input.collection_id)?
            .ok_or_else(|| "Group disappeared after update".to_string())?,
    )
}

#[tauri::command]
pub fn remove_collection_items(
    db: State<'_, Database>,
    input: CollectionItemsInput,
) -> Result<CollectionWithSources, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    remove_items_in(
        &conn,
        &input.collection_id,
        &input.attachment_ids,
        &input.note_ids,
    )?;
    with_sources(
        &conn,
        get_collection(&conn, &input.collection_id)?
            .ok_or_else(|| "Group disappeared after update".to_string())?,
    )
}

#[tauri::command]
pub fn create_collection_from_selection(
    db: State<'_, Database>,
    input: CreateCollectionFromSelectionInput,
) -> Result<CollectionWithSources, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("Failed to start create: {}", e))?;
    let collection = create_in(&tx, &input.name, input.parent_id.as_deref(), None)?;
    add_items_in(&tx, &collection.id, &input.attachment_ids, &input.note_ids)?;
    let result = with_sources(&tx, collection)?;
    tx.commit()
        .map_err(|e| format!("Failed to commit create: {}", e))?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::attachments::repository::AttachmentRepository;

    fn seed_document(conn: &Connection, id: &str) {
        let now = now_rfc3339();
        conn.execute(
            "INSERT INTO attachments (id, file_name, title, author, mime_type, file_size, sha256_hash, storage_path, created_at, updated_at)
             VALUES (?1, ?2, ?2, NULL, 'application/pdf', 10, ?1, ?1, ?3, ?3)",
            params![id, format!("{}.pdf", id), now],
        )
        .expect("seed attachment");
    }

    fn names(conn: &Connection, parent: Option<&str>) -> Vec<String> {
        child_ids_of(conn, parent)
            .unwrap()
            .iter()
            .map(|id| get_collection(conn, id).unwrap().unwrap().name)
            .collect()
    }

    #[test]
    fn groups_support_multi_membership_and_three_levels_only() {
        let db = Database::init_in_memory().expect("init database");
        let conn = db.conn.lock().expect("lock database");
        seed_document(&conn, "novel-1");
        seed_document(&conn, "novel-2");

        let novels = create_in(&conn, " Novels ", None, None).expect("create Novels");
        assert_eq!(novels.name, "Novels");
        let favourites = create_in(&conn, "Favourites", None, None).expect("create Favourites");
        let poetry = create_in(&conn, "Poetry", Some(&novels.id), None).expect("create Poetry");
        let anthology =
            create_in(&conn, "Anthology", Some(&poetry.id), None).expect("create Anthology");
        assert_eq!(depth_of(&conn, &anthology.id).unwrap(), 3);
        assert!(
            create_in(&conn, "Too deep", Some(&anthology.id), None).is_err(),
            "a fourth level must be rejected"
        );
        assert!(create_in(&conn, "   ", None, None).is_err());

        add_items_in(
            &conn,
            &novels.id,
            &["novel-1".into(), "novel-2".into()],
            &[],
        )
        .unwrap();
        add_items_in(&conn, &novels.id, &["novel-1".into()], &[])
            .expect("adding twice is harmless");
        add_items_in(&conn, &favourites.id, &["novel-1".into()], &[]).unwrap();
        assert_eq!(source_ids_for(&conn, &novels.id).unwrap().len(), 2);
        assert_eq!(
            source_ids_for(&conn, &favourites.id).unwrap(),
            vec!["novel-1"]
        );

        remove_items_in(&conn, &novels.id, &["novel-1".into()], &[]).unwrap();
        assert_eq!(source_ids_for(&conn, &novels.id).unwrap(), vec!["novel-2"]);
        assert_eq!(
            source_ids_for(&conn, &favourites.id).unwrap(),
            vec!["novel-1"]
        );
    }

    #[test]
    fn groups_reorder_and_move_without_cycles_or_a_fourth_level() {
        let db = Database::init_in_memory().expect("init database");
        let conn = db.conn.lock().expect("lock database");
        let a = create_in(&conn, "A", None, None).unwrap();
        let b = create_in(&conn, "B", None, None).unwrap();
        let c = create_in(&conn, "C", None, None).unwrap();

        move_in(&conn, &c.id, None, Some(0)).unwrap();
        assert_eq!(names(&conn, None), vec!["C", "A", "B"]);
        move_in(&conn, &c.id, None, Some(1)).unwrap();
        assert_eq!(names(&conn, None), vec!["A", "C", "B"]);

        move_in(&conn, &b.id, Some(&a.id), None).unwrap();
        move_in(&conn, &c.id, Some(&b.id), None).unwrap();
        assert_eq!(depth_of(&conn, &c.id).unwrap(), 3);
        assert!(move_in(&conn, &a.id, Some(&c.id), None).is_err(), "cycle");
        assert!(
            move_in(&conn, &a.id, Some(&a.id), None).is_err(),
            "own parent"
        );

        let d = create_in(&conn, "D", None, None).unwrap();
        assert!(
            move_in(&conn, &a.id, Some(&d.id), None).is_err(),
            "moving a three-level tree into a group would make four levels"
        );
        assert_eq!(names(&conn, None), vec!["A", "D"]);
    }

    #[test]
    fn deleting_a_group_keeps_documents_and_undo_restores_everything() {
        let db = Database::init_in_memory().expect("init database");
        let conn = db.conn.lock().expect("lock database");
        seed_document(&conn, "novel-1");
        seed_document(&conn, "novel-2");
        let books = create_in(&conn, "Books", None, None).unwrap();
        let novels = create_in(&conn, "Novels", Some(&books.id), None).unwrap();
        create_in(&conn, "African", Some(&novels.id), None).unwrap();
        add_items_in(
            &conn,
            &novels.id,
            &["novel-1".into(), "novel-2".into()],
            &[],
        )
        .unwrap();

        let snapshot = delete_in(&conn, &novels.id).expect("delete group");
        let documents: i64 = conn
            .query_row("SELECT COUNT(*) FROM attachments", [], |r| r.get(0))
            .unwrap();
        assert_eq!(documents, 2, "documents are never removed");
        assert_eq!(
            names(&conn, Some(&books.id)),
            vec!["African"],
            "subgroups move up"
        );

        // A document deleted before Undo must not come back as a ghost member.
        AttachmentRepository::delete_attachment(&conn, "novel-2").unwrap();
        restore_in(&conn, &snapshot).expect("undo");
        restore_in(&conn, &snapshot).expect("undo twice is harmless");
        assert_eq!(names(&conn, Some(&books.id)), vec!["Novels"]);
        assert_eq!(names(&conn, Some(&novels.id)), vec!["African"]);
        assert_eq!(source_ids_for(&conn, &novels.id).unwrap(), vec!["novel-1"]);
    }

    #[test]
    fn deleting_a_document_removes_it_from_its_groups() {
        let db = Database::init_in_memory().expect("init database");
        let conn = db.conn.lock().expect("lock database");
        seed_document(&conn, "novel-1");
        let novels = create_in(&conn, "Novels", None, None).unwrap();
        add_items_in(&conn, &novels.id, &["novel-1".into()], &[]).unwrap();
        AttachmentRepository::delete_attachment(&conn, "novel-1").unwrap();
        let members: i64 = conn
            .query_row("SELECT COUNT(*) FROM collection_items", [], |r| r.get(0))
            .unwrap();
        assert_eq!(members, 0);
        assert_eq!(list_all(&conn).unwrap().len(), 1);
    }

    #[test]
    fn notes_join_groups_restore_after_undo_and_leave_no_membership_after_delete() {
        let db = Database::init_in_memory().expect("init database");
        let mut conn = db.conn.lock().expect("lock database");
        let now = now_rfc3339();
        conn.execute("INSERT INTO records (id,title,content,created_at,updated_at) VALUES ('note-1','Note','Body',?1,?1)", params![now]).unwrap();
        let group = create_in(&conn, "Study", None, None).unwrap();
        add_items_in(&conn, &group.id, &[], &["note-1".into()]).unwrap();
        assert_eq!(note_ids_for(&conn, &group.id).unwrap(), vec!["note-1"]);

        let snapshot = delete_in(&conn, &group.id).unwrap();
        assert_eq!(snapshot.note_ids, vec!["note-1"]);
        restore_in(&conn, &snapshot).unwrap();
        assert_eq!(
            with_sources(&conn, get_collection(&conn, &group.id).unwrap().unwrap())
                .unwrap()
                .note_count,
            1
        );

        crate::knowledge::repository::KnowledgeRepository::delete_record(
            &mut conn,
            "note-1",
            db.has_fts5,
        )
        .unwrap();
        assert!(note_ids_for(&conn, &group.id).unwrap().is_empty());
    }
}
