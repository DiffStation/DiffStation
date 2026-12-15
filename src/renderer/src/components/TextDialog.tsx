import { useEffect, useRef, useState } from 'react'

interface Props {
  title: string
  label: string
  placeholder?: string
  /** Starting text (selected, so typing replaces it). */
  initial?: string
  confirmLabel: string
  onSubmit(value: string): void
  onCancel(): void
}

/** A small modal with one text field (Electron does not support window.prompt). */
export function TextDialog({ title, label, placeholder, initial, confirmLabel, onSubmit, onCancel }: Props) {
  const [value, setValue] = useState(initial ?? '')
  const ref = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    ref.current?.showModal()
  }, [])

  return (
    <dialog ref={ref} className="dialog" onCancel={onCancel} aria-label={title}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (value.trim()) onSubmit(value.trim())
        }}
      >
        <h2>{title}</h2>
        <label>
          {label}
          <input autoFocus onFocus={(e) => e.target.select()} value={value} placeholder={placeholder} onChange={(e) => setValue(e.target.value)} />
        </label>
        <div className="dialog-actions">
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!value.trim()}>
            {confirmLabel}
          </button>
        </div>
      </form>
    </dialog>
  )
}
