// When Publish and Fork are available (toolbar menu and command palette).
import type { RemoteInfo } from '../../shared/api'
import { hostLabel } from './githubHosts'

type Remotes = RemoteInfo[] | null

/** Why the repository can't be published, or undefined if it can. */
export function publishBlocker(remotes: Remotes): string | undefined {
  const gh = remotes?.find((r) => r.github)
  return !remotes ? 'Loading…' : gh ? `On ${hostLabel(gh.github!.host)} already (${gh.github!.owner}/${gh.github!.name})` : undefined
}

/** Why origin can't be forked, or undefined if it can. */
export function forkBlocker(remotes: Remotes): string | undefined {
  const origin = remotes?.find((r) => r.name === 'origin')
  if (!remotes) return 'Loading…'
  if (!origin?.github) return 'origin isn’t a GitHub repository'
  if (remotes.some((r) => r.name === 'upstream')) return 'Already set up with an upstream remote'
  return undefined
}

/** "Fork on GitHub…", or the server's name when origin is on a GitHub Enterprise Server. */
export function forkTitle(remotes: Remotes): string {
  const host = remotes?.find((r) => r.name === 'origin')?.github?.host
  return `Fork on ${host ? hostLabel(host) : 'GitHub'}…`
}
