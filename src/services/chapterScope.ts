/** The chapter containing the reader's current position, bounded by TOC anchors. */

export interface ChapterBoundary {
  href: string
  index: number
  label: string
  anchor?: (doc: Document) => Element | Range | null
}

export interface ChapterScope {
  key: string
  label: string
  first: number
  last: number
  start?: ChapterBoundary
  end?: ChapterBoundary
}

/**
 * Resolve the current chapter from the same anchors used for chapter progress.
 * A section fallback keeps books without a usable TOC actionable.
 */
export function resolveChapterScope(
  currentHref: string | undefined,
  currentSection: number | undefined,
  boundaries: readonly ChapterBoundary[],
  sectionCount: number,
): ChapterScope | null {
  if (sectionCount <= 0 || currentSection == null || currentSection < 0 || currentSection >= sectionCount) return null
  const at = currentHref ? boundaries.findIndex(item => item.href === currentHref) : -1
  if (at < 0) {
    return { key: `section:${currentSection}`, label: '', first: currentSection, last: currentSection }
  }
  const start = boundaries[at]
  const end = boundaries.slice(at + 1).find(item => item.href !== start.href)
  const nextStartsSection = !!end && !end.href.includes('#') && !end.href.startsWith('epubcfi(') && end.index > start.index
  const first = start.index
  const last = end ? end.index - (nextStartsSection ? 1 : 0) : sectionCount - 1
  if (first < 0 || last < first || currentSection < first || currentSection > last) return null
  return { key: start.href, label: start.label, first, last, start, ...(end ? { end } : {}) }
}
