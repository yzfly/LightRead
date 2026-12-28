import { ref } from 'vue'

export const readerTabs = ref<string[]>([])

export function addTab(tabs: string[], id: string) {
  if (!tabs.includes(id)) tabs.push(id)
}

export function neighbour(tabs: string[], id: string, step?: 1 | -1) {
  const index = tabs.indexOf(id)
  if (index < 0 || tabs.length < 2) return
  if (!step) return tabs[index + 1] ?? tabs[index - 1]
  return tabs[(index + step + tabs.length) % tabs.length]
}
