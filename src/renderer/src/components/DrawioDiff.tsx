// draw.io (diagrams.net) diagrams in a diff: a page before and after, side by side or one over the
// other with a swipe handle, moved and zoomed together, drawn with maxGraph (the library draw.io's
// own is built on). Shapes that were added, removed or changed are outlined, and listed beside the
// diagram; picking one zooms to it. Loaded only when a diagram is shown. The file is read and made
// safe in drawioFile.ts: nothing in it can run or load anything.
import { Graph, ModelXmlSerializer, type Cell } from '@maxgraph/core'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { formatSize } from '../fileType'
import { comparePages, modelDocument, readDrawio, type CellChange, type CellChangeKind, type DrawioPage } from './drawioFile'
import { sideName, useImageVersion, usePref, type ImageFile, type Loaded } from './ImageDiff'

type Side = 'before' | 'after'
type Mode = 'side' | 'swipe'

interface Rect {
  x: number
  y: number
  w: number
  h: number
}

type Pages = { state: 'none' } | { state: 'loading' } | { state: 'error'; message: string } | { state: 'ok'; pages: DrawioPage[] }

/** The pages of one version, read once its bytes are loaded. */
function usePages(loaded: Loaded | null): Pages {
  const [pages, setPages] = useState<Pages>(loaded ? { state: 'loading' } : { state: 'none' })
  const blob = loaded?.state === 'ok' ? loaded.blob : null
  useEffect(() => {
    if (!loaded) return setPages({ state: 'none' })
    if (!blob) return setPages({ state: 'loading' })
    let live = true
    setPages({ state: 'loading' })
    blob
      .text()
      .then(readDrawio)
      .then((p) => live && setPages({ state: 'ok', pages: p }))
      .catch((e) => live && setPages({ state: 'error', message: (e as Error).message }))
    return () => {
      live = false
    }
  }, [blob, !!loaded]) // eslint-disable-line react-hooks/exhaustive-deps
  return pages
}

type Drawn = { graph: Graph; bounds: Rect | null } | null

type Style = Record<string, unknown>

/**
 * draw.io's look, which isn't maxGraph's: white shapes with black lines and text, its named styles
 * (a style that starts with "ellipse;" uses the one called ellipse), and HTML labels where a cell
 * asks for them (html=1). Labels were cleaned when the file was read.
 */
function drawioLook(graph: Graph): void {
  graph.isHtmlLabel = (cell) => {
    const html = (cell?.style as Style | undefined)?.html
    return html === 1 || html === '1' || html === true
  }
  const sheet = graph.getStylesheet()
  Object.assign(sheet.getDefaultVertexStyle(), {
    fillColor: '#ffffff',
    strokeColor: '#000000',
    fontColor: '#000000',
    fontSize: 12,
    fontFamily: 'Helvetica',
    shape: 'rectangle',
    perimeter: 'rectanglePerimeter',
    align: 'center',
    verticalAlign: 'middle'
  })
  Object.assign(sheet.getDefaultEdgeStyle(), {
    strokeColor: '#000000',
    fontColor: '#000000',
    fontSize: 11,
    fontFamily: 'Helvetica',
    endArrow: 'classic',
    labelBackgroundColor: '#ffffff'
  })
  const named: Record<string, Style> = {
    text: { fillColor: 'none', strokeColor: 'none', align: 'left', verticalAlign: 'top' },
    edgeLabel: { labelBackgroundColor: '#ffffff', fontSize: 11 },
    label: { fontStyle: 1, align: 'left', verticalAlign: 'middle', spacing: 2, spacingLeft: 52, imageWidth: 42, imageHeight: 42, rounded: true },
    icon: { shape: 'label', align: 'center', verticalAlign: 'top', verticalLabelPosition: 'bottom', imageAlign: 'center', imageVerticalAlign: 'top', imageWidth: 48, imageHeight: 48 },
    swimlane: { shape: 'swimlane', fontStyle: 1, startSize: 23 },
    group: { verticalAlign: 'top', fillColor: 'none', strokeColor: 'none' },
    ellipse: { shape: 'ellipse', perimeter: 'ellipsePerimeter' },
    doubleEllipse: { shape: 'doubleEllipse', perimeter: 'ellipsePerimeter' },
    rhombus: { shape: 'rhombus', perimeter: 'rhombusPerimeter' },
    triangle: { shape: 'triangle', perimeter: 'trianglePerimeter' },
    hexagon: { shape: 'hexagon', perimeter: 'hexagonPerimeter' },
    line: { shape: 'line', strokeWidth: 4, labelBackgroundColor: 'none', verticalAlign: 'top', spacingTop: 8 },
    image: { shape: 'image', labelBackgroundColor: '#ffffff', verticalAlign: 'top', verticalLabelPosition: 'bottom' },
    roundImage: { shape: 'image', perimeter: 'ellipsePerimeter', labelBackgroundColor: '#ffffff', verticalAlign: 'top', verticalLabelPosition: 'bottom' },
    rhombusImage: { shape: 'image', perimeter: 'rhombusPerimeter', labelBackgroundColor: '#ffffff', verticalAlign: 'top', verticalLabelPosition: 'bottom' },
    arrow: { shape: 'arrow', edgeStyle: 'none', fillColor: '#ffffff' }
  }
  for (const [name, style] of Object.entries(named)) sheet.putCellStyle(name, style as Parameters<typeof sheet.putCellStyle>[1])
}

/** One page drawn by maxGraph in `host`, read only. */
function useGraph(host: HTMLDivElement | null, page: DrawioPage | null): [Drawn, string | null] {
  const [drawn, setDrawn] = useState<Drawn>(null)
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    setDrawn(null)
    setProblem(null)
    if (!host || !page?.model) return
    let graph: Graph | null = null
    try {
      graph = new Graph(host)
      drawioLook(graph)
      graph.setEnabled(false)
      graph.setTooltips(false)
      host.style.overflow = 'hidden'
      host.style.cursor = ''
      new ModelXmlSerializer(graph.getDataModel()).import(modelDocument(page.model))
      const b = graph.getGraphBounds()
      setDrawn({ graph, bounds: b.width > 0 || b.height > 0 ? { x: b.x, y: b.y, w: b.width, h: b.height } : null })
    } catch (e) {
      setProblem(`This page can’t be drawn: ${(e as Error)?.message ?? e}`)
    }
    return () => {
      try {
        graph?.destroy()
      } catch {
        // already gone
      }
      host.replaceChildren()
    }
  }, [host, page])
  return [drawn, problem]
}

/** Where both views look: the centre in diagram units, and screen pixels per unit. */
interface View {
  cx: number
  cy: number
  scale: number
  fit: boolean
}

const MIN_ZOOM = 0.05
const MAX_ZOOM = 40
const STEP = 1.25

const NO_CHANGES: CellChange[] = []
const KINDS: CellChangeKind[] = ['changed', 'added', 'removed']
const KIND_LABEL: Record<CellChangeKind, string> = { changed: 'Changed', added: 'Added', removed: 'Removed' }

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

export default function DrawioDiff({ repoId, file, fill = false, wheelZoom = false, title = false, onExpand, onShowText, extra }: Props) {
  const [beforeFile, loadBefore] = useImageVersion(repoId, file.oldOid, file.path)
  const [afterFile, loadAfter] = useImageVersion(repoId, file.newOid, file.path)
  const both = !!file.oldOid && !!file.newOid
  const [prefMode, setMode] = usePref<Mode>('diffstation.drawioDiff.mode', ['side', 'swipe'], 'side')
  const mode: Mode = both ? prefMode : 'side'
  const [marking, setMarking] = usePref<'on' | 'off'>('diffstation.drawioDiff.marks', ['on', 'off'], 'on')
  const [listPref, setListPref] = usePref<'shown' | 'hidden'>('diffstation.drawioDiff.list', ['shown', 'hidden'], 'shown')
  const listShown = both && listPref === 'shown'
  const beforePages = usePages(file.oldOid ? beforeFile : null)
  const afterPages = usePages(file.newOid ? afterFile : null)
  const [swipe, setSwipe] = useState(0.5)
  const stage = useRef<HTMLDivElement>(null)
  const [hostBefore, setHostBefore] = useState<HTMLDivElement | null>(null)
  const [hostAfter, setHostAfter] = useState<HTMLDivElement | null>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [view, setView] = useState<View>({ cx: 0, cy: 0, scale: 1, fit: true })
  const [picked, setPicked] = useState<string | null>(null)
  const [marks, setMarks] = useState<{ before: [CellChange, Rect][]; after: [CellChange, Rect][] }>({ before: [], after: [] })

  // Pages: those of either version, matched by id (or name), in the order of the newer one.
  const pageList = useMemo(() => {
    const a = beforePages.state === 'ok' ? beforePages.pages : []
    const b = afterPages.state === 'ok' ? afterPages.pages : []
    const out: { key: string; name: string; before: DrawioPage | null; after: DrawioPage | null }[] = []
    const used = new Set<DrawioPage>()
    for (const p of b) {
      const old = a.find((o) => o.id === p.id) ?? a.find((o) => o.name === p.name && !used.has(o)) ?? null
      if (old) used.add(old)
      out.push({ key: `p:${p.id}`, name: p.name, before: old, after: p })
    }
    for (const p of a) if (!used.has(p)) out.push({ key: `p:${p.id}`, name: p.name, before: p, after: null })
    return out.map((p) => ({ ...p, changes: comparePages(p.before, p.after) }))
  }, [beforePages, afterPages])
  const [pageKey, setPageKey] = useState<string | null>(null)
  const page = pageList.find((p) => p.key === pageKey) ?? pageList[0] ?? null
  const changes = both && page ? page.changes : NO_CHANGES

  // Another file or page: fit, nothing picked.
  useEffect(() => {
    setView((v) => ({ ...v, fit: true }))
    setPicked(null)
  }, [file.path, file.oldOid, file.newOid, page?.key])
  useEffect(() => setPageKey(null), [file.path, file.oldOid, file.newOid])

  const [before, beforeProblem] = useGraph(hostBefore, file.oldOid ? (page?.before ?? null) : null)
  const [after, afterProblem] = useGraph(hostAfter, file.newOid ? (page?.after ?? null) : null)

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

  // Fitting shows all of both versions.
  const drawnBounds = [before, after].flatMap((d) => (d?.bounds ? [d.bounds] : []))
  const bounds: Rect | null = drawnBounds.length
    ? (() => {
        const x = Math.min(...drawnBounds.map((b) => b.x))
        const y = Math.min(...drawnBounds.map((b) => b.y))
        return { x, y, w: Math.max(...drawnBounds.map((b) => b.x + b.w)) - x, h: Math.max(...drawnBounds.map((b) => b.y + b.h)) - y }
      })()
    : null
  const fitted: View | null =
    bounds && size.w > 0 && size.h > 0
      ? { cx: bounds.x + bounds.w / 2, cy: bounds.y + bounds.h / 2, scale: Math.min(4, Math.min(size.w / Math.max(bounds.w, 1), size.h / Math.max(bounds.h, 1)) / 1.08), fit: true }
      : null
  const current: View = view.fit && fitted ? fitted : view
  const zoom = fitted ? current.scale / fitted.scale : 1

  // Both views look at the same place; the outlines follow.
  useLayoutEffect(() => {
    const where = (d: Drawn, list: CellChange[]): [CellChange, Rect][] => {
      if (!d) return []
      const out: [CellChange, Rect][] = []
      for (const c of list) {
        const cell: Cell | null = d.graph.getDataModel().getCell(c.id)
        const st = cell ? d.graph.getView().getState(cell) : null
        if (st) out.push([c, { x: st.x, y: st.y, w: st.width, h: st.height }])
      }
      return out
    }
    for (const d of [before, after]) {
      if (!d || size.w <= 0) continue
      d.graph.getView().scaleAndTranslate(current.scale, size.w / (2 * current.scale) - current.cx, size.h / (2 * current.scale) - current.cy)
    }
    setMarks({
      before: where(before, changes.filter((c) => c.kind !== 'added')),
      after: where(after, changes.filter((c) => c.kind !== 'removed'))
    })
  }, [before, after, current.cx, current.cy, current.scale, size.w, size.h, mode, changes])

  const paneRect = (target?: EventTarget | null) =>
    ((target instanceof Element ? target.closest('.drawio-pane') : null) ?? stage.current?.querySelector('.drawio-pane'))?.getBoundingClientRect()

  const zoomBy = (k: number, clientX?: number, clientY?: number, target?: EventTarget | null) => {
    const r = paneRect(target)
    if (!r || !fitted) return
    const px = (clientX ?? r.left + r.width / 2) - r.left - r.width / 2
    const py = (clientY ?? r.top + r.height / 2) - r.top - r.height / 2
    const scale = fitted.scale * Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom * k))
    const x = current.cx + px / current.scale
    const y = current.cy + py / current.scale
    setView({ cx: x - px / scale, cy: y - py / scale, scale, fit: false })
  }
  const fit = () => setView((v) => ({ ...v, fit: true }))
  const pan = (dx: number, dy: number) => setView({ cx: current.cx - dx / current.scale, cy: current.cy - dy / current.scale, scale: current.scale, fit: false })

  /** Shows a shape, with room around it. */
  const pick = (c: CellChange) => {
    setPicked(c.id)
    const found = [...marks.after, ...marks.before].find(([m]) => m.id === c.id)
    if (!found || !fitted) return
    const [, r] = found
    // From the screen back to the diagram.
    const x = current.cx + (r.x + r.w / 2 - size.w / 2) / current.scale
    const y = current.cy + (r.y + r.h / 2 - size.h / 2) / current.scale
    const w = Math.max(r.w / current.scale, 40)
    const h = Math.max(r.h / current.scale, 40)
    const scale = Math.min(fitted.scale * MAX_ZOOM, size.w / (w * 2.5), size.h / (h * 2.5))
    setView({ cx: x, cy: y, scale, fit: false })
  }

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
    setView({ cx: v.cx - (e.clientX - d.x) / v.scale, cy: v.cy - (e.clientY - d.y) / v.scale, scale: v.scale, fit: false })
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

  const problem = (side: Side): ReactNode | null => {
    const f = side === 'before' ? beforeFile : afterFile
    const p = side === 'before' ? beforePages : afterPages
    const pg = side === 'before' ? page?.before : page?.after
    if (f.state === 'too-large')
      return (
        <span>
          This version is {formatSize(f.size)}, more than the 20 MB shown without asking.{' '}
          <button type="button" className="small" onClick={side === 'before' ? loadBefore : loadAfter}>
            Show it
          </button>
        </span>
      )
    if (f.state === 'lfs') return 'Stored with Git LFS: the repository has only a pointer to this diagram, not the diagram itself.'
    if (f.state === 'missing') return 'This version isn’t available any more.'
    if (f.state === 'error') return `Couldn’t load this version: ${f.message}`
    if (p.state === 'error') return p.message
    if (f.state === 'loading' || p.state === 'loading') return 'Loading…'
    if (p.state === 'ok' && page && !pg) return side === 'before' ? 'This page is new.' : 'This page was removed.'
    if (pg?.problem) return pg.problem
    return (side === 'before' ? beforeProblem : afterProblem) ?? null
  }

  const markLayer = (side: Side) => {
    const list = side === 'before' ? marks.before : marks.after
    const shown = list.filter(([c]) => marking === 'on' || c.id === picked)
    if (!shown.length) return null
    return (
      <svg className="drawio-marks" width={size.w} height={size.h} aria-hidden="true">
        {shown.map(([c, r]) => (
          <rect key={c.id} className={`drawio-mark ${c.kind} ${c.id === picked ? 'picked' : ''}`} x={r.x - 4} y={r.y - 4} width={r.w + 8} height={r.h + 8} rx={3} />
        ))}
      </svg>
    )
  }

  const pane = (side: Side) => {
    const p = problem(side)
    const style = mode === 'swipe' && side === 'after' ? { clipPath: `inset(0 0 0 ${swipe * 100}%)` } : undefined
    return (
      <div key={side} className={`img-pane drawio-pane ${side}`} style={style}>
        <div ref={side === 'before' ? setHostBefore : setHostAfter} className="drawio-host" />
        {markLayer(side)}
        {(mode === 'side' || side === 'before') && <span className={`img-label ${side} ${both ? '' : 'only'}`}>{label(side)}</span>}
        {mode === 'swipe' && side === 'after' && <span className="img-label after">{label('after')}</span>}
        {p !== null && <div className="img-message drawio-message">{p}</div>}
      </div>
    )
  }

  const counts = changes.reduce<Record<CellChangeKind, number>>((n, c) => ({ ...n, [c.kind]: n[c.kind] + 1 }), { added: 0, removed: 0, changed: 0 })
  const sorted = [...changes].sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind))
  const what = (c: CellChange) => (c.cellKind === 'connector' ? 'Connector' : 'Shape')
  const loaded = (beforePages.state === 'ok' || !file.oldOid) && (afterPages.state === 'ok' || !file.newOid)

  return (
    <div className={`img-diff drawio-diff ${fill ? 'fill' : 'boxed'}`}>
      <div className="img-diff-bar" role="toolbar" aria-label="Diagram comparison">
        {title && (
          <span className="img-diff-title" title={file.path}>
            {file.path}
          </span>
        )}
        {pageList.length > 1 && (
          <select className="drawio-page" value={page?.key ?? ''} onChange={(e) => setPageKey(e.target.value)} aria-label="Page">
            {pageList.map((p) => (
              <option key={p.key} value={p.key}>
                {p.name}
                {both ? (!p.before ? ' (new)' : !p.after ? ' (removed)' : p.changes.length ? ` (${p.changes.length} changed)` : '') : ''}
              </option>
            ))}
          </select>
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
          <span className="img-zoom-value" aria-live="polite" title="Zoom, where 100% shows the whole page">
            {Math.round(zoom * 100).toLocaleString()}%
          </span>
          <button type="button" className="small" aria-label="Zoom in" title="Zoom in (+)" onClick={() => zoomBy(STEP)}>
            +
          </button>
          <button type="button" className={`small ${view.fit ? 'active' : ''}`} aria-pressed={view.fit} title="Show the whole page (0)" onClick={fit}>
            Fit
          </button>
        </span>
        {both && (
          <button
            type="button"
            className={`small dxf-list-toggle ${marking === 'on' ? 'active' : ''}`}
            aria-pressed={marking === 'on'}
            title="Outline the shapes that were added (green), removed (red) or changed (amber)"
            onClick={() => setMarking(marking === 'on' ? 'off' : 'on')}
          >
            Outline changes
          </button>
        )}
        <span className="spacer" />
        {extra}
        {both && (
          <button
            type="button"
            className={`small dxf-list-toggle ${listShown ? 'active' : ''}`}
            aria-pressed={listShown}
            title={listShown ? 'Hide the list of changes' : 'List what changed, shape by shape'}
            onClick={() => setListPref(listShown ? 'hidden' : 'shown')}
          >
            Changes{loaded ? ` ${changes.length.toLocaleString()}` : ''}
          </button>
        )}
        {onShowText && (
          <button type="button" className="small" onClick={onShowText} title="Show the diagram’s text diff">
            Text
          </button>
        )}
        {onExpand && (
          <button type="button" className="small" onClick={onExpand} title="Open in a larger window">
            Larger
          </button>
        )}
      </div>
      <div className="dxf-body">
        <div
          ref={stage}
          className={`img-stage drawio-stage ${mode} light`}
          tabIndex={0}
          aria-label={`${file.path}: ${both ? 'diagram before and after' : `diagram, ${label(sides[0]).toLowerCase()}`}. Drag to move, ${wheelZoom ? 'wheel' : 'Ctrl + wheel'} or + and − to zoom, 0 to show it all.`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onDoubleClick={(e) => {
            if ((e.target as HTMLElement).closest('.img-swipe-handle, button')) return
            if (view.fit) zoomBy(2.5, e.clientX, e.clientY, e.target)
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
        {listShown && (
          <aside className="dxf-changes" aria-label="What changed in the diagram">
            {!loaded ? (
              <p className="dxf-changes-note muted">Reading the diagrams…</p>
            ) : (
              <>
                <div className="dxf-kinds" role="group" aria-label="Changes by kind">
                  {KINDS.map((k) => (
                    <span key={k} className={`small dxf-kind ${k} active`}>
                      <span className={`dxf-dot ${k}`} />
                      {KIND_LABEL[k]} {counts[k].toLocaleString()}
                    </span>
                  ))}
                </div>
                {changes.length === 0 ? (
                  <p className="dxf-changes-note muted">No shape on this page changed.{pageList.some((p) => p.changes.length) ? ' Other pages have changes: pick one above.' : ''}</p>
                ) : (
                  <ul className="dxf-change-list">
                    {sorted.map((c) => (
                      <li key={c.id}>
                        <button type="button" className={`dxf-change ${c.kind} ${picked === c.id ? 'picked' : ''}`} aria-current={picked === c.id ? 'true' : undefined} onClick={() => pick(c)} title="Show it in the diagram">
                          <span className={`dxf-dot ${c.kind}`} aria-label={KIND_LABEL[c.kind]} />
                          <span className="dxf-change-what">
                            <strong>{what(c)}</strong>
                            {c.label && <span className="dxf-change-label"> {c.label}</span>}
                          </span>
                          <span />
                          {c.details.length > 0 && <span className="dxf-change-details">{c.details.join(' · ')}</span>}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </aside>
        )}
      </div>
      {mode === 'swipe' && (
        <input className="img-swipe-range" type="range" min={0} max={100} value={Math.round(swipe * 100)} aria-label="Swipe: how much of the diagram before is shown" onChange={(e) => setSwipe(Number(e.target.value) / 100)} />
      )}
      <div className="img-diff-info">
        {sides.map((side) => {
          const f = side === 'before' ? beforeFile : afterFile
          const p = side === 'before' ? beforePages : afterPages
          return (
            <span key={side} className={`img-info ${side}`}>
              <strong>{label(side)}</strong> {[p.state === 'ok' ? `${p.pages.length} page${p.pages.length === 1 ? '' : 's'}` : null, f.state === 'ok' ? formatSize(f.size) : null].filter(Boolean).join(' · ')}
            </span>
          )
        })}
        {both && loaded && <span className={changes.length ? 'img-changed' : 'muted'}>{changes.length ? `${changes.length} shape${changes.length === 1 ? '' : 's'} changed on this page` : 'No shape changed on this page'}</span>}
        <span className="spacer" />
        <span className="muted img-hint">Drag to move · {wheelZoom ? 'wheel' : 'Ctrl + wheel'} zooms · double-click to zoom in</span>
      </div>
    </div>
  )
}
