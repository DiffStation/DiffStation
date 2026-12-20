// When Publish and Fork are available (toolbar menu and command palette).
import type { GitHubAccount, HostAccount, HostKind, RemoteInfo } from '../../shared/api'
import { KIND_LABEL } from '../../shared/hosting'
import { GITHUB_HOST, hostLabel } from './githubHosts'

type Remotes = RemoteInfo[] | null

interface Accounts {
  account: GitHubAccount | null
  enterpriseAccount: GitHubAccount | null
  hostAccounts: HostAccount[]
}

export interface PublishTarget {
  kind: HostKind
  host: string
  /** "GitHub.com", "ghe.example.com (GitHub Enterprise)", "GitLab", "git.example.com (Gitea)"… */
  label: string
  signedIn: boolean
}

/**
 * Where the repository could be published: github.com, and each server with an account (GitHub
 * Enterprise, GitLab, Gitea, Bitbucket), leaving out hosts it already has a remote on.
 */
export function publishTargets(s: Accounts, remotes: Remotes): PublishTarget[] {
  const all: PublishTarget[] = [{ kind: 'github', host: GITHUB_HOST, label: 'GitHub.com', signedIn: !!s.account }]
  if (s.enterpriseAccount) {
    all.push({ kind: 'github', host: s.enterpriseAccount.host, label: `${s.enterpriseAccount.host} (GitHub Enterprise)`, signedIn: true })
  }
  for (const a of s.hostAccounts) {
    const site = hostLabel(a.host)
    all.push({ kind: a.kind, host: a.host, label: site === a.host ? `${a.host} (${KIND_LABEL[a.kind]})` : site, signedIn: true })
  }
  return all.filter((t) => !remotes?.some((r) => r.hosted?.host === t.host))
}

/** "Publish to GitHub…" when github.com is the only host there is an account for (or none), else "Publish…". */
export function publishTitle(s: Accounts): string {
  return s.enterpriseAccount || s.hostAccounts.length ? 'Publish…' : 'Publish to GitHub…'
}

/** Why the repository can't be published, or undefined if it can. */
export function publishBlocker(s: Accounts, remotes: Remotes): string | undefined {
  if (!remotes) return 'Loading…'
  if (publishTargets(s, remotes).length) return undefined
  const on = remotes.find((r) => r.hosted)!.hosted!
  return `On ${hostLabel(on.host)} already (${on.owner}/${on.name})`
}

/** Why origin can't be forked, or undefined if it can. */
export function forkBlocker(remotes: Remotes): string | undefined {
  const origin = remotes?.find((r) => r.name === 'origin')
  if (!remotes) return 'Loading…'
  if (!origin?.hosted) return 'origin isn’t on GitHub, GitLab, Gitea or Bitbucket'
  if (remotes.some((r) => r.name === 'upstream')) return 'Already set up with an upstream remote'
  return undefined
}

/** "Fork on GitHub…", or the host origin is on. */
export function forkTitle(remotes: Remotes): string {
  const host = remotes?.find((r) => r.name === 'origin')?.hosted?.host
  return `Fork on ${host ? hostLabel(host) : 'GitHub'}…`
}
