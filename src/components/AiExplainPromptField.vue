<script setup lang="ts">
// 「AI 服务」里的解读提示词: 读者可以改划词「AI 解读」默认问的那句话 (桌面与 App 的设置页共用)
import { computed, ref, watch } from 'vue'
import { useSettings } from '../stores/settings'
import { t } from '../i18n'
import { defaultExplainInstruction } from '../services/explainPrompt'

const settings = useSettings()
const fallback = computed(() => defaultExplainInstruction(settings.language))
const custom = computed(() => settings.aiExplainPrompt.trim() !== '')
// 没改过时框里就是默认的那句, 直接在它上面改; 改回默认或清空都算没自定义。
// 框里的字单独存: 输入途中删空不会立刻被默认的那句填回来, 离开输入框时还空着才填回
const shown = () => (custom.value ? settings.aiExplainPrompt : fallback.value)
const draft = ref(shown())
const editing = ref(false)
watch([() => settings.aiExplainPrompt, fallback], () => { if (!editing.value) draft.value = shown() })

function onInput(event: Event) {
  const next = (event.target as HTMLTextAreaElement).value
  settings.aiExplainPrompt = next.trim() === '' || next.trim() === fallback.value ? '' : next
}
function onBlur() {
  editing.value = false
  draft.value = shown()
}
function reset() {
  settings.aiExplainPrompt = ''
  draft.value = fallback.value
}
</script>

<template>
  <div class="explain-prompt">
    <div class="ep-head">
      <label class="field-label" for="ai-explain-prompt">{{ t('settings.aiExplainPrompt') }}</label>
      <button v-if="custom" type="button" class="link-btn" @click="reset">{{ t('settings.aiExplainPromptReset') }}</button>
    </div>
    <textarea id="ai-explain-prompt" v-model="draft" class="input ep-input" rows="3" :placeholder="fallback" @focus="editing = true" @input="onInput" @blur="onBlur" />
    <p class="field-hint">{{ t('settings.aiExplainPromptHint') }}</p>
  </div>
</template>

<style scoped>
.explain-prompt {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  margin-top: var(--space-4);
}
.ep-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}
.field-label {
  font-size: var(--fs-small);
  font-weight: var(--fw-medium);
  color: var(--text-2);
}
.field-hint {
  margin: 0;
  font-size: var(--fs-caption);
  color: var(--text-3);
  line-height: 1.6;
}
.link-btn {
  padding: 0;
  border: 0;
  background: none;
  color: var(--brand);
  font-size: var(--fs-small);
  cursor: pointer;
}
.ep-input {
  width: 100%;
  min-height: 84px;
  height: auto;
  resize: vertical;
  line-height: 1.6;
  font-family: inherit;
}
</style>
