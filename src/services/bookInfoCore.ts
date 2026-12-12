/**
 * 书籍信息 (书卡右键 / 「⋯」→ 书籍信息) 的纯函数: 字数统计规则、缓存键、展示用的数字与时长.
 * 不依赖 vue / 存储, 可在 node 里测试 (scripts/test-book-info.mjs).
 *
 * 计数规则与原生 src-tauri/src/book_stats.rs 一致 (改动时两边一起改, 两边的测试用同一组样例):
 *  - 中日韩字符 (汉字含扩展区、平假名、片假名、韩文音节) 每个算 1 字, 并结束当前单词
 *  - 其余字母 / 数字 / 组合记号连成一个单词; 单词中间的 ' ’ - ‐ 不断词 (don't, well-known 各 1 词)
 *  - 标点、空白、标签边界都只是分隔, 不计数
 */

export interface TextCount {
  /** 中日韩字符数 */
  cjk: number
  /** 拉丁等以空格分词的文字的单词数 */
  words: number
}

/** 从书籍文件里统计出来的信息 (原生与 JS 两条路径同形) */
export interface BookTextStats extends TextCount {
  /** 目录叶子条目数 (卷下的章才算, 卷本身不算); 不可知时缺省 */
  chapters?: number
  /** PDF / DjVu / 漫画的页数 */
  pages?: number
  publisher?: string
  /** 出版日期原文 (dc:date 等), 展示时只取年月日 */
  published?: string
}

/** 统计规则或输出形状变化时递增: 旧缓存全部作废 */
export const BOOK_STATS_VERSION = 1

export function isCjkCode(c: number): boolean {
  return (c >= 0x3400 && c <= 0x4dbf) || (c >= 0x4e00 && c <= 0x9fff) || (c >= 0xf900 && c <= 0xfaff)
    || (c >= 0x20000 && c <= 0x323af)
    || (c >= 0x3040 && c <= 0x30ff) || (c >= 0x31f0 && c <= 0x31ff)
    || (c >= 0xac00 && c <= 0xd7af)
}

const WORD_CHAR = /[\p{L}\p{N}\p{M}]/u
const JOINERS = new Set([0x27, 0x2019, 0x2d, 0x2010])

/** 流式计数器: 文本可以分块喂入, 块之间视为边界 (对应一个标签或一个文本节点) */
export function createTextCounter() {
  let cjk = 0
  let words = 0
  return {
    add(text: string) {
      let inWord = false
      let joinPending = false
      for (const ch of text) {
        const c = ch.codePointAt(0)!
        if (isCjkCode(c)) {
          cjk++
          inWord = false
          joinPending = false
        } else if (c < 0x80 ? (c >= 0x30 && c <= 0x39) || ((c | 0x20) >= 0x61 && (c | 0x20) <= 0x7a) : WORD_CHAR.test(ch)) {
          if (!inWord) words++
          inWord = true
          joinPending = false
        } else if (inWord && !joinPending && JOINERS.has(c)) {
          joinPending = true
        } else {
          inWord = false
          joinPending = false
        }
      }
    },
    result(): TextCount {
      return { cjk, words }
    },
  }
}

export function countText(text: string): TextCount {
  const counter = createTextCounter()
  counter.add(text)
  return counter.result()
}

/** HTML / XHTML 源码计数: 去掉 head / script / style, 每个标签是一个边界, 实体只做分隔 (数字实体解码) */
export function countHtml(html: string): TextCount {
  const counter = createTextCounter()
  const body = html.replace(/<head[\s>][\s\S]*?<\/head>/gi, ' ')
    .replace(/<(script|style)[\s>][\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
  for (const piece of body.split(/<[^>]*>/)) {
    counter.add(piece.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (_, ent: string) => {
      if (ent[0] !== '#') return ' '
      const code = ent[1] === 'x' || ent[1] === 'X' ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10)
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ' '
    }))
  }
  return counter.result()
}

// ---- 缓存 ----

export interface BookFileSignature {
  format: string
  fileName: string
  size: number
}

/** 缓存键: 同一本书换了文件 (转换格式、重新导入覆盖) 时签名变化, 旧结果作废 */
export function statsSignature(sig: BookFileSignature): string {
  return `v${BOOK_STATS_VERSION}|${sig.format}|${sig.size}|${sig.fileName}`
}

export interface CachedStats {
  sig: string
  stats: BookTextStats
}

/** 取缓存: 签名不一致 (含规则版本变了) 视为没有 */
export function cachedFor(entry: CachedStats | undefined, sig: string): BookTextStats | undefined {
  return entry && entry.sig === sig ? entry.stats : undefined
}

// ---- 展示 ----

export type Lang = 'zh' | 'en'

/** 文件大小: 1023 B / 12.3 KB / 4.5 MB / 1.2 GB (1024 进位) */
export function formatBytes(bytes: number): string {
  if (!(bytes >= 0)) return ''
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let v = bytes / 1024
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v >= 100 ? Math.round(v) : Number(v.toFixed(1))} ${units[i]}`
}

/** 大数: 中文 12.3 万 / 1.2 亿; 英文 123,456 */
export function formatCount(n: number, lang: Lang): string {
  if (lang === 'zh') {
    if (n >= 1e8) return `${Number((n / 1e8).toFixed(n >= 1e9 ? 0 : 1))} 亿`
    if (n >= 1e4) return `${Number((n / 1e4).toFixed(n >= 1e6 ? 0 : 1))} 万`
    return String(n)
  }
  return n.toLocaleString('en-US')
}

export type CountKind = 'cjk' | 'words' | 'mixed' | 'none'

/**
 * 以哪种单位为主: 中文书算字, 英文书算词; 两种都占相当比重 (较少的一方按阅读量折算 ≥ 15%) 时并列显示.
 * 一个英文单词的阅读量约等于 1.5 个汉字.
 */
export function countKind(c: TextCount): CountKind {
  const a = c.cjk
  const b = c.words * 1.5
  if (a + b === 0) return 'none'
  if (a > 0 && b > 0 && Math.min(a, b) / (a + b) >= 0.15) return 'mixed'
  return a >= b ? 'cjk' : 'words'
}

/** 阅读速度的通常值 (没有个人数据时估算剩余时间用): 中文 400 字/分, 英文 230 词/分 */
export const CJK_PER_MIN = 400
export const WORDS_PER_MIN = 230

/** 读完整本所需的分钟数 (按通常速度) */
export function typicalMinutes(c: TextCount): number {
  return c.cjk / CJK_PER_MIN + c.words / WORDS_PER_MIN
}

/**
 * 估算剩余阅读时间 (秒). 这段时长读了 5% 以上、累计 10 分钟以上时按本人在这本书上的速度;
 * 否则有字数就按通常速度; 都没有返回 undefined. 读完 (≥ 99.5%) 返回 0.
 * since: 删过阅读记录时, 时长是从哪个进度重新算起的 (本机删的记得); null = 删过但不知道从哪算起 (别的设备删的),
 * 这时不按本人速度 —— 时长清零而进度还在, 直接相除会把剩余时间算得少得离谱 (2026-12-12 回顾)
 */
export function estimateSecondsLeft(input: { progress?: number; readingSeconds?: number; count?: TextCount; since?: number | null }): number | undefined {
  const p = Math.min(1, Math.max(0, input.progress ?? 0))
  if (p >= 0.995) return 0
  const spent = input.readingSeconds ?? 0
  const from = input.since === undefined ? 0 : input.since === null ? undefined : Math.min(p, Math.max(0, input.since))
  if (from !== undefined && p - from >= 0.05 && spent >= 600) return Math.round(spent * (1 - p) / (p - from))
  if (input.count) {
    const minutes = typicalMinutes(input.count)
    if (minutes > 0) return Math.round(minutes * 60 * (1 - p))
  }
  return undefined
}

/** 出版日期原文 → YYYY / YYYY-MM / YYYY-MM-DD; 认不出原样返回 (截到 32 字) */
export function formatPublished(raw: string | undefined): string | undefined {
  const s = raw?.trim()
  if (!s) return undefined
  const m = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?/.exec(s)
  if (m) return [m[1], m[2], m[3]].filter(Boolean).join('-')
  return s.slice(0, 32)
}
