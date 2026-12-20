// Keyboard shortcuts: how they are written on screen (Ctrl+ on Windows and Linux, ⌘ on macOS).

export const isMac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform)

/** "Mod+Shift+P" → "Ctrl+Shift+P" (or "⌘⇧P" on macOS). */
export function shortcut(keys: string): string {
  if (!isMac) return keys.replace(/Mod\+/g, 'Ctrl+')
  return keys.replace(/Mod\+/g, '⌘').replace(/Shift\+/g, '⇧').replace(/Alt\+/g, '⌥')
}

/** Typing in a field: single-key and Ctrl+Z-style shortcuts belong to the field there. */
export function isTyping(target: EventTarget | null): boolean {
  const t = target as HTMLElement | null
  return !!t?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable=false])')
}

/** The views in toolbar order; Mod+1 … Mod+7 open them. */
export const VIEW_KEYS = ['changes', 'history', 'files', 'stashes', 'compare', 'pulls', 'issues'] as const

export interface ShortcutInfo {
  keys: string
  what: string
}

/** Every app-wide shortcut, for the shortcuts list. */
export const SHORTCUTS: { group: string; items: ShortcutInfo[] }[] = [
  {
    group: 'General',
    items: [
      { keys: 'Mod+Shift+P', what: 'Command palette (also Mod+K or F1)' },
      { keys: 'Mod+/', what: 'Keyboard shortcuts' },
      { keys: 'Mod+,', what: 'Settings' },
      { keys: 'F5', what: 'Refresh' }
    ]
  },
  {
    group: 'Tabs',
    items: [
      { keys: 'Ctrl+Tab', what: 'Next repository tab' },
      { keys: 'Ctrl+Shift+Tab', what: 'Previous repository tab' },
      { keys: 'Delete', what: 'Close the focused tab (middle-click also closes)' }
    ]
  },
  {
    group: 'Views',
    items: [
      { keys: 'Mod+1', what: 'Changes' },
      { keys: 'Mod+2', what: 'History' },
      { keys: 'Mod+3', what: 'Files' },
      { keys: 'Mod+4', what: 'Stashes' },
      { keys: 'Mod+5', what: 'Compare' },
      { keys: 'Mod+6', what: 'Pull requests' },
      { keys: 'Mod+7', what: 'Issues' }
    ]
  },
  {
    group: 'Repository',
    items: [
      { keys: 'Mod+Z', what: 'Undo the last action' },
      { keys: 'Mod+Shift+Z', what: 'Redo (also Mod+Y)' },
      { keys: 'Mod+Shift+N', what: 'New branch' },
      { keys: 'Mod+Enter', what: 'Commit (in the description field)' },
      { keys: 'Mod+F', what: 'Search history' }
    ]
  },
  {
    group: 'Terminal',
    items: [
      { keys: 'Ctrl+`', what: 'Show or hide the terminal' },
      { keys: 'Ctrl+Shift+`', what: 'New terminal' },
      { keys: 'Ctrl+C', what: 'Copy the selection (without one: interrupt)' },
      { keys: 'Mod+V', what: 'Paste' }
    ]
  },
  {
    group: 'Lists and diffs',
    items: [
      { keys: 'F2', what: 'Rename the focused branch' },
      { keys: 'Delete', what: 'Delete the focused branch' },
      { keys: 'Shift+↑ / Shift+↓', what: 'Select changed lines in a diff (Mod+click adds more)' },
      { keys: 'Enter', what: 'Stage or unstage the selected lines' },
      { keys: 'N / P', what: 'Next / previous hunk in a diff' },
      { keys: 'Mod+F', what: 'Find in the diff (when it has focus)' },
      { keys: 'F7 / Shift+F7', what: 'Next / previous conflict (merge editor)' },
      { keys: 'Mod+S', what: 'Save the result and mark it resolved (merge editor)' },
      { keys: 'Alt+↑ / Alt+↓', what: 'Move a commit (history editor)' },
      { keys: 'P R S F D', what: 'Pick, reword, squash, fixup, drop (history editor)' }
    ]
  }
]
