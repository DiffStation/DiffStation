// The GPU side of the KiCad viewer: each layer of each version is a texture (drawn once from KiCad's
// SVG), and WebGL puts them together: stacked in KiCad's colours, or compared pixel by pixel for the
// overlay (red only before, green only after, grey unchanged). Moving, zooming and swiping only change
// where the textures go, so they stay smooth however big the board is.

/** A region of the drawing, in page millimetres. */
export interface MmRect {
  x: number
  y: number
  w: number
  h: number
}

/** A texture: a region of one layer drawn at some resolution. */
interface Tex {
  tex: WebGLTexture
  rect: MmRect
  bytes: number
}

/** Where a pane is on the canvas (device pixels, top-left origin) and how the drawing maps into it. */
export interface PaneFrame {
  x: number
  y: number
  w: number
  h: number
  /** Device pixels per mm, and where page point (0, 0) lands in the pane (device pixels). */
  scale: number
  originX: number
  originY: number
  /** Only draw between these x (device pixels, in the pane): each side of the swipe. */
  clipLeft?: number
  clipRight?: number
}

export interface LayerDraw {
  name: string
  opacity: number
  /** For the overlay: whether each version has this layer at all. */
  inBefore?: boolean
  inAfter?: boolean
}

const VERTEX = `
attribute vec2 a_unit;
uniform vec4 u_dest; // x, y, w, h in clip space
varying vec2 v_uv;
void main() {
  v_uv = a_unit;
  gl_Position = vec4(u_dest.x + a_unit.x * u_dest.z, u_dest.y - a_unit.y * u_dest.w, 0.0, 1.0);
}`

const STACK = `
precision mediump float;
varying vec2 v_uv;
uniform sampler2D u_tex;
uniform float u_opacity;
void main() {
  gl_FragColor = texture2D(u_tex, v_uv) * u_opacity; // premultiplied
}`

// Two textures of the same layer and region: before (a) and after (b). Pass 0 draws what both have
// (dim grey), pass 1 what only one has (red, green), so changes stay on top of every layer.
const OVERLAY = `
precision mediump float;
varying vec2 v_uv;
uniform sampler2D u_a;
uniform sampler2D u_b;
uniform float u_hasA;
uniform float u_hasB;
uniform int u_pass;
uniform vec3 u_same;
void main() {
  // Coverage on a square-root scale, so hairlines (less than a pixel wide when zoomed out) still show.
  float a = sqrt(texture2D(u_a, v_uv).a) * u_hasA;
  float b = sqrt(texture2D(u_b, v_uv).a) * u_hasB;
  float same = min(a, b);
  if (u_pass == 0) {
    float k = same * 0.65;
    gl_FragColor = vec4(u_same * k, k);
  } else {
    float gone = a - same;
    float added = b - same;
    float k = max(gone, added);
    vec3 c = gone > added ? vec3(0.96, 0.26, 0.26) : vec3(0.22, 0.86, 0.45);
    gl_FragColor = vec4(c * k, k);
  }
}`

function compile(gl: WebGLRenderingContext, vs: string, fs: string): WebGLProgram {
  const shader = (type: number, src: string) => {
    const s = gl.createShader(type)!
    gl.shaderSource(s, src)
    gl.compileShader(s)
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader')
    return s
  }
  const p = gl.createProgram()!
  gl.attachShader(p, shader(gl.VERTEX_SHADER, vs))
  gl.attachShader(p, shader(gl.FRAGMENT_SHADER, fs))
  gl.bindAttribLocation(p, 0, 'a_unit')
  gl.linkProgram(p)
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'program')
  return p
}

export class KicadGl {
  readonly gl: WebGLRenderingContext
  readonly maxTexture: number
  private stack: WebGLProgram
  private overlay: WebGLProgram
  private textures = new Map<string, Tex>()
  /** Texture memory in use (bytes), to let the least recently used go. */
  private bytes = 0
  private used = new Map<string, number>()
  private tick = 0
  private empty: WebGLTexture
  private quad: WebGLBuffer

  /**
   * Null without a graphics card to draw with: no WebGL, or only WebGL on the CPU (GPU acceleration off
   * in Settings, or a driver Chromium won't use). Plain pictures are the better way to draw on the CPU.
   */
  static create(canvas: HTMLCanvasElement): KicadGl | null {
    try {
      const gl = canvas.getContext('webgl', { premultipliedAlpha: true, antialias: false, alpha: true, depth: false, stencil: false, failIfMajorPerformanceCaveat: true })
      return gl ? new KicadGl(gl) : null
    } catch {
      return null
    }
  }

  private constructor(gl: WebGLRenderingContext) {
    this.gl = gl
    this.maxTexture = Math.min(4096, gl.getParameter(gl.MAX_TEXTURE_SIZE) as number)
    this.stack = compile(gl, VERTEX, STACK)
    this.overlay = compile(gl, VERTEX, OVERLAY)
    this.quad = gl.createBuffer()!
    this.bindQuad()
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    this.empty = this.makeTexture()
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4))
  }

  /** The unit square every layer is drawn with. Uploaded again each frame: some drivers lose it. */
  private bindQuad(): void {
    const gl = this.gl
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
  }

  private makeTexture(): WebGLTexture {
    const gl = this.gl
    const t = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, t)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    return t
  }

  has(key: string): boolean {
    return this.textures.has(key)
  }

  rectOf(key: string): MmRect | null {
    return this.textures.get(key)?.rect ?? null
  }

  /** Store a drawn layer region as a texture (replacing one with the same key). */
  upload(key: string, image: ImageBitmap | HTMLCanvasElement, rect: MmRect, keep: (key: string) => boolean): void {
    const gl = this.gl
    this.drop(key)
    const tex = this.makeTexture()
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image)
    const bytes = image.width * image.height * 4
    this.textures.set(key, { tex, rect, bytes })
    this.bytes += bytes
    this.used.set(key, ++this.tick)
    // No more than about 400 MB of textures: the least recently used that aren't needed go first.
    if (this.bytes > 400 * 1024 * 1024) {
      for (const [k] of [...this.used.entries()].sort((a, b) => a[1] - b[1])) {
        if (this.bytes <= 300 * 1024 * 1024) break
        if (!keep(k)) this.drop(k)
      }
    }
  }

  drop(key: string): void {
    const t = this.textures.get(key)
    if (!t) return
    this.gl.deleteTexture(t.tex)
    this.bytes -= t.bytes
    this.textures.delete(key)
    this.used.delete(key)
  }

  dropWhere(test: (key: string) => boolean): void {
    for (const k of [...this.textures.keys()]) if (test(k)) this.drop(k)
  }

  /** Clip-space rectangle for a region of the page in a pane, and set the viewport to the pane. */
  private dest(frame: PaneFrame, r: MmRect, canvasH: number): Float32Array {
    const gl = this.gl
    gl.viewport(frame.x, canvasH - frame.y - frame.h, frame.w, frame.h)
    const left = frame.originX + r.x * frame.scale
    const top = frame.originY + r.y * frame.scale
    return new Float32Array([(left / frame.w) * 2 - 1, 1 - (top / frame.h) * 2, ((r.w * frame.scale) / frame.w) * 2, ((r.h * frame.scale) / frame.h) * 2])
  }

  private scissor(frame: PaneFrame, canvasH: number): void {
    const gl = this.gl
    const from = Math.max(0, Math.round(frame.clipLeft ?? 0))
    const to = Math.min(frame.w, Math.round(frame.clipRight ?? frame.w))
    gl.scissor(frame.x + from, canvasH - frame.y - frame.h, Math.max(0, to - from), frame.h)
  }

  /** The page region a pane shows (mm). */
  private shown(frame: PaneFrame): MmRect {
    return { x: -frame.originX / frame.scale, y: -frame.originY / frame.scale, w: frame.w / frame.scale, h: frame.h / frame.scale }
  }

  /** The sharp texture when it covers everything in view, otherwise the whole-board one. */
  private level(prefix: string, frame: PaneFrame): string | null {
    const d = this.textures.get(`${prefix}|detail`)
    if (d && covers(d.rect, this.shown(frame), this.textures.get(`${prefix}|base`)?.rect)) return `${prefix}|detail`
    return this.textures.has(`${prefix}|base`) ? `${prefix}|base` : d ? `${prefix}|detail` : null
  }

  clear(): void {
    const gl = this.gl
    this.bindQuad()
    gl.disable(gl.SCISSOR_TEST)
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
  }

  /** One version's layers, stacked bottom first, in a pane. */
  drawStack(side: string, layers: LayerDraw[], frame: PaneFrame): void {
    const gl = this.gl
    const h = gl.drawingBufferHeight
    gl.useProgram(this.stack)
    gl.enable(gl.SCISSOR_TEST)
    this.scissor(frame, h)
    const uDest = gl.getUniformLocation(this.stack, 'u_dest')
    const uOpacity = gl.getUniformLocation(this.stack, 'u_opacity')
    gl.uniform1i(gl.getUniformLocation(this.stack, 'u_tex'), 0)
    gl.activeTexture(gl.TEXTURE0)
    for (const l of layers) {
      const key = this.level(`${side}|${l.name}`, frame)
      if (key) {
        const t = this.textures.get(key)!
        this.used.set(key, ++this.tick)
        gl.uniform4fv(uDest, this.dest(frame, t.rect, h))
        gl.uniform1f(uOpacity, l.opacity)
        gl.bindTexture(gl.TEXTURE_2D, t.tex)
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
      }
    }
    gl.disable(gl.SCISSOR_TEST)
  }

  /**
   * Both versions compared layer by layer in one pane. The two versions' textures of a layer cover
   * the same region (they are always drawn together), so one quad samples both.
   */
  drawOverlay(layers: LayerDraw[], frame: PaneFrame, same: [number, number, number]): void {
    const gl = this.gl
    const h = gl.drawingBufferHeight
    gl.useProgram(this.overlay)
    gl.enable(gl.SCISSOR_TEST)
    this.scissor(frame, h)
    const uDest = gl.getUniformLocation(this.overlay, 'u_dest')
    gl.uniform1i(gl.getUniformLocation(this.overlay, 'u_a'), 0)
    gl.uniform1i(gl.getUniformLocation(this.overlay, 'u_b'), 1)
    gl.uniform3fv(gl.getUniformLocation(this.overlay, 'u_same'), same)
    for (const pass of [0, 1]) {
      gl.uniform1i(gl.getUniformLocation(this.overlay, 'u_pass'), pass)
      for (const l of layers) {
        // Both versions at the same level (so their textures cover the same region), and only once
        // every version that has the layer is drawn: a missing texture would look like a change.
        const sharp = [l.inBefore && 'before', l.inAfter && 'after'].filter(Boolean).every((side) => this.level(`${side}|${l.name}`, frame)?.endsWith('detail'))
        const level = sharp ? 'detail' : 'base'
        {
          const a = l.inBefore ? this.textures.get(`before|${l.name}|${level}`) : undefined
          const b = l.inAfter ? this.textures.get(`after|${l.name}|${level}`) : undefined
          if ((l.inBefore && !a) || (l.inAfter && !b)) continue
          const t = a ?? b
          if (!t) continue
          if (a && b && (a.rect.x !== b.rect.x || a.rect.y !== b.rect.y || a.rect.w !== b.rect.w || a.rect.h !== b.rect.h)) continue
          gl.uniform4fv(uDest, this.dest(frame, t.rect, h))
          gl.uniform1f(gl.getUniformLocation(this.overlay, 'u_hasA'), a ? 1 : 0)
          gl.uniform1f(gl.getUniformLocation(this.overlay, 'u_hasB'), b ? 1 : 0)
          gl.activeTexture(gl.TEXTURE0)
          gl.bindTexture(gl.TEXTURE_2D, a?.tex ?? this.empty)
          gl.activeTexture(gl.TEXTURE1)
          gl.bindTexture(gl.TEXTURE_2D, b?.tex ?? this.empty)
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
        }
      }
    }
    gl.activeTexture(gl.TEXTURE0)
    gl.disable(gl.SCISSOR_TEST)
  }

  /** Let the textures go; with lose, the WebGL context too (the canvas is gone for good). */
  dispose(lose: boolean): void {
    for (const k of [...this.textures.keys()]) this.drop(k)
    if (lose) this.gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
}

/** Whether `outer` holds all of `inner` that the drawing has (the part of `inner` inside `page`). */
function covers(outer: MmRect, inner: MmRect, page?: MmRect): boolean {
  const eps = 1e-6
  const x0 = page ? Math.max(inner.x, page.x) : inner.x
  const y0 = page ? Math.max(inner.y, page.y) : inner.y
  const x1 = page ? Math.min(inner.x + inner.w, page.x + page.w) : inner.x + inner.w
  const y1 = page ? Math.min(inner.y + inner.h, page.y + page.h) : inner.y + inner.h
  if (x1 <= x0 || y1 <= y0) return true
  return outer.x <= x0 + eps && outer.y <= y0 + eps && outer.x + outer.w >= x1 - eps && outer.y + outer.h >= y1 - eps
}

/** Draw a region of an SVG (page mm) into a bitmap of w × h pixels. */
export async function rasterize(svg: string, region: MmRect, w: number, h: number): Promise<ImageBitmap> {
  const text = svg.replace(/<svg\b[^>]*>/, (tag) =>
    tag
      .replace(/\swidth="[^"]*"/, ` width="${w}"`)
      .replace(/\sheight="[^"]*"/, ` height="${h}"`)
      .replace(/\sviewBox="[^"]*"/, ` viewBox="${region.x} ${region.y} ${region.w} ${region.h}"`)
      .replace(/\spreserveAspectRatio="[^"]*"/, '')
      .replace(/<svg\b/, '<svg preserveAspectRatio="none"')
  )
  const url = URL.createObjectURL(new Blob([text], { type: 'image/svg+xml' }))
  try {
    const img = new Image(w, h)
    img.src = url
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    canvas.getContext('2d')!.drawImage(img, 0, 0, w, h)
    return await createImageBitmap(canvas)
  } finally {
    URL.revokeObjectURL(url)
  }
}
