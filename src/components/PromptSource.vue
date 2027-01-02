<script setup lang="ts">
// Under a saved prompt in the AI chat (desktop and App): how much of the chapter was sent along, or that none of it was.
import { computed } from 'vue'
import { t } from '../i18n'
import type { PromptAttachment } from '../services/promptChapter.ts'

const props = defineProps<{ attached?: PromptAttachment }>()
const text = computed(() => {
  const a = props.attached
  if (!a) return ''
  if (a.scope === 'none') return a.notes ? t('ai.sourceNotesOnly', { n: a.notes }) : t('ai.sourceNone')
  const key = a.scope === 'nearby' ? 'ai.sourceNearby' : a.cut ? 'ai.sourceCut' : 'ai.sourceChapter'
  return t(key, { n: a.chars }) + (a.notes ? t('ai.sourceNotes', { n: a.notes }) : '')
})
</script>

<template>
  <p v-if="text" class="prompt-source" :class="{ missing: attached?.scope === 'none' }">{{ text }}</p>
</template>

<style scoped>
.prompt-source {
  margin: var(--space-1) 0 0;
  font-size: var(--fs-caption);
  color: var(--text-3);
}
.prompt-source.missing {
  color: var(--danger);
}
</style>
