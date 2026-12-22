import type { Commit, LogChanges } from '../../shared/api'

/**
 * The list with what moved merged in: removed commits dropped, new ones placed by date but always
 * above their parents, labels brought up to date. Null when that cannot be done in place (a new
 * commit older than everything loaded while more is to come, or dates that contradict the graph).
 */
export function mergeLog(list: Commit[], changes: LogChanges, more: boolean): Commit[] | null {
  const gone = new Set(changes.removed)
  const refs = new Map(changes.refs)
  let kept = gone.size ? list.filter((c) => !gone.has(c.sha)) : list
  if (refs.size) {
    kept = kept.map((c) => {
      const now = refs.get(c.sha)
      return now && (now.length !== c.refs.length || now.some((r, i) => r !== c.refs[i])) ? { ...c, refs: now } : c
    })
  }
  const index = new Map<string, number>()
  kept.forEach((c, i) => index.set(c.sha, i))
  const added = changes.added.filter((c) => !index.has(c.sha))
  if (added.length === 0) return kept
  // Where each new commit goes, in the new commits' own order (children before parents).
  const at: number[] = []
  let byDate = 0
  let prev = 0
  for (const c of added) {
    while (byDate < kept.length && kept[byDate].timestamp > c.timestamp) byDate++
    let pos = byDate
    for (const p of c.parents) {
      const i = index.get(p)
      if (i !== undefined && i < pos) pos = i
    }
    if (pos < prev) return null
    if (pos === kept.length && more) return null
    at.push(pos)
    prev = pos
  }
  const out: Commit[] = []
  let k = 0
  for (let i = 0; i <= kept.length; i++) {
    while (k < added.length && at[k] === i) out.push(added[k++])
    if (i < kept.length) out.push(kept[i])
  }
  return out
}
