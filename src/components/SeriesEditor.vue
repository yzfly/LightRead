<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { useLibrary } from '../stores/library'
import { useSettings } from '../stores/settings'
import { getStorage } from '../storage'
import { askConfirm } from '../services/confirm'
import { toast } from '../services/toast'
import { t } from '../i18n'
import AppModal from './AppModal.vue'

const emit = defineEmits<{ saved: [id: string] }>()
const library = useLibrary()
const settings = useSettings()
const books = computed(() => library.books.filter(b => b.kind !== 'paper'))
const byId = computed(() => new Map(books.value.map(b => [b.id, b])))
const visible = ref(false)
const busy = ref(false)
const editing = ref('')
const originalTitle = ref('')
const original = ref<string[]>([])
const initialSelection = ref<string[]>([])
const title = ref('')
const query = ref('')
const volumes = ref<string[]>([])
const orderedList = ref<HTMLOListElement>()
const existing = computed(() => settings.seriesIds.includes(editing.value))
const chosen = computed(() => new Set(volumes.value))
function differsFrom(ids: string[]) {
  return volumes.value.length !== ids.length || volumes.value.some((key, i) => ids[i] !== key)
}
const canReset = computed(() => differsFrom(initialSelection.value))
const dirty = computed(() => differsFrom(original.value) || title.value.trim() !== originalTitle.value)
const duplicate = computed(() => library.booklists.some(l => l.id !== editing.value &&
  l.name.trim().toLocaleLowerCase() === title.value.trim().toLocaleLowerCase()))
const candidates = computed(() => {
  const q = query.value.toLocaleLowerCase().trim()
  return books.value.filter(b => !chosen.value.has(b.id) && (!q || (b.title + ' ' + b.author).toLocaleLowerCase().includes(q)))
})

function edit(id = '', seed: string[] = [], name = '') {
  if (busy.value) return
  editing.value = id
  originalTitle.value = library.booklists.find(l => l.id === id)?.name ?? ''
  title.value = originalTitle.value || name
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
function move(i: number, d: number) {
  const [item] = volumes.value.splice(i, 1)
  volumes.value.splice(i + d, 0, item)
  reveal(i + d)
}
function sortTitles() {
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
  volumes.value.sort((a, b) => collator.compare(byId.value.get(a)?.title ?? '', byId.value.get(b)?.title ?? ''))
  reveal(0)
}
function detach() {
  if (busy.value || dirty.value) return
  settings.seriesIds = settings.seriesIds.filter(id => id !== editing.value)
  visible.value = false
  emit('saved', editing.value)
}

async function save() {
  const name = title.value.trim()
  if (!name || busy.value || duplicate.value) return
  busy.value = true
  try {
    if (!editing.value) editing.value = await library.createBooklist(name)
    const id = editing.value
    const list = library.booklists.find(l => l.id === id)
    if (!list) throw new Error('missing')
    if (list.name !== name) await library.renameBooklist(id, name)
    const removed = original.value.filter(key => !chosen.value.has(key))
    if (volumes.value.some((key, i) => original.value[i] !== key)) {
      // Both stores list volumes by addedAt. Preserve membership while moving a volume.
      const storage = await getStorage()
      await storage.addBooksToBooklist(id, [...volumes.value], { addedAt: Date.now() - volumes.value.length })
      library.booklistBookIds[id] = await storage.listBooklistBookIds(id)
    }
    if (removed.length) await library.removeBooksFromBooklist(id, removed)
    if (!settings.seriesIds.includes(id)) settings.seriesIds = [...settings.seriesIds, id]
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
      <label>{{ t('series.name') }}
        <input v-model="title" class="input" maxlength="60" :placeholder="t('series.name')" :aria-invalid="duplicate" />
      </label>
      <small v-if="duplicate" class="warning" role="alert">{{ t('series.duplicate') }}</small>
      <div class="order-head">
        <strong aria-live="polite">{{ t('series.count', { count: volumes.length }) }}</strong>
        <button v-if="volumes.length > 1" class="sort-titles" @click="sortTitles">{{ t('series.byTitle') }}</button>
        <button v-if="canReset" class="restore" @click="volumes = [...initialSelection]">{{ t('series.reset') }}</button>
      </div>
      <small>{{ t(volumes.length ? 'series.order' : 'series.start') }}</small>
      <ol v-if="volumes.length" ref="orderedList">
        <li v-for="(key,i) in volumes" :key="key">
          <small class="number">{{ i+1 }}</small>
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
small { color: var(--text-2); font-size: var(--fs-caption); line-height: 1.45; }
.warning { color: var(--danger); }
.order-head, li, .candidates button, .actions { display: flex; align-items: center; }
.order-head, .actions { gap: var(--space-3); justify-content: flex-end; }
.order-head strong { margin-inline-end: auto; font-weight: var(--fw-medium); }
.order-head button, .organize .detach { color: var(--brand); min-height: 36px; }
.organize .detach { color: var(--text-2); }
ol, .candidates { max-height: 23dvh; overflow: auto; padding: 0; margin: 0; }
li, .candidates button { min-height: 48px; width: 100%; border-bottom: 1px solid var(--border); }
.number { min-width: 2em; font-variant-numeric: tabular-nums; }
span { flex: 1; text-align: start; overflow-wrap: anywhere; padding-block: 6px; }
span small { display: block; }
li button { display: grid; place-items: center; width: 42px; height: 44px; }
li button:disabled { opacity: .25; }
.candidates button { gap: 10px; padding-right: 12px; }
.candidates img { width: 24px; height: 34px; border-radius: 2px; object-fit: cover; }
.candidates svg, .candidates button:hover, li button:hover { color: var(--brand); }
</style>
