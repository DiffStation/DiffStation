// Reset the current branch (or detached HEAD) to a commit, with a preview of what it changes.
import type { ResetMode, ResetPreview, ResetResult } from '../../shared/api'
import { status } from './commands'
import { git } from './exec'

const MODES: readonly ResetMode[] = ['soft', 'mixed', 'hard', 'keep']

async function resolveCommit(repo: string, sha: unknown): Promise<string> {
  if (typeof sha !== 'string' || !/^[0-9a-f]{7,64}$/i.test(sha)) throw new Error('Invalid commit id')
  const commit = (await git(['rev-parse', '--verify', '-q', `${sha}^{commit}`], repo, { okExitCodes: [0, 1] })).trim()
  if (!commit) throw new Error(`Commit ${sha.slice(0, 7)} was not found`)
  return commit
}

const count = async (repo: string, args: string[]) => Number((await git(['rev-list', '--count', ...args], repo)).trim()) || 0

export async function preview(repo: string, sha: string): Promise<ResetPreview> {
  const target = await resolveCommit(repo, sha)
  const { branch, files, operation } = await status(repo)
  if (!branch.oid) throw new Error('This branch has no commits yet.')

  const removed = await count(repo, ['HEAD', `^${target}`])
  const added = await count(repo, [target, '^HEAD'])
  // Of the removed commits: those no other branch, tag or remote branch has. After the reset
  // they are only reachable through the reflog (still recoverable, but easy to lose track of).
  // (--exclude patterns for --branches are names without refs/heads/.)
  const others = branch.head ? [`--exclude=${branch.head}`] : []
  const unreferenced = removed
    ? await count(repo, ['HEAD', `^${target}`, '--not', ...others, '--branches', '--tags', '--remotes'])
    : 0
  // Of the removed commits: those already on the upstream branch (pushed).
  // (The upstream can be gone, e.g. deleted on the remote: then nothing counts as pushed.)
  const upstreamExists =
    !!branch.upstream &&
    (await git(['rev-parse', '--verify', '-q', `${branch.upstream}^{commit}`], repo, { okExitCodes: [0, 1] })).trim() !== ''
  const pushed = removed && upstreamExists ? removed - (await count(repo, ['HEAD', `^${target}`, `^${branch.upstream}`])) : 0

  const tracked = files.filter((f) => f.worktree !== '?')
  return {
    target,
    head: branch.oid,
    branch: branch.head,
    removed,
    added,
    unreferenced,
    pushed,
    upstream: branch.upstream,
    changedFiles: tracked.length,
    untrackedFiles: files.length - tracked.length,
    blocked: operation
      ? `Finish or abort the ${operation.kind} in progress first.`
      : files.some((f) => f.conflicted)
        ? 'Resolve the conflicted files first.'
        : null
  }
}

/**
 * Reset HEAD to the commit. `expectedHead` is the HEAD the user saw in the preview: if the branch
 * moved since (a commit, a pull, a terminal), nothing happens.
 */
export async function reset(repo: string, sha: string, mode: ResetMode, expectedHead: string): Promise<ResetResult> {
  if (!MODES.includes(mode)) throw new Error('Invalid reset mode')
  const target = await resolveCommit(repo, sha)
  const p = await preview(repo, target)
  if (p.blocked) throw new Error(p.blocked)
  if (p.head !== expectedHead) throw new Error('The branch has moved since you opened this. Nothing was changed: try again.')

  // --keep is "hard, but refuse if it would lose local changes"; used by Undo after a hard reset.
  try {
    await git(['reset', `--${mode}`, '-q', target], repo)
  } catch (e) {
    const files = [...String(e).matchAll(/Entry '(.+?)' not uptodate/g)].map((m) => m[1])
    if (mode === 'keep' && files.length) {
      throw new Error(
        `These files changed since the reset, and undoing it would overwrite them:\n    ${files.join('\n    ')}\n\n` +
          'Commit or stash those changes first, then undo again. Nothing was changed.'
      )
    }
    throw e
  }
  return { previous: p.head, current: target }
}
