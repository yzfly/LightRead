/**
 * App 阅读页的 AI 对话状态: 一问一答的轮次, 流式写入、停止、重新回答、清空。
 * 状态挂在阅读页上 (面板关掉再打开对话还在); 界面在 components/AiChatPanel.vue。
 */
import { computed, ref } from 'vue'
import { chatStream, type AiMessage } from '../../services/ai.ts'
import { stripThink } from '../../services/localChatCore.ts'
import { aiErrorText } from '../../services/aiErrorCore.ts'
import { t } from '../../i18n/index.ts'

export type ChatTurn =
  | {
      id: number
      role: 'user'
      /** 发给模型的原文 */
      content: string
      /** 气泡里显示的话 (划词解读时是「解读这段文字」, 原文太长不适合整段显示) */
      label?: string
      /** 引用的正文 (划词解读时选中的那段) */
      quote?: string
    }
  | {
      id: number
      role: 'assistant'
      content: string
      status: 'streaming' | 'done' | 'stopped' | 'error'
      error?: string
    }

export type AssistantTurn = Extract<ChatTurn, { role: 'assistant' }>

/** 只带最近 8 轮, 控制上下文长度 */
const HISTORY_TURNS = 16

export function useReaderChat(systemPrompt: () => string) {
  const turns = ref<ChatTurn[]>([])
  const streaming = computed(() => {
    const last = turns.value[turns.value.length - 1]
    return last?.role === 'assistant' && last.status === 'streaming'
  })
  let nextId = 1
  let controller: AbortController | null = null

  async function answer() {
    const history: AiMessage[] = [
      { role: 'system', content: systemPrompt() },
      ...turns.value
        .filter(turn => turn.role === 'user' || (turn.status !== 'error' && turn.content))
        .slice(-HISTORY_TURNS)
        .map(turn => ({ role: turn.role, content: turn.role === 'assistant' ? stripThink(turn.content) : turn.content })),
    ]
    turns.value.push({ id: nextId++, role: 'assistant', content: '', status: 'streaming' })
    // 取响应式代理, 之后的写入才会触发界面更新
    const reply = turns.value[turns.value.length - 1] as AssistantTurn
    const own = (controller = new AbortController())
    try {
      for await (const delta of chatStream(history, own.signal)) {
        if (own.signal.aborted) return
        reply.content += delta
      }
      if (own.signal.aborted) return
      reply.content = stripThink(reply.content)
      if (!reply.content.trim()) {
        reply.status = 'error'
        reply.error = t('ai.emptyReply')
      } else reply.status = 'done'
    } catch (e: any) {
      if (own.signal.aborted) return
      reply.status = 'error'
      reply.error = aiErrorText(e, t)
    } finally {
      if (controller === own) controller = null
    }
  }

  /** 提问; 正在回答时不接新问题 */
  function ask(content: string, extra: { label?: string; quote?: string } = {}) {
    const text = content.trim()
    if (!text || streaming.value) return
    turns.value.push({ id: nextId++, role: 'user', content: text, ...extra })
    void answer()
  }

  /** 停止: 已经写出来的部分留着 */
  function stop() {
    const last = turns.value[turns.value.length - 1]
    controller?.abort()
    controller = null
    if (last?.role === 'assistant' && last.status === 'streaming') {
      last.content = stripThink(last.content)
      last.status = last.content.trim() ? 'stopped' : 'error'
      if (last.status === 'error') last.error = t('ai.stoppedEmpty')
    }
  }

  /** 重新回答最后一个问题 */
  function regenerate() {
    if (streaming.value) return
    const last = turns.value[turns.value.length - 1]
    if (last?.role !== 'assistant') return
    turns.value.pop()
    void answer()
  }

  function clear() {
    controller?.abort()
    controller = null
    turns.value = []
  }

  return { turns, streaming, ask, stop, regenerate, clear }
}

export type ReaderChat = ReturnType<typeof useReaderChat>
