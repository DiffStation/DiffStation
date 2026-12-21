// The desktop app's plain Git server sign-ins (see git/servers.ts), kept with their passwords encrypted
// by the OS keychain like the accounts (hosting/store.ts), and given to Git for their addresses.
import { app, safeStorage } from 'electron'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import type { GitServerLogin, GitServerRequest } from '../../shared/api'
import { setGitCredentials } from '../git/credentials'
import { gitServerSession, normalizeGitServer, serverCredential, withSession, type GitServerSession } from '../git/servers'
import { canStoreSecurely } from '../github/auth'

let sessions: GitServerSession[] = []

const storeFile = () => join(app.getPath('userData'), 'git-servers.json')

const apply = () => setGitCredentials('servers', sessions.map(serverCredential))

async function persist(): Promise<void> {
  const file = storeFile()
  if (!sessions.length || !canStoreSecurely()) {
    await fs.rm(file, { force: true })
    return
  }
  const data = {
    version: 1,
    servers: sessions.map((s) => ({ login: s.login, password: safeStorage.encryptString(s.password).toString('base64') }))
  }
  await fs.mkdir(app.getPath('userData'), { recursive: true })
  await fs.writeFile(file, JSON.stringify(data, null, 2), { mode: 0o600 })
}

/** Restore the saved sign-ins at startup. Never throws: a broken file just means none. */
export async function loadGitServers(): Promise<void> {
  sessions = []
  try {
    const data = JSON.parse(await fs.readFile(storeFile(), 'utf8'))
    if (canStoreSecurely() && Array.isArray(data?.servers)) {
      for (const s of data.servers) {
        try {
          if (typeof s?.login?.url !== 'string' || typeof s.login.username !== 'string' || typeof s.password !== 'string') continue
          // Check the address again: it becomes Git config.
          const { url, host, insecure } = normalizeGitServer(s.login.url)
          const password = safeStorage.decryptString(Buffer.from(s.password, 'base64'))
          sessions.push({ login: { url, host, insecure, username: s.login.username, remembered: true }, password })
        } catch {
          // One sign-in that can't be read doesn't remove the others.
        }
      }
    }
  } catch {
    // No file yet.
  }
  apply()
}

export const gitServers = (): GitServerLogin[] => sessions.map((s) => s.login)

export async function gitServerAdd(req: GitServerRequest): Promise<GitServerLogin> {
  const s = gitServerSession(req, canStoreSecurely())
  sessions = withSession(sessions, s)
  apply()
  await persist()
  return s.login
}

export async function gitServerRemove(url: string): Promise<void> {
  sessions = sessions.filter((s) => s.login.url !== url)
  apply()
  await persist()
}
