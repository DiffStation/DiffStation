// Commits for a changelog: those in `to` but not in `from` (a branch, tag or commit id each),
// with their whole messages, and the tag a changelog usually starts from.
import type { ChangelogCommit, ChangelogRange } from '../../shared/api'
import { git } from './exec'

/** The most commits one changelog lists. */
export const CHANGELOG_MAX = 5000

function checkRef(ref: unknown): string {
  // A name or id, never an option.
  if (typeof ref !== 'string' || !ref.trim() || ref.trim().startsWith('-') || /[\0\n]/.test(ref)) throw new Error('Choose a branch, tag or commit')
  return ref.trim()
}

/** The commit a branch, tag or id names; a clear error when it names none. */
async function resolve(repo: string, ref: string): Promise<string> {
  const out = await git(['rev-parse', '--verify', '-q', '--end-of-options', `${ref}^{commit}`], repo, { okExitCodes: [0, 1] })
  // Exactly one commit: a range such as main..dev resolves to two lines.
  if (!/^[0-9a-f]{40,64}$/.test(out.trim())) throw new Error(`“${ref}” is not a branch, tag or commit here`)
  return out.trim()
}

/** The newest tag before `to` (so for a tagged release, the one before it); null without tags. */
export async function changelogStart(repo: string, to: string): Promise<string | null> {
  const end = await resolve(repo, checkRef(to))
  const out = await git(['describe', '--tags', '--abbrev=0', `${end}^`], repo, { okExitCodes: [0, 128] })
  return out.trim() || null
}

/** Commits in `to` and not in `from` (all of `to`'s history when `from` is null), newest first. */
export async function changelog(repo: string, from: string | null, to: string, merges: boolean): Promise<ChangelogRange> {
  const toSha = await resolve(repo, checkRef(to))
  const fromSha = from === null || from === '' ? null : await resolve(repo, checkRef(from))
  const out = await git(
    [
      'log',
      ...(merges ? [] : ['--no-merges']),
      `--max-count=${CHANGELOG_MAX + 1}`,
      '--format=%H%x1f%an%x1f%ae%x1f%at%x1f%s%x1f%b%x1e',
      toSha,
      ...(fromSha ? [`^${fromSha}`] : []),
      '--'
    ],
    repo
  )
  const commits: ChangelogCommit[] = []
  for (const record of out.split('\x1e')) {
    const r = record.replace(/^\n/, '')
    if (!r) continue
    const [sha, author, email, at, subject, body] = r.split('\x1f')
    commits.push({ sha, author, email, timestamp: Number(at) * 1000, subject, body: (body ?? '').trim() })
  }
  const truncated = commits.length > CHANGELOG_MAX
  return { fromSha, toSha, commits: commits.slice(0, CHANGELOG_MAX), truncated }
}
