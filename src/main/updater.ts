// App updates from GitHub Releases (electron-updater): check at start and every few hours when
// the setting is on, download a newer version in the background, install it on restart (or
// when the app quits). Supported: the Windows installer (NSIS) and the Linux AppImage.
//
// For testing in development, DIFFSTATION_UPDATE_DEV_CONFIG names an app-update.yml to read
// instead of the packaged one (e.g. a generic provider on localhost).
import { app } from 'electron'
import type { AppUpdater, ProgressInfo, UpdateInfo } from 'electron-updater'
import type { UpdateStatus } from '../shared/api'

const FIRST_CHECK_MS = 15_000
const CHECK_EVERY_MS = 4 * 60 * 60 * 1000
/** After a failed check (offline, GitHub down), try again sooner. */
const RETRY_MS = 30 * 60 * 1000

let status: UpdateStatus = {
  state: 'idle',
  currentVersion: '',
  version: null,
  percent: null,
  reason: null,
  lastChecked: null
}
let send: (s: UpdateStatus) => void = () => undefined
let updater: AppUpdater | null = null
let loading: Promise<AppUpdater | null> | null = null
let timer: ReturnType<typeof setTimeout> | null = null
let checking: Promise<void> | null = null

function set(changes: Partial<UpdateStatus>): void {
  status = { ...status, ...changes }
  send(status)
}

/** Why this copy can't update itself, or null if it can. */
function unsupportedReason(): string | null {
  if (process.env.DIFFSTATION_UPDATE_DEV_CONFIG) return null
  if (!app.isPackaged) return 'Updates install in the packaged app only (this is a development build).'
  if (process.platform === 'win32' && process.env.PORTABLE_EXECUTABLE_DIR) {
    return 'This is the portable version, which can’t update itself: download new versions from the releases page.'
  }
  if (process.platform === 'linux' && !process.env.APPIMAGE) {
    return 'Only the AppImage updates itself: update this copy the way you installed it.'
  }
  if (process.platform === 'darwin') {
    return 'Automatic updates on macOS need a signed build: download new versions from the releases page.'
  }
  return null
}

/** A short, readable error (electron-updater's can include whole HTTP responses). */
function describe(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e)
  if (/ERR_UPDATER_LATEST_VERSION_NOT_FOUND|404|Cannot find latest/i.test(text)) return 'No published release was found.'
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|net::ERR_/i.test(text)) return 'Couldn’t reach GitHub. Check your connection and try again.'
  if (/sha512 checksum mismatch/i.test(text)) return 'The download was damaged (checksum mismatch). Try again.'
  const first = text.split('\n')[0].trim()
  return first.length > 300 ? `${first.slice(0, 300)}…` : first
}

async function load(): Promise<AppUpdater | null> {
  if (updater) return updater
  loading ??= import('electron-updater').then((mod) => {
    // A CommonJS module: Node's import() can't see `autoUpdater` (a getter) as a named export.
    const autoUpdater = (mod as unknown as { default?: typeof mod }).default?.autoUpdater ?? mod.autoUpdater
    autoUpdater.logger = null
    autoUpdater.autoDownload = true
    autoUpdater.autoInstallOnAppQuit = true
    autoUpdater.allowPrerelease = false
    const devConfig = process.env.DIFFSTATION_UPDATE_DEV_CONFIG
    if (devConfig) {
      autoUpdater.forceDevUpdateConfig = true
      autoUpdater.updateConfigPath = devConfig
    }
    autoUpdater.on('checking-for-update', () => {
      if (status.state !== 'downloading' && status.state !== 'ready') set({ state: 'checking', reason: null })
    })
    autoUpdater.on('update-available', (info: UpdateInfo) => set({ state: 'downloading', version: info.version, percent: 0, reason: null }))
    autoUpdater.on('download-progress', (p: ProgressInfo) => {
      const percent = Math.round(p.percent)
      if (percent !== status.percent) set({ state: 'downloading', percent })
    })
    autoUpdater.on('update-downloaded', (info: UpdateInfo) =>
      set({ state: 'ready', version: info.version, percent: 100, reason: null, lastChecked: Date.now() })
    )
    autoUpdater.on('update-not-available', () => set({ state: 'up-to-date', version: null, percent: null, reason: null, lastChecked: Date.now() }))
    autoUpdater.on('error', (e: Error) => {
      // A failed background check after a finished download keeps the update ready.
      if (status.state === 'ready') return
      set({ state: 'error', percent: null, reason: describe(e), lastChecked: Date.now() })
    })
    updater = autoUpdater
    return autoUpdater
  })
  return loading
}

/** Check (and download what's found). Concurrent calls share one check. */
async function check(): Promise<void> {
  if (status.state === 'unsupported' || status.state === 'ready') return
  checking ??= (async () => {
    try {
      const u = await load()
      if (!u) return
      set({ state: 'checking', reason: null })
      const result = await u.checkForUpdates()
      // The download runs on after the check: wait for it, so a manual check reports "ready".
      if (result?.downloadPromise) await result.downloadPromise
    } catch (e) {
      if (status.state !== 'ready') set({ state: 'error', percent: null, reason: describe(e), lastChecked: Date.now() })
    } finally {
      checking = null
    }
  })()
  return checking
}

function schedule(delay: number): void {
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => {
    timer = null
    void check().finally(() => {
      if (autoEnabled) schedule(status.state === 'error' ? RETRY_MS : CHECK_EVERY_MS)
    })
  }, delay)
}

let autoEnabled = false

/** Start (or stop) the automatic checks, e.g. when the setting changes. */
export function setAutoUpdate(enabled: boolean): void {
  autoEnabled = enabled && status.state !== 'unsupported'
  if (!autoEnabled) {
    if (timer) clearTimeout(timer)
    timer = null
  } else if (!timer && !checking) {
    // Soon if never checked or the last check failed; else when the regular interval is up.
    const since = status.lastChecked ? Date.now() - status.lastChecked : Infinity
    schedule(status.state === 'error' || since >= CHECK_EVERY_MS ? FIRST_CHECK_MS : Math.max(FIRST_CHECK_MS, CHECK_EVERY_MS - since))
  }
}

export function initUpdater(sendStatus: (s: UpdateStatus) => void, autoUpdate: boolean): void {
  send = sendStatus
  const reason = unsupportedReason()
  status = { ...status, currentVersion: app.getVersion(), ...(reason ? { state: 'unsupported', reason } : {}) }
  setAutoUpdate(autoUpdate)
}

export const updateStatus = async (): Promise<UpdateStatus> => status

export async function checkForUpdates(): Promise<UpdateStatus> {
  await check()
  return status
}

export async function installUpdate(): Promise<void> {
  if (status.state !== 'ready' || !updater) throw new Error('No update has been downloaded yet.')
  const u = updater
  // Reply first: quitting closes the window that is waiting for this call.
  setImmediate(() => u.quitAndInstall(true, true))
}
