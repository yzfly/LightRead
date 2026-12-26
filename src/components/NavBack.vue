<script setup lang="ts">
/** 二级页的返回键。桌面有常驻侧栏, 不显示; App 用 src/mobile/components/NavBack.vue */
defineProps<{ fallback?: string }>()
</script>

<template><!-- 桌面不显示 --></template>
