// PDF 文字的字号要算上文字矩阵的缩放 (services/pdfium.ts 的 scaledFontSize, 2026-12-19)。
// 现象: LaTeX / Ghostscript 出的 PDF 常写「字号 1 + 矩阵放大 12 倍」, PDFium 的 FPDFText_GetFontSize 只给 1;
// 断 run 和分行的容差都按字号算, 字号是 1 时每个字母各成一段, 底边差 0.3pt 的字母被分到不同的行,
// 段落文字变成乱序 (「F r l I n r m i n P … edeafoato」), PDF 翻译和 AI 拿到的都是乱码。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { init } from '@embedpdf/pdfium'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('pdfium.wasm?url')) return { shortCircuit: true, url: 'data:text/javascript,export default ""' }
    if (specifier === './diagnostics') return { shortCircuit: true, url: 'data:text/javascript,export const logEvent = () => {}' }
    // src 里的相对导入不带扩展名 (由 vite 解析)
    if (/^\.\.?\//.test(specifier) && !/\.[a-z]+$/.test(specifier) && context.parentURL?.includes('/src/')) return nextResolve(`${specifier}.ts`, context)
    return nextResolve(specifier, context)
  },
})
const { scaledFontSize, textRuns } = await import('../src/services/pdfium.ts')

/** 一页一行字的最小 PDF: 字号 fontSize, 文字矩阵缩放 scale */
function tinyPdf(fontSize, scale, text) {
  const content = `BT /F1 ${fontSize} Tf ${scale} 0 0 ${scale} 72 700 Tm (${text}) Tj ET`
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let pdf = '%PDF-1.4\n'
  const offsets = objects.map((body, i) => { const at = pdf.length; pdf += `${i + 1} 0 obj\n${body}\nendobj\n`; return at })
  const xref = pdf.length
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(pdf, 'latin1')
}

const m = await init({ wasmBinary: readFileSync(new URL(import.meta.resolve('@embedpdf/pdfium/pdfium.wasm'))) })
m.PDFiumExt_Init()

/** 与 pdfium.ts 的 readText 同一套取值, 字号经 size(nominal, c, d) 决定 */
function readModel(bytes, size) {
  const ptr = m.pdfium.wasmExports.malloc(bytes.length)
  m.pdfium.HEAPU8.set(bytes, ptr)
  const doc = m.FPDF_LoadMemDocument(ptr, bytes.length, 0)
  const page = m.FPDF_LoadPage(doc, 0)
  const tp = m.FPDFText_LoadPage(page)
  const count = m.FPDFText_CountChars(tp)
  const model = { count, codes: new Uint32Array(count), boxes: new Float32Array(count * 4), sizes: new Float32Array(count), lines: [{ start: 0, end: count - 1 }] }
  const buf = m.pdfium.wasmExports.malloc(32)
  for (let i = 0; i < count; i++) {
    model.codes[i] = m.FPDFText_GetUnicode(tp, i)
    const ok = m.FPDFText_GetMatrix(tp, i, buf)
    model.sizes[i] = size(m.FPDFText_GetFontSize(tp, i), ok ? m.pdfium.getValue(buf + 8, 'float') : 0, ok ? m.pdfium.getValue(buf + 12, 'float') : 0)
    if (m.FPDFText_GetCharBox(tp, i, buf, buf + 8, buf + 16, buf + 24)) {
      const [left, right, bottom, top] = [0, 8, 16, 24].map(o => m.pdfium.getValue(buf + o, 'double'))
      model.boxes.set([left, 792 - top, Math.max(0, right - left), Math.max(0, top - bottom)], i * 4)
    }
  }
  return model
}

test('scaledFontSize multiplies the nominal size by the text matrix scale', () => {
  assert.equal(scaledFontSize(1, 0, 12), 12)
  assert.equal(scaledFontSize(12, 0, 1), 12)
  assert.equal(scaledFontSize(10, 0, -1.2), 12, 'flipped text keeps a positive size')
  assert.ok(Math.abs(scaledFontSize(1, 12, 0) - 12) < 1e-9, 'rotated 90°')
  assert.equal(scaledFontSize(12, 0, 0), 12, 'no usable matrix: keep the nominal size')
  assert.equal(scaledFontSize(0, 0, 12), 0, 'unknown size stays unknown (callers fall back to the box height)')
})

test('a line set at size 1 and scaled 12× by the text matrix stays one run', () => {
  const bytes = tinyPdf(1, 12, 'Federal Information Processing Standards')
  const nominal = readModel(bytes, n => n)
  assert.ok([...nominal.sizes].every(s => s === 1), 'PDFium reports the nominal size')
  assert.ok(textRuns(nominal, 792).length > 10, 'the bug: with size 1 the line shatters into many runs')

  const runs = textRuns(readModel(bytes, scaledFontSize), 792)
  assert.deepEqual(runs.map(r => r.str), ['Federal Information Processing Standards'])
  assert.ok(Math.abs(runs[0].h - 12) < 0.01)
})

test('a line set directly at size 12 reads the same', () => {
  const runs = textRuns(readModel(tinyPdf(12, 1, 'Federal Information Processing Standards'), scaledFontSize), 792)
  assert.deepEqual(runs.map(r => r.str), ['Federal Information Processing Standards'])
  assert.ok(Math.abs(runs[0].h - 12) < 0.01)
})
