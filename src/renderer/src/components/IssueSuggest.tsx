// "#" in the commit message suggests the repository's open issues; picking one inserts "#123".
import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { Issue } from '../../../shared/api'
import { useStore } from '../store'

const MAX = 8

/** Issues matching what follows the "#": a number prefix, or words of the title. */
export function matchIssues(issues: Issue[], text: string): Issue[] {
  const q = text.trim().toLowerCase()
  if (!q) return issues.slice(0, MAX)
  const byNumber = /^\d+$/.test(q) ? issues.filter((i) => String(i.number).startsWith(q)) : []
  const words = q.split(/[\s-]+/).filter(Boolean)
  const byTitle = issues.filter((i) => !byNumber.includes(i) && words.every((w) => i.title.toLowerCase().includes(w)))
  return [...byNumber, ...byTitle].slice(0, MAX)
}

type Field = HTMLInputElement | HTMLTextAreaElement

/** Wire a text field to the suggestions: pass `ref`, `onKeyDown`, `update` (on change, click and caret moves) and render `popup`. */
export function useIssueSuggest<T extends Field>(value: string, setValue: (v: string) => void) {
  const ref = useRef<T>(null)
  const [query, setQuery] = useState<{ start: number; text: string } | null>(null)
  const [active, setActive] = useState(0)
  const issues = useStore((s) => (s.repoId && s.issueSuggest?.repoId === s.repoId ? s.issueSuggest.issues : null))
  const matches = useMemo(() => (query && issues ? matchIssues(issues, query.text) : []), [query, issues])

  /** Look at the text before the caret: "#" (after a space, a bracket or the start) and what follows it. */
  const update = () => {
    const el = ref.current
    if (!el) return
    const caret = el.selectionStart ?? 0
    if (caret !== el.selectionEnd) return setQuery(null)
    const m = /(?:^|[\s([{])#([\p{L}\p{N}_-]{0,40})$/u.exec(el.value.slice(0, caret))
    if (!m) return setQuery(null)
    setQuery((q) => {
      const next = { start: caret - m[1].length - 1, text: m[1] }
      if (!q || q.start !== next.start) setActive(0)
      return next
    })
    void useStore.getState().loadIssueSuggestions()
  }

  const pick = (issue: Issue) => {
    const el = ref.current
    if (!el || !query) return
    const caret = el.selectionStart ?? value.length
    const insert = `#${issue.number}`
    const rest = value.slice(caret)
    const next = value.slice(0, query.start) + insert + (rest.startsWith(' ') ? '' : ' ') + rest
    setValue(next)
    setQuery(null)
    const at = query.start + insert.length + 1
    // After React has put the new value in the field.
    setTimeout(() => {
      el.focus()
      el.setSelectionRange(at, at)
    }, 0)
  }

  /** Returns true when the key was for the suggestions (the field should ignore it). */
  const onKeyDown = (e: KeyboardEvent<T>): boolean => {
    if (!query || matches.length === 0) return false
    const handled = () => {
      e.preventDefault()
      e.stopPropagation()
      return true
    }
    if (e.key === 'ArrowDown') {
      setActive((a) => (a + 1) % matches.length)
      return handled()
    }
    if (e.key === 'ArrowUp') {
      setActive((a) => (a - 1 + matches.length) % matches.length)
      return handled()
    }
    if ((e.key === 'Enter' && !e.ctrlKey && !e.metaKey) || e.key === 'Tab') {
      pick(matches[Math.min(active, matches.length - 1)])
      return handled()
    }
    if (e.key === 'Escape') {
      setQuery(null)
      return handled()
    }
    return false
  }

  const popup: ReactNode =
    query && matches.length > 0 ? (
      <ul className="issue-suggest" role="listbox" aria-label="Issues">
        {matches.map((issue, i) => (
          <li key={issue.number} role="option" aria-selected={i === active}>
            <button
              type="button"
              tabIndex={-1}
              className={i === active ? 'active' : ''}
              // Keep the focus (and the caret) in the field.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(issue)}
              onMouseEnter={() => setActive(i)}
            >
              <span className="issue-suggest-number">#{issue.number}</span>
              <span className="issue-suggest-title">{issue.title}</span>
            </button>
          </li>
        ))}
      </ul>
    ) : null

  return { ref, update, onKeyDown, popup, close: () => setQuery(null) }
}
