/** Widths of the desktop columns the reader can drag: the app sidebar and the category list in settings. */
export const SIDEBAR_WIDTH = { min: 132, max: 280, initial: 148 } as const
export const SETTINGS_NAV_WIDTH = { min: 108, max: 260, initial: 124 } as const

/** English labels and the word mark need more room than Chinese ones; a width the reader dragged stays */
export const sidebarRange = (chinese: boolean) => ({ ...SIDEBAR_WIDTH, initial: chinese ? SIDEBAR_WIDTH.initial : 180 })
export const sidebarWidthOf = (stored: unknown, chinese: boolean) =>
  stored === SIDEBAR_WIDTH.initial ? sidebarRange(chinese).initial : columnWidth(stored, sidebarRange(chinese))

export function columnWidth(value: unknown, range: { min: number; max: number; initial: number }): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(range.max, Math.max(range.min, Math.round(value)))
    : range.initial
}
