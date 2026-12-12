// 划词「AI 解读」的提问: 默认要求 + 读者自定义的提示词 (设置里的 aiExplainPrompt)

/** 自定义解读提示词里代表选中文字的占位符 */
export const EXPLAIN_TEXT_SLOT = '{text}'

/** 划词解读默认的要求 (不含选中的文字) */
export function defaultExplainInstruction(lang: 'zh' | 'en'): string {
  return lang === 'en'
    ? 'Please explain this passage: its meaning, background, and any allusions or context worth knowing.'
    : '请解读下面这段文字: 含义、历史背景、涉及的人物或典故, 以及值得展开的知识点。'
}

/**
 * 划词解读的提问。custom 是读者在「AI 服务」里写的提示词 (空白即用默认):
 * 写了 {text} 就把选中的文字放在那里 (每一处都换), 没写就接在最后。
 */
export function explainPrompt(text: string, lang: 'zh' | 'en', custom = ''): string {
  const quoted = lang === 'en' ? `"${text}"` : `「${text}」`
  const instruction = custom.trim()
  if (instruction.includes(EXPLAIN_TEXT_SLOT)) return instruction.split(EXPLAIN_TEXT_SLOT).join(text)
  return `${instruction || defaultExplainInstruction(lang)}\n\n${quoted}`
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
