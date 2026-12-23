// DXF drawings in a diff: the drawing before and after, side by side, one over the other with a
// swipe handle, or as an overlay (red only before, green only after), moved and zoomed together.
// What changed, entity by entity, is worked out in a worker (dxfCompare.ts) and listed beside the
// drawing; picking a change zooms to it. Drawn with dxf-viewer (WebGL, through three.js), loaded
// only when a drawing is shown; the file is read and prepared in a worker. Both views share one
// position in the drawing's own coordinates, so the two versions line up even when their geometry
// moved. Text uses Liberation Sans, from the fonts pdf.js already brings.
import { DxfViewer } from 'dxf-viewer'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react'
import { formatSize } from '../fileType'
import type { Box, ChangeKind, CompareResult, DxfComparison, EntityChange } from './dxfCompare'
import DxfCompareWorker from './dxfCompareWorker?worker'
import DxfWorker from './dxfWorker?worker'
import { useImageVersion, usePref, type ImageFile, type Loaded, sideName } from './ImageDiff'

type Side = 'before' | 'after'
type Mode = 'side' | 'swipe' | 'overlay'
type Backdrop = 'dark' | 'light'
const BACKGROUND: Record<Backdrop, string> = { dark: '#1b1b1f', light: '#ffffff' }

interface Bounds {
  minX: number
  maxX: number
  minY: number
  maxY: number
}

type Drawing =
  | { state: 'none' }
  | { state: 'loading' }
  | { state: 'error'; message: string }
  | { state: 'ok'; viewer: DxfViewer; bounds: Bounds | null; layers: number; notes: string[] }

/** The text font as a blob: URL the worker can read (a file:// page can't be fetched from there). */
let font: Promise<string | null> | null = null
function textFont(): Promise<string | null> {
  font ??= new Promise<string | null>((resolve) => {
    const xhr = new XMLHttpRequest()
    xhr.open('GET', new URL('pdfjs/standard_fonts/LiberationSans-Regular.ttf', document.baseURI).href)
    xhr.responseType = 'arraybuffer'
    xhr.onload = () => {
      const ok = (xhr.status === 200 || xhr.status === 0) && xhr.response instanceof ArrayBuffer && xhr.response.byteLength > 0
      resolve(ok ? URL.createObjectURL(new Blob([xhr.response], { type: 'font/ttf' })) : null)
    }
    xhr.onerror = () => resolve(null)
    xhr.send()
  }).then((url) => {
    if (!url) font = null // try again next time
    return url
  })
  return font
}

const NOTES: Record<string, string> = {
  'Empty document': 'The drawing is empty.',
  'Some characters cannot be properly displayed due to missing fonts': 'Some characters can’t be shown: the font has no such letters.'
}

/**
 * One version drawn in `host`. The viewer (a WebGL canvas) exists only while the drawing is near the
 * visible part of the screen: a window has only a few WebGL canvases to give.
 */
function useDrawing(host: HTMLDivElement | null, loaded: Loaded | null, active: boolean, background: string): Drawing {
  const [drawing, setDrawing] = useState<Drawing>(loaded ? { state: 'loading' } : { state: 'none' })
  const url = loaded?.state === 'ok' ? loaded.url : null
  const color = useRef(background)
  color.current = background

  useEffect(() => {
    if (!loaded) return setDrawing({ state: 'none' })
    if (!host || !active || !url) return setDrawing({ state: 'loading' })
    // A see-through canvas: the overlay tells the drawing from the background by its alpha.
    const viewer = new DxfViewer(host, { autoResize: true, antialias: true, canvasAlpha: true, clearAlpha: 0 })
    if (!viewer.HasRenderer()) {
      host.replaceChildren()
      setDrawing({ state: 'error', message: 'Drawings are shown with WebGL, which isn’t available here.' })
      return
    }
    viewer.SetClearColor(color.current)
    let live = true
    const notes: string[] = []
    const onMessage = (e: CustomEvent<{ message: string; level: string } | null>) => {
      if (e.detail && e.detail.level !== 'info') notes.push(NOTES[e.detail.message] ?? e.detail.message)
    }
    viewer.Subscribe('message', onMessage)
    setDrawing({ state: 'loading' })
    ;(async () => {
      try {
        const text = await textFont()
        if (!live) return
        if (!text) notes.push('Text isn’t shown: the font couldn’t be loaded.')
        await viewer.Load({ url, fonts: text ? [text] : null, workerFactory: () => new DxfWorker() })
        if (!live) return
        setDrawing({ state: 'ok', viewer, bounds: viewer.GetBounds(), layers: [...viewer.GetLayers(true)].length, notes: [...notes] })
      } catch (e) {
        if (live) setDrawing({ state: 'error', message: `Can’t show this drawing: ${(e as Error)?.message ?? e}` })
      }
    })()
    return () => {
      live = false
      viewer.Unsubscribe('message', onMessage)
      const renderer = viewer.GetRenderer()
      viewer.Destroy()
      // Give the WebGL canvas back now, not whenever it is collected.
      renderer?.forceContextLoss()
      host.replaceChildren()
    }
  }, [host, active, url, !!loaded])

  useEffect(() => {
    if (drawing.state === 'ok') drawing.viewer.SetClearColor(background)
  }, [drawing, background])

  return drawing
}

type Comparison = { state: 'none' } | { state: 'loading' } | { state: 'error'; message: string } | { state: 'ok'; result: DxfComparison }

/** What changed between the two versions, worked out in a worker once both are loaded. */
function useComparison(before: Loaded, after: Loaded, wanted: boolean): Comparison {
  const [comparison, setComparison] = useState<Comparison>({ state: 'none' })
  const a = before.state === 'ok' ? before.blob : null
  const b = after.state === 'ok' ? after.blob : null
  useEffect(() => {
    if (!wanted || !a || !b) return setComparison({ state: 'none' })
    setComparison({ state: 'loading' })
    const worker = new DxfCompareWorker()
    worker.onmessage = (e: MessageEvent<CompareResult>) => {
      setComparison(e.data.ok ? { state: 'ok', result: e.data.result } : { state: 'error', message: e.data.message })
      worker.terminate()
    }
    worker.onerror = (e) => {
      setComparison({ state: 'error', message: e.message || 'The comparison stopped.' })
      worker.terminate()
    }
    worker.postMessage({ before: a, after: b })
    return () => worker.terminate()
  }, [a, b, wanted])
  return comparison
}

const OVERLAY = { removed: '#f54242', added: '#38db73', restyled: '#f5a524' }
const SAME: Record<Backdrop, string> = { dark: '#9aa0aa', light: '#6b7280' }

/**
 * Both drawings in one picture, from their see-through canvases: red what only the version before
 * has, green what only the version after has, the rest dimmed. Read straight after drawing them,
 * while the canvases still hold the picture.
 */
function composite(out: HTMLCanvasElement, a: HTMLCanvasElement, b: HTMLCanvasElement, tmp: HTMLCanvasElement, backdrop: Backdrop) {
  const w = a.width
  const h = a.height
  if (!w || !h || b.width !== w || b.height !== h) return
  for (const c of [out, tmp]) {
    if (c.width !== w) c.width = w
    if (c.height !== h) c.height = h
  }
  const o = out.getContext('2d')
  const t = tmp.getContext('2d')
  if (!o || !t) return
  o.clearRect(0, 0, w, h)
  const layer = (first: HTMLCanvasElement, op: GlobalCompositeOperation, second: HTMLCanvasElement, color: string, alpha: number) => {
    t.globalCompositeOperation = 'source-over'
    t.clearRect(0, 0, w, h)
    t.drawImage(first, 0, 0)
    t.globalCompositeOperation = op
    t.drawImage(second, 0, 0)
    t.globalCompositeOperation = 'source-in'
    t.fillStyle = color
    t.fillRect(0, 0, w, h)
    o.globalAlpha = alpha
    o.drawImage(tmp, 0, 0)
  }
  layer(a, 'destination-in', b, SAME[backdrop], 0.5)
  layer(a, 'destination-out', b, OVERLAY.removed, 1)
  layer(b, 'destination-out', a, OVERLAY.added, 1)
  o.globalAlpha = 1
}

const TYPE_NAMES: Record<string, string> = {
  LINE: 'Line',
  LWPOLYLINE: 'Polyline',
  POLYLINE: 'Polyline',
  CIRCLE: 'Circle',
  ARC: 'Arc',
  ELLIPSE: 'Ellipse',
  SPLINE: 'Spline',
  TEXT: 'Text',
  MTEXT: 'Text',
  ATTDEF: 'Attribute',
  INSERT: 'Block',
  DIMENSION: 'Dimension',
  HATCH: 'Hatch',
  SOLID: 'Solid',
  POINT: 'Point',
  LEADER: 'Leader',
  MLEADER: 'Leader',
  XLINE: 'Construction line',
  RAY: 'Ray',
  '3DFACE': '3D face'
}
const typeName = (type: string) => TYPE_NAMES[type] ?? type.charAt(0) + type.slice(1).toLowerCase()

const KINDS: ChangeKind[] = ['changed', 'added', 'removed', 'restyled']
const KIND_LABEL: Record<ChangeKind, string> = { changed: 'Changed', added: 'Added', removed: 'Removed', restyled: 'Restyled' }
/** Changes listed at first; more come on asking. */
const LIST_PAGE = 300

const unite = (a: Box | null, b: Box | null): Box | null =>
  a && b ? { minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY) } : (a ?? b)

/** Whether the element is on screen or close to it. */
function useNearView(el: RefObject<HTMLElement | null>): boolean {
  const [near, setNear] = useState(false)
  useEffect(() => {
    const target = el.current
    if (!target) return
    const io = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), { rootMargin: '400px' })
    io.observe(target)
    return () => io.disconnect()
  }, [el])
  return near
}

/** Where both views look: the centre in drawing coordinates and drawing units per screen pixel. */
interface View {
  cx: number
  cy: number
  upp: number
  fit: boolean
}

/** Zoom limits, relative to the whole drawing fitting the view. */
const MIN_ZOOM = 0.05
const MAX_ZOOM = 100_000
const STEP = 1.5

const number = (v: number) => Number(v.toPrecision(5)).toLocaleString()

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

export default function DxfDiff({ repoId, file, fill = false, wheelZoom = false, title = false, onExpand, onShowText, extra }: Props) {
  const [beforeFile, loadBefore] = useImageVersion(repoId, file.oldOid, file.path)
  const [afterFile, loadAfter] = useImageVersion(repoId, file.newOid, file.path)
  const both = !!file.oldOid && !!file.newOid
  const [prefMode, setMode] = usePref<Mode>('diffstation.dxfDiff.mode', ['side', 'swipe', 'overlay'], 'side')
  const mode: Mode = both ? prefMode : 'side'
  const [backdrop, setBackdrop] = usePref<Backdrop>('diffstation.dxfDiff.backdrop', ['dark', 'light'], 'dark')
  const [swipe, setSwipe] = useState(0.5)
  const stage = useRef<HTMLDivElement>(null)
  const [hostBefore, setHostBefore] = useState<HTMLDivElement | null>(null)
  const [hostAfter, setHostAfter] = useState<HTMLDivElement | null>(null)
  const near = useNearView(stage)
  const before = useDrawing(hostBefore, file.oldOid ? beforeFile : null, near, BACKGROUND[backdrop])
  const after = useDrawing(hostAfter, file.newOid ? afterFile : null, near, BACKGROUND[backdrop])
  const [view, setView] = useState<View>({ cx: 0, cy: 0, upp: 1, fit: true })
  const [size, setSize] = useState({ w: 0, h: 0 })
  const comparison = useComparison(beforeFile, afterFile, both)
  const [listPref, setListPref] = usePref<'shown' | 'hidden'>('diffstation.dxfDiff.list', ['shown', 'hidden'], 'shown')
  const listShown = both && listPref === 'shown'
  const [hiddenKinds, setHiddenKinds] = useState<ReadonlySet<ChangeKind>>(new Set())
  const [listLimit, setListLimit] = useState(LIST_PAGE)
  const [picked, setPicked] = useState<number | null>(null)
  const overlayCanvas = useRef<HTMLCanvasElement>(null)
  const scratch = useMemo(() => document.createElement('canvas'), [])
  const result = comparison.state === 'ok' ? comparison.result : null
  const pickedChange = result && picked !== null ? (result.changes[picked] ?? null) : null

  // Another file or version: nothing picked.
  useEffect(() => {
    setPicked(null)
    setListLimit(LIST_PAGE)
  }, [file.path, file.oldOid, file.newOid])

  // The size of one view (both have the same).
  const firstHost = hostBefore ?? hostAfter
  useLayoutEffect(() => {
    const pane = firstHost?.parentElement
    if (!pane) return
    const measure = () => setSize({ w: pane.clientWidth, h: pane.clientHeight })
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(pane)
    return () => ro.disconnect()
  }, [firstHost])

  // A new file: fit again.
  useEffect(() => setView((v) => ({ ...v, fit: true })), [file.path, file.oldOid, file.newOid])

  // Fitting shows every part of both drawings.
  const drawn = [before, after].flatMap((d) => (d.state === 'ok' && d.bounds ? [d.bounds] : []))
  const bounds: Bounds | null = drawn.length
    ? {
        minX: Math.min(...drawn.map((b) => b.minX)),
        maxX: Math.max(...drawn.map((b) => b.maxX)),
        minY: Math.min(...drawn.map((b) => b.minY)),
        maxY: Math.max(...drawn.map((b) => b.maxY))
      }
    : null
  const fitted: View | null =
    bounds && size.w > 0 && size.h > 0
      ? {
          cx: (bounds.minX + bounds.maxX) / 2,
          cy: (bounds.minY + bounds.maxY) / 2,
          upp: Math.max((bounds.maxX - bounds.minX) / size.w, (bounds.maxY - bounds.minY) / size.h, 1e-9) * 1.08,
          fit: true
        }
      : null
  const current: View = view.fit && fitted ? fitted : view
  const zoom = fitted ? fitted.upp / current.upp : 1

  // Both views look at the same place.
  useLayoutEffect(() => {
    for (const d of [before, after]) {
      if (d.state !== 'ok') continue
      const width = d.viewer.GetCanvas().clientWidth
      if (!width) continue
      const o = d.viewer.GetOrigin() ?? { x: 0, y: 0 }
      d.viewer.SetView({ x: current.cx - o.x, y: current.cy - o.y, z: 0 } as Parameters<DxfViewer['SetView']>[0], current.upp * width)
      d.viewer.Render()
    }
    // Straight after drawing them: a WebGL canvas keeps its picture only until the page is painted.
    const out = overlayCanvas.current
    if (mode === 'overlay' && out && before.state === 'ok' && after.state === 'ok')
      composite(out, before.viewer.GetCanvas(), after.viewer.GetCanvas(), scratch, backdrop)
  }, [before, after, current.cx, current.cy, current.upp, size.w, size.h, mode, backdrop, scratch])

  // The viewer draws again by itself when its canvas is resized: draw the overlay again too.
  useEffect(() => {
    if (mode !== 'overlay' || before.state !== 'ok' || after.state !== 'ok') return
    const again = () => {
      const out = overlayCanvas.current
      if (!out) return
      before.viewer.Render()
      after.viewer.Render()
      composite(out, before.viewer.GetCanvas(), after.viewer.GetCanvas(), scratch, backdrop)
    }
    before.viewer.Subscribe('resized', again)
    after.viewer.Subscribe('resized', again)
    return () => {
      // Closing the view destroys the viewers first (useDrawing's cleanup runs before this one),
      // and a destroyed viewer throws on every call; its subscriptions went with it.
      for (const d of [before, after]) {
        try {
          d.viewer.Unsubscribe('resized', again)
        } catch {
          // already destroyed
        }
      }
    }
  }, [before, after, mode, backdrop, scratch])

  const paneRect = (target?: EventTarget | null) =>
    ((target instanceof Element ? target.closest('.dxf-pane') : null) ?? stage.current?.querySelector('.dxf-pane'))?.getBoundingClientRect()

  /** Zoom by k, keeping the drawing under (clientX, clientY) in place (the middle by default). */
  const zoomBy = (k: number, clientX?: number, clientY?: number, target?: EventTarget | null) => {
    const r = paneRect(target)
    if (!r || !fitted) return
    const px = (clientX ?? r.left + r.width / 2) - r.left - r.width / 2
    const py = (clientY ?? r.top + r.height / 2) - r.top - r.height / 2
    const nextZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom * k))
    const upp = fitted.upp / nextZoom
    const x = current.cx + px * current.upp
    const y = current.cy - py * current.upp
    setView({ cx: x - px * upp, cy: y + py * upp, upp, fit: false })
  }
  const fit = () => setView((v) => ({ ...v, fit: true }))

  /** Shows a change, with room around it. */
  const zoomTo = (box: Box) => {
    if (!fitted || !bounds || size.w <= 0 || size.h <= 0) return
    const least = Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY) * 0.02
    const w = Math.max(box.maxX - box.minX, least)
    const h = Math.max(box.maxY - box.minY, least)
    const upp = Math.min(fitted.upp / MIN_ZOOM, Math.max(fitted.upp / MAX_ZOOM, (w * 1.8) / size.w, (h * 1.8) / size.h))
    setView({ cx: (box.minX + box.maxX) / 2, cy: (box.minY + box.maxY) / 2, upp, fit: false })
  }
  const pick = (c: EntityChange) => {
    setPicked(c.id)
    const box = unite(c.box, c.beforeBox)
    if (box) zoomTo(box)
  }
  const pan = (dx: number, dy: number) => setView({ cx: current.cx - dx * current.upp, cy: current.cy + dy * current.upp, upp: current.upp, fit: false })

  // The wheel zooms (with Ctrl / ⌘ in a list, where the wheel scrolls the list).
  const wheel = useRef({ wheelZoom, zoomBy })
  wheel.current = { wheelZoom, zoomBy }
  useEffect(() => {
    const el = stage.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (!wheel.current.wheelZoom && !e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      wheel.current.zoomBy(Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015)), e.clientX, e.clientY, e.target)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  // Dragging moves the drawings (or, on the handle, the swipe line).
  const drag = useRef<{ kind: 'pan' | 'swipe'; x: number; y: number; view: View; id: number } | null>(null)
  const moveSwipe = (clientX: number) => {
    const r = paneRect()
    if (r) setSwipe(Math.min(1, Math.max(0, (clientX - r.left) / r.width)))
  }
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return
    const onHandle = (e.target as HTMLElement).closest('.img-swipe-handle')
    drag.current = { kind: onHandle ? 'swipe' : 'pan', x: e.clientX, y: e.clientY, view: current, id: e.pointerId }
    e.currentTarget.setPointerCapture(e.pointerId)
    if (onHandle) moveSwipe(e.clientX)
  }
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    if (d.kind === 'swipe') return moveSwipe(e.clientX)
    const v = d.view
    setView({ cx: v.cx - (e.clientX - d.x) * v.upp, cy: v.cy + (e.clientY - d.y) * v.upp, upp: v.upp, fit: false })
  }
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current?.id === e.pointerId) drag.current = null
  }
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return
    const keys: Record<string, () => void> = {
      '+': () => zoomBy(STEP),
      '=': () => zoomBy(STEP),
      '-': () => zoomBy(1 / STEP),
      '0': fit,
      Escape: () => setPicked(null),
      ArrowLeft: () => pan(40, 0),
      ArrowRight: () => pan(-40, 0),
      ArrowUp: () => pan(0, 40),
      ArrowDown: () => pan(0, -40)
    }
    if (keys[e.key]) {
      e.preventDefault()
      keys[e.key]()
    }
  }

  const sides: Side[] = both ? ['before', 'after'] : file.oldOid ? ['before'] : ['after']
  const label = (side: Side) => sideName(file, side)

  /** What to say instead of the drawing, if anything. */
  const problem = (side: Side): ReactNode | null => {
    const f = side === 'before' ? beforeFile : afterFile
    const d = side === 'before' ? before : after
    if (f.state === 'too-large')
      return (
        <span>
          This version is {formatSize(f.size)}, more than the 20 MB shown without asking.{' '}
          <button type="button" className="small" onClick={side === 'before' ? loadBefore : loadAfter}>
            Show it
          </button>
        </span>
      )
    if (f.state === 'lfs') return 'Stored with Git LFS: the repository has only a pointer to this drawing, not the drawing itself.'
    if (f.state === 'missing') return 'This version isn’t available any more.'
    if (f.state === 'error') return `Couldn’t load this version: ${f.message}`
    if (d.state === 'error') return d.message
    if (f.state === 'loading' || d.state === 'loading') return 'Loading…'
    return null
  }

  /** Where a box in the drawing is in a pane, in CSS pixels. */
  const onScreen = (box: Box) => ({
    x: (box.minX - current.cx) / current.upp + size.w / 2,
    y: size.h / 2 - (box.maxY - current.cy) / current.upp,
    w: (box.maxX - box.minX) / current.upp,
    h: (box.maxY - box.minY) / current.upp
  })

  /** Where a change is in one view: the version before, after, or the overlay of both. */
  const boxesIn = (c: EntityChange, where: Side | 'overlay'): Box[] => {
    const list =
      where === 'overlay'
        ? [c.box, c.beforeBox]
        : where === 'before'
          ? c.kind === 'added'
            ? []
            : [c.beforeBox ?? c.box]
          : c.kind === 'removed'
            ? []
            : [c.box]
    return list.filter((b): b is Box => b !== null)
  }

  /**
   * Marks on the drawing: the picked change, and in the overlay what the colours can't show: a
   * restyled entity looks the same in both, and a change smaller than a few pixels is hard to see.
   */
  const marks = (where: Side | 'overlay') => {
    if (!result || size.w <= 0 || size.h <= 0) return null
    const items: ReactNode[] = []
    const visible = (r: { x: number; y: number; w: number; h: number }, pad: number) =>
      r.x + r.w + pad >= 0 && r.y + r.h + pad >= 0 && r.x - pad <= size.w && r.y - pad <= size.h
    if (where === 'overlay') {
      for (const c of result.changes) {
        if (items.length >= 2000) break
        if (hiddenKinds.has(c.kind) || c.id === picked) continue
        for (const [i, box] of boxesIn(c, where).entries()) {
          const r = onScreen(box)
          if (c.kind === 'restyled') {
            if (visible(r, 4)) items.push(<rect key={`${c.id}.${i}`} className="dxf-mark restyled" x={r.x - 3} y={r.y - 3} width={r.w + 6} height={r.h + 6} />)
          } else if (r.w < 6 && r.h < 6 && visible(r, 10)) {
            items.push(<circle key={`${c.id}.${i}`} className={`dxf-mark ring ${c.kind}`} cx={r.x + r.w / 2} cy={r.y + r.h / 2} r={9} />)
          }
        }
      }
    }
    if (pickedChange)
      for (const [i, box] of boxesIn(pickedChange, where).entries()) {
        const r = onScreen(box)
        items.push(<rect key={`picked.${i}`} className="dxf-mark picked" x={r.x - 6} y={r.y - 6} width={r.w + 12} height={r.h + 12} rx={3} />)
      }
    return items.length ? (
      <svg className="dxf-marks" width={size.w} height={size.h} aria-hidden="true">
        {items}
      </svg>
    ) : null
  }

  const pane = (side: Side) => {
    const p = problem(side)
    const style = mode === 'swipe' && side === 'after' ? { clipPath: `inset(0 0 0 ${swipe * 100}%)` } : undefined
    return (
      <div key={side} className={`img-pane dxf-pane ${side}`} style={style}>
        <div ref={side === 'before' ? setHostBefore : setHostAfter} className="dxf-host" />
        {mode !== 'overlay' && marks(side)}
        {(mode === 'side' || (mode === 'swipe' && side === 'before')) && <span className={`img-label ${side} ${both ? '' : 'only'}`}>{label(side)}</span>}
        {mode === 'swipe' && side === 'after' && <span className="img-label after">{label('after')}</span>}
        {p !== null && mode !== 'overlay' && <div className="img-message dxf-message">{p}</div>}
      </div>
    )
  }

  /** The overlay: both versions in one picture; it says what's wrong with either, if anything. */
  const overlayPane = () => {
    const problems = sides.map((s) => [s, problem(s)] as const).filter(([, p]) => p !== null)
    return (
      <div key="overlay" className="img-pane dxf-pane overlay">
        <canvas ref={overlayCanvas} className="dxf-overlay" />
        {marks('overlay')}
        {problems.length > 0 && (
          <div className="img-message dxf-message">
            {problems.length === 1 ? problems[0][1] : problems.map(([s, p]) => <div key={s}><strong>{label(s)}:</strong> {p}</div>)}
          </div>
        )}
      </div>
    )
  }

  const counts = (result?.changes ?? []).reduce<Record<ChangeKind, number>>((n, c) => ({ ...n, [c.kind]: n[c.kind] + 1 }), { added: 0, removed: 0, changed: 0, restyled: 0 })
  const shownChanges = (result?.changes ?? []).filter((c) => !hiddenKinds.has(c.kind)).sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || a.id - b.id)
  const toggleKind = (k: ChangeKind) =>
    setHiddenKinds((h) => {
      const next = new Set(h)
      if (!next.delete(k)) next.add(k)
      return next
    })

  /** The changes, entity by entity, beside the drawing. */
  const changeList = () => (
    <aside className="dxf-changes" aria-label="What changed in the drawing">
      {comparison.state === 'loading' && <p className="dxf-changes-note muted">Comparing the drawings…</p>}
      {comparison.state === 'error' && <p className="dxf-changes-note">Can’t list the changes: {comparison.message}</p>}
      {comparison.state === 'none' && <p className="dxf-changes-note muted">The changes are listed once both versions are loaded.</p>}
      {result && (
        <>
          <div className="dxf-kinds" role="group" aria-label="Show changes of these kinds">
            {KINDS.map((k) => (
              <button
                key={k}
                type="button"
                className={`small dxf-kind ${k} ${hiddenKinds.has(k) ? '' : 'active'}`}
                aria-pressed={!hiddenKinds.has(k)}
                disabled={counts[k] === 0}
                title={hiddenKinds.has(k) ? `Show ${KIND_LABEL[k].toLowerCase()} entities` : `Hide ${KIND_LABEL[k].toLowerCase()} entities`}
                onClick={() => toggleKind(k)}
              >
                <span className={`dxf-dot ${k}`} />
                {KIND_LABEL[k]} {counts[k].toLocaleString()}
              </button>
            ))}
          </div>
          {result.changes.length === 0 && (
            <p className="dxf-changes-note muted">
              {result.layers.length ? 'No entity changed: only the layers below.' : 'No entity changed. The file differs only in settings or the order of its contents.'}
            </p>
          )}
          {shownChanges.length > 0 && (
            <ul className="dxf-change-list">
              {shownChanges.slice(0, listLimit).map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    className={`dxf-change ${c.kind} ${picked === c.id ? 'picked' : ''}`}
                    aria-current={picked === c.id ? 'true' : undefined}
                    title={c.box || c.beforeBox ? 'Show it in the drawing' : 'It has no place in the drawing to show'}
                    onClick={() => pick(c)}
                  >
                    <span className={`dxf-dot ${c.kind}`} aria-label={KIND_LABEL[c.kind]} />
                    <span className="dxf-change-what">
                      <strong>{typeName(c.type)}</strong>
                      {c.label && <span className="dxf-change-label"> {c.label}</span>}
                    </span>
                    <span className="dxf-change-layer" title={`Layer ${c.layer}`}>
                      {c.layer}
                    </span>
                    {c.details.length > 0 && <span className="dxf-change-details">{c.details.join(' · ')}</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {shownChanges.length > listLimit && (
            <button type="button" className="small dxf-more" onClick={() => setListLimit((n) => n + LIST_PAGE)}>
              Show {Math.min(LIST_PAGE, shownChanges.length - listLimit).toLocaleString()} more of {(shownChanges.length - listLimit).toLocaleString()}
            </button>
          )}
          {result.layers.length > 0 && (
            <>
              <h4 className="dxf-changes-head">Layers</h4>
              <ul className="dxf-change-list">
                {result.layers.map((l) => (
                  <li key={`${l.kind}.${l.name}`} className={`dxf-change layer ${l.kind === 'restyled' ? 'restyled' : l.kind}`}>
                    <span className={`dxf-dot ${l.kind === 'restyled' ? 'restyled' : l.kind}`} aria-label={KIND_LABEL[l.kind]} />
                    <span className="dxf-change-what">
                      <strong>{l.name}</strong> {l.kind === 'added' ? 'added' : l.kind === 'removed' ? 'removed' : ''}
                    </span>
                    {l.details.length > 0 && <span className="dxf-change-details">{l.details.join(' · ')}</span>}
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </aside>
  )

  const notes = sides.flatMap((side) => {
    const d = side === 'before' ? before : after
    return d.state === 'ok' ? d.notes.map((n) => [side, n] as const) : []
  })

  const info = (side: Side) => {
    const f = side === 'before' ? beforeFile : afterFile
    const d = side === 'before' ? before : after
    const b = d.state === 'ok' ? d.bounds : null
    return [
      d.state === 'ok' ? `${d.layers.toLocaleString()} layer${d.layers === 1 ? '' : 's'}` : null,
      b ? `${number(b.maxX - b.minX)} × ${number(b.maxY - b.minY)} units` : null,
      f.state === 'ok' ? formatSize(f.size) : null
    ]
      .filter(Boolean)
      .join(' · ')
  }

  return (
    <div className={`img-diff dxf-diff ${fill ? 'fill' : 'boxed'}`}>
      <div className="img-diff-bar" role="toolbar" aria-label="Drawing comparison">
        {title && (
          <span className="img-diff-title" title={file.path}>
            {file.path}
          </span>
        )}
        {both && (
          <div className="segmented" role="group" aria-label="Compare">
            <button type="button" className={`small ${mode === 'side' ? 'active' : ''}`} aria-pressed={mode === 'side'} onClick={() => setMode('side')}>
              Side by side
            </button>
            <button type="button" className={`small ${mode === 'swipe' ? 'active' : ''}`} aria-pressed={mode === 'swipe'} onClick={() => setMode('swipe')}>
              Swipe
            </button>
            <button
              type="button"
              className={`small ${mode === 'overlay' ? 'active' : ''}`}
              aria-pressed={mode === 'overlay'}
              title="Both versions in one view: red only before, green only after"
              onClick={() => setMode('overlay')}
            >
              Overlay
            </button>
          </div>
        )}
        <span className="img-zoom" role="group" aria-label="Zoom">
          <button type="button" className="small" aria-label="Zoom out" title="Zoom out (−)" onClick={() => zoomBy(1 / STEP)}>
            −
          </button>
          <span className="img-zoom-value" aria-live="polite" title="Zoom, where 100% shows the whole drawing">
            {Math.round(zoom * 100).toLocaleString()}%
          </span>
          <button type="button" className="small" aria-label="Zoom in" title="Zoom in (+)" onClick={() => zoomBy(STEP)}>
            +
          </button>
          <button type="button" className={`small ${view.fit ? 'active' : ''}`} aria-pressed={view.fit} title="Show the whole drawing (0)" onClick={fit}>
            Fit
          </button>
        </span>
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
        {both && (
          <button
            type="button"
            className={`small dxf-list-toggle ${listShown ? 'active' : ''}`}
            aria-pressed={listShown}
            title={listShown ? 'Hide the list of changes' : 'List what changed, entity by entity'}
            onClick={() => setListPref(listShown ? 'hidden' : 'shown')}
          >
            Changes{result ? ` ${result.changes.length.toLocaleString()}` : ''}
          </button>
        )}
        {onShowText && (
          <button type="button" className="small" onClick={onShowText} title="Show the drawing’s text diff">
            Text
          </button>
        )}
        {onExpand && (
          <button type="button" className="small" onClick={onExpand} title="Open in a larger window">
            Larger
          </button>
        )}
      </div>
      {notes.length > 0 && (
        <div className="pdf-problems dxf-notes">
          {notes.map(([side, n], i) => (
            <div key={i}>
              <strong>{label(side)}:</strong> {n}
            </div>
          ))}
        </div>
      )}
      <div className="dxf-body">
      <div
        ref={stage}
        className={`img-stage dxf-stage ${mode} ${backdrop}`}
        tabIndex={0}
        aria-label={`${file.path}: ${both ? 'drawing before and after' : `drawing, ${label(sides[0]).toLowerCase()}`}. Drag to move, ${wheelZoom ? 'wheel' : 'Ctrl + wheel'} or + and − to zoom, 0 to show it all.`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={(e) => {
          if ((e.target as HTMLElement).closest('.img-swipe-handle, button')) return
          if (view.fit) zoomBy(3, e.clientX, e.clientY, e.target)
          else fit()
        }}
        onKeyDown={onKeyDown}
      >
        {sides.map(pane)}
        {mode === 'overlay' && overlayPane()}
        {mode === 'swipe' && (
          <div className="img-swipe-handle" style={{ left: `${swipe * 100}%` }} aria-hidden="true">
            <span className="img-swipe-knob">⟷</span>
          </div>
        )}
      </div>
      {listShown && changeList()}
      </div>
      {mode === 'swipe' && (
        <input
          className="img-swipe-range"
          type="range"
          min={0}
          max={100}
          value={Math.round(swipe * 100)}
          aria-label="Swipe: how much of the drawing before is shown"
          onChange={(e) => setSwipe(Number(e.target.value) / 100)}
        />
      )}
      <div className="img-diff-info">
        {sides.map((side) => (
          <span key={side} className={`img-info ${side}`}>
            <strong>{label(side)}</strong> {info(side)}
          </span>
        ))}
        {result && (
          <span className={result.changes.length || result.layers.length ? 'img-changed' : 'muted'}>
            {result.changes.length ? `${result.changes.length.toLocaleString()} ${result.changes.length === 1 ? 'entity' : 'entities'} changed` : 'No entity changed'}
            {result.layers.length ? `, ${result.layers.length.toLocaleString()} ${result.layers.length === 1 ? 'layer' : 'layers'}` : ''} · {result.unchanged.toLocaleString()} the same
          </span>
        )}
        {mode === 'overlay' && (
          <span className="kicad-legend" aria-label="Overlay colours">
            <span className="kicad-key gone" /> only before <span className="kicad-key added" /> only after <span className="kicad-key same" /> the same{' '}
            <span className="kicad-key restyled" /> restyled
          </span>
        )}
        <span className="spacer" />
        <span className="muted img-hint">Drag to move · {wheelZoom ? 'wheel' : 'Ctrl + wheel'} zooms · double-click to zoom in</span>
      </div>
    </div>
  )
}
