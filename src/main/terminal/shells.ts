// Which shells the terminal can start, and the environment it starts them with.
// No Electron import: the browser preview server reuses this module.
import { existsSync, readFileSync, realpathSync } from 'node:fs'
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

/** Where to look besides the file system checks (replaced in tests). */
export interface ShellSources {
  /** The contents of /etc/shells (the shells installed on a Unix system), or null. */
  shellsFile(): string | null
  /** The file a path finally points to (symlinks followed), to list each shell once. */
  realpath(path: string): string
}

const systemSources: ShellSources = {
  shellsFile: () => {
    try {
      return readFileSync('/etc/shells', 'utf8')
    } catch {
      return null
    }
  },
  realpath: (p) => {
    try {
      return realpathSync(p)
    } catch {
      return p
    }
  }
}

/** Unix shells by program name: their label, best known first. */
const UNIX_SHELLS: [name: string, label: string][] = [
  ['bash', 'Bash'],
  ['zsh', 'Zsh'],
  ['fish', 'Fish'],
  ['nu', 'Nushell'],
  ['pwsh', 'PowerShell'],
  ['elvish', 'Elvish'],
  ['xonsh', 'Xonsh'],
  ['ksh', 'Korn shell'],
  ['mksh', 'MirBSD Korn shell'],
  ['tcsh', 'tcsh'],
  ['csh', 'csh'],
  ['dash', 'Dash'],
  ['sh', 'sh']
]
/** In /etc/shells but not shells to type in (or restricted ones). */
const NOT_SHELLS = new Set(['nologin', 'false', 'true', 'git-shell', 'rbash', 'tmux', 'screen', 'byobu', 'sync', 'shutdown', 'halt'])
const UNIX_DIRS = ['/bin', '/usr/bin', '/usr/local/bin', '/opt/homebrew/bin', '/opt/local/bin', '/snap/bin']

/** The shells on this computer, the default first. */
export function detectShells(
  platform: NodeJS.Platform = process.platform,
  env: Env = process.env,
  exists = existsSync,
  sources: ShellSources = systemSources
): TerminalShell[] {
  const shells: TerminalShell[] = []
  const seen = new Set<string>()
  const add = (label: string, path: string | null, args: string[] = []) => {
    if (!path || !exists(path)) return
    // One entry per program: /bin/bash and /usr/bin/bash (or sh → dash) are the same shell.
    const real = sources.realpath(path)
    const key = (platform === 'win32' ? real.toLowerCase() : real)
    if (seen.has(key)) return
    seen.add(key)
    shells.push({ label, path, args })
  }
  if (platform === 'win32') {
    const root = env.SystemRoot ?? 'C:\\Windows'
    const programs = env.ProgramFiles ?? 'C:\\Program Files'
    const programsX86 = env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)'
    add('PowerShell', onPath('pwsh.exe', env, platform, exists) ?? `${programs}\\PowerShell\\7\\pwsh.exe`, ['-NoLogo'])
    add('Windows PowerShell', `${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`, ['-NoLogo'])
    add('Command Prompt', env.ComSpec ?? env.COMSPEC ?? `${root}\\System32\\cmd.exe`)
    // Git Bash: where Git for Windows usually is, else next to the git on PATH (…\Git\cmd\git.exe).
    const git = onPath('git.exe', env, platform, exists)
    const gitBash = [`${programs}\\Git\\bin\\bash.exe`, `${programsX86}\\Git\\bin\\bash.exe`, git ? git.replace(/\\(cmd|bin|mingw64\\bin)\\git\.exe$/i, '\\bin\\bash.exe') : null].find(
      (p) => p && exists(p)
    )
    add('Git Bash', gitBash ?? null, ['--login', '-i'])
    add('WSL', `${root}\\System32\\wsl.exe`)
    add('Nushell', onPath('nu.exe', env, platform, exists))
    return shells
  }
  const login = platform === 'darwin' ? ['-l'] : []
  const listed = (sources.shellsFile() ?? '')
    .split('\n')
    .map((l) => l.replace(/#.*/, '').trim())
    .filter((l) => l.startsWith('/'))
  const labelOf = (p: string) => UNIX_SHELLS.find(([n]) => n === basename(p))?.[1] ?? basename(p)
  const argsOf = (p: string) => (basename(p) === 'pwsh' ? ['-NoLogo', ...login] : login)
  // The login shell is the default.
  if (env.SHELL) add(labelOf(env.SHELL), env.SHELL, argsOf(env.SHELL))
  // Then the known shells, each where the system lists it, on PATH, or in the usual folders.
  for (const [name, label] of UNIX_SHELLS) {
    const path = [...listed.filter((p) => basename(p) === name), onPath(name, env, platform, exists), ...UNIX_DIRS.map((d) => `${d}/${name}`)].find(
      (p) => p && exists(p)
    )
    add(label, path ?? null, argsOf(name))
  }
  // Then anything else installed as a shell.
  for (const p of listed) if (!NOT_SHELLS.has(basename(p))) add(labelOf(p), p, argsOf(p))
  return shells
}

/** The chosen shell when it still exists, else the default. */
export function pickShell(shells: TerminalShell[], chosen: string | null): TerminalShell | null {
  return shells.find((s) => chosen && s.path.toLowerCase() === chosen.toLowerCase()) ?? shells[0] ?? null
}

/**
 * The terminal's environment: the user's own, without DiffStation's internals (sign-in headers are
 * never in it: they only go to DiffStation's own Git commands). When no Git is installed, the Git
 * that comes with DiffStation is put on PATH, so `git` works in the terminal too.
 */
export function terminalEnv(base: Env, platform: NodeJS.Platform, bundledGit: { bin: string; env: Record<string, string> } | null, exists = existsSync): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined || /^(ELECTRON_|DIFFSTATION_|VITE_)/.test(k) || k === 'LOCAL_GIT_DIRECTORY' || k === 'NODE_OPTIONS') continue
    env[k] = v
  }
  env.TERM = 'xterm-256color'
  env.COLORTERM = 'truecolor'
  env.TERM_PROGRAM = 'DiffStation'
  if (bundledGit && !onPath('git', env, platform, exists)) {
    const key = platform === 'win32' && 'Path' in env && !('PATH' in env) ? 'Path' : 'PATH'
    env[key] = [env[key], bundledGit.bin].filter(Boolean).join(platform === 'win32' ? ';' : delimiter)
    Object.assign(env, bundledGit.env)
  }
  return env
}
