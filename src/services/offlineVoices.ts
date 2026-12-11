/**
 * 离线语音 (本机语音 QwenTTS) 的音色目录: 听书面板按它列出音色, 设置里的 qwenVoice 存的是 id。
 * 目录本身是 services/localVoiceCore.ts 的 QWEN_VOICE_CATALOG (Qwen3-TTS 官方预置音色, 每种性别最多 6 个)。
 */
import { QWEN_VOICE_CATALOG } from './localVoiceCore.ts'

export interface OfflineVoice {
  id: string
  gender: 'female' | 'male'
  /** 文案 key: 名字, 以及一句话的特点 */
  nameKey: string
  descKey?: string
  default?: boolean
}

export const OFFLINE_VOICE_MAX_PER_GENDER = 6

export const OFFLINE_VOICES: readonly OfflineVoice[] = QWEN_VOICE_CATALOG

/** 设置里存的 id 对应的音色; 目录里没有的 id (旧版本、别的设备同步来的) 用默认音色 */
export function offlineVoiceOf(id: string, voices: readonly OfflineVoice[] = OFFLINE_VOICES): OfflineVoice {
  return voices.find(v => v.id === id) ?? voices.find(v => v.default) ?? voices.find(v => v.gender === 'female') ?? voices[0]
}

/** 面板里的两节: 女声 / 男声, 每节最多 6 个, 默认音色排在它那一节最前 */
export function offlineVoiceGroups(voices: readonly OfflineVoice[] = OFFLINE_VOICES): Record<'female' | 'male', OfflineVoice[]> {
  const of = (gender: OfflineVoice['gender']) => voices
    .filter(v => v.gender === gender)
    .sort((a, b) => Number(!!b.default) - Number(!!a.default))
    .slice(0, OFFLINE_VOICE_MAX_PER_GENDER)
  return { female: of('female'), male: of('male') }
}
