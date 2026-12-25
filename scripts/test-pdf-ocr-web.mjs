// 网页版扫描识别的前后处理 (src/services/pdfOcr/ppocr.ts)。
//   npm run test:pdf-ocr-web
// 与原生端逐行对照 (真实模型): 先跑 cargo test pdf_ocr -- --ignored 生成 .json, 再
//   LIGHTREAD_OCR_WEB_MODELS=<onnx 目录> LIGHTREAD_OCR_PAGES=<PNG + JSON 目录> npm run test:pdf-ocr-web
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { deflateSync } from 'node:zlib'
import { WEB_OCR_PACK } from '../src/services/pdfOcr/webPack.ts'
import { decodeLine, decodePng, detectorInput, lineInput, parseCharset, textBoxes } from '../src/services/pdfOcr/ppocr.ts'

test('线上推理程序与依赖里的 onnxruntime-web 同一版本 (升级依赖后要重新发布识别包)', () => {
  const { version } = JSON.parse(readFileSync(new URL('../node_modules/onnxruntime-web/package.json', import.meta.url), 'utf8'))
  assert.equal(WEB_OCR_PACK.files.engine.name, `ort-wasm-simd-threaded-${version}.wasm.gz`)
})

const chunk = (type, body) => {
  const out = Buffer.alloc(body.length + 12)
  out.writeUInt32BE(body.length)
  out.write(type, 4, 'latin1')
  body.copy(out, 8)
  return out
}
function png(width, height, colorType, rows) {
  const head = Buffer.alloc(13)
  head.writeUInt32BE(width)
  head.writeUInt32BE(height, 4)
  head[8] = 8
  head[9] = colorType
  const data = deflateSync(Buffer.from(rows.flat()))
  return Buffer.concat([Buffer.alloc(8), chunk('IHDR', head), chunk('IDAT', data.subarray(0, 9)), chunk('IDAT', data.subarray(9)), chunk('IEND', Buffer.alloc(0))])
}

test('PNG: 五种行滤波、分段数据与灰度都还原成 RGB', async () => {
  // 每行的真值都是 10,20,30 / 40,50,60
  const rgb = await decodePng(png(2, 5, 2, [
    [0, 10, 20, 30, 40, 50, 60],
    [1, 10, 20, 30, 30, 30, 30],
    [2, 0, 0, 0, 0, 0, 0],
    [3, 5, 10, 15, 15, 15, 15],
    [4, 0, 0, 0, 0, 0, 0],
  ]))
  assert.deepEqual([...rgb.data], Array(5).fill([10, 20, 30, 40, 50, 60]).flat())
  assert.deepEqual([...(await decodePng(png(2, 1, 0, [[1, 7, 1]]))).data], [7, 7, 7, 8, 8, 8])
  await assert.rejects(decodePng(png(2000, 1, 0, [Array(2001).fill(0)])), /OCR_IMAGE/)
})

const blank = (width, height) => ({ width, height, data: new Uint8Array(width * height * 3).fill(255) })
function mapOf(image, paint) {
  const input = detectorInput(image)
  const [, , h, w] = input.tensor.dims
  const map = new Float32Array(w * h)
  for (let y = 0; y < input.height; y++) for (let x = 0; x < input.width; x++) if (paint(x, y)) map[y * w + x] = 0.9
  return { input, map }
}

test('文字框: 缩小的页换算回原图坐标, 按上下左右排列, 噪点和被围住的块不成框', () => {
  const image = blank(1920, 960) // 检测图缩到 960×480
  const inside = (x, y, [x0, y0, x1, y1]) => x >= x0 && x < x1 && y >= y0 && y < y1
  const { input, map } = mapOf(image, (x, y) =>
    inside(x, y, [300, 40, 480, 60]) || inside(x, y, [100, 40, 280, 60]) || inside(x, y, [10, 10, 12, 12])
    || (inside(x, y, [100, 200, 400, 300]) && !inside(x, y, [104, 204, 396, 296])) || inside(x, y, [200, 240, 260, 250]))
  assert.deepEqual([input.width, input.height, ...input.tensor.dims], [960, 480, 1, 3, 480, 960])
  const boxes = textBoxes(map, input, image)
  assert.equal(boxes.length, 3)
  assert.deepEqual(boxes.map(b => Math.round(b.rect[0] / 100)), [2, 6, 1])
  const [x0, y0, x1, y1] = boxes[0].rect
  assert.ok(x0 < 200 && x1 > 558 && y0 < 80 && y1 > 118, '外扩后包住整行')
  assert.ok(y1 - y0 < 100)
})

test('倾斜的行: 四角跟着转, 拉正后整行都是字的颜色', () => {
  const image = blank(640, 640)
  const slope = 0.1
  const on = (x, y) => x >= 100 && x < 500 && Math.abs(y - 200 - (x - 100) * slope) < 12
  for (let y = 0; y < 640; y++) for (let x = 0; x < 640; x++) if (on(x, y)) image.data.fill(0, (y * 640 + x) * 3, (y * 640 + x) * 3 + 3)
  const { input, map } = mapOf(image, on)
  const [box] = textBoxes(map, input, image)
  assert.ok(box.quad[1][1] - box.quad[0][1] > 30, '右上角比左上角低')
  const line = lineInput(image, box)
  const [, , h, w] = line.dims
  assert.equal(h, 48)
  for (const x of [0.15, 0.5, 0.85]) assert.ok(line.data[24 * w + Math.round(w * x)] < -0.9, `中线 ${x} 处是黑的`)
  assert.ok(line.data[w + 20] > 0.9, '上边缘是白的')
})

test('CTC: 去空白与连续重复, 标点门槛低于汉字, 把握不足的行丢掉', () => {
  const charset = parseCharset('轻\n阅\n，\n')
  assert.deepEqual(charset, ['', '轻', '阅', '，', ' '])
  const steps = list => Float32Array.from(list.flatMap(([i, p]) => charset.map((_, k) => (k === i ? p : 0.01))))
  assert.equal(decodeLine(steps([[1, 0.9], [1, 0.9], [0, 0.9], [1, 0.9], [3, 0.2], [4, 0.9], [2, 0.8]]), 5, charset).text, '轻轻， 阅')
  assert.equal(decodeLine(steps([[1, 0.9], [2, 0.2]]), 5, charset).text, '轻')
  assert.equal(decodeLine(steps([[1, 0.45], [2, 0.4]]), 5, charset), null)
  assert.equal(decodeLine(steps([[0, 0.9]]), 5, charset), null)
})

const { LIGHTREAD_OCR_WEB_MODELS: models, LIGHTREAD_OCR_PAGES: pages } = process.env
test('真实模型: 与原生端逐行一致', { skip: !models || !pages }, async t => {
  const ort = await import('onnxruntime-web/wasm')
  ort.env.wasm.numThreads = 1
  const open = kind => ort.InferenceSession.create(readFileSync(join(models, `PP-OCRv6_small_${kind}_f16.onnx`)))
  const det = await open('det')
  const rec = await open('rec')
  const charset = parseCharset(readFileSync(join(models, 'ppocr_keys_v6_small.txt'), 'utf8'))
  const run = async (session, { data, dims }) => (await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', data, dims) }))[session.outputNames[0]]
  let same = 0
  let total = 0
  for (const name of readdirSync(pages).filter(n => n.endsWith('.png'))) {
    const started = performance.now()
    const image = await decodePng(readFileSync(join(pages, name)))
    const input = detectorInput(image)
    const boxes = textBoxes((await run(det, input.tensor)).data, input, image)
    const found = performance.now()
    const lines = []
    for (const box of boxes) {
      const out = await run(rec, lineInput(image, box))
      const line = decodeLine(out.data, out.dims[2], charset)
      if (line) lines.push({ ...line, box: box.rect })
    }
    const native = JSON.parse(readFileSync(join(pages, name.replace('.png', '.json')), 'utf8'))
    const near = (a, b) => a.box.every((v, i) => Math.abs(v - b.box[i]) <= 4)
    const missed = native.filter(n => !lines.some(l => l.text === n.text && near(l, n)))
    same += native.length - missed.length
    total += native.length
    t.diagnostic(`${name}: 网页 ${lines.length} 行 / 原生 ${native.length} 行, 不同 ${missed.length}; 检测 ${Math.round(found - started)}ms, 识别 ${Math.round(performance.now() - found)}ms`)
    for (const n of missed.slice(0, 4)) t.diagnostic(`  原生「${n.text}」 网页「${lines.find(l => near(l, n))?.text ?? '无'}」`)
  }
  assert.ok(total > 0)
  assert.ok(same / total > 0.95, `${same}/${total} 行一致`)
})
