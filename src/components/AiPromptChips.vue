<script setup lang="ts">
// AI 对话输入框上方的一排「我的提示词」(issue #34, 桌面阅读页与 App 的 AiChatPanel 共用):
// 点一下就把这条提示词发给 AI (气泡里显示名字); 「＋」新建 (输入框里写了字就带进来), 「管理」改、排、删。
import { computed, ref } from 'vue'
import AppModal from './AppModal.vue'
import AiPromptEditor from './AiPromptEditor.vue'
import AiPromptList from './AiPromptList.vue'
import { useSettings } from '../stores/settings'
import { t } from '../i18n'
import { AI_PROMPTS_MAX, normalizeAiPrompts, type AiPrompt } from '../services/aiPrompts'

const props = defineProps<{ disabled?: boolean; draft?: string }>()
const emit = defineEmits<{ use: [prompt: AiPrompt] }>()
const settings = useSettings()
const prompts = computed(() => normalizeAiPrompts(settings.aiPrompts))
const creating = ref(false)
const managing = ref(false)
</script>

<template>
  <div class="prompt-chips" role="group" :aria-label="t('aiPrompts.title')">
    <button
      v-for="prompt in prompts"
      :key="prompt.id"
      type="button"
      class="pc-chip"
      :disabled="props.disabled"
      :title="prompt.content"
      @click="emit('use', prompt)"
    >{{ prompt.name }}</button>
    <button
      v-if="prompts.length < AI_PROMPTS_MAX"
      type="button"
      class="pc-chip pc-tool"
      :title="t('aiPrompts.newHint')"
      @click="creating = true"
    >
      <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
      <span>{{ prompts.length ? t('aiPrompts.newShort') : t('aiPrompts.saveFirst') }}</span>
    </button>
    <button v-if="prompts.length" type="button" class="pc-chip pc-tool" @click="managing = true">{{ t('aiPrompts.manage') }}</button>

    <AiPromptEditor v-if="creating" :content="props.draft?.trim() || undefined" @close="creating = false" />
    <AppModal v-if="managing" :title="t('aiPrompts.title')" @close="managing = false">
      <div class="pc-manage"><AiPromptList hide-title /></div>
    </AppModal>
  </div>
</template>

<style scoped>
.prompt-chips {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1);
  max-height: 92px;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.pc-chip {
  max-width: 100%;
  min-height: 36px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0 var(--space-3);
  border: 1px solid var(--border);
  border-radius: var(--radius-pill);
  background: var(--card);
  color: var(--text);
  font: inherit;
  font-size: var(--fs-small);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}
.pc-chip:hover:not(:disabled),
.pc-chip:active:not(:disabled) {
  background: var(--surface-2);
}
.pc-chip:disabled {
  opacity: 0.5;
  cursor: default;
}
.pc-tool {
  border-style: dashed;
  color: var(--text-2);
}
.pc-manage {
  padding: 0 var(--space-5) var(--space-4);
}
.pc-manage :deep(.ai-prompts) {
  margin-top: var(--space-3);
}
/* 触屏: 点按范围 44px */
@media (pointer: coarse) {
  .pc-chip {
    min-height: 44px;
  }
}
@media (max-width: 720px) {
  .pc-manage {
    padding-inline: var(--space-4);
  }
}
</style>
