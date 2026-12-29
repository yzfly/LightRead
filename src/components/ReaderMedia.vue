<script setup lang="ts">
import { nextTick, onScopeDispose, ref } from 'vue'
import AppModal from './AppModal.vue'
import { t } from '../i18n'

const props = defineProps<{ image?: string; text: string; anchor?: Element; focus?: { x: number; y: number } }>()
defineEmits<{ close: [] }>()
const scale = ref(props.focus ? 2.5 : 1)
const picture = ref<HTMLImageElement>()
const aspect = ref(1)
const stage = ref<HTMLElement>()
let start = 1
let drag: { x: number; y: number } | undefined
let focus = props.focus ?? { x: .5, y: .5 }
let size = { width: 0, height: 0 }
let observer: ResizeObserver | undefined
onScopeDispose(() => observer?.disconnect())

function rememberFocus() {
  const box = stage.value, img = picture.value
  // During a rotation, the browser may clamp the old scroll position before resize runs.
  if (!box || !img || size.width !== box.clientWidth || size.height !== box.clientHeight) return
  focus = {
    x: img.clientWidth <= box.clientWidth ? .5 : (box.scrollLeft + box.clientWidth / 2) / img.clientWidth,
    y: img.clientHeight <= box.clientHeight ? .5 : (box.scrollTop + box.clientHeight / 2) / img.clientHeight,
  }
}
function center() {
  const box = stage.value, img = picture.value
  if (!box || !img) return
  size = { width: box.clientWidth, height: box.clientHeight }
  box.scrollTo(focus.x * img.clientWidth - size.width / 2, focus.y * img.clientHeight - size.height / 2)
}
async function loaded() {
  const img = picture.value
  if (!img?.naturalHeight) return
  aspect.value = img.naturalWidth / img.naturalHeight
  await nextTick()
  if (!stage.value) return
  center()
  observer = new ResizeObserver(center)
  observer.observe(stage.value)
}
async function resize(value: number) {
  const next = Math.max(1, Math.min(5, value))
  if (next === scale.value) return
  rememberFocus()
  scale.value = next
  await nextTick()
  center()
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
      <div ref="stage" class="illustration" @scroll="rememberFocus" @dblclick="resize(scale > 1 ? 1 : 2)"
        @wheel.ctrl.prevent="resize(scale - $event.deltaY / 300)"
        @pointerdown="grab" @pointermove="move" @lostpointercapture="drag = undefined"
        @touchstart="e => { if (e.touches.length === 2) start = distance(e) / scale }"
        @touchmove="e => { if (e.touches.length === 2) { e.preventDefault(); resize(distance(e) / start) } }">
        <img ref="picture" :src="image" :alt="text" draggable="false" @load="loaded"
          :style="{ '--aspect': aspect, '--scale': scale }" />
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
.illustration {
  height: min(65dvh, 85dvh - 10.5rem - var(--lr-safe-top, 0rem) - var(--lr-safe-bottom, 0rem));
  display: flex; container-type: size; direction: ltr; overflow: auto; overscroll-behavior: contain; touch-action: pan-x pan-y; cursor: grab;
}
.illustration img {
  flex: none; margin: auto; max-width: none; max-height: none; object-fit: contain;
  width: calc(100% * var(--scale)); height: calc(100% * var(--scale));
}
@supports (width: 1cqw) {
  .illustration img { width: calc(min(100cqw, 100cqh * var(--aspect)) * var(--scale)); height: auto; }
}
.zoom { padding-bottom: var(--space-4); display: flex; justify-content: center; gap: var(--space-3); margin-top: var(--space-3); }
.zoom .btn { min-height: 44px; min-width: 44px; }
.zoom .percent { min-width: 76px; font-variant-numeric: tabular-nums; }
.zoom svg { fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; }
</style>
