import { useState } from 'react'
import type { RemoteInfo } from '../../../shared/api'
import { shortcut } from '../keys'
import { forkBlocker, forkTitle, publishBlocker, publishTitle } from '../remoteActions'
import { pushRemoteOf, remoteBranches, splitRemoteBranch } from '../remoteNames'
import { moveUndo, useStore } from '../store'
import { AccountButton } from './AccountButton'
import { ContextMenu } from './ContextMenu'
import { Icon } from './Icon'
import { AppLogo } from './AppLogo'

type Remotes = RemoteInfo[] | null

/** Set when the repository was picked from the dropdown, so its rebuilt copy takes the focus back. */
let repoSelectHadFocus = false
function refocusRepoSelect(el: HTMLSelectElement | null): void {
  if (!el || !repoSelectHadFocus) return
  repoSelectHadFocus = false
  el.focus()
}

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
  const terminalOpen = useStore((s) => s.terminal.open)
  const history = useStore((s) => s.history)
  const remotes = useStore((s) => s.remotes)
  const { selectRepo, addRepo, setDialog, run, removeCurrentRepo, undo, redo } = useStore.getState()
  const nextUndo = history.undo.at(-1)
  const nextRedo = history.redo.at(-1)
  const api = window.api
  const [repoMenu, setRepoMenu] = useState<{ x: number; y: number; from: HTMLElement } | null>(null)
  const [pushMenu, setPushMenu] = useState<{ x: number; y: number; from: HTMLElement } | null>(null)
  const [fetchMenu, setFetchMenu] = useState<{ x: number; y: number; from: HTMLElement } | null>(null)
  const [pullMenu, setPullMenu] = useState<{ x: number; y: number; from: HTMLElement } | null>(null)
  const branches = useStore((s) => s.branches)
  const { openRemotes, fetchRemote, pullFrom, pushToRemotes, openUpstream } = useStore.getState()
  const repoPath = repos.find((r) => r.id === repoId)?.path

  const branch = status?.branch
  const pushTarget = pushRemoteOf(remotes, branch?.upstream)
  const remoteNames = (remotes ?? []).map((r) => r.name)
  const hasRepo = repoId !== null

  const stashes = useStore((s) => s.stashes)
  const latestStash = stashes[0]

  return (
    <header className="toolbar">
      <span className="app-logo" title="DiffStation">
        <AppLogo />
      </span>
      <div className="toolbar-group repo-crumbs">
        <button
          type="button"
          className="crumb-icon"
          disabled={!repoId}
          title={repoPath ? `Open the repository's folder\n${repoPath}` : 'No repository open'}
          aria-label="Open the repository's folder"
          onClick={() => {
            if (repoId) void api.openInFileManager(repoId).catch((e: unknown) => useStore.getState().setError(e instanceof Error ? e.message : String(e)))
          }}
        >
          <Icon name="repo" />
        </button>
        {/* Rebuilt whenever the open repository changes, however it changed (a tab, Ctrl+Tab, a
            closed tab, a launch request), so it can never keep showing the previous repository. */}
        <select
          key={repoId ?? 'none'}
          ref={refocusRepoSelect}
          className="repo-select"
          value={repoId ?? ''}
          onChange={(e) => {
            repoSelectHadFocus = true
            void selectRepo(e.target.value)
          }}
          disabled={repos.length === 0}
          aria-label="Current repository"
        >
          {repos.length === 0 && <option value="">No repositories</option>}
          {repos.length > 0 && !repoId && (
            <option value="" disabled>
              No repository open
            </option>
          )}
          {repos.map((r) => (
            <option key={r.id} value={r.id} title={r.path}>
              {r.name}
            </option>
          ))}
        </select>
        {repoId && (
          <button
            className="ghost icon-only repo-more"
            aria-label="Repository actions"
            aria-haspopup="menu"
            aria-expanded={!!repoMenu}
            title={repoPath}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect()
              setRepoMenu({ x: r.left, y: r.bottom + 2, from: e.currentTarget })
            }}
          >
            <Icon name="more" />
          </button>
        )}
        {hasRepo && (
          <>
            <Icon name="chevron" size={12} className="crumb-sep" />
            <span className="branch-pill" title={branch?.upstream ? `Tracking ${branch.upstream}` : 'No upstream'}>
              <Icon name="branch" size={13} />
              <span className="branch-name">
                {!branch
                  ? '…'
                  : (branch.head ??
                    (status?.operation?.kind === 'rebase' && status.operation.branch
                      ? `rebasing ${status.operation.branch}`
                      : `detached @ ${branch.oid?.slice(0, 7) ?? '?'}`))}
              </span>
            </span>
          </>
        )}
        <span className="open-buttons">
          <button className="ghost icon-only" onClick={() => void addRepo('add')} title="Add an existing local repository" aria-label="Add a local repository">
            <Icon name="folder" />
          </button>
          <button className="ghost icon-only" onClick={() => setDialog('clone')} title="Clone a remote repository" aria-label="Clone a repository">
            <Icon name="cloud" />
          </button>
          <button className="ghost icon-only" onClick={() => void addRepo('init')} title="Create a new repository" aria-label="Create a repository">
            <Icon name="plus" />
          </button>
        </span>
      </div>

      {hasRepo && (
        <div className="toolbar-group tool-strip" role="toolbar" aria-label="Git actions">
          <button
            className="tool undo-group"
            disabled={!!busy || !nextUndo}
            onClick={() => void undo()}
            aria-label={nextUndo ? `Undo ${nextUndo.label}` : 'Undo'}
            title={nextUndo ? `Undo ${nextUndo.label} (${shortcut('Mod+Z')})` : 'Nothing to undo'}
          >
            <Icon name="undo" size={18} />
            <span className="tool-label">Undo</span>
          </button>
          <button
            className="tool"
            disabled={!!busy || !nextRedo}
            onClick={() => void redo()}
            aria-label={nextRedo ? `Redo ${nextRedo.label}` : 'Redo'}
            title={nextRedo ? `Redo ${nextRedo.label} (${shortcut('Mod+Shift+Z')})` : 'Nothing to redo'}
          >
            <Icon name="redo" size={18} />
            <span className="tool-label">Redo</span>
          </button>
          <span className="tool-sep" aria-hidden />
          <button className="tool" disabled={!!busy} onClick={() => void run('Fetching', (id) => api.fetch(id))} title="Fetch: download what is new on the remotes, change nothing here">
            <Icon name="fetch" size={18} />
            <span className="tool-label">Fetch</span>
          </button>
          <button
            className="tool tool-more fetch-more"
            disabled={!!busy}
            aria-label="More fetch options"
            aria-haspopup="menu"
            aria-expanded={!!fetchMenu}
            title="Fetch one remote"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect()
              setFetchMenu({ x: r.left, y: r.bottom + 2, from: e.currentTarget })
            }}
          >
            ▾
          </button>
          <button
            className="tool"
            disabled={!!busy}
            onClick={() => void run('Pulling', (id) => api.pull(id), moveUndo(`pull into ${branch?.head ?? 'HEAD'}`, 'keep'))}
            title={branch?.behind ? `Pull ${branch.behind} new ${branch.behind === 1 ? 'commit' : 'commits'}` : 'Pull'}
          >
            <Icon name="pull" size={18} />
            <span className="tool-label">Pull</span>
            {branch?.behind ? <span className="tool-badge">↓{branch.behind}</span> : null}
          </button>
          <button
            className="tool tool-more pull-more"
            disabled={!!busy}
            aria-label="More pull options"
            aria-haspopup="menu"
            aria-expanded={!!pullMenu}
            title="Pull from another remote or branch"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect()
              setPullMenu({ x: r.left, y: r.bottom + 2, from: e.currentTarget })
            }}
          >
            ▾
          </button>
          {remotes && remotes.length === 0 ? (
            <button
              className="tool"
              disabled={!!busy}
              onClick={() => setDialog('publish')}
              title="Create a repository for this one on GitHub or another host you’re signed in to, and push to it"
            >
              <Icon name="push" size={18} />
              <span className="tool-label">Publish</span>
            </button>
          ) : (
            <button
              className="tool"
              disabled={!!busy}
              onClick={() => void run('Pushing', (id) => api.push(id))}
              title={branch?.ahead ? `Push ${branch.ahead} ${branch.ahead === 1 ? 'commit' : 'commits'}` : 'Push'}
            >
              <Icon name="push" size={18} />
              <span className="tool-label">Push</span>
              {branch?.ahead ? <span className="tool-badge">↑{branch.ahead}</span> : null}
            </button>
          )}
          <button
            className="tool tool-more push-more"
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
          <span className="tool-sep" aria-hidden />
          <button className="tool" disabled={!!busy} onClick={() => setDialog('branch')} title={`New branch (${shortcut('Mod+Shift+N')})`}>
            <Icon name="branch" size={18} />
            <span className="tool-label">Branch</span>
          </button>
          <button
            className="tool"
            disabled={!!busy || !status?.files.length}
            onClick={() => setDialog('stash')}
            title={status?.files.length ? 'Put your changes aside for later' : 'There are no changes to stash'}
          >
            <Icon name="stash" size={18} />
            <span className="tool-label">Stash</span>
          </button>
          <button
            className="tool"
            disabled={!!busy || !latestStash}
            onClick={() => latestStash && void useStore.getState().applyStash(latestStash, true)}
            title={latestStash ? `Apply the newest stash (${latestStash.message || `stash@{${latestStash.index}}`}) and remove it from the list` : 'No stashes'}
          >
            <Icon name="pop" size={18} />
            <span className="tool-label">Pop</span>
          </button>
          <span className="tool-sep" aria-hidden />
          <button
            className={`tool terminal-button ${terminalOpen ? 'active' : ''}`}
            onClick={() => void useStore.getState().toggleTerminal()}
            aria-pressed={terminalOpen}
            title={`Terminal (${shortcut('Ctrl+`')})`}
          >
            <Icon name="terminal" size={18} />
            <span className="tool-label">Terminal</span>
          </button>
        </div>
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

      {/* Its own item in the row, so it can shrink to nothing on a narrow window (styles.css). */}
      {busy && (
        <span className="busy" aria-live="polite" title={progress?.detail || undefined}>
          {busy}
          {progress && progress.percent > 0 ? ` · ${progress.phase} ${progress.percent}%` : '…'}
        </span>
      )}
      <div className="toolbar-group right">
        <AccountButton />
        {!hasRepo && (
          <button
            className={`ghost icon-only terminal-button ${terminalOpen ? 'active' : ''}`}
            onClick={() => void useStore.getState().toggleTerminal()}
            aria-pressed={terminalOpen}
            aria-label="Terminal"
            title={`Terminal (${shortcut('Ctrl+`')})`}
          >
            <Icon name="terminal" />
          </button>
        )}
        <button
          className="ghost palette-button"
          onClick={() => setDialog('palette')}
          aria-label="Command palette"
          title={`Command palette (${shortcut('Mod+Shift+P')})`}
        >
          <Icon name="command" />
          <span className="palette-hint">{shortcut('Mod+Shift+P')}</span>
        </button>
        <button
          className="ghost icon-only settings-button"
          onClick={() => setDialog('settings')}
          aria-label="Settings"
          title={`Settings (${shortcut('Mod+,')})`}
        >
          <Icon name="settings" />
        </button>
      </div>

      {fetchMenu && (
        <ContextMenu
          x={fetchMenu.x}
          y={fetchMenu.y}
          label="Fetch options"
          onClose={() => {
            fetchMenu.from.focus()
            setFetchMenu(null)
          }}
          items={[
            { label: 'Fetch all remotes', hint: 'What the Fetch button does', disabled: !!busy, onSelect: () => void run('Fetching', (id) => api.fetch(id)) },
            ...(remotes ?? []).map((r, i) => ({
              label: `Fetch ${r.name}`,
              hint: r.url,
              separator: i === 0,
              disabled: !!busy,
              onSelect: () => void fetchRemote(r.name)
            })),
            { label: 'Manage remotes…', separator: true, onSelect: () => openRemotes({ mode: 'list' }) }
          ]}
        />
      )}

      {pullMenu && (
        <ContextMenu
          x={pullMenu.x}
          y={pullMenu.y}
          label="Pull options"
          onClose={() => {
            pullMenu.from.focus()
            setPullMenu(null)
          }}
          items={[
            // The branch with this one's name on each remote, as last fetched.
            ...(branch?.head
              ? remoteBranches(branches)
                  .filter((b) => splitRemoteBranch(b.name, remoteNames)?.branch === branch.head)
                  .map((b) => ({
                    label: `Pull from ${b.name}`,
                    hint: b.name === branch.upstream ? 'Its upstream: what Pull does' : `Once; ${branch.head} keeps tracking ${branch.upstream ?? 'nothing'}`,
                    disabled: !!busy,
                    onSelect: () => {
                      const split = splitRemoteBranch(b.name, remoteNames)!
                      void pullFrom(split.remote, split.branch)
                    }
                  }))
              : []),
            {
              label: 'Pull from…',
              hint: 'Any remote branch, once',
              separator: !!branch?.head,
              disabled: !!busy || !remotes?.length,
              onSelect: () => setDialog('pullFrom')
            },
            {
              label: 'Change upstream…',
              hint: branch?.upstream ? `${branch.head} tracks ${branch.upstream}` : branch?.head ? `${branch.head} tracks nothing yet` : 'Check out a branch first',
              disabled: !branch?.head || !!busy,
              onSelect: () => openUpstream(branch!.head!)
            }
          ]}
        />
      )}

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
            ...(remotes ?? []).map((r) => ({
              label: `Push to ${r.name}`,
              hint: !branch?.head
                ? 'Check out a branch first'
                : r.name === pushTarget
                  ? `Where Push goes${branch.upstream ? '' : `: ${branch.head} will track ${r.name}/${branch.head}`}`
                  : branch.upstream
                    ? `Once, as ${branch.head}; ${branch.head} keeps tracking ${branch.upstream}`
                    : `${branch.head} will track ${r.name}/${branch.head}`,
              disabled: !branch?.head || !!busy,
              onSelect: () => void pushToRemotes([r.name], branch!.head!, false)
            })),
            ...((remotes?.length ?? 0) > 1
              ? [
                  {
                    label: 'Push to all remotes',
                    hint: !branch?.head ? 'Check out a branch first' : `${branch.head} to ${remotes!.map((r) => r.name).join(', ')}`,
                    disabled: !branch?.head || !!busy,
                    onSelect: () => void pushToRemotes(remotes!.map((r) => r.name), branch!.head!, false)
                  }
                ]
              : []),
            {
              label: 'Push to…',
              hint: 'Choose remotes, the branch name there and the upstream',
              disabled: !branch?.head || !remotes?.length || !!busy,
              onSelect: () => setDialog('pushTo')
            },
            {
              label: 'Change upstream…',
              hint: branch?.upstream ? `${branch.head} tracks ${branch.upstream}` : branch?.head ? `${branch.head} tracks nothing yet` : 'Check out a branch first',
              disabled: !branch?.head || !!busy,
              onSelect: () => openUpstream(branch!.head!)
            },
            {
              label: 'Force push (with lease)…',
              separator: true,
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
            { label: 'Remotes…', hint: remotes?.length ? remotes.map((r) => r.name).join(', ') : 'Add, edit or remove remotes', onSelect: () => openRemotes({ mode: 'list' }) },
            publishItem(remotes, !!busy, () => setDialog('publish')),
            forkItem(remotes, !!busy, () => setDialog('fork')),
            {
              label: 'Apply a patch…',
              separator: true,
              hint: 'From a .patch or .diff file; you can also drop one on the window',
              disabled: !!busy,
              onSelect: () => void useStore.getState().openPatch()
            },
            { label: 'Patch from two files…', hint: 'Compare any two files and save the difference', onSelect: () => setDialog('filesPatch') },
            {
              label: 'Remove from list…',
              separator: true,
              hint: 'Files on disk are not touched',
              onSelect: () => {
                if (confirm('Remove this repository from DiffStation? Files on disk are not touched.')) void removeCurrentRepo()
              }
            }
          ]}
        />
      )}
    </header>
  )
}
