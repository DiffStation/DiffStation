import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { buildCommands, fuzzy, type Command } from '../commands'
import { shortcut } from '../keys'
import { useStore } from '../store'

const RECENT_KEY = 'diffstation.recentCommands'
const MAX_RECENT = 5
const MAX_SHOWN = 200

function readRecent(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]')
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

function remember(id: string): void {
  localStorage.setItem(RECENT_KEY, JSON.stringify([id, ...readRecent().filter((x) => x !== id)].slice(0, MAX_RECENT)))
}

interface Result {
  command: Command
  /** Matched positions in "group: title". */
  at: number[]
  recent?: boolean
}

/** Text with the matched characters (positions from `offset` on) marked. */
function marked(text: string, at: Set<number>, offset: number): ReactNode {
  const parts: ReactNode[] = []
  let run = ''
  let runMarked = false
  const flush = (key: number) => {
    if (run) parts.push(runMarked ? <mark key={key}>{run}</mark> : run)
    run = ''
  }
  for (let i = 0; i < text.length; i++) {
    const m = at.has(offset + i)
    if (m !== runMarked) {
      flush(i)
      runMarked = m
    }
    run += text[i]
  }
  flush(text.length)
  return parts
}

export function CommandPalette() {
  // Everything: commands depend on much of the state, and the palette is open only briefly.
  const state = useStore()
  const { setDialog } = useStore.getState()
  const commands = useMemo(() => buildCommands(state), [state])
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const ref = useRef<HTMLDialogElement>(null)
  const listRef = useRef<HTMLUListElement>(null)

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    ref.current?.showModal()
    return () => previous?.focus?.()
  }, [])

  const results = useMemo<Result[]>(() => {
    if (!query.trim()) {
      const byId = new Map(commands.map((c) => [c.id, c]))
      const recent = readRecent()
        .map((id) => byId.get(id))
        .filter((c): c is Command => !!c && !c.disabled)
      const ids = new Set(recent.map((c) => c.id))
      return [...recent.map((command) => ({ command, at: [], recent: true })), ...commands.filter((c) => !ids.has(c.id)).map((command) => ({ command, at: [] }))]
    }
    const scored: (Result & { score: number; order: number })[] = []
    commands.forEach((command, order) => {
      // The title counts most ("hist" → "Go to: History" before "History: Search commits"),
      // then group and title together ("sw fea" → "Switch to: feature"), then the keywords.
      const offset = command.group.length + 2
      const t = fuzzy(query, command.title)
      const m = t ? { score: t.score + 30, at: t.at.map((i) => i + offset) } : fuzzy(query, `${command.group}: ${command.title}`)
      const k = m ? null : command.keywords ? fuzzy(query, command.keywords) : null
      if (!m && !k) return
      const score = (m ? m.score : k!.score - 40) - (command.disabled ? 1000 : 0)
      scored.push({ command, at: m?.at ?? [], score, order })
    })
    return scored.sort((a, b) => b.score - a.score || a.order - b.order)
  }, [commands, query])

  const shown = results.slice(0, MAX_SHOWN)
  const current = shown[Math.min(active, shown.length - 1)]

  useEffect(() => {
    listRef.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [active, query])

  const close = () => setDialog(null)
  const run = (r: Result | undefined) => {
    if (!r || r.command.disabled) return
    remember(r.command.id)
    close()
    r.command.run()
  }
  const move = (delta: number) => {
    if (!shown.length) return
    const i = Math.min(active, shown.length - 1)
    // Arrows wrap around; page keys stop at the ends.
    const next = Math.abs(delta) === 1 ? (i + delta + shown.length) % shown.length : Math.max(0, Math.min(shown.length - 1, i + delta))
    setActive(next)
  }

  return (
    <dialog
      ref={ref}
      className="palette"
      aria-label="Command palette"
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onClick={(e) => {
        // A click on the backdrop (the dialog element itself, outside the panel) closes it.
        if (e.target === ref.current) close()
      }}
    >
      <div className="palette-panel">
        <input
          autoFocus
          className="palette-input"
          value={query}
          placeholder="Type a command, a branch or a repository…"
          spellCheck={false}
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={current ? `palette-${shown.indexOf(current)}` : undefined}
          aria-label="Command"
          onChange={(e) => {
            setQuery(e.target.value)
            setActive(0)
          }}
          onKeyDown={(e) => {
            const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 }[e.key]
            if (step) {
              e.preventDefault()
              move(step)
            } else if (e.key === 'Enter') {
              e.preventDefault()
              run(current)
            }
          }}
        />
        <ul className="palette-list" id="palette-list" role="listbox" ref={listRef} aria-label="Commands">
          {shown.map((r, i) => {
            const { command: c } = r
            const at = new Set(r.at)
            const selected = r === current
            return (
              <li
                key={c.id}
                id={`palette-${i}`}
                role="option"
                aria-selected={selected}
                aria-disabled={!!c.disabled || undefined}
                className={`palette-item ${selected ? 'active' : ''} ${c.disabled ? 'disabled' : ''}`}
                onMouseMove={() => i !== active && setActive(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => run(r)}
              >
                <span className="palette-group">{marked(c.group, at, 0)}</span>
                <span className="palette-title">{marked(c.title, at, c.group.length + 2)}</span>
                {r.recent && i === 0 && <span className="palette-recent">recently used</span>}
                <span className="palette-side">{c.disabled ? <span className="muted">{c.disabled}</span> : c.keys ? <kbd>{shortcut(c.keys)}</kbd> : null}</span>
              </li>
            )
          })}
          {!shown.length && <li className="palette-none muted">No matching commands</li>}
        </ul>
        <div className="palette-footer muted">
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> to move · <kbd>Enter</kbd> to run · <kbd>Esc</kbd> to close
          </span>
          {results.length > MAX_SHOWN && <span>Showing {MAX_SHOWN} of {results.length}: type to narrow down</span>}
        </div>
      </div>
    </dialog>
  )
}
