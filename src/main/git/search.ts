// Commit search across all branches: message, author, commit ID or file path.
import type { Commit, CommitSearch, CommitSearchField, CommitSearchResult } from '../../shared/api'
import { git } from './exec'
import { LOG_FORMAT, parseLog } from './parse'

/** At most this many results; enough to scan, few enough to render at once. */
export const SEARCH_LIMIT = 300

const FIELDS: readonly CommitSearchField[] = ['all', 'message', 'author', 'sha', 'file']
// Every branch, remote branch and tag, like the History graph (but not the stash).
const ALL = ['--exclude=refs/stash', '--all']

async function logMatching(repo: string, filter: string[], pathspecs: string[] = []): Promise<Commit[]> {
  const out = await git(
    ['log', ...ALL, '--date-order', `--max-count=${SEARCH_LIMIT + 1}`, `--format=${LOG_FORMAT}`, ...filter, '--', ...pathspecs],
    repo,
    // Pathspec magic (:(glob,icase)) needs literal pathspecs off for this call.
    pathspecs.length ? { env: { GIT_LITERAL_PATHSPECS: '0' } } : {}
  )
  return parseLog(out)
}

/** Commits whose ID starts with the given hex prefix. */
async function byId(repo: string, prefix: string): Promise<Commit[]> {
  if (!/^[0-9a-f]{4,64}$/i.test(prefix)) return []
  const p = prefix.toLowerCase()
  const all = await git(['rev-list', ...ALL], repo)
  const shas: string[] = []
  for (const sha of all.split('\n')) {
    if (sha.startsWith(p)) shas.push(sha)
    if (shas.length > SEARCH_LIMIT) break
  }
  if (!shas.length) return []
  return parseLog(await git(['log', '--no-walk=sorted', `--format=${LOG_FORMAT}`, '--stdin'], repo, { stdin: shas.join('\n') }))
}

/** Escape glob characters, so the text matches literally inside a :(glob) pathspec. */
const globLiteral = (text: string) => text.replace(/[*?[\]\\]/g, (c) => `\\${c}`)

export async function searchCommits(repo: string, search: CommitSearch): Promise<CommitSearchResult> {
  const text = typeof search?.text === 'string' ? search.text.trim() : ''
  const field = FIELDS.includes(search?.field) ? search.field : 'all'
  if (!text) return { commits: [], truncated: false }
  if (text.length > 500) throw new Error('The search text is too long')
  // -i: ignore case; -F: the text is not a regular expression. Both apply to --grep and --author.
  const message = () => logMatching(repo, ['-i', '-F', `--grep=${text}`])
  const author = () => logMatching(repo, ['-i', '-F', `--author=${text}`])
  const file = () => {
    // Any path containing the text: a file name, or a folder anywhere above the file.
    const t = globLiteral(text)
    return logMatching(repo, [], [`:(glob,icase)**/*${t}*`, `:(glob,icase)**/*${t}*/**`])
  }

  let lists: Commit[][]
  try {
    lists =
      field === 'message'
        ? [await message()]
        : field === 'author'
          ? [await author()]
          : field === 'sha'
            ? [await byId(repo, text)]
            : field === 'file'
              ? [await file()]
              : await Promise.all([message(), author(), byId(repo, text)])
  } catch (e) {
    // A repository without commits has nothing to search.
    if (/does not have any commits|bad default revision|unknown revision/i.test(String(e))) {
      return { commits: [], truncated: false }
    }
    throw e
  }

  const seen = new Map<string, Commit>()
  for (const list of lists) for (const c of list) seen.set(c.sha, c)
  const commits = [...seen.values()].sort((a, b) => b.timestamp - a.timestamp)
  const truncated = commits.length > SEARCH_LIMIT || lists.some((l) => l.length > SEARCH_LIMIT)
  return { commits: commits.slice(0, SEARCH_LIMIT), truncated }
}
