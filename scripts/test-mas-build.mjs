// Mac App Store 构建线 (docs/mac-app-store.md): 配置文件之间不走样、商店版关掉的功能在前端也关掉。
// 真正的签名、沙盒与上传要在 Mac 上用 scripts/build-macos-mas.mjs 验证, 这里只测不依赖 macOS 的部分。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, test } from 'node:test'
import {
  bundleVersion, entitlementProblems, entitlementsWithoutProfile, localConfig, stripPrivateApi,
} from './mas-build-core.mjs'

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
const json = path => JSON.parse(read(path))

test('the MAS config drops the private API and transparency but keeps the window otherwise identical', () => {
  const base = json('src-tauri/tauri.conf.json')
  const mas = json('src-tauri/tauri.mas.conf.json')
  assert.equal(base.app.macOSPrivateApi, true, 'the DMG keeps translucent stealth mode')
  assert.equal(mas.app.macOSPrivateApi, false)
  assert.equal(mas.app.windows.length, base.app.windows.length)
  assert.deepEqual(mas.app.windows[0], { ...base.app.windows[0], transparent: false })
  assert.deepEqual(mas.app.security, { ...base.app.security, capabilities: ['mas'] })
  assert.equal(base.app.security.capabilities, undefined, 'non-store builds keep loading every capability file')
  assert.deepEqual(mas.bundle.targets, ['app'])
  for (const file of [mas.bundle.macOS.entitlements, mas.bundle.macOS.infoPlist, ...Object.values(mas.bundle.macOS.files)]) {
    assert.ok(read(`src-tauri/${file}`).includes('<plist'), `${file} is a plist`)
  }
})

test('the MAS capability is the default one minus paths outside the sandbox', () => {
  const base = json('src-tauri/capabilities/default.json')
  const mas = json('src-tauri/capabilities/mas.json')
  const key = p => JSON.stringify(typeof p === 'string' ? p : { ...p, allow: undefined })
  const baseKeys = new Set(base.permissions.map(key))
  for (const p of mas.permissions) assert.ok(baseKeys.has(key(p)), `${key(p)} is also in default`)
  const scope = perms => perms.find(p => p.identifier === 'fs:scope').allow.map(a => a.path)
  for (const path of scope(mas.permissions)) assert.ok(scope(base.permissions).includes(path))
  for (const path of ['$HOME/**', '/Volumes/**']) assert.ok(!scope(mas.permissions).includes(path))
  assert.ok(!mas.permissions.some(p => p.identifier === 'opener:allow-open-path'))
  assert.deepEqual(mas.windows, base.windows)
})

test('the build strips only the tauri macos-private-api feature from Cargo.toml', () => {
  const cargo = read('src-tauri/Cargo.toml')
  const stripped = stripPrivateApi(cargo)
  assert.match(stripped, /^tauri = "2\.[\d.]+"$/m)
  assert.match(stripped, /^tauri = \{ version = "[^"]+", features = \["test"\] \}$/m, 'dev-dependencies are untouched')
  assert.equal(stripped.split('\n').length, cargo.split('\n').length)
  assert.throws(() => stripPrivateApi(stripped), /macos-private-api/)
  assert.match(cargo, /^mas = \[\]$/m, 'the Rust mas feature exists')
})

test('the Rust mas feature leaves out Edge, the updater, local agents and BabelDOC', () => {
  const lib = read('src-tauri/src/lib.rs')
  for (const mod of ['agent', 'app_update', 'background_process', 'babeldoc', 'edge_tts']) {
    assert.match(lib, new RegExp(`#\\[cfg\\(not\\(feature = "mas"\\)\\)\\]\\nmod ${mod};`), `mod ${mod} is gated`)
  }
})

test('entitlements: sandbox with only the permissions the app uses', () => {
  const plist = read('src-tauri/Entitlements.mas.plist')
  assert.deepEqual(entitlementProblems(plist, { withProfile: true }), [])
  const local = entitlementsWithoutProfile(plist)
  assert.deepEqual(entitlementProblems(local, { withProfile: false }), [])
  assert.ok(!local.includes('<key>com.apple.application-identifier</key>'))
  assert.deepEqual(entitlementProblems(plist, { withProfile: false }).length, 2, 'profile keys are refused without a profile')
  assert.deepEqual(entitlementProblems(plist.replace('<true/>', '<false/>'), { withProfile: true }), ['没有开沙盒 (com.apple.security.app-sandbox)'])
  assert.ok(entitlementProblems(plist.replace('</dict>', '<key>com.apple.security.network.server</key><true/></dict>'), { withProfile: true })
    .includes('多出的权限 com.apple.security.network.server'))
})

test('privacy manifest and Info.plist additions', () => {
  const privacy = read('src-tauri/PrivacyInfo.xcprivacy')
  assert.match(privacy, /<key>NSPrivacyTracking<\/key>\s*<false\/>/)
  for (const api of ['FileTimestamp', 'SystemBootTime', 'DiskSpace']) assert.ok(privacy.includes(`NSPrivacyAccessedAPICategory${api}`))
  assert.match(read('src-tauri/Info.mas.plist'), /<key>ITSAppUsesNonExemptEncryption<\/key>\s*<false\/>/)
})

test('local config and build numbers', () => {
  assert.deepEqual(localConfig({ profile: '/p/x.provisionprofile', bundleVersion: '7' }),
    { bundle: { macOS: { bundleVersion: '7', files: { 'embedded.provisionprofile': '/p/x.provisionprofile' } } } })
  assert.deepEqual(localConfig({ profile: '', bundleVersion: '7' }), { bundle: { macOS: { bundleVersion: '7' } } })
  assert.equal(bundleVersion(undefined, 60_000 * 29_000_000), '29000000')
  assert.ok(Number(bundleVersion(undefined)) > Number(bundleVersion(undefined, Date.UTC(2026, 0))))
  assert.equal(bundleVersion('2.15.3'), '2.15.3')
  assert.throws(() => bundleVersion('1.2.3.4'))
  assert.throws(() => bundleVersion('abc'))
})

// ---- 前端开关 (构建期常量 __APP_DISTRIBUTION__) ----
const storage = new Map([['lightread-settings', JSON.stringify({ libraryRoot: '/Users/me/Books' })]])
globalThis.localStorage = { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) }
globalThis.window = { __TAURI_INTERNALS__: {} }
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', maxTouchPoints: 0 } })
const { isMasBuild, edgeTtsOffered, appDistribution } = await import('../src/services/distribution.ts')
const { stealthSupported } = await import('../src/services/stealth.ts')
const { paperAgentRuntimeAvailable } = await import('../src/services/paperAgent.ts')
const { getLibraryRoot } = await import('../src/storage/types.ts')
after(() => { delete globalThis.__APP_DISTRIBUTION__ })

test('the macOS DMG keeps Edge, stealth mode, local agents and a custom library folder', () => {
  delete globalThis.__APP_DISTRIBUTION__
  assert.equal(appDistribution(), '')
  assert.equal(edgeTtsOffered(), true)
  assert.equal(stealthSupported(), true)
  assert.equal(paperAgentRuntimeAvailable(), true)
  assert.equal(getLibraryRoot(), '/Users/me/Books')
})

test('the Mac App Store build turns them off and keeps the library in the container', () => {
  globalThis.__APP_DISTRIBUTION__ = 'mas'
  assert.equal(isMasBuild(), true)
  assert.equal(edgeTtsOffered(), false)
  assert.equal(stealthSupported(), false)
  assert.equal(paperAgentRuntimeAvailable(), false)
  assert.equal(getLibraryRoot(), '')
})
