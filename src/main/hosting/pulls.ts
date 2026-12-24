// Pull requests (merge requests on GitLab) of the hosted repository a local repository's remotes point to:
// list, details with CI checks, check out, and create. The service-specific calls go through a
// HostProvider. No Electron import.
import type {
  CheckState,
  GitHubRepoRef,
  NewPullRequest,
  PullRequest,
  PullRequestCheck,
  PullRequestDetail,
  PullRequestDraft,
  PullRequestList
} from '../../shared/api'
import { pullTerms, siteLabel } from '../../shared/hosting'
import { status } from '../git/commands'
import { git } from '../git/exec'
import { GITHUB_HOST } from '../github/hosts'
import { diffImagesInfo } from './diffImages'
import { fullName, sameRepo, type HostProvider, type PullCore } from './provider'
import { hostedRemotes, NO_HOSTED_REMOTE } from './remotes'

async function needRemotes(repo: string) {
  const r = await hostedRemotes(repo)
  if (!r) throw new Error(NO_HOSTED_REMOTE)
  return r
}

/** The current branch and where it is pushed (hosted repository and branch name), if anywhere. */
async function currentBranch(repo: string, remotes: GitHubRepoRef[]) {
  const branch = (await git(['symbolic-ref', '-q', '--short', 'HEAD'], repo, { okExitCodes: [0, 1] })).trim() || null
  if (!branch) return { branch: null, pushedTo: null as null | { repo: GitHubRepoRef; ref: string } }
  const [remoteName, remoteRef] = (
    await git(['for-each-ref', '--format=%(upstream:remotename)%00%(upstream:remoteref)', `refs/heads/${branch}`], repo)
  )
    .trim()
    .split('\0')
  const hosted = remotes.find((r) => r.remote === remoteName)
  const ref = remoteRef?.startsWith('refs/heads/') ? remoteRef.slice('refs/heads/'.length) : null
  return { branch, pushedTo: hosted && ref ? { repo: hosted, ref } : null }
}

function withLocal<T extends PullCore>(p: T, base: GitHubRepoRef, pushedTo: { repo: GitHubRepoRef; ref: string } | null): T & PullRequest {
  return {
    ...p,
    fromFork: !sameRepo(p.headRepo, fullName(base)),
    isCurrentBranch: !!pushedTo && pushedTo.ref === p.headRef && sameRepo(p.headRepo, fullName(pushedTo.repo))
  }
}

export function rollup(checks: PullRequestCheck[]): CheckState | null {
  if (!checks.length) return null
  for (const state of ['failure', 'pending', 'success'] as const) if (checks.some((c) => c.state === state)) return state
  return 'neutral'
}

/** The provider must be for the base repository's host: core.ts picks it from hostedRemotes. */
function assertProvider(provider: HostProvider, base: GitHubRepoRef): void {
  if (provider.host !== base.host || provider.kind !== base.kind) throw new Error(`Expected the ${base.host} account`)
}

export async function list(repo: string, provider: HostProvider, state: 'open' | 'closed'): Promise<PullRequestList> {
  const remotes = await hostedRemotes(repo)
  if (!remotes) return { repo: null, pulls: [] }
  assertProvider(provider, remotes.base)
  const pulls = await provider.listPulls(remotes.base, state === 'closed' ? 'closed' : 'open')
  const { pushedTo } = await currentBranch(repo, remotes.all)
  return { repo: remotes.base, pulls: pulls.map((p) => withLocal(p, remotes.base, pushedTo)) }
}

export async function detail(repo: string, provider: HostProvider, number: number): Promise<PullRequestDetail> {
  if (!Number.isInteger(number) || number < 1) throw new Error('Invalid pull request number')
  const remotes = await needRemotes(repo)
  assertProvider(provider, remotes.base)
  const p = await provider.getPull(remotes.base, number)
  const { pushedTo } = await currentBranch(repo, remotes.all)
  return { ...withLocal(p, remotes.base, pushedTo), checksState: rollup(p.checks) }
}

/** Branch names from the service are checked before they reach a Git command line. */
async function assertBranchName(repo: string, name: string): Promise<void> {
  if (!name || name.startsWith('-') || /[\s\0~^:?*[\\]/.test(name)) throw new Error(`Unexpected branch name: ${name}`)
  await git(['check-ref-format', '--branch', name], repo)
}

const localSha = async (repo: string, ref: string) =>
  (await git(['rev-parse', '--verify', '-q', ref], repo, { okExitCodes: [0, 1] })).trim()

/** Switch to `branch`, then fast-forward it to `target` when that is possible without losing anything. */
async function switchAndUpdate(repo: string, branch: string, target: string): Promise<void> {
  await git(['switch', branch], repo)
  if ((await localSha(repo, 'HEAD')) === target) return
  await git(['merge', '--ff-only', '-q', target], repo).catch(() => {
    // Local commits that the pull request does not have: keep the branch as it is.
  })
}

/**
 * Fetch a pull request's branch and check it out. From a branch of a repository you have a remote for:
 * the same branch, tracking that remote (so you can push to it). From another fork: a local branch pr/<number>.
 */
export async function checkout(repo: string, provider: HostProvider, number: number): Promise<string> {
  const pr = await detail(repo, provider, number)
  const remotes = await needRemotes(repo)
  const { operation } = await status(repo)
  if (operation) throw new Error(`Finish or abort the ${operation.kind} in progress first.`)

  const own = pr.headRepo ? remotes.all.find((r) => sameRepo(pr.headRepo, fullName(r))) : undefined
  if (own) {
    await assertBranchName(repo, pr.headRef)
    const tracking = `refs/remotes/${own.remote}/${pr.headRef}`
    await git(['fetch', '--quiet', own.remote, `+refs/heads/${pr.headRef}:${tracking}`], repo)
    const target = await localSha(repo, tracking)
    if (await localSha(repo, `refs/heads/${pr.headRef}`)) {
      await switchAndUpdate(repo, pr.headRef, target)
    } else {
      await git(['switch', '--track', `${own.remote}/${pr.headRef}`], repo)
    }
    return pr.headRef
  }

  // A fork with no remote here: the service's pull request ref on the base remote, or the fork's own address.
  const source = provider.pullSource(remotes.base, pr)
  if (source.url !== undefined) {
    if (!pr.headRepo) throw new Error(`The repository of ${pullTerms(remotes.base.kind).one} ${pr.number} no longer exists.`)
    await assertBranchName(repo, pr.headRef)
    if (!/^https:\/\/[^\s]+$/.test(source.url)) throw new Error(`Unexpected repository address: ${source.url}`)
  }
  const branch = `pr/${pr.number}`
  await git(['fetch', '--quiet', source.url ?? remotes.base.remote, `+${source.ref}`], repo)
  const target = await localSha(repo, 'FETCH_HEAD')
  if (await localSha(repo, `refs/heads/${branch}`)) await switchAndUpdate(repo, branch, target)
  else await git(['switch', '-c', branch, target], repo)
  return branch
}

/** "feature/add-login_form" → "Add login form" */
function titleFromBranch(branch: string): string {
  const words = (branch.split('/').pop() ?? branch).replace(/[-_]+/g, ' ').trim()
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : branch
}

export async function draft(repo: string, provider: HostProvider): Promise<PullRequestDraft> {
  const remotes = await needRemotes(repo)
  assertProvider(provider, remotes.base)
  const { branch, pushedTo } = await currentBranch(repo, remotes.all)
  const terms = pullTerms(remotes.base.kind)
  if (!branch) throw new Error(`Check out the branch you want to open a ${terms.one} for.`)
  const st = await status(repo)

  const [defaultBase, branchList] = await Promise.all([provider.defaultBranch(remotes.base), provider.branches(remotes.base)])
  const headRepo = pushedTo?.repo ?? remotes.head
  const headRef = pushedTo?.ref ?? branch
  const found = await provider.findOpenPull(remotes.base, headRepo, headRef)
  const existing = found ? withLocal(found, remotes.base, pushedTo) : null

  // The commits it would contain, as far as the last fetch knows: suggest a title and description.
  let suggestedTitle = titleFromBranch(branch)
  let suggestedBody = ''
  const baseTip = `refs/remotes/${remotes.base.remote}/${defaultBase}`
  if (await localSha(repo, baseTip)) {
    const out = await git(['log', '--reverse', '--format=%s%x1f%b%x1e', '--max-count=50', `${baseTip}..HEAD`], repo)
    const commits = out
      .split('\x1e')
      .map((r) => r.replace(/^\n/, ''))
      .filter(Boolean)
      .map((r) => {
        const [subject, body] = r.split('\x1f')
        return { subject, body: (body ?? '').trim() }
      })
    if (commits.length === 1) {
      suggestedTitle = commits[0].subject
      suggestedBody = commits[0].body
    } else if (commits.length > 1) {
      suggestedBody = commits.map((c) => `- ${c.subject}`).join('\n')
    }
  }

  return {
    repo: remotes.base,
    branch,
    head: `${headRepo.owner}:${headRef}`,
    defaultBase,
    bases: branchList.includes(defaultBase) ? branchList : [defaultBase, ...branchList],
    pushed: !!pushedTo && st.branch.ahead === 0,
    unpushed: pushedTo ? st.branch.ahead : null,
    existing,
    suggestedTitle,
    suggestedBody,
    diffImages:
      remotes.base.kind === 'github' && remotes.base.host === GITHUB_HOST && (await localSha(repo, baseTip)) ? await diffImagesInfo(repo, baseTip) : null
  }
}

export async function create(repo: string, provider: HostProvider, pr: NewPullRequest): Promise<PullRequest> {
  if (!pr || typeof pr.title !== 'string' || !pr.title.trim()) throw new Error('Enter a title')
  if (typeof pr.base !== 'string' || !pr.base) throw new Error('Choose a base branch')
  const d = await draft(repo, provider)
  const terms = pullTerms(d.repo.kind)
  if (!d.bases.includes(pr.base)) throw new Error(`${pr.base} is not a branch of ${d.repo.owner}/${d.repo.name}. Choose a base branch from the list.`)
  if (!d.pushed) throw new Error(`Push ${d.branch} first: ${siteLabel(d.repo.host)} can only open a ${terms.one} for commits it has.`)
  if (d.existing) throw new Error(`There is already an open ${terms.one} for ${d.branch}: ${terms.prefix}${d.existing.number}.`)
  const remotes = await needRemotes(repo)
  const { pushedTo } = await currentBranch(repo, remotes.all)
  const headRepo = pushedTo?.repo ?? remotes.head
  const p = await provider.createPull(remotes.base, {
    title: pr.title.trim(),
    body: typeof pr.body === 'string' ? pr.body : '',
    base: pr.base,
    headRepo,
    headRef: pushedTo?.ref ?? d.branch,
    draft: pr.draft === true
  })
  return withLocal(p, remotes.base, pushedTo)
}
