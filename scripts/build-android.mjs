#!/usr/bin/env node
// 本机 Android 打包的唯一入口: npm run android:build
// 与 CI (release.yml) 保持同一套参数, 避免手敲命令漏项:
//  - 正式构建 (2026-12-12 用户要求「发布的都要是正式包, 要小」): Cargo release profile 再按体积优化
//    (opt-level s + LTO + 单代码单元 + 去符号表), 前端资源随之用 brotli 9 压缩; Gradle release 由
//    patch-android-project.mjs 配成与已发布的包同一身份 (.debug 后缀) 与固定签名, 压缩存放原生库, R8 精简 dex。
//    app-v2.15.0 的 debug 包 118MB: 未优化的 Rust、30MB 符号表、原样存放的 .so 与未精简的 dex;
//  - 先 :app:clean, 防止增量 ZIP 留下整份旧原生库的空洞;
//  - gen/android 不入库: 打包前把入库的 src-tauri/android/MainActivity.kt 覆盖进去并打清单补丁
//    (app-v2.4.0 曾用旧工程里的 MainActivity 打包, 缺了 LightReadLifecycle 桥);
//  - 必须有固定签名 LIGHTREAD_ANDROID_KEYSTORE (androiddebugkey / android), Gradle release 的签名配置从环境变量读它;
//  - 本机模型引擎 (llama.cpp, src-tauri/src/local_llm) 要 cmake 在 PATH 里, 生成绑定要 libclang:
//    没设 LIBCLANG_PATH 时用 NDK 自带的那份;
//  - 手机本机语音 (libqtts.so, src-tauri/src/local_llm/qtts.rs) 由 build-qtts-android.mjs 用 NDK 编出 (有缓存),
//    放进 jniLibs; Rust 不链接它, 运行时 dlopen;
//  - 启动器图标: 打包前把 src-tauri/icons/android 整套覆盖进 res (init 生成的是 Tauri 默认图标);
//  - 真机验收用的包: LIGHTREAD_ANDROID_WEBVIEW_DEBUG=1 npm run android:build, 与发布的包只差清单里一个标记
//    (应用见到它才打开 WebView 远程调试, 验收工具靠它驱动界面); 它不能发布, check-release.mjs 拒收;
//  - 打完立即跑 verifyApkLayout / verifyNativeLibraries / verifyApkIcons, 不合格直接失败。
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { ocrSdk } from './ocr-sdk.mjs'
import { homedir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { androidIconFiles, apkAllowsWebviewDebug, verifyApkIcons, verifyApkLayout, verifyNativeLibraries, verifyLlamaLibraries } from './apk-layout.mjs'
import { QTTS_ANDROID, verifyQttsEnginePin } from './build-qtts-android.mjs'

const env = {
  ...process.env,
  CARGO_PROFILE_RELEASE_OPT_LEVEL: 's',
  CARGO_PROFILE_RELEASE_LTO: 'true',
  CARGO_PROFILE_RELEASE_CODEGEN_UNITS: '1',
  CARGO_PROFILE_RELEASE_STRIP: 'symbols',
}
const sdk = join(homedir(), 'android-sdk')
if (!env.ANDROID_HOME && existsSync(sdk)) env.ANDROID_HOME = env.ANDROID_SDK_ROOT = sdk
// NDK 的 LLVM 工具链自带 libclang (bindgen 用); 取已装的最新一版
const ndkRoot = env.NDK_HOME || env.ANDROID_NDK_HOME || (env.ANDROID_HOME && existsSync(join(env.ANDROID_HOME, 'ndk'))
  ? join(env.ANDROID_HOME, 'ndk', readdirSync(join(env.ANDROID_HOME, 'ndk')).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).at(-1) ?? '')
  : '')
const prebuilt = ndkRoot && existsSync(join(ndkRoot, 'toolchains/llvm/prebuilt')) ? readdirSync(join(ndkRoot, 'toolchains/llvm/prebuilt'))[0] : ''
const toolchain = prebuilt && join(ndkRoot, 'toolchains/llvm/prebuilt', prebuilt)
if (toolchain) {
  env.LIBCLANG_PATH ||= join(toolchain, 'lib')
  env.ANDROID_NDK_HOME ||= ndkRoot
  env.PATH = join(toolchain, 'bin') + delimiter + env.PATH
}
if (!env.LIGHTREAD_ANDROID_KEYSTORE) {
  const key = join(homedir(), '.config/lightread/signing/lightread-android.jks')
  if (!existsSync(key)) throw new Error('LIGHTREAD_ANDROID_KEYSTORE 未设置, 且找不到固定签名 ~/.config/lightread/signing/lightread-android.jks')
  env.LIGHTREAD_ANDROID_KEYSTORE = key
}

const project = 'src-tauri/gen/android'
// Checked first: the tests below take minutes
const activity = join(project, 'app/src/main/java/com/yzfly/lightread/MainActivity.kt')
if (!existsSync(activity)) throw new Error(`找不到 ${activity}: 先运行 npx tauri android init`)
const run = (cmd, args) => execFileSync(cmd, args, { env, stdio: 'inherit' })
// 读者反馈过的问题先过一遍, 不过不打包 (发版 workflow 还会再跑)
run('npm', ['run', '--silent', 'test:reader-feedback'])
run('npm', ['run', '--silent', 'check:i18n-keys'])
// 格式兼容语料 (各种格式的书逐本导入、打开), 不过不打包; 第一次会下载约 30MB 测试书到 ~/.cache/lightread-format-corpus
run('npm', ['run', '--silent', 'test:format-corpus'])
copyFileSync('src-tauri/android/MainActivity.kt', activity)
// 启动器图标: init 生成的是 Tauri 默认图标 (app-v2.11.0 带着它发了出去), 每次打包用入库的整套覆盖
for (const [name, source] of androidIconFiles()) {
  const target = join(project, 'app/src/main', name)
  mkdirSync(dirname(target), { recursive: true })
  copyFileSync(source, target)
}
run('node', ['scripts/patch-android-project.mjs', project])
const jniLibs = join(project, 'app/src/main/jniLibs/arm64-v8a')
mkdirSync(jniLibs, { recursive: true })
// 已去掉的离线语音 Kokoro (2026-12-11): 以前的打包会把它的两个动态库留在工程里, 不能再带进 APK
const RETIRED_LIBS = ['libsherpa-onnx-c-api.so', 'libonnxruntime.so']
for (const lib of RETIRED_LIBS) rmSync(join(jniLibs, lib), { force: true })
// 手机本机语音引擎 libqtts.so 不进 APK, 随语音模型下载 (local_llm/mod.rs 的 QTTS_ANDROID_ENGINE); 以前的打包会把它留在工程里。
// 补丁变了而登记表还指着旧库时不打包: 先 node scripts/build-qtts-android.mjs --publish
rmSync(join(jniLibs, QTTS_ANDROID.lib), { force: true })
verifyQttsEnginePin()
// 刚 init 的工程在第一次 tauri android build 之前没有这两个文件, settings.gradle / app 构建脚本却要引用; 先放空壳, build 时会重写
for (const file of ['tauri.settings.gradle', 'app/tauri.build.gradle.kts']) {
  if (!existsSync(join(project, file))) writeFileSync(join(project, file), '// tauri android build 会重写\n')
}
Object.assign(env, ocrSdk('android-arm64-v8a', toolchain))
run(join(project, 'gradlew'), ['-q', '-p', project, ':app:clean'])
run('npx', ['tauri', 'android', 'build', '--apk', '--target', 'aarch64'])

const apk = join(project, 'app/build/outputs/apk/universal/release/app-universal-release.apk')
const bytes = readFileSync(apk)
verifyApkLayout(bytes)
const libraries = verifyNativeLibraries(bytes)
const icons = verifyApkIcons(bytes)
for (const lib of RETIRED_LIBS) {
  if (libraries.some(l => l.name === `lib/arm64-v8a/${lib}`)) throw new Error(`APK 里还带着 ${lib} (离线语音 Kokoro 已去掉)`)
}
if (libraries.some(l => l.name === `lib/arm64-v8a/${QTTS_ANDROID.lib}`)) throw new Error(`APK 里带着 ${QTTS_ANDROID.lib}: 它随语音模型下载, 不进安装包`)
const webviewDebug = env.LIGHTREAD_ANDROID_WEBVIEW_DEBUG === '1'
if (apkAllowsWebviewDebug(bytes) !== webviewDebug) throw new Error(`APK ${webviewDebug ? '缺少' : '带着'} WebView 远程调试标记, 与 LIGHTREAD_ANDROID_WEBVIEW_DEBUG 不符`)
// llama.cpp 的动态库 (本机翻译 / 对话): 主库链接的缺了应用启动即崩溃, 处理器后端缺了老手机或新手机用不了本机模型
verifyLlamaLibraries(libraries)
console.log(`\n${apk}\n${(statSync(apk).size / 1048576).toFixed(1)} MB; ${libraries.map(lib => `${lib.name} ${(lib.bytes / 1048576).toFixed(1)} MB`).join(', ')}; no debug sections; ${icons.length} launcher icons match src-tauri/icons/android${webviewDebug ? '\n验收包: WebView 可远程调试, 不能发布' : ''}`)
