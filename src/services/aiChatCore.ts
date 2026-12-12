/**
 * AI 助手的纯函数 (不依赖 Vue 与设置 store, 测试见 scripts/test-local-chat.mjs):
 * 这台设备现在由谁回答、能不能回答; 回答写到上限被截断时怎么认出来、怎么接着问。
 * 接到设置与本机模型状态上的是 services/ai.ts 的 aiState。
 */
import { LOCAL_AI_PROVIDER, type LocalChatStatus } from './localChatCore.ts'

/** 选了离线 AI 却用不了的原因 (见 LocalChatStatus) */
export type OfflineProblem = Exclude<LocalChatStatus, 'ready' | 'checking'>

export type AiState =
  /**
   * 能回答。service 是 AI 服务的编号 (离线 AI 是 local), online 表示问题会发到网上;
   * fallback: 离线 AI 没准备好, 读者选了这次运行里临时用内置 AI
   */
  | { kind: 'ready'; service: string; online: boolean; fallback: boolean }
  /** 正在问原生层本机模型的状态 (很快) */
  | { kind: 'checking' }
  /** 联网服务还没填好 (缺服务器地址、AI 名称或 API Key) */
  | { kind: 'setup' }
  /** 选了离线 AI, 现在用不了 */
  | { kind: 'offline'; problem: OfflineProblem }

export interface AiChoice {
  /** 这台设备选了离线 AI (settings.aiOffline) */
  offline: boolean
  /** 本机对话模型的状态 (没选离线 AI 时不看) */
  local: LocalChatStatus
  /** 这次运行里读者选了「临时用内置 AI」 */
  trialFallback: boolean
  /** 联网服务的设置 */
  cloud: { id: string; baseUrl: string; model: string; apiKey: string; needsKey: boolean }
}

/** 本机或回环地址 (Ollama 等装在这台电脑上的服务): 问题不出这台设备 */
export function isLocalAddress(url: string): boolean {
  return /^https?:\/\/(localhost|127(?:\.\d{1,3}){3}|\[::1\]|0\.0\.0\.0)(?::\d+)?(?:[/?#]|$)/i.test(url.trim())
}

export function resolveAiState(c: AiChoice): AiState {
  if (c.offline) {
    if (c.local === 'ready') return { kind: 'ready', service: LOCAL_AI_PROVIDER, online: false, fallback: false }
    if (c.local === 'checking') return { kind: 'checking' }
    if (c.trialFallback) return { kind: 'ready', service: 'trial', online: true, fallback: true }
    return { kind: 'offline', problem: c.local }
  }
  const { cloud } = c
  if (!cloud.baseUrl.trim() || !cloud.model.trim() || (cloud.needsKey && !cloud.apiKey.trim())) return { kind: 'setup' }
  return { kind: 'ready', service: cloud.id, online: !isLocalAddress(cloud.baseUrl), fallback: false }
}

type Translate = (key: string, params?: Record<string, string | number>) => string

/** 对话标题下的一行: 由谁回答、问题发不发到网上; 还没准备好时为空 (面板里另有说明) */
export function aiServiceLine(state: AiState, t: Translate): string {
  if (state.kind === 'checking') return t('ai.viaOffline', { name: t(`aiProvider.${LOCAL_AI_PROVIDER}`) })
  if (state.kind !== 'ready') return ''
  const name = t(`aiProvider.${state.service}`)
  if (state.fallback) return t('ai.viaTemp', { name })
  return t(state.online ? 'ai.viaOnline' : 'ai.viaOffline', { name })
}

/**
 * 本机模型的回答是不是写到上限被截断的 (原生层生成结束时报告的 token 数)。
 * 上限是 maxTokens 与上下文剩下的位置里小的那个; 读者自己停下的不算。
 */
export function localAnswerTruncated(stats: { tokens: number; promptTokens: number; cancelled: boolean }, maxTokens: number, nCtx: number): boolean {
  if (stats.cancelled) return false
  const limit = Math.min(maxTokens, nCtx - stats.promptTokens)
  return limit > 0 && stats.tokens >= limit
}

/** 「继续」时附上的断开处: 上下文小的本机模型可能已经装不下前面的整段回答 */
const CONTINUE_TAIL = 160

/** 回答被截断后点「继续」发给模型的话 (不显示在对话里) */
export function continueAnswerPrompt(answer: string, lang: 'zh' | 'en'): string {
  const text = answer.trimEnd()
  const tail = text.length > CONTINUE_TAIL ? `…${text.slice(-CONTINUE_TAIL)}` : text
  return lang === 'en'
    ? `Your previous answer was cut off here:\n"${tail}"\nContinue from exactly where it stopped. Do not repeat what you already wrote.`
    : `你上一条回答没写完，停在这里：\n「${tail}」\n请从停下的地方接着写，不要重复已经写过的内容。`
}
