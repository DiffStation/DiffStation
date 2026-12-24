// Diff images for pull requests: the page the DiffStation GitHub Action screenshots (browser preview only).
//
//   /?capture=1&repo=<folder>&base=<commit>&head=<commit>
//
// It lists the drawings and models that changed between base and head (as a pull request shows them:
// since the commit they share), then shows them one at a time in their viewer, as an overlay where the
// viewer has one. The driver (actions/diff-images/capture.mjs) reads window.__diffImages to know when
// to take each picture, and calls window.__diffImages.next() for the next file.
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import type { RepoInfo } from '../../../shared/api'
import { buildDiffDoc, type DocFile } from '../diffDoc'
import { errorMessage } from '../store'
import { previewAddRepo } from '../webApi'
import { isDrawio, isDxf, type ImageFile } from './ImageDiff'
import { isKicad } from './kicadFiles'
import { isEasyeda } from './easyedaFiles'
import { isAltium } from './altiumFiles'
import { isCad } from './cadFiles'

const DxfDiff = lazy(() => import('./DxfDiff'))
const DrawioDiff = lazy(() => import('./DrawioDiff'))
const KicadDiff = lazy(() => import('./KicadDiff'))
const CadDiff = lazy(() => import('./CadDiff'))

export type CaptureKind = 'kicad' | 'easyeda' | 'altium' | 'dxf' | 'drawio' | 'model'

export interface CaptureFile {
  path: string
  kind: CaptureKind
  status: 'added' | 'deleted' | 'modified'
}

export interface CaptureState {
  /** listing: finding the files; showing: a file is on screen (see ready); done: all shown; failed: see error. */
  state: 'listing' | 'showing' | 'done' | 'failed'
  files: CaptureFile[]
  /** The file on screen. */
  index: number
  /** The file on screen has finished drawing (or gave up: see note). */
  ready: boolean
  /** Text the viewer shows under the picture (a summary of the changes), once ready. */
  note: string
  error: string | null
  next(): void
}

declare global {
  interface Window {
    __diffImages?: CaptureState
  }
}

const kindOf = (f: DocFile): CaptureKind | null => {
  if (isCad(f.path)) return 'model'
  if (isAltium(f.path)) return 'altium'
  if (isKicad(f.path)) return 'kicad'
  if (isDxf(f.path)) return 'dxf'
  if (isDrawio(f.path)) return 'drawio'
  if (isEasyeda(f.path, [...f.newText, ...f.oldText], f.binary)) return 'easyeda'
  return null
}

// Overlay where the viewer has it (draw.io: side by side, with the changes marked); the dark backdrop.
const PREFS: Record<string, string> = {
  'diffstation.kicadDiff.mode': 'overlay',
  'diffstation.easyedaDiff.mode': 'overlay',
  'diffstation.altiumDiff.mode': 'overlay',
  'diffstation.dxfDiff.mode': 'overlay',
  'diffstation.cadDiff.mode': 'overlay',
  'diffstation.cadDiff.tint': 'on',
  'diffstation.drawioDiff.mode': 'side',
  'diffstation.drawioDiff.marks': 'on'
}

/** A viewer is still busy while it shows a message such as "Reading the model…". */
const BUSY = /…/
/** Drawn when nothing has changed on screen for this long. */
const SETTLE_MS = 1500
/** Give up waiting (and take the picture anyway) after this long. */
const TIMEOUT_MS = 120_000

export function CaptureView({ params }: { params: URLSearchParams }) {
  const [repo, setRepo] = useState<RepoInfo | null>(null)
  const [files, setFiles] = useState<(CaptureFile & { image: ImageFile })[] | null>(null)
  const [index, setIndex] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const box = useRef<HTMLDivElement>(null)

  const state = (patch: Partial<CaptureState>) => {
    const s = window.__diffImages
    if (s) Object.assign(s, patch)
  }

  useEffect(() => {
    document.getElementById('splash')?.remove()
    for (const [k, v] of Object.entries(PREFS)) localStorage.setItem(k, v)
    window.__diffImages = { state: 'listing', files: [], index: 0, ready: false, note: '', error: null, next: () => setIndex((i) => i + 1) }
    const dir = params.get('repo') ?? ''
    const base = params.get('base') ?? ''
    const head = params.get('head') ?? ''
    ;(async () => {
      if (!dir || !base || !head) throw new Error('Give repo, base and head in the address')
      const r = await previewAddRepo(dir)
      const text = await window.api.compareDiff(r.id, base, head, 'since-split', null)
      const found = buildDiffDoc(text).files.flatMap((f) => {
        const kind = kindOf(f)
        if (!kind || !(f.oldOid || f.newOid)) return []
        const status: CaptureFile['status'] = !f.oldOid ? 'added' : !f.newOid ? 'deleted' : 'modified'
        return [{ path: f.path, kind, status, image: { path: f.path, oldOid: f.oldOid, newOid: f.newOid, easyeda: kind === 'easyeda' || undefined } }]
      })
      setRepo(r)
      setFiles(found)
      state({ state: found.length ? 'showing' : 'done', files: found.map(({ image: _, ...f }) => f) })
    })().catch((e) => {
      setError(errorMessage(e))
      state({ state: 'failed', error: errorMessage(e) })
    })
  }, [params])

  // Wait for the file on screen to finish drawing.
  useEffect(() => {
    if (!files) return
    if (index >= files.length) {
      state({ state: 'done', index, ready: false })
      return
    }
    state({ state: 'showing', index, ready: false, note: '' })
    const started = Date.now()
    let last = ''
    let since = Date.now()
    const timer = window.setInterval(() => {
      const el = box.current
      if (!el) return
      const text = el.innerText
      const busy = BUSY.test(text) || !!el.querySelector('.kicad-loading, [aria-busy="true"]')
      if (text !== last || busy) {
        last = text
        since = Date.now()
      }
      const timedOut = Date.now() - started > TIMEOUT_MS
      if ((!busy && Date.now() - since > SETTLE_MS) || timedOut) {
        window.clearInterval(timer)
        const info = el.querySelector('.img-diff-info') as HTMLElement | null
        const note = (info?.innerText ?? '').replace(/\s+/g, ' ').trim()
        state({ ready: true, note: timedOut ? `Still drawing after ${TIMEOUT_MS / 1000} s. ${note}`.trim() : note })
      }
    }, 250)
    return () => window.clearInterval(timer)
  }, [files, index])

  if (error) return <div className="capture-message">{error}</div>
  if (!files || !repo) return <div className="capture-message">Finding the changed files…</div>
  const f = files[index]
  if (!f) return <div className="capture-message">Done</div>
  const props = { repoId: repo.id, file: f.image, fill: true }
  return (
    <div className="capture-box" id="capture-box" ref={box} key={`${index}:${f.path}`}>
      <Suspense fallback={<div className="capture-message">Loading…</div>}>
        {f.kind === 'model' ? (
          <CadDiff {...props} />
        ) : f.kind === 'dxf' ? (
          <DxfDiff {...props} />
        ) : f.kind === 'drawio' ? (
          <DrawioDiff {...props} />
        ) : (
          <KicadDiff {...props} source={f.kind === 'altium' ? 'altium' : f.kind === 'easyeda' ? 'easyeda' : 'kicad'} />
        )}
      </Suspense>
    </div>
  )
}
