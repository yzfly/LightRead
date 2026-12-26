// Mac App Store 构建 (scripts/build-macos-mas.mjs) 的纯函数部分, 不依赖 macOS, 由 scripts/test-mas-build.mjs 测。

/** 商店版去掉 Edge 在线朗读: 应用里出现这个地址说明 Edge 引擎被编进去了 (src-tauri/src/edge_tts.rs) */
export const EDGE_TTS_HOST = 'speech.platform.bing.com'
/** 和描述文件对应的身份; 没有描述文件的检查构建去掉这两项, 否则系统不让启动 */
export const PROFILE_ENTITLEMENTS = ['com.apple.application-identifier', 'com.apple.developer.team-identifier']
export const BUNDLE_ID = 'com.yzfly.lightread'
export const TEAM_ID = '3HNKBKJ59V'

/**
 * 去掉 Cargo.toml 里 tauri 的 macos-private-api 特性 (只改 [dependencies] 那一行, dev-dependencies 不动)。
 * tauri-build 逐字核对这一行与 tauri.conf.json 的 macOSPrivateApi, Cargo 特性关不掉它, 只能改清单。
 */
export function stripPrivateApi(cargoToml) {
  const line = /^tauri = \{ version = "([^"]+)", features = \[([^\]]*)\] \}$/m
  const match = line.exec(cargoToml)
  if (!match) throw new Error('Cargo.toml 里找不到 tauri 依赖那一行 (格式变了要同步改 scripts/mas-build-core.mjs)')
  const features = match[2].split(',').map(f => f.trim()).filter(Boolean)
  if (!features.includes('"macos-private-api"')) throw new Error('Cargo.toml 的 tauri 没有 macos-private-api 特性, 检查是否已被改过')
  const rest = features.filter(f => f !== '"macos-private-api"')
  const replaced = rest.length
    ? `tauri = { version = "${match[1]}", features = [${rest.join(', ')}] }`
    : `tauri = "${match[1]}"`
  return cargoToml.replace(line, replaced)
}

/** 每台机器不同的那部分配置: 签名身份、描述文件、构建号 */
export function localConfig({ profile, bundleVersion }) {
  const macOS = { bundleVersion: String(bundleVersion) }
  if (profile) macOS.files = { 'embedded.provisionprofile': profile }
  return { bundle: { macOS } }
}

/**
 * CFBundleVersion: 每次上传必须比上一次大。默认取当前时间的分钟数 (单调递增, 不用记上次传到几)。
 * 苹果要求最多三段、每段是整数。
 */
export function bundleVersion(given, now = Date.now()) {
  const value = given ?? String(Math.floor(now / 60_000))
  if (!/^\d+(\.\d+){0,2}$/.test(value)) throw new Error(`构建号必须是一到三段整数: ${value}`)
  return value
}

/** 没有描述文件时用的 entitlements: 去掉 PROFILE_ENTITLEMENTS 里的键 (只认本仓库这份 plist 的写法) */
export function entitlementsWithoutProfile(plist) {
  let out = plist
  for (const key of PROFILE_ENTITLEMENTS) {
    const entry = new RegExp(`\\s*<key>${key.replaceAll('.', '\\.')}</key>\\s*<string>[^<]*</string>`)
    if (!entry.test(out)) throw new Error(`Entitlements.mas.plist 里没有 ${key}`)
    out = out.replace(entry, '')
  }
  return out
}

/**
 * 核对 codesign -d --entitlements - --xml 读出来的权限: 必须在沙盒里, 只能有这些键。
 * 返回问题列表, 空表示通过。
 */
export function entitlementProblems(xml, { withProfile }) {
  const keys = [...xml.matchAll(/<key>([^<]+)<\/key>/g)].map(m => m[1])
  const allowed = new Set([
    'com.apple.security.app-sandbox',
    'com.apple.security.network.client',
    'com.apple.security.files.user-selected.read-write',
    ...(withProfile ? PROFILE_ENTITLEMENTS : []),
  ])
  const problems = []
  if (!/<key>com\.apple\.security\.app-sandbox<\/key>\s*<true\/>/.test(xml)) problems.push('没有开沙盒 (com.apple.security.app-sandbox)')
  for (const key of keys) if (!allowed.has(key)) problems.push(`多出的权限 ${key}`)
  if (withProfile) {
    if (!xml.includes(`<string>${TEAM_ID}.${BUNDLE_ID}</string>`)) problems.push('application-identifier 与描述文件不一致')
  }
  return problems
}
