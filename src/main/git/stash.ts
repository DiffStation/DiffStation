// Stash: save, list, show, apply, pop, drop.
// Stash entries are addressed by index *and* commit id: indices shift when entries are added
// or dropped (also from a terminal), so every action checks that stash@{index} is still the
// entry the user picked before touching it.
import type { StashApplyResult, StashEntry, StashRef, StashSaveOptions } from '../../shared/api'
import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { status } from './commands'
import { git } from './exec'

const MAX_DIFF_CHARS = 2_000_000

/**
 * Git runs `clean ... :/` inside `stash push --include-untracked`; with GIT_LITERAL_PATHSPECS=1
 * that pathspec matches nothing, so untracked files were stashed but left on disk. No stash
 * command here takes a path from the user, so pathspec magic is safe to allow.
 */
const STASH_ENV = { env: { GIT_LITERAL_PATHSPECS: '0' } }
const SEP = '\x1f'
const REC = '\x1e'

export async function list(repo: string): Promise<StashEntry[]> {
  // `git stash list` takes `git log -g` options; prints nothing when there is no stash.
  const out = await git(['stash', 'list', `--format=%H${SEP}%P${SEP}%ct${SEP}%gs${REC}`], repo)
  return out
    .split(REC)
    .map((r) => r.replace(/^\n/, ''))
    .filter(Boolean)
    .map((record, index) => {
      const [sha, parents, time, subject] = record.split(SEP)
      // "WIP on main: 1a2b3c4 Last commit"  or  "On main: my message"
      const m = /^(WIP on|On) (.+?): (.*)$/s.exec(subject ?? '')
      const wip = m?.[1] === 'WIP on'
      return {
        index,
        sha,
        branch: m ? m[2] : null,
        message: m ? (wip ? '' : m[3]) : (subject ?? ''),
        baseSubject: m && wip ? m[3].replace(/^[0-9a-f]+ /, '') : null,
        timestamp: Number(time) * 1000,
        // A third parent holds the untracked files.
        hasUntracked: parents.trim().split(' ').length >= 3
      }
    })
}

function assertRef(ref: unknown): asserts ref is StashRef {
  const r = ref as StashRef
  if (!r || !Number.isInteger(r.index) || r.index < 0 || typeof r.sha !== 'string' || !/^[0-9a-f]{40,64}$/.test(r.sha)) {
    throw new Error('Invalid stash entry')
  }
}

/** Resolve the ref to `stash@{n}`, making sure it still names the same entry. */
async function verified(repo: string, ref: StashRef): Promise<string> {
  assertRef(ref)
  const name = `stash@{${ref.index}}`
  const sha = (await git(['rev-parse', '--verify', '-q', name], repo, { okExitCodes: [0, 1] })).trim()
  if (sha !== ref.sha) throw new Error('The stash list changed. It has been refreshed: pick the entry again.')
  return name
}

export async function save(repo: string, opts: StashSaveOptions): Promise<void> {
  const message = typeof opts?.message === 'string' ? opts.message.trim() : ''
  if (/[\r\n]/.test(message)) throw new Error('The stash message must be a single line')
  const { operation, files } = await status(repo)
  if (operation) throw new Error(`Finish or abort the ${operation.kind} in progress before stashing.`)
  if (files.some((f) => f.conflicted)) throw new Error('Resolve the conflicted files before stashing.')

  const args = ['stash', 'push']
  if (opts.stagedOnly) {
    if (!files.some((f) => f.index !== null)) throw new Error('There are no staged changes to stash.')
    args.push('--staged')
  } else {
    const relevant = opts.includeUntracked ? files : files.filter((f) => f.index !== null || f.worktree !== '?')
    if (relevant.length === 0) {
      throw new Error(
        files.length ? 'Only untracked files changed: tick "Include untracked files" to stash them.' : 'There are no changes to stash.'
      )
    }
    if (opts.includeUntracked) args.push('--include-untracked')
  }
  if (message) args.push('-m', message)
  await git(args, repo, STASH_ENV)
}

export async function show(repo: string, ref: StashRef): Promise<string> {
  const name = await verified(repo, ref)
  const out = await git(
    [
      'stash', 'show', '--patch', '--include-untracked', '--no-ext-diff', '--no-color',
      '--src-prefix=a/', '--dst-prefix=b/', name
    ],
    repo,
    STASH_ENV
  )
  return out.length > MAX_DIFF_CHARS ? out.slice(0, MAX_DIFF_CHARS) + '\n\\ Diff truncated' : out
}

/** Apply (or pop) an entry. Conflicts are a result, not an error; on conflicts a pop keeps the entry. */
export async function apply(repo: string, ref: StashRef, pop: boolean): Promise<StashApplyResult> {
  const name = await verified(repo, ref)
  const before = await status(repo)
  if (before.operation) throw new Error(`Finish or abort the ${before.operation.kind} in progress first.`)
  if (before.files.some((f) => f.conflicted)) throw new Error('Resolve the conflicted files first.')
  await assertNoOverlap(repo, ref.sha, before.files)
  try {
    await git(['stash', pop ? 'pop' : 'apply', name], repo, STASH_ENV)
    return 'applied'
  } catch (e) {
    // Git exits with an error when the changes were applied with conflicts (and then never drops).
    if ((await status(repo)).files.some((f) => f.conflicted)) return 'conflicts'
    throw e
  }
}

const exists = (path: string) => {
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}

const nulList = (out: string) => out.split('\0').filter(Boolean)

/**
 * Git refuses to apply a stash over local changes to the same files, but only after it has
 * already restored the stash's untracked files: the working copy is left half-applied.
 * Check the same rule first, so a refused apply changes nothing.
 */
async function assertNoOverlap(repo: string, sha: string, files: { path: string; oldPath?: string }[]) {
  const local = new Set(files.flatMap((f) => (f.oldPath ? [f.path, f.oldPath] : [f.path])))
  const tracked = nulList(await git(['diff', '--name-only', '--no-renames', '-z', `${sha}^1`, sha], repo))
  const hasUntracked = (await git(['rev-parse', '--verify', '-q', `${sha}^3`], repo, { okExitCodes: [0, 1] })).trim()
  const untracked = hasUntracked ? nulList(await git(['ls-tree', '-r', '-z', '--name-only', `${sha}^3`], repo)) : []

  const changed = tracked.filter((p) => local.has(p))
  const inTheWay = untracked.filter((p) => exists(join(repo, p)))
  if (changed.length === 0 && inTheWay.length === 0) return

  const list = (paths: string[]) => paths.slice(0, 10).map((p) => `    ${p}`).join('\n') + (paths.length > 10 ? `\n    …and ${paths.length - 10} more` : '')
  const parts: string[] = []
  if (changed.length) parts.push(`These files have local changes that the stash also changes:\n${list(changed)}`)
  if (inTheWay.length) parts.push(`These files from the stash already exist in the working copy:\n${list(inTheWay)}`)
  throw new Error(
    `${parts.join('\n\n')}\n\nCommit, stash or discard those changes first, then apply this stash again. Nothing was changed.`
  )
}

export async function drop(repo: string, ref: StashRef): Promise<void> {
  await git(['stash', 'drop', await verified(repo, ref)], repo, STASH_ENV)
}
