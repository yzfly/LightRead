import assert from 'node:assert/strict'
// 下载源按系统时区排序: 先固定在国外, 国内的规则在专门的用例里切换
process.env.TZ = 'UTC'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { after, beforeEach, test } from 'node:test'
import { createHash } from 'node:crypto'

const state = {
  calls: [], fetcher: null, storage: new Map(), native: true, opened: [], written: [],
  invokes: [], invoker: null, toasts: [], proxy: '',
}
globalThis.__updaterTest = state
globalThis.__APP_VERSION__ = '1.3.0'
globalThis.__APP_ARCH__ = ''
const updaterUrl = new URL('../src/services/updater.ts', import.meta.url).href
const uiUrl = new URL('../src/composables/useAppUpdate.ts', import.meta.url).href
const modules = {
  '@tauri-apps/api/app': 'export const getBundleType = async () => globalThis.__updaterTest.bundle',
  '../storage/types': 'export const isTauri = () => globalThis.__updaterTest.native',
  './net': 'export const fetchRemote = (...args) => { globalThis.__updaterTest.calls.push(args); return globalThis.__updaterTest.fetcher(...args) }; export const remoteProxy = () => globalThis.__updaterTest.proxy',
  './toast': 'export const toast = (...args) => { globalThis.__updaterTest.toasts.push(args) }',
  '@tauri-apps/api/core': [
    'export class Channel { onmessage = () => {} }',
    'export const invoke = async (cmd, args) => { const s = globalThis.__updaterTest; s.invokes.push([cmd, args]); return s.invoker(cmd, args) }',
  ].join('; '),
  '../i18n': 'export const t = key => key',
  '@tauri-apps/plugin-opener': 'export const openUrl = async url => { globalThis.__updaterTest.opened.push(url) }; export const openPath = openUrl',
  '@tauri-apps/api/path': 'export const downloadDir = async () => "/dl"; export const join = async (...parts) => parts.join("/")',
  '@tauri-apps/plugin-fs': 'export const writeFile = async (path, data) => { globalThis.__updaterTest.written.push({ path, data }) }',
}
const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === uiUrl && specifier === '../services/updater') {
      return { shortCircuit: true, url: updaterUrl }
    }
    if (context.parentURL === uiUrl && specifier === '../services/toast') specifier = './toast'
    if ((context.parentURL === uiUrl || context.parentURL?.split('?')[0] === updaterUrl) && modules[specifier]) {
      return { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(modules[specifier])}` }
    }
    return nextResolve(specifier, context)
  },
})
const {
  checkUpdate, pickRecommendedDownload, watchUpdateAvailability, canInAppInstall, openDownload, downloadInstaller,
  mirrorDownloadUrl, parseReleaseDownloadUrl, mirrorLinkFor, downloadPlan, parseSha256Sums, parseMirrorReleases,
  githubUnreachable, updatesManagedBy, SOURCE_TIMEOUTS, RELEASES_URL, MIRROR_RELEASES_URL, WEB_PROBE_MS,
  openInstaller, resumePendingInstall, installPermissionGranted, installWithPrompt, downloadErrorMessage,
} = await import(updaterUrl)
const { useAppUpdate } = await import(uiUrl)
// 更新器在下载/打开链接时才动态导入 Tauri 插件, 钩子需保留到测试结束 (只拦截 updater.ts 的导入)。
after(() => hook.deregister())

const apk = { name: 'LightRead_v1.4.0_android_arm64.apk', url: 'https://github.com/yzfly/LightRead/releases/download/v1.4.0/app.apk', size: 4096 }
const dmg = { name: 'LightRead_1.4.0_aarch64.dmg', url: 'https://github.com/yzfly/LightRead/releases/download/v1.4.0/app.dmg', size: 4096 }
const release = (assets = [apk], version = '1.4.0') => ({
  tag_name: `v${version}`, body: 'Release notes', published_at: '2026-10-03T12:00:00Z',
  html_url: `https://github.com/yzfly/LightRead/releases/tag/v${version}`,
  assets: assets.map(asset => ({ name: asset.name, browser_download_url: asset.url, size: asset.size })),
})
const cached = (assets, at, version = '1.4.0') => {
  state.storage.set('lightread-update-check', JSON.stringify({ at, info: {
    version, hasUpdate: true, notes: '', publishedAt: '', pageUrl: 'https://github.com/yzfly/LightRead/releases', assets,
  } }))
}
const settled = () => new Promise(resolve => setImmediate(resolve))

beforeEach(() => {
  state.calls.length = 0
  state.opened.length = 0
  state.written.length = 0
  state.invokes.length = 0
  state.toasts.length = 0
  state.invoker = null
  state.proxy = ''
  delete globalThis.LightReadUpdater
  state.storage.clear()
  state.native = true
  globalThis.__APP_ARCH__ = ''
  delete globalThis.__APP_DISTRIBUTION__
  state.fetcher = async () => ({ json: async () => release() })
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Mozilla/5.0 (Linux; Android 12)' } })
  globalThis.localStorage = {
    getItem: key => state.storage.get(key) ?? null,
    setItem: (key, value) => state.storage.set(key, value),
    removeItem: key => state.storage.delete(key),
  }
  globalThis.document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  globalThis.window = new EventTarget()
})

test('Windows recommends the installer for the running application architecture', () => {
  const win = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'
  const arm = { name: 'LightRead_3.0.0_arm64-installer.exe', url: '/arm', size: 1 }
  const x64 = { name: 'LightRead_3.0.0_x64-setup.exe', url: '/x64', size: 1 }
  // Already-installed x64 clients pick the first setup.exe regardless of architecture.
  assert.equal([arm, x64].find(asset => /setup\.exe$/.test(asset.name)), x64)
  for (const assets of [[arm, x64], [x64, arm]]) {
    globalThis.__APP_ARCH__ = 'aarch64'
    assert.equal(pickRecommendedDownload(assets, win)?.url, arm.url)
    assert.equal(pickRecommendedDownload([x64], win), null)
    globalThis.__APP_ARCH__ = 'x86_64'
    assert.equal(pickRecommendedDownload(assets, 'Windows ARM64')?.url, x64.url)
    assert.equal(pickRecommendedDownload([arm], win), null)
  }
  globalThis.__APP_ARCH__ = ''
  assert.equal(pickRecommendedDownload([arm, x64], 'Windows ARM64')?.url, arm.url)
  assert.equal(pickRecommendedDownload([arm, x64], win), null)
  globalThis.__APP_ARCH__ = 'x86_64'
  assert.equal(pickRecommendedDownload([{ ...x64, name: 'legacy-setup.exe' }], win)?.url, x64.url)
})

test('Android never falls back to another platform installer when APK is missing', () => {
  assert.equal(pickRecommendedDownload([dmg]), null)
  assert.equal(pickRecommendedDownload([dmg, apk]).url, apk.url)
  assert.equal(pickRecommendedDownload([dmg, apk], 'Macintosh'), null)
  globalThis.__APP_ARCH__ = 'aarch64'
  assert.equal(pickRecommendedDownload([dmg, apk], 'Macintosh').url, dmg.url)
  assert.equal(pickRecommendedDownload([apk], 'Windows NT 10.0'), null)
  assert.equal(canInAppInstall(), false)
})

test('incomplete Android releases expire quickly so a later uploaded APK becomes visible', async t => {
  const now = 1_800_000_000_000
  t.mock.method(Date, 'now', () => now)
  cached([dmg], now - 59_000)
  assert.equal(pickRecommendedDownload((await checkUpdate()).assets), null)
  assert.equal(state.calls.length, 0)
  cached([dmg], now - 61_000)
  const result = await checkUpdate()
  assert.equal(pickRecommendedDownload(result.assets).url, apk.url)
  assert.equal(state.calls.length, 1)
  assert.equal(result.hasUpdate, true)
})

test('complete cached releases use six hours, recompute installed version and allow forced refresh', async t => {
  const now = 1_800_000_000_000
  t.mock.method(Date, 'now', () => now)
  cached([apk], now - 2 * 60 * 60 * 1000, '1.2.0')
  assert.equal((await checkUpdate()).hasUpdate, false)
  assert.equal(state.calls.length, 0)
  assert.equal((await checkUpdate(true)).version, '1.4.0')
  assert.equal(state.calls.length, 1)
  cached([apk], now - 6 * 60 * 60 * 1000 - 1)
  await checkUpdate()
  assert.equal(state.calls.length, 2)
})

test('Flatpak builds leave updates to Flathub: no checks, no in-app install', async () => {
  assert.equal(updatesManagedBy(), '')
  globalThis.__APP_DISTRIBUTION__ = 'flatpak'
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' } })
  assert.equal(updatesManagedBy(), 'flatpak')
  assert.equal(canInAppInstall(), false)
  const updates = []
  const stop = watchUpdateAvailability(info => updates.push(info))
  window.dispatchEvent(new Event('focus'))
  window.dispatchEvent(new Event('online'))
  await settled()
  stop()
  assert.equal(state.calls.length, 0)
  assert.deepEqual(updates, [])
})

test('Mac App Store builds leave updates to the store: no checks, no in-app install', async () => {
  globalThis.__APP_DISTRIBUTION__ = 'mas'
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' } })
  assert.equal(updatesManagedBy(), 'mas')
  assert.equal(canInAppInstall(), false)
  const updates = []
  const stop = watchUpdateAvailability(info => updates.push(info))
  window.dispatchEvent(new Event('focus'))
  await settled()
  stop()
  assert.equal(state.calls.length, 0)
  assert.deepEqual(updates, [])
})

test('automatic foreground checks bypass old cache and throttle duplicate lifecycle events', async t => {
  let now = 1_800_000_000_000
  t.mock.method(Date, 'now', () => now)
  cached([apk], now, '1.3.0')
  const updates = []
  const stop = watchUpdateAvailability(info => updates.push(info))
  t.after(stop)
  await settled()
  assert.equal(state.calls.length, 1)
  assert.equal(updates[0].hasUpdate, false)
  assert.equal(updates[1].version, '1.4.0')

  window.dispatchEvent(new Event('focus'))
  window.dispatchEvent(new Event('online'))
  await settled()
  assert.equal(state.calls.length, 1)

  now += 60_001
  document.visibilityState = 'hidden'
  document.dispatchEvent(new Event('visibilitychange'))
  await settled()
  assert.equal(state.calls.length, 1)
  document.visibilityState = 'visible'
  document.dispatchEvent(new Event('visibilitychange'))
  window.dispatchEvent(new Event('focus'))
  window.dispatchEvent(new Event('online'))
  await settled()
  assert.equal(state.calls.length, 2)
  assert.equal(updates.at(-1).version, '1.4.0')

  stop()
  now += 60_001
  window.dispatchEvent(new Event('focus'))
  document.dispatchEvent(new Event('visibilitychange'))
  await settled()
  assert.equal(state.calls.length, 2)
})

test('stopped update observers ignore requests completing after unmount', async () => {
  let resolve
  state.fetcher = () => new Promise(done => { resolve = done })
  const updates = []
  const stop = watchUpdateAvailability(info => updates.push(info))
  assert.equal(state.calls.length, 1)
  stop()
  resolve({ json: async () => release() })
  await settled()
  assert.deepEqual(updates, [])
})

test('failed automatic checks retry on a later foreground event without erasing the last update', async t => {
  let now = 1_800_000_000_000
  t.mock.method(Date, 'now', () => now)
  state.fetcher = async () => { throw new Error('offline') }
  const updates = []
  const stop = watchUpdateAvailability(info => updates.push(info))
  t.after(stop)
  await settled()
  assert.deepEqual(updates, [])
  state.fetcher = async () => ({ json: async () => release() })
  now += 60_001
  window.dispatchEvent(new Event('online'))
  await settled()
  assert.equal(updates[0].version, '1.4.0')
})

test('storage write failure does not hide a successfully fetched update', async () => {
  localStorage.setItem = () => { throw new Error('quota exceeded') }
  const result = await checkUpdate(true)
  assert.equal(result.hasUpdate, true)
  assert.equal(result.version, '1.4.0')
})

test('slow GitHub metadata falls back to the mirror after 8 s, then retries GitHub with the old 30 s budget', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const signals = []
  state.fetcher = (_url, _auth, init) => {
    signals.push(init.signal)
    return new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))))
  }
  const request = checkUpdate(true)
  request.catch(() => {})
  t.mock.timers.tick(SOURCE_TIMEOUTS.primary.connect - 1)
  assert.equal(signals[0].aborted, false)
  t.mock.timers.tick(1)
  assert.equal(signals[0].aborted, true)
  await settled()
  assert.match(state.calls[1][0], /^https:\/\/api\.gitcode\.com\/api\/v5\/repos\/langgpt\/LightRead\/releases\?/)
  t.mock.timers.tick(SOURCE_TIMEOUTS.mirror.connect)
  await settled()
  assert.equal(signals[1].aborted, true)
  assert.match(state.calls[2][0], /api\.github\.com/)
  t.mock.timers.tick(SOURCE_TIMEOUTS.patient.connect - 1)
  assert.equal(signals[2].aborted, false)
  t.mock.timers.tick(1)
  // 全部失败时报告主源 (第一次 GitHub) 的错误
  await assert.rejects(request, /update\.timeout/)
  assert.equal(SOURCE_TIMEOUTS.patient.connect, 30_000)
})

// ---- GitCode 镜像回退 ----

const GH_DL = 'https://github.com/yzfly/LightRead/releases/download'
const GC_DL = 'https://gitcode.com/langgpt/LightRead/releases/download'
const CNB_PAGE = 'https://cnb.cool/langgpt/LightRead/-/releases'
const CNB_DL = `${CNB_PAGE}/download`
const smart = (tag, name) => `https://code.jiangshu.ai/LightRead/download/file/${tag}/${name}?mirror=cn`
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const mirrorRelease = (tag, names, extra = {}) => ({
  tag_name: tag, name: `LightRead 轻阅 ${tag}`, prerelease: false, release_status: 'none',
  body: 'Mirror notes\n\n<!-- lightread-mirror-sizes {"LightRead_v1.4.0_android_arm64.apk":70519328} -->',
  created_at: '2026-10-04T08:00:00+08:00',
  assets: [
    { name: `${tag}.zip`, type: 'source', browser_download_url: `https://raw.gitcode.com/x/${tag}.zip` },
    ...names.map((name, id) => ({ name, type: 'attach', id, browser_download_url: `https://evil.example/${name}` })),
  ],
  ...extra,
})
const json = data => ({ ok: true, json: async () => data })
const binary = (bytes, headers = {}) => new Response(bytes, { headers: { 'content-length': String(bytes.length), ...headers } })
const text = body => new Response(body)
const route = handlers => async (url, ...rest) => {
  for (const [pattern, handler] of handlers) if (pattern.test(url)) return handler(url, ...rest)
  throw new Error(`unexpected request ${url}`)
}

test('mirror URLs are derived from the GitHub tag and file name', () => {
  assert.equal(mirrorDownloadUrl('v1.8.0', 'LightRead_1.8.0_x64-setup.exe'), `${GC_DL}/v1.8.0/LightRead_1.8.0_x64-setup.exe`)
  assert.equal(mirrorDownloadUrl('v1.8.0', 'a b#.deb'), `${GC_DL}/v1.8.0/a%20b%23.deb`)
  assert.deepEqual(parseReleaseDownloadUrl(`${GH_DL}/v1.8.0/LightRead_1.8.0_amd64.AppImage`),
    { source: 'github', tag: 'v1.8.0', name: 'LightRead_1.8.0_amd64.AppImage' })
  assert.deepEqual(parseReleaseDownloadUrl(`${GC_DL}/v1.8.0/a%20b.deb?x=1`), { source: 'gitcode', tag: 'v1.8.0', name: 'a b.deb' })
  assert.equal(parseReleaseDownloadUrl(`${GH_DL}/v1.8.0/sub/dir.exe`), null)
  assert.equal(parseReleaseDownloadUrl(`${GH_DL}/v1.8.0/%2F..%2Fx`), null)
  assert.equal(parseReleaseDownloadUrl('https://github.com/other/repo/releases/download/v1/x.exe'), null)
  assert.equal(parseReleaseDownloadUrl(`${GH_DL}/v1.8.0/%E0%A4%A`), null)
})

test('release page links map to the China route only for this repository', () => {
  assert.equal(RELEASES_URL, 'https://github.com/yzfly/LightRead/releases')
  assert.equal(MIRROR_RELEASES_URL, 'https://gitcode.com/langgpt/LightRead/releases')
  for (const link of [RELEASES_URL, `${RELEASES_URL}/`, `${RELEASES_URL}/latest`, `${RELEASES_URL}/tag/v1.8.0`]) {
    assert.equal(mirrorLinkFor(link), CNB_PAGE, link)
  }
  for (const base of [GH_DL, GC_DL, CNB_DL]) assert.equal(mirrorLinkFor(`${base}/v1.8.0/x.apk`), smart('v1.8.0', 'x.apk'))
  assert.equal(mirrorLinkFor('https://github.com/yzfly/LightRead/issues'), null)
  assert.equal(mirrorLinkFor('https://github.com/yzfly/LightRead/releasesx'), null)
  assert.equal(mirrorLinkFor('https://github.com/yzfly/LightRead/blob/main/docs/ambient-sources.md'), null)
})

test('download plan tries GitHub fast, then CNB, then GitCode, then GitHub with the old patience', () => {
  const plan = downloadPlan(`${GH_DL}/v1.8.0/app.dmg`)
  assert.deepEqual(plan.map(step => [step.source, step.url, step.connect]), [
    ['github', `${GH_DL}/v1.8.0/app.dmg`, 8_000],
    ['cnb', `${CNB_DL}/v1.8.0/app.dmg`, 8_000],
    ['gitcode', `${GC_DL}/v1.8.0/app.dmg`, 15_000],
    ['github', `${GH_DL}/v1.8.0/app.dmg`, 30_000],
  ])
  assert.deepEqual(downloadPlan(`${GC_DL}/v1.8.0/app.dmg`).map(step => step.source), ['cnb', 'gitcode', 'github'])
  assert.deepEqual(downloadPlan('https://example.com/x.zip').map(step => step.url), ['https://example.com/x.zip'])
})

test('SHA256SUMS parsing accepts text and binary markers', () => {
  const sums = parseSha256Sums(`${'A'.repeat(64)}  a.apk\n${'b'.repeat(64)} *b.dmg\r\njunk\n`)
  assert.deepEqual([...sums], [['a.apk', 'a'.repeat(64)], ['b.dmg', 'b'.repeat(64)]])
})

test('mirror metadata picks the newest complete vX.Y.Z release and rebuilds asset URLs', () => {
  const info = parseMirrorReleases([
    mirrorRelease('tts-models', ['kokoro-multi-lang-v1_1.tar.bz2', 'SHA256SUMS']),
    mirrorRelease('v1.9.0', ['LightRead_v1.9.0_android_arm64.apk']),
    mirrorRelease('v2.0.0', ['x.apk', 'SHA256SUMS'], { prerelease: true }),
    mirrorRelease('v1.4.0', [apk.name, dmg.name, 'SHA256SUMS']),
    mirrorRelease('v1.3.5', ['SHA256SUMS']),
  ])
  assert.equal(info.version, '1.4.0')
  assert.equal(info.hasUpdate, true)
  assert.equal(info.source, 'gitcode')
  assert.equal(info.notes, 'Mirror notes')
  assert.equal(info.publishedAt, '2026-10-04')
  assert.equal(info.pageUrl, MIRROR_RELEASES_URL)
  assert.deepEqual(info.assets.map(a => a.url), [
    `${GC_DL}/v1.4.0/${apk.name}`, `${GC_DL}/v1.4.0/${dmg.name}`, `${GC_DL}/v1.4.0/SHA256SUMS`,
  ])
  assert.equal(info.assets[0].size, 70519328)
  assert.equal(info.assets[1].size, 0)
  assert.equal(pickRecommendedDownload(info.assets).url, `${GC_DL}/v1.4.0/${apk.name}`)
  assert.equal(parseMirrorReleases([mirrorRelease('v1.9.0', ['x.apk'])]), null)
  assert.equal(parseMirrorReleases({ error_code: 404 }), null)
})

test('GitHub failure falls back to GitCode metadata and release links follow the mirror', async () => {
  state.fetcher = route([
    [/api\.github\.com/, async () => { throw new Error('connect timeout') }],
    [/api\.gitcode\.com/, async () => json([mirrorRelease('v1.4.0', [apk.name, dmg.name, 'SHA256SUMS'])])],
  ])
  const info = await checkUpdate(true)
  assert.equal(info.source, 'gitcode')
  assert.equal(info.version, '1.4.0')
  assert.equal(state.calls.length, 3)
  assert.match(state.calls[2][0], /download\/latest\.json$/)
  assert.equal(githubUnreachable(), true)
  await openDownload(RELEASES_URL)
  await openDownload(`${GH_DL}/v1.4.0/${apk.name}`)
  await openDownload('https://github.com/yzfly/LightRead/issues')
  assert.deepEqual(state.opened, [CNB_PAGE, smart('v1.4.0', apk.name), 'https://github.com/yzfly/LightRead/issues'])

  // GitHub 恢复后链接回到 GitHub
  state.fetcher = async () => json(release())
  assert.equal((await checkUpdate(true)).source, 'github')
  assert.equal(githubUnreachable(), false)
  await openDownload(RELEASES_URL)
  assert.equal(state.opened.at(-1), RELEASES_URL)
})

test('an older mirror never reports an update the installed version already has', async () => {
  state.fetcher = route([
    [/api\.github\.com/, async () => { throw new Error('offline') }],
    [/api\.gitcode\.com/, async () => json([mirrorRelease('v1.2.0', [apk.name, 'SHA256SUMS'])])],
  ])
  assert.equal((await checkUpdate(true)).hasUpdate, false)
})

test('missing mirror (not set up yet) keeps the old GitHub behaviour via the patient retry', async () => {
  let github = 0
  state.fetcher = route([
    [/api\.github\.com/, async () => { if (++github === 1) throw new Error('slow'); return json(release()) }],
    [/api\.gitcode\.com/, async () => { throw new Error('地址不存在 (404)') }],
  ])
  const info = await checkUpdate(true)
  assert.equal(info.source, 'github')
  assert.deepEqual(state.calls.map(c => new URL(c[0]).host), ['api.github.com', 'api.gitcode.com', 'api.github.com'])
  assert.equal(githubUnreachable(), false)

  state.fetcher = route([
    [/api\.github\.com/, async () => { throw new Error('github down') }],
    [/api\.gitcode\.com/, async () => { throw new Error('mirror down') }],
  ])
  await assert.rejects(checkUpdate(true), /github down/)
})

test('installer download falls back through CNB to GitCode and is verified against SHA256SUMS', async () => {
  const bytes = new TextEncoder().encode('installer-bytes')
  const progress = []
  state.fetcher = route([
    [/^https:\/\/github\.com\/.*\/SHA256SUMS$/, async () => { throw new Error('github down') }],
    [/^https:\/\/github\.com\//, async () => { throw new Error('github down') }],
    [/^https:\/\/gitcode\.com\/.*\/SHA256SUMS$/, async () => text(`${sha(bytes)}  app.dmg\n`)],
    [/^https:\/\/gitcode\.com\//, async () => binary(bytes)],
  ])
  const path = await downloadInstaller(`${GH_DL}/v1.4.0/app.dmg`, 'app.dmg', p => progress.push(p))
  assert.equal(path, '/dl/app.dmg')
  assert.deepEqual([...state.written[0].data], [...bytes])
  assert.equal(progress.at(-1).fraction, 1)
  assert.deepEqual(state.calls.map(c => c[0]), [
    `${GH_DL}/v1.4.0/app.dmg`, `${CNB_DL}/v1.4.0/app.dmg`, `${GC_DL}/v1.4.0/app.dmg`,
    `${GH_DL}/v1.4.0/SHA256SUMS`, `${CNB_DL}/v1.4.0/SHA256SUMS`, `${GC_DL}/v1.4.0/SHA256SUMS`,
  ])
})

test('mirror downloads with a wrong or missing checksum are rejected and never written', async () => {
  const bytes = new TextEncoder().encode('tampered')
  state.fetcher = route([
    [/SHA256SUMS$/, async () => text(`${'0'.repeat(64)}  app.dmg\n`)],
    [/^https:\/\/cnb\.cool\//, async () => binary(bytes)],
  ])
  await assert.rejects(downloadInstaller(`${GC_DL}/v1.4.0/app.dmg`, 'app.dmg', () => {}), /update\.checksumMismatch/)
  // 校验失败不换源重试
  assert.equal(state.calls.filter(c => !c[0].endsWith('SHA256SUMS')).length, 1)

  state.fetcher = route([
    [/SHA256SUMS$/, async () => { throw new Error('地址不存在 (404)') }],
    [/^https:\/\/cnb\.cool\//, async () => binary(bytes)],
  ])
  await assert.rejects(downloadInstaller(`${GC_DL}/v1.4.0/app.dmg`, 'app.dmg', () => {}), /update\.checksumUnavailable/)
  assert.equal(state.written.length, 0)
})

test('GitHub downloads keep working without SHA256SUMS but fail on a mismatch', async () => {
  const bytes = new TextEncoder().encode('github-bytes')
  state.fetcher = route([
    [/SHA256SUMS$/, async () => { throw new Error('404') }],
    [/^https:\/\/github\.com\//, async () => binary(bytes)],
  ])
  await downloadInstaller(`${GH_DL}/v1.4.0/app.dmg`, 'app.dmg', () => {})
  assert.equal(state.written.length, 1)

  state.fetcher = route([
    [/^https:\/\/github\.com\/.*SHA256SUMS$/, async () => text(`${'f'.repeat(64)}  app.dmg\n`)],
    [/^https:\/\/github\.com\//, async () => binary(bytes)],
  ])
  await assert.rejects(downloadInstaller(`${GH_DL}/v1.4.0/app.dmg`, 'app.dmg', () => {}), /update\.checksumMismatch/)
})

test('truncated GitHub responses fall back to the mirror', async () => {
  const bytes = new TextEncoder().encode('full-file')
  state.fetcher = route([
    [/SHA256SUMS$/, async () => text(`${sha(bytes)}  app.dmg\n`)],
    [/^https:\/\/github\.com\//, async () => new Response(bytes.slice(0, 4), { headers: { 'content-length': String(bytes.length) } })],
    [/^https:\/\/gitcode\.com\//, async () => binary(bytes)],
  ])
  await downloadInstaller(`${GH_DL}/v1.4.0/app.dmg`, 'app.dmg', () => {})
  assert.deepEqual([...state.written[0].data], [...bytes])
})

test('a GitHub download that stops making progress switches to the mirror', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const bytes = new TextEncoder().encode('mirror-bytes')
  let cancelled = false
  state.fetcher = route([
    [/SHA256SUMS$/, async () => text(`${sha(bytes)}  app.dmg\n`)],
    [/^https:\/\/github\.com\//, async () => new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array([1, 2])) },
      cancel() { cancelled = true },
    }), { headers: { 'content-length': '100' } })],
    [/^https:\/\/gitcode\.com\//, async () => binary(bytes)],
  ])
  const done = downloadInstaller(`${GH_DL}/v1.4.0/app.dmg`, 'app.dmg', () => {})
  await settled()
  t.mock.timers.tick(SOURCE_TIMEOUTS.primary.stall)
  const path = await done
  assert.equal(path, '/dl/app.dmg')
  assert.equal(cancelled, true)
  assert.deepEqual([...state.written[0].data], [...bytes])
})

// ---- 安卓应用内下载安装 / 网页版选源 ----

const APK = 'LightRead_v1.4.0_android_arm64.apk'
const ANDROID_SHA = 'a'.repeat(64)
const fakeBridge = ({ allowed = true, status } = {}) => {
  const bridge = {
    allowed, installs: [], settingsOpened: 0,
    canInstall() { return this.allowed },
    openInstallPermission() { this.settingsOpened++ },
    install(name) { this.installs.push(name); return status ?? (this.allowed ? 'ok' : 'permission') },
  }
  globalThis.LightReadUpdater = bridge
  return bridge
}
const nativeDownloads = ({ fail = [], sha256 = ANDROID_SHA } = {}) => async (cmd, args) => {
  if (cmd === 'update_download') {
    if (fail.some(re => re.test(args.url))) throw 'timeout: 连接超时'
    args.onProgress.onmessage({ received: 50, total: 100 })
    args.onProgress.onmessage({ received: 100, total: 100 })
    return { sha256, size: 100 }
  }
  if (cmd === 'update_finish') return args.accept ? `/cache/updates/${args.fileName}` : null
  throw new Error(`unexpected command ${cmd}`)
}
const downloadsOf = () => state.invokes.filter(([cmd]) => cmd === 'update_download').map(([, a]) => a)
const finishesOf = () => state.invokes.filter(([cmd]) => cmd === 'update_finish').map(([, a]) => a.accept)

test('in-app install is offered on desktop and in the Android app, but not in phone browsers', () => {
  assert.equal(canInAppInstall(), false) // Android UA, 没有安装桥 (旧壳)
  fakeBridge()
  assert.equal(canInAppInstall(), true)
  state.native = false
  assert.equal(canInAppInstall(), false)
  state.native = true
  delete globalThis.LightReadUpdater
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' } })
  assert.equal(canInAppInstall(), true)
})

test('Android downloads natively, falls back to GitCode, verifies SHA256SUMS, then opens the installer', async () => {
  const bridge = fakeBridge()
  state.proxy = 'socks5://127.0.0.1:1080'
  state.invoker = nativeDownloads({ fail: [/^https:\/\/github\.com\//, /^https:\/\/cnb\.cool\//] })
  state.fetcher = route([
    [/^https:\/\/github\.com\/.*\/SHA256SUMS$/, async () => { throw new Error('github down') }],
    [/^https:\/\/gitcode\.com\/.*\/SHA256SUMS$/, async () => text(`${ANDROID_SHA}  ${APK}\n`)],
  ])
  const progress = []
  const path = await downloadInstaller(`${GH_DL}/v1.4.0/${APK}`, APK, p => progress.push(p))
  assert.equal(path, `/cache/updates/${APK}`)
  assert.deepEqual(downloadsOf().map(a => [a.url, a.connectMs, a.stallMs, a.fileName, a.proxy]), [
    [`${GH_DL}/v1.4.0/${APK}`, 8_000, 15_000, APK, 'socks5://127.0.0.1:1080'],
    [`${CNB_DL}/v1.4.0/${APK}`, 8_000, 15_000, APK, 'socks5://127.0.0.1:1080'],
    [`${GC_DL}/v1.4.0/${APK}`, 15_000, 30_000, APK, 'socks5://127.0.0.1:1080'],
  ])
  // 第一次 GitHub 与 CNB 带「起步太慢」规则, 后备源不限速
  assert.deepEqual(downloadsOf().map(a => [a.minRate, a.rateWindowMs]), [[256 * 1024, 10_000], [256 * 1024, 10_000], [null, null]])
  assert.deepEqual(finishesOf(), [true])
  // 安装包本身不经过 WebView 的 fetch, 只取校验清单
  assert.ok(state.calls.every(c => c[0].endsWith('/SHA256SUMS')))
  assert.equal(state.written.length, 0)
  assert.equal(progress.at(-1).fraction, 1)
  assert.equal(await openInstaller(path), 'opened')
  assert.deepEqual(bridge.installs, [APK])
})

test('Android refuses to install a download that does not match SHA256SUMS', async t => {
  t.mock.method(console, 'warn', () => {})
  fakeBridge()
  state.invoker = nativeDownloads({ sha256: 'b'.repeat(64) })
  state.fetcher = route([[/SHA256SUMS$/, async () => text(`${'f'.repeat(64)}  ${APK}\n`)]])
  const error = await downloadInstaller(`${GH_DL}/v1.4.0/${APK}`, APK, () => {}).catch(e => e)
  assert.match(error.message, /update\.checksumMismatch/)
  assert.equal(downloadErrorMessage(error), 'update.checksumMismatch')
  // 校验失败: 删除下载, 不换源重试
  assert.equal(downloadsOf().length, 1)
  assert.deepEqual(finishesOf(), [false])

  // 镜像下载拿不到校验值也不安装
  state.invokes.length = 0
  state.invoker = nativeDownloads()
  state.fetcher = route([[/SHA256SUMS$/, async () => { throw new Error('404') }]])
  await assert.rejects(downloadInstaller(`${GC_DL}/v1.4.0/${APK}`, APK, () => {}), /update\.checksumUnavailable/)
  assert.deepEqual(finishesOf(), [false])
  // 其他错误给统一的人话提示
  assert.equal(downloadErrorMessage(new Error('network: dns')), 'update.downloadFailed')
})

test('after GitHub was unreachable, downloads and checksums go to CNB first', async () => {
  state.storage.set('lightread-update-source', JSON.stringify({ source: 'gitcode', at: Date.now() }))
  assert.equal(githubUnreachable(), true)
  assert.deepEqual(downloadPlan(`${GH_DL}/v1.8.0/app.apk`).map(step => [step.source, step.url]), [
    ['cnb', `${CNB_DL}/v1.8.0/app.apk`],
    ['gitcode', `${GC_DL}/v1.8.0/app.apk`],
    ['github', `${GH_DL}/v1.8.0/app.apk`],
  ])
  fakeBridge()
  state.invoker = nativeDownloads()
  state.fetcher = route([[/^https:\/\/cnb\.cool\/.*\/SHA256SUMS$/, async () => text(`${ANDROID_SHA}  ${APK}\n`)]])
  await downloadInstaller(`${GH_DL}/v1.4.0/${APK}`, APK, () => {})
  assert.deepEqual(downloadsOf().map(a => a.url), [`${CNB_DL}/v1.4.0/${APK}`])
  assert.deepEqual(state.calls.map(c => c[0]), [`${CNB_DL}/v1.4.0/SHA256SUMS`])
})

test('without install permission the user is sent to settings and the install resumes on return', async () => {
  const bridge = fakeBridge({ allowed: false })
  const path = `/cache/updates/${APK}`
  await installWithPrompt(path)
  assert.equal(installPermissionGranted(), false)
  const [message, type, , action] = state.toasts.at(-1)
  assert.equal(message, 'update.needInstallPermission')
  assert.equal(type, 'info')
  assert.equal(action.label, 'update.allowInstall')
  action.run()
  assert.equal(bridge.settingsOpened, 1)

  // 回来时还没开: 不打扰
  assert.equal(await resumePendingInstall(), false)
  bridge.allowed = true
  assert.equal(await resumePendingInstall(), true)
  assert.deepEqual(bridge.installs, [APK, APK])
  // 只接着装一次
  assert.equal(await resumePendingInstall(), false)

  // 太久以前的待安装记录不再自动打开
  bridge.allowed = false
  assert.equal(await openInstaller(path), 'needs-permission')
  const record = JSON.parse(state.storage.get('lightread-update-pending-install'))
  state.storage.set('lightread-update-pending-install', JSON.stringify({ ...record, at: Date.now() - 31 * 60_000 }))
  bridge.allowed = true
  assert.equal(await resumePendingInstall(), false)
  assert.equal(state.storage.has('lightread-update-pending-install'), false)
})

test('a vanished download asks for a fresh download', async () => {
  fakeBridge({ status: 'missing' })
  await assert.rejects(openInstaller(`/cache/updates/${APK}`), /update\.installerMissing/)
})

test('phone browsers open GitHub when it answers quickly, otherwise the China route', async t => {
  state.native = false
  const opens = []
  const popup = { opener: {}, location: { href: '' } }
  window.open = (...args) => { opens.push(args); return args[0] === '' ? popup : null }
  const link = `${GH_DL}/v1.4.0/${APK}`

  globalThis.fetch = async (url, init) => { assert.equal(init.mode, 'no-cors'); return {} }
  await openDownload(link)
  assert.equal(popup.location.href, link)
  assert.equal(popup.opener, null)
  assert.deepEqual(opens[0], ['', '_blank'])

  t.mock.timers.enable({ apis: ['setTimeout'] })
  let probeSignal
  globalThis.fetch = (_url, init) => {
    probeSignal = init.signal
    return new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))))
  }
  const slow = openDownload(link)
  await settled()
  t.mock.timers.tick(WEB_PROBE_MS)
  await slow
  assert.equal(probeSignal.aborted, true)
  assert.equal(popup.location.href, smart('v1.4.0', APK))

  // 已知 GitHub 不通: 不再探测, 直接开镜像; 非安装包链接原样打开
  opens.length = 0
  let probes = 0
  globalThis.fetch = async () => { probes++; return {} }
  await openDownload(RELEASES_URL)
  state.storage.set('lightread-update-source', JSON.stringify({ source: 'gitcode', at: Date.now() }))
  await openDownload(link)
  assert.equal(probes, 0)
  assert.deepEqual(opens, [[RELEASES_URL, '_blank', 'noopener'], [smart('v1.4.0', APK), '_blank', 'noopener']])
})

test('Android project patch adds the install permission once and keeps the cache shareable', async () => {
  const { patchManifest, patchFilePaths } = await import('./patch-android-project.mjs')
  const provider = `<provider android:name="androidx.core.content.FileProvider" android:authorities="\${applicationId}.fileprovider" android:exported="false" android:grantUriPermissions="true" />`
  const activity = `<activity android:name=".MainActivity" android:exported="true">\n            <intent-filter>\n                <action android:name="android.intent.action.MAIN" />\n            </intent-filter>\n        </activity>`
  const manifest = `<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n    <uses-permission android:name="android.permission.INTERNET" />\n    <application>${activity}${provider}</application>\n</manifest>\n`
  const patched = patchManifest(manifest)
  assert.match(patched, /INTERNET" \/>\n    <uses-permission android:name="android\.permission\.REQUEST_INSTALL_PACKAGES" \/>/)
  assert.equal(patchManifest(patched), patched)
  assert.match(patched, /<queries>[\s\S]*android\.intent\.action\.PROCESS_TEXT[\s\S]*<\/queries>\n    <application>/, 'translate apps are visible to queryIntentActivities')
  assert.throws(() => patchManifest(manifest.replace(provider, '')), /FileProvider/)
  // 后台听书: 前台服务的权限与声明各补一次
  for (const name of ['FOREGROUND_SERVICE', 'FOREGROUND_SERVICE_MEDIA_PLAYBACK', 'WAKE_LOCK', 'POST_NOTIFICATIONS']) {
    assert.equal(patched.split(`"android.permission.${name}"`).length, 2, name)
  }
  assert.match(patched, /<service\s+android:name="\.ListenService"\s+android:exported="false"\s+android:foregroundServiceType="mediaPlayback" \/>\s*<\/application>/)

  const tauriPaths = '<paths xmlns:android="http://schemas.android.com/apk/res/android">\n  <external-path name="my_images" path="." />\n  <cache-path name="my_cache_images" path="." />\n</paths>'
  assert.equal(patchFilePaths(tauriPaths), tauriPaths)
  const noCache = '<paths>\n  <external-path name="x" path="." />\n</paths>'
  assert.match(patchFilePaths(noCache), /<cache-path name="lightread_updates" path="updates\/" \/>\n<\/paths>/)
})

test('a GitHub download that starts too slowly switches to the mirror', async t => {
  let now = 1_800_000_000_000
  t.mock.method(Date, 'now', () => (now += 4_000))
  const bytes = new TextEncoder().encode('mirror-bytes')
  state.fetcher = route([
    [/SHA256SUMS$/, async () => text(`${sha(bytes)}  app.dmg\n`)],
    [/^https:\/\/github\.com\//, async () => new Response(new ReadableStream({
      pull(controller) { controller.enqueue(new Uint8Array(10)) },
    }), { headers: { 'content-length': String(70 * 1048576) } })],
    [/^https:\/\/gitcode\.com\//, async () => binary(bytes)],
  ])
  const path = await downloadInstaller(`${GH_DL}/v1.4.0/app.dmg`, 'app.dmg', () => {})
  assert.equal(path, '/dl/app.dmg')
  assert.deepEqual([...state.written[0].data], [...bytes])
  assert.deepEqual(state.calls.map(c => c[0]).slice(0, 3), [`${GH_DL}/v1.4.0/app.dmg`, `${CNB_DL}/v1.4.0/app.dmg`, `${GC_DL}/v1.4.0/app.dmg`])
})

test('GitCode downloads get the app User-Agent (browser UA is answered with 418), other sites keep the browser UA', async () => {
  const { remoteUserAgent, APP_USER_AGENT, BROWSER_USER_AGENT } = await import('../src/services/remoteUserAgent.ts')
  assert.equal(remoteUserAgent('https://gitcode.com/langgpt/LightRead/releases/download/app-v2.10.7/SHA256SUMS'), APP_USER_AGENT)
  assert.equal(remoteUserAgent('https://api.gitcode.com/api/v5/repos/langgpt/LightRead/releases'), APP_USER_AGENT)
  assert.equal(remoteUserAgent('https://GITCODE.com/x'), APP_USER_AGENT)
  assert.equal(remoteUserAgent('https://github.com/yzfly/LightRead/releases/download/v1/SHA256SUMS'), BROWSER_USER_AGENT)
  assert.equal(remoteUserAgent('https://www.gutenberg.org/ebooks/1'), BROWSER_USER_AGENT)
  assert.equal(remoteUserAgent('https://notgitcode.com/x'), BROWSER_USER_AGENT)
  assert.equal(remoteUserAgent('not a url'), BROWSER_USER_AGENT)
  assert.ok(!/Mozilla|Chrome/.test(APP_USER_AGENT))
})

test('an older delayed response cannot roll back a newer result or authorize a download', async () => {
  let resolve
  state.fetcher = () => new Promise(done => { resolve = done })
  const slow = checkUpdate(true)
  state.fetcher = async () => json(release([dmg], '1.9.0'))
  assert.equal((await checkUpdate(true)).version, '1.9.0')
  resolve(json(release()))
  await assert.rejects(slow, /checkFailed/)
  assert.equal((await checkUpdate()).version, '1.9.0')
  state.fetcher = async () => json(release())
  await assert.rejects(checkUpdate(true, true), /checkFailed/)
})

test('a stale mirror cannot select an intermediate desktop installer', async () => {
  let github = 0
  state.fetcher = route([
    [/api\.github\.com/, async () => {
      if (++github === 1) throw new Error('timeout')
      return json(release([dmg], '1.6.0'))
    }],
    [/api\.gitcode\.com/, async () => json([mirrorRelease('v1.4.0', [dmg.name, 'SHA256SUMS'])])],
    [/download\/latest.json/, async () => json({ source: 'github', platforms: [
      { platform: 'android', version: '2.1.0' }, { platform: 'windows', version: '1.6.0' },
    ] })],
  ])
  assert.equal((await checkUpdate(true, true)).version, '1.6.0')
  assert.equal(github, 2)
})

test('return from Android permission settings does not reopen an outdated APK', async () => {
  const bridge = fakeBridge({ allowed: false })
  await installWithPrompt('/cache/updates/' + APK)
  bridge.allowed = true
  state.fetcher = async () => json(release([{ ...apk, name: 'LightRead_v1.6.0_android_arm64.apk' }], '1.6.0'))
  assert.equal(await resumePendingInstall(), false)
  assert.deepEqual(bridge.installs, [APK])
  assert.equal(state.storage.has('lightread-update-pending-install'), false)
})

test('sidebar and About recheck before opening, preserve architecture and never reuse a stale installer', async () => {
  navigator.userAgent = 'Windows NT 10.0'
  globalThis.__APP_ARCH__ = 'x86_64'
  const sidebar = useAppUpdate(), about = useAppUpdate()
  const bytes = new TextEncoder().encode('test installer')
  let version = '1.4.0'
  const asset = (arch) => {
    const name = 'LightRead_' + version + '_' + arch
    return { name, url: GH_DL + '/v' + version + '/' + name, size: bytes.length }
  }
  state.fetcher = route([
    [/releases\/latest$/, async () => {
      if (!version) throw new Error('offline')
      return json(release([asset('x64-setup.exe'), asset('arm64-installer.exe')], version))
    }],
    [/SHA256SUMS$/, async () => text([asset('x64-setup.exe'), asset('arm64-installer.exe')].map(a => sha(bytes) + '  ' + a.name).join('\n'))],
    [/\.exe$/, async () => binary(bytes)],
  ])
  await about.doCheckUpdate()
  const arm = about.downloads.value.find(d => d.kind === 'windows-arm64')
  assert.equal(sidebar.updateInfo.value.version, '1.4.0')
  version = '1.5.0'
  await sidebar.handleSidebarUpdate()
  assert.deepEqual(state.opened, ['/dl/LightRead_1.5.0_x64-setup.exe'])
  assert.equal(about.updateInfo.value.version, version)
  version = ''
  await sidebar.handleSidebarUpdate()
  assert.equal(about.checkError.value, 'update.checkFailed')
  assert.equal(state.opened.length, 1)
  version = '1.6.0'
  await about.downloadOption(arm)
  assert.equal(state.opened.at(-1), '/dl/LightRead_1.6.0_arm64-installer.exe')
  version = '1.7.0'
  await about.doCheckUpdate()
  assert.equal(about.installedPath.value, '')
  assert.equal(sidebar.updateInfo.value.version, version)
  assert.equal(state.written.length, 2)
})

test('macOS selects the build architecture even if WKWebView reports Intel on Apple Silicon', () => {
  const intel = { ...dmg, name: 'LightRead_1.4.0_x64.dmg', url: '/intel' }
  const ua = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'
  for (const [arch, selected, other] of [['x86_64', intel, dmg], ['aarch64', dmg, intel]]) {
    globalThis.__APP_ARCH__ = arch
    assert.equal(pickRecommendedDownload([other, selected], ua).url, selected.url)
    assert.equal(pickRecommendedDownload([other], ua), null)
  }
})

for (const kind of ['appimage', 'deb', 'rpm']) {
  test('Linux keeps the installed ' + kind + ' format from startup to the next release', async t => {
    navigator.userAgent = 'Mozilla/5.0 (X11; Linux x86_64)'
    state.bundle = kind
    const linux = await import(updaterUrl + '?bundle=' + kind)
    const packages = v => [
      'LightRead_' + v + '_amd64.AppImage',
      'LightRead_' + v + '_amd64.deb',
      'LightRead-' + v + '-1.x86_64.rpm',
    ].map(name => ({ name, size: 10, url: GH_DL + '/v' + v + '/' + name }))
    cached(packages('1.4.0'), Date.now())
    state.fetcher = async () => json(release(packages('1.5.0'), '1.5.0'))
    const seen = []
    let refreshed
    const ready = new Promise(resolve => { refreshed = resolve })
    const stop = linux.watchUpdateAvailability(info => {
      seen.push(linux.pickRecommendedDownload(info.assets))
      if (seen.length === 2) refreshed()
    })
    t.after(stop)
    await ready
    assert.deepEqual(seen.map(d => d.kind), [kind, kind])
    assert.ok(seen[1].url.includes('/v1.5.0/'))
    assert.equal(linux.pickRecommendedDownload(packages('1.5.0').filter(a => a.url !== seen[1].url)), null)
    state.fetcher = async () => json(release(packages('1.6.0'), '1.6.0'))
    const next = linux.pickRecommendedDownload((await linux.checkUpdate(true, true)).assets)
    assert.equal(next.kind, kind)
    assert.ok(next.url.includes('/v1.6.0/'))
  })
}
test('Linux native updates follow the running binary even with a frozen or conflicting user agent', () => {
  const assets = ['LightRead_3.0.0_aarch64.appimage', 'LightRead_3.0.0_amd64.AppImage',
    'LightRead_3.0.0_arm64.deb', 'LightRead_3.0.0_amd64.deb',
    'LightRead-3.0.0-aarch64.rpm', 'LightRead-3.0.0-1.x86_64.rpm',
  ].map(name => ({ name, url: '/' + name, size: 1 }))
  // Released x64 clients use a case-sensitive extension match for the recommended AppImage.
  assert.equal(assets.find(a => /\.AppImage$/.test(a.name)), assets[1])
  // 没有安装格式信息时推荐 AppImage; deb / rpm 见下面按已安装格式的用例
  for (const [arm, x64] of [[assets[0], assets[1]]]) {
    globalThis.__APP_ARCH__ = 'aarch64'
    assert.equal(pickRecommendedDownload([x64, arm], 'Linux x86_64')?.url, arm.url)
    assert.equal(pickRecommendedDownload([x64], 'Linux x86_64'), null)
    globalThis.__APP_ARCH__ = 'x86_64'
    assert.equal(pickRecommendedDownload([arm, x64], 'Linux aarch64')?.url, x64.url)
    assert.equal(pickRecommendedDownload([arm], 'Linux aarch64'), null)
  }
})

// 2026-12-25 加入 Linux ARM64 包: 已发布的 x64 客户端 (v2.24.0) 只按扩展名取第一个匹配, 列表按文件名排,
// ARM64 包不能被它们选中。规则照抄 v2.24.0 的 pickDownloads。
test('released x64 clients still pick the x64 Linux package when ARM64 packages are published', () => {
  const workflow = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
  const required = [...workflow.slice(workflow.indexOf('for file in "LightRead_'), workflow.indexOf('test -s "$file"'))
    .matchAll(/"(LightRead[^"]+)"/g)].map(m => m[1].replace('${version}', '3.0.0'))
  assert.equal(required.length, 10)
  for (const sorted of [[...required].sort(), [...required].sort((a, b) => a.localeCompare(b, 'en'))]) {
    assert.equal(sorted.find(n => /\.AppImage$/.test(n)), 'LightRead_3.0.0_amd64.AppImage')
    assert.equal(sorted.find(n => /\.deb$/.test(n)), 'LightRead_3.0.0_amd64.deb')
    assert.equal(sorted.find(n => /\.rpm$/.test(n)), 'LightRead-3.0.0-1.x86_64.rpm')
  }
})

test('web update check still works when the browser hides its processor architecture', async () => {
  navigator.userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0'
  globalThis.__APP_ARCH__ = ''
  const exe = { name: 'LightRead_1.5.0_x64-setup.exe', url: GH_DL + '/v1.5.0/LightRead_1.5.0_x64-setup.exe', size: 1 }
  state.fetcher = async () => json(release([exe], '1.5.0'))
  assert.equal(pickRecommendedDownload([exe]), null)
  assert.equal((await checkUpdate(true)).version, '1.5.0')
})

// 2026-12-26: 国内先走 CNB, 额度用完 (报错或限速) 时换 GitCode。
test('in mainland China downloads start at CNB and leave it on errors, throttling or a missing file', async t => {
  process.env.TZ = 'Asia/Shanghai'
  t.after(() => { process.env.TZ = 'UTC' })
  const url = `${GH_DL}/v1.4.0/app.dmg`
  assert.deepEqual(downloadPlan(url).map(step => step.source), ['cnb', 'gitcode', 'github'])
  const bytes = new TextEncoder().encode('installer-bytes')
  const sums = [/^https:\/\/github\.com\/.*SHA256SUMS$/, async () => text(`${sha(bytes)}  app.dmg\n`)]
  const files = () => state.calls.map(c => c[0]).filter(u => !u.endsWith('SHA256SUMS')).map(u => new URL(u).host)

  state.fetcher = route([sums, [/^https:\/\/cnb\.cool\//, async () => binary(bytes)]])
  await downloadInstaller(url, 'app.dmg', () => {})
  assert.deepEqual(files(), ['cnb.cool'])

  state.calls.length = 0
  state.fetcher = route([sums,
    [/^https:\/\/cnb\.cool\//, async () => { throw new Error('402 quota exceeded') }],
    [/^https:\/\/gitcode\.com\//, async () => binary(bytes)]])
  await downloadInstaller(url, 'app.dmg', () => {})
  assert.deepEqual(files(), ['cnb.cool', 'gitcode.com'])

  state.calls.length = 0
  let now = 1_800_000_000_000
  t.mock.method(Date, 'now', () => (now += 4_000))
  state.fetcher = route([sums,
    [/^https:\/\/cnb\.cool\//, async () => new Response(new ReadableStream({
      pull(controller) { controller.enqueue(new Uint8Array(10)) },
    }), { headers: { 'content-length': String(70 * 1048576) } })],
    [/^https:\/\/gitcode\.com\//, async () => binary(bytes)]])
  await downloadInstaller(url, 'app.dmg', () => {})
  assert.deepEqual(files(), ['cnb.cool', 'gitcode.com'])

  await openDownload(RELEASES_URL)
  await openDownload(url)
  assert.deepEqual(state.opened, [CNB_PAGE, smart('v1.4.0', 'app.dmg')])
})

test('CNB requests carry no Origin (it answers 403 to any), and only CNB is treated that way', async () => {
  const { isCnbUrl } = await import('../src/services/mirrorSources.ts')
  assert.equal(isCnbUrl(`${CNB_DL}/v1.4.0/app.dmg`), true)
  assert.equal(isCnbUrl('https://asset.cnb.cool/x'), true)
  for (const url of ['https://notcnb.cool/x', 'https://cnb.cool.evil.example/x', 'http://cnb.cool/x', 'https://x.example/?u=https://cnb.cool/']) assert.equal(isCnbUrl(url), false, url)
  assert.match(readFileSync(new URL('../src/services/net.ts', import.meta.url), 'utf8'), /isTauri\(\) && isCnbUrl\(url\) \? \{ origin: '' \}/)
  assert.match(readFileSync(new URL('../src-tauri/Cargo.toml', import.meta.url), 'utf8'), /tauri-plugin-http = \{[^\n]*"unsafe-headers"/)
})
