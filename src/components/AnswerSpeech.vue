<script setup lang="ts">
import { useAnswerSpeech } from '../composables/useAnswerSpeech'
import { t } from '../i18n'

const props = defineProps<{ text: string }>()
const { playing, waiting, toggle } = useAnswerSpeech(() => props.text)
</script>

<template>
  <button v-if="text.trim()" type="button" class="answer-speech" :class="{ playing }"
    :aria-label="t(playing ? 'ai.stopSpeech' : 'ai.speak')" :title="t(playing ? 'ai.stopSpeech' : 'ai.speak')" @click="toggle">
    <svg v-if="playing" viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
      <rect x="5" y="5" width="14" height="14" rx="2" />
    </svg>
    <svg v-else viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">
      <path d="M3 9h4l5-4v14l-5-4H3zM16 8a6 6 0 0 1 0 8M19 5a10 10 0 0 1 0 14" />
    </svg>
    <span>{{ t(playing ? 'ai.stopSpeech' : 'ai.speak') }}</span>
  </button>
  <small v-if="playing && waiting" role="status">{{ t('tts.reconnecting') }}</small>
</template>

<style scoped>
.answer-speech {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-1);
  min-width: var(--icon-btn);
  min-height: var(--icon-btn);
  padding: 0 var(--space-2);
  border: none;
  border-radius: var(--radius);
  background: transparent;
  color: var(--text-2);
  font-size: var(--fs-small);
  cursor: pointer;
}
.answer-speech:hover, .answer-speech:active { background: var(--surface-2); }
.answer-speech.playing { color: var(--brand); }
.answer-speech:focus-visible { box-shadow: var(--ring); }
</style>
