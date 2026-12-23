// History in parts: commits a page at a time from a fixed set of branch tips, what changed when
// branches move, and a commit's files without their diffs (each file's diff when it is asked for).
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import type { ChangedFile, Commit, CommitSummary, LogChanges, LogState } from '../../shared/api'
import { LOG_MAX } from '../../shared/api'
import { isCommitId, MAX_DIFF_CHARS } from './commands'
import { git } from './exec'
import { LOG_FORMAT, parseLog } from './parse'

/** The commits History shows start from these: every branch, tag and HEAD (not the stash). */
export async function logState(repo: string): Promise<LogState> {
  const [refs, head, symbolic] = await Promise.all([
    git(['for-each-ref', '--format=%(objectname) %(objecttype) %(*objectname) %(*objecttype) %(refname)'], repo),
    git(['rev-parse', '-q', '--verify', 'HEAD'], repo, { okExitCodes: [0, 1] }),
    git(['symbolic-ref', '-q', 'HEAD'], repo, { okExitCodes: [0, 1] })
  ])
  const tips = new Set<string>()
  for (const line of refs.split('\n')) {
    // "<id> commit  <name>" or, for an annotated tag, "<tag id> tag <commit id> commit <name>".
    const m = /^(\S+) (\S+) (\S*) (\S*) (.*)$/.exec(line)
    if (!m || m[5] === 'refs/stash') continue
    // Tags of trees or blobs have no history to show.
    if (m[2] === 'commit') tips.add(m[1])
    else if (m[2] === 'tag' && m[4] === 'commit') tips.add(m[3])
  }
  if (head.trim()) tips.add(head.trim())
  const signature = createHash('sha1').update(refs).update('\0').update(head).update('\0').update(symbolic).digest('hex')
  return { signature, tips: [...tips] }
}

function checkTips(tips: unknown): string[] {
  if (!Array.isArray(tips) || !tips.every(isCommitId)) throw new Error('Invalid commit ids')
  return tips
}

/**
 * `count` commits from `tips`, newest first, after skipping `skip`. With the same tips the order
 * never changes, so pages taken one after another join up even when branches have moved since.
 */
export async function logRange(repo: string, tips: string[], skip: number, count: number): Promise<Commit[]> {
  checkTips(tips)
  const s = Math.max(0, Math.floor(Number(skip)) || 0)
  const n = Math.max(1, Math.min(Math.floor(Number(count)) || 1, LOG_MAX))
  if (tips.length === 0) return []
  const out = await git(['log', '--date-order', `--skip=${s}`, `--max-count=${n}`, `--format=${LOG_FORMAT}`, '--stdin'], repo, {
    stdin: tips.join('\n') + '\n'
  })
  return parseLog(out)
}

/**
 * What moved from `before` to `after` (two sets of tips): the commits only `after` reaches, newest
 * first, the ids of those only `before` reached, and the branch and tag labels now on `labelled`
 * (the commits shown with labels) and on the new tips. Null when either list is over `max` (then
 * loading again is simpler), or when an old tip no longer exists.
 */
export async function logChanges(repo: string, before: string[], after: string[], labelled: string[], max: number): Promise<LogChanges | null> {
  checkTips(before)
  checkTips(after)
  checkTips(labelled)
  const m = Math.max(1, Math.min(Math.floor(Number(max)) || 1, 20_000))
  const not = (tips: string[]) => tips.map((t) => `^${t}`)
  const lines = (list: string[]) => list.join('\n') + '\n'
  try {
    const [added, removed, refs] = await Promise.all([
      after.length === 0
        ? Promise.resolve<Commit[]>([])
        : git(['log', '--date-order', `--max-count=${m + 1}`, `--format=${LOG_FORMAT}`, '--stdin'], repo, { stdin: lines([...after, ...not(before)]) }).then(parseLog),
      before.length === 0
        ? Promise.resolve<string[]>([])
        : git(['rev-list', `--max-count=${m + 1}`, '--stdin'], repo, { stdin: lines([...before, ...not(after)]) }).then((out) => out.split('\n').filter(Boolean)),
      labelled.length + after.length === 0
        ? Promise.resolve<[string, string[]][]>([])
        : git(['log', '--no-walk=unsorted', '--format=%H%x1f%D%x1e', '--stdin'], repo, { stdin: lines([...new Set([...labelled, ...after])]) }).then((out) =>
            out
              .split('\x1e')
              .map((r) => r.replace(/^\n/, ''))
              .filter(Boolean)
              .map((r): [string, string[]] => {
                const [sha, d] = r.split('\x1f')
                return [sha, d ? d.split(', ') : []]
              })
          )
    ])
    if (added.length > m || removed.length > m) return null
    return { added, removed, refs }
  } catch {
    // An old tip that is gone (garbage collected) or anything unexpected: load again instead.
    return null
  }
}

/** Parse `--name-status -z` and `--numstat -z` of the same diff into one entry per file. */
export function parseChangedFiles(nameStatus: string, numstat: string): ChangedFile[] {
  const files: ChangedFile[] = []
  const ns = nameStatus.split('\0')
  for (let i = 0; i < ns.length; ) {
    const code = ns[i++]
    if (!code) continue
    const letter = code[0]
    if (letter === 'R' || letter === 'C') {
      const oldPath = ns[i++]
      const path = ns[i++]
      files.push({ path, oldPath: letter === 'R' ? oldPath : undefined, change: letter === 'R' ? 'R' : 'A', added: 0, removed: 0, binary: false })
    } else {
      const path = ns[i++]
      files.push({ path, change: letter === 'A' ? 'A' : letter === 'D' ? 'D' : 'M', added: 0, removed: 0, binary: false })
    }
  }
  // numstat lists the same files in the same order: "added\tremoved\tpath" or, for a rename or
  // copy, "added\tremoved\t" followed by the old and the new path as fields of their own.
  const st = numstat.split('\0')
  let f = 0
  for (let i = 0; i < st.length && f < files.length; ) {
    const head = st[i++]
    if (!head) continue
    const [a, r, path] = head.split('\t')
    if (path === '') i += 2
    const file = files[f++]
    if (a === '-' && r === '-') file.binary = true
    else {
      file.added = Number(a) || 0
      file.removed = Number(r) || 0
    }
  }
  return files
}

/** A commit's header and message (`git show --format=fuller`, no diff) and the files it changed. */
export async function commitSummary(repo: string, sha: string): Promise<CommitSummary> {
  if (!isCommitId(sha)) throw new Error('Invalid commit id')
  const diff = ['show', '--no-ext-diff', '--no-color', '--diff-merges=first-parent', '--format=', '-z']
  const [show, nameStatus, numstat] = await Promise.all([
    git(['show', '--no-color', '--no-patch', '--format=fuller', sha], repo),
    git([...diff, '--name-status', sha], repo),
    git([...diff, '--numstat', sha], repo)
  ])
  return { sha, show, files: parseChangedFiles(nameStatus, numstat) }
}

/** One file's part of a commit's diff (a rename needs its old path too). */
export async function commitFileDiff(repo: string, sha: string, path: string, oldPath: string | null): Promise<string> {
  if (!isCommitId(sha)) throw new Error('Invalid commit id')
  const paths = [path, oldPath].filter((p): p is string => typeof p === 'string' && p !== '')
  if (paths.length === 0) throw new Error('No path given')
  const out = await git(
    ['show', '--no-ext-diff', '--no-color', '--format=', '--patch', '--diff-merges=first-parent', sha, '--', ...paths],
    repo
  )
  return out.length > MAX_DIFF_CHARS ? out.slice(0, MAX_DIFF_CHARS) + '\n\\ Diff truncated: file too large to display' : out
}

/**
 * Whether Git has a commit-graph for this repository: without one, listing History in date order
 * reads every commit first (about 10 s for the Linux kernel's 1.5 million) however few are shown.
 * True also when the user turned commit-graphs off (`core.commitGraph=false`): nothing to write then.
 */
export async function hasCommitGraph(repo: string): Promise<boolean> {
  const [enabled, objects] = await Promise.all([
    git(['config', '--type=bool', 'core.commitGraph'], repo, { okExitCodes: [0, 1] }),
    git(['rev-parse', '--git-path', 'objects'], repo)
  ])
  if (enabled.trim() === 'false') return true
  const dir = objects.trim()
  const abs = isAbsolute(dir) ? dir : join(repo, dir)
  return existsSync(join(abs, 'info', 'commit-graph')) || existsSync(join(abs, 'info', 'commit-graphs', 'commit-graph-chain'))
}

/** Write the commit-graph (what `git gc` and `git maintenance` write): History then loads quickly. */
export async function writeCommitGraph(repo: string): Promise<void> {
  await git(['commit-graph', 'write', '--reachable', '--no-progress'], repo)
}

/** A commit's whole message (subject, blank line, body), as written. */
export async function commitMessage(repo: string, sha: string): Promise<string> {
  if (!isCommitId(sha)) throw new Error('Invalid commit id')
  return (await git(['show', '-s', '--format=%B', sha], repo)).replace(/\s+$/, '')
}
