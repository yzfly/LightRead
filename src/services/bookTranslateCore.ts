/**
 * 整本翻译的纯函数: 段落的占位符协议、译文校验与退化、翻译队列、上下文预算、缓存键。
 * DOM 一侧 (段落 → 带占位符的原文、译文 → 克隆原节点) 在 bookTranslateDom.ts; 存储在 LibraryStorage。
 *
 * 占位符协议 (2026-12 用 73 段带格式的公有领域正文实测, 对比了模型卡片的结构化数据写法与 ⟦1⟧ 分隔符):
 * 行内成对元素 (强调、链接…) 写成 `<n>…</n>`, 原样保留的元素 (图片、换行、注释号、行内代码) 写成 `{n}`,
 * n 从 1 起按文档顺序编号, 直接放在原文里交给模型, 提示词不另加说明。Hy-MT3 1.8B 首次 92% 精确, 其余退化。
 * 段落的原文 (Seg.source) 与缓存键都用这一种写法。
 */
import { paragraphHash, paragraphTarget } from './bilingualCore.ts'
import {
  LOCAL_TRANSLATE_LITE_MODEL, LOCAL_TRANSLATE_MODEL, LOCAL_TRANSLATE_MT3_MODEL, localTranslatePrompt, mostlyChinese, resolveTarget, translateMaxTokens,
  type TranslateLang, type TranslateTarget,
} from './translateCore.ts'

// ---- 标识 ----

/** 书籍文件的 SHA-256 (同步用的同一个指纹, docs/sync.md): 重新导入、换设备都能找回译文 */
export type BookHash = string & { readonly __brand: 'BookHash' }
/** 一段原文的键: 协议版本 + 带占位符原文的指纹 (取简繁转换之前的原文) */
export type SegKey = string & { readonly __brand: 'SegKey' }
/** 一份译文包: 一本书译成一种语言 */
export type PackId = `${string}|${TranslateLang}` & { readonly __brand: 'PackId' }
/** 出译文的引擎与提示词版本: 换模型或改提示词后, 旧译文仍可用, 但可以按它判断要不要重翻 */
export type EngineId = (`local:${string}@p${number}` | `api:${string}@p${number}`) & { readonly __brand: 'EngineId' }

/** 协议版本: 改了占位符写法、段落切分或原文归一规则就递增, 旧键自然失效 */
export const SEG_PROTOCOL = 'v1'

export function parseBookHash(raw: string): BookHash | null {
  return /^[0-9a-f]{64}$/.test(raw) ? (raw as BookHash) : null
}

export function packId(book: BookHash, lang: TranslateLang): PackId {
  return `${book}|${lang}` as PackId
}

export function engineId(kind: 'local' | 'api', model: string, promptVersion: number): EngineId {
  return `${kind}:${model}@p${promptVersion}` as EngineId
}

export function segKey(source: string): SegKey {
  return `${SEG_PROTOCOL}:${paragraphHash(source)}` as SegKey
}

// ---- 段落 ----

/**
 * 原文里的一个占位符:
 * pair 成对 (强调、链接等, 译文里包住对应的词); atom 原样保留 (图片、注释号、行内代码、公式);
 * break 是换行 (诗歌的 <br>): 也原样保留, 但译文丢了它时不补在段末 (补到段末只会多出空行)。
 */
export type Slot =
  | { id: number; kind: 'pair'; tag: string }
  | { id: number; kind: 'atom'; tag: string }
  | { id: number; kind: 'break' }

export interface Seg {
  key: SegKey
  /** 分节 (spine) 序号 */
  section: number
  /** 分节内的段落序号 */
  order: number
  /** 带占位符的原文 */
  source: string
  /** 原文字数 (不含占位符), 排队与预算用 */
  chars: number
  slots: Slot[]
  /** 所在章节的标题 (上下文用) */
  title?: string
  /** 超长的段落拆成几块分别翻 (TXT 转来的书常常一章一段): 第几块 / 共几块; 渲染时按顺序接起来 */
  part?: { index: number; count: number }
}

export interface SegTranslation {
  /** 带占位符的译文 (已校验; 退化时不含成对占位符) */
  text: string
  engine: EngineId
  /** exact: 占位符完整; degraded: 去掉了成对的格式, 只保住了原样保留的元素 */
  quality: 'exact' | 'degraded'
  at: number
}

// ---- 占位符记号 ----

export type Token =
  | { kind: 'text'; text: string }
  | { kind: 'open' | 'close' | 'atom'; id: number }

/** 模型常把 `<1>` 写成 `< 1 >`、全角括号: 先归一再校验 */
const TOKEN_RE = /[<＜]\s*(\/?)\s*(\d{1,3})\s*[>＞]|[{｛]\s*(\d{1,3})\s*[}｝]/g

export function tokenize(text: string): Token[] {
  const out: Token[] = []
  let last = 0
  for (const m of text.matchAll(TOKEN_RE)) {
    if (m.index > last) out.push({ kind: 'text', text: text.slice(last, m.index) })
    if (m[3] !== undefined) out.push({ kind: 'atom', id: Number(m[3]) })
    else out.push({ kind: m[1] ? 'close' : 'open', id: Number(m[2]) })
    last = m.index + m[0].length
  }
  if (last < text.length) out.push({ kind: 'text', text: text.slice(last) })
  return out
}

function untokenize(tokens: Token[]): string {
  return tokens.map(t => (t.kind === 'text' ? t.text : t.kind === 'open' ? `<${t.id}>` : t.kind === 'close' ? `</${t.id}>` : `{${t.id}}`)).join('')
}

/**
 * 原文里本来就有像占位符的文字 (`<1>`、`{2}`): 在括号后插一个零宽不换行符, 免得被当成占位符。
 * 译文渲染时去掉。
 */
const LITERAL_GUARD = '\u2060'
export function escapeLiteral(text: string): string {
  return text.replace(/([<＜{｛])(\s*\/?\s*\d)/g, `$1${LITERAL_GUARD}$2`)
}
export function unescapeLiteral(text: string): string {
  return text.split(LITERAL_GUARD).join('')
}

/** 去掉占位符后的纯文字 */
export function plainText(tagged: string): string {
  return tokenize(tagged).map(t => (t.kind === 'text' ? t.text : ' ')).join('').replace(/\s+/g, ' ').trim()
}

// ---- 超长段落 ----

/** 一块原文的上限 (字): 与划词翻译的本机分段相同, 小模型逐段翻更稳, 也装得进上下文 */
export const SEG_MAX_CHARS = 600

/**
 * 把超长的带占位符原文拆成不超过 max 字的几块, 一块也不会超 (超了就装不进模型的上下文):
 * 优先在格式之外的句末断开 (强调跨句时整句一起走); 没有这样的地方 (整段都在一个斜体里) 就在格式里的句末断开,
 * 断处先闭合、下一块再重开同样的格式, 每块的占位符仍自成一体; 连句末都没有时在 max 处硬断 (同样闭合再重开)。
 */
export function splitTagged(source: string, max = SEG_MAX_CHARS): string[] {
  if (plainLength(source) <= max) return [source]
  const out: string[] = []
  let cur = ''
  let curLen = 0
  /** 还没闭合的成对占位符 */
  const stack: number[] = []
  /** 当前块里最后一个句末: 格式之外的 (cut0) / 任意深度的 (cut, 及那时没闭合的格式) */
  let cut0 = -1
  let cut = -1
  let cutStack: number[] = []
  const flush = (at: number, open: number[]) => {
    out.push(cur.slice(0, at).trimEnd() + [...open].reverse().map(id => `</${id}>`).join(''))
    cur = open.map(id => `<${id}>`).join('') + cur.slice(at).trimStart()
    curLen = plainLength(cur)
    cut0 = cut = -1
    cutStack = []
  }
  for (const t of tokenize(source)) {
    if (t.kind !== 'text') {
      cur += untokenize([t])
      if (t.kind === 'open') stack.push(t.id)
      else if (t.kind === 'close') {
        const i = stack.lastIndexOf(t.id)
        if (i >= 0) stack.splice(i, 1)
      }
      continue
    }
    for (const ch of t.text) {
      cur += ch
      curLen++
      if (/[。！？!?；;.…」』”"]/.test(ch)) {
        if (!stack.length) cut0 = cur.length
        cut = cur.length
        cutStack = [...stack]
      }
      if (curLen < max) continue
      if (cut0 > 0) flush(cut0, [])
      else if (cut > 0) flush(cut, cutStack)
      else flush(cur.length, [...stack])
    }
  }
  if (cur.trim()) out.push(cur.trim())
  return out.map(p => p.trim()).filter(p => plainText(p))
}

function plainLength(tagged: string): number {
  return tokenize(tagged).reduce((n, t) => n + (t.kind === 'text' ? t.text.length : 0), 0)
}

/** 只保留出现在这一块里的占位符 */
export function slotsIn(source: string, slots: Slot[]): Slot[] {
  const ids = new Set(tokenize(source).flatMap(t => (t.kind === 'text' ? [] : [t.id])))
  return slots.filter(s => ids.has(s.id))
}

/** 拆开翻的几块译文接回一段: 中日文直接相连, 其他语言加空格 */
export function joinParts(texts: string[], target: TranslateLang): string {
  return texts.join(target === 'zh-Hans' || target === 'zh-Hant' || target === 'ja' ? '' : ' ')
}

// ---- 校验与退化 ----

export type Checked = { ok: true; text: string } | { ok: false; reason: 'missing' | 'extra' | 'nesting' }

/**
 * 译文的占位符是否与原文一致: 每个占位符恰好出现一次 (成对的开闭各一次), 成对的正确嵌套。
 * 原样保留的元素可以换位置 (语序变了很正常)。通过时返回归一后的译文。
 */
export function validatePlaceholders(seg: Pick<Seg, 'slots'>, out: string): Checked {
  const kinds = new Map(seg.slots.map(s => [s.id, s.kind]))
  const seenOpen = new Set<number>()
  const seenClose = new Set<number>()
  const seenAtom = new Set<number>()
  const stack: number[] = []
  const tokens = tokenize(out)
  for (const t of tokens) {
    if (t.kind === 'text') continue
    const kind = kinds.get(t.id)
    if (kind === undefined) return { ok: false, reason: 'extra' }
    if (t.kind === 'atom') {
      if (kind === 'pair' || seenAtom.has(t.id)) return { ok: false, reason: 'extra' }
      seenAtom.add(t.id)
    } else if (kind !== 'pair') {
      return { ok: false, reason: 'extra' }
    } else if (t.kind === 'open') {
      if (seenOpen.has(t.id)) return { ok: false, reason: 'extra' }
      seenOpen.add(t.id)
      stack.push(t.id)
    } else {
      if (seenClose.has(t.id)) return { ok: false, reason: 'extra' }
      seenClose.add(t.id)
      if (stack.pop() !== t.id) return { ok: false, reason: seenOpen.has(t.id) ? 'nesting' : 'extra' }
    }
  }
  if (stack.length) return { ok: false, reason: 'missing' }
  for (const s of seg.slots) {
    const found = s.kind === 'pair' ? seenOpen.has(s.id) : seenAtom.has(s.id)
    if (!found) return { ok: false, reason: 'missing' }
  }
  return { ok: true, text: untokenize(tokens).trim() }
}

/**
 * 占位符不完整时的退路: 去掉所有成对的格式 (只留文字), 原样保留的元素保留在模型放的位置
 * (重复的只留第一个), 丢了的按原文顺序补在段末; 丢了的换行不补。
 */
export function degrade(seg: Pick<Seg, 'slots'>, out: string): string {
  const kinds = new Map(seg.slots.map(s => [s.id, s.kind]))
  const kept = new Set<number>()
  const parts: Token[] = []
  for (const t of tokenize(out)) {
    if (t.kind === 'text') parts.push(t)
    else if (t.kind === 'atom' && kinds.has(t.id) && kinds.get(t.id) !== 'pair' && !kept.has(t.id)) {
      kept.add(t.id)
      parts.push(t)
    }
  }
  for (const s of seg.slots) {
    if (s.kind === 'atom' && !kept.has(s.id)) parts.push({ kind: 'atom', id: s.id })
  }
  return untokenize(parts).replace(/[ \t]{2,}/g, ' ').trim()
}

/**
 * 模型把提示词抄进了译文 (实测: 格式化指令、加在指令里的提醒、背景信息里的前文, 小模型都会当原文译出来或原样照抄):
 * 提示词里除原文以外、长度 ≥ 8 的任何一行出现在输出里即算。
 */
export function echoesPrompt(out: string, prompt: string, source: string): boolean {
  return prompt.replace(source, '').split('\n').map(l => l.trim()).some(l => l.length >= 8 && out.includes(l))
}

/** How the heading of the background comes back once a model has translated it, in the languages books are translated into */
const REFERENCE_ONLY = /仅供参考|僅供參考|(?:请勿|請勿|不要|无需|無需)(?:翻译|翻譯)|for reference only|do not translate|参考(?:用|のみ)|翻訳しない|참고용|번역하지|(?:pour|à titre de) référence|ne pas traduire|nur (?:als|zur) referenz|nicht übersetzen|(?:solo|sólo) (?:como|para|de) referencia|no traducir|только для справки|не переводи/i
const PREVIOUS_LABEL = /(?:(?:前一|上一|前)段落?|前の段落|이전 (?:단락|문단)|previous paragraph|paragraphe précédent|vorheriger absatz|párrafo anterior|предыдущий абзац)\s*[:：]/i

/** Rough width in Latin letters: one Chinese, Japanese or Korean character carries about as much as two */
function textWidth(text: string): number {
  const cjk = text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu)?.length ?? 0
  return text.length + cjk * 1.2
}

/**
 * The model translated the background along with the paragraph (feedback 1dba0169): a heading of ours is in the answer in
 * whatever language, or the answer is long enough to hold the previous paragraph too.
 */
export function leaksBackground(out: string, source: string, near: Pick<BatchContext, 'before' | 'title'>): boolean {
  const before = near.before.at(-1) ?? ''
  if (!before && !near.title) return false
  for (const mark of [REFERENCE_ONLY, PREVIOUS_LABEL]) if (mark.test(out) && !mark.test(source)) return true
  const own = textWidth(source)
  const all = textWidth(out)
  return !!before && all > own * 1.7 + 40 && all - own * 1.2 > textWidth(before.slice(-BACKGROUND_CHARS)) / 2
}

/** Same for a translation saved before this was checked. Only the previous-paragraph label counts: it is never a guess */
export function savedLeak(tr: Pick<SegTranslation, 'text' | 'engine'> | undefined, source: string): boolean {
  return !!tr?.engine.startsWith('api:') && PREVIOUS_LABEL.test(tr.text) && !PREVIOUS_LABEL.test(source)
}

/** The previous paragraph is sent as background (pronouns, tone); longer ones only with their end */
export const BACKGROUND_CHARS = 400

/**
 * 收下一段模型输出: 占位符完整为精确, 否则退化 (调用方可以拿退化结果再试一次);
 * 空输出、抄了提示词的输出不收 (返回 null)。去掉模型偶尔加的「译文：」前缀。
 */
export function acceptOutput(seg: Pick<Seg, 'slots' | 'source'>, raw: string, prompt: string, engine: EngineId, at: number): SegTranslation | null {
  const text = raw.trim().replace(/^(译文|翻译|Translation)\s*[:：]\s*/i, '')
  if (!plainText(text) || echoesPrompt(text, prompt, seg.source)) return null
  const checked = validatePlaceholders(seg, text)
  if (checked.ok) return { text: checked.text, engine, quality: 'exact', at }
  return { text: degrade(seg, text), engine, quality: 'degraded', at }
}

// ---- 排队 ----

export interface Cursor {
  section: number
  order: number
}

/** 跟读模式往后预翻几段 */
export const FOLLOW_AHEAD = 30
/** 往回的段落按距离乘这个权重排 (读者多半往后读); 代价相同时往后的优先 */
const BEHIND_WEIGHT = 3

/**
 * 接下来按什么顺序翻: 离当前位置越近越先; 往前的段落距离乘 3。
 * follow 只排当前位置往后 FOLLOW_AHEAD 段 (及往前同样距离内的); book 排整本。
 * 跳到别处后用新的 cursor 重算即可。segs 须按 (section, order) 排好序。
 */
export function planQueue(segs: Seg[], cursor: Cursor, mode: 'follow' | 'book', done: (k: SegKey) => boolean): Seg[] {
  // 当前位置在 segs 里的下标: 第一个不早于 cursor 的段落
  let lo = 0
  let hi = segs.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    const s = segs[mid]
    if (s.section < cursor.section || (s.section === cursor.section && s.order < cursor.order)) lo = mid + 1
    else hi = mid
  }
  const at = lo
  const ranked: { seg: Seg; cost: number }[] = []
  const seen = new Set<SegKey>()
  for (let i = 0; i < segs.length; i++) {
    const cost = i >= at ? i - at : (at - i) * BEHIND_WEIGHT + 0.5
    if (mode === 'follow' && cost >= FOLLOW_AHEAD) continue
    const seg = segs[i]
    // 同一段原文 (重复的章节标题、分隔行) 只翻一次
    if (seen.has(seg.key) || done(seg.key)) continue
    seen.add(seg.key)
    ranked.push({ seg, cost })
  }
  ranked.sort((a, b) => a.cost - b.cost)
  return ranked.map(r => r.seg)
}

// ---- 上下文 ----

export interface GlossaryEntry {
  source: string
  target: string
}

export interface BatchContext {
  /** 前文 (原文, 最近的在后) */
  before: string[]
  glossary: GlossaryEntry[]
  title?: string
  /** 这一批要翻的段落 (至少一段) */
  segs: Seg[]
}

/** 粗估 token 数: 汉字 / 假名约一字一个, 其余约四个字符一个 (宁可多估) */
export function estimateTokens(text: string): number {
  let cjk = 0
  for (const ch of text) if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(ch)) cjk++
  return cjk + Math.ceil((text.length - cjk) / 3.5)
}

/** 术语最多几条 (实测超过 20 条后小模型开始把术语表抄进译文) */
export const GLOSSARY_MAX = 20
/** 前文最多几段 */
export const CONTEXT_BEFORE_MAX = 2

/**
 * 在 budgetTokens 内装下这一批: 先装要翻的段落 (至少一段, 一段装不下也照装), 再装章节标题、
 * 只与这一批原文有关的术语、最近的前文。budget 是提示词 (不含译文) 的 token 预算。
 */
export function fitContext(budgetTokens: number, before: string[], glossary: GlossaryEntry[], segs: Seg[]): BatchContext {
  let left = budgetTokens - 60 // 指令本身
  const picked: Seg[] = []
  for (const seg of segs) {
    const cost = estimateTokens(seg.source) + 2
    if (picked.length && cost > left) break
    picked.push(seg)
    left -= cost
  }
  const ctx: BatchContext = { before: [], glossary: [], segs: picked }
  const title = picked[0]?.title
  if (title && estimateTokens(title) + 8 <= left) {
    ctx.title = title
    left -= estimateTokens(title) + 8
  }
  const text = picked.map(s => s.source).join('\n').toLowerCase()
  for (const g of glossary) {
    if (ctx.glossary.length >= GLOSSARY_MAX) break
    if (!g.source.trim() || !text.includes(g.source.toLowerCase())) continue
    const cost = estimateTokens(g.source) + estimateTokens(g.target) + 4
    if (cost > left) continue
    ctx.glossary.push(g)
    left -= cost
  }
  for (const para of before.slice(-CONTEXT_BEFORE_MAX).reverse()) {
    const cost = estimateTokens(para) + 2
    if (cost > left) break
    ctx.before.unshift(para)
    left -= cost
  }
  return ctx
}

// ---- 本机模型的提示词 ----

/** 提示词版本 (EngineId 的 @p 部分): 改了下面的写法就递增 */
export const LOCAL_PROMPT_VERSION = 1

const LANG_ZH: Record<TranslateLang, string> = {
  'zh-Hans': '中文', 'zh-Hant': '繁体中文', en: '英语', ja: '日语', ko: '韩语', fr: '法语', de: '德语', es: '西班牙语', ru: '俄语',
}
const LANG_EN: Record<TranslateLang, string> = {
  'zh-Hans': 'Chinese', 'zh-Hant': 'Traditional Chinese', en: 'English', ja: 'Japanese', ko: 'Korean', fr: 'French', de: 'German', es: 'Spanish', ru: 'Russian',
}

/**
 * 混元翻译模型 (Hy-MT2 / Hy-MT3) 一段的提示词, 占位符原样放在原文里, 不另加说明 (2026-12 实测:
 * 加「保留标记」之类的提醒或改用模型卡片的结构化数据写法, 小模型反而把指令当原文译出来)。
 * 没有术语时与划词翻译相同; 有术语时用模型卡片的「术语」写法 (实测术语遵循 100%, 不带时 24%)。
 * 前文 / 章节标题 (ctx.before / title) 用模型卡片的「背景信息」写法, 由调用方决定带不带。
 */
export function localSegPrompt(ctx: BatchContext, target: TranslateLang): string {
  if (ctx.segs.length !== 1) throw new Error('本机模型一次只翻一段')
  const source = ctx.segs[0].source
  const background = [ctx.title ?? '', ...ctx.before].filter(Boolean)
  if (!ctx.glossary.length && !background.length) return localTranslatePrompt(source, target)
  const zh = target === 'zh-Hans' || target === 'zh-Hant' || mostlyChinese(source)
  const parts: string[] = []
  if (ctx.glossary.length) {
    parts.push(zh
      ? `参考下面的翻译：\n${ctx.glossary.map(g => `${g.source} 翻译成 ${g.target}`).join('\n')}`
      : `Reference the following translations:\n${ctx.glossary.map(g => `${g.source} translates to ${g.target}`).join('\n')}`)
  }
  if (background.length) {
    parts.push(zh ? `【背景信息】\n${background.join('\n')}` : `[Background Information]\n${background.join('\n')}`)
    parts.push(zh
      ? `请结合背景信息将以下文本翻译为${LANG_ZH[target]}，注意只需要输出翻译后的结果，不要额外解释：\n\n【待翻译文本】\n${source}`
      : `Please translate the following text into ${LANG_EN[target]}, taking the provided background information into consideration. Note that you should only output the translated result without any additional explanation.\n\n[Source Text]\n${source}`)
  } else {
    parts.push(zh
      ? `将以下文本翻译为${LANG_ZH[target]}，注意只需要输出翻译后的结果，不要额外解释：\n\n${source}`
      : `Translate the following text into ${LANG_EN[target]}. Note that you should only output the translated result without any additional explanation:\n\n${source}`)
  }
  return parts.join('\n\n')
}

/**
 * 第一次的译文占位符不全时再试一次用的提示词: 在原文前加一行提醒, 列出原文里的全部标记
 * (2026-12 实测 Hy-MT3 精确率由 92% 升到 96%; 提醒偶尔被抄进译文, 由 echoesPrompt 拦下)。
 */
export function strictPrompt(prompt: string, seg: Pick<Seg, 'source'>, target: TranslateLang): string {
  const marks = [...new Set(tokenize(seg.source).filter(t => t.kind !== 'text').map(t => untokenize([t])))].join(' ')
  if (!marks) return prompt
  const zh = target === 'zh-Hans' || target === 'zh-Hant' || mostlyChinese(seg.source)
  const line = zh
    ? `注意：原文中的标记 ${marks} 必须全部原样出现在译文中，每个只出现一次；成对的标记包住对应的译文。`
    : `Note: every marker ${marks} in the source must appear in the translation exactly once; paired markers must enclose the corresponding translated words.`
  const at = prompt.lastIndexOf(`\n\n${seg.source}`)
  return at >= 0 ? `${prompt.slice(0, at)}\n${line}${prompt.slice(at)}` : `${line}\n${prompt}`
}

// ---- 阅读页 ----

/** 整本翻译用的本机模型: Hy-MT3 保得住段内格式 (占位符 96%, Hy-MT2 只有 41%); 装了它划词翻译也用它 */
export const BOOK_TRANSLATE_MODEL = LOCAL_TRANSLATE_MT3_MODEL

/** 正文里怎么显示译文: 关 / 双语对照 (译文接在原文下面) / 仅译文 (原文隐藏, 节点不动) */
export const TRANSLATE_VIEWS = ['off', 'bilingual', 'translation'] as const
export type TranslateView = (typeof TRANSLATE_VIEWS)[number]

export interface ModelState {
  id: string
  installed: boolean
  supported: boolean
  crashed: boolean
}

/**
 * 排版面板里「翻译」那一块怎么显示, 以及用哪个本机模型翻:
 * - ready: 能翻。Hy-MT3 能用就用它 (formatting: 译文保留粗体、链接等); 否则用 Hy-MT2 (标准 / 轻量), 只出纯文字
 *   (它保不住占位符, 送去的原文也去掉格式标记)。upgrade: 这时 Hy-MT3 能下载 (download) 或闪退停用了 (crashed), 带不动为 null;
 * - crashed: 下载了, 但上次用时轻阅意外退出, 已停用 (说明 + 「再试一次」);
 * - download: 带得动, 还没下载 (给下载入口);
 * - hidden: 这台设备一个翻译模型都用不了 (面板里不出现翻译, 免得只给一句做不到的说明)。
 */
export type TranslateOffer<T extends ModelState> =
  | { kind: 'ready'; model: T; formatting: boolean; upgrade: 'download' | 'crashed' | null }
  | { kind: 'crashed'; model: T }
  | { kind: 'download' }
  | { kind: 'hidden' }

export function translateOffer<T extends ModelState>(mt3: T | undefined, standard: T | undefined, lite: T | undefined): TranslateOffer<T> {
  const usable = (m: T | undefined): m is T => !!m && m.installed && m.supported && !m.crashed
  const crashed = (m: T | undefined): m is T => !!m && m.installed && m.supported && m.crashed
  const downloadable = (m: T | undefined) => !!m && m.supported && !m.installed
  if (usable(mt3)) return { kind: 'ready', model: mt3, formatting: true, upgrade: null }
  const plain = [standard, lite].find(usable)
  if (plain) return { kind: 'ready', model: plain, formatting: false, upgrade: crashed(mt3) ? 'crashed' : downloadable(mt3) ? 'download' : null }
  const stopped = [mt3, standard, lite].find(crashed)
  if (stopped) return { kind: 'crashed', model: stopped }
  return [mt3, standard, lite].some(downloadable) ? { kind: 'download' } : { kind: 'hidden' }
}

/** 整本书译成什么: 按设置; 自动时看书的正文 (取样) —— 中文书译成英文, 其他译成界面语言 */
export function bookTarget(setting: TranslateTarget, uiLang: string, sample: string): TranslateLang {
  return resolveTarget(sample, setting, uiLang)
}

/** 正文翻译能选的目标语言 (排版面板的「译成」) */
export const BOOK_LANGS: readonly TranslateLang[] = ['zh-Hans', 'zh-Hant', 'en', 'ja', 'ko', 'fr', 'de', 'es', 'ru']

/** 拉丁字母的几种语言各自最常见的词: 取样里这些词占得多就是这种语言 */
const COMMON_WORDS: [TranslateLang, Set<string>][] = [
  ['en', new Set(['the', 'and', 'of', 'to', 'a', 'in', 'is', 'that', 'it', 'was', 'he', 'for', 'with', 'as', 'his', 'on', 'be', 'at', 'by', 'i', 'you', 'not', 'this', 'are', 'but', 'from', 'or', 'have', 'an', 'they', 'which', 'she', 'her', 'we', 'had', 'were'])],
  ['fr', new Set(['le', 'la', 'les', 'de', 'des', 'du', 'et', 'est', 'un', 'une', 'que', 'qui', 'dans', 'pour', 'pas', 'il', 'elle', 'je', 'nous', 'vous', 'sur', 'au', 'aux', 'ce', 'cette', 'avec', 'ne', 'se', 'son', 'sa', 'ses', 'mais', 'était'])],
  ['de', new Set(['der', 'die', 'das', 'und', 'ist', 'nicht', 'ein', 'eine', 'zu', 'den', 'dem', 'des', 'mit', 'von', 'sich', 'auf', 'für', 'ich', 'er', 'sie', 'es', 'war', 'wie', 'auch', 'aus', 'bei', 'nach', 'dass', 'aber'])],
  ['es', new Set(['el', 'la', 'los', 'las', 'de', 'del', 'y', 'que', 'en', 'un', 'una', 'es', 'no', 'por', 'con', 'para', 'se', 'su', 'sus', 'al', 'lo', 'como', 'pero', 'más', 'era', 'muy'])],
]

/**
 * 一段取样 (一章开头几十段) 大致是哪种语言: 中文 (简繁不分, 记为 zh-Hans)、日、韩、俄看文字,
 * 英、法、德、西看最常见的词; 看不准 (太短、几种混着) 为 null —— 这时不拦, 照常按段落判断要不要翻。
 */
export function textLanguage(text: string): TranslateLang | null {
  let letters = 0
  let han = 0
  let kana = 0
  let hangul = 0
  let cyrillic = 0
  let latin = 0
  for (const ch of text) {
    if (!/\p{L}/u.test(ch)) continue
    letters++
    if (/\p{Script=Han}/u.test(ch)) han++
    else if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(ch)) kana++
    else if (/\p{Script=Hangul}/u.test(ch)) hangul++
    else if (/\p{Script=Cyrillic}/u.test(ch)) cyrillic++
    else if (/\p{Script=Latin}/u.test(ch)) latin++
  }
  if (letters < 20) return null
  if (kana / letters >= 0.1) return 'ja'
  if (hangul / letters >= 0.5) return 'ko'
  if (han / letters >= 0.5) return 'zh-Hans'
  if (cyrillic / letters >= 0.7) return 'ru'
  if (latin / letters < 0.7) return null
  const words = text.toLowerCase().match(/\p{L}+/gu) ?? []
  if (words.length < 20) return null
  const scores = COMMON_WORDS.map(([lang, common]) => [lang, words.filter(w => common.has(w)).length / words.length] as const)
    .sort((a, b) => b[1] - a[1])
  const [[best, top], [, second]] = scores
  return top >= 0.15 && top >= second * 1.5 ? best : null
}

/** 书本来就是目标语言 (中文不分简繁: 简繁互转用「简繁转换」): 不用翻; 看不出书是什么语言时不拦 */
export function sameLanguage(book: TranslateLang | null, target: TranslateLang): boolean {
  const family = (l: TranslateLang) => (l === 'zh-Hant' ? 'zh-Hans' : l)
  return !!book && family(book) === family(target)
}

/** 这一段要不要翻成 lang (本来就是这种语言、没有文字、太短的不翻) */
export function segNeedsTranslation(seg: Pick<Seg, 'source'>, lang: TranslateLang, uiLang: string): boolean {
  return paragraphTarget(plainText(seg.source), lang, uiLang) === lang
}

// ---- 按书记的翻译设置与整本进度 ----

/** 整本翻译的状态: 进行中 / 暂停 / 译完 */
export type RunStatus = 'running' | 'paused' | 'done'

/**
 * 一本书的正文翻译, 按书存在本机 (不同步)。显示方式与目标语言都跟着书走 (2026-12-12): 读完英文书的「仅译文」,
 * 打开中文小说不会接着翻; 在划词翻译里临时换目标语言, 也不会让这本书从头再翻。
 */
export interface BookRecord {
  /** 正文怎么显示译文; 新书为关 */
  view: TranslateView
  /** 译成什么: 第一次翻时按划词翻译的目标定下, 之后在排版面板的「译成」里改 */
  lang?: TranslateLang
  /** 整本翻译: 关掉阅读页再打开时据此接着翻; 没在整本翻时没有 */
  run?: RunStatus
  /** 正在翻整本或当前章节; 旧记录缺省为整本 */
  runScope?: 'book' | { kind: 'chapter'; key: string }
  at: number
}

/** 记录存在 localStorage 的这个键下 (书 id → 记录); 沿用以前只存整本状态的键, 旧记录 { lang, status, at } 读时转换 */
export const BOOK_RECORDS_KEY = 'lightread-book-translate-runs'

const LANGS = new Set<string>(BOOK_LANGS)
const RUN_STATUSES = new Set<string>(['running', 'paused', 'done'])

/**
 * 读存下来的记录; 坏的字段丢掉, 什么都没剩的条目丢掉。
 * 以前显示方式是全局的一项设置, 只有整本状态的旧记录取 legacyView (升级时由设置迁移传入当时的显示方式)。
 */
export function parseBookRecords(raw: unknown, legacyView: TranslateView = 'off'): Record<string, BookRecord> {
  const out: Record<string, BookRecord> = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [id, r] of Object.entries(raw as Record<string, any>)) {
    if (!r || typeof r !== 'object') continue
    const view: TranslateView = (TRANSLATE_VIEWS as readonly string[]).includes(r.view) ? r.view : 'view' in r ? 'off' : legacyView
    const lang = LANGS.has(r.lang) ? (r.lang as TranslateLang) : undefined
    const status = r.run ?? r.status
    const run = lang && RUN_STATUSES.has(status) ? status as RunStatus : undefined
    const runScope = run && r.runScope?.kind === 'chapter' && typeof r.runScope.key === 'string'
      ? { kind: 'chapter' as const, key: r.runScope.key }
      : undefined
    const rec = updateBookRecord(undefined, { view, lang, run, runScope }, typeof r.at === 'number' ? r.at : 0)
    if (rec) out[id] = rec
  }
  return out
}

/** 改一本书的记录 (字段给 undefined 即删掉); 回到默认 (关、没定语言、没在整本翻) 时返回 null, 由调用方删掉这一条 */
export function updateBookRecord(prev: BookRecord | undefined, patch: Partial<Omit<BookRecord, 'at'>>, at: number): BookRecord | null {
  const next: BookRecord = { view: 'off', ...prev, ...patch, at }
  if (!next.lang) delete next.lang
  if (!next.run) {
    delete next.run
    delete next.runScope
  } else if (next.runScope === undefined) delete next.runScope
  return next.view === 'off' && !next.lang && !next.run ? null : next
}

// ---- 整本翻译的进度 ----

/**
 * 出这份译文的引擎保不保得住段内格式: 只出纯文字的是 Hy-MT2 (标准 / 轻量, 也包括迁来的旧双语缓存);
 * 其余 (Hy-MT3、以后的模型) 都送带占位符的原文。
 */
export function engineKeepsFormatting(engine: EngineId): boolean {
  const model = /^(?:local|api):(.+)@p\d+$/.exec(engine)?.[1]
  return model !== LOCAL_TRANSLATE_MODEL && model !== LOCAL_TRANSLATE_LITE_MODEL
}

/**
 * 已有的译文算不算译好了: 现在用的模型保得住格式时, 只出纯文字的模型留下的退化译文 (原文有格式、译文丢了) 不算,
 * 要重翻 (升级到 Hy-MT3 后粗体、链接能回来); Hy-MT3 自己也只能退化的段落算译好, 不反复重翻。
 */
export function translationDone(tr: SegTranslation | undefined, formattingNow: boolean): boolean {
  if (!tr) return false
  return !(formattingNow && tr.quality === 'degraded' && !engineKeepsFormatting(tr.engine))
}

/** 整本翻译这次打开里的状态: 记下的三种, 加上开始 / 接着翻之前统计段落的 preparing */
export type RunPhase = RunStatus | 'preparing'

/** 整本在翻: 进行中, 或开始 / 接着翻之前在统计段落。只有这时安卓上保活、离开阅读页时提示「下次接着翻」 */
export function runActive(status: RunPhase | undefined): boolean {
  return status === 'running' || status === 'preparing'
}

/**
 * 打开书 (译文包定下) 时要不要马上接上记下的整本 (统计要切分整本书、读出全部译文):
 * 记下的是进行中且模型能用 (接着翻), 或正文正显示着译文; 暂停 / 译完的书显示关着时等排版面板打开再统计。
 */
export function restoreOnOpen(saved: RunStatus | undefined, engine: boolean, showing: boolean): boolean {
  return !!saved && ((saved === 'running' && engine) || showing)
}

/**
 * 接上记下的整本、统计完进度后的状态: 都译完了为 done; 记下的是暂停 → 暂停; 没有能用的模型 → 等模型 (不能算在翻);
 * 上次译完后又有要翻的段落 (换了模型、上次没译出来) 而正文没显示译文 → 暂停, 等读者点继续; 其余接着翻。
 */
export function restoredRun(
  saved: RunStatus, left: { done: number; total: number }, engine: boolean, showing: boolean,
): { status: RunStatus; reason: 'user' | 'model' | null } {
  if (left.done >= left.total) return { status: 'done', reason: null }
  if (saved === 'paused') return { status: 'paused', reason: 'user' }
  if (!engine) return { status: 'paused', reason: 'model' }
  if (saved === 'done' && !showing) return { status: 'paused', reason: 'user' }
  return { status: 'running', reason: null }
}

/**
 * 整本的进度: 不重复的段落里已译 / 译不出 (这次打开里重试过仍失败) 的各有多少, 还剩多少字。
 * 进度只从译文库推出来 (不另存计数), 所以中断、重开、换设备上的旧记录都不会对不上。
 */
export function runProgress(segs: Seg[], done: (k: SegKey) => boolean, failed: (k: SegKey) => boolean) {
  const seen = new Set<SegKey>()
  let total = 0
  let ok = 0
  let bad = 0
  let remainingChars = 0
  for (const s of segs) {
    if (seen.has(s.key)) continue
    seen.add(s.key)
    total++
    if (done(s.key)) ok++
    else if (failed(s.key)) bad++
    else remainingChars += s.chars
  }
  return { total, done: ok, failed: bad, remainingChars }
}

export interface SpeedSample {
  chars: number
  ms: number
}

/** 估算还要多久 (秒): 用最近 20 段的实测速度; 少于 3 段时不估 */
export function etaSeconds(remainingChars: number, samples: SpeedSample[]): number | null {
  const recent = samples.slice(-20)
  if (recent.length < 3) return null
  const chars = recent.reduce((n, s) => n + s.chars, 0)
  const ms = recent.reduce((n, s) => n + s.ms, 0)
  if (chars <= 0 || ms <= 0) return null
  return Math.round((remainingChars * ms) / chars / 1000)
}

/** 电量低于这个比例且没在充电时暂停整本翻译 */
export const LOW_BATTERY = 0.2

/**
 * 整本翻译要不要因为电源暂停 (只看系统告诉得了的电池状态; 拿不到电池信息时不暂停):
 * 电量低且没充电 → battery; 设了「只在充电时」而没充电 → charging。跟读的几段不受影响。
 */
export function powerPause(battery: { charging: boolean; level: number } | null, chargingOnly: boolean): 'battery' | 'charging' | null {
  if (!battery || battery.charging) return null
  if (chargingOnly) return 'charging'
  return battery.level < LOW_BATTERY ? 'battery' : null
}

// ---- 上下文 ----

/** 本机翻译模型 (Hy-MT2 / Hy-MT3) 在登记表里的上下文 (src-tauri/src/local_llm/mod.rs 的 n_ctx) */
export const BOOK_CTX_TOKENS = 4096

/** 这一段的提示词加上译文上限装得进模型的上下文 (粗估宁可多估; 装不下的不送, 免得原生层报 LOCAL_LLM_TOO_LONG) */
export function segFits(seg: Seg, target: TranslateLang, ctxTokens = BOOK_CTX_TOKENS): boolean {
  const prompt = localSegPrompt({ before: [], glossary: [], segs: [seg] }, target)
  return estimateTokens(prompt) + translateMaxTokens(seg.source) + 16 <= ctxTokens
}

/**
 * 模型本身用不了 (闪退停用 / 没下载 / 这个版本不带引擎): 要停下整个队列并告诉读者。
 * 其他错误 (这一段太长、这一段生成出错) 只算这一段没译出来, 接着翻下一段。
 */
export function fatalModelError(e: unknown): boolean {
  return /LOCAL_LLM_CRASHED|还没有下载|不支持本机模型/.test(String((e as { message?: unknown })?.message ?? e))
}

// ---- 引擎 ----

export interface BatchRequest {
  target: TranslateLang
  context: BatchContext
  /** 第一次占位符不全, 再试一次 (提示词加上 strictPrompt 的提醒) */
  strict?: boolean
}

export interface TranslateEngine {
  id: EngineId
  /** 一次请求最多几段 (本机模型 1) */
  maxBatch: number
  /** Requests in flight at once (default 1: the on-device model runs one at a time) */
  parallel?: number
  /** Each request costs the reader money: let running ones finish, never redo finished paragraphs on our own */
  billed?: boolean
  /** 提示词可用的 token 数 */
  contextTokens: number
  /** 译文保不保得住段内格式; 保不住的引擎只送纯文字, 退化是预期结果, 不再重试 */
  formatting: boolean
  /** 每段的模型原始输出与所用提示词 (acceptOutput 要用提示词判断是否抄了指令); 校验与退化由调用方做 */
  translate(req: BatchRequest, signal: AbortSignal): Promise<Map<SegKey, { raw: string; prompt: string }>>
}

/**
 * 翻一段: 收下输出; 占位符不全 (或输出不能用) 时带提醒再试一次, 取精确的那份, 否则取第一份的退化结果。
 * 两次都不能用 (空输出 / 抄了提示词) 返回 null, 由调用方记为这次没译出来。中止时抛 AbortError。
 */
export async function translateSeg(
  engine: TranslateEngine, seg: Seg, target: TranslateLang, signal: AbortSignal, now: () => number = Date.now, near: Pick<BatchContext, 'before' | 'title'> = { before: [] },
): Promise<SegTranslation | null> {
  if (!segFits(seg, target, engine.contextTokens)) return null
  const ask = async (strict: boolean, context: Pick<BatchContext, 'before' | 'title'>) => {
    const out = (await engine.translate({ target, context: { ...context, glossary: [], segs: [seg] }, strict }, signal)).get(seg.key)
    if (out && leaksBackground(out.raw, seg.source, context)) return 'leak' as const
    return out ? acceptOutput(seg, out.raw, out.prompt, engine.id, now()) : null
  }
  // Only the first request carries background: an answer that went wrong is asked for again without it
  const bare = { before: [] }
  const answer = await ask(false, near)
  const first = answer === 'leak' ? await ask(false, bare) : answer
  if (first === 'leak') return null
  if (first && (first.quality === 'exact' || !engine.formatting)) return first
  const second = await ask(true, bare)
  if (second === 'leak') return first
  return second?.quality === 'exact' ? second : (first ?? second)
}

// ---- 旧双语对照缓存 ----

/**
 * 旧的双语对照缓存 (lightread-bilingual, 一本书一条 `entryKey → 纯文字译文`) 只能按纯文字对上:
 * 原文没有占位符的段落 (大多数) 指纹相同就直接沿用; 有占位符的段落旧缓存的指纹含注释号等文字, 多半对不上,
 * 对上了也只能退化 (原样保留的元素补在段末)。
 * entries 的键是 `${lang}:${paragraphHash(纯文字)}`。
 */
export function migrateBilingualEntries(
  segs: Seg[],
  lang: TranslateLang,
  entries: ReadonlyMap<string, string>,
  engine: EngineId,
  at: number,
): Map<SegKey, SegTranslation> {
  const out = new Map<SegKey, SegTranslation>()
  for (const seg of segs) {
    const hit = entries.get(`${lang}:${paragraphHash(plainText(seg.source))}`)
    if (!hit) continue
    out.set(seg.key, {
      text: seg.slots.length ? degrade(seg, hit) : hit,
      engine,
      quality: seg.slots.length ? 'degraded' : 'exact',
      at,
    })
  }
  return out
}
