// Issues of the GitHub repository a local repository's remotes point to: list and details with comments.
// No Electron import (see client.ts).
import type { Issue, IssueComment, IssueDetail, IssueList, IssueState } from '../../shared/api'
import type { GitHubClient } from './client'
import { githubRemotes } from './pulls'

interface ApiUser {
  login: string
  avatar_url: string
}

interface ApiIssue {
  number: number
  title: string
  state: 'open' | 'closed'
  state_reason?: string | null
  user: ApiUser | null
  labels: (string | { name?: string; color?: string; description?: string | null })[]
  assignees?: ApiUser[] | null
  comments: number
  html_url: string
  created_at: string
  updated_at: string
  closed_at?: string | null
  body?: string | null
  pull_request?: unknown
}

interface ApiComment {
  user: ApiUser | null
  body?: string | null
  created_at: string
  html_url: string
}

const COMMENTS_PER_PAGE = 100

function stateOf(i: ApiIssue): IssueState {
  if (i.state === 'open') return 'open'
  return i.state_reason === 'not_planned' ? 'not_planned' : 'closed'
}

function toIssue(i: ApiIssue): Issue {
  return {
    number: i.number,
    title: i.title,
    state: stateOf(i),
    author: i.user?.login ?? 'ghost',
    authorAvatar: i.user?.avatar_url ?? '',
    labels: (i.labels ?? []).map((l) =>
      typeof l === 'string'
        ? { name: l, color: '888888', description: null }
        : { name: l.name ?? '', color: /^[0-9a-f]{6}$/i.test(l.color ?? '') ? l.color! : '888888', description: l.description ?? null }
    ),
    assignees: (i.assignees ?? []).map((a) => a.login),
    comments: i.comments ?? 0,
    url: i.html_url,
    createdAt: Date.parse(i.created_at),
    updatedAt: Date.parse(i.updated_at),
    isPull: i.pull_request !== undefined && i.pull_request !== null
  }
}

const toComment = (c: ApiComment): IssueComment => ({
  author: c.user?.login ?? 'ghost',
  authorAvatar: c.user?.avatar_url ?? '',
  body: c.body ?? '',
  createdAt: Date.parse(c.created_at),
  url: c.html_url
})

const repoPath = (r: { owner: string; name: string }) => `/repos/${encodeURIComponent(r.owner)}/${encodeURIComponent(r.name)}`

/** GitHub answers 410 "Issues are disabled for this repo". */
const isDisabled = (e: unknown) => /issues are disabled/i.test(e instanceof Error ? e.message : String(e))

export async function list(repo: string, client: GitHubClient, state: 'open' | 'closed'): Promise<IssueList> {
  const remotes = await githubRemotes(repo)
  if (!remotes) return { repo: null, disabled: false, issues: [] }
  const s = state === 'closed' ? 'closed' : 'open'
  try {
    // Up to 100 with the latest activity: a list to scan, not an archive. The endpoint includes pull requests.
    const items = await client.getAll<ApiIssue>(`${repoPath(remotes.base)}/issues?state=${s}&sort=updated&direction=desc&per_page=100`, 1)
    return { repo: remotes.base, disabled: false, issues: items.filter((i) => !i.pull_request).map(toIssue) }
  } catch (e) {
    if (isDisabled(e)) return { repo: remotes.base, disabled: true, issues: [] }
    throw e
  }
}

export async function detail(repo: string, client: GitHubClient, number: number): Promise<IssueDetail> {
  if (!Number.isInteger(number) || number < 1) throw new Error('Invalid issue number')
  const remotes = await githubRemotes(repo)
  if (!remotes) throw new Error('None of this repository’s remotes is on GitHub.')
  const base = repoPath(remotes.base)
  let i: ApiIssue
  try {
    i = await client.get<ApiIssue>(`${base}/issues/${number}`)
  } catch (e) {
    if (/could not find|not found/i.test(e instanceof Error ? e.message : String(e))) {
      throw new Error(`${remotes.base.owner}/${remotes.base.name} has no issue or pull request #${number}.`)
    }
    throw e
  }
  // The newest comments: the last page (GitHub lists comments oldest first).
  let commentList: IssueComment[] = []
  if (i.comments > 0) {
    const page = Math.max(1, Math.ceil(i.comments / COMMENTS_PER_PAGE))
    const get = (p: number) => client.get<ApiComment[]>(`${base}/issues/${number}/comments?per_page=${COMMENTS_PER_PAGE}&page=${p}`)
    // A short last page: the one before it fills the list up to COMMENTS_PER_PAGE.
    const [before, last] = await Promise.all([page > 1 && i.comments % COMMENTS_PER_PAGE !== 0 ? get(page - 1) : Promise.resolve([]), get(page)])
    commentList = [...before, ...last].slice(-COMMENTS_PER_PAGE).map(toComment)
  }
  return {
    ...toIssue(i),
    body: i.body ?? '',
    closedAt: i.closed_at ? Date.parse(i.closed_at) : null,
    commentList
  }
}
