<script setup lang="ts">
// Typography panel (desktop and App): what translates the book, the on-device model or the reader's own AI service.
// Book text only goes online after the reader agreed to that host; a different host asks again.
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { useSettings } from '../stores/settings'
import { t } from '../i18n'
import { askConfirm } from '../services/confirm'
import { apiTranslateOffer } from '../services/bookTranslate'
import ReaderSegment from './ReaderSegment.vue'

defineProps<{
  /** This device can run (or download) an on-device translation model */
  local: boolean
}>()
const settings = useSettings()
const router = useRouter()
const api = computed(() => apiTranslateOffer())
const engine = computed({
  get: () => settings.bookTranslateEngine,
  set: next => { if (next === 'api') void useApi(); else settings.bookTranslateEngine = next },
})
const options = [
  { value: 'local' as const, label: t('reader.translateEngineLocal') },
  { value: 'api' as const, label: t('reader.translateEngineApi') },
]

async function useApi() {
  const offer = api.value
  if (offer.kind === 'consent') {
    const agreed = await askConfirm(t('reader.translateApiConsent', { host: offer.host }), { title: t('reader.translateApiConsentTitle'), confirmLabel: t('reader.translateApiAllow') })
    if (!agreed) return
    settings.bookTranslateApiHost = offer.host
  }
  settings.bookTranslateEngine = 'api'
}
const openAiSettings = () => router.push({ path: '/settings', query: { section: 'ai' } })
</script>

<template>
  <ReaderSegment v-if="local || engine === 'api'" v-model="engine" class="set-row" :label="t('reader.translateEngine')" :options="options" />
  <div v-else class="engine-note" role="note">
    <span>{{ t('reader.translateNoLocal') }}</span>
    <button type="button" class="btn btn-sm" @click="useApi">{{ t('reader.translateUseApi') }}</button>
  </div>
  <template v-if="engine === 'api'">
    <div v-if="api.kind === 'setup'" class="engine-note" role="note">
      <span>{{ t('reader.translateApiSetup') }}</span>
      <button type="button" class="btn btn-sm" @click="openAiSettings">{{ t('ai.goSettings') }}</button>
    </div>
    <div v-else-if="api.kind === 'consent'" class="engine-note" role="note">
      <span>{{ t('reader.translateApiChanged', { host: api.host }) }}</span>
      <button type="button" class="btn btn-sm" @click="useApi">{{ t('reader.translateApiAllow') }}</button>
    </div>
    <p v-else class="engine-hint">{{ t('reader.translateApiHint', { host: api.host, model: api.model }) }}</p>
  </template>
</template>

<style scoped>
.engine-note { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); font-size: var(--fs-caption); line-height: 1.6; color: var(--text-2); }
.engine-note > .btn { flex-shrink: 0; }
.engine-hint { margin: 0; font-size: var(--fs-caption); line-height: 1.6; color: var(--text-3); overflow-wrap: anywhere; }
@media (pointer: coarse) { .engine-note > .btn { min-height: 44px; } }
</style>
