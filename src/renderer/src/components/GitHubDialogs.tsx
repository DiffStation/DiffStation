import { useEffect, useRef, useState } from 'react'
import type { ForkInfo, GitHubOwner, PublishResult } from '../../../shared/api'
import { githubNameProblem, suggestGitHubName } from '../../../shared/repoName'
import { errorMessage, useStore } from '../store'
import { accountFor, GITHUB_HOST, hostLabel } from '../githubHosts'

/** Both dialogs need a GitHub account first. */
function SignInFirst({ what, host, onClose }: { what: string; host: string; onClose(): void }) {
  if (host !== GITHUB_HOST) {
    return (
      <>
        <p>
          {what} happens on {host}, so sign in to that GitHub Enterprise server first, in Settings → Accounts.
        </p>
        <div className="dialog-actions">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="primary"
            onClick={() => {
              useStore.setState({ settingsSection: 'accounts' })
              useStore.getState().setDialog('settings')
            }}
          >
            Open Settings
          </button>
        </div>
      </>
    )
  }
  return (
    <>
      <p>{what} happens on GitHub, so sign in to your GitHub account first.</p>
      <div className="dialog-actions">
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="primary"
          onClick={() => {
            onClose()
            void useStore.getState().startSignIn()
          }}
        >
          Sign in to GitHub
        </button>
      </div>
    </>
  )
}

function useOwners(enabled: boolean, host: string) {
  const [owners, setOwners] = useState<GitHubOwner[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    setOwners(null)
    setError(null)
    if (!enabled) return
    let live = true
    window.api.githubOwners(host).then(
      (o) => live && setOwners(o),
      (e) => live && setError(errorMessage(e))
    )
    return () => {
      live = false
    }
  }, [enabled, host])
  return { owners, error }
}

function OwnerSelect(props: { owners: GitHubOwner[] | null; value: string; onChange(v: string): void; label: string }) {
  const { owners, value, onChange, label } = props
  return (
    <label>
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value)} disabled={!owners}>
        {!owners && <option value="">Loading…</option>}
        {owners?.map((o) => (
          <option key={o.login} value={o.login}>
            {o.login}
            {o.kind === 'user' ? ' (you)' : ''}
          </option>
        ))}
      </select>
    </label>
  )
}

/** The store's last error, taken so the dialog shows it instead of the banner. */
function takeError(): string | null {
  const { error, setError } = useStore.getState()
  setError(null)
  return error
}

/** Create a GitHub repository for a local one, add it as a remote, and push the current branch. */
export function PublishDialog() {
  const githubAccount = useStore((s) => s.account)
  const enterpriseAccount = useStore((s) => s.enterpriseAccount)
  const busy = useStore((s) => s.busy)
  const repoName = useStore((s) => s.repos.find((r) => r.id === s.repoId)?.name ?? '')
  const branch = useStore((s) => s.status?.branch)
  const remotes = useStore((s) => s.remotes)
  const { setDialog, run, setNotice, setError } = useStore.getState()
  const ref = useRef<HTMLDialogElement>(null)
  // github.com unless only an enterprise account is signed in.
  const [host, setHost] = useState(() => (!githubAccount && enterpriseAccount?.host) || GITHUB_HOST)
  const account = accountFor({ account: githubAccount, enterpriseAccount }, host)
  const { owners, error: ownersError } = useOwners(!!account, host)
  const hosts = [GITHUB_HOST, ...(enterpriseAccount?.host ? [enterpriseAccount.host] : [])]

  const [name, setName] = useState(() => suggestGitHubName(repoName))
  const [description, setDescription] = useState('')
  const [owner, setOwner] = useState('')
  const [isPrivate, setPrivate] = useState(true)
  const [problem, setProblem] = useState<string | null>(null)

  useEffect(() => {
    ref.current?.showModal()
  }, [])
  useEffect(() => {
    if (owners && !owners.some((o) => o.login === owner)) setOwner(owners[0]?.login ?? '')
  }, [owners, owner])

  const close = () => setDialog(null)
  const nameProblem = githubNameProblem(name.trim())
  const onGitHub = remotes?.find((r) => r.github)
  const remote = !remotes?.some((r) => r.name === 'origin') ? 'origin' : 'github'
  const pushes = branch?.head && branch.oid ? branch.head : null

  const submit = async () => {
    setProblem(null)
    let result: PublishResult | null = null
    const ok = await run('Publishing', async (id) => {
      result = await window.api.publishRepository(id, {
        host,
        owner,
        name: name.trim(),
        description,
        private: isPrivate
      })
    })
    if (!ok || !result) return setProblem(takeError())
    const r: PublishResult = result
    close()
    if (r.pushError) {
      setError(`Created ${r.fullName} on ${hostLabel(host)} and added it as the remote “${r.remote}”, but the push failed: ${r.pushError}\n\nUse Push to try again.`)
    } else {
      setNotice(
        r.pushed
          ? `Published to ${r.fullName} and pushed ${r.pushed}.`
          : `Created ${r.fullName} on ${hostLabel(host)} and added it as “${r.remote}”. Commit, then Push to send your work.`
      )
      useStore.setState({
        noticeAction: { label: `Open on ${hostLabel(host)}`, run: () => void window.open(r.url, '_blank') }
      })
    }
  }

  const hostSelect = hosts.length > 1 && (
    <label>
      Publish to
      <select value={host} onChange={(e) => setHost(e.target.value)} disabled={!!busy}>
        {hosts.map((h) => (
          <option key={h} value={h}>
            {h === GITHUB_HOST ? 'GitHub.com' : `${h} (GitHub Enterprise)`}
          </option>
        ))}
      </select>
    </label>
  )

  return (
    <dialog ref={ref} className="dialog publish-dialog" onCancel={close} aria-label="Publish repository">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (!nameProblem && owner && !busy) void submit()
        }}
      >
        <h2>Publish repository</h2>
        {onGitHub ? (
          <>
            <p>
              This repository is on {hostLabel(onGitHub.github!.host)} already: the remote “{onGitHub.name}” is{' '}
              <strong>
                {onGitHub.github!.owner}/{onGitHub.github!.name}
              </strong>
              .
            </p>
            <div className="dialog-actions">
              <button type="button" onClick={close}>
                Close
              </button>
            </div>
          </>
        ) : !account ? (
          <>
            {hostSelect}
            <SignInFirst what="Publishing" host={host} onClose={close} />
          </>
        ) : (
          <>
            <p className="muted">
              Creates a repository on {hostLabel(host)} for this one and sends your work there.
            </p>
            {hostSelect}
            <label>
              Name
              <input
                autoFocus
                value={name}
                maxLength={100}
                spellCheck={false}
                aria-invalid={!!nameProblem}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            {nameProblem && name !== '' && <p className="field-error">{nameProblem}</p>}
            <label>
              Description (optional)
              <input value={description} maxLength={350} onChange={(e) => setDescription(e.target.value)} />
            </label>
            <OwnerSelect owners={owners} value={owner} onChange={setOwner} label="Owner" />
            {ownersError && <p className="field-error">{ownersError}</p>}
            <label className="check">
              <input type="checkbox" checked={isPrivate} onChange={(e) => setPrivate(e.target.checked)} />
              Keep this code private
            </label>
            <p className="muted publish-summary">
              Creates <strong>{owner ? `${owner}/${name.trim() || '…'}` : '…'}</strong>
              {isPrivate ? ' (private)' : ' (public: anyone can see it)'}, adds it as the remote “{remote}”
              {pushes ? (
                <>
                  {' '}
                  and pushes <strong>{pushes}</strong>.
                </>
              ) : (
                '. There are no commits to push yet.'
              )}
            </p>
            {problem && (
              <p className="field-error" role="alert">
                {problem}
              </p>
            )}
            <div className="dialog-actions">
              <button type="button" onClick={close}>
                Cancel
              </button>
              <button type="submit" className="primary" disabled={!!nameProblem || !owner || !!busy}>
                {busy === 'Publishing' ? 'Publishing…' : 'Publish repository'}
              </button>
            </div>
          </>
        )}
      </form>
    </dialog>
  )
}

/** Fork origin's GitHub repository and point origin at the fork (the original becomes upstream). */
export function ForkDialog() {
  const host = useStore((s) => s.remotes?.find((r) => r.name === 'origin')?.github?.host ?? GITHUB_HOST)
  const account = useStore((s) => accountFor(s, host))
  const busy = useStore((s) => s.busy)
  const repoId = useStore((s) => s.repoId)
  const { setDialog, run, setNotice } = useStore.getState()
  const ref = useRef<HTMLDialogElement>(null)
  const { owners, error: ownersError } = useOwners(!!account, host)
  const [info, setInfo] = useState<ForkInfo | null>(null)
  const [owner, setOwner] = useState('')
  const [problem, setProblem] = useState<string | null>(null)

  useEffect(() => {
    ref.current?.showModal()
  }, [])
  useEffect(() => {
    if (!account || !repoId) return
    let live = true
    window.api.forkInfo(repoId).then(
      (i) => live && setInfo(i),
      (e) => live && setProblem(errorMessage(e))
    )
    return () => {
      live = false
    }
  }, [account, repoId])
  useEffect(() => {
    if (owners && !owner) setOwner(owners[0]?.login ?? '')
  }, [owners, owner])

  const close = () => setDialog(null)
  const parent = info ? `${info.repo.owner}/${info.repo.name}` : ''
  const forkName = info ? `${owner || info.viewer}/${info.repo.name}` : ''
  const ownOrg = owners?.find((o) => o.login === owner)?.kind === 'org'

  const submit = async () => {
    setProblem(null)
    let done: Awaited<ReturnType<typeof window.api.forkRepository>> | null = null
    const ok = await run('Forking', async (id) => {
      done = await window.api.forkRepository(id, ownOrg ? owner : null)
    })
    if (!ok || !done) return setProblem(takeError())
    const r: Awaited<ReturnType<typeof window.api.forkRepository>> = done
    close()
    setNotice(
      `Forked ${r.parent} to ${r.fullName}. origin is now your fork (Push goes there); ${r.parent} is upstream, where pull requests go.` +
        (r.fetched ? '' : ` ${hostLabel(host)} is still preparing the fork: use Fetch in a moment.`)
    )
    useStore.setState({
      noticeAction: { label: `Open on ${hostLabel(host)}`, run: () => void window.open(r.url, '_blank') }
    })
  }

  return (
    <dialog ref={ref} className="dialog fork-dialog" onCancel={close} aria-label="Fork repository">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (info && !info.upstreamExists && owner && !busy) void submit()
        }}
      >
        <h2>Fork on {hostLabel(host)}</h2>
        {!account ? (
          <SignInFirst what="Forking" host={host} onClose={close} />
        ) : (
          <>
            {!info && !problem && <p className="muted">Checking the repository on {hostLabel(host)}…</p>}
            {info && info.upstreamExists && (
              <p>
                This repository already has a remote named “upstream”. Forking renames origin to upstream, so rename or
                remove that remote first.
              </p>
            )}
            {info && !info.upstreamExists && (
              <>
                {info.canPush === false ? (
                  <p>
                    Your account can’t push to <strong>{parent}</strong>. A fork is your own copy of it on {hostLabel(host)}: push your
                    branches there, then open pull requests to {parent}.
                  </p>
                ) : info.canPush ? (
                  <p>
                    You can already push to <strong>{parent}</strong>, so you don’t need a fork to contribute. Fork it if you
                    want your own copy.
                  </p>
                ) : (
                  <p>
                    A fork is your own copy of <strong>{parent}</strong> on {hostLabel(host)}: push your branches there, then open pull
                    requests to {parent}.
                  </p>
                )}
                <OwnerSelect owners={owners} value={owner} onChange={setOwner} label="Fork to" />
                {ownersError && <p className="field-error">{ownersError}</p>}
                <ul className="fork-changes">
                  <li>
                    <strong>origin</strong> becomes your fork, {forkName}: Push sends your branches there.
                  </li>
                  <li>
                    <strong>upstream</strong> is {parent}: Pull keeps bringing in its changes.
                  </li>
                </ul>
              </>
            )}
            {problem && (
              <p className="field-error" role="alert">
                {problem}
              </p>
            )}
            <div className="dialog-actions">
              <button type="button" onClick={close}>
                {info?.upstreamExists ? 'Close' : 'Cancel'}
              </button>
              {!info?.upstreamExists && (
                <button type="submit" className="primary" disabled={!info || !owner || !!busy}>
                  {busy === 'Forking' ? 'Forking…' : 'Fork repository'}
                </button>
              )}
            </div>
          </>
        )}
      </form>
    </dialog>
  )
}
