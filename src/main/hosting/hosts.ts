// The hosts DiffStation knows and what runs on each: GitHub (github.com and a signed-in GitHub Enterprise
// Server), GitLab, Gitea / Forgejo and Bitbucket Cloud. The well-known public hosts are always known
// (so a repository there can say "sign in to see its merge requests"); a company's own server becomes
// known once the user signs in to it. No Electron import (the browser preview uses it too).
import type { HostKind } from '../../shared/api'
import { BITBUCKET_HOST, KIND_LABEL, PUBLIC_HOSTS, type KnownHost } from '../../shared/hosting'
import { enterpriseHost, GITHUB_HOST } from '../github/hosts'

export type { KnownHost }

let signedIn: KnownHost[] = []

/** The hosts of the GitLab, Gitea and Bitbucket accounts signed in now. */
export function setSignedInHosts(hosts: KnownHost[]): void {
  signedIn = hosts.map((h) => ({ host: h.host.toLowerCase(), kind: h.kind }))
}

/** Every host whose remotes DiffStation recognizes. A signed-in server says what it runs. */
export function knownHosts(): KnownHost[] {
  const list: KnownHost[] = [...signedIn]
  const ghe = enterpriseHost()
  if (ghe) list.push({ host: ghe, kind: 'github' })
  for (const h of PUBLIC_HOSTS) if (!list.some((x) => x.host === h.host)) list.push(h)
  return list
}

export function kindOf(host: string): HostKind | null {
  return knownHosts().find((h) => h.host === host.toLowerCase())?.kind ?? null
}

/**
 * kind, host, owner and name from a remote URL (https, ssh or scp-like) on a known host; null otherwise.
 * On GitLab the owner may be a group path with subgroups (group/sub/name); elsewhere it is one segment.
 */
export function parseHostedUrl(
  url: string,
  hosts: KnownHost[] = knownHosts()
): { kind: HostKind; host: string; owner: string; name: string } | null {
  const m = /^(?:(https?):\/\/(?:[^@/]+@)?|(ssh):\/\/(?:[^@/]+@)?|(git):\/\/|(?:[^@/:]+@)?)([A-Za-z0-9.-]+(?::\d+)?)[:/](.+?)\/?$/i.exec(
    url.trim()
  )
  if (!m) return null
  const scheme = (m[1] ?? m[2] ?? m[3] ?? 'scp').toLowerCase()
  const rawHost = m[4].toLowerCase()
  // An scp-like address (git@host:owner/name) has no port: what follows ":" is the path.
  if (scheme === 'scp' && /:\d+$/.test(rawHost)) return null
  // SSH ports aren't the web server's: compare host names only.
  const nameOnly = (h: string) => h.replace(/:\d+$/, '')
  const known =
    scheme === 'https' || scheme === 'http'
      ? hosts.find((h) => h.host === rawHost)
      : hosts.find((h) => nameOnly(h.host) === nameOnly(rawHost))
  if (!known) return null
  let path = m[5].replace(/\.git$/i, '')
  // GitLab's SSH addresses on some servers, and https on a GitLab under a path, aren't handled: owner/name only.
  if (known.kind === 'gitlab' && scheme === 'ssh') path = path.replace(/^\//, '')
  const parts = path.split('/')
  const segment = /^[A-Za-z0-9_.-]+$/
  if (parts.some((p) => !segment.test(p) || p === '.' || p === '..')) return null
  if (known.kind === 'gitlab' ? parts.length < 2 : parts.length !== 2) return null
  const name = parts.pop()!
  return { kind: known.kind, host: known.host, owner: parts.join('/'), name }
}

/** Where a kind of host has its REST API. `origin` replaces https://<host> (a test double's address). */
export function apiBaseFor(kind: HostKind, host: string, origin?: string): string {
  const o = (origin ?? `https://${host}`).replace(/\/+$/, '')
  switch (kind) {
    case 'gitlab':
      return `${o}/api/v4`
    case 'gitea':
      return `${o}/api/v1`
    case 'bitbucket':
      return origin ? `${o}/2.0` : 'https://api.bitbucket.org/2.0'
    default:
      return host === GITHUB_HOST && !origin ? 'https://api.github.com' : `${o}/api/v3`
  }
}

/**
 * A server address as typed (https://gitlab.example.com/, gitlab.example.com:8443) → its host
 * (lower case, with a port if one was given). Only https: the token goes with every request.
 */
export function normalizeServer(input: string, kind: Exclude<HostKind, 'github'>): string {
  if (kind === 'bitbucket') return BITBUCKET_HOST
  let text = String(input ?? '').trim()
  if (!text) throw new Error(`Enter the server’s address, like ${kind === 'gitlab' ? 'gitlab.com' : 'codeberg.org'}.`)
  if (/^http:\/\//i.test(text)) throw new Error('Use an https:// address: the token is sent with every request.')
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `https://${text}`
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new Error(`“${input}” isn’t a server address.`)
  }
  if (url.protocol !== 'https:') throw new Error('Use an https:// address.')
  if (url.username || url.password || url.search || url.hash || !/^\/?$/.test(url.pathname)) {
    throw new Error('Enter just the server’s address, like gitlab.example.com (DiffStation doesn’t support a server under a path).')
  }
  const host = url.host.toLowerCase()
  if (host === GITHUB_HOST || host.endsWith('.github.com')) throw new Error('That’s GitHub: sign in to GitHub above instead.')
  if (host === BITBUCKET_HOST || host === 'api.bitbucket.org') throw new Error('That’s Bitbucket: choose Bitbucket Cloud instead.')
  const publicKind = PUBLIC_HOSTS.find((h) => h.host === host)?.kind
  if (publicKind && publicKind !== kind) throw new Error(`${host} runs ${KIND_LABEL[publicKind]}: choose that instead.`)
  return host
}
