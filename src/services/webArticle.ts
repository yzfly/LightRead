import { parse, type DefaultTreeAdapterTypes as Tree } from 'parse5'
import { escapeXml, sanitizeFileName } from './epubWriter'
import { decodeText } from './textToEpub'

const discard = new Set('script style noscript template nav aside footer button select textarea iframe object embed svg math canvas audio video dialog'.split(' '))
const keep = new Set('p div section h1 h2 h3 h4 h5 h6 blockquote pre code em strong i b sub sup ul ol li dl dt dd table thead tbody tr th td caption'.split(' '))
const noise = /(?:^|[\s_-])(?:nav|menu|sidebar|footer|advert|ads?|comments?|related|recommendations|share|social|breadcrumb|cookie|pagination|toolbar)(?:$|[\s_-])/i
const blocked = /^(?:(?:error\s*)?(?:40[134]|429|50[0-4])\b|sign[ -]?in\b|log[ -]?in\b|access denied|just a moment|checking your browser|verify (?:you|that)|security check|captcha|(?:page )?not found|forbidden|service unavailable|(?:请先|用户|账号)?登录|安全验证|人机验证|访问受限|页面不存在|找不到页面|出错了|环境异常|访问验证)/i

function attr(el: Tree.Element, name: string) {
  return el.attrs.find(a => a.name === name)?.value ?? ''
}

function hasPassword(el: Tree.Element, depth: number): boolean {
  return depth < 100 && el.childNodes.some(child => 'tagName' in child &&
    (attr(child, 'type').toLowerCase() === 'password' || hasPassword(child, depth + 1)))
}

function ignore(el: Tree.Element) {
  return discard.has(el.tagName) || el.attrs.some(a => a.name === 'hidden')
    || attr(el, 'aria-hidden') === 'true' || /(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(attr(el, 'style'))
    || /^(navigation|menu|banner|contentinfo|complementary|dialog)$/.test(attr(el, 'role'))
    // On these, a class such as has-sidebar describes the page and does not mark clutter
    || (!/^(?:html|body|main|article)$/.test(el.tagName) && noise.test(attr(el, 'class') + ' ' + attr(el, 'id')))
}

function text(node: Tree.Node): string {
  if ('value' in node) return node.value
  return 'childNodes' in node ? node.childNodes.map(text).join('') : ''
}

function compact(value: string) {
  return value.replace(/\s+/g, ' ').trim()
}

// Rebuild with fixed tags and escaped text only. No page DOM, attributes, CSS or resource URLs.
function render(node: Tree.Node): string {
  if ('value' in node) return escapeXml(node.value)
  if (!('tagName' in node)) return ''
  const tag = node.tagName
  if (tag === 'br' || tag === 'hr') return '<' + tag + '>'
  const inner = node.childNodes.map(render).join('')
  return keep.has(tag) ? '<' + tag + '>' + inner + '</' + tag + '>' : inner
}

async function decodePage(bytes: Uint8Array, type: string) {
  const head = new TextDecoder().decode(bytes.subarray(0, 4096))
  const encoding = /charset\s*=\s*["']?([\w-]+)/i.exec(type)?.[1]
    ?? /<meta\b[^>]*charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1]
  if (encoding) {
    try { return new TextDecoder(encoding, { fatal: true }).decode(bytes) } catch { /* Fall back to book encoding detection. */ }
  }
  return decodeText(new Blob([bytes as BlobPart]))
}

export async function webArticle(bytes: Uint8Array, type: string): Promise<File | null> {
  const doc = parse(await decodePage(bytes, type))
  const elements: Tree.Element[] = []
  let invalid = false
  let loginForm = false
  function walk(parent: Tree.ParentNode, depth: number) {
    if (depth > 100) {
      invalid = true
      return
    }
    parent.childNodes = parent.childNodes.filter(node => {
      if (!('tagName' in node)) return true
      if (node.tagName === 'form') {
        loginForm ||= /login|sign[-_]?in|challenge|captcha/i.test(attr(node, 'action') + attr(node, 'id'))
        loginForm ||= hasPassword(node, depth)
        return false
      }
      if (node.tagName === 'input' && attr(node, 'type').toLowerCase() === 'password') loginForm = true
      if (ignore(node)) return false
      if (node.tagName === 'meta' && attr(node, 'http-equiv').toLowerCase() === 'refresh') invalid = true
      elements.push(node)
      walk(node, depth + 1)
      return true
    })
  }
  walk(doc, 0)
  const first = (tag: string) => elements.find(el => el.tagName === tag)
  const titleNode = first('title')
  const title = titleNode ? compact(text(titleNode)) : ''
  if (invalid || blocked.test(title)) return null
  const article = first('article') ?? elements.find(el =>
    attr(el, 'itemprop') === 'articleBody' || /(?:^|\s)(?:js_content|article[-_]?(?:body|content)|post[-_]?content|entry-content)(?:$|\s)/i.test(attr(el, 'id') + ' ' + attr(el, 'class')))
  const root = article ?? first('main') ?? first('body')
  if (!root || (loginForm && !article)) return null
  const headings: string[] = []
  let length = 0
  let paragraphs = 0
  function measure(node: Tree.Node) {
    if ('value' in node) length += node.value.trim().length
    if (!('tagName' in node) || node.tagName === 'a') return
    if (/^h[1-6]$/.test(node.tagName)) {
      if (node.tagName === 'h1') headings.push(compact(text(node)))
      return
    }
    if (node.tagName === 'p' || node.tagName === 'pre') paragraphs++
    node.childNodes.forEach(measure)
  }
  measure(root)
  const og = elements.find(el => el.tagName === 'meta' && attr(el, 'property') === 'og:title')
  const name = headings[0] || (og && compact(attr(og, 'content'))) || title || compact(text(first('h1') ?? root)).slice(0, 60)
  if (!name || blocked.test(name) || length < (article ? 12 : 40) || (!article && !paragraphs)) return null
  const body = compact(text(root))
  if (blocked.test(body) || /请先登录|登录后(?:查看|阅读)|验证后继续|verify you are human|sign in to continue/i.test(body.slice(0, 240))) return null
  const escaped = escapeXml(name)
  const html = '<!doctype html><meta charset="utf-8"><title>' + escaped + '</title>'
    + (headings.length ? '' : '<h1>' + escaped + '</h1>') + root.childNodes.map(render).join('')
  return new File([html], sanitizeFileName(name, 'html', 60), { type: 'text/html' })
}
