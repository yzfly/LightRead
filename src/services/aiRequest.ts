/**
 * One request path for every feature that uses an OpenAI-compatible service (chat, Dianjing, word and
 * book translation): endpoint, per-model parameters, and the fallback when a gateway rejects one of them.
 * Response parsing stays in ai.ts (readChatStream).
 */
import { fetchRemote } from './net'
import { errorCode, logFeature, serviceName } from './featureLog.ts'
import { t } from '../i18n'

export interface AiMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface ChatService {
  baseUrl: string
  model: string
  apiKey?: string
  /** Ask the service not to "think" first. Only for tasks with a fixed output format */
  disableThinking?: boolean
}

export interface ChatBody {
  model: string
  messages: AiMessage[]
  stream: boolean
  temperature: number
  max_tokens?: number
}

/** Accepts either the `/v1` base or the full endpoint that some providers put in their docs. */
export function chatCompletionsUrl(baseUrl: string): string {
  if (!/^https?:\/\/[^/]/i.test(baseUrl.trim())) throw new Error(t('ai.badUrl'))
  const url = new URL(baseUrl.trim())
  const path = url.pathname.replace(/\/+$/, '')
  url.pathname = /\/chat\/completions$/i.test(path) ? path : path + '/chat/completions'
  url.hash = ''
  return url.toString()
}

/** Some reasoning models reject temperature and max_tokens. Choose the right names before sending. */
export function compatibleChatBody(body: ChatBody) {
  if (!/(^|\/)(?:gpt-(?:[5-9]|\d{2,})|o[1-9])(?:[.-]|$)/i.test(body.model)) return body
  const { temperature, max_tokens, ...rest } = body
  return max_tokens ? { ...rest, max_completion_tokens: max_tokens } : rest
}

const isSiliconFlow = (url: string) => /siliconflow\.(cn|com)/i.test(url)

/** Ways to turn thinking off, most likely first. Gateways may use model aliases, so later ones are fallbacks. */
function thinkingOptions({ baseUrl, model, disableThinking }: ChatService): Record<string, unknown>[] {
  if (!disableThinking) return [{}]
  const flag = { enable_thinking: false }
  const typed = { thinking: { type: 'disabled' } }
  if (/(^|\/)gpt-5\.[1-9]/i.test(model)) return [{ reasoning_effort: 'none' }, {}]
  // GPT-6: the small models can skip thinking, the larger ones (6.2-sol, 6.3-astra) start at low (2026-12-26)
  if (/(^|\/)gpt-(?:[6-9]|\d{2,})(?:[.-]|$)/i.test(model)) return [{ reasoning_effort: 'none' }, { reasoning_effort: 'low' }, {}]
  if (/(^|\/)(gpt-5|o[1-9])/i.test(model)) return [{ reasoning_effort: 'minimal' }, {}]
  if (isSiliconFlow(baseUrl) || /dashscope\./i.test(baseUrl) || /qwen/i.test(model)) return [flag, typed, {}]
  return [typed, flag, {}]
}

const REJECTED = /unsupported|not supported|not (?:allowed|permitted)|unknown|unrecognized|unexpected|invalid|extra inputs|不支持|未知|无效/i

/**
 * Send one chat request. Error responses come back to the caller unread, except that a clear rejection of the
 * thinking parameter is retried with the next variant. `headers` is for channel-specific extras.
 */
export async function requestChat(service: ChatService, body: ChatBody, signal?: AbortSignal, headers: Record<string, string> = {}): Promise<Response> {
  const started = performance.now()
  // Until the answer begins; the model's name only for public services, a private one may say who runs it
  const line = (fields: { status?: number; error?: string }) => {
    const name = serviceName(service.baseUrl)
    logFeature('ai', 'request', {
      service: name, model: name === 'custom' || name === 'local' ? undefined : service.model,
      chars: body.messages.reduce((sum, m) => sum + m.content.length, 0), stream: body.stream,
      ms: Math.round(performance.now() - started), ...fields,
    }, fields.error !== undefined && fields.error !== 'cancelled' || (fields.status ?? 0) >= 400 ? 'warn' : 'info')
  }
  try {
    const res = await sendChat(service, body, signal, headers)
    line({ status: res.status })
    return res
  } catch (error) {
    line({ error: signal?.aborted ? 'cancelled' : errorCode(error) })
    throw error
  }
}

async function sendChat(service: ChatService, body: ChatBody, signal?: AbortSignal, headers: Record<string, string> = {}): Promise<Response> {
  const url = chatCompletionsUrl(service.baseUrl)
  const key = service.apiKey?.trim()
  const variants = thinkingOptions(service)
  for (let i = 0; ; i++) {
    const res = await fetchRemote(url, undefined, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'text/event-stream, application/json',
        ...(key ? { authorization: `Bearer ${key}` } : {}),
        ...headers,
      },
      body: JSON.stringify({ ...compatibleChatBody(body), ...variants[i] }),
      signal,
      raw: true,
    })
    if (i + 1 >= variants.length || (res.status !== 400 && res.status !== 422)) return res
    const text = await res.text().catch(() => '')
    const field = Object.keys(variants[i])[0]
    if (!text.toLowerCase().includes(field) || !REJECTED.test(text)) {
      return new Response(text, { status: res.status, statusText: res.statusText })
    }
  }
}
