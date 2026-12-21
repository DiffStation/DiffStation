// Compare two branches, tags or commits: the commits only on each side, the changed files and their diff.
import type { CompareFile, CompareMode, CompareResult, CompareSide, RefCommits, RefNames } from '../../shared/api'
import { MAX_DIFF_CHARS } from './commands'
import { git } from './exec'
import { LOG_FORMAT, parseLog } from './parse'

/** At most this many commits per side are listed (the counts are exact). */
export const MAX_COMMITS = 300
/** The most commits refCommits lists at once. */
export const REF_COMMITS_MAX = 5000

/**
 * A branch, remote branch, tag or commit id as typed or picked. Options and revision syntax that could
 * mean something else (ranges, :path, @{...}) are refused; ^ and ~ suffixes (main~2) are fine.
 */
async function resolve(repo: string, ref: unknown): Promise<CompareSide> {
  if (typeof ref !== 'string' || !ref.trim()) throw new Error('Choose what to compare')
  const r = ref.trim()
  if (r.startsWith('-') || /[\s\0:?*[\\]|\.\.|@\{/.test(r) || r.length > 250) throw new Error(`Not a branch, tag or commit: ${r}`)
  const sha = (await git(['rev-parse', '--verify', '-q', `${r}^{commit}`], repo, { okExitCodes: [0, 1] })).trim()
  if (!sha) throw new Error(`${r} was not found. Fetch first if it is a branch on a remote.`)
  return { ref: r, sha }
}

const MODES: readonly CompareMode[] = ['since-split', 'direct']
const checkMode = (mode: unknown): CompareMode => (MODES.includes(mode as CompareMode) ? (mode as CompareMode) : 'since-split')

/** The two trees a mode diffs: from the merge base (since-split) or from base itself (direct). */
async function diffFrom(repo: string, base: CompareSide, head: CompareSide, mode: CompareMode): Promise<{ from: string; mergeBase: string | null }> {
  const mergeBase = (await git(['merge-base', base.sha, head.sha], repo, { okExitCodes: [0, 1] })).trim() || null
  // Unrelated histories have no split point: the direct difference is the only one there is.
  return { from: mode === 'since-split' && mergeBase ? mergeBase : base.sha, mergeBase }
}

export async function refNames(repo: string): Promise<RefNames> {
  const out = await git(['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes', 'refs/tags'], repo)
  const names: RefNames = { local: [], remote: [], tags: [] }
  for (const ref of out.split('\n').filter(Boolean)) {
    if (ref.startsWith('refs/heads/')) names.local.push(ref.slice(11))
    else if (ref.startsWith('refs/tags/')) names.tags.push(ref.slice(10))
    else if (ref.startsWith('refs/remotes/') && !ref.endsWith('/HEAD')) names.remote.push(ref.slice(13))
  }
  return names
}

/** The newest commits of a branch, tag or commit (to pick one to compare), newest first. */
export async function refCommits(repo: string, ref: string, limit: number): Promise<RefCommits> {
  const side = await resolve(repo, ref)
  const n = Math.max(1, Math.min(REF_COMMITS_MAX, Math.floor(Number(limit)) || 1))
  const commits = parseLog(await git(['log', '--date-order', `--max-count=${n + 1}`, `--format=${LOG_FORMAT}`, side.sha], repo))
  return { ref: side.ref, commits: commits.slice(0, n), more: commits.length > n }
}

async function commitsOnlyIn(repo: string, tip: string, not: string): Promise<{ commits: ReturnType<typeof parseLog>; count: number }> {
  const count = Number((await git(['rev-list', '--count', tip, `^${not}`], repo)).trim()) || 0
  if (!count) return { commits: [], count }
  const out = await git(['log', '--date-order', `--max-count=${MAX_COMMITS}`, `--format=${LOG_FORMAT}`, tip, `^${not}`], repo)
  return { commits: parseLog(out), count }
}

/** Parse `git diff -z --name-status` and `-z --numstat` (both with rename detection) into one list. */
function parseFiles(nameStatus: string, numstat: string): CompareFile[] {
  const files: CompareFile[] = []
  const f = nameStatus.split('\0')
  for (let i = 0; i < f.length - 1; ) {
    const code = f[i++]
    const status = code[0] as CompareFile['status']
    if (status === 'R' || status === 'C') {
      files.push({ status, oldPath: f[i], path: f[i + 1], additions: null, deletions: null })
      i += 2
    } else {
      files.push({ status, path: f[i++], additions: null, deletions: null })
    }
  }
  // numstat -z: "added\tdeleted\tpath\0", or for renames "added\tdeleted\t\0old\0new\0". "-" = binary.
  const n = numstat.split('\0')
  const counts = new Map<string, [number | null, number | null]>()
  for (let i = 0; i < n.length - 1; ) {
    const [a, d, path] = n[i++].split('\t')
    const key = path === '' ? (i++, n[i++]) : path
    counts.set(key, [a === '-' ? null : Number(a), d === '-' ? null : Number(d)])
  }
  for (const file of files) {
    const c = counts.get(file.path)
    if (c) [file.additions, file.deletions] = c
  }
  return files
}

export async function compare(repo: string, baseRef: string, headRef: string, modeIn: CompareMode): Promise<CompareResult> {
  const mode = checkMode(modeIn)
  const [base, head] = await Promise.all([resolve(repo, baseRef), resolve(repo, headRef)])
  const { from, mergeBase } = await diffFrom(repo, base, head, mode)
  const [ahead, behind, nameStatus, numstat] = await Promise.all([
    commitsOnlyIn(repo, head.sha, base.sha),
    commitsOnlyIn(repo, base.sha, head.sha),
    git(['diff', '-z', '-M', '--name-status', from, head.sha], repo),
    git(['diff', '-z', '-M', '--numstat', from, head.sha], repo)
  ])
  return {
    base,
    head,
    mergeBase,
    ahead: ahead.commits,
    aheadCount: ahead.count,
    behind: behind.commits,
    behindCount: behind.count,
    files: parseFiles(nameStatus, numstat),
    mode
  }
}

export async function compareDiff(
  repo: string,
  baseRef: string,
  headRef: string,
  modeIn: CompareMode,
  path: string | null,
  oldPath?: string | null
): Promise<string> {
  const mode = checkMode(modeIn)
  const [base, head] = await Promise.all([resolve(repo, baseRef), resolve(repo, headRef)])
  const { from } = await diffFrom(repo, base, head, mode)
  if (path !== null && (typeof path !== 'string' || !path)) throw new Error('Invalid path')
  // A rename needs both paths in the pathspec, or Git shows an added and a deleted file.
  const paths = path === null ? [] : [path, ...(typeof oldPath === 'string' && oldPath && oldPath !== path ? [oldPath] : [])]
  const out = await git(['diff', '--no-ext-diff', '--no-color', '-M', from, head.sha, '--', ...paths], repo)
  return out.length > MAX_DIFF_CHARS ? out.slice(0, MAX_DIFF_CHARS) + '\n\\ Diff truncated' : out
}
