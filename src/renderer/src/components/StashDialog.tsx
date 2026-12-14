import { useEffect, useRef, useState } from 'react'
import { useStore } from '../store'

type Mode = 'all' | 'staged'

/** Save the working copy's changes as a stash entry. */
export function StashDialog() {
  const files = useStore((s) => s.status?.files ?? [])
  const branch = useStore((s) => s.status?.branch.head)
  const { setDialog, saveStash } = useStore.getState()
  const ref = useRef<HTMLDialogElement>(null)

  const untracked = files.filter((f) => f.worktree === '?').length
  const tracked = files.length - untracked
  const staged = files.filter((f) => f.index !== null).length

  const [message, setMessage] = useState('')
  const [includeUntracked, setIncludeUntracked] = useState(true)
  const [mode, setMode] = useState<Mode>('all')

  useEffect(() => {
    ref.current?.showModal()
  }, [])

  const close = () => setDialog(null)
  const count =
    mode === 'staged' ? staged : tracked + (includeUntracked ? untracked : 0)
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

  return (
    <dialog ref={ref} className="dialog stash-dialog" onCancel={close} aria-label="Stash changes">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          close()
          void saveStash({ message, includeUntracked: mode === 'all' && includeUntracked, stagedOnly: mode === 'staged' })
        }}
      >
        <h2>Stash changes</h2>
        <p className="muted">
          Puts changes aside and gives you a clean working copy{branch ? ` on ${branch}` : ''}. Apply them again
          later from Stashes, on this or any other branch.
        </p>
        <label>
          Message (optional)
          <input
            autoFocus
            value={message}
            maxLength={200}
            placeholder="e.g. Half-done login form"
            onChange={(e) => setMessage(e.target.value.replace(/[\r\n]/g, ' '))}
          />
        </label>

        <fieldset className="stash-mode">
          <legend>What to stash</legend>
          <label className="check">
            <input type="radio" name="mode" checked={mode === 'all'} onChange={() => setMode('all')} />
            All changes
          </label>
          <label className="check indent">
            <input
              type="checkbox"
              checked={includeUntracked}
              disabled={mode !== 'all' || untracked === 0}
              onChange={(e) => setIncludeUntracked(e.target.checked)}
            />
            Include untracked (new) files{untracked ? ` (${untracked})` : ''}
          </label>
          <label className="check">
            <input
              type="radio"
              name="mode"
              checked={mode === 'staged'}
              disabled={staged === 0}
              onChange={() => setMode('staged')}
            />
            Only staged changes{staged ? ` (${staged})` : ' (none staged)'}
          </label>
        </fieldset>

        <div className="dialog-actions">
          <span className="muted grow">{count ? `${plural(count, 'file')} will be stashed` : 'Nothing to stash'}</span>
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={count === 0}>
            Stash
          </button>
        </div>
      </form>
    </dialog>
  )
}
