<script lang="ts">
// 切走再回来时仍可追问。和阅读页一样，只在本次运行中保留对话。
const agentId = Symbol('app-agent')
type Scope = 'help' | 'library' | 'all'
const scope = ref<Scope>()
let service = ''
const evidence = reactive(new Map<number, Evidence[]>())
</script>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { chatStream } from '../../services/ai'
import { useSettings } from '../../stores/settings'
import { readerPath } from '../services/readerRoute'
import { agentStream } from '../services/readingAgent'
import type { Evidence, Tool } from '../services/readingTools'
import AiChatPanel from '../components/AiChatPanel.vue'
import { useReaderChat } from '../../composables/useReaderChat'
import { readingMinutes } from '../composables/useReadingTimer'
import { t } from '../../i18n'
import { manualExcerpts } from '../services/manualExcerpts'
import { useAndroidMainBack } from '../composables/useAndroidMainBack'

useAndroidMainBack()
const manual = import.meta.glob<string>('../../../docs/manual/0[2-5]-*.md', {
  query: '?raw', import: 'default', eager: true,
})
const platform = __APP_PLATFORM__ === 'ios' ? 'iOS' : 'Android'
const settings = useSettings()
const includePrivate = ref(false)
const step = ref<Tool | 'plan' | 'answer'>('plan')
const respond: typeof chatStream = (messages, signal, opts) => {
  if (!scope.value || scope.value === 'help') return chatStream(messages, signal, opts)
  const id = chat.turns.value.at(-1)!.id
  step.value = 'plan'
  const state = chat.state.value
  const stream = agentStream({
    privateBooks: scope.value === 'all',
    local: state.kind === 'ready' && !state.online,
    onStep: tool => { step.value = tool },
    onEvidence: rows => { if (!signal?.aborted) evidence.set(id, rows) },
  })
  return stream(messages, signal, opts)
}
const chat = useReaderChat(agentId, helpPrompt, respond)
const agent = computed(() => scope.value === 'library' || scope.value === 'all')
function resetAccess() {
  chat.clear()
  evidence.clear()
  includePrivate.value = false
  scope.value = undefined
}
// A decision belongs to this service in this app session. Never replay personal
// answers to a different endpoint, including a temporary online fallback.
watch(() => {
  const state = chat.state.value
  return JSON.stringify([state.kind === 'ready' ? state.service : state.kind,
    settings.aiOffline, settings.aiBaseUrl, settings.aiModel, settings.aiLocalModel])
}, next => {
  if (next !== service) resetAccess()
  service = next
}, { immediate: true, flush: 'sync' })
watch(() => chat.turns.value.map(turn => turn.id), ids => {
  for (const id of evidence.keys()) if (!ids.includes(id)) evidence.delete(id)
}, { immediate: true })
const question = computed(() => chat.turns.value.slice(-2).find(turn => turn.role === 'user')?.content ?? '')
const sections = computed(() => manualExcerpts(manual, question.value))

function helpPrompt(): string {
  return [
    `你在轻阅 LightRead ${platform} 版。用用户提问的语言回答。询问软件用法时给出简短手机操作步骤。`,
    `当前导航：${['nav.library', 'nav.ai', 'nav.catalogs', 'nav.stats', 'nav.settings'].map(key => t(key)).join('、')}。`,
    `${t('nav.library')}顶部切换「${t('library.books')}」和「${t('nav.papers')}」，右上角＋可导入本地文件。AI 页右上角可打开使用手册。`,
    agent.value ? '' : '当前只允许问用法，不能看到个人藏书、阅读记录或设置。需要查阅时请用户切换到阅读助手。',
    '以当前导航和手册为准，不要套用桌面功能或编造入口。信息不足时说明不确定或请用户补充。',
    platform === 'iOS' ? 'iOS 不提供离线 AI、离线语音、音量键翻页、CBR 或应用内更新。' : '',
    ...sections.value.map(section => section.text),
  ].filter(Boolean).join('\n')
}
// Present the actual records used, independent of the model's generated citations.
function evidenceLines(row: Evidence): string[] {
  const data = JSON.parse(row.content)
  if (data.error) return [t('agent.unavailable')]
  if (row.tool === 'reading') return [
    t('agent.duration', { min: readingMinutes(data.seconds), days: data.activeDays }),
    ...data.books.items.map((b: any) => b.title + ' · ' + t('agent.minutes', { n: readingMinutes(b.seconds) })),
  ]
  if (row.tool === 'text' && !data.passages.length) return [t('agent.noText')]
  if (row.tool === 'text') return data.passages.map((p: any) => t('agent.' + p.unit, { n: p.number }) + ' · ' + p.text)
  if (row.tool === 'lists') return data.groups.map((group: any) => [group.name, ...group.books.map((b: any) => b.title)].join(' · '))
  if (row.tool === 'preferences') return [t('agent.prefsSummary', { size: data.fontSize, height: data.lineHeight, goal: data.goalMinutes })]
  if (!data.items.length) return [t('agent.empty')]
  return data.items.map((item: any) => [item.title, item.author, item.day, item.quote, item.note,
    item.progressPercent != null ? item.progressPercent + '%' : ''].filter(Boolean).join(' · '))
}
</script>

<template>
  <div class="ai-help">
    <AiChatPanel :chat="chat" help :agent="agent" :choosing="!scope">
      <template #access>
        <div class="access">
          <span class="access-mark" aria-hidden="true"><svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM18.5 16l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z"/></svg></span>
          <h2>{{ t('agent.welcome') }}</h2>
          <p>{{ t('agent.access') }}</p>
          <p>{{ t(chat.state.value.kind === 'ready' && !chat.state.value.online ? 'agent.local' : 'agent.online') }}</p>
          <label><input v-model="includePrivate" type="checkbox" />{{ t('agent.private') }}</label>
          <button class="btn btn-primary" @click="scope = includePrivate ? 'all' : 'library'">{{ t('agent.allow') }}</button>
          <button class="btn" @click="scope = 'help'">{{ t('agent.help') }}</button>
        </div>
      </template>
      <template #scope>
        <button class="scope" @click="resetAccess">
          {{ t('agent.' + scope) }} · {{ t('agent.reset') }}
        </button>
      </template>
      <template #evidence="{ turn }">
        <p v-if="agent && turn.status === 'streaming' && !turn.content" role="status">{{ t('agent.' + step) }}</p>
        <details v-if="evidence.has(turn.id) && turn.status !== 'streaming'" class="sources">
          <summary>{{ t('agent.evidence') }} · {{ evidence.get(turn.id)?.length }}</summary>
          <article v-for="(row, index) in evidence.get(turn.id)" :key="index">
            <strong>[{{ index + 1 }}] {{ t('agent.' + row.tool) }}</strong>
            <router-link v-if="row.book" :to="readerPath(row.book)">{{ row.book.title }} ↗</router-link>
            <p v-for="(line, i) in evidenceLines(row)" :key="i">{{ line }}</p>
          </article>
        </details>
      </template>
      <template #reference>
        <router-link v-if="sections.length && !evidence.has(chat.turns.value.at(-1)?.id ?? -1)" class="reference" :to="sections[0].to">
          {{ t('manual.title') }} · {{ sections[0].title }}
        </router-link>
      </template>
    </AiChatPanel>
  </div>
</template>

<style scoped>
.ai-help {
  display: flex;
  flex-direction: column;
  height: 100%;
  max-width: 760px;
  margin: auto;
  padding: var(--page-top) var(--page-x) 12px;
}
.access {
  display: flex;
  flex-direction: column;
  gap: 14px;
  width: 100%;
  max-width: 520px;
  max-height: 100%;
  margin: var(--space-5) auto auto;
  padding: var(--space-5);
  border-radius: var(--radius-lg);
  background: var(--card);
  overflow-y: auto;
  line-height: 1.65;
}
.access-mark {
  display: grid;
  place-items: center;
  flex: none;
  width: 52px;
  height: 52px;
  border-radius: var(--radius-lg);
  background: var(--surface-2);
}
.access h2 { font-size: var(--fs-title); }
.access p, .access label { color: var(--text-2); font-size: 15px; }
.access label { display: flex; align-items: center; gap: 10px; min-height: 44px; }
.access input { width: 24px; height: 24px; flex-shrink: 0; accent-color: var(--brand); }
.access button { flex: none; min-height: 46px; }
.scope {
  flex: none; align-self: flex-start; min-height: 44px;
  color: var(--brand); background: none; border: 0; font-size: 13px;
}
.sources { margin-top: 8px; font-size: 14px; line-height: 1.6; overflow-wrap: anywhere; }
.sources summary { cursor: pointer; padding: 11px 0; color: var(--brand); }
.sources article { padding: 12px 0; border-top: 1px solid var(--border); }
.sources article a { display: block; padding: 10px 0; color: var(--brand); }
.sources article p { margin-top: 8px; }
.reference {
  display: flex;
  align-items: center;
  min-height: 44px;
  color: var(--brand);
  font-size: 14px;
}
@media (min-width: 721px) {
  .ai-help { padding-bottom: calc(16px + var(--lr-safe-bottom)); }
}
</style>
