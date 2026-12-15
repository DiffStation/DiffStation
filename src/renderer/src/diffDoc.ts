// Turns unified diff text into what the Monaco diff view shows: the lines of each editor
// (one for inline, two for side by side), the gaps between them (file and hunk headers,
// and in side by side the filler that keeps both sides aligned), and for every line the
// diff line it came from, so a selection maps back to exact diff lines for line staging.
// No Monaco import here: this is plain data, testable outside the browser.
import { parseDiff, splitDiffLines, type DiffRow } from '../../shared/diff'

export type LineKind = 'ctx' | 'add' | 'del'

export interface DocLine {
  text: string
  kind: LineKind
  /** Index of this line in splitDiffLines(diff text). */
  raw: number
  oldNo?: number
  newNo?: number
  file: number
  hunk: number
  /** Index of this line in its file's old (ctx + del) or new (ctx + add) text, for highlighting. */
  side: 'old' | 'new'
  sideIndex: number
  /** The line has no newline at the end of the file. */
  noEol?: boolean
}

export type ZoneKind = 'file' | 'hunk' | 'filler' | 'truncated'

export interface Zone {
  kind: ZoneKind
  /** Model line the zone comes after (0 = above the first line). */
  after: number
  file: number
  hunk: number
  /** Filler height in lines. */
  lines: number
}

export interface EditorDoc {
  lines: DocLine[]
  zones: Zone[]
}

export interface DocFile {
  /** Path after the change (the b/ side). */
  path: string
  /** Header text, e.g. "src/a.ts" or "old.ts → new.ts". */
  title: string
  /** Lines between the file header and its first hunk worth showing (mode changes, binary, renames). */
  meta: string[]
  /** Old and new text of the lines shown (hunk lines only), for syntax highlighting. */
  oldText: string[]
  newText: string[]
  added: number
  removed: number
}

export interface DocHunk {
  header: string
  file: number
  /** Raw indices of the hunk's changed lines. */
  changes: number[]
}

export interface DiffDoc {
  /** Text before the first file (a commit's header and file stat). */
  preamble: string[]
  files: DocFile[]
  hunks: DocHunk[]
  inline: EditorDoc
  left: EditorDoc
  right: EditorDoc
  truncated: boolean
  /** Raw indices of all changed lines. */
  changes: number[]
}

/** File header lines that say something (the index / --- / +++ lines don't). */
const META_SHOWN = /^(new file mode|deleted file mode|old mode|new mode|similarity index|dissimilarity index|rename from|rename to|copy from|copy to|Binary files)/

function fileTitle(row: DiffRow, metaLines: string[]): string {
  const path = row.path ?? row.text
  const from = metaLines.find((l) => l.startsWith('rename from ') || l.startsWith('copy from '))
  return from ? `${from.replace(/^(rename|copy) from /, '')} → ${path}` : path
}

export function buildDiffDoc(text: string): DiffDoc {
  const rows = parseDiff(text)
  const raw = splitDiffLines(text)
  const doc: DiffDoc = {
    preamble: [],
    files: [],
    hunks: [],
    inline: { lines: [], zones: [] },
    left: { lines: [], zones: [] },
    right: { lines: [], zones: [] },
    truncated: false,
    changes: []
  }
  if (!text) return doc

  const firstFile = rows.find((r) => r.kind === 'file')
  if (firstFile) doc.preamble = raw.slice(0, firstFile.raw)
  else {
    // Not a diff of files (no "diff --git" line): show the text as it is.
    if (!rows.some((r) => r.kind === 'hunk')) {
      doc.preamble = raw
      return doc
    }
  }
  // Stash and commit diffs from `git show` put the header above the first file.
  doc.preamble = doc.preamble.filter((l, i, all) => i < all.length - 1 || l.trim() !== '')

  const { inline, left, right } = doc
  let file = -1
  let hunk = -1
  let pendingDel: DocLine[] = []
  let pendingAdd: DocLine[] = []
  const fileRows: DiffRow[] = []

  const zone = (target: EditorDoc, kind: ZoneKind, lines = 0) =>
    target.zones.push({ kind, after: target.lines.length, file, hunk, lines })

  /** Side by side: put a run of removed / added lines side by side, padding the shorter side. */
  const flush = () => {
    if (pendingDel.length === 0 && pendingAdd.length === 0) return
    left.lines.push(...pendingDel)
    right.lines.push(...pendingAdd)
    const diff = pendingDel.length - pendingAdd.length
    if (diff > 0) zone(right, 'filler', diff)
    else if (diff < 0) zone(left, 'filler', -diff)
    pendingDel = []
    pendingAdd = []
  }

  const startFile = (row: DiffRow) => {
    flush()
    file = doc.files.length
    fileRows.push(row)
    hunk = -1
    doc.files.push({ path: row.path ?? row.text, title: row.path ?? row.text, meta: [], oldText: [], newText: [], added: 0, removed: 0 })
    for (const t of [inline, left, right]) zone(t, 'file')
  }

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]
    if (r.kind === 'file') {
      startFile(r)
      continue
    }
    if (file === -1) continue // preamble
    const f = doc.files[file]
    if (r.kind === 'hunk') {
      flush()
      hunk = doc.hunks.length
      doc.hunks.push({ header: r.text, file, changes: [] })
      for (const t of [inline, left, right]) zone(t, 'hunk')
      continue
    }
    if (r.kind === 'meta') {
      if (r.text.startsWith('\\ Diff truncated')) {
        doc.truncated = true
        continue
      }
      if (r.text.startsWith('\\')) {
        // "\ No newline at end of file" belongs to the line before it.
        const prev = rows[i - 1]
        const mark = (lines: DocLine[]) => {
          const last = lines.findLast((l) => l.raw === prev?.raw)
          if (last) last.noEol = true
        }
        mark(inline.lines)
        mark(left.lines)
        mark(right.lines)
        mark(pendingDel)
        mark(pendingAdd)
        continue
      }
      if (r.hunk === -1 && META_SHOWN.test(r.text) && f.meta.length < 20) f.meta.push(r.text)
      continue
    }

    const side: 'old' | 'new' = r.kind === 'del' ? 'old' : 'new'
    const line: DocLine = {
      text: r.text,
      kind: r.kind as LineKind,
      raw: r.raw,
      oldNo: r.oldNo,
      newNo: r.newNo,
      file,
      hunk,
      side,
      sideIndex: side === 'old' ? f.oldText.length : f.newText.length
    }
    if (r.kind === 'ctx') {
      f.oldText.push(r.text)
      f.newText.push(r.text)
    } else if (r.kind === 'del') {
      f.oldText.push(r.text)
      f.removed++
    } else {
      f.newText.push(r.text)
      f.added++
    }
    inline.lines.push(line)

    if (r.kind === 'ctx') {
      flush()
      // The left copy points at the old text, which differs in index from the new text.
      left.lines.push({ ...line, side: 'old', sideIndex: f.oldText.length - 1 })
      right.lines.push(line)
    } else {
      doc.hunks[hunk].changes.push(r.raw)
      doc.changes.push(r.raw)
      ;(r.kind === 'del' ? pendingDel : pendingAdd).push(line)
    }
  }
  flush()

  // Titles need the meta lines (renames), which come after the file row.
  doc.files.forEach((f, i) => (f.title = fileTitle(fileRows[i], f.meta)))

  if (doc.truncated) for (const t of [inline, left, right]) t.zones.push({ kind: 'truncated', after: t.lines.length, file, hunk, lines: 0 })
  return doc
}

/** A selection in an editor: 1-based model lines, as Monaco reports them. */
export interface LineSpan {
  startLine: number
  startColumn: number
  endLine: number
  endColumn: number
  /** Count the last line even if the selection ends at its start (keyboard selections end on the cursor's line). */
  includeEnd?: boolean
}

/**
 * Raw indices of the changed lines a set of selections covers. A selection that ends at the
 * start of a line (dragging to the line below, or clicking a line number) doesn't include
 * that line, unless includeEnd says so.
 */
export function selectedChanges(lines: DocLine[], spans: LineSpan[]): number[] {
  const out = new Set<number>()
  for (const s of spans) {
    let end = s.endLine
    if (end > s.startLine && s.endColumn === 1 && !s.includeEnd) end--
    for (let n = s.startLine; n <= end; n++) {
      const l = lines[n - 1]
      if (l && l.kind !== 'ctx') out.add(l.raw)
    }
  }
  return [...out].sort((a, b) => a - b)
}

/** Line number labels: inline shows the old and new numbers side by side. */
export function lineLabels(lines: DocLine[], mode: 'inline' | 'old' | 'new'): { labels: string[]; width: number } {
  let max = 1
  for (const l of lines) max = Math.max(max, l.oldNo ?? 0, l.newNo ?? 0)
  const w = String(max).length
  const pad = (n: number | undefined) => (n === undefined ? '' : String(n)).padStart(w)
  const labels = lines.map((l) =>
    mode === 'inline' ? `${pad(l.oldNo)} ${pad(l.newNo)}` : pad(mode === 'old' ? l.oldNo : l.newNo)
  )
  return { labels, width: mode === 'inline' ? 2 * w + 1 : w }
}

const LANGUAGE_BY_NAME: Record<string, string> = {
  dockerfile: 'dockerfile',
  makefile: 'shell',
  gemfile: 'ruby',
  rakefile: 'ruby',
  '.gitignore': 'shell',
  '.bashrc': 'shell',
  '.zshrc': 'shell',
  'cmakelists.txt': 'shell'
}

/** Monaco language id for a path, from a list of { id, extensions, filenames } (Monaco's getLanguages()). */
export function languageFor(
  path: string,
  languages: { id: string; extensions?: string[]; filenames?: string[] }[]
): string {
  const name = path.split('/').pop()!.toLowerCase()
  if (LANGUAGE_BY_NAME[name]) return LANGUAGE_BY_NAME[name]
  let best = ''
  let bestLen = 0
  for (const lang of languages) {
    if (lang.filenames?.some((f) => f.toLowerCase() === name)) return lang.id
    for (const ext of lang.extensions ?? []) {
      const e = ext.toLowerCase()
      if (name.endsWith(e) && e.length > bestLen) {
        best = lang.id
        bestLen = e.length
      }
    }
  }
  return best || 'plaintext'
}
