// Which GitHub host a repository is on, and the account signed in to it (github.com or the
// GitHub Enterprise Server).
import type { GitHubAccount, RemoteInfo } from '../../shared/api'

export const GITHUB_HOST = 'github.com'

/** The host of the repository's pull requests: upstream's, else origin's, else the first GitHub remote's. */
export function repoGitHubHost(remotes: RemoteInfo[] | null): string {
  const byName = (n: string) => remotes?.find((r) => r.name === n)?.github?.host
  return byName('upstream') ?? byName('origin') ?? remotes?.find((r) => r.github)?.github?.host ?? GITHUB_HOST
}

export function accountFor(s: { account: GitHubAccount | null; enterpriseAccount: GitHubAccount | null }, host: string): GitHubAccount | null {
  if (host === GITHUB_HOST) return s.account
  return s.enterpriseAccount?.host === host ? s.enterpriseAccount : null
}

/** "GitHub" for github.com, else the server's host. */
export const hostLabel = (host: string) => (host === GITHUB_HOST ? 'GitHub' : host)

/** The host part of what someone typed as a server address ("https://ghe.corp/api/v3" → "ghe.corp"), or null. */
export function typedHost(server: string): string | null {
  const m = /^(?:https?:\/\/)?([A-Za-z0-9.-]+\.[A-Za-z0-9-]+(?::\d+)?)(?:\/.*)?$/.exec(server.trim())
  return m ? m[1].toLowerCase() : null
}

/** Where to create a personal access token with the scopes GitDesk needs (same as the main process's). */
export const newTokenUrl = (host: string) =>
  `https://${host}/settings/tokens/new?description=GitDesk&scopes=repo,workflow,read:org,user:email`
