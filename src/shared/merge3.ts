// Three-way merge of line arrays (diff3), used by the merge editor.
//
// 1. Diff base→ours and base→theirs (Myers) to find which base lines survive on each side.
// 2. Base lines kept by *both* sides are stable anchors. Between anchors, each side either
//    left the base untouched, or changed it. One side changed → take it; both made the
//    same change → take it; both changed differently → conflict.
// 3. A conflict is split where it can be: where a side replaced some lines with as many lines,
//    those are paired line by line, so a block in which each side changed other lines (one
//    changed line 1 and 2, the other line 1 and 3) keeps only line 1 as a conflict, and takes
//    line 2 from one side and line 3 from the other. Git leaves the whole block as one conflict.

export type MergeChunk =
  /** `split`: lines taken from one side out of what would have been a bigger conflict. */
  | { kind: 'ok'; lines: string[]; split?: 'ours' | 'theirs' }
  | {
      kind: 'conflict'
      ours: string[]
      base: string[]
      theirs: string[]
      /** Index of the conflict's first line in `ours` / `theirs` (where it would be, if it has none). */
      oursStart: number
      theirsStart: number
    }

/** Above this many edits the diff gives up on finding matches (the region becomes one conflict). */
const MAX_EDIT_DISTANCE = 4000

/** Pairs [i, j] with a[i] === b[j], forming a longest common subsequence (Myers' O(ND) algorithm). */
export function diffMatches(a: readonly string[], b: readonly string[]): [number, number][] {
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }

  const pairs: [number, number][] = []
  for (let i = 0; i < start; i++) pairs.push([i, i])
  for (const [i, j] of myers(a.slice(start, endA), b.slice(start, endB))) pairs.push([i + start, j + start])
  for (let k = 0; endA + k < a.length; k++) pairs.push([endA + k, endB + k])
  return pairs
}

function myers(a: readonly string[], b: readonly string[]): [number, number][] {
  const n = a.length
  const m = b.length
  if (n === 0 || m === 0) return []
  const max = Math.min(n + m, MAX_EDIT_DISTANCE)
  const offset = max + 1
  const v = new Int32Array(2 * max + 3)
  // trace[d] holds v for diagonals k in [-d, d] as they were before step d (index k + d).
  const trace: Int32Array[] = []
  let found = false

  outer: for (let d = 0; d <= max; d++) {
    trace.push(v.slice(offset - d, offset + d + 1))
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1
      let y = x - k
      while (x < n && y < m && a[x] === b[y]) {
        x++
        y++
      }
      v[offset + k] = x
      if (x >= n && y >= m) {
        found = true
        break outer
      }
    }
  }
  if (!found) return [] // too different: no matches, the caller treats the region as changed

  const pairs: [number, number][] = []
  let x = n
  let y = m
  for (let d = trace.length - 1; d >= 0; d--) {
    if (d === 0) {
      while (x > 0 && y > 0) pairs.push([--x, --y])
      break
    }
    const prev = trace[d]
    const at = (k: number) => prev[k + d]
    const k = x - y
    const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1
    const prevX = at(prevK)
    const prevY = prevX - prevK
    while (x > prevX && y > prevY) pairs.push([--x, --y])
    x = prevX
    y = prevY
  }
  return pairs.reverse()
}

const equal = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((l, i) => l === b[i])

/**
 * Merge `ours` and `theirs`, which both derive from `base`.
 * With no common ancestor (both sides added the file), pass base = null: lines common to both
 * sides are kept and every difference becomes a conflict.
 */
export function merge3(ours: readonly string[], base: readonly string[] | null, theirs: readonly string[]): MergeChunk[] {
  const twoWay = base === null
  const o = base ?? diffMatches(ours, theirs).map(([i]) => ours[i])
  const inOurs = new Map(diffMatches(o, ours))
  const inTheirs = new Map(diffMatches(o, theirs))
  const chunks: MergeChunk[] = []

  const pushOk = (lines: readonly string[]) => {
    if (lines.length === 0) return
    const last = chunks[chunks.length - 1]
    if (last?.kind === 'ok' && !last.split) last.lines.push(...lines)
    else chunks.push({ kind: 'ok', lines: [...lines] })
  }

  let i = 0
  let a = 0
  let b = 0
  while (i < o.length || a < ours.length || b < theirs.length) {
    if (i < o.length && inOurs.get(i) === a && inTheirs.get(i) === b) {
      pushOk([o[i]])
      i++
      a++
      b++
      continue
    }
    // Next base line that both sides kept; everything before it is one unstable region.
    let j = i
    while (j < o.length && !(inOurs.has(j) && inTheirs.has(j))) j++
    const ja = j < o.length ? inOurs.get(j)! : ours.length
    const jb = j < o.length ? inTheirs.get(j)! : theirs.length
    const baseRegion = o.slice(i, j)
    const oursRegion = ours.slice(a, ja)
    const theirsRegion = theirs.slice(b, jb)

    if (equal(oursRegion, theirsRegion)) pushOk(oursRegion)
    // Without a real ancestor, "only one side has these lines" can't be told apart from
    // "the other side removed them", so every difference is a conflict.
    else if (twoWay) chunks.push({ kind: 'conflict', ours: oursRegion, base: baseRegion, theirs: theirsRegion, oursStart: a, theirsStart: b })
    else if (equal(oursRegion, baseRegion)) pushOk(theirsRegion)
    else if (equal(theirsRegion, baseRegion)) pushOk(oursRegion)
    else for (const c of splitConflict(baseRegion, oursRegion, theirsRegion, a, b)) c.kind === 'ok' && !c.split ? pushOk(c.lines) : chunks.push(c)

    i = j
    a = ja
    b = jb
  }
  return chunks
}

/**
 * Where a side's lines can be cut so that what comes before the cut came from the base before
 * it: base position → side position. Between lines both have, and inside a run of lines replaced
 * by as many lines (paired line by line); not inside a run replaced by more or fewer lines.
 */
function cutPoints(base: readonly string[], side: readonly string[]): Map<number, number> {
  const cuts = new Map<number, number>([[0, 0]])
  let pb = -1
  let ps = -1
  for (const [bi, si] of [...diffMatches(base, side), [base.length, side.length] as [number, number]]) {
    const k = bi - pb - 1
    const m = si - ps - 1
    if (k === m) for (let t = 0; t <= k; t++) cuts.set(pb + 1 + t, ps + 1 + t)
    else if (!cuts.has(pb + 1)) cuts.set(pb + 1, ps + 1)
    // An insertion (k = 0) belongs with what follows it, so only its start is a cut.
    if (k !== m && k > 0) cuts.set(bi, si)
    cuts.set(bi + 1, si + 1)
    pb = bi
    ps = si
  }
  cuts.set(base.length, side.length)
  return cuts
}

/** One conflict, cut into smaller ones and the lines only one side changed. */
function splitConflict(base: string[], ours: string[], theirs: string[], oursStart: number, theirsStart: number): MergeChunk[] {
  const whole: MergeChunk[] = [{ kind: 'conflict', ours, base, theirs, oursStart, theirsStart }]
  if (base.length < 2) return whole
  const co = cutPoints(base, ours)
  const ct = cutPoints(base, theirs)
  const cuts = [...co.keys()].filter((p) => ct.has(p) && p >= 0 && p <= base.length).sort((x, y) => x - y)
  if (cuts.length <= 2) return whole
  const out: MergeChunk[] = []
  for (let n = 0; n + 1 < cuts.length; n++) {
    const p = cuts[n]
    const q = cuts[n + 1]
    const b = base.slice(p, q)
    const o = ours.slice(co.get(p)!, co.get(q)!)
    const t = theirs.slice(ct.get(p)!, ct.get(q)!)
    const last = out[out.length - 1]
    if (equal(o, t) || equal(t, b) || equal(o, b)) {
      const lines = equal(t, b) ? o : t
      const split = equal(o, t) ? undefined : equal(t, b) ? 'ours' : 'theirs'
      if (lines.length === 0) continue
      if (last?.kind === 'ok' && last.split === split) last.lines.push(...lines)
      else out.push(split ? { kind: 'ok', lines: [...lines], split } : { kind: 'ok', lines: [...lines] })
    } else if (last?.kind === 'conflict' && last.oursStart + last.ours.length === oursStart + co.get(p)! && last.theirsStart + last.theirs.length === theirsStart + ct.get(p)!) {
      // Next to the conflict before it: one conflict.
      last.ours.push(...o)
      last.base.push(...b)
      last.theirs.push(...t)
    } else out.push({ kind: 'conflict', ours: [...o], base: [...b], theirs: [...t], oursStart: oursStart + co.get(p)!, theirsStart: theirsStart + ct.get(p)! })
  }
  // Nothing taken from either side alone: as it was.
  return out.some((c) => c.kind === 'ok' && c.split) ? out : whole
}

/** Split file text into lines, remembering the line ending and whether it ends with one. */
export function splitText(text: string): { lines: string[]; eol: '\n' | '\r\n'; finalNewline: boolean } {
  const crlf = (text.match(/\r\n/g) ?? []).length
  const lf = (text.match(/\n/g) ?? []).length
  const eol = crlf > 0 && crlf >= lf - crlf ? '\r\n' : '\n'
  const finalNewline = text.endsWith('\n')
  const body = finalNewline ? text.replace(/\r?\n$/, '') : text
  return { lines: body === '' && !finalNewline ? [] : body.split(/\r?\n/), eol, finalNewline }
}

export function joinLines(lines: readonly string[], eol: string, finalNewline: boolean): string {
  if (lines.length === 0) return ''
  return lines.join(eol) + (finalNewline ? eol : '')
}
