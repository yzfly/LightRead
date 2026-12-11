/**
 * 两个阅读页 (桌面 views/ReaderView、App mobile/views/ReaderView) 共用的正文翻译接线 (services/bookTranslate.ts):
 * 设置 / 模型状态变了就刷新, 卸载时落盘; 控制器经 provide 交给排版面板里的翻译控件。
 */
import { inject, onBeforeUnmount, provide, watch, type InjectionKey } from 'vue'
import { t } from '../i18n'
import { useSettings } from '../stores/settings'
import { toast } from '../services/toast'
import { localLlm, refreshLocalLlm } from '../services/localLlm'
import { humanizeDuration } from '../services/listenEta'
import { bookModelChoice, bookTranslateController, type BookTranslateController, type RunState } from '../services/bookTranslate'

const KEY: InjectionKey<BookTranslateController> = Symbol('bookTranslate')

export function useBookTranslate(host: { view: () => any; bookId: () => string | undefined }) {
  const settings = useSettings()
  const ctl = bookTranslateController({
    ...host,
    onError: () => toast(t('reader.translateFailed'), 'error'),
    onDone: () => toast(t('reader.translateBookDoneToast'), 'success'),
    onUnavailable: () => toast(t('reader.translateUnavailable'), 'error'),
  })
  provide(KEY, ctl)
  if (settings.bookTranslate !== 'off' && !localLlm.loaded) void refreshLocalLlm()
  // 显示方式、模型下载好 / 删掉 / 闪退都重新决定
  const engineKey = () => {
    const c = bookModelChoice()
    return c ? `${c.model.id}:${c.formatting}` : ''
  }
  watch(() => [settings.bookTranslate, engineKey()], () => { void ctl.refresh() }, { immediate: true })
  watch(() => [settings.translateTarget, settings.language], () => ctl.reset())
  watch(() => settings.bookTranslateChargingOnly, () => ctl.onPower())
  onBeforeUnmount(() => ctl.destroy())
  return ctl
}

/** 排版面板里取阅读页的翻译控制器 (别处用面板时为 undefined) */
export function useBookTranslateControls(): BookTranslateController | undefined {
  return inject(KEY, undefined)
}

function humanTime(seconds: number) {
  const d = humanizeDuration(seconds)
  if (d.kind === 'lessThanMinute') return t('tts.lessThanMinute')
  if (d.kind === 'minutes') return t('tts.aboutMinutes', { n: d.m })
  if (d.kind === 'hours') return t('tts.aboutHours', { n: d.h })
  return t('tts.aboutHoursMinutes', { h: d.h, m: d.m })
}

/** 整本翻译的一行状态 (两个面板共用) */
export function bookRunText(run: RunState | null): string {
  if (!run) return t('reader.translateBookHint')
  if (run.status === 'preparing') return t('reader.translateBookPreparing')
  const count = t('reader.translateBookProgress', { done: run.done, total: run.total })
  if (run.status === 'done') return run.failed ? `${t('reader.translateBookDone')} · ${t('reader.translateBookFailedSegs', { n: run.failed })}` : t('reader.translateBookDone')
  if (run.status === 'paused') {
    const why = run.reason === 'battery' ? 'reader.translateBookPausedBattery'
      : run.reason === 'charging' ? 'reader.translateBookPausedCharging'
        : run.reason === 'error' ? 'reader.translateBookPausedError' : 'reader.translateBookPaused'
    return `${count} · ${t(why)}`
  }
  return run.eta === null ? count : `${count} · ${t('reader.translateBookLeft', { time: humanTime(run.eta) })}`
}
