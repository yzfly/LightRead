/**
 * AI 对话回答的 Markdown 渲染 (阅读页、论文 Agent、App 对话共用)。
 * 不用 v-html: marked 的词法单元逐个映射到固定标签, 文字只进文本节点, 属性只有校验过的 href。
 * 原始 HTML 显示为文字; 链接只认 http / https / mailto, 点开交给系统浏览器; 图片不加载, 显示成链接。
 * 样式在 ChatMarkdown.vue (界面里用它; 这个文件不带 CSS, 方便 node 测试直接渲染)。
 */
import { computed, defineComponent, h, type PropType, type VNodeChild } from 'vue'
import type { Token, Tokens } from 'marked'
import { chatMarkdownSource, chatMarkdownTokens, decodeEntities, safeHref, safeImageHref } from '../services/chatMarkdown.ts'
import { t } from '../i18n/index.ts'
import { toast } from '../services/toast.ts'

async function openLink(href: string) {
  const { openDownload } = await import('../services/updater.ts')
  await openDownload(href)
}

export async function copyChatText(text: string, done = t('ai.copied')) {
  try {
    const { copyText } = await import('../services/shareOut.ts')
    await copyText(text)
    toast(done, 'success')
  } catch {
    toast(t('common.copyFailed'), 'error')
  }
}

const ALIGN = new Set(['left', 'right', 'center'])
const HEADINGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const

const copyIcon = () => h('svg', { viewBox: '0 0 24 24', width: 14, height: 14, 'aria-hidden': 'true' }, [
  h('path', { fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linejoin': 'round', d: 'M9 9h10v11H9zM5 15V4h10' }),
])

function link(href: string, children: VNodeChild[], cls?: string) {
  return h('a', {
    href,
    ...(cls ? { class: cls } : {}),
    target: '_blank',
    rel: 'noopener noreferrer nofollow',
    onClick: (e: MouseEvent) => {
      e.preventDefault()
      void openLink(href)
    },
  }, children)
}

function inline(tokens: Token[] | undefined): VNodeChild[] {
  return (tokens ?? []).map((tok): VNodeChild => {
    switch (tok.type) {
      case 'text':
        return 'tokens' in tok && tok.tokens?.length ? inline(tok.tokens) : decodeEntities(tok.text)
      case 'escape':
        return tok.text
      case 'strong':
        return h('strong', inline(tok.tokens))
      case 'em':
        return h('em', inline(tok.tokens))
      case 'del':
        return h('del', inline(tok.tokens))
      case 'codespan':
        return h('code', decodeEntities(tok.text))
      case 'br':
        return h('br')
      case 'link': {
        const href = safeHref(tok.href)
        return href ? link(href, inline(tok.tokens)) : h('span', inline(tok.tokens))
      }
      case 'image': {
        const label = t('ai.mdImage', { alt: decodeEntities(tok.text || '') }).trim()
        const href = safeImageHref(tok.href)
        return href ? link(href, [label], 'chat-md-img') : h('span', label)
      }
      case 'checkbox':
        return null
      default:
        // 行内 HTML 与未知单元: 原文作为文字
        return 'text' in tok && typeof tok.text === 'string' ? tok.text : tok.raw
    }
  })
}

function codeBlock(tok: Tokens.Code) {
  const lang = (tok.lang ?? '').trim().split(/\s+/)[0].slice(0, 24)
  return h('div', { class: 'chat-md-code' }, [
    h('div', { class: 'chat-md-code-head' }, [
      h('span', lang || t('ai.code')),
      h('button', {
        type: 'button',
        class: 'chat-md-copy',
        title: t('ai.copyCode'),
        'aria-label': t('ai.copyCode'),
        onClick: () => copyChatText(tok.text, t('ai.codeCopied')),
      }, [copyIcon(), h('span', t('ai.copy'))]),
    ]),
    h('pre', { tabindex: 0 }, [h('code', tok.text)]),
  ])
}

function listItem(item: Tokens.ListItem): VNodeChild {
  const body = item.tokens.filter(tok => tok.type !== 'checkbox')
  const content = blocks(body, !item.loose)
  if (!item.task) return h('li', content)
  return h('li', { class: 'chat-md-task' }, [
    h('input', { type: 'checkbox', checked: !!item.checked, disabled: true, 'aria-label': t(item.checked ? 'ai.taskDone' : 'ai.taskTodo') }),
    h('span', content),
  ])
}

function cell(tag: 'th' | 'td', c: Tokens.TableCell) {
  return h(tag, { style: c.align && ALIGN.has(c.align) ? { textAlign: c.align } : undefined }, inline(c.tokens))
}

function blocks(tokens: Token[], tight = false): VNodeChild[] {
  return tokens.map((tok): VNodeChild => {
    switch (tok.type) {
      case 'space':
      case 'def':
        return null
      case 'paragraph':
        return tight ? inline(tok.tokens) : h('p', inline(tok.tokens))
      case 'text':
        return tok.tokens?.length ? inline(tok.tokens) : decodeEntities(tok.text)
      case 'heading':
        return h(HEADINGS[Math.min(Math.max(tok.depth, 1), 6) - 1], inline(tok.tokens))
      case 'hr':
        return h('hr')
      case 'blockquote':
        return h('blockquote', blocks(tok.tokens ?? []))
      case 'code':
        return codeBlock(tok as Tokens.Code)
      case 'list': {
        const list = tok as Tokens.List
        const start = list.ordered && typeof list.start === 'number' && list.start !== 1 ? list.start : undefined
        return h(list.ordered ? 'ol' : 'ul', { start }, list.items.map(listItem))
      }
      case 'table': {
        const table = tok as Tokens.Table
        return h('div', { class: 'chat-md-table', tabindex: 0 }, [h('table', [
          h('thead', [h('tr', table.header.map(c => cell('th', c)))]),
          h('tbody', table.rows.map(row => h('tr', row.map(c => cell('td', c))))),
        ])])
      }
      default:
        // 块级 HTML 与未知单元: 原文作为文字段落
        return h('p', { class: 'chat-md-raw' }, tok.raw.trim())
    }
  })
}

export default defineComponent({
  name: 'ChatMarkdownBody',
  props: {
    text: { type: String, required: true },
    /** 还在流式输出: 收起半截结构 */
    streaming: { type: Boolean as PropType<boolean>, default: false },
  },
  setup(props) {
    const source = computed(() => chatMarkdownSource(props.text, props.streaming))
    const tokens = computed(() => chatMarkdownTokens(source.value))
    return () => h('div', { class: 'chat-md' }, tokens.value
      ? blocks(tokens.value)
      : [h('p', { class: 'chat-md-raw' }, source.value)])
  },
})
