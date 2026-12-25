#!/usr/bin/env node
// iOS 包的唯一入口 (只能在装了 Xcode 的 Mac 上跑):
//   npm run ios:sim   模拟器包      node scripts/build-ios.mjs [--driver http://127.0.0.1:4599] [--release] [--fresh]
//   npm run ios:ipa   未签名真机包  node scripts/build-ios.mjs --ipa [--fresh]
//   npm run ios:appstore  TestFlight / App Store 包  node scripts/build-ios.mjs --app-store [--upload] [--fresh]
//  - gen/apple 不入库: 不存在或带 --fresh 时重新 `tauri ios init` (最低系统版本等取自 tauri.ios.conf.json);
//  - 应用图标: 每次把 src-tauri/icons/ios 覆盖进 gen/apple 的 AppIcon 并逐字节核对, 带透明通道的拒绝打包 (init 生成的是 Tauri 默认图标);
//  - Info.plist 的 iOS 专属条目在 src-tauri/Info.ios.plist, 原生壳在 src-tauri/plugins/ios-shell, 都由 Tauri 自动并入;
//  - --driver 把模拟器验收的遥控通道打进包 (docs/testing/ios-simulator.md), 只用于验收, 不能用于发布;
//  - --release: 模拟器包按发布配置优化。启动检查必须用它, 有的闪退只在优化构建里出现;
//  - 模拟器包与未签名 IPA 不需要签名。未签名 IPA 装不进没越狱的手机, 要由使用者自己重签
//    (AltStore / Sideloadly 等, 免费 Apple ID 每 7 天重签一次)。
//  - --app-store: 用 Apple Distribution 证书 + 「LightRead App Store」描述文件手动签名 (MacAir 的签名钥匙串,
//    调用前先解锁, 见 jiangshu-infra reports/macos-signing.md); --upload 再用 APPLE_API_* 的 App Store Connect
//    密钥传到 TestFlight。同一个版本号只能上传一次。
import { execFileSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ocrSdk } from './ocr-sdk.mjs'
import { pngHasAlpha } from './build-ios-icons.mjs'

if (process.platform !== 'darwin') throw new Error('iOS 构建只能在 macOS 上进行')
const args = process.argv.slice(2)
const driver = args.includes('--driver') ? args[args.indexOf('--driver') + 1] : ''
const ipa = args.includes('--ipa')
const appStore = args.includes('--app-store')
const upload = args.includes('--upload')
const release = args.includes('--release')
if (ipa && appStore) throw new Error('--ipa 与 --app-store 只能选一个')
if (upload && !appStore) throw new Error('--upload 只用于 --app-store')
if ((ipa || appStore) && driver) throw new Error('真机包不能带遥控通道 (--driver 只用于模拟器验收)')
const TEAM = process.env.IOS_TEAM_ID || '3HNKBKJ59V'
const PROFILE = process.env.IOS_PROFILE_NAME || 'LightRead App Store'
const BUNDLE_ID = 'com.yzfly.lightread'
const env = { ...process.env }
if (driver) env.LIGHTREAD_E2E_DRIVER = driver
else delete env.LIGHTREAD_E2E_DRIVER

// Tauri CLI 调 xcodebuild 时不透传环境变量, 只设环境变量不够: 用同名包装脚本带进去。
//  - xcode-select 仍指向命令行工具时 (切换需要管理员密码), 把构建指到 Xcode;
//  - 未签名真机包用 xcconfig 关掉签名 (见下)。
const xcode = '/Applications/Xcode.app/Contents/Developer'
const selected = execFileSync('xcode-select', ['-p'], { encoding: 'utf8' }).trim()
const exported = ocrSdk(ipa || appStore ? 'ios-arm64' : 'ios-arm64-sim')
if (!selected.includes('.app/') && existsSync(xcode)) exported.DEVELOPER_DIR = xcode
if (ipa) {
  exported.XCODE_XCCONFIG_FILE = join(tmpdir(), 'lightread-ios-unsigned.xcconfig')
  writeFileSync(exported.XCODE_XCCONFIG_FILE, 'CODE_SIGNING_ALLOWED = NO\nCODE_SIGNING_REQUIRED = NO\nCODE_SIGN_IDENTITY =\nCODE_SIGN_STYLE = Manual\nCODE_SIGN_ENTITLEMENTS =\nDEVELOPMENT_TEAM =\nPROVISIONING_PROFILE_SPECIFIER =\n')
}
if (appStore) {
  if (upload && !['APPLE_API_KEY', 'APPLE_API_ISSUER', 'APPLE_API_KEY_PATH'].every(k => env[k])) throw new Error('--upload 需要 APPLE_API_KEY / APPLE_API_ISSUER / APPLE_API_KEY_PATH')
  // 手动签名: 不依赖 Xcode 里登录的 Apple ID
  exported.XCODE_XCCONFIG_FILE = join(tmpdir(), 'lightread-ios-appstore.xcconfig')
  writeFileSync(exported.XCODE_XCCONFIG_FILE, `CODE_SIGN_STYLE = Manual\nDEVELOPMENT_TEAM = ${TEAM}\nCODE_SIGN_IDENTITY = Apple Distribution\nPROVISIONING_PROFILE_SPECIFIER = ${PROFILE}\n`)
  env.APPLE_DEVELOPMENT_TEAM = TEAM
}
if (Object.keys(exported).length) {
  const dir = join(tmpdir(), 'lightread-xcode-tools')
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const exports = Object.entries(exported).map(([key, value]) => `export ${key}='${value.replaceAll("'", "'\\''")}'\n`).join('')
  for (const tool of ['xcodebuild', 'xcrun', 'xcode-select']) {
    writeFileSync(join(dir, tool), `#!/bin/sh\n${exports}exec /usr/bin/${tool} "$@"\n`)
    chmodSync(join(dir, tool), 0o755)
  }
  Object.assign(env, exported)
  env.PATH = `${dir}:${env.PATH}`
}

const run = (cmd, argv) => execFileSync(cmd, argv, { env, stdio: 'inherit' })
// Xcode 27 起, 真机 (release) 构建里 Swift 包的 @_cdecl 导出变成了内部符号, swift-rs 要用 rustup 的 llvm-objcopy 改回来;
// 没装时它只打一行 cargo 不显示的警告, 十几分钟后才在链接时报「Undefined symbols: _register_plugin …」。先查。
if (ipa || appStore) {
  const xcodeMajor = Number(/Xcode (\d+)/.exec(execFileSync('xcodebuild', ['-version'], { env, encoding: 'utf8' }))?.[1])
  const sysroot = execFileSync('rustc', ['--print', 'sysroot'], { env, encoding: 'utf8' }).trim()
  const host = /host: (\S+)/.exec(execFileSync('rustc', ['-vV'], { env, encoding: 'utf8' }))?.[1]
  if (xcodeMajor >= 27 && !existsSync(join(sysroot, 'lib/rustlib', host, 'bin/llvm-objcopy'))) {
    throw new Error('Xcode 27 的真机构建需要 llvm-objcopy: 先运行 rustup component add llvm-tools')
  }
}
// 读者反馈过的问题先过一遍, 不过不打包; TestFlight 上传不经过发版 workflow, 这里就是关卡
run('npm', ['run', '--silent', 'test:reader-feedback'])
run('npm', ['run', '--silent', 'check:i18n-keys'])
// 格式兼容语料 (各种格式的书逐本导入、打开), 不过不打包; 第一次会下载约 30MB 测试书到 ~/.cache/lightread-format-corpus
run('npm', ['run', '--silent', 'test:format-corpus'])
const project = 'src-tauri/gen/apple'
if (args.includes('--fresh')) rmSync(project, { recursive: true, force: true })
if (!existsSync(project)) run('npx', ['tauri', 'ios', 'init'])
// 应用图标: init 生成的是 Tauri 默认图标 (2.11.0 及以前的 TestFlight 构建都带着它), 每次打包用入库的整套覆盖再逐字节核对
const iconSource = 'src-tauri/icons/ios'
const iconSet = join(project, 'Assets.xcassets/AppIcon.appiconset')
const icons = readdirSync(iconSource).filter(file => file.endsWith('.png'))
if (!icons.length || !existsSync(iconSet)) throw new Error(`缺少 ${iconSource} 或 ${iconSet}`)
for (const file of icons) {
  // App Store 拒收带透明通道的图标 (2.11.1 首次上传被拒); 重新生成用 scripts/build-ios-icons.mjs
  if (pngHasAlpha(readFileSync(join(iconSource, file)))) throw new Error(`${iconSource}/${file} 带透明通道, iOS 图标必须不透明: node scripts/build-ios-icons.mjs`)
  cpSync(join(iconSource, file), join(iconSet, file))
}
for (const file of readdirSync(iconSet).filter(file => file.endsWith('.png'))) {
  if (!existsSync(join(iconSource, file)) || !readFileSync(join(iconSet, file)).equals(readFileSync(join(iconSource, file)))) {
    throw new Error(`应用图标 ${file} 与 ${iconSource} 不一致 (Tauri 默认图标?)`)
  }
}
// 检查 Xcode 实际打进包的清单。生成工程时丢失配置会让 iOS 27 在第一帧之前终止应用。
function verifyScenes(app) {
  const plist = join(app, 'Info.plist')
  const manifest = JSON.parse(execFileSync('plutil', [
    '-extract', 'UIApplicationSceneManifest', 'json', '-o', '-', plist,
  ], { encoding: 'utf8' }))
  const window = manifest.UISceneConfigurations?.UIWindowSceneSessionRoleApplication?.[0]
  if (manifest.UIApplicationSupportsMultipleScenes !== true ||
      window?.UISceneConfigurationName !== 'TaoScene' || window?.UISceneClassName !== 'LightReadWindowScene' ||
      window?.UISceneDelegateClassName !== 'TaoSceneDelegate') {
    throw new Error(`${plist} 缺少 Tao 的 UIScene 窗口配置`)
  }
  // Swift 静态库可能来自增量构建缓存。清单里的 ObjC 类名必须也存在于实际可执行文件。
  const binary = readFileSync(join(app, 'LightRead'))
  for (const name of [window.UISceneClassName, window.UISceneDelegateClassName]) {
    if (!binary.includes(name)) throw new Error(`${app} 未链接 ${name}，请检查 iOS 原生库构建缓存`)
  }
  console.log('已核对 iOS 场景配置和窗口代理')
}

console.log(`${icons.length} 个应用图标与 ${iconSource} 一致`)
if (appStore) {
  // Tauri 的导出一步按自动签名生成 ExportOptions, 与手动签名对不上; 只借它构建与归档, 导出自己做。
  const archive = join(project, 'build/lightread_iOS.xcarchive')
  rmSync(archive, { recursive: true, force: true })
  try {
    run('npx', ['tauri', 'ios', 'build', '--target', 'aarch64', '--ci', '--export-method', 'app-store-connect'])
  } catch (error) {
    if (!existsSync(join(archive, 'Products/Applications/LightRead.app'))) throw error
    console.log('\n(Tauri 的导出失败不影响: 归档已生成, 下面用手动签名的导出选项重新导出)')
  }
  const version = JSON.parse(readFileSync('src-tauri/tauri.ios.conf.json', 'utf8')).version
  verifyScenes(join(archive, 'Products/Applications/LightRead.app'))
  const options = (destination) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>method</key><string>app-store-connect</string>
<key>destination</key><string>${destination}</string>
<key>teamID</key><string>${TEAM}</string>
<key>signingStyle</key><string>manual</string>
<key>signingCertificate</key><string>Apple Distribution</string>
<key>provisioningProfiles</key><dict><key>${BUNDLE_ID}</key><string>${PROFILE}</string></dict>
<key>uploadSymbols</key><true/>
<key>manageAppVersionAndBuildNumber</key><false/>
</dict></plist>
`
  const exportTo = (destination, dir) => {
    const plist = join(tmpdir(), `lightread-ios-export-${destination}.plist`)
    writeFileSync(plist, options(destination))
    rmSync(dir, { recursive: true, force: true })
    const auth = destination === 'upload'
      ? ['-authenticationKeyPath', env.APPLE_API_KEY_PATH, '-authenticationKeyID', env.APPLE_API_KEY, '-authenticationKeyIssuerID', env.APPLE_API_ISSUER]
      : []
    run('xcodebuild', ['-exportArchive', '-archivePath', archive, '-exportPath', dir, '-exportOptionsPlist', plist, ...auth])
  }
  const outDir = join(project, 'build/appstore')
  exportTo('export', outDir)
  const out = join(process.cwd(), project, `build/LightRead_app-v${version}_ios_appstore.ipa`)
  rmSync(out, { force: true })
  cpSync(join(outDir, 'LightRead.ipa'), out)
  console.log(`\n${out}  (${(statSync(out).size / 1048576).toFixed(1)} MB, App Store 签名)`)
  if (upload) {
    exportTo('upload', join(project, 'build/appstore-upload'))
    console.log('已上传到 App Store Connect, 处理完成后出现在 TestFlight')
  }
  process.exit(0)
}
if (ipa) {
  // Tauri 的真机构建固定走 build → archive → 签名导出。上面的 xcconfig 关掉签名让前两步通过,
  // 导出一步必然失败 (没有证书), 从归档里取出 .app 自己装成 IPA。
  const archive = join(project, 'build/lightread_iOS.xcarchive')
  rmSync(archive, { recursive: true, force: true })
  try {
    run('npx', ['tauri', 'ios', 'build', '--target', 'aarch64', '--ci'])
  } catch (error) {
    if (!existsSync(join(archive, 'Products/Applications/LightRead.app'))) throw error
    console.log('\n(签名导出失败属预期: 没有证书。继续打未签名 IPA)')
  }
  const version = JSON.parse(readFileSync('src-tauri/tauri.ios.conf.json', 'utf8')).version
  verifyScenes(join(archive, 'Products/Applications/LightRead.app'))
  const stage = join(tmpdir(), 'lightread-ios-ipa')
  rmSync(stage, { recursive: true, force: true })
  mkdirSync(join(stage, 'Payload'), { recursive: true })
  cpSync(join(archive, 'Products/Applications/LightRead.app'), join(stage, 'Payload/LightRead.app'), { recursive: true, verbatimSymlinks: true })
  const out = join(process.cwd(), project, `build/LightRead_app-v${version}_ios_unsigned.ipa`)
  rmSync(out, { force: true })
  execFileSync('zip', ['-qry', out, 'Payload'], { cwd: stage, stdio: 'inherit' })
  rmSync(stage, { recursive: true, force: true })
  console.log(`\n${out}  (${(statSync(out).size / 1048576).toFixed(1)} MB, 未签名)`)
  process.exit(0)
}
// Tauri 把产物改名到 build/arm64-sim, 目标已存在时会报 "Directory not empty"
rmSync(join(project, 'build/arm64-sim'), { recursive: true, force: true })
run('npx', ['tauri', 'ios', 'build', ...(release ? [] : ['--debug']), '--target', 'aarch64-sim', '--ci'])
verifyScenes(join(project, 'build/arm64-sim/LightRead.app'))
console.log(`\n${project}/build/arm64-sim/LightRead.app${driver ? `  (含遥控通道 ${driver}, 仅供验收)` : ''}`)
