// Which hosted repositories a local repository's remotes point to. No Electron import.
import type { GitHubRepoRef } from '../../shared/api'
import { git } from '../git/exec'
import { parseHostedUrl } from './hosts'

export interface HostedRemotes {
  /** Where pull requests and issues live: upstream if it is a fork, else origin, else the first hosted remote. */
  base: GitHubRepoRef
  /** Where you push: origin when it is on the same host as base, else base. */
  head: GitHubRepoRef
  /** Every remote on base's host. */
  all: GitHubRepoRef[]
}

export async function hostedRemotes(repo: string): Promise<HostedRemotes | null> {
  const names = (await git(['remote'], repo)).split('\n').filter(Boolean)
  const found: GitHubRepoRef[] = []
  for (const remote of names) {
    // The URL as configured (url.<x>.insteadOf rewrites are not applied, so a mirror setup still counts).
    const url = (await git(['config', '--get', `remote.${remote}.url`], repo, { okExitCodes: [0, 1] })).trim()
    const hosted = parseHostedUrl(url)
    if (hosted) found.push({ ...hosted, remote })
  }
  if (!found.length) return null
  const byName = (n: string) => found.find((r) => r.remote === n)
  const base = byName('upstream') ?? byName('origin') ?? found[0]
  const all = found.filter((r) => r.host === base.host && r.kind === base.kind)
  const origin = byName('origin')
  const head = origin && all.includes(origin) ? origin : base
  return { base, head, all }
}

/** A sentence for a repository none of whose remotes is on a host DiffStation knows. */
export const NO_HOSTED_REMOTE = 'None of this repository’s remotes is on GitHub, GitLab, Gitea or Bitbucket.'
