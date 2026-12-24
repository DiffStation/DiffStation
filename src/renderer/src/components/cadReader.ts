// The readers of 3D models (cadWorker), two of them so the versions before and after are read at the
// same time. warmCadReader() starts them early (when a model is in a list of changed files), so the
// WebAssembly is ready by the time the model is opened. Models read are kept on disk (IndexedDB) by
// blob id, which names the file's content: a version seen before opens without being read again.
import type { CadFormat, CadPart, CadReply } from './cadFiles'
import CadWorker from './cadWorker?worker'

const POOL = 2
const workers: { worker: Worker; busy: number }[] = []
const waiting = new Map<number, (r: CadReply) => void>()
let seq = 0

function pool(): typeof workers {
  while (workers.length < POOL) {
    const worker = new CadWorker()
    worker.onmessage = (e: MessageEvent<CadReply | { id: 0; warm: true }>) => {
      const w = workers.find((x) => x.worker === worker)
      if ('warm' in e.data) return
      if (w) w.busy--
      waiting.get(e.data.id)?.(e.data)
      waiting.delete(e.data.id)
    }
    workers.push({ worker, busy: 0 })
  }
  return workers
}

/** Start the readers (and their WebAssembly), if they aren't yet. */
export function warmCadReader(): void {
  if (workers.length) return
  for (const w of pool()) w.worker.postMessage({ id: 0, warm: true })
}

/** Read a model with the least busy reader. */
export function readCad(format: CadFormat, bytes: ArrayBuffer): Promise<CadReply> {
  const w = pool().reduce((a, b) => (b.busy < a.busy ? b : a))
  w.busy++
  const id = ++seq
  return new Promise((resolve) => {
    waiting.set(id, resolve)
    w.worker.postMessage({ id, format, bytes }, [bytes])
  })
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
