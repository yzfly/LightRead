<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'

/** Drag handle on the right edge of a column. Arrow keys move it too, double-click goes back to the default width. */
const props = defineProps<{ min: number; max: number; initial: number; label: string }>()
const width = defineModel<number>({ required: true })
const dragging = ref(false)
let stop: (() => void) | null = null

function set(value: number) {
  width.value = Math.round(Math.min(props.max, Math.max(props.min, value)))
}

function start(e: PointerEvent) {
  if (e.button !== 0) return
  e.preventDefault()
  stop?.()
  const handle = e.currentTarget as HTMLElement
  handle.setPointerCapture(e.pointerId)
  const from = e.clientX
  const base = width.value
  const move = (ev: PointerEvent) => set(base + ev.clientX - from)
  stop = () => {
    handle.removeEventListener('pointermove', move)
    handle.removeEventListener('lostpointercapture', end)
    dragging.value = false
    stop = null
  }
  const end = () => stop?.()
  handle.addEventListener('pointermove', move)
  handle.addEventListener('lostpointercapture', end)
  dragging.value = true
}

function onKey(e: KeyboardEvent) {
  const step = e.shiftKey ? 32 : 8
  if (e.key === 'ArrowLeft') set(width.value - step)
  else if (e.key === 'ArrowRight') set(width.value + step)
  else if (e.key === 'Home') set(props.min)
  else if (e.key === 'End') set(props.max)
  else return
  e.preventDefault()
}

onBeforeUnmount(() => stop?.())
</script>

<template>
  <div
    class="column-resizer"
    :class="{ dragging }"
    role="separator"
    aria-orientation="vertical"
    tabindex="0"
    :title="label"
    :aria-label="label"
    :aria-valuemin="min"
    :aria-valuemax="max"
    :aria-valuenow="width"
    @pointerdown="start"
    @dblclick="set(initial)"
    @keydown="onKey"
  />
</template>

<style scoped>
.column-resizer {
  position: absolute;
  z-index: 3;
  top: 0;
  bottom: 0;
  right: calc(-1 * var(--space-1));
  width: var(--space-2);
  cursor: col-resize;
  touch-action: none;
}
.column-resizer::after {
  content: '';
  position: absolute;
  inset: 0 calc(50% - 1px);
  background: var(--brand);
  opacity: 0;
  transition: opacity var(--dur-fast) var(--ease);
}
.column-resizer:hover::after {
  opacity: 0.4;
}
.column-resizer:focus {
  outline: none;
}
.column-resizer.dragging::after,
.column-resizer:focus-visible::after {
  opacity: 1;
}
</style>
