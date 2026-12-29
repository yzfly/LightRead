<script setup lang="ts">
import { nextTick, ref } from 'vue'
import AppModal from './AppModal.vue'
import { t } from '../i18n'

defineProps<{ image?: string; text: string; anchor?: Element }>()
defineEmits<{ close: [] }>()
const scale = ref(1)
const stage = ref<HTMLElement>()
let start = 1
let drag: { x: number; y: number } | undefined
async function resize(value: number) {
  const box = stage.value
  const next = Math.max(1, Math.min(5, value))
  if (!box || next === scale.value) return
  // 缩放后让原来在正中的位置仍在正中
  const x = (box.scrollLeft + box.clientWidth / 2) / scale.value
  const y = (box.scrollTop + box.clientHeight / 2) / scale.value
  scale.value = next
  await nextTick()
  box.scrollTo(x * next - box.clientWidth / 2, y * next - box.clientHeight / 2)
}
function distance(e: TouchEvent) {
  const [a,b] = Array.from(e.touches)
  return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
}
function move(e: PointerEvent) {
  if (!drag || !stage.value) return
  stage.value.scrollTo(drag.x - e.clientX, drag.y - e.clientY)
}
function grab(e: PointerEvent) {
  if (e.pointerType !== 'mouse' || !stage.value) return
  stage.value.setPointerCapture(e.pointerId)
  drag = { x: e.clientX + stage.value.scrollLeft, y: e.clientY + stage.value.scrollTop }
}
</script>
<template>
  <AppModal :anchor="anchor" :wide="!!image" :title="t(image ? 'layout.illustration' : 'layout.note')" @close="$emit('close')">
    <template v-if="image">
      <div ref="stage" class="illustration" @dblclick="resize(scale > 1 ? 1 : 2)"
        @wheel.ctrl.prevent="resize(scale - $event.deltaY / 300)"
        @pointerdown="grab" @pointermove="move" @lostpointercapture="drag = undefined"
        @touchstart="e => { if (e.touches.length === 2) start = distance(e) / scale }"
        @touchmove="e => { if (e.touches.length === 2) { e.preventDefault(); resize(distance(e) / start) } }">
        <img :src="image" :alt="text" draggable="false" :style="{ width: scale * 100 + '%', height: scale * 100 + '%' }" />
      </div>
      <div class="zoom">
        <button type="button" class="btn btn-icon" :disabled="scale <= 1" :aria-label="t('layout.smaller')" :title="t('layout.smaller')" @click="resize(scale - .5)"><svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><path d="M4 10h12"/></svg></button>
        <button type="button" class="btn percent" :disabled="scale === 1" :aria-label="t('layout.fit')" :title="t('layout.fit')" @click="resize(1)">{{ Math.round(scale * 100) }}%</button>
        <button type="button" class="btn btn-icon" :disabled="scale >= 5" :aria-label="t('layout.larger')" :title="t('layout.larger')" @click="resize(scale + .5)"><svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><path d="M4 10h12M10 4v12"/></svg></button>
      </div>
    </template>
    <p v-else class="note">{{ text }}</p>
  </AppModal>
</template>
<style scoped>
.note { padding: 0 var(--space-4) var(--space-4); font-size: var(--fs-subtitle); line-height: 1.8; white-space: pre-line; overflow-wrap: anywhere; margin: 0; }
.illustration { height: 55dvh; overflow: auto; overscroll-behavior: contain; touch-action: pan-x pan-y; cursor: grab; }
.illustration img { display: block; max-width: none; max-height: none; object-fit: contain; }
.zoom { padding-bottom: var(--space-4); display: flex; justify-content: center; gap: var(--space-3); margin-top: var(--space-3); }
.zoom .btn { min-height: 44px; min-width: 44px; }
.zoom .percent { min-width: 76px; font-variant-numeric: tabular-nums; }
.zoom svg { fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; }
</style>
