//! Saved Atlas positions for the Connections graph.
//!
//! Positions are one JSON value in the existing `app_settings` table, so they
//! are backed up and restored with the library and need no schema migration.
//! Each entry keeps the note's world coordinates and `g`, the key of the island
//! it belonged to when saved; the layout uses that key to tell an unchanged
//! island (kept exactly where the user left it) from one that split or merged.

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

pub const GRAPH_POSITIONS_KEY: &str = "connections.positions.v1";

/// Generous bound that still rejects runaway values from a broken client.
const MAX_COORDINATE: f64 = 1.0e7;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct GraphPosition {
    pub x: f64,
    pub y: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub g: Option<String>,
}

/// Saved positions. A damaged value is treated as "no saved layout" so the
/// graph can recompute one instead of failing to open.
pub fn load_graph_positions(conn: &Connection) -> Result<BTreeMap<String, GraphPosition>, String> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT value FROM app_settings WHERE key = ?1",
            params![GRAPH_POSITIONS_KEY],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("Could not read saved graph layout: {e}"))?;
    Ok(raw
        .and_then(|raw| serde_json::from_str::<BTreeMap<String, GraphPosition>>(&raw).ok())
        .unwrap_or_default())
}

/// Merges `changes` into the saved layout (or replaces it when `replace`),
/// drops notes that no longer exist and returns how many positions are saved.
pub fn save_graph_positions(
    conn: &Connection,
    changes: BTreeMap<String, GraphPosition>,
    replace: bool,
) -> Result<usize, String> {
    for (id, position) in &changes {
        if id.trim().is_empty() {
            return Err("Graph positions need a note id".into());
        }
        if !position.x.is_finite()
            || !position.y.is_finite()
            || position.x.abs() > MAX_COORDINATE
            || position.y.abs() > MAX_COORDINATE
        {
            return Err(format!("Invalid graph position for note {id}"));
        }
    }

    let mut positions = if replace {
        BTreeMap::new()
    } else {
        load_graph_positions(conn)?
    };
    for (id, position) in changes {
        positions.insert(
            id,
            GraphPosition {
                // One decimal is far below a pixel at any useful zoom.
                x: (position.x * 10.0).round() / 10.0,
                y: (position.y * 10.0).round() / 10.0,
                g: position.g,
            },
        );
    }

    let existing: HashSet<String> = {
        let mut stmt = conn
            .prepare("SELECT id FROM records")
            .map_err(|e| format!("Could not check saved graph notes: {e}"))?;
        let rows = stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<HashSet<_>, _>>()
            .map_err(|e| e.to_string())?
    };
    positions.retain(|id, _| existing.contains(id));

    let json = serde_json::to_string(&positions)
        .map_err(|e| format!("Could not serialise graph layout: {e}"))?;
    conn.execute(
        "INSERT INTO app_settings (key, value, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        params![GRAPH_POSITIONS_KEY, json, chrono::Utc::now().to_rfc3339()],
    )
    .map_err(|e| format!("Could not save graph layout: {e}"))?;
    Ok(positions.len())
}

pub fn clear_graph_positions(conn: &Connection) -> Result<(), String> {
    conn.execute(
        "DELETE FROM app_settings WHERE key = ?1",
        params![GRAPH_POSITIONS_KEY],
    )
    .map_err(|e| format!("Could not reset graph layout: {e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;

    fn insert_note(conn: &Connection, id: &str) {
        conn.execute(
            "INSERT INTO records (id, title, content, created_at, updated_at) VALUES (?1, ?1, '', 'now', 'now')",
            params![id],
        )
        .expect("insert note");
    }

    fn position(x: f64, y: f64, g: &str) -> GraphPosition {
        GraphPosition { x, y, g: Some(g.to_string()) }
    }

    #[test]
    fn positions_round_trip_merge_and_replace() {
        let db = Database::init_in_memory().expect("db");
        let conn = db.conn.lock().expect("lock");
        insert_note(&conn, "a");
        insert_note(&conn, "b");
        insert_note(&conn, "c");
        assert!(load_graph_positions(&conn).unwrap().is_empty());

        let first = BTreeMap::from([
            ("a".to_string(), position(1.04, -2.0, "a")),
            ("b".to_string(), position(10.0, 20.0, "a")),
        ]);
        assert_eq!(save_graph_positions(&conn, first, false).unwrap(), 2);

        // Merging changes one note and keeps the other.
        let moved = BTreeMap::from([("b".to_string(), position(15.55, 25.0, "a"))]);
        save_graph_positions(&conn, moved, false).unwrap();
        let saved = load_graph_positions(&conn).unwrap();
        assert_eq!(saved["a"], position(1.0, -2.0, "a"));
        assert_eq!(saved["b"].x, 15.6);

        // Replacing (automatic layout) drops everything not in the new set.
        let replaced = BTreeMap::from([("c".to_string(), position(0.0, 0.0, "c"))]);
        save_graph_positions(&conn, replaced, true).unwrap();
        let saved = load_graph_positions(&conn).unwrap();
        assert_eq!(saved.keys().collect::<Vec<_>>(), vec!["c"]);

        clear_graph_positions(&conn).unwrap();
        assert!(load_graph_positions(&conn).unwrap().is_empty());
    }

    #[test]
    fn deleted_notes_are_pruned_and_bad_values_rejected() {
        let db = Database::init_in_memory().expect("db");
        let conn = db.conn.lock().expect("lock");
        insert_note(&conn, "keep");
        let changes = BTreeMap::from([
            ("keep".to_string(), position(1.0, 1.0, "keep")),
            ("gone".to_string(), position(2.0, 2.0, "gone")),
        ]);
        assert_eq!(save_graph_positions(&conn, changes, false).unwrap(), 1);

        let bad = BTreeMap::from([("keep".to_string(), GraphPosition { x: f64::NAN, y: 0.0, g: None })]);
        assert!(save_graph_positions(&conn, bad, false).is_err());
        let huge = BTreeMap::from([("keep".to_string(), GraphPosition { x: 1.0e9, y: 0.0, g: None })]);
        assert!(save_graph_positions(&conn, huge, false).is_err());
        assert_eq!(load_graph_positions(&conn).unwrap()["keep"].x, 1.0, "a rejected save changes nothing");
    }

    #[test]
    fn damaged_layout_value_reads_as_empty() {
        let db = Database::init_in_memory().expect("db");
        let conn = db.conn.lock().expect("lock");
        conn.execute(
            "INSERT INTO app_settings (key, value, updated_at) VALUES (?1, 'not json', 'now')",
            params![GRAPH_POSITIONS_KEY],
        )
        .unwrap();
        assert!(load_graph_positions(&conn).unwrap().is_empty());
    }
}
