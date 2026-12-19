# Extras

Extras are optional tools that extend Dace while keeping the main reading and
note workflow small. Built-in extras are Terminal, Side browser and Speed
Read. They start off. Their React implementation is loaded with `import()`
only after the corresponding setting is enabled.

## How the framework works

Each extra lives in `src/extras/<name>/` and exports a `manifest` from
`manifest.ts`. The manifest declares:

- `commands`: command IDs provided by the extra;
- `noteBlocks`: note block types it provides;
- `views`: workspace panels or views it provides; and
- `settings`: the setting keys it needs.

`src/extras/registry.ts` imports only these small manifests. It does not import
the implementation modules. The shell or owning workspace uses a lazy React
component with a dynamic `import()` behind the enabled setting. Rust commands
remain registered by the backend; the frontend simply does not expose an
extra's commands when its switch is off.

The small frontend API is normal React props and Dace's typed services:
components receive callbacks such as `onNotice`, and storage work goes through
the existing named `*Api.ts` modules. Extras must not reach into another view's
state, access the user's data directory directly, add network requests, or
write note content through raw HTML. Persist preferences in
`AppSettings.extras`; normalize older settings in `settingsSchema.ts`.

## Add an extra step by step

1. Create `src/extras/<your-extra>/manifest.ts` and export a named `manifest`
   with a stable ID, name, description, and all four declaration arrays.
2. Add the setting key to `ExtrasSettings` in `src/settings/types.ts`, its
   default in `settingsSchema.ts`, and the matching field in the Rust settings
   model. For any old preference that should carry forward, add a conversion
   in `normalizeSettings` and a test.
3. Add the manifest to `EXTRA_MANIFESTS` in `src/extras/registry.ts`. Keep this
   registry limited to manifest imports.
4. Put the implementation in the same extra folder. Import existing feature
   code there when it is being moved into the extra.
5. Load the implementation through `lazy(() => import(...))` and render it
   only while its setting is on. Do not import the implementation from the
   shell or registry directly.
6. Add or filter commands using the manifest's declared IDs. Existing Rust
   command handlers may stay registered when the extra is off.
7. Add behavior tests for enabled, disabled and legacy settings behavior. Add
   new test files to the explicit `npm test` script in `package.json`.
8. Update Settings → Extras, the changelog, README, architecture notes and the
   stage report.

## Built-in extras

| Extra | Setting key | What it adds |
| --- | --- | --- |
| Terminal | `terminal` | Local shell workspace and `nav:terminal` command |
| Side browser | `sideBrowser` | Docked web panel and `assistant:toggle` command |
| Speed Read | `speedRead` | Reader passage and page playback |
| Daily review | `dailyReview` | Home queue for saved highlights, concept notes and `Question == Answer` flashcards |

Daily review is enabled by default for new settings. Its separate
`reviewImportantHighlights` preference controls automatic enrollment of
Important and Definition highlights; any highlight can also be enrolled with
**Remember this**.

For compatibility, old settings with `general.lastActiveActivity` set to
`terminal` enable Terminal. An old `dace.assistant.open` value of `1` enables
Side browser. Saved `dace.speed-read.wpm` or `dace.speed-read.chunk` values
enable Speed Read. A local migration marker prevents old preference keys from
overriding a later off switch. Historical use that did not save a WPM or chunk
preference cannot be inferred.
