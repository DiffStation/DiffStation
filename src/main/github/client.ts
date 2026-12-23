// A small GitHub REST client. No Electron import: the desktop app passes Electron's net.fetch and the
// signed-in token; the browser preview passes the global fetch (and, for testing, another API address).

import type { GitHubAccount } from '../../shared/api'
import { apiBaseFor, GITHUB_HOST, normalizeHost } from './hosts'

export interface GitHubClient {
  /** github.com or a GitHub Enterprise Server host. */
  readonly host: string
  /** The signed-in user's login. */
  readonly login: string
  get<T>(path: string): Promise<T>
  /** Every page of a list endpoint (up to maxPages pages). */
  getAll<T>(path: string, maxPages?: number): Promise<T[]>
  post<T>(path: string, body: unknown): Promise<T>
}

type Fetch = (url: string, init: { method?: string; headers: Record<string, string>; body?: string }) => Promise<Response>

export const GITHUB_API = 'https://api.github.com'
export { GITHUB_HOST }

/** GitHub's own explanation of a failed request, e.g. "A pull request already exists for octo:feature." */
async function failure(res: Response, path: string, host: string): Promise<Error> {
  let detail = ''
  try {
    const body = (await res.json()) as { message?: string; errors?: { message?: string; code?: string; field?: string }[] }
    const extra = (body.errors ?? []).map((e) => e.message ?? [e.field, e.code].filter(Boolean).join(' ')).filter(Boolean)
    detail = [body.message, ...extra].filter(Boolean).join(': ')
  } catch {
    // Not JSON.
  }
  if (res.status === 401) {
    return new Error(
      host === GITHUB_HOST
        ? 'Your GitHub sign-in is no longer valid. Sign out and sign in again.'
        : `Your sign-in to ${host} is no longer valid (the token may have expired or been revoked). Sign out and sign in again with a new token.`
    )
  }
  if (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0') {
    return new Error('GitHub’s rate limit was reached. Try again in a few minutes.')
  }
  if (res.status === 404) {
    return new Error(
      `GitHub could not find ${path.split('?')[0]}. The repository may be private to an account or organization your sign-in cannot see.`
    )
  }
  return new Error(detail ? `GitHub: ${detail}` : `GitHub API returned HTTP ${res.status} for ${path.split('?')[0]}`)
}

export function createGitHubClient(opts: { token: string; login: string; fetch: Fetch; host?: string; apiBase?: string }): GitHubClient {
  const host = opts.host ?? GITHUB_HOST
  const base = (opts.apiBase ?? apiBaseFor(host)).replace(/\/+$/, '')

  async function request<T>(method: string, pathOrUrl: string, body?: unknown): Promise<{ data: T; next: string | null }> {
    const url = pathOrUrl.startsWith('/') ? base + pathOrUrl : pathOrUrl
    // Page links come from GitHub's Link header: never send the token anywhere else.
    if (!url.startsWith(base + '/')) throw new Error('Refusing to send the GitHub token to another host')
    let res: Response
    try {
      res = await opts.fetch(url, {
        method,
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${opts.token}`,
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'DiffStation',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
      })
    } catch (e) {
      const cause = (e as { cause?: { code?: string; message?: string } }).cause
      const why = cause?.code ?? cause?.message ?? (e instanceof Error ? e.message : String(e))
      throw new Error(`Couldn’t reach ${host} (${why}). Check the address and your connection.`)
    }
    if (!res.ok) throw await failure(res, url.slice(base.length), host)
    const next = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get('link') ?? '')?.[1] ?? null
    let data: T
    try {
      data = (await res.json()) as T
    } catch {
      throw new Error(`${host} didn’t answer like GitHub’s API (${url.slice(base.length).split('?')[0]}). Check the server address.`)
    }
    return { data, next }
  }

  return {
    host,
    login: opts.login,
    get: async <T>(path: string) => (await request<T>('GET', path)).data,
    async getAll<T>(path: string, maxPages = 20) {
      const items: T[] = []
      let next: string | null = path
      for (let page = 0; next && page < maxPages; page++) {
        const res: { data: T[]; next: string | null } = await request<T[]>('GET', next)
        items.push(...res.data)
        next = res.next
      }
      return items
    },
    post: async <T>(path: string, body: unknown) => (await request<T>('POST', path, body)).data
  }
}

/** The account a token belongs to (and its primary verified email, if GitHub shares it). */
export async function fetchAccount(client: GitHubClient): Promise<Omit<GitHubAccount, 'remembered'>> {
  const user = await client.get<{ id: number; login: string; name: string | null; avatar_url: string }>('/user')
  let email: string | null = null
  try {
    const emails = await client.get<{ email: string; primary: boolean; verified: boolean }[]>('/user/emails')
    email = emails.find((e) => e.primary && e.verified)?.email ?? null
  } catch {
    // Optional: the email is only used to suggest a commit identity.
  }
  return { host: client.host, id: user.id, login: user.login, name: user.name || user.login, email, avatarUrl: user.avatar_url }
}

/**
 * Check a personal access token against a GitHub Enterprise Server: the account it belongs to,
 * or an error that says what to fix.
 */
export async function verifyEnterpriseToken(
  server: string,
  token: string,
  fetch: Fetch,
  apiBase?: string
): Promise<Omit<GitHubAccount, 'remembered'>> {
  const host = normalizeHost(server)
  const t = String(token ?? '').trim()
  if (!t) throw new Error('Paste a personal access token.')
  if (/\s/.test(t)) throw new Error('A token has no spaces: check that you copied just the token.')
  const client = createGitHubClient({ token: t, login: '', fetch, host, apiBase })
  try {
    return await fetchAccount(client)
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    if (/no longer valid/.test(message)) {
      throw new Error(`${host} didn’t accept the token. Check that you copied all of it and that it hasn’t expired.`)
    }
    if (/could not find/i.test(message)) {
      throw new Error(`${host} doesn’t look like a GitHub Enterprise Server (there is no API at ${apiBase ?? apiBaseFor(host)}).`)
    }
    throw e
  }
}
