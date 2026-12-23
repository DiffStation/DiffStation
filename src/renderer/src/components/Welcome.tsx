import { relativeTime } from '../format'
import { useStore } from '../store'
import { Icon } from './Icon'

export function Welcome() {
  const repos = useStore((s) => s.repos)
  const { addRepo, setDialog, selectRepo } = useStore.getState()
  // Most recently opened first.
  const recent = [...repos].sort((a, b) => (b.openedAt ?? 0) - (a.openedAt ?? 0)).slice(0, 8)
  return (
    <div className="welcome">
      <h1>Welcome to DiffStation</h1>
      <p className="muted">{repos.length ? 'Open a repository in a tab, or add another.' : 'Add a repository to get started.'}</p>
      <div className="welcome-actions">
        <button className="primary" onClick={() => void addRepo('add')}>
          Add a local repository
        </button>
        <button onClick={() => setDialog('clone')}>Clone a repository</button>
        <button onClick={() => void addRepo('init')}>Create a new repository</button>
      </div>
      {recent.length > 0 && (
        <section className="welcome-recent" aria-label="Recent repositories">
          <h3>Recent</h3>
          <ul>
            {recent.map((r) => (
              <li key={r.id}>
                <button onClick={() => void selectRepo(r.id)} title={r.path}>
                  <Icon name="repo" />
                  <span className="welcome-recent-name">{r.name}</span>
                  <span className="welcome-recent-path">
                    {/* Cut off on the left (the end of a path matters most); bdi keeps the slashes in place. */}
                    <bdi>{r.path}</bdi>
                  </span>
                  {r.openedAt ? <span className="muted">{relativeTime(r.openedAt)}</span> : null}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
