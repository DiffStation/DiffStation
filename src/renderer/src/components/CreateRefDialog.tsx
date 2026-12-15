import { useEffect, useRef, useState } from 'react'
import { useStore } from '../store'

/** Characters and sequences Git refuses in branch and tag names (see git check-ref-format). */
const INVALID_REF = /[\s~^:?*[\\]|\.\.|@\{|^[-/.]|[/.]$|\.lock$|\/\//

/** Create a branch or a tag on a commit (from the History context menu). */
export function CreateRefDialog() {
  const target = useStore((s) => s.refTarget)
  const branches = useStore((s) => s.branches)
  const commits = useStore((s) => s.commits)
  const busy = useStore((s) => s.busy)
  const { setDialog, createBranchAt, createTag, setError } = useStore.getState()
  const ref = useRef<HTMLDialogElement>(null)
  const [name, setName] = useState('')
  const [checkout, setCheckout] = useState(true)
  const [message, setMessage] = useState('')
  const [problem, setProblem] = useState<string | null>(null)

  useEffect(() => {
    ref.current?.showModal()
  }, [])

  if (!target) return null
  const { kind, commit } = target
  const isBranch = kind === 'branch'
  const close = () => setDialog(null)
  const trimmed = name.trim()
  const invalid = !!trimmed && INVALID_REF.test(trimmed)
  // Tags are listed in the loaded history's decorations; Git reports any others when creating.
  const taken = isBranch
    ? branches.some((b) => !b.remote && b.name === trimmed)
    : commits.some((c) => c.refs.includes(`tag: ${trimmed}`))
  const short = commit.sha.slice(0, 7)

  const submit = async () => {
    setProblem(null)
    const ok = isBranch
      ? await createBranchAt(trimmed, commit, checkout)
      : await createTag(trimmed, commit, message.trim() ? message : null)
    if (ok) return close()
    // The error went to the app banner, hidden behind this dialog: show it here instead.
    setProblem(useStore.getState().error)
    setError(null)
  }

  return (
    <dialog
      ref={ref}
      className="dialog create-ref-dialog"
      onCancel={close}
      aria-label={isBranch ? 'Create a branch' : 'Create a tag'}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <h2>{isBranch ? 'Create a branch here' : 'Create a tag here'}</h2>
        <p className="muted create-ref-commit">
          At <span className="mono">{short}</span> {commit.subject}
        </p>
        <label>
          {isBranch ? 'Branch name' : 'Tag name'}
          <input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={isBranch ? 'feature/my-change' : 'v1.0.0'}
            aria-invalid={invalid || taken}
            spellCheck={false}
          />
        </label>
        {taken && (
          <p className="warn">
            A {isBranch ? 'branch' : 'tag'} named {trimmed} already exists.
          </p>
        )}
        {invalid && !taken && <p className="warn">Names cannot contain spaces, “..”, or ~ ^ : ? * [ \</p>}

        {isBranch ? (
          <label className="check">
            <input type="checkbox" checked={checkout} onChange={(e) => setCheckout(e.target.checked)} />
            Check out the new branch
          </label>
        ) : (
          <label>
            Message (optional)
            <textarea
              rows={3}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="Release notes. With a message, the tag also records who made it and when."
            />
          </label>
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
          <button type="submit" className="primary" disabled={!trimmed || invalid || taken || !!busy}>
            {isBranch ? 'Create branch' : 'Create tag'}
          </button>
        </div>
      </form>
    </dialog>
  )
}
