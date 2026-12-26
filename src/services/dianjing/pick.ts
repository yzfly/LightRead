/**
 * What goes into a Spotlight request besides the text itself (pure functions).
 */
import { MAX_CHUNK_CHARS, MAX_KNOWN_TERMS } from './prompt.ts'

/** Pick n items spread evenly over the list, keeping order and both ends. */
export function spread<T>(items: T[], n: number): T[] {
  if (n <= 0) return []
  if (items.length <= n) return items
  if (n === 1) return [items[0]]
  return Array.from({ length: n }, (_, i) => items[Math.round(i * (items.length - 1) / (n - 1))])
}

/** Terms already explained that really occur in this passage: the others only cost tokens and push useful ones out. */
export function relevantTerms(known: Iterable<string>, text: string): string[] {
  const out: string[] = []
  for (const q of known) if (q && !out.includes(q) && text.includes(q)) out.push(q)
  return out.slice(-MAX_KNOWN_TERMS)
}

const MAX_KEYS = 24
const MAX_GISTS = 40
const KEY_CHARS = 200

/**
 * Chapter gist input: paragraph gists plus numbered key sentences, within the relay's size limit.
 * A long chapter is sampled from beginning to end, the most important sentences first in line for a place.
 */
export function summaryInput<K extends { r: number }>(
  gists: string[],
  keys: K[],
  textOf: (k: K) => string,
  labels: { gists: string; keys: string },
): { text: string; keys: K[] } {
  const top = keys.filter(k => k.r >= 3)
  const rest = keys.filter(k => k.r < 3)
  const chosen = new Set(top.length >= MAX_KEYS ? spread(top, MAX_KEYS) : [...top, ...spread(rest, MAX_KEYS - top.length)])
  const picked = keys.filter(k => chosen.has(k))
  const build = (g: string[], k: K[]) => [
    ...(g.length ? [labels.gists, ...g.map(t => `- ${t}`)] : []),
    labels.keys,
    ...k.map((x, i) => `[${i + 1}] ${textOf(x).slice(0, KEY_CHARS)}`),
  ].join('\n')
  let gistCount = Math.min(gists.length, MAX_GISTS)
  let keyCount = picked.length
  for (;;) {
    const k = spread(picked, keyCount)
    const text = build(spread(gists, gistCount), k)
    if (text.length <= MAX_CHUNK_CHARS || (gistCount <= 4 && keyCount <= 4)) return { text, keys: k }
    if (gistCount > 4 && (gistCount >= keyCount || keyCount <= 4)) gistCount--
    else keyCount--
  }
}

/** One mark per term in a section: chunks are requested side by side and cannot know each other's terms. */
export function firstOfEach<T extends { q: string }>(terms: T[], seen: Set<string>): T[] {
  return terms.filter(t => !seen.has(t.q) && seen.add(t.q))
}
