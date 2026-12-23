// The GitHub hosts DiffStation knows: github.com, and a GitHub Enterprise Server once the user signs
// in to one. No Electron import (the browser preview uses it too).

export const GITHUB_HOST = 'github.com'

let enterprise: string | null = null

/** The signed-in GitHub Enterprise Server host (e.g. github.example.com), or null. */
export function enterpriseHost(): string | null {
  return enterprise
}

export function setEnterpriseHost(host: string | null): void {
  enterprise = host
}

export function githubHosts(): string[] {
  return enterprise ? [GITHUB_HOST, enterprise] : [GITHUB_HOST]
}

/**
 * A server address as typed (https://github.example.com/, github.example.com:8443) → its host
 * (lower case, with a port if one was given). Only https is accepted: the token goes with every request.
 */
export function normalizeHost(input: string): string {
  let text = String(input ?? '').trim()
  if (!text) throw new Error('Enter the server’s address, like github.example.com.')
  if (/^http:\/\//i.test(text)) throw new Error('Use an https:// address: the token is sent with every request.')
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `https://${text}`
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new Error(`“${input}” isn’t a server address.`)
  }
  if (url.protocol !== 'https:') throw new Error('Use an https:// address.')
  if (url.username || url.password || url.search || url.hash || !/^\/?(api\/v3\/?)?$/.test(url.pathname)) {
    throw new Error('Enter just the server’s address, like github.example.com.')
  }
  const host = url.host.toLowerCase()
  if (host === GITHUB_HOST || host === 'www.github.com' || host === 'api.github.com') {
    throw new Error('That’s github.com: sign in to GitHub above instead.')
  }
  return host
}

/** The REST API address of a host. */
export function apiBaseFor(host: string): string {
  return host === GITHUB_HOST ? 'https://api.github.com' : `https://${host}/api/v3`
}

/** The page where a user creates a personal access token with the scopes DiffStation needs. */
export function newTokenUrl(host: string): string {
  return `https://${host}/settings/tokens/new?description=DiffStation&scopes=repo,workflow,read:org,user:email`
}

/** host, owner and name from a remote URL (https, ssh or scp-like) on a known GitHub host; null otherwise. */
export function parseGitHubUrl(url: string, hosts = githubHosts()): { host: string; owner: string; name: string } | null {
  const m =
    /^(?:(https?):\/\/(?:[^@/]+@)?|(ssh):\/\/(?:[^@/]+@)?|(git):\/\/|(?:[^@/:]+@)?)([A-Za-z0-9.-]+(?::\d+)?)[:/]([A-Za-z0-9_.-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/i.exec(
      url.trim()
    )
  if (!m || m[6] === '.' || m[6] === '..') return null
  const scheme = (m[1] ?? m[2] ?? m[3] ?? 'scp').toLowerCase()
  let host = m[4].toLowerCase()
  // An scp-like address (git@host:owner/name) has no port: what follows ":" is the path.
  if (scheme === 'scp' && /:\d+$/.test(host)) return null
  // SSH ports aren't the web server's: compare host names only.
  const nameOnly = (h: string) => h.replace(/:\d+$/, '')
  const known =
    scheme === 'https' || scheme === 'http'
      ? hosts.find((h) => h === host)
      : hosts.find((h) => nameOnly(h) === nameOnly(host))
  if (!known) return null
  host = known
  return { host, owner: m[5], name: m[6] }
}
