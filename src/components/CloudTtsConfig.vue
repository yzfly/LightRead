<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import AppSelect from './AppSelect.vue'
import DraftInput from './DraftInput.vue'
import { useSettings } from '../stores/settings'
import { t } from '../i18n'
import { toast } from '../services/toast'
import { updateSpeechUrl, applyCloudService, CLOUD_SERVICES, cloudErrorCode, cloudErrorTextKey, cloudKeyField, cloudServiceOf, cloudSynthesize, cloudVoiceField, MINIMAX_MODELS, OPENAI_MODELS, voicesOf, type CloudService } from '../services/cloudTts'
import { edgeStop, playAudio } from '../services/edgeTts'
import { resetEdgeFailure } from '../services/tts'

const props = defineProps<{ busy?: boolean }>()
const settings = useSettings()
const CUSTOM = '__custom__'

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
const serviceOptions = computed(() => CLOUD_SERVICES.map(s => ({ value: s.value, label: t(s.label) })))

const isDoubao = computed(() => settings.cloudTtsProvider === 'doubao')
const isMinimax = computed(() => settings.cloudTtsProvider === 'minimax')
const isMimo = computed(() => settings.cloudTtsProvider === 'mimo')
const isOpenai = computed(() => settings.cloudTtsProvider === 'openai')
const isCustom = computed(() => settings.cloudTtsProvider === 'custom')
const speechUrl = computed({
  get: () => settings.customUrl,
  set: (value: string) => updateSpeechUrl(settings, value),
})
const apiKey = computed({
  get: () => settings[cloudKeyField(settings.cloudTtsProvider)],
  set: value => { settings[cloudKeyField(settings.cloudTtsProvider)] = value },
})
const voice = computed({
  get: () => settings[cloudVoiceField(settings.cloudTtsProvider)],
  set: value => { settings[cloudVoiceField(settings.cloudTtsProvider)] = value },
})

const inCatalog = () => voicesOf(settings.cloudTtsProvider).some(v => v.id === voice.value)
const customMode = ref(!inCatalog())
const voiceChoice = computed({
  get: () => customMode.value ? CUSTOM : voice.value,
  set: value => {
    customMode.value = value === CUSTOM
    if (value !== CUSTOM) voice.value = value
  },
})
const voiceOptions = computed(() => [
  ...voicesOf(settings.cloudTtsProvider).map(v => ({
    value: v.id,
    label: v.label,
    group: t(v.gender === 'female' ? 'tts.cloudGroupFemale' : 'tts.cloudGroupMale'),
  })),
  { value: CUSTOM, label: t('tts.cloudVoiceCustom'), group: t('tts.cloudGroupOther') },
])
const modelOptions = MINIMAX_MODELS.map(m => ({ value: m, label: m }))
const openaiModelOptions = OPENAI_MODELS.map(m => ({ value: m, label: m }))

watch(() => settings.cloudTtsProvider, () => { customMode.value = !inCatalog() })

const auditioning = ref<'loading' | 'playing' | null>(null)
let auditionSeq = 0
function stopAudition() {
  auditionSeq++
  if (auditioning.value === 'playing') edgeStop()
  auditioning.value = null
}
watch(() => props.busy, busy => { if (busy) stopAudition() })
// 改了配置就重新尝试, 不沿用上一次的失败状态, 也不再放旧配置的试听
watch([service, apiKey, voice, () => settings.customUrl, () => settings.customModel, () => settings.minimaxModel, () => settings.openaiModel, () => settings.doubaoAppId], () => {
  resetEdgeFailure()
  stopAudition()
})
onBeforeUnmount(stopAudition)

async function audition() {
  if (auditioning.value) return stopAudition()
  const seq = ++auditionSeq
  auditioning.value = 'loading'
  try {
    const audio = await cloudSynthesize(settings, t('tts.sampleText'), settings.ttsRate)
    if (seq !== auditionSeq) return
    auditioning.value = 'playing'
    await playAudio(audio)
  } catch (e) {
    if (seq !== auditionSeq) return
    const code = cloudErrorCode(e)
    toast(code ? t(cloudErrorTextKey(code, settings.cloudTtsProvider)) : t('tts.auditionFailed'), 'error', 6000)
  } finally {
    if (seq === auditionSeq) auditioning.value = null
  }
}
</script>

<template>
  <div class="cloud-tts">
    <label class="cloud-field">
      <span>{{ t('tts.cloudService') }}</span>
      <AppSelect v-model="service" :options="serviceOptions" :aria-label="t('tts.cloudService')" />
    </label>
    <label v-if="isCustom" class="cloud-field">
      <span>{{ t('tts.cloudUrl') }}</span>
      <DraftInput v-model="speechUrl" :disabled="busy" type="url" placeholder="https://example.com/v1" />
    </label>
    <label class="cloud-field">
      <span>{{ t('tts.cloudKey') }}</span>
      <DraftInput :key="settings.cloudTtsProvider" v-model="apiKey" :disabled="busy && isCustom" type="password" autocomplete="new-password" :placeholder="t('tts.cloudKeyPh')" />
    </label>
    <label v-if="isCustom" class="cloud-field">
      <span>{{ t('tts.cloudModel') }}</span>
      <DraftInput v-model="settings.customModel" :disabled="busy" />
    </label>
    <a v-if="isMimo" class="cloud-mimo-link" href="https://mimo.mi.com?ref=4FRQEQ" target="_blank" rel="noopener noreferrer">{{ t('tts.mimoRegister') }} ↗</a>
    <label v-if="isDoubao" class="cloud-field">
      <span>{{ t('tts.cloudAppId') }}</span>
      <DraftInput v-model="settings.doubaoAppId" :placeholder="t('tts.cloudAppIdPh')" />
    </label>
    <label v-else-if="isMinimax" class="cloud-field">
      <span>{{ t('tts.cloudModel') }}</span>
      <AppSelect v-model="settings.minimaxModel" :options="modelOptions" :aria-label="t('tts.cloudModel')" />
    </label>
    <label v-else-if="isOpenai" class="cloud-field">
      <span>{{ t('tts.cloudModel') }}</span>
      <AppSelect v-model="settings.openaiModel" :options="openaiModelOptions" :aria-label="t('tts.cloudModel')" />
    </label>
    <div class="cloud-field">
      <span>{{ t(isCustom ? 'tts.cloudVoiceId' : 'tts.voice') }}</span>
      <div class="cloud-voice">
        <DraftInput v-if="isCustom" v-model="voice" :disabled="busy" :aria-label="t('tts.cloudVoiceId')" :placeholder="t('tts.cloudVoiceIdPh')" />
        <AppSelect v-else v-model="voiceChoice" :options="voiceOptions" :aria-label="t('tts.voice')" />
        <button class="btn btn-sm" :disabled="busy" :aria-busy="auditioning === 'loading'" @click="audition">{{ t(auditioning ? 'tts.previewStop' : 'tts.audition') }}</button>
      </div>
    </div>
    <label v-if="customMode && !isCustom" class="cloud-field">
      <span>{{ t('tts.cloudVoiceId') }}</span>
      <DraftInput v-model="voice" :placeholder="t('tts.cloudVoiceIdPh')" />
    </label>
    <p v-if="busy && isCustom" class="cloud-hint">{{ t('tts.customBusy') }}</p>
    <p class="cloud-hint">{{ t(isCustom ? 'tts.customServiceHint' : isMimo ? 'tts.mimoHint' : isOpenai ? 'tts.openaiHint' : settings.cloudTtsProvider === 'bailian' ? 'tts.cloudHintBailian' : 'tts.cloudHint') }}</p>
  </div>
</template>

<style scoped>
.cloud-tts {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  width: 100%;
  min-width: 0;
}
.cloud-field {
  display: grid;
  grid-template-columns: 4.5rem minmax(0, 1fr);
  align-items: center;
  gap: var(--space-2);
  font-size: var(--fs-small);
  color: var(--text-2);
}
.cloud-voice {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}
.cloud-voice > :first-child {
  flex: 1;
  min-width: 0;
}
.cloud-hint {
  margin: 0;
  font-size: var(--fs-caption);
  line-height: 1.5;
  color: var(--text-3);
}
</style>
