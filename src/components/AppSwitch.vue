<script setup lang="ts">
defineProps<{ label: string; hint?: string }>()
const checked = defineModel<boolean>({ required: true })
</script>

<template>
  <label class="app-switch">
    <span>{{ label }}<small v-if="hint">{{ hint }}</small></span>
    <span class="control">
      <input v-model="checked" type="checkbox" role="switch" />
      <span class="track" aria-hidden="true" />
    </span>
  </label>
</template>

<style scoped>
.app-switch { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); cursor: pointer; }
small { display: block; color: var(--text-3); font-size: var(--fs-caption); line-height: 1.5; }
.control { position: relative; flex: none; display: grid; place-items: center; width: 44px; height: 44px; }
input { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; }
.track { pointer-events: none; width: 38px; height: 22px; border-radius: var(--radius-pill); background: var(--border-strong); transition: background var(--dur-fast) var(--ease); }
.track::before { content: ''; display: block; margin: 3px; width: 16px; height: 16px; border-radius: var(--radius-pill); background: var(--on-brand); transition: transform var(--dur-fast) var(--ease); }
input:checked + .track { background: var(--brand); }
input:checked + .track::before { transform: translateX(16px); }
input:focus-visible + .track { box-shadow: var(--ring); }
@media (prefers-reduced-motion: reduce) { .track, .track::before { transition: none; } }
</style>
