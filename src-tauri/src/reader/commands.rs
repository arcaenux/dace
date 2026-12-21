use super::models::{
    Annotation, CreateHighlightInput, CreateRecordFromExcerptInput, ExcerptCitation, Highlight,
    HighlightRecordLink, LinkHighlightToRecordInput, ReadingState, SaveReadingStateInput,
    UpdateAnnotationInput,
};
use super::repository::ReaderRepository;
use crate::db::Database;
use crate::knowledge::models::KnowledgeRecord;
use tauri::{AppHandle, Emitter, State};

#[tauri::command]
pub fn create_highlight(
    app: AppHandle,
    db: State<'_, Database>,
    input: CreateHighlightInput,
) -> Result<Highlight, String> {
    let mut conn = db
        .conn
        .lock()
        .map_err(|e| format!("Database lock poisoned: {}", e))?;
    let highlight = ReaderRepository::create_highlight(&mut conn, input)?;
    drop(conn);
    crate::semantic::schedule_highlight(app, highlight.id.clone());
    Ok(highlight)
}

#[tauri::command]
pub fn get_attachment_highlights(
    db: State<'_, Database>,
    attachment_id: String,
) -> Result<Vec<Highlight>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Database lock poisoned: {}", e))?;
    ReaderRepository::get_attachment_highlights(&conn, &attachment_id)
}

#[tauri::command]
pub fn update_highlight_type(
    db: State<'_, Database>,
    highlight_id: String,
    highlight_type: String,
    color: Option<String>,
) -> Result<(), String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Database lock poisoned: {}", e))?;
    ReaderRepository::update_highlight_type(&conn, &highlight_id, &highlight_type, color)
}

#[tauri::command]
pub fn delete_highlight(
    app: AppHandle,
    db: State<'_, Database>,
    highlight_id: String,
) -> Result<(), String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Database lock poisoned: {}", e))?;
    crate::semantic::remove_item_index(&conn, "highlight", &highlight_id)?;
    ReaderRepository::delete_highlight(&conn, &highlight_id)?;
    drop(conn);
    let _ = app.emit("dace:semantic-index-updated", highlight_id);
    Ok(())
}

#[tauri::command]
pub fn save_annotation(
    app: AppHandle,
    db: State<'_, Database>,
    input: UpdateAnnotationInput,
) -> Result<Annotation, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Database lock poisoned: {}", e))?;
    let highlight_id = input.highlight_id.clone();
    let annotation = ReaderRepository::save_annotation(&conn, &input.highlight_id, &input.content)?;
    drop(conn);
    crate::semantic::schedule_highlight(app, highlight_id);
    Ok(annotation)
}

#[tauri::command]
pub fn delete_annotation(db: State<'_, Database>, highlight_id: String) -> Result<(), String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Database lock poisoned: {}", e))?;
    ReaderRepository::delete_annotation(&conn, &highlight_id)
}

#[tauri::command]
pub fn link_highlight_to_record(
    app: AppHandle,
    db: State<'_, Database>,
    input: LinkHighlightToRecordInput,
) -> Result<(), String> {
    let mut conn = db
        .conn
        .lock()
        .map_err(|e| format!("Database lock poisoned: {}", e))?;
    ReaderRepository::link_highlight_to_record(
        &mut conn,
        &input.highlight_id,
        &input.record_id,
        input.commentary,
    )?;
    let highlight_id = input.highlight_id.clone();
    drop(conn);
    crate::semantic::schedule_highlight(app, highlight_id);
    Ok(())
}

#[tauri::command]
pub fn unlink_highlight_from_record(
    db: State<'_, Database>,
    highlight_id: String,
    record_id: String,
) -> Result<(), String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Database lock poisoned: {}", e))?;
    ReaderRepository::unlink_highlight_from_record(&conn, &highlight_id, &record_id)
}

#[tauri::command]
pub fn get_record_excerpts(
    db: State<'_, Database>,
    record_id: String,
) -> Result<Vec<ExcerptCitation>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Database lock poisoned: {}", e))?;
    ReaderRepository::get_record_excerpts(&conn, &record_id)
}

#[tauri::command]
pub fn get_highlight_records(
    db: State<'_, Database>,
    highlight_id: String,
) -> Result<Vec<HighlightRecordLink>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Database lock poisoned: {}", e))?;
    ReaderRepository::get_highlight_records(&conn, &highlight_id)
}

#[tauri::command]
pub fn create_record_from_excerpt(
    db: State<'_, Database>,
    input: CreateRecordFromExcerptInput,
) -> Result<KnowledgeRecord, String> {
    let has_fts5 = db.has_fts5;
    let mut conn = db
        .conn
        .lock()
        .map_err(|e| format!("Database lock poisoned: {}", e))?;
    ReaderRepository::create_record_from_excerpt(
        &mut conn,
        &input.highlight_id,
        &input.title,
        input.commentary,
        has_fts5,
    )
}

#[tauri::command]
pub fn get_reading_state(
    db: State<'_, Database>,
    attachment_id: String,
) -> Result<Option<ReadingState>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Database lock poisoned: {}", e))?;
    ReaderRepository::get_reading_state(&conn, &attachment_id)
}

#[tauri::command]
pub fn save_reading_state(
    db: State<'_, Database>,
    input: SaveReadingStateInput,
) -> Result<ReadingState, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Database lock poisoned: {}", e))?;
    ReaderRepository::save_reading_state(&conn, input)
}
