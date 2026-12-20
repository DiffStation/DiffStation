// Pseudo-terminals for the built-in terminal. node-pty is an optional dependency (native code:
// prebuilt for Windows and macOS, compiled on Linux), so the terminal says why it is missing
// instead of breaking the app when it could not be installed.
// No Electron import: the browser preview server reuses this module.
import { spawn as spawnChild } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

export interface PtyProcess {
  readonly pid: number
  onData(listener: (data: string) => void): void
  onExit(listener: (exitCode: number) => void): void
  write(data: string): void
  resize(cols: number, rows: number): void
  kill(): void
}

export interface PtyOptions {
  cwd: string
  env: Record<string, string>
  cols: number
  rows: number
}

export type PtySpawner = (file: string, args: string[], opts: PtyOptions) => PtyProcess

/** The node-pty API used here (the package is optional, so no compile-time import). */
interface NodePty {
  spawn(
    file: string,
    args: string[],
    opts: { name: string; cols: number; rows: number; cwd: string; env: Record<string, string>; useConpty?: boolean }
  ): {
    pid: number
    onData(cb: (d: string) => void): unknown
    onExit(cb: (e: { exitCode: number }) => void): unknown
    write(d: string): void
    resize(c: number, r: number): void
    kill(): void
  }
}

let loaded: PtySpawner | string | null = null

/** node-pty's spawner, or why it cannot be used. */
export function nodePtySpawner(): PtySpawner | string {
  if (loaded) return loaded
  try {
    const pty = createRequire(__filename)('node-pty') as NodePty
    loaded = (file, args, opts) => {
      const p = pty.spawn(file, args, { name: 'xterm-256color', ...opts })
      return {
        pid: p.pid,
        onData: (l) => void p.onData(l),
        onExit: (l) => void p.onExit((e) => l(e.exitCode)),
        write: (d) => p.write(d),
        resize: (c, r) => p.resize(c, r),
        kill: () => p.kill()
      }
    }
  } catch (e) {
    loaded = `The terminal needs the node-pty module, which could not be loaded (${e instanceof Error ? e.message.split('\n')[0] : String(e)}). On Linux, install a C++ compiler (build-essential) and run npm install again.`
  }
  return loaded
}

/**
 * For tests and the browser preview on Linux without node-pty: util-linux's script(1) gives the
 * shell a real terminal; resizing is not passed on.
 */
export const scriptSpawner: PtySpawner = (file, args, opts) => {
  const command = [file, ...args].map((a) => `'${a.replace(/'/g, `'\\''`)}'`).join(' ')
  const child = spawnChild('script', ['-qfec', `stty cols ${opts.cols} rows ${opts.rows}; exec ${command}`, '/dev/null'], {
    cwd: opts.cwd,
    env: opts.env
  })
  return {
    pid: child.pid ?? -1,
    onData: (l) => {
      child.stdout.on('data', (b: Buffer) => l(b.toString('utf8')))
      child.stderr.on('data', (b: Buffer) => l(b.toString('utf8')))
    },
    onExit: (l) => void child.on('exit', (code) => l(code ?? 0)),
    write: (d) => void child.stdin.write(d),
    resize: () => undefined,
    kill: () => {
      // script(1) does not pass the hangup on: end the shell it started, then script itself.
      try {
        const kids = readFileSync(`/proc/${child.pid}/task/${child.pid}/children`, 'utf8').trim().split(/\s+/).filter(Boolean)
        for (const k of kids) process.kill(Number(k), 'SIGHUP')
      } catch {
        // Already gone.
      }
      child.kill('SIGHUP')
    }
  }
}
