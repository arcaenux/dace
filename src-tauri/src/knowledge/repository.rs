use super::models::LinkSuggestionItem;
use super::models::{
    CreateRecordPayload, CreateRelationshipPayload, GraphEdge, GraphNode, KnowledgeGraphData,
    KnowledgeRecord, KnowledgeRecordSummary, MentionedInItem, RecordRelationshipItem,
    RecordRelationshipsResponse, TagItem, UpdateRecordPayload,
};
use rusqlite::{Connection, OptionalExtension, Result, Transaction, params};
use uuid::Uuid;

pub struct KnowledgeRepository;

impl KnowledgeRepository {
    fn clean_aliases(aliases: Option<Vec<String>>) -> Result<Vec<String>, String> {
        let mut result = Vec::new();
        for alias in aliases.unwrap_or_default() {
            let alias = alias.split_whitespace().collect::<Vec<_>>().join(" ");
            if alias.is_empty() {
                continue;
            }
            if alias.chars().count() > 120 {
                return Err("Aliases must be 120 characters or fewer".into());
            }
            if !result
                .iter()
                .any(|existing: &String| existing.eq_ignore_ascii_case(&alias))
            {
                result.push(alias);
            }
        }
        if result.len() > 30 {
            return Err("A note can have at most 30 aliases".into());
        }
        Ok(result)
    }

    fn get_aliases(conn: &Connection, record_id: &str) -> Result<Vec<String>, String> {
        let raw: String = conn
            .query_row(
                "SELECT aliases FROM records WHERE id=?1",
                params![record_id],
                |row| row.get(0),
            )
            .map_err(|e| format!("Failed to read note aliases: {e}"))?;
        Ok(serde_json::from_str(&raw).unwrap_or_default())
    }

    fn fold_for_link_match(value: &str) -> String {
        let mut folded = String::with_capacity(value.len());
        for lower in value.chars().flat_map(char::to_lowercase) {
            let replacement = match lower {
                'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' | 'ā' | 'ă' | 'ą' => "a",
                'æ' => "ae",
                'ç' | 'ć' | 'č' | 'ĉ' | 'ċ' => "c",
                'ď' | 'đ' => "d",
                'è' | 'é' | 'ê' | 'ë' | 'ē' | 'ĕ' | 'ė' | 'ę' | 'ě' => "e",
                'ĝ' | 'ğ' | 'ġ' | 'ģ' => "g",
                'ĥ' | 'ħ' => "h",
                'ì' | 'í' | 'î' | 'ï' | 'ĩ' | 'ī' | 'ĭ' | 'į' | 'ı' => "i",
                'ĵ' => "j",
                'ķ' | 'ĸ' => "k",
                'ĺ' | 'ļ' | 'ľ' | 'ŀ' | 'ł' => "l",
                'ñ' | 'ń' | 'ņ' | 'ň' | 'ŋ' => "n",
                'ò' | 'ó' | 'ô' | 'õ' | 'ö' | 'ø' | 'ō' | 'ŏ' | 'ő' => "o",
                'œ' => "oe",
                'ŕ' | 'ŗ' | 'ř' => "r",
                'ś' | 'ŝ' | 'ş' | 'š' => "s",
                'ß' => "ss",
                'ť' | 'ţ' | 'ŧ' => "t",
                'ù' | 'ú' | 'û' | 'ü' | 'ũ' | 'ū' | 'ŭ' | 'ů' | 'ű' | 'ų' => "u",
                'ŵ' => "w",
                'ý' | 'ÿ' | 'ŷ' => "y",
                'ź' | 'ż' | 'ž' => "z",
                '\u{0300}'..='\u{036f}' => "",
                _ => {
                    folded.push(lower);
                    continue;
                }
            };
            folded.push_str(replacement);
        }
        folded
    }

    fn prose_without_code_or_links(content: &str) -> String {
        let mut output = String::with_capacity(content.len());
        let mut fenced = false;
        for line in content.lines() {
            let trimmed = line.trim_start();
            if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
                fenced = !fenced;
                output.push('\n');
                continue;
            }
            if fenced {
                continue;
            }
            let chars: Vec<char> = line.chars().collect();
            let mut index = 0;
            let mut inline_code = false;
            while index < chars.len() {
                if chars[index] == '`' {
                    inline_code = !inline_code;
                    index += 1;
                    continue;
                }
                if inline_code {
                    index += 1;
                    continue;
                }
                if chars[index..].starts_with(&['[', '[']) {
                    while index < chars.len() && !chars[index..].starts_with(&[']', ']']) {
                        index += 1;
                    }
                    index = (index + 2).min(chars.len());
                    continue;
                }
                if chars[index] == '[' {
                    let mut close = index + 1;
                    while close < chars.len() && chars[close] != ']' {
                        close += 1;
                    }
                    if close + 1 < chars.len() && chars[close + 1] == '(' {
                        while close < chars.len() && chars[close] != ')' {
                            close += 1;
                        }
                        index = (close + 1).min(chars.len());
                        continue;
                    }
                }
                output.push(chars[index]);
                index += 1;
            }
            output.push('\n');
        }
        output
    }

    fn contains_whole_word_phrase(content: &str, phrase: &str) -> bool {
        if phrase.chars().count() < 4 {
            return false;
        }
        let haystack = Self::fold_for_link_match(&Self::prose_without_code_or_links(content));
        let needle = Self::fold_for_link_match(phrase);
        if needle.is_empty() {
            return false;
        }
        haystack.match_indices(&needle).any(|(start, matched)| {
            let end = start + matched.len();
            let before = haystack[..start].chars().next_back();
            let after = haystack[end..].chars().next();
            !before.is_some_and(|character| character.is_alphanumeric() || character == '_')
                && !after.is_some_and(|character| character.is_alphanumeric() || character == '_')
        })
    }

    fn has_link_between(conn: &Connection, from_id: &str, to_id: &str) -> Result<bool, String> {
        conn.query_row(
            "SELECT EXISTS(
                SELECT 1 FROM note_links WHERE (from_id=?1 AND to_id=?2) OR (from_id=?2 AND to_id=?1)
                UNION ALL
                SELECT 1 FROM record_relationships WHERE (source_id=?1 AND target_id=?2) OR (source_id=?2 AND target_id=?1)
            )",
            params![from_id, to_id],
            |row| row.get(0),
        ).map_err(|e| format!("Failed to check existing note links: {e}"))
    }

    pub fn update_record_aliases(
        conn: &Connection,
        record_id: &str,
        aliases: Vec<String>,
    ) -> Result<Vec<String>, String> {
        let clean = Self::clean_aliases(Some(aliases))?;
        let encoded = serde_json::to_string(&clean)
            .map_err(|e| format!("Could not encode note aliases: {e}"))?;
        let updated = conn
            .execute(
                "UPDATE records SET aliases=?1, updated_at=?2 WHERE id=?3",
                params![encoded, chrono::Utc::now().to_rfc3339(), record_id],
            )
            .map_err(|e| format!("Failed to save note aliases: {e}"))?;
        if updated == 0 {
            return Err("Note not found".into());
        }
        Ok(clean)
    }

    pub fn refresh_link_suggestions(
        conn: &mut Connection,
        record_id: &str,
        mode: &str,
    ) -> Result<(), String> {
        if mode == "off" {
            return Ok(());
        }
        let content: String = conn
            .query_row(
                "SELECT content FROM records WHERE id=?1",
                params![record_id],
                |row| row.get(0),
            )
            .map_err(|e| format!("Could not load saved note for link suggestions: {e}"))?;
        let mut candidates: std::collections::HashMap<String, (i64, String, f64)> =
            std::collections::HashMap::new();
        let mut stmt = conn
            .prepare("SELECT id,title,aliases FROM records WHERE id != ?1")
            .map_err(|e| e.to_string())?;
        let notes = stmt
            .query_map(params![record_id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        drop(stmt);
        let prose = Self::prose_without_code_or_links(&content);
        for (target_id, target_title, aliases_raw) in &notes {
            let aliases: Vec<String> = serde_json::from_str(aliases_raw).unwrap_or_default();
            let exact_title_match = Self::contains_whole_word_phrase(&prose, target_title);
            let alias_match = aliases
                .iter()
                .any(|term| Self::contains_whole_word_phrase(&prose, term));
            if (exact_title_match || alias_match)
                && !Self::has_link_between(conn, record_id, target_id)?
            {
                if mode == "auto-link" {
                    if exact_title_match {
                        conn.execute("INSERT OR IGNORE INTO record_relationships (id,source_id,target_id,relation_type,description,created_at) VALUES (?1,?2,?3,'related_to',?4,?5)", params![Uuid::new_v4().to_string(),record_id,target_id,format!("Auto-linked title mention: {target_title}"),chrono::Utc::now().to_rfc3339()])
                            .map_err(|e| format!("Failed to create exact title link: {e}"))?;
                    } else {
                        candidates.insert(
                            target_id.clone(),
                            (1, format!("mentions {target_title}"), 0.95),
                        );
                    }
                } else {
                    candidates.insert(
                        target_id.clone(),
                        (1, format!("mentions {target_title}"), 0.95),
                    );
                }
            }
        }

        let structured_queries = [
            ("same document", 0.75, "SELECT DISTINCT other.id FROM records other WHERE other.id != ?1 AND (
                (EXISTS(SELECT 1 FROM record_attachments a JOIN record_attachments b ON a.attachment_id=b.attachment_id WHERE a.record_id=?1 AND b.record_id=other.id)) OR
                (EXISTS(SELECT 1 FROM records a JOIN records b ON a.source_id=b.source_id WHERE a.id=?1 AND b.id=other.id AND a.source_id IS NOT NULL)) OR
                (EXISTS(SELECT 1 FROM record_tags a JOIN tags ta ON ta.id=a.tag_id JOIN record_tags b ON b.record_id=other.id JOIN tags tb ON tb.id=b.tag_id WHERE a.record_id=?1 AND ta.name LIKE 'reader-note:%' AND ta.name=tb.name)))"),
            ("same group", 0.65, "SELECT DISTINCT other.item_id FROM collection_items current JOIN collection_items other ON current.collection_id=other.collection_id WHERE current.item_type='note' AND other.item_type='note' AND current.item_id=?1 AND other.item_id != ?1"),
            ("quotes same highlight", 0.60, "SELECT DISTINCT other.record_id FROM highlight_records current JOIN highlight_records other ON current.highlight_id=other.highlight_id WHERE current.record_id=?1 AND other.record_id != ?1"),
        ];
        for (reason, score, query) in structured_queries {
            let mut stmt = conn
                .prepare(query)
                .map_err(|e| format!("Could not inspect related notes: {e}"))?;
            let ids = stmt
                .query_map(params![record_id], |row| row.get::<_, String>(0))
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?;
            for target_id in ids {
                if Self::has_link_between(conn, record_id, &target_id)? {
                    continue;
                }
                candidates
                    .entry(target_id)
                    .or_insert_with(|| (3, reason.to_string(), score));
            }
        }

        let tx = conn
            .transaction()
            .map_err(|e| format!("Suggestion transaction failed: {e}"))?;
        tx.execute(
            "DELETE FROM link_suggestions WHERE from_id=?1 AND state='suggested'",
            params![record_id],
        )
        .map_err(|e| e.to_string())?;
        let now = chrono::Utc::now().to_rfc3339();
        for (target_id, (layer, reason, score)) in candidates {
            if Self::has_link_between(&tx, record_id, &target_id)? {
                continue;
            }
            let pair_exists: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM link_suggestions WHERE (from_id=?1 AND to_id=?2) OR (from_id=?2 AND to_id=?1))
                    OR EXISTS(SELECT 1 FROM semantic_link_suggestions WHERE state='suggested' AND ((from_id=?1 AND to_id=?2) OR (from_id=?2 AND to_id=?1)))",
                params![record_id, target_id],
                |row| row.get(0),
            ).map_err(|e| format!("Could not check existing suggestion pair: {e}"))?;
            if pair_exists {
                continue;
            }
            tx.execute("INSERT INTO link_suggestions (from_id,to_id,layer,reason,score,state,updated_at) VALUES (?1,?2,?3,?4,?5,'suggested',?6)
                ON CONFLICT(from_id,to_id) DO UPDATE SET layer=excluded.layer,reason=excluded.reason,score=excluded.score,updated_at=excluded.updated_at WHERE link_suggestions.state='suggested'", params![record_id,target_id,layer,reason,score,now])
                .map_err(|e| format!("Could not store link suggestion: {e}"))?;
        }
        tx.commit()
            .map_err(|e| format!("Could not save link suggestions: {e}"))
    }

    pub fn list_link_suggestions(
        conn: &Connection,
        record_id: &str,
    ) -> Result<Vec<LinkSuggestionItem>, String> {
        let mut stmt = conn.prepare("SELECT s.from_id,s.to_id,f.title,t.title,t.content,s.layer,s.reason,s.score,s.state FROM link_suggestions s JOIN records f ON f.id=s.from_id JOIN records t ON t.id=s.to_id WHERE (s.from_id=?1 OR s.to_id=?1) AND s.state='suggested' ORDER BY s.score DESC,t.title COLLATE NOCASE")
            .map_err(|e| format!("Could not load related notes: {e}"))?;
        let rows = stmt
            .query_map(params![record_id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, i64>(5)?,
                    row.get::<_, String>(6)?,
                    row.get::<_, f64>(7)?,
                    row.get::<_, String>(8)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        let mut result = Vec::new();
        let mut seen_pairs = std::collections::HashSet::new();
        for row in rows {
            let (from_id, to_id, from_title, to_title, content, layer, reason, score, state) =
                row.map_err(|e| e.to_string())?;
            let pair = if from_id <= to_id {
                (from_id.clone(), to_id.clone())
            } else {
                (to_id.clone(), from_id.clone())
            };
            seen_pairs.insert(pair);
            result.push(LinkSuggestionItem {
                from_id,
                to_id,
                from_title,
                to_title,
                preview: Self::make_preview(&content),
                layer,
                reason,
                score,
                state,
            });
        }
        let mut semantic = conn
            .prepare(
                "SELECT s.from_id,s.to_id,f.title,t.title,t.content,s.score,s.state
             FROM semantic_link_suggestions s
             JOIN records f ON f.id=s.from_id JOIN records t ON t.id=s.to_id
             WHERE (s.from_id=?1 OR s.to_id=?1) AND s.state='suggested'
             ORDER BY s.score DESC,t.title COLLATE NOCASE",
            )
            .map_err(|e| format!("Could not load semantic note links: {e}"))?;
        let semantic_rows = semantic
            .query_map(params![record_id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, f64>(5)?,
                    row.get::<_, String>(6)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        for row in semantic_rows {
            let (from_id, to_id, from_title, to_title, content, score, state) =
                row.map_err(|e| e.to_string())?;
            let pair = if from_id <= to_id {
                (from_id.clone(), to_id.clone())
            } else {
                (to_id.clone(), from_id.clone())
            };
            if !seen_pairs.insert(pair) {
                continue;
            }
            result.push(LinkSuggestionItem {
                from_id,
                to_id,
                from_title,
                to_title,
                preview: Self::make_preview(&content),
                layer: 2,
                reason: "similar meaning".into(),
                score,
                state,
            });
        }
        Ok(result)
    }

    pub fn set_link_suggestion_state(
        conn: &mut Connection,
        from_id: &str,
        to_id: &str,
        state: &str,
        relation_type: Option<&str>,
    ) -> Result<(), String> {
        if !matches!(state, "accepted" | "dismissed") {
            return Err("Invalid link suggestion action".into());
        }
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let now = chrono::Utc::now().to_rfc3339();
        let changed=tx.execute("UPDATE link_suggestions SET state=?1,updated_at=?2 WHERE from_id=?3 AND to_id=?4 AND state='suggested'",params![state,now,from_id,to_id]).map_err(|e|e.to_string())?;
        let semantic_changed = tx.execute(
            "UPDATE semantic_link_suggestions SET state=?1,updated_at=?2 WHERE from_id=?3 AND to_id=?4 AND state='suggested'",
            params![state, now, from_id, to_id],
        ).map_err(|e| e.to_string())?;
        if changed == 0 && semantic_changed == 0 {
            return Err("This suggestion is no longer available".into());
        }
        if state == "accepted" {
            let relation_type = relation_type.unwrap_or("related_to").trim().to_lowercase();
            if !matches!(
                relation_type.as_str(),
                "related_to"
                    | "builds_on"
                    | "depends_on"
                    | "explains"
                    | "example_of"
                    | "part_of"
                    | "contrasts_with"
                    | "applies_to"
            ) {
                return Err("Invalid relationship type".into());
            }
            tx.execute("INSERT OR IGNORE INTO record_relationships (id,source_id,target_id,relation_type,description,created_at) VALUES (?1,?2,?3,?4,NULL,?5)",params![Uuid::new_v4().to_string(),from_id,to_id,relation_type,chrono::Utc::now().to_rfc3339()]).map_err(|e|format!("Could not create note connection: {e}"))?;
        }
        tx.commit()
            .map_err(|e| format!("Could not save suggestion decision: {e}"))
    }

    fn sentence_around(content: &str, target_title: &str) -> String {
        let needle = format!("[[{}]]", target_title);
        let Some(position) = content.find(&needle) else {
            return content.trim().chars().take(240).collect();
        };
        let start = content[..position]
            .rfind(['.', '!', '?', '\n'])
            .map(|index| index + 1)
            .unwrap_or(0);
        let end = content[position + needle.len()..]
            .find(['.', '!', '?', '\n'])
            .map(|index| position + needle.len() + index + 1)
            .unwrap_or(content.len());
        content[start..end].trim().chars().take(400).collect()
    }

    fn get_record_kind(conn: &Connection, id: &str) -> Result<(String, Option<String>), String> {
        conn.query_row(
            "SELECT kind, source_id FROM records WHERE id = ?1",
            params![id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|e| format!("Failed to read note kind: {}", e))
    }

    fn clean_kind(kind: Option<String>) -> Result<String, String> {
        let kind = kind.unwrap_or_else(|| "note".to_string());
        if matches!(kind.as_str(), "note" | "source_note" | "concept" | "inbox") {
            Ok(kind)
        } else {
            Err("Note kind must be note, source_note, concept, or inbox".to_string())
        }
    }

    fn rebuild_note_links(
        tx: &Transaction<'_>,
        from_id: &str,
        content: &str,
        created_at: &str,
    ) -> Result<(), String> {
        tx.execute(
            "DELETE FROM note_links WHERE from_id = ?1",
            params![from_id],
        )
        .map_err(|e| format!("Failed to rebuild note links: {}", e))?;
        let mut offset = 0;
        while let Some(open_rel) = content[offset..].find("[[") {
            let open = offset + open_rel;
            let title_start = open + 2;
            let Some(close_rel) = content[title_start..].find("]]") else {
                break;
            };
            let close = title_start + close_rel;
            let title = content[title_start..close].trim();
            if !title.is_empty() {
                let target_id: Option<String> = tx
                    .query_row(
                        "SELECT id FROM records WHERE title = ?1 COLLATE NOCASE AND id != ?2
                         ORDER BY updated_at DESC, id ASC LIMIT 1",
                        params![title, from_id],
                        |row| row.get(0),
                    )
                    .optional()
                    .map_err(|e| format!("Failed to resolve note link: {}", e))?;
                if let Some(target_id) = target_id {
                    tx.execute(
                        "INSERT OR IGNORE INTO note_links (from_id, to_id, created_at)
                         VALUES (?1, ?2, ?3)",
                        params![from_id, target_id, created_at],
                    )
                    .map_err(|e| format!("Failed to save note link: {}", e))?;
                }
            }
            offset = close + 2;
        }
        Ok(())
    }

    fn rebuild_links_to_created_note(
        tx: &Transaction<'_>,
        target_id: &str,
        title: &str,
        created_at: &str,
    ) -> Result<(), String> {
        let marker = format!("[[{}]]", title);
        let mut stmt = tx
            .prepare("SELECT id, content FROM records WHERE id != ?1 AND instr(lower(content), lower(?2)) > 0")
            .map_err(|e| format!("Failed to find notes mentioning the new note: {}", e))?;
        let rows = stmt
            .query_map(params![target_id, marker], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|e| format!("Failed to find notes mentioning the new note: {}", e))?;
        let mut sources = Vec::new();
        for row in rows {
            sources.push(row.map_err(|e| format!("Failed to read note mention: {}", e))?);
        }
        drop(stmt);
        for (source_id, content) in sources {
            Self::rebuild_note_links(tx, &source_id, &content, created_at)?;
        }
        Ok(())
    }

    pub fn find_source_note(
        conn: &Connection,
        attachment_id: &str,
    ) -> Result<Option<KnowledgeRecord>, String> {
        let id: Option<String> = conn
            .query_row(
                "SELECT id FROM records WHERE kind = 'source_note' AND source_id = ?1
                 ORDER BY updated_at DESC LIMIT 1",
                params![attachment_id.trim()],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| format!("Failed to find source note: {}", e))?;
        match id {
            Some(id) => Self::get_record(conn, &id),
            None => Ok(None),
        }
    }

    pub fn append_inbox_line(
        conn: &mut Connection,
        line: &str,
        has_fts5: bool,
    ) -> Result<KnowledgeRecord, String> {
        let line = line.trim();
        if line.is_empty() {
            return Err("Write something to add to Inbox".to_string());
        }
        let tx = conn
            .transaction()
            .map_err(|e| format!("Transaction error: {}", e))?;
        let existing: Option<(String, String)> = tx
            .query_row(
                "SELECT id, content FROM records WHERE kind = 'inbox' LIMIT 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(|e| format!("Failed to find Inbox note: {}", e))?;
        let now = chrono::Utc::now().to_rfc3339();
        let id = if let Some((id, content)) = existing {
            let next_content = if content.is_empty() {
                line.to_string()
            } else {
                format!("{}\n{}", content.trim_end(), line)
            };
            tx.execute(
                "UPDATE records SET content = ?1, updated_at = ?2 WHERE id = ?3",
                params![next_content, now, id],
            )
            .map_err(|e| format!("Failed to add line to Inbox: {}", e))?;
            if has_fts5 {
                let _ = tx.execute("DELETE FROM records_fts WHERE record_id = ?1", params![id]);
                let _ = tx.execute(
                    "INSERT INTO records_fts (record_id, title, content) VALUES (?1, 'Inbox', ?2)",
                    params![id, next_content],
                );
            }
            Self::rebuild_note_links(&tx, &id, &next_content, &now)?;
            id
        } else {
            let id = Uuid::new_v4().to_string();
            tx.execute(
                "INSERT INTO records (id, title, content, created_at, updated_at, kind)
                 VALUES (?1, 'Inbox', ?2, ?3, ?3, 'inbox')",
                params![id, line, now],
            )
            .map_err(|e| format!("Failed to create Inbox note: {}", e))?;
            if has_fts5 {
                let _ = tx.execute(
                    "INSERT INTO records_fts (record_id, title, content) VALUES (?1, 'Inbox', ?2)",
                    params![id, line],
                );
            }
            Self::rebuild_note_links(&tx, &id, line, &now)?;
            id
        };
        tx.commit()
            .map_err(|e| format!("Failed to save Inbox line: {}", e))?;
        Self::get_record(conn, &id)?.ok_or_else(|| "Inbox note could not be reloaded".to_string())
    }

    pub fn count_title_mentions(conn: &Connection, title: &str) -> Result<i64, String> {
        let mut stmt = conn
            .prepare("SELECT content FROM records")
            .map_err(|e| format!("Failed to inspect note links: {}", e))?;
        let rows = stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|e| format!("Failed to inspect note links: {}", e))?;
        let mut count = 0;
        for row in rows {
            let content = row.map_err(|e| format!("Failed to read note content: {}", e))?;
            let mut offset = 0;
            while let Some(open_rel) = content[offset..].find("[[") {
                let open = offset + open_rel;
                let title_start = open + 2;
                let Some(close_rel) = content[title_start..].find("]]") else {
                    break;
                };
                let close = title_start + close_rel;
                if content[title_start..close]
                    .trim()
                    .eq_ignore_ascii_case(title.trim())
                {
                    count += 1;
                }
                offset = close + 2;
            }
        }
        Ok(count)
    }

    pub fn rename_title_mentions(
        conn: &mut Connection,
        old_title: &str,
        new_title: &str,
        has_fts5: bool,
    ) -> Result<Vec<KnowledgeRecord>, String> {
        let old_clean = old_title.trim();
        let new_clean = new_title.trim();
        if old_clean.is_empty() || new_clean.is_empty() {
            return Err("Both note titles are required".to_string());
        }
        let tx = conn
            .transaction()
            .map_err(|e| format!("Transaction error: {}", e))?;
        let mut stmt = tx
            .prepare("SELECT id, content, title FROM records")
            .map_err(|e| format!("Failed to read notes: {}", e))?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(|e| format!("Failed to read notes: {}", e))?;
        let mut notes = Vec::new();
        for row in rows {
            notes.push(row.map_err(|e| format!("Failed to read note: {}", e))?);
        }
        drop(stmt);
        let now = chrono::Utc::now().to_rfc3339();
        let mut changed_ids = Vec::new();
        for (id, content, title) in notes {
            let replaced = replace_wiki_title(&content, old_clean, new_clean);
            if replaced == content {
                continue;
            }
            tx.execute(
                "UPDATE records SET content = ?1, updated_at = ?2 WHERE id = ?3",
                params![replaced, now, id],
            )
            .map_err(|e| format!("Failed to update note links: {}", e))?;
            if has_fts5 {
                let _ = tx.execute("DELETE FROM records_fts WHERE record_id = ?1", params![id]);
                let _ = tx.execute(
                    "INSERT INTO records_fts (record_id, title, content) VALUES (?1, ?2, ?3)",
                    params![id, title, replaced],
                );
            }
            Self::rebuild_note_links(&tx, &id, &replaced, &now)?;
            changed_ids.push(id);
        }
        tx.commit()
            .map_err(|e| format!("Failed to save renamed note links: {}", e))?;
        changed_ids
            .iter()
            .map(|id| {
                Self::get_record(conn, id)?
                    .ok_or_else(|| "Updated note could not be reloaded".to_string())
            })
            .collect()
    }

    pub fn list_mentioned_in(
        conn: &Connection,
        record_id: &str,
    ) -> Result<Vec<MentionedInItem>, String> {
        let target_title: String = conn
            .query_row(
                "SELECT title FROM records WHERE id = ?1",
                params![record_id],
                |row| row.get(0),
            )
            .map_err(|e| format!("Failed to find mentioned note: {}", e))?;
        let mut out = Vec::new();
        let mut stmt = conn
            .prepare("SELECT r.id, r.title, r.content FROM note_links l JOIN records r ON r.id = l.from_id WHERE l.to_id = ?1 ORDER BY r.title COLLATE NOCASE")
            .map_err(|e| format!("Failed to read note mentions: {}", e))?;
        let rows = stmt
            .query_map(params![record_id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(|e| format!("Failed to read note mentions: {}", e))?;
        for row in rows {
            let (id, title, content) = row.map_err(|e| e.to_string())?;
            out.push(MentionedInItem {
                id,
                title,
                sentence: Self::sentence_around(&content, &target_title),
                link_kind: "note".to_string(),
            });
        }
        let mut stmt = conn
            .prepare("SELECT r.id, r.title, COALESCE(NULLIF(rel.description, ''), rel.relation_type) FROM record_relationships rel JOIN records r ON r.id = rel.source_id WHERE rel.target_id = ?1 ORDER BY r.title COLLATE NOCASE")
            .map_err(|e| format!("Failed to read typed mentions: {}", e))?;
        let rows = stmt
            .query_map(params![record_id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(|e| format!("Failed to read typed mentions: {}", e))?;
        for row in rows {
            let (id, title, sentence) = row.map_err(|e| e.to_string())?;
            out.push(MentionedInItem {
                id,
                title,
                sentence,
                link_kind: "typed".to_string(),
            });
        }
        Ok(out)
    }

    pub fn create_record(
        conn: &mut Connection,
        payload: CreateRecordPayload,
        has_fts5: bool,
    ) -> Result<KnowledgeRecord, String> {
        let record_id = Uuid::new_v4().to_string();
        let now = chrono::Utc::now().to_rfc3339();

        let tx = conn
            .transaction()
            .map_err(|e| format!("Transaction error: {}", e))?;

        let kind = Self::clean_kind(payload.kind)?;
        let source_id = payload
            .source_id
            .map(|id| id.trim().to_string())
            .filter(|id| !id.is_empty());
        let aliases = Self::clean_aliases(payload.aliases)?;
        let aliases_json = serde_json::to_string(&aliases)
            .map_err(|e| format!("Could not encode note aliases: {e}"))?;
        if kind == "source_note" {
            if let Some(id) = source_id.as_deref() {
                let exists: bool = tx
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM attachments WHERE id = ?1)",
                        params![id],
                        |row| row.get(0),
                    )
                    .map_err(|e| format!("Failed to validate source document: {}", e))?;
                if !exists {
                    return Err("Source document does not exist".to_string());
                }
            }
        } else if source_id.is_some() {
            return Err("Only a source note can reference a source document".to_string());
        }

        // 1. Insert Record
        tx.execute(
            "INSERT INTO records (id, title, content, created_at, updated_at, kind, source_id, aliases) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![record_id, payload.title.trim(), payload.content, now, now, kind, source_id, aliases_json],
        ).map_err(|e| format!("Failed to insert record: {}", e))?;

        // 2. Insert into FTS5 index if enabled
        if has_fts5 {
            let _ = tx.execute(
                "INSERT INTO records_fts (record_id, title, content) VALUES (?1, ?2, ?3)",
                params![record_id, payload.title.trim(), payload.content],
            );
        }

        Self::rebuild_note_links(&tx, &record_id, &payload.content, &now)?;
        Self::rebuild_links_to_created_note(&tx, &record_id, payload.title.trim(), &now)?;

        // 3. Process Tags
        let mut final_tags = Vec::new();
        if let Some(tags) = payload.tags {
            for raw_tag in tags {
                let tag_name = raw_tag.trim().to_lowercase();
                if tag_name.is_empty() {
                    continue;
                }

                // Get or create tag
                let tag_id: String = match tx.query_row(
                    "SELECT id FROM tags WHERE name = ?1",
                    params![tag_name],
                    |row| row.get(0),
                ) {
                    Ok(id) => id,
                    Err(_) => {
                        let new_id = Uuid::new_v4().to_string();
                        tx.execute(
                            "INSERT INTO tags (id, name, created_at) VALUES (?1, ?2, ?3)",
                            params![new_id, tag_name, now],
                        )
                        .map_err(|e| format!("Failed to insert tag: {}", e))?;
                        new_id
                    }
                };

                // Link tag to record
                tx.execute(
                    "INSERT OR IGNORE INTO record_tags (record_id, tag_id) VALUES (?1, ?2)",
                    params![record_id, tag_id],
                )
                .map_err(|e| format!("Failed to link record and tag: {}", e))?;

                if !final_tags.contains(&tag_name) {
                    final_tags.push(tag_name);
                }
            }
        }

        tx.commit().map_err(|e| format!("Commit error: {}", e))?;

        Ok(KnowledgeRecord {
            id: record_id,
            title: payload.title.trim().to_string(),
            content: payload.content,
            created_at: now.clone(),
            updated_at: now,
            tags: final_tags,
            kind,
            source_id,
            aliases,
        })
    }

    pub fn get_record(conn: &Connection, id: &str) -> Result<Option<KnowledgeRecord>, String> {
        let mut stmt = conn
            .prepare("SELECT id, title, content, created_at, updated_at, kind, source_id, aliases FROM records WHERE id = ?1")
            .map_err(|e| format!("Statement error: {}", e))?;

        let record_result = stmt.query_row(params![id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, Option<String>>(6)?,
                row.get::<_, String>(7)?,
            ))
        });

        match record_result {
            Ok((id, title, content, created_at, updated_at, kind, source_id, aliases_raw)) => {
                let tags = Self::get_tags_for_record(conn, &id)?;
                let aliases = serde_json::from_str(&aliases_raw).unwrap_or_default();
                Ok(Some(KnowledgeRecord {
                    id,
                    title,
                    content,
                    created_at,
                    updated_at,
                    tags,
                    kind,
                    source_id,
                    aliases,
                }))
            }
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(e) => Err(format!("Query error: {}", e)),
        }
    }

    pub fn list_records(
        conn: &Connection,
        tag_filter: Option<String>,
        limit: Option<i64>,
        offset: Option<i64>,
    ) -> Result<Vec<KnowledgeRecordSummary>, String> {
        let lim = limit.unwrap_or(200);
        let off = offset.unwrap_or(0);

        let query = if tag_filter.is_some() {
            "SELECT DISTINCT r.id, r.title, r.content, r.created_at, r.updated_at
             FROM records r
             JOIN record_tags rt ON r.id = rt.record_id
             JOIN tags t ON rt.tag_id = t.id
             WHERE t.name = ?1
             ORDER BY r.updated_at DESC
             LIMIT ?2 OFFSET ?3"
        } else {
            "SELECT r.id, r.title, r.content, r.created_at, r.updated_at
             FROM records r
             ORDER BY r.updated_at DESC
             LIMIT ?1 OFFSET ?2"
        };

        let mut summaries = Vec::new();

        if let Some(ref tag) = tag_filter {
            let mut stmt = conn.prepare(query).map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![tag.to_lowercase(), lim, off], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, String>(4)?,
                    ))
                })
                .map_err(|e| e.to_string())?;

            for item in rows {
                let (id, title, content, created_at, updated_at) =
                    item.map_err(|e| e.to_string())?;
                let preview = Self::make_preview(&content);
                let tags = Self::get_tags_for_record(conn, &id)?;
                let (kind, source_id) = Self::get_record_kind(conn, &id)?;
                let aliases = Self::get_aliases(conn, &id)?;
                summaries.push(KnowledgeRecordSummary {
                    id,
                    title,
                    preview,
                    created_at,
                    updated_at,
                    tags,
                    kind,
                    source_id,
                    aliases,
                });
            }
        } else {
            let mut stmt = conn.prepare(query).map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![lim, off], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, String>(4)?,
                    ))
                })
                .map_err(|e| e.to_string())?;

            for item in rows {
                let (id, title, content, created_at, updated_at) =
                    item.map_err(|e| e.to_string())?;
                let preview = Self::make_preview(&content);
                let tags = Self::get_tags_for_record(conn, &id)?;
                let (kind, source_id) = Self::get_record_kind(conn, &id)?;
                let aliases = Self::get_aliases(conn, &id)?;
                summaries.push(KnowledgeRecordSummary {
                    id,
                    title,
                    preview,
                    created_at,
                    updated_at,
                    tags,
                    kind,
                    source_id,
                    aliases,
                });
            }
        }

        Ok(summaries)
    }

    pub fn update_record(
        conn: &mut Connection,
        payload: UpdateRecordPayload,
        has_fts5: bool,
    ) -> Result<KnowledgeRecord, String> {
        let now = chrono::Utc::now().to_rfc3339();

        let tx = conn
            .transaction()
            .map_err(|e| format!("Transaction error: {}", e))?;

        // 1. Verify existence and retrieve created_at
        let (created_at, existing_aliases): (String, String) = match tx.query_row(
            "SELECT created_at, aliases FROM records WHERE id = ?1",
            params![payload.id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        ) {
            Ok(ca) => ca,
            Err(rusqlite::Error::QueryReturnedNoRows) => {
                return Err(format!("Record with id {} does not exist", payload.id));
            }
            Err(e) => return Err(format!("Database error: {}", e)),
        };

        // 2. Update record
        let aliases = if payload.aliases.is_some() {
            Self::clean_aliases(payload.aliases)?
        } else {
            serde_json::from_str(&existing_aliases).unwrap_or_default()
        };
        let aliases_json = serde_json::to_string(&aliases)
            .map_err(|e| format!("Could not encode note aliases: {e}"))?;
        tx.execute(
            "UPDATE records SET title = ?1, content = ?2, aliases = ?3, updated_at = ?4 WHERE id = ?5",
            params![payload.title.trim(), payload.content, aliases_json, now, payload.id],
        )
        .map_err(|e| format!("Failed to update record: {}", e))?;

        Self::rebuild_note_links(&tx, &payload.id, &payload.content, &now)?;

        // 3. Update FTS5 index
        if has_fts5 {
            let _ = tx.execute(
                "DELETE FROM records_fts WHERE record_id = ?1",
                params![payload.id],
            );
            let _ = tx.execute(
                "INSERT INTO records_fts (record_id, title, content) VALUES (?1, ?2, ?3)",
                params![payload.id, payload.title.trim(), payload.content],
            );
        }

        // 4. Synchronize tags if provided
        let mut final_tags = Vec::new();
        if let Some(tags) = payload.tags {
            // Delete existing links for this record
            tx.execute(
                "DELETE FROM record_tags WHERE record_id = ?1",
                params![payload.id],
            )
            .map_err(|e| format!("Failed to clear existing tags: {}", e))?;

            for raw_tag in tags {
                let tag_name = raw_tag.trim().to_lowercase();
                if tag_name.is_empty() {
                    continue;
                }

                let tag_id: String = match tx.query_row(
                    "SELECT id FROM tags WHERE name = ?1",
                    params![tag_name],
                    |row| row.get(0),
                ) {
                    Ok(id) => id,
                    Err(_) => {
                        let new_id = Uuid::new_v4().to_string();
                        tx.execute(
                            "INSERT INTO tags (id, name, created_at) VALUES (?1, ?2, ?3)",
                            params![new_id, tag_name, now],
                        )
                        .map_err(|e| format!("Failed to insert tag: {}", e))?;
                        new_id
                    }
                };

                tx.execute(
                    "INSERT OR IGNORE INTO record_tags (record_id, tag_id) VALUES (?1, ?2)",
                    params![payload.id, tag_id],
                )
                .map_err(|e| format!("Failed to link record and tag: {}", e))?;

                if !final_tags.contains(&tag_name) {
                    final_tags.push(tag_name);
                }
            }

            // Cleanup orphaned tags
            let _ = tx.execute(
                "DELETE FROM tags WHERE id NOT IN (SELECT DISTINCT tag_id FROM record_tags)
                 AND id NOT IN (SELECT DISTINCT tag_id FROM attachment_tags)",
                [],
            );
        } else {
            // Keep existing tags
            final_tags = Self::get_tags_for_record(&tx, &payload.id)?;
        }

        let (kind, source_id) = Self::get_record_kind(&tx, &payload.id)?;

        tx.commit().map_err(|e| format!("Commit error: {}", e))?;

        Ok(KnowledgeRecord {
            id: payload.id,
            title: payload.title.trim().to_string(),
            content: payload.content,
            created_at,
            updated_at: now,
            tags: final_tags,
            kind,
            source_id,
            aliases,
        })
    }

    pub fn delete_record(conn: &mut Connection, id: &str, has_fts5: bool) -> Result<bool, String> {
        let tx = conn
            .transaction()
            .map_err(|e| format!("Transaction error: {}", e))?;

        tx.execute(
            "DELETE FROM collection_items WHERE item_type = 'note' AND item_id = ?1",
            params![id],
        )
        .map_err(|e| format!("Failed to remove note from groups: {}", e))?;
        let affected = tx
            .execute("DELETE FROM records WHERE id = ?1", params![id])
            .map_err(|e| format!("Failed to delete record: {}", e))?;

        if affected == 0 {
            return Ok(false);
        }

        if has_fts5 {
            let _ = tx.execute("DELETE FROM records_fts WHERE record_id = ?1", params![id]);
        }

        // Clean up orphan tags
        let _ = tx.execute(
            "DELETE FROM tags WHERE id NOT IN (SELECT DISTINCT tag_id FROM record_tags)
             AND id NOT IN (SELECT DISTINCT tag_id FROM attachment_tags)",
            [],
        );

        tx.commit().map_err(|e| format!("Commit error: {}", e))?;
        Ok(true)
    }

    pub fn search_records(
        conn: &Connection,
        query: &str,
        has_fts5: bool,
    ) -> Result<Vec<KnowledgeRecordSummary>, String> {
        let clean = query.trim();
        if clean.is_empty() {
            return Self::list_records(conn, None, Some(50), Some(0));
        }

        // 1. Try FTS5 if supported
        if has_fts5 {
            let fts_query = format!("{}*", clean.replace('"', "").replace('*', ""));
            let stmt_res = conn.prepare(
                "SELECT r.id, r.title, r.content, r.created_at, r.updated_at
                 FROM records r
                 JOIN records_fts f ON r.id = f.record_id
                 WHERE records_fts MATCH ?1
                 ORDER BY r.updated_at DESC
                 LIMIT 100",
            );

            if let Ok(mut stmt) = stmt_res {
                let rows = stmt.query_map(params![fts_query], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, String>(4)?,
                    ))
                });

                if let Ok(iter) = rows {
                    let mut results = Vec::new();
                    for item in iter.flatten() {
                        let (id, title, content, created_at, updated_at) = item;
                        let preview = Self::make_preview(&content);
                        let tags = Self::get_tags_for_record(conn, &id).unwrap_or_default();
                        let (kind, source_id) = Self::get_record_kind(conn, &id)?;
                        let aliases = Self::get_aliases(conn, &id)?;
                        results.push(KnowledgeRecordSummary {
                            id,
                            title,
                            preview,
                            created_at,
                            updated_at,
                            tags,
                            kind,
                            source_id,
                            aliases,
                        });
                    }
                    if !results.is_empty() {
                        return Ok(results);
                    }
                }
            }
        }

        // 2. Fallback to Parameterized SQL LIKE across title and content
        let like_param = format!("%{}%", clean);
        let mut stmt = conn
            .prepare(
                "SELECT id, title, content, created_at, updated_at
             FROM records
             WHERE title LIKE ?1 OR content LIKE ?1
             ORDER BY updated_at DESC
             LIMIT 100",
            )
            .map_err(|e| format!("Prepare error: {}", e))?;

        let rows = stmt
            .query_map(params![like_param], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                ))
            })
            .map_err(|e| format!("Query error: {}", e))?;

        let mut results = Vec::new();
        for item in rows {
            let (id, title, content, created_at, updated_at) = item.map_err(|e| e.to_string())?;
            let preview = Self::make_preview(&content);
            let tags = Self::get_tags_for_record(conn, &id)?;
            let (kind, source_id) = Self::get_record_kind(conn, &id)?;
            let aliases = Self::get_aliases(conn, &id)?;
            results.push(KnowledgeRecordSummary {
                id,
                title,
                preview,
                created_at,
                updated_at,
                tags,
                kind,
                source_id,
                aliases,
            });
        }

        Ok(results)
    }

    pub fn list_tags(conn: &Connection) -> Result<Vec<TagItem>, String> {
        let mut stmt = conn
            .prepare(
                "SELECT t.id, t.name, COUNT(rt.record_id) as count
             FROM tags t
             LEFT JOIN record_tags rt ON t.id = rt.tag_id
             WHERE EXISTS (SELECT 1 FROM record_tags used WHERE used.tag_id = t.id)
                OR EXISTS (SELECT 1 FROM attachment_tags used WHERE used.tag_id = t.id)
             GROUP BY t.id, t.name
             ORDER BY t.name ASC",
            )
            .map_err(|e| format!("Prepare error: {}", e))?;

        let rows = stmt
            .query_map([], |row| {
                Ok(TagItem {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    count: row.get(2)?,
                })
            })
            .map_err(|e| format!("Query error: {}", e))?;

        let mut tags = Vec::new();
        for item in rows {
            tags.push(item.map_err(|e| e.to_string())?);
        }

        Ok(tags)
    }

    fn get_tags_for_record(conn: &Connection, record_id: &str) -> Result<Vec<String>, String> {
        let mut stmt = conn
            .prepare(
                "SELECT t.name
             FROM tags t
             JOIN record_tags rt ON t.id = rt.tag_id
             WHERE rt.record_id = ?1
             ORDER BY t.name ASC",
            )
            .map_err(|e| format!("Prepare error: {}", e))?;

        let rows = stmt
            .query_map(params![record_id], |row| row.get::<_, String>(0))
            .map_err(|e| format!("Query error: {}", e))?;

        let mut tags = Vec::new();
        for item in rows {
            tags.push(item.map_err(|e| e.to_string())?);
        }

        Ok(tags)
    }

    fn make_preview(content: &str) -> String {
        let single_line = content.lines().find(|l| !l.trim().is_empty()).unwrap_or("");
        let trimmed = single_line.trim();
        if trimmed.chars().count() > 140 {
            let truncated: String = trimmed.chars().take(137).collect();
            format!("{}...", truncated)
        } else {
            trimmed.to_string()
        }
    }

    /// A bounded, whitespace-normalised copy of note content so graph search can
    /// match relevant indexed text without shipping entire documents to the UI.
    fn make_search_text(content: &str) -> String {
        let mut text = content.split_whitespace().collect::<Vec<_>>().join(" ");
        if text.chars().count() > 2000 {
            text = text.chars().take(2000).collect();
        }
        text
    }

    fn graph_pair_key(a: &str, b: &str) -> (String, String) {
        if a <= b {
            (a.to_string(), b.to_string())
        } else {
            (b.to_string(), a.to_string())
        }
    }

    pub fn create_relationship(
        conn: &mut Connection,
        payload: CreateRelationshipPayload,
    ) -> Result<RecordRelationshipItem, String> {
        let source_id = payload.source_id.trim();
        let target_id = payload.target_id.trim();
        let relation_type = payload.relation_type.trim().to_lowercase();
        let description = payload
            .description
            .map(|d| d.trim().to_string())
            .filter(|d| !d.is_empty());

        if source_id.is_empty() || target_id.is_empty() {
            return Err("Source and target record IDs must not be empty".to_string());
        }

        if source_id == target_id {
            return Err("A record cannot be related to itself".to_string());
        }

        if relation_type.is_empty() {
            return Err("Relationship type must not be empty".to_string());
        }

        let rel_id = Uuid::new_v4().to_string();
        let now = chrono::Utc::now().to_rfc3339();

        let tx = conn
            .transaction()
            .map_err(|e| format!("Transaction error: {}", e))?;

        // 1. Fetch source title and target title to verify existence
        let source_title: String = match tx.query_row(
            "SELECT title FROM records WHERE id = ?1",
            params![source_id],
            |row| row.get(0),
        ) {
            Ok(t) => t,
            Err(rusqlite::Error::QueryReturnedNoRows) => {
                return Err(format!("Source record {} does not exist", source_id));
            }
            Err(e) => return Err(format!("Database error: {}", e)),
        };

        let target_title: String = match tx.query_row(
            "SELECT title FROM records WHERE id = ?1",
            params![target_id],
            |row| row.get(0),
        ) {
            Ok(t) => t,
            Err(rusqlite::Error::QueryReturnedNoRows) => {
                return Err(format!("Target record {} does not exist", target_id));
            }
            Err(e) => return Err(format!("Database error: {}", e)),
        };

        // 2. Insert relationship
        match tx.execute(
            "INSERT INTO record_relationships (id, source_id, target_id, relation_type, description, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![rel_id, source_id, target_id, relation_type, description, now],
        ) {
            Ok(_) => (),
            Err(rusqlite::Error::SqliteFailure(err, _)) if err.code == rusqlite::ErrorCode::ConstraintViolation => {
                return Err(format!(
                    "A '{}' relationship already exists between these records",
                    relation_type
                ));
            }
            Err(e) => return Err(format!("Failed to insert relationship: {}", e)),
        };

        tx.commit().map_err(|e| format!("Commit error: {}", e))?;

        Ok(RecordRelationshipItem {
            id: rel_id,
            source_id: source_id.to_string(),
            source_title,
            target_id: target_id.to_string(),
            target_title,
            relation_type,
            description,
            created_at: now,
            is_outgoing: true,
        })
    }

    pub fn delete_relationship(conn: &mut Connection, id: &str) -> Result<bool, String> {
        let clean_id = id.trim();
        let affected = conn
            .execute(
                "DELETE FROM record_relationships WHERE id = ?1",
                params![clean_id],
            )
            .map_err(|e| format!("Failed to delete relationship: {}", e))?;

        Ok(affected > 0)
    }

    pub fn get_record_relationships(
        conn: &Connection,
        record_id: &str,
    ) -> Result<RecordRelationshipsResponse, String> {
        let clean_id = record_id.trim();

        // 1. Outgoing relationships: source is this record
        let mut outgoing_stmt = conn.prepare(
            "SELECT rel.id, rel.source_id, s.title, rel.target_id, t.title, rel.relation_type, rel.description, rel.created_at
             FROM record_relationships rel
             JOIN records s ON rel.source_id = s.id
             JOIN records t ON rel.target_id = t.id
             WHERE rel.source_id = ?1
             ORDER BY rel.created_at DESC",
        ).map_err(|e| format!("Prepare outgoing error: {}", e))?;

        let outgoing_rows = outgoing_stmt
            .query_map(params![clean_id], |row| {
                Ok(RecordRelationshipItem {
                    id: row.get(0)?,
                    source_id: row.get(1)?,
                    source_title: row.get(2)?,
                    target_id: row.get(3)?,
                    target_title: row.get(4)?,
                    relation_type: row.get(5)?,
                    description: row.get(6)?,
                    created_at: row.get(7)?,
                    is_outgoing: true,
                })
            })
            .map_err(|e| format!("Query outgoing error: {}", e))?;

        let mut outgoing = Vec::new();
        for item in outgoing_rows {
            outgoing.push(item.map_err(|e| e.to_string())?);
        }

        // 2. Incoming relationships: target is this record
        let mut incoming_stmt = conn.prepare(
            "SELECT rel.id, rel.source_id, s.title, rel.target_id, t.title, rel.relation_type, rel.description, rel.created_at
             FROM record_relationships rel
             JOIN records s ON rel.source_id = s.id
             JOIN records t ON rel.target_id = t.id
             WHERE rel.target_id = ?1
             ORDER BY rel.created_at DESC",
        ).map_err(|e| format!("Prepare incoming error: {}", e))?;

        let incoming_rows = incoming_stmt
            .query_map(params![clean_id], |row| {
                Ok(RecordRelationshipItem {
                    id: row.get(0)?,
                    source_id: row.get(1)?,
                    source_title: row.get(2)?,
                    target_id: row.get(3)?,
                    target_title: row.get(4)?,
                    relation_type: row.get(5)?,
                    description: row.get(6)?,
                    created_at: row.get(7)?,
                    is_outgoing: false,
                })
            })
            .map_err(|e| format!("Query incoming error: {}", e))?;

        let mut incoming = Vec::new();
        for item in incoming_rows {
            incoming.push(item.map_err(|e| e.to_string())?);
        }

        Ok(RecordRelationshipsResponse { outgoing, incoming })
    }

    pub fn get_knowledge_graph(conn: &Connection) -> Result<KnowledgeGraphData, String> {
        // 1. Fetch all nodes with explicit connection counts and existing metadata.
        let mut node_stmt = conn.prepare(
            "SELECT r.id, r.title, r.content, r.created_at, r.updated_at, r.kind,
                    (SELECT COUNT(*) FROM record_relationships rel WHERE rel.source_id = r.id OR rel.target_id = r.id)
                    + (SELECT COUNT(*) FROM note_links l WHERE l.from_id = r.id OR l.to_id = r.id) as connection_count
             FROM records r
             ORDER BY r.updated_at DESC",
        ).map_err(|e| format!("Prepare nodes error: {}", e))?;

        let node_rows = node_stmt
            .query_map([], |row| {
                let id: String = row.get(0)?;
                let title: String = row.get(1)?;
                let content: String = row.get(2)?;
                let created_at: String = row.get(3)?;
                let updated_at: String = row.get(4)?;
                let kind: String = row.get(5)?;
                let connection_count: i64 = row.get(6)?;
                let preview = Self::make_preview(&content);
                let search_text = Self::make_search_text(&content);
                Ok((
                    id,
                    title,
                    preview,
                    search_text,
                    created_at,
                    updated_at,
                    kind,
                    connection_count,
                ))
            })
            .map_err(|e| format!("Query nodes error: {}", e))?;

        let mut nodes = Vec::new();
        let mut node_ids = std::collections::HashSet::new();

        for item in node_rows {
            let (
                id,
                title,
                preview,
                search_text,
                created_at,
                updated_at,
                kind,
                connection_count,
            ) = item.map_err(|e| e.to_string())?;
            let tags = Self::get_tags_for_record(conn, &id)?;
            node_ids.insert(id.clone());
            nodes.push(GraphNode {
                id,
                title,
                preview,
                tags,
                updated_at,
                created_at,
                kind,
                search_text,
                connection_count,
            });
        }

        // Accepted suggestions become confirmed relationships. Remember their
        // origin and score so the graph can distinguish them from manual links.
        let mut accepted_semantic = std::collections::HashMap::new();
        let mut semantic_accepted_stmt = conn
            .prepare("SELECT from_id,to_id,score FROM semantic_link_suggestions WHERE state='accepted'")
            .map_err(|e| format!("Prepare accepted semantic links error: {e}"))?;
        let semantic_accepted_rows = semantic_accepted_stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, f64>(2)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        for row in semantic_accepted_rows {
            let (from_id, to_id, score) = row.map_err(|e| e.to_string())?;
            accepted_semantic.insert(Self::graph_pair_key(&from_id, &to_id), score);
        }

        let mut accepted_lexical = std::collections::HashMap::new();
        let mut lexical_accepted_stmt = conn
            .prepare("SELECT from_id,to_id,score FROM link_suggestions WHERE state='accepted'")
            .map_err(|e| format!("Prepare accepted suggested links error: {e}"))?;
        let lexical_accepted_rows = lexical_accepted_stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, f64>(2)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        for row in lexical_accepted_rows {
            let (from_id, to_id, score) = row.map_err(|e| e.to_string())?;
            accepted_lexical.insert(Self::graph_pair_key(&from_id, &to_id), score);
        }

        // 2. Fetch all directed edges
        let mut edge_stmt = conn
            .prepare(
                "SELECT id, source_id, target_id, relation_type, description, created_at
             FROM record_relationships
             ORDER BY created_at ASC",
            )
            .map_err(|e| format!("Prepare edges error: {}", e))?;

        let edge_rows = edge_stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, String>(5)?,
                ))
            })
            .map_err(|e| format!("Query edges error: {}", e))?;

        let mut edges = Vec::new();
        for item in edge_rows {
            let (id, source, target, relation_type, description, created_at) =
                item.map_err(|e| e.to_string())?;
            if !node_ids.contains(&source) || !node_ids.contains(&target) {
                continue;
            }
            let pair = Self::graph_pair_key(&source, &target);
            let (origin, score) = if let Some(score) = accepted_semantic.get(&pair) {
                ("accepted_semantic".to_string(), Some(*score))
            } else if let Some(score) = accepted_lexical.get(&pair) {
                ("accepted_lexical".to_string(), Some(*score))
            } else if description
                .as_deref()
                .is_some_and(|text| text.starts_with("Auto-linked title mention:"))
            {
                ("auto_link".to_string(), None)
            } else {
                ("manual".to_string(), None)
            };
            edges.push(GraphEdge {
                id,
                source,
                target,
                relation_type,
                description,
                created_at,
                edge_kind: Some("typed".to_string()),
                score,
                origin: Some(origin),
            });
        }

        let mut note_stmt = conn
            .prepare("SELECT from_id, to_id, created_at FROM note_links ORDER BY created_at ASC")
            .map_err(|e| format!("Prepare note links error: {}", e))?;
        let note_rows = note_stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(|e| format!("Query note links error: {}", e))?;
        for item in note_rows {
            let (from_id, to_id, created_at) = item.map_err(|e| e.to_string())?;
            if !node_ids.contains(&from_id) || !node_ids.contains(&to_id) {
                continue;
            }
            edges.push(GraphEdge {
                id: format!("note:{from_id}:{to_id}"),
                source: from_id,
                target: to_id,
                relation_type: "mentions".to_string(),
                description: None,
                created_at,
                edge_kind: Some("note".to_string()),
                score: None,
                origin: Some("mention".to_string()),
            });
        }

        let mut suggestion_stmt = conn.prepare(
            "SELECT from_id,to_id,reason,score,updated_at FROM link_suggestions WHERE state='suggested' ORDER BY updated_at ASC",
        ).map_err(|e| format!("Prepare suggested edges error: {e}"))?;
        let suggestion_rows = suggestion_stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, f64>(3)?,
                    row.get::<_, String>(4)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        let mut suggested_pairs = std::collections::HashSet::new();
        for item in suggestion_rows {
            let (from_id, to_id, reason, score, updated_at) = item.map_err(|e| e.to_string())?;
            if !node_ids.contains(&from_id) || !node_ids.contains(&to_id) {
                continue;
            }
            suggested_pairs.insert(Self::graph_pair_key(&from_id, &to_id));
            edges.push(GraphEdge {
                id: format!("suggestion:{from_id}:{to_id}"),
                source: from_id,
                target: to_id,
                relation_type: "suggested".to_string(),
                description: Some(reason),
                created_at: updated_at,
                edge_kind: Some("suggestion".to_string()),
                score: Some(score),
                origin: Some("lexical".to_string()),
            });
        }

        // Semantic suggestions are stored separately from lexical/shared-context
        // suggestions; surface them as suggestion edges with explicit semantic
        // origin and similarity score.
        let mut semantic_stmt = conn.prepare(
            "SELECT from_id,to_id,score,updated_at FROM semantic_link_suggestions WHERE state='suggested' ORDER BY score DESC, updated_at ASC",
        ).map_err(|e| format!("Prepare semantic suggested edges error: {e}"))?;
        let semantic_rows = semantic_stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, f64>(2)?,
                    row.get::<_, String>(3)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        for item in semantic_rows {
            let (from_id, to_id, score, updated_at) = item.map_err(|e| e.to_string())?;
            if !node_ids.contains(&from_id) || !node_ids.contains(&to_id) {
                continue;
            }
            let pair = Self::graph_pair_key(&from_id, &to_id);
            if suggested_pairs.insert(pair) {
                edges.push(GraphEdge {
                    id: format!("semantic-suggestion:{from_id}:{to_id}"),
                    source: from_id,
                    target: to_id,
                    relation_type: "suggested".to_string(),
                    description: Some("similar meaning".to_string()),
                    created_at: updated_at,
                    edge_kind: Some("suggestion".to_string()),
                    score: Some(score),
                    origin: Some("semantic".to_string()),
                });
            }
        }

        Ok(KnowledgeGraphData { nodes, edges })
    }
}

fn replace_wiki_title(content: &str, old_title: &str, new_title: &str) -> String {
    let mut output = String::with_capacity(content.len());
    let mut offset = 0;
    while let Some(open_rel) = content[offset..].find("[[") {
        let open = offset + open_rel;
        let title_start = open + 2;
        let Some(close_rel) = content[title_start..].find("]]") else {
            break;
        };
        let close = title_start + close_rel;
        output.push_str(&content[offset..open]);
        let current = content[title_start..close].trim();
        if current.eq_ignore_ascii_case(old_title) {
            output.push_str("[[");
            output.push_str(new_title);
            output.push_str("]]");
        } else {
            output.push_str(&content[open..close + 2]);
        }
        offset = close + 2;
    }
    output.push_str(&content[offset..]);
    output
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;

    #[test]
    fn wiki_links_rebuild_mentions_rename_and_graph_edges() {
        let db = Database::init_in_memory().expect("in-memory DB init failed");
        let mut conn = db.conn.lock().unwrap();
        let target = KnowledgeRepository::create_record(
            &mut conn,
            CreateRecordPayload {
                title: "Deadlock".to_string(),
                content: "A concurrency concept".to_string(),
                tags: None,
                kind: Some("concept".to_string()),
                source_id: None,
                aliases: None,
            },
            db.has_fts5,
        )
        .unwrap();
        let source = KnowledgeRepository::create_record(
            &mut conn,
            CreateRecordPayload {
                title: "Locking notes".to_string(),
                content: "The sentence around [[Deadlock]] explains the issue.".to_string(),
                tags: None,
                kind: None,
                source_id: None,
                aliases: None,
            },
            db.has_fts5,
        )
        .unwrap();
        KnowledgeRepository::create_relationship(
            &mut conn,
            CreateRelationshipPayload {
                source_id: source.id.clone(),
                target_id: target.id.clone(),
                relation_type: "related_to".to_string(),
                description: Some("A typed connection sentence.".to_string()),
            },
        )
        .unwrap();
        let mentions = KnowledgeRepository::list_mentioned_in(&conn, &target.id).unwrap();
        assert_eq!(mentions.len(), 2);
        assert!(mentions.iter().any(|item| item.id == source.id
            && item.link_kind == "note"
            && item.sentence.contains("[[Deadlock]]")));
        assert!(mentions.iter().any(|item| item.id == source.id
            && item.link_kind == "typed"
            && item.sentence == "A typed connection sentence."));
        let graph = KnowledgeRepository::get_knowledge_graph(&conn).unwrap();
        assert!(
            graph
                .edges
                .iter()
                .any(|edge| edge.edge_kind.as_deref() == Some("note")
                    && edge.source == source.id
                    && edge.target == target.id)
        );

        KnowledgeRepository::update_record(
            &mut conn,
            UpdateRecordPayload {
                id: target.id.clone(),
                title: "Deadlock II".to_string(),
                content: target.content.clone(),
                tags: None,
                aliases: None,
            },
            db.has_fts5,
        )
        .unwrap();
        assert_eq!(
            KnowledgeRepository::count_title_mentions(&conn, "Deadlock").unwrap(),
            1
        );
        let updated = KnowledgeRepository::rename_title_mentions(
            &mut conn,
            "Deadlock",
            "Deadlock II",
            db.has_fts5,
        )
        .unwrap();
        assert_eq!(updated.len(), 1);
        let source_after = KnowledgeRepository::get_record(&conn, &source.id)
            .unwrap()
            .unwrap();
        assert!(source_after.content.contains("[[Deadlock II]]"));
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM note_links WHERE from_id=?1 AND to_id=?2",
                params![source.id, target.id],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
        let graph = KnowledgeRepository::get_knowledge_graph(&conn).unwrap();
        assert!(
            graph
                .edges
                .iter()
                .any(|edge| edge.edge_kind.as_deref() == Some("typed")
                    && edge.source == source.id
                    && edge.target == target.id)
        );
    }

    #[test]
    fn suggestions_match_prose_aliases_and_keep_user_decisions() {
        let db = Database::init_in_memory().expect("in-memory DB init failed");
        let mut conn = db.conn.lock().unwrap();
        let deadlock = KnowledgeRepository::create_record(
            &mut conn,
            CreateRecordPayload {
                title: "Deadlock".into(),
                content: "Concurrency note referencing Saved thought.".into(),
                tags: None,
                kind: None,
                source_id: None,
                aliases: None,
            },
            db.has_fts5,
        )
        .unwrap();
        let cafe = KnowledgeRepository::create_record(
            &mut conn,
            CreateRecordPayload {
                title: "Queue theory".into(),
                content: "Queue note".into(),
                tags: None,
                kind: None,
                source_id: None,
                aliases: Some(vec!["Café Queue".into()]),
            },
            db.has_fts5,
        )
        .unwrap();
        let source = KnowledgeRepository::create_record(&mut conn, CreateRecordPayload {
            title: "Saved thought".into(),
            content: "This causes a deadlock. `Deadlock` in code is ignored.\n```\nDeadlock\n```\nCafe queue is useful, but cafe queues are different.".into(),
            tags: None, kind: None, source_id: None, aliases: None,
        }, db.has_fts5).unwrap();

        KnowledgeRepository::refresh_link_suggestions(&mut conn, &source.id, "suggest").unwrap();
        KnowledgeRepository::refresh_link_suggestions(&mut conn, &deadlock.id, "suggest").unwrap();
        let suggestions = KnowledgeRepository::list_link_suggestions(&conn, &source.id).unwrap();
        assert_eq!(suggestions.len(), 2);
        assert!(
            suggestions
                .iter()
                .any(|item| item.to_id == deadlock.id && item.reason == "mentions Deadlock")
        );
        assert!(
            suggestions
                .iter()
                .any(|item| item.to_id == cafe.id && item.reason == "mentions Queue theory")
        );
        let graph = KnowledgeRepository::get_knowledge_graph(&conn).unwrap();
        assert!(
            graph
                .edges
                .iter()
                .any(|edge| edge.edge_kind.as_deref() == Some("suggestion"))
        );

        KnowledgeRepository::set_link_suggestion_state(
            &mut conn,
            &source.id,
            &deadlock.id,
            "dismissed",
            None,
        )
        .unwrap();
        KnowledgeRepository::set_link_suggestion_state(
            &mut conn,
            &source.id,
            &cafe.id,
            "accepted",
            Some("builds_on"),
        )
        .unwrap();
        KnowledgeRepository::refresh_link_suggestions(&mut conn, &source.id, "suggest").unwrap();
        assert!(
            KnowledgeRepository::list_link_suggestions(&conn, &source.id)
                .unwrap()
                .is_empty()
        );
        let dismissed: String = conn
            .query_row(
                "SELECT state FROM link_suggestions WHERE from_id=?1 AND to_id=?2",
                params![source.id, deadlock.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(dismissed, "dismissed");
        let relation: String = conn.query_row("SELECT relation_type FROM record_relationships WHERE source_id=?1 AND target_id=?2", params![source.id, cafe.id], |row| row.get(0)).unwrap();
        assert_eq!(relation, "builds_on");

        let auto_source = KnowledgeRepository::create_record(
            &mut conn,
            CreateRecordPayload {
                title: "Auto title".into(),
                content: "A DEADLOCK appears here.".into(),
                tags: None,
                kind: None,
                source_id: None,
                aliases: None,
            },
            db.has_fts5,
        )
        .unwrap();
        KnowledgeRepository::refresh_link_suggestions(&mut conn, &auto_source.id, "auto-link")
            .unwrap();
        let auto_relation: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM record_relationships WHERE source_id=?1 AND target_id=?2",
                params![auto_source.id, deadlock.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(auto_relation, 1);
    }

    #[test]
    fn suggestions_include_shared_documents_groups_and_highlights() {
        let db = Database::init_in_memory().expect("in-memory DB init failed");
        let mut conn = db.conn.lock().unwrap();
        let make_note = |conn: &mut rusqlite::Connection, title: &str| {
            KnowledgeRepository::create_record(
                conn,
                CreateRecordPayload {
                    title: title.into(),
                    content: "No textual overlap here.".into(),
                    tags: None,
                    kind: None,
                    source_id: None,
                    aliases: None,
                },
                db.has_fts5,
            )
            .unwrap()
        };
        let source = make_note(&mut conn, "Current note");
        let document_note = make_note(&mut conn, "Document note");
        let group_note = make_note(&mut conn, "Group note");
        let highlight_note = make_note(&mut conn, "Highlight note");
        let now = chrono::Utc::now().to_rfc3339();
        conn.execute("INSERT INTO attachments (id,file_name,mime_type,file_size,sha256_hash,storage_path,created_at,updated_at) VALUES ('structure-doc','paper.pdf','application/pdf',1,'hash','hash/paper.pdf',?1,?1)", params![now]).unwrap();
        conn.execute(
            "INSERT INTO record_attachments VALUES (?1,'structure-doc',?2)",
            params![source.id, now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO record_attachments VALUES (?1,'structure-doc',?2)",
            params![document_note.id, now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO collections (id,name,created_at) VALUES ('study-group','Study group',?1)",
            params![now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO collection_items VALUES ('study-group','note',?1,?2)",
            params![source.id, now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO collection_items VALUES ('study-group','note',?1,?2)",
            params![group_note.id, now],
        )
        .unwrap();
        conn.execute("INSERT INTO highlights (id,attachment_id,doc_sha256,page_number,selected_text,anchor_data,highlight_type,color,created_at,updated_at) VALUES ('shared-highlight','structure-doc','hash',1,'same quote','{}','important',NULL,?1,?1)", params![now]).unwrap();
        conn.execute(
            "INSERT INTO highlight_records VALUES ('shared-highlight',?1,NULL,?2)",
            params![source.id, now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO highlight_records VALUES ('shared-highlight',?1,NULL,?2)",
            params![highlight_note.id, now],
        )
        .unwrap();

        KnowledgeRepository::refresh_link_suggestions(&mut conn, &source.id, "suggest").unwrap();
        let suggestions = KnowledgeRepository::list_link_suggestions(&conn, &source.id).unwrap();
        assert!(suggestions.iter().any(|item| item.to_id == document_note.id
            && item.layer == 3
            && item.reason == "same document"));
        assert!(suggestions.iter().any(|item| item.to_id == group_note.id
            && item.layer == 3
            && item.reason == "same group"));
        assert!(
            suggestions
                .iter()
                .any(|item| item.to_id == highlight_note.id
                    && item.layer == 3
                    && item.reason == "quotes same highlight")
        );
    }

    #[test]
    fn semantic_suggestions_share_related_actions_with_layer_two() {
        let db = Database::init_in_memory().expect("in-memory DB init failed");
        let mut conn = db.conn.lock().unwrap();
        let make_note = |conn: &mut Connection, title: &str| {
            KnowledgeRepository::create_record(
                conn,
                CreateRecordPayload {
                    title: title.into(),
                    content: "A concise note body.".into(),
                    tags: None,
                    kind: None,
                    source_id: None,
                    aliases: None,
                },
                db.has_fts5,
            )
            .unwrap()
        };
        let from = make_note(&mut conn, "Mutual exclusion");
        let to = make_note(&mut conn, "Printer access");
        conn.execute(
            "INSERT INTO semantic_link_suggestions (from_id,to_id,score,updated_at) VALUES (?1,?2,0.88,'now')",
            params![from.id, to.id],
        ).unwrap();

        let related = KnowledgeRepository::list_link_suggestions(&conn, &from.id).unwrap();
        let suggestion = related.iter().find(|item| item.to_id == to.id).unwrap();
        assert_eq!(suggestion.layer, 2);
        assert_eq!(suggestion.reason, "similar meaning");

        KnowledgeRepository::set_link_suggestion_state(
            &mut conn, &from.id, &to.id, "accepted", None,
        )
        .unwrap();
        let relation_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM record_relationships WHERE source_id=?1 AND target_id=?2",
                params![from.id, to.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(relation_count, 1);
    }

    #[test]
    fn semantic_suggestions_appear_in_graph_and_replaced_when_accepted() {
        let db = Database::init_in_memory().expect("in-memory DB init failed");
        let mut conn = db.conn.lock().unwrap();
        let make_note = |conn: &mut Connection, title: &str| {
            KnowledgeRepository::create_record(
                conn,
                CreateRecordPayload {
                    title: title.into(),
                    content: "A note about systems.".into(),
                    tags: None,
                    kind: None,
                    source_id: None,
                    aliases: None,
                },
                db.has_fts5,
            )
            .unwrap()
        };
        let from = make_note(&mut conn, "Feedback loops");
        let to = make_note(&mut conn, "Homeostasis");
        conn.execute(
            "INSERT INTO semantic_link_suggestions (from_id,to_id,score,updated_at) VALUES (?1,?2,0.91,'now')",
            params![from.id, to.id],
        )
        .unwrap();

        let related = KnowledgeRepository::list_link_suggestions(&conn, &from.id).unwrap();
        assert_eq!(related.len(), 1);
        assert_eq!(related[0].layer, 2);

        let graph = KnowledgeRepository::get_knowledge_graph(&conn).unwrap();
        let suggestion = graph
            .edges
            .iter()
            .find(|edge| edge.edge_kind.as_deref() == Some("suggestion"))
            .expect("semantic suggestion must be a graph edge");
        assert_eq!(suggestion.source, from.id);
        assert_eq!(suggestion.target, to.id);
        assert_eq!(suggestion.relation_type, "suggested");
        assert_eq!(suggestion.description.as_deref(), Some("similar meaning"));
        assert_eq!(suggestion.origin.as_deref(), Some("semantic"));
        assert_eq!(suggestion.score, Some(0.91));
        let graph_node = graph
            .nodes
            .iter()
            .find(|node| node.id == from.id)
            .expect("record must appear as graph node");
        assert_eq!(graph_node.kind, "note");
        assert!(!graph_node.created_at.is_empty());
        assert!(graph_node.search_text.contains("A note about systems."));
        assert!(graph_node.preview.contains("A note about systems."));

        // If both suggestion tables contain the same pair, present it once.
        conn.execute(
            "INSERT INTO link_suggestions (from_id,to_id,layer,reason,score,state,updated_at) VALUES (?1,?2,3,'same group',0.65,'suggested','now')",
            params![from.id, to.id],
        )
        .unwrap();
        assert_eq!(
            KnowledgeRepository::list_link_suggestions(&conn, &from.id)
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            KnowledgeRepository::get_knowledge_graph(&conn)
                .unwrap()
                .edges
                .iter()
                .filter(|edge| edge.edge_kind.as_deref() == Some("suggestion"))
                .count(),
            1
        );

        KnowledgeRepository::set_link_suggestion_state(
            &mut conn,
            &from.id,
            &to.id,
            "accepted",
            Some("builds_on"),
        )
        .unwrap();
        let after = KnowledgeRepository::get_knowledge_graph(&conn).unwrap();
        assert!(!after
            .edges
            .iter()
            .any(|edge| edge.edge_kind.as_deref() == Some("suggestion")));
        assert!(after.edges.iter().any(|edge| {
            edge.edge_kind.as_deref() == Some("typed")
                && edge.relation_type == "builds_on"
                && edge.source == from.id
                && edge.target == to.id
                && edge.origin.as_deref() == Some("accepted_semantic")
                && edge.score == Some(0.91)
        }));
    }

    #[test]
    fn graph_distinguishes_manual_mentions_and_lexical_suggestions() {
        let db = Database::init_in_memory().expect("in-memory DB init failed");
        let mut conn = db.conn.lock().unwrap();
        let make_note = |conn: &mut Connection, title: &str, content: &str| {
            KnowledgeRepository::create_record(
                conn,
                CreateRecordPayload {
                    title: title.into(),
                    content: content.into(),
                    tags: None,
                    kind: None,
                    source_id: None,
                    aliases: None,
                },
                db.has_fts5,
            )
            .unwrap()
        };
        let source = make_note(&mut conn, "Source", "Body mentions [[Target]] here.");
        let target = make_note(&mut conn, "Target", "Another body with indexed words.");
        KnowledgeRepository::create_relationship(
            &mut conn,
            CreateRelationshipPayload {
                source_id: source.id.clone(),
                target_id: target.id.clone(),
                relation_type: "related_to".into(),
                description: Some("A manual link.".into()),
            },
        )
        .unwrap();
        conn.execute(
            "INSERT INTO link_suggestions (from_id,to_id,layer,reason,score,state,updated_at) VALUES (?1,?2,3,'same group',0.65,'suggested','now')",
            params![source.id, target.id],
        )
        .unwrap();

        let graph = KnowledgeRepository::get_knowledge_graph(&conn).unwrap();
        assert!(graph.edges.iter().any(|edge| {
            edge.edge_kind.as_deref() == Some("typed")
                && edge.origin.as_deref() == Some("manual")
                && edge.relation_type == "related_to"
        }));
        assert!(graph.edges.iter().any(|edge| {
            edge.edge_kind.as_deref() == Some("note")
                && edge.origin.as_deref() == Some("mention")
                && edge.source == source.id
        }));
        assert!(graph.edges.iter().any(|edge| {
            edge.edge_kind.as_deref() == Some("suggestion")
                && edge.origin.as_deref() == Some("lexical")
                && edge.score == Some(0.65)
                && edge.description.as_deref() == Some("same group")
        }));
    }

    #[test]
    fn inbox_capture_appends_to_one_note_and_rejects_blank_input() {
        let db = Database::init_in_memory().expect("in-memory DB init failed");
        let mut conn = db.conn.lock().unwrap();
        let first =
            KnowledgeRepository::append_inbox_line(&mut conn, " first thought ", db.has_fts5)
                .unwrap();
        let second =
            KnowledgeRepository::append_inbox_line(&mut conn, "second thought", db.has_fts5)
                .unwrap();
        assert_eq!(first.id, second.id);
        assert_eq!(second.title, "Inbox");
        assert_eq!(second.kind, "inbox");
        assert_eq!(second.content, "first thought\nsecond thought");
        assert!(KnowledgeRepository::append_inbox_line(&mut conn, "  ", db.has_fts5).is_err());
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM records WHERE kind='inbox'",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
    }

    #[test]
    fn test_record_lifecycle_and_search() {
        let db = Database::init_in_memory().expect("in-memory DB init failed");
        eprintln!("\n>>> DATABASE FTS5 ENABLED: {} <<<\n", db.has_fts5);
        let mut conn = db.conn.lock().unwrap();

        // 1. Create Record
        let created = KnowledgeRepository::create_record(
            &mut conn,
            CreateRecordPayload {
                title: "Epistemic Architecture in Dace".to_string(),
                content: "Knowledge records must be atomic and connected through explicit typed relationships.".to_string(),
                tags: Some(vec!["epistemology".to_string(), "architecture".to_string()]),
                kind: None,
                source_id: None,
                aliases: None,
            },
            db.has_fts5,
        ).expect("create_record failed");

        assert_eq!(created.title, "Epistemic Architecture in Dace");
        assert_eq!(created.tags.len(), 2);
        assert!(created.tags.contains(&"epistemology".to_string()));
        assert!(created.tags.contains(&"architecture".to_string()));

        // 2. Retrieve by ID
        let retrieved = KnowledgeRepository::get_record(&conn, &created.id)
            .expect("get_record failed")
            .expect("record not found");
        assert_eq!(retrieved.id, created.id);
        assert_eq!(retrieved.content, created.content);

        // 3. Search by title
        let search_title = KnowledgeRepository::search_records(&conn, "Epistemic", db.has_fts5)
            .expect("search failed");
        assert_eq!(search_title.len(), 1);
        assert_eq!(search_title[0].id, created.id);

        // 4. Search by content
        let search_content = KnowledgeRepository::search_records(&conn, "atomic", db.has_fts5)
            .expect("search failed");
        assert_eq!(search_content.len(), 1);
        assert_eq!(search_content[0].id, created.id);

        // 5. Update record
        let updated = KnowledgeRepository::update_record(
            &mut conn,
            UpdateRecordPayload {
                id: created.id.clone(),
                title: "Epistemic Architecture v2".to_string(),
                content: "Updated atomic content with rigorous verification.".to_string(),
                tags: Some(vec!["epistemology".to_string(), "verification".to_string()]),
                aliases: None,
            },
            db.has_fts5,
        )
        .expect("update failed");

        assert_eq!(updated.title, "Epistemic Architecture v2");
        assert_eq!(updated.tags.len(), 2);
        assert!(!updated.tags.contains(&"architecture".to_string()));
        assert!(updated.tags.contains(&"verification".to_string()));

        // 6. Verify tags listing
        let tags = KnowledgeRepository::list_tags(&conn).expect("list_tags failed");
        let tag_names: Vec<String> = tags.iter().map(|t| t.name.clone()).collect();
        assert!(tag_names.contains(&"epistemology".to_string()));
        assert!(tag_names.contains(&"verification".to_string()));
        assert!(!tag_names.contains(&"architecture".to_string())); // cleaned up

        // 7. Delete record
        let deleted = KnowledgeRepository::delete_record(&mut conn, &created.id, db.has_fts5)
            .expect("delete failed");
        assert!(deleted);

        // Verify gone
        let get_after_del = KnowledgeRepository::get_record(&conn, &created.id).unwrap();
        assert!(get_after_del.is_none());

        // Verify tags cleaned up after deletion
        let tags_after_del = KnowledgeRepository::list_tags(&conn).unwrap();
        assert_eq!(tags_after_del.len(), 0);
    }

    #[test]
    fn test_sqlite_file_persistence_across_restarts() {
        let temp_dir = std::env::temp_dir().join(format!("dace_test_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&temp_dir).unwrap();
        let db_file = temp_dir.join("test_dace.db");

        let record_id;

        // Session 1: Create record and flush to disk
        {
            let db = Database::init(&db_file).expect("session 1 init failed");
            let mut conn = db.conn.lock().unwrap();

            let created = KnowledgeRepository::create_record(
                &mut conn,
                CreateRecordPayload {
                    title: "Persistent Research Note".to_string(),
                    content: "This record must survive process termination and restarts."
                        .to_string(),
                    tags: Some(vec!["persistence".to_string(), "sqlite".to_string()]),
                    kind: None,
                    source_id: None,
                    aliases: None,
                },
                db.has_fts5,
            )
            .expect("create failed");

            record_id = created.id;
        }

        // Session 2: Reopen same database file on disk to simulate restart
        {
            let db = Database::init(&db_file).expect("session 2 restart init failed");
            let conn = db.conn.lock().unwrap();

            let loaded = KnowledgeRepository::get_record(&conn, &record_id)
                .expect("get failed")
                .expect("record missing after restart!");

            assert_eq!(loaded.title, "Persistent Research Note");
            assert_eq!(
                loaded.content,
                "This record must survive process termination and restarts."
            );
            assert_eq!(loaded.tags.len(), 2);
            assert!(loaded.tags.contains(&"persistence".to_string()));
            assert!(loaded.tags.contains(&"sqlite".to_string()));

            // Verify search works across restart
            let search_res = KnowledgeRepository::search_records(&conn, "survive", db.has_fts5)
                .expect("search failed after restart");
            assert_eq!(search_res.len(), 1);
            assert_eq!(search_res[0].id, record_id);
        }

        // Clean up temporary test file
        let _ = std::fs::remove_dir_all(temp_dir);
    }

    #[test]
    fn test_fts5_synchronization_and_reopen_integrity() {
        let temp_dir = std::env::temp_dir().join(format!("dace_fts_test_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&temp_dir).unwrap();
        let db_file = temp_dir.join("fts_integrity.db");

        let id1;
        let id2;

        // Session 1: Populate records and verify initial search
        {
            let db = Database::init(&db_file).expect("session 1 init failed");
            let mut conn = db.conn.lock().unwrap();

            let rec1 = KnowledgeRepository::create_record(
                &mut conn,
                CreateRecordPayload {
                    title: "Quantum Computing Foundations".to_string(),
                    content:
                        "Entanglement and superposition enable exponential state representation."
                            .to_string(),
                    tags: Some(vec!["quantum".to_string(), "physics".to_string()]),
                    kind: None,
                    source_id: None,
                    aliases: None,
                },
                db.has_fts5,
            )
            .expect("create rec1 failed");
            id1 = rec1.id;

            let rec2 = KnowledgeRepository::create_record(
                &mut conn,
                CreateRecordPayload {
                    title: "Classical Neural Networks".to_string(),
                    content: "Backpropagation optimizes loss functions across deep layered architectures.".to_string(),
                    tags: Some(vec!["ai".to_string(), "machine-learning".to_string()]),
                    kind: None,
                    source_id: None,
                aliases: None,
                },
                db.has_fts5,
            ).expect("create rec2 failed");
            id2 = rec2.id;

            // Search by term in rec1
            let s1 =
                KnowledgeRepository::search_records(&conn, "superposition", db.has_fts5).unwrap();
            assert_eq!(s1.len(), 1);
            assert_eq!(s1[0].id, id1);

            // Search by term in rec2
            let s2 =
                KnowledgeRepository::search_records(&conn, "backpropagation", db.has_fts5).unwrap();
            assert_eq!(s2.len(), 1);
            assert_eq!(s2[0].id, id2);

            // Update rec1 to replace "superposition" with "teleportation"
            KnowledgeRepository::update_record(
                &mut conn,
                UpdateRecordPayload {
                    id: id1.clone(),
                    title: "Quantum Information Theory".to_string(),
                    content: "Entanglement and quantum teleportation form the basis of communication protocols.".to_string(),
                    tags: Some(vec!["quantum".to_string(), "information".to_string()]),
                aliases: None,
                },
                db.has_fts5,
            ).expect("update rec1 failed");

            // Old term should no longer match
            let s_old =
                KnowledgeRepository::search_records(&conn, "superposition", db.has_fts5).unwrap();
            assert_eq!(s_old.len(), 0, "Old term must not match after update");

            // New term must match
            let s_new =
                KnowledgeRepository::search_records(&conn, "teleportation", db.has_fts5).unwrap();
            assert_eq!(s_new.len(), 1);
            assert_eq!(s_new[0].id, id1);
        }

        // Session 2: Close and reopen database - confirm FTS5 persistence
        {
            let db = Database::init(&db_file).expect("session 2 reopen failed");
            let mut conn = db.conn.lock().unwrap();

            // Search across reopened connection
            let s_reopen =
                KnowledgeRepository::search_records(&conn, "teleportation", db.has_fts5).unwrap();
            assert_eq!(
                s_reopen.len(),
                1,
                "FTS5 index must persist after reopening database"
            );
            assert_eq!(s_reopen[0].id, id1);

            let s_rec2 =
                KnowledgeRepository::search_records(&conn, "Backpropagation", db.has_fts5).unwrap();
            assert_eq!(s_rec2.len(), 1);
            assert_eq!(s_rec2[0].id, id2);

            // Delete rec2 and verify FTS5 index removes it
            let deleted = KnowledgeRepository::delete_record(&mut conn, &id2, db.has_fts5).unwrap();
            assert!(deleted);

            let s_rec2_after =
                KnowledgeRepository::search_records(&conn, "Backpropagation", db.has_fts5).unwrap();
            assert_eq!(
                s_rec2_after.len(),
                0,
                "Deleted record must be removed from FTS5 index"
            );
        }

        let _ = std::fs::remove_dir_all(temp_dir);
    }

    #[test]
    fn test_relationships_lifecycle_and_constraints() {
        let db = Database::init_in_memory().expect("in-memory DB init failed");
        let mut conn = db.conn.lock().unwrap();

        // Create records Alpha and Beta
        let alpha = KnowledgeRepository::create_record(
            &mut conn,
            CreateRecordPayload {
                title: "Concept Alpha".to_string(),
                content: "Foundational theory of intellectual models.".to_string(),
                tags: None,
                kind: None,
                source_id: None,
                aliases: None,
            },
            db.has_fts5,
        )
        .unwrap();

        let beta = KnowledgeRepository::create_record(
            &mut conn,
            CreateRecordPayload {
                title: "Concept Beta".to_string(),
                content: "Applied cognitive scaffolding based on Alpha.".to_string(),
                tags: None,
                kind: None,
                source_id: None,
                aliases: None,
            },
            db.has_fts5,
        )
        .unwrap();

        // 1. Prevent self-relationship
        let self_err = KnowledgeRepository::create_relationship(
            &mut conn,
            CreateRelationshipPayload {
                source_id: alpha.id.clone(),
                target_id: alpha.id.clone(),
                relation_type: "builds_on".to_string(),
                description: None,
            },
        );
        assert!(self_err.is_err(), "Self-relationship must be rejected");
        assert!(
            self_err
                .unwrap_err()
                .contains("cannot be related to itself")
        );

        // 2. Prevent invalid record references
        let invalid_err = KnowledgeRepository::create_relationship(
            &mut conn,
            CreateRelationshipPayload {
                source_id: alpha.id.clone(),
                target_id: "non-existent-uuid".to_string(),
                relation_type: "depends_on".to_string(),
                description: None,
            },
        );
        assert!(invalid_err.is_err(), "Non-existent target must be rejected");
        assert!(invalid_err.unwrap_err().contains("does not exist"));

        // 3. Create valid relationship Alpha -> Beta (builds_on)
        let rel_ab = KnowledgeRepository::create_relationship(
            &mut conn,
            CreateRelationshipPayload {
                source_id: alpha.id.clone(),
                target_id: beta.id.clone(),
                relation_type: "builds_on".to_string(),
                description: Some("Alpha provides the theoretical foundation for Beta".to_string()),
            },
        )
        .expect("create relationship Alpha -> Beta failed");

        assert_eq!(rel_ab.source_id, alpha.id);
        assert_eq!(rel_ab.source_title, "Concept Alpha");
        assert_eq!(rel_ab.target_id, beta.id);
        assert_eq!(rel_ab.target_title, "Concept Beta");
        assert_eq!(rel_ab.relation_type, "builds_on");
        assert_eq!(
            rel_ab.description,
            Some("Alpha provides the theoretical foundation for Beta".to_string())
        );

        // 4. Duplicate relationship prevention
        let dup_err = KnowledgeRepository::create_relationship(
            &mut conn,
            CreateRelationshipPayload {
                source_id: alpha.id.clone(),
                target_id: beta.id.clone(),
                relation_type: "builds_on".to_string(),
                description: Some("Duplicate attempt".to_string()),
            },
        );
        assert!(dup_err.is_err(), "Duplicate relationship must be rejected");
        assert!(dup_err.unwrap_err().contains("already exists"));

        // 5. Deliberate reciprocal / directed relationship Beta -> Alpha (explains)
        let rel_ba = KnowledgeRepository::create_relationship(
            &mut conn,
            CreateRelationshipPayload {
                source_id: beta.id.clone(),
                target_id: alpha.id.clone(),
                relation_type: "explains".to_string(),
                description: Some("Concrete realization illustrating Alpha".to_string()),
            },
        )
        .expect("create reciprocal Beta -> Alpha failed");

        assert_eq!(rel_ba.source_id, beta.id);
        assert_eq!(rel_ba.target_id, alpha.id);
        assert_eq!(rel_ba.relation_type, "explains");

        // 6. Query incoming and outgoing for Alpha
        let alpha_rels = KnowledgeRepository::get_record_relationships(&conn, &alpha.id)
            .expect("get relationships for Alpha failed");
        assert_eq!(
            alpha_rels.outgoing.len(),
            1,
            "Alpha must have 1 outgoing relationship"
        );
        assert_eq!(alpha_rels.outgoing[0].target_id, beta.id);
        assert_eq!(alpha_rels.outgoing[0].relation_type, "builds_on");
        assert_eq!(
            alpha_rels.incoming.len(),
            1,
            "Alpha must have 1 incoming relationship"
        );
        assert_eq!(alpha_rels.incoming[0].source_id, beta.id);
        assert_eq!(alpha_rels.incoming[0].relation_type, "explains");

        // Query incoming and outgoing for Beta
        let beta_rels = KnowledgeRepository::get_record_relationships(&conn, &beta.id)
            .expect("get relationships for Beta failed");
        assert_eq!(beta_rels.outgoing.len(), 1);
        assert_eq!(beta_rels.outgoing[0].target_id, alpha.id);
        assert_eq!(beta_rels.incoming.len(), 1);
        assert_eq!(beta_rels.incoming[0].source_id, alpha.id);

        // 7. Relationship deletion
        let del_rel = KnowledgeRepository::delete_relationship(&mut conn, &rel_ba.id)
            .expect("delete relationship failed");
        assert!(del_rel);

        let alpha_after_del =
            KnowledgeRepository::get_record_relationships(&conn, &alpha.id).unwrap();
        assert_eq!(
            alpha_after_del.incoming.len(),
            0,
            "Incoming rel to Alpha should be gone"
        );
        assert_eq!(
            alpha_after_del.outgoing.len(),
            1,
            "Outgoing rel from Alpha must remain"
        );

        // 8. Record deletion and referential cascade
        let del_beta =
            KnowledgeRepository::delete_record(&mut conn, &beta.id, db.has_fts5).unwrap();
        assert!(del_beta);

        let alpha_after_cascade =
            KnowledgeRepository::get_record_relationships(&conn, &alpha.id).unwrap();
        assert_eq!(
            alpha_after_cascade.outgoing.len(),
            0,
            "Relationships referencing deleted record must be cascaded"
        );
    }

    #[test]
    fn test_relationship_persistence_across_restarts() {
        let temp_dir = std::env::temp_dir().join(format!("dace_rel_test_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&temp_dir).unwrap();
        let db_file = temp_dir.join("rel_persist.db");

        let id_c;
        let id_d;

        // Session 1: Create records and relationship, flush to disk, close DB
        {
            let db = Database::init(&db_file).expect("session 1 init failed");
            let mut conn = db.conn.lock().unwrap();

            let rec_c = KnowledgeRepository::create_record(
                &mut conn,
                CreateRecordPayload {
                    title: "Concept Gamma".to_string(),
                    content: "Source node".to_string(),
                    tags: None,
                    kind: None,
                    source_id: None,
                    aliases: None,
                },
                db.has_fts5,
            )
            .unwrap();
            id_c = rec_c.id;

            let rec_d = KnowledgeRepository::create_record(
                &mut conn,
                CreateRecordPayload {
                    title: "Concept Delta".to_string(),
                    content: "Target node".to_string(),
                    tags: None,
                    kind: None,
                    source_id: None,
                    aliases: None,
                },
                db.has_fts5,
            )
            .unwrap();
            id_d = rec_d.id;

            KnowledgeRepository::create_relationship(
                &mut conn,
                CreateRelationshipPayload {
                    source_id: id_c.clone(),
                    target_id: id_d.clone(),
                    relation_type: "depends_on".to_string(),
                    description: Some("Gamma cannot function without Delta".to_string()),
                },
            )
            .expect("create relationship failed");
        }

        // Session 2: Reopen database and verify relationships persisted on disk
        {
            let db = Database::init(&db_file).expect("session 2 reopen failed");
            let conn = db.conn.lock().unwrap();

            let c_rels = KnowledgeRepository::get_record_relationships(&conn, &id_c).unwrap();
            assert_eq!(
                c_rels.outgoing.len(),
                1,
                "Outgoing relationship must persist across reopen"
            );
            assert_eq!(c_rels.outgoing[0].target_id, id_d);
            assert_eq!(c_rels.outgoing[0].target_title, "Concept Delta");
            assert_eq!(c_rels.outgoing[0].relation_type, "depends_on");
            assert_eq!(
                c_rels.outgoing[0].description,
                Some("Gamma cannot function without Delta".to_string())
            );

            let d_rels = KnowledgeRepository::get_record_relationships(&conn, &id_d).unwrap();
            assert_eq!(
                d_rels.incoming.len(),
                1,
                "Incoming relationship must persist across reopen"
            );
            assert_eq!(d_rels.incoming[0].source_id, id_c);
            assert_eq!(d_rels.incoming[0].source_title, "Concept Gamma");
            assert_eq!(d_rels.incoming[0].relation_type, "depends_on");
        }

        let _ = std::fs::remove_dir_all(temp_dir);
    }

    #[test]
    fn test_knowledge_graph_data_retrieval() {
        let db = Database::init_in_memory().expect("in-memory DB init failed");
        let mut conn = db.conn.lock().unwrap();

        // 1. Empty database handling
        let empty_graph = KnowledgeRepository::get_knowledge_graph(&conn).unwrap();
        assert_eq!(empty_graph.nodes.len(), 0);
        assert_eq!(empty_graph.edges.len(), 0);

        // 2. Disconnected node handling
        let solo = KnowledgeRepository::create_record(
            &mut conn,
            CreateRecordPayload {
                title: "Island Concept".to_string(),
                content: "A standalone concept without connections.".to_string(),
                tags: Some(vec!["isolated".to_string()]),
                kind: None,
                source_id: None,
                aliases: None,
            },
            db.has_fts5,
        )
        .unwrap();

        let solo_graph = KnowledgeRepository::get_knowledge_graph(&conn).unwrap();
        assert_eq!(solo_graph.nodes.len(), 1);
        assert_eq!(solo_graph.nodes[0].id, solo.id);
        assert_eq!(solo_graph.nodes[0].title, "Island Concept");
        assert_eq!(solo_graph.nodes[0].connection_count, 0);
        assert_eq!(solo_graph.edges.len(), 0);

        // 3. Cycle handling (A -> B -> C -> A)
        let node_a = KnowledgeRepository::create_record(
            &mut conn,
            CreateRecordPayload {
                title: "Node A".to_string(),
                content: "First vertex in cycle".to_string(),
                tags: None,
                kind: None,
                source_id: None,
                aliases: None,
            },
            db.has_fts5,
        )
        .unwrap();

        let node_b = KnowledgeRepository::create_record(
            &mut conn,
            CreateRecordPayload {
                title: "Node B".to_string(),
                content: "Second vertex in cycle".to_string(),
                tags: None,
                kind: None,
                source_id: None,
                aliases: None,
            },
            db.has_fts5,
        )
        .unwrap();

        let node_c = KnowledgeRepository::create_record(
            &mut conn,
            CreateRecordPayload {
                title: "Node C".to_string(),
                content: "Third vertex in cycle".to_string(),
                tags: None,
                kind: None,
                source_id: None,
                aliases: None,
            },
            db.has_fts5,
        )
        .unwrap();

        // Relate A -> B
        KnowledgeRepository::create_relationship(
            &mut conn,
            CreateRelationshipPayload {
                source_id: node_a.id.clone(),
                target_id: node_b.id.clone(),
                relation_type: "builds_on".to_string(),
                description: Some("A to B".to_string()),
            },
        )
        .unwrap();

        // Relate B -> C
        KnowledgeRepository::create_relationship(
            &mut conn,
            CreateRelationshipPayload {
                source_id: node_b.id.clone(),
                target_id: node_c.id.clone(),
                relation_type: "explains".to_string(),
                description: Some("B to C".to_string()),
            },
        )
        .unwrap();

        // Relate C -> A (closes cycle)
        KnowledgeRepository::create_relationship(
            &mut conn,
            CreateRelationshipPayload {
                source_id: node_c.id.clone(),
                target_id: node_a.id.clone(),
                relation_type: "depends_on".to_string(),
                description: Some("C back to A".to_string()),
            },
        )
        .unwrap();

        let cyclic_graph = KnowledgeRepository::get_knowledge_graph(&conn).unwrap();
        // 4 nodes total (solo, A, B, C)
        assert_eq!(cyclic_graph.nodes.len(), 4);
        assert_eq!(cyclic_graph.edges.len(), 3);

        let a_meta = cyclic_graph
            .nodes
            .iter()
            .find(|n| n.id == node_a.id)
            .unwrap();
        assert_eq!(a_meta.connection_count, 2); // 1 outgoing (A->B) + 1 incoming (C->A)

        // Verify directed edges preserved
        let edge_ab = cyclic_graph
            .edges
            .iter()
            .find(|e| e.source == node_a.id && e.target == node_b.id)
            .unwrap();
        assert_eq!(edge_ab.relation_type, "builds_on");
        assert_eq!(edge_ab.description, Some("A to B".to_string()));
    }
}
