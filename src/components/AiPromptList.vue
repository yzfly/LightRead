<script setup lang="ts">
// 「AI 服务」里的「我的提示词」(issue #34, 桌面与 App 的设置页共用): 新建、修改、排序、删除。
// 在 AI 对话里按这里的次序排成一排, 点一下就发给 AI。删除先确认 (列表也放在对话的「管理」弹窗里, 撤销提示会被弹窗挡住)。
import { computed, ref } from 'vue'
import AiPromptEditor from './AiPromptEditor.vue'
import { useSettings } from '../stores/settings'
import { t } from '../i18n'
import { askConfirm, deleteConfirmOptions } from '../services/confirm'
import { AI_PROMPTS_MAX, moveAiPrompt, normalizeAiPrompts, removeAiPrompt, type AiPrompt } from '../services/aiPrompts'

/** 放在弹窗里时弹窗标题已经写了「我的提示词」 */
const props = defineProps<{ hideTitle?: boolean }>()
const settings = useSettings()
const prompts = computed(() => normalizeAiPrompts(settings.aiPrompts))
/** 正在编辑的: null 不在编辑, 'new' 新建 */
const editing = ref<AiPrompt | 'new' | null>(null)

function move(id: string, delta: -1 | 1) {
  settings.aiPrompts = moveAiPrompt(prompts.value, id, delta)
}

async function remove(prompt: AiPrompt) {
  if (!(await askConfirm(t('aiPrompts.deleteConfirm', { name: prompt.name }), deleteConfirmOptions(t('aiPrompts.deleteTitle'))))) return
  settings.aiPrompts = removeAiPrompt(prompts.value, prompt.id)
}
</script>

<template>
  <div class="ai-prompts" data-testid="ai-prompts">
    <div class="apl-head">
      <span class="apl-label">{{ props.hideTitle ? '' : t('aiPrompts.title') }}</span>
      <button type="button" class="link-btn apl-add" :disabled="prompts.length >= AI_PROMPTS_MAX" @click="editing = 'new'">{{ t('aiPrompts.new') }}</button>
    </div>
    <p class="apl-hint">{{ t('aiPrompts.hint') }}</p>
    <ul v-if="prompts.length" class="apl-list">
      <li v-for="(prompt, i) in prompts" :key="prompt.id" class="apl-item">
        <button type="button" class="apl-main" :aria-label="t('aiPrompts.editNamed', { name: prompt.name })" @click="editing = prompt">
          <span class="apl-name">{{ prompt.name }}</span>
          <span class="apl-content">{{ prompt.content }}</span>
        </button>
        <div class="apl-tools">
          <button type="button" class="apl-icon" :disabled="i === 0" :title="t('aiPrompts.moveUp')" :aria-label="t('aiPrompts.moveUp')" @click="move(prompt.id, -1)">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 15 6-6 6 6"/></svg>
          </button>
          <button type="button" class="apl-icon" :disabled="i === prompts.length - 1" :title="t('aiPrompts.moveDown')" :aria-label="t('aiPrompts.moveDown')" @click="move(prompt.id, 1)">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
          </button>
          <button type="button" class="apl-icon danger" :title="t('common.delete')" :aria-label="t('aiPrompts.deleteNamed', { name: prompt.name })" @click="remove(prompt)">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg>
          </button>
        </div>
      </li>
    </ul>
    <p v-else class="apl-empty">{{ t('aiPrompts.empty') }}</p>
    <AiPromptEditor
      v-if="editing"
      :prompt="editing === 'new' ? undefined : editing"
      @close="editing = null"
    />
  </div>
</template>

<style scoped>
.ai-prompts {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  margin-top: var(--space-4);
}
.apl-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}
.apl-label {
  font-size: var(--fs-small);
  font-weight: var(--fw-medium);
  color: var(--text-2);
}
.apl-hint,
.apl-empty {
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
.link-btn:disabled {
  color: var(--text-3);
  cursor: default;
}
/* 点按范围 44px, 负边距让它不把标题行撑高 */
.apl-add {
  min-height: 44px;
  margin: calc(var(--space-3) * -1) calc(var(--space-2) * -1);
  padding: 0 var(--space-2);
}
.apl-list {
  list-style: none;
  margin: var(--space-1) 0 0;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  overflow: hidden;
}
.apl-item {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  padding-right: var(--space-1);
}
.apl-item + .apl-item {
  border-top: 1px solid var(--border);
}
.apl-main {
  flex: 1;
  min-width: 0;
  min-height: 52px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: var(--space-2) var(--space-3);
  border: 0;
  background: none;
  color: var(--text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.apl-main:hover {
  background: var(--surface-2);
}
.apl-name {
  font-size: var(--fs-body);
  font-weight: var(--fw-medium);
  overflow-wrap: anywhere;
}
.apl-content {
  max-width: 100%;
  font-size: var(--fs-caption);
  color: var(--text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.apl-tools {
  display: flex;
  flex-shrink: 0;
}
.apl-icon {
  width: 36px;
  height: 44px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: var(--radius-sm);
  background: none;
  color: var(--text-3);
  cursor: pointer;
}
@media (pointer: coarse) {
  .apl-icon {
    width: 44px;
  }
}
.apl-icon:hover:not(:disabled) {
  color: var(--text);
  background: var(--surface-2);
}
.apl-icon.danger:hover {
  color: var(--danger);
}
.apl-icon:disabled {
  opacity: 0.35;
  cursor: default;
}
</style>
