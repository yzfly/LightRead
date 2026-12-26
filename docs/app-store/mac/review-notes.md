# App Review notes (macOS)

Paste into App Store Connect → App Review Information → Notes (≤4000). English for the reviewers.

## Sign-in required

No. Leave "Sign-in required" unchecked. If App Review asks for a demo account, the owner must create one (see the note at the end); do not register one on their behalf.

## Notes

LightRead is a local-first eBook and PDF reader. All reading features work without an account and without a network connection.

How to try it
- The interface starts in Simplified Chinese. To switch to English: 设置 (Settings, sidebar) → 界面语言 / Language → English.
- Drag an EPUB or PDF into the window, or use 添加书籍 ("Add books") on the 藏书 (Library) page. Files opened from Finder with "Open With" are imported too.
- To get a book without your own files: open 书源 ("Sources") in the sidebar, search Project Gutenberg or Standard Ebooks, and download a public-domain title.

Sandbox entitlements
- com.apple.security.app-sandbox.
- com.apple.security.network.client: public book catalogs (Project Gutenberg, Standard Ebooks, Internet Archive, arXiv, OPDS catalogs the user adds), optional sync (LightRead account or the user's own WebDAV server), AI features, optional speech services, and downloads of optional on-device models.
- com.apple.security.files.user-selected.read-write: opening, importing and exporting files and folders the user picks in the open/save panel, drags in, or opens from Finder. Imported books are copied into the app container; the library always lives in the container.
- No other entitlements, no temporary exceptions, no listening sockets.

AI features
- The built-in AI ("内置 AI" / "Built-in AI") works without setup or sign-in and has a daily free allowance per device. Requests go through our relay (lightread-ai.jiangshu.ai) to a model provider; the relay does not store prompts or answers.
- Users can instead enter their own API key for a model provider, or download an on-device model (translation, chat, voice). Model files are data downloaded into the container from Hugging Face or its mirror and run by the llama.cpp engine bundled and signed inside the app. No executable code is downloaded.
- Selection translation ("划词翻译") uses our translation service and requires signing in to a LightRead account (email + one-time code). Everything else works signed out.

Account (optional)
- Sign-in is by email and a one-time code. Anyone can create an account with their own email address in Settings → Account. The account is only used for sync and for transfer between the user's own devices, and can be deleted in the app (Settings → Account → Delete account).

Content
- Built-in book sources are public-domain or openly licensed catalogs. The app does not include or link to shadow libraries. Content from catalogs the user adds is the user's responsibility.

Not in this build
- This Mac App Store build has no in-app updater (updates come from the App Store) and no feature that runs external programs.

---

For the owner (not part of the notes): if App Review insists on a demo account, it needs an email address the reviewers can sign in with. Because sign-in uses a one-time code sent by email, that means a test mailbox the reviewers can read, or a server-side fixed code for that single address. Never turn on DEV_EXPOSE_CODE.
