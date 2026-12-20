import type { StashEntry } from '../../../shared/api'
import { relativeTime } from '../format'
import { useStore } from '../store'
import { DiffView } from './DiffView'
import { Splitter } from './Splitter'

function stashTitle(s: StashEntry): string {
  return s.message || (s.baseSubject ? `WIP on “${s.baseSubject}”` : 'Unnamed stash')
}

export function StashView() {
  const stashes = useStore((s) => s.stashes)
  const selection = useStore((s) => s.selection)
  const diff = useStore((s) => s.diff)
  const busy = useStore((s) => s.busy)
  const status = useStore((s) => s.status)
  const { select, applyStash, dropStash, setDialog } = useStore.getState()

  const selected = selection?.kind === 'stash' ? stashes.find((s) => s.sha === selection.sha) : undefined
  const blocked = status?.operation
    ? `Finish the ${status.operation.kind} first`
    : status?.files.some((f) => f.conflicted)
      ? 'Resolve conflicts first'
      : null

  if (stashes.length === 0) {
    return (
      <div className="diff empty stash-empty">
        <p>No stashes.</p>
        <p className="muted">
          Use <strong>Stash</strong> in the toolbar to put your changes aside, for example to switch branches
          or pull, and bring them back later.
        </p>
        {!!status?.files.length && (
          <button className="primary" disabled={!!busy} onClick={() => setDialog('stash')}>
            Stash {status.files.length} changed file{status.files.length === 1 ? '' : 's'}
          </button>
        )}
      </div>
    )
  }

  const drop = (s: StashEntry) => {
    if (confirm(`Delete the stash "${stashTitle(s)}"? Its changes are not applied anywhere.`)) void dropStash(s)
  }

  return (
    <div className="split stashes">
      <ul className="stash-list" aria-label="Stashes">
        {stashes.map((s) => (
          <li key={s.sha}>
            <button
              className={`stash ${selected?.sha === s.sha ? 'selected' : ''}`}
              aria-current={selected?.sha === s.sha || undefined}
              onClick={() => select({ kind: 'stash', index: s.index, sha: s.sha })}
            >
              <span className={`stash-title ${s.message ? '' : 'muted'}`}>{stashTitle(s)}</span>
              <span className="stash-meta">
                {s.branch && <span className="ref local">{s.branch}</span>}
                <span title={new Date(s.timestamp).toLocaleString()}>{relativeTime(s.timestamp)}</span>
                {s.hasUntracked && <span className="tag">+ untracked</span>}
                <span className="commit-sha">stash@{`{${s.index}}`}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>

      <div className="stash-detail">
        {selected && (
          <div className="stash-actions">
            <div className="stash-actions-title">
              <strong>{stashTitle(selected)}</strong>
              {selected.branch && (
                <span className="muted">
                  {' '}
                  · made on {selected.branch}
                  {status?.branch.head && status.branch.head !== selected.branch ? `, you are on ${status.branch.head}` : ''}
                </span>
              )}
            </div>
            <button
              className="primary"
              disabled={!!busy || !!blocked}
              title={blocked ?? 'Apply these changes and remove the entry'}
              onClick={() => void applyStash(selected, true)}
            >
              Pop
            </button>
            <button
              disabled={!!busy || !!blocked}
              title={blocked ?? 'Apply these changes and keep the entry'}
              onClick={() => void applyStash(selected, false)}
            >
              Apply
            </button>
            <button className="danger" disabled={!!busy} onClick={() => drop(selected)}>
              Drop
            </button>
          </div>
        )}
        <DiffView text={selected ? diff : ''} empty="Select a stash to see its changes" />
      </div>
      <Splitter id="stashes" kind="grid" min={220} minRest={320} label="Resize the stash list" />
    </div>
  )
}
