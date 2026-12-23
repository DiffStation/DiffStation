// Bitbucket Cloud (bitbucket.org) as a HostProvider, over REST API 2.0.
// https://developer.atlassian.com/cloud/bitbucket/rest/ — Bitbucket Data Center has another API and isn't supported.
import type { CheckState, GitHubOwner, GitHubRepo, Issue, IssueDetail, IssueState, PullRequestCheck } from '../../shared/api'
import { BITBUCKET_HOST } from '../../shared/hosting'
import { fullName, newest, parseTime, sameRepo, type CreatedRepo, type HostProvider, type PullCore, type RepoRef } from './provider'
import { isStatus, type RestClient } from './rest'

interface ApiUser {
  display_name?: string
  nickname?: string
  username?: string
  links?: { avatar?: { href?: string } }
}

interface Paged<T> {
  values: T[]
  next?: string
}

interface ApiPull {
  id: number
  title: string
  state: 'OPEN' | 'MERGED' | 'DECLINED' | 'SUPERSEDED'
  draft?: boolean
  author: ApiUser | null
  source: { branch: { name: string }; commit?: { hash: string } | null; repository?: { full_name: string } | null }
  destination: { branch: { name: string }; repository?: { full_name: string } | null }
  links: { html: { href: string } }
  created_on: string
  updated_on: string
  description?: string | null
}

interface ApiStatus {
  key: string
  name?: string | null
  state: 'SUCCESSFUL' | 'FAILED' | 'INPROGRESS' | 'STOPPED'
  description?: string | null
  url?: string | null
}

interface ApiIssue {
  id: number
  title: string
  state: string
  kind?: string
  reporter: ApiUser | null
  assignee?: ApiUser | null
  links: { html: { href: string } }
  created_on: string
  updated_on: string
  content?: { raw?: string | null } | null
}

interface ApiComment {
  user: ApiUser | null
  content?: { raw?: string | null } | null
  created_on: string
  links?: { html?: { href?: string } }
}

interface ApiRepo {
  uuid: string
  name: string
  full_name: string
  workspace?: { slug: string }
  is_private: boolean
  parent?: unknown
  description?: string | null
  links: { clone?: { name: string; href: string }[]; html: { href: string } }
  updated_on: string
  mainbranch?: { name: string } | null
  has_issues?: boolean
}

function createdOf(r: ApiRepo): CreatedRepo {
  const https = r.links.clone?.find((c) => c.name === 'https')?.href ?? `https://${BITBUCKET_HOST}/${r.full_name}.git`
  // Without the user name Bitbucket puts in it: DiffStation sends the sign-in itself.
  return { fullName: r.full_name, url: r.links.html.href, cloneUrl: https.replace(/^https:\/\/[^@/]+@/, 'https://') }
}

const repoPath = (r: RepoRef) => `/repositories/${encodeURIComponent(r.owner)}/${encodeURIComponent(r.name)}`
const who = (u: ApiUser | null | undefined) => u?.nickname || u?.username || u?.display_name || 'ghost'
const avatar = (u: ApiUser | null | undefined) => u?.links?.avatar?.href ?? ''

const OPEN_ISSUE = ['new', 'open', 'on hold']
const NOT_PLANNED = ['invalid', 'duplicate', 'wontfix']
const KIND_COLOR: Record<string, string> = { bug: 'd73a4a', enhancement: 'a2eeef', proposal: 'c5def5', task: 'fbca04' }

function toPull(p: ApiPull): PullCore {
  return {
    number: p.id,
    title: p.title,
    state: p.state === 'OPEN' ? 'open' : p.state === 'MERGED' ? 'merged' : 'closed',
    draft: !!p.draft,
    author: who(p.author),
    authorAvatar: avatar(p.author),
    headRef: p.source.branch.name,
    headRepo: p.source.repository?.full_name ?? null,
    headSha: p.source.commit?.hash ?? '',
    baseRef: p.destination.branch.name,
    url: p.links.html.href,
    createdAt: parseTime(p.created_on),
    updatedAt: parseTime(p.updated_on)
  }
}

function checkOf(s: ApiStatus): PullRequestCheck {
  const state: CheckState = s.state === 'SUCCESSFUL' ? 'success' : s.state === 'FAILED' ? 'failure' : s.state === 'INPROGRESS' ? 'pending' : 'neutral'
  const word = { SUCCESSFUL: 'Successful', FAILED: 'Failed', INPROGRESS: 'In progress', STOPPED: 'Stopped' }[s.state] ?? s.state
  return { name: s.name || s.key, state, description: s.description || word, url: s.url || null }
}

function issueState(s: string): IssueState {
  if (OPEN_ISSUE.includes(s)) return 'open'
  return NOT_PLANNED.includes(s) ? 'not_planned' : 'closed'
}

function toIssue(i: ApiIssue): Issue {
  return {
    number: i.id,
    title: i.title,
    state: issueState(i.state),
    author: who(i.reporter),
    authorAvatar: avatar(i.reporter),
    // Bitbucket issues have a kind (bug, task…) rather than labels.
    labels: i.kind ? [{ name: i.kind, color: KIND_COLOR[i.kind] ?? '888888', description: null }] : [],
    assignees: i.assignee ? [who(i.assignee)] : [],
    // The list doesn't say: the details show the comments.
    comments: 0,
    url: i.links.html.href,
    createdAt: parseTime(i.created_on),
    updatedAt: parseTime(i.updated_on),
    isPull: false
  }
}

const query = (states: string[]) => encodeURIComponent(states.map((s) => `state="${s}"`).join(' OR '))

export function bitbucketProvider(client: RestClient, login: string): HostProvider {
  /** Every page of a list (Bitbucket gives the next page's address in the body), up to maxPages. */
  async function values<T>(path: string, maxPages = 5): Promise<T[]> {
    const items: T[] = []
    let next: string | undefined = path
    for (let page = 0; next && page < maxPages; page++) {
      const res: Paged<T> = await client.get<Paged<T>>(next)
      items.push(...(res.values ?? []))
      next = res.next
    }
    return items
  }
  const repoOf = (r: RepoRef) => client.get<ApiRepo>(repoPath(r))
  const pullsOf = (r: RepoRef, states: string[]) =>
    values<ApiPull>(`${repoPath(r)}/pullrequests?${states.map((s) => `state=${s}`).join('&')}&sort=-updated_on&pagelen=50`, 2)

  return {
    kind: 'bitbucket',
    host: client.host,
    login,

    async listPulls(repo, state) {
      return (await pullsOf(repo, state === 'open' ? ['OPEN'] : ['MERGED', 'DECLINED', 'SUPERSEDED'])).slice(0, 100).map(toPull)
    },

    async getPull(repo, number) {
      const base = `${repoPath(repo)}/pullrequests/${number}`
      const p = await client.get<ApiPull>(base)
      const [diffstat, commits, statuses] = await Promise.allSettled([
        values<{ lines_added?: number; lines_removed?: number }>(`${base}/diffstat?pagelen=500`, 2),
        values<unknown>(`${base}/commits?pagelen=50`, 2),
        values<ApiStatus>(`${base}/statuses?pagelen=100`, 1)
      ])
      const files = diffstat.status === 'fulfilled' ? diffstat.value : null
      return {
        ...toPull(p),
        body: p.description ?? '',
        mergeable: null,
        commits: commits.status === 'fulfilled' ? commits.value.length : null,
        additions: files ? files.reduce((n, f) => n + (f.lines_added ?? 0), 0) : null,
        deletions: files ? files.reduce((n, f) => n + (f.lines_removed ?? 0), 0) : null,
        changedFiles: files ? files.length : null,
        checks: statuses.status === 'fulfilled' ? statuses.value.map(checkOf) : []
      }
    },

    // Bitbucket has no pull request refs: fetch the branch from the fork itself.
    pullSource: (_repo, pr) => ({ url: `https://${BITBUCKET_HOST}/${pr.headRepo ?? ''}.git`, ref: `refs/heads/${pr.headRef}` }),

    async defaultBranch(repo) {
      const r = await repoOf(repo)
      if (!r.mainbranch?.name) throw new Error(`${fullName(repo)} has no branches on Bitbucket yet: push one first.`)
      return r.mainbranch.name
    },

    async branches(repo) {
      return (await values<{ name: string }>(`${repoPath(repo)}/refs/branches?pagelen=100`, 3)).map((b) => b.name)
    },

    async findOpenPull(repo, headRepo, headRef) {
      const open = await pullsOf(repo, ['OPEN'])
      const p = open.find((x) => x.source.branch.name === headRef && sameRepo(x.source.repository?.full_name ?? fullName(repo), fullName(headRepo)))
      return p ? toPull(p) : null
    },

    async createPull(repo, pr) {
      const p = await client.post<ApiPull>(`${repoPath(repo)}/pullrequests`, {
        title: pr.title,
        description: pr.body,
        source: { branch: { name: pr.headRef }, repository: { full_name: fullName(pr.headRepo) } },
        destination: { branch: { name: pr.base } },
        draft: pr.draft
      })
      return toPull(p)
    },

    async listIssues(repo, state) {
      const r = await repoOf(repo)
      if (r.has_issues === false) return 'disabled'
      const states = state === 'open' ? OPEN_ISSUE : ['resolved', 'closed', ...NOT_PLANNED]
      try {
        return (await values<ApiIssue>(`${repoPath(repo)}/issues?q=${query(states)}&sort=-updated_on&pagelen=50`, 2)).slice(0, 100).map(toIssue)
      } catch (e) {
        // No issue tracker: 404.
        if (isStatus(e, 404)) return 'disabled'
        throw e
      }
    },

    async getIssue(repo, number): Promise<IssueDetail | null> {
      let i: ApiIssue
      try {
        i = await client.get<ApiIssue>(`${repoPath(repo)}/issues/${number}`)
      } catch (e) {
        if (isStatus(e, 404)) return null
        throw e
      }
      const comments = await values<ApiComment>(`${repoPath(repo)}/issues/${number}/comments?sort=-created_on&pagelen=100`, 1).catch(() => [])
      // Status changes are comments without text.
      const commentList = newest(
        comments
          .filter((c) => c.content?.raw?.trim())
          .reverse()
          .map((c) => ({
            author: who(c.user),
            authorAvatar: avatar(c.user),
            body: c.content?.raw ?? '',
            createdAt: parseTime(c.created_on),
            url: c.links?.html?.href ?? i.links.html.href
          }))
      )
      return {
        ...toIssue(i),
        comments: commentList.length,
        body: i.content?.raw ?? '',
        closedAt: null,
        commentList
      }
    },

    async listRepos(): Promise<GitHubRepo[]> {
      const repos = await values<ApiRepo>('/repositories?role=member&sort=-updated_on&pagelen=100', 5)
      return repos.map((r) => {
        return {
          kind: 'bitbucket' as const,
          host: client.host,
          id: r.uuid,
          name: r.name,
          fullName: r.full_name,
          owner: r.workspace?.slug ?? r.full_name.split('/')[0],
          private: r.is_private,
          fork: !!r.parent,
          archived: false,
          description: r.description || null,
          cloneUrl: createdOf(r).cloneUrl,
          htmlUrl: r.links.html.href,
          pushedAt: parseTime(r.updated_on)
        }
      })
    },

    async owners() {
      // Repositories belong to workspaces: the ones where the user is a member. Their own one (slug = user name) first.
      const perms = await values<{ permission: string; workspace: { slug: string; name?: string; links?: { avatar?: { href?: string } } } }>(
        '/user/permissions/workspaces?pagelen=100',
        3
      )
      const owners = perms
        .filter((p) => p.permission === 'owner' || p.permission === 'collaborator' || p.permission === 'member')
        .map((p): GitHubOwner => ({
          login: p.workspace.slug,
          kind: p.workspace.slug.toLowerCase() === login.toLowerCase() ? 'user' : 'org',
          avatarUrl: p.workspace.links?.avatar?.href ?? ''
        }))
      return owners.sort((a, b) => (a.kind === b.kind ? a.login.localeCompare(b.login) : a.kind === 'user' ? -1 : 1))
    },

    async createRepo(owner, repo) {
      // A repository's slug is its name in lower case.
      const r = await client.post<ApiRepo>(`/repositories/${encodeURIComponent(owner.login)}/${encodeURIComponent(repo.name.toLowerCase())}`, {
        scm: 'git',
        name: repo.name,
        description: repo.description,
        is_private: repo.private
      })
      return createdOf(r)
    },

    async canPush(repo) {
      try {
        const q = encodeURIComponent(`repository.full_name="${fullName(repo)}"`)
        const res = await client.get<Paged<{ permission: string }>>(`/user/permissions/repositories?q=${q}`)
        const p = res.values[0]?.permission
        return p ? p === 'write' || p === 'admin' : false
      } catch {
        return null
      }
    },

    async forkRepo(repo, owner) {
      const r = await client.post<ApiRepo>(`${repoPath(repo)}/forks`, owner ? { workspace: { slug: owner.login } } : {})
      return createdOf(r)
    }
  }
}

/** The Bitbucket account a token belongs to (and its primary confirmed email). */
export async function bitbucketAccount(client: RestClient) {
  const u = await client.get<{ uuid: string; username?: string; nickname?: string; display_name?: string; links?: { avatar?: { href?: string } } }>(
    '/user'
  )
  let email: string | null = null
  try {
    const emails = await client.get<Paged<{ email: string; is_primary: boolean; is_confirmed: boolean }>>('/user/emails')
    email = emails.values.find((e) => e.is_primary && e.is_confirmed)?.email ?? null
  } catch {
    // Optional: only used to suggest a commit identity.
  }
  const login = u.username || u.nickname || ''
  if (!login) throw new Error('Bitbucket didn’t say the account’s user name.')
  return { id: 0, login, name: u.display_name || login, email, avatarUrl: u.links?.avatar?.href ?? '' }
}
