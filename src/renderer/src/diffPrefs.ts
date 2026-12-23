// How diffs are shown (inline or side by side, line wrapping): remembered on this computer,
// the same in every diff pane.
import { useSyncExternalStore } from 'react'

export interface DiffPrefs {
  layout: 'inline' | 'split'
  wrap: boolean
}

const KEY = 'diffstation.diff'
const listeners = new Set<() => void>()

function load(): DiffPrefs {
  try {
    const p = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    return { layout: p.layout === 'split' ? 'split' : 'inline', wrap: p.wrap === true }
  } catch {
    return { layout: 'inline', wrap: false }
  }
}

let prefs = load()

export function getDiffPrefs(): DiffPrefs {
  return prefs
}

export function setDiffPrefs(change: Partial<DiffPrefs>): void {
  prefs = { ...prefs, ...change }
  localStorage.setItem(KEY, JSON.stringify(prefs))
  for (const l of listeners) l()
}

export function useDiffPrefs(): DiffPrefs {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => prefs
  )
}
