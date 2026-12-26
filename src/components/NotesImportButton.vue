<script setup lang="ts">
import { ref } from 'vue'
import { t } from '../i18n'

defineProps<{ busy: boolean }>()
const emit = defineEmits<{ pick: [file: File] }>()
const picker = ref<HTMLInputElement>()
function picked() {
  const file = picker.value?.files?.[0]
  if (picker.value) picker.value.value = ''
  if (file) emit('pick', file)
}
</script>

<template>
  <button type="button" class="btn btn-sm anno-import" :disabled="busy" :title="t('notes.importTitle')" @click="picker?.click()">
    {{ busy ? t('notes.matching') : t('notes.import') }}
  </button>
  <input ref="picker" type="file" hidden accept=".md,.markdown,text/markdown,text/plain" @change="picked" />
</template>
