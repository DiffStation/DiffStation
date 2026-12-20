import { useMemo, useState } from 'react'
import type { Issue, IssueDetail, IssueLabel } from '../../../shared/api'
import { relativeTime } from '../format'
import { KIND_LABEL } from '../../../shared/hosting'
import { accountFor, GITHUB_HOST, hostLabel, newIssueUrl, repoHost } from '../githubHosts'
import { useStore } from '../store'
import { useRepoHost } from '../useRepoHost'
import { Splitter } from './Splitter'

const STATE_LABEL: Record<Issue['state'], string> = { open: 'Open', closed: 'Closed', not_planned: 'Not planned' }

function StateBadge({ issue }: { issue: Issue }) {
  if (issue.isPull) return <span className="pr-state open">Pull request</span>
  return <span className={`pr-state issue-${issue.state}`}>{STATE_LABEL[issue.state]}</span>
}

/** A label in its GitHub colour, with text that stays readable on it. */
function Label({ label }: { label: IssueLabel }) {
  const n = parseInt(label.color, 16)
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255]
  const light = (r * 299 + g * 587 + b * 114) / 1000 > 150
  return (
    <span
      className="issue-label"
      style={{ background: `#${label.color}`, color: light ? '#1f2328' : '#ffffff' }}
      title={label.description ?? undefined}
    >
      {label.name}
    </span>
  )
}

/** Does the issue match the filter text (number, title words, label, author or assignee)? */
export function issueMatches(issue: Issue, text: string): boolean {
  const q = text.trim().toLowerCase().replace(/^#/, '')
  if (!q) return true
  if (/^\d+$/.test(q) && String(issue.number).startsWith(q)) return true
  const hay = [issue.title, issue.author, ...issue.assignees, ...issue.labels.map((l) => l.name)].join('\n').toLowerCase()
  return q.split(/\s+/).every((w) => hay.includes(w))
}

function Detail({ issue }: { issue: IssueDetail }) {
  const host = useStore((s) => repoHost(s.remotes).host)
  const busy = useStore((s) => s.busy)
  const { mentionIssue, branchForIssue, setView, selectPull } = useStore.getState()
  const site = hostLabel(host)

  return (
    <div className="pr-detail issue-detail">
      <header className="pr-head">
        <h2>
          {issue.title} <span className="muted">#{issue.number}</span>
        </h2>
        <div className="pr-meta">
          <StateBadge issue={issue} />
          <span>
            <strong>{issue.author}</strong> opened it {relativeTime(issue.createdAt)}
          </span>
          {issue.closedAt && <span className="muted">· closed {relativeTime(issue.closedAt)}</span>}
          {issue.comments > 0 && (
            <span className="muted">
              · {issue.comments} {issue.comments === 1 ? 'comment' : 'comments'}
            </span>
          )}
        </div>
        {(issue.labels.length > 0 || issue.assignees.length > 0) && (
          <div className="issue-meta">
            {issue.labels.map((l) => (
              <Label key={l.name} label={l} />
            ))}
            {issue.assignees.length > 0 && <span className="muted">Assigned to {issue.assignees.join(', ')}</span>}
          </div>
        )}
        <div className="pr-actions">
          {issue.isPull ? (
            <button
              className="primary"
              onClick={() => {
                setView('pulls')
                void selectPull(issue.number)
              }}
            >
              Show in Pull requests
            </button>
          ) : (
            <>
              <button
                className="primary"
                disabled={!!busy}
                title={`Add “Fixes #${issue.number}” to the commit message: ${site} closes the issue when the commit reaches the default branch`}
                onClick={() => mentionIssue(issue, issue.state === 'open')}
              >
                {issue.state === 'open' ? `Fix in a commit` : 'Mention in a commit'}
              </button>
              <button disabled={!!busy} title="Create a branch named after this issue and switch to it" onClick={() => branchForIssue(issue)}>
                Create branch…
              </button>
            </>
          )}
          <a className="button" href={issue.url} target="_blank" rel="noreferrer">
            Open on {site} ↗
          </a>
        </div>
      </header>

      <section className="pr-body" aria-label="Description">
        {issue.body.trim() ? <pre>{issue.body}</pre> : <p className="muted">No description.</p>}
      </section>

      {issue.commentList.length > 0 && (
        <section className="issue-comments" aria-label="Comments">
          <h3>
            Comments
            {issue.comments > issue.commentList.length && (
              <span className="muted"> · the latest {issue.commentList.length} of {issue.comments}</span>
            )}
          </h3>
          <ol>
            {issue.commentList.map((c, i) => (
              <li key={`${c.url}-${i}`}>
                <div className="issue-comment-head">
                  {c.authorAvatar ? <img src={c.authorAvatar} alt="" width={20} height={20} /> : <span className="pr-avatar" />}
                  <strong>{c.author}</strong>
                  <a className="muted" href={c.url} target="_blank" rel="noreferrer">
                    {relativeTime(c.createdAt)}
                  </a>
                </div>
                {c.body.trim() ? <pre>{c.body}</pre> : <p className="muted">(empty)</p>}
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  )
}

export function IssuesView() {
  const where = useRepoHost()
  const { kind, host } = where
  const account = useStore((s) => accountFor(s, where))
  const signIn = useStore((s) => s.signIn)
  const issues = useStore((s) => s.issues)
  const { loadIssues, selectIssue, startSignIn, setDialog } = useStore.getState()
  const [query, setQuery] = useState('')
  const all = issues.list?.issues
  const list = useMemo(() => (all ?? []).filter((i) => issueMatches(i, query)), [all, query])
  const openAccounts = () => {
    useStore.setState({ settingsSection: 'accounts' })
    setDialog('settings')
  }

  if (!account) {
    return host === GITHUB_HOST ? (
      <div className="diff empty pr-empty">
        <p>Sign in to GitHub to see this repository’s issues.</p>
        <button className="primary" disabled={signIn !== null} onClick={() => void startSignIn()}>
          Sign in to GitHub
        </button>
      </div>
    ) : (
      <div className="diff empty pr-empty">
        <p>
          This repository is on {hostLabel(host) === host ? `${KIND_LABEL[kind]} at ${host}` : hostLabel(host)}. Sign in to it to see its issues.
        </p>
        <button className="primary" onClick={openAccounts}>
          Open Settings → Accounts
        </button>
      </div>
    )
  }
  if (issues.list && !issues.list.repo) {
    return (
      <div className="diff empty pr-empty">
        <p>None of this repository’s remotes is on GitHub, GitLab, Gitea or Bitbucket, so it has no issues here.</p>
      </div>
    )
  }

  const repo = issues.list?.repo
  const site = hostLabel(host)
  const newIssue = repo ? newIssueUrl(repo) : null
  // An issue picked from History may not be in the list (closed, older, or a pull request).
  const detailOnly = issues.detail && issues.selected === issues.detail.number && !list.some((i) => i.number === issues.selected)

  return (
    <div className="split pulls issues">
      <div className="pr-left">
        <div className="pr-toolbar">
          <div className="seg" role="tablist" aria-label="Show">
            {(['open', 'closed'] as const).map((f) => (
              <button
                key={f}
                role="tab"
                aria-selected={issues.filter === f}
                className={issues.filter === f ? 'active' : ''}
                onClick={() => void loadIssues(f)}
              >
                {f === 'open' ? 'Open' : 'Closed'}
              </button>
            ))}
          </div>
          <button className="ghost" onClick={() => void loadIssues()} disabled={issues.loading} title={`Reload from ${site}`} aria-label="Reload">
            ↻
          </button>
          <span className="grow" />
          {newIssue && !issues.list?.disabled && (
            <a className="button" href={newIssue} target="_blank" rel="noreferrer" title={`Write a new issue on ${site}`}>
              New issue ↗
            </a>
          )}
        </div>
        <div className="issue-filter">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter by title, #number, label or person"
            aria-label="Filter issues"
          />
        </div>
        {repo && (
          <div className="pr-repo muted">
            {repo.owner}/{repo.name} <span className="faint">({repo.remote})</span>
          </div>
        )}
        {issues.error && (
          <p className="warn pad" role="alert">
            {issues.error}
          </p>
        )}
        <ul className="pr-list" aria-label="Issues">
          {issues.loading && !issues.list && <li className="pad muted">Loading…</li>}
          {issues.list?.disabled && <li className="pad muted">Issues are turned off for this repository.</li>}
          {issues.list && !issues.list.disabled && list.length === 0 && (
            <li className="pad muted">{query.trim() ? 'No issues match.' : `No ${issues.filter} issues.`}</li>
          )}
          {list.map((issue) => (
            <li key={issue.number}>
              <button
                className={`pr-item ${issues.selected === issue.number ? 'selected' : ''}`}
                onClick={() => void selectIssue(issue.number)}
                title={issue.title}
              >
                {issue.authorAvatar ? <img src={issue.authorAvatar} alt="" width={20} height={20} /> : <span className="pr-avatar" />}
                <span className="pr-item-main">
                  <span className="pr-item-title">
                    {issue.title}
                    {issue.state === 'not_planned' && <span className="tag">Not planned</span>}
                    {issue.labels.slice(0, 3).map((l) => (
                      <Label key={l.name} label={l} />
                    ))}
                  </span>
                  <span className="muted pr-item-meta">
                    #{issue.number} · {issue.author}
                    {issue.comments > 0 && <> · {issue.comments} {issue.comments === 1 ? 'comment' : 'comments'}</>} · {relativeTime(issue.updatedAt)}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      <div className="commit-detail">
        {issues.detail && issues.detail.number === issues.selected ? (
          <>
            {detailOnly && <p className="muted pad issue-outside">#{issues.selected} isn’t in this list ({issues.filter} issues).</p>}
            <Detail issue={issues.detail} />
          </>
        ) : issues.detailError ? (
          <p className="warn pad" role="alert">
            {issues.detailError}
          </p>
        ) : (
          <div className="diff empty">{issues.detailLoading ? 'Loading…' : 'Select an issue'}</div>
        )}
      </div>
      <Splitter id="issues" kind="grid" min={280} minRest={320} label="Resize the issue list" />
    </div>
  )
}
