import type { Branch, RemoteInfo } from '../../shared/api'

/** `origin/feature` → origin and feature, by the longest remote name that fits (names may hold “/”). */
export function splitRemoteBranch(name: string, remotes: string[]): { remote: string; branch: string } | null {
  let best: string | null = null
  for (const r of remotes) if (name.startsWith(`${r}/`) && (!best || r.length > best.length)) best = r
  if (best) return { remote: best, branch: name.slice(best.length + 1) }
  // Not one of the configured remotes (left behind, or not loaded yet): the first part.
  const i = name.indexOf('/')
  return i > 0 ? { remote: name.slice(0, i), branch: name.slice(i + 1) } : null
}

/** Remote branches, without the `origin/HEAD` pointers. */
export const remoteBranches = (branches: Branch[]): Branch[] => branches.filter((b) => b.remote && !b.name.endsWith('/HEAD'))

/** Where the Push button goes for the current branch: remote.pushDefault, else its upstream's remote, else origin. */
export function pushRemoteOf(remotes: RemoteInfo[] | null, upstream: string | null | undefined): string | null {
  if (!remotes?.length) return null
  const def = remotes.find((r) => r.pushDefault)
  if (def) return def.name
  const names = remotes.map((r) => r.name)
  if (upstream) {
    const up = splitRemoteBranch(upstream, names)
    if (up && names.includes(up.remote)) return up.remote
  }
  return names.includes('origin') ? 'origin' : names[0]
}

/** A short description of a remote's fetch settings, for lists. */
export function fetchSummary(r: RemoteInfo): string | null {
  const parts: string[] = []
  if (r.customFetch) parts.push('custom fetch settings')
  else if (r.branches) parts.push(`fetches ${r.branches.join(', ')}`)
  if (r.tags === 'all') parts.push('all tags')
  if (r.tags === 'none') parts.push('no tags')
  return parts.length ? parts.join(' · ') : null
}

/** A remote name for a hosted repository being added: origin when free, else its owner. */
export function suggestRemoteName(owner: string, taken: string[]): string {
  if (!taken.includes('origin')) return 'origin'
  const base = owner.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '') || 'remote'
  let name = base
  for (let i = 2; taken.includes(name); i++) name = `${base}-${i}`
  return name
}
