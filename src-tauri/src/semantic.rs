//! Local-only semantic indexing, search and suggestion support.

use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicUsize, Ordering},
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

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SemanticStatus {
    pub active: bool,
    pub paused: bool,
    pub linking_enabled: bool,
    pub model_ready: bool,
    pub phase: String,
    pub message: String,
    pub processed: usize,
    pub total: usize,
}

#[derive(Clone)]
struct StatusDetails {
    phase: String,
    message: String,
    processed: usize,
    total: usize,
}

impl Default for StatusDetails {
    fn default() -> Self {
        Self {
            phase: "idle".to_string(),
            message: String::new(),
            processed: 0,
            total: 0,
        }
    }
}

pub struct SemanticState {
    model: Mutex<Option<TextEmbedding>>,
    last_used: Mutex<Option<Instant>>,
    model_dir: PathBuf,
    typing: AtomicBool,
    paused: AtomicBool,
    linking_enabled: AtomicBool,
    cancel_epoch: AtomicUsize,
    active_jobs: AtomicUsize,
    status: Mutex<StatusDetails>,
}

struct BackgroundJob {
    state: Arc<SemanticState>,
    app: Option<AppHandle>,
    epoch: usize,
    finished: bool,
}

impl BackgroundJob {
    fn start(
        state: Arc<SemanticState>,
        app: Option<AppHandle>,
        phase: &str,
        message: impl Into<String>,
        processed: usize,
        total: usize,
    ) -> Self {
        let epoch = state.cancellation_epoch();
        state.active_jobs.fetch_add(1, Ordering::SeqCst);
        state.update_status(phase, message, processed, total);
        if let Some(app) = &app {
            emit_semantic_status(app, &state);
        }
        Self {
            state,
            app,
            epoch,
            finished: false,
        }
    }

    fn is_cancelled(&self) -> bool {
        self.state.is_cancelled(self.epoch)
    }

    fn progress(
        &self,
        phase: &str,
        message: impl Into<String>,
        processed: usize,
        total: usize,
    ) {
        if self.is_cancelled() {
            return;
        }
        self.state.update_status(phase, message, processed, total);
        if let Some(app) = &self.app {
            emit_semantic_status(app, &self.state);
        }
    }

    fn finish(
        mut self,
        phase: &str,
        message: impl Into<String>,
        processed: usize,
        total: usize,
    ) {
        self.finished = true;
        if !self.is_cancelled() {
            self.state.update_status(phase, message, processed, total);
        } else {
            self.state.update_stopped_status();
        }
        self.state.active_jobs.fetch_sub(1, Ordering::SeqCst);
        if let Some(app) = &self.app {
            emit_semantic_status(app, &self.state);
        }
    }

    fn finish_cancelled(mut self) {
        self.finished = true;
        self.state.update_stopped_status();
        self.state.active_jobs.fetch_sub(1, Ordering::SeqCst);
        if let Some(app) = &self.app {
            emit_semantic_status(app, &self.state);
        }
    }
}

impl Drop for BackgroundJob {
    fn drop(&mut self) {
        if self.finished {
            return;
        }
        let previous = self.state.active_jobs.fetch_sub(1, Ordering::SeqCst);
        if previous <= 1 {
            if self.is_cancelled() {
                self.state.update_stopped_status();
            } else {
                self.state.update_status("idle", "", 0, 0);
            }
        }
        if let Some(app) = &self.app {
            emit_semantic_status(app, &self.state);
        }
    }
}

fn emit_semantic_status(app: &AppHandle, state: &SemanticState) {
    let _ = app.emit("dace:semantic-status", state.status());
}

impl SemanticState {
    pub fn new(app_data_dir: &Path) -> Self {
        Self {
            model: Mutex::new(None),
            last_used: Mutex::new(None),
            model_dir: app_data_dir.join(MODEL_DIR),
            typing: AtomicBool::new(false),
            paused: AtomicBool::new(false),
            linking_enabled: AtomicBool::new(false),
            cancel_epoch: AtomicUsize::new(0),
            active_jobs: AtomicUsize::new(0),
            status: Mutex::new(StatusDetails::default()),
        }
    }

    pub fn status(&self) -> SemanticStatus {
        let details = self
            .status
            .lock()
            .map(|status| status.clone())
            .unwrap_or_default();
        SemanticStatus {
            active: self.active_jobs.load(Ordering::SeqCst) > 0,
            paused: self.paused.load(Ordering::SeqCst),
            linking_enabled: self.linking_enabled.load(Ordering::SeqCst),
            model_ready: self.model_ready(),
            phase: details.phase,
            message: details.message,
            processed: details.processed,
            total: details.total,
        }
    }

    pub fn model_ready(&self) -> bool {
        find_model_file(&self.model_dir).is_some()
            && find_named_file(&self.model_dir, "tokenizer.json").is_some()
    }

    fn update_status(
        &self,
        phase: &str,
        message: impl Into<String>,
        processed: usize,
        total: usize,
    ) {
        if let Ok(mut status) = self.status.lock() {
            *status = StatusDetails {
                phase: phase.to_string(),
                message: message.into(),
                processed,
                total,
            };
        }
    }

    fn update_stopped_status(&self) {
        if self.is_paused() {
            self.update_status(
                "stopped",
                "Background indexing stopped. Existing links and vectors are kept.",
                0,
                0,
            );
        } else if !self.linking_enabled() {
            self.update_status(
                "disabled",
                "Automatic meaning links are off. The downloaded model, vectors, and existing links are kept.",
                0,
                0,
            );
        } else {
            self.update_status("idle", "", 0, 0);
        }
    }

    pub fn is_paused(&self) -> bool {
        self.paused.load(Ordering::SeqCst)
    }

    pub fn linking_enabled(&self) -> bool {
        self.linking_enabled.load(Ordering::SeqCst)
    }

    pub fn can_start_work(&self) -> bool {
        self.linking_enabled() && !self.is_paused()
    }

    fn cancellation_epoch(&self) -> usize {
        self.cancel_epoch.load(Ordering::SeqCst)
    }

    fn is_cancelled(&self, epoch: usize) -> bool {
        self.paused.load(Ordering::SeqCst)
            || !self.linking_enabled.load(Ordering::SeqCst)
            || self.cancel_epoch.load(Ordering::SeqCst) != epoch
    }

    fn unload_model_now(&self) {
        if let Ok(mut model) = self.model.lock() {
            *model = None;
        }
        if let Ok(mut last) = self.last_used.lock() {
            *last = None;
        }
    }

    /// Synchronises automatic semantic linking with the saved preference.
    ///
    /// Turning linking off cancels background work and releases the in-memory
    /// model, but deliberately keeps the downloaded model files, vectors, and
    /// existing suggestions so nothing the user already built is reverted.
    pub fn set_linking_enabled(&self, enabled: bool) {
        let was_enabled = self.linking_enabled.swap(enabled, Ordering::SeqCst);
        if was_enabled == enabled {
            return;
        }
        self.cancel_epoch.fetch_add(1, Ordering::SeqCst);
        if enabled {
            self.paused.store(false, Ordering::SeqCst);
            self.update_status(
                "idle",
                if self.model_ready() {
                    "Ready to index notes and highlights."
                } else {
                    "Download the local meaning model to start linking."
                },
                0,
                0,
            );
        } else {
            self.paused.store(false, Ordering::SeqCst);
            self.unload_model_now();
            self.update_status(
                "disabled",
                "Automatic meaning links are off. The downloaded model, vectors, and existing links are kept.",
                0,
                0,
            );
        }
    }

    /// Temporarily stops background indexing without changing the preference or
    /// deleting anything. Resume clears this flag and starts indexing again.
    pub fn stop_background(&self) {
        self.paused.store(true, Ordering::SeqCst);
        self.cancel_epoch.fetch_add(1, Ordering::SeqCst);
        self.unload_model_now();
        self.update_status(
            "stopped",
            "Background indexing stopped. Existing links and vectors are kept.",
            0,
            0,
        );
    }

    fn resume_background(&self) {
        self.paused.store(false, Ordering::SeqCst);
        self.cancel_epoch.fetch_add(1, Ordering::SeqCst);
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
            // fastembed 5.8 offers no intra-op thread setting, so ONNX uses
            // every core for a single embedding. Indexing still pauses while
            // you type and checks for cancellation between items, so it does
            // not run flat out for long stretches.
            let options = TextInitOptions::new(EmbeddingModel::AllMiniLML6V2Q)
                .with_cache_dir(self.model_dir.clone())
                .with_max_length(256)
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
    mut cancelled: impl FnMut() -> bool,
) -> Result<Option<(String, Vec<Vec<f32>>)>, String> {
    let chunks = bounded_paragraphs(model, content)?;
    let joined_hash = hex_digest(Sha256::digest(content.as_bytes()).as_slice());
    let mut vectors = Vec::with_capacity(chunks.len());
    // AllMiniLML6V2Q is dynamically quantized, so fastembed cannot batch
    // multiple chunks in one session run. Passing `None` would send every
    // chunk of a long note through the model at once, and the attention
    // buffers grow with batch size until ONNX Runtime fails to allocate.
    // Embed one chunk per call so memory stays bounded for any note length.
    for chunk in &chunks {
        if cancelled() {
            return Ok(None);
        }
        let mut embedded = model
            .embed([chunk.as_str()], Some(1))
            .map_err(|e| format!("Could not embed local text: {e}"))?;
        if cancelled() {
            return Ok(None);
        }
        let vector = embedded.pop().ok_or_else(|| {
            "Could not embed local text: the model returned no vector.".to_string()
        })?;
        vectors.push(vector);
    }
    Ok(Some((joined_hash, vectors)))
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
        if !state.can_start_work() {
            return;
        }
        let epoch = state.cancellation_epoch();
        while state.typing.load(Ordering::Relaxed) {
            if state.is_cancelled(epoch) {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(250));
        }
        if state.is_cancelled(epoch) {
            return;
        }
        let Ok(mut model) = state.load_model(false) else {
            return;
        };
        let Some(model) = model.as_mut() else {
            return;
        };
        if state.is_cancelled(epoch) {
            return;
        }
        let db = app.state::<crate::db::Database>();
        let hash = hex_digest(Sha256::digest(content.as_bytes()).as_slice());
        let needs_index = match db.conn.lock() {
            Ok(conn) => needs_reindex(&conn, item_type, &item_id, &hash).unwrap_or(false),
            Err(_) => false,
        };
        if !needs_index {
            return;
        }
        let Ok(Some((hash, vectors))) = item_vectors(model, &content, || state.is_cancelled(epoch))
        else {
            return;
        };
        if state.is_cancelled(epoch) {
            return;
        }
        let Ok(conn) = db.conn.lock() else {
            return;
        };
        let updated_suggestions = save_vectors(&conn, item_type, &item_id, &hash, &vectors).is_ok()
            && item_type == "note"
            && refresh_semantic_suggestions(&conn, &item_id).is_ok();
        drop(conn);
        if updated_suggestions {
            let _ = app.emit("dace:link-suggestions-updated", String::new());
            let _ = app.emit("dace:semantic-index-updated", item_id);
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
    if item_type == "note" {
        // Suggestions join against records; remove stale pairs as well so
        // deleted notes cannot linger in semantic graph queries or backups.
        conn.execute(
            "DELETE FROM semantic_link_suggestions WHERE from_id=?1 OR to_id=?1",
            [item_id],
        )
        .map_err(|e| e.to_string())?;
    }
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
        let mut stmt = conn.prepare(
            "WITH knn AS (SELECT rowid, distance FROM semantic_vectors WHERE embedding MATCH ?1 AND k = 24)
             SELECT sc.item_id, knn.distance
             FROM knn
             JOIN semantic_chunks sc ON sc.id = knn.rowid
             WHERE sc.item_type = 'note' AND sc.item_id != ?2
             ORDER BY knn.distance
             LIMIT 8",
        )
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
    if !state.linking_enabled() {
        return Err("Turn on Related by meaning to index notes and highlights.".into());
    }
    if state.is_paused() {
        return Err("Background indexing is stopped. Resume it first.".into());
    }
    let job = BackgroundJob::start(
        state.clone(),
        Some(app.clone()),
        "indexing",
        "Preparing to index notes and highlights…",
        0,
        0,
    );
    let worker_app = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let db = worker_app.state::<crate::db::Database>();
        let items = match db.conn.lock() {
            Ok(conn) => match load_index_items(&conn) {
                Ok(items) => items,
                Err(error) => {
                    job.finish("error", error.clone(), 0, 0);
                    return Err(error);
                }
            },
            Err(error) => {
                let message = error.to_string();
                job.finish("error", message.clone(), 0, 0);
                return Err(message);
            }
        };
        let total = items.len();
        job.progress(
            "indexing",
            format!("Indexing {total} notes and highlights…"),
            0,
            total,
        );
        if job.is_cancelled() {
            job.finish_cancelled();
            return Ok(());
        }
        // Borrow the model lock from a separate handle so `job` can still be
        // finished (moved) on the error paths below while the guard is alive.
        let model_state = job.state.clone();
        let mut model_guard = match model_state.load_model(false) {
            Ok(guard) => guard,
            Err(error) => {
                job.finish("error", error.clone(), 0, total);
                return Err(error);
            }
        };
        let Some(model) = model_guard.as_mut() else {
            let error = "The local model is not loaded.".to_string();
            job.finish("error", error.clone(), 0, total);
            return Err(error);
        };
        let mut processed = 0usize;
        for (kind, id, content) in &items {
            while job.state.typing.load(Ordering::Relaxed) {
                if job.is_cancelled() {
                    job.finish_cancelled();
                    return Ok(());
                }
                std::thread::sleep(std::time::Duration::from_millis(250));
            }
            if job.is_cancelled() {
                job.finish_cancelled();
                return Ok(());
            }
            let hash = hex_digest(Sha256::digest(content.as_bytes()).as_slice());
            let needs_index = match db.conn.lock() {
                Ok(conn) => needs_reindex(&conn, kind, id, &hash).unwrap_or(false),
                Err(_) => false,
            };
            if needs_index {
                let outcome = item_vectors(model, content, || job.is_cancelled());
                let (hash, vectors) = match outcome {
                    Ok(Some(result)) => result,
                    Ok(None) => {
                        job.finish_cancelled();
                        return Ok(());
                    }
                    Err(error) => {
                        job.finish("error", error.clone(), processed, total);
                        return Err(error);
                    }
                };
                let saved = match db.conn.lock() {
                    Ok(conn) => {
                        let save = save_vectors(&conn, kind, id, &hash, &vectors);
                        if save.is_ok() && kind == "note" {
                            refresh_semantic_suggestions(&conn, id)
                        } else {
                            save
                        }
                    }
                    Err(error) => Err(error.to_string()),
                };
                if let Err(error) = saved {
                    job.finish("error", error.clone(), processed, total);
                    return Err(error);
                }
            }
            processed += 1;
            job.progress(
                "indexing",
                format!("Indexed {processed} of {total} notes and highlights…"),
                processed,
                total,
            );
        }
        drop(model_guard);
        job.finish(
            "ready",
            "Meaning search and related notes are ready.",
            total,
            total,
        );
        Ok(())
    })
    .await;
    match result {
        Ok(Ok(())) => {
            if state.linking_enabled() && !state.is_paused() {
                let _ = app.emit("dace:link-suggestions-updated", String::new());
                let _ = app.emit("dace:semantic-index-updated", String::new());
            }
            Ok(())
        }
        Ok(Err(error)) => Err(error),
        Err(error) => Err(error.to_string()),
    }
}

#[tauri::command]
pub async fn download_semantic_model(
    app: AppHandle,
    state: State<'_, std::sync::Arc<SemanticState>>,
) -> Result<(), String> {
    let state = state.inner().clone();
    if !state.model_ready() {
        app.emit(
            "dace:semantic-progress",
            "Downloading and verifying the local meaning model (~23 MB)…",
        )
        .map_err(|e| e.to_string())?;
        let download_state = state.clone();
        let downloaded = tauri::async_runtime::spawn_blocking(move || {
            download_state.load_model(true).map(|_| ())
        })
        .await
        .map_err(|e| e.to_string())?;
        if let Err(error) = downloaded {
            state.unload_model_now();
            if state.model_dir.exists() {
                let _ = fs::remove_dir_all(&state.model_dir);
            }
            return Err(error);
        }
        app.emit("dace:semantic-progress", "Local meaning model is ready.")
            .map_err(|e| e.to_string())?;
    }
    if state.can_start_work() {
        state.update_status(
            "queued",
            "Indexing notes and highlights in the background…",
            0,
            0,
        );
        emit_semantic_status(&app, &state);
        start_rebuild(app, state);
    } else {
        state.update_stopped_status();
        emit_semantic_status(&app, &state);
    }
    Ok(())
}

#[tauri::command]
pub async fn rebuild_semantic_index(
    app: AppHandle,
    state: State<'_, std::sync::Arc<SemanticState>>,
) -> Result<(), String> {
    rebuild_all(app, state.inner().clone()).await
}

#[tauri::command]
pub fn get_semantic_status(
    state: State<'_, std::sync::Arc<SemanticState>>,
) -> SemanticStatus {
    state.status()
}

#[tauri::command]
pub fn stop_semantic_background(
    app: AppHandle,
    state: State<'_, std::sync::Arc<SemanticState>>,
) -> SemanticStatus {
    let state = state.inner().clone();
    state.stop_background();
    emit_semantic_status(&app, &state);
    state.status()
}

#[tauri::command]
pub fn resume_semantic_indexing(
    app: AppHandle,
    state: State<'_, std::sync::Arc<SemanticState>>,
) -> Result<SemanticStatus, String> {
    let state = state.inner().clone();
    if !state.linking_enabled() {
        return Err("Turn on Related by meaning first.".into());
    }
    if !state.model_ready() {
        return Err("Download the local meaning model first.".into());
    }
    state.resume_background();
    state.update_status(
        "queued",
        "Preparing to index notes and highlights…",
        0,
        0,
    );
    emit_semantic_status(&app, &state);
    if !start_rebuild(app, state.clone()) {
        return Err("Background indexing could not be started.".into());
    }
    Ok(state.status())
}

pub fn start_rebuild(app: AppHandle, state: std::sync::Arc<SemanticState>) -> bool {
    if !state.can_start_work() {
        return false;
    }
    tauri::async_runtime::spawn(async move {
        if let Err(error) = rebuild_all(app.clone(), state.clone()).await {
            let _ = app.emit("dace:semantic-progress", error);
        }
    });
    true
}

#[tauri::command]
pub fn remove_semantic_model(
    app: AppHandle,
    state: State<'_, std::sync::Arc<SemanticState>>,
    db: State<'_, crate::db::Database>,
) -> Result<(), String> {
    let state = state.inner().clone();
    state.stop_background();
    state.set_linking_enabled(false);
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
    state.update_status(
        "idle",
        "The local meaning model, vectors, and semantic suggestions were removed.",
        0,
        0,
    );
    emit_semantic_status(&app, &state);
    let _ = app.emit("dace:link-suggestions-updated", String::new());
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
        let vectors = model
            .as_mut()
            .unwrap()
            .embed([query.as_str()], None)
            .map_err(|e| e.to_string())?;
        let bytes = float_bytes(&vectors[0]);
        let db = app.state::<crate::db::Database>();
        let conn = db.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn.prepare(
            "WITH knn AS (SELECT rowid, distance FROM semantic_vectors WHERE embedding MATCH ?1 AND k = ?2)
             SELECT sc.item_type, sc.item_id, sc.chunk_index, knn.distance
             FROM knn
             JOIN semantic_chunks sc ON sc.id = knn.rowid
             ORDER BY knn.distance
             LIMIT ?2",
        ).map_err(|e| e.to_string())?;
        let rows = stmt.query_map(params![bytes, (MAX_RESULTS * 3) as i64], |row| Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?,row.get::<_,i64>(2)?,row.get::<_,f64>(3)?))).map_err(|e| e.to_string())?;
        let mut results = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for row in rows {
            let (kind,id,_chunk,distance) = row.map_err(|e| e.to_string())?;
            if !seen.insert((kind.clone(),id.clone())) { continue; }
            if results.len() >= MAX_RESULTS { break; }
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

/// Why two notes were suggested as related by meaning, derived only from what
/// is stored: the suggestion's score and the notes' indexed passage vectors.
/// Nothing is generated; when a passage cannot be identified exactly it is
/// left out rather than guessed.
#[derive(Debug, Clone, serde::Serialize)]
pub struct SemanticLinkExplanation {
    /// Stored similarity score of the suggestion, if one exists.
    pub score: Option<f64>,
    /// Stored suggestion state: suggested, accepted or dismissed.
    pub state: Option<String>,
    /// Highest cosine similarity between any two indexed passages.
    pub best_similarity: Option<f64>,
    pub from_passage: Option<String>,
    pub to_passage: Option<String>,
    pub from_indexed: bool,
    pub to_indexed: bool,
    /// False when the note changed after it was indexed.
    pub from_current: bool,
    pub to_current: bool,
}

struct IndexedNote {
    vectors: Vec<Vec<f32>>,
    current: bool,
    paragraphs: Vec<String>,
}

fn indexed_note(conn: &Connection, note_id: &str) -> Result<Option<IndexedNote>, String> {
    let content: Option<String> = conn
        .query_row("SELECT content FROM records WHERE id=?1", [note_id], |row| row.get(0))
        .ok();
    let Some(content) = content else {
        return Ok(None);
    };
    let mut stmt = conn
        .prepare(
            "SELECT sc.chunk_index, sc.content_hash, sv.embedding
             FROM semantic_chunks sc JOIN semantic_vectors sv ON sv.rowid = sc.id
             WHERE sc.item_type='note' AND sc.item_id=?1 ORDER BY sc.chunk_index",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([note_id], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?, row.get::<_, Vec<u8>>(2)?))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    if rows.is_empty() {
        return Ok(None);
    }
    let hash = hex_digest(Sha256::digest(content.as_bytes()).as_slice());
    let current = rows[0].0 == 0 && rows[0].1 == hash;
    let vectors = rows
        .into_iter()
        .map(|(_, _, bytes)| {
            bytes
                .chunks_exact(4)
                .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
                .collect()
        })
        .collect();
    // Indexing splits on blank lines first; long paragraphs may be split
    // further by the tokenizer, which is only known when the model is loaded.
    let paragraphs = content
        .split("\n\n")
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .map(str::to_string)
        .collect();
    Ok(Some(IndexedNote { vectors, current, paragraphs }))
}

fn cosine(a: &[f32], b: &[f32]) -> f64 {
    let (mut dot, mut na, mut nb) = (0.0f64, 0.0f64, 0.0f64);
    for (x, y) in a.iter().zip(b.iter()) {
        dot += f64::from(*x) * f64::from(*y);
        na += f64::from(*x) * f64::from(*x);
        nb += f64::from(*y) * f64::from(*y);
    }
    if na == 0.0 || nb == 0.0 {
        0.0
    } else {
        dot / (na.sqrt() * nb.sqrt())
    }
}

fn passage_excerpt(text: &str) -> String {
    let clean = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if clean.chars().count() <= 320 {
        clean
    } else {
        format!("{}…", clean.chars().take(319).collect::<String>().trim_end())
    }
}

pub fn explain_link(conn: &Connection, from_id: &str, to_id: &str) -> Result<SemanticLinkExplanation, String> {
    let stored: Option<(f64, String)> = conn
        .query_row(
            "SELECT score, state FROM semantic_link_suggestions
             WHERE (from_id=?1 AND to_id=?2) OR (from_id=?2 AND to_id=?1)",
            params![from_id, to_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .ok();
    let from = indexed_note(conn, from_id)?;
    let to = indexed_note(conn, to_id)?;

    let mut explanation = SemanticLinkExplanation {
        score: stored.as_ref().map(|(score, _)| *score),
        state: stored.map(|(_, state)| state),
        best_similarity: None,
        from_passage: None,
        to_passage: None,
        from_indexed: from.is_some(),
        to_indexed: to.is_some(),
        from_current: from.as_ref().is_some_and(|note| note.current),
        to_current: to.as_ref().is_some_and(|note| note.current),
    };
    let (Some(from), Some(to)) = (from, to) else {
        return Ok(explanation);
    };

    let mut best: Option<(usize, usize, f64)> = None;
    for (i, a) in from.vectors.iter().enumerate() {
        for (j, b) in to.vectors.iter().enumerate() {
            let similarity = cosine(a, b);
            if best.is_none_or(|(_, _, current)| similarity > current) {
                best = Some((i, j, similarity));
            }
        }
    }
    if let Some((i, j, similarity)) = best {
        explanation.best_similarity = Some(similarity.clamp(-1.0, 1.0));
        // Passages are shown only when chunk i is provably paragraph i: the
        // note is unchanged since indexing and no paragraph was split.
        if from.current && from.paragraphs.len() == from.vectors.len() {
            explanation.from_passage = from.paragraphs.get(i).map(|p| passage_excerpt(p));
        }
        if to.current && to.paragraphs.len() == to.vectors.len() {
            explanation.to_passage = to.paragraphs.get(j).map(|p| passage_excerpt(p));
        }
    }
    Ok(explanation)
}

#[tauri::command]
pub fn explain_semantic_link(
    db: State<'_, crate::db::Database>,
    from_id: String,
    to_id: String,
) -> Result<SemanticLinkExplanation, String> {
    if from_id.trim().is_empty() || to_id.trim().is_empty() || from_id == to_id {
        return Err("Two different notes are needed".into());
    }
    let conn = db.conn.lock().map_err(|e| e.to_string())?;
    explain_link(&conn, &from_id, &to_id)
}

#[tauri::command]
pub fn set_semantic_typing(state: State<'_, std::sync::Arc<SemanticState>>, active: bool) {
    state.typing.store(active, Ordering::Relaxed);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;

    #[test]
    fn disabling_linking_keeps_model_files_and_can_stop_background_work() {
        let root = std::env::temp_dir().join(format!(
            "dace-semantic-state-{}",
            uuid::Uuid::new_v4()
        ));
        let model_dir = root.join(MODEL_DIR);
        fs::create_dir_all(&model_dir).expect("create model dir");
        fs::write(model_dir.join("model_quantized.onnx"), b"model").expect("write model");
        fs::write(model_dir.join("tokenizer.json"), b"{}").expect("write tokenizer");

        let state = SemanticState::new(&root);
        assert!(state.model_ready());
        state.set_linking_enabled(true);
        let enabled_epoch = state.cancellation_epoch();
        state.set_linking_enabled(true);
        assert_eq!(
            state.cancellation_epoch(),
            enabled_epoch,
            "unrelated settings updates must not cancel active indexing"
        );
        assert!(state.can_start_work());

        state.stop_background();
        assert!(state.status().paused);
        assert!(!state.can_start_work());
        assert!(state.model_ready(), "stopping must not delete the model");

        state.set_linking_enabled(false);
        assert!(!state.status().linking_enabled);
        assert!(state.model_ready(), "disabling must not delete the model");
        assert!(model_dir.join("model_quantized.onnx").exists());

        state.set_linking_enabled(true);
        assert!(state.can_start_work());
        assert_eq!(state.status().phase, "idle");
        fs::remove_dir_all(&root).expect("remove temp dir");
    }

    #[test]
    fn vec0_knn_queries_work_with_chunk_joins() {
        let db = Database::init_in_memory().expect("init in-memory db");
        let conn = db.conn.lock().expect("lock db");

        conn.execute(
            "INSERT INTO records (id, title, content, created_at, updated_at) VALUES ('n1', 'Note 1', 'First', 'now', 'now')",
            [],
        )
        .expect("insert n1");
        conn.execute(
            "INSERT INTO records (id, title, content, created_at, updated_at) VALUES ('n2', 'Note 2', 'Second', 'now', 'now')",
            [],
        )
        .expect("insert n2");

        let mut v1 = vec![0.0_f32; 384];
        v1[0] = 1.0;
        let mut v2 = vec![0.0_f32; 384];
        v2[0] = 0.9;
        v2[1] = 0.1;

        save_vectors(&conn, "note", "n1", "h1", &[v1.clone()]).expect("save v1");
        save_vectors(&conn, "note", "n2", "h2", &[v2]).expect("save v2");

        refresh_semantic_suggestions(&conn, "n1").expect("refresh suggestions must succeed");

        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM semantic_link_suggestions WHERE state='suggested'",
                [],
                |r| r.get(0),
            )
            .expect("count suggestions");
        assert_eq!(count, 1);

        let query_bytes = float_bytes(&v1);
        let mut stmt = conn
            .prepare(
                "WITH knn AS (SELECT rowid, distance FROM semantic_vectors WHERE embedding MATCH ?1 AND k = ?2)
                 SELECT sc.item_type, sc.item_id, sc.chunk_index, knn.distance
                 FROM knn
                 JOIN semantic_chunks sc ON sc.id = knn.rowid
                 ORDER BY knn.distance
                 LIMIT ?2",
            )
            .expect("prepare search query");
        let found: Vec<String> = stmt
            .query_map(params![query_bytes, 12_i64], |r| r.get(1))
            .expect("run search query")
            .collect::<Result<Vec<_>, _>>()
            .expect("collect search results");
        assert_eq!(found, vec!["n1".to_string(), "n2".to_string()]);
    }
    #[test]
    fn explanation_names_the_closest_passages_only_when_exact() {
        let db = Database::init_in_memory().expect("init in-memory db");
        let conn = db.conn.lock().expect("lock db");
        let a_text = "Gardening notes.\n\nNeural networks learn by gradient descent.";
        let b_text = "Backpropagation computes gradients for training networks.";
        for (id, text) in [("a", a_text), ("b", b_text)] {
            conn.execute(
                "INSERT INTO records (id, title, content, created_at, updated_at) VALUES (?1, ?1, ?2, 'now', 'now')",
                params![id, text],
            )
            .expect("insert note");
        }
        let unit = |index: usize, other: usize, weight: f32| {
            let mut v = vec![0.0_f32; 384];
            v[index] = 1.0;
            v[other] = weight;
            v
        };
        let hash = |text: &str| hex_digest(Sha256::digest(text.as_bytes()).as_slice());
        // Paragraph 2 of note a points the same way as note b.
        save_vectors(&conn, "note", "a", &hash(a_text), &[unit(5, 6, 0.0), unit(1, 2, 0.1)]).unwrap();
        save_vectors(&conn, "note", "b", &hash(b_text), &[unit(1, 2, 0.12)]).unwrap();
        conn.execute(
            "INSERT INTO semantic_link_suggestions (from_id,to_id,score,updated_at) VALUES ('a','b',0.91,'now')",
            [],
        )
        .unwrap();

        let explanation = explain_link(&conn, "b", "a").expect("explain");
        assert_eq!(explanation.score, Some(0.91));
        assert_eq!(explanation.state.as_deref(), Some("suggested"));
        assert!(explanation.best_similarity.unwrap() > 0.99);
        assert_eq!(explanation.from_passage.as_deref(), Some(b_text));
        assert_eq!(
            explanation.to_passage.as_deref(),
            Some("Neural networks learn by gradient descent.")
        );

        // Once a note changes, its stored vectors no longer describe its text,
        // so no passage is shown for it.
        conn.execute(
            "UPDATE records SET content='Rewritten entirely.' WHERE id='a'",
            [],
        )
        .unwrap();
        let stale = explain_link(&conn, "a", "b").expect("explain stale");
        assert!(!stale.from_current);
        assert!(stale.from_passage.is_none());
        assert!(stale.to_passage.is_some());

        let unindexed = explain_link(&conn, "a", "missing").expect("explain missing");
        assert!(!unindexed.to_indexed);
        assert!(unindexed.best_similarity.is_none());
    }
}
