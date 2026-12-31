// 划词「AI 解读」: 默认要求 + 读者自定义的提示词 (设置里的 aiExplainPrompt)、设置页输入框的状态、浮卡放在哪
import { textLang } from '../i18n/locale.ts'

/** 自定义解读提示词里代表选中文字的占位符 */
export const EXPLAIN_TEXT_SLOT = '{text}'
/** 占位符的各种写法: 也认全角括号 ｛text｝、括号里带空格 { text }、大小写 */
const SLOT = /[{｛]{1,2}\s*text\s*[}｝]{1,2}/i
const SLOTS = new RegExp(SLOT.source, 'gi')

/** 提示词里写了占位符 (没写时选中的文字接在最后) */
export function hasExplainSlot(prompt: string): boolean {
  return SLOT.test(prompt)
}

/**
 * A saved prompt sent from the AI chat. The reader may have written {text} in it, as for「AI 解读」: put the
 * selected text there, or without one say what is meant instead, so that the bare placeholder never goes out.
 */
export function fillPromptSlot(prompt: string, selected: string, source: 'chapter' | 'chat' | 'none', lang: 'zh' | 'en'): string {
  const instead = lang === 'en'
    ? { chapter: '(the chapter text above)', chat: '(our conversation above)', none: '(the text I will send next)' }
    : { chapter: '（即上面的本章正文）', chat: '（即上面的对话）', none: '（即我接下来发的文字）' }
  return prompt.replace(SLOTS, () => selected || instead[source])
}

/** 划词解读默认的要求 (不含选中的文字) */
export function defaultExplainInstruction(lang: 'zh' | 'en'): string {
  return lang === 'en'
    ? 'Please explain this passage: its meaning, background, and any allusions or context worth knowing.'
    : '请解读下面这段文字: 含义、历史背景、涉及的人物或典故, 以及值得展开的知识点。'
}

/**
 * 划词解读的提问。custom 是读者在「AI 服务」里写的提示词 (空白即用默认):
 * 写了 {text} 就把选中的文字放在那里 (每一处都换, 选中的文字原样放进去), 没写就接在最后。
 */
export function explainPrompt(text: string, lang: 'zh' | 'en', custom = ''): string {
  const quoted = lang === 'en' ? `"${text}"` : `「${text}」`
  const instruction = custom.trim()
  if (hasExplainSlot(instruction)) return instruction.replace(SLOTS, () => text)
  return `${instruction || defaultExplainInstruction(lang)}\n\n${quoted}`
}

export function withInitialPrompt(base: string, initial = ''): string {
  const instructions = initial.trim()
  return instructions ? base + '\n\n' + instructions : base
}

export function explainQuestion(text: string, locale: string, custom: string, label: string) {
  const content = explainPrompt(text, textLang(locale), custom)
  return custom.trim() ? { content } : { content, label, quote: text }
}

// ---- 设置页的提示词输入框 (components/AiExplainPromptField.vue) ----

/** 要存进设置的提示词: 清空或和默认的那句一样都存成空, 表示用默认 */
export function explainPromptToSave(typed: string, fallback: string): string {
  const value = typed.trim()
  return value === '' || value === fallback.trim() ? '' : typed
}

/**
 * 输入框的状态: 框里的字 (draft) 与存下的设置 (saved) 分开。
 * 没改过时框里就是默认的那句; 输入途中删到一个字都不剩, 框里保持空的, 不会被默认的那句立刻填回来,
 * 离开输入框时还空着才显示默认的那句。
 */
export interface ExplainPromptBox {
  draft: string
  saved: string
  editing: boolean
}

export function explainPromptBox(saved: string, fallback: string): ExplainPromptBox {
  return { draft: saved.trim() ? saved : fallback, saved, editing: false }
}

/** 读者在框里打字 (或删字) */
export function typeExplainPrompt(typed: string, fallback: string): ExplainPromptBox {
  return { draft: typed, saved: explainPromptToSave(typed, fallback), editing: true }
}

/** 离开输入框 */
export function leaveExplainPrompt(box: ExplainPromptBox, fallback: string): ExplainPromptBox {
  return explainPromptBox(box.saved, fallback)
}

/** 设置从别处变了 (自己刚存的、同步来的、切换了语言): 正在输入时不动框里的字 */
export function syncExplainPrompt(box: ExplainPromptBox, saved: string, fallback: string): ExplainPromptBox {
  return box.editing ? { ...box, saved } : explainPromptBox(saved, fallback)
}

/** 划词翻译 / 解读浮卡的位置 (视口像素, 给 position: fixed 用) */
export interface CardPlacement {
  left: number
  top?: number
  bottom?: number
  maxHeight: number
}

/**
 * 浮卡放在哪: 选区下面放得下 (或比上面宽敞) 就放下面, 否则放上面、卡片往上长; 两边都很挤时贴屏幕底边。
 * 高度不超过屏幕的 maxRatio, 也不超过那一边剩下的空间 (写长了在卡片里滚动), 左右按卡片实际宽度留在屏幕里。
 * sel 是选区在视口里的上下边与锚点横坐标。
 */
export function placeSelectionCard(
  sel: { x: number; top: number; bottom: number },
  view: { width: number; height: number },
  cardWidth: number,
  maxRatio = 0.46,
): CardPlacement {
  const margin = 12
  const gap = 10
  const left = Math.max(margin, Math.min(sel.x - cardWidth / 2, view.width - cardWidth - margin))
  const want = Math.round(view.height * maxRatio)
  const below = view.height - margin - (sel.bottom + gap)
  const above = sel.top - gap - margin
  if (Math.max(below, above) < 160) return { left, bottom: margin, maxHeight: want }
  if (below >= want || below >= above) return { left, top: sel.bottom + gap, maxHeight: Math.min(want, below) }
  return { left, bottom: view.height - (sel.top - gap), maxHeight: Math.min(want, above) }
}
