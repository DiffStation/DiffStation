// GitHub sign-in with the OAuth Device Flow, and secure storage of the token.
// https://docs.github.com/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps#device-flow
// A GitHub Enterprise Server account is added with a personal access token instead (Device Flow
// there needs an OAuth App registered on that server); it is stored the same way, in its own file.
import { app, net, safeStorage } from 'electron'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import type { DeviceCodeInfo, GitHubAccount } from '../../shared/api'
import { setAuthEnv } from '../git/exec'
import { createGitHubClient, fetchAccount, verifyEnterpriseToken, type GitHubClient } from './client'
import { GITHUB_HOST, setEnterpriseHost } from './hosts'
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
let enterprise: Session | null = null
let pending: PendingSignIn | null = null

const storeFile = () => join(app.getPath('userData'), 'github-account.json')
const enterpriseFile = () => join(app.getPath('userData'), 'github-enterprise-account.json')
/** For testing against a stand-in server: the enterprise API address to use instead of https://<host>/api/v3.
 *  Development only: an installed app never sends the token anywhere but the server itself. */
const enterpriseApiOverride = () => (app.isPackaged ? undefined : process.env.GITDESK_GHE_API_URL?.trim() || undefined)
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

// Electron's network stack: the system proxy and certificates (a company's own CA included).
const netFetch = (url: string, init: Parameters<typeof net.fetch>[1]) => net.fetch(url, init)

/** A github.com API client for a token. */
const clientFor = (token: string, login: string) => createGitHubClient({ token, login, fetch: netFetch })

/** The API client of the account signed in to a host (default github.com), or null. */
export function githubClient(host: string = GITHUB_HOST): GitHubClient | null {
  if (host === GITHUB_HOST) return session ? clientFor(session.token, session.account.login) : null
  if (enterprise && enterprise.account.host === host) {
    return createGitHubClient({
      token: enterprise.token,
      login: enterprise.account.login,
      fetch: netFetch,
      host,
      apiBase: enterpriseApiOverride()
    })
  }
  return null
}

/** Give Git each token as an auth header for its own host only (https://<host>/), via environment config. */
function applyGitAuth(): void {
  const entries = [session, enterprise].filter((x): x is Session => !!x)
  const env: Record<string, string> = {}
  entries.forEach((s, i) => {
    const basic = Buffer.from(`${s.account.login}:${s.token}`).toString('base64')
    env[`GIT_CONFIG_KEY_${i}`] = `http.https://${s.account.host}/.extraheader`
    env[`GIT_CONFIG_VALUE_${i}`] = `Authorization: Basic ${basic}`
  })
  if (entries.length) env.GIT_CONFIG_COUNT = String(entries.length)
  setAuthEnv(env)
  setEnterpriseHost(enterprise?.account.host ?? null)
}

async function persistTo(file: string, s: Session | null): Promise<void> {
  if (!s || !canStoreSecurely()) {
    await fs.rm(file, { force: true })
    return
  }
  const data = { version: 1, account: s.account, token: safeStorage.encryptString(s.token).toString('base64') }
  await fs.mkdir(app.getPath('userData'), { recursive: true })
  await fs.writeFile(file, JSON.stringify(data, null, 2), { mode: 0o600 })
}

const persist = () => persistTo(storeFile(), session)

async function loadFrom(file: string, host: string | null): Promise<Session | null> {
  try {
    const data = JSON.parse(await fs.readFile(file, 'utf8'))
    if (!canStoreSecurely() || !data?.account || typeof data.token !== 'string') return null
    const account = { ...(data.account as GitHubAccount) }
    // Saved before accounts had a host: github.com.
    account.host = typeof account.host === 'string' && account.host ? account.host : (host ?? GITHUB_HOST)
    if (host === GITHUB_HOST && account.host !== GITHUB_HOST) return null
    return { account, token: safeStorage.decryptString(Buffer.from(data.token, 'base64')) }
  } catch {
    return null
  }
}

/** Restore the saved accounts at startup. Never throws: a broken file just means "signed out". */
export async function loadAccount(): Promise<void> {
  session = await loadFrom(storeFile(), GITHUB_HOST)
  enterprise = await loadFrom(enterpriseFile(), null)
  if (enterprise?.account.host === GITHUB_HOST) enterprise = null
  applyGitAuth()
}

export function getEnterpriseAccount(): GitHubAccount | null {
  return enterprise?.account ?? null
}

/** Sign in to a GitHub Enterprise Server with a personal access token (replaces an earlier one). */
export async function signInEnterprise(server: string, token: string): Promise<GitHubAccount> {
  const found = await verifyEnterpriseToken(server, token, netFetch, enterpriseApiOverride())
  const account: GitHubAccount = { ...found, remembered: canStoreSecurely() }
  enterprise = { account, token: String(token).trim() }
  applyGitAuth()
  await persistTo(enterpriseFile(), enterprise)
  return account
}

export async function signOutEnterprise(): Promise<void> {
  enterprise = null
  applyGitAuth()
  await persistTo(enterpriseFile(), null)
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
  const account: GitHubAccount = { ...(await fetchAccount(clientFor(token, ''))), remembered: canStoreSecurely() }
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
