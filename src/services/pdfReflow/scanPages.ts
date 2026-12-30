/** One-based PDF pages, always sorted and unique. Reject the whole entry on a typo. */
export function parseScanPages(input: string, total: number): number[] | null {
  const pages = new Set<number>()
  for (const part of input.normalize('NFKC').split(/[,、;]/)) {
    const match = /^\s*(\d+)(?:\s*[-–—~至]\s*(\d+))?\s*$/.exec(part)
    if (!match) return null
    const first = Number(match[1])
    const last = Number(match[2] ?? match[1])
    if (first < 1 || last < first || last > total) return null
    for (let page = first; page <= last; page++) pages.add(page)
  }
  return [...pages].sort((a, b) => a - b)
}

export function scanPageRanges(pages: number[]): string {
  const ranges: string[] = []
  for (let i = 0; i < pages.length; i++) {
    const first = pages[i]
    while (pages[i + 1] === pages[i] + 1) i++
    ranges.push(first === pages[i] ? String(first) : first + '-' + pages[i])
  }
  return ranges.join(', ')
}

/** Only look forward from the visible source page. Never fill unrelated gaps. */
export function scanAheadPages(total: number, done: number[], current: number): number[] {
  if (!Number.isInteger(current) || current < 1) return []
  const pages: number[] = []
  for (let page = current + 1; page <= Math.min(current + 10, total); page++) {
    if (!done.includes(page)) pages.push(page)
  }
  return pages
}

/** Continue after the last scanned page, then fill gaps left by a custom range. */
export function nextScanPages(total: number, done: number[], count: number): number[] {
  const seen = new Set(done)
  const start = done.at(-1) ?? 0
  const pages: number[] = []
  for (let offset = 0; offset < total && pages.length < count; offset++) {
    const page = (start + offset) % total + 1
    if (!seen.has(page)) pages.push(page)
  }
  return pages.sort((a, b) => a - b)
}
