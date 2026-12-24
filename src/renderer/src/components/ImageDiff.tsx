// Images in a diff: the version before and after, side by side or one over the other with a swipe
// handle, zoomed and moved together. Only formats the browser itself shows (no extra decoders).
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import type { ImageBlob } from '../../../shared/api'
import { formatSize } from '../fileType'
import { errorMessage } from '../store'

const MIME: Record<string, string> = {
  png: 'image/png',
  apng: 'image/apng',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jfif: 'image/jpeg',
  pjpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  cur: 'image/x-icon'
}

const extension = (path: string) => /\.([A-Za-z0-9]+)$/.exec(path)?.[1].toLowerCase() ?? ''

/** The MIME type of an image the viewer can show, by file name; null for anything else. */
export const imageMime = (path: string): string | null => MIME[extension(path)] ?? null
export const isSvg = (path: string) => extension(path) === 'svg'
export const isPdf = (path: string) => extension(path) === 'pdf'
export const isDxf = (path: string) => extension(path) === 'dxf'
/** A draw.io (diagrams.net) diagram, in its own file format. */
export const isDrawio = (path: string) => extension(path) === 'drawio'

export interface ImageFile {
  path: string
  /** Absent for an added file. */
  oldOid?: string
  /** Absent for a deleted file. */
  newOid?: string
  /** What to call the two versions, if not Before and After (e.g. the sides of a conflict). */
  names?: { before: string; after: string }
  /** A KiCad 4–5 schematic (a .sch: other tools use the name too). */
  kicad?: boolean
  /** An EasyEDA schematic or board (a Standard one is a .json: its name alone doesn't tell). */
  easyeda?: boolean
}

/** What a viewer calls one version of the file. */
export function sideName(file: ImageFile, side: 'before' | 'after'): string {
  const both = !!file.oldOid && !!file.newOid
  if (file.names) return file.names[side]
  return side === 'before' ? (both ? 'Before' : 'Deleted') : both ? 'After' : 'Added'
}

// ---------------------------------------------------------------- loading

export type Loaded =
  | { state: 'loading' }
  /** url shows it (an <img>); blob is its bytes (pdf.js reads those: fetching a blob: URL is against the CSP). */
  | { state: 'ok'; url: string; size: number; blob: Blob }
  | { state: 'too-large'; size: number }
  | { state: 'lfs'; size: number }
  | { state: 'missing' }
  | { state: 'error'; message: string }

/** Object URLs by repository and blob id (a blob never changes). The oldest are let go. */
const cache = new Map<string, { url: string; size: number; blob: Blob }>()
const CACHE_MAX = 60

function remember(key: string, value: { url: string; size: number; blob: Blob }): void {
  cache.delete(key)
  cache.set(key, value)
  while (cache.size > CACHE_MAX) {
    const [oldest, v] = cache.entries().next().value!
    cache.delete(oldest)
    URL.revokeObjectURL(v.url)
  }
}

function toBlob(blob: Extract<ImageBlob, { status: 'ok' }>, mime: string): Blob {
  const bin = atob(blob.data)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new Blob([bytes], { type: mime })
}

/** Versions the user chose to load although they are big ("Load it anyway"), so it isn't asked again. */
const forced = new Set<string>()

/** One version of a file in a diff, loaded once per blob (as an object URL). Also used for PDFs. */
export function useImageVersion(repoId: string, oid: string | undefined, path: string): [Loaded, () => void] {
  const key = `${repoId}:${oid}`
  const [loaded, setLoaded] = useState<Loaded>(() => {
    const hit = oid ? cache.get(key) : undefined
    return hit ? { state: 'ok', ...hit } : { state: 'loading' }
  })
  const [, setForced] = useState(0)
  const force = forced.has(key)

  useEffect(() => {
    if (!oid) return
    const hit = cache.get(key)
    if (hit) {
      setLoaded({ state: 'ok', ...hit })
      return
    }
    let live = true
    setLoaded({ state: 'loading' })
    window.api.imageBlob(repoId, oid, path, force).then(
      (blob) => {
        if (!live) return
        if (blob.status === 'ok') {
          const bytes = toBlob(blob, imageMime(path) ?? 'application/octet-stream')
          const value = { url: URL.createObjectURL(bytes), size: blob.size, blob: bytes }
          remember(key, value)
          setLoaded({ state: 'ok', ...value })
        } else setLoaded(blob.status === 'missing' ? { state: 'missing' } : { state: blob.status, size: blob.size })
      },
      (e) => live && setLoaded({ state: 'error', message: errorMessage(e) })
    )
    return () => {
      live = false
    }
  }, [repoId, oid, path, key, force])

  return [
    loaded,
    () => {
      forced.add(key)
      setForced((n) => n + 1)
    }
  ]
}

// ---------------------------------------------------------------- preferences

export type Mode = 'side' | 'swipe'
type Backdrop = 'checker' | 'light' | 'dark'
const MODE_KEY = 'diffstation.imageDiff.mode'
const BACKDROP_KEY = 'diffstation.imageDiff.backdrop'

function stored<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const v = localStorage.getItem(key) as T | null
    return v && allowed.includes(v) ? v : fallback
  } catch {
    return fallback
  }
}

export function usePref<T extends string>(key: string, allowed: readonly T[], fallback: T): [T, (v: T) => void] {
  // Kept with its key: a viewer that learns what it shows only later (EasyEDA files) switches keys.
  const [state, setState] = useState<{ key: string; value: T }>(() => ({ key, value: stored(key, allowed, fallback) }))
  const value = state.key === key ? state.value : stored(key, allowed, fallback)
  const set = (v: T) => {
    setState({ key, value: v })
    try {
      localStorage.setItem(key, v)
    } catch {
      // Not remembered, still used.
    }
  }
  return [value, set]
}

// ---------------------------------------------------------------- view (zoom and position)

interface View {
  scale: number
  /** Offset of the images' centre from the pane's centre, in screen pixels. */
  x: number
  y: number
  /** Following the pane's size (Fit). */
  fit: boolean
}

const MIN_SCALE = 0.02
const MAX_SCALE = 64
const clampScale = (s: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, s))
const STEPS = [0.05, 0.1, 0.125, 0.25, 1 / 3, 0.5, 2 / 3, 1, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64]
const nextStep = (s: number, dir: 1 | -1) =>
  dir > 0 ? (STEPS.find((v) => v > s * 1.001) ?? MAX_SCALE) : ([...STEPS].reverse().find((v) => v < s / 1.001) ?? MIN_SCALE)

interface Props {
  repoId: string
  file: ImageFile
  /** Fill the space given (one file, or the larger window); otherwise a fixed height in a list. */
  fill?: boolean
  /** The mouse wheel zooms; otherwise only with Ctrl or ⌘ (so a list still scrolls). */
  wheelZoom?: boolean
  /** Show the file name above the images. */
  title?: boolean
  /** Open these images in a larger window. */
  onExpand?(): void
  /** An SVG: switch to its text diff. */
  onShowText?(): void
  /** More buttons for the toolbar (like the file's history). */
  extra?: ReactNode
}

export function ImageDiff({ repoId, file, fill = false, wheelZoom = false, title = false, onExpand, onShowText, extra }: Props) {
  const [before, loadBefore] = useImageVersion(repoId, file.oldOid, file.path)
  const [after, loadAfter] = useImageVersion(repoId, file.newOid, file.path)
  const both = !!file.oldOid && !!file.newOid
  const [prefMode, setMode] = usePref<Mode>(MODE_KEY, ['side', 'swipe'], 'side')
  const mode: Mode = both ? prefMode : 'side'
  const [backdrop, setBackdrop] = usePref<Backdrop>(BACKDROP_KEY, ['checker', 'light', 'dark'], 'checker')
  // By image URL, so a version shown again (the same blob in another diff) keeps its size.
  const [dims, setDims] = useState<Record<string, [number, number]>>({})
  const [brokenUrls, setBrokenUrls] = useState<Record<string, boolean>>({})
  const urlOf = (l: Loaded) => (l.state === 'ok' ? l.url : '')
  const sizes = { before: dims[urlOf(before)], after: dims[urlOf(after)] }
  const broken = { before: !!brokenUrls[urlOf(before)], after: !!brokenUrls[urlOf(after)] }
  const [view, setView] = useState<View>({ scale: 1, x: 0, y: 0, fit: true })
  const [swipe, setSwipe] = useState(0.5)
  const stage = useRef<HTMLDivElement>(null)
  const [pane, setPane] = useState<{ w: number; h: number }>({ w: 0, h: 0 })

  // Another file or version shown here: fit again.
  useEffect(() => {
    setView({ scale: 1, x: 0, y: 0, fit: true })
  }, [file.path, file.oldOid, file.newOid])

  /** The size of one pane (both panes are the same size). */
  useLayoutEffect(() => {
    const el = stage.current
    if (!el) return
    const measure = () => {
      const first = el.querySelector<HTMLElement>('.img-pane')
      if (first) setPane({ w: first.clientWidth, h: first.clientHeight })
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [mode, both])

  const natural = [sizes.before, sizes.after].filter((s): s is [number, number] => !!s)
  const maxW = Math.max(1, ...natural.map((s) => s[0]))
  const maxH = Math.max(1, ...natural.map((s) => s[1]))
  const fitScale = pane.w && natural.length ? clampScale(Math.min(1, (pane.w - 24) / maxW, (pane.h - 24) / maxH)) : 1
  const scale = view.fit ? fitScale : view.scale
  const x = view.fit ? 0 : view.x
  const y = view.fit ? 0 : view.y

  /** Zoom to `next`, keeping the point (px, py) (from the pane's centre) where it is. */
  const zoomTo = useCallback(
    (next: number, px = 0, py = 0) => {
      setView((v) => {
        const cur = v.fit ? fitScale : v.scale
        const cx = v.fit ? 0 : v.x
        const cy = v.fit ? 0 : v.y
        const s = clampScale(next)
        const k = s / cur
        return { scale: s, x: px - (px - cx) * k, y: py - (py - cy) * k, fit: false }
      })
    },
    [fitScale]
  )
  const fit = () => setView((v) => ({ ...v, fit: true }))
  const actual = () => zoomTo(1)
  const step = (dir: 1 | -1) => zoomTo(nextStep(scale, dir))

  // The wheel zooms around the pointer (a non-passive listener, to keep the page from scrolling).
  const wheel = useRef({ wheelZoom, scale, zoomTo })
  wheel.current = { wheelZoom, scale, zoomTo }
  useEffect(() => {
    const el = stage.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      const { wheelZoom, scale, zoomTo } = wheel.current
      if (!wheelZoom && !e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      const paneEl = (e.target as HTMLElement).closest('.img-pane') ?? el
      const r = paneEl.getBoundingClientRect()
      const factor = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015))
      zoomTo(scale * factor, e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  // Dragging moves the images (or, on the handle, the swipe line).
  const drag = useRef<{ kind: 'pan' | 'swipe'; startX: number; startY: number; x: number; y: number; id: number } | null>(null)
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    const onHandle = (e.target as HTMLElement).closest('.img-swipe-handle')
    drag.current = { kind: onHandle ? 'swipe' : 'pan', startX: e.clientX, startY: e.clientY, x, y, id: e.pointerId }
    e.currentTarget.setPointerCapture(e.pointerId)
    if (onHandle) moveSwipe(e.clientX)
  }
  const moveSwipe = (clientX: number) => {
    const p = stage.current?.querySelector('.img-pane')?.getBoundingClientRect()
    if (p) setSwipe(Math.min(1, Math.max(0, (clientX - p.left) / p.width)))
  }
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    if (d.kind === 'swipe') return moveSwipe(e.clientX)
    setView({ scale, x: d.x + e.clientX - d.startX, y: d.y + e.clientY - d.startY, fit: false })
  }
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current?.id === e.pointerId) drag.current = null
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    const pan = (dx: number, dy: number) => setView({ scale, x: x + dx, y: y + dy, fit: false })
    const keys: Record<string, () => void> = {
      '+': () => step(1),
      '=': () => step(1),
      '-': () => step(-1),
      '0': fit,
      '1': actual,
      ArrowLeft: () => pan(40, 0),
      ArrowRight: () => pan(-40, 0),
      ArrowUp: () => pan(0, 40),
      ArrowDown: () => pan(0, -40)
    }
    const run = keys[e.key]
    if (run && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault()
      run()
    }
  }

  const label = (side: 'before' | 'after') => sideName(file, side)
  const picture = (side: 'before' | 'after', loaded: Loaded, load: () => void) => {
    const message = (text: ReactNode) => <div className="img-message">{text}</div>
    if (loaded.state === 'loading') return message('Loading…')
    if (loaded.state === 'missing') return message('This version isn’t available any more.')
    if (loaded.state === 'error') return message(`Couldn’t load this version: ${loaded.message}`)
    if (loaded.state === 'lfs')
      return message(
        <>
          Stored with Git LFS{loaded.size ? ` (${formatSize(loaded.size)})` : ''}: the repository has only a pointer to this image,
          not the image itself.
        </>
      )
    if (loaded.state === 'too-large')
      return message(
        <>
          This version is {formatSize(loaded.size)}, more than the 20 MB shown without asking.{' '}
          <button type="button" className="small" onClick={load}>
            Show it
          </button>
        </>
      )
    if (broken[side]) return message('Can’t show this image: the file is damaged, or in a form this viewer doesn’t read.')
    const nat = sizes[side]
    return (
      <img
        key={loaded.url}
        src={loaded.url}
        alt={`${label(side)}: ${file.path}`}
        draggable={false}
        className={scale >= 2 ? 'pixelated' : undefined}
        style={
          nat
            ? { width: nat[0] * scale, height: nat[1] * scale, transform: `translate(calc(-50% + ${x}px), calc(-50% + ${y}px))` }
            : { visibility: 'hidden' }
        }
        onLoad={(e) => {
          const img = e.currentTarget
          // An SVG without a size reports 0: give it a usual one.
          const w = img.naturalWidth || 300
          const h = img.naturalHeight || 150
          setDims((d) => ({ ...d, [loaded.url]: [w, h] }))
        }}
        onError={() => setBrokenUrls((b) => ({ ...b, [loaded.url]: true }))}
      />
    )
  }

  const sides: ('before' | 'after')[] = both ? ['before', 'after'] : file.oldOid ? ['before'] : ['after']
  const info = (side: 'before' | 'after') => {
    const loaded = side === 'before' ? before : after
    const nat = sizes[side]
    const parts = [nat ? `${nat[0].toLocaleString()} × ${nat[1].toLocaleString()}` : null, loaded.state === 'ok' ? formatSize(loaded.size) : null]
    return parts.filter(Boolean).join(' · ')
  }
  const dimsChanged = both && sizes.before && sizes.after && (sizes.before[0] !== sizes.after[0] || sizes.before[1] !== sizes.after[1])
  const sizeDelta = both && before.state === 'ok' && after.state === 'ok' ? after.size - before.size : null

  return (
    <div className={`img-diff ${fill ? 'fill' : 'boxed'}`}>
      <div className="img-diff-bar" role="toolbar" aria-label="Image comparison">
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
          <button type="button" className="small" aria-label="Zoom out" title="Zoom out (−)" onClick={() => step(-1)}>
            −
          </button>
          <span className="img-zoom-value" aria-live="polite">
            {Math.round(scale * 100)}%
          </span>
          <button type="button" className="small" aria-label="Zoom in" title="Zoom in (+)" onClick={() => step(1)}>
            +
          </button>
          <button type="button" className={`small ${view.fit ? 'active' : ''}`} aria-pressed={view.fit} title="Fit in the window (0)" onClick={fit}>
            Fit
          </button>
          <button type="button" className="small" title="Actual size (1)" onClick={actual}>
            100%
          </button>
        </span>
        <div className="segmented img-backdrop" role="group" aria-label="Background">
          {(['checker', 'light', 'dark'] as const).map((b) => (
            <button
              key={b}
              type="button"
              className={`small ${backdrop === b ? 'active' : ''}`}
              aria-pressed={backdrop === b}
              aria-label={`${b === 'checker' ? 'Checkerboard' : b === 'light' ? 'Light' : 'Dark'} background`}
              title={`${b === 'checker' ? 'Checkerboard' : b === 'light' ? 'Light' : 'Dark'} background (to see transparency)`}
              onClick={() => setBackdrop(b)}
            >
              <span className={`img-swatch ${b}`} />
            </button>
          ))}
        </div>
        <span className="spacer" />
        {extra}
        {onShowText && (
          <button type="button" className="small" onClick={onShowText} title="Show the SVG’s text diff">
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
        className={`img-stage ${mode} ${backdrop}`}
        tabIndex={0}
        aria-label={`${file.path}: ${both ? 'before and after' : label(sides[0]).toLowerCase()}. Drag to move, ${wheelZoom ? 'wheel' : 'Ctrl + wheel'} or + and − to zoom, 0 to fit.`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={(e) => {
          if ((e.target as HTMLElement).closest('.img-swipe-handle, button')) return
          if (view.fit) {
            const r = (e.target as HTMLElement).closest('.img-pane')?.getBoundingClientRect()
            zoomTo(Math.max(1, fitScale * 2), r ? e.clientX - r.left - r.width / 2 : 0, r ? e.clientY - r.top - r.height / 2 : 0)
          } else fit()
        }}
        onKeyDown={onKeyDown}
      >
        {mode === 'side' ? (
          sides.map((side) => (
            <div key={side} className={`img-pane ${side}`}>
              <span className={`img-label ${side} ${both ? '' : 'only'}`}>{label(side)}</span>
              {picture(side, side === 'before' ? before : after, side === 'before' ? loadBefore : loadAfter)}
            </div>
          ))
        ) : (
          <div className="img-pane swipe">
            <div className="img-layer">{picture('before', before, loadBefore)}</div>
            <div className="img-layer top" style={{ clipPath: `inset(0 0 0 ${swipe * 100}%)` }}>
              {picture('after', after, loadAfter)}
            </div>
            <span className="img-label before">{label('before')}</span>
            <span className="img-label after">{label('after')}</span>
            <div className="img-swipe-handle" style={{ left: `${swipe * 100}%` }} aria-hidden="true">
              <span className="img-swipe-knob">⟷</span>
            </div>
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
          aria-label="Swipe: how much of the image before is shown"
          onChange={(e) => setSwipe(Number(e.target.value) / 100)}
        />
      )}
      <div className="img-diff-info">
        {sides.map((side) => (
          <span key={side} className={`img-info ${side}`}>
            <strong>{label(side)}</strong> {info(side)}
            {side === 'after' && dimsChanged && <span className="img-changed"> · size changed</span>}
            {side === 'after' && sizeDelta !== null && sizeDelta !== 0 && (
              <span className={sizeDelta > 0 ? 'diff-added' : 'diff-removed'}>
                {' '}
                ({sizeDelta > 0 ? '+' : '−'}
                {formatSize(Math.abs(sizeDelta))})
              </span>
            )}
          </span>
        ))}
        <span className="spacer" />
        <span className="muted img-hint">Drag to move · {wheelZoom ? 'wheel' : 'Ctrl + wheel'} zooms · double-click to zoom</span>
      </div>
    </div>
  )
}

/** The images (or another viewer, as children) of one file in a large window over the app. */
export function ImageDiffDialog({ repoId, file, onClose, children }: { repoId: string; file: ImageFile; onClose(): void; children?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  return (
    <dialog
      ref={ref}
      className="dialog img-dialog"
      aria-label={`Compare images: ${file.path}`}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
    >
      <div className="img-dialog-head">
        <h2 title={file.path}>{file.path}</h2>
        <button type="button" onClick={onClose}>
          Close
        </button>
      </div>
      {children ?? <ImageDiff repoId={repoId} file={file} fill wheelZoom />}
    </dialog>
  )
}
