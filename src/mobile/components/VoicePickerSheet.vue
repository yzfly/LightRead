<script setup lang="ts">
/**
 * App 听书的音色选择面板 (阅读页与论文阅读页共用)。
 * 顶部按来源分页 (在线 / 离线 / 系统 / API); 离线页里再分两套: 标准语音包 (Kokoro) 与 QwenTTS (实验性), 下面是音色列表: 点一行就选用这个来源的这个音色。
 * 下载、没填 Key、设备用不了、暂用在线语音等状态都在对应分页里说明并给出下一步;
 * API 设置、模型、自定义音色 ID 是面板里的下一级页面, 返回键 (含系统返回) 只退一级。
 * 列表数据见 services/voicePicker.ts; 朗读调度不在这里, 这里只改设置。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import AppModal from './AppModal.vue'
import LocalTtsPack from '../../components/LocalTtsPack.vue'
import LocalModelPack from '../../components/LocalModelPack.vue'
import { t } from '../../i18n'
import { useSettings } from '../../stores/settings'
import { toast } from '../../services/toast'
import { askConfirm } from '../../services/confirm'
import { DEFAULT_EDGE_VOICE, EDGE_VOICES, edgeAvailable, edgeStop, edgeSynthesize, playAudio } from '../../services/edgeTts'
import { DEFAULT_KOKORO_SID, KOKORO_VOICES } from '../../services/kokoroVoices'
import { cloudErrorCode, cloudSynthesize, DEFAULT_DOUBAO_VOICE, DEFAULT_MINIMAX_VOICE, MINIMAX_MODELS, voicesOf, type CloudProvider } from '../../services/cloudTts'
import { localModel, localVoiceExperimental, localVoiceModelId, localVoiceOffered, localVoiceReady, refreshLocalLlm } from '../../services/localLlm'
import { QWEN_VOICES } from '../../services/localVoiceCore'
import { capSystemRows, cloudVoiceRows, edgeVoiceRows, kokoroVoiceRow, avatarOf, offlineEngineOf, pickerTabs, shortlistRows, SHORTLISTS, tabOfEngine, type PickerEngine, type PickerTab, type VoiceRow } from '../../services/voicePicker'
import { listVoicesSorted, resetEdgeFailure, systemSpeechAvailable } from '../services/tts'
import { localPack, localTtsAvailable, localTtsRemove, localTtsSynthesize, refreshLocalPack } from '../services/localTts'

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
const localInstalled = computed(() => localPack.installed && !localPack.crashed)
const tab = ref<PickerTab>(tabOf(settings.ttsEngine))
// 离线页里的两套: 标准语音包 / QwenTTS。QwenTTS 带不动的设备不出现 (已下载过的除外)
const qwenOffered = computed(() => native && localVoiceOffered())
const qwenInstalled = computed(() => !!localModel(localVoiceModelId())?.installed)
const offlineOf = () => offlineEngineOf(settings.ttsEngine as Engine, { qwenOffered: qwenOffered.value, qwenInstalled: qwenInstalled.value, packInstalled: localInstalled.value })
const offline = ref<'local' | 'qwen'>(offlineOf())
// 面板里别处换了来源 (例如「改用在线语音」), 分页跟过去
watch(() => settings.ttsEngine, e => { tab.value = tabOf(e); if (e === 'local' || e === 'qwen') offline.value = offlineOf() })
// 本机模型的状态是异步读到的: 读到之前 QwenTTS 的状态未知, 读到后回到正在用 / 已安装的那套 (除非已经手动换过)
let tabPicked = false
let offlinePicked = false
watch(tabs, list => { tab.value = tabPicked && list.includes(tab.value) ? tab.value : tabOf(settings.ttsEngine) })
watch([qwenOffered, qwenInstalled], () => { if (!offlinePicked) offline.value = offlineOf() })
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
function selectOffline(e: 'local' | 'qwen') { offlinePicked = true; offline.value = e; stopPreview() }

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
const edgeHint = computed(() => t(localInstalled.value ? 'tts.hintEdgeOffline' : systemSpeechAvailable() ? 'tts.hintEdge' : 'tts.hintEdgeNoSystem'))

// ---- 离线 (Kokoro 语音包) ----
const kokoroLabels = computed(() => ({ female: t('tts.cloudGroupFemale'), male: t('tts.cloudGroupMale'), zh: t('tts.kokoroZh'), us: t('tts.kokoroUs'), uk: t('tts.kokoroUk') }))
const kokoroAll = computed(() => KOKORO_VOICES.map(v => kokoroVoiceRow(v, DEFAULT_KOKORO_SID, kokoroLabels.value)))
const kokoroGroups = computed(() => shortlistRows(kokoroAll.value, SHORTLISTS.kokoro, String(settings.localVoiceId)))
// 在这一页下完语音包: 直接用上当前音色, 不必再点一次
watch(() => localPack.installed, (now, before) => { if (now && !before && tab.value === 'local' && offline.value === 'local') use('local', () => {}) })
const removingPack = ref(false)
async function removePack() {
  if (!(await askConfirm(t('tts.localRemoveConfirm'), { confirmLabel: t('common.delete'), danger: true }))) return
  removingPack.value = true
  try {
    await localTtsRemove()
    localPack.installed = false
    localPack.downloaded = 0
    if (settings.ttsEngine === 'local') {
      settings.ttsEngine = 'edge'
      // 朗读改回在线, 但人还在离线这一页, 让他看到可以重新下载
      await nextTick()
      tab.value = 'local'
      offline.value = 'local'
    }
    await refreshLocalPack()
  } catch (e: any) {
    toast(e?.message ?? String(e), 'error')
  } finally {
    removingPack.value = false
  }
}

// ---- 离线 · QwenTTS ----
const qwenUsable = computed(() => localVoiceReady())
const qwenRows = computed<VoiceRow[]>(() => QWEN_VOICES.map(v => ({ id: v, name: t(`localVoice.${v}`), traits: [], avatar: avatarOf(t(`localVoice.${v}`)) })))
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
type Service = 'minimax-cn' | 'minimax-global' | 'doubao'
const SERVICES: { value: Service; label: string }[] = [
  { value: 'minimax-cn', label: 'tts.cloudMinimaxCn' },
  { value: 'minimax-global', label: 'tts.cloudMinimaxGlobal' },
  { value: 'doubao', label: 'tts.cloudDoubao' },
]
const service = computed<Service>({
  get: () => settings.cloudTtsProvider === 'doubao' ? 'doubao' : settings.minimaxRegion === 'global' ? 'minimax-global' : 'minimax-cn',
  set: value => {
    settings.cloudTtsProvider = (value === 'doubao' ? 'doubao' : 'minimax') as CloudProvider
    if (value !== 'doubao') settings.minimaxRegion = value === 'minimax-global' ? 'global' : 'cn'
  },
})
const serviceLabel = computed(() => t(SERVICES.find(s => s.value === service.value)!.label))
const isDoubao = computed(() => settings.cloudTtsProvider === 'doubao')
const apiKey = computed({
  get: () => isDoubao.value ? settings.doubaoApiKey : settings.minimaxApiKey,
  set: value => { if (isDoubao.value) settings.doubaoApiKey = value; else settings.minimaxApiKey = value },
})
const hasKey = computed(() => !!apiKey.value.trim())
const cloudVoice = computed({
  get: () => isDoubao.value ? settings.doubaoVoice : settings.minimaxVoice,
  set: value => { if (isDoubao.value) settings.doubaoVoice = value; else settings.minimaxVoice = value },
})
const cloudGroups = computed(() => shortlistRows(Object.values(cloudVoiceRows(voicesOf(settings.cloudTtsProvider), isDoubao.value ? DEFAULT_DOUBAO_VOICE : DEFAULT_MINIMAX_VOICE)).flat(), SHORTLISTS[isDoubao.value ? 'doubao' : 'minimax'], cloudVoice.value))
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
watch([service, apiKey, cloudVoice, () => settings.minimaxModel, () => settings.doubaoAppId], () => resetEdgeFailure())

// ---- 试听: 一次只放一个, 再点同一个就停 ----
const preview = ref<{ key: string; phase: 'loading' | 'playing' } | null>(null)
let previewSeq = 0
function stopPreview() {
  previewSeq++
  if (preview.value) edgeStop()
  preview.value = null
}
async function play(engine: 'edge' | 'local' | 'cloud', id: string) {
  const key = `${engine}:${id}`
  if (preview.value?.key === key) { stopPreview(); return }
  stopPreview()
  const seq = previewSeq
  preview.value = { key, phase: 'loading' }
  const text = t('tts.sampleText')
  try {
    const blob = engine === 'edge'
      ? await edgeSynthesize(text, id, settings.ttsRate)
      : engine === 'local'
        ? await localTtsSynthesize(text, Number(id), settings.ttsRate)
        : await cloudSynthesize({ ...settings.$state, [isDoubao.value ? 'doubaoVoice' : 'minimaxVoice']: id }, text, settings.ttsRate)
    if (seq !== previewSeq) return
    preview.value = { key, phase: 'playing' }
    await playAudio(blob)
  } catch (e) {
    if (seq !== previewSeq) return
    const code = engine === 'cloud' ? cloudErrorCode(e) : null
    toast(code ? t(`tts.cloudError.${code}`) : t('tts.auditionFailed'), 'error', 6000)
  } finally {
    if (seq === previewSeq) preview.value = null
  }
}

/** 这一行是不是当前在用的音色 */
function isCurrent(engine: Engine, id: string): boolean {
  if (native && settings.ttsEngine !== engine) return false
  switch (engine) {
    case 'edge': return settings.edgeVoice === id
    case 'local': return String(settings.localVoiceId) === id
    case 'qwen': return settings.qwenVoice === id
    case 'system': return settings.ttsVoice === id
    case 'cloud': return cloudVoice.value === id
  }
}

onMounted(async () => {
  focusPage()
  void refreshLocalPack()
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
          <p v-if="busy && tab !== 'system' && !(tab === 'local' && offline === 'qwen')" class="vp-note">{{ t('tts.previewBusy') }}</p>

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
            <div v-if="qwenOffered" class="vp-seg" role="group" :aria-label="t('tts.offlineEngines')">
              <button class="vp-seg-btn" :aria-pressed="offline === 'local'" @click="selectOffline('local')">{{ t('tts.offlineStandard') }}<span v-if="native && settings.ttsEngine === 'local'" class="vp-tab-dot" aria-hidden="true" /></button>
              <button class="vp-seg-btn" :aria-pressed="offline === 'qwen'" @click="selectOffline('qwen')">{{ t('tts.tabQwen') }}<span v-if="native && settings.ttsEngine === 'qwen'" class="vp-tab-dot" aria-hidden="true" /></button>
            </div>
            <template v-if="offline === 'local'">
            <p class="vp-desc">{{ t('tts.hintLocal') }}</p>
            <div v-if="!localTtsAvailable()" class="vp-state">
              <p>{{ t('tts.localUnsupported') }}</p>
              <button class="btn btn-sm btn-primary" @click="use('edge', () => {})">{{ t('tts.useOnline') }}</button>
            </div>
            <div v-else-if="!localInstalled" class="vp-state"><LocalTtsPack /></div>
            <template v-else>
              <template v-for="(rows, group) in kokoroGroups" :key="group">
                <h3 class="vp-group">{{ t(GENDER_LABEL[group]) }}</h3>
              <ul class="vp-list">
                <li v-for="r in rows" :key="r.id" class="vp-row" :class="{ current: isCurrent('local', r.id) }">
                  <button class="vp-pick" role="radio" :aria-checked="isCurrent('local', r.id)" @click="use('local', () => { settings.localVoiceId = Number(r.id) })">
                    <span class="vp-avatar" aria-hidden="true">{{ r.avatar }}</span>
                    <span class="vp-text"><span class="vp-name">{{ r.name }}<em v-if="r.tag" class="vp-tag">{{ t(r.tag === 'default' ? 'tts.tagDefault' : 'tts.tagRecommended') }}</em></span><span class="vp-traits">{{ r.traits.join(' · ') }}</span></span>
                    <svg v-if="isCurrent('local', r.id)" class="vp-check" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>
                  </button>
                  <button class="vp-play" :class="preview?.key === `local:${r.id}` ? preview.phase : ''" :disabled="busy" :aria-label="preview?.key === `local:${r.id}` ? t('tts.previewStop') : t('tts.previewVoice', { name: r.name })" @click="play('local', r.id)">
                    <svg v-if="preview?.key === `local:${r.id}`" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" /></svg>
                    <svg v-else viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M8.5 5.6a1 1 0 0 1 1.03.04l8.2 5.5a1 1 0 0 1 0 1.66l-8.2 5.5A1 1 0 0 1 8 17.47V6.53a1 1 0 0 1 .5-.93z" /></svg>
                  </button>
                </li>
              </ul>
              </template>
              <div class="vp-footer">
                <span>{{ t('tts.localPackInstalled') }}</span>
                <button class="btn btn-sm" :disabled="removingPack" @click="removePack">{{ t('tts.localRemove') }}</button>
              </div>
            </template>
            </template>
            <template v-else>
            <p v-if="qwenUsable" class="vp-desc"><em v-if="localVoiceExperimental()" class="vp-tag vp-tag-exp">{{ t('tts.experimental') }}</em>{{ t('tts.tabQwenDesc') }}</p>
            <p v-if="qwenFallback" class="vp-note" role="status">{{ t('tts.hintQwenFallback') }}</p>
            <ul v-if="qwenUsable" class="vp-list">
              <li v-for="r in qwenRows" :key="r.id" class="vp-row" :class="{ current: isCurrent('qwen', r.id) }">
                <button class="vp-pick" role="radio" :aria-checked="isCurrent('qwen', r.id)" @click="use('qwen', () => { settings.qwenVoice = r.id as typeof settings.qwenVoice })">
                  <span class="vp-avatar" aria-hidden="true">{{ r.avatar }}</span>
                  <span class="vp-text"><span class="vp-name">{{ r.name }}</span></span>
                  <svg v-if="isCurrent('qwen', r.id)" class="vp-check" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>
                </button>
              </li>
            </ul>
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
            <h3 class="vp-group">{{ t('tts.cloudGroupOther') }}</h3>
            <ul class="vp-list">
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
        <label class="vp-field">
          <span>{{ t('tts.cloudKey') }}</span>
          <input v-model="apiKey" class="input" type="password" autocomplete="new-password" :placeholder="t('tts.cloudKeyPh')" />
        </label>
        <label v-if="isDoubao" class="vp-field">
          <span>{{ t('tts.cloudAppId') }}</span>
          <input v-model="settings.doubaoAppId" class="input" autocomplete="off" :placeholder="t('tts.cloudAppIdPh')" />
        </label>
        <button v-else class="vp-link" @click="push('model')">
          <span class="vp-text"><span class="vp-name">{{ t('tts.cloudModel') }}</span><span class="vp-traits">{{ settings.minimaxModel }}</span></span>
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 5 7 7-7 7" /></svg>
        </button>
        <p class="vp-desc">{{ t('tts.cloudHint') }}</p>
      </section>

      <!-- 第四级: MiniMax 模型 -->
      <section v-else-if="page === 'model'" class="vp-page vp-form">
        <div class="vp-list vp-options" role="radiogroup" :aria-label="t('tts.cloudModel')">
          <button v-for="m in MINIMAX_MODELS" :key="m" class="vp-option" role="radio" :aria-checked="settings.minimaxModel === m" @click="settings.minimaxModel = m; back()">
            <span>{{ m }}</span>
            <svg v-if="settings.minimaxModel === m" class="vp-check" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>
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

.vp-seg { display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; gap: 2px; margin: 0 0 var(--space-3); padding: 2px; border-radius: var(--radius-pill); background: var(--surface-2); }
.vp-seg-btn {
  position: relative; min-height: 44px; padding: 0 var(--space-2); border: 0; border-radius: var(--radius-pill); background: transparent; color: var(--text-2);
  font: inherit; font-size: var(--fs-small); font-weight: var(--fw-medium); cursor: pointer;
}
.vp-seg-btn[aria-pressed='true'] { background: var(--card); color: var(--text); box-shadow: var(--shadow-1); }
.vp-seg-btn:focus-visible { outline: 2px solid var(--brand); outline-offset: -2px; }

.vp-link { margin: var(--space-1) 0 var(--space-2); padding-inline: var(--space-3); background: var(--surface-2); }
.vp-link.attention .vp-traits { color: var(--danger); }
.vp-link > svg { flex: none; color: var(--text-3); }

.vp-state { display: flex; flex-direction: column; align-items: flex-start; gap: var(--space-3); padding: var(--space-3); border-radius: var(--radius); background: var(--surface-2); }
.vp-state > p { margin: 0; color: var(--text-2); font-size: var(--fs-small); line-height: 1.55; }
.vp-state :deep(.btn) { min-height: 44px; }
.vp-state :deep(.local-pack) { width: 100%; }
.vp-state :deep(.local-pack-btn) { white-space: normal; text-align: start; }
.vp-model { margin-top: var(--space-3); }
.vp-model :deep(.model-pack) { margin: 0; padding: 0; border: 0; width: 100%; }
.vp-model :deep(.mp-note:not(.danger)) { color: var(--text-2); font-size: var(--fs-small); }
/* 已下载: 和离线页底部「语音包已下载 · 删除」同一种样子 */
.vp-model-installed { margin-top: var(--space-4); padding: var(--space-3) 0 0; border-top: 1px solid var(--border); border-radius: 0; background: transparent; }
.vp-model-installed :deep(.model-pack) { flex-direction: row; align-items: center; justify-content: space-between; }
.vp-model-installed :deep(.mp-note:not(.danger)) { color: var(--text-3); }
.vp-model:has(.model-pack:empty), .vp-model:empty { display: none; }

.vp-footer { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); margin-top: var(--space-4); padding-top: var(--space-3); border-top: 1px solid var(--border); color: var(--text-3); font-size: var(--fs-small); }
.vp-footer .btn { min-height: 44px; }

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
</style>
