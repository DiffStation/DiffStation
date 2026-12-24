// Browser preview only: when the page isn't running inside Electron (no preload script),
// install a `window.api` that talks to src/web/server.ts over HTTP. In the desktop app this does nothing.
// Must be imported before anything that reads window.api.
import { API_METHODS, type LaunchResult, type RepoInfo, type TerminalEvent, type OperationProgress, type RepoChange, type WindowApi } from '../../shared/api'

async function call(method: string, args: unknown[]): Promise<unknown> {
  const res = await fetch(`/api/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-DiffStation': '1' },
    body: JSON.stringify(args)
  })
  if (!res.ok) throw new Error(`Preview server returned HTTP ${res.status} for ${method}`)
  const body = (await res.json()) as { value?: unknown; error?: string }
  if (body.error) throw new Error(body.error)
  return body.value
}

/** Browser preview: add the repository in this folder without asking (for the capture page). */
export const previewAddRepo = (dir: string) => call('addRepo', [dir]) as Promise<RepoInfo>

/** Running in the browser preview, not the desktop app (whose preload script provides window.api). */
export const isPreview = !('api' in window)

if (isPreview) {
  const methods = Object.fromEntries(API_METHODS.map((name) => [name, (...args: unknown[]) => call(name, args)]))
  const listeners = new Set<(p: OperationProgress) => void>()
  const changeListeners = new Set<(c: RepoChange) => void>()
  const events = new EventSource('/api/events')
  events.onmessage = (e) => {
    const progress = JSON.parse(e.data) as OperationProgress
    for (const listener of listeners) listener(progress)
  }
  const terminalListeners = new Set<(e: TerminalEvent) => void>()
  events.addEventListener('terminal', (e) => {
    const event = JSON.parse((e as MessageEvent).data) as TerminalEvent
    for (const listener of terminalListeners) listener(event)
  })
  const launchListeners = new Set<(r: LaunchResult) => void>()
  events.addEventListener('launch', (e) => {
    const result = JSON.parse((e as MessageEvent).data) as LaunchResult
    for (const listener of launchListeners) listener(result)
  })
  events.addEventListener('repo-changed', (e) => {
    const change = JSON.parse((e as MessageEvent).data) as RepoChange
    for (const listener of changeListeners) listener(change)
  })

  // There are no native folder pickers in a browser, so ask for the path instead.
  const askFolder = (message: string, fallback = '~') => {
    const value = window.prompt(message, fallback)
    return value && value.trim() ? value.trim() : null
  }

  const api: WindowApi = {
    ...(methods as unknown as WindowApi),
    async addRepo() {
      const dir = askFolder('Path of a local Git repository (any folder inside it):')
      return dir ? ((await call('addRepo', [dir])) as Awaited<ReturnType<WindowApi['addRepo']>>) : null
    },
    async initRepo() {
      const dir = askFolder('Create a new repository in this folder:')
      return dir ? ((await call('initRepo', [dir])) as Awaited<ReturnType<WindowApi['initRepo']>>) : null
    },
    async cloneRepo(url, parent) {
      const folder =
        parent ?? askFolder('Clone into which folder? (a subfolder named after the repository is created)')
      return folder ? ((await call('cloneRepo', [url, folder])) as Awaited<ReturnType<WindowApi['cloneRepo']>>) : null
    },
    async chooseFolder(title, defaultPath) {
      return askFolder(`${title}\n(Type the full path of an existing folder.)`, defaultPath ?? '~')
    },
    // A browser saves by downloading, and opens with a file input.
    async saveTextFile(_title, name, text) {
      const url = URL.createObjectURL(new Blob([text], { type: 'text/x-patch' }))
      const a = document.createElement('a')
      a.href = url
      a.download = name
      document.body.append(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
      return true
    },
    async downloadTextFile(name, text) {
      // The browser's own download (to its download folder).
      const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
      const a = document.createElement('a')
      a.href = url
      a.download = name
      document.body.append(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
      // No path to show: the browser keeps its downloads itself.
      return ''
    },
    showDownload: async () => undefined,
    copyText: (text) => navigator.clipboard.writeText(text),
    async sshKeyAdd(path) {
      const file = path ?? window.prompt('Add an SSH key: the full path of its private key file (like ~/.ssh/work_key).', '~/.ssh/')
      const keys = file?.trim() ? call('sshKeyAdd', [file.trim()]) : call('sshKeys', [])
      return (await keys) as Awaited<ReturnType<WindowApi['sshKeyAdd']>>
    },
    openTextFile(_title, kind) {
      return new Promise((resolve, reject) => {
        const input = document.createElement('input')
        input.type = 'file'
        if (kind === 'patch') input.accept = '.patch,.diff,.eml,.mbox,.txt,text/x-patch,text/x-diff,text/plain'
        input.onchange = () => {
          const file = input.files?.[0]
          if (!file) return resolve(null)
          file.text().then((text) => resolve({ name: file.name, text }), reject)
        }
        input.oncancel = () => resolve(null)
        input.click()
      })
    },
    onProgress(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    onRepoChanged(listener) {
      changeListeners.add(listener)
      return () => {
        changeListeners.delete(listener)
      }
    },
    // The preview never updates itself (its status says why).
    onUpdateStatus() {
      return () => undefined
    },
    onLaunch(listener) {
      launchListeners.add(listener)
      return () => {
        launchListeners.delete(listener)
      }
    },
    onTerminal(listener) {
      terminalListeners.add(listener)
      return () => {
        terminalListeners.delete(listener)
      }
    }
  }
  ;(window as unknown as { api: WindowApi }).api = api
  document.title = 'DiffStation (browser preview)'
}
