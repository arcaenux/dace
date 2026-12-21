//! Local-only semantic indexing, search and suggestion support.

use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Instant,
};

use fastembed::{EmbeddingModel, TextEmbedding, TextInitOptions};
use rusqlite::{Connection, params};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager, State};

const MODEL_SHA256: &str = "afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1";
const MODEL_DIR: &str = "semantic-model";
const MAX_RESULTS: usize = 12;

pub struct SemanticState {
    model: Mutex<Option<TextEmbedding>>,
    last_used: Mutex<Option<Instant>>,
    model_dir: PathBuf,
    typing: AtomicBool,
}

impl SemanticState {
    pub fn new(app_data_dir: &Path) -> Self {
        Self {
            model: Mutex::new(None),
            last_used: Mutex::new(None),
            model_dir: app_data_dir.join(MODEL_DIR),
            typing: AtomicBool::new(false),
        }
    }

    fn load_model(
        &self,
        allow_download: bool,
    ) -> Result<std::sync::MutexGuard<'_, Option<TextEmbedding>>, String> {
        if std::env::var_os("HF_HOME").is_some() || std::env::var_os("HF_ENDPOINT").is_some() {
            return Err("Unset HF_HOME and HF_ENDPOINT to keep the model download in Dace's app data folder and use its verified source.".into());
        }
        let mut guard = self.model.lock().map_err(|e| e.to_string())?;
        if guard.is_none() {
            if !allow_download
                && (find_model_file(&self.model_dir).is_none()
                    || find_named_file(&self.model_dir, "tokenizer.json").is_none())
            {
                return Err(
                    "Turn on Related by meaning and download the local model first.".into(),
                );
            }
            fs::create_dir_all(&self.model_dir)
                .map_err(|e| format!("Could not prepare local model folder: {e}"))?;
            let options = TextInitOptions::new(EmbeddingModel::AllMiniLML6V2Q)
                .with_cache_dir(self.model_dir.clone())
                .with_max_length(256)
                .with_intra_threads(2)
                .with_show_download_progress(true);
            *guard = Some(
                TextEmbedding::try_new(options)
                    .map_err(|e| format!("Could not load the local meaning model: {e}"))?,
            );
            let model_file = find_model_file(&self.model_dir).ok_or_else(|| {
                "The downloaded model file could not be found for verification.".to_string()
            })?;
            let digest = sha256_file(&model_file)?;
            if digest != MODEL_SHA256 {
                *guard = None;
                let _ = fs::remove_dir_all(&self.model_dir);
                return Err("The downloaded model did not match its published SHA-256. The incomplete model was removed; try again later.".into());
            }
        }
        *self.last_used.lock().map_err(|e| e.to_string())? = Some(Instant::now());
        Ok(guard)
    }

    pub fn unload_if_idle(&self) {
        let idle = self
            .last_used
            .lock()
            .ok()
            .and_then(|last| *last)
            .is_some_and(|last| last.elapsed() >= std::time::Duration::from_secs(300));
        if idle {
            if let Ok(mut model) = self.model.lock() {
                *model = None;
            }
            if let Ok(mut last) = self.last_used.lock() {
                *last = None;
            }
        }
    }
}

fn find_model_file(root: &Path) -> Option<PathBuf> {
    let entries = fs::read_dir(root).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path
            .file_name()
            .is_some_and(|name| name == "model_quantized.onnx")
            && path.is_file()
        {
            return Some(path);
        }
        if entry.file_type().ok()?.is_dir()
            && let Some(found) = find_model_file(&path)
        {
            return Some(found);
        }
    }
    None
}

fn find_named_file(root: &Path, name: &str) -> Option<PathBuf> {
    for entry in fs::read_dir(root).ok()?.flatten() {
        let path = entry.path();
        if path.file_name().is_some_and(|found| found == name) && path.is_file() {
            return Some(path);
        }
        if entry.file_type().ok()?.is_dir()
            && let Some(found) = find_named_file(&path, name)
        {
            return Some(found);
        }
    }
    None
}

fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file =
        fs::File::open(path).map_err(|e| format!("Could not verify the downloaded model: {e}"))?;
    let mut hash = Sha256::new();
    let mut buffer = [0; 64 * 1024];
    loop {
        let count = file
            .read(&mut buffer)
            .map_err(|e| format!("Could not verify the downloaded model: {e}"))?;
        if count == 0 {
            break;
        }
        hash.update(&buffer[..count]);
    }
    Ok(hex_digest(hash.finalize().as_slice()))
}

fn hex_digest(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn float_bytes(vector: &[f32]) -> Vec<u8> {
    vector
        .iter()
        .flat_map(|value| value.to_le_bytes())
        .collect()
}

fn bounded_paragraphs(model: &TextEmbedding, content: &str) -> Result<Vec<String>, String> {
    let mut output = Vec::new();
    for paragraph in content
        .split("\n\n")
        .map(str::trim)
        .filter(|part| !part.is_empty())
    {
        let mut current = String::new();
        for word in paragraph.split_whitespace() {
            let candidate = if current.is_empty() {
                word.to_string()
            } else {
                format!("{current} {word}")
            };
            let encoded = model
                .tokenizer
                .encode(candidate.as_str(), true)
                .map_err(|e| e.to_string())?;
            if encoded.get_ids().len() <= 256 {
                current = candidate;
            } else {
                if !current.is_empty() {
                    output.push(std::mem::take(&mut current));
                }
                let single = model
                    .tokenizer
                    .encode(word, true)
                    .map_err(|e| e.to_string())?;
                if single.get_ids().len() <= 256 {
                    current = word.to_string();
                } else {
                    let mut piece = String::new();
                    for character in word.chars() {
                        let next = format!("{piece}{character}");
                        if model
                            .tokenizer
                            .encode(next.as_str(), true)
                            .map_err(|e| e.to_string())?
                            .get_ids()
                            .len()
                            > 256
                            && !piece.is_empty()
                        {
                            output.push(std::mem::take(&mut piece));
                        }
                        piece.push(character);
                    }
                    current = piece;
                }
            }
        }
        if !current.is_empty() {
            output.push(current);
        }
    }
    Ok(output)
}

fn item_vectors(
    model: &mut TextEmbedding,
    content: &str,
) -> Result<(String, Vec<Vec<f32>>), String> {
    let chunks = bounded_paragraphs(model, content)?;
    let joined_hash = hex_digest(Sha256::digest(content.as_bytes()).as_slice());
    let vectors = if chunks.is_empty() {
        Vec::new()
    } else {
        model
            .embed(
                chunks.iter().map(String::as_str).collect::<Vec<_>>(),
                Some(8),
            )
            .map_err(|e| format!("Could not embed local text: {e}"))?
    };
    Ok((joined_hash, vectors))
}

fn needs_reindex(
    conn: &Connection,
    item_type: &str,
    item_id: &str,
    hash: &str,
) -> Result<bool, String> {
    let current: Option<String> = conn.query_row(
        "SELECT content_hash FROM semantic_chunks WHERE item_type=?1 AND item_id=?2 AND chunk_index=0",
        params![item_type, item_id], |row| row.get(0),
    ).ok();
    Ok(current.as_deref() != Some(hash))
}

fn save_vectors(
    conn: &Connection,
    item_type: &str,
    item_id: &str,
    joined_hash: &str,
    vectors: &[Vec<f32>],
) -> Result<(), String> {
    let old_ids = {
        let mut stmt = conn
            .prepare("SELECT id FROM semantic_chunks WHERE item_type=?1 AND item_id=?2")
            .map_err(|e| e.to_string())?;
        stmt.query_map(params![item_type, item_id], |row| row.get::<_, i64>(0))
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?
    };
    for id in old_ids {
        conn.execute("DELETE FROM semantic_vectors WHERE rowid=?1", [id])
            .map_err(|e| e.to_string())?;
    }
    conn.execute(
        "DELETE FROM semantic_chunks WHERE item_type=?1 AND item_id=?2",
        params![item_type, item_id],
    )
    .map_err(|e| e.to_string())?;
    for (index, vector) in vectors.iter().enumerate() {
        let chunk_hash = if index == 0 { joined_hash } else { "chunk" };
        conn.execute("INSERT INTO semantic_chunks(item_type,item_id,chunk_index,content_hash) VALUES (?1,?2,?3,?4)", params![item_type,item_id,index as i64,chunk_hash]).map_err(|e| e.to_string())?;
        let row_id = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO semantic_vectors(rowid,embedding) VALUES (?1,?2)",
            params![row_id, float_bytes(vector)],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn schedule_item(app: AppHandle, item_type: &'static str, item_id: String, content: String) {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<std::sync::Arc<SemanticState>>();
        while state.typing.load(Ordering::Relaxed) {
            std::thread::sleep(std::time::Duration::from_millis(250));
        }
        let Ok(mut model) = state.load_model(false) else {
            return;
        };
        let Some(model) = model.as_mut() else {
            return;
        };
        let db = app.state::<crate::db::Database>();
        let hash = hex_digest(Sha256::digest(content.as_bytes()).as_slice());
        let needs_index = match db.conn.lock() {
            Ok(conn) => needs_reindex(&conn, item_type, &item_id, &hash).unwrap_or(false),
            Err(_) => false,
        };
        if !needs_index {
            return;
        }
        let Ok((hash, vectors)) = item_vectors(model, &content) else {
            return;
        };
        let Ok(conn) = db.conn.lock() else {
            return;
        };
        if save_vectors(&conn, item_type, &item_id, &hash, &vectors).is_ok() && item_type == "note"
        {
            let _ = refresh_semantic_suggestions(&conn, &item_id);
        }
    });
}

pub fn remove_item_index(conn: &Connection, item_type: &str, item_id: &str) -> Result<(), String> {
    let ids = {
        let mut stmt = conn
            .prepare("SELECT id FROM semantic_chunks WHERE item_type=?1 AND item_id=?2")
            .map_err(|e| e.to_string())?;
        stmt.query_map(params![item_type, item_id], |row| row.get::<_, i64>(0))
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?
    };
    for id in ids {
        conn.execute("DELETE FROM semantic_vectors WHERE rowid=?1", [id])
            .map_err(|e| e.to_string())?;
    }
    conn.execute(
        "DELETE FROM semantic_chunks WHERE item_type=?1 AND item_id=?2",
        params![item_type, item_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn schedule_highlight(app: AppHandle, highlight_id: String) {
    let text = {
        let db = app.state::<crate::db::Database>();
        db.conn.lock().ok().and_then(|conn| conn.query_row(
            "SELECT h.selected_text,COALESCE(a.content,''),COALESCE((SELECT group_concat(hr.commentary,' ') FROM highlight_records hr WHERE hr.highlight_id=h.id AND hr.commentary IS NOT NULL),'') FROM highlights h LEFT JOIN annotations a ON a.highlight_id=h.id WHERE h.id=?1",
            [&highlight_id], |row| Ok(format!("{}\n{}\n{}",row.get::<_,String>(0)?,row.get::<_,String>(1)?,row.get::<_,String>(2)?)),
        ).ok())
    };
    if let Some(text) = text {
        schedule_item(app, "highlight", highlight_id, text);
    }
}

fn load_index_items(conn: &Connection) -> Result<Vec<(String, String, String)>, String> {
    let mut items = Vec::new();
    {
        let mut stmt = conn
            .prepare("SELECT id,content FROM records")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    "note".to_string(),
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        items.extend(
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?,
        );
    }
    {
        let mut stmt = conn.prepare("SELECT h.id,h.selected_text,COALESCE(a.content,''),COALESCE((SELECT group_concat(hr.commentary,' ') FROM highlight_records hr WHERE hr.highlight_id=h.id AND hr.commentary IS NOT NULL),'') FROM highlights h LEFT JOIN annotations a ON a.highlight_id=h.id")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        for row in rows {
            let (id, selected, annotation, comments) = row.map_err(|e| e.to_string())?;
            items.push((
                "highlight".into(),
                id,
                format!("{selected}\n{annotation}\n{comments}"),
            ));
        }
    }
    Ok(items)
}

fn refresh_semantic_suggestions(conn: &Connection, note_id: &str) -> Result<(), String> {
    conn.execute("DELETE FROM semantic_link_suggestions WHERE (from_id=?1 OR to_id=?1) AND state='suggested'", [note_id]).map_err(|e| e.to_string())?;
    let vectors = {
        let mut stmt = conn.prepare("SELECT sv.embedding FROM semantic_vectors sv JOIN semantic_chunks sc ON sc.id=sv.rowid WHERE sc.item_type='note' AND sc.item_id=?1")
            .map_err(|e| e.to_string())?;
        stmt.query_map([note_id], |row| row.get::<_, Vec<u8>>(0))
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?
    };
    let now = chrono::Utc::now().to_rfc3339();
    for vector in vectors {
        let mut stmt = conn.prepare("SELECT sc.item_id,sv.distance FROM semantic_vectors sv JOIN semantic_chunks sc ON sc.id=sv.rowid WHERE sv.embedding MATCH ?1 AND sc.item_type='note' AND sc.item_id!=?2 ORDER BY sv.distance LIMIT 8")
            .map_err(|e| e.to_string())?;
        let found = stmt
            .query_map(params![vector, note_id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, f64>(1)?))
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        for (target, distance) in found {
            let linked: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM note_links WHERE (from_id=?1 AND to_id=?2) OR (from_id=?2 AND to_id=?1) UNION ALL SELECT 1 FROM record_relationships WHERE (source_id=?1 AND target_id=?2) OR (source_id=?2 AND target_id=?1))",params![note_id,target],|row| row.get(0)).map_err(|e| e.to_string())?;
            if linked {
                continue;
            }
            let existing_suggestion: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM link_suggestions WHERE (from_id=?1 AND to_id=?2) OR (from_id=?2 AND to_id=?1))",
                    params![note_id,target],
                    |row| row.get(0),
                )
                .map_err(|e| e.to_string())?;
            if existing_suggestion {
                continue;
            }
            let score = (1.0 - distance).clamp(0.0, 1.0);
            let (from, to): (&str, &str) = if note_id < target.as_str() {
                (note_id, target.as_str())
            } else {
                (target.as_str(), note_id)
            };
            conn.execute("INSERT INTO semantic_link_suggestions(from_id,to_id,score,state,updated_at) VALUES (?1,?2,?3,'suggested',?4) ON CONFLICT(from_id,to_id) DO UPDATE SET score=MAX(score,excluded.score),updated_at=excluded.updated_at WHERE state='suggested'",params![from,to,score,now]).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

async fn rebuild_all(app: AppHandle, state: std::sync::Arc<SemanticState>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut model_guard = state.load_model(false)?;
        let model = model_guard
            .as_mut()
            .ok_or_else(|| "The local model is not loaded.".to_string())?;
        let db = app.state::<crate::db::Database>();
        let items = {
            let conn = db.conn.lock().map_err(|e| e.to_string())?;
            load_index_items(&conn)?
        };
        for batch in items.chunks(8) {
            while state.typing.load(Ordering::Relaxed) {
                std::thread::sleep(std::time::Duration::from_millis(250));
            }
            for (kind, id, content) in batch {
                let hash = hex_digest(Sha256::digest(content.as_bytes()).as_slice());
                let needs_index = {
                    let conn = db.conn.lock().map_err(|e| e.to_string())?;
                    needs_reindex(&conn, kind, id, &hash)?
                };
                if !needs_index {
                    continue;
                }
                let (hash, vectors) = item_vectors(model, content)?;
                let conn = db.conn.lock().map_err(|e| e.to_string())?;
                save_vectors(&conn, kind, id, &hash, &vectors)?;
                if kind == "note" {
                    refresh_semantic_suggestions(&conn, id)?;
                }
            }
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn download_semantic_model(
    app: AppHandle,
    state: State<'_, std::sync::Arc<SemanticState>>,
) -> Result<(), String> {
    let state = state.inner().clone();
    app.emit(
        "dace:semantic-progress",
        "Downloading and verifying the local meaning model (~23 MB)…",
    )
    .map_err(|e| e.to_string())?;
    let download_state = state.clone();
    let downloaded =
        tauri::async_runtime::spawn_blocking(move || download_state.load_model(true).map(|_| ()))
            .await
            .map_err(|e| e.to_string())?;
    if let Err(error) = downloaded {
        if let Ok(mut model) = state.model.lock() {
            *model = None;
        }
        if state.model_dir.exists() {
            let _ = fs::remove_dir_all(&state.model_dir);
        }
        return Err(error);
    }
    app.emit("dace:semantic-progress", "Local meaning model is ready.")
        .map_err(|e| e.to_string())?;
    app.emit(
        "dace:semantic-progress",
        "Indexing notes and highlights in the background…",
    )
    .map_err(|e| e.to_string())?;
    rebuild_all(app.clone(), state.clone()).await?;
    app.emit(
        "dace:semantic-progress",
        "Meaning search and related notes are ready.",
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn rebuild_semantic_index(
    app: AppHandle,
    state: State<'_, std::sync::Arc<SemanticState>>,
) -> Result<(), String> {
    rebuild_all(app, state.inner().clone()).await
}

pub fn start_rebuild(app: AppHandle, state: std::sync::Arc<SemanticState>) {
    tauri::async_runtime::spawn(async move {
        let _ = rebuild_all(app, state).await;
    });
}

#[tauri::command]
pub fn remove_semantic_model(
    state: State<'_, std::sync::Arc<SemanticState>>,
    db: State<'_, crate::db::Database>,
) -> Result<(), String> {
    if let Ok(mut model) = state.model.lock() {
        *model = None;
    }
    let conn = db.conn.lock().map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM semantic_vectors", [])
        .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM semantic_chunks", [])
        .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM semantic_link_suggestions", [])
        .map_err(|e| e.to_string())?;
    drop(conn);
    if state.model_dir.exists() {
        fs::remove_dir_all(&state.model_dir)
            .map_err(|e| format!("Could not remove the local meaning model: {e}"))?;
    }
    Ok(())
}

#[tauri::command]
pub async fn semantic_search(
    app: AppHandle,
    state: State<'_, std::sync::Arc<SemanticState>>,
    query: String,
) -> Result<Vec<crate::search::SearchResult>, String> {
    if query.trim().is_empty() || query.chars().count() > 200 {
        return Err("Search text must contain between 1 and 200 characters.".into());
    }
    let query = query.trim().to_string();
    let state = state.inner().clone();
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut model = state.load_model(false)?;
        let vectors = model.as_mut().unwrap().embed([query.as_str()], Some(1)).map_err(|e| e.to_string())?;
        let bytes = float_bytes(&vectors[0]);
        let db = app.state::<crate::db::Database>();
        let conn = db.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn.prepare("SELECT sc.item_type,sc.item_id,sc.chunk_index,sv.distance FROM semantic_vectors sv JOIN semantic_chunks sc ON sc.id=sv.rowid WHERE sv.embedding MATCH ?1 ORDER BY sv.distance LIMIT ?2").map_err(|e| e.to_string())?;
        let rows = stmt.query_map(params![bytes,MAX_RESULTS as i64], |row| Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?,row.get::<_,i64>(2)?,row.get::<_,f64>(3)?))).map_err(|e| e.to_string())?;
        let mut results = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for row in rows {
            let (kind,id,_chunk,distance) = row.map_err(|e| e.to_string())?;
            if !seen.insert((kind.clone(),id.clone())) { continue; }
            if kind == "note" {
                if let Ok((title,content)) = conn.query_row("SELECT title,content FROM records WHERE id=?1", [&id], |row| Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?))) {
                    results.push(crate::search::SearchResult { id, category:"notes".into(), title, subtitle:"Note · similar meaning".into(), excerpt:content.chars().take(180).collect(), attachment_id:None, page_number:None });
                }
            } else if let Ok((title,attachment,page,content)) = conn.query_row("SELECT COALESCE(NULLIF(a.title,''),a.file_name),h.attachment_id,h.page_number,h.selected_text FROM highlights h JOIN attachments a ON a.id=h.attachment_id WHERE h.id=?1", [&id], |row| Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?,row.get::<_,i32>(2)?,row.get::<_,String>(3)?))) {
                results.push(crate::search::SearchResult { id, category:"highlights".into(), title, subtitle:format!("Page {page} · similar meaning"), excerpt:content.chars().take(180).collect(), attachment_id:Some(attachment), page_number:Some(page) });
            }
            let _score = (1.0 - distance).clamp(0.0,1.0);
        }
        Ok(results)
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn set_semantic_typing(state: State<'_, std::sync::Arc<SemanticState>>, active: bool) {
    state.typing.store(active, Ordering::Relaxed);
}
