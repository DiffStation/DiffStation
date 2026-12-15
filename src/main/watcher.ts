// Watch the open repository and tell the UI when something changed outside the app
// (an editor saving a file, a terminal commit, a background fetch, ...).
import watcher from '@parcel/watcher'
import { join, relative, sep } from 'node:path'
import type { RepoChange, WatchStatus } from '../shared/api'
import { git } from './git/exec'

type Send = (change: RepoChange) => void

/** Changes in these parts of .git matter; the rest (objects, logs, hooks, locks) are noise. */
function gitDirKind(rel: string): 'git' | null {
  const p = rel.split(sep).join('/')
  if (/\.lock$/.test(p)) return null
  if (/^(HEAD|ORIG_HEAD|FETCH_HEAD|MERGE_HEAD|CHERRY_PICK_HEAD|REVERT_HEAD|packed-refs|index)$/.test(p)) return 'git'
  if (/^(refs|rebase-merge|rebase-apply)(\/|$)/.test(p)) return 'git'
  return null
}

const QUIET_MS = 250 // wait for a burst of changes to settle
const MAX_WAIT_MS = 1500 // …but report at least this often during a long burst

export class RepoWatcher {
  private subscriptions: watcher.AsyncSubscription[] = []
  private repoId: string | null = null
  private pending: { worktree: boolean; git: boolean } = { worktree: false, git: false }
  private quietTimer: NodeJS.Timeout | null = null
  private firstPending = 0
  private generation = 0

  constructor(private readonly send: Send) {}

  /** Watch `repoPath` (replacing any previous watch), or stop watching with null. */
  async watch(repoId: string | null, repoPath: string | null): Promise<WatchStatus> {
    const gen = ++this.generation
    await this.stop()
    if (!repoId || !repoPath) return { watching: false, error: null }
    this.repoId = repoId

    try {
      const gitDir = (await git(['rev-parse', '--absolute-git-dir'], repoPath)).trim()
      // Don't watch what Git ignores (node_modules, build output): a build in the background
      // would otherwise mean a flood of events, and on Linux one inotify watch per directory.
      const ignoredDirs = (
        await git(['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'], repoPath)
      )
        .split('\0')
        .filter((p) => p.endsWith('/'))
        .slice(0, 500)
        .map((p) => p.slice(0, -1))

      const insideWorktree = gitDir.startsWith(repoPath + sep)
      const worktreeSub = await watcher.subscribe(
        repoPath,
        (err, events) => {
          if (err || gen !== this.generation) return
          void this.onWorktreeEvents(repoPath, gitDir, insideWorktree, events)
        },
        { ignore: [...ignoredDirs, ...(insideWorktree ? [join(relative(repoPath, gitDir), 'objects')] : [])] }
      )
      this.subscriptions.push(worktreeSub)
      // A .git outside the working tree (worktrees, GIT_DIR setups): watch it separately.
      if (!insideWorktree) {
        this.subscriptions.push(
          await watcher.subscribe(
            gitDir,
            (err, events) => {
              if (err || gen !== this.generation) return
              if (events.some((e) => gitDirKind(relative(gitDir, e.path)))) this.mark('git')
            },
            { ignore: ['objects', 'logs'] }
          )
        )
      }
      if (gen !== this.generation) await this.stop()
      return { watching: true, error: null }
    } catch (e) {
      await this.stop()
      // e.g. Linux inotify limit reached, or a network drive that cannot be watched.
      return { watching: false, error: e instanceof Error ? e.message : String(e) }
    }
  }

  private async onWorktreeEvents(repoPath: string, gitDir: string, insideWorktree: boolean, events: watcher.Event[]) {
    const files: string[] = []
    for (const e of events) {
      if (insideWorktree && (e.path === gitDir || e.path.startsWith(gitDir + sep))) {
        if (gitDirKind(relative(gitDir, e.path))) this.mark('git')
      } else {
        files.push(relative(repoPath, e.path))
      }
    }
    if (files.length === 0 || this.pending.worktree) return
    // Files Git ignores (e.g. a new build folder not yet excluded above) don't change the status.
    const sample = files.slice(0, 200)
    try {
      const ignored = (
        // (Without --no-index: a tracked file is never "ignored", even if a pattern matches it.)
        await git(['check-ignore', '--stdin', '-z'], repoPath, { stdin: sample.join('\0'), okExitCodes: [0, 1] })
      )
        .split('\0')
        .filter(Boolean)
      if (files.length > sample.length || ignored.length < sample.length) this.mark('worktree')
    } catch {
      this.mark('worktree')
    }
  }

  private mark(kind: 'worktree' | 'git') {
    if (!this.pending.worktree && !this.pending.git) this.firstPending = Date.now()
    this.pending[kind] = true
    if (this.quietTimer) clearTimeout(this.quietTimer)
    const wait = Math.max(0, Math.min(QUIET_MS, this.firstPending + MAX_WAIT_MS - Date.now()))
    this.quietTimer = setTimeout(() => this.flush(), wait)
  }

  private flush() {
    this.quietTimer = null
    const { worktree, git: gitChanged } = this.pending
    this.pending = { worktree: false, git: false }
    if (this.repoId && (worktree || gitChanged)) this.send({ repoId: this.repoId, worktree, git: gitChanged })
  }

  async stop(): Promise<void> {
    if (this.quietTimer) clearTimeout(this.quietTimer)
    this.quietTimer = null
    this.pending = { worktree: false, git: false }
    this.repoId = null
    const subs = this.subscriptions
    this.subscriptions = []
    await Promise.all(subs.map((s) => s.unsubscribe().catch(() => undefined)))
  }
}
