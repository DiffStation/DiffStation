import { useCallback, useEffect, useRef, useState } from 'react'
import type { ForcePushPreview } from '../../../shared/api'
import { relativeTime } from '../format'
import { errorMessage, useStore } from '../store'

/** Review what a force push overwrites, then push with a lease on exactly that state. */
export function ForcePushDialog() {
  const repoId = useStore((s) => s.repoId)
  const busy = useStore((s) => s.busy)
  const { setDialog, forcePush, run } = useStore.getState()
  const ref = useRef<HTMLDialogElement>(null)
  const [preview, setPreview] = useState<ForcePushPreview | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [understood, setUnderstood] = useState(false)
  const [fetchedAt, setFetchedAt] = useState<number | null>(null)

  useEffect(() => {
    ref.current?.showModal()
  }, [])

  const load = useCallback(() => {
    if (!repoId) return
    setPreview(null)
    setUnderstood(false)
    window.api.forcePushPreview(repoId).then(setPreview, (e) => setProblem(errorMessage(e)))
  }, [repoId])
  useEffect(load, [load])

  const close = () => setDialog(null)
  const takeError = () => {
    const { error, setError } = useStore.getState()
    setError(null)
    return error
  }

  const target = preview ? `${preview.remote}/${preview.remoteBranch}` : 'the remote branch'
  const losing = (preview?.overwritten ?? 0) > 0
  const n = (k: number, word: string) => `${k} ${word}${k === 1 ? '' : 's'}`

  return (
    <dialog ref={ref} className="dialog force-push-dialog" onCancel={close} aria-label="Force push">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (!preview) return
          void forcePush(preview.localSha, preview.remoteSha, target).then((ok) => (ok ? close() : setProblem(takeError())))
        }}
      >
        <h2>Force push {preview?.branch ?? ''}</h2>
        {!preview && !problem && <p className="muted">Comparing with the remote…</p>}
        {preview && (
          <>
            <p>
              Replace <strong>{target}</strong> (<span className="commit-sha">{preview.remoteSha.slice(0, 7)}</span>) with your{' '}
              <strong>{preview.branch}</strong> (<span className="commit-sha">{preview.localSha.slice(0, 7)}</span>).
            </p>
            {losing ? (
              <div className="warn-box" role="alert">
                <p>
                  <strong>{n(preview.overwritten, 'commit')}</strong> on {target} {preview.overwritten === 1 ? 'is' : 'are'} not in your
                  branch and will be removed from it, for everyone:
                </p>
                <ul className="lost-commits">
                  {preview.lost.map((c) => (
                    <li key={c.sha}>
                      <span className="commit-sha">{c.sha.slice(0, 7)}</span> {c.subject}{' '}
                      <span className="muted">
                        · {c.author} · {relativeTime(c.timestamp)}
                      </span>
                    </li>
                  ))}
                  {preview.overwritten > preview.lost.length && (
                    <li className="muted">…and {preview.overwritten - preview.lost.length} more</li>
                  )}
                </ul>
                <p className="muted small-print">
                  If you rebased or amended, these are usually your own old versions of the same commits.
                </p>
                {preview.isDefaultBranch && (
                  <p>
                    <strong>{target} is the remote's default branch.</strong> Others build on it; rewriting it can break their
                    clones.
                  </p>
                )}
                <label className="check">
                  <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
                  Remove {n(preview.overwritten, 'commit')} from {target}
                </label>
              </div>
            ) : (
              <p className="muted">
                Nothing on {target} is lost: it only gains {n(preview.ahead, 'commit')}. A normal Push would do the same.
              </p>
            )}
            <p className="muted lease-note">
              <strong>With lease:</strong> if anyone pushed to {target} since{' '}
              {fetchedAt ? 'you fetched just now' : 'your last fetch'}, Git refuses and nothing is overwritten.{' '}
              <button
                type="button"
                className="link"
                disabled={!!busy}
                onClick={() => {
                  setProblem(null)
                  void run('Fetching', (id) => window.api.fetch(id)).then((ok) => {
                    if (ok) {
                      setFetchedAt(Date.now())
                      load()
                    } else setProblem(takeError())
                  })
                }}
              >
                Fetch now to check
              </button>
            </p>
          </>
        )}
        {problem && (
          <p className="warn" role="alert">
            {problem}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="danger" disabled={!preview || (losing && !understood) || !!busy}>
            Force push
          </button>
        </div>
      </form>
    </dialog>
  )
}
