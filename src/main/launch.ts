// What DiffStation was asked to do when started: open a folder (`DiffStation <folder>`, File Explorer's
// "Open in DiffStation", a jump-list entry) or a jump-list task (--clone, --add). Requests made before
// the window is ready wait until the renderer takes them; later ones (a second launch while
// DiffStation runs) are sent straight away.
// No Electron import: the browser preview server reuses this module.
import { resolve } from 'node:path'
import type { LaunchResult, RepoInfo } from '../shared/api'

export type LaunchRequest = { kind: 'open'; path: string } | { kind: 'clone' } | { kind: 'add' }

export const LAUNCH_FLAGS = { clone: '--clone', add: '--add' } as const

const samePath = (a: string, b: string) =>
  process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b

/**
 * The request in a command line. `skip` holds paths that are not arguments (the executable, and
 * in development the app's own script). Other switches (Chromium's own) are ignored.
 */
export function parseLaunchArgs(argv: readonly string[], cwd: string, skip: readonly string[] = []): LaunchRequest | null {
  const skipped = skip.map((p) => resolve(cwd, p))
  for (const arg of argv.slice(1)) {
    if (arg === LAUNCH_FLAGS.clone) return { kind: 'clone' }
    if (arg === LAUNCH_FLAGS.add) return { kind: 'add' }
    if (!arg || arg.startsWith('-')) continue
    const path = resolve(cwd, arg)
    if (skipped.some((s) => samePath(s, path))) continue
    return { kind: 'open', path }
  }
  return null
}

export class Launcher {
  private pending: LaunchRequest[] = []
  private ready = false

  constructor(
    private readonly openFolder: (path: string) => Promise<RepoInfo>,
    private readonly send: (result: LaunchResult) => void
  ) {}

  request(request: LaunchRequest | null): void {
    if (!request) return
    if (this.ready) void this.resolve(request).then(this.send)
    else this.pending.push(request)
  }

  /** The renderer is ready: hand it the waiting requests (and send later ones as they come). */
  async take(): Promise<LaunchResult[]> {
    this.ready = true
    return Promise.all(this.pending.splice(0).map((r) => this.resolve(r)))
  }

  private async resolve(request: LaunchRequest): Promise<LaunchResult> {
    if (request.kind !== 'open') return request
    try {
      return { kind: 'open', repo: await this.openFolder(request.path) }
    } catch (e) {
      return { kind: 'error', message: `Couldn't open ${request.path}. ${e instanceof Error ? e.message : String(e)}` }
    }
  }
}
