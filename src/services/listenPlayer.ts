import { onlineRetryPolicy, synthWithRetry } from './listenRecovery.ts'
import { androidSpeech, systemEngine } from './androidSpeech.ts'
import { ListenStats } from './listenStats.ts'
/**
 * 听书播放器: 把阅读器给出的句子流变成连续不断的语音。
 *
 * 接口契约 (阅读器 ReaderView 依赖它, 改动需同步):
 * - 阅读器只负责「下一句是什么」(ListenFeed) 和「某句开始出声时做什么」(onSentenceStart: 高亮 / 翻页 / 记断点);
 * - 播放器负责: 语义分块 (若干句合成一段, 兼顾起播速度与语调连贯)、预取预合成、无缝衔接播放、段落停顿、
 *   块内按时间推算每句开始时刻、暂停 / 继续 / 停止、换音色/倍速后丢弃尚未播放的预合成。
 *
 * 实现要点:
 * - 分块 / 时刻 / 静音裁剪等纯函数在 listenPlan.ts, 预取与句子源在 audioQueue.ts;
 * - 神经引擎 (edge / local): 合成 → decodeAudioData → 裁掉两端静音、淡入淡出、响度对齐 →
 *   在 AudioContext 时间线上首尾相接排期 (块间按句 / 段 / 章插入停顿), 暂停用 ctx.suspend() 冻结时间线;
 *   提前排进时间线约 15 秒, 页面在后台定时器被节流时也不断音;
 * - 不支持 Web Audio 或解码失败: 退回 <audio> 逐块顺序播放;
 * - 系统语音 (无音频数据): 每句一个 utterance, 提前排 3 句让浏览器连续读;
 * - 网络中断默认在原位置重试。允许切换音色时，已排上的音频播完后再用系统语音。
 */
import { neuralEngine, pickVoice, reportNeuralFailure, type NeuralEngine } from './tts.ts'
import { useSettings } from '../stores/settings'
import {
  CHUNK_PROFILES, analyzeSpeech, chunkGain, chunkWeight, estimateSeconds, gapSeconds, nextStartTime,
  sentenceOffsets, trimAndFade, type ChunkEngine, type ChunkPause, type ListenChunk, type SpeechStats,
} from './listenPlan.ts'
import {
  ChunkPrefetcher, FeedError, MarkTicker, SentenceSource, sleep, waitForClock, type PrefetchedChunk,
} from './audioQueue.ts'

export interface ListenSentence {
  /** 调用方的不透明定位键 (如 "分节:段:句"), onSentenceStart 原样回传 */
  key: string
  text: string
  /** 这是一段的最后一句: 之后应有段落停顿, 分块时优先在此断开 */
  paragraphEnd?: boolean
  /** 这是章节 / 分节的最后一句: 停顿更长, 分块必须在此断开 */
  sectionEnd?: boolean
}

export interface ListenFeed {
  /** 依次取下一句; null 表示读完 (书末)。可能是异步的 (跨章时要先解析下一节) */
  next(): Promise<ListenSentence | null>
}

export interface ListenCallbacks {
  /** Hosts without Web Speech can reject system fallback; omitted preserves the desktop policy. */
  canUseSystemSpeech?(): boolean
  /** 某句开始出声 */
  onSentenceStart(key: string): void
  /** 播放结束: 读完 / 被停止 / 出错 */
  onEnd(reason: 'finished' | 'stopped' | 'error', error?: unknown): void
  /** 合成跟不上、正在缓冲 (true) / 恢复出声 (false) */
  onBuffering?(waiting: boolean): void
  onNetworkWait?(waiting: boolean): void
}

export type ListenState = 'idle' | 'playing' | 'paused' | 'buffering'

/**
 * 各引擎的预取参数: 离线推理占满 CPU, 只能一块一块来, 但尽量多攒; 在线可并发。
 * rebuffer: 播空了以后先攒够这么多秒再接着放, 每再播空一次乘 3, 最多 rebufferMax 秒 (像在线视频缓冲:
 * 合成比播放慢时, 一次等待换来一长段不间断, 而不是合成好一块放一块、句子之间一顿一顿; 2026-12-12 用户要求)。
 * 第一次只攒 10 秒: 起播后头几块句子少、合成慢, 一开始就让人等半分钟不如短停一下 (K30 实测起播 24 秒处停了 26 秒)
 */
interface Pipeline { concurrency: number; lookaheadSeconds: number; maxChunks: number; rebuffer?: number; rebufferMax?: number }
const PIPELINE: Record<ChunkEngine, Pipeline> = {
  edge: { concurrency: 2, lookaheadSeconds: 45, maxChunks: 8 },
  local: { concurrency: 1, lookaheadSeconds: 90, maxChunks: 12 },
  // 按字计费: 预取只够消除等待, 跳章时不为没听到的内容多付钱
  cloud: { concurrency: 2, lookaheadSeconds: 30, maxChunks: 4 },
  sapi: { concurrency: 1, lookaheadSeconds: 45, maxChunks: 6 },
  // 本机语音模型占着显卡 / 处理器, 一块一块来; 暂停时也接着攒 (边播边生成)。内存里只留播放点之后 150 秒
  // (够播空后攒 2 分钟再放), 更远的按设置提前缓存 (offlineCacheMinutes, 最多 1 小时) 存在硬盘上 (NeuralEngine.warm)
  qwen: { concurrency: 1, lookaheadSeconds: 150, maxChunks: 12, rebuffer: 10, rebufferMax: 120 },
  // 手机的本机语音: 一块 25–40 秒; 发热后合成会比播放慢 (K30 Pro 连续 8 段后 0.86 倍), 靠提前缓存与缓冲接上
  qwenPhone: { concurrency: 1, lookaheadSeconds: 150, maxChunks: 12, rebuffer: 10, rebufferMax: 120 },
}
/** 提前排进 AudioContext 时间线的秒数 (排上的音频不依赖 JS 定时器) */
const SCHEDULE_AHEAD = 15
/** 系统语音提前排队的句数 */
const SYSTEM_AHEAD = 3
/** 块两端淡入淡出 */
const FADE_SECONDS = 0.006

type Prepared =
  | { kind: 'buffer'; buffer: AudioBuffer; duration: number; stats: SpeechStats }
  /** 无法用 Web Audio 解码: 原样交给 <audio>, 时长为估算 */
  | { kind: 'blob'; blob: Blob; duration: number }

interface Clip {
  id: number
  start: number
  end: number
  chunk: ListenChunk
  src: AudioBufferSourceNode
  gain: GainNode
  /** 排入前的时间线状态, 退回本块时恢复 */
  prev: { tail: number; pause: ChunkPause | null; gain: number | null }
}

type RunOutcome = 'finished' | 'switch' | 'stopped'

/** <audio> 回退也播不了: 带上这一块, 交给系统语音补读 */
class PlaybackError extends Error {
  chunk: ListenChunk
  constructor(chunk: ListenChunk, message: string) {
    super(message)
    this.chunk = chunk
  }
}

export class ListenPlayer {
  private cb: ListenCallbacks
  private active = false
  private paused = false
  private waiting = false
  private reconnecting = 0
  private _state: ListenState = 'idle'
  /** play/stop 递增; 旧会话的异步回调据此作废 */
  private session = 0
  private stats: ListenStats | null = null
  private source: SentenceSource | null = null
  /** 当前引擎循环对 invalidate() 的处理 */
  private invalidateHook: (() => void) | null = null
  /** 当前的预取 (本机语音会往后提前缓存) */
  private prefetching: { prefetcher: ChunkPrefetcher<Prepared>; warms: boolean; cancel?: () => void } | null = null

  // ---- Web Audio 时间线 ----
  private ctx: AudioContext | null = null
  private backgroundResumePending = false
  /** 所有块经过的总音量 (定时关闭的淡出只动它, 不碰各块的响度对齐) */
  private master: GainNode | null = null
  private webAudioOff = false
  private clips: Clip[] = []
  private clipSeq = 0
  /** 时间线上最后一块结束的时刻 */
  private tail = 0
  private lastPause: ChunkPause | null = null
  private lastGain: number | null = null
  private ticker: MarkTicker
  private clock = () => this.ctx ? this.ctx.currentTime : 0

  // ---- <audio> 回退 ----
  private element: HTMLAudioElement | null = null
  private elementDone: (() => void) | null = null
  /** 已从预取取出、等待开始播放的块 (只在 <audio> 回退时存在) */
  private heldChunk: ListenChunk | null = null

  // ---- 系统语音 ----
  private systemActive = false

  // ---- 定时关闭的淡出 ----
  /** 淡出开始时刻 (performance.now) 与时长; <audio> 回退按它逐步调音量 */
  private fade: { from: number; ms: number; timer: ReturnType<typeof setInterval> } | null = null

  constructor(cb: ListenCallbacks) {
    this.cb = cb
    this.ticker = new MarkTicker(key => { this.stats?.sentence(); this.cb.onSentenceStart(key) })
  }

  get state(): ListenState {
    return this._state
  }

  /** 正在往后提前缓存 (本机语音, 暂停时也接着合成): 安卓上要让前台服务保住进程 */
  get cachingAhead(): boolean {
    return !!this.prefetching?.warms && this.prefetching.prefetcher.growing
  }

  /** 播放点之后已经准备好的秒数 (已排上时间线的 + 内存里的 + 缓存里的), 听书面板显示「已提前准备 N 分钟」 */
  get aheadSeconds(): number {
    const p = this.prefetching?.prefetcher
    const scheduled = Math.max(0, this.tail - this.clock())
    return scheduled + (p ? p.readySeconds() + p.cachedSeconds() : 0)
  }

  /** 播空后正在攒: 已攒的 / 要攒够的秒数 (听书面板显示「正在缓冲 8 / 30 秒」); 不在攒时为 null */
  rebuffering: { have: number; need: number } | null = null

  /** 停掉当前播放, 从 feed 的第一句开始; 应在用户手势内调用 (解锁音频) */
  play(feed: ListenFeed): void {
    this.halt()
    // 浏览器的系统语音暂停后, cancel 不会解除暂停 (Chrome): 新排的句子会一直静音, 先恢复
    try { if (typeof speechSynthesis !== 'undefined' && speechSynthesis.paused) (androidSpeech() ?? speechSynthesis).resume() } catch { /* 无系统语音 */ }
    const session = this.session
    this.stats = new ListenStats(listenDetails())
    this.active = true
    this.source = new SentenceSource(feed)
    this.ensureContext()
    // 神经引擎要先合成第一块: 从缓冲开始
    if (neuralEngine()) this.setWaiting(true)
    this.refresh()
    void this.loop(session)
  }

  pause(): void {
    if (!this.active || this.paused) return
    this.stats?.paused()
    this.paused = true
    this.ctx?.suspend().catch(() => {})
    this.element?.pause()
    if (this.systemActive) (androidSpeech() ?? speechSynthesis).pause()
    this.refresh()
  }

  resume(): void {
    if (!this.active || !this.paused) return
    this.restoreVolume()
    this.paused = false
    this.ctx?.resume().catch(() => {})
    this.element?.play().catch(() => {})
    if (this.systemActive) (androidSpeech() ?? speechSynthesis).resume()
    this.ticker.tick()
    this.refresh()
  }

  /** Android can suspend an already scheduled timeline without delivering statechange.
   * Retry on a native tick, leaving the queued clips and their sentence marks in place. */
  recoverBackgroundAudio(): void {
    const ctx = this.ctx
    if (!this.active || this.paused || !this.clips.length || ctx?.state !== 'suspended') return
    if (this.backgroundResumePending) return
    this.backgroundResumePending = true
    ctx.resume().catch(() => {}).finally(() => { this.backgroundResumePending = false })
  }

  /** 停止并清空所有预合成; 会触发 onEnd('stopped') (空闲时调用无事发生) */
  stop(): void {
    if (!this.active) return
    this.halt(true)
    this.cb.onEnd('stopped')
  }

  /**
   * 定时关闭: seconds 秒内把音量渐弱到 0, 然后暂停 (继续播放时音量复原)。
   * - 'done': 已淡出并暂停;
   * - 'unsupported': 正在用系统语音 (没法调音量), 什么也没做, 由调用方在句末暂停;
   * - 'cancelled': 淡出中被暂停 / 停止 / 换句, 音量已复原。
   */
  async fadeOut(seconds = 3): Promise<'done' | 'unsupported' | 'cancelled'> {
    if (!this.active || this.paused) return 'cancelled'
    if (this.systemActive && !this.clips.length && !this.element) return 'unsupported'
    const session = this.session
    this.restoreVolume()
    const ms = Math.max(0, seconds * 1000)
    if (this.ctx && this.master) {
      const g = this.master.gain
      const now = this.ctx.currentTime
      try {
        g.cancelScheduledValues(now)
        g.setValueAtTime(1, now)
        g.linearRampToValueAtTime(0, now + seconds)
      } catch { g.value = 0 }
    }
    const from = performance.now()
    // <audio> 回退 (含淡出途中才换上的块) 没有增益节点, 按时间调 volume
    const timer = setInterval(() => {
      if (this.element) this.element.volume = this.fadeVolume()
    }, 80)
    this.fade = { from, ms, timer }
    if (this.element) this.element.volume = this.fadeVolume()
    await sleep(ms)
    if (session !== this.session || !this.active || this.paused || this.fade?.timer !== timer) {
      if (this.fade?.timer === timer) this.restoreVolume()
      return 'cancelled'
    }
    this.pause()
    return 'done'
  }

  private fadeVolume(): number {
    if (!this.fade) return 1
    return Math.max(0, Math.min(1, 1 - (performance.now() - this.fade.from) / Math.max(1, this.fade.ms)))
  }

  cancelFade() {
    if (this.fade) this.restoreVolume()
  }

  /** 撤销淡出, 音量回到原样 */
  private restoreVolume() {
    if (this.fade) {
      clearInterval(this.fade.timer)
      this.fade = null
    }
    if (this.ctx && this.master) {
      const g = this.master.gain
      try {
        g.cancelScheduledValues(this.ctx.currentTime)
        g.setValueAtTime(1, this.ctx.currentTime)
      } catch { /* 旧实现 */ }
      g.value = 1
    }
    if (this.element) this.element.volume = 1
  }

  /** Reader will rebuild its feed at the spoken sentence, including while the first chunk is pending. */
  prepareRestart() {
    this.halt()
  }

  /** 音色 / 倍速 / 引擎变了: 正在播放的这一块读完后, 后续按新设置重新合成 */
  invalidate(): void {
    if (this.active) this.invalidateHook?.()
  }

  // ================= 会话 =================

  private refresh() {
    this._state = !this.active ? 'idle' : this.paused ? 'paused' : this.waiting ? 'buffering' : 'playing'
  }

  private setWaiting(waiting: boolean) {
    if (this.waiting === waiting) return
    this.waiting = waiting
    this.stats?.wait(waiting)
    this.refresh()
    this.cb.onBuffering?.(waiting)
  }

  /**
   * 结束当前会话的一切 (不发 onEnd)。release: 会话真正结束 (停止 / 读完 / 出错) 时挂起 AudioContext,
   * 不占音频设备; play() 换会话时不挂起 —— 跳句等场景会在定时器里调用 play(), 不在用户手势内,
   * 部分 WebView 不允许那时再 resume。
   */
  private halt(release = false) {
    this.session++
    this.stats?.end()
    this.stats = null
    this.prefetching?.prefetcher.cancel()
    this.prefetching?.cancel?.()
    this.prefetching = null
    this.reconnecting = 0
    this.cb.onNetworkWait?.(false)
    this.restoreVolume()
    this.active = false
    this.paused = false
    this.invalidateHook = null
    this.source = null
    this.heldChunk = null
    if (this.waiting) this.setWaiting(false)
    this.ticker.clear()
    for (const clip of this.clips) this.stopClip(clip)
    this.clips = []
    this.tail = 0
    this.lastPause = null
    this.lastGain = null
    if (this.element) {
      this.element.pause()
      this.element = null
    }
    this.elementDone?.()
    if (this.systemActive) {
      this.systemActive = false
      ;(androidSpeech() ?? speechSynthesis).cancel()
    }
    if (this.ctx) this.ctx.onstatechange = null
    if (release && this.ctx?.state === 'running') this.ctx.suspend().catch(() => {})
    this.refresh()
  }

  private ensureContext() {
    if (!this.ctx && !this.webAudioOff) {
      const g = globalThis as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }
      const AC = g.AudioContext ?? g.webkitAudioContext
      if (AC) {
        try {
          this.ctx = new AC({ latencyHint: 'playback' })
        } catch {
          try { this.ctx = new AC() } catch { this.webAudioOff = true }
        }
      } else {
        this.webAudioOff = true
      }
    }
    if (this.ctx) {
      const ctx = this.ctx
      // A suspended WebView audio clock cannot reach the next scheduled clip.
      ctx.onstatechange = () => {
        if (ctx.state === 'suspended' && this.active && !this.paused && !this.webAudioOff) {
          ctx.resume().catch(() => {})
        }
      }
    }
    if (this.ctx && !this.master) {
      try {
        this.master = this.ctx.createGain()
        this.master.connect(this.ctx.destination)
      } catch { this.master = null }
    }
    if (this.ctx) {
      // 上次解码失败可能只是个别坏数据, 新会话再试 Web Audio
      this.webAudioOff = false
      this.ctx.resume().catch(() => {})
    }
  }

  private async loop(session: number) {
    const alive = () => session === this.session
    try {
      for (;;) {
        const engine = neuralEngine()
        this.stats?.engine(engine?.kind ?? 'system')
        const outcome = engine ? await this.runNeural(session, engine) : await this.runSystem(session)
        if (!alive() || outcome === 'stopped') return
        if (outcome === 'finished') break
        // 'switch': 换设置 / 神经引擎失败, 按当前设置继续
      }
      // 等最后一块播完, 句子标记都已触发
      if (!(await waitForClock(this.clock, this.tail, alive))) return
      this.ticker.tick()
      this.stats?.finish('finished')
      this.halt(true)
      this.cb.onEnd('finished')
    } catch (e) {
      if (!alive()) return
      console.error(e)
      // feed 出错 (如下一章解析失败): 已排上的先读完
      if (e instanceof FeedError) {
        if (!(await waitForClock(this.clock, this.tail, alive))) return
        this.ticker.tick()
      }
      this.stats?.failed(e instanceof FeedError ? e.cause : e)
      this.stats?.finish('error')
      this.halt(true)
      this.cb.onEnd('error', e instanceof FeedError ? e.cause : e)
    }
  }

  // ================= 神经引擎: 预取 + 无缝排期 =================

  private async runNeural(session: number, engine: NeuralEngine): Promise<RunOutcome> {
    const source = this.source!
    const rate = useSettings().ttsRate
    let switching = false
    const alive = () => session === this.session && !switching
    const pipe = PIPELINE[engine.kind]
    const rebuf = { played: 0, stalls: 0 }
    const prefetcher: ChunkPrefetcher<Prepared> = new ChunkPrefetcher<Prepared>({
      source,
      profile: engine.profile ?? CHUNK_PROFILES[engine.kind],
      ...pipe,
      rate,
      synth: chunk => this.prepare(engine, chunk, rate, () => alive() && !prefetcher.isCancelled),
      seconds: r => r.duration,
      warm: engine.warm && (chunk => {
        if (!alive() || prefetcher.isCancelled) return Promise.reject(new DOMException('aborted', 'AbortError'))
        return engine.warm!(chunk.text)
      }),
      cacheSeconds: engine.cacheSeconds,
      allowWarm: engine.allowWarm,
    })
    const hook = () => {
      switching = true
      // 正在出声的块读完; 排在它后面的、取出未播的、预取中的全部退回, 按新设置重新合成
      const back = this.dropUnstarted()
      if (this.heldChunk) back.push(...this.heldChunk.sentences)
      this.heldChunk = null
      back.push(...prefetcher.drain())
      source.unshift(back)
      // 本机语音模型: 按旧设置发出的合成马上停下, 新设置不用排在它后面
      engine.cancel?.()
    }
    this.invalidateHook = hook
    const current = { prefetcher, warms: !!engine.warm, cancel: engine.cancel }
    this.prefetching = current
    prefetcher.start()
    try {
      for (;;) {
        if (!alive()) return session === this.session ? 'switch' : 'stopped'
        // 时间线上已排够, 等播一会儿再取
        if (this.tail - this.clock() > SCHEDULE_AHEAD) {
          await waitForClock(this.clock, this.tail - SCHEDULE_AHEAD, alive)
          continue
        }
        let item: PrefetchedChunk<Prepared> | null
        try {
          item = await this.takeOrBuffer(prefetcher, alive, pipe, rebuf)
          if (item && alive()) await this.playPrepared(item, alive)
        } catch (e) {
          if (e instanceof FeedError) throw e
          if (!alive()) continue
          if (!engine.local && useSettings().ttsWaitForNetwork) {
            // A permanent API error (e.g. invalid credentials) must not trigger a voice switch.
            if (!(await waitForClock(this.clock, this.tail, alive))) continue
            throw e
          }
          this.stats?.failed(e)
          reportNeuralFailure(e)
          if (this.cb.canUseSystemSpeech?.() === false && !neuralEngine()) {
            // Finish audio already scheduled, then report the original service error.
            // Do not enter a system engine the host cannot provide.
            if (!(await waitForClock(this.clock, this.tail, alive))) continue
            throw e
          }
          switching = true
          const back = e instanceof PlaybackError ? [...e.chunk.sentences] : []
          this.heldChunk = null
          source.unshift([...back, ...prefetcher.drain()])
          return 'switch'
        }
        if (!item) {
          if (!alive()) continue
          return 'finished'
        }
      }
    } finally {
      if (this.invalidateHook === hook) this.invalidateHook = null
      if (this.prefetching === current) this.prefetching = null
      prefetcher.cancel()
      // 本机语音模型: 已经发给原生层、还在合成的那一块也停下
      engine.cancel?.()
    }
  }

  /** 取下一块; 时间线播空时还没合成好就进入缓冲 (onBuffering), 拿到后由排期处恢复 */
  private async takeOrBuffer(
    prefetcher: ChunkPrefetcher<Prepared>, alive: () => boolean, pipe: Pipeline, rebuf: { played: number; stalls: number },
  ): Promise<PrefetchedChunk<Prepared> | null> {
    const p = prefetcher.take()
    if (prefetcher.headReady()) return this.counted(p, rebuf)
    let settled = false
    const done = p.then(() => { settled = true }, () => { settled = true })
    const dry = await Promise.race([done.then(() => false), waitForClock(this.clock, this.tail, () => alive() && !settled)])
    // 稍等片刻再报缓冲, 合成恰好完成时不闪一下
    if (dry && !settled) await Promise.race([done, sleep(40)])
    const stalled = dry && alive() && !settled
    if (stalled) this.setWaiting(true)
    // 播放中途播空 (起播那一块不算): 先攒够一段再接着放
    if (!stalled || !pipe.rebuffer || !rebuf.played) return this.counted(p, rebuf)
    const item = await p
    if (!item) return null
    rebuf.stalls++
    const goal = Math.min(pipe.rebufferMax ?? pipe.rebuffer, pipe.rebuffer * 3 ** (rebuf.stalls - 1))
    try {
      while (alive() && item.result.duration + prefetcher.readySeconds() < goal && prefetcher.growing) {
        this.rebuffering = { have: item.result.duration + prefetcher.readySeconds(), need: goal }
        await Promise.race([prefetcher.changed(), sleep(500)])
      }
    } finally {
      this.rebuffering = null
    }
    rebuf.played++
    return item
  }

  private async counted(p: Promise<PrefetchedChunk<Prepared> | null>, rebuf: { played: number }) {
    const item = await p
    if (item) rebuf.played++
    return item
  }

  /** 一块的合成 + 解码 + 处理 (在预取里并发执行) */
  private async prepare(engine: NeuralEngine, chunk: ListenChunk, rate: number, alive: () => boolean): Promise<Prepared> {
    // 这一轮已经结束 (停止 / 换设置): 不再发新的合成, 免得占着引擎
    if (!alive()) throw new DOMException('aborted', 'AbortError')
    const session = this.session
    const stats = this.stats
    let started = 0
    const blob = await synthWithRetry(() => { started = performance.now(); return engine.synth(chunk.text) }, {
      failed: error => stats?.retry(error),
      active: alive,
      paused: () => this.paused,
      enabled: () => !engine.local && useSettings().ttsWaitForNetwork,
      ...onlineRetryPolicy(engine),
      delay: sleep,
      waiting: waiting => {
        if (session !== this.session) return
        this.reconnecting += waiting ? 1 : -1
        this.cb.onNetworkWait?.(this.reconnecting > 0)
      },
    })
    stats?.chunk(performance.now() - started, estimateSeconds(chunkWeight(chunk), rate), blob.size)
    if (!alive()) throw new DOMException('Stopped', 'AbortError')
    const ctx = this.ctx
    if (ctx && !this.webAudioOff && alive()) {
      try {
        return this.process(ctx, await decodeAudio(ctx, await blob.arrayBuffer()))
      } catch (e) {
        console.warn('decodeAudioData failed, falling back to <audio>', e)
        this.webAudioOff = true
      }
    }
    return { kind: 'blob', blob, duration: estimateSeconds(chunkWeight(chunk), rate) }
  }

  /** 裁掉两端静音并淡入淡出; 响度在排期时按相邻块平滑 */
  private process(ctx: AudioContext, decoded: AudioBuffer): Prepared {
    const stats = analyzeSpeech(decoded.getChannelData(0), decoded.sampleRate)
    const length = Math.max(1, stats.end - stats.start)
    const out = ctx.createBuffer(decoded.numberOfChannels, length, decoded.sampleRate)
    const fade = Math.round(decoded.sampleRate * FADE_SECONDS)
    for (let c = 0; c < decoded.numberOfChannels; c++) {
      out.getChannelData(c).set(trimAndFade(decoded.getChannelData(c), stats.start, stats.end, fade))
    }
    return { kind: 'buffer', buffer: out, duration: out.duration, stats }
  }

  private async playPrepared(item: PrefetchedChunk<Prepared>, alive: () => boolean) {
    const { chunk, result } = item
    if (result.kind === 'buffer' && this.ctx && !this.webAudioOff) {
      this.schedule(chunk, result.buffer, result.stats)
      this.setWaiting(false)
      return
    }
    this.heldChunk = chunk
    // 时间线上的音频先播完, 再停顿, 再用 <audio> 播
    const gap = gapSeconds(this.lastPause, useSettings().ttsRate)
    if (!(await waitForClock(this.clock, this.tail, alive))) return
    await sleep(gap * 1000)
    while (this.paused && alive()) await sleep(100)
    if (!alive()) return
    this.heldChunk = null
    const blob = result.kind === 'blob' ? result.blob : bufferToWav(result.buffer)
    await this.playElement(chunk, blob, result.duration, alive)
    this.lastPause = chunk.pause
  }

  /** 在时间线上紧接上一块排期, 并登记块内各句的开始时刻 */
  private schedule(chunk: ListenChunk, buffer: AudioBuffer, stats: SpeechStats) {
    const ctx = this.ctx!
    const prev = { tail: this.tail, pause: this.lastPause, gain: this.lastGain }
    const at = nextStartTime(ctx.currentTime, this.tail, gapSeconds(this.lastPause, useSettings().ttsRate))
    const gainValue = chunkGain(stats, this.lastGain)
    const src = ctx.createBufferSource()
    src.buffer = buffer
    const gain = ctx.createGain()
    gain.gain.value = gainValue
    src.connect(gain)
    gain.connect(this.master ?? ctx.destination)
    src.start(at)
    // 未在用户手势内恢复 (或被系统打断) 时时间线不走, 再试一次
    if (ctx.state === 'suspended' && !this.paused) ctx.resume().catch(() => {})
    const clip: Clip = { id: ++this.clipSeq, start: at, end: at + buffer.duration, chunk, src, gain, prev }
    src.onended = () => {
      this.disconnect(clip)
      const i = this.clips.indexOf(clip)
      if (i >= 0) this.clips.splice(i, 1)
    }
    this.clips.push(clip)
    this.tail = clip.end
    this.lastPause = chunk.pause
    this.lastGain = gainValue
    const offsets = sentenceOffsets(chunk.weights, buffer.duration)
    this.ticker.add(chunk.keys.map((key, i) => ({ at: at + offsets[i], key, clip: clip.id })), this.clock)
  }

  /** 撤下尚未开始出声的块, 返回它们的句子 (按顺序); 时间线状态回到第一块排入之前 */
  private dropUnstarted(): ListenSentence[] {
    const now = this.clock()
    const i = this.clips.findIndex(c => c.start > now + 0.01)
    if (i < 0) return []
    const dropped = this.clips.splice(i)
    for (const clip of dropped) {
      this.stopClip(clip)
      this.ticker.dropClip(clip.id)
    }
    const { prev } = dropped[0]
    this.tail = prev.tail
    this.lastPause = prev.pause
    this.lastGain = prev.gain
    return dropped.flatMap(c => c.chunk.sentences)
  }

  private stopClip(clip: Clip) {
    clip.src.onended = null
    try { clip.src.stop() } catch { /* 未开始 / 已结束 */ }
    this.disconnect(clip)
  }

  private disconnect(clip: Clip) {
    try {
      clip.src.disconnect()
      clip.gain.disconnect()
    } catch { /* 已断开 */ }
  }

  /** <audio> 回退: 播一块, 按 audio.currentTime 触发句子; 结束 / 被停止时返回 */
  private playElement(chunk: ListenChunk, blob: Blob, estimated: number, alive: () => boolean): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const url = URL.createObjectURL(blob)
      const audio = new Audio(url)
      if (this.fade) audio.volume = this.fadeVolume()
      this.element = audio
      const clock = () => audio.currentTime
      let marked = false
      const mark = () => {
        if (marked) return
        marked = true
        const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : estimated
        const offsets = sentenceOffsets(chunk.weights, duration)
        this.ticker.add(chunk.keys.map((key, i) => ({ at: offsets[i], key, clip: 0 })), clock)
      }
      const done = (error?: unknown) => {
        URL.revokeObjectURL(url)
        if (this.element === audio) this.element = null
        if (this.elementDone === finish) this.elementDone = null
        if (error && alive()) reject(new PlaybackError(chunk, String(error)))
        else {
          if (alive()) this.ticker.tick()
          resolve()
        }
      }
      const finish = () => done()
      this.elementDone = finish
      audio.onloadedmetadata = mark
      audio.onplaying = mark
      audio.onended = finish
      audio.onerror = () => done(audio.error?.message || 'audio error')
      this.setWaiting(false)
      audio.play().catch(e => done(e))
    })
  }

  // ================= 系统语音 =================

  private async runSystem(session: number): Promise<RunOutcome> {
    if (this.cb.canUseSystemSpeech?.() === false) throw new Error('System speech is unavailable on this device')
    const source = this.source!
    const settings = useSettings()
    const alive = () => session === this.session
    let invalidated = false
    /** 本轮已主动 cancel, 之后的 utterance 事件都不处理 */
    let dead = false
    const live = () => alive() && !dead
    let wake: (() => void) | null = null
    const notify = () => {
      const w = wake
      wake = null
      w?.()
    }
    const hook = () => {
      invalidated = true
      notify()
    }
    this.invalidateHook = hook

    interface Pending { s: ListenSentence; started: boolean }
    const queue: Pending[] = []
    let failure: Error | undefined
    let voice: SpeechSynthesisVoice | undefined
    let voicePicked = false
    const cancelQueued = () => {
      dead = true
      ;(androidSpeech() ?? speechSynthesis).cancel()
      this.systemActive = false
      source.unshift(queue.map(q => q.s))
      queue.length = 0
    }
    const remove = (item: Pending) => {
      const i = queue.indexOf(item)
      if (i >= 0) queue.splice(i, 1)
    }
    const speakOne = (s: ListenSentence) => {
      const item: Pending = { s, started: false }
      const start = () => {
        if (item.started || !live()) return
        item.started = true
        this.setWaiting(false)
        this.stats?.sentence()
        this.cb.onSentenceStart(s.key)
      }
      const done = () => {
        if (!live()) return
        start()
        this.stats?.sentenceDone()
        remove(item)
        // 换设置: 这一句读完就撤下浏览器里已排队的旧设置句子
        if (invalidated) cancelQueued()
        notify()
      }
      const failed = (error: string) => {
        if (!live()) return
        failure = new Error('System speech failed: ' + error)
        cancelQueued()
        notify()
      }
      queue.push(item)
      this.systemActive = true
      const android = androidSpeech()
      if (android) {
        if (this.paused) android.pause()
        android.enqueue(s.text, voice?.name ?? '', voice?.lang || (/[一-鿿]/.test(s.text) ? 'zh-CN' : 'en-US'),
          settings.ttsRate, start, result => result === 'done' ? done() : failed(result === 'cancelled' ? 'canceled' : 'error'))
        return
      }
      const u = new SpeechSynthesisUtterance(s.text)
      if (voice) { u.voice = voice; u.lang = voice.lang }
      u.rate = settings.ttsRate
      u.onstart = start
      u.onend = done
      u.onerror = e => failed(e.error)
      speechSynthesis.speak(u)
      if (this.paused) (androidSpeech() ?? speechSynthesis).pause()
    }

    try {
      // 神经语音已排上时间线的部分先播完
      if (!(await waitForClock(this.clock, this.tail, () => alive() && !invalidated))) {
        return alive() ? 'switch' : 'stopped'
      }
      let ended = false
      for (;;) {
        if (!alive()) return 'stopped'
        if (invalidated) {
          // 正在读的一句读完再切换 (onend 里撤下其余); 还没开始读就直接撤下
          if (!dead && queue.some(q => q.started)) {
            await new Promise<void>(resolve => { wake = resolve })
            continue
          }
          if (!dead) cancelQueued()
          return 'switch'
        }
        if (failure) throw failure
        while (queue.length < SYSTEM_AHEAD && !ended && !invalidated && !failure) {
          const s = await source.next(() => !live() || invalidated)
          if (s === undefined || failure) break
          if (s === null) {
            ended = true
            break
          }
          if (!voicePicked) {
            voice = await pickVoice(settings.ttsVoice, s.text)
            voicePicked = true
            if (!alive() || invalidated) {
              source.unshift([s])
              break
            }
          }
          speakOne(s)
        }
        if (!alive()) return 'stopped'
        if (failure) throw failure
        if (invalidated) continue
        if (!queue.length && ended) return 'finished'
        await new Promise<void>(resolve => { wake = resolve })
      }
    } finally {
      if (this.invalidateHook === hook) this.invalidateHook = null
      if (live() && queue.length) cancelQueued()
      if (alive()) this.systemActive = false
    }
  }
}

/** The voice itself only for system speech: it names the engine's voice, never something the reader typed */
function listenDetails() {
  const s = useSettings()
  const cloud = s.ttsEngine === 'cloud' ? s.cloudTtsProvider : undefined
  return {
    chosen: s.ttsEngine,
    service: cloud,
    region: cloud === 'mimo' ? s.mimoRegion : cloud === 'bailian' ? s.bailianRegion : cloud === 'minimax' ? s.minimaxRegion : undefined,
    systemEngine: s.ttsEngine === 'system' ? systemEngine() : undefined,
    voice: s.ttsEngine === 'system' ? s.ttsVoice || 'auto' : undefined,
    rate: s.ttsRate,
    waitForNetwork: s.ttsWaitForNetwork,
  }
}

function decodeAudio(ctx: AudioContext, data: ArrayBuffer): Promise<AudioBuffer> {
  // 旧 WebKit 只有回调形式
  return new Promise((resolve, reject) => {
    const p = ctx.decodeAudioData(data, resolve, reject) as Promise<AudioBuffer> | undefined
    p?.then(resolve, reject)
  })
}

/** 已解码的块 (仅在解码成功后 Web Audio 又被关掉时) 转回 16-bit WAV 交给 <audio> */
function bufferToWav(buffer: AudioBuffer): Blob {
  const data = buffer.getChannelData(0)
  const view = new DataView(new ArrayBuffer(44 + data.length * 2))
  const text = (offset: number, s: string) => { for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i)) }
  text(0, 'RIFF')
  view.setUint32(4, 36 + data.length * 2, true)
  text(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, buffer.sampleRate, true)
  view.setUint32(28, buffer.sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  text(36, 'data')
  view.setUint32(40, data.length * 2, true)
  for (let i = 0; i < data.length; i++) view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, data[i])) * 0x7fff, true)
  return new Blob([view.buffer], { type: 'audio/wav' })
}

/**
 * 不播放, 只把后面的内容提前合成进本机语音的缓存 (存在硬盘上, 2026-12-12 用户要求「后台运行缓存」)。
 * 分块与 ListenPlayer 从同一位置起播时完全相同, 之后从这里开始听, 每一块都直接读缓存。
 * 开始听书前要 stop() (引擎让给播放); 已缓存的保留。
 */
export class AheadCache {
  private prefetcher: ChunkPrefetcher<never> | null = null
  private cancelEngine: (() => void) | undefined
  private target = 0
  private onChange: () => void

  /** onChange: 进度变了 (含结束) */
  constructor(onChange: () => void) {
    this.onChange = onChange
  }

  /** 当前设置下的语音能提前缓存才开始 (本机语音), 返回是否开始了 */
  start(feed: ListenFeed): boolean {
    this.stop()
    const engine = neuralEngine()
    if (!engine?.warm || !engine.cacheSeconds) return false
    const warm = engine.warm
    this.target = engine.cacheSeconds
    const prefetcher: ChunkPrefetcher<never> = new ChunkPrefetcher<never>({
      source: new SentenceSource(feed),
      profile: engine.profile ?? CHUNK_PROFILES[engine.kind],
      // 播放点附近一块也不留在内存: 全部只进缓存
      concurrency: 1, lookaheadSeconds: 0, maxChunks: 0,
      rate: useSettings().ttsRate,
      synth: () => Promise.reject(new Error('cache only')),
      seconds: () => 0,
      warm: chunk => prefetcher.isCancelled ? Promise.reject(new DOMException('aborted', 'AbortError')) : warm(chunk.text),
      cacheSeconds: this.target,
      allowWarm: engine.allowWarm,
    })
    this.prefetcher = prefetcher
    this.cancelEngine = engine.cancel
    prefetcher.start()
    this.onChange()
    void this.watch(prefetcher, engine.allowWarm)
    return true
  }

  /** 每秒报一次进度, 合成完就结束 (sleep 在安卓后台由原生层推进, 见 pumpListenTimers) */
  private async watch(prefetcher: ChunkPrefetcher<never>, allowWarm?: () => boolean) {
    while (this.prefetcher === prefetcher) {
      await sleep(1000)
      if (this.prefetcher !== prefetcher) return
      // 手机发热时先歇着，凉下来接着缓存
      const cool = allowWarm?.() !== false
      if (cool) prefetcher.start()
      if (cool && !prefetcher.growing) {
        this.done = prefetcher.cachedSeconds()
        this.prefetcher = null
      }
      this.onChange()
    }
  }

  /** 停下 (正在合成的那块也放弃); 已缓存的保留 */
  stop(): void {
    const prefetcher = this.prefetcher
    if (!prefetcher) return
    this.done = prefetcher.cachedSeconds()
    this.prefetcher = null
    prefetcher.cancel()
    this.cancelEngine?.()
    this.onChange()
  }

  /** 最近一次缓存完的秒数 (没缓存过为 0) */
  done = 0

  get running(): boolean { return !!this.prefetcher }

  /** 已缓存 / 目标 (秒) */
  get progress(): { cached: number; target: number } {
    return { cached: this.prefetcher?.cachedSeconds() ?? this.done, target: this.target }
  }
}
