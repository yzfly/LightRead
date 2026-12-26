import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildNotesExport, DEFAULT_NOTES_OPTIONS } from '../src/services/notesExport.ts'
import { parseMarkdownNotes, locateNotes, pdfNoteSource } from '../src/services/notesImport.ts'

test('中英文 Markdown 书摘可回读，保留多行想法，跳过作者、日期、统计和章名', () => {
  for (const lang of ['zh','en']) {
    const items = [
      { id: '1', text: '一句话\n还有下一句', note: '我的笔记\n\n第二段', page: 2, color: 'yellow', kind: 'highlight', createdAt: 1700000000000 },
      { id: '2', text: '另一页', page: 3, color: 'green', kind: 'highlight', createdAt: 1700000000001 },
    ]
    const md = buildNotesExport({ title: '样书', author: '作者甲' }, items, { ...DEFAULT_NOTES_OPTIONS, format: 'md', time: true, lang })
    assert.deepEqual(parseMarkdownNotes('\uFEFF'+md.replaceAll('\n','\r\n')), [
      { text: items[0].text, note: items[0].note, page: 2 }, { text: '另一页', note: '', page: 3 },
    ])
  }
  assert.deepEqual(parseMarkdownNotes('普通文本\n没有引用'), [])
})

test('仅导入唯一匹配的引文，不错标重句、不覆盖已有划线、不重复导入', async () => {
  const notes = parseMarkdownNotes('> 甲乙\n想法\n\n> 甲乙\n想法\n\n> 重复\n\n> 原有\n\n> 不存在')
  const source = { count: 2, read: i => ({ text: i ? '重复 原有' : '甲 乙 重复', anchor: (a,b) => [i,a,b].join(':') }) }
  const found = await locateNotes(notes, source, [{ cfi:'1:3:5', text: '原有' }])
  assert.deepEqual(found.map(x=>[x.text,x.note,x.cfi]), [['甲乙','想法','0:0:3']])
  assert.deepEqual(await locateNotes(notes, source, found.concat([{ cfi:'1:3:5', text: '原有' }])), [])
})

test('PDF 按导出页码匹配，字符坐标不受空格和增补平面字符影响', async () => {
  const model = { count: 5, codes: [97, 0x20001, 32, 98, 99] }
  const source = pdfNoteSource(2, () => model, (page, _, a, b) => [page,a,b].join(':'))
  const result = await locateNotes(parseMarkdownNotes('## 第 2 页\n\n> 𠀁b\n\n补充'), source, [])
  assert.deepEqual(result.map(x => x.cfi), ['2:1:4'])
  assert.deepEqual(await locateNotes(parseMarkdownNotes('> 𠀁b'), source, []), [])
})
