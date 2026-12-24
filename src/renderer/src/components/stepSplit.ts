// Splits a big STEP assembly into a few smaller STEP files, so they can be read at the same time.
// OpenCASCADE gets slower with every part it places in an assembly (a board with a thousand placed
// parts takes a minute; the same parts in eight files take a few seconds each). Each piece keeps
// the assembly above the parts (the same names and placements) and some of its parts, with
// everything they refer to; read one by one and put together, the pieces give the same parts as
// the whole file. A model placed many times stays whole, with all its placements, in one piece.
//
// The file is read as text one character per byte (latin1), so bytes outside ASCII pass through.

interface Entity {
  /** The entity's type (its first keyword), or '(' for a complex entity. */
  type: string
  /** What follows `#id=`, without the closing `;`. */
  body: string
  /** The entities it refers to, in order. */
  refs: number[]
}

/** Pieces worth splitting into: below this many placed parts, the whole file is read as it is. */
const MIN_PLACEMENTS = 24

/** The file's text, one character per byte. */
export function latin1(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return s
}

function toBytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i)
  return out
}

function parse(text: string): { head: string; tail: string; ents: Map<number, Entity> } | null {
  const data = text.indexOf('DATA;')
  const end = text.lastIndexOf('ENDSEC;')
  if (data < 0 || end < data) return null
  const ents = new Map<number, Entity>()
  let start = data + 5
  let inString = false
  for (let k = start; k < end; k++) {
    const c = text.charCodeAt(k)
    if (c === 39) inString = !inString // ' (a doubled '' toggles twice)
    else if (c === 59 && !inString) {
      const raw = text.slice(start, k)
      start = k + 1
      const m = /^\s*#(\d+)\s*=\s*/.exec(raw)
      if (!m) continue
      const body = raw.slice(m[0].length).trim()
      const type = /^([A-Z0-9_]+)\s*\(/.exec(body)?.[1] ?? '('
      const refs: number[] = []
      const bare = body.includes("'") ? body.replace(/'(?:[^']|'')*'/g, '') : body
      for (const r of bare.matchAll(/#(\d+)/g)) refs.push(+r[1])
      ents.set(+m[1], { type, body, refs })
    }
  }
  return { head: text.slice(0, data + 5), tail: text.slice(end), ents }
}

/**
 * The file as `count` or fewer pieces, or null if it isn't an assembly worth splitting (then it is
 * read whole).
 */
export function splitStep(bytes: Uint8Array, count: number): Uint8Array[] | null {
  if (count < 2) return null
  const parsed = parse(latin1(bytes))
  if (!parsed) return null
  const { head, tail, ents } = parsed

  // Who refers to each entity.
  const back = new Map<number, number[]>()
  for (const [id, e] of ents)
    for (const r of e.refs) {
      const a = back.get(r)
      if (a) a.push(id)
      else back.set(r, [id])
    }

  // The assembly: placements (NEXT_ASSEMBLY_USAGE_OCCURRENCE: the assembly, then the part).
  const links: number[] = []
  for (const [id, e] of ents) if (e.type === 'NEXT_ASSEMBLY_USAGE_OCCURRENCE' && e.refs.length >= 2) links.push(id)
  if (links.length < MIN_PLACEMENTS) return null
  const kids = new Map<number, number[]>()
  const uses = new Map<number, number>()
  for (const l of links) {
    const [whole, part] = ents.get(l)!.refs
    const a = kids.get(whole)
    if (a) a.push(l)
    else kids.set(whole, [l])
    uses.set(part, (uses.get(part) ?? 0) + 1)
  }
  const roots = [...kids.keys()].filter((pd) => !uses.has(pd))
  if (roots.length !== 1) return null

  // The assemblies kept whole in every piece (the top one, and any placed once that holds most of
  // the parts), and the links between them.
  const path = new Set<number>(roots)
  const pathLinks = new Set<number>()
  const always: number[] = []
  for (const [id, e] of ents) if (e.type === 'APPLICATION_PROTOCOL_DEFINITION') always.push(id)

  /** Everything `seeds` needs: what they refer to, and what describes them (their shape, placement, colour). */
  const closure = (seeds: Iterable<number>, done: Set<number> = new Set()): Set<number> => {
    const got = new Set<number>()
    const work = [...seeds]
    while (work.length) {
      const id = work.pop()!
      if (got.has(id) || done.has(id)) continue
      const e = ents.get(id)
      if (!e) continue
      got.add(id)
      for (const r of e.refs) if (!got.has(r) && !done.has(r)) work.push(r)
      for (const b of back.get(id) ?? []) {
        if (got.has(b) || done.has(b)) continue
        const be = ents.get(b)!
        const r = be.refs
        const comes =
          be.type === 'PRODUCT_DEFINITION_SHAPE' || be.type === 'SHAPE_DEFINITION_REPRESENTATION' || be.type === 'SHAPE_REPRESENTATION_RELATIONSHIP'
            ? r[0] === id
            : be.type === 'CONTEXT_DEPENDENT_SHAPE_REPRESENTATION'
              ? r[1] === id
              : be.type === 'NEXT_ASSEMBLY_USAGE_OCCURRENCE'
                ? r[0] === id && !path.has(id)
                : be.type === 'STYLED_ITEM'
                  ? r.at(-1) === id
                  : be.type === 'OVER_RIDING_STYLED_ITEM'
                    ? r.at(-2) === id
                    : false
        if (comes) work.push(b)
      }
    }
    return got
  }
  const weigh = (ids: Set<number>) => {
    let n = 0
    for (const id of ids) n += ents.get(id)!.body.length
    return n
  }

  // Placements grouped by the part they place (a part placed many times is read once, in one piece).
  let placements = [...kids.get(roots[0])!]
  let base = closure([...always, ...path])
  const groupsOf = (list: number[]) => {
    const groups = new Map<number, { links: number[]; weight: number }>()
    for (const l of list) {
      const part = ents.get(l)!.refs[1]
      const g = groups.get(part)
      if (g) g.links.push(l)
      else groups.set(part, { links: [l], weight: 0 })
    }
    for (const g of groups.values()) g.weight = weigh(closure(g.links, base))
    return groups
  }
  let groups = groupsOf(placements)
  // Open up an assembly placed once that is too big for one piece (a board's parts under one node).
  for (let depth = 0; depth < 4; depth++) {
    const total = [...groups.values()].reduce((n, g) => n + g.weight, 0)
    const [part, g] = [...groups].reduce((a, b) => (b[1].weight > a[1].weight ? b : a))
    if (g.weight <= total / count || g.links.length !== 1 || (uses.get(part) ?? 0) !== 1 || !kids.has(part)) break
    path.add(part)
    pathLinks.add(g.links[0])
    placements = [...placements.filter((l) => l !== g.links[0]), ...kids.get(part)!]
    base = closure([...always, ...path, ...pathLinks])
    groups = groupsOf(placements)
  }
  if (placements.length < MIN_PLACEMENTS) return null

  // Into pieces of about the same size, the biggest groups first.
  const bins = Array.from({ length: count }, () => ({ weight: 0, links: [] as number[] }))
  for (const g of [...groups.values()].sort((a, b) => b.weight - a.weight)) {
    const bin = bins.reduce((a, b) => (b.weight < a.weight ? b : a))
    bin.weight += g.weight
    bin.links.push(...g.links)
  }

  const pieces: Uint8Array[] = []
  for (const bin of bins) {
    if (!bin.links.length) continue
    // The placements in the file's order, so the parts come out in it.
    bin.links.sort((a, b) => a - b)
    const got = closure([...always, ...path, ...pathLinks, ...bin.links])
    const lines: string[] = []
    for (const [id, e] of ents) {
      if (e.type === 'MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION') {
        // A list of the colours: keep those of what came.
        const items = e.refs.slice(0, -1).filter((r) => got.has(r))
        if (items.length && got.has(e.refs.at(-1)!)) lines.push(`#${id}=MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION('',(${items.map((r) => `#${r}`).join(',')}),#${e.refs.at(-1)});`)
        continue
      }
      if (got.has(id)) lines.push(`#${id}=${e.body};`)
    }
    pieces.push(toBytes(`${head}\n${lines.join('\n')}\n${tail}`))
  }
  return pieces.length > 1 ? pieces : null
}
