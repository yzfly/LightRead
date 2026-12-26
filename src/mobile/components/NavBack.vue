<script setup lang="ts">
import { useRouter } from 'vue-router'
import { t } from '../../i18n'

/** App 二级页左上角的返回键: 有上一页就回上一页, 从外部链接直接打开时回 fallback */
const props = withDefaults(defineProps<{ fallback?: string }>(), { fallback: '/library' })
const router = useRouter()
function back() {
  if (window.history.state?.back) router.back()
  else void router.replace(props.fallback)
}
</script>

<template>
  <button type="button" class="nav-back" @click="back">
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="m15 6-6 6 6 6"/></svg>
    {{ t('common.back') }}
  </button>
</template>
