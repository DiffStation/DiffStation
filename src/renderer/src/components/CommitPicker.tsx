// Pick what one side of Compare is: a branch, remote branch or tag, or any commit in its history.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Commit, RefNames } from '../../../shared/api'
import { relativeTime } from '../format'
import { errorMessage } from '../store'

const FIRST = 200
const MOST = 5000

/** How a picked commit is written in the Compare box. */
export const shortSha = (sha: string) => sha.slice(0, 12)

interface Props {
  repoId: string
  names: RefNames | null
  /** The side's current value: opens on that branch when it is one. */
  value: string
  /** Otherwise, this branch (the checked-out one). */
  fallback: string | null
  /** Which side, for labels. */
  side: string
  /** Where to open: the button's rectangle. */
  anchor: DOMRect
  onPick(ref: string, commit: Commit | null): void
  onClose(): void
}

export function CommitPicker({ repoId, names, value, fallback, side, anchor, onPick, onClose }: Props) {
  const all = useMemo(() => (names ? [...names.local, ...names.remote, ...names.tags] : []), [names])
  const [ref, setRef] = useState(() => (all.includes(value.trim()) ? value.trim() : (fallback ?? 'HEAD')))
  useEffect(() => {
    // The names arrived after opening: start on the side's branch if it is one.
    if (all.includes(value.trim())) setRef(value.trim())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all])
  const [limit, setLimit] = useState(FIRST)
  const [list, setList] = useState<{ ref: string; commits: Commit[]; more: boolean } | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const box = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let live = true
    setProblem(null)
    window.api.refCommits(repoId, ref, limit).then(
      (r) => live && setList({ ref, commits: r.commits, more: r.more }),
      (e) => {
        if (!live) return
        setList(null)
        setProblem(errorMessage(e))
      }
    )
    return () => {
      live = false
    }
  }, [repoId, ref, limit])

  useEffect(() => search.current?.focus(), [])
  // Closes on a click outside or Escape.
  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) onClose()
    }
    document.addEventListener('pointerdown', down, true)
    return () => document.removeEventListener('pointerdown', down, true)
  }, [onClose])

  // Below the button, kept on screen.
  const [pos, setPos] = useState({ left: anchor.left, top: anchor.bottom + 4 })
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const w = el.offsetWidth
    const h = el.offsetHeight
    const left = Math.max(8, Math.min(anchor.left, window.innerWidth - w - 8))
    const top = anchor.bottom + 4 + h > window.innerHeight - 8 ? Math.max(8, anchor.top - 4 - h) : anchor.bottom + 4
    setPos({ left, top })
  }, [anchor])

  const q = query.trim().toLowerCase()
  const shown = useMemo(() => {
    const commits = list?.ref === ref ? list.commits : []
    if (!q) return commits
    return commits.filter((c) => c.sha.startsWith(q) || c.subject.toLowerCase().includes(q) || c.author.toLowerCase().includes(q))
  }, [list, ref, q])
  const loading = !problem && list?.ref !== ref
  const filled = list?.ref === ref

  const group = (label: string, items: string[]) =>
    items.length ? (
      <optgroup label={label}>
        {items.map((n) => (
          <option key={n} value={n}>
            {n}
          </option>
        ))}
      </optgroup>
    ) : null

  return (
    <div
      ref={box}
      className="commit-picker"
      role="dialog"
      aria-label={`Choose the ${side} side`}
      style={{ left: pos.left, top: pos.top }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation()
          onClose()
        }
      }}
    >
      <div className="commit-picker-bar">
        <label className="commit-picker-ref">
          <span className="muted">Branch</span>
          <select
            value={ref}
            onChange={(e) => {
              setRef(e.target.value)
              setLimit(FIRST)
            }}
            aria-label="Branch, remote branch or tag"
          >
            {!all.includes(ref) && <option value={ref}>{ref}</option>}
            {names && group('Branches', names.local)}
            {names && group('Remote branches', names.remote)}
            {names && group('Tags', names.tags)}
          </select>
        </label>
        <input
          ref={search}
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Filter by message, author or id"
          aria-label="Filter commits"
          spellCheck={false}
        />
      </div>
      <ul className="commit-picker-list" aria-label={`Commits on ${ref}`}>
        <li>
          <button type="button" className="commit-picker-item tip" onClick={() => onPick(ref, null)}>
            <span className="commit-picker-subject">
              <strong>{ref}</strong> <span className="muted">· the {names?.tags.includes(ref) ? 'tag' : 'branch'} itself, wherever it points</span>
            </span>
          </button>
        </li>
        {shown.map((c) => (
          <li key={c.sha}>
            <button type="button" className="commit-picker-item" onClick={() => onPick(shortSha(c.sha), c)} title={`${c.subject}\n${c.author} · ${new Date(c.timestamp).toLocaleString()}\n${c.sha}`}>
              <span className="commit-picker-subject">{c.subject || <span className="muted">(no message)</span>}</span>
              <span className="stash-meta">
                <span>{c.author}</span>
                <span>{relativeTime(c.timestamp)}</span>
                <span className="commit-sha">{c.sha.slice(0, 7)}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      <div className="commit-picker-foot muted">
        {problem ? (
          <span className="warn">{problem}</span>
        ) : loading ? (
          'Loading commits…'
        ) : filled && q && !shown.length ? (
          `No commit in the newest ${list.commits.length.toLocaleString()} matches.`
        ) : filled ? (
          <>
            <span>
              {q ? `${shown.length.toLocaleString()} of ` : ''}
              {list.commits.length.toLocaleString()} newest commits
            </span>
            {list.more && limit < MOST && (
              <button type="button" className="small ghost" onClick={() => setLimit((n) => Math.min(MOST, n * 4))}>
                Show older
              </button>
            )}
          </>
        ) : null}
      </div>
    </div>
  )
}
