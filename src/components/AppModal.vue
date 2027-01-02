<script setup lang="ts">
import { useAnchoredPanel } from '../composables/useAnchoredPanel'
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { t } from '../i18n'
import { useRouter } from 'vue-router'
import { isTauri } from '../storage/types'

const props = defineProps<{ anchor?: Element; title: string; description?: string; initialFocus?: string; wide?: boolean }>()
const router = useRouter()
const emit = defineEmits<{ close: [] }>()
const panel = ref<HTMLElement>()
const mask = ref<HTMLElement>()
useAnchoredPanel(panel, () => props.anchor)
const titleId = `app-modal-${Math.random().toString(36).slice(2)}`
let previousFocus: HTMLElement | null = null
const inertElements: Array<[HTMLElement, boolean]> = []
const scrollElements: Array<[HTMLElement, string]> = []
let removeNavigationGuard: (() => void) | undefined
let closeWatcher: { destroy(): void } | undefined
let removeAndroidBack: (() => void) | undefined
let disposed = false
const focusable = () => [...(panel.value?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), [href], [tabindex="0"]') ?? [])].filter(el => el.getClientRects().length)
function keydown(event: KeyboardEvent) {
  if (mask.value?.inert) return
  // Do not let reader shortcuts run behind an open choice / confirmation panel.
  event.stopPropagation()
  if (event.key === 'Escape') { event.preventDefault(); emit('close'); return }
  if (event.key !== 'Tab') return
  const items = focusable(), first = items[0], last = items.at(-1)
  if (!first) { event.preventDefault(); panel.value?.focus(); return }
  if (event.shiftKey && (document.activeElement === first || !panel.value?.contains(document.activeElement))) {
    event.preventDefault(); last?.focus()
  } else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
}
onMounted(async () => {
  previousFocus = document.activeElement as HTMLElement | null
  for (const el of document.querySelectorAll<HTMLElement>('#app, [data-app-modal], [role=dialog], [role=alertdialog]')) {
    if (el === mask.value || mask.value?.contains(el)) continue
    inertElements.push([el, el.inert]); el.inert = true
  }
  for (const el of [document.body, ...document.querySelectorAll<HTMLElement>('.main')]) {
    scrollElements.push([el, el.style.overflow]); el.style.overflow = 'hidden'
  }
  // Tauri Back navigates history directly. Cancel that navigation and dismiss the top panel;
  // vue-router restores the previous history position without adding phantom entries.
  removeNavigationGuard = router.beforeEach(() => {
    if (mask.value?.inert) return
    emit('close')
    return false
  })
  // Android can have no WebView history (for example after restoring the app).
  // Handle Back while the modal exists so it closes instead of exiting the app.
  if (isTauri() && /Android/i.test(navigator.userAgent)) {
    void import('@tauri-apps/api/app').then(async ({ onBackButtonPress }) => {
      if (disposed) return
      const listener = await onBackButtonPress(() => {
        if (!disposed && !mask.value?.inert) emit('close')
      })
      if (disposed) await listener.unregister()
      else removeAndroidBack = () => { void listener.unregister() }
    }).catch(error => console.warn('Modal Back listener unavailable', error))
  }
  // Browser close requests (Escape / supported mobile browsers) require no system UI.
  const Watcher = (window as unknown as { CloseWatcher?: new () => EventTarget & { destroy(): void } }).CloseWatcher
  if (Watcher) {
    const watcher = new Watcher()
    watcher.addEventListener('close', () => emit('close'))
    closeWatcher = watcher
  }
  await nextTick()
  const target = (props.initialFocus ? props.initialFocus.split(',').map(selector => panel.value?.querySelector<HTMLElement>(selector.trim())).find(Boolean) : null) ?? focusable()[0] ?? panel.value
  target?.focus({ preventScroll: true })
  target?.scrollIntoView({ block: 'nearest' })
})
onBeforeUnmount(() => {
  disposed = true
  removeAndroidBack?.()
  removeNavigationGuard?.()
  closeWatcher?.destroy()
  for (const [el, value] of inertElements) el.inert = value
  for (const [el, value] of scrollElements) el.style.overflow = value
  if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true })
})
</script>

<template>
  <Teleport to="body">
    <div ref="mask" class="modal-mask app-modal-mask" :class="{ anchored: !!anchor }" data-app-modal @keydown="keydown" @click.self="emit('close')">
      <section ref="panel" class="app-modal" :class="{ wide }" role="dialog" aria-modal="true" :aria-labelledby="titleId" :aria-describedby="description ? `${titleId}-desc` : undefined" tabindex="-1">
        <header class="app-modal-header">
          <div><h2 :id="titleId">{{ title }}</h2><p v-if="description" :id="`${titleId}-desc`">{{ description }}</p></div>
          <button type="button" class="app-modal-close" :aria-label="t('common.close')" @click="emit('close')">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
          </button>
        </header>
        <div class="app-modal-body"><slot /></div>
        <footer v-if="$slots.footer" class="app-modal-footer"><slot name="footer" /></footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.app-modal-mask { z-index: 1300; }
.app-modal { display: flex; flex-direction: column; width: min(480px, 100%); max-height: 86vh; max-height: 86dvh; color: var(--text); background: var(--card); border: 1px solid var(--border); border-radius: var(--radius-xl); box-shadow: var(--shadow-lg); overflow: hidden; }
.app-modal.wide { width: min(880px, 100%); }
.app-modal-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 20px 16px 16px 20px; flex-shrink: 0; border-bottom: 1px solid var(--border); }
.app-modal-header h2 { max-height: 6em; max-height: 4lh; overflow-y: auto; overflow-wrap: anywhere; margin: 0; font-size: 18px; line-height: 1.5; font-weight: 600; }
.app-modal-header p { margin: 5px 0 0; font-size: 13px; line-height: 1.5; color: var(--text-3); }
.app-modal-close { display: grid; place-items: center; width: 44px; height: 44px; flex-shrink: 0; border: none; border-radius: var(--radius); background: var(--surface-2); color: var(--text-2); cursor: pointer; }
.app-modal-close:focus-visible { outline: 2px solid var(--brand); outline-offset: -3px; }
.app-modal-body { min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
.app-modal-footer { padding: 12px 20px; flex-shrink: 0; border-top: 1px solid var(--border); font-size: 12px; line-height: 1.5; color: var(--text-3); }
@media (max-width: 600px) {
  .app-modal-mask { padding-top: var(--lr-safe-top); }
  .app-modal { width: 100%; max-height: calc(90vh - var(--lr-safe-top)); max-height: calc(90dvh - var(--lr-safe-top)); border-radius: var(--radius-xl) var(--radius-xl) 0 0; border-bottom: 0; padding-left: var(--lr-safe-left); padding-right: var(--lr-safe-right); padding-bottom: var(--lr-safe-bottom); }
}
</style>
<style scoped src="../styles/anchoredPanel.css"></style>
