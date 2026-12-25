<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { useLibrary } from '../stores/library'
import { useDragOrder } from '../composables/useDragOrder'
import { saveSeries } from '../services/series'
import { freshTone, isSeries, SERIES_TONES, seriesTone, type SeriesTone } from '../services/seriesCore'
import { askConfirm } from '../services/confirm'
import { toast } from '../services/toast'
import { t } from '../i18n'
import AppModal from './AppModal.vue'
import SeriesCovers from './SeriesCovers.vue'
import '../styles/series-tones.css'

const emit = defineEmits<{ saved: [id: string] }>()
const library = useLibrary()
const books = computed(() => library.books.filter(b => b.kind !== 'paper'))
const byId = computed(() => new Map(books.value.map(b => [b.id, b])))
const visible = ref(false)
const busy = ref(false)
const editing = ref('')
const originalTitle = ref('')
const original = ref<string[]>([])
const initialSelection = ref<string[]>([])
const title = ref('')
const tone = ref<SeriesTone>('pine')
const originalTone = ref<SeriesTone>('pine')
const query = ref('')
const volumes = ref<string[]>([])
const orderedList = ref<HTMLOListElement>()
const existing = computed(() => isSeries(library.booklists.find(l => l.id === editing.value)))
const chosen = computed(() => new Set(volumes.value))
const chosenBooks = computed(() => volumes.value.flatMap(key => byId.value.get(key) ?? []))
function differsFrom(ids: string[]) {
  return volumes.value.length !== ids.length || volumes.value.some((key, i) => ids[i] !== key)
}
const canReset = computed(() => differsFrom(initialSelection.value))
const dirty = computed(() => differsFrom(original.value) || title.value.trim() !== originalTitle.value || tone.value !== originalTone.value)
const duplicate = computed(() => library.booklists.some(l => l.id !== editing.value &&
  l.name.trim().toLocaleLowerCase() === title.value.trim().toLocaleLowerCase()))
const candidates = computed(() => {
  const q = query.value.toLocaleLowerCase().trim()
  return books.value.filter(b => !chosen.value.has(b.id) && (!q || (b.title + ' ' + b.author).toLocaleLowerCase().includes(q)))
})

function edit(id = '', seed: string[] = [], name = '') {
  if (busy.value) return
  editing.value = id
  const list = library.booklists.find(l => l.id === id)
  originalTitle.value = list?.name ?? ''
  title.value = originalTitle.value || name
  tone.value = originalTone.value = isSeries(list)
    ? seriesTone(id, list!.series)
    : freshTone(library.booklists.filter(isSeries).map(l => seriesTone(l.id, l.series)))
  query.value = ''
  original.value = (library.booklistBookIds[id] ?? []).filter(key => byId.value.has(key))
  volumes.value = id ? [...original.value] : [...new Set(seed)].filter(key => byId.value.has(key))
  initialSelection.value = [...volumes.value]
  visible.value = true
}
defineExpose({ edit })

async function close() {
  if (busy.value) return
  if (dirty.value && !await askConfirm(t('series.discardHint'), {
    title: t('series.discardTitle'), confirmLabel: t('series.discard'), danger: true,
  })) return
  visible.value = false
}

function reveal(index: number) {
  nextTick(() => orderedList.value?.children[index]?.scrollIntoView({ block: 'nearest' }))
}
function add(id: string) {
  if (chosen.value.has(id)) return
  volumes.value.push(id)
  reveal(volumes.value.length - 1)
}
function place(from: number, to: number) {
  const [item] = volumes.value.splice(from, 1)
  volumes.value.splice(to, 0, item)
}
const { dragging, start: drag } = useDragOrder(place)
function move(i: number, d: number) {
  place(i, i + d)
  reveal(i + d)
}
function sortTitles() {
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
  volumes.value.sort((a, b) => collator.compare(byId.value.get(a)?.title ?? '', byId.value.get(b)?.title ?? ''))
  reveal(0)
}
async function detach() {
  if (busy.value || dirty.value) return
  busy.value = true
  try {
    await library.setBooklistSeries(editing.value, '')
    visible.value = false
    emit('saved', editing.value)
  } catch {
    toast(t('series.failed'), 'error')
  } finally { busy.value = false }
}

async function save() {
  const name = title.value.trim()
  if (!name || busy.value || duplicate.value) return
  busy.value = true
  try {
    const reordered = volumes.value.some((key, i) => original.value[i] !== key)
    const id = await saveSeries(library, {
      id: editing.value,
      name,
      tone: tone.value,
      bookIds: reordered ? [...volumes.value] : [],
      removed: original.value.filter(key => !chosen.value.has(key)),
    })
    visible.value = false
    emit('saved', id)
  } catch {
    toast(t('series.failed'), 'error')
    await library.refresh()
  } finally { busy.value = false }
}
</script>

<template>
  <AppModal v-if="visible" :title="t(!editing ? 'series.new' : existing ? 'series.edit' : 'series.convert')" @close="close">
    <fieldset class="organize" :disabled="busy">
      <div class="identity" :data-series-tone="tone">
        <div class="preview"><SeriesCovers :books="chosenBooks" /></div>
        <div class="fields">
          <label>{{ t('series.name') }}
            <input v-model="title" class="input" maxlength="60" :placeholder="t('series.namePlaceholder')" :aria-invalid="duplicate" />
          </label>
          <small v-if="duplicate" class="warning" role="alert">{{ t('series.duplicate') }}</small>
          <div class="tones" role="group" :aria-label="t('series.tone')">
            <button v-for="item in SERIES_TONES" :key="item" type="button" :data-series-tone="item" :aria-pressed="tone === item" :aria-label="t(`series.tone.${item}`)" :title="t(`series.tone.${item}`)" @click="tone = item"><i /></button>
          </div>
        </div>
      </div>
      <div class="order-head">
        <strong aria-live="polite">{{ t('series.count', { count: volumes.length }) }}</strong>
        <button v-if="volumes.length > 1" class="sort-titles" @click="sortTitles">{{ t('series.byTitle') }}</button>
        <button v-if="canReset" class="restore" @click="volumes = [...initialSelection]">{{ t('series.reset') }}</button>
      </div>
      <small>{{ t(volumes.length ? 'series.order' : 'series.start') }}</small>
      <ol v-if="volumes.length" ref="orderedList" data-order-list>
        <li v-for="(key,i) in volumes" :key="key" :class="{ dragging: dragging === i }">
          <span v-if="volumes.length > 1" class="grip" :title="t('booklist.drag')" @pointerdown="drag($event, i)">
            <svg viewBox="0 0 18 18" width="18" height="18" stroke="currentColor" aria-hidden="true"><path d="M2 5h14M2 9h14M2 13h14"/></svg>
          </span>
          <small class="number">{{ i+1 }}</small>
          <img v-if="library.coverUrls[key]" :src="library.coverUrls[key]" alt="" loading="lazy" />
          <i v-else class="no-cover" aria-hidden="true" />
          <span>{{ byId.get(key)?.title }}<small v-if="byId.get(key)?.author">{{ byId.get(key)?.author }}</small></span>
          <button v-for="d in [-1, 1]" :key="d" :disabled="i+d < 0 || i+d >= volumes.length" :aria-label="t(d < 0 ? 'series.up' : 'series.down')" @click="move(i,d)">
            <svg viewBox="0 0 20 20" width="18" height="18" stroke="currentColor" stroke-width="1.7" fill="none" aria-hidden="true"><path :d="d < 0 ? 'M4 13l6-6 6 6' : 'M4 7l6 6 6-6'"/></svg>
          </button>
          <button :aria-label="t('series.remove')" @click="volumes.splice(i, 1)"><svg viewBox="0 0 20 20" width="18" height="18" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="m5 5 10 10M5 15 15 5"/></svg></button>
        </li>
      </ol>
      <input v-model="query" type="search" class="input" :placeholder="t('series.search')" :aria-label="t('series.search')" />
      <div class="candidates">
        <button v-for="book in candidates" :key="book.id" @click="add(book.id)">
          <img v-if="library.coverUrls[book.id]" :src="library.coverUrls[book.id]" alt="" loading="lazy" />
          <i v-else class="no-cover" aria-hidden="true" />
          <span>{{ book.title }}<small v-if="book.author">{{ book.author }}</small></span>
          <svg viewBox="0 0 20 20" width="18" height="18" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M3 10h14M10 3v14"/></svg>
        </button>
        <small v-if="!candidates.length">{{ t(query.trim() ? 'series.noBooks' : 'series.empty') }}</small>
      </div>
      <button v-if="existing && !dirty" class="detach" @click="detach">{{ t('series.detach') }}</button>
    </fieldset>
    <template #footer>
      <div class="actions">
        <button class="btn" :disabled="busy" @click="close">{{ t('common.cancel') }}</button>
        <button class="btn btn-primary" :disabled="!title.trim() || duplicate || busy" @click="save">{{ t('common.save') }}</button>
      </div>
    </template>
  </AppModal>
</template>

<style scoped>
.organize { display: grid; grid-template-columns: minmax(0,1fr); min-width: 0; margin: 0; border: 0; gap: 10px; padding: var(--space-4) var(--space-5); font-size: var(--fs-small); }
.organize button { appearance: none; border: 0; padding: 0; background: none; color: inherit; font: inherit; cursor: pointer; }
.organize label { display: grid; gap: 6px; }
.input { width: 100%; min-width: 0; }
.identity { display: grid; grid-template-columns: 148px minmax(0, 1fr); overflow: hidden; border-radius: var(--radius-lg); background: var(--tone-wash); color: var(--tone-ink); transition: background-color var(--dur) var(--ease); }
.preview { align-self: end; height: 102px; overflow: hidden; padding-top: 10px; }
.fields { display: grid; gap: var(--space-2); padding: var(--space-3) var(--space-3) var(--space-1); background: var(--tone-panel); transition: background-color var(--dur) var(--ease); }
.tones { display: flex; flex-wrap: wrap; margin-inline: -8px; }
.organize .tones button { display: grid; place-items: center; width: 36px; height: 40px; }
.tones i { width: 22px; height: 22px; border-radius: 50%; background: var(--tone-ink); border: 2px solid var(--tone-wash); }
.tones button[aria-pressed=true] i { outline: 2px solid var(--tone-ink); }
small { color: var(--text-2); font-size: var(--fs-caption); line-height: 1.45; }
.identity .fields .warning { color: var(--danger); }
.order-head, li, .candidates button, .actions { display: flex; align-items: center; }
.order-head, .actions { gap: var(--space-3); justify-content: flex-end; }
.order-head strong { margin-inline-end: auto; font-weight: var(--fw-medium); }
.order-head button, .organize .detach { color: var(--brand); min-height: 36px; }
.organize .detach { color: var(--text-2); }
ol, .candidates { overflow: auto; padding: 0 var(--space-2); margin: 0; border: 1px solid var(--border); border-radius: var(--radius); }
ol { max-height: 30dvh; }
.candidates { max-height: 26dvh; }
.candidates > small { display: block; padding: var(--space-3) 0; }
li, .candidates button { min-height: 48px; width: 100%; }
li + li, .candidates button + button { border-top: 1px solid var(--border); }
@media (max-width: 480px) {
  .identity { grid-template-columns: 132px minmax(0, 1fr); }
  .preview { height: 92px; }
  .tones { display: grid; grid-template-columns: repeat(4, 44px); justify-content: space-between; }
  .organize .tones button { width: 44px; height: 44px; }
}
.dragging { position: relative; background: var(--brand-light); border-radius: var(--radius-sm); }
.grip { flex: none; display: grid; place-items: center; width: 36px; height: 44px; padding: 0; color: var(--text-3); cursor: grab; touch-action: none; user-select: none; }
.grip:hover, .dragging .grip { color: var(--brand); }
.dragging .grip { cursor: grabbing; }
.number { min-width: 1.8em; font-variant-numeric: tabular-nums; }
span { flex: 1; text-align: start; overflow-wrap: anywhere; padding-block: 6px; }
span small { display: block; }
li img, li .no-cover { margin-inline-end: 10px; }
li button { display: grid; place-items: center; width: 42px; height: 44px; }
li button:disabled { opacity: .25; }
.candidates button { gap: 10px; padding-right: 12px; }
li img, .candidates img, .no-cover { flex: none; width: 24px; height: 34px; border-radius: var(--radius-xs); object-fit: cover; }
.no-cover { background: var(--surface-2); border: 1px solid var(--border); }
.candidates svg, .candidates button:hover, li button:hover { color: var(--brand); }
</style>
