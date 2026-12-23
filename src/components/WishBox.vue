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
const text = ref('')
const files = ref<File[]>(props.shared || [])
const busy = ref(false)
const error = ref('')
const invitation = ref('')
const waiting = ref('')
const picker = ref<HTMLInputElement>()
let timer: ReturnType<typeof setInterval> | undefined
let disposed = false
watch(
  () => accountState.token,
  () => emit('close'),
)
onUnmounted(() => {
  disposed = true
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
onMounted(() => run(() => refresh()))
function reset() {
  clearInterval(timer)
  waiting.value = invitation.value = text.value = ''
  files.value = []
  item.value = undefined
}
async function open(id: string) {
  const result = await getWish(id)
  const parent = result.state === 'draft' && result.parent ? await getWish(result.parent) : undefined
  reset()
  item.value = result
  if (result.state === 'draft') {
    text.value = result.messages[0]!.text
    if (parent) {
      result.messages.unshift(...parent.messages.map((m) => ({ ...m, files: [] })))
    }
  }
}
async function checkDraft() {
  if (!waiting.value) return
  const current = await getWish(waiting.value)
  if (current.state !== 'waiting') await open(current.id)
}
async function invite() {
  const parent = item.value?.id
  const grant = await inviteAgent(parent)
  if (disposed) return
  reset()
  waiting.value = grant.id
  invitation.value = t('wish.prompt', { url: wishUrl() + '/draft', secret: grant.secret })
  if (parent) invitation.value += ' ' + t('wish.context', { url: wishUrl() + '/draft' })
  timer = setInterval(() => {
    if (Date.now() >= grant.expires) {
      reset()
      void run(() => refresh())
    } else if (!document.hidden) void run(checkDraft)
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
  reset()
  await refresh()
}
async function send() {
  const sent = await sendWish(text.value, files.value, item.value)
  reset()
  toast(t('feedback.sent'), 'success')
  await open(sent.id)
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
const date = (ms: number) => new Date(ms).toLocaleString()
</script>

<template>
  <AppModal :title="t('wish.title')" :description="t('wish.desc')" @close="!busy && emit('close')">
    <div class="box" :aria-busy="busy">
      <div v-if="item" class="bar">
        <button
          class="btn btn-sm"
          :disabled="busy"
          @click="
            run(async () => {
              reset()
              await refresh()
            })
          "
        >
          ‹ {{ t('wish.mine') }}
        </button>
        <strong>{{ t('wish.' + item.state) }}</strong>
        <button
          v-if="item.state !== 'draft'"
          class="file"
          :disabled="busy || !!text || !!files.length"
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
            ↓ {{ f.name }} · {{ Math.ceil(f.size / 1024) }} KB
          </button>
        </article>
        <p v-if="item?.state === 'draft'">{{ t('wish.review') }}</p>
        <form v-if="item?.state !== 'waiting'" @submit.prevent="run(send)">
          <textarea
            v-model="text"
            class="input"
            :disabled="busy"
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
              :disabled="busy"
              @click="files.splice(i, 1)"
            >
              {{ f.name }} ×
            </button>
            <small>{{ t('wish.limit') }}</small>
          </template>
          <button
            v-if="item && item.state !== 'draft'"
            type="button"
            class="file"
            :disabled="busy || !!text || !!files.length"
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
            <button v-else type="button" class="btn btn-sm" :disabled="busy" @click="picker?.click()">
              ＋ {{ t('wish.attach') }}
            </button>
            <button
              v-if="!item"
              type="button"
              class="btn btn-sm"
              :disabled="busy || !!text || !!files.length"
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
        <section v-if="!item">
          <div class="bar">
            <h3>{{ t('wish.mine') }}</h3>
            <button class="file" :disabled="busy" @click="run(() => refresh())">{{ t('wish.refresh') }}</button>
          </div>
          <p v-if="!items.length && !busy && !error">{{ t('wish.empty') }}</p>
          <button
            v-for="w in items"
            :key="w.id"
            class="row"
            :disabled="busy || !!text || !!files.length"
            @click="run(() => open(w.id))"
          >
            <span
              >{{ w.title || t('wish.waiting') }}<small>{{ date(w.updated) }}</small></span
            >
            <strong>{{ t('wish.' + w.state) }}</strong>
          </button>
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
.box,
form,
section,
article {
  display: grid;
  gap: 12px;
  min-width: 0;
  grid-template-columns: minmax(0, 1fr);
}
.box {
  padding: 18px;
  gap: 20px;
  font-size: var(--fs-body);
  line-height: 1.6;
  overflow-wrap: anywhere;
}
textarea.input {
  width: 100%;
  min-height: 112px;
  resize: vertical;
  padding: 12px;
  font: inherit;
  box-sizing: border-box;
}
.bar,
.row {
  display: flex;
  align-items: center;
  gap: 8px;
  justify-content: space-between;
  flex-wrap: wrap;
}
.bar .btn-primary {
  margin-left: auto;
}
.row,
.file {
  text-align: left;
  font: inherit;
  border: 0;
  background: none;
  cursor: pointer;
  padding: 6px 0;
  color: var(--text);
}
.row {
  border-top: 1px solid var(--border);
  padding: 12px 0;
  flex-wrap: nowrap;
}
.row span {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
small,
p {
  color: var(--text-3);
  font-size: var(--fs-caption);
  display: block;
  margin: 0;
}
h3 {
  font-size: var(--fs-md);
  margin: 0;
}
strong,
.file {
  color: var(--brand);
  font-size: var(--fs-small);
  flex: none;
}
article {
  background: var(--surface-2);
  padding: 12px;
  border-radius: var(--radius);
  gap: 6px;
}
article.author {
  border-left: 3px solid var(--brand);
}
.body {
  white-space: pre-wrap;
}
button:disabled {
  opacity: 0.55;
  cursor: default;
}
[role='alert'] {
  color: var(--danger, #ba4235);
}
</style>
