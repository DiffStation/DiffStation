// 3D CAD models (STEP, IGES, BREP) for the 3D viewer (CadDiff): which files, what the reader
// (cadWorker) gives, and how two versions' parts are matched.
export type CadFormat = 'step' | 'iges' | 'brep'

export function cadFormat(path: string): CadFormat | null {
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase()
  return ext === 'stp' || ext === 'step' ? 'step' : ext === 'igs' || ext === 'iges' ? 'iges' : ext === 'brep' || ext === 'brp' ? 'brep' : null
}
export const isCad = (path: string) => cadFormat(path) !== null

export type Vec3 = [number, number, number]

/** One part occurrence, placed in the assembly (mm). */
export interface CadPart {
  name: string
  /** The assemblies above it and its name, e.g. "as1 / rod-assembly / nut". */
  path: string
  /** Its colour in the file (0–1), if it has one. */
  color: Vec3 | null
  position: Float32Array
  normal: Float32Array | null
  index: Uint32Array
  /** Its sharp edges as line segments, unless the model is too big for them. */
  edges: Float32Array | null
  min: Vec3
  max: Vec3
  /** Same exactly when the shape is the same, wherever it is. */
  exact: string
  /** Same when the shape is the same, even turned. */
  shape: string
}

/** Edges are drawn when the model is small enough for them not to slow it down (triangles). */
export const EDGE_LIMIT = 400_000

/**
 * What the reader (cadWorker) is asked: to read a model (or a piece of one: then an empty piece is
 * no error), or to split a big STEP assembly into pieces read at the same time (stepSplit.ts).
 */
export type CadRequest =
  | { id: number; kind: 'read'; format: CadFormat; bytes: ArrayBuffer; piece?: boolean }
  | { id: number; kind: 'split'; bytes: ArrayBuffer; count: number }
export type CadReply = { id: number; ok: true; parts: CadPart[] } | { id: number; ok: false; message: string }
/** The pieces, or null when the file is read whole. */
export type CadSplitReply = { id: number; pieces: ArrayBuffer[] | null }

// ---------------------------------------------------------------- comparing versions

export type PartChange = 'added' | 'removed' | 'changed' | 'moved' | 'same'

export interface PartRow {
  /** What to call it: its path, numbered when there are several. */
  ref: string
  change: PartChange
  before?: number
  after?: number
  detail: string
}

const centre = (p: CadPart): Vec3 => [(p.min[0] + p.max[0]) / 2, (p.min[1] + p.max[1]) / 2, (p.min[2] + p.max[2]) / 2]
const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
const mm = (v: number) => `${Math.round(v * 100) / 100} mm`

/**
 * Every part of both versions, matched by name: within the parts of one name, first those left exactly
 * as they were, then the same shape elsewhere (moved, or turned), then the nearest of what is left
 * (changed); the rest were added or removed. Identical parts that moved (the bolts of a bracket that
 * moved) are paired by the move most parts made, so each is said to have moved with the rest rather
 * than into its neighbour's place.
 */
export function compareParts(a: CadPart[], b: CadPart[]): PartRow[] {
  const groups = new Map<string, { before: number[]; after: number[] }>()
  const group = (path: string) => {
    let g = groups.get(path)
    if (!g) groups.set(path, (g = { before: [], after: [] }))
    return g
  }
  a.forEach((p, i) => group(p.path).before.push(i))
  b.forEach((p, i) => group(p.path).after.push(i))

  const ca = a.map(centre)
  const cb = b.map(centre)
  const far = (x: number, y: number) => dist(ca[x], cb[y])
  const shift = (x: number, y: number) => cb[y].map((v, k) => Math.round((v - ca[x][k]) * 100) / 100).join(',')
  const sameShape = (x: number, y: number) => a[x].exact === b[y].exact || a[x].shape === b[y].shape

  type Pending = { name: string; several: boolean; left: Set<number>; right: Set<number>; pairs: [number, number, PartChange][] }
  const pending: Pending[] = []
  const take = (g: Pending, pick: (x: number, y: number) => number[] | null, change: PartChange) => {
    // Best pairs first, so the instances of one part pair up with their own.
    const cands: [number[], number, number][] = []
    for (const x of g.left) for (const y of g.right) {
      const d = pick(x, y)
      if (d) cands.push([d, x, y])
    }
    cands.sort((p, q) => p[0][0] - q[0][0] || (p[0][1] ?? 0) - (q[0][1] ?? 0))
    for (const [, x, y] of cands) {
      if (!g.left.has(x) || !g.right.has(y)) continue
      g.left.delete(x)
      g.right.delete(y)
      g.pairs.push([x, y, change])
    }
  }

  // 1. Parts exactly as they were.
  for (const [path, grp] of groups) {
    const g: Pending = { name: path || 'Part', several: grp.before.length > 1 || grp.after.length > 1, left: new Set(grp.before), right: new Set(grp.after), pairs: [] }
    take(g, (x, y) => (a[x].exact === b[y].exact && far(x, y) < 0.001 ? [0] : null), 'same')
    pending.push(g)
  }
  // 2. The same shape elsewhere, paired by how often their move is made (by any part), then by distance.
  const moves = new Map<string, number>()
  for (const g of pending) for (const x of g.left) for (const y of g.right) if (sameShape(x, y)) moves.set(shift(x, y), (moves.get(shift(x, y)) ?? 0) + 1)
  for (const g of pending) take(g, (x, y) => (sameShape(x, y) ? [-(moves.get(shift(x, y)) ?? 0), far(x, y)] : null), 'moved')
  // 3. The nearest of what is left, changed.
  for (const g of pending) take(g, (x, y) => [far(x, y)], 'changed')

  const rows: PartRow[] = []
  for (const g of pending) {
    let k = 0
    const ref = () => (g.several ? `${g.name} (${++k})` : g.name)
    for (const [x, y, change] of g.pairs.sort((p, q) => p[1] - q[1])) {
      if (change === 'same') {
        rows.push({ ref: ref(), change, before: x, after: y, detail: '' })
        continue
      }
      const d = far(x, y)
      const turned = a[x].exact !== b[y].exact
      const detail =
        change === 'moved'
          ? [d >= 0.001 ? `moved ${mm(d)}` : '', turned ? 'turned' : ''].filter(Boolean).join(', ')
          : `shape changed${sizeChange(a[x], b[y])}`
      rows.push({ ref: ref(), change, before: x, after: y, detail })
    }
    for (const x of g.left) rows.push({ ref: ref(), change: 'removed', before: x, detail: size(a[x]) })
    for (const y of g.right) rows.push({ ref: ref(), change: 'added', after: y, detail: size(b[y]) })
  }
  const order: Record<PartChange, number> = { added: 0, removed: 1, changed: 2, moved: 3, same: 4 }
  return rows.sort((p, q) => order[p.change] - order[q.change] || p.ref.localeCompare(q.ref, undefined, { numeric: true }))
}

const dims = (p: CadPart) => p.max.map((v, k) => v - p.min[k])
const size = (p: CadPart) => dims(p).map((v) => Math.round(v * 10) / 10).join(' × ') + ' mm'
function sizeChange(x: CadPart, y: CadPart): string {
  const a = dims(x)
  const b = dims(y)
  return a.some((v, k) => Math.abs(v - b[k]) > 0.005) ? `: ${size(x)} → ${size(y)}` : ''
}
