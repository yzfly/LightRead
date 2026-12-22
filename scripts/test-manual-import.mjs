import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { manualExcerpts } from '../src/mobile/services/manualExcerpts.ts'

const guide = '04-使用说明.md'
const chapters = { [guide]: readFileSync(new URL('../docs/manual/' + guide, import.meta.url), 'utf8') }
for (const [question, answer] of [
  ['怎么从阿里云盘和百度网盘导入书？', /网盘与批量导入/],
  ['Can I import a ZIP?', /256 MB/],
  ['怎么只删除本地文件？', /核对失败会保留/],
  ['Can I use AI on an existing highlight?', /AI 解读/],
]) {
  test(question, () => {
    const [hit] = manualExcerpts(chapters, question)
    assert.match(hit.text, answer)
    assert.equal(hit.to.query.doc, guide)
    assert.ok(hit.to.hash.startsWith('#'))
  })
}
