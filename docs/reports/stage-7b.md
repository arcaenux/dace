# Stage 7b — Semantic links and meaning search

## 1. What changed

- Added an opt-in local meaning model flow in Settings → Extras. Dace asks first, reports download/indexing progress, verifies the quantized all-MiniLM-L6-v2 file with SHA-256, and removes partial model files on download or verification failure.
- Added background indexing for saved notes and highlights. Text is split with the model tokenizer into chunks of at most 256 tokens, changed items are skipped by content hash, work is batched, indexing pauses while the note editor has focus, and the model unloads after five idle minutes.
- Added local meaning search and semantic suggestions in Related with layer 2 and the reason “similar meaning”. Existing suggestion accept/dismiss actions apply.
- Turning the feature off asks first, then removes the model cache, vectors and semantic suggestions. Backup snapshots omit semantic data, and enabled installations rebuild the index after restore/startup.

## 2. Files changed or added

- `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`
- `src-tauri/src/db.rs`, `src-tauri/src/semantic.rs`, `src-tauri/src/lib.rs`
- `src-tauri/src/backup/service.rs`, `src-tauri/src/backup/tests.rs`
- `src-tauri/src/knowledge/commands.rs`, `src-tauri/src/knowledge/repository.rs`
- `src-tauri/src/reader/commands.rs`, `src-tauri/src/settings/mod.rs`
- `src/documents/SearchEverythingDialog.tsx`, `src/documents/documentTextApi.ts`
- `src/editor/RichTextEditor.tsx`, `src/knowledge/RecordEditor.tsx`
- `src/settings/SettingsView.tsx`, `src/settings/semanticApi.ts`, `src/settings/settingsSchema.ts`, `src/settings/types.ts`
- `tests/settingsSystem.test.ts`
- `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `CHANGELOG.md`
- `docs/ARCHITECTURE.md`, `docs/PLAN.md`, `docs/reports/stage-7b.md`

## 3. Migration

- Migration 15 adds `semantic_chunks`, the sqlite-vec virtual table `semantic_vectors` with 384-dimensional float vectors, and `semantic_link_suggestions`, all in one transaction. It records version 15 and sets `SCHEMA_VERSION` to 15.
- Tested through a realistic version-5 database upgrade to version 15, repeated migration execution, preservation checks for the original library rows, and backup snapshot checks that semantic chunk, vector and suggestion rows are omitted while the live database remains usable.
- Compatibility note: migration 13 constrains `link_suggestions.layer` to `(1, 3)`. Migration 15 is additive-only, so semantic suggestion state is stored in the new `semantic_link_suggestions` table and adapted to layer 2 by the existing Related API. Existing suggestion rows and decisions remain intact.

## 4. Quality checks

- `npm ci`: passed; 92 packages installed, audit reported 0 vulnerabilities.
- `npm test`: passed, 191 tests.
- `npx tsc --noEmit`: passed.
- `npm run build`: passed. Vite reported the existing large-chunk and mixed dynamic-import warnings.
- `cargo test --manifest-path src-tauri/Cargo.toml --lib`: passed, 99 tests.
- `cargo clippy --manifest-path src-tauri/Cargo.toml`: passed, 25 warnings. Main baseline: 25 warnings. Stage 7b adds no Clippy warnings.

## 5. What to test by hand in the desktop app

1. Open Settings, choose Extras, and switch on **Related by meaning**.
2. Read the local-only explanation and confirm the roughly 23 MB download. Check that Settings shows download and indexing progress.
3. Wait for the ready message. Open Search Everything, select **by meaning**, and search for “why programs freeze”. Check that a note about deadlocks appears.
4. Open a note about mutual exclusion. In Related, check that “Two processes can't use the printer at once” appears with the reason “similar meaning”.
5. Accept that suggestion and confirm it becomes a normal note connection. Repeat and dismiss it to confirm dismissed suggestions stay dismissed.
6. Edit and save a note, then check that its related results update. Keep typing in a note while indexing is active and confirm the editor stays responsive.
7. Export a backup. Restore it in a test library, leave **Related by meaning** enabled, and confirm semantic suggestions rebuild in the background.
8. Turn the feature off and confirm the warning; verify the switch reports that the local model and vectors were removed. Turn it on again to confirm it can be downloaded again.

## 6. Uncertain, skipped or risky

- The desktop app and real user library were not opened. The model download, checksum failure/retry path, cross-OS ONNX loading, desktop progress presentation, full manual acceptance scenarios, light/dark appearance and window-size range remain unverified by hand.
- Automated tests used temporary/in-memory databases and did not download or execute the model. No note content was sent over the network during development.
- The model SHA-256 is `afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1`; the source is [Xenova/all-MiniLM-L6-v2/onnx/model_quantized.onnx](https://huggingface.co/Xenova/all-MiniLM-L6-v2/blob/main/onnx/model_quantized.onnx) on Hugging Face. The model is Apache-2.0. Direct crates are [fastembed 6.0.2](https://crates.io/crates/fastembed/6.0.2) (Apache-2.0) and [sqlite-vec 0.1.9](https://crates.io/crates/sqlite-vec/0.1.9) (MIT/Apache-2.0).
- The user's instruction authorized Stage 7b to proceed before Stage 7a was confirmed merged remotely. The initial remote status check was blocked, so the remote merge state remains unverified. The branch was based on local Stage 7a commit `28e69fe` and therefore includes that local history. Approved push access later succeeded.

## 7. Branch, commits and push

- Branch: `feat/stage-7b-semantic-links`
- Commit list:
  - `6bb880c feat(semantic): add local meaning search and related links`
  - `docs(stage-7b): record final checks and push status`
  - `docs(stage-7b): clarify remote prerequisite status`
  - `docs(stage-7b): cite model and dependency licences`
- Push: yes, `origin/feat/stage-7b-semantic-links`.
