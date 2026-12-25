/**
 * 网页版识别 Worker: 每个都能认行, 第一个另外负责找文字框。
 * 消息 open → (page → line*)*; 每条带 id, 回复同 id。
 */
import * as ort from 'onnxruntime-web/wasm'
import { decodeLine, decodePng, detectorInput, lineInput, parseCharset, textBoxes, type Rgb, type Tensor, type TextBox } from './ppocr.ts'
import { readPackFile, WEB_OCR_PACK } from './webPack.ts'

let det: ort.InferenceSession | null = null
let rec: ort.InferenceSession
let charset: string[] = []
let image: Rgb

async function open(detector: boolean) {
  const { files } = WEB_OCR_PACK
  // 页面没有跨源隔离, 用不了多线程; 并行靠多开 Worker
  ort.env.wasm.numThreads = 1
  const engine = (await readPackFile(files.engine)).body!.pipeThrough(new DecompressionStream('gzip'))
  ort.env.wasm.wasmBinary = await new Response(engine).arrayBuffer()
  const session = async (file: typeof files.det) => ort.InferenceSession.create(await (await readPackFile(file)).arrayBuffer())
  rec = await session(files.rec)
  if (detector) det = await session(files.det)
  charset = parseCharset(await (await readPackFile(files.charset)).text())
}

async function infer(session: ort.InferenceSession, { data, dims }: Tensor) {
  const input = new ort.Tensor('float32', data, dims)
  const out = await session.run({ [session.inputNames[0]!]: input })
  return out[session.outputNames[0]!]!
}

async function readPage(png: ArrayBuffer): Promise<TextBox[]> {
  image = await decodePng(new Uint8Array(png))
  if (!det) return []
  const input = detectorInput(image)
  const map = await infer(det, input.tensor)
  return textBoxes(map.data as Float32Array, input, image)
}

async function readLine(box: TextBox) {
  const out = await infer(rec, lineInput(image, box))
  return decodeLine(out.data as Float32Array, out.dims[2]!, charset)
}

self.onmessage = async (e: MessageEvent) => {
  const { id, type } = e.data
  const post = (msg: unknown) => (self as unknown as Worker).postMessage(msg)
  try {
    const value = type === 'open' ? await open(e.data.detector)
      : type === 'page' ? await readPage(e.data.png)
        : await readLine(e.data.box)
    post({ id, value })
  } catch (err: any) {
    post({ id, error: String(err?.message ?? err) })
  }
}
