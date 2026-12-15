// API handlers that need no Electron. Shared by the desktop app (ipc.ts) and the
// browser preview server (src/web/server.ts), which each add their own host-specific parts:
// folder pickers, the file manager, the trash, and GitHub sign-in.
import type { ChildProcess } from 'node:child_process'
import { existsSync, promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import type {
  BranchRef,
  DiscardRequest,
  GitDesktopApi,
  OperationProgress,
  ProgressOperation,
  ProgressPhase,
  RepoChange,
  RepoInfo
} from '../shared/api'
import { repoNameFromUrl } from '../shared/repoName'
import * as blobCmd from './git/blobs'
import * as cmd from './git/commands'
import * as compareCmd from './git/compare'
import * as undoCmd from './git/undo'
import * as conflicts from './git/conflicts'
import { enqueue } from './git/exec'
import * as identity from './git/identity'
import * as branchOps from './git/branchOps'
import * as files from './git/files'
import type { GitHubClient } from './github/client'
import * as pulls from './github/pulls'
import * as publishCmd from './github/publish'
import * as pick from './git/pick'
import * as interactive from './git/interactiveRebase'
import * as rebaseCmd from './git/rebase'
import * as resetCmd from './git/reset'
import * as searchCmd from './git/search'
import * as stash from './git/stash'
import * as tags from './git/tags'
import * as repos from './repos'
import * as settings from './settings'
import { RepoWatcher } from './watcher'

export interface Host {
  /** Deliver a progress update to the UI. */
  sendProgress(progress: OperationProgress): void
  /** Tell the UI that the watched repository changed. */
  sendRepoChanged(change: RepoChange): void
  /** Move a file to the Recycle Bin / Trash. */
  trash(absolutePath: string): Promise<void>
  /** The signed-in GitHub user's API client, or null when signed out. */
  githubClient(): GitHubClient | null
}

/** The handlers in this file; the host adds the rest of GitDesktopApi. */
export type CoreHandlers = Omit<
  GitDesktopApi,
  | 'addRepo'
  | 'initRepo'
  | 'cloneRepo'
  | 'chooseFolder'
  | 'openInFileManager'
  | 'githubAccount'
  | 'githubSignInStart'
  | 'githubSignInWait'
  | 'githubSignInCancel'
  | 'githubSignOut'
  | 'githubRepos'
  | 'updateStatus'
  | 'checkForUpdates'
  | 'installUpdate'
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
  function withProgress(
    operation: ProgressOperation,
    fn: (repoPath: string, onProgress: (p: ProgressPhase) => void) => Promise<void>
  ) {
    return async (repoId: string): Promise<void> => {
      const repo = await repos.getRepo(repoId)
      const report = progressReporter(operation, repoId)
      return enqueue(repo.path, () => {
        report({ phase: 'Connecting', percent: 0, detail: '' })
        return fn(repo.path, report)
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

  function github(purpose = 'work with pull requests'): GitHubClient {
    const client = host.githubClient()
    if (!client) throw new Error(`Sign in to GitHub to ${purpose}.`)
    return client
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
    log: inRepo(cmd.log),
    // Read-only and cheap: outside the queue, so refreshes can skip an unchanged history quickly.
    logSignature: async (repoId: string) => cmd.logSignature((await repos.getRepo(repoId)).path),
    blobs: async (repoId: string, oids: string[]) => blobCmd.blobs((await repos.getRepo(repoId)).path, oids),
    showCommit: inRepo(cmd.showCommit),
    branches: inRepo(cmd.branches),
    // Read-only: outside the repository's queue, so comparing never waits behind a fetch.
    async refNames(repoId) {
      return compareCmd.refNames((await repos.getRepo(repoId)).path)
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
    cherryPick: inRepo(pick.cherryPick),
    revertCommit: inRepo(pick.revert),
    resetPreview: inRepo(resetCmd.preview),
    resetTo: inRepo(resetCmd.reset),
    // Read-only: outside the queue, so it can be read right before and after a queued action.
    headState: async (repoId: string) => undoCmd.headState((await repos.getRepo(repoId)).path),
    applyUndoSteps: inRepo(undoCmd.applySteps),
    listFiles: inRepo(files.listFiles),
    fileHistory: inRepo(files.fileHistory),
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
    // Pull requests: the GitHub API calls run outside the repository's queue; checkout changes files, so it queues.
    async pullRequests(repoId, state) {
      return pulls.list((await repos.getRepo(repoId)).path, github(), state)
    },
    async pullRequest(repoId, number) {
      return pulls.detail((await repos.getRepo(repoId)).path, github(), number)
    },
    async checkoutPullRequest(repoId, number) {
      const repo = await repos.getRepo(repoId)
      const client = github()
      return enqueue(repo.path, () => pulls.checkout(repo.path, client, number))
    },
    async pullRequestDraft(repoId) {
      return pulls.draft((await repos.getRepo(repoId)).path, github())
    },
    async createPullRequest(repoId, pr) {
      return pulls.create((await repos.getRepo(repoId)).path, github(), pr)
    },
    // Publishing and forks: the GitHub calls and the remote changes run in the repository's queue.
    githubOwners: () => publishCmd.owners(github('publish repositories')),
    remotes: inRepo(publishCmd.remotes),
    async publishRepository(repoId, request) {
      const repo = await repos.getRepo(repoId)
      const client = github('publish repositories')
      const report = progressReporter('push', repoId)
      return enqueue(repo.path, () => publishCmd.publish(repo.path, client, request, report))
    },
    async forkInfo(repoId) {
      return publishCmd.forkInfo((await repos.getRepo(repoId)).path, github('fork repositories'))
    },
    async forkRepository(repoId, organization) {
      const repo = await repos.getRepo(repoId)
      const client = github('fork repositories')
      return enqueue(repo.path, () => publishCmd.fork(repo.path, client, organization))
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

  return { handlers, addRepoAt, initRepoAt, cloneInto, stopWatching: () => repoWatcher.stop() }
}
