/**
 * App 不打包中文字体 (宋体 / 楷体 / 得意黑): 预设与金句卡片字体对应「更多字体」里的字体资源, 没下载时提示下载、先用系统字体。
 * 纯逻辑在 src/mobile/services/fontPresetsCore.ts。
 *
 *   npm run test:app-fonts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { CARD_FONT_RESOURCES, READER_FONT_PRESETS, fontResourceFile, resolveReaderFont } from '../src/mobile/services/fontPresetsCore.ts'

const catalog = JSON.parse(readFileSync(new URL('../src/mobile/data/font-catalog.json', import.meta.url), 'utf8'))
const byId = id => catalog.find(font => font.id === id)
/** 「更多字体」下载后存进 settings.customFonts 的样子 */
const installed = id => ({ name: byId(id).name, file: `/data/fonts/${fontResourceFile(byId(id))}` })
// v2.15.0 及以前存进 readerPrefs.fontFamily 的宋体 / 楷体 (那时字体随 App 打包)
const SONGTI = '"Songti SC", "Noto Serif SC", SimSun, serif'
const KAITI = '"Kaiti SC", KaiTi, "Noto Serif SC", serif'

test('宋体 / 楷体 presets keep their saved values and map to catalog fonts', () => {
  const preset = key => READER_FONT_PRESETS.find(item => item.labelKey === key)
  assert.equal(preset('reader.fontSongti').value, SONGTI)
  assert.equal(preset('reader.fontKaiti').value, KAITI)
  assert.equal(byId(preset('reader.fontSongti').resource).name, '思源宋体')
  assert.equal(byId(preset('reader.fontKaiti').resource).name, '霞鹜文楷')
  for (const item of READER_FONT_PRESETS) if ('resource' in item) assert.ok(byId(item.resource), item.resource)
})

test('quote card serif / kai / smiley map to catalog fonts', () => {
  assert.deepEqual(Object.fromEntries(Object.entries(CARD_FONT_RESOURCES).map(([key, id]) => [key, byId(id)?.name])),
    { serif: '思源宋体', kai: '霞鹜文楷', smiley: '得意黑' })
})

test('upgrading with 宋体 / 楷体 selected and nothing downloaded: needs download, system fonts meanwhile', () => {
  for (const [value, id] of [[SONGTI, 'source-serif'], [KAITI, 'wenkai']]) {
    const choice = resolveReaderFont(value, catalog, [])
    assert.equal(choice.kind, 'missing')
    assert.equal(choice.resource.id, id)
    assert.equal(choice.family, value)
  }
})

test('downloaded catalog font renders the preset, system fonts stay as fallback', () => {
  const font = installed('source-serif')
  const choice = resolveReaderFont(SONGTI, catalog, [installed('wenkai'), font])
  assert.deepEqual(choice, { kind: 'font', family: `"思源宋体", ${SONGTI}`, font })
  assert.equal(resolveReaderFont(KAITI, catalog, [font]).kind, 'missing', 'only the matching resource counts')
})

test('an imported font that only shares the name is not the catalog font', () => {
  const imported = { name: '思源宋体', file: '/data/fonts/font-0123abcd.otf' }
  assert.equal(resolveReaderFont(SONGTI, catalog, [imported]).kind, 'missing')
  const older = { name: '思源宋体', file: '/data/fonts/catalog-source-serif-v0.1.otf' }
  assert.equal(resolveReaderFont(SONGTI, catalog, [older]).kind, 'missing', 'a different catalog version must be downloaded again')
})

test('default, 黑体, system and imported fonts need no download', () => {
  assert.deepEqual(resolveReaderFont('', catalog, []), { kind: 'css', family: '' })
  const heiti = READER_FONT_PRESETS.find(item => item.labelKey === 'reader.fontHeiti').value
  assert.deepEqual(resolveReaderFont(heiti, catalog, []), { kind: 'css', family: heiti })
  assert.deepEqual(resolveReaderFont('"MiSans"', catalog, []), { kind: 'css', family: '"MiSans"' })
  const mine = { name: '我的字体', file: 'idb:font-1.ttf' }
  assert.deepEqual(resolveReaderFont('custom:我的字体', catalog, [mine]), { kind: 'font', family: '"我的字体"', font: mine })
  assert.deepEqual(resolveReaderFont('custom:已删除', catalog, [mine]), { kind: 'css', family: '"已删除"' })
})

test('App sources bundle no font files', () => {
  const root = new URL('../src/mobile/', import.meta.url).pathname
  const walk = dir => readdirSync(dir).flatMap(name => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? walk(path) : [path]
  })
  const files = walk(root)
  assert.deepEqual(files.filter(path => /\.(woff2?|ttf|otf|ttc)$/i.test(path)), [])
  const refs = files.filter(path => /\.(ts|vue|css)$/.test(path) && /\.(woff2?|ttf|otf)['"?]/.test(readFileSync(path, 'utf8')))
  assert.deepEqual(refs, [], 'App code must not import font files; use the font catalog')
})
