<script setup lang="ts" generic="T extends string | number | boolean">
defineProps<{ label: string; options: readonly { value: T; label: string }[] }>()
const value = defineModel<T>({ required: true })
</script>

<!-- 阅读器面板的一行: 左名称 + 分段选择. --tp-label 由面板给出, 各行对齐 -->
<template>
  <div class="segment-row">
    <span class="name">{{ label }}</span>
    <div class="seg" role="group" :aria-label="label">
      <button v-for="option in options" :key="String(option.value)" type="button" :class="{ active: value === option.value }"
        :aria-pressed="value === option.value" @click="value = option.value">{{ option.label }}</button>
    </div>
  </div>
</template>

<style scoped>
.segment-row { display: flex; align-items: center; gap: 10px; min-width: 0; }
.name { width: var(--tp-label, 56px); flex-shrink: 0; color: var(--text-2); overflow-wrap: anywhere; }
.seg { display: flex; flex: 1; min-width: 0; border: 1px solid var(--border); border-radius: var(--radius-sm); overflow: hidden; }
button { flex: 1 1 auto; min-width: 0; height: 30px; padding: 0 var(--space-1); border: 0; background: var(--card); color: var(--text-2); font: inherit; font-size: var(--fs-small); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer; }
button + button { border-left: 1px solid var(--border); }
.active { background: var(--brand-light); color: var(--brand); font-weight: var(--fw-medium); }
button:focus-visible { outline: 2px solid var(--brand); outline-offset: -2px; }
@media (pointer: coarse) { button { height: 44px; } }
</style>
