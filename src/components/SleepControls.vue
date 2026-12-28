<script setup lang="ts">
import { UI } from '../i18n/ui'
import { t } from '../i18n'
import { useSettings } from '../stores/settings'
import { sleepMinutes, type SleepMode } from '../services/sleepTimer'
import AppSwitch from './AppSwitch.vue'

defineProps<{ mode: SleepMode; chapter?: boolean }>()
const emit = defineEmits<{ select: [mode: SleepMode] }>()
const settings = useSettings()
const presets = [0, 15, 30, 60]
function saveMinutes(event: Event) {
  const input = event.target as HTMLInputElement
  if (input.validity.valid) settings.ttsSleepMinutes = sleepMinutes(input.value)
  input.value = String(settings.ttsSleepMinutes)
}
</script>

<template>
  <section class="sleep-controls" :class="{ touch: UI === 'mobile' }" :aria-label="t('tts.sleep')">
    <div class="sleep-options" :class="{ chapters: chapter }">
      <button v-for="n in presets" :key="n" :aria-pressed="mode === n" @click="emit('select', n)">
        {{ t(n ? 'tts.sleep' + n : 'tts.sleepOff') }}
      </button>
      <button v-if="chapter" :aria-pressed="mode === 'chapter'" @click="emit('select', 'chapter')">{{ t('tts.sleepChapter') }}</button>
    </div>
    <div class="sleep-duration">
      <label>
        {{ t('tts.sleepCustom') }}
        <input type="number" inputmode="numeric" required min="1" max="240" step="1"
          :value="settings.ttsSleepMinutes" @change="saveMinutes" @keydown.enter.prevent="($event.target as HTMLInputElement).blur()" />
        {{ t('tts.sleepUnit') }}
      </label>
      <button class="btn btn-sm" @click="emit('select', settings.ttsSleepMinutes)">{{ t('tts.sleepApply') }}</button>
    </div>
    <AppSwitch v-model="settings.ttsAutoSleep" class="auto-row" :label="t('tts.sleepAuto', { n: settings.ttsSleepMinutes })" />
  </section>
</template>

<style scoped>
.sleep-controls { display: flex; flex-direction: column; gap: var(--space-2); width: 100%; font-size: var(--fs-small); }
.sleep-options { display: flex; flex-wrap: wrap; gap: var(--space-1); }
.sleep-options button { flex: 1 0 auto; padding: var(--space-2) var(--space-1); border: 0; border-radius: var(--radius); background: var(--surface-2); color: var(--text); font: inherit; cursor: pointer; }
.sleep-options button[aria-pressed=true] { background: var(--brand-light); color: var(--brand); font-weight: var(--fw-medium); }
.sleep-duration, .sleep-duration label { display: flex; align-items: center; gap: var(--space-2); flex-wrap: wrap; }
.sleep-duration { justify-content: space-between; }
.sleep-duration input { width: 5em; background: var(--card); color: var(--text); border: 1px solid var(--border); border-radius: var(--radius-sm); padding: var(--space-2); font: inherit; text-align: center; }
.touch .sleep-options { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--space-2); }
.touch .sleep-options.chapters { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.touch .sleep-options button { min-height: calc(var(--space-10) + var(--space-1)); border-radius: var(--radius-icon); }
.touch .sleep-options button:nth-child(5) { grid-column: span 2; }
.touch .auto-row { order: -1; padding-bottom: var(--space-2); border-bottom: 1px solid var(--border); }
</style>
