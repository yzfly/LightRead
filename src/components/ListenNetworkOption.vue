<script setup lang="ts">
import { t } from '../i18n'
import { useSettings } from '../stores/settings'
import AppSwitch from './AppSwitch.vue'
const settings = useSettings()
</script>

<template>
  <AppSwitch v-model="settings.ttsWaitForNetwork" class="listen-network" :label="t('tts.waitForNetwork')" :hint="t('tts.waitForNetworkHelp')" />
</template>

<style scoped>
.listen-network { padding: var(--space-2) 0; font-size: var(--fs-body); }
</style>
