#!/usr/bin/env node
// Mac App Store 版的唯一入口 (只能在装了 Xcode 的 Mac 上跑), 与 Developer ID 的 DMG (build-macos-signed.sh) 互不影响:
//
//   node scripts/build-macos-mas.mjs [--out <目录>] [--arch universal|arm64] [--build-number <N>] [--upload]
//   node scripts/build-macos-mas.mjs --unsigned [--launch-check] [--skip-qtts] [--skip-gates]   # 不签名的检查构建 (CI 用)
//
// 商店版和 DMG 版的差别 (docs/mac-app-store.md):
//  - 前端 LIGHTREAD_DISTRIBUTION=mas, Rust --features mas: 没有 Edge 在线朗读、应用内更新、论文 Agent (本机 CLI)、
//    BabelDOC、摸鱼模式、影子图书馆书源, 书库固定在沙盒容器里;
//  - tauri.mas.conf.json: 关掉 macOSPrivateApi 与透明窗口, 只启用 capabilities/mas.json, 加沙盒 entitlements、
//    Info.mas.plist、隐私清单; Cargo.toml 里 tauri 的 macos-private-api 在构建期间临时去掉, 结束后还原;
//  - 出签名的 .pkg (productbuild), 不公证。
//
// 签名 (--unsigned 时不需要), 证书在钥匙串里, 值不入仓库:
//   MAS_APP_IDENTITY        应用签名身份, 如 "Apple Distribution: <姓名> (<团队>)"
//   MAS_INSTALLER_IDENTITY  安装包签名身份, 如 "3rd Party Mac Developer Installer: <姓名> (<团队>)"
//   MAS_PROVISION_PROFILE   macOS「Mac App Store Connect」描述文件的路径 (.provisionprofile)
// --upload 另外要 App Store Connect API 密钥: APPLE_API_KEY、APPLE_API_ISSUER、APPLE_API_KEY_PATH
// (altool 按 API_PRIVATE_KEYS_DIR 找 AuthKey_<APPLE_API_KEY>.p8, 由 APPLE_API_KEY_PATH 所在目录给出)。
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import {
  BUNDLE_ID, EDGE_TTS_HOST, TEAM_ID, bundleVersion, entitlementProblems, entitlementsWithoutProfile, localConfig, stripPrivateApi,
} from './mas-build-core.mjs'

if (process.platform !== 'darwin') throw new Error('Mac App Store 构建只能在 macOS 上进行')
const args = process.argv.slice(2)
const flag = name => args.includes(name)
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback)
const unsigned = flag('--unsigned')
const upload = flag('--upload')
const arch = option('--arch', 'universal')
if (!['universal', 'arm64'].includes(arch)) throw new Error('--arch 只能是 universal 或 arm64')
if (unsigned && upload) throw new Error('不签名的检查构建不能上传')
if (flag('--launch-check') && !unsigned) throw new Error('--launch-check 只用于不签名的检查构建 (正式包的描述文件不允许在本机直接启动)')

const repo = resolve(dirname(new URL(import.meta.url).pathname), '..')
process.chdir(repo)
const VERSION = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8')).version
const BUILD = bundleVersion(option('--build-number'))
const OUT = resolve(option('--out', join(repo, 'src-tauri/target/mas-out')))
const target = arch === 'universal' ? 'universal-apple-darwin' : 'aarch64-apple-darwin'
const env = { ...process.env, LIGHTREAD_DISTRIBUTION: 'mas', TAURI_ENV_PLATFORM: 'macos' }
const CARGO_TARGET_DIR = env.CARGO_TARGET_DIR || join(repo, 'src-tauri/target')
env.CARGO_TARGET_DIR = CARGO_TARGET_DIR
// 遥控通道能执行任意脚本, 商店包绝不能带
delete env.LIGHTREAD_E2E_DRIVER
// Tauri 见到这些变量会去公证: 商店包不公证 (Apple Distribution 签名的包也公证不了), 上传另用自己的变量
const uploadKey = { key: env.APPLE_API_KEY, issuer: env.APPLE_API_ISSUER, path: env.APPLE_API_KEY_PATH }
for (const name of ['APPLE_ID', 'APPLE_PASSWORD', 'APPLE_TEAM_ID', 'APPLE_API_KEY', 'APPLE_API_ISSUER', 'APPLE_API_KEY_PATH']) delete env[name]

if (!unsigned) {
  for (const name of ['MAS_APP_IDENTITY', 'MAS_INSTALLER_IDENTITY', 'MAS_PROVISION_PROFILE']) {
    if (!env[name]) throw new Error(`缺少 ${name} (见脚本开头的说明)`)
  }
  if (!existsSync(env.MAS_PROVISION_PROFILE)) throw new Error(`描述文件不存在: ${env.MAS_PROVISION_PROFILE}`)
  if (upload && !(uploadKey.key && uploadKey.issuer && uploadKey.path)) throw new Error('--upload 需要 APPLE_API_KEY / APPLE_API_ISSUER / APPLE_API_KEY_PATH')
}
env.APPLE_SIGNING_IDENTITY = unsigned ? '-' : env.MAS_APP_IDENTITY

const run = (cmd, argv, opts = {}) => execFileSync(cmd, argv, { env, stdio: 'inherit', ...opts })
const read = (cmd, argv) => execFileSync(cmd, argv, { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

if (!flag('--skip-gates')) {
  // 与 build-ios.mjs 相同的关卡: 商店上传不经过发版 workflow
  run('npm', ['run', '--silent', 'test:reader-feedback'])
  run('npm', ['run', '--silent', 'check:i18n-keys'])
  run('npm', ['run', '--silent', 'test:format-corpus'])
}

const work = mkdtempSync(join(tmpdir(), 'lightread-mas-'))
const configs = ['--config', 'src-tauri/tauri.mas.conf.json']
const local = join(work, 'tauri.mas.local.json')
writeFileSync(local, JSON.stringify(localConfig({ profile: unsigned ? '' : resolve(env.MAS_PROVISION_PROFILE), bundleVersion: BUILD }), null, 2))
configs.push('--config', local)
if (unsigned) {
  // 没有描述文件: 去掉要和描述文件对应的两项, 沙盒照开, 这样检查构建能在本机启动
  const plist = join(work, 'Entitlements.unsigned.plist')
  writeFileSync(plist, entitlementsWithoutProfile(readFileSync('src-tauri/Entitlements.mas.plist', 'utf8')))
  const entitlements = join(work, 'tauri.mas.entitlements.json')
  writeFileSync(entitlements, JSON.stringify({ bundle: { macOS: { entitlements: plist } } }))
  configs.push('--config', entitlements)
}
// 本机语音引擎库只有 Apple 芯片版 (build-qtts-desktop.mjs); universal 包里 Intel 那一半不会加载它
if (!flag('--skip-qtts')) {
  const qtts = join(CARGO_TARGET_DIR, 'qtts/tauri.qtts.json')
  run('node', ['scripts/build-qtts-desktop.mjs', '--target', 'aarch64-apple-darwin', '--tauri-config', qtts])
  configs.push('--config', qtts)
}

const cargoToml = 'src-tauri/Cargo.toml'
const originalCargo = readFileSync(cargoToml, 'utf8')
writeFileSync(cargoToml, stripPrivateApi(originalCargo))
try {
  if (arch === 'universal') run('rustup', ['target', 'add', 'aarch64-apple-darwin', 'x86_64-apple-darwin'])
  run('npx', ['tauri', 'build', '--target', target, '--bundles', 'app', '--features', 'mas', ...configs])
} finally {
  writeFileSync(cargoToml, originalCargo)
}

const app = join(CARGO_TARGET_DIR, target, 'release/bundle/macos/LightRead.app')
checkApp(app)
mkdirSync(OUT, { recursive: true })
const pkg = join(OUT, `LightRead_${VERSION}_${BUILD}_mas.pkg`)
rmSync(pkg, { force: true })
run('productbuild', [
  '--component', app, '/Applications',
  ...(unsigned ? [] : ['--sign', env.MAS_INSTALLER_IDENTITY]),
  pkg,
])
if (!unsigned) {
  const sig = read('pkgutil', ['--check-signature', pkg])
  if (!sig.includes(`(${TEAM_ID})`)) throw new Error(`安装包签名不是团队 ${TEAM_ID}:\n${sig}`)
}
if (flag('--launch-check')) await launchCheck(app)
if (upload) {
  const auth = ['--apiKey', uploadKey.key, '--apiIssuer', uploadKey.issuer]
  const altoolEnv = { ...env, API_PRIVATE_KEYS_DIR: dirname(uploadKey.path) }
  if (basename(uploadKey.path) !== `AuthKey_${uploadKey.key}.p8`) throw new Error(`altool 要求密钥文件名是 AuthKey_${uploadKey.key}.p8`)
  run('xcrun', ['altool', '--validate-app', '-f', pkg, '-t', 'macos', ...auth], { env: altoolEnv })
  run('xcrun', ['altool', '--upload-app', '-f', pkg, '-t', 'macos', ...auth], { env: altoolEnv })
}
rmSync(work, { recursive: true, force: true })
console.log(`MAS_DONE ${VERSION} (${BUILD}) ${pkg}`)

/** 出包前的核对: 不通过就不出 .pkg */
function checkApp(app) {
  const plist = key => read('/usr/libexec/PlistBuddy', ['-c', `Print :${key}`, join(app, 'Contents/Info.plist')]).trim()
  const fail = message => { throw new Error(`${basename(app)}: ${message}`) }
  if (plist('CFBundleIdentifier') !== BUNDLE_ID) fail('CFBundleIdentifier 不对')
  if (plist('CFBundleShortVersionString') !== VERSION) fail('版本号不对')
  if (plist('CFBundleVersion') !== BUILD) fail('构建号不对')
  if (plist('ITSAppUsesNonExemptEncryption') !== 'false') fail('缺 ITSAppUsesNonExemptEncryption (Info.mas.plist 没合进去)')
  if (!existsSync(join(app, 'Contents/Resources/PrivacyInfo.xcprivacy'))) fail('缺隐私清单 Contents/Resources/PrivacyInfo.xcprivacy')
  if (!unsigned && !existsSync(join(app, 'Contents/embedded.provisionprofile'))) fail('缺 embedded.provisionprofile')
  const binary = join(app, 'Contents/MacOS/lightread')
  const archs = read('lipo', ['-archs', binary]).trim().split(/\s+/).sort().join(' ')
  if (archs !== (arch === 'universal' ? 'arm64 x86_64' : 'arm64')) fail(`主程序架构是 ${archs}`)
  if (readFileSync(binary).includes(EDGE_TTS_HOST)) fail('主程序里有 Edge 在线朗读 (没有带 --features mas?)')
  run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app])
  const problems = entitlementProblems(read('codesign', ['-d', '--entitlements', '-', '--xml', app]), { withProfile: !unsigned })
  if (problems.length) fail(problems.join('; '))
  // 包里每个可执行文件都要签名; 正式包要求同一个团队, 应用支持目录里不能下载可执行代码 (只有随包的这些)
  for (const file of machOFiles(app)) {
    // codesign -dvv 把信息写在 stderr
    const info = spawnSync('codesign', ['-dvv', file], { env, encoding: 'utf8' })
    if (info.status !== 0) fail(`${file} 没有签名`)
    if (!unsigned && !info.stderr.includes(`TeamIdentifier=${TEAM_ID}`)) fail(`${file} 不是团队 ${TEAM_ID} 签名`)
  }
  console.log(`✓ ${basename(app)} ${VERSION} (${BUILD}) ${archs}, 沙盒权限与签名核对通过`)
}

function machOFiles(root) {
  const found = []
  const walk = dir => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      const stat = statSync(path)
      if (stat.isDirectory()) walk(path)
      else if (read('file', ['-b', path]).includes('Mach-O')) found.push(path)
    }
  }
  walk(join(root, 'Contents'))
  return found
}

/** 不签名的检查构建: 在沙盒里启动 20 秒, 进程还在且容器目录建好了才算过 */
async function launchCheck(app) {
  const container = join(homedir(), 'Library/Containers', BUNDLE_ID)
  const child = spawn(join(app, 'Contents/MacOS/lightread'), [], { env: process.env, stdio: 'ignore' })
  let exited = null
  child.on('exit', code => { exited = code })
  await new Promise(done => setTimeout(done, 20_000))
  const alive = exited === null
  child.kill()
  if (!alive) throw new Error(`沙盒里启动后退出了 (退出码 ${exited})`)
  if (!existsSync(container)) throw new Error(`没有建沙盒容器 ${container}: 应用不在沙盒里?`)
  console.log(`✓ 在沙盒里启动正常, 容器 ${container}`)
}

