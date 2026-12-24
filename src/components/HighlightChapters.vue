<script setup lang="ts">
import { ref } from 'vue'
import type { ChapterGroup } from '../composables/useNotesTools'
import { t } from '../i18n'

const props = defineProps<{ groups: ChapterGroup[] }>()
const closed = ref(new Set<string>())
function toggle(id: string) {
  if (!closed.value.delete(id)) closed.value.add(id)
}
function collapseAll() {
  closed.value = new Set(props.groups.map(g => g.items[0].id))
}
</script>

<template>
  <div class="tools">
    <button type="button" class="btn btn-sm" @click="closed.clear()">{{ t('notes.expandAll') }}</button>
    <button type="button" class="btn btn-sm" @click="collapseAll">{{ t('notes.collapseAll') }}</button>
  </div>
  <template v-for="group in groups" :key="group.items[0].id">
    <button type="button" class="anno-chapter" :aria-expanded="!closed.has(group.items[0].id)" @click="toggle(group.items[0].id)">
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16"><path d="M6 3l5 5-5 5" fill="none" stroke="currentColor" stroke-width="2"/></svg>
      {{ group.chapter || t('reader.untitled') }} ({{ group.items.length }})
    </button>
    <slot v-if="!closed.has(group.items[0].id)" :items="group.items" />
  </template>
</template>

<style scoped>
.tools, .anno-chapter { display: flex; align-items: center; gap: var(--space-2); }
.tools { justify-content: flex-end; }
.anno-chapter { width: 100%; padding: var(--space-3) 0; color: var(--text-2); text-align: start; overflow-wrap: anywhere; background: none; border: none; cursor: pointer; font-size: var(--fs-small); }
svg { flex-shrink: 0; }
[aria-expanded=true] svg { transform: rotate(90deg); }
</style>
