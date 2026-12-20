// Accounts on GitLab, Gitea / Forgejo and Bitbucket Cloud: checking a token, and the provider for a
// signed-in account. Storing them is the host's part (hosting/store.ts in the desktop app, memory in the
// browser preview). No Electron import.
import type { HostAccount, HostKind, HostSignInRequest } from '../../shared/api'
import { KIND_LABEL } from '../../shared/hosting'
import { bitbucketAccount, bitbucketProvider } from './bitbucket'
import { giteaAccount, giteaProvider } from './gitea'
import { gitlabAccount, gitlabProvider } from './gitlab'
import { apiBaseFor, normalizeServer } from './hosts'
import type { HostProvider } from './provider'
import { createRestClient, isStatus, type Fetch, type RestClient } from './rest'

export type OtherKind = Exclude<HostKind, 'github'>

export interface HostSession {
  account: HostAccount
  token: string
  /** Bitbucket: the Atlassian account email the API calls sign in with. */
  email?: string
}

const KINDS: OtherKind[] = ['gitlab', 'gitea', 'bitbucket']
export const isOtherKind = (k: unknown): k is OtherKind => KINDS.includes(k as OtherKind)

function authHeader(kind: OtherKind, token: string, email?: string): string {
  if (kind === 'gitlab') return `Bearer ${token}`
  if (kind === 'gitea') return `token ${token}`
  return `Basic ${Buffer.from(`${email ?? ''}:${token}`).toString('base64')}`
}

function clientFor(kind: OtherKind, host: string, token: string, fetch: Fetch, origin?: string, email?: string): RestClient {
  return createRestClient({ host, base: apiBaseFor(kind, host, origin), label: KIND_LABEL[kind], auth: authHeader(kind, token, email), fetch })
}

export function providerFor(s: HostSession, fetch: Fetch, origin?: string): HostProvider {
  const { kind, host, login } = s.account
  const client = clientFor(kind, host, s.token, fetch, origin, s.email)
  if (kind === 'gitlab') return gitlabProvider(client, login)
  if (kind === 'gitea') return giteaProvider(client, login)
  return bitbucketProvider(client, login)
}

/** The user name and password Git sends over https for a session. */
export const gitCredentials = (s: HostSession) => ({ host: s.account.host, user: s.account.login, token: s.token })

/**
 * Check a token with the server: the session to keep, or an error that says what to fix.
 * `origin` replaces https://<host> for testing against a stand-in server.
 */
export async function verifyHostToken(req: HostSignInRequest, fetch: Fetch, origin?: string): Promise<HostSession> {
  if (!req || !isOtherKind(req.kind)) throw new Error('Choose GitLab, Gitea or Bitbucket.')
  const kind = req.kind
  const host = normalizeServer(req.server, kind)
  const token = String(req.token ?? '').trim()
  if (!token) throw new Error(kind === 'bitbucket' ? 'Paste an API token.' : 'Paste an access token.')
  if (/\s/.test(token)) throw new Error('A token has no spaces: check that you copied just the token.')
  const email = kind === 'bitbucket' ? String(req.email ?? '').trim() : undefined
  if (kind === 'bitbucket' && !/^[^\s@]+@[^\s@]+$/.test(email ?? '')) {
    throw new Error('Enter the email address of your Atlassian account: Bitbucket API tokens sign in with it.')
  }
  const client = clientFor(kind, host, token, fetch, origin, email)
  try {
    const found = kind === 'gitlab' ? await gitlabAccount(client) : kind === 'gitea' ? await giteaAccount(client) : await bitbucketAccount(client)
    return { account: { ...found, kind, host, remembered: false }, token, ...(email ? { email } : {}) }
  } catch (e) {
    if (isStatus(e, 401) || isStatus(e, 403)) {
      throw new Error(
        kind === 'bitbucket'
          ? 'Bitbucket didn’t accept the email and API token. Check both, and that the token has the scopes listed.'
          : `${host} didn’t accept the token. Check that you copied all of it, that it hasn’t expired and that it has the permissions listed.`
      )
    }
    if (isStatus(e, 404)) throw new Error(`${host} doesn’t look like a ${KIND_LABEL[kind]} server (there is no API at ${apiBaseFor(kind, host, origin)}).`)
    throw e
  }
}
