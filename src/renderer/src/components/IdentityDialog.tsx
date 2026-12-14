import { useEffect, useRef, useState } from 'react'
import type { IdentityScope } from '../../../shared/api'
import { errorMessage, useStore } from '../store'

/** Ask for the name and email Git records in commits (user.name / user.email). */
export function IdentityDialog() {
  const identity = useStore((s) => s.identity)
  const account = useStore((s) => s.account)
  const repoId = useStore((s) => s.repoId)
  const repo = useStore((s) => s.repos.find((r) => r.id === s.repoId))
  const { setDialog, loadIdentity, setError } = useStore.getState()
  const ref = useRef<HTMLDialogElement>(null)

  const noreply = account ? `${account.id}+${account.login}@users.noreply.github.com` : null
  const [name, setName] = useState(identity?.effective.name ?? identity?.global.name ?? account?.name ?? '')
  const [email, setEmail] = useState(identity?.effective.email ?? identity?.global.email ?? account?.email ?? noreply ?? '')
  const [scope, setScope] = useState<IdentityScope>('global')
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  useEffect(() => {
    ref.current?.showModal()
  }, [])

  const close = () => setDialog(null)

  const save = async () => {
    setSaving(true)
    setProblem(null)
    try {
      await window.api.setGitIdentity(name, email, scope, scope === 'repo' ? repoId : null)
      await loadIdentity()
      setError(null)
      close()
    } catch (e) {
      setProblem(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <dialog ref={ref} className="dialog identity-dialog" onCancel={close} aria-label="Your Git identity">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <h2>Who are you?</h2>
        <p className="muted">
          Git records a name and email address in every commit. They become visible to anyone who can see the
          repository{noreply ? ', so you may prefer your GitHub no-reply address' : ''}.
        </p>

        <label>
          Name
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Ada Lovelace" />
        </label>
        <label>
          Email
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="ada@example.com"
          />
        </label>
        {account && (
          <div className="identity-suggestions">
            {account.email && account.email !== email && (
              <button type="button" className="small ghost" onClick={() => setEmail(account.email!)}>
                Use {account.email}
              </button>
            )}
            {noreply && noreply !== email && (
              <button type="button" className="small ghost" onClick={() => setEmail(noreply)}>
                Use GitHub no-reply address
              </button>
            )}
          </div>
        )}

        <fieldset className="identity-scope">
          <legend>Use for</legend>
          <label className="check">
            <input type="radio" name="scope" checked={scope === 'global'} onChange={() => setScope('global')} />
            All repositories on this computer
          </label>
          {repo && (
            <label className="check">
              <input type="radio" name="scope" checked={scope === 'repo'} onChange={() => setScope('repo')} />
              Only {repo.name}
            </label>
          )}
        </fieldset>

        {problem && (
          <p className="warn" role="alert">
            {problem}
          </p>
        )}

        <div className="dialog-actions">
          <button type="button" onClick={close}>
            Later
          </button>
          <button type="submit" className="primary" disabled={saving || !name.trim() || !email.trim()}>
            Save
          </button>
        </div>
      </form>
    </dialog>
  )
}
