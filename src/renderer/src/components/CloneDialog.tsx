import { useEffect, useMemo, useRef, useState } from 'react'
import type { GitHubRepo } from '../../../shared/api'
import { repoNameFromUrl } from '../../../shared/repoName'
import { useStore } from '../store'
import { AccountRepoList } from './AccountRepoList'

type Tab = 'github' | 'url'

export function CloneDialog({ onClose }: { onClose(): void }) {
  const account = useStore((s) => s.account ?? s.enterpriseAccount ?? s.hostAccounts[0] ?? null)
  const hasGitHubCom = useStore((s) => !!s.account)
  const signIn = useStore((s) => s.signIn)
  const repos = useStore((s) => s.githubRepos)
  const loading = useStore((s) => s.githubReposLoading)
  const loadError = useStore((s) => s.githubReposError)
  const defaultFolder = useStore((s) => s.settings?.defaultCloneFolder ?? '')
  const { loadGitHubRepos, startSignIn, cloneRepo, setDialog } = useStore.getState()

  const ref = useRef<HTMLDialogElement>(null)
  const [tab, setTab] = useState<Tab>('github')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<GitHubRepo | null>(null)
  const [url, setUrl] = useState('')
  const [parent, setParent] = useState(defaultFolder)

  useEffect(() => {
    ref.current?.showModal()
  }, [])

  // Load the list the first time the GitHub tab is shown while signed in (also right after signing in).
  useEffect(() => {
    if (tab === 'github' && account && repos === null && !loading && !loadError) void loadGitHubRepos()
  }, [tab, account, repos, loading, loadError, loadGitHubRepos])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = repos ?? []
    return q
      ? list.filter((r) => r.fullName.toLowerCase().includes(q) || r.description?.toLowerCase().includes(q))
      : list
  }, [repos, query])

  const cloneUrl = tab === 'github' ? selected?.cloneUrl : url.trim()

  const clone = (target = cloneUrl) => {
    if (!target) return
    onClose()
    void cloneRepo(target, parent.trim() || null)
  }

  /** Where the clone will go, for display: parent/<name>, with the folder's own separator. */
  const destination = (() => {
    const folder = parent.trim().replace(/[\\/]+$/, '')
    if (!folder || !cloneUrl) return null
    try {
      return `${folder}${folder.includes('\\') && !folder.includes('/') ? '\\' : '/'}${repoNameFromUrl(cloneUrl)}`
    } catch {
      return null
    }
  })()

  const chooseParent = async () => {
    const picked = await window.api.chooseFolder('Clone into folder…', parent.trim() || null)
    if (picked) setParent(picked)
  }

  return (
    <dialog ref={ref} className="dialog clone-dialog" onCancel={onClose} aria-label="Clone a repository">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          clone()
        }}
      >
        <h2>Clone a repository</h2>
        <div className="seg" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'github'}
            className={tab === 'github' ? 'active' : ''}
            onClick={() => setTab('github')}
          >
            Your repositories
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'url'}
            className={tab === 'url' ? 'active' : ''}
            onClick={() => setTab('url')}
          >
            URL
          </button>
        </div>

        {tab === 'github' && !account && (
          <div className="clone-empty">
            <p>
              Sign in to GitHub to see your repositories. For GitHub Enterprise Server, GitLab, Gitea or Bitbucket, sign
              in under Settings → Accounts.
            </p>
            <button type="button" className="primary" disabled={signIn !== null} onClick={() => void startSignIn()}>
              Sign in to GitHub
            </button>
          </div>
        )}

        {tab === 'github' && account && !hasGitHubCom && (
          <p className="muted clone-hint">
            To see GitHub.com repositories too,{' '}
            <button type="button" className="link" disabled={signIn !== null} onClick={() => void startSignIn()}>
              sign in to GitHub
            </button>
            .
          </p>
        )}

        {tab === 'github' && account && (
          <>
            <div className="clone-search">
              <input
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filter your repositories"
                aria-label="Filter repositories"
              />
              <button
                type="button"
                className="ghost"
                disabled={loading}
                onClick={() => void loadGitHubRepos()}
                title="Reload the list"
              >
                ↻
              </button>
            </div>
            <AccountRepoList
              repos={repos}
              filtered={filtered}
              loading={loading}
              loadError={loadError}
              query={query}
              selectedUrl={selected?.cloneUrl ?? null}
              onSelect={setSelected}
              onPick={(r) => clone(r.cloneUrl)}
              onRetry={() => void loadGitHubRepos()}
            />
          </>
        )}

        {tab === 'url' && (
          <label>
            Repository URL or path
            <input
              autoFocus
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://github.com/owner/repo.git  or  git@github.com:owner/repo.git"
            />
          </label>
        )}

        <div className="clone-destination">
          <label htmlFor="clone-parent">Clone into</label>
          <div className="clone-destination-row">
            <input
              id="clone-parent"
              className="mono"
              value={parent}
              onChange={(e) => setParent(e.target.value)}
              placeholder="Choose when you click Clone"
              spellCheck={false}
            />
            <button type="button" onClick={() => void chooseParent()}>
              Choose…
            </button>
          </div>
          <span className="muted hint">
            {destination ? (
              <>Creates {destination}</>
            ) : parent.trim() ? (
              'A folder named after the repository is created inside it.'
            ) : (
              <>
                You'll pick a folder next.{' '}
                <button
                  type="button"
                  className="link"
                  onClick={() => {
                    onClose()
                    setDialog('settings')
                  }}
                >
                  Set a default folder
                </button>
              </>
            )}
          </span>
        </div>

        <div className="dialog-actions">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!cloneUrl}>
            {tab === 'github' && selected ? `Clone ${selected.name}` : 'Clone'}
          </button>
        </div>
      </form>
    </dialog>
  )
}
