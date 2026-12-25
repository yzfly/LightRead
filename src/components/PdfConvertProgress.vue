<script setup lang="ts">
/** PDF 转电子书 / 扫描版识别途中占满阅读区的进度 */
import { computed, ref, watch } from 'vue'
import { t } from '../i18n'
import type { ReflowProgress } from '../services/pdfReflow/convert'

const props = defineProps<{ progress: ReflowProgress }>()
defineEmits<{ original: [] }>()
const ocr = computed(() => props.progress.stage === 'ocr')
const percent = computed(() => Math.round(props.progress.fraction * 100))

// 剩余时间: 最近几页真正识别所用时间的平均 (续转时已存好的页一闪而过, 不算)
const minutes = ref<number | null>(null)
const recent: number[] = []
let pageStart = performance.now()
watch(() => (props.progress.stage === 'ocr' ? props.progress.page : 0), page => {
  const now = performance.now()
  if (now - pageStart > 300 && page > 1) recent.push(now - pageStart)
  pageStart = now
  if (recent.length > 8) recent.shift()
  if (props.progress.stage !== 'ocr' || recent.length < 2) return
  const average = recent.reduce((a, b) => a + b, 0) / recent.length
  minutes.value = Math.ceil(average * (props.progress.total - page + 1) / 60000)
})
</script>

<template>
  <p class="convert-text">{{ progress.stage === 'ocr' ? t('pdfOcr.reading', { page: progress.page, total: progress.total }) : t('reader.pdfConverting', { pct: percent }) }}</p>
  <div class="convert-bar" role="progressbar" :aria-label="t('reader.pdfToEbook')" :aria-valuenow="percent" aria-valuemin="0" aria-valuemax="100">
    <span :style="{ transform: `scaleX(${percent / 100})` }" />
  </div>
  <p v-if="minutes !== null" class="convert-eta">{{ minutes > 1 ? t('pdfOcr.remaining', { minutes }) : t('pdfOcr.remainingSoon') }}</p>
  <p class="convert-hint">{{ ocr ? t('pdfOcr.resumeHint') : t('reader.pdfConvertHint') }}</p>
  <button class="btn" @click="$emit('original')">{{ ocr ? t('pdfOcr.pause') : t('reader.pdfViewOriginalNow') }}</button>
</template>

<style scoped>
.convert-text { margin: 0; color: var(--text-2); font-size: var(--fs-body); font-variant-numeric: tabular-nums; }
.convert-bar { width: min(280px, 70vw); height: 4px; border-radius: var(--radius-pill); background: color-mix(in srgb, currentColor 14%, transparent); overflow: hidden; }
.convert-bar span { display: block; height: 100%; border-radius: inherit; background: var(--brand); transform-origin: left; transition: transform 0.4s cubic-bezier(0.22, 1, 0.36, 1); }
.convert-eta { margin: 0; color: var(--text-3); font-size: var(--fs-small); font-variant-numeric: tabular-nums; }
.convert-hint { max-width: min(320px, 80vw); margin: 0; color: var(--text-3); font-size: var(--fs-small); line-height: 1.6; text-align: center; text-wrap: balance; }
@media (prefers-reduced-motion: reduce) { .convert-bar span { transition: none; } }
</style>
