// App preferences (theme, default clone folder), stored as settings.json in the app's data folder.
// No Electron import: the browser preview server reuses this module.
import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, normalize, parse } from 'node:path'
import { detectShells } from './terminal/shells'
import { THEME_SETTINGS, type AppSettings, type ThemeSetting } from '../shared/api'
import { dataPath, writeDataFile } from './dataDir'

const FILE = 'settings.json'
const THEMES: readonly ThemeSetting[] = THEME_SETTINGS
const DEFAULTS: AppSettings = { theme: 'system', defaultCloneFolder: null, autoUpdate: true, terminalShell: null, showAvatars: true, gpuAcceleration: true }

let cache: AppSettings | null = null

/** Keep only known keys with valid values; anything else falls back to the default. */
function sanitize(data: unknown): AppSettings {
  const d = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>
  return {
    theme: THEMES.includes(d.theme as ThemeSetting) ? (d.theme as ThemeSetting) : DEFAULTS.theme,
    defaultCloneFolder:
      typeof d.defaultCloneFolder === 'string' && isAbsolute(d.defaultCloneFolder) ? d.defaultCloneFolder : null,
    autoUpdate: typeof d.autoUpdate === 'boolean' ? d.autoUpdate : DEFAULTS.autoUpdate,
    terminalShell: typeof d.terminalShell === 'string' && isAbsolute(d.terminalShell) ? d.terminalShell : null,
    showAvatars: typeof d.showAvatars === 'boolean' ? d.showAvatars : DEFAULTS.showAvatars,
    gpuAcceleration: typeof d.gpuAcceleration === 'boolean' ? d.gpuAcceleration : DEFAULTS.gpuAcceleration
  }
}

export async function getSettings(): Promise<AppSettings> {
  if (cache) return cache
  try {
    cache = sanitize(JSON.parse(await fs.readFile(dataPath(FILE), 'utf8')))
  } catch {
    cache = { ...DEFAULTS }
  }
  return cache
}

/** An existing folder typed or picked by the user: allows ~ for the home folder. */
export async function existingFolder(input: unknown): Promise<string> {
  if (typeof input !== 'string' || !input.trim()) throw new Error('Choose a folder')
  let p = input.trim()
  if (p === '~' || p.startsWith('~/') || p.startsWith('~\\')) p = join(homedir(), p.slice(1))
  if (!isAbsolute(p)) throw new Error(`Enter a full folder path, like ${join(homedir(), 'Projects')}`)
  p = normalize(p)
  const stat = await fs.stat(p).catch(() => null)
  if (!stat) throw new Error(`The folder ${p} does not exist`)
  if (!stat.isDirectory()) throw new Error(`${p} is a file, not a folder`)
  // Drop a trailing separator, except for a drive or filesystem root (C:\ or /).
  return parse(p).root === p ? p : p.replace(/[\\/]+$/, '')
}

export async function updateSettings(changes: Partial<AppSettings>): Promise<AppSettings> {
  if (!changes || typeof changes !== 'object') throw new Error('Invalid settings')
  const next = { ...(await getSettings()) }
  if ('theme' in changes) {
    if (!THEMES.includes(changes.theme as ThemeSetting)) throw new Error('Unknown theme')
    next.theme = changes.theme as ThemeSetting
  }
  if ('defaultCloneFolder' in changes) {
    const folder = changes.defaultCloneFolder
    next.defaultCloneFolder = folder === null || folder === '' ? null : await existingFolder(folder)
  }
  if ('terminalShell' in changes) {
    const shell = changes.terminalShell
    // Only a shell found on this computer: the setting starts a program.
    if (shell !== null && (typeof shell !== 'string' || !detectShells().some((s) => s.path === shell))) throw new Error('Unknown shell')
    next.terminalShell = shell as string | null
  }
  if ('autoUpdate' in changes) {
    if (typeof changes.autoUpdate !== 'boolean') throw new Error('Invalid update setting')
    next.autoUpdate = changes.autoUpdate
  }
  if ('showAvatars' in changes) {
    if (typeof changes.showAvatars !== 'boolean') throw new Error('Invalid picture setting')
    next.showAvatars = changes.showAvatars
  }
  if ('gpuAcceleration' in changes) {
    if (typeof changes.gpuAcceleration !== 'boolean') throw new Error('Invalid graphics setting')
    next.gpuAcceleration = changes.gpuAcceleration
  }
  await writeDataFile(FILE, { version: 1, ...next })
  cache = next
  return next
}
