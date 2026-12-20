// Issues of the hosted repository a local repository's remotes point to: list and details with comments.
// The service-specific calls go through a HostProvider. No Electron import.
import type { IssueDetail, IssueList } from '../../shared/api'
import type { HostProvider } from './provider'
import { hostedRemotes, NO_HOSTED_REMOTE } from './remotes'

export async function list(repo: string, provider: HostProvider, state: 'open' | 'closed'): Promise<IssueList> {
  const remotes = await hostedRemotes(repo)
  if (!remotes) return { repo: null, disabled: false, issues: [] }
  const issues = await provider.listIssues(remotes.base, state === 'closed' ? 'closed' : 'open')
  return issues === 'disabled' ? { repo: remotes.base, disabled: true, issues: [] } : { repo: remotes.base, disabled: false, issues }
}

export async function detail(repo: string, provider: HostProvider, number: number): Promise<IssueDetail> {
  if (!Number.isInteger(number) || number < 1) throw new Error('Invalid issue number')
  const remotes = await hostedRemotes(repo)
  if (!remotes) throw new Error(NO_HOSTED_REMOTE)
  const issue = await provider.getIssue(remotes.base, number)
  if (!issue) {
    const what = remotes.base.kind === 'github' || remotes.base.kind === 'gitea' ? 'issue or pull request' : 'issue'
    throw new Error(`${remotes.base.owner}/${remotes.base.name} has no ${what} #${number}.`)
  }
  return issue
}
