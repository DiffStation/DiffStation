// What the versions of a conflicted file are, for a conflict resolved by picking a side (a binary
// file, or one that a side deleted): both pictures for images, PDFs, drawings and KiCad files;
// what the remaining side changed, for a file the other side deleted; otherwise their sizes.
import { lazy, Suspense } from 'react'
import type { ConflictInfo } from '../../../shared/api'
import { diffMatches, splitText } from '../../../shared/merge3'
import { formatSize } from '../fileType'
import type { SideLabels } from '../mergeDoc'
import { ImageDiff, imageMime, isDrawio, isDxf, isPdf, type ImageFile } from './ImageDiff'
import { isKicad } from './kicadFiles'
import { isEasyeda } from './easyedaFiles'
import { isAltium } from './altiumFiles'
import { isCad } from './cadFiles'

const PdfDiff = lazy(() => import('./PdfDiff'))
const DxfDiff = lazy(() => import('./DxfDiff'))
const DrawioDiff = lazy(() => import('./DrawioDiff'))
const KicadDiff = lazy(() => import('./KicadDiff'))
const CadDiff = lazy(() => import('./CadDiff'))

/** Unchanged lines shown around each change. */
const CONTEXT = 3
/** Lines shown at most; a longer change says how much more there is. */
const MAX_LINES = 400

type Row = { kind: 'same' | 'add' | 'del'; text: string; old?: number; new?: number } | { kind: 'skip'; count: number }

/** The change from `base` to `text`, as rows with a few unchanged lines around each change. */
export function changeRows(base: string, text: string): Row[] {
  const a = splitText(base).lines
  const b = splitText(text).lines
  const all: Exclude<Row, { kind: 'skip' }>[] = []
  let i = 0
  let j = 0
  for (const [mi, mj] of [...diffMatches(a, b), [a.length, b.length] as [number, number]]) {
    while (i < mi) all.push({ kind: 'del', text: a[i], old: ++i })
    while (j < mj) all.push({ kind: 'add', text: b[j], new: ++j })
    if (mi < a.length) all.push({ kind: 'same', text: a[mi], old: ++i, new: ++j })
  }
  const near = all.map(() => false)
  all.forEach((r, n) => {
    if (r.kind === 'same') return
    for (let k = Math.max(0, n - CONTEXT); k <= Math.min(all.length - 1, n + CONTEXT); k++) near[k] = true
  })
  const rows: Row[] = []
  for (let n = 0; n < all.length; n++) {
    if (near[n]) {
      rows.push(all[n])
      continue
    }
    let m = n
    while (m < all.length && !near[m]) m++
    rows.push({ kind: 'skip', count: m - n })
    n = m - 1
  }
  return rows
}

function ChangeList({ base, text, title }: { base: string; text: string; title: string }) {
  const rows = changeRows(base, text)
  const changed = rows.some((r) => r.kind === 'add' || r.kind === 'del')
  const shown = rows.slice(0, MAX_LINES)
  return (
    <section className="conflict-preview-text">
      <h4>{title}</h4>
      {!changed ? (
        <p className="muted">No change from the common ancestor.</p>
      ) : (
        <pre className="conflict-change" aria-label={title}>
          {shown.map((r, n) =>
            r.kind === 'skip' ? (
              <div key={n} className="cc-skip">
                ⋯ {r.count.toLocaleString()} unchanged line{r.count === 1 ? '' : 's'}
              </div>
            ) : (
              <div key={n} className={`cc-line ${r.kind}`}>
                <span className="cc-no">{r.old ?? ''}</span>
                <span className="cc-no">{r.new ?? ''}</span>
                <span className="cc-sign">{r.kind === 'add' ? '+' : r.kind === 'del' ? '−' : ' '}</span>
                {r.text}
              </div>
            )
          )}
          {rows.length > shown.length && <div className="cc-skip">⋯ {(rows.length - shown.length).toLocaleString()} more rows</div>}
        </pre>
      )}
    </section>
  )
}

export function ConflictPreview({ repoId, info, labels }: { repoId: string; info: ConflictInfo; labels: SideLabels }) {
  const { path, blobs } = info
  // A text conflict is no EasyEDA Pro project (a zip): an .epro then is some other program's.
  const easyeda = isEasyeda(path, [info.ours, info.theirs, info.base], info.textMergeable ? false : undefined)
  const visual = easyeda || isPdf(path) || isDxf(path) || isDrawio(path) || isKicad(path) || isAltium(path) || isCad(path) || !!imageMime(path)

  if (visual && (blobs.ours || blobs.theirs)) {
    const file: ImageFile = { path, oldOid: blobs.ours?.oid, newOid: blobs.theirs?.oid, names: { before: labels.ours, after: labels.theirs } }
    return (
      <div className="conflict-preview">
        <Suspense fallback={<div className="muted">Loading…</div>}>
          {easyeda ? (
            <KicadDiff repoId={repoId} file={{ ...file, easyeda: true }} source="easyeda" />
          ) : isPdf(path) ? (
            <PdfDiff repoId={repoId} file={file} />
          ) : isCad(path) ? (
            <CadDiff repoId={repoId} file={file} />
          ) : isAltium(path) ? (
            <KicadDiff repoId={repoId} file={file} source="altium" />
          ) : isKicad(path) ? (
            <KicadDiff repoId={repoId} file={file} />
          ) : isDxf(path) ? (
            <DxfDiff repoId={repoId} file={file} />
          ) : isDrawio(path) ? (
            <DrawioDiff repoId={repoId} file={file} />
          ) : (
            <ImageDiff repoId={repoId} file={file} />
          )}
        </Suspense>
      </div>
    )
  }

  // One side deleted the file: what did the other change?
  const kept = info.ours === null ? 'theirs' : info.theirs === null ? 'ours' : null
  const keptText = kept ? info[kept] : null
  if (kept && keptText !== null && info.base !== null && info.textMergeable === false && !keptText.slice(0, 8000).includes('\0') && !keptText.includes('\uFFFD')) {
    return (
      <div className="conflict-preview">
        <ChangeList base={info.base} text={keptText} title={`What ${labels[kept].toLowerCase()} changed`} />
      </div>
    )
  }

  // Anything else: how big each version is.
  const row = (name: string, blob: ConflictInfo['blobs']['ours'], isBase = false) => (
    <tr>
      <th scope="row">{name}</th>
      <td>{blob ? formatSize(blob.size) : 'deleted'}</td>
      <td className="mono muted">{blob ? blob.oid.slice(0, 10) : ''}</td>
      <td className="muted">{!isBase && blob && blobs.base && blob.oid === blobs.base.oid ? 'unchanged from the common ancestor' : ''}</td>
    </tr>
  )
  return (
    <div className="conflict-preview">
      <table className="conflict-sizes">
        <tbody>
          {row(labels.ours, blobs.ours)}
          {row(labels.theirs, blobs.theirs)}
          {blobs.base && row('Common ancestor', blobs.base, true)}
        </tbody>
      </table>
    </div>
  )
}
