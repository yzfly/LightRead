/**
 * 两个阅读页 (桌面 views/ReaderView、App mobile/views/ReaderView) 共用的正文翻译接线 (services/bookTranslate.ts):
 * 模型状态 / 划词翻译的目标变了就刷新, 卸载时落盘; 控制器经 provide 交给排版面板里的翻译控件。
 * 另有设置页「数据」里已保存译文的统计与清除 (useSavedTranslations)。
 */
import { inject, onBeforeUnmount, onMounted, provide, ref, watch, type InjectionKey } from 'vue'
import { t } from '../i18n'
import { useSettings } from '../stores/settings'
import { toast } from '../services/toast'
import { askConfirm, deleteConfirmOptions } from '../services/confirm'
import { logEvent } from '../services/diagnostics'
import { localLlm, refreshLocalLlm } from '../services/localLlm'
import { humanizeDuration } from '../services/listenEta'
import { formatBytes } from '../services/bookInfoCore'
import { runActive } from '../services/bookTranslateCore'
import {
  apiTranslateOffer, bookEngineChoice, bookTranslateController, clearAllTranslations, savedTranslationStats,
  type BookTranslateController, type RunState,
} from '../services/bookTranslate'
import type { ChapterScope } from '../services/chapterScope'

const KEY: InjectionKey<BookTranslateController> = Symbol('bookTranslate')

export function useBookTranslate(host: { view: () => any; bookId: () => string | undefined; chapterScope?: () => ChapterScope | null }) {
  const settings = useSettings()
  const ctl = bookTranslateController({
    ...host,
    onError: () => {
      if (ctl.state.haltDetail) {
        toast(t('reader.translateApiHalted', { msg: ctl.state.haltDetail }), 'error')
        return
      }
      toast(t('reader.translateFailed'), 'error')
      // 闪退停用的模型要从原生层重新读一次状态, 面板上才出现「再试一次」
      void refreshLocalLlm()
    },
    confirmRun: ({ paragraphs, chars, scope }) => {
      const offer = apiTranslateOffer()
      return offer.kind === 'ready' ? askConfirm(t('reader.translateApiRunConfirm', { host: offer.host, n: paragraphs, chars: chars.toLocaleString() }), { title: t(scope === 'book' ? 'reader.translateBook' : 'reader.translateChapter'), confirmLabel: t('reader.translateBookStart') }) : Promise.resolve(false)
    },
    onDone: scope => toast(t(scope === 'book' ? 'reader.translateBookDoneToast' : 'reader.translateChapterDone'), 'success'),
    onUnavailable: () => toast(t('reader.translateUnavailable'), 'error'),
  })
  provide(KEY, ctl)
  if (ctl.wantsModel() && !localLlm.loaded) void refreshLocalLlm()
  // 模型下载好 / 删掉 / 闪退都重新决定 (显示方式由面板经控制器直接改)
  const engineKey = () => bookEngineChoice()?.key ?? ''
  watch(engineKey, () => { void ctl.refresh() }, { immediate: true })
  // 划词翻译的目标只决定还没翻过的书译成什么; 翻过的书按书记着, 不受影响
  watch(() => [settings.translateTarget, settings.language], () => ctl.inspect())
  watch(() => settings.bookTranslateChargingOnly, () => ctl.onPower())
  onBeforeUnmount(() => {
    if (runActive(ctl.state.run?.status)) toast(t(ctl.state.runScope === 'book' ? 'reader.translateBookLeaveToast' : 'reader.translateChapterLeaveToast'))
    ctl.destroy()
  })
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

/** 整本翻译的一行状态 (两个面板共用); 没译出来的段落另在「重试」那一行说 */
export function bookRunText(run: RunState | null, scope: 'book' | 'chapter' = 'book'): string {
  if (!run) return t(useSettings().bookTranslateEngine === 'api' ? 'reader.translateBookHintApi' : 'reader.translateBookHint')
  if (run.status === 'preparing') return t('reader.translateBookPreparing')
  if (run.status === 'done' && !run.total) return t(scope === 'book' ? 'reader.translateBookNothing' : 'reader.translateChapterNothing')
  const count = t('reader.translateBookProgress', { done: run.done, total: run.total })
  if (run.status === 'done') return run.failed ? count : t(scope === 'book' ? 'reader.translateBookDone' : 'reader.translateChapterDone')
  if (run.status === 'paused') {
    const why = run.reason === 'battery' ? 'reader.translateBookPausedBattery'
      : run.reason === 'charging' ? 'reader.translateBookPausedCharging'
        : run.reason === 'error' ? 'reader.translateBookPausedError'
          : run.reason === 'model' ? 'reader.translateBookPausedModel' : 'reader.translateBookPaused'
    return `${count} · ${t(why)}`
  }
  return run.eta === null ? count : `${count} · ${t('reader.translateBookLeft', { time: humanTime(run.eta) })}`
}

/** 安卓保活通知上的整本进度 (锁屏后接着翻时显示) */
export function bookRunNotice(run: RunState | null): string {
  if (!run?.total) return t('reader.translateBookNoticeStart')
  return t('reader.translateBookNotice', { pct: Math.floor((run.done / run.total) * 100) })
}

/** 设置 → 数据: 本机存的全部译文, 可一次清除 (连同各书的整本进度) */
export function useSavedTranslations() {
  const total = ref<{ count: number; bytes: number } | null>(null)
  const busy = ref(false)
  onMounted(async () => {
    try {
      total.value = await savedTranslationStats()
    } catch (e) {
      // 旧版原生层没有这条命令: 不显示这一行
      logEvent('warn', 'book-translate', 'stats failed', e)
    }
  })
  async function clear() {
    const s = total.value
    if (!s?.count || busy.value) return
    if (!(await askConfirm(t('reader.translateClearAllConfirm', { n: s.count, size: formatBytes(s.bytes) }), deleteConfirmOptions(t('reader.translateClearAll'))))) return
    busy.value = true
    try {
      await clearAllTranslations()
      total.value = { count: 0, bytes: 0 }
      toast(t('reader.translateClearedAll'), 'success')
    } catch (e) {
      logEvent('error', 'book-translate', 'clear all failed', e)
      toast(t('reader.translateDeleteFailed'), 'error')
    } finally {
      busy.value = false
    }
  }
  return { total, busy, clear }
}
