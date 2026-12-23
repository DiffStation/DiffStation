import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ConflictInfo, RepoOperation } from '../../../shared/api'
import { buildMergeDoc, type Choice, type SideLabels } from '../mergeDoc'
import { ConflictPreview } from './ConflictPreview'
import { errorMessage, useStore } from '../store'
import { useMonaco } from '../useMonaco'
import {
  CHOICE_NAMES,
  disposeDraft,
  draftText,
  getDraft,
  MergeEditors,
  type MergeDraft,
  type MergeState,
  type MergeZoneSlot
} from './mergeEditors'

function sideLabels(op: RepoOperation | null, branch: string | null): SideLabels {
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

const SHOW_SIDES_KEY = 'diffstation.mergeSides'

export function MergeEditor({ repoId, path }: { repoId: string; path: string }) {
  const status = useStore((s) => s.status)
  const busy = useStore((s) => s.busy)
  const labels = sideLabels(status?.operation ?? null, status?.branch.head ?? null)

  const [info, setInfo] = useState<ConflictInfo | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setInfo(null)
    setLoadError(null)
    window.api.conflictInfo(repoId, path).then(
      (i) => !cancelled && setInfo(i),
      (e) => !cancelled && setLoadError(errorMessage(e))
    )
    return () => {
      cancelled = true
    }
  }, [repoId, path])

  if (loadError) return <div className="diff empty">{loadError}</div>
  // Until the new file's versions arrive, `info` can still be the previous file's.
  if (!info || info.path !== path) return <div className="diff empty">Loading conflict…</div>

  if (!info.textMergeable || info.ours === null || info.theirs === null) {
    const reason =
      info.ours === null
        ? 'The current version deleted this file, and the incoming version changed it.'
        : info.theirs === null
          ? 'The incoming version deleted this file, and the current version changed it.'
          : 'This file is binary or not UTF-8 text, so it can’t be merged line by line.'
    const pick = (side: 'ours' | 'theirs') =>
      void useStore.getState().run('Resolving', (id) => window.api.resolveConflictWithSide(id, path, side))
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
          <ConflictPreview repoId={repoId} info={info} labels={labels} />
        </div>
      </div>
    )
  }

  return <TextMerge key={`${repoId}\0${path}`} repoId={repoId} path={path} info={info} labels={labels} busy={!!busy} />
}

const CHOICES: { choice: Choice; label: string; title: string }[] = [
  { choice: 'ours', label: 'Accept current', title: 'Use the current version of these lines' },
  { choice: 'theirs', label: 'Accept incoming', title: 'Use the incoming version of these lines' },
  { choice: 'ours-theirs', label: 'Both', title: 'Keep both: current, then incoming' },
  { choice: 'theirs-ours', label: 'Both, incoming first', title: 'Keep both: incoming, then current' }
]

function TextMerge(props: { repoId: string; path: string; info: ConflictInfo; labels: SideLabels; busy: boolean }) {
  const { repoId, path, info, labels, busy } = props
  const { module, error } = useMonaco()
  const [showSides, setShowSides] = useState(() => localStorage.getItem(SHOW_SIDES_KEY) !== 'off')
  const [slots, setSlots] = useState<MergeZoneSlot[]>([])
  const [state, setState] = useState<MergeState | null>(null)
  const [announce, setAnnounce] = useState('')
  const oursRef = useRef<HTMLDivElement>(null)
  const theirsRef = useRef<HTMLDivElement>(null)
  const resultRef = useRef<HTMLDivElement>(null)
  const ctl = useRef<MergeEditors | null>(null)
  const draftRef = useRef<MergeDraft | null>(null)

  const doc = useMemo(() => buildMergeDoc(info.ours!, info.base, info.theirs!, labels), [info, labels.ours, labels.theirs]) // eslint-disable-line react-hooks/exhaustive-deps
  const takenLines = doc.taken.reduce((n, t) => n + t.end - t.start + 1, 0)
  const key = `${repoId}\0${path}`
  const source = `${info.base ?? '\0none'}\0${info.ours}\0${info.theirs}\0${labels.ours}\0${labels.theirs}`

  const save = () => {
    const draft = draftRef.current
    if (!draft || useStore.getState().busy) return
    const content = draftText(draft)
    void useStore
      .getState()
      .run('Resolving', (id) => window.api.resolveConflict(id, path, content))
      .then((ok) => {
        if (ok) disposeDraft(draft.key)
      })
  }
  const saveRef = useRef(save)
  saveRef.current = save
  const canSaveRef = useRef(false)

  useEffect(() => {
    if (!module || !oursRef.current || !theirsRef.current || !resultRef.current) return
    const draft = getDraft(module, key, source, doc, module.languageOf(path))
    draftRef.current = draft
    const c = new MergeEditors(
      module,
      { ours: oursRef.current, theirs: theirsRef.current, result: resultRef.current },
      draft,
      labels,
      {
        onZones: setSlots,
        onState: setState,
        onAnnounce: setAnnounce,
        onSave: () => {
          if (canSaveRef.current) saveRef.current()
          else setAnnounce('Resolve every conflict before saving')
        }
      }
    )
    ctl.current = c
    void module.loadLanguage(draft.result.getLanguageId())
    return () => {
      c.dispose()
      ctl.current = null
      setSlots([])
    }
  }, [module, key, source, doc]) // eslint-disable-line react-hooks/exhaustive-deps

  const regions = state?.regions ?? []
  const total = doc.regions.length
  const resolved = regions.filter((r) => r.resolved).length
  const allResolved = resolved === total
  canSaveRef.current = allResolved && !busy

  const toggleSides = () => {
    setShowSides((v) => {
      localStorage.setItem(SHOW_SIDES_KEY, v ? 'off' : 'on')
      return !v
    })
  }

  return (
    <div className="merge-editor">
      <header className="merge-header">
        <div>
          <strong>{path}</strong>{' '}
          <span className="muted" aria-live="polite">
            {total === 0
              ? 'Git reported a conflict, but the versions merge cleanly.'
              : `${resolved} of ${total} conflict${total === 1 ? '' : 's'} resolved`}
          </span>
        </div>
        <div className="merge-header-actions">
          {total > 0 && (
            <>
              <button className="small" onClick={() => ctl.current?.step(-1)} title="Previous conflict (Shift+F7)">
                ↑ Previous
              </button>
              <button className="small" onClick={() => ctl.current?.step(1)} title="Next conflict (F7)">
                ↓ Next
              </button>
              <button className="small" disabled={allResolved} onClick={() => ctl.current?.chooseAll('ours')}>
                Accept all current
              </button>
              <button className="small" disabled={allResolved} onClick={() => ctl.current?.chooseAll('theirs')}>
                Accept all incoming
              </button>
            </>
          )}
          <button className="small" onClick={() => ctl.current?.reset()} title="Rebuild the result from both versions">
            Start over
          </button>
          <button className="small" aria-pressed={showSides} onClick={toggleSides}>
            {showSides ? 'Hide versions' : 'Show versions'}
          </button>
          <button
            className="small primary"
            disabled={!allResolved || busy || !module}
            onClick={save}
            title={allResolved ? 'Save the result and mark the file resolved (Ctrl+S)' : 'Resolve every conflict first'}
          >
            Save & mark resolved
          </button>
        </div>
      </header>
      <p className="merge-note muted">
        Edit the result directly, or use the buttons above each conflict. Built from the original versions of both sides:
        edits made to this file in another editor are replaced when you save.
        {takenLines > 0 && (
          <>
            {' '}
            <span className="mg-taken-note">
              <span className="mg-taken-key" aria-hidden="true" />
              {takenLines === 1 ? '1 line' : `${takenLines} lines`} that only one side changed {takenLines === 1 ? 'was' : 'were'} taken from it
              automatically: Git leaves {takenLines === 1 ? 'it' : 'them'} inside a bigger conflict. Hover the striped bar to see which side.
            </span>
          </>
        )}
      </p>
      {error ? (
        <div className="diff empty">Couldn’t load the editor: {error}</div>
      ) : (
        <div className={`mg-body ${showSides ? '' : 'no-sides'}`}>
          <div className="mg-sides">
            <section className="mg-pane">
              <h4 className="mg-title ours">{labels.ours}</h4>
              <div className="mg-host" ref={oursRef} />
            </section>
            <section className="mg-pane">
              <h4 className="mg-title theirs">{labels.theirs}</h4>
              <div className="mg-host" ref={theirsRef} />
            </section>
          </div>
          <section className="mg-pane mg-result">
            <h4 className="mg-title">Result</h4>
            <div className="mg-host" ref={resultRef} />
          </section>
          {!module && <div className="mg-loading muted">Loading editor…</div>}
        </div>
      )}
      <div className="sr-only" aria-live="polite">
        {announce}
      </div>
      {slots.map((s) =>
        createPortal(
          <MergeZone slot={s} total={total} region={regions[s.index]} current={state?.current === s.index} ctl={ctl} />,
          s.node,
          s.key
        )
      )}
    </div>
  )
}

function MergeZone(props: {
  slot: MergeZoneSlot
  total: number
  region: MergeState['regions'][number] | undefined
  current: boolean
  ctl: React.RefObject<MergeEditors | null>
}) {
  const { slot, total, region, current, ctl } = props
  const i = slot.index
  const name = `Conflict ${i + 1} of ${total}`
  if (slot.pane !== 'result') {
    const choice: Choice = slot.pane === 'ours' ? 'ours' : 'theirs'
    const chosen = region?.choice === choice
    return (
      <div className={`mg-zone-row ${current ? 'current' : ''}`}>
        <span className="mg-zone-name">Conflict {i + 1}</span>
        <button
          className={`small ${chosen ? 'active' : ''}`}
          aria-pressed={chosen}
          onClick={() => ctl.current?.choose(i, choice)}
          title={`Use these lines in the result (conflict ${i + 1})`}
        >
          {chosen ? '✓ In result' : 'Accept'}
        </button>
      </div>
    )
  }
  const statusText = !region
    ? ''
    : !region.resolved
      ? 'unresolved'
      : region.choice
        ? `resolved: ${CHOICE_NAMES[region.choice]}${region.empty ? ' (no lines)' : ''}`
        : region.empty
          ? 'resolved: lines removed'
          : 'resolved: edited'
  return (
    <div className={`mg-zone-row ${region?.resolved ? 'resolved' : 'open'} ${current ? 'current' : ''}`} role="group" aria-label={name}>
      <span className="mg-zone-name">
        {name} <span className="muted">· {statusText}</span>
      </span>
      <span className="mg-zone-actions">
        {CHOICES.map(({ choice, label, title }) => (
          <button
            key={choice}
            className={`small ${region?.choice === choice ? 'active' : ''}`}
            aria-pressed={region?.choice === choice}
            title={title}
            onClick={() => ctl.current?.choose(i, choice)}
          >
            {label}
          </button>
        ))}
      </span>
    </div>
  )
}
