// GitHub (github.com and GitHub Enterprise Server) as a HostProvider, over the client in github/client.ts.
import type { CheckState, GitHubOwner, Issue, IssueComment, IssueDetail, IssueState, PullRequestCheck } from '../../shared/api'
import type { GitHubClient } from '../github/client'
import { listGitHubRepos } from '../github/repos'
import type { CreatedRepo, HostProvider, PullCore, PullFull, RepoRef } from './provider'

interface ApiPull {
  number: number
  title: string
  state: 'open' | 'closed'
  draft?: boolean
  merged_at: string | null
  user: { login: string; avatar_url: string } | null
  head: { ref: string; sha: string; repo: { full_name: string } | null }
  base: { ref: string; repo: { full_name: string } }
  html_url: string
  created_at: string
  updated_at: string
  body?: string | null
  mergeable?: boolean | null
  commits?: number
  additions?: number
  deletions?: number
  changed_files?: number
}

interface ApiCheckRun {
  name: string
  status: 'queued' | 'in_progress' | 'completed' | 'waiting' | 'requested' | 'pending'
  conclusion: string | null
  html_url: string | null
  details_url?: string | null
  output?: { title: string | null } | null
}

interface ApiStatus {
  context: string
  state: 'success' | 'failure' | 'error' | 'pending'
  description: string | null
  target_url: string | null
}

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

interface ApiRepo {
  full_name: string
  html_url: string
  clone_url: string
  permissions?: { push?: boolean }
}

const created = (r: ApiRepo): CreatedRepo => ({ fullName: r.full_name, url: r.html_url, cloneUrl: r.clone_url })

const FAILED = new Set(['failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure'])
const COMMENTS_PER_PAGE = 100

const repoPath = (r: RepoRef) => `/repos/${encodeURIComponent(r.owner)}/${encodeURIComponent(r.name)}`

function toPull(p: ApiPull): PullCore {
  return {
    number: p.number,
    title: p.title,
    state: p.merged_at ? 'merged' : p.state,
    draft: !!p.draft,
    author: p.user?.login ?? 'ghost',
    authorAvatar: p.user?.avatar_url ?? '',
    headRef: p.head.ref,
    headRepo: p.head.repo?.full_name ?? null,
    headSha: p.head.sha,
    baseRef: p.base.ref,
    url: p.html_url,
    createdAt: Date.parse(p.created_at),
    updatedAt: Date.parse(p.updated_at)
  }
}

function fromCheckRun(c: ApiCheckRun): PullRequestCheck {
  if (c.status !== 'completed') {
    return { name: c.name, state: 'pending', description: c.status === 'in_progress' ? 'In progress' : 'Queued', url: c.html_url ?? c.details_url ?? null }
  }
  const conclusion = c.conclusion ?? 'neutral'
  const state: CheckState = conclusion === 'success' ? 'success' : FAILED.has(conclusion) ? 'failure' : conclusion === 'skipped' ? 'skipped' : 'neutral'
  const word = conclusion.replace(/_/g, ' ')
  return {
    name: c.name,
    state,
    description: c.output?.title || word.charAt(0).toUpperCase() + word.slice(1),
    url: c.html_url ?? c.details_url ?? null
  }
}

function fromStatus(s: ApiStatus): PullRequestCheck {
  const state: CheckState = s.state === 'success' ? 'success' : s.state === 'pending' ? 'pending' : 'failure'
  return { name: s.context, state, description: s.description || s.state, url: s.target_url }
}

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

/** GitHub answers 410 "Issues are disabled for this repo". */
const isDisabled = (e: unknown) => /issues are disabled/i.test(e instanceof Error ? e.message : String(e))
const isNotFound = (e: unknown) => /could not find|not found/i.test(e instanceof Error ? e.message : String(e))

export function githubProvider(client: GitHubClient): HostProvider {
  return {
    kind: 'github',
    host: client.host,
    login: client.login,

    async listPulls(repo, state) {
      const s = state === 'closed' ? 'closed' : 'open'
      const pulls = await client.getAll<ApiPull>(`${repoPath(repo)}/pulls?state=${s}&sort=updated&direction=desc&per_page=100`, 1)
      return pulls.map(toPull)
    },

    async getPull(repo, number): Promise<PullFull> {
      const base = repoPath(repo)
      const p = await client.get<ApiPull>(`${base}/pulls/${number}`)
      // Checks need extra permissions on some repositories: show what can be read.
      const [runs, statuses] = await Promise.allSettled([
        client.get<{ check_runs: ApiCheckRun[] }>(`${base}/commits/${p.head.sha}/check-runs?per_page=100`),
        client.get<{ statuses: ApiStatus[] }>(`${base}/commits/${p.head.sha}/status?per_page=100`)
      ])
      return {
        ...toPull(p),
        body: p.body ?? '',
        mergeable: p.mergeable ?? null,
        commits: p.commits ?? 0,
        additions: p.additions ?? 0,
        deletions: p.deletions ?? 0,
        changedFiles: p.changed_files ?? 0,
        checks: [
          ...(runs.status === 'fulfilled' ? runs.value.check_runs.map(fromCheckRun) : []),
          ...(statuses.status === 'fulfilled' ? statuses.value.statuses.map(fromStatus) : [])
        ]
      }
    },

    // GitHub keeps every pull request's commits at refs/pull/<n>/head.
    pullSource: (_repo, pr) => ({ ref: `refs/pull/${pr.number}/head` }),

    async defaultBranch(repo) {
      return (await client.get<{ default_branch: string }>(repoPath(repo))).default_branch
    },

    async branches(repo) {
      return (await client.getAll<{ name: string }>(`${repoPath(repo)}/branches?per_page=100`, 3)).map((b) => b.name)
    },

    async findOpenPull(repo, headRepo, headRef) {
      const head = `${headRepo.owner}:${headRef}`
      const found = await client.get<ApiPull[]>(`${repoPath(repo)}/pulls?state=open&head=${encodeURIComponent(head)}&per_page=1`)
      return found[0] ? toPull(found[0]) : null
    },

    async createPull(repo, pr) {
      const p = await client.post<ApiPull>(`${repoPath(repo)}/pulls`, {
        title: pr.title,
        body: pr.body,
        head: `${pr.headRepo.owner}:${pr.headRef}`,
        base: pr.base,
        draft: pr.draft
      })
      return toPull(p)
    },

    async listIssues(repo, state) {
      const s = state === 'closed' ? 'closed' : 'open'
      try {
        // The endpoint includes pull requests.
        const items = await client.getAll<ApiIssue>(`${repoPath(repo)}/issues?state=${s}&sort=updated&direction=desc&per_page=100`, 1)
        return items.filter((i) => !i.pull_request).map(toIssue)
      } catch (e) {
        if (isDisabled(e)) return 'disabled'
        throw e
      }
    },

    async getIssue(repo, number): Promise<IssueDetail | null> {
      const base = repoPath(repo)
      let i: ApiIssue
      try {
        i = await client.get<ApiIssue>(`${base}/issues/${number}`)
      } catch (e) {
        if (isNotFound(e)) return null
        throw e
      }
      // The newest comments: the last page (GitHub lists comments oldest first).
      let commentList: IssueComment[] = []
      if (i.comments > 0) {
        const page = Math.max(1, Math.ceil(i.comments / COMMENTS_PER_PAGE))
        const get = (p: number) => client.get<ApiComment[]>(`${base}/issues/${number}/comments?per_page=${COMMENTS_PER_PAGE}&page=${p}`)
        // A short last page: the one before it fills the list up to COMMENTS_PER_PAGE.
        const [before, last] = await Promise.all([
          page > 1 && i.comments % COMMENTS_PER_PAGE !== 0 ? get(page - 1) : Promise.resolve([]),
          get(page)
        ])
        commentList = [...before, ...last].slice(-COMMENTS_PER_PAGE).map(toComment)
      }
      return { ...toIssue(i), body: i.body ?? '', closedAt: i.closed_at ? Date.parse(i.closed_at) : null, commentList }
    },

    listRepos: () => listGitHubRepos(client),

    async owners() {
      const user = await client.get<{ login: string; avatar_url: string }>('/user')
      let orgs: { login: string; avatar_url: string }[] = []
      try {
        orgs = await client.getAll<{ login: string; avatar_url: string }>('/user/orgs?per_page=100', 5)
      } catch {
        // Organizations are optional (and need the read:org scope).
      }
      return [
        { login: user.login, kind: 'user' as const, avatarUrl: user.avatar_url },
        ...orgs
          .map((o): GitHubOwner => ({ login: o.login, kind: 'org', avatarUrl: o.avatar_url }))
          .sort((a, b) => a.login.localeCompare(b.login))
      ]
    },

    async createRepo(owner, repo) {
      const body = { name: repo.name, description: repo.description, private: repo.private, auto_init: false }
      return created(
        await client.post<ApiRepo>(owner.kind === 'user' ? '/user/repos' : `/orgs/${encodeURIComponent(owner.login)}/repos`, body)
      )
    },

    async canPush(repo) {
      return (await client.get<ApiRepo>(repoPath(repo))).permissions?.push ?? null
    },

    async forkRepo(repo, owner) {
      return created(await client.post<ApiRepo>(`${repoPath(repo)}/forks`, owner ? { organization: owner.login } : {}))
    }
  }
}
