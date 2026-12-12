// 书籍信息 (2026-12-11 读者需求): 字数统计规则 (与 src-tauri/src/book_stats.rs 同一组样例)、
// 缓存签名与失效、大小 / 数字 / 剩余时间 / 出版日期的展示, 以及阅读记录的单本汇总.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  BOOK_STATS_VERSION, cachedFor, countHtml, countKind, countText, createTextCounter, estimateSecondsLeft,
  formatBytes, formatCount, formatPublished, statsSignature,
} from '../src/services/bookInfoCore.ts'
import { bookReadingSummary } from '../src/services/readingStats.ts'

test('countText: 中文按字, 英文按词, 混排各算各的 (与原生同一组样例)', () => {
  assert.deepEqual(countText('Hello, world!'), { cjk: 0, words: 2 })
  assert.deepEqual(countText("don't stop well-known"), { cjk: 0, words: 3 })
  assert.deepEqual(countText('天地玄黄 宇宙洪荒'), { cjk: 8, words: 0 })
  assert.deepEqual(countText('第1章 Alice 说：hi'), { cjk: 3, words: 3 })
  assert.deepEqual(countText('café naïve'), { cjk: 0, words: 2 })
  assert.deepEqual(countText('こんにちは、世界'), { cjk: 7, words: 0 })
  assert.deepEqual(countText('한국어 문장'), { cjk: 5, words: 0 })
  assert.deepEqual(countText('𠀀𪚥'), { cjk: 2, words: 0 }, '扩展区汉字 (代理对) 各算 1 字')
  assert.deepEqual(countText('，。！？「」…— —'), { cjk: 0, words: 0 }, '标点不计')
  assert.deepEqual(countText("rock 'n' roll -- end- -start"), { cjk: 0, words: 5 }, '词首词尾的连接符只是分隔')
  assert.deepEqual(countText('3.14 1,000'), { cjk: 0, words: 4 })
  assert.deepEqual(countText(''), { cjk: 0, words: 0 })
})

test('createTextCounter: 分块喂入, 块之间是边界', () => {
  const c = createTextCounter()
  c.add('foo')
  c.add('bar')
  c.add('中文')
  assert.deepEqual(c.result(), { cjk: 2, words: 2 })
})

test('countHtml: 去掉 head / script / style / 注释, 标签是边界, 数字实体解码、命名实体只做分隔', () => {
  assert.deepEqual(countHtml('<html><head><title>X Y</title></head><body><p>foo</p><p>bar&nbsp;baz &#20013;</p><script>a b c</script></body></html>'), { cjk: 1, words: 3 })
  assert.deepEqual(countHtml('<p>a<!-- b c d --></p><style>.x{}</style><STYLE>p{}</STYLE>'), { cjk: 0, words: 1 })
  assert.deepEqual(countHtml('<p>&#x4E2D;&#25991;&amp;</p>'), { cjk: 2, words: 0 })
})

test('countKind: 中文书算字, 英文书算词, 两者都占相当比重时并列', () => {
  assert.equal(countKind({ cjk: 120_000, words: 300 }), 'cjk')
  assert.equal(countKind({ cjk: 20, words: 90_000 }), 'words')
  assert.equal(countKind({ cjk: 50_000, words: 20_000 }), 'mixed')
  assert.equal(countKind({ cjk: 0, words: 0 }), 'none')
})

test('statsSignature / cachedFor: 换文件 (格式、大小、文件名) 或规则版本变化时缓存作废', () => {
  const sig = statsSignature({ format: 'epub', fileName: 'a.epub', size: 1000 })
  assert.ok(sig.startsWith(`v${BOOK_STATS_VERSION}|`))
  const entry = { sig, stats: { cjk: 1, words: 2 } }
  assert.deepEqual(cachedFor(entry, sig), { cjk: 1, words: 2 })
  assert.equal(cachedFor(entry, statsSignature({ format: 'epub', fileName: 'a.epub', size: 1001 })), undefined)
  assert.equal(cachedFor(entry, statsSignature({ format: 'txt', fileName: 'a.epub', size: 1000 })), undefined)
  assert.equal(cachedFor(entry, statsSignature({ format: 'epub', fileName: 'b.epub', size: 1000 })), undefined)
  assert.equal(cachedFor({ ...entry, sig: entry.sig.replace(/^v\d+/, 'v0') }, sig), undefined)
  assert.equal(cachedFor(undefined, sig), undefined)
})

test('formatBytes: 1024 进位, 三位有效数字以内', () => {
  assert.equal(formatBytes(0), '0 B')
  assert.equal(formatBytes(1023), '1023 B')
  assert.equal(formatBytes(1024), '1 KB')
  assert.equal(formatBytes(1536), '1.5 KB')
  assert.equal(formatBytes(3.4 * 1024 * 1024), '3.4 MB')
  assert.equal(formatBytes(250 * 1024 * 1024), '250 MB')
  assert.equal(formatBytes(1.25 * 1024 ** 3), '1.3 GB')
  assert.equal(formatBytes(NaN), '')
})

test('formatCount: 中文万 / 亿, 英文千分位', () => {
  assert.equal(formatCount(9999, 'zh'), '9999')
  assert.equal(formatCount(12_345, 'zh'), '1.2 万')
  assert.equal(formatCount(731_017, 'zh'), '73.1 万')
  assert.equal(formatCount(1_234_567, 'zh'), '123 万')
  assert.equal(formatCount(150_000_000, 'zh'), '1.5 亿')
  assert.equal(formatCount(123_456, 'en'), '123,456')
})

test('estimateSecondsLeft: 有足够个人数据按本人速度, 否则按字数的通常速度, 读完为 0', () => {
  // 读了 20% 花了 1 小时 → 还要 4 小时
  assert.equal(estimateSecondsLeft({ progress: 0.2, readingSeconds: 3600 }), 4 * 3600)
  // 个人数据不足 (只读了 3%): 12 万字按 400 字/分 = 300 分钟, 剩 97%
  assert.equal(estimateSecondsLeft({ progress: 0.03, readingSeconds: 3600, count: { cjk: 120_000, words: 0 } }), Math.round(300 * 60 * 0.97))
  assert.equal(estimateSecondsLeft({ progress: 0, count: { cjk: 0, words: 23_000 } }), 100 * 60)
  assert.equal(estimateSecondsLeft({ progress: 0.5, readingSeconds: 100 }), undefined, '时长太少又没有字数')
  assert.equal(estimateSecondsLeft({ progress: 0.999, readingSeconds: 3600 }), 0)
})

// 2026-12-12 回顾: 读到 60% 时删了阅读记录, 又读 10 分钟到 62%, 原先按 600 秒 ÷ 62% 算只剩 6 分钟, 实际要 3 个多小时
test('estimateSecondsLeft: 删过阅读记录后按删除之后读的那段算; 不知道从哪算起时按通常速度', () => {
  const count = { cjk: 300_000, words: 0 }
  assert.ok(estimateSecondsLeft({ progress: 0.62, readingSeconds: 600 }) < 600, '旧算法: 剩余时间少得离谱')
  // 删除时在 60%: 10 分钟读了 2%, 不到 5% 不按本人速度, 按字数的通常速度 (30 万字 750 分钟, 剩 38%)
  assert.equal(estimateSecondsLeft({ progress: 0.62, readingSeconds: 600, count, since: 0.6 }), Math.round(750 * 60 * 0.38))
  // 之后读到 70% 花了 1 小时: 10% 一小时 → 剩 30% 要 3 小时
  assert.equal(estimateSecondsLeft({ progress: 0.7, readingSeconds: 3600, count, since: 0.6 }), 3 * 3600)
  // 别的设备删的, 本机不知道从哪算起: 按通常速度
  assert.equal(estimateSecondsLeft({ progress: 0.62, readingSeconds: 3600, count, since: null }), Math.round(750 * 60 * 0.38))
  assert.equal(estimateSecondsLeft({ progress: 0.62, readingSeconds: 3600, since: null }), undefined)
})

test('formatPublished: 只取年月日; 认不出原样', () => {
  assert.equal(formatPublished('2012-03-01T00:00:00Z'), '2012-03-01')
  assert.equal(formatPublished('1998'), '1998')
  assert.equal(formatPublished('2001-07'), '2001-07')
  assert.equal(formatPublished('  '), undefined)
  assert.equal(formatPublished('Spring 1920'), 'Spring 1920')
})

test('bookReadingSummary: 只算这本书 (书键), 天数只数读过的天', () => {
  const daily = {
    '2026-10-01': { seconds: 400, books: [{ key: 'id:a', title: 'A', kind: 'book', seconds: 300 }, { key: 'id:b', title: 'B', kind: 'book', seconds: 100 }] },
    '2026-10-03': { seconds: 50, books: [{ key: 'id:b', title: 'B', kind: 'book', seconds: 50 }] },
    '2026-10-05': { seconds: 20, books: [{ key: 'id:a', title: 'A', kind: 'book', seconds: 20 }] },
  }
  assert.deepEqual(bookReadingSummary(daily, 'id:a'), { seconds: 320, days: 2, first: '2026-10-01', last: '2026-10-05' })
  assert.deepEqual(bookReadingSummary(daily, 'id:zz'), { seconds: 0, days: 0, first: undefined, last: undefined })
})
