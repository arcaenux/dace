use super::models::{
    CreateRecordPayload, CreateRelationshipPayload, KnowledgeGraphData, KnowledgeRecord,
    KnowledgeRecordSummary, LinkSuggestionItem, MentionedInItem, RecordRelationshipItem,
    RecordRelationshipsResponse, TagItem, UpdateRecordPayload,
};
use super::repository::KnowledgeRepository;
use crate::db::Database;
use crate::vault::{VaultState, mirror_note, remove_mirrored_note};
use tauri::State;
use tauri::{AppHandle, Emitter, Manager};

fn schedule_link_suggestions(app: AppHandle, record_id: String) {
    tauri::async_runtime::spawn_blocking(move || {
        let db = app.state::<Database>();
        let settings = crate::settings::load_settings(&db);
        let mode = match settings {
            Ok(settings) => match settings.knowledge.link_suggestions {
                crate::settings::LinkSuggestionsMode::Off => "off",
                crate::settings::LinkSuggestionsMode::Suggest => "suggest",
                crate::settings::LinkSuggestionsMode::AutoLink => "auto-link",
            },
            Err(error) => {
                eprintln!("[Knowledge] Could not read link suggestion mode: {error}");
                return;
            }
        };
        let result = db
            .conn
            .lock()
            .map_err(|e| e.to_string())
            .and_then(|mut conn| {
                KnowledgeRepository::refresh_link_suggestions(&mut conn, &record_id, mode)
            });
        match result {
            Ok(()) => {
                let _ = app.emit("dace:link-suggestions-updated", record_id);
            }
            Err(error) => eprintln!("[Knowledge] Could not refresh link suggestions: {error}"),
        }
    });
}

#[tauri::command]
pub fn create_record(
    app: AppHandle,
    db: State<'_, Database>,
    vault: State<'_, VaultState>,
    payload: CreateRecordPayload,
) -> Result<KnowledgeRecord, String> {
    let record = {
        let mut conn = db
            .conn
            .lock()
            .map_err(|e| format!("Mutex lock error: {}", e))?;
        KnowledgeRepository::create_record(&mut conn, payload, db.has_fts5)?
    };
    mirror_note(&vault, &record);
    schedule_link_suggestions(app.clone(), record.id.clone());
    crate::semantic::schedule_item(app, "note", record.id.clone(), record.content.clone());
    Ok(record)
}

#[tauri::command]
pub fn get_record(db: State<'_, Database>, id: String) -> Result<Option<KnowledgeRecord>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    KnowledgeRepository::get_record(&conn, &id)
}

#[tauri::command]
pub fn find_source_note(
    db: State<'_, Database>,
    attachment_id: String,
) -> Result<Option<KnowledgeRecord>, String> {
    if attachment_id.trim().is_empty() {
        return Err("Attachment id is required".into());
    }
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    KnowledgeRepository::find_source_note(&conn, &attachment_id)
}

#[tauri::command]
pub fn append_inbox_line(
    app: AppHandle,
    db: State<'_, Database>,
    vault: State<'_, VaultState>,
    line: String,
) -> Result<KnowledgeRecord, String> {
    let record = {
        let mut conn = db
            .conn
            .lock()
            .map_err(|e| format!("Mutex lock error: {}", e))?;
        KnowledgeRepository::append_inbox_line(&mut conn, &line, db.has_fts5)?
    };
    mirror_note(&vault, &record);
    schedule_link_suggestions(app.clone(), record.id.clone());
    crate::semantic::schedule_item(app, "note", record.id.clone(), record.content.clone());
    Ok(record)
}

#[tauri::command]
pub fn count_note_title_links(db: State<'_, Database>, title: String) -> Result<i64, String> {
    if title.trim().is_empty() {
        return Ok(0);
    }
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    KnowledgeRepository::count_title_mentions(&conn, &title)
}

#[tauri::command]
pub fn rename_note_title_links(
    app: AppHandle,
    db: State<'_, Database>,
    vault: State<'_, VaultState>,
    old_title: String,
    new_title: String,
) -> Result<usize, String> {
    let records = {
        let mut conn = db
            .conn
            .lock()
            .map_err(|e| format!("Mutex lock error: {}", e))?;
        KnowledgeRepository::rename_title_mentions(&mut conn, &old_title, &new_title, db.has_fts5)?
    };
    let count = records.len();
    for record in records {
        schedule_link_suggestions(app.clone(), record.id.clone());
        mirror_note(&vault, &record);
    }
    Ok(count)
}

#[tauri::command]
pub fn list_mentioned_in(
    db: State<'_, Database>,
    record_id: String,
) -> Result<Vec<MentionedInItem>, String> {
    if record_id.trim().is_empty() {
        return Err("Record id is required".into());
    }
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    KnowledgeRepository::list_mentioned_in(&conn, &record_id)
}

#[tauri::command]
pub fn list_records(
    db: State<'_, Database>,
    tag: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> Result<Vec<KnowledgeRecordSummary>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    KnowledgeRepository::list_records(&conn, tag, limit, offset)
}

#[tauri::command]
pub fn update_record(
    app: AppHandle,
    db: State<'_, Database>,
    vault: State<'_, VaultState>,
    payload: UpdateRecordPayload,
) -> Result<KnowledgeRecord, String> {
    let record = {
        let mut conn = db
            .conn
            .lock()
            .map_err(|e| format!("Mutex lock error: {}", e))?;
        KnowledgeRepository::update_record(&mut conn, payload, db.has_fts5)?
    };
    mirror_note(&vault, &record);
    schedule_link_suggestions(app.clone(), record.id.clone());
    crate::semantic::schedule_item(app, "note", record.id.clone(), record.content.clone());
    Ok(record)
}

#[tauri::command]
pub fn update_record_aliases(
    db: State<'_, Database>,
    app: AppHandle,
    record_id: String,
    aliases: Vec<String>,
) -> Result<Vec<String>, String> {
    if record_id.trim().is_empty() {
        return Err("Record id is required".into());
    }
    let aliases = {
        let conn = db
            .conn
            .lock()
            .map_err(|e| format!("Mutex lock error: {e}"))?;
        KnowledgeRepository::update_record_aliases(&conn, &record_id, aliases)?
    };
    schedule_link_suggestions(app, record_id);
    Ok(aliases)
}

#[tauri::command]
pub fn list_link_suggestions(
    db: State<'_, Database>,
    record_id: String,
) -> Result<Vec<LinkSuggestionItem>, String> {
    if record_id.trim().is_empty() {
        return Err("Record id is required".into());
    }
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {e}"))?;
    KnowledgeRepository::list_link_suggestions(&conn, &record_id)
}

#[tauri::command]
pub fn decide_link_suggestion(
    db: State<'_, Database>,
    app: AppHandle,
    from_id: String,
    to_id: String,
    accept: bool,
    relation_type: Option<String>,
) -> Result<(), String> {
    if from_id.trim().is_empty() || to_id.trim().is_empty() || from_id == to_id {
        return Err("Valid source and target notes are required".into());
    }
    let mut conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {e}"))?;
    KnowledgeRepository::set_link_suggestion_state(
        &mut conn,
        &from_id,
        &to_id,
        if accept { "accepted" } else { "dismissed" },
        relation_type.as_deref(),
    )?;
    drop(conn);
    let _ = app.emit("dace:link-suggestions-updated", from_id.clone());
    let _ = app.emit("dace:link-suggestions-updated", to_id);
    Ok(())
}

#[tauri::command]
pub fn delete_record(
    db: State<'_, Database>,
    vault: State<'_, VaultState>,
    id: String,
) -> Result<bool, String> {
    let deleted = {
        let mut conn = db
            .conn
            .lock()
            .map_err(|e| format!("Mutex lock error: {}", e))?;
        crate::semantic::remove_item_index(&conn, "note", &id)?;
        KnowledgeRepository::delete_record(&mut conn, &id, db.has_fts5)?
    };
    if deleted {
        remove_mirrored_note(&vault, &id);
    }
    Ok(deleted)
}

#[tauri::command]
pub fn search_records(
    db: State<'_, Database>,
    query: String,
) -> Result<Vec<KnowledgeRecordSummary>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    KnowledgeRepository::search_records(&conn, &query, db.has_fts5)
}

#[tauri::command]
pub fn list_tags(db: State<'_, Database>) -> Result<Vec<TagItem>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    KnowledgeRepository::list_tags(&conn)
}

#[tauri::command]
pub fn create_relationship(
    db: State<'_, Database>,
    payload: CreateRelationshipPayload,
) -> Result<RecordRelationshipItem, String> {
    let mut conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    KnowledgeRepository::create_relationship(&mut conn, payload)
}

#[tauri::command]
pub fn delete_relationship(db: State<'_, Database>, id: String) -> Result<bool, String> {
    let mut conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    KnowledgeRepository::delete_relationship(&mut conn, &id)
}

#[tauri::command]
pub fn get_record_relationships(
    db: State<'_, Database>,
    record_id: String,
) -> Result<RecordRelationshipsResponse, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    KnowledgeRepository::get_record_relationships(&conn, &record_id)
}

#[tauri::command]
pub fn get_knowledge_graph(db: State<'_, Database>) -> Result<KnowledgeGraphData, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    KnowledgeRepository::get_knowledge_graph(&conn)
}

#[tauri::command]
pub fn get_graph_positions(
    db: State<'_, Database>,
) -> Result<std::collections::BTreeMap<String, super::graph_positions::GraphPosition>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    super::graph_positions::load_graph_positions(&conn)
}

#[tauri::command]
pub fn save_graph_positions(
    db: State<'_, Database>,
    positions: std::collections::BTreeMap<String, super::graph_positions::GraphPosition>,
    replace: bool,
) -> Result<usize, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    super::graph_positions::save_graph_positions(&conn, positions, replace)
}

#[tauri::command]
pub fn clear_graph_positions(db: State<'_, Database>) -> Result<(), String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    super::graph_positions::clear_graph_positions(&conn)
}
