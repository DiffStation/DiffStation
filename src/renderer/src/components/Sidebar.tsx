import { useMemo, useState, type ReactNode } from 'react'
import type { Branch } from '../../../shared/api'
import { pullTerms } from '../../../shared/hosting'
import { openView } from '../commands'
import { capitalize, repoHost } from '../githubHosts'
import { shortcut } from '../keys'
import { switchUndo, useStore, type View } from '../store'
import { dragBranch, dropOnBranch } from './BranchDrop'
import { ContextMenu } from './ContextMenu'
import { Icon, type IconName } from './Icon'

const FOLD_KEY = 'gitdesk.sidebar.folded'
const loadFolded = (): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem(FOLD_KEY) ?? '[]')
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []
  } catch {
    return []
  }
}

/** A section of the left panel that folds away; which ones are folded is remembered. */
function Section({
  id,
  title,
  icon,
  count,
  folded,
  onToggle,
  children
}: {
  id: string
  title: string
  icon: IconName
  count?: number
  folded: boolean
  onToggle: (id: string) => void
  children: ReactNode
}) {
  return (
    <section className={`side-section ${folded ? 'folded' : ''}`}>
      <h3>
        <button className="side-section-head" aria-expanded={!folded} onClick={() => onToggle(id)}>
          <Icon name="chevron" size={12} className="side-chevron" />
          <Icon name={icon} size={14} />
          <span className="side-section-title">{title}</span>
          {count !== undefined && <span className="side-count">{count}</span>}
        </button>
      </h3>
      {!folded && children}
    </section>
  )
}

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
  const view = useStore((s) => s.view)
  const commits = useStore((s) => s.commits)
  const stashes = useStore((s) => s.stashes)
  const selection = useStore((s) => s.selection)
  const pullsTitle = useStore((s) => capitalize(pullTerms(repoHost(s.remotes).kind).many))
  const openPulls = useStore((s) => (s.pulls.filter === 'open' ? (s.pulls.list?.pulls.length ?? 0) : 0))
  const openIssues = useStore((s) => (s.issues.filter === 'open' ? (s.issues.list?.issues.length ?? 0) : 0))
  const { run, mergeBranch, openBranchDialog, openCompare, setView, select } = useStore.getState()
  const [menu, setMenu] = useState<MenuState | null>(null)
  const [folded, setFolded] = useState<string[]>(loadFolded)
  const toggle = (id: string) =>
    setFolded((f) => {
      const next = f.includes(id) ? f.filter((x) => x !== id) : [...f, id]
      localStorage.setItem(FOLD_KEY, JSON.stringify(next))
      return next
    })

  // Tags on the loaded commits, newest first.
  const tags = useMemo(
    () => commits.flatMap((c) => c.refs.filter((r) => r.startsWith('tag: ')).map((r) => ({ name: r.slice(5), sha: c.sha }))),
    [commits]
  )
  const changed = status?.files.length ?? 0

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

  const navItem = (id: View, icon: IconName, label: string, count: number | undefined, keys: string) => (
    <button
      key={id}
      className={`side-nav-item ${view === id ? 'active' : ''}`}
      aria-current={view === id ? 'page' : undefined}
      title={`${label} (${shortcut(keys)})`}
      onClick={() => openView(id)}
    >
      <Icon name={icon} />
      <span>{label}</span>
      {count !== undefined && <span className="side-count">{count}</span>}
    </button>
  )

  const mergeBlocked = status?.operation
    ? `Finish the ${status.operation.kind} first`
    : status?.files.some((f) => f.conflicted)
      ? 'Resolve conflicts first'
      : null

  return (
    <aside className="sidebar">
      <nav className="side-nav" aria-label="View">
        {navItem('changes', 'changes', 'Changes', changed || undefined, 'Mod+1')}
        {navItem('history', 'graph', 'History', undefined, 'Mod+2')}
        {navItem('files', 'files', 'Files', undefined, 'Mod+3')}
        {navItem('stashes', 'stash', 'Stashes', stashes.length || undefined, 'Mod+4')}
        {navItem('compare', 'compare', 'Compare', undefined, 'Mod+5')}
        {navItem('pulls', 'pull_request', pullsTitle, openPulls || undefined, 'Mod+6')}
        {navItem('issues', 'issue', 'Issues', openIssues || undefined, 'Mod+7')}
      </nav>
      <Section id="local" title="Local" icon="branch" count={local.length} folded={folded.includes('local')} onToggle={toggle}>
        <ul>
          {local.map((b) => row(b, b.name))}
          {local.length === 0 && <li className="muted pad">No commits yet</li>}
        </ul>
      </Section>
      {[...remotes].map(([remote, list]) => (
        <Section
          key={remote}
          id={`remote:${remote}`}
          title={remote}
          icon="cloud"
          count={list.filter((b) => !b.name.endsWith('/HEAD')).length}
          folded={folded.includes(`remote:${remote}`)}
          onToggle={toggle}
        >
          <ul>{list.map((b) => row(b, b.name.slice(remote.length + 1)))}</ul>
        </Section>
      ))}
      {stashes.length > 0 && (
        <Section id="stashes" title="Stashes" icon="stash" count={stashes.length} folded={folded.includes('stashes')} onToggle={toggle}>
          <ul>
            {stashes.map((st) => (
              <li key={st.sha} className="branch-row">
                <button
                  className={`branch side-item ${view === 'stashes' && selection?.kind === 'stash' && selection.sha === st.sha ? 'current' : ''}`}
                  title={`stash@{${st.index}}${st.branch ? ` on ${st.branch}` : ''}: open in Stashes`}
                  onClick={() => {
                    setView('stashes')
                    select({ kind: 'stash', index: st.index, sha: st.sha })
                  }}
                >
                  <Icon name="stash" size={12} />
                  <span className="branch-label">{st.message || `stash@{${st.index}}`}</span>
                </button>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {tags.length > 0 && (
        <Section id="tags" title="Tags" icon="tag" count={tags.length} folded={folded.includes('tags')} onToggle={toggle}>
          <ul>
            {tags.map((t) => (
              <li key={t.name} className="branch-row">
                <button
                  className={`branch side-item ${view === 'history' && selection?.kind === 'commit' && selection.sha === t.sha ? 'current' : ''}`}
                  title={`${t.name} (${t.sha.slice(0, 7)}): show the commit`}
                  onClick={() => {
                    setView('history')
                    select({ kind: 'commit', sha: t.sha })
                  }}
                >
                  <Icon name="tag" size={12} />
                  <span className="branch-label">{t.name}</span>
                </button>
              </li>
            ))}
          </ul>
        </Section>
      )}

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
