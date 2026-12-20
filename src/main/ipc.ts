// Desktop (Electron) API: the shared core plus native folder pickers, the file manager,
// the system trash, and signing in to GitHub, GitLab, Gitea and Bitbucket.
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell, type OpenDialogOptions } from 'electron'
import { API_METHODS, LAUNCH_CHANNEL, TERMINAL_CHANNEL, PROGRESS_CHANNEL, REPO_CHANGED_CHANNEL, UPDATE_CHANNEL, type GitDesktopApi, type UpdateStatus, type ThemeSetting } from '../shared/api'
import { createCore } from './core'
import * as github from './github/auth'
import { listAllRepos } from './github/repos'
import * as hosting from './hosting/store'
import * as repos from './repos'
import * as settings from './settings'
import * as updater from './updater'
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
  githubClient: (host) => github.githubClient(host),
  hostProvider: (kind, host) => hosting.hostProvider(kind, host),
  sendTerminal(event) {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send(TERMINAL_CHANNEL, event)
  },
  // GITDESK_TEST_PTY=script: script(1) instead of node-pty, for tests on Linux (never when packaged).
  ptySpawner: () => (!app.isPackaged && process.env.GITDESK_TEST_PTY === 'script' ? scriptSpawner : nodePtySpawner())
})

/** Folders and tasks GitDesk is started with (see launch.ts and index.ts). */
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

const handlers: GitDesktopApi = {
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

  takeLaunchRequests: () => launcher.take(),
  windowsIntegration: () => windows.windowsIntegration(),
  setExplorerMenu: (enabled) => windows.setExplorerMenu(enabled),

  updateStatus: updater.updateStatus,
  checkForUpdates: updater.checkForUpdates,
  installUpdate: updater.installUpdate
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
