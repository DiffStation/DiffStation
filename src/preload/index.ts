import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import {
  API_METHODS,
  PROGRESS_CHANNEL,
  REPO_CHANGED_CHANNEL,
  UPDATE_CHANNEL,
  LAUNCH_CHANNEL,
  TERMINAL_CHANNEL,
  type LaunchResult,
  type TerminalEvent,
  type OperationProgress,
  type RepoChange,
  type UpdateStatus,
  type WindowApi
} from '../shared/api'

// Expose a typed, minimal API. The renderer never gets Node.js or raw ipcRenderer access.
const methods = Object.fromEntries(
  API_METHODS.map((name) => [name, (...args: unknown[]) => ipcRenderer.invoke(`api:${name}`, ...args)])
)

const api: WindowApi = {
  ...(methods as unknown as Omit<WindowApi, 'onProgress' | 'onRepoChanged' | 'onUpdateStatus' | 'onLaunch' | 'onTerminal'>),

  onProgress(listener) {
    const handler = (_event: IpcRendererEvent, progress: OperationProgress) => listener(progress)
    ipcRenderer.on(PROGRESS_CHANNEL, handler)
    return () => {
      ipcRenderer.removeListener(PROGRESS_CHANNEL, handler)
    }
  },

  onRepoChanged(listener) {
    const handler = (_event: IpcRendererEvent, change: RepoChange) => listener(change)
    ipcRenderer.on(REPO_CHANGED_CHANNEL, handler)
    return () => {
      ipcRenderer.removeListener(REPO_CHANGED_CHANNEL, handler)
    }
  },

  onUpdateStatus(listener) {
    const handler = (_event: IpcRendererEvent, status: UpdateStatus) => listener(status)
    ipcRenderer.on(UPDATE_CHANNEL, handler)
    return () => {
      ipcRenderer.removeListener(UPDATE_CHANNEL, handler)
    }
  },

  onLaunch(listener) {
    const handler = (_event: IpcRendererEvent, result: LaunchResult) => listener(result)
    ipcRenderer.on(LAUNCH_CHANNEL, handler)
    return () => {
      ipcRenderer.removeListener(LAUNCH_CHANNEL, handler)
    }
  },

  onTerminal(listener) {
    const handler = (_event: IpcRendererEvent, terminalEvent: TerminalEvent) => listener(terminalEvent)
    ipcRenderer.on(TERMINAL_CHANNEL, handler)
    return () => {
      ipcRenderer.removeListener(TERMINAL_CHANNEL, handler)
    }
  }
}

contextBridge.exposeInMainWorld('api', api)
