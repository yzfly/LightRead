<script setup lang="ts">
import ReaderOptions from '../../components/ReaderOptions.vue'
import { bookLayout } from '../../services/bookTypography'
import AppSelect from '../../components/AppSelect.vue'
import AppSwitch from '../../components/AppSwitch.vue'
import ReaderSegment from '../../components/ReaderSegment.vue'
import FontCatalog from './FontCatalog.vue'
import FontDownloadOffer from '../../components/FontDownloadOffer.vue'
/**
 * 「排版」面板 (docs/reader-panels.md §3.1): 书页长什么样 —— 字和颜色的值只在这里调。
 * 桌面为顶栏下的浮层卡片, 手机为底部抽屉 (遮罩由 ReaderView 的 sheet-scrim 提供)。
 *   文字 (字号 / 行距 / 边距 / 字体; 更多: 字距 / 对齐 / 导入字体)
 *   配色 (主题 / 调暗)
 *   页面 (翻页方式 / 分栏 / 手机竖握 / 进度显示)
 * 版式在这里设置; 带读的开始、暂停与退出在「模式」中操作。
 * 「模式」里的场景 (夜读、大字…) 只是一键套用这里的值, 本面板顶部提示哪些场景开着, 可跳去管理。
 * e2e 依赖: .theme-btn (5 个, 第 3 个护眼绿)、翻页方式与分栏按钮。
 */
import { computed, nextTick, onMounted, ref } from 'vue'
import { t } from '../../i18n/index.ts'
import { MQ, useMediaQuery } from '../../composables/useMediaQuery.ts'
import { useSettings, type ReaderPrefs } from '../../stores/settings.ts'
import { READER_THEME_CHOICES, FONT_FAMILIES } from '../services/readerTheme.ts'
import { listSystemFonts } from '../../services/fonts.ts'
import { importLocalFont } from '../services/localFonts.ts'
import { installFontResource, missingReaderFont } from '../services/fontResources.ts'
import { isTauri } from '../../storage/types.ts'
import { DIM_MAX } from '../../services/readingModes/eyeCare.ts'
import { volumeKeysSupported } from '../../services/systemBars.ts'
import LocalModelPack from '../../components/LocalModelPack.vue'
import { clearLocalLlmCrash, refreshLocalLlm } from '../../services/localLlm.ts'
import { langName } from '../../services/translateCore.ts'
import { toast } from '../../services/toast.ts'
import { BOOK_LANGS, BOOK_TRANSLATE_MODEL, TRANSLATE_VIEWS, type TranslateView } from '../../services/bookTranslateCore.ts'
import { apiTranslateOffer, bookTranslateOffer } from '../../services/bookTranslate.ts'
import BookTranslateEngine from '../../components/BookTranslateEngine.vue'
import { bookRunText, useBookTranslateControls } from '../../composables/useBookTranslate.ts'
import type { ReadingModes } from '../composables/useReadingModes.ts'

export type TypographySection = 'text' | 'color' | 'page'

const props = defineProps<{
  modes: ReadingModes
  /** 生效的排版方式 (竖屏锁定时为滚动) */
  effectiveFlow: 'paginated' | 'scrolled'
  /** 固定版式 (漫画 / 版式 EPUB) */
  fixedLayout: boolean
  /** 竖屏单栏滚动锁定生效中 */
  portraitLocked: boolean
  /** 带读 (歌词) 临时改成了单栏滚动, 结束后恢复保存的版式 */
  modeLocked?: boolean
  /** 打开时滚到这个分区 (从「模式」的「在排版里微调」跳来) */
  focus?: TypographySection | null
}>()

const emit = defineEmits<{
  close: []
  /** 打开「模式」面板管理场景 */
  'open-modes': []
}>()

const settings = useSettings()
/** 只有新版安卓原生壳能接管音量键 */
const volumeKeys = volumeKeysSupported()
const fontCatalogOpen = ref(false)
// 读生效值、写显式偏好: 即使选中了当前默认值也记为手动选择。
const reader = new Proxy({} as ReaderPrefs, {
  get: (_, key: keyof ReaderPrefs) => settings.readerPrefs[key],
  set: (_, key: keyof ReaderPrefs, value) => { settings.setReaderPreference(key, value); return true },
})
const desktop = isTauri()
const touch = useMediaQuery(MQ.touch)
const root = ref<HTMLElement>()
// 固定版式 (漫画 / PDF 式 EPUB) 改不了文字, 只留页面与配色
const sections = computed<TypographySection[]>(() => props.fixedLayout ? ['page', 'color'] : ['text', 'color', 'page'])
const picked = ref<TypographySection | null>(props.focus ?? null)
const activeSection = computed(() => picked.value && sections.value.includes(picked.value) ? picked.value : sections.value[0]!)
function selectSection(section: TypographySection) { picked.value = section; if (root.value) root.value.scrollTop = 0 }
function onTabKey(event: KeyboardEvent) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  const i = sections.value.indexOf(activeSection.value)
  const count = sections.value.length
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : (i + (event.key === 'ArrowRight' ? 1 : count - 1)) % count
  selectSection(sections.value[next]!)
  nextTick(() => root.value?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')?.focus())
}

const THEME_LABEL_KEYS: Record<string, string> = {
  light: 'reader.themeLight', sepia: 'reader.themeSepia', green: 'reader.themeGreen', dark: 'reader.themeDark', auto: 'reader.themeAuto',
}
const themeLabel = (name: string) => (THEME_LABEL_KEYS[name] ? t(THEME_LABEL_KEYS[name]) : name)

const choices = <T extends string | boolean>(...pairs: [T, string][]) => computed(() => pairs.map(([value, key]) => ({ value, label: t(key) })))
const WRITING = choices<ReaderPrefs['writingMode']>(['original', 'reader.writingOriginal'], ['horizontal', 'reader.writingHorizontal'], ['vertical', 'layout.vertical'])
const indentEnabled = computed({
  get: () => reader.firstLineIndent === 'two',
  set: (enabled: boolean) => { reader.firstLineIndent = enabled ? 'two' : 'none' },
})
const JUSTIFY = choices<boolean>([true, 'reader.justifyOn'], [false, 'reader.justifyOff'])
const SPREADS = choices<ReaderPrefs['comicSpread']>(['original', 'reader.writingOriginal'], ['single', 'reader.comicSingle'], ['double', 'reader.comicDouble'])
const DIRECTIONS = choices<ReaderPrefs['comicDirection']>(['original', 'reader.writingOriginal'], ['ltr', 'reader.comicLtr'], ['rtl', 'reader.comicRtl'])
const PROGRESS = choices<ReaderPrefs['progressDisplay']>(['both', 'reader.progressBoth'], ['page', 'reader.progressPage'], ['percent', 'reader.progressPercent'])
const ZH = choices<typeof settings.zhConvert>(['off', 'reader.zhConvertOff'], ['t2s', 'reader.zhConvertT2s'], ['s2t', 'reader.zhConvertS2t'])

// ---- 文字 ----
function setFontSize(raw: string | number) {
  const n = Math.round(Number(raw))
  if (!Number.isFinite(n)) return
  reader.fontSize = Math.min(64, Math.max(8, n))
}

// 系统字体只枚举一次 (桌面版)
const systemFonts = sharedSystemFonts
async function loadSystemFonts() {
  if (!desktop || systemFonts.value.length || systemFontsLoading) return
  systemFontsLoading = true
  try {
    systemFonts.value = await listSystemFonts()
  } catch { /* 枚举失败不影响预设字体 */ } finally {
    systemFontsLoading = false
  }
}

const importFont = () => importLocalFont(settings)

// 宋体 / 楷体预设的字体按需下载: 选中了还没下载 (包括升级前就选着的) 时就地提示, 下载完正文自动换上
const missingFont = computed(() => missingReaderFont(settings, reader.fontFamily))
function installMissingFont(signal: AbortSignal, progress: (fraction: number) => void) {
  const missing = missingFont.value
  return missing ? installFontResource(settings, missing.resource, signal, progress) : Promise.resolve()
}

function onLetterSpacing(e: Event) {
  const n = Number((e.target as HTMLInputElement).value)
  if (Number.isFinite(n)) reader.letterSpacing = Math.min(0.2, Math.max(0, Math.round(n * 100) / 100))
}

// ---- 页面: 高亮保存的选择, 临时约束只影响说明与可用状态 ----
const flowChoice = computed(() => reader.flow === 'paginated' ? 'paginated' : reader.continuousScroll ? 'continuous' : 'chapter')
const flows = ['paginated', 'chapter', 'continuous'] as const
function setFlow(value: typeof flows[number]) {
  reader.flow = value === 'paginated' ? 'paginated' : 'scrolled'
  if (value !== 'paginated') reader.continuousScroll = value === 'continuous'
}
const flowHint = computed(() => props.portraitLocked
  ? t(touch.value ? 'reader.portraitLockedNote' : 'reader.portraitWindowNote')
  : props.modeLocked ? t('reader.modeLockedNote') : t(`reader.flowHint.${flowChoice.value}`))

// ---- 配色 ----
function onDim(e: Event) {
  const n = Number((e.target as HTMLInputElement).value)
  if (Number.isFinite(n)) settings.readingMode.eyeCare.dim = Math.min(DIM_MAX, Math.max(0, Math.round(n)))
}

// ---- 场景提示: 改了排版却不显眼的场景 (夜读 / 护眼就是选中的主题本身, 不重复提示) ----
const sceneNames = computed(() => {
  const names: string[] = []
  if (props.modes.largeTextOn.value) names.push(t('readingMode.modeLargeText'))
  if (props.modes.einkActive.value) names.push(t('readingMode.modeEink'))
  if (props.modes.immersive.value) names.push(t('readingMode.modeImmersive'))
  return names.join(t('reader.sceneSep'))
})

/** 「更多」收起时在行尾显示里面的当前值, 不用展开就知道设了什么 */
const moreTextSummary = computed(() => [
  `${t('reader.letterSpacing')} ${reader.letterSpacing.toFixed(2)}em`,
  t(reader.justify ? 'reader.justifyOn' : 'reader.justifyOff'),
].join(' · '))

// ---- 「更多」折叠: 按设备记住展开状态 (只是便利, 读不到就收起) ----
const MORE_KEY = 'lightread-typography-more'
function loadMore(): { text: boolean } {
  try {
    const v = JSON.parse(localStorage.getItem(MORE_KEY) || 'null')
    return { text: !!v?.text }
  } catch {
    return { text: false }
  }
}
const more = ref(loadMore())
function onMoreToggle(which: 'text', e: Event) {
  more.value = { ...more.value, [which]: (e.target as HTMLDetailsElement).open }
  try { localStorage.setItem(MORE_KEY, JSON.stringify(more.value)) } catch { /* 存储不可用 */ }
}

onMounted(async () => {
  // 正文翻译只在带本机模型引擎、设备带得动的版本出现; 状态要问一次原生层
  void refreshLocalLlm()
  trCtl?.inspect()
  void loadSystemFonts()
  if (!props.focus) return
  await nextTick()
  root.value?.querySelector<HTMLElement>(`[data-section="${props.focus}"]`)?.scrollIntoView({ block: 'start' })
})

// ---- 正文翻译 (阅读页经 useBookTranslate 提供控制器; 显示方式与「译成」按书记) ----
const trCtl = useBookTranslateControls()
const TRANSLATE_VIEW_LABEL: Record<TranslateView, string> = { off: 'reader.translateOff', bilingual: 'reader.translateBilingual', translation: 'reader.translateOnly' }
const LANG_OPTIONS = BOOK_LANGS.map(value => ({ value, label: langName(value) }))
/** The on-device model for this device ('hidden' when none can run here) */
const offer = computed(() => bookTranslateOffer())
const usesApi = computed(() => settings.bookTranslateEngine === 'api')
const canTranslate = computed(() => (usesApi.value ? apiTranslateOffer().kind === 'ready' : offer.value.kind === 'ready'))
const bookRun = computed(() => trCtl?.state.runScope === 'book' ? trCtl.state.run : null)
const currentChapter = computed(() => trCtl?.currentChapter() ?? null)
const chapterRun = computed(() => {
  const scope = trCtl?.state.runScope
  return scope && scope !== 'book' && scope.kind === 'chapter' && scope.key === currentChapter.value?.key ? trCtl?.state.run ?? null : null
})
/** A whole-book run in progress already covers this chapter; anything else makes way (services/bookTranslate.ts) */
const chapterBusy = computed(() => !!bookRun.value && bookRun.value.status !== 'done')
/** 下载了但闪退停用的翻译模型: 说明 + 再试一次 */
const crashedModel = computed(() => {
  const o = offer.value
  return o.kind === 'crashed' ? o.model.id : o.kind === 'ready' && o.upgrade === 'crashed' ? BOOK_TRANSLATE_MODEL : null
})
async function retryCrashed() {
  if (!crashedModel.value) return
  try {
    await clearLocalLlmCrash(crashedModel.value)
    // 因出错暂停的整本也接着翻
    trCtl?.retry()
  } catch (e: any) {
    toast(e?.message ?? String(e), 'error')
  }
}
</script>

<script lang="ts">
import { ref as sharedRef } from 'vue'
/** 系统字体列表在面板多次打开之间共用 */
const sharedSystemFonts = sharedRef<string[]>([])
let systemFontsLoading = false
</script>

<template>
  <section ref="root" class="settings-pop card" role="dialog" :aria-label="t('reader.typography')">
    <header class="tp-head">
      <strong>{{ t('reader.dockTypography') }}</strong>
      <button class="tp-close" type="button" :title="t('common.close')" :aria-label="t('common.close')" @click="emit('close')">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>
      </button>
    </header>

    <div v-if="!fixedLayout" class="book-layout">
      <span>{{ t('layout.own') }}<small>{{ t(bookLayout() ? 'layout.ownHint' : 'layout.globalHint') }}</small></span>
      <button type="button" class="tp-switch" role="switch" :aria-checked="!!bookLayout()" :aria-label="t('layout.own')" @click="settings.toggleBookLayout()"><span aria-hidden="true" /></button>
    </div>
    <p v-if="reader.portraitScroll && !fixedLayout" class="set-note tp-adaptive" role="note">{{ t(settings.screenPreset.orientation === 'portrait' ? 'reader.portraitPreset' : 'reader.landscapePreset') }} · {{ t('reader.manualFirst') }}</p>

    <!-- 开着的场景: 关闭后恢复原来的排版 -->
    <p v-if="sceneNames" class="tp-scenes" role="note">
      <span>{{ t('reader.scenesOn', { names: sceneNames }) }}</span>
      <button type="button" class="tp-link" @click="emit('open-modes')">{{ t('reader.manageScenes') }}</button>
    </p>

    <nav class="tp-tabs" role="tablist" :aria-label="t('reader.dockTypography')" @keydown="onTabKey">
      <button v-for="section in sections" :key="section" :id="`typo-tab-${section}`" role="tab" :aria-selected="activeSection === section" :aria-controls="`typo-section-${section}`" :tabindex="activeSection === section ? 0 : -1" @click="selectSection(section)">{{ t(section === 'text' ? 'reader.groupText' : section === 'color' ? 'reader.groupColor' : 'reader.groupPage') }}</button>
    </nav>
    <!-- 文字 -->
    <section v-if="!fixedLayout" v-show="activeSection === 'text'" class="tp-group" role="tabpanel" id="typo-section-text" aria-labelledby="typo-tab-text" data-section="text" :aria-label="t('reader.groupText')">
      <h3 class="tp-title">{{ t('reader.groupText') }}</h3>
      <div class="set-row font-size-row">
        <span class="tp-label">{{ t('reader.fontSize') }}</span>
        <button type="button" class="step-btn" :title="t('reader.fontSmaller')" :aria-label="t('reader.fontSmaller')" @click="setFontSize(reader.fontSize - 1)">A−</button>
        <input v-model.number="reader.fontSize" type="range" min="8" max="64" step="1" :aria-label="t('reader.fontSize')" />
        <button type="button" class="step-btn big" :title="t('reader.fontLarger')" :aria-label="t('reader.fontLarger')" @click="setFontSize(reader.fontSize + 1)">A+</button>
        <input
          class="input set-num"
          type="number"
          min="8"
          max="64"
          step="1"
          inputmode="numeric"
          :value="reader.fontSize"
          :aria-label="t('reader.fontSize')"
          @change="setFontSize(($event.target as HTMLInputElement).value)"
        />
      </div>
      <div class="set-row">
        <span class="tp-label">{{ t('reader.lineHeight') }}</span>
        <input v-model.number="reader.lineHeight" type="range" min="1.2" max="2.6" step="0.05" :aria-label="t('reader.lineHeight')" />
        <span class="tp-value">{{ reader.lineHeight.toFixed(2).replace(/0$/, '') }}</span>
      </div>
      <div class="set-row">
        <span class="tp-label">{{ t('reader.paragraphSpacing') }}</span>
        <input v-model.number="reader.paragraphSpacing" type="range" min="0" max="2" step="0.1" :aria-label="t('reader.paragraphSpacing')" />
        <span class="tp-value">{{ reader.paragraphSpacing.toFixed(1) }}em</span>
      </div>
      <AppSwitch v-model="indentEnabled" class="set-row tp-indent" :label="t('reader.firstLineIndent')" />
      <div class="set-row">
        <span class="tp-label">{{ t('reader.margin') }}</span>
        <input v-model.number="reader.gap" type="range" min="0" max="20" step="1" :aria-label="t('reader.margin')" />
        <span class="tp-value">{{ reader.gap }}%</span>
      </div>
      <ReaderSegment v-model="reader.writingMode" class="set-row" :label="t('reader.writingMode')" :options="WRITING" />
      <div class="set-row">
        <span class="tp-label">{{ t('reader.font') }}</span>
        <AppSelect v-model="reader.fontFamily" class="input" :aria-label="t('reader.font')">
          <option v-for="f in FONT_FAMILIES" :key="f.labelKey" :value="f.value">{{ t(f.labelKey) }}</option>
          <optgroup v-if="settings.customFonts.length" :label="t('reader.customFonts')">
            <option v-for="f in settings.customFonts" :key="f.file" :value="`custom:${f.name}`">{{ f.name }}</option>
          </optgroup>
          <optgroup v-if="systemFonts.length" :label="t('reader.systemFonts')">
            <option v-for="name in systemFonts" :key="name" :value="`&quot;${name}&quot;`">{{ name }}</option>
          </optgroup>
        </AppSelect>
      </div>
      <FontDownloadOffer v-if="missingFont" :key="missingFont.resource.id" :label="missingFont.label" :font="missingFont.name" :bytes="missingFont.resource.bytes" :install="installMissingFont" />
      <!-- 「更多字体」与「更多文字设置」是一组列表行: 左名称, 右当前值 / 提示 + 箭头 -->
      <div class="tp-rows">
      <button type="button" class="font-catalog-entry" @click="fontCatalogOpen = true">
        <span class="tp-more-label">{{ t('fontCatalog.title') }}</span>
        <span class="tp-more-value">{{ t('fontCatalog.entryHint') }}</span>
        <svg class="tp-chev tp-chev-right" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M9.3 5.3a1 1 0 0 1 1.4 0l6 6a1 1 0 0 1 0 1.4l-6 6a1 1 0 0 1-1.4-1.4l5.29-5.3-5.3-5.3a1 1 0 0 1 0-1.4z"/></svg>
      </button>
      <details class="tp-more" :open="more.text" @toggle="onMoreToggle('text', $event)">
        <summary>
          <span class="tp-more-label">{{ t('reader.moreTextOptions') }}</span>
          <span v-if="!more.text" class="tp-more-value">{{ moreTextSummary }}</span>
          <svg class="tp-chev" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M6.3 9.3a1 1 0 0 1 1.4 0L12 13.58l4.3-4.3a1 1 0 1 1 1.4 1.42l-5 5a1 1 0 0 1-1.4 0l-5-5a1 1 0 0 1 0-1.4z"/></svg>
        </summary>
        <div class="tp-more-body">
          <div class="set-row">
            <span class="tp-label">{{ t('reader.letterSpacing') }}</span>
            <input
              type="range"
              min="0"
              max="0.2"
              step="0.01"
              :value="reader.letterSpacing"
              :aria-label="t('reader.letterSpacing')"
              :aria-valuetext="`${reader.letterSpacing.toFixed(2)}em`"
              @input="onLetterSpacing"
            />
            <span class="tp-value">{{ reader.letterSpacing.toFixed(2) }}em</span>
          </div>
          <ReaderSegment v-model="reader.justify" class="set-row" :label="t('reader.justify')" :options="JUSTIFY" />
          <div class="set-row">
            <span class="tp-label"></span>
            <button type="button" class="btn btn-sm" @click="importFont">{{ t('reader.importFont') }}</button>
            <span class="font-hint">ttf / otf / woff / woff2 / ttc</span>
          </div>
        </div>
      </details>
      </div>
      <ReaderOptions section="text" :paged="effectiveFlow === 'paginated'" />
    </section>

    <!-- 配色 -->
    <section v-show="activeSection === 'color'" class="tp-group" role="tabpanel" id="typo-section-color" aria-labelledby="typo-tab-color" data-section="color" :aria-label="t('reader.groupColor')">
      <h3 class="tp-title">{{ t('reader.groupColor') }}</h3>
      <div class="set-row">
        <span class="tp-label">{{ t('reader.theme') }}</span>
        <div class="theme-btns" role="group" :aria-label="t('reader.theme')">
          <button
            v-for="choice in READER_THEME_CHOICES"
            :key="choice.name"
            type="button"
            class="theme-btn"
            :class="{ active: !reader.pageColor && reader.theme === choice.name }"
            :style="{ background: choice.bg, color: choice.fg }"
            :title="themeLabel(choice.name)"
            :aria-label="themeLabel(choice.name)"
            :aria-pressed="!reader.pageColor && reader.theme === choice.name"
            @click="reader.pageColor = ''; reader.theme = choice.name"
          >{{ t('reader.themeSample') }}</button>
        </div>
      </div>
      <div class="set-row">
        <span class="tp-label">{{ t('reader.dim') }}</span>
        <input
          type="range"
          min="0"
          :max="DIM_MAX"
          step="5"
          :value="settings.readingMode.eyeCare.dim"
          :aria-label="t('reader.dim')"
          :aria-valuetext="`${settings.readingMode.eyeCare.dim}%`"
          @input="onDim"
        />
        <span class="tp-value">{{ settings.readingMode.eyeCare.dim }}%</span>
      </div>
      <p v-if="modes.einkActive.value" class="set-note" role="note">{{ t('reader.einkColorNote') }}</p>
      <ReaderOptions v-if="!fixedLayout" section="color" :paged="effectiveFlow === 'paginated'" />
    </section>

    <!-- 页面: 版式设置只在这里修改 -->
    <section v-show="activeSection === 'page'" class="tp-group" role="tabpanel" id="typo-section-page" aria-labelledby="typo-tab-page" data-section="page" :aria-label="t('reader.groupPage')">
      <h3 class="tp-title">{{ t('reader.groupPage') }}</h3>
      <template v-if="fixedLayout">
        <ReaderSegment v-model="reader.comicSpread" class="set-row" :label="t('reader.comicSpread')" :options="SPREADS" />
        <ReaderSegment v-model="reader.comicDirection" class="set-row" :label="t('reader.comicDirection')" :options="DIRECTIONS" />
      </template>
      <template v-else>
        <div class="tp-flows" role="group" :aria-label="t('reader.flow')">
          <button v-for="flow in flows" :key="flow" type="button" :class="{ active: flowChoice === flow }" :aria-pressed="flowChoice === flow" @click="setFlow(flow)">
            <svg width="44" height="30" viewBox="0 0 44 30" fill="none" stroke="currentColor" aria-hidden="true">
              <template v-if="flow === 'paginated'">
                <rect x="1" y="1" width="20" height="28" rx="2"/><rect x="23" y="1" width="20" height="28" rx="2"/>
                <path d="M5 7h12M5 11h12M5 15h12M27 7h12M27 11h12M27 15h12" opacity=".5"/>
              </template>
              <template v-else-if="flow === 'chapter'">
                <rect x="10" y="1" width="24" height="28" rx="2"/><path d="M14 6h16M14 10h16M14 14h16M14 18h16" opacity=".5"/><path d="M10 24h24" stroke-dasharray="2 2"/>
              </template>
              <template v-else>
                <path d="M10 0v30M34 0v30"/><path d="M14 4h16M14 8h16M14 12h16M14 18h16M14 22h16M14 26h16" opacity=".5"/><path d="M14 15h16" stroke-width="1.5"/>
              </template>
            </svg>
            {{ t(`reader.flowChoice.${flow}`) }}
          </button>
        </div>
        <p class="tp-flow-hint" role="note">{{ flowHint }}</p>
        <div class="set-row">
          <span class="tp-label">{{ t('reader.columns') }}</span>
          <div class="seg" role="group" :aria-label="t('reader.columns')">
            <button v-for="col in (['auto', 1, 2] as const)" :key="col" type="button" :disabled="effectiveFlow === 'scrolled'" :class="{ active: reader.maxColumnCount === col }" :aria-pressed="reader.maxColumnCount === col" @click="reader.maxColumnCount = col">
              {{ t(col === 'auto' ? 'reader.autoColumns' : col === 1 ? 'reader.singleColumn' : 'reader.twoColumns') }}
            </button>
          </div>
        </div>
        <p v-if="effectiveFlow === 'scrolled'" class="set-note" role="note">{{ t('reader.scrolledSingleColumn') }}</p>
        <p v-else-if="modes.forceSingleColumn.value" class="set-note" role="note">{{ t('reader.forcedSingleColumn') }}</p>
        <div class="tp-portrait">
          <span>{{ t('reader.portraitSwitch') }}<small>{{ t('reader.portraitSwitchHint') }}</small></span>
          <button type="button" class="tp-switch" role="switch" :aria-checked="reader.portraitScroll" :aria-label="t('reader.portraitSwitch')" @click="reader.portraitScroll = !reader.portraitScroll"><span aria-hidden="true" /></button>
        </div>
      </template>
      <ReaderSegment v-model="reader.progressDisplay" class="set-row" :label="t('reader.progressDisplay')" :options="PROGRESS" />
      <ReaderOptions v-if="!fixedLayout" section="page" :paged="effectiveFlow === 'paginated'" />
      <ReaderSegment v-model="settings.zhConvert" class="set-row" :label="t('reader.zhConvert')" :options="ZH" />
      <p v-if="settings.zhConvert !== 'off'" class="set-note" role="note">{{ t('reader.zhConvertHint') }}</p>
      <!-- Book translation: fixed-layout books have no paragraphs to reflow -->
      <template v-if="trCtl && !fixedLayout">
        <div class="set-row translate-row">
          <span class="tp-label">{{ t('reader.translate') }}</span>
          <div class="seg" role="group" :aria-label="t('reader.translate')">
            <button v-for="mode in TRANSLATE_VIEWS" :key="mode" type="button" :class="{ active: trCtl.state.view === mode }" :aria-pressed="trCtl.state.view === mode" @click="trCtl.setView(mode)">{{ t(TRANSLATE_VIEW_LABEL[mode]) }}</button>
          </div>
        </div>
        <div v-if="trCtl.state.lang" class="set-row translate-target-row">
          <span class="tp-label">{{ t('translate.target') }}</span>
          <AppSelect :model-value="trCtl.state.lang" :options="LANG_OPTIONS" class="input" :aria-label="t('translate.target')" @update:model-value="trCtl.setLang($event)" />
        </div>
        <p v-if="trCtl.state.sameLang" class="set-note" role="note">{{ t('reader.translateSameLang') }}</p>
        <template v-else-if="trCtl.state.view !== 'off' || bookRun">
          <BookTranslateEngine :local="offer.kind !== 'hidden'" />
          <template v-if="!usesApi">
            <template v-if="offer.kind === 'download'">
              <p class="set-note" role="note">{{ t('reader.translateNeedsModel') }}</p>
              <LocalModelPack compact />
            </template>
            <p v-else-if="offer.kind === 'ready' && !offer.formatting" class="set-note" role="note">{{ t('reader.translatePlainOnly') }}</p>
            <p v-else-if="offer.kind === 'ready' && trCtl.state.view !== 'off'" class="set-note">{{ t('reader.translateHint') }}</p>
            <!-- 只出纯文字时: 带得动 Hy-MT3 才给下载 -->
            <LocalModelPack v-if="offer.kind === 'ready' && offer.upgrade === 'download'" compact kind="book" />
          </template>
          <div v-if="!usesApi && crashedModel" class="tp-portrait">
            <span class="tp-danger">{{ t('localModel.crashed') }}</span>
            <button type="button" class="btn btn-sm" @click="retryCrashed">{{ t('localModel.retry') }}</button>
          </div>
        </template>
        <div v-if="trCtl.state.halted || trCtl.state.failed" class="tp-portrait" role="status">
          <span>{{ trCtl.state.halted ? (trCtl.state.haltDetail ? t('reader.translateApiHalted', { msg: trCtl.state.haltDetail }) : t('reader.translateHalted')) : t('reader.translateBookFailedSegs', { n: trCtl.state.failed }) }}</span>
          <button type="button" class="btn btn-sm" @click="trCtl.retry()">{{ t('reader.translateRetry') }}</button>
        </div>
        <!-- 整本: 能翻时; 没有能用的模型时只要有记下的整本也显示 (等模型, 可停止) -->
        <template v-if="(canTranslate || trCtl.state.run) && !trCtl.state.sameLang">
          <div class="tp-portrait">
            <span>{{ t('reader.translateChapter') }}<small>{{ currentChapter?.label || t('reader.translateChapterHint') }}<template v-if="chapterRun"> · {{ bookRunText(chapterRun, 'chapter') }}</template></small></span>
            <span v-if="chapterRun?.status !== 'done'" class="tp-run">
              <button v-if="!chapterRun" type="button" class="btn btn-sm" :disabled="chapterBusy || !currentChapter || !canTranslate" @click="trCtl.startChapterRun()">{{ t('reader.translateBookStart') }}</button>
              <button v-else-if="chapterRun.status === 'paused' && chapterRun.reason !== 'model'" type="button" class="btn btn-sm" @click="trCtl.resumeRun()">{{ t('reader.translateBookResume') }}</button>
              <button v-else-if="chapterRun.status !== 'paused'" type="button" class="btn btn-sm" @click="trCtl.pauseRun()">{{ t('reader.translateBookPause') }}</button>
              <button v-if="chapterRun" type="button" class="btn btn-sm" @click="trCtl.cancelRun()">{{ t('reader.translateBookStop') }}</button>
            </span>
          </div>
          <span v-if="chapterRun?.total" class="tp-progress" role="progressbar" :aria-label="t('reader.translateChapter')" :aria-valuenow="chapterRun.done" aria-valuemin="0" :aria-valuemax="chapterRun.total"><i :style="{ width: `${(chapterRun.done / chapterRun.total) * 100}%` }" /></span>
          <div class="tp-portrait">
            <span>{{ t('reader.translateBook') }}<small>{{ bookRunText(bookRun) }}</small></span>
            <span v-if="bookRun?.status !== 'done'" class="tp-run">
              <button v-if="!bookRun" type="button" class="btn btn-sm" :disabled="!canTranslate" @click="trCtl.startRun()">{{ t('reader.translateBookStart') }}</button>
              <button v-else-if="bookRun.status === 'paused' && bookRun.reason !== 'model'" type="button" class="btn btn-sm" @click="trCtl.resumeRun()">{{ t('reader.translateBookResume') }}</button>
              <button v-else-if="bookRun.status !== 'paused'" type="button" class="btn btn-sm" @click="trCtl.pauseRun()">{{ t('reader.translateBookPause') }}</button>
              <button v-if="bookRun" type="button" class="btn btn-sm" @click="trCtl.cancelRun()">{{ t('reader.translateBookStop') }}</button>
            </span>
          </div>
          <span v-if="bookRun?.total" class="tp-progress" role="progressbar" :aria-label="t('reader.translateBook')" :aria-valuenow="bookRun.done" aria-valuemin="0" :aria-valuemax="bookRun.total"><i :style="{ width: `${(bookRun.done / bookRun.total) * 100}%` }" /></span>
          <!-- 开始前就能设; 系统给不出电量时说明不会因电量暂停, 不让人以为有保护 -->
          <div v-if="trCtl.state.battery" class="tp-portrait">
            <span>{{ t('reader.translateChargingOnly') }}</span>
            <button type="button" class="tp-switch" role="switch" :aria-checked="settings.bookTranslateChargingOnly" :aria-label="t('reader.translateChargingOnly')" @click="settings.bookTranslateChargingOnly = !settings.bookTranslateChargingOnly"><span aria-hidden="true" /></button>
          </div>
          <p v-else-if="trCtl.state.battery === false" class="tp-note" role="note">{{ t('reader.translateNoBattery') }}</p>
        </template>
      </template>
      <div v-if="!reader.tapGrid.length" class="tp-portrait">
        <span>{{ t('reader.oneHandTurn') }}<small>{{ t('reader.oneHandTurnHint') }}</small></span>
        <button type="button" class="tp-switch" role="switch" :aria-checked="settings.oneHandTurn" :aria-label="t('reader.oneHandTurn')" @click="settings.oneHandTurn = !settings.oneHandTurn"><span aria-hidden="true" /></button>
      </div>
      <div v-if="volumeKeys" class="tp-portrait">
        <span>{{ t('reader.volumeKeyTurn') }}<small>{{ t('reader.volumeKeyTurnHint') }}</small></span>
        <button type="button" class="tp-switch" role="switch" :aria-checked="settings.volumeKeyTurn" :aria-label="t('reader.volumeKeyTurn')" @click="settings.volumeKeyTurn = !settings.volumeKeyTurn"><span aria-hidden="true" /></button>
      </div>
    </section>
  </section>
  <FontCatalog v-if="fontCatalogOpen" @close="fontCatalogOpen = false" />
</template>

<style scoped>
.tp-run {
  display: flex;
  flex-shrink: 0;
  gap: var(--space-2);
}
.tp-progress {
  display: block;
  height: 4px;
  margin-top: calc(-1 * var(--space-2));
  border-radius: var(--radius-pill);
  background: var(--surface-2);
  overflow: hidden;
}
.tp-progress > i {
  display: block;
  height: 100%;
  background: var(--brand);
  transition: width .3s;
}
.tp-run .btn,
.tp-portrait > .btn {
  min-height: 44px;
}
.tp-danger {
  color: var(--danger);
}
.tp-note {
  margin: 0;
  font-size: var(--fs-caption);
  line-height: 1.6;
  color: var(--text-3);
}
.settings-pop {
  --tp-label: 56px;
  position: absolute;
  top: calc(52px + var(--safe-top, 0px));
  right: 12px;
  z-index: 25;
  width: min(400px, calc(100% - 24px));
  max-height: calc(100% - 72px - var(--safe-top, 0px) - var(--safe-bottom, 0px));
  overflow-y: auto;
  padding: 14px 16px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  color: var(--text);
}
.tp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.tp-head strong {
  font-size: 15px;
}
.tp-close {
  width: 32px;
  height: 32px;
  border: none;
  border-radius: var(--radius);
  background: transparent;
  color: var(--text-2);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.tp-close:hover {
  background: var(--surface-2);
  color: var(--text);
}
.tp-scenes {
  margin: 0;
  padding: 8px 10px;
  border-radius: var(--radius);
  background: var(--brand-light);
  color: var(--text-2);
  font-size: 12px;
  line-height: 1.6;
  display: flex;
  align-items: center;
  gap: 8px;
}
.tp-scenes span {
  flex: 1;
  min-width: 0;
}
.tp-link {
  flex-shrink: 0;
  border: none;
  background: none;
  padding: 2px 4px;
  color: var(--brand);
  font-size: 12px;
  font-weight: 600;
  border-radius: var(--radius-sm);
}
.tp-link:hover {
  text-decoration: underline;
}
.tp-group {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-top: 12px;
  border-top: 1px solid var(--border);
  scroll-margin-top: 8px;
}
.tp-title {
  margin: 0;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--text-3);
}
.set-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  font-size: 13px;
}
.tp-label {
  width: var(--tp-label);
  flex-shrink: 0;
  color: var(--text-2);
  overflow-wrap: anywhere;
}
.set-row input[type='range'] {
  flex: 1;
  /* 滑条默认有约 130px 的最小宽度, 字号一行 (A− 滑条 A+ 输入框) 会被撑出面板 */
  min-width: 0;
  accent-color: var(--brand);
}
.tp-value {
  width: 48px;
  flex-shrink: 0;
  text-align: right;
  color: var(--text-3);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.set-num {
  width: 58px;
  flex: none;
  height: 30px;
  font-size: 12px;
  text-align: center;
  padding: 0 4px;
}
.set-row .app-select-trigger {
  flex: 1;
  min-width: 0;
  height: 32px;
}
.set-note {
  margin: -4px 0 0 66px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-3);
}
.tp-flows {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
}
.tp-flows button {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 10px 4px 8px;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--card);
  color: var(--text-2);
  font: inherit;
  font-size: 13px;
}
.tp-flows button.active {
  border-color: var(--brand);
  background: var(--brand-light);
  color: var(--brand);
  font-weight: 600;
}
.tp-flow-hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-3);
}
.seg button:disabled {
  opacity: .45;
  cursor: default;
}
.book-layout, .tp-portrait {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 13px;
}
.book-layout small, .tp-portrait small {
  display: block;
  font-size: 12px;
  color: var(--text-3);
}
.tp-switch {
  display: grid;
  place-items: center;
  flex-shrink: 0;
  width: 44px;
  height: 44px;
  padding: 0;
  border: none;
  background: none;
  border-radius: var(--radius);
}
.tp-switch > span {
  position: relative;
  width: 38px;
  height: 22px;
  border-radius: var(--radius-pill);
  background: var(--border-strong);
}
.tp-switch > span::after {
  content: '';
  position: absolute;
  top: 3px;
  left: 3px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--on-brand);
}
.tp-switch[aria-checked='true'] > span {
  background: var(--brand);
}
.tp-switch[aria-checked='true'] > span::after {
  transform: translateX(16px);
}
.tp-flows button:focus-visible, .tp-switch:focus-visible {
  outline: none;
  box-shadow: var(--ring);
}
.font-hint {
  font-size: 12px;
  color: var(--text-3);
}
.theme-btns {
  flex: 1;
  display: flex;
  gap: 8px;
}
.theme-btn {
  width: 34px;
  height: 34px;
  flex-shrink: 0;
  border-radius: 50%;
  border: 2px solid var(--border);
  font-size: 14px;
}
.theme-btn.active {
  border-color: var(--brand);
  box-shadow: 0 0 0 2px var(--brand-light);
}
/* 阅读器面板自己的分段控件 (与全局 .segmented 分开, 见 CLAUDE.md) */
.seg {
  display: flex;
  flex: 1;
  min-width: 0;
  padding: 3px;
  border: 0;
  border-radius: var(--radius-pill);
  background: var(--surface-2);
}
.seg button {
  flex: 1;
  min-width: 0;
  height: 30px;
  padding: 0 4px;
  border: none;
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text-2);
  font-size: 13px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.seg button.active {
  background: var(--seg-active);
  color: var(--brand);
  font-weight: 500;
  box-shadow: var(--shadow-sm);
}
.step-btn {
  flex-shrink: 0;
  width: 34px;
  height: 30px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--card);
  color: var(--text-2);
  font-size: 12px;
  font-weight: 600;
}
.step-btn.big {
  font-size: 15px;
}
.step-btn:hover {
  color: var(--brand);
  border-color: var(--brand);
}
.step-btn:active {
  background: var(--brand-light);
  color: var(--brand);
}
/* 「更多文字设置」: 与上面各行左对齐的整行入口, 行尾显示收起项的当前值 */
.tp-more summary {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 32px;
  border-radius: var(--radius-sm);
  list-style: none;
  cursor: pointer;
  font-size: 13px;
  color: var(--text-2);
  user-select: none;
}
.tp-more-label {
  flex-shrink: 0;
}
.tp-more-value {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-align: right;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-3);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.tp-more[open] .tp-more-label {
  flex: 1;
}
.tp-chev {
  flex-shrink: 0;
  color: var(--text-3);
}
.tp-more summary::-webkit-details-marker {
  display: none;
}
.tp-more summary:hover {
  color: var(--brand);
}
.tp-chev {
  transition: transform var(--dur) var(--ease);
}
.tp-more summary:hover .tp-chev {
  color: var(--brand);
}
.tp-more[open] .tp-chev {
  transform: rotate(180deg);
}
.tp-more-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-top: 8px;
}
.tp-close:focus-visible,
.tp-link:focus-visible,
.tp-more summary:focus-visible,
.seg button:focus-visible,
.step-btn:focus-visible,
.theme-btn:focus-visible {
  outline: none;
  box-shadow: var(--ring);
}
.seg button:focus-visible {
  position: relative;
  z-index: 1;
}

/* 触屏: 可点区域补到 44px */
@media (pointer: coarse) {
  .tp-close {
    width: 44px;
    height: 44px;
    margin: -6px -8px -6px 0;
  }
  .seg button,
  .step-btn {
    height: 44px;
  }
  .step-btn {
    width: 44px;
  }
  .set-num,
  .set-row .app-select-trigger {
    height: 44px;
  }
  .theme-btn {
    width: 44px;
    height: 44px;
  }
  .tp-more summary {
    min-height: 44px;
  }
  .tp-more-body {
    padding-top: 2px;
  }
  .tp-link {
    min-height: 44px;
    padding: 0 8px;
    margin: -10px -6px -10px 0;
  }
}

/* 手机: 底部抽屉 */
@media (max-width: 720px) {
  .settings-pop {
    top: auto;
    left: 0;
    right: 0;
    bottom: 0;
    width: auto;
    max-height: 78%;
    border-radius: var(--radius-xl) var(--radius-xl) 0 0;
    border-bottom: none;
    padding: 18px max(16px, var(--lr-safe-right, 0px)) calc(16px + var(--safe-bottom, 0px)) max(16px, var(--lr-safe-left, 0px));
    box-shadow: var(--shadow-lg);
    gap: 12px;
    animation: tp-sheet-up var(--dur-slow) var(--ease);
  }
  /* 抽屉顶部的拖拽指示条 */
  .settings-pop::before {
    content: '';
    position: absolute;
    top: 7px;
    left: 50%;
    width: 36px;
    height: 4px;
    margin-left: -18px;
    border-radius: 2px;
    background: var(--border-strong);
  }
  .set-row,
  .tp-more summary {
    font-size: 14px;
  }
  /* 16px 以下 iOS 聚焦时会放大页面 */
  .set-num {
    font-size: 16px;
  }
  .theme-btns {
    justify-content: space-between;
  }
}
@keyframes tp-sheet-up {
  from {
    transform: translateY(40px);
    opacity: 0;
  }
  to {
    transform: none;
    opacity: 1;
  }
}
@media (prefers-reduced-motion: reduce) {
  .settings-pop,
  .tp-chev {
    animation: none;
    transition: none;
  }
}


.settings-pop { background: var(--bg); gap: 18px; border: 0; }
.tp-head { position: relative; justify-content: flex-start; min-height: 44px; }
.tp-head strong { font-size: var(--fs-title); font-weight: var(--fw-semibold); }
.tp-close { position: absolute; right: -8px; width: 44px; height: 44px; border-radius: var(--radius-pill); }
.tp-tabs { display: flex; background: var(--surface-2); padding: 4px; border-radius: var(--radius-pill); }
.tp-tabs button { border: 0; background: transparent; min-height: 40px; flex: 1; color: var(--text-2); border-radius: var(--radius-pill); }
.tp-tabs button[aria-selected=true] { background: var(--seg-active); color: var(--brand); font-weight: 600; box-shadow: var(--shadow-sm); }
.tp-group { border: 0; border-radius: var(--radius-lg); background: var(--card); padding: 16px; gap: 14px; }
.tp-title { display: none; }
.set-row { min-height: 44px; }
.tp-more { border-top: 1px solid var(--border); }
.tp-more summary { min-height: 48px; border-radius: 0; }
.tp-more[open] .tp-more-body { padding-bottom: 6px; }
.theme-btn { min-width: 40px; min-height: 44px; border-radius: 50%; }
@media (max-width: 720px) {
  .settings-pop { padding: 18px 20px calc(24px + var(--safe-bottom, 0px)); max-height: 82%; min-height: min(480px, 82%); }
  .tp-adaptive { font-size: 11px; margin: 0; order: 5; }
  .set-row { gap: 8px; }
  .step-btn { width: 36px; flex: 0 0 36px; padding: 0; }
}

@media (pointer: coarse) {
  .tp-tabs button { min-height: 44px; }
  .step-btn { min-width: 44px; }
}
@media (max-width: 420px) {
  .translate-row,
  .translate-target-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 8px;
    align-items: stretch;
  }
  .translate-row .tp-label,
  .translate-target-row .tp-label {
    width: auto;
    white-space: nowrap;
  }
  .translate-row .seg,
  .translate-target-row .app-select-trigger {
    width: 100%;
  }
  .translate-row .seg button {
    white-space: normal;
    line-height: 1.15;
    text-overflow: clip;
  }
}
@media (max-width: 380px) {
  .font-size-row { display: grid; grid-template-columns: 44px minmax(0, 1fr) 58px; }
  .font-size-row .tp-label { grid-column: 1 / 3; grid-row: 1; }
  .font-size-row .set-num { grid-column: 3; grid-row: 1; width: 100%; }
  .font-size-row .step-btn { grid-column: 1; grid-row: 2; }
  .font-size-row .step-btn.big { grid-column: 3; justify-self: end; }
  .font-size-row input[type='range'] { grid-column: 2; grid-row: 2; width: 100%; }
}
</style>

<style scoped>
.tp-rows { display: flex; flex-direction: column; }
.font-catalog-entry { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 48px; padding: 0; border: 0; border-top: 1px solid var(--border); background: transparent; color: var(--text-2); font-size: 14px; text-align: left; cursor: pointer; }
.font-catalog-entry:active, .tp-more summary:active { background: var(--surface-2); }
</style>
