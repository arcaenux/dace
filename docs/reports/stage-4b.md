# Stage 4b report — A simpler app and optional extras

## 1. What changed

- Simplified Reader tools to Notes, Highlights and Outline; document Info moved to the toolbar menu and linked notes appear inside the note.
- Reduced Notes tools to Outline, Links and Info. Connections opens centred on the current note.
- Updated workspace names, rail order and Alt+number mapping while preserving stored activity IDs.
- Added Terminal, Side browser and Speed Read as opt-in extras with manifests and lazy-loaded implementations. Extras can be switched in Settings → Extras.
- Added compatibility conversion for legacy Terminal, Side browser and saved Speed Read preferences.
- Fixed Side browser webview cleanup when the extra is disabled while opening.

## 2. Files changed or added

- **Settings and backend:** `src/settings/types.ts`, `src/settings/settingsSchema.ts`, `src/settings/settingsApi.ts`, `src/settings/SettingsView.tsx`, `src-tauri/src/settings/mod.rs`.
- **Extras:** `src/extras/registry.ts`, `src/extras/terminal/*`, `src/extras/sideBrowser/*`, `src/extras/speedRead/*`; former implementations moved from `src/terminal/TerminalView.tsx`, `src/assistant/AssistantPanel.tsx` and `src/reader/SpeedReadModal.tsx`.
- **Reader, Notes and navigation:** `src/reader/*`, `src/knowledge/*`, `src/graph/KnowledgeGraphView.tsx`, `src/workspace/*`, `src/core/*`, `src/overlays/ShortcutReference.tsx`, `src/styles/reader-adaptive.css`.
- **Tests:** `tests/settingsSystem.test.ts`, `tests/shortcutsAndLayout.test.ts`, `tests/visibleWording.test.ts`, `tests/workflowIntegrity.test.ts`, and related Reader, restore, Speed Read, Terminal and typography tests.
- **Documentation:** `docs/EXTRAS.md`, `docs/PLAN.md`, `docs/ARCHITECTURE.md`, `docs/QUALITY-PASS.md`, `CHANGELOG.md`, `README.md`, `CONTRIBUTING.md`, `SECURITY.md`.

## 3. Migration

No database migration was needed. The Rust and TypeScript settings models now include optional-extra flags with false defaults. Existing settings missing the new fields are normalized compatibly. The first settings read converts legacy Terminal activity and Side browser open state; saved Speed Read WPM/chunk keys enable that extra once, recorded by `dace.extras.legacy-migrated.v1`. That marker prevents old keys from re-enabling an extra after the user switches it off. Old Speed Read use without saved WPM/chunk values cannot be detected. Settings conversion and defaults are covered by tests.

## 4. Quality checks

- `npm ci` — passed.
- `npm test` — passed, 172 tests.
- `npx tsc --noEmit` — passed.
- `npm run build` — passed; Terminal, Side browser and Speed Read emitted as separate chunks. Vite still reports a large application chunk and an ineffective dynamic import warning.
- `cargo test --manifest-path src-tauri/Cargo.toml` — passed, 91 tests.
- `cargo clippy --manifest-path src-tauri/Cargo.toml` — passed with 25 warnings, matching the 25-warning main baseline.
- `git diff --check` — passed.

## 5. Manual desktop checks

1. Open a document and confirm the Reader side panel offers Notes, Highlights and Outline. Open Info from the toolbar menu.
2. Create or open a note and check Outline, Links and Info. Open Connections and confirm the current note is centred.
3. Check that the rail order and Alt+1 through Alt+6 match Home, Library, Reader, Notes, Connections and Settings.
4. In Settings → Extras, enable each extra and confirm it appears and works. Disable each one and confirm it closes or disappears cleanly. Confirm Terminal is absent from Commands while disabled.
5. With legacy settings in a disposable profile, verify Terminal and Side browser state converts. Verify saved Speed Read preferences enable Speed Read, then switch it off and reopen to ensure it stays off.
6. Repeat visual checks in light and dark mode at 960×600 and a wide window.

## 6. Unverified or risky

- The desktop app was not launched and the manual checks above were not performed, to avoid opening the maintainer's real library. Verify visual behavior and the disposable-profile migration steps before merging.
- Old Speed Read use without saved WPM/chunk preferences is not inferable from existing state.
- The production build retains the large-chunk advisory and ineffective dynamic import warning.

## 7. Branch, commits and push

- Branch: `feat/stage-4b-simpler-app`, based on Stage 4a merge `b160d15`.
- Commits: `e5ee1fb feat(extras): simplify workspace and make tools optional`; `982debc docs: record Stage 4b completion`; `c256ab9 fix(extras): close Side browser when disabled`; `docs: update Stage 4b report for Side browser fix` (this report update).
- Push status: the updated Stage 4b branch, including the Side browser fix, is pushed to origin; no other remote branch has been pushed.
