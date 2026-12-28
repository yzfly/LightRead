import { onScopeDispose, shallowReactive, shallowRef } from 'vue'
import type { ReaderPrefs } from '../stores/settings'
import { emptyLayoutOverrides, type ReaderLayoutKey } from './adaptiveLayout.ts'

export type MarginField = 'none' | 'chapter' | 'title' | 'author' | 'remaining' | 'progress' | 'percent'
export type GridAction = 'menu' | 'next' | 'prev' | 'ignore'
export const defaultGrid: GridAction[] = ['prev','menu','next','prev','menu','next','prev','menu','next']

export function gridAction(grid: GridAction[], x: number, y: number, width: number, height: number) {
  if (grid.length !== 9 || !grid.includes('menu') || width <= 0 || height <= 0) return
  const cell = (n: number) => Math.max(0, Math.min(2, Math.floor(n * 3)))
  return grid[cell(y / height) * 3 + cell(x / width)]
}

// Styles stay in the book frame. Reject resource loads, including escaped function names.
export function localCSS(css: string) {
  return !/[@\\]|url\s*\(|image(?:-set)?\s*\(|src\s*\(|\/\*[^]*$/.test(
    css.toLowerCase().replace(/\/\*[^]*?\*\//g, ''))
}

type Layout = { reader: ReaderPrefs; manual: ReturnType<typeof emptyLayoutOverrides>['reader'] }
const active = shallowRef<{ key: string; layout?: Layout }>()
export function bookLayout() { return active.value?.layout }

// Each mounted reader owns its overrides. Only the focused reader handles edits.
export function enterBookLayout(id: string, defaults: ReaderPrefs, focused = true) {
  const key = 'lightread.layout.' + id
  let layout: Layout | undefined
  try {
    const saved = JSON.parse(localStorage.getItem(key) || 'null')
    if (saved?.reader) layout = {
      reader: { ...defaults, ...saved.reader },
      manual: { ...emptyLayoutOverrides().reader, ...saved.manual },
    }
  } catch { /* use global settings */ }
  const entry = shallowReactive({ key, layout })
  const focus = () => { active.value = entry }
  if (focused) focus()
  onScopeDispose(() => { if (active.value === entry) active.value = undefined })
  return { entry, focus }
}

type Presets = Record<string, { before: Record<string, unknown>; applied: Record<string, unknown>; order: number }>

/** 夜间、护眼、大字等模式对所有书生效：开着的时候由它们管着的项，单独排版的书也跟着走，关掉后回到自己的值。 */
export function layoutUnderModes(own: Layout, shared: Layout, presets: Presets): Layout {
  const reader: Record<string, unknown> = { ...own.reader }
  const manual: Record<string, boolean> = { ...own.manual }
  for (const { applied } of Object.values(presets)) {
    for (const path of Object.keys(applied)) {
      if (!path.startsWith('reader.')) continue
      const key = path.slice(7)
      reader[key] = shared.reader[key as keyof ReaderPrefs]
      if (key in manual) manual[key] = shared.manual[key as ReaderLayoutKey]
    }
  }
  return { reader, manual } as unknown as Layout
}

/** 去掉模式临时写入的值，得到读者自己的排版 */
export function readerWithoutModes(reader: ReaderPrefs, presets: Presets): ReaderPrefs {
  const result: Record<string, unknown> = { ...reader }
  for (const { before } of Object.values(presets).sort((a, b) => b.order - a.order)) {
    for (const [path, value] of Object.entries(before)) if (path.startsWith('reader.')) result[path.slice(7)] = value
  }
  return result as unknown as ReaderPrefs
}

export function setBookLayout(layout?: Layout) {
  if (!active.value) return
  const { key } = active.value
  try {
    if (layout) localStorage.setItem(key, JSON.stringify(layout))
    else localStorage.removeItem(key)
  } catch (error) {
    // 存储已满时仍让本次阅读生效
    console.warn('Book layout not saved', error)
  }
  active.value.layout = layout
}

export function changeBookLayout<K extends keyof ReaderPrefs>(key: K, value: ReaderPrefs[K]) {
  const current = bookLayout()
  if (!current) return false
  const manual = { ...current.manual }
  if (key in manual) manual[key as ReaderLayoutKey] = true
  setBookLayout({ reader: { ...current.reader, [key]: value }, manual })
  return true
}

export function drawMargins(rows: HTMLElement[], fields: MarginField[], labels: Record<MarginField, string>, size: number, opacity: number) {
  rows.forEach(el => {
    el.replaceChildren()
    Object.assign(el.style, { display: 'flex', alignItems: 'center', gap: '1em', fontSize: size + 'px', opacity: String(opacity / 100) })
  })
  fields.forEach((field, i) => {
    if (!labels[field]) return
    const span = document.createElement('span')
    span.textContent = labels[field]
    span.style.cssText = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0'
    if (i) span.style.marginInlineStart = 'auto'
    rows[i ? rows.length - 1 : 0].append(span)
  })
}
