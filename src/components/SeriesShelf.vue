<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useLibrary } from '../stores/library'
import { useSettings } from '../stores/settings'
import { t } from '../i18n'
import AppModal from './AppModal.vue'

const props = defineProps<{ active: string; deleting: boolean }>()
const emit = defineEmits<{ open: [id: string]; edit: [id: string]; delete: [id: string] }>()
const library = useLibrary()
const settings = useSettings()
const books = computed(() => library.books.filter(b => b.kind !== 'paper'))
const byId = computed(() => new Map(books.value.map(b => [b.id, b])))
const members = (id: string) => (library.booklistBookIds[id] ?? []).filter(key => byId.value.has(key))
const series = computed(() => library.booklists.filter(list => settings.seriesIds.includes(list.id)).map(list => ({
  ...list, ids: members(list.id),
})))
// Keep the accent stable when a list moves, changes its name or gains volumes.
const tones = ['pine', 'slate', 'clay', 'iris', 'bronze', 'ocean'] as const
function seriesTone(id: string) {
  let hash = 0
  for (const ch of id) hash = (Math.imul(hash, 31) + ch.charCodeAt(0)) >>> 0
  return tones[hash % tones.length]
}
const manager = ref(false)
const search = ref('')
const selected = computed(() => series.value.find(list => list.id === props.active))
const matches = computed(() => {
  const query = search.value.trim().toLocaleLowerCase()
  if (!query) return series.value
  return series.value.filter(list => list.name.toLocaleLowerCase().includes(query) || list.ids.some(key => {
    const book = byId.value.get(key)
    return book && (book.title + ' ' + book.author).toLocaleLowerCase().includes(query)
  }))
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
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M3 8V6a2 2 0 0 1 2-2h5l3 3h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8Zm0 2h18"/></svg>
      <strong>{{ t('series.title') }}</strong>
      <button v-if="active && !selected" class="edit-series" :disabled="deleting" @click="edit(active)">{{ t('series.convert') }}</button>
      <button v-if="series.length" class="manage-series" @click="search = ''; manager = true">{{ t('series.manage') }}</button>
      <button class="new-series" @click="edit()">
        <svg width="16" height="16" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 4v16M4 12h16"/></svg>{{ t('series.new') }}
      </button>
    </div>
    <div v-if="series.length" ref="folders" class="folders">
      <button v-for="list in series" :key="list.id" class="folder" :data-tone="seriesTone(list.id)" :title="list.name" :aria-label="list.name + ' · ' + t('series.count', { count: list.ids.length })"
        :aria-pressed="active === list.id" @click="emit('open', active === list.id ? '' : list.id)">
        <span class="art" aria-hidden="true">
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
    <div v-if="selected" class="tools current">
      <button class="back" @click="open('')" :aria-label="t('series.back')" :title="t('series.back')">
        <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m12 4-6 6 6 6"/></svg>
      </button>
      <strong>{{ selected.name }}</strong>
      <button class="edit-series" :disabled="deleting" @click="edit(active)">{{ t('series.edit') }}</button>
      <button class="delete-series" :disabled="deleting" @click="emit('delete', active)">{{ t('series.delete') }}</button>
    </div>
    <AppModal v-if="manager" :title="t('series.manage')" @close="manager = false">
      <div class="directory">
        <input v-model="search" type="search" class="input" :placeholder="t('series.find')" :aria-label="t('series.find')" />
        <div v-for="list in matches" :key="list.id" class="entry">
          <button class="jump" @click="open(list.id)">
            <strong>{{ list.name }}</strong>
            <small>{{ t('series.count', { count: list.ids.length }) }}</small>
          </button>
          <button :aria-label="t('common.edit') + ' ' + list.name" :disabled="deleting" @click="edit(list.id)">{{ t('common.edit') }}</button>
          <button class="delete-series" :aria-label="t('common.delete') + ' ' + list.name" :disabled="deleting" @click="emit('delete', list.id)">{{ t('common.delete') }}</button>
        </div>
        <p v-if="!matches.length">{{ t(series.length ? 'series.noMatches' : 'series.none') }}</p>
      </div>
    </AppModal>
  </section>
</template>

<style scoped>
.tools button, .entry button, .folder { appearance: none; background: none; border: 0; color: inherit; font: inherit; cursor: pointer; padding: 0; }
.tools button:hover { text-decoration: underline; }

.series { min-width: 0; margin-block: var(--space-2); }
.tools, .tools button, .caption, .entry { display: flex; align-items: center; gap: var(--space-2); }
.tools { flex-wrap: wrap; color: var(--text-2); font-size: var(--fs-small); }
.tools strong { margin-inline-end: auto; font-weight: var(--fw-medium); }
.tools button { color: var(--brand); min-height: 38px; font-size: var(--fs-small); }

.folders { display: flex; gap: var(--space-3); overflow-x: auto; padding: 4px; scrollbar-width: thin; }
.folder {
  --tone: #54796e;
  --rim: color-mix(in srgb, var(--tone) 78%, white);
  --edge: color-mix(in srgb, var(--tone) 80%, #202630);
  --tint: color-mix(in srgb, var(--tone) 10%, var(--card));
  width: clamp(106px, 18vw, 142px); flex: none; padding: 8px;
  border-radius: var(--radius); border: 1px solid transparent;
}
.folder[data-tone=slate] { --tone: #647995; }
.folder[data-tone=clay] { --tone: #a06959; }
.folder[data-tone=iris] { --tone: #80728b; }
.folder[data-tone=bronze] { --tone: #98784f; }
.folder[data-tone=ocean] { --tone: #49787e; }
:is([data-theme='dark']) .folder {
  --rim: color-mix(in srgb, var(--tone) 92%, white);
  --edge: color-mix(in srgb, var(--tone) 68%, #171b23);
  --tint: color-mix(in srgb, var(--tone) 22%, var(--card));
}
.folder:hover { background: var(--surface-2); }
.folder[aria-pressed=true] { background: var(--tint); border-color: var(--rim); }
.folder[aria-pressed=true] small { color: var(--text); }
.art { display: block; position: relative; aspect-ratio: 1.32; filter: drop-shadow(0 3px 3px #19242d26); }
.inside {
  position: absolute; inset: 0; display: flex; gap: 3%; padding: 11% 6% 0;
  border-radius: var(--radius); background: linear-gradient(155deg,var(--rim),var(--edge));
  clip-path: polygon(0 11%,40% 11%,48% 0,100% 0,100% 100%,0 100%); overflow: hidden;
}
.volume {
  flex: 1; min-width: 0; height: 110%; border-radius: var(--radius-xs); overflow: hidden;
  background: linear-gradient(105deg,#fff3,transparent 24%), color-mix(in srgb,var(--tone) 24%,var(--card));
  box-shadow: var(--shadow-1);
}
.volume:nth-child(2) { background: color-mix(in srgb, var(--tone) 12%, var(--card)); }
.volume:nth-child(3) { background: color-mix(in srgb, var(--tone) 32%, var(--card)); }
.volume img { width: 100%; height: 100%; object-fit: cover; object-position: top; filter: saturate(.72); }
.volume b { display: block; padding: 2px; font-family: serif; font-size: var(--fs-caption); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.glass {
  position: absolute; inset: 40% 0 0; border-radius: var(--radius); overflow: hidden;
  background: linear-gradient(150deg, var(--rim), var(--tone) 55%, var(--edge));
  border-top: 1px solid #ffffff91; box-shadow: var(--shadow-1);
}
.glass::after {
  content: ''; position: absolute; inset: 0;
  background: linear-gradient(122deg,#ffffff30,transparent 40%,#ffffff12 72%,transparent);
  border: 1px solid #ffffff1a; border-radius: inherit;
}
.frost { display: flex; position: absolute; inset: -16%; filter: blur(8px) saturate(.42); opacity: .29; }
.frost img { object-fit: cover; object-position: bottom; width: 0; flex: 1; min-width: 0; }
.caption { margin-top: var(--space-2); font-size: var(--fs-small); }
.caption strong { flex: 1; text-align: left; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: var(--fw-medium); }
small, .directory p { color: var(--text-2); font-size: var(--fs-caption); }
.current { flex-wrap: nowrap; gap: var(--space-3); border-block-start: 1px solid var(--border); margin-top: var(--space-1); }
.current strong { flex: 1; min-width: 0; color: var(--text); overflow-wrap: anywhere; }
.current button, .entry button { min-height: 44px; min-width: 44px; justify-content: center; color: var(--brand); }
.current .back { margin-inline: -8px -12px; color: var(--text-2); }
.directory { padding: var(--space-4) var(--space-5); }
.directory .input { width: 100%; }
.entry { border-bottom: 1px solid var(--border); font-size: var(--fs-small); }
.entry .jump { flex: 1; display: grid; justify-content: stretch; gap: 3px; text-align: start; padding-block: 12px; color: var(--text); overflow-wrap: anywhere; }
.entry .jump strong { font-weight: var(--fw-medium); }
.entry button:hover { text-decoration: underline; }
.tools .delete-series, .entry .delete-series { color: var(--danger); }
</style>
