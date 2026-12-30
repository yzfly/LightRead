/**
 * 关于页全平台下载 + 读者群 (src/services/aboutLinks.ts): 两条版本线各取最新、镜像只认已校验版本、
 * 不信任外部地址、二维码过期即不显示。
 *
 *   npm run test:about-links
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import downloads from '../download-worker/src/index.ts'
import { IOS_TESTFLIGHT_URL, AUTHOR_WECHAT, COMMUNITY_BASE, detectPlatform, parseCommunity, parsePlatformReleases, parseWechatContact, iosDownload } from '../src/services/aboutLinks.ts'

const GH = 'https://github.com/yzfly/LightRead/releases/download/'
const gh = (tag, names, extra = {}) => ({
  tag_name: tag,
  draft: false,
  prerelease: false,
  ...extra,
  assets: names.map(name => ({ name, size: 10 * 1048576, browser_download_url: `${GH}${tag}/${name}` })),
})
const desktop = v => [`LightRead-${v}-1.x86_64.rpm`, `LightRead_${v}_aarch64.dmg`, `LightRead_${v}_amd64.AppImage`, `LightRead_${v}_amd64.deb`, `LightRead_${v}_x64-setup.exe`, `LightRead_${v}_x64.dmg`, 'LightRead_aarch64.app.tar.gz', 'SHA256SUMS']
const apk = tag => [`LightRead_${tag}_android_arm64.apk`, `LightRead_${tag}_android_arm64.apk.json`, 'SHA256SUMS']

test('desktop and app lines each pick their newest release', () => {
  const list = [
    gh('v2.3.1', desktop('2.3.1')),
    gh('app-v2.3.0', apk('app-v2.3.0')),
    gh('v2.3.0', desktop('2.3.0')),
    gh('v2.2.5', [...desktop('2.2.5'), ...apk('v2.2.5')]),
    gh('v1.20.1', apk('v1.20.1')),
  ]
  const items = parsePlatformReleases(list, 'github')
  assert.deepEqual(items.map(i => [i.platform, i.version]), [['windows', '2.3.1'], ['mac', '2.3.1'], ['linux', '2.3.1'], ['android', '2.3.0']])
  assert.deepEqual(items.find(i => i.platform === 'mac').packages.map(p => p.kind), ['appleSilicon', 'intel'])
  assert.deepEqual(items.find(i => i.platform === 'linux').packages.map(p => p.kind), ['appimage', 'deb', 'rpm'])
  const android = items.find(i => i.platform === 'android').packages
  assert.equal(android.length, 1)
  assert.equal(android[0].url, `${GH}app-v2.3.0/LightRead_app-v2.3.0_android_arm64.apk`)
  assert.equal(android[0].size, 10 * 1048576)
})

test('Windows download links keep x64 and native ARM64 installers distinct', async t => {
  const tag = 'v2.12.0'
  const x64 = 'LightRead_2.12.0_x64-setup.exe'
  const arm64 = 'LightRead_2.12.0_arm64-installer.exe'
  const base = `${GH}${tag}/`
  const site = 'https://code.jiangshu.ai/LightRead/'
  const mirror = 'https://gitcode.com/langgpt/LightRead/releases/download/'
  const latest = 'https://github.com/yzfly/LightRead/releases/latest'
  let armAvailable = true
  let mirrorHasArm = true
  let limited = false
  const names = () => [...(armAvailable ? [arm64] : []), x64, 'SHA256SUMS']
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.includes('api.github.com')) return limited ? new Response(null, { status: 403 }) : Response.json([gh(tag, names())])
    if (url.includes('api.gitcode.com')) return Response.json([{ tag_name: tag, assets: names().filter(name => mirrorHasArm || name !== arm64).map(name => ({ name })) }])
    if (url.endsWith('/releases.atom')) return new Response(`<feed><entry><link href="https://github.com/yzfly/LightRead/releases/tag/${tag}"/></entry></feed>`)
    assert.equal(init.method, 'HEAD')
    return new Response(null, { status: names().some(name => url === base + name) ? 302 : 404 })
  })
  const oldCache = globalThis.caches
  globalThis.caches = { default: { match: async () => undefined, put: async () => {} } }
  t.after(() => { if (oldCache === undefined) delete globalThis.caches; else globalThis.caches = oldCache })
  const get = (suffix, headers) => downloads.fetch(new Request(site + 'download/' + suffix, { headers }), {}, { waitUntil() {} })
  const location = async (suffix, headers) => (await get(suffix, headers)).headers.get('location')
  const windows = { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }
  assert.equal(await location('windows'), base + x64)
  assert.equal(await location('windows-arm64'), base + arm64)
  assert.equal(await location('windows-arm64?mirror=gitcode'), `${mirror}${tag}/${arm64}`)
  mirrorHasArm = false
  assert.equal(await location('windows-arm64?mirror=gitcode'), base + arm64)
  assert.equal(await location('', { ...windows, 'sec-ch-ua-arch': '"arm"' }), base + arm64)
  assert.equal(await location('', { ...windows, 'sec-ch-ua-arch': '"x86"' }), base + x64)
  assert.equal(await location('', windows), site + '#download')

  // GitHub can return an Atom tag before its binaries exist. Only expose an ARM download if its asset is published.
  limited = true
  for (const available of [false, true]) {
    armAvailable = available
    const catalog = await (await get('latest.json')).json()
    const packages = catalog.platforms.find(p => p.platform === 'windows').packages
    assert.deepEqual(packages.map(p => p.name), armAvailable ? [x64, arm64] : [x64])
    assert.equal(await location('windows-arm64'), armAvailable ? base + arm64 : latest)
    assert.equal(await location('windows'), base + x64)
  }
})

test('an older unified release still supplies the APK when no app-v release exists', () => {
  const items = parsePlatformReleases([gh('v2.3.1', desktop('2.3.1')), gh('v2.2.5', [...desktop('2.2.5'), ...apk('v2.2.5')])], 'github')
  assert.equal(items.find(i => i.platform === 'android').version, '2.2.5')
})

test('app-v tags never supply desktop installers', () => {
  const items = parsePlatformReleases([gh('app-v9.0.0', [...desktop('9.0.0'), ...apk('app-v9.0.0')]), gh('v2.3.1', desktop('2.3.1'))], 'github')
  assert.equal(items.find(i => i.platform === 'windows').version, '2.3.1')
  assert.equal(items.find(i => i.platform === 'android').version, '9.0.0')
})

test('drafts, prereleases, odd tags and foreign URLs are ignored', () => {
  const evil = gh('v3.0.0', desktop('3.0.0'))
  evil.assets = evil.assets.map(a => ({ ...a, browser_download_url: `https://evil.example/${a.name}` }))
  const items = parsePlatformReleases([
    gh('v9.0.0', desktop('9.0.0'), { draft: true }),
    gh('v8.0.0', desktop('8.0.0'), { prerelease: true }),
    gh('v7.0.0-beta', desktop('7.0.0')),
    evil,
    gh('v2.3.1', desktop('2.3.1')),
  ], 'github')
  assert.ok(items.every(i => i.version === '2.3.1'))
  // 没有任何 Release 安装包时为空, 调用方据此换下一个来源 (不能因为常驻的 iOS 项就当作取到了)
  assert.deepEqual(parsePlatformReleases(null, 'github'), [])
})

test('iOS: TestFlight link comes from iosDownload, never from release assets', () => {
  const items = parsePlatformReleases([
    gh('v2.3.1', desktop('2.3.1')),
    gh('app-v2.4.0', [...apk('app-v2.4.0'), 'LightRead_app-v2.4.0_ios_unsigned.ipa']),
  ], 'github')
  assert.deepEqual(items.map(i => i.platform), ['windows', 'mac', 'linux', 'android'])
  const ios = iosDownload()
  assert.equal(ios.version, '')
  assert.deepEqual(ios.packages.map(p => [p.kind, p.url]), [['testflight', IOS_TESTFLIGHT_URL]])
  assert.ok(IOS_TESTFLIGHT_URL.startsWith('https://testflight.apple.com/join/'))
  // 没有 Release 安装包时为空, 调用方据此换下一个来源
  assert.deepEqual(parsePlatformReleases([], 'github'), [])
  assert.deepEqual(parsePlatformReleases({ message: 'rate limited' }, 'github'), [])
  // 每次给新对象, 改一份不影响下一次
  ios.packages.push({ kind: 'apk', name: 'x', url: 'x', size: 0 })
  assert.equal(iosDownload().packages.length, 1)
})

test('GitCode: only mirrored (SHA256SUMS) releases, URLs rebuilt, sizes from the body note', () => {
  const sizes = { 'LightRead_2.3.1_x64-setup.exe': 9 * 1048576 }
  const list = [
    { tag_name: 'v2.4.0', assets: desktop('2.4.0').filter(n => n !== 'SHA256SUMS').map(name => ({ name })) },
    { tag_name: 'v2.3.1', body: `notes\n<!-- lightread-mirror-sizes ${JSON.stringify(sizes)} -->`, assets: [...desktop('2.3.1').map(name => ({ name, browser_download_url: 'https://evil.example/x' })), { name: 'src.zip', type: 'source' }] },
    { tag_name: 'app-v2.3.0', assets: apk('app-v2.3.0').map(name => ({ name })) },
  ]
  const items = parsePlatformReleases(list, 'gitcode')
  const win = items.find(i => i.platform === 'windows')
  assert.equal(win.version, '2.3.1')
  assert.equal(win.packages[0].url, 'https://gitcode.com/langgpt/LightRead/releases/download/v2.3.1/LightRead_2.3.1_x64-setup.exe')
  assert.equal(win.packages[0].size, 9 * 1048576)
  assert.equal(items.find(i => i.platform === 'mac').packages[0].size, 0)
  assert.equal(items.find(i => i.platform === 'android').version, '2.3.0')
})

test('detectPlatform marks this device; iPhone / iPad go to TestFlight', () => {
  assert.equal(detectPlatform('Mozilla/5.0 (Linux; Android 12; K30) AppleWebKit'), 'android')
  assert.equal(detectPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'), 'mac')
  assert.equal(detectPlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), 'windows')
  assert.equal(detectPlatform('Mozilla/5.0 (X11; Linux x86_64)'), 'linux')
  assert.equal(detectPlatform('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)'), 'ios')
  assert.equal(detectPlatform('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)'), 'ios')
})

test('community: valid until expiry, only images under the community directory', () => {
  const now = Date.parse('2026-10-27T12:00:00+08:00')
  const ok = { wechatGroup: { name: 'LightRead 读者群', image: `${COMMUNITY_BASE}wechat-group-1a2b3c4d.png`, expiresAt: '2026-11-03T00:00:00+08:00' } }
  assert.deepEqual(parseCommunity(ok, now), ok.wechatGroup)
  assert.equal(parseCommunity(ok, Date.parse('2026-11-03T00:00:00+08:00')), null)
  assert.equal(parseCommunity({ wechatGroup: { ...ok.wechatGroup, image: 'https://evil.example/qr.png' } }, now), null)
  assert.equal(parseCommunity({ wechatGroup: { ...ok.wechatGroup, image: `${COMMUNITY_BASE}../x.png`.replace('..', 'a/..') } }, now), null)
  assert.equal(parseCommunity({ wechatGroup: { ...ok.wechatGroup, expiresAt: 'soon' } }, now), null)
  assert.equal(parseCommunity({ wechatGroup: { ...ok.wechatGroup, name: ' ' } }, now), null)
  assert.equal(parseCommunity(null, now), null)
})

test('author WeChat: bundled default, remote override only when well-formed', () => {
  assert.equal(AUTHOR_WECHAT, '1796060717')
  assert.equal(parseWechatContact(null), AUTHOR_WECHAT)
  assert.equal(parseWechatContact({}), AUTHOR_WECHAT)
  assert.equal(parseWechatContact({ wechatContact: { id: ' lightread_cn ' } }), 'lightread_cn')
  for (const bad of ['', 'a b c d e', 'x', '<script>', 'https://evil.example', 'a'.repeat(40)]) {
    assert.equal(parseWechatContact({ wechatContact: { id: bad } }), AUTHOR_WECHAT, bad)
  }
})

test('Linux package catalog, fixed links and automatic device downloads match the published architecture', async t => {
  const version = '3.0.0'
  const tag = 'v' + version
  const arm = {
    'linux-arm64': `LightRead_${version}_aarch64.appimage`,
    'linux-arm64-deb': `LightRead_${version}_arm64.deb`,
    'linux-arm64-rpm': `LightRead-${version}-aarch64.rpm`,
  }
  const linux = {
    linux: `LightRead_${version}_amd64.AppImage`,
    'linux-deb': `LightRead_${version}_amd64.deb`,
    'linux-rpm': `LightRead-${version}-1.x86_64.rpm`,
    ...arm,
  }
  const base = GH + tag + '/'
  const site = 'https://code.jiangshu.ai/LightRead/'
  let names = [...Object.values(arm), ...desktop(version)]
  let limited = false
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.includes('api.github.com')) return limited ? new Response(null, { status: 403 }) : Response.json([gh(tag, names)])
    if (url.includes('api.gitcode.com')) return Response.json([])
    if (url.endsWith('.atom')) return new Response(`<link href="https://github.com/yzfly/LightRead/releases/tag/${tag}"/>`)
    assert.equal(init.method, 'HEAD')
    return new Response(null, { status: names.some(name => url === base + name) ? 302 : 404 })
  })
  const cache = globalThis.caches
  globalThis.caches = { default: { match: async () => undefined, put: async () => {} } }
  t.after(() => { if (cache === undefined) delete globalThis.caches; else globalThis.caches = cache })
  const get = (path, headers) => downloads.fetch(new Request(site + 'download/' + path, { headers }), {}, { waitUntil() {} })
  const location = async (path, ua, headers) => (await get(path, { 'user-agent': ua, ...headers })).headers.get('location')
  for (const [path, file] of Object.entries(linux)) assert.equal(await location(path, 'Linux'), base + file)
  const catalog = parsePlatformReleases([gh(tag, names)], 'github').find(p => p.platform === 'linux')
  assert.deepEqual(catalog.packages.map(p => p.name), Object.values(linux))
  const frozen = 'Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0.0.0'
  assert.equal(await location('?arch=arm&bits=64', frozen), base + arm['linux-arm64'])
  assert.equal(await location('', frozen, { 'sec-ch-ua-arch': '"x86"', 'sec-ch-ua-bitness': '"64"' }), base + linux.linux)
  assert.equal(await location('', 'X11; Linux aarch64'), base + arm['linux-arm64'])
  assert.equal(await location('', 'X11; Linux x86_64; Firefox/130'), base + linux.linux)
  for (const ua of [frozen, 'X11; Linux armv7l', 'X11; CrOS x86_64', 'Macintosh; Intel Mac OS X']) {
    assert.equal(await location('', ua), site + '#download')
  }
  assert.equal(await location('?arch=arm&bits=32&mirror=gitcode', frozen), site + '?mirror=gitcode#download')
  assert.equal(await location('?arch=arm&bits=64', 'Macintosh'), base + `LightRead_${version}_aarch64.dmg`)
  assert.equal(await location('?arch=x86&bits=64', 'Macintosh'), base + `LightRead_${version}_x64.dmg`)
  assert.equal(await location('', 'iPhone; CPU iPhone OS like Mac OS X'), IOS_TESTFLIGHT_URL)
  limited = true
  assert.equal(await location('linux-arm64'), base + arm['linux-arm64'])
  names = desktop(version)
  assert.equal(await location('', 'Linux aarch64'), site + '#download')
  const oldCatalog = await (await get('latest.json')).json()
  assert.deepEqual(oldCatalog.platforms.find(p => p.platform === 'linux').packages.map(p => p.kind), ['appimage', 'deb', 'rpm'])
})

// 2026-12-26: 国内先走 CNB; 额度用完 (报错、限流、要不到内容) 自动退到 GitCode, 再到 GitHub。
test('China route: CNB when it really serves the file, otherwise GitCode, then GitHub', async t => {
  const tag = 'v2.26.0'
  const name = `LightRead_2.26.0_x64-setup.exe`
  const site = 'https://code.jiangshu.ai/LightRead/download/'
  const cnb = `https://cnb.cool/langgpt/LightRead/-/releases/download/${tag}/`
  const gc = `https://gitcode.com/langgpt/LightRead/releases/download/${tag}/`
  const s = { cnb: () => new Response('M', { status: 206 }), sums: true, gitcodeTag: tag, probes: 0 }
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    url = String(url)
    if (url.includes('api.github.com')) return Response.json([gh(tag, [name, 'SHA256SUMS'])])
    if (url.includes('api.gitcode.com')) return s.gitcodeTag ? Response.json([{ tag_name: s.gitcodeTag, assets: [{ name: name.replace('2.26.0', s.gitcodeTag.slice(1)) }, { name: 'SHA256SUMS' }] }]) : new Response(null, { status: 500 })
    // 探测必须真的取内容, 而且不能带 Origin (CNB 会回 403)
    assert.equal(init.headers.range, 'bytes=0-0')
    assert.ok(!('origin' in init.headers))
    if (url.startsWith(cnb)) {
      s.probes++
      if (url.endsWith('SHA256SUMS')) return new Response('x', { status: s.sums ? 206 : 404 })
      return s.cnb()
    }
    if (url.startsWith(gc)) return new Response('M', { status: s.gitcodeTag === tag ? 206 : 404 })
    throw new Error(`unexpected ${url}`)
  })
  const oldCache = globalThis.caches
  globalThis.caches = { default: { match: async () => undefined, put: async () => {} } }
  t.after(() => { if (oldCache === undefined) delete globalThis.caches; else globalThis.caches = oldCache })
  const go = async (suffix, country) => {
    const request = new Request(site + suffix)
    if (country) Object.defineProperty(request, 'cf', { value: { country } })
    const res = await downloads.fetch(request, {}, { waitUntil() {} })
    return res.headers.get('location') ?? res.status
  }
  const GHB = `${GH}${tag}/`

  assert.equal(await go('windows?mirror=cn'), cnb + name)
  assert.equal(await go('windows', 'CN'), cnb + name, 'mainland visitors need no parameter')
  assert.equal(await go(`file/${tag}/${name}?mirror=cn`), cnb + name)
  s.probes = 0
  assert.equal(await go('windows', 'US'), GHB + name)
  assert.equal(await go('windows?mirror=github', 'CN'), GHB + name, 'an explicit choice wins')
  assert.equal(await go('windows?mirror=gitcode', 'CN'), gc + name)
  assert.equal(s.probes, 0, 'other routes never touch CNB')

  for (const [why, broken] of [
    ['quota error', () => new Response('quota', { status: 402 })],
    ['forbidden', () => new Response('Forbidden', { status: 403 })],
    ['rate limit', () => new Response(null, { status: 429 })],
    ['server error', () => new Response(null, { status: 503 })],
    ['notice page', () => new Response('<html>', { headers: { 'content-type': 'text/html; charset=utf-8' } })],
    ['no answer', () => { throw new Error('timeout') }],
  ]) {
    s.cnb = broken
    assert.equal(await go('windows', 'CN'), gc + name, why)
    assert.equal(await go(`file/${tag}/${name}?mirror=cn`), gc + name, why)
  }
  s.cnb = () => new Response('M', { status: 206 })
  s.sums = false
  assert.equal(await go('windows', 'CN'), gc + name, 'an unfinished CNB upload is not used')
  // GitCode 也没有: 文件链接去 GitHub, 固定链接用 GitCode 已校验的旧版; 都没有时去 GitHub
  s.gitcodeTag = 'v2.25.0'
  assert.equal(await go(`file/${tag}/${name}?mirror=cn`), GHB + name)
  assert.equal(await go('windows', 'CN'), 'https://gitcode.com/langgpt/LightRead/releases/download/v2.25.0/LightRead_2.25.0_x64-setup.exe')
  s.gitcodeTag = null
  assert.equal(await go('windows', 'CN'), GHB + name)

  // 不能当成任意跳转
  for (const bad of ['file/v1/x.exe', `file/${tag}/evil.exe`, `file/${tag}/..%2F..%2Fx`, `file/${tag}/LightRead_a%2Fb`, `file/${tag}/${name}/more`, 'file/%E0%A4%A/x']) {
    assert.equal(await go(`${bad}?mirror=cn`), 404, bad)
  }
  // 应用用清单核对 GitHub 上的最新版, 不能因为访问地区变了来源
  const request = new Request(`${site}latest.json`)
  Object.defineProperty(request, 'cf', { value: { country: 'CN' } })
  assert.equal((await (await downloads.fetch(request, {}, { waitUntil() {} })).json()).source, 'github')
})

test('IPA is opt-in, uses its own latest verified release and keeps TestFlight as the iOS default', async t => {
  const base = 'https://code.jiangshu.ai/LightRead/download/'
  const ipa = (v, extra = {}) => gh('ios-v' + v, [`LightRead_${v}_ios_resign.ipa`, 'SHA256SUMS'], extra)
  const versions = [
    ipa('2.8.0'), ipa('2.10.0'), ipa('2.11.0', { draft: true }), ipa('2.12.0', { prerelease: true }),
    gh('ios-v2.13.0', ['LightRead_2.13.0_ios_resign.ipa']),
    gh('ios-v2.14.0', ['LightRead_2.14.0_ios_appstore.ipa', 'SHA256SUMS']),
    gh('app-v3.0.0', [...apk('app-v3.0.0'), 'LightRead_3.0.0_ios_resign.ipa']),
    gh('v2.9.1', desktop('2.9.1')),
  ]
  const file = 'ios-v2.10.0/LightRead_2.10.0_ios_resign.ipa'
  const cache = globalThis.caches
  globalThis.caches = { default: { match: async () => undefined, put: async () => {} } }
  t.after(() => { if (cache === undefined) delete globalThis.caches; else globalThis.caches = cache })
  let cnbReady = true
  let apiOnline = true
  t.mock.method(globalThis, 'fetch', async url => {
    if (String(url).includes('api.github.com')) return apiOnline ? Response.json(versions) : new Response('', { status: 403 })
    if (String(url).includes('releases.atom')) return new Response('<link href="https://github.com/yzfly/LightRead/releases/tag/ios-v2.10.0"/>')
    if (String(url).startsWith(GH)) return new Response(null, { status: 302 })
    if (String(url).includes('api.gitcode.com')) return Response.json([])
    if (String(url).includes('cnb.cool') && !cnbReady) return new Response('limit', { status: 429 })
    return new Response('P', { status: 206 })
  })
  const get = (route, country = 'US') => {
    const req = new Request(base + route, { headers: { 'user-agent': 'iPhone' } })
    Object.defineProperty(req, 'cf', { value: { country } })
    return downloads.fetch(req, {}, { waitUntil() {} })
  }
  const go = async (route, country) => (await get(route, country)).headers.get('location')
  assert.equal(await go('ipa'), GH + file)
  assert.equal(await go('ipa', 'CN'), 'https://cnb.cool/langgpt/LightRead/-/releases/download/' + file)
  cnbReady = false
  assert.equal(await go('ipa?mirror=cn'), 'https://gitcode.com/langgpt/LightRead/releases/download/' + file)
  assert.equal(await go('ios'), IOS_TESTFLIGHT_URL)
  assert.equal(await go(''), IOS_TESTFLIGHT_URL)
  assert.equal(await go('android'), GH + 'app-v3.0.0/LightRead_app-v3.0.0_android_arm64.apk')
  assert.equal((await (await get('latest.json')).json()).fixedLinks.ipa, base + 'ipa')
  apiOnline = false
  assert.equal(await go('ipa'), GH + file)
})

test('a truncated Atom feed recovers a verified APK without exposing a draft', async t => {
  const site = 'https://code.jiangshu.ai/LightRead/download/'
  const release = 'app-v3.1.7'
  const draft = 'app-v3.1.8'
  const oldCache = globalThis.caches
  globalThis.caches = { default: { match: async () => undefined, put: async () => {} } }
  t.after(() => { if (oldCache === undefined) delete globalThis.caches; else globalThis.caches = oldCache })
  let available = true
  let hasChecksum = true
  const checked = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.includes('api.github.com')) return new Response(null, { status: 403 })
    if (url.includes('api.gitcode.com')) return Response.json([])
    if (url.endsWith('/releases.atom')) {
      const tags = ['v3.1.8', 'v3.1.7', 'v3.1.6', 'v3.1.5', 'v3.1.4', 'v3.1.3', 'v3.1.2', 'v3.1.1', 'ios-v3.1.7', 'ios-v3.1.6']
      return new Response(tags.map(tag => `<entry><link href="https://github.com/yzfly/LightRead/releases/tag/${tag}"/></entry>`).join(''))
    }
    assert.equal(init.method, 'HEAD')
    checked.push(url)
    const ok = url === GH + 'v3.1.7/LightRead_3.1.7_x64-setup.exe' ||
      (available && url === GH + release + '/' + apk(release)[0]) ||
      (hasChecksum && url === GH + release + '/SHA256SUMS')
    return new Response(null, { status: ok ? 302 : 404 })
  })
  const get = path => downloads.fetch(new Request(site + path), {}, { waitUntil() {} })
  const app = async () => (await (await get('latest.json')).json()).platforms.find(p => p.platform === 'android')
  assert.equal((await app())?.version, '3.1.7')
  assert.ok(checked.includes(GH + draft + '/' + apk(draft)[0]))
  assert.equal((await get('android?mirror=github')).headers.get('location'), GH + release + '/' + apk(release)[0])
  hasChecksum = false
  assert.equal(await app(), undefined)
  hasChecksum = true
  available = false
  assert.equal(await app(), undefined)
})
