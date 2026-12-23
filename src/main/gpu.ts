// Drawing with the graphics card or on the CPU (Settings → Appearance). Electron decides this before
// it starts, so the setting is read straight from settings.json here and takes effect on restart.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { GpuStatus } from '../shared/api'

let accelerated = true

/** Call before the app is ready: turns the graphics card off when the setting says so. */
export function applyGpuSetting(): void {
  try {
    const saved = JSON.parse(readFileSync(join(app.getPath('userData'), 'settings.json'), 'utf8')) as { gpuAcceleration?: unknown }
    accelerated = saved.gpuAcceleration !== false
  } catch {
    accelerated = true
  }
  if (!accelerated) app.disableHardwareAcceleration()
}

export async function gpuStatus(): Promise<GpuStatus> {
  return { accelerated, applies: true }
}

/** Start DiffStation again (the new one starts once this one has quit). */
export async function restartApp(): Promise<void> {
  app.relaunch()
  app.quit()
}
