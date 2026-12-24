export const WINDOW_ZOOM_OPTIONS = [90, 100, 110, 125, 150, 175, 200].map(value => ({
  value, label: `${value}%`,
}))

export function windowZoomFactor(value: unknown): number {
  return (WINDOW_ZOOM_OPTIONS.find(option => option.value === value)?.value ?? 100) / 100
}
