// 2026-12-25 读者反馈回归：大 PDF 分段打开 / 书库地址填成普通网站 / 段首缩进。由 test-reader-feedback.mjs 一起跑。
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { build } from 'esbuild'
import { LARGE_PDF_BYTES, blobPdfData, isPdfSource, largeStoredPdf } from '../src/services/pdfSource.ts'
import { WebpageError, catalogErrorKey, isWebpageResponse } from '../src/services/catalogErrors.ts'
import { firstLineIndentCSS, needsIndent } from '../src/services/firstLineIndent.ts'

// src 里的相对导入不带扩展名 (由 vite 解析)
registerHooks({
  resolve(specifier, context, next) {
    return next(/^\.\.?\//.test(specifier) && !/\.\w+$/.test(specifier) && context.parentURL?.includes('/src/') ? `${specifier}.ts` : specifier, context)
  },
})

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

/** 引擎的胶水代码要用 import.meta.url 拼地址，data: 模块不行，写成临时文件再载入 */
async function importBundle(contents) {
  const dir = mkdtempSync(join(tmpdir(), 'lightread-pdfium-'))
  try {
    writeFileSync(join(dir, 'bundle.mjs'), contents)
    return await import(pathToFileURL(join(dir, 'bundle.mjs')).href)
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

async function withUserAgent(userAgent, run) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent } })
  try { return await run() } finally {
    if (saved) Object.defineProperty(globalThis, 'navigator', saved)
    else delete globalThis.navigator
  }
}

// 现象：Android 打开 626 MB 的 PDF 后应用退出，日志停在 PDFium 打开成功之后。
test('f410493b Android 书库里的大 PDF 从原生层分段读，不取整本；小文件和桌面照旧', async () => {
  const calls = []
  const storage = size => ({
    getBookFile() { assert.fail('整本 PDF 进入 WebView') },
    getBookFileSize: async () => size,
    getBookFileRef: async () => ({ kind: 'local-file', root: '', rel: 'books/a.pdf' }),
  })
  const range = async (ref, offset, length) => { calls.push([ref.rel, offset, length]); return new Uint8Array(length).buffer }
  await withUserAgent('Android', async () => {
    const source = await largeStoredPdf(storage(LARGE_PDF_BYTES + 1), { id: 'a' }, range)
    assert.equal(source.size, LARGE_PDF_BYTES + 1)
    // 原生命令一次最多给 512 KB
    assert.ok(source.chunk <= 512 * 1024)
    assert.equal((await source.read(7, 16)).length, 16)
    assert.deepEqual(calls, [['books/a.pdf', 7, 16]])
    assert.equal(await largeStoredPdf(storage(LARGE_PDF_BYTES), { id: 'a' }, range), undefined)
  })
  assert.equal(await withUserAgent('Windows', () => largeStoredPdf(storage(LARGE_PDF_BYTES * 2), { id: 'a' }, range)), undefined)
})

test('f410493b 导入大 PDF 取封面时也分段读选来的文件', async () => {
  const slices = []
  const blob = {
    size: LARGE_PDF_BYTES + 5,
    arrayBuffer() { assert.fail('整本读入') },
    slice(start, end) { slices.push([start, end]); return new Blob([new Uint8Array(end - start)]) },
  }
  const source = await blobPdfData(blob)
  assert.ok(isPdfSource(source))
  assert.equal((await source.read(10, 5)).length, 5)
  assert.deepEqual(slices, [[10, 15]])
  assert.ok(!isPdfSource(await blobPdfData(new Blob(['%PDF']))))
})

test('f410493b PDFium 分段装入的文档与整本装入一致；读到一半失败和内存不够都报错，不写坏引擎', async () => {
  const bundle = await build({
    stdin: { contents: "export * from './src/services/pdfium'", resolveDir: process.cwd() },
    plugins: [{
      name: 'pdfium-node',
      setup(b) {
        b.onResolve({ filter: /pdfium\.wasm\?url$|\/diagnostics$/ }, ({ path }) => ({ path, namespace: 'stub' }))
        b.onLoad({ filter: /.*/, namespace: 'stub' }, ({ path }) => ({
          contents: path.includes('wasm') ? 'export default globalThis.__pdfiumWasm' : 'export const logEvent = () => {}',
        }))
      },
    }],
    format: 'esm', bundle: true, write: false, platform: 'node',
  })
  const wasm = readFileSync(new URL(import.meta.resolve('@embedpdf/pdfium/pdfium.wasm')))
  globalThis.__pdfiumWasm = `data:application/wasm;base64,${wasm.toString('base64')}`
  const { PdfiumDoc, PdfTooLargeError } = await importBundle(bundle.outputFiles[0].contents)
  const text = 'BT /F1 24 Tf 20 100 Td (Hello chunks) Tj ET'
  const pdf = new TextEncoder().encode(`%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 300 500] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj
4 0 obj << /Length ${text.length} >> stream
${text}
endstream endobj
5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj
trailer << /Root 1 0 R /Size 6 >>
%%EOF`)
  const source = { size: pdf.length, chunk: 7, read: async (offset, length) => pdf.slice(offset, offset + length) }
  const [whole, chunked] = [await PdfiumDoc.open(pdf.slice().buffer), await PdfiumDoc.open(source)]
  assert.deepEqual(chunked.pages, whole.pages)
  assert.equal(chunked.pagePlainText(0), whole.pagePlainText(0))
  assert.match(chunked.pagePlainText(0), /Hello chunks/)
  await assert.rejects(PdfiumDoc.open({ ...source, read: async () => new Uint8Array(1) }), /incomplete/)
  await assert.rejects(PdfiumDoc.open({ ...source, size: 0xfff00000, read: () => assert.fail('没有内存就不该开始读') }), PdfTooLargeError)
  assert.match((await PdfiumDoc.open(source)).pagePlainText(0), /Hello chunks/)
})

// 现象：把要在浏览器里过验证的网站填成私人书库，只提示「书源暂时不可用，请稍后重试」。
test('5c7a1f28 书库地址其实是网页时说明白，书库自己的错误页仍按状态码说明', () => {
  const challenge = "<!DOCTYPE html><html><head><title>Checking your browser ...</title></head><body><script>document['cookie']='a'</script></body></html>"
  assert.ok(isWebpageResponse(503, challenge))
  assert.ok(isWebpageResponse(200, '\uFEFF<!-- x --><html lang="en"><body>Books</body></html>'))
  assert.ok(isWebpageResponse(200, '<?xml version="1.0"?><!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0"><html/>'))
  for (const [status, body] of [
    [200, '<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><entry><content>&lt;html&gt;</content></entry></feed>'],
    [503, '<html><body>Down for maintenance</body></html>'],
    [401, '<!doctype html><html>Login</html>'],
    [404, '<html>Not found</html>'],
  ]) assert.equal(isWebpageResponse(status, body), false, `${status} ${body.slice(0, 30)}`)
  assert.equal(catalogErrorKey(new WebpageError()), 'catalog.sourceWebpage')
  // 统一搜书只留下 message
  assert.equal(catalogErrorKey({ message: new WebpageError().message }), 'catalog.sourceWebpage')
  for (const path of ['src/views/CatalogView.vue', 'src/mobile/views/CatalogView.vue']) {
    assert.match(read(path), /openBookWebsite\(webpageUrl\)/)
    assert.match(read(path), /sourceAddAnyway/)
  }
})

// 诉求：有的中文电子书段首没有缩进。
test('689da386 只给没缩进的正文段落补两字，已缩进、居中、诗词和空段不动', () => {
  const plain = { textAlign: 'justify', textIndent: '0px', display: 'block' }
  assert.ok(needsIndent('\n   正文第一段', plain))
  assert.ok(needsIndent('正文', { ...plain, textAlign: 'start' }, 'calibre1'))
  assert.equal(needsIndent('　　全角空格缩进', plain), false)
  assert.equal(needsIndent('\u00a0\u00a0不换行空格', plain), false)
  assert.equal(needsIndent(' \n ', plain), false)
  for (const style of [{ textAlign: 'center' }, { textAlign: 'right' }, { textIndent: '36px' }, { textIndent: '-20px' }, { display: 'flex' }]) {
    assert.equal(needsIndent('正文', { ...plain, ...style }), false, JSON.stringify(style))
  }
  for (const name of ['poem', 'verse-1', 'img caption', 'center']) assert.equal(needsIndent('正文', plain, name), false, name)
  assert.ok(needsIndent('正文', plain, 'universe recentered'))
})

test('689da386 / 93ba3c9c: indentation is opt-in on desktop and mobile and follows layout sync', async () => {
  const { settingsDefaults } = await import('../src/stores/settings.ts')
  const { SETTING_CLASSES } = await import('../src/services/sync/settingsSync.ts')
  const prefs = settingsDefaults().reader
  assert.equal(prefs.firstLineIndent, 'none')
  assert.equal(SETTING_CLASSES['reader.firstLineIndent'], 'sync')
  assert.equal(firstLineIndentCSS(undefined), '')
  for (const dir of ['src/', 'src/mobile/']) {
    const { getReaderCSS } = await import(`../${dir}services/readerTheme.ts`)
    assert.doesNotMatch(getReaderCSS(prefs, false), /data-lr-indent/)
    assert.match(getReaderCSS({ ...prefs, firstLineIndent: 'two' }, false), /p\[data-lr-indent\] \{ text-indent: 2em !important; \}/)
    assert.match(read(`${dir}components/TypographyPanel.vue`), /reader\.firstLineIndent/)
    assert.equal(read(`${dir}views/ReaderView.vue`).match(/applyFirstLineIndent\(/g).length, 2)
  }
})
