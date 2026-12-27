<script setup lang="ts">
// 「AI 服务」里的解读提示词: 读者可以改划词「AI 解读」默认问的那句话 (桌面与 App 的设置页共用)。
// 框里的字与存下的设置分开 (services/explainPrompt.ts 的 explainPromptBox): 删空时不会立刻被默认的那句填回。
// 下面给一段预览: 拿一句示例代替选中的文字, 看发给 AI 的是什么。
import { textLang } from '../i18n/locale.ts'
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useSettings } from '../stores/settings'
import { t } from '../i18n'
import { toast } from '../services/toast'
import {
  defaultExplainInstruction, explainPrompt, explainPromptBox, leaveExplainPrompt, syncExplainPrompt, typeExplainPrompt,
} from '../services/explainPrompt'

const settings = useSettings()
const lang = computed(() => (textLang(settings.language)))
const fallback = computed(() => defaultExplainInstruction(lang.value))
const custom = computed(() => settings.aiExplainPrompt.trim() !== '')
const box = ref(explainPromptBox(settings.aiExplainPrompt, fallback.value))
watch([() => settings.aiExplainPrompt, fallback], ([saved]) => {
  box.value = syncExplainPrompt(box.value, saved, fallback.value)
})
/** 发给 AI 的话 (示例): 跟着框里正在写的字变 */
/** compact: 示例默认折叠 (App 设置页) */
defineProps<{ compact?: boolean }>()
const preview = computed(() => explainPrompt(t('settings.aiExplainPromptSample'), lang.value, box.value.draft))

// 输入框跟着内容长高 (上限见样式), 不用自己拖
const inputEl = ref<HTMLTextAreaElement>()
function autosize() {
  const el = inputEl.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${el.scrollHeight + 2}px`
}
onMounted(autosize)
watch(() => box.value.draft, () => void nextTick(autosize))

function onInput(event: Event) {
  box.value = typeExplainPrompt((event.target as HTMLTextAreaElement).value, fallback.value)
  settings.aiExplainPrompt = box.value.saved
}
function onBlur() {
  box.value = leaveExplainPrompt(box.value, fallback.value)
}
function resetInitial() {
  const previous = settings.aiInitialPrompt
  settings.aiInitialPrompt = ''
  toast(t('settings.aiExplainPromptResetDone'), 'info', 8000, {
    label: t('settings.aiExplainPromptUndo'),
    run: () => { settings.aiInitialPrompt = previous },
  })
}

/** 恢复默认: 写过的提示词一下就没了, 给一次撤销的机会 */
function reset() {
  const previous = settings.aiExplainPrompt
  settings.aiExplainPrompt = ''
  box.value = explainPromptBox('', fallback.value)
  toast(t('settings.aiExplainPromptResetDone'), 'info', 8000, {
    label: t('settings.aiExplainPromptUndo'),
    run: () => {
      settings.aiExplainPrompt = previous
      box.value = explainPromptBox(previous, fallback.value)
    },
  })
}
</script>

<template>
  <div class="explain-prompt">
    <div class="ep-head">
      <label class="field-label" for="ai-initial-prompt">{{ t('settings.aiInitialPrompt') }}</label>
      <button v-if="settings.aiInitialPrompt" type="button" class="link-btn ep-reset" @click="resetInitial">{{ t('settings.aiExplainPromptReset') }}</button>
    </div>
    <textarea id="ai-initial-prompt" v-model="settings.aiInitialPrompt" class="input ep-input" rows="3"
      maxlength="2000" :placeholder="t('settings.aiInitialExample')" aria-describedby="ai-initial-hint" />
    <p id="ai-initial-hint" class="field-hint">{{ t('settings.aiInitialHint') }}</p>
  </div>
  <div class="explain-prompt">
    <div class="ep-head">
      <label class="field-label" for="ai-explain-prompt">{{ t('settings.aiExplainPrompt') }}</label>
      <button v-if="custom" type="button" class="link-btn ep-reset" @click="reset">{{ t('settings.aiExplainPromptReset') }}</button>
    </div>
    <textarea
      id="ai-explain-prompt"
      ref="inputEl"
      :value="box.draft"
      class="input ep-input"
      rows="3"
      :placeholder="fallback"
      @focus="box.editing = true"
      @input="onInput"
      @blur="onBlur"
    />
    <p class="field-hint">{{ t('settings.aiExplainPromptHint') }}</p>
    <component :is="compact ? 'details' : 'div'" class="ep-preview">
      <component :is="compact ? 'summary' : 'p'" class="ep-preview-label">{{ t('settings.aiExplainPromptPreview') }}</component>
      <p class="ep-preview-text">{{ preview }}</p>
    </component>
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
/* 点按范围 44px, 负边距让它不把标题行撑高 */
.ep-reset {
  min-height: 44px;
  margin: calc(var(--space-3) * -1) calc(var(--space-2) * -1);
  padding: 0 var(--space-2);
}
.ep-input {
  width: 100%;
  min-height: 84px;
  max-height: 50vh;
  height: auto;
  resize: none;
  overflow-y: auto;
  line-height: 1.6;
  font-family: inherit;
}
.ep-preview {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  margin-top: var(--space-1);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius);
  background: var(--surface-2);
}
.ep-preview-label {
  margin: 0;
  font-size: var(--fs-caption);
  color: var(--text-3);
}
.ep-preview-text {
  margin: 0;
  max-height: 9.6em;
  overflow-y: auto;
  font-size: var(--fs-small);
  line-height: 1.6;
  color: var(--text-2);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
summary.ep-preview-label { min-height: var(--tap-min, 44px); line-height: var(--tap-min, 44px); cursor: pointer; }
</style>
