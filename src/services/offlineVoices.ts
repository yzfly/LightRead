/**
 * 离线语音 (本机语音 QwenTTS) 的音色目录: 听书面板按它列出音色, 设置里的 qwenVoice 存的是 id。
 * 目录本身是 services/localVoiceCore.ts 的 QWEN_VOICE_CATALOG。
 */
import { QWEN_VOICE_CATALOG } from './localVoiceCore.ts'

export interface OfflineVoice {
  id: string
  gender: 'female' | 'male'
  /** 文案 key: 名字, 以及一句话的特点 */
  nameKey: string
  descKey?: string
  default?: boolean
  /** 读得好的语言 (localVoiceCore 的 reads); 只有一种时界面标「只读中文」等 —— 遇到别的语言会换成别的音色读 */
  reads?: readonly string[]
}

/** 每种性别先列几个 (其余点「更多」) */
export const OFFLINE_VOICE_VISIBLE_PER_GENDER = 3

export const OFFLINE_VOICES: readonly OfflineVoice[] = QWEN_VOICE_CATALOG

/** 设置里存的 id 对应的音色; 目录里没有的 id (旧版本、别的设备同步来的) 用默认音色 */
export function offlineVoiceOf(id: string, voices: readonly OfflineVoice[] = OFFLINE_VOICES): OfflineVoice {
  return voices.find(v => v.id === id) ?? voices.find(v => v.default) ?? voices.find(v => v.gender === 'female') ?? voices[0]
}

/** 面板里的两节: 女声 / 男声, 默认音色排在它那一节最前, 其余按目录次序 */
export function offlineVoiceGroups(voices: readonly OfflineVoice[] = OFFLINE_VOICES): Record<'female' | 'male', OfflineVoice[]> {
  const of = (gender: OfflineVoice['gender']) => voices
    .filter(v => v.gender === gender)
    .sort((a, b) => Number(!!b.default) - Number(!!a.default))
  return { female: of('female'), male: of('male') }
}

/** 收起时列出的: 前 3 个, 正在用的音色不在其中时补在后面 */
export function visibleOfflineVoices<T extends { id: string }>(rows: readonly T[], currentId: string): T[] {
  const shown = rows.slice(0, OFFLINE_VOICE_VISIBLE_PER_GENDER)
  const current = rows.find(r => r.id === currentId)
  return current && !shown.includes(current) ? [...shown, current] : shown
}

/** 「提前缓存」的预设分钟数 (设置 offlineCacheMinutes; 远处的存在硬盘上, 1 小时约 170 MB); 其他时长用「自定义」 */
export const OFFLINE_CACHE_MINUTES = [5, 15, 30, 60] as const
/** 自定义时长的范围 (分钟): 3 小时约 510 MB, 原生缓存目录上限 1 GB (speech_cache.rs) */
export const OFFLINE_CACHE_MIN = 1
export const OFFLINE_CACHE_MAX = 180

/** 输入的分钟数取整并限制在范围内; 不是数字时返回 null */
export function clampCacheMinutes(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number(String(value ?? '').trim())
  if (!Number.isFinite(n) || String(value ?? '').trim() === '') return null
  return Math.min(OFFLINE_CACHE_MAX, Math.max(OFFLINE_CACHE_MIN, Math.round(n)))
}

/** 选项的文案: 不到 1 小时按分钟, 整小时按小时 */
export function offlineCacheLabel(minutes: number, tr: (key: string, params?: Record<string, string | number>) => string): string {
  return minutes % 60 === 0 ? tr('tts.offlineCacheHours', { n: minutes / 60 }) : tr('tts.offlineCacheMinutes', { n: minutes })
}

/** 只读一种语言的音色: 「只读中文」等提示 (读别的语言时换成同性别里读得好的音色, 见 qwenVoiceFor); 否则空 */
export function offlineVoiceLimit(v: OfflineVoice, tr: (key: string, params?: Record<string, string | number>) => string): string {
  return v.reads?.length === 1 ? tr('localVoice.onlyReads', { lang: tr(`localVoice.langName.${v.reads[0]}`) }) : ''
}
