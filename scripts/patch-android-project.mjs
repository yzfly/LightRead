#!/usr/bin/env node
// `tauri android init` 生成的工程 (src-tauri/gen/android, 不入库) 之上的补丁, CI 与本机构建都在 init 之后运行:
//   node scripts/patch-android-project.mjs [src-tauri/gen/android]
//
// 应用内更新 (src/services/updater.ts + src-tauri/android/MainActivity.kt) 需要:
//  1. 清单声明 REQUEST_INSTALL_PACKAGES, 否则无法拉起系统安装器、也无法申请「安装未知应用」;
//  2. FileProvider `${applicationId}.fileprovider` 能共享 cacheDir 下的文件。Tauri 模板自带该
//     provider 与 cache-path "."; 缺 cache-path 时补一条只覆盖 updates/ 的路径, 缺 provider 直接报错。
// 划词「用其他应用翻译」(MainActivity.kt 的 LightReadShare.processText) 需要:
//  3. <queries> 声明 PROCESS_TEXT, 否则 Android 11+ 的软件包可见性规则下查不到已安装的翻译应用。
// 后台听书 (MainActivity.kt 末尾的 ListenService) 需要:
//  4. 前台服务 / 媒体播放类型 / 唤醒锁 / 通知权限, 以及 <service> 声明 (foregroundServiceType="mediaPlayback");
//     缺了任何一项, 熄屏或切到后台几分钟后系统会冻结应用, 听书中断 (红米 / 小米最明显)。
// 用轻阅打开 / 分享到轻阅 (MainActivity.kt 的 receiveOpenIntent, 2026-11-23 读者反馈「只能添加后才能打开」):
//  5. Tauri 按 fileAssociations 生成的过滤器只认各格式的标准 MIME; 文件管理器 / 聊天软件对 azw3 等常报
//     application/octet-stream 或 Kindle 的其他 MIME, 轻阅就不出现在「打开方式」里。这里补一组。
// 发布用正式构建 (2026-12-12 用户要求「发布的都要是正式包, 要小」), app/build.gradle.kts 的 release 需要:
//  6. 保持已发布的身份 com.yzfly.lightread.debug 和固定签名 (LIGHTREAD_ANDROID_KEYSTORE), 否则装着的轻阅不能覆盖升级;
//     不压 PNG (启动器图标要与入库图标逐字节一致), 原生库在 APK 里压缩存放 (下载小一半, 装时解出),
//     R8 精简 dex 时保留本包的类 (网页经 @JavascriptInterface 按名字调它们);
//     依赖库 (AppCompat / Material) 自带约 80 种语言的文案, 只留中文和英文: resources.arsc 在 APK 里不压缩, 直接计入安装包大小;
//     gradle.properties 关掉资源路径缩短 (否则 res/mipmap-*/ic_launcher.png 变成 res/-B.png, 图标核对找不到)。
// 真机验收 (K30 上的工具经 WebView 远程调试驱动应用; 正式构建的 WebView 默认不开):
//  7. LIGHTREAD_ANDROID_WEBVIEW_DEBUG=1 时在清单里加 <meta-data lightread.webview_debug>, MainActivity 见到它才打开远程调试;
//     没设时把它删掉 (gen/android 在两次打包之间留着)。带这个标记的 APK 只用于验收, check-release.mjs 拒收。
// 脚本是幂等的。
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PROCESS_TEXT_QUERY = '<queries>\n        <intent>\n            <action android:name="android.intent.action.PROCESS_TEXT" />\n            <data android:mimeType="text/plain" />\n        </intent>\n    </queries>'

const LISTEN_PERMISSIONS = [
  'android.permission.FOREGROUND_SERVICE',
  'android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK',
  'android.permission.WAKE_LOCK',
  'android.permission.POST_NOTIFICATIONS',
]
/** Voice conversation in the AI chat: Android asks the reader when the first one starts (RustWebChromeClient) */
const VOICE_PERMISSIONS = ['android.permission.RECORD_AUDIO', 'android.permission.MODIFY_AUDIO_SETTINGS']

const LISTEN_SERVICE = '<service\n            android:name=".ListenService"\n            android:exported="false"\n            android:foregroundServiceType="mediaPlayback" />'

/** 系统对电子书常报的非标准 MIME; 标准的那些由 Tauri 的 fileAssociations 生成 */
export const EXTRA_OPEN_MIME_TYPES = [
  'application/octet-stream',
  'application/vnd.amazon.mobi8-ebook',
  'application/x-mobi8-ebook',
  'application/x-mobipocket',
  'application/x-fb2',
  'application/x-cbz',
  'application/x-cbr',
  'image/vnd.djvu',
  'image/x-djvu',
  'text/x-markdown',
  // Source code, data and logs. Keep the application types in step with TEXT_MIME_TYPES in src/services/plainText.ts
  'text/*',
  'application/json',
  'application/ld+json',
  'application/x-ndjson',
  'application/x-ipynb+json',
  'application/xml',
  'application/yaml',
  'application/x-yaml',
  'application/toml',
  'application/javascript',
  'application/x-javascript',
  'application/typescript',
  'video/mp2t',
  'application/sql',
  'application/x-sql',
  'application/x-sh',
  'application/x-csh',
  'application/x-httpd-php',
  'application/x-tex',
  'application/x-latex',
  'application/x-subrip',
  'application/rls-services+xml',
]
const OPEN_FILTER_MARK = '<!-- lightread-open-with -->'

function patchOpenWith(xml) {
  if (xml.includes(OPEN_FILTER_MARK)) {
    const current = [...EXTRA_OPEN_MIME_TYPES, 'image/webp'].every(type => xml.includes(`android:mimeType="${type}"`))
    if (current) return xml
    // Older projects have one or two of our filters after the mark; Tauri's own follow a comment
    xml = xml.replace(/<!-- lightread-open-with -->(?:\s*<intent-filter>[\s\S]*?<\/intent-filter>)+/, '')
  }
  const activity = xml.match(/<activity\b[^>]*android:name="\.MainActivity"[\s\S]*?<\/activity>/)
  if (!activity) throw new Error('AndroidManifest.xml 缺少 .MainActivity')
  const indent = '            '
  const filter = [
    OPEN_FILTER_MARK,
    '<intent-filter>',
    '    <action android:name="android.intent.action.VIEW" />',
    '    <action android:name="android.intent.action.SEND" />',
    '    <action android:name="android.intent.action.SEND_MULTIPLE" />',
    '    <category android:name="android.intent.category.DEFAULT" />',
    ...EXTRA_OPEN_MIME_TYPES.map(type => `    <data android:mimeType="${type}" />`),
    '</intent-filter>',
    '<intent-filter>',
    '    <action android:name="android.intent.action.SEND" />',
    '    <action android:name="android.intent.action.SEND_MULTIPLE" />',
    '    <category android:name="android.intent.category.DEFAULT" />',
    ...['image/png','image/jpeg','image/webp','application/zip'].map(type => `    <data android:mimeType="${type}" />`),
    '</intent-filter>',
  ].map(line => indent + line).join('\n')
  const at = activity.index + activity[0].lastIndexOf('</activity>')
  return `${xml.slice(0, at).trimEnd()}\n${filter}\n        ${xml.slice(at)}`
}

/** 接在最后一条权限声明之后 (没有就放在 <manifest> 开头), 不打乱已有顺序; 已有则不动 */
function addPermission(xml, name) {
  if (xml.includes(`"${name}"`)) return xml
  const line = `<uses-permission android:name="${name}" />`
  const last = [...xml.matchAll(/^([ \t]*)<uses-permission\b[^>]*\/>/gm)].at(-1)
  if (last) {
    const at = last.index + last[0].length
    return `${xml.slice(0, at)}\n${last[1]}${line}${xml.slice(at)}`
  }
  const open = xml.match(/<manifest\b[^>]*>/)
  if (!open) throw new Error('AndroidManifest.xml 缺少 <manifest>')
  return xml.replace(open[0], `${open[0]}\n    ${line}`)
}

function patchListenService(xml) {
  const next = [...LISTEN_PERMISSIONS, ...VOICE_PERMISSIONS].reduce(addPermission, xml)
  if (next.includes('android:name=".ListenService"')) return next
  const at = next.lastIndexOf('</application>')
  if (at < 0) throw new Error('AndroidManifest.xml 缺少 </application>')
  return `${next.slice(0, at)}    ${LISTEN_SERVICE}\n    ${next.slice(at)}`
}

export const WEBVIEW_DEBUG_META = 'lightread.webview_debug'

/** 验收包才带远程调试标记; 没要求时删掉上一次打包留下的 */
export function patchWebviewDebug(xml, enabled) {
  const without = xml.replace(new RegExp(`[ \\t]*<meta-data android:name="${WEBVIEW_DEBUG_META}"[^>]*/>\\n`, 'g'), '')
  if (!enabled) return without
  const at = without.lastIndexOf('</application>')
  if (at < 0) throw new Error('AndroidManifest.xml 缺少 </application>')
  return `${without.slice(0, at)}    <meta-data android:name="${WEBVIEW_DEBUG_META}" android:value="true" />\n    ${without.slice(at)}`
}

export function patchManifest(xml) {
  if (!/android:authorities="\$\{applicationId\}\.fileprovider"/.test(xml) || !xml.includes('androidx.core.content.FileProvider')) {
    throw new Error('AndroidManifest.xml 缺少 ${applicationId}.fileprovider 的 FileProvider, 应用内更新无法安装')
  }
  return patchOpenWith(patchListenService(patchProcessTextQuery(addPermission(xml, 'android.permission.REQUEST_INSTALL_PACKAGES'))))
}

function patchProcessTextQuery(xml) {
  if (!xml.includes('android.intent.action.TTS_SERVICE')) {
    const query = '<intent><action android:name="android.intent.action.TTS_SERVICE" /></intent>'
    xml = xml.includes('</queries>') ? xml.replace('</queries>', `${query}</queries>`) : xml.replace('<application', `<queries>${query}</queries>\n    <application`)
  }
  if (xml.includes('android.intent.action.PROCESS_TEXT')) return xml
  const app = xml.match(/^([ \t]*)<application\b/m)
  if (!app) throw new Error('AndroidManifest.xml 缺少 <application>')
  return xml.replace(app[0], `${app[1]}${PROCESS_TEXT_QUERY}\n${app[0]}`)
}

export function patchFilePaths(xml) {
  // cache-path 覆盖整个缓存目录 (".") 或 updates/ 时无需改动
  if (/<cache-path\b[^>]*android:path="(\.|\.\/|updates\/?)"/.test(xml) || /<cache-path\b[^>]*\bpath="(\.|\.\/|updates\/?)"/.test(xml)) return xml
  if (!xml.includes('</paths>')) throw new Error('file_paths.xml 缺少 <paths>')
  return xml.replace('</paths>', '  <cache-path name="lightread_updates" path="updates/" />\n</paths>')
}

const RELEASE_MARK = '// lightread-release'
const RELEASE_SETTINGS = `${RELEASE_MARK}: 与已发布的包同一身份与签名, 见 scripts/patch-android-project.mjs
            applicationIdSuffix = ".debug"
            manifestPlaceholders["usesCleartextTraffic"] = "true"
            isCrunchPngs = false
            System.getenv("LIGHTREAD_ANDROID_KEYSTORE")?.let { key ->
                signingConfig = signingConfigs.create("lightread") {
                    storeFile = file(key)
                    storePassword = "android"
                    keyAlias = "androiddebugkey"
                    keyPassword = "android"
                }
            }`
/** Languages of library strings kept in the APK; the app's own copy lives in the web UI */
const LOCALES = `${RELEASE_MARK}-locales
    androidResources { localeFilters += listOf("en", "zh-rCN", "zh-rTW", "zh-rHK") }`
const PACKAGING = `${RELEASE_MARK}-packaging
    packaging { jniLibs { useLegacyPackaging = true } }`
export const PROGUARD_RULES = '# lightread-release\n-keep class com.yzfly.lightread.** { *; }\n-keepattributes JavascriptInterface\n'

export function patchAppGradle(kts) {
  // Generated projects are reused between builds: each block is added on its own
  if (!kts.includes(`${RELEASE_MARK}-locales`)) kts = kts.replace(/^    buildTypes \{/m, `    ${LOCALES}\n    buildTypes {`)
  if (kts.includes(`${RELEASE_MARK}:`)) return kts
  const release = kts.match(/getByName\("release"\) \{\n/)
  const buildTypes = kts.match(/^    buildTypes \{/m)
  if (!release || !buildTypes) throw new Error('app/build.gradle.kts 缺少 buildTypes / release')
  const at = release.index + release[0].length
  const next = `${kts.slice(0, at)}            ${RELEASE_SETTINGS}\n${kts.slice(at)}`
  return next.replace(/^    buildTypes \{/m, `    ${PACKAGING}\n    buildTypes {`)
}

function main() {
  const root = process.argv[2] ?? 'src-tauri/gen/android'
  const manifestPath = join(root, 'app/src/main/AndroidManifest.xml')
  const pathsPath = join(root, 'app/src/main/res/xml/file_paths.xml')
  const gradlePath = join(root, 'app/build.gradle.kts')
  const propertiesPath = join(root, 'gradle.properties')
  const proguardPath = join(root, 'app/proguard-rules.pro')
  const manifest = readFileSync(manifestPath, 'utf8')
  const paths = readFileSync(pathsPath, 'utf8')
  const gradle = readFileSync(gradlePath, 'utf8')
  const webviewDebug = process.env.LIGHTREAD_ANDROID_WEBVIEW_DEBUG === '1'
  const nextManifest = patchWebviewDebug(patchManifest(manifest), webviewDebug)
  const nextPaths = patchFilePaths(paths)
  const nextGradle = patchAppGradle(gradle)
  if (nextManifest !== manifest) writeFileSync(manifestPath, nextManifest)
  if (nextPaths !== paths) writeFileSync(pathsPath, nextPaths)
  if (nextGradle !== gradle) writeFileSync(gradlePath, nextGradle)
  if (!readFileSync(proguardPath, 'utf8').includes('# lightread-release')) appendFileSync(proguardPath, `\n${PROGUARD_RULES}`)
  const properties = readFileSync(propertiesPath, 'utf8')
  if (!properties.includes('android.enableResourceOptimizations=')) writeFileSync(propertiesPath, `${properties.trimEnd()}\nandroid.enableResourceOptimizations=false\n`)
  console.log(`Android 工程已就绪: 清单${nextManifest !== manifest ? '已补上' : '无需改动'}, 缓存共享路径${nextPaths !== paths ? '已补上' : '已存在'}, 正式构建${nextGradle !== gradle ? '已补上' : '已配置'}${webviewDebug ? ', 验收包 (WebView 可远程调试, 不能发布)' : ''}`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) main()
