import { useEffect, useRef } from 'react'
import { useStore } from '../store'

export function CloneProgressDialog() {
  const clone = useStore((s) => s.clone)
  const { cancelClone } = useStore.getState()
  const ref = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    ref.current?.showModal()
  }, [])

  if (!clone) return null
  const { name, progress, cancelling } = clone

  return (
    <dialog
      ref={ref}
      className="dialog clone-progress"
      aria-label={`Cloning ${name}`}
      // Escape must not just hide the dialog while Git keeps running.
      onCancel={(e) => e.preventDefault()}
    >
      <h2>Cloning {name}</h2>
      <div
        className="progress"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={progress.percent}
        aria-valuetext={`${progress.phase} ${progress.percent}%`}
      >
        <div className="progress-fill" style={{ width: `${progress.percent}%` }} />
      </div>
      <div className="progress-text">
        <span>{cancelling ? 'Cancelling…' : progress.phase}</span>
        <span>{progress.percent}%</span>
      </div>
      <p className="progress-detail" title={progress.detail}>
        {progress.detail}
      </p>
      <div className="dialog-actions">
        <button onClick={cancelClone} disabled={cancelling}>
          Cancel
        </button>
      </div>
    </dialog>
  )
}
