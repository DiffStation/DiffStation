// Desktop glue for the Windows extras: how to start this DiffStation again (for the jump list and
// the Explorer menu), reg.exe, and the jump list itself.
import { app } from 'electron'
import { execFile } from 'node:child_process'
import { join, resolve } from 'node:path'
import type { RepoInfo, WindowsIntegration } from '../../shared/api'
import { explorerMenuEnabled, setExplorerMenu as writeExplorerMenu, type RegRunner } from './explorerMenu'
import { buildJumpList } from './jumpList'

const isWindows = process.platform === 'win32'

/** The program and leading arguments that start this DiffStation (in development: electron.exe <app folder>). */
export function appCommand(): { exe: string; baseArgs: string[] } {
  if (!process.defaultApp) return { exe: process.execPath, baseArgs: [] }
  // Switches (Chromium's, --user-data-dir…) may come before the app's script or folder.
  const app = process.argv.slice(1).find((a) => !a.startsWith('-'))
  return { exe: process.execPath, baseArgs: app ? [resolve(app)] : [] }
}

const regExe = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe')

const reg: RegRunner = (args) =>
  new Promise((done) => {
    execFile(regExe, args, { windowsHide: true }, (error) => {
      if (!error) return done(0)
      const code = (error as NodeJS.ErrnoException & { code?: unknown }).code
      done(typeof code === 'number' ? code : -1)
    })
  })

export async function windowsIntegration(): Promise<WindowsIntegration> {
  if (!isWindows) return { supported: false, explorerMenu: false }
  return { supported: true, explorerMenu: await explorerMenuEnabled(reg) }
}

export async function setExplorerMenu(enabled: unknown): Promise<WindowsIntegration> {
  if (!isWindows) throw new Error('The File Explorer menu is only on Windows.')
  if (typeof enabled !== 'boolean') throw new Error('Invalid setting')
  const { exe, baseArgs } = appCommand()
  await writeExplorerMenu(reg, enabled, exe, baseArgs)
  return windowsIntegration()
}

export function updateJumpList(repos: RepoInfo[]): void {
  if (!isWindows) return
  try {
    const removed = app.getJumpListSettings().removedItems.map((i) => i.args ?? '')
    const result = app.setJumpList(buildJumpList(repos, { ...appCommand(), removed }))
    if (result !== 'ok') console.warn('Jump list not updated:', result)
  } catch (e) {
    console.warn('Jump list not updated:', e)
  }
}
