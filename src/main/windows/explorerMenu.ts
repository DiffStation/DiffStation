// "Open in DiffStation" in File Explorer's right-click menu, for a folder and for a folder's
// background. Per user (HKCU), written with reg.exe, so it needs no administrator rights and
// works for the portable build too. The installer adds the same keys (build/installer.nsh).
// On Windows 11 the entry is under "Show more options".
// No Electron import: the browser preview server reuses this module with a pretend registry.
import { quoteArg } from './jumpList'

/** Runs reg.exe with these arguments; resolves its exit code. */
export type RegRunner = (args: string[]) => Promise<number>

export const MENU_KEYS = [
  'HKCU\\Software\\Classes\\Directory\\shell\\DiffStation',
  'HKCU\\Software\\Classes\\Directory\\Background\\shell\\DiffStation'
]
export const MENU_LABEL = 'Open in DiffStation'

/** The command Explorer runs: %V is the folder (clicked, or whose background was clicked). */
export function menuCommand(exe: string, baseArgs: readonly string[]): string {
  return [exe, ...baseArgs].map((a) => quoteArg(a)).join(' ') + ' "%V"'
}

export async function explorerMenuEnabled(reg: RegRunner): Promise<boolean> {
  return (await reg(['query', `${MENU_KEYS[0]}\\command`, '/ve'])) === 0
}

export async function setExplorerMenu(reg: RegRunner, enabled: boolean, exe: string, baseArgs: readonly string[]): Promise<void> {
  for (const key of MENU_KEYS) {
    if (!enabled) {
      // 1 = not there, which is what we want.
      const code = await reg(['delete', key, '/f'])
      if (code !== 0 && code !== 1) throw new Error(`Windows refused to change the Explorer menu (reg exit code ${code}).`)
      continue
    }
    for (const args of [
      ['add', key, '/ve', '/d', MENU_LABEL, '/f'],
      ['add', key, '/v', 'Icon', '/d', `${exe},0`, '/f'],
      ['add', `${key}\\command`, '/ve', '/d', menuCommand(exe, baseArgs), '/f']
    ]) {
      const code = await reg(args)
      if (code !== 0) throw new Error(`Windows refused to change the Explorer menu (reg exit code ${code}).`)
    }
  }
}
