// Publishing a local repository to GitHub, and forking the GitHub repository a clone came from.
// No Electron import (see client.ts).
import { githubNameProblem } from '../../shared/repoName'
import type { ForkInfo, ForkResult, GitHubOwner, PublishRequest, PublishResult, RemoteInfo } from '../../shared/api'
import { pushBranch, status, type OnProgress } from '../git/commands'
import { git } from '../git/exec'
import type { GitHubClient } from './client'
import { parseHostedUrl } from '../hosting/hosts'
import { parseGitHubUrl } from './hosts'

/** The repository's remotes and the hosted repositories they point to. */
export async function remotes(repo: string): Promise<RemoteInfo[]> {
  const out = await git(['config', '--get-regexp', '^remote\\..*\\.url$'], repo, { okExitCodes: [0, 1] })
  const list: RemoteInfo[] = []
  for (const line of out.split('\n')) {
    const m = /^remote\.(.+)\.url (.*)$/.exec(line)
    if (!m || list.some((r) => r.name === m[1])) continue
    list.push({ name: m[1], url: m[2], github: parseGitHubUrl(m[2]), hosted: parseHostedUrl(m[2]) })
  }
  return list
}

export async function owners(client: GitHubClient): Promise<GitHubOwner[]> {
  const user = await client.get<{ login: string; avatar_url: string }>('/user')
  let orgs: { login: string; avatar_url: string }[] = []
  try {
    orgs = await client.getAll<{ login: string; avatar_url: string }>('/user/orgs?per_page=100', 5)
  } catch {
    // Organizations are optional (and need the read:org scope).
  }
  return [
    { login: user.login, kind: 'user', avatarUrl: user.avatar_url },
    ...orgs
      .map((o): GitHubOwner => ({ login: o.login, kind: 'org', avatarUrl: o.avatar_url }))
      .sort((a, b) => a.login.localeCompare(b.login))
  ]
}

interface ApiRepo {
  full_name: string
  html_url: string
  clone_url: string
  owner: { login: string }
  parent?: { full_name: string }
  permissions?: { push?: boolean }
}

export async function publish(
  repo: string,
  client: GitHubClient,
  req: PublishRequest,
  onProgress?: OnProgress
): Promise<PublishResult> {
  const name = String(req.name ?? '').trim()
  const problem = githubNameProblem(name)
  if (problem) throw new Error(problem)
  if (!req.owner) throw new Error('Choose an owner.')
  const existing = await remotes(repo)
  const onGitHub = existing.find((r) => r.github)
  if (onGitHub) {
    throw new Error(`This repository is on GitHub already: ${onGitHub.name} is ${onGitHub.github!.owner}/${onGitHub.github!.name}.`)
  }
  // origin is the usual name; if it is taken (another host), add GitHub next to it.
  const remote = !existing.some((r) => r.name === 'origin') ? 'origin' : !existing.some((r) => r.name === 'github') ? 'github' : null
  if (!remote) throw new Error('This repository already has remotes named origin and github.')

  const body = { name, description: String(req.description ?? '').trim(), private: !!req.private, auto_init: false }
  const created = await client.post<ApiRepo>(
    req.owner.toLowerCase() === client.login.toLowerCase() ? '/user/repos' : `/orgs/${encodeURIComponent(req.owner)}/repos`,
    body
  )
  await git(['remote', 'add', remote, created.clone_url], repo)

  const result: PublishResult = { fullName: created.full_name, url: created.html_url, remote, pushed: null, pushError: null }
  const { branch } = await status(repo)
  if (!branch.head || !branch.oid) return result
  try {
    await pushBranch(repo, remote, branch.head, onProgress)
    result.pushed = branch.head
  } catch (e) {
    result.pushError = e instanceof Error ? e.message : String(e)
  }
  return result
}

/** origin's GitHub repository, which a fork would copy. */
async function forkSource(repo: string) {
  const list = await remotes(repo)
  const origin = list.find((r) => r.name === 'origin')
  if (!origin) throw new Error('This repository has no origin remote to fork.')
  if (!origin.github) throw new Error('origin is not a GitHub repository, so it can’t be forked on GitHub.')
  return { origin: { kind: 'github' as const, ...origin.github, remote: 'origin' }, upstreamExists: list.some((r) => r.name === 'upstream') }
}

export async function forkInfo(repo: string, client: GitHubClient): Promise<ForkInfo> {
  const { origin, upstreamExists } = await forkSource(repo)
  const info = await client.get<ApiRepo>(`/repos/${origin.owner}/${origin.name}`)
  return { repo: origin, canPush: info.permissions?.push ?? null, viewer: client.login, upstreamExists }
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))

export async function fork(
  repo: string,
  client: GitHubClient,
  organization: string | null,
  opts: { retryDelayMs?: number } = {}
): Promise<ForkResult> {
  const { origin, upstreamExists } = await forkSource(repo)
  if (upstreamExists) {
    throw new Error('This repository already has a remote named upstream. Rename or remove it first, then fork.')
  }
  const parent = `${origin.owner}/${origin.name}`
  const forked = await client.post<ApiRepo>(
    `/repos/${origin.owner}/${origin.name}/forks`,
    organization ? { organization } : {}
  )
  // GitHub returns the repository itself when asked to fork your own.
  if (forked.full_name.toLowerCase() === parent.toLowerCase()) {
    throw new Error(`${parent} is your own repository: you can push to it directly.`)
  }
  // The original becomes upstream (branches tracking origin/* now track upstream/*), the fork
  // origin, and pushes go to the fork while pulls still come from the original.
  await git(['remote', 'rename', 'origin', 'upstream'], repo)
  try {
    await git(['remote', 'add', 'origin', forked.clone_url], repo)
  } catch (e) {
    await git(['remote', 'rename', 'upstream', 'origin'], repo).catch(() => undefined)
    throw e
  }
  await git(['config', 'remote.pushDefault', 'origin'], repo)

  // A new fork can take a few seconds to be ready.
  let fetched = false
  const delay = opts.retryDelayMs ?? 2000
  for (let attempt = 0; attempt < 4 && !fetched; attempt++) {
    if (attempt) await pause(delay * attempt)
    try {
      await git(['fetch', '--prune', 'origin'], repo)
      fetched = true
    } catch {
      // Not there yet.
    }
  }
  return { fullName: forked.full_name, url: forked.html_url, parent, fetched }
}
