// The built-in terminal's xterm.js instances, kept outside React so switching tabs or views never
// loses a terminal's screen. The panel (components/TerminalPanel.tsx) only gives them a place.
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { Terminal, type ITheme } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { isMac } from './keys'
import { paintedTheme, type ResolvedTheme } from './theme'

interface Entry {
  term: Terminal
  fit: FitAddon
  /** The element xterm draws into; moved between containers, never recreated. */
  host: HTMLDivElement
  size: { cols: number; rows: number }
  exited: boolean
}

export interface TerminalHooks {
  /** Keys typed (or text pasted) in a terminal. */
  input(id: string, data: string): void
  /** A terminal's size in characters changed. */
  resize(id: string, cols: number, rows: number): void
  /** A key after the shell has exited: close the tab. */
  closeExited(id: string): void
}

const entries = new Map<string, Entry>()
/** Output that arrived before the terminal's xterm existed. */
const early = new Map<string, string[]>()
let hooks: TerminalHooks | null = null

export function setTerminalHooks(h: TerminalHooks): void {
  hooks = h
}

const ANSI: Record<ResolvedTheme, string[]> = {
  // black, red, green, yellow, blue, magenta, cyan, white, then the bright ones.
  dark: ['#484f58', '#ff7b72', '#3fb950', '#d29922', '#58a6ff', '#bc8cff', '#39c5cf', '#b1bac4', '#6e7681', '#ffa198', '#56d364', '#e3b341', '#79c0ff', '#d2a8ff', '#56d4dd', '#ffffff'],
  light: ['#24292f', '#cf222e', '#116329', '#4d2d00', '#0969da', '#8250df', '#1b7c83', '#6e7781', '#57606a', '#a40e26', '#1a7f37', '#633c01', '#218bff', '#a475f9', '#3192aa', '#8c959f'],
  'hc-dark': ['#7a7a7a', '#ff7a73', '#4ee26a', '#ffd24d', '#5cc8ff', '#d0a6ff', '#4ee8f2', '#e0e0e0', '#a6a6a6', '#ffb3ae', '#8cf09e', '#ffe38a', '#9fdcff', '#e2c8ff', '#9ef3f8', '#ffffff'],
  'hc-light': ['#000000', '#b0000e', '#00661c', '#5c3a00', '#0040a0', '#5a1fb0', '#005f66', '#4d4d4d', '#262626', '#8a0009', '#00521a', '#4a2f00', '#003380', '#4a1890', '#004d52', '#595959']
}
const ANSI_NAMES = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'] as const

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim()
}

function themeFor(t: ResolvedTheme): ITheme {
  const theme: ITheme = {
    background: cssVar('--bg'),
    foreground: cssVar('--text'),
    cursor: cssVar('--accent'),
    cursorAccent: cssVar('--bg'),
    selectionBackground: t.startsWith('hc-') ? cssVar('--selected') : `${cssVar('--accent')}55`,
    selectionForeground: t.startsWith('hc-') ? cssVar('--text') : undefined
  }
  const colors = ANSI[t]
  ANSI_NAMES.forEach((n, i) => {
    ;(theme as Record<string, string>)[n] = colors[i]
    ;(theme as Record<string, string>)[`bright${n[0].toUpperCase()}${n.slice(1)}`] = colors[i + 8]
  })
  return theme
}

new MutationObserver(() => {
  const theme = themeFor(paintedTheme())
  for (const e of entries.values()) e.term.options.theme = theme
}).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })

function copySelection(term: Terminal): void {
  const text = term.getSelection()
  if (text) void navigator.clipboard.writeText(text).catch(() => undefined)
}

function create(id: string): Entry {
  const host = document.createElement('div')
  host.className = 'terminal-xterm'
  const mono = cssVar('--mono') || 'monospace'
  const term = new Terminal({
    fontFamily: mono,
    fontSize: 13,
    lineHeight: 1.15,
    cursorBlink: true,
    scrollback: 5000,
    allowProposedApi: false,
    macOptionIsMeta: true,
    theme: themeFor(paintedTheme())
  })
  const fit = new FitAddon()
  term.loadAddon(fit)
  // Links open in the browser (the main process only lets https:// through).
  term.loadAddon(new WebLinksAddon((_e, uri) => window.open(uri, '_blank')))
  const entry: Entry = { term, fit, host, size: { cols: term.cols, rows: term.rows }, exited: false }

  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown') return true
    const mod = isMac ? e.metaKey : e.ctrlKey
    const key = e.key.toLowerCase()
    // Leave to the app: show/hide and new terminal, the command palette.
    if (e.code === 'Backquote' && e.ctrlKey) return false
    if ((mod && e.shiftKey && key === 'p') || e.key === 'F1') return false
    // Copy: Ctrl+C with a selection (else it interrupts), Ctrl+Shift+C always.
    if (mod && key === 'c' && (e.shiftKey || (term.hasSelection() && !isMac))) {
      copySelection(term)
      term.clearSelection()
      e.preventDefault()
      return false
    }
    if (isMac && e.metaKey && key === 'c') {
      copySelection(term)
      return false
    }
    // Paste: let the browser's paste event reach xterm (Ctrl+V, Ctrl+Shift+V, ⌘V).
    if (mod && key === 'v') return false
    return true
  })
  term.onData((data) => {
    if (entry.exited) hooks?.closeExited(id)
    else hooks?.input(id, data)
  })
  term.onResize(({ cols, rows }) => {
    entry.size = { cols, rows }
    if (!entry.exited) hooks?.resize(id, cols, rows)
  })
  entries.set(id, entry)
  return entry
}

/** Show the terminal inside `container` (creating it the first time). */
export function attachTerminal(id: string, container: HTMLElement): void {
  let entry = entries.get(id)
  const fresh = !entry
  entry ??= create(id)
  if (entry.host.parentElement !== container) container.appendChild(entry.host)
  if (fresh) {
    entry.term.open(entry.host)
    entry.term.textarea?.setAttribute('aria-label', 'Terminal input')
    for (const chunk of early.get(id) ?? []) entry.term.write(chunk)
    early.delete(id)
  }
  fitTerminal(id)
}

/** Fit the terminal to its container (after a resize, or when its tab is shown). */
export function fitTerminal(id: string): void {
  const entry = entries.get(id)
  if (!entry || !entry.host.isConnected || entry.host.clientWidth === 0) return
  try {
    entry.fit.fit()
  } catch {
    // Not laid out yet.
  }
}

export function focusTerminal(id: string): void {
  entries.get(id)?.term.focus()
}

export function writeTerminal(id: string, data: string): void {
  const entry = entries.get(id)
  if (entry) entry.term.write(data)
  else early.set(id, [...(early.get(id) ?? []), data])
}

export function terminalExited(id: string, exitCode: number): void {
  const entry = entries.get(id)
  const line = `\r\n\x1b[2m[The shell exited${exitCode ? ` with code ${exitCode}` : ''}. Press any key to close this terminal.]\x1b[0m\r\n`
  if (!entry) {
    early.set(id, [...(early.get(id) ?? []), line])
    return
  }
  entry.exited = true
  entry.term.write(line)
}

export function terminalSize(id: string): { cols: number; rows: number } | null {
  return entries.get(id)?.size ?? null
}

/** What the terminal shows now, as text (for tests and screen readers' copy). */
export function terminalText(id: string): string {
  const entry = entries.get(id)
  if (!entry) return ''
  const buf = entry.term.buffer.active
  const lines: string[] = []
  for (let i = 0; i < buf.length; i++) lines.push(buf.getLine(i)?.translateToString(true) ?? '')
  return lines.join('\n').replace(/\n+$/, '')
}

export function disposeTerminal(id: string): void {
  const entry = entries.get(id)
  early.delete(id)
  if (!entry) return
  entries.delete(id)
  entry.term.dispose()
  entry.host.remove()
}
