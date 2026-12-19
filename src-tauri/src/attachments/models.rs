use serde::{Deserialize, Serialize};
use std::path::Path;

/// Derive a readable display title from a file name when a document carries no
/// embedded metadata: drop the extension, turn separators into spaces and
/// collapse runs of whitespace.
pub fn title_from_file_name(file_name: &str) -> String {
    let trimmed = file_name.trim();
    if trimmed.is_empty() {
        return "Untitled document".to_string();
    }
    let stem = Path::new(trimmed)
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(trimmed);
    let spaced: String = stem
        .chars()
        .map(|c| if c == '_' || c == '-' { ' ' } else { c })
        .collect();
    let collapsed = spaced.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() {
        trimmed.to_string()
    } else {
        collapsed
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Attachment {
    pub id: String,
    pub file_name: String,
    pub title: String,
    pub author: Option<String>,
    pub mime_type: String,
    pub file_size: i64,
    pub sha256_hash: String,
    pub storage_path: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AttachmentSummary {
    pub id: String,
    pub file_name: String,
    pub title: String,
    pub author: Option<String>,
    pub mime_type: String,
    pub file_size: i64,
    pub sha256_hash: String,
    pub created_at: String,
    pub record_count: i64,
    pub file_exists: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AttachmentDetails {
    pub id: String,
    pub file_name: String,
    pub title: String,
    pub author: Option<String>,
    pub mime_type: String,
    pub file_size: i64,
    pub sha256_hash: String,
    pub storage_path: String,
    pub created_at: String,
    pub updated_at: String,
    pub file_exists: bool,
    pub integrity_ok: bool,
    pub associated_records: Vec<String>,
    pub search_text_status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DocumentTextPage {
    pub page: i32,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DocumentIndexCandidate {
    pub attachment_id: String,
    pub file_name: String,
    pub mime_type: String,
    pub next_page: i32,
    pub is_pdf: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DocumentIndexProgress {
    pub completed: i64,
    pub total: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LibrarySource {
    pub id: String,
    pub file_name: String,
    pub title: String,
    pub author: Option<String>,
    pub tags: Vec<String>,
    pub mime_type: String,
    pub file_size: i64,
    pub sha256_hash: String,
    pub created_at: String,
    pub record_count: i64,
    pub status: String,
    pub page_count: Option<i64>,
    pub last_opened_at: Option<String>,
    pub last_page: Option<i64>,
    pub progress_percent: Option<f64>,
    pub highlight_count: i64,
    pub file_exists: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateAttachmentMetadataInput {
    pub attachment_id: String,
    pub title: String,
    pub author: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportAttachmentResult {
    pub attachment: AttachmentSummary,
    pub is_duplicate: bool,
    pub associated_record_id: Option<String>,
}

#[derive(Debug, Clone)]
pub struct StoredFileInfo {
    pub relative_path: String,
    pub sha256_hash: String,
    pub file_size: u64,
    pub was_deduplicated: bool,
}
