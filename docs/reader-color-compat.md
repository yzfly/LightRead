# Book styles vs. app themes

EPUBs bring their own CSS: black text, white text, coloured boxes, `!important`, black line art. The app brings light, night, sepia, green, custom paper, e-ink and stealth. Any change to a colour, a theme, a reader stylesheet or the app palette can make some book unreadable. **Go through this page every time.**

## How it works

Three layers, in order:

1. **Theme CSS**: `getReaderCSS()` in `src/services/readerTheme.ts` (desktop) and `src/mobile/services/readerTheme.ts` (App) sets the page background, text and link colours. The two files are separate: change both.
2. **Night and e-ink override**: `readerTextColorCSS()` in `src/services/readerPaper.ts`. Book text inherits the theme colour, book backgrounds become transparent, links keep the theme's link colour.
3. **Measured fallback**: `harmonizeBookColors()` in `src/services/bookContrast.ts`. It runs after a section loads and after every theme change, looks at the *computed* colours, and only touches what is unreadable:
   - text whose contrast with its real backdrop is below 2:1, when the theme colour would be clearer (this catches `p.x.y { color: #000 !important }` and white text on a light page);
   - at night, dark line art on a transparent background (images and inline SVG) is inverted. Photos, coloured illustrations and pictures with their own background are left alone.

Themes with a light page keep the book's own colours when they are readable. Fixed-layout books keep everything: their pages have their own background.

## Checklist

Check each row in light, night, sepia, green, a dark and a light custom paper, e-ink, and stealth (desktop):

| In the book | Expected |
|---|---|
| Black text, also with a high-specificity `!important` | Readable everywhere |
| White or very pale text without a box | Readable on light pages |
| White text on the book's own dark box | Kept on light pages, theme text at night |
| Grey captions | Kept on light pages, theme text at night |
| Links | Distinguishable from text |
| Tables, code, quotes, footnotes with a background | Text readable inside |
| Black transparent PNG / SVG drawings, formulas | Visible at night |
| Photos, colour illustrations | Never inverted |
| Highlights, Spotlight marks, translations | Readable on top of all of the above |

Then:

- Switch light → night → light **with the book open**. The first bug found by these tests was text that stayed white after a switch.
- Compare with the app around the page: toolbar, panels and page must belong to the same light or dark family.
- App surfaces stay neutral grey with one restrained blue accent. No large coloured panels (readers rejected them in 2.26.0).

## Tests

```bash
npm run test:reader-feedback          # rules, contrast maths, App palette
E2E_BASE=http://localhost:<port> npm run e2e:highlight-style              # desktop
E2E_MOBILE=1 E2E_BASE=http://localhost:<port> npm run e2e:highlight-style # App (LIGHTREAD_UI=mobile dev server)
```

When a reader reports a book that still clashes, add its pattern to the fixture in `scripts/e2e-highlight-style.mjs` before fixing it.
