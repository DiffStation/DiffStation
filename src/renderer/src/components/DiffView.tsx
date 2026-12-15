import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { LineAction } from '../../../shared/patch'
import { buildDiffDoc, type DiffDoc } from '../diffDoc'
import { setDiffPrefs, useDiffPrefs } from '../diffPrefs'
import { DiffEditors, type ZoneSlot } from './diffEditors'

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

type MonacoModule = typeof import('../monaco')
let monacoModule: MonacoModule | null = null
let monacoLoading: Promise<MonacoModule> | null = null

/** Monaco is loaded the first time a diff is shown. */
function useMonaco(): { module: MonacoModule | null; error: string | null } {
  const [module, setModule] = useState(monacoModule)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (module) return
    monacoLoading ??= import('../monaco').then((m) => (monacoModule = m))
    let live = true
    monacoLoading.then(
      (m) => live && setModule(m),
      (e) => {
        monacoLoading = null
        if (live) setError(String(e?.message ?? e))
      }
    )
    return () => {
      live = false
    }
  }, [module])
  return { module, error }
}

const plural = (n: number, one: string) => `${n.toLocaleString()} ${one}${n === 1 ? '' : 's'}`

export function DiffView({ text, empty, actions = [], onLineAction, busy = false, onOpenFile }: Props) {
  const { module, error } = useMonaco()
  const doc = useMemo(() => buildDiffDoc(text), [text])
  const { layout, wrap } = useDiffPrefs()
  const split = layout === 'split'
  const interactive = actions.length > 0 && !!onLineAction
  const hasCode = doc.files.length > 0
  const [targets, setTargets] = useState<number[]>([])
  const [slots, setSlots] = useState<ZoneSlot[]>([])
  const [announcement, setAnnouncement] = useState('')
  const host = useRef<HTMLDivElement>(null)
  const editors = useRef<DiffEditors | null>(null)

  const run = (action: LineAction, lines: number[]) => {
    if (busy || lines.length === 0 || !onLineAction || !actions.includes(action)) return
    if (action === 'discard') {
      const what = lines.length === 1 ? 'this line' : `these ${lines.length} lines`
      if (!confirm(`Discard ${what}? This cannot be undone.`)) return
    }
    void onLineAction(action, lines)
  }
  const primary: LineAction = actions.includes('stage') ? 'stage' : 'unstage'

  // The editors call back into whatever this render's props are.
  const latest = useRef({ run, targets, primary, doc })
  latest.current = { run, targets, primary, doc }

  useEffect(() => {
    if (!module || !host.current || !hasCode) return
    const e = new DiffEditors(module, host.current, split, wrap, interactive, {
      onTargets: setTargets,
      onZones: setSlots,
      onAnnounce: setAnnouncement,
      onKey: (key) => {
        const { run, targets, primary } = latest.current
        run(key === 'primary' ? primary : 'discard', targets)
      }
    })
    editors.current = e
    e.setDoc(latest.current.doc)
    return () => {
      e.dispose()
      editors.current = null
      setSlots([])
      setTargets([])
    }
    // wrap is applied below without recreating the editors.
  }, [module, split, hasCode, interactive])

  useEffect(() => editors.current?.setDoc(doc), [doc])
  useEffect(() => editors.current?.setWrap(wrap), [wrap])

  if (!text) return <div className="diff empty">{empty}</div>

  const count = targets.length
  const added = doc.files.reduce((s, f) => s + f.added, 0)
  const removed = doc.files.reduce((s, f) => s + f.removed, 0)

  return (
    <div className="diff-pane">
      {hasCode && (
        <div className="diff-toolbar" role="toolbar" aria-label="Diff">
          {interactive ? (
            count === 0 ? (
              <span className="muted diff-hint">
                Select changed lines with the mouse or <kbd>Shift</kbd>+<kbd>↑↓</kbd>{' '}
                <span className="keys">
                  · <kbd>Enter</kbd> {primary === 'stage' ? 'stages' : 'unstages'}
                  {actions.includes('discard') && (
                    <>
                      {' '}
                      · <kbd>Del</kbd> discards
                    </>
                  )}{' '}
                  · <kbd>N</kbd> / <kbd>P</kbd> hunks
                </span>
              </span>
            ) : (
              <>
                <span>{plural(count, 'line')} selected</span>
                {actions.map((a) => (
                  <button
                    key={a}
                    className={a === 'discard' ? 'small danger' : 'small primary'}
                    disabled={busy}
                    onClick={() => run(a, targets)}
                  >
                    {ACTION_LABELS[a]} {count === 1 ? 'line' : 'lines'}
                  </button>
                ))}
              </>
            )
          ) : (
            <span className="muted diff-summary">
              {doc.files.length > 1 && <>{plural(doc.files.length, 'file')} · </>}
              <span className="diff-added">+{added.toLocaleString()}</span>{' '}
              <span className="diff-removed">−{removed.toLocaleString()}</span>
            </span>
          )}
          <span className="spacer" />
          {doc.files.length > 1 && (
            <select
              className="diff-file-jump"
              aria-label="Go to file"
              value=""
              onChange={(e) => editors.current?.revealFile(Number(e.target.value))}
            >
              <option value="" disabled>
                Go to file…
              </option>
              {doc.files.map((f, i) => (
                <option key={i} value={i}>
                  {f.title}
                </option>
              ))}
            </select>
          )}
          <div className="segmented" role="group" aria-label="Diff layout">
            <button className={`small ${split ? '' : 'active'}`} aria-pressed={!split} onClick={() => setDiffPrefs({ layout: 'inline' })}>
              Inline
            </button>
            <button className={`small ${split ? 'active' : ''}`} aria-pressed={split} onClick={() => setDiffPrefs({ layout: 'split' })}>
              Side by side
            </button>
          </div>
          {!split && (
            <button
              className="small"
              aria-pressed={wrap}
              title="Wrap long lines"
              onClick={() => setDiffPrefs({ wrap: !wrap })}
            >
              Wrap
            </button>
          )}
        </div>
      )}
      {doc.preamble.length > 0 && (
        <pre className={`diff-preamble ${hasCode ? '' : 'alone'}`} tabIndex={0} aria-label="Details">
          {doc.preamble.join('\n')}
        </pre>
      )}
      {hasCode &&
        (error ? (
          <div className="diff empty">Couldn’t load the diff viewer: {error}</div>
        ) : (
          <>
            {!module && <div className="diff empty">Loading…</div>}
            {/* Filled by DiffEditors, not React. */}
            <div ref={host} className={`diff-editors ${split ? 'split' : 'inline'}`} hidden={!module} />
          </>
        ))}
      {slots.map((s) =>
        createPortal(
          <ZoneContent
            slot={s}
            doc={doc}
            split={split}
            actions={interactive ? actions : []}
            busy={busy}
            run={run}
            onOpenFile={onOpenFile}
          />,
          s.node,
          s.key
        )
      )}
      <div className="sr-only" aria-live="polite">
        {announcement}
      </div>
    </div>
  )
}

interface ZoneProps {
  slot: ZoneSlot
  doc: DiffDoc
  split: boolean
  actions: LineAction[]
  busy: boolean
  run(action: LineAction, lines: number[]): void
  onOpenFile?(path: string, mode: 'history' | 'blame'): void
}

/** A file or hunk header inside the editor. In side by side, the text is on the left and the buttons on the right. */
function ZoneContent({ slot, doc, split, actions, busy, run, onOpenFile }: ZoneProps) {
  const { zone } = slot
  // The doc can be newer than the zones for one render.
  if (zone.kind === 'truncated') return <div className="md-zone-inner md-truncated">Diff truncated: too large to display</div>
  const showText = !split || slot.editor === 0
  const showButtons = !split || slot.editor === 1

  if (zone.kind === 'file') {
    const f = doc.files[zone.file]
    if (!f) return null
    return (
      <div className="md-zone-inner">
        <div className="md-file">
          {showText && (
            <>
              <span className="md-file-title" title={f.title}>
                {f.title}
              </span>
              <span className="diff-added">+{f.added}</span>
              <span className="diff-removed">−{f.removed}</span>
            </>
          )}
          {showButtons && onOpenFile && (
            <span className="md-actions">
              <button className="small ghost" onClick={() => onOpenFile(f.path, 'history')} title={`History of ${f.path}`}>
                History
              </button>
              <button className="small ghost" onClick={() => onOpenFile(f.path, 'blame')} title={`Blame ${f.path}`}>
                Blame
              </button>
            </span>
          )}
        </div>
        {showText && f.meta.map((m, i) => <div key={i} className="md-meta">{m}</div>)}
        {!showText && f.meta.map((_, i) => <div key={i} className="md-meta" />)}
      </div>
    )
  }

  const h = doc.hunks[zone.hunk]
  if (!h) return null
  return (
    <div className="md-zone-inner md-hunk">
      {showText && <span className="md-hunk-text">{h.header}</span>}
      {showButtons && actions.length > 0 && h.changes.length > 0 && (
        <span className="md-actions">
          {actions.map((a) => (
            <button
              key={a}
              className={`small ${a === 'discard' ? 'danger' : ''}`}
              disabled={busy}
              onClick={() => run(a, h.changes)}
            >
              {ACTION_LABELS[a]} hunk
            </button>
          ))}
        </span>
      )}
    </div>
  )
}
