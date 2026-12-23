import { app, BrowserWindow, nativeTheme, shell } from 'electron'
import { join } from 'node:path'
import { loadAccount } from './github/auth'
import { loadHostAccounts } from './hosting/store'
import { loadGitServers } from './hosting/serverStore'
import { loadSshKeys } from './git/sshKeys'
import { setKicadOverride } from './kicad'
import { applyNativeTheme, launcher, registerIpc, sendUpdateStatus, stopWatching } from './ipc'
import { parseLaunchArgs } from './launch'
import { listRepos, onReposChanged } from './repos'
import { appCommand, updateJumpList } from './windows/integration'
import { initUpdater } from './updater'
import { setDataDir } from './dataDir'
import { getSettings } from './settings'
import { applyGpuSetting } from './gpu'
import { integrateAppImage } from './appImage'
// The window and taskbar icon on Windows and Linux (macOS takes the app bundle's icon).
import icon from '../../resources/icon.png?asset'

// In the packaged app, dugite's Git binary lives outside app.asar (see electron-builder.yml).
if (app.isPackaged) {
  process.env.LOCAL_GIT_DIRECTORY = join(
    process.resourcesPath,
    'app.asar.unpacked',
    'node_modules',
    'dugite',
    'git'
  )
}

// The graphics card, or the CPU only (Settings): Electron needs to know before it is ready.
applyGpuSetting()

// One DiffStation at a time: starting it again (from File Explorer, the jump list or a command
// line) hands the folder or task to the running one.
const { exe, baseArgs } = appCommand()
const launchSkip = [exe, ...baseArgs]
const firstInstance = app.requestSingleInstanceLock()
if (!firstInstance) app.quit()
else {
  launcher.request(parseLaunchArgs(process.argv, process.cwd(), launchSkip))
  app.on('second-instance', (_event, argv, workingDirectory) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (win) {
      if (win.isMinimized()) win.restore()
      win.focus()
    }
    launcher.request(parseLaunchArgs(argv, workingDirectory, launchSkip))
  })
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 600,
    show: false,
    title: 'DiffStation',
    // Matches --bg in styles.css, so the window doesn't flash the wrong colour while loading.
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#16181d' : '#ffffff',
    autoHideMenuBar: true,
    ...(process.platform === 'darwin' ? {} : { icon }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  })

  win.once('ready-to-show', () => win.show())

  // Links open in the user's browser; the app window never navigates away.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event) => event.preventDefault())

  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.on('will-quit', () => void stopWatching())

app.whenReady().then(async () => {
  if (!firstInstance) return
  setDataDir(app.getPath('userData'))
  const appSettings = await getSettings()
  applyNativeTheme(appSettings.theme)
  await loadAccount()
  await loadHostAccounts()
  await loadGitServers()
  await loadSshKeys()
  if (!app.isPackaged) setKicadOverride(process.env.DIFFSTATION_KICAD_CLI ?? null)
  registerIpc()
  // Before the window opens, so the dock already finds the launcher for it.
  await integrateAppImage()
  createWindow()
  initUpdater(sendUpdateStatus, appSettings.autoUpdate)
  updateJumpList(await listRepos())
  onReposChanged(updateJumpList)
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
