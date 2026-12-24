<script setup lang="ts">
import { computed, onScopeDispose, ref, watch } from 'vue'
import { t } from '../i18n'
import { useSettings, type ReaderPrefs } from '../stores/settings'
import { bookLayout, defaultGrid, localCSS, type GridAction, type MarginField } from '../services/bookTypography'
import { paperPalette } from '../services/readerPaper'
import { storeWallpaper } from '../services/readerWallpaper'
import { toast } from '../services/toast'
import AppSelect from './AppSelect.vue'

defineProps<{ section: 'text' | 'page' | 'color'; paged: boolean }>()
const settings = useSettings()
const prefs = computed(() => settings.readerPrefs)
const widths = ['auto', 'wide', 'full'] as const
function changePaper(event: Event) {
  const input = event.target as HTMLInputElement
  const hex = input.value.trim().toLowerCase()
  const palette = paperPalette(hex)
  if (!palette) {
    input.value = prefs.value.pageColor
    return
  }
  settings.setReaderPreference('theme', palette.theme)
  settings.setReaderPreference('pageColor', hex)
}
const turns = ['slide', 'paper', 'off'] as const
const cells: GridAction[] = ['prev', 'menu', 'next', 'ignore']
const fields: MarginField[] = ['none', 'chapter', 'title', 'author', 'remaining', 'progress', 'percent']
const labels = ['headLeft', 'headRight', 'footLeft', 'footRight']
const options = computed(() => fields.map(value => ({ value, label: t('layout.' + value) })))
const draft = ref('')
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
      <div class="line paper-width">
        <span>{{ t('layout.width') }}</span>
        <div class="turns" role="group" :aria-label="t('layout.width')">
          <button v-for="w in widths" :key="w" :aria-pressed="prefs.readingWidth === w"
            @click="settings.setReaderPreference('readingWidth', w)">{{ t('layout.width.' + w) }}</button>
        </div>
      </div>
      <details>
      <summary>{{ t('layout.css') }}</summary>
      <textarea v-model="draft" :aria-label="t('layout.css')" spellcheck="false" rows="5" maxlength="16000" class="input" placeholder="p { text-indent: 2em; }" />
      <small>{{ t('layout.local') }}</small>
      <div class="line">
        <button class="btn btn-sm" @click="draft = ''; settings.setReaderPreference('customCSS', '')">{{ t('layout.clear') }}</button>
        <button class="btn btn-sm" :disabled="!localCSS(draft) || draft === prefs.customCSS" @click="settings.setReaderPreference('customCSS', draft)">{{ t('common.save') }}</button>
      </div>
      </details>
    </template>
    <template v-else-if="section === 'color'">
      <div class="line paper-color">
        <label for="reader-page-color">{{ t('layout.color') }}</label>
        <input id="reader-page-color" type="color" :value="prefs.pageColor || '#ffffff'" @change="changePaper" />
        <input class="input" type="text" inputmode="text" maxlength="7" :aria-label="t('layout.color') + ' HEX'"
          placeholder="#ffffff" :value="prefs.pageColor" @change="changePaper" @keydown.enter="($event.target as HTMLInputElement).blur()" />
      </div>
      <div class="line">
        <span>{{ t('layout.image') }}</span>
        <input ref="file" type="file" accept="image/jpeg,image/png,image/webp" hidden @change="choose" />
        <button v-if="prefs.wallpaper" class="btn btn-sm" @click="settings.setReaderPreference('wallpaper', '')">{{ t('layout.clear') }}</button>
        <button class="btn btn-sm" :disabled="busy" @click="file?.click()">{{ t('layout.choose') }}</button>
      </div>
      <label v-if="prefs.wallpaper" class="line">{{ t('layout.opacity') }}<input type="range" min="5" max="100" :value="prefs.wallpaperOpacity" @input="range('wallpaperOpacity', $event)" />{{ prefs.wallpaperOpacity }}%</label>
    </template>
    <template v-else>
      <template v-if="paged">
        <div class="line">
          {{ t('layout.turn') }}
          <div class="turns"><button v-for="turn in turns" :key="turn" :aria-pressed="prefs.pageTurn === turn" @click="settings.setReaderPreference('pageTurn', turn)">{{ t('layout.' + turn) }}</button></div>
        </div>
        <label class="line">{{ t('layout.follow') }}<input type="checkbox" :checked="prefs.followFinger" @change="settings.setReaderPreference('followFinger', !prefs.followFinger)" /></label>
        <details>
          <summary>{{ t('layout.margins') }}</summary>
          <div class="fields">
            <div v-for="(label, i) in labels" :key="label">
              <small>{{ t('layout.' + label) }}</small>
              <AppSelect :model-value="prefs.margins[i]" :options="options" :aria-label="t('layout.' + label)" @update:model-value="field(i, $event)" />
            </div>
          </div>
          <label class="line">{{ t('reader.fontSize') }}<input type="range" min="10" max="18" :value="prefs.marginSize" @input="range('marginSize', $event)" />{{ prefs.marginSize }}</label>
          <label class="line">{{ t('layout.opacity') }}<input type="range" min="20" max="100" :value="prefs.marginOpacity" @input="range('marginOpacity', $event)" />{{ prefs.marginOpacity }}%</label>
        </details>
      </template>
      <label class="line">{{ t('layout.grid') }}<input type="checkbox" :checked="!!prefs.tapGrid.length" @change="settings.setReaderPreference('tapGrid', prefs.tapGrid.length ? [] : [...defaultGrid])" /></label>
      <template v-if="prefs.tapGrid.length">
        <small>{{ t('layout.gridHint') }}</small>
        <div class="grid">
          <button v-for="(action, i) in prefs.tapGrid" :key="i" :class="action" :aria-label="(i + 1) + ' ' + t('layout.' + action)" @click="cycle(i)">{{ t('layout.' + action) }}</button>
        </div>
      </template>
    </template>
  </div>
</template>

<style scoped>
.extras { display: grid; gap: var(--space-3); min-width: 0; font-size: var(--fs-small); }
.line { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); min-height: 36px; }
input { accent-color: var(--brand); }
.paper-width button { min-height: 44px; }
.paper-color label { margin-inline-end: auto; }
.paper-color [type=color] { cursor: pointer; width: 44px; height: 44px; border: 0; padding: 0; background: transparent; }
.paper-color [type=text] { width: 6.5em; font-variant-numeric: tabular-nums; min-height: 44px; }
input[type=range] { min-width: 0; flex: 1; }
input[type=checkbox] { width: 20px; height: 20px; }
summary { cursor: pointer; padding-block: var(--space-2); }
.fields, .grid { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: var(--space-2); margin-block: var(--space-2); }
.grid { grid-template-columns: repeat(3,minmax(0,1fr)); }
.turns { display: flex; background: var(--surface-2); padding: 3px; border-radius: var(--radius-sm); }
.turns button, .grid button { font: inherit; cursor: pointer; border: 0; color: inherit; background: transparent; padding: var(--space-2); border-radius: var(--radius-sm); }
.grid button { background: var(--surface-2); min-height: 46px; }
.grid .menu, .turns [aria-pressed=true] { color: var(--brand); background: var(--brand-light); }
small { display: block; color: var(--text-2); margin-block: var(--space-1); font-size: var(--fs-caption); }
textarea { width: 100%; resize: vertical; font-family: monospace; }
</style>
