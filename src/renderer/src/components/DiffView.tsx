import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { LineAction } from '../../../shared/patch'
import { buildDiffDoc, type DiffDoc, type DocFile } from '../diffDoc'
import { setDiffPrefs, useDiffPrefs } from '../diffPrefs'
import { useStore } from '../store'
import { DiffEditors, type ZoneSlot } from './diffEditors'
import { ImageDiff, ImageDiffDialog, imageMime, isDrawio, isDxf, isPdf, isSvg, type ImageFile } from './ImageDiff'
import { isKicad, isKicadBoard } from './kicadFiles'
import { easyedaBoardByName, isEasyeda } from './easyedaFiles'
import { isAltium, isAltiumBoard } from './altiumFiles'
import { isCad } from './cadFiles'

// pdf.js is large: loaded the first time a PDF is shown.
const PdfDiff = lazy(() => import('./PdfDiff'))
const DxfDiff = lazy(() => import('./DxfDiff'))
const DrawioDiff = lazy(() => import('./DrawioDiff'))
const KicadDiff = lazy(() => import('./KicadDiff'))
const CadDiff = lazy(() => import('./CadDiff'))
import { useMonaco } from '../useMonaco'

const ACTION_LABELS: Record<LineAction, string> = {
  stage: 'Stage',
  unstage: 'Unstage',
  discard: 'Discard'
}

interface Props {
  text: string
  empty: string
  /** Line actions available for this diff. Omit (or empty) for a read-only diff. */
  actions?: LineAction[]
  /** Apply an action to the given raw line indices. Resolves when done. */
  onLineAction?(action: LineAction, lines: number[]): Promise<void> | void
  busy?: boolean
  /** Show History / Blame buttons on file headers. */
  onOpenFile?(path: string, mode: 'history' | 'blame'): void
}

/** A file whose versions can be shown as pictures: a binary image, or an SVG (text that is a picture). */
const LFS_LINE = 'version https://git-lfs.github.com/spec/v1'
const isLfsPointer = (f: DocFile) => f.oldText.includes(LFS_LINE) || f.newText.includes(LFS_LINE)
/** An EasyEDA schematic or board (Standard ones are .json: told apart by what the diff shows of them). */
const easyedaSeen = new WeakMap<DocFile, boolean>()
const isEda = (f: DocFile) => {
  let v = easyedaSeen.get(f)
  if (v === undefined) {
    v = isEasyeda(f.path, [...f.newText, ...f.oldText, ...(f.fullNew?.slice(0, 3) ?? []), ...(f.fullOld?.slice(0, 3) ?? [])], f.binary)
    easyedaSeen.set(f, v)
  }
  return v
}
/** An old KiCad schematic (KiCad 4–5's .sch), told apart from other tools' .sch by its lines. */
const kicadSeen = new WeakMap<DocFile, boolean>()
const OLD_KICAD_LINE = /^(EESchema Schematic File|\$Comp|\$EndComp|\$Sheet|\$EndSheet|Wire (Wire|Bus|Notes) Line|Entry (Wire|Bus) (Line|Bus)|Connection ~|NoConn ~|Text (Label|HLabel|GLabel|Notes) |\$Descr |\$EndSCHEMATC)/
const isOldKicad = (f: DocFile) => {
  if (!/\.sch$/i.test(f.path) || f.binary) return false
  let v = kicadSeen.get(f)
  if (v === undefined) {
    v = [...f.newText, ...f.oldText, ...(f.fullNew?.slice(0, 3) ?? []), ...(f.fullOld?.slice(0, 3) ?? [])].some((l) => OLD_KICAD_LINE.test(l.trimStart()))
    kicadSeen.set(f, v)
  }
  return v
}
const isKicadDoc = (f: DocFile) => isKicad(f.path) || isOldKicad(f)
const isKicadFile = (f: ImageFile) => isKicad(f.path) || !!f.kicad
/** Drawn by a viewer of its own (not an image): PDF, DXF, draw.io, KiCad, EasyEDA, Altium, 3D models. */
const isDrawing = (f: DocFile) => isPdf(f.path) || isDxf(f.path) || isDrawio(f.path) || isKicadDoc(f) || isAltium(f.path) || isCad(f.path) || isEda(f)
const isPicture = (f: DocFile) => !!(f.oldOid || f.newOid) && (isDrawing(f) || (!!imageMime(f.path) && (f.binary || isSvg(f.path) || isLfsPointer(f))))
/** Shown as pictures, but also has a text diff to switch to: SVGs, and PDFs Git sees as text. */
const hasText = (f: DocFile) => isSvg(f.path) || (isDrawing(f) && !f.binary && !isLfsPointer(f) && f.hunkCount > 0)
const pictureOf = (f: DocFile): ImageFile => ({ path: f.path, oldOid: f.oldOid, newOid: f.newOid, easyeda: isEda(f) || undefined, kicad: isOldKicad(f) || undefined })

const plural = (n: number, one: string) => `${n.toLocaleString()} ${one}${n === 1 ? '' : 's'}`

// Old file texts by blob id (a blob never changes), shared by every diff view.
const blobCache = new Map<string, string>()
const BLOB_CACHE_MAX = 600

function cachedBlob(oid: string): string | undefined {
  return blobCache.get(oid)
}

function remember(oid: string, text: string): void {
  blobCache.delete(oid)
  blobCache.set(oid, text)
  // Oldest first in a Map: drop from the front.
  while (blobCache.size > BLOB_CACHE_MAX) blobCache.delete(blobCache.keys().next().value!)
}

export function DiffView({ text, empty, actions = [], onLineAction, busy = false, onOpenFile }: Props) {
  const { module, error } = useMonaco()
  const repoId = useStore((s) => s.repoId)
  const base = useMemo(() => buildDiffDoc(text), [text])
  /** Bumped when old file texts arrive. */
  const [blobsLoaded, setBlobsLoaded] = useState(0)
  /** Gaps shown in this diff ("file:gap"); forgotten when the diff text changes. */
  const [gaps, setGaps] = useState<{ text: string; keys: Set<string> }>({ text: '', keys: new Set() })
  /** Files shown whole, by path; kept while the diff changes (e.g. staging lines of that file). */
  const [wholeFiles, setWholeFiles] = useState<Set<string>>(() => new Set())

  // The old side of each file, for the unchanged lines the diff leaves out and whole-file highlighting.
  useEffect(() => {
    if (!repoId) return
    const need = [
      ...new Set(base.files.filter((f) => f.oldOid && f.hunkCount > 0 && cachedBlob(f.oldOid) === undefined).map((f) => f.oldOid!))
    ].slice(0, 400)
    if (need.length === 0) return
    let live = true
    window.api.blobs(repoId, need).then(
      (texts) => {
        texts.forEach((t, i) => t !== null && remember(need[i], t))
        if (live) setBlobsLoaded((n) => n + 1)
      },
      () => undefined // Without them the diff still works, just without expanding.
    )
    return () => {
      live = false
    }
  }, [base, repoId])

  const doc = useMemo(() => {
    const oldTexts = new Map<number, string>()
    base.files.forEach((f, i) => {
      const t = f.oldOid ? cachedBlob(f.oldOid) : undefined
      if (t !== undefined) oldTexts.set(i, t)
    })
    if (oldTexts.size === 0) return base
    const keys = gaps.text === text ? gaps.keys : new Set<string>()
    return buildDiffDoc(text, {
      oldTexts,
      expanded: (file, gap) => wholeFiles.has(base.files[file].path) || keys.has(`${file}:${gap}`)
    })
    // blobsLoaded: the cache changed.
  }, [base, text, gaps, wholeFiles, blobsLoaded])

  const showGap = (file: number, gap: number) =>
    setGaps((g) => ({ text, keys: new Set([...(g.text === text ? g.keys : []), `${file}:${gap}`]) }))
  const setWhole = (path: string, whole: boolean) => {
    setWholeFiles((w) => {
      const next = new Set(w)
      if (whole) next.add(path)
      else next.delete(path)
      return next
    })
    if (!whole) {
      // Collapsing also hides the gaps opened one by one.
      const file = doc.files.findIndex((f) => f.path === path)
      setGaps((g) => ({ text, keys: new Set([...(g.text === text ? g.keys : [])].filter((k) => !k.startsWith(`${file}:`))) }))
    }
  }
  const { layout, wrap } = useDiffPrefs()
  const split = layout === 'split'
  const interactive = actions.length > 0 && !!onLineAction
  /** SVGs as text instead of pictures (per diff shown). */
  const [svgText, setSvgText] = useState(false)
  /** The file whose images are open in the larger window. */
  const [bigImage, setBigImage] = useState<ImageFile | null>(null)
  const pictures = base.files.length > 0 && base.files.every(isPicture)
  const hasSvg = base.files.some(hasText)
  // Only pictures: the image viewer instead of the text editors.
  const picturesOnly = pictures && !(hasSvg && svgText)
  const hasCode = doc.files.length > 0 && !picturesOnly
  const [targets, setTargets] = useState<number[]>([])
  const [slots, setSlots] = useState<ZoneSlot[]>([])
  const [announcement, setAnnouncement] = useState('')
  const host = useRef<HTMLDivElement>(null)
  const editors = useRef<DiffEditors | null>(null)

  const run = (action: LineAction, lines: number[]) => {
    if (busy || lines.length === 0 || !onLineAction || !actions.includes(action)) return
    if (action === 'discard') {
      const what = lines.length === 1 ? 'this line' : `these ${lines.length} lines`
      if (!confirm(`Discard ${what}? This cannot be undone.`)) return
    }
    void onLineAction(action, lines)
  }
  const primary: LineAction = actions.includes('stage') ? 'stage' : 'unstage'

  // The editors call back into whatever this render's props are.
  const latest = useRef({ run, targets, primary, doc })
  latest.current = { run, targets, primary, doc }

  useEffect(() => {
    if (!module || !host.current || !hasCode) return
    const e = new DiffEditors(module, host.current, split, wrap, interactive, {
      onLineButton: (raws) => {
        const { run, primary } = latest.current
        run(primary, raws)
      },
      onTargets: setTargets,
      onZones: setSlots,
      onAnnounce: setAnnouncement,
      onKey: (key) => {
        const { run, targets, primary } = latest.current
        run(key === 'primary' ? primary : 'discard', targets)
      }
    }, interactive && (actions.includes('stage') || actions.includes('unstage')) ? primary : null)
    editors.current = e
    e.setDoc(latest.current.doc)
    return () => {
      e.dispose()
      editors.current = null
      setSlots([])
      setTargets([])
    }
    // wrap is applied below without recreating the editors.
  }, [module, split, hasCode, interactive, primary])

  useEffect(() => editors.current?.setDoc(doc), [doc])
  useEffect(() => editors.current?.setWrap(wrap), [wrap])

  if (!text) return <div className="diff empty">{empty}</div>

  /** The viewer for one file: images, a PDF's pages, a DXF drawing, a KiCad, EasyEDA or Altium schematic or board. */
  const viewer = (file: ImageFile, props: { fill?: boolean; wheelZoom?: boolean; title?: boolean; onExpand?(): void; onShowText?(): void; extra?: ReactNode }) =>
    file.easyeda ? (
      <Suspense key={file.path} fallback={<div className="diff empty">Loading the EasyEDA viewer…</div>}>
        <KicadDiff repoId={repoId!} file={file} source="easyeda" {...props} />
      </Suspense>
    ) : isPdf(file.path) ? (
      <Suspense key={file.path} fallback={<div className="diff empty">Loading the PDF viewer…</div>}>
        <PdfDiff repoId={repoId!} file={file} fill={props.fill} title={props.title} onExpand={props.onExpand} onShowText={props.onShowText} extra={props.extra} />
      </Suspense>
    ) : isCad(file.path) ? (
      <Suspense key={file.path} fallback={<div className="diff empty">Loading the 3D viewer…</div>}>
        <CadDiff repoId={repoId!} file={file} {...props} />
      </Suspense>
    ) : isAltium(file.path) ? (
      <Suspense key={file.path} fallback={<div className="diff empty">Loading the Altium viewer…</div>}>
        <KicadDiff repoId={repoId!} file={file} source="altium" {...props} />
      </Suspense>
    ) : isKicadFile(file) ? (
      <Suspense key={file.path} fallback={<div className="diff empty">Loading the KiCad viewer…</div>}>
        <KicadDiff repoId={repoId!} file={file} {...props} />
      </Suspense>
    ) : isDxf(file.path) ? (
      <Suspense key={file.path} fallback={<div className="diff empty">Loading the drawing viewer…</div>}>
        <DxfDiff repoId={repoId!} file={file} {...props} />
      </Suspense>
    ) : isDrawio(file.path) ? (
      <Suspense key={file.path} fallback={<div className="diff empty">Loading the diagram viewer…</div>}>
        <DrawioDiff repoId={repoId!} file={file} {...props} />
      </Suspense>
    ) : (
      <ImageDiff key={file.path} repoId={repoId!} file={file} {...props} />
    )
  const bigDialog = bigImage && repoId && (
    <ImageDiffDialog repoId={repoId} file={bigImage} onClose={() => setBigImage(null)}>
      {bigImage.easyeda || isPdf(bigImage.path) || isDxf(bigImage.path) || isDrawio(bigImage.path) || isKicadFile(bigImage) || isAltium(bigImage.path) || isCad(bigImage.path) ? viewer(bigImage, { fill: true, wheelZoom: true }) : undefined}
    </ImageDiffDialog>
  )

  if (picturesOnly && repoId) {
    const files = base.files
    return (
      <div className="diff-pane">
        {files.length === 1 ? (
          viewer(pictureOf(files[0]), {
            fill: true,
            wheelZoom: true,
            onShowText: hasText(files[0]) ? () => setSvgText(true) : undefined,
            extra: onOpenFile && (
              <button className="small" onClick={() => onOpenFile(files[0].path, 'history')} title={`History of ${files[0].path}`}>
                History
              </button>
            )
          })
        ) : (
          <div className="img-diff-list" aria-label={plural(files.length, 'file')}>
            {files.map((f) =>
              viewer(pictureOf(f), {
                title: true,
                onExpand: () => setBigImage(pictureOf(f)),
                onShowText: hasText(f) ? () => setSvgText(true) : undefined
              })
            )}
          </div>
        )}
        {bigDialog}
      </div>
    )
  }

  const count = targets.length
  const added = doc.files.reduce((s, f) => s + f.added, 0)
  const removed = doc.files.reduce((s, f) => s + f.removed, 0)

  return (
    <div className="diff-pane">
      {hasCode && (
        <div className="diff-toolbar" role="toolbar" aria-label="Diff">
          {interactive ? (
            count === 0 ? (
              <span className="muted diff-hint">
                <span className="diff-hint-btn">{primary === 'stage' ? '+' : '−'}</span> {primary === 'stage' ? 'stages' : 'unstages'} a line · or select lines (mouse, <kbd>Shift</kbd>+<kbd>↑↓</kbd>){' '}
                <span className="keys">
                  · <kbd>Enter</kbd> {primary === 'stage' ? 'stages' : 'unstages'}
                  {actions.includes('discard') && (
                    <>
                      {' '}
                      · <kbd>Del</kbd> discards
                    </>
                  )}{' '}
                  · <kbd>N</kbd> / <kbd>P</kbd> hunks
                </span>
              </span>
            ) : (
              <>
                <span>{plural(count, 'line')} selected</span>
                {actions.map((a) => (
                  <button
                    key={a}
                    className={a === 'discard' ? 'small danger' : 'small primary'}
                    disabled={busy}
                    onClick={() => run(a, targets)}
                  >
                    {ACTION_LABELS[a]} {count === 1 ? 'line' : 'lines'}
                  </button>
                ))}
              </>
            )
          ) : (
            <span className="muted diff-summary">
              {doc.files.length > 1 && <>{plural(doc.files.length, 'file')} · </>}
              <span className="diff-added">+{added.toLocaleString()}</span>{' '}
              <span className="diff-removed">−{removed.toLocaleString()}</span>
            </span>
          )}
          <span className="spacer" />
          {pictures && hasSvg && svgText && (
            <button className="small" onClick={() => setSvgText(false)} title="Show the pictures, pages or drawings">
              {base.files.some((f) => isPdf(f.path)) ? 'Pages' : base.files.some((f) => isDxf(f.path) || isKicadDoc(f) || isAltium(f.path) || isEda(f)) ? 'Drawing' : base.files.some((f) => isCad(f.path)) ? 'Model' : base.files.some((f) => isDrawio(f.path)) ? 'Diagram' : 'Picture'}
            </button>
          )}
          {doc.files.length > 1 && (
            <select
              className="diff-file-jump"
              aria-label="Go to file"
              value=""
              onChange={(e) => editors.current?.revealFile(Number(e.target.value))}
            >
              <option value="" disabled>
                Go to file…
              </option>
              {doc.files.map((f, i) => (
                <option key={i} value={i}>
                  {f.title}
                </option>
              ))}
            </select>
          )}
          <div className="segmented" role="group" aria-label="Diff layout">
            <button className={`small ${split ? '' : 'active'}`} aria-pressed={!split} onClick={() => setDiffPrefs({ layout: 'inline' })}>
              Inline
            </button>
            <button className={`small ${split ? 'active' : ''}`} aria-pressed={split} onClick={() => setDiffPrefs({ layout: 'split' })}>
              Side by side
            </button>
          </div>
          {!split && (
            <button
              className="small"
              aria-pressed={wrap}
              title="Wrap long lines"
              onClick={() => setDiffPrefs({ wrap: !wrap })}
            >
              Wrap
            </button>
          )}
        </div>
      )}
      {doc.preamble.length > 0 && (
        <pre className={`diff-preamble ${hasCode ? '' : 'alone'}`} tabIndex={0} aria-label="Details">
          {doc.preamble.join('\n')}
        </pre>
      )}
      {hasCode &&
        (error ? (
          <div className="diff empty">Couldn’t load the diff viewer: {error}</div>
        ) : (
          <>
            {!module && <div className="diff empty">Loading…</div>}
            {/* Filled by DiffEditors, not React. */}
            <div ref={host} className={`diff-editors ${split ? 'split' : 'inline'}`} hidden={!module} />
          </>
        ))}
      {slots.map((s) =>
        createPortal(
          <ZoneContent
            slot={s}
            doc={doc}
            split={split}
            actions={interactive ? actions : []}
            busy={busy}
            run={run}
            onOpenFile={onOpenFile}
            onShowGap={showGap}
            whole={wholeFiles}
            onWhole={setWhole}
            onImages={repoId ? (file) => setBigImage(pictureOf(doc.files[file])) : undefined}
          />,
          s.node,
          s.key
        )
      )}
      <div className="sr-only" aria-live="polite">
        {announcement}
      </div>
      {bigDialog}
    </div>
  )
}

interface ZoneProps {
  slot: ZoneSlot
  doc: DiffDoc
  split: boolean
  actions: LineAction[]
  busy: boolean
  run(action: LineAction, lines: number[]): void
  onOpenFile?(path: string, mode: 'history' | 'blame'): void
  onShowGap(file: number, gap: number): void
  whole: Set<string>
  onWhole(path: string, whole: boolean): void
  /** Open a file's images in the larger window. */
  onImages?(file: number): void
}

/** A file or hunk header inside the editor. In side by side, the text is on the left and the buttons on the right. */
const lines = (n: number) => `${n.toLocaleString()} unchanged line${n === 1 ? '' : 's'}`

function ZoneContent({ slot, doc, split, actions, busy, run, onOpenFile, onShowGap, whole, onWhole, onImages }: ZoneProps) {
  const { zone } = slot
  // The doc can be newer than the zones for one render.
  if (zone.kind === 'truncated') return <div className="md-zone-inner md-truncated">Diff truncated: too large to display</div>
  const showText = !split || slot.editor === 0
  const showButtons = !split || slot.editor === 1

  if (zone.kind === 'more') {
    const f = doc.files[zone.file]
    if (!f || f.hiddenBelow === 0) return null
    return (
      <div className="md-zone-inner md-more">
        {showText && (
          <button className="small ghost md-expand" onClick={() => onShowGap(zone.file, f.hunkCount)}>
            ↓ Show {lines(f.hiddenBelow)}
          </button>
        )}
      </div>
    )
  }

  if (zone.kind === 'file') {
    const f = doc.files[zone.file]
    if (!f) return null
    return (
      <div className="md-zone-inner">
        <div className="md-file">
          {showText && (
            <>
              <span className="md-file-title" title={f.title}>
                {f.title}
              </span>
              <span className="diff-added">+{f.added}</span>
              <span className="diff-removed">−{f.removed}</span>
            </>
          )}
          {showButtons && (f.hasHidden || whole.has(f.path)) && (
            <span className="md-actions">
              {f.hasHidden ? (
                <button className="small ghost" onClick={() => onWhole(f.path, true)} title="Show the unchanged lines too">
                  Whole file
                </button>
              ) : (
                <button className="small ghost" onClick={() => onWhole(f.path, false)} title="Show only the changes">
                  Changes only
                </button>
              )}
            </span>
          )}
          {showButtons && onImages && isPicture(f) && (
            <span className="md-actions">
              <button className="small" onClick={() => onImages(zone.file)} title={isCad(f.path) ? 'Compare the 3D models before and after' : isEda(f) ? `Compare the ${easyedaBoardByName(f.path) ? 'board' : 'schematics and boards'} before and after` : isPdf(f.path) ? 'Compare the pages before and after' : isDxf(f.path) ? 'Compare the drawings before and after' : isDrawio(f.path) ? 'Compare the diagrams before and after' : isKicadDoc(f) || isAltium(f.path) ? `Compare the ${isKicadBoard(f.path) || isAltiumBoard(f.path) ? 'board' : 'schematic'} before and after` : 'Compare the images before and after'}>
                {isCad(f.path) ? 'Compare models' : isEda(f) ? (easyedaBoardByName(f.path) ? 'Compare boards' : 'Compare drawings') : isPdf(f.path) ? 'Compare pages' : isDxf(f.path) ? 'Compare drawings' : isDrawio(f.path) ? 'Compare diagrams' : isKicadDoc(f) || isAltium(f.path) ? (isKicadBoard(f.path) || isAltiumBoard(f.path) ? 'Compare boards' : 'Compare schematics') : 'Compare images'}
              </button>
            </span>
          )}
          {showButtons && onOpenFile && (
            <span className="md-actions">
              <button className="small ghost" onClick={() => onOpenFile(f.path, 'history')} title={`History of ${f.path}`}>
                History
              </button>
              <button className="small ghost" onClick={() => onOpenFile(f.path, 'blame')} title={`Blame ${f.path}`}>
                Blame
              </button>
            </span>
          )}
        </div>
        {showText && f.meta.map((m, i) => <div key={i} className="md-meta">{m}</div>)}
        {!showText && f.meta.map((_, i) => <div key={i} className="md-meta" />)}
      </div>
    )
  }

  const h = doc.hunks[zone.hunk]
  if (!h) return null
  return (
    <div className="md-zone-inner md-hunk">
      {showText && h.hiddenAbove > 0 && (
        <button className="small ghost md-expand" title="Show the unchanged lines above" onClick={() => onShowGap(h.file, h.index)}>
          ↑ {lines(h.hiddenAbove)}
        </button>
      )}
      {showText && <span className="md-hunk-text">{h.header}</span>}
      {showButtons && actions.length > 0 && h.changes.length > 0 && (
        <span className="md-actions">
          {actions.map((a) => (
            <button
              key={a}
              className={`small ${a === 'discard' ? 'danger' : ''}`}
              disabled={busy}
              onClick={() => run(a, h.changes)}
            >
              {ACTION_LABELS[a]} hunk
            </button>
          ))}
        </span>
      )}
    </div>
  )
}
