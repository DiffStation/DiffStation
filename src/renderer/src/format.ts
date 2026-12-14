import type { ChangeCode } from '../../shared/api'

const units: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 24 * 3600],
  ['month', 30 * 24 * 3600],
  ['week', 7 * 24 * 3600],
  ['day', 24 * 3600],
  ['hour', 3600],
  ['minute', 60]
]
const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })

export function relativeTime(ms: number): string {
  const seconds = (ms - Date.now()) / 1000
  for (const [unit, size] of units) {
    if (Math.abs(seconds) >= size) return rtf.format(Math.round(seconds / size), unit)
  }
  return 'just now'
}

export const CHANGE_LABELS: Record<ChangeCode, { label: string; cls: string }> = {
  M: { label: 'Modified', cls: 'mod' },
  T: { label: 'Type changed', cls: 'mod' },
  A: { label: 'Added', cls: 'add' },
  '?': { label: 'New (untracked)', cls: 'add' },
  D: { label: 'Deleted', cls: 'del' },
  R: { label: 'Renamed', cls: 'ren' },
  C: { label: 'Copied', cls: 'ren' },
  U: { label: 'Conflict', cls: 'conf' }
}
