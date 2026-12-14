import type { Branch, BranchState, ChangeCode, Commit, FileStatus, RepoStatus } from '../../shared/api'

/** Parse `git status --porcelain=v2 --branch -z`. */
export function parseStatus(out: string): RepoStatus {
  const branch: BranchState = { head: null, oid: null, upstream: null, ahead: 0, behind: 0 }
  const files: FileStatus[] = []
  const tokens = out.split('\0')

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    if (!t) continue
    const parts = t.split(' ')

    switch (t[0]) {
      case '#': {
        const value = parts.slice(2).join(' ')
        if (parts[1] === 'branch.oid') branch.oid = value === '(initial)' ? null : value
        else if (parts[1] === 'branch.head') branch.head = value === '(detached)' ? null : value
        else if (parts[1] === 'branch.upstream') branch.upstream = value
        else if (parts[1] === 'branch.ab') {
          const m = /^\+(\d+) -(\d+)$/.exec(value)
          if (m) {
            branch.ahead = Number(m[1])
            branch.behind = Number(m[2])
          }
        }
        break
      }
      case '1': // 1 XY sub mH mI mW hH hI <path>
        files.push(entry(parts[1], parts.slice(8).join(' ')))
        break
      case '2': // 2 XY sub mH mI mW hH hI Xscore <path> NUL <origPath>
        files.push(entry(parts[1], parts.slice(9).join(' '), tokens[++i]))
        break
      case 'u': // u XY sub m1 m2 m3 mW h1 h2 h3 <path>
        files.push({
          path: parts.slice(10).join(' '),
          index: 'U',
          worktree: 'U',
          conflicted: true
        })
        break
      case '?':
        files.push({ path: t.slice(2), index: null, worktree: '?', conflicted: false })
        break
      // '!' (ignored) is never requested.
    }
  }
  return { branch, files, operation: null }
}

function entry(xy: string, path: string, oldPath?: string): FileStatus {
  const code = (c: string): ChangeCode | null => (c === '.' ? null : (c as ChangeCode))
  return { path, oldPath, index: code(xy[0]), worktree: code(xy[1]), conflicted: false }
}

export const LOG_FORMAT = ['%H', '%P', '%an', '%ae', '%at', '%s', '%D'].join('%x1f') + '%x1e'

/** Parse `git log --format=LOG_FORMAT`. */
export function parseLog(out: string): Commit[] {
  const commits: Commit[] = []
  for (const record of out.split('\x1e')) {
    const r = record.replace(/^\n/, '')
    if (!r) continue
    const [sha, parents, author, email, at, subject, refs] = r.split('\x1f')
    commits.push({
      sha,
      parents: parents ? parents.split(' ') : [],
      author,
      email,
      timestamp: Number(at) * 1000,
      subject,
      refs: refs ? refs.split(', ') : []
    })
  }
  return commits
}

export const BRANCH_FORMAT = [
  '%(refname)',
  '%(refname:short)',
  '%(objectname)',
  '%(upstream:short)',
  '%(HEAD)'
].join('%1f')

/** Parse `git for-each-ref --format=BRANCH_FORMAT refs/heads refs/remotes`. */
export function parseBranches(out: string): Branch[] {
  const branches: Branch[] = []
  for (const line of out.split('\n')) {
    if (!line) continue
    const [ref, name, oid, upstream, head] = line.split('\x1f')
    if (ref.startsWith('refs/remotes/') && ref.endsWith('/HEAD')) continue
    branches.push({
      name,
      oid,
      remote: ref.startsWith('refs/remotes/'),
      current: head === '*',
      upstream: upstream || null
    })
  }
  return branches
}
