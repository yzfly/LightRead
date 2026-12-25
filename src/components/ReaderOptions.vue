<script setup lang="ts">
import { computed, onScopeDispose, ref, watch } from 'vue'
import { t } from '../i18n'
import { useSettings, type ReaderPrefs } from '../stores/settings'
import { bookLayout, defaultGrid, localCSS, type GridAction, type MarginField } from '../services/bookTypography'
import { normalizeHex, paperPalette } from '../services/readerPaper'
import { storeWallpaper } from '../services/readerWallpaper'
import { toast } from '../services/toast'
import AppSelect from './AppSelect.vue'
import AppSwitch from './AppSwitch.vue'
import ReaderSegment from './ReaderSegment.vue'

defineProps<{ section: 'text' | 'page' | 'color'; paged: boolean }>()
const settings = useSettings()
const prefs = computed(() => settings.readerPrefs)
const preference = <K extends keyof ReaderPrefs>(key: K) => computed<ReaderPrefs[K]>({
  get: () => settings.readerPrefs[key],
  set: value => settings.setReaderPreference(key, value),
})
const width = preference('readingWidth')
const turn = preference('pageTurn')
const follow = preference('followFinger')
const customGrid = computed({
  get: () => prefs.value.tapGrid.length > 0,
  set: on => settings.setReaderPreference('tapGrid', on ? [...defaultGrid] : []),
})
const widths = (['auto', 'wide', 'full'] as const).map(value => ({ value, label: t('layout.width.' + value) }))
const turns = (['slide', 'paper', 'off'] as const).map(value => ({ value, label: t('layout.' + value) }))

function changePaper(event: Event) {
  const input = event.target as HTMLInputElement
  if (!input.value.trim()) return settings.setReaderPreference('pageColor', '')
  const hex = normalizeHex(input.value)
  const palette = paperPalette(hex)
  if (!hex || !palette) {
    input.value = prefs.value.pageColor
    toast(t('layout.badColor'), 'error')
    return
  }
  input.value = hex
  settings.setReaderPreference('theme', palette.theme)
  settings.setReaderPreference('pageColor', hex)
}
const cells: GridAction[] = ['prev', 'menu', 'next', 'ignore']
const fields: MarginField[] = ['none', 'chapter', 'title', 'author', 'remaining', 'progress', 'percent']
const labels = ['headLeft', 'headRight', 'footLeft', 'footRight']
const options = computed(() => fields.map(value => ({ value, label: t('layout.' + value) })))
const draft = ref('')
const cssAllowed = computed(() => localCSS(draft.value))
watch(() => prefs.value.customCSS, value => { draft.value = value }, { immediate: true })
const file = ref<HTMLInputElement>()
const busy = ref(false)
let disposed = false
onScopeDispose(() => { disposed = true })
async function choose() {
  const image = file.value?.files?.[0]
  if (!image) return
  file.value!.value = ''
  busy.value = true
  const own = !!bookLayout()
  try {
    const key = await storeWallpaper(image)
    if (!disposed && own === !!bookLayout()) settings.setReaderPreference('wallpaper', key)
  }
  catch { toast(t('layout.badImage'), 'error') }
  finally { busy.value = false }
}
function cycle(i: number) {
  const grid = [...prefs.value.tapGrid]
  grid[i] = cells[(cells.indexOf(grid[i]) + 1) % cells.length]
  if (!grid.includes('menu')) return toast(t('layout.keepMenu'))
  settings.setReaderPreference('tapGrid', grid)
}
function field(i: number, value: string | number) {
  const margins = [...prefs.value.margins]
  margins[i] = value as MarginField
  settings.setReaderPreference('margins', margins)
}
function range(key: keyof Pick<ReaderPrefs, 'marginSize' | 'marginOpacity' | 'wallpaperOpacity'>, e: Event) {
  settings.setReaderPreference(key, Number((e.target as HTMLInputElement).value))
}
</script>

<template>
  <div class="extras">
    <template v-if="section === 'text'">
      <ReaderSegment v-model="width" class="paper-width" :label="t('layout.width')" :options="widths" />
      <details>
        <summary>{{ t('layout.css') }}<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="m7 10 5 5 5-5"/></svg></summary>
        <textarea v-model="draft" :aria-label="t('layout.css')" :aria-invalid="!cssAllowed" aria-describedby="reader-css-hint" spellcheck="false" rows="5" maxlength="16000" class="input" placeholder="p { text-indent: 2em; }" />
        <small id="reader-css-hint" :class="{ warning: !cssAllowed }" role="status">{{ t(cssAllowed ? 'layout.local' : 'layout.cssBlocked') }}</small>
        <div class="actions">
          <button type="button" class="btn btn-sm" :disabled="!draft && !prefs.customCSS" @click="draft = ''; settings.setReaderPreference('customCSS', '')">{{ t('layout.clear') }}</button>
          <button type="button" class="btn btn-sm" :disabled="!cssAllowed || draft === prefs.customCSS" @click="settings.setReaderPreference('customCSS', draft)">{{ t('common.save') }}</button>
        </div>
      </details>
    </template>

    <template v-else-if="section === 'color'">
      <div class="line paper-color">
        <label class="name" for="reader-page-color">{{ t('layout.color') }}</label>
        <span class="swatch" :class="{ active: prefs.pageColor }" :style="{ background: prefs.pageColor }">
          <svg v-if="!prefs.pageColor" viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M4 10h12M10 4v12"/></svg>
          <input id="reader-page-color" type="color" :value="prefs.pageColor || '#ffffff'" @change="changePaper" />
        </span>
        <input class="input" type="text" inputmode="text" maxlength="7" autocapitalize="off" autocomplete="off" spellcheck="false" :aria-label="t('layout.color') + ' HEX'"
          placeholder="#ffead1" :value="prefs.pageColor" @change="changePaper" @keydown.enter="($event.target as HTMLInputElement).blur()" />
      </div>
      <div class="line">
        <span class="name">{{ t('layout.image') }}</span>
        <input ref="file" type="file" accept="image/jpeg,image/png,image/webp" hidden @change="choose" />
        <button type="button" class="btn btn-sm" :disabled="busy" @click="file?.click()">{{ t(prefs.wallpaper ? 'layout.changeCover' : 'layout.choose') }}</button>
        <button v-if="prefs.wallpaper" type="button" class="btn btn-sm" @click="settings.setReaderPreference('wallpaper', '')">{{ t('layout.clear') }}</button>
      </div>
      <label v-if="prefs.wallpaper" class="line">
        <span class="name">{{ t('layout.opacity') }}</span>
        <input type="range" min="5" max="100" :value="prefs.wallpaperOpacity" @input="range('wallpaperOpacity', $event)" />
        <output>{{ prefs.wallpaperOpacity }}%</output>
      </label>
    </template>

    <template v-else>
      <template v-if="paged">
        <ReaderSegment v-model="turn" :label="t('layout.turn')" :options="turns" />
        <AppSwitch v-model="follow" :label="t('layout.follow')" />
        <details>
          <summary>{{ t('layout.margins') }}<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="m7 10 5 5 5-5"/></svg></summary>
          <div class="fields">
            <div v-for="(label, i) in labels" :key="label">
              <small>{{ t('layout.' + label) }}</small>
              <AppSelect :model-value="prefs.margins[i]" :options="options" :aria-label="t('layout.' + label)" @update:model-value="field(i, $event)" />
            </div>
          </div>
          <label class="line">
            <span class="name">{{ t('reader.fontSize') }}</span>
            <input type="range" min="10" max="18" :value="prefs.marginSize" @input="range('marginSize', $event)" />
            <output>{{ prefs.marginSize }}</output>
          </label>
          <label class="line">
            <span class="name">{{ t('layout.opacity') }}</span>
            <input type="range" min="20" max="100" :value="prefs.marginOpacity" @input="range('marginOpacity', $event)" />
            <output>{{ prefs.marginOpacity }}%</output>
          </label>
        </details>
      </template>
      <AppSwitch v-model="customGrid" :label="t('layout.grid')" :hint="customGrid ? t('layout.gridHint') : undefined" />
      <div v-if="customGrid" class="grid">
        <button v-for="(action, i) in prefs.tapGrid" :key="i" type="button" :class="action" :aria-label="(i + 1) + ' ' + t('layout.' + action)" @click="cycle(i)">
          <svg v-if="action === 'prev' || action === 'next'" viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path :d="action === 'prev' ? 'm12 5-5 5 5 5' : 'm8 5 5 5-5 5'"/></svg>
          {{ t('layout.' + action) }}
        </button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.extras { display: grid; gap: 10px; min-width: 0; font-size: var(--fs-small); }
.line { display: flex; align-items: center; gap: 10px; min-width: 0; min-height: 36px; }
.name { width: var(--tp-label, 56px); flex-shrink: 0; color: var(--text-2); overflow-wrap: anywhere; }
output { width: 48px; flex-shrink: 0; text-align: end; color: var(--text-3); font-size: var(--fs-caption); font-variant-numeric: tabular-nums; }
input { accent-color: var(--brand); }
input[type=range] { min-width: 0; flex: 1; }
.swatch { position: relative; display: grid; place-items: center; flex: none; width: 34px; height: 34px; border: 2px solid var(--border); border-radius: var(--radius-pill); color: var(--text-3); }
.swatch.active { border-color: var(--brand); outline: 2px solid var(--brand-light); }
.swatch:hover { color: var(--brand); }
.swatch:focus-within { box-shadow: var(--ring); }
.swatch [type=color] { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; padding: 0; border: 0; opacity: 0; cursor: pointer; }
.paper-color [type=text] { width: 7.5em; height: 34px; font-variant-numeric: tabular-nums; }
summary { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); min-height: 36px; list-style: none; cursor: pointer; color: var(--text-2); border-radius: var(--radius-sm); }
summary::-webkit-details-marker { display: none; }
summary:hover { color: var(--brand); }
summary:focus-visible, .grid button:focus-visible { outline: none; box-shadow: var(--ring); }
summary svg { flex: none; transition: transform var(--dur) var(--ease); }
[open] > summary svg { transform: rotate(180deg); }
.fields, .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--space-2); }
.fields { margin-block: var(--space-1) var(--space-2); }
.grid { grid-template-columns: repeat(3, minmax(0, 1fr)); padding: var(--space-2); border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface-2); }
.grid button { display: flex; align-items: center; justify-content: center; gap: var(--space-1); min-height: 48px; padding: var(--space-1); border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--card); color: var(--text); font: inherit; cursor: pointer; }
.grid .next { flex-direction: row-reverse; }
.grid .menu { border-color: transparent; background: var(--brand-light); color: var(--brand); font-weight: var(--fw-medium); }
.grid .ignore { border-style: dashed; background: transparent; color: var(--text-3); }
.grid button:hover { border-color: var(--brand); }
small { display: block; color: var(--text-3); margin-block: var(--space-1); font-size: var(--fs-caption); line-height: 1.5; }
small.warning { color: var(--danger); }
.actions { display: flex; justify-content: flex-end; gap: var(--space-2); }
textarea { width: 100%; resize: vertical; font-family: monospace; }
@media (pointer: coarse) {
  .line, summary { min-height: 44px; }
  .swatch, .paper-color [type=text] { height: 44px; }
  .swatch { width: 44px; }
  .actions .btn, .line .btn { min-height: 44px; }
}
@media (max-width: 720px) {
  .extras { font-size: var(--fs-body); }
  /* 16px 以下 iOS 聚焦时会放大页面 */
  .paper-color [type=text], textarea { font-size: var(--fs-subtitle); }
}
@media (prefers-reduced-motion: reduce) { summary svg { transition: none; } }
</style>
