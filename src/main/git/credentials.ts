// The https sign-ins Git sends: each account's token as an auth header for its own server only
// (http.<url>.extraheader), given to every Git command through environment config.
// GitHub accounts, the other services' accounts and plain Git servers are set apart, so none
// replaces another; the first to name a server wins.
import { setAuthEnv } from './exec'

export interface GitCredential {
  host: string
  user: string
  token: string
  /** The address the sign-in is for, ending in "/": https://<host>/ when not given. A plain Git
   *  server may be under a path (https://example.com/git/) or, if the user insists, plain http. */
  url?: string
}

const groups = new Map<string, GitCredential[]>()

export const credentialUrl = (c: GitCredential) => c.url ?? `https://${c.host}/`

export function setGitCredentials(group: 'github' | 'hosts' | 'servers', entries: GitCredential[]): void {
  groups.set(group, entries)
  const all: GitCredential[] = []
  for (const list of groups.values()) for (const c of list) if (!all.some((x) => credentialUrl(x) === credentialUrl(c))) all.push(c)
  const env: Record<string, string> = {}
  all.forEach((c, i) => {
    env[`GIT_CONFIG_KEY_${i}`] = `http.${credentialUrl(c)}.extraheader`
    env[`GIT_CONFIG_VALUE_${i}`] = `Authorization: Basic ${Buffer.from(`${c.user}:${c.token}`).toString('base64')}`
  })
  if (all.length) env.GIT_CONFIG_COUNT = String(all.length)
  setAuthEnv('https', env)
}
