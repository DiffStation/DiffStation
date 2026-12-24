// API handlers that need no Electron. Shared by the desktop app (ipc.ts) and the
// browser preview server (src/web/server.ts), which each add their own host-specific parts:
// folder pickers, the file manager, the trash, and GitHub sign-in.
import * as kicad from './kicad'
import { easyedaRender } from './easyeda'
import { altiumRender } from './altium'
import * as ssh from './git/sshKeys'
import type { ChildProcess } from 'node:child_process'
import { existsSync, promises as fs } from 'node:fs'
import { homedir, release } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import type {
  TerminalEvent,
  BranchRef,
  DiscardRequest,
  AppApi,
  HostKind,
  OperationProgress,
  ProgressOperation,
  ProgressPhase,
  RepoChange,
  RepoInfo
} from '../shared/api'
import { KIND_LABEL, pullTerms, siteLabel } from '../shared/hosting'
import { repoNameFromUrl } from '../shared/repoName'
import * as blobCmd from './git/blobs'
import * as images from './git/images'
import * as cmd from './git/commands'
import * as compareCmd from './git/compare'
import * as historyCmd from './git/history'
import * as changelogCmd from './git/changelog'
import * as undoCmd from './git/undo'
import * as conflicts from './git/conflicts'
import { enqueue, git } from './git/exec'
import * as identity from './git/identity'
import * as branchOps from './git/branchOps'
import * as files from './git/files'
import type { GitHubClient } from './github/client'
import { GITHUB_HOST } from './github/hosts'
import { githubProvider } from './hosting/github'
import * as issues from './hosting/issues'
import type { HostProvider } from './hosting/provider'
import * as pulls from './hosting/pulls'
import { addDiffImagesWorkflows } from './hosting/diffImages'
import { hostedRemotes } from './hosting/remotes'
import * as publishCmd from './hosting/publish'
import { kindOf } from './hosting/hosts'
import * as pick from './git/pick'
import * as interactive from './git/interactiveRebase'
import * as patch from './git/patch'
import * as rebaseCmd from './git/rebase'
import * as remotesCmd from './git/remotes'
import * as resetCmd from './git/reset'
import * as searchCmd from './git/search'
import * as stash from './git/stash'
import * as tags from './git/tags'
import * as repos from './repos'
import * as settings from './settings'
import { RepoWatcher } from './watcher'
import { setupEnvironment } from 'dugite/build/lib/git-environment'
import type { PtySpawner } from './terminal/pty'
import { TerminalSessions } from './terminal/sessions'
import { detectShells, pickShell, terminalEnv } from './terminal/shells'

export interface Host {
  /** Deliver a progress update to the UI. */
  sendProgress(progress: OperationProgress): void
  /** Tell the UI that the watched repository changed. */
  sendRepoChanged(change: RepoChange): void
  /** Move a file to the Recycle Bin / Trash. */
  trash(absolutePath: string): Promise<void>
  /** The API client of the account signed in to a host (default github.com), or null. */
  githubClient(host?: string): GitHubClient | null
  /** The provider of the GitLab, Gitea or Bitbucket account signed in to a host, or null. */
  hostProvider(kind: HostKind, host: string): HostProvider | null
  /** Deliver terminal output and exits to the UI. */
  sendTerminal(event: TerminalEvent): void
  /** How to start pseudo-terminals (node-pty), or why there are none. */
  ptySpawner(): PtySpawner | string
  /** DiffStation's version. */
  appVersion(): string
}

/** The handlers in this file; the host adds the rest of AppApi. */
export type CoreHandlers = Omit<
  AppApi,
  | 'addRepo'
  | 'takeLaunchRequests'
  | 'windowsIntegration'
  | 'setExplorerMenu'
  | 'initRepo'
  | 'cloneRepo'
  | 'chooseFolder'
  | 'openInFileManager'
  | 'saveTextFile'
  | 'downloadTextFile'
  | 'showDownload'
  | 'openTextFile'
  | 'copyText'
  | 'githubAccount'
  | 'githubSignInStart'
  | 'githubSignInWait'
  | 'githubSignInCancel'
  | 'githubSignOut'
  | 'githubRepos'
  | 'enterpriseAccount'
  | 'enterpriseSignIn'
  | 'enterpriseSignOut'
  | 'hostAccounts'
  | 'hostSignIn'
  | 'hostSignOut'
  | 'gitServers'
  | 'gitServerAdd'
  | 'gitServerRemove'
  | 'updateStatus'
  | 'checkForUpdates'
  | 'installUpdate'
  | 'gpuStatus'
  | 'restartApp'
>

/** Resolve a repo id to its path and run the command in that repo's queue. */
function inRepo<A extends unknown[], R>(fn: (repoPath: string, ...args: A) => Promise<R>) {
  return async (repoId: string, ...args: A): Promise<R> => {
    const repo = await repos.getRepo(repoId)
    return enqueue(repo.path, () => fn(repo.path, ...args))
  }
}

interface CloneJob {
  process: ChildProcess | null
  cancelled: boolean
}

/** Operating system names for Settings → About. */
const OS_NAMES: Partial<Record<NodeJS.Platform, string>> = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }

export function createCore(host: Host) {
  /** Report progress at most every 100 ms, but always when the phase changes or it completes. */
  function progressReporter(operation: ProgressOperation, repoId: string | null): (p: ProgressPhase) => void {
    let last: ProgressPhase | null = null
    let lastSent = 0
    return (p) => {
      const now = Date.now()
      if (last && p.phase === last.phase && p.percent < 100 && now - lastSent < 100) return
      last = p
      lastSent = now
      host.sendProgress({ ...p, operation, repoId })
    }
  }

  /** A network command in a repo's queue that reports progress. */
  function withProgress<A extends unknown[], R>(
    operation: ProgressOperation,
    fn: (repoPath: string, onProgress: (p: ProgressPhase) => void, ...args: A) => Promise<R>
  ) {
    return async (repoId: string, ...args: A): Promise<R> => {
      const repo = await repos.getRepo(repoId)
      const report = progressReporter(operation, repoId)
      return enqueue(repo.path, () => {
        report({ phase: 'Connecting', percent: 0, detail: '' })
        return fn(repo.path, report, ...args)
      })
    }
  }

  async function discard(repoPath: string, files: DiscardRequest[]): Promise<void> {
    if (!Array.isArray(files)) throw new Error('Invalid file list')
    await cmd.discardTracked(
      repoPath,
      files.filter((f) => !f.untracked).map((f) => f.path)
    )
    // Untracked files go to the Recycle Bin / Trash, so a mistake can be undone.
    const root = resolve(repoPath) + sep
    for (const f of files.filter((f) => f.untracked)) {
      const abs = resolve(repoPath, f.path)
      if (!abs.startsWith(root)) throw new Error(`Refusing to delete a file outside the repository: ${f.path}`)
      await host.trash(abs)
    }
  }

  let activeClone: CloneJob | null = null
  const repoWatcher = new RepoWatcher((change) => host.sendRepoChanged(change))
  const terminals = new TerminalSessions(() => host.ptySpawner(), (event) => host.sendTerminal(event))

  /** The Git that comes with DiffStation, for terminals on computers without Git. */
  function bundledGit(): { bin: string; env: Record<string, string> } | null {
    try {
      const { env, gitLocation } = setupEnvironment({})
      const keep: Record<string, string> = {}
      // Not PREFIX: other tools (npm) read it too.
      for (const k of ['GIT_EXEC_PATH', 'GIT_TEMPLATE_DIR', 'GIT_SSL_CAINFO']) if (env[k]) keep[k] = env[k] as string
      return { bin: dirname(gitLocation), env: keep }
    } catch {
      return null
    }
  }

  /** Add an existing repository (any folder inside it). */
  async function addRepoAt(dir: string): Promise<RepoInfo> {
    let top: string
    try {
      top = await cmd.toplevel(dir)
    } catch {
      throw new Error('That folder is not a Git repository. Use "Create" to start a new one there.')
    }
    return repos.addRepo(top)
  }

  async function initRepoAt(dir: string): Promise<RepoInfo> {
    await cmd.init(dir)
    return repos.addRepo(dir)
  }

  /** Clone into parent/<name from URL>. Resolves null if cancelled. */
  async function cloneInto(url: string, parentFolder: string): Promise<RepoInfo | null> {
    if (typeof url !== 'string' || !url.trim()) throw new Error('Enter a repository URL')
    const parent = await settings.existingFolder(parentFolder)
    const target = join(parent, repoNameFromUrl(url))
    if (existsSync(target)) throw new Error(`A folder named "${target}" already exists`)
    if (activeClone) throw new Error('Another clone is still running')

    const job: CloneJob = { process: null, cancelled: false }
    activeClone = job
    const report = progressReporter('clone', null)
    report({ phase: 'Connecting', percent: 0, detail: url.trim() })
    try {
      await cmd.clone(url.trim(), target, report, (child) => {
        job.process = child
        if (job.cancelled) child.kill()
      })
    } catch (e) {
      if (!job.cancelled) throw e
    } finally {
      activeClone = null
    }
    if (job.cancelled) {
      // The folder did not exist before (checked above), so everything in it is from this clone.
      await fs.rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined)
      return null
    }
    return repos.addRepo(target)
  }

  function github(purpose = 'work with pull requests', server: string = GITHUB_HOST): GitHubClient {
    const client = host.githubClient(server)
    if (!client) {
      throw new Error(
        server === GITHUB_HOST
          ? `Sign in to GitHub to ${purpose}.`
          : `Sign in to ${server} (Settings → Accounts → GitHub Enterprise) to ${purpose}.`
      )
    }
    return client
  }

  /** The provider of the account signed in to a host, or an error that says where to sign in. */
  function providerFor(kind: HostKind, server: string, purpose: string): HostProvider {
    if (kind === 'github') return githubProvider(github(purpose, server))
    const provider = host.hostProvider(kind, server)
    if (!provider) {
      const site = siteLabel(server)
      throw new Error(`Sign in to ${site === server ? `${KIND_LABEL[kind]} at ${server}` : site} (Settings → Accounts) to ${purpose}.`)
    }
    return provider
  }

  /** The provider for a host by name (github.com, the Enterprise server, or a signed-in GitLab, Gitea or Bitbucket host). */
  function providerForHost(server: string | undefined, purpose: string): HostProvider {
    const name = String(server || GITHUB_HOST).toLowerCase()
    const kind = kindOf(name)
    if (!kind) throw new Error(`Sign in to ${name} (Settings → Accounts) to ${purpose}.`)
    return providerFor(kind, name, purpose)
  }

  /**
   * The provider for the host a repository's pull requests and issues live on (GitHub, GitLab, Gitea or
   * Bitbucket); null when none of its remotes is on a known host.
   */
  async function repoProvider(repoPath: string, what: 'pulls' | 'issues'): Promise<HostProvider | null> {
    const base = (await hostedRemotes(repoPath))?.base
    if (!base) return null
    return providerFor(base.kind, base.host, what === 'issues' ? 'see issues' : `work with ${pullTerms(base.kind).many}`)
  }

  /** As repoProvider, for actions that need one. */
  async function needProvider(repoPath: string, what: 'pulls' | 'issues'): Promise<HostProvider> {
    const provider = await repoProvider(repoPath, what)
    if (!provider) throw new Error('None of this repository’s remotes is on GitHub, GitLab, Gitea or Bitbucket.')
    return provider
  }

  /** The provider for origin's host. */
  async function originProvider(repoPath: string, purpose: string): Promise<HostProvider> {
    const { origin } = await publishCmd.forkSource(repoPath)
    return providerFor(origin.kind, origin.host, purpose)
  }

  const handlers: CoreHandlers = {
    listRepos: () => repos.listRepos(),
    async removeRepo(repoId) {
      await repoWatcher.watch(null, null)
      return repos.removeRepo(repoId)
    },

    async watchRepo(repoId) {
      if (repoId === null) return repoWatcher.watch(null, null)
      const repo = await repos.getRepo(repoId)
      void repos.markOpened(repoId).catch(() => undefined)
      return repoWatcher.watch(repoId, repo.path)
    },

    async cancelClone() {
      if (!activeClone) return
      activeClone.cancelled = true
      activeClone.process?.kill()
    },

    async gitIdentity(repoId) {
      return identity.identityInfo(repoId ? (await repos.getRepo(repoId)).path : null)
    },

    async setGitIdentity(name, email, scope, repoId) {
      if (scope === 'global') return identity.setIdentity(homedir(), 'global', name, email)
      if (scope !== 'repo' || !repoId) throw new Error('Choose where to save the identity')
      const repo = await repos.getRepo(repoId)
      return enqueue(repo.path, () => identity.setIdentity(repo.path, 'repo', name, email))
    },

    async clearRepoIdentity(repoId) {
      const repo = await repos.getRepo(repoId)
      return enqueue(repo.path, () => identity.clearRepoIdentity(repo.path))
    },

    async terminalShells() {
      const spawner = host.ptySpawner()
      return { shells: detectShells(), unavailable: typeof spawner === 'string' ? spawner : null }
    },

    async terminalStart(repoId, cols, rows, chosen) {
      const cwd = repoId === null ? homedir() : (await repos.getRepo(repoId)).path
      const shells = detectShells()
      // A shell asked for by name must be one found here: this starts a program.
      if (chosen !== undefined && chosen !== null && (typeof chosen !== 'string' || !shells.some((s) => s.path === chosen))) {
        throw new Error('That shell is not available on this computer')
      }
      const shell = pickShell(shells, chosen ?? (await settings.getSettings()).terminalShell)
      if (!shell) throw new Error('No shell found to start')
      return terminals.start(shell, cwd, terminalEnv(process.env, process.platform, bundledGit()), cols, rows)
    },
    async terminalWrite(id, data) {
      terminals.write(id, data)
    },
    async terminalResize(id, cols, rows) {
      terminals.resize(id, cols, rows)
    },
    async terminalKill(id) {
      terminals.kill(id)
    },

    sshKeys: () => ssh.sshKeys(),
    sshKeyCreate: (name, comment) => ssh.createSshKey(name, comment),
    sshKeyAdd: async (path) => {
      if (path === null) throw new Error('Enter the private key’s file')
      return ssh.addSshKey(path)
    },
    sshKeyRemove: (path) => ssh.removeSshKey(path),

    getSettings: () => settings.getSettings(),
    updateSettings: (changes) => settings.updateSettings(changes),

    status: inRepo(cmd.status),
    diff: inRepo(cmd.diff),
    stage: inRepo(cmd.stage),
    unstage: inRepo(cmd.unstage),
    discard: inRepo(discard),
    applyLines: inRepo(cmd.applyLines),
    conflictInfo: inRepo(conflicts.conflictInfo),
    resolveConflict: inRepo(conflicts.resolveWithContent),
    resolveConflictWithSide: inRepo(conflicts.resolveWithSide),
    abortOperation: inRepo(conflicts.abortOperation),
    continueOperation: inRepo(conflicts.continueOperation),
    commit: inRepo(cmd.commit),
    // Read-only: outside the queue, so refreshes skip an unchanged history quickly and paging
    // through History never waits behind a fetch.
    logState: async (repoId: string) => historyCmd.logState((await repos.getRepo(repoId)).path),
    logRange: async (repoId: string, tips: string[], skip: number, count: number) => historyCmd.logRange((await repos.getRepo(repoId)).path, tips, skip, count),
    logChanges: async (repoId: string, before: string[], after: string[], labelled: string[], max: number) =>
      historyCmd.logChanges((await repos.getRepo(repoId)).path, before, after, labelled, max),
    hasCommitGraph: async (repoId: string) => historyCmd.hasCommitGraph((await repos.getRepo(repoId)).path),
    // Outside the queue too: it takes a while in a large repository, and Git locks what it writes.
    writeCommitGraph: async (repoId: string) => historyCmd.writeCommitGraph((await repos.getRepo(repoId)).path),
    changelog: async (repoId: string, from: string | null, to: string, merges: boolean) => changelogCmd.changelog((await repos.getRepo(repoId)).path, from, to, merges),
    changelogStart: async (repoId: string, to: string) => changelogCmd.changelogStart((await repos.getRepo(repoId)).path, to),
    commitMessage: async (repoId: string, sha: string) => historyCmd.commitMessage((await repos.getRepo(repoId)).path, sha),
    commitSummary: async (repoId: string, sha: string) => historyCmd.commitSummary((await repos.getRepo(repoId)).path, sha),
    commitFileDiff: async (repoId: string, sha: string, path: string, oldPath: string | null) =>
      historyCmd.commitFileDiff((await repos.getRepo(repoId)).path, sha, path, oldPath),
    blobs: async (repoId: string, oids: string[]) => blobCmd.blobs((await repos.getRepo(repoId)).path, oids),
    showCommit: inRepo(cmd.showCommit),
    branches: inRepo(cmd.branches),
    // Read-only: outside the repository's queue, so comparing never waits behind a fetch.
    async refNames(repoId) {
      return compareCmd.refNames((await repos.getRepo(repoId)).path)
    },
    async refCommits(repoId, ref, limit) {
      return compareCmd.refCommits((await repos.getRepo(repoId)).path, ref, limit)
    },
    async compare(repoId, base, head, mode) {
      return compareCmd.compare((await repos.getRepo(repoId)).path, base, head, mode)
    },
    async compareDiff(repoId, base, head, mode, path, oldPath) {
      return compareCmd.compareDiff((await repos.getRepo(repoId)).path, base, head, mode, path, oldPath)
    },
    checkout: inRepo(cmd.checkout),
    createBranch: inRepo(cmd.createBranch),
    checkoutCommit: inRepo(cmd.checkoutCommit),
    // Read-only: runs outside the repository's queue, so a search never waits behind a fetch.
    async searchCommits(repoId, search) {
      return searchCmd.searchCommits((await repos.getRepo(repoId)).path, search)
    },
    createTag: inRepo(tags.createTag),
    deleteTag: inRepo(tags.deleteTag),
    restoreTag: inRepo(tags.restoreTag),
    pushTag: inRepo(tags.pushTag),
    mergeBranch: inRepo(cmd.mergeBranch),
    renameBranch: inRepo(branchOps.renameBranch),
    // Read-only: outside the queue (asked while a drop menu opens).
    branchRelation: async (repoId: string, a: BranchRef, b: BranchRef) => branchOps.branchRelation((await repos.getRepo(repoId)).path, a, b),
    fastForwardBranch: inRepo(branchOps.fastForwardBranch),
    branchDeleteInfo: inRepo(branchOps.deleteInfo),
    deleteBranch: inRepo(branchOps.deleteBranch),
    deleteRemoteBranch: inRepo(branchOps.deleteRemoteBranch),
    restoreBranch: inRepo(branchOps.restoreBranch),
    rebasePreview: inRepo(rebaseCmd.preview),
    rebaseOnto: inRepo(rebaseCmd.rebase),
    interactiveRebasePreview: inRepo(interactive.preview),
    interactiveRebase: inRepo(interactive.interactiveRebase),
    rebaseSkip: inRepo(rebaseCmd.skip),
    amSkip: inRepo(patch.amSkip),
    createPatch: inRepo(patch.createPatch),
    inspectPatch: inRepo(patch.inspectPatch),
    applyPatch: inRepo(patch.applyPatch),
    cherryPick: inRepo(pick.cherryPick),
    revertCommit: inRepo(pick.revert),
    resetPreview: inRepo(resetCmd.preview),
    resetTo: inRepo(resetCmd.reset),
    // Read-only: outside the queue, so it can be read right before and after a queued action.
    headState: async (repoId: string) => undoCmd.headState((await repos.getRepo(repoId)).path),
    applyUndoSteps: inRepo(undoCmd.applySteps),
    listFiles: inRepo(files.listFiles),
    fileHistory: inRepo(files.fileHistory),
    fileInfo: inRepo(files.fileInfo),
    // Not queued: only reads, and the viewer shouldn't wait behind a fetch.
    imageBlob: async (repoId: string, oid: string, path: string, force?: boolean) =>
      images.imageBlob((await repos.getRepo(repoId)).path, oid, path, force === true),
    kicadRender: async (repoId: string, oid: string, path: string, force?: boolean) =>
      kicad.kicadRender((await repos.getRepo(repoId)).path, oid, path, force === true),
    kicadInfo: (again?: boolean) => kicad.kicadInfo(again === true),
    easyedaRender: async (repoId: string, oid: string, path: string, force?: boolean) =>
      easyedaRender((await repos.getRepo(repoId)).path, oid, path, force === true),
    altiumRender: async (repoId: string, oid: string, path: string, force?: boolean) =>
      altiumRender((await repos.getRepo(repoId)).path, oid, path, force === true),
    aboutInfo: async () => {
      // "git version 2.47.1" → "2.47.1" (Windows adds ".windows.1", kept).
      const gitVersion = await git(['--version'], homedir())
        .then((out) => out.trim().replace(/^git version /, '') || null)
        .catch(() => null)
      return {
        version: host.appVersion(),
        electron: process.versions.electron ?? null,
        chrome: process.versions.chrome ?? null,
        node: process.versions.node,
        git: gitVersion,
        os: `${OS_NAMES[process.platform] ?? process.platform} ${release()} (${process.arch})`
      }
    },
    fileDiff: inRepo(files.fileDiff),
    blame: inRepo(files.blame),
    stashes: inRepo(stash.list),
    stashSave: inRepo(stash.save),
    stashShow: inRepo(stash.show),
    stashApply: inRepo(stash.apply),
    stashDrop: inRepo(stash.drop),
    fetch: withProgress('fetch', cmd.fetch),
    pull: withProgress('pull', cmd.pull),
    push: withProgress('push', cmd.push),
    fetchRemote: withProgress('fetch', remotesCmd.fetchRemote),
    pullFrom: withProgress('pull', remotesCmd.pullFrom),
    pushTo: withProgress('push', remotesCmd.pushTo),
    // Read-only, and can wait for a slow server: outside the repository's queue.
    async remoteCheck(repoId, url) {
      return remotesCmd.checkRemote((await repos.getRepo(repoId)).path, url)
    },
    remoteAdd: withProgress('fetch', remotesCmd.addRemote),
    remoteEdit: inRepo(remotesCmd.editRemote),
    remoteRemove: inRepo(remotesCmd.removeRemote),
    setPushDefault: inRepo(remotesCmd.setPushDefault),
    setUpstream: inRepo(remotesCmd.setUpstream),
    // Pull requests (merge requests on GitLab): the host's API calls run outside the repository's queue;
    // checkout changes files, so it queues.
    async pullRequests(repoId, state) {
      const path = (await repos.getRepo(repoId)).path
      const provider = await repoProvider(path, 'pulls')
      return provider ? pulls.list(path, provider, state) : { repo: null, pulls: [] }
    },
    async pullRequest(repoId, number) {
      const path = (await repos.getRepo(repoId)).path
      return pulls.detail(path, await needProvider(path, 'pulls'), number)
    },
    async checkoutPullRequest(repoId, number) {
      const repo = await repos.getRepo(repoId)
      const provider = await needProvider(repo.path, 'pulls')
      return enqueue(repo.path, () => pulls.checkout(repo.path, provider, number))
    },
    async pullRequestDraft(repoId) {
      const path = (await repos.getRepo(repoId)).path
      return pulls.draft(path, await needProvider(path, 'pulls'))
    },
    async addDiffImagesWorkflows(repoId) {
      return addDiffImagesWorkflows((await repos.getRepo(repoId)).path)
    },
    async createPullRequest(repoId, pr) {
      const path = (await repos.getRepo(repoId)).path
      return pulls.create(path, await needProvider(path, 'pulls'), pr)
    },
    // Issues: API calls only, outside the repository's queue.
    async issues(repoId, state) {
      const path = (await repos.getRepo(repoId)).path
      const provider = await repoProvider(path, 'issues')
      return provider ? issues.list(path, provider, state) : { repo: null, disabled: false, issues: [] }
    },
    async issue(repoId, number) {
      const path = (await repos.getRepo(repoId)).path
      return issues.detail(path, await needProvider(path, 'issues'), number)
    },
    // Publishing and forks: the host's API calls and the remote changes run in the repository's queue.
    githubOwners: (server) => publishCmd.owners(providerForHost(server, 'publish repositories')),
    remotes: inRepo(publishCmd.remotes),
    async publishRepository(repoId, request) {
      const repo = await repos.getRepo(repoId)
      const provider = providerForHost(request?.host, 'publish repositories')
      const report = progressReporter('push', repoId)
      return enqueue(repo.path, () => publishCmd.publish(repo.path, provider, request, report))
    },
    async forkInfo(repoId) {
      const path = (await repos.getRepo(repoId)).path
      return publishCmd.forkInfo(path, await originProvider(path, 'fork repositories'))
    },
    async forkRepository(repoId, organization) {
      const repo = await repos.getRepo(repoId)
      const provider = await originProvider(repo.path, 'fork repositories')
      return enqueue(repo.path, () => publishCmd.fork(repo.path, provider, organization))
    },
    forcePushPreview: inRepo(cmd.forcePushPreview),
    async forcePush(repoId, expectedLocalSha, expectedRemoteSha) {
      const repo = await repos.getRepo(repoId)
      const report = progressReporter('push', repoId)
      return enqueue(repo.path, () => {
        report({ phase: 'Connecting', percent: 0, detail: '' })
        return cmd.forcePush(repo.path, expectedLocalSha, expectedRemoteSha, report)
      })
    }
  }

  return { handlers, addRepoAt, initRepoAt, cloneInto, stopWatching: () => repoWatcher.stop(), closeTerminals: () => terminals.kill(null) }
}
