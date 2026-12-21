// DXF drawings in a diff: the drawing before and after, side by side or one over the other with a
// swipe handle, moved and zoomed together. Drawn with dxf-viewer (WebGL, through three.js), loaded
// only when a drawing is shown; the file is read and prepared in a worker. Both views share one
// position in the drawing's own coordinates, so the two versions line up even when their geometry
// moved. Text uses Liberation Sans, from the fonts pdf.js already brings.
import { DxfViewer } from 'dxf-viewer'
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react'
import { formatSize } from '../fileType'
import DxfWorker from './dxfWorker?worker'
import { useImageVersion, usePref, type ImageFile, type Loaded, type Mode } from './ImageDiff'

type Side = 'before' | 'after'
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
    const viewer = new DxfViewer(host, { autoResize: true, antialias: true })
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
  const [prefMode, setMode] = usePref<Mode>('gitdesk.dxfDiff.mode', ['side', 'swipe'], 'side')
  const mode: Mode = both ? prefMode : 'side'
  const [backdrop, setBackdrop] = usePref<Backdrop>('gitdesk.dxfDiff.backdrop', ['dark', 'light'], 'dark')
  const [swipe, setSwipe] = useState(0.5)
  const stage = useRef<HTMLDivElement>(null)
  const [hostBefore, setHostBefore] = useState<HTMLDivElement | null>(null)
  const [hostAfter, setHostAfter] = useState<HTMLDivElement | null>(null)
  const near = useNearView(stage)
  const before = useDrawing(hostBefore, file.oldOid ? beforeFile : null, near, BACKGROUND[backdrop])
  const after = useDrawing(hostAfter, file.newOid ? afterFile : null, near, BACKGROUND[backdrop])
  const [view, setView] = useState<View>({ cx: 0, cy: 0, upp: 1, fit: true })
  const [size, setSize] = useState({ w: 0, h: 0 })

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
  }, [before, after, current.cx, current.cy, current.upp, size.w, size.h, mode])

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
  const label = (side: Side) => (side === 'before' ? (both ? 'Before' : 'Deleted') : both ? 'After' : 'Added')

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

  const pane = (side: Side) => {
    const p = problem(side)
    const style = mode === 'swipe' && side === 'after' ? { clipPath: `inset(0 0 0 ${swipe * 100}%)` } : undefined
    return (
      <div key={side} className={`img-pane dxf-pane ${side}`} style={style}>
        <div ref={side === 'before' ? setHostBefore : setHostAfter} className="dxf-host" />
        {(mode === 'side' || side === 'before') && <span className={`img-label ${side} ${both ? '' : 'only'}`}>{label(side)}</span>}
        {mode === 'swipe' && side === 'after' && <span className="img-label after">After</span>}
        {p !== null && <div className="img-message dxf-message">{p}</div>}
      </div>
    )
  }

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
        {mode === 'swipe' && (
          <div className="img-swipe-handle" style={{ left: `${swipe * 100}%` }} aria-hidden="true">
            <span className="img-swipe-knob">⟷</span>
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
        <span className="spacer" />
        <span className="muted img-hint">Drag to move · {wheelZoom ? 'wheel' : 'Ctrl + wheel'} zooms · double-click to zoom in</span>
      </div>
    </div>
  )
}
