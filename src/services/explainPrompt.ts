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
