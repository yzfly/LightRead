/**
 * AI 请求出错时给读者看的话: 把状态码、超时、断网这些原始报错认成几种读者能处理的情况 (文案 key 在 ai.err*),
 * 认不出来的只留服务端自己写的那句。纯函数, 测试见 scripts/test-ai-error.mjs。
 */
export interface AiErrorInfo {
  /** 认出来的情况对应的文案 key; 认不出来时没有 */
  key?: string
  params?: Record<string, string | number>
  /** 原始信息里读者看得懂的部分: 服务端 JSON 里的 message, 没有就是原文 */
  detail: string
}

type Translate = (key: string, params?: Record<string, string | number>) => string

const DETAIL_MAX = 160

export function explainAiError(e: unknown): AiErrorInfo {
  const raw = String((e as { message?: unknown } | null)?.message ?? e ?? '').trim()
  const http = raw.match(/^(\d{3})\s+([\s\S]*)$/)
  const status = http ? Number(http[1]) : 0
  let detail = http ? http[2].trim() : raw
  let code = ''
  try {
    const body = JSON.parse(detail)
    const err = body?.error ?? body
    if (typeof err?.message === 'string' && err.message.trim()) detail = err.message.trim()
    else if (typeof err === 'string' && err.trim()) detail = err.trim()
    if (typeof err?.code === 'string') code = err.code
  } catch {
    // 不是 JSON: 原样留着
  }
  detail = detail.slice(0, DETAIL_MAX)

  const timeout = raw.match(/^timeout (\d+)s$/)
  if (timeout) return { key: 'ai.errTimeout', params: { n: Number(timeout[1]) }, detail }
  if (raw.includes('LOCAL_LLM_CRASHED')) return { key: 'ai.errLocalCrashed', detail }
  if (status === 401 || status === 403) return { key: 'ai.errKey', detail }
  if (status === 404) return { key: 'ai.errNotFound', detail }
  if (status === 429) return { key: code === 'quota' || code === 'budget' ? 'ai.errQuota' : 'ai.errRate', detail }
  if (!status && /failed to fetch|networkerror|load failed|error sending request|connection refused|dns error/i.test(raw)) return { key: 'ai.errNetwork', detail }
  return { detail }
}

/** 认出来的情况给整句人话, 认不出来的给服务端的那句 */
export function aiErrorText(e: unknown, t: Translate): string {
  const info = explainAiError(e)
  return info.key ? t(info.key, info.params) : info.detail
}

/** 一句完整的失败提示: 认出来的情况就是那句人话, 认不出来的是「没能获得回答」加服务端的那句 */
export function aiFailureText(e: unknown, t: Translate): string {
  const info = explainAiError(e)
  if (info.key) return t(info.key, info.params)
  return info.detail ? t('ai.requestFailedDetail', { msg: info.detail }) : t('ai.requestFailed')
}
