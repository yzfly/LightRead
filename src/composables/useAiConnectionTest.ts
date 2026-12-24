import { onBeforeUnmount, ref, watch } from 'vue'
import { useSettings } from '../stores/settings'
import { t } from '../i18n'
import { chatStream } from '../services/ai'
import { explainAiError } from '../services/aiErrorCore'
import { redactUrls } from '../services/errorText'
import { stripThink } from '../services/localChatCore'

export function useAiConnectionTest() {
  const settings = useSettings()
  const aiTesting = ref(false)
  const aiTestResult = ref('')
  const aiTestFailed = ref(false)
  let active: AbortController | null = null

  function reset() {
    active?.abort()
    active = null
    aiTesting.value = false
    aiTestResult.value = ''
  }
  watch(() => [settings.aiProvider, settings.aiOffline, settings.aiBaseUrl, settings.aiModel,
    settings.aiApiKey, settings.aiLocalModel, settings.httpProxy, settings.corsProxy], reset, { flush: 'sync' })
  onBeforeUnmount(reset)

  async function testAi() {
    if (active) return
    const controller = active = new AbortController()
    aiTesting.value = true
    aiTestResult.value = ''
    const seconds = settings.aiOffline ? 90 : 20
    const timeout = setTimeout(() => {
      if (active !== controller) return
      reset()
      aiTestFailed.value = true
      aiTestResult.value = t('ai.errTimeout', { n: seconds })
    }, seconds * 1000)
    try {
      let got = ''
      for await (const delta of chatStream([
        { role: 'system', content: 'You are a reading assistant.' },
        { role: 'user', content: '请只回复 OK' },
      ], controller.signal)) {
        got += delta
      }
      if (active !== controller) return
      const reply = stripThink(got).trim()
      if (!reply) throw new Error(t('ai.emptyReply'))
      aiTestFailed.value = false
      aiTestResult.value = t('settings.aiTestOk', { reply: reply.slice(0, 20) })
    } catch (e) {
      if (active !== controller) return
      const info = explainAiError(e)
      aiTestFailed.value = true
      aiTestResult.value = info.key ? t(info.key, info.params) : t('settings.aiTestFailed', { msg: redactUrls(info.detail) })
    } finally {
      clearTimeout(timeout)
      if (active === controller) {
        active = null
        aiTesting.value = false
      }
    }
  }
  return { aiTesting, aiTestResult, aiTestFailed, testAi }
}
