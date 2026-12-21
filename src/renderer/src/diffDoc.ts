// Turns unified diff text into what the Monaco diff view shows: the lines of each editor
// (one for inline, two for side by side), the gaps between them (file and hunk headers,
// and in side by side the filler that keeps both sides aligned), and for every line the
// diff line it came from, so a selection maps back to exact diff lines for line staging.
//
// Given a file's old text (the blob named on its `index` line), the doc can also show the
// unchanged lines the diff leaves out ("expanding" a gap), and the new text is rebuilt by
// applying the hunks to the old one, so both sides can be highlighted as whole files.
// No Monaco import here: this is plain data, testable outside the browser.
import { parseDiff, parseHunkHeader, splitDiffLines, type DiffRow } from '../../shared/diff'

export type LineKind = 'ctx' | 'add' | 'del'

export interface DocLine {
  text: string
  kind: LineKind
  /** Index of this line in splitDiffLines(diff text), or -1 for an unchanged line the diff left out. */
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
  /** Changed parts of a removed / added line that replaces another: [start, end) columns, 0-based. */
  words?: [number, number][]
}

export type ZoneKind = 'file' | 'hunk' | 'filler' | 'more' | 'truncated'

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
  /** Blob of the old side, from the `index` line (absent for new files and when Git didn't print one). */
  oldOid?: string
  /** Blob of the new side, from the `index` line (absent for deleted files). For unstaged and untracked
   *  changes Git hasn't stored it: it is the hash of the working-copy file. */
  newOid?: string
  /** Git printed "Binary files … differ": no lines to show. */
  binary: boolean
  hunkCount: number
  /** The whole old and new file, when the old text was given and matches the diff. */
  fullOld?: string[]
  fullNew?: string[]
  /** Unchanged lines left out after the last hunk (0 when shown or unknown). */
  hiddenBelow: number
  /** Any unchanged lines left out (above a hunk or below the last). */
  hasHidden: boolean
}

export interface DocHunk {
  header: string
  file: number
  /** Position of the hunk in its file. */
  index: number
  /** Raw indices of the hunk's changed lines. */
  changes: number[]
  /** Unchanged lines left out between this hunk and the one before (or the file start); 0 when shown or unknown. */
  hiddenAbove: number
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

export interface DiffDocOptions {
  /** The old text of some files (by file index), e.g. from the blob on their `index` line. */
  oldTexts?: Map<number, string>
  /** Show the unchanged lines left out above hunk `gap` of a file (gap = hunk count: below the last hunk). */
  expanded?(file: number, gap: number): boolean
}

/** File header lines that say something (the index / --- / +++ lines don't). */
const META_SHOWN = /^(new file mode|deleted file mode|old mode|new mode|similarity index|dissimilarity index|rename from|rename to|copy from|copy to|Binary files)/

function fileTitle(row: DiffRow, metaLines: string[]): string {
  const path = row.path ?? row.text
  const from = metaLines.find((l) => l.startsWith('rename from ') || l.startsWith('copy from '))
  return from ? `${from.replace(/^(rename|copy) from /, '')} → ${path}` : path
}

/** A file's text as lines, the way diff lines are: no line breaks, a final newline doesn't make an extra line. */
export function textLines(text: string): string[] {
  if (text === '') return []
  const lines = text.split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  return lines
}

interface ParsedHunk {
  oldStart: number
  oldCount: number
  newCount: number
  rows: DiffRow[]
}

/**
 * The new text of a file: its old text with the hunks applied. Null if the diff doesn't match
 * the old text (then the old text isn't the one the diff was made from).
 */
export function applyHunks(old: string[], hunks: ParsedHunk[]): string[] | null {
  const out: string[] = []
  let next = 1 // next old line to copy
  for (const h of hunks) {
    // A hunk with no old lines is inserted after line oldStart.
    const first = h.oldCount === 0 ? h.oldStart + 1 : h.oldStart
    if (first < next || first - 1 > old.length) return null
    while (next < first) out.push(old[next++ - 1])
    for (const r of h.rows) {
      if (r.kind === 'add') out.push(r.text)
      else if (r.kind === 'ctx' || r.kind === 'del') {
        if (old[next - 1] !== r.text) return null
        if (r.kind === 'ctx') out.push(r.text)
        next++
      }
    }
  }
  while (next <= old.length) out.push(old[next++ - 1])
  return out
}

/** Old line number of the last line a hunk covers (oldStart itself when it covers none). */
const hunkOldEnd = (h: { oldStart: number; oldCount: number }) => (h.oldCount === 0 ? h.oldStart : h.oldStart + h.oldCount - 1)

export function buildDiffDoc(text: string, options: DiffDocOptions = {}): DiffDoc {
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
  doc.truncated = rows.some((r) => r.kind === 'meta' && r.text.startsWith('\\ Diff truncated'))

  // First pass: each file's hunks, to rebuild whole files from the old texts given.
  const parsed: ParsedHunk[][] = []
  for (const r of rows) {
    if (r.kind === 'file') parsed.push([])
    else if (r.kind === 'hunk' && parsed.length) {
      const h = parseHunkHeader(r.text)!
      parsed[parsed.length - 1].push({ oldStart: h.oldStart, oldCount: h.oldCount, newCount: h.newCount, rows: [] })
    } else if ((r.kind === 'ctx' || r.kind === 'add' || r.kind === 'del') && parsed.length) {
      parsed[parsed.length - 1].at(-1)?.rows.push(r)
    }
  }
  const full = parsed.map((hunks, i) => {
    const oldText = options.oldTexts?.get(i)
    // The last file of a truncated diff is incomplete.
    if (oldText === undefined || hunks.length === 0 || (doc.truncated && i === parsed.length - 1)) return null
    const old = textLines(oldText)
    const updated = applyHunks(old, hunks)
    return updated ? { old, new: updated } : null
  })

  const { inline, left, right } = doc
  let file = -1
  let hunk = -1
  /** Hunk position in the file, and the last old line the previous hunk covered. */
  let hunkInFile = -1
  let prevOldEnd = 0
  /** New line number minus old line number, outside hunks: grows with each hunk. */
  let delta = 0
  let pendingDel: DocLine[] = []
  let pendingAdd: DocLine[] = []
  const fileRows: DiffRow[] = []

  const zone = (target: EditorDoc, kind: ZoneKind, lines = 0) =>
    target.zones.push({ kind, after: target.lines.length, file, hunk, lines })

  /** Side by side: put a run of removed / added lines side by side, padding the shorter side. */
  const flush = () => {
    if (pendingDel.length === 0 && pendingAdd.length === 0) return
    const pairs = Math.min(pendingDel.length, pendingAdd.length)
    for (let k = 0; k < pairs; k++) {
      const w = wordDiff(pendingDel[k].text, pendingAdd[k].text)
      if (w) {
        pendingDel[k].words = w[0]
        pendingAdd[k].words = w[1]
      }
    }
    left.lines.push(...pendingDel)
    right.lines.push(...pendingAdd)
    const diff = pendingDel.length - pendingAdd.length
    if (diff > 0) zone(right, 'filler', diff)
    else if (diff < 0) zone(left, 'filler', -diff)
    pendingDel = []
    pendingAdd = []
  }

  /** Unchanged lines from the old text, old lines `from`..`to`, shown on both sides. */
  const showUnchanged = (from: number, to: number) => {
    const f = doc.files[file]
    for (let n = from; n <= to; n++) {
      const text = f.fullOld![n - 1]
      const line: DocLine = { text, kind: 'ctx', raw: -1, oldNo: n, newNo: n + delta, file, hunk: -1, side: 'new', sideIndex: -1 }
      inline.lines.push(line)
      left.lines.push({ ...line, side: 'old' })
      right.lines.push(line)
    }
  }

  const endFile = () => {
    flush()
    if (file === -1) return
    const f = doc.files[file]
    if (!f.fullOld || f.hunkCount === 0) return
    const from = prevOldEnd + 1
    const to = f.fullOld.length
    if (to < from) return
    if (options.expanded?.(file, f.hunkCount)) showUnchanged(from, to)
    else {
      f.hiddenBelow = to - from + 1
      f.hasHidden = true
      for (const t of [inline, left, right]) zone(t, 'more')
    }
  }

  const startFile = (row: DiffRow) => {
    endFile()
    file = doc.files.length
    fileRows.push(row)
    hunk = -1
    hunkInFile = -1
    prevOldEnd = 0
    delta = 0
    // The index line ("index <old>..<new> <mode>") isn't a row: read it from the raw text.
    let oldOid: string | undefined
    let newOid: string | undefined
    let binary = false
    for (let k = row.raw + 1; k < raw.length && !raw[k].startsWith('diff ') && !raw[k].startsWith('@@'); k++) {
      const m = /^index ([0-9a-f]+)\.\.([0-9a-f]+)/.exec(raw[k])
      if (m) {
        if (!/^0+$/.test(m[1])) oldOid = m[1]
        if (!/^0+$/.test(m[2])) newOid = m[2]
      }
      if (/^Binary files .* differ$|^GIT binary patch$/.test(raw[k])) binary = true
    }
    const fullFile = full[file]
    doc.files.push({
      path: row.path ?? row.text,
      title: row.path ?? row.text,
      meta: [],
      oldText: [],
      newText: [],
      added: 0,
      removed: 0,
      oldOid,
      newOid,
      binary,
      hunkCount: parsed[file]?.length ?? 0,
      fullOld: fullFile?.old,
      fullNew: fullFile?.new,
      hiddenBelow: 0,
      hasHidden: false
    })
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
      hunkInFile++
      const h = parsed[file][hunkInFile]
      hunk = doc.hunks.length
      const dh: DocHunk = { header: r.text, file, index: hunkInFile, changes: [], hiddenAbove: 0 }
      doc.hunks.push(dh)
      if (f.fullOld) {
        const from = prevOldEnd + 1
        const to = h.oldCount === 0 ? h.oldStart : h.oldStart - 1
        if (to >= from) {
          if (options.expanded?.(file, hunkInFile)) showUnchanged(from, to)
          else {
            dh.hiddenAbove = to - from + 1
            f.hasHidden = true
          }
        }
      }
      prevOldEnd = hunkOldEnd(h)
      for (const t of [inline, left, right]) zone(t, 'hunk')
      delta += h.newCount - h.oldCount
      continue
    }
    if (r.kind === 'meta') {
      if (r.text.startsWith('\\ Diff truncated')) continue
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
  endFile()

  // Titles need the meta lines (renames), which come after the file row.
  doc.files.forEach((f, i) => (f.title = fileTitle(fileRows[i], f.meta)))

  if (doc.truncated) for (const t of [inline, left, right]) t.zones.push({ kind: 'truncated', after: t.lines.length, file, hunk, lines: 0 })
  return doc
}

// ---- Changed words ----

const WORD = /\w+|\s+|[^\w\s]/g
const MAX_TOKENS = 400

/** Merge [start, end) ranges that touch. */
function merge(ranges: [number, number][]): [number, number][] {
  const out: [number, number][] = []
  for (const r of ranges) {
    const last = out[out.length - 1]
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1])
    else out.push([r[0], r[1]])
  }
  return out
}

/**
 * The parts of two lines that differ, by words: [ranges in a, ranges in b]. Null when the
 * lines have too little in common for that to help (then the whole lines are the change).
 */
export function wordDiff(a: string, b: string): [[number, number][], [number, number][]] | null {
  if (a === b) return null
  const ta = [...a.matchAll(WORD)]
  const tb = [...b.matchAll(WORD)]
  if (ta.length === 0 || tb.length === 0 || ta.length > MAX_TOKENS || tb.length > MAX_TOKENS) return null
  // Longest common subsequence of the tokens.
  const n = ta.length
  const m = tb.length
  const dp = new Uint16Array((n + 1) * (m + 1))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * (m + 1) + j] =
        ta[i][0] === tb[j][0] ? dp[(i + 1) * (m + 1) + j + 1] + 1 : Math.max(dp[(i + 1) * (m + 1) + j], dp[i * (m + 1) + j + 1])
    }
  }
  const ra: [number, number][] = []
  const rb: [number, number][] = []
  let same = 0
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (ta[i][0] === tb[j][0]) {
      if (ta[i][0].trim()) same += ta[i][0].length
      i++
      j++
    } else if (dp[(i + 1) * (m + 1) + j] >= dp[i * (m + 1) + j + 1]) {
      ra.push([ta[i].index!, ta[i].index! + ta[i][0].length])
      i++
    } else {
      rb.push([tb[j].index!, tb[j].index! + tb[j][0].length])
      j++
    }
  }
  for (; i < n; i++) ra.push([ta[i].index!, ta[i].index! + ta[i][0].length])
  for (; j < m; j++) rb.push([tb[j].index!, tb[j].index! + tb[j][0].length])
  // Mostly different lines: marking nearly everything says less than marking nothing.
  const visible = (s: string) => s.replace(/\s/g, '').length
  if (same < 0.3 * Math.max(visible(a), visible(b))) return null
  return [merge(ra), merge(rb)]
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
