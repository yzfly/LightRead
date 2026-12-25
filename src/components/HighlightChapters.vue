<script setup lang="ts">
import { computed, ref } from 'vue'
import type { ChapterGroup } from '../composables/useNotesTools'
import { t } from '../i18n'

const props = defineProps<{ groups: ChapterGroup[] }>()
const closed = ref(new Set<string>())
function toggle(id: string) {
  if (!closed.value.delete(id)) closed.value.add(id)
}
// 按「章节 + 第几次出现」记折叠状态: 删掉或新增第一条划线后不会自己展开
const rows = computed(() => {
  const seen = new Map<string, number>()
  return props.groups.map(group => {
    const name = group.chapter || ''
    const n = seen.get(name) ?? 0
    seen.set(name, n + 1)
    return { ...group, id: `${name}#${n}` }
  })
})
const allClosed = computed(() => rows.value.every(row => closed.value.has(row.id)))
function toggleAll() {
  closed.value = new Set(allClosed.value ? [] : rows.value.map(row => row.id))
}
</script>

<template>
  <div v-if="rows.length > 1" class="tools">
    <button type="button" class="btn btn-sm" @click="toggleAll">{{ allClosed ? t('notes.expandAll') : t('notes.collapseAll') }}</button>
  </div>
  <template v-for="group in rows" :key="group.id">
    <button type="button" class="anno-chapter" :aria-expanded="!closed.has(group.id)" @click="toggle(group.id)">
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16"><path d="M6 3l5 5-5 5" fill="none" stroke="currentColor" stroke-width="2"/></svg>
      {{ group.chapter || t('reader.untitled') }} ({{ group.items.length }})
    </button>
    <slot v-if="!closed.has(group.id)" :items="group.items" />
  </template>
</template>

<style scoped>
.tools, .anno-chapter { display: flex; align-items: center; gap: var(--space-2); }
.tools { justify-content: flex-end; }
.anno-chapter { width: 100%; padding: var(--space-3) 0; color: var(--text-2); text-align: start; overflow-wrap: anywhere; background: none; border: none; cursor: pointer; font-size: var(--fs-small); }
svg { flex-shrink: 0; }
[aria-expanded=true] svg { transform: rotate(90deg); }
</style>
