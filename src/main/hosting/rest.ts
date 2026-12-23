// A small REST client for GitLab, Gitea / Forgejo and Bitbucket Cloud (GitHub has its own in
// github/client.ts). No Electron import: the desktop app passes Electron's net.fetch, the browser
// preview the global fetch.

export type Fetch = (url: string, init: { method?: string; headers: Record<string, string>; body?: string }) => Promise<Response>

export interface RestClient {
  readonly host: string
  readonly base: string
  get<T>(path: string): Promise<T>
  /** One page, with the next page's address (from a Link header) if there is one. */
  page<T>(path: string): Promise<{ data: T; next: string | null }>
  post<T>(path: string, body: unknown): Promise<T>
}

export interface RestOptions {
  host: string
  /** The API's address, e.g. https://gitlab.com/api/v4. */
  base: string
  /** The service's name for messages: GitLab, Gitea, Bitbucket. */
  label: string
  /** The Authorization header's value. */
  auth: string
  fetch: Fetch
}

/** HTTP status and the service's own explanation, for callers that tell cases apart (404, 403…). */
export class RestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly detail: string
  ) {
    super(message)
  }
}

async function detailOf(res: Response): Promise<string> {
  try {
    const text = await res.text()
    try {
      const body = JSON.parse(text) as Record<string, unknown>
      // GitLab: message (a string, or field → errors) or error; Gitea: message; Bitbucket: error.message.
      const m = body.message ?? body.error ?? body.errors
      if (typeof m === 'string') return m
      if (m && typeof m === 'object') {
        const inner = (m as { message?: unknown }).message
        if (typeof inner === 'string') return inner
        return Object.entries(m as Record<string, unknown>)
          .map(([k, v]) => `${k} ${Array.isArray(v) ? v.join(', ') : String(v)}`)
          .join('; ')
      }
      return ''
    } catch {
      return text.length < 200 ? text.trim() : ''
    }
  } catch {
    return ''
  }
}

export function createRestClient(opts: RestOptions): RestClient {
  const base = opts.base.replace(/\/+$/, '')
  const { host, label } = opts

  async function request<T>(method: string, pathOrUrl: string, body?: unknown): Promise<{ data: T; next: string | null }> {
    const url = pathOrUrl.startsWith('/') ? base + pathOrUrl : pathOrUrl
    // Page links come from the server: never send the token anywhere else.
    if (!url.startsWith(base + '/')) throw new Error(`Refusing to send the ${label} token to another address`)
    let res: Response
    try {
      res = await opts.fetch(url, {
        method,
        headers: {
          Accept: 'application/json',
          Authorization: opts.auth,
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
    const path = url.slice(base.length).split('?')[0]
    if (!res.ok) {
      const detail = await detailOf(res)
      if (res.status === 401) {
        throw new RestError(
          `Your sign-in to ${host} is no longer valid (the token may have expired or been revoked). Sign out and sign in again with a new token.`,
          401,
          detail
        )
      }
      if (res.status === 429) throw new RestError(`${label}’s rate limit was reached. Try again in a few minutes.`, 429, detail)
      if (res.status === 404) {
        throw new RestError(
          `${label} could not find ${path}. The repository may be private to an account your sign-in cannot see.`,
          404,
          detail
        )
      }
      if (res.status === 403) {
        throw new RestError(
          `${label} refused ${path}${detail ? ` (${detail})` : ''}. The token may lack a permission DiffStation needs.`,
          403,
          detail
        )
      }
      throw new RestError(detail ? `${label}: ${detail}` : `${label} returned HTTP ${res.status} for ${path}`, res.status, detail)
    }
    const next = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get('link') ?? '')?.[1] ?? null
    let data: T
    try {
      data = (await res.json()) as T
    } catch {
      throw new Error(`${host} didn’t answer like ${label}’s API (${path}). Check the server address.`)
    }
    return { data, next }
  }

  return {
    host,
    base,
    get: async <T>(path: string) => (await request<T>('GET', path)).data,
    page: <T>(path: string) => request<T>('GET', path),
    post: async <T>(path: string, body: unknown) => (await request<T>('POST', path, body)).data
  }
}

/** Every page of a list endpoint that pages with Link headers (GitLab, Gitea), up to maxPages. */
export async function getAllLinked<T>(client: RestClient, path: string, maxPages = 10): Promise<T[]> {
  const items: T[] = []
  let next: string | null = path
  for (let page = 0; next && page < maxPages; page++) {
    const res: { data: T[]; next: string | null } = await client.page<T[]>(next)
    items.push(...res.data)
    next = res.next
  }
  return items
}

export const isStatus = (e: unknown, status: number) => e instanceof RestError && e.status === status
