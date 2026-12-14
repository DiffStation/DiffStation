import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { API_METHODS, PROGRESS_CHANNEL, type OperationProgress, type WindowApi } from '../shared/api'

// Expose a typed, minimal API. The renderer never gets Node.js or raw ipcRenderer access.
const methods = Object.fromEntries(
  API_METHODS.map((name) => [name, (...args: unknown[]) => ipcRenderer.invoke(`api:${name}`, ...args)])
)

const api: WindowApi = {
  ...(methods as unknown as Omit<WindowApi, 'onProgress'>),

  onProgress(listener) {
    const handler = (_event: IpcRendererEvent, progress: OperationProgress) => listener(progress)
    ipcRenderer.on(PROGRESS_CHANNEL, handler)
    return () => {
      ipcRenderer.removeListener(PROGRESS_CHANNEL, handler)
    }
  }
}

contextBridge.exposeInMainWorld('api', api)
