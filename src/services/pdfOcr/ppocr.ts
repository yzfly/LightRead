/**
 * PP-OCRv6 的前后处理 (网页版识别用, 纯函数)。
 * 步骤与阈值对应原生端 ocr-rs 2.4.1 (src-tauri/src/pdf_ocr), 同一页两边给出同样的行;
 * 对照测试见 scripts/test-pdf-ocr-web.mjs。
 */

/** 8 位 RGB, 每像素 3 字节 */
export interface Rgb {
  width: number
  height: number
  data: Uint8Array
}

type Point = [number, number]

export interface TextBox {
  /** 左上、右上、右下、左下, 原图像素 */
  quad: [Point, Point, Point, Point]
  /** 外接矩形 [左, 上, 右, 下] */
  rect: [number, number, number, number]
}

export interface Tensor {
  data: Float32Array
  dims: [number, number, number, number]
}

const MAX_SIDE = 960
const MASK_THRESHOLD = 0.3
const MIN_BOX_AREA = 16
const UNCLIP = 1.5
const LINE_HEIGHT = 48
const MIN_CHAR = 0.3
const MIN_PUNCT = 0.1
const MIN_LINE = 0.5
const PUNCT = new Set([...',.!?;:"\'()[]{}-_/\\|@#$%&*+=~，。！？；：、「」『』（）【】《》—…·～'])

const clamp = (v: number, low: number, high: number) => Math.max(low, Math.min(high, v))
const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1])

/** 8 位、不交错的灰度或 RGB(A) PNG (MuPDF 输出的就是这种)。不经过 canvas: 有的浏览器会给 canvas 读数加噪声 */
export async function decodePng(png: Uint8Array): Promise<Rgb> {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
  let width = 0
  let height = 0
  let channels = 0
  const idat: BlobPart[] = []
  for (let at = 8; at + 8 <= png.length;) {
    const size = view.getUint32(at)
    const type = String.fromCharCode(...png.subarray(at + 4, at + 8))
    const body = png.subarray(at + 8, at + 8 + size)
    if (type === 'IHDR') {
      width = view.getUint32(at + 8)
      height = view.getUint32(at + 12)
      channels = ({ 0: 1, 2: 3, 4: 2, 6: 4 } as Record<number, number>)[body[9]!] ?? 0
      if (body[8] !== 8 || !channels || body[12]) throw new Error('OCR_IMAGE')
    } else if (type === 'IDAT') {
      idat.push(body as BlobPart)
    } else if (type === 'IEND') break
    at += size + 12
  }
  if (!width || !height || width > 1600 || height > 1600) throw new Error('OCR_IMAGE')
  const raw = new Uint8Array(await new Response(
    new Blob(idat).stream().pipeThrough(new DecompressionStream('deflate')),
  ).arrayBuffer())
  const stride = width * channels
  if (raw.length < (stride + 1) * height) throw new Error('OCR_IMAGE')
  const data = new Uint8Array(width * height * 3)
  let above = new Uint8Array(stride)
  for (let y = 0; y < height; y++) {
    const start = y * (stride + 1)
    const filter = raw[start]
    const row = raw.subarray(start + 1, start + 1 + stride)
    for (let i = 0; i < stride; i++) {
      const left = i >= channels ? row[i - channels]! : 0
      const up = above[i]!
      if (filter === 1) row[i] = row[i]! + left
      else if (filter === 2) row[i] = row[i]! + up
      else if (filter === 3) row[i] = row[i]! + ((left + up) >> 1)
      else if (filter === 4) {
        const corner = i >= channels ? above[i - channels]! : 0
        const p = left + up - corner
        const a = Math.abs(p - left)
        const b = Math.abs(p - up)
        const c = Math.abs(p - corner)
        row[i] = row[i]! + (a <= b && a <= c ? left : b <= c ? up : corner)
      }
    }
    above = row
    for (let x = 0; x < width; x++) {
      const from = x * channels
      const to = (y * width + x) * 3
      data[to] = row[from]!
      data[to + 1] = row[channels > 2 ? from + 1 : from]!
      data[to + 2] = row[channels > 2 ? from + 2 : from]!
    }
  }
  return { width, height, data }
}

/** 一个方向上的 Lanczos3 权重 */
function lanczos(from: number, to: number) {
  const scale = from / to
  const radius = 3 * scale
  const sinc = (x: number) => (x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x))
  return Array.from({ length: to }, (_, i) => {
    const center = (i + 0.5) * scale
    const first = Math.max(0, Math.floor(center - radius))
    const last = Math.min(from, Math.ceil(center + radius))
    const weights = new Float32Array(last - first)
    let sum = 0
    for (let j = first; j < last; j++) {
      const x = (j + 0.5 - center) / scale
      const w = Math.abs(x) < 3 ? sinc(x) * sinc(x / 3) : 0
      weights[j - first] = w
      sum += w
    }
    for (let j = 0; j < weights.length; j++) weights[j] = weights[j]! / sum
    return { first, weights }
  })
}

function shrink(image: Rgb): Rgb {
  const longest = Math.max(image.width, image.height)
  if (longest <= MAX_SIDE) return image
  const width = Math.round(image.width * MAX_SIDE / longest)
  const height = Math.round(image.height * MAX_SIDE / longest)
  const across = new Uint8ClampedArray(width * image.height * 3)
  lanczos(image.width, width).forEach(({ first, weights }, x) => {
    for (let y = 0; y < image.height; y++) {
      for (let c = 0; c < 3; c++) {
        let sum = 0
        let at = (y * image.width + first) * 3 + c
        for (let j = 0; j < weights.length; j++, at += 3) sum += image.data[at]! * weights[j]!
        across[(y * width + x) * 3 + c] = sum
      }
    }
  })
  const data = new Uint8ClampedArray(width * height * 3)
  const stride = width * 3
  const line = new Float32Array(stride)
  lanczos(image.height, height).forEach(({ first, weights }, y) => {
    line.fill(0)
    for (let j = 0; j < weights.length; j++) {
      const from = (first + j) * stride
      const w = weights[j]!
      for (let i = 0; i < stride; i++) line[i] = line[i]! + across[from + i]! * w
    }
    data.set(line, y * stride)
  })
  return { width, height, data: new Uint8Array(data.buffer) }
}

export interface DetectorInput {
  tensor: Tensor
  /** 张量里真正有图的部分, 其余是补到 32 倍数的空白 */
  width: number
  height: number
}

export function detectorInput(image: Rgb): DetectorInput {
  const { width, height, data } = shrink(image)
  const w = Math.ceil(width / 32) * 32
  const h = Math.ceil(height / 32) * 32
  const plane = w * h
  const out = new Float32Array(plane * 3)
  const mean = [0.485, 0.456, 0.406]
  const std = [0.229, 0.224, 0.225]
  for (let c = 0; c < 3; c++) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        out[c * plane + y * w + x] = (data[(y * width + x) * 3 + c]! / 255 - mean[c]!) / std[c]!
      }
    }
  }
  return { tensor: { data: out, dims: [1, 3, h, w] }, width, height }
}

function convexHull(points: Point[]): Point[] {
  points.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const half = (list: Point[]) => {
    const out: Point[] = []
    for (const p of list) {
      while (out.length > 1) {
        const [ax, ay] = out[out.length - 2]!
        const [bx, by] = out[out.length - 1]!
        if ((bx - ax) * (p[1] - ay) - (by - ay) * (p[0] - ax) > 0) break
        out.pop()
      }
      out.push(p)
    }
    out.pop()
    return out
  }
  return [...half(points), ...half([...points].reverse())]
}

function orderCorners(points: Point[]): TextBox['quad'] {
  const pick = (score: (p: Point) => number) => points.reduce((best, p) => (score(p) > score(best) ? p : best))
  return [
    pick(p => -p[0] - p[1]),
    pick(p => p[0] - p[1]),
    pick(p => p[0] + p[1]),
    pick(p => p[1] - p[0]),
  ]
}

/** 包住凸包的最小面积矩形, 按 DB 的规则外扩后取四角 */
function expandedCorners(hull: Point[]): Point[] | null {
  let best: { area: number; w: number; h: number; cx: number; cy: number; cos: number; sin: number } | null = null
  for (let i = 0; i < hull.length; i++) {
    const [ax, ay] = hull[i]!
    const [bx, by] = hull[(i + 1) % hull.length]!
    const angle = Math.atan2(by - ay, bx - ax)
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
    for (const [px, py] of hull) {
      const x = px * cos + py * sin
      const y = py * cos - px * sin
      x0 = Math.min(x0, x)
      x1 = Math.max(x1, x)
      y0 = Math.min(y0, y)
      y1 = Math.max(y1, y)
    }
    const w = x1 - x0
    const h = y1 - y0
    if (w <= 0 || h <= 0 || (best && w * h >= best.area)) continue
    const mx = (x0 + x1) / 2
    const my = (y0 + y1) / 2
    best = { area: w * h, w, h, cx: mx * cos - my * sin, cy: mx * sin + my * cos, cos, sin }
  }
  if (!best || best.area < MIN_BOX_AREA) return null
  const { area, w, h, cx, cy, cos, sin } = best
  const grow = Math.max(1, area * UNCLIP / (2 * (w + h)))
  const hw = w / 2 + grow
  const hh = h / 2 + grow
  return ([[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]] as Point[])
    .map(([x, y]) => [cx + x * cos - y * sin, cy + x * sin + y * cos])
}

/** 检测模型的概率图 → 文字框, 从上到下、从左到右 */
export function textBoxes(map: ArrayLike<number>, input: DetectorInput, image: Rgb): TextBox[] {
  const stride = input.tensor.dims[3]
  const { width, height } = input
  // 0 未访问的背景, 1 未访问的文字, 2 与页边相连的背景, 3 已归入某块的文字
  const mask = new Uint8Array(width * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) mask[y * width + x] = map[y * stride + x]! > MASK_THRESHOLD ? 1 : 0
  }
  const stack: number[] = []
  const outside = (at: number) => {
    if (mask[at] === 0) {
      mask[at] = 2
      stack.push(at)
    }
  }
  for (let x = 0; x < width; x++) {
    outside(x)
    outside((height - 1) * width + x)
  }
  for (let y = 0; y < height; y++) {
    outside(y * width)
    outside(y * width + width - 1)
  }
  while (stack.length) {
    const at = stack.pop()!
    const x = at % width
    if (x) outside(at - 1)
    if (x < width - 1) outside(at + 1)
    if (at >= width) outside(at - width)
    if (at + width < mask.length) outside(at + width)
  }

  const boxes: TextBox[] = []
  const sx = image.width / width
  const sy = image.height / height
  for (let start = 0; start < mask.length; start++) {
    if (mask[start] !== 1) continue
    // 被另一块文字围在里面的 (如边框里的字) 不单独成框
    let nested = true
    const rows = new Map<number, Point>()
    mask[start] = 3
    stack.push(start)
    while (stack.length) {
      const at = stack.pop()!
      const x = at % width
      const y = (at - x) / width
      const row = rows.get(y)
      if (!row) rows.set(y, [x, x])
      else if (x < row[0]) row[0] = x
      else if (x > row[1]) row[1] = x
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx
          const ny = y + dy
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) {
            nested = false
            continue
          }
          const next = ny * width + nx
          if (mask[next] === 1) {
            mask[next] = 3
            stack.push(next)
          } else if (mask[next] === 2 && (!dx || !dy)) nested = false
        }
      }
    }
    if (nested) continue
    const edge: Point[] = []
    for (const [y, [x0, x1]] of rows) {
      edge.push([x0, y])
      if (x1 > x0) edge.push([x1, y])
    }
    const corners = edge.length > 2 && expandedCorners(convexHull(edge))
    if (!corners) continue
    const quad = orderCorners(corners.map(([x, y]) => [
      clamp(clamp(x, 0, width - 1) * sx, 0, image.width - 1),
      clamp(clamp(y, 0, height - 1) * sy, 0, image.height - 1),
    ]))
    const xs = quad.map(p => p[0])
    const ys = quad.map(p => p[1])
    const rect: TextBox['rect'] = [
      Math.floor(Math.min(...xs)), Math.floor(Math.min(...ys)), Math.ceil(Math.max(...xs)), Math.ceil(Math.max(...ys)),
    ]
    if (rect[2] > rect[0] && rect[3] > rect[1]) boxes.push({ quad, rect })
  }
  return boxes.sort((a, b) => a.rect[1] - b.rect[1] || a.rect[0] - b.rect[0])
}

/** 把一个文字框拉正成识别模型要的 48 像素高的一行 */
export function lineInput(image: Rgb, { quad }: TextBox): Tensor {
  const [p0, p1, p2, p3] = quad
  const w = Math.max(1, distance(p0, p1), distance(p3, p2))
  const h = Math.max(1, distance(p0, p3), distance(p1, p2))
  const width = Math.max(2, Math.round(w / h * LINE_HEIGHT))
  const plane = width * LINE_HEIGHT
  const out = new Float32Array(plane * 3)
  // 单位正方形到四边形的透视变换
  const dx1 = p1[0] - p2[0], dy1 = p1[1] - p2[1]
  const dx2 = p3[0] - p2[0], dy2 = p3[1] - p2[1]
  const dx3 = p0[0] - p1[0] + p2[0] - p3[0], dy3 = p0[1] - p1[1] + p2[1] - p3[1]
  const det = dx1 * dy2 - dx2 * dy1 || 1
  const g = (dx3 * dy2 - dx2 * dy3) / det
  const k = (dx1 * dy3 - dx3 * dy1) / det
  const ax = p1[0] - p0[0] + g * p1[0], bx = p3[0] - p0[0] + k * p3[0]
  const ay = p1[1] - p0[1] + g * p1[1], by = p3[1] - p0[1] + k * p3[1]
  const stride = image.width * 3
  for (let y = 0; y < LINE_HEIGHT; y++) {
    const v = y / (LINE_HEIGHT - 1)
    for (let x = 0; x < width; x++) {
      const u = x / (width - 1)
      const z = g * u + k * v + 1
      const sx = (ax * u + bx * v + p0[0]) / z
      const sy = (ay * u + by * v + p0[1]) / z
      const left = Math.floor(sx)
      const top = Math.floor(sy)
      const at = y * width + x
      if (left < 0 || top < 0 || left + 1 >= image.width || top + 1 >= image.height) {
        out[at] = out[at + plane] = out[at + plane * 2] = 1
        continue
      }
      const fx = sx - left
      const fy = sy - top
      const from = top * stride + left * 3
      for (let c = 0; c < 3; c++) {
        const i = from + c
        const upper = image.data[i]! * (1 - fx) + image.data[i + 3]! * fx
        const lower = image.data[i + stride]! * (1 - fx) + image.data[i + stride + 3]! * fx
        out[at + plane * c] = Math.floor(upper * (1 - fy) + lower * fy) / 127.5 - 1
      }
    }
  }
  return { data: out, dims: [1, 3, LINE_HEIGHT, width] }
}

/** 字典文件 → 字表。第 0 类是 CTC 空白, 最后一类是空格 */
export function parseCharset(text: string): string[] {
  const lines = text.split('\n').map(line => line.replace(/\r$/, ''))
  if (lines[lines.length - 1] === '') lines.pop()
  return ['', ...lines, ' ']
}

/** 识别模型的输出 (时间步 × 字) → 一行文字。整行把握不足时返回 null */
export function decodeLine(probs: ArrayLike<number>, classes: number, charset: string[]) {
  let text = ''
  let sum = 0
  let count = 0
  let previous = 0
  for (let at = 0; at + classes <= probs.length; at += classes) {
    let best = 0
    let score = -Infinity
    for (let i = 0; i < classes; i++) {
      if (probs[at + i]! > score) {
        score = probs[at + i]!
        best = i
      }
    }
    const char = charset[best]
    if (best && best !== previous && char !== undefined && score >= (PUNCT.has(char) ? MIN_PUNCT : MIN_CHAR)) {
      text += char
      sum += score
      count++
    }
    previous = best
  }
  return count && sum / count >= MIN_LINE ? { text, score: sum / count } : null
}
