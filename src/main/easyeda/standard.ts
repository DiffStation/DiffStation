// EasyEDA Standard documents (.json): schematics (docType 1, or 5 with several sheets) and boards
// (docType 3). Every shape is one string of fields joined by "~"; a part (LIB) carries its own shapes
// after "#@$", already placed on the page. Units are 10 mil, y down, as on the page.
import type { EdaDocument, EdaPart } from '../../shared/api'
import { boardOrder, Drawing, Mat } from './draw'

/** mm per unit. */
const U = 0.254
const M = Mat.scale(U)

const num = (s: string | undefined, d = 0) => {
  const v = Number.parseFloat(s ?? '')
  return Number.isFinite(v) ? v : d
}
const points = (s: string | undefined) => (s ?? '').trim().split(/[\s,]+/).filter(Boolean).map(Number)
const isFill = (s: string | undefined) => !!s && s !== 'none' && s !== 'transparent'
const colourOr = (s: string | undefined, d: string) => (s && /^#[0-9a-f]{3,8}$/i.test(s) ? s : d)
/** "7pt", "9pt" or "": the letter height in units. */
const fontSize = (s: string | undefined, d = 7) => num(s?.replace(/pt|px/, ''), d) || d
const anchorOf = (s: string | undefined) => (s === 'middle' || s === 'end' ? s : 'start')

/** `key`value`key`value` → a map. */
function params(s: string | undefined): Map<string, string> {
  const out = new Map<string, string>()
  const p = (s ?? '').split('`')
  for (let i = 0; i + 1 < p.length; i += 2) out.set(p[i], p[i + 1])
  return out
}

/** The shape list of a document, whatever the file wraps it in. */
function dataOf(doc: Record<string, unknown>): Record<string, unknown> {
  const d = doc.dataStr
  if (typeof d === 'string') return JSON.parse(d) as Record<string, unknown>
  if (d && typeof d === 'object') return d as Record<string, unknown>
  return doc
}

export function isStandard(json: unknown): boolean {
  if (!json || typeof json !== 'object') return false
  const j = json as Record<string, unknown>
  const head = j.head as Record<string, unknown> | undefined
  return ['1', '2', '3', '4', '5'].includes(String(head?.docType ?? j.docType ?? '')) && (Array.isArray(j.shape) || Array.isArray(j.schematics) || !!j.dataStr)
}

export function standardDocuments(json: Record<string, unknown>): EdaDocument[] {
  const head = json.head as Record<string, unknown> | undefined
  const type = String(head?.docType ?? json.docType ?? '')
  const out: EdaDocument[] = []
  if (type === '5' && Array.isArray(json.schematics)) {
    json.schematics.forEach((sheet: Record<string, unknown>, i: number) => {
      const data = dataOf(sheet)
      const id = String((data.head as Record<string, unknown> | undefined)?.uuid ?? sheet.title ?? i)
      const doc = schematic(data, id, String(sheet.title || `Sheet ${i + 1}`))
      if (doc) out.push(doc)
    })
  } else if (type === '3' || type === '4') {
    const data = dataOf(json)
    const doc = board(data, String(head?.uuid ?? 'board'), String(json.title || (type === '4' ? 'Footprint' : 'Board')))
    if (doc) out.push(doc)
  } else {
    const data = dataOf(json)
    const doc = schematic(data, String(head?.uuid ?? 'sheet'), String(json.title || (type === '2' ? 'Symbol' : 'Sheet')))
    if (doc) out.push(doc)
  }
  return out
}

// ---------------------------------------------------------------- schematics

const SHEET = 'Sheet'

function schematic(data: Record<string, unknown>, id: string, name: string): EdaDocument | null {
  const d = new Drawing()
  const shapes = Array.isArray(data.shape) ? (data.shape as unknown[]).filter((s): s is string => typeof s === 'string') : []
  for (const s of shapes) {
    if (s.startsWith('LIB~')) part(d, s)
    else schShape(d, s)
  }
  return d.finish(id, name, 'sch', () => 0, null)
}

/** A part: its own shapes, and its designator, value and package for the parts list. */
function part(d: Drawing, s: string): void {
  const [header, ...subs] = s.split('#@$')
  const a = header.split('~')
  let ref = ''
  let value = ''
  for (const sub of subs) {
    const f = sub.split('~')
    if (f[0] === 'T' && f[1] === 'P') ref = f[12] ?? ''
    else if (f[0] === 'T' && f[1] === 'N') value = f[12] ?? ''
    schShape(d, sub)
  }
  const p = params(a[3])
  // Sheet frames and other drawings are parts too: only real ones go in the list.
  if (!ref || /^frame/i.test(a[6] ?? '')) return
  d.parts.push({ ref, value, footprint: p.get('package') ?? '', x: num(a[1]) * U, y: num(a[2]) * U, rot: num(a[4]), side: null })
}

function schShape(d: Drawing, s: string): void {
  const a = s.split('~')
  const colour = (i: number, def = '#000000') => colourOr(a[i], def)
  switch (a[0]) {
    case 'W':
    case 'B':
    case 'PL':
    case 'PG': {
      const fill = a[0] === 'PG' || (a[0] === 'PL' && isFill(a[5]))
      d.poly(SHEET, M, points(a[1]), {
        colour: colour(2, a[0] === 'W' ? '#008800' : a[0] === 'B' ? '#000088' : '#000000'),
        w: num(a[3], 1) || 1,
        dash: !!a[4] && a[4] !== '0',
        closed: a[0] === 'PG',
        fill: fill && isFill(a[5]),
        fillColour: isFill(a[5]) ? a[5] : undefined
      })
      return
    }
    case 'J':
      d.circle(SHEET, M, num(a[1]), num(a[2]), num(a[3], 2.5) || 2.5, { colour: colour(4, '#CC0000'), fill: true })
      return
    case 'N': {
      const hasText = a[8] !== undefined && a[8] !== ''
      d.text(SHEET, M, hasText ? num(a[8]) : num(a[1]), hasText ? num(a[9]) : num(a[2]), a[5] ?? '', {
        size: fontSize(a[11]),
        colour: colour(4, '#000080'),
        rot: num(a[3]),
        anchor: anchorOf(a[7]),
        font: a[10]
      })
      return
    }
    case 'T': {
      if (a[13] === '0') return
      d.text(SHEET, M, num(a[2]), num(a[3]), (a[12] ?? '').replace(/\\n/g, '\n'), {
        size: fontSize(a[7]),
        colour: colour(5),
        rot: num(a[4]),
        anchor: anchorOf(a[14]),
        font: a[6],
        bold: a[8] === 'bold'
      })
      return
    }
    case 'O':
      d.path(SHEET, M, a[4] ?? '', { colour: colour(5, '#FF0000'), w: 1 })
      return
    case 'R': {
      const x = num(a[1])
      const y = num(a[2])
      const w = num(a[5])
      const h = num(a[6])
      d.poly(SHEET, M, [x, y, x + w, y, x + w, y + h, x, y + h], {
        colour: colour(7, '#880000'),
        w: num(a[8], 1),
        dash: !!a[9] && a[9] !== '0',
        closed: true,
        fill: isFill(a[10]),
        fillColour: isFill(a[10]) ? a[10] : undefined
      })
      return
    }
    case 'E':
      d.ellipse(SHEET, M, num(a[1]), num(a[2]), num(a[3]), num(a[4]), {
        colour: colour(5, '#880000'),
        w: num(a[6], 1),
        dash: !!a[7] && a[7] !== '0',
        fill: isFill(a[8]),
        fillColour: isFill(a[8]) ? a[8] : undefined
      })
      return
    case 'A':
      d.path(SHEET, M, a[1] ?? '', { colour: colour(3, '#880000'), w: num(a[4], 1), dash: !!a[5] && a[5] !== '0', fill: isFill(a[6]), fillColour: isFill(a[6]) ? a[6] : undefined })
      return
    case 'PT':
      d.path(SHEET, M, a[1] ?? '', { colour: colour(2, '#880000'), w: num(a[3], 1), dash: !!a[4] && a[4] !== '0', fill: isFill(a[5]), fillColour: isFill(a[5]) ? a[5] : undefined })
      return
    case 'BE':
      d.poly(SHEET, M, [num(a[2]), num(a[3]), num(a[4]), num(a[5])], { colour: '#000088', w: 2 })
      return
    case 'P':
      pin(d, s)
      return
    case 'F':
      flag(d, s)
      return
  }
}

/** A pin: its line, name, number, and the dot or clock mark. */
function pin(d: Drawing, s: string): void {
  const seg = s.split('^^')
  const head = seg[0].split('~')
  if (head[1] === 'none') return
  const line = (seg[2] ?? '').split('~')
  d.path(SHEET, M, line[0] ?? '', { colour: colourOr(line[1], '#880000'), w: 1 })
  for (const i of [3, 4]) {
    const t = (seg[i] ?? '').split('~')
    if (t[0] !== '1') continue
    d.text(SHEET, M, num(t[1]), num(t[2]), t[4] ?? '', { size: fontSize(t[7], 7), colour: colourOr(t[8], '#000000'), rot: num(t[3]), anchor: anchorOf(t[5]), baseline: 'middle', font: t[6] })
  }
  const dot = (seg[5] ?? '').split('~')
  if (dot[0] === '1') d.circle(SHEET, M, num(dot[1]), num(dot[2]), 3, { colour: colourOr(line[1], '#880000'), w: 1 })
  const clock = (seg[6] ?? '').split('~')
  if (clock[0] === '1') d.path(SHEET, M, clock[1] ?? '', { colour: colourOr(line[1], '#880000'), w: 1 })
}

/** A net flag (power, ground, net port): its name and its own shapes. */
function flag(d: Drawing, s: string): void {
  const seg = s.split('^^')
  const t = (seg[2] ?? '').split('~')
  if (t[6] !== '0')
    d.text(SHEET, M, num(t[2]), num(t[3]), t[0] ?? '', { size: fontSize(t[8], 7), colour: colourOr(t[1], '#000000'), rot: num(t[4]), anchor: anchorOf(t[5]), font: t[7] })
  for (const sub of seg.slice(3)) schShape(d, sub)
}

// ---------------------------------------------------------------- boards

/** EasyEDA's layer numbers, by KiCad's names for them (which the viewer knows). */
function boardLayer(id: string): string | null {
  const inner = Number(id)
  if (inner >= 21 && inner <= 52) return `In${inner - 20}.Cu`
  const map: Record<string, string> = {
    '1': 'F.Cu',
    '2': 'B.Cu',
    '3': 'F.Silkscreen',
    '4': 'B.Silkscreen',
    '5': 'F.Paste',
    '6': 'B.Paste',
    '7': 'F.Mask',
    '8': 'B.Mask',
    '10': 'Edge.Cuts',
    '12': 'User.Drawings',
    '13': 'F.Fab',
    '14': 'B.Fab',
    '15': 'User.Comments',
    '99': 'F.Courtyard',
    '100': 'F.Fab',
    '101': 'F.Fab'
  }
  return map[id] ?? null
}

/** Multi-layer (through-hole pads, vias): every copper layer. */
const MULTI = '11'

function board(data: Record<string, unknown>, id: string, name: string): EdaDocument | null {
  const d = new Drawing()
  const colours = new Map<string, string>()
  for (const l of Array.isArray(data.layers) ? (data.layers as unknown[]) : []) {
    if (typeof l !== 'string') continue
    const f = l.split('~')
    const key = boardLayer(f[0])
    if (!key) continue
    colours.set(key, colourOr(f[2], '#C0C0C0'))
    d.describe(key, f[1] || key, colours.get(key)!)
  }
  const colourOf = (layer: string) => colours.get(layer) ?? '#C0C0C0'
  /** Shapes on every copper layer, drawn once the copper layers in use are known. */
  const multi: ((layer: string) => void)[] = []
  const on = (layerId: string, draw: (layer: string) => void) => {
    if (layerId === MULTI) multi.push(draw)
    else {
      const key = boardLayer(layerId)
      if (key) draw(key)
    }
  }

  const shapes = Array.isArray(data.shape) ? (data.shape as unknown[]).filter((s): s is string => typeof s === 'string') : []
  for (const s of shapes) {
    if (s.startsWith('LIB~')) footprint(d, s, on, colourOf)
    else boardShape(d, s, on, colourOf)
  }
  const copper = new Set(['F.Cu', 'B.Cu'])
  for (let i = 1; i <= 32; i++) if (d.has(`In${i}.Cu`)) copper.add(`In${i}.Cu`)
  for (const draw of multi) for (const layer of copper) draw(layer)
  for (const layer of copper) d.describe(layer, layer, colourOf(layer))
  return d.finish(id, name, 'pcb', boardOrder, 'Edge.Cuts')
}

type On = (layerId: string, draw: (layer: string) => void) => void

function footprint(d: Drawing, s: string, on: On, colourOf: (l: string) => string): void {
  const [header, ...subs] = s.split('#@$')
  const a = header.split('~')
  let ref = ''
  let value = ''
  let bottom = a[7] === '2'
  for (const sub of subs) {
    const f = sub.split('~')
    if (f[0] === 'TEXT' && f[1] === 'P') ref = f[10] ?? ''
    else if (f[0] === 'TEXT' && f[1] === 'N') value = f[10] ?? ''
    else if (f[0] === 'PAD' && f[6] === '2') bottom = true
    boardShape(d, sub, on, colourOf)
  }
  const p = params(a[3])
  d.parts.push({ ref: ref || a[6] || '?', value, footprint: p.get('package') ?? '', x: num(a[1]) * U, y: num(a[2]) * U, rot: num(a[4]), side: bottom ? 'bottom' : 'top' })
}

function boardShape(d: Drawing, s: string, on: On, colourOf: (l: string) => string): void {
  const a = s.split('~')
  switch (a[0]) {
    case 'TRACK':
      on(a[2], (l) => d.poly(l, M, points(a[4]), { colour: colourOf(l), w: num(a[1]) }))
      return
    case 'CIRCLE':
      on(a[5], (l) => d.circle(l, M, num(a[1]), num(a[2]), num(a[3]), { colour: colourOf(l), w: num(a[4]) }))
      return
    case 'RECT': {
      const x = num(a[1])
      const y = num(a[2])
      const w = num(a[3])
      const h = num(a[4])
      on(a[5], (l) => d.poly(l, M, [x, y, x + w, y, x + w, y + h, x, y + h], { colour: colourOf(l), w: num(a[8]), closed: true, fill: a[9] !== 'none' }))
      return
    }
    case 'ARC':
      on(a[2], (l) => d.path(l, M, a[4] ?? '', { colour: colourOf(l), w: num(a[1]) }))
      return
    case 'DIMENSION':
      on(a[1], (l) => d.path(l, M, a[2] ?? '', { colour: colourOf(l), w: num(a[7], 0.5) }))
      return
    case 'SOLIDREGION': {
      // A cut-out on the multi layer is a hole in the board: part of its outline.
      if (a[1] === MULTI) d.path('Edge.Cuts', M, a[3] ?? '', { colour: colourOf('Edge.Cuts'), w: 1 })
      else if (a[4] !== 'cutout' && a[4] !== 'npth') on(a[1], (l) => d.path(l, M, a[3] ?? '', { colour: colourOf(l), fill: true, evenOdd: true }))
      return
    }
    case 'COPPERAREA': {
      let fill: string[] = []
      try {
        const f = JSON.parse(a[10] || '[]') as unknown
        if (Array.isArray(f)) fill = f.flat(2).filter((x): x is string => typeof x === 'string' && x.trim() !== '')
      } catch {
        // No fill kept in the file: the outline shows instead.
      }
      on(a[2], (l) =>
        fill.length
          ? d.path(l, M, fill.join(' '), { colour: colourOf(l), fill: true, evenOdd: true })
          : d.path(l, M, a[4] ?? '', { colour: colourOf(l), w: num(a[1], 1), dash: true })
      )
      return
    }
    case 'TEXT': {
      if (a[12] === 'none') return
      const path = a[11] ?? ''
      on(a[7], (l) =>
        path.trim()
          ? d.path(l, M, path, { colour: colourOf(l), w: num(a[4], 0.8) })
          : d.text(l, M, num(a[2]), num(a[3]), a[10] ?? '', { size: num(a[9], 6), colour: colourOf(l), rot: num(a[5]), mirror: a[6] === '1' })
      )
      return
    }
    case 'VIA': {
      const x = num(a[1])
      const y = num(a[2])
      on(MULTI, (l) => d.circle(l, M, x, y, num(a[3]) / 2, { colour: colourOf(l), fill: true }))
      d.hole(M, x, y, num(a[5]))
      return
    }
    case 'HOLE':
      d.hole(M, num(a[1]), num(a[2]), num(a[3]))
      return
    case 'PAD':
      pad(d, a, on, colourOf)
      return
    case 'SVGNODE': {
      const node = svgNode(s.slice('SVGNODE~'.length))
      // Layer 19: a 3D model's outline, not drawn on the board.
      if (!node || node.nodeName !== 'path' || !node.attrs?.d || node.layerid === '19') return
      const attrs = node.attrs
      const stroked = attrs.fill === 'none'
      on(String(node.layerid ?? ''), (l) => d.path(l, M, attrs.d, { colour: colourOf(l), fill: !stroked, evenOdd: true, w: stroked ? num(attrs['stroke-width'], 1) : 0 }))
      return
    }
  }
}

function svgNode(text: string): { nodeName?: string; layerid?: string; attrs?: Record<string, string> } | null {
  try {
    return JSON.parse(text) as ReturnType<typeof svgNode>
  } catch {
    return null
  }
}

function pad(d: Drawing, a: string[], on: On, colourOf: (l: string) => string): void {
  const shape = a[1]
  const x = num(a[2])
  const y = num(a[3])
  const w = num(a[4])
  const h = num(a[5])
  const rot = num(a[11])
  const pts = points(a[10])
  const draw = (l: string) => {
    const style = { colour: colourOf(l), fill: true }
    if (shape === 'ELLIPSE') d.ellipse(l, M, x, y, w / 2, h / 2, style)
    else if (shape === 'OVAL') {
      // A stadium: a round-ended line along the long side.
      const long = Math.max(w, h)
      const short = Math.min(w, h)
      const t = ((rot + (h > w ? 90 : 0)) * Math.PI) / 180
      const half = (long - short) / 2
      d.poly(l, M, [x - Math.cos(t) * half, y - Math.sin(t) * half, x + Math.cos(t) * half, y + Math.sin(t) * half], { colour: colourOf(l), w: short })
    } else if (pts.length >= 6) d.poly(l, M, pts, { ...style, closed: true })
    else {
      const m = Mat.translate(-x, -y).then(Mat.rotate(rot)).then(Mat.translate(x, y)).then(M)
      d.poly(l, m, [x - w / 2, y - h / 2, x + w / 2, y - h / 2, x + w / 2, y + h / 2, x - w / 2, y + h / 2], { ...style, closed: true })
    }
  }
  const layer = a[6]
  on(layer, draw)
  // Openings in the solder mask (and paste on surface pads), as the copper.
  if (layer === '1') ['7', '5'].forEach((l) => on(l, draw))
  else if (layer === '2') ['8', '6'].forEach((l) => on(l, draw))
  else if (layer === MULTI) ['7', '8'].forEach((l) => on(l, draw))
  const holeR = num(a[9])
  if (holeR > 0) {
    const len = num(a[13])
    if (len > 0) d.slot(M, x, y, holeR, len + 2 * holeR, rot + (h > w ? 90 : 0))
    else d.hole(M, x, y, holeR)
  }
}

export type { EdaPart }
