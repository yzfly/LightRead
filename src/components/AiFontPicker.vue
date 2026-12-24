<script setup lang="ts">
import { t } from '../i18n'
import { useSettings } from '../stores/settings'
const settings = useSettings()
</script>

<template>
  <div class="ai-font-picker" role="group" :aria-label="t('ai.fontSize')">
    <span>{{ t('ai.fontSize') }}</span>
    <div class="segmented">
      <button v-for="size in (['small', 'medium', 'large'] as const)" :key="size" type="button"
        :class="{ active: settings.aiFontSize === size }" :aria-pressed="settings.aiFontSize === size"
        @click="settings.aiFontSize = size">{{ t(`ai.font.${size}`) }}</button>
    </div>
  </div>
</template>

<style scoped>
.ai-font-picker { display: flex; align-items: center; flex-wrap: wrap; justify-content: space-between; gap: var(--space-1); color: var(--text-2); font-size: var(--fs-small); }
</style>
