// Which shells the terminal can start, and the environment it starts them with.
// No Electron import: the browser preview server reuses this module.
import { existsSync } from 'node:fs'
import { basename, delimiter, join } from 'node:path'
import type { TerminalShell } from '../../shared/api'

interface Env {
  [key: string]: string | undefined
}

/** A program on PATH (with Windows' extensions), or null. */
export function onPath(name: string, env: Env, platform: NodeJS.Platform, exists = existsSync): string | null {
  const dirs = (env.PATH ?? env.Path ?? '').split(platform === 'win32' ? ';' : delimiter).filter(Boolean)
  const names = platform === 'win32' && !/\.\w+$/.test(name) ? (env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').map((x) => name + x.toLowerCase()) : [name]
  for (const dir of dirs) for (const n of names) {
    const p = platform === 'win32' ? `${dir.replace(/\\$/, '')}\\${n}` : join(dir, n)
    if (exists(p)) return p
  }
  return null
}

/** The shells on this computer, the default first. */
export function detectShells(platform: NodeJS.Platform = process.platform, env: Env = process.env, exists = existsSync): TerminalShell[] {
  const shells: TerminalShell[] = []
  const add = (label: string, path: string | null, args: string[] = []) => {
    if (path && exists(path) && !shells.some((s) => s.path.toLowerCase() === path.toLowerCase())) shells.push({ label, path, args })
  }
  if (platform === 'win32') {
    const root = env.SystemRoot ?? 'C:\\Windows'
    const programs = env.ProgramFiles ?? 'C:\\Program Files'
    add('PowerShell', onPath('pwsh.exe', env, platform, exists) ?? `${programs}\\PowerShell\\7\\pwsh.exe`, ['-NoLogo'])
    add('Windows PowerShell', `${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`, ['-NoLogo'])
    add('Command Prompt', env.ComSpec ?? env.COMSPEC ?? `${root}\\System32\\cmd.exe`)
    add('Git Bash', `${programs}\\Git\\bin\\bash.exe`, ['--login', '-i'])
    return shells
  }
  const named: Record<string, string> = { bash: 'Bash', zsh: 'Zsh', fish: 'Fish', sh: 'sh' }
  const label = (p: string) => named[basename(p)] ?? basename(p)
  if (env.SHELL) add(label(env.SHELL), env.SHELL, platform === 'darwin' ? ['-l'] : [])
  for (const p of ['/bin/zsh', '/bin/bash', '/usr/bin/fish', '/bin/sh']) add(label(p), p, platform === 'darwin' ? ['-l'] : [])
  return shells
}

/** The chosen shell when it still exists, else the default. */
export function pickShell(shells: TerminalShell[], chosen: string | null): TerminalShell | null {
  return shells.find((s) => chosen && s.path.toLowerCase() === chosen.toLowerCase()) ?? shells[0] ?? null
}

/**
 * The terminal's environment: the user's own, without GitDesk's internals (sign-in headers are
 * never in it: they only go to GitDesk's own Git commands). When no Git is installed, the Git
 * that comes with GitDesk is put on PATH, so `git` works in the terminal too.
 */
export function terminalEnv(base: Env, platform: NodeJS.Platform, bundledGit: { bin: string; env: Record<string, string> } | null, exists = existsSync): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined || /^(ELECTRON_|GITDESK_|VITE_)/.test(k) || k === 'LOCAL_GIT_DIRECTORY' || k === 'NODE_OPTIONS') continue
    env[k] = v
  }
  env.TERM = 'xterm-256color'
  env.COLORTERM = 'truecolor'
  env.TERM_PROGRAM = 'GitDesk'
  if (bundledGit && !onPath('git', env, platform, exists)) {
    const key = platform === 'win32' && 'Path' in env && !('PATH' in env) ? 'Path' : 'PATH'
    env[key] = [env[key], bundledGit.bin].filter(Boolean).join(platform === 'win32' ? ';' : delimiter)
    Object.assign(env, bundledGit.env)
  }
  return env
}
