# Stage 7a — Daily review and recall

## 1. What changed

- Added Daily review to Home as an optional extra that defaults on. Existing installs get a one-time notice with Keep on and Turn off choices. Home shows up to five due items.
- Added one additive SQLite migration for persistent review scheduling. New items are due the next day; Again schedules another review in ten minutes. Ratings use SM-2 intervals and ease factors.
- Highlights enroll through **Remember this** or, when enabled in Settings, automatically for Important and Definition types. Concept notes and flashcards are enrolled when Home loads review items.
- A Markdown line written as `Question == Answer` appears as a card marker in the note editor. Its text stays unchanged; its review key is the note ID and an eight-character question hash.
- Added Reader Recall mode. PDF highlight overlays blur separately until clicked or activated from the keyboard.
- Backup snapshots include review schedule rows.

## 2. Files changed or added

- **Backend and schema:** `src-tauri/src/db.rs`, `src-tauri/src/review.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/reader/repository.rs`, `src-tauri/src/reader/tests.rs`, `src-tauri/src/settings/mod.rs`, `src-tauri/src/backup/tests.rs`.
- **Extra and settings:** `src/extras/dailyReview/manifest.ts`, `DailyReviewExtra.tsx`, `flashcards.ts`, `reviewApi.ts`, `src/extras/registry.ts`, `src/extras/types.ts`, `src/settings/SettingsView.tsx`, `src/settings/settingsSchema.ts`, `src/settings/types.ts`.
- **Notes and Reader:** `src/knowledge/RecordEditor.tsx`, `src/reader/ReaderDrawer.tsx`, `ReaderToolbar.tsx`, `ResearchReaderView.tsx`, `PdfViewer.tsx`, `ContinuousPdfViewer.tsx`, `src/workspace/WorkspaceIntro.tsx`.
- **Styles and tests:** `src/styles/cinematic-home.css`, `knowledge-desk.css`, `reader.css`, `tests/dailyReview.test.ts`, `tests/settingsSystem.test.ts`, `package.json`.
- **Documentation:** `CHANGELOG.md`, `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `docs/EXTRAS.md`, `docs/ARCHITECTURE.md`, `docs/PLAN.md`, this report.

## 3. Migration and backups

- Migration **14** adds `review_items` with item type, item ID, due date, stability, difficulty, repetitions, lapses and last review time, plus an index on due date. It is additive and transactional.
- The realistic version 5 upgrade test applies migrations step by step through 14, checks the existing notes, tags, links, attachments, highlights, comments, groups and Reader-note tags, and verifies rerunning migration 14 leaves its review row and migration history unchanged.
- Backup snapshot coverage verifies a review row is retained. Existing version 5 backup-upgrade and legacy `.ndarchive` restore tests remain in the full Rust suite.

## 4. Quality checks

- `npm ci` — passed.
- `npm test` — 191 passed, 0 failed.
- `npx tsc --noEmit` — passed.
- `npm run build` — passed. Vite reported the existing large-bundle advisory and Tauri event mixed-import advisory.
- `cargo test --manifest-path src-tauri/Cargo.toml` — 98 passed, 0 failed.
- `cargo clippy --manifest-path src-tauri/Cargo.toml` — passed with 25 warnings; main baseline is 25.
- `git diff --check` — passed.
- Changed Rust files were formatted with `rustfmt --edition 2024`.

## 5. What to test by hand in the desktop app

1. Open Home. On first use, choose **Keep on** in the Daily review notice. Confirm the Daily review panel appears. In Settings → Extras, turn it off and back on.
2. Open a PDF, select three passages, and choose **Remember this** for each in the Highlights panel.
3. In a note, type `What is a cell? == The basic unit of life.` on its own line. Confirm a Card marker appears, save, close and reopen the note, and confirm the Markdown line is unchanged.
4. Return the next day. Confirm the three passages and card appear in Daily review. Reveal each answer, rate one Good and another Again. Confirm Good schedules a later date and Again returns in about ten minutes.
5. Turn on **Remember important and definition highlights automatically** in Settings → Extras. Create one highlight of each type, then confirm they appear in review the next day. Turn that setting off and confirm later highlights of those types are not enrolled automatically.
6. Open a PDF with several highlights and turn on **Recall** in the Reader toolbar. Confirm each highlight is blurred independently; click or keyboard-activate one and confirm only that one is revealed. Turn Recall off and on to reset the revealed highlights.
7. Export a backup and restore it in a disposable test library. Confirm review schedules survive. Do not restore over a library containing notes or documents you need.

## 6. Unsure, skipped or risky

- I did not launch the desktop app, open a real Dace data folder or vault, or visually inspect the requested light/dark modes and 960×600–2560×1440 window range. The numbered desktop checks remain for manual verification.
- The automated tests verify scheduling, card parsing, migration and backup snapshots; they do not wait a real day or exercise the desktop UI.
- No dependencies, network calls, CSP changes, app identifiers or release settings were added or changed.

## 7. Branch, commits and push

- Branch: `feat/stage-7a-review`, based on `main` containing Stage 6.
- Commits: `7d44b87 feat(review): add daily review and recall mode`; `6479d18 docs(stage-7a): record daily review completion`; `ff7889b docs(stage-7a): record branch push status`.
- Push: pushed to `origin/feat/stage-7a-review`. The final report and plan status update are included in the pushed branch.
