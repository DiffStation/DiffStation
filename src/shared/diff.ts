// Unified diff parsing shared by the UI (display, line selection) and the main process (patch building).
// Rows keep `raw`, their index in splitDiffLines(text), so a selection made in the UI
// refers to exact lines of the diff text.

export type DiffRowKind = 'file' | 'meta' | 'hunk' | 'add' | 'del' | 'ctx'

export interface DiffRow {
  kind: DiffRowKind
  text: string
  /** Index of this line in splitDiffLines(text). */
  raw: number
  /** Index of the hunk this row belongs to, or -1 outside hunks. */
  hunk: number
  oldNo?: number
  newNo?: number
  /** For a `file` row: the path after the change (the b/ side). */
  path?: string
}

export const splitDiffLines = (text: string): string[] => text.replace(/\n$/, '').split('\n')

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/

export function parseHunkHeader(line: string) {
  const m = HUNK_HEADER.exec(line)
  return m
    ? {
        oldStart: Number(m[1]),
        oldCount: m[2] === undefined ? 1 : Number(m[2]),
        newStart: Number(m[3]),
        newCount: m[4] === undefined ? 1 : Number(m[4]),
        context: m[5]
      }
    : null
}

export function parseDiff(text: string): DiffRow[] {
  const rows: DiffRow[] = []
  if (!text) return rows
  let oldNo = 0
  let newNo = 0
  let hunk = -1
  let inHunk = false

  splitDiffLines(text).forEach((line, raw) => {
    if (line.startsWith('diff ')) {
      inHunk = false
      const text = line.replace(/^diff --git a\/(.*) b\/.*$/, '$1')
      // Greedy: the last " b/" starts the new path (exact unless a path contains " b/").
      const path = /^diff --git a\/.* b\/(.*)$/.exec(line)?.[1] ?? text
      rows.push({ kind: 'file', text, raw, hunk: -1, path })
      return
    }
    const header = parseHunkHeader(line)
    if (header) {
      oldNo = header.oldStart
      newNo = header.newStart
      inHunk = true
      hunk++
      rows.push({ kind: 'hunk', text: line, raw, hunk })
      return
    }
    if (!inHunk) {
      if (!/^(index |--- |\+\+\+ )/.test(line)) rows.push({ kind: 'meta', text: line, raw, hunk: -1 })
      return
    }
    if (line.startsWith('+')) rows.push({ kind: 'add', text: line.slice(1), raw, hunk, newNo: newNo++ })
    else if (line.startsWith('-')) rows.push({ kind: 'del', text: line.slice(1), raw, hunk, oldNo: oldNo++ })
    else if (line.startsWith('\\')) rows.push({ kind: 'meta', text: line, raw, hunk })
    else rows.push({ kind: 'ctx', text: line.slice(1), raw, hunk, oldNo: oldNo++, newNo: newNo++ })
  })
  return rows
}
