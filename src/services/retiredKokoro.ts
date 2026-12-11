/**
 * 离线语音 Kokoro 已从所有平台去掉 (2026-12-11 用户决定), 离线朗读只有本机语音 QwenTTS。
 * 设置里仍可能存着它 ('local'): 升级前的选择, 或旧版本导出的备份。
 * 这台设备提供本机语音就换成它 (模型没下载时朗读自己走在线, 见 tts.ts), 否则用在线语音。
 */
import type { SettingsState } from '../stores/settings'

type SavedTtsEngine = SettingsState['ttsEngine']
export type TtsEngine = Exclude<SavedTtsEngine, 'local'>

export function withoutKokoro(saved: SavedTtsEngine, qwenOffered: boolean): TtsEngine {
  if (saved !== 'local') return saved
  return qwenOffered ? 'qwen' : 'edge'
}
