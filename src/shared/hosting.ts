// What the main process and the UI both need to know about the services repositories are hosted on.
import type { HostKind } from './api'

export interface KnownHost {
  host: string
  kind: HostKind
}

export const GITHUB_HOST = 'github.com'
export const BITBUCKET_HOST = 'bitbucket.org'

/** Public hosts and what they run: always recognized in remote URLs. */
export const PUBLIC_HOSTS: KnownHost[] = [
  { host: GITHUB_HOST, kind: 'github' },
  { host: 'gitlab.com', kind: 'gitlab' },
  { host: 'codeberg.org', kind: 'gitea' },
  { host: 'gitea.com', kind: 'gitea' },
  { host: BITBUCKET_HOST, kind: 'bitbucket' }
]

/** What the user calls each kind of service. */
export const KIND_LABEL: Record<HostKind, string> = {
  github: 'GitHub',
  gitlab: 'GitLab',
  gitea: 'Gitea',
  bitbucket: 'Bitbucket'
}

const SITE_NAMES: Record<string, string> = {
  'github.com': 'GitHub',
  'gitlab.com': 'GitLab',
  'codeberg.org': 'Codeberg',
  'gitea.com': 'Gitea',
  'bitbucket.org': 'Bitbucket'
}

/** "GitHub", "GitLab", "Codeberg"… for a public host, else the server's host. */
export const siteLabel = (host: string): string => SITE_NAMES[host] ?? host

/** How a host names a pull request, and how it writes a reference to one. */
export function pullTerms(kind: HostKind): { one: string; many: string; prefix: string } {
  return kind === 'gitlab'
    ? { one: 'merge request', many: 'merge requests', prefix: '!' }
    : { one: 'pull request', many: 'pull requests', prefix: '#' }
}

/** The page where the user creates a token with the scopes DiffStation needs. */
export function newTokenUrl(kind: Exclude<HostKind, 'github'>, host: string): string {
  switch (kind) {
    case 'gitlab':
      return `https://${host}/-/user_settings/personal_access_tokens?name=DiffStation&scopes=api,read_user,write_repository`
    case 'gitea':
      return `https://${host}/user/settings/applications`
    case 'bitbucket':
      return 'https://id.atlassian.com/manage-profile/security/api-tokens'
  }
}

/** What the token needs, in the words of each service's token page. */
export const TOKEN_SCOPES: Record<Exclude<HostKind, 'github'>, string> = {
  gitlab: 'scopes api, read_user and write_repository',
  gitea: 'permissions read:user, and read and write on repository and issue',
  bitbucket:
    'scopes read:user:bitbucket, read:repository:bitbucket, write:repository:bitbucket, read:pullrequest:bitbucket, write:pullrequest:bitbucket and read:issue:bitbucket'
}
