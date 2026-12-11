/**
 * 正文里由轻阅插入的元素 (译文), 以及哪些段落要翻、翻成什么、段落指纹。
 * 正文翻译 (整本 / 跟读) 的编排在 services/bookTranslate.ts; 这里不依赖 Vue / 浏览器 API, 便于 node --test。
 *
 * 译文作为段落的**最后一个子元素** (<span data-lr-inert>) 插入, 原文的节点序号与字符偏移都不变,
 * 所以划线 / 书签 / 阅读进度的 CFI 在开关前后指向同一处。其他遍历正文的模块 (听书、打字机、点睛、
 * 简繁转换、选段) 都要跳过带 INERT_ATTR 的元素, 用 isInertNode 判断。
 */
import { mostlyChinese, resolveTarget, type TranslateLang, type TranslateTarget } from './translateCore.ts'

/** 正文里由轻阅插入、不属于原书的元素 (双语译文等) */
export const INERT_ATTR = 'data-lr-inert'

/** 节点本身或祖先是否为轻阅插入的元素 (遍历正文时据此跳过) */
export function isInertNode(node: { nodeType: number; parentElement?: unknown } | null | undefined): boolean {
  let cur = (node?.nodeType === 1 ? node : node?.parentElement) as { hasAttribute?(n: string): boolean; parentElement?: unknown } | null | undefined
  for (let depth = 0; cur && depth < 64; depth++) {
    if (cur.hasAttribute?.(INERT_ATTR)) return true
    cur = cur.parentElement as typeof cur
  }
  return false
}

/** 段落文字归一: 合并空白 */
export function normalizeParagraph(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function latinShare(text: string): number {
  let latin = 0
  let letters = 0
  for (const ch of text) {
    if (!/\p{L}/u.test(ch)) continue
    letters++
    if (/\p{Script=Latin}/u.test(ch)) latin++
  }
  return letters ? latin / letters : 0
}

/**
 * 这一段翻成什么; 不用翻时返回 null: 没有文字 (页码、分隔符、纯数字)、太短,
 * 或者本来就是目标语言 (中文书开着对照又选了译成中文, 英文段落目标是英文)。
 */
export function paragraphTarget(text: string, setting: TranslateTarget, uiLang: 'zh' | 'en'): TranslateLang | null {
  const t = normalizeParagraph(text)
  const letters = (t.match(/\p{L}/gu) ?? []).length
  if (letters < 2) return null
  // 明确选了译成中文: 中文段落不翻 (划词翻译这时改译英文, 对照里没有意义; 简繁互转用「简繁转换」)
  if ((setting === 'zh-Hans' || setting === 'zh-Hant') && mostlyChinese(t)) return null
  const target = resolveTarget(t, setting, uiLang)
  if (target === 'en' && !mostlyChinese(t) && latinShare(t) > 0.8 && looksEnglish(t)) return null
  return target
}

/** 粗判英文 (目标是英文时, 法 / 德 / 西文段落仍要翻) */
function looksEnglish(text: string): boolean {
  const words = text.toLowerCase().match(/[a-z']+/g) ?? []
  if (words.length < 3) return true
  const common = new Set(['the', 'and', 'of', 'to', 'a', 'in', 'is', 'that', 'it', 'was', 'he', 'for', 'with', 'as', 'his', 'on', 'be', 'at', 'by', 'i', 'you', 'not', 'this', 'are', 'but', 'from', 'or', 'have', 'an', 'they', 'which', 'she', 'her', 'we', 'had', 'were'])
  return words.filter(w => common.has(w)).length / words.length >= 0.12
}

/** 段落指纹 (FNV-1a 两路 + 长度): 缓存用, 书改版、段落改动后自然失效 */
export function paragraphHash(text: string): string {
  const t = normalizeParagraph(text)
  let a = 0x811c9dc5
  let b = 0x01000193
  for (let i = 0; i < t.length; i++) {
    const c = t.charCodeAt(i)
    a = Math.imul(a ^ c, 0x01000193) >>> 0
    b = Math.imul(b ^ c, 0x5bd1e995) >>> 0
  }
  return `${a.toString(36)}${b.toString(36)}-${t.length.toString(36)}`
}
