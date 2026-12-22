// Reads draw.io (diagrams.net) files for the diagram diff (DrawioDiff): their pages, each a graph
// model as XML, made safe to draw, and what changed between two versions of a page, shape by
// shape. No maxGraph import here.
//
// A .drawio file is <mxfile> with one <diagram> per page. A page holds an <mxGraphModel>, or
// (older files, or with compression on) that model deflated, base64-encoded and URI-encoded.
// The file comes from a repository, so nothing in it may run or load anything: HTML labels keep
// only plain formatting, and pictures only when they are inside the file (data: URLs).

export interface DrawioPage {
  id: string
  name: string
  /** The page's <mxGraphModel>, cleaned; null if it couldn't be read. */
  model: Element | null
  problem: string | null
}

export interface DrawioCell {
  id: string
  kind: 'shape' | 'connector' | 'other'
  label: string
  style: string
  geometry: string
  ends: string
  parent: string
}

export type CellChangeKind = 'added' | 'removed' | 'changed'

export interface CellChange {
  id: string
  kind: CellChangeKind
  cellKind: DrawioCell['kind']
  label: string
  details: string[]
}

const TEXT_DECODER = new TextDecoder()

async function inflate(base64: string): Promise<string> {
  const bytes = Uint8Array.from(atob(base64.replace(/\s+/g, '')), (c) => c.charCodeAt(0))
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  const text = TEXT_DECODER.decode(await new Response(stream).arrayBuffer())
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

/** The pages of a draw.io file. Throws if it isn't one. */
export async function readDrawio(text: string): Promise<DrawioPage[]> {
  const doc = new DOMParser().parseFromString(text, 'application/xml')
  const root = doc.documentElement
  if (doc.querySelector('parsererror') || !root) throw new Error('This isn’t a draw.io file: it isn’t XML.')
  if (root.nodeName === 'mxGraphModel') return [{ id: 'page', name: 'Page 1', model: clean(root), problem: null }]
  if (root.nodeName !== 'mxfile') throw new Error('This isn’t a draw.io file: it has no <mxfile>.')
  const pages: DrawioPage[] = []
  let n = 0
  for (const diagram of Array.from(root.children).filter((e) => e.nodeName === 'diagram')) {
    n++
    const id = diagram.getAttribute('id') || `page-${n}`
    const name = diagram.getAttribute('name') || `Page ${n}`
    try {
      let model = Array.from(diagram.children).find((e) => e.nodeName === 'mxGraphModel') ?? null
      if (!model) {
        const packed = diagram.textContent?.trim() ?? ''
        if (packed) {
          const xml = await inflate(packed)
          const inner = new DOMParser().parseFromString(xml, 'application/xml')
          if (inner.querySelector('parsererror') || inner.documentElement.nodeName !== 'mxGraphModel') throw new Error('its compressed contents aren’t a diagram')
          model = inner.documentElement
        }
      }
      pages.push(model ? { id, name, model: clean(model), problem: null } : { id, name, model: null, problem: 'The page is empty.' })
    } catch (e) {
      pages.push({ id, name, model: null, problem: `This page can’t be read: ${(e as Error).message}` })
    }
  }
  if (pages.length === 0) throw new Error('This draw.io file has no pages.')
  return pages
}

// ---------------------------------------------------------------- making it safe

const ALLOWED_TAGS = new Set(['b', 'strong', 'i', 'em', 'u', 's', 'strike', 'sub', 'sup', 'br', 'div', 'span', 'p', 'font', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'code', 'hr', 'table', 'tbody', 'thead', 'tr', 'td', 'th', 'blockquote', 'small', 'big'])
const SAFE_CSS = /^(color|background-color|font-weight|font-style|font-size|font-family|text-decoration|text-align|vertical-align|line-height|margin(-\w+)?|padding(-\w+)?|border(-\w+)*|width|height|display|white-space|text-transform|letter-spacing)$/i

function cleanCss(style: string): string {
  return style
    .split(';')
    .map((d) => d.trim())
    .filter((d) => {
      const at = d.indexOf(':')
      if (at < 1) return false
      const value = d.slice(at + 1)
      return SAFE_CSS.test(d.slice(0, at).trim()) && !/url\s*\(|expression|javascript:|@import|\\/i.test(value)
    })
    .join(';')
}

/** An HTML label with only plain formatting: no scripts, handlers, links, pictures or frames. */
export function cleanHtml(html: string): string {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html')
  const out = document.implementation.createHTMLDocument('')
  const copy = (from: Node, to: Node) => {
    for (const child of Array.from(from.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) to.appendChild(out.createTextNode(child.textContent ?? ''))
      else if (child.nodeType === Node.ELEMENT_NODE) {
        const el = child as Element
        const tag = el.tagName.toLowerCase()
        if (!ALLOWED_TAGS.has(tag)) {
          // Unknown or unsafe: keep what it says, not the element (script and style say nothing).
          if (tag !== 'script' && tag !== 'style' && tag !== 'iframe' && tag !== 'object' && tag !== 'embed') copy(el, to)
          continue
        }
        const made = out.createElement(tag)
        const style = el.getAttribute('style')
        if (style) {
          const css = cleanCss(style)
          if (css) made.setAttribute('style', css)
        }
        if (tag === 'font') {
          for (const a of ['color', 'face', 'size']) {
            const v = el.getAttribute(a)
            if (v && /^[\w\s#,.'"-]{1,80}$/.test(v)) made.setAttribute(a, v)
          }
        }
        to.appendChild(made)
        copy(el, made)
      }
    }
  }
  copy(doc.body, out.body)
  return out.body.innerHTML
}

/** A label's words, for the list of changes. */
export function plainLabel(value: string, html: boolean): string {
  const text = html ? (new DOMParser().parseFromString(`<body>${value.replace(/<br\s*\/?>/gi, ' ')}</body>`, 'text/html').body.textContent ?? '') : value
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > 60 ? `${one.slice(0, 59)}…` : one
}

const styleOf = (style: string) => {
  const map = new Map<string, string>()
  for (const part of style.split(';')) {
    const at = part.indexOf('=')
    if (at > 0) map.set(part.slice(0, at), part.slice(at + 1))
    else if (part) map.set(part, '')
  }
  return map
}

/** draw.io shapes maxGraph draws under another name (shapes it doesn't know are drawn as rectangles). */
const SHAPE_NAMES: Record<string, string> = { cylinder3: 'cylinder', process: 'rectangle', 'mxgraph.flowchart.decision': 'rhombus', 'mxgraph.flowchart.start_1': 'ellipse', 'mxgraph.flowchart.terminator': 'rectangle' }

/** A style without what could load or run something. */
function cleanStyle(style: string): string {
  return style
    .split(';')
    .map((part) => (part.startsWith('shape=') && SHAPE_NAMES[part.slice(6)] ? `shape=${SHAPE_NAMES[part.slice(6)]}` : part))
    .filter((part) => {
      const at = part.indexOf('=')
      const key = at > 0 ? part.slice(0, at) : part
      const value = at > 0 ? part.slice(at + 1) : ''
      if (key === 'image' || key === 'imageBackground') return /^data:image\/(png|jpe?g|gif|webp|bmp|svg\+xml)[;,]/i.test(value)
      // Web fonts, links and scripts the editor can attach.
      return !['fontSource', 'link', 'linkTarget', 'clickable', 'editableCssRules'].includes(key) && !/javascript:|url\(/i.test(value)
    })
    .join(';')
}

/**
 * The model, safe to draw: shapes with properties (<UserObject>, <object>) become plain cells
 * with their label; HTML labels keep only formatting; styles lose what could load something.
 */
function clean(model: Element): Element {
  const doc = document.implementation.createDocument(null, null, null)
  const copy = doc.importNode(model, true) as Element
  const root = copy.getElementsByTagName('root')[0]
  if (root) {
    for (const wrapper of Array.from(root.children).filter((e) => e.nodeName === 'UserObject' || e.nodeName === 'object')) {
      const cell = Array.from(wrapper.children).find((e) => e.nodeName === 'mxCell')
      if (!cell) {
        wrapper.remove()
        continue
      }
      cell.setAttribute('id', wrapper.getAttribute('id') ?? cell.getAttribute('id') ?? '')
      const label = wrapper.getAttribute('label')
      if (label !== null) cell.setAttribute('value', label)
      // Placeholders (%name%) would show the property's value; show the template instead.
      root.replaceChild(cell, wrapper)
    }
  }
  for (const cell of Array.from(copy.getElementsByTagName('mxCell'))) {
    const style = cleanStyle(cell.getAttribute('style') ?? '')
    cell.setAttribute('style', style)
    const value = cell.getAttribute('value')
    if (value && styleOf(style).get('html') === '1') cell.setAttribute('value', cleanHtml(value))
  }
  return copy
}

/**
 * The page as the only thing in a document of its own, to import: maxGraph finds cells by id in
 * the whole document, so a page must not share it (another page has the same ids) or be detached.
 */
export function modelDocument(model: Element): Element {
  const doc = document.implementation.createDocument(null, null, null)
  doc.appendChild(doc.importNode(model, true))
  return doc.documentElement
}

// ---------------------------------------------------------------- comparing

function cellsOf(model: Element | null): Map<string, DrawioCell> {
  const cells = new Map<string, DrawioCell>()
  if (!model) return cells
  for (const c of Array.from(model.getElementsByTagName('mxCell'))) {
    const id = c.getAttribute('id')
    if (!id) continue
    const geo = Array.from(c.children).find((e) => e.nodeName === 'mxGeometry')
    const geometry = geo ? new XMLSerializer().serializeToString(geo).replace(/\s+/g, ' ') : ''
    const style = c.getAttribute('style') ?? ''
    cells.set(id, {
      id,
      kind: c.getAttribute('vertex') === '1' ? 'shape' : c.getAttribute('edge') === '1' ? 'connector' : 'other',
      label: plainLabel(c.getAttribute('value') ?? '', styleOf(style).get('html') === '1'),
      style,
      geometry,
      ends: `${c.getAttribute('source') ?? ''}→${c.getAttribute('target') ?? ''}`,
      parent: c.getAttribute('parent') ?? ''
    })
  }
  return cells
}

const STYLE_NAMES: Record<string, string> = {
  fillColor: 'fill',
  strokeColor: 'line color',
  fontColor: 'text color',
  strokeWidth: 'line width',
  dashed: 'dashes',
  rounded: 'rounded corners',
  fontSize: 'text size',
  fontStyle: 'text style',
  shape: 'shape',
  endArrow: 'arrow',
  startArrow: 'arrow',
  opacity: 'opacity'
}

/** What changed on one page, shape by shape (cells are matched by their id, which draw.io keeps). */
export function comparePages(before: DrawioPage | null, after: DrawioPage | null): CellChange[] {
  const a = cellsOf(before?.model ?? null)
  const b = cellsOf(after?.model ?? null)
  const out: CellChange[] = []
  const shown = (c: DrawioCell) => c.kind !== 'other'
  for (const [id, c] of b) {
    if (!shown(c)) continue
    const old = a.get(id)
    if (!old) {
      out.push({ id, kind: 'added', cellKind: c.kind, label: c.label, details: [] })
      continue
    }
    const details: string[] = []
    if (old.label !== c.label) details.push(old.label && c.label ? `text “${old.label}” → “${c.label}”` : 'text changed')
    if (old.geometry !== c.geometry) details.push(c.kind === 'connector' ? 'route changed' : 'moved or resized')
    if (old.ends !== c.ends) details.push('connects other shapes')
    if (old.parent !== c.parent) details.push('moved to another group or layer')
    if (old.style !== c.style) {
      const sa = styleOf(old.style)
      const sb = styleOf(c.style)
      const keys = new Set([...sa.keys(), ...sb.keys()].filter((k) => sa.get(k) !== sb.get(k)))
      const named = [...new Set([...keys].map((k) => STYLE_NAMES[k]).filter(Boolean))]
      details.push(named.length ? `${named.join(', ')} changed` : 'style changed')
    }
    if (details.length) out.push({ id, kind: 'changed', cellKind: c.kind, label: c.label, details })
  }
  for (const [id, c] of a) if (shown(c) && !b.has(id)) out.push({ id, kind: 'removed', cellKind: c.kind, label: c.label, details: [] })
  return out
}
