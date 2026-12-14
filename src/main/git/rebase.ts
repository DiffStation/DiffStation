// Rebase the current branch onto another branch (non-interactive), with a preview.
import type { RebasePreview, RebaseResult } from '../../shared/api'
import { status } from './commands'
import { currentOperation } from './conflicts'
import { git, GitError } from './exec'
import { identityInfo } from './identity'

function assertName(name: unknown): asserts name is string {
  if (typeof name !== 'string' || !name || name.startsWith('-') || /[\s\0~^:?*[\\]/.test(name)) {
    throw new Error(`Invalid branch name: ${String(name)}`)
  }
}

const count = async (repo: string, args: string[]) => Number((await git(['rev-list', '--count', ...args], repo)).trim()) || 0

async function resolveOnto(repo: string, onto: string): Promise<string> {
  assertName(onto)
  // Branch names only (local or remote-tracking), never options or arbitrary revisions.
  for (const ref of [`refs/heads/${onto}`, `refs/remotes/${onto}`]) {
    const sha = (await git(['rev-parse', '--verify', '-q', `${ref}^{commit}`], repo, { okExitCodes: [0, 1] })).trim()
    if (sha) return ref
  }
  throw new Error(`Branch ${onto} was not found`)
}

export async function preview(repo: string, onto: string): Promise<RebasePreview> {
  const ontoRef = await resolveOnto(repo, onto)
  const { branch, files, operation } = await status(repo)
  if (!branch.oid) throw new Error('This branch has no commits yet.')

  const replay = await count(repo, [`${ontoRef}..HEAD`])
  const merges = await count(repo, ['--merges', `${ontoRef}..HEAD`])
  const incoming = await count(repo, [`HEAD..${ontoRef}`])
  // Replayed commits get new ids: any already on the upstream must then be force-pushed.
  let pushed = 0
  if (replay && branch.upstream) {
    const up = (await git(['rev-parse', '--verify', '-q', `${branch.upstream}^{commit}`], repo, { okExitCodes: [0, 1] })).trim()
    if (up) pushed = replay - (await count(repo, [`${ontoRef}..HEAD`, `^${branch.upstream}`]))
  }

  let blocked: string | null = null
  if (operation) blocked = `Finish or abort the ${operation.kind} in progress first.`
  else if (files.some((f) => f.conflicted)) blocked = 'Resolve the conflicted files first.'
  else if (!branch.head) blocked = 'HEAD is detached: check out a branch to rebase it.'
  else if (ontoRef === `refs/heads/${branch.head}`) blocked = 'A branch cannot be rebased onto itself.'

  return {
    branch: branch.head,
    onto,
    head: branch.oid,
    replay,
    merges,
    incoming,
    pushed,
    upstream: branch.upstream,
    changedFiles: files.filter((f) => f.worktree !== '?').length,
    blocked
  }
}

/**
 * Rebase the current branch onto `onto`. `expectedHead` is the HEAD the user saw in the preview.
 * With autostash, uncommitted changes are stashed first and re-applied after.
 */
export async function rebase(repo: string, onto: string, autostash: boolean, expectedHead: string): Promise<RebaseResult> {
  const p = await preview(repo, onto)
  if (p.blocked) throw new Error(p.blocked)
  if (p.head !== expectedHead) throw new Error('The branch has moved since you opened this. Nothing was changed: try again.')
  if (p.incoming === 0) return { outcome: 'up-to-date', previous: p.head, autostashConflict: false }
  if (p.changedFiles > 0 && !autostash) {
    throw new Error('You have uncommitted changes. Commit or stash them, or let the rebase stash them for you.')
  }
  // Replaying commits writes new ones: without an identity Git would stop half-way.
  if (p.replay > 0) {
    const { effective } = await identityInfo(repo)
    if (!effective.name || !effective.email) throw new Error('Author identity unknown: set your name and email first.')
  }

  const ontoRef = await resolveOnto(repo, onto)
  // If re-applying the autostash conflicts, Git keeps it as a new stash entry: compare before/after.
  const stashTip = async () => (await git(['rev-parse', '--verify', '-q', 'refs/stash'], repo, { okExitCodes: [0, 1] })).trim()
  const stashBefore = autostash ? await stashTip() : ''
  const leftInStash = async () => autostash && (await stashTip()) !== stashBefore
  const args = ['rebase', ...(autostash ? ['--autostash'] : ['--no-autostash']), ontoRef]
  try {
    await git(args, repo, { env: { GIT_EDITOR: ':', GIT_SEQUENCE_EDITOR: ':' } })
    return { outcome: p.replay === 0 ? 'fast-forward' : 'rebased', previous: p.head, autostashConflict: await leftInStash() }
  } catch (e) {
    if ((await currentOperation(repo))?.kind === 'rebase') return { outcome: 'conflicts', previous: p.head, autostashConflict: false }
    // The rebase itself can succeed while re-applying the autostash fails.
    const text = e instanceof GitError ? e.stdout + e.stderr : String(e)
    if ((await leftInStash()) || /autostash resulted in conflicts/i.test(text)) {
      return { outcome: p.replay === 0 ? 'fast-forward' : 'rebased', previous: p.head, autostashConflict: true }
    }
    throw e
  }
}

/** Skip the commit the rebase stopped at (its changes are dropped). */
export async function skip(repo: string): Promise<void> {
  if ((await currentOperation(repo))?.kind !== 'rebase') throw new Error('No rebase is in progress')
  try {
    await git(['rebase', '--skip'], repo, { env: { GIT_EDITOR: ':' } })
  } catch (e) {
    // Stopping again at the next conflicting commit is not an error.
    if ((await currentOperation(repo))?.kind !== 'rebase') throw e
  }
}
