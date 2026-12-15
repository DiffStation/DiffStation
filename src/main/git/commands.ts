// Git operations. Every function takes the repository's absolute path first.
// None of them queue: callers (ipc.ts) wrap them in enqueue().
import type { ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { dirname } from 'node:path'
import type {
  Branch,
  ForcePushPreview,
  Commit,
  DiffRequest,
  LineActionRequest,
  MergeResult,
  ProgressPhase,
  RepoStatus
} from '../../shared/api'
import { LOG_MAX, LOG_PAGE } from '../../shared/api'
import { buildPartialPatch, supportedLineActions } from '../../shared/patch'
import { currentOperation } from './conflicts'
import { git, GitError } from './exec'
import { CLONE_PHASES, FETCH_PHASES, ProgressParser, PULL_PHASES, PUSH_PHASES, type PhaseSpec } from './progress'
import { BRANCH_FORMAT, LOG_FORMAT, parseBranches, parseLog, parseStatus } from './parse'

export const MAX_DIFF_CHARS = 2_000_000

export type OnProgress = (progress: ProgressPhase) => void

/** Run a network command with `--progress`, parsing its stderr into progress updates. */
async function gitWithProgress(
  args: string[],
  cwd: string,
  phases: PhaseSpec[],
  onProgress?: OnProgress,
  onProcess?: (process: ChildProcess) => void
): Promise<string> {
  const parser = new ProgressParser(phases)
  return git(args, cwd, {
    processCallback: (child) => {
      onProcess?.(child)
      if (!onProgress) return
      child.stderr?.on('data', (chunk: Buffer) => {
        for (const update of parser.push(chunk.toString())) onProgress(update)
      })
    }
  })
}

/** All of Git's stderr: error messages shown to the user are trimmed, and drop lines such as "! [rejected] … (stale info)". */
const fullStderr = (e: unknown) => (e instanceof GitError ? e.stderr : String(e))

/** Feed paths on stdin instead of argv: avoids Windows command-line length limits. */
const pathspecStdin = (paths: string[]) => ({
  args: ['--pathspec-from-file=-', '--pathspec-file-nul'],
  stdin: paths.join('\0')
})

function assertPaths(paths: unknown): asserts paths is string[] {
  if (!Array.isArray(paths) || paths.some((p) => typeof p !== 'string' || p === '')) {
    throw new Error('Invalid file list')
  }
}

function assertRefName(name: unknown): asserts name is string {
  if (typeof name !== 'string' || !name || name.startsWith('-') || /[\s\0~^:?*[\\]/.test(name)) {
    throw new Error(`Invalid branch name: ${String(name)}`)
  }
}

export async function toplevel(dir: string): Promise<string> {
  return (await git(['rev-parse', '--show-toplevel'], dir)).trim()
}

async function hasHead(repo: string): Promise<boolean> {
  const out = await git(['rev-parse', '--verify', '-q', 'HEAD'], repo, { okExitCodes: [0, 1] })
  return out.trim() !== ''
}

export async function status(repo: string): Promise<RepoStatus> {
  const out = await git(
    ['--no-optional-locks', 'status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all'],
    repo
  )
  return { ...parseStatus(out), operation: await currentOperation(repo) }
}

export async function diff(repo: string, req: DiffRequest): Promise<string> {
  assertPaths([req.path])
  // Fixed a/ b/ prefixes regardless of the user's diff.noprefix / diff.mnemonicPrefix, so patches apply with -p1.
  const base = ['diff', '--no-ext-diff', '--no-color', '--src-prefix=a/', '--dst-prefix=b/']
  const out = req.untracked
    ? await git([...base, '--no-index', '--', '/dev/null', req.path], repo, { okExitCodes: [0, 1] })
    : await git([...base, ...(req.staged ? ['--cached'] : []), '--', req.path], repo)
  return out.length > MAX_DIFF_CHARS
    ? out.slice(0, MAX_DIFF_CHARS) + '\n\\ Diff truncated: file too large to display'
    : out
}

/** Stage, unstage or discard only some lines of one file's diff. */
export async function applyLines(repo: string, req: LineActionRequest): Promise<void> {
  if (!req || typeof req.diff !== 'string' || !Array.isArray(req.lines)) throw new Error('Invalid request')
  const side = req.staged ? 'staged' : 'unstaged'
  const current = await diff(repo, { path: req.path, staged: req.staged, untracked: req.untracked })
  if (current !== req.diff) {
    throw new Error('The file changed since its diff was shown. The diff has been refreshed: select the lines again.')
  }
  if (!supportedLineActions(current, side).includes(req.action)) {
    throw new Error(`Cannot ${req.action} individual lines of this file. Use the whole-file action instead.`)
  }
  const patch = buildPartialPatch(current, new Set(req.lines), req.action)
  if (!patch) return

  const args = ['apply', '--recount', '--whitespace=nowarn']
  if (req.action !== 'discard') args.push('--cached')
  if (req.action !== 'stage') args.push('--reverse')
  await git(args, repo, { stdin: patch })
}

export async function stage(repo: string, paths: string[]): Promise<void> {
  assertPaths(paths)
  const { args, stdin } = pathspecStdin(paths)
  await git(['add', '--all', ...args], repo, { stdin })
}

export async function unstage(repo: string, paths: string[]): Promise<void> {
  assertPaths(paths)
  const { args, stdin } = pathspecStdin(paths)
  if (await hasHead(repo)) {
    await git(['restore', '--staged', ...args], repo, { stdin })
  } else {
    // No commits yet: there is nothing to restore from, so just drop the paths from the index.
    await git(['rm', '--cached', '-r', '-q', ...args], repo, { stdin })
  }
}

/** Throw away unstaged changes to tracked files (the index copy is kept). */
export async function discardTracked(repo: string, paths: string[]): Promise<void> {
  assertPaths(paths)
  if (paths.length === 0) return
  const { args, stdin } = pathspecStdin(paths)
  await git(['restore', '--worktree', ...args], repo, { stdin })
}

export async function commit(repo: string, message: string, amend: boolean): Promise<void> {
  if (typeof message !== 'string' || !message.trim()) throw new Error('Commit message is empty')
  await git(['commit', '-F', '-', ...(amend ? ['--amend'] : [])], repo, { stdin: message })
}

export async function log(repo: string, limit: number): Promise<Commit[]> {
  const n = Math.max(1, Math.min(Math.floor(Number(limit)) || LOG_PAGE, LOG_MAX))
  try {
    const out = await git(
      ['log', '--exclude=refs/stash', '--all', '--date-order', `--max-count=${n}`, `--format=${LOG_FORMAT}`],
      repo
    )
    return parseLog(out)
  } catch (e) {
    if (/does not have any commits|bad default revision/i.test(String(e))) return []
    throw e
  }
}

export async function logSignature(repo: string): Promise<string> {
  const [refs, head, symbolic] = await Promise.all([
    git(['for-each-ref', '--format=%(objectname) %(refname)'], repo),
    git(['rev-parse', '-q', '--verify', 'HEAD'], repo, { okExitCodes: [0, 1] }),
    // HEAD -> branch is shown in History, so switching branches at the same commit counts too.
    git(['symbolic-ref', '-q', 'HEAD'], repo, { okExitCodes: [0, 1] })
  ])
  return createHash('sha1').update(refs).update('\0').update(head).update('\0').update(symbolic).digest('hex')
}

export async function showCommit(repo: string, sha: string): Promise<string> {
  if (typeof sha !== 'string' || !/^[0-9a-f]{7,64}$/i.test(sha)) throw new Error('Invalid commit id')
  const out = await git(
    ['show', '--no-ext-diff', '--no-color', '--format=fuller', '--stat', '--patch', '--diff-merges=first-parent', sha],
    repo
  )
  return out.length > MAX_DIFF_CHARS ? out.slice(0, MAX_DIFF_CHARS) + '\n\\ Diff truncated' : out
}

export async function branches(repo: string): Promise<Branch[]> {
  const out = await git(['for-each-ref', `--format=${BRANCH_FORMAT}`, 'refs/heads', 'refs/remotes'], repo)
  return parseBranches(out)
}

export async function checkout(repo: string, name: string, remote: boolean): Promise<void> {
  assertRefName(name)
  if (!remote) {
    await git(['switch', name], repo)
    return
  }
  // Remote branch `origin/feature`: switch to local `feature`, creating it to track the remote if needed.
  const local = name.slice(name.indexOf('/') + 1)
  const exists = await git(['rev-parse', '--verify', '-q', `refs/heads/${local}`], repo, { okExitCodes: [0, 1] })
  await git(exists.trim() ? ['switch', local] : ['switch', '--track', name], repo)
}

export const isCommitId = (sha: unknown): sha is string => typeof sha === 'string' && /^[0-9a-f]{7,64}$/i.test(sha)

export async function createBranch(
  repo: string,
  name: string,
  startPoint: string | null = null,
  checkout = true
): Promise<void> {
  assertRefName(name)
  if (startPoint !== null && startPoint !== undefined && !isCommitId(startPoint)) throw new Error('Invalid commit id')
  await git(['check-ref-format', '--branch', name], repo)
  const at = startPoint ? [startPoint] : []
  await git(checkout === false ? ['branch', name, ...at] : ['switch', '-c', name, ...at], repo)
}

export async function checkoutCommit(repo: string, sha: string): Promise<void> {
  if (!isCommitId(sha)) throw new Error('Invalid commit id')
  await git(['switch', '--detach', sha], repo)
}

export async function mergeBranch(repo: string, name: string): Promise<MergeResult> {
  assertRefName(name)
  const { branch, operation, files } = await status(repo)
  if (operation) throw new Error(`Finish or abort the ${operation.kind} in progress first.`)
  if (files.some((f) => f.conflicted)) throw new Error('Resolve the conflicted files first.')
  if (branch.head === name) throw new Error('A branch cannot be merged into itself.')

  try {
    const out = await git(['merge', '--no-edit', name], repo, { env: { GIT_EDITOR: ':' } })
    if (/Already up[ -]to[ -]date/i.test(out)) return 'up-to-date'
    if (/Fast-forward/.test(out)) return 'fast-forward'
    return 'merged'
  } catch (e) {
    // Git exits with an error when it stops for conflicts; the merge itself is in progress.
    if ((await currentOperation(repo))?.kind === 'merge') return 'conflicts'
    throw e
  }
}

export async function fetch(repo: string, onProgress?: OnProgress): Promise<void> {
  await gitWithProgress(['fetch', '--progress', '--all', '--prune'], repo, FETCH_PHASES, onProgress)
}

export async function pull(repo: string, onProgress?: OnProgress): Promise<void> {
  // Respect the user's pull.rebase setting; otherwise merge (Git >= 2.33 refuses to guess).
  const rebase = await git(['config', '--get', 'pull.rebase'], repo, { okExitCodes: [0, 1] })
  const args = rebase.trim() ? ['pull', '--progress'] : ['pull', '--progress', '--no-rebase']
  await gitWithProgress(args, repo, PULL_PHASES, onProgress)
}

export async function push(repo: string, onProgress?: OnProgress): Promise<void> {
  const { branch } = await status(repo)
  if (!branch.head) throw new Error('Cannot push: HEAD is detached. Check out a branch first.')
  try {
    if (branch.upstream) {
      await gitWithProgress(['push', '--progress'], repo, PUSH_PHASES, onProgress)
      return
    }
    const remotes = (await git(['remote'], repo)).split('\n').filter(Boolean)
    if (remotes.length === 0) {
      throw new Error('This repository has no remote yet. Publish it to GitHub, or add one with: git remote add origin <url>')
    }
    // Where Git would push (remote.pushDefault, as set up for a fork), else origin.
    const pushDefault = (await git(['config', '--get', 'remote.pushDefault'], repo, { okExitCodes: [0, 1] })).trim()
    const remote = remotes.includes(pushDefault) ? pushDefault : remotes.includes('origin') ? 'origin' : remotes[0]
    await pushBranch(repo, remote, branch.head, onProgress)
  } catch (e) {
    const stderr = fullStderr(e)
    if (/non-fast-forward|fetch first|Updates were rejected/i.test(stderr)) {
      throw new Error(
        `${e instanceof Error ? e.message : String(e)}\n\n` +
          'The remote branch has commits this branch does not. Pull to bring them in first. ' +
          'If you rewrote this branch on purpose (rebase, reset, amend), use “Force push…” from the ▾ next to Push.'
      )
    }
    if (/github\.com/i.test(stderr) && /Permission to .* denied|returned error: 403|403 Forbidden/i.test(stderr)) {
      throw new Error(
        `${e instanceof Error ? e.message : String(e)}\n\n` +
          'Your GitHub account can’t push to this repository. To propose changes, fork it (⋯ menu → Fork on GitHub…), then push to your fork.'
      )
    }
    throw e
  }
}

/** Push a branch to a remote and make it the branch's upstream. */
export async function pushBranch(repo: string, remote: string, branch: string, onProgress?: OnProgress): Promise<void> {
  await gitWithProgress(['push', '--progress', '--set-upstream', remote, `refs/heads/${branch}:refs/heads/${branch}`], repo, PUSH_PHASES, onProgress)
}

/** Where the current branch pushes: its upstream's remote and branch, and what we last saw there. */
async function pushTarget(repo: string) {
  const { branch } = await status(repo)
  if (!branch.head) throw new Error('HEAD is detached. Check out a branch first.')
  const [remote, remoteRef] = (
    await git(['for-each-ref', '--format=%(upstream:remotename)%00%(upstream:remoteref)', `refs/heads/${branch.head}`], repo)
  )
    .trim()
    .split('\0')
  if (!remote || !remoteRef) throw new Error(`${branch.head} has no upstream branch: use Push to publish it.`)
  const trackingSha = branch.upstream
    ? (await git(['rev-parse', '--verify', '-q', `refs/remotes/${branch.upstream}^{commit}`], repo, { okExitCodes: [0, 1] })).trim()
    : ''
  return { branch, remote, remoteRef, trackingSha }
}

/** What a force push of the current branch would do, based on the last fetch. */
export async function forcePushPreview(repo: string): Promise<ForcePushPreview> {
  const { branch, remote, remoteRef, trackingSha } = await pushTarget(repo)
  if (!trackingSha) throw new Error(`${branch.upstream} does not exist (any more): use Push to publish ${branch.head}.`)
  // Remote commits the push removes from the branch (not in the local branch).
  const lost = (
    await git(['log', '--format=%H%x1f%an%x1f%at%x1f%s', `HEAD..${trackingSha}`, '-n', '50'], repo)
  )
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [sha, author, time, subject] = l.split('\x1f')
      return { sha, author, timestamp: Number(time) * 1000, subject }
    })
  const overwritten = Number((await git(['rev-list', '--count', `HEAD..${trackingSha}`], repo)).trim()) || 0
  const defaultRef = (
    await git(['symbolic-ref', '-q', `refs/remotes/${remote}/HEAD`], repo, { okExitCodes: [0, 1] })
  ).trim()
  return {
    branch: branch.head!,
    remote,
    remoteBranch: remoteRef.replace(/^refs\/heads\//, ''),
    localSha: branch.oid!,
    remoteSha: trackingSha,
    ahead: branch.ahead,
    overwritten,
    lost,
    isDefaultBranch: defaultRef === `refs/remotes/${remote}/${remoteRef.replace(/^refs\/heads\//, '')}`
  }
}

/**
 * Force push with lease: only overwrites the remote branch if it is still at `expectedRemoteSha`
 * (what the user reviewed). If anyone pushed since, Git refuses and nothing changes.
 */
export async function forcePush(
  repo: string,
  expectedLocalSha: string,
  expectedRemoteSha: string,
  onProgress?: OnProgress
): Promise<void> {
  for (const sha of [expectedLocalSha, expectedRemoteSha]) {
    if (typeof sha !== 'string' || !/^[0-9a-f]{40,64}$/.test(sha)) throw new Error('Invalid commit id')
  }
  const { branch, remote, remoteRef } = await pushTarget(repo)
  if (branch.oid !== expectedLocalSha) throw new Error(`${branch.head} has changed since you reviewed it. Nothing was pushed: try again.`)
  try {
    await gitWithProgress(
      [
        'push', '--progress', `--force-with-lease=${remoteRef}:${expectedRemoteSha}`,
        remote, `refs/heads/${branch.head}:${remoteRef}`
      ],
      repo,
      PUSH_PHASES,
      onProgress
    )
  } catch (e) {
    // Only the lease failing; other refusals (protected branch, hooks) keep Git's own message.
    if (/stale info/i.test(fullStderr(e))) {
      throw new Error(
        `Nothing was pushed: ${remote}/${remoteRef.replace(/^refs\/heads\//, '')} has changed since your last fetch ` +
          '(someone else pushed). Fetch, look at what is new, and decide again.'
      )
    }
    throw e
  }
}

export async function init(dir: string): Promise<void> {
  // Default new repositories to `main` unless the user configured something else.
  const configured = await git(['config', '--global', '--get', 'init.defaultBranch'], dir, {
    okExitCodes: [0, 1]
  })
  await git(configured.trim() ? ['init'] : ['init', '--initial-branch=main'], dir)
}

export async function clone(
  url: string,
  target: string,
  onProgress: OnProgress,
  onProcess?: (process: ChildProcess) => void
): Promise<void> {
  await gitWithProgress(
    ['clone', '--progress', '--recurse-submodules', '--', url, target],
    dirname(target),
    CLONE_PHASES,
    onProgress,
    onProcess
  )
}
