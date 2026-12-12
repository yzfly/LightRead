/**
 * 软键盘盖住的高度。Android WebView 弹出键盘时不缩布局视口, 贴底的面板 (AppModal 底部面板、阅读页的 AI 对话)
 * 会整块落在键盘后面; 按 visualViewport 算出键盘占去的那一截, 由调用方让出来。
 * 小于 80px 的差值不算键盘 (地址栏伸缩、手势条等)。
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'

export interface KeyboardInset {
  /** 键盘盖住的高度 (px, 从布局视口底边算) */
  inset: number
  /** 键盘上方还看得见的高度 (px) */
  height: number
}

export function useKeyboardInset() {
  const keyboard = ref<KeyboardInset | null>(null)
  function update() {
    const view = window.visualViewport
    const inset = view ? Math.max(0, window.innerHeight - view.height - view.offsetTop) : 0
    keyboard.value = inset > 80 && view ? { inset, height: view.height } : null
  }
  onMounted(() => {
    update()
    window.visualViewport?.addEventListener('resize', update)
    window.visualViewport?.addEventListener('scroll', update)
  })
  onBeforeUnmount(() => {
    window.visualViewport?.removeEventListener('resize', update)
    window.visualViewport?.removeEventListener('scroll', update)
  })
  return keyboard
}
