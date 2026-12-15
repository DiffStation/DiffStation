import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { InteractiveRebasePreview, RebaseAction, RebaseStep, RebaseTodoCommit } from '../../../shared/api'
import { relativeTime } from '../format'
import { errorMessage, useStore } from '../store'

const ACTIONS: { id: RebaseAction; label: string; key: string; hint: string }[] = [
  { id: 'pick', label: 'Pick', key: 'p', hint: 'Keep the commit as it is' },
  { id: 'reword', label: 'Reword', key: 'r', hint: 'Keep the changes, change the message' },
  { id: 'squash', label: 'Squash', key: 's', hint: 'Combine into the commit above, and combine the messages' },
  { id: 'fixup', label: 'Fixup', key: 'f', hint: 'Combine into the commit above, keep only its message' },
  { id: 'drop', label: 'Drop', key: 'd', hint: 'Remove the commit and its changes' }
]

interface Row {
  sha: string
  action: RebaseAction
}

/** For each row: the index of the commit it ends up in (itself, or the kept commit above it), or null if dropped. */
function leaders(rows: Row[]): (number | null)[] {
  let leader: number | null = null
  return rows.map((r, i) => {
    if (r.action === 'drop') return null
    if (r.action === 'pick' || r.action === 'reword') return (leader = i)
    return leader
  })
}

/** Edit the current branch's recent history: reorder, reword, squash, fixup, drop. */
export function InteractiveRebaseDialog() {
  const from = useStore((s) => s.interactiveFrom)
  const repoId = useStore((s) => s.repoId)
  const busy = useStore((s) => s.busy)
  const { setDialog, interactiveRebase, setError } = useStore.getState()
  const ref = useRef<HTMLDialogElement>(null)
  const listRef = useRef<HTMLOListElement>(null)
  const [preview, setPreview] = useState<InteractiveRebasePreview | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [rows, setRows] = useState<Row[]>([])
  // Messages the user typed, by the sha of the commit they belong to (reword, or a squash's first commit).
  const [messages, setMessages] = useState<Record<string, string>>({})
  const [autostash, setAutostash] = useState(true)
  const [problem, setProblem] = useState<string | null>(null)
  const [dragging, setDragging] = useState<number | null>(null)
  const [dropAt, setDropAt] = useState<number | null>(null)

  useEffect(() => {
    ref.current?.showModal()
  }, [])

  useEffect(() => {
    if (!repoId || !from) return
    window.api.interactiveRebasePreview(repoId, from.sha).then(
      (p) => {
        setPreview(p)
        setRows(p.commits.map((c) => ({ sha: c.sha, action: 'pick' })))
      },
      (e) => setLoadError(errorMessage(e))
    )
  }, [repoId, from])

  const bySha = useMemo(() => new Map((preview?.commits ?? []).map((c) => [c.sha, c])), [preview])
  const lead = useMemo(() => leaders(rows), [rows])

  if (!from) return null
  const close = () => setDialog(null)
  const commit = (sha: string) => bySha.get(sha) as RebaseTodoCommit

  /** Rows combined (squash / fixup) into row i. */
  const members = (i: number) => rows.filter((r, j) => j !== i && lead[j] === i)
  const squashedInto = (i: number) => members(i).some((r) => r.action === 'squash')
  const needsMessage = (i: number) => lead[i] === i && (rows[i].action === 'reword' || squashedInto(i))
  const defaultMessage = (i: number) =>
    [commit(rows[i].sha).message, ...members(i).filter((r) => r.action === 'squash').map((r) => commit(r.sha).message)].join('\n\n')
  const messageFor = (i: number) => messages[rows[i].sha] ?? defaultMessage(i)

  const setAction = (i: number, action: RebaseAction) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, action } : r)))
  const move = (at: number, to: number) => {
    if (to < 0 || to >= rows.length || at === to) return
    setRows((rs) => {
      const next = [...rs]
      const [r] = next.splice(at, 1)
      next.splice(to, 0, r)
      return next
    })
  }
  const focusRow = (i: number) =>
    requestAnimationFrame(() => listRef.current?.querySelectorAll<HTMLElement>('.ir-row')[i]?.focus())

  const onRowKey = (e: KeyboardEvent, i: number) => {
    if (e.target !== e.currentTarget) return // typing in the row's select
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault()
      const to = i + (e.key === 'ArrowUp' ? -1 : 1)
      if (to >= 0 && to < rows.length) {
        move(i, to)
        focusRow(to)
      }
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault()
      focusRow(Math.max(0, Math.min(rows.length - 1, i + (e.key === 'ArrowUp' ? -1 : 1))))
    } else if (!e.ctrlKey && !e.metaKey && !e.altKey) {
      const a = ACTIONS.find((a) => a.key === e.key.toLowerCase())
      if (a) {
        e.preventDefault()
        setAction(i, a.id)
      }
    }
  }

  // Validation, mirrored by the main process.
  const firstKept = rows.findIndex((r) => r.action !== 'drop')
  const firstKeptCombines = firstKept !== -1 && (rows[firstKept].action === 'squash' || rows[firstKept].action === 'fixup')
  const allDropped = rows.length > 0 && firstKept === -1
  const emptyMessage = rows.some((_, i) => needsMessage(i) && !messageFor(i).trim())

  const original = preview?.commits ?? []
  const changedAt = rows.findIndex(
    (r, i) => r.sha !== original[i]?.sha || r.action !== 'pick' || (needsMessage(i) && messageFor(i).trim() !== commit(r.sha).message.trim())
  )
  const changed = changedAt !== -1
  // Commits from the first change on get new ids; any already pushed then need a force push.
  const rewrittenPushed = changed ? original.slice(changedAt).filter((c) => c.pushed).length : 0
  const result = rows.filter((r) => r.action === 'pick' || r.action === 'reword').length
  const counts = Object.fromEntries(ACTIONS.map((a) => [a.id, rows.filter((r) => r.action === a.id).length])) as Record<RebaseAction, number>
  const moved = rows.some((r, i) => r.sha !== original[i]?.sha)

  const summaryParts = [
    moved && 'reordered',
    counts.reword && `${counts.reword} reworded`,
    counts.squash + counts.fixup && `${counts.squash + counts.fixup} combined`,
    counts.drop && `${counts.drop} dropped`
  ].filter(Boolean) as string[]
  const summary = `${original.length} ${original.length === 1 ? 'commit' : 'commits'} → ${result}${summaryParts.length ? ` (${summaryParts.join(', ')})` : ''}`

  const blocked = preview?.blocked ?? null
  const canStart =
    !!preview && !blocked && changed && !firstKeptCombines && !allDropped && !emptyMessage && !busy

  const start = async () => {
    if (!preview) return
    setProblem(null)
    const steps: RebaseStep[] = rows.map((r, i) => ({
      sha: r.sha,
      action: r.action,
      message: needsMessage(i) ? messageFor(i) : null
    }))
    const ok = await interactiveRebase(
      { base: preview.base, expectedHead: preview.head, steps, autostash: preview.changedFiles > 0 && autostash },
      summary,
      rewrittenPushed > 0
    )
    if (ok) return close()
    setProblem(useStore.getState().error)
    setError(null)
  }

  return (
    <dialog ref={ref} className="dialog ir-dialog" onCancel={close} aria-labelledby="ir-title">
      <h2 id="ir-title">Edit history of {preview?.branch ?? '…'}</h2>
      <p className="muted ir-intro">
        Oldest first: commits are replayed from top to bottom. Drag rows (or Alt+↑/↓) to reorder. Keys on a row:{' '}
        {ACTIONS.map((a, i) => (
          <span key={a.id}>
            <kbd>{a.key.toUpperCase()}</kbd> {a.label.toLowerCase()}
            {i < ACTIONS.length - 1 ? ', ' : '.'}
          </span>
        ))}
      </p>

      {loadError && (
        <p className="warn" role="alert">
          {loadError}
        </p>
      )}
      {!preview && !loadError && <p className="muted">Loading…</p>}
      {blocked && (
        <p className="warn" role="alert">
          {blocked}
        </p>
      )}

      {preview && !blocked && (
        <ol className="ir-list" ref={listRef} aria-label="Commits, oldest first">
          {rows.map((r, i) => {
            const c = commit(r.sha)
            const into = lead[i] !== null && lead[i] !== i ? rows[lead[i]!] : null
            const badFirst = i === firstKept && firstKeptCombines
            return (
              <li
                key={r.sha}
                className={`ir-item ${dragging === i ? 'dragging' : ''} ${dropAt === i && dragging !== null && dragging !== i ? (dragging < i ? 'drop-below' : 'drop-above') : ''}`}
                onDragOver={(e) => {
                  if (dragging === null) return
                  e.preventDefault()
                  setDropAt(i)
                }}
                onDrop={(e) => {
                  e.preventDefault()
                  if (dragging !== null) move(dragging, i)
                  setDragging(null)
                  setDropAt(null)
                }}
              >
                <div
                  className={`ir-row action-${r.action} ${into ? 'combined' : ''}`}
                  tabIndex={0}
                  draggable
                  onDragStart={(e) => {
                    setDragging(i)
                    e.dataTransfer.effectAllowed = 'move'
                    e.dataTransfer.setData('text/plain', r.sha)
                  }}
                  onDragEnd={() => {
                    setDragging(null)
                    setDropAt(null)
                  }}
                  onKeyDown={(e) => onRowKey(e, i)}
                  aria-label={`${ACTIONS.find((a) => a.id === r.action)!.label} ${c.subject}`}
                >
                  <span className="ir-handle" aria-hidden title="Drag to reorder">
                    ⠿
                  </span>
                  <select
                    value={r.action}
                    onChange={(e) => setAction(i, e.target.value as RebaseAction)}
                    aria-label={`Action for ${c.subject}`}
                    title={ACTIONS.find((a) => a.id === r.action)!.hint}
                  >
                    {ACTIONS.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.label}
                      </option>
                    ))}
                  </select>
                  <span className="mono ir-sha">{c.sha.slice(0, 7)}</span>
                  <span className="ir-subject" title={c.message}>
                    {into && <span className="ir-into">↳ </span>}
                    {c.subject}
                  </span>
                  {c.pushed && (
                    <span className="tag" title={`Already on ${preview.upstream}`}>
                      pushed
                    </span>
                  )}
                  <span className="muted ir-meta" title={new Date(c.timestamp).toLocaleString()}>
                    {c.author} · {relativeTime(c.timestamp)}
                  </span>
                  <span className="ir-move">
                    <button type="button" className="ghost small" disabled={i === 0} onClick={() => move(i, i - 1)} aria-label="Move up" title="Move up (Alt+↑)">
                      ↑
                    </button>
                    <button type="button" className="ghost small" disabled={i === rows.length - 1} onClick={() => move(i, i + 1)} aria-label="Move down" title="Move down (Alt+↓)">
                      ↓
                    </button>
                  </span>
                </div>
                {badFirst && (
                  <p className="warn ir-note">There is no kept commit above this one to combine it into.</p>
                )}
                {needsMessage(i) && (
                  <div className="ir-message">
                    <label htmlFor={`ir-msg-${r.sha}`}>
                      {squashedInto(i) ? 'Message for the combined commit' : 'New message'}
                    </label>
                    <textarea
                      id={`ir-msg-${r.sha}`}
                      rows={Math.min(8, Math.max(3, messageFor(i).split('\n').length + 1))}
                      value={messageFor(i)}
                      onChange={(e) => setMessages((m) => ({ ...m, [r.sha]: e.target.value }))}
                      spellCheck
                    />
                    {messages[r.sha] !== undefined && messages[r.sha] !== defaultMessage(i) && squashedInto(i) && (
                      <button
                        type="button"
                        className="link"
                        onClick={() =>
                          setMessages((m) => {
                            const rest = { ...m }
                            delete rest[r.sha]
                            return rest
                          })
                        }
                      >
                        Use the combined messages again
                      </button>
                    )}
                    {!messageFor(i).trim() && <p className="warn ir-note">Enter a message.</p>}
                  </div>
                )}
              </li>
            )
          })}
        </ol>
      )}

      {preview && !blocked && (
        <div className="ir-footer">
          <p className="ir-summary">{changed ? summary : 'No changes yet.'}</p>
          {allDropped && <p className="warn">Every commit would be dropped. To remove them all, use Reset instead.</p>}
          {rewrittenPushed > 0 && (
            <p className="warn">
              {rewrittenPushed} of the rewritten commits {rewrittenPushed === 1 ? 'is' : 'are'} already on {preview.upstream}.
              Afterwards you will need to force push, which replaces them for everyone using that branch.
            </p>
          )}
          {preview.changedFiles > 0 && (
            <label className="check">
              <input type="checkbox" checked={autostash} onChange={(e) => setAutostash(e.target.checked)} />
              Stash my {preview.changedFiles} uncommitted {preview.changedFiles === 1 ? 'change' : 'changes'} first, and
              re-apply {preview.changedFiles === 1 ? 'it' : 'them'} after
            </label>
          )}
        </div>
      )}

      {problem && (
        <p className="warn" role="alert">
          {problem}
        </p>
      )}
      <div className="dialog-actions">
        <span className="muted hint">Undo is offered afterwards. Conflicts stop it for you to resolve or abort.</span>
        <button type="button" onClick={close}>
          Cancel
        </button>
        <button
          type="button"
          className="primary"
          disabled={!canStart || (preview!.changedFiles > 0 && !autostash)}
          onClick={() => void start()}
        >
          Rewrite history
        </button>
      </div>
    </dialog>
  )
}
