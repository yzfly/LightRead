/**
 * 阅读页的 AI 对话 (桌面与 App 共用; 界面: App 的 mobile/components/AiChatPanel.vue, 桌面 views/ReaderView.vue 的 AI 面板)。
 * - 一问一答的轮次: 流式写入、停止、重新回答、写到长度上限被截断时「继续」、清空。
 * - 每本书一份, 放在模块里: 关掉面板、离开阅读页再回到这本书, 对话都还在 (只留最近几本书, 不存盘)。
 * - 离开阅读页时停下正在写的回答: 本机模型同一时间只做一件事, 正文翻译在等它。
 * - 正在回答时又问 (划词「AI 解读」、点睛「展开」): 停下当前的回答, 问新的, 不再把新问题丢掉。
 * - AI 还没准备好 (离线 AI 没下载、闪退后停用, 联网服务没填好): 问题先存着, 准备好了自动发出。
 */
import { textLang } from '../i18n/locale.ts'
import { computed, onBeforeUnmount, reactive, toRef, watch } from 'vue'
import { aiSession, aiState, chatStream, type AiMessage } from '../services/ai.ts'
import { fillPromptSlot, hasExplainSlot, withInitialPrompt } from '../services/explainPrompt.ts'
import { continueAnswerPrompt } from '../services/aiChatCore.ts'
import type { AiPrompt } from '../services/aiPrompts.ts'
import { chapterPrompt, type ChapterMaterial, type PromptAttachment } from '../services/promptChapter.ts'
import { chatCharBudget, LOCAL_CHAT_MAX_TOKENS, LOCAL_AI_PROVIDER, stripThink } from '../services/localChatCore.ts'
import { localLlm, localChatCold, retryLocalChat } from '../services/localLlm.ts'
import { aiErrorText } from '../services/aiErrorCore.ts'
import { toast } from '../services/toast.ts'
import type { SpokenTurn } from '../services/voiceChatCore.ts'
import { useSettings } from '../stores/settings.ts'
import { t } from '../i18n/index.ts'

export interface UserTurn {
  id: number
  role: 'user'
  /** 发给模型的原文 */
  content: string
  /** 气泡里显示的话 (划词解读时是「解读这段文字」, 提示词加原文太长, 不适合整段显示) */
  label?: string
  /** 引用的正文 (划词解读时选中的那段) */
  quote?: string
  saved?: boolean
  /** A saved prompt: what of the chapter went along with it */
  attached?: PromptAttachment
}

export interface AssistantTurn {
  id: number
  role: 'assistant'
  content: string
  status: 'streaming' | 'done' | 'stopped' | 'error'
  /** 出错的原因; 「继续」失败时也记在这里, 回答本身照旧 done */
  error?: string
  /** 写到长度上限被截断了, 可以「继续」 */
  truncated?: boolean
  /** 本机模型还在加载, 一个字都还没出 */
  loading?: boolean
}

export type ChatTurn = UserTurn | AssistantTurn

/** 还没发出去的问题: AI 准备好了再发 */
export type PendingAsk = Pick<UserTurn, 'content' | 'label' | 'quote'>

interface BookChat {
  turns: ChatTurn[]
  pending: PendingAsk | null
  nextId: number
}

/** 只带最近 8 轮, 控制上下文长度 */
const HISTORY_TURNS = 16
/** 记着最近几本书的对话 */
const KEEP_BOOKS = 8
// 非书籍对话用 symbol 隔离，避免和导入的书籍 ID 相撞。
type ChatId = string | symbol
const chats = new Map<ChatId, BookChat>()

function bookChat(bookId: ChatId): BookChat {
  const chat = chats.get(bookId) ?? reactive<BookChat>({ turns: [], pending: null, nextId: 1 })
  // 最近打开的排到最后, 超出的从最早的丢
  chats.delete(bookId)
  chats.set(bookId, chat)
  for (const id of chats.keys()) {
    if (chats.size <= KEEP_BOOKS) break
    chats.delete(id)
  }
  return chat
}

export function useReaderChat(
  bookId: ChatId, systemPrompt: () => string, respond: typeof chatStream = chatStream,
  chapter?: (signal: AbortSignal) => Promise<ChapterMaterial | null>,
) {
  const settings = useSettings()
  const chat = bookChat(bookId)
  const turns = toRef(chat, 'turns')
  const pending = toRef(chat, 'pending')
  /** 由谁回答、能不能回答 (services/ai.ts 的 aiState) */
  const state = computed(() => aiState())
  const streaming = computed(() => {
    const last = chat.turns[chat.turns.length - 1]
    return last?.role === 'assistant' && last.status === 'streaming'
  })
  let controller: AbortController | null = null

  /** 发给模型的历史: 系统提示 + 最近几轮 (出错、空的回答不带) */
  function history(): AiMessage[] {
    return [
      { role: 'system', content: withInitialPrompt(systemPrompt(), settings.aiInitialPrompt) },
      ...chat.turns
        .filter(turn => turn.role === 'user' || (turn.status !== 'error' && turn.content))
        .slice(-HISTORY_TURNS)
        .map(turn => ({ role: turn.role, content: turn.role === 'assistant' ? stripThink(turn.content) : turn.content })),
    ]
  }

  /** 写一条新回答; 给了 cont 就是「继续」: 让模型从断开处接着写, 接在这条回答后面 */
  async function answer(cont?: AssistantTurn) {
    const question = chat.turns.at(cont ? -2 : -1)
    let reply: AssistantTurn
    let messages: AiMessage[]
    if (cont) {
      reply = cont
      messages = [...history(), { role: 'user', content: continueAnswerPrompt(stripThink(cont.content), textLang(settings.language)) }]
      reply.status = 'streaming'
      reply.truncated = false
      reply.error = undefined
    } else {
      messages = history()
      chat.turns.push({ id: chat.nextId++, role: 'assistant', content: '', status: 'streaming' })
      // 取响应式代理, 之后的写入才会触发界面更新
      reply = chat.turns[chat.turns.length - 1] as AssistantTurn
    }
    const now = state.value
    reply.loading = now.kind === 'ready' && now.service === LOCAL_AI_PROVIDER && localChatCold()
    const own = (controller = new AbortController())
    let truncated = false
    try {
      // Read on demand. Keep the attachment out of turns, pending asks and spoken history.
      if (question?.role === 'user' && question.saved && chapter) {
        if (cont) {
          messages = [messages[0], ...messages.slice(-3)]
        } else {
          const source = await chapter(own.signal)
          if (own.signal.aborted) return
          if (!source || now !== state.value || now.kind !== 'ready') {
            stop()
            return
          }
          const budget = now.service === LOCAL_AI_PROVIDER
            ? chatCharBudget(localLlm.chatCtx, LOCAL_CHAT_MAX_TOKENS) : undefined
          const prompt = chapterPrompt(messages[0].content, question.content, source, textLang(settings.language), budget)
          messages = prompt.messages
          question.attached = prompt.attached
        }
      }
      for await (const delta of respond(messages, own.signal, { onDone: info => { truncated = info.truncated } })) {
        if (own.signal.aborted) return
        reply.loading = false
        reply.content += delta
      }
      if (own.signal.aborted) return
      reply.content = stripThink(reply.content)
      if (!reply.content.trim()) {
        reply.status = 'error'
        reply.error = t('ai.emptyReply')
      } else {
        reply.status = 'done'
        reply.truncated = truncated
      }
    } catch (e) {
      if (own.signal.aborted) return
      reply.content = stripThink(reply.content)
      if (cont && reply.content.trim()) {
        // 接着写没成功: 已有的回答留着, 还能再点「继续」
        reply.status = 'done'
        reply.truncated = true
        reply.error = aiErrorText(e, t)
      } else {
        reply.status = 'error'
        reply.error = aiErrorText(e, t)
      }
    } finally {
      reply.loading = false
      if (controller === own) controller = null
    }
  }

  /** 停止: 已经写出来的部分留着 */
  function stop() {
    const last = chat.turns[chat.turns.length - 1]
    controller?.abort()
    controller = null
    if (last?.role === 'assistant' && last.status === 'streaming') {
      last.loading = false
      last.content = stripThink(last.content)
      last.status = last.content.trim() ? 'stopped' : 'error'
      if (last.status === 'error') last.error = t('ai.stoppedEmpty')
    }
  }

  /** 提问。正在回答时先停下那个回答; AI 还没准备好时先存着, 准备好了再发 */
  function ask(content: string, extra: { label?: string; quote?: string } = {}) {
    const text = content.trim()
    if (!text) return
    if (streaming.value) stop()
    if (state.value.kind !== 'ready') {
      chat.pending = { content: text, ...extra }
      return
    }
    chat.turns.push({ id: chat.nextId++, role: 'user', content: text, ...extra })
    void answer()
  }

  /** selected: text selected in the book at this moment, for a prompt that says {text} */
  function askSaved(prompt: AiPrompt, selected = '') {
    const quote = hasExplainSlot(prompt.content) ? selected.trim() : ''
    const content = fillPromptSlot(prompt.content, quote, chapter ? 'chapter' : chat.turns.length ? 'chat' : 'none', textLang(settings.language))
    const extra = { label: prompt.name, ...(quote && { quote }) }
    if (!chapter) return ask(content, extra)
    // Never queue a reader attachment for automatic delivery to a later service.
    if (streaming.value || state.value.kind !== 'ready') return
    chat.turns.push({ id: chat.nextId++, role: 'user', content, ...extra, saved: true })
    void answer()
  }

  /** 重新回答最后一个问题 */
  function regenerate() {
    if (streaming.value) return
    const last = chat.turns[chat.turns.length - 1]
    if (last?.role !== 'assistant') return
    chat.turns.pop()
    void answer()
  }

  /** 回答写到上限被截断了: 接着写 */
  function continueAnswer() {
    const last = chat.turns[chat.turns.length - 1]
    if (streaming.value || last?.role !== 'assistant' || !last.truncated) return
    void answer(last)
  }

  function clear() {
    controller?.abort()
    controller = null
    chat.turns = []
    chat.pending = null
  }

  /** 离线 AI 用不了时, 这次运行里先用内置 AI (联网) 回答; 不改设置 */
  function useTrialForNow() {
    aiSession.trialFallback = true
  }

  /** 离线 AI 因闪退停用后再试一次 */
  async function retryOffline() {
    try {
      await retryLocalChat()
    } catch (e) {
      toast(aiErrorText(e, t), 'error')
    }
  }

  /** 存着的问题: AI 已经准备好就发出去 */
  function flushPending() {
    if (state.value.kind !== 'ready' || !chat.pending) return
    const { content, ...extra } = chat.pending
    chat.pending = null
    ask(content, extra)
  }

  /** What was said in a voice conversation joins the chat, so that both can go on from it */
  function addSpoken(spoken: readonly SpokenTurn[]) {
    for (const { role, text } of spoken) {
      chat.turns.push(role === 'user' ? { id: chat.nextId++, role, content: text } : { id: chat.nextId++, role, content: text, status: 'done' })
    }
  }
  const spokenHistory = (): SpokenTurn[] => history().slice(1).map(m => ({ role: m.role as SpokenTurn['role'], text: m.content }))
  const system = () => history()[0].content

  // 上一次离开时没收好的回答 (不应发生): 当作已停止
  if (streaming.value) stop()

  // 在对话里变成能用了 (点了「临时用内置 AI」、再试一次成功、刚问过原生层 …): 把存着的问题发出去。
  // 下载模型要去设置页, 回来时阅读页是新的一页, 存着的问题等读者打开对话 (flushPending) 再发, 那时书名等也都有了
  watch(() => state.value.kind === 'ready', flushPending)

  // 离线 AI 能用了就不再临时用内置 AI: 之后离线 AI 再出问题, 读者还能看到说明, 而不是悄悄改成联网
  watch(() => state.value.kind === 'ready' && state.value.service === LOCAL_AI_PROVIDER, local => {
    if (local) aiSession.trialFallback = false
  })

  // 离开阅读页: 停下正在写的回答 (对话留在模块里, 回到这本书还在)
  onBeforeUnmount(stop)

  return { turns, pending, state, streaming, ask, askSaved, stop, regenerate, continueAnswer, clear, useTrialForNow, retryOffline, flushPending, addSpoken, spokenHistory, system }
}

export type ReaderChat = ReturnType<typeof useReaderChat>
