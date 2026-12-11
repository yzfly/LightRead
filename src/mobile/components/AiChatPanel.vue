<script setup lang="ts">
/**
 * App 阅读页的 AI 对话 (对话状态在 composables/useReaderChat.ts)。
 * 回答铺满宽度、不套气泡, 提问是右侧的小气泡; 输入框固定在底部, 回答中发送键变成停止键;
 * 跟着回答滚动, 往上翻就停住, 用「回到最新」跳回。
 */
import { computed, nextTick, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import ChatMarkdown from '../../components/ChatMarkdown.vue'
import { copyChatText } from '../../components/ChatMarkdownBody.ts'
import { aiConfigured, providerById } from '../../services/ai.ts'
import { chatMarkdownSource } from '../../services/chatMarkdown.ts'
import { askConfirm } from '../../services/confirm.ts'
import { useSettings } from '../../stores/settings.ts'
import { t } from '../../i18n/index.ts'
import type { ReaderChat } from '../composables/useReaderChat.ts'

const props = defineProps<{ chat: ReaderChat }>()

const router = useRouter()
const settings = useSettings()
const turns = computed(() => props.chat.turns.value)
const streaming = computed(() => props.chat.streaming.value)
const lastId = computed(() => turns.value[turns.value.length - 1]?.id)

const SUGGESTIONS = ['ai.suggestChapter', 'ai.suggestIdeas', 'ai.suggestBackground', 'ai.suggestAuthor']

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

const copy = (content: string) => copyChatText(chatMarkdownSource(content))

// ---- 还没接入 AI ----
function useTrialAi() {
  const trial = providerById('trial')
  settings.aiProvider = trial.id
  settings.aiBaseUrl = trial.baseUrl
  settings.aiModel = trial.defaultModel
}
async function openRegister() {
  const { openDownload } = await import('../../services/updater.ts')
  void openDownload('https://cloud.siliconflow.cn/i/TxUlXG3u')
}
const openAiSettings = () => router.push({ path: '/settings', query: { page: 'ai' } })
</script>

<template>
  <section class="aichat" :aria-label="t('ai.title')">
    <header class="aichat-head">
      <h3>{{ t('ai.title') }}</h3>
      <button v-if="turns.length" type="button" class="aichat-icon" :title="t('ai.clear')" :aria-label="t('ai.clear')" @click="clear">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg>
      </button>
    </header>

    <div v-if="!aiConfigured()" class="aichat-setup">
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
    </div>

    <template v-else>
      <div ref="listEl" class="aichat-list" @scroll.passive="onScroll">
        <div v-if="!turns.length" class="aichat-welcome">
          <p class="aichat-welcome-title">{{ t('ai.welcomeTitle') }}</p>
          <p class="aichat-welcome-hint">{{ t('ai.intro') }}</p>
          <div class="aichat-suggest">
            <button v-for="key in SUGGESTIONS" :key="key" type="button" @click="ask(t(key))">{{ t(key) }}</button>
          </div>
        </div>

        <template v-for="turn in turns" :key="turn.id">
          <div v-if="turn.role === 'user'" class="aichat-user">
            <blockquote v-if="turn.quote" class="aichat-quote" :aria-label="t('ai.quoteLabel')">
              <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M5 18c-1-1-1.5-2.4-1.5-4C3.5 10.3 6 7.3 9.6 6l.7 1.4C8 8.6 7 10 6.8 11.6c.3-.1.7-.1 1-.1 1.7 0 3 1.3 3 3.1C10.8 16.6 9.4 18 7.6 18 6.6 18 5.7 18.6 5 18zm9.5 0c-1-1-1.5-2.4-1.5-4 0-3.7 2.5-6.7 6.1-8l.7 1.4c-2.3 1.2-3.3 2.6-3.5 4.2.3-.1.7-.1 1-.1 1.7 0 3 1.3 3 3.1 0 2-1.4 3.4-3.2 3.4-1 0-1.9.6-2.6 0z"/></svg>
              <span>{{ turn.quote }}</span>
            </blockquote>
            <div class="aichat-bubble">{{ turn.label ?? turn.content }}</div>
          </div>

          <div v-else class="aichat-answer" :class="turn.status">
            <ChatMarkdown v-if="turn.content" :text="turn.content" :streaming="turn.status === 'streaming' || turn.status === 'stopped'" />
            <span v-if="turn.status === 'streaming'" class="aichat-typing" role="status" :aria-label="t('ai.answering')"><i /><i /><i /></span>
            <div v-if="turn.status === 'error'" class="aichat-error" role="alert">
              <p>{{ t('ai.requestFailed') }}</p>
              <p v-if="turn.error" class="aichat-error-detail">{{ turn.error }}</p>
              <div class="aichat-error-actions">
                <button v-if="turn.id === lastId" type="button" class="btn btn-sm" @click="regenerate">{{ t('ai.retry') }}</button>
                <button type="button" class="btn btn-sm" @click="openAiSettings">{{ t('ai.openSettings') }}</button>
              </div>
            </div>
            <div v-else-if="turn.status !== 'streaming'" class="aichat-actions">
              <button type="button" class="aichat-icon" :title="t('ai.copy')" :aria-label="t('ai.copy')" @click="copy(turn.content)">
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><path d="M9 9h10v11H9zM5 15V4h10"/></svg>
              </button>
              <button v-if="turn.id === lastId" type="button" class="aichat-icon" :title="t('ai.regenerate')" :aria-label="t('ai.regenerate')" @click="regenerate">
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v4.5h-4.5"/></svg>
              </button>
              <span v-if="turn.status === 'stopped'" class="aichat-note">{{ t('ai.stopped') }}</span>
            </div>
          </div>
        </template>
      </div>

      <button v-if="!following && turns.length" type="button" class="aichat-jump" :title="t('ai.jumpLatest')" :aria-label="t('ai.jumpLatest')" @click="toLatest">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M6 13l6 6 6-6"/></svg>
      </button>

      <form class="aichat-composer" @submit.prevent="send">
        <textarea
          ref="inputEl"
          v-model="draft"
          rows="1"
          enterkeyhint="send"
          :placeholder="t('ai.composerPlaceholder')"
          :aria-label="t('ai.composerPlaceholder')"
          @input="autosize"
          @keydown="onKeydown"
        />
        <button v-if="streaming" type="button" class="aichat-send stop" :title="t('ai.stop')" :aria-label="t('ai.stop')" @click="chat.stop()">
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg>
        </button>
        <button v-else type="submit" class="aichat-send" :disabled="!draft.trim()" :title="t('ai.send')" :aria-label="t('ai.send')">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6"/></svg>
        </button>
      </form>
    </template>
  </section>
</template>

<style scoped>
.aichat {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.aichat-head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-height: 44px;
  /* 右上角留给面板的关闭键 */
  padding-right: 48px;
  flex-shrink: 0;
}
.aichat-head h3 {
  flex: 1;
  min-width: 0;
  margin: 0;
  font-size: var(--fs-subtitle, 16px);
  font-weight: var(--fw-semibold, 600);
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

/* ---- 对话列表 ---- */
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
  font-size: var(--fs-md, 15px);
  line-height: 1.75;
}
.aichat-answer.stopped :deep(.chat-md) {
  color: var(--text-2);
}
.aichat-actions {
  display: flex;
  align-items: center;
  margin: var(--space-1) 0 0 -10px;
}
.aichat-note {
  margin-left: var(--space-1);
  font-size: var(--fs-caption, 12px);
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

/* ---- 回到最新 ---- */
.aichat-jump {
  position: absolute;
  left: 50%;
  bottom: 76px;
  width: 44px;
  height: 44px;
  margin-left: -22px;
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
.aichat-setup-alt {
  font-size: var(--fs-caption, 12px);
  color: var(--text-3);
}

@media (prefers-reduced-motion: reduce) {
  .aichat-typing i {
    animation: none;
    opacity: 0.6;
  }
}
</style>
