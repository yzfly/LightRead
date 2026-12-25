/**
 * 阅读 AI 助手: 统一走 OpenAI 兼容的 chat/completions 接口。
 *  - 预设: 硅基流动 (免费模型) / 智谱 GLM-4-Flash (免费) / 豆包 (火山方舟) /
 *    本地 Ollama / 自定义
 *  - 桌面端经 Rust HTTP (支持代理, 无 CORS 限制), Web 端直接 fetch
 *  - SSE 流式输出
 */
import { reactive } from 'vue'
import { fetchRemote } from './net'
import { useSettings } from '../stores/settings'
import { t } from '../i18n'
import { LOCAL_AI_BASE_URL, LOCAL_AI_PROVIDER } from './localChatCore'
import { resolveAiState, type AiState } from './aiChatCore'
import { LOCAL_CHAT_NOT_READY, localChat, localChatStatus } from './localLlm'

export interface AiProviderPreset {
  id: string
  /** 展示名 (含免费标注) */
  label: string
  baseUrl: string
  defaultModel: string
  /** 是否需要 API Key */
  needsKey: boolean
  /** 申请 Key 的入口 */
  docsUrl?: string
}

/** 内置试用通道 (Cloudflare Worker 中转, 密钥在服务端): 开箱即用, 有限速 */
export const TRIAL_BASE_URL = 'https://lightread-ai.jiangshu.ai/v1'

export const AI_PROVIDERS: AiProviderPreset[] = [
  {
    id: 'trial',
    label: '内置试用通道',
    baseUrl: TRIAL_BASE_URL,
    // 服务端转发到 SiliconFlow DeepSeek-V4-Flash (关思考); 旧客户端的 glm-4.7-flash 由 relay 映射到同一模型
    defaultModel: 'deepseek-ai/DeepSeek-V4-Flash',
    needsKey: false,
  },
  {
    id: 'siliconflow',
    label: '硅基流动 SiliconFlow',
    baseUrl: 'https://api.siliconflow.cn/v1',
    defaultModel: 'deepseek-ai/DeepSeek-V4-Flash',
    needsKey: true,
    docsUrl: 'https://cloud.siliconflow.cn/i/TxUlXG3u',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    defaultModel: 'deepseek-flash',
    needsKey: true,
    docsUrl: 'https://platform.deepseek.com/api_keys',
  },
  {
    id: 'zhipu',
    label: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-4-flash',
    needsKey: true,
    docsUrl: 'https://open.bigmodel.cn/usercenter/apikeys',
  },
  {
    id: 'qwen',
    label: '阿里云千问 (百炼)',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
    needsKey: true,
    docsUrl: 'https://bailian.console.aliyun.com/?apiKey=1',
  },
  {
    id: 'kimi',
    label: 'Kimi (月之暗面)',
    baseUrl: 'https://api.moonshot.cn/v1',
    defaultModel: 'moonshot-v1-8k',
    needsKey: true,
    docsUrl: 'https://platform.moonshot.cn/console/api-keys',
  },
  {
    id: 'doubao',
    label: '豆包 (火山方舟)',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    defaultModel: '',
    needsKey: true,
    docsUrl: 'https://console.volcengine.com/ark',
  },
  {
    // 离线 AI (Qwen3.5, llama.cpp 链接在应用里): 不联网; 模型在设置页按设备下载。只在带引擎的版本里列出。
    // 选它只记在这台设备 (settings.aiOffline), 不写进 aiProvider, 见 chooseAiService
    id: LOCAL_AI_PROVIDER,
    label: '本机模型 (Qwen3.5)',
    baseUrl: LOCAL_AI_BASE_URL,
    defaultModel: '',
    needsKey: false,
  },
  {
    id: 'ollama',
    label: '本地模型 (Ollama)',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen2.5:7b',
    needsKey: false,
  },
  {
    id: 'custom',
    label: 'OpenAI 兼容自定义',
    baseUrl: '',
    defaultModel: '',
    needsKey: false,
  },
]

export const providerById = (id: string) =>
  AI_PROVIDERS.find(p => p.id === id) ?? AI_PROVIDERS[0]

export interface AiMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

/** Normalize a user-entered OpenAI-compatible base URL. Some providers copy
 * the full endpoint into their docs, while others expect the `/v1` base. */
export function chatCompletionsUrl(baseUrl: string): string {
  if (!/^https?:\/\/[^/]/i.test(baseUrl.trim())) throw new Error(t('ai.badUrl'))
  const url = new URL(baseUrl.trim())
  const path = url.pathname.replace(/\/+$/, '')
  url.pathname = /\/chat\/completions$/i.test(path) ? path : path + '/chat/completions'
  url.hash = ''
  return url.toString()
}

/** 部分推理模型拒绝 temperature 和旧的 max_tokens，在发送前选对参数，避免重复计费。 */
export function compatibleChatBody(body: {
  model: string; messages: AiMessage[]; stream: boolean; temperature: number; max_tokens?: number
}) {
  if (!/(^|\/)(?:gpt-(?:[5-9]|\d{2,})|o[1-9])(?:[.-]|$)/i.test(body.model)) return body
  const { temperature, max_tokens, ...rest } = body
  return max_tokens ? { ...rest, max_completion_tokens: max_tokens } : rest
}

/** 匿名设备标识: 首启生成随机 id, 仅用于试用通道按设备限额, 不含任何个人信息 */
export function trialDeviceId(): string {
  try {
    return deviceId()
  } catch {
    return 'noid-' + Math.random().toString(36).slice(2, 12)
  }
}

function deviceId(): string {
  const KEY = 'lightread-device-id'
  let id = localStorage.getItem(KEY)
  if (!id) {
    id = crypto.randomUUID()
    localStorage.setItem(KEY, id)
  }
  return id
}

/** 这次运行里临时改用内置 AI (离线 AI 没准备好时读者在对话里选的): 不改设置, 重启应用就不再用; 离线 AI 能用时也不再用 */
export const aiSession = reactive({ trialFallback: false })

interface CloudService {
  preset: AiProviderPreset
  baseUrl: string
  model: string
  apiKey: string
}

function trialService(): CloudService {
  const preset = providerById('trial')
  return { preset, baseUrl: preset.baseUrl, model: preset.defaultModel, apiKey: '' }
}

/**
 * 联网服务的设置。还没升级的设备会把它的「本机模型」同步过来 (aiProvider = local、地址 local://):
 * 这台设备没有选离线 AI, 就当作内置 AI 用, 不写回设置 (写回会同步出去, 反过来盖掉那台设备的选择)
 */
function cloudService(): CloudService {
  const s = useSettings()
  const preset = providerById(s.aiProvider)
  if (preset.id === LOCAL_AI_PROVIDER || s.aiBaseUrl.startsWith(LOCAL_AI_BASE_URL)) return trialService()
  return { preset, baseUrl: s.aiBaseUrl.trim(), model: s.aiModel.trim(), apiKey: preset.needsKey || preset.id === 'custom' ? s.aiApiKey.trim() : '' }
}

/** 这台设备的 AI 助手现在由谁回答、能不能回答 (在 computed / watch 里调用会跟着设置与模型状态更新) */
export function aiState(): AiState {
  const s = useSettings()
  const cloud = cloudService()
  return resolveAiState({
    offline: s.aiOffline,
    local: s.aiOffline ? localChatStatus() : 'unavailable',
    trialFallback: aiSession.trialFallback,
    cloud: { id: cloud.preset.id, baseUrl: cloud.baseUrl, model: cloud.model, apiKey: cloud.apiKey, needsKey: cloud.preset.needsKey },
  })
}

/** AI 能用了 (或正在确认离线 AI 的状态, 马上就知道; 真用不了时 chatStream 会给出明确的提示) */
export function aiConfigured(): boolean {
  const kind = aiState().kind
  return kind === 'ready' || kind === 'checking'
}

/** AI 还用不了时的一句话 (划词解读浮卡等放不下完整说明的地方用), 接着会打开 AI 设置 */
export function aiNotReadyText(): string {
  const s = aiState()
  if (s.kind === 'offline') {
    if (s.problem === 'missing') return t('ai.offlineMissing')
    if (s.problem === 'crashed') return t('ai.offlineCrashed')
    return t('ai.offlineUnavailable')
  }
  return t('ai.setupNeeded')
}

/** 设置里显示的 AI 服务: 这台设备选了离线 AI 时是 local, 否则是联网服务 */
export function aiServiceId(): string {
  return useSettings().aiOffline ? LOCAL_AI_PROVIDER : cloudService().preset.id
}

/**
 * 设置页 (或对话里的「用内置 AI」) 选 AI 服务。离线 AI 只记在这台设备 (aiOffline), 联网服务的设置原样留着,
 * 随同步的设备不会被换掉; 换回联网服务时, 还是原来那一家就不动填好的地址和 AI 名称。
 * 换到别家时, 把这一家填的地址、AI 名称和 Key 记进 aiProfiles, 换回来原样填上 (反馈 ccd828a1)。
 */
export function chooseAiService(id: string): void {
  const s = useSettings()
  aiSession.trialFallback = false
  if (id === LOCAL_AI_PROVIDER) {
    s.aiOffline = true
    return
  }
  s.aiOffline = false
  const preset = providerById(id)
  const fromLocal = s.aiBaseUrl.startsWith(LOCAL_AI_BASE_URL)
  if (s.aiProvider === preset.id && !fromLocal) return
  const profiles = { ...(s.aiProfiles ?? {}) }
  const current = providerById(s.aiProvider)
  const remembered = !fromLocal && keepsProfile(current.id)
  if (remembered && (s.aiBaseUrl.trim() || s.aiModel.trim() || s.aiApiKey.trim())) {
    profiles[current.id] = { baseUrl: s.aiBaseUrl, model: s.aiModel, apiKey: s.aiApiKey }
    s.aiProfiles = profiles
  }
  const saved = keepsProfile(preset.id) ? profiles[preset.id] : undefined
  s.aiProvider = preset.id
  s.aiBaseUrl = saved?.baseUrl ?? preset.baseUrl
  s.aiModel = saved?.model ?? preset.defaultModel
  // 以前各家共用一个 Key: 停在内置 AI 时留下的 Key 还没归到哪一家, 交给接着选的这家, 不能丢。
  // 已经归好的不带给下一家, 免得把 Key 发给别的服务商
  s.aiApiKey = saved?.apiKey ?? (remembered ? '' : s.aiApiKey)
}

/** 内置 AI 与离线 AI 没有读者自己填的内容, 不用记 */
const keepsProfile = (id: string) => id !== 'trial' && id !== LOCAL_AI_PROVIDER

/** 一次回答正常写完: truncated 表示写到了长度上限 (本机模型的 token 上限, 或服务端返回 finish_reason = length) */
export type ChatDone = (info: { truncated: boolean }) => void

/**
 * 流式对话。逐段 yield 增量文本; 非 2xx 时抛出带服务端信息的错误。
 * 服务端不支持流式时回退整段返回。
 */
export async function* chatStream(
  messages: AiMessage[],
  signal?: AbortSignal,
  opts: { temperature?: number; maxTokens?: number; onDone?: ChatDone } = {},
): AsyncGenerator<string> {
  const state = aiState()
  const fallback = state.kind === 'ready' && state.fallback
  if (useSettings().aiOffline && !fallback) {
    try {
      yield* localChat(messages, signal, opts)
    } catch (e: any) {
      if (String(e?.message ?? e).includes(LOCAL_CHAT_NOT_READY)) throw new Error(t('localChat.notReady'))
      throw e
    }
    return
  }
  const cloud = fallback ? trialService() : cloudService()
  const url = chatCompletionsUrl(cloud.baseUrl)
  const res = await fetchRemote(url, undefined, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'text/event-stream, application/json',
      ...(cloud.apiKey ? { authorization: `Bearer ${cloud.apiKey}` } : {}),
      // 试用通道: 携带匿名设备标识用于每日配额
      ...(cloud.baseUrl.startsWith(TRIAL_BASE_URL) ? { 'x-device-id': deviceId() } : {}),
    },
    body: JSON.stringify(compatibleChatBody({
      model: cloud.model,
      messages,
      stream: true,
      temperature: opts.temperature ?? 0.6,
      ...(opts.maxTokens ? { max_tokens: opts.maxTokens } : {}),
    })),
    signal,
    raw: true,
  })
  yield* readChatStream(res, opts.onDone)
}

/** 没有正文的回答; truncated 表示写到长度上限才停 (推理模型把字数全用在思考上) */
export class EmptyReplyError extends Error {
  readonly truncated: boolean
  constructor(truncated: boolean) {
    super(t('ai.emptyReply'))
    this.name = 'EmptyReplyError'
    this.truncated = truncated
  }
}

/** 服务端在正文里报的错 (额度用完、模型不存在……)，原样告诉读者 */
function errorDetail(error: unknown): string {
  const detail = typeof error === 'string' ? error : (error as { message?: unknown })?.message
  return typeof detail === 'string' ? detail.trim().slice(0, 300) : ''
}

/**
 * 读 OpenAI 兼容 chat/completions 的响应: SSE 逐段 yield 增量文本, 整段 JSON 时一次返回;
 * 非 2xx 时抛出带服务端信息的错误 (message 以状态码开头, 如 "429 {...}")。
 * 读完时经 onDone 报告是不是写到了长度上限 (finish_reason = length)。
 */
export async function* readChatStream(res: Response, onDone?: ChatDone): AsyncGenerator<string> {
  if (!res.ok) {
    const text = (await res.text().catch(() => '')).slice(0, 300)
    throw new Error(`${res.status} ${text || res.statusText}`)
  }

  let truncated = false
  let answered = false
  function parse(payload: string): string {
    let data
    try { data = JSON.parse(payload) } catch { throw new Error(t('ai.badResponse')) }
    if (data?.error) throw new Error(errorDetail(data.error) || t('ai.badResponse'))
    const choice = data?.choices?.[0]
    if (choice?.finish_reason === 'length') truncated = true
    const content = choice?.delta?.content ?? choice?.message?.content
    const text = typeof content === 'string' ? content : Array.isArray(content)
      ? content.map(piece => typeof piece?.text === 'string' ? piece.text : '').join('') : ''
    if (text.trim()) answered = true
    return text
  }

  // 有的兼容网关把 JSON 标成 text/plain，或把流式响应标成 application/json。
  const reader = res.body?.getReader?.()
  if (!reader) {
    const text = parse(await res.text())
    if (text) yield text
  } else {
    const decoder = new TextDecoder()
    let buffer = ''
    let complete = false
    try {
      while (!complete) {
        const { done, value } = await reader.read()
        buffer += decoder.decode(value, { stream: !done })
        if (buffer.trimStart().startsWith('{')) {
          if (!done) continue
          const text = parse(buffer)
          if (text) yield text
          break
        }
        const lines = buffer.split('\n')
        buffer = done ? '' : lines.pop() ?? ''
        for (const line of lines) {
          const trimmed = line.trim()
          if (!trimmed.startsWith('data:')) continue
          const payload = trimmed.slice(5).trim()
          if (payload === '[DONE]') { complete = true; break }
          if (!payload) continue
          const text = parse(payload)
          if (text) yield text
        }
        if (done) break
      }
    } finally {
      await reader.cancel().catch(() => {})
    }
  }
  if (!answered) throw new EmptyReplyError(truncated)
  onDone?.({ truncated })
}

/** 阅读场景的系统提示 */
export function readerSystemPrompt(book: { title?: string; author?: string }, chapter: string, lang: 'zh' | 'en'): string {
  const zh = `你是一位博学的阅读助手。用户正在阅读《${book.title ?? ''}》${book.author ? `(${book.author})` : ''}${chapter ? `, 当前章节:「${chapter}」` : ''}。请围绕这本书回答问题, 补充历史背景、人物关系、典故出处等知识。回答简洁准确, 分点或短段落, 不要空话。界面会渲染 Markdown: 需要时用加粗、列表、表格; 不要写 HTML。`
  const en = `You are a knowledgeable reading companion. The user is reading "${book.title ?? ''}"${book.author ? ` by ${book.author}` : ''}${chapter ? `, currently in chapter "${chapter}"` : ''}. Answer questions around this book with background, context and references. Be concise and accurate. The answer is rendered as Markdown: use bold, lists or tables when they help; never write HTML.`
  return lang === 'en' ? en : zh
}

/**
 * 只能按纯文本显示的 AI 输出 (论文划词翻译浮窗) 用: 去掉加粗 / 标题符号, 列表符号换成「•」。
 * 对话类界面改用 components/ChatMarkdown.vue 渲染。
 */
export function plainAiText(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '')
    .replace(/^([ \t]*)[-*+][ \t]+/gm, '$1• ')
}

export { EXPLAIN_TEXT_SLOT, defaultExplainInstruction, explainPrompt } from './explainPrompt'
