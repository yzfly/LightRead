<script setup lang="ts">
/**
 * 本机模型 (翻译 / 语音): 设备评估 / 下载 (后台进行, 可续传) / 开关 / 删除 / 闪退后的恢复。
 * 状态全局共享 (services/localLlm.ts); 这个版本不带引擎时什么都不显示。
 * kind: translate (默认, 设置页与翻译面板; 新装时就是 Hy-MT3, 见 pickTranslateModel)、book (Hy-MT3, 给已装 Hy-MT2 的人升级用;
 *   设置页里划词翻译那一栏已是 Hy-MT3 时不显示)
 * 或 tts (听书面板, 用不用由朗读引擎的选择决定, 不放开关)。
 * compact: 面板里的精简形态 —— 没有标题与分隔线; 翻译面板里只在「还没下载」时出现。
 * 翻译分标准 / 轻量 (实验, 只给手机) 两档, 显示哪一档见 translateCore 的 pickTranslateModel;
 * 设置页里标准档还没下载时, 另给一个「轻量版」的下载按钮。
 */
import { computed, onMounted, ref } from 'vue'
import { t } from '../i18n'
import { useSettings } from '../stores/settings'
import { askConfirm } from '../services/confirm'
import { toast } from '../services/toast'
import { cancelLocalModelDownload, clearLocalLlmCrash, confirmModelDownload, downloadLocalModel, isDownloadCancelled, speechCacheBytes, localLlm, localModel, localTranslateModel, localVoiceExperimental, localVoiceModelId, refreshLocalLlm, removeLocalModel } from '../services/localLlm'
import { LOCAL_TRANSLATE_LITE_MODEL, LOCAL_TRANSLATE_MODEL, LOCAL_TRANSLATE_SLOW_TPS } from '../services/translateCore'
import { BOOK_TRANSLATE_MODEL } from '../services/bookTranslateCore'
import { formatBytes } from '../services/bookInfoCore'
import { LOCAL_VOICE_MIN_SPEED, LOCAL_VOICE_SMOOTH_SPEED } from '../services/localVoiceCore'

const props = defineProps<{ compact?: boolean; kind?: 'translate' | 'tts' | 'book' }>()
const emit = defineEmits<{ ready: [] }>()
const settings = useSettings()
const voice = computed(() => props.kind === 'tts')
const book = computed(() => props.kind === 'book')
const modelId = computed(() => (voice.value ? localVoiceModelId() : book.value ? BOOK_TRANSLATE_MODEL : (localTranslateModel()?.id ?? LOCAL_TRANSLATE_MODEL)))
/** 当前显示的是轻量翻译 (实验) */
const lite = computed(() => modelId.value === LOCAL_TRANSLATE_LITE_MODEL)
/** 设置页: 标准档还没开始下载、而轻量档也带得动时, 多给一个轻量版的选择 */
const liteOffer = computed(() => {
  if (voice.value || book.value || props.compact || lite.value) return undefined
  const m = model.value
  const alt = localLlm.available ? localModel(LOCAL_TRANSLATE_LITE_MODEL) : undefined
  return m && !m.installed && !m.running && alt?.supported && !alt.installed ? alt : undefined
})
/** 文案按种类分两套: localModel.* (翻译) / localVoice.* (语音) */
const ns = computed(() => (voice.value ? 'localVoice' : 'localModel'))
const model = computed(() => (localLlm.available ? localModel(modelId.value) : undefined))
const removing = ref(false)

onMounted(() => void refreshLocalLlm())

// 设置页里离线语音那一栏: 朗读缓存占多少、清除 (听书面板「离线」页也有同样一行)
const cacheBytes = ref(0)
onMounted(async () => { if (voice.value && !props.compact) cacheBytes.value = await speechCacheBytes() })
async function clearCache() {
  cacheBytes.value = await speechCacheBytes(true)
  toast(t('tts.cacheCleared'))
}

const mb = (n: number) => Math.round(n / 1048576)
const sizeOf = (bytes: number) => (bytes >= 1073741824 ? `${(bytes / 1073741824).toFixed(1)} GB` : `${mb(bytes)} MB`)
const sizeText = computed(() => sizeOf(model.value?.size ?? 0))
const percent = computed(() => {
  const m = model.value
  return m?.size ? Math.min(100, Math.floor((m.downloaded / m.size) * 100)) : 0
})
const downloadLabel = computed(() => {
  const m = model.value
  if (!m) return ''
  if (m.running) {
    if (localLlm.phase === 'connecting' && !m.downloaded) return t('common.connecting')
    return t('localModel.progress', { pct: percent.value, done: mb(m.downloaded), total: mb(m.size) })
  }
  return m.downloaded > 0
    ? t('localModel.resume', { done: mb(m.downloaded), total: mb(m.size) })
    : t(voice.value ? 'localVoice.download' : 'localModel.download', { size: sizeText.value })
})
/** 实测速度说成人话 (token/秒对用户没有意义) */
const speedText = computed(() => {
  const m = model.value
  if (!m || m.speed === null) return t(voice.value ? 'localVoice.speedUnknown' : 'localModel.speedUnknown')
  if (voice.value) return t(m.speed < LOCAL_VOICE_MIN_SPEED ? 'localVoice.speedSlow' : m.speed < LOCAL_VOICE_SMOOTH_SPEED ? 'localVoice.speedBuffered' : 'localVoice.speedOk')
  if (m.speed < LOCAL_TRANSLATE_SLOW_TPS) return t('localModel.speedSlow')
  return t(m.speed >= 30 ? 'localModel.speedFast' : 'localModel.speedOk')
})
/** 翻译面板的精简形态只负责「邀请下载」: 装好或带不动时不占地方; 语音的状态始终要看得到 */
const visible = computed(() => {
  const m = model.value
  if (!m) return false
  // 设置页: 划词翻译那一栏已经是 Hy-MT3 时不重复列出
  if (book.value && !props.compact && localTranslateModel()?.id === BOOK_TRANSLATE_MODEL) return false
  return props.compact && !voice.value ? !m.installed && m.supported : true
})

async function download(id = modelId.value) {
  if (!(await confirmModelDownload(id))) return
  try {
    await downloadLocalModel(id)
    toast(t(`${ns.value}.ready`), 'success')
    emit('ready')
  } catch (e: any) {
    // 读者自己点了「停止下载」: 不算失败
    if (isDownloadCancelled(e)) return
    toast(t('localModel.downloadFailed', { msg: e?.message ?? e }), 'error', 8000)
  }
}

/** 停止下载 (正在下) 或删掉上次没下完的部分 (与对话模型列表 LocalChatModels 相同, 2026-12-12 回顾) */
async function discard() {
  const m = model.value
  if (!m) return
  const running = m.running
  if (!(await askConfirm(t(running ? 'localChat.stopConfirm' : 'localChat.discardConfirm'), { confirmLabel: t(running ? 'localChat.stopDownload' : 'localChat.discardPartial'), danger: true }))) return
  removing.value = true
  try {
    await cancelLocalModelDownload(modelId.value)
    if (running) toast(t('localChat.downloadStopped'))
  } catch (e: any) {
    toast(e?.message ?? String(e), 'error')
  } finally {
    removing.value = false
  }
}

async function remove() {
  if (!(await askConfirm(t(`${ns.value}.removeConfirm`), { confirmLabel: t('common.delete'), danger: true }))) return
  removing.value = true
  try {
    await removeLocalModel(modelId.value)
    cacheBytes.value = 0
  } catch (e: any) {
    toast(e?.message ?? String(e), 'error')
  } finally {
    removing.value = false
  }
}

async function retry() {
  try {
    await clearLocalLlmCrash(modelId.value)
  } catch (e: any) {
    toast(e?.message ?? String(e), 'error')
  }
}
</script>

<template>
  <div v-if="visible && model" class="model-pack" :class="{ compact }">
    <div v-if="!compact" class="mp-head">
      <span class="mp-title">{{ t(book ? 'bookModel.title' : `${ns}.title`) }}</span>
      <label v-if="!voice && !book && model.installed && !model.crashed" class="mp-switch" :title="t('localModel.use')">
        <input v-model="settings.localTranslate" type="checkbox" role="switch" :aria-label="t('localModel.use')" :aria-checked="settings.localTranslate" />
        <span class="mp-switch-track" aria-hidden="true"></span>
      </label>
    </div>
    <p v-if="!(voice && model.installed)" class="mp-note">{{ t(voice && localVoiceExperimental() ? (compact ? 'localVoice.offerQtts' : 'localVoice.descQtts') : compact ? (book ? 'bookModel.offer' : `${ns}.offer`) : lite ? 'localModel.liteDesc' : book ? 'bookModel.desc' : `${ns}.desc`, { size: sizeText }) }}</p>

    <template v-if="model.installed">
      <template v-if="model.crashed">
        <p class="mp-note danger">{{ t(`${ns}.crashed`) }}</p>
        <div class="mp-actions">
          <button class="btn btn-sm" @click="retry">{{ t('localModel.retry') }}</button>
          <button class="btn btn-sm" :disabled="removing" @click="remove">{{ t(voice ? 'localVoice.remove' : 'localModel.remove') }}</button>
        </div>
      </template>
      <template v-else>
        <p class="mp-note">{{ t(voice ? 'localVoice.installed' : lite ? 'localModel.installedLite' : 'localModel.installed', { size: sizeText }) }} · {{ speedText }}</p>
        <p v-if="voice && !compact && cacheBytes" class="mp-note">{{ t('tts.cacheUsageVoice', { size: formatBytes(cacheBytes) }) }}</p>
        <div class="mp-actions">
          <button v-if="voice && !compact && cacheBytes" class="btn btn-sm" @click="clearCache">{{ t('tts.cacheClear') }}</button>
          <button class="btn btn-sm" :disabled="removing" @click="remove">{{ t(voice ? 'localVoice.remove' : 'localModel.remove') }}</button>
        </div>
      </template>
    </template>
    <template v-else>
      <p v-if="!model.supported" class="mp-note danger">{{ t(`${ns}.unsupported`, { reasons: model.reasons.join('; ') }) }}</p>
      <template v-else>
        <div class="mp-actions">
          <button class="btn btn-sm" :class="{ 'btn-primary': !compact }" :disabled="model.running" @click="download()">{{ downloadLabel }}</button>
          <button v-if="model.running || model.downloaded > 0" class="btn btn-sm" :disabled="removing" @click="discard">{{ t(model.running ? 'localChat.stopDownload' : 'localChat.discardPartial') }}</button>
          <button v-if="liteOffer" class="btn btn-sm" @click="download(liteOffer.id)">{{ t('localModel.liteDownload', { size: sizeOf(liteOffer.size) }) }}</button>
        </div>
        <p v-if="liteOffer" class="mp-note">{{ t('localModel.liteHint') }}</p>
        <span
          v-if="model.running"
          class="mp-bar"
          role="progressbar"
          :aria-valuenow="percent"
          aria-valuemin="0"
          aria-valuemax="100"
        ><i :style="{ width: percent + '%' }" /></span>
      </template>
    </template>
  </div>
</template>

<style scoped>
.model-pack {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  min-width: 0;
  margin-top: var(--space-4);
  padding-top: var(--space-4);
  border-top: 1px solid var(--border);
}
.model-pack.compact {
  margin-top: 0;
  padding-top: var(--space-3);
}
.mp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
}
.mp-title {
  color: var(--text);
  font-size: var(--fs-body);
  font-weight: var(--fw-medium);
}
.mp-note {
  margin: 0;
  color: var(--text-2);
  font-size: var(--fs-small);
  line-height: 1.6;
}
.compact .mp-note {
  color: var(--text-3);
  font-size: var(--fs-caption);
}
.mp-note.danger {
  color: var(--danger);
}
.mp-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}
.mp-actions .btn {
  font-variant-numeric: tabular-nums;
}
@media (pointer: coarse) {
  .mp-actions .btn {
    min-height: 44px;
  }
}
.mp-bar {
  height: 3px;
  border-radius: var(--radius-pill);
  background: var(--surface-2);
  overflow: hidden;
}
.mp-bar i {
  display: block;
  height: 100%;
  background: var(--brand);
  transition: width 0.3s ease;
}
.mp-switch {
  position: relative;
  width: 40px;
  height: 24px;
  flex-shrink: 0;
}
.mp-switch input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  margin: 0;
  opacity: 0;
  cursor: pointer;
  z-index: 1;
}
.mp-switch-track {
  position: absolute;
  inset: 0;
  border-radius: var(--radius-pill);
  background: var(--border-strong);
  transition: background var(--dur) var(--ease);
}
.mp-switch-track::after {
  content: '';
  position: absolute;
  top: 3px;
  left: 3px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--on-brand);
  box-shadow: var(--shadow-sm);
  transition: transform var(--dur) var(--ease);
}
.mp-switch input:checked + .mp-switch-track {
  background: var(--brand);
}
.mp-switch input:checked + .mp-switch-track::after {
  transform: translateX(16px);
}
.mp-switch input:focus-visible + .mp-switch-track {
  outline: 2px solid var(--brand);
  outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) {
  .mp-bar i,
  .mp-switch-track,
  .mp-switch-track::after {
    transition: none;
  }
}
</style>
