<script setup lang="ts">
/** Voice conversation of the AI chat, desktop and App. What was said joins the written chat when it ends. */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { stopAnswerSpeech } from '../composables/useAnswerSpeech'
import AppModal from './AppModal.vue'
import DraftInput from './DraftInput.vue'
import { t } from '../i18n'
import { useSettings } from '../stores/settings'
import { createVoiceChat } from '../services/voiceChat'
import { captionText, liveSession, LIVE_PRICE, openAiKey } from '../services/voiceChatCore'
import type { ReaderChat } from '../composables/useReaderChat'

const props = defineProps<{ chat: ReaderChat; page?: () => string }>()
const emit = defineEmits<{ close: []; started: [] }>()
const settings = useSettings()
const voice = createVoiceChat()
const state = voice.state
const key = computed(() => openAiKey(settings))
const ownKey = computed({ get: () => settings.openaiApiKey, set: value => { settings.openaiApiKey = value } })
/** The key field stays while it is being typed in */
const askKey = ref(!key.value)
const list = ref<HTMLElement>()

const status = computed(() => state.phase === 'live' ? t(state.muted ? 'voiceChat.muted' : 'voiceChat.listening') : t('voiceChat.connecting'))
const running = computed(() => state.phase === 'live' || state.phase === 'connecting')

function start() {
  ;(document.activeElement as HTMLElement | null)?.blur?.()
  if (!key.value) return
  keep()
  stopAnswerSpeech()
  props.chat.stop()
  emit('started')
  void voice.start(key.value, liveSession(props.chat.system(), settings.language, props.chat.spokenHistory(), props.page?.()))
}
/** Whatever was said so far goes into the chat once */
function keep() {
  props.chat.addSpoken(voice.stop())
  state.captions = []
}
function close() {
  keep()
  emit('close')
}
watch(() => state.phase, phase => { if (phase === 'ended') askKey.value = state.error === 'key' || !key.value })
watch(() => state.captions.map(c => c.text.length).join(), () => void nextTick(() => { if (list.value) list.value.scrollTop = list.value.scrollHeight }))
onBeforeUnmount(keep)
</script>

<template>
  <AppModal :title="t('voiceChat.title')" @close="close">
    <div class="voice-chat">
      <template v-if="running">
        <p class="vc-status" role="status"><span class="vc-dot" :class="{ on: state.phase === 'live' && !state.muted }" aria-hidden="true" />{{ status }}</p>
        <div ref="list" class="vc-captions" :data-ai-size="settings.aiFontSize">
          <p v-if="!state.captions.length" class="vc-hint">{{ t('voiceChat.hint') }}</p>
          <p v-for="(line, i) in state.captions" :key="i" :class="line.role"><b>{{ t(line.role === 'user' ? 'voiceChat.you' : 'voiceChat.ai') }}</b>{{ captionText(line.text) }}</p>
        </div>
        <div class="vc-actions">
          <button type="button" class="btn" :aria-pressed="state.muted" :disabled="state.phase !== 'live'" @click="voice.toggleMute()">{{ t(state.muted ? 'voiceChat.unmute' : 'voiceChat.mute') }}</button>
          <button type="button" class="btn btn-primary" @click="close">{{ t('voiceChat.end') }}</button>
        </div>
      </template>
      <template v-else>
        <p v-if="state.error" class="vc-error" role="alert">{{ t(`voiceChat.error.${state.error}`) }}</p>
        <p v-else>{{ t('voiceChat.intro') }}</p>
        <label v-if="askKey" class="vc-key">
          <span>{{ t('voiceChat.key') }}</span>
          <DraftInput v-model="ownKey" type="password" autocomplete="new-password" :placeholder="t('tts.cloudKeyPh')" />
        </label>
        <p class="vc-hint">{{ t('voiceChat.notice', { price: LIVE_PRICE }) }}</p>
        <div class="vc-actions">
          <button type="button" class="btn btn-primary" @click="start">{{ t(state.error ? 'voiceChat.again' : 'voiceChat.start') }}</button>
        </div>
      </template>
    </div>
  </AppModal>
</template>

<style scoped>
.voice-chat {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-4);
  line-height: 1.6;
}
.voice-chat p { margin: 0; }
.vc-status {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  color: var(--text-2);
}
.vc-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--text-3);
}
.vc-dot.on { background: var(--brand); animation: vc-pulse 1.6s ease-in-out infinite; }
.vc-captions {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  height: min(40vh, 320px);
  overflow-y: auto;
  overflow-wrap: anywhere;
  user-select: text;
}
.vc-captions b {
  margin-inline-end: var(--space-2);
  font-size: var(--fs-small);
  color: var(--text-3);
}
.vc-captions .user { color: var(--text-2); }
.vc-hint { font-size: var(--fs-small); color: var(--text-3); }
.vc-error { color: var(--danger); }
.vc-key { display: flex; flex-direction: column; gap: var(--space-1); font-size: var(--fs-small); color: var(--text-2); }
.vc-actions { display: flex; justify-content: flex-end; gap: var(--space-2); }
.vc-actions .btn { min-height: 40px; min-width: 88px; }
@keyframes vc-pulse { 50% { opacity: .35; } }
@media (prefers-reduced-motion: reduce) { .vc-dot.on { animation: none; } }
</style>
