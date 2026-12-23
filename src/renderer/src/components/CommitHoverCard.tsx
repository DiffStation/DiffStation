import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Commit } from '../../../shared/api'
import { relativeTime } from '../format'

/** Whole messages already read (a commit's never changes), newest last. */
const messages = new Map<string, string>()
const KEPT = 300

/** A commit's whole message: the subject at once, the rest when read (cached). */
function useMessage(repoId: string | null, commit: Commit): { text: string; loading: boolean } {
  const key = `${repoId}\0${commit.sha}`
  const [loaded, setLoaded] = useState<{ key: string; text: string } | null>(() => (messages.has(key) ? { key, text: messages.get(key)! } : null))
  useEffect(() => {
    if (!repoId) return
    const kept = messages.get(key)
    if (kept !== undefined) {
      setLoaded({ key, text: kept })
      return
    }
    let live = true
    window.api.commitMessage(repoId, commit.sha).then(
      (text) => {
        messages.set(key, text)
        while (messages.size > KEPT) messages.delete(messages.keys().next().value!)
        if (live) setLoaded({ key, text })
      },
      () => live && setLoaded({ key, text: commit.subject })
    )
    return () => {
      live = false
    }
  }, [key])
  return loaded?.key === key ? { text: loaded.text, loading: false } : { text: commit.subject, loading: true }
}

const exact = (ms: number) => {
  const d = new Date(ms)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`
}

/**
 * The card shown while the pointer rests on a commit: its whole message, who made it and when,
 * and its full ID. Below the row at the pointer, or above it when there is no room below.
 */
export function CommitHoverCard({
  repoId,
  commit,
  row,
  x,
  hint
}: {
  repoId: string | null
  commit: Commit
  /** The row's place on screen. */
  row: DOMRect
  /** The pointer's x when the card was asked for. */
  x: number
  hint: string
}) {
  const { text, loading } = useMessage(repoId, commit)
  const ref = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null)
  const nl = text.indexOf('\n')
  const subject = nl < 0 ? text : text.slice(0, nl)
  const body = nl < 0 ? '' : text.slice(nl + 1).replace(/^\n+/, '')

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const w = el.offsetWidth
    const h = el.offsetHeight
    const left = Math.max(8, Math.min(x - 24, window.innerWidth - w - 8))
    const below = row.bottom + 4
    const top = below + h > window.innerHeight - 8 && row.top - h - 4 > 8 ? row.top - h - 4 : Math.min(below, window.innerHeight - h - 8)
    setPlace((p) => (p && p.left === left && p.top === top ? p : { left, top }))
  }, [text, row, x])

  return (
    <div
      ref={ref}
      id="commit-hover-card"
      className="commit-hover-card"
      role="tooltip"
      style={place ? { left: place.left, top: place.top } : { left: -9999, top: 0 }}
    >
      <div className="chc-subject">{subject}</div>
      {body && <pre className="chc-body">{body}</pre>}
      {loading && <div className="chc-loading muted">Reading the message…</div>}
      <div className="chc-meta">
        <span>
          <strong>{commit.author}</strong> {commit.email && <span className="muted">&lt;{commit.email}&gt;</span>}
        </span>
        <span className="muted">
          {exact(commit.timestamp)} · {relativeTime(commit.timestamp)}
        </span>
        <span className="chc-sha">{commit.sha}</span>
      </div>
      <div className="chc-hint muted">{hint}</div>
    </div>
  )
}
