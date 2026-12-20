import type { RepoOperation } from '../../../shared/api'
import { useStore } from '../store'

const NAMES: Record<RepoOperation['kind'], string> = {
  merge: 'Merge',
  rebase: 'Rebase',
  'cherry-pick': 'Cherry-pick',
  revert: 'Revert',
  am: 'Applying patches'
}

/** Shown while a merge / rebase / cherry-pick / revert waits for conflicts to be resolved. */
export function OperationBanner({ operation, conflicts }: { operation: RepoOperation; conflicts: number }) {
  const busy = useStore((s) => s.busy)
  const { run } = useStore.getState()
  const name = NAMES[operation.kind]

  const abort = () => {
    if (!confirm(`Abort the ${name.toLowerCase()}?\n\nYour branch returns to how it was before it started.`)) return
    void run(`Aborting ${name.toLowerCase()}`, (id) => window.api.abortOperation(id))
  }

  return (
    <div className="operation-banner" role="status">
      <span>
        <strong>{name} in progress.</strong>{' '}
        {conflicts > 0
          ? `${conflicts} conflicted file${conflicts === 1 ? '' : 's'}: select one to resolve it.`
          : operation.kind === 'merge'
            ? 'All conflicts resolved: commit below or continue.'
            : operation.kind === 'am'
              ? 'A patch didn’t apply. Resolve its conflicts (or make the changes by hand) and stage them, then continue; or skip it.'
            : 'All conflicts resolved: continue when ready.'}
      </span>
      <span className="operation-actions">
        <button className="small danger" disabled={!!busy} onClick={abort}>
          Abort {name.toLowerCase()}
        </button>
        {operation.kind === 'am' && (
          <button
            className="small"
            disabled={!!busy}
            title="Leave out the patch that doesn't apply and go on with the next one"
            onClick={() => {
              if (!confirm('Skip this patch?\n\nIts changes and its commit are left out.')) return
              void run('Skipping patch', (id) => window.api.amSkip(id))
            }}
          >
            Skip this patch
          </button>
        )}
        {operation.kind === 'rebase' && (
          <button
            className="small"
            disabled={!!busy}
            title="Drop the commit the rebase stopped at and go on with the next one"
            onClick={() => {
              if (!confirm('Skip this commit?\n\nIts changes are left out of the rebased branch.')) return
              void run('Skipping commit', (id) => window.api.rebaseSkip(id))
            }}
          >
            Skip this commit
          </button>
        )}
        <button
          className="small primary"
          disabled={!!busy || conflicts > 0}
          onClick={() => void run(`Continuing ${name.toLowerCase()}`, (id) => window.api.continueOperation(id))}
        >
          Continue {name.toLowerCase()}
        </button>
      </span>
    </div>
  )
}
