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
 * 本机语音的音色目录: Qwen3-TTS 官方的 9 个预置音色 (Qwen3-TTS-12Hz-0.6B-CustomVoice, Apache-2.0),
 * 加上 20 个社区音色 (10 种语言各一男一女, CC0, 见 source)。界面每种性别先列 3 个, 其余点「更多」。
 * 应用带的是每个音色在官方模型里的那一行说话人向量 (src-tauri/voices/qwen3-tts-0.6b-speakers.f32),
 * 直接交给 Base 模型, 不经过参考录音。次序与依据见 docs/local-models.md「朗读效果与音色」。
 *
 * id 存在设置里 (qwenVoice), 不能改名。'female' / 'male' 是早先 (2.13 及以前) 的两个内置音色「女声」「男声」,
 * 2026-12-12 用户要求保留; 两种性别的默认音色是普通话女声 / 普通话男声 (default)。官方音色的 id 是音色名的小写。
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
  /**
   * 来源: 官方预置音色 (缺省); community: ExNihilus 用官方 1.7B VoiceDesign 生成的参考音色
   * (huggingface.co/ExNihilus/qwen3-tts-reference-voices, CC0); original: 轻阅早先的两段参考录音。
   * 后两种的向量由 0.6B Base 从录音编出
   */
  source?: 'community' | 'original'
}

export const QWEN_VOICE_CATALOG: readonly QwenVoiceSpec[] = [
  { id: 'zh_female', speaker: 'zh_female', gender: 'female', nameKey: 'localVoice.zhFemale', descKey: 'localVoice.zhFemaleDesc', native: 'zh', reads: ['zh'], source: 'community', default: true },
  { id: 'female', speaker: 'female', gender: 'female', nameKey: 'localVoice.female', descKey: 'localVoice.femaleDesc', native: 'zh', reads: ['zh', 'en'], source: 'original' },
  { id: 'serena', speaker: 'Serena', gender: 'female', nameKey: 'localVoice.serena', descKey: 'localVoice.serenaDesc', native: 'zh', reads: ['zh', 'en'] },
  { id: 'vivian', speaker: 'Vivian', gender: 'female', nameKey: 'localVoice.vivian', descKey: 'localVoice.vivianDesc', native: 'zh', reads: ['zh', 'en'] },
  { id: 'ono_anna', speaker: 'Ono_Anna', gender: 'female', nameKey: 'localVoice.onoAnna', descKey: 'localVoice.onoAnnaDesc', native: 'ja', reads: ['ja', 'zh', 'en'] },
  { id: 'sohee', speaker: 'Sohee', gender: 'female', nameKey: 'localVoice.sohee', descKey: 'localVoice.soheeDesc', native: 'ko', reads: ['ko', 'en'] },
  { id: 'en_female', speaker: 'en_female', gender: 'female', nameKey: 'localVoice.enFemale', descKey: 'localVoice.enFemaleDesc', native: 'en', reads: ['en'], source: 'community' },
  { id: 'ja_female', speaker: 'ja_female', gender: 'female', nameKey: 'localVoice.jaFemale', descKey: 'localVoice.jaFemaleDesc', native: 'ja', reads: ['ja'], source: 'community' },
  { id: 'ko_female', speaker: 'ko_female', gender: 'female', nameKey: 'localVoice.koFemale', descKey: 'localVoice.koFemaleDesc', native: 'ko', reads: ['ko'], source: 'community' },
  { id: 'ru_female', speaker: 'ru_female', gender: 'female', nameKey: 'localVoice.ruFemale', descKey: 'localVoice.ruFemaleDesc', native: 'ru', reads: ['ru'], source: 'community' },
  { id: 'de_female', speaker: 'de_female', gender: 'female', nameKey: 'localVoice.deFemale', descKey: 'localVoice.deFemaleDesc', native: 'de', reads: ['de'], source: 'community' },
  { id: 'fr_female', speaker: 'fr_female', gender: 'female', nameKey: 'localVoice.frFemale', descKey: 'localVoice.frFemaleDesc', native: 'fr', reads: ['fr'], source: 'community' },
  { id: 'es_female', speaker: 'es_female', gender: 'female', nameKey: 'localVoice.esFemale', descKey: 'localVoice.esFemaleDesc', native: 'es', reads: ['es'], source: 'community' },
  { id: 'it_female', speaker: 'it_female', gender: 'female', nameKey: 'localVoice.itFemale', descKey: 'localVoice.itFemaleDesc', native: 'it', reads: ['it'], source: 'community' },
  { id: 'pt_female', speaker: 'pt_female', gender: 'female', nameKey: 'localVoice.ptFemale', descKey: 'localVoice.ptFemaleDesc', native: 'pt', reads: ['pt'], source: 'community' },
  { id: 'zh_male', speaker: 'zh_male', gender: 'male', nameKey: 'localVoice.zhMale', descKey: 'localVoice.zhMaleDesc', native: 'zh', reads: ['zh'], source: 'community', default: true },
  { id: 'male', speaker: 'male', gender: 'male', nameKey: 'localVoice.male', descKey: 'localVoice.maleDesc', native: 'zh', reads: ['zh', 'en'], source: 'original' },
  { id: 'uncle_fu', speaker: 'Uncle_Fu', gender: 'male', nameKey: 'localVoice.uncleFu', descKey: 'localVoice.uncleFuDesc', native: 'zh', reads: ['zh', 'en'] },
  { id: 'dylan', speaker: 'Dylan', gender: 'male', nameKey: 'localVoice.dylan', descKey: 'localVoice.dylanDesc', native: 'zh', reads: ['zh', 'en'] },
  { id: 'eric', speaker: 'Eric', gender: 'male', nameKey: 'localVoice.eric', descKey: 'localVoice.ericDesc', native: 'zh', reads: ['zh', 'en'] },
  { id: 'ryan', speaker: 'Ryan', gender: 'male', nameKey: 'localVoice.ryan', descKey: 'localVoice.ryanDesc', native: 'en', reads: ['en', 'zh'] },
  { id: 'aiden', speaker: 'Aiden', gender: 'male', nameKey: 'localVoice.aiden', descKey: 'localVoice.aidenDesc', native: 'en', reads: ['en', 'zh'] },
  { id: 'en_male', speaker: 'en_male', gender: 'male', nameKey: 'localVoice.enMale', descKey: 'localVoice.enMaleDesc', native: 'en', reads: ['en'], source: 'community' },
  { id: 'ja_male', speaker: 'ja_male', gender: 'male', nameKey: 'localVoice.jaMale', descKey: 'localVoice.jaMaleDesc', native: 'ja', reads: ['ja'], source: 'community' },
  { id: 'ko_male', speaker: 'ko_male', gender: 'male', nameKey: 'localVoice.koMale', descKey: 'localVoice.koMaleDesc', native: 'ko', reads: ['ko'], source: 'community' },
  { id: 'ru_male', speaker: 'ru_male', gender: 'male', nameKey: 'localVoice.ruMale', descKey: 'localVoice.ruMaleDesc', native: 'ru', reads: ['ru'], source: 'community' },
  { id: 'de_male', speaker: 'de_male', gender: 'male', nameKey: 'localVoice.deMale', descKey: 'localVoice.deMaleDesc', native: 'de', reads: ['de'], source: 'community' },
  { id: 'fr_male', speaker: 'fr_male', gender: 'male', nameKey: 'localVoice.frMale', descKey: 'localVoice.frMaleDesc', native: 'fr', reads: ['fr'], source: 'community' },
  { id: 'es_male', speaker: 'es_male', gender: 'male', nameKey: 'localVoice.esMale', descKey: 'localVoice.esMaleDesc', native: 'es', reads: ['es'], source: 'community' },
  { id: 'it_male', speaker: 'it_male', gender: 'male', nameKey: 'localVoice.itMale', descKey: 'localVoice.itMaleDesc', native: 'it', reads: ['it'], source: 'community' },
  { id: 'pt_male', speaker: 'pt_male', gender: 'male', nameKey: 'localVoice.ptMale', descKey: 'localVoice.ptMaleDesc', native: 'pt', reads: ['pt'], source: 'community' },
]

/**
 * 这段文字实际用哪个音色读: 选中的音色读不好这种语言时 (reads 里没有), 换成同性别里按目录次序第一个读得好的
 * (普通话音色读英文换成「女声」「男声」)。目录里没有的 id (旧版本、别的设备同步来的) 从女声的默认音色算起。
 */
export function qwenVoiceFor(id: string, lang: SpeechLang): string {
  const voice = QWEN_VOICE_CATALOG.find(v => v.id === id) ?? QWEN_VOICE_CATALOG.find(v => v.gender === 'female' && v.default)!
  if (voice.reads.includes(lang)) return voice.id
  return (QWEN_VOICE_CATALOG.find(v => v.gender === voice.gender && v.reads.includes(lang)) ?? voice).id
}

/** 目录里的音色 id (与原生层 local_llm/mod.rs 的 VOICES 一一对应) */
export const QWEN_VOICES: readonly string[] = QWEN_VOICE_CATALOG.map(v => v.id)
export type QwenVoice = string

/**
 * 合成速度 ÷ 播放速度 低于它才改用在线语音。比播放慢一些也照样用离线: 播放器像在线视频那样边播边攒,
 * 断了就先攒够一段再放 (listenPlayer 的 PIPELINE.rebuffer, 2026-12-12 用户要求)。手机发热后会掉到 0.9 倍左右
 * (K30 Pro 连续合成 8 段: 1.63 → 0.86 倍), 低于 0.6 倍时攒一段也只够听很短, 才不用。
 */
export const LOCAL_VOICE_MIN_SPEED = 0.6

/** 合成速度 ÷ 播放速度 不到它时听书会时不时停下来缓冲 (留 15% 给变速和其他程序); 界面据此提示「可以先提前缓存」 */
export const LOCAL_VOICE_SMOOTH_SPEED = 1.15

/** Qwen3-TTS 支持的朗读语言里, 能从文字本身分辨出来的几种; 拉丁字母的语言一律按英语读 */
export type SpeechLang = 'zh' | 'en' | 'ja' | 'ko' | 'ru' | 'de' | 'fr' | 'es' | 'it' | 'pt'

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
  return latinLang(text)
}

/**
 * 拉丁字母的文字是哪种语言: 按常见虚词与特有字母打分, 分不清时按英语。
 * 只为挑音色与告诉模型用哪种语言读 (Qwen3-TTS 认 10 种语言), 不求精确。
 */
const LATIN: Record<'en' | 'de' | 'fr' | 'es' | 'it' | 'pt', { words: Set<string>; letters: RegExp }> = {
  en: { words: new Set('the and of to is that it was he she for with his her you not but be at this had which'.split(' ')), letters: /(?!)/g },
  de: { words: new Set('der die das und ist nicht ich sie es zu mit den dem ein eine auf für sich auch als wie aber noch nach bei aus wenn nur war hat'.split(' ')), letters: /[äöüß]/g },
  fr: { words: new Set('le les et est une des du qui dans pas pour sur avec ce il elle je vous nous mais au aux plus était ne'.split(' ')), letters: /[éèêëçœîôû]/g },
  es: { words: new Set('el los las y es que en un una por con para no se lo su al del pero como más fue muy esta este te tus mis hola todavía'.split(' ')), letters: /[ñ¿¡áíóú]/g },
  it: { words: new Set('il di che è un una per non con sono del della gli ma come più anche era nel'.split(' ')), letters: /[àèìòù]/g },
  pt: { words: new Set('o os as e é que do da em um uma não com para por mais se como mas foi ele ela pela pelo ainda são também muito meus seus vou na no olá'.split(' ')), letters: /[ãõâêôç]/g },
}

function latinLang(text: string): SpeechLang {
  const lower = text.toLowerCase()
  const words = lower.match(/\p{L}+/gu) ?? []
  let best: keyof typeof LATIN = 'en'
  let bestScore = 0
  const scores = {} as Record<keyof typeof LATIN, number>
  for (const lang of Object.keys(LATIN) as (keyof typeof LATIN)[]) {
    const { words: set, letters } = LATIN[lang]
    let score = 0
    for (const w of words) if (set.has(w)) score++
    score += 2 * (lower.match(letters)?.length ?? 0)
    scores[lang] = score
    if (score > bestScore) { best = lang; bestScore = score }
  }
  // 证据太少或不比英语明显多, 按英语
  return best !== 'en' && bestScore >= 3 && bestScore > scores.en * 1.2 ? best : 'en'
}

/** 试听用的一句话 (界面语言读不了时, 用音色自己的语言) */
export const VOICE_SAMPLES: Record<SpeechLang, string> = {
  zh: '你好，我会用这个声音为你读书。',
  en: 'Hello. This is the voice that will read your books aloud.',
  ja: 'こんにちは。この声で本を読み上げます。',
  ko: '안녕하세요. 이 목소리로 책을 읽어 드릴게요.',
  ru: 'Здравствуйте. Этим голосом я буду читать вам книги.',
  de: 'Hallo. Mit dieser Stimme lese ich Ihnen Bücher vor.',
  fr: 'Bonjour. C’est avec cette voix que je vous lirai vos livres.',
  es: 'Hola. Con esta voz te leeré tus libros.',
  it: 'Ciao. Con questa voce ti leggerò i tuoi libri.',
  pt: 'Olá. Com esta voz vou ler os seus livros.',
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
