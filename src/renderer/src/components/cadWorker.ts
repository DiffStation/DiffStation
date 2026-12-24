// Reads a STEP, IGES or BREP model off the main thread with occt-import-js (OpenCASCADE compiled to
// WebAssembly, LGPL-2.1) and turns it into triangle meshes for the 3D viewer (CadDiff), one per part
// occurrence, already placed in the assembly. Each part also gets what the viewer compares versions by:
// its box, a fingerprint of its exact shape where it is, and a rougher one that survives a turn, and
// the lines of its sharp edges (worked out here, so a big model doesn't hold up the window).
import { BufferAttribute, BufferGeometry, EdgesGeometry } from 'three'
import occtimportjs, { type OcctResult } from 'occt-import-js'
import wasmUrl from 'occt-import-js/dist/occt-import-js.wasm?url'
import { EDGE_LIMIT, type CadFormat, type CadPart, type CadReply, type CadRequest, type CadSplitReply } from './cadFiles'
import { splitStep } from './stepSplit'

let occt: ReturnType<typeof occtimportjs> | null = null

// An absolute tolerance (mm): a face is cut into the same triangles whatever else is in the model, so a
// part that didn't change gives the same mesh in both versions.
const PARAMS = { linearUnit: 'millimeter', linearDeflectionType: 'absolute_value', linearDeflection: 0.1, angularDeflection: 0.5 }

const start = () => (occt ??= occtimportjs({ locateFile: () => wasmUrl }))

self.onmessage = async (e: MessageEvent<CadRequest | { id: 0; warm: true }>) => {
  if ('warm' in e.data) {
    // Get the WebAssembly ready before the first model comes.
    void start().catch(() => {})
    return
  }
  if (e.data.kind === 'split') {
    const { id, bytes, count } = e.data
    let pieces: Uint8Array[] | null = null
    try {
      pieces = splitStep(new Uint8Array(bytes), count)
    } catch {
      // Read whole.
    }
    const buffers = pieces?.map((p) => p.buffer as ArrayBuffer) ?? null
    ;(self as unknown as Worker).postMessage({ id, pieces: buffers } satisfies CadSplitReply, buffers ?? [])
    return
  }
  const { id, format, bytes, piece } = e.data
  try {
    const o = await start()
    const r = o.ReadFile(format, new Uint8Array(bytes), PARAMS)
    if (!r?.success) return reply({ id, ok: false, message: `This ${label(format)} file couldn’t be read.` })
    const parts = toParts(r)
    if (!parts.length && !piece) return reply({ id, ok: false, message: 'There’s nothing in this file to draw.' })
    if (parts.reduce((n, p) => n + p.index.length / 3, 0) <= EDGE_LIMIT) for (const p of parts) p.edges = edgesOf(p)
    const transfer: Transferable[] = []
    for (const p of parts) transfer.push(p.position.buffer, p.index.buffer, ...(p.normal ? [p.normal.buffer] : []), ...(p.edges ? [p.edges.buffer] : []))
    reply({ id, ok: true, parts }, transfer)
  } catch (err) {
    reply({ id, ok: false, message: `This ${label(format)} file couldn’t be read (${(err as Error)?.message ?? String(err)}).` })
  }
}

function reply(message: CadReply, transfer: Transferable[] = []): void {
  ;(self as unknown as Worker).postMessage(message, transfer)
}

const label = (f: CadFormat) => ({ step: 'STEP', iges: 'IGES', brep: 'BREP' })[f]

function toParts(r: OcctResult): CadPart[] {
  // Where each mesh sits in the assembly: the names of the nodes above it.
  const paths = new Map<number, string[]>()
  const walk = (n: OcctResult['root'], above: string[]) => {
    const here = n.name ? [...above, n.name] : above
    for (const m of n.meshes ?? []) if (!paths.has(m)) paths.set(m, here)
    for (const c of n.children ?? []) walk(c, here)
  }
  walk(r.root, [])
  return r.meshes.flatMap((m, i) => {
    const position = new Float32Array(m.attributes.position.array)
    const index = new Uint32Array(m.index.array)
    if (!position.length || !index.length) return []
    const normal = m.attributes.normal ? new Float32Array(m.attributes.normal.array) : null
    const above = paths.get(i) ?? []
    // The part's own name, else the node it is under (a part in an assembly is named by its node).
    const name = m.name || above.at(-1) || ''
    const where = above.at(-1) === name ? above.slice(0, -1) : above
    return [{ name, path: [...where, name].filter(Boolean).join(' / '), color: m.color ?? null, position, normal, index, edges: null, ...measure(position, index) }]
  })
}

/** A part's box and its two fingerprints. */
function measure(p: Float32Array, index: Uint32Array): Pick<CadPart, 'min' | 'max' | 'exact' | 'shape'> {
  const min: [number, number, number] = [Infinity, Infinity, Infinity]
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < p.length; i += 3)
    for (let k = 0; k < 3; k++) {
      if (p[i + k] < min[k]) min[k] = p[i + k]
      if (p[i + k] > max[k]) max[k] = p[i + k]
    }
  // Exact: every corner, relative to the box (so a part that only moved keeps it), to a micrometre.
  let h = 0x811c9dc5
  for (let i = 0; i < p.length; i += 3)
    for (let k = 0; k < 3; k++) {
      h ^= Math.round((p[i + k] - min[k]) * 1000)
      h = Math.imul(h, 0x01000193)
    }
  // Rough: how many triangles and how much surface, which a turn doesn't change.
  let area = 0
  for (let t = 0; t < index.length; t += 3) {
    const a = index[t] * 3
    const b = index[t + 1] * 3
    const c = index[t + 2] * 3
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2]
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2]
    area += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2
  }
  return { min, max, exact: `${index.length}:${(h >>> 0).toString(36)}`, shape: `${index.length}:${area.toPrecision(5)}` }
}

/** The part's sharp edges (faces meeting at more than 30°), as line segments. */
function edgesOf(p: CadPart): Float32Array {
  const g = new BufferGeometry()
  g.setAttribute('position', new BufferAttribute(p.position, 3))
  g.setIndex(new BufferAttribute(p.index, 1))
  const e = new EdgesGeometry(g, 30)
  return e.getAttribute('position').array as Float32Array
}
