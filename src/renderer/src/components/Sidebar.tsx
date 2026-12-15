import { useMemo, useState } from 'react'
import type { Branch } from '../../../shared/api'
import { switchUndo, useStore } from '../store'
import { dragBranch, dropOnBranch } from './BranchDrop'
import { ContextMenu } from './ContextMenu'

interface MenuState {
  branch: Branch
  x: number
  y: number
  /** Element to give focus back to when the menu closes. */
  returnFocus: HTMLElement | null
}

export function Sidebar() {
  const branches = useStore((s) => s.branches)
  const busy = useStore((s) => s.busy)
  const status = useStore((s) => s.status)
  const { run, mergeBranch, openBranchDialog, openCompare } = useStore.getState()
  const [menu, setMenu] = useState<MenuState | null>(null)

  const { local, remotes } = useMemo(() => {
    const local = branches.filter((b) => !b.remote)
    const remotes = new Map<string, Branch[]>()
    for (const b of branches.filter((b) => b.remote)) {
      const remote = b.name.split('/')[0]
      remotes.set(remote, [...(remotes.get(remote) ?? []), b])
    }
    return { local, remotes }
  }, [branches])

  const current = status?.branch.head ?? 'HEAD'

  const checkout = (b: Branch) => {
    if (b.current || busy) return
    void run(`Switching to ${b.name}`, (id) => window.api.checkout(id, b.name, b.remote), switchUndo(`switch to ${b.name}`))
  }

  const merge = (b: Branch) => {
    if (!confirm(`Merge "${b.name}" into "${current}"?`)) return
    void mergeBranch(b.name)
  }

  const openMenu = (b: Branch, x: number, y: number, from: HTMLElement) =>
    setMenu({ branch: b, x, y, returnFocus: from })

  const row = (b: Branch, label: string) => (
    <li key={b.name} className="branch-row">
      <button
        className={`branch ${b.current ? 'current' : ''}`}
        {...dragBranch(b)}
        {...dropOnBranch(b)}
        onDoubleClick={() => checkout(b)}
        onKeyDown={(e) => {
          if (busy) return
          if (e.key === 'F2' && !b.remote) {
            e.preventDefault()
            openBranchDialog('renameBranch', b)
          } else if (e.key === 'Delete' && !b.current) {
            e.preventDefault()
            openBranchDialog('deleteBranch', b)
          }
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          openMenu(b, e.clientX, e.clientY, e.currentTarget)
        }}
        title={
          b.current
            ? 'Current branch. Drag onto another branch to merge or rebase. Right-click for more (F2 renames).'
            : `Double-click to check out ${b.name}. Drag onto another branch to merge or rebase. Right-click for more (F2 renames, Delete deletes).`
        }
      >
        <span className="branch-dot" aria-hidden />
        <span className="branch-label">{label}</span>
        {b.upstream && !b.remote && (
          // Same name on the remote: just say which remote ("→ origin").
          <span className="muted branch-upstream" title={`Tracks ${b.upstream}`}>
            → {b.upstream.endsWith(`/${b.name}`) ? b.upstream.slice(0, -b.name.length - 1) : b.upstream}
          </span>
        )}
      </button>
      <button
        className="branch-more"
        aria-label={`Actions for ${b.name}`}
        aria-haspopup="menu"
        aria-expanded={menu?.branch.name === b.name && menu.branch.remote === b.remote}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect()
          openMenu(b, r.left, r.bottom, e.currentTarget)
        }}
      >
        ⋯
      </button>
    </li>
  )

  const mergeBlocked = status?.operation
    ? `Finish the ${status.operation.kind} first`
    : status?.files.some((f) => f.conflicted)
      ? 'Resolve conflicts first'
      : null

  return (
    <aside className="sidebar">
      <section>
        <h3>Local branches</h3>
        <ul>
          {local.map((b) => row(b, b.name))}
          {local.length === 0 && <li className="muted pad">No commits yet</li>}
        </ul>
      </section>
      {[...remotes].map(([remote, list]) => (
        <section key={remote}>
          <h3>Remote · {remote}</h3>
          <ul>{list.map((b) => row(b, b.name.slice(remote.length + 1)))}</ul>
        </section>
      ))}

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label={`Actions for ${menu.branch.name}`}
          onClose={() => {
            menu.returnFocus?.focus()
            setMenu(null)
          }}
          items={[
            {
              label: menu.branch.current ? 'Checked out' : 'Check out',
              disabled: menu.branch.current || !!busy,
              onSelect: () => checkout(menu.branch)
            },
            {
              label: `Merge into ${current}`,
              hint: menu.branch.current ? 'This is the current branch' : (mergeBlocked ?? undefined),
              disabled: menu.branch.current || !!mergeBlocked || !!busy,
              onSelect: () => merge(menu.branch)
            },
            {
              label: `Rebase ${current} onto ${menu.branch.name}…`,
              hint: menu.branch.current
                ? 'This is the current branch'
                : !status?.branch.head
                  ? 'Check out a branch first'
                  : (mergeBlocked ?? undefined),
              disabled: menu.branch.current || !status?.branch.head || !!mergeBlocked || !!busy,
              onSelect: () => openBranchDialog('rebase', menu.branch)
            },
            {
              label: `Compare with ${current}`,
              hint: menu.branch.current ? 'This is the current branch' : undefined,
              disabled: menu.branch.current || !status?.branch.oid,
              onSelect: () => openCompare(status?.branch.head ?? 'HEAD', menu.branch.name)
            },
            ...(menu.branch.remote
              ? [
                  {
                    label: `Delete from ${menu.branch.name.split('/')[0]}…`,
                    hint: 'Deletes the branch on the remote',
                    disabled: !!busy,
                    onSelect: () => openBranchDialog('deleteBranch', menu.branch)
                  }
                ]
              : [
                  {
                    label: 'Rename…',
                    hint: 'F2',
                    disabled: !!busy,
                    onSelect: () => openBranchDialog('renameBranch', menu.branch)
                  },
                  {
                    label: 'Delete…',
                    hint: menu.branch.current ? 'Checked out: switch branches first' : 'Del',
                    disabled: menu.branch.current || !!busy,
                    onSelect: () => openBranchDialog('deleteBranch', menu.branch)
                  }
                ])
          ]}
        />
      )}
    </aside>
  )
}
