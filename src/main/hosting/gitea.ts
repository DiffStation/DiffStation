// Gitea and Forgejo (Codeberg, gitea.com, self-hosted servers) as a HostProvider, over API v1.
// https://docs.gitea.com/api/1.22/ — Forgejo serves the same API.
import type { CheckState, GitHubOwner, GitHubRepo, Issue, IssueDetail, PullRequestCheck } from '../../shared/api'
import { fullName, hexColor, newest, parseTime, sameRepo, type CreatedRepo, type HostProvider, type PullCore, type RepoRef } from './provider'
import { getAllLinked, isStatus, type RestClient } from './rest'

interface ApiUser {
  id?: number
  login: string
  avatar_url?: string
}

interface ApiPull {
  number: number
  title: string
  state: 'open' | 'closed'
  draft?: boolean
  merged?: boolean
  merged_at?: string | null
  user: ApiUser | null
  head: { ref: string; sha: string; repo: { full_name: string } | null }
  base: { ref: string; repo: { full_name: string } | null }
  html_url: string
  created_at: string
  updated_at: string
  body?: string | null
  mergeable?: boolean | null
  additions?: number
  deletions?: number
  changed_files?: number
}

interface ApiStatus {
  context: string
  status?: string
  state?: string
  description?: string | null
  target_url?: string | null
}

interface ApiIssue {
  number: number
  title: string
  state: 'open' | 'closed'
  user: ApiUser | null
  labels?: { name: string; color?: string; description?: string | null }[] | null
  assignees?: ApiUser[] | null
  comments?: number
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
  id: number
  name: string
  full_name: string
  owner: { login: string }
  private: boolean
  fork: boolean
  archived?: boolean
  description?: string | null
  clone_url: string
  html_url: string
  updated_at: string
  default_branch?: string
  has_issues?: boolean
  empty?: boolean
  permissions?: { push?: boolean }
}

const createdOf = (r: ApiRepo): CreatedRepo => ({ fullName: r.full_name, url: r.html_url, cloneUrl: r.clone_url })

const repoPath = (r: RepoRef) => `/repos/${encodeURIComponent(r.owner)}/${encodeURIComponent(r.name)}`
const WIP = /^\s*(wip:|\[wip\])/i

function toPull(p: ApiPull): PullCore {
  return {
    number: p.number,
    title: p.title,
    state: p.merged || p.merged_at ? 'merged' : p.state,
    draft: p.draft ?? WIP.test(p.title),
    author: p.user?.login ?? 'ghost',
    authorAvatar: p.user?.avatar_url ?? '',
    headRef: p.head.ref,
    headRepo: p.head.repo?.full_name ?? null,
    headSha: p.head.sha,
    baseRef: p.base.ref,
    url: p.html_url,
    createdAt: parseTime(p.created_at),
    updatedAt: parseTime(p.updated_at)
  }
}

function checkOf(s: ApiStatus): PullRequestCheck {
  const v = (s.status ?? s.state ?? '').toLowerCase()
  const state: CheckState = v === 'success' ? 'success' : v === 'pending' ? 'pending' : v === 'failure' || v === 'error' ? 'failure' : 'neutral'
  return { name: s.context, state, description: s.description || v.charAt(0).toUpperCase() + v.slice(1), url: s.target_url || null }
}

function toIssue(i: ApiIssue): Issue {
  return {
    number: i.number,
    title: i.title,
    state: i.state === 'open' ? 'open' : 'closed',
    author: i.user?.login ?? 'ghost',
    authorAvatar: i.user?.avatar_url ?? '',
    labels: (i.labels ?? []).map((l) => ({ name: l.name, color: hexColor(l.color), description: l.description || null })),
    assignees: (i.assignees ?? []).map((a) => a.login),
    comments: i.comments ?? 0,
    url: i.html_url,
    createdAt: parseTime(i.created_at),
    updatedAt: parseTime(i.updated_at),
    // Gitea numbers issues and pull requests together, like GitHub.
    isPull: i.pull_request !== undefined && i.pull_request !== null
  }
}

export function giteaProvider(client: RestClient, login: string): HostProvider {
  const repoOf = (r: RepoRef) => client.get<ApiRepo>(repoPath(r))
  const pullsOf = (r: RepoRef, state: string) =>
    getAllLinked<ApiPull>(client, `${repoPath(r)}/pulls?state=${state}&sort=recentupdate&limit=50`, 2)

  return {
    kind: 'gitea',
    host: client.host,
    login,

    async listPulls(repo, state) {
      return (await pullsOf(repo, state === 'closed' ? 'closed' : 'open')).slice(0, 100).map(toPull)
    },

    async getPull(repo, number) {
      const base = repoPath(repo)
      const p = await client.get<ApiPull>(`${base}/pulls/${number}`)
      const [commits, status] = await Promise.allSettled([
        getAllLinked<unknown>(client, `${base}/pulls/${number}/commits?limit=50`, 2),
        client.get<{ statuses: ApiStatus[] | null }>(`${base}/commits/${encodeURIComponent(p.head.sha)}/status`)
      ])
      return {
        ...toPull(p),
        body: p.body ?? '',
        mergeable: p.mergeable ?? null,
        commits: commits.status === 'fulfilled' ? commits.value.length : null,
        additions: p.additions ?? null,
        deletions: p.deletions ?? null,
        changedFiles: p.changed_files ?? null,
        checks: status.status === 'fulfilled' ? (status.value.statuses ?? []).map(checkOf) : []
      }
    },

    // Gitea keeps every pull request's commits at refs/pull/<n>/head, like GitHub.
    pullSource: (_repo, pr) => ({ ref: `refs/pull/${pr.number}/head` }),

    async defaultBranch(repo) {
      const r = await repoOf(repo)
      if (r.empty || !r.default_branch) throw new Error(`${fullName(repo)} has no branches on ${client.host} yet: push one first.`)
      return r.default_branch
    },

    async branches(repo) {
      return (await getAllLinked<{ name: string }>(client, `${repoPath(repo)}/branches?limit=50`, 4)).map((b) => b.name)
    },

    async findOpenPull(repo, headRepo, headRef) {
      const open = await pullsOf(repo, 'open')
      const p = open.find((x) => x.head.ref === headRef && sameRepo(x.head.repo?.full_name, fullName(headRepo)))
      return p ? toPull(p) : null
    },

    async createPull(repo, pr) {
      const title = pr.draft && !WIP.test(pr.title) ? `WIP: ${pr.title}` : pr.title
      const head = sameRepo(fullName(pr.headRepo), fullName(repo)) ? pr.headRef : `${pr.headRepo.owner}:${pr.headRef}`
      return toPull(await client.post<ApiPull>(`${repoPath(repo)}/pulls`, { title, body: pr.body, head, base: pr.base }))
    },

    async listIssues(repo, state) {
      const r = await repoOf(repo)
      if (r.has_issues === false) return 'disabled'
      const items = await getAllLinked<ApiIssue>(client, `${repoPath(repo)}/issues?state=${state === 'closed' ? 'closed' : 'open'}&type=issues&limit=50`, 2)
      return items
        .filter((i) => !i.pull_request)
        .map(toIssue)
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 100)
    },

    async getIssue(repo, number): Promise<IssueDetail | null> {
      let i: ApiIssue
      try {
        i = await client.get<ApiIssue>(`${repoPath(repo)}/issues/${number}`)
      } catch (e) {
        if (isStatus(e, 404)) return null
        throw e
      }
      const comments = (i.comments ?? 0) > 0 ? await client.get<ApiComment[]>(`${repoPath(repo)}/issues/${number}/comments`).catch(() => []) : []
      return {
        ...toIssue(i),
        body: i.body ?? '',
        closedAt: i.closed_at ? parseTime(i.closed_at) : null,
        commentList: newest(
          comments.map((c) => ({
            author: c.user?.login ?? 'ghost',
            authorAvatar: c.user?.avatar_url ?? '',
            body: c.body ?? '',
            createdAt: parseTime(c.created_at),
            url: c.html_url
          }))
        )
      }
    },

    async listRepos(): Promise<GitHubRepo[]> {
      const repos = await getAllLinked<ApiRepo>(client, '/user/repos?limit=50', 6)
      return repos.map((r) => ({
        kind: 'gitea' as const,
        host: client.host,
        id: r.id,
        name: r.name,
        fullName: r.full_name,
        owner: r.owner.login,
        private: r.private,
        fork: r.fork,
        archived: !!r.archived,
        description: r.description || null,
        cloneUrl: r.clone_url,
        htmlUrl: r.html_url,
        pushedAt: parseTime(r.updated_at)
      }))
    },

    async owners() {
      const user = await client.get<{ login: string; avatar_url?: string }>('/user')
      const orgs = await getAllLinked<{ username: string; avatar_url?: string }>(client, '/user/orgs?limit=50', 4).catch(() => [])
      return [
        { login: user.login, kind: 'user' as const, avatarUrl: user.avatar_url ?? '' },
        ...orgs
          .map((o): GitHubOwner => ({ login: o.username, kind: 'org', avatarUrl: o.avatar_url ?? '' }))
          .sort((a, b) => a.login.localeCompare(b.login))
      ]
    },

    async createRepo(owner, repo) {
      const body = { name: repo.name, description: repo.description, private: repo.private, auto_init: false }
      return createdOf(
        await client.post<ApiRepo>(owner.kind === 'user' ? '/user/repos' : `/orgs/${encodeURIComponent(owner.login)}/repos`, body)
      )
    },

    async canPush(repo) {
      return (await repoOf(repo)).permissions?.push ?? null
    },

    async forkRepo(repo, owner) {
      return createdOf(await client.post<ApiRepo>(`${repoPath(repo)}/forks`, owner ? { organization: owner.login } : {}))
    }
  }
}

/** The Gitea account a token belongs to. */
export async function giteaAccount(client: RestClient) {
  const u = await client.get<{ id: number; login: string; full_name?: string; email?: string; avatar_url?: string }>('/user')
  return { id: u.id, login: u.login, name: u.full_name || u.login, email: u.email || null, avatarUrl: u.avatar_url ?? '' }
}
