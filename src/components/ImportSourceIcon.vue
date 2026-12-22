<script setup lang="ts">
defineProps<{ name: 'cloud' | 'files' | 'folder'; size?: number }>()
</script>

<template>
  <svg :width="size ?? 20" :height="size ?? 20" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path v-if="name === 'cloud'" d="M6 17a5 5 0 0 1-.6-9.96A7 7 0 0 1 19 9a4 4 0 0 1 0 8M12 10v11m-4-4 4 4 4-4" />
    <path v-else-if="name === 'files'" d="M8 15V4a2 2 0 0 1 2-2h6l5 5v8a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2ZM16 2v5h5M4 7a2 2 0 0 0-1 1.75V20a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2" />
    <path v-else d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
  </svg>
</template>
