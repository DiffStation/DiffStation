import { useEffect, useMemo, useState } from 'react'
import type { ConflictInfo, RepoOperation } from '../../../shared/api'
import { joinLines, merge3, splitText, type MergeChunk } from '../../../shared/merge3'
import { errorMessage, useStore } from '../store'

type Choice = 'ours' | 'theirs' | 'ours-theirs' | 'theirs-ours' | 'custom'
interface Resolution {
  choice: Choice
  /** Text for 'custom'. */
  text?: string
}
type Conflict = Extract<MergeChunk, { kind: 'conflict' }>

function sideLabels(op: RepoOperation | null, branch: string | null): { ours: string; theirs: string } {
  switch (op?.kind) {
    case 'rebase':
      return { ours: 'Current (branch being rebased onto)', theirs: 'Incoming (your commit)' }
    case 'cherry-pick':
      return { ours: `Current (${branch ?? 'HEAD'})`, theirs: 'Incoming (cherry-picked commit)' }
    case 'revert':
      return { ours: `Current (${branch ?? 'HEAD'})`, theirs: 'Incoming (reverted change)' }
    default:
      return { ours: `Current (${branch ?? 'HEAD'})`, theirs: 'Incoming' }
  }
}

function resolvedLines(c: Conflict, r: Resolution | undefined): string[] | null {
  switch (r?.choice) {
    case 'ours':
      return c.ours
    case 'theirs':
      return c.theirs
    case 'ours-theirs':
      return [...c.ours, ...c.theirs]
    case 'theirs-ours':
      return [...c.theirs, ...c.ours]
    case 'custom':
      return r.text ? r.text.split('\n') : []
    default:
      return null
  }
}

export function MergeEditor({ repoId, path }: { repoId: string; path: string }) {
  const status = useStore((s) => s.status)
  const busy = useStore((s) => s.busy)
  const { run } = useStore.getState()
  const labels = sideLabels(status?.operation ?? null, status?.branch.head ?? null)

  const [info, setInfo] = useState<ConflictInfo | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [resolutions, setResolutions] = useState<Record<number, Resolution>>({})

  useEffect(() => {
    let cancelled = false
    setInfo(null)
    setLoadError(null)
    setResolutions({})
    window.api.conflictInfo(repoId, path).then(
      (i) => !cancelled && setInfo(i),
      (e) => !cancelled && setLoadError(errorMessage(e))
    )
    return () => {
      cancelled = true
    }
  }, [repoId, path])

  const merged = useMemo(() => {
    if (!info?.textMergeable || info.ours === null || info.theirs === null) return null
    const ours = splitText(info.ours)
    const theirs = splitText(info.theirs)
    const base = info.base === null ? null : splitText(info.base).lines
    return {
      chunks: merge3(ours.lines, base, theirs.lines),
      eol: ours.eol,
      finalNewline: ours.finalNewline || theirs.finalNewline
    }
  }, [info])

  if (loadError) return <div className="diff empty">{loadError}</div>
  if (!info) return <div className="diff empty">Loading conflict…</div>

  if (!merged) {
    const reason =
      info.ours === null
        ? 'The current version deleted this file, and the incoming version changed it.'
        : info.theirs === null
          ? 'The incoming version deleted this file, and the current version changed it.'
          : 'This file is binary or not UTF-8 text, so it can’t be merged line by line.'
    const pick = (side: 'ours' | 'theirs') =>
      void run('Resolving', (id) => window.api.resolveConflictWithSide(id, path, side))
    return (
      <div className="merge-editor">
        <header className="merge-header">
          <strong>{path}</strong>
        </header>
        <div className="merge-sidepick">
          <p>{reason}</p>
          <div className="merge-sidepick-actions">
            <button disabled={!!busy} onClick={() => pick('ours')}>
              {info.ours === null ? 'Delete the file' : `Keep ${labels.ours.toLowerCase()}`}
            </button>
            <button disabled={!!busy} onClick={() => pick('theirs')}>
              {info.theirs === null ? 'Delete the file' : `Keep ${labels.theirs.toLowerCase()}`}
            </button>
          </div>
        </div>
      </div>
    )
  }

  const conflicts = merged.chunks.filter((c): c is Conflict => c.kind === 'conflict')
  const resolvedCount = conflicts.filter((_, i) => resolutions[i]).length
  const allResolved = resolvedCount === conflicts.length

  const setChoice = (i: number, r: Resolution) => setResolutions((prev) => ({ ...prev, [i]: r }))
  const acceptAll = (choice: 'ours' | 'theirs') =>
    setResolutions(Object.fromEntries(conflicts.map((_, i) => [i, { choice }])))

  const save = () => {
    let n = 0
    const lines = merged.chunks.flatMap((c) => (c.kind === 'ok' ? c.lines : (resolvedLines(c, resolutions[n++]) ?? [])))
    const content = joinLines(lines, merged.eol, merged.finalNewline)
    void run('Resolving', (id) => window.api.resolveConflict(id, path, content))
  }

  let conflictIndex = 0
  return (
    <div className="merge-editor">
      <header className="merge-header">
        <div>
          <strong>{path}</strong>{' '}
          <span className="muted">
            {conflicts.length === 0
              ? 'Git reported a conflict, but the versions merge cleanly.'
              : `${resolvedCount} of ${conflicts.length} conflict${conflicts.length === 1 ? '' : 's'} resolved`}
          </span>
        </div>
        <div className="merge-header-actions">
          {conflicts.length > 0 && (
            <>
              <button className="small" onClick={() => acceptAll('ours')}>
                Accept all current
              </button>
              <button className="small" onClick={() => acceptAll('theirs')}>
                Accept all incoming
              </button>
            </>
          )}
          <button className="small primary" disabled={!allResolved || !!busy} onClick={save}>
            Save & mark resolved
          </button>
        </div>
      </header>
      <p className="merge-note muted">
        Built from the original versions of both sides. Edits made to this file in another editor are replaced when you
        save.
      </p>
      <div className="merge-body">
        {merged.chunks.map((chunk, k) => {
          if (chunk.kind === 'ok') return <Unchanged key={k} lines={chunk.lines} />
          const i = conflictIndex++
          return (
            <ConflictCard
              key={k}
              number={i + 1}
              total={conflicts.length}
              conflict={chunk}
              labels={labels}
              resolution={resolutions[i]}
              onChange={(r) => setChoice(i, r)}
            />
          )
        })}
      </div>
    </div>
  )
}

function Unchanged({ lines }: { lines: string[] }) {
  const [open, setOpen] = useState(false)
  if (lines.length <= 8 || open) return <pre className="merge-ok">{lines.join('\n')}</pre>
  return (
    <div className="merge-ok">
      <pre>{lines.slice(0, 3).join('\n')}</pre>
      <button className="merge-expand" onClick={() => setOpen(true)}>
        ⋯ {lines.length - 6} unchanged lines ⋯
      </button>
      <pre>{lines.slice(-3).join('\n')}</pre>
    </div>
  )
}

const CHOICES: { choice: Choice; label: string }[] = [
  { choice: 'ours', label: 'Accept current' },
  { choice: 'theirs', label: 'Accept incoming' },
  { choice: 'ours-theirs', label: 'Both (current first)' },
  { choice: 'theirs-ours', label: 'Both (incoming first)' }
]

function ConflictCard(props: {
  number: number
  total: number
  conflict: Conflict
  labels: { ours: string; theirs: string }
  resolution: Resolution | undefined
  onChange(r: Resolution): void
}) {
  const { number, total, conflict, labels, resolution, onChange } = props
  const result = resolvedLines(conflict, resolution)
  const block = (lines: string[]) => (lines.length ? lines.join('\n') : '(no lines)')

  return (
    <section className={`conflict ${resolution ? 'resolved' : ''}`} aria-label={`Conflict ${number} of ${total}`}>
      <header className="conflict-header">
        <span>
          Conflict {number} of {total}
          {resolution ? ' · resolved' : ''}
        </span>
        <span className="conflict-actions">
          {CHOICES.map(({ choice, label }) => (
            <button
              key={choice}
              className={`small ${resolution?.choice === choice ? 'active' : ''}`}
              aria-pressed={resolution?.choice === choice}
              onClick={() => onChange({ choice })}
            >
              {label}
            </button>
          ))}
          <button
            className={`small ${resolution?.choice === 'custom' ? 'active' : ''}`}
            aria-pressed={resolution?.choice === 'custom'}
            onClick={() => onChange({ choice: 'custom', text: (result ?? conflict.ours).join('\n') })}
          >
            Edit
          </button>
        </span>
      </header>
      <div className="conflict-sides">
        <div className="conflict-side ours">
          <h4>{labels.ours}</h4>
          <pre>{block(conflict.ours)}</pre>
        </div>
        <div className="conflict-side theirs">
          <h4>{labels.theirs}</h4>
          <pre>{block(conflict.theirs)}</pre>
        </div>
      </div>
      {conflict.base.length > 0 && (
        <details className="conflict-base">
          <summary>Common ancestor</summary>
          <pre>{conflict.base.join('\n')}</pre>
        </details>
      )}
      <div className="conflict-result">
        <h4>Result</h4>
        {resolution?.choice === 'custom' ? (
          <textarea
            value={resolution.text ?? ''}
            onChange={(e) => onChange({ choice: 'custom', text: e.target.value })}
            rows={Math.min(20, Math.max(3, (resolution.text ?? '').split('\n').length + 1))}
            spellCheck={false}
            aria-label={`Result for conflict ${number}`}
          />
        ) : result ? (
          <pre>{block(result)}</pre>
        ) : (
          <p className="muted">Choose a version above, or Edit to write the result yourself.</p>
        )}
      </div>
    </section>
  )
}
