<script setup lang="ts">
import { t } from '../i18n'
import { useSettings } from '../stores/settings'
import { moveList } from '../services/booklistOrder'

const props = defineProps<{ lists: { id: string }[]; index: number }>()
const settings = useSettings()
function move(target: number) {
  const to = props.lists[target]
  if (!to) return
  const next = moveList(props.lists, props.lists[props.index].id, to.id)
  if (next) settings.booklistOrder = next
}
function start(event: PointerEvent) {
  if (!event.isPrimary || event.button !== 0) return
  const handle = event.currentTarget as HTMLElement
  handle.setPointerCapture(event.pointerId)
}
function drop(event: PointerEvent) {
  const handle = event.currentTarget as HTMLElement
  if (!handle.hasPointerCapture(event.pointerId)) return
  const target = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-list-index]')
  if (target && handle.closest('.booklist-manage-list')?.contains(target)) move(Number(target.dataset.listIndex))
}
</script>

<template>
  <div v-if="lists.length > 1" class="booklist-move">
    <span class="grip" :title="t('booklist.drag')" @pointerdown="start" @pointerup="drop">
      <svg width="18" height="18" viewBox="0 0 18 18" stroke="currentColor" aria-hidden="true"><path d="M2 5h14M2 9h14M2 13h14" /></svg>
    </span>
    <button v-for="step in ([-1, 1] as const)" :key="step" type="button" class="btn btn-sm btn-icon"
      :disabled="!lists[index + step]" :aria-label="t(step < 0 ? 'booklist.moveUp' : 'booklist.moveDown')"
      :title="t(step < 0 ? 'booklist.moveUp' : 'booklist.moveDown')" @click="move(index + step)">
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true"><path :d="step < 0 ? 'M3 10l5-5 5 5' : 'M3 6l5 5 5-5'" /></svg>
    </button>
  </div>
</template>

<style scoped>
.booklist-move { display: flex; gap: var(--space-1); align-items: center; grid-column: -3 / -1; justify-self: end; }
.grip { display: flex; padding: var(--space-2); color: var(--text-2); cursor: grab; touch-action: none; user-select: none; }
.grip:active { cursor: grabbing; color: var(--brand); }
</style>
