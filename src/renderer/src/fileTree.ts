import { useSyncExternalStore } from 'react'

/** Changed files as a flat list of paths, or as a folder tree. One choice for every file list. */
export type FileViewMode = 'list' | 'tree'

export type TreeRow<T> =
  | { kind: 'folder'; path: string; name: string; depth: number; items: T[]; open: boolean }
  | { kind: 'file'; item: T; path: string; name: string; depth: number }

interface Dir<T> {
  dirs: Map<string, Dir<T>>
  files: { name: string; path: string; item: T }[]
}

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

/** The visible rows of a tree: folders first, then files, by name. A folder holding only one
 *  folder is shown as one row ("src/main/git"), as most editors do. Collapsed folders' contents
 *  are left out. `flipped` holds the folders the user opened or closed against the default
 *  (open, or closed when startCollapsed); openAll shows every folder open (while filtering). */
export function treeRows<T>(items: T[], pathOf: (t: T) => string, flipped: ReadonlySet<string>, startCollapsed = false, openAll = false): TreeRow<T>[] {
  const root: Dir<T> = { dirs: new Map(), files: [] }
  for (const item of items) {
    const path = pathOf(item)
    const parts = path.split('/')
    let dir = root
    for (const part of parts.slice(0, -1)) {
      let next = dir.dirs.get(part)
      if (!next) dir.dirs.set(part, (next = { dirs: new Map(), files: [] }))
      dir = next
    }
    dir.files.push({ name: parts.at(-1) ?? path, path, item })
  }
  const all = (d: Dir<T>): T[] => [...[...d.dirs.values()].flatMap(all), ...d.files.map((f) => f.item)]
  const rows: TreeRow<T>[] = []
  const walk = (dir: Dir<T>, prefix: string, depth: number) => {
    for (const [first, start] of [...dir.dirs].sort((a, b) => byName.compare(a[0], b[0]))) {
      let name = first
      let sub = start
      while (sub.files.length === 0 && sub.dirs.size === 1) {
        const [[n, d]] = sub.dirs
        name += `/${n}`
        sub = d
      }
      const path = prefix + name
      const open = openAll || (startCollapsed ? flipped.has(path) : !flipped.has(path))
      rows.push({ kind: 'folder', path, name, depth, items: all(sub), open })
      if (open) walk(sub, `${path}/`, depth + 1)
    }
    for (const f of [...dir.files].sort((a, b) => byName.compare(a.name, b.name))) {
      rows.push({ kind: 'file', item: f.item, path: f.path, name: f.name, depth })
    }
  }
  walk(root, '', 0)
  return rows
}

/** Every folder row's path, collapsed or not (for "Collapse all"). */
export function folderPaths<T>(items: T[], pathOf: (t: T) => string): string[] {
  return treeRows(items, pathOf, new Set())
    .filter((r) => r.kind === 'folder')
    .map((r) => r.path)
}

// ---- Remembered choices (this computer only) ----

const MODE_KEY = 'diffstation.fileView'
const COLLAPSED_KEY = 'diffstation.fileTree.collapsed'
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((l) => l())
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}

function load<V>(key: string, fallback: V): V {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as V) : fallback
  } catch {
    return fallback
  }
}
function save(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Storage full or unavailable: the choice lasts until the window closes.
  }
}

// Folder tree unless the user picked the flat list.
let mode: FileViewMode = load<string>(MODE_KEY, 'tree') === 'list' ? 'list' : 'tree'
/** Folders flipped from their default state, per list ("changes-unstaged", "commit", …). */
const stored = load<Record<string, string[]>>(COLLAPSED_KEY, {})
const collapsed = new Map<string, ReadonlySet<string>>(
  Object.entries(stored && typeof stored === 'object' ? stored : {}).map(([k, v]) => [k, new Set(Array.isArray(v) ? v.filter((p) => typeof p === 'string') : [])])
)
const EMPTY: ReadonlySet<string> = new Set()

export function getFileViewMode(): FileViewMode {
  return mode
}
export function setFileViewMode(next: FileViewMode): void {
  if (next === mode) return
  mode = next
  save(MODE_KEY, mode)
  notify()
}
export function useFileViewMode(): FileViewMode {
  return useSyncExternalStore(subscribe, getFileViewMode)
}

export function getCollapsed(id: string): ReadonlySet<string> {
  return collapsed.get(id) ?? EMPTY
}
export function setCollapsed(id: string, paths: Iterable<string>): void {
  const set = new Set(paths)
  // Keep the newest few thousand: folders of old commits shouldn't pile up forever.
  collapsed.set(id, new Set([...set].slice(-5000)))
  save(COLLAPSED_KEY, Object.fromEntries([...collapsed].map(([k, v]) => [k, [...v]])))
  notify()
}
export function toggleFolder(id: string, path: string, open: boolean, below: string[] = [], startCollapsed = false): void {
  const set = new Set(getCollapsed(id))
  for (const p of [path, ...below]) {
    if (open === startCollapsed) set.add(p)
    else set.delete(p)
  }
  setCollapsed(id, set)
}
export function useCollapsed(id: string): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, () => getCollapsed(id))
}
