// Terminal sessions: one pseudo-terminal each, output sent in small batches.
// No Electron import: the browser preview server reuses this module.
import type { TerminalEvent, TerminalInfo } from '../../shared/api'
import type { PtyProcess, PtySpawner } from './pty'

const FLUSH_MS = 8
const FLUSH_BYTES = 64 * 1024

interface Session {
  pty: PtyProcess
  pending: string
  timer: NodeJS.Timeout | null
}

const clamp = (n: unknown, min: number, max: number) => (typeof n === 'number' && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.floor(n))) : min)

export class TerminalSessions {
  private sessions = new Map<string, Session>()
  private next = 1

  constructor(
    private readonly spawner: () => PtySpawner | string,
    private readonly send: (event: TerminalEvent) => void
  ) {}

  start(shell: { label: string; path: string; args: string[] }, cwd: string, env: Record<string, string>, cols: unknown, rows: unknown): TerminalInfo {
    const spawn = this.spawner()
    if (typeof spawn === 'string') throw new Error(spawn)
    const id = `t${this.next++}`
    const pty = spawn(shell.path, shell.args, { cwd, env, cols: clamp(cols, 2, 1000), rows: clamp(rows, 1, 500) })
    const session: Session = { pty, pending: '', timer: null }
    this.sessions.set(id, session)
    pty.onData((data) => {
      session.pending += data
      if (session.pending.length >= FLUSH_BYTES) this.flush(id)
      else session.timer ??= setTimeout(() => this.flush(id), FLUSH_MS)
    })
    pty.onExit((exitCode) => {
      this.flush(id)
      this.sessions.delete(id)
      this.send({ id, kind: 'exit', exitCode })
    })
    return { id, shell: shell.label, shellPath: shell.path, cwd }
  }

  private flush(id: string): void {
    const s = this.sessions.get(id)
    if (!s) return
    if (s.timer) clearTimeout(s.timer)
    s.timer = null
    if (!s.pending) return
    const data = s.pending
    s.pending = ''
    this.send({ id, kind: 'data', data })
  }

  private get(id: unknown): Session {
    const s = typeof id === 'string' ? this.sessions.get(id) : undefined
    if (!s) throw new Error('That terminal has closed')
    return s
  }

  write(id: unknown, data: unknown): void {
    if (typeof data !== 'string') throw new Error('Invalid input')
    this.get(id).pty.write(data)
  }

  resize(id: unknown, cols: unknown, rows: unknown): void {
    this.get(id).pty.resize(clamp(cols, 2, 1000), clamp(rows, 1, 500))
  }

  /** Close one terminal, or all of them (null: the window reloaded, or the app quits). */
  kill(id: unknown): void {
    const ids = id === null ? [...this.sessions.keys()] : [id]
    for (const i of ids) {
      const s = typeof i === 'string' ? this.sessions.get(i) : undefined
      if (!s) continue
      if (s.timer) clearTimeout(s.timer)
      this.sessions.delete(i as string)
      try {
        s.pty.kill()
      } catch {
        // Already gone.
      }
    }
  }

  get count(): number {
    return this.sessions.size
  }
}
