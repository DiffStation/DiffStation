// Pull requests of the GitHub repository a local repository's remotes point to:
// list, details with CI checks, check out, and create. No Electron import (see client.ts).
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
import { status } from '../git/commands'
import { git } from '../git/exec'
import type { GitHubClient } from './client'

/** owner/name from a GitHub remote URL (https, ssh or scp-like); null for other hosts. */
export function parseGitHubUrl(url: string): { owner: string; name: string } | null {
  const m =
    /^(?:https?:\/\/(?:[^@/]+@)?|ssh:\/\/(?:[^@/]+@)?|git:\/\/|(?:[^@/]+@)?)github\.com[:/]([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/i.exec(
      url.trim()
    )
  if (!m || m[2] === '.' || m[2] === '..') return null
  return { owner: m[1], name: m[2] }
}

const fullName = (r: { owner: string; name: string }) => `${r.owner}/${r.name}`
const same = (a: string | null | undefined, b: string) => !!a && a.toLowerCase() === b.toLowerCase()

/** GitHub repositories of the remotes: `base` holds the pull requests (upstream if it is a fork), `head` is where you push. */
export async function githubRemotes(repo: string): Promise<{ base: GitHubRepoRef; head: GitHubRepoRef; all: GitHubRepoRef[] } | null> {
  const names = (await git(['remote'], repo)).split('\n').filter(Boolean)
  const all: GitHubRepoRef[] = []
  for (const remote of names) {
    // The URL as configured (url.<x>.insteadOf rewrites are not applied, so a mirror setup still counts).
    const url = (await git(['config', '--get', `remote.${remote}.url`], repo, { okExitCodes: [0, 1] })).trim()
    const gh = parseGitHubUrl(url)
    if (gh) all.push({ ...gh, remote })
  }
  if (!all.length) return null
  const byName = (n: string) => all.find((r) => r.remote === n)
  const head = byName('origin') ?? all[0]
  const base = byName('upstream') ?? head
  return { base, head, all }
}

async function needRemotes(repo: string) {
  const r = await githubRemotes(repo)
  if (!r) throw new Error('None of this repository’s remotes is on GitHub.')
  return r
}

interface ApiPull {
  number: number
  title: string
  state: 'open' | 'closed'
  draft?: boolean
  merged_at: string | null
  user: { login: string; avatar_url: string } | null
  head: { ref: string; sha: string; repo: { full_name: string } | null }
  base: { ref: string; repo: { full_name: string } }
  html_url: string
  created_at: string
  updated_at: string
  body?: string | null
  mergeable?: boolean | null
  commits?: number
  additions?: number
  deletions?: number
  changed_files?: number
}

/** The current branch and where it is pushed (GitHub repository and branch name), if anywhere. */
async function currentBranch(repo: string, remotes: GitHubRepoRef[]) {
  const branch = (await git(['symbolic-ref', '-q', '--short', 'HEAD'], repo, { okExitCodes: [0, 1] })).trim() || null
  if (!branch) return { branch: null, pushedTo: null as null | { repo: GitHubRepoRef; ref: string } }
  const [remoteName, remoteRef] = (
    await git(['for-each-ref', '--format=%(upstream:remotename)%00%(upstream:remoteref)', `refs/heads/${branch}`], repo)
  )
    .trim()
    .split('\0')
  const ghRepo = remotes.find((r) => r.remote === remoteName)
  const ref = remoteRef?.startsWith('refs/heads/') ? remoteRef.slice('refs/heads/'.length) : null
  return { branch, pushedTo: ghRepo && ref ? { repo: ghRepo, ref } : null }
}

function toPull(p: ApiPull, base: GitHubRepoRef, pushedTo: { repo: GitHubRepoRef; ref: string } | null): PullRequest {
  const headRepo = p.head.repo?.full_name ?? null
  return {
    number: p.number,
    title: p.title,
    state: p.merged_at ? 'merged' : p.state,
    draft: !!p.draft,
    author: p.user?.login ?? 'ghost',
    authorAvatar: p.user?.avatar_url ?? '',
    headRef: p.head.ref,
    headRepo,
    headSha: p.head.sha,
    baseRef: p.base.ref,
    fromFork: !same(headRepo, fullName(base)),
    url: p.html_url,
    createdAt: Date.parse(p.created_at),
    updatedAt: Date.parse(p.updated_at),
    isCurrentBranch: !!pushedTo && pushedTo.ref === p.head.ref && same(headRepo, fullName(pushedTo.repo))
  }
}

const repoPath = (r: GitHubRepoRef) => `/repos/${encodeURIComponent(r.owner)}/${encodeURIComponent(r.name)}`

export async function list(repo: string, client: GitHubClient, state: 'open' | 'closed'): Promise<PullRequestList> {
  const remotes = await githubRemotes(repo)
  if (!remotes) return { repo: null, pulls: [] }
  const s = state === 'closed' ? 'closed' : 'open'
  // Up to 100 of the most recently updated: a list to scan, not an archive.
  const pulls = await client.getAll<ApiPull>(`${repoPath(remotes.base)}/pulls?state=${s}&sort=updated&direction=desc&per_page=100`, 1)
  const { pushedTo } = await currentBranch(repo, remotes.all)
  return { repo: remotes.base, pulls: pulls.map((p) => toPull(p, remotes.base, pushedTo)) }
}

interface ApiCheckRun {
  name: string
  status: 'queued' | 'in_progress' | 'completed' | 'waiting' | 'requested' | 'pending'
  conclusion: string | null
  html_url: string | null
  details_url?: string | null
  output?: { title: string | null } | null
}

interface ApiStatus {
  context: string
  state: 'success' | 'failure' | 'error' | 'pending'
  description: string | null
  target_url: string | null
}

const FAILED = new Set(['failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure'])

function fromCheckRun(c: ApiCheckRun): PullRequestCheck {
  if (c.status !== 'completed') {
    return { name: c.name, state: 'pending', description: c.status === 'in_progress' ? 'In progress' : 'Queued', url: c.html_url ?? c.details_url ?? null }
  }
  const conclusion = c.conclusion ?? 'neutral'
  const state: CheckState = conclusion === 'success' ? 'success' : FAILED.has(conclusion) ? 'failure' : conclusion === 'skipped' ? 'skipped' : 'neutral'
  const word = conclusion.replace(/_/g, ' ')
  return {
    name: c.name,
    state,
    description: c.output?.title || word.charAt(0).toUpperCase() + word.slice(1),
    url: c.html_url ?? c.details_url ?? null
  }
}

function fromStatus(s: ApiStatus): PullRequestCheck {
  const state: CheckState = s.state === 'success' ? 'success' : s.state === 'pending' ? 'pending' : 'failure'
  return { name: s.context, state, description: s.description || s.state, url: s.target_url }
}

export function rollup(checks: PullRequestCheck[]): CheckState | null {
  if (!checks.length) return null
  for (const state of ['failure', 'pending', 'success'] as const) if (checks.some((c) => c.state === state)) return state
  return 'neutral'
}

export async function detail(repo: string, client: GitHubClient, number: number): Promise<PullRequestDetail> {
  if (!Number.isInteger(number) || number < 1) throw new Error('Invalid pull request number')
  const remotes = await needRemotes(repo)
  const base = repoPath(remotes.base)
  const p = await client.get<ApiPull>(`${base}/pulls/${number}`)
  // Checks need extra permissions on some repositories: show what can be read.
  const [runs, statuses] = await Promise.allSettled([
    client.get<{ check_runs: ApiCheckRun[] }>(`${base}/commits/${p.head.sha}/check-runs?per_page=100`),
    client.get<{ statuses: ApiStatus[] }>(`${base}/commits/${p.head.sha}/status?per_page=100`)
  ])
  const checks = [
    ...(runs.status === 'fulfilled' ? runs.value.check_runs.map(fromCheckRun) : []),
    ...(statuses.status === 'fulfilled' ? statuses.value.statuses.map(fromStatus) : [])
  ]
  const { pushedTo } = await currentBranch(repo, remotes.all)
  return {
    ...toPull(p, remotes.base, pushedTo),
    body: p.body ?? '',
    mergeable: p.mergeable ?? null,
    commits: p.commits ?? 0,
    additions: p.additions ?? 0,
    deletions: p.deletions ?? 0,
    changedFiles: p.changed_files ?? 0,
    checks,
    checksState: rollup(checks)
  }
}

/** Branch names from GitHub are checked before they reach a Git command line. */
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
export async function checkout(repo: string, client: GitHubClient, number: number): Promise<string> {
  const pr = await detail(repo, client, number)
  const remotes = await needRemotes(repo)
  const { operation } = await status(repo)
  if (operation) throw new Error(`Finish or abort the ${operation.kind} in progress first.`)

  const own = pr.headRepo ? remotes.all.find((r) => same(pr.headRepo, fullName(r))) : undefined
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

  // A fork with no remote here: GitHub keeps every pull request's commits at refs/pull/<n>/head.
  const branch = `pr/${pr.number}`
  await git(['fetch', '--quiet', remotes.base.remote, `+refs/pull/${pr.number}/head`], repo)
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

export async function draft(repo: string, client: GitHubClient): Promise<PullRequestDraft> {
  const remotes = await needRemotes(repo)
  const { branch, pushedTo } = await currentBranch(repo, remotes.all)
  if (!branch) throw new Error('Check out the branch you want to open a pull request for.')
  const st = await status(repo)
  const base = repoPath(remotes.base)

  const info = await client.get<{ default_branch: string }>(base)
  const bases = (await client.getAll<{ name: string }>(`${base}/branches?per_page=100`, 3)).map((b) => b.name)
  const headRepo = pushedTo?.repo ?? remotes.head
  const headRef = pushedTo?.ref ?? branch
  const head = `${headRepo.owner}:${headRef}`
  const existing = (
    await client.get<ApiPull[]>(`${base}/pulls?state=open&head=${encodeURIComponent(head)}&per_page=1`)
  ).map((p) => toPull(p, remotes.base, pushedTo))[0] ?? null

  // The commits it would contain, as far as the last fetch knows: suggest a title and description.
  let suggestedTitle = titleFromBranch(branch)
  let suggestedBody = ''
  const baseTip = `refs/remotes/${remotes.base.remote}/${info.default_branch}`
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
    head,
    defaultBase: info.default_branch,
    bases: bases.includes(info.default_branch) ? bases : [info.default_branch, ...bases],
    pushed: !!pushedTo && st.branch.ahead === 0,
    unpushed: pushedTo ? st.branch.ahead : null,
    existing,
    suggestedTitle,
    suggestedBody
  }
}

export async function create(repo: string, client: GitHubClient, pr: NewPullRequest): Promise<PullRequest> {
  if (!pr || typeof pr.title !== 'string' || !pr.title.trim()) throw new Error('Enter a title')
  if (typeof pr.base !== 'string' || !pr.base) throw new Error('Choose a base branch')
  const d = await draft(repo, client)
  if (!d.bases.includes(pr.base)) throw new Error(`${pr.base} is not a branch of ${d.repo.owner}/${d.repo.name}. Choose a base branch from the list.`)
  if (!d.pushed) throw new Error(`Push ${d.branch} first: GitHub can only open a pull request for commits it has.`)
  if (d.existing) throw new Error(`There is already an open pull request for ${d.branch}: #${d.existing.number}.`)
  const remotes = await needRemotes(repo)
  const p = await client.post<ApiPull>(`${repoPath(remotes.base)}/pulls`, {
    title: pr.title.trim(),
    body: typeof pr.body === 'string' ? pr.body : '',
    head: d.head,
    base: pr.base,
    draft: pr.draft === true
  })
  const { pushedTo } = await currentBranch(repo, remotes.all)
  return toPull(p, remotes.base, pushedTo)
}
