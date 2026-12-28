<script setup lang="ts">
/**
 * App 听书的音色选择面板 (阅读页与论文阅读页共用)。
 * 顶部按来源分页 (在线 / 离线 / 系统 / API), 离线页是本机语音 QwenTTS; 下面是音色列表: 点一行就选用这个来源的这个音色。
 * 下载、没填 Key、设备用不了、暂用在线语音等状态都在对应分页里说明并给出下一步;
 * API 设置、模型、自定义音色 ID 是面板里的下一级页面, 返回键 (含系统返回) 只退一级。
 * 列表数据见 services/voicePicker.ts; 朗读调度不在这里, 这里只改设置。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import AppModal from './AppModal.vue'
import DraftInput from '../../components/DraftInput.vue'
import LocalModelPack from '../../components/LocalModelPack.vue'
import ListenNetworkOption from '../../components/ListenNetworkOption.vue'
import { t } from '../../i18n'
import { useSettings } from '../../stores/settings'
import { toast } from '../../services/toast'
import { DEFAULT_EDGE_VOICE, EDGE_VOICES, edgeAvailable, edgeStop, edgeSynthesize, playAudio } from '../../services/edgeTts'
import { updateSpeechUrl, applyCloudService, CLOUD_SERVICES as SERVICES, cloudErrorCode, cloudErrorTextKey, cloudKeyField, cloudServiceOf, cloudSynthesize, cloudVoiceField, defaultCloudVoice, MINIMAX_MODELS, OPENAI_MODELS, voicesOf, type CloudService } from '../../services/cloudTts'
import { cancelLocalSpeech, localLlm, localModel, localSpeak, localVoiceExperimental, localVoiceModelId, localVoiceOffered, localVoiceReady, refreshLocalLlm, speechCacheBytes } from '../../services/localLlm'
import { formatBytes } from '../../services/bookInfoCore'
import { QWEN_VOICE_CATALOG, VOICE_SAMPLES, speechLang } from '../../services/localVoiceCore'
import { OFFLINE_CACHE_MAX, OFFLINE_CACHE_MIN, OFFLINE_CACHE_MINUTES, clampCacheMinutes, offlineCacheLabel, offlineVoiceLimit, offlineVoiceGroups, offlineVoiceOf, visibleOfflineVoices, type OfflineVoice } from '../../services/offlineVoices'
import { capSystemRows, cloudVoiceRows, edgeVoiceRows, avatarOf, pickerTabs, shortlistRows, SHORTLISTS, tabOfEngine, type PickerEngine, type PickerTab, type VoiceRow } from '../../services/voicePicker'
import { listVoicesSorted, resetEdgeFailure, systemSpeechAvailable } from '../services/tts'

/** busy: 正在听书 (试听会和朗读抢同一个播放器, 先暂停) */
defineProps<{ busy?: boolean }>()
const emit = defineEmits<{ close: [] }>()
const settings = useSettings()

type Engine = PickerEngine
type Page = 'voices' | 'api' | 'model' | 'custom'

const native = edgeAvailable()
const tabs = computed<PickerTab[]>(() => pickerTabs(native))
const TAB_LABEL: Record<PickerTab, string> = { edge: 'tts.tabEdge', local: 'tts.tabLocal', system: 'tts.tabSystem', cloud: 'tts.tabCloud' }
const tabOf = (e: string): PickerTab => { const k = tabOfEngine(e as Engine); return (tabs.value as string[]).includes(k) ? k : native ? 'edge' : 'system' }
const tab = ref<PickerTab>(tabOf(settings.ttsEngine))
// 离线页是本机语音 QwenTTS: 带不动的设备 (已下载过的除外) 只有一句说明
const qwenOffered = computed(() => native && localVoiceOffered())
// 面板里别处换了来源 (例如「改用在线语音」), 分页跟过去
watch(() => settings.ttsEngine, e => { tab.value = tabOf(e) })
let tabPicked = false
watch(tabs, list => { tab.value = tabPicked && list.includes(tab.value) ? tab.value : tabOf(settings.ttsEngine) })
const stack = ref<Page[]>(['voices'])
const page = computed(() => stack.value[stack.value.length - 1])
const title = computed(() => t(({ voices: 'tts.voice', api: 'tts.cloudSetup', model: 'tts.cloudModel', custom: 'tts.cloudVoiceCustom' } as const)[page.value]))
const root = ref<HTMLElement>()
function focusPage() {
  void nextTick(() => {
    const el = root.value?.querySelector<HTMLElement>('[data-autofocus], .vp-page button, .vp-page input')
    el?.focus({ preventScroll: true })
    root.value?.closest('.app-modal-body')?.scrollTo({ top: 0 })
  })
}
function push(p: Page) { stopPreview(); stack.value.push(p); focusPage() }
function back() { if (stack.value.length > 1) { stack.value.pop(); focusPage() } }
function selectTab(e: PickerTab) { tabPicked = true; tab.value = e; stopPreview() }

/** 选用某来源的音色: 来源与音色一起写进设置, 上次失败后的回退状态清掉 */
function use(engine: Engine, apply: () => void) {
  apply()
  if (native) settings.ttsEngine = engine
  resetEdgeFailure()
}

// ---- 在线 (Edge) ----
const edgeAll = Object.values(edgeVoiceRows(EDGE_VOICES, DEFAULT_EDGE_VOICE)).flat()
// 每种性别最多 6 个 (短名单, 见 services/voicePicker.ts); 已保存的音色不在名单里时多显示一行
const edgeGroups = computed(() => shortlistRows(edgeAll, SHORTLISTS.edge, settings.edgeVoice))
const GENDER_LABEL = { female: 'tts.cloudGroupFemale', male: 'tts.cloudGroupMale' } as const
const edgeHint = computed(() => t(settings.ttsWaitForNetwork || systemSpeechAvailable() ? 'tts.hintEdge' : 'tts.hintEdgeNoSystem'))

// ---- 离线 · QwenTTS ----
const qwenUsable = computed(() => localVoiceReady())
// 音色目录 (services/offlineVoices.ts): 女声 / 男声两节, 每节最多 6 个
const offlineRow = (v: OfflineVoice): VoiceRow => ({ id: v.id, name: t(v.nameKey), traits: [offlineVoiceLimit(v, t), v.descKey ? t(v.descKey) : ''].filter(Boolean), avatar: avatarOf(t(v.nameKey)), gender: v.gender, ...(v.default ? { tag: 'default' as const } : {}) })
const qwenGroups = computed(() => { const g = offlineVoiceGroups(); return { female: g.female.map(offlineRow), male: g.male.map(offlineRow) } })
// 每种性别先列 3 个, 「更多」展开其余 (正在用的音色排在后面时也列出来)
const qwenExpanded = ref<Record<'female' | 'male', boolean>>({ female: false, male: false })
// 提前缓存: 预设之外可以自己输入分钟数 (就地展开, 不再叠一层弹窗)
const cacheCustom = computed(() => !(OFFLINE_CACHE_MINUTES as readonly number[]).includes(settings.offlineCacheMinutes))
const cacheEditing = ref(false)
const cacheDraft = ref('')
function editCache() {
  cacheDraft.value = String(settings.offlineCacheMinutes)
  cacheEditing.value = true
}
function saveCache() {
  const minutes = clampCacheMinutes(cacheDraft.value)
  if (minutes !== null) settings.offlineCacheMinutes = minutes
  cacheEditing.value = false
}
// 缓存占用与清除 (2026-12-12 用户要求「缓存支持清理掉」): 打开离线页时量一次, 清除后再量
const cacheBytes = ref(0)
const cacheClearing = ref(false)
async function measureCache() { cacheBytes.value = await speechCacheBytes() }
watch(tab, which => { if (which === 'local') void measureCache() }, { immediate: true })
async function clearCache() {
  cacheClearing.value = true
  try {
    cacheBytes.value = await speechCacheBytes(true)
    toast(t('tts.cacheCleared'))
  } finally {
    cacheClearing.value = false
  }
}
const qwenShown = (group: 'female' | 'male', rows: VoiceRow[]) => qwenExpanded.value[group] ? rows : visibleOfflineVoices(rows, settings.qwenVoice)
/** 选了本机但还没下载: 说明朗读暂用在线语音 (闪退、太慢时 LocalModelPack 自己会说明) */
const qwenFallback = computed(() => settings.ttsEngine === 'qwen' && !localModel(localVoiceModelId())?.installed)

// ---- 系统 ----
const systemVoices = ref<{ name: string; lang: string }[]>([])
// 系统语音没有性别信息: 最多 12 个, 当前选中的留着
const systemRows = computed<VoiceRow[]>(() => [
  { id: '', name: t('tts.autoVoice'), traits: [], avatar: avatarOf(t('tts.tabSystem')) },
  ...capSystemRows(systemVoices.value.map(v => ({ id: v.name, name: v.name, traits: [v.lang], avatar: avatarOf(v.name) })), settings.ttsVoice),
])

// ---- API ----
const service = computed<CloudService>({
  get: () => cloudServiceOf(settings),
  set: async value => {
    // 正在填的 Key 先存进当前服务商，再切换
    ;(document.activeElement as HTMLElement | null)?.blur?.()
    // The field gets its saved value back on the next tick; switching earlier would leave this key in the next service
    await nextTick()
    applyCloudService(settings, value)
  },
})
const serviceLabel = computed(() => t(SERVICES.find(s => s.value === service.value)!.label))
const isDoubao = computed(() => settings.cloudTtsProvider === 'doubao')
const isMinimax = computed(() => settings.cloudTtsProvider === 'minimax')
const isMimo = computed(() => settings.cloudTtsProvider === 'mimo')
const isOpenai = computed(() => settings.cloudTtsProvider === 'openai')
const isCustom = computed(() => settings.cloudTtsProvider === 'custom')
const serviceModels = computed<readonly string[]>(() => isOpenai.value ? OPENAI_MODELS : MINIMAX_MODELS)
const serviceModel = computed({
  get: () => isOpenai.value ? settings.openaiModel : settings.minimaxModel,
  set: value => { if (isOpenai.value) settings.openaiModel = value; else settings.minimaxModel = value },
})
const speechUrl = computed({
  get: () => settings.customUrl,
  set: (value: string) => updateSpeechUrl(settings, value),
})
const apiKey = computed({
  get: () => settings[cloudKeyField(settings.cloudTtsProvider)],
  set: value => { settings[cloudKeyField(settings.cloudTtsProvider)] = value },
})
const hasKey = computed(() => !!apiKey.value.trim())
const cloudVoice = computed({
  get: () => settings[cloudVoiceField(settings.cloudTtsProvider)],
  set: value => { settings[cloudVoiceField(settings.cloudTtsProvider)] = value },
})
const cloudGroups = computed(() => isCustom.value ? {} : shortlistRows(Object.values(cloudVoiceRows(voicesOf(settings.cloudTtsProvider), defaultCloudVoice(settings.cloudTtsProvider))).flat(), SHORTLISTS[settings.cloudTtsProvider], cloudVoice.value))
const cloudCustom = computed(() => !voicesOf(settings.cloudTtsProvider).some(v => v.id === cloudVoice.value))
const customDraft = ref('')
function openCustom() { customDraft.value = cloudCustom.value ? cloudVoice.value : ''; push('custom') }
function useCustom() {
  const id = customDraft.value.trim()
  if (!id) return
  use('cloud', () => { cloudVoice.value = id })
  back()
}
function pickCloud(id: string) {
  use('cloud', () => { cloudVoice.value = id })
  if (!hasKey.value) push('api')
}
// 改了 API 配置就重新尝试, 不沿用上一次配置失败后的回退状态
watch([service, apiKey, cloudVoice, () => settings.customUrl, () => settings.customModel, () => settings.minimaxModel, () => settings.openaiModel, () => settings.doubaoAppId], () => resetEdgeFailure())

// ---- 试听: 一次只放一个, 再点同一个就停 ----
const preview = ref<{ key: string; phase: 'loading' | 'playing' } | null>(null)
let previewSeq = 0
/** 离线试听要在手机上现读, 等几秒才出声: 再点一次 (或换页) 就放弃这次请求 */
let offlinePreviewRequest = 0
function stopPreview() {
  previewSeq++
  if (preview.value) edgeStop()
  if (offlinePreviewRequest) cancelLocalSpeech(offlinePreviewRequest)
  offlinePreviewRequest = 0
  preview.value = null
}
/** 试听的那句话; 离线音色读不好界面语言时 (如德语女声读中文), 用它自己的语言试听, 免得听到的是替它读的默认音色 */
function previewText(engine: 'edge' | 'cloud' | 'qwen', id: string): string {
  const text = t('tts.sampleText')
  if (engine !== 'qwen') return text
  const spec = QWEN_VOICE_CATALOG.find(v => v.id === id)
  return !spec || spec.reads.includes(speechLang(text)) ? text : VOICE_SAMPLES[spec.native]
}
async function play(engine: 'edge' | 'cloud' | 'qwen', id: string) {
  const key = `${engine}:${id}`
  if (preview.value?.key === key) { stopPreview(); return }
  stopPreview()
  const seq = previewSeq
  preview.value = { key, phase: 'loading' }
  const text = previewText(engine, id)
  try {
    const blob = engine === 'edge'
      ? await edgeSynthesize(text, id, settings.ttsRate)
      : engine === 'qwen'
        ? await localSpeak(text, { model: localVoiceModelId(), lang: speechLang(text), voice: id, rate: settings.ttsRate, onRequest: request => { offlinePreviewRequest = request } })
      : await cloudSynthesize({ ...settings.$state, [cloudVoiceField(settings.cloudTtsProvider)]: id }, text, settings.ttsRate)
    if (seq !== previewSeq) return
    preview.value = { key, phase: 'playing' }
    await playAudio(blob)
  } catch (e) {
    if (seq !== previewSeq) return
    const code = engine === 'cloud' ? cloudErrorCode(e) : null
    toast(code ? t(cloudErrorTextKey(code, settings.cloudTtsProvider)) : t('tts.auditionFailed'), 'error', 6000)
  } finally {
    if (seq === previewSeq) { preview.value = null; offlinePreviewRequest = 0 }
  }
}

/** 这一行是不是当前在用的音色 */
function isCurrent(engine: Engine, id: string): boolean {
  if (native && settings.ttsEngine !== engine) return false
  switch (engine) {
    case 'edge': return settings.edgeVoice === id
    case 'qwen': return offlineVoiceOf(settings.qwenVoice).id === id
    case 'system': return settings.ttsVoice === id
    case 'cloud': return cloudVoice.value === id
  }
}

onMounted(async () => {
  focusPage()
  void refreshLocalLlm()
  if (systemSpeechAvailable()) systemVoices.value = (await listVoicesSorted()).map(v => ({ name: v.name, lang: v.lang }))
})
onBeforeUnmount(stopPreview)
</script>

<template>
  <AppModal :title="title" :back="stack.length > 1" @back="back" @close="emit('close')">
    <div ref="root" class="vp" :class="`vp-on-${page}`">
      <!-- 第二级: 来源分页 + 音色列表 -->
      <template v-if="page === 'voices'">
        <div v-if="tabs.length > 1" class="vp-tabs" role="tablist" :aria-label="t('tts.tabsLabel')">
          <button
            v-for="e in tabs"
            :key="e"
            role="tab"
            class="vp-tab"
            :class="{ active: tab === e }"
            :aria-selected="tab === e"
            :tabindex="tab === e ? 0 : -1"
            :data-autofocus="tab === e ? '' : undefined"
            @click="selectTab(e)"
          >{{ t(TAB_LABEL[e]) }}<span v-if="native && tabOfEngine(settings.ttsEngine as Engine) === e" class="vp-tab-dot" aria-hidden="true" /></button>
        </div>

        <section class="vp-page" role="tabpanel" :aria-label="t(TAB_LABEL[tab])">
          <p v-if="busy && tab !== 'system' && (tab !== 'local' || qwenUsable)" class="vp-note">{{ t('tts.previewBusy') }}</p>

          <ListenNetworkOption v-if="tab === 'edge' || tab === 'cloud'" />
          <!-- 在线 -->
          <template v-if="tab === 'edge'">
            <p class="vp-desc">{{ edgeHint }}</p>
            <template v-for="(rows, group) in edgeGroups" :key="group">
              <h3 class="vp-group">{{ t(GENDER_LABEL[group]) }}</h3>
              <ul class="vp-list">
                <li v-for="r in rows" :key="r.id" class="vp-row" :class="{ current: isCurrent('edge', r.id) }">
                  <button class="vp-pick" role="radio" :aria-checked="isCurrent('edge', r.id)" @click="use('edge', () => { settings.edgeVoice = r.id })">
                    <span class="vp-avatar" aria-hidden="true">{{ r.avatar }}</span>
                    <span class="vp-text"><span class="vp-name">{{ r.name }}<em v-if="r.tag" class="vp-tag">{{ t(r.tag === 'default' ? 'tts.tagDefault' : 'tts.tagRecommended') }}</em></span><span v-if="r.traits.length" class="vp-traits">{{ r.traits.join(' · ') }}</span></span>
                    <svg v-if="isCurrent('edge', r.id)" class="vp-check" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>
                  </button>
                  <button class="vp-play" :class="preview?.key === `edge:${r.id}` ? preview.phase : ''" :disabled="busy" :aria-label="preview?.key === `edge:${r.id}` ? t('tts.previewStop') : t('tts.previewVoice', { name: r.name })" @click="play('edge', r.id)">
                    <svg v-if="preview?.key === `edge:${r.id}`" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" /></svg>
                    <svg v-else viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M8.5 5.6a1 1 0 0 1 1.03.04l8.2 5.5a1 1 0 0 1 0 1.66l-8.2 5.5A1 1 0 0 1 8 17.47V6.53a1 1 0 0 1 .5-.93z" /></svg>
                  </button>
                </li>
              </ul>
            </template>
          </template>

          <!-- 离线 -->
          <template v-else-if="tab === 'local'">
            <template v-if="!localLlm.loaded" />
            <div v-else-if="!qwenOffered" class="vp-state">
              <p>{{ t('tts.localUnsupported') }}</p>
            </div>
            <template v-else>
            <p v-if="qwenUsable" class="vp-desc"><em v-if="localVoiceExperimental()" class="vp-tag vp-tag-exp">{{ t('tts.experimental') }}</em>{{ t('tts.tabQwenDesc') }}</p>
            <p v-if="qwenFallback" class="vp-note" role="status">{{ t('tts.hintQwenFallback') }}</p>
            <template v-if="qwenUsable">
              <template v-for="(rows, group) in qwenGroups" :key="group">
                <h3 v-if="rows.length" class="vp-group">{{ t(GENDER_LABEL[group]) }}</h3>
                <ul v-if="rows.length" class="vp-list">
                  <li v-for="r in qwenShown(group, rows)" :key="r.id" class="vp-row" :class="{ current: isCurrent('qwen', r.id) }">
                    <button class="vp-pick" role="radio" :aria-checked="isCurrent('qwen', r.id)" @click="use('qwen', () => { settings.qwenVoice = r.id })">
                      <span class="vp-avatar" aria-hidden="true">{{ r.avatar }}</span>
                      <span class="vp-text"><span class="vp-name">{{ r.name }}<em v-if="r.tag" class="vp-tag">{{ t(r.tag === 'default' ? 'tts.tagDefault' : 'tts.tagRecommended') }}</em></span><span v-if="r.traits.length" class="vp-traits">{{ r.traits.join(' · ') }}</span></span>
                      <svg v-if="isCurrent('qwen', r.id)" class="vp-check" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>
                    </button>
                    <button class="vp-play" :class="preview?.key === `qwen:${r.id}` ? preview.phase : ''" :disabled="busy" :aria-label="preview?.key === `qwen:${r.id}` ? t('tts.previewStop') : t('tts.previewVoice', { name: r.name })" @click="play('qwen', r.id)">
                      <svg v-if="preview?.key === `qwen:${r.id}`" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" /></svg>
                      <svg v-else viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M8.5 5.6a1 1 0 0 1 1.03.04l8.2 5.5a1 1 0 0 1 0 1.66l-8.2 5.5A1 1 0 0 1 8 17.47V6.53a1 1 0 0 1 .5-.93z" /></svg>
                    </button>
                  </li>
                </ul>
                <button v-if="rows.length > qwenShown(group, rows).length || qwenExpanded[group]" type="button" class="vp-more" :aria-expanded="qwenExpanded[group]" @click="qwenExpanded[group] = !qwenExpanded[group]">
                  {{ qwenExpanded[group] ? t('tts.offlineFewerVoices') : t('tts.offlineMoreVoices', { n: rows.length - qwenShown(group, rows).length }) }}
                </button>
              </template>
              <p v-if="preview?.key.startsWith('qwen:') && preview.phase === 'loading'" class="vp-note" role="status">{{ t('tts.previewOfflineWaiting') }}</p>
              <!-- 2026-12-12 用户: 提前缓存的时长自己定, 最多 1 小时; 远处的存在硬盘上 (speech_cache.rs) -->
              <h3 class="vp-group">{{ t('tts.offlineCache') }}</h3>
              <div class="segmented vp-cache" role="group" :aria-label="t('tts.offlineCache')">
                <button v-for="m in OFFLINE_CACHE_MINUTES" :key="m" type="button" :aria-pressed="settings.offlineCacheMinutes === m" :class="{ active: settings.offlineCacheMinutes === m }" @click="settings.offlineCacheMinutes = m; cacheEditing = false">{{ offlineCacheLabel(m, t) }}</button>
                <button type="button" :aria-pressed="cacheCustom" :aria-expanded="cacheEditing" :class="{ active: cacheCustom }" @click="editCache">{{ cacheCustom ? offlineCacheLabel(settings.offlineCacheMinutes, t) : t('tts.offlineCacheCustom') }}</button>
              </div>
              <form v-if="cacheEditing" class="vp-cache-custom" novalidate @submit.prevent="saveCache">
                <input v-model="cacheDraft" class="input" type="number" inputmode="numeric" :min="OFFLINE_CACHE_MIN" :max="OFFLINE_CACHE_MAX" step="1" :aria-label="t('tts.offlineCacheCustomTitle')">
                <span>{{ t('tts.offlineCacheCustomLabel') }}</span>
                <button type="submit" class="btn btn-sm btn-primary">{{ t('common.save') }}</button>
              </form>
              <p class="vp-desc vp-cache-hint">{{ t('tts.offlineCacheHint') }}</p>
              <div class="vp-cache-usage">
                <span>{{ cacheBytes ? t('tts.cacheUsage', { size: formatBytes(cacheBytes) }) : t('tts.cacheEmpty') }}</span>
                <button v-if="cacheBytes" type="button" class="btn btn-sm" :disabled="cacheClearing" @click="clearCache">{{ t('tts.cacheClear') }}</button>
              </div>
            </template>
            <div class="vp-state vp-model" :class="{ 'vp-model-installed': qwenUsable }"><LocalModelPack kind="tts" compact @ready="use('qwen', () => {})" /></div>
            </template>
          </template>

          <!-- 系统 -->
          <template v-else-if="tab === 'system'">
            <p class="vp-desc">{{ t('tts.hintSystem') }}</p>
            <div v-if="!systemSpeechAvailable()" class="vp-state">
              <p>{{ t('tts.systemUnsupported') }}</p>
              <button v-if="native" class="btn btn-sm btn-primary" @click="use('edge', () => {})">{{ t('tts.useOnline') }}</button>
            </div>
            <template v-else>
              <ul class="vp-list">
                <li v-for="r in systemRows" :key="r.id || 'auto'" class="vp-row" :class="{ current: isCurrent('system', r.id) }">
                  <button class="vp-pick" role="radio" :aria-checked="isCurrent('system', r.id)" @click="use('system', () => { settings.ttsVoice = r.id })">
                    <span class="vp-avatar" aria-hidden="true">{{ r.avatar }}</span>
                    <span class="vp-text"><span class="vp-name">{{ r.name }}</span><span v-if="r.traits.length" class="vp-traits">{{ r.traits.join(' · ') }}</span></span>
                    <svg v-if="isCurrent('system', r.id)" class="vp-check" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>
                  </button>
                </li>
              </ul>
              <p v-if="!systemVoices.length" class="vp-note">{{ t('tts.systemNone') }}</p>
            </template>
          </template>

          <!-- API -->
          <template v-else>
            <p class="vp-desc">{{ t('tts.tabCloudDesc') }}</p>
            <button class="vp-link" :class="{ attention: !hasKey }" @click="push('api')">
              <span class="vp-text"><span class="vp-name">{{ t('tts.cloudSetup') }}</span><span class="vp-traits">{{ serviceLabel }} · {{ t(hasKey ? 'tts.cloudKeySet' : 'tts.cloudKeyMissing') }}</span></span>
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 5 7 7-7 7" /></svg>
            </button>
            <div v-if="isCustom" class="vp-list">
              <div class="vp-row" :class="{ current: isCurrent('cloud', cloudVoice) }">
                <button class="vp-pick" role="radio" :aria-checked="isCurrent('cloud', cloudVoice)" :disabled="!hasKey || !cloudVoice" @click="pickCloud(cloudVoice)">
                  <span class="vp-avatar" aria-hidden="true">ID</span>
                  <span class="vp-text"><span class="vp-name">{{ cloudVoice || t('tts.cloudVoiceId') }}</span></span>
                  <svg v-if="isCurrent('cloud', cloudVoice)" class="vp-check" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>
                </button>
                <button class="btn btn-sm" :disabled="busy || !hasKey || !cloudVoice" @click="play('cloud', cloudVoice)">{{ t(preview?.key === `cloud:${cloudVoice}` ? 'tts.previewStop' : 'tts.audition') }}</button>
              </div>
            </div>
            <template v-for="(rows, group) in cloudGroups" :key="group">
              <h3 class="vp-group">{{ t(group === 'female' ? 'tts.cloudGroupFemale' : 'tts.cloudGroupMale') }}</h3>
              <ul class="vp-list">
                <li v-for="r in rows" :key="r.id" class="vp-row" :class="{ current: isCurrent('cloud', r.id) }">
                  <button class="vp-pick" role="radio" :aria-checked="isCurrent('cloud', r.id)" @click="pickCloud(r.id)">
                    <span class="vp-avatar" aria-hidden="true">{{ r.avatar }}</span>
                    <span class="vp-text"><span class="vp-name">{{ r.name }}<em v-if="r.tag" class="vp-tag">{{ t('tts.tagDefault') }}</em></span></span>
                    <svg v-if="isCurrent('cloud', r.id)" class="vp-check" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>
                  </button>
                  <button class="vp-play" :class="preview?.key === `cloud:${r.id}` ? preview.phase : ''" :disabled="busy || !hasKey" :aria-label="preview?.key === `cloud:${r.id}` ? t('tts.previewStop') : t('tts.previewVoice', { name: r.name })" @click="play('cloud', r.id)">
                    <svg v-if="preview?.key === `cloud:${r.id}`" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" /></svg>
                    <svg v-else viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M8.5 5.6a1 1 0 0 1 1.03.04l8.2 5.5a1 1 0 0 1 0 1.66l-8.2 5.5A1 1 0 0 1 8 17.47V6.53a1 1 0 0 1 .5-.93z" /></svg>
                  </button>
                </li>
              </ul>
            </template>
            <h3 v-if="!isCustom" class="vp-group">{{ t('tts.cloudGroupOther') }}</h3>
            <ul v-if="!isCustom" class="vp-list">
              <li class="vp-row" :class="{ current: isCurrent('cloud', cloudVoice) && cloudCustom }">
                <button class="vp-pick" role="radio" :aria-checked="native ? settings.ttsEngine === 'cloud' && cloudCustom : cloudCustom" @click="openCustom">
                  <span class="vp-avatar" aria-hidden="true">ID</span>
                  <span class="vp-text"><span class="vp-name">{{ t('tts.cloudVoiceCustom') }}</span><span v-if="cloudCustom && cloudVoice" class="vp-traits vp-mono">{{ cloudVoice }}</span></span>
                  <svg class="vp-chevron" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 5 7 7-7 7" /></svg>
                </button>
              </li>
            </ul>
          </template>
        </section>
      </template>

      <!-- 第三级: API 设置 -->
      <section v-else-if="page === 'api'" class="vp-page vp-form">
        <h3 class="vp-group" id="vp-service">{{ t('tts.cloudService') }}</h3>
        <div class="vp-list vp-options" role="radiogroup" aria-labelledby="vp-service">
          <button v-for="s in SERVICES" :key="s.value" class="vp-option" role="radio" :aria-checked="service === s.value" @click="service = s.value">
            <span>{{ t(s.label) }}</span>
            <svg v-if="service === s.value" class="vp-check" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>
          </button>
        </div>
        <label v-if="isCustom" class="vp-field">
          <span>{{ t('tts.cloudUrl') }}</span>
          <DraftInput v-model="speechUrl" :disabled="busy" type="url" placeholder="https://example.com/v1" />
        </label>
        <label class="vp-field">
          <span>{{ t('tts.cloudKey') }}</span>
          <DraftInput :key="settings.cloudTtsProvider" v-model="apiKey" :disabled="busy && isCustom" type="password" autocomplete="new-password" :placeholder="t('tts.cloudKeyPh')" />
        </label>
        <label v-if="isCustom" class="vp-field">
          <span>{{ t('tts.cloudModel') }}</span>
          <DraftInput v-model="settings.customModel" :disabled="busy" />
        </label>
        <label v-if="isCustom" class="vp-field">
          <span>{{ t('tts.cloudVoiceId') }}</span>
          <DraftInput v-model="settings.customVoice" :disabled="busy" :placeholder="t('tts.cloudVoiceIdPh')" />
        </label>
        <p v-if="busy && isCustom" class="vp-note">{{ t('tts.customBusy') }}</p>
        <a v-if="isMimo" class="vp-link" href="https://mimo.mi.com?ref=4FRQEQ" target="_blank" rel="noopener noreferrer">{{ t('tts.mimoRegister') }} ↗</a>
        <label v-if="isDoubao" class="vp-field">
          <span>{{ t('tts.cloudAppId') }}</span>
          <DraftInput v-model="settings.doubaoAppId" :placeholder="t('tts.cloudAppIdPh')" />
        </label>
        <button v-else-if="isMinimax || isOpenai" class="vp-link" @click="push('model')">
          <span class="vp-text"><span class="vp-name">{{ t('tts.cloudModel') }}</span><span class="vp-traits">{{ serviceModel }}</span></span>
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 5 7 7-7 7" /></svg>
        </button>
        <p class="vp-desc">{{ t(isCustom ? 'tts.customServiceHint' : isMimo ? 'tts.mimoHint' : isOpenai ? 'tts.openaiHint' : settings.cloudTtsProvider === 'bailian' ? 'tts.cloudHintBailian' : 'tts.cloudHint') }}</p>
      </section>

      <!-- Level 4: model (MiniMax, OpenAI) -->
      <section v-else-if="page === 'model'" class="vp-page vp-form">
        <div class="vp-list vp-options" role="radiogroup" :aria-label="t('tts.cloudModel')">
          <button v-for="m in serviceModels" :key="m" class="vp-option" role="radio" :aria-checked="serviceModel === m" @click="serviceModel = m; back()">
            <span>{{ m }}</span>
            <svg v-if="serviceModel === m" class="vp-check" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>
          </button>
        </div>
      </section>

      <!-- 第三级: 自定义音色 ID -->
      <section v-else class="vp-page vp-form">
        <label class="vp-field">
          <span>{{ t('tts.cloudVoiceId') }}</span>
          <input v-model="customDraft" class="input" autocomplete="off" spellcheck="false" :placeholder="t('tts.cloudVoiceIdPh')" @keydown.enter="useCustom" />
        </label>
        <p class="vp-desc">{{ t('tts.cloudCustomHint') }}</p>
        <button class="btn btn-primary vp-submit" :disabled="!customDraft.trim()" @click="useCustom">{{ t('tts.cloudCustomUse') }}</button>
      </section>
    </div>
  </AppModal>
</template>

<style scoped>
.vp { display: flex; flex-direction: column; padding: 0 var(--space-4) var(--space-4); }
/* 换分页、进下一级时面板不忽高忽低 */
.vp { min-height: min(560px, 64dvh); }

.vp-tabs {
  position: sticky; top: 0; z-index: 1;
  display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; gap: var(--space-1);
  margin: 0 calc(-1 * var(--space-4)); padding: var(--space-3) var(--space-4);
  background: var(--card);
}
.vp-tab {
  position: relative; min-height: 44px; padding: 0 var(--space-1);
  border: 0; border-radius: var(--radius-pill); background: var(--surface-2); color: var(--text-2);
  font: inherit; font-size: var(--fs-small); font-weight: var(--fw-medium); white-space: nowrap; cursor: pointer;
  transition: background var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}
.vp-tab.active { background: var(--text); color: var(--card); }
/* 圆点: 正在用的来源 (浏览别的分页时也看得出现在用的是哪个) */
.vp-tab-dot { position: absolute; top: 6px; right: 8px; width: 6px; height: 6px; border-radius: 50%; background: var(--brand); }
.vp-tab.active .vp-tab-dot { background: var(--card); }

.vp-page { display: flex; flex-direction: column; min-width: 0; }
.vp-desc { margin: 0 0 var(--space-2); color: var(--text-2); font-size: var(--fs-small); line-height: 1.55; }
.vp-note { margin: 0 0 var(--space-2); padding: var(--space-2) var(--space-3); border-radius: var(--radius-sm); background: var(--surface-2); color: var(--text-2); font-size: var(--fs-small); line-height: 1.5; }
.vp-group { margin: var(--space-4) 0 var(--space-1); color: var(--text-3); font-size: var(--fs-caption); font-weight: var(--fw-medium); }
.vp-cache { display: flex; width: 100%; }
.vp-cache button { flex: 1; justify-content: center; min-height: 44px; }
.vp-cache-hint { margin-top: var(--space-2); }
.vp-cache-usage { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); min-height: 44px; color: var(--text-2); font-size: var(--fs-small); }
.vp-cache-usage .btn { min-height: 44px; }
.vp-cache-custom { display: flex; align-items: center; gap: var(--space-2); margin-top: var(--space-2); }
.vp-cache-custom .input { width: 88px; min-height: 44px; }
.vp-cache-custom span { flex: 1; min-width: 0; color: var(--text-2); font-size: var(--fs-small); }
.vp-cache-custom .btn { min-height: 44px; }

.vp-list { display: flex; flex-direction: column; gap: 2px; margin: 0; padding: 0; list-style: none; }
.vp-row { display: flex; align-items: center; gap: var(--space-1); border-radius: var(--radius); transition: background var(--dur-fast) var(--ease); }
.vp-row.current { background: var(--brand-light); }
.vp-pick, .vp-link, .vp-option {
  display: flex; align-items: center; gap: var(--space-3); flex: 1; min-width: 0; min-height: 60px;
  padding: var(--space-2) var(--space-2); border: 0; border-radius: var(--radius); background: transparent; color: var(--text);
  font: inherit; text-align: start; cursor: pointer;
}
.vp-pick:focus-visible, .vp-link:focus-visible, .vp-option:focus-visible, .vp-play:focus-visible, .vp-tab:focus-visible { outline: 2px solid var(--brand); outline-offset: -2px; }
.vp-avatar {
  display: grid; place-items: center; flex: none; width: 40px; height: 40px; border-radius: 50%;
  background: var(--surface-2); color: var(--text-2); font-size: var(--fs-small); font-weight: var(--fw-semibold);
}
.vp-row.current .vp-avatar { background: var(--brand); color: var(--on-brand); }
.vp-text { display: flex; flex-direction: column; gap: 2px; flex: 1; min-width: 0; }
.vp-name { display: flex; align-items: center; gap: var(--space-2); min-width: 0; font-size: var(--fs-body); font-weight: var(--fw-medium); line-height: 1.4; overflow-wrap: anywhere; }
.vp-traits { overflow: hidden; color: var(--text-3); font-size: var(--fs-caption); line-height: 1.4; white-space: nowrap; text-overflow: ellipsis; }
.vp-mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.vp-tag {
  flex: none; padding: 0 var(--space-2); border-radius: var(--radius-pill); background: var(--surface-2); color: var(--text-2);
  font-size: var(--fs-caption); font-style: normal; font-weight: var(--fw-medium); line-height: 1.6;
}
.vp-row.current .vp-tag { background: var(--card); }
.vp-desc .vp-tag-exp { display: inline-block; margin-inline-end: var(--space-2); color: var(--brand); background: var(--brand-light); }
.vp-check { flex: none; color: var(--brand); }
.vp-chevron { flex: none; color: var(--text-3); }

.vp-play {
  display: grid; place-items: center; flex: none; width: 44px; height: 44px; margin-inline-end: var(--space-1);
  border: 1px solid var(--border); border-radius: 50%; background: var(--card); color: var(--text-2); cursor: pointer;
}
.vp-play:disabled { opacity: 0.4; cursor: default; }
.vp-play.loading { animation: vp-wait 1.2s var(--ease) infinite; }
.vp-play.playing { border-color: var(--brand); color: var(--brand); }
@keyframes vp-wait { 50% { opacity: 0.45; } }

.vp-link { margin: var(--space-1) 0 var(--space-2); padding-inline: var(--space-3); background: var(--surface-2); }
.vp-link.attention .vp-traits { color: var(--danger); }
.vp-link > svg { flex: none; color: var(--text-3); }

.vp-state { display: flex; flex-direction: column; align-items: flex-start; gap: var(--space-3); padding: var(--space-3); border-radius: var(--radius); background: var(--surface-2); }
.vp-state > p { margin: 0; color: var(--text-2); font-size: var(--fs-small); line-height: 1.55; }
.vp-state :deep(.btn) { min-height: 44px; }
.vp-model { margin-top: var(--space-3); }
.vp-model :deep(.model-pack) { margin: 0; padding: 0; border: 0; width: 100%; }
.vp-model :deep(.mp-note:not(.danger)) { color: var(--text-2); font-size: var(--fs-small); }
/* 已下载: 和离线页底部「语音包已下载 · 删除」同一种样子 */
.vp-model-installed { margin-top: var(--space-4); padding: var(--space-3) 0 0; border-top: 1px solid var(--border); border-radius: 0; background: transparent; }
.vp-model-installed :deep(.model-pack) { flex-direction: row; align-items: center; justify-content: space-between; }
.vp-model-installed :deep(.mp-note:not(.danger)) { color: var(--text-3); }
.vp-model:has(.model-pack:empty), .vp-model:empty { display: none; }


.vp-form { padding-top: var(--space-4); gap: var(--space-3); }
.vp-form .vp-group { margin-top: var(--space-2); }
.vp-options { gap: 0; }
.vp-option { justify-content: space-between; min-height: 52px; padding-inline: var(--space-3); }
.vp-option[aria-checked='true'] { background: var(--brand-light); }
.vp-field { display: flex; flex-direction: column; gap: var(--space-1); color: var(--text-2); font-size: var(--fs-small); }
.vp-field .input { min-height: 48px; }
.vp-form .vp-link { margin: 0; }
.vp-submit { min-height: 48px; }

@media (prefers-reduced-motion: reduce) {
  .vp-tab, .vp-row { transition: none; }
  .vp-play.loading { animation: none; opacity: 0.6; }
}
.vp-more {
  display: block;
  width: 100%;
  min-height: 44px;
  margin: calc(var(--space-1) * -1) 0 var(--space-2);
  padding: var(--space-2) 0;
  border: 0;
  background: none;
  color: var(--brand);
  font-size: var(--fs-small);
  text-align: left;
  cursor: pointer;
}
</style>
