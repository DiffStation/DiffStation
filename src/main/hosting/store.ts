// The desktop app's GitLab, Gitea / Forgejo and Bitbucket accounts: one per host, kept with their tokens
// encrypted by the OS keychain (like the GitHub accounts, see github/auth.ts), and given to Git for
// their hosts.
import { app, net, safeStorage } from 'electron'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import type { HostAccount, HostKind, HostSignInRequest } from '../../shared/api'
import { setGitCredentials } from '../git/credentials'
import { canStoreSecurely } from '../github/auth'
import { gitCredentials, isOtherKind, providerFor, verifyHostToken, type HostSession } from './accounts'
import { setSignedInHosts } from './hosts'
import type { HostProvider } from './provider'

let sessions: HostSession[] = []

const storeFile = () => join(app.getPath('userData'), 'host-accounts.json')
/** For testing against a stand-in server: the address to use instead of https://<host>.
 *  Development only: an installed app never sends a token anywhere but the server itself. */
const apiOrigin = () => (app.isPackaged ? undefined : process.env.DIFFSTATION_HOST_API_URL?.trim() || undefined)
const netFetch = (url: string, init: Parameters<typeof net.fetch>[1]) => net.fetch(url, init)

function apply(): void {
  setGitCredentials('hosts', sessions.map(gitCredentials))
  setSignedInHosts(sessions.map((s) => ({ host: s.account.host, kind: s.account.kind })))
}

async function persist(): Promise<void> {
  const file = storeFile()
  if (!sessions.length || !canStoreSecurely()) {
    await fs.rm(file, { force: true })
    return
  }
  const data = {
    version: 1,
    accounts: sessions.map((s) => ({
      account: s.account,
      token: safeStorage.encryptString(s.token).toString('base64'),
      ...(s.email ? { email: s.email } : {})
    }))
  }
  await fs.mkdir(app.getPath('userData'), { recursive: true })
  await fs.writeFile(file, JSON.stringify(data, null, 2), { mode: 0o600 })
}

/** Restore the saved accounts at startup. Never throws: a broken file just means "signed out". */
export async function loadHostAccounts(): Promise<void> {
  sessions = []
  try {
    const data = JSON.parse(await fs.readFile(storeFile(), 'utf8'))
    if (canStoreSecurely() && Array.isArray(data?.accounts)) {
      for (const a of data.accounts) {
        try {
          if (!isOtherKind(a?.account?.kind) || typeof a.account.host !== 'string' || typeof a.token !== 'string') continue
          const token = safeStorage.decryptString(Buffer.from(a.token, 'base64'))
          sessions.push({ account: a.account as HostAccount, token, ...(typeof a.email === 'string' ? { email: a.email } : {}) })
        } catch {
          // One account that can't be read doesn't sign out the others.
        }
      }
    }
  } catch {
    // No file yet.
  }
  apply()
}

export const hostAccounts = (): HostAccount[] => sessions.map((s) => s.account)

export async function hostSignIn(req: HostSignInRequest): Promise<HostAccount> {
  const s = await verifyHostToken(req, netFetch, apiOrigin())
  s.account.remembered = canStoreSecurely()
  sessions = [...sessions.filter((x) => x.account.host !== s.account.host), s]
  apply()
  await persist()
  return s.account
}

export async function hostSignOut(kind: HostKind, host: string): Promise<void> {
  sessions = sessions.filter((s) => !(s.account.kind === kind && s.account.host === host))
  apply()
  await persist()
}

export function hostProvider(kind: HostKind, host: string): HostProvider | null {
  const s = sessions.find((x) => x.account.kind === kind && x.account.host === host)
  return s ? providerFor(s, netFetch, apiOrigin()) : null
}

export const allHostProviders = (): HostProvider[] => sessions.map((s) => providerFor(s, netFetch, apiOrigin()))
