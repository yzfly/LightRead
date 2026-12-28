type Plain = Record<string, unknown>
const plain = (v: unknown): v is Plain => typeof v === 'object' && v !== null && !Array.isArray(v)
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)

export interface Changes { before: Plain; after: Plain }

/** The parts that differ; undefined when nothing does */
export function changesBetween(before: Plain, after: Plain): Changes | undefined {
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(key => !same(before[key], after[key]))
  if (!keys.length) return
  const pick = (from: Plain) => Object.fromEntries(keys.filter(key => key in from).map(key => [key, from[key]]))
  return { before: pick(before), after: pick(after) }
}

/**
 * Settings are saved as one piece, and several windows save them. Each window tells the others what it changed, and they
 * take over exactly that, so windows that save at the same moment do not undo each other's choices.
 */
export function mergeChanges(mine: Plain, { before, after }: Changes): void {
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (same(before[key], after[key])) continue
    const [own, from, to] = [mine[key], before[key], after[key]]
    if (plain(own) && plain(from) && plain(to)) mergeChanges(own, { before: from, after: to })
    else if (!(key in after)) delete mine[key]
    else if (!same(own, to)) mine[key] = structuredClone(to)
  }
}
