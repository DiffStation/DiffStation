import { useRef, useState, type DragEvent } from 'react'
import { shortcut } from '../keys'
import { useStore } from '../store'
import { ContextMenu, type MenuItem } from './ContextMenu'
import { Icon } from './Icon'

const DRAG_TYPE = 'application/x-diffstation-tab'

interface Menu {
  x: number
  y: number
  from: HTMLElement
  /** The tab right-clicked; none: the + menu. */
  tab: string | null
}

/**
 * One tab per open repository, above the toolbar. Click to switch, × or middle-click to close,
 * drag to reorder, + to open another; Ctrl+Tab and Ctrl+Shift+Tab go through them.
 */
export function RepoTabs() {
  const tabs = useStore((s) => s.tabs)
  const repos = useStore((s) => s.repos)
  const repoId = useStore((s) => s.repoId)
  const changed = useStore((s) => s.status?.files.length ?? 0)
  const { selectRepo, closeTab, moveTab, addRepo, setDialog } = useStore.getState()
  const [menu, setMenu] = useState<Menu | null>(null)
  // Where a dragged tab would land: before the tab at this index.
  const [dropAt, setDropAt] = useState<number | null>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const open = tabs.map((id) => repos.find((r) => r.id === id)).filter((r) => r !== undefined)
  const closed = repos.filter((r) => !tabs.includes(r.id))

  const indexAt = (e: DragEvent) => {
    const els = [...(listRef.current?.querySelectorAll<HTMLElement>('.repo-tab') ?? [])]
    const i = els.findIndex((el) => {
      const r = el.getBoundingClientRect()
      return e.clientX < r.left + r.width / 2
    })
    return i < 0 ? els.length : i
  }

  const plusItems = (): MenuItem[] => [
    ...closed.map((r, i) => ({ label: r.name, hint: r.path, separator: i === 0, onSelect: () => void selectRepo(r.id) })),
    { label: 'Add a local repository…', separator: closed.length > 0, onSelect: () => void addRepo('add') },
    { label: 'Clone a repository…', onSelect: () => setDialog('clone') },
    { label: 'Create a new repository…', onSelect: () => void addRepo('init') }
  ]

  const tabItems = (id: string): MenuItem[] => {
    const at = tabs.indexOf(id)
    const repo = repos.find((r) => r.id === id)
    return [
      { label: 'Close tab', onSelect: () => void closeTab(id) },
      {
        label: 'Close other tabs',
        disabled: tabs.length < 2,
        onSelect: async () => {
          if (useStore.getState().repoId !== id) await selectRepo(id)
          for (const t of tabs) if (t !== id) await closeTab(t)
        }
      },
      {
        label: 'Close tabs to the right',
        disabled: at === tabs.length - 1,
        onSelect: async () => {
          const right = tabs.slice(at + 1)
          if (right.includes(useStore.getState().repoId ?? '')) await selectRepo(id)
          for (const t of right) await closeTab(t)
        }
      },
      { label: 'Copy path', separator: true, hint: repo?.path, onSelect: () => void navigator.clipboard.writeText(repo?.path ?? '') },
      { label: 'Open folder', onSelect: () => void window.api.openInFileManager(id) }
    ]
  }

  return (
    <div className="repo-tabs">
      <div
        className="repo-tab-list"
        role="tablist"
        aria-label="Open repositories"
        ref={listRef}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes(DRAG_TYPE)) return
          e.preventDefault()
          e.dataTransfer.dropEffect = 'move'
          setDropAt(indexAt(e))
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropAt(null)
        }}
        onDrop={(e) => {
          const id = e.dataTransfer.getData(DRAG_TYPE)
          if (!id) return
          e.preventDefault()
          const to = indexAt(e)
          const from = tabs.indexOf(id)
          // Dropping after itself: its own place doesn't count once it is taken out.
          moveTab(id, from >= 0 && from < to ? to - 1 : to)
          setDropAt(null)
        }}
      >
        {open.map((r, i) => {
          const active = r.id === repoId
          return (
            <div
              key={r.id}
              className={`repo-tab ${active ? 'active' : ''} ${dropAt === i ? 'drop-before' : ''} ${dropAt === open.length && i === open.length - 1 ? 'drop-after' : ''}`}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData(DRAG_TYPE, r.id)
                e.dataTransfer.effectAllowed = 'move'
              }}
              onDragEnd={() => setDropAt(null)}
              onAuxClick={(e) => {
                if (e.button === 1) {
                  e.preventDefault()
                  void closeTab(r.id)
                }
              }}
              onMouseDown={(e) => {
                // No autoscroll cursor on middle-click.
                if (e.button === 1) e.preventDefault()
              }}
              onContextMenu={(e) => {
                e.preventDefault()
                setMenu({ x: e.clientX, y: e.clientY, from: e.currentTarget.querySelector('button') ?? e.currentTarget, tab: r.id })
              }}
            >
              <button
                className="repo-tab-main"
                role="tab"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                title={r.path}
                onClick={() => !active && void selectRepo(r.id)}
                onKeyDown={(e) => {
                  const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
                  if (step) {
                    e.preventDefault()
                    const next = open[(i + step + open.length) % open.length]
                    void selectRepo(next.id).then(() =>
                      listRef.current?.querySelectorAll<HTMLElement>('.repo-tab-main')[open.indexOf(next)]?.focus()
                    )
                  } else if (e.key === 'Delete') {
                    e.preventDefault()
                    void closeTab(r.id)
                  }
                }}
              >
                <Icon name="repo" size={14} />
                <span className="repo-tab-name">{r.name}</span>
                {active && changed > 0 && (
                  <span className="repo-tab-dot" title={`${changed} uncommitted ${changed === 1 ? 'change' : 'changes'}`} />
                )}
              </button>
              <button
                className="repo-tab-close"
                aria-label={`Close ${r.name}`}
                title="Close tab (middle-click also closes)"
                tabIndex={-1}
                onClick={() => void closeTab(r.id)}
              >
                <Icon name="close" size={12} />
              </button>
            </div>
          )
        })}
      </div>
      <button
        className="repo-tab-add"
        aria-label="Open a repository in a new tab"
        aria-haspopup="menu"
        aria-expanded={menu?.tab === null}
        title={`Open a repository in a new tab (${shortcut('Ctrl+Tab')} switches tabs)`}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect()
          setMenu({ x: r.left, y: r.bottom + 2, from: e.currentTarget, tab: null })
        }}
      >
        <Icon name="plus" size={14} />
      </button>

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label={menu.tab ? 'Tab actions' : 'Open a repository'}
          onClose={() => {
            menu.from.focus()
            setMenu(null)
          }}
          items={menu.tab ? tabItems(menu.tab) : plusItems()}
        />
      )}
    </div>
  )
}
