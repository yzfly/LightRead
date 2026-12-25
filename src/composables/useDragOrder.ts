import { onScopeDispose, ref } from 'vue'

const EDGE = 36

/**
 * 拖动手柄排序: 手柄所在的 [data-order-list] 的每个直接子元素是一行.
 * 越过相邻行中线时立即调用 move, 列表随手指实时变化; 靠近上下边缘时自动滚动.
 */
export function useDragOrder(move: (from: number, to: number) => void) {
  const dragging = ref(-1)
  let list: HTMLElement | null = null
  let y = 0
  let frame = 0

  function tick() {
    if (!list || dragging.value < 0) return
    const box = list.getBoundingClientRect()
    if (y < box.top + EDGE) list.scrollTop -= 6
    else if (y > box.bottom - EDGE) list.scrollTop += 6
    const pointer = Math.max(box.top + 1, Math.min(box.bottom - 1, y))
    const from = dragging.value
    const to = Array.from(list.children).findIndex((row, i) => {
      const r = row.getBoundingClientRect()
      if (i === from || pointer < r.top || pointer > r.bottom) return false
      const middle = r.top + r.height / 2
      return i > from ? pointer > middle : pointer < middle
    })
    if (to >= 0) {
      move(from, to)
      dragging.value = to
    }
    frame = requestAnimationFrame(tick)
  }
  const track = (event: PointerEvent) => { if (event.isPrimary) y = event.clientY }
  function stop() {
    cancelAnimationFrame(frame)
    dragging.value = -1
    list = null
    window.removeEventListener('pointermove', track)
    window.removeEventListener('pointerup', stop)
    window.removeEventListener('pointercancel', stop)
  }
  function start(event: PointerEvent, index: number) {
    if (!event.isPrimary || event.button !== 0) return
    stop()
    list = (event.currentTarget as HTMLElement).closest<HTMLElement>('[data-order-list]')
    if (!list) return
    event.preventDefault()
    y = event.clientY
    dragging.value = index
    // 行在 DOM 里移动会丢掉指针捕获, 所以在 window 上跟踪
    window.addEventListener('pointermove', track)
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
    frame = requestAnimationFrame(tick)
  }
  onScopeDispose(stop)
  return { dragging, start }
}
