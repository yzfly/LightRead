package com.yzfly.lightread

// 覆盖 `tauri android init` 生成的 MainActivity (CI 在 init 后复制进 gen/android)。
// edge-to-edge 下网页铺到系统栏之下; 旧版 System WebView (如 Android 12 + Chromium 135)
// 不给 env(safe-area-inset-*) 赋值, 这里把系统栏 + 刘海的实际尺寸 (CSS px) 经
// window.LightReadInsets 交给前端 src/services/systemBars.ts; 前端再按页面实际深浅
// 回调 setBarsDark 切换状态栏 / 导航栏图标颜色。
//
// 音量键翻页: 阅读页经 setVolumeKeys(true) 打开后, 音量上 / 下不再调音量, 而是回调
// window.__lightreadVolumeKey('prev' | 'next') (前端 src/services/systemBars.ts)。
//
// 选字菜单: 阅读页有自己的划线工具条, 经 setSelectionMenu(false) 让 WebView 的浮动选字菜单
// (复制 / 全选 / 网页搜索…) 不再出现, 只保留选区与把手; 输入框获得焦点时前端再打开, 保留粘贴。
//
// 书摘分享 (window.LightReadShare, 前端 src/services/shareOut.ts): 金句卡片存进相册
// (MediaStore Pictures/LightRead, Android 10+ 无需存储权限), 图片 / 文本 / 笔记文件
// 经系统分享面板发到微信、笔记应用等; 分享用的临时文件放 cacheDir/share/ 并经 FileProvider 授权。
// 划词翻译也经这个桥列出 / 拉起本机能处理文字的应用 (ACTION_PROCESS_TEXT, 前端 src/services/translate.ts)。

//
// 应用内更新 (window.LightReadUpdater, 前端 src/services/updater.ts): Rust 把校验过的安装包
// 放在 cacheDir/updates/<name>.apk, 这里用 FileProvider (tauri init 自带, cache-path) 交给
// 系统安装器。没开「安装未知应用」时由前端引导到该设置页, 回来后再调 install。
// 清单需要 REQUEST_INSTALL_PACKAGES, 由 scripts/patch-android-project.mjs 在 init 后补上。

//
// 后台听书 (window.LightReadListen, 前端 src/mobile/services/listenKeepAlive.ts): 听书开始后启动前台服务
// ListenService (本文件末尾), 持有唤醒锁与常驻通知。没有它, 熄屏或切到后台几分钟后系统就会冻结应用
// (红米 / 小米最明显), 声音中断。听书期间还要: 1) 撤销 wry 在 onPause 里对 WebView 的暂停;
// 2) 页面隐藏后 WebView 会把 JS 定时器压到很低的频率, 由这里每 500ms 调一次 window.__lightreadListenPump,
// 播放器靠它继续排下一段音频。清单里的权限与 <service> 由 scripts/patch-android-project.mjs 补上。

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.ActivityNotFoundException
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import java.util.Locale
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.provider.MediaStore
import android.provider.Settings
import android.util.Base64
import android.view.ActionMode
import android.view.KeyEvent
import android.view.Menu
import android.view.MenuItem
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import android.widget.FrameLayout
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.app.ActivityCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import java.io.File
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat

class MainActivity : TauriActivity() {
  // Some Android WebViews keep document.hidden/hasFocus unchanged after Home.
  @Volatile
  private var activityResumed = false

  override fun onResume() {
    super.onResume()
    activityResumed = true
  }

  override fun onPause() {
    activityResumed = false
    super.onPause()
    // wry 在这里暂停了 WebView; 正在听书就恢复它, 并开始替被压低频率的定时器推进播放器
    if (listenPlaying) keepWebViewRunning()
  }

  override fun onDestroy() {
    stopListenPump()
    systemTts?.release()
    if (ListenService.onMediaKey === mediaKeyHandler) ListenService.onMediaKey = null
    ListenService.stop(this)
    super.onDestroy()
  }

  // ---- 后台听书 ----

  @Volatile
  private var listenPlaying = false
  private val pumpHandler = Handler(Looper.getMainLooper())
  private val pumpTick = object : Runnable {
    override fun run() {
      if (!listenPlaying || activityResumed) return
      webView?.evaluateJavascript("window.__lightreadListenPump?.()", null)
      pumpHandler.postDelayed(this, 500)
    }
  }

  /** 撤销 wry 对 WebView 的暂停, 并开始替被压低频率的定时器推进播放器 (只在主线程调用) */
  private fun keepWebViewRunning() {
    webView?.onResume()
    pumpHandler.removeCallbacks(pumpTick)
    pumpHandler.postDelayed(pumpTick, 500)
  }

  private fun stopListenPump() {
    pumpHandler.removeCallbacks(pumpTick)
  }

  private var askedNotifications = false

  /** Android 13+ 的通知要用户同意; 不同意前台服务照常运行, 只是通知栏里看不到 */
  private fun askNotificationsOnce() {
    if (askedNotifications || Build.VERSION.SDK_INT < 33) return
    askedNotifications = true
    val permission = "android.permission.POST_NOTIFICATIONS"
    if (ContextCompat.checkSelfPermission(this, permission) == android.content.pm.PackageManager.PERMISSION_GRANTED) return
    try { ActivityCompat.requestPermissions(this, arrayOf(permission), 4201) } catch (e: Exception) { /* 没有也能听 */ }
  }

  private inner class ListenBridge {
    @JavascriptInterface
    fun isWarm(): Boolean {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return false
      val power = getSystemService(Context.POWER_SERVICE) as PowerManager
      return power.currentThermalStatus >= PowerManager.THERMAL_STATUS_MODERATE
    }

    /**
     * state: playing / paused / caching / stopped。title 是书名, text 是章节或缓存进度 (通知上显示)。
     * caching: 不出声, 本机语音在往后提前缓存, 和播放一样要保住进程、推进网页端。
     * 个别系统不许此刻启动前台服务: 声音照常, 只是没有后台保护
     */
    @JavascriptInterface
    fun setLabels(prev: String, pause: String, play: String, next: String) {
      ListenService.labels = listOf(prev, pause, play, next).map { it.take(48) }
    }

    @JavascriptInterface
    fun setState(state: String, title: String, text: String) {
      val playing = state == "playing" || state == "caching" || state == "pausedCaching"
      listenPlaying = playing
      runOnUiThread {
        if (playing) {
          askNotificationsOnce()
          if (!activityResumed) keepWebViewRunning()
        } else {
          stopListenPump()
        }
      }
      ListenService.update(this@MainActivity, state, title.take(120), text.take(120))
    }
  }

  /**
   * 耳机线控 / 蓝牙耳机 / 锁屏的播放键: 由 ListenService 的 MediaSession 收到, 交给阅读页
   * (window.__lightreadMediaKey, 见 listenKeepAlive.ts)。安卓 WebView 没有 navigator.mediaSession。
   * 在后台暂停时 wry 已暂停 WebView, 先恢复它, 否则脚本不执行
   */
  private val mediaKeyHandler: (String) -> Unit = ::sendMediaKey

  private fun sendMediaKey(key: String) {
    runOnUiThread {
      if (!activityResumed) webView?.onResume()
      webView?.evaluateJavascript("window.__lightreadMediaKey?.('$key')", null)
    }
  }

  /** Android WebView 没有 Web Speech API 时，使用系统 TextToSpeech。 */
  private inner class SystemTtsBridge : TextToSpeech.OnInitListener {
    private var tts: TextToSpeech? = null
    @Volatile private var ready = false
    init { tts = TextToSpeech(this@MainActivity, this) }
    override fun onInit(status: Int) {
      if (status != TextToSpeech.SUCCESS || tts == null) return
      tts?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
        override fun onStart(id: String) = callback(id, "start")
        override fun onStop(id: String, interrupted: Boolean) = callback(id, "error")
        override fun onDone(id: String) = callback(id, "done")
        override fun onError(id: String) = callback(id, "error")
      })
      ready = true
    }
    private fun callback(id: String, state: String) {
      val token = org.json.JSONObject.quote(id)
      runOnUiThread { webView?.evaluateJavascript("window.__lightreadNativeTtsDone?.($token, '$state')", null) }
    }
    @JavascriptInterface fun available(): Boolean = ready
    /** For the diagnostic log: how speech behaves depends on the phone's engine more than on the phone */
    @JavascriptInterface fun engine(): String = runCatching {
      val name = tts?.defaultEngine ?: return ""
      val version = runCatching { packageManager.getPackageInfo(name, 0).versionName }.getOrNull()?.substringBefore(' ')
      if (version == null) name else "$name/$version"
    }.getOrDefault("")
    @JavascriptInterface fun voices(): String {
      if (!ready) return "[]"
      return tts?.voices?.joinToString(prefix = "[", postfix = "]") { v ->
        "{\"name\":${org.json.JSONObject.quote(v.name)},\"lang\":${org.json.JSONObject.quote(v.locale.toLanguageTag())}}"
      } ?: "[]"
    }
    /** Looking up the voice list asks the engine's process every time: only when the voice changes */
    private var voiceKey: String? = null
    @JavascriptInterface fun speak(text: String, voiceName: String, lang: String, rate: Float, id: String) =
      say(text, voiceName, lang, rate, id, TextToSpeech.QUEUE_FLUSH)
    /** Read after what is already queued, so that there is no pause between sentences */
    @JavascriptInterface fun enqueue(text: String, voiceName: String, lang: String, rate: Float, id: String) =
      say(text, voiceName, lang, rate, id, TextToSpeech.QUEUE_ADD)
    @Synchronized private fun say(text: String, voiceName: String, lang: String, rate: Float, id: String, mode: Int) {
      val engine = tts
      if (!ready || engine == null) return callback(id, "error")
      val result = runCatching {
        val key = "$voiceName|$lang"
        if (voiceKey != key) {
          val voice = engine.voices?.firstOrNull { it.name == voiceName }
          if (voice != null) engine.voice = voice
          else engine.language = Locale.forLanguageTag(lang.ifBlank { "zh-CN" })
          voiceKey = key
        }
        engine.setSpeechRate(rate.coerceIn(0.5f, 2f))
        engine.speak(text, mode, null, id)
      }.getOrDefault(TextToSpeech.ERROR)
      if (result != TextToSpeech.SUCCESS) {
        voiceKey = null
        callback(id, "error")
      }
    }
    @JavascriptInterface fun stop() { tts?.stop() }
    fun release() { ready = false; tts?.stop(); tts?.shutdown(); tts = null }
  }

  private inner class LifecycleBridge {
    @JavascriptInterface
    fun isForeground(): Boolean = activityResumed

    // Leave the foreground without destroying the WebView or stopping playback.
    @JavascriptInterface
    fun moveTaskToBack() {
      runOnUiThread {
        if (activityResumed) this@MainActivity.moveTaskToBack(true)
      }
    }
  }

  @Volatile
  private var insetsJson = "{\"top\":0,\"right\":0,\"bottom\":0,\"left\":0}"

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    // 验收包 (LIGHTREAD_ANDROID_WEBVIEW_DEBUG=1 打出, 清单带 lightread.webview_debug): 正式构建的 WebView 默认不能远程调试,
    // 真机验收的工具连不上。发版检查拒收带这个标记的 APK。
    if (packageManager.getApplicationInfo(packageName, PackageManager.GET_META_DATA).metaData?.getBoolean("lightread.webview_debug") == true) {
      WebView.setWebContentsDebuggingEnabled(true)
    }
    ListenService.onMediaKey = mediaKeyHandler
    Thread { cleanInstalledUpdates() }.start()
    // 重建 Activity (savedInstanceState 非空) 或从最近任务回来时, 这份 intent 已经处理过
    val fromHistory = ((intent?.flags ?: 0) and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0
    if (savedInstanceState == null && !fromHistory) receiveOpenIntent(intent)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    receiveOpenIntent(intent)
  }

  // ---- 用轻阅打开 / 分享到轻阅 ----
  // 清单里的文件关联由 Tauri 按 tauri.conf.json 的 fileAssociations 生成, 但系统交来的是 content:// 地址,
  // Rust 侧 (lib.rs 的 RunEvent::Opened) 转不成文件路径就丢了。这里趁授权还在把内容拷进 cache/open-inbox/,
  // 网页经 LightReadOpen.take() 取路径, 再由 read_open_file 读出并删除 (services/externalOpen.ts)。

  private val openPending = mutableListOf<String>()

  private fun openInbox(): File = File(cacheDir, "open-inbox").apply {
    mkdirs()
    // 上次没来得及导入的副本 (应用被杀) 留一天
    val dayAgo = System.currentTimeMillis() - 24 * 60 * 60 * 1000L
    listFiles()?.forEach { if (it.lastModified() < dayAgo) it.delete() }
  }

  private fun openUris(intent: Intent): List<Uri> {
    val uris = mutableListOf<Uri>()
    when (intent.action) {
      Intent.ACTION_VIEW -> intent.data?.let { uris.add(it) }
      Intent.ACTION_SEND -> {
        @Suppress("DEPRECATION")
        (intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM))?.let { uris.add(it) }
      }
      Intent.ACTION_SEND_MULTIPLE -> {
        @Suppress("DEPRECATION")
        intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)?.let { uris.addAll(it) }
      }
    }
    return uris.filter { it.scheme == "content" || it.scheme == "file" }.distinct()
  }

  private fun displayName(uri: Uri): String {
    var name: String? = null
    try {
      contentResolver.query(uri, arrayOf(android.provider.OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
        if (c.moveToFirst()) name = c.getString(0)
      }
    } catch (e: Exception) { /* 有的提供方不支持查询 */ }
    var base = (name ?: uri.lastPathSegment ?: "document").substringAfterLast('/')
      .replace(Regex("[\\\\:*?\"<>|\\u0000-\\u001f]"), "_").trim().take(120)
    if (base.isEmpty() || base.startsWith(".")) base = "document$base"
    // 没有扩展名时按类型补上, 导入流程靠扩展名认格式 (认不出的再看内容是不是纯文本)
    if (!base.contains('.')) {
      val type = try { contentResolver.getType(uri) } catch (e: Exception) { null }
      val ext = type?.let { android.webkit.MimeTypeMap.getSingleton().getExtensionFromMimeType(it) }
      if (ext != null) base = "$base.$ext"
    }
    return base
  }

  /** 同名已在收件箱里 (还没导入) 时加序号, 书名取自文件名, 所以不加时间戳前缀 */
  private fun inboxTarget(dir: File, name: String): File {
    var target = File(dir, name)
    var n = 2
    val stem = name.substringBeforeLast('.', name)
    val ext = if (name.contains('.')) "." + name.substringAfterLast('.') else ""
    while (target.exists()) target = File(dir, "$stem ($n)$ext").also { n++ }
    return target
  }

  private fun receiveOpenIntent(intent: Intent?) {
    val wish = intent?.action in listOf(Intent.ACTION_SEND, Intent.ACTION_SEND_MULTIPLE) &&
      intent?.type in listOf("image/png", "image/jpeg", "image/webp", "application/zip")
    val uris = intent?.let(::openUris).orEmpty().filter { !wish || it.scheme == "content" }
    if (uris.isEmpty()) return
    Thread {
      val dir = openInbox()
      var remaining = 8 * 1024 * 1024
      val copied = (if (wish && uris.size > 3) emptyList() else uris).mapNotNull { uri ->
        try {
          val target = inboxTarget(dir, displayName(uri))
          contentResolver.openInputStream(uri)?.use { input ->
            target.outputStream().use { output ->
              if (!wish) input.copyTo(output) else {
                val buffer = ByteArray(32768)
                while (true) {
                  val read = input.read(buffer)
                  if (read < 0) break
                  remaining -= read
                  if (remaining < 0) { target.delete(); return@mapNotNull null }
                  output.write(buffer, 0, read)
                }
              }
            }
          }
            ?: return@mapNotNull null
          if (wish) "wish:" + target.absolutePath else target.absolutePath
        } catch (e: Exception) {
          null
        }
      }
      if (wish && copied.size != uris.size) {
        copied.forEach { File(it.removePrefix("wish:")).delete() }
        synchronized(openPending) { openPending.add("wish:error") }
      } else {
        if (copied.isEmpty()) return@Thread
        synchronized(openPending) { openPending.addAll(copied) }
      }
      // 冷启动时网页可能还没加载: 它启动后会自己来取 (startExternalOpen)
      runOnUiThread { webView?.evaluateJavascript("window.__lightreadOpenFiles?.()", null) }
    }.start()
  }

  private inner class OpenBridge {
    /** 取走待导入的文件路径 (JSON 数组) */
    @JavascriptInterface
    fun take(): String {
      val paths = synchronized(openPending) { openPending.toList().also { openPending.clear() } }
      return org.json.JSONArray(paths).toString()
    }
  }

  @Volatile
  private var volumeKeysOn = false

  @Volatile
  private var selectionMenuOn = true

  /**
   * WebView 的浮动选字菜单经父视图 startActionModeForChild 创建. 不能在 Activity.onWindowStartingActionMode
   * 里包: 它对浮动菜单返回 null 时 DecorView 会改用自己包的原始回调, 我们的包装被丢掉 (K30 实测菜单照旧出现).
   * 所以给 WebView 套一层父布局, 在这里换成 QuietSelectionCallback; 关闭时清空菜单项, 选区与把手不受影响.
   * 不能让 onCreateActionMode 返回 false: Chromium 会当作失败并清掉选区.
   */
  private inner class SelectionMenuFrame(context: Context) : FrameLayout(context) {
    override fun startActionModeForChild(originalView: View, callback: ActionMode.Callback, type: Int): ActionMode? =
      super.startActionModeForChild(originalView, if (type == ActionMode.TYPE_FLOATING) QuietSelectionCallback(callback) else callback, type)
  }

  private fun wrapForSelectionMenu(webView: WebView) {
    val parent = webView.parent as? ViewGroup ?: return
    if (parent is SelectionMenuFrame) return
    val index = parent.indexOfChild(webView)
    val lp = webView.layoutParams
    parent.removeView(webView)
    val frame = SelectionMenuFrame(this)
    frame.addView(webView, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    parent.addView(frame, index, lp)
  }

  private inner class QuietSelectionCallback(private val inner: ActionMode.Callback) : ActionMode.Callback2() {
    override fun onCreateActionMode(mode: ActionMode, menu: Menu): Boolean =
      inner.onCreateActionMode(mode, menu).also { if (!selectionMenuOn) menu.clear() }

    override fun onPrepareActionMode(mode: ActionMode, menu: Menu): Boolean =
      inner.onPrepareActionMode(mode, menu).also { if (!selectionMenuOn) menu.clear() }

    override fun onActionItemClicked(mode: ActionMode, item: MenuItem): Boolean = inner.onActionItemClicked(mode, item)

    override fun onDestroyActionMode(mode: ActionMode) = inner.onDestroyActionMode(mode)

    override fun onGetContentRect(mode: ActionMode, view: View, outRect: android.graphics.Rect) {
      if (inner is ActionMode.Callback2) inner.onGetContentRect(mode, view, outRect)
      else super.onGetContentRect(mode, view, outRect)
    }
  }
  private var webView: WebView? = null
  private var systemTts: SystemTtsBridge? = null

  override fun onWebViewCreate(webView: WebView) {
    this.webView = webView
    webView.addJavascriptInterface(InsetsBridge(), "LightReadInsets")
    // wry 可能在这之后才把 WebView 放进布局: 已有父视图就下一帧套上, 否则等它挂上窗口
    if (webView.parent != null) webView.post { wrapForSelectionMenu(webView) }
    else webView.addOnAttachStateChangeListener(object : View.OnAttachStateChangeListener {
      override fun onViewAttachedToWindow(v: View) {
        v.removeOnAttachStateChangeListener(this)
        v.post { wrapForSelectionMenu(webView) }
      }
      override fun onViewDetachedFromWindow(v: View) {}
    })
    webView.addJavascriptInterface(UpdaterBridge(), "LightReadUpdater")
    systemTts?.release()
    val speechBridge = SystemTtsBridge()
    systemTts = speechBridge
    webView.addJavascriptInterface(speechBridge, "LightReadSystemTts")
    webView.addJavascriptInterface(LifecycleBridge(), "LightReadLifecycle")
    webView.addJavascriptInterface(ShareBridge(), "LightReadShare")
    webView.addJavascriptInterface(ListenBridge(), "LightReadListen")
    webView.addJavascriptInterface(OpenBridge(), "LightReadOpen")

    ViewCompat.setOnApplyWindowInsetsListener(webView) { view, insets ->
      val bars = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
      )
      val density = view.resources.displayMetrics.density
      fun css(px: Int) = px / density
      insetsJson = "{\"top\":${css(bars.top)},\"right\":${css(bars.right)}," +
        "\"bottom\":${css(bars.bottom)},\"left\":${css(bars.left)}}"
      (view as WebView).evaluateJavascript("window.__lightreadApplyInsets?.()", null)
      // 交还 WebView 自身的处理, 新版 Chromium 仍据此填充 env()
      ViewCompat.onApplyWindowInsets(view, insets)
    }
    ViewCompat.requestApplyInsets(webView)
  }

  /** 按下 (含长按连发) 时翻页; 抬起也要吞掉, 否则系统会弹出音量条 */
  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    if (volumeKeysOn) {
      val key = when (event.keyCode) {
        KeyEvent.KEYCODE_VOLUME_UP -> "prev"
        KeyEvent.KEYCODE_VOLUME_DOWN -> "next"
        else -> null
      }
      if (key != null) {
        if (event.action == KeyEvent.ACTION_DOWN) {
          webView?.evaluateJavascript("window.__lightreadVolumeKey?.('$key')", null)
        }
        return true
      }
    }
    return super.dispatchKeyEvent(event)
  }

  private var barsDark: Boolean? = null

  private fun applyBarsDark(dark: Boolean) {
    if (barsDark == dark) return
    barsDark = dark
    // 透明系统栏, 仅切换图标深浅; 背景由网页自身延伸到栏下
    val style = if (dark) SystemBarStyle.dark(Color.TRANSPARENT)
      else SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT)
    enableEdgeToEdge(style, style)
  }

  /** 沉浸阅读: 隐藏状态栏与导航栏 (从屏幕边缘滑动可临时呼出) */
  private fun applyImmersive(on: Boolean) {
    val controller = WindowCompat.getInsetsController(window, window.decorView)
    if (on) {
      controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      controller.hide(WindowInsetsCompat.Type.systemBars())
    } else {
      controller.show(WindowInsetsCompat.Type.systemBars())
    }
  }

  private fun applyKeepScreenOn(on: Boolean) {
    if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
  }

  private inner class InsetsBridge {
    @JavascriptInterface
    fun setImmersive(on: Boolean) {
      runOnUiThread { applyImmersive(on) }
    }

    @JavascriptInterface
    fun setKeepScreenOn(on: Boolean) {
      runOnUiThread { applyKeepScreenOn(on) }
    }

    @JavascriptInterface
    fun setSelectionMenu(on: Boolean) {
      selectionMenuOn = on
    }

    @JavascriptInterface
    fun setVolumeKeys(on: Boolean) {
      volumeKeysOn = on
    }

    @JavascriptInterface
    fun get(): String = insetsJson

    @JavascriptInterface
    fun setBarsDark(dark: Boolean) {
      runOnUiThread { applyBarsDark(dark) }
    }
  }

  // ---- 应用内更新 ----

  private fun updatesDir() = File(cacheDir, "updates")

  /** Android 8+ 需要用户为本应用打开「安装未知应用」 */
  private fun canInstallPackages(): Boolean =
    Build.VERSION.SDK_INT < Build.VERSION_CODES.O || packageManager.canRequestPackageInstalls()

  @Suppress("DEPRECATION")
  private fun installedVersionCode(): Long =
    androidx.core.content.pm.PackageInfoCompat.getLongVersionCode(packageManager.getPackageInfo(packageName, 0))

  /** 删掉已经装上 (或比当前旧) 的安装包, 以及一天前的半截下载 */
  @Suppress("DEPRECATION")
  private fun cleanInstalledUpdates() {
    try {
      val files = updatesDir().listFiles() ?: return
      val current = installedVersionCode()
      val dayAgo = System.currentTimeMillis() - 24 * 60 * 60 * 1000L
      for (file in files) {
        val stale = if (file.name.endsWith(".apk")) {
          val info = packageManager.getPackageArchiveInfo(file.path, 0)
          info == null || info.packageName != packageName ||
            androidx.core.content.pm.PackageInfoCompat.getLongVersionCode(info) <= current
        } else {
          file.lastModified() < dayAgo
        }
        if (stale) file.delete()
      }
    } catch (e: Exception) {
      // 清理失败不影响启动
    }
  }

  private inner class UpdaterBridge {
    @JavascriptInterface
    fun canInstall(): Boolean = canInstallPackages()

    /** 打开本应用的「安装未知应用」开关页; 个别系统没有该页时退到应用详情 */
    @JavascriptInterface
    fun openInstallPermission() {
      runOnUiThread {
        val pkg = Uri.parse("package:$packageName")
        try {
          if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) throw ActivityNotFoundException()
          startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, pkg))
        } catch (e: Exception) {
          try {
            startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, pkg))
          } catch (e: Exception) {
            // 没有可用的设置页
          }
        }
      }
    }

    /**
     * 打开系统安装器安装 cacheDir/updates/<name> (只接受校验后的 .apk)。
     * 返回 ok / permission (需先开启安装权限) / missing (文件不在) / error
     */
    @JavascriptInterface
    fun install(name: String): String {
      if (!Regex("^[A-Za-z0-9_+-][A-Za-z0-9._+-]*\\.apk$").matches(name)) return "error"
      val file = File(updatesDir(), name)
      if (!file.isFile) return "missing"
      if (!canInstallPackages()) return "permission"
      return try {
        val uri = FileProvider.getUriForFile(this@MainActivity, "$packageName.fileprovider", file)
        val intent = Intent(Intent.ACTION_VIEW)
          .setDataAndType(uri, "application/vnd.android.package-archive")
          .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        runOnUiThread {
          try {
            startActivity(intent)
          } catch (e: Exception) {
            // 极少见: 系统没有安装器; 用户可在设置页复制链接用浏览器下载
          }
        }
        "ok"
      } catch (e: Exception) {
        "error"
      }
    }
  }

  // ---- 书摘分享 ----

  private val safeName = Regex("^[^/\\\\:*?\"<>|\\u0000-\\u001f]{1,120}$")

  private fun shareDir(): File = File(cacheDir, "share").apply {
    mkdirs()
    // 只留最近一小时的分享文件
    val hourAgo = System.currentTimeMillis() - 60 * 60 * 1000L
    listFiles()?.forEach { if (it.lastModified() < hourAgo) it.delete() }
  }

  private fun startChooser(intent: Intent, title: String) {
    runOnUiThread {
      try {
        startActivity(Intent.createChooser(intent, title).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      } catch (e: Exception) {
        // 没有可分享的应用
      }
    }
  }

  private inner class ShareBridge {
    /** PNG 存进相册 Pictures/LightRead; 返回 ok / unsupported (Android 9 及以下需前端改走另存为) / error */
    @JavascriptInterface
    fun saveImage(base64: String, name: String): String {
      if (!safeName.matches(name)) return "error"
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return "unsupported"
      return try {
        val bytes = Base64.decode(base64, Base64.DEFAULT)
        val values = ContentValues().apply {
          put(MediaStore.Images.Media.DISPLAY_NAME, name)
          put(MediaStore.Images.Media.MIME_TYPE, "image/png")
          put(MediaStore.Images.Media.RELATIVE_PATH, "Pictures/LightRead")
          put(MediaStore.Images.Media.IS_PENDING, 1)
        }
        val resolver = contentResolver
        val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values) ?: return "error"
        try {
          resolver.openOutputStream(uri)?.use { it.write(bytes) } ?: throw IllegalStateException("no stream")
          values.clear()
          values.put(MediaStore.Images.Media.IS_PENDING, 0)
          resolver.update(uri, values, null, null)
          "ok"
        } catch (e: Exception) {
          resolver.delete(uri, null, null)
          "error"
        }
      } catch (e: Exception) {
        "error"
      }
    }

    /** 把文件 (base64) 交给系统分享面板; mime 如 image/png、text/markdown */
    @JavascriptInterface
    fun shareFile(base64: String, name: String, mime: String, title: String): String {
      if (!safeName.matches(name)) return "error"
      return try {
        val file = File(shareDir(), name)
        file.writeBytes(Base64.decode(base64, Base64.DEFAULT))
        val uri = FileProvider.getUriForFile(this@MainActivity, "$packageName.fileprovider", file)
        val intent = Intent(Intent.ACTION_SEND)
          .setType(mime)
          .putExtra(Intent.EXTRA_STREAM, uri)
          .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        intent.clipData = android.content.ClipData.newRawUri(name, uri)
        startChooser(intent, title)
        "ok"
      } catch (e: Exception) {
        "error"
      }
    }

    /** 分享纯文本 (划线、整本笔记) */
    @JavascriptInterface
    fun shareText(text: String, subject: String, title: String): String {
      return try {
        val intent = Intent(Intent.ACTION_SEND)
          .setType("text/plain")
          .putExtra(Intent.EXTRA_TEXT, text)
          .putExtra(Intent.EXTRA_SUBJECT, subject)
        startChooser(intent, title)
        "ok"
      } catch (e: Exception) {
        "error"
      }
    }

    /**
     * 能处理选中文字的已装应用 (谷歌翻译、有道、DeepL 等在系统选字菜单里出现的那些),
     * JSON 数组 [{label, pkg, cls}]; 清单的 <queries> 声明了 PROCESS_TEXT (scripts/patch-android-project.mjs)
     */
    @JavascriptInterface
    fun textApps(): String {
      return try {
        val probe = Intent(Intent.ACTION_PROCESS_TEXT).setType("text/plain")
        val pm = packageManager
        val list = org.json.JSONArray()
        for (info in pm.queryIntentActivities(probe, 0)) {
          val act = info.activityInfo ?: continue
          if (act.packageName == packageName || !act.exported) continue
          list.put(org.json.JSONObject()
            .put("label", info.loadLabel(pm).toString())
            .put("pkg", act.packageName)
            .put("cls", act.name))
        }
        list.toString()
      } catch (e: Exception) {
        "[]"
      }
    }

    /** 把选中文字交给指定应用处理 (只读: 不接收改写结果) */
    @JavascriptInterface
    fun processText(text: String, pkg: String, cls: String): String {
      return try {
        val intent = Intent(Intent.ACTION_PROCESS_TEXT)
          .setType("text/plain")
          .setClassName(pkg, cls)
          .putExtra(Intent.EXTRA_PROCESS_TEXT, text)
          .putExtra(Intent.EXTRA_PROCESS_TEXT_READONLY, true)
        runOnUiThread {
          try { startActivity(intent) } catch (e: Exception) { /* 应用已卸载 */ }
        }
        "ok"
      } catch (e: Exception) {
        "error"
      }
    }
  }
}

/**
 * 听书的前台服务: 让系统把应用当作正在播放媒体, 熄屏 / 切到后台后不冻结进程。
 * 播放中与提前缓存中 (caching: 不出声, 本机语音往后合成) 持有唤醒锁 (处理器不休眠, 合成与排期照常);
 * 暂停时放掉, 暂停超过 15 分钟自己退出。
 * 音频本身仍由 WebView 播放, 这里不碰音频。
 */
class ListenService : Service() {
  companion object {
    private const val CHANNEL = "listen"
    private const val NOTIFY_ID = 4201
    private const val PAUSED_LINGER_MS = 15 * 60 * 1000L
    private const val WAKE_LIMIT_MS = 12 * 60 * 60 * 1000L
    @Volatile var labels: List<String>? = null
    private const val ACTION_PREV = "com.yzfly.lightread.listen.PREV"
    private const val ACTION_TOGGLE = "com.yzfly.lightread.listen.TOGGLE"
    private const val ACTION_NEXT = "com.yzfly.lightread.listen.NEXT"

    @Volatile
    private var instance: ListenService? = null
    @Volatile
    private var state = "stopped"
    /** 已请求以前台方式启动、还没真正转到前台: 此时停掉服务, 系统会让应用崩溃 */
    @Volatile
    private var starting = false
    @Volatile
    private var title = ""
    @Volatile
    private var text = ""

    /** 媒体键交给哪个 Activity: play / pause / stop / next / prev */
    @Volatile
    var onMediaKey: ((String) -> Unit)? = null

    /** 已在运行的服务直接更新 (后台不许再发启动请求); 没在运行且要播放时才启动 */
    fun update(context: Context, next: String, nextTitle: String, nextText: String) {
      if (next == "stopped") { stop(context); return }
      state = next
      title = nextTitle
      text = nextText
      val running = instance
      if (running != null) {
        running.handler.post { running.refresh() }
      } else if (next == "playing" || next == "caching" || next == "pausedCaching") {
        starting = true
        try {
          ContextCompat.startForegroundService(context, Intent(context, ListenService::class.java))
        } catch (e: Exception) { starting = false /* 系统不许此刻启动: 没有后台保护 */ }
      }
    }

    fun stop(context: Context) {
      state = "stopped"
      if (starting) return // 等它转到前台后由 refresh() 退出
      try { context.stopService(Intent(context, ListenService::class.java)) } catch (e: Exception) { /* 没在运行 */ }
    }
  }

  private var wakeLock: PowerManager.WakeLock? = null
  private val handler = Handler(Looper.getMainLooper())
  private val quitWhenIdle = Runnable { if (!busy()) stopSelf() }

  /** 播放或提前缓存中: 处理器不能休眠 */
  private fun busy() = state == "playing" || state == "caching" || state == "pausedCaching"
  private val appLabel by lazy { applicationInfo.loadLabel(packageManager).toString() }
  private var session: MediaSession? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    instance = this
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val manager = getSystemService(NotificationManager::class.java)
      val channel = NotificationChannel(CHANNEL, appLabel, NotificationManager.IMPORTANCE_LOW)
      channel.setShowBadge(false)
      manager?.createNotificationChannel(channel)
    }
    // 系统把耳机 / 蓝牙 / 锁屏的媒体键发给活跃的媒体会话; 单击线控键按下面的播放状态切换播放 / 暂停, 双击是下一段
    session = try {
      MediaSession(this, "lightread-listen").apply {
        setCallback(object : MediaSession.Callback() {
          override fun onPlay() { onMediaKey?.invoke("play") }
          override fun onPause() { onMediaKey?.invoke("pause") }
          override fun onStop() { onMediaKey?.invoke("stop") }
          override fun onSkipToNext() { onMediaKey?.invoke("next") }
          override fun onSkipToPrevious() { onMediaKey?.invoke("prev") }
        }, handler)
        // Android 8 之前要声明这两项, 媒体键才会发给会话
        @Suppress("DEPRECATION")
        setFlags(MediaSession.FLAG_HANDLES_MEDIA_BUTTONS or MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS)
        isActive = true
      }
    } catch (e: Exception) { null /* 没有媒体键也能听 */ }
  }

  private fun updateSession() {
    val playing = state == "playing"
    try {
      session?.setPlaybackState(
        PlaybackState.Builder()
          .setActions(
            PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_PLAY_PAUSE or
              PlaybackState.ACTION_STOP or PlaybackState.ACTION_SKIP_TO_NEXT or PlaybackState.ACTION_SKIP_TO_PREVIOUS
          )
          .setState(if (playing) PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED, PlaybackState.PLAYBACK_POSITION_UNKNOWN, if (playing) 1f else 0f)
          .build()
      )
      session?.setMetadata(
        MediaMetadata.Builder()
          .putString(MediaMetadata.METADATA_KEY_TITLE, title.ifEmpty { appLabel })
          .putString(MediaMetadata.METADATA_KEY_ARTIST, text)
          .build()
      )
    } catch (e: Exception) { /* 只影响媒体键 */ }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (state == "playing" || state == "paused" || state == "pausedCaching") when (intent?.action) {
      ACTION_PREV -> onMediaKey?.invoke("prev")
      ACTION_TOGGLE -> onMediaKey?.invoke(if (state == "playing") "pause" else "play")
      ACTION_NEXT -> onMediaKey?.invoke("next")
    }
    refresh()
    // 被系统回收后不自动重启: 没有网页端就没有可播的内容
    return START_NOT_STICKY
  }

  private fun notification(): Notification {
    val open = packageManager.getLaunchIntentForPackage(packageName)
    fun action(name: String, request: Int, icon: Int, label: String): Notification.Action {
      val intent = PendingIntent.getService(
        this, request, Intent(this, ListenService::class.java).setAction(name),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
      return Notification.Action.Builder(icon, label, intent).build()
    }
    val pending = if (open == null) null else PendingIntent.getActivity(
      this, 0, open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Notification.Builder(this, CHANNEL)
    } else {
      Notification.Builder(this).setPriority(Notification.PRIORITY_LOW)
    }
    return builder
      .setSmallIcon(
        when (state) {
          "playing" -> android.R.drawable.ic_media_play
          "caching" -> android.R.drawable.stat_sys_download
          else -> android.R.drawable.ic_media_pause
        }
      )
      .setContentTitle(title.ifEmpty { appLabel })
      .setContentText(text)
      .setContentIntent(pending)
      .apply {
        val names = labels
        if (names != null && (state == "playing" || state == "paused" || state == "pausedCaching")) {
          val playing = state == "playing"
          val icon = if (playing) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play
          addAction(action(ACTION_PREV, 4202, android.R.drawable.ic_media_previous, names[0]))
          addAction(action(ACTION_TOGGLE, 4203, icon, if (playing) names[1] else names[2]))
          addAction(action(ACTION_NEXT, 4204, android.R.drawable.ic_media_next, names[3]))
          val media = Notification.MediaStyle().setShowActionsInCompactView(0, 1, 2)
          this@ListenService.session?.sessionToken?.let { media.setMediaSession(it) }
          setStyle(media)
        }
      }
      .setOngoing(busy())
      .setOnlyAlertOnce(true)
      .setSound(null)
      .setCategory(Notification.CATEGORY_TRANSPORT)
      .setVisibility(Notification.VISIBILITY_PUBLIC)
      .build()
  }

  /** 按当前状态更新通知与唤醒锁 */
  fun refresh() {
    if (state == "stopped" && !starting) { stopSelf(); return }
    try {
      val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK else 0
      ServiceCompat.startForeground(this, NOTIFY_ID, notification(), type)
      starting = false
    } catch (e: Exception) {
      // 系统不许此刻转前台 (极少见): 退出, 听书照常但没有后台保护
      starting = false
      stopSelf()
      return
    }
    if (state == "stopped") {
      ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
      stopSelf()
      return
    }
    updateSession()
    handler.removeCallbacks(quitWhenIdle)
    if (busy()) {
      if (wakeLock == null) {
        val power = getSystemService(Context.POWER_SERVICE) as PowerManager
        wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "lightread:listen").apply { setReferenceCounted(false) }
      }
      try { wakeLock?.acquire(WAKE_LIMIT_MS) } catch (e: Exception) { /* 没有唤醒锁也继续 */ }
    } else {
      releaseWake()
      handler.postDelayed(quitWhenIdle, PAUSED_LINGER_MS)
    }
  }

  private fun releaseWake() {
    try { if (wakeLock?.isHeld == true) wakeLock?.release() } catch (e: Exception) { /* 已释放 */ }
  }

  /** 从最近任务里划掉应用: 网页端随之结束, 服务也退出 */
  override fun onTaskRemoved(rootIntent: Intent?) {
    stopSelf()
    super.onTaskRemoved(rootIntent)
  }

  override fun onDestroy() {
    handler.removeCallbacks(quitWhenIdle)
    releaseWake()
    session?.release()
    session = null
    instance = null
    starting = false
    super.onDestroy()
  }
}
