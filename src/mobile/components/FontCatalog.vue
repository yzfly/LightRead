<script setup lang="ts">
import { textLang } from '../../i18n/locale.ts'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import AppModal from './AppModal.vue'
import { t } from '../../i18n'
import { useSettings } from '../../stores/settings'
import { fontAvailable, injectFontIntoDoc } from '../services/fonts'
import { FONT_RESOURCES, fontInstallProgress, installFontResource, type FontResource } from '../services/fontResources'
import { installedResource } from '../services/fontPresetsCore'
import { openExternalLink } from '../../services/transfer'
import { askConfirm, deleteConfirmOptions } from '../../services/confirm'
import { isImportedFont } from '../services/fontImportCore'
import { importLocalFont, removeLocalFont } from '../services/localFonts'
import type { CustomFont } from '../services/fonts'

const emit = defineEmits<{ close: [] }>()
const settings = useSettings()
const busy = ref(''), fraction = ref(0), error = ref(''), available = ref(new Set<string>())
let controller: AbortController | undefined
let disposed = false
const name = (font: FontResource) => textLang(settings.language) === 'en' ? font.nameEn : font.name
const selected = (font: FontResource) => available.value.has(font.id) && settings.readerPrefs.fontFamily === `custom:${font.name}`
const preparing = (font: FontResource) => available.value.has(font.id) || fraction.value >= 0.9
/** 在别处 (排版面板的下载提示、金句卡片) 开始、还没完成的下载: 点「下载」会接着等它, 不会再下一份 */
const elsewhere = (font: FontResource) => busy.value !== font.id ? fontInstallProgress[font.id] : undefined
onMounted(async () => {
  for (const font of FONT_RESOURCES) {
    const installed = installedResource(font, settings.customFonts)
    if (installed && await fontAvailable(installed).catch(() => false)) {
      if (disposed) return
      available.value.add(font.id)
      if (selected(font)) void injectFontIntoDoc(document, installed, () => !disposed && selected(font))
    }
  }
})
onBeforeUnmount(() => { disposed = true; controller?.abort() })
async function useFont(font: FontResource) {
  if (busy.value) return
  error.value = ''; busy.value = font.id; fraction.value = 0
  controller = new AbortController()
  const signal = controller.signal
  try {
    const installed = await installFontResource(settings, font, signal, value => { fraction.value = value })
    if (disposed || signal.aborted) return
    available.value.add(font.id)
    await injectFontIntoDoc(document, installed, () => !disposed && !signal.aborted)
    if (disposed || signal.aborted) return
    settings.setReaderPreference('fontFamily', `custom:${font.name}`)
  } catch (cause) {
    if (!disposed && !signal.aborted) error.value = t('fontCatalog.failed', { msg: cause instanceof Error ? cause.message : String(cause) })
  } finally { busy.value = ''; controller = undefined }
}
function cancel() { controller?.abort() }
// 本机导入的字体 (issue #30): 导入、选用、删除
const localFonts = computed(() => settings.customFonts.filter(isImportedFont))
const localSelected = (font: CustomFont) => settings.readerPrefs.fontFamily === `custom:${font.name}`
const importing = ref(false)
async function importLocal() {
  if (importing.value) return
  try { await importLocalFont(settings, () => { importing.value = true }) } finally { importing.value = false }
}
async function removeLocal(font: CustomFont) {
  if (await askConfirm(t('fontCatalog.removeConfirm', { name: font.name }), deleteConfirmOptions())) await removeLocalFont(settings, font)
}
async function open(url: string) {
  try { await openExternalLink(url) }
  catch { error.value = t('fontCatalog.openFailed') }
}
</script>

<template>
  <AppModal :title="t('fontCatalog.title')" :description="t('fontCatalog.hint')" @close="emit('close')">
    <div class="font-catalog">
      <p v-if="error" class="font-error" role="alert">{{ error }}</p>
      <section class="font-local" aria-labelledby="font-local-title">
        <div class="font-official">
          <div><strong id="font-local-title">{{ t('fontCatalog.localTitle') }}</strong><p>{{ t('fontCatalog.localHint') }}</p></div>
          <button class="btn btn-primary" :disabled="importing" @click="importLocal">{{ t('fontCatalog.importLocal') }}</button>
        </div>
        <div v-for="font in localFonts" :key="font.file" class="font-local-row" :data-local-font="font.name">
          <span class="font-local-name">{{ font.name }}</span>
          <button class="btn" :class="{ 'btn-primary': !localSelected(font) }" :disabled="localSelected(font)" @click="settings.setReaderPreference('fontFamily', `custom:${font.name}`)">{{ localSelected(font) ? t('fontCatalog.current') : t('fontCatalog.use') }}</button>
          <button class="btn font-local-remove" :title="t('fontCatalog.removeFont', { name: font.name })" :aria-label="t('fontCatalog.removeFont', { name: font.name })" @click="removeLocal(font)">
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M9 3a1 1 0 0 0-1 1v1H5a1 1 0 0 0 0 2h.1l.8 12.1A2 2 0 0 0 7.9 21h8.2a2 2 0 0 0 2-1.9L18.9 7h.1a1 1 0 1 0 0-2h-3V4a1 1 0 0 0-1-1H9zm1 2h4v0h-4zm-2.1 2h8.2l-.8 12H8.7L7.9 7zM10 9a1 1 0 0 0-1 1v6a1 1 0 1 0 2 0v-6a1 1 0 0 0-1-1zm4 0a1 1 0 0 0-1 1v6a1 1 0 1 0 2 0v-6a1 1 0 0 0-1-1z"/></svg>
          </button>
        </div>
      </section>
      <article v-for="font in FONT_RESOURCES" :key="font.id" class="font-resource" :data-font-id="font.id">
        <div class="font-resource-heading"><h3>{{ name(font) }}</h3><span>{{ t(`fontCatalog.style.${font.style}`) }}</span></div>
        <p v-if="available.has(font.id) && selected(font)" class="font-resource-sample" :style="{ fontFamily: JSON.stringify(font.name) }">{{ t('fontCatalog.sample') }}</p>
        <p v-else class="font-note">{{ t(`fontCatalog.desc.${font.id}`) }}</p>
        <p v-if="font.id === 'iansui'" class="font-note">{{ t('fontCatalog.traditional') }}</p>
        <p v-else-if="font.id === 'zhuque'" class="font-note">{{ t('fontCatalog.previewVersion') }}</p>
        <p v-else-if="font.style === 'display'" class="font-note">{{ t('fontCatalog.displayHint') }}</p>
        <div class="font-resource-actions">
          <button class="font-license" @click="open(font.licenseUrl)">OFL 1.1<span class="sr-only"> · {{ name(font) }}</span></button>
          <span class="font-resource-size" aria-live="polite">{{ busy === font.id && preparing(font) ? t('fontCatalog.preparing') : available.has(font.id) ? t('fontCatalog.downloaded') : `${(font.bytes / 1048576).toFixed(1)} MB` }}</span>
          <button v-if="busy === font.id" class="btn" @click="cancel">{{ t('common.cancel') }}<template v-if="!preparing(font)"> {{ Math.round(fraction * 100) }}%</template></button>
          <button v-else class="btn" :class="{ 'btn-primary': !selected(font) }" :disabled="!!busy || selected(font)" @click="useFont(font)">{{ selected(font) ? t('fontCatalog.current') : available.has(font.id) ? t('fontCatalog.use') : t('fontCatalog.download') }}</button>
        </div>
        <progress v-if="elsewhere(font) !== undefined" :value="elsewhere(font)" max="1" :aria-label="t('fontCatalog.downloading', { name: name(font) })" />
        <progress v-else-if="busy === font.id" :value="preparing(font) ? undefined : fraction" max="1" :aria-label="preparing(font) ? t('fontCatalog.preparing') : t('fontCatalog.downloading', { name: name(font) })" />
      </article>
      <div class="font-official"><div><strong>MiSans</strong><p>{{ t('fontCatalog.misansHint') }}</p></div><button class="btn" @click="open('https://hyperos.mi.com/font/download/')">{{ t('fontCatalog.official') }}</button></div>
      <div class="font-official"><div><strong>{{ t('fontCatalog.huiwen') }}</strong><p>{{ t('fontCatalog.huiwenHint') }}</p></div><button class="btn" @click="open('https://huozi.cool/')">{{ t('fontCatalog.official') }}</button></div>
      <p class="font-note">{{ t('fontCatalog.licenseHint') }}</p>
    </div>
  </AppModal>
</template>

<style scoped>
.font-catalog { padding: 0 20px 20px; }
.font-resource { padding: 20px 0; border-bottom: 1px solid var(--border); }
.font-resource-heading { display: flex; align-items: baseline; flex-wrap: wrap; gap: 6px 12px; }
.font-resource-heading h3 { font-size: 16px; font-weight: 600; margin: 0; }
.font-resource-heading > span,.font-resource-size,.font-note { font-size: 12px; color: var(--text-3); }
.font-resource-sample { margin: 12px 0; font-size: 20px; line-height: 1.6; color: var(--text); overflow-wrap: anywhere; }
.font-resource-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.font-resource-actions > .btn { margin-left: auto; }
.font-license { padding: 0; border: 0; background: transparent; color: var(--brand); text-decoration: underline; cursor: pointer; min-height: 44px; }
.font-resource .btn,.font-official .btn { min-height: 44px; }
.font-resource progress { display: block; width: 100%; margin-top: 10px; height: 6px; accent-color: var(--brand); }
.font-error { padding: 12px; color: var(--danger); background: var(--surface-2); overflow-wrap: anywhere; border-radius: var(--radius); }
.font-note { line-height: 1.6; margin: 6px 0; }
.font-official { display: flex; align-items: center; gap: 12px; padding: 20px 0; }
.font-local { border-bottom: 1px solid var(--border); padding-bottom: var(--space-3); }
.font-local-row { display: flex; align-items: center; gap: 8px; padding: 6px 0; }
.font-local-name { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.font-local-row .btn { min-height: 44px; flex-shrink: 0; }
.font-local-remove { min-width: 44px; padding: 0; display: inline-flex; align-items: center; justify-content: center; }
.font-official > div { flex: 1; min-width: 0; }.font-official p { font-size: 12px; line-height: 1.6; color: var(--text-3); margin: 6px 0 0; }.font-official .btn { flex-shrink: 0; }
</style>
