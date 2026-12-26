import { onlineRetryPolicy, synthWithRetry } from '../../services/listenRecovery.ts'
import { sleep } from '../../services/audioQueue.ts'
/**
 * 听书引擎: 基于系统语音 (Web Speech API), 离线可用.
 * 中文优先: 自动匹配中文音色, 音色列表中文置顶.
 * macOS 可在 系统设置 > 辅助功能 > 朗读内容 中下载更高质量音色.
 */

import { allowBackgroundSynthesis } from './listenKeepAlive.ts'
import { androidSpeech, nativeTts } from '../../services/androidSpeech.ts'
export const systemSpeechAvailable = () => Boolean(nativeTts()?.available?.()) || (typeof speechSynthesis !== 'undefined' && typeof SpeechSynthesisUtterance !== 'undefined')

let voicesReady: Promise<SpeechSynthesisVoice[]> | null = null

/** 部分平台 getVoices 首次调用为空, 需等 voiceschanged */
export function getVoices(): Promise<SpeechSynthesisVoice[]> {
  const native = nativeTts()
  if (native?.available?.()) {
    try {
      const rows = JSON.parse(native.voices?.() || '[]') as { name: string; lang: string }[]
      return Promise.resolve(rows.map(v => ({ name: v.name, lang: v.lang, voiceURI: v.name, localService: true, default: false } as SpeechSynthesisVoice)))
    } catch { return Promise.resolve([]) }
  }
  if (!systemSpeechAvailable()) return Promise.resolve([])
  if (!voicesReady) {
    voicesReady = new Promise(resolve => {
      const load = () => speechSynthesis.getVoices()
      const now = load()
      if (now.length) return resolve(now)
      const timer = setTimeout(() => resolve(load()), 1500)
      speechSynthesis.addEventListener('voiceschanged', () => { clearTimeout(timer); resolve(load()) }, { once: true })
    })
  }
  return voicesReady
}

/** 中文置顶排序 (zh-CN > zh-TW/HK > 其他), 供音色下拉 */
export async function listVoicesSorted(): Promise<SpeechSynthesisVoice[]> {
  const voices = await getVoices()
  const weight = (v: SpeechSynthesisVoice) =>
    v.lang.startsWith('zh-CN') || v.lang.startsWith('zh_CN') ? 0
      : v.lang.startsWith('zh') ? 1
        : v.lang.startsWith('en') ? 2 : 3
  return [...voices].sort((a, b) => weight(a) - weight(b) || a.name.localeCompare(b.name))
}

/** 按用户选择或文本语言自动挑选音色 */
export async function pickVoice(
  preferredName: string,
  sampleText: string,
): Promise<SpeechSynthesisVoice | undefined> {
  const voices = await getVoices()
  if (preferredName) {
    const chosen = voices.find(v => v.name === preferredName)
    if (chosen) return chosen
  }
  const isChinese = /[一-鿿]/.test(sampleText)
  const lang = isChinese ? 'zh' : 'en'
  return voices.find(v => v.lang.replace('_', '-').startsWith(`${lang}-CN`))
    ?? voices.find(v => v.lang.startsWith(lang))
    ?? voices[0]
}

export interface SpeakOptions {
  voice?: SpeechSynthesisVoice
  rate: number
}

/** 用户取消与引擎错误分开处理，失败不能当作已经读完。 */
export function speak(text: string, opts: SpeakOptions): Promise<'end' | 'cancelled'> {
  const android = androidSpeech()
  if (android) {
    return new Promise((resolve, reject) => android.enqueue(text, opts.voice?.name || '',
      opts.voice?.lang || (/[一-鿿]/.test(text) ? 'zh-CN' : 'en-US'), opts.rate, () => {}, result => {
        if (result === 'error') reject(new Error(t('tts.systemUnsupported')))
        else resolve(result === 'done' ? 'end' : 'cancelled')
      }))
  }
  if (!systemSpeechAvailable()) return Promise.reject(new Error(t('tts.systemUnsupported')))
  return new Promise((resolve, reject) => {
    const utterance = new SpeechSynthesisUtterance(text)
    if (opts.voice) { utterance.voice = opts.voice; utterance.lang = opts.voice.lang }
    utterance.rate = opts.rate
    utterance.onend = () => resolve('end')
    utterance.onerror = e => {
      if (e.error === 'canceled' || e.error === 'interrupted') resolve('cancelled')
      else reject(new Error('System speech failed: ' + e.error))
    }
    speechSynthesis.speak(utterance)
  })
}

export function stopSpeaking() {
  androidSpeech()?.cancel()
  if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel()
}

export function pauseSpeaking() {
  androidSpeech()?.pause()
  if (typeof speechSynthesis !== 'undefined') speechSynthesis.pause()
}

export function resumeSpeaking() {
  androidSpeech()?.resume()
  if (typeof speechSynthesis !== 'undefined') speechSynthesis.resume()
}

/** foliate TTS 产出的 SSML → 纯文本 */
export function ssmlToText(ssml: string): string {
  const doc = new DOMParser().parseFromString(ssml, 'application/xml')
  return (doc.documentElement?.textContent ?? '').replace(/\s+/g, ' ').trim()
}

// ================= 引擎调度 =================
import { useSettings } from '../../stores/settings.ts'
import { toast } from '../../services/toast.ts'
import { t } from '../../i18n/index.ts'
import {
  edgeAvailable, edgePause, edgeResume, edgeStop, edgeSynthesize, playAudio,
} from '../../services/edgeTts.ts'
import { cloudChunkProfile, cloudErrorCode, cloudErrorTextKey, cloudSignature, cloudSynthesize, customServiceUnproven, isTransientCloudError } from '../../services/cloudTts.ts'
import type { ChunkProfile } from '../../services/listenPlan.ts'
import { cancelLocalSpeech, isLocalLlmCrash, localSpeak, localWarm, localVoiceModelId, localVoiceOffered, localVoiceReady, refreshLocalLlm } from '../../services/localLlm.ts'
import { offeredTtsEngine } from '../../services/retiredKokoro.ts'
import { offlineVoiceOf } from '../../services/offlineVoices.ts'
import { prepareSpeech } from '../../services/speechText.ts'
import { loadZhConverter } from '../../services/zhConvert.ts'
import { logEvent } from '../../services/diagnostics.ts'
import { speechLang, qwenVoiceFor } from '../../services/localVoiceCore.ts'

/** 神经引擎失败后本次朗读改用系统语音；下次开始时重试用户选择的音色 */
let fallback: 'system' | null = null
// 停止期间后台合成可能仍在运行；完成后不得重新开始播放。
let speechGeneration = 0
export const resetEdgeFailure = () => { fallback = null }

/**
 * 离线合成切块: 先按句切, 再把短句合并到 maxLen 以内; 超长句按逗号/空白再切, 最后硬切.
 * 整段一次合成要等全部推理完才有声音, 切块后第一句合成完即可播放, 其余句子边播边合成.
 */
export function splitSpeechText(text: string, maxLen = 80): string[] {
  const sentences: string[] = []
  let buf = ''
  const chars = Array.from(text)
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]
    buf += ch
    const next = chars[i + 1]
    const terminal = /[。！？!?…；;\n]/.test(ch) || (ch === '.' && (next === undefined || /\s/.test(next)))
    if (!terminal) continue
    // 吞掉紧随的同类标点、右引号/括号和空白, 让它们留在本句末尾
    while (i + 1 < chars.length && /[。！？!?…；;.\s"'”’」』）)\]]/.test(chars[i + 1])) buf += chars[++i]
    sentences.push(buf)
    buf = ''
  }
  if (buf) sentences.push(buf)

  const pieces: string[] = []
  for (const sentence of sentences) {
    if (sentence.length <= maxLen) { pieces.push(sentence); continue }
    let rest = sentence
    while (rest.length > maxLen) {
      const head = rest.slice(0, maxLen)
      let cut = -1
      for (const re of [/[，,、：:）)]/g, /\s/g]) {
        for (const m of head.matchAll(re)) if (m.index! + 1 >= maxLen * 0.3) cut = m.index! + 1
        if (cut > 0) break
      }
      if (cut <= 0) cut = maxLen
      pieces.push(rest.slice(0, cut))
      rest = rest.slice(cut)
    }
    if (rest) pieces.push(rest)
  }

  // 首块合并上限减半: 开始/跳转后尽快出声, 后续块在播放期间合成
  const chunks: string[] = []
  for (const piece of pieces) {
    const last = chunks.length - 1
    const limit = last === 0 ? Math.ceil(maxLen / 2) : maxLen
    if (last >= 0 && chunks[last].length + piece.length <= limit) chunks[last] += piece
    else chunks.push(piece)
  }
  return chunks.map(c => c.trim()).filter(c => /[\p{L}\p{N}]/u.test(c))
}

export interface NeuralEngine {
  /** qwenPhone: 本机语音 (libqtts.so), 分块与预取见 listenPlan 的 CHUNK_PROFILES.qwenPhone */
  kind: 'edge' | 'cloud' | 'qwenPhone'
  /** 这次朗读结束: 放弃已发出、还没合成完的请求 (本机语音模型用) */
  cancel?: () => void
  synth: (text: string) => Promise<Blob>
  /** 本机语音: 只合成进硬盘上的缓存, 返回时长 (秒); 提前缓存远处的块用 (localLlm.ts 的 localWarm) */
  warm?: (text: string) => Promise<number>
  /** 提前缓存多少秒 (设置里的 offlineCacheMinutes) */
  cacheSeconds?: number
  allowWarm?: () => boolean
  /** 离线引擎: 单线程推理, 合成请求串行排队并按句切块 */
  local: boolean
  /** 失败后值得重试一次 (网络抖动、限流) */
  retryable?: (error: unknown) => boolean
  /** 自填的服务还没成功过一次：连不上按配置错误处理，不无限等网络 */
  unproven?: () => boolean
  /** 分块尺寸不用 CHUNK_PROFILES[kind] 时给出 (单次请求字数上限更小的 API 服务商) */
  profile?: ChunkProfile
}

/**
 * 送去离线语音的那份文字: 数字、日期、单位写成读得出来的字, 去掉脚注号和分隔线, 中文繁体转简体
 * (services/speechText.ts; 0.6B 不会读这些, 评测见 docs/local-models.md)。高亮与进度仍按原文
 */
async function speakable(text: string, lang: ReturnType<typeof speechLang>): Promise<string> {
  const toSimplified = lang === 'zh' ? await loadZhConverter('t2s').catch(() => undefined) : undefined
  return prepareSpeech(text, lang, { toSimplified }) || text
}

/** 当前设置下的神经合成器 (在线 / API / 本机语音); 不可用或本次会话已失败返回 null (用系统语音) */
export function neuralEngine(): NeuralEngine | null {
  const settings = useSettings()
  if (fallback) return null
  // 设置里还存着已去掉的 Kokoro 时 (App.vue 改写之前的一瞬间), 按同一条规则朗读
  const kind = offeredTtsEngine(settings.ttsEngine, localVoiceOffered())
  if (kind === 'edge' && edgeAvailable()) {
    return { kind: 'edge', local: false, synth: text => edgeSynthesize(text, settings.edgeVoice, settings.ttsRate) }
  }
  if (kind === 'cloud' && edgeAvailable()) {
    return {
      kind: 'cloud',
      local: false,
      retryable: isTransientCloudError,
      unproven: () => customServiceUnproven(settings),
      profile: cloudChunkProfile(settings),
      synth: text => cloudSynthesize(settings, text, settings.ttsRate),
    }
  }
  if (kind === 'qwen' && edgeAvailable()) {
    // 本机语音模型: 没下载、带不动、实测跟不上朗读或因闪退停用时, 自动改用在线语音 (设置不变, 条件恢复后自动用回)
    if (!localVoiceReady()) return { kind: 'edge', local: false, synth: text => edgeSynthesize(text, settings.edgeVoice, settings.ttsRate) }
    // 只取消这个引擎对象自己发出的请求: 下一次朗读是新的对象, 不会被上一次的收尾误伤
    const pending = new Set<number>()
    // 合成与提前缓存共用: 整理文字、挑音色, 登记请求号以便取消
    const onDevice = <R>(text: string, run: (spoken: string, opts: Parameters<typeof localSpeak>[1]) => Promise<R>): Promise<R> => {
      let request = 0
      const lang = speechLang(text)
      return speakable(text, lang).then(spoken => run(spoken, {
        model: localVoiceModelId(),
        lang,
        voice: qwenVoiceFor(offlineVoiceOf(settings.qwenVoice).id, lang),
        rate: settings.ttsRate,
        onRequest: id => { request = id; pending.add(id) },
      })).finally(() => { pending.delete(request) })
    }
    return {
      kind: 'qwenPhone',
      local: true,
      synth: text => onDevice(text, localSpeak),
      warm: text => onDevice(text, localWarm),
      cacheSeconds: settings.offlineCacheMinutes * 60,
      allowWarm: allowBackgroundSynthesis,
      cancel: () => {
        for (const id of pending) cancelLocalSpeech(id)
        pending.clear()
      },
    }
  }
  return null
}

// 原生命令在连接、传输和超时时区分错误；解码 / 播放失败另行报告。
export function listenErrorKey(error: unknown): string {
  const code = cloudErrorCode(error)
  if (code) return cloudErrorTextKey(code, useSettings().cloudTtsProvider)
  const message = error instanceof Error ? error.message : String(error)
  return /^(连接语音服务失败|连接语音服务超时|发送配置失败|发送合成请求失败|接收音频失败)/.test(message)
    ? 'tts.onlineConnectionFailed' : 'tts.error'
}

/** 神经引擎出错: 本次朗读改用系统语音 */
export function reportNeuralFailure(error: unknown) {
  console.error(error)
  if (fallback) return
  if (useSettings().ttsEngine === 'qwen') {
    logEvent('warn', 'local-voice', 'phone voice failed', error)
    if (isLocalLlmCrash(error)) {
      // 原生层已停用本机语音模型; 刷新状态后 neuralEngine 改用在线语音
      void refreshLocalLlm()
      toast(t('tts.qwenCrashedPaused'), 'error', 8000)
      return
    }
  }
  fallback = 'system'
  const cloudCode = cloudErrorCode(error)
  if (cloudCode) {
    toast(t(cloudErrorTextKey(cloudCode, useSettings().cloudTtsProvider)), 'error', 6000)
    return
  }
  toast(t(systemSpeechAvailable() ? 'tts.neuralUnavailable' : 'tts.neuralUnavailableNoFallback'), 'error', 6000)
}

// ---- 合成队列 / 预取缓存 ----
// 离线推理在 Rust 侧共用一个引擎 (单把锁), 并发请求只会抢锁且顺序不定.
// 这里在前端串行排队: 当前段的句子优先于预取的后续段, 先请求的先合成;
// 停止时丢弃尚未开始的请求, 不让过期预取占住引擎.
class SpeechCancelled extends Error {}

interface SynthJob {
  priority: number
  seq: number
  start: () => void
  cancel: () => void
}

interface CacheEntry {
  promise: Promise<Blob>
  /** 仍在排队 (未开始) 的任务; 被当前段再次请求时提升优先级 */
  job?: SynthJob
}

const queue: SynthJob[] = []
let activeJob: SynthJob | null = null
let jobSeq = 0
let pumpScheduled = false

function pump() {
  if (activeJob || !queue.length) return
  let best = 0
  for (let i = 1; i < queue.length; i++) {
    const a = queue[i]
    const b = queue[best]
    if (a.priority < b.priority || (a.priority === b.priority && a.seq < b.seq)) best = i
  }
  const [job] = queue.splice(best, 1)
  activeJob = job
  job.start()
}

/** 同一轮同步代码里的请求先全部入队再挑选, 预取与当前段的调用顺序不影响合成顺序 */
function schedulePump() {
  if (pumpScheduled) return
  pumpScheduled = true
  queueMicrotask(() => {
    pumpScheduled = false
    pump()
  })
}

function enqueue(engine: NeuralEngine, text: string, priority: number): CacheEntry {
  const entry = {} as CacheEntry
  entry.promise = new Promise<Blob>((resolve, reject) => {
    const job: SynthJob = {
      priority,
      seq: jobSeq++,
      start() {
        entry.job = undefined
        engine.synth(text).then(resolve, reject).finally(() => {
          if (activeJob === job) activeJob = null
          schedulePump()
        })
      },
      cancel() {
        entry.job = undefined
        reject(new SpeechCancelled())
      },
    }
    entry.job = job
    queue.push(job)
  })
  schedulePump()
  return entry
}

const synthCache = new Map<string, CacheEntry>()
const MAX_CACHE = 32
const cacheKey = (engine: NeuralEngine, text: string) => {
  const s = useSettings()
  return `${engine.kind}|${s.edgeVoice}|${s.ttsRate}|${s.ttsEngine === 'cloud' ? cloudSignature(s) : ''}|${engine.kind === 'qwenPhone' ? s.qwenVoice : ''}|${text}`
}

/** 取 (或发起) 一块文本的合成; priority 越小越先合成 */
function requestSynth(engine: NeuralEngine, text: string, priority: number): CacheEntry {
  const key = cacheKey(engine, text)
  let entry = synthCache.get(key)
  if (entry) {
    if (entry.job && entry.job.priority > priority) entry.job.priority = priority
    return entry
  }
  if (engine.local) {
    entry = enqueue(engine, text, priority)
  } else {
    // 在线引擎走网络, 可并发, 不排队
    entry = { promise: engine.synth(text) }
  }
  // 预取的结果可能没人 await (停止/跳转), 避免未处理的 rejection
  entry.promise.catch(() => {
    if (synthCache.get(key) === entry) synthCache.delete(key)
  })
  synthCache.set(key, entry)
  if (synthCache.size > MAX_CACHE) {
    const first = synthCache.keys().next().value
    if (first !== undefined) synthCache.delete(first)
  }
  return entry
}

function speechParts(engine: NeuralEngine, text: string): string[] {
  if (engine.kind === 'cloud') return splitSpeechText(text, 400)
  return engine.local ? splitSpeechText(text) : [text]
}

/** 预取最多的切块数: 足够覆盖下一段开头, 又不至于为可能被跳过的段落占满引擎 */
const PREFETCH_PARTS = 2

/**
 * 预取后续段落的合成结果 (消除段间停顿).
 * distance 为与当前段的距离 (1 = 下一段), 距离越远越晚合成, 始终排在当前段之后.
 */
export function prefetchSpeech(text: string, distance = 1) {
  const engine = neuralEngine()
  if (!engine || !text) return
  for (const part of speechParts(engine, text).slice(0, PREFETCH_PARTS)) {
    requestSynth(engine, part, Math.max(1, distance))
  }
}

// ---- 暂停: 切块之间 (没有正在播放的音频) 也要停住 ----
let paused = false
let resumeWaiters: (() => void)[] = []
function waitWhileSpeechPaused(): Promise<void> {
  if (!paused) return Promise.resolve()
  return new Promise(resolve => resumeWaiters.push(resolve))
}
function releasePause() {
  paused = false
  const waiters = resumeWaiters
  resumeWaiters = []
  for (const resolve of waiters) resolve()
}

/** PDF 按整段分块朗读。网络恢复时只重试尚未读出的块。 */
export async function speakText(text: string, waiting: (offline: boolean) => void = () => {}): Promise<'end' | 'cancelled'> {
  const generation = speechGeneration
  const settings = useSettings()
  const engine = neuralEngine()
  let remaining = text
  if (engine) {
    // 同步发起本段全部切块的合成 (优先级 0), 第一块到手即播放, 其余边播边合成
    const parts = speechParts(engine, text)
    const entries = parts.map(part => requestSynth(engine, part, 0))
    let index = 0
    try {
      for (; index < parts.length; index++) {
        const initial = entries[index].promise
        let first = true
        const blob = !engine.local
          ? await synthWithRetry(() => {
              if (!first) return engine.synth(parts[index])
              first = false
              return initial
            }, {
              ...onlineRetryPolicy(engine),
              enabled: () => settings.ttsWaitForNetwork,
              active: () => generation === speechGeneration,
              paused: () => paused,
              delay: sleep,
              waiting,
            })
          : await initial
        synthCache.delete(cacheKey(engine, parts[index]))
        if (generation !== speechGeneration) return 'cancelled'
        await waitWhileSpeechPaused()
        if (generation !== speechGeneration) return 'cancelled'
        const result = await playAudio(blob)
        if (result === 'cancelled' || generation !== speechGeneration) return 'cancelled'
      }
      return 'end'
    } catch (e) {
      if (generation !== speechGeneration || e instanceof SpeechCancelled) return 'cancelled'
      if (!engine.local && settings.ttsWaitForNetwork) throw e
      reportNeuralFailure(e)
      remaining = parts.slice(index).join(' ') || text
      if (!systemSpeechAvailable()) throw e
    }
  }
  const voice = await pickVoice(settings.ttsVoice, remaining)
  if (generation !== speechGeneration) return 'cancelled'
  return speak(remaining, { voice: voice as SpeechSynthesisVoice, rate: settings.ttsRate })
}

export function pauseSpeech() {
  paused = true
  edgePause()
  pauseSpeaking()
}

export function resumeSpeech() {
  releasePause()
  edgeResume()
  resumeSpeaking()
}

export function stopSpeech() {
  speechGeneration++
  edgeStop()
  stopSpeaking()
  // 未开始的合成直接丢弃; 正在推理的一块无法中断, 让新会话不必排在它后面 (Rust 侧锁会串行)
  for (const job of queue.splice(0)) job.cancel()
  activeJob = null
  synthCache.clear()
  releasePause()
}
