// Plain Git servers: a company's own server, a self-hosted one, anything DiffStation has no API for.
// Git signs in to each over http(s) with a user name and a password or token. This part checks what
// the user typed; keeping the logins is the host's part (hosting/serverStore.ts in the desktop app,
// memory in the browser preview). No Electron import.
import type { GitServerLogin, GitServerRequest } from '../../shared/api'
import type { GitCredential } from './credentials'

export interface GitServerSession {
  login: GitServerLogin
  password: string
}

/**
 * A server address as typed → the address its sign-in is for (scheme, host, port and path, ending in "/").
 * https is assumed; plain http only when typed out.
 */
export function normalizeGitServer(input: string): { url: string; host: string; insecure: boolean } {
  let text = String(input ?? '').trim()
  if (!text) throw new Error('Enter the server’s address, like git.example.com.')
  if (/^git@|^ssh:\/\//i.test(text)) {
    throw new Error('That’s an SSH address: SSH signs in with a key, not a password. Add a key under SSH keys below.')
  }
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `https://${text}`
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new Error(`“${input}” isn’t a server address.`)
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('Use an https:// address.')
  if (url.username || url.password) throw new Error('Enter the user name in its own box, not in the address.')
  if (url.search || url.hash) throw new Error('Enter just the server’s address, without ? or #.')
  if (!url.hostname) throw new Error(`“${input}” isn’t a server address.`)
  // A repository's address is fine: the sign-in then covers that repository only, so keep the path
  // up to the last "/" for a folder, or the whole path for a repository (…/name.git).
  let path = url.pathname.replace(/\/+$/, '')
  path = path ? `${path}/` : '/'
  return { url: `${url.protocol}//${url.host.toLowerCase()}${path}`, host: url.host.toLowerCase(), insecure: url.protocol === 'http:' }
}

/** Check a sign-in as typed: the session to keep, or an error that says what to fix. */
export function gitServerSession(req: GitServerRequest, remembered: boolean): GitServerSession {
  if (!req || typeof req !== 'object') throw new Error('Enter the server’s address, user name and password.')
  const { url, host, insecure } = normalizeGitServer(req.server)
  const username = String(req.username ?? '').trim()
  const password = String(req.password ?? '')
  if (!username) throw new Error('Enter your user name on the server.')
  if (/[:\s]/.test(username)) throw new Error('A user name has no spaces or “:”.')
  if (!password) throw new Error('Enter your password or an access token.')
  if (/[\r\n]/.test(password)) throw new Error('A password has no line breaks: check that you copied just the password or token.')
  return { login: { url, host, username, insecure, remembered }, password }
}

/** The sign-in Git sends for a server. */
export const serverCredential = (s: GitServerSession): GitCredential => ({
  host: s.login.host,
  user: s.login.username,
  token: s.password,
  url: s.login.url
})

/** Keep sessions with one per address, the newest last. */
export const withSession = (list: GitServerSession[], s: GitServerSession) => [...list.filter((x) => x.login.url !== s.login.url), s]
