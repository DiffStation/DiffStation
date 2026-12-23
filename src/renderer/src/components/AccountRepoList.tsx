import type { GitHubRepo } from '../../../shared/api'
import { relativeTime } from '../format'
import { GITHUB_HOST, hostLabel } from '../githubHosts'

/** The signed-in accounts' repositories to pick one from (Clone, Add remote). */
export function AccountRepoList(props: {
  repos: GitHubRepo[] | null
  filtered: GitHubRepo[]
  loading: boolean
  loadError: string | null
  query: string
  selectedUrl: string | null
  onSelect(r: GitHubRepo): void
  /** Double-click: choose it and go on. */
  onPick(r: GitHubRepo): void
  onRetry(): void
}) {
  const { repos, filtered, loading, loadError, query, selectedUrl, onSelect, onPick, onRetry } = props
  return (
    <ul className="repo-list" role="listbox" aria-label="Your repositories">
      {loading && repos === null && <li className="clone-empty">Loading repositories…</li>}
      {loadError && (
        <li className="clone-empty">
          <p className="warn">{loadError}</p>
          <button type="button" onClick={onRetry}>
            Retry
          </button>
        </li>
      )}
      {repos !== null && filtered.length === 0 && (
        <li className="clone-empty muted">{query ? 'No repositories match.' : 'No repositories found.'}</li>
      )}
      {filtered.map((r) => (
        <li key={`${r.host}/${r.id}`} role="option" aria-selected={selectedUrl === r.cloneUrl}>
          <button
            type="button"
            className={`repo-item ${selectedUrl === r.cloneUrl ? 'selected' : ''}`}
            onClick={() => onSelect(r)}
            onDoubleClick={() => onPick(r)}
            title={r.description ?? r.fullName}
          >
            <span className="repo-title">
              <span className="muted">{r.owner}/</span>
              {r.name}
              {r.host !== GITHUB_HOST && <span className="tag">{hostLabel(r.host)}</span>}
              {r.private && <span className="tag">Private</span>}
              {r.fork && <span className="tag">Fork</span>}
              {r.archived && <span className="tag">Archived</span>}
            </span>
            <span className="repo-meta">
              {r.description && <span className="repo-desc">{r.description}</span>}
              <span className="muted">{relativeTime(r.pushedAt)}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  )
}
