// EasyEDA Pro projects (.epro, a zip): project.json names the schematics (with their sheets) and the
// boards; each sheet (.esch) and board (.epcb) is one JSON array per line. Parts on a sheet refer to
// symbols (.esym) and parts on a board to footprints (.efoo) elsewhere in the project. A loose
// symbol or footprint file is drawn on its own; a loose sheet or board without its project is drawn
// without the parts' symbols and footprints.
// Units: a sheet's are 10 mil, a board's mil; y points up in both.
import type { EdaDocument } from '../../shared/api'
import { boardOrder, Drawing, Mat, otherSide, type Style, type TextStyle } from './draw'
import type { ZipEntry } from './zip'

type Line = unknown[]
type Attrs = Record<string, string>

const SCH = Mat.scale(0.254, -0.254)
const PCB = Mat.scale(0.0254, -0.0254)
const SHEET = 'Sheet'

const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : d)
const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')
const isColour = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-f]{3,8}$/i.test(v)

/** A file's lines, each a JSON array (lines that aren't are skipped). */
export function proLines(text: string): Line[] {
  const out: Line[] = []
  for (const raw of text.split('\n')) {
    const t = raw.trim()
    if (!t.startsWith('[')) continue
    try {
      const v = JSON.parse(t) as unknown
      if (Array.isArray(v) && typeof v[0] === 'string') out.push(v)
    } catch {
      // A damaged line: the rest still draws.
    }
  }
  return out
}

/** The document type a Pro file says it is: SCH, PCB, SYMBOL, FOOTPRINT… */
export function proDocType(lines: Line[]): string {
  const d = lines.find((l) => l[0] === 'DOCTYPE')
  return d ? str(d[1]).toUpperCase() : ''
}

export interface Library {
  symbol(id: string): Line[] | null
  footprint(id: string): Line[] | null
  device(id: string): Attrs | null
  footprintTitle(id: string): string
}

const NO_LIBRARY: Library = { symbol: () => null, footprint: () => null, device: () => null, footprintTitle: () => '' }

interface Project {
  schematics?: Record<string, { name?: string; sheets?: { id?: number; name?: string; uuid?: string }[] }>
  pcbs?: Record<string, string>
  devices?: Record<string, { attributes?: Attrs }>
  footprints?: Record<string, { title?: string; display_title?: string }>
}

/** A project's parts library, reading its files (by their path in the project) with `read`. */
export function makeLibrary(project: Project, read: (name: string) => string | null): Library {
  const cache = new Map<string, Line[] | null>()
  const linesOf = (name: string) => {
    if (!cache.has(name)) {
      const t = read(name)
      cache.set(name, t === null ? null : proLines(t))
    }
    return cache.get(name)!
  }
  return {
    symbol: (id) => linesOf(`SYMBOL/${id}.esym`),
    footprint: (id) => linesOf(`FOOTPRINT/${id}.efoo`),
    device: (id) => project.devices?.[id]?.attributes ?? null,
    footprintTitle: (id) => project.footprints?.[id]?.display_title ?? project.footprints?.[id]?.title ?? ''
  }
}

/** The project files a sheet or board needs: a sheet's symbols, a board's footprints (by their path in the project). */
export function filesNeeded(lines: Line[], project: Project): string[] {
  const sheet = proDocType(lines) === 'SCH'
  const symbols = new Set<string>()
  const footprints = new Set<string>()
  for (const l of lines) {
    if (l[0] !== 'ATTR') continue
    // A sheet's attributes: [ATTR, id, parent, key, value…]; a board's: [ATTR, id, ?, parent, layer, x, y, key, value…].
    const pairs: [unknown, unknown][] = [
      [l[3], l[4]],
      [l[7], l[8]]
    ]
    for (const [k, v] of pairs) {
      const key = str(k)
      const value = str(v)
      if (!value) continue
      if (key === 'Symbol') symbols.add(value)
      else if (key === 'Footprint') footprints.add(value)
      else if (key === 'Device') {
        const attrs = project.devices?.[value]?.attributes
        if (attrs?.Symbol) symbols.add(attrs.Symbol)
        if (attrs?.Footprint) footprints.add(attrs.Footprint)
      }
    }
  }
  const safe = (id: string) => /^[\w-]+$/.test(id)
  return sheet ? [...symbols].filter(safe).map((id) => `SYMBOL/${id}.esym`) : [...footprints].filter(safe).map((id) => `FOOTPRINT/${id}.efoo`)
}

/** A sheet's or board's own name, as the project calls it. */
export function nameInProject(project: Project, path: string): string | null {
  const sheet = /SHEET\/([^/]+)\/(\d+)\.esch$/.exec(path)
  if (sheet) {
    const sch = project.schematics?.[sheet[1]]
    const s = sch?.sheets?.find((x) => num(x.id) === Number(sheet[2]))
    return s ? `${sch?.name ?? 'Schematic'} · ${s.name ?? sheet[2]}` : null
  }
  const pcb = /PCB\/([^/]+)\.epcb$/.exec(path)
  return pcb ? (project.pcbs?.[pcb[1]] ?? null) : null
}

// ---------------------------------------------------------------- a project

export function proProject(files: Map<string, ZipEntry>, notes: Set<string>): EdaDocument[] {
  const read = (name: string): string | null => {
    const e = files.get(name)
    return e ? e.read().toString('utf8') : null
  }
  const projectText = read('project.json')
  const project = (projectText ? JSON.parse(projectText) : {}) as Project
  const lib = makeLibrary(project, read)
  const cache = new Map<string, Line[] | null>()
  const linesOf = (name: string) => {
    if (!cache.has(name)) {
      const t = read(name)
      cache.set(name, t === null ? null : proLines(t))
    }
    return cache.get(name)!
  }

  const out: EdaDocument[] = []
  const done = new Set<string>()
  const schematics = Object.entries(project.schematics ?? {})
  for (const [schId, sch] of schematics) {
    const sheets = [...(sch.sheets ?? [])].sort((a, b) => num(a.id) - num(b.id))
    for (const sheet of sheets) {
      const file = `SHEET/${schId}/${num(sheet.id)}.esch`
      const lines = linesOf(file)
      if (!lines) continue
      done.add(file)
      const name = schematics.length > 1 || sheets.length === 1 ? `${sch.name ?? 'Schematic'} · ${sheet.name ?? num(sheet.id)}` : (sheet.name ?? `Sheet ${num(sheet.id)}`)
      const doc = proSheet(lines, `sch:${sheet.uuid || `${schId}/${num(sheet.id)}`}`, name, lib, notes)
      if (doc) out.push(doc)
    }
  }
  for (const [pcbId, name] of Object.entries(project.pcbs ?? {})) {
    const file = `PCB/${pcbId}.epcb`
    const lines = linesOf(file)
    if (!lines) continue
    done.add(file)
    const doc = proBoard(lines, `pcb:${pcbId}`, String(name || 'Board'), lib, notes)
    if (doc) out.push(doc)
  }
  // Sheets and boards project.json doesn't list.
  for (const name of [...files.keys()].sort()) {
    if (done.has(name)) continue
    const sheet = /^SHEET\/([^/]+)\/(\d+)\.esch$/.exec(name)
    const board = /^PCB\/([^/]+)\.epcb$/.exec(name)
    if (sheet) {
      const doc = proSheet(linesOf(name)!, `sch:${sheet[1]}/${sheet[2]}`, `Sheet ${sheet[2]}`, lib, notes)
      if (doc) out.push(doc)
    } else if (board) {
      const doc = proBoard(linesOf(name)!, `pcb:${board[1]}`, 'Board', lib, notes)
      if (doc) out.push(doc)
    }
  }
  return out
}

/**
 * One loose Pro file: a sheet, board, symbol or footprint. A sheet or board of an unpacked project
 * comes with `lib`, the project's parts read from the repository; without it, parts are marks.
 */
export function proFile(lines: Line[], name: string, notes: Set<string>, lib?: Library): EdaDocument[] {
  const type = proDocType(lines)
  let doc: EdaDocument | null = null
  if (type === 'SCH') {
    doc = proSheet(lines, 'sheet', name, lib ?? NO_LIBRARY, notes)
    if (!lib) notes.add('Parts are drawn without their symbols: those are in the project (.epro or its folder), not in this file.')
  } else if (type === 'PCB') {
    doc = proBoard(lines, 'board', name, lib ?? NO_LIBRARY, notes)
    if (!lib) notes.add('Parts are drawn without their footprints: those are in the project (.epro or its folder), not in this file.')
  } else if (type === 'SYMBOL') {
    const d = new Drawing()
    symbol(d, lines, SCH, null, true)
    doc = d.finish('symbol', name, 'sch', () => 0, null)
  } else if (type === 'FOOTPRINT') {
    const d = new Drawing()
    describeLayers(d, lines)
    footprintLines(d, lines, PCB, false)
    doc = finishBoard(d, 'footprint', name)
  } else throw new Error('This isn’t an EasyEDA Pro sheet, board, symbol or footprint.')
  return doc ? [doc] : []
}

// ---------------------------------------------------------------- styles

/** Line and font styles a file defines, by id. */
function stylesOf(lines: Line[]) {
  const line = new Map<string, Line>()
  const font = new Map<string, Line>()
  for (const l of lines) {
    if (l[0] === 'LINESTYLE') line.set(str(l[1]), l)
    else if (l[0] === 'FONTSTYLE') font.set(str(l[1]), l)
  }
  return {
    line(id: unknown, colour = '#880000'): Style {
      const s = line.get(str(id))
      const fill = s && isColour(s[4]) ? s[4] : undefined
      return { colour: s && isColour(s[2]) ? s[2] : colour, w: s && typeof s[5] === 'number' ? s[5] : 1, dash: !!s && num(s[3]) > 0, fill: !!fill, fillColour: fill }
    },
    font(id: unknown, colour = '#000000'): TextStyle {
      const s = font.get(str(id))
      const size = s && typeof s[5] === 'number' ? s[5] : s && typeof s[5] === 'string' && Number(s[5]) ? Number(s[5]) : 7
      const v = s ? s[10] : null
      const h = s ? s[11] : null
      return {
        size: size * 0.8,
        colour: s && isColour(s[3]) ? s[3] : colour,
        font: s && typeof s[4] === 'string' ? s[4] : undefined,
        anchor: h === 1 ? 'middle' : h === 2 ? 'end' : 'start',
        baseline: v === 0 ? 'hanging' : v === 1 ? 'middle' : 'alphabetic'
      }
    }
  }
}

/** "={Manufacturer Part}" and the like: an attribute made of others. */
function resolve(value: string, attrs: Attrs): string {
  if (!value.startsWith('=')) return value
  return value.slice(1).replace(/\{([^}]*)\}/g, (_, k: string) => attrs[k] ?? '')
}

// ---------------------------------------------------------------- sheets

function proSheet(lines: Line[], id: string, name: string, lib: Library, notes: Set<string>): EdaDocument | null {
  const d = new Drawing()
  const st = stylesOf(lines)
  const byParent = new Map<string, Line[]>()
  for (const l of lines) {
    const key = l[0] === 'ATTR' ? str(l[2]) : l[0] === 'COMPONENT' || l[0] === 'WIRE' ? str(l[1]) : null
    if (key === null) continue
    if (!byParent.has(key)) byParent.set(key, [])
    byParent.get(key)!.push(l)
  }
  // Drawings on the sheet itself.
  for (const l of lines) if (l[0] !== 'COMPONENT' && l[0] !== 'PIN') primitive(d, l, SCH, st, SHEET)

  for (const [, group] of byParent) {
    const comp = group.find((l) => l[0] === 'COMPONENT')
    const wire = group.find((l) => l[0] === 'WIRE')
    const attrs = group.filter((l): l is Line => l[0] === 'ATTR')
    const own: Attrs = {}
    for (const a of attrs) own[str(a[3])] = str(a[4])
    if (wire) {
      for (const seg of Array.isArray(wire[2]) ? wire[2] : []) if (Array.isArray(seg)) d.poly(SHEET, SCH, seg.map((v) => num(v)), { ...st.line(wire[3], '#008800'), fill: false })
    }
    let merged = own
    if (comp) {
      const device = lib.device(own.Device ?? '') ?? {}
      merged = { ...device, ...own }
      const symId = own.Symbol || device.Symbol || ''
      const sym = symId ? lib.symbol(symId) : null
      const x = num(comp[3])
      const y = num(comp[4])
      const m = Mat.rotate(num(comp[5]))
        .then(num(comp[6]) ? Mat.scale(-1, 1) : Mat.scale(1))
        .then(Mat.translate(x, y))
        .then(SCH)
      let type = 2
      if (sym) type = symbol(d, sym, m, str(comp[2]), false)
      else if (symId || own.Device) {
        notes.add('Some parts’ symbols aren’t in the file: those parts are drawn as a mark.')
        d.circle(SHEET, m, 0, 0, 3, { colour: '#880000', w: 1 })
      }
      // Power and net ports aren't parts.
      const ref = merged.Designator ?? ''
      if (type !== 18 && type !== 19 && type !== 20 && type !== 22 && ref && !ref.endsWith('?')) {
        d.parts.push({
          ref,
          value: resolve(merged.Value || merged.Name || '', merged),
          footprint: lib.footprintTitle(merged.Footprint ?? '') || '',
          x: x * 0.254,
          y: -y * 0.254,
          rot: num(comp[5]),
          side: null
        })
      }
    }
    // Attributes shown on the sheet (designator, value, net names), where the sheet puts them.
    for (const a of attrs) {
      const keyVisible = !!a[5]
      const valVisible = !!a[6]
      if ((!keyVisible && !valVisible) || typeof a[7] !== 'number' || typeof a[8] !== 'number') continue
      const key = str(a[3])
      const value = resolve(str(a[4]), merged)
      const text = keyVisible && valVisible ? `${key}: ${value}` : keyVisible ? key : value
      d.text(SHEET, SCH, a[7], a[8], text, { ...st.font(a[10], key === 'NET' ? '#000080' : '#000080'), rot: num(a[9]) })
    }
  }
  return d.finish(id, name, 'sch', () => 0, null)
}

/** A symbol's drawing (one unit of it, when it has several); its type (2 part, 18 power, 19 net port…). */
function symbol(d: Drawing, lines: Line[], m: Mat, unit: string | null, all: boolean): number {
  const st = stylesOf(lines)
  const head = lines.find((l) => l[0] === 'HEAD')
  const type = head && typeof head[1] === 'object' && head[1] ? num((head[1] as Record<string, unknown>).symbolType, 2) : 2
  const units = lines.filter((l) => l[0] === 'PART').map((l) => str(l[1]))
  const wanted = all || !unit || !units.includes(unit) ? null : unit
  let current: string | null = null
  const pinAttrs = new Map<string, Attrs>()
  for (const l of lines) if (l[0] === 'ATTR' && str(l[2])) pinAttrs.set(str(l[2]), { ...pinAttrs.get(str(l[2])), [str(l[3])]: str(l[4]) })
  const pins = lines.filter((l) => l[0] === 'PIN').length
  for (const l of lines) {
    if (l[0] === 'PART') {
      current = str(l[1])
      continue
    }
    // Only the unit this part shows (a symbol without units shows everything).
    if (wanted && current && current !== wanted) continue
    if (l[0] === 'PIN') pin(d, l, m, pinAttrs.get(str(l[1])) ?? {}, pins > 2 && type === 2)
    else primitive(d, l, m, st, SHEET)
  }
  return type
}

function pin(d: Drawing, l: Line, m: Mat, attrs: Attrs, labels: boolean): void {
  if (l[2] === 0 || l[2] === false) return
  const x = num(l[4])
  const y = num(l[5])
  const len = num(l[6])
  const rot = num(l[7])
  const t = (rot * Math.PI) / 180
  const dx = Math.cos(t)
  const dy = Math.sin(t)
  const colour = isColour(l[8]) ? l[8] : '#880000'
  d.poly(SHEET, m, [x, y, x + dx * len, y + dy * len], { colour, w: 1 })
  if (num(l[9]) === 2) d.circle(SHEET, m, x + dx * (len - 1.5), y + dy * (len - 1.5), 1.5, { colour, w: 1 })
  if (!labels) return
  // Along the pin, reading left to right or bottom to top.
  const back = dx < -0.5 || dy < -0.5
  const textRot = back ? rot - 180 : rot
  const number = attrs.NUMBER ?? ''
  const name = attrs.NAME ?? ''
  if (number) d.text(SHEET, m, x + (dx * len) / 2 - dy * 1, y + (dy * len) / 2 + dx * 1, number, { size: 4.5, colour: '#000000', rot: textRot, anchor: 'middle', baseline: 'alphabetic' })
  if (name && name !== number)
    d.text(SHEET, m, x + dx * (len + 2), y + dy * (len + 2), name, { size: 5, colour: '#000000', rot: textRot, anchor: back ? 'end' : 'start', baseline: 'middle' })
}

/** The circle through three points (an arc's start, middle and end). */
function circleThrough(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): { x: number; y: number; r: number } | null {
  const dd = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by))
  if (Math.abs(dd) < 1e-12) return null
  const a2 = ax * ax + ay * ay
  const b2 = bx * bx + by * by
  const c2 = cx * cx + cy * cy
  const x = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / dd
  const y = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / dd
  return { x, y, r: Math.hypot(ax - x, ay - y) }
}

/** Shapes a sheet and a symbol share: rectangles, circles, arcs, curves, lines, text. */
function primitive(d: Drawing, l: Line, m: Mat, st: ReturnType<typeof stylesOf>, layer: string): void {
  switch (l[0]) {
    case 'RECT': {
      const [x1, y1, x2, y2] = [num(l[2]), num(l[3]), num(l[4]), num(l[5])]
      d.poly(layer, m, [x1, y1, x2, y1, x2, y2, x1, y2], { ...st.line(l[9]), closed: true })
      return
    }
    case 'CIRCLE':
      d.circle(layer, m, num(l[2]), num(l[3]), num(l[4]), st.line(l[5]))
      return
    case 'ARC': {
      const [sx, sy, mx, my, ex, ey] = [2, 3, 4, 5, 6, 7].map((i) => num(l[i]))
      const c = circleThrough(sx, sy, mx, my, ex, ey)
      const style = st.line(l[8])
      if (!c) return d.poly(layer, m, [sx, sy, ex, ey], style)
      // From the start to the end, the way round that passes the middle point.
      const a0 = Math.atan2(sy - c.y, sx - c.x)
      const turn = (a: number) => (((a - a0) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)
      const toMid = turn(Math.atan2(my - c.y, mx - c.x))
      const toEnd = turn(Math.atan2(ey - c.y, ex - c.x))
      const sweep = toMid <= toEnd ? toEnd : toEnd - 2 * Math.PI
      const steps = Math.max(2, Math.ceil(Math.abs(sweep) / (Math.PI / 24)))
      const pts: number[] = []
      for (let k = 0; k <= steps; k++) pts.push(c.x + c.r * Math.cos(a0 + (sweep * k) / steps), c.y + c.r * Math.sin(a0 + (sweep * k) / steps))
      d.poly(layer, m, pts, { ...style, fill: false })
      return
    }
    case 'BEZIER': {
      const p = Array.isArray(l[2]) ? l[2].map((v) => num(v)) : []
      if (p.length >= 8) d.path(layer, m, `M ${p[0]} ${p[1]} C ${p[2]} ${p[3]} ${p[4]} ${p[5]} ${p[6]} ${p[7]}`, st.line(l[3]))
      return
    }
    case 'POLY': {
      const p = Array.isArray(l[2]) ? l[2].map((v) => num(v)) : []
      const style = st.line(l[4])
      d.poly(layer, m, p, { ...style, closed: !!l[3], fill: !!l[3] && style.fill })
      return
    }
    case 'TEXT':
      d.text(layer, m, num(l[2]), num(l[3]), str(l[5]), { ...st.font(l[6]), rot: num(l[4]) })
      return
  }
}

// ---------------------------------------------------------------- boards

/** Pro's layer numbers, by KiCad's names. */
function boardLayer(id: number): string | null {
  if (id >= 15 && id <= 44) return `In${id - 14}.Cu`
  const map: Record<number, string> = {
    1: 'F.Cu',
    2: 'B.Cu',
    3: 'F.Silkscreen',
    4: 'B.Silkscreen',
    5: 'F.Mask',
    6: 'B.Mask',
    7: 'F.Paste',
    8: 'B.Paste',
    9: 'F.Fab',
    10: 'B.Fab',
    11: 'Edge.Cuts',
    13: 'User.Drawings',
    14: 'User.Comments',
    48: 'F.Courtyard',
    49: 'F.Fab'
  }
  return map[id] ?? null
}

const MULTI = 12
const DEFAULT_COLOURS: Record<string, string> = {
  'F.Cu': '#FF0000',
  'B.Cu': '#0000FF',
  'F.Silkscreen': '#FFCC00',
  'B.Silkscreen': '#66CC33',
  'F.Mask': '#800080',
  'B.Mask': '#AA00FF',
  'F.Paste': '#808080',
  'B.Paste': '#800000',
  'Edge.Cuts': '#FF00FF',
  'F.Fab': '#33CC99',
  'B.Fab': '#5555FF',
  'User.Drawings': '#FFFFFF',
  'User.Comments': '#F022F0'
}

/** Board drawing state: which layer colours, the shapes waiting for every copper layer. */
interface Board {
  d: Drawing
  colours: Map<string, string>
  multi: ((layer: string) => void)[]
}

let current: Board | null = null

function colourOf(layer: string): string {
  return current?.colours.get(layer) ?? DEFAULT_COLOURS[layer] ?? (layer.endsWith('.Cu') ? '#C8A000' : '#C0C0C0')
}

/** Draw on a layer by Pro's number; on the other side of the board when `flip`. */
function on(layerId: number, flip: boolean, draw: (layer: string) => void): void {
  if (layerId === MULTI) {
    current?.multi.push(draw)
    return
  }
  const key = boardLayer(layerId)
  if (key) draw(flip ? otherSide(key) : key)
}

function describeLayers(d: Drawing, lines: Line[]): Map<string, string> {
  const colours = new Map<string, string>()
  for (const l of lines) {
    if (l[0] !== 'LAYER') continue
    const key = boardLayer(num(l[1]))
    if (!key) continue
    if (isColour(l[5])) colours.set(key, l[5])
    d.describe(key, str(l[3]) || key, colours.get(key) ?? DEFAULT_COLOURS[key] ?? null)
  }
  current = { d, colours, multi: [] }
  return colours
}

function finishBoard(d: Drawing, id: string, name: string): EdaDocument | null {
  const copper = new Set(['F.Cu', 'B.Cu'])
  for (let i = 1; i <= 30; i++) if (d.has(`In${i}.Cu`)) copper.add(`In${i}.Cu`)
  for (const draw of current?.multi ?? []) for (const layer of copper) draw(layer)
  for (const layer of copper) d.describe(layer, layer, colourOf(layer))
  current = null
  return d.finish(id, name, 'pcb', boardOrder, 'Edge.Cuts')
}

/**
 * A Pro outline as an SVG path, in the file's units: points with "L" (lines), "ARC" (angle, end),
 * "C" (a curve), or whole "CIRCLE" and "R" (rectangle) shapes. Arcs come as short lines.
 */
function polyPath(data: unknown[], inFill: boolean): string {
  const out: string[] = []
  let x = 0
  let y = 0
  let started = false
  const move = (px: number, py: number) => {
    out.push(`M ${px} ${py}`)
    x = px
    y = py
    started = true
  }
  const lineTo = (px: number, py: number) => {
    if (!started) return move(px, py)
    out.push(`L ${px} ${py}`)
    x = px
    y = py
  }
  for (let i = 0; i < data.length; i++) {
    const v = data[i]
    if (typeof v === 'number') {
      // A bare point: where the outline starts (or more of a line after "L").
      const py = num(data[++i])
      if (!started) move(v, py)
      else lineTo(v, py)
      continue
    }
    const cmd = str(v)
    if (cmd === 'L') {
      while (i + 2 < data.length + 1 && typeof data[i + 1] === 'number' && typeof data[i + 2] === 'number') lineTo(num(data[++i]), num(data[++i]))
    } else if (cmd === 'ARC' || cmd === 'CARC') {
      const angle = num(data[++i]) / (inFill ? 10 : 1)
      const ex = num(data[++i])
      const ey = num(data[++i])
      arcTo(x, y, ex, ey, angle, (px, py) => out.push(`L ${px} ${py}`))
      x = ex
      y = ey
    } else if (cmd === 'C') {
      const p = [1, 2, 3, 4, 5, 6].map(() => num(data[++i]))
      out.push(`C ${p.join(' ')}`)
      x = p[4]
      y = p[5]
    } else if (cmd === 'CIRCLE') {
      const cx = num(data[++i])
      const cy = num(data[++i])
      const r = num(data[++i])
      out.push(`M ${cx - r} ${cy} A ${r} ${r} 0 1 0 ${cx + r} ${cy} A ${r} ${r} 0 1 0 ${cx - r} ${cy} Z`)
    } else if (cmd === 'R') {
      const rx = num(data[++i])
      const ry = num(data[++i])
      const w = num(data[++i])
      const h = num(data[++i])
      const rot = typeof data[i + 1] === 'number' ? num(data[++i]) : 0
      if (typeof data[i + 1] === 'number') i++ // corner radius: drawn square
      const m = Mat.translate(-rx, -ry).then(Mat.rotate(rot)).then(Mat.translate(rx, ry))
      const pts = [rx, ry, rx + w, ry, rx + w, ry - h, rx, ry - h]
      out.push(`M ${pts.map((p, k) => (k % 2 ? m.y(pts[k - 1], p) : m.x(p, pts[k + 1]))).join(' ')} Z`)
    }
  }
  return out.join(' ')
}

/** An arc from (sx, sy) to (ex, ey) turning `angle` degrees, as points (the end included). */
function arcTo(sx: number, sy: number, ex: number, ey: number, angle: number, point: (x: number, y: number) => void): void {
  const dx = ex - sx
  const dy = ey - sy
  const chord = Math.hypot(dx, dy)
  if (!angle || chord < 1e-9 || Math.abs(angle) >= 360) return point(ex, ey)
  const h = chord / 2 / Math.tan((angle * Math.PI) / 360)
  const cx = sx + dx / 2 - (dy / chord) * h
  const cy = sy + dy / 2 + (dx / chord) * h
  const r = Math.hypot(sx - cx, sy - cy)
  const a0 = Math.atan2(sy - cy, sx - cx)
  // Turning whichever way ends at the end.
  let sweep = (angle * Math.PI) / 180
  const end = (s: number) => Math.hypot(cx + r * Math.cos(a0 + s) - ex, cy + r * Math.sin(a0 + s) - ey)
  if (end(-sweep) < end(sweep)) sweep = -sweep
  const steps = Math.max(2, Math.ceil(Math.abs(sweep) / (Math.PI / 24)))
  for (let k = 1; k < steps; k++) point(cx + r * Math.cos(a0 + (sweep * k) / steps), cy + r * Math.sin(a0 + (sweep * k) / steps))
  point(ex, ey)
}

function proBoard(lines: Line[], id: string, name: string, lib: Library, notes: Set<string>): EdaDocument | null {
  const d = new Drawing()
  describeLayers(d, lines)
  const parts = new Map<string, Line[]>()
  for (const l of lines) {
    if (l[0] === 'COMPONENT') parts.set(str(l[1]), [l, ...(parts.get(str(l[1])) ?? [])])
    else if (l[0] === 'ATTR' && str(l[3])) parts.set(str(l[3]), [...(parts.get(str(l[3])) ?? []), l])
  }
  footprintLines(d, lines, PCB, false)
  for (const [, group] of parts) {
    const comp = group.find((l) => l[0] === 'COMPONENT')
    if (!comp) continue
    const attrs: Attrs = {}
    for (const a of group) if (a[0] === 'ATTR') attrs[str(a[7])] = str(a[8])
    const props = (comp[7] && typeof comp[7] === 'object' ? comp[7] : {}) as Attrs
    const device = lib.device(attrs.Device ?? '') ?? {}
    const fpId = attrs.Footprint || device.Footprint || ''
    const fp = fpId ? lib.footprint(fpId) : null
    const bottom = num(comp[3]) === 2
    const x = num(comp[4])
    const y = num(comp[5])
    const rot = num(comp[6])
    const m = (bottom ? Mat.scale(1, -1) : Mat.scale(1))
      .then(Mat.rotate(rot))
      .then(Mat.translate(x, y))
      .then(PCB)
    if (fp) footprintLines(d, fp, m, bottom)
    else if (fpId || attrs.Device) notes.add('Some parts’ footprints aren’t in the file: those parts are drawn as a mark.')
    // The designator and other text the board shows for the part, where the board puts it.
    for (const a of group) {
      if (a[0] !== 'ATTR' || !a[10] || typeof a[5] !== 'number' || typeof a[6] !== 'number') continue
      const value = resolve(str(a[8]), { ...device, ...attrs })
      on(num(a[4]), false, (l) => d.text(l, PCB, num(a[5]), num(a[6]), a[9] ? `${str(a[7])}: ${value}` : value, { ...proText(num(a[12]), num(a[16]), l), rot: num(a[17]) }))
    }
    const ref = attrs.Designator ?? ''
    d.parts.push({
      ref: ref || str(comp[1]),
      value: resolve(props.Value || props.Name || device.Value || device.Name || '', { ...device, ...props }),
      footprint: lib.footprintTitle(fpId) || '',
      x: x * 0.0254,
      y: -y * 0.0254,
      rot,
      side: bottom ? 'bottom' : 'top'
    })
  }
  return finishBoard(d, id, name)
}

/** Text on a board: height (mil) and Pro's alignment (1–9: left/centre/right × top/middle/bottom). */
function proText(height: number, align: number, layer: string): TextStyle {
  const a = align >= 1 && align <= 9 ? align : 3
  const col = Math.floor((a - 1) / 3)
  const row = (a - 1) % 3
  return {
    size: (height || 30) * 0.75,
    colour: colourOf(layer),
    anchor: col === 0 ? 'start' : col === 1 ? 'middle' : 'end',
    baseline: row === 0 ? 'hanging' : row === 1 ? 'middle' : 'alphabetic',
    mirror: layer.startsWith('B.')
  }
}

/** The shapes of a board, or of a footprint placed with `m` (on the bottom when `flip`). */
function footprintLines(d: Drawing, lines: Line[], m: Mat, flip: boolean): void {
  for (const l of lines) {
    switch (l[0]) {
      case 'LINE':
        on(num(l[4]), flip, (layer) => d.poly(layer, m, [num(l[5]), num(l[6]), num(l[7]), num(l[8])], { colour: colourOf(layer), w: num(l[9]) }))
        break
      case 'ARC': {
        const pts = [num(l[5]), num(l[6])]
        arcTo(pts[0], pts[1], num(l[7]), num(l[8]), num(l[9]), (px, py) => pts.push(px, py))
        on(num(l[4]), flip, (layer) => d.poly(layer, m, pts, { colour: colourOf(layer), w: num(l[10]) }))
        break
      }
      case 'VIA': {
        const x = num(l[5])
        const y = num(l[6])
        on(MULTI, flip, (layer) => d.circle(layer, m, x, y, num(l[8]) / 2, { colour: colourOf(layer), fill: true }))
        d.hole(m, x, y, num(l[7]) / 2)
        break
      }
      case 'PAD':
        proPad(d, l, m, flip)
        break
      case 'POLY': {
        const data = Array.isArray(l[6]) ? l[6] : []
        on(num(l[4]), flip, (layer) => d.path(layer, m, polyPath(data, false), { colour: colourOf(layer), w: num(l[5]) }))
        break
      }
      case 'FILL': {
        const list = Array.isArray(l[7]) ? (Array.isArray(l[7][0]) ? (l[7] as unknown[][]) : [l[7] as unknown[]]) : []
        const path = list.map((p) => `${polyPath(p, true)} Z`).join(' ')
        on(num(l[4]), flip, (layer) => d.path(layer, m, path, { colour: colourOf(layer), fill: true, evenOdd: true }))
        break
      }
      case 'POUR': {
        // Pro keeps a pour's filled copper apart from the board: its outline shows, dashed.
        const list = Array.isArray(l[8]) ? (l[8] as unknown[][]) : []
        const path = list.map((p) => `${polyPath(Array.isArray(p) ? p : [], false)} Z`).join(' ')
        on(num(l[4]), flip, (layer) => d.path(layer, m, path, { colour: colourOf(layer), w: Math.max(num(l[5]), 6), dash: true }))
        break
      }
      case 'TEARDROP': {
        const data = Array.isArray(l[4]) ? l[4] : []
        on(num(l[3]), flip, (layer) => d.path(layer, m, `${polyPath(data, false)} Z`, { colour: colourOf(layer), fill: true }))
        break
      }
      case 'STRING':
        on(num(l[3]), flip, (layer) => d.text(layer, m, num(l[4]), num(l[5]), str(l[6]), { ...proText(num(l[8]), num(l[12]), layer), font: str(l[7]), rot: num(l[13]) }))
        break
    }
  }
}

function proPad(d: Drawing, l: Line, parent: Mat, flip: boolean): void {
  const layerId = num(l[4])
  const x = num(l[6])
  const y = num(l[7])
  const rot = num(l[8])
  const hole = Array.isArray(l[9]) ? l[9] : null
  const shape = Array.isArray(l[10]) ? l[10] : null
  const m = Mat.rotate(rot).then(Mat.translate(x, y)).then(parent)
  const draw = (layer: string) => {
    const style = { colour: colourOf(layer), fill: true }
    const kind = str(shape?.[0])
    const w = num(shape?.[1])
    const h = num(shape?.[2])
    if (kind === 'ELLIPSE') d.ellipse(layer, m, 0, 0, w / 2, h / 2, style)
    else if (kind === 'OVAL') {
      const long = Math.max(w, h)
      const short = Math.min(w, h)
      const half = (long - short) / 2
      const pts = w >= h ? [-half, 0, half, 0] : [0, -half, 0, half]
      d.poly(layer, m, pts, { colour: colourOf(layer), w: short })
    } else if (kind === 'POLY' || kind === 'POLYGON') {
      const data = Array.isArray(shape?.[1]) ? (shape![1] as unknown[]) : []
      // Points where the footprint has them, not relative to the pad.
      d.path(layer, parent, `${polyPath(data, false)} Z`, style)
    } else {
      const r = (Math.min(w, h) * num(shape?.[3])) / 200
      if (r > 0) {
        const [a, b] = [w / 2, h / 2]
        d.path(
          layer,
          m,
          `M ${-a + r} ${-b} L ${a - r} ${-b} A ${r} ${r} 0 0 1 ${a} ${-b + r} L ${a} ${b - r} A ${r} ${r} 0 0 1 ${a - r} ${b} L ${-a + r} ${b} A ${r} ${r} 0 0 1 ${-a} ${b - r} L ${-a} ${-b + r} A ${r} ${r} 0 0 1 ${-a + r} ${-b} Z`,
          style
        )
      } else d.poly(layer, m, [-w / 2, -h / 2, w / 2, -h / 2, w / 2, h / 2, -w / 2, h / 2], { ...style, closed: true })
    }
  }
  on(layerId, flip, draw)
  // Openings in the solder mask (and paste on surface pads), as the copper.
  if (layerId === 1) [5, 7].forEach((k) => on(k, flip, draw))
  else if (layerId === 2) [6, 8].forEach((k) => on(k, flip, draw))
  else if (layerId === MULTI) [5, 6].forEach((k) => on(k, flip, draw))
  if (hole && (str(hole[0]) === 'ROUND' || str(hole[0]) === 'SLOT')) {
    const hw = num(hole[1])
    const hh = num(hole[2])
    if (hw > 0 || hh > 0) {
      if (Math.abs(hw - hh) < 1e-6) d.hole(m, 0, 0, hw / 2)
      else d.slot(m, 0, 0, Math.min(hw, hh) / 2, Math.max(hw, hh), hw >= hh ? 0 : 90)
    }
  }
}
