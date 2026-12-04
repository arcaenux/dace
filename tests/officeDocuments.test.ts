import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  getViewerType,
  isOfficeViewer,
  isTextViewer,
  viewerTypeLabel,
} from "../src/attachments/types.ts";

const WORD_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const SLIDES_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

test("Word and PowerPoint files get their own viewer types", () => {
  assert.equal(getViewerType(WORD_MIME, "thesis.docx"), "word");
  assert.equal(getViewerType("application/octet-stream", "Thesis.DOCX"), "word");
  assert.equal(getViewerType("application/zip", "lecture.pptx"), "slides");
  assert.equal(getViewerType(SLIDES_MIME, "lecture.pptx"), "slides");
});

test("older binary .doc and .ppt files stay generic", () => {
  assert.equal(getViewerType("application/msword", "old.doc"), "generic");
  assert.equal(getViewerType("application/vnd.ms-powerpoint", "old.ppt"), "generic");
  assert.equal(getViewerType("application/octet-stream", "sheet.xlsx"), "generic");
});

test("Word and slides open in the text reader with readable badges", () => {
  for (const type of ["word", "slides", "markdown", "text"] as const) {
    assert.equal(isTextViewer(type), true, type);
  }
  assert.equal(isTextViewer("pdf"), false);
  assert.equal(isOfficeViewer("word"), true);
  assert.equal(isOfficeViewer("markdown"), false);
  assert.equal(viewerTypeLabel("word"), "WORD");
  assert.equal(viewerTypeLabel("slides"), "SLIDES");
  assert.equal(viewerTypeLabel("pdf"), "PDF");
});

test("Reader and preview load Office files through the conversion command", () => {
  const reader = readFileSync("src/reader/ResearchReaderView.tsx", "utf8");
  const preview = readFileSync("src/attachments/DocumentPreviewModal.tsx", "utf8");
  const api = readFileSync("src/attachments/attachmentsApi.ts", "utf8");
  assert.match(reader, /isOfficeViewer\(type\)[\s\S]{0,120}readAttachmentDocumentText/);
  assert.match(reader, /isTextViewer\(viewerType\) \? \(/);
  assert.match(preview, /isOfficeViewer\(viewerType\)[\s\S]{0,120}readAttachmentDocumentText/);
  assert.match(api, /invoke<string>\("read_attachment_document_text"/);

  const lib = readFileSync("src-tauri/src/lib.rs", "utf8");
  assert.match(lib, /attachments::commands::read_attachment_document_text/);
  const commands = readFileSync("src-tauri/src/attachments/commands.rs", "utf8");
  assert.match(commands, /"docx", "pptx"/);
});
