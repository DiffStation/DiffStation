// A KiCanvas renderer that keeps what the painters draw as shapes (in the document's millimetres,
// with every transform applied), so they can be written out as SVG: one picture per layer.
import type { Color } from './kicanvas/base/color'
import type { Angle, Matrix3, Vec2 } from './kicanvas/base/math'
import { RenderLayer, Renderer } from './kicanvas/graphics/renderer'
import { Circle, Polygon, Polyline, type Arc, type Shape } from './kicanvas/graphics/shapes'

export class ShapeLayer extends RenderLayer {
  shapes: Shape[] = []
  override dispose(): void {
    this.clear()
  }
  override clear(): void {
    this.shapes = []
  }
  override render(_camera: Matrix3): void {}
}

export class ShapeRenderer extends Renderer {
  #active: ShapeLayer | null = null

  constructor() {
    super(null)
  }
  override set background_color(_color: Color) {}
  override async setup(): Promise<void> {}
  override async dispose(): Promise<void> {}
  override update_canvas_size(): void {}
  override clear_canvas(): void {}
  override start_layer(name: string): void {
    this.#active = new ShapeLayer(this, name)
  }
  override end_layer(): ShapeLayer {
    return this.#active!
  }
  override get layers(): Iterable<RenderLayer> {
    return []
  }
  override circle(c: Circle | Vec2, radius?: number, color?: Color): void {
    this.#active!.shapes.push(super.prep_circle(c, radius, color))
  }
  override arc(a: Arc | Vec2, radius?: number, start?: Angle, end?: Angle, width?: number, color?: Color): void {
    // Drawn as a polyline (through line()).
    super.prep_arc(a, radius, start, end, width, color)
  }
  override line(l: Polyline | Vec2[], width?: number, color?: Color): void {
    this.#active!.shapes.push(super.prep_line(l, width, color))
  }
  override polygon(p: Polygon | Vec2[], color?: Color): void {
    this.#active!.shapes.push(super.prep_polygon(p, color))
  }
  override remove_layer(_layer: RenderLayer): void {}
}

const num = (v: number) => {
  const r = Math.round(v * 1000) / 1000
  return Object.is(r, -0) ? '0' : String(r)
}

/** #rrggbb, without the alpha (layers are drawn opaque; the viewer blends them). */
export function hexOf(c: Color | null | undefined): string {
  if (!c) return '#ffffff'
  const h = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v * 255)))
      .toString(16)
      .padStart(2, '0')
  return `#${h(c.r)}${h(c.g)}${h(c.b)}`
}

/** Hairlines (width 0) as KiCad plots them. */
const HAIRLINE = 0.05

/** SVG for shapes, in `colour` or each shape's own. */
export function shapesSvg(shapes: Iterable<Shape>, colour?: string): string {
  const out: string[] = []
  for (const s of shapes) {
    const own = (s as { color?: Color | null }).color
    // Fully transparent (a sheet's empty background, say): nothing to draw.
    if (!colour && own && own.a <= 0) continue
    const fill = colour ?? hexOf(own)
    const alpha = !colour && own && own.a < 1 ? ` opacity="${num(own.a)}"` : ''
    if (s instanceof Circle) {
      if (s.radius > 0) out.push(`<circle cx="${num(s.center.x)}" cy="${num(s.center.y)}" r="${num(s.radius)}" fill="${fill}"${alpha}/>`)
    } else if (s instanceof Polygon) {
      if (s.points.length >= 3) out.push(`<path d="M${s.points.map((p) => `${num(p.x)} ${num(p.y)}`).join('L')}Z" fill="${fill}"${alpha}/>`)
    } else if (s instanceof Polyline) {
      if (!s.points.length) continue
      const w = s.width > 0 ? s.width : HAIRLINE
      // One point: a dot.
      const pts = s.points.length === 1 ? [s.points[0]!, s.points[0]!] : s.points
      out.push(
        `<path d="M${pts.map((p) => `${num(p.x)} ${num(p.y)}`).join('L')}" fill="none" stroke="${fill}" stroke-width="${num(w)}" stroke-linecap="round" stroke-linejoin="round"${alpha}/>`
      )
    }
  }
  return out.join('')
}

/** The extent of shapes, mm; null if there are none. */
export function shapesBounds(shapes: Iterable<Shape>): { x: number; y: number; w: number; h: number } | null {
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  const add = (x: number, y: number, r: number) => {
    x0 = Math.min(x0, x - r)
    y0 = Math.min(y0, y - r)
    x1 = Math.max(x1, x + r)
    y1 = Math.max(y1, y + r)
  }
  for (const s of shapes) {
    if (s instanceof Circle) add(s.center.x, s.center.y, s.radius)
    else if (s instanceof Polygon) for (const p of s.points) add(p.x, p.y, 0)
    else if (s instanceof Polyline) for (const p of s.points) add(p.x, p.y, s.width / 2)
  }
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null
}
