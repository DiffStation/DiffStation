import { useEffect, useRef, useState, type KeyboardEvent } from 'react'

export interface MenuItem {
  label: string
  hint?: string
  disabled?: boolean
  /** Draw a divider above this item (starts a new group). */
  separator?: boolean
  onSelect(): void
}

/** A small popup menu at (x, y): arrow keys move, Escape / Tab / outside click close. */
export function ContextMenu(props: { x: number; y: number; label: string; items: MenuItem[]; onClose(): void }) {
  const { x, y, label, items, onClose } = props
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: x, top: y })
  // Latest onClose without re-running the effect (the parent passes a new function each render).
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  useEffect(() => {
    const el = ref.current
    if (!el) return
    // Keep the menu inside the window.
    const r = el.getBoundingClientRect()
    setPos({
      left: Math.max(4, Math.min(x, window.innerWidth - r.width - 4)),
      top: Math.max(4, Math.min(y, window.innerHeight - r.height - 4))
    })
    el.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()

    const onDown = (e: MouseEvent) => {
      if (!el.contains(e.target as Node)) closeRef.current()
    }
    const onBlur = () => closeRef.current()
    document.addEventListener('mousedown', onDown)
    window.addEventListener('blur', onBlur)
    window.addEventListener('resize', onBlur)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('resize', onBlur)
    }
  }, [x, y])

  const onKeyDown = (e: KeyboardEvent) => {
    const buttons = [...(ref.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])]
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement)
    if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault()
      onClose()
    } else if (e.key === 'ArrowDown' && buttons.length) {
      e.preventDefault()
      buttons[(i + 1) % buttons.length].focus()
    } else if (e.key === 'ArrowUp' && buttons.length) {
      e.preventDefault()
      buttons[(i - 1 + buttons.length) % buttons.length].focus()
    }
  }

  return (
    <div
      ref={ref}
      className="context-menu"
      role="menu"
      aria-label={label}
      style={{ left: pos.left, top: pos.top }}
      onKeyDown={onKeyDown}
    >
      {items.map((item, i) => [
        item.separator && i > 0 ? <div key={`sep-${i}`} role="separator" className="menu-sep" /> : null,
        <button
          key={item.label}
          role="menuitem"
          disabled={item.disabled}
          title={item.hint}
          onClick={() => {
            onClose()
            item.onSelect()
          }}
        >
          <span>{item.label}</span>
          {item.hint && <span className="menu-hint">{item.hint}</span>}
        </button>
      ])}
    </div>
  )
}
