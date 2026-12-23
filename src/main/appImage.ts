// Run from an AppImage, DiffStation is not installed: the desktop (GNOME's dock, the app grid) finds no
// launcher for its window and shows a generic icon. So, as an installer would, write a launcher
// and the icon to the user's own folders, pointing at this AppImage. They are rewritten when the
// AppImage moves; TryExec hides the launcher once the AppImage is gone.
import { app } from 'electron'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import icon from '../../resources/icon.png?asset'

/** Same name as package.json's desktopName, which the window reports on Wayland. */
const LAUNCHER = 'diffstation.desktop'

/** A path as one argument of a launcher's Exec line, escaped as the Desktop Entry spec asks. */
export function execArg(path: string): string {
  // Inside double quotes, " ` $ and \ take a backslash; % is doubled (Exec's field codes)...
  const quoted = `"${path.replace(/[\\"`$]/g, (c) => `\\${c}`).replace(/%/g, '%%')}"`
  // ...and the whole value is a string, whose backslashes are escaped again.
  return quoted.replace(/\\/g, '\\\\')
}

/** The launcher for an AppImage at `appImage`, with its icon at `iconPath`. */
export function launcherFor(appImage: string, iconPath: string): string {
  const str = (s: string) => s.replace(/\\/g, '\\\\')
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=DiffStation',
    'Comment=Open-source desktop Git client',
    `TryExec=${str(appImage)}`,
    // GLib checks that the program exists before it turns %% back into %, so a path with a % in
    // it would hide the launcher: run that one through env (which exists) instead.
    `Exec=${appImage.includes('%') ? 'env ' : ''}${execArg(appImage)} %U`,
    `Icon=${str(iconPath)}`,
    'Terminal=false',
    'Categories=Development;RevisionControl;',
    // The window's WM_CLASS on X11 (productName), so the dock puts the window under this launcher.
    'StartupWMClass=DiffStation',
    'X-DiffStation-AppImage=true',
    ''
  ].join('\n')
}

async function writeIfChanged(path: string, data: string | Buffer): Promise<void> {
  const old = await readFile(path).catch(() => null)
  if (old && old.equals(Buffer.from(data))) return
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  await writeFile(tmp, data)
  await rename(tmp, path)
}

export async function integrateAppImage(): Promise<void> {
  const appImage = process.env.APPIMAGE
  if (process.platform !== 'linux' || !app.isPackaged || !appImage || /[\n\r]/.test(appImage)) return
  const data = process.env.XDG_DATA_HOME || join(app.getPath('home'), '.local', 'share')
  const iconPath = join(data, 'icons', 'hicolor', '512x512', 'apps', 'diffstation.png')
  try {
    await writeIfChanged(iconPath, await readFile(icon))
    await writeIfChanged(join(data, 'applications', LAUNCHER), launcherFor(appImage, iconPath))
  } catch (e) {
    console.warn('Could not add the DiffStation launcher:', e)
  }
}
