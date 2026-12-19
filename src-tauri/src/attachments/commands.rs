use rusqlite::params;
use std::fs::File;
use std::path::Path;
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use super::models::{
    Attachment, AttachmentDetails, AttachmentSummary, DocumentIndexCandidate,
    DocumentIndexProgress, DocumentTextPage, ImportAttachmentResult, LibrarySource,
    UpdateAttachmentMetadataInput, title_from_file_name,
};
use super::office::{self, OfficeKind};
use super::repository::AttachmentRepository;
use super::storage::{AttachmentStorage, infer_mime_type};
use crate::db::Database;

const EXPLICIT_METADATA_MAX_CHARS: usize = 300;

fn import_metadata(file_name: &str, bytes: Option<&[u8]>) -> (String, Option<String>) {
    let embedded = match (bytes, OfficeKind::from_file_name(file_name)) {
        (Some(data), Some(_)) => office::extract_metadata(file_name, data),
        _ => office::OfficeMetadata::default(),
    };
    let title = embedded
        .title
        .unwrap_or_else(|| title_from_file_name(file_name));
    (title, embedded.author)
}

fn path_import_metadata(
    storage: &AttachmentStorage,
    stored_relative_path: &str,
    file_name: &str,
) -> (String, Option<String>) {
    const MAX_METADATA_FILE_BYTES: usize = 100 * 1024 * 1024;
    let bytes = if OfficeKind::from_file_name(file_name).is_some() {
        storage
            .read_bytes(stored_relative_path, MAX_METADATA_FILE_BYTES + 1)
            .ok()
            .filter(|data| data.len() <= MAX_METADATA_FILE_BYTES)
    } else {
        None
    };
    import_metadata(file_name, bytes.as_deref())
}

fn base64_encode(data: &[u8]) -> String {
    const CHARSET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut result = String::with_capacity((data.len() + 2) / 3 * 4);
    for chunk in data.chunks(3) {
        let b0 = chunk[0];
        let b1 = if chunk.len() > 1 { chunk[1] } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] } else { 0 };

        result.push(CHARSET[(b0 >> 2) as usize] as char);
        result.push(CHARSET[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
        if chunk.len() > 1 {
            result.push(CHARSET[(((b1 & 0x0f) << 2) | (b2 >> 6)) as usize] as char);
        } else {
            result.push('=');
        }
        if chunk.len() > 2 {
            result.push(CHARSET[(b2 & 0x3f) as usize] as char);
        } else {
            result.push('=');
        }
    }
    result
}

#[tauri::command]
pub fn pick_and_import_attachment(
    db: State<'_, Database>,
    storage: State<'_, AttachmentStorage>,
    record_id: Option<String>,
) -> Result<Option<ImportAttachmentResult>, String> {
    // 1. Invoke native OS file picker
    let file_handle = rfd::FileDialog::new()
        .set_title("Import Document into Dace")
        .add_filter(
            "Documents & Images",
            &[
                "pdf", "md", "txt", "docx", "pptx", "png", "jpg", "jpeg", "webp", "gif", "svg",
            ],
        )
        .add_filter("All Files", &["*"])
        .pick_file();

    let Some(source_path) = file_handle else {
        return Ok(None);
    };

    let result = import_file_internal(&db, &storage, &source_path, record_id.as_deref())?;
    Ok(Some(result))
}

#[tauri::command]
pub fn pick_and_import_attachments(
    db: State<'_, Database>,
    storage: State<'_, AttachmentStorage>,
    record_id: Option<String>,
) -> Result<Vec<ImportAttachmentResult>, String> {
    let Some(paths) = rfd::FileDialog::new()
        .set_title("Import Documents into Dace")
        .add_filter(
            "Documents & Images",
            &[
                "pdf", "md", "txt", "docx", "pptx", "png", "jpg", "jpeg", "webp", "gif", "svg",
            ],
        )
        .add_filter("All Files", &["*"])
        .pick_files()
    else {
        return Ok(Vec::new());
    };

    let mut results = Vec::with_capacity(paths.len());
    for source_path in paths {
        results.push(import_file_internal(
            &db,
            &storage,
            &source_path,
            record_id.as_deref(),
        )?);
    }
    Ok(results)
}

#[tauri::command]
pub fn import_attachment_from_path(
    db: State<'_, Database>,
    storage: State<'_, AttachmentStorage>,
    source_path: String,
    record_id: Option<String>,
) -> Result<ImportAttachmentResult, String> {
    let path = Path::new(&source_path);
    if !path.exists() {
        return Err(format!("Source file does not exist: {}", source_path));
    }
    import_file_internal(&db, &storage, path, record_id.as_deref())
}

#[tauri::command]
pub fn import_attachment_from_bytes(
    db: State<'_, Database>,
    storage: State<'_, AttachmentStorage>,
    file_name: String,
    data: Vec<u8>,
    record_id: Option<String>,
) -> Result<ImportAttachmentResult, String> {
    let mut cursor = std::io::Cursor::new(&data);
    let stored = storage.stage_and_store(&mut cursor, &file_name)?;

    let sample_slice = if data.len() >= 16 {
        Some(&data[..16])
    } else {
        Some(&data[..])
    };
    let mime_type = infer_mime_type(&file_name, sample_slice);
    let (title, author) = import_metadata(&file_name, Some(&data));

    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    let (att, is_duplicate) = AttachmentRepository::create_or_reuse_attachment(
        &conn,
        &file_name,
        &title,
        author.as_deref(),
        mime_type,
        stored.file_size as i64,
        &stored.sha256_hash,
        &stored.relative_path,
        record_id.as_deref(),
    )?;

    Ok(ImportAttachmentResult {
        attachment: AttachmentSummary {
            id: att.id,
            file_name: att.file_name,
            title: att.title,
            author: att.author,
            mime_type: att.mime_type,
            file_size: att.file_size,
            sha256_hash: att.sha256_hash,
            created_at: att.created_at,
            record_count: if record_id.is_some() { 1 } else { 0 },
            file_exists: true,
        },
        is_duplicate,
        associated_record_id: record_id,
    })
}

fn import_file_internal(
    db: &State<'_, Database>,
    storage: &State<'_, AttachmentStorage>,
    source_path: &Path,
    record_id: Option<&str>,
) -> Result<ImportAttachmentResult, String> {
    let original_name = source_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("document.bin")
        .to_string();

    let mut file = File::open(source_path)
        .map_err(|e| format!("Failed to open file {:?}: {}", source_path, e))?;

    let stored = storage.stage_and_store(&mut file, &original_name)?;

    // Sniff first few bytes for MIME verification
    let mut header_buf = [0u8; 16];
    let sample = if let Ok(mut f) = File::open(storage.resolve_path(&stored.relative_path)?) {
        use std::io::Read;
        let n = f.read(&mut header_buf).unwrap_or(0);
        if n > 0 { Some(&header_buf[..n]) } else { None }
    } else {
        None
    };

    let mime_type = infer_mime_type(&original_name, sample);
    let (title, author) = path_import_metadata(storage, &stored.relative_path, &original_name);

    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    let (att, is_duplicate) = AttachmentRepository::create_or_reuse_attachment(
        &conn,
        &original_name,
        &title,
        author.as_deref(),
        mime_type,
        stored.file_size as i64,
        &stored.sha256_hash,
        &stored.relative_path,
        record_id,
    )?;

    Ok(ImportAttachmentResult {
        attachment: AttachmentSummary {
            id: att.id,
            file_name: att.file_name,
            title: att.title,
            author: att.author,
            mime_type: att.mime_type,
            file_size: att.file_size,
            sha256_hash: att.sha256_hash,
            created_at: att.created_at,
            record_count: if record_id.is_some() { 1 } else { 0 },
            file_exists: true,
        },
        is_duplicate,
        associated_record_id: record_id.map(|s| s.to_string()),
    })
}

#[tauri::command]
pub fn get_record_attachments(
    db: State<'_, Database>,
    storage: State<'_, AttachmentStorage>,
    record_id: String,
) -> Result<Vec<AttachmentSummary>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    let mut list = AttachmentRepository::list_record_attachments(&conn, &record_id)?;

    // Verify file physical presence on disk
    for item in &mut list {
        if let Ok(Some(full)) = AttachmentRepository::get_attachment(&conn, &item.id) {
            let (exists, _) = storage.verify_integrity(&full.storage_path, &full.sha256_hash);
            item.file_exists = exists;
        }
    }

    Ok(list)
}

#[tauri::command]
pub fn list_all_attachments(
    db: State<'_, Database>,
    storage: State<'_, AttachmentStorage>,
) -> Result<Vec<AttachmentSummary>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    let mut list = AttachmentRepository::list_all_attachments(&conn)?;

    for item in &mut list {
        if let Ok(Some(full)) = AttachmentRepository::get_attachment(&conn, &item.id) {
            let (exists, _) = storage.verify_integrity(&full.storage_path, &full.sha256_hash);
            item.file_exists = exists;
        }
    }

    Ok(list)
}

fn attachment_details_from(
    conn: &rusqlite::Connection,
    storage: &AttachmentStorage,
    att: &Attachment,
) -> Result<AttachmentDetails, String> {
    let (file_exists, integrity_ok) = storage.verify_integrity(&att.storage_path, &att.sha256_hash);
    let associated_records = AttachmentRepository::get_associated_records(conn, &att.id)?;
    let supported = is_searchable_document(&att.file_name, &att.mime_type);
    let has_index: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM document_text WHERE attachment_id=?1 AND CAST(page AS INTEGER)=-1)",
            [&att.id],
            |row| row.get(0),
        )
        .unwrap_or(false);
    let index_failed: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM document_text WHERE attachment_id=?1 AND CAST(page AS INTEGER)=-2)",
            [&att.id],
            |row| row.get(0),
        )
        .unwrap_or(false);
    let searchable_pages: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM document_text WHERE attachment_id=?1 AND CAST(page AS INTEGER)>0 AND trim(text)!=''",
            [&att.id],
            |row| row.get(0),
        )
        .unwrap_or(0);
    let search_text_status = if !supported {
        "not-applicable"
    } else if !has_index {
        if index_failed { "error" } else { "indexing" }
    } else if searchable_pages == 0 {
        "no-text"
    } else {
        "ready"
    };

    Ok(AttachmentDetails {
        id: att.id.clone(),
        file_name: att.file_name.clone(),
        title: att.title.clone(),
        author: att.author.clone(),
        mime_type: att.mime_type.clone(),
        file_size: att.file_size,
        sha256_hash: att.sha256_hash.clone(),
        storage_path: att.storage_path.clone(),
        created_at: att.created_at.clone(),
        updated_at: att.updated_at.clone(),
        file_exists,
        integrity_ok,
        associated_records,
        search_text_status: search_text_status.to_string(),
    })
}

fn is_searchable_document(file_name: &str, mime_type: &str) -> bool {
    let lower = file_name.to_ascii_lowercase();
    mime_type == "application/pdf"
        || lower.ends_with(".pdf")
        || lower.ends_with(".docx")
        || lower.ends_with(".pptx")
        || lower.ends_with(".md")
        || lower.ends_with(".markdown")
        || lower.ends_with(".txt")
        || lower.ends_with(".json")
        || lower.ends_with(".csv")
}

#[tauri::command]
pub fn list_pending_document_indexes(
    db: State<'_, Database>,
    limit: Option<i64>,
) -> Result<Vec<DocumentIndexCandidate>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Database lock poisoned: {e}"))?;
    let limit = limit.unwrap_or(2).clamp(1, 4);
    let mut stmt = conn
        .prepare(
            "SELECT a.id,a.file_name,a.mime_type,
                COALESCE((SELECT MAX(CAST(dt.page AS INTEGER)) FROM document_text dt
                          WHERE dt.attachment_id=a.id AND CAST(dt.page AS INTEGER)>0),0)+1
         FROM attachments a
         WHERE (lower(a.file_name) LIKE '%.pdf' OR lower(a.file_name) LIKE '%.docx'
             OR lower(a.file_name) LIKE '%.pptx' OR lower(a.file_name) LIKE '%.md'
             OR lower(a.file_name) LIKE '%.markdown' OR lower(a.file_name) LIKE '%.txt'
             OR lower(a.file_name) LIKE '%.json' OR lower(a.file_name) LIKE '%.csv')
           AND NOT EXISTS (SELECT 1 FROM document_text dt WHERE dt.attachment_id=a.id
                           AND CAST(dt.page AS INTEGER) IN (-1,-2))
         ORDER BY a.created_at,a.id LIMIT ?1",
        )
        .map_err(|e| format!("Could not prepare pending document index query: {e}"))?;
    let rows = stmt
        .query_map([limit], |row| {
            let file_name: String = row.get(1)?;
            Ok(DocumentIndexCandidate {
                attachment_id: row.get(0)?,
                is_pdf: file_name.to_ascii_lowercase().ends_with(".pdf"),
                file_name,
                mime_type: row.get(2)?,
                next_page: row.get(3)?,
            })
        })
        .map_err(|e| format!("Could not list pending document indexes: {e}"))?;
    rows.map(|row| row.map_err(|e| format!("Could not read document index candidate: {e}")))
        .collect()
}

#[tauri::command]
pub fn get_document_index_progress(
    db: State<'_, Database>,
) -> Result<DocumentIndexProgress, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Database lock poisoned: {e}"))?;
    let total: i64 = conn.query_row(
        "SELECT COUNT(*) FROM attachments WHERE lower(file_name) LIKE '%.pdf' OR lower(file_name) LIKE '%.docx'
          OR lower(file_name) LIKE '%.pptx' OR lower(file_name) LIKE '%.md' OR lower(file_name) LIKE '%.markdown'
          OR lower(file_name) LIKE '%.txt' OR lower(file_name) LIKE '%.json' OR lower(file_name) LIKE '%.csv'",
        [], |row| row.get(0),
    ).map_err(|e| format!("Could not count searchable documents: {e}"))?;
    let completed: i64 = conn.query_row(
        "SELECT COUNT(DISTINCT attachment_id) FROM document_text WHERE CAST(page AS INTEGER) IN (-1,-2)",
        [], |row| row.get(0),
    ).map_err(|e| format!("Could not count indexed documents: {e}"))?;
    Ok(DocumentIndexProgress { completed, total })
}

#[tauri::command]
pub fn save_document_text_pages(
    db: State<'_, Database>,
    attachment_id: String,
    pages: Vec<DocumentTextPage>,
) -> Result<(), String> {
    if pages.is_empty() || pages.len() > 20 {
        return Err("Document text batches must contain between 1 and 20 pages.".into());
    }
    let total_bytes = pages
        .iter()
        .try_fold(0usize, |total, page| {
            if page.page < 1 || page.text.len() > 2_000_000 {
                return None;
            }
            total.checked_add(page.text.len())
        })
        .ok_or_else(|| {
            "Document text batch contains an invalid page or oversized text.".to_string()
        })?;
    if total_bytes > 8_000_000 {
        return Err("Document text batch is larger than 8 MB.".into());
    }
    let mut conn = db
        .conn
        .lock()
        .map_err(|e| format!("Database lock poisoned: {e}"))?;
    let tx = conn
        .transaction()
        .map_err(|e| format!("Could not start document text batch: {e}"))?;
    let exists: bool = tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM attachments WHERE id=?1)",
            [&attachment_id],
            |row| row.get(0),
        )
        .map_err(|e| format!("Could not validate attachment: {e}"))?;
    if !exists {
        return Err("Document was removed before its text could be indexed.".into());
    }
    for item in pages {
        tx.execute(
            "DELETE FROM document_text WHERE attachment_id=?1 AND CAST(page AS INTEGER)=?2",
            params![attachment_id, item.page],
        )
        .map_err(|e| format!("Could not replace indexed page: {e}"))?;
        tx.execute(
            "INSERT INTO document_text (attachment_id,page,text) VALUES (?1,?2,?3)",
            params![attachment_id, item.page, item.text],
        )
        .map_err(|e| format!("Could not save indexed page: {e}"))?;
    }
    tx.commit()
        .map_err(|e| format!("Could not commit document text batch: {e}"))
}

#[tauri::command]
pub fn complete_document_text_index(
    db: State<'_, Database>,
    attachment_id: String,
    page_count: i32,
) -> Result<(), String> {
    if !(1..=1_000_000).contains(&page_count) {
        return Err("Document page count is outside the supported range.".into());
    }
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Database lock poisoned: {e}"))?;
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM attachments WHERE id=?1)",
            [&attachment_id],
            |row| row.get(0),
        )
        .map_err(|e| format!("Could not validate attachment: {e}"))?;
    if !exists {
        return Err("Document no longer exists.".into());
    }
    let indexed_pages: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM document_text WHERE attachment_id=?1 AND CAST(page AS INTEGER)>0",
            [&attachment_id],
            |row| row.get(0),
        )
        .map_err(|e| format!("Could not inspect indexed pages: {e}"))?;
    if indexed_pages < page_count as i64 {
        return Err("Document indexing cannot finish before every page is saved.".into());
    }
    conn.execute(
        "DELETE FROM document_text WHERE attachment_id=?1 AND CAST(page AS INTEGER)=-1",
        [&attachment_id],
    )
    .map_err(|e| format!("Could not replace document index marker: {e}"))?;
    conn.execute(
        "INSERT INTO document_text (attachment_id,page,text) VALUES (?1,-1,?2)",
        params![attachment_id, page_count.to_string()],
    )
    .map_err(|e| format!("Could not finish document text index: {e}"))?;
    Ok(())
}

#[tauri::command]
pub fn fail_document_text_index(
    db: State<'_, Database>,
    attachment_id: String,
    reason: String,
) -> Result<(), String> {
    let reason = reason.chars().take(200).collect::<String>();
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Database lock poisoned: {e}"))?;
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM attachments WHERE id=?1)",
            [&attachment_id],
            |row| row.get(0),
        )
        .map_err(|e| format!("Could not validate attachment: {e}"))?;
    if !exists {
        return Err("Document no longer exists.".into());
    }
    conn.execute(
        "DELETE FROM document_text WHERE attachment_id=?1 AND CAST(page AS INTEGER)=-2",
        [&attachment_id],
    )
    .map_err(|e| format!("Could not replace document index error: {e}"))?;
    conn.execute(
        "INSERT INTO document_text (attachment_id,page,text) VALUES (?1,-2,?2)",
        params![attachment_id, reason],
    )
    .map_err(|e| format!("Could not record document index error: {e}"))?;
    Ok(())
}

#[tauri::command]
pub fn get_attachment_details(
    db: State<'_, Database>,
    storage: State<'_, AttachmentStorage>,
    attachment_id: String,
) -> Result<AttachmentDetails, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    let att = AttachmentRepository::get_attachment(&conn, &attachment_id)?
        .ok_or_else(|| format!("Attachment {} not found", attachment_id))?;
    attachment_details_from(&conn, &storage, &att)
}

#[tauri::command]
pub fn update_attachment_metadata(
    db: State<'_, Database>,
    storage: State<'_, AttachmentStorage>,
    input: UpdateAttachmentMetadataInput,
) -> Result<AttachmentDetails, String> {
    let attachment_id = input.attachment_id.trim();
    if attachment_id.is_empty() {
        return Err("Attachment id is required".to_string());
    }
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    let existing = AttachmentRepository::get_attachment(&conn, attachment_id)?
        .ok_or_else(|| format!("Attachment {} not found", attachment_id))?;

    let title = input.title.trim();
    let title = if title.is_empty() {
        title_from_file_name(&existing.file_name)
    } else {
        title.to_string()
    };
    if title.chars().count() > EXPLICIT_METADATA_MAX_CHARS {
        return Err(format!(
            "Title must be {} characters or fewer",
            EXPLICIT_METADATA_MAX_CHARS
        ));
    }

    let author = input
        .author
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    if author
        .as_deref()
        .is_some_and(|value| value.chars().count() > EXPLICIT_METADATA_MAX_CHARS)
    {
        return Err(format!(
            "Author must be {} characters or fewer",
            EXPLICIT_METADATA_MAX_CHARS
        ));
    }

    let updated = AttachmentRepository::update_attachment_metadata(
        &conn,
        attachment_id,
        &title,
        author.as_deref(),
    )?;
    attachment_details_from(&conn, &storage, &updated)
}

#[tauri::command]
pub fn associate_attachment_with_record(
    db: State<'_, Database>,
    record_id: String,
    attachment_id: String,
) -> Result<(), String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    AttachmentRepository::associate_attachment(&conn, &record_id, &attachment_id)
}

#[tauri::command]
pub fn disassociate_attachment_from_record(
    db: State<'_, Database>,
    record_id: String,
    attachment_id: String,
) -> Result<bool, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    AttachmentRepository::disassociate_attachment(&conn, &record_id, &attachment_id)
}

#[tauri::command]
pub fn delete_attachment(
    db: State<'_, Database>,
    storage: State<'_, AttachmentStorage>,
    attachment_id: String,
) -> Result<bool, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    // Remove the managed file first so a failed physical delete leaves the
    // library row intact and retryable instead of orphaning the file on disk.
    let (relative_path, can_delete_physical) =
        AttachmentRepository::deletion_target(&conn, &attachment_id)?;

    if can_delete_physical {
        storage.delete_file(&relative_path)?;
    }

    AttachmentRepository::delete_attachment(&conn, &attachment_id)?;
    Ok(true)
}

#[tauri::command]
pub fn read_attachment_text(
    db: State<'_, Database>,
    storage: State<'_, AttachmentStorage>,
    attachment_id: String,
) -> Result<String, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    let att = AttachmentRepository::get_attachment(&conn, &attachment_id)?
        .ok_or_else(|| format!("Attachment {} not found", attachment_id))?;

    // Limit text reading to 2 MB to preserve memory
    storage.read_text(&att.storage_path, 2 * 1024 * 1024)
}

/// Word (.docx) and PowerPoint (.pptx) files as Markdown-style text, for the
/// Research Reader and the preview window.
#[tauri::command]
pub fn read_attachment_document_text(
    db: State<'_, Database>,
    storage: State<'_, AttachmentStorage>,
    attachment_id: String,
) -> Result<String, String> {
    let (file_name, storage_path) = {
        let conn = db
            .conn
            .lock()
            .map_err(|e| format!("Mutex lock error: {}", e))?;
        let att = AttachmentRepository::get_attachment(&conn, &attachment_id)?
            .ok_or_else(|| format!("Attachment {} not found", attachment_id))?;
        (att.file_name, att.storage_path)
    };
    let kind = super::office::OfficeKind::from_file_name(&file_name)
        .ok_or_else(|| format!("{} is not a Word or PowerPoint file.", file_name))?;

    const MAX_OFFICE_BYTES: usize = 100 * 1024 * 1024;
    let bytes = storage.read_bytes(&storage_path, MAX_OFFICE_BYTES + 1)?;
    if bytes.len() > MAX_OFFICE_BYTES {
        return Err("This file is larger than 100 MB, too large to show in Dace.".into());
    }
    super::office::office_to_markdown(kind, &bytes)
}

/// Reads a bounded, local document source for the rebuildable search index.
#[tauri::command]
pub fn read_document_text_for_index(
    db: State<'_, Database>,
    storage: State<'_, AttachmentStorage>,
    attachment_id: String,
) -> Result<String, String> {
    const MAX_INDEX_BYTES: usize = 100 * 1024 * 1024;
    let (file_name, storage_path) = {
        let conn = db
            .conn
            .lock()
            .map_err(|e| format!("Database lock poisoned: {e}"))?;
        let attachment = AttachmentRepository::get_attachment(&conn, &attachment_id)?
            .ok_or_else(|| format!("Attachment {attachment_id} not found"))?;
        (attachment.file_name, attachment.storage_path)
    };
    if !is_searchable_document(&file_name, "") {
        return Err("This document type is not supported by text indexing.".into());
    }
    if let Some(kind) = OfficeKind::from_file_name(&file_name) {
        let bytes = storage.read_bytes(&storage_path, MAX_INDEX_BYTES + 1)?;
        if bytes.len() > MAX_INDEX_BYTES {
            return Err("This document is larger than the 100 MB indexing limit.".into());
        }
        return office::office_to_markdown(kind, &bytes);
    }
    let bytes = storage.read_bytes(&storage_path, MAX_INDEX_BYTES + 1)?;
    if bytes.len() > MAX_INDEX_BYTES {
        return Err("This document is larger than the 100 MB indexing limit.".into());
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

#[tauri::command]
pub fn read_attachment_data_url(
    db: State<'_, Database>,
    storage: State<'_, AttachmentStorage>,
    attachment_id: String,
) -> Result<String, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    let att = AttachmentRepository::get_attachment(&conn, &attachment_id)?
        .ok_or_else(|| format!("Attachment {} not found", attachment_id))?;

    // Limit byte reading to 15 MB for in-app data URL viewing
    let bytes = storage.read_bytes(&att.storage_path, 15 * 1024 * 1024)?;
    let encoded = base64_encode(&bytes);
    Ok(format!("data:{};base64,{}", att.mime_type, encoded))
}

pub(super) fn read_raw_attachment_bytes(
    storage: &AttachmentStorage,
    storage_path: &str,
) -> Result<Vec<u8>, String> {
    const MAX_RAW_BYTES: usize = 500 * 1024 * 1024;
    let full_path = storage.resolve_path(storage_path)?;
    let metadata = std::fs::metadata(&full_path).map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            format!("Managed file does not exist on disk: {}", storage_path)
        } else {
            format!("Failed to inspect managed file: {}", e)
        }
    })?;
    if metadata.len() > MAX_RAW_BYTES as u64 {
        return Err("This file is larger than 500 MB, too large to open in Dace.".to_string());
    }
    storage.read_bytes(storage_path, MAX_RAW_BYTES)
}

#[tauri::command]
pub fn read_attachment_bytes(
    db: State<'_, Database>,
    storage: State<'_, AttachmentStorage>,
    attachment_id: String,
) -> Result<tauri::ipc::Response, String> {
    let storage_path = {
        let conn = db
            .conn
            .lock()
            .map_err(|e| format!("Mutex lock error: {}", e))?;
        let att = AttachmentRepository::get_attachment(&conn, &attachment_id)?
            .ok_or_else(|| format!("Attachment {} not found", attachment_id))?;
        att.storage_path
    };
    let bytes = read_raw_attachment_bytes(&storage, &storage_path)?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub fn open_attachment_in_system(
    app: AppHandle,
    db: State<'_, Database>,
    storage: State<'_, AttachmentStorage>,
    attachment_id: String,
) -> Result<(), String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    let att = AttachmentRepository::get_attachment(&conn, &attachment_id)?
        .ok_or_else(|| format!("Attachment {} not found", attachment_id))?;

    let full_path = storage.resolve_path(&att.storage_path)?;
    if !full_path.exists() {
        return Err(format!(
            "Managed file does not exist on disk: {}",
            att.storage_path
        ));
    }

    let path_str = full_path
        .to_str()
        .ok_or_else(|| "Invalid unicode in file path".to_string())?;

    app.opener()
        .open_path(path_str, None::<&str>)
        .map_err(|e| format!("Failed to open file in system application: {}", e))?;

    Ok(())
}

#[tauri::command]
pub fn list_library_sources(
    db: State<'_, Database>,
    storage: State<'_, AttachmentStorage>,
) -> Result<Vec<LibrarySource>, String> {
    let rows = {
        let conn = db
            .conn
            .lock()
            .map_err(|e| format!("Mutex lock error: {}", e))?;
        AttachmentRepository::list_library_sources(&conn)?
    };
    // Presence only: hashing every file here would stall large libraries. The
    // document details window still verifies the full fingerprint.
    Ok(rows
        .into_iter()
        .map(|(mut source, storage_path)| {
            source.file_exists = storage
                .resolve_path(&storage_path)
                .map(|path| path.exists())
                .unwrap_or(false);
            source
        })
        .collect())
}

#[derive(serde::Deserialize)]
pub struct UpdateSourceLibraryStateInput {
    pub attachment_id: String,
    pub status: Option<String>,
    /// Set when merely opening a document, so a finished one stays Done.
    #[serde(default)]
    pub keep_done: bool,
    pub page_count: Option<i64>,
    pub last_opened_at: Option<String>,
}

#[tauri::command]
pub fn update_source_library_state(
    db: State<'_, Database>,
    input: UpdateSourceLibraryStateInput,
) -> Result<(), String> {
    let conn = db
        .conn
        .lock()
        .map_err(|e| format!("Mutex lock error: {}", e))?;
    update_source_library_state_in(&conn, &input)
}

pub(super) fn update_source_library_state_in(
    conn: &rusqlite::Connection,
    input: &UpdateSourceLibraryStateInput,
) -> Result<(), String> {
    let attachment_id = input.attachment_id.trim();
    if attachment_id.is_empty() {
        return Err("Attachment id is required".to_string());
    }
    if let Some(status) = input.status.as_deref()
        && !matches!(status, "to_read" | "reading" | "done")
    {
        return Err("Status must be to_read, reading, or done".to_string());
    }
    if let Some(page_count) = input.page_count
        && page_count < 1
    {
        return Err("Page count must be at least 1".to_string());
    }

    let exists: bool = conn
        .query_row(
            "SELECT 1 FROM attachments WHERE id = ?1",
            rusqlite::params![attachment_id],
            |_| Ok(true),
        )
        .unwrap_or(false);
    if !exists {
        return Err(format!("Attachment {} not found", attachment_id));
    }

    if let Some(status) = input.status.as_deref() {
        conn.execute(
            "UPDATE attachments SET status = ?1, updated_at = ?2
             WHERE id = ?3 AND NOT (?4 AND status = 'done')",
            rusqlite::params![
                status,
                chrono::Utc::now().to_rfc3339(),
                attachment_id,
                input.keep_done
            ],
        )
        .map_err(|e| format!("Failed to update source status: {}", e))?;
    }
    if let Some(page_count) = input.page_count {
        conn.execute(
            "UPDATE attachments SET page_count = ?1, updated_at = ?2 WHERE id = ?3",
            rusqlite::params![page_count, chrono::Utc::now().to_rfc3339(), attachment_id],
        )
        .map_err(|e| format!("Failed to update page count: {}", e))?;
    }
    if let Some(last_opened_at) = input.last_opened_at.as_deref() {
        conn.execute(
            "UPDATE attachments SET last_opened_at = ?1, updated_at = ?2 WHERE id = ?3",
            rusqlite::params![
                last_opened_at,
                chrono::Utc::now().to_rfc3339(),
                attachment_id
            ],
        )
        .map_err(|e| format!("Failed to update last opened time: {}", e))?;
    }
    Ok(())
}
