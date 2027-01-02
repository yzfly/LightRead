<script setup lang="ts">
/**
 * App 阅读页和使用帮助的 AI 对话 (对话状态在 composables/useReaderChat.ts, 与桌面共用)。
 * 回答铺满宽度、不套气泡, 提问是右侧的小气泡; 输入框固定在底部, 回答中发送键变成停止键;
 * 跟着回答滚动, 往上翻就停住, 用「回到最新」跳回。标题下写着由谁回答、联不联网。
 * 离线 AI 没准备好时给出对应的办法 (去下载 / 再试一次 / 临时用内置 AI), 问题先存着, 准备好了再发。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import ChatMarkdown from '../../components/ChatMarkdown.vue'
import PromptSource from '../../components/PromptSource.vue'
import AnswerSpeech from '../../components/AnswerSpeech.vue'
import AiFontPicker from '../../components/AiFontPicker.vue'
import AiPromptChips from '../../components/AiPromptChips.vue'
import type { AiPrompt } from '../../services/aiPrompts.ts'
import { copyChatText } from '../../components/ChatMarkdownBody.ts'
import { chooseAiService } from '../../services/ai.ts'
import { aiServiceLine } from '../../services/aiChatCore.ts'
import { chatPlainText } from '../../services/chatMarkdown.ts'
import { askConfirm } from '../../services/confirm.ts'
import { t } from '../../i18n/index.ts'
import { useSettings } from '../../stores/settings.ts'
import VoiceChatDialog from '../../components/VoiceChatDialog.vue'
import { voiceChatOffered } from '../../services/voiceChat.ts'
import type { ReaderChat } from '../../composables/useReaderChat.ts'

const props = defineProps<{ chat: ReaderChat; help?: boolean; agent?: boolean; choosing?: boolean; page?: () => string }>()
const emit = defineEmits<{ voice: [] }>()
const voiceOpen = ref(false)
const voiceOffered = computed(() => !props.agent && voiceChatOffered())

const router = useRouter()
const settings = useSettings()
const turns = computed(() => props.chat.turns.value)
const streaming = computed(() => props.chat.streaming.value)
const state = computed(() => props.chat.state.value)
const pending = computed(() => props.chat.pending.value)
const lastId = computed(() => turns.value[turns.value.length - 1]?.id)
/** 标题下的一行: 由谁回答、联不联网 */
const serviceLine = computed(() => aiServiceLine(state.value, t))

const placeholder = computed(() => t(props.agent ? 'agent.placeholder' : props.help ? 'ai.helpPlaceholder' : 'ai.composerPlaceholder'))
const suggestions = computed(() => props.agent
  ? ['agent.recent', 'agent.notesPrompt', 'agent.bookPrompt', 'ai.helpPapers']
  : props.help
  ? ['ai.helpPapers', 'ai.helpImport', 'ai.helpListen', 'ai.helpSync']
  : ['ai.suggestChapter', 'ai.suggestIdeas', 'ai.suggestBackground', 'ai.suggestAuthor'])

// ---- 滚动: 贴着底部时跟随回答, 往上翻就停 ----
const listEl = ref<HTMLElement>()
const following = ref(true)
const nearBottom = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight < 48

function onScroll() {
  if (listEl.value) following.value = nearBottom(listEl.value)
}
function scrollToEnd() {
  const el = listEl.value
  if (el) el.scrollTop = el.scrollHeight
}
function toLatest() {
  following.value = true
  scrollToEnd()
}
watch(
  () => {
    const last = turns.value[turns.value.length - 1]
    return `${turns.value.length}:${last?.content.length ?? 0}:${last?.role === 'assistant' ? last.status : ''}`
  },
  () => {
    // 到下一帧再看一次: 这期间读者可能已经往上翻了
    void nextTick(() => {
      if (following.value) scrollToEnd()
    })
  },
  { immediate: true },
)

// ---- 输入 ----
const draft = ref('')
const inputEl = ref<HTMLTextAreaElement>()

function autosize() {
  const el = inputEl.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${el.scrollHeight}px`
}

function ask(text: string) {
  if (streaming.value) return
  props.chat.ask(text)
  following.value = true
}

/** 点了存的提示词: 发出它的内容, 气泡里显示名字 */
function usePrompt(prompt: AiPrompt) {
  if (streaming.value) return
  props.chat.askSaved(prompt)
  following.value = true
}

function send() {
  if (!draft.value.trim() || streaming.value) return
  ask(draft.value)
  draft.value = ''
  void nextTick(autosize)
}

function onKeydown(e: KeyboardEvent) {
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return
  e.preventDefault()
  send()
}

function regenerate() {
  following.value = true
  props.chat.regenerate()
}

async function clear() {
  if (!(await askConfirm(t('ai.clearConfirm'), { title: t('ai.clear'), confirmLabel: t('ai.clear'), danger: true }))) return
  props.chat.clear()
  following.value = true
}

function continueAnswer() {
  following.value = true
  props.chat.continueAnswer()
}

// ---- 复制: 整条回答复制成纯文本 (不带 Markdown 记号); 长按选中一部分时多出「复制所选」 ----
const copy = (content: string) => copyChatText(chatPlainText(content))
/** 选中的回答文字 (系统选字菜单在阅读页让给了划线工具条, 这里自己给复制按钮) */
const selectedText = ref('')
function onSelectionChange() {
  const sel = document.getSelection()
  const node = sel && !sel.isCollapsed ? sel.anchorNode : null
  selectedText.value = node && listEl.value?.contains(node) ? (sel?.toString().trim() ?? '') : ''
}
// A touch counts as a user action only when the finger lifts, and Android refuses to write the clipboard before that.
// The tap itself may already collapse the selection, so keep the text from the moment the finger lands.
const pressedText = ref('')
let pressedTimer = 0
function holdSelection() {
  window.clearTimeout(pressedTimer)
  pressedText.value = selectedText.value
}
/** The click follows right after the finger lifts; without one (finger slid off) the button goes with the selection */
function releaseSelection() {
  window.clearTimeout(pressedTimer)
  pressedTimer = window.setTimeout(() => { pressedText.value = '' }, 400)
}
function copySelection() {
  const text = pressedText.value || selectedText.value
  pressedText.value = ''
  if (!text) return
  void copyChatText(text)
  document.getSelection()?.removeAllRanges()
  selectedText.value = ''
}
onMounted(() => {
  document.addEventListener('selectionchange', onSelectionChange)
  // 打开对话时 AI 已经准备好 (比如去设置页下载完回来): 发出之前存着的问题
  props.chat.flushPending()
})
onBeforeUnmount(() => {
  document.removeEventListener('selectionchange', onSelectionChange)
  window.clearTimeout(pressedTimer)
})

// ---- 还没接入 AI ----
const useTrialAi = () => chooseAiService('trial')
async function openRegister() {
  const { openDownload } = await import('../../services/updater.ts')
  void openDownload('https://cloud.siliconflow.cn/i/TxUlXG3u')
}
const openAiSettings = () => router.push({ path: '/settings', query: { section: 'ai' } })
/** 离线 AI 用不了的三种情况: 标题与说明 */
const offlineText = computed(() => {
  const s = state.value
  if (s.kind !== 'offline') return null
  if (s.problem === 'missing') return { title: t('ai.offlineMissing'), hint: t('ai.offlineMissingHint') }
  if (s.problem === 'crashed') return { title: t('ai.offlineCrashed'), hint: t('ai.offlineCrashedHint') }
  return { title: t('ai.offlineUnavailable'), hint: t('ai.offlineUnavailableHint') }
})
</script>

<template>
  <section class="aichat" :class="{ help }" :aria-label="t('ai.title')" :data-ai-size="settings.aiFontSize">
    <header class="aichat-head">
      <div class="aichat-head-text">
        <h3>{{ t('ai.title') }}</h3>
        <p v-if="serviceLine" class="aichat-via">{{ serviceLine }}</p>
      </div>
      <router-link v-if="help" class="manual-link" to="/manual">{{ t('manual.title') }}</router-link>
      <button v-if="help" type="button" class="aichat-icon ai-settings" :title="t('ai.openSettings')" :aria-label="t('ai.openSettings')" @click="openAiSettings">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M4 7h9M17 7h3M4 17h3M11 17h9M13 7a2 2 0 1 0 4 0 2 2 0 0 0-4 0M7 17a2 2 0 1 0 4 0 2 2 0 0 0-4 0"/></svg>
      </button>
      <button v-if="turns.length" type="button" class="aichat-icon" :title="t('ai.clear')" :aria-label="t('ai.clear')" @click="clear">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg>
      </button>
    </header>

    <div v-if="state.kind === 'setup' || state.kind === 'offline'" class="aichat-setup">
      <template v-if="state.kind === 'offline'">
        <p class="aichat-setup-title">{{ offlineText?.title }}</p>
        <p class="aichat-setup-hint">{{ offlineText?.hint }}</p>
        <div class="aichat-setup-actions">
          <button v-if="state.problem === 'missing'" type="button" class="btn btn-primary" @click="openAiSettings">{{ t('ai.download') }}</button>
          <button v-if="state.problem === 'crashed'" type="button" class="btn btn-primary" @click="chat.retryOffline()">{{ t('localModel.retry') }}</button>
          <button type="button" class="btn" :class="{ 'btn-primary': state.problem === 'unavailable' }" @click="chat.useTrialForNow()">{{ t('ai.useTrialOnline') }}</button>
          <button v-if="state.problem !== 'missing'" type="button" class="btn" @click="openAiSettings">{{ t('ai.openSettings') }}</button>
        </div>
      </template>
      <template v-else>
        <p class="aichat-setup-title">{{ t('ai.setupHint') }}</p>
        <ol>
          <li>{{ t('ai.step1') }}</li>
          <li>{{ t('ai.step2') }}</li>
          <li>{{ t('ai.step3') }}</li>
        </ol>
        <div class="aichat-setup-actions">
          <button type="button" class="btn btn-primary" @click="useTrialAi">{{ t('ai.useTrial') }}</button>
          <button type="button" class="btn" @click="openRegister">{{ t('ai.register') }}</button>
          <button type="button" class="btn" @click="openAiSettings">{{ t('ai.goSettings') }}</button>
        </div>
        <p class="aichat-setup-alt">{{ t('ai.setupAlt') }}</p>
      </template>
      <!-- 刚才问的 (划词解读等) 先存着, AI 准备好了就发出去 -->
      <div v-if="pending" class="aichat-pending">
        <p class="aichat-pending-title">{{ t('ai.pending') }}</p>
        <blockquote v-if="pending.quote" class="aichat-quote" :aria-label="t('ai.quoteLabel')"><span>{{ pending.quote }}</span></blockquote>
        <p class="aichat-pending-text">{{ pending.label ?? pending.content }}</p>
      </div>
    </div>

    <slot v-else-if="choosing" name="access" />
    <template v-else>
      <AiFontPicker />
      <slot name="scope" />
      <div class="aichat-body">
        <div ref="listEl" class="aichat-list" @scroll.passive="onScroll">
          <div v-if="!turns.length" class="aichat-welcome">
            <p class="aichat-welcome-title">{{ t(agent ? 'agent.welcome' : help ? 'ai.helpWelcome' : 'ai.welcomeTitle') }}</p>
            <p class="aichat-welcome-hint">{{ t(agent ? 'agent.intro' : help ? 'ai.helpIntro' : 'ai.intro') }}</p>
            <div class="aichat-suggest">
              <button v-for="key in suggestions" :key="key" type="button" @click="ask(t(key))">{{ t(key) }}</button>
            </div>
          </div>

          <template v-for="turn in turns" :key="turn.id">
            <div v-if="turn.role === 'user'" class="aichat-user">
              <blockquote v-if="turn.quote" class="aichat-quote" :aria-label="t('ai.quoteLabel')">
                <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M5 18c-1-1-1.5-2.4-1.5-4C3.5 10.3 6 7.3 9.6 6l.7 1.4C8 8.6 7 10 6.8 11.6c.3-.1.7-.1 1-.1 1.7 0 3 1.3 3 3.1C10.8 16.6 9.4 18 7.6 18 6.6 18 5.7 18.6 5 18zm9.5 0c-1-1-1.5-2.4-1.5-4 0-3.7 2.5-6.7 6.1-8l.7 1.4c-2.3 1.2-3.3 2.6-3.5 4.2.3-.1.7-.1 1-.1 1.7 0 3 1.3 3 3.1 0 2-1.4 3.4-3.2 3.4-1 0-1.9.6-2.6 0z"/></svg>
                <span>{{ turn.quote }}</span>
              </blockquote>
              <div class="aichat-bubble">{{ turn.label ?? turn.content }}</div>
              <PromptSource :attached="turn.attached" />
            </div>

            <div v-else class="aichat-answer" :class="turn.status">
              <ChatMarkdown v-if="turn.content" :text="turn.content" :streaming="turn.status === 'streaming' || turn.status === 'stopped'" />
              <p v-if="turn.status === 'streaming' && turn.loading" class="aichat-wait" role="status">
                <span class="aichat-typing" aria-hidden="true"><i /><i /><i /></span>{{ t('ai.loadingLocal') }}
              </p>
              <span v-else-if="turn.status === 'streaming'" class="aichat-typing" role="status" :aria-label="t('ai.answering')"><i /><i /><i /></span>
              <div v-if="turn.status === 'done' && turn.truncated" class="aichat-truncated">
                <span>{{ turn.error ? t('ai.continueFailed', { msg: turn.error }) : t('ai.truncated') }}</span>
                <button v-if="turn.id === lastId" type="button" class="btn btn-sm" @click="continueAnswer">{{ t('ai.continue') }}</button>
              </div>
              <div v-if="turn.status === 'error'" class="aichat-error" role="alert">
                <p>{{ t('ai.requestFailed') }}</p>
                <p v-if="turn.error" class="aichat-error-detail">{{ turn.error }}</p>
                <div class="aichat-error-actions">
                  <button v-if="turn.id === lastId" type="button" class="btn btn-sm" @click="regenerate">{{ t('ai.retry') }}</button>
                  <button type="button" class="btn btn-sm" @click="openAiSettings">{{ t('ai.openSettings') }}</button>
                </div>
              </div>
              <div v-else-if="turn.status !== 'streaming'" class="aichat-actions">
                <AnswerSpeech :text="turn.content" />
                <button type="button" class="aichat-icon" :title="t('ai.copy')" :aria-label="t('ai.copy')" @click="copy(turn.content)">
                  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><path d="M9 9h10v11H9zM5 15V4h10"/></svg>
                </button>
                <button v-if="turn.id === lastId" type="button" class="aichat-icon" :title="t('ai.regenerate')" :aria-label="t('ai.regenerate')" @click="regenerate">
                  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v4.5h-4.5"/></svg>
                </button>
                <span v-if="turn.status === 'stopped'" class="aichat-note">{{ t('ai.stopped') }}</span>
              </div>
              <slot name="evidence" :turn="turn" />
              <slot v-if="turn.id === lastId && (turn.status === 'error' || turn.status === 'done')" name="reference" />
            </div>
          </template>
        </div>
        <!-- 浮在对话底边 (输入框之上): 输入框长高了也不会盖住它 -->
        <div v-if="selectedText || pressedText || (!following && turns.length)" class="aichat-float">
          <button v-if="selectedText || pressedText" type="button" class="aichat-pill" @pointerdown.prevent="holdSelection" @pointerup="releaseSelection" @pointercancel="releaseSelection" @click="copySelection">{{ t('ai.copySelection') }}</button>
          <button v-if="!following && turns.length" type="button" class="aichat-jump" :title="t('ai.jumpLatest')" :aria-label="t('ai.jumpLatest')" @click="toLatest">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M6 13l6 6 6-6"/></svg>
          </button>
        </div>
      </div>

      <AiPromptChips class="aichat-prompts" :disabled="streaming" :draft="draft" @use="usePrompt" />
      <form class="aichat-composer" @submit.prevent="send">
        <textarea
          ref="inputEl"
          v-model="draft"
          rows="1"
          enterkeyhint="send"
          :placeholder="placeholder"
          :aria-label="placeholder"
          @input="autosize"
          @keydown="onKeydown"
        />
        <button v-if="voiceOffered && !streaming && !draft.trim()" type="button" class="aichat-send" :title="t('voiceChat.title')" :aria-label="t('voiceChat.title')" @click="voiceOpen = true">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4"/></svg>
        </button>
        <button v-else-if="streaming" type="button" class="aichat-send stop" :title="t('ai.stop')" :aria-label="t('ai.stop')" @click="chat.stop()">
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg>
        </button>
        <button v-else type="submit" class="aichat-send" :disabled="!draft.trim()" :title="t('ai.send')" :aria-label="t('ai.send')">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6"/></svg>
        </button>
      </form>
      <VoiceChatDialog v-if="voiceOpen" :chat="chat" :page="page" @started="emit('voice')" @close="voiceOpen = false" />
    </template>
  </section>
</template>

<style scoped>
[data-ai-size="small"] { --ai-font-size: var(--fs-body); }
[data-ai-size="large"] { --ai-font-size: var(--fs-title); }
.aichat {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.aichat :deep(.ai-font-picker button) {
  min-width: 44px;
  min-height: 44px;
}
.aichat-head {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
  min-height: 44px;
  /* 右上角留给面板的关闭键 */
  padding-right: 48px;
  flex-shrink: 0;
}
.help .aichat-head { padding-right: 0; }
.help .aichat-head h3 { font-size: var(--page-title); letter-spacing: -.5px; line-height: 1.3; }
.manual-link {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  color: var(--brand);
  font-size: 14px;
}
.aichat-head-text {
  flex: 1;
  min-width: 0;
}
.aichat-head h3 {
  margin: 0;
  font-size: var(--fs-subtitle, 16px);
  font-weight: var(--fw-semibold, 600);
}
/* 由谁回答、联不联网 */
.aichat-via {
  margin: 0;
  font-size: var(--fs-caption, 12px);
  line-height: 1.4;
  color: var(--text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.aichat-icon {
  width: 44px;
  height: 44px;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: var(--radius-pill);
  background: none;
  color: var(--text-3);
}
.aichat-icon:hover,
.aichat-icon:active {
  color: var(--text);
  background: var(--surface-2);
}

/* ---- 对话列表 (浮动按钮以它为准贴在输入框上方) ---- */
.aichat-body {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.aichat-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
  padding: var(--space-2) 2px var(--space-4);
}
.aichat-welcome {
  margin: auto 0;
  padding: var(--space-4) 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.aichat-welcome-title {
  font-size: var(--fs-title, 20px);
  font-weight: var(--fw-semibold, 600);
  line-height: 1.4;
  color: var(--text);
}
.aichat-welcome-hint {
  font-size: var(--fs-small, 13px);
  color: var(--text-3);
  line-height: 1.6;
}
.aichat-suggest {
  margin-top: var(--space-3);
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-2);
}
.aichat-suggest button {
  max-width: 100%;
  min-height: 44px;
  padding: var(--space-2) var(--space-4);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--card);
  color: var(--text);
  font: inherit;
  font-size: var(--fs-body, 14px);
  line-height: 1.5;
  text-align: left;
}
.aichat-suggest button:active {
  background: var(--surface-2);
}

.aichat-user {
  align-self: flex-end;
  max-width: 85%;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: var(--space-1);
}
.aichat-bubble {
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-lg) var(--radius-sm) var(--radius-lg) var(--radius-lg);
  background: var(--brand-light);
  color: var(--text);
  font-size: var(--fs-md, 15px);
  line-height: 1.6;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  -webkit-user-select: text;
  user-select: text;
}
.aichat-quote {
  margin: 0;
  display: flex;
  gap: var(--space-2);
  align-items: flex-start;
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius);
  background: var(--surface-2);
  color: var(--text-2);
  font-size: var(--fs-small, 13px);
  line-height: 1.55;
}
.aichat-quote svg {
  flex-shrink: 0;
  margin-top: 3px;
  color: var(--text-3);
}
.aichat-quote span {
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
}

.aichat-answer {
  min-width: 0;
  color: var(--text);
  font-size: var(--ai-font-size, var(--fs-subtitle));
  line-height: 1.75;
}
.aichat-answer.stopped :deep(.chat-md) {
  color: var(--text-2);
}
.aichat-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  margin: var(--space-1) 0 0 -10px;
}
.aichat-note {
  margin-left: var(--space-1);
  font-size: var(--fs-caption, 12px);
  color: var(--text-3);
}
.aichat-wait {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--fs-small, 13px);
  color: var(--text-3);
}
.aichat-typing {
  display: inline-flex;
  gap: 4px;
  padding: var(--space-2) 0;
  vertical-align: middle;
}
.aichat-typing i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--text-3);
  animation: aichat-dot 1.2s ease-in-out infinite;
}
.aichat-typing i:nth-child(2) { animation-delay: 0.15s; }
.aichat-typing i:nth-child(3) { animation-delay: 0.3s; }
@keyframes aichat-dot {
  0%, 80%, 100% { opacity: 0.25; }
  40% { opacity: 1; }
}
.aichat-error {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  padding: var(--space-3);
  border-radius: var(--radius);
  background: var(--danger-soft);
  color: var(--danger);
  font-size: var(--fs-body, 14px);
  line-height: 1.6;
}
.aichat-answer .chat-md + .aichat-error {
  margin-top: var(--space-3);
}
.aichat-error-detail {
  color: var(--text-2);
  font-size: var(--fs-small, 13px);
  overflow-wrap: anywhere;
}
.aichat-error-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin-top: var(--space-1);
}
.aichat-error-actions .btn {
  min-height: 40px;
}

/* 回答写到上限被截断: 说明 + 继续 */
.aichat-truncated {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  margin-top: var(--space-2);
  font-size: var(--fs-small, 13px);
  color: var(--text-3);
}
.aichat-truncated .btn {
  min-height: 44px;
}

/* ---- 浮在对话底边: 复制所选 / 回到最新 ---- */
.aichat-float {
  position: absolute;
  left: 0;
  right: 0;
  bottom: var(--space-2);
  display: flex;
  justify-content: center;
  align-items: center;
  gap: var(--space-2);
  pointer-events: none;
}
.aichat-float > * {
  pointer-events: auto;
}
.aichat-pill {
  min-height: 44px;
  padding: 0 var(--space-4);
  border: 1px solid var(--border);
  border-radius: var(--radius-pill);
  background: var(--card);
  color: var(--text);
  font: inherit;
  font-size: var(--fs-body, 14px);
  box-shadow: var(--shadow-md);
}
.aichat-jump {
  width: 44px;
  height: 44px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--border);
  border-radius: 50%;
  background: var(--card);
  color: var(--text-2);
  /* 浮在回答上方 */
  box-shadow: var(--shadow-md);
}

/* ---- 我的提示词 (输入框上方) ---- */
.aichat-prompts {
  flex-shrink: 0;
  margin-bottom: var(--space-2);
}

/* ---- 输入框 ---- */
.aichat-composer {
  flex-shrink: 0;
  display: flex;
  align-items: flex-end;
  gap: var(--space-1);
  padding: 4px 4px 4px var(--space-4);
  border: 1px solid var(--border);
  border-radius: var(--radius-xl);
  background: var(--card);
}
.aichat-composer:focus-within {
  border-color: var(--brand);
}
.aichat-composer textarea {
  flex: 1;
  min-width: 0;
  min-height: 44px;
  max-height: 140px;
  padding: 11px 0;
  border: 0;
  outline: none;
  resize: none;
  background: none;
  color: var(--text);
  font: inherit;
  /* 16px 以下 iOS 聚焦时会放大页面 */
  font-size: var(--fs-subtitle, 16px);
  line-height: 22px;
}
.aichat-composer textarea::placeholder {
  color: var(--text-3);
}
.aichat-send {
  width: 44px;
  height: 44px;
  flex-shrink: 0;
  padding: 3px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 50%;
  background: var(--brand);
  background-clip: content-box;
  color: var(--on-brand);
}
.aichat-send:disabled {
  background-color: var(--surface-3);
  color: var(--text-3);
}
.aichat-send.stop {
  background-color: var(--text);
  color: var(--card);
}

/* ---- 还没接入 AI ---- */
.aichat-setup {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding-top: var(--space-2);
  overflow-y: auto;
}
.aichat-setup-title {
  font-size: var(--fs-subtitle, 16px);
  font-weight: var(--fw-semibold, 600);
}
.aichat-setup ol {
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  font-size: var(--fs-body, 14px);
  color: var(--text-2);
}
.aichat-setup-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}
.aichat-setup-hint {
  font-size: var(--fs-body, 14px);
  line-height: 1.6;
  color: var(--text-2);
}
.aichat-setup-actions .btn {
  min-height: 44px;
}
.aichat-setup-alt {
  font-size: var(--fs-caption, 12px);
  color: var(--text-3);
}
/* 存着、等 AI 准备好再发的问题 */
.aichat-pending {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-3);
  border-radius: var(--radius);
  background: var(--surface-2);
}
.aichat-pending-title {
  font-size: var(--fs-caption, 12px);
  color: var(--text-3);
}
.aichat-pending .aichat-quote {
  background: var(--card);
}
.aichat-pending-text {
  font-size: var(--fs-body, 14px);
  line-height: 1.6;
  color: var(--text);
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
}

@media (prefers-reduced-motion: reduce) {
  .aichat-typing i {
    animation: none;
    opacity: 0.6;
  }
}
</style>
