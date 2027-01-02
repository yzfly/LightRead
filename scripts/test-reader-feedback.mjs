// 读者反馈过的问题, 每条一组回归用例; 桌面与 App 发版 workflow 都跑, 不过不发版。
// 新的读者反馈修好后在这里加一组, 写清楚反馈日期和现象。
//   npm run test:reader-feedback
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

// 前端源码里的相对导入不写 .ts (由 Vite 补), 直接在 node 里跑时补上
registerHooks({
  resolve(specifier, context, nextResolve) {
    // Vite 的 `?url` 资源导入 (字体等): 换成导出该路径字符串的模块
    if (specifier.endsWith('?url')) {
      return { shortCircuit: true, url: `data:text/javascript,export default ${encodeURIComponent(JSON.stringify(specifier.slice(0, -4)))}` }
    }
    if (specifier.startsWith('.') && context.parentURL?.includes('/src/') && !/\.[cm]?[jt]s$/.test(specifier)) {
      const url = new URL(`${specifier}.ts`, context.parentURL)
      if (existsSync(fileURLToPath(url))) return { shortCircuit: true, url: url.href }
      const index = new URL(`${specifier}/index.ts`, context.parentURL)
      if (existsSync(fileURLToPath(index))) return { shortCircuit: true, url: index.href }
    }
    return nextResolve(specifier, context)
  },
})

const { textBookTitle } = await import('../src/services/textToEpub.ts')
const { ACCEPT_APP, APP_BOOK_MIME_TYPES } = await import('../src/services/plainText.ts')
const { SUPPORTED_EXTS } = await import('../src/services/format.ts')
const { detectFormat } = await import('../src/services/format.ts')
const { draftHasTag, parseTagDraft, toggleTagInDraft } = await import('../src/services/tagDraft.ts')
const { EXTRA_OPEN_MIME_TYPES, patchManifest } = await import('./patch-android-project.mjs')

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

// 2026-12-29 feedback 4b4c00c4. Android could stop advancing queued speech after screen lock.
test('Android background ticks check the audio clock only during playback', async () => {
  const { reportListenState, resetListenKeepAliveForTest } = await import('../src/mobile/services/listenKeepAlive.ts')
  let checks = 0
  const check = () => { checks++ }
  globalThis.LightReadListen = { setState() {} }
  try {
    reportListenState('playing', 'Island', 'One', check)
    globalThis.__lightreadListenPump()
    globalThis.__lightreadListenPump()
    assert.equal(checks, 2)
    for (const state of ['pausedCaching', 'caching', 'paused', 'stopped']) {
      reportListenState(state, 'Island', 'One', check)
      globalThis.__lightreadListenPump()
    }
    assert.equal(checks, 2)
    assert.match(read('src/mobile/views/ReaderView.vue'), /useListenKeepAlive\([\s\S]*?listenPlayer\.recoverBackgroundAudio\(\)/)
  } finally {
    delete globalThis.LightReadListen
    delete globalThis.__lightreadListenPump
    resetListenKeepAliveForTest()
  }
})

// 2026-12-29 feedback 4ab407be. Android Back replayed old tabs and reopened readers.
test('Android Back leaves a main tab once, preserving nested Back handlers', async () => {
  const { effectScope, ref, nextTick } = await import('vue')
  const { useAndroidMainBack } = await import('../src/mobile/composables/useAndroidMainBack.ts')
  const scope = effectScope()
  const enabled = ref(true)
  let modal = false, nested = true, exits = 0, removed = 0, back
  const saved = { window: globalThis.window, document: globalThis.document }
  try {
    globalThis.window = {
      LightReadLifecycle: { moveTaskToBack: () => exits++ },
      __TAURI_INTERNALS__: {
        transformCallback: () => 1,
        async invoke(command, { event, handler }) {
          assert.equal(event, 'back-button')
          if (command.endsWith('register_listener') && handler) back = handler.onmessage
          else removed++
        },
      },
    }
    globalThis.document = { querySelector: () => modal }
    scope.run(() => useAndroidMainBack(() => enabled.value, () => {
      if (!nested) return false
      nested = false
      return true
    }))
    await nextTick()
    modal = true
    back({ canGoBack: true })
    assert.ok(nested)
    modal = false
    back({ canGoBack: true })
    assert.ok(!nested)
    assert.equal(exits, 0)
    back({ canGoBack: true })
    assert.equal(exits, 1)
    enabled.value = false
    await nextTick()
    back({ canGoBack: true })
    assert.equal(exits, 1)
    enabled.value = true
    await nextTick()
    back({ canGoBack: false })
    assert.equal(exits, 2)
    scope.stop()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(removed, 2)
    for (const view of ['Library', 'AiHelp', 'Catalog', 'Stats', 'Settings']) {
      assert.match(read(`src/mobile/views/${view}View.vue`), /useAndroidMainBack\(/)
    }
    assert.match(read('src-tauri/android/MainActivity.kt'), /moveTaskToBack\(true\)/)
  } finally {
    scope.stop()
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete globalThis[key]
      else globalThis[key] = value
    }
  }
})

// 2026-12-29 feedback 4e670b14: saved prompts had only the chapter title.
test('reader saved prompts use fresh chapter material without replaying chat history', async () => {
  for (const path of ['src/views/ReaderView.vue', 'src/mobile/views/ReaderView.vue']) {
    assert.ok(read(path).includes('readPromptChapter('), path)
  }
  const { chapterPrompt } = await import('../src/services/promptChapter.ts')
  const system = 'Synthetic book by A, section B'
  const prompt = 'Describe this chapter'
  const build = (text, notes, budget) => chapterPrompt(system, prompt, { text, notes }, 'en', budget).messages
  const first = build('BODY_A', ['NOTE_A'])
  assert.equal(first[0].content, system)
  assert.match(first.at(-1).content, /BODY_A/)
  assert.match(first.at(-1).content, /NOTE_A/)
  assert.ok(first.at(-1).content.endsWith(prompt))
  assert.doesNotMatch(JSON.stringify(build('BODY_B', [])), /BODY_A|NOTE_A/)
  assert.deepEqual(build('', []), [{ role: 'system', content: system }, { role: 'user', content: prompt }])
  for (const budget of [1200, 32000]) {
    const long = build('BODY' + '"\n'.repeat(50000), ['NOTE' + 'x'.repeat(40000)], budget)
    assert.ok(JSON.stringify(long).length <= budget)
    assert.match(long.at(-1).content, /BODY/)
    assert.match(long.at(-1).content, /NOTE/)
    assert.ok(long.at(-1).content.endsWith(prompt))
  }
})

// 2026-12-21 TestFlight / App Review：iOS 27 启动时因未采用 UIScene 被 UIKit 终止。
test('iOS 启用 Tao 的场景生命周期，让系统能创建首个窗口', () => {
  const plist = read('src-tauri/Info.ios.plist').replace(/<!--[\s\S]*?-->/g, '')
  assert.match(plist, /<key>UIApplicationSceneManifest<\/key>\s*<dict>\s*<key>UIApplicationSupportsMultipleScenes<\/key>\s*<true\s*\/>/)
})

// 2026-12-24 TestFlight：2.17.0 起的发布构建在 iOS 上启动即闪退，调试构建正常。Tao 交给 UIKit 的场景配置
// 返回前就被释放了 (tauri-apps/tao#1245)。Tauri 升到自带修复的 Tao 之前，构建必须用仓库里打了补丁的这份。
test('iOS 场景配置交给 UIKit 时仍然有效', () => {
  const view = read('src-tauri/vendor/tao/src/platform_impl/ios/view.rs')
  assert.match(view, /Retained::autorelease_ptr\(config\)/)
  assert.doesNotMatch(view, /Retained::as_ptr\(&config\)/)
  assert.match(read('src-tauri/Cargo.toml'), /\[patch\.crates-io\][\s\S]*?^tao = \{ path = "vendor\/tao" \}/m)
  const tao = /\[\[package\]\]\nname = "tao"\n[\s\S]*?\n\n/.exec(read('src-tauri/Cargo.lock'))[0]
  assert.doesNotMatch(tao, /^source = /m)
})

// 2026-11-23 Android: 很多 MD 文件在书架上不显示文件名, 只显示正文第一个标题 (「概述」「Day 1」…)
test('Markdown 书名取文件名, 不取正文第一个标题', () => {
  assert.equal(textBookTitle('读书笔记.md', 'md'), '读书笔记')
  assert.equal(textBookTitle('notes/2026 计划.markdown', 'md'), '2026 计划')
  assert.equal(textBookTitle('C:\\docs\\周报.md', 'md'), '周报')
  // 其他文本格式保持原样: 小说取文件名, 源码保留扩展名, HTML 用 <title>
  assert.equal(textBookTitle('三体.txt', 'txt'), '三体')
  assert.equal(textBookTitle('package.json', 'txt'), 'package.json')
  assert.equal(textBookTitle('page.html', 'html', '  网页标题 '), '网页标题')
  assert.equal(textBookTitle('page.html', 'html', ''), 'page')
  // 实际导入走 convertToEpub: Markdown 分支不能再用第一章标题覆盖书名
  const src = read('src/services/textToEpub.ts')
  const mdBranch = src.slice(src.indexOf("} else if (format === 'md') {"), src.indexOf('} else {', src.indexOf("} else if (format === 'md') {")))
  assert.doesNotMatch(mdBranch, /title\s*=/, 'Markdown 分支又在改书名')
})

// 2026-12-23 反馈中把 EPUB 写成 ePUP 的文件无法导入。
test('ePUP 扩展名按 EPUB 导入，并出现在桌面与 App 文件筛选器', () => {
  assert.equal(detectFormat('我的书.ePUP'), 'epub')
  assert.ok(SUPPORTED_EXTS.includes('epup'))
  assert.match(read('src-tauri/src/lib.rs'), /"epub", "epup",/)
})

// 2026-12-23 反馈要求可调段落间距，桌面与 App 使用同一持久化字段和 CSS。
test('段落间距在桌面与 App 排版面板可调，并写入阅读 CSS', () => {
  for (const path of ['src/components/TypographyPanel.vue', 'src/mobile/components/TypographyPanel.vue']) {
    assert.match(read(path), /reader\.paragraphSpacing/)
  }
  for (const path of ['src/services/readerTheme.ts', 'src/mobile/services/readerTheme.ts']) {
    assert.match(read(path), /prefs\.paragraphSpacing/)
  }
  assert.match(read('src/services/sync/settingsSync.ts'), /paragraphSpacing: SYNC/)
})

// 2026-12-23 自定义 API「测试通过」但助手 / 点睛实际请求失败时，常见原因是把完整端点再次拼成 /chat/completions。
test('自定义 AI 接受 /v1 基址和完整 chat/completions 地址，助手与点睛共用规范化地址', () => {
  const ai = read('src/services/ai.ts')
  const shared = read('src/services/aiRequest.ts')
  assert.match(shared, /export function chatCompletionsUrl\(/)
  assert.match(shared, /chatCompletionsUrl\(service\.baseUrl\)/)
  // 助手、点睛和翻译都只经这一处发请求, 不自己拼地址
  for (const source of [ai, read('src/services/dianjing/client.ts'), read('src/services/translate.ts'), read('src/services/bookTranslateApi.ts')]) {
    assert.match(source, /requestChat\(|chatStream\(/)
    assert.doesNotMatch(source, /['"`]\/?chat\/completions/)
  }
})

// 2026-12-23 Android PDF 菜单入口不能只依赖双击呼出沉浸式顶栏。
test('手机 PDF 顶栏收起后仍有明确的菜单浮动入口', () => {
  const view = read('src/mobile/views/PaperReaderView.vue')
  assert.match(view, /class="phone-menu-fab"/)
  assert.match(view, /@click="showPhoneMenu"/)
})

// 2026-11-23 Android: azw / azw3 选不上, 改名成 .epub 才能导入
test('App 文件选择框带上电子书 MIME 与 octet-stream, azw / azw3 不再是灰的', () => {
  const accept = ACCEPT_APP.split(',')
  // Android 选择器只认 MIME (扩展名查不到 MIME 就被丢掉); 文件管理器把 azw / azw3 报成这几种
  for (const type of ['application/octet-stream', 'application/vnd.amazon.ebook', 'application/vnd.amazon.mobi8-ebook', 'application/x-mobipocket-ebook']) {
    assert.ok(accept.includes(type), type)
  }
  for (const type of APP_BOOK_MIME_TYPES) assert.ok(accept.includes(type), type)
  for (const ext of SUPPORTED_EXTS) assert.ok(accept.includes(`.${ext}`), ext)
  const view = read('src/mobile/views/LibraryView.vue')
  assert.match(view, /type="file" multiple :accept="ACCEPT_APP"/, 'App 藏书页的选文件框必须用 ACCEPT_APP')
})

// 2026-11-23 Android: 不能用轻阅直接打开书籍文件, 只能先添加再打开
const TEMPLATE_MANIFEST = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <uses-permission android:name="android.permission.INTERNET" />
    <application android:label="@string/app_name">
        <activity
            android:launchMode="singleTask"
            android:name=".MainActivity"
            android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
            <!-- tauri-file-associations. AUTO-GENERATED. DO NOT REMOVE. -->
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="application/epub+zip" />
            </intent-filter>
        </activity>
        <provider
          android:name="androidx.core.content.FileProvider"
          android:authorities="\${applicationId}.fileprovider"
          android:exported="false"
          android:grantUriPermissions="true" />
    </application>
</manifest>
`

test('Android 清单: 「打开方式」补上 azw3 等常见的非标准 MIME, 且只加一次', () => {
  const once = patchManifest(TEMPLATE_MANIFEST)
  assert.equal(patchManifest(once), once, '补丁要幂等')
  const activity = once.slice(once.indexOf('android:name=".MainActivity"'), once.indexOf('</activity>'))
  for (const action of ['VIEW', 'SEND', 'SEND_MULTIPLE']) assert.ok(activity.includes(`android.intent.action.${action}"`), action)
  for (const type of ['application/octet-stream', 'application/vnd.amazon.mobi8-ebook', 'text/x-markdown']) {
    assert.ok(EXTRA_OPEN_MIME_TYPES.includes(type), type)
    assert.ok(activity.includes(`android:mimeType="${type}"`), type)
  }
})

test('Android: 系统交来的 content:// 文件拷进收件箱后由网页导入并打开', () => {
  // tao 交给 Rust 的是 content:// 地址, lib.rs 转不成文件路径会直接丢掉; 必须由 MainActivity 拷副本
  const kt = read('src-tauri/android/MainActivity.kt')
  assert.match(kt, /override fun onNewIntent\(intent: Intent\)[\s\S]*?receiveOpenIntent\(intent\)/, '应用已在运行时也要接住新文件')
  assert.match(kt, /override fun onCreate[\s\S]*?receiveOpenIntent\(intent\)/, '冷启动时要接住文件')
  assert.match(kt, /File\(cacheDir, "open-inbox"\)/)
  assert.match(kt, /addJavascriptInterface\(OpenBridge\(\), "LightReadOpen"\)/)
  for (const action of ['ACTION_VIEW', 'ACTION_SEND', 'ACTION_SEND_MULTIPLE']) assert.ok(kt.includes(`Intent.${action} ->`), action)
  const web = read('src/services/externalOpen.ts')
  assert.match(web, /window\.LightReadOpen\?\.take\(\)/)
  assert.match(web, /window\.__lightreadOpenFiles = /)
  // read_open_file 只放行 cache/open-inbox/ 的直接子文件, 规则由 cargo test android_open_inbox 覆盖
  const rs = read('src-tauri/src/lib.rs')
  assert.match(rs, /fn android_open_inbox_only_accepts_direct_children_without_parent_dirs/)
  assert.match(read('src/mobile/App.vue'), /startExternalOpen\(router\)/, 'App 启动时要接系统交来的文件')
})

// 2026-11-23: 给选中的书设置标签时, 希望能点选已有标签
test('批量设置标签: 点选已有标签与手输结果一致', () => {
  assert.deepEqual(parseTagDraft('科幻，待读、 科幻 ,,'), ['科幻', '待读'])
  assert.equal(toggleTagInDraft('', '科幻'), '科幻')
  assert.equal(toggleTagInDraft('科幻', '待读'), '科幻，待读')
  assert.equal(toggleTagInDraft('科幻，待读', '科幻'), '待读')
  assert.equal(toggleTagInDraft('自己输的, 科幻', '历史'), '自己输的，科幻，历史')
  assert.ok(draftHasTag('科幻, 待读', '待读'))
  assert.ok(!draftHasTag('科幻待读', '待读'))
  for (const view of ['src/views/LibraryView.vue', 'src/mobile/views/LibraryView.vue']) {
    const src = read(view)
    const modal = src.slice(src.indexOf("t('library.tagModalTitle'"), src.indexOf("t('library.clearTags')"))
    assert.match(modal, /v-for="tag in allTags"[\s\S]*?toggleTagInDraft\(tagDraft, tag\)/, `${view}: 标签弹窗要列出已有标签供点选`)
    assert.match(src, /const tags = parseTagDraft\(tagDraft\.value\)/, `${view}: 提交时按同一规则拆分`)
  }
})

// 2026-11-25 Windows (issue #25): 听书时耳机线控键能暂停, 再按一次不能继续。
// 听书用 Web Audio 出声, Chromium / WebView2 看不到媒体元素在播, 系统媒体键每次都发 'pause'
test('耳机 / 媒体键: 暂停后再按「暂停」等于继续, 「播放」不打断正在读的', async () => {
  const { mediaKeyCommand } = await import('../src/services/listenMediaKeys.ts')
  assert.equal(mediaKeyCommand('pause', 'playing'), 'pause')
  assert.equal(mediaKeyCommand('pause', 'paused'), 'resume')
  assert.equal(mediaKeyCommand('pause', 'stopped'), 'none')
  assert.equal(mediaKeyCommand('play', 'paused'), 'resume')
  assert.equal(mediaKeyCommand('play', 'stopped'), 'start')
  assert.equal(mediaKeyCommand('play', 'playing'), 'none')
  for (const view of ['src/views/ReaderView.vue', 'src/mobile/views/ReaderView.vue']) {
    const src = read(view)
    const setup = src.slice(src.indexOf('function setupMediaSession()'), src.indexOf('function updateMediaSession()'))
    for (const action of ['play', 'pause']) {
      assert.match(setup, new RegExp(`on\\('${action}', \\(\\) => runMediaKey\\('${action}'\\)\\)`), `${view}: '${action}' 要按当前状态决定做什么`)
    }
  }
})

// 2026-11-26 Windows v2.11.2 (issue #25 复现): 上面的改法没生效。WebView2 只在 AudioContext 出声时挂系统媒体会话,
// 暂停时会话消失, 第二下媒体键根本到不了页面。会话改由原生层按窗口持有, 暂停时保留为「已暂停」
test('Windows 媒体键: 系统媒体会话在原生层, 暂停后仍在', () => {
  const conf = JSON.parse(read('src-tauri/tauri.windows.conf.json'))
  const args = conf.app.windows[0].additionalBrowserArgs ?? ''
  assert.match(args, /--disable-features=[^ ]*HardwareMediaKeyHandling/, 'WebView2 自己的媒体会话要关掉, 免得系统里有两个')
  for (const keep of ['msWebOOUI', 'msPdfOOUI', 'msSmartScreenProtection']) assert.ok(args.includes(keep), `保留 wry 默认关掉的 ${keep}`)
  assert.match(read('src-tauri/src/lib.rs'), /media_controls::media_controls_update/, '原生命令要注册')
  const native = read('src-tauri/src/media_controls.rs')
  assert.match(native, /MediaPlaybackStatus::Paused/, '暂停时会话保留为已暂停')
  const src = read('src/views/ReaderView.vue')
  const setup = src.slice(src.indexOf('function setupMediaSession()'), src.indexOf('function updateMediaSession()'))
  assert.match(setup, /onMediaControlsButton\(onMediaButton\)/, '阅读页要接原生按键')
  const update = src.slice(src.indexOf('function updateMediaSession()'), src.indexOf('function clearMediaSession()'))
  assert.match(update, /syncMediaControls\(\{ state: ttsState\.value/, '播放 / 暂停状态要上报原生层')
})

// 同上 (issue #25) Android: 安卓 WebView 没有 navigator.mediaSession, 耳机线控键从来不起作用。
// 由听书前台服务的 MediaSession 收媒体键, 经 window.__lightreadMediaKey 交给阅读页
test('Android 耳机线控: 原生媒体会话把播放 / 暂停 / 上下段交给阅读页', async () => {
  const { setListenMediaKeyHandler } = await import('../src/mobile/services/listenKeepAlive.ts')
  const got = []
  setListenMediaKeyHandler(key => got.push(key))
  for (const key of ['pause', 'play', 'next', 'prev', 'stop']) globalThis.__lightreadMediaKey(key)
  assert.deepEqual(got, ['pause', 'play', 'next', 'prev', 'stop'])
  setListenMediaKeyHandler(null)
  assert.equal(globalThis.__lightreadMediaKey, undefined, '离开阅读页后不再接媒体键')

  const kt = read('src-tauri/android/MainActivity.kt')
  const service = kt.slice(kt.indexOf('class ListenService'))
  assert.match(service, /MediaSession\(this, /, '听书服务要有媒体会话')
  for (const [cb, key] of [['onPlay', 'play'], ['onPause', 'pause'], ['onStop', 'stop'], ['onSkipToNext', 'next'], ['onSkipToPrevious', 'prev']]) {
    assert.match(service, new RegExp(`override fun ${cb}\\(\\) \\{ onMediaKey\\?\\.invoke\\("${key}"\\) \\}`), cb)
  }
  // 线控单击按播放状态切换: 状态要跟着网页上报的 playing / paused 走, 并声明可切换
  assert.match(service, /ACTION_PLAY_PAUSE/)
  assert.match(service, /fun refresh\(\)[\s\S]*?updateSession\(\)/, '每次状态变化都要更新媒体会话')
  assert.match(kt, /ListenService\.onMediaKey = mediaKeyHandler/)
  assert.match(kt, /evaluateJavascript\("window\.__lightreadMediaKey\?\.\('\$key'\)"/)

  const view = read('src/mobile/views/ReaderView.vue')
  const setup = view.slice(view.indexOf('function setupMediaSession()'), view.indexOf('function updateMediaSession()'))
  assert.match(setup, /setListenMediaKeyHandler\(key => \{[\s\S]*?runMediaKey\(key\)/, '播放 / 暂停也按当前状态决定 (与桌面同一规则)')
  const clear = view.slice(view.indexOf('function clearMediaSession()'))
  assert.match(clear.slice(0, 200), /setListenMediaKeyHandler\(null\)/)
})

// 2026-11-15 Windows / 2026-11-23 iOS (issue #24): 选了楷体正文不变 —— 书里 body / p 自带的
// font-family 盖过了只写在 html 上的阅读字体 (多见于中文 EPUB)
test('阅读字体盖过书自带的字体, 代码类元素保留等宽', async () => {
  const prefs = { theme: 'light', fontSize: 18, fontFamily: '', lineHeight: 1.8, letterSpacing: 0, justify: true }
  const override = /body, body :not\(pre\):not\(code\):not\(kbd\):not\(samp\):not\(tt\) \{ font-family: inherit !important; \}/
  for (const path of ['../src/services/readerTheme.ts', '../src/mobile/services/readerTheme.ts']) {
    const { FONT_FAMILIES, getReaderCSS } = await import(path)
    assert.doesNotMatch(getReaderCSS(prefs, false), override, `${path}: 默认字体时用书自己的字体`)
    for (const { value } of FONT_FAMILIES.filter(f => f.value)) {
      const css = getReaderCSS({ ...prefs, fontFamily: value }, false)
      assert.ok(css.includes(`font-family: ${value} !important;`), `${path}: html 上要写选中的字体`)
      assert.match(css, override, `${path}: 选了 ${value} 时正文要继承它`)
    }
  }
})

// 2026-12-26，#52：EPUB 给段落和行内文字写死黑色，夜间看不清。
for (const path of ['../src/services/readerTheme.ts', '../src/mobile/services/readerTheme.ts']) {
  test(`夜间覆盖书内字色并保留链接色，浅色保留原书配色 (${path})`, async () => {
    const { getReaderCSS, READER_THEMES } = await import(path)
    const css = (theme, dark) => getReaderCSS({ theme, fontSize: 18, lineHeight: 1.8 }, dark)
    const override = /body :not\(a:any-link\)\s*\{\s*color: inherit !important;/
    for (const night of [css('dark', false), css('auto', true)]) {
      assert.match(night, override)
      assert.ok(night.includes(`a:any-link { color: ${READER_THEMES.dark.link} !important;`))
    }
    for (const theme of ['light', 'sepia', 'green']) assert.doesNotMatch(css(theme, true), override)
    assert.doesNotMatch(css('auto', false), override)
  })
}

test('墨水屏也整页覆盖书内字色；夜间给透明底黑线稿反色，浅色不反 (桌面 + App)', async () => {
  for (const path of ['../src/services/readerTheme.ts', '../src/mobile/services/readerTheme.ts']) {
    const { getReaderCSS } = await import(path)
    const css = (theme, style) => getReaderCSS({ theme, fontSize: 18, lineHeight: 1.8 }, false, style)
    assert.match(css('light', { eink: true }), /body :not\(a:any-link\)\s*\{\s*color: inherit !important;/, path)
    assert.match(css('dark'), /\[data-lr-lineart\] \{ filter: invert/, path)
    assert.doesNotMatch(css('light'), /data-lr-lineart/, path)
  }
})

test('书自带配色的兜底：对比度、半透明叠色、线稿识别', async () => {
  const { parseColor, blend, contrast, isDarkLineArt, MIN_BOOK_CONTRAST } = await import('../src/services/bookContrast.ts')
  const c = (a, b) => contrast(parseColor(a), parseColor(b))
  assert.equal(Math.round(c('#000', '#fff')), 21)
  assert.ok(c('rgb(0, 0, 0)', '#17181a') < MIN_BOOK_CONTRAST, '夜间黑字算看不清')
  assert.ok(c('#fff', '#faf3e7') < MIN_BOOK_CONTRAST, '米色底白字算看不清')
  assert.ok(c('#999', '#fff') > MIN_BOOK_CONTRAST, '书里的浅灰注释不动')
  assert.deepEqual(blend(parseColor('rgba(0, 0, 0, 0.5)'), parseColor('#fff')), { r: 127.5, g: 127.5, b: 127.5, a: 1 })
  assert.equal(parseColor('color(srgb 1 0 0)'), null)
  const image = (...groups) => groups.flatMap(([n, px]) => Array.from({ length: n }, () => px).flat())
  const clear = [0, 0, 0, 0]
  assert.equal(isDarkLineArt(image([80, clear], [20, [10, 10, 10, 255]])), true, '透明底黑线稿')
  assert.equal(isDarkLineArt(image([80, [255, 255, 255, 255]], [20, [10, 10, 10, 255]])), false, '自带白底的图')
  assert.equal(isDarkLineArt(image([50, clear], [50, [200, 40, 40, 255]])), false, '彩色图')
  assert.equal(isDarkLineArt(image([100, clear])), false, '全透明')
})

// 2026-11-26, #26: Windows 宽窗口里滚动阅读，调整边距后正文一直是 720px 宽。
test('滚动阅读按居中阅读区宽度计算边距，宽屏和窄屏的正文都会随滑块收窄', async () => {
  const { scrolledPageGeometry } = await import('../src/services/portraitLayout.ts')
  for (const [viewport, maxWidth] of [[1440, 720], [400, 1200]]) {
    const width = Math.min(viewport, maxWidth)
    for (const percent of [2, 6, 16]) {
      const { gap, columnWidth } = scrolledPageGeometry(viewport, maxWidth, percent / 100)
      assert.ok(Math.abs(gap - width * percent / 100) < 0.001)
      assert.equal(columnWidth, width - 2 * gap)
    }
  }
})

// 2026-11-27, #27: 日文 EPUB 默认保留竖排，横排选择随阅读设置同步。
test('默认跟随原书，选择横排后同步书写方向', async () => {
  const { settingsDefaults } = await import('../src/stores/settings.ts')
  const { readSyncedSettings } = await import('../src/services/sync/settingsSync.ts')
  const settings = settingsDefaults()
  assert.equal(settings.reader.writingMode, 'original')
  settings.reader.writingMode = 'horizontal'
  assert.equal(readSyncedSettings(settings)['reader.writingMode'], 'horizontal')
})

// 2026-12-01 issue #31: 多端同步把所有书都下载到每台设备, 手机空间被占满; 读者希望点开哪本再下载哪本
test('同步默认「打开时下载」: 新设备只拿到书目和封面, 点开一本只下载这一本', async () => {
  const { runSync, downloadCloudBook, sha256Hex } = await import('../src/services/sync/engine.ts')
  const { createMemorySyncStore } = await import('../src/services/sync/baseline.ts')
  const { settingsDefaults } = await import('../src/stores/settings.ts')
  const { createFakeDav, createFakeStorage, enc, tr } = await import('./sync-test-fakes.mjs')
  assert.equal(settingsDefaults().webdavFileDownload, 'onOpen')

  const dav = createFakeDav()
  const device = async name => {
    const storage = createFakeStorage()
    await storage.init()
    return { storage, store: createMemorySyncStore(`dev-${name}`) }
  }
  let now = 1_700_000_000_000
  const sync = (dev, fileDownload) => runSync({
    storage: dev.storage, remote: dav.remote(), store: dev.store, syncFiles: true, fileDownload,
    now: () => (now += 1000), t: tr,
  })
  const phone = await device('phone')
  const desktop = await device('desktop')
  const files = ['红楼梦', '西游记', '水浒传'].map(title => ({ title, bytes: enc(`%EPUB ${title}`.repeat(50)) }))
  for (const f of files) {
    await desktop.storage.addBook({ title: f.title, author: '', format: 'epub', fileName: `${f.title}.epub`, tags: [], addedAt: now },
      new Blob([f.bytes]))
  }
  await sync(desktop, 'all')
  const gets = () => dav.log.filter(l => l.startsWith('GET ') && /\/files\/[0-9a-f]{64}$/.test(l)).length
  const before = gets()
  await sync(phone, settingsDefaults().webdavFileDownload)
  const shelf = await phone.storage.listBooks()
  assert.equal(shelf.length, 3, '书架上三本都在')
  assert.equal(gets(), before, '同步时一本都不下载')

  const open = shelf.find(b => b.title === '西游记')
  await downloadCloudBook(phone.storage, dav.remote(), open.id, { t: tr })
  assert.equal(gets(), before + 1, '只下载点开的这一本')
  assert.equal((await phone.storage.getBook(open.id)).cloudHash, undefined)
  assert.equal(await sha256Hex(new Uint8Array(await (await phone.storage.getBookFile(open.id)).arrayBuffer())),
    await sha256Hex(files[1].bytes))
  assert.equal((await phone.storage.listBooks()).filter(b => b.cloudHash).length, 2)
})

// 2026-11-29 Android (issue #30): 想用手机里的字体文件。App 的「导入字体」走插件对话框, 在 Android 上
// 拿到的是 content:// 地址: 名字取不出来 (没有扩展名), 按扩展名过滤会把字体变灰, 选了也读不到。
test('App 导入本机字体: 用网页选择框, 名字取自选中的文件, 不是字体的文件拒收', async () => {
  const { FONT_ACCEPT, fontNameFromFile, sniffFontFormat, storedFontFileName, withImportedFont, isImportedFont } = await import('../src/mobile/services/fontImportCore.ts')
  const accept = FONT_ACCEPT.split(',')
  // Android 选择器按 MIME 过滤: 文件管理器把字体报成 octet-stream / font/* / x-font-*
  for (const type of ['.ttf', '.otf', '.woff', '.woff2', '.ttc', 'font/*', 'application/octet-stream', 'application/x-font-ttf', 'application/vnd.ms-opentype']) assert.ok(accept.includes(type), type)
  const fonts = read('src/mobile/services/fonts.ts')
  assert.doesNotMatch(fonts, /plugin-dialog/, 'App 选字体不能再走插件对话框')
  assert.match(fonts, /input\.type = 'file'/)
  // 名字来自 File.name (选择框给的显示名), 不是 content:// 地址
  assert.equal(fontNameFromFile('霞鹜文楷 Bold.ttf'), '霞鹜文楷 Bold')
  assert.equal(fontNameFromFile('Source Han Serif.TTC'), 'Source Han Serif')
  assert.equal(fontNameFromFile('/storage/emulated/0/Download/思源宋体.otf'), '思源宋体')
  // 按文件头认格式: 扩展名不可信, 文本 / 图片 / 压缩包都拒收
  const bytes = path => new Uint8Array(readFileSync(new URL(`../${path}`, import.meta.url)))
  assert.equal(sniffFontFormat(bytes('src/assets/fonts/smiley-sans.woff2')), 'woff2')
  const head = (...b) => Uint8Array.from([...b, ...new Array(16).fill(0)])
  assert.equal(sniffFontFormat(head(0, 1, 0, 0)), 'ttf')
  assert.equal(sniffFontFormat(head(0x4f, 0x54, 0x54, 0x4f)), 'otf')
  assert.equal(sniffFontFormat(head(0x74, 0x74, 0x63, 0x66)), 'ttc')
  assert.equal(sniffFontFormat(head(0x77, 0x4f, 0x46, 0x46)), 'woff')
  assert.equal(sniffFontFormat(new TextEncoder().encode('这不是字体文件, 只是一段文字。')), null)
  assert.equal(sniffFontFormat(head(0x89, 0x50, 0x4e, 0x47)), null)
  assert.equal(sniffFontFormat(head(0x50, 0x4b, 3, 4)), null)
  // 存成安全文件名; 同名再导入换成新文件, 不出现两个同名选项
  const stored = storedFontFileName('ab'.repeat(32), 'ttf')
  assert.match(stored, /^[a-zA-Z0-9._-]+$/)
  const old = { name: '霞鹜文楷', file: 'idb:user-1.ttf' }
  const { list, replaced } = withImportedFont([old, { name: '得意黑', file: 'idb:catalog-smiley-1.ttf' }], { name: '霞鹜文楷', file: 'idb:user-2.ttf' })
  assert.deepEqual(list.map(f => f.file), ['idb:catalog-smiley-1.ttf', 'idb:user-2.ttf'])
  assert.equal(replaced, old)
  // 「本机字体」分组只列导入的, 目录下载的不算
  assert.equal(isImportedFont({ file: '/data/fonts/catalog-wenkai-v1.530.ttf' }), false)
  assert.equal(isImportedFont({ file: '/data/fonts/user-0123.ttf' }), true)
  // 入口: 排版面板的「导入字体…」不再只给桌面, 「更多字体」里有本机字体分组
  assert.match(read('src/mobile/components/TypographyPanel.vue'), /importLocalFont/)
  assert.match(read('src/mobile/components/FontCatalog.vue'), /importLocalFont/)
})

// 2026-11-29 Android (issue #30): 日文竖排小说切成横排后, 翻页方向要跟着横排走 (右边 / 左滑是下一页)。
test('竖排书切成横排: 左右轻点按正文方向翻页, 上下 / 单手 / 音量键按阅读顺序', async () => {
  const { turnDirection, zoneTurn } = await import('../src/services/readerTapZone.ts')
  const asHorizontal = { vertical: false, rtl: false, bookRtl: true }
  const vertical = { vertical: true, rtl: false, bookRtl: true }
  assert.equal(turnDirection(zoneTurn('next', false), asHorizontal), 'next', '横屏右侧轻点')
  assert.equal(turnDirection('right', asHorizontal), 'next', '方向键 →')
  assert.equal(turnDirection(zoneTurn('next', false), vertical), 'prev', '竖排原书仍是左边下一页')
  assert.equal(turnDirection(zoneTurn('next', true), vertical), 'next', '竖屏下方轻点')
  for (const view of ['src/views/ReaderView.vue', 'src/mobile/views/ReaderView.vue']) {
    assert.doesNotMatch(read(view), /goLeft\(\)|goRight\(\)/, `${view} 还按书的翻页方向决定左右`)
  }
})

// 2026-11-29 Android, 两台手机 (issue #30): 翻页模式的翻页动画明显卡顿。动画原来在主线程逐帧写 scrollLeft,
// 主线程上任何工作 (上一页的位置记录、存进度、垃圾回收) 都会让它掉帧; 翻完那一帧还要先算可见范围和位置。
// 现在由合成线程滑动, 结束时写一次滚动位置, 等这一帧画出来再做翻页后的工作。
// 浏览器里的行为 (三种排版方向各往返 50 页、落点与直接写滚动位置一致) 由 scripts/e2e-page-turn.mjs 验证,
// 它在格式兼容语料 (npm run test:format-corpus, 发版关卡) 里跑。
test('翻页动画: 合成线程滑动, 滚动位置只写一次, 翻完的工作等这一帧画完', () => {
  const src = read('src/vendor/foliate/paginator.js')
  const scrollTo = src.slice(src.indexOf('async #scrollTo('), src.indexOf('async #scrollToPage('))
  assert.match(scrollTo, /this\.scrolled\s*\?\s*animate\([^)]*\)\s*:\s*this\.#slideTo\(offset\)/, '翻页模式的动画翻页要走 #slideTo')
  assert.match(scrollTo, /\.then\(\(\) => new Promise\(resolve => setTimeout\(resolve\)\)\)\.then\(/, '翻页后的工作要等最后一帧提交')
  const slide = scrollTo.slice(scrollTo.indexOf('#slideTo(target) {'))
  assert.match(slide, /el\.animate\(\[\{ transform: 'none' \}, \{ transform: to \}\]/, '滑动用变换动画')
  assert.doesNotMatch(slide.slice(0, slide.indexOf('#stopSlide(commit) {')), /requestAnimationFrame/, '滑动途中不在主线程逐帧写位置')
  assert.ok(existsSync(fileURLToPath(new URL('./e2e-page-turn.mjs', import.meta.url))))
  assert.match(read('scripts/format-corpus/run.mjs'), /checkPageTurns\(browser, base\)/, '翻页落点检查要在发版关卡里跑')
})

// 2026-12-07 Windows (issue #32): 安装时把位置改成 Program Files, 报「Error opening file for writing: lightread.exe」;
// 点忽略后显示安装完成, 实际只留下一条指向空文件夹、卸载不掉的安装记录。安装器只给当前用户安装、不申请管理员权限,
// 受保护的文件夹写不进去。现在复制文件和写注册表之前先试写, 写不进去就说明原因并中止。
// 真实安装器上的行为 (非管理员装进 Program Files: 有提示、无安装记录; 可写文件夹: 正常装完) 在 Windows 10 上手动验证过,
// 这里守住钩子仍然接在安装器上。
test('Windows 安装器: 选了写不进去的文件夹时先说明原因, 不留下坏的安装记录', () => {
  const conf = JSON.parse(read('src-tauri/tauri.conf.json'))
  const nsis = conf.bundle.windows.nsis
  assert.notEqual(nsis.installMode, 'perMachine', '改成需要管理员权限的安装方式前, 先确认应用内更新还能用')
  assert.ok(nsis.installerHooks, '安装器钩子没有接上')
  const hooks = read(`src-tauri/${nsis.installerHooks.replace(/^\.\//, '')}`)
  const pre = hooks.slice(hooks.indexOf('!macro NSIS_HOOK_PREINSTALL'), hooks.indexOf('!macroend'))
  assert.match(pre, /FileOpen \$0 "\$INSTDIR\\[^"]+" w\s+\$\{If\} \$\{Errors\}/, '安装前要先在安装文件夹里试写')
  assert.match(pre, /MessageBox [^\n]*\/SD IDOK\s+Abort/, '写不进去时提示并中止, 静默安装不能卡在弹窗上')
  for (const lang of ['2052', '1028']) assert.match(pre, new RegExp(`\\$LANGUAGE = ${lang}`), `缺少语言 ${lang} 的提示`)
  assert.match(pre, /Delete "\$INSTDIR\\[^"]+"/, '试写的文件要删掉')
})

test('Windows installer passes the executable path to the bundled shortcut script', () => {
  const hooks = read('src-tauri/windows/installer-hooks.nsh')
  const post = hooks.split('!macro NSIS_HOOK_POSTINSTALL')[1]?.split('!macroend')[0] ?? ''
  assert.match(post, /File .*refresh-icon\.ps1"/)
  assert.match(post, /ExecWait .* -File "\$PLUGINSDIR\\refresh-icon\.ps1" "\$INSTDIR\\lightread\.exe"/)
  assert.doesNotMatch(post, /-EncodedCommand/)
  const script = read('src-tauri/windows/refresh-icon.ps1')
  assert.match(script, /\$shortcut\.IconLocation = "\$exe,0"/)
  assert.match(script, /Is64BitProcess.*'Sysnative'/)
  assert.match(script, /ie4uinit\.exe[\s\S]*-show/)
})

// 2026-12-21 #43：只释放当前设备空间，不能把删书操作同步给其他设备。
test('仅删除本地文件：校验 WebDAV 副本，保留书目和批注，打开时恢复', async () => {
  const { runSync, downloadCloudBook, removeLocalBookFile } = await import('../src/services/sync/engine.ts')
  const { createMemorySyncStore } = await import('../src/services/sync/baseline.ts')
  const { createFakeDav, createFakeStorage, tr } = await import('./sync-test-fakes.mjs')
  const dav = createFakeDav()
  const remote = dav.remote()
  const device = name => ({ storage: createFakeStorage(), store: createMemorySyncStore(name), remote, syncFiles: true, fileDownload: 'all', t: tr })
  const phone = device('phone')
  const desktop = device('desktop')
  const db = phone.storage
  const id = await db.addBook({
    title: '书', format: 'epub', fileName: 'a.epub', author: '', tags: ['重读'], addedAt: 1,
    location: 'cfi', progress: 0.42, readingSeconds: 230, lastReadAt: 1000,
  }, new Blob(['complete']), new Blob(['cover']))
  const list = await db.createBooklist('待读')
  await db.addBooksToBooklist(list, [id])
  await db.addAnnotation({ bookId: id, text: '原文', note: '想法', cfi: 'cfi', color: 'yellow', createdAt: 123 })
  const remove = () => removeLocalBookFile(db, remote, id, { t: tr })
  await assert.rejects(remove, { code: 'missing' })
  await runSync(phone)
  await runSync(desktop)
  const [other] = await desktop.storage.listBooks()
  const path = [...dav.files.keys()].find(k => /\/files\/[a-f0-9]{64}$/.test(k))
  assert.ok(path)
  const intact = dav.files.get(path)
  dav.files.set(path, new Uint8Array([0]))
  await assert.rejects(remove, { code: 'mismatch' })
  dav.files.set(path, intact)
  await db.updateBook(id, { noSync: true })
  const before = dav.log.length
  await assert.rejects(remove)
  assert.equal(dav.log.length, before)
  await db.updateBook(id, { noSync: false })
  await assert.rejects(removeLocalBookFile(db, remote, id, { t: tr, canCommit: () => false }))
  const failed = { ...db, detachBookFile: async () => { throw new Error('disk busy') } }
  await assert.rejects(removeLocalBookFile(failed, remote, id, { t: tr }), /disk busy/)
  assert.equal(await (await db.getBookFile(id)).text(), 'complete')
  assert.equal((await db.getBook(id)).cloudHash, undefined)
  const cover = await db.getCoverUrl(id)
  const annotations = await db.listAnnotations(id)
  await remove()
  await assert.rejects(db.getBookFile(id))
  assert.equal((await db.getBook(id)).cloudHash, path.split('/').pop())
  await runSync(phone)
  await runSync(desktop)
  await assert.rejects(db.getBookFile(id))
  assert.equal(await (await desktop.storage.getBookFile(other.id)).text(), 'complete')
  assert.deepEqual(dav.files.get(path), intact)
  assert.equal(await db.getCoverUrl(id), cover)
  assert.deepEqual(await db.listBooklistBookIds(list), [id])
  assert.deepEqual(await db.listAnnotations(id), annotations)
  dav.authFail = true
  await assert.rejects(downloadCloudBook(db, remote, id, { t: tr }))
  assert.ok((await db.getBook(id)).cloudHash)
  dav.authFail = false
  await downloadCloudBook(db, remote, id, { t: tr })
  assert.equal(await (await db.getBookFile(id)).text(), 'complete')
  const book = await db.getBook(id)
  assert.equal(book.cloudHash, undefined)
  assert.equal(book.localFileRemoved, undefined)
  assert.deepEqual([book.location, book.progress, book.readingSeconds], ['cfi', 0.42, 230])
})

// 2026-12-21 #42：安卓点已有划线，没有 AI 解读入口。完整交互见 e2e-saved-highlight-ai.mjs。
test('已有划线可直接用保存的原文调用 AI', () => {
  const mobile = read('src/mobile/views/ReaderView.vue')
  assert.match(mobile, /<button[^>]*hlMenu\.anno\.text[^>]*@click="aiExplainSelection"/)
  assert.match(mobile, /function aiExplainSelection\(\)[^}]*hlMenu\.value\.anno\.text/)
  assert.match(read('src/views/ReaderView.vue'), /@click="aiExplainSelection\(activeAnnotation\.text\)"/)
  for (const dir of ['src/mobile/views', 'src/views']) {
    const pdf = read(`${dir}/PaperReaderView.vue`)
    assert.match(pdf, /@click="translateHighlight\(activeAnnotation\)"/)
    assert.match(pdf, /function translateHighlight\([^}]*annotation\.text/)
  }
})

// 2026-12-22 Windows 阅读时连续拖动窗口不应逐帧重排整章。
test('分页器合并连续的窗口变化，忽略最小化尺寸，销毁时取消待执行的排版', () => {
  const source = read('src/vendor/foliate/paginator.js')
  assert.doesNotMatch(source, /new ResizeObserver\(\(\) => this\.render\(\)\)/)
  assert.match(source, /clearTimeout\(this\.#resizeTimer\)\s*if \(!entry\.contentRect\.width/)
  assert.match(source, /this\.#resizeTimer = setTimeout\(\(\) => this\.render\(\), \d+\)/)
  assert.match(source, /destroy\(\) \{\s*clearTimeout\(this\.#resizeTimer\)/)
})

// 2026-12-22 新增合集不能让已有文件夹变色，亮色封面不应染满整个文件夹。
test('合集配色绑定合集自身，保留封面预览和深浅主题配色', () => {
  const source = read('src/components/SeriesShelf.vue')
  assert.match(source, /seriesTone\(list\.id, list\.series\)/)
  assert.match(read('src/styles/series-tones.css'), /data-theme=['"]dark['"]/)
  assert.match(read('src/components/SeriesCovers.vue'), /saturate\(0?\.\d+\)/)
  assert.doesNotMatch(source, /\[i\s*%\s*\d+\]/)
})

// 2026-12-23 书架选中合集后应能直接编辑和删除，删除时保留藏书。
test('桌面和 App 的合集都有独立的编辑、删除入口，删除要先确认', () => {
  const shelf = read('src/components/SeriesShelf.vue')
  assert.match(shelf, /class="edit-series"[^>]*@click="edit\(active\)"/)
  assert.match(shelf, /class="delete-series"[^>]*@click="emit\('delete', active\)"/)
  for (const view of ['src/views/LibraryView.vue', 'src/mobile/views/LibraryView.vue']) {
    assert.match(read(view), /<SeriesShelf\b.*@delete="deleteBooklist"/)
  }
  const deletion = read('src/composables/useBooklistDeletion.ts')
  assert.match(deletion, /await askConfirm\([\s\S]*?await library\.deleteBooklist\(id\)/)
  assert.doesNotMatch(deletion, /library\.deleteBooks?\(/)
})

// 2026-12-23 自动提示仍显示上一版，点击更新后直接下载了旧包。
test('桌面和 App 的自动提示与设置页共用更新检查，点击后重新选包', () => {
  for (const root of ['src', 'src/mobile']) {
    const app = read(`${root}/App.vue`)
    assert.match(app, /stopUpdateChecks = startUpdateChecks\(\)/)
    assert.match(app, /@click="handleSidebarUpdate"/)
    assert.match(app, /handleSidebarUpdate,?\s*\} = useAppUpdate\(\)/)
    assert.match(read(`${root}/views/SettingsView.vue`), /\} = useAppUpdate\(\)/)
  }
  const update = read('src/composables/useAppUpdate.ts')
  assert.match(update, /handleSidebarUpdate: \(\) => runUpdate\(\)/)
  assert.match(update, /await refresh\(true\)[\s\S]*?await downloadInstaller\(/)
})

// 2026-12-24 反馈复核：已保存的划线无法在网页改色，章节无法批量收起。
test('1bb63251 已有划线改色并按章折叠，不影响全部导出', () => {
  for (const root of ['src', 'src/mobile']) {
    const view = read(`${root}/views/ReaderView.vue`)
    assert.ok(view.includes('recolorHighlight('))
    assert.ok(view.includes('<HighlightChapters'))
  }
  const groups = read('src/components/HighlightChapters.vue')
  for (const key of ['notes.expandAll', 'notes.collapseAll', 'aria-expanded']) assert.ok(groups.includes(key))
})

// 2026-12-29 feedback 14d757e4. Opening a note obscured the page and lost the reference.
test('14d757e4 cross-chapter notes keep their source link, illustrations stay unanchored', async () => {
  const { effectScope } = await import('vue')
  const { useReaderMedia } = await import('../src/services/readerMedia.ts')
  const scope = effectScope()
  const reader = scope.run(useReaderMedia)
  const a = { getAttributeNS: () => 'noteref' }
  const note = { closest: () => note, cloneNode: () => ({ querySelectorAll: () => [], textContent: 'Inlet' }) }
  const view = {
    book: {
      resolveHref: () => ({ index: 1, anchor: doc => doc.note }),
      sections: [{}, { createDocument: async () => ({ note }) }],
    },
    renderer: { getContents: () => [] },
  }
  try {
    await reader.link({ detail: { a, href: 'b.xhtml#n1' }, currentTarget: view, preventDefault() {} })
    assert.equal(reader.media.value.text, 'Inlet')
    assert.equal(reader.media.value.anchor, a)
    reader.close()
    assert.equal(reader.media.value, undefined)
    assert.ok(reader.zoom({ closest: () => ({ currentSrc: 'blob:picture', getAttribute: () => '' }) }))
    assert.equal(reader.media.value.anchor, undefined)
  } finally { scope.stop() }
})

// 2026-12-29 feedback 8f339ae7. Full-page illustrations had no explicit zoom gesture.
test('8f339ae7 inspect an image page without intercepting links, selections or text', async () => {
  const { effectScope } = await import('vue')
  const { useReaderMedia } = await import('../src/services/readerMedia.ts')
  const scope = effectScope()
  const reader = scope.run(useReaderMedia)
  const image = {
    currentSrc: 'blob:synthetic', getAttribute: () => null,
    getBoundingClientRect: () => ({ left: 20, top: 10, width: 400, height: 600 }),
  }
  const target = {
    ownerDocument: { getSelection: () => ({ isCollapsed: true }) },
    closest: selector => selector.includes('img') ? image : null,
  }
  try {
    assert.ok(reader.inspectImage(target, { clientX: 120, clientY: 460 }))
    assert.deepEqual(reader.media.value.focus, { x: .25, y: .75 })
    assert.equal(reader.media.value.image, image.currentSrc)
    reader.close()
    assert.equal(reader.inspectImage({ ...target, closest: () => image }), false)
    assert.equal(reader.inspectImage({ ...target, closest: () => null }), false)
    image.currentSrc = 'https://example.invalid/page.jpg'
    assert.equal(reader.inspectImage(target), false)
    image.currentSrc = 'blob:synthetic'
    target.ownerDocument.getSelection = () => ({ isCollapsed: false })
    assert.equal(reader.inspectImage(target), false)
    assert.equal(reader.media.value, undefined)
    for (const root of ['src', 'src/mobile']) {
      const view = read(`${root}/views/ReaderView.vue`)
      assert.match(view, /inspectImage\(e.target/)
      // A synthesized tap above the sheet used to hit its backdrop and immediately dismiss it.
      assert.match(view, /onContentClick\(t0\.clientX[^\n]+\n\s+if \(media\.value\?\.image && e\.cancelable\) e\.preventDefault\(\)/)
      assert.match(view, /passive: false, capture: true/)
    }
  } finally { scope.stop() }
})

// 2026-12-24 功能复核：漫画整页都是图，加了「点图放大」后轻点只会弹放大窗，不能翻页也呼不出工具栏。
test('漫画和整页图片的书轻点仍是翻页，文字书里的插图可以放大', async () => {
  const { imagesArePages } = await import('../src/services/readerMedia.ts')
  const book = (size, n = 20) => ({ book: { sections: Array.from({ length: n }, () => ({ size })) } })
  assert.equal(imagesArePages({ isFixedLayout: true }), true)
  assert.equal(imagesArePages(book(700)), true)
  assert.equal(imagesArePages(book(30000)), false)
  assert.equal(imagesArePages(book(700, 2)), false, '只有封面和短章的小书仍按文字书处理')
  assert.equal(imagesArePages(undefined), false)
  for (const root of ['src', 'src/mobile']) {
    assert.match(read(`${root}/views/ReaderView.vue`), /!imagesArePages\(view\) && zoom\(target\)/)
  }
})
// 2026-12-24 反馈复核：继续阅读卡无法隐藏；选区调整误翻页时无法在卡内修订。
test('206d2210 继续阅读可隐藏；70c9deba 金句独立草稿', () => {
  for (const root of ['src', 'src/mobile']) {
    assert.ok(read(`${root}/views/LibraryView.vue`).includes("settings.features.resumeCard !== 'off'"))
    assert.ok(read(`${root}/views/SettingsView.vue`).includes('settings.features.resumeCard'))
  }
  const card = read('src/components/QuoteCardDialog.vue')
  assert.ok(card.includes('v-model="quoteDraft"') && card.includes('text: quoteDraft.value'))
})

test('cd54e404 / cdc0b507 论文入口可关闭且数据仍保留', () => {
  for (const root of ['src', 'src/mobile']) {
    const nav = read(root === 'src' ? 'src/App.vue' : 'src/mobile/views/LibraryView.vue')
    assert.ok(nav.includes('/papers') && nav.includes('settings.features.papersNav'))
    const settings = read(`${root}/views/SettingsView.vue`)
    assert.match(settings, /settings\.features\.papersNav/)
    assert.ok(settings.includes('to="/papers"'))
  }
  assert.match(read('src/stores/settings.ts'), /papersNav: true/)
  assert.match(read('src/services/sync/settingsSync.ts'), /papersNav: SYNC/)
})

// 2026-12-24：AI 解读文字过小、手机横屏上文回顾只占左下角。
test('190f998b 阅读助手可单独调字号，不覆盖正文', () => {
  for (const file of ['src/views/ReaderView.vue', 'src/mobile/components/AiChatPanel.vue']) {
    const panel = read(file)
    assert.ok(panel.includes('<AiFontPicker') && panel.includes('settings.aiFontSize'))
    assert.ok(panel.includes('font-size: var(--ai-font-size'))
  }
  assert.ok(read('src/services/sync/settingsSync.ts').includes('aiFontSize: LOCAL'))
})
test('428ad85c App 上文回顾跟随安全区，长文可滚动', () => {
  const card = read('src/components/DianjingChapterCard.vue')
  assert.ok(card.includes('overflow-y: auto') && card.includes('--lr-safe-left') && card.includes('--lr-safe-right'))
  assert.ok(read('src/mobile/views/ReaderView.vue').includes('<DianjingChapterCard mobile'))
})

// 2026-12-24，88acb9cd：常用书单被新书单挤到后面，管理页无法移回前排。
test('书单排序：手动顺序优先，未排序项保留原序，不重复或丢项', async () => {
  const { orderLists, moveList } = await import('../src/services/booklistOrder.ts')
  const lists = ['new', 'b', 'a'].map(id => ({ id }))
  assert.deepEqual(orderLists(lists, []), lists)
  const moved = moveList(lists, 'a', 'new')
  assert.deepEqual(moved, ['a', 'new', 'b'])
  assert.deepEqual(moveList(orderLists(lists, moved), 'a', 'b'), ['new', 'b', 'a'])
  assert.deepEqual(orderLists(lists, ['deleted', 'a', 'a']).map(x => x.id), moved)
  assert.deepEqual(lists.map(x => x.id), ['new', 'b', 'a'])
  assert.equal(moveList(lists, 'unknown', 'a'), undefined)
  assert.equal(moveList(lists, 'new', 'new'), undefined)
})

test('2026-12-24 复核 d9da861c：漫画切换方向与单双页，恢复原书排版且不影响流式书', async () => {
  const { comicLayout } = await import('../src/services/comicLayout.ts')
  const original = { dir: 'rtl', rendition: { layout: 'pre-paginated', spread: 'auto' } }
  const apply = comicLayout(original)
  apply({ comicSpread: 'double', comicDirection: 'ltr' })
  assert.equal(original.dir, 'ltr')
  assert.equal(original.rendition.spread, 'both')
  apply({ comicSpread: 'single', comicDirection: 'rtl' })
  assert.equal(original.rendition.spread, 'none')
  apply({ comicSpread: 'original', comicDirection: 'original' })
  assert.equal(original.dir, 'rtl')
  assert.equal(original.rendition.spread, 'auto')
  const flow = { rendition: { layout: 'reflowable' } }
  comicLayout(flow)({ comicSpread: 'double', comicDirection: 'rtl' })
  assert.deepEqual(flow, { rendition: { layout: 'reflowable' } })
})

test('2027-01-02 feedback f2c648f8: fixed MOBI pictures fit the page without stretching or shifting', async () => {
  globalThis.__APP_VERSION__ = 'test'
  const { useComicLayout } = await import('../src/composables/useComicLayout.ts')
  delete globalThis.__APP_VERSION__
  function page({ mobi = true, layout = 'pre-paginated', text = '', count = 1 } = {}) {
    const view = new EventTarget()
    const prepare = useComicLayout(() => view, () => ({ comicSpread: 'original', comicDirection: 'original' }))
    prepare({ mobi: mobi ? {} : undefined, rendition: { layout } })
    const images = Array.from({ length: count }, () => ({
      naturalWidth: 1600, naturalHeight: 1200, style: {},
    }))
    const doc = { images, body: { textContent: text, style: {}, querySelector: () => null } }
    view.dispatchEvent(new CustomEvent('load', { detail: { doc } }))
    return images[0].style
  }
  const picture = page()
  assert.equal(picture.objectFit, 'contain')
  assert.equal(picture.width, '100vw')
  assert.equal(picture.height, '100vh')
  assert.equal(picture.inset, '0')
  for (const options of [{ mobi: false }, { layout: 'reflowable' }, { text: 'Caption' }, { count: 2 }]) {
    assert.deepEqual(page(options), {})
  }
})

test('2026-12-24 听书通知栏提供上一段、播放暂停、下一段操作', () => {
  const kt = read('src-tauri/android/MainActivity.kt')
  const service = kt.slice(kt.indexOf('class ListenService'))
  assert.match(service, /setShowActionsInCompactView\(0, 1, 2\)/, 'MIUI 折叠通知也要提供三个操作')
  assert.match(service, /setMediaSession\(/, '媒体通知与锁屏使用同一会话')
  assert.match(service, /ACTION_PREV/)
  assert.match(service, /ACTION_TOGGLE/)
  assert.match(service, /ACTION_NEXT/)
  assert.match(service, /setAction\(name\)/)
  assert.match(service, /onMediaKey\?\.invoke\("prev"\)/)
  assert.match(service, /onMediaKey\?\.invoke\("next"\)/)
  assert.match(service, /if \(state == "playing"\) "pause" else "play"/)
})

test('2026-12-24 反馈 2182796b：自定义语音兼容 OpenAI Audio Speech，不复用其它厂商的 Key', async () => {
  const { buildCloudRequest, cloudSignature } = await import('../src/services/cloudTts.ts')
  const config = { cloudTtsProvider: 'custom', customApiKey: 'test-only', customVoice: 'speaker', customModel: 'model', customUrl: 'https://example.org/v1/' }
  for (const url of ['https://example.org', config.customUrl, 'https://example.org/v1/audio/speech']) {
    const r = buildCloudRequest({ ...config, customUrl: url }, 'sample', 1.5)
    assert.equal(r.endpoint, 'https://example.org/v1/audio/speech')
    assert.equal(r.provider, 'custom')
    assert.equal(r.voice, 'speaker')
    assert.equal(r.model, 'model')
  }
  assert.ok(!cloudSignature(config).includes(config.customApiKey))
  for (const url of ['http://example.org', 'https://user:key@example.org', 'https://example.org?key=value']) {
    assert.throws(() => buildCloudRequest({ ...config, customUrl: url }, 'sample', 1), /cloud_tts:config:/)
  }
})

test('2026-12-24 反馈 cdc0b507：无 Web Speech 的手机上暂停、重读当前句、忽略迟到回调', async () => {
  const { createAndroidSpeech } = await import('../src/services/androidSpeech.ts')
  const events = [], calls = []
  const player = createAndroidSpeech({ speak: (...args) => calls.push(args), stop: () => events.push('stop') })
  const add = text => player.enqueue(text, 'voice', 'zh-CN', 1, () => events.push(text), result => events.push(result))
  add('A'); add('B')
  assert.equal(calls.length, 1)
  player.event(calls[0][4], 'start'); player.pause(); player.resume()
  player.event(calls[0][4], 'done')
  assert.deepEqual(calls.map(c => c[0]), ['A', 'A'])
  player.event(calls[1][4], 'done')
  assert.equal(calls[2][0], 'B')
  player.cancel(); player.event(calls[2][4], 'done')
  assert.deepEqual(events, ['A', 'stop', 'done', 'stop', 'cancelled'])
})

// 2026-12-24 9a2b7e92：网络抖动后用户选的音色不能变，暂停或停止后不要自行出声。
test('在线听书默认等待网络，原块重试，支持关闭和取消，鉴权失败直接报错', async () => {
  assert.match(read('src/stores/settings.ts'), /ttsWaitForNetwork: true/)
  const { synthWithRetry } = await import('../src/services/listenRecovery.ts')
  const calls = [], waits = [], transitions = []
  let enabled = true, active = true, paused = true
  const opts = {
    enabled: () => enabled, active: () => active, paused: () => paused,
    waiting: value => transitions.push(value),
    delay: async ms => { waits.push(ms); paused = false },
    retryable: error => error === 'network',
  }
  const result = await synthWithRetry(async () => {
    calls.push('原文')
    if (calls.length < 4) throw 'network'
    return '原音色'
  }, opts)
  assert.equal(result, '原音色')
  assert.equal(calls.length, 4)
  assert.deepEqual(transitions, [true, false])
  assert.ok(waits.length >= 3)
  let attempts = 0
  await assert.rejects(synthWithRetry(async () => { attempts++; throw 'auth' }, opts), e => e === 'auth')
  assert.equal(attempts, 1)
  enabled = false
  await assert.rejects(synthWithRetry(async () => { attempts++; throw 'network' }, opts), e => e === 'network')
  assert.equal(attempts, 3)
  enabled = true
  await assert.rejects(synthWithRetry(async () => { attempts++; throw 'network' }, { ...opts, delay: async () => { active = false } }), { name: 'AbortError' })
  assert.equal(attempts, 4)
})

test('3708d6bf 定时半小时显示剩余时长，熄屏后按绝对截止时间校正', async () => {
  const { sleepCountdown } = await import('../src/services/listenRecovery.ts')
  assert.equal(sleepCountdown(1800000, 0), '30:00')
  assert.equal(sleepCountdown(1800000, 1000), '29:59')
  assert.equal(sleepCountdown(1800000, 1799999), '00:01')
  assert.equal(sleepCountdown(1800000, 1900000), '00:00')
  for (const dir of ['src', 'src/mobile']) {
    const reader = read(dir + '/views/ReaderView.vue')
    assert.match(reader, /useListenCountdown/)
    assert.match(reader, /tts.sleepAtClock/)
  }
})

test('206d2210 离开阅读页仍可播放，桌面和手机有返回听书入口', () => {
  for (const dir of ['src', 'src/mobile']) {
    assert.match(read(dir + '/App.vue'), /ListeningOutlet/)
    assert.match(read(dir + '/views/ReaderView.vue'), /useListeningSession/)
  }
})

test('2026-12-24 7a2cbcd0 关闭排版同步后忽略同步途中返回的旧设置', async () => {
  const { createSettingsSyncPort, readSyncedSettings, initSettingsMeta } = await import('../src/services/sync/settingsSync.ts')
  const state = { syncReadingLayout: true, reader: { flow: 'scrolled' }, layoutOverrides: { reader: { flow: false } }, ttsRate: 1 }
  const values = readSyncedSettings(state)
  const meta = initSettingsMeta(null, values, values, 1)
  const port = createSettingsSyncPort({ state: () => state, meta, includeSecrets: false })
  port.read()
  state.syncReadingLayout = false
  port.apply([{ path: 'reader.flow', value: 'paginated', changed: true, stamp: { t: 42, d: 'desktop' } }])
  assert.equal(state.reader.flow, 'scrolled')
  assert.equal(state.layoutOverrides.reader.flow, false)
})

// 2026-11-22 和 12-09，重启后 F 盘书库不能同步，E 盘书库不能添加书籍。
test('92367e0e / b12671ff 重新打开外置书库后能读取和写入，磁盘未连接时不能新建空库', async () => {
  const root = 'F:\\读书 [副本]'
  const events = []
  const state = globalThis.__libraryScopeTest = {
    root, mounted: false, allowed: false, events,
    check(path) {
      if (path.startsWith(root) && !this.allowed) throw new Error('forbidden path')
      events.push(path)
    },
  }
  const modules = {
    '@tauri-apps/plugin-sql': `export default { load: async path => {
      globalThis.__libraryScopeTest.events.push(path)
      return { execute: async () => ({}), select: async () => [] }
    }}`,
    '@tauri-apps/plugin-fs': `const env = globalThis.__libraryScopeTest
      export const BaseDirectory = { AppData: 1 }
      export async function exists(path) { env.check(path); return true }
      export async function writeFile(path) { env.check(path) }`,
    '@tauri-apps/api/core': `export async function invoke(command, args) {
      const env = globalThis.__libraryScopeTest
      if (command !== 'library_restore_access' || args.root !== env.root) throw new Error('unexpected command')
      if (!env.mounted) throw new Error('not mounted')
      env.allowed = true
    }`,
    '../i18n': 'export const t = key => key',
  }
  const hooks = registerHooks({
    resolve(spec, ctx, next) {
      if (ctx.parentURL?.includes('/src/storage/tauri.ts') && modules[spec]) {
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(modules[spec]) }
      }
      return next(spec, ctx)
    },
  })
  const saved = globalThis.localStorage
  try {
    globalThis.localStorage = { getItem: () => JSON.stringify({ libraryRoot: state.root }) }
    const { TauriStorage } = await import('../src/storage/tauri.ts?external-library')
    await assert.rejects(new TauriStorage().init(), /not mounted/)
    assert.deepEqual(events, [], '先验证书库，未连接的磁盘不可打开或创建数据库')
    state.mounted = true
    for (let pass = 0; pass < 2; pass++) {
      state.allowed = false
      const storage = new TauriStorage()
      await storage.init()
      assert.deepEqual(await storage.listBooks(), [])
      const id = await storage.addBook({ fileName: 'sample.txt', title: 'sample', tags: [] }, new Blob(['book']), new Blob(['cover']))
      assert.ok(events.includes(root + '/books/' + id + '.txt'))
      assert.ok(events.includes(root + '/covers/' + id + '.jpg'))
    }
    state.root = ''
    await new TauriStorage().init()
    assert.ok(events.includes('sqlite:lightread.db'))
  } finally {
    hooks.deregister()
    globalThis.localStorage = saved
    delete globalThis.__libraryScopeTest
  }
})

test('2026-12-19 1a1e125c 普通阅读自选底色，深色反白，保留墨水屏配色和默认行宽', async () => {
  const { readerWidth } = await import('../src/services/readerPaper.ts')
  assert.equal(readerWidth('auto', 720), 720)
  assert.equal(readerWidth('wide', 720), 1200)
  assert.ok(readerWidth('full', 720) >= 2560)
  assert.equal(readerWidth('" onload=', 720), 720)
  for (const module of ['../src/services/readerTheme.ts', '../src/mobile/services/readerTheme.ts']) {
    const { resolveReaderColors, getReaderCSS } = await import(module)
    assert.equal(resolveReaderColors('light', false, {}, '#ffead1').bg, '#ffead1')
    assert.equal(resolveReaderColors('dark', false, {}, '#152336').fg, '#ffffff')
    assert.equal(resolveReaderColors('dark', false, { eink: true }, '#152336').bg, '#000000')
    assert.match(getReaderCSS({ theme: 'dark', pageColor: '#152336', fontSize: 18, lineHeight: 1.8 }, false), /color: #ffffff !important/)
    assert.doesNotMatch(getReaderCSS({ theme: 'light', pageColor: 'red; background:url(test)', fontSize: 18, lineHeight: 1.8 }, false), /url\(test\)/)
  }
})

// 2027-01-01 feedback f8283519. Only text books accepted custom covers.
test('f8283519 replace and remove a cover without changing the book or its progress', async () => {
  const { saveBookCover } = await import('../src/services/bookCover.ts')
  for (const format of ['epub', 'pdf', 'md', 'cbz']) {
    const original = { id: 'sample', format, fileName: 'sample.' + format, title: 'Island', progress: 0.4, hasCover: true }
    const book = { ...original }
    const urls = { sample: 'blob:old' }
    const cover = new Blob(['image'], { type: 'image/jpeg' })
    const storage = {
      async setCover(id, blob) { assert.equal(id, book.id); assert.equal(blob, cover) },
      async clearCover(id) { assert.equal(id, book.id) },
      async getCoverUrl() { return 'blob:new' },
    }
    await assert.rejects(saveBookCover({ ...storage, async setCover() { throw new Error('full') } }, book, urls, cover), /full/)
    assert.equal(urls.sample, 'blob:old')
    await saveBookCover(storage, book, urls, cover)
    assert.equal(urls.sample, 'blob:new')
    assert.deepEqual(book, original)
    await saveBookCover(storage, book, urls, null)
    assert.deepEqual(urls, {})
    assert.deepEqual(book, { ...original, hasCover: false })
  }
})

test('2026-11-22 a8041d26 TXT 封面可更换和清除，不改原文件和进度', async () => {
  const { saveBookCover } = await import('../src/services/bookCover.ts')
  const book = { id: 'txt1', format: 'txt', hasCover: false, fileName: '书.txt', progress: 0.45 }
  const urls = {}
  let saved
  const storage = {
    async setCover(id, blob) { assert.equal(id, book.id); saved = blob },
    async clearCover() { saved = null },
    async getCoverUrl() { return 'blob:cover' },
  }
  const cover = new Blob(['test'], { type: 'image/jpeg' })
  await saveBookCover(storage, book, urls, cover)
  assert.equal(saved, cover)
  assert.equal(urls[book.id], 'blob:cover')
  assert.equal(book.hasCover, true)
  await saveBookCover(storage, book, urls, null)
  assert.equal(saved, null)
  assert.deepEqual(urls, {})
  assert.deepEqual(book, { id: 'txt1', format: 'txt', hasCover: false, fileName: '书.txt', progress: 0.45 })
})

// 2026-11-28，Windows 高分屏需要整体放大，不能改书内字号或带到其他设备。
test('56ab8a4f 界面缩放只保留在本机，旧版设置或无效比例按 100% 启动', async () => {
  const { SETTINGS_SYNC_SPEC } = await import('../src/services/sync/settingsSync.ts')
  assert.equal(SETTINGS_SYNC_SPEC.windowZoom, 'local')
  const { windowZoomFactor } = await import('../src/services/windowZoom.ts')
  for (const value of [undefined, null, '', 0, -1, 800, '150', Infinity]) assert.equal(windowZoomFactor(value), 1)
  for (const n of [90, 100, 110, 125, 150, 175, 200]) assert.equal(windowZoomFactor(n), n / 100)
})

// 2026-12-17 e3faa8bc：Android 打开大 EPUB 后退出，读取一章不应把书中的其它图片整包传进 WebView。
test('e3faa8bc Android 阅读 ZIP 只取当前章节所需片段，损坏目录不退回整本读取', async () => {
  const { zipSync, strToU8 } = await import('fflate')
  const { BlobReader, ZipReader, TextWriter } = await import('foliate-js/vendor/zip.js')
  const { storedEpub } = await import('../src/services/foliateBook.ts')
  const source = zipSync({
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'later.jpg': [new Uint8Array(9 * 1024 * 1024), { level: 0 }],
    'chapter.xhtml': strToU8('<html>第一章</html>'),
  })
  const book = { id: 'large', format: 'epub', fileName: 'large.epub' }
  const calls = []
  let bytes = source
  const storage = {
    getBookFile() { assert.fail('整本书经 IPC 进入 WebView') },
    async getBookFileSize() { return bytes.byteLength },
    async getBookFileRef() { return { kind: 'local-file', root: '', rel: 'books/large.epub' } },
  }
  const readRange = async (_ref, offset, length) => {
    assert.ok(length <= 512 * 1024)
    calls.push({ offset, length })
    return bytes.slice(offset, offset + length).buffer
  }
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  try {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Android' } })
    const open = async () => {
      const file = await storedEpub(storage, book, readRange)
      const zip = new ZipReader(new BlobReader(file), { useWebWorkers: false })
      try {
        const entries = await zip.getEntries()
        return await entries.find(e => e.filename === 'chapter.xhtml').getData(new TextWriter())
      } finally { await zip.close() }
    }
    assert.equal(await open(), '<html>第一章</html>')
    assert.ok(calls.length > 0 && calls.reduce((n, r) => n + r.length, 0) < 1024 * 1024)
    const file = await storedEpub(storage, book, readRange)
    assert.deepEqual(new Uint8Array(await file.slice(0, 1200000).arrayBuffer()), source.slice(0, 1200000))
    bytes = source.slice(0, -32)
    await assert.rejects(open(), /End of central directory/)
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'navigator', descriptor)
    else delete globalThis.navigator
  }
})

// 2026-12-23 自定义服务测试显示成功，但助手与点睛都没有可用结果。
// 2026-12-29 feedback 76b2d3de. An empty follow-up plan interrupted the App library assistant.
import './test-custom-ai-feedback.mjs'

// 2026-12-25 大 PDF、书库地址填成网站、段首缩进。
import './test-feedback-20261225.mjs'

// 2026-12-25 换设备后需要把 Markdown 书摘和想法导回同一本书。
import './test-notes-import.mjs'

// 2026-12-26 (App 2.26.0, feedback 119b9b47, 4b5242a1, c46e2199): the all-blue palette with a large blue
// "continue reading" / "today" panel felt heavy; readers asked for the earlier neutral look.
test('App palette stays neutral: grey surfaces, no large coloured panel', () => {
  const css = read('src/mobile/styles/main.css')
  const spread = hex => { const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)); return Math.max(...c) - Math.min(...c) }
  for (const head of ['\n:root {', "\n:root[data-theme='dark'] {"]) {
    const block = css.slice(css.indexOf(head), css.indexOf('\n}', css.indexOf(head)))
    for (const token of ['bg', 'card', 'surface-2', 'surface-3', 'border']) {
      const hex = new RegExp(`--${token}: (#[0-9a-f]{6});`).exec(block)[1]
      assert.ok(spread(hex) <= 16, `--${token} ${hex} is tinted`)
    }
  }
  for (const file of ['views/LibraryView.vue', 'components/stats/TodayCard.vue', 'views/SettingsView.vue', 'styles/main.css']) {
    assert.doesNotMatch(read(`src/mobile/${file}`), /on-hero|--hero\b/, file)
  }
})

// 2026-12-26: with an own AI service picked but not fully set up, Spotlight silently sent the text to the built-in AI.
test('Spotlight never replaces the reader\'s own AI service with the built-in one', () => {
  const s = read('src/composables/useDianjing.ts')
  const channel = s.slice(s.indexOf('const channel = '), s.indexOf('const view = '))
  assert.match(channel, /!settings\.aiOffline && aiServiceId\(\) !== 'trial'\)\) return null/)
  assert.ok(channel.indexOf('return null') < channel.indexOf("kind: 'builtin'"))
})

// 2026-12-26: tapping Settings while a book was being read aloud stopped it; Library and AI did not. Settings refreshes
// the on-device model status, and the reader in the background took that for a change of voice and dropped its audio.
test('Refreshing the model status does not restart speech; a real change of voice does', async () => {
  const { nextTick, reactive, watch } = await import('vue')
  const { LISTEN_RATE_SOURCE, listenVoiceSources } = await import('../src/services/listenVoiceSources.ts')
  const settings = reactive({ ttsEngine: 'edge', ttsRate: 1, edgeVoice: 'a', qwenVoice: 'b', cloudTtsProvider: 'mimo', mimoVoice: 'c' })
  const llm = reactive({ models: [{ installed: true }] })
  const restarts = []
  const stop = watch(listenVoiceSources(settings, () => llm.models.some(m => m.installed)), (next, prev) => {
    restarts.push(next[LISTEN_RATE_SOURCE] !== prev[LISTEN_RATE_SOURCE] ? 'rate' : 'voice')
  })
  const after = async change => { restarts.length = 0; change(); await nextTick(); return [...restarts] }
  assert.deepEqual(await after(() => { llm.models = [{ installed: true }] }), [])
  assert.deepEqual(await after(() => { llm.models = [] }), [], 'the online voice does not depend on the model')
  assert.deepEqual(await after(() => { settings.ttsEngine = 'qwen' }), ['voice'])
  assert.deepEqual(await after(() => { llm.models = [{ installed: true }] }), ['voice'])
  assert.deepEqual(await after(() => { llm.models = [{ installed: true }] }), [])
  assert.deepEqual(await after(() => { settings.ttsRate = 1.5 }), ['rate'])
  stop()
  for (const dir of ['src', 'src/mobile']) {
    assert.match(read(dir + '/views/ReaderView.vue'), /watch\(listenVoiceSources\(settings, localVoiceReady\), /)
  }
})

// 2026-12-26: Xiaomi MiMo read aloud for a while, then kept "reconnecting"; stopping and starting again worked at once.
test('MiMo chunks fit a slow link, and a busy service is retried with backoff', async () => {
  const { cloudChunkProfile, isTransientCloudError } = await import('../src/services/cloudTts.ts')
  const { WEIGHT_PER_SECOND } = await import('../src/services/listenPlan.ts')
  const { onlineRetryPolicy, synthWithRetry } = await import('../src/services/listenRecovery.ts')
  // MiMo answers when the whole chunk is done, and the phone fetches two at a time: about 30 seconds of speech each
  assert.ok(cloudChunkProfile({ cloudTtsProvider: 'mimo' }).max / WEIGHT_PER_SECOND < 35)
  assert.match(read('src-tauri/src/cloud_tts.rs'), /"audio": \{ "format": "pcm16", "voice": req\.voice \}/)
  assert.match(read('src-tauri/src/cloud_tts.rs'), /"stream": true/)
  const policy = onlineRetryPolicy({ kind: 'cloud', retryable: isTransientCloudError })
  const run = async (code, times) => {
    let calls = 0
    const warn = console.warn
    console.warn = () => {}
    try {
      return await synthWithRetry(async () => { if (++calls <= times) throw new Error(`cloud_tts:${code}:`); return calls }, {
        enabled: () => true, active: () => true, paused: () => false, waiting() {}, delay: async () => {}, ...policy,
      })
    } finally { console.warn = warn }
  }
  assert.equal(await run('rate', 5), 6)
  assert.equal(await run('server', 5), 6)
  assert.equal(await run('network', 100), 101)
  await assert.rejects(run('rate', 100), /cloud_tts:rate/, 'a limit that does not lift is reported')
  await assert.rejects(run('quota', 1), /cloud_tts:quota/)
})

// 2026-12-26 issue #55 (feedback cd21473f): OpenAI's speech models end on 2027-01-06 and their successors do not answer at
// /v1/audio/speech. Readers who had entered OpenAI as their own service would have been left without a voice.
test('OpenAI listening moves to the realtime models with the same key and voice, other own services stay', async () => {
  const { buildCloudRequest, moveOpenAiSpeech } = await import('../src/services/cloudTts.ts')
  const saved = { cloudTtsProvider: 'custom', customUrl: 'https://api.openai.com/v1/audio/speech', customApiKey: 'reader-key', customModel: 'gpt-4o-mini-tts', customVoice: 'ash', openaiApiKey: '', openaiVoice: 'marin', openaiModel: 'gpt-realtime-2.1-mini' }
  moveOpenAiSpeech(saved)
  const request = buildCloudRequest(saved, 'text', 1)
  assert.equal(request.provider, 'openai')
  assert.equal(request.apiKey, 'reader-key')
  assert.equal(request.voice, 'ash')
  assert.match(request.model, /^gpt-realtime-/)
  assert.equal(request.endpoint, undefined)
  const own = { ...saved, cloudTtsProvider: 'custom', customUrl: 'https://tts.example.org/v1' }
  moveOpenAiSpeech(own)
  assert.equal(own.cloudTtsProvider, 'custom')
  assert.match(read('src/stores/settings.ts'), /< 20\) moveOpenAiSpeech\(merged\)/, 'runs once when an older version is updated')
})

// 2026-12-27 feedback 96e89363: with the system voice, listening on Android was choppy, with a pause after every sentence.
test('Android gets the next sentences ahead of time, in order, and pause still repeats the current one', async () => {
  const { createAndroidSpeech } = await import('../src/services/androidSpeech.ts')
  const events = [], calls = []
  const player = createAndroidSpeech({
    speak: (...a) => calls.push(['now', a[0], a[4]]), enqueue: (...a) => calls.push(['next', a[0], a[4]]), stop: () => calls.push(['stop']),
  })
  const add = text => player.enqueue(text, 'voice', 'zh-CN', 1, () => events.push(`+${text}`), r => events.push(`${r}:${text}`))
  add('A'); add('B'); add('C')
  assert.deepEqual(calls.map(c => c.slice(0, 2)), [['now', 'A'], ['next', 'B'], ['next', 'C']], 'B and C wait inside the engine')
  player.event(calls[0][2], 'start'); player.event(calls[0][2], 'done'); player.event(calls[1][2], 'start')
  assert.equal(calls.length, 3, 'nothing is sent again')
  player.pause()
  for (const c of calls.slice(1, 3)) player.event(c[2], 'error') // Android reports what stop() dropped
  player.resume()
  assert.deepEqual(calls.slice(3).map(c => c.slice(0, 2)), [['stop'], ['now', 'B'], ['next', 'C']])
  player.event(calls[4][2], 'done'); player.event(calls[5][2], 'start'); player.cancel()
  assert.deepEqual(events, ['+A', 'done:A', '+B', 'done:B', '+C', 'cancelled:C'])
  assert.match(read('src-tauri/android/MainActivity.kt'), /fun enqueue\([^)]*\) =\s*say\([^)]*QUEUE_ADD\)/)
})

// Feedback 96e89363, 2026-12-26: read-aloud sounds choppy in a PDF. Every printed line ended in a space, also in the
// middle of a Chinese sentence, and speech engines pause at a space.
test('a PDF is read aloud without a pause at every line end', async () => {
  const { pdfSpeechText } = await import('../src/services/pdfSpeechText.ts')
  assert.equal(pdfSpeechText('人不过是一根芦\n苇，是自然界最\r\n脆弱的东西；\n但他会思想。\n'), '人不过是一根芦苇，是自然界最脆弱的东西；但他会思想。')
  assert.equal(pdfSpeechText('他 用 iPhone\n读书，共 3\n本'), '他用 iPhone 读书，共 3 本', 'spaces around Latin words and digits stay')
  assert.equal(pdfSpeechText('Man is but\na  reed.'), 'Man is but a reed.')
  assert.equal(pdfSpeechText('the most fee\u0002\nble thing'), 'the most feeble thing', 'PDFium marks a word broken at the line end')
  assert.equal(pdfSpeechText('나는 책을\n읽는다'), '나는 책을 읽는다', 'Korean separates words with spaces')
  for (const dir of ['src/views', 'src/mobile/views']) {
    assert.match(read(`${dir}/PaperReaderView.vue`), /pdm \? pdfSpeechText\(pdm\.pageText\(n - 1\)\)/)
  }
})

// Feedback 488bc509, 2026-12-27 (App 2.27.0): a key entered for one Xiaomi MiMo service showed up in all four, although
// they do not accept each other's keys. Bailian (Beijing / Singapore) and MiniMax (China / Global) had the same flaw.
test('each speech service with its own address keeps its own key', async () => {
  const { applyCloudService, buildCloudRequest, CLOUD_SERVICES, cloudKeyField, normalizeCloudKeys } = await import('../src/services/cloudTts.ts')
  const { SETTINGS_SYNC_SPEC } = await import('../src/services/sync/settingsSync.ts')
  const fresh = () => ({
    cloudTtsProvider: 'minimax', minimaxRegion: 'cn', bailianRegion: 'cn', mimoRegion: 'api', cloudTtsKeys: {}, doubaoAppId: '', customUrl: 'https://tts.example.org/v1', customModel: 'm', customVoice: 'v',
    minimaxModel: '', openaiModel: '', ...Object.fromEntries(['minimax', 'doubao', 'bailian', 'mimo', 'openai'].flatMap(p => [[`${p}ApiKey`, ''], [`${p}Voice`, '']])), customApiKey: '',
  })
  const s = fresh(), key = () => s[cloudKeyField(s.cloudTtsProvider)]
  // Enter a key everywhere: a service nobody filled in stays empty
  for (const { value } of CLOUD_SERVICES) { applyCloudService(s, value); assert.equal(key(), '', `${value} starts empty`); s[cloudKeyField(s.cloudTtsProvider)] = `key-${value}` }
  // Any order, also from one provider straight to another region of the next
  for (const { value } of [...CLOUD_SERVICES].reverse().concat(CLOUD_SERVICES)) { applyCloudService(s, value); assert.equal(buildCloudRequest(s, '正文', 1).apiKey, `key-${value}`) }
  applyCloudService(s, 'mimo-cn'); s.mimoApiKey = ''; applyCloudService(s, 'mimo'); applyCloudService(s, 'mimo-cn')
  assert.equal(key(), '', 'a deleted key does not come back')
  // An update keeps the key with the service it was entered for
  const old = { ...fresh(), cloudTtsProvider: 'mimo', mimoRegion: 'cn', mimoApiKey: 'tp-old' }
  delete old.cloudTtsKeys
  applyCloudService(old, 'mimo-cn'); assert.equal(old.mimoApiKey, 'tp-old', 'choosing the same service changes nothing')
  applyCloudService(old, 'mimo'); assert.equal(old.mimoApiKey, '')
  applyCloudService(old, 'mimo-cn'); assert.equal(old.mimoApiKey, 'tp-old')
  // Keys are only synced when the reader syncs passwords, and damaged data is dropped
  assert.equal(SETTINGS_SYNC_SPEC.cloudTtsKeys, 'secret')
  assert.deepEqual(normalizeCloudKeys({ 'mimo-cn': 'a', x: 'b', mimo: 3 }), { 'mimo-cn': 'a' })
  assert.deepEqual(normalizeCloudKeys(null), {})
})

// Feedback 09f56b9d, 2026-12-27 (App 2.27.0): the three-minute guide said to tap the middle for the toolbar, but in the App
// every tap turns the page and a double tap opens the toolbar.
test('the quick start describes taps the way each platform works', () => {
  const step = read('docs/manual/README.md').split('\n').find(l => l.startsWith('2. 点封面'))
  assert.match(step, /手机.*双击/)
  assert.match(step, /右滑/)
  assert.match(step, /电脑.*中间/)
})

// Same report: the hint that explains the gestures appeared only in the e-book reader, never in a PDF, where a tap turns the page too.
test('the App explains one-handed page turns in every reader that uses them', () => {
  for (const view of ['ReaderView', 'PaperReaderView']) {
    const s = read(`src/mobile/views/${view}.vue`)
    assert.match(s, /showOneHandTip\(\)\s*\n\s*tapGate\.tap\(/, view)
  }
})

// Same report: a key still being typed when another service is chosen belongs to the service being left. The field saves
// it on blur, but Vue passes the saved value back only on the next tick; switching before that left the typed key in the
// field of the next service, which then saved it as its own.
test('a key being typed does not move on to the next speech service', () => {
  for (const file of ['src/components/CloudTtsConfig.vue', 'src/mobile/components/VoicePickerSheet.vue']) {
    assert.match(read(file), /blur\?\.\(\)\s*\n(?:\s*\/\/[^\n]*\n)*\s*await nextTick\(\)\s*\n\s*applyCloudService\(settings, value\)/, file)
  }
})

// Feedback e2c456c3, 2026-12-28 (Android 2.26.3): "copy selection" in an AI answer failed. It wrote the clipboard when the
// finger landed, which Android refuses ("Write permission denied"): a touch is a user action only once it is lifted.
test('copying part of an AI answer waits until the finger lifts', () => {
  const s = read('src/mobile/components/AiChatPanel.vue')
  const pill = s.match(/<button[^>]*class="aichat-pill"[^>]*>/)[0]
  assert.match(pill, /@click="copySelection"/)
  assert.match(pill, /@pointerdown\.prevent="holdSelection"/)
  assert.match(s, /const text = pressedText\.value \|\| selectedText\.value/)
  for (const f of ['src/mobile', 'src/components', 'src/views'].flatMap(d => readdirSync(new URL('../' + d, import.meta.url), { recursive: true }).filter(n => n.endsWith('.vue')).map(n => `${d}/${n}`))) {
    assert.doesNotMatch(read(f), /@(?:pointerdown|touchstart)[a-z.]*="[^"]*copy/i, f)
  }
})

// Feedback 24d0d0a5, 2026-12-24 (Mac 2.23.0): the title bar showed the wallpaper. The window is transparent for stealth
// mode, so the bar needs its own background, except while stealth mode is on.
test('the Mac title bar is solid outside stealth mode', () => {
  const chrome = read('src-tauri/src/window_chrome.rs')
  assert.match(chrome.slice(chrome.indexOf('pub fn apply_normal')), /^[\s\S]*?paint_title_bar\(window, true\);\s*\n(?: {2}| {4})\}/)
  assert.match(chrome, /if solid \{\s*objc2_app_kit::NSColor::windowBackgroundColor\(\)\s*\} else/)
  assert.match(read('src-tauri/src/stealth.rs'), /set_decorations\(false\)[\s\S]{0,400}?paint_title_bar\(window, false\)/)
})

// Found while checking the title bar, 2026-12-27: the first time stealth mode was left on a Mac, the window came back
// taller by its title bar, because the saved size already included the bar.
test('leaving stealth mode on a Mac gives the window its old size', () => {
  const s = read('src-tauri/src/stealth.rs')
  assert.match(s, /fn bounds_of[\s\S]{0,160}page_size\(window\)/)
  assert.match(s, /#\[cfg\(target_os = "macos"\)\]\s*\n\s*fn page_size[\s\S]*?contentLayoutRect\(\)/)
})

// 2026-12-28, feedback f9b5312a. Opening the same document from the OS created another book.
test('External open reuses the last read local copy, including renamed documents', async () => {
  const { findLocalCopy } = await import('../src/services/findLocalCopy.ts')
  const books = [
    { id: 'cloud', cloudHash: 'pending', lastReadAt: 20 },
    { id: 'old', lastReadAt: 1 }, { id: 'recent', lastReadAt: 5 },
    { id: 'missing', lastReadAt: 10 },
  ].map(b => ({ ...b, format: 'pdf', fileName: 'old.pdf' }))
  const store = {
    listBooks: async () => books,
    getBookFile: async id => {
      if (id === 'missing') throw new Error('gone')
      return new Blob(['abc'])
    },
  }
  const match = name => findLocalCopy(store, new File(['abc'], name))
  assert.equal((await match('renamed.pdf')).id, 'recent')
  assert.equal(await findLocalCopy(store, new File(['def'], 'old.pdf')), undefined)
  assert.equal(await match('old.txt'), undefined)
  assert.match(read('src/services/externalOpen.ts'), /findLocalCopy\([\s\S]*?importFile\(/)
})

// 2026-12-28, feedback 4f2c1cac. The sleep timer had to be set on every listening session.
test('Automatic sleep follows playback, including headset resume after expiry', async () => {
  const { nextSleepMode, sleepMinutes } = await import('../src/services/sleepTimer.ts')
  assert.equal(nextSleepMode('stopped', 0, false, 22), 0)
  assert.equal(nextSleepMode('stopped', 0, true, 22), 22)
  assert.equal(nextSleepMode('stopped', 'chapter', true, 22), 'chapter')
  assert.equal(nextSleepMode('paused', 0, true, 22), 0)
  assert.equal(nextSleepMode('paused', 0, true, 22, true), 22)
  assert.equal(nextSleepMode('paused', 15, true, 22, true), 15)
  assert.deepEqual([0, '', -1, 1, 33, 240, 241, NaN, 3.5].map(sleepMinutes), [30,30,30,1,33,240,30,30,30])
})

// 2026-12-28, feedback 4bdfe895. A second document replaced the first one.
// The first fix was a tab bar; the owner replaced it with one window per book on the same day.
test('A second document opens in its own window and leaves the first one alone', async () => {
  const src = read('src/services/bookWindows.ts')
  const body = src.match(/export function placeOpened\([^\n]*\{\n([\s\S]*?)\n\}/)[1]
  const placeOpened = new Function('ids', 'main', body)
  assert.deepEqual(placeOpened(['b'], { reading: true, bookId: 'a' }), { here: undefined, windows: ['b'] })
  assert.deepEqual(placeOpened(['a'], { reading: true, bookId: 'a' }), { here: undefined, windows: [] })
  assert.deepEqual(placeOpened(['a', 'b', 'c', 'b'], { reading: false }), { here: 'a', windows: ['b', 'c'] })
  assert.match(read('src/services/externalOpen.ts'), /placeOpened\(waiting, \{ reading: reading/)
})

// 2026-12-28, found while adding book windows. Settings are saved as one piece, so two windows undid each other's choices.
test('Two windows that save settings at the same moment keep both changes', async () => {
  const { changesBetween, mergeChanges } = await import('../src/services/mergeChanges.ts')
  const start = { language: 'zh', reader: { theme: 'light', fontSize: 18 }, list: [1], gone: 1 }
  const a = structuredClone(start), b = structuredClone(start)
  a.reader.fontSize = 22
  Object.assign(b, { language: 'en', reader: { theme: 'dark', fontSize: 18 }, list: [1, 2], added: true })
  delete b.gone
  const fromA = changesBetween(start, a), fromB = changesBetween(start, b)
  assert.deepEqual(Object.keys(fromA.after), ['reader'])
  mergeChanges(a, fromB)
  mergeChanges(b, fromA)
  assert.deepEqual(a, { language: 'en', reader: { theme: 'dark', fontSize: 22 }, list: [1, 2], added: true })
  assert.deepEqual(b, a)
  assert.equal(changesBetween(a, b), undefined)
})

// 2026-12-28, reported by the owner. The AI service list showed "aiProvider.openai" and "aiProvider.openaiDesc" as text.
// The keys are built from the service id, so check:i18n-keys cannot see them.
test('Every AI service has a name and a description in all dictionaries', async () => {
  const list = read('src/services/ai.ts').split('AI_PROVIDERS: AiProviderPreset[] = [')[1].split('\n]')[0]
  const ids = [...list.matchAll(/^    id: '(\w+)'/gm)].map(m => m[1]).concat('local')
  assert.ok(ids.includes('openai') && ids.length > 9)
  for (const file of ['i18n/zh', 'i18n/en', 'mobile/i18n/zh', 'mobile/i18n/en']) {
    const { default: texts } = await import(`../src/${file}.ts`)
    for (const id of ids) for (const key of [`aiProvider.${id}`, `aiProvider.${id}Desc`]) assert.ok(texts[key], `${file}: ${key}`)
    assert.equal(texts['aiProvider.openai'], 'OpenAI')
  }
})

// 2026-12-28, found in review. When the sleep timer ran out while listening was paused, the background sound played on.
test('The sleep timer also ends the background sound while listening is paused', () => {
  assert.match(read('src/composables/useSleepTimer.ts'), /function sleepPause\(\) \{\s*setSleep\(0\)\s*expired = true\s*pause\(\)\s*\}/)
  for (const ui of ['', 'mobile/']) {
    assert.match(read(`src/${ui}views/ReaderView.vue`), /function pauseForSleep\(\) \{\s*if \(ambient\.state\.playing\) ambient\.fadeOutAndStop\(30\)\s*if \(ttsState\.value !== 'playing'\) return/)
    assert.match(read(`src/${ui}views/PaperReaderView.vue`), /useSleepTimer\(ttsState, \(\) => \{\s*if \(ttsState\.value !== 'playing'\) return/)
  }
})

// 2026-12-28, found in review. Dialogs are moved to <body>, outside the reader, so a container query never reaches them.
test('The PDF properties dialog still narrows in a small window', () => {
  assert.match(read('src/views/PaperReaderView.vue'), /@media \(max-width: 720px\) \{(?:(?!\n\}|@container)[\s\S])*\n  \.document-props \{/)
})

// 2026-12-28, feedback 19fa9a57. The language row mixed two languages even on narrow phones.
test('Settings names the interface language in the selected locale only', async () => {
  for (const root of ['src', 'src/mobile']) {
    for (const [id, label] of [['zh', '界面语言'], ['en', 'Language']]) {
      assert.equal((await import(`../${root}/i18n/${id}.ts`)).default['settings.language'], label)
    }
  }
  assert.equal(JSON.parse(read('src/i18n/locales/zh-Hant.json')).common['settings.language'], '介面語言')
})

// 2026-12-28, feedback f1d12109. Waiting for a whole scan blocked reading the first pages.
test('Scan batches stop at the requested page and preserve the full document length', async () => {
  const { convertDocToReflow } = await import('../src/services/pdfReflow/convert.ts')
  const mupdf = await import('mupdf')
  const doc = new mupdf.PDFDocument()
  for (let i = 0; i < 23; i++) doc.insertPage(-1, doc.addPage([0, 0, 595, 842], 0, {}, ''))
  const pages = new Map()
  let calls = 0
  const scan = {
    checkpoint: { read: async i => pages.get(i), write: async (i, lines) => pages.set(i, lines) },
    ocr: { recognize: async () => [{ text: 'Reading page ' + ++calls, box: [50, 300, 400, 340] }] },
  }
  const meta = { bookId: 'batches', title: 'Book', author: '' }
  try {
    for (const end of [10, 20, 23]) {
      const pkg = await convertDocToReflow(mupdf, doc, meta, undefined, undefined, { ...scan, pages: Array.from({ length: end }, (_, i) => i + 1) })
      assert.equal(calls, end)
      assert.equal(pkg.pageCount, 23)
      assert.equal(pkg.scannedPages?.length ?? pkg.pageCount, end)
      assert.match(Object.values(pkg.files).join(''), /Reading page 1/)
    }
  } finally { doc.destroy() }
})

// 2026-12-29, feedback 9e6e7c18. Reading stopped at each fixed OCR batch.
test('Continuous OCR follows the source page, never wraps and reuses completed work', async () => {
  const { scanAheadPages } = await import('../src/services/pdfReflow/scanPages.ts')
  const done = Array.from({ length: 10 }, (_, i) => i + 1)
  assert.deepEqual(scanAheadPages(23, done, 1), [11])
  assert.deepEqual(scanAheadPages(23, [...done, 11], 2), [12])
  assert.deepEqual(scanAheadPages(23, done, 10), [11, 12, 13, 14, 15, 16, 17, 18, 19, 20])
  assert.deepEqual(scanAheadPages(23, [18, 19, 20], 19), [21, 22, 23])
  assert.deepEqual(scanAheadPages(23, [21, 22, 23], 23), [])
  assert.deepEqual(scanAheadPages(23, done, 0), [])
})

// 2026-12-28, feedback 93ba3c9c. Preserving a book's own two-em indent left no way to turn it off.
test('Body paragraphs start flush by default, even when the book specifies an indent', async () => {
  const { settingsDefaults } = await import('../src/stores/settings.ts')
  const { applyFirstLineIndent } = await import('../src/services/firstLineIndent.ts')
  const prefs = settingsDefaults().reader
  assert.equal(prefs.firstLineIndent, 'none')
  const attributes = new Map()
  const p = {
    className: '', textContent: 'An ordinary paragraph.', closest: () => null,
    getAttribute: k => attributes.get(k), setAttribute: (k, v) => attributes.set(k, v), removeAttribute: k => attributes.delete(k),
  }
  const doc = {
    defaultView: { getComputedStyle: () => ({ display: 'block', textAlign: 'start', textIndent: '36px' }) },
    querySelectorAll: () => [p],
  }
  applyFirstLineIndent(doc, prefs.firstLineIndent)
  assert.ok(attributes.has('data-lr-flush'))
  applyFirstLineIndent(doc, 'two')
  assert.ok(!attributes.has('data-lr-flush'))
  for (const dir of ['src/', 'src/mobile/']) {
    const { getReaderCSS } = await import(`../${dir}services/readerTheme.ts`)
    assert.match(getReaderCSS(prefs, false), /p\[data-lr-flush\].*text-indent: 0 !important/)
  }
})

// 2026-12-31. Paragraphs that begin with full-width spaces started unevenly, too far to the right, in justified text.
test('Leading spaces are hidden one for one, come back on request and keep text offsets', async () => {
  const { applyFirstLineIndent, withLeadingSpaces } = await import('../src/services/firstLineIndent.ts')
  const original = '\n\u3000\u3000山风吹过石村。'
  const node = { data: original, replaceData(at, n, text) { this.data = this.data.slice(0, at) + text + this.data.slice(at + n) } }
  const attributes = new Map()
  const p = {
    className: '', get textContent() { return node.data }, closest: () => null,
    getAttribute: k => attributes.get(k), setAttribute: (k, v) => attributes.set(k, v), removeAttribute: k => attributes.delete(k),
  }
  const doc = {
    defaultView: { getComputedStyle: () => ({ display: 'block', textAlign: 'start', textIndent: '0px' }) },
    querySelectorAll: () => [p],
    createTreeWalker: () => { let left = 1; return { nextNode: () => (left-- > 0 ? node : null) } },
  }
  p.ownerDocument = doc
  for (let i = 0; i < 2; i++) {
    applyFirstLineIndent(doc, 'none')
    assert.equal(node.data, '\n\ufeff\ufeff山风吹过石村。')
  }
  assert.equal(node.data.length, original.length)
  assert.equal(node.data.trim(), '山风吹过石村。')
  assert.equal(withLeadingSpaces(node.data), original)
  applyFirstLineIndent(doc, 'two')
  assert.equal(node.data, original)
  // Turning script conversion off restores the text from before; the next pass has to hide the spaces again.
  applyFirstLineIndent(doc, 'none')
  node.data = original
  applyFirstLineIndent(doc, 'none')
  assert.equal(node.data, '\n\ufeff\ufeff山风吹过石村。')
})

// 2026-12-28, feedback 3d60d766. Imported HTML lost its page selectors and applied print rules to the screen.
test('HTML retains page layout attributes and media conditions without copying event handlers', async () => {
  const { pageAttributes, pageStyles } = await import('../src/services/textToEpub.ts')
  const attrs = Object.entries({ class: 'notes', 'data-theme': 'sun', dir: 'rtl', id: 'my&book', style: '--tone: teal', onload: 'run()', background: 'outside.png' })
    .map(([name, value]) => ({ name, value }))
  assert.equal(pageAttributes(attrs), ' class="notes" data-theme="sun" dir="rtl" id="my&amp;book" style="--tone: teal"')
  assert.equal(pageStyles([{ media: '', textContent: '.card{display:grid}' }, { media: 'print', textContent: 'main{display:none}' }]),
    '.card{display:grid}\n@media print {main{display:none}}')
})

// 2026-12-29, feedback d3af12ce. A tall OCR box inside continuous prose became a heading.
test('OCR keeps a sentence in one paragraph despite one taller line', async () => {
  const { readScanPage } = await import('../src/services/pdfReflow/ocr.ts')
  const { layoutBook, lineText } = await import('../src/services/pdfReflow/layout.ts')
  const page = { index: 0, w: 800, h: 1280, images: [], lines: [], vectors: [] }
  const lines = ['第一章 岸边', '上午的阳光落在河面上，', '有一条小船穿过木桥，桥边的柳树', '在微风里轻轻摇动。', '有人从堤岸走下来，', '他把装满书的背包放在长椅上。']
  const scan = await readScanPage(page, () => new Uint8Array(), {
    checkpoint: { read: async () => undefined, write: async () => {} },
    ocr: { recognize: async () => lines.map((text, i) => ({
      text, box: [100, 100 + i * 50, i ? 680 : 340, 100 + i * 50 + ([0, 2].includes(i) ? 39 : 28)],
    })) },
  })
  const blocks = layoutBook([scan]).blocks
  assert.deepEqual(blocks.filter(b => b.kind === 'h').map(lineText), [lines[0]])
  assert.ok(blocks.some(b => lineText(b).includes(lines.slice(1, 4).join(''))))
})

test('AI answers offer read-aloud on desktop, mobile and paper chat', () => {
  for (const path of ['src/mobile/components/AiChatPanel.vue', 'src/views/ReaderView.vue', 'src/components/PaperAgentSidebar.vue']) {
    assert.match(read(path).match(/<AnswerSpeech\b/)?.[0] ?? '', /AnswerSpeech/, path)
  }
})

// 2026-12-28, feedback d50a2544. A slow section left the reader on an empty padding page.
// e2e-page-turn exercises the real renderer with the next and previous loads held open.
test('a paginated chapter boundary requests content without scrolling to the spacer', () => {
  const source = read('src/vendor/foliate/paginator.js')
  for (const [direction, page, expected] of [['Next', 8, 9], ['Prev', 1, 0]]) {
    const body = source.split('    #scroll' + direction + '(distance) {')[1].split('\n    }')[0]
    const scroll = new Function('distance', body.replaceAll('this.#', 'this.'))
    const turns = []
    const renderer = { view: {}, page, pages: 10, scrollToPage: n => { turns.push(n); return Promise.resolve() } }
    assert.equal(scroll.call(renderer), true)
    assert.deepEqual(turns, [])
    renderer.page = 4
    scroll.call(renderer)
    assert.deepEqual(turns, [expected === 0 ? 3 : 5])
  }
})

// 2026-12-31 feedback d48ffb76: a saved prompt written with {text} reached the AI with the bare placeholder.
// The whole path (chapter, selection, library assistant) is covered in scripts/test-reader-chat.mjs.
test('d48ffb76 saved prompts fill in {text} in both readers', async () => {
  const { fillPromptSlot } = await import('../src/services/explainPrompt.ts')
  for (const slot of ['{text}', '{{text}}', '{ TEXT }', '｛text｝']) {
    assert.equal(fillPromptSlot('Review: ' + slot, 'a $& b', 'chapter', 'en'), 'Review: a $& b')
    for (const lang of ['zh', 'en']) {
      for (const source of ['chapter', 'chat', 'none']) assert.doesNotMatch(fillPromptSlot(slot, '', source, lang), /[{｛]\s*text/i)
    }
  }
  assert.equal(fillPromptSlot('Keep {title}', 'x', 'chapter', 'en'), 'Keep {title}')
})

// 2026-12-31 feedback 5f5f49f6: on Android the page jumped while a highlight was being selected. A long press ends with
// pointercancel, and the browser scrolls the page box to the caret. Behaviour: scripts/e2e-select-touch.mjs.
test('5f5f49f6 selecting text by touch does not turn or shift the page', () => {
  const pager = read('src/vendor/foliate/paginator.js')
  assert.match(pager, /for \(const type of \['pointerup', 'pointercancel'\]\)/)
  assert.match(pager, /addEventListener\('scroll', [^\n]*#undoSelectionScroll\(\)/)
})

// 2026-12-28 feedback 9c374229: the library rejected public articles without a file extension.
test('Add from link saves an offline article and still imports file downloads', async () => {
  const mock = registerHooks({
    resolve(spec, ctx, next) {
      const modules = {
        './net': 'export const fetchRemote = url => globalThis.fetch(url)',
        './importer': 'export const importFile = file => file',
        '../i18n': 'export const t = key => key',
      }
      if (ctx.parentURL?.endsWith('/urlImport.ts') && Object.hasOwn(modules, spec)) {
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(modules[spec]) }
      }
      return next(spec, ctx)
    },
  })
  const original = globalThis.fetch
  try {
    const { importFromUrl } = await import('../src/services/urlImport.ts')
    const page = `<!doctype html><title>Gazette</title><nav>Skip menu</nav>
      <article><h1>Harbor &amp; hills</h1><p onclick="skip()">The afternoon ferry leaves at four.</p>
      <h2>Arrival</h2><p>There are <em>three</em> trails to the summit.</p>
      <script>skip()</script><iframe src="/skip"></iframe><img src="/skip">
      <div hidden>skip</div><aside>skip</aside><footer>skip</footer></article>`
    let requested
    const load = (path, data, type = 'text/html', disposition = '') => {
      globalThis.fetch = async url => {
        requested = url
        return new Response(data, { headers: { 'Content-Type': type, 'Content-Disposition': disposition } })
      }
      return importFromUrl('https://' + path, () => {})
    }
    for (const path of ['example.org/posts/42?lang=en', 'example.org/story.php']) {
      const file = await load(path, page)
      assert.equal(file.name, 'Harbor & hills.html')
      const body = await file.text()
      assert.match(body, /<title>Harbor &amp; hills<\/title>/)
      assert.match(body, /<p>The afternoon ferry leaves at four\.<\/p>/)
      assert.match(body, /<h2>Arrival<\/h2>/)
      assert.match(body, /<em>three<\/em>/)
      assert.doesNotMatch(body, /skip|script|iframe|onclick|img|Gazette/i)
    }
    for (const title of ['Sign in', '安全验证', '404 Not Found']) {
      await assert.rejects(load('example.org/story', page.replace('Gazette', title)))
    }
    // 2026-12-31 review: a page whose body or article says has-sidebar is not itself a sidebar
    const themed = page.replace('<nav>', '<body class="single has-sidebar"><nav>').replace('<article>', '<article class="post comments-open">')
    assert.match(await (await load('example.org/themed', themed)).text(), /<p>The afternoon ferry leaves at four\.<\/p>/)
    const plain = '<title>Evening report</title><main><p>The crossing closes at dusk and reopens tomorrow morning.</p></main>'
    const report = await load('example.org/42', '<!doctype html>' + plain, 'application/octet-stream')
    assert.match(await report.text(), /<h1>Evening report<\/h1>/)
    await assert.rejects(load('example.org/form', plain + '<form><input type=password></form>'))
    await assert.rejects(load('example.org/challenge', '<meta http-equiv=refresh content="0">' + plain))
    await assert.rejects(load('example.org/large', 'a'.repeat(5 * 1024 * 1024 + 1)))
    await assert.rejects(importFromUrl('file:///book.txt', () => {}))
    await assert.rejects(load('example.org/feed', '<nav>Next</nav><script>skip()</script>'))
    await assert.rejects(load('example.org/unknown', 'binary', 'application/octet-stream'))
    const raw = await load('github.com/sample/docs/blob/main/guide.md', '# Guide', 'text/plain')
    assert.equal(requested, 'https://raw.githubusercontent.com/sample/docs/main/guide.md')
    assert.equal(await raw.text(), '# Guide')
    const book = await load('example.org/download', 'sample', 'application/pdf', 'attachment; filename="sample.pdf"')
    assert.equal(book.name, 'sample.pdf')
  } finally {
    globalThis.fetch = original
    mock.deregister()
  }
})

// 2026-12-30. A broken multibyte sequence near the end made a UTF-8 BOM book unreadable.
test('UTF-8 BOM keeps a damaged TXT readable on both sides of the error', async () => {
  const { decodeText } = await import('../src/services/textToEpub.ts')
  const blob = new Blob(['\uFEFF第一章\n小桥流水', Uint8Array.of(0xe6, 0xb5), '。\n第二章\n山间明月'])
  assert.equal(await decodeText(blob), '第一章\n小桥流水\uFFFD。\n第二章\n山间明月')
})

test('TXT decoding still recognizes unmarked GBK and Big5 and both UTF-16 BOMs', async () => {
  const { decodeText } = await import('../src/services/textToEpub.ts')
  const decode = bytes => decodeText(new Blob([Uint8Array.from(bytes)]))
  assert.equal(await decode([204, 236, 207, 194, 180, 243, 211, 234]), '天下大雨') // GBK
  assert.equal(await decode([164, 209, 164, 85, 164, 106, 171, 66]), '天下大雨') // Big5
  assert.equal(await decode([0xff, 0xfe, 0x29, 0x59]), '天')
  assert.equal(await decode([0xfe, 0xff, 0x59, 0x29]), '天')
})

test('TXT reopening keeps a valid CFI and recovers a stale offset at the original progress', async () => {
  const { restoreReaderLocation } = await import('../src/services/restoreReaderLocation.ts')
  const cfi = 'epubcfi(/6/2!/4/2/1:73)'
  const saved = { format: 'txt', location: cfi, progress: 0.63 }
  const error = new DOMException('Offset exceeds node length', 'IndexSizeError')
  const calls = []
  const view = {
    async init({ lastLocation }) {
      calls.push(lastLocation)
      if (lastLocation === cfi) {
        saved.progress = 0
        throw error
      }
    },
    async goToFraction(fraction) { calls.push({ fraction }) },
  }
  await restoreReaderLocation(view, saved, false)
  assert.deepEqual(calls, [cfi, { fraction: 0.63 }])
  calls.length = 0
  await restoreReaderLocation(view, saved, false)
  assert.deepEqual(calls, [cfi, { fraction: 0 }])
  calls.length = 0
  await restoreReaderLocation(view, { ...saved, location: cfi.replace('73', '2') }, false)
  assert.deepEqual(calls, [cfi.replace('73', '2')])
  await assert.rejects(restoreReaderLocation(view, { ...saved, format: 'epub' }, false), error)
  const failed = { async init() { throw new Error('read failure') } }
  await assert.rejects(restoreReaderLocation(failed, saved, false), /read failure/)
})

// Found while checking 3.3.3 on Android, 2027-01-01: adding any book failed with "26 values for 27 columns". Each new
// book column needs a placeholder and a value, and browser tests use IndexedDB, so they never run this SQL.
test('installed apps: every INSERT has one value for each column', async () => {
  const source = read('src/storage/tauri.ts')
  const inserts = [...source.matchAll(/INSERT (?:OR \w+ )?INTO (\w+)\s*\(([^)]*)\)\s*VALUES\s*\(([^)]*)\)/g)]
  assert.ok(inserts.length >= 6, 'the SQL is found')
  for (const [, table, columns, values] of inserts) {
    assert.equal(values.split(',').length, columns.split(',').length, `${table}: columns and values`)
  }
  const { TauriStorage } = await import('../src/storage/tauri.ts')
  let call
  const storage = Object.assign(Object.create(TauriStorage.prototype), { db: { execute: async (sql, params) => { call = { sql, params } } } })
  await storage.insertBook('id', { title: 'T', author: '', format: 'txt', fileName: 't.txt', tags: [], addedAt: 1, doubanRating: 8.5 })
  const columns = call.sql.match(/\(([^)]*)\)/)[1].split(',').map(c => c.trim())
  assert.equal(call.params.length, columns.length, 'books: columns and parameters')
  assert.equal(call.params[columns.indexOf('douban_rating')], 8.5)
  assert.deepEqual([...call.sql.matchAll(/\$(\d+)/g)].map(m => Number(m[1])), columns.map((_, i) => i + 1))
})

// 2027-01-02, feedback 1dba0169 (also a6781822). Some online models translated the background sent with a paragraph, so the
// book showed "for reference only, do not translate", the chapter title and the whole previous paragraph again.
test('Translated background never ends up in the book, and paragraphs that already have it are found', async () => {
  const { leaksBackground, savedLeak, translateSeg } = await import('../src/services/bookTranslateCore.ts')
  const source = 'But now, whenever I slip, the voice lets loose a string of insults.'
  const near = { title: 'The Enemy Within', before: ['It was eight years ago, when I lived alone after a long relationship. I had never noticed the voice before.'] }
  const clean = '但现在，每次我失手，那个声音便会吐出一连串辱骂。'
  const leaks = [
    `仅供参考，请勿翻译以下内容： 章节：内心的敌人 前一段：那是在八年前，我在一段长期关系之后独自生活。我从未注意到这个声音。 ${clean}`,
    `章节：内心的敌人\n上一段：那是在八年前。\n\n${clean}`,
    // No label left, only the previous paragraph in front of this one
    `那是在八年前，我在一段长期的感情结束之后独自一人生活。在那以前，我从来都没有注意到过这个声音的存在，一次也没有，真的是一次都没有。${clean}`,
  ]
  for (const text of leaks) assert.equal(leaksBackground(text, source, near), true, text)
  assert.equal(leaksBackground(clean, source, near), false)
  assert.equal(leaksBackground(leaks[2], source, { before: [] }), false, 'nothing was sent that could leak')
  assert.equal(savedLeak({ text: leaks[0], engine: 'api:demo@p1' }, source), true)
  assert.equal(savedLeak({ text: clean, engine: 'api:demo@p1' }, source), false)
  assert.equal(savedLeak({ text: leaks[0], engine: 'local:hy-mt3@p1' }, source), false, 'the on-device model gets no background')
  assert.equal(savedLeak({ text: '章节：一 前一段：二', engine: 'api:demo@p1' }, 'Chapter: one. Previous paragraph: two.'), false, 'the book says so itself')

  const asked = []
  const engine = {
    id: 'api:demo@p2', maxBatch: 1, contextTokens: 16000, formatting: true, billed: true,
    async translate({ context }) {
      asked.push(context.before.length + (context.title ? 1 : 0))
      return new Map([['k', { raw: asked.length === 1 ? leaks[0] : clean, prompt: '' }]])
    },
  }
  const result = await translateSeg(engine, { key: 'k', section: 0, order: 0, source, chars: source.length, slots: [] }, 'zh-Hans', new AbortController().signal, () => 1, near)
  assert.equal(result.text, clean)
  assert.deepEqual(asked, [2, 0], 'asked once more, this time without background')
})

// 2027-01-02, feedback 0a1b7891 (after 4e670b14). One contents entry that leads nowhere took the chapter text away from saved
// prompts in the whole book, and nothing said so.
test('One broken contents entry does not take the chapter away from saved prompts elsewhere', async () => {
  const { chapterBounds, chapterPrompt } = await import('../src/services/promptChapter.ts')
  const toc = ['one', 'two', 'broken', 'three', 'four']
  const at = href => ({ href, index: toc.indexOf(href) })
  const boundaries = ['one', 'two', 'three', 'four'].map(at)
  assert.deepEqual(chapterBounds('one', toc, boundaries), { start: at('one'), end: at('two') })
  assert.deepEqual(chapterBounds('four', toc, boundaries), { start: at('four'), end: undefined })
  assert.equal(chapterBounds('two', toc, boundaries), null, 'the end of this one is unknown')
  assert.equal(chapterBounds('broken', toc, boundaries), null)
  const ask = source => chapterPrompt('system', 'TASK', source, 'zh')
  assert.deepEqual(ask({ text: 'BODY', notes: ['a', 'b'], scope: 'chapter' }).attached, { scope: 'chapter', chars: 4, notes: 2, cut: false })
  assert.deepEqual(ask({ text: 'BODY', notes: [], scope: 'nearby' }).attached, { scope: 'nearby', chars: 4, notes: 0, cut: false })
  assert.deepEqual(ask({ text: '', notes: [] }).attached, { scope: 'none', chars: 0, notes: 0, cut: false })
  assert.equal(ask({ text: 'x'.repeat(90000), notes: [], scope: 'chapter' }).attached.cut, true)
  for (const file of ['src/views/ReaderView.vue', 'src/mobile/components/AiChatPanel.vue']) assert.match(read(file), /<PromptSource /, file)
})

// 2026-12-28, found in the log of feedback f9b5312a. With the Downloads folder moved to another drive, every update ended in
// "forbidden path": the app may open files there but not write them.
test('Updates can be saved when the Downloads folder is outside the user folder', () => {
  const { permissions } = JSON.parse(read('src-tauri/capabilities/default.json'))
  for (const id of ['fs:scope', 'opener:allow-open-path']) {
    assert.ok(permissions.find(p => p.identifier === id).allow.some(rule => rule.path === '$DOWNLOAD/**'), id)
  }
})

// 2027-01-01, feedback 1e1b86f0 (issue #57). Books could only be opened in their own window one at a time, by hand.
test('Books can always open in their own window; the choice is off until made and stays on the device', async () => {
  assert.match(read('src/stores/settings.ts'), /^  bookWindows: false,$/m)
  assert.match(read('src/services/sync/settingsSync.ts'), /^  bookWindows: LOCAL,$/m)
  for (const file of ['views/LibraryView.vue', 'views/StatsView.vue', 'views/CatalogView.vue', 'components/TransferItemCard.vue']) {
    const source = read(`src/${file}`)
    assert.match(source, /openBookHere\(/, file)
    assert.doesNotMatch(source, /router\.push\((?:readerPath|[^)]*\/read)/, file)
  }
  assert.match(read('src/services/externalOpen.ts'), /reading: reading \|\| useSettings\(\)\.bookWindows/)
})
