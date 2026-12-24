// KiCad 4 and 5 schematics (.sch, "EESchema Schematic File") as KiCad 6 schematics (.kicad_sch text),
// so KiCanvas (kicadDraw.ts) draws them. An old schematic names its symbols but doesn't hold their
// drawings: those come from the project's symbol libraries, usually its cache (<project>-cache.lib),
// read here from the same commit. A symbol found in none is drawn as a box with its reference.
//
// Old files count in mils (1/1000 inch); symbols in a library have y up, schematics y down, as in
// KiCad 6, so only the unit changes.

const mm = (mils: number) => +(mils * 0.0254).toFixed(4)
const q = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`

/** The words of a line, a quoted one as one word (without its quotes). */
function words(line: string): string[] {
  const out: string[] = []
  const re = /"((?:[^"\\]|\\.)*)"|(\S+)/g
  for (const m of line.matchAll(re)) out.push(m[1] !== undefined ? m[1].replace(/\\(.)/g, '$1') : m[2])
  return out
}

let uuidCount = 0
const uuid = () => `00000000-0000-4000-8000-${(++uuidCount).toString(16).padStart(12, '0')}`

function font(sizeMils: number, italic = false, bold = false): string {
  const s = mm(sizeMils)
  return `(font (size ${s} ${s})${italic ? ' italic' : ''}${bold ? ' bold' : ''})`
}

function justify(h: string, v: string): string {
  const parts = [h === 'L' ? 'left' : h === 'R' ? 'right' : '', v === 'B' ? 'bottom' : v === 'T' ? 'top' : ''].filter(Boolean)
  return parts.length ? ` (justify ${parts.join(' ')})` : ''
}

// ---------------------------------------------------------------- symbol libraries (.lib)

interface LibSymbol {
  name: string
  aliases: string[]
  /** The pins' numbers by unit and body style ("unit:style"), 0 meaning every one. */
  pins: { number: string; unit: number; style: number }[]
  /** The S-expression of the symbol, but for its name. */
  body: (name: string) => string
}

const PIN_TYPES: Record<string, string> = {
  I: 'input', O: 'output', B: 'bidirectional', T: 'tri_state', P: 'passive', U: 'unspecified',
  W: 'power_in', w: 'power_out', C: 'open_collector', E: 'open_emitter', N: 'no_connect'
}
const PIN_SHAPES: Record<string, string> = {
  '': 'line', I: 'inverted', C: 'clock', IC: 'inverted_clock', CI: 'inverted_clock', L: 'input_low',
  CL: 'clock_low', LC: 'clock_low', V: 'output_low', F: 'edge_clock_high', X: 'non_logic'
}
const PIN_ANGLES: Record<string, number> = { R: 0, U: 90, L: 180, D: 270 }
const FIELD_NAMES = ['Reference', 'Value', 'Footprint', 'Datasheet']

const fill = (f: string | undefined) => `(fill (type ${f === 'F' ? 'outline' : f === 'f' ? 'background' : 'none'}))`
const stroke = (w: number) => `(stroke (width ${mm(w)}) (type default))`

/** The symbols of an old library file (EESchema-LIBRARY), by name. */
export function parseLibrary(text: string): Map<string, LibSymbol> {
  const out = new Map<string, LibSymbol>()
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith('DEF ')) continue
    const d = words(lines[i])
    const name = d[1].replace(/^~/, '')
    const textOffset = Number(d[4]) || 0
    const showNumbers = d[5] !== 'N'
    const showNames = d[6] !== 'N'
    const power = d[9] === 'P'
    const fields: string[] = []
    const aliases: string[] = []
    const children = new Map<string, string[]>()
    const pins: LibSymbol['pins'] = []
    const child = (unit: number, style: number) => {
      const k = `${unit}_${style}`
      let c = children.get(k)
      if (!c) children.set(k, (c = []))
      return c
    }
    let drawing = false
    for (i++; i < lines.length && !lines[i].startsWith('ENDDEF'); i++) {
      const line = lines[i].trim()
      if (!line || line.startsWith('#')) continue
      if (line === 'DRAW') {
        drawing = true
        continue
      }
      if (line === 'ENDDRAW') {
        drawing = false
        continue
      }
      const w = words(line)
      if (!drawing) {
        if (/^F\d+$/.test(w[0])) {
          // F0 "U" x y size H|V V|I hjust vjust+italic+bold ["name"]
          const n = Number(w[0].slice(1))
          // (w: F0 text x y size orient visible hjust vjust)
          const fieldName = n < 4 ? FIELD_NAMES[n] : (w[9] ?? `Field${n}`)
          const vj = w[8] ?? 'CNN'
          fields.push(
            `(property ${q(fieldName)} ${q(n === 1 ? name : w[1])} (id ${n}) (at ${mm(+w[2])} ${mm(+w[3])} ${w[5] === 'V' ? 90 : 0}) (effects ${font(+w[4], vj[1] === 'I', vj[2] === 'B')}${justify(w[7], vj[0])}${w[6] === 'I' ? ' hide' : ''}))`
          )
        } else if (w[0] === 'ALIAS') aliases.push(...w.slice(1))
        continue
      }
      switch (w[0]) {
        case 'P': {
          // P count unit style width x y ... fill
          const count = +w[1]
          const pts: string[] = []
          for (let k = 0; k < count; k++) pts.push(`(xy ${mm(+w[5 + k * 2])} ${mm(+w[6 + k * 2])})`)
          child(+w[2], +w[3]).push(`(polyline (pts ${pts.join(' ')}) ${stroke(+w[4])} ${fill(w[5 + count * 2])})`)
          break
        }
        case 'S':
          // S x1 y1 x2 y2 unit style width fill
          child(+w[5], +w[6]).push(`(rectangle (start ${mm(+w[1])} ${mm(+w[2])}) (end ${mm(+w[3])} ${mm(+w[4])}) ${stroke(+w[7])} ${fill(w[8])})`)
          break
        case 'C':
          // C x y r unit style width fill
          child(+w[4], +w[5]).push(`(circle (center ${mm(+w[1])} ${mm(+w[2])}) (radius ${mm(+w[3])}) ${stroke(+w[6])} ${fill(w[7])})`)
          break
        case 'A': {
          // A x y r start end unit style width fill xs ys xe ye (angles in tenths of a degree)
          const [cx, cy, r] = [+w[1], +w[2], +w[3]]
          const a1 = +w[4] / 10
          const a2 = +w[5] / 10
          let span = a2 - a1
          while (span > 180) span -= 360
          while (span <= -180) span += 360
          const mid = ((a1 + span / 2) * Math.PI) / 180
          const start = w[10] !== undefined ? [+w[10], +w[11]] : [cx + r * Math.cos((a1 * Math.PI) / 180), cy + r * Math.sin((a1 * Math.PI) / 180)]
          const end = w[12] !== undefined ? [+w[12], +w[13]] : [cx + r * Math.cos((a2 * Math.PI) / 180), cy + r * Math.sin((a2 * Math.PI) / 180)]
          child(+w[6], +w[7]).push(
            `(arc (start ${mm(start[0])} ${mm(start[1])}) (mid ${mm(cx + r * Math.cos(mid))} ${mm(cy + r * Math.sin(mid))}) (end ${mm(end[0])} ${mm(end[1])}) ${stroke(+w[8])} ${fill(w[9])})`
          )
          break
        }
        case 'T': {
          // T angle x y size hidden unit style text [italic bold hjust vjust]
          const text = (w[8] ?? '').replace(/~/g, ' ')
          child(+w[6], +w[7]).push(
            `(text ${q(text)} (at ${mm(+w[2])} ${mm(+w[3])} ${+w[1] / 10}) (effects ${font(+w[4], w[9] === 'Italic', w[10] === '1')}${justify(w[11] ?? 'C', w[12] ?? 'C')}${w[5] === '1' ? ' hide' : ''}))`
          )
          break
        }
        case 'X': {
          // X name number x y length dir numSize nameSize unit style type [shape]
          const unit = +w[9]
          const style = +w[10]
          let shape = w[12] ?? ''
          const hidden = shape.startsWith('N')
          if (hidden) shape = shape.slice(1)
          const pinName = w[1] === '~' ? '' : w[1]
          pins.push({ number: w[2], unit, style })
          child(unit, style).push(
            `(pin ${PIN_TYPES[w[11]] ?? 'unspecified'} ${PIN_SHAPES[shape] ?? 'line'} (at ${mm(+w[3])} ${mm(+w[4])} ${PIN_ANGLES[w[6]] ?? 0}) (length ${mm(+w[5])})${hidden ? ' hide' : ''} (name ${q(pinName)} (effects ${font(+w[8])})) (number ${q(w[2])} (effects ${font(+w[7])})))`
          )
          break
        }
      }
    }
    const head = `${power ? ' (power)' : ''}${showNumbers ? '' : ' (pin_numbers hide)'} (pin_names (offset ${mm(textOffset)})${showNames ? '' : ' hide'}) (in_bom yes) (on_board yes)`
    const sym: LibSymbol = {
      name,
      aliases,
      pins,
      body: (as) => {
        const base = as.includes(':') ? as.slice(as.indexOf(':') + 1) : as
        const kids = [...children].map(([k, items]) => `(symbol ${q(`${base}_${k}`)} ${items.join(' ')})`)
        return `(symbol ${q(as)}${head} ${fields.join(' ')} ${kids.join(' ')})`
      }
    }
    out.set(name, sym)
    for (const a of aliases) if (!out.has(a)) out.set(a, sym)
  }
  return out
}

/** A stand-in for a symbol no library has: a box. */
function missingSymbol(as: string): string {
  const base = as.includes(':') ? as.slice(as.indexOf(':') + 1) : as
  return `(symbol ${q(as)} (in_bom yes) (on_board yes) (property "Reference" "?" (id 0) (at 0 3.81 0) (effects ${font(50)})) (property "Value" ${q(base)} (id 1) (at 0 -3.81 0) (effects ${font(50)})) (symbol ${q(`${base}_0_1`)} (rectangle (start -2.54 -2.54) (end 2.54 2.54) ${stroke(10)} ${fill('N')}) (polyline (pts (xy -2.54 -2.54) (xy 2.54 2.54)) ${stroke(0)} ${fill('N')})))`
}

/** The names of the libraries an old schematic lists (KiCad 4 lists them all, KiCad 5 its cache). */
export function listedLibraries(text: string): string[] {
  return [...text.matchAll(/^LIBS:(.+)$/gm)].map((m) => m[1].trim())
}

// ---------------------------------------------------------------- schematics (.sch)

/**
 * Placed symbols' orientations as angle and mirror. Old files keep KiCad's matrix as x1 y1 x2 y2
 * (x' = x1·x + y1·y, y' = x2·x + y2·y), which KiCanvas builds from the angle and mirror.
 */
const ORIENTATIONS: { m: number[]; angle: number; mirror: '' | 'x' | 'y' }[] = (() => {
  const base: [number, number[]][] = [
    [0, [1, 0, 0, -1]],
    [90, [0, -1, -1, 0]],
    [180, [-1, 0, 0, 1]],
    [270, [0, 1, 1, 0]]
  ]
  const out: { m: number[]; angle: number; mirror: '' | 'x' | 'y' }[] = []
  for (const [angle, [a, b, c, d]] of base) {
    out.push({ m: [a, b, c, d], angle, mirror: '' })
    out.push({ m: [-a, -b, c, d], angle, mirror: 'y' })
    out.push({ m: [a, b, -c, -d], angle, mirror: 'x' })
  }
  return out
})()

const LABEL_SHAPES: Record<string, string> = { Input: 'input', Output: 'output', BiDi: 'bidirectional', '3State': 'tri_state', UnSpc: 'passive' }
const SHEET_PIN_SHAPES: Record<string, string> = { I: 'input', O: 'output', B: 'bidirectional', T: 'tri_state', U: 'passive' }

/** An old schematic's text as a KiCad 6 schematic's, its symbols from `libraries` (searched in order). */
export function legacyToKicadSch(text: string, libraries: Map<string, LibSymbol>[]): string {
  uuidCount = 0
  const lines = text.split(/\r?\n/)
  const items: string[] = []
  const used = new Map<string, string>() // lib_id → its lib_symbols entry
  let paper = '(paper "A4")'
  const title: string[] = []

  const find = (id: string): LibSymbol | null => {
    const tries = [id, id.replace(':', '_'), id.slice(id.indexOf(':') + 1)]
    for (const lib of libraries) for (const t of tries) if (lib.has(t)) return lib.get(t)!
    return null
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const w = words(line)
    if (line.startsWith('$Descr')) {
      // $Descr A4 11693 8268 [portrait]
      const size = w[1]
      paper = size === 'User' || !/^(A[0-5]|[A-E]|USLetter|USLegal|USLedger)$/.test(size) ? `(paper "User" ${mm(+w[2])} ${mm(+w[3])})` : `(paper ${q(size)}${w[4] === 'portrait' ? ' portrait' : ''})`
      for (i++; i < lines.length && !lines[i].startsWith('$EndDescr'); i++) {
        const d = words(lines[i])
        const v = d[1] ?? ''
        if (d[0] === 'Title') title.push(`(title ${q(v)})`)
        else if (d[0] === 'Date') title.push(`(date ${q(v)})`)
        else if (d[0] === 'Rev') title.push(`(rev ${q(v)})`)
        else if (d[0] === 'Comp') title.push(`(company ${q(v)})`)
        else if (/^Comment\d$/.test(d[0])) title.push(`(comment ${d[0].slice(7)} ${q(v)})`)
      }
      continue
    }
    if (line.startsWith('Wire ') || line.startsWith('Entry ')) {
      const [x1, y1, x2, y2] = words(lines[++i] ?? '').map(Number)
      const kind = `${w[0]} ${w[1]}`
      if (kind === 'Entry Wire' || kind === 'Entry Bus')
        items.push(`(bus_entry (at ${mm(x1)} ${mm(y1)}) (size ${mm(x2 - x1)} ${mm(y2 - y1)}) (stroke (width 0) (type default)) (uuid ${uuid()}))`)
      else if (w[1] === 'Notes') items.push(`(polyline (pts (xy ${mm(x1)} ${mm(y1)}) (xy ${mm(x2)} ${mm(y2)})) (stroke (width 0) (type dash)) (uuid ${uuid()}))`)
      else items.push(`(${w[1] === 'Bus' ? 'bus' : 'wire'} (pts (xy ${mm(x1)} ${mm(y1)}) (xy ${mm(x2)} ${mm(y2)})) (stroke (width 0) (type default)) (uuid ${uuid()}))`)
      continue
    }
    if (line.startsWith('Connection ')) {
      items.push(`(junction (at ${mm(+w[2])} ${mm(+w[3])}) (diameter 0) (color 0 0 0 0) (uuid ${uuid()}))`)
      continue
    }
    if (line.startsWith('NoConn ')) {
      items.push(`(no_connect (at ${mm(+w[2])} ${mm(+w[3])}) (uuid ${uuid()}))`)
      continue
    }
    if (line.startsWith('Text ')) {
      // Text Kind x y orient size [shape] ~ thickness, then the text
      const kind = w[1]
      const [x, y, orient, size] = [+w[2], +w[3], +w[4] & 3, +w[5]]
      const body = (lines[++i] ?? '').replace(/\\n/g, '\n')
      const italic = (kind === 'GLabel' || kind === 'HLabel' ? w[7] : w[6]) === 'Italic'
      if (kind === 'GLabel' || kind === 'HLabel') {
        // Their orientation counts the other way from plain text's.
        const angle = [180, 270, 0, 90][orient]
        items.push(
          `(${kind === 'GLabel' ? 'global_label' : 'hierarchical_label'} ${q(body)} (shape ${LABEL_SHAPES[w[6]] ?? 'passive'}) (at ${mm(x)} ${mm(y)} ${angle}) (effects ${font(size, italic)}${justify(angle === 0 || angle === 90 ? 'L' : 'R', '')}) (uuid ${uuid()}))`
        )
      } else {
        const angle = [0, 90, 180, 270][orient]
        const just = justify(orient < 2 ? 'L' : 'R', 'B')
        if (kind === 'Label') items.push(`(label ${q(body)} (at ${mm(x)} ${mm(y)} ${angle}) (effects ${font(size, italic)}${just}) (uuid ${uuid()}))`)
        else items.push(`(text ${q(body)} (at ${mm(x)} ${mm(y)} ${angle % 180}) (effects ${font(size, italic)}${just}) (uuid ${uuid()}))`)
      }
      continue
    }
    if (line.startsWith('$Comp')) {
      let libId = ''
      let unit = 1
      let style = 1
      let at = [0, 0]
      let arRef = ''
      const fields: { n: number; name: string; value: string; x: number; y: number; rest: string }[] = []
      let matrix = [1, 0, 0, -1]
      for (i++; i < lines.length && !lines[i].startsWith('$EndComp'); i++) {
        const c = words(lines[i])
        if (c[0] === 'L') libId = c[1]
        else if (c[0] === 'U') {
          unit = +c[1] || 1
          style = +c[2] || 1
        } else if (c[0] === 'P') at = [+c[1], +c[2]]
        else if (c[0] === 'AR') {
          const m = /Ref="([^"]*)"/.exec(lines[i])
          if (m && !arRef) arRef = m[1]
        } else if (c[0] === 'F') {
          // F n "text" H|V x y size flags hjust vjust+italic+bold ["name"]
          const n = +c[1]
          const name = n < 4 ? FIELD_NAMES[n] : (c[10] ?? `Field${n}`)
          let value = c[2]
          if (n === 0 && /\?$/.test(value) && arRef) value = arRef
          const vj = c[9] ?? 'CNN'
          const hidden = (parseInt(c[7] ?? '0', 16) & 1) === 1
          fields.push({ n, name, value, x: +c[4], y: +c[5], rest: `${c[3] === 'V' ? 90 : 0}) (effects ${font(+c[6], vj[1] === 'I', vj[2] === 'B')}${justify(c[8], vj[0])}${hidden ? ' hide' : ''})` })
        } else if (/^-?\d+$/.test(c[0]) && c.length === 4) matrix = c.map(Number)
      }
      if (!libId) continue
      const sym = find(libId)
      if (!used.has(libId)) used.set(libId, sym ? sym.body(libId) : missingSymbol(libId))
      const o = ORIENTATIONS.find((x) => x.m.every((v, k) => v === matrix[k])) ?? ORIENTATIONS[0]
      // A field's place is kept as if the symbol weren't turned: turn it (KiCad 6 keeps where it is drawn).
      const [x1, y1, x2, y2] = matrix
      const props = fields.map((f) => {
        const dx = f.x - at[0]
        const dy = f.y - at[1]
        return `(property ${q(f.name)} ${q(f.value)} (id ${f.n}) (at ${mm(at[0] + x1 * dx + y1 * dy)} ${mm(at[1] + x2 * dx + y2 * dy)} ${f.rest})`
      })
      const pins = sym ? [...new Set(sym.pins.filter((p) => (p.unit === 0 || p.unit === unit) && (p.style === 0 || p.style === style)).map((p) => p.number))] : []
      items.push(
        `(symbol (lib_id ${q(libId)}) (at ${mm(at[0])} ${mm(at[1])} ${o.angle})${o.mirror ? ` (mirror ${o.mirror})` : ''} (unit ${unit})${style > 1 ? ` (convert ${style})` : ''} (in_bom yes) (on_board yes) (uuid ${uuid()}) ${props.join(' ')} ${pins.map((p) => `(pin ${q(p)} (uuid ${uuid()}))`).join(' ')})`
      )
      continue
    }
    if (line.startsWith('$Sheet')) {
      let at = [0, 0]
      let size = [0, 0]
      const props: string[] = []
      const pins: string[] = []
      for (i++; i < lines.length && !lines[i].startsWith('$EndSheet'); i++) {
        const s = words(lines[i])
        if (s[0] === 'S') {
          at = [+s[1], +s[2]]
          size = [+s[3], +s[4]]
        } else if (s[0] === 'F0') props.push(`(property "Sheet name" ${q(s[1])} (id 0) (at ${mm(at[0])} ${mm(at[1] - 20)} 0) (effects ${font(+s[2] || 60)} (justify left bottom)))`)
        else if (s[0] === 'F1') props.push(`(property "Sheet file" ${q(s[1])} (id 1) (at ${mm(at[0])} ${mm(at[1] + size[1] + 20)} 0) (effects ${font(+s[2] || 60)} (justify left top)))`)
        else if (/^F\d+$/.test(s[0])) {
          // Fn "name" shape side x y size
          const side = s[3]
          const angle = side === 'L' ? 180 : side === 'R' ? 0 : side === 'T' ? 90 : 270
          pins.push(
            `(pin ${q(s[1])} ${SHEET_PIN_SHAPES[s[2]] ?? 'passive'} (at ${mm(+s[4])} ${mm(+s[5])} ${angle}) (effects ${font(+s[6] || 60)}${justify(side === 'L' || side === 'B' ? 'L' : 'R', '')}) (uuid ${uuid()}))`
          )
        }
      }
      items.push(
        `(sheet (at ${mm(at[0])} ${mm(at[1])}) (size ${mm(size[0])} ${mm(size[1])}) (stroke (width 0) (type solid)) (fill (color 0 0 0 0)) (uuid ${uuid()}) ${props.join(' ')} ${pins.join(' ')})`
      )
      continue
    }
    if (line.startsWith('$Bitmap')) {
      while (i < lines.length && !lines[i].startsWith('$EndBitmap')) i++
      continue
    }
  }

  return [
    '(kicad_sch (version 20211123) (generator eeschema)',
    `(uuid ${uuid()})`,
    paper,
    title.length ? `(title_block ${title.join(' ')})` : '',
    `(lib_symbols ${[...used.values()].join('\n')})`,
    ...items,
    '(sheet_instances (path "/" (page "1")))',
    ')'
  ].join('\n')
}
