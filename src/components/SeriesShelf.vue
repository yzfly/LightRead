<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useLibrary } from '../stores/library'
import { t } from '../i18n'
import { isSeries, seriesProgress, seriesTone } from '../services/seriesCore'
import type { BookMeta } from '../storage/types'
import AppModal from './AppModal.vue'
import SeriesCovers from './SeriesCovers.vue'
import '../styles/series-tones.css'

const props = defineProps<{ active: string; deleting: boolean }>()
const emit = defineEmits<{ open: [id: string]; edit: [id: string]; delete: [id: string]; read: [book: BookMeta] }>()
const library = useLibrary()
const books = computed(() => library.books.filter(b => b.kind !== 'paper'))
const byId = computed(() => new Map(books.value.map(b => [b.id, b])))
const members = (id: string) => (library.booklistBookIds[id] ?? []).filter(key => byId.value.has(key))
const series = computed(() => library.booklists.filter(isSeries).map(list => {
  const volumes = members(list.id).map(key => byId.value.get(key)!)
  return { ...list, volumes, tone: seriesTone(list.id, list.series), reading: seriesProgress(volumes) }
}))
type Series = typeof series.value[number]
function summary(list: Series) {
  const count = t('series.count', { count: list.volumes.length })
  if (list.reading.state === 'done') return count + ' · ' + t('series.allDone')
  return list.reading.finished ? count + ' · ' + t('series.finished', { count: list.reading.finished }) : count
}
const percent = (list: Series) => list.volumes.length
  ? list.reading.volumes.reduce((sum, value) => sum + value, 0) / list.volumes.length * 100 : 0
const ACTION = { start: 'series.startAt', continue: 'series.continueAt', next: 'series.nextAt' } as const
const action = computed(() => {
  const state = selected.value?.reading.state
  return state && state !== 'empty' && state !== 'done' ? ACTION[state] : ''
})
/** 册数再多, 分段就细得看不清了 */
const MAX_SEGMENTS = 20
const manager = ref(false)
const search = ref('')
const selected = computed(() => series.value.find(list => list.id === props.active))
const matches = computed(() => {
  const query = search.value.trim().toLocaleLowerCase()
  if (!query) return series.value
  return series.value.filter(list => list.name.toLocaleLowerCase().includes(query) || list.volumes.some(book => (book.title + ' ' + book.author).toLocaleLowerCase().includes(query)))
})
function open(id: string) {
  manager.value = false
  emit('open', id)
}
function edit(id = '') {
  manager.value = false
  emit('edit', id)
}
const folders = ref<HTMLElement>()
watch(() => [props.active, series.value.length], () => {
  folders.value?.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}, { flush: 'post' })
</script>

<template>
  <section class="series" :aria-label="t('series.title')">
    <div class="tools">
      <h2>{{ t('series.title') }}</h2>
      <p v-if="!series.length" class="intro">{{ t('series.intro') }}</p>
      <span class="spacer" />
      <button v-if="active && !selected" class="edit-series" :disabled="deleting" @click="edit(active)">{{ t('series.convert') }}</button>
      <button v-if="series.length" class="manage-series" @click="search = ''; manager = true">{{ t('series.manage') }}</button>
      <button class="new-series" @click="edit()">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>{{ t('series.new') }}
      </button>
    </div>
    <div v-if="series.length" ref="folders" class="folders" :class="{ compact: selected }">
      <button v-for="list in series" :key="list.id" class="folder" :data-series-tone="list.tone" :title="list.name" :aria-label="list.name + ' · ' + summary(list)"
        :aria-pressed="active === list.id" @click="emit('open', active === list.id ? '' : list.id)">
        <span class="stage"><SeriesCovers :books="list.volumes" /></span>
        <span class="label">
          <strong>{{ list.name }}</strong>
          <small>{{ summary(list) }}</small>
          <span v-if="percent(list)" class="bar"><span :style="{ width: percent(list) + '%' }" /></span>
        </span>
      </button>
    </div>
    <div v-if="selected" class="current" :data-series-tone="selected.tone">
      <button class="back" @click="open('')" :aria-label="t('series.back')" :title="t('series.back')">
        <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 4-6 6 6 6"/></svg>
      </button>
      <div class="portrait"><SeriesCovers :books="selected.volumes" /></div>
      <div class="about">
        <h2>{{ selected.name }}</h2>
        <p>{{ summary(selected) }}</p>
        <div v-if="selected.volumes.length" class="segments" aria-hidden="true">
          <template v-if="selected.volumes.length <= MAX_SEGMENTS">
            <span v-for="(value, i) in selected.reading.volumes" :key="i"><i :style="{ width: value * 100 + '%' }" /></span>
          </template>
          <span v-else><i :style="{ width: percent(selected) + '%' }" /></span>
        </div>
      </div>
      <div class="actions">
        <button v-if="action" class="read-next" :title="selected.volumes[selected.reading.next].title" @click="emit('read', selected.volumes[selected.reading.next])">
          {{ t(action, { number: selected.reading.next + 1 }) }}
        </button>
        <button class="edit-series" :disabled="deleting" @click="edit(active)">{{ t('series.edit') }}</button>
        <button class="delete-series" :disabled="deleting" @click="emit('delete', active)">{{ t('series.delete') }}</button>
      </div>
    </div>
    <AppModal v-if="manager" :title="t('series.manage')" @close="manager = false">
      <div class="directory">
        <input v-model="search" type="search" class="input" :placeholder="t('series.find')" :aria-label="t('series.find')" />
        <div v-for="list in matches" :key="list.id" class="entry" :data-series-tone="list.tone">
          <button class="jump" @click="open(list.id)">
            <span class="thumb"><SeriesCovers :books="list.volumes" /></span>
            <span class="entry-copy"><strong>{{ list.name }}</strong><small>{{ summary(list) }}</small></span>
          </button>
          <button :aria-label="t('common.edit') + ' ' + list.name" :disabled="deleting" @click="edit(list.id)">{{ t('common.edit') }}</button>
          <button class="delete-series" :aria-label="t('common.delete') + ' ' + list.name" :disabled="deleting" @click="emit('delete', list.id)">{{ t('common.delete') }}</button>
        </div>
        <p v-if="!matches.length" class="none">{{ t(series.length ? 'series.noMatches' : 'series.none') }}</p>
      </div>
    </AppModal>
  </section>
</template>

<style scoped>
button { appearance: none; border: 0; padding: 0; background: none; color: inherit; font: inherit; cursor: pointer; }
button:disabled { cursor: default; opacity: .5; }
h2, p { margin: 0; }
.series { min-width: 0; margin-block: var(--space-3) var(--space-4); }

.tools { display: flex; align-items: center; flex-wrap: wrap; gap: 0 var(--space-2); }
.tools h2 { font-family: inherit; font-size: var(--fs-subtitle); font-weight: var(--fw-semibold); }
.intro { color: var(--text-2); font-size: var(--fs-small); }
.spacer { flex: 1; }
.tools button { display: inline-flex; align-items: center; gap: var(--space-1); min-height: var(--control-h); padding-inline: 10px; border-radius: var(--radius); color: var(--text-2); font-size: var(--fs-small); }
.tools button:hover { background: var(--surface-2); color: var(--text); }
.tools .new-series { color: var(--brand); font-weight: var(--fw-medium); }
.tools .new-series:hover { background: var(--brand-soft); color: var(--brand); }

.folders { display: flex; gap: var(--space-4); overflow-x: auto; padding: 6px; margin: 0 -6px; scrollbar-width: thin; scroll-padding-inline: 6px; }
.folder {
  position: relative; display: flex; flex-direction: column; flex: none; width: 188px; overflow: hidden; text-align: start;
  border-radius: var(--radius-lg); background: var(--tone-wash); color: var(--tone-ink);
}
.folder:focus-visible, .current button:focus-visible { outline: 2px solid var(--tone-ink); outline-offset: 2px; }
.stage { display: block; height: 116px; padding: 14px 0 0; overflow: hidden; }
.stage > * { height: 112px; transition: transform var(--dur-slow) var(--ease); }
/* 函套面板压住书脚, 书像插在盒子里 */
.label { position: relative; z-index: 4; display: grid; gap: 2px; padding: 10px 14px 18px; background: var(--tone-panel); }
.label strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fs-body); font-weight: var(--fw-semibold); }
.label small { font-size: var(--fs-caption); }
.bar { position: absolute; inset: auto 14px 9px; height: 3px; overflow: hidden; border-radius: var(--radius-pill); background: var(--tone-wash); }
.bar span { display: block; height: 100%; border-radius: inherit; background: var(--tone-ink); }
@media (hover: hover) { .folder:hover .stage > * { transform: translateY(-6px); } }

.compact { gap: var(--space-2); }
.compact .folder { flex-direction: row; align-items: center; width: auto; max-width: 200px; min-height: 40px; padding-inline: 8px 14px; border-radius: var(--radius-pill); }
.compact .folder[aria-pressed=true] { background: var(--tone-ink); color: var(--tone-wash); }
.compact .stage { flex: none; width: 34px; height: 26px; padding: 0; overflow: visible; }
.compact .stage > * { height: 26px; transform: none; }
.compact .label { min-width: 0; padding: 0 0 0 6px; background: none; }
.compact .label strong { font-size: var(--fs-small); font-weight: var(--fw-medium); }
.compact small, .compact .bar { display: none; }

.current {
  display: grid; grid-template-columns: 44px 168px minmax(0, 1fr) auto; align-items: center; column-gap: var(--space-4);
  margin-top: var(--space-2); padding: var(--space-4) var(--space-5) var(--space-4) var(--space-2);
  border-radius: var(--radius-lg); background: var(--tone-wash); color: var(--tone-ink);
}
.current button { min-height: 44px; }
.back { display: grid; place-items: center; width: 44px; border-radius: var(--radius-pill); }
.portrait { height: 116px; }
.about { min-width: 0; }
.about h2 { font-family: inherit; font-size: var(--fs-title); font-weight: var(--fw-semibold); line-height: 1.3; overflow-wrap: anywhere; }
.about p { margin-top: 2px; font-size: var(--fs-small); }
.segments { display: flex; gap: 4px; max-width: 360px; margin-top: var(--space-3); }
.segments span { flex: 1; height: 5px; overflow: hidden; border-radius: var(--radius-pill); background: var(--tone-panel); }
.segments i { display: block; height: 100%; background: var(--tone-ink); }
.actions { display: flex; align-items: center; gap: var(--space-1); font-size: var(--fs-small); }
.actions button { padding-inline: 12px; border-radius: var(--radius-pill); white-space: nowrap; }
.actions .read-next { padding-inline: 20px; background: var(--tone-ink); color: var(--tone-wash); font-weight: var(--fw-medium); }
@media (hover: hover) {
  .back:hover, .actions button:not(.read-next):hover { background: var(--tone-panel); }
  .read-next:hover { opacity: .9; }
}

.directory { padding: var(--space-4) var(--space-5); }
.directory .input { width: 100%; margin-bottom: var(--space-2); }
.entry { display: flex; align-items: center; gap: var(--space-1); font-size: var(--fs-small); }
.entry + .entry { border-top: 1px solid var(--border); }
.entry button { min-width: 44px; min-height: 44px; border-radius: var(--radius); color: var(--text-2); }
.entry button:not(.jump):hover { background: var(--surface-2); }
.entry .jump { display: flex; flex: 1; align-items: center; gap: var(--space-3); min-width: 0; padding-block: 10px; text-align: start; color: var(--text); }
.thumb { flex: none; width: 72px; height: 52px; padding: 7px 0 0; overflow: hidden; border-radius: var(--radius); background: var(--tone-wash); }
.entry-copy { display: grid; gap: 2px; min-width: 0; overflow-wrap: anywhere; }
.entry-copy strong { font-size: var(--fs-body); font-weight: var(--fw-medium); }
.entry-copy small, .none { color: var(--text-2); font-size: var(--fs-caption); }
.entry .delete-series { color: var(--danger); }
.none { padding-block: var(--space-5); text-align: center; }

@media (pointer: coarse) { .tools button, .compact .folder { min-height: 44px; } }
@media (max-width: 720px) {
  .folders { gap: var(--space-3); margin-inline: calc(-1 * var(--space-4)); padding-inline: var(--space-4); scroll-padding-inline: var(--space-4); scrollbar-width: none; }
  .folder { width: 156px; }
  .stage { height: 96px; padding-top: 12px; }
  .stage > * { height: 94px; }
  .label { padding: 8px 12px 17px; }
  .bar { inset-inline: 12px; }
  .current { grid-template-columns: 44px 120px minmax(0, 1fr); gap: var(--space-3) var(--space-3); padding: var(--space-3) var(--space-3) var(--space-3) 0; }
  .portrait { height: 88px; }
  .actions { grid-column: 1 / -1; padding-inline-start: var(--space-3); }
  .actions .read-next { flex: 1; }
}
@media (max-width: 1000px) and (min-width: 721px) {
  .current { grid-template-columns: 44px 144px minmax(0, 1fr); row-gap: var(--space-2); }
  .portrait { height: 100px; }
  .actions { grid-column: 3; }
}
@media (prefers-reduced-motion: reduce) { .stage > * { transition: none; } }
</style>
