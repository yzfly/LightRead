/**
 * 本机语音 (Qwen3-TTS, 经 llama.cpp; 原生层 src-tauri/src/local_llm) 的纯函数与常量:
 * 朗读语言判定、内置参考音色、「这台机器用不用它」的规则。不依赖 Vue / 浏览器 API。
 */

/**
 * 本机语音用的模型 (src-tauri/src/local_llm/mod.rs 的登记表), 按构建平台分:
 * 电脑是 1.7B (绑定的 llama.cpp, 要显卡加速); 手机是 0.6B (Android 专用的 libqtts.so, 只用处理器)。
 */
export function voiceModelFor(platform: string): string {
  return platform === 'android' || platform === 'ios' ? 'qwen3-tts-0.6b-q4' : 'qwen3-tts-1.7b-q4'
}

export const LOCAL_VOICE_MODEL = voiceModelFor(typeof __APP_PLATFORM__ !== 'undefined' ? __APP_PLATFORM__ : 'web')

/** 走本机语音引擎库 (qtts) 的小模型: 只用处理器, 一块拆成几组句子同步生成 */
export const QTTS_VOICE_MODEL = 'qwen3-tts-0.6b-q4'

/**
 * 这台设备实际用哪个语音模型 (models: 原生层状态里的模型)。电脑上 1.7B 带得动 (要显卡加速) 或已经下载过就用它;
 * 否则用处理器就能跑的 0.6B (Windows 笔记本等); 都带不动或状态还没读到时按平台的默认。
 */
export function pickVoiceModel(platform: string, models: readonly { id: string; supported: boolean; installed: boolean }[]): string {
  const preferred = voiceModelFor(platform)
  const usable = (id: string) => models.some(m => m.id === id && (m.supported || m.installed))
  if (usable(preferred)) return preferred
  return usable(QTTS_VOICE_MODEL) ? QTTS_VOICE_MODEL : preferred
}

/**
 * 本机语音的音色目录: Qwen3-TTS 官方的 9 个预置音色 (Qwen3-TTS-12Hz-0.6B-CustomVoice, Apache-2.0)。
 * 应用带的是每个音色在官方模型里的那一行说话人向量 (src-tauri/voices/qwen3-tts-0.6b-speakers.f32),
 * 直接交给 Base 模型, 不经过参考录音。次序与依据见 docs/local-models.md「朗读效果与音色」。
 *
 * id 存在设置里 (qwenVoice), 不能改名。'female' / 'male' 是早先两个内置音色的 id, 留给两种性别各自的默认音色,
 * 已有的设置不用迁移; 其余 id 是官方音色名的小写。
 */
export interface QwenVoiceSpec {
  id: string
  /** 官方音色名 (原生层按 id 取向量, 这里只作说明) */
  speaker: string
  gender: 'female' | 'male'
  /** 文案 key: 名字与一句话的特点 */
  nameKey: string
  descKey: string
  /** 母语 (官方说明); 读其他语言时带口音 */
  native: SpeechLang
  /** 实测读得好的语言 (scripts/qtts-quality 的评测集) */
  reads: readonly SpeechLang[]
  /** 这种性别的默认音色 */
  default?: boolean
}

export const QWEN_VOICE_CATALOG: readonly QwenVoiceSpec[] = [
  { id: 'female', speaker: 'Serena', gender: 'female', nameKey: 'localVoice.serena', descKey: 'localVoice.serenaDesc', native: 'zh', reads: ['zh', 'en'], default: true },
  { id: 'vivian', speaker: 'Vivian', gender: 'female', nameKey: 'localVoice.vivian', descKey: 'localVoice.vivianDesc', native: 'zh', reads: ['zh', 'en'] },
  { id: 'ono_anna', speaker: 'Ono_Anna', gender: 'female', nameKey: 'localVoice.onoAnna', descKey: 'localVoice.onoAnnaDesc', native: 'ja', reads: ['ja', 'zh', 'en'] },
  // 直接用官方向量读中文时口音很重 (评测集拼音错误率 18%, 其他音色 1–3%): 中文段落改用默认女声
  { id: 'sohee', speaker: 'Sohee', gender: 'female', nameKey: 'localVoice.sohee', descKey: 'localVoice.soheeDesc', native: 'ko', reads: ['ko', 'en'] },
  { id: 'male', speaker: 'Uncle_Fu', gender: 'male', nameKey: 'localVoice.uncleFu', descKey: 'localVoice.uncleFuDesc', native: 'zh', reads: ['zh', 'en'], default: true },
  { id: 'dylan', speaker: 'Dylan', gender: 'male', nameKey: 'localVoice.dylan', descKey: 'localVoice.dylanDesc', native: 'zh', reads: ['zh', 'en'] },
  { id: 'eric', speaker: 'Eric', gender: 'male', nameKey: 'localVoice.eric', descKey: 'localVoice.ericDesc', native: 'zh', reads: ['zh', 'en'] },
  { id: 'ryan', speaker: 'Ryan', gender: 'male', nameKey: 'localVoice.ryan', descKey: 'localVoice.ryanDesc', native: 'en', reads: ['en', 'zh'] },
  { id: 'aiden', speaker: 'Aiden', gender: 'male', nameKey: 'localVoice.aiden', descKey: 'localVoice.aidenDesc', native: 'en', reads: ['en', 'zh'] },
]

/**
 * 这段文字实际用哪个音色读: 选中的音色读不好这种语言时 (reads 里没有), 换成同性别的默认音色。
 * 目录里没有的 id (旧版本、别的设备同步来的) 用女声的默认音色。
 */
export function qwenVoiceFor(id: string, lang: SpeechLang): string {
  const fallback = (gender: QwenVoiceSpec['gender']) => QWEN_VOICE_CATALOG.find(v => v.gender === gender && v.default)!
  const voice = QWEN_VOICE_CATALOG.find(v => v.id === id) ?? fallback('female')
  return voice.reads.includes(lang) ? voice.id : fallback(voice.gender).id
}

/** 目录里的音色 id (与原生层 local_llm/mod.rs 的 VOICES 一一对应) */
export const QWEN_VOICES: readonly string[] = QWEN_VOICE_CATALOG.map(v => v.id)
export type QwenVoice = string

/**
 * 合成速度 ÷ 播放速度 低于它算跟不上: 预取攒不住, 听一会儿就会停下来等。
 * 留 15% 余量给变速 (加快播放时每秒要合成的更多) 和其他程序。
 */
export const LOCAL_VOICE_MIN_SPEED = 1.15

/** Qwen3-TTS 支持的朗读语言里, 能从文字本身分辨出来的几种; 拉丁字母的语言一律按英语读 */
export type SpeechLang = 'zh' | 'en' | 'ja' | 'ko' | 'ru'

/** 一段文字用哪种语言读 (按文字种类占比) */
export function speechLang(text: string): SpeechLang {
  let han = 0, kana = 0, hangul = 0, cyrillic = 0, letters = 0
  for (const ch of text) {
    if (!/\p{L}/u.test(ch)) continue
    letters++
    if (/\p{Script=Han}/u.test(ch)) han++
    else if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(ch)) kana++
    else if (/\p{Script=Hangul}/u.test(ch)) hangul++
    else if (/\p{Script=Cyrillic}/u.test(ch)) cyrillic++
  }
  if (!letters) return 'zh'
  // 日文夹着大量汉字: 有假名就按日语
  if (kana / letters >= 0.1) return 'ja'
  if (hangul / letters >= 0.3) return 'ko'
  if (han / letters >= 0.3) return 'zh'
  if (cyrillic / letters >= 0.3) return 'ru'
  return 'en'
}

/** 本机模型状态里与朗读有关的几项 (services/localLlm.ts 的 LocalModel) */
export interface LocalVoiceModel {
  installed: boolean
  supported: boolean
  crashed: boolean
  /** 合成速度 ÷ 播放速度, 没测过为 null */
  speed: number | null
}

/** 实测跟不上朗读 */
export function voiceModelTooSlow(model: LocalVoiceModel | undefined): boolean {
  return !!model && model.speed !== null && model.speed < LOCAL_VOICE_MIN_SPEED
}

/** 这台机器能不能用本机语音朗读: 装好、带得动、没因闪退停用, 且实测跟得上 (没测过先用) */
export function voiceModelUsable(model: LocalVoiceModel | undefined): boolean {
  return !!model && model.installed && model.supported && !model.crashed && !voiceModelTooSlow(model)
}
