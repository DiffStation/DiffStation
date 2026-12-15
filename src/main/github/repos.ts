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
