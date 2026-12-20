import { useState } from 'react'
import type { RemoteInfo } from '../../../shared/api'
import { pullTerms } from '../../../shared/hosting'
import { capitalize, repoHost } from '../githubHosts'
import { shortcut } from '../keys'
import { forkBlocker, forkTitle, publishBlocker, publishTitle } from '../remoteActions'
import { moveUndo, useStore } from '../store'
import { AccountButton } from './AccountButton'
import { ContextMenu } from './ContextMenu'

type Remotes = RemoteInfo[] | null

function publishItem(remotes: Remotes, busy: boolean, open: () => void) {
  const s = useStore.getState()
  const blocker = publishBlocker(s, remotes)
  const title = publishTitle(s)
  return {
    label: title,
    hint: blocker ?? (title === 'Publish…' ? 'Create a repository for this one on GitHub, GitLab, Gitea or Bitbucket' : 'Create a GitHub repository for this one'),
    disabled: !!blocker || busy,
    onSelect: open
  }
}

function forkItem(remotes: Remotes, busy: boolean, open: () => void) {
  const blocker = forkBlocker(remotes)
  const origin = remotes?.find((r) => r.name === 'origin')?.hosted
  return {
    label: forkTitle(remotes),
    hint: blocker ?? `Your own copy of ${origin!.owner}/${origin!.name} to push to`,
    disabled: !!blocker || busy,
    onSelect: open
  }
}

export function Toolbar() {
  const repos = useStore((s) => s.repos)
  const repoId = useStore((s) => s.repoId)
  const status = useStore((s) => s.status)
  const busy = useStore((s) => s.busy)
  const progress = useStore((s) => s.progress)
  const view = useStore((s) => s.view)
  const terminalOpen = useStore((s) => s.terminal.open)
  const stashCount = useStore((s) => s.stashes.length)
  const pullsTitle = useStore((s) => capitalize(pullTerms(repoHost(s.remotes).kind).many))
  const openPulls = useStore((s) => (s.pulls.filter === 'open' ? (s.pulls.list?.pulls.length ?? 0) : 0))
  const openIssues = useStore((s) => (s.issues.filter === 'open' ? (s.issues.list?.issues.length ?? 0) : 0))
  const history = useStore((s) => s.history)
  const remotes = useStore((s) => s.remotes)
  const { selectRepo, addRepo, setDialog, run, setView, openCompare, removeCurrentRepo, undo, redo } = useStore.getState()
  const nextUndo = history.undo.at(-1)
  const nextRedo = history.redo.at(-1)
  const api = window.api
  const [repoMenu, setRepoMenu] = useState<{ x: number; y: number; from: HTMLElement } | null>(null)
  const [pushMenu, setPushMenu] = useState<{ x: number; y: number; from: HTMLElement } | null>(null)
  const repoPath = repos.find((r) => r.id === repoId)?.path

  const branch = status?.branch
  const hasRepo = repoId !== null

  return (
    <header className="toolbar">
      <div className="toolbar-group">
        <select
          className="repo-select"
          value={repoId ?? ''}
          onChange={(e) => void selectRepo(e.target.value)}
          disabled={repos.length === 0}
          aria-label="Current repository"
        >
          {repos.length === 0 && <option value="">No repositories</option>}
          {repos.map((r) => (
            <option key={r.id} value={r.id} title={r.path}>
              {r.name}
            </option>
          ))}
        </select>
        {repoId && (
          <button
            className="ghost repo-more"
            aria-label="Repository actions"
            aria-haspopup="menu"
            aria-expanded={!!repoMenu}
            title={repoPath}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect()
              setRepoMenu({ x: r.left, y: r.bottom + 2, from: e.currentTarget })
            }}
          >
            ⋯
          </button>
        )}
        <button onClick={() => void addRepo('add')} title="Add an existing local repository">
          Add
        </button>
        <button onClick={() => setDialog('clone')} title="Clone a remote repository">
          Clone
        </button>
        <button onClick={() => void addRepo('init')} title="Create a new repository">
          Create
        </button>
      </div>

      {hasRepo && (
        <>
          <div className="toolbar-group undo-group">
            <button
              className="icon"
              disabled={!!busy || !nextUndo}
              onClick={() => void undo()}
              aria-label={nextUndo ? `Undo ${nextUndo.label}` : 'Undo'}
              title={nextUndo ? `Undo ${nextUndo.label} (${shortcut('Mod+Z')})` : 'Nothing to undo'}
            >
              ↶
            </button>
            <button
              className="icon"
              disabled={!!busy || !nextRedo}
              onClick={() => void redo()}
              aria-label={nextRedo ? `Redo ${nextRedo.label}` : 'Redo'}
              title={nextRedo ? `Redo ${nextRedo.label} (${shortcut('Mod+Shift+Z')})` : 'Nothing to redo'}
            >
              ↷
            </button>
          </div>
          <div className="toolbar-group">
            <span className="branch-pill" title={branch?.upstream ? `Tracking ${branch.upstream}` : 'No upstream'}>
              ⎇{' '}
              {!branch
                ? '…'
                : (branch.head ??
                  (status?.operation?.kind === 'rebase' && status.operation.branch
                    ? `rebasing ${status.operation.branch}`
                    : `detached @ ${branch.oid?.slice(0, 7) ?? '?'}`))}
            </span>
            <button disabled={!!busy} onClick={() => void run('Fetching', (id) => api.fetch(id))}>
              Fetch
            </button>
            <button disabled={!!busy} onClick={() => void run('Pulling', (id) => api.pull(id), moveUndo(`pull into ${branch?.head ?? 'HEAD'}`, 'keep'))}>
              Pull{branch?.behind ? <span className="count">↓{branch.behind}</span> : null}
            </button>
            {remotes && remotes.length === 0 ? (
              <button disabled={!!busy} onClick={() => setDialog('publish')} title="Create a repository for this one on GitHub or another host you’re signed in to, and push to it">
                Publish
              </button>
            ) : (
              <button disabled={!!busy} onClick={() => void run('Pushing', (id) => api.push(id))}>
                Push{branch?.ahead ? <span className="count">↑{branch.ahead}</span> : null}
              </button>
            )}
            <button
              className="push-more"
              disabled={!!busy}
              aria-label="More push options"
              aria-haspopup="menu"
              aria-expanded={!!pushMenu}
              title={branch?.ahead && branch.behind ? 'Your branch and the remote have diverged' : 'More push options'}
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect()
                setPushMenu({ x: r.left, y: r.bottom + 2, from: e.currentTarget })
              }}
            >
              ▾
            </button>
            <button disabled={!!busy} onClick={() => setDialog('branch')} title={`New branch (${shortcut('Mod+Shift+N')})`}>
              Branch
            </button>
            <button
              disabled={!!busy || !status?.files.length}
              onClick={() => setDialog('stash')}
              title={status?.files.length ? 'Put your changes aside for later' : 'There are no changes to stash'}
            >
              Stash
            </button>
          </div>

          <nav className="toolbar-group tabs" aria-label="View">
            <button className={view === 'changes' ? 'active' : ''} title={shortcut('Mod+1')} onClick={() => setView('changes')}>
              Changes{status?.files.length ? <span className="count">{status.files.length}</span> : null}
            </button>
            <button className={view === 'history' ? 'active' : ''} title={shortcut('Mod+2')} onClick={() => setView('history')}>
              History
            </button>
            <button className={view === 'files' ? 'active' : ''} title={shortcut('Mod+3')} onClick={() => setView('files')}>
              Files
            </button>
            <button className={view === 'stashes' ? 'active' : ''} title={shortcut('Mod+4')} onClick={() => setView('stashes')}>
              Stashes{stashCount ? <span className="count">{stashCount}</span> : null}
            </button>
            <button className={view === 'compare' ? 'active' : ''} title={shortcut('Mod+5')} onClick={() => openCompare()}>
              Compare
            </button>
            <button className={view === 'pulls' ? 'active' : ''} title={shortcut('Mod+6')} onClick={() => setView('pulls')}>
              {pullsTitle}{openPulls ? <span className="count">{openPulls}</span> : null}
            </button>
            <button className={view === 'issues' ? 'active' : ''} title={shortcut('Mod+7')} onClick={() => setView('issues')}>
              Issues{openIssues ? <span className="count">{openIssues}</span> : null}
            </button>
          </nav>

        </>
      )}

      {busy && progress && (
        <div
          className={`toolbar-progress ${progress.percent === 0 ? 'indeterminate' : ''}`}
          role="progressbar"
          aria-label={busy}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progress.percent || undefined}
        >
          <div className="toolbar-progress-fill" style={progress.percent ? { width: `${progress.percent}%` } : undefined} />
        </div>
      )}

      <div className="toolbar-group right">
        {busy && (
          <span className="busy" aria-live="polite" title={progress?.detail || undefined}>
            {busy}
            {progress && progress.percent > 0 ? ` · ${progress.phase} ${progress.percent}%` : '…'}
          </span>
        )}
        <AccountButton />
        <button
          className={`ghost terminal-button ${terminalOpen ? 'active' : ''}`}
          onClick={() => void useStore.getState().toggleTerminal()}
          aria-pressed={terminalOpen}
          title={`Terminal (${shortcut('Ctrl+`')})`}
        >
          Terminal
        </button>
        <button
          className="ghost palette-button"
          onClick={() => setDialog('palette')}
          aria-label="Command palette"
          title={`Command palette (${shortcut('Mod+Shift+P')})`}
        >
          Commands
        </button>
        <button
          className="ghost settings-button"
          onClick={() => setDialog('settings')}
          aria-label="Settings"
          title={`Settings (${shortcut('Mod+,')})`}
        >
          ⚙
        </button>
      </div>

      {pushMenu && (
        <ContextMenu
          x={pushMenu.x}
          y={pushMenu.y}
          label="Push options"
          onClose={() => {
            pushMenu.from.focus()
            setPushMenu(null)
          }}
          items={[
            {
              label: 'Force push (with lease)…',
              hint: !branch?.head
                ? 'Check out a branch first'
                : !branch.upstream
                  ? 'Not published yet: use Push'
                  : 'Overwrite the remote branch with yours, unless someone pushed since your last fetch',
              disabled: !branch?.head || !branch.upstream || !!busy,
              onSelect: () => setDialog('forcePush')
            }
          ]}
        />
      )}

      {repoMenu && repoId && (
        <ContextMenu
          x={repoMenu.x}
          y={repoMenu.y}
          label="Repository actions"
          onClose={() => {
            repoMenu.from.focus()
            setRepoMenu(null)
          }}
          items={[
            { label: 'Open folder', hint: repoPath, onSelect: () => void api.openInFileManager(repoId) },
            publishItem(remotes, !!busy, () => setDialog('publish')),
            forkItem(remotes, !!busy, () => setDialog('fork')),
            {
              label: 'Remove from list…',
              hint: 'Files on disk are not touched',
              onSelect: () => {
                if (confirm('Remove this repository from GitDesk? Files on disk are not touched.')) void removeCurrentRepo()
              }
            }
          ]}
        />
      )}
    </header>
  )
}
