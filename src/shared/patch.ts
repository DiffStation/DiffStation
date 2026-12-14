// Build a patch containing only some of a diff's changed lines (line / hunk staging).
//
// stage   = apply the patch forward to the index        (diff: index → worktree)
// unstage = apply the patch in reverse to the index     (diff: HEAD → index)
// discard = apply the patch in reverse to the worktree  (diff: index → worktree)
//
// Forward: unselected `+` lines are dropped, unselected `-` lines become context.
// Reverse: unselected `+` lines become context, unselected `-` lines are dropped.
// Either way the side that currently exists on disk / in the index is left exactly as it is,
// so the patch applies cleanly.
import { parseHunkHeader, splitDiffLines } from './diff'

export type LineAction = 'stage' | 'unstage' | 'discard'

interface Entry {
  type: ' ' | '+' | '-'
  text: string
  /** Followed by "\ No newline at end of file": the last line of its side(s), without a newline. */
  noEol: boolean
}

/**
 * A "no newline" line must be the last line on its side (old = lines except `+`, new = lines except `-`).
 * Partial selections can put more lines after it. Then the line needs a newline on that side:
 * a `-`/`+` line just loses its marker; a context line is split into `-`/`+`, so only the side
 * where it really is last keeps the marker. (The side that exists on disk is never changed:
 * its marked line is always last there.)
 */
function fixMissingNewlines(entries: Entry[]): Entry[] {
  const lastOld = entries.findLastIndex((e) => e.type !== '+')
  const lastNew = entries.findLastIndex((e) => e.type !== '-')
  const out: Entry[] = []
  entries.forEach((e, i) => {
    if (!e.noEol) out.push(e)
    else if (e.type === '-') out.push({ ...e, noEol: i === lastOld })
    else if (e.type === '+') out.push({ ...e, noEol: i === lastNew })
    else if (i === lastOld && i === lastNew) out.push(e)
    else {
      out.push({ type: '-', text: e.text, noEol: i === lastOld })
      out.push({ type: '+', text: e.text, noEol: i === lastNew })
    }
  })
  return out
}

function header(lines: string[]): string[] {
  const first = lines.findIndex((l) => l.startsWith('@@'))
  return first === -1 ? lines : lines.slice(0, first)
}

/** Which line actions a single-file diff supports (empty when partial changes are impossible). */
export function supportedLineActions(diffText: string, side: 'unstaged' | 'staged'): LineAction[] {
  const lines = splitDiffLines(diffText)
  const head = header(lines)
  if (!lines.some((l) => l.startsWith('@@ '))) return [] // binary, mode-only, empty
  if (head.filter((l) => l.startsWith('diff ')).length !== 1) return []
  if (head.some((l) => l.startsWith('diff --cc') || l.startsWith('diff --combined'))) return [] // conflicts
  if (lines.some((l) => l.startsWith('\\ Diff truncated'))) return []
  const isNew = head.some((l) => l.startsWith('new file mode'))
  const isDeleted = head.some((l) => l.startsWith('deleted file mode'))
  if (isDeleted) return []
  if (side === 'unstaged') return isNew ? ['stage'] : ['stage', 'discard']
  return isNew ? [] : ['unstage']
}

/**
 * Build a patch with only the selected changed lines.
 * @param selected indices into splitDiffLines(diffText) of the `+`/`-` lines to include
 * @returns the patch text, or null if no selected line is a change
 */
export function buildPartialPatch(diffText: string, selected: ReadonlySet<number>, action: LineAction): string | null {
  const lines = splitDiffLines(diffText)
  const reverse = action !== 'stage'
  const out = [...header(lines)]
  let delta = 0 // running difference between the two sides, from hunks already emitted
  let emitted = false

  for (let i = 0; i < lines.length; i++) {
    const h = parseHunkHeader(lines[i])
    if (!h) continue

    const kept: Entry[] = []
    let changes = 0
    let last: Entry | null = null // previous line, so a "\ No newline" marker can attach to it

    for (i = i + 1; i < lines.length && !lines[i].startsWith('@@'); i++) {
      const line = lines[i]
      const kind = line[0]
      if (kind === '\\') {
        if (last) last.noEol = true
        continue
      }
      const text = line.slice(1)
      last = null

      if (kind === '+' || kind === '-') {
        if (selected.has(i)) {
          last = { type: kind, text, noEol: false }
          changes++
        } else if ((kind === '+') === reverse) {
          // Unselected line that exists on the side being kept: it stays, as context.
          last = { type: ' ', text, noEol: false }
        }
        // else: unselected line that doesn't exist on the kept side: drop it (and its marker).
      } else {
        // Context (also handles `diff.suppressBlankEmpty`, where empty context lines have no leading space).
        last = { type: ' ', text, noEol: false }
      }
      if (last) kept.push(last)
    }
    i-- // the outer loop's i++ lands on the next @@ line

    if (changes === 0) continue
    const body = fixMissingNewlines(kept)
    const oldCount = body.filter((e) => e.type !== '+').length
    const newCount = body.filter((e) => e.type !== '-').length

    // The side that exists now keeps its original start; the other side shifts by earlier hunks.
    let oldStart: number
    let newStart: number
    if (reverse) {
      newStart = h.newStart
      oldStart = h.newStart + delta
      if (newCount === 0 && oldCount > 0) oldStart++
      if (oldCount === 0 && newCount > 0) oldStart--
      delta += oldCount - newCount
    } else {
      oldStart = h.oldStart
      newStart = h.oldStart + delta
      if (oldCount === 0 && newCount > 0) newStart++
      if (newCount === 0 && oldCount > 0) newStart--
      delta += newCount - oldCount
    }

    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@${h.context}`)
    for (const e of body) {
      out.push(e.type + e.text)
      if (e.noEol) out.push('\\ No newline at end of file')
    }
    emitted = true
  }

  return emitted ? out.join('\n') + '\n' : null
}
