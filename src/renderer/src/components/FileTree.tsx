import { cloneElement, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactElement, type ReactNode, type RefObject } from 'react'
import { folderPaths, setCollapsed, setFileViewMode, toggleFolder, treeRows, useCollapsed, useFileViewMode } from '../fileTree'
import { Icon } from './Icon'
import { isCad } from './cadFiles'

export interface FileRowOptions {
  /** Indent level in the tree; 0 in the flat list. */
  depth: number
  /** In the tree: the file name only, since its folders are the rows above. */
  tree: boolean
}

/** Longer lists draw only the rows on screen (and a few around them). */
const WINDOW_FROM = 300
const OVERSCAN = 30
const GUESS_ROW_H = 28

/** Where each row starts (and, last, where the list ends), from the heights of file and folder rows. */
function rowOffsets(count: number, folderAt: ((i: number) => boolean) | null, fileH: number, folderH: number): Float64Array {
  const at = new Float64Array(count + 1)
  for (let i = 0; i < count; i++) at[i + 1] = at[i] + (folderAt?.(i) ? folderH : fileH)
  return at
}

/** The first row that ends below `y`. */
function rowAt(offsets: Float64Array, y: number): number {
  let lo = 0
  let hi = offsets.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (offsets[mid + 1] <= y) lo = mid + 1
    else hi = mid
  }
  return lo
}

/**
 * The rows of a list that are on screen, from where the list is and what clips it (its own
 * scrolling or any ancestor's), and where each row starts. File and folder rows are measured
 * apart, since they need not be the same height. Off below `WINDOW_FROM` rows: every row drawn.
 */
function useRowWindow(
  ref: RefObject<HTMLUListElement | null>,
  count: number,
  folderAt: ((i: number) => boolean) | null
): { on: boolean; first: number; last: number; offsets: Float64Array | null } {
  const on = count > WINDOW_FROM
  const [win, setWin] = useState({ first: 0, last: Math.min(count, 100), fileH: GUESS_ROW_H, folderH: GUESS_ROW_H })
  const offsets = useMemo(() => (on ? rowOffsets(count, folderAt, win.fileH, win.folderH) : null), [on, count, folderAt, win.fileH, win.folderH])
  const current = useRef({ offsets, folderAt, fileH: win.fileH, folderH: win.folderH })
  current.current = { offsets, folderAt, fileH: win.fileH, folderH: win.folderH }
  useLayoutEffect(() => {
    const ul = ref.current
    if (!on || !ul) return
    let frame = 0
    const update = () => {
      frame = 0
      const start = ul.firstElementChild?.getBoundingClientRect().top ?? ul.getBoundingClientRect().top
      let clipTop = 0
      let clipBottom = window.innerHeight
      for (let el: HTMLElement | null = ul; el; el = el.parentElement) {
        if (getComputedStyle(el).overflowY === 'visible') continue
        const r = el.getBoundingClientRect()
        clipTop = Math.max(clipTop, r.top)
        clipBottom = Math.min(clipBottom, r.bottom)
      }
      const cur = current.current
      const height = (sel: string) => ul.querySelector(sel)?.getBoundingClientRect().height || 0
      const fileH = height(':scope > li.file:not(.tree-folder)') || cur.fileH
      const folderH = height(':scope > li.tree-folder') || cur.folderH
      const at = fileH === cur.fileH && folderH === cur.folderH && cur.offsets ? cur.offsets : rowOffsets(count, cur.folderAt, fileH, folderH)
      const first = Math.max(0, rowAt(at, clipTop - start) - OVERSCAN)
      const last = Math.max(first, Math.min(count, rowAt(at, clipBottom - start) + 1 + OVERSCAN))
      setWin((w) => (w.first === first && w.last === last && w.fileH === fileH && w.folderH === folderH ? w : { first, last, fileH, folderH }))
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update)
    }
    update()
    document.addEventListener('scroll', schedule, true)
    window.addEventListener('resize', schedule)
    const observer = new ResizeObserver(schedule)
    observer.observe(ul)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('scroll', schedule, true)
      window.removeEventListener('resize', schedule)
      observer.disconnect()
    }
  }, [on, count, folderAt, ref])
  return on ? { on, first: Math.min(win.first, count), last: Math.min(win.last, count), offsets } : { on, first: 0, last: count, offsets: null }
}

/** Space for the rows not drawn above or below the ones that are. */
const spacer = (edge: 'above' | 'below', height: number) =>
  height > 0 ? <li key={edge} className="row-spacer" data-edge={edge} role="none" aria-hidden="true" style={{ height }} /> : null

/** A file list shown flat or as a folder tree (per the user's choice), with folders that
 *  expand (+) and collapse (−). The caller draws each file's row. */
export function FileTree<T>({
  id,
  items,
  pathOf,
  keyOf = pathOf,
  renderFile,
  folderActions,
  folderBadge,
  label,
  className = '',
  startCollapsed = false,
  openAll = false,
  maxRows = Infinity,
  more,
  orderRef
}: {
  /** Which list this is: its folders' open / closed state is remembered under it. */
  id: string
  items: T[]
  pathOf: (item: T) => string
  keyOf?: (item: T) => string
  /** One <li className="file"> per file (its key, indent and tree role are added here). */
  renderFile: (item: T, options: FileRowOptions) => ReactElement
  /** Buttons for a folder row (stage all in it, …), shown on hover like a file's. */
  folderActions?: (items: T[], path: string) => ReactNode
  /** Something to show on a folder row (e.g. that files in it have changes). */
  folderBadge?: (items: T[]) => ReactNode
  label: string
  className?: string
  /** Folders start closed (for long lists such as every file in the repository). */
  startCollapsed?: boolean
  /** Show every folder open, e.g. while a filter narrows the list. */
  openAll?: boolean
  /** Draw at most this many rows; `more` says how many are left out. */
  maxRows?: number
  more?: (hidden: number) => ReactNode
  /** Set to the files in the order they are listed (closed folders' files left out), e.g. for Shift+click ranges. */
  orderRef?: { current: T[] }
}) {
  // A 3D model among changed files: get its reader ready (it takes a moment to start) before it is
  // opened. Not for the list of every file in the repository (that starts closed).
  const hasModel = !startCollapsed && items.some((it) => isCad(pathOf(it)))
  useEffect(() => {
    if (hasModel) void import('./cadReader').then((m) => m.warmCadReader())
  }, [hasModel])
  const mode = useFileViewMode()
  const flipped = useCollapsed(id)
  const rows = useMemo(() => (mode === 'tree' ? treeRows(items, pathOf, flipped, startCollapsed, openAll) : null), [mode, items, pathOf, flipped, startCollapsed, openAll])
  const tail = (total: number) => (total > maxRows && more ? <li className="muted pad tree-more">{more(total - maxRows)}</li> : null)
  const listRef = useRef<HTMLUListElement>(null)
  const count = Math.min(rows ? rows.length : items.length, maxRows)
  const folderAt = useMemo(() => (rows ? (i: number) => rows[i].kind !== 'file' : null), [rows])
  const win = useRowWindow(listRef, count, folderAt)
  const above = win.offsets ? win.offsets[win.first] : 0
  const below = win.offsets ? win.offsets[count] - win.offsets[win.last] : 0
  const keys = moveFocusKeys(listRef, win.on)
  if (orderRef) orderRef.current = rows ? rows.flatMap((r) => (r.kind === 'file' ? [r.item] : [])) : items

  if (!rows) {
    return (
      <ul ref={listRef} className={`file-list ${className}`} aria-label={label} onKeyDown={keys}>
        {spacer('above', above)}
        {items.slice(win.first, win.last).map((item) => cloneElement(renderFile(item, { depth: 0, tree: false }), { key: keyOf(item) }))}
        {spacer('below', below)}
        {tail(items.length)}
      </ul>
    )
  }

  const inside = (path: string) => folderPaths(items, pathOf).filter((p) => p.startsWith(`${path}/`))
  return (
    <ul ref={listRef} className={`file-list tree ${className}`} role="tree" aria-label={label} onKeyDown={keys}>
      {spacer('above', above)}
      {rows.slice(win.first, win.last).map((row) => {
        const style = { '--depth': row.depth } as CSSProperties
        if (row.kind === 'file')
          return cloneElement(renderFile(row.item, { depth: row.depth, tree: true }), { key: keyOf(row.item), style, role: 'treeitem', 'aria-level': row.depth + 1 } as Record<string, unknown>)
        const toggle = (open: boolean, all = false) => toggleFolder(id, row.path, open, all ? inside(row.path) : [], startCollapsed)
        return (
          <li
            key={`dir:${row.path}`}
            className="file tree-folder"
            role="treeitem"
            aria-level={row.depth + 1}
            aria-expanded={row.open}
            style={style}
            data-folder={row.path}
          >
            <button
              type="button"
              className="file-main"
              title={`${row.path}/ · ${row.items.length} ${row.items.length === 1 ? 'file' : 'files'}${row.open ? '' : ' (collapsed)'} · Alt+click: all folders inside too`}
              aria-label={`${row.name}, folder, ${row.items.length} ${row.items.length === 1 ? 'file' : 'files'}`}
              onClick={(e) => toggle(!row.open, e.altKey)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowRight' && !row.open) {
                  e.preventDefault()
                  e.stopPropagation()
                  toggle(true)
                } else if (e.key === 'ArrowLeft' && row.open) {
                  e.preventDefault()
                  e.stopPropagation()
                  toggle(false)
                }
              }}
            >
              <Icon name={row.open ? 'minus-box' : 'plus-box'} className="tree-box" />
              <Icon name="folder" className="tree-folder-icon" />
              <span className="file-name">{row.name}</span>
              {folderBadge?.(row.items)}
              <span className="tree-count">{row.items.length}</span>
            </button>
            {folderActions && <span className="file-actions">{folderActions(row.items, row.path)}</span>}
          </li>
        )
      })}
      {spacer('below', below)}
      {tail(rows.length)}
    </ul>
  )
}

/**
 * Keys for moving between rows. In a list that draws only some rows, Home and End first scroll
 * to the first or last row, then focus it once it is drawn.
 */
function moveFocusKeys(ref: RefObject<HTMLUListElement | null>, windowed: boolean) {
  return (e: KeyboardEvent<HTMLUListElement>) => {
    const ul = ref.current
    if (!windowed || !ul || (e.key !== 'Home' && e.key !== 'End') || !(e.target as HTMLElement).matches('li > button:first-child')) {
      moveFocus(e)
      return
    }
    e.preventDefault()
    const edge = e.key === 'End' ? 'below' : 'above'
    ul.querySelector<HTMLElement>(`:scope > li[data-edge="${edge}"]`)?.scrollIntoView({ block: edge === 'below' ? 'end' : 'start' })
    let tries = 0
    const focus = () => {
      // Drawn once the space for rows left out on that side is gone.
      if (ul.querySelector(`:scope > li[data-edge="${edge}"]`) && tries++ < 10) {
        requestAnimationFrame(focus)
        return
      }
      const buttons = ul.querySelectorAll<HTMLButtonElement>(':scope > li > button:first-child')
      ;(edge === 'below' ? buttons[buttons.length - 1] : buttons[0])?.focus()
    }
    requestAnimationFrame(focus)
  }
}

/** ↑ / ↓ move between rows; ← on a file goes to its folder. */
function moveFocus(e: KeyboardEvent<HTMLUListElement>) {
  if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'Home', 'End'].includes(e.key)) return
  const target = e.target as HTMLElement
  const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>(':scope > li > button:first-child')]
  const at = buttons.indexOf(target as HTMLButtonElement)
  if (at < 0) return
  let next: HTMLButtonElement | undefined
  if (e.key === 'ArrowUp') next = buttons[at - 1]
  else if (e.key === 'ArrowDown') next = buttons[at + 1]
  else if (e.key === 'Home') next = buttons[0]
  else if (e.key === 'End') next = buttons.at(-1)
  else {
    // ←: the nearest row above with a smaller indent is the folder this row is in.
    const depth = (li: Element | null) => Number((li as HTMLElement | null)?.style.getPropertyValue('--depth') || 0)
    const mine = depth(target.parentElement)
    if (mine === 0) return
    for (let i = at - 1; i >= 0; i--) {
      if (depth(buttons[i].parentElement) < mine) {
        next = buttons[i]
        break
      }
    }
  }
  if (!next) return
  e.preventDefault()
  next.focus()
}

/** List / tree switch for a file list's header; in tree view also expand all / collapse all. */
export function FileViewSwitch<T>({ trees }: { trees?: { id: string; items: T[]; pathOf: (item: T) => string; startCollapsed?: boolean }[] }) {
  const mode = useFileViewMode()
  const anyFolders = trees?.some((t) => t.items.some((item) => t.pathOf(item).includes('/')))
  return (
    <span className="file-view-switch">
      {mode === 'tree' && trees && anyFolders && (
        <>
          <button type="button" className="ghost icon-only" title="Expand all folders" aria-label="Expand all folders" onClick={() => trees.forEach((t) => setCollapsed(t.id, t.startCollapsed ? folderPaths(t.items, t.pathOf) : []))}>
            <Icon name="plus-box" />
          </button>
          <button
            type="button"
            className="ghost icon-only"
            title="Collapse all folders"
            aria-label="Collapse all folders"
            onClick={() => trees.forEach((t) => setCollapsed(t.id, t.startCollapsed ? [] : folderPaths(t.items, t.pathOf)))}
          >
            <Icon name="minus-box" />
          </button>
        </>
      )}
      <span className="seg file-view-seg" role="radiogroup" aria-label="Show files as">
        <button type="button" role="radio" aria-checked={mode === 'list'} className={`ghost icon-only ${mode === 'list' ? 'active' : ''}`} title="Show files as a list" aria-label="List" onClick={() => setFileViewMode('list')}>
          <Icon name="list" />
        </button>
        <button type="button" role="radio" aria-checked={mode === 'tree'} className={`ghost icon-only ${mode === 'tree' ? 'active' : ''}`} title="Show files as a folder tree" aria-label="Tree" onClick={() => setFileViewMode('tree')}>
          <Icon name="tree" />
        </button>
      </span>
    </span>
  )
}
