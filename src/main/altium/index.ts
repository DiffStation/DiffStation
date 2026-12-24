// Altium schematics (.SchDoc) and boards (.PcbDoc), and Circuit Studio boards (.CSPcbDoc, see
// circuitStudio.ts), in a diff, drawn by DiffStation itself (no Altium needed): parsed and turned
// into SVG by altiumts (MIT, github.com/tscircuit/altiumts), ASCII and binary files alike. Each version becomes one EasyEDA-style document: one picture per layer, in
// millimetres on one page, so the board viewer can stack layers and lay versions over each other.
//
// altiumts draws in the file's own units (mil on a board, 10 mil on a sheet) with y going down from
// the top of a view box we give it. Every version gets the same, very large view box, so a point
// lands at the same place whatever else changed; a matrix then takes it to page millimetres, where
// (x, y) in the file is (x, -y) mm on the page.
import { createHash } from 'node:crypto'
import { basename } from 'node:path'
import type { EdaDocument, EdaPart, EdaRender, KicadLayer } from '../../shared/api'
import { assertFilePath } from '../git/files'
import { fileVersion } from '../git/images'
import { fromCircuitStudio } from './circuitStudio'

type Altium = typeof import('altiumts')
type PcbDocument = InstanceType<Altium['AltiumPcbDoc']> | InstanceType<Altium['AltiumBinaryPcbDoc']>
type SchDocument = InstanceType<Altium['AltiumSchDoc']>
type Record_ = InstanceType<Altium['AltiumRecord']>

export const isAltiumPath = (path: string) => /\.(pcbdoc|schdoc|cspcbdoc)$/i.test(path)

let lib: Promise<Altium> | null = null
/** altiumts, loaded the first time an Altium file is drawn. */
const altium = () => (lib ??= import('altiumts'))

/** Draw one version of an Altium file. */
export async function altiumRender(repo: string, oid: string, path: string, force = false): Promise<EdaRender> {
  if (!isAltiumPath(path)) throw new Error('Not an Altium schematic or board')
  assertFilePath(repo, path)
  const version = await fileVersion(repo, oid, path, force)
  if (version.status !== 'ok') return version
  try {
    const { documents, notes } = drawAltium(await altium(), version.bytes, path)
    if (!documents.length) return { status: 'error', message: 'There’s nothing in this file to draw.' }
    return { status: 'ok', format: 'altium', size: version.bytes.length, documents, notes }
  } catch (e) {
    return { status: 'error', message: (e as Error).message }
  }
}

/** The sheet or board in an Altium file's bytes (also used by tests). */
export function drawAltium(A: Altium, bytes: Uint8Array, path: string): { documents: EdaDocument[]; notes: string[] } {
  const name = basename(path).replace(/\.[^.]+$/, '')
  let parsed
  try {
    const own = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    parsed = A.parseAltiumFile(/\.cspcbdoc$/i.test(path) ? (fromCircuitStudio(own) ?? own) : own)
  } catch (e) {
    throw new Error(`This isn’t an Altium file DiffStation can read (${(e as Error).message}).`)
  }
  const doc = parsed.document
  const notes: string[] = []
  if (doc instanceof A.AltiumSchDoc) return { documents: [drawSheet(A, doc, name)], notes }
  if (doc instanceof A.AltiumPcbDoc || doc instanceof A.AltiumBinaryPcbDoc) {
    const board = drawBoard(A, doc, name)
    return { documents: board ? [board] : [], notes }
  }
  throw new Error('This Altium file is neither a schematic sheet nor a board.')
}

// ---------------------------------------------------------------- shared

/** A short number for the SVG. */
const n = (v: number) => String(Math.round(v * 10_000) / 10_000)

/** Half the side of the view box every version is drawn in, in the file's units. */
const REACH = 100_000

interface MmBox {
  x0: number
  y0: number
  x1: number
  y1: number
}

const emptyBox = (): MmBox => ({ x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity })
const isEmpty = (b: MmBox) => !(b.x1 >= b.x0 && b.y1 >= b.y0)
function grow(b: MmBox, x: number, y: number): void {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return
  b.x0 = Math.min(b.x0, x)
  b.y0 = Math.min(b.y0, y)
  b.x1 = Math.max(b.x1, x)
  b.y1 = Math.max(b.y1, y)
}

/** What altiumts drew inside its <svg>, without its title and background. */
function inner(svg: string): string {
  const start = svg.indexOf('>', svg.indexOf('<svg')) + 1
  const end = svg.lastIndexOf('</svg>')
  return svg
    .slice(start, end < 0 ? undefined : end)
    .replace(/<title>[\s\S]*?<\/title>/, '')
    .replace(/<rect width="100%" height="100%"[^>]*\/>/, '')
}

/** Whether a drawing has anything in it (altiumts marks each thing it draws). */
const drawsSomething = (body: string) => /data-record="|<(?:line|path|polygon|polyline|circle|ellipse|rect|text|image)\b/.test(body)

/** One page for every layer of a version: the parts drawn, with a margin (mm). */
function pageOf(all: MmBox): { head: string; page: { w: number; h: number } } {
  const pad = Math.max(2, 0.03 * Math.max(all.x1 - all.x0, all.y1 - all.y0))
  const x = all.x0 - pad
  const y = all.y0 - pad
  const w = all.x1 - all.x0 + 2 * pad
  const h = all.y1 - all.y0 + 2 * pad
  return {
    head: `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${n(w)}mm" height="${n(h)}mm" viewBox="${n(x)} ${n(y)} ${n(w)} ${n(h)}">`,
    page: { w, h }
  }
}

/** One layer's picture: altiumts' drawing taken from file units (`mm` each) to page millimetres. */
function layerSvg(head: string, body: string, mm: number): string {
  return `${head}<g transform="matrix(${n(mm)} 0 0 ${n(mm)} ${n(-REACH * mm)} ${n(-REACH * mm)})">${body}</g></svg>`
}

const hash = (svg: string) => createHash('sha1').update(svg).digest('hex')

/** The colour a layer is mostly drawn in, for its swatch. */
function mainColour(body: string): string | null {
  const counts = new Map<string, number>()
  for (const m of body.matchAll(/(?:fill|stroke)="(#[0-9a-fA-F]{3,8})"/g)) counts.set(m[1], (counts.get(m[1]) ?? 0) + 1)
  // Holes are drawn in a near-black that isn't the layer's colour.
  counts.delete('#111827')
  let best: string | null = null
  for (const [c, k] of counts) if (!best || k > counts.get(best)!) best = c
  return best
}

// ---------------------------------------------------------------- boards

const MIL = 0.0254

/** Altium's layers by the names KiCad gives them (which the viewer knows), bottom of the stack first. */
function kicadLayer(layer: string): { name: string; label: string; order: number } | null {
  const fixed: Record<string, [string, string, number]> = {
    BOTTOMPASTE: ['B.Paste', 'Bottom Paste', 120],
    BOTTOMOVERLAY: ['B.Silkscreen', 'Bottom Overlay', 130],
    BOTTOMSOLDER: ['B.Mask', 'Bottom Solder', 140],
    BOTTOM: ['B.Cu', 'Bottom Layer', 200],
    TOP: ['F.Cu', 'Top Layer', 500],
    MULTILAYER: ['Multi-Layer', 'Multi-Layer', 550],
    TOPSOLDER: ['F.Mask', 'Top Solder', 600],
    TOPPASTE: ['F.Paste', 'Top Paste', 610],
    TOPOVERLAY: ['F.Silkscreen', 'Top Overlay', 620],
    KEEPOUT: ['Keep-Out', 'Keep-Out Layer', 690],
    DRILLGUIDE: ['Drill Guide', 'Drill Guide', 760],
    DRILLDRAWING: ['Drill Drawing', 'Drill Drawing', 770]
  }
  const f = fixed[layer]
  if (f) return { name: f[0], label: f[1], order: f[2] }
  let m = /^MID(\d+)$/.exec(layer)
  if (m) return { name: `In${m[1]}.Cu`, label: `Mid-Layer ${m[1]}`, order: 400 - Number(m[1]) }
  m = /^(?:PLANE|INTERNALPLANE)(\d+)$/.exec(layer)
  if (m) return { name: `Plane${m[1]}.Cu`, label: `Internal Plane ${m[1]}`, order: 300 - Number(m[1]) }
  m = /^MECHANICAL(\d+)$/.exec(layer)
  if (m) return { name: `Mechanical ${m[1]}`, label: `Mechanical ${m[1]}`, order: 700 + Number(m[1]) / 100 }
  return null
}

/** The board's own names for its layers (e.g. "Assembly Top" for Mechanical 13). */
function stackNames(A: Altium, doc: PcbDocument): Map<string, string> {
  const names = new Map<string, string>()
  let entries: ReturnType<Altium['getAltiumPcbDocumentLayerStackEntries']> = []
  try {
    entries = A.getAltiumPcbDocumentLayerStackEntries(doc)
  } catch {
    return names
  }
  const rank = { legacy: 1, v7: 2, v8: 3 } as Record<string, number>
  const best = new Map<string, number>()
  for (const e of entries) {
    const layer = A.getAltiumPcbSystemLayerNameFromId(e.layerId ?? e.index)
    const label = e.name?.trim()
    if (!layer || !label) continue
    const r = rank[e.source] ?? 0
    if ((best.get(layer) ?? -1) >= r) continue
    best.set(layer, r)
    names.set(layer, label)
  }
  return names
}

/** A record's field as a length in mil ("12.5mil", "0.3mm" or a bare mil number). */
function mils(v: string | undefined): number {
  if (!v) return NaN
  const m = /^\s*(-?[\d.]+(?:e[-+]?\d+)?)\s*(mil|mm|in)?\s*$/i.exec(v)
  if (!m) return NaN
  const k = { mil: 1, mm: 1 / MIL, in: 1000 }[(m[2] ?? 'mil').toLowerCase() as 'mil' | 'mm' | 'in']
  return Number(m[1]) * k
}

function drawBoard(A: Altium, doc: PcbDocument, name: string): EdaDocument | null {
  const aliases = A.getAltiumPcbLayerAliasMap(safe(() => A.getAltiumPcbDocumentLayerStackEntries(doc), []))
  const own = stackNames(A, doc)

  // The layers anything is drawn on; how far the drawing reaches, if the board has no outline.
  const used = new Set<string>()
  const reach = emptyBox()
  for (const r of doc.records) {
    const raw = r.getCaseInsensitive('LAYER')?.trim()
    if (raw && raw.toUpperCase() !== 'UNKNOWN') used.add(A.getAltiumPcbLayerAliasKey(raw, aliases))
    for (const [kx, ky] of [['X', 'Y'], ['X1', 'Y1'], ['X2', 'Y2']]) {
      const x = mils(r.getCaseInsensitive(kx))
      const y = mils(r.getCaseInsensitive(ky))
      if (Number.isFinite(x) && Number.isFinite(y) && Math.abs(x) < REACH && Math.abs(y) < REACH) grow(reach, x * MIL, -y * MIL)
    }
  }
  // Pads make solder mask openings even when nothing else is drawn on the mask layers.
  if (doc.records.some((r) => r.recordKind === 'Pad')) used.add('TOPSOLDER').add('BOTTOMSOLDER')

  // The board's outline frames it.
  const outline = safe(() => doc.boardGeometry.outline.points, [] as { x: number; y: number }[])
  const frame = emptyBox()
  for (const p of outline) grow(frame, p.x * MIL, -p.y * MIL)
  // The page: the board and its parts (stray records far off it don't stretch it); else everything.
  const parts = boardParts(doc)
  const all = emptyBox()
  if (!isEmpty(frame)) {
    grow(all, frame.x0, frame.y0)
    grow(all, frame.x1, frame.y1)
    for (const p of parts) if (Math.abs(p.x) < REACH * MIL && Math.abs(p.y) < REACH * MIL) grow(all, p.x, p.y)
  } else Object.assign(all, reach)
  if (isEmpty(all)) return null
  const { head, page } = pageOf(all)

  const viewBox = { x: -REACH, y: -REACH, width: 2 * REACH, height: 2 * REACH }
  const common = { viewBox, margin: 0, width: 2 * REACH, height: 2 * REACH, backgroundColor: 'none', showBoardOutline: false }
  const layers: (KicadLayer & { order: number })[] = []
  for (const layer of used) {
    const k = kicadLayer(layer)
    if (!k) continue
    const body = inner(safe(() => A.serializeAltiumPcbLayerToSvg(doc, layer, common), ''))
    if (!drawsSomething(body)) continue
    const svg = layerSvg(head, body, MIL)
    layers.push({ name: k.name, label: own.get(layer) ?? k.label, colour: mainColour(body), hash: hash(svg), svg, order: k.order })
  }
  if (outline.length >= 3) {
    // The outline alone (no layer's records), as an edge line instead of a filled board.
    const drawn = safe(() => A.serializeAltiumPcbToSvg(doc, { ...common, showBoardOutline: true, layers: ['DIFFSTATION-NO-LAYER'] }), '')
    const body = inner(drawn).replace(/<(polygon|path) data-record="BoardOutline"([^>]*)\/>/g, (_m, tag: string, rest: string) =>
      `<${tag} data-record="BoardOutline"${rest.replace(/\sfill="[^"]*"/, ' fill="none"').replace(/\sstroke="[^"]*"/, ' stroke="#d0d2cd"').replace(/\sstroke-width="[^"]*"/, ' stroke-width="5"')}/>`
    )
    if (drawsSomething(body)) {
      const svg = layerSvg(head, body, MIL)
      layers.push({ name: 'Edge.Cuts', label: 'Board Outline', colour: '#d0d2cd', hash: hash(svg), svg, order: 900 })
    }
  }
  if (!layers.length) return null
  layers.sort((p, q) => p.order - q.order)

  return {
    id: 'board',
    name,
    kind: 'pcb',
    page,
    bounds: isEmpty(frame) ? box(all) : box(frame),
    layers: layers.map(({ order: _order, ...l }) => l),
    parts
  }
}

function boardParts(doc: PcbDocument): EdaPart[] {
  const parts: EdaPart[] = []
  doc.components.forEach((c, i) => {
    const pos = safe(() => c.position, undefined)
    const ref = clean(c.designator) || clean(c.getCaseInsensitive('SOURCEDESIGNATOR')) || `${clean(c.footprint) || 'Part'} #${i + 1}`
    parts.push({
      ref,
      value: clean(c.comment),
      footprint: clean(c.footprint),
      x: pos ? pos.x * MIL : 0,
      y: pos ? -pos.y * MIL : 0,
      rot: safe(() => c.rotation, 0) || 0,
      side: safe(() => (c.side === 'unknown' ? null : c.side), null)
    })
  })
  return parts
}

// ---------------------------------------------------------------- sheets

/** A schematic unit (10 mil) in mm. */
const SCH = 0.254

function drawSheet(A: Altium, doc: SchDocument, name: string): EdaDocument {
  // The sheet's paper, as altiumts frames it by default: it draws from (0, 0) at the bottom left.
  const plain = A.serializeAltiumSheetToSvg(doc, { margin: 0, backgroundColor: 'none' })
  const vb = /viewBox="([-\d.]+) ([-\d.]+) ([\d.]+) ([\d.]+)"/.exec(plain)
  const paperW = vb ? Number(vb[3]) : 1100
  const paperH = vb ? Number(vb[4]) : 850
  const all: MmBox = { x0: 0, y0: -paperH * SCH, x1: paperW * SCH, y1: 0 }
  const { head, page } = pageOf(all)

  // Everything, off the paper too, at a place that doesn't depend on the paper's size.
  const body = inner(
    A.serializeAltiumSheetToSvg(doc, {
      viewBox: { x: -REACH, y: -REACH, width: 2 * REACH, height: 2 * REACH },
      margin: 0,
      width: 2 * REACH,
      height: 2 * REACH,
      backgroundColor: 'none',
      documentName: `${name}.SchDoc`
    })
  )
  // The border's paper is see-through: the viewer gives the backdrop, and the overlay counts anything
  // opaque as drawn (a filled paper would make the whole sheet "drawn" in both versions).
  const svg = layerSvg(head, body.replace(/(<g data-record="SheetBorder"[^>]*?)\sfill="[^"]*"/g, '$1 fill="none"'), SCH)
  return {
    id: 'sheet',
    name,
    kind: 'sch',
    page,
    bounds: box(all),
    layers: [{ name: 'Sheet', label: 'Sheet', colour: null, hash: hash(svg), svg }],
    parts: sheetParts(doc)
  }
}

/** A schematic coordinate (whole units plus a 1/100000 fraction) in units. */
function schUnits(r: Record_, key: string): number {
  const whole = Number(r.getCaseInsensitive(key) ?? 0)
  const frac = Number(r.getCaseInsensitive(`${key}_FRAC`) ?? 0)
  return whole + frac / 100_000
}

function sheetParts(doc: SchDocument): EdaPart[] {
  const parts: EdaPart[] = []
  doc.components.forEach((c, i) => {
    const owned = safe(() => doc.getOwnedRecords(c), [] as Record_[])
    const rec = (id: string) => owned.filter((r) => r.getCaseInsensitive('RECORD') === id)
    const designator = clean(rec('34')[0]?.getCaseInsensitive('TEXT')) || clean(c.designator)
    const param = (name: string) => clean(rec('41').find((r) => r.getCaseInsensitive('NAME')?.toLowerCase() === name.toLowerCase())?.getCaseInsensitive('TEXT'))
    let comment = param('Comment') || clean(c.comment)
    // "=Value": the text of another of the part's parameters.
    if (comment.startsWith('=')) comment = param(comment.slice(1)) || comment
    comment ||= clean(c.libraryReference)
    const footprint = clean(
      owned
        .flatMap((r) => (r.getCaseInsensitive('RECORD') === '44' ? safe(() => doc.getOwnedRecords(r), [] as Record_[]) : [r]))
        .find((r) => r.getCaseInsensitive('RECORD') === '45' && r.getCaseInsensitive('MODELTYPE')?.toUpperCase() === 'PCBLIB' && r.getCaseInsensitive('ISCURRENT')?.toUpperCase() === 'T')
        ?.getCaseInsensitive('MODELNAME')
    )
    // A part of a multi-part component (U1A, U1B…): Altium counts one more part than there are.
    const count = Number(c.getCaseInsensitive('PARTCOUNT') ?? 0)
    const which = Number(c.getCaseInsensitive('CURRENTPARTID') ?? 0)
    const letter = count > 2 && which >= 1 && which <= 26 ? String.fromCharCode(64 + which) : ''
    parts.push({
      ref: designator && !designator.includes('?') ? designator + letter : `${comment || 'Part'} #${i + 1}`,
      value: comment,
      footprint,
      x: schUnits(c, 'LOCATION.X') * SCH,
      y: -schUnits(c, 'LOCATION.Y') * SCH,
      rot: (Number(c.getCaseInsensitive('ORIENTATION') ?? 0) % 4) * 90,
      side: null
    })
  })
  return parts
}

// ---------------------------------------------------------------- little helpers

function box(b: MmBox): { x: number; y: number; w: number; h: number } {
  return { x: b.x0, y: b.y0, w: b.x1 - b.x0, h: b.y1 - b.y0 }
}

function clean(s: string | undefined | null): string {
  return (s ?? '').replace(/\s+/g, ' ').trim()
}

function safe<T>(f: () => T, fallback: T): T {
  try {
    return f()
  } catch {
    return fallback
  }
}
