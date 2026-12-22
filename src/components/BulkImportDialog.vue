<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { errorText } from '../services/errorText'
import { t } from '../i18n'
import { useSettings } from '../stores/settings'
import { scanBulkFiles, ZIP_BOOK_LIMIT_MB } from '../services/bulkImport'
import { webdavBooks, type DavItem } from '../services/webdavBooks'
import { detectFormat } from '../services/format'
import type { FolderScan } from '../services/folderSource'
import AppModal from './AppModal.vue'
import ImportSourceIcon from './ImportSourceIcon.vue'

const props = defineProps<{ folderSupported: boolean }>()
const emit = defineEmits<{ close: []; scan: [scan: FolderScan]; folder: []; settings: [] }>()
const settings = useSettings()
const connected = computed(() => !!settings.webdavUrl.trim() && (!settings.webdavUser || !!settings.webdavPass))
const input = ref<HTMLInputElement>()
const busy = ref(false)
const error = ref('')
const controller = new AbortController()
const signal = controller.signal
onBeforeUnmount(() => controller.abort())

let dav: ReturnType<typeof webdavBooks> | undefined
const directory = ref<string[] | null>(null)
const items = ref<DavItem[]>([])
const selected = ref<string[]>([])
const all = computed(() => items.value.length > 0 && selected.value.length === items.value.length)
const sources = computed(() => [
  { icon: 'files' as const, title: t('bulk.files'), hint: t('bulk.zipHint', { mb: ZIP_BOOK_LIMIT_MB }), open: () => input.value?.click() },
  { icon: 'folder' as const, title: t('bulk.folder'), hint: t('library.addFolderDesc'), open: () => emit('folder') },
  { icon: 'cloud' as const, title: t(connected.value ? 'bulk.browse' : 'bulk.setup'), hint: t('bulk.davHint'), open: () => connected.value ? browse([]) : emit('settings') },
].filter(source => source.icon !== 'folder' || props.folderSupported))

async function run(task: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await task()
  } catch (e) {
    if (!signal.aborted) error.value = errorText(e, t('common.unknownError'))
  } finally {
    busy.value = false
  }
}

function pick() {
  const files = Array.from(input.value?.files ?? [])
  if (input.value) input.value.value = ''
  if (!files.length) return
  void run(async () => {
    const scan = await scanBulkFiles(files, signal)
    if (!signal.aborted) emit('scan', scan)
  })
}

function browse(path: string[]) {
  void run(async () => {
    dav ??= webdavBooks(settings.webdavUrl, { username: settings.webdavUser, password: settings.webdavPass })
    const entries = await dav.list(path, signal)
    items.value = entries.filter(entry => entry.folder || detectFormat(entry.name))
    directory.value = path
    selected.value = []
  })
}

function back() {
  if (directory.value?.length) return browse(directory.value.slice(0, -1))
  directory.value = null
  error.value = ''
}

function preview() {
  void run(async () => {
    const names = new Set(selected.value)
    const scan = await dav!.scan(directory.value!, items.value.filter(i => names.has(i.name)), signal)
    if (!signal.aborted) emit('scan', scan)
  })
}
</script>

<template>
  <AppModal :title="t('bulk.title')" @close="emit('close')">
    <div class="bulk">
      <p v-if="busy" role="status">{{ t('folder.scanning') }}</p>
      <template v-else-if="directory">
        <div class="location">
          <button type="button" class="btn" @click="back">{{ t('common.back') }}</button>
          <strong dir="auto">WebDAV / {{ directory.join(' / ') }}</strong>
        </div>
        <p>{{ t('bulk.chooseHint') }}</p>
        <label v-if="items.length" class="item">
          <input type="checkbox" :checked="all" @change="selected = all ? [] : items.map(i => i.name)">
          {{ t('library.selectAll') }}
        </label>
        <p v-else>{{ t('bulk.empty') }}</p>
        <div class="listing">
          <div v-for="item in items" :key="item.name" class="item">
            <input :id="'dav-' + encodeURIComponent(item.name)" v-model="selected" type="checkbox" :value="item.name" :aria-label="item.name">
            <button v-if="item.folder" class="folder" @click="browse([...directory, item.name])">{{ item.name }} <span aria-hidden="true">›</span></button>
            <label v-else :for="'dav-' + encodeURIComponent(item.name)">{{ item.name }}</label>
          </div>
        </div>
      </template>
      <template v-else>
        <input ref="input" type="file" multiple hidden @change="pick">
        <p class="guide">{{ t('bulk.guide') }}</p>
        <button v-for="source in sources" :key="source.icon" type="button" class="source"
          :aria-label="source.title" :aria-describedby="'bulk-hint-' + source.icon" @click="source.open()">
          <span class="source-icon" :class="{ primary: source.icon === 'files' }">
            <ImportSourceIcon :name="source.icon" />
          </span>
          <span class="source-text">
            <span class="source-title">{{ source.title }}</span>
            <span :id="'bulk-hint-' + source.icon" class="note">{{ source.hint }}</span>
          </span>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
        </button>
      </template>
      <p v-if="error" role="alert">{{ error }}</p>
    </div>
    <template #footer>
      <div class="actions">
        <button class="btn" @click="emit('close')">{{ t('common.cancel') }}</button>
        <button v-if="directory" class="btn btn-primary" :disabled="!selected.length || busy" @click="preview">{{ t('bulk.preview', { n: selected.length }) }}</button>
      </div>
    </template>
  </AppModal>
</template>

<style scoped>
.bulk { padding: 18px 20px; line-height: 1.6; overflow-wrap: anywhere; font-size: var(--fs-body); }
p { margin: 0; }
.actions { display: flex; flex-wrap: wrap; gap: 10px; justify-content: flex-end; }
.btn { min-height: 44px; }
.guide { color: var(--text-2); margin-bottom: 6px; }
.source {
  display: grid;
  grid-template-columns: 38px minmax(0, 1fr) 16px;
  gap: 12px;
  align-items: center;
  width: 100%;
  padding: 14px 0;
  background: none;
  border: 0;
  color: var(--text);
  text-align: start;
}
.source + .source { border-top: 1px solid var(--border); }
.source-icon { display: grid; place-items: center; height: 38px; border-radius: var(--radius-icon); color: var(--text-2); background: var(--surface-2); }
.source-icon.primary { color: var(--brand); background: var(--brand-soft); }
.source > svg { color: var(--text-3); }
.source-text { display: grid; gap: 3px; line-height: 1.5; }
.source-title { font-size: var(--fs-md); font-weight: var(--fw-medium); }
.note { font-size: var(--fs-small); color: var(--text-2); }
.source:is(:hover, :focus-visible, :active) :is(.source-title, .source-icon, svg) { color: var(--brand); }
.source:focus-visible { outline-offset: 4px; }
[role=alert] { color: var(--danger); margin-top: 10px; }
.location, .item { display: flex; align-items: center; gap: 12px; min-height: 44px; }
.location { margin-bottom: 10px; }
.location button { flex: none; }
.listing { max-height: 38dvh; overflow: auto; }
.item { border-bottom: 1px solid var(--border); }
.item input { width: 20px; height: 20px; flex: none; accent-color: var(--brand); cursor: pointer; }
.item label, .folder { flex: 1; padding: 10px 0; cursor: pointer; }
.folder { background: none; color: var(--brand); border: none; text-align: left; font: inherit; overflow-wrap: anywhere; }
.folder span { float: right; }
</style>
