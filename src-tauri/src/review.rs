use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReviewItem {
    pub item_type: String,
    pub item_id: String,
    pub due_at: String,
    pub stability: f64,
    pub difficulty: f64,
    pub reps: i64,
    pub lapses: i64,
    pub last_reviewed_at: Option<String>,
    pub prompt: String,
    pub answer: String,
}

pub fn due_items(conn: &Connection, limit: i64) -> Result<Vec<ReviewItem>, String> {
    enroll_concepts_and_cards(conn)?;
    let mut stmt = conn.prepare("SELECT item_type,item_id,due_at,stability,difficulty,reps,lapses,last_reviewed_at FROM review_items WHERE due_at <= ?1 ORDER BY due_at LIMIT ?2").map_err(|e| e.to_string())?;
    let now = chrono::Utc::now().to_rfc3339();
    let rows = stmt
        .query_map(params![now, limit.clamp(1, 5)], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, f64>(3)?,
                r.get::<_, f64>(4)?,
                r.get::<_, i64>(5)?,
                r.get::<_, i64>(6)?,
                r.get::<_, Option<String>>(7)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    let mut items = Vec::new();
    for row in rows {
        let (kind, id, due, stability, difficulty, reps, lapses, last) =
            row.map_err(|e| e.to_string())?;
        let (prompt,answer)=match kind.as_str(){
            "highlight"=>conn.query_row("SELECT selected_text,COALESCE(a.content,'') FROM highlights h LEFT JOIN annotations a ON a.highlight_id=h.id WHERE h.id=?1",params![id],|r|Ok((r.get(0)?,r.get(1)?))).unwrap_or_default(),
            "concept"=>conn.query_row("SELECT title,content FROM records WHERE id=?1",params![id],|r|Ok((r.get(0)?,r.get(1)?))).unwrap_or_default(),
            "card" => card_content(conn, &id).unwrap_or_default(),
            _ => (String::new(), String::new()),
        };
        if prompt.is_empty() {
            continue;
        }
        items.push(ReviewItem {
            item_type: kind,
            item_id: id,
            due_at: due,
            stability,
            difficulty,
            reps,
            lapses,
            last_reviewed_at: last,
            prompt,
            answer,
        });
    }
    Ok(items)
}

fn question_hash(question: &str) -> String {
    let mut hash: u32 = 2166136261;
    for byte in question.encode_utf16() {
        hash = (hash ^ u32::from(byte)).wrapping_mul(16777619);
    }
    format!("{hash:08x}")
}

fn parse_cards(content: &str) -> Vec<(String, String, String)> {
    content
        .lines()
        .filter_map(|line| {
            let (question, answer) = line.split_once("==")?;
            let question = question.trim();
            let answer = answer.trim();
            if question.is_empty() || answer.is_empty() {
                return None;
            }
            Some((
                question.to_string(),
                answer.to_string(),
                question_hash(question),
            ))
        })
        .collect()
}

fn enroll_concepts_and_cards(conn: &Connection) -> Result<(), String> {
    let due_tomorrow = (chrono::Utc::now() + chrono::Duration::days(1)).to_rfc3339();
    let mut stmt = conn
        .prepare("SELECT id,kind,content FROM records")
        .map_err(|e| e.to_string())?;
    let records = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    for record in records {
        let (id, kind, content) = record.map_err(|e| e.to_string())?;
        if kind == "concept" {
            conn.execute("INSERT INTO review_items(item_type,item_id,due_at) VALUES('concept',?1,?2) ON CONFLICT DO NOTHING", params![id,due_tomorrow]).map_err(|e|e.to_string())?;
        }
        for (question, _, hash) in parse_cards(&content) {
            let key = format!("{id}::{hash}");
            let _ = question;
            conn.execute("INSERT INTO review_items(item_type,item_id,due_at) VALUES('card',?1,?2) ON CONFLICT DO NOTHING", params![key,due_tomorrow]).map_err(|e|e.to_string())?;
        }
    }
    Ok(())
}

fn card_content(conn: &Connection, id: &str) -> Option<(String, String)> {
    let (record_id, hash) = id.split_once("::")?;
    let content: String = conn
        .query_row(
            "SELECT content FROM records WHERE id=?1",
            params![record_id],
            |r| r.get(0),
        )
        .ok()?;
    parse_cards(&content)
        .into_iter()
        .find(|(_, _, candidate)| candidate == hash)
        .map(|(q, a, _)| (q, a))
}

pub fn remember(conn: &Connection, kind: &str, id: &str) -> Result<(), String> {
    if !matches!(kind, "highlight" | "concept" | "card") || id.trim().is_empty() || id.len() > 300 {
        return Err("Invalid review item".into());
    }
    let exists = match kind {
        "highlight" => conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM highlights WHERE id=?1)",
                params![id],
                |r| r.get::<_, bool>(0),
            )
            .unwrap_or(false),
        "concept" => conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM records WHERE id=?1 AND kind='concept')",
                params![id],
                |r| r.get::<_, bool>(0),
            )
            .unwrap_or(false),
        "card" => card_content(conn, id).is_some(),
        _ => false,
    };
    if !exists {
        return Err("Review source was not found".into());
    }
    let due_tomorrow = (chrono::Utc::now() + chrono::Duration::days(1)).to_rfc3339();
    conn.execute("INSERT INTO review_items(item_type,item_id,due_at) VALUES(?1,?2,?3) ON CONFLICT(item_type,item_id) DO NOTHING",params![kind,id,due_tomorrow]).map_err(|e|e.to_string())?;
    Ok(())
}

pub fn grade(conn: &Connection, kind: &str, id: &str, rating: &str) -> Result<(), String> {
    if !matches!(kind, "highlight" | "concept" | "card") || id.trim().is_empty() || id.len() > 300 {
        return Err("Invalid review item".into());
    }
    if !matches!(rating, "again" | "hard" | "good" | "easy") {
        return Err("Rating must be Again, Hard, Good or Easy".into());
    }
    let (mut stability,mut difficulty,mut reps,mut lapses):(f64,f64,i64,i64)=conn.query_row("SELECT stability,difficulty,reps,lapses FROM review_items WHERE item_type=?1 AND item_id=?2",params![kind,id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).map_err(|e|format!("Review item not found: {e}"))?;
    let grade = match rating {
        "again" => 0,
        "hard" => 2,
        "good" => 3,
        "easy" => 4,
        _ => return Err("Rating must be Again, Hard, Good or Easy".into()),
    };
    let now = chrono::Utc::now();
    // SM-2 ease factor, with its 1.3 minimum. New rows use the schema default
    // of 5 as a sentinel for the standard starting ease of 2.5.
    difficulty = if difficulty == 5.0 { 2.5 } else { difficulty };
    difficulty = (difficulty
        + match grade {
            0 => -0.2,
            2 => -0.15,
            4 => 0.15,
            _ => 0.0,
        })
    .max(1.3);
    if grade == 0 {
        reps = 0;
        lapses += 1;
        stability = (stability * 0.2).max(0.01);
    } else {
        reps += 1;
        stability = match grade {
            2 => {
                if reps == 1 {
                    1.0
                } else {
                    (stability * 1.2).max(1.0)
                }
            }
            3 => match reps {
                1 => 1.0,
                2 => 6.0,
                _ => stability * difficulty,
            },
            _ => {
                if reps == 1 {
                    4.0
                } else {
                    stability * difficulty * 1.3
                }
            }
        };
    }
    let days = stability.min(3650.0);
    let due = if grade == 0 {
        now + chrono::Duration::minutes(10)
    } else {
        now + chrono::Duration::seconds((days * 86400.0) as i64)
    };
    conn.execute("UPDATE review_items SET due_at=?1,stability=?2,difficulty=?3,reps=?4,lapses=?5,last_reviewed_at=?6 WHERE item_type=?7 AND item_id=?8",params![due.to_rfc3339(),stability,difficulty,reps,lapses,now.to_rfc3339(),kind,id]).map_err(|e|e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;

    #[test]
    fn sm2_good_and_again_schedule_expected_intervals() {
        let conn = Connection::open_in_memory().unwrap();
        Database::run_migrations_up_to(&conn, crate::db::SCHEMA_VERSION).unwrap();
        let card_id = format!("note::{}", question_hash("Test question"));
        conn.execute("INSERT INTO records(id,title,content,created_at,updated_at,kind) VALUES('note','Test','Test question == Test answer','now','now','note')", []).unwrap();
        remember(&conn, "card", &card_id).unwrap();
        let before = chrono::Utc::now();
        grade(&conn, "card", &card_id, "good").unwrap();
        let due: String = conn
            .query_row("SELECT due_at FROM review_items", [], |r| r.get(0))
            .unwrap();
        let due = chrono::DateTime::parse_from_rfc3339(&due)
            .unwrap()
            .with_timezone(&chrono::Utc);
        assert!((due - before).num_hours() >= 23 && (due - before).num_hours() <= 25);
        grade(&conn, "card", &card_id, "again").unwrap();
        let due: String = conn
            .query_row("SELECT due_at FROM review_items", [], |r| r.get(0))
            .unwrap();
        let due = chrono::DateTime::parse_from_rfc3339(&due)
            .unwrap()
            .with_timezone(&chrono::Utc);
        let minutes = (due - chrono::Utc::now()).num_minutes();
        assert!((9..=10).contains(&minutes));
    }

    #[test]
    fn cards_are_scheduled_by_note_and_question_hash() {
        let conn = Connection::open_in_memory().unwrap();
        Database::run_migrations_up_to(&conn, crate::db::SCHEMA_VERSION).unwrap();
        let markdown = "What is a cell? == The basic unit of life.";
        conn.execute("INSERT INTO records(id,title,content,created_at,updated_at,kind) VALUES('note-card','Biology',?1,'now','now','note')", params![markdown]).unwrap();
        enroll_concepts_and_cards(&conn).unwrap();
        let key: String = conn
            .query_row(
                "SELECT item_id FROM review_items WHERE item_type='card'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            key,
            format!("note-card::{}", question_hash("What is a cell?"))
        );
        conn.execute(
            "UPDATE review_items SET due_at=?1 WHERE item_type='card'",
            params![chrono::Utc::now().to_rfc3339()],
        )
        .unwrap();
        let items = due_items(&conn, 5).unwrap();
        assert_eq!(
            (items[0].prompt.as_str(), items[0].answer.as_str()),
            ("What is a cell?", "The basic unit of life.")
        );
        let stored: String = conn
            .query_row(
                "SELECT content FROM records WHERE id='note-card'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(stored, markdown);
    }
}

pub mod commands {
    use super::*;
    use crate::db::Database;
    use tauri::State;

    #[tauri::command]
    pub fn list_due_review_items(db: State<'_, Database>) -> Result<Vec<ReviewItem>, String> {
        let conn = db.conn.lock().map_err(|e| e.to_string())?;
        due_items(&conn, 5)
    }

    #[tauri::command]
    pub fn remember_review_item(
        db: State<'_, Database>,
        item_type: String,
        item_id: String,
    ) -> Result<(), String> {
        let conn = db.conn.lock().map_err(|e| e.to_string())?;
        remember(&conn, &item_type, &item_id)
    }

    #[tauri::command]
    pub fn grade_review_item(
        db: State<'_, Database>,
        item_type: String,
        item_id: String,
        rating: String,
    ) -> Result<(), String> {
        let conn = db.conn.lock().map_err(|e| e.to_string())?;
        grade(&conn, &item_type, &item_id, &rating)
    }
}
