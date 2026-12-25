<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'

/** 填完才生效的输入框：地址、Key 这类值写到一半没有意义，每敲一下就保存会反复重启听书。 */
const model = defineModel<string>({ required: true })
const draft = ref(model.value)
watch(model, value => { draft.value = value })

function commit() {
  draft.value = draft.value.trim()
  if (draft.value !== model.value) model.value = draft.value
}
onBeforeUnmount(commit)
</script>

<template>
  <input v-model="draft" class="input" autocomplete="off" spellcheck="false" @change="commit" @blur="commit" />
</template>
