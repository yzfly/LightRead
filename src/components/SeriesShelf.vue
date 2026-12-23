<script setup lang="ts">
import { computed, ref } from 'vue'
import { useLibrary } from '../stores/library'
import { getStorage } from '../storage'
import { useSettings } from '../stores/settings'
import { t } from '../i18n'
import { toast } from '../services/toast'
import AppModal from './AppModal.vue'

defineProps<{ active: string }>()
const emit = defineEmits<{ open: [id: string] }>()
const library = useLibrary()
const settings = useSettings()
const books = computed(() => library.books.filter(b => b.kind !== 'paper'))
const byId = computed(() => new Map(books.value.map(b => [b.id, b])))
const members = (id: string) => (library.booklistBookIds[id] ?? []).filter(key => byId.value.has(key))
const series = computed(() => library.booklists.filter(list => settings.seriesIds.includes(list.id)).map(list => ({
  ...list, ids: members(list.id),
})))
const editor = ref(false)
const editing = ref('')
const title = ref('')
const query = ref('')
const volumes = ref<string[]>([])
const original = ref<string[]>([])
const chosen = computed(() => new Set(volumes.value))
const busy = ref(false)
const candidates = computed(() => {
  const q = query.value.toLocaleLowerCase().trim()
  return books.value.filter(b => !chosen.value.has(b.id) && (!q || (b.title + ' ' + b.author).toLocaleLowerCase().includes(q)))
})
function edit(id = '') {
  editing.value = id
  title.value = library.booklists.find(l => l.id === id)?.name ?? ''
  query.value = ''
  original.value = members(id)
  volumes.value = [...original.value]
  editor.value = true
}
function move(i: number, d: number) {
  const [item] = volumes.value.splice(i, 1)
  volumes.value.splice(i + d, 0, item)
}
function detach() {
  settings.seriesIds = settings.seriesIds.filter(id => id !== editing.value)
  editor.value = false
}
async function save() {
  const name = title.value.trim()
  if (!name || busy.value) return
  if (library.booklists.some(l => l.id !== editing.value && l.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
    toast(t('library.booklistNameExists'), 'error')
    return
  }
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
    editor.value = false
    emit('open', id)
  } catch {
    toast(t('series.failed'), 'error')
    await library.refresh()
  } finally { busy.value = false }
}
</script>

<template>
  <section class="series" :aria-label="t('series.title')">
    <div class="tools">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M3 8V6a2 2 0 0 1 2-2h5l3 3h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8Zm0 2h18"/></svg>
      <strong>{{ t('series.title') }}</strong>
      <button v-if="active" class="edit-series" @click="edit(active)">{{ t(settings.seriesIds.includes(active) ? 'series.edit' : 'series.convert') }}</button>
      <button class="new-series" @click="edit()">
        <svg width="16" height="16" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 4v16M4 12h16"/></svg>{{ t('series.new') }}
      </button>
    </div>
    <div v-if="series.length" class="folders">
      <button v-for="(list, i) in series" :key="list.id" class="folder" :title="list.name"
        :aria-pressed="active === list.id" @click="emit('open', active === list.id ? '' : list.id)">
        <span class="art" aria-hidden="true" :style="{ '--tone': ['#77989d','#b18d6b','#9897ae','#b37568','#769581'][i%5] }">
          <span class="inside">
            <span v-for="key in list.ids.slice(0,3)" :key="key" class="volume">
              <img v-if="library.coverUrls[key]" :src="library.coverUrls[key]" loading="lazy" alt="" />
              <b v-else>{{ byId.get(key)?.title.slice(0, 2) }}</b>
            </span>
          </span>
          <span class="glass">
            <span class="frost">
              <img v-for="key in list.ids.slice(0,3).filter(id => library.coverUrls[id])" :key="key" :src="library.coverUrls[key]" alt="" loading="lazy" />
            </span>
          </span>
        </span>
        <span class="caption"><strong>{{ list.name }}</strong><small>{{ list.ids.length }}</small></span>
      </button>
    </div>
    <AppModal v-if="editor" :title="t(editing ? 'series.edit' : 'series.new')" @close="!busy && (editor = false)">
      <div class="organize">
        <input v-model="title" class="input" maxlength="60" :placeholder="t('series.name')" :aria-label="t('series.name')" />
        <small>{{ t('series.order') }}</small>
        <ol v-if="volumes.length">
          <li v-for="(key,i) in volumes" :key="key">
            <small>{{ i+1 }}</small><span>{{ byId.get(key)?.title }}</span>
            <button v-for="d in [-1, 1]" :key="d" :disabled="i+d < 0 || i+d >= volumes.length" :aria-label="t(d < 0 ? 'series.up' : 'series.down')" @click="move(i,d)">
              <svg viewBox="0 0 20 20" width="18" height="18" stroke="currentColor" stroke-width="1.7" fill="none" aria-hidden="true"><path :d="d < 0 ? 'M4 13l6-6 6 6' : 'M4 7l6 6 6-6'"/></svg>
            </button>
            <button :aria-label="t('series.remove')" @click="volumes.splice(i, 1)"><svg viewBox="0 0 20 20" width="18" height="18" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="m5 5 10 10M5 15 15 5"/></svg></button>
          </li>
        </ol>
        <input v-model="query" type="search" class="input" :placeholder="t('series.search')" :aria-label="t('series.search')" />
        <div class="candidates">
          <button v-for="book in candidates" :key="book.id" @click="volumes.push(book.id)">
            <span>{{ book.title }}<small v-if="book.author"> · {{ book.author }}</small></span>
            <svg viewBox="0 0 20 20" width="18" height="18" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M3 10h14M10 3v14"/></svg>
          </button>
          <small v-if="!candidates.length">{{ t('series.empty') }}</small>
        </div>
        <button v-if="settings.seriesIds.includes(editing)" class="detach" :disabled="busy" @click="detach">{{ t('series.detach') }}</button>
      </div>
      <template #footer>
        <div class="actions">
          <button class="btn" :disabled="busy" @click="editor = false">{{ t('common.cancel') }}</button>
          <button class="btn btn-primary" :disabled="!title.trim() || busy" @click="save">{{ t('common.save') }}</button>
        </div>
      </template>
    </AppModal>
  </section>
</template>

<style scoped>
.tools button, .organize button, .folder { appearance: none; background: none; border: 0; color: inherit; font: inherit; cursor: pointer; padding: 0; }
.actions { display: flex; gap: var(--space-3); justify-content: flex-end; }
.organize { padding: var(--space-4) var(--space-5); }
.tools button:hover { text-decoration: underline; }

.series { min-width: 0; margin-block: var(--space-2); }
.tools, .tools button, .caption, li, .candidates button { display: flex; align-items: center; gap: var(--space-2); }
.tools { color: var(--text-2); font-size: var(--fs-small); }
.tools strong { margin-inline-end: auto; font-weight: var(--fw-medium); }
.tools button { color: var(--brand); min-height: 38px; font-size: var(--fs-small); }
.folders { display: flex; gap: var(--space-3); overflow-x: auto; padding: 4px; scrollbar-width: thin; }
.folder { width: clamp(106px, 18vw, 142px); flex: none; padding: 8px; border-radius: var(--radius); border: 1px solid transparent; }
.folder:hover { background: var(--surface-2); }
.folder[aria-pressed=true] { background: var(--brand-light); border-color: var(--brand); }
.art { display: block; position: relative; aspect-ratio: 1.32; filter: drop-shadow(0 3px 3px #0002); }
.inside { position: absolute; inset: 0; display: flex; gap: 3%; padding: 11% 6% 0; border-radius: 8px; background: linear-gradient(155deg, color-mix(in srgb,var(--tone) 70%,white),var(--tone)); clip-path: polygon(0 11%,40% 11%,48% 0,100% 0,100% 100%,0 100%); overflow: hidden; }
.volume { flex: 1; min-width: 0; height: 110%; background: linear-gradient(105deg,#fff4,transparent 20%,#fff3),color-mix(in srgb,var(--tone) 66%,var(--card)); border-radius: 4px; overflow: hidden; box-shadow: var(--shadow-1); }
.volume:nth-child(2) { background: color-mix(in srgb,#c89471 66%,var(--card)); }
.volume:nth-child(3) { background: color-mix(in srgb,#95a887 66%,var(--card)); }
.volume img { width: 100%; height: 100%; object-fit: cover; object-position: top; }
.volume b { display: block; padding: 2px; font-family: serif; font-size: var(--fs-caption); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.glass {
  position: absolute; inset: 40% 0 0; border-radius: 7px; overflow: hidden;
  background: color-mix(in srgb,var(--tone) 40%,transparent);
  border-top: 1px solid #fffa; box-shadow: 0 -2px 6px #0001;
  backdrop-filter: blur(6px); -webkit-backdrop-filter: blur(6px);
}
.glass::after {
  content: ''; position: absolute; inset: 0;
  background: linear-gradient(118deg,#fff6,#fff1 34%,#fff4 70%,#fff1);
  box-shadow: inset 0 1px 3px #fff5;
}
.frost { display: flex; position: absolute; inset: -16%; filter: blur(7px); opacity: .92; }
.frost img { object-fit: cover; object-position: bottom; width: 0; flex: 1; min-width: 0; }
.caption { margin-top: var(--space-2); font-size: var(--fs-small); }
.caption strong, .organize span { flex: 1; text-align: left; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: var(--fw-medium); }
small, .detach { color: var(--text-2); font-size: var(--fs-caption); }
.organize { display: grid; grid-template-columns: minmax(0,1fr); gap: var(--space-3); font-size: var(--fs-small); }
ol, .candidates { max-height: 23dvh; overflow: auto; padding: 0; margin: 0; }
li, .candidates button { min-height: 44px; width: 100%; border-bottom: 1px solid var(--border); }
li button { display: grid; place-items: center; width: 34px; height: 42px; }
li button:disabled { opacity: .25; }
.candidates button:hover, li button:hover { color: var(--brand); }
</style>
