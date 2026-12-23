// Pseudo-terminals for the built-in terminal, from node-pty (the code VS Code's terminal runs on).
// It comes as @lydell/node-pty: the same code, with the native part ready-built for Windows,
// macOS and Linux (x64 and arm64), one small package per platform that npm picks; nothing is
// compiled or downloaded on install. It is loaded when a terminal opens, so a platform with no
// build (say 32-bit Linux) gets a message in the terminal instead of an app that won't start.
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

/** The node-pty API used here (loaded at run time: see above). */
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
    const pty = createRequire(__filename)('@lydell/node-pty') as NodePty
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
    loaded = `The terminal is not available on this computer (${process.platform}-${process.arch}): its pseudo-terminal module could not be loaded (${e instanceof Error ? e.message.split('\n')[0] : String(e)}).`
  }
  return loaded
}

/**
 * For tests only (DIFFSTATION_TEST_PTY / DIFFSTATION_PREVIEW_PTY=script): util-linux's script(1) gives
 * the shell a real terminal; resizing is not passed on.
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
