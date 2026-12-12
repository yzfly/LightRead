<script setup lang="ts">
/**
 * 选中的字体还没下载时, 就地提示并下载 (App 的宋体 / 楷体预设、金句卡片字体; 字体资源见 mobile/services/fontResources.ts)。
 * 下载前正文用系统字体显示; 下载完字体加进 settings.customFonts, 调用方看着字体列表换上新字体 (本组件随之消失)。
 * 面板关掉就取消下载。
 */
import { computed, onBeforeUnmount, ref } from 'vue'
import { t } from '../i18n'

const props = defineProps<{
  /** 选中的名字 (宋体) */
  label: string
  /** 要下载的字体 (思源宋体) */
  font: string
  bytes: number
  install: (signal: AbortSignal, progress: (fraction: number) => void) => Promise<unknown>
}>()
const fraction = ref<number | null>(null)
const error = ref('')
let controller: AbortController | undefined
const size = computed(() => `${(props.bytes / 1048576).toFixed(1)} MB`)

async function start() {
  if (controller) return
  controller = new AbortController()
  const { signal } = controller
  error.value = ''
  fraction.value = 0
  try {
    await props.install(signal, value => { fraction.value = value })
  } catch (cause) {
    if (!signal.aborted) error.value = t('fontOffer.failed', { msg: cause instanceof Error ? cause.message : String(cause) })
  } finally {
    controller = undefined
    fraction.value = null
  }
}
const cancel = () => controller?.abort()
onBeforeUnmount(cancel)
</script>

<template>
  <div class="font-offer" :data-font-offer="font">
    <p v-if="error" class="font-offer-text font-offer-error" role="alert">{{ error }}</p>
    <p v-else class="font-offer-text">{{ t('fontOffer.needs', { label, font, size }) }}</p>
    <div class="font-offer-actions">
      <template v-if="fraction !== null">
        <progress :value="fraction" max="1" :aria-label="t('fontOffer.downloading', { font })" />
        <button type="button" class="btn" @click="cancel">{{ t('common.cancel') }} {{ Math.round(fraction * 100) }}%</button>
      </template>
      <button v-else type="button" class="btn btn-primary" @click="start">{{ t(error ? 'fontOffer.retry' : 'fontOffer.download') }}</button>
    </div>
  </div>
</template>

<style scoped>
.font-offer { display: flex; flex-direction: column; gap: var(--space-2); padding: var(--space-3); border-radius: var(--radius); background: var(--surface-2); }
.font-offer-text { margin: 0; font-size: var(--fs-small); line-height: 1.6; color: var(--text-2); overflow-wrap: anywhere; }
.font-offer-error { color: var(--danger); }
.font-offer-actions { display: flex; align-items: center; justify-content: flex-end; gap: var(--space-2); }
.font-offer-actions progress { flex: 1; min-width: 0; height: 6px; accent-color: var(--brand); }
.font-offer-actions .btn { min-height: 44px; flex-shrink: 0; }
</style>
