<script setup lang="ts">
/**
 * 听书面板里「离线」语音的那一行 (阅读页与论文阅读页共用):
 * 语音可用时选音色 (目录见 services/offlineVoices.ts); 否则给出下载 / 设备不合适 / 太慢 / 闪退后的说明 (LocalModelPack)。
 */
import { computed, onMounted } from 'vue'
import AppSelect from './AppSelect.vue'
import LocalModelPack from './LocalModelPack.vue'
import { t } from '../i18n'
import { useSettings } from '../stores/settings'
import { localModel, localVoiceModelId, refreshLocalLlm } from '../services/localLlm'
import { voiceModelUsable } from '../services/localVoiceCore'
import { OFFLINE_CACHE_MINUTES, OFFLINE_VOICES, offlineCacheLabel, offlineVoiceOf } from '../services/offlineVoices'

defineEmits<{ ready: [] }>()
const settings = useSettings()
const usable = computed(() => voiceModelUsable(localModel(localVoiceModelId())))
// 设置里的 id 不在目录里时, 下拉框显示实际在读的默认音色
const voice = computed({
  get: () => offlineVoiceOf(settings.qwenVoice).id,
  set: id => { settings.qwenVoice = id },
})
onMounted(() => void refreshLocalLlm())
</script>

<template>
  <template v-if="usable">
    <label>{{ t('tts.voice') }}</label>
    <AppSelect v-model="voice" class="input" :aria-label="t('tts.voice')">
      <option v-for="v in OFFLINE_VOICES" :key="v.id" :value="v.id">{{ t(v.nameKey) }}{{ v.descKey ? ` · ${t(v.descKey)}` : '' }}</option>
    </AppSelect>
    <!-- 提前缓存 (2026-12-12 用户要求, 最多 1 小时; 远处的存在硬盘上) -->
    <label>{{ t('tts.offlineCache') }}</label>
    <AppSelect v-model="settings.offlineCacheMinutes" class="input" :aria-label="t('tts.offlineCache')" :title="t('tts.offlineCacheHint')">
      <option v-for="m in OFFLINE_CACHE_MINUTES" :key="m" :value="m">{{ offlineCacheLabel(m, t) }}</option>
    </AppSelect>
  </template>
  <LocalModelPack v-else kind="tts" compact @ready="$emit('ready')" />
</template>
