# Commands and tests

Heavy work runs on the build machine (see `CLAUDE.md`). Browser tests take `E2E_BASE=http://localhost:<port>`; `E2E_MOBILE=1` with a `LIGHTREAD_UI=mobile` dev server tests the App UI.

```bash
npm run dev                 # vite dev server, port 5173 (strictPort)
npm run build               # vue-tsc -b && vite build
npx vue-tsc -b              # types only
npm run tauri dev|build     # desktop, needs the Rust toolchain
npm run android:build       # signed release APK; never call `tauri android build` directly
npm run ios:sim | ios:ipa | ios:appstore -- --upload
```

Restart `vite preview` after every `vite build`: the Cloudflare plugin caches the asset list and the page goes blank with MIME errors. First browser run: `npx playwright install chromium`.

`package.json` lists every `test:*` and `e2e:*` script; each script's header says what it covers. The ones to know:

| Area | Commands |
|---|---|
| Release gates | `test:reader-feedback`, `corpus:fetch` + `test:format-corpus`, `check:i18n-keys`, `check:locales`, `check:style-tokens` |
| Smoke | `npm run build && npx vite preview --port 4173 --strictPort &` then `e2e` (~35 steps), `e2e:mobile` (15 phones; `STRICT=1` fails on errors) |
| Interface styles | `test:ui-style`, `e2e:ui-style` (also with `E2E_MOBILE=1`), see [ink.md](../design/ink.md) |
| Book colours | `e2e:highlight-style`, see [reader-color-compat.md](../reader-color-compat.md) |
| AI | `scripts/test-custom-ai-feedback.mjs`, `test:ai-prompts`, `test:local-chat`, `test:key-words`, `test:paper-agent`, `test:paper-context`, `e2e:ai-prompts` |
| Translation | `test:translate`, `test:bilingual`, `test:book-translate`, `e2e:translate`, `e2e:book-translate`, `e2e:book-translate-api` |
| Listening | `test:tts`, `test:read-aloud`, `test:cloud-tts`, `test:voice-chat`, `e2e:voice-chat`, `test:listen-eta`, `test:reading-focus`, `e2e:listen-settings` |
| Reading | `test:reading-modes`, `test:reader-pages`, `test:reader-tap-zone`, `test:auto-scroll`, `e2e:continuous-scroll`, `scripts/e2e-page-turn.mjs`, `scripts/e2e-reopen-position.mjs` |
| PDF | `test:pdf-render`, `test:pdf-reflow`, `test:pdf-text-size`, `test:pdf-ocr-web`, `e2e:pdf-reflow`, `e2e:scan-ocr`, `e2e:pdf-crash` |
| Library | `test:book-info`, `test:display-title`, `test:cover-repair`, `test:booklists`, `test:book-sources`, `test:opds-library`, `test:library-upload`, `test:folder-pick`, `test:native-drop`, `test:convert-epub`, `test:plain-text` |
| Sync | `test:sync-merge`, `test:sync-engine`, `test:sync-account`, `test:sync-settings`, `test:sync-large-files`, `test:reading-log`, `test:transfer`, `e2e:sync`, `e2e:account`, `e2e:transfer` |
| Notes | `test:notes-export`, `test:quote-card`, `scripts/e2e-notes-export.mjs` |
| Desktop shell | `test:stealth`, `e2e:stealth`, `e2e:window-chrome`, `e2e:desktop-select` |
| Other | `test:diagnostics`, `test:feedback`, `test:about-links`, `test:site-links`, `test:app-fonts`, `test:compat` |
| Account backend | `(cd sync-server && node --test test/api.test.mjs)` |
| Performance | `BIG_TXT=… PDF_FIXTURE=… node scripts/perf.mjs`, `scripts/perf-page-turn.mjs`; results go into [perf-ledger.md](../perf-ledger.md) |

Rust: `cargo test --manifest-path src-tauri/Cargo.toml <filter>` with `agent`, `library_import`, `book_stats`, `ipc_contract`, `translations`, `cloud_tts`, `stealth`, `window_chrome`, `epub_meta`, `txt_epub`, `inbox`, `local_llm`, `model_download`. Running cargo directly needs `node scripts/ocr-sdk.mjs` first (MNN static library; `tauri dev|build` does it) and libclang.

## Regenerating data

| After changing | Run |
|---|---|
| foliate-js or EPUB metadata rules | `node scripts/gen-epub-meta-golden.mjs`, then `cargo test epub_meta` |
| TXT chapter or paragraph rules | `node scripts/gen-txt-epub-golden.mjs` (dev server on 5180), then `cargo test txt_epub` |
| `wasm/zh-segment` | `scripts/build-zh-segment-wasm.sh`, then `npm run test:zh-segment-wasm` |
| Chinese lexicon | `node scripts/build-zh-lexicon.mjs` |
| Terminology | `node scripts/build-terminology.mjs`; `npm run audit:keywords` shows the effect, it is not an accuracy test |
| Desktop headings | `scripts/build-ui-font.sh` (font subset holds only characters used in the UI) |
| Page titles, for Ink | `scripts/build-ink-font.sh` (subset of Noto Serif SC) |
| Source indexes | `scripts/build-philosophy-index.mjs` (~5 min), `scripts/build-wendian-index.mjs` (~17 min, ≤1 request/s, never the site's search), `scripts/build-booklists.mjs` |
| Fewer raw style values | `node scripts/check-style-tokens.mjs --update` |
| Readers' group QR code (valid 7 days) | `node scripts/publish-community.mjs <qr.png> --expires YYYY-MM-DD [--wechat ID]`; crop to the code first |
