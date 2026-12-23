<script setup lang="ts">
import { ref } from 'vue'
import AppModal from './AppModal.vue'
import { t } from '../i18n'

defineProps<{ image?: string; text: string }>()
defineEmits<{ close: [] }>()
const scale = ref(1)
const stage = ref<HTMLElement>()
let start = 1
let drag: { x: number; y: number } | undefined
function resize(value: number) { scale.value = Math.max(1, Math.min(5, value)) }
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
  <AppModal :wide="!!image" :title="t(image ? 'layout.illustration' : 'layout.note')" @close="$emit('close')">
    <template v-if="image">
      <div ref="stage" class="illustration" @dblclick="resize(scale > 1 ? 1 : 2)"
        @wheel.ctrl.prevent="resize(scale - $event.deltaY / 300)"
        @pointerdown="grab" @pointermove="move" @lostpointercapture="drag = undefined"
        @touchstart="e => { if (e.touches.length === 2) start = distance(e) / scale }"
        @touchmove="e => { if (e.touches.length === 2) { e.preventDefault(); resize(distance(e) / start) } }">
        <img :src="image" :alt="text" draggable="false" :style="{ width: scale * 100 + '%', height: scale * 100 + '%' }" />
      </div>
      <div class="zoom">
        <button class="btn" :aria-label="t('layout.smaller')" @click="resize(scale - .5)">−</button>
        <button class="btn" :aria-label="t('layout.fit')" @click="resize(1)">{{ Math.round(scale * 100) }}%</button>
        <button class="btn" :aria-label="t('layout.larger')" @click="resize(scale + .5)">+</button>
      </div>
    </template>
    <p v-else class="note">{{ text }}</p>
  </AppModal>
</template>
<style scoped>
.note { padding: var(--space-4) var(--space-5); line-height: 1.8; white-space: pre-line; overflow-wrap: anywhere; margin: 0; }
.illustration { height: 55dvh; overflow: auto; overscroll-behavior: contain; touch-action: pan-x pan-y; cursor: grab; }
.illustration img { display: block; max-width: none; max-height: none; object-fit: contain; }
.zoom { padding-bottom: var(--space-4); display: flex; justify-content: center; gap: var(--space-3); margin-top: var(--space-3); }
</style>
