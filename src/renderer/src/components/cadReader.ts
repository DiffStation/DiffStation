// The readers of 3D models (cadWorker): a few workers sharing one queue, so the versions before and
// after, and the pieces of a big STEP assembly (stepSplit.ts), are read at the same time.
// warmCadReader() starts two early (when a model is in a list of changed files), so the WebAssembly
// is ready by the time the model is opened; workers left idle are let go (each holds the memory of
// the biggest model it read). Models read are kept on disk (IndexedDB) by blob id, which names the
// file's content: a version seen before opens without being read again.
import { EDGE_LIMIT, type CadFormat, type CadPart, type CadReply, type CadRequest, type CadSplitReply } from './cadFiles'
import CadWorker from './cadWorker?worker'

/** How a read is going: splitting the file, then pieces read (or null: read whole, no steps to count). */
export type CadProgress = { step: 'split' } | { step: 'pieces'; done: number; total: number } | null

const MB = 1024 * 1024
/** STEP files this big are split into pieces read at the same time. */
const SPLIT_FROM = 4 * MB
/** Workers let go after this long with nothing to read. */
const IDLE_MS = 60_000

type Request = CadRequest extends infer R ? (R extends { id: number } ? Omit<R, 'id'> : never) : never
type Job = { message: Request; transfer: Transferable[]; done: (r: CadReply | CadSplitReply) => void }

const workers: { worker: Worker; job: Job | null }[] = []
const queue: Job[] = []
const waiting = new Map<number, (r: CadReply | CadSplitReply) => void>()
let seq = 0
let idleTimer: ReturnType<typeof setTimeout> | undefined

/** As many workers as the computer has room for: half its cores, two at least and six at most, fewer with little memory. */
function maxWorkers(): number {
  const cores = navigator.hardwareConcurrency || 4
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory
  return Math.max(2, Math.min(6, Math.floor(cores / 2), memory ? Math.floor(memory) - 2 : 4))
}

function spawn(): (typeof workers)[number] {
  const w = { worker: new CadWorker(), job: null as Job | null }
  w.worker.onmessage = (e: MessageEvent<CadReply | CadSplitReply | { id: 0; warm: true }>) => {
    if ('warm' in e.data) return
    waiting.get(e.data.id)?.(e.data)
    waiting.delete(e.data.id)
  }
  // A reader that died (out of memory): its job fails, and the others carry on.
  w.worker.onerror = () => {
    const job = w.job
    w.worker.terminate()
    workers.splice(workers.indexOf(w), 1)
    if (job) job.done({ id: 0, ok: false, message: 'The reader stopped (the model may be too big for the memory there is).' })
    pump()
  }
  workers.push(w)
  return w
}

function pump(): void {
  clearTimeout(idleTimer)
  while (queue.length) {
    const w = workers.find((x) => !x.job) ?? (workers.length < maxWorkers() ? spawn() : null)
    if (!w) return
    const job = queue.shift()!
    const id = ++seq
    w.job = job
    waiting.set(id, (r) => {
      w.job = null
      job.done(r)
      pump()
    })
    w.worker.postMessage({ ...job.message, id }, job.transfer)
  }
  if (workers.every((w) => !w.job))
    idleTimer = setTimeout(() => {
      if (queue.length || workers.some((w) => w.job)) return
      for (const w of workers.splice(0)) w.worker.terminate()
    }, IDLE_MS)
}

function run<R extends CadReply | CadSplitReply>(message: Request, transfer: Transferable[]): Promise<R> {
  return new Promise((resolve) => {
    queue.push({ message, transfer, done: (r) => resolve(r as R) })
    pump()
  })
}

/** Start two readers (and their WebAssembly), if there are none. */
export function warmCadReader(): void {
  if (workers.length) return
  for (let i = 0; i < 2; i++) spawn().worker.postMessage({ id: 0, warm: true })
}

/** Read a model: a big STEP assembly in pieces at the same time, else whole. */
export async function readCad(format: CadFormat, bytes: ArrayBuffer, onProgress?: (p: CadProgress) => void): Promise<CadReply> {
  if (format === 'step' && bytes.byteLength >= SPLIT_FROM) {
    onProgress?.({ step: 'split' })
    const count = Math.min(8, Math.max(2, Math.round(bytes.byteLength / (2.5 * MB))))
    const copy = bytes.slice(0)
    const split = await run<CadSplitReply>({ kind: 'split', bytes: copy, count }, [copy])
    if (split.pieces) {
      const total = split.pieces.length
      let done = 0
      onProgress?.({ step: 'pieces', done, total })
      const replies = await Promise.all(
        split.pieces.map((p) =>
          run<CadReply>({ kind: 'read', format, bytes: p, piece: true }, [p]).then((r) => {
            onProgress?.({ step: 'pieces', done: ++done, total })
            return r
          })
        )
      )
      const parts = merge(replies)
      if (parts?.length) return { id: 0, ok: true, parts }
      // A piece couldn't be read: read the whole file.
    }
  }
  onProgress?.(null)
  return run<CadReply>({ kind: 'read', format, bytes }, [bytes])
}

/**
 * The pieces' parts as one model. What every piece has (the assembly's own shapes above the parts
 * split up) is kept once; edges are let go if the whole is too big for them.
 */
function merge(replies: CadReply[]): CadPart[] | null {
  const parts: CadPart[] = []
  const seen = new Set<string>()
  for (const r of replies) {
    if (!r.ok) return null
    const here: string[] = []
    for (const p of r.parts) {
      const key = `${p.path}|${p.exact}|${p.min.join(',')}|${p.max.join(',')}`
      if (seen.has(key)) continue
      here.push(key)
      parts.push(p)
    }
    for (const k of here) seen.add(k)
  }
  if (parts.reduce((n, p) => n + p.index.length / 3, 0) > EDGE_LIMIT) for (const p of parts) p.edges = null
  return parts
}

// ---------------------------------------------------------------- models kept on disk

const DB = 'diffstation-models'
// Bump when what the reader gives changes (its tolerance, the fingerprints), so old models are read again.
const VERSION = 'v1'
/** How many models are kept; the least recently opened go first. */
const KEEP = 60
/** The biggest model kept (its meshes, bytes). */
const MAX_KEPT = 64 * 1024 * 1024

let db: Promise<IDBDatabase | null> | null = null
function open(): Promise<IDBDatabase | null> {
  return (db ??= new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, 1)
      req.onupgradeneeded = () => req.result.createObjectStore('models').createIndex('used', 'used')
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  }))
}

interface Kept {
  parts: CadPart[]
  /** The file's size. */
  size: number
  used: number
}

/** A model read before, by its blob id; null if it isn't kept. */
export async function keptModel(oid: string): Promise<{ parts: CadPart[]; size: number } | null> {
  const d = await open()
  if (!d) return null
  return new Promise((resolve) => {
    try {
      const store = d.transaction('models', 'readwrite').objectStore('models')
      const req = store.get(`${VERSION}:${oid}`)
      req.onsuccess = () => {
        const v = req.result as Kept | undefined
        if (v) store.put({ ...v, used: Date.now() }, `${VERSION}:${oid}`)
        resolve(v ? { parts: v.parts, size: v.size } : null)
      }
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

/** Keep a model just read; the least recently opened are let go past KEEP. */
export async function keepModel(oid: string, parts: CadPart[], size: number): Promise<void> {
  // A very big model isn't kept: it would crowd out many others.
  const bytes = parts.reduce((n, p) => n + p.position.byteLength + p.index.byteLength + (p.normal?.byteLength ?? 0) + (p.edges?.byteLength ?? 0), 0)
  if (bytes > MAX_KEPT) return
  const d = await open()
  if (!d) return
  try {
    const store = d.transaction('models', 'readwrite').objectStore('models')
    store.put({ parts, size, used: Date.now() } satisfies Kept, `${VERSION}:${oid}`)
    const count = store.count()
    count.onsuccess = () => {
      let extra = count.result - KEEP
      if (extra <= 0) return
      store.index('used').openKeyCursor().onsuccess = function () {
        const c = this.result
        if (!c || extra-- <= 0) return
        store.delete(c.primaryKey)
        c.continue()
      }
    }
  } catch {
    // Not kept: it is read again next time.
  }
}
