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

defineProps<{ folderSupported: boolean }>()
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
        <p>{{ t('bulk.guide') }}</p>
        <button class="btn btn-primary source" @click="input?.click()">{{ t('bulk.files') }}</button>
        <p class="note">{{ t('bulk.zipHint', { mb: ZIP_BOOK_LIMIT_MB }) }}</p>
        <button v-if="folderSupported" class="btn source" @click="emit('folder')">{{ t('bulk.folder') }}</button>
        <button class="btn source" @click="connected ? browse([]) : emit('settings')">{{ t(connected ? 'bulk.browse' : 'bulk.setup') }}</button>
        <p class="note">{{ t('bulk.davHint') }}</p>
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
.source { margin-top: 14px; width: 100%; }
.note { color: var(--text-2); margin-top: 6px; font-size: var(--fs-small); }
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
