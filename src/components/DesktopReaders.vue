<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useRouter, type RouteLocationNormalizedLoaded } from 'vue-router'
import { useLibrary } from '../stores/library'
import { addTab, neighbour, readerTabs as tabs } from '../services/readerTabs'
import { readerPath } from '../services/readerRoute'
import { listeningSession as session } from '../composables/useListeningSession'
import { t } from '../i18n'
import ReaderPane from './ReaderPane.vue'
import ColumnResizer from './ColumnResizer.vue'

const router = useRouter()
const library = useLibrary()
const books = computed(() => new Map(library.books.map(book => [book.id, book])))
const active = computed(() => String(router.currentRoute.value.params.id ?? ''))
const list = ref<HTMLElement>()
const workspace = ref<HTMLElement>()
const width = ref(0)
const fraction = ref(0.5)
const routes = new Map<string, RouteLocationNormalizedLoaded>()
const pair = ref<string[]>([])
const canSplit = computed(() => width.value >= 800 && tabs.value.length > 1)
const split = computed(() => canSplit.value && pair.value.includes(active.value))
const left = computed({
  get: () => Math.round(Math.max(360, Math.min(width.value - 360, width.value * fraction.value))),
  set: value => { fraction.value = value / width.value },
})
const panes = shallowRef<RouteLocationNormalizedLoaded[]>([])
let observer: ResizeObserver | undefined
let previous = ''

function open(id: string) {
  const book = books.value.get(id)
  if (book) return router.push(readerPath(book))
}

watch(router.currentRoute, (route, from) => {
  const id = active.value
  if (!id) return
  if (from?.params.id && from.params.id !== id) previous = String(from.params.id)
  if (!pair.value.includes(id)) pair.value = []
  addTab(tabs.value, id)
  routes.set(id, route)
  void nextTick(() => list.value?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }))
}, { immediate: true })

// Keep a playing book mounted when leaving for the shelf. Inactive tabs cost
// only a route and a book id. Their readers save progress when unmounted.
watch([router.currentRoute, session, split, pair], ([route, player]) => {
  if (!active.value) {
    panes.value = player ? panes.value.filter(p => p.path === player.path) : []
    return
  }
  const ids = split.value ? pair.value : [active.value]
  panes.value = ids.map(id => routes.get(id) ?? route)
}, { immediate: true })

function forget(id: string) {
  tabs.value = tabs.value.filter(tab => tab !== id)
  routes.delete(id)
  if (pair.value.includes(id)) pair.value = []
}
watch(books, current => {
  if (library.loaded) for (const id of tabs.value) if (!current.has(id)) forget(id)
})

async function close(id: string) {
  if (id === active.value) {
    const next = neighbour(split.value ? pair.value : tabs.value, id)
    if (next) await open(next)
    else await router.push('/library')
    if (active.value === id) return
  }
  if (session.value && session.value.path === routes.get(id)?.path) session.value.stop()
  forget(id)
}

async function compare() {
  if (split.value) { pair.value = []; return }
  const id = active.value
  const other = previous !== id && tabs.value.includes(previous) ? previous : neighbour(tabs.value, id)
  if (!other) return
  // A file from a multi-file OS open may never have visited the router.
  // Run its normal guards and lazy loaders before mounting a second reader.
  if (!routes.has(other)) {
    await open(other)
    if (active.value !== other) return
    await open(id)
    if (active.value !== id) return
  }
  pair.value = tabs.value.filter(tab => tab === id || tab === other)
}

function activate(route: RouteLocationNormalizedLoaded) {
  if (split.value && route.path !== router.currentRoute.value.path) void router.replace(route.fullPath)
}

function shortcut(e: KeyboardEvent) {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.defaultPrevented || !active.value) return
  if (document.documentElement.classList.contains('lr-stealth')) return
  if (e.key === 'Tab') {
    const next = neighbour(tabs.value, active.value, e.shiftKey ? -1 : 1)
    if (next) void open(next)
  } else if (e.key.toLowerCase() === 'w' && !e.shiftKey) void close(active.value)
  else return
  e.preventDefault()
  e.stopPropagation()
}
onMounted(() => {
  observer = new ResizeObserver(([entry]) => { width.value = entry.contentRect.width })
  observer.observe(workspace.value!)
  window.addEventListener('keydown', shortcut, true)
})
onBeforeUnmount(() => {
  observer?.disconnect()
  window.removeEventListener('keydown', shortcut, true)
})
</script>

<template>
  <div ref="workspace" class="workspace" :class="{ reading: active, comparing: split }">
    <nav v-if="tabs.length && (active || ['/library', '/papers'].includes(router.currentRoute.value.path))"
      class="reader-tabs" :aria-label="t('tabs.open')">
      <div ref="list" class="tab-list">
        <div v-for="id in tabs" :key="id" class="reader-tab" :class="{ current: active === id }">
          <button class="tab-name" :title="books.get(id)?.title" :aria-current="active === id ? 'page' : undefined"
            @click="open(id)" @auxclick.middle.prevent="close(id)">{{ books.get(id)?.title || t('common.loading') }}</button>
          <button class="tab-close" :aria-label="t('tabs.close', { name: books.get(id)?.title ?? '' })" @click="close(id)">
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>
          </button>
        </div>
      </div>
      <button v-if="active" class="tab-add" :title="t('tabs.add')" :aria-label="t('tabs.add')" @click="router.push('/library')">
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2v12M2 8h12"/></svg>
      </button>
      <button v-if="active && canSplit" class="tab-compare" :aria-pressed="split" :title="t('tabs.hint')" @click="compare">
        <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.5" y="2" width="13" height="12" rx="2"/><path d="M8 2v12"/></svg>
        {{ t(split ? 'tabs.single' : 'tabs.compare') }}
      </button>
    </nav>
    <div v-if="panes.length" class="panes" :class="{ background: !active }" :inert="!active">
      <div v-for="(route, index) in panes" :key="route.fullPath" class="document-pane"
        :class="{ focused: split && active === route.params.id }"
        :style="split && !index ? { flex: '0 0 ' + left + 'px' } : undefined"
        @pointerdown.capture="activate(route)" @focusin.capture="activate(route)">
        <ReaderPane :route="route" :width="split ? (index ? width - left : left) : 0" />
      </div>
      <ColumnResizer v-if="split" v-model="left" class="divider" :style="{ left: left + 'px' }" :min="360"
        :max="width - 360" :initial="Math.round(width / 2)" :label="t('tabs.resize')" @keydown.stop />
    </div>
    <router-view v-if="!active" :key="router.currentRoute.value.fullPath" />
  </div>
</template>

<style scoped>
.workspace:not(.reading) { display: contents; }
.workspace.reading { height: 100%; display: flex; flex-direction: column; }
.reader-tabs, .tab-list, .reader-tab, .reader-tabs button { display: flex; align-items: center; }
.reader-tabs { height: calc(var(--space-10) + var(--space-1)); flex: none; background: var(--card); gap: var(--space-2); padding: 0 var(--space-2); border-bottom: 1px solid var(--border); }
.tab-list { overflow-x: auto; scrollbar-width: none; gap: var(--space-1); }
.reader-tab { height: var(--space-10); flex: none; min-width: 10rem; max-width: 16rem; padding: var(--space-1) 0; border-bottom: 2px solid transparent; }
.reader-tabs button { flex: none; justify-content: center; border: 0; background: transparent; color: var(--text-2); cursor: pointer; font: inherit; font-size: var(--fs-small); border-radius: var(--radius-sm); padding: var(--space-2); gap: var(--space-1); }
.reader-tabs .tab-name { display: block; text-align: left; flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; padding-left: var(--space-3); }
.reader-tabs svg { width: var(--space-4); height: var(--space-4); fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; }
.reader-tabs button:hover { background: var(--border); color: var(--text); }
.reader-tab.current { border-color: var(--brand); }
.reader-tab.current .tab-name { color: var(--brand); font-weight: var(--fw-medium); }
.reader-tabs .tab-compare[aria-pressed=true] { color: var(--brand); background: var(--brand-light); }
.tab-compare { margin-left: auto; }
.panes { display: flex; flex: 1; min-height: 0; position: relative; }
.document-pane { flex: 1; min-width: 0; height: 100%; container-type: inline-size; }
.comparing .document-pane { overflow: hidden; }
.comparing .document-pane + .document-pane { border-left: 1px solid var(--border); }

.panes .divider { z-index: 50; transform: translateX(-50%); right: auto; }
.background { position: fixed; inset: 0; visibility: hidden; pointer-events: none; }
:root.lr-stealth .reader-tabs, .workspace:has(.is-fullscreen) .reader-tabs,
:root.lr-stealth .divider, .workspace:has(.is-fullscreen) .divider,
:root.lr-stealth .comparing .document-pane:not(.focused), .workspace:has(.is-fullscreen) .document-pane:not(:has(.is-fullscreen)) { display: none; }
:root.lr-stealth .document-pane.focused, .document-pane:has(.is-fullscreen) { flex: 1 !important; border: 0; }
</style>
