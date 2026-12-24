// 3D CAD models (STEP, IGES, BREP) in a diff: the version before and after, read by OpenCASCADE
// (occt-import-js, in a worker) and drawn with three.js on one canvas, with one camera for both, so
// they turn, pan and zoom together. Side by side, with a swipe handle across one view, or as an
// overlay (both models in one view: red what only the version before has, green what only the version
// after has, the rest grey). Parts are matched by name (cadFiles.ts): those added, removed, changed or
// moved are listed and tinted; pick one to fly to it.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { formatSize } from '../fileType'
import { errorMessage } from '../store'
import { sideName, useImageVersion, usePref, type ImageFile } from './ImageDiff'
import { cadFormat, compareParts, type CadPart, type PartChange, type PartRow, type Vec3 } from './cadFiles'
import { keepModel, keptModel, readCad, type CadProgress } from './cadReader'

type Side = 'before' | 'after'
type Mode = 'side' | 'swipe' | 'overlay'
type Backdrop = 'dark' | 'light'

// ---------------------------------------------------------------- reading

type Model = { state: 'loading' } | { state: 'ok'; parts: CadPart[]; size: number } | { state: 'failed'; message: string }

/** Models by repository and blob id (a blob never changes); the oldest are let go. */
const models = new Map<string, Extract<Model, { state: 'ok' }>>()
const MODELS_MAX = 6
/** Models up to this size are loaded without asking (past the 20 MB other files ask at). */
const CAD_AUTO = 64 * 1024 * 1024
/** Reads under way by repository and blob id: a model opened again while it is read waits for that read. */
const reading = new Map<string, Promise<Model>>()
/** How each read under way is going: when it started, and the pieces read (for the loading screen). */
const readingNow = new Map<string, { since: number; progress: CadProgress }>()

/**
 * One version of the model: kept from an earlier look (in memory, else on disk), or its bytes (as the
 * image viewer loads them, only when it isn't kept) read into parts.
 */
function useModel(repoId: string, oid: string | undefined, path: string): [Model | null, ReturnType<typeof useImageVersion>[0] | null, () => void] {
  const key = `${repoId}:${oid}`
  // Whether the disk has it: unknown (still looking), or not (then its bytes are loaded).
  const [onDisk, setOnDisk] = useState<'looking' | 'no'>(() => (oid && !models.has(key) ? 'looking' : 'no'))
  const [bytes, loadAnyway] = useImageVersion(repoId, onDisk === 'no' && !models.has(key) ? oid : undefined, path)
  const [model, setModel] = useState<Model | null>(() => (oid ? (models.get(key) ?? { state: 'loading' }) : null))
  const remember = (m: Extract<Model, { state: 'ok' }>) => {
    models.set(key, m)
    while (models.size > MODELS_MAX) models.delete(models.keys().next().value!)
  }

  // A model up to CAD_AUTO is read without asking (a big STEP assembly is read in pieces at once).
  useEffect(() => {
    if (bytes.state === 'too-large' && bytes.size <= CAD_AUTO) loadAnyway()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bytes])

  // Kept on disk?
  useEffect(() => {
    if (!oid || models.has(key)) return
    let live = true
    setOnDisk('looking')
    keptModel(oid).then((kept) => {
      if (!live) return
      if (kept) {
        const m = { state: 'ok' as const, parts: kept.parts, size: kept.size }
        remember(m)
        setModel(m)
      } else setOnDisk('no')
    })
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, oid])

  // Else read.
  useEffect(() => {
    if (!oid) return setModel(null)
    const hit = models.get(key)
    if (hit) return setModel(hit)
    if (onDisk !== 'no' || bytes.state !== 'ok') return setModel({ state: 'loading' })
    let live = true
    const format = cadFormat(path)
    if (!format) return setModel({ state: 'failed', message: 'Not a STEP, IGES or BREP file.' })
    let read = reading.get(key)
    if (!read) {
      read = bytes.blob
        .arrayBuffer()
        .then((buf) =>
          readCad(format, buf, (progress) => {
            const r = readingNow.get(key)
            if (r) r.progress = progress
          })
        )
        .then(
          (r): Model => {
            const m: Model = r.ok ? { state: 'ok', parts: r.parts, size: bytes.size } : { state: 'failed', message: r.message }
            if (m.state === 'ok') {
              remember(m)
              void keepModel(oid, m.parts, m.size)
            }
            return m
          },
          (e): Model => ({ state: 'failed', message: errorMessage(e) })
        )
        .finally(() => {
          reading.delete(key)
          readingNow.delete(key)
        })
      reading.set(key, read)
      readingNow.set(key, { since: Date.now(), progress: null })
    }
    read.then((m) => live && setModel(m))
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, oid, path, bytes, onDisk])
  return [model, oid && onDisk === 'no' ? bytes : null, loadAnyway]
}

/**
 * The loading screen while a version is read: what it is reading, the pieces read so far (a big STEP
 * assembly is split and read in pieces at the same time), and the time it has taken. `readKey` names
 * the read (repository and blob id), which goes on if the viewer is closed and opened again.
 */
function Reading({ size, readKey }: { size?: number; readKey?: string }) {
  const [mounted] = useState(() => Date.now())
  const [, tick] = useState(0)
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 250)
    return () => clearInterval(t)
  }, [])
  const now = readKey ? readingNow.get(readKey) : undefined
  const s = Math.floor((Date.now() - (now?.since ?? mounted)) / 1000)
  const p = now?.progress ?? null
  const share = p?.step === 'pieces' ? (p.total ? p.done / p.total : 0) : null
  const what =
    size === undefined
      ? 'Loading the file…'
      : p?.step === 'split'
        ? 'Splitting the assembly to read its parts at the same time…'
        : p?.step === 'pieces'
          ? `${p.done} of ${p.total} pieces read`
          : 'Reading…'
  return (
    <div className="cad-loading" role="status" aria-live="polite">
      <span className="spinner" aria-hidden />
      <strong>Reading the 3D model</strong>
      <div className={`progress ${share === null ? 'indeterminate' : ''}`} aria-hidden>
        <div className="progress-fill" style={share === null ? undefined : { width: `${Math.max(4, share * 100)}%` }} />
      </div>
      <span className="muted">
        {what}
        {size !== undefined && ` · ${formatSize(size)}`}
        {s >= 2 && ` · ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`}
      </span>
    </div>
  )
}

// ---------------------------------------------------------------- colours

const COLOURS = {
  plain: 0xb8c0cc,
  removed: 0xf54242,
  added: 0x38db73,
  changed: 0xf5a524,
  moved: 0x3e8ed0,
  same: 0x9aa0aa
}

/** A part's own colour, unless it has none (or a black that would vanish on a dark background). */
function ownColour(p: CadPart): THREE.Color {
  const c = p.color
  return c && c.some((v) => v > 0.06) ? new THREE.Color(c[0], c[1], c[2]) : new THREE.Color(COLOURS.plain)
}

function material(colour: THREE.Color | number, opacity = 1, behind = false): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color: colour,
    metalness: 0.05,
    roughness: 0.65,
    side: THREE.DoubleSide,
    transparent: opacity < 1,
    opacity,
    depthWrite: opacity >= 1,
    // Behind the edges drawn over it (and, in the overlay, the version before behind the version after,
    // so faces both have show once, as the version after's).
    polygonOffset: true,
    polygonOffsetFactor: behind ? 4 : 1,
    polygonOffsetUnits: behind ? 4 : 1
  })
}

function geometryOf(p: CadPart): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(p.position, 3))
  g.setIndex(new THREE.BufferAttribute(p.index, 1))
  if (p.normal && p.normal.length === p.position.length) g.setAttribute('normal', new THREE.BufferAttribute(p.normal, 3))
  else g.computeVertexNormals()
  return g
}

interface Built {
  geometries: THREE.BufferGeometry[]
  edges: (THREE.BufferGeometry | null)[]
}

function build(parts: CadPart[]): Built {
  const geometries = parts.map(geometryOf)
  // The edges come worked out by the reader.
  const edges = parts.map((p) => {
    if (!p.edges) return null
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(p.edges, 3))
    return g
  })
  return { geometries, edges }
}

function dispose(b: Built | null): void {
  if (!b) return
  b.geometries.forEach((g) => g.dispose())
  b.edges.forEach((g) => g?.dispose())
}

function newScene(): THREE.Scene {
  const s = new THREE.Scene()
  s.add(new THREE.HemisphereLight(0xffffff, 0x445066, 1.6))
  const sun = new THREE.DirectionalLight(0xffffff, 1.8)
  sun.name = 'sun'
  s.add(sun)
  s.add(sun.target)
  return s
}

// ---------------------------------------------------------------- the viewer

interface Props {
  repoId: string
  file: ImageFile
  fill?: boolean
  wheelZoom?: boolean
  title?: boolean
  onExpand?(): void
  onShowText?(): void
  extra?: ReactNode
}

export default function CadDiff({ repoId, file, fill = false, wheelZoom = false, title = false, onExpand, onShowText, extra }: Props) {
  const [before, bytesBefore, loadBefore] = useModel(repoId, file.oldOid, file.path)
  const [after, bytesAfter, loadAfter] = useModel(repoId, file.newOid, file.path)
  const both = !!file.oldOid && !!file.newOid
  const [prefMode, setMode] = usePref<Mode>('diffstation.cadDiff.mode', ['side', 'swipe', 'overlay'], 'side')
  const mode: Mode = both ? prefMode : 'side'
  const [backdrop, setBackdrop] = usePref<Backdrop>('diffstation.cadDiff.backdrop', ['dark', 'light'], 'dark')
  const [tint, setTint] = usePref<'on' | 'off'>('diffstation.cadDiff.tint', ['on', 'off'], 'on')
  const [swipe, setSwipe] = useState(0.5)
  const [glError, setGlError] = useState<string | null>(null)

  const partsBefore = before?.state === 'ok' ? before.parts : null
  const partsAfter = after?.state === 'ok' ? after.parts : null
  const rows = useMemo(() => (partsBefore && partsAfter ? compareParts(partsBefore, partsAfter) : []), [partsBefore, partsAfter])
  const changes = rows.filter((r) => r.change !== 'same')

  const stage = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const panes = useRef<Partial<Record<Side, HTMLDivElement | null>>>({})
  const handle = useRef<HTMLDivElement>(null)
  const gl = useRef<{
    renderer: THREE.WebGLRenderer
    camera: THREE.PerspectiveCamera
    controls: OrbitControls
    scenes: Record<Side | 'overlay', THREE.Scene>
  } | null>(null)
  const drawRef = useRef<() => void>(() => {})
  const swipeRef = useRef(swipe)
  swipeRef.current = swipe
  const modeRef = useRef(mode)
  modeRef.current = mode
  /** Whether the camera was moved by hand (then a version arriving later doesn't move it). */
  const touched = useRef(false)

  // The renderer, camera and controls, made once.
  useEffect(() => {
    const el = stage.current
    const cv = canvas.current
    if (!el || !cv) return
    let renderer: THREE.WebGLRenderer
    try {
      renderer = new THREE.WebGLRenderer({ canvas: cv, antialias: true, alpha: true })
    } catch {
      setGlError('The 3D view needs the graphics card (GPU acceleration in Settings, and a graphics driver that supports WebGL).')
      return
    }
    renderer.setPixelRatio(window.devicePixelRatio)
    renderer.setClearColor(0x000000, 0)
    renderer.autoClear = false
    const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 10_000)
    camera.up.set(0, 0, 1)
    const controls = new OrbitControls(camera, el)
    controls.enableDamping = false
    controls.screenSpacePanning = true
    const scenes = { before: newScene(), after: newScene(), overlay: newScene() }
    gl.current = { renderer, camera, controls, scenes }

    const draw = () => {
      const g = gl.current
      if (!g) return
      const box = el.getBoundingClientRect()
      const w = Math.max(1, Math.round(box.width))
      const h = Math.max(1, Math.round(box.height))
      if (cv.width !== Math.round(w * renderer.getPixelRatio()) || cv.height !== Math.round(h * renderer.getPixelRatio())) renderer.setSize(w, h, false)
      renderer.setScissorTest(true)
      renderer.setViewport(0, 0, w, h)
      renderer.setScissor(0, 0, w, h)
      renderer.clear()
      // The light comes from over the viewer's shoulder.
      for (const s of Object.values(g.scenes)) {
        const sun = s.getObjectByName('sun') as THREE.DirectionalLight
        sun.position.copy(camera.position).add(camera.up.clone().multiplyScalar(camera.position.distanceTo(controls.target) * 0.4))
        sun.target.position.copy(controls.target)
      }
      const shot = (scene: THREE.Scene, x: number, width: number, clipX = x, clipW = width) => {
        camera.aspect = width / h
        camera.updateProjectionMatrix()
        renderer.setViewport(x, 0, width, h)
        renderer.setScissor(clipX, 0, clipW, h)
        renderer.render(scene, camera)
      }
      const m = modeRef.current
      if (m === 'overlay') shot(g.scenes.overlay, 0, w)
      else if (m === 'swipe') {
        const cut = Math.round(swipeRef.current * w)
        shot(g.scenes.after, 0, w, cut, w - cut)
        shot(g.scenes.before, 0, w, 0, cut)
      } else {
        // Side by side: each version in its own pane.
        for (const side of ['before', 'after'] as const) {
          const p = panes.current[side]
          if (!p) continue
          const r = p.getBoundingClientRect()
          shot(g.scenes[side], Math.round(r.left - box.left), Math.max(1, Math.round(r.width)))
        }
      }
    }
    drawRef.current = draw
    controls.addEventListener('change', draw)
    controls.addEventListener('start', () => (touched.current = true))

    // Without wheelZoom, the wheel scrolls the page unless Ctrl is held (as in the other viewers).
    const onWheel = (e: WheelEvent) => {
      if (!wheelZoom && !e.ctrlKey) e.stopImmediatePropagation()
    }
    el.addEventListener('wheel', onWheel, { capture: true })
    const resize = new ResizeObserver(() => draw())
    resize.observe(el)
    return () => {
      resize.disconnect()
      el.removeEventListener('wheel', onWheel, { capture: true })
      controls.dispose()
      renderer.dispose()
      gl.current = null
      drawRef.current = () => {}
    }
  }, [wheelZoom])

  // The models' meshes, made once per model.
  const builtBefore = useMemo(() => (partsBefore ? build(partsBefore) : null), [partsBefore])
  const builtAfter = useMemo(() => (partsAfter ? build(partsAfter) : null), [partsAfter])
  useEffect(() => () => dispose(builtBefore), [builtBefore])
  useEffect(() => () => dispose(builtAfter), [builtAfter])

  // What each scene shows, in which colours.
  useEffect(() => {
    const g = gl.current
    if (!g) return
    const status: Record<Side, Map<number, PartChange>> = { before: new Map(), after: new Map() }
    for (const r of rows) {
      if (r.before !== undefined) status.before.set(r.before, r.change)
      if (r.after !== undefined) status.after.set(r.after, r.change)
    }
    const edgeColour = backdrop === 'dark' ? 0x10151c : 0x2a313a
    const materials: THREE.Material[] = []
    const add = (scene: THREE.Scene, b: Built, i: number, colour: THREE.Color | number, opacity = 1, behind = false) => {
      const mat = material(colour, opacity, behind)
      materials.push(mat)
      const mesh = new THREE.Mesh(b.geometries[i], mat)
      mesh.userData.part = true
      scene.add(mesh)
      const e = b.edges[i]
      if (e) {
        const lm = new THREE.LineBasicMaterial({ color: edgeColour, transparent: true, opacity: 0.55 * opacity })
        materials.push(lm)
        const lines = new THREE.LineSegments(e, lm)
        lines.userData.part = true
        scene.add(lines)
      }
    }
    for (const s of Object.values(g.scenes)) for (const o of s.children.filter((c) => c.userData.part)) s.remove(o)

    const sides: [Side, Built | null, CadPart[] | null][] = [
      ['before', builtBefore, partsBefore],
      ['after', builtAfter, partsAfter]
    ]
    for (const [side, b, parts] of sides) {
      if (!b || !parts) continue
      parts.forEach((p, i) => {
        const st = status[side].get(i)
        // Tinted: what changed in its colour, the rest plain, so the changes stand out whatever the model's colours.
        // Until both versions are read, nothing is known to have changed: plain, so the colours don't jump.
        const colour = tint === 'on' && both ? (st && st !== 'same' ? COLOURS[st] : COLOURS.plain) : ownColour(p)
        add(g.scenes[side], b, i, colour)
      })
    }
    // The overlay: the version after, unchanged parts dimmed; what only the version before had, in red.
    if (builtBefore && builtAfter && partsBefore && partsAfter) {
      partsAfter.forEach((_p, i) => {
        const st = status.after.get(i)
        add(g.scenes.overlay, builtAfter, i, st === 'same' ? COLOURS.same : COLOURS.added, st === 'same' ? 0.35 : 1)
      })
      partsBefore.forEach((_p, i) => {
        const st = status.before.get(i)
        if (st !== 'same') add(g.scenes.overlay, builtBefore, i, COLOURS.removed, 0.55, true)
      })
    }
    drawRef.current()
    return () => materials.forEach((m) => m.dispose())
  }, [rows, builtBefore, builtAfter, partsBefore, partsAfter, tint, both, backdrop])

  // Redraw when what is shown, or how, changes.
  useEffect(() => {
    drawRef.current()
  }, [mode, swipe, glError])

  /** The shape of the view the model is drawn in: a pane side by side, else the whole stage. */
  const aspect = () => {
    const el = mode === 'side' && both ? panes.current.before : stage.current
    const r = el?.getBoundingClientRect()
    return r && r.height > 0 ? r.width / r.height : 1
  }
  /** Frame a box (both versions' parts, or one part) from where the camera looks now. */
  const frame = (min: Vec3, max: Vec3, reset = false) => {
    const g = gl.current
    if (!g || !min.every(Number.isFinite)) return
    const c = new THREE.Vector3((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2)
    const r = Math.max(0.5, Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2)
    const dir = reset ? new THREE.Vector3(1, -1.3, 0.9).normalize() : g.camera.position.clone().sub(g.controls.target).normalize()
    // The narrower of the two angles the view spans (a pane side by side is tall and thin).
    const v = THREE.MathUtils.degToRad(g.camera.fov / 2)
    const half = Math.min(v, Math.atan(Math.tan(v) * aspect()))
    const d = (r / Math.sin(half)) * 1.05
    g.camera.position.copy(c).add(dir.multiplyScalar(d))
    g.camera.near = d / 200
    g.camera.far = d * 50
    g.camera.updateProjectionMatrix()
    g.controls.target.copy(c)
    g.controls.update()
    drawRef.current()
  }
  const boxOf = (parts: CadPart[]): [Vec3, Vec3] => {
    const min: Vec3 = [Infinity, Infinity, Infinity]
    const max: Vec3 = [-Infinity, -Infinity, -Infinity]
    for (const p of parts)
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], p.min[k])
        max[k] = Math.max(max[k], p.max[k])
      }
    return [min, max]
  }
  const fit = (reset = false) => {
    const all = [...(partsBefore ?? []), ...(partsAfter ?? [])]
    if (all.length) frame(...boxOf(all), reset)
  }
  // The whole model, as each version arrives, until the camera is moved by hand.
  useEffect(() => {
    if (!touched.current && (partsBefore || partsAfter)) fit(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [partsBefore, partsAfter])

  const focus = (row: PartRow) => {
    const ps = [row.before !== undefined ? partsBefore?.[row.before] : undefined, row.after !== undefined ? partsAfter?.[row.after] : undefined].filter(Boolean) as CadPart[]
    if (!ps.length) return
    const [min, max] = boxOf(ps)
    // A little room around it, so you see where it sits.
    const pad = Math.max(...max.map((v, k) => v - min[k])) * 0.25
    frame(min.map((v) => v - pad) as Vec3, max.map((v) => v + pad) as Vec3)
  }

  // Dragging the swipe handle (the controls would turn the model instead).
  useEffect(() => {
    const h = handle.current
    const el = stage.current
    if (!h || !el) return
    const down = (e: PointerEvent) => {
      e.stopPropagation()
      e.preventDefault()
      const move = (ev: PointerEvent) => {
        const r = el.getBoundingClientRect()
        setSwipe(Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)))
      }
      const up = () => {
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', up)
      }
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', up)
    }
    h.addEventListener('pointerdown', down)
    return () => h.removeEventListener('pointerdown', down)
  }, [mode])

  // ---------------------------------------------------------------- what to say

  const label = (side: Side) => sideName(file, side)
  const sides: Side[] = both ? ['before', 'after'] : file.oldOid ? ['before'] : ['after']
  const problem = (side: Side): ReactNode | null => {
    const m = side === 'before' ? before : after
    const b = side === 'before' ? bytesBefore : bytesAfter
    const load = side === 'before' ? loadBefore : loadAfter
    if (!m) return null
    if (m.state === 'loading' && !b) return <Reading />
    if (!b) return null
    if (b.state === 'too-large' && b.size > CAD_AUTO)
      return (
        <span>
          This version is {formatSize(b.size)}, more than the 64 MB read without asking.{' '}
          <button type="button" className="small" onClick={load}>
            Load it anyway
          </button>
        </span>
      )
    if (b.state === 'lfs') return 'This version is stored with Git LFS, and isn’t in the repository.'
    if (b.state === 'missing') return 'This version isn’t there to read.'
    if (b.state === 'error') return `Couldn’t read this version: ${b.message}`
    if (m.state === 'loading') return <Reading size={b.state === 'ok' ? b.size : undefined} readKey={`${repoId}:${side === 'before' ? file.oldOid : file.newOid}`} />
    if (m.state === 'failed') return `Couldn’t read this version: ${m.message}`
    return null
  }
  const problems = sides.map((s) => [s, problem(s)] as const).filter(([, p]) => p)
  const count = (side: Side) => {
    const m = side === 'before' ? before : after
    return m?.state === 'ok' ? `${m.parts.length.toLocaleString()} ${m.parts.length === 1 ? 'part' : 'parts'} · ${formatSize(m.size)}` : ''
  }
  const tally = (c: PartChange) => changes.filter((r) => r.change === c).length
  const partSummary = (['added', 'removed', 'changed', 'moved'] as const)
    .map((c) => [c, tally(c)] as const)
    .filter(([, k]) => k > 0)
    .map(([c, k]) => `${k} ${c}`)
    .join(' · ')
  const summary = both && partsBefore && partsAfter ? (changes.length ? `${changes.length} of ${rows.length} parts differ` : 'No part looks different') : null
  const kind = (cadFormat(file.path) ?? 'step').toUpperCase()

  return (
    <div className={`img-diff kicad-diff cad-diff ${fill ? 'fill' : 'boxed'}`}>
      <div className="img-diff-bar" role="toolbar" aria-label="3D model comparison">
        {title && (
          <span className="img-diff-title" title={file.path}>
            {file.path}
          </span>
        )}
        {both && (
          <div className="segmented" role="group" aria-label="Compare">
            {(['side', 'swipe', 'overlay'] as const).map((m) => (
              <button
                key={m}
                type="button"
                className={`small ${mode === m ? 'active' : ''}`}
                aria-pressed={mode === m}
                title={m === 'overlay' ? 'Both versions in one view: red only before, green only after' : undefined}
                onClick={() => setMode(m)}
              >
                {m === 'side' ? 'Side by side' : m === 'swipe' ? 'Swipe' : 'Overlay'}
              </button>
            ))}
          </div>
        )}
        <span className="img-zoom" role="group" aria-label="View">
          <button type="button" className="small" title="Show the whole model (0)" onClick={() => fit()}>
            Fit
          </button>
          <button type="button" className="small" title="Back to the first view of the model" onClick={() => fit(true)}>
            Reset
          </button>
        </span>
        {both && mode !== 'overlay' && (
          <button
            type="button"
            className={`small ${tint === 'on' ? 'active' : ''}`}
            aria-pressed={tint === 'on'}
            title="Colour the parts that changed (green added, red removed, amber changed, blue moved) and the rest plain grey"
            onClick={() => setTint(tint === 'on' ? 'off' : 'on')}
          >
            Tint changes
          </button>
        )}
        <div className="segmented img-backdrop" role="group" aria-label="Background">
          {(['dark', 'light'] as const).map((b) => (
            <button
              key={b}
              type="button"
              className={`small ${backdrop === b ? 'active' : ''}`}
              aria-pressed={backdrop === b}
              aria-label={b === 'dark' ? 'Dark background' : 'Light background'}
              title={b === 'dark' ? 'Dark background' : 'Light background'}
              onClick={() => setBackdrop(b)}
            >
              <span className={`img-swatch ${b}`} />
            </button>
          ))}
        </div>
        <span className="spacer" />
        {extra}
        {onShowText && (
          <button type="button" className="small" onClick={onShowText} title="Show the file’s text diff">
            Text
          </button>
        )}
        {onExpand && (
          <button type="button" className="small" onClick={onExpand} title="Open in a larger window">
            Larger
          </button>
        )}
      </div>
      <div
        ref={stage}
        className={`img-stage kicad-stage cad-stage ${mode} ${backdrop}`}
        tabIndex={0}
        aria-label={`${file.path}: 3D model ${both ? 'before and after' : label(sides[0]).toLowerCase()}. Drag to turn, right-drag to move, ${wheelZoom ? 'wheel' : 'Ctrl + wheel'} to zoom, 0 to show it all.`}
        onDoubleClick={(e) => {
          if (!(e.target as HTMLElement).closest('.img-swipe-handle, button')) fit()
        }}
        onKeyDown={(e) => {
          if (e.key === '0') fit()
        }}
      >
        <canvas ref={canvas} className="kicad-gl" aria-hidden="true" />
        {mode === 'overlay' ? (
          <div className="img-pane kicad-pane after" ref={(d) => {
            panes.current.after = d
          }} />
        ) : (
          sides.map((side) => (
            <div key={side} className={`img-pane kicad-pane ${side}`} ref={(d) => {
                panes.current[side] = d
              }}>
              {(mode !== 'swipe' || side === 'before') && <span className={`img-label ${side} ${both ? '' : 'only'}`}>{label(side)}</span>}
              {/* Side by side, each version shows as soon as it is read. */}
              {mode === 'side' && !glError && problem(side) && <div className="img-message kicad-message">{problem(side)}</div>}
            </div>
          ))
        )}
        {mode === 'swipe' && (
          <>
            <span className="img-label after cad-swipe-after">{label('after')}</span>
            <div ref={handle} className="img-swipe-handle cad-swipe-handle" style={{ left: `${swipe * 100}%` }} aria-hidden="true">
              <span className="img-swipe-knob">⟷</span>
            </div>
          </>
        )}
        {(glError || (mode !== 'side' && problems.length > 0)) && (
          <div className="img-message kicad-message">
            {glError ?? (problems.length === 1 ? problems[0][1] : problems.map(([s, p]) => <div key={s}><strong>{label(s)}:</strong> {p}</div>))}
          </div>
        )}
      </div>
      {mode === 'swipe' && (
        <input
          className="img-swipe-range"
          type="range"
          min={0}
          max={100}
          value={Math.round(swipe * 100)}
          aria-label="Swipe: how much of the model before is shown"
          onChange={(e) => setSwipe(Number(e.target.value) / 100)}
        />
      )}
      <div className="img-diff-info">
        {sides.map((side) => (
          <span key={side} className={`img-info ${side}`}>
            <strong>{label(side)}</strong> {count(side)}
          </span>
        ))}
        {summary && <span className={changes.length ? 'img-changed' : 'muted'}>{summary}</span>}
        {both && mode === 'overlay' && (
          <span className="kicad-legend" aria-label="Overlay colours">
            <span className="kicad-key gone" /> only before <span className="kicad-key added" /> only after <span className="kicad-key same" /> unchanged
          </span>
        )}
        {both && mode !== 'overlay' && tint === 'on' && changes.length > 0 && (
          <span className="kicad-legend" aria-label="Tint colours">
            <span className="kicad-key added" /> added <span className="kicad-key gone" /> removed <span className="kicad-key cad-changed" /> changed <span className="kicad-key cad-moved" /> moved
          </span>
        )}
        <span className="spacer" />
        <span className="muted">{kind} read by OpenCASCADE (occt-import-js)</span>
      </div>
      {both && partsBefore && partsAfter && (
        <details className="eda-parts" open={changes.length > 0 && changes.length <= 12}>
          <summary>
            <strong>Parts</strong> <span className={changes.length ? 'img-changed' : 'muted'}>{changes.length ? partSummary : 'none added, removed, changed or moved'}</span>
          </summary>
          {changes.length > 0 && (
            <ul className="eda-part-list" aria-label="Changed parts">
              {changes.map((r, i) => (
                <li key={`${r.ref}:${i}`}>
                  <button type="button" className="eda-part" title={`Show ${r.ref} in the model`} onClick={() => focus(r)}>
                    <span className={`eda-part-tag ${r.change}`}>{r.change}</span>
                    <strong>{r.ref}</strong>
                    <span className="muted">{r.detail}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </details>
      )}
    </div>
  )
}
