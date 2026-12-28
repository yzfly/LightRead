#!/usr/bin/env node
// Interface styles (docs/design/ink.md): Classic is the default, Ink is opt-in per device and cannot leak into Classic.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = p => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const { normalizeUiStyle, applyUiStyle, inkUi } = await import('../src/services/uiStyle.ts')

// Only the exact value picked in Settings turns Ink on
for (const v of [undefined, null, '', 'classic', 'INK', 'dark', 1, {}]) assert.equal(normalizeUiStyle(v), 'classic')
assert.equal(normalizeUiStyle('ink'), 'ink')
const store = read('src/stores/settings.ts')
assert.match(store, /uiStyle: 'classic',/, 'Classic is the default')
assert.equal(store.match(/uiStyle = /g).length, 1, 'no migration may change the interface style')
assert.match(read('src/services/sync/settingsSync.ts'), /uiStyle: LOCAL,/, 'picking Ink on one device does not restyle the others')

// Every Ink rule needs <html data-ui="ink">. The only other rules are for the fold, an element that exists in Ink alone
for (const file of ['src/styles/ink-tokens.css', 'src/styles/ink-desktop.css', 'src/mobile/styles/ink.css']) {
  const css = read(file).replace(/\/\*[\s\S]*?\*\//g, '').replace(/@font-face\s*\{[^}]*\}/g, '')
  assert.equal(css.split('{').length, css.split('}').length, `${file}: braces`)
  for (const [, selectors] of css.matchAll(/([^{};]+)\{/g)) {
    if (selectors.trim().startsWith('@media')) continue
    // Commas inside :is(…) do not separate selectors
    for (const one of selectors.replace(/\([^()]*(?:\([^()]*\)[^()]*)*\)/g, '()').split(',')) {
      const s = one.trim()
      if (s) assert.ok(/^:root(\.lr-chrome)?\[data-ui='ink'\]/.test(s) || /^\.ink-fold/.test(s), `${file}: "${s}" would also apply in Classic`)
    }
  }
}

// Reader pages: Classic keeps its colours; Ink pages are readable and their links are underlined
const lum = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4).reduce((n, c, i) => n + c * [0.2126, 0.7152, 0.0722][i], 0)
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05) }
const prefs = { theme: 'auto', fontSize: 18, lineHeight: 1.8, letterSpacing: 0, paragraphSpacing: 0, fontFamily: '' }
globalThis.document = { documentElement: { dataset: {} } }
const { getReaderCSS, resolveReaderColors, READER_THEMES, INK_READER_THEMES, listenMarkStyle, LISTEN_MARKS } = await import('../src/services/readerTheme.ts')
const underlined = /a:any-link \{ text-decoration: underline; text-underline-offset/
for (const dark of [false, true]) {
  const name = dark ? 'dark' : 'light'
  applyUiStyle('classic')
  assert.equal(inkUi(), false)
  assert.deepEqual(resolveReaderColors('auto', dark), READER_THEMES[name])
  assert.doesNotMatch(getReaderCSS(prefs, dark), underlined)
  assert.equal(listenMarkStyle('auto', dark), LISTEN_MARKS[name])
  applyUiStyle('ink')
  assert.deepEqual(resolveReaderColors('auto', dark), INK_READER_THEMES[name])
  assert.match(getReaderCSS(prefs, dark), underlined)
  assert.ok(contrast(INK_READER_THEMES[name].fg, INK_READER_THEMES[name].bg) >= 7)
  // The marked sentence stays readable: >= 4.5:1 on the mark laid over the page
  const mark = listenMarkStyle('auto', dark), mix = (a, b, t) => '#' + [1, 3, 5].map(i => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t).toString(16).padStart(2, '0')).join('')
  const { fg, bg } = INK_READER_THEMES[name]
  assert.ok(contrast(mix(fg, mark.color, mark.opacity), mix(bg, mark.color, mark.opacity)) >= 4.5, `${name}: read-aloud mark`)
}
// The reader's own paper wins over the interface style
for (const theme of ['sepia', 'green']) {
  assert.deepEqual(resolveReaderColors(theme, false), READER_THEMES[theme])
  assert.doesNotMatch(getReaderCSS({ ...prefs, theme }, false), underlined)
}
// The App has its own copy of the reader themes
const app = read('src/mobile/services/readerTheme.ts'), block = s => s.match(/export const INK_READER_THEMES[\s\S]*?\n\}/)[0]
assert.equal(block(app), block(read('src/services/readerTheme.ts')), 'desktop and App use the same Ink pages')

// Text colours of Ink, on the page and on the black frame
const tokens = read('src/styles/ink-tokens.css')
const blocks = [...tokens.matchAll(/\{([^{}]*--text-3[^{}]*)\}/g)].map(m => Object.fromEntries([...m[1].matchAll(/(--[\w-]+):\s*(#[0-9a-f]{6})/g)].map(x => [x[1], x[2]])))
assert.equal(blocks.length, 4)
for (const b of blocks) for (const t of ['--text', '--text-2', '--text-3']) for (const s of ['--bg', '--card']) assert.ok(contrast(b[t], b[s] ?? '#0a0a0b') >= 4.5, `${t} on ${s}`)
console.log('ui style: ok')
