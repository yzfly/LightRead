# Ink (墨)

A second interface style: a black frame that holds a white page, after the icon with the turning page. The owner chose it on 2026-12-27 on these terms:

- **Classic stays the default.** New and existing readers see Classic. An update, a migration or a sync never switches anyone.
- **Ink is used only after someone picks it** in Settings, "Interface style". It applies to that device (`uiStyle` is `LOCAL` in `sync/settingsSync.ts`).
- **Styles sit side by side.** A new design is added next to the existing ones. A UI change has to work and look right in Classic and in Ink, light and dark.

The drawings are in `docs/prototypes/ink-interface-2/` (`node build.mjs` writes `index.html`).

## Look

| Rule | How |
|---|---|
| The frame is black, the content is one white sheet | Desktop: sidebar and window edge. App: the top of the library and reading record. Readers: toolbars, highlight menu, the App's listening panel |
| The brightest thing is what you read or press | On black, the main button is white; on white, it is black |
| Selected means solid | Segmented controls, tags, filters |
| Colour belongs to books and to warnings | Covers, highlights, danger and warning keep their colour. Everything else is grey |
| Serif for page titles, the current book and the large figures | Buttons, labels and book text keep their fonts |
| Dark appearance: charcoal sheet in the same black frame | Page `#151517`, frame `#0a0a0b` |
| Links in books are underlined | They have the colour of the text (`docs/reader-color-compat.md`) |

The reader's own choices win: sepia, green, custom paper, e-ink and fonts are the same in both styles.

## Code

- `services/uiStyle.ts` sets `<html data-ui="ink">`. **Every Ink rule starts with `:root[data-ui='ink']`**, so Classic cannot change; `npm run test:ui-style` checks it.
- `styles/ink-tokens.css`: tokens for desktop and App, and a second set for whatever lies on the frame. To put an element on the frame, add it to that list or give it the class `ink-frame`, which does nothing in Classic.
- `styles/ink-desktop.css` and `mobile/styles/ink.css`: layout.
- Reader pages: `INK_READER_THEMES` in **both** `readerTheme.ts` files.
- System bar icons are always light in Ink, because the frame is black (`services/appearance.ts`).
- Desktop headings use a subset of Noto Serif SC (`scripts/build-ink-font.sh`; run it after changing titles). Book titles use the system's serif. The App bundles no font and uses the system's serif everywhere.

## App icon

The icon (one white page turning on black) is the same in every style and on every platform (2026-12-27). The sidebar logo is the icon too; on the black frame of Ink it is drawn without its plate (`assets/ink-mark.svg`). Drawings: `src-tauri/icons/source/`; `node scripts/build-icons.mjs` makes every file.
