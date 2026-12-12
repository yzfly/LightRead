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

// ---------------------------------------------------------------- 下载地址与同时安装

const { fontSources, fromFirstSource, createSingleFlight } = await import('../src/mobile/services/fontDownloadCore.ts')
const MIRROR_HOST = 'https://lightread-assets.jiangshu.ai/'

test('every catalog font has a hash-pinned mirror on our own R2 after the GitCode url', () => {
  for (const font of catalog) {
    const sources = fontSources(font)
    assert.equal(sources[0], font.url, `${font.id}: the first source stays the catalog url`)
    assert.ok(sources.length >= 2, `${font.id}: needs a second source`)
    for (const url of sources.slice(1)) {
      const parsed = new URL(url)
      assert.equal(parsed.protocol, 'https:')
      assert.ok(url.startsWith(MIRROR_HOST), `${font.id}: mirror ${url}`)
      // 不可变地址: fonts/<id>/<摘要前 16 位>/<包文件名>, 内容变了地址就变
      assert.equal(parsed.pathname, `/fonts/${font.id}/${font.sha256.slice(0, 16)}/${font.archive}`, `${font.id}: mirror key`)
      assert.equal(parsed.search + parsed.hash, '')
    }
  }
  for (const id of ['source-serif', 'wenkai', 'smiley']) assert.ok(fontSources(byId(id)).length >= 2, `${id} backs a preset or quote card`)
})

test('a failing first source falls back to the mirror; abort stops trying', async () => {
  const tried = []
  const value = await fromFirstSource(['https://a/x', 'https://b/x'], new AbortController().signal, async url => {
    tried.push(url)
    if (url.startsWith('https://a')) throw new Error('HTTP 418')
    return 'ok'
  })
  assert.equal(value, 'ok')
  assert.deepEqual(tried, ['https://a/x', 'https://b/x'])

  await assert.rejects(fromFirstSource(['https://a', 'https://b'], new AbortController().signal, async url => { throw new Error(`bad ${url}`) }), /bad https:\/\/b/)

  const controller = new AbortController()
  const calls = []
  await assert.rejects(fromFirstSource(['https://a', 'https://b'], controller.signal, async url => {
    calls.push(url)
    controller.abort()
    throw Object.assign(new Error('aborted'), { name: 'AbortError' })
  }), { name: 'AbortError' })
  assert.deepEqual(calls, ['https://a'], 'no second source after the reader cancels')
})

const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }

test('two installs of the same font run once and both get the result', async () => {
  const join = createSingleFlight()
  let runs = 0
  const gate = deferred()
  const run = async (signal, progress) => { runs++; progress(0.5); await gate.promise; return 'font' }
  const seen = []
  const a = join('wenkai', new AbortController().signal, f => seen.push(['a', f]), run)
  const b = join('wenkai', new AbortController().signal, f => seen.push(['b', f]), run)
  gate.resolve()
  assert.deepEqual(await Promise.all([a, b]), ['font', 'font'])
  assert.equal(runs, 1)
  assert.deepEqual(seen, [['a', 0.5], ['b', 0.5]], 'both callers see the progress')
  await join('wenkai', new AbortController().signal, () => {}, run)
  assert.equal(runs, 2, 'a finished install does not block the next one')
})

test('cancel by one caller leaves the other install running; all cancelled stops it', async () => {
  const join = createSingleFlight()
  const gate = deferred()
  let stopped = null
  const run = async signal => { signal.addEventListener('abort', () => { stopped = true }); await gate.promise; return 'font' }
  const first = new AbortController(), second = new AbortController()
  const a = join('wenkai', first.signal, () => {}, run)
  const b = join('wenkai', second.signal, () => {}, run)
  first.abort()
  await assert.rejects(a, { name: 'AbortError' })
  assert.equal(stopped, null, 'the other caller still waits')
  gate.resolve()
  assert.equal(await b, 'font')

  const gate2 = deferred()
  let aborted = false
  const run2 = signal => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => { aborted = true; gate2.promise.then(() => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))) })
  })
  const only = new AbortController()
  const c = join('smiley', only.signal, () => {}, run2)
  await new Promise(r => setTimeout(r, 0))
  only.abort()
  await assert.rejects(c, { name: 'AbortError' })
  assert.equal(aborted, true, 'nobody waits any more: the download stops')
  // 停下之前又来一个: 等旧的那次结束 (它可能还在写文件) 才开始新的
  let restarted = false
  const d = join('smiley', new AbortController().signal, () => {}, async () => { restarted = true; return 'again' })
  await new Promise(r => setTimeout(r, 10))
  assert.equal(restarted, false, 'the new install waits for the cancelled one to finish')
  gate2.resolve()
  assert.equal(await d, 'again')
})

test('cancelling after the response is read does not reach the network layer (2026-12-12: 「resource id is invalid」 in the log when the offer closes)', async () => {
  const { abortWhileReading } = await import('../src/mobile/services/fontDownloadCore.ts')
  const reading = new AbortController()
  const during = abortWhileReading(reading.signal)
  reading.abort()
  assert.equal(during.signal.aborted, true, 'cancel while reading stops the request')

  const finished = new AbortController()
  const after = abortWhileReading(finished.signal)
  after.release()
  finished.abort()
  assert.equal(after.signal.aborted, false, 'the response is already closed: nothing left to cancel')

  const already = new AbortController()
  already.abort()
  assert.equal(abortWhileReading(already.signal).signal.aborted, true)
})

test('a font saved under an old data directory is found in the current one (2026-12-12: iOS moves the data directory on every app update; downloaded fonts failed with "forbidden path")', async () => {
  const { fontPathIn } = await import('../src/mobile/services/fontImportCore.ts')
  const now = '/var/mobile/Containers/Data/Application/02216A4B/Library/Application Support/com.yzfly.lightread'
  const saved = '/var/mobile/Containers/Data/Application/C0FFEE00/Library/Application Support/com.yzfly.lightread/fonts/catalog-wenkai-v1.521.ttf'
  assert.equal(fontPathIn(now, saved), `${now}/fonts/catalog-wenkai-v1.521.ttf`)
  assert.equal(fontPathIn(`${now}/`, saved), `${now}/fonts/catalog-wenkai-v1.521.ttf`)
  // 没换目录的 (Android) 原样, 旧版本存下的任意文件名也不动
  const android = '/data/user/0/com.yzfly.lightread.debug'
  for (const file of [`${android}/fonts/user-0123456789abcdef.otf`, `${android}/fonts/霞鹜文楷 Regular.ttf`]) assert.equal(fontPathIn(android, file), file)
  // 换了目录的只取文件名, 带不出 fonts/
  assert.equal(fontPathIn(now, '/old/fonts/../../etc/霞鹜 文楷.ttf'), `${now}/fonts/霞鹜 文楷.ttf`)
  assert.throws(() => fontPathIn(now, '/old/fonts/..'))
  assert.throws(() => fontPathIn(now, ''))
})

test('missing preset font notice: once per launch, never again for a font the reader acted on', async () => {
  const { takeFontNotice, markFontNoticeHandled, resetFontNoticeSession } = await import('../src/mobile/services/fontPresetsCore.ts')
  const data = new Map()
  const store = { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) }
  resetFontNoticeSession()
  assert.equal(takeFontNotice('source-serif', store), true)
  assert.equal(takeFontNotice('source-serif', store), false, 'second book in the same launch')
  assert.equal(takeFontNotice('wenkai', store), false, 'at most one notice per launch')
  resetFontNoticeSession()
  assert.equal(takeFontNotice('source-serif', store), true, 'next launch reminds again until handled')
  markFontNoticeHandled('source-serif', store)
  resetFontNoticeSession()
  assert.equal(takeFontNotice('source-serif', store), false, 'handled for this font')
  assert.equal(takeFontNotice('wenkai', store), true, 'another font still gets one notice')
  data.set('lightread.fontNoticeHandled', '{broken')
  resetFontNoticeSession()
  assert.equal(takeFontNotice('source-serif', store), true, 'a broken flag falls back to notifying')
})
