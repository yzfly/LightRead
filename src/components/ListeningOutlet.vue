<script setup lang="ts">
import { computed, shallowRef, useSlots, watch } from 'vue'
import { useRouter, type RouteLocationNormalizedLoaded } from 'vue-router'
import { listeningSession as session } from '../composables/useListeningSession'
import { t } from '../i18n'

const router = useRouter()
const reader = shallowRef<RouteLocationNormalizedLoaded>()
const reading = computed(() => /^\/read(?:-paper)?\//.test(router.currentRoute.value.path))
// Moving an iframe into a KeepAlive container reloads its document. Leave the
// active reader mounted in place until playback ends or another book opens.
if (!useSlots().default) watch([router.currentRoute, session], ([route, player]) => {
  if (reading.value) {
    if (reader.value?.path !== route.path || !player) reader.value = route
  } else if (!player || route.path.startsWith('/read-')) {
    reader.value = undefined
  }
}, { immediate: true })
</script>

<template>
  <slot>
  <div v-if="reader" :class="reading ? 'reader-host' : 'listening-background'" :inert="!reading">
    <router-view :route="reader" :key="reader.fullPath" />
  </div>
  <router-view v-if="!reading" :key="router.currentRoute.value.fullPath" />
  </slot>
  <div v-if="session && !reading" class="dock-space" aria-hidden="true" />
  <aside v-if="session && !reading" class="listening-dock" :aria-label="t('tts.title')">
    <button class="listening-return" :title="t('tts.returnToBook')" @click="router.push(session.path)">
      <strong>{{ session.title }}</strong>
      <span>{{ session.detail || t('tts.returnToBook') }}</span>
    </button>
    <button :aria-label="t(session.paused ? 'common.resume' : 'common.pause')" @click="session.toggle()">
      <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
        <path :d="session.paused ? 'M6 3v18l15-9Z' : 'M5 4h5v16H5zM14 4h5v16h-5z'" />
      </svg>
    </button>
    <button :aria-label="t('common.stop')" @click="session.stop()">
      <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2" /></svg>
    </button>
  </aside>
</template>

<style scoped>
.reader-host { display: contents; }
.listening-background { position: fixed; inset: 0; visibility: hidden; pointer-events: none; overflow: hidden; }
/* 滚到底时让最后一行避开浮在上面的听书条 */
.dock-space { height: 80px; }
.listening-dock {
  position: fixed; z-index: 15; right: 16px; bottom: calc(16px + var(--lr-safe-bottom, 0px));
  display: flex; align-items: center; width: min(340px, calc(100% - 32px)); padding: 6px 8px;
  border: 1px solid var(--border); border-radius: var(--radius-lg); background: var(--card); color: var(--text);
  box-shadow: var(--shadow-2);
}
button { display: grid; place-items: center; min-width: 44px; min-height: 44px; color: inherit; background: none; border: 0; cursor: pointer; }
button:hover { background: var(--surface-2); }
.listening-return { flex: 1; min-width: 0; text-align: left; display: block; padding: 0 8px; }
strong, span { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
span { color: var(--text-2); font-size: var(--fs-caption); margin-top: 3px; }
@media (max-width: 720px) {
  .listening-dock { bottom: calc(68px + var(--lr-safe-bottom, 0px)); }
}
</style>
