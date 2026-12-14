import { useEffect, useRef, useState } from 'react'
import type { ResetMode, ResetPreview } from '../../../shared/api'
import { errorMessage, useStore } from '../store'

type UserMode = Exclude<ResetMode, 'keep'>

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
/** "They are" / "It is" / "2 of them are" / "1 of them is" */
const someOf = (n: number, total: number) =>
  n === total ? (n === 1 ? 'It is' : 'They are') : `${n} of them ${n === 1 ? 'is' : 'are'}`

/** Reset the current branch to the commit in resetTarget, after showing what that does. */
export function ResetDialog() {
  const target = useStore((s) => s.resetTarget)
  const repoId = useStore((s) => s.repoId)
  const busy = useStore((s) => s.busy)
  const { setDialog, resetTo } = useStore.getState()
  const ref = useRef<HTMLDialogElement>(null)

  const [preview, setPreview] = useState<ResetPreview | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [mode, setMode] = useState<UserMode>('mixed')
  const [understood, setUnderstood] = useState(false)

  useEffect(() => {
    ref.current?.showModal()
  }, [])

  useEffect(() => {
    if (!repoId || !target) return
    window.api.resetPreview(repoId, target.sha).then(setPreview, (e) => setProblem(errorMessage(e)))
  }, [repoId, target])

  const close = () => setDialog(null)
  if (!target) return null

  const short = target.sha.slice(0, 7)
  const where = preview?.branch ?? 'HEAD'
  const loses = mode === 'hard' && !!preview && preview.changedFiles > 0
  const already = !!preview && preview.removed === 0 && preview.added === 0

  const options: { mode: UserMode; label: string; text: string }[] = [
    {
      mode: 'soft',
      label: 'Soft',
      text: 'Keep all changes, staged. Handy to redo the last commits as one.'
    },
    {
      mode: 'mixed',
      label: 'Mixed',
      text: 'Keep all changes, unstaged. Your files are not touched.'
    },
    {
      mode: 'hard',
      label: 'Hard',
      text: 'Discard all changes: files become exactly as in this commit. Untracked files are kept.'
    }
  ]

  return (
    <dialog ref={ref} className="dialog reset-dialog" onCancel={close} aria-label="Reset branch">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (!preview) return
          void resetTo(mode, preview.head).then((ok) => {
            if (ok) return close()
            // Show the error here: the app's error banner is behind this dialog.
            const { error, setError } = useStore.getState()
            setProblem(error)
            setError(null)
          })
        }}
      >
        <h2>
          Reset {where} to {short}
        </h2>
        <p className="reset-target">
          <span className="commit-sha">{short}</span> {target.subject}
        </p>

        {problem && <p className="warn" role="alert">{problem}</p>}
        {!preview && !problem && <p className="muted">Checking what this changes…</p>}

        {preview && (
          <>
            <ul className="reset-summary">
              {already && <li>{where} is already at this commit: only the staged/unstaged changes are affected.</li>}
              {preview.removed > 0 && (
                <li>
                  <strong>{plural(preview.removed, 'commit')}</strong> leave {where}.
                  {preview.unreferenced > 0 &&
                    ` ${someOf(preview.unreferenced, preview.removed)} on no other branch or tag: Undo (right after) or the reflog can bring them back.`}
                </li>
              )}
              {preview.added > 0 && (
                <li>
                  {where} gains {plural(preview.added, 'commit')}: this commit is on another line of history.
                </li>
              )}
              {preview.pushed > 0 && (
                <li className="warn-text">
                  {someOf(preview.pushed, preview.removed)} already pushed to{' '}
                  {preview.upstream}. Pushing after this needs a force push; pulling brings them back.
                </li>
              )}
            </ul>

            <fieldset className="reset-mode" disabled={!!preview.blocked}>
              <legend>What happens to the changes</legend>
              {options.map((o) => (
                <label key={o.mode} className={`check ${mode === o.mode ? 'chosen' : ''}`}>
                  <input
                    type="radio"
                    name="mode"
                    checked={mode === o.mode}
                    onChange={() => {
                      setMode(o.mode)
                      setUnderstood(false)
                    }}
                  />
                  <span>
                    <strong>{o.label}</strong> <span className="muted">{o.text}</span>
                  </span>
                </label>
              ))}
            </fieldset>

            {loses && (
              <div className="warn" role="alert">
                <p>
                  {plural(preview.changedFiles, 'changed file')} will be <strong>permanently lost</strong>: uncommitted
                  changes are not in any commit, so Undo cannot bring them back.
                </p>
                <label className="check">
                  <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
                  Discard my uncommitted changes
                </label>
              </div>
            )}
            {preview.blocked && (
              <p className="warn" role="alert">
                {preview.blocked}
              </p>
            )}
          </>
        )}

        <div className="dialog-actions">
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button
            type="submit"
            className={mode === 'hard' ? 'danger' : 'primary'}
            disabled={!preview || !!preview.blocked || !!busy || (loses && !understood)}
          >
            {mode === 'hard' ? 'Hard reset' : 'Reset'} {where}
          </button>
        </div>
      </form>
    </dialog>
  )
}
