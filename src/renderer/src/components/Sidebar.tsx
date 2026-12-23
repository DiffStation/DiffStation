import { useMemo, useState, type ReactNode } from 'react'
import type { Branch, RemoteInfo } from '../../../shared/api'
import { pullTerms } from '../../../shared/hosting'
import { openView } from '../commands'
import { capitalize, hostLabel, repoHost } from '../githubHosts'
import { shortcut } from '../keys'
import { switchUndo, useStore, type View } from '../store'
import { pushRemoteOf, splitRemoteBranch } from '../remoteNames'
import { dragBranch, dropOnBranch } from './BranchDrop'
import { confirmRemoveRemote } from './RemotesDialog'
import { ContextMenu } from './ContextMenu'
import { Icon, type IconName } from './Icon'

const FOLD_KEY = 'diffstation.sidebar.folded'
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
  action,
  children
}: {
  id: string
  title: string
  icon: IconName
  count?: number
  folded: boolean
  onToggle: (id: string) => void
  /** A button beside the title (e.g. +). */
  action?: ReactNode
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
        {action}
      </h3>
      {!folded && children}
    </section>
  )
}

interface RemoteMenuState {
  remote: RemoteInfo
  x: number
  y: number
  returnFocus: HTMLElement | null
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
  const remoteList = useStore((s) => s.remotes)
  const { run, mergeBranch, openBranchDialog, openCompare, setView, select, openRemotes, openUpstream, fetchRemote, pushToRemotes } = useStore.getState()
  const [menu, setMenu] = useState<MenuState | null>(null)
  const [remoteMenu, setRemoteMenu] = useState<RemoteMenuState | null>(null)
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

  // Every configured remote, fetched or not, then any remote branches left by a remote that is gone.
  const { local, remotes } = useMemo(() => {
    const local = branches.filter((b) => !b.remote)
    const names = (remoteList ?? []).map((r) => r.name)
    const remotes = new Map<string, Branch[]>(names.map((n) => [n, []]))
    for (const b of branches.filter((b) => b.remote)) {
      const remote = splitRemoteBranch(b.name, names)?.remote ?? b.name
      remotes.set(remote, [...(remotes.get(remote) ?? []), b])
    }
    return { local, remotes }
  }, [branches, remoteList])
  const pushTarget = pushRemoteOf(remoteList, status?.branch.upstream)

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
      <Section
        id="remotes"
        title="Remotes"
        icon="cloud"
        count={remotes.size}
        folded={folded.includes('remotes')}
        onToggle={toggle}
        action={
          <button className="side-section-action" aria-label="Add a remote" title="Add a remote" disabled={!!busy} onClick={() => openRemotes({ mode: 'add' })}>
            <Icon name="plus" size={13} />
          </button>
        }
      >
        <ul className="remote-groups">
          {remotes.size === 0 && (
            <li className="muted pad">
              No remotes.{' '}
              <button className="link" onClick={() => openRemotes({ mode: 'add' })}>
                Add one
              </button>
            </li>
          )}
          {[...remotes].map(([remote, list]) => {
            const info = remoteList?.find((r) => r.name === remote) ?? null
            const key = `remote:${remote}`
            const isFolded = folded.includes(key)
            const shown = list.filter((b) => !b.name.endsWith('/HEAD'))
            const openRemoteMenu = (x: number, y: number, from: HTMLElement) => info && setRemoteMenu({ remote: info, x, y, returnFocus: from })
            return (
              <li key={remote} className={`remote-group ${isFolded ? 'folded' : ''}`}>
                <div className="branch-row remote-head-row">
                  <button
                    className="branch remote-head"
                    aria-expanded={!isFolded}
                    onClick={() => toggle(key)}
                    onContextMenu={(e) => {
                      e.preventDefault()
                      openRemoteMenu(e.clientX, e.clientY, e.currentTarget)
                    }}
                    title={info ? `${info.url}${info.pushUrl ? `\npush: ${info.pushUrl}` : ''}\nRight-click for more` : 'This remote is gone: these are branches it left behind'}
                  >
                    <Icon name="chevron" size={11} className="side-chevron" />
                    <span className="branch-label">{remote}</span>
                    {info?.hosted && <span className="muted remote-host">{info.hosted.owner}/{info.hosted.name}</span>}
                    {remote === pushTarget && status?.branch.head && (
                      <span className="tag remote-push-tag" title={`Push sends ${status.branch.head} here`}>
                        push
                      </span>
                    )}
                    {!info && <span className="tag">gone</span>}
                    <span className="side-count">{shown.length}</span>
                  </button>
                  {info && (
                    <button
                      className="branch-more"
                      aria-label={`Actions for remote ${remote}`}
                      aria-haspopup="menu"
                      aria-expanded={remoteMenu?.remote.name === remote}
                      onClick={(e) => {
                        const r = e.currentTarget.getBoundingClientRect()
                        openRemoteMenu(r.left, r.bottom, e.currentTarget)
                      }}
                    >
                      ⋯
                    </button>
                  )}
                </div>
                {!isFolded && (
                  <ul>
                    {list.map((b) => row(b, b.name.slice(remote.length + 1)))}
                    {shown.length === 0 && info && (
                      <li className="muted pad remote-unfetched">
                        No branches fetched.{' '}
                        <button className="link" disabled={!!busy} onClick={() => void fetchRemote(remote)}>
                          Fetch
                        </button>
                      </li>
                    )}
                  </ul>
                )}
              </li>
            )
          })}
        </ul>
      </Section>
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
                    label: 'Track remote branch…',
                    hint: menu.branch.upstream ? `Tracks ${menu.branch.upstream}` : 'Tracks nothing yet',
                    disabled: !!busy,
                    onSelect: () => openUpstream(menu.branch.name)
                  },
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
      {remoteMenu && (
        <ContextMenu
          x={remoteMenu.x}
          y={remoteMenu.y}
          label={`Actions for remote ${remoteMenu.remote.name}`}
          onClose={() => {
            remoteMenu.returnFocus?.focus()
            setRemoteMenu(null)
          }}
          items={(() => {
            const r = remoteMenu.remote
            const head = status?.branch.head ?? null
            return [
              { label: `Fetch ${r.name}`, disabled: !!busy, onSelect: () => void fetchRemote(r.name) },
              {
                label: head ? `Push ${head} to ${r.name}` : 'Push to this remote',
                hint: !head ? 'Check out a branch first' : status?.branch.upstream ? `Once; ${head} keeps tracking ${status.branch.upstream}` : `${head} will track ${r.name}/${head}`,
                disabled: !head || !!busy,
                onSelect: () => void pushToRemotes([r.name], head!, false)
              },
              {
                label: r.pushDefault ? 'Stop pushing every branch here' : 'Push every branch here',
                hint: r.pushDefault ? 'Push goes to each branch’s upstream again' : 'Sets the push remote: Pull still uses each branch’s upstream',
                disabled: !!busy,
                onSelect: () => void run('Changing the push remote', (id) => window.api.setPushDefault(id, r.pushDefault ? null : r.name))
              },
              { label: 'Edit…', separator: true, hint: 'Name, URLs, tags and branches', disabled: !!busy, onSelect: () => openRemotes({ mode: 'edit', name: r.name }) },
              { label: 'Copy URL', hint: r.url, onSelect: () => void window.api.copyText(r.url) },
              ...(r.hosted
                ? [{ label: `Open on ${hostLabel(r.hosted.host)}`, hint: `${r.hosted.owner}/${r.hosted.name}`, onSelect: () => window.open(hostedUrl(r), '_blank') }]
                : []),
              { label: 'Remove…', separator: true, hint: 'Nothing changes on the server', disabled: !!busy, onSelect: () => void confirmRemoveRemote(r.name) },
              { label: 'Manage remotes…', separator: true, onSelect: () => openRemotes({ mode: 'list' }) }
            ]
          })()}
        />
      )}
    </aside>
  )
}

/** The web page of a remote's hosted repository. */
function hostedUrl(r: RemoteInfo): string {
  const h = r.hosted!
  return `https://${h.host}/${h.owner}/${h.name}`
}
