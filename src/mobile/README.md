# App and desktop UI

Desktop and the default web/PWA use the UI in `src/`; Android and iOS use the one in this directory. Both are developed on `main` with one version number and released as `vX.Y.Z` and `app-vX.Y.Z` ([releasing.md](../../docs/dev/releasing.md)). A narrow desktop window is still the desktop UI.

In mobile builds `vite.platform.ts` replaces modules listed in `overrides.json`, including ones that shared modules import: typography, themes, copy, speech scheduling. Reading engine, storage, sync and PDF are shared. Do not write App-only changes back into the desktop file, and register every new override.

- Desktop: `TAURI_ENV_PLATFORM=linux npm run build` (the Tauri CLI sets the real platform).
- App preview: `TAURI_ENV_PLATFORM=android npm run build`, then `vite preview` in the same environment.
- Browser development: `LIGHTREAD_UI=mobile npm run dev`. A native desktop platform wins over this variable.
- Package: only `npm run android:build`; do not change the application id.
- Regression: `node --test scripts/test-platform-boundary.mjs scripts/test-mobile-tts.mjs scripts/test-apk-layout.mjs`; desktop `e2e-smoke.mjs`; App `e2e-v2.mjs`, `e2e-mobile.mjs`.

Fonts are bundled only through the App's CSS / JS dependencies, with their licences. Native online speech uses Sec-MS-GEC v2 (`src-tauri/src/mobile/edge_gec.rs`) on desktop and App, because Microsoft rejects the old v1 token with 403 (checked 2026-10-22). Its tests run alone with `rustc --edition 2021 --test`. The edge-tts licence ships with every build through `nativeLicenses`.

Updater: the App takes the highest release that has an Android APK and `SHA256SUMS`, as `app-vX.Y.Z` or, for v2.2.0–v2.2.5, `vX.Y.Z`. Keep the tag and files of `app-v2.0.0`: that APK only knows `app-v2.x`.

Two views of text PDFs (original / reflowed) are App-only: `services/readerRoute.ts` overrides how they open, settings live here. Turning scanned PDFs into e-books exists on all platforms (2026-12-25) and shares `usePdfEbook.ts`, `usePdfOcrStorage.ts`, `PdfOcrDialog.vue` and `PdfConvertProgress.vue`; each reader only has its own button.
