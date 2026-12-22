import type { FetchFn } from './accountRemote.ts'

export const ACCOUNT_ORIGIN = 'https://sync.jiangshu.ai'
export const SYNC_EDGE = 'https://sync-edge.jiangshu.ai'

interface Reply {
  status: number
  json: unknown
}

type RequestOptions = Parameters<FetchFn>[1]

async function attempt(
  fetchFn: FetchFn, url: string, init: RequestOptions, timeoutMs: number, fastConnect: boolean,
): Promise<Reply> {
  const controller = new AbortController()
  const deadline = setTimeout(() => controller.abort(), timeoutMs)
  // GET 返回响应头后仍给大文档完整的下载时间。PUT 需先发完请求体，不能套用短超时。
  const connect = fastConnect && init.method === 'GET' ? setTimeout(() => controller.abort(), 6000) : undefined
  try {
    const res = await fetchFn(url, { ...init, signal: controller.signal })
    clearTimeout(connect)
    const text = await res.text()
    let json: unknown = null
    if (text) {
      try { json = JSON.parse(text) } catch { /* 非 JSON，如网关错误页 */ }
    }
    return { status: res.status, json }
  } finally {
    clearTimeout(connect)
    clearTimeout(deadline)
  }
}

function syncReply(path: string, reply: Reply): Reply {
  const { status, json } = reply
  if (status < 200 || status >= 300) return reply
  // 网络登录页等也可能返回 200，不能误认成空书库或写入成功。
  if (path === '/v1/docs') {
    if (status === 200 && Array.isArray((json as { docs?: unknown } | null)?.docs)) return reply
  } else if (status === 204) return reply
  return { status: 502, json: null }
}

export function createAccountTransport(now = Date.now) {
  let retryEdgeAt = 0
  return async (base: string, path: string, init: RequestOptions, timeoutMs: number, fetchFn: FetchFn): Promise<Reply> => {
    const sync = (init.method === 'GET' && path === '/v1/docs')
      || (init.method === 'PUT' && /^\/v1\/docs\/[A-Za-z0-9_-]{1,64}$/.test(path))
    // 自定义服务永远不向其他域名发送用户凭据。验证码、注销等操作不重放。
    if (base !== SYNC_EDGE || !sync) return attempt(fetchFn, base + path, init, timeoutMs, false)

    const first = now() >= retryEdgeAt ? SYNC_EDGE : ACCOUNT_ORIGIN
    const second = first === SYNC_EDGE ? ACCOUNT_ORIGIN : SYNC_EDGE
    const send = async (host: string, fast: boolean) =>
      syncReply(path, await attempt(fetchFn, host + path, init, timeoutMs, fast))

    try {
      const result = await send(first, true)
      if (result.status !== 408 && result.status < 500) return result
    } catch {
      // DNS、连接、超时或读取响应中断。只在另一条线路重试一次。
    }
    if (first === SYNC_EDGE) retryEdgeAt = now() + 60_000
    const result = await send(second, false)
    if (second === SYNC_EDGE && result.status < 400) retryEdgeAt = 0
    return result
  }
}
