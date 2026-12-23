import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { shortcut } from '../keys'
import { useStore, type TerminalTab } from '../store'
import { attachTerminal, fitTerminal, focusTerminal } from '../terminals'
import { ContextMenu, type MenuItem } from './ContextMenu'
import { Icon } from './Icon'

const HEIGHT_KEY = 'diffstation.terminalHeight'
const MIN_HEIGHT = 120

function savedHeight(): number {
  const n = Number(localStorage.getItem(HEIGHT_KEY))
  return Number.isFinite(n) && n >= MIN_HEIGHT ? n : 260
}

const folderName = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path

function tabTitle(tab: TerminalTab): string {
  return `${tab.shell} · ${folderName(tab.cwd)}`
}

/** One terminal's drawing area: xterm moves in on mount and stays alive when hidden. */
function TerminalView({ id, active }: { id: string; active: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (ref.current) attachTerminal(id, ref.current)
  }, [id])
  const open = useStore((s) => s.terminal.open)
  useEffect(() => {
    if (!active || !open) return
    fitTerminal(id)
    focusTerminal(id)
  }, [active, open, id])
  return (
    <div
      ref={ref}
      className="terminal-view"
      role="tabpanel"
      id={`terminal-panel-${id}`}
      aria-labelledby={`terminal-tab-${id}`}
      hidden={!active}
    />
  )
}

/** The built-in terminal, docked under the views. Ctrl+` shows and hides it. */
export function TerminalPanel() {
  const terminal = useStore((s) => s.terminal)
  const chosenShell = useStore((s) => s.settings?.terminalShell ?? null)
  const { newTerminal, closeTerminal, showTerminal, toggleTerminal, loadTerminalShells } = useStore.getState()
  const [height, setHeight] = useState(savedHeight)
  const [shellMenu, setShellMenu] = useState<{ x: number; y: number; from: HTMLElement } | null>(null)
  const body = useRef<HTMLDivElement>(null)

  // Refit the visible terminal when the panel (or the window) changes size.
  useEffect(() => {
    if (!body.current) return
    const observer = new ResizeObserver(() => {
      const active = useStore.getState().terminal.active
      if (active) fitTerminal(active)
    })
    observer.observe(body.current)
    return () => observer.disconnect()
  }, [terminal.open])

  // The shells, for the menu and the default's name (once the panel is first shown).
  const needShells = terminal.open && terminal.shells === null
  useEffect(() => {
    if (needShells) void loadTerminalShells().catch(() => undefined)
  }, [needShells, loadTerminalShells])

  const shells = terminal.shells ?? []
  // The default: the one chosen in Settings while it is still installed, else the first found.
  const defaultShell = shells.find((x) => chosenShell && x.path === chosenShell) ?? shells[0]
  const defaultLabel = defaultShell?.label

  const shellItems = (): MenuItem[] => {
    // Two shells with one name (say Bash from the system and from Homebrew): tell them apart by path.
    const twice = (label: string) => shells.filter((x) => x.label === label).length > 1
    return [
      ...shells.map((sh) => ({
        label: `${twice(sh.label) ? `${sh.label} (${sh.path})` : sh.label}${sh === defaultShell ? ' · default' : ''}`,
        hint: sh.path,
        onSelect: () => void newTerminal(sh.path)
      })),
      ...(shells.length === 0 ? [{ label: 'No shells found', disabled: true, onSelect: () => undefined }] : []),
      {
        label: 'Choose the default shell…',
        separator: true,
        hint: 'Settings → Terminal',
        onSelect: () => useStore.setState({ settingsSection: 'terminal', dialog: 'settings' })
      }
    ]
  }

  // Hidden, not unmounted, while shells run: their screens stay as they were.
  if (!terminal.open && terminal.tabs.length === 0) return null

  const startDrag = (e: React.PointerEvent) => {
    e.preventDefault()
    const startY = e.clientY
    const start = height
    const max = () => Math.max(MIN_HEIGHT, window.innerHeight - 220)
    // One layout per frame, however many pointer events arrive in it.
    let frame = 0
    let latest = startY
    const move = (ev: PointerEvent) => {
      latest = ev.clientY
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        setHeight(Math.min(max(), Math.max(MIN_HEIGHT, start + startY - latest)))
      })
    }
    const up = (ev: PointerEvent) => {
      cancelAnimationFrame(frame)
      setHeight(Math.min(max(), Math.max(MIN_HEIGHT, start + startY - ev.clientY)))
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      localStorage.setItem(HEIGHT_KEY, String(Math.min(max(), Math.max(MIN_HEIGHT, start + startY - ev.clientY))))
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const resizeByKey = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 60 : 20
    const next = e.key === 'ArrowUp' ? height + step : e.key === 'ArrowDown' ? height - step : null
    if (next === null) return
    e.preventDefault()
    const h = Math.min(Math.max(MIN_HEIGHT, window.innerHeight - 220), Math.max(MIN_HEIGHT, next))
    setHeight(h)
    localStorage.setItem(HEIGHT_KEY, String(h))
  }

  return (
    <section className="terminal-panel" style={{ height }} aria-label="Terminal" hidden={!terminal.open}>
      <div
        className="terminal-resize"
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize the terminal (arrow keys)"
        aria-valuenow={height}
        tabIndex={0}
        onPointerDown={startDrag}
        onKeyDown={resizeByKey}
      />
      <div className="terminal-header">
        <div className="terminal-tabs" role="tablist" aria-label="Terminals">
          {terminal.tabs.map((tab) => (
            <div key={tab.id} className={`terminal-tab ${tab.id === terminal.active ? 'active' : ''} ${tab.exitCode !== null ? 'exited' : ''}`}>
              <button
                type="button"
                role="tab"
                id={`terminal-tab-${tab.id}`}
                aria-selected={tab.id === terminal.active}
                aria-controls={`terminal-panel-${tab.id}`}
                title={tab.cwd}
                onClick={() => showTerminal(tab.id)}
              >
                {tabTitle(tab)}
                {tab.exitCode !== null && <span className="muted"> (exited)</span>}
              </button>
              <button type="button" className="ghost terminal-close" aria-label={`Close ${tabTitle(tab)}`} title="Close this terminal" onClick={() => void closeTerminal(tab.id)}>
                ✕
              </button>
            </div>
          ))}
        </div>
        <div className="terminal-new" role="group" aria-label="New terminal">
          <button
            type="button"
            className="ghost small terminal-new-default"
            onClick={() => void newTerminal()}
            disabled={terminal.starting}
            title={`New terminal with ${defaultLabel ?? 'the default shell'} (${shortcut('Ctrl+Shift+`')})`}
          >
            <Icon name="plus" size={13} /> New
          </button>
          <button
            type="button"
            className="ghost small terminal-new-pick"
            disabled={terminal.starting}
            aria-label="New terminal with a shell of your choice"
            aria-haspopup="menu"
            aria-expanded={!!shellMenu}
            title="Choose a shell: Bash, Zsh, Fish, PowerShell…"
            onClick={(e) => {
              const el = e.currentTarget
              const r = el.getBoundingClientRect()
              // Look again each time: a shell installed since is offered straight away.
              void loadTerminalShells()
                .catch(() => terminal.shells ?? [])
                .then(() => setShellMenu({ x: r.left, y: r.bottom + 2, from: el }))
            }}
          >
            ▾
          </button>
        </div>
        <button type="button" className="ghost small" onClick={() => void toggleTerminal()} title={`Hide the terminal (${shortcut('Ctrl+`')}); its shells keep running`}>
          Hide
        </button>
      </div>
      {shellMenu && (
        <ContextMenu
          x={shellMenu.x}
          y={shellMenu.y}
          label="New terminal with"
          onClose={() => {
            shellMenu.from.focus()
            setShellMenu(null)
          }}
          items={shellItems()}
        />
      )}
      <div className="terminal-body" ref={body}>
        {terminal.error && (
          <p className="terminal-error warn" role="alert">
            {terminal.error}
          </p>
        )}
        {terminal.starting && terminal.tabs.length === 0 && <p className="muted terminal-error">Starting…</p>}
        {terminal.tabs.map((tab) => (
          <TerminalView key={tab.id} id={tab.id} active={tab.id === terminal.active} />
        ))}
      </div>
    </section>
  )
}
