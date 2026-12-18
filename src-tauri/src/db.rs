use rusqlite::{Connection, Result, params};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::attachments::models::title_from_file_name;

/// Highest schema migration version this build knows how to open.
pub const SCHEMA_VERSION: i64 = 6;

pub struct Database {
    pub conn: Mutex<Connection>,
    pub has_fts5: bool,
    pub path: Option<PathBuf>,
}

impl Database {
    /// Initializes a database connection at the specified file path,
    /// applies necessary PRAGMAs (WAL mode, foreign keys), and runs migrations.
    pub fn init<P: AsRef<Path>>(path: P) -> Result<Self, String> {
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

        let db = Database::init(&db_path).expect("migrate to v6");
        {
            let conn = db.conn.lock().unwrap();
            assert_eq!(Database::schema_version(&conn).unwrap(), 6);
            assert_eq!(SCHEMA_VERSION, 6);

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
                    "updated_at"
                ]
            );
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
            assert_eq!(Database::schema_version(&conn).unwrap(), 6);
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
            assert_eq!(migrations, 6);
        }
    }
}
