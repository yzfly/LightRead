/**
 * 后台听书 (安卓): 把听书状态告诉原生层的前台服务 (src-tauri/android/MainActivity.kt 的 LightReadListen)。
 *
 * 没有前台服务时, 熄屏或切到后台几分钟后系统会冻结应用, 听书中断 (红米 / 小米最明显)。
 * 页面隐藏后 WebView 还会把 JS 定时器压到很低的频率, 原生层每 500ms 调一次 __lightreadListenPump,
 * 播放器靠它继续排下一段音频 (services/audioQueue.ts 的 pumpListenTimers)。
 * 旧版原生壳、iOS、网页都没有这个桥: 全部空操作。
 */
import { t } from '../../i18n/index.ts'
import { pumpListenTimers } from '../../services/audioQueue.ts'

/** caching: 不出声, 但本机语音还在往后提前缓存 (前台服务同样保住进程、处理器不休眠, 通知显示进度) */
export type ListenKeepAliveState = 'playing' | 'paused' | 'pausedCaching' | 'caching' | 'stopped'

interface ListenBridge {
  isWarm?(): boolean
  setLabels?(prev: string, pause: string, play: string, next: string): void
  setState(state: string, title: string, text: string): void
}

/** 耳机线控 / 蓝牙耳机 / 锁屏的媒体键 (原生层 ListenService 的 MediaSession 收到后调 __lightreadMediaKey) */
export type ListenMediaKey = 'play' | 'pause' | 'stop' | 'next' | 'prev'

type Host = {
  LightReadListen?: ListenBridge
  __lightreadListenPump?: () => void
  __lightreadMediaKey?: (key: ListenMediaKey) => void
}

// Limit probes across the WebView bridge while the queue reads a long chapter.
let nextProbe = 0
let warm = false
export function allowBackgroundSynthesis(): boolean {
  const now = performance.now()
  if (now >= nextProbe) {
    nextProbe = now + 5000
    try { warm = !!(globalThis as Host).LightReadListen?.isWarm?.() } catch { warm = false }
  }
  return !warm
}

let last = ''

/** 状态、书名或章节变了才通知原生层; 桥不存在或调用失败都不影响听书 */
export function reportListenState(state: ListenKeepAliveState, title = '', text = '', checkAudio?: () => void): void {
  const host = globalThis as unknown as Host
  const bridge = host.LightReadListen
  if (!bridge) return
  host.__lightreadListenPump = state === 'playing' && checkAudio
    ? () => { pumpListenTimers(); checkAudio() }
    : pumpListenTimers
  const key = state === 'stopped' ? state : `${state}\n${title}\n${text}`
  if (key === last) return
  last = key
  if (bridge.setLabels && (state === 'playing' || state === 'paused' || state === 'pausedCaching')) {
    try { bridge.setLabels(t('tts.prevParagraph'), t('common.pause'), t('common.resume'), t('tts.nextParagraph')) } catch { /* 旧壳仍需上报状态 */ }
  }
  try { bridge.setState(state, title, text) } catch { /* 旧版原生壳 */ }
}

/** 阅读页接管媒体键; 传 null 交还 (离开阅读页) */
export function setListenMediaKeyHandler(handler: ((key: ListenMediaKey) => void) | null): void {
  const host = globalThis as unknown as Host
  if (handler) host.__lightreadMediaKey = handler
  else delete host.__lightreadMediaKey
}

/** 只给测试用 */
export function resetListenKeepAliveForTest(): void { last = '' }
