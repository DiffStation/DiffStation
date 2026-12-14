// Commit-graph lane layout.
// Walk commits newest → oldest, keeping `lanes`: for each column, the sha that
// column is waiting for. A commit takes the lane that expects it (or a free one);
// its first parent continues in that lane, extra parents (merges) get lanes too.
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

export interface GraphLayout {
  rows: GraphRow[]
  /** Widest row, in lanes. */
  width: number
}

export function computeGraph(commits: Commit[]): GraphLayout {
  const lanes: (string | null)[] = []
  const rows: GraphRow[] = []
  let width = 1

  const freeLane = () => {
    const i = lanes.indexOf(null)
    if (i !== -1) return i
    lanes.push(null)
    return lanes.length - 1
  }

  for (const c of commits) {
    let col = lanes.indexOf(c.sha)
    if (col === -1) col = freeLane()
    const top = lanes.slice()

    // Every lane that was waiting for this commit ends here.
    for (let i = 0; i < lanes.length; i++) if (lanes[i] === c.sha) lanes[i] = null

    lanes[col] = c.parents[0] ?? null
    for (const p of c.parents.slice(1)) {
      if (!lanes.includes(p)) lanes[freeLane()] = p
    }
    while (lanes.length > 0 && lanes[lanes.length - 1] === null) lanes.pop()

    const bottom = lanes.slice()
    width = Math.max(width, top.length, bottom.length, col + 1)
    rows.push({ sha: c.sha, parents: c.parents, col, top, bottom })
  }
  return { rows, width }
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
