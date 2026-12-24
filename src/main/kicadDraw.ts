// Drawing KiCad schematics and boards: KiCanvas's reader and painters (src/main/kicanvas, MIT) draw
// each version, and ShapeRenderer keeps the shapes so they can be written out as SVG. Boards come out
// one SVG per layer, all on the board's page (millimetres, as in the file), so the viewer can stack
// and switch layers and lay versions over each other. Loaded by kicad.ts the first time it's needed.
import { legacyToKicadSch, parseLibrary } from './kicadLegacy'
import { createHash } from 'node:crypto'
import type { KicadLayer, KicadRender } from '../shared/api'
import { hexOf, shapesBounds, shapesSvg, ShapeRenderer, type ShapeLayer } from './kicanvasSvg'
import type { Shape } from './kicanvas/graphics/shapes'
import { KicadPCB } from './kicanvas/kicad/board'
import { DrawingSheet } from './kicanvas/kicad/drawing-sheet'
import { KicadSch } from './kicanvas/kicad/schematic'
import theme from './kicanvas/kicanvas/themes/kicad-default'
import { BoardPainter } from './kicanvas/viewers/board/painter'
import { LayerSet as BoardLayers } from './kicanvas/viewers/board/layers'
import { DrawingSheetPainter } from './kicanvas/viewers/drawing-sheet/painter'
import { SchematicPainter } from './kicanvas/viewers/schematic/painter'
import { LayerSet as SchematicLayers } from './kicanvas/viewers/schematic/layers'
import type { ViewLayerSet } from './kicanvas/viewers/base/view-layers'

/** KiCad 5 layer names (still what the files say), as KiCad shows them now. */
const RENAMED: Record<string, string> = {
  'F.SilkS': 'F.Silkscreen',
  'B.SilkS': 'B.Silkscreen',
  'F.CrtYd': 'F.Courtyard',
  'B.CrtYd': 'B.Courtyard',
  'Dwgs.User': 'User.Drawings',
  'Cmts.User': 'User.Comments'
}

/** Layers worth showing, bottom of the stack first (the viewer draws them in this order). */
function stackOrder(name: string): number | null {
  const inner = /^In(\d+)\.Cu$/.exec(name)
  if (inner) return 400 - Number(inner[1])
  const order: Record<string, number> = {
    'B.Fab': 100,
    'B.Courtyard': 110,
    'B.Paste': 120,
    'B.Silkscreen': 130,
    'B.Mask': 140,
    'B.Cu': 200,
    'F.Cu': 500,
    'F.Mask': 600,
    'F.Paste': 610,
    'F.Silkscreen': 620,
    'F.Courtyard': 630,
    'F.Fab': 640,
    'User.Drawings': 700,
    'User.Comments': 710,
    'Edge.Cuts': 800
  }
  return order[name] ?? null
}

const fingerprint = (svg: string) => createHash('sha1').update(svg).digest('hex')
const shapesOf = (set: ViewLayerSet, name: string): Shape[] => (set.by_name(name)?.graphics as ShapeLayer | undefined)?.shapes ?? []

type Box = { x: number; y: number; w: number; h: number }
const union = (boxes: (Box | null)[]): Box | null => {
  const all = boxes.filter((b): b is Box => !!b)
  if (!all.length) return null
  const x = Math.min(...all.map((b) => b.x))
  const y = Math.min(...all.map((b) => b.y))
  return { x, y, w: Math.max(...all.map((b) => b.x + b.w)) - x, h: Math.max(...all.map((b) => b.y + b.h)) - y }
}

const svgHead = (page: { w: number; h: number }) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${page.w}mm" height="${page.h}mm" viewBox="0 0 ${page.w} ${page.h}">`

/** A board: one picture per physical layer, made of KiCanvas's layers for it. */
function drawBoard(text: string, name: string): Extract<KicadRender, { status: 'ok' }> | { status: 'error'; message: string } {
  const pcb = new KicadPCB(name, text)
  const gfx = new ShapeRenderer()
  const set = new BoardLayers(pcb, theme.board)
  new BoardPainter(gfx, set, theme.board).paint(pcb)
  const page = { w: pcb.paper?.width ?? 297, h: pcb.paper?.height ?? 210 }

  // Drill holes are cut out of copper (only): elsewhere they'd mark every layer changed when a part moves.
  const holes = [':Pad:Holes', ':NonPlatedHoles', ':Via:Holes']
  const layers: (KicadLayer & { order: number })[] = []
  let bounds: Box | null = null
  const seen = new Set<string>()
  for (const l of pcb.layers) {
    const shown = RENAMED[l.canonical_name] ?? l.canonical_name
    const order = stackOrder(shown)
    if (order === null || seen.has(shown)) continue
    seen.add(shown)
    const copper = shown.endsWith('.Cu')
    const parts = copper
      ? [
          `:${l.canonical_name}:Zones`,
          l.canonical_name,
          `:${l.canonical_name}:BBViaHoleWalls`,
          ':Via:HoleWalls',
          ':Pad:HoleWalls',
          ...(shown === 'F.Cu' ? [':Pads:Front'] : shown === 'B.Cu' ? [':Pads:Back'] : [])
        ]
      : [l.canonical_name]
    const shapes = parts.flatMap((p) => shapesOf(set, p))
    const colour = hexOf(set.by_name(l.canonical_name)?.color)
    let body = shapesSvg(shapes, colour)
    if (copper) {
      const cut = [...holes, `:${l.canonical_name}:BBViaHoles`].flatMap((p) => shapesOf(set, p))
      if (cut.length && body) {
        const id = `holes-${shown.replace(/\W/g, '')}`
        body =
          `<defs><mask id="${id}" maskUnits="userSpaceOnUse" x="-10000" y="-10000" width="20000" height="20000">` +
          `<rect x="-10000" y="-10000" width="20000" height="20000" fill="#fff"/>${shapesSvg(cut, '#000')}</mask></defs>` +
          `<g mask="url(#${id})">${body}</g>`
      }
    }
    if (shown === 'Edge.Cuts') bounds = shapesBounds(shapes)
    const svg = `${svgHead(page)}${body}</svg>`
    const label = l.user_name && l.user_name !== shown && l.user_name !== l.canonical_name ? `${shown} (${l.user_name})` : shown
    layers.push({ name: shown, label, colour, hash: fingerprint(svg), svg, order })
  }
  if (!layers.length) return { status: 'error', message: 'This board has no layers to draw.' }
  // No outline: frame what's drawn on any layer.
  bounds ??= union([...set.in_order()].map((l) => shapesBounds((l.graphics as ShapeLayer | undefined)?.shapes ?? [])))
  layers.sort((a, b) => a.order - b.order)
  return {
    status: 'ok',
    kind: 'pcb',
    size: text.length,
    page,
    bounds,
    layers: layers.map(({ order: _, ...l }) => l)
  }
}

/** A schematic sheet: one picture, with the drawing sheet (frame and title block) as KiCad plots it. */
function drawSchematic(text: string, name: string): Extract<KicadRender, { status: 'ok' }> {
  const sch = new KicadSch(name, text)
  const gfx = new ShapeRenderer()
  gfx.state.fill = theme.schematic.note
  gfx.state.stroke = theme.schematic.note
  gfx.state.stroke_width = 0.1524
  const set = new SchematicLayers(theme.schematic)
  new SchematicPainter(gfx, set, theme.schematic).paint(sch)
  const sheet = DrawingSheet.default()
  sheet.document = sch
  new DrawingSheetPainter(gfx, set, theme.schematic).paint(sheet)
  const page = { w: sch.paper?.width ?? 297, h: sch.paper?.height ?? 210 }
  // Bottom first; the boxes used for picking things aren't drawn.
  const body = [...set.in_order()]
    .reverse()
    .filter((l) => l.name !== ':Interactive')
    .map((l) => shapesSvg((l.graphics as ShapeLayer | undefined)?.shapes ?? []))
    .join('')
  const svg = `${svgHead(page)}${body}</svg>`
  return { status: 'ok', kind: 'sch', size: text.length, page, bounds: null, layers: [{ name: 'Sheet', label: 'Sheet', colour: null, hash: fingerprint(svg), svg }] }
}

/**
 * Draw a .kicad_sch, .kicad_pcb or KiCad 4–5 .sch's text (`name` is its file name: it says which).
 * An old .sch is drawn with its symbols from `libraries`, the texts of its symbol libraries (its
 * project's cache first).
 */
export function drawKicad(text: string, name: string, libraries: string[] = []): KicadRender {
  try {
    if (/\.sch$/i.test(name)) return drawSchematic(legacyToKicadSch(text, libraries.map(parseLibrary)), name)
    return /\.kicad_sch$/i.test(name) ? drawSchematic(text, name) : drawBoard(text, name)
  } catch (e) {
    return { status: 'error', message: `Couldn’t read this file: ${e instanceof Error ? e.message : String(e)}` }
  }
}
