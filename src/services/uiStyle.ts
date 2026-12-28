/**
 * Interface style. 'classic' is the design LightRead has always had and stays the default; 'ink' (墨, black frame and
 * white page) is used only after someone picks it in Settings, on that device. docs/design/ink.md has the rules.
 *
 * The style is one attribute, <html data-ui="ink">. Everything Ink changes hangs off it (styles/ink-*.css), so without
 * the attribute nothing of it applies.
 */
export type UiStyle = 'classic' | 'ink'

export const UI_STYLE_OPTIONS: Array<{ value: UiStyle; labelKey: string }> = [
  { value: 'classic', labelKey: 'settings.uiStyleClassic' },
  { value: 'ink', labelKey: 'settings.uiStyleInk' },
]

export function normalizeUiStyle(value: unknown): UiStyle {
  return value === 'ink' ? 'ink' : 'classic'
}

export function applyUiStyle(style: UiStyle) {
  if (typeof document === 'undefined') return
  if (style === 'ink') document.documentElement.dataset.ui = 'ink'
  else delete document.documentElement.dataset.ui
}

export function inkUi(): boolean {
  return typeof document !== 'undefined' && document.documentElement?.dataset?.ui === 'ink'
}
