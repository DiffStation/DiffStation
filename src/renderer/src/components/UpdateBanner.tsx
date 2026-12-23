import { useStore } from '../store'

/** A downloaded update, ready to install: restart now or later (it also installs when DiffStation quits). */
export function UpdateBanner() {
  const update = useStore((s) => s.update)
  const dismissed = useStore((s) => s.updateDismissed)
  const busy = useStore((s) => s.busy)
  if (update?.state !== 'ready' || !update.version || dismissed === update.version) return null
  const { installUpdate } = useStore.getState()
  return (
    <div className="notice-banner update-banner" role="status">
      <span>
        DiffStation {update.version} is ready. Restart to update, or it installs the next time you quit.
      </span>
      <button className="small primary" disabled={!!busy} title={busy ? 'Wait for the current action to finish' : undefined} onClick={() => void installUpdate()}>
        Restart to update
      </button>
      <button className="ghost" onClick={() => useStore.setState({ updateDismissed: update.version })} aria-label="Later">
        Later
      </button>
    </div>
  )
}
