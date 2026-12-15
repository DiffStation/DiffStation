// Desktop (Electron) API: the shared core plus native folder pickers, the file manager,
// the system trash and GitHub sign-in.
import { BrowserWindow, dialog, ipcMain, shell, type OpenDialogOptions } from 'electron'
import { API_METHODS, PROGRESS_CHANNEL, REPO_CHANGED_CHANNEL, type GitDesktopApi } from '../shared/api'
import { createCore } from './core'
import * as github from './github/auth'
import { listGitHubRepos } from './github/repos'
import * as repos from './repos'

async function pickFolder(title: string, buttonLabel: string): Promise<string | null> {
  const win = BrowserWindow.getFocusedWindow()
  const opts: OpenDialogOptions = { title, buttonLabel, properties: ['openDirectory', 'createDirectory'] }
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
  trash: (path) => shell.trashItem(path)
})

/** Stop watching (app quit). */
export const stopWatching = () => core.stopWatching()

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

  async cloneRepo(url) {
    if (typeof url !== 'string' || !url.trim()) throw new Error('Enter a repository URL')
    const parent = await pickFolder('Clone into folder…', 'Clone here')
    return parent ? core.cloneInto(url, parent) : null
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
  githubRepos: () => listGitHubRepos()
}

export function registerIpc(): void {
  for (const name of API_METHODS) {
    const fn = handlers[name] as (...args: unknown[]) => Promise<unknown>
    ipcMain.handle(`api:${name}`, (_event, ...args: unknown[]) => fn(...args))
  }
}
