// PDFs in a diff: every page of the version before and after, in one scrolling list with page N next
// to page N, side by side or one over the other with a swipe handle, zoomed together. Drawn with
// pdf.js (loaded only when a PDF is shown); pages are drawn when scrolled into view and let go after.
// The legacy build: pdf.js 6 uses JavaScript newer than Electron's Chromium (Map.getOrInsertComputed),
// which the legacy build fills in.
import { getDocument, GlobalWorkerOptions, PasswordException, type PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs'
import PdfWorker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { formatSize } from '../fileType'
import { useImageVersion, usePref, type ImageFile, type Loaded, type Mode } from './ImageDiff'

let worker: Worker | null = null
function ensureWorker(): void {
  if (worker) return
  worker = new PdfWorker()
  GlobalWorkerOptions.workerPort = worker
}

const asset = (folder: string) => new URL(`pdfjs/${folder}/`, document.baseURI).href

interface PageSize {
  w: number
  h: number
}

type Doc = { state: 'loading' } | { state: 'ok'; pdf: PDFDocumentProxy; pages: PageSize[] } | { state: 'error'; message: string } | { state: 'none' }

/** Open a loaded version with pdf.js and read every page's size (cheap: nothing is drawn). */
function usePdf(loaded: Loaded | null): Doc {
  const [doc, setDoc] = useState<Doc>(loaded ? { state: 'loading' } : { state: 'none' })
  const file = loaded?.state === 'ok' ? loaded.blob : null
  useEffect(() => {
    if (!loaded) return setDoc({ state: 'none' })
    if (!file) return setDoc({ state: 'loading' })
    let live = true
    let opened: PDFDocumentProxy | null = null
    setDoc({ state: 'loading' })
    ensureWorker()
    ;(async () => {
      try {
        const data = new Uint8Array(await file.arrayBuffer())
        const task = getDocument({
          data,
          cMapUrl: asset('cmaps'),
          cMapPacked: true,
          standardFontDataUrl: asset('standard_fonts'),
          wasmUrl: asset('wasm'),
          iccUrl: asset('iccs'),
          enableXfa: false
        })
        // A password-protected PDF: don't ask, say so.
        task.onPassword = () => {
          void task.destroy()
        }
        const pdf = await task.promise
        opened = pdf
        const pages: PageSize[] = []
        for (let i = 1; i <= pdf.numPages; i++) {
          const v = (await pdf.getPage(i)).getViewport({ scale: 1 })
          pages.push({ w: v.width, h: v.height })
        }
        if (live) setDoc({ state: 'ok', pdf, pages })
      } catch (e) {
        if (!live) return
        const message =
          e instanceof PasswordException || /password/i.test(String((e as Error)?.message))
            ? 'This PDF is protected with a password, so it can’t be shown here.'
            : `Can’t show this PDF: ${(e as Error)?.message ?? e}`
        setDoc({ state: 'error', message })
      }
    })()
    return () => {
      live = false
      void opened?.loadingTask.destroy()
    }
  }, [file, !!loaded])
  return doc
}

/** The text on every page, to mark the pages whose text changed. */
function usePageTexts(doc: Doc): (string | null)[] {
  const [texts, setTexts] = useState<(string | null)[]>([])
  useEffect(() => {
    setTexts([])
    if (doc.state !== 'ok') return
    let live = true
    ;(async () => {
      const out: (string | null)[] = []
      for (let i = 1; i <= doc.pdf.numPages && live; i++) {
        try {
          const content = await (await doc.pdf.getPage(i)).getTextContent()
          out.push(content.items.map((it) => ('str' in it ? it.str : '')).join(' ').replace(/\s+/g, ' ').trim())
        } catch {
          out.push(null)
        }
        // Show progress every few pages without re-rendering for each one.
        if (live && (i % 8 === 0 || i === doc.pdf.numPages)) setTexts([...out])
      }
    })()
    return () => {
      live = false
    }
  }, [doc])
  return texts
}

const MIN_SCALE = 0.1
const MAX_SCALE = 8
const clampScale = (s: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, s))
const STEPS = [0.25, 1 / 3, 0.5, 2 / 3, 0.75, 0.9, 1, 1.25, 1.5, 2, 3, 4, 6, 8]
const nextStep = (s: number, dir: 1 | -1) =>
  dir > 0 ? (STEPS.find((v) => v > s * 1.001) ?? MAX_SCALE) : ([...STEPS].reverse().find((v) => v < s / 1.001) ?? MIN_SCALE)
/** No canvas bigger than this many pixels (memory): very large zooms are drawn a little softer. */
const MAX_PIXELS = 16_000_000

/** One page drawn on a canvas while it is near the visible part of the list. */
function PdfPage({ pdf, number, size, scale, visible }: { pdf: PDFDocumentProxy; number: number; size: PageSize; scale: number; visible: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const w = Math.round(size.w * scale)
  const h = Math.round(size.h * scale)
  useEffect(() => {
    const el = canvas.current
    if (!el) return
    if (!visible) {
      // Far from view: let the pixels go.
      el.width = 0
      el.height = 0
      el.dataset.drawn = ''
      return
    }
    let cancelled = false
    let task: { cancel(): void; promise: Promise<void> } | null = null
    // Wait a moment while zooming, so only the last zoom is drawn.
    const timer = setTimeout(async () => {
      try {
        const page = await pdf.getPage(number)
        if (cancelled) return
        let ratio = (window.devicePixelRatio || 1) * scale
        const pixels = size.w * size.h * ratio * ratio
        if (pixels > MAX_PIXELS) ratio *= Math.sqrt(MAX_PIXELS / pixels)
        const viewport = page.getViewport({ scale: ratio })
        const off = document.createElement('canvas')
        off.width = Math.ceil(viewport.width)
        off.height = Math.ceil(viewport.height)
        task = page.render({ canvas: off, viewport })
        await task.promise
        if (cancelled) return
        el.width = off.width
        el.height = off.height
        el.getContext('2d')!.drawImage(off, 0, 0)
        el.dataset.drawn = String(scale)
      } catch {
        // Cancelled, or a page pdf.js can't draw: it stays blank.
      }
    }, 60)
    return () => {
      cancelled = true
      clearTimeout(timer)
      task?.cancel()
    }
  }, [pdf, number, scale, visible, size.w, size.h])
  return <canvas ref={canvas} className="pdf-canvas" style={{ width: w, height: h }} aria-label={`Page ${number}`} />
}

/** Watch which rows are near the visible part of the list. */
function useVisibleRows(root: HTMLElement | null, count: number): Set<number> {
  const [visible, setVisible] = useState<Set<number>>(() => new Set())
  const observer = useRef<IntersectionObserver | null>(null)
  useEffect(() => {
    if (!root) return
    const io = new IntersectionObserver(
      (entries) => {
        setVisible((prev) => {
          const next = new Set(prev)
          for (const e of entries) {
            const i = Number((e.target as HTMLElement).dataset.row)
            if (e.isIntersecting) next.add(i)
            else next.delete(i)
          }
          return next
        })
      },
      { root, rootMargin: '600px 200px' }
    )
    observer.current = io
    root.querySelectorAll<HTMLElement>('.pdf-row').forEach((r) => io.observe(r))
    return () => io.disconnect()
  }, [root, count])
  return visible
}

interface Props {
  repoId: string
  file: ImageFile
  fill?: boolean
  title?: boolean
  onExpand?(): void
  onShowText?(): void
  extra?: ReactNode
}

export default function PdfDiff({ repoId, file, fill = false, title = false, onExpand, onShowText, extra }: Props) {
  const [beforeFile, loadBefore] = useImageVersion(repoId, file.oldOid, file.path)
  const [afterFile, loadAfter] = useImageVersion(repoId, file.newOid, file.path)
  const before = usePdf(file.oldOid ? beforeFile : null)
  const after = usePdf(file.newOid ? afterFile : null)
  const beforeTexts = usePageTexts(before)
  const afterTexts = usePageTexts(after)
  const both = !!file.oldOid && !!file.newOid
  const [prefMode, setMode] = usePref<Mode>('gitdesk.pdfDiff.mode', ['side', 'swipe'], 'side')
  const mode: Mode = both ? prefMode : 'side'
  const [view, setView] = useState<{ scale: number; fit: boolean }>({ scale: 1, fit: true })
  const [swipe, setSwipe] = useState(0.5)
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(0)
  const anchor = useRef<{ x: number; y: number; k: number } | null>(null)

  const pagesBefore = before.state === 'ok' ? before.pages : []
  const pagesAfter = after.state === 'ok' ? after.pages : []
  const rows = Math.max(pagesBefore.length, pagesAfter.length)
  const maxW = Math.max(1, ...pagesBefore.map((p) => p.w), ...pagesAfter.map((p) => p.w))
  const columns = mode === 'side' && both ? 2 : 1
  const fitScale = width ? clampScale((width / columns - 40) / maxW) : 1
  const scale = view.fit ? fitScale : view.scale
  const visible = useVisibleRows(scroller, rows)

  useLayoutEffect(() => {
    if (!scroller) return
    const measure = () => setWidth(scroller.clientWidth)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(scroller)
    return () => ro.disconnect()
  }, [scroller])

  // A new file: fit again and go back to the top.
  useEffect(() => {
    setView({ scale: 1, fit: true })
    scroller?.scrollTo(0, 0)
  }, [file.path, file.oldOid, file.newOid])

  /** Zoom to `next`, keeping the point (x, y) of the list (from its top left corner as seen) in place. */
  const zoomTo = (next: number, x?: number, y?: number) => {
    const s = clampScale(next)
    if (scroller) {
      const px = x ?? scroller.clientWidth / 2
      const py = y ?? scroller.clientHeight / 2
      anchor.current = { x: px, y: py, k: s / scale }
    }
    setView({ scale: s, fit: false })
  }
  const prevScale = useRef(scale)
  useLayoutEffect(() => {
    const a = anchor.current
    if (scroller && a && prevScale.current !== scale) {
      scroller.scrollLeft = (scroller.scrollLeft + a.x) * a.k - a.x
      scroller.scrollTop = (scroller.scrollTop + a.y) * a.k - a.y
    }
    anchor.current = null
    prevScale.current = scale
  }, [scale, scroller])

  // Ctrl / ⌘ + wheel zooms (the wheel alone scrolls through the pages).
  const wheel = useRef({ scale, zoomTo })
  wheel.current = { scale, zoomTo }
  useEffect(() => {
    if (!scroller) return
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      const r = scroller.getBoundingClientRect()
      wheel.current.zoomTo(wheel.current.scale * Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015)), e.clientX - r.left, e.clientY - r.top)
    }
    scroller.addEventListener('wheel', onWheel, { passive: false })
    return () => scroller.removeEventListener('wheel', onWheel)
  }, [scroller])

  // Dragging moves around the pages (or, on a handle, the swipe line).
  const drag = useRef<{ kind: 'pan' | 'swipe'; x: number; y: number; left: number; top: number; id: number; cell?: DOMRect } | null>(null)
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !scroller || (e.target as HTMLElement).closest('button, input')) return
    const handle = (e.target as HTMLElement).closest('.pdf-swipe')
    const cell = handle?.getBoundingClientRect()
    drag.current = { kind: handle ? 'swipe' : 'pan', x: e.clientX, y: e.clientY, left: scroller.scrollLeft, top: scroller.scrollTop, id: e.pointerId, cell }
    e.currentTarget.setPointerCapture(e.pointerId)
    if (cell) setSwipe(Math.min(1, Math.max(0, (e.clientX - cell.left) / cell.width)))
  }
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d || d.id !== e.pointerId || !scroller) return
    if (d.kind === 'swipe' && d.cell) return setSwipe(Math.min(1, Math.max(0, (e.clientX - d.cell.left) / d.cell.width)))
    scroller.scrollLeft = d.left - (e.clientX - d.x)
    scroller.scrollTop = d.top - (e.clientY - d.y)
  }
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current?.id === e.pointerId) drag.current = null
  }
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return
    const keys: Record<string, () => void> = {
      '+': () => zoomTo(nextStep(scale, 1)),
      '=': () => zoomTo(nextStep(scale, 1)),
      '-': () => zoomTo(nextStep(scale, -1)),
      '0': () => setView((v) => ({ ...v, fit: true })),
      '1': () => zoomTo(1)
    }
    if (keys[e.key]) {
      e.preventDefault()
      keys[e.key]()
    }
  }

  // Which pages changed: text compared page by page (pictures alone aren't compared).
  const status = useMemo(() => {
    const out: ('changed' | 'same' | 'added' | 'removed' | 'unknown')[] = []
    for (let i = 0; i < rows; i++) {
      if (!both) out.push(file.oldOid ? 'removed' : 'added')
      else if (i >= pagesBefore.length) out.push('added')
      else if (i >= pagesAfter.length) out.push('removed')
      else if (beforeTexts[i] === undefined || afterTexts[i] === undefined || beforeTexts[i] === null || afterTexts[i] === null) out.push('unknown')
      else out.push(beforeTexts[i] === afterTexts[i] ? 'same' : 'changed')
    }
    return out
  }, [rows, both, file.oldOid, pagesBefore.length, pagesAfter.length, beforeTexts, afterTexts])
  const changedRows = status.flatMap((s, i) => (s === 'changed' || s === 'added' || s === 'removed' ? [i] : []))
  const textsDone = !both || (beforeTexts.length === pagesBefore.length && afterTexts.length === pagesAfter.length)
  const [current, setCurrent] = useState(-1)
  const goTo = (dir: 1 | -1) => {
    if (!scroller || !changedRows.length) return
    const top = scroller.scrollTop + 4
    const rowsEls = [...scroller.querySelectorAll<HTMLElement>('.pdf-row')]
    const at = rowsEls.findIndex((r) => r.offsetTop + r.offsetHeight > top)
    const target = dir > 0 ? (changedRows.find((i) => i > Math.max(at, current)) ?? changedRows[0]) : ([...changedRows].reverse().find((i) => i < Math.min(at, current < 0 ? at : current)) ?? changedRows.at(-1)!)
    setCurrent(target)
    rowsEls[target]?.scrollIntoView({ block: 'start' })
  }

  const message = (text: ReactNode) => <div className="pdf-message">{text}</div>
  const loadState = (side: 'before' | 'after'): ReactNode | null => {
    const f = side === 'before' ? beforeFile : afterFile
    const d = side === 'before' ? before : after
    const load = side === 'before' ? loadBefore : loadAfter
    if (f.state === 'too-large')
      return (
        <>
          This version is {formatSize(f.size)}, more than the 20 MB shown without asking.{' '}
          <button type="button" className="small" onClick={load}>
            Show it
          </button>
        </>
      )
    if (f.state === 'lfs') return 'Stored with Git LFS: the repository has only a pointer to this PDF, not the PDF itself.'
    if (f.state === 'missing') return 'This version isn’t available any more.'
    if (f.state === 'error') return `Couldn’t load this version: ${f.message}`
    if (d.state === 'error') return d.message
    if (f.state === 'loading' || d.state === 'loading') return 'Loading…'
    return null
  }
  const sides: ('before' | 'after')[] = both ? ['before', 'after'] : file.oldOid ? ['before'] : ['after']
  const label = (side: 'before' | 'after') => (side === 'before' ? (both ? 'Before' : 'Deleted') : both ? 'After' : 'Added')
  const problems = sides.map((s) => [s, loadState(s)] as const).filter(([, p]) => p !== null)

  const cell = (side: 'before' | 'after', i: number, other: PageSize | undefined) => {
    const doc = side === 'before' ? before : after
    const pages = side === 'before' ? pagesBefore : pagesAfter
    const size = pages[i]
    if (doc.state !== 'ok' || !size) {
      const ghost = other ?? { w: maxW, h: maxW * 1.3 }
      return (
        <div className={`pdf-cell ${side} missing`} style={{ width: ghost.w * scale, height: ghost.h * scale }}>
          <span>{side === 'before' ? 'No such page before' : 'No such page after'}</span>
        </div>
      )
    }
    return (
      <div className={`pdf-cell ${side}`}>
        <PdfPage pdf={doc.pdf} number={i + 1} size={size} scale={scale} visible={visible.has(i)} />
      </div>
    )
  }

  const badge = (s: (typeof status)[number]) =>
    s === 'changed' ? <span className="pdf-badge changed">Text changed</span>
    : s === 'added' && both ? <span className="pdf-badge added">Page added</span>
    : s === 'removed' && both ? <span className="pdf-badge removed">Page removed</span>
    : s === 'same' ? <span className="pdf-badge same">Same text</span>
    : null

  const info = (side: 'before' | 'after') => {
    const f = side === 'before' ? beforeFile : afterFile
    const pages = side === 'before' ? pagesBefore : pagesAfter
    return [pages.length ? `${pages.length.toLocaleString()} page${pages.length === 1 ? '' : 's'}` : null, f.state === 'ok' ? formatSize(f.size) : null]
      .filter(Boolean)
      .join(' · ')
  }

  return (
    <div className={`img-diff pdf-diff ${fill ? 'fill' : 'boxed'}`}>
      <div className="img-diff-bar" role="toolbar" aria-label="PDF comparison">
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
          <button type="button" className="small" aria-label="Zoom out" title="Zoom out (−)" onClick={() => zoomTo(nextStep(scale, -1))}>
            −
          </button>
          <span className="img-zoom-value" aria-live="polite">
            {Math.round(scale * 100)}%
          </span>
          <button type="button" className="small" aria-label="Zoom in" title="Zoom in (+)" onClick={() => zoomTo(nextStep(scale, 1))}>
            +
          </button>
          <button type="button" className={`small ${view.fit ? 'active' : ''}`} aria-pressed={view.fit} title="Fit the page width (0)" onClick={() => setView((v) => ({ ...v, fit: true }))}>
            Fit width
          </button>
          <button type="button" className="small" title="Actual size (1)" onClick={() => zoomTo(1)}>
            100%
          </button>
        </span>
        {both && rows > 0 && (
          <span className="pdf-changes" role="group" aria-label="Changed pages">
            <span className="muted" aria-live="polite">
              {textsDone ? `${changedRows.length} of ${rows} page${rows === 1 ? '' : 's'} changed` : 'Comparing pages…'}
            </span>
            <button type="button" className="small" aria-label="Previous changed page" title="Previous changed page" disabled={!changedRows.length} onClick={() => goTo(-1)}>
              ↑
            </button>
            <button type="button" className="small" aria-label="Next changed page" title="Next changed page" disabled={!changedRows.length} onClick={() => goTo(1)}>
              ↓
            </button>
          </span>
        )}
        <span className="spacer" />
        {extra}
        {onShowText && (
          <button type="button" className="small" onClick={onShowText} title="Show the PDF’s text diff">
            Text
          </button>
        )}
        {onExpand && (
          <button type="button" className="small" onClick={onExpand} title="Open in a larger window">
            Larger
          </button>
        )}
      </div>
      {mode === 'swipe' && (
        <input
          className="img-swipe-range"
          type="range"
          min={0}
          max={100}
          value={Math.round(swipe * 100)}
          aria-label="Swipe: how much of each page before is shown"
          onChange={(e) => setSwipe(Number(e.target.value) / 100)}
        />
      )}
      {problems.length > 0 && (
        <div className="pdf-problems">
          {problems.map(([side, p]) => (
            <div key={side} className="pdf-problem">
              <strong>{label(side)}:</strong> {p}
            </div>
          ))}
        </div>
      )}
      <div
        ref={setScroller}
        className={`pdf-scroll ${mode}`}
        tabIndex={0}
        aria-label={`${file.path}: ${rows} page${rows === 1 ? '' : 's'}. Scroll through the pages; drag to move, Ctrl + wheel or + and − to zoom, 0 to fit the width.`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={onKeyDown}
      >
        {rows === 0 && problems.length === 0 && message('Loading…')}
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className={`pdf-row ${status[i]} ${current === i ? 'current' : ''}`} data-row={i}>
            <div className="pdf-row-head">
              <span className="pdf-page-no">Page {i + 1}</span>
              {badge(status[i])}
            </div>
            {mode === 'side' ? (
              <div className="pdf-cells">
                {sides.map((side) => (
                  <div key={side} className="pdf-column">
                    {i === 0 && <span className={`img-label ${side} ${both ? '' : 'only'}`}>{label(side)}</span>}
                    {cell(side, i, (side === 'before' ? pagesAfter : pagesBefore)[i])}
                  </div>
                ))}
              </div>
            ) : (
              <div className="pdf-cells">
                <div
                  className="pdf-swipe"
                  style={{
                    width: Math.max(pagesBefore[i]?.w ?? 0, pagesAfter[i]?.w ?? 0) * scale,
                    height: Math.max(pagesBefore[i]?.h ?? 0, pagesAfter[i]?.h ?? 0) * scale
                  }}
                >
                  <div className="pdf-layer">{cell('before', i, pagesAfter[i])}</div>
                  <div className="pdf-layer top" style={{ clipPath: `inset(0 0 0 ${swipe * 100}%)` }}>
                    {cell('after', i, pagesBefore[i])}
                  </div>
                  {i === 0 && <span className="img-label before">Before</span>}
                  {i === 0 && <span className="img-label after">After</span>}
                  <div className="img-swipe-handle" style={{ left: `${swipe * 100}%` }} aria-hidden="true">
                    <span className="img-swipe-knob">⟷</span>
                  </div>
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="img-diff-info">
        {sides.map((side) => (
          <span key={side} className={`img-info ${side}`}>
            <strong>{label(side)}</strong> {info(side)}
          </span>
        ))}
        <span className="spacer" />
        <span className="muted img-hint">Scroll through the pages · drag to move · Ctrl + wheel zooms</span>
      </div>
    </div>
  )
}
