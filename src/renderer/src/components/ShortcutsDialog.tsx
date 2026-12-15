import { useEffect, useRef } from 'react'
import { SHORTCUTS, shortcut } from '../keys'
import { useStore } from '../store'

export function ShortcutsDialog() {
  const { setDialog } = useStore.getState()
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  const close = () => setDialog(null)

  return (
    <dialog ref={ref} className="dialog shortcuts-dialog" onCancel={close} aria-label="Keyboard shortcuts">
      <h2>Keyboard shortcuts</h2>
      <div className="shortcuts-groups">
        {SHORTCUTS.map((g) => (
          <section key={g.group}>
            <h3>{g.group}</h3>
            <dl>
              {g.items.map((s) => (
                <div key={s.keys + s.what} className="shortcut-row">
                  <dt>
                    <kbd>{shortcut(s.keys)}</kbd>
                  </dt>
                  <dd>{s.what.replace(/Mod\+\S+/g, (m) => shortcut(m))}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      <div className="dialog-actions">
        <button className="primary" autoFocus onClick={close}>
          Close
        </button>
      </div>
    </dialog>
  )
}
