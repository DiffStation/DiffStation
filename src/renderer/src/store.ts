import { create } from 'zustand'
import { LOG_MAX, LOG_PAGE, LOG_PAGE_MAX } from '../../shared/api'
import { mergeLog } from './logMerge'
import type {
  PushToResult,
  CommitSummary,
  PatchApplyResult,
  TerminalShell,
  PatchApplyRequest,
  PatchInfo,
  PatchSource,
  AppSettings,
  Branch,
  BranchRef,
  Commit,
  CommitSearchField,
  CommitSearchResult,
  CompareMode,
  CompareResult,
  DeletedBranch,
  DeletedTag,
  DeviceCodeInfo,
  FastForwardResult,
  GitHubAccount,
  HostAccount,
  HostKind,
  HostSignInRequest,
  GitHubRepo,
  HeadState,
  IdentityInfo,
  InteractiveRebasePlan,
  MergeResult,
  NewPullRequest,
  PullRequest,
  PullRequestDetail,
  PullRequestList,
  Issue,
  LaunchResult,
  IssueDetail,
  IssueList,
  OperationProgress,
  PickResult,
  RebaseResult,
  ResetMode,
  ProgressPhase,
  RemoteInfo,
  RepoInfo,
  RepoStatus,
  StashApplyResult,
  WatchStatus,
  StashEntry,
  StashSaveOptions,
  UndoOutcome,
  UndoStep,
  UpdateStatus
} from '../../shared/api'
import type { LineAction } from '../../shared/patch'
import { accountFor, anyAccount, hostLabel, isHosted, repoHost } from './githubHosts'
import { pullTerms } from '../../shared/hosting'
import { issueBranchName } from './issueRefs'
import { repoNameFromUrl } from '../../shared/repoName'
import { applyTheme } from './theme'
import { disposeTerminal, focusTerminal, setTerminalHooks, terminalExited, writeTerminal } from './terminals'

export type View = 'changes' | 'history' | 'stashes' | 'files' | 'pulls' | 'issues' | 'compare'
export type FileMode = 'changes' | 'history' | 'blame'
export type Dialog = null | 'applyPatch' | 'filesPatch' | 'clone' | 'branch' | 'identity' | 'stash' | 'reset' | 'renameBranch' | 'deleteBranch' | 'rebase' | 'forcePush' | 'settings' | 'createRef' | 'interactiveRebase' | 'createPull' | 'palette' | 'shortcuts' | 'publish' | 'fork' | 'changelog' | 'remotes' | 'pushTo' | 'pullFrom' | 'upstream'

/** What the Remotes dialog shows: the list, the form for a new remote, or one remote's settings. */
export type RemotesMode = { mode: 'list' } | { mode: 'add' } | { mode: 'edit'; name: string }

/** Git's errors when it doesn't know who you are (no user.name / user.email). */
const MISSING_IDENTITY = /Please tell me who you are|unable to auto-detect email|empty ident name|Author identity unknown/i
export type Selection =
  | { kind: 'file'; path: string; staged: boolean; untracked: boolean }
  | { kind: 'commit'; sha: string }
  | { kind: 'stash'; index: number; sha: string }
/** A recorded action: what undoes it and what does it again. `label` reads after "Undo ". */
export interface UndoEntry {
  label: string
  undo: UndoStep[]
  redo: UndoStep[]
}
/** How run() records an action: from where HEAD was before and after it. null = nothing to record. */
export interface UndoSpec {
  label: string
  make(before: HeadState, after: HeadState): Omit<UndoEntry, 'label'> | null
}

/** The action moved the current branch (or detached HEAD) to another commit. */
export function moveUndo(label: string, mode: 'soft' | 'mixed' | 'keep'): UndoSpec {
  return {
    label,
    make: (b, a) =>
      b.oid && a.oid && b.oid !== a.oid && b.branch === a.branch
        ? {
            undo: [{ kind: 'move', branch: a.branch, from: a.oid, to: b.oid, mode }],
            redo: [{ kind: 'move', branch: b.branch, from: b.oid, to: a.oid, mode }]
          }
        : null
  }
}

/** The action checked out another branch or commit. */
export function switchUndo(label: string): UndoSpec {
  return {
    label,
    make: (b, a) =>
      b.oid && a.oid && (b.branch !== a.branch || (!a.branch && b.oid !== a.oid))
        ? {
            undo: [{ kind: 'switch', expect: a, to: { branch: b.branch, oid: b.oid } }],
            redo: [{ kind: 'switch', expect: b, to: { branch: a.branch, oid: a.oid } }]
          }
        : null
  }
}

/** A new branch at `sha` (null: at HEAD), checked out or not. */
export function createBranchUndo(name: string, sha: string | null, checkout: boolean): UndoSpec {
  return {
    label: `new branch ${name}`,
    make: (b, a) => {
      const at = sha ?? (checkout ? a.oid : b.oid)
      if (!at || !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(at)) return null
      const switched = checkout && !!b.oid && !!a.oid && b.branch !== a.branch
      return {
        undo: [
          ...(switched ? [{ kind: 'switch' as const, expect: a, to: { branch: b.branch, oid: b.oid! } }] : []),
          { kind: 'deleteBranch', name, sha: at }
        ],
        redo: [
          { kind: 'restoreBranch', name, sha: at, upstream: null },
          ...(switched ? [{ kind: 'switch' as const, expect: b, to: { branch: a.branch, oid: a.oid! } }] : [])
        ]
      }
    }
  }
}

/** What the Compare view's diff pane shows. */
export type CompareSelection = { kind: 'all' } | { kind: 'file'; path: string; oldPath?: string } | { kind: 'commit'; sha: string }

interface State {
  repos: RepoInfo[]
  repoId: string | null
  status: RepoStatus | null
  branches: Branch[]
  commits: Commit[]
  /** How many commits History has loaded (at least a page): loading from scratch loads that many. */
  logLimit: number
  logMore: boolean
  logLoadingMore: boolean
  /** The current repository's commits have been loaded once (until then History says it is loading). */
  logLoaded: boolean
  /** Git's index for walking history is being written, so History will load faster. */
  logIndexing: boolean
  stashes: StashEntry[]
  /** The current repository's remotes (null until loaded). */
  remotes: RemoteInfo[] | null
  view: View
  selection: Selection | null
  diff: string
  /** The selected commit's files (without diffs); `diff` then holds only its message. */
  commitSummary: CommitSummary | null
  busy: string | null
  /** Informational message (not an error), e.g. the result of a merge. */
  notice: string | null
  /** A button shown with the notice, e.g. Undo after a reset. */
  noticeAction: { label: string; run(): void } | null
  /** The file shown in the Files view, and how. */
  file: { path: string; mode: FileMode; rev: string | null } | null
  /** The branch the rename / delete dialog acts on. */
  branchTarget: Branch | null
  remotesMode: RemotesMode
  /** The local branch the upstream dialog changes. */
  upstreamBranch: string | null
  /** The commit the reset dialog resets to. */
  resetTarget: Commit | null
  /** Where the changelog dialog starts: a commit id, or null for the newest tag. */
  changelogFrom: string | null
  /** What the create-branch / create-tag dialog creates, and on which commit. */
  refTarget: { kind: 'branch' | 'tag'; commit: Commit } | null
  /** The oldest commit the interactive rebase dialog edits (it and everything after it). */
  interactiveFrom: Commit | null
  /** Pull requests of the repository's GitHub remote (loaded when the view opens). */
  pulls: {
    filter: 'open' | 'closed'
    list: PullRequestList | null
    loading: boolean
    error: string | null
    selected: number | null
    detail: PullRequestDetail | null
    detailLoading: boolean
    detailError: string | null
  }
  /** Issues of the repository's GitHub remote (loaded when the view opens). */
  issues: {
    filter: 'open' | 'closed'
    list: IssueList | null
    loading: boolean
    error: string | null
    selected: number | null
    detail: IssueDetail | null
    detailLoading: boolean
    detailError: string | null
  }
  /** Open issues for the commit message's #-suggestions (loaded on first use per repository). */
  issueSuggest: { repoId: string; issues: Issue[] } | null
  /** The commit message being written, per repository (kept while other views are open). */
  commitDrafts: Record<string, { summary: string; description: string }>
  /** Name to prefill in the Create branch dialog (from an issue). */
  branchNameDraft: string | null
  /** The Compare view: what was compared last, and what is shown of it. */
  compare: {
    base: string
    head: string
    mode: CompareMode
    result: CompareResult | null
    loading: boolean
    error: string | null
    tab: 'commits' | 'files'
    selected: CompareSelection | null
    diff: string
    diffLoading: boolean
  }
  /** Undo / redo for the open repository (newest last). */
  history: { undo: UndoEntry[]; redo: UndoEntry[] }
  /** A branch dropped on another: where, and the menu of what to do. */
  drop: { source: BranchRef; target: BranchRef; x: number; y: number } | null
  /** History search; text '' = not searching. */
  search: {
    text: string
    field: CommitSearchField
    result: CommitSearchResult | null
    loading: boolean
    error: string | null
  }
  /** Progress of the running fetch/pull/push, if Git reported any. */
  progress: OperationProgress | null
  error: string | null
  dialog: Dialog
  /** user.name / user.email for the current repository; null until loaded. */
  identity: IdentityInfo | null
  account: GitHubAccount | null
  /** The section the settings dialog opens at next (then cleared). */
  settingsSection: string | null
  /** The built-in terminal panel: its tabs, which one shows, and whether the panel is open. */
  terminal: TerminalState
  toggleTerminal(): Promise<void>
  /** Open another terminal, with this shell (a path from the shell list) or the default one. */
  newTerminal(shell?: string): Promise<void>
  /** Find the shells on this computer again (for the shell menu). */
  loadTerminalShells(): Promise<TerminalShell[]>
  closeTerminal(id: string): Promise<void>
  showTerminal(id: string): void
  /** The GitHub Enterprise Server account (signed in with a token), if any. */
  enterpriseAccount: GitHubAccount | null
  /** Sign in to a GitHub Enterprise Server; throws with what to fix. */
  enterpriseSignIn(server: string, token: string): Promise<void>
  enterpriseSignOut(): Promise<void>
  /** GitLab, Gitea / Forgejo and Bitbucket accounts (signed in with tokens). */
  hostAccounts: HostAccount[]
  /** Sign in to one of them; throws with what to fix. */
  hostSignIn(request: HostSignInRequest): Promise<HostAccount>
  hostSignOut(kind: HostKind, host: string): Promise<void>
  /** null = no sign-in in progress; 'starting' = waiting for a code; otherwise the code to show. */
  signIn: null | 'starting' | DeviceCodeInfo
  /** The signed-in user's GitHub repositories; null until loaded. */
  githubRepos: GitHubRepo[] | null
  githubReposLoading: boolean
  githubReposError: string | null
  /** App preferences; null until loaded. */
  settings: AppSettings | null
  /** App update status (null until the main process answers). */
  update: UpdateStatus | null
  /** The "ready to install" banner was dismissed (until the next version is ready). */
  updateDismissed: string | null
  /** Check for a new version now; with `report`, the outcome also shows as a notice or error. */
  checkForUpdates(report?: boolean): Promise<void>
  /** Quit, install the downloaded version and start it. */
  installUpdate(): Promise<void>

  init(): Promise<void>
  /** Save some settings. Throws on invalid values, so the settings screen can show the problem. */
  updateSettings(changes: Partial<AppSettings>): Promise<void>
  startSignIn(): Promise<void>
  cancelSignIn(): void
  signOut(): Promise<void>
  loadGitHubRepos(): Promise<void>
  selectRepo(id: string): Promise<void>
  /** Repositories open as tabs, in tab order (remembered between runs). */
  tabs: string[]
  /** Close a repository's tab (it stays in the list); closing the open one shows its neighbour. */
  closeTab(id: string): Promise<void>
  /** Move a tab to another place in the strip. */
  moveTab(id: string, to: number): void
  /** Show the next (1) or previous (-1) tab, wrapping around. */
  cycleTab(step: 1 | -1): Promise<void>
  /** Reload everything: status, branches, history, stashes. */
  refresh(): Promise<void>
  /** Load more of History (twice as many as now), if there are more. */
  loadMoreCommits(): Promise<void>
  /** Load History until it includes `sha` (or all of it is loaded). Returns whether it is there. */
  revealCommit(sha: string): Promise<boolean>
  /** Reload only the status and the open diff (after files changed). */
  refreshStatus(): Promise<void>
  /** Whether the open repository is watched for outside changes. */
  watch: WatchStatus | null
  loadIdentity(): Promise<void>
  /**
   * Run a repo action with a busy label; errors go to the error banner. Returns success.
   * With `undo`, a successful action that changed something is added to the undo history.
   */
  run(label: string, action: (repoId: string) => Promise<unknown>, undo?: UndoSpec): Promise<boolean>
  /** Make a patch and save it to a file the user picks. */
  savePatch(source: PatchSource): Promise<void>
  /** Make a patch and put it on the clipboard. */
  copyPatch(source: PatchSource): Promise<void>
  /** The patch file being applied: what it holds (for the apply dialog). */
  patchToApply: { name: string; text: string; info: PatchInfo } | null
  /** Pick a patch file (or take one dropped on the window) and show what applying it would do. */
  openPatch(file?: { name: string; text: string }): Promise<void>
  applyPatch(request: PatchApplyRequest): Promise<boolean>
  /** Undo / redo the newest recorded action. */
  undo(): Promise<void>
  redo(): Promise<void>
  select(selection: Selection | null): void
  /** Stage / unstage / discard some lines of the selected file's diff. */
  applyLines(action: LineAction, lines: number[]): Promise<void>
  setView(view: View): void
  setDialog(dialog: Dialog): void
  setError(error: string | null): void
  setNotice(notice: string | null): void
  /** Merge a branch into the current branch (asks nothing: confirm before calling). */
  mergeBranch(name: string): Promise<void>
  /** Cherry-pick or revert a commit onto the current branch (asks nothing: confirm before calling). */
  pickCommit(kind: 'cherry-pick' | 'revert', commit: Commit): Promise<void>
  openReset(commit: Commit): void
  /** Open the changelog dialog, starting after `from` (a commit id), or at the newest tag. */
  openChangelog(from?: string | null): void
  /** Search History (results replace the graph until the text is cleared). */
  setSearch(text: string, field: CommitSearchField): void
  /** Run the current search now (setSearch waits until typing pauses). */
  runSearch(): Promise<void>
  openCreateRef(kind: 'branch' | 'tag', commit: Commit): void
  openInteractiveRebase(from: Commit): void
  /** Open the Compare view on base and head (with no refs: keep what it showed, or pick sensible defaults). */
  openCompare(base?: string, head?: string, mode?: CompareMode): void
  /** Compare base with head (quiet: keep showing the old result while it loads, e.g. after a refresh). */
  runCompare(base: string, head: string, mode: CompareMode, quiet?: boolean): Promise<void>
  selectCompare(selected: CompareSelection | null): Promise<void>
  setCompareTab(tab: 'commits' | 'files'): void
  openDrop(source: BranchRef, target: BranchRef, x: number, y: number): void
  closeDrop(): void
  /** Move local branch `target` (not checked out) ahead to `to`; expectedSha is where it was seen. */
  fastForwardBranch(target: Branch, to: Branch, expectedSha: string): Promise<void>
  loadPulls(filter?: 'open' | 'closed'): Promise<void>
  loadIssues(filter?: 'open' | 'closed'): Promise<void>
  selectIssue(number: number | null): Promise<void>
  /** Show an issue (or a pull request: GitHub numbers them together) in the Issues view. */
  openIssue(number: number): void
  /** Add "Fixes #n" (or a plain reference) to the commit message and switch to Changes. */
  mentionIssue(issue: Issue, closes: boolean): void
  /** Open the Create branch dialog with a name made from the issue. */
  branchForIssue(issue: Issue): void
  loadIssueSuggestions(): Promise<void>
  setCommitDraft(patch: Partial<{ summary: string; description: string }>): void
  selectPull(number: number | null): Promise<void>
  checkoutPull(pr: PullRequest): Promise<void>
  /** Create a pull request for the current branch, pushing it first if asked. Returns success. */
  createPull(pr: NewPullRequest, pushFirst: boolean): Promise<boolean>
  /** Run an interactive rebase (the dialog confirms first). Returns success (the dialog stays open on failure). */
  interactiveRebase(plan: InteractiveRebasePlan, summary: string, rewritesPushed: boolean): Promise<boolean>
  /** Returns success (the dialog stays open on failure). */
  createBranchAt(name: string, commit: Commit, checkout: boolean): Promise<boolean>
  createTag(name: string, commit: Commit, message: string | null): Promise<boolean>
  deleteTag(name: string): Promise<void>
  pushTag(name: string): Promise<void>
  /** Check out a commit as a detached HEAD (asks nothing: confirm before calling). */
  checkoutCommit(commit: Commit): Promise<void>
  /** Check out a branch (local, or remote: creates or switches to the local branch tracking it). */
  checkoutBranch(name: string, remote: boolean): Promise<void>
  openBranchDialog(kind: 'renameBranch' | 'deleteBranch' | 'rebase', branch: Branch): void
  openRemotes(mode: RemotesMode): void
  /** Choose what a local branch tracks. */
  openUpstream(branch: string): void
  fetchRemote(name: string): Promise<boolean>
  /** Pull one remote branch into the current branch, once. */
  pullFrom(remote: string, branch: string): Promise<boolean>
  /** Push the current branch to remotes; a failure on some of several is reported, the rest still go. */
  pushToRemotes(remotes: string[], remoteBranch: string, setUpstream: boolean): Promise<boolean>
  /** Rebase the current branch onto branchTarget (the dialog confirms first). Returns success. */
  rebaseOnto(autostash: boolean, expectedHead: string): Promise<boolean>
  forcePush(expectedLocalSha: string, expectedRemoteSha: string, label: string): Promise<boolean>
  /** Returns success (dialogs stay open on failure). */
  renameBranch(oldName: string, newName: string, unsetUpstream: boolean): Promise<boolean>
  deleteBranch(branch: Branch, options: { force: boolean; deleteUpstream: boolean; expectedSha: string }): Promise<boolean>
  /** Show a file's history or blame (of the working copy, or as of commit `rev`) in the Files view. */
  openFile(path: string, mode: FileMode, rev?: string | null): void
  /** Show a commit in the History view. */
  showCommitInHistory(sha: string): void
  /** Reset to resetTarget (the dialog confirms first). Returns success. */
  resetTo(mode: ResetMode, expectedHead: string): Promise<boolean>
  /** Stash the working copy. Returns success (the dialog stays open on failure). */
  saveStash(options: StashSaveOptions): Promise<boolean>
  /** Apply or pop a stash entry (asks nothing: confirm before calling). */
  applyStash(entry: StashEntry, pop: boolean): Promise<void>
  dropStash(entry: StashEntry): Promise<void>
  addRepo(kind: 'add' | 'init'): Promise<void>
  /** Set while a clone runs (after the destination folder is chosen). */
  clone: { name: string; progress: ProgressPhase; cancelling: boolean } | null
  /** Clone into parent/<name>; with no parent, the user picks a folder first. */
  cloneRepo(url: string, parent?: string | null): Promise<void>
  cancelClone(): void
  removeCurrentRepo(): Promise<void>
}

const api = window.api
const NO_PULLS: State['pulls'] = {
  filter: 'open',
  list: null,
  loading: false,
  error: null,
  selected: null,
  detail: null,
  detailLoading: false,
  detailError: null
}
const NO_ISSUES: State['issues'] = {
  filter: 'open',
  list: null,
  loading: false,
  error: null,
  selected: null,
  detail: null,
  detailLoading: false,
  detailError: null
}
const NO_DRAFT = { summary: '', description: '' }

const NO_COMPARE: State['compare'] = {
  base: '',
  head: '',
  mode: 'since-split',
  result: null,
  loading: false,
  error: null,
  tab: 'commits',
  selected: null,
  diff: '',
  diffLoading: false
}
const NO_SEARCH: State['search'] = { text: '', field: 'all', result: null, loading: false, error: null }
let searchTimer: ReturnType<typeof setTimeout> | null = null
/** Undo history per repository (kept while the app runs, also when switching repositories). */
const histories = new Map<string, State['history']>()
const MAX_UNDO = 100
/**
 * Where History's commits came from. Pages continue `base`'s order (the tips when the list was
 * loaded from scratch: that order never changes) after the `taken` commits already read from it;
 * `tips` are the tips the list has since been brought up to date with, `signature` theirs, and
 * `removed` the commits of `base` no branch reaches any more (left out of later pages).
 * Replaced, never changed, so a load can tell whether another one finished first.
 */
interface LogSnapshot {
  repoId: string
  signature: string
  base: string[]
  tips: string[]
  taken: number
  removed: Set<string>
}
let logSnap: LogSnapshot | null = null
/** Loading History from scratch slower than this: see whether Git's history index is missing. */
const SLOW_LOG_MS = 2000
/** Repositories whose history index was checked (and written if missing) while the app runs. */
const indexTried = new Set<string>()
/** The History load running now, if any. */
let logInFlight: { repoId: string; done: Promise<void> } | null = null
/** More commits than this added or removed at once: loading from scratch is simpler. */
const LOG_CHANGES_MAX = 5000

let identityPrompted = false
let changesSubscribed = false

export interface TerminalTab {
  id: string
  /** The shell's name and the folder it started in. */
  shell: string
  cwd: string
  /** Set once the shell has exited. */
  exitCode: number | null
}

export interface TerminalState {
  open: boolean
  tabs: TerminalTab[]
  active: string | null
  starting: boolean
  /** Why a terminal could not start (shown in the panel). */
  error: string | null
  /** The shells found on this computer, the default first (loaded when first needed). */
  shells: TerminalShell[] | null
}

const NO_TERMINAL: TerminalState = { open: false, tabs: [], active: null, starting: false, error: null, shells: null }
// What DiffStation was started with: taken once, even when init() runs twice (StrictMode).
let launches: Promise<LaunchResult[]> | null = null
const LAST_REPO_KEY = 'diffstation.lastRepo'
const TABS_KEY = 'diffstation.tabs'

function savedTabs(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(TABS_KEY) ?? '[]')
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}
function saveTabs(tabs: string[]): string[] {
  localStorage.setItem(TABS_KEY, JSON.stringify(tabs))
  return tabs
}

/** "2 commits, 5 files" / "3 files". */
function describePatch(commits: number, files: number): string {
  const f = `${files} ${files === 1 ? 'file' : 'files'}`
  return commits ? `${commits} ${commits === 1 ? 'commit' : 'commits'}, ${f}` : f
}

export function errorMessage(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e)
  return msg.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '')
}

/** The selection after a refresh: a file only if it still has changes on the same side; a stash follows its commit. */
function keepSelection(cur: Selection | null, status: RepoStatus, stashes: StashEntry[]): Selection | null {
  if (cur?.kind === 'file') {
    const keep = status.files.some((f) => f.path === cur.path && (cur.staged ? f.index !== null : f.worktree !== null))
    return keep ? cur : null
  }
  if (cur?.kind === 'stash') {
    // Entries move when others are added or dropped.
    const entry = stashes.find((s) => s.sha === cur.sha)
    return !entry ? null : entry.index === cur.index ? cur : { kind: 'stash', index: entry.index, sha: entry.sha }
  }
  return cur
}

export const useStore = create<State>((set, get) => {
  async function loadDiff(): Promise<void> {
    const { repoId, selection } = get()
    if (!repoId || !selection) {
      set({ diff: '' })
      return
    }
    try {
      if (selection.kind === 'commit') {
        // Only the message and the list of files: each file's diff loads when it is opened.
        const summary = await api.commitSummary(repoId, selection.sha)
        if (get().selection === selection) set({ diff: summary.show, commitSummary: summary })
        return
      }
      const diff =
        selection.kind === 'stash'
          ? await api.stashShow(repoId, { index: selection.index, sha: selection.sha })
          : await api.diff(repoId, selection)
      if (get().selection === selection) set({ diff, commitSummary: null })
    } catch (e) {
      set({ diff: '', error: errorMessage(e) })
    }
  }

  /**
   * Bring History's commits up to date: nothing when no branch, tag or HEAD moved, only what
   * changed when that is little, else load as many as are shown from scratch.
   */
  async function loadLog(repoId: string): Promise<void> {
    // One load at a time per repository: a refresh while a slow first load runs waits for it
    // (then finds nothing moved) instead of starting the same slow load again.
    while (logInFlight?.repoId === repoId) await logInFlight.done.catch(() => undefined)
    const done = loadLogNow(repoId)
    logInFlight = { repoId, done }
    try {
      await done
    } finally {
      if (logInFlight?.done === done) logInFlight = null
    }
  }

  async function loadLogNow(repoId: string): Promise<void> {
    // Another load finishing first makes this one start over (at most a few times).
    for (let attempt = 0; attempt < 3; attempt++) {
      const snap = logSnap?.repoId === repoId ? logSnap : null
      const state = await api.logState(repoId)
      if (get().repoId !== repoId) return
      if (logSnap !== snap && logSnap?.repoId === repoId) continue
      if (snap && snap.signature === state.signature) {
        if (!get().logLoaded) set({ logLoaded: true })
        return
      }
      if (snap) {
        const labelled = get().commits.filter((c) => c.refs.length > 0).map((c) => c.sha)
        const changes = await api.logChanges(repoId, snap.tips, state.tips, labelled, LOG_CHANGES_MAX)
        if (get().repoId !== repoId) return
        if (logSnap !== snap) continue
        const merged = changes && mergeLog(get().commits, changes, get().logMore)
        if (changes && merged) {
          const removed = new Set(snap.removed)
          for (const sha of changes.removed) removed.add(sha)
          for (const c of changes.added) removed.delete(c.sha)
          logSnap = { ...snap, signature: state.signature, tips: state.tips, removed }
          set({ commits: merged, logLimit: Math.max(LOG_PAGE, merged.length) })
          return
        }
      }
      const limit = Math.max(LOG_PAGE, Math.min(get().logLimit, LOG_MAX))
      const started = performance.now()
      const commits = await api.logRange(repoId, state.tips, 0, limit)
      if (get().repoId !== repoId) return
      if (logSnap !== snap) continue
      logSnap = { repoId, signature: state.signature, base: state.tips, tips: state.tips, taken: commits.length, removed: new Set() }
      set({ commits, logLimit: limit, logMore: commits.length >= limit && limit < LOG_MAX, logLoaded: true })
      if (performance.now() - started > SLOW_LOG_MS) void speedUpHistory(repoId)
      return
    }
  }

  /**
   * History was slow to load: in a large repository without a commit-graph, Git reads every
   * commit before it can list them in date order. Write one (as `git gc` would) and load again.
   * Once per repository while the app runs, whether it helps or not.
   */
  async function speedUpHistory(repoId: string): Promise<void> {
    if (indexTried.has(repoId)) return
    indexTried.add(repoId)
    try {
      if (await api.hasCommitGraph(repoId)) return
      if (get().repoId === repoId) set({ logIndexing: true })
      await api.writeCommitGraph(repoId)
      if (get().repoId !== repoId) return
      // Load again from scratch: now in a fraction of the time.
      logSnap = null
      await loadLog(repoId)
    } catch (e) {
      console.warn('Could not write the commit-graph:', errorMessage(e))
    } finally {
      if (get().repoId === repoId) set({ logIndexing: false })
    }
  }

  function setHistory(repoId: string, history: State['history']): void {
    histories.set(repoId, history)
    if (get().repoId === repoId) set({ history })
  }

  async function undoRedo(direction: 'undo' | 'redo'): Promise<void> {
    const { repoId, busy } = get()
    if (!repoId || busy) return
    const entry = histories.get(repoId)?.[direction].at(-1)
    if (!entry) return
    const out: { r?: UndoOutcome } = {}
    const ok = await get().run(`${direction === 'undo' ? 'Undoing' : 'Redoing'} ${entry.label}`, async (id) => {
      out.r = await api.applyUndoSteps(id, direction === 'undo' ? entry.undo : entry.redo)
    })
    // Failed (e.g. --keep refusing to overwrite edited files): keep it, to try again once fixed.
    if (!ok || !out.r) return
    if (!out.r.done) {
      // Older entries build on the same state, so they no longer fit either.
      setHistory(repoId, { undo: [], redo: [] })
      set({
        error: `Can't ${direction} ${entry.label}: ${out.r.stale}.

The repository changed since, so nothing was changed. The undo history was cleared.`
      })
      return
    }
    const h = histories.get(repoId) ?? { undo: [], redo: [] }
    setHistory(
      repoId,
      direction === 'undo'
        ? { undo: h.undo.slice(0, -1), redo: [...h.redo, entry] }
        : { undo: [...h.undo, entry].slice(-MAX_UNDO), redo: h.redo.slice(0, -1) }
    )
    set({
      notice: `${direction === 'undo' ? 'Undone' : 'Redone'}: ${entry.label}.`,
      noticeAction: { label: direction === 'undo' ? 'Redo' : 'Undo', run: () => void undoRedo(direction === 'undo' ? 'redo' : 'undo') }
    })
  }

  /** An Undo button for the notice, if the action just recorded is on top of the undo history. */
  function undoButton(label: string): State['noticeAction'] {
    return get().history.undo.at(-1)?.label === label ? { label: 'Undo', run: () => void undoRedo('undo') } : null
  }

  // At most one refresh runs at a time; changes meanwhile queue one more (the bigger kind wins).
  let refreshing: Promise<void> | null = null
  let queued: 'status' | 'full' | null = null
  function queueRefresh(kind: 'status' | 'full') {
    if (refreshing) {
      queued = queued === 'full' || kind === 'full' ? 'full' : 'status'
      return
    }
    refreshing = (kind === 'full' ? get().refresh() : get().refreshStatus()).finally(() => {
      refreshing = null
      const next = queued
      queued = null
      if (next) queueRefresh(next)
    })
  }

  async function openRepo(repo: RepoInfo | null): Promise<void> {
    if (!repo) return
    set({ repos: await api.listRepos() })
    await get().selectRepo(repo.id)
  }

  /** A folder or task DiffStation was started with (File Explorer, the jump list, a command line). */
  async function handleLaunch(result: LaunchResult): Promise<void> {
    if (result.kind === 'open') await openRepo(result.repo)
    else if (result.kind === 'error') set({ error: result.message })
    else if (result.kind === 'clone') get().setDialog('clone')
    else await get().addRepo('add')
  }

  return {
    repos: [],
    repoId: null,
    status: null,
    branches: [],
    commits: [],
    logLimit: LOG_PAGE,
    logMore: false,
    logLoadingMore: false,
    logLoaded: false,
    logIndexing: false,
    stashes: [],
    remotes: null,
    view: 'changes',
    selection: null,
    diff: '',
    commitSummary: null,
    busy: null,
    notice: null,
    noticeAction: null,
    resetTarget: null,
    changelogFrom: null,
    branchTarget: null,
    remotesMode: { mode: 'list' },
    upstreamBranch: null,
    file: null,
    progress: null,
    error: null,
    dialog: null,
    identity: null,

    watch: null,

    async refreshStatus() {
      const { repoId } = get()
      if (!repoId) return
      try {
        const status = await api.status(repoId)
        if (get().repoId !== repoId) return
        set({ status, selection: keepSelection(get().selection, status, get().stashes) })
        await loadDiff()
      } catch (e) {
        set({ error: errorMessage(e) })
      }
    },

    async loadIdentity() {
      const { repoId } = get()
      try {
        const identity = await api.gitIdentity(repoId)
        if (get().repoId !== repoId) return
        set({ identity })
        // Ask once per session when the identity is missing, so the first commit doesn't fail.
        const missing = !identity.effective.name || !identity.effective.email
        if (missing && !identityPrompted && !get().dialog) {
          identityPrompted = true
          set({ dialog: 'identity' })
        }
      } catch (e) {
        set({ error: errorMessage(e) })
      }
    },
    account: null,
    enterpriseAccount: null,
    settingsSection: null,

    terminal: NO_TERMINAL,

    async toggleTerminal() {
      const t = get().terminal
      if (t.open) return set({ terminal: { ...t, open: false } })
      set({ terminal: { ...t, open: true } })
      if (t.tabs.length === 0) await get().newTerminal()
      else if (t.active) focusTerminal(t.active)
    },

    async loadTerminalShells() {
      const { shells } = await api.terminalShells()
      set((s) => ({ terminal: { ...s.terminal, shells } }))
      return shells
    },

    async newTerminal(shell) {
      const t = get().terminal
      if (t.starting) return
      set({ terminal: { ...t, open: true, starting: true, error: null } })
      try {
        const info = await api.terminalStart(get().repoId, 80, 24, shell ?? null)
        const tab: TerminalTab = { id: info.id, shell: info.shell, cwd: info.cwd, exitCode: null }
        set((s) => ({ terminal: { ...s.terminal, starting: false, tabs: [...s.terminal.tabs, tab], active: tab.id } }))
      } catch (e) {
        set((s) => ({ terminal: { ...s.terminal, starting: false, error: errorMessage(e) } }))
      }
    },

    async closeTerminal(id) {
      const t = get().terminal
      const i = t.tabs.findIndex((x) => x.id === id)
      if (i === -1) return
      const tabs = t.tabs.filter((x) => x.id !== id)
      const active = t.active === id ? (tabs[i] ?? tabs[i - 1] ?? null)?.id ?? null : t.active
      set({ terminal: { ...t, tabs, active, open: tabs.length > 0 && t.open } })
      disposeTerminal(id)
      if (t.tabs[i].exitCode === null) await api.terminalKill(id).catch(() => undefined)
      if (active) focusTerminal(active)
    },

    showTerminal(id) {
      set((s) => ({ terminal: { ...s.terminal, active: id } }))
      focusTerminal(id)
    },
    async enterpriseSignIn(server, token) {
      const enterpriseAccount = await api.enterpriseSignIn(server, token)
      // Remotes on the server count as GitHub remotes now; repository lists include its repositories.
      set({ enterpriseAccount, githubRepos: null, githubReposError: null, pulls: NO_PULLS, issues: NO_ISSUES, issueSuggest: null })
      await get().refresh()
    },
    async enterpriseSignOut() {
      await api.enterpriseSignOut()
      set({ enterpriseAccount: null, githubRepos: null, githubReposError: null, pulls: NO_PULLS, issues: NO_ISSUES, issueSuggest: null })
      await get().refresh()
    },
    hostAccounts: [],
    async hostSignIn(request) {
      const account = await api.hostSignIn(request)
      // Remotes on the host are recognized now; repository lists include its repositories.
      set((s) => ({
        hostAccounts: [...s.hostAccounts.filter((a) => a.host !== account.host), account],
        githubRepos: null,
        githubReposError: null,
        pulls: NO_PULLS,
        issues: NO_ISSUES,
        issueSuggest: null
      }))
      await get().refresh()
      return account
    },
    async hostSignOut(kind, host) {
      await api.hostSignOut(kind, host)
      set((s) => ({
        hostAccounts: s.hostAccounts.filter((a) => !(a.kind === kind && a.host === host)),
        githubRepos: null,
        githubReposError: null,
        pulls: NO_PULLS,
        issues: NO_ISSUES,
        issueSuggest: null
      }))
      await get().refresh()
    },
    signIn: null,
    githubRepos: null,
    githubReposLoading: false,
    githubReposError: null,
    settings: null,
    update: null,
    updateDismissed: null,
    async checkForUpdates(report = false) {
      if (report) set({ error: null, notice: null, noticeAction: null })
      try {
        const u = await api.checkForUpdates()
        set({ update: u, updateDismissed: null })
        if (!report) return
        if (u.state === 'up-to-date') set({ notice: `DiffStation ${u.currentVersion} is the newest version.` })
        else if (u.state === 'error' || u.state === 'unsupported') set({ error: `Couldn’t update DiffStation: ${u.reason}` })
      } catch (e) {
        set({ error: errorMessage(e) })
      }
    },
    async installUpdate() {
      if (get().busy) return set({ error: 'Wait for the current action to finish, then restart to update.' })
      try {
        await api.installUpdate()
      } catch (e) {
        set({ error: errorMessage(e) })
      }
    },

    async updateSettings(changes) {
      const settings = await api.updateSettings(changes)
      applyTheme(settings.theme)
      set({ settings })
    },

    async loadGitHubRepos() {
      if (get().githubReposLoading) return
      set({ githubReposLoading: true, githubReposError: null })
      try {
        const githubRepos = await api.githubRepos()
        set({ githubRepos, githubReposLoading: false })
      } catch (e) {
        set({ githubReposLoading: false, githubReposError: errorMessage(e) })
      }
    },

    async startSignIn() {
      if (get().signIn) return
      set({ signIn: 'starting', error: null })
      try {
        const code = await api.githubSignInStart()
        if (get().signIn !== 'starting') return // cancelled meanwhile
        set({ signIn: code })
        const account = await api.githubSignInWait()
        if (get().signIn !== code) return
        set({ account, signIn: null })
        if (get().view === 'pulls') void get().loadPulls()
        if (get().view === 'issues') void get().loadIssues()
      } catch (e) {
        // A cancel also rejects the wait; only report errors for the sign-in still on screen.
        if (get().signIn !== null) set({ signIn: null, error: errorMessage(e) })
      }
    },

    cancelSignIn() {
      set({ signIn: null })
      void api.githubSignInCancel()
    },

    async signOut() {
      await api.githubSignOut()
      set({ account: null, githubRepos: null, githubReposError: null, pulls: NO_PULLS, issues: NO_ISSUES, issueSuggest: null })
    },

    async init() {
      // Outside changes to the open repository (editor saves, terminal commits, …).
      // Subscribe once: init() can run twice (React StrictMode in development).
      if (!changesSubscribed) {
        changesSubscribed = true
        api.onLaunch((result) => void handleLaunch(result))
        // Terminals of an earlier page load (a reload) are gone from this page: close them.
        void api.terminalKill(null).catch(() => undefined)
        setTerminalHooks({
          input: (id, data) => void api.terminalWrite(id, data).catch(() => undefined),
          resize: (id, cols, rows) => void api.terminalResize(id, cols, rows).catch(() => undefined),
          closeExited: (id) => void get().closeTerminal(id)
        })
        api.onTerminal((event) => {
          if (event.kind === 'data') return writeTerminal(event.id, event.data)
          terminalExited(event.id, event.exitCode)
          set((s) => ({ terminal: { ...s.terminal, tabs: s.terminal.tabs.map((t) => (t.id === event.id ? { ...t, exitCode: event.exitCode } : t)) } }))
        })
        api.onRepoChanged((change) => {
          if (change.repoId !== get().repoId) return
          // The app's own actions refresh when they finish; skip the echo of their changes.
          if (get().busy) return
          queueRefresh(change.git ? 'full' : 'status')
        })
      }
      api.onUpdateStatus((update) => set({ update }))
      void api.updateStatus().then((update) => set({ update }))
      const [account, enterpriseAccount, hostAccounts, settings] = await Promise.all([
        api.githubAccount(),
        api.enterpriseAccount(),
        api.hostAccounts(),
        api.getSettings()
      ])
      applyTheme(settings.theme)
      set({ account, enterpriseAccount, hostAccounts, settings })
      // The shells, for the terminal's shell menu and the command palette (a quick look at the disk).
      void get().loadTerminalShells().catch(() => undefined)
      const first = !launches
      launches ??= api.takeLaunchRequests().catch(() => [])
      const started = await launches
      const repos = await api.listRepos()
      // A folder DiffStation was started with wins over the one open last time.
      const opened = started.filter((r) => r.kind === 'open').pop()
      const last = localStorage.getItem(LAST_REPO_KEY)
      const known = new Set(repos.map((r) => r.id))
      // Tabs remembered: reopen the one that was open (all closed: the start page). First run
      // (nothing remembered yet): the repository open last, or the first one.
      const remembered = localStorage.getItem(TABS_KEY) !== null
      const tabs = [...new Set(savedTabs())].filter((t) => known.has(t))
      const id =
        opened?.repo.id ??
        (remembered ? (tabs.includes(last ?? '') ? last! : tabs[0]) : (repos.find((r) => r.id === last)?.id ?? repos[0]?.id))
      set({ repos, tabs: saveTabs(tabs) })
      if (id) await get().selectRepo(id)
      if (first) for (const r of started) if (r.kind !== 'open') await handleLaunch(r)
    },

    async selectRepo(id) {
      localStorage.setItem(LAST_REPO_KEY, id)
      if (!get().tabs.includes(id)) set({ tabs: saveTabs([...get().tabs, id]) })
      void api.watchRepo(id).then((watch) => {
        if (get().repoId !== id) return
        set({ watch })
        if (!watch.watching) console.warn('Not watching the repository for changes:', watch.error)
      })
      logSnap = null
      set({ repoId: id, watch: null, file: null, status: null, branches: [], commits: [], logLimit: LOG_PAGE, logMore: false, logLoadingMore: false, logLoaded: false, logIndexing: false, stashes: [], remotes: null, selection: null, diff: '', commitSummary: null, error: null, identity: null, search: { ...NO_SEARCH, field: get().search.field }, pulls: NO_PULLS, issues: NO_ISSUES, issueSuggest: null, drop: null, compare: { ...NO_COMPARE, mode: get().compare.mode }, history: histories.get(id) ?? { undo: [], redo: [] } })
      await Promise.all([get().refresh(), get().loadIdentity()])
    },

    async refresh() {
      const { repoId } = get()
      if (!repoId) return
      // History can take seconds in a huge repository: the rest is shown without waiting for it.
      const log = loadLog(repoId).catch((e: unknown) => {
        if (get().repoId === repoId) set({ error: errorMessage(e) })
      })
      try {
        const [status, branches, stashes, remotes] = await Promise.all([api.status(repoId), api.branches(repoId), api.stashes(repoId), api.remotes(repoId)])
        if (get().repoId !== repoId) return
        set({ status, branches, stashes, remotes, selection: keepSelection(get().selection, status, stashes) })
        // The pull requests wait for the remotes to know which GitHub host to ask.
        if (get().view === 'pulls' && !get().pulls.list && !get().pulls.loading) void get().loadPulls()
        if (get().view === 'issues' && !get().issues.list && !get().issues.loading) void get().loadIssues()
        // Search results show branch and tag names too: keep them current.
        if (get().search.text.trim()) void get().runSearch()
        // Branches may have moved: compare again what the Compare view shows.
        const c = get().compare
        if (get().view === 'compare' && c.result && !c.loading) void get().runCompare(c.base, c.head, c.mode, true)
        await loadDiff()
      } catch (e) {
        set({ error: errorMessage(e) })
      }
      await log
    },

    async loadMoreCommits() {
      const { repoId, logMore, logLoadingMore } = get()
      if (!repoId || !logMore || logLoadingMore) return
      set({ logLoadingMore: true })
      try {
        // Pages continue the order the list was loaded in; up to date first, so nothing is missed.
        await loadLog(repoId)
        const snap = logSnap
        if (get().repoId !== repoId || snap?.repoId !== repoId || !get().logMore) return
        const loaded = get().commits.length
        const count = Math.min(Math.max(LOG_PAGE, loaded), LOG_PAGE_MAX, LOG_MAX - loaded)
        const page = count > 0 ? await api.logRange(repoId, snap.base, snap.taken, count) : []
        if (get().repoId !== repoId || logSnap !== snap) return
        const have = new Set(get().commits.map((c) => c.sha))
        const fresh = page.filter((c) => !have.has(c.sha) && !snap.removed.has(c.sha))
        const commits = fresh.length ? [...get().commits, ...fresh] : get().commits
        logSnap = { ...snap, taken: snap.taken + page.length }
        set({ commits, logLimit: Math.max(LOG_PAGE, commits.length), logMore: page.length >= count && count > 0 && commits.length < LOG_MAX })
      } catch (e) {
        if (get().repoId === repoId) set({ error: errorMessage(e) })
      } finally {
        if (get().repoId === repoId) set({ logLoadingMore: false })
      }
    },

    async revealCommit(sha) {
      for (;;) {
        if (get().commits.some((c) => c.sha === sha)) return true
        const { repoId, logMore } = get()
        if (!repoId || !logMore) return false
        while (get().logLoadingMore) await new Promise((r) => setTimeout(r, 50))
        const before = get().commits.length
        await get().loadMoreCommits()
        // No progress (an error, or the repository changed): stop rather than spin.
        if (get().commits.length === before && !get().logLoadingMore && get().logMore) return get().commits.some((c) => c.sha === sha)
      }
    },

    async run(label, action, undo) {
      const { repoId, busy } = get()
      if (!repoId || busy) return false
      set({ busy: label, progress: null, error: null, notice: null, noticeAction: null })
      // Fetch/pull/push report progress; other actions simply never send any.
      const off = api.onProgress((p) => {
        if (p.operation !== 'clone' && p.repoId === repoId) set({ progress: p })
      })
      let ok = true
      try {
        // Read where HEAD is right before and after (not the possibly older status on screen).
        const before = undo ? await api.headState(repoId).catch(() => null) : null
        await action(repoId)
        const after = before ? await api.headState(repoId).catch(() => null) : null
        const entry = undo && before && after ? undo.make(before, after) : null
        if (entry) {
          const h = histories.get(repoId) ?? { undo: [], redo: [] }
          const next = { undo: [...h.undo, { label: undo!.label, ...entry }].slice(-MAX_UNDO), redo: [] }
          histories.set(repoId, next)
          if (get().repoId === repoId) set({ history: next })
        }
      } catch (e) {
        ok = false
        const message = errorMessage(e)
        if (MISSING_IDENTITY.test(message)) {
          set({ error: 'Git needs your name and email before it can record commits.', dialog: 'identity' })
        } else if (/local changes to the following files would be overwritten/i.test(message)) {
          set({ error: message + '\n\nTip: stash your changes first (Stash button), then try again.' })
        } else {
          set({ error: message })
        }
      } finally {
        off()
        set({ busy: null, progress: null })
      }
      await get().refresh()
      return ok
    },

    async savePatch(source) {
      const { repoId } = get()
      if (!repoId) return
      set({ error: null, notice: null, noticeAction: null })
      try {
        const patch = await api.createPatch(repoId, source)
        if (!(await api.saveTextFile('Save patch', patch.name, patch.text))) return
        set({ notice: `Saved the patch (${describePatch(patch.commits, patch.files)}).` })
      } catch (e) {
        set({ error: errorMessage(e) })
      }
    },

    async copyPatch(source) {
      const { repoId } = get()
      if (!repoId) return
      set({ error: null, notice: null, noticeAction: null })
      try {
        const patch = await api.createPatch(repoId, source)
        await api.copyText(patch.text)
        set({ notice: `Copied the patch (${describePatch(patch.commits, patch.files)}).` })
      } catch (e) {
        set({ error: errorMessage(e) })
      }
    },

    async openPatch(given) {
      const { repoId } = get()
      if (!repoId) return
      set({ error: null })
      try {
        const file = given ?? (await api.openTextFile('Apply a patch', 'patch'))
        if (!file) return
        const info = await api.inspectPatch(repoId, file.text)
        set({ patchToApply: { ...file, info }, dialog: 'applyPatch' })
      } catch (e) {
        set({ error: errorMessage(e) })
      }
    },

    async applyPatch(request) {
      const patch = get().patchToApply
      if (!patch) return false
      const out: { result?: PatchApplyResult } = {}
      const ok = await get().run('Applying the patch', async (id) => {
        out.result = await api.applyPatch(id, patch.text, request)
      })
      const r = out.result
      if (!ok || !r) return false
      set({ patchToApply: null, dialog: null })
      const made = r.commits ? `${r.commits} ${r.commits === 1 ? 'commit' : 'commits'} made from ${patch.name}` : ''
      if (r.stopped) {
        get().setView('changes')
        set({ notice: `${made ? `${made}; then a` : 'A'} patch didn’t apply${r.conflicts ? `: resolve ${r.conflicts} conflicted ${r.conflicts === 1 ? 'file' : 'files'}` : ''}. Continue, skip it or abort from the banner.`
        })
      } else if (r.conflicts) {
        get().setView('changes')
        set({ notice: `Applied ${patch.name} with a 3-way merge: resolve ${r.conflicts} conflicted ${r.conflicts === 1 ? 'file' : 'files'}.` })
      } else if (request.mode === 'commits') {
        get().setView('history')
        set({ notice: `${made}.` })
      } else {
        get().setView('changes')
        set({ notice: `Applied ${patch.name} to your files${request.mode === 'index' ? ' and staged the changes' : ''}: review and commit them.` })
      }
      return true
    },

    history: { undo: [], redo: [] },
    undo: () => undoRedo('undo'),
    redo: () => undoRedo('redo'),

    select(selection) {
      set({ selection })
      void loadDiff()
    },

    async applyLines(action, lines) {
      const { selection, diff } = get()
      if (selection?.kind !== 'file') return
      const label = { stage: 'Staging lines', unstage: 'Unstaging lines', discard: 'Discarding lines' }[action]
      const { path, staged, untracked } = selection
      await get().run(label, (id) => api.applyLines(id, { path, staged, untracked, action, diff, lines }))
    },

    setView(view) {
      set({ view, selection: null, diff: '' })
      if (view === 'pulls' && !get().pulls.list && !get().pulls.loading) void get().loadPulls()
      if (view === 'issues' && !get().issues.list && !get().issues.loading) void get().loadIssues()
    },
    setDialog: (dialog) => set({ dialog }),
    setError: (error) => set({ error }),
    setNotice: (notice) => set({ notice, noticeAction: null }),

    async mergeBranch(name) {
      const into = get().status?.branch.head ?? 'HEAD'
      const out: { result?: MergeResult } = {}
      const ok = await get().run(
        `Merging ${name}`,
        async (id) => {
          out.result = await api.mergeBranch(id, name)
        },
        moveUndo(`merge of ${name} into ${into}`, 'keep')
      )
      const r = out.result
      if (!ok || !r) return
      if (r === 'conflicts') {
        set({
          view: 'changes',
          selection: null,
          diff: '',
          notice: `Merging ${name} into ${into} stopped with conflicts. Select each conflicted file to resolve it, then commit the merge.`
        })
      } else {
        const text: Record<Exclude<MergeResult, 'conflicts'>, string> = {
          'up-to-date': `${into} already contains everything from ${name}.`,
          'fast-forward': `Fast-forwarded ${into} to ${name}.`,
          merged: `Merged ${name} into ${into}.`
        }
        set({ notice: text[r] })
      }
    },

    async pickCommit(kind, commit) {
      const branch = get().status?.branch.head ?? 'HEAD'
      const short = commit.sha.slice(0, 7)
      const out: { result?: PickResult } = {}
      const label = kind === 'cherry-pick' ? `Cherry-picking ${short}` : `Reverting ${short}`
      const ok = await get().run(
        label,
        async (id) => {
          out.result = kind === 'cherry-pick' ? await api.cherryPick(id, commit.sha) : await api.revertCommit(id, commit.sha)
        },
        moveUndo(`${kind === 'cherry-pick' ? 'cherry-pick' : 'revert'} of “${commit.subject}”`, 'keep')
      )
      const r = out.result
      if (!ok || !r) return
      const what = `"${commit.subject}" (${short})`
      if (r === 'conflicts') {
        set({
          view: 'changes',
          selection: null,
          diff: '',
          notice: `${kind === 'cherry-pick' ? 'Cherry-picking' : 'Reverting'} ${what} stopped with conflicts. Select each conflicted file to resolve it, then continue.`
        })
      } else if (r === 'empty') {
        set({
          notice:
            kind === 'cherry-pick'
              ? `${branch} already has the changes from ${what}. Nothing was done.`
              : `The changes from ${what} are already undone on ${branch}. Nothing was done.`
        })
      } else {
        set({
          notice:
            kind === 'cherry-pick'
              ? `Cherry-picked ${what} onto ${branch} as a new commit.`
              : `Reverted ${what}: a new commit on ${branch} undoes it.`
        })
      }
    },

    openFile(path, mode, rev = null) {
      set({ view: 'files', file: { path, mode, rev }, selection: null, diff: '' })
    },

    showCommitInHistory(sha) {
      set({ view: 'history', selection: null, diff: '' })
      get().select({ kind: 'commit', sha })
    },

    openBranchDialog(kind, branch) {
      set({ branchTarget: branch, dialog: kind })
    },

    openRemotes(mode) {
      set({ remotesMode: mode, dialog: 'remotes' })
    },

    openUpstream(branch) {
      set({ upstreamBranch: branch, dialog: 'upstream' })
    },

    fetchRemote(name) {
      return get().run(`Fetching ${name}`, (id) => api.fetchRemote(id, name))
    },

    pullFrom(remote, branch) {
      const head = get().status?.branch.head ?? 'HEAD'
      return get().run(`Pulling ${remote}/${branch}`, (id) => api.pullFrom(id, remote, branch), moveUndo(`pull ${remote}/${branch} into ${head}`, 'keep'))
    },

    async pushToRemotes(remotes, remoteBranch, setUpstream) {
      let results: PushToResult[] = []
      const where = remotes.length === 1 ? remotes[0] : `${remotes.length} remotes`
      const ok = await get().run(`Pushing to ${where}`, async (id) => {
        results = await api.pushTo(id, remotes, remoteBranch, setUpstream)
      })
      if (!ok || remotes.length === 1) return ok
      const failed = results.filter((r) => r.error)
      const done = results.filter((r) => !r.error).map((r) => r.remote)
      if (failed.length === 0) {
        set({ notice: `Pushed to ${done.join(', ')}.`, noticeAction: null })
        return true
      }
      set({
        error:
          (done.length ? `Pushed to ${done.join(', ')}. ` : '') +
          failed.map((r) => `Not pushed to ${r.remote}:\n${r.error}`).join('\n\n')
      })
      return false
    },

    async forcePush(expectedLocalSha, expectedRemoteSha, label) {
      const ok = await get().run('Force pushing', (id) => api.forcePush(id, expectedLocalSha, expectedRemoteSha))
      if (ok) set({ notice: `Force pushed: ${label} now matches your branch.` })
      return ok
    },

    async rebaseOnto(autostash, expectedHead) {
      const onto = get().branchTarget
      if (!onto) return false
      const branch = get().status?.branch.head ?? 'HEAD'
      const out: { result?: RebaseResult } = {}
      const ok = await get().run(
        `Rebasing ${branch} onto ${onto.name}`,
        async (id) => {
          out.result = await api.rebaseOnto(id, onto.name, autostash, expectedHead)
        },
        moveUndo(`rebase of ${branch} onto ${onto.name}`, 'keep')
      )
      const r = out.result
      if (!ok || !r) return false
      if (r.outcome === 'conflicts') {
        set({
          view: 'changes',
          selection: null,
          diff: '',
          notice: `Rebasing ${branch} onto ${onto.name} stopped with conflicts. Resolve each conflicted file, then Continue (or Skip this commit, or Abort).`
        })
        return true
      }
      if (r.outcome === 'up-to-date') {
        set({ notice: `${branch} already contains everything on ${onto.name}. Nothing to do.` })
        return true
      }
      const stashNote = r.autostashConflict
        ? ' Your uncommitted changes could not be re-applied cleanly: they are safe under Stashes.'
        : ''
      set({
        notice:
          (r.outcome === 'fast-forward'
            ? `Fast-forwarded ${branch} to ${onto.name}.`
            : `Rebased ${branch} onto ${onto.name}.`) + stashNote,
        noticeAction: undoButton(`rebase of ${branch} onto ${onto.name}`)
      })
      return true
    },

    async renameBranch(oldName, newName, unsetUpstream) {
      const upstream = get().branches.find((b) => !b.remote && b.name === oldName)?.upstream ?? null
      const label = `rename of ${oldName} to ${newName}`
      const ok = await get().run(`Renaming ${oldName}`, (id) => api.renameBranch(id, oldName, newName, unsetUpstream), {
        label,
        make: () =>
          oldName === newName
            ? null
            : {
                // Undo tracks the old remote branch again if the rename stopped tracking it.
                undo: [{ kind: 'renameBranch', from: newName, to: oldName, unsetUpstream: false, setUpstream: unsetUpstream ? upstream : null }],
                redo: [{ kind: 'renameBranch', from: oldName, to: newName, unsetUpstream, setUpstream: null }]
              }
      })
      if (ok) set({ notice: `Renamed ${oldName} to ${newName}.`, noticeAction: undoButton(label) })
      return ok
    },

    async deleteBranch(branch, options) {
      const out: { deleted?: DeletedBranch } = {}
      const remote = branch.remote
      const label = `deletion of branch ${branch.name}`
      const ok = await get().run(
        `Deleting ${branch.name}`,
        async (id) => {
          if (remote) await api.deleteRemoteBranch(id, branch.name, options.expectedSha)
          else out.deleted = await api.deleteBranch(id, branch.name, options)
        },
        {
          label,
          make: () => {
            const d = out.deleted
            return d
              ? {
                  undo: [{ kind: 'restoreBranch', name: d.name, sha: d.sha, upstream: d.upstream }],
                  redo: [{ kind: 'deleteBranch', name: d.name, sha: d.sha }]
                }
              : null
          }
        }
      )
      if (!ok) return false
      if (remote) {
        set({ notice: `Deleted ${branch.name} on the remote.` })
        return true
      }
      const d = out.deleted!
      set({
        notice:
          `Deleted branch ${d.name} (was ${d.sha.slice(0, 7)}).` +
          (d.deletedUpstream ? ` Also deleted ${d.deletedUpstream} on the remote; Undo restores only the local branch.` : ''),
        noticeAction: undoButton(label)
      })
      return true
    },

    openReset(commit) {
      set({ resetTarget: commit, dialog: 'reset' })
    },

    openChangelog(from = null) {
      set({ changelogFrom: from, dialog: 'changelog' })
    },

    refTarget: null,
    interactiveFrom: null,
    pulls: NO_PULLS,
    issues: NO_ISSUES,
    issueSuggest: null,
    commitDrafts: {},
    tabs: [],
    patchToApply: null,
    branchNameDraft: null,
    compare: NO_COMPARE,
    drop: null,

    openDrop(source, target, x, y) {
      if (get().busy) return
      set({ drop: { source, target, x, y } })
    },
    closeDrop: () => set({ drop: null }),

    async fastForwardBranch(target, to, expectedSha) {
      const out: { r?: FastForwardResult } = {}
      const label = `fast-forward of ${target.name} to ${to.name}`
      const ok = await get().run(
        `Fast-forwarding ${target.name}`,
        async (id) => {
          out.r = await api.fastForwardBranch(id, target.name, { name: to.name, remote: to.remote }, expectedSha)
        },
        {
          label,
          make: () => {
            const r = out.r
            return r && r.previous !== r.current
              ? {
                  undo: [{ kind: 'setBranch', name: target.name, from: r.current, to: r.previous }],
                  redo: [{ kind: 'setBranch', name: target.name, from: r.previous, to: r.current }]
                }
              : null
          }
        }
      )
      const r = out.r
      if (!ok || !r) return
      set({
        notice:
          r.previous === r.current
            ? `${target.name} already has everything on ${to.name}.`
            : `Fast-forwarded ${target.name} to ${to.name} (${r.current.slice(0, 7)}).`,
        noticeAction: undoButton(label)
      })
    },

    openCompare(base, head, mode) {
      set({ view: 'compare', selection: null, diff: '' })
      const c = get().compare
      if (base !== undefined && head !== undefined) {
        void get().runCompare(base, head, mode ?? c.mode)
        return
      }
      if (c.base || c.head) return
      // First visit: the current branch against the usual main line.
      const { branches, status } = get()
      const current = status?.branch.head ?? null
      const names = new Set(branches.map((b) => b.name))
      const upstream = status?.branch.upstream ?? null
      const remote = upstream?.split('/')[0] ?? 'origin'
      const mainLine = ['main', 'master', 'develop', `${remote}/main`, `${remote}/master`].find((n) => names.has(n) && n !== current)
      const defaultBase = mainLine ?? (upstream && upstream !== current ? upstream : '')
      const defaultHead = current ?? (status?.branch.oid ? 'HEAD' : '')
      set({ compare: { ...c, base: defaultBase, head: defaultHead } })
      if (defaultBase && defaultHead) void get().runCompare(defaultBase, defaultHead, c.mode)
    },

    async runCompare(base, head, mode, quiet = false) {
      const { repoId } = get()
      if (!repoId) return
      base = base.trim()
      head = head.trim()
      const prev = get().compare
      const same = prev.base === base && prev.head === head && prev.mode === mode
      set({
        compare: {
          ...prev,
          base,
          head,
          mode,
          loading: true,
          error: null,
          // A new mode keeps what is selected (shown again once compared); new sides start over.
          ...(quiet && same ? {} : { result: null, diff: '', ...(prev.base === base && prev.head === head ? {} : { selected: null }) })
        }
      })
      if (!base || !head) {
        set((s) => ({ compare: { ...s.compare, loading: false } }))
        return
      }
      const stale = () => {
        const c = get().compare
        return get().repoId !== repoId || c.base !== base || c.head !== head || c.mode !== mode
      }
      try {
        const result = await api.compare(repoId, base, head, mode)
        if (stale()) return
        const sel = get().compare.selected
        // Keep what is shown if it is still part of the comparison.
        const keep =
          sel === null ||
          sel.kind === 'all' ||
          (sel.kind === 'file' && result.files.some((f) => f.path === sel.path)) ||
          (sel.kind === 'commit' && [...result.ahead, ...result.behind].some((c) => c.sha === sel.sha))
        const tab = get().compare.result ? get().compare.tab : result.aheadCount + result.behindCount === 0 && result.files.length ? 'files' : get().compare.tab
        set((s) => ({ compare: { ...s.compare, result, loading: false, tab, ...(keep ? {} : { selected: null, diff: '' }) } }))
        const now = get().compare.selected
        if (now) void get().selectCompare(now)
      } catch (e) {
        if (!stale()) set((s) => ({ compare: { ...s.compare, result: null, selected: null, diff: '', loading: false, error: errorMessage(e) } }))
      }
    },

    async selectCompare(selected) {
      const { repoId, compare: c } = get()
      set((s) => ({ compare: { ...s.compare, selected, diffLoading: selected !== null, ...(selected === null ? { diff: '' } : {}) } }))
      if (!repoId || !selected || !c.result) return
      try {
        const { base, head, mode } = c
        const diff =
          selected.kind === 'commit'
            ? await api.showCommit(repoId, selected.sha)
            : await api.compareDiff(repoId, base, head, mode, selected.kind === 'file' ? selected.path : null, selected.kind === 'file' ? (selected.oldPath ?? null) : null)
        if (get().repoId === repoId && get().compare.selected === selected) set((s) => ({ compare: { ...s.compare, diff, diffLoading: false } }))
      } catch (e) {
        if (get().compare.selected === selected) set((s) => ({ compare: { ...s.compare, diff: '', diffLoading: false, error: errorMessage(e) } }))
      }
    },

    setCompareTab(tab) {
      set((s) => ({ compare: { ...s.compare, tab } }))
    },

    async loadPulls(filter) {
      const { repoId, remotes } = get()
      const f = filter ?? get().pulls.filter
      if (!repoId) return
      // Not signed in to the repository's host (before the remotes load: to any).
      const signedIn = remotes ? !!accountFor(get(), repoHost(remotes)) : anyAccount(get())
      if (!signedIn) {
        set((s) => ({ pulls: { ...s.pulls, filter: f, list: null, loading: false, error: null } }))
        return
      }
      set((s) => ({ pulls: { ...s.pulls, filter: f, loading: true, error: null } }))
      try {
        const list = await api.pullRequests(repoId, f)
        if (get().repoId !== repoId || get().pulls.filter !== f) return
        set((s) => ({ pulls: { ...s.pulls, list, loading: false } }))
        // Keep the open detail current (e.g. after a checkout or a new pull request).
        const sel = get().pulls.selected
        if (sel !== null && list.pulls.some((p) => p.number === sel)) void get().selectPull(sel)
      } catch (e) {
        if (get().repoId === repoId) set((s) => ({ pulls: { ...s.pulls, loading: false, error: errorMessage(e) } }))
      }
    },

    async loadIssues(filter) {
      const { repoId, remotes } = get()
      const f = filter ?? get().issues.filter
      if (!repoId) return
      const signedIn = remotes ? !!accountFor(get(), repoHost(remotes)) : anyAccount(get())
      if (!signedIn) {
        set((s) => ({ issues: { ...s.issues, filter: f, list: null, loading: false, error: null } }))
        return
      }
      set((s) => ({ issues: { ...s.issues, filter: f, loading: true, error: null } }))
      try {
        const list = await api.issues(repoId, f)
        if (get().repoId !== repoId || get().issues.filter !== f) return
        set((s) => ({ issues: { ...s.issues, list, loading: false } }))
        if (f === 'open') set({ issueSuggest: { repoId, issues: list.issues } })
      } catch (e) {
        if (get().repoId === repoId) set((s) => ({ issues: { ...s.issues, loading: false, error: errorMessage(e) } }))
      }
    },

    async selectIssue(number) {
      const { repoId } = get()
      set((s) => ({
        issues: { ...s.issues, selected: number, detailError: null, detailLoading: number !== null, detail: s.issues.detail?.number === number ? s.issues.detail : null }
      }))
      if (!repoId || number === null) return
      try {
        const detail = await api.issue(repoId, number)
        if (get().repoId === repoId && get().issues.selected === number) set((s) => ({ issues: { ...s.issues, detail, detailLoading: false } }))
      } catch (e) {
        if (get().issues.selected === number) set((s) => ({ issues: { ...s.issues, detailLoading: false, detailError: errorMessage(e) } }))
      }
    },

    openIssue(number) {
      get().setView('issues')
      void get().selectIssue(number)
    },

    mentionIssue(issue, closes) {
      const { repoId } = get()
      if (!repoId) return
      const draft = get().commitDrafts[repoId] ?? NO_DRAFT
      const ref = closes ? `Fixes #${issue.number}` : `#${issue.number}`
      if (!draft.description.includes(ref)) {
        const description = draft.description.trim() ? `${draft.description.trimEnd()}\n\n${ref}` : ref
        set({ commitDrafts: { ...get().commitDrafts, [repoId]: { ...draft, description } } })
      }
      get().setView('changes')
      set({
        notice: closes
          ? `Added “${ref}” to the commit message: ${hostLabel(repoHost(get().remotes).host)} closes the issue when the commit reaches the default branch.`
          : `Added “${ref}” to the commit message.`,
        noticeAction: null
      })
    },

    branchForIssue(issue) {
      set({ branchNameDraft: issueBranchName(issue), dialog: 'branch' })
    },

    async loadIssueSuggestions() {
      const { repoId, issueSuggest, remotes } = get()
      if (!repoId || issueSuggest?.repoId === repoId) return
      if (!isHosted(remotes) || !accountFor(get(), repoHost(remotes))) return
      set({ issueSuggest: { repoId, issues: [] } }) // once per repository, even if it fails
      try {
        const list = await api.issues(repoId, 'open')
        if (get().repoId === repoId) set({ issueSuggest: { repoId, issues: list.issues } })
      } catch {
        // Suggestions are a convenience: say nothing.
      }
    },

    setCommitDraft(patch) {
      const { repoId } = get()
      if (!repoId) return
      const draft = get().commitDrafts[repoId] ?? NO_DRAFT
      set({ commitDrafts: { ...get().commitDrafts, [repoId]: { ...draft, ...patch } } })
    },

    async selectPull(number) {
      const { repoId } = get()
      set((s) => ({
        pulls: { ...s.pulls, selected: number, detailError: null, detailLoading: number !== null, detail: s.pulls.detail?.number === number ? s.pulls.detail : null }
      }))
      if (!repoId || number === null) return
      try {
        const detail = await api.pullRequest(repoId, number)
        if (get().repoId === repoId && get().pulls.selected === number) set((s) => ({ pulls: { ...s.pulls, detail, detailLoading: false } }))
      } catch (e) {
        if (get().pulls.selected === number) set((s) => ({ pulls: { ...s.pulls, detailLoading: false, detailError: errorMessage(e) } }))
      }
    },

    async checkoutPull(pr) {
      const t = pullTerms(repoHost(get().remotes).kind)
      const out: { branch?: string } = {}
      const ok = await get().run(
        `Checking out ${t.prefix}${pr.number}`,
        async (id) => {
          out.branch = await api.checkoutPullRequest(id, pr.number)
        },
        switchUndo(`checkout of ${t.one} ${t.prefix}${pr.number}`)
      )
      if (!ok) return
      set({ notice: `Switched to ${out.branch}, the branch of ${t.one} ${t.prefix}${pr.number}.` })
      void get().loadPulls()
    },

    async createPull(pr, pushFirst) {
      const where = repoHost(get().remotes)
      const t = pullTerms(where.kind)
      const out: { created?: PullRequest } = {}
      const ok = await get().run(pushFirst ? `Pushing and creating ${t.one}` : `Creating ${t.one}`, async (id) => {
        if (pushFirst) await api.push(id)
        out.created = await api.createPullRequest(id, pr)
      })
      const created = out.created
      if (!ok || !created) return false
      set({
        notice: `Opened ${created.draft ? 'draft ' : ''}${t.one} ${t.prefix}${created.number}: ${created.title}`,
        noticeAction: { label: `Open on ${hostLabel(where.host)}`, run: () => void window.open(created.url, '_blank', 'noopener') }
      })
      if (get().view === 'pulls') {
        await get().loadPulls('open')
        void get().selectPull(created.number)
      }
      return true
    },
    search: NO_SEARCH,

    openInteractiveRebase(from) {
      set({ interactiveFrom: from, dialog: 'interactiveRebase' })
    },

    async interactiveRebase(plan, summary, rewritesPushed) {
      const branch = get().status?.branch.head ?? 'HEAD'
      const upstream = get().status?.branch.upstream
      const out: { result?: RebaseResult } = {}
      const ok = await get().run(
        `Rewriting ${branch}`,
        async (id) => {
          out.result = await api.interactiveRebase(id, plan)
        },
        moveUndo(`history edit of ${branch}`, 'keep')
      )
      const r = out.result
      if (!ok || !r) return false
      if (r.outcome === 'conflicts') {
        set({
          view: 'changes',
          selection: null,
          diff: '',
          notice: `Editing ${branch}'s history stopped with conflicts. Resolve each conflicted file, then Continue (or Skip this commit, or Abort to put everything back).`
        })
        return true
      }
      if (r.outcome === 'up-to-date') {
        set({ notice: 'Nothing to change: the list was the same as before.' })
        return true
      }
      const pushedNote = rewritesPushed && upstream ? ` ${upstream} still has the old commits: update it with Force push (▾ next to Push).` : ''
      const stashNote = r.autostashConflict
        ? ' Your uncommitted changes could not be re-applied cleanly: they are safe under Stashes.'
        : ''
      set({
        notice: `Rewrote ${branch}: ${summary}.${pushedNote}${stashNote}`,
        noticeAction: undoButton(`history edit of ${branch}`)
      })
      return true
    },

    setSearch(text, field) {
      if (searchTimer) clearTimeout(searchTimer)
      const active = !!text.trim()
      set((s) => ({
        search: { ...s.search, text, field, loading: active, error: null, result: active ? s.search.result : null }
      }))
      if (active) searchTimer = setTimeout(() => void get().runSearch(), 250)
    },

    async runSearch() {
      if (searchTimer) clearTimeout(searchTimer)
      searchTimer = null
      const { repoId, search } = get()
      const { text, field } = search
      if (!repoId || !text.trim()) return
      set((s) => ({ search: { ...s.search, loading: true } }))
      const stale = () => get().repoId !== repoId || get().search.text !== text || get().search.field !== field
      try {
        const result = await api.searchCommits(repoId, { text, field })
        if (!stale()) set((s) => ({ search: { ...s.search, result, loading: false, error: null } }))
      } catch (e) {
        if (!stale()) set((s) => ({ search: { ...s.search, result: null, loading: false, error: errorMessage(e) } }))
      }
    },

    openCreateRef(kind, commit) {
      set({ refTarget: { kind, commit }, dialog: 'createRef' })
    },

    async createBranchAt(name, commit, checkout) {
      const ok = await get().run(`Creating ${name}`, (id) => api.createBranch(id, name, commit.sha, checkout), createBranchUndo(name, commit.sha, checkout))
      if (ok) {
        set({
          notice: checkout
            ? `Created ${name} at ${commit.sha.slice(0, 7)} and switched to it.`
            : `Created ${name} at ${commit.sha.slice(0, 7)}.`
        })
      }
      return ok
    },

    async createTag(name, commit, message) {
      const out: { tag?: DeletedTag } = {}
      const ok = await get().run(
        `Tagging ${commit.sha.slice(0, 7)}`,
        async (id) => {
          out.tag = await api.createTag(id, name, commit.sha, message)
        },
        {
          label: `tag ${name}`,
          make: () => {
            const t = out.tag
            return t ? { undo: [{ kind: 'deleteTag', ...t }], redo: [{ kind: 'restoreTag', ...t }] } : null
          }
        }
      )
      if (ok) {
        set({
          notice: `Tagged ${commit.sha.slice(0, 7)} as ${name}. Tags stay on this computer until you push them.`,
          noticeAction: { label: 'Push tag', run: () => void get().pushTag(name) }
        })
      }
      return ok
    },

    async deleteTag(name) {
      const out: { deleted?: DeletedTag } = {}
      const label = `deletion of tag ${name}`
      const ok = await get().run(
        `Deleting tag ${name}`,
        async (id) => {
          out.deleted = await api.deleteTag(id, name)
        },
        {
          label,
          make: () => {
            const t = out.deleted
            return t ? { undo: [{ kind: 'restoreTag', ...t }], redo: [{ kind: 'deleteTag', ...t }] } : null
          }
        }
      )
      const deleted = out.deleted
      if (!ok || !deleted) return
      set({
        notice: `Deleted tag ${name} on this computer. Copies already pushed to a remote are not deleted.`,
        noticeAction: undoButton(label)
      })
    },

    async pushTag(name) {
      const out: { remote?: string } = {}
      const ok = await get().run(`Pushing tag ${name}`, async (id) => {
        out.remote = await api.pushTag(id, name)
      })
      if (ok) set({ notice: `Pushed tag ${name} to ${out.remote}.` })
    },

    async checkoutCommit(commit) {
      const ok = await get().run('Checking out', (id) => api.checkoutCommit(id, commit.sha), switchUndo(`checkout of ${commit.sha.slice(0, 7)}`))
      if (ok) {
        set({
          notice: `You are on commit ${commit.sha.slice(0, 7)} without a branch (detached HEAD). Commits made here belong to no branch: create one to keep them.`,
          noticeAction: { label: 'Create branch here…', run: () => get().openCreateRef('branch', commit) }
        })
      }
    },

    async checkoutBranch(name, remote) {
      const ok = await get().run(`Switching to ${name}`, (id) => api.checkout(id, name, remote), switchUndo(`switch to ${name}`))
      if (ok) set({ notice: `Switched to ${get().status?.branch.head ?? name}.` })
    },

    async resetTo(mode, expectedHead) {
      const target = get().resetTarget
      if (!target) return false
      const where = get().status?.branch.head ?? 'HEAD'
      const out: { previous?: string } = {}
      const label = `reset of ${where} to ${target.sha.slice(0, 7)}`
      // Undo / redo of a hard reset use --keep, which refuses (instead of discarding) if files changed since.
      const ok = await get().run(
        `Resetting ${where}`,
        async (id) => {
          out.previous = (await api.resetTo(id, target.sha, mode, expectedHead)).previous
        },
        moveUndo(label, mode === 'hard' ? 'keep' : mode)
      )
      const previous = out.previous
      if (!ok || !previous) return false
      const kept = { soft: ' Changes from the removed commits are staged.', mixed: ' Changes from the removed commits are unstaged.', hard: '', keep: '' }[mode]
      set({
        notice: `Reset ${where} to "${target.subject}" (${target.sha.slice(0, 7)}).${kept}`,
        noticeAction: undoButton(label)
      })
      return true
    },

    async saveStash(options) {
      const ok = await get().run('Stashing', (id) => api.stashSave(id, options))
      if (ok) {
        const what = options.stagedOnly ? 'Staged changes' : 'Changes'
        set({ notice: `${what} stashed. Find them under Stashes to apply them again.` })
      }
      return ok
    },

    async applyStash(entry, pop) {
      const out: { result?: StashApplyResult } = {}
      const ok = await get().run(pop ? 'Popping stash' : 'Applying stash', async (id) => {
        out.result = await api.stashApply(id, { index: entry.index, sha: entry.sha }, pop)
      })
      if (!ok || !out.result) return
      if (out.result === 'conflicts') {
        set({
          view: 'changes',
          selection: null,
          diff: '',
          notice:
            'The stash was applied with conflicts. Select each conflicted file to resolve it.' +
            (pop ? ' The stash entry was kept, so you can drop it once you are done.' : '')
        })
      } else {
        set({
          notice: pop ? 'Stash applied and removed from the list.' : 'Stash applied. The entry is still in the list.'
        })
      }
    },

    async dropStash(entry) {
      const ok = await get().run('Dropping stash', (id) => api.stashDrop(id, { index: entry.index, sha: entry.sha }))
      if (ok) {
        set({
          notice: `Stash dropped. Until Git cleans up, it can still be restored with: git stash apply ${entry.sha.slice(0, 10)}`
        })
      }
    },

    async addRepo(kind) {
      try {
        await openRepo(kind === 'add' ? await api.addRepo() : await api.initRepo())
      } catch (e) {
        set({ error: errorMessage(e) })
      }
    },

    clone: null,

    async cloneRepo(url, parent) {
      if (get().busy) return
      let name = url
      try {
        name = repoNameFromUrl(url)
      } catch {
        // The main process reports the problem.
      }
      set({ busy: 'Cloning', error: null })
      // Progress events start once the user has picked the destination folder.
      const off = api.onProgress((progress) => {
        if (progress.operation !== 'clone') return
        set((s) => ({ clone: { name, progress, cancelling: s.clone?.cancelling ?? false } }))
      })
      try {
        const repo = await api.cloneRepo(url, parent ?? null)
        off()
        set({ busy: null, clone: null })
        await openRepo(repo)
      } catch (e) {
        off()
        set({ busy: null, clone: null, error: errorMessage(e) })
      }
    },

    cancelClone() {
      const { clone } = get()
      if (!clone || clone.cancelling) return
      set({ clone: { ...clone, cancelling: true } })
      void api.cancelClone()
    },

    async removeCurrentRepo() {
      const { repoId } = get()
      if (!repoId) return
      await api.removeRepo(repoId)
      const repos = await api.listRepos()
      const { tabs } = get()
      const at = tabs.indexOf(repoId)
      const rest = tabs.filter((t) => t !== repoId && repos.some((r) => r.id === t))
      set({ repos, tabs: saveTabs(rest), repoId: null, status: null, branches: [], commits: [], stashes: [], selection: null, diff: '' })
      const next = rest[Math.min(Math.max(at, 0), rest.length - 1)]
      if (next) await get().selectRepo(next)
    },

    async closeTab(id) {
      const { tabs, repoId } = get()
      const at = tabs.indexOf(id)
      if (at < 0) return
      const rest = saveTabs(tabs.filter((t) => t !== id))
      set({ tabs: rest })
      if (id !== repoId) return
      // The one to the right takes its place, else the one to the left; none left: the start page.
      const next = rest[Math.min(at, rest.length - 1)]
      if (next) return get().selectRepo(next)
      localStorage.removeItem(LAST_REPO_KEY)
      logSnap = null
      set({ repoId: null, watch: null, file: null, status: null, branches: [], commits: [], stashes: [], remotes: null, selection: null, diff: '', commitSummary: null, identity: null, view: 'changes' })
    },

    moveTab(id, to) {
      const tabs = get().tabs.filter((t) => t !== id)
      if (tabs.length === get().tabs.length) return
      tabs.splice(Math.max(0, Math.min(to, tabs.length)), 0, id)
      set({ tabs: saveTabs(tabs) })
    },

    async cycleTab(step) {
      const { tabs, repoId } = get()
      if (tabs.length < 2 || !repoId) return
      const at = tabs.indexOf(repoId)
      await get().selectRepo(tabs[(at + step + tabs.length) % tabs.length])
    }
  }
})
