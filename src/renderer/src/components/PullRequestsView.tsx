import type { CheckState, PullRequest, PullRequestDetail } from '../../../shared/api'
import { relativeTime } from '../format'
import { accountFor, GITHUB_HOST, repoGitHubHost } from '../githubHosts'
import { useStore } from '../store'

const CHECK_ICON: Record<CheckState, string> = {
  success: '✓',
  failure: '✗',
  pending: '●',
  neutral: '–',
  skipped: '↷'
}
const CHECK_SUMMARY: Record<CheckState, string> = {
  success: 'All checks passed',
  failure: 'Some checks failed',
  pending: 'Checks are running',
  neutral: 'Checks finished',
  skipped: 'Checks were skipped'
}

function StateBadge({ pr }: { pr: PullRequest }) {
  const label = pr.state === 'open' ? (pr.draft ? 'Draft' : 'Open') : pr.state === 'merged' ? 'Merged' : 'Closed'
  return <span className={`pr-state ${pr.state} ${pr.draft ? 'draft' : ''}`}>{label}</span>
}

/** The branch a pull request comes from, as GitHub shows it (owner:branch for a fork). */
const headLabel = (pr: PullRequest) => (pr.fromFork && pr.headRepo ? `${pr.headRepo.split('/')[0]}:${pr.headRef}` : pr.headRef)

function Detail({ pr }: { pr: PullRequestDetail }) {
  const busy = useStore((s) => s.busy)
  const { checkoutPull } = useStore.getState()
  const counts = (['failure', 'pending', 'success'] as const)
    .map((s) => [s, pr.checks.filter((c) => c.state === s).length] as const)
    .filter(([, n]) => n > 0)

  return (
    <div className="pr-detail">
      <header className="pr-head">
        <h2>
          {pr.title} <span className="muted">#{pr.number}</span>
        </h2>
        <div className="pr-meta">
          <StateBadge pr={pr} />
          <span>
            <strong>{pr.author}</strong> wants to merge <span className="mono pr-ref">{headLabel(pr)}</span> into{' '}
            <span className="mono pr-ref">{pr.baseRef}</span>
          </span>
          <span className="muted">· opened {relativeTime(pr.createdAt)}</span>
        </div>
        <div className="pr-actions">
          <button
            className="primary"
            disabled={!!busy || pr.isCurrentBranch || pr.state !== 'open'}
            title={
              pr.isCurrentBranch
                ? 'This is the branch checked out now'
                : pr.fromFork
                  ? `Fetch it into a local branch pr/${pr.number}`
                  : `Switch to ${pr.headRef}`
            }
            onClick={() => void checkoutPull(pr)}
          >
            {pr.isCurrentBranch ? 'Checked out' : 'Check out'}
          </button>
          <a className="button" href={pr.url} target="_blank" rel="noreferrer">
            Open on GitHub ↗
          </a>
          <span className="muted pr-stats">
            {pr.commits} {pr.commits === 1 ? 'commit' : 'commits'} · {pr.changedFiles} {pr.changedFiles === 1 ? 'file' : 'files'}{' '}
            · <span className="add">+{pr.additions}</span> <span className="del">−{pr.deletions}</span>
            {pr.state === 'open' && pr.mergeable === false && <span className="warn"> · has conflicts with {pr.baseRef}</span>}
          </span>
        </div>
      </header>

      <section className="pr-checks" aria-label="Checks">
        <h3>
          {pr.checksState ? CHECK_SUMMARY[pr.checksState] : 'No checks'}
          {counts.length > 0 && <span className="muted"> · {counts.map(([s, n]) => `${n} ${s === 'failure' ? 'failed' : s === 'pending' ? 'running' : 'passed'}`).join(', ')}</span>}
        </h3>
        {pr.checks.length > 0 && (
          <ul>
            {pr.checks.map((c, i) => (
              <li key={`${c.name}-${i}`} className={`check-${c.state}`}>
                <span className="check-icon" aria-label={c.state}>
                  {CHECK_ICON[c.state]}
                </span>
                <span className="check-name">{c.name}</span>
                <span className="muted check-desc">{c.description}</span>
                {c.url && (
                  <a href={c.url} target="_blank" rel="noreferrer" className="check-link">
                    Details ↗
                  </a>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="pr-body" aria-label="Description">
        {pr.body.trim() ? <pre>{pr.body}</pre> : <p className="muted">No description.</p>}
      </section>
    </div>
  )
}

export function PullRequestsView() {
  const host = useStore((s) => repoGitHubHost(s.remotes))
  const account = useStore((s) => accountFor(s, host))
  const hasEnterprise = useStore((s) => !!s.enterpriseAccount)
  const signIn = useStore((s) => s.signIn)
  const pulls = useStore((s) => s.pulls)
  const branch = useStore((s) => s.status?.branch.head ?? null)
  const { loadPulls, selectPull, startSignIn, setDialog } = useStore.getState()
  const openAccounts = () => {
    useStore.setState({ settingsSection: 'accounts' })
    setDialog('settings')
  }

  if (!account) {
    return host === GITHUB_HOST ? (
      <div className="diff empty pr-empty">
        <p>Sign in to GitHub to see this repository’s pull requests.</p>
        <button className="primary" disabled={signIn !== null} onClick={() => void startSignIn()}>
          Sign in to GitHub
        </button>
      </div>
    ) : (
      <div className="diff empty pr-empty">
        <p>This repository is on {host}. Sign in to it to see its pull requests.</p>
        <button className="primary" onClick={openAccounts}>
          Open Settings → Accounts
        </button>
      </div>
    )
  }
  if (pulls.list && !pulls.list.repo) {
    return (
      <div className="diff empty pr-empty">
        <p>None of this repository’s remotes is on GitHub, so it has no pull requests here.</p>
        {!hasEnterprise && (
          <p className="muted">
            On a GitHub Enterprise Server?{' '}
            <button type="button" className="link" onClick={openAccounts}>
              Sign in to it in Settings → Accounts
            </button>
            .
          </p>
        )}
      </div>
    )
  }

  const list = pulls.list?.pulls ?? []
  const repo = pulls.list?.repo
  return (
    <div className="split pulls">
      <div className="pr-left">
        <div className="pr-toolbar">
          <div className="seg" role="tablist" aria-label="Show">
            {(['open', 'closed'] as const).map((f) => (
              <button
                key={f}
                role="tab"
                aria-selected={pulls.filter === f}
                className={pulls.filter === f ? 'active' : ''}
                onClick={() => void loadPulls(f)}
              >
                {f === 'open' ? 'Open' : 'Closed'}
              </button>
            ))}
          </div>
          <button className="ghost" onClick={() => void loadPulls()} disabled={pulls.loading} title="Reload from GitHub" aria-label="Reload">
            ↻
          </button>
          <span className="grow" />
          <button
            onClick={() => setDialog('createPull')}
            disabled={!branch}
            title={branch ? `Open a pull request for ${branch}` : 'Check out a branch first'}
          >
            New pull request
          </button>
        </div>
        {repo && (
          <div className="pr-repo muted">
            {repo.owner}/{repo.name} <span className="faint">({repo.remote})</span>
          </div>
        )}
        {pulls.error && (
          <p className="warn pad" role="alert">
            {pulls.error}
          </p>
        )}
        <ul className="pr-list" aria-label="Pull requests">
          {pulls.loading && !pulls.list && <li className="pad muted">Loading…</li>}
          {pulls.list && list.length === 0 && (
            <li className="pad muted">No {pulls.filter} pull requests.</li>
          )}
          {list.map((pr) => (
            <li key={pr.number}>
              <button
                className={`pr-item ${pulls.selected === pr.number ? 'selected' : ''}`}
                onClick={() => void selectPull(pr.number)}
                title={pr.title}
              >
                {pr.authorAvatar ? <img src={pr.authorAvatar} alt="" width={20} height={20} /> : <span className="pr-avatar" />}
                <span className="pr-item-main">
                  <span className="pr-item-title">
                    {pr.title}
                    {pr.draft && <span className="tag">Draft</span>}
                    {pr.state === 'merged' && <span className="tag">Merged</span>}
                    {pr.isCurrentBranch && <span className="tag current">Your branch</span>}
                  </span>
                  <span className="muted pr-item-meta">
                    #{pr.number} · {pr.author} · <span className="mono">{headLabel(pr)}</span> → {pr.baseRef} · {relativeTime(pr.updatedAt)}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      <div className="commit-detail">
        {pulls.detail && pulls.detail.number === pulls.selected ? (
          <Detail pr={pulls.detail} />
        ) : pulls.detailError ? (
          <p className="warn pad" role="alert">
            {pulls.detailError}
          </p>
        ) : (
          <div className="diff empty">{pulls.detailLoading ? 'Loading…' : 'Select a pull request'}</div>
        )}
      </div>
    </div>
  )
}
