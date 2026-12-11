/**
 * 听书面板「音色」入口上的一行字:「音色名 · 来源」(阅读页与论文阅读页共用)。
 * 本机语音还不能用时如实显示正在代读的在线音色, 打开选择面板会说明原因。
 */
import { computed } from 'vue'
import { t } from '../../i18n'
import { useSettings } from '../../stores/settings'
import { DEFAULT_EDGE_VOICE, EDGE_VOICES, edgeAvailable } from '../../services/edgeTts'
import { KOKORO_VOICES, DEFAULT_KOKORO_SID } from '../../services/kokoroVoices'
import { voicesOf } from '../../services/cloudTts'
import { localVoiceReady } from '../../services/localLlm'
import { kokoroVoiceRow } from '../../services/voicePicker'

export function useVoiceSummary() {
  const settings = useSettings()
  return computed(() => {
    if (!edgeAvailable()) return settings.ttsVoice || t('tts.autoVoice')
    const edgeName = () => (EDGE_VOICES.find(v => v.id === settings.edgeVoice) ?? EDGE_VOICES.find(v => v.id === DEFAULT_EDGE_VOICE))!.label.split(' · ')[0]
    switch (settings.ttsEngine) {
      case 'system': return `${settings.ttsVoice || t('tts.autoVoice')} · ${t('tts.tabSystem')}`
      case 'cloud': {
        const id = settings.cloudTtsProvider === 'doubao' ? settings.doubaoVoice : settings.minimaxVoice
        return `${voicesOf(settings.cloudTtsProvider).find(v => v.id === id)?.label ?? (id || t('tts.cloudVoiceCustom'))} · ${t('tts.tabCloud')}`
      }
      case 'qwen':
        return localVoiceReady() ? `${t(`localVoice.${settings.qwenVoice}`)} · ${t('tts.tabQwen')}` : `${edgeName()} · ${t('tts.tabEdge')}`
      case 'local': {
        const voice = KOKORO_VOICES.find(v => v.sid === settings.localVoiceId) ?? KOKORO_VOICES[DEFAULT_KOKORO_SID]
        const labels = { female: t('tts.cloudGroupFemale'), male: t('tts.cloudGroupMale'), zh: t('tts.kokoroZh'), us: t('tts.kokoroUs'), uk: t('tts.kokoroUk') }
        return `${kokoroVoiceRow(voice, DEFAULT_KOKORO_SID, labels).name} · ${t('tts.tabLocal')}`
      }
      default: return `${edgeName()} · ${t('tts.tabEdge')}`
    }
  })
}
