<script setup lang="ts">
import { t } from '../i18n'
import { useSettings } from '../stores/settings'
const settings = useSettings()
</script>

<template>
  <label class="listen-network">
    <span>{{ t('tts.waitForNetwork') }}<small>{{ t('tts.waitForNetworkHelp') }}</small></span>
    <span class="control">
      <input type="checkbox" role="switch" v-model="settings.ttsWaitForNetwork" :aria-checked="settings.ttsWaitForNetwork" />
      <span class="track" aria-hidden="true" />
    </span>
  </label>
</template>

<style scoped>
.listen-network { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); padding: var(--space-2) 0; cursor: pointer; font-size: var(--fs-body); }
small { display: block; color: var(--text-2); font-size: var(--fs-caption); margin-top: var(--space-1); }
.control { position: relative; flex: none; display: grid; place-items: center; width: 44px; height: 44px; }
input { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; }
.track { pointer-events: none; width: 42px; height: 24px; border-radius: var(--radius-pill); background: var(--text-3); }
.track::before { content: ''; display: block; margin: 3px; width: 18px; height: 18px; border-radius: 50%; background: var(--on-brand); }
input:checked + .track { background: var(--brand); }
input:checked + .track::before { transform: translateX(18px); }
input:focus-visible + .track { box-shadow: var(--ring); }
</style>
