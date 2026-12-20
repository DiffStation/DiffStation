// GitLab (gitlab.com and self-managed servers) as a HostProvider: merge requests, pipelines as checks,
// issues and projects, over REST API v4. https://docs.gitlab.com/api/rest/
import type { CheckState, GitHubOwner, GitHubRepo, Issue, IssueDetail, PullRequestCheck } from '../../shared/api'
import { fullName, hexColor, newest, parseTime, type CreatedRepo, type HostProvider, type PullCore, type RepoRef } from './provider'
import { getAllLinked, isStatus, type RestClient } from './rest'

interface ApiUser {
  id?: number
  username: string
  avatar_url?: string | null
}

interface ApiMergeRequest {
  iid: number
  title: string
  state: 'opened' | 'closed' | 'merged' | 'locked'
  draft?: boolean
  work_in_progress?: boolean
  author: ApiUser | null
  source_branch: string
  target_branch: string
  source_project_id: number
  target_project_id: number
  sha: string
  web_url: string
  created_at: string
  updated_at: string
  description?: string | null
  merge_status?: string
  has_conflicts?: boolean
  changes_count?: string | null
}

interface ApiProject {
  id: number
  name: string
  path_with_namespace: string
  namespace?: { full_path: string }
  default_branch?: string | null
  issues_enabled?: boolean
  visibility?: string
  forked_from_project?: unknown
  archived?: boolean
  description?: string | null
  http_url_to_repo: string
  web_url: string
  last_activity_at?: string
  permissions?: { project_access?: { access_level: number } | null; group_access?: { access_level: number } | null }
  import_status?: string
}

/** Developer: can push to unprotected branches. */
const DEVELOPER = 30
const createdOf = (p: ApiProject): CreatedRepo => ({ fullName: p.path_with_namespace, url: p.web_url, cloneUrl: p.http_url_to_repo })

interface ApiStatus {
  id: number
  name: string
  status: string
  description?: string | null
  target_url?: string | null
  allow_failure?: boolean
}

interface ApiLabel {
  name: string
  color?: string
  description?: string | null
}

interface ApiIssue {
  iid: number
  title: string
  state: 'opened' | 'closed'
  author: ApiUser | null
  labels?: (string | ApiLabel)[]
  assignees?: ApiUser[] | null
  user_notes_count?: number
  web_url: string
  created_at: string
  updated_at: string
  closed_at?: string | null
  description?: string | null
}

interface ApiNote {
  id: number
  body: string
  author: ApiUser | null
  created_at: string
  system?: boolean
}

const project = (r: RepoRef) => `/projects/${encodeURIComponent(fullName(r))}`
const PENDING = new Set(['pending', 'running', 'created', 'waiting_for_resource', 'preparing', 'scheduled'])

function checkOf(s: ApiStatus): PullRequestCheck {
  let state: CheckState
  if (s.status === 'success') state = 'success'
  else if (s.status === 'failed') state = s.allow_failure ? 'neutral' : 'failure'
  else if (s.status === 'canceled') state = 'failure'
  else if (s.status === 'skipped') state = 'skipped'
  else if (PENDING.has(s.status)) state = 'pending'
  else state = 'neutral'
  const word = s.status.replace(/_/g, ' ')
  return {
    name: s.name,
    state,
    description: s.description || (s.status === 'failed' && s.allow_failure ? 'Failed (allowed to fail)' : word.charAt(0).toUpperCase() + word.slice(1)),
    url: s.target_url ?? null
  }
}

function toIssue(i: ApiIssue): Issue {
  return {
    number: i.iid,
    title: i.title,
    state: i.state === 'opened' ? 'open' : 'closed',
    author: i.author?.username ?? 'ghost',
    authorAvatar: i.author?.avatar_url ?? '',
    labels: (i.labels ?? []).map((l) =>
      typeof l === 'string' ? { name: l, color: '888888', description: null } : { name: l.name, color: hexColor(l.color), description: l.description ?? null }
    ),
    assignees: (i.assignees ?? []).map((a) => a.username),
    comments: i.user_notes_count ?? 0,
    url: i.web_url,
    createdAt: parseTime(i.created_at),
    updatedAt: parseTime(i.updated_at),
    // GitLab numbers merge requests (!n) apart from issues (#n).
    isPull: false
  }
}

export function gitlabProvider(client: RestClient, login: string): HostProvider {
  // Project paths by id: a merge request names its source project by id only.
  const paths = new Map<number, Promise<string | null>>()
  const pathOf = (id: number) => {
    let p = paths.get(id)
    if (!p) {
      p = client.get<ApiProject>(`/projects/${id}`).then(
        (x) => x.path_with_namespace,
        () => null
      )
      paths.set(id, p)
    }
    return p
  }
  const projectOf = (r: RepoRef) => client.get<ApiProject>(project(r))

  async function toPull(m: ApiMergeRequest, repo: RepoRef): Promise<PullCore> {
    const headRepo = m.source_project_id === m.target_project_id ? fullName(repo) : await pathOf(m.source_project_id)
    return {
      number: m.iid,
      title: m.title,
      state: m.state === 'merged' ? 'merged' : m.state === 'opened' ? 'open' : 'closed',
      draft: !!(m.draft ?? m.work_in_progress),
      author: m.author?.username ?? 'ghost',
      authorAvatar: m.author?.avatar_url ?? '',
      headRef: m.source_branch,
      headRepo,
      headSha: m.sha,
      baseRef: m.target_branch,
      url: m.web_url,
      createdAt: parseTime(m.created_at),
      updatedAt: parseTime(m.updated_at)
    }
  }

  const listMrs = (repo: RepoRef, state: string) =>
    client.get<ApiMergeRequest[]>(`${project(repo)}/merge_requests?state=${state}&order_by=updated_at&sort=desc&per_page=100`)

  return {
    kind: 'gitlab',
    host: client.host,
    login,

    async listPulls(repo, state) {
      const mrs =
        state === 'open'
          ? await listMrs(repo, 'opened')
          : (await Promise.all([listMrs(repo, 'merged'), listMrs(repo, 'closed')]))
              .flat()
              .sort((a, b) => parseTime(b.updated_at) - parseTime(a.updated_at))
              .slice(0, 100)
      return Promise.all(mrs.map((m) => toPull(m, repo)))
    },

    async getPull(repo, number) {
      const base = `${project(repo)}/merge_requests/${number}`
      const m = await client.get<ApiMergeRequest>(base)
      const [commits, statuses] = await Promise.allSettled([
        client.get<unknown[]>(`${base}/commits?per_page=100`),
        client.get<ApiStatus[]>(`${project(repo)}/repository/commits/${encodeURIComponent(m.sha)}/statuses?per_page=100`)
      ])
      // One check per job name: the latest run.
      const latest = new Map<string, ApiStatus>()
      for (const s of statuses.status === 'fulfilled' ? statuses.value : []) {
        const seen = latest.get(s.name)
        if (!seen || s.id > seen.id) latest.set(s.name, s)
      }
      const changes = Number.parseInt(m.changes_count ?? '', 10)
      return {
        ...(await toPull(m, repo)),
        body: m.description ?? '',
        mergeable: m.has_conflicts ? false : m.merge_status === 'can_be_merged' ? true : null,
        commits: commits.status === 'fulfilled' ? commits.value.length : null,
        additions: null,
        deletions: null,
        changedFiles: Number.isNaN(changes) ? null : changes,
        checks: [...latest.values()].sort((a, b) => a.id - b.id).map(checkOf)
      }
    },

    // GitLab keeps every merge request's commits at refs/merge-requests/<iid>/head of the target project.
    pullSource: (_repo, pr) => ({ ref: `refs/merge-requests/${pr.number}/head` }),

    async defaultBranch(repo) {
      const p = await projectOf(repo)
      if (!p.default_branch) throw new Error(`${fullName(repo)} has no branches on ${client.host} yet: push one first.`)
      return p.default_branch
    },

    async branches(repo) {
      return (await getAllLinked<{ name: string }>(client, `${project(repo)}/repository/branches?per_page=100`, 3)).map((b) => b.name)
    },

    async findOpenPull(repo, headRepo, headRef) {
      const [mrs, head] = await Promise.all([
        client.get<ApiMergeRequest[]>(`${project(repo)}/merge_requests?state=opened&source_branch=${encodeURIComponent(headRef)}&per_page=100`),
        projectOf(headRepo)
      ])
      const m = mrs.find((x) => x.source_project_id === head.id)
      return m ? toPull(m, repo) : null
    },

    async createPull(repo, pr) {
      const title = pr.draft && !/^(draft:|\[draft\]|\(draft\))/i.test(pr.title) ? `Draft: ${pr.title}` : pr.title
      const body = { source_branch: pr.headRef, target_branch: pr.base, title, description: pr.body }
      let m: ApiMergeRequest
      if (fullName(pr.headRepo).toLowerCase() === fullName(repo).toLowerCase()) {
        m = await client.post<ApiMergeRequest>(`${project(repo)}/merge_requests`, body)
      } else {
        // From a fork: created in the fork, aimed at the target project.
        const target = await projectOf(repo)
        m = await client.post<ApiMergeRequest>(`${project(pr.headRepo)}/merge_requests`, { ...body, target_project_id: target.id })
      }
      return toPull(m, repo)
    },

    async listIssues(repo, state) {
      const p = await projectOf(repo)
      if (p.issues_enabled === false) return 'disabled'
      try {
        const s = state === 'closed' ? 'closed' : 'opened'
        const items = await client.get<ApiIssue[]>(
          `${project(repo)}/issues?state=${s}&order_by=updated_at&sort=desc&per_page=100&with_labels_details=true`
        )
        return items.map(toIssue)
      } catch (e) {
        if (isStatus(e, 403)) return 'disabled'
        throw e
      }
    },

    async getIssue(repo, number): Promise<IssueDetail | null> {
      let i: ApiIssue
      try {
        i = await client.get<ApiIssue>(`${project(repo)}/issues/${number}`)
      } catch (e) {
        if (isStatus(e, 404)) return null
        throw e
      }
      // Newest first, then oldest first for the list; system notes ("changed the title") are left out.
      const notes = await client
        .get<ApiNote[]>(`${project(repo)}/issues/${number}/notes?sort=desc&order_by=created_at&per_page=100`)
        .catch(() => [] as ApiNote[])
      const commentList = newest(
        notes
          .filter((n) => !n.system)
          .reverse()
          .map((n) => ({
            author: n.author?.username ?? 'ghost',
            authorAvatar: n.author?.avatar_url ?? '',
            body: n.body ?? '',
            createdAt: parseTime(n.created_at),
            url: `${i.web_url}#note_${n.id}`
          }))
      )
      return { ...toIssue(i), body: i.description ?? '', closedAt: i.closed_at ? parseTime(i.closed_at) : null, commentList }
    },

    async listRepos(): Promise<GitHubRepo[]> {
      const projects = await getAllLinked<ApiProject>(client, '/projects?membership=true&order_by=last_activity_at&sort=desc&per_page=100', 5)
      return projects.map((p) => ({
        kind: 'gitlab' as const,
        host: client.host,
        id: p.id,
        name: p.name,
        fullName: p.path_with_namespace,
        owner: p.namespace?.full_path ?? p.path_with_namespace.split('/').slice(0, -1).join('/'),
        private: p.visibility !== 'public',
        fork: !!p.forked_from_project,
        archived: !!p.archived,
        description: p.description ?? null,
        cloneUrl: p.http_url_to_repo,
        htmlUrl: p.web_url,
        pushedAt: parseTime(p.last_activity_at)
      }))
    },

    async owners() {
      const user = await client.get<{ username: string; avatar_url?: string | null }>('/user')
      // Groups where the user may create projects (Developer and up, as the group's settings allow).
      const groups = await getAllLinked<{ full_path: string; avatar_url?: string | null }>(
        client,
        `/groups?min_access_level=${DEVELOPER}&per_page=100&order_by=path`,
        5
      ).catch(() => [])
      return [
        { login: user.username, kind: 'user' as const, avatarUrl: user.avatar_url ?? '' },
        ...groups
          .map((g): GitHubOwner => ({ login: g.full_path, kind: 'org', avatarUrl: g.avatar_url ?? '' }))
          .sort((a, b) => a.login.localeCompare(b.login))
      ]
    },

    async createRepo(owner, repo) {
      const body: Record<string, unknown> = {
        name: repo.name,
        path: repo.name,
        description: repo.description,
        visibility: repo.private ? 'private' : 'public',
        initialize_with_readme: false
      }
      if (owner.kind === 'org') {
        body.namespace_id = (await client.get<{ id: number }>(`/groups/${encodeURIComponent(owner.login)}`)).id
      }
      return createdOf(await client.post<ApiProject>('/projects', body))
    },

    async canPush(repo) {
      const p = await projectOf(repo)
      const level = Math.max(p.permissions?.project_access?.access_level ?? 0, p.permissions?.group_access?.access_level ?? 0)
      return p.permissions ? level >= DEVELOPER : null
    },

    async forkRepo(repo, owner) {
      const forked = await client.post<ApiProject>(`${project(repo)}/fork`, owner ? { namespace_path: owner.login } : {})
      return createdOf(forked)
    }
  }
}

/** The GitLab account a token belongs to. */
export async function gitlabAccount(client: RestClient) {
  const u = await client.get<{ id: number; username: string; name?: string; avatar_url?: string; commit_email?: string; public_email?: string; email?: string }>(
    '/user'
  )
  return {
    id: u.id,
    login: u.username,
    name: u.name || u.username,
    email: u.commit_email || u.public_email || u.email || null,
    avatarUrl: u.avatar_url ?? ''
  }
}
