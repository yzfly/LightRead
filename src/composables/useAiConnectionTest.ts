import { onBeforeUnmount, ref, watch } from 'vue'
import { useSettings } from '../stores/settings'
import { t } from '../i18n'
import { aiServiceId, chatStream, providerById } from '../services/ai'
import { DjError, streamDianjing } from '../services/dianjing/client'
import { dianjingErrorText } from '../services/dianjing/errorText'
import { explainAiError } from '../services/aiErrorCore'
import { redactUrls } from '../services/errorText'
import { LOCAL_AI_PROVIDER, stripThink } from '../services/localChatCore'

/** 点睛的试用正文: 够写出一两条标记, 又不费多少字 */
const SAMPLE = '[1.1] 机会成本是为了得到某种东西所必须放弃的东西。[1.2] 因此，做决策时要比较可供选择的行动方案的成本与收益。'
const DIANJING_SECONDS = 60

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
    settings.aiApiKey, settings.dianjing.disableThinking, settings.aiLocalModel, settings.httpProxy, settings.corsProxy], reset, { flush: 'sync' })
  onBeforeUnmount(reset)

  /** 对话能用不代表点睛能用 (要按格式输出, 推理模型还可能写不完): 自己的服务另测一次, 说清哪样能用 */
  async function testDianjing(signal: AbortSignal): Promise<string> {
    const provider = providerById(aiServiceId())
    if (provider.id === 'trial' || provider.id === LOCAL_AI_PROVIDER) return ''
    const own = new AbortController()
    const stop = () => own.abort()
    signal.addEventListener('abort', stop)
    const timeout = setTimeout(stop, DIANJING_SECONDS * 1000)
    try {
      await streamDianjing({ mode: 'mark', lang: 'zh', book: {}, text: SAMPLE }, {
        disableThinking: settings.dianjing.disableThinking,
        kind: 'own', baseUrl: settings.aiBaseUrl, model: settings.aiModel,
        apiKey: provider.needsKey || provider.id === 'custom' ? settings.aiApiKey : undefined,
      }, () => {}, own.signal)
      return t('settings.aiTestDianjingOk')
    } catch (e) {
      const msg = own.signal.aborted ? t('ai.errTimeout', { n: DIANJING_SECONDS })
        : dianjingErrorText(e instanceof DjError ? e : null, true)
      return t('settings.aiTestDianjingFailed', { msg })
    } finally {
      clearTimeout(timeout)
      signal.removeEventListener('abort', stop)
    }
  }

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
      const ok = t('settings.aiTestOk', { reply: reply.slice(0, 20) })
      aiTestResult.value = ok
      clearTimeout(timeout)
      const dianjing = await testDianjing(controller.signal)
      if (active !== controller) return
      if (dianjing) aiTestResult.value = ok + dianjing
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
