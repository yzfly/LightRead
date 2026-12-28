# Releasing

Only with the owner's explicit go-ahead: tags, pushes of tags, publishing, deploys. A task that only edits release rules pushes and publishes nothing.

## Versions and tags

All platforms share one X.Y.Z and one accepted commit (since 2.20.0). Two tags on that commit, two GitHub Releases:

| | Tag | Version files | GitHub Release |
|---|---|---|---|
| Desktop (Windows, macOS, Linux) and web | `vX.Y.Z` | `package.json`, `package-lock.json` (top level and root package), `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock` (lightread) | latest, **no APK** |
| App (Android, iOS) | `app-vX.Y.Z` | `src-tauri/tauri.android.conf.json`, `src-tauri/tauri.ios.conf.json` | `latest=false` |
| Self-sign IPA | `ios-vX.Y.Z` | same commit | `latest=false` |

Why: installed desktop updaters read GitHub latest; installed Apps take the highest `vX.Y.Z` / `app-vX.Y.Z` with `_android_arm64.apk` and `SHA256SUMS`. An APK in the desktop release would be offered to App users, and an App release marked latest would be offered to desktop users. `scripts/check-release.mjs` and `scripts/test-platform-boundary.mjs` enforce it. Release titles are the version number only. v2.2.0–v2.2.5 were combined releases; `app-v2.0.0` keeps its tag and files.

Patching a released version while `main` has unreleased work: branch `release/desktop-X.Y` or `release/app-X.Y` from the tag, fix `main` first, then cherry-pick.

## Rules for every release

- Commit message `release: vX.Y.Z` or `release: app-vX.Y.Z`. The body is the release notes: visible changes, fixes, verification, known limits.
- **No internals in release notes or commit messages** (2026-11-22): no build machines, device code names or paths. Write "verified on Android and macOS".
- **Icons must be ours** (2026-11-22). `gen/android` and `gen/apple` are generated with Tauri's default icon; `build-android.mjs` / `build-ios.mjs` copy ours in and compare bytes, `check-release.mjs --apk` checks the APK. Never package without those scripts. Change icons only in `src-tauri/icons/source/`, then run `node scripts/build-icons.mjs` for every platform, the web version and the website (not `npx tauri icon`: it scales one drawing to all sizes). Look at the desktop installers' icon after a release.
- **Reader-reported bugs are gates** (2026-11-23): `test:reader-feedback` runs in every release path. **So is the format corpus**: `scripts/format-corpus/manifest.json`, public-domain or openly licensed books only, never from shadow libraries. `npm run corpus:fetch` downloads by SHA-256; `node scripts/format-corpus/fetch.mjs --pin` pins a new book. Known problems use `known`; never relax `expect` to get green.
- Push as yzfly (`gh auth switch -u yzfly`). `RELEASE_BUILD_MODE=manual`: tags do not build, `gh workflow run` does.
- If a step fails, keep the draft, fix, and rerun the same tag. Workflows only continue drafts: they never overwrite a published release or move a tag. Check scripts come from the workflow's commit, so a false alarm fixed on `main` needs no new tag.

## All platforms together

1. Check the live `download/latest.json`, the web version and the TestFlight public group. Update all version files. List the verified features per platform, with reasons for gaps.
2. Collect one candidate directory from the same source: ten desktop packages in `desktop/`, signed APK and App Store IPA in `app/`, web PWA (built without `TAURI_ENV_PLATFORM`, without `wrangler.json`) in `web/`. Run `npm run check:release:all -- <dir>` before anything is public.
3. Both workflows accept `-f draft_only=true`. When both drafts pass on the same commit and version, publish both (desktop latest, App `--latest=false`), then trigger `mirror-gitcode.yml` for each and `distribute.yml` for desktop.
4. Deploy web, distribute TestFlight. Verify every download link, `meta[name="lightread-version"]` on the site, the About page, and that the TestFlight public group can install the version. Report each platform separately: an uploaded build is not a released one.

## Desktop

1. `node scripts/check-release.mjs --self-test` and `--platform desktop --tag vX.Y.Z`; unit tests, `npm run build`, `npm run e2e`, affected e2e and `cargo test`. After adding or raising a crate also `cargo +1.87.0 check --locked` (the version in `Cargo.toml`): the workflow checks it only once the tag is public (v2.26.2 was never published for this reason).
2. `git tag -a vX.Y.Z -m "vX.Y.Z"`, push `main` and the tag.
3. Build and upload the two signed macOS DMGs (below), then `gh workflow run release.yml --ref main -f tag=vX.Y.Z`. It checks versions and regressions, builds Windows and Linux, verifies the DMGs, checks Rust 1.87, confirms completeness and `SHA256SUMS`, and publishes.
4. Check links, notes, sums and the in-app update.

**macOS signing** (issue #20): CI does not build macOS. Unsigned packages open as "damaged".

- On jiangshuMac (or MacAir): sync the tagged source, run `scripts/build-macos-signed.sh <out>` inside a tmux started from the desktop session (plain ssh cannot reach the key: `errSecInternalComponent`). It signs, notarises, staples and verifies arm64 and x64.
- On MacAir: unlock `signing.keychain-db` with `keychain-pass`, load `~/.config/apple-signing/env`, set `APPLE_SIGNING_IDENTITY` to the Developer ID (the default there is for iOS); ssh works. Keep sources and caches under `~/Agents/work/`. It is someone's work computer: stay silent and open no app windows.
- `gh release create vX.Y.Z --verify-tag --draft`, upload both DMGs, **then** start the workflow. `macos-signed` re-checks signature, team, ticket, architecture and version.
- Certificates and `APPLE_*` values stay on those machines. `signingIdentity: "-"` in `tauri.conf.json` is the fallback; keep it and keep the hardened runtime.

**Mac App Store**: a separate build of the same code, only through `node scripts/build-macos-mas.mjs` on a Mac. See [mac-app-store.md](../mac-app-store.md).

## App (Android)

1. `node scripts/check-release.mjs --platform android --tag app-vX.Y.Z`.
2. Package **only** with `npm run android:build`, then `check-release.mjs … --apk <apk> --cert <SHA256>`: package name, versions, arm64-v8a only, minSdk 24, targetSdk 36, certificate, ZIP layout, no `.debug_*`. Raising an API level needs an explicit review.
3. Write `<apk>.build.json` (`tag`, `commit`, `sha256`) and `SHA256SUMS`. Create the draft with exactly five files: APK, `.apk.json`, `.apk.sha256`, `.apk.build.json`, `SHA256SUMS`. Then `gh workflow run release-mobile.yml --ref main -f tag=app-vX.Y.Z`.
4. Device acceptance uses `LIGHTREAD_ANDROID_WEBVIEW_DEBUG=1 npm run android:build`. That package cannot be published. Rebuild without the variable; the native libraries must be byte-identical. Record Android API, ABI and WebView version; upgrade over the previous version and check library, progress, settings, offline start, import, reading and the update flow.

**Identity and size**

- Published packages are release builds, about 21 MB. The id stays `com.yzfly.lightread.debug` with the fixed key: changing either breaks upgrades.
- Large optional parts are downloaded on use: fonts (`src/mobile/data/font-catalog.json`, then `node scripts/publish-font-mirrors.mjs`), `libqtts.so` (`node scripts/build-qtts-android.mjs --publish` after a patch change). **MuPDF and PDFium stay in the package** (2026-12-12).
- Key: `~/.config/lightread/signing/lightread-android.jks`; backups in `~/.local/share/lightread/signing-backup/` and the private R2 bucket `yzfly-signing-backup/lightread/`. Alias `androiddebugkey`, store and key password `android`. GitHub: `ANDROID_KEYSTORE_B64`, `ANDROID_CERT_SHA256`. Certificate SHA-256 `56103db2e518cf800db66d148d45f886e93c12b1afc8944ec668713636c7bada`. Never overwrite the key, reuse another project's, commit it or print a secret.
- APKs before v1.4.0 used temporary keys. Migrate data with consent; never uninstall or clear data silently, and never count a reinstall as an upgrade test.

## iOS

- TestFlight is the default entry; a self-sign IPA is published too (2026-12-26). App Store Connect app: `com.yzfly.lightread`. Sign on MacAir (Apple Distribution, profile "LightRead App Store"); unlock the keychain and load `~/.config/apple-signing/env` first.
- `npm run ios:appstore -- --upload`. Each `CFBundleVersion` uploads once; builds expire after 90 days. New builds must join the public test group and pass beta review. The API key cannot do that (403): use Ego Lite on MacAir (2026-11-23) and hand sign-in to the owner. The public link is `IOS_TESTFLIGHT_URL` in `aboutLinks.ts`.
- `LightRead_X.Y.Z_ios_resign.ipa` comes from the same archive: tag `ios-vX.Y.Z`, `--latest=false`, then `scripts/mirror-cn.sh ios-vX.Y.Z`. Never publish the App Store package, profiles or keys. Steps: [ios-simulator.md](../testing/ios-simulator.md).

## Mirrors, stores, retention

- China order: CNB, GitCode, GitHub (2026-12-26, [cnb-mirror.md](../cnb-mirror.md)). After publishing run `scripts/mirror-cn.sh vX.Y.Z app-vX.Y.Z`; it verifies every file and can be repeated. The apps switch source on error, stall or slow speed: do not tie that to one error code. Redeploy `download-worker` after changing the rules. CNB rejects requests with `Origin`.
- GitCode is `langgpt/LightRead` (`MIRROR_REPO`). `GITCODE_TOKEN` is not set, so run `scripts/mirror-gitcode-cli.sh <tag>` locally right after the workflow; the CLI is signed in. A failed mirror never blocks a release. Keep the newest desktop and App version; delete old GitCode releases only through Ego Browser on MacAir, matching the full tag, and keep tags, fonts and `tts-models` (old versions still need it). See [gitcode-mirror.md](../gitcode-mirror.md).
- winget, Homebrew, AUR, Flathub: `packaging/`, updated by `distribute.yml`; first submissions are manual ([distribution.md](../distribution.md)). Flatpak uses `LIGHTREAD_DISTRIBUTION=flatpak` and the Cargo feature `portal-dialog`: consider it whenever update or file-picker code changes.
- GitHub keeps the newest version and the last of each minor per line; other releases are deleted, tags stay (2026-10-05).
