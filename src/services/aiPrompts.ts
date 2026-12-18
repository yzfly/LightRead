/**
 * 读者自己存的提示词 (issue #34): 在「AI 服务」或 AI 对话里新建、改、删, 在对话里点一下就发给 AI。
 * 存在设置的 aiPrompts 里, 随设置同步 (整组按修改时间, 见 services/sync/settingsSync.ts)。
 * 纯函数, 测试见 scripts/test-ai-prompts.mjs; 界面: components/AiPromptList.vue、AiPromptEditor.vue、AiPromptChips.vue。
 */

export interface AiPrompt {
  /** 新建时生成, 不变 */
  id: string
  /** 对话里按钮上的字, 也是提问气泡里显示的话 */
  name: string
  /** 发给 AI 的话 */
  content: string
}

export const AI_PROMPT_NAME_MAX = 40
export const AI_PROMPT_CONTENT_MAX = 4000
/** 最多存多少条: 对话里一排按钮, 太多了也挑不过来 */
export const AI_PROMPTS_MAX = 50

export type AiPromptProblem = 'nameEmpty' | 'contentEmpty' | 'nameTooLong' | 'contentTooLong' | 'tooMany'

/** 编辑框里填的 */
export interface AiPromptDraft {
  name: string
  content: string
}

export function newAiPromptId(now = Date.now(), rand = Math.random()): string {
  return `p${now.toString(36)}${Math.floor(rand * 36 ** 4).toString(36).padStart(4, '0')}`
}

/** 保存前检查; 没问题返回 null。id 是正在改的那条 (新建时不给) */
export function aiPromptProblem(draft: AiPromptDraft, list: readonly AiPrompt[], id?: string): AiPromptProblem | null {
  const name = draft.name.trim()
  const content = draft.content.trim()
  if (!name) return 'nameEmpty'
  if (!content) return 'contentEmpty'
  if (name.length > AI_PROMPT_NAME_MAX) return 'nameTooLong'
  if (content.length > AI_PROMPT_CONTENT_MAX) return 'contentTooLong'
  if (!id && list.length >= AI_PROMPTS_MAX) return 'tooMany'
  return null
}

/** 存一条: 给了 id 且存在就原地改, 否则加在最后。返回新数组 (不改原来的) */
export function saveAiPrompt(list: readonly AiPrompt[], draft: AiPromptDraft, id?: string, makeId = newAiPromptId): AiPrompt[] {
  const value = { name: draft.name.trim(), content: draft.content.trim() }
  if (id && list.some(p => p.id === id)) return list.map(p => (p.id === id ? { id, ...value } : p))
  return [...list, { id: makeId(), ...value }]
}

export function removeAiPrompt(list: readonly AiPrompt[], id: string): AiPrompt[] {
  return list.filter(p => p.id !== id)
}

/** 挪一位 (delta 为 -1 上移、1 下移); 到头了不动 */
export function moveAiPrompt(list: readonly AiPrompt[], id: string, delta: -1 | 1): AiPrompt[] {
  const from = list.findIndex(p => p.id === id)
  const to = from + delta
  if (from < 0 || to < 0 || to >= list.length) return [...list]
  const next = [...list]
  ;[next[from], next[to]] = [next[to], next[from]]
  return next
}

/**
 * 从存档或同步来的值整理出能用的列表: 不是数组当空的, 丢掉缺名字 / 缺内容的,
 * 同一 id 只留第一条, 超长的截断, 超出条数的丢掉。
 */
export function normalizeAiPrompts(value: unknown): AiPrompt[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const out: AiPrompt[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const { id, name, content } = item as Record<string, unknown>
    if (typeof id !== 'string' || !id || seen.has(id)) continue
    if (typeof name !== 'string' || typeof content !== 'string') continue
    const n = name.trim().slice(0, AI_PROMPT_NAME_MAX)
    const c = content.trim().slice(0, AI_PROMPT_CONTENT_MAX)
    if (!n || !c) continue
    seen.add(id)
    out.push({ id, name: n, content: c })
    if (out.length >= AI_PROMPTS_MAX) break
  }
  return out
}
