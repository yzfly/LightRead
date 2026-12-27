<script setup lang="ts">
// AI settings (desktop and App): what the reader asks of their own service when it translates a book.
import { textLang } from '../i18n/locale.ts'
import { computed, ref, watch } from 'vue'
import { useSettings } from '../stores/settings'
import { t } from '../i18n'
import { toast } from '../services/toast'
import { defaultTranslateInstruction } from '../services/bookTranslateApi'
import { explainPromptBox, leaveExplainPrompt, syncExplainPrompt, typeExplainPrompt } from '../services/explainPrompt'

const settings = useSettings()
const fallback = computed(() => defaultTranslateInstruction(textLang(settings.language)))
const box = ref(explainPromptBox(settings.bookTranslatePrompt, fallback.value))
watch([() => settings.bookTranslatePrompt, fallback], ([saved]) => { box.value = syncExplainPrompt(box.value, saved, fallback.value) })

function onInput(event: Event) {
  box.value = typeExplainPrompt((event.target as HTMLTextAreaElement).value, fallback.value)
}
/** Saved when the field is left: each saved change rebuilds the engine of an open book */
function onBlur() {
  settings.bookTranslatePrompt = box.value.saved
  box.value = leaveExplainPrompt(box.value, fallback.value)
}
function reset() {
  const previous = settings.bookTranslatePrompt
  settings.bookTranslatePrompt = ''
  box.value = explainPromptBox('', fallback.value)
  toast(t('settings.aiExplainPromptResetDone'), 'info', 8000, {
    label: t('settings.aiExplainPromptUndo'),
    run: () => { settings.bookTranslatePrompt = previous },
  })
}
</script>

<template>
  <div class="translate-prompt">
    <div class="tp-head">
      <label class="field-label" for="book-translate-prompt">{{ t('settings.bookTranslatePrompt') }}</label>
      <button v-if="settings.bookTranslatePrompt" type="button" class="link-btn tp-reset" @click="reset">{{ t('settings.aiExplainPromptReset') }}</button>
    </div>
    <textarea id="book-translate-prompt" :value="box.draft" class="input tp-input" rows="3" maxlength="2000" :placeholder="fallback"
      aria-describedby="book-translate-prompt-hint" @focus="box.editing = true" @input="onInput" @blur="onBlur" />
    <p id="book-translate-prompt-hint" class="field-hint">{{ t('settings.bookTranslatePromptHint') }}</p>
  </div>
</template>

<style scoped>
.translate-prompt { display: flex; flex-direction: column; gap: var(--space-1); margin-top: var(--space-4); }
.tp-head { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); }
.field-label { font-size: var(--fs-small); font-weight: var(--fw-medium); color: var(--text-2); }
.field-hint { margin: 0; font-size: var(--fs-caption); color: var(--text-3); line-height: 1.6; }
.link-btn { padding: 0; border: 0; background: none; color: var(--brand); font-size: var(--fs-small); cursor: pointer; }
.tp-reset { min-height: 44px; margin: calc(var(--space-3) * -1) calc(var(--space-2) * -1); padding: 0 var(--space-2); }
.tp-input { height: auto; padding: var(--space-2) var(--space-3); line-height: 1.6; resize: vertical; }
</style>
