/**
 * API 语音 (用户自带 Key): MiniMax、火山豆包、阿里云百炼等云端大模型语音.
 * 请求在 Rust 侧发出 (cloud_tts.rs): 豆包不放行浏览器跨域的鉴权头, 网页版没有原生层所以不提供.
 * 这里只放音色目录、设置 → 请求的映射和错误分类, 都是纯函数, 契约见 scripts/test-cloud-tts.mjs.
 */

import type { ChunkProfile } from './listenPlan.ts'

export type CloudProvider = 'minimax' | 'doubao' | 'bailian' | 'mimo' | 'openai' | 'custom'

export interface CloudVoice {
  id: string
  label: string
  gender: 'female' | 'male'
}

/** 目录只收适合长篇朗读的音色; 其余音色和复刻音色用「自定义音色 ID」填写 */
/** platform.minimax.cn/docs/faq/system-voice-id (2026-11-04 核对) */
export const MINIMAX_VOICES: CloudVoice[] = [
  { id: 'female-chengshu', label: '成熟女性', gender: 'female' },
  { id: 'Chinese (Mandarin)_Gentle_Senior', label: '温柔学姐', gender: 'female' },
  { id: 'Chinese (Mandarin)_Wise_Women', label: '阅历姐姐', gender: 'female' },
  { id: 'Chinese (Mandarin)_News_Anchor', label: '新闻女声', gender: 'female' },
  { id: 'Chinese (Mandarin)_Warm_Girl', label: '温暖少女', gender: 'female' },
  { id: 'Chinese (Mandarin)_Sweet_Lady', label: '甜美女声', gender: 'female' },
  { id: 'Chinese (Mandarin)_Gentleman', label: '温润男声', gender: 'male' },
  { id: 'Chinese (Mandarin)_Radio_Host', label: '电台男主播', gender: 'male' },
  { id: 'Chinese (Mandarin)_Male_Announcer', label: '播报男声', gender: 'male' },
  { id: 'Chinese (Mandarin)_Lyrical_Voice', label: '抒情男声', gender: 'male' },
  { id: 'Chinese (Mandarin)_Gentle_Youth', label: '温润青年', gender: 'male' },
  { id: 'Chinese (Mandarin)_Reliable_Executive', label: '沉稳高管', gender: 'male' },
]

/** docs.volcengine.com/docs/6561/1257544 (2026-11-04 核对); 湾湾小何来自 docs/tts-online-voices.md */
export const DOUBAO_VOICES: CloudVoice[] = [
  { id: 'zh_female_wenroushunv_uranus_bigtts', label: '温柔淑女 2.0', gender: 'female' },
  { id: 'zh_female_zhixingnv_uranus_bigtts', label: '知性女声 2.0', gender: 'female' },
  { id: 'zh_female_liuchangnv_uranus_bigtts', label: '流畅女声 2.0', gender: 'female' },
  { id: 'zh_female_wenrouxiaoya_uranus_bigtts', label: '温柔小雅 2.0', gender: 'female' },
  { id: 'zh_female_xiaohe_uranus_bigtts', label: '小何 2.0', gender: 'female' },
  { id: 'zh_female_vv_uranus_bigtts', label: 'Vivi 2.0', gender: 'female' },
  { id: 'zh_female_shaoergushi_uranus_bigtts', label: '少儿故事 2.0', gender: 'female' },
  { id: 'zh_female_wanwanxiaohe_moon_bigtts', label: '湾湾小何 · 台湾腔 1.0', gender: 'female' },
  { id: 'zh_male_ruyaqingnian_uranus_bigtts', label: '儒雅青年 2.0', gender: 'male' },
  { id: 'zh_male_ruyayichen_uranus_bigtts', label: '儒雅逸辰 2.0', gender: 'male' },
  { id: 'zh_male_yuanboxiaoshu_uranus_bigtts', label: '渊博小叔 2.0', gender: 'male' },
  { id: 'zh_male_shenyeboke_uranus_bigtts', label: '深夜播客 2.0', gender: 'male' },
  { id: 'zh_male_cixingjieshuonan_uranus_bigtts', label: '磁性解说 2.0', gender: 'male' },
  { id: 'zh_male_xuanyijieshuo_uranus_bigtts', label: '悬疑解说 2.0', gender: 'male' },
]

/**
 * help.aliyun.com/zh/model-studio/qwen-tts-voice-list 的 qwen3-tts-flash 音色 (2026-12-11 核对, 共 48 个);
 * 名字是官方中文名, 「·」后是一句话特点。方言音色 (Jada、Dylan、Sunny、Rocky…) 用「自定义音色 ID」填 voice 参数。
 */
export const MIMO_VOICES: CloudVoice[] = [
  { id: '冰糖', label: '冰糖', gender: 'female' },
  { id: '茉莉', label: '茉莉', gender: 'female' },
  { id: 'Mia', label: 'Mia', gender: 'female' },
  { id: '苏打', label: '苏打', gender: 'male' },
  { id: '白桦', label: '白桦', gender: 'male' },
  { id: 'Chloe', label: 'Chloe', gender: 'female' },
  { id: 'Milo', label: 'Milo', gender: 'male' },
  { id: 'Dean', label: 'Dean', gender: 'male' },
]
export const DEFAULT_MIMO_VOICE = '冰糖'
export const MIMO_MODEL = 'mimo-v2.5-tts'

export const BAILIAN_VOICES: CloudVoice[] = [
  { id: 'Cherry', label: '芊悦 · 亲切自然', gender: 'female' },
  { id: 'Serena', label: '苏瑶 · 温柔', gender: 'female' },
  { id: 'Maia', label: '四月 · 知性温柔', gender: 'female' },
  { id: 'Elias', label: '墨讲师 · 讲解清楚', gender: 'female' },
  { id: 'Seren', label: '小婉 · 舒缓，适合睡前', gender: 'female' },
  { id: 'Bellona', label: '燕铮莺 · 洪亮，说书味', gender: 'female' },
  { id: 'Ethan', label: '晨煦 · 标准普通话，温暖', gender: 'male' },
  { id: 'Andre', label: '安德雷 · 磁性沉稳', gender: 'male' },
  { id: 'Kai', label: '凯 · 松弛耐听', gender: 'male' },
  { id: 'Neil', label: '阿闻 · 新闻播报', gender: 'male' },
  { id: 'Eldric Sage', label: '沧明子 · 沉稳长者', gender: 'male' },
  { id: 'Arthur', label: '徐大爷 · 慢悠悠讲故事', gender: 'male' },
]

/**
 * OpenAI's Realtime voices (developers.openai.com/api/docs/guides/realtime-conversations, checked 2026-12-26). They
 * speak every language, so the names stay as OpenAI writes them. marin and cedar are the ones OpenAI recommends.
 */
export const OPENAI_VOICES: CloudVoice[] = [
  { id: 'marin', label: 'Marin', gender: 'female' },
  { id: 'coral', label: 'Coral', gender: 'female' },
  { id: 'sage', label: 'Sage', gender: 'female' },
  { id: 'shimmer', label: 'Shimmer', gender: 'female' },
  { id: 'alloy', label: 'Alloy', gender: 'female' },
  { id: 'cedar', label: 'Cedar', gender: 'male' },
  { id: 'ash', label: 'Ash', gender: 'male' },
  { id: 'ballad', label: 'Ballad', gender: 'male' },
  { id: 'echo', label: 'Echo', gender: 'male' },
  { id: 'verse', label: 'Verse', gender: 'male' },
]
export const DEFAULT_OPENAI_VOICE = 'marin'
export const OPENAI_MODELS = ['gpt-realtime-2.1-mini', 'gpt-realtime-2.1'] as const
export const DEFAULT_OPENAI_MODEL = 'gpt-realtime-2.1-mini'

export const MINIMAX_MODELS = ['speech-2.8-turbo', 'speech-2.8-hd', 'speech-2.6-turbo', 'speech-2.6-hd'] as const
export const DEFAULT_MINIMAX_VOICE = 'female-chengshu'
export const DEFAULT_DOUBAO_VOICE = 'zh_female_wenroushunv_uranus_bigtts'
export const DEFAULT_MINIMAX_MODEL = 'speech-2.8-turbo'
export const DEFAULT_BAILIAN_VOICE = 'Cherry'
/** 非实时的 Qwen3-TTS 目前只有这一个模型, 所以不给读者选 */
export const BAILIAN_MODEL = 'qwen3-tts-flash'

const CATALOG: Record<CloudProvider, { voices: CloudVoice[]; fallback: string }> = {
  minimax: { voices: MINIMAX_VOICES, fallback: DEFAULT_MINIMAX_VOICE },
  doubao: { voices: DOUBAO_VOICES, fallback: DEFAULT_DOUBAO_VOICE },
  bailian: { voices: BAILIAN_VOICES, fallback: DEFAULT_BAILIAN_VOICE },
  mimo: { voices: MIMO_VOICES, fallback: DEFAULT_MIMO_VOICE },
  openai: { voices: OPENAI_VOICES, fallback: DEFAULT_OPENAI_VOICE },
  custom: { voices: [{ id: 'alloy', label: 'alloy', gender: 'female' }], fallback: 'alloy' },
}

export const voicesOf = (provider: CloudProvider): CloudVoice[] => CATALOG[provider].voices
export const defaultCloudVoice = (provider: CloudProvider): string => CATALOG[provider].fallback

/** 每家的 Key 与音色各存各的: 设置里的字段名就是「服务商 + ApiKey / Voice」 */
export const cloudKeyField = (provider: CloudProvider) => `${provider}ApiKey` as const
export const cloudVoiceField = (provider: CloudProvider) => `${provider}Voice` as const

/**
 * 界面上的「服务商」一项: 服务商 + 站点 / 地域。MiniMax 与百炼两个站点的 Key 互不通用, 所以各占一项。
 * label 是文案 key。
 */
export const CLOUD_SERVICES = [
  { value: 'minimax-cn', label: 'tts.cloudMinimaxCn', provider: 'minimax', region: 'cn' },
  { value: 'minimax-global', label: 'tts.cloudMinimaxGlobal', provider: 'minimax', region: 'global' },
  { value: 'doubao', label: 'tts.cloudDoubao', provider: 'doubao' },
  { value: 'bailian-cn', label: 'tts.cloudBailianCn', provider: 'bailian', region: 'cn' },
  { value: 'bailian-intl', label: 'tts.cloudBailianIntl', provider: 'bailian', region: 'intl' },
  { value: 'mimo', label: 'tts.cloudMimo', provider: 'mimo', region: 'api' },
  { value: 'mimo-cn', label: 'tts.cloudMimoCn', provider: 'mimo', region: 'cn' },
  { value: 'mimo-sgp', label: 'tts.cloudMimoSgp', provider: 'mimo', region: 'sgp' },
  { value: 'mimo-ams', label: 'tts.cloudMimoAms', provider: 'mimo', region: 'ams' },
  { value: 'openai', label: 'tts.cloudOpenai', provider: 'openai' },
  { value: 'custom', label: 'tts.cloudCustom', provider: 'custom' },
] as const
export type CloudService = typeof CLOUD_SERVICES[number]['value']

/**
 * MiMo addresses (mimo.mi.com/docs, checked 2026-12-26): pay-as-you-go keys (sk-) have one address, routed by region
 * on Xiaomi's side; Token Plan keys (tp- / ttp-) have one per cluster. The two kinds of key are not interchangeable.
 */
export type MimoRegion = 'api' | 'cn' | 'sgp' | 'ams'

type ServiceSettings = Pick<CloudTtsSettings, 'cloudTtsProvider' | 'minimaxRegion' | 'bailianRegion' | 'mimoRegion'>
type KeySettings = Pick<CloudTtsSettings, 'minimaxApiKey' | 'bailianApiKey' | 'mimoApiKey' | 'cloudTtsKeys'>

export function cloudServiceOf(s: ServiceSettings): CloudService {
  if (s.cloudTtsProvider === 'mimo') return !s.mimoRegion || s.mimoRegion === 'api' ? 'mimo' : `mimo-${s.mimoRegion}`
  if (s.cloudTtsProvider === 'custom') return 'custom'
  if (s.cloudTtsProvider === 'openai') return 'openai'
  if (s.cloudTtsProvider === 'doubao') return 'doubao'
  if (s.cloudTtsProvider === 'bailian') return s.bailianRegion === 'intl' ? 'bailian-intl' : 'bailian-cn'
  return s.minimaxRegion === 'global' ? 'minimax-global' : 'minimax-cn'
}

/**
 * Choose a service. Services of one provider at different addresses do not accept each other's keys, so the key of the
 * one being left is put aside in cloudTtsKeys and comes back with it. `<provider>ApiKey` always holds the key in use.
 */
export function applyCloudService(s: ServiceSettings & KeySettings, value: CloudService): void {
  const service = CLOUD_SERVICES.find(item => item.value === value)!
  s.cloudTtsProvider = service.provider
  if (service.provider === 'minimax' || service.provider === 'bailian' || service.provider === 'mimo') {
    const leaving = cloudServiceOf(s), field = `${service.provider}ApiKey` as const
    if (leaving !== value) {
      const keys = { ...s.cloudTtsKeys }
      if (s[field]) keys[leaving] = s[field]
      s[field] = keys[value] ?? ''
      delete keys[value]
      s.cloudTtsKeys = keys
    }
  }
  if (service.provider === 'minimax') s.minimaxRegion = service.region
  if (service.provider === 'bailian') s.bailianRegion = service.region
  if (service.provider === 'mimo') s.mimoRegion = service.region
}

/** Saved keys of services not in use; anything damaged or unknown is dropped */
export function normalizeCloudKeys(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object') return {}
  return Object.fromEntries(Object.entries(value).filter(([id, key]) => typeof key === 'string' && CLOUD_SERVICES.some(s => s.value === id)))
}

/**
 * 百炼单次请求最多 600 字符, 按计费口径一个汉字算 2 个: 一块控制在约 270 个汉字以内, 通常一次请求读完。
 * 西文按字母数更长的块由原生层 (cloud_tts.rs) 在句末切开分几次请求。
 */
const BAILIAN_CHUNK_PROFILE: ChunkProfile = { firstMax: 60, target: 220, max: 270, minParagraph: 16 }

/**
 * MiMo answers only when the whole chunk is done. At the common size (400 characters, 90 seconds of speech) two chunks
 * at a time never arrived within the time limit on a phone, and every retry asked for the same chunk again, while
 * stopping and starting began with a short one and worked (K30, 2026-12-26). At most about 30 seconds of speech now.
 */
const MIMO_CHUNK_PROFILE: ChunkProfile = { firstMax: 60, target: 100, max: 140, minParagraph: 16 }

/** 这家服务商要用自己的分块尺寸时返回它; 否则用 CHUNK_PROFILES.cloud */
export const cloudChunkProfile = (s: Pick<CloudTtsSettings, 'cloudTtsProvider'>): ChunkProfile | undefined =>
  s.cloudTtsProvider === 'bailian' ? BAILIAN_CHUNK_PROFILE : s.cloudTtsProvider === 'mimo' ? MIMO_CHUNK_PROFILE : undefined

/** 服务商接受的最高语速; 超过的按此合成 (百炼没有语速参数, 由原生层变速, 上限相同) */
export const CLOUD_RATE_MAX = 2

/** 听书设置里与 API 语音有关的字段 */
export interface CloudTtsSettings {
  cloudTtsProvider: CloudProvider
  minimaxRegion: 'cn' | 'global'
  minimaxModel: string
  minimaxVoice: string
  minimaxApiKey: string
  doubaoVoice: string
  doubaoApiKey: string
  doubaoAppId: string
  /** 百炼 北京 / 新加坡 (国际): 两个地域的 Key 不通用 */
  bailianRegion: 'cn' | 'intl'
  bailianVoice: string
  bailianApiKey: string
  mimoRegion: MimoRegion
  mimoVoice: string
  mimoApiKey: string
  /** Keys of the other addresses of MiniMax, Bailian and MiMo, by service (see applyCloudService) */
  cloudTtsKeys?: Record<string, string>
  openaiModel: string
  openaiVoice: string
  openaiApiKey: string
  customApiKey: string
  customVoice: string
  customModel: string
  customUrl: string
  httpProxy?: string
}

/** 传给 cloud_tts_synthesize 的请求, 字段与 Rust 的 CloudTtsRequest 一一对应 */
export interface CloudTtsRequest {
  provider: CloudProvider
  apiKey: string
  voice: string
  text: string
  rate: number
  model?: string
  region?: 'cn' | 'global' | 'intl' | MimoRegion
  appId?: string
  resourceId?: string
  proxy?: string
  endpoint?: string
}

/**
 * 豆包的 X-Api-Resource-Id 决定模型与计费项, 必须和音色一致:
 * uranus 是 2.0 音色, S_ 开头是复刻音色, 其余 (moon / mars) 是 1.0 音色.
 */
export function doubaoResourceId(voice: string): string {
  if (voice.startsWith('S_')) return 'seed-icl-2.0'
  return voice.includes('uranus') ? 'seed-tts-2.0' : 'seed-tts-1.0'
}

export type CloudErrorCode =
  | 'config' | 'missing_key' | 'auth' | 'quota' | 'rate' | 'voice' | 'text' | 'network' | 'server' | 'bad_response'

const CODES: readonly string[] = ['config', 'missing_key', 'auth', 'quota', 'rate', 'voice', 'text', 'network', 'server', 'bad_response']

export class CloudTtsError extends Error {
  readonly code: CloudErrorCode
  constructor(code: CloudErrorCode, detail = '') {
    super(`cloud_tts:${code}:${detail}`)
    this.code = code
  }
}

/** 从 Rust 返回的 `cloud_tts:<code>:<detail>` 取错误类别; 其他错误返回 null */
export function cloudErrorCode(error: unknown): CloudErrorCode | null {
  const message = String((error as { message?: unknown })?.message ?? error)
  const m = /^cloud_tts:([a-z_]+):/.exec(message)
  return m && CODES.includes(m[1]) ? (m[1] as CloudErrorCode) : null
}

/**
 * 错误对应的文案 key。分地域的服务商 (阿里云百炼、MiniMax: 北京 / 新加坡等的 Key 不通用) 报 Key 无效时,
 * 更常见的原因是地域选错了, 一起说出来, 免得读者把能用的 Key 丢掉 (2026-12-12 回顾)
 */
export function cloudErrorTextKey(code: CloudErrorCode, provider: string | undefined): string {
  if (code === 'auth' && (provider === 'bailian' || provider === 'minimax')) return 'tts.cloudError.authRegion'
  if (code === 'auth' && provider === 'mimo') return 'tts.cloudError.authMimo'
  return `tts.cloudError.${code}`
}

/** 网络抖动、限流、服务端错误值得重试一次; Key、余额、音色的问题重试只会再失败 */
export function isTransientCloudError(error: unknown): boolean {
  const code = cloudErrorCode(error)
  return code === 'network' || code === 'server' || code === 'rate'
}

export function updateSpeechUrl(settings: Pick<CloudTtsSettings, 'customUrl' | 'customApiKey'>, value: string) {
  const previous = settings.customUrl.trim()
  const next = value.trim()
  if (previous && previous !== next) {
    const before = speechEndpoint(previous)
    const after = speechEndpoint(next)
    if (!before || !after || new URL(before).origin !== new URL(after).origin) settings.customApiKey = ''
  }
  settings.customUrl = next
}

function speechEndpoint(raw: string): string | null {
  try {
    const url = new URL(raw.trim())
    if (url.protocol !== 'https:' || url.username || url.password || /[?#]/.test(raw)) return null
    const path = url.pathname.replace(/\/+$/, '')
    const suffix = path.endsWith('/audio/speech') ? '' : path.endsWith('/v1') ? '/audio/speech' : '/v1/audio/speech'
    return url.origin + path + suffix
  } catch { return null }
}

export function buildCloudRequest(s: CloudTtsSettings, text: string, rate: number): CloudTtsRequest {
  const proxy = s.httpProxy?.trim() || undefined
  const clamped = Math.min(CLOUD_RATE_MAX, Math.max(0.5, rate))
  if (s.cloudTtsProvider === 'custom') {
    const apiKey = s.customApiKey.trim()
    if (!apiKey) throw new CloudTtsError('missing_key')
    const endpoint = speechEndpoint(s.customUrl)
    const model = s.customModel.trim()
    const voice = s.customVoice.trim()
    if (!endpoint || !model || !voice) throw new CloudTtsError('config')
    return { provider: 'custom', apiKey, voice, text, rate: clamped, model, endpoint, proxy }
  }
  if (s.cloudTtsProvider === 'mimo') {
    const apiKey = s.mimoApiKey.trim()
    if (!apiKey) throw new CloudTtsError('missing_key')
    return { provider: 'mimo', apiKey, voice: s.mimoVoice.trim() || DEFAULT_MIMO_VOICE, text, rate: clamped, model: MIMO_MODEL, region: s.mimoRegion || 'api', proxy }
  }
  if (s.cloudTtsProvider === 'openai') {
    const apiKey = s.openaiApiKey.trim()
    if (!apiKey) throw new CloudTtsError('missing_key')
    return { provider: 'openai', apiKey, voice: s.openaiVoice.trim() || DEFAULT_OPENAI_VOICE, text, rate: clamped, model: s.openaiModel || DEFAULT_OPENAI_MODEL, proxy }
  }
  if (s.cloudTtsProvider === 'doubao') {
    const apiKey = s.doubaoApiKey.trim()
    if (!apiKey) throw new CloudTtsError('missing_key')
    const voice = s.doubaoVoice.trim() || DEFAULT_DOUBAO_VOICE
    return {
      provider: 'doubao', apiKey, voice, text, rate: clamped, proxy,
      resourceId: doubaoResourceId(voice),
      appId: s.doubaoAppId.trim() || undefined,
    }
  }
  if (s.cloudTtsProvider === 'bailian') {
    const apiKey = s.bailianApiKey.trim()
    if (!apiKey) throw new CloudTtsError('missing_key')
    return {
      provider: 'bailian', apiKey, text, rate: clamped, proxy,
      voice: s.bailianVoice.trim() || DEFAULT_BAILIAN_VOICE,
      model: BAILIAN_MODEL,
      region: s.bailianRegion,
    }
  }
  const apiKey = s.minimaxApiKey.trim()
  if (!apiKey) throw new CloudTtsError('missing_key')
  return {
    provider: 'minimax', apiKey, text, rate: clamped, proxy,
    voice: s.minimaxVoice.trim() || DEFAULT_MINIMAX_VOICE,
    model: s.minimaxModel || DEFAULT_MINIMAX_MODEL,
    region: s.minimaxRegion,
  }
}

/**
 * OpenAI switches tts-1, tts-1-hd and gpt-4o-mini-tts off on 2027-01-06, and their successors do not answer at the
 * address of a self-entered service. Readers who had entered OpenAI there move to the built-in one, key and voice kept.
 */
export function moveOpenAiSpeech(s: CloudTtsSettings): void {
  let host = ''
  try { host = new URL(s.customUrl.trim()).hostname } catch { return }
  if (host !== 'api.openai.com') return
  if (!s.openaiApiKey.trim()) s.openaiApiKey = s.customApiKey.trim()
  if (OPENAI_VOICES.some(v => v.id === s.customVoice.trim())) s.openaiVoice = s.customVoice.trim()
  if (s.cloudTtsProvider === 'custom') s.cloudTtsProvider = 'openai'
}

/** 影响合成结果的配置 (不含 Key): 用作缓存键, 变化时重读当前句 */
export function cloudSignature(s: CloudTtsSettings): string {
  if (s.cloudTtsProvider === 'custom') return `custom|${speechEndpoint(s.customUrl) ?? ''}|${s.customModel}|${s.customVoice}`
  if (s.cloudTtsProvider === 'mimo') return `mimo|${s.mimoRegion || 'api'}|${s.mimoVoice}`
  if (s.cloudTtsProvider === 'openai') return `openai|${s.openaiModel}|${s.openaiVoice}`
  if (s.cloudTtsProvider === 'doubao') return `doubao|${s.doubaoVoice}`
  if (s.cloudTtsProvider === 'bailian') return `bailian|${s.bailianRegion}|${s.bailianVoice}`
  return `minimax|${s.minimaxRegion}|${s.minimaxModel}|${s.minimaxVoice}`
}

/** 本次运行里成功合成过的自填地址 */
const workingEndpoints = new Set<string>()

/** 联网时自填的地址一次都没通过：多半是填错了，一直等网络恢复没有意义 */
export function customServiceUnproven(s: CloudTtsSettings): boolean {
  return s.cloudTtsProvider === 'custom' && !workingEndpoints.has(speechEndpoint(s.customUrl) ?? '')
    && globalThis.navigator?.onLine !== false
}

export async function cloudSynthesize(s: CloudTtsSettings, text: string, rate: number): Promise<Blob> {
  const request = buildCloudRequest(s, text, rate)
  const { invoke } = await import('@tauri-apps/api/core')
  const bytes = await invoke<ArrayBuffer>('cloud_tts_synthesize', { request })
  if (request.endpoint) workingEndpoints.add(request.endpoint)
  // The same service can answer in either format (MiMo is MP3 at normal speed, WAV once its speed was changed here)
  const wav = String.fromCharCode(...new Uint8Array(bytes).subarray(0, 4)) === 'RIFF'
  return new Blob([bytes], { type: wav ? 'audio/wav' : 'audio/mpeg' })
}
