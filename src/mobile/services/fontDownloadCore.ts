/**
 * 字体资源下载的纯逻辑 (mobile/services/fontResources.ts 用, node --test 直接测: scripts/test-app-fonts.mjs):
 * 依次试各个下载地址; 同一款字体同时只装一次。
 */

/** 字体包的下载地址, 按顺序尝试: 先 url, 再 mirrors (内容相同, 都按登记的大小与 SHA-256 校验) */
export const fontSources = (font: { url: string; mirrors?: readonly string[] }) => [font.url, ...(font.mirrors ?? [])]

/**
 * 只在读响应期间跟着 signal 取消的信号。读完后 release: 之后外面再取消 (下载完成时提示面板收起就会取消它的等待),
 * 不再传到网络层。原生 HTTP 在读完时已经关掉响应, 这时再取消会报「resource id is invalid」。
 */
export function abortWhileReading(signal: AbortSignal) {
  const controller = new AbortController()
  const forward = () => controller.abort()
  if (signal.aborted) forward()
  else signal.addEventListener('abort', forward)
  return { signal: controller.signal, release: () => signal.removeEventListener('abort', forward) }
}

const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError' })

/**
 * 依次用每个地址下载, 前一个失败 (网络错误、HTTP 状态不对、大小或摘要不对) 才试下一个;
 * 取消后不再试。都失败时抛最后一个地址的错误。
 */
export async function fromFirstSource<T>(urls: readonly string[], signal: AbortSignal, attempt: (url: string) => Promise<T>): Promise<T> {
  let last: unknown = new Error('no download source')
  for (const url of urls) {
    if (signal.aborted) throw abortError()
    try {
      return await attempt(url)
    } catch (error) {
      if (signal.aborted) throw error
      last = error
    }
  }
  throw last
}

interface Flight<T> {
  promise: Promise<T>
  controller: AbortController
  listeners: Set<(fraction: number) => void>
  waiting: number
}

/**
 * 同一个 key 同时只跑一次 run (排版面板的下载提示和「更多字体」可能同时装同一款字体, 分块写入会交错成坏文件)。
 * 后来的调用等前一个的结果, 进度一起收到。
 * 取消: 一个调用方取消只让它自己的 promise 以 AbortError 结束; 所有等着的调用方都取消了, 才真正停下下载。
 */
export function createSingleFlight<T>(onProgress: (key: string, fraction: number | undefined) => void = () => {}) {
  const flights = new Map<string, Flight<T>>()

  return function join(key: string, signal: AbortSignal, progress: (fraction: number) => void, run: (signal: AbortSignal, progress: (fraction: number) => void) => Promise<T>): Promise<T> {
    if (signal.aborted) return Promise.reject(abortError())
    let flight = flights.get(key)
    if (!flight || flight.controller.signal.aborted) {
      // 被所有人取消、还没停下的那次可能还在写文件: 等它结束再开始新的一次
      const previous = flight?.promise.catch(() => {})
      const controller = new AbortController()
      const listeners = new Set<(fraction: number) => void>()
      const started: Flight<T> = { controller, listeners, waiting: 0, promise: Promise.resolve() as Promise<T> }
      started.promise = (async () => {
        try {
          await previous
          if (controller.signal.aborted) throw abortError()
          return await run(controller.signal, fraction => {
            onProgress(key, fraction)
            for (const listener of listeners) listener(fraction)
          })
        } finally {
          if (flights.get(key) === started) {
            flights.delete(key)
            onProgress(key, undefined)
          }
        }
      })()
      started.promise.catch(() => {})
      flights.set(key, started)
      onProgress(key, 0)
      flight = started
    }
    const current = flight
    current.waiting++
    current.listeners.add(progress)
    return new Promise<T>((resolve, reject) => {
      let settled = false
      const leave = () => {
        if (settled) return false
        settled = true
        current.listeners.delete(progress)
        signal.removeEventListener('abort', onAbort)
        current.waiting--
        return true
      }
      const onAbort = () => {
        if (!leave()) return
        if (current.waiting === 0) current.controller.abort()
        reject(abortError())
      }
      signal.addEventListener('abort', onAbort)
      current.promise.then(value => { if (leave()) resolve(value) }, error => { if (leave()) reject(error) })
    })
  }
}
