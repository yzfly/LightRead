/**
 * AI 助手的纯函数 (不依赖 Vue 与设置 store, 测试见 scripts/test-local-chat.mjs):
 * 这台设备现在由谁回答、能不能回答。接到设置与本机模型状态上的是 services/ai.ts 的 aiState。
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
