// Publishing a local repository to a host (GitHub, GitLab, Gitea or Bitbucket), and forking the hosted
// repository a clone came from. The service-specific calls go through a HostProvider. No Electron import.
import { githubNameProblem } from '../../shared/repoName'
import type { ForkInfo, ForkResult, GitHubOwner, PublishRequest, PublishResult, RemoteInfo } from '../../shared/api'
import { siteLabel } from '../../shared/hosting'
import { pushBranch, status, type OnProgress } from '../git/commands'
import { git } from '../git/exec'
import { parseGitHubUrl } from '../github/hosts'
import { parseHostedUrl } from './hosts'
import type { HostProvider } from './provider'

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

export const owners = (provider: HostProvider): Promise<GitHubOwner[]> => provider.owners()

/** One of the user's owners by login, or an error (the list is the service's, not what the page sent). */
async function ownerNamed(provider: HostProvider, login: string): Promise<GitHubOwner> {
  const found = (await provider.owners()).find((o) => o.login.toLowerCase() === String(login ?? '').toLowerCase())
  if (!found) throw new Error(`You can’t create repositories under “${login}” on ${siteLabel(provider.host)}.`)
  return found
}

export async function publish(
  repo: string,
  provider: HostProvider,
  req: PublishRequest,
  onProgress?: OnProgress
): Promise<PublishResult> {
  const name = String(req.name ?? '').trim()
  const problem = githubNameProblem(name)
  if (problem) throw new Error(problem)
  if (!req.owner) throw new Error('Choose an owner.')
  const existing = await remotes(repo)
  const site = siteLabel(provider.host)
  const there = existing.find((r) => r.hosted?.host === provider.host)
  if (there) {
    throw new Error(`This repository is on ${site} already: ${there.name} is ${there.hosted!.owner}/${there.hosted!.name}.`)
  }
  // origin is the usual name; if it is taken (another host), add this one next to it, named after the service.
  const second = provider.kind
  const remote = !existing.some((r) => r.name === 'origin') ? 'origin' : !existing.some((r) => r.name === second) ? second : null
  if (!remote) throw new Error(`This repository already has remotes named origin and ${second}.`)

  const owner = await ownerNamed(provider, req.owner)
  const created = await provider.createRepo(owner, { name, description: String(req.description ?? '').trim(), private: !!req.private })
  await git(['remote', 'add', remote, created.cloneUrl], repo)

  const result: PublishResult = { fullName: created.fullName, url: created.url, remote, pushed: null, pushError: null }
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

/** origin's hosted repository, which a fork would copy. */
export async function forkSource(repo: string) {
  const list = await remotes(repo)
  const origin = list.find((r) => r.name === 'origin')
  if (!origin) throw new Error('This repository has no origin remote to fork.')
  if (!origin.hosted) throw new Error('origin isn’t on GitHub, GitLab, Gitea or Bitbucket, so it can’t be forked from here.')
  return { origin: { ...origin.hosted, remote: 'origin' }, upstreamExists: list.some((r) => r.name === 'upstream') }
}

export async function forkInfo(repo: string, provider: HostProvider): Promise<ForkInfo> {
  const { origin, upstreamExists } = await forkSource(repo)
  return { repo: origin, canPush: await provider.canPush(origin), viewer: provider.login, upstreamExists }
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))

export async function fork(
  repo: string,
  provider: HostProvider,
  organization: string | null,
  opts: { retryDelayMs?: number } = {}
): Promise<ForkResult> {
  const { origin, upstreamExists } = await forkSource(repo)
  if (upstreamExists) {
    throw new Error('This repository already has a remote named upstream. Rename or remove it first, then fork.')
  }
  const parent = `${origin.owner}/${origin.name}`
  const owner = organization ? await ownerNamed(provider, organization) : null
  const forked = await provider.forkRepo(origin, owner && owner.kind === 'org' ? owner : null)
  // GitHub returns the repository itself when asked to fork your own.
  if (forked.fullName.toLowerCase() === parent.toLowerCase()) {
    throw new Error(`${parent} is your own repository: you can push to it directly.`)
  }
  // The original becomes upstream (branches tracking origin/* now track upstream/*), the fork
  // origin, and pushes go to the fork while pulls still come from the original.
  await git(['remote', 'rename', 'origin', 'upstream'], repo)
  try {
    await git(['remote', 'add', 'origin', forked.cloneUrl], repo)
  } catch (e) {
    await git(['remote', 'rename', 'upstream', 'origin'], repo).catch(() => undefined)
    throw e
  }
  await git(['config', 'remote.pushDefault', 'origin'], repo)

  // A new fork can take a few seconds (GitLab: longer, it copies the repository in the background).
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
  return { fullName: forked.fullName, url: forked.url, parent, fetched }
}
