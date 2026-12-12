/**
 * AI 对话回答的 Markdown: 只做解析 (marked 词法), 不产出 HTML 字符串。
 * 渲染在 components/ChatMarkdown.ts, 每个词法单元映射到固定标签, 文字一律作为文本节点,
 * 所以模型回显的 <script>、onerror 等原样显示为文字, 不会成为元素。
 * 每来一段增量就重新解析一次; 流式时先收起还没写完的结构, 免得画面来回跳。
 */
import { marked, type Token, type Tokens } from 'marked'
import { stripThink } from './localChatCore.ts'

const LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])

/** 只放行 http / https / mailto 的绝对地址; 其余 (javascript:、data:、相对路径) 返回 null */
export function safeHref(href: string | null | undefined): string | null {
  if (!href) return null
  let url: URL
  try {
    url = new URL(href.trim())
  } catch {
    return null
  }
  return LINK_PROTOCOLS.has(url.protocol) ? url.href : null
}

/** 图片不在对话里加载 (远程地址可能带走正文内容, 也常是模型编的), 只给 https 链接 */
export function safeImageHref(href: string | null | undefined): string | null {
  const safe = safeHref(href)
  return safe?.startsWith('https:') ? safe : null
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/
const TABLE_DELIMITER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/

/** 流式中的半截结构: 还没等到分隔行的表格、刚打开的 ** / ` / ~~、写到一半的 <think> */
function holdBackPartial(text: string): string {
  let s = text
  // 「<thi」这样的半个标签先不显示
  const lt = s.lastIndexOf('<')
  if (lt >= 0 && '<think>'.startsWith(s.slice(lt)) && s.length - lt >= 2) s = s.slice(0, lt)

  const lines = s.split('\n')
  let inFence = false
  for (const line of lines) if (FENCE.test(line)) inFence = !inFence
  // 代码块还开着: 代码原样显示, 不需要补
  if (inFence) return s

  // 末尾一串「|」开头的行: 第二行还不是分隔行时先不显示, 等它成表再出现
  let start = lines.length
  while (start > 0 && lines[start - 1].trimStart().startsWith('|')) start--
  const run = lines.slice(start)
  if (run.length && (run.length < 2 || !TABLE_DELIMITER.test(run[1]))) {
    return lines.slice(0, start).join('\n')
  }

  // 只来了序号或圆点的列表项, 等内容到了再显示
  if (/^\s*(\d+[.)]|[-*+])\s*$/.test(lines[lines.length - 1])) lines.pop()

  // 最后一行里没配对的行内标记: 刚打开就去掉, 已经写了字就先补上收尾
  const last = lines[lines.length - 1] ?? ''
  let fixed = last
  const ticks = (fixed.match(/`/g) ?? []).length
  if (ticks % 2) fixed = /`\s*$/.test(fixed) ? fixed.replace(/`\s*$/, '') : fixed + '`'
  const outsideCode = () => fixed.replace(/`[^`]*`/g, '')
  // 「**」只来了一半: 行尾多出一个 *
  if (/[^*\s]\*$/.test(fixed) && (outsideCode().match(/\*/g) ?? []).length % 2) fixed = fixed.slice(0, -1)
  for (const mark of ['**', '~~']) {
    if ((outsideCode().split(mark).length - 1) % 2 === 0) continue
    const at = fixed.lastIndexOf(mark)
    fixed = fixed.slice(at + mark.length).trim() ? fixed + mark : fixed.slice(0, at)
  }
  if (lines.length) lines[lines.length - 1] = fixed
  return lines.join('\n')
}

/** 要渲染的 Markdown 原文: 去掉思考块 (与 localChatCore.stripThink 一致, 没闭合的思考块整段不显示) */
export function chatMarkdownSource(text: string, streaming = false): string {
  let s = stripThink(text)
  const open = s.indexOf('<think>')
  if (open >= 0) s = s.slice(0, open)
  return streaming ? holdBackPartial(s) : s.trimEnd()
}

/** 解析成词法单元; 解析器抛错时返回 null, 由渲染端按纯文本显示 */
export function chatMarkdownTokens(source: string): Token[] | null {
  try {
    return marked.lexer(source, { gfm: true, breaks: true })
  } catch {
    return null
  }
}

const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

/** marked 的文本单元保留实体原文 (&amp;): 还原成字符后作为文本节点显示 */
export function decodeEntities(text: string): string {
  if (!text.includes('&')) return text
  return text.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]+);/gi, (whole, body: string) => {
    if (body[0] !== '#') return NAMED_ENTITIES[body.toLowerCase()] ?? whole
    const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10)
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole
  })
}

// ---- 复制用的纯文本 ----

function plainInline(tokens: Token[] | undefined): string {
  return (tokens ?? []).map((tok): string => {
    switch (tok.type) {
      case 'text':
        return 'tokens' in tok && tok.tokens?.length ? plainInline(tok.tokens) : decodeEntities(tok.text)
      case 'escape':
        return tok.text
      case 'strong':
      case 'em':
      case 'del':
        return plainInline(tok.tokens)
      case 'codespan':
        return decodeEntities(tok.text)
      case 'br':
        return '\n'
      case 'link': {
        const label = plainInline(tok.tokens)
        // 地址照原样 (不转义中文); 文字就是地址时只留一份
        const href = safeHref(tok.href) ? tok.href.trim() : ''
        return href && ![href, `mailto:${label}`].includes(label) ? `${label} (${href})` : label
      }
      case 'image':
        return decodeEntities(tok.text || '')
      case 'checkbox':
        return ''
      default:
        return 'text' in tok && typeof tok.text === 'string' ? tok.text : tok.raw
    }
  }).join('')
}

function plainList(list: Tokens.List): string {
  const start = list.ordered && typeof list.start === 'number' ? list.start : 1
  return list.items.map((item, i) => {
    const mark = list.ordered ? `${start + i}. ` : '• '
    const task = item.task ? (item.checked ? '☑ ' : '☐ ') : ''
    const [first = '', ...rest] = plainBlocks(item.tokens.filter(tok => tok.type !== 'checkbox'), item.loose ? '\n\n' : '\n').split('\n')
    // 子列表与续行缩进两格, 跟在这一项下面
    return [mark + task + first, ...rest.map(line => (line ? `  ${line}` : line))].join('\n')
  }).join('\n')
}

function plainBlocks(tokens: Token[], gap = '\n\n'): string {
  const out: string[] = []
  for (const tok of tokens) {
    switch (tok.type) {
      case 'space':
      case 'def':
        break
      case 'paragraph':
      case 'heading':
        out.push(plainInline(tok.tokens))
        break
      case 'text':
        out.push(tok.tokens?.length ? plainInline(tok.tokens) : decodeEntities(tok.text))
        break
      case 'hr':
        out.push('———')
        break
      case 'blockquote':
        out.push(plainBlocks(tok.tokens ?? []))
        break
      case 'code':
        out.push(tok.text)
        break
      case 'list':
        out.push(plainList(tok as Tokens.List))
        break
      case 'table': {
        // 表格按制表符分列: 与浏览器里复制网页表格一样, 贴进表格软件还是表格
        const table = tok as Tokens.Table
        out.push([table.header, ...table.rows].map(row => row.map(c => plainInline(c.tokens)).join('\t')).join('\n'))
        break
      }
      default:
        out.push(tok.raw.trim())
    }
  }
  return out.filter(Boolean).join(gap)
}

/**
 * 复制回答用的纯文本: 去掉 Markdown 记号 (加粗星号、标题井号、表格竖线、代码围栏…),
 * 列表换成「•」或序号, 链接留下文字和地址。思考块与渲染时一样去掉。
 */
export function chatPlainText(text: string): string {
  const source = chatMarkdownSource(text)
  const tokens = chatMarkdownTokens(source)
  return (tokens ? plainBlocks(tokens) : source).trim()
}
