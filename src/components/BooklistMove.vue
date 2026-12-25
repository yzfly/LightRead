<script setup lang="ts">
import { t } from '../i18n'
import { useDragOrder } from '../composables/useDragOrder'
import { useSettings } from '../stores/settings'
import { moveList } from '../services/booklistOrder'

const props = defineProps<{ lists: { id: string }[]; index: number }>()
const settings = useSettings()
function move(from: number, to: number) {
  const item = props.lists[from]
  const target = props.lists[to]
  const next = item && target && moveList(props.lists, item.id, target.id)
  if (next) settings.booklistOrder = next
}
const { dragging, start } = useDragOrder(move)
</script>

<template>
  <div v-if="lists.length > 1" class="booklist-move">
    <span class="grip" :class="{ dragging: dragging >= 0 }" :title="t('booklist.drag')" @pointerdown="start($event, index)">
      <svg width="18" height="18" viewBox="0 0 18 18" stroke="currentColor" aria-hidden="true"><path d="M2 5h14M2 9h14M2 13h14" /></svg>
    </span>
    <button v-for="step in ([-1, 1] as const)" :key="step" type="button" class="btn btn-sm btn-icon"
      :disabled="!lists[index + step]" :aria-label="t(step < 0 ? 'booklist.moveUp' : 'booklist.moveDown')"
      :title="t(step < 0 ? 'booklist.moveUp' : 'booklist.moveDown')" @click="move(index, index + step)">
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true"><path :d="step < 0 ? 'M3 10l5-5 5 5' : 'M3 6l5 5 5-5'" /></svg>
    </button>
  </div>
</template>

<style scoped>
.booklist-move { display: flex; gap: var(--space-1); align-items: center; grid-column: -3 / -1; justify-self: end; }
.grip { display: grid; place-items: center; min-width: 34px; min-height: 34px; border-radius: var(--radius-sm); color: var(--text-3); cursor: grab; touch-action: none; user-select: none; }
.grip:hover { color: var(--text); }
.dragging { cursor: grabbing; color: var(--brand); background: var(--brand-light); }
@media (pointer: coarse) { .grip { min-width: 44px; min-height: 44px; } }
</style>
