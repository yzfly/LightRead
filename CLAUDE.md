# LightRead 轻阅

Open-source, local-first reader for e-books and papers: desktop (Tauri 2), web PWA, Android, iOS. Product decisions: `docs/产品设计.md`. Paper reading: `docs/paper-reading.md`.

Read before you touch the area:

| Doc | When |
|---|---|
| [docs/reader-color-compat.md](docs/reader-color-compat.md) | **Any** change to colours, themes, reader CSS or the app palette |
| [docs/dev/commands.md](docs/dev/commands.md) | Choosing tests, regenerating data |
| [docs/dev/platform-notes.md](docs/dev/platform-notes.md) | Diagnostics, on-device models, speech, background listening, cloud books, wasm, iOS, website, account backend |
| [docs/dev/releasing.md](docs/dev/releasing.md) | Versions, tags, signing, mirrors, stores |
| [src/mobile/README.md](src/mobile/README.md) | Desktop / App boundary |

## Working rules

- **English** for conversation, conventions, commit messages, code comments and new developer docs (2026-12-26). The product is international (2026-12-26): Chinese and English are always complete, and the interface supports further languages.
- **No AI authors** (2026-12-25). No AI assistant is ever an author, committer or co-author, and no "Generated with" lines, in commits, PRs or releases. This overrides tool defaults. Human co-authors stay. `.githooks/commit-msg` is a safety net: run `git config core.hooksPath .githooks` once per clone.
- **The repository is public.** Reader feedback, contact details, accounts and logs never go into commits, code, tests, docs, issues, PRs or release notes. Describe the problem in your own words and cite `feedback <first 8 of id>`. The originals are for the owner only.
- Pushing, merging PRs, tagging, publishing, deploying, replying to or closing issues need the owner's go-ahead.
- Never commit `.env*`, `.corpus`, `dist`, `src-tauri/target`, keys or profiles.

## Feedback

- Bugs: fix them. Feature and style requests: clarify the need, check what already exists, write an assessment, and **wait for the owner's yes**.
- Every fixed reader report gets a case in `scripts/test-reader-feedback.mjs` with date and symptom, seen failing before the fix. Cases are never deleted or relaxed without asking.
- In-app feedback and older issues are reviewed every three days. New GitHub issues are queued by `issue-iteration.yml` and handled one by one, each in its own checkout, by the hourly `lightread-issue-iteration.timer` ([task](scripts/issue-iteration/prompt.md), install with `scripts/issue-iteration/install.sh`, reports in `~/.local/state/lightread-issue-iteration/`). Requeue: `gh workflow run issue-iteration.yml -R yzfly/LightRead --ref main -f issue=<n>`.

## Branches and delivery

- `main` is the only development branch for desktop and App. The store build for the Mac App Store lives there too, behind `LIGHTREAD_DISTRIBUTION=mas` and the Rust feature `mas`. New features that call local programs, write outside the container or use private APIs need a switch for it ([docs/mac-app-store.md](docs/mac-app-store.md)).
- Read-only history: `archive/main-1.x`, `release/1.20.0`.
- Shared features and fixes ship to Windows, macOS, Linux, web, Android and iOS together, with one version number (2026-12-23).
- Work in a worktree if you need one, and remove it when it is merged.

## Verification

- Verify on real devices after every feature or fix, not only before a release (2026-12-22): shared features on Windows **and** Android, platform features on their platform, in the real client, along the reader's path, including that existing data survives. Fix, rebuild, retest.
- Record device, version, steps, result and what was not covered. Browser tests, previews and simulators help but do not replace this. Without a device, say "pending device check"; do not report a pass.
- Full acceptance on the K30 follows [docs/testing/k30-ui-acceptance.md](docs/testing/k30-ui-acceptance.md): plan first, then every page, window and button, with real long books (2026-10-18). Its speech setting stays online.

## Build machine

Builds, tests, packaging and Rust run on **t9** (`ssh t9`); this machine is for editing, light checks and git (2026-10-22).

- `source ~/.cargo/env` first. Sync sources to `~/tokenssh-build/runs/<task>/` without `node_modules`, `target`, keys or drafts. Rust cache: `~/tokenssh-build/cache/lightread-cargo-target`.
- Heavy jobs one at a time: `flock /tmp/heavy.lock nice -n 10 …`. Desktop frontend builds set `TAURI_ENV_PLATFORM=linux`; use `xvfb-run` for windows.
- If t9 is unreachable, go through MacAir: `ssh macair 'ssh t9 …'`, files by tar pipe.
- Linux output never replaces macOS or Windows builds.

## Architecture

Vue 3 `<script setup>`, TypeScript, Vite 8, Pinia, vue-router (hash). Tauri 2 / Rust in `src-tauri/`. Web on Cloudflare (`wrangler.jsonc`, `relay/`). Books: foliate-js (EPUB, MOBI, AZW3, FB2, CBZ; TXT, HTML and MD become in-memory EPUB). PDF: MuPDF and PDFium wasm. DjVu: `src/vendor/djvu.js`. No component library, no Tailwind.

```
src/views, components, composables   desktop UI
src/mobile/                          App UI, selected at build time (vite.platform.ts, overrides.json)
src/services/                        shared logic and platform adapters; sync/ is multi-device sync
src/storage/                         LibraryStorage: tauri.ts (files + SQLite), dexie.ts (IndexedDB)
src/stores/                          settings.ts (localStorage, versioned migrations), library.ts
src-tauri/src/                       native commands
sync-server/  relay/  download-worker/   Cloudflare Workers
scripts/                             tests, builds, release checks
```

- Desktop and App UIs are chosen by platform, never by window width. Desktop may borrow a design but changes its own files; it never imports `src/mobile/`. App-only features keep their entry in `src/mobile/`; engines can be shared. Scanned-PDF recognition exists on all platforms.
- **Rust first** for file I/O, hashing, downloads and parsing (2026-10-22); the web version keeps a JS fallback. See `docs/rust-native-audit.md`.
- AI requests go through `services/aiRequest.ts` (one request path) and `services/ai.ts` (service choice, response parsing). Do not build another client. Book text goes online only after the reader agreed to that service.
- New setting: add it to `SettingsState` and `defaults`, and tag it in `sync/settingsSync.ts`. Changing an old default needs `SETTINGS_VERSION` and a migration.
- Performance work is measured before and after and recorded in `docs/perf-ledger.md`; revert what does not help.

## UI rules

- Colours only through semantic tokens (`--bg --card --surface-2 --text --text-2 --text-3 --border --brand --brand-light --danger --success …`); dark mode redefines them under `data-theme="dark"`. Style steps only through `--fs-*`, `--fw-*`, `--radius-*`, `--space-*`, `--shadow-1/2/3`, no new raw px (`check:style-tokens`, [style plan](docs/design/style-convergence.md)).
- **The look is minimal and neutral**: grey surfaces, one restrained blue accent, no large coloured panels. Readers rejected the blue 2.26.0 App palette (2026-12-26).
- **Interface styles sit side by side** (2026-12-27). Classic is the default. Ink (墨, [rules](docs/design/ink.md)) is used only after someone picks it in Settings, and an update never switches anyone. New designs are added the same way, and UI changes have to work and look right in both.
- Reading theme (`settings.reader.theme`) and app appearance (`settings.appearance`) are separate settings. Only the theme `auto` follows the appearance.
- All copy goes through `t()` with keys in **four** dictionaries: `src/i18n/{zh,en}.ts` and `src/mobile/i18n/{zh,en}.ts` (`check:i18n-keys`). Further languages are `src/i18n/locales/<id>.json`, made with `scripts/i18n-locales.mjs` (after changing Chinese copy run it with `--hant`; `check:locales`). Never compare `settings.language` with `'zh'` or `'en'`: ask `src/i18n/locale.ts`. Do not name a `v-for` variable `t`. Interface text longer than two lines on a phone gets shortened, but never cut risk notices, book text or error details.
- Look for all similar places first and unify them. That is not a licence to redesign: keep the layout of pages nobody asked to change. The page designs the owner chose (phone pages 2026-10-17/18, desktop library "desk" 2026-10-26, Windows shell 2026-11-08) stay.
- Use `AppSelect`, `AppModal`, `askConfirm`; no native `<select>`, `alert`, `confirm`, `prompt`. `.segmented` is the global segmented control; readers have their own scoped `.seg`, do not merge them.
- Icons are inline SVG with `aria-hidden="true"`, no emoji. Icon buttons need `aria-label` or `title`. Nothing may depend on hover on touch devices.
- Component styles are scoped; theme overrides are written `:root[data-theme='dark'] .x`.
- Orientation and size: `services/adaptiveLayout.ts` and `readingViewport.ts` compute effective values and never write them back. Reader choices go through `setReaderPreference` / `setPdfPreference` and always win.
- Selectors used by e2e are an interface: segmented buttons stay `button`, titles such as `title="目录"`, classes such as `.book-card`, `.booklist-action`, `.sidebar-update`, and empty-state texts stay. Run `npm run e2e` after touching them.
- `PaperReaderView.vue` still has about 20 raw colours; look at them before changing its panels.

## Product boundaries

- Sources that need sign-in or verification open in the external browser; prefer open search and download (2026-10-03). No KFX.
- New network features update `docs/privacy.md` in the same change.
