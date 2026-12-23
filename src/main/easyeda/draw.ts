// Drawing an EasyEDA document as SVG, one picture per layer, in millimetres on one page for every
// layer and every version (so the viewer can stack layers and lay versions over each other).
// Shapes are given in the file's own units with a matrix that takes them to millimetres.
import { createHash } from 'node:crypto'
import type { EdaDocument, EdaPart, KicadLayer } from '../../shared/api'

/** x' = a·x + c·y + e, y' = b·x + d·y + f (SVG's order). Always a similarity: same scale both ways. */
export class Mat {
  constructor(
    readonly a: number,
    readonly b: number,
    readonly c: number,
    readonly d: number,
    readonly e: number,
    readonly f: number
  ) {}
  static scale(sx: number, sy = sx): Mat {
    return new Mat(sx, 0, 0, sy, 0, 0)
  }
  static translate(x: number, y: number): Mat {
    return new Mat(1, 0, 0, 1, x, y)
  }
  /** Turned by `deg`, counter-clockwise in a y-up system (clockwise on a y-down page). */
  static rotate(deg: number): Mat {
    const r = (deg * Math.PI) / 180
    // Whole quarter turns exactly, so straight lines stay straight.
    const q = Math.round(deg / 90)
    const exact = Math.abs(deg - q * 90) < 1e-9
    const cos = exact ? [1, 0, -1, 0][((q % 4) + 4) % 4] : Math.cos(r)
    const sin = exact ? [0, 1, 0, -1][((q % 4) + 4) % 4] : Math.sin(r)
    return new Mat(cos, sin, -sin, cos, 0, 0)
  }
  /** This, then `m`. */
  then(m: Mat): Mat {
    return new Mat(
      m.a * this.a + m.c * this.b,
      m.b * this.a + m.d * this.b,
      m.a * this.c + m.c * this.d,
      m.b * this.c + m.d * this.d,
      m.a * this.e + m.c * this.f + m.e,
      m.b * this.e + m.d * this.f + m.f
    )
  }
  x(x: number, y: number): number {
    return this.a * x + this.c * y + this.e
  }
  y(x: number, y: number): number {
    return this.b * x + this.d * y + this.f
  }
  get scale(): number {
    return Math.sqrt(Math.abs(this.a * this.d - this.b * this.c))
  }
  get mirrored(): boolean {
    return this.a * this.d - this.b * this.c < 0
  }
  /** Which way a direction at `deg` (in the file) points on the page, in degrees (SVG's way). */
  angle(deg: number): number {
    const r = (deg * Math.PI) / 180
    return (Math.atan2(this.b * Math.cos(r) + this.d * Math.sin(r), this.a * Math.cos(r) + this.c * Math.sin(r)) * 180) / Math.PI
  }
  toString(): string {
    return `matrix(${[this.a, this.b, this.c, this.d, this.e, this.f].map(n).join(' ')})`
  }
}

/** A short number for the SVG. */
const n = (v: number) => String(Math.round(v * 10_000) / 10_000)
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

class Box {
  x0 = Infinity
  y0 = Infinity
  x1 = -Infinity
  y1 = -Infinity
  add(x: number, y: number, r = 0): void {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    if (x - r < this.x0) this.x0 = x - r
    if (y - r < this.y0) this.y0 = y - r
    if (x + r > this.x1) this.x1 = x + r
    if (y + r > this.y1) this.y1 = y + r
  }
  merge(b: Box): void {
    if (b.empty) return
    this.add(b.x0, b.y0)
    this.add(b.x1, b.y1)
  }
  get empty(): boolean {
    return !(this.x1 >= this.x0 && this.y1 >= this.y0)
  }
}

/** The points an SVG path passes through (and its arcs' and curves' control points: near enough for a frame). */
export function pathPoints(d: string): number[] {
  const tokens = d.match(/[A-Za-z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? []
  const out: number[] = []
  let cmd = ''
  let x = 0
  let y = 0
  let sx = 0
  let sy = 0
  let i = 0
  const num = () => Number(tokens[i++])
  const isNum = () => i < tokens.length && !/^[A-Za-z]$/.test(tokens[i])
  while (i < tokens.length) {
    if (/^[A-Za-z]$/.test(tokens[i])) cmd = tokens[i++]
    else if (!cmd) {
      i++
      continue
    }
    const rel = cmd === cmd.toLowerCase()
    const C = cmd.toUpperCase()
    if (C === 'Z') {
      x = sx
      y = sy
      continue
    }
    const per = { M: 2, L: 2, T: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, A: 7 }[C]
    if (!per) {
      i++
      continue
    }
    let first = true
    while (isNum()) {
      const v: number[] = []
      for (let k = 0; k < per && isNum(); k++) v.push(num())
      if (v.length < per) break
      if (C === 'H') x = rel ? x + v[0] : v[0]
      else if (C === 'V') y = rel ? y + v[0] : v[0]
      else if (C === 'A') {
        x = rel ? x + v[5] : v[5]
        y = rel ? y + v[6] : v[6]
      } else {
        for (let k = 0; k + 1 < per - 2; k += 2) out.push(rel ? x + v[k] : v[k], rel ? y + v[k + 1] : v[k + 1])
        x = rel ? x + v[per - 2] : v[per - 2]
        y = rel ? y + v[per - 1] : v[per - 1]
      }
      out.push(x, y)
      if (C === 'M' && first) {
        sx = x
        sy = y
      }
      first = false
      // More pairs after M are lines.
      if (C === 'M') cmd = rel ? 'l' : 'L'
    }
  }
  return out
}

export interface Style {
  /** Line width in the file's units (0: no line). */
  w?: number
  colour: string
  fill?: boolean
  /** Fill colour, when not the line's. */
  fillColour?: string
  /** Filled shapes with holes (copper pours). */
  evenOdd?: boolean
  dash?: boolean
  opacity?: number
}

export interface TextStyle {
  /** Letter height in the file's units. */
  size: number
  colour: string
  /** In the file, degrees. */
  rot?: number
  anchor?: 'start' | 'middle' | 'end'
  baseline?: 'alphabetic' | 'middle' | 'hanging'
  font?: string
  bold?: boolean
  /** Shown mirrored (text on the bottom of a board). */
  mirror?: boolean
}

interface LayerInfo {
  label: string
  colour: string | null
}

/** One document (a sheet or a board) being drawn. */
export class Drawing {
  private layers = new Map<string, { parts: string[]; box: Box }>()
  private holes: string[] = []
  private all = new Box()
  readonly parts: EdaPart[] = []
  private info = new Map<string, LayerInfo>()

  /** Name and colour for a layer's button (the first one given wins). */
  describe(layer: string, label: string, colour: string | null): void {
    if (!this.info.has(layer)) this.info.set(layer, { label, colour })
  }

  private buf(layer: string) {
    let b = this.layers.get(layer)
    if (!b) {
      b = { parts: [], box: new Box() }
      this.layers.set(layer, b)
    }
    return b
  }

  private paint(s: Style, m: Mat): string {
    const w = (s.w ?? 0) * m.scale
    const stroke = w > 0 ? ` stroke="${s.colour}" stroke-width="${n(w)}"${s.dash ? ` stroke-dasharray="${n(w * 4)} ${n(w * 3)}"` : ''}` : ''
    const fill = s.fill ? ` fill="${s.fillColour ?? s.colour}"${s.evenOdd ? ' fill-rule="evenodd"' : ''}` : ''
    return `${stroke}${fill}${s.opacity !== undefined && s.opacity < 1 ? ` opacity="${n(s.opacity)}"` : ''}`
  }

  private mark(layer: string, x: number, y: number, r = 0): void {
    this.buf(layer).box.add(x, y, r)
  }

  /** A line through `pts` (x, y, x, y, …), or a polygon. */
  poly(layer: string, m: Mat, pts: number[], s: Style & { closed?: boolean }): void {
    if (pts.length < 4) return
    const out: string[] = []
    const r = ((s.w ?? 0) * m.scale) / 2
    for (let i = 0; i + 1 < pts.length; i += 2) {
      const x = m.x(pts[i], pts[i + 1])
      const y = m.y(pts[i], pts[i + 1])
      out.push(`${n(x)},${n(y)}`)
      this.mark(layer, x, y, r)
    }
    const tag = s.closed || s.fill ? 'polygon' : 'polyline'
    this.buf(layer).parts.push(`<${tag} points="${out.join(' ')}"${this.paint(s, m)}/>`)
  }

  circle(layer: string, m: Mat, cx: number, cy: number, r: number, s: Style): void {
    const x = m.x(cx, cy)
    const y = m.y(cx, cy)
    const rr = r * m.scale
    if (!(rr > 0)) return
    this.mark(layer, x, y, rr + ((s.w ?? 0) * m.scale) / 2)
    this.buf(layer).parts.push(`<circle cx="${n(x)}" cy="${n(y)}" r="${n(rr)}"${this.paint(s, m)}/>`)
  }

  ellipse(layer: string, m: Mat, cx: number, cy: number, rx: number, ry: number, s: Style): void {
    if (Math.abs(rx - ry) < 1e-9) return this.circle(layer, m, cx, cy, rx, s)
    const w = s.w ?? 0
    for (const [px, py] of [
      [cx - rx, cy - ry],
      [cx + rx, cy + ry]
    ])
      this.mark(layer, m.x(px, py), m.y(px, py), (w * m.scale) / 2)
    this.buf(layer).parts.push(`<ellipse transform="${m}" cx="${n(cx)}" cy="${n(cy)}" rx="${n(rx)}" ry="${n(ry)}"${this.paint({ ...s, w }, Mat.scale(1))}/>`)
  }

  /** An SVG path in the file's units. */
  path(layer: string, m: Mat, d: string, s: Style): void {
    const pts = pathPoints(d)
    if (pts.length < 2) return
    const r = ((s.w ?? 0) * m.scale) / 2
    for (let i = 0; i + 1 < pts.length; i += 2) this.mark(layer, m.x(pts[i], pts[i + 1]), m.y(pts[i], pts[i + 1]), r)
    // The line width in the file's units: the transform scales it with the rest.
    this.buf(layer).parts.push(`<path transform="${m}" d="${esc(d.trim())}"${this.paint(s, Mat.scale(1))}/>`)
  }

  text(layer: string, m: Mat, x: number, y: number, str: string, t: TextStyle): void {
    if (!str.trim()) return
    const px = m.x(x, y)
    const py = m.y(x, y)
    const size = t.size * m.scale
    if (!(size > 0)) return
    // Readable on the page: the direction the text runs in, without the drawing's own mirroring.
    let angle = m.angle(t.rot ?? 0)
    angle = ((angle % 360) + 360) % 360
    const lines = str.replace(/\r/g, '').split('\n')
    const est = Math.max(...lines.map((l) => l.length)) * size * 0.6
    const off = t.anchor === 'middle' ? est / 2 : t.anchor === 'end' ? est : 0
    // A rough frame for the text: enough to keep it on the page.
    const rad = (angle * Math.PI) / 180
    for (const [dx, dy] of [
      [-off, -size],
      [est - off, -size],
      [-off, size * lines.length],
      [est - off, size * lines.length]
    ])
      this.mark(layer, px + dx * Math.cos(rad) - dy * Math.sin(rad), py + dx * Math.sin(rad) + dy * Math.cos(rad))
    const baseline = t.baseline === 'middle' ? ' dominant-baseline="central"' : t.baseline === 'hanging' ? ' dominant-baseline="hanging"' : ''
    const tf = `translate(${n(px)} ${n(py)})${angle ? ` rotate(${n(angle)})` : ''}${t.mirror ? ' scale(-1 1)' : ''}`
    const body =
      lines.length === 1
        ? esc(lines[0])
        : lines.map((l, i) => `<tspan x="0" dy="${i === 0 ? 0 : n(size * 1.2)}">${esc(l)}</tspan>`).join('')
    this.buf(layer).parts.push(
      `<text transform="${tf}" font-size="${n(size)}" font-family="${esc(t.font && t.font !== 'default' ? `${t.font}, sans-serif` : 'sans-serif')}" fill="${t.colour}" stroke="none"${t.anchor && t.anchor !== 'start' ? ` text-anchor="${t.anchor}"` : ''}${baseline}${t.bold ? ' font-weight="bold"' : ''}>${body}</text>`
    )
  }

  /** A drilled hole: cut out of every copper layer. */
  hole(m: Mat, cx: number, cy: number, r: number): void {
    const rr = r * m.scale
    if (rr > 0) this.holes.push(`<circle cx="${n(m.x(cx, cy))}" cy="${n(m.y(cx, cy))}" r="${n(rr)}"/>`)
  }

  /** A slot: a hole `len` long (end to end) and `2r` wide, along `deg`. */
  slot(m: Mat, cx: number, cy: number, r: number, len: number, deg: number): void {
    const half = Math.max(0, len / 2 - r)
    if (half <= 0) return this.hole(m, cx, cy, r)
    const t = (deg * Math.PI) / 180
    const dx = Math.cos(t) * half
    const dy = Math.sin(t) * half
    this.holes.push(
      `<line x1="${n(m.x(cx - dx, cy - dy))}" y1="${n(m.y(cx - dx, cy - dy))}" x2="${n(m.x(cx + dx, cy + dy))}" y2="${n(m.y(cx + dx, cy + dy))}" stroke-width="${n(2 * r * m.scale)}" stroke="#000" stroke-linecap="round"/>`
    )
  }

  /** A layer only parts on the bottom use: named after its top twin ("Top X" → "Bottom X"). */
  private mirrorInfo(key: string): LayerInfo | undefined {
    const twin = this.info.get(otherSide(key))
    if (!twin || otherSide(key) === key) return undefined
    const label = /^Top/i.test(twin.label) ? twin.label.replace(/^Top/i, 'Bottom') : /^Bottom/i.test(twin.label) ? twin.label.replace(/^Bottom/i, 'Top') : `${twin.label} (${key.startsWith('B.') ? 'bottom' : 'top'})`
    return { label, colour: twin.colour }
  }

  /** Has this layer anything on it yet? */
  has(layer: string): boolean {
    return !!this.layers.get(layer)?.parts.length
  }

  /** The finished document: one picture per layer, bottom of the stack first. */
  finish(id: string, name: string, kind: 'sch' | 'pcb', order: (layer: string) => number, outline: string | null): EdaDocument | null {
    const used = [...this.layers.entries()].filter(([, b]) => b.parts.length)
    if (!used.length) return null
    for (const [, b] of used) this.all.merge(b.box)
    const out = this.layers.get(outline ?? '')
    const frame = out && !out.box.empty ? out.box : this.all
    // Everything on one page, with a margin: every layer's picture covers it.
    const pad = Math.max(2, 0.03 * Math.max(this.all.x1 - this.all.x0, this.all.y1 - this.all.y0))
    const x = this.all.x0 - pad
    const y = this.all.y0 - pad
    const w = this.all.x1 - this.all.x0 + 2 * pad
    const h = this.all.y1 - this.all.y0 + 2 * pad
    const head = `<svg xmlns="http://www.w3.org/2000/svg" width="${n(w)}mm" height="${n(h)}mm" viewBox="${n(x)} ${n(y)} ${n(w)} ${n(h)}">`
    const mask = this.holes.length
      ? `<defs><mask id="holes" maskUnits="userSpaceOnUse" x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}"><rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" fill="#fff"/><g fill="#000">${this.holes.join('')}</g></mask></defs>`
      : ''
    const layers: KicadLayer[] = used
      .sort((p, q) => order(p[0]) - order(q[0]))
      .map(([key, b]) => {
        const cut = mask && key.endsWith('.Cu')
        const body = `<g fill="none" stroke-linecap="round" stroke-linejoin="round"${cut ? ' mask="url(#holes)"' : ''}>${b.parts.join('')}</g>`
        const svg = `${head}${cut ? mask : ''}${body}</svg>`
        const info = this.info.get(key) ?? this.mirrorInfo(key)
        return { name: key, label: info?.label ?? key, colour: info?.colour ?? null, hash: createHash('sha1').update(svg).digest('hex'), svg }
      })
    return {
      id,
      name,
      kind,
      page: { w, h },
      bounds: kind === 'pcb' ? { x: frame.x0, y: frame.y0, w: frame.x1 - frame.x0, h: frame.y1 - frame.y0 } : { x: this.all.x0, y: this.all.y0, w: this.all.x1 - this.all.x0, h: this.all.y1 - this.all.y0 },
      layers,
      parts: this.parts
    }
  }
}

/** Board layers bottom of the stack first (KiCad's names, which the viewer knows). */
export function boardOrder(name: string): number {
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
  return order[name] ?? 750
}

/** The layer on the other side of the board (a part placed on the bottom). */
export function otherSide(layer: string): string {
  if (layer.startsWith('F.')) return `B.${layer.slice(2)}`
  if (layer.startsWith('B.')) return `F.${layer.slice(2)}`
  return layer
}
