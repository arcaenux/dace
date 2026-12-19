use rusqlite::{Connection, params};
use serde::Serialize;
use tauri::State;

use crate::db::Database;
use crate::knowledge::repository::KnowledgeRepository;

const MAX_SEARCH_RESULTS_PER_GROUP: i64 = 20;
const MARK_START: &str = "\u{1}";
const MARK_END: &str = "\u{2}";

#[derive(Debug, Clone, Serialize)]
pub struct SearchResult {
    pub id: String,
    pub category: String,
    pub title: String,
    pub subtitle: String,
    pub excerpt: String,
    pub attachment_id: Option<String>,
    pub page_number: Option<i32>,
}

fn like_excerpt(text: &str, query: &str) -> String {
    let Some((index, matched)) = text.match_indices(query).next().or_else(|| {
        let lower_text = text.to_lowercase();
        let lower_query = query.to_lowercase();
        lower_text
            .find(&lower_query)
            .map(|i| (i, &text[i..i + query.len()]))
    }) else {
        return text.chars().take(180).collect();
    };
    let start = text[..index]
        .char_indices()
        .rev()
        .nth(70)
        .map(|(i, _)| i)
        .unwrap_or(0);
    let end = text[index + matched.len()..]
        .char_indices()
        .nth(100)
        .map(|(i, _)| index + matched.len() + i)
        .unwrap_or(text.len());
    format!(
        "{}{}{}{}{}{}",
        if start > 0 { "…" } else { "" },
        &text[start..index],
        MARK_START,
        matched,
        MARK_END,
        &text[index + matched.len()..end]
    ) + if end < text.len() { "…" } else { "" }
}

fn fts_query(query: &str) -> String {
    query
        .split_whitespace()
        .filter(|part| !part.is_empty())
        .map(|part| format!("\"{}\"*", part.replace('"', "")))
        .collect::<Vec<_>>()
        .join(" AND ")
}

fn search_documents(conn: &Connection, query: &str) -> Result<Vec<SearchResult>, String> {
    let pattern = format!("%{}%", query);
    let mut stmt = conn
        .prepare(
            "SELECT a.id, a.title, a.file_name, COALESCE(a.author, '')
             FROM attachments a
             WHERE a.title LIKE ?1 COLLATE NOCASE
                OR a.file_name LIKE ?1 COLLATE NOCASE
                OR COALESCE(a.author, '') LIKE ?1 COLLATE NOCASE
                OR EXISTS (
                    SELECT 1 FROM attachment_tags at JOIN tags t ON t.id=at.tag_id
                    WHERE at.attachment_id=a.id AND t.name LIKE ?1 COLLATE NOCASE
                )
                OR EXISTS (
                    SELECT 1 FROM collection_items ci JOIN collections c ON c.id=ci.collection_id
                    WHERE ci.item_type='source' AND ci.item_id=a.id AND c.name LIKE ?1 COLLATE NOCASE
                )
             ORDER BY a.updated_at DESC LIMIT ?2",
        )
        .map_err(|e| format!("Could not prepare document search: {e}"))?;
    let rows = stmt
        .query_map(params![pattern, MAX_SEARCH_RESULTS_PER_GROUP], |row| {
            let id: String = row.get(0)?;
            let title: String = row.get(1)?;
            let file_name: String = row.get(2)?;
            let author: String = row.get(3)?;
            let excerpt = if title.to_lowercase().contains(&query.to_lowercase()) {
                like_excerpt(&title, query)
            } else if author.to_lowercase().contains(&query.to_lowercase()) {
                like_excerpt(&author, query)
            } else {
                like_excerpt(&file_name, query)
            };
            Ok(SearchResult {
                id: id.clone(),
                category: "documents".into(),
                title,
                subtitle: if author.is_empty() { file_name } else { author },
                excerpt,
                attachment_id: Some(id.clone()),
                page_number: None,
            })
        })
        .map_err(|e| format!("Could not run document search: {e}"))?;
    rows.map(|row| row.map_err(|e| format!("Could not read document search result: {e}")))
        .collect()
}

fn search_highlights(conn: &Connection, query: &str) -> Result<Vec<SearchResult>, String> {
    let pattern = format!("%{}%", query);
    let mut stmt = conn
        .prepare(
            "SELECT h.id, h.attachment_id, COALESCE(NULLIF(a.title,''),a.file_name),
                    h.page_number, h.selected_text, COALESCE(an.content,''),
                    COALESCE((SELECT group_concat(hr.commentary, ' ') FROM highlight_records hr
                              WHERE hr.highlight_id=h.id AND hr.commentary IS NOT NULL),'')
             FROM highlights h
             JOIN attachments a ON a.id=h.attachment_id
             LEFT JOIN annotations an ON an.highlight_id=h.id
             WHERE h.selected_text LIKE ?1 COLLATE NOCASE
                OR COALESCE(an.content,'') LIKE ?1 COLLATE NOCASE
                OR EXISTS (SELECT 1 FROM highlight_records hr WHERE hr.highlight_id=h.id
                           AND COALESCE(hr.commentary,'') LIKE ?1 COLLATE NOCASE)
             ORDER BY h.updated_at DESC LIMIT ?2",
        )
        .map_err(|e| format!("Could not prepare highlight search: {e}"))?;
    let rows = stmt
        .query_map(params![pattern, MAX_SEARCH_RESULTS_PER_GROUP], |row| {
            let selected: String = row.get(4)?;
            let annotation: String = row.get(5)?;
            let commentary: String = row.get(6)?;
            let matched = if selected.to_lowercase().contains(&query.to_lowercase()) {
                selected
            } else if annotation.to_lowercase().contains(&query.to_lowercase()) {
                annotation
            } else {
                commentary
            };
            let page: i32 = row.get(3)?;
            Ok(SearchResult {
                id: row.get(0)?,
                category: "highlights".into(),
                title: row.get(2)?,
                subtitle: format!("Page {page}"),
                excerpt: like_excerpt(&matched, query),
                attachment_id: Some(row.get(1)?),
                page_number: Some(page),
            })
        })
        .map_err(|e| format!("Could not run highlight search: {e}"))?;
    rows.map(|row| row.map_err(|e| format!("Could not read highlight search result: {e}")))
        .collect()
}

fn search_document_text(
    conn: &Connection,
    query: &str,
    has_fts5: bool,
) -> Result<Vec<SearchResult>, String> {
    let fts = if has_fts5 {
        conn.prepare(
            "SELECT dt.attachment_id, CAST(dt.page AS TEXT), dt.text
             FROM document_text dt
             WHERE document_text MATCH ?1 AND CAST(dt.page AS INTEGER)>0
             LIMIT ?2",
        )
        .ok()
    } else {
        None
    };
    let mut matches = Vec::new();
    let mut used_fts = false;
    if let Some(mut stmt) = fts {
        let rows = stmt
            .query_map(
                params![fts_query(query), MAX_SEARCH_RESULTS_PER_GROUP],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                    ))
                },
            )
            .ok();
        if let Some(rows) = rows {
            used_fts = true;
            for row in rows {
                let (attachment_id, page, text) =
                    row.map_err(|e| format!("Could not read document text search result: {e}"))?;
                matches.push((attachment_id, page, like_excerpt(&text, query)));
            }
        }
    }

    if !used_fts {
        let pattern = format!("%{}%", query);
        let mut stmt = conn
            .prepare(
                "SELECT attachment_id, CAST(page AS TEXT), text FROM document_text
                 WHERE CAST(page AS INTEGER)>0 AND text LIKE ?1 COLLATE NOCASE
                 LIMIT ?2",
            )
            .map_err(|e| format!("Could not prepare document text search: {e}"))?;
        let rows = stmt
            .query_map(params![pattern, MAX_SEARCH_RESULTS_PER_GROUP], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(|e| format!("Could not run document text search: {e}"))?;
        for row in rows {
            let (attachment_id, page, text) =
                row.map_err(|e| format!("Could not read document text result: {e}"))?;
            matches.push((attachment_id, page, like_excerpt(&text, query)));
        }
    }

    let mut results = Vec::new();
    for (attachment_id, page, excerpt) in matches {
        let doc: Option<(String, String, String)> = conn
            .query_row(
                "SELECT COALESCE(NULLIF(title,''),file_name), file_name, mime_type FROM attachments WHERE id=?1",
                params![attachment_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .ok();
        if let Some((title, file_name, mime_type)) = doc {
            let page_number = page.parse::<i32>().ok();
            let subtitle = if mime_type == "application/pdf"
                || file_name.to_ascii_lowercase().ends_with(".pdf")
            {
                format!("{} · Page {}", file_name, page)
            } else {
                file_name
            };
            results.push(SearchResult {
                id: format!("{attachment_id}:{page}"),
                category: "inside-documents".into(),
                title,
                subtitle,
                excerpt,
                attachment_id: Some(attachment_id),
                page_number,
            });
        }
    }
    Ok(results)
}

pub fn search_everything_in(
    conn: &Connection,
    query: &str,
    has_fts5: bool,
) -> Result<Vec<SearchResult>, String> {
    let query = query.trim();
    if query.is_empty() {
        return Ok(Vec::new());
    }
    if query.chars().count() > 200 {
        return Err("Search text must be 200 characters or fewer.".into());
    }

    let mut results = search_documents(conn, query)?;
    for note in KnowledgeRepository::search_records(conn, query, has_fts5)
        .map_err(|e| format!("Could not search notes: {e}"))?
    {
        let excerpt = like_excerpt(&note.preview, query);
        results.push(SearchResult {
            id: note.id,
            category: "notes".into(),
            title: note.title,
            subtitle: format!(
                "{}{}",
                note.kind,
                if note.tags.is_empty() {
                    String::new()
                } else {
                    format!(" · {}", note.tags.join(", "))
                }
            ),
            excerpt,
            attachment_id: None,
            page_number: None,
        });
    }
    results.extend(search_highlights(conn, query)?);
    results.extend(search_document_text(conn, query, has_fts5)?);
    Ok(results)
}

#[tauri::command]
pub fn search_everything(
    db: State<'_, Database>,
    query: String,
) -> Result<Vec<SearchResult>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Database lock poisoned: {e}"))?;
    search_everything_in(&conn, &query, db.has_fts5)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;
    use rusqlite::params;
    use std::time::Instant;

    #[test]
    fn unified_search_returns_documents_notes_highlights_and_page_text() {
        let db = Database::init_in_memory().unwrap();
        let conn = db.conn.lock().unwrap();
        let now = "2026-01-01T00:00:00Z";
        conn.execute("INSERT INTO attachments (id,file_name,title,mime_type,file_size,sha256_hash,storage_path,created_at,updated_at) VALUES ('doc','textbook.pdf','Textbook','application/pdf',1,'hash','hash.pdf',?1,?1)", params![now]).unwrap();
        conn.execute("INSERT INTO records (id,title,content,created_at,updated_at) VALUES ('note','Quantum note','photon research',?1,?1)", params![now]).unwrap();
        conn.execute("INSERT INTO records_fts (record_id,title,content) VALUES ('note','Quantum note','photon research')", []).unwrap();
        conn.execute("INSERT INTO highlights (id,attachment_id,doc_sha256,page_number,selected_text,anchor_data,highlight_type,color,created_at,updated_at) VALUES ('highlight','doc','hash',87,'photon passage','{}','important',NULL,?1,?1)", params![now]).unwrap();
        conn.execute("INSERT INTO annotations (id,highlight_id,content,created_at,updated_at) VALUES ('comment','highlight','photon comment',?1,?1)", params![now]).unwrap();
        conn.execute("INSERT INTO document_text (attachment_id,page,text) VALUES ('doc',87,'photon only on page eighty seven')", []).unwrap();

        let results = search_everything_in(&conn, "photon", db.has_fts5).unwrap();
        assert!(results.iter().any(|result| result.category == "notes"));
        assert!(results.iter().any(|result| result.category == "highlights"));
        let page_result = results
            .iter()
            .find(|result| result.category == "inside-documents")
            .unwrap();
        assert_eq!(page_result.page_number, Some(87));
        assert!(page_result.excerpt.contains(MARK_START));
    }

    #[test]
    fn search_thousands_of_pages_under_two_hundred_milliseconds() {
        let db = Database::init_in_memory().unwrap();
        let conn = db.conn.lock().unwrap();
        let now = "2026-01-01T00:00:00Z";
        conn.execute("INSERT INTO attachments (id,file_name,title,mime_type,file_size,sha256_hash,storage_path,created_at,updated_at) VALUES ('doc','long-book.pdf','Long Book','application/pdf',1,'hash','hash.pdf',?1,?1)", params![now]).unwrap();
        let tx = conn.unchecked_transaction().unwrap();
        for page in 1..=5000 {
            tx.execute(
                "INSERT INTO document_text (attachment_id,page,text) VALUES ('doc',?1,?2)",
                params![
                    page,
                    if page == 4387 {
                        "rarequartz lives here"
                    } else {
                        "ordinary textbook language"
                    }
                ],
            )
            .unwrap();
        }
        tx.commit().unwrap();

        let started = Instant::now();
        let results = search_everything_in(&conn, "rarequartz", db.has_fts5).unwrap();
        let elapsed = started.elapsed();
        assert!(
            results
                .iter()
                .any(|result| result.page_number == Some(4387))
        );
        assert!(elapsed.as_millis() < 200, "search took {elapsed:?}");
    }
}
