import { cloneElement, useMemo, type CSSProperties, type KeyboardEvent, type ReactElement, type ReactNode } from 'react'
import { folderPaths, setCollapsed, setFileViewMode, toggleFolder, treeRows, useCollapsed, useFileViewMode } from '../fileTree'
import { Icon } from './Icon'

export interface FileRowOptions {
  /** Indent level in the tree; 0 in the flat list. */
  depth: number
  /** In the tree: the file name only, since its folders are the rows above. */
  tree: boolean
}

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
  more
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
}) {
  const mode = useFileViewMode()
  const flipped = useCollapsed(id)
  const rows = useMemo(() => (mode === 'tree' ? treeRows(items, pathOf, flipped, startCollapsed, openAll) : null), [mode, items, pathOf, flipped, startCollapsed, openAll])
  const tail = (total: number) => (total > maxRows && more ? <li className="muted pad tree-more">{more(total - maxRows)}</li> : null)

  if (!rows) {
    return (
      <ul className={`file-list ${className}`} aria-label={label} onKeyDown={moveFocus}>
        {items.slice(0, maxRows).map((item) => cloneElement(renderFile(item, { depth: 0, tree: false }), { key: keyOf(item) }))}
        {tail(items.length)}
      </ul>
    )
  }

  const below = (path: string) => folderPaths(items, pathOf).filter((p) => p.startsWith(`${path}/`))
  return (
    <ul className={`file-list tree ${className}`} role="tree" aria-label={label} onKeyDown={moveFocus}>
      {rows.slice(0, maxRows).map((row) => {
        const style = { '--depth': row.depth } as CSSProperties
        if (row.kind === 'file')
          return cloneElement(renderFile(row.item, { depth: row.depth, tree: true }), { key: keyOf(row.item), style, role: 'treeitem', 'aria-level': row.depth + 1 } as Record<string, unknown>)
        const toggle = (open: boolean, all = false) => toggleFolder(id, row.path, open, all ? below(row.path) : [], startCollapsed)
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
      {tail(rows.length)}
    </ul>
  )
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
