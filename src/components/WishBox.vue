<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue'
import AppModal from './AppModal.vue'
import { t } from '../i18n'
import { copyText } from '../services/shareOut'
import { toast } from '../services/toast'
import { accountState } from '../services/account'
import {
  discard,
  downloadWish,
  getWish,
  inviteAgent,
  sendWish,
  wishes,
  wishUrl,
  type Wish,
  type WishSummary,
} from '../services/wishes'

const props = defineProps<{ shared?: File[] }>()
const emit = defineEmits<{ close: [] }>()
const items = ref<WishSummary[]>([])
const more = ref(false)
const item = ref<Wish>()
const saved = drafts.get('')
const text = ref(saved?.text ?? '')
const files = ref<File[]>(props.shared?.length ? props.shared : saved?.files ?? [])
const busy = ref(false)
const sending = ref(false)
const loaded = ref(false)
const error = ref('')
const invitation = ref('')
const waiting = ref('')
const picker = ref<HTMLInputElement>()
let timer: ReturnType<typeof setInterval> | undefined
let disposed = false
watch(
  () => accountState.token,
  () => {
    clear()
    drafts.clear()
    emit('close')
  },
)
onUnmounted(() => {
  disposed = true
  stash()
  clearInterval(timer)
})

async function run(fn: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await fn()
  } catch (e) {
    error.value = e instanceof Error ? e.message : t('feedback.errServer')
  } finally {
    busy.value = false
  }
}
async function refresh(append = false) {
  const result = await wishes(append ? items.value.length : 0)
  items.value = append ? [...items.value, ...result.items] : result.items
  more.value = result.more
}
onMounted(() => run(() => refresh()).finally(() => { loaded.value = true }))
function clear() {
  text.value = ''
  files.value = []
}
/** 没发出去的文字和附件按会话留着, 切换会话或关掉窗口都能接着写 */
function stash() {
  const id = item.value?.id ?? ''
  if (text.value.trim() || files.value.length) drafts.set(id, { text: text.value, files: files.value })
  else drafts.delete(id)
}
function show(next?: Wish) {
  if (!waiting.value) stash()
  clearInterval(timer)
  waiting.value = invitation.value = ''
  item.value = next
  const draft = drafts.get(next?.id ?? '')
  text.value = draft?.text ?? (next?.state === 'draft' ? next.messages[0]!.text : '')
  files.value = draft?.files ?? []
}
async function open(id: string) {
  const result = await getWish(id)
  const parent = result.state === 'draft' && result.parent ? await getWish(result.parent) : undefined
  show(result)
  if (parent) result.messages.unshift(...parent.messages.map((m) => ({ ...m, files: [] })))
}
async function checkDraft() {
  const id = waiting.value
  if (!id) return
  const current = await getWish(id)
  if (waiting.value === id && current.state !== 'waiting') await open(id)
}
async function invite() {
  const parent = item.value?.id
  const grant = await inviteAgent(parent)
  if (disposed) return
  show()
  waiting.value = grant.id
  invitation.value = t('wish.prompt', { url: wishUrl() + '/draft', secret: grant.secret })
  if (parent) invitation.value += ' ' + t('wish.context', { url: wishUrl() + '/draft' })
  timer = setInterval(() => {
    if (Date.now() >= grant.expires) {
      show()
      void run(() => refresh())
    } else if (!document.hidden) void checkDraft().catch(() => {}) // 下一轮再试
  }, 8000)
  await copy()
}
async function copy() {
  try {
    await copyText(invitation.value)
    toast(t('wish.copied'), 'success')
  } catch {
    error.value = t('wish.manual')
  }
}
async function cancelDraft() {
  await discard(waiting.value || item.value!.id)
  if (!waiting.value) clear()
  show()
  await refresh()
}
async function send() {
  sending.value = true
  try {
    const sent = await sendWish(text.value, files.value, item.value)
    clear()
    show()
    toast(t('feedback.sent'), 'success')
    await open(sent.id)
  } finally {
    sending.value = false
  }
}
function add(list: FileList | null) {
  const all = [...files.value, ...Array.from(list || [])]
  if (
    all.length > 3 ||
    all.reduce((n, f) => n + f.size, 0) > 8388608 ||
    all.some((f) => !/\.(png|jpe?g|webp|zip)$/i.test(f.name))
  ) {
    error.value = t('wish.limit')
  } else {
    error.value = ''
    files.value = all
  }
  if (picker.value) picker.value.value = ''
}
const date = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
</script>

<script lang="ts">
/** 只在内存里保留, 换账号时清空 */
const drafts = new Map<string, { text: string; files: File[] }>()
</script>

<template>
  <AppModal :title="t('wish.title')" :description="t('wish.desc')" @close="!sending && emit('close')">
    <div class="box" :aria-busy="busy">
      <div v-if="item" class="bar">
        <button
          class="btn btn-sm"
          :disabled="busy"
          @click="
            run(async () => {
              show()
              await refresh()
            })
          "
        >
          <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="m12 5-5 5 5 5" /></svg>
          {{ t('wish.mine') }}
        </button>
        <span class="state" :class="item.state">{{ t('wish.' + item.state) }}</span>
        <button
          v-if="item.state !== 'draft'"
          class="link"
          :disabled="busy"
          @click="run(() => open(item!.id))"
        >
          {{ t('wish.refresh') }}
        </button>
      </div>
      <section v-if="waiting">
        <h3>{{ t('wish.waiting') }}</h3>
        <p>{{ t('wish.grant') }}</p>
        <textarea
          class="input"
          readonly
          :value="invitation"
          :aria-label="t('wish.agent')"
          @focus="($event.target as HTMLTextAreaElement).select()"
        />
        <div class="bar">
          <button class="btn btn-sm" :disabled="busy" @click="run(cancelDraft)">{{ t('wish.cancel') }}</button>
          <button class="btn btn-sm" :disabled="busy" @click="run(checkDraft)">{{ t('wish.refresh') }}</button>
          <button class="btn btn-primary btn-sm" @click="copy">{{ t('wish.copy') }}</button>
        </div>
      </section>
      <template v-else>
        <article v-for="m in item?.messages" :key="m.at" :class="{ author: m.author === 'admin' }">
          <small>{{ t(m.author === 'agent' ? 'wish.byAgent' : 'wish.' + m.author) }} · {{ date(m.at) }}</small>
          <div class="body">{{ m.text }}</div>
          <button
            v-for="f in m.files"
            :key="f.id"
            class="file"
            :disabled="busy"
            @click="run(() => downloadWish(item!.id, f))"
          >
            <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="M10 3v10m-4-4 4 4 4-4M4 17h12" /></svg>
            <span>{{ f.name }}</span><small>{{ Math.ceil(f.size / 1024) }} KB</small>
          </button>
        </article>
        <p v-if="item?.state === 'draft'">{{ t('wish.review') }}</p>
        <form v-if="item?.state !== 'waiting'" @submit.prevent="run(send)">
          <textarea
            v-model="text"
            class="input"
            :disabled="sending"
            required
            maxlength="4000"
            :placeholder="t(item ? 'wish.replyHint' : 'wish.hint')"
            :aria-label="t('feedback.text')"
            @paste="item?.state !== 'draft' && $event.clipboardData?.files.length && add($event.clipboardData.files)"
          />
          <template v-if="item?.state !== 'draft'">
            <input
              ref="picker"
              hidden
              type="file"
              multiple
              accept=".png,.jpeg,.jpg,.webp,.zip"
              @change="add(picker!.files)"
            />
            <button
              v-for="(f, i) in files"
              :key="i"
              type="button"
              class="file"
              :disabled="sending"
              :aria-label="t('common.delete') + ' ' + f.name"
              @click="files.splice(i, 1)"
            >
              <span>{{ f.name }}</span>
              <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15" /></svg>
            </button>
            <small>{{ t('wish.limit') }}</small>
          </template>
          <button
            v-if="item && item.state !== 'draft'"
            type="button"
            class="link"
            :disabled="busy"
            @click="run(invite)"
          >
            {{ t('wish.follow') }}
          </button>
          <div class="bar">
            <button
              v-if="item?.state === 'draft'"
              type="button"
              class="btn btn-sm"
              :disabled="busy"
              @click="run(cancelDraft)"
            >
              {{ t('wish.discard') }}
            </button>
            <button v-else type="button" class="btn btn-sm" :disabled="sending" @click="picker?.click()">
              <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="M4 10h12M10 4v12" /></svg>
              {{ t('wish.attach') }}
            </button>
            <button
              v-if="!item"
              type="button"
              class="btn btn-sm"
              :disabled="busy"
              @click="run(invite)"
            >
              {{ t('wish.agent') }}
            </button>
            <button type="submit" class="btn btn-sm btn-primary" :disabled="busy || !text.trim()">
              {{ t(item?.state === 'draft' ? 'wish.confirm' : item ? 'wish.reply' : 'wish.send') }}
            </button>
          </div>
        </form>
        <button v-else class="btn" :disabled="busy" @click="run(cancelDraft)">{{ t('wish.cancel') }}</button>
        <section v-if="!item" class="mine">
          <div class="bar">
            <h3>{{ t('wish.mine') }}</h3>
            <button class="link" :disabled="busy" @click="run(() => refresh())">{{ t('wish.refresh') }}</button>
          </div>
          <p v-if="!items.length && !error">{{ t(loaded ? 'wish.empty' : 'common.loading') }}</p>
          <div v-if="items.length" class="rows">
            <button v-for="w in items" :key="w.id" class="row" :disabled="busy" @click="run(() => open(w.id))">
              <span class="name">{{ w.title || t('wish.waiting') }}<small>{{ date(w.updated) }}</small></span>
              <span class="state" :class="w.state">{{ t('wish.' + w.state) }}</span>
            </button>
          </div>
          <button v-if="more" class="btn" :disabled="busy" @click="run(() => refresh(true))">
            {{ t('wish.next') }}
          </button>
        </section>
      </template>
      <p v-if="error" role="alert">{{ error }}</p>
    </div>
  </AppModal>
</template>
<style scoped>
.box, form, section, article {
  display: grid;
  gap: var(--space-3);
  min-width: 0;
  grid-template-columns: minmax(0, 1fr);
}
.box {
  padding: var(--space-4) var(--space-5) var(--space-5);
  gap: var(--space-5);
  font-size: var(--fs-body);
  line-height: 1.6;
  overflow-wrap: anywhere;
}
textarea.input {
  width: 100%;
  min-height: 112px;
  resize: vertical;
  padding: var(--space-3);
  font: inherit;
  box-sizing: border-box;
}
svg {
  flex: none;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.bar, .row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  justify-content: space-between;
}
.bar { flex-wrap: wrap; }
form .bar { justify-content: flex-start; }
.bar .btn-primary { margin-inline-start: auto; }
.row, .file, .link {
  text-align: start;
  font: inherit;
  border: 0;
  background: none;
  color: inherit;
  cursor: pointer;
}
.link {
  justify-self: start;
  min-height: 36px;
  padding: 0;
  color: var(--brand);
  font-size: var(--fs-small);
}
.file {
  display: flex;
  align-items: center;
  justify-self: start;
  gap: var(--space-2);
  max-width: 100%;
  min-height: 36px;
  padding: 0 var(--space-3);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--card);
  font-size: var(--fs-small);
}
.file span, .name {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.file small { flex: none; }
.file:hover:enabled { border-color: var(--brand); color: var(--brand); }
.mine { padding-top: var(--space-4); border-top: 1px solid var(--border); }
.rows { border: 1px solid var(--border); border-radius: var(--radius); overflow: hidden; }
.row { width: 100%; min-height: 60px; padding: var(--space-2) var(--space-3); }
.row + .row { border-top: 1px solid var(--border); }
.row:hover:enabled { background: var(--surface-2); }
.row:focus-visible, .file:focus-visible, .link:focus-visible { outline: 2px solid var(--brand); outline-offset: -2px; border-radius: var(--radius-sm); }
small, p {
  color: var(--text-3);
  font-size: var(--fs-caption);
  display: block;
  margin: 0;
}
h3 {
  font-size: var(--fs-body);
  font-weight: var(--fw-semibold);
  margin: 0;
}
.state {
  flex: none;
  padding: 2px var(--space-2);
  border-radius: var(--radius-pill);
  background: var(--surface-2);
  color: var(--text-2);
  font-size: var(--fs-caption);
  font-weight: var(--fw-medium);
}
.state.draft, .state.more { background: var(--warning-soft); color: var(--warning); }
.state.planned { background: var(--brand-light); color: var(--brand); }
.state.done { background: var(--success-soft); color: var(--success); }
article {
  background: var(--surface-2);
  border: 1px solid transparent;
  padding: var(--space-3);
  border-radius: var(--radius);
  gap: var(--space-2);
}
article.author { background: var(--card); border-color: var(--border-strong); }
.author > small { color: var(--brand); }
.body { white-space: pre-wrap; }
button:disabled { opacity: 0.55; cursor: default; }
[role='alert'] { color: var(--danger); font-size: var(--fs-small); }
@media (pointer: coarse) {
  .link, .file, .bar .btn { min-height: 44px; }
}
@media (max-width: 720px) {
  /* 16px 以下 iOS 聚焦时会放大页面 */
  textarea.input { font-size: var(--fs-subtitle); }
}
</style>
