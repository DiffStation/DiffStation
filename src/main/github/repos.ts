import type { GitHubRepo } from '../../shared/api'
import type { GitHubClient } from './client'

interface ApiRepo {
  id: number
  name: string
  full_name: string
  owner: { login: string }
  private: boolean
  fork: boolean
  archived: boolean
  description: string | null
  clone_url: string
  html_url: string
  pushed_at: string | null
  updated_at: string
}

/** Repositories the signed-in user owns, collaborates on, or can access through an organization. */
export async function listGitHubRepos(client: GitHubClient): Promise<GitHubRepo[]> {
  const repos = await client.getAll<ApiRepo>(
    '/user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member'
  )
  return repos.map((r) => ({
    kind: 'github' as const,
    host: client.host,
    id: r.id,
    name: r.name,
    fullName: r.full_name,
    owner: r.owner.login,
    private: r.private,
    fork: r.fork,
    archived: r.archived,
    description: r.description,
    cloneUrl: r.clone_url,
    htmlUrl: r.html_url,
    pushedAt: Date.parse(r.pushed_at ?? r.updated_at)
  }))
}

/** The repositories of every signed-in account; an account that fails doesn't hide the others. */
export async function listAllRepos(
  clients: (GitHubClient | null)[],
  others: { listRepos(): Promise<GitHubRepo[]> }[] = []
): Promise<GitHubRepo[]> {
  const live = clients.filter((c): c is GitHubClient => !!c)
  if (!live.length && !others.length) throw new Error('Sign in to GitHub first')
  const results = await Promise.allSettled([...live.map(listGitHubRepos), ...others.map((o) => o.listRepos())])
  const repos = results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []))
  const failed = results.findIndex((r) => r.status === 'rejected')
  // All failed: say why. Some failed: show what loaded (the failure would hide everything).
  if (!repos.length && failed !== -1) throw (results[failed] as PromiseRejectedResult).reason
  return repos.sort((a, b) => b.pushedAt - a.pushedAt)
}
