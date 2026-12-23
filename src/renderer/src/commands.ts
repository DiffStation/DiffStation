// Everything the command palette offers, built from the app's current state.
import { getFileViewMode, setFileViewMode } from './fileTree'
import type { Branch } from '../../shared/api'
import { getDiffPrefs, setDiffPrefs } from './diffPrefs'
import { forkBlocker, forkTitle, publishBlocker, publishTitle } from './remoteActions'
import { accountFor, isHosted, repoHost } from './githubHosts'
import { pullTerms } from '../../shared/hosting'
import { moveUndo, useStore, type View } from './store'

export interface Command {
  /** Stable id (for "recently used"); includes the branch or repository it acts on. */
  id: string
  group: string
  title: string
  /** Extra words that find it (not shown). */
  keywords?: string
  /** Shortcut, as written in keys.ts (e.g. Mod+Shift+P). */
  keys?: string
  /** Why it can't run now; shown instead of running. */
  disabled?: string
  run(): void
}

type State = ReturnType<typeof useStore.getState>

const VIEW_TITLES: [View, string, string][] = [
  ['changes', 'Changes', 'Mod+1'],
  ['history', 'History', 'Mod+2'],
  ['files', 'Files', 'Mod+3'],
  ['stashes', 'Stashes', 'Mod+4'],
  ['compare', 'Compare', 'Mod+5'],
  ['pulls', 'Pull requests', 'Mod+6'],
  ['issues', 'Issues', 'Mod+7']
]

/** Focus an element once React has rendered the view it is in. */
export function focusSoon(selector: string, select = false): void {
  let tries = 0
  const attempt = () => {
    const el = document.querySelector<HTMLInputElement>(selector)
    if (el) {
      el.focus()
      if (select) el.select()
    } else if (++tries < 20) setTimeout(attempt, 25)
  }
  // Timers rather than animation frames: frames don't run while the window is hidden.
  setTimeout(attempt, 0)
}

export function openView(view: View): void {
  const s = useStore.getState()
  if (view === 'compare') s.openCompare()
  else s.setView(view)
}

export function buildCommands(s: State): Command[] {
  const out: Command[] = []
  const add = (c: Command) => out.push(c)
  const busy = s.busy ? 'Wait for the current action to finish' : undefined
  const repo = s.repos.find((r) => r.id === s.repoId)
  const status = s.status
  const current = status?.branch.head ?? null
  const blocked = status?.operation
    ? `Finish the ${status.operation.kind} first`
    : status?.files.some((f) => f.conflicted)
      ? 'Resolve conflicts first'
      : undefined

  if (repo) {
    // Views
    for (const [view, title, keys] of VIEW_TITLES) {
      add({ id: `view:${view}`, group: 'Go to', title, keys, keywords: 'view tab show open', run: () => openView(view) })
    }

    // Undo / redo
    const u = s.history.undo.at(-1)
    const r = s.history.redo.at(-1)
    add({
      id: 'undo',
      group: 'Edit',
      title: u ? `Undo ${u.label}` : 'Undo',
      keys: 'Mod+Z',
      disabled: !u ? 'Nothing to undo' : busy,
      run: () => void s.undo()
    })
    add({
      id: 'redo',
      group: 'Edit',
      title: r ? `Redo ${r.label}` : 'Redo',
      keys: 'Mod+Shift+Z',
      disabled: !r ? 'Nothing to redo' : busy,
      run: () => void s.redo()
    })

    // Remote
    const api = window.api
    const b = status?.branch
    add({ id: 'fetch', group: 'Remote', title: 'Fetch', keywords: 'download update remote', disabled: busy, run: () => void s.run('Fetching', (id) => api.fetch(id)) })
    add({
      id: 'pull',
      group: 'Remote',
      title: b?.behind ? `Pull (${b.behind} new)` : 'Pull',
      keywords: 'download merge update',
      disabled: busy,
      run: () => void s.run('Pulling', (id) => api.pull(id), moveUndo(`pull into ${current ?? 'HEAD'}`, 'keep'))
    })
    add({
      id: 'push',
      group: 'Remote',
      title: b?.ahead ? `Push (${b.ahead} to send)` : 'Push',
      keywords: 'upload publish',
      disabled: busy,
      run: () => void s.run('Pushing', (id) => api.push(id))
    })
    add({
      id: 'force-push',
      group: 'Remote',
      title: 'Force push (with lease)…',
      keywords: 'overwrite remote',
      disabled: !current ? 'Check out a branch first' : !b?.upstream ? 'Not published yet: use Push' : busy,
      run: () => s.setDialog('forcePush')
    })
    const remoteCount = s.remotes?.length ?? 0
    add({ id: 'remotes', group: 'Remote', title: 'Remotes…', keywords: 'manage edit rename remove url origin upstream', run: () => s.openRemotes({ mode: 'list' }) })
    add({ id: 'remote:add', group: 'Remote', title: 'Add a remote…', keywords: 'new origin upstream url mirror', disabled: busy, run: () => s.openRemotes({ mode: 'add' }) })
    add({
      id: 'push-to',
      group: 'Remote',
      title: 'Push to…',
      keywords: 'upload remote choose several all mirror',
      disabled: !current ? 'Check out a branch first' : !remoteCount ? 'No remotes yet' : busy,
      run: () => s.setDialog('pushTo')
    })
    add({ id: 'pull-from', group: 'Remote', title: 'Pull from…', keywords: 'download merge remote branch choose', disabled: !remoteCount ? 'No remotes yet' : busy, run: () => s.setDialog('pullFrom') })
    add({
      id: 'upstream',
      group: 'Remote',
      title: 'Change upstream…',
      keywords: 'track tracking remote branch set-upstream',
      disabled: !current ? 'Check out a branch first' : busy,
      run: () => s.openUpstream(current!)
    })
    for (const r of s.remotes ?? []) {
      add({ id: `fetch:${r.name}`, group: 'Remote', title: `Fetch ${r.name}`, keywords: `download ${r.url}`, disabled: busy, run: () => void s.fetchRemote(r.name) })
    }

    // Working copy
    const files = status?.files ?? []
    const staged = files.filter((f) => f.index !== null && !f.conflicted).length
    add({
      id: 'commit',
      group: 'Changes',
      title: staged ? `Commit ${staged} staged file${staged === 1 ? '' : 's'}…` : 'Commit…',
      keywords: 'save message',
      disabled: !staged && status?.operation?.kind !== 'merge' ? 'Nothing is staged' : undefined,
      run: () => {
        s.setView('changes')
        focusSoon('.commit-box input')
      }
    })
    add({
      id: 'stash',
      group: 'Changes',
      title: 'Stash changes…',
      keywords: 'save aside shelve',
      disabled: !files.length ? 'There are no changes to stash' : busy,
      run: () => s.setDialog('stash')
    })
    add({
      id: 'patch:save-changes',
      group: 'Changes',
      title: 'Save changes as a patch…',
      keywords: 'patch diff export uncommitted',
      disabled: !files.length ? 'There are no changes' : busy,
      run: () => void s.savePatch({ kind: 'changes', which: 'all' })
    })
    add({ id: 'patch:apply', group: 'Changes', title: 'Apply a patch…', keywords: 'patch diff import am mbox', disabled: busy, run: () => void s.openPatch() })
    add({ id: 'patch:files', group: 'Changes', title: 'Patch from two files…', keywords: 'patch diff compare files', run: () => s.setDialog('filesPatch') })
    if (s.selection?.kind === 'commit') {
      const sha = s.selection.sha
      add({ id: 'patch:commit', group: 'History', title: `Save commit ${sha.slice(0, 7)} as a patch…`, keywords: 'patch format-patch export', run: () => void s.savePatch({ kind: 'commit', sha }) })
    }
    add({
      id: 'search',
      group: 'History',
      title: 'Search commits',
      keys: 'Mod+F',
      keywords: 'find log message author',
      run: () => {
        s.setView('history')
        focusSoon('.history-search input', true)
      }
    })
    add({ id: 'compare', group: 'Branch', title: 'Compare branches…', keywords: 'diff ahead behind', run: () => s.openCompare() })

    // Branches
    add({ id: 'new-branch', group: 'Branch', title: 'New branch…', keys: 'Mod+Shift+N', keywords: 'create', disabled: busy, run: () => s.setDialog('branch') })
    const currentBranch = s.branches.find((x) => !x.remote && x.current)
    add({
      id: 'rename-branch',
      group: 'Branch',
      title: current ? `Rename ${current}…` : 'Rename branch…',
      disabled: !currentBranch ? 'Check out a branch first' : busy,
      run: () => currentBranch && s.openBranchDialog('renameBranch', currentBranch)
    })
    add({
      id: 'publish',
      group: 'Hosting',
      title: publishTitle(s),
      keywords: 'create repository upload new remote github gitlab gitea bitbucket',
      disabled: publishBlocker(s, s.remotes) ?? busy,
      run: () => s.setDialog('publish')
    })
    add({
      id: 'fork',
      group: 'Hosting',
      title: forkTitle(s.remotes),
      keywords: 'copy contribute upstream',
      disabled: forkBlocker(s.remotes) ?? busy,
      run: () => s.setDialog('fork')
    })
    if (isHosted(s.remotes) && accountFor(s, repoHost(s.remotes))) {
      const terms = pullTerms(repoHost(s.remotes).kind)
      add({
        id: 'new-pull',
        group: 'Hosting',
        title: `New ${terms.one}…`,
        keywords: 'pr open create',
        disabled: !current ? 'Check out a branch first' : undefined,
        run: () => s.setDialog('createPull')
      })
    }

    // Open issues already loaded (Issues view or the commit message's # suggestions).
    const openIssues =
      s.issues.filter === 'open' && s.issues.list ? s.issues.list.issues : s.issueSuggest?.repoId === s.repoId ? (s.issueSuggest?.issues ?? []) : []
    for (const issue of openIssues.slice(0, 100)) {
      add({
        id: `issue:${issue.number}`,
        group: 'Issue',
        title: `#${issue.number} ${issue.title}`,
        keywords: ['issue', issue.author, ...issue.labels.map((l) => l.name)].join(' '),
        run: () => s.openIssue(issue.number)
      })
    }

    const locals = s.branches.filter((x) => !x.remote)
    const localNames = new Set(locals.map((x) => x.name))
    const others: Branch[] = [
      ...locals.filter((x) => !x.current),
      // A remote branch with a local copy is reached through the local one.
      ...s.branches.filter((x) => x.remote && !localNames.has(x.name.slice(x.name.indexOf('/') + 1)))
    ]
    for (const x of others) {
      add({
        id: `switch:${x.name}`,
        group: 'Switch to',
        title: x.name,
        keywords: `checkout branch ${x.remote ? 'remote' : 'local'}`,
        disabled: busy,
        run: () => void s.checkoutBranch(x.name, x.remote)
      })
    }
    for (const x of others) {
      add({
        id: `merge:${x.name}`,
        group: 'Merge',
        title: `${x.name} into ${current ?? 'HEAD'}`,
        keywords: 'branch',
        disabled: !current ? 'Check out a branch first' : (blocked ?? busy),
        run: () => {
          if (confirm(`Merge "${x.name}" into "${current}"?`)) void s.mergeBranch(x.name)
        }
      })
    }
    for (const x of others) {
      add({
        id: `rebase:${x.name}`,
        group: 'Rebase',
        title: `${current ?? 'HEAD'} onto ${x.name}…`,
        keywords: 'branch',
        disabled: !current ? 'Check out a branch first' : (blocked ?? busy),
        run: () => s.openBranchDialog('rebase', x)
      })
    }
    for (const x of others) {
      add({
        id: `compare:${x.name}`,
        group: 'Compare',
        title: `${x.name} with ${current ?? 'HEAD'}`,
        keywords: 'diff branch',
        run: () => s.openCompare(current ?? 'HEAD', x.name)
      })
    }
    for (const x of locals.filter((x) => !x.current)) {
      add({
        id: `delete:${x.name}`,
        group: 'Delete branch',
        title: `${x.name}…`,
        keywords: 'remove',
        disabled: busy,
        run: () => s.openBranchDialog('deleteBranch', x)
      })
    }

    // This repository
    if (s.repoId) {
      const repoId = s.repoId
      add({ id: 'tab:close', group: 'Tabs', title: 'Close this tab', keywords: 'repository close', run: () => void s.closeTab(repoId) })
      add({ id: 'tab:next', group: 'Tabs', title: 'Next tab', keys: 'Ctrl+Tab', keywords: 'repository switch', disabled: s.tabs.length < 2 ? 'Only one tab is open' : undefined, run: () => void s.cycleTab(1) })
      add({ id: 'tab:prev', group: 'Tabs', title: 'Previous tab', keys: 'Ctrl+Shift+Tab', keywords: 'repository switch', disabled: s.tabs.length < 2 ? 'Only one tab is open' : undefined, run: () => void s.cycleTab(-1) })
    }
    add({ id: 'refresh', group: 'Repository', title: 'Refresh', keys: 'F5', keywords: 'reload status', run: () => void s.refresh() })
    add({
      id: 'open-folder',
      group: 'Repository',
      title: 'Open folder',
      keywords: 'explorer finder files reveal',
      run: () => void api.openInFileManager(repo.id)
    })
    add({
      id: 'remove-repo',
      group: 'Repository',
      title: `Remove ${repo.name} from the list…`,
      keywords: 'forget close',
      run: () => {
        if (confirm('Remove this repository from DiffStation? Files on disk are not touched.')) void s.removeCurrentRepo()
      }
    })
  }

  // Repositories
  for (const r of s.repos.filter((r) => r.id !== s.repoId)) {
    add({ id: `repo:${r.id}`, group: 'Open repository', title: r.name, keywords: r.path, disabled: busy, run: () => void s.selectRepo(r.id) })
  }
  add({ id: 'clone', group: 'Repository', title: 'Clone a repository…', keywords: 'download github url', run: () => s.setDialog('clone') })
  add({ id: 'add-repo', group: 'Repository', title: 'Add an existing repository…', keywords: 'open folder', run: () => void s.addRepo('add') })
  add({ id: 'init-repo', group: 'Repository', title: 'Create a new repository…', keywords: 'init new', run: () => void s.addRepo('init') })

  // App
  add({ id: 'settings', group: 'App', title: 'Settings', keys: 'Mod+,', keywords: 'preferences options name email', run: () => s.setDialog('settings') })
  const u = s.update
  if (u?.state === 'ready') {
    add({
      id: 'install-update',
      group: 'App',
      title: `Restart to update to DiffStation ${u.version}`,
      keywords: 'upgrade new version install',
      disabled: busy,
      run: () => void s.installUpdate()
    })
  } else {
    add({
      id: 'check-updates',
      group: 'App',
      title: 'Check for updates',
      keywords: 'upgrade new version release',
      disabled:
        u?.state === 'unsupported'
          ? (u.reason ?? 'Not available')
          : u?.state === 'checking' || u?.state === 'downloading'
            ? 'Already checking'
            : undefined,
      run: () => void s.checkForUpdates(true)
    })
  }
  add({ id: 'terminal:toggle', group: 'Terminal', title: s.terminal.open ? 'Hide the terminal' : 'Show the terminal', keys: 'Ctrl+`', keywords: 'shell console command line powershell bash', run: () => void s.toggleTerminal() })
  add({ id: 'terminal:new', group: 'Terminal', title: 'New terminal', keys: 'Ctrl+Shift+`', keywords: 'shell console command line powershell bash', run: () => void s.newTerminal() })
  // One command per shell found: "New Bash terminal", "New Fish terminal"…
  for (const sh of s.terminal.shells ?? []) {
    add({ id: `terminal:new:${sh.path}`, group: 'Terminal', title: `New ${sh.label} terminal`, keywords: `shell ${sh.path}`, run: () => void s.newTerminal(sh.path) })
  }
  {
    const tree = getFileViewMode() === 'tree'
    add({ id: 'file-view', group: 'App', title: tree ? 'File lists: flat list' : 'File lists: tree view', keywords: 'show changed files folders tree list flat path expand collapse', run: () => setFileViewMode(tree ? 'list' : 'tree') })
  }
  add({ id: 'shortcuts', group: 'App', title: 'Keyboard shortcuts', keys: 'Mod+/', keywords: 'keys help', run: () => s.setDialog('shortcuts') })
  for (const [theme, title] of [
    ['dark', 'Dark'],
    ['light', 'Light'],
    ['hc-dark', 'High contrast dark'],
    ['hc-light', 'High contrast light'],
    ['system', 'Same as the system']
  ] as const) {
    add({
      id: `theme:${theme}`,
      group: 'Theme',
      title,
      keywords: theme.startsWith('hc-') ? 'color appearance mode accessibility contrast a11y' : 'color appearance mode',
      disabled: s.settings?.theme === theme ? 'Already in use' : undefined,
      run: () => void s.updateSettings({ theme }).catch((e) => s.setError(String(e?.message ?? e)))
    })
  }
  const diff = getDiffPrefs()
  for (const [layout, title] of [
    ['inline', 'Inline'],
    ['split', 'Side by side']
  ] as const) {
    add({
      id: `diff:${layout}`,
      group: 'Diff',
      title,
      keywords: 'diff layout view split unified changes',
      disabled: diff.layout === layout ? 'Already in use' : undefined,
      run: () => setDiffPrefs({ layout })
    })
  }
  add({
    id: 'diff:wrap',
    group: 'Diff',
    title: diff.wrap ? 'Stop wrapping long lines' : 'Wrap long lines',
    keywords: 'diff word wrap',
    disabled: diff.layout === 'split' ? 'Only in the inline layout' : undefined,
    run: () => setDiffPrefs({ wrap: !diff.wrap })
  })
  if (s.account) {
    add({
      id: 'sign-out',
      group: 'GitHub',
      title: `Sign out (${s.account.login})`,
      keywords: 'account logout',
      run: () => {
        if (confirm(`Sign out of GitHub (${s.account!.login})?`)) void s.signOut()
      }
    })
  } else {
    add({ id: 'sign-in', group: 'GitHub', title: 'Sign in', keywords: 'account login', disabled: s.signIn ? 'Signing in…' : undefined, run: () => void s.startSignIn() })
  }
  return out
}

/** A fuzzy match of `query` in `text`: the matched character positions and a score (higher is better), or null. */
export function fuzzy(query: string, text: string): { score: number; at: number[] } | null {
  const q = query.toLowerCase().replace(/\s+/g, '')
  if (!q) return { score: 0, at: [] }
  const t = text.toLowerCase()
  // Prefer a contiguous match (best at a word start), then fall back to the letters in order.
  const contiguous = t.indexOf(q)
  if (contiguous >= 0) {
    const wordStart = contiguous === 0 || /[\s/:._-]/.test(t[contiguous - 1])
    return { score: 100 + (wordStart ? 50 : 0) - contiguous, at: [...q].map((_, i) => contiguous + i) }
  }
  const at: number[] = []
  let score = 0
  let ti = 0
  for (const ch of q) {
    const found = t.indexOf(ch, ti)
    if (found < 0) return null
    if (found === 0 || /[\s/:._-]/.test(t[found - 1])) score += 8
    if (at.length && found === at[at.length - 1] + 1) score += 5
    score -= Math.min(found - ti, 10)
    at.push(found)
    ti = found + 1
  }
  return { score, at }
}
