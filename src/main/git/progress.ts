// Turns Git's `--progress` stderr into one overall percentage.
// Git prints lines like `Receiving objects:  45% (450/1000), 1.20 MiB | 2.30 MiB/s`,
// redrawn with `\r`. Each phase gets a share of the bar, so it fills smoothly from 0 to 100.
import type { ProgressPhase } from '../../shared/api'

export interface PhaseSpec {
  /** Title exactly as Git prints it (without any `remote: ` prefix). */
  title: string
  label: string
  weight: number
}

const counting: PhaseSpec = { title: 'Counting objects', label: 'Counting objects', weight: 4 }
const compressing: PhaseSpec = { title: 'Compressing objects', label: 'Compressing objects', weight: 6 }
const receiving: PhaseSpec = { title: 'Receiving objects', label: 'Downloading', weight: 65 }
const resolving: PhaseSpec = { title: 'Resolving deltas', label: 'Resolving deltas', weight: 15 }
const checkout: PhaseSpec = { title: 'Updating files', label: 'Checking out files', weight: 10 }

export const CLONE_PHASES = [counting, compressing, receiving, resolving, checkout]
export const FETCH_PHASES = [counting, compressing, receiving, { ...resolving, weight: 25 }]
export const PULL_PHASES = [counting, compressing, receiving, resolving, { ...checkout, label: 'Updating files' }]
export const PUSH_PHASES: PhaseSpec[] = [
  { title: 'Counting objects', label: 'Counting objects', weight: 5 },
  { title: 'Compressing objects', label: 'Compressing objects', weight: 10 },
  { title: 'Writing objects', label: 'Uploading', weight: 75 },
  { title: 'Resolving deltas', label: 'Server is processing', weight: 10 }
]

const LINE = /^(?:remote: )?([A-Za-z ]+?):\s+(\d+)% \((\d+)\/(\d+)\)(.*)$/

export class ProgressParser {
  private buffer = ''
  private best = 0
  private readonly total: number

  constructor(private readonly phases: PhaseSpec[]) {
    this.total = phases.reduce((sum, p) => sum + p.weight, 0)
  }

  /** Feed a stderr chunk; returns the progress updates it completed (possibly none). */
  push(chunk: string): ProgressPhase[] {
    this.buffer += chunk
    const lines = this.buffer.split(/\r|\n/)
    this.buffer = lines.pop() ?? ''
    const updates: ProgressPhase[] = []
    for (const line of lines) {
      const update = this.parse(line.trim())
      if (update) updates.push(update)
    }
    return updates
  }

  private parse(line: string): ProgressPhase | null {
    const m = LINE.exec(line)
    if (!m) return null
    const index = this.phases.findIndex((p) => p.title === m[1])
    if (index === -1) return null

    const before = this.phases.slice(0, index).reduce((sum, p) => sum + p.weight, 0)
    const overall = ((before + (this.phases[index].weight * Number(m[2])) / 100) / this.total) * 100
    // Never move backwards (submodules and multiple remotes repeat the phases).
    this.best = Math.max(this.best, overall)

    const extra = m[5].replace(/,?\s*done\.?$/, '').replace(/^,\s*/, '')
    return {
      phase: this.phases[index].label,
      percent: Math.min(100, Math.round(this.best)),
      detail: `${Number(m[3]).toLocaleString()} / ${Number(m[4]).toLocaleString()}${extra ? ` · ${extra}` : ''}`
    }
  }
}
