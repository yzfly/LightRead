/** 点睛失败时给读者看的话: 能说清原因就说原因, 自己的 AI 服务转述服务端的那句 (反馈 c76afcb3) */
import { t } from '../../i18n'
import { explainAiError } from '../aiErrorCore.ts'
import { redactUrls } from '../errorText.ts'
import type { DjErrorCode } from './client'

export function dianjingErrorText(error: { code: DjErrorCode; message: string } | null, ownService: boolean): string {
  switch (error?.code) {
    case 'config': return t('dianjing.statusConfig')
    case 'providerRate': return t('dianjing.providerRate')
    case 'format': return t('dianjing.badFormat')
    case 'thinking': return t('dianjing.thinkingLimit')
    case 'auth': return t('dianjing.statusAuth')
  }
  if (!error || !ownService) return t('dianjing.statusError')
  const info = explainAiError(error)
  const reason = info.key ? t(info.key, info.params) : redactUrls(info.detail)
  // 网关的错误页是整页 HTML, 不给读者看
  return reason && !/<\w/.test(reason) ? t('dianjing.statusErrorWhy', { msg: reason }) : t('dianjing.statusError')
}
