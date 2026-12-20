// The https sign-ins Git sends: each account's token as an auth header for its own host only
// (http.https://<host>/.extraheader), given to every Git command through environment config.
// GitHub accounts and the other services' accounts are set apart, so neither replaces the other.
import { setAuthEnv } from './exec'

export interface GitCredential {
  host: string
  user: string
  token: string
}

const groups = new Map<string, GitCredential[]>()

export function setGitCredentials(group: 'github' | 'hosts', entries: GitCredential[]): void {
  groups.set(group, entries)
  const all: GitCredential[] = []
  for (const list of groups.values()) for (const c of list) if (!all.some((x) => x.host === c.host)) all.push(c)
  const env: Record<string, string> = {}
  all.forEach((c, i) => {
    env[`GIT_CONFIG_KEY_${i}`] = `http.https://${c.host}/.extraheader`
    env[`GIT_CONFIG_VALUE_${i}`] = `Authorization: Basic ${Buffer.from(`${c.user}:${c.token}`).toString('base64')}`
  })
  if (all.length) env.GIT_CONFIG_COUNT = String(all.length)
  setAuthEnv(env)
}
