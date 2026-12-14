// GitHub sign-in with the OAuth Device Flow, and secure storage of the token.
// https://docs.github.com/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps#device-flow
import { app, net, safeStorage } from 'electron'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import type { DeviceCodeInfo, GitHubAccount } from '../../shared/api'
import { setAuthEnv } from '../git/exec'
import { GITHUB_CLIENT_ID, GITHUB_SCOPES } from './config'

interface Session {
  account: GitHubAccount
  token: string
}

interface PendingSignIn {
  deviceCode: string
  interval: number
  expiresAt: number
  cancelled: boolean
}

let session: Session | null = null
let pending: PendingSignIn | null = null

const storeFile = () => join(app.getPath('userData'), 'github-account.json')
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function clientId(): string {
  const id = process.env.GITDESK_GITHUB_CLIENT_ID || GITHUB_CLIENT_ID
  if (!id) {
    throw new Error(
      'GitHub sign-in is not configured yet. Register an OAuth App and set GITHUB_CLIENT_ID in src/main/github/config.ts (see docs/GITHUB_OAUTH.md).'
    )
  }
  return id
}

/** Encryption is only trusted when backed by the OS keychain (DPAPI, Keychain, libsecret/kwallet). */
function canStoreSecurely(): boolean {
  if (!safeStorage.isEncryptionAvailable()) return false
  if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text') return false
  return true
}

async function postForm(url: string, body: Record<string, string>): Promise<Record<string, unknown>> {
  const res = await net.fetch(url, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString()
  })
  if (!res.ok) throw new Error(`GitHub returned HTTP ${res.status}`)
  return (await res.json()) as Record<string, unknown>
}

const API_ORIGIN = 'https://api.github.com'

/** GET a GitHub API path (or a full api.github.com URL from a Link header) and return the JSON and next-page URL. */
async function githubGet<T>(pathOrUrl: string, token: string): Promise<{ data: T; next: string | null }> {
  const url = pathOrUrl.startsWith('/') ? API_ORIGIN + pathOrUrl : pathOrUrl
  if (!url.startsWith(API_ORIGIN + '/')) throw new Error('Refusing to send the GitHub token to another host')
  const res = await net.fetch(url, {
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'GitDesk'
    }
  })
  if (res.status === 401) throw new Error('Your GitHub sign-in is no longer valid. Sign out and sign in again.')
  if (!res.ok) throw new Error(`GitHub API returned HTTP ${res.status} for ${new URL(url).pathname}`)
  const next = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get('link') ?? '')?.[1] ?? null
  return { data: (await res.json()) as T, next }
}

export async function githubApi<T>(path: string, token: string): Promise<T> {
  return (await githubGet<T>(path, token)).data
}

/** GET every page of a list endpoint (up to maxPages × per_page items) with the signed-in token. */
export async function githubGetAll<T>(path: string, maxPages = 20): Promise<T[]> {
  if (!session) throw new Error('Sign in to GitHub first')
  const items: T[] = []
  let next: string | null = path
  for (let page = 0; next && page < maxPages; page++) {
    const res: { data: T[]; next: string | null } = await githubGet<T[]>(next, session.token)
    items.push(...res.data)
    next = res.next
  }
  return items
}

/** Give Git the token as an auth header for https://github.com/ only, via environment config. */
function applyGitAuth(): void {
  if (!session) {
    setAuthEnv({})
    return
  }
  const basic = Buffer.from(`${session.account.login}:${session.token}`).toString('base64')
  setAuthEnv({
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
    GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`
  })
}

async function persist(): Promise<void> {
  if (!session || !canStoreSecurely()) {
    await fs.rm(storeFile(), { force: true })
    return
  }
  const data = {
    version: 1,
    account: session.account,
    token: safeStorage.encryptString(session.token).toString('base64')
  }
  await fs.mkdir(app.getPath('userData'), { recursive: true })
  await fs.writeFile(storeFile(), JSON.stringify(data, null, 2), { mode: 0o600 })
}

/** Restore the saved account at startup. Never throws: a broken file just means "signed out". */
export async function loadAccount(): Promise<void> {
  try {
    const data = JSON.parse(await fs.readFile(storeFile(), 'utf8'))
    if (!canStoreSecurely() || !data?.account || typeof data.token !== 'string') return
    session = {
      account: data.account as GitHubAccount,
      token: safeStorage.decryptString(Buffer.from(data.token, 'base64'))
    }
  } catch {
    session = null
  }
  applyGitAuth()
}

export function getAccount(): GitHubAccount | null {
  return session?.account ?? null
}

export async function startSignIn(): Promise<DeviceCodeInfo> {
  cancelSignIn()
  const r = await postForm('https://github.com/login/device/code', {
    client_id: clientId(),
    scope: GITHUB_SCOPES
  })
  if (typeof r.device_code !== 'string' || typeof r.user_code !== 'string') {
    throw new Error(String(r.error_description ?? r.error ?? 'Could not start GitHub sign-in'))
  }
  const expiresIn = Number(r.expires_in) || 900
  pending = {
    deviceCode: r.device_code,
    interval: Number(r.interval) || 5,
    expiresAt: Date.now() + expiresIn * 1000,
    cancelled: false
  }
  return {
    userCode: r.user_code,
    verificationUri: String(r.verification_uri ?? 'https://github.com/login/device'),
    expiresIn
  }
}

/** Poll GitHub until the user approves the code in the browser (or it expires / is cancelled). */
export async function waitForSignIn(): Promise<GitHubAccount> {
  const p = pending
  if (!p) throw new Error('No GitHub sign-in is in progress')

  for (;;) {
    await sleep(p.interval * 1000)
    if (p.cancelled) throw new Error('Sign-in cancelled')
    if (Date.now() > p.expiresAt) throw new Error('The sign-in code expired. Please try again.')

    const r = await postForm('https://github.com/login/oauth/access_token', {
      client_id: clientId(),
      device_code: p.deviceCode,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code'
    })
    if (p.cancelled) throw new Error('Sign-in cancelled')

    if (typeof r.access_token === 'string') {
      if (pending === p) pending = null
      return finishSignIn(r.access_token)
    }
    switch (r.error) {
      case 'authorization_pending':
        continue
      case 'slow_down':
        p.interval = Number(r.interval) || p.interval + 5
        continue
      case 'access_denied':
        throw new Error('Sign-in was denied on GitHub.')
      case 'expired_token':
        throw new Error('The sign-in code expired. Please try again.')
      default:
        throw new Error(String(r.error_description ?? r.error ?? 'GitHub sign-in failed'))
    }
  }
}

async function finishSignIn(token: string): Promise<GitHubAccount> {
  const user = await githubApi<{ id: number; login: string; name: string | null; avatar_url: string }>(
    '/user',
    token
  )
  let email: string | null = null
  try {
    const emails = await githubApi<{ email: string; primary: boolean; verified: boolean }[]>('/user/emails', token)
    email = emails.find((e) => e.primary && e.verified)?.email ?? null
  } catch {
    // Optional: the email is only used to suggest a commit identity.
  }
  const account: GitHubAccount = {
    id: user.id,
    login: user.login,
    name: user.name || user.login,
    email,
    avatarUrl: user.avatar_url,
    remembered: canStoreSecurely()
  }
  session = { account, token }
  applyGitAuth()
  await persist()
  return account
}

export function cancelSignIn(): void {
  if (pending) pending.cancelled = true
  pending = null
}

export async function signOut(): Promise<void> {
  cancelSignIn()
  session = null
  applyGitAuth()
  await persist()
}
