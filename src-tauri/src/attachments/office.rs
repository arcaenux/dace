//! Reads Word (.docx) and PowerPoint (.pptx) files as Markdown-style text so
//! the Research Reader can show them, highlight them and build an outline,
//! without an external application.
//!
//! Both formats are zip archives of XML parts. Only the text is kept:
//! headings, paragraphs, lists, tables, slide titles and speaker notes.
//! Layout, fonts and pictures are not reproduced.

use std::collections::HashMap;
use std::io::{Cursor, Read};

use quick_xml::Reader;
use quick_xml::events::{BytesStart, Event};
use zip::ZipArchive;

/// Largest single XML part we are willing to inflate (guards against zip bombs).
const MAX_PART_BYTES: u64 = 32 * 1024 * 1024;
/// Largest text we hand back to the Reader.
const MAX_OUTPUT_CHARS: usize = 4 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OfficeKind {
    Word,
    PowerPoint,
}

impl OfficeKind {
    pub fn from_file_name(file_name: &str) -> Option<Self> {
        let lower = file_name.to_lowercase();
        if lower.ends_with(".docx") {
            Some(Self::Word)
        } else if lower.ends_with(".pptx") {
            Some(Self::PowerPoint)
        } else {
            None
        }
    }
}

pub fn office_to_markdown(kind: OfficeKind, bytes: &[u8]) -> Result<String, String> {
    let text = match kind {
        OfficeKind::Word => docx_to_markdown(bytes)?,
        OfficeKind::PowerPoint => pptx_to_markdown(bytes)?,
    };
    Ok(truncate_chars(text, MAX_OUTPUT_CHARS))
}

/// Document metadata stored in OOXML `docProps/core.xml`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct OfficeMetadata {
    pub title: Option<String>,
    pub author: Option<String>,
}

fn clean_metadata(value: &str) -> Option<String> {
    let collapsed = value.split_whitespace().collect::<Vec<_>>().join(" ");
    let limited: String = collapsed.chars().take(300).collect();
    let trimmed = limited.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

/// Best-effort title/creator extraction for Word and PowerPoint files. A
/// malformed or missing core-properties part simply yields no metadata.
pub fn extract_metadata(file_name: &str, bytes: &[u8]) -> OfficeMetadata {
    let Some(kind) = OfficeKind::from_file_name(file_name) else {
        return OfficeMetadata::default();
    };
    let what = match kind {
        OfficeKind::Word => "Word",
        OfficeKind::PowerPoint => "PowerPoint",
    };
    let Ok(mut archive) = open_archive(bytes, what) else {
        return OfficeMetadata::default();
    };
    let Ok(Some(xml)) = read_part(&mut archive, "docProps/core.xml") else {
        return OfficeMetadata::default();
    };

    let mut reader = Reader::from_reader(xml.as_slice());
    let mut buf = Vec::new();
    let mut active: Option<(bool /* title */, usize)> = None;
    let mut title_buf = String::new();
    let mut author_buf = String::new();

    while let Ok(event) = reader.read_event_into(&mut buf) {
        match event {
            Event::Eof => break,
            Event::Start(ref e) => {
                let name = local_name(e);
                if let Some((_, depth)) = active.as_mut() {
                    *depth += 1;
                } else if name == "title" {
                    title_buf.clear();
                    active = Some((true, 1));
                } else if name == "creator" {
                    author_buf.clear();
                    active = Some((false, 1));
                }
            }
            Event::Empty(ref e) => {
                // An empty title/creator element clears whatever was collected.
                let name = local_name(e);
                if active.is_none() {
                    if name == "title" {
                        title_buf.clear();
                    } else if name == "creator" {
                        author_buf.clear();
                    }
                }
            }
            Event::Text(ref e) => {
                if let Some((is_title, _)) = active {
                    let target = if is_title {
                        &mut title_buf
                    } else {
                        &mut author_buf
                    };
                    target.push_str(e);
                }
            }
            Event::GeneralRef(ref e) => {
                if let Some((is_title, _)) = active {
                    let target = if is_title {
                        &mut title_buf
                    } else {
                        &mut author_buf
                    };
                    target.push_str(&resolve_ref(e));
                }
            }
            Event::End(_) => {
                if let Some((_, depth)) = active.as_mut() {
                    *depth = depth.saturating_sub(1);
                    if *depth == 0 {
                        active = None;
                    }
                }
            }
            _ => {}
        }
        buf.clear();
    }

    OfficeMetadata {
        title: clean_metadata(&title_buf),
        author: clean_metadata(&author_buf),
    }
}

fn truncate_chars(mut text: String, max: usize) -> String {
    if text.len() <= max {
        return text;
    }
    let mut cut = max;
    while !text.is_char_boundary(cut) {
        cut -= 1;
    }
    text.truncate(cut);
    text.push_str("\n\n… (document shortened: it is too long to show in full)");
    text
}

fn open_archive<'a>(bytes: &'a [u8], what: &str) -> Result<ZipArchive<Cursor<&'a [u8]>>, String> {
    ZipArchive::new(Cursor::new(bytes)).map_err(|_| {
        format!(
            "This file is not a readable {what} document. Dace reads the modern format; \
             re-save older files from Office as {}.",
            if what == "Word" { ".docx" } else { ".pptx" }
        )
    })
}

fn read_part(
    archive: &mut ZipArchive<Cursor<&[u8]>>,
    name: &str,
) -> Result<Option<Vec<u8>>, String> {
    let file = match archive.by_name(name) {
        Ok(file) => file,
        Err(zip::result::ZipError::FileNotFound) => return Ok(None),
        Err(err) => return Err(format!("Could not read {name}: {err}")),
    };
    let mut data = Vec::new();
    file.take(MAX_PART_BYTES)
        .read_to_end(&mut data)
        .map_err(|err| format!("Could not read {name}: {err}"))?;
    Ok(Some(data))
}

fn local_name(e: &BytesStart) -> String {
    e.local_name().as_ref().to_string()
}

fn attr(e: &BytesStart, key: &str) -> Option<String> {
    e.attributes()
        .flatten()
        .find(|a| a.key.local_name().as_ref() == key)
        .map(|a| a.value.to_string())
}

/// Resolve `&amp;`-style references the reader reports separately from text.
fn resolve_ref(raw: &str) -> String {
    match raw {
        "amp" => "&".into(),
        "lt" => "<".into(),
        "gt" => ">".into(),
        "quot" => "\"".into(),
        "apos" => "'".into(),
        _ => {
            let s = raw;
            let code = if let Some(hex) = s.strip_prefix("#x").or_else(|| s.strip_prefix("#X")) {
                u32::from_str_radix(hex, 16).ok()
            } else if let Some(dec) = s.strip_prefix('#') {
                dec.parse::<u32>().ok()
            } else {
                None
            };
            code.and_then(char::from_u32)
                .map(String::from)
                .unwrap_or_default()
        }
    }
}

/// Output blocks; list items and table rows sit on adjacent lines, other
/// blocks are separated by a blank line.
#[derive(Default)]
struct Blocks {
    out: String,
    last_tight: bool,
}

impl Blocks {
    fn push(&mut self, line: &str, tight: bool) {
        if !self.out.is_empty() {
            self.out.push_str(if tight && self.last_tight {
                "\n"
            } else {
                "\n\n"
            });
        }
        self.out.push_str(line);
        self.last_tight = tight;
    }

    fn finish(self) -> String {
        self.out.trim().to_string()
    }
}

fn table_row(cells: &[String]) -> String {
    let cells: Vec<String> = cells
        .iter()
        .map(|c| c.trim().replace('|', "\\|").replace('\n', " "))
        .collect();
    format!("| {} |", cells.join(" | "))
}

fn table_separator(columns: usize) -> String {
    format!("|{}", " --- |".repeat(columns.max(1)))
}

// ---------------------------------------------------------------------------
// Word
// ---------------------------------------------------------------------------

fn heading_level_from_style(style: &str) -> Option<usize> {
    let lower = style.to_lowercase().replace(' ', "");
    if lower == "title" {
        return Some(1);
    }
    if lower == "subtitle" {
        return Some(2);
    }
    // "Heading1", "heading 2", and localized ids such as "berschrift1" or
    // "Titre1" end with the level digit.
    let looks_like_heading = ["heading", "berschrift", "titre", "titulo", "título", "kop"]
        .iter()
        .any(|word| lower.contains(word));
    if !looks_like_heading {
        return None;
    }
    let digits: String = lower
        .chars()
        .rev()
        .take_while(|c| c.is_ascii_digit())
        .collect();
    let level: usize = digits.chars().rev().collect::<String>().parse().ok()?;
    (1..=9).contains(&level).then_some(level.min(4))
}

/// Word's built-in list styles ("ListBullet", "ListNumber2", …) make a
/// paragraph a list item without any numbering of its own.
fn list_level_from_style(style: &str) -> Option<usize> {
    let lower = style.to_lowercase().replace(' ', "");
    let rest = lower
        .strip_prefix("listbullet")
        .or_else(|| lower.strip_prefix("listnumber"))?;
    let level: usize = if rest.is_empty() {
        1
    } else {
        rest.parse().ok()?
    };
    Some(level.saturating_sub(1))
}

#[derive(Default)]
struct WordParagraph {
    text: String,
    heading: Option<usize>,
    list_level: Option<usize>,
}

pub fn docx_to_markdown(bytes: &[u8]) -> Result<String, String> {
    let mut archive = open_archive(bytes, "Word")?;
    let xml = read_part(&mut archive, "word/document.xml")?
        .ok_or("This Word file has no document body.")?;

    let mut reader = Reader::from_reader(xml.as_slice());
    let mut buf = Vec::new();
    let mut blocks = Blocks::default();

    // A stack, because text boxes put whole paragraphs inside a paragraph.
    let mut paras: Vec<WordParagraph> = Vec::new();
    let mut in_run = false;
    let mut in_text = false;
    let mut table_depth = 0usize;
    let mut row: Vec<String> = Vec::new();
    let mut cell = String::new();
    let mut row_index = 0usize;

    loop {
        let event = reader
            .read_event_into(&mut buf)
            .map_err(|err| format!("This Word file could not be read: {err}"))?;
        match event {
            Event::Eof => break,
            Event::Start(ref e) | Event::Empty(ref e) => {
                let is_empty = matches!(event, Event::Empty(_));
                match local_name(e).as_str() {
                    "p" if !is_empty => paras.push(WordParagraph::default()),
                    "r" if !is_empty => in_run = true,
                    "pStyle" => {
                        if let (Some(p), Some(style)) = (paras.last_mut(), attr(e, "val")) {
                            p.heading = heading_level_from_style(&style);
                            // "List Bullet 2" and friends number through the style.
                            if p.list_level.is_none() {
                                p.list_level = list_level_from_style(&style);
                            }
                        }
                    }
                    "outlineLvl" => {
                        if let (Some(p), Some(level)) = (paras.last_mut(), attr(e, "val")) {
                            if p.heading.is_none() {
                                p.heading = level
                                    .parse::<usize>()
                                    .ok()
                                    .filter(|l| *l < 9)
                                    .map(|l| (l + 1).min(4));
                            }
                        }
                    }
                    "numPr" => {
                        if let Some(p) = paras.last_mut() {
                            p.list_level.get_or_insert(0);
                        }
                    }
                    "ilvl" => {
                        if let (Some(p), Some(level)) = (paras.last_mut(), attr(e, "val")) {
                            p.list_level = Some(level.parse().unwrap_or(0));
                        }
                    }
                    "t" if !is_empty => in_text = true,
                    "tab" if in_run => {
                        if let Some(p) = paras.last_mut() {
                            p.text.push('\t');
                        }
                    }
                    "br" | "cr" if in_run => {
                        if let Some(p) = paras.last_mut() {
                            p.text.push('\n');
                        }
                    }
                    "tbl" if !is_empty => {
                        table_depth += 1;
                        if table_depth == 1 {
                            row_index = 0;
                            // Start the table on its own, after a blank line.
                            blocks.last_tight = false;
                        }
                    }
                    "tr" if !is_empty && table_depth == 1 => row.clear(),
                    "tc" if !is_empty && table_depth == 1 => cell.clear(),
                    _ => {}
                }
            }
            Event::Text(ref e) if in_text => {
                if let Some(p) = paras.last_mut() {
                    p.text.push_str(e);
                }
            }
            Event::GeneralRef(ref e) if in_text => {
                if let Some(p) = paras.last_mut() {
                    p.text.push_str(&resolve_ref(e));
                }
            }
            Event::End(ref e) => match e.local_name().as_ref() {
                "t" => in_text = false,
                "r" => in_run = false,
                "p" => {
                    let Some(p) = paras.pop() else { continue };
                    let text = p.text.trim_end().to_string();
                    if table_depth > 0 {
                        if !text.trim().is_empty() {
                            if !cell.is_empty() {
                                cell.push(' ');
                            }
                            cell.push_str(text.trim());
                        }
                    } else if !text.trim().is_empty() {
                        if let Some(level) = p.heading {
                            blocks.push(&format!("{} {}", "#".repeat(level), text.trim()), false);
                        } else if let Some(level) = p.list_level {
                            blocks.push(
                                &format!("{}- {}", "  ".repeat(level.min(6)), text.trim()),
                                true,
                            );
                        } else {
                            blocks.push(&text, false);
                        }
                    }
                }
                "tc" if table_depth == 1 => row.push(std::mem::take(&mut cell)),
                "tr" if table_depth == 1 => {
                    if row.iter().any(|c| !c.trim().is_empty()) {
                        blocks.push(&table_row(&row), true);
                        if row_index == 0 {
                            blocks.push(&table_separator(row.len()), true);
                        }
                        row_index += 1;
                    }
                }
                "tbl" => {
                    table_depth = table_depth.saturating_sub(1);
                    if table_depth == 0 {
                        blocks.last_tight = false;
                    }
                }
                _ => {}
            },
            _ => {}
        }
        buf.clear();
    }

    let text = blocks.finish();
    if text.is_empty() {
        return Ok("(This Word document has no text.)".into());
    }
    Ok(text)
}

// ---------------------------------------------------------------------------
// PowerPoint
// ---------------------------------------------------------------------------

/// Join a relationship target onto the folder of the part that refers to it.
fn resolve_target(base_dir: &str, target: &str) -> String {
    if let Some(absolute) = target.strip_prefix('/') {
        return absolute.to_string();
    }
    let mut parts: Vec<&str> = base_dir.split('/').filter(|p| !p.is_empty()).collect();
    for piece in target.split('/') {
        match piece {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other),
        }
    }
    parts.join("/")
}

/// Relationship id → resolved part path, from a `_rels/*.rels` file.
fn read_relationships(
    archive: &mut ZipArchive<Cursor<&[u8]>>,
    rels_path: &str,
    base_dir: &str,
) -> Result<Vec<(String, String, String)>, String> {
    let Some(xml) = read_part(archive, rels_path)? else {
        return Ok(Vec::new());
    };
    let mut reader = Reader::from_reader(xml.as_slice());
    let mut buf = Vec::new();
    let mut rels = Vec::new();
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Eof) => break,
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e))
                if e.local_name().as_ref() == "Relationship" =>
            {
                if let (Some(id), Some(target)) = (attr(e, "Id"), attr(e, "Target")) {
                    let kind = attr(e, "Type").unwrap_or_default();
                    rels.push((id, resolve_target(base_dir, &target), kind));
                }
            }
            Ok(_) => {}
            Err(err) => return Err(format!("This PowerPoint file could not be read: {err}")),
        }
        buf.clear();
    }
    Ok(rels)
}

/// Slide part paths in presentation order.
fn slide_order(archive: &mut ZipArchive<Cursor<&[u8]>>) -> Result<Vec<String>, String> {
    let rels: HashMap<String, String> =
        read_relationships(archive, "ppt/_rels/presentation.xml.rels", "ppt")?
            .into_iter()
            .map(|(id, target, _)| (id, target))
            .collect();

    let mut ordered = Vec::new();
    if let Some(xml) = read_part(archive, "ppt/presentation.xml")? {
        let mut reader = Reader::from_reader(xml.as_slice());
        let mut buf = Vec::new();
        loop {
            match reader.read_event_into(&mut buf) {
                Ok(Event::Eof) => break,
                Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e))
                    if e.local_name().as_ref() == "sldId" =>
                {
                    if let Some(path) = attr_rid(e).and_then(|rid| rels.get(&rid)) {
                        ordered.push(path.clone());
                    }
                }
                Ok(_) => {}
                Err(err) => return Err(format!("This PowerPoint file could not be read: {err}")),
            }
            buf.clear();
        }
    }

    if ordered.is_empty() {
        // Fall back to the numbers in the part names.
        let mut numbered: Vec<(u32, String)> = archive
            .file_names()
            .filter_map(|name| {
                let name = name.ok()?;
                let number = name
                    .strip_prefix("ppt/slides/slide")?
                    .strip_suffix(".xml")?;
                Some((number.parse().ok()?, name.to_string()))
            })
            .collect();
        numbered.sort();
        ordered = numbered.into_iter().map(|(_, name)| name).collect();
    }
    Ok(ordered)
}

/// The `r:id` attribute (namespaced, so `id` alone would match `sldId@id`).
fn attr_rid(e: &BytesStart) -> Option<String> {
    e.attributes()
        .flatten()
        .find(|a| {
            let key = a.key.as_ref();
            key.ends_with(":id") && key != "id"
        })
        .map(|a| a.value.to_string())
}

#[derive(Default)]
struct SlideText {
    title: Vec<String>,
    lines: Vec<String>,
}

/// Collect the text of one slide (or notes page).
fn read_slide(xml: &[u8], notes: bool) -> Result<SlideText, String> {
    let mut reader = Reader::from_reader(xml);
    let mut buf = Vec::new();
    let mut slide = SlideText::default();

    // Placeholder type of the current shape: None = plain text box,
    // Some("") = body placeholder without an explicit type.
    let mut placeholder: Option<String> = None;
    let mut in_shape = false;
    let mut paragraph: Option<(String, usize)> = None;
    let mut in_text = false;
    let mut table_depth = 0usize;
    let mut row: Vec<String> = Vec::new();
    let mut cell = String::new();
    let mut row_index = 0usize;

    loop {
        let event = reader
            .read_event_into(&mut buf)
            .map_err(|err| format!("This PowerPoint file could not be read: {err}"))?;
        match event {
            Event::Eof => break,
            Event::Start(ref e) | Event::Empty(ref e) => {
                let is_empty = matches!(event, Event::Empty(_));
                match local_name(e).as_str() {
                    "sp" if !is_empty => {
                        in_shape = true;
                        placeholder = None;
                    }
                    "ph" if in_shape => placeholder = Some(attr(e, "type").unwrap_or_default()),
                    "p" if !is_empty => paragraph = Some((String::new(), 0)),
                    "pPr" => {
                        if let (Some(p), Some(level)) = (paragraph.as_mut(), attr(e, "lvl")) {
                            p.1 = level.parse().unwrap_or(0);
                        }
                    }
                    "t" if !is_empty => in_text = true,
                    "br" => {
                        if let Some(p) = paragraph.as_mut() {
                            p.0.push(' ');
                        }
                    }
                    "tbl" if !is_empty => {
                        table_depth += 1;
                        if table_depth == 1 {
                            row_index = 0;
                        }
                    }
                    "tr" if !is_empty && table_depth == 1 => row.clear(),
                    "tc" if !is_empty && table_depth == 1 => cell.clear(),
                    _ => {}
                }
            }
            Event::Text(ref e) if in_text => {
                if let Some(p) = paragraph.as_mut() {
                    p.0.push_str(e);
                }
            }
            Event::GeneralRef(ref e) if in_text => {
                if let Some(p) = paragraph.as_mut() {
                    p.0.push_str(&resolve_ref(e));
                }
            }
            Event::End(ref e) => match e.local_name().as_ref() {
                "t" => in_text = false,
                "sp" | "graphicFrame" => {
                    in_shape = false;
                    placeholder = None;
                    // Leave a blank line between shapes.
                    if slide.lines.last().is_some_and(|line| !line.is_empty()) {
                        slide.lines.push(String::new());
                    }
                }
                "p" => {
                    let Some((text, level)) = paragraph.take() else {
                        continue;
                    };
                    let text = text.trim().to_string();
                    if text.is_empty() {
                        continue;
                    }
                    if table_depth > 0 {
                        if !cell.is_empty() {
                            cell.push(' ');
                        }
                        cell.push_str(&text);
                        continue;
                    }
                    let kind = placeholder.as_deref();
                    // Slide numbers, dates, footers and the notes page's slide
                    // picture carry no reading text.
                    if matches!(kind, Some("sldNum" | "dt" | "ftr" | "hdr" | "sldImg")) {
                        continue;
                    }
                    if notes {
                        if matches!(kind, Some("body") | Some("")) || kind.is_none() {
                            slide.lines.push(text);
                        }
                        continue;
                    }
                    match kind {
                        Some("title" | "ctrTitle") => slide.title.push(text),
                        Some("subTitle") => slide.lines.push(text),
                        // Body placeholders are bulleted by default.
                        Some(_) => {
                            slide
                                .lines
                                .push(format!("{}- {}", "  ".repeat(level.min(6)), text))
                        }
                        None => slide.lines.push(text),
                    }
                }
                "tc" if table_depth == 1 => row.push(std::mem::take(&mut cell)),
                "tr" if table_depth == 1 => {
                    if row.iter().any(|c| !c.trim().is_empty()) {
                        slide.lines.push(table_row(&row));
                        if row_index == 0 {
                            slide.lines.push(table_separator(row.len()));
                        }
                        row_index += 1;
                    }
                }
                "tbl" => table_depth = table_depth.saturating_sub(1),
                _ => {}
            },
            _ => {}
        }
        buf.clear();
    }
    Ok(slide)
}

pub fn pptx_to_markdown(bytes: &[u8]) -> Result<String, String> {
    let mut archive = open_archive(bytes, "PowerPoint")?;
    let slides = slide_order(&mut archive)?;
    if slides.is_empty() {
        return Ok("(This presentation has no slides.)".into());
    }

    let mut out = String::new();
    for (index, path) in slides.iter().enumerate() {
        let Some(xml) = read_part(&mut archive, path)? else {
            continue;
        };
        let slide = read_slide(&xml, false)?;

        let title = slide.title.join(" — ");
        if !out.is_empty() {
            out.push_str("\n\n");
        }
        if title.is_empty() {
            out.push_str(&format!("# Slide {}", index + 1));
        } else {
            out.push_str(&format!("# Slide {}: {}", index + 1, title));
        }
        let body = slide.lines.join("\n");
        let body = body.trim();
        if !body.is_empty() {
            out.push_str("\n\n");
            out.push_str(body);
        }

        // Speaker notes live in a separate part linked from the slide.
        let (dir, file) = path.rsplit_once('/').unwrap_or(("", path.as_str()));
        let rels_path = format!("{dir}/_rels/{file}.rels");
        let notes_path = read_relationships(&mut archive, &rels_path, dir)?
            .into_iter()
            .find(|(_, _, kind)| kind.ends_with("/notesSlide"))
            .map(|(_, target, _)| target);
        if let Some(notes_path) = notes_path {
            if let Some(xml) = read_part(&mut archive, &notes_path)? {
                let notes = read_slide(&xml, true)?;
                if notes.lines.iter().any(|line| !line.is_empty()) {
                    out.push_str("\n\nSpeaker notes:\n");
                    out.push_str(
                        &notes
                            .lines
                            .iter()
                            .filter(|line| !line.is_empty())
                            .map(|line| format!("> {line}"))
                            .collect::<Vec<_>>()
                            .join("\n"),
                    );
                }
            }
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;

    fn build_zip(parts: &[(&str, &str)]) -> Vec<u8> {
        let mut cursor = Cursor::new(Vec::new());
        {
            let mut writer = zip::ZipWriter::new(&mut cursor);
            let options =
                SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
            for (name, body) in parts {
                writer.start_file(*name, options).unwrap();
                writer.write_all(body.as_bytes()).unwrap();
            }
            writer.finish().unwrap();
        }
        cursor.into_inner()
    }

    const W: &str = r#"xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main""#;

    #[test]
    fn docx_headings_lists_tables_and_entities() {
        let body = format!(
            r#"<?xml version="1.0"?><w:document {W}><w:body>
            <w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>Study plan</w:t></w:r></w:p>
            <w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>Goals</w:t></w:r></w:p>
            <w:p><w:r><w:t xml:space="preserve">Read </w:t></w:r><w:r><w:t>Smith &amp; Jones</w:t></w:r></w:p>
            <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>First</w:t></w:r></w:p>
            <w:p><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Nested</w:t></w:r></w:p>
            <w:tbl><w:tr><w:tc><w:p><w:r><w:t>Name</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Score</w:t></w:r></w:p></w:tc></w:tr>
            <w:tr><w:tc><w:p><w:r><w:t>A|B</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>9</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
            <w:p><w:r><w:t>After</w:t></w:r></w:p>
            </w:body></w:document>"#
        );
        let bytes = build_zip(&[("word/document.xml", &body)]);
        let md = docx_to_markdown(&bytes).unwrap();
        assert_eq!(
            md,
            "# Study plan\n\n## Goals\n\nRead Smith & Jones\n\n- First\n  - Nested\n\n\
             | Name | Score |\n| --- | --- |\n| A\\|B | 9 |\n\nAfter"
        );
    }

    #[test]
    fn pptx_slides_follow_presentation_order_with_notes() {
        let p = r#"xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships""#;
        let presentation = format!(
            r#"<p:presentation {p}><p:sldIdLst><p:sldId id="256" r:id="rId3"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst></p:presentation>"#
        );
        let rels = r#"<Relationships><Relationship Id="rId2" Type="x/slide" Target="slides/slide1.xml"/><Relationship Id="rId3" Type="x/slide" Target="slides/slide2.xml"/></Relationships>"#;
        let slide = |title: &str, body: &str| {
            format!(
                r#"<p:sld {p}><p:cSld><p:spTree>
                <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>{title}</a:t></a:r></a:p></p:txBody></p:sp>
                <p:sp><p:nvSpPr><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>{body}</a:t></a:r></a:p><a:p><a:pPr lvl="1"/><a:r><a:t>Detail</a:t></a:r></a:p></p:txBody></p:sp>
                <p:sp><p:nvSpPr><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>7</a:t></a:r></a:p></p:txBody></p:sp>
                </p:spTree></p:cSld></p:sld>"#
            )
        };
        let slide1 = slide("Second", "Body two");
        let slide2 = slide("First", "Body one");
        let slide2_rels = r#"<Relationships><Relationship Id="rId1" Type="http://x/relationships/notesSlide" Target="../notesSlides/notesSlide9.xml"/></Relationships>"#;
        let notes = format!(
            r#"<p:notes {p}><p:cSld><p:spTree>
            <p:sp><p:nvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr></p:sp>
            <p:sp><p:nvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Say hello</a:t></a:r></a:p></p:txBody></p:sp>
            <p:sp><p:nvSpPr><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>1</a:t></a:r></a:p></p:txBody></p:sp>
            </p:spTree></p:cSld></p:notes>"#
        );
        let bytes = build_zip(&[
            ("ppt/presentation.xml", &presentation),
            ("ppt/_rels/presentation.xml.rels", rels),
            ("ppt/slides/slide1.xml", &slide1),
            ("ppt/slides/slide2.xml", &slide2),
            ("ppt/slides/_rels/slide2.xml.rels", slide2_rels),
            ("ppt/notesSlides/notesSlide9.xml", &notes),
        ]);
        let md = pptx_to_markdown(&bytes).unwrap();
        assert_eq!(
            md,
            "# Slide 1: First\n\n- Body one\n  - Detail\n\nSpeaker notes:\n> Say hello\n\n\
             # Slide 2: Second\n\n- Body two\n  - Detail"
        );
    }

    #[test]
    fn rejects_non_zip_files_with_a_clear_message() {
        let err = docx_to_markdown(b"\xD0\xCF\x11\xE0 old binary .doc").unwrap_err();
        assert!(err.contains(".docx"), "{err}");
        let err = pptx_to_markdown(b"not a zip").unwrap_err();
        assert!(err.contains(".pptx"), "{err}");
    }

    #[test]
    fn localized_heading_styles_are_recognised() {
        assert_eq!(heading_level_from_style("Heading1"), Some(1));
        assert_eq!(heading_level_from_style("heading 3"), Some(3));
        assert_eq!(heading_level_from_style("berschrift2"), Some(2));
        assert_eq!(heading_level_from_style("Heading7"), Some(4));
        assert_eq!(heading_level_from_style("Normal"), None);
        assert_eq!(heading_level_from_style("ListParagraph"), None);
    }

    #[test]
    fn word_list_styles_become_bullets() {
        assert_eq!(list_level_from_style("ListBullet"), Some(0));
        assert_eq!(list_level_from_style("List Bullet 2"), Some(1));
        assert_eq!(list_level_from_style("ListNumber3"), Some(2));
        assert_eq!(list_level_from_style("ListParagraph"), None);
        assert_eq!(list_level_from_style("Normal"), None);
    }

    #[test]
    fn relationship_targets_resolve_relative_paths() {
        assert_eq!(
            resolve_target("ppt/slides", "../notesSlides/n1.xml"),
            "ppt/notesSlides/n1.xml"
        );
        assert_eq!(
            resolve_target("ppt", "slides/slide1.xml"),
            "ppt/slides/slide1.xml"
        );
        assert_eq!(
            resolve_target("ppt", "/ppt/slides/slide1.xml"),
            "ppt/slides/slide1.xml"
        );
    }

    #[test]
    fn extract_title_and_creator_from_core_properties() {
        let core = r#"<?xml version="1.0" encoding="UTF-8"?>
            <cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">
              <dc:title>  Attention &amp; Memory  </dc:title>
              <dc:creator>Ada Lovelace</dc:creator>
            </cp:coreProperties>"#;
        let bytes = build_zip(&[("docProps/core.xml", core)]);
        let meta = extract_metadata("paper.docx", &bytes);
        assert_eq!(meta.title.as_deref(), Some("Attention & Memory"));
        assert_eq!(meta.author.as_deref(), Some("Ada Lovelace"));

        let empty = extract_metadata("notes.txt", b"not a zip");
        assert_eq!(empty.title, None);
        assert_eq!(empty.author, None);
    }
}
