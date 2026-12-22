import assert from 'node:assert/strict'
import test from 'node:test'
import { restoredBookName, restoreBookFile } from '../src/services/importName.ts'

test('网盘文件缺少后缀、额外后缀或重名编号时按内容恢复库内文件名', async () => {
  const bytes = Buffer.from('%PDF-1.7\n')
  for (const [name, expected] of [['书', '书.pdf'], ['书.PDF.bin', '书.pdf'], ['书.pdf (2)', '书 (2).pdf'], ['书.txt', '书.pdf'], ['书.PDF', '书.PDF']]) {
    assert.equal(restoredBookName(name, bytes), expected)
  }
  const original = new File([bytes], '云端')
  const copy = await restoreBookFile(original)
  assert.equal(original.name, '云端')
  assert.equal(copy.name, '云端.pdf')
  assert.equal(await copy.text(), await original.text())
})

test('识别 EPUB、Mobipocket 和 DjVu，不把普通 ZIP、文本或 AZW3 误改名', () => {
  const zip = Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(26)])
  const epub = Buffer.concat([zip, Buffer.from('mimetypeapplication/epub+zip')])
  const mobi = Buffer.concat([Buffer.alloc(60), Buffer.from('BOOKMOBI')])
  assert.equal(restoredBookName('书.zip', epub), '书.epub')
  assert.equal(restoredBookName('目录.zip', zip), '目录.zip')
  assert.equal(restoredBookName('书', mobi), '书.mobi')
  assert.equal(restoredBookName('书.azw3', mobi), '书.azw3')
  assert.equal(restoredBookName('书', Buffer.from('AT&TFORM1234DJVU')), '书.djvu')
  assert.equal(restoredBookName('书.md', Buffer.from('例子 %PDF-1.7')), '书.md')
})
