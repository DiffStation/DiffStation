import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { parseDiff, type DiffRow } from '../../../shared/diff'
import type { LineAction } from '../../../shared/patch'

const ACTION_LABELS: Record<LineAction, string> = {
  stage: 'Stage',
  unstage: 'Unstage',
  discard: 'Discard'
}

interface Props {
  text: string
  empty: string
  /** Line actions available for this diff. Omit (or empty) for a read-only diff. */
  actions?: LineAction[]
  /** Apply an action to the given raw line indices. Resolves when done. */
  onLineAction?(action: LineAction, lines: number[]): Promise<void> | void
  busy?: boolean
  /** Show History / Blame buttons on file headers. */
  onOpenFile?(path: string, mode: 'history' | 'blame'): void
}

const isChange = (r: DiffRow) => r.kind === 'add' || r.kind === 'del'

/** Mouse drag in progress: adding or removing the dragged range, on top of `base`. */
interface Drag {
  anchor: number
  mode: 'add' | 'remove'
  base: Set<number>
}

export function DiffView({ text, empty, actions = [], onLineAction, busy = false, onOpenFile }: Props) {
  const rows = useMemo(() => parseDiff(text), [text])
  const interactive = actions.length > 0 && !!onLineAction
  const [selected, setSelected] = useState<Set<number>>(() => new Set())
  /** Changed line the keyboard cursor is on (raw index), or null. */
  const [cursor, setCursor] = useState<number | null>(null)
  const [announcement, setAnnouncement] = useState('')
  // Range selection: Shift extends from `anchor`, on top of the selection as it was then (`base`).
  const anchor = useRef<{ raw: number; base: Set<number> } | null>(null)
  const drag = useRef<Drag | null>(null)
  const container = useRef<HTMLDivElement>(null)

  // A new diff (other file, or the same file after a change) clears the selection.
  useEffect(() => {
    setSelected(new Set())
    setCursor(null)
    anchor.current = null
  }, [text])

  // A drag ends wherever the mouse is released.
  useEffect(() => {
    const end = () => (drag.current = null)
    window.addEventListener('mouseup', end)
    return () => window.removeEventListener('mouseup', end)
  }, [])

  const changes = useMemo(() => rows.filter(isChange), [rows])
  const position = useMemo(() => new Map(changes.map((r, i) => [r.raw, i])), [changes])
  const hunkLines = useMemo(() => {
    const map = new Map<number, number[]>()
    for (const r of changes) map.set(r.hunk, [...(map.get(r.hunk) ?? []), r.raw])
    return map
  }, [changes])

  // Keep the cursor line visible.
  useEffect(() => {
    if (cursor === null) return
    container.current?.querySelector(`[data-raw="${cursor}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [cursor])

  if (!text) return <div className="diff empty">{empty}</div>

  /** Changed lines between two raw indices, inclusive. */
  const range = (a: number, b: number) => {
    const [from, to] = [Math.min(a, b), Math.max(a, b)]
    return changes.filter((r) => r.raw >= from && r.raw <= to).map((r) => r.raw)
  }

  const setAnchor = (raw: number, base: Set<number>) => (anchor.current = { raw, base: new Set(base) })

  const describe = (raw: number, sel: Set<number>) => {
    const r = changes[position.get(raw)!]
    const what = r.kind === 'add' ? `Added line ${r.newNo}` : `Removed line ${r.oldNo}`
    return `${what}${sel.has(raw) ? ', selected' : ''}: ${r.text.trim() || 'blank'}. ${sel.size} selected.`
  }

  const moveTo = (raw: number, extend: boolean) => {
    let next = selected
    if (extend) {
      if (!anchor.current) setAnchor(cursor ?? raw, selected)
      next = new Set([...anchor.current!.base, ...range(anchor.current!.raw, raw)])
      setSelected(next)
    } else {
      setAnchor(raw, selected)
    }
    setCursor(raw)
    setAnnouncement(describe(raw, next))
  }

  const toggle = (raw: number) => {
    const next = new Set(selected)
    if (next.has(raw)) next.delete(raw)
    else next.add(raw)
    setSelected(next)
    setAnchor(raw, next)
    return next
  }

  const run = (action: LineAction, lines: number[]) => {
    if (busy || lines.length === 0 || !onLineAction || !actions.includes(action)) return
    if (action === 'discard') {
      const what = lines.length === 1 ? 'this line' : `these ${lines.length} lines`
      if (!confirm(`Discard ${what}? This cannot be undone.`)) return
    }
    void onLineAction(action, lines)
  }

  /** Lines a keyboard action applies to: the selection, or else the cursor line. */
  const target = () => (selected.size > 0 ? [...selected] : cursor !== null ? [cursor] : [])

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!interactive || changes.length === 0 || e.target !== e.currentTarget) return
    const i = cursor === null ? -1 : position.get(cursor)!
    const at = (k: number) => changes[Math.max(0, Math.min(changes.length - 1, k))].raw
    const hunkStart = (dir: 1 | -1) => {
      const hunk = cursor === null ? (dir === 1 ? -1 : Infinity) : changes[i].hunk
      const r = dir === 1 ? changes.find((c) => c.hunk > hunk) : [...changes].reverse().find((c) => c.hunk < hunk)
      return r ? hunkLines.get(r.hunk)![0] : null
    }
    const key = e.key
    let handled = true

    if (key === 'ArrowDown' || key === 'j') moveTo(at(i + 1), e.shiftKey)
    else if (key === 'ArrowUp' || key === 'k') moveTo(at(i === -1 ? 0 : i - 1), e.shiftKey)
    else if (key === 'Home') moveTo(at(0), e.shiftKey)
    else if (key === 'End') moveTo(at(changes.length - 1), e.shiftKey)
    else if (key === 'n' || key === 'p') {
      const raw = hunkStart(key === 'n' ? 1 : -1)
      if (raw !== null) moveTo(raw, false)
    } else if (key === ' ') {
      const raw = cursor ?? at(0)
      setCursor(raw)
      setAnnouncement(describe(raw, toggle(raw)))
    } else if (key === 'a' && (e.ctrlKey || e.metaKey)) {
      const all = new Set(changes.map((r) => r.raw))
      setSelected(all)
      setAnnouncement(`All ${all.size} changed lines selected.`)
    } else if (key === 'Escape' && selected.size > 0) {
      setSelected(new Set())
      anchor.current = null
      setAnnouncement('Selection cleared.')
    } else if (key === 'Enter') run(actions.includes('stage') ? 'stage' : 'unstage', target())
    else if (key === 'Delete' || key === 'Backspace') run('discard', target())
    else handled = false

    if (handled) e.preventDefault()
  }

  const onRowMouseDown = (e: MouseEvent, raw: number) => {
    if (e.button !== 0) return
    e.preventDefault() // no text selection while selecting lines
    container.current?.focus({ preventScroll: true })
    if (e.shiftKey && anchor.current) {
      setSelected(new Set([...anchor.current.base, ...range(anchor.current.raw, raw)]))
    } else {
      const mode = selected.has(raw) ? 'remove' : 'add'
      drag.current = { anchor: raw, mode, base: new Set(selected) }
      const next = new Set(selected)
      if (mode === 'add') next.add(raw)
      else next.delete(raw)
      setSelected(next)
      setAnchor(raw, next)
    }
    setCursor(raw)
  }

  const onRowMouseEnter = (raw: number) => {
    const d = drag.current
    if (!d) return
    const next = new Set(d.base)
    for (const r of range(d.anchor, raw)) {
      if (d.mode === 'add') next.add(r)
      else next.delete(r)
    }
    setSelected(next)
    setCursor(raw)
  }

  const count = selected.size
  const primary = actions.includes('stage') ? 'Enter stages' : 'Enter unstages'

  return (
    <div className="diff-pane">
      {interactive && (
        <div className="diff-toolbar" role="toolbar" aria-label="Line actions">
          {count === 0 ? (
            <span className="muted">
              Click or drag to select changed lines.{' '}
              <span className="keys">
                <kbd>↑</kbd>
                <kbd>↓</kbd> move · <kbd>Space</kbd> select · <kbd>Shift</kbd>+<kbd>↑↓</kbd> extend · {primary}
                {actions.includes('discard') ? (
                  <>
                    {' '}
                    · <kbd>Del</kbd> discards
                  </>
                ) : null}
              </span>
            </span>
          ) : (
            <>
              <span>
                {count} line{count === 1 ? '' : 's'} selected
              </span>
              {actions.map((a) => (
                <button
                  key={a}
                  className={a === 'discard' ? 'small danger' : 'small primary'}
                  disabled={busy}
                  onClick={() => run(a, [...selected])}
                >
                  {ACTION_LABELS[a]} {count === 1 ? 'line' : 'lines'}
                </button>
              ))}
              <button className="small ghost" onClick={() => setSelected(new Set())}>
                Clear
              </button>
            </>
          )}
        </div>
      )}
      <div
        ref={container}
        className={`diff ${interactive ? 'interactive' : ''}`}
        role={interactive ? 'listbox' : 'region'}
        aria-label={interactive ? 'Changed lines: arrow keys to move, Space to select' : 'Diff'}
        aria-multiselectable={interactive || undefined}
        aria-activedescendant={interactive && cursor !== null ? `dl-${cursor}` : undefined}
        tabIndex={interactive ? 0 : undefined}
        onKeyDown={onKeyDown}
        onFocus={(e) => {
          // Entering with Tab puts the cursor on the first change.
          if (interactive && e.target === e.currentTarget && cursor === null && changes.length > 0) {
            setCursor(changes[0].raw)
            setAnnouncement(describe(changes[0].raw, selected))
          }
        }}
      >
        {rows.map((r) => {
          if (r.kind === 'hunk' && interactive && hunkLines.has(r.hunk)) {
            return (
              <div key={r.raw} className="dl hunk" role="presentation">
                <span className="code">{r.text}</span>
                <span className="hunk-actions">
                  {actions.map((a) => (
                    <button
                      key={a}
                      className={`small ${a === 'discard' ? 'danger' : ''}`}
                      disabled={busy}
                      onClick={() => run(a, hunkLines.get(r.hunk)!)}
                    >
                      {ACTION_LABELS[a]} hunk
                    </button>
                  ))}
                </span>
              </div>
            )
          }
          if (r.kind === 'file' && onOpenFile && r.path) {
            const path = r.path
            return (
              <div key={r.raw} className="dl file with-actions" role={interactive ? 'presentation' : undefined}>
                <span className="ln" />
                <span className="ln" />
                <span className="code">{r.text}</span>
                <span className="hunk-actions">
                  <button className="small ghost" onClick={() => onOpenFile(path, 'history')} title={`History of ${path}`}>
                    History
                  </button>
                  <button className="small ghost" onClick={() => onOpenFile(path, 'blame')} title={`Blame ${path}`}>
                    Blame
                  </button>
                </span>
              </div>
            )
          }
          const selectable = interactive && isChange(r)
          const classes = [
            'dl',
            r.kind,
            selectable && 'selectable',
            selected.has(r.raw) && 'selected',
            selectable && cursor === r.raw && 'cursor'
          ]
          return (
            <div
              key={r.raw}
              id={selectable ? `dl-${r.raw}` : undefined}
              data-raw={selectable ? r.raw : undefined}
              className={classes.filter(Boolean).join(' ')}
              role={selectable ? 'option' : interactive ? 'presentation' : undefined}
              aria-selected={selectable ? selected.has(r.raw) : undefined}
              onMouseDown={selectable ? (e) => onRowMouseDown(e, r.raw) : undefined}
              onMouseEnter={selectable ? () => onRowMouseEnter(r.raw) : undefined}
            >
              <span className="ln">{r.oldNo ?? ''}</span>
              <span className="ln">{r.newNo ?? ''}</span>
              <span className="code">{r.text || ' '}</span>
            </div>
          )
        })}
      </div>
      {interactive && (
        <div className="sr-only" aria-live="polite">
          {announcement}
        </div>
      )}
    </div>
  )
}
