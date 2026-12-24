// KiCad schematics and boards in a diff: the version before and after as the user's own KiCad draws
// them (exported to SVG in the main process), side by side or one over the other with a swipe handle,
// zoomed and moved together. A board comes as one picture per layer, stacked here, so layers switch
// on and off at once; layers whose picture changed are marked. With WebGL (kicadGl.ts) the layers
// are textures put together on the GPU, which also gives the overlay: both versions in one view, red
// what only the version before has, green what only the version after has. Without WebGL the layers
// are stacked pictures, and there is no overlay.
// EasyEDA files (source 'easyeda') go through the same viewer: DiffStation draws them itself, a file can
// hold several sheets and boards (picked above the drawing), and the parts that changed are listed.
// Altium sheets and boards (source 'altium') too: drawn by DiffStation with altiumts, one per file.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import type { EdaDocument, EdaPart, EdaRender, KicadLayer, KicadRender } from '../../../shared/api'
import { formatSize } from '../fileType'
import { errorMessage } from '../store'
import { usePref, type ImageFile, sideName } from './ImageDiff'
import { KicadGl, rasterize, type LayerDraw, type MmRect, type PaneFrame } from './kicadGl'
import { isKicadBoard } from './kicadFiles'
import { easyedaBoardByName } from './easyedaFiles'
import { isAltiumBoard } from './altiumFiles'

type Side = 'before' | 'after'
type Mode = 'side' | 'swipe' | 'overlay'
type Backdrop = 'dark' | 'light'
type Source = 'kicad' | 'easyeda' | 'altium'
type AnyRender = KicadRender | EdaRender
type Loaded = { state: 'loading' } | { state: 'failed'; message: string } | AnyRender
type Ok = Extract<KicadRender, { status: 'ok' }>
type EdaOk = Extract<EdaRender, { status: 'ok' }>


// ---------------------------------------------------------------- loading

/** Drawn versions by repository and blob id (a blob never changes); the oldest are let go. */
const cache = new Map<string, AnyRender>()
const CACHE_MAX = 30
/** Bumped when the user asks to look for KiCad again, so every viewer loads again. */
let generation = 0
const listeners = new Set<() => void>()

function remember(key: string, value: AnyRender): void {
  cache.delete(key)
  if (value.status === 'ok') cache.set(key, value)
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!)
}

function useVersion(source: Source, repoId: string, oid: string | undefined, path: string): [Loaded | null, () => void] {
  const key = `${source}:${repoId}:${oid}`
  const [loaded, setLoaded] = useState<Loaded | null>(() => (oid ? (cache.get(key) ?? { state: 'loading' }) : null))
  const [force, setForce] = useState(false)
  const [gen, setGen] = useState(generation)
  useEffect(() => {
    const on = () => setGen(generation)
    listeners.add(on)
    return () => {
      listeners.delete(on)
    }
  }, [])
  useEffect(() => {
    if (!oid) return setLoaded(null)
    const hit = cache.get(key)
    if (hit && !force) return setLoaded(hit)
    let live = true
    setLoaded({ state: 'loading' })
    ;(source === 'easyeda'
      ? window.api.easyedaRender(repoId, oid, path, force)
      : source === 'altium'
        ? window.api.altiumRender(repoId, oid, path, force)
        : window.api.kicadRender(repoId, oid, path, force)
    ).then(
      (r) => {
        remember(key, r)
        if (live) setLoaded(r)
      },
      (e) => live && setLoaded({ state: 'failed', message: errorMessage(e) })
    )
    return () => {
      live = false
    }
  }, [source, repoId, oid, path, key, force, gen])
  return [loaded, () => setForce(true)]
}

async function lookAgain(): Promise<void> {
  await window.api.kicadInfo(true)
  generation++
  for (const on of listeners) on()
}

// ---------------------------------------------------------------- EasyEDA: documents and parts

/** One sheet or board of an EasyEDA file as the viewer shows it (what a KiCad export gives). */
function asOk(r: EdaOk | null, doc: EdaDocument | undefined): Ok | null {
  if (!r || !doc) return null
  return { status: 'ok', kind: doc.kind, kicad: '', size: r.size, page: doc.page, bounds: doc.bounds, layers: doc.layers }
}

type DocState = 'changed' | 'same' | 'added' | 'removed' | 'only'
interface DocEntry {
  id: string
  name: string
  kind: 'sch' | 'pcb'
  state: DocState
}

/** Every sheet and board either version has, in the file's order (the newer version's first). */
function docEntries(a: EdaOk | null, b: EdaOk | null, both: boolean): DocEntry[] {
  const out: DocEntry[] = []
  for (const d of [...(b?.documents ?? []), ...(a?.documents ?? [])]) {
    if (out.some((o) => o.id === d.id)) continue
    const x = a?.documents.find((o) => o.id === d.id)
    const y = b?.documents.find((o) => o.id === d.id)
    const same = x && y && x.layers.length === y.layers.length && x.layers.every((l, i) => l.name === y.layers[i].name && l.hash === y.layers[i].hash)
    out.push({ id: d.id, name: d.name, kind: d.kind, state: !both ? 'only' : !x ? 'added' : !y ? 'removed' : same ? 'same' : 'changed' })
  }
  return out
}

type PartChange = 'added' | 'removed' | 'moved' | 'changed'
interface PartRow {
  ref: string
  change: PartChange
  before?: EdaPart
  after?: EdaPart
  /** What changed, said shortly. */
  detail: string
}

/** Parts added, removed, changed (value, footprint) or moved (place, angle, side), by designator. */
function partChanges(a: EdaPart[], b: EdaPart[]): PartRow[] {
  const byRef = (list: EdaPart[]) => {
    const m = new Map<string, EdaPart>()
    for (const p of list) if (!m.has(p.ref)) m.set(p.ref, p)
    return m
  }
  const before = byRef(a)
  const after = byRef(b)
  const out: PartRow[] = []
  const mm = (v: number) => `${Math.round(v * 100) / 100} mm`
  for (const [ref, x] of before) {
    const y = after.get(ref)
    if (!y) {
      out.push({ ref, change: 'removed', before: x, detail: [x.value, x.footprint].filter(Boolean).join(' · ') })
      continue
    }
    const what: string[] = []
    if (x.value !== y.value) what.push(`value ${x.value || '—'} → ${y.value || '—'}`)
    if (x.footprint !== y.footprint) what.push(`footprint ${x.footprint || '—'} → ${y.footprint || '—'}`)
    if (what.length) {
      out.push({ ref, change: 'changed', before: x, after: y, detail: what.join(', ') })
      continue
    }
    const moved: string[] = []
    const dist = Math.hypot(x.x - y.x, x.y - y.y)
    if (dist > 0.005) moved.push(`moved ${mm(dist)}`)
    const turn = ((((y.rot - x.rot) % 360) + 540) % 360) - 180
    if (Math.abs(turn) > 0.01) moved.push(`turned ${Math.round(turn * 10) / 10}°`)
    if (x.side !== y.side && y.side) moved.push(`to the ${y.side}`)
    if (moved.length) out.push({ ref, change: 'moved', before: x, after: y, detail: moved.join(', ') })
  }
  for (const [ref, y] of after) if (!before.has(ref)) out.push({ ref, change: 'added', after: y, detail: [y.value, y.footprint].filter(Boolean).join(' · ') })
  const order: Record<PartChange, number> = { added: 0, removed: 1, changed: 2, moved: 3 }
  return out.sort((p, q) => order[p.change] - order[q.change] || p.ref.localeCompare(q.ref, undefined, { numeric: true }))
}

// ---------------------------------------------------------------- pictures

interface Box {
  x: number
  y: number
  w: number
  h: number
}

/** Whether texture region `r` holds the part of `view` that lies within `box`. */
function holds(r: MmRect, view: MmRect, box: Box): boolean {
  const x0 = Math.max(view.x, box.x)
  const y0 = Math.max(view.y, box.y)
  const x1 = Math.min(view.x + view.w, box.x + box.w)
  const y1 = Math.min(view.y + view.h, box.y + box.h)
  if (x1 <= x0 || y1 <= y0) return true
  const e = 1e-6
  return r.x <= x0 + e && r.y <= y0 + e && r.x + r.w >= x1 - e && r.y + r.h >= y1 - e
}

/** The same SVG, showing only `box` of its page (every version and layer gets the same box). */
function cropped(svg: string, box: Box): string {
  return svg.replace(/<svg\b[^>]*>/, (tag) =>
    tag
      .replace(/\swidth="[^"]*"/, ` width="${box.w}mm"`)
      .replace(/\sheight="[^"]*"/, ` height="${box.h}mm"`)
      .replace(/\sviewBox="[^"]*"/, ` viewBox="${box.x} ${box.y} ${box.w} ${box.h}"`)
  )
}

/** Object URLs for the layers of one version, cropped to `box`; let go when no longer shown. */
function useLayerUrls(render: Ok | null, box: Box | null): Map<string, string> {
  const [urls, setUrls] = useState<Map<string, string>>(() => new Map())
  // Made and let go by the same effect, so a URL is never revoked while it is still shown.
  useEffect(() => {
    const m = new Map<string, string>()
    if (render && box) for (const l of render.layers) m.set(l.name, URL.createObjectURL(new Blob([cropped(l.svg, box)], { type: 'image/svg+xml' })))
    setUrls(m)
    return () => m.forEach((u) => URL.revokeObjectURL(u))
  }, [render, box?.x, box?.y, box?.w, box?.h])
  return urls
}

const isCopper = (name: string) => name.endsWith('.Cu')
/** Layers shown at first: copper, silkscreen and the board outline. */
const usual = (name: string) => isCopper(name) || name.endsWith('.Silkscreen') || name === 'Edge.Cuts' || name === 'Sheet'
const opacity = (name: string) => (name.endsWith('.Mask') ? 0.45 : name === 'Edge.Cuts' || name === 'Sheet' ? 1 : 0.85)

const MIN_ZOOM = 0.1
const MAX_ZOOM = 64
const STEP = 1.5

interface View {
  /** Zoom, 1 = the whole drawing fits. */
  zoom: number
  /** Where the middle of the drawing is, from the middle of the view (px). */
  x: number
  y: number
  fit: boolean
}

interface Props {
  repoId: string
  file: ImageFile
  fill?: boolean
  wheelZoom?: boolean
  title?: boolean
  onExpand?(): void
  onShowText?(): void
  extra?: ReactNode
  /** Who draws it: the user's KiCad, or DiffStation from an EasyEDA or Altium file. */
  source?: Source
}

export default function KicadDiff({ repoId, file, fill = false, wheelZoom = false, title = false, onExpand, onShowText, extra, source = 'kicad' }: Props) {
  // Drawn by DiffStation (EasyEDA, Altium): documents and parts, as an EasyEDA file gives them.
  const eda = source !== 'kicad'
  const prefKey = source === 'altium' ? 'altiumDiff' : eda ? 'easyedaDiff' : 'kicadDiff'
  const [before, loadBefore] = useVersion(source, repoId, file.oldOid, file.path)
  const [after, loadAfter] = useVersion(source, repoId, file.newOid, file.path)
  const both = !!file.oldOid && !!file.newOid

  // EasyEDA: which sheet or board is shown (one that changed, at first).
  const edaOk = (l: Loaded | null) => (eda && l && 'status' in l && l.status === 'ok' ? (l as EdaOk) : null)
  const edaBefore = edaOk(before)
  const edaAfter = edaOk(after)
  const docs = useMemo(() => (eda ? docEntries(edaBefore, edaAfter, both) : []), [eda, edaBefore, edaAfter, both])
  const [pickedDoc, setPickedDoc] = useState<string | null>(null)
  const docId = docs.some((d) => d.id === pickedDoc) ? pickedDoc! : (docs.find((d) => d.state !== 'same')?.id ?? docs[0]?.id ?? null)
  const docBefore = edaBefore?.documents.find((d) => d.id === docId)
  const docAfter = edaAfter?.documents.find((d) => d.id === docId)
  const shownDoc = docs.find((d) => d.id === docId)
  const board = eda ? (shownDoc ? shownDoc.kind === 'pcb' : source === 'altium' ? isAltiumBoard(file.path) : easyedaBoardByName(file.path)) : isKicadBoard(file.path)
  const [prefMode, setMode] = usePref<Mode>(`diffstation.${prefKey}.mode`, ['side', 'swipe', 'overlay'], 'side')
  const mode: Mode = both ? prefMode : 'side'
  const [backdrop, setBackdrop] = usePref<Backdrop>(
    `diffstation.${prefKey}.${board ? 'boardBackdrop' : 'sheetBackdrop'}`,
    ['dark', 'light'],
    board ? 'dark' : 'light'
  )
  const [swipe, setSwipe] = useState(0.5)
  const [view, setView] = useState<View>({ zoom: 1, x: 0, y: 0, fit: true })
  const stage = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })

  // The drawings shown: a KiCad export, or the chosen sheet or board of an EasyEDA file.
  const okBefore = useMemo<Ok | null>(
    () => (eda ? asOk(edaBefore, docBefore) : before && 'status' in before && before.status === 'ok' ? (before as Ok) : null),
    [eda, edaBefore, docBefore, before]
  )
  const okAfter = useMemo<Ok | null>(
    () => (eda ? asOk(edaAfter, docAfter) : after && 'status' in after && after.status === 'ok' ? (after as Ok) : null),
    [eda, edaAfter, docAfter, after]
  )
  const parts = useMemo(() => (eda && both && docBefore && docAfter ? partChanges(docBefore.parts, docAfter.parts) : []), [eda, both, docBefore, docAfter])

  // One crop for both versions: the board outlines (or pages) of both, with a margin.
  const box = useMemo<Box | null>(() => {
    const shown = [okBefore, okAfter].filter((r): r is Ok => !!r)
    if (!shown.length) return null
    const parts = shown.map((r) => r.bounds ?? { x: 0, y: 0, w: r.page.w, h: r.page.h })
    const x0 = Math.min(...parts.map((b) => b.x))
    const y0 = Math.min(...parts.map((b) => b.y))
    const x1 = Math.max(...parts.map((b) => b.x + b.w))
    const y1 = Math.max(...parts.map((b) => b.y + b.h))
    const pad = shown.some((r) => r.bounds) ? Math.max(2, 0.04 * Math.max(x1 - x0, y1 - y0)) : 0
    return { x: x0 - pad, y: y0 - pad, w: x1 - x0 + 2 * pad, h: y1 - y0 + 2 * pad }
  }, [okBefore, okAfter])

  // The GPU drawing; 'none' when there is no WebGL (then the layers are plain stacked pictures).
  const canvas = useRef<HTMLCanvasElement>(null)
  const [engine, setEngine] = useState<KicadGl | 'none' | null>(null)
  useEffect(() => {
    const c = canvas.current
    if (!c) return
    const e = KicadGl.create(c)
    setEngine(e ?? 'none')
    return () => {
      e?.dispose(false)
      setEngine(null)
      // Gone for good (not just remounted): give the WebGL context back now.
      setTimeout(() => {
        if (!c.isConnected) e?.dispose(true)
      }, 0)
    }
  }, [])
  const gl = engine && engine !== 'none' ? engine : null
  const urlsBefore = useLayerUrls(engine === 'none' ? okBefore : null, box)
  const urlsAfter = useLayerUrls(engine === 'none' ? okAfter : null, box)

  // Every layer either version has, bottom of the stack first; changed = a different picture.
  const layers = useMemo(() => {
    const out: (KicadLayer & { changed: boolean })[] = []
    const a = okBefore?.layers ?? []
    const b = okAfter?.layers ?? []
    for (const l of [...b, ...a]) {
      if (out.some((o) => o.name === l.name)) continue
      const x = a.find((o) => o.name === l.name)
      const y = b.find((o) => o.name === l.name)
      out.push({ ...l, changed: both && x?.hash !== y?.hash })
    }
    const order = (n: string) => Math.max(a.findIndex((o) => o.name === n), b.findIndex((o) => o.name === n))
    return out.sort((p, q) => order(p.name) - order(q.name))
  }, [okBefore, okAfter, both])
  const changed = layers.filter((l) => l.changed)
  const [shownLayers, setShownLayers] = useState<Set<string> | null>(null)
  // A new file (or another sheet or board of it): the usual layers, fitted.
  useEffect(() => {
    setShownLayers(null)
    setView({ zoom: 1, x: 0, y: 0, fit: true })
  }, [file.path, file.oldOid, file.newOid, docId])
  const visible = shownLayers ?? new Set(layers.filter((l) => usual(l.name)).map((l) => l.name))
  const usualSet = () => new Set(layers.filter((l) => usual(l.name)).map((l) => l.name))
  const toggle = (name: string) =>
    // From the latest set, so quick clicks in a row all count.
    setShownLayers((cur) => {
      const next = new Set(cur ?? usualSet())
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })

  useLayoutEffect(() => {
    const el = stage.current?.querySelector<HTMLElement>('.kicad-pane')
    if (!el) return
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight })
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [mode, both])

  const fitScale = box && size.w && size.h ? Math.min((size.w - 16) / box.w, (size.h - 16) / box.h) : 1
  const current: View = view.fit ? { zoom: 1, x: 0, y: 0, fit: true } : view
  const scale = fitScale * current.zoom
  const sheetW = box ? box.w * scale : 0
  const sheetH = box ? box.h * scale : 0
  /** Where the drawing's box starts in a pane (CSS px). */
  const sheetLeft = size.w / 2 + current.x - sheetW / 2
  const sheetTop = size.h / 2 + current.y - sheetH / 2

  // ---- GPU: textures of the visible layers, then drawing them
  const dpr = window.devicePixelRatio || 1
  /** Device pixels per mm each sharp texture was drawn at. */
  const detailScale = useRef(new Map<string, number>())
  const [pending, setPending] = useState(0)
  const visibleKey = [...visible].sort().join(',')
  const latest = useRef({ visible })
  latest.current = { visible }
  const keep = (key: string) => latest.current.visible.has(key.split('|')[1])
  const raf = useRef(0)
  const drawRef = useRef<() => void>(() => undefined)
  const requestDraw = () => {
    if (raf.current) return
    raf.current = requestAnimationFrame(() => {
      raf.current = 0
      drawRef.current()
    })
  }
  useEffect(
    () => () => {
      // Also under StrictMode's trial unmount: forget the frame, or no draw is ever asked for again.
      cancelAnimationFrame(raf.current)
      raf.current = 0
    },
    []
  )
  const sidesWith = (): [Side, Ok][] => (
    [
      ['before', okBefore],
      ['after', okAfter]
    ] as [Side, Ok | null][]
  ).filter((e): e is [Side, Ok] => !!e[1])

  // Other drawings (another file, or the second version arrived and the crop grew): start over.
  useEffect(() => {
    if (!gl) return
    gl.dropWhere(() => true)
    detailScale.current.clear()
    requestDraw()
  }, [gl, okBefore, okAfter, box?.x, box?.y, box?.w, box?.h])

  /** Draw textures one after another (each is an SVG drawn into pixels), redrawing as they come. */
  const runTasks = (tasks: { key: string; rect: MmRect; w: number; h: number; svg: string; px?: number }[], delay: number) => {
    if (!gl || !tasks.length) return () => undefined
    let cancelled = false
    setPending((n) => n + tasks.length)
    let left = tasks.length
    const timer = setTimeout(async () => {
      for (const t of tasks) {
        if (cancelled) break
        try {
          const bitmap = await rasterize(t.svg, t.rect, t.w, t.h)
          if (!cancelled) {
            gl.upload(t.key, bitmap, t.rect, keep)
            if (t.px) detailScale.current.set(t.key, t.px)
            requestDraw()
          }
          bitmap.close()
        } catch {
          // Not drawn: the coarser texture (or nothing) shows instead.
        }
        // Cancelled meanwhile: the cleanup has already taken this one off the count.
        if (cancelled) break
        left--
        setPending((n) => n - 1)
      }
    }, delay)
    return () => {
      cancelled = true
      clearTimeout(timer)
      setPending((n) => n - left)
    }
  }

  // The whole board, once per visible layer and version (what's shown while moving and zooming).
  const baseScale = gl && box ? Math.min(Math.min(gl.maxTexture, 2048) / box.w, Math.min(gl.maxTexture, 2048) / box.h) : 1
  useEffect(() => {
    if (!gl || !box) return
    const tasks: Parameters<typeof runTasks>[0] = []
    for (const l of layers) {
      if (!visible.has(l.name)) continue
      for (const [side, r] of sidesWith()) {
        const layer = r.layers.find((x) => x.name === l.name)
        const key = `${side}|${l.name}|base`
        if (layer && !gl.has(key)) tasks.push({ key, rect: box, w: Math.max(1, Math.round(box.w * baseScale)), h: Math.max(1, Math.round(box.h * baseScale)), svg: layer.svg })
      }
    }
    return runTasks(tasks, 0)
  }, [gl, okBefore, okAfter, box?.x, box?.y, box?.w, box?.h, visibleKey, layers])

  // Sharp textures of what's in view (and a margin around it), once moving and zooming stop.
  useEffect(() => {
    if (!gl || !box || !size.w || !size.h) return
    const px = scale * dpr
    const inView: MmRect = { x: box.x - sheetLeft / scale, y: box.y - sheetTop / scale, w: size.w / scale, h: size.h / scale }
    let region: MmRect | null = null
    let at = px
    // Zoomed in past the whole-board texture, or out from it (shrunk on the GPU, thin lines would fade):
    // draw what's in view again at the screen's own resolution.
    if (px > baseScale * 1.15 || px < baseScale * 0.85) {
      const x0 = Math.max(box.x, inView.x - inView.w / 2)
      const y0 = Math.max(box.y, inView.y - inView.h / 2)
      const x1 = Math.min(box.x + box.w, inView.x + inView.w * 1.5)
      const y1 = Math.min(box.y + box.h, inView.y + inView.h * 1.5)
      if (x1 > x0 && y1 > y0) {
        region = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
        at = Math.min(px, gl.maxTexture / region.w, gl.maxTexture / region.h, Math.sqrt(16_000_000 / (region.w * region.h)))
      }
    }
    const tasks: Parameters<typeof runTasks>[0] = []
    for (const l of layers) {
      const versions = sidesWith().flatMap(([side, r]) => {
        const layer = r.layers.find((x) => x.name === l.name)
        return layer ? [{ key: `${side}|${l.name}|detail`, svg: layer.svg }] : []
      })
      if (!region || !visible.has(l.name)) {
        for (const v of versions) gl.drop(v.key)
        continue
      }
      // Still good: drawn at about this zoom and covering the view. Both versions are redrawn
      // together, so they always cover the same region (the overlay compares them pixel by pixel).
      const good = versions.every((v) => {
        const r = gl.rectOf(v.key)
        const k = detailScale.current.get(v.key)
        return r && k && k > at * 0.8 && k < at * 1.25 && holds(r, inView, box)
      })
      if (good) continue
      for (const v of versions) tasks.push({ key: v.key, rect: region, w: Math.max(1, Math.round(region.w * at)), h: Math.max(1, Math.round(region.h * at)), svg: v.svg, px: at })
    }
    return runTasks(tasks, 150)
  }, [gl, okBefore, okAfter, box?.x, box?.y, box?.w, box?.h, visibleKey, layers, scale, sheetLeft, sheetTop, size.w, size.h, dpr])

  drawRef.current = () => {
    const c = canvas.current
    if (!gl || !c || !box) return
    const cr = c.getBoundingClientRect()
    const W = Math.max(1, Math.round(cr.width * dpr))
    const H = Math.max(1, Math.round(cr.height * dpr))
    if (c.width !== W || c.height !== H) {
      c.width = W
      c.height = H
    }
    gl.clear()
    const frame = (pane: Element): PaneFrame => {
      const p = pane.getBoundingClientRect()
      return {
        x: Math.round((p.left - cr.left) * dpr),
        y: Math.round((p.top - cr.top) * dpr),
        w: Math.round(p.width * dpr),
        h: Math.round(p.height * dpr),
        scale: scale * dpr,
        originX: (sheetLeft - box.x * scale) * dpr,
        originY: (sheetTop - box.y * scale) * dpr
      }
    }
    const stackOf = (r: Ok | null): LayerDraw[] => (r ? r.layers.filter((l) => visible.has(l.name)).map((l) => ({ name: l.name, opacity: opacity(l.name) })) : [])
    const panes = [...(stage.current?.querySelectorAll('.kicad-pane') ?? [])]
    if (!panes.length) return
    if (mode === 'overlay') {
      const shown: LayerDraw[] = layers
        .filter((l) => visible.has(l.name))
        .map((l) => ({ name: l.name, opacity: 1, inBefore: !!okBefore?.layers.some((x) => x.name === l.name), inAfter: !!okAfter?.layers.some((x) => x.name === l.name) }))
      gl.drawOverlay(shown, frame(panes[0]), backdrop === 'dark' ? [0.78, 0.8, 0.84] : [0.3, 0.32, 0.38])
    } else if (mode === 'swipe') {
      const f = frame(panes[0])
      // Each side only on its own side of the line: the drawings are transparent, so the after
      // version alone wouldn't hide the before one.
      gl.drawStack('before', stackOf(okBefore), { ...f, clipRight: swipe * f.w })
      gl.drawStack('after', stackOf(okAfter), { ...f, clipLeft: swipe * f.w })
    } else {
      for (const p of panes) {
        const side: Side = p.classList.contains('before') ? 'before' : 'after'
        gl.drawStack(side, stackOf(side === 'before' ? okBefore : okAfter), frame(p))
      }
    }
  }
  // Every change (view, swipe, layers, mode, size) draws again, at most once a frame.
  useEffect(() => requestDraw())
  useEffect(() => {
    const el = stage.current
    if (!el) return
    const ro = new ResizeObserver(() => requestDraw())
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const paneRect = (target?: EventTarget | null) =>
    ((target instanceof Element ? target.closest('.kicad-pane') : null) ?? stage.current?.querySelector('.kicad-pane'))?.getBoundingClientRect()
  /** Zoom by k, keeping the point under (clientX, clientY) in place (the middle by default). */
  const zoomBy = (k: number, clientX?: number, clientY?: number, target?: EventTarget | null) => {
    const r = paneRect(target)
    if (!r) return
    const px = (clientX ?? r.left + r.width / 2) - r.left - r.width / 2
    const py = (clientY ?? r.top + r.height / 2) - r.top - r.height / 2
    const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, current.zoom * k))
    const f = zoom / current.zoom
    setView({ zoom, x: px - (px - current.x) * f, y: py - (py - current.y) * f, fit: false })
  }
  const fit = () => setView((v) => ({ ...v, fit: true }))
  /** Zoom in on a point of the drawing (mm, page coordinates): a part in the list. */
  const focus = (x: number, y: number) => {
    if (!box) return
    const zoom = Math.max(current.zoom, 4)
    const sc = fitScale * zoom
    setView({ zoom, x: (box.w * sc) / 2 - (x - box.x) * sc, y: (box.h * sc) / 2 - (y - box.y) * sc, fit: false })
    stage.current?.focus()
  }
  const pan = (dx: number, dy: number) => setView({ ...current, x: current.x + dx, y: current.y + dy, fit: false })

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
    setView({ ...d.view, x: d.view.x + e.clientX - d.x, y: d.view.y + e.clientY - d.y, fit: false })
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
  const label = (side: Side) => sideName(file, side)
  const what = board ? 'board' : 'schematic'

  /** What to say instead of the picture, if anything. */
  const problem = (side: Side): ReactNode | null => {
    const l = side === 'before' ? before : after
    if (!l) return null
    if ('state' in l) return l.state === 'loading' ? (eda ? `Reading the ${source === 'altium' ? 'Altium' : 'EasyEDA'} file…` : `Drawing the ${what} with KiCad…`) : `Couldn’t draw this version: ${l.message}`
    switch (l.status) {
      case 'ok':
        // An EasyEDA file without this sheet or board (added or removed in the other version).
        if (eda && !(side === 'before' ? docBefore : docAfter) && docs.length) return `This ${what} isn’t in this version.`
        return null
      case 'no-kicad':
        return (
          <span className="kicad-missing">
            <strong>KiCad wasn’t found on this computer.</strong>
            <span>DiffStation uses your own KiCad (7 or later) to draw schematics and boards. Install it from kicad.org, then look again.</span>
            <button type="button" className="small" onClick={() => void lookAgain()}>
              Look again
            </button>
          </span>
        )
      case 'old-kicad':
        return `KiCad ${l.version} is too old to draw this here: DiffStation needs KiCad 7 or later.`
      case 'too-large':
        return (
          <span>
            This version is {formatSize(l.size)}, more than the 20 MB drawn without asking.{' '}
            <button type="button" className="small" onClick={side === 'before' ? loadBefore : loadAfter}>
              Draw it
            </button>
          </span>
        )
      case 'lfs':
        return `Stored with Git LFS: the repository has only a pointer to this ${what}, not the ${what} itself.`
      case 'missing':
        return 'This version isn’t available any more.'
      case 'error':
        return eda ? `Couldn’t draw this version: ${l.message}` : `KiCad couldn’t draw this version: ${l.message}`
    }
  }

  const pane = (side: Side) => {
    const r = engine === 'none' ? (side === 'before' ? okBefore : okAfter) : null
    const urls = side === 'before' ? urlsBefore : urlsAfter
    const p = problem(side)
    // Pictures (no WebGL) are cut at the swipe line here; the GPU cuts its own drawing.
    const style =
      mode !== 'swipe' || engine !== 'none'
        ? undefined
        : side === 'after'
          ? { clipPath: `inset(0 0 0 ${swipe * 100}%)` }
          : { clipPath: `inset(0 ${100 - swipe * 100}% 0 0)` }
    return (
      <div key={side} className={`img-pane kicad-pane ${side}`} style={style}>
        {r && box && (
          <div
            className="kicad-sheet"
            style={{ width: sheetW, height: sheetH, left: size.w / 2 + current.x - sheetW / 2, top: size.h / 2 + current.y - sheetH / 2 }}
          >
            {r.layers
              .filter((l) => visible.has(l.name) && urls.has(l.name))
              .map((l) => (
                <img key={l.name} src={urls.get(l.name)} alt="" draggable={false} data-layer={l.name} style={{ opacity: opacity(l.name) }} />
              ))}
          </div>
        )}
        {(mode !== 'swipe' || side === 'before') && <span className={`img-label ${side} ${both ? '' : 'only'}`}>{label(side)}</span>}
        {mode === 'swipe' && side === 'after' && <span className="img-label after">{label('after')}</span>}
        {p !== null && <div className="img-message kicad-message">{p}</div>}
      </div>
    )
  }

  /** The overlay: one view; it says what's wrong with either version, if anything. */
  const overlayPane = () => {
    const problems = sides.map((s) => [s, problem(s)] as const).filter(([, p]) => p !== null)
    return (
      <div key="overlay" className="img-pane kicad-pane overlay">
        {problems.length > 0 && (
          <div className="img-message kicad-message">
            {problems.length === 1 ? problems[0][1] : problems.map(([s, p]) => <div key={s}><strong>{label(s)}:</strong> {p}</div>)}
          </div>
        )}
      </div>
    )
  }

  const kicadVersion = eda ? null : (okAfter?.kicad ?? okBefore?.kicad)
  const edaFormat = (edaAfter ?? edaBefore)?.format
  const edaNotes = [...new Set([...(edaBefore?.notes ?? []), ...(edaAfter?.notes ?? [])])]
  const partCount = (c: PartChange) => parts.filter((p) => p.change === c).length
  const partSummary = (['added', 'removed', 'changed', 'moved'] as const)
    .map((c) => [c, partCount(c)] as const)
    .filter(([, k]) => k > 0)
    .map(([c, k]) => `${k} ${c}`)
    .join(' · ')
  const docLabel = (d: DocEntry) =>
    `${d.kind === 'pcb' ? 'Board' : 'Sheet'}: ${d.name}${d.state === 'changed' ? ' — changed' : d.state === 'added' ? ' — added' : d.state === 'removed' ? ' — removed' : ''}`
  const sizeOf = (side: Side) => {
    const r = side === 'before' ? okBefore : okAfter
    return [r && board ? `${r.layers.length} layers` : null, r ? formatSize(r.size) : null].filter(Boolean).join(' · ')
  }
  const summary =
    both && okBefore && okAfter
      ? board
        ? changed.length
          ? `${changed.length} of ${layers.length} layers changed`
          : 'No layer looks different'
        : changed.length
          ? 'The sheet looks different'
          : 'The sheet looks the same'
      : null

  return (
    <div className={`img-diff kicad-diff ${fill ? 'fill' : 'boxed'}`}>
      <div className="img-diff-bar" role="toolbar" aria-label={board ? 'Board comparison' : 'Schematic comparison'}>
        {title && (
          <span className="img-diff-title" title={file.path}>
            {file.path}
          </span>
        )}
        {eda && docs.length > 1 && (
          <select
            className="small eda-docs"
            aria-label="Sheet or board"
            title={`${docs.length} sheets and boards in this file; ${docs.filter((d) => d.state !== 'same' && d.state !== 'only').length} changed`}
            value={docId ?? ''}
            onChange={(e) => setPickedDoc(e.target.value)}
          >
            {docs.map((d) => (
              <option key={d.id} value={d.id}>
                {docLabel(d)}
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
            <button
              type="button"
              className={`small ${mode === 'overlay' ? 'active' : ''}`}
              aria-pressed={mode === 'overlay'}
              disabled={engine === 'none'}
              title={engine === 'none' ? 'The overlay needs the graphics card (GPU acceleration in Settings, and a graphics driver that supports WebGL)' : 'Both versions in one view: red only before, green only after'}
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
          <span className="img-zoom-value" aria-live="polite" title={`Zoom, where 100% shows the whole ${what}`}>
            {Math.round(current.zoom * 100).toLocaleString()}%
          </span>
          <button type="button" className="small" aria-label="Zoom in" title="Zoom in (+)" onClick={() => zoomBy(STEP)}>
            +
          </button>
          <button type="button" className={`small ${view.fit ? 'active' : ''}`} aria-pressed={view.fit} title={`Show the whole ${what} (0)`} onClick={fit}>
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
          <button type="button" className="small" onClick={onShowText} title={`Show the ${what}’s text diff`}>
            Text
          </button>
        )}
        {onExpand && (
          <button type="button" className="small" onClick={onExpand} title="Open in a larger window">
            Larger
          </button>
        )}
      </div>
      {board && layers.length > 0 && (
        <div className="kicad-layers" role="group" aria-label="Layers">
          {layers.map((l) => (
            <button
              key={l.name}
              type="button"
              className={`small kicad-layer ${visible.has(l.name) ? 'active' : ''} ${l.changed ? 'changed' : ''}`}
              aria-pressed={visible.has(l.name)}
              title={`${l.label}${l.changed ? ': changed' : ''}`}
              onClick={() => toggle(l.name)}
            >
              <span className="kicad-swatch" style={{ background: l.colour ?? 'transparent' }} />
              {eda ? l.label : l.name}
              {l.changed && <span className="kicad-dot" aria-label="changed" />}
            </button>
          ))}
          <span className="kicad-layer-sets">
            {both && (
              <button type="button" className="small" disabled={!changed.length} onClick={() => setShownLayers(new Set(changed.map((l) => l.name)))} title="Show only the layers that changed">
                Changed
              </button>
            )}
            <button type="button" className="small" onClick={() => setShownLayers(null)} title="Copper, silkscreen and the board outline">
              Usual
            </button>
            <button type="button" className="small" onClick={() => setShownLayers(new Set(layers.map((l) => l.name)))}>
              All
            </button>
          </span>
        </div>
      )}
      <div
        ref={stage}
        className={`img-stage kicad-stage ${mode} ${backdrop}`}
        tabIndex={0}
        aria-label={`${file.path}: ${what} ${both ? 'before and after' : label(sides[0]).toLowerCase()}. Drag to move, ${wheelZoom ? 'wheel' : 'Ctrl + wheel'} or + and − to zoom, 0 to show it all.`}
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
        <canvas ref={canvas} className="kicad-gl" data-pending={pending} aria-hidden="true" />
        {mode === 'overlay' ? overlayPane() : sides.map(pane)}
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
          aria-label={`Swipe: how much of the ${what} before is shown`}
          onChange={(e) => setSwipe(Number(e.target.value) / 100)}
        />
      )}
      <div className="img-diff-info">
        {sides.map((side) => (
          <span key={side} className={`img-info ${side}`}>
            <strong>{label(side)}</strong> {sizeOf(side)}
          </span>
        ))}
        {summary && <span className={changed.length ? 'img-changed' : 'muted'}>{summary}</span>}
        {mode === 'overlay' && (
          <span className="kicad-legend" aria-label="Overlay colours">
            <span className="kicad-key gone" /> only before <span className="kicad-key added" /> only after <span className="kicad-key same" /> unchanged
          </span>
        )}
        <span className="spacer" />
        {kicadVersion && <span className="muted">Drawn by KiCad {kicadVersion}</span>}
        {edaFormat && (
          <span className="muted" title={edaNotes.join('\n') || undefined}>
            {edaFormat === 'altium' ? 'Drawn by DiffStation from Altium (with altiumts)' : `Drawn by DiffStation from EasyEDA ${edaFormat === 'pro' ? 'Pro' : 'Standard'}`}
            {edaNotes.length > 0 ? ' · some parts not drawn' : ''}
          </span>
        )}
      </div>
      {eda && both && docBefore && docAfter && (
        <details className="eda-parts" open={parts.length > 0 && parts.length <= 12}>
          <summary>
            <strong>Parts</strong> <span className={parts.length ? 'img-changed' : 'muted'}>{parts.length ? partSummary : 'none added, removed, changed or moved'}</span>
          </summary>
          {parts.length > 0 && (
            <ul className="eda-part-list" aria-label="Changed parts">
              {parts.map((p) => {
                const at = p.after ?? p.before!
                return (
                  <li key={p.ref}>
                    <button type="button" className="eda-part" title={`Show ${p.ref} in the drawing`} onClick={() => focus(at.x, at.y)}>
                      <span className={`eda-part-tag ${p.change}`}>{p.change}</span>
                      <strong>{p.ref}</strong>
                      <span className="muted">{p.detail}</span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </details>
      )}
    </div>
  )
}
