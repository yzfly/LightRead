/**
 * 点睛阅读的网络层: 内置通道 (relay `/v1/dianjing`, 提示词在服务端) 或用户自己的密钥直连
 * (OpenAI 兼容接口, 提示词由同一个 prompt.ts 拼装)。两路都是流式, 逐行回调。
 */
import { logged } from '../featureLog.ts'
import { fetchRemote } from '../net'
import { EmptyReplyError, TRIAL_BASE_URL, readChatStream, trialDeviceId } from '../ai'
import { requestChat } from '../aiRequest'
import { buildChatBody, DJ_MODEL, PROMPT_VERSION, type DjRequest } from './prompt.ts'
import { NdjsonParser, type RawItem } from './protocol.ts'

export type DjErrorCode = 'quota' | 'providerRate' | 'format' | 'thinking' | 'budget' | 'offline' | 'auth' | 'http' | 'aborted' | 'config'

export class DjError extends Error {
  code: DjErrorCode
  status: number
  constructor(code: DjErrorCode, message: string, status = 0) {
    super(message)
    this.code = code
    this.status = status
  }
}

export interface DjChannel {
  kind: 'builtin' | 'own'
  /** own: 接口地址 (…/v1); builtin: relay 根 (…/v1) */
  baseUrl: string
  apiKey?: string
  /** own: 模型名; builtin 由服务端决定 (响应头 x-dj-model) */
  model?: string
  disableThinking?: boolean
}

export interface DjStreamResult {
  /** 实际使用的模型 (进入缓存键) */
  model: string
  /** 内置通道: 今日剩余字数 */
  remaining?: number
  good: number
  bad: number
}

export const DJ_ENDPOINT = (base = TRIAL_BASE_URL) => base.replace(/\/+$/, '') + '/dianjing'

/** 推理模型的思考也算进输出上限, 平常的 1500 会在写出标记前就用完 (反馈 c76afcb3); 遇到这种模型放宽到这么多再试 */
const REASONING_MAX_TOKENS = 8000
/** 这次运行里已知要放宽的服务 + 模型, 之后不再先白试一次 */
const needsMoreTokens = new Set<string>()

/** SiliconFlow bills thinking and always accepts the switch, so Dianjing turns it off there by default */
const isSiliconFlow = (url: string) => /siliconflow\.(cn|com)/i.test(url)

/** 把底层错误归类: 网络断开 / 中止 / 其他 */
function classify(e: unknown): DjError {
  if (e instanceof DjError) return e
  if (e instanceof EmptyReplyError) return new DjError('format', e.message)
  const err = e as { name?: string; message?: string }
  if (err?.name === 'AbortError') return new DjError('aborted', 'aborted')
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false
  if (offline || /failed to fetch|network|load failed|connection|timed? ?out/i.test(String(err?.message ?? ''))) {
    return new DjError('offline', String(err?.message ?? 'offline'))
  }
  return new DjError('http', String(err?.message ?? e))
}

async function readError(res: Response): Promise<DjError> {
  const text = (await res.text().catch(() => '')).slice(0, 400)
  let message = text || res.statusText
  let code = ''
  try {
    const j = JSON.parse(text)
    message = j?.error?.message ?? message
    code = j?.error?.code ?? ''
  } catch { /* 非 JSON */ }
  if (res.status === 429) return new DjError(code === 'budget' ? 'budget' : 'quota', message, 429)
  if (res.status === 401 || res.status === 403) return new DjError('auth', message, res.status)
  return new DjError('http', `${res.status} ${message}`, res.status)
}

async function pump(res: Response, onText: (s: string) => void, signal?: AbortSignal) {
  const reader = res.body?.getReader?.()
  if (!reader) {
    onText(await res.text())
    return
  }
  const decoder = new TextDecoder()
  for (;;) {
    if (signal?.aborted) {
      try { await reader.cancel() } catch { /* 已关闭 */ }
      throw new DjError('aborted', 'aborted')
    }
    const { done, value } = await reader.read()
    if (done) break
    onText(decoder.decode(value, { stream: true }))
  }
  onText(decoder.decode())
}

/**
 * 发一次点睛请求, 逐行回调原始条目 (校验 / 锚定由调用方做)。
 * 失败抛 DjError; 中途断流时已回调的条目仍有效, 但调用方不应写缓存。
 */
export function streamDianjing(
  req: Omit<DjRequest, 'promptVersion'>, channel: DjChannel, onItem: (raw: RawItem) => void, signal?: AbortSignal,
): Promise<DjStreamResult> {
  return logged('spotlight', 'chunk', { channel: channel.kind }, () => streamChunk(req, channel, onItem, signal),
    r => ({ good: r.good, bad: r.bad }))
}

async function streamChunk(
  req: Omit<DjRequest, 'promptVersion'>,
  channel: DjChannel,
  onItem: (raw: RawItem) => void,
  signal?: AbortSignal,
): Promise<DjStreamResult> {
  let parser = new NdjsonParser()
  const body: DjRequest = { ...req, promptVersion: PROMPT_VERSION }
  try {
    if (channel.kind === 'builtin') {
      const res = await fetchRemote(DJ_ENDPOINT(channel.baseUrl), undefined, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/x-ndjson',
          'x-device-id': trialDeviceId(),
        },
        body: JSON.stringify(body),
        signal,
        raw: true,
      })
      if (!res.ok) throw await readError(res)
      const model = res.headers.get('x-dj-model') || DJ_MODEL
      const rem = Number(res.headers.get('x-dj-remaining') ?? NaN)
      await pump(res, s => { for (const it of parser.feed(s)) onItem(it) }, signal)
      for (const it of parser.flush()) onItem(it)
      return { model, remaining: Number.isFinite(rem) ? rem : undefined, good: parser.good, bad: parser.bad }
    }
    const base = channel.baseUrl.trim().replace(/\/+$/, '')
    const model = channel.model?.trim()
    if (!base || !model) throw new DjError('config', 'AI not configured')
    const service = { baseUrl: base, model, apiKey: channel.apiKey, disableThinking: channel.disableThinking || isSiliconFlow(base) }
    const reasoningKey = `${base}\n${model}\n${!!channel.disableThinking}`
    for (;;) {
      const roomy = needsMoreTokens.has(reasoningKey)
      const chatBody = buildChatBody(body, model, { thinkingFlag: false })
      if (roomy) chatBody.max_tokens = REASONING_MAX_TOKENS
      const res = await requestChat(service, chatBody, signal)
      if (res.status === 429) throw new DjError('providerRate', 'provider rate limit', 429)
      if (!res.ok) throw await readError(res)
      let truncated = false
      try {
        for await (const text of readChatStream(res, info => { truncated = info.truncated })) {
          if (signal?.aborted) throw new DjError('aborted', 'aborted')
          for (const it of parser.feed(text)) onItem(it)
        }
      } catch (e) {
        if (!(e instanceof EmptyReplyError) || !e.truncated) throw e
        truncated = true
      }
      for (const it of parser.flush()) onItem(it)
      if (truncated) needsMoreTokens.add(reasoningKey) // later chunks get more room
      if (parser.good) break
      if (!truncated) throw new DjError('format', 'no valid marks')
      if (roomy) throw new DjError('thinking', 'output limit reached before any mark')
      parser = new NdjsonParser()
    }
    return { model, good: parser.good, bad: parser.bad }
  } catch (e) {
    throw classify(e)
  }
}
