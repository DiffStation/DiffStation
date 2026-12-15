// Commit-graph lane layout.
// Walk commits newest → oldest, keeping `lanes`: for each column, the sha that
// column is waiting for. A commit takes the lane that expects it (or a free one);
// its first parent continues in that lane, extra parents (merges) get lanes too.
//
// Large histories: one pass records each commit's column and, every CHECKPOINT rows, the lanes
// at that point. The rows on screen are rebuilt from the nearest checkpoint, so memory grows with
// commits / CHECKPOINT × lanes, not commits × lanes, and drawing costs the same at any size.
import type { Commit } from '../../shared/api'

export interface GraphRow {
  sha: string
  parents: string[]
  /** Column of this commit's dot. */
  col: number
  /** Lane contents entering the row from above. */
  top: (string | null)[]
  /** Lane contents leaving the row downwards. */
  bottom: (string | null)[]
}

const CHECKPOINT = 256

/** Place commit `c`: updates `lanes` in place and returns its column. */
function place(lanes: (string | null)[], c: Commit): number {
  let col = lanes.indexOf(c.sha)
  if (col === -1) {
    col = lanes.indexOf(null)
    if (col === -1) col = lanes.push(null) - 1
  }
  // Every lane that was waiting for this commit ends here.
  for (let i = 0; i < lanes.length; i++) if (lanes[i] === c.sha) lanes[i] = null
  lanes[col] = c.parents[0] ?? null
  for (let k = 1; k < c.parents.length; k++) {
    const p = c.parents[k]
    if (lanes.includes(p)) continue
    const free = lanes.indexOf(null)
    if (free === -1) lanes.push(p)
    else lanes[free] = p
  }
  while (lanes.length > 0 && lanes[lanes.length - 1] === null) lanes.pop()
  return col
}

export class GraphLayout {
  /** Widest row, in lanes. */
  readonly width: number
  private readonly checkpoints: (string | null)[][] = []
  private readonly index = new Map<string, number>()

  constructor(private readonly commits: Commit[]) {
    const lanes: (string | null)[] = []
    let width = 1
    commits.forEach((c, i) => {
      if (i % CHECKPOINT === 0) this.checkpoints.push(lanes.slice())
      this.index.set(c.sha, i)
      const before = lanes.length
      const col = place(lanes, c)
      width = Math.max(width, before, lanes.length, col + 1)
    })
    this.width = width
  }

  get count(): number {
    return this.commits.length
  }

  /** Row number of a commit, or -1 if it isn't loaded. */
  indexOf(sha: string): number {
    return this.index.get(sha) ?? -1
  }

  /** The rows from `start` to `end` (exclusive), ready to draw. */
  rows(start: number, end: number): GraphRow[] {
    start = Math.max(0, start)
    end = Math.min(this.commits.length, end)
    if (start >= end) return []
    const from = Math.floor(start / CHECKPOINT) * CHECKPOINT
    const lanes = this.checkpoints[from / CHECKPOINT].slice()
    const out: GraphRow[] = []
    for (let i = from; i < end; i++) {
      const c = this.commits[i]
      if (i < start) {
        place(lanes, c)
        continue
      }
      const top = lanes.slice()
      // A new branch tip with no free lane opens one: it is part of the row from the top.
      if (!lanes.includes(c.sha) && !lanes.includes(null)) top.push(null)
      const col = place(lanes, c)
      out.push({ sha: c.sha, parents: c.parents, col, top, bottom: lanes.slice() })
    }
    return out
  }
}

/** Every row at once (small histories and tests). */
export function computeGraph(commits: Commit[]): { rows: GraphRow[]; width: number } {
  const layout = new GraphLayout(commits)
  return { rows: layout.rows(0, commits.length), width: layout.width }
}

export const LANE_COLORS = [
  '#4f9dff',
  '#f0883e',
  '#3fb950',
  '#d2a8ff',
  '#ff7b72',
  '#e3b341',
  '#39c5cf',
  '#f778ba'
]

export const laneColor = (i: number) => LANE_COLORS[i % LANE_COLORS.length]
