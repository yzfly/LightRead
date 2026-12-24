/** Format an instant for the author in a stable, unambiguous Beijing time. */
export function formatBeijingDateTime(value: number | string | Date | undefined): string {
  if (value === undefined) return '未知'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '未知'
  const parts = Object.fromEntries(new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date).map(({ type, value: part }) => [type, part]))
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}（北京时间）`
}
