import { onScopeDispose, shallowRef } from 'vue'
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

// One reader per window. Keep overrides outside the synced global preferences.
export function enterBookLayout(id: string, defaults: ReaderPrefs) {
  const key = 'lightread.layout.' + id
  let layout: Layout | undefined
  try {
    const saved = JSON.parse(localStorage.getItem(key) || 'null')
    if (saved?.reader) layout = {
      reader: { ...defaults, ...saved.reader },
      manual: { ...emptyLayoutOverrides().reader, ...saved.manual },
    }
  } catch { /* use global settings */ }
  active.value = { key, layout }
  onScopeDispose(() => { if (active.value?.key === key) active.value = undefined })
}

export function setBookLayout(layout?: Layout) {
  const key = active.value?.key
  if (!key) return
  if (layout) localStorage.setItem(key, JSON.stringify(layout))
  else localStorage.removeItem(key)
  active.value = { key, layout }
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
