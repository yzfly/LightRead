<script setup lang="ts">
// 新建 / 修改一条存的提示词 (services/aiPrompts.ts)。设置页的列表与 AI 对话里的「＋」共用;
// 存进设置后就随设置同步。从对话里新建时, 输入框里已经写的话带进来当内容。
import { computed, reactive } from 'vue'
import AppModal from './AppModal.vue'
import { useSettings } from '../stores/settings'
import { t } from '../i18n'
import { toast } from '../services/toast'
import {
  AI_PROMPT_CONTENT_MAX, AI_PROMPT_NAME_MAX, AI_PROMPTS_MAX, aiPromptProblem, normalizeAiPrompts, saveAiPrompt,
  type AiPrompt, type AiPromptProblem,
} from '../services/aiPrompts'

/** 出错提示里的上限 */
const PROBLEM_MAX: Partial<Record<AiPromptProblem, number>> = {
  nameTooLong: AI_PROMPT_NAME_MAX, contentTooLong: AI_PROMPT_CONTENT_MAX, tooMany: AI_PROMPTS_MAX,
}

const props = defineProps<{ prompt?: AiPrompt; content?: string }>()
const emit = defineEmits<{ close: []; saved: [prompt: AiPrompt] }>()
const settings = useSettings()

const draft = reactive({ name: props.prompt?.name ?? '', content: props.prompt?.content ?? props.content ?? '' })
const touched = reactive({ name: false, content: false })
const problem = computed(() => aiPromptProblem(draft, normalizeAiPrompts(settings.aiPrompts), props.prompt?.id))
/** 空着的那一栏离开过才说, 刚打开时不满屏报错 */
const shownProblem = computed(() => {
  const p = problem.value
  if (p === 'nameEmpty' && !touched.name) return null
  if (p === 'contentEmpty' && !touched.content) return null
  return p
})

function save() {
  touched.name = touched.content = true
  if (problem.value) return
  const before = normalizeAiPrompts(settings.aiPrompts)
  const next = saveAiPrompt(before, draft, props.prompt?.id)
  settings.aiPrompts = next
  const saved = props.prompt ? next.find(p => p.id === props.prompt?.id) : next[next.length - 1]
  toast(t('aiPrompts.saved'), 'success')
  if (saved) emit('saved', saved)
  emit('close')
}
</script>

<template>
  <AppModal
    :title="prompt ? t('aiPrompts.editTitle') : t('aiPrompts.newTitle')"
    :description="t('aiPrompts.editorDesc')"
    initial-focus="#ai-prompt-name"
    @close="emit('close')"
  >
    <form class="prompt-editor" @submit.prevent="save">
      <label class="pe-field">
        <span class="pe-label">{{ t('aiPrompts.name') }}</span>
        <input
          id="ai-prompt-name"
          v-model="draft.name"
          class="input"
          type="text"
          :maxlength="AI_PROMPT_NAME_MAX"
          :placeholder="t('aiPrompts.namePh')"
          @blur="touched.name = true"
        />
      </label>
      <label class="pe-field">
        <span class="pe-label">{{ t('aiPrompts.content') }}</span>
        <textarea
          id="ai-prompt-content"
          v-model="draft.content"
          class="input pe-content"
          rows="6"
          :maxlength="AI_PROMPT_CONTENT_MAX"
          :placeholder="t('aiPrompts.contentPh')"
          @blur="touched.content = true"
        />
      </label>
      <p v-if="shownProblem" class="pe-error" role="alert">{{ t(`aiPrompts.problem.${shownProblem}`, { max: PROBLEM_MAX[shownProblem] ?? 0 }) }}</p>
      <div class="pe-actions">
        <button type="button" class="btn" @click="emit('close')">{{ t('common.cancel') }}</button>
        <button type="submit" class="btn btn-primary" :disabled="!!problem">{{ t('aiPrompts.save') }}</button>
      </div>
    </form>
  </AppModal>
</template>

<style scoped>
.prompt-editor {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-4) var(--space-5) var(--space-4);
}
@media (max-width: 720px) {
  .prompt-editor {
    padding-inline: var(--space-4);
  }
}
.pe-field {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}
.pe-label {
  font-size: var(--fs-small);
  font-weight: var(--fw-medium);
  color: var(--text-2);
}
.pe-content {
  width: 100%;
  min-height: 140px;
  max-height: 50vh;
  resize: vertical;
  line-height: 1.6;
  font-family: inherit;
}
.pe-error {
  margin: 0;
  font-size: var(--fs-small);
  color: var(--danger);
}
.pe-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-2);
}
.pe-actions .btn {
  min-height: 44px;
}
</style>
