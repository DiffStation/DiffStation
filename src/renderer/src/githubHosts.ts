// Which host a repository is on (GitHub, a GitHub Enterprise Server, GitLab, Gitea / Forgejo, Bitbucket)
// and the account signed in to it.
import type { GitHubAccount, HostAccount, HostKind, RemoteInfo } from '../../shared/api'
import { GITHUB_HOST, siteLabel } from '../../shared/hosting'

export { GITHUB_HOST }

export interface RepoHost {
  kind: HostKind
  host: string
}

/** Where the repository's pull requests and issues live: upstream's host, else origin's, else the first hosted remote's. */
export function repoHost(remotes: RemoteInfo[] | null): RepoHost {
  const byName = (n: string) => remotes?.find((r) => r.name === n)?.hosted
  const h = byName('upstream') ?? byName('origin') ?? remotes?.find((r) => r.hosted)?.hosted
  return h ? { kind: h.kind, host: h.host } : { kind: 'github', host: GITHUB_HOST }
}

/** The host of the repository's pull requests (kept for GitHub-only callers). */
export const repoGitHubHost = (remotes: RemoteInfo[] | null): string => repoHost(remotes).host

/** Some remote points to a hosted repository DiffStation knows. */
export const isHosted = (remotes: RemoteInfo[] | null) => !!remotes?.some((r) => r.hosted)

interface Accounts {
  account: GitHubAccount | null
  enterpriseAccount: GitHubAccount | null
  hostAccounts?: HostAccount[]
}

/** The account signed in to a host: a string is a GitHub host (github.com or the Enterprise Server). */
export function accountFor(s: Accounts, where: string | RepoHost): GitHubAccount | null {
  const { kind, host } = typeof where === 'string' ? { kind: 'github' as HostKind, host: where } : where
  if (kind === 'github') {
    if (host === GITHUB_HOST) return s.account
    return s.enterpriseAccount?.host === host ? s.enterpriseAccount : null
  }
  return s.hostAccounts?.find((a) => a.kind === kind && a.host === host) ?? null
}

/** Any account at all (before the remotes load). */
export const anyAccount = (s: Accounts) => !!(s.account || s.enterpriseAccount || s.hostAccounts?.length)

/** "GitHub", "GitLab", "Codeberg"… for the public hosts, else the server's host. */
export const hostLabel = (host: string) => siteLabel(host)

/** The host part of what someone typed as a server address ("https://ghe.corp/api/v3" → "ghe.corp"), or null. */
export function typedHost(server: string): string | null {
  const m = /^(?:https?:\/\/)?([A-Za-z0-9.-]+\.[A-Za-z0-9-]+(?::\d+)?)(?:\/.*)?$/.exec(server.trim())
  return m ? m[1].toLowerCase() : null
}

/** Where to create a personal access token with the scopes DiffStation needs (same as the main process's). */
export const newTokenUrl = (host: string) =>
  `https://${host}/settings/tokens/new?description=DiffStation&scopes=repo,workflow,read:org,user:email`

/** The web address of a repository on its host. */
export const repoWebUrl = (r: { host: string; owner: string; name: string }) => `https://${r.host}/${r.owner}/${r.name}`

/** Where to write a new issue. */
export function newIssueUrl(r: { kind: HostKind; host: string; owner: string; name: string }): string {
  return `${repoWebUrl(r)}/${r.kind === 'gitlab' ? '-/issues/new' : 'issues/new'}`
}

export const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
