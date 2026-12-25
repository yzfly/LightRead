/**
 * 网页版的离线识别包: 登记、下载、校验与存放 (Cache API, 断网可用)。
 * 四个文件都放在 R2 `lightread-assets`, 地址含摘要; 换文件用 scripts/publish-ocr-web.mjs 上传。
 * 推理程序的版本必须与依赖里的 onnxruntime-web 一致 (test:pdf-ocr-web 检查)。
 */
export interface PackFile {
  name: string
  bytes: number
  sha256: string
}

export const WEB_OCR_PACK = {
  /** 参与缓存键: 换模型或改识别规则时递增 */
  version: 'ppocr-v6-small-web-1',
  files: {
    engine: { name: 'ort-wasm-simd-threaded-1.31.1.wasm.gz', bytes: 3_799_557, sha256: 'ff3ceb5edf9744c42bf1467c8fe7d23c42b571ab7ada82a0dcdbad635964c3f9' },
    det: { name: 'PP-OCRv6_small_det_f16.onnx', bytes: 4_992_309, sha256: '57bf7a3c8dedac5c1384d1f4a85c7c629414f968bb7c97ac3d3a87603f43d41a' },
    rec: { name: 'PP-OCRv6_small_rec_f16.onnx', bytes: 10_647_034, sha256: '904721451d8e9f5dd0c1d8e43470db54497b70a4adec0e357190d183ff85ae70' },
    charset: { name: 'ppocr_keys_v6_small.txt', bytes: 74_947, sha256: 'b5f2bfe2bdd9448429e3e82b51c789775d9b42f2403d082b00662eb77e401c5d' },
  } satisfies Record<string, PackFile>,
}

const CACHE = 'lightread-ocr'
const HOST = 'https://lightread-assets.jiangshu.ai'
const files: PackFile[] = Object.values(WEB_OCR_PACK.files)

export const packKey = (f: PackFile) => `ocr-web/${f.sha256.slice(0, 16)}/${f.name}`
const packUrl = (f: PackFile) => `${HOST}/${packKey(f)}`

export async function readPackFile(file: PackFile): Promise<Response> {
  const hit = await (await caches.open(CACHE)).match(packUrl(file))
  if (!hit) throw new Error('OCR_NOT_INSTALLED')
  return hit
}

export async function packStatus() {
  const cache = await caches.open(CACHE)
  const present = await Promise.all(files.map(f => cache.match(packUrl(f))))
  return {
    version: WEB_OCR_PACK.version,
    bytes: files.reduce((n, f) => n + f.bytes, 0),
    installed: present.every(Boolean),
    downloaded: files.reduce((n, f, i) => n + (present[i] ? f.bytes : 0), 0),
  }
}

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('')

async function download(file: PackFile, signal: AbortSignal, onBytes: (received: number) => void): Promise<Uint8Array<ArrayBuffer>> {
  const res = await fetch(packUrl(file), { signal })
  if (!res.ok || !res.body) throw new Error(`OCR_DOWNLOAD_HTTP_${res.status}`)
  const data = new Uint8Array(file.bytes)
  let at = 0
  const reader = res.body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (at + value.length > data.length) {
      void reader.cancel()
      throw new Error('OCR_DOWNLOAD_INTEGRITY')
    }
    data.set(value, at)
    at += value.length
    onBytes(at)
  }
  if (at !== data.length || hex(await crypto.subtle.digest('SHA-256', data)) !== file.sha256) throw new Error('OCR_DOWNLOAD_INTEGRITY')
  return data
}

/** 逐个下载, 校验通过才存; 中断后已存好的文件不再下载 */
export async function installPack(signal: AbortSignal, update: (received: number) => void) {
  const cache = await caches.open(CACHE)
  const wanted = new Set(files.map(packUrl))
  for (const old of await cache.keys()) if (!wanted.has(old.url)) await cache.delete(old)
  let finished = 0
  for (const file of files) {
    if (!await cache.match(packUrl(file))) {
      const data = await download(file, signal, received => update(finished + received))
      signal.throwIfAborted()
      await cache.put(packUrl(file), new Response(data))
    }
    finished += file.bytes
    update(finished)
  }
}

export const removePack = async () => { await caches.delete(CACHE) }
