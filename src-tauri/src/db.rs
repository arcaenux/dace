use rusqlite::{Connection, Result, params};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::attachments::models::title_from_file_name;

/// Highest schema migration version this build knows how to open.
pub const SCHEMA_VERSION: i64 = 15;

pub struct Database {
    pub conn: Mutex<Connection>,
    pub has_fts5: bool,
    pub path: Option<PathBuf>,
}

impl Database {
    fn register_vec_extension() {
        static REGISTERED: std::sync::Once = std::sync::Once::new();
        REGISTERED.call_once(|| unsafe {
            let extension = std::mem::transmute::<
                *const (),
                unsafe extern "C" fn(
                    *mut rusqlite::ffi::sqlite3,
                    *mut *mut std::os::raw::c_char,
                    *const rusqlite::ffi::sqlite3_api_routines,
                ) -> std::os::raw::c_int,
            >(sqlite_vec::sqlite3_vec_init as *const ());
            rusqlite::ffi::sqlite3_auto_extension(Some(extension));
        });
    }

    /// Initializes a database connection at the specified file path,
    /// applies necessary PRAGMAs (WAL mode, foreign keys), and runs migrations.
    pub fn init<P: AsRef<Path>>(path: P) -> Result<Self, String> {
        Self::register_vec_extension();
        let path_ref = path.as_ref();
        let conn = Connection::open(path_ref)
            .map_err(|e| format!("Failed to open SQLite database: {}", e))?;

        // 1. Enforce Foreign Keys
        conn.execute_batch(
            "PRAGMA foreign_keys = ON;
             PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA busy_timeout = 5000;",
        )
        .map_err(|e| format!("Failed to set SQLite PRAGMAs: {}", e))?;

        // 2. Refuse databases created by a newer Dace build before attempting
        //    any migration that could damage them.
        let migrations_table_exists: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'",
                [],
                |row| row.get(0),
            )
            .unwrap_or(0);
        if migrations_table_exists > 0 {
            let existing_version = Self::schema_version(&conn)
                .map_err(|e| format!("Could not read database schema version: {}", e))?;
            if existing_version > SCHEMA_VERSION {
                return Err(format!(
                    "Database schema version {} is newer than this build supports ({}). Update Dace before opening this library.",
                    existing_version, SCHEMA_VERSION
                ));
            }
        }

        // 3. Run schema migrations
        let has_fts5 =
            Self::run_migrations(&conn).map_err(|e| format!("Migration error: {}", e))?;

        Ok(Self {
            conn: Mutex::new(conn),
            has_fts5,
            path: Some(path_ref.to_path_buf()),
        })
    }

    /// Creates an in-memory database instance (primarily for automated testing).
    #[allow(dead_code)]
    pub fn init_in_memory() -> Result<Self, String> {
        Self::register_vec_extension();
        let conn = Connection::open_in_memory()
            .map_err(|e| format!("Failed to open in-memory DB: {}", e))?;
        conn.execute_batch(
            "PRAGMA foreign_keys = ON;
             PRAGMA busy_timeout = 5000;",
        )
        .map_err(|e| format!("Failed to set in-memory PRAGMAs: {}", e))?;

        let has_fts5 =
            Self::run_migrations(&conn).map_err(|e| format!("Migration error: {}", e))?;

        Ok(Self {
            conn: Mutex::new(conn),
            has_fts5,
            path: None,
        })
    }

    pub fn schema_version(conn: &Connection) -> Result<i64, rusqlite::Error> {
        conn.query_row(
            "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
            [],
            |row| row.get(0),
        )
    }

    fn run_migrations(conn: &Connection) -> Result<bool, rusqlite::Error> {
        Self::run_migrations_up_to(conn, SCHEMA_VERSION)
    }

    /// Applies migrations through `target_version`. Production code always uses
    /// [`SCHEMA_VERSION`]; tests use earlier targets to build historical data.
    pub(crate) fn run_migrations_up_to(
        conn: &Connection,
        target_version: i64,
    ) -> Result<bool, rusqlite::Error> {
        // Migration version tracking table
        conn.execute(
            "CREATE TABLE IF NOT EXISTS schema_migrations (
                version INTEGER PRIMARY KEY,
                applied_at TEXT NOT NULL
            );",
            [],
        )?;

        // Check current version
        let current_version: i64 = conn
            .query_row(
                "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
                [],
                |row| row.get(0),
            )
            .unwrap_or(0);

        let mut has_fts5 = false;

        // Migration 1: Initial Knowledge Schema
        if current_version < 1 && target_version >= 1 {
            let tx = conn.unchecked_transaction()?;

            tx.execute_batch(
                "CREATE TABLE IF NOT EXISTS records (
                    id TEXT PRIMARY KEY,
                    title TEXT NOT NULL,
                    content TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS tags (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS record_tags (
                    record_id TEXT NOT NULL,
                    tag_id TEXT NOT NULL,
                    PRIMARY KEY (record_id, tag_id),
                    FOREIGN KEY (record_id) REFERENCES records (id) ON DELETE CASCADE,
                    FOREIGN KEY (tag_id) REFERENCES tags (id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_records_updated_at ON records(updated_at DESC);
                CREATE INDEX IF NOT EXISTS idx_records_created_at ON records(created_at DESC);
                CREATE INDEX IF NOT EXISTS idx_tags_name ON tags(name);
                CREATE INDEX IF NOT EXISTS idx_record_tags_tag_id ON record_tags(tag_id);",
            )?;

            // Probe FTS5 support gracefully
            let fts_result = tx.execute(
                "CREATE VIRTUAL TABLE IF NOT EXISTS records_fts USING fts5(
                    record_id UNINDEXED,
                    title,
                    content,
                    tokenize = 'porter unicode61'
                );",
                [],
            );

            if fts_result.is_ok() {
                has_fts5 = true;
            }

            let now = chrono::Utc::now().to_rfc3339();
            tx.execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                params![1, now],
            )?;

            tx.commit()?;
        } else {
            // Check if records_fts exists in schema
            let fts_check: Result<i64, _> = conn.query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='records_fts'",
                [],
                |row| row.get(0),
            );
            if let Ok(count) = fts_check {
                has_fts5 = count > 0;
            }
        }

        // Migration 2: Knowledge Relationships Schema
        if current_version < 2 && target_version >= 2 {
            let tx = conn.unchecked_transaction()?;

            tx.execute_batch(
                "CREATE TABLE IF NOT EXISTS record_relationships (
                    id TEXT PRIMARY KEY,
                    source_id TEXT NOT NULL,
                    target_id TEXT NOT NULL,
                    relation_type TEXT NOT NULL,
                    description TEXT,
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (source_id) REFERENCES records (id) ON DELETE CASCADE,
                    FOREIGN KEY (target_id) REFERENCES records (id) ON DELETE CASCADE,
                    CHECK (source_id != target_id),
                    UNIQUE (source_id, target_id, relation_type)
                );

                CREATE INDEX IF NOT EXISTS idx_relationships_source ON record_relationships(source_id);
                CREATE INDEX IF NOT EXISTS idx_relationships_target ON record_relationships(target_id);
                CREATE INDEX IF NOT EXISTS idx_relationships_type ON record_relationships(relation_type);"
            )?;

            let now = chrono::Utc::now().to_rfc3339();
            tx.execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                params![2, now],
            )?;

            tx.commit()?;
        }

        // Migration 3: Managed Attachments & Content-Addressed Storage Schema
        if current_version < 3 && target_version >= 3 {
            let tx = conn.unchecked_transaction()?;

            tx.execute_batch(
                "CREATE TABLE IF NOT EXISTS attachments (
                    id TEXT PRIMARY KEY,
                    file_name TEXT NOT NULL,
                    mime_type TEXT NOT NULL,
                    file_size INTEGER NOT NULL,
                    sha256_hash TEXT NOT NULL,
                    storage_path TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE INDEX IF NOT EXISTS idx_attachments_hash ON attachments(sha256_hash);
                CREATE INDEX IF NOT EXISTS idx_attachments_created_at ON attachments(created_at DESC);

                CREATE TABLE IF NOT EXISTS record_attachments (
                    record_id TEXT NOT NULL,
                    attachment_id TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    PRIMARY KEY (record_id, attachment_id),
                    FOREIGN KEY (record_id) REFERENCES records (id) ON DELETE CASCADE,
                    FOREIGN KEY (attachment_id) REFERENCES attachments (id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_record_attachments_rec ON record_attachments(record_id);
                CREATE INDEX IF NOT EXISTS idx_record_attachments_att ON record_attachments(attachment_id);"
            )?;

            let now = chrono::Utc::now().to_rfc3339();
            tx.execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                params![3, now],
            )?;

            tx.commit()?;
        }

        // Migration 4: Research Reader, Highlights, Annotations & Knowledge Excerpt Links
        if current_version < 4 && target_version >= 4 {
            let tx = conn.unchecked_transaction()?;

            tx.execute_batch(
                "CREATE TABLE IF NOT EXISTS highlights (
                    id TEXT PRIMARY KEY,
                    attachment_id TEXT NOT NULL,
                    doc_sha256 TEXT NOT NULL,
                    page_number INTEGER NOT NULL,
                    selected_text TEXT NOT NULL,
                    anchor_data TEXT NOT NULL,
                    highlight_type TEXT NOT NULL,
                    color TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    FOREIGN KEY (attachment_id) REFERENCES attachments (id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_highlights_att ON highlights(attachment_id);
                CREATE INDEX IF NOT EXISTS idx_highlights_page ON highlights(attachment_id, page_number);
                CREATE INDEX IF NOT EXISTS idx_highlights_type ON highlights(highlight_type);

                CREATE TABLE IF NOT EXISTS annotations (
                    id TEXT PRIMARY KEY,
                    highlight_id TEXT NOT NULL UNIQUE,
                    content TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    FOREIGN KEY (highlight_id) REFERENCES highlights (id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_annotations_hl ON annotations(highlight_id);

                CREATE TABLE IF NOT EXISTS highlight_records (
                    highlight_id TEXT NOT NULL,
                    record_id TEXT NOT NULL,
                    commentary TEXT,
                    created_at TEXT NOT NULL,
                    PRIMARY KEY (highlight_id, record_id),
                    FOREIGN KEY (highlight_id) REFERENCES highlights (id) ON DELETE CASCADE,
                    FOREIGN KEY (record_id) REFERENCES records (id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_hl_rec_hl ON highlight_records(highlight_id);
                CREATE INDEX IF NOT EXISTS idx_hl_rec_rec ON highlight_records(record_id);"
            )?;

            let now = chrono::Utc::now().to_rfc3339();
            tx.execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                params![4, now],
            )?;

            tx.commit()?;
        }

        // Migration 5: Typed application settings inside the backed-up database
        if current_version < 5 && target_version >= 5 {
            let tx = conn.unchecked_transaction()?;

            tx.execute_batch(
                "CREATE TABLE IF NOT EXISTS app_settings (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                 );",
            )?;

            let now = chrono::Utc::now().to_rfc3339();
            tx.execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                params![5, now],
            )?;

            tx.commit()?;
        }

        // Migration 6: Reading reliability — document metadata and per-document
        // reading state persisted in the backed-up database.
        if current_version < 6 && target_version >= 6 {
            let tx = conn.unchecked_transaction()?;

            tx.execute_batch(
                "ALTER TABLE attachments ADD COLUMN title TEXT NOT NULL DEFAULT '';
                 ALTER TABLE attachments ADD COLUMN author TEXT;

                 CREATE TABLE IF NOT EXISTS reading_state (
                    attachment_id TEXT PRIMARY KEY,
                    page INTEGER NOT NULL DEFAULT 1 CHECK (page >= 1),
                    zoom REAL NOT NULL DEFAULT 1 CHECK (zoom > 0),
                    fit_width INTEGER NOT NULL DEFAULT 1 CHECK (fit_width IN (0, 1)),
                    scroll_top REAL NOT NULL DEFAULT 0 CHECK (scroll_top >= 0),
                    layout TEXT NOT NULL DEFAULT 'reading'
                        CHECK (layout IN ('reading', 'research', 'writing')),
                    updated_at TEXT NOT NULL,
                    FOREIGN KEY (attachment_id) REFERENCES attachments (id) ON DELETE CASCADE
                 );",
            )?;

            let rows: Vec<(String, String)> = {
                let mut stmt = tx.prepare("SELECT id, file_name FROM attachments")?;
                let mapped = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
                let mut out = Vec::new();
                for row in mapped {
                    out.push(row?);
                }
                out
            };
            for (id, file_name) in rows {
                let title = title_from_file_name(&file_name);
                tx.execute(
                    "UPDATE attachments SET title = ?1 WHERE id = ?2",
                    params![title, id],
                )?;
            }

            let now = chrono::Utc::now().to_rfc3339();
            tx.execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                params![6, now],
            )?;

            tx.commit()?;
        }

        // Migration 7: Library metadata — reading status, page count, and last
        // opened time so sources can be listed with progress.
        if current_version < 7 && target_version >= 7 {
            let tx = conn.unchecked_transaction()?;
            tx.execute_batch(
                "ALTER TABLE attachments ADD COLUMN status TEXT NOT NULL DEFAULT 'to_read'
                    CHECK (status IN ('to_read', 'reading', 'done'));
                 ALTER TABLE attachments ADD COLUMN page_count INTEGER;
                 ALTER TABLE attachments ADD COLUMN last_opened_at TEXT;",
            )?;

            // Backfill status/last_opened_at from existing reading state.
            tx.execute(
                "UPDATE attachments
                 SET status = 'reading',
                     last_opened_at = (
                        SELECT rs.updated_at FROM reading_state rs
                        WHERE rs.attachment_id = attachments.id
                     )
                 WHERE EXISTS (
                    SELECT 1 FROM reading_state rs WHERE rs.attachment_id = attachments.id
                 )",
                [],
            )?;

            let now = chrono::Utc::now().to_rfc3339();
            tx.execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                params![7, now],
            )?;
            tx.commit()?;
        }

        // Migration 8: database-backed document groups. Collections form a
        // tree (up to three levels) and items are polymorphic so notes can be
        // grouped later without another schema change.
        if current_version < 8 && target_version >= 8 {
            let tx = conn.unchecked_transaction()?;
            tx.execute_batch(
                "CREATE TABLE IF NOT EXISTS collections (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    parent_id TEXT,
                    sort_order INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (parent_id) REFERENCES collections (id) ON DELETE SET NULL
                 );
                 CREATE INDEX IF NOT EXISTS idx_collections_parent ON collections(parent_id, sort_order);

                 CREATE TABLE IF NOT EXISTS collection_items (
                    collection_id TEXT NOT NULL,
                    item_type TEXT NOT NULL CHECK (item_type IN ('source', 'note')),
                    item_id TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    PRIMARY KEY (collection_id, item_type, item_id),
                    FOREIGN KEY (collection_id) REFERENCES collections (id) ON DELETE CASCADE
                 );
                 CREATE INDEX IF NOT EXISTS idx_collection_items_item ON collection_items(item_type, item_id);",
            )?;

            let now = chrono::Utc::now().to_rfc3339();
            tx.execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                params![8, now],
            )?;
            tx.commit()?;
        }

        // Migration 9: tags shared by managed documents and notes.
        if current_version < 9 && target_version >= 9 {
            let tx = conn.unchecked_transaction()?;
            tx.execute_batch(
                "CREATE TABLE IF NOT EXISTS attachment_tags (
                    attachment_id TEXT NOT NULL,
                    tag_id TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    PRIMARY KEY (attachment_id, tag_id),
                    FOREIGN KEY (attachment_id) REFERENCES attachments (id) ON DELETE CASCADE,
                    FOREIGN KEY (tag_id) REFERENCES tags (id) ON DELETE CASCADE
                 );
                 CREATE INDEX IF NOT EXISTS idx_attachment_tags_tag_id ON attachment_tags(tag_id);",
            )?;
            let now = chrono::Utc::now().to_rfc3339();
            tx.execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                params![9, now],
            )?;
            tx.commit()?;
        }

        // Migration 10: explicit note kinds, source document references, and
        // readable note-to-note links.
        if current_version < 10 && target_version >= 10 {
            let tx = conn.unchecked_transaction()?;
            tx.execute_batch(
                "ALTER TABLE records ADD COLUMN kind TEXT NOT NULL DEFAULT 'note'
                    CHECK (kind IN ('note', 'source_note', 'concept', 'inbox'));
                 ALTER TABLE records ADD COLUMN source_id TEXT
                    REFERENCES attachments(id) ON DELETE SET NULL;

                 UPDATE records
                 SET kind = 'source_note',
                     source_id = (
                         SELECT a.id
                         FROM record_tags rt
                         JOIN tags t ON t.id = rt.tag_id
                         JOIN attachments a ON a.id = substr(t.name, 13)
                         WHERE rt.record_id = records.id
                           AND t.name LIKE 'reader-note:%' COLLATE NOCASE
                         ORDER BY t.name
                         LIMIT 1
                     )
                 WHERE EXISTS (
                     SELECT 1 FROM record_tags rt
                     JOIN tags t ON t.id = rt.tag_id
                     WHERE rt.record_id = records.id
                       AND t.name LIKE 'reader-note:%' COLLATE NOCASE
                 );

                 CREATE TABLE note_links (
                    from_id TEXT NOT NULL,
                    to_id TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    PRIMARY KEY (from_id, to_id),
                    CHECK (from_id != to_id),
                    FOREIGN KEY (from_id) REFERENCES records(id) ON DELETE CASCADE,
                    FOREIGN KEY (to_id) REFERENCES records(id) ON DELETE CASCADE
                 );
                 CREATE INDEX idx_note_links_to ON note_links(to_id, from_id);
                 CREATE UNIQUE INDEX idx_records_single_inbox ON records(kind)
                    WHERE kind = 'inbox';",
            )?;
            let now = chrono::Utc::now().to_rfc3339();
            tx.execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                params![10, now],
            )?;
            tx.commit()?;
        }

        // Migration 11: rebuildable full-text index for imported documents.
        if current_version < 11 && target_version >= 11 {
            let tx = conn.unchecked_transaction()?;
            let fts_result = tx.execute_batch(
                "CREATE VIRTUAL TABLE document_text USING fts5(
                    attachment_id UNINDEXED,
                    page UNINDEXED,
                    text,
                    tokenize = 'porter unicode61'
                 );",
            );
            if fts_result.is_err() {
                tx.execute_batch(
                    "CREATE TABLE document_text (
                        attachment_id TEXT NOT NULL,
                        page INTEGER NOT NULL,
                        text TEXT NOT NULL,
                        PRIMARY KEY (attachment_id, page),
                        FOREIGN KEY (attachment_id) REFERENCES attachments(id) ON DELETE CASCADE
                     );
                     CREATE INDEX idx_document_text_attachment_page
                        ON document_text(attachment_id, page);",
                )?;
            }
            let now = chrono::Utc::now().to_rfc3339();
            tx.execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                params![11, now],
            )?;
            tx.commit()?;
        }

        // Migration 12: persist the Reader's per-document PDF page mode.
        if current_version < 12 && target_version >= 12 {
            let tx = conn.unchecked_transaction()?;
            tx.execute_batch(
                "ALTER TABLE reading_state ADD COLUMN continuous_scroll INTEGER NOT NULL DEFAULT 1
                    CHECK (continuous_scroll IN (0, 1));",
            )?;
            let now = chrono::Utc::now().to_rfc3339();
            tx.execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                params![12, now],
            )?;
            tx.commit()?;
        }

        // Migration 13: note aliases and persisted link suggestions.
        if current_version < 13 && target_version >= 13 {
            let tx = conn.unchecked_transaction()?;
            tx.execute_batch(
                "ALTER TABLE records ADD COLUMN aliases TEXT NOT NULL DEFAULT '[]';
                 CREATE TABLE link_suggestions (
                    from_id TEXT NOT NULL,
                    to_id TEXT NOT NULL,
                    layer INTEGER NOT NULL CHECK (layer IN (1, 3)),
                    reason TEXT NOT NULL,
                    score REAL NOT NULL CHECK (score >= 0 AND score <= 1),
                    state TEXT NOT NULL DEFAULT 'suggested'
                        CHECK (state IN ('suggested', 'accepted', 'dismissed')),
                    updated_at TEXT NOT NULL,
                    PRIMARY KEY (from_id, to_id),
                    CHECK (from_id != to_id),
                    FOREIGN KEY (from_id) REFERENCES records(id) ON DELETE CASCADE,
                    FOREIGN KEY (to_id) REFERENCES records(id) ON DELETE CASCADE
                 );
                 CREATE INDEX idx_link_suggestions_to_state
                    ON link_suggestions(to_id, state, score DESC);",
            )?;
            let now = chrono::Utc::now().to_rfc3339();
            tx.execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                params![13, now],
            )?;
            tx.commit()?;
        }

        // Migration 14: persistent scheduling state for daily review.
        if current_version < 14 && target_version >= 14 {
            let tx = conn.unchecked_transaction()?;
            tx.execute_batch(
                "CREATE TABLE review_items (
                    item_type TEXT NOT NULL CHECK (item_type IN ('highlight', 'concept', 'card')),
                    item_id TEXT NOT NULL,
                    due_at TEXT NOT NULL,
                    stability REAL NOT NULL DEFAULT 0,
                    difficulty REAL NOT NULL DEFAULT 5,
                    reps INTEGER NOT NULL DEFAULT 0,
                    lapses INTEGER NOT NULL DEFAULT 0,
                    last_reviewed_at TEXT,
                    PRIMARY KEY (item_type, item_id)
                 );
                 CREATE INDEX idx_review_items_due ON review_items(due_at);",
            )?;
            let now = chrono::Utc::now().to_rfc3339();
            tx.execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                params![14, now],
            )?;
            tx.commit()?;
        }

        // Migration 15: local semantic embeddings and their rebuildable suggestions.
        if current_version < 15 && target_version >= 15 {
            let tx = conn.unchecked_transaction()?;
            tx.execute_batch(
                "CREATE TABLE semantic_chunks (
                    id INTEGER PRIMARY KEY,
                    item_type TEXT NOT NULL CHECK (item_type IN ('note', 'highlight')),
                    item_id TEXT NOT NULL,
                    chunk_index INTEGER NOT NULL CHECK (chunk_index >= 0),
                    content_hash TEXT NOT NULL,
                    UNIQUE (item_type, item_id, chunk_index)
                 );
                 CREATE INDEX idx_semantic_chunks_item ON semantic_chunks(item_type, item_id);
                 CREATE VIRTUAL TABLE semantic_vectors USING vec0(embedding float[384] distance_metric=cosine);
                 CREATE TABLE semantic_link_suggestions (
                    from_id TEXT NOT NULL,
                    to_id TEXT NOT NULL,
                    score REAL NOT NULL CHECK (score >= 0 AND score <= 1),
                    state TEXT NOT NULL DEFAULT 'suggested'
                        CHECK (state IN ('suggested', 'accepted', 'dismissed')),
                    updated_at TEXT NOT NULL,
                    PRIMARY KEY (from_id, to_id),
                    CHECK (from_id != to_id),
                    FOREIGN KEY (from_id) REFERENCES records(id) ON DELETE CASCADE,
                    FOREIGN KEY (to_id) REFERENCES records(id) ON DELETE CASCADE
                 );
                 CREATE INDEX idx_semantic_suggestions_to_state
                    ON semantic_link_suggestions(to_id, state, score DESC);",
            )?;
            let now = chrono::Utc::now().to_rfc3339();
            tx.execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                params![15, now],
            )?;
            tx.commit()?;
        }

        Ok(has_fts5)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;
    use uuid::Uuid;

    struct TempDirGuard(PathBuf);
    impl TempDirGuard {
        fn new(prefix: &str) -> Self {
            let path = std::env::temp_dir().join(format!("dace-{}-{}", prefix, Uuid::new_v4()));
            std::fs::create_dir_all(&path).expect("create temp dir");
            Self(path)
        }
    }
    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn migration_6_upgrades_realistic_v5_database_and_fills_titles() {
        Database::register_vec_extension();
        let temp = TempDirGuard::new("migration6");
        let db_path = temp.0.join("dace.db");

        {
            let conn = Connection::open(&db_path).expect("open v5 database");
            conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
            Database::run_migrations_up_to(&conn, 5).expect("apply migrations through v5");
            assert_eq!(Database::schema_version(&conn).unwrap(), 5);

            let now = "2026-12-01T10:00:00Z";
            conn.execute(
                "INSERT INTO records (id, title, content, created_at, updated_at) VALUES ('rec-1', 'Quantum Notes', 'Entanglement', ?1, ?1)",
                params![now],
            ).unwrap();
            conn.execute(
                "INSERT INTO records (id, title, content, created_at, updated_at) VALUES ('rec-2', 'Field Report', 'Observations', ?1, ?1)",
                params![now],
            ).unwrap();
            conn.execute(
                "INSERT INTO tags (id, name, created_at) VALUES ('tag-1', 'Physics', ?1)",
                params![now],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO record_tags (record_id, tag_id) VALUES ('rec-1', 'tag-1')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO record_relationships (id, source_id, target_id, relation_type, description, created_at)
                 VALUES ('rel-1', 'rec-1', 'rec-2', 'supports', 'Evidence', ?1)",
                params![now],
            ).unwrap();
            conn.execute(
                "INSERT INTO attachments (id, file_name, mime_type, file_size, sha256_hash, storage_path, created_at, updated_at)
                 VALUES ('att-1', 'quantum_paper.pdf', 'application/pdf', 4096, 'hash-1', 'ha/hash-1.pdf', ?1, ?1)",
                params![now],
            ).unwrap();
            conn.execute(
                "INSERT INTO attachments (id, file_name, mime_type, file_size, sha256_hash, storage_path, created_at, updated_at)
                 VALUES ('att-2', 'My-Notes__Final.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 2048, 'hash-2', 'ha/hash-2.docx', ?1, ?1)",
                params![now],
            ).unwrap();
            conn.execute(
                "INSERT INTO record_attachments (record_id, attachment_id, created_at) VALUES ('rec-1', 'att-1', ?1)",
                params![now],
            ).unwrap();
            conn.execute(
                "INSERT INTO highlights (id, attachment_id, doc_sha256, page_number, selected_text, anchor_data, highlight_type, color, created_at, updated_at)
                 VALUES ('hl-1', 'att-1', 'hash-1', 3, 'selected passage', '{\"page\":3}', 'important', '#fff', ?1, ?1)",
                params![now],
            ).unwrap();
            conn.execute(
                "INSERT INTO annotations (id, highlight_id, content, created_at, updated_at)
                 VALUES ('ann-1', 'hl-1', 'My annotation', ?1, ?1)",
                params![now],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO highlight_records (highlight_id, record_id, commentary, created_at)
                 VALUES ('hl-1', 'rec-1', 'Commentary', ?1)",
                params![now],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO app_settings (key, value, updated_at) VALUES ('workspace', '{\"readerDefaultMode\":\"research\"}', ?1)",
                params![now],
            ).unwrap();
        }

        // Walk each historical step explicitly: v5 → v6 → v7 → v8.
        {
            let conn = Connection::open(&db_path).expect("open for v6 migration");
            conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
            Database::run_migrations_up_to(&conn, 6).expect("apply migration v6");
            assert_eq!(Database::schema_version(&conn).unwrap(), 6);
        }
        {
            let conn = Connection::open(&db_path).expect("open for v7 migration");
            conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
            Database::run_migrations_up_to(&conn, 7).expect("apply migration v7");
            assert_eq!(Database::schema_version(&conn).unwrap(), 7);
        }
        {
            let conn = Connection::open(&db_path).expect("open for v8 migration");
            conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
            Database::run_migrations_up_to(&conn, 8).expect("apply migration v8");
            assert_eq!(Database::schema_version(&conn).unwrap(), 8);
        }

        let db = Database::init(&db_path).expect("migrate to latest");
        {
            let conn = db.conn.lock().unwrap();
            assert_eq!(Database::schema_version(&conn).unwrap(), SCHEMA_VERSION);
            assert_eq!(SCHEMA_VERSION, 15);

            // Original rows survive unchanged.
            let record_title: String = conn
                .query_row("SELECT title FROM records WHERE id='rec-1'", [], |r| {
                    r.get(0)
                })
                .unwrap();
            assert_eq!(record_title, "Quantum Notes");
            let tags: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM record_tags WHERE record_id='rec-1' AND tag_id='tag-1'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(tags, 1);
            let rels: i64 = conn
                .query_row("SELECT COUNT(*) FROM record_relationships WHERE id='rel-1' AND description='Evidence'", [], |r| r.get(0))
                .unwrap();
            assert_eq!(rels, 1);
            let links: i64 = conn
                .query_row("SELECT COUNT(*) FROM record_attachments WHERE record_id='rec-1' AND attachment_id='att-1'", [], |r| r.get(0))
                .unwrap();
            assert_eq!(links, 1);
            let highlight_text: String = conn
                .query_row("SELECT selected_text FROM highlights WHERE id='hl-1' AND attachment_id='att-1'", [], |r| r.get(0))
                .unwrap();
            assert_eq!(highlight_text, "selected passage");
            let annotation: String = conn
                .query_row(
                    "SELECT content FROM annotations WHERE id='ann-1' AND highlight_id='hl-1'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(annotation, "My annotation");
            let excerpt_link: i64 = conn
                .query_row("SELECT COUNT(*) FROM highlight_records WHERE highlight_id='hl-1' AND record_id='rec-1'", [], |r| r.get(0))
                .unwrap();
            assert_eq!(excerpt_link, 1);
            let app_setting: String = conn
                .query_row(
                    "SELECT value FROM app_settings WHERE key='workspace'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(app_setting, "{\"readerDefaultMode\":\"research\"}");

            // Existing attachments receive readable titles and no invented author.
            let title_1: String = conn
                .query_row("SELECT title FROM attachments WHERE id='att-1'", [], |r| {
                    r.get(0)
                })
                .unwrap();
            assert_eq!(title_1, "quantum paper");
            let title_2: String = conn
                .query_row("SELECT title FROM attachments WHERE id='att-2'", [], |r| {
                    r.get(0)
                })
                .unwrap();
            assert_eq!(title_2, "My Notes Final");
            let author_1: Option<String> = conn
                .query_row("SELECT author FROM attachments WHERE id='att-1'", [], |r| {
                    r.get(0)
                })
                .unwrap();
            assert_eq!(author_1, None);

            // New reading_state schema is usable.
            let mut stmt = conn.prepare("PRAGMA table_info(reading_state)").unwrap();
            let columns: Vec<String> = stmt
                .query_map([], |row| row.get::<_, String>(1))
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap();
            assert_eq!(
                columns,
                vec![
                    "attachment_id",
                    "page",
                    "zoom",
                    "fit_width",
                    "scroll_top",
                    "layout",
                    "updated_at",
                    "continuous_scroll"
                ]
            );

            // Migration 7 library columns exist with safe defaults.
            let status_1: String = conn
                .query_row("SELECT status FROM attachments WHERE id='att-1'", [], |r| {
                    r.get(0)
                })
                .unwrap();
            assert_eq!(status_1, "to_read");
            let page_count_1: Option<i64> = conn
                .query_row(
                    "SELECT page_count FROM attachments WHERE id='att-1'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(page_count_1, None);
            let last_opened_1: Option<String> = conn
                .query_row(
                    "SELECT last_opened_at FROM attachments WHERE id='att-1'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(last_opened_1, None);
            conn.execute(
                "INSERT INTO reading_state (attachment_id, page, zoom, fit_width, scroll_top, layout, updated_at)
                 VALUES ('att-1', 12, 1.5, 0, 320.5, 'research', '2026-12-02T00:00:00Z')",
                [],
            ).unwrap();
            // A title edit must not be overwritten by rerunning migrations.
            conn.execute(
                "UPDATE attachments SET title='User Edited Title' WHERE id='att-1'",
                [],
            )
            .unwrap();
        }
        drop(db);

        let reopened = Database::init(&db_path).expect("reopen already migrated database");
        {
            let conn = reopened.conn.lock().unwrap();
            assert_eq!(Database::schema_version(&conn).unwrap(), SCHEMA_VERSION);
            // Rerunning the whole migration chain must be a no-op.
            Database::run_migrations_up_to(&conn, SCHEMA_VERSION)
                .expect("rerun migrations on an up-to-date database");
            let title: String = conn
                .query_row("SELECT title FROM attachments WHERE id='att-1'", [], |r| {
                    r.get(0)
                })
                .unwrap();
            assert_eq!(title, "User Edited Title");
            let state: (i64, f64, i64, f64, String) = conn
                .query_row(
                    "SELECT page, zoom, fit_width, scroll_top, layout FROM reading_state WHERE attachment_id='att-1'",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                )
                .unwrap();
            assert_eq!(state, (12, 1.5, 0, 320.5, "research".to_string()));
            let migrations: i64 = conn
                .query_row("SELECT COUNT(*) FROM schema_migrations", [], |r| r.get(0))
                .unwrap();
            assert_eq!(migrations, SCHEMA_VERSION);
        }
    }

    #[test]
    fn migration_7_backfills_library_status_from_reading_state() {
        let temp = TempDirGuard::new("migration7");
        let db_path = temp.0.join("dace.db");
        {
            let conn = Connection::open(&db_path).expect("open database");
            conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
            Database::run_migrations_up_to(&conn, 6).expect("apply migrations through v6");
            let now = "2026-12-01T10:00:00Z";
            conn.execute(
                "INSERT INTO attachments (id, file_name, title, author, mime_type, file_size, sha256_hash, storage_path, created_at, updated_at)
                 VALUES ('att-read', 'book.pdf', 'book', NULL, 'application/pdf', 10, 'h1', 'h1/book.pdf', ?1, ?1)",
                params![now],
            ).unwrap();
            conn.execute(
                "INSERT INTO attachments (id, file_name, title, author, mime_type, file_size, sha256_hash, storage_path, created_at, updated_at)
                 VALUES ('att-new', 'new.pdf', 'new', NULL, 'application/pdf', 10, 'h2', 'h2/new.pdf', ?1, ?1)",
                params![now],
            ).unwrap();
            conn.execute(
                "INSERT INTO reading_state (attachment_id, page, zoom, fit_width, scroll_top, layout, updated_at)
                 VALUES ('att-read', 4, 1.0, 1, 0.0, 'reading', '2026-12-03T09:00:00Z')",
                [],
            ).unwrap();
        }

        let db = Database::init(&db_path).expect("migrate to v7");
        let conn = db.conn.lock().unwrap();
        assert_eq!(Database::schema_version(&conn).unwrap(), SCHEMA_VERSION);
        let (status, last_opened): (String, Option<String>) = conn
            .query_row(
                "SELECT status, last_opened_at FROM attachments WHERE id='att-read'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(status, "reading");
        assert_eq!(last_opened.as_deref(), Some("2026-12-03T09:00:00Z"));

        let (status_new, last_opened_new): (String, Option<String>) = conn
            .query_row(
                "SELECT status, last_opened_at FROM attachments WHERE id='att-new'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(status_new, "to_read");
        assert_eq!(last_opened_new, None);
    }

    #[test]
    fn migration_8_adds_collection_tables_without_touching_existing_rows() {
        let temp = TempDirGuard::new("migration8");
        let db_path = temp.0.join("dace.db");
        let now = "2026-12-01T10:00:00Z";
        {
            let conn = Connection::open(&db_path).expect("open database");
            conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
            Database::run_migrations_up_to(&conn, 7).expect("apply migrations through v7");
            conn.execute(
                "INSERT INTO attachments (id, file_name, title, author, mime_type, file_size, sha256_hash, storage_path, created_at, updated_at)
                 VALUES ('att-1', 'novel.pdf', 'novel', NULL, 'application/pdf', 10, 'h1', 'h1/novel.pdf', ?1, ?1)",
                params![now],
            ).unwrap();
        }

        {
            let conn = Connection::open(&db_path).expect("open for v8 migration");
            conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
            Database::run_migrations_up_to(&conn, 8).expect("apply migration v8");
            assert_eq!(Database::schema_version(&conn).unwrap(), 8);

            let collection_columns: Vec<String> = {
                let mut stmt = conn.prepare("PRAGMA table_info(collections)").unwrap();
                stmt.query_map([], |row| row.get::<_, String>(1))
                    .unwrap()
                    .collect::<Result<Vec<_>, _>>()
                    .unwrap()
            };
            assert_eq!(
                collection_columns,
                vec!["id", "name", "parent_id", "sort_order", "created_at"]
            );
            let item_columns: Vec<String> = {
                let mut stmt = conn.prepare("PRAGMA table_info(collection_items)").unwrap();
                stmt.query_map([], |row| row.get::<_, String>(1))
                    .unwrap()
                    .collect::<Result<Vec<_>, _>>()
                    .unwrap()
            };
            assert_eq!(
                item_columns,
                vec!["collection_id", "item_type", "item_id", "created_at"]
            );

            conn.execute(
                "INSERT INTO collections (id, name, parent_id, sort_order, created_at)
                 VALUES ('c1', 'Novels', NULL, 0, ?1)",
                params![now],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO collection_items (collection_id, item_type, item_id, created_at)
                 VALUES ('c1', 'source', 'att-1', ?1)",
                params![now],
            )
            .unwrap();
            // Duplicate membership is rejected by the composite primary key.
            assert!(
                conn.execute(
                    "INSERT INTO collection_items (collection_id, item_type, item_id, created_at)
                 VALUES ('c1', 'source', 'att-1', ?1)",
                    params![now],
                )
                .is_err()
            );
        }

        let db = Database::init(&db_path).expect("reopen migrated database");
        {
            let conn = db.conn.lock().unwrap();
            Database::run_migrations_up_to(&conn, 8).expect("rerun v8 migration");
            assert_eq!(Database::schema_version(&conn).unwrap(), 15);
            let migrations: i64 = conn
                .query_row("SELECT COUNT(*) FROM schema_migrations", [], |r| r.get(0))
                .unwrap();
            assert_eq!(migrations, 15);
            let members: i64 = conn
                .query_row("SELECT COUNT(*) FROM collection_items", [], |r| r.get(0))
                .unwrap();
            assert_eq!(members, 1);
            let title: String = conn
                .query_row("SELECT title FROM attachments WHERE id='att-1'", [], |r| {
                    r.get(0)
                })
                .unwrap();
            assert_eq!(title, "novel");
        }
    }

    #[test]
    fn migration_13_preserves_v5_rows_and_adds_aliases_and_suggestions() {
        Database::register_vec_extension();
        let temp = TempDirGuard::new("migration13");
        let path = temp.0.join("dace.db");
        let now = "2026-12-01T10:00:00Z";
        {
            let conn = Connection::open(&path).expect("open v5 database");
            conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
            Database::run_migrations_up_to(&conn, 5).expect("create v5 schema");
            conn.execute(
                "INSERT INTO records VALUES ('note-1','Research note','Body',?1,?1)",
                params![now],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO records VALUES ('note-2','Second note','More body',?1,?1)",
                params![now],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO tags VALUES ('tag-exam','exam',?1)",
                params![now],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO tags VALUES ('tag-reader','reader-note:doc-1',?1)",
                params![now],
            )
            .unwrap();
            conn.execute("INSERT INTO record_tags VALUES ('note-1','tag-exam')", [])
                .unwrap();
            conn.execute("INSERT INTO record_tags VALUES ('note-1','tag-reader')", [])
                .unwrap();
            conn.execute("INSERT INTO record_relationships (id,source_id,target_id,relation_type,description,created_at) VALUES ('link-1','note-1','note-2','related','kept',?1)", params![now]).unwrap();
            conn.execute("INSERT INTO attachments (id,file_name,mime_type,file_size,sha256_hash,storage_path,created_at,updated_at) VALUES ('doc-1','exam.pdf','application/pdf',5,'hash','ha/hash.pdf',?1,?1)", params![now]).unwrap();
            conn.execute(
                "INSERT INTO record_attachments VALUES ('note-1','doc-1',?1)",
                params![now],
            )
            .unwrap();
            conn.execute("INSERT INTO highlights (id,attachment_id,doc_sha256,page_number,selected_text,anchor_data,highlight_type,color,created_at,updated_at) VALUES ('hl-1','doc-1','hash',1,'quoted','{}','important',NULL,?1,?1)", params![now]).unwrap();
            conn.execute(
                "INSERT INTO annotations VALUES ('comment-1','hl-1','Comment',?1,?1)",
                params![now],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO highlight_records VALUES ('hl-1','note-1','commentary',?1)",
                params![now],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO app_settings VALUES ('theme','dark',?1)",
                params![now],
            )
            .unwrap();
        }
        for version in 6..=8 {
            let conn = Connection::open(&path).expect("open intermediate database");
            conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
            Database::run_migrations_up_to(&conn, version).expect("apply historical migration");
            assert_eq!(Database::schema_version(&conn).unwrap(), version);
            if version == 8 {
                conn.execute(
                    "INSERT INTO collections VALUES ('group-1','Course',NULL,0,?1)",
                    params![now],
                )
                .unwrap();
                conn.execute(
                    "INSERT INTO collection_items VALUES ('group-1','source','doc-1',?1)",
                    params![now],
                )
                .unwrap();
                conn.execute(
                    "INSERT INTO collection_items VALUES ('group-1','note','note-1',?1)",
                    params![now],
                )
                .unwrap();
            }
        }
        {
            let conn = Connection::open(&path).expect("open for v9");
            conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
            Database::run_migrations_up_to(&conn, 9).expect("apply migration 9");
            assert_eq!(Database::schema_version(&conn).unwrap(), 9);
            let columns: Vec<String> = {
                let mut stmt = conn.prepare("PRAGMA table_info(attachment_tags)").unwrap();
                stmt.query_map([], |r| r.get(1))
                    .unwrap()
                    .collect::<Result<_, _>>()
                    .unwrap()
            };
            assert_eq!(columns, vec!["attachment_id", "tag_id", "created_at"]);
            conn.execute(
                "INSERT INTO attachment_tags VALUES ('doc-1','tag-exam',?1)",
                params![now],
            )
            .unwrap();
            assert!(
                conn.execute(
                    "INSERT INTO attachment_tags VALUES ('doc-1','tag-exam',?1)",
                    params![now]
                )
                .is_err()
            );
            assert_eq!(
                conn.query_row("SELECT title FROM records WHERE id='note-1'", [], |r| {
                    r.get::<_, String>(0)
                })
                .unwrap(),
                "Research note"
            );
            assert_eq!(
                conn.query_row("SELECT content FROM records WHERE id='note-1'", [], |r| {
                    r.get::<_, String>(0)
                })
                .unwrap(),
                "Body"
            );
            assert_eq!(
                conn.query_row("SELECT COUNT(*) FROM records", [], |r| r.get::<_, i64>(0))
                    .unwrap(),
                2
            );
            assert_eq!(
                conn.query_row("SELECT COUNT(*) FROM tags", [], |r| r.get::<_, i64>(0))
                    .unwrap(),
                2
            );
            assert_eq!(
                conn.query_row("SELECT COUNT(*) FROM record_tags", [], |r| r
                    .get::<_, i64>(0))
                    .unwrap(),
                2
            );
            assert_eq!(
                conn.query_row(
                    "SELECT COUNT(*) FROM attachment_tags WHERE attachment_id='doc-1' AND tag_id='tag-exam'",
                    [],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
                1
            );
            assert_eq!(
                conn.query_row(
                    "SELECT description FROM record_relationships WHERE id='link-1'",
                    [],
                    |r| r.get::<_, String>(0)
                )
                .unwrap(),
                "kept"
            );
            assert_eq!(
                conn.query_row("SELECT COUNT(*) FROM record_relationships", [], |r| r
                    .get::<_, i64>(0))
                    .unwrap(),
                1
            );
            assert_eq!(
                conn.query_row(
                    "SELECT file_name FROM attachments WHERE id='doc-1'",
                    [],
                    |r| r.get::<_, String>(0)
                )
                .unwrap(),
                "exam.pdf"
            );
            assert_eq!(
                conn.query_row("SELECT COUNT(*) FROM record_attachments", [], |r| r
                    .get::<_, i64>(0))
                    .unwrap(),
                1
            );
            assert_eq!(
                conn.query_row(
                    "SELECT selected_text FROM highlights WHERE id='hl-1'",
                    [],
                    |r| r.get::<_, String>(0)
                )
                .unwrap(),
                "quoted"
            );
            assert_eq!(
                conn.query_row("SELECT COUNT(*) FROM highlights", [], |r| r
                    .get::<_, i64>(0))
                    .unwrap(),
                1
            );
            assert_eq!(
                conn.query_row(
                    "SELECT content FROM annotations WHERE id='comment-1'",
                    [],
                    |r| r.get::<_, String>(0)
                )
                .unwrap(),
                "Comment"
            );
            assert_eq!(
                conn.query_row(
                    "SELECT commentary FROM highlight_records WHERE highlight_id='hl-1'",
                    [],
                    |r| r.get::<_, String>(0)
                )
                .unwrap(),
                "commentary"
            );
            assert_eq!(
                conn.query_row(
                    "SELECT value FROM app_settings WHERE key='theme'",
                    [],
                    |r| r.get::<_, String>(0)
                )
                .unwrap(),
                "dark"
            );
            assert_eq!(
                conn.query_row("SELECT COUNT(*) FROM collection_items", [], |r| r
                    .get::<_, i64>(0))
                    .unwrap(),
                2
            );
            assert_eq!(conn.query_row("SELECT COUNT(*) FROM collection_items WHERE item_type='note' AND item_id='note-1'", [], |r| r.get::<_, i64>(0)).unwrap(), 1);
            Database::run_migrations_up_to(&conn, 9).expect("rerun migration 9");
            assert_eq!(
                conn.query_row("SELECT COUNT(*) FROM attachment_tags", [], |r| r
                    .get::<_, i64>(0))
                    .unwrap(),
                1
            );
            Database::run_migrations_up_to(&conn, 11).expect("apply migration 11");
            assert_eq!(Database::schema_version(&conn).unwrap(), 11);
            let document_text_table: (String, String) = conn
                .query_row(
                    "SELECT type, sql FROM sqlite_master WHERE name='document_text'",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .unwrap();
            assert_eq!(document_text_table.0, "table");
            assert!(
                document_text_table.1.to_lowercase().contains("fts5")
                    || document_text_table
                        .1
                        .to_lowercase()
                        .contains("create table")
            );
            conn.execute(
                "INSERT INTO document_text (attachment_id,page,text) VALUES ('doc-1',87,'rebuildable page text')",
                [],
            ).unwrap();
            conn.execute(
                "INSERT INTO reading_state (attachment_id,page,zoom,fit_width,scroll_top,layout,updated_at)
                 VALUES ('doc-1',87,1.25,0,456.0,'research',?1)",
                params![now],
            )
            .unwrap();
            Database::run_migrations_up_to(&conn, 12).expect("apply migration 12");
            assert_eq!(Database::schema_version(&conn).unwrap(), 12);
            let continuous_scroll: i64 = conn
                .query_row(
                    "SELECT continuous_scroll FROM reading_state WHERE attachment_id='doc-1'",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(
                continuous_scroll, 1,
                "existing readers default to continuous pages"
            );
            Database::run_migrations_up_to(&conn, 13).expect("apply migration 13");
            assert_eq!(Database::schema_version(&conn).unwrap(), 13);
            Database::run_migrations_up_to(&conn, 14).expect("apply migration 14");
            assert_eq!(Database::schema_version(&conn).unwrap(), 14);
            Database::run_migrations_up_to(&conn, 15).expect("apply migration 15");
            assert_eq!(Database::schema_version(&conn).unwrap(), 15);
            conn.execute("INSERT INTO review_items (item_type,item_id,due_at) VALUES ('highlight','hl-1',?1)", params![now]).unwrap();
            Database::run_migrations_up_to(&conn, 15).expect("rerun migrations through 15");
            assert_eq!(
                conn.query_row("SELECT COUNT(*) FROM semantic_chunks", [], |r| r
                    .get::<_, i64>(0))
                    .unwrap(),
                0
            );
            assert_eq!(
                conn.query_row("SELECT COUNT(*) FROM review_items", [], |r| r
                    .get::<_, i64>(0))
                    .unwrap(),
                1
            );
            assert_eq!(
                conn.query_row("SELECT aliases FROM records WHERE id='note-1'", [], |row| {
                    row.get::<_, String>(0)
                })
                .unwrap(),
                "[]"
            );
            conn.execute(
                "INSERT INTO link_suggestions (from_id,to_id,layer,reason,score,state,updated_at)
                 VALUES ('note-1','note-2',1,'mentions Research note',0.95,'dismissed',?1)",
                params![now],
            )
            .unwrap();
            let note_columns: Vec<String> = {
                let mut stmt = conn.prepare("PRAGMA table_info(records)").unwrap();
                stmt.query_map([], |r| r.get(1))
                    .unwrap()
                    .collect::<Result<_, _>>()
                    .unwrap()
            };
            assert!(note_columns.iter().any(|column| column == "kind"));
            assert!(note_columns.iter().any(|column| column == "source_id"));
            let source: (String, Option<String>) = conn
                .query_row(
                    "SELECT kind, source_id FROM records WHERE id='note-1'",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .unwrap();
            assert_eq!(source, ("source_note".into(), Some("doc-1".into())));
            let ordinary: String = conn
                .query_row("SELECT kind FROM records WHERE id='note-2'", [], |r| {
                    r.get(0)
                })
                .unwrap();
            assert_eq!(ordinary, "note");
            assert_eq!(
                conn.query_row(
                    "SELECT COUNT(*) FROM attachment_tags WHERE attachment_id='doc-1' AND tag_id='tag-exam'",
                    [],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
                1
            );
            assert_eq!(
                conn.query_row("SELECT COUNT(*) FROM note_links", [], |r| r
                    .get::<_, i64>(0))
                    .unwrap(),
                0
            );
            assert_eq!(
                conn.query_row(
                    "SELECT COUNT(*) FROM tags WHERE name='reader-note:doc-1'",
                    [],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
                1
            );
            // Migrations 11 to 13 add derived text and suggestion metadata;
            // realistic v5 library rows remain intact after the complete upgrade.
            assert_eq!(
                conn.query_row("SELECT content FROM records WHERE id='note-1'", [], |r| {
                    r.get::<_, String>(0)
                })
                .unwrap(),
                "Body"
            );
            assert_eq!(
                conn.query_row("SELECT COUNT(*) FROM record_tags", [], |r| r
                    .get::<_, i64>(0))
                    .unwrap(),
                2
            );
            assert_eq!(
                conn.query_row(
                    "SELECT description FROM record_relationships WHERE id='link-1'",
                    [],
                    |r| r.get::<_, String>(0)
                )
                .unwrap(),
                "kept"
            );
            assert_eq!(
                conn.query_row(
                    "SELECT file_name FROM attachments WHERE id='doc-1'",
                    [],
                    |r| r.get::<_, String>(0)
                )
                .unwrap(),
                "exam.pdf"
            );
            assert_eq!(conn.query_row("SELECT COUNT(*) FROM record_attachments WHERE record_id='note-1' AND attachment_id='doc-1'", [], |r| r.get::<_, i64>(0)).unwrap(), 1);
            assert_eq!(
                conn.query_row(
                    "SELECT selected_text FROM highlights WHERE id='hl-1'",
                    [],
                    |r| r.get::<_, String>(0)
                )
                .unwrap(),
                "quoted"
            );
            assert_eq!(
                conn.query_row(
                    "SELECT content FROM annotations WHERE id='comment-1'",
                    [],
                    |r| r.get::<_, String>(0)
                )
                .unwrap(),
                "Comment"
            );
            assert_eq!(
                conn.query_row(
                    "SELECT commentary FROM highlight_records WHERE highlight_id='hl-1'",
                    [],
                    |r| r.get::<_, String>(0)
                )
                .unwrap(),
                "commentary"
            );
            assert_eq!(
                conn.query_row(
                    "SELECT value FROM app_settings WHERE key='theme'",
                    [],
                    |r| r.get::<_, String>(0)
                )
                .unwrap(),
                "dark"
            );
            assert_eq!(
                conn.query_row("SELECT COUNT(*) FROM collection_items", [], |r| r
                    .get::<_, i64>(0))
                    .unwrap(),
                2
            );
            Database::run_migrations_up_to(&conn, 14).expect("rerun migration 14");
            assert_eq!(conn.query_row("SELECT text FROM document_text WHERE attachment_id='doc-1' AND CAST(page AS INTEGER)=87", [], |r| r.get::<_, String>(0)).unwrap(), "rebuildable page text");
            assert_eq!(
                conn.query_row("SELECT COUNT(*) FROM schema_migrations", [], |r| r
                    .get::<_, i64>(0))
                    .unwrap(),
                15
            );
            assert_eq!(conn.query_row("SELECT COUNT(*) FROM link_suggestions WHERE from_id='note-1' AND to_id='note-2' AND state='dismissed'", [], |r| r.get::<_, i64>(0)).unwrap(), 1);
            assert_eq!(
                conn.query_row("SELECT COUNT(*) FROM records", [], |r| r.get::<_, i64>(0))
                    .unwrap(),
                2
            );
            assert_eq!(conn.query_row("SELECT COUNT(*) FROM record_relationships WHERE id='link-1' AND description='kept'", [], |r| r.get::<_, i64>(0)).unwrap(), 1);
            assert_eq!(
                conn.query_row(
                    "SELECT COUNT(*) FROM highlights WHERE id='hl-1' AND selected_text='quoted'",
                    [],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
                1
            );
            conn.execute("DELETE FROM attachments WHERE id='doc-1'", [])
                .unwrap();
            assert_eq!(
                conn.query_row("SELECT COUNT(*) FROM attachment_tags", [], |r| r
                    .get::<_, i64>(0))
                    .unwrap(),
                0
            );
            assert_eq!(
                conn.query_row("SELECT source_id FROM records WHERE id='note-1'", [], |r| r
                    .get::<_, Option<String>>(0))
                    .unwrap(),
                None
            );
        }
    }
}
