// Desktop (Electron) API: the shared core plus native folder pickers, the file manager,
// the system trash, and signing in to GitHub, GitLab, Gitea and Bitbucket.
import { promises as fs } from 'node:fs'
import { basename, join } from 'node:path'
import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeTheme, shell, type OpenDialogOptions, type SaveDialogOptions } from 'electron'
import { API_METHODS, LAUNCH_CHANNEL, TERMINAL_CHANNEL, PROGRESS_CHANNEL, REPO_CHANGED_CHANNEL, UPDATE_CHANNEL, type AppApi, type UpdateStatus, type ThemeSetting } from '../shared/api'
import { createCore } from './core'
import { saveNew } from './downloads'
import * as github from './github/auth'
import { listAllRepos } from './github/repos'
import * as hosting from './hosting/store'
import * as servers from './hosting/serverStore'
import { addSshKey } from './git/sshKeys'
import * as repos from './repos'
import * as settings from './settings'
import * as updater from './updater'
import { gpuStatus, restartApp } from './gpu'
import { Launcher } from './launch'
import { nodePtySpawner, scriptSpawner } from './terminal/pty'
import * as windows from './windows/integration'

async function pickFolder(title: string, buttonLabel: string, defaultPath?: string | null): Promise<string | null> {
  const win = BrowserWindow.getFocusedWindow()
  const opts: OpenDialogOptions = { title, buttonLabel, properties: ['openDirectory', 'createDirectory'] }
  if (defaultPath) opts.defaultPath = defaultPath
  const result = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0]
}

const core = createCore({
  sendProgress(progress) {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send(PROGRESS_CHANNEL, progress)
  },
  sendRepoChanged(change) {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send(REPO_CHANGED_CHANNEL, change)
  },
  trash: (path) => shell.trashItem(path),
  appVersion: () => app.getVersion(),
  githubClient: (host) => github.githubClient(host),
  hostProvider: (kind, host) => hosting.hostProvider(kind, host),
  sendTerminal(event) {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send(TERMINAL_CHANNEL, event)
  },
  // DIFFSTATION_TEST_PTY=script: script(1) instead of node-pty, for tests on Linux (never when packaged).
  ptySpawner: () => (!app.isPackaged && process.env.DIFFSTATION_TEST_PTY === 'script' ? scriptSpawner : nodePtySpawner())
})

/** Folders and tasks DiffStation is started with (see launch.ts and index.ts). */
export const launcher = new Launcher(
  (path) => core.addRepoAt(path),
  (result) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send(LAUNCH_CHANNEL, result)
  }
)

/** Native parts (menus, scrollbars, file dialogs, prefers-color-scheme) follow the app's theme. */
export function applyNativeTheme(theme: ThemeSetting): void {
  nativeTheme.themeSource = theme === 'hc-dark' ? 'dark' : theme === 'hc-light' ? 'light' : theme
}

/** Stop watching and close the terminals (app quit). */
export const stopWatching = () => {
  core.closeTerminals()
  return core.stopWatching()
}

/** Files saved in Downloads this run: the only ones showDownload reveals. */
const downloaded = new Set<string>()

const handlers: AppApi = {
  ...core.handlers,

  async addRepo() {
    const dir = await pickFolder('Add local repository', 'Add repository')
    return dir ? core.addRepoAt(dir) : null
  },

  async initRepo() {
    const dir = await pickFolder('Create a new repository in…', 'Create repository')
    return dir ? core.initRepoAt(dir) : null
  },

  async cloneRepo(url, parent) {
    if (typeof url !== 'string' || !url.trim()) throw new Error('Enter a repository URL')
    const folder =
      parent ?? (await pickFolder('Clone into folder…', 'Clone here', (await settings.getSettings()).defaultCloneFolder))
    return folder ? core.cloneInto(url, folder) : null
  },

  async chooseFolder(title, defaultPath) {
    return pickFolder(
      typeof title === 'string' ? title : 'Choose a folder',
      'Choose',
      typeof defaultPath === 'string' ? defaultPath : null
    )
  },

  async saveTextFile(title, name, text) {
    if (typeof text !== 'string') throw new Error('Nothing to save')
    const win = BrowserWindow.getFocusedWindow()
    const safe = typeof name === 'string' ? basename(name.replace(/\\/g, '/')) : 'patch.patch'
    const opts: SaveDialogOptions = {
      title: typeof title === 'string' ? title : 'Save',
      defaultPath: safe,
      filters: [
        // Offered by the name's extension: patches, or a changelog as Markdown or text.
        /\.md$/i.test(safe)
          ? { name: 'Markdown', extensions: ['md'] }
          : /\.txt$/i.test(safe)
            ? { name: 'Text', extensions: ['txt'] }
            : { name: 'Patches', extensions: ['patch', 'diff'] },
        { name: 'All files', extensions: ['*'] }
      ]
    }
    const result = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (result.canceled || !result.filePath) return false
    await fs.writeFile(result.filePath, text)
    return true
  },

  async downloadTextFile(name, text) {
    if (typeof text !== 'string') throw new Error('Nothing to save')
    const path = await saveNew(app.getPath('downloads'), name, text)
    downloaded.add(path)
    return path
  },

  async showDownload(path) {
    // Only files DiffStation itself saved there.
    if (typeof path !== 'string' || !downloaded.has(path)) throw new Error('Unknown file')
    shell.showItemInFolder(path)
  },

  async copyText(text) {
    if (typeof text !== 'string') throw new Error('Nothing to copy')
    clipboard.writeText(text)
  },
  async openTextFile(title, kind) {
    const win = BrowserWindow.getFocusedWindow()
    const opts: OpenDialogOptions = {
      title: typeof title === 'string' ? title : 'Open',
      properties: ['openFile'],
      filters:
        kind === 'patch'
          ? [
              { name: 'Patches', extensions: ['patch', 'diff', 'eml', 'mbox', 'txt'] },
              { name: 'All files', extensions: ['*'] }
            ]
          : [{ name: 'All files', extensions: ['*'] }]
    }
    const result = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    const path = result.canceled ? undefined : result.filePaths[0]
    if (!path) return null
    const stat = await fs.stat(path)
    if (stat.size > 100 * 1024 * 1024) throw new Error(`${basename(path)} is too large`)
    return { name: basename(path), text: await fs.readFile(path, 'utf8') }
  },

  async updateSettings(changes) {
    const next = await core.handlers.updateSettings(changes)
    applyNativeTheme(next.theme)
    updater.setAutoUpdate(next.autoUpdate)
    return next
  },

  async openInFileManager(repoId) {
    const repo = await repos.getRepo(repoId)
    const error = await shell.openPath(repo.path)
    if (error) throw new Error(error)
  },

  githubAccount: async () => github.getAccount(),
  githubSignInStart: () => github.startSignIn(),
  githubSignInWait: () => github.waitForSignIn(),
  githubSignInCancel: async () => github.cancelSignIn(),
  githubSignOut: () => github.signOut(),
  async githubRepos() {
    const clients = [github.githubClient(), github.getEnterpriseAccount() ? github.githubClient(github.getEnterpriseAccount()!.host) : null]
    return listAllRepos(clients, hosting.allHostProviders())
  },
  enterpriseAccount: async () => github.getEnterpriseAccount(),
  enterpriseSignIn: (server, token) => github.signInEnterprise(server, token),
  enterpriseSignOut: () => github.signOutEnterprise(),
  hostAccounts: async () => hosting.hostAccounts(),
  hostSignIn: (request) => hosting.hostSignIn(request),
  hostSignOut: (kind, host) => hosting.hostSignOut(kind, host),
  gitServers: async () => servers.gitServers(),
  gitServerAdd: (request) => servers.gitServerAdd(request),
  gitServerRemove: (url) => servers.gitServerRemove(url),
  async sshKeyAdd(path) {
    if (path !== null) return addSshKey(path)
    const win = BrowserWindow.getFocusedWindow()
    const opts: OpenDialogOptions = {
      title: 'Add an SSH key',
      buttonLabel: 'Add key',
      defaultPath: join(app.getPath('home'), '.ssh'),
      properties: ['openFile', 'showHiddenFiles']
    }
    const result = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (result.canceled || !result.filePaths[0]) return core.handlers.sshKeys()
    return addSshKey(result.filePaths[0])
  },

  takeLaunchRequests: () => launcher.take(),
  windowsIntegration: () => windows.windowsIntegration(),
  setExplorerMenu: (enabled) => windows.setExplorerMenu(enabled),

  updateStatus: updater.updateStatus,
  checkForUpdates: updater.checkForUpdates,
  installUpdate: updater.installUpdate,
  gpuStatus,
  restartApp
}

/** Send update status changes to every window. */
export function sendUpdateStatus(status: UpdateStatus): void {
  for (const win of BrowserWindow.getAllWindows()) win.webContents.send(UPDATE_CHANNEL, status)
}

export function registerIpc(): void {
  for (const name of API_METHODS) {
    const fn = handlers[name] as (...args: unknown[]) => Promise<unknown>
    ipcMain.handle(`api:${name}`, (_event, ...args: unknown[]) => fn(...args))
  }
}
