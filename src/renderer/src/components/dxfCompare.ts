// What changed between two versions of a DXF drawing, entity by entity, for the drawing diff
// (DxfDiff). Runs in a worker (dxfCompareWorker.ts); nothing here touches the page.
//
// An entity's geometry is everything the file says about it except who owns it, its handle and how
// it looks (layer, color, line type, line weight, visibility). Entities with the same type and
// geometry are the same entity, even when the program that saved the file numbered them anew; if
// only how they look differs, they are "restyled". What is left is paired by handle, if both
// versions have it, as a "changed" entity (moved, resized, edited text). The rest was added or
// removed. A block reference counts as changed when the block it shows was edited.

export type ChangeKind = 'added' | 'removed' | 'changed' | 'restyled'

export interface Box {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

export interface EntityChange {
  id: number
  kind: ChangeKind
  /** The DXF entity type, e.g. LINE. */
  type: string
  layer: string
  handle: string | null
  /** Text shown with it: what a text says, which block a reference shows. */
  label: string
  /** What changed, for changed and restyled entities. */
  details: string[]
  /** Where it is in the version after (added, changed, restyled) or before (removed). */
  box: Box | null
  /** Where a changed entity was before. */
  beforeBox: Box | null
}

export interface LayerChange {
  name: string
  kind: 'added' | 'removed' | 'restyled'
  details: string[]
}

export interface DxfComparison {
  changes: EntityChange[]
  layers: LayerChange[]
  unchanged: number
}

export type CompareResult = { ok: true; result: DxfComparison } | { ok: false; message: string }

interface Pair {
  c: number
  v: string
}

/** One entity, with its vertices or attributes when it has them (old polylines, block references). */
interface Raw {
  type: string
  pairs: Pair[]
  children: Raw[]
}

interface Entity {
  type: string
  handle: string | null
  layer: string
  look: Look
  geometry: string
  label: string
  box: Box | null
  raw: Raw
}

interface Look {
  color: string
  linetype: string
  lineweight: string
  truecolor: string
  ltscale: string
  hidden: boolean
}

interface Block {
  base: [number, number]
  entities: Raw[]
}

interface Drawing {
  entities: Raw[]
  blocks: Map<string, Block>
  layers: Map<string, Pair[]>
}

function readPairs(text: string): Pair[] {
  const lines = text.split(/\r\n|\r|\n/)
  const out: Pair[] = []
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const c = Number.parseInt(lines[i].trim(), 10)
    if (Number.isNaN(c)) throw new Error(`line ${i + 1} should be a group code`)
    out.push({ c, v: lines[i + 1].trim() })
  }
  return out
}

/** Splits pairs at code 0 into entities, putting vertices and attributes in their owner. */
function entities(pairs: Pair[], from: number, end: (p: Pair) => boolean): { list: Raw[]; next: number } {
  const list: Raw[] = []
  let open: Raw | null = null
  let i = from
  for (; i < pairs.length; i++) {
    const p = pairs[i]
    if (p.c !== 0) {
      const target = open?.children.at(-1) ?? list.at(-1)
      target?.pairs.push(p)
      continue
    }
    if (end(p)) break
    const raw: Raw = { type: p.v.toUpperCase(), pairs: [], children: [] }
    if (open && (raw.type === 'VERTEX' || raw.type === 'ATTRIB' || raw.type === 'SEQEND')) {
      if (raw.type === 'SEQEND') open = null
      else open.children.push(raw)
      continue
    }
    open = null
    list.push(raw)
    // Its vertices or attributes follow, up to a SEQEND.
    if (raw.type === 'POLYLINE') open = raw
    if (raw.type === 'INSERT') {
      const follows = pairs.slice(i + 1, i + 40)
      const stop = follows.findIndex((q) => q.c === 0)
      if ((stop < 0 ? follows : follows.slice(0, stop)).some((q) => q.c === 66 && q.v === '1')) open = raw
    }
  }
  return { list, next: i }
}

function read(text: string): Drawing {
  if (text.startsWith('AutoCAD Binary DXF')) throw new Error('binary DXF files can’t be compared, only text ones')
  const pairs = readPairs(text)
  const drawing: Drawing = { entities: [], blocks: new Map(), layers: new Map() }
  let section = ''
  for (let i = 0; i < pairs.length; i++) {
    const p = pairs[i]
    if (p.c !== 0) continue
    if (p.v === 'SECTION') {
      section = pairs[i + 1]?.c === 2 ? pairs[i + 1].v.toUpperCase() : ''
      continue
    }
    if (p.v === 'ENDSEC') {
      section = ''
      continue
    }
    if (section === 'ENTITIES') {
      const { list, next } = entities(pairs, i, (q) => q.v === 'ENDSEC')
      drawing.entities.push(...list)
      i = next - 1
    } else if (section === 'BLOCKS' && p.v === 'BLOCK') {
      let j = i + 1
      let name = ''
      let bx = 0
      let by = 0
      for (; j < pairs.length && pairs[j].c !== 0; j++) {
        if (pairs[j].c === 2) name = pairs[j].v
        if (pairs[j].c === 10) bx = Number(pairs[j].v) || 0
        if (pairs[j].c === 20) by = Number(pairs[j].v) || 0
      }
      const { list, next } = entities(pairs, j, (q) => q.v === 'ENDBLK')
      drawing.blocks.set(name.toUpperCase(), { base: [bx, by], entities: list })
      i = next
    } else if (section === 'TABLES' && p.v === 'LAYER') {
      let j = i + 1
      const own: Pair[] = []
      for (; j < pairs.length && pairs[j].c !== 0; j++) own.push(pairs[j])
      const name = own.find((q) => q.c === 2)?.v
      if (name !== undefined) drawing.layers.set(name.toUpperCase(), own)
      i = j - 1
    }
  }
  return drawing
}

const isFloat = (c: number) =>
  (c >= 10 && c <= 59) || (c >= 110 && c <= 149) || (c >= 210 && c <= 239) || (c >= 460 && c <= 469) || (c >= 1010 && c <= 1059)

/** A number as it is compared: rounding noise from saving the file again doesn't count. */
function num(v: string): string {
  const n = Number(v)
  if (!Number.isFinite(n)) return v
  if (Math.abs(n) < 1e-9) return '0'
  return String(Number(n.toPrecision(10)))
}

/** Codes that say who owns an entity, how it looks, or are extra data: not its geometry. */
const NOT_GEOMETRY = new Set([5, 105, 330, 360, 100, 102, 8, 62, 6, 370, 420, 430, 440, 48, 60, 284, 347, 348, 390])

/** A short, stable hash, for the contents of a block. */
function hash(text: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

/** Reads one drawing's entities and how they look, with block contents folded into references. */
class Reader {
  private blockSig = new Map<string, string>()
  private blockBox = new Map<string, Box | null>()

  constructor(private drawing: Drawing) {}

  geometry(raw: Raw, depth = 0): string {
    const parts: string[] = [raw.type]
    const blockRef = raw.type === 'INSERT' || raw.type === 'DIMENSION'
    for (const p of raw.pairs) {
      if (NOT_GEOMETRY.has(p.c) || p.c >= 1000) continue
      if (blockRef && p.c === 2) {
        // Anonymous blocks (*D12, *U3) are renumbered on every save: compare what they show.
        const name = p.v.toUpperCase()
        parts.push(name.startsWith('*') ? `2=*${this.block(name, depth)}` : `2=${name}#${this.block(name, depth)}`)
        continue
      }
      parts.push(`${p.c}=${isFloat(p.c) ? num(p.v) : p.v}`)
    }
    for (const child of raw.children) parts.push(`{${this.geometry(child, depth)}}`)
    return parts.join('\u0001')
  }

  /** The contents of a block, hashed, nested blocks included. */
  private block(name: string, depth: number): string {
    const known = this.blockSig.get(name)
    if (known !== undefined) return known
    const block = this.drawing.blocks.get(name)
    if (!block || depth > 20) return '?'
    this.blockSig.set(name, '…') // a block that shows itself
    const items = block.entities.map((e) => `${this.geometry(e, depth + 1)}\u0002${lookKey(lookOf(e))}\u0002${layerOf(e)}`).sort()
    const sig = hash(`${num(String(block.base[0]))},${num(String(block.base[1]))}\u0003${items.join('\u0003')}`)
    this.blockSig.set(name, sig)
    return sig
  }

  box(raw: Raw, depth = 0): Box | null {
    const get = (c: number) => raw.pairs.find((p) => p.c === c)?.v
    const n = (c: number, fallback = 0) => {
      const v = Number(get(c))
      return Number.isFinite(v) ? v : fallback
    }
    // 2D entities with the extrusion straight down are mirrored in x.
    const flip = OCS.has(raw.type) && n(230, 1) < 0 ? -1 : 1
    const b = new BoxBuilder()
    const x = n(10)
    const y = n(20)
    switch (raw.type) {
      case 'CIRCLE':
      case 'ARC': {
        const r = Math.abs(n(40))
        b.add(flip * x - r, y - r)
        b.add(flip * x + r, y + r)
        return b.box()
      }
      case 'ELLIPSE': {
        const r = Math.hypot(n(11), n(21))
        b.add(x - r, y - r)
        b.add(x + r, y + r)
        return b.box()
      }
      case 'TEXT':
      case 'ATTRIB':
      case 'ATTDEF': {
        const h = Math.abs(n(40, 1))
        const w = (get(1)?.length ?? 1) * h * 0.6
        b.add(flip * x, y)
        b.add(flip * x + w, y + h)
        return b.box()
      }
      case 'MTEXT': {
        const h = Math.abs(n(40, 1))
        const w = Math.abs(n(41)) || h * Math.min(40, (get(1)?.length ?? 1) * 0.6)
        b.add(x, y)
        b.add(x + w, y - h * 2)
        return b.box()
      }
      case 'INSERT': {
        const name = (get(2) ?? '').toUpperCase()
        const inner = this.blockBounds(name, depth)
        if (!inner) {
          b.add(flip * x, y)
          return b.box()
        }
        const block = this.drawing.blocks.get(name)!
        const sx = n(41, 1)
        const sy = n(42, 1)
        const a = (n(50) * Math.PI) / 180
        const cols = Math.max(1, n(70, 1))
        const rows = Math.max(1, n(71, 1))
        for (const [cx, cy] of [
          [inner.minX, inner.minY],
          [inner.maxX, inner.minY],
          [inner.minX, inner.maxY],
          [inner.maxX, inner.maxY]
        ]) {
          for (const [dx, dy] of [
            [0, 0],
            [(cols - 1) * n(44), (rows - 1) * n(45)]
          ]) {
            const px = (cx - block.base[0]) * sx + dx
            const py = (cy - block.base[1]) * sy + dy
            b.add(flip * (x + px * Math.cos(a) - py * Math.sin(a)), y + px * Math.sin(a) + py * Math.cos(a))
          }
        }
        return b.box()
      }
    }
    // Everything else: its points. These codes are directions or sizes, not places.
    const relative = raw.type === 'XLINE' || raw.type === 'RAY' ? new Set([11]) : new Set<number>()
    const points = (pairs: Pair[]) => {
      let px: number | null = null
      let code = 0
      for (const p of pairs) {
        if (p.c >= 10 && p.c <= 18 && !relative.has(p.c)) {
          px = Number(p.v)
          code = p.c
        } else if (p.c === code + 10 && px !== null) {
          const py = Number(p.v)
          if (Number.isFinite(px) && Number.isFinite(py)) b.add(flip * px, py)
          px = null
        }
      }
    }
    points(raw.pairs)
    for (const child of raw.children) points(child.pairs)
    return b.box()
  }

  private blockBounds(name: string, depth: number): Box | null {
    if (this.blockBox.has(name)) return this.blockBox.get(name)!
    const block = this.drawing.blocks.get(name)
    if (!block || depth > 20) return null
    this.blockBox.set(name, null) // a block that shows itself
    const b = new BoxBuilder()
    for (const e of block.entities) {
      const box = this.box(e, depth + 1)
      if (box) {
        b.add(box.minX, box.minY)
        b.add(box.maxX, box.maxY)
      }
    }
    const box = b.box()
    this.blockBox.set(name, box)
    return box
  }

  entity(raw: Raw): Entity {
    const handle = raw.pairs.find((p) => p.c === 5 || p.c === 105)?.v.toUpperCase() ?? null
    const text = raw.pairs.find((p) => p.c === 1)?.v
    const block = raw.type === 'INSERT' ? raw.pairs.find((p) => p.c === 2)?.v : undefined
    return {
      type: raw.type,
      handle,
      layer: layerOf(raw),
      look: lookOf(raw),
      geometry: this.geometry(raw),
      label: block ? `block ${block}` : text ? plainText(text) : '',
      box: this.box(raw),
      raw
    }
  }
}

/** Entity types whose points are in their own plane (OCS), which an extrusion can mirror. */
const OCS = new Set(['CIRCLE', 'ARC', 'LWPOLYLINE', 'POLYLINE', 'TEXT', 'ATTRIB', 'ATTDEF', 'INSERT', 'HATCH', 'SOLID', 'TRACE'])

class BoxBuilder {
  minX = Infinity
  minY = Infinity
  maxX = -Infinity
  maxY = -Infinity
  add(x: number, y: number) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    this.minX = Math.min(this.minX, x)
    this.minY = Math.min(this.minY, y)
    this.maxX = Math.max(this.maxX, x)
    this.maxY = Math.max(this.maxY, y)
  }
  box(): Box | null {
    return this.minX <= this.maxX ? { minX: this.minX, minY: this.minY, maxX: this.maxX, maxY: this.maxY } : null
  }
}

const layerOf = (raw: Raw) => raw.pairs.find((p) => p.c === 8)?.v ?? '0'

function lookOf(raw: Raw): Look {
  const get = (c: number) => raw.pairs.find((p) => p.c === c)?.v
  return {
    color: get(62) ?? '256',
    linetype: (get(6) ?? 'BYLAYER').toUpperCase(),
    lineweight: get(370) ?? '-1',
    truecolor: get(420) ?? '',
    ltscale: num(get(48) ?? '1'),
    hidden: get(60) === '1'
  }
}

const lookKey = (l: Look) => `${l.color}|${l.linetype}|${l.lineweight}|${l.truecolor}|${l.ltscale}|${l.hidden}`

/** MTEXT keeps its formatting inline: show the words. */
function plainText(text: string): string {
  const plain = text
    .replace(/\\P/g, ' ')
    .replace(/\\[A-Za-z][^;\\{}]*;/g, '')
    .replace(/\\[LlOoKk]/g, '')
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return plain.length > 60 ? `${plain.slice(0, 59)}…` : plain
}

const COLOR_NAMES: Record<string, string> = {
  '0': 'by block',
  '1': 'red',
  '2': 'yellow',
  '3': 'green',
  '4': 'cyan',
  '5': 'blue',
  '6': 'magenta',
  '7': 'white/black',
  '256': 'by layer'
}

function colorName(color: string, truecolor = ''): string {
  if (truecolor) {
    const v = Number(truecolor)
    if (Number.isFinite(v)) return `#${(v & 0xffffff).toString(16).padStart(6, '0')}`
  }
  const c = String(Math.abs(Number(color)))
  return COLOR_NAMES[c] ?? `color ${c}`
}

function lineweightName(v: string): string {
  const n = Number(v)
  if (n === -1) return 'by layer'
  if (n === -2) return 'by block'
  if (n === -3) return 'default'
  return Number.isFinite(n) ? `${n / 100} mm` : v
}

function lookChanges(a: Look, b: Look): string[] {
  const out: string[] = []
  const ca = colorName(a.color, a.truecolor)
  const cb = colorName(b.color, b.truecolor)
  if (ca !== cb) out.push(`color ${ca} → ${cb}`)
  if (a.linetype !== b.linetype) out.push(`line type ${a.linetype.toLowerCase()} → ${b.linetype.toLowerCase()}`)
  if (a.lineweight !== b.lineweight) out.push(`line weight ${lineweightName(a.lineweight)} → ${lineweightName(b.lineweight)}`)
  if (a.ltscale !== b.ltscale) out.push(`line type scale ${a.ltscale} → ${b.ltscale}`)
  if (a.hidden !== b.hidden) out.push(b.hidden ? 'hidden' : 'shown')
  return out
}

function compareLayers(before: Drawing, after: Drawing): LayerChange[] {
  const out: LayerChange[] = []
  const info = (pairs: Pair[]) => {
    const get = (c: number) => pairs.find((p) => p.c === c)?.v
    const color = Number(get(62) ?? '7')
    const flags = Number(get(70) ?? '0')
    return {
      name: get(2) ?? '',
      look: { color: String(Math.abs(color)), linetype: (get(6) ?? 'CONTINUOUS').toUpperCase(), lineweight: get(370) ?? '-3', truecolor: get(420) ?? '', ltscale: '1', hidden: false },
      off: color < 0,
      frozen: (flags & 1) !== 0,
      locked: (flags & 4) !== 0
    }
  }
  for (const [key, pairs] of before.layers) {
    const a = info(pairs)
    const other = after.layers.get(key)
    if (!other) {
      out.push({ name: a.name, kind: 'removed', details: [] })
      continue
    }
    const b = info(other)
    const details = lookChanges(a.look, b.look)
    if (a.off !== b.off) details.push(b.off ? 'turned off' : 'turned on')
    if (a.frozen !== b.frozen) details.push(b.frozen ? 'frozen' : 'thawed')
    if (a.locked !== b.locked) details.push(b.locked ? 'locked' : 'unlocked')
    if (details.length) out.push({ name: b.name, kind: 'restyled', details })
  }
  for (const [key, pairs] of after.layers) if (!before.layers.has(key)) out.push({ name: info(pairs).name, kind: 'added', details: [] })
  return out
}

export function compareDxf(beforeText: string, afterText: string): DxfComparison {
  let before: Drawing
  let after: Drawing
  try {
    before = read(beforeText)
  } catch (e) {
    throw new Error(`The version before can’t be read: ${(e as Error).message}`)
  }
  try {
    after = read(afterText)
  } catch (e) {
    throw new Error(`The version after can’t be read: ${(e as Error).message}`)
  }
  const ra = new Reader(before)
  const rb = new Reader(after)
  const olds = before.entities.map((e) => ra.entity(e))
  const news = after.entities.map((e) => rb.entity(e))

  const changes: EntityChange[] = []
  let id = 0
  const push = (kind: ChangeKind, e: Entity, details: string[] = [], beforeBox: Box | null = null) =>
    changes.push({ id: id++, kind, type: e.type, layer: e.layer, handle: e.handle, label: e.label, details, box: e.box, beforeBox })

  // Same type and geometry: the same entity. Prefer the one with the same handle.
  const byGeometry = new Map<string, Entity[]>()
  for (const e of olds) {
    const list = byGeometry.get(e.geometry)
    if (list) list.push(e)
    else byGeometry.set(e.geometry, [e])
  }
  const matched = new Set<Entity>()
  const leftNew: Entity[] = []
  let unchanged = 0
  for (const e of news) {
    const list = byGeometry.get(e.geometry)
    if (!list?.length) {
      leftNew.push(e)
      continue
    }
    let at = e.handle ? list.findIndex((o) => o.handle === e.handle) : -1
    if (at < 0) at = list.findIndex((o) => o.layer === e.layer && lookKey(o.look) === lookKey(e.look))
    if (at < 0) at = 0
    const old = list.splice(at, 1)[0]
    matched.add(old)
    const details = lookChanges(old.look, e.look)
    if (old.layer !== e.layer) details.unshift(`layer ${old.layer} → ${e.layer}`)
    if (details.length) push('restyled', e, details)
    else unchanged++
  }

  // What's left: the same handle in both is one entity that changed.
  const leftOld = olds.filter((e) => !matched.has(e))
  const oldByHandle = new Map<string, Entity>()
  for (const e of leftOld) if (e.handle) oldByHandle.set(e.handle, e)
  const paired = new Set<Entity>()
  const added: Entity[] = []
  for (const e of leftNew) {
    const old = e.handle ? oldByHandle.get(e.handle) : undefined
    if (!old || old.type !== e.type || paired.has(old)) {
      added.push(e)
      continue
    }
    paired.add(old)
    const shape = describeShapeChange(old, e)
    const text = old.label !== e.label && e.type !== 'INSERT' && old.label && e.label ? `text “${old.label}” → “${e.label}”` : null
    const details = text && (shape === 'text edited' || shape === 'edited') ? [text] : text ? [shape, text] : [shape]
    if (old.layer !== e.layer) details.push(`layer ${old.layer} → ${e.layer}`)
    details.push(...lookChanges(old.look, e.look))
    push('changed', e, details, old.box)
  }
  for (const e of leftOld) if (!paired.has(e)) push('removed', e)
  for (const e of added) push('added', e)

  return { changes, layers: compareLayers(before, after), unchanged }
}

function describeShapeChange(a: Entity, b: Entity): string {
  if (a.type === 'INSERT') {
    const name = (raw: Raw) => raw.pairs.find((p) => p.c === 2)?.v ?? ''
    if (name(a.raw).toUpperCase() !== name(b.raw).toUpperCase()) return `shows block ${name(b.raw)} instead of ${name(a.raw)}`
    const place = (raw: Raw) => raw.pairs.filter((p) => p.c !== 2 && !NOT_GEOMETRY.has(p.c) && p.c < 1000).map((p) => `${p.c}=${isFloat(p.c) ? num(p.v) : p.v}`).join()
    if (place(a.raw) === place(b.raw)) return 'block contents changed'
  }
  if (a.box && b.box) {
    const wa = a.box.maxX - a.box.minX
    const ha = a.box.maxY - a.box.minY
    const wb = b.box.maxX - b.box.minX
    const hb = b.box.maxY - b.box.minY
    const tol = Math.max(wa, ha, wb, hb, 1e-9) * 1e-6
    const sameSize = Math.abs(wa - wb) <= tol && Math.abs(ha - hb) <= tol
    const samePlace = Math.abs(a.box.minX - b.box.minX) <= tol && Math.abs(a.box.minY - b.box.minY) <= tol
    if (sameSize && !samePlace) return 'moved'
    if (!sameSize) return 'reshaped'
  }
  return a.label !== b.label ? 'text edited' : 'edited'
}
