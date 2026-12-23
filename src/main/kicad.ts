// KiCad schematics and boards in a diff: each version is exported to SVG by the user's own KiCad
// (kicad-cli), so it looks exactly as KiCad draws it. Boards come out one SVG per layer, all in the
// page's coordinates, so the viewer can stack and switch layers without exporting again.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, join } from 'node:path'
import type { KicadInfo, KicadLayer, KicadRender } from '../shared/api'
import { dataPath } from './dataDir'
import { fileVersion } from './git/images'
import { assertFilePath } from './git/files'

interface Kicad {
  file: string
  /** Arguments before kicad-cli's own (a Flatpak KiCad runs through `flatpak run`). */
  prefix: string[]
  version: string
  where: string
}

/** Oldest KiCad whose kicad-cli exports schematics and boards to SVG. */
const MIN_MAJOR = 7

let override: string | null = null
/** Development and tests only: use this kicad-cli, or 'none' for no KiCad. */
export function setKicadOverride(path: string | null): void {
  override = path?.trim() || null
  found = null
}

function onPath(name: string): string | null {
  const exts = process.platform === 'win32' ? ['.exe', ''] : ['']
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir) continue
    for (const ext of exts) {
      const p = join(dir, name + ext)
      if (existsSync(p)) return p
    }
  }
  return null
}

/** Newest version first: "10.0" before "9.0" before "8.0". */
const byVersion = (a: string, b: string) => b.localeCompare(a, undefined, { numeric: true })

async function candidates(): Promise<{ file: string; prefix: string[] }[]> {
  if (override) return override === 'none' ? [] : [{ file: override, prefix: [] }]
  const out: { file: string; prefix: string[] }[] = []
  const add = (file: string | null, prefix: string[] = []) => {
    if (file && existsSync(file) && !out.some((c) => c.file === file && c.prefix.join() === prefix.join())) out.push({ file, prefix })
  }
  add(onPath('kicad-cli'))
  if (process.platform === 'win32') {
    const bases = [process.env.ProgramW6432, process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs')]
    for (const base of bases) {
      if (!base) continue
      const versions = await fs.readdir(join(base, 'KiCad')).catch(() => [] as string[])
      for (const v of versions.sort(byVersion)) add(join(base, 'KiCad', v, 'bin', 'kicad-cli.exe'))
    }
  } else if (process.platform === 'darwin') {
    add('/Applications/KiCad/KiCad.app/Contents/MacOS/kicad-cli')
    add(join(homedir(), 'Applications/KiCad/KiCad.app/Contents/MacOS/kicad-cli'))
  } else {
    add('/usr/bin/kicad-cli')
    add('/usr/local/bin/kicad-cli')
    // KiCad from Flathub, for the user or the whole system.
    const flatpak = onPath('flatpak')
    if (flatpak && [join(homedir(), '.local/share/flatpak/app/org.kicad.KiCad'), '/var/lib/flatpak/app/org.kicad.KiCad'].some(existsSync))
      add(flatpak, ['run', '--command=kicad-cli', 'org.kicad.KiCad'])
  }
  return out
}

function run(file: string, args: string[], timeout: number): Promise<{ stdout: string; stderr: string }> {
  return new Promise((done, reject) => {
    execFile(file, args, { windowsHide: true, timeout, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        const detail = String(stderr || stdout).trim().split('\n').slice(-4).join('\n')
        reject(new Error(detail || (error.killed ? 'KiCad took too long.' : error.message)))
      } else done({ stdout: String(stdout), stderr: String(stderr) })
    })
  })
}

let found: Promise<Kicad | null> | null = null

async function look(): Promise<Kicad | null> {
  for (const c of await candidates()) {
    try {
      const { stdout } = await run(c.file, [...c.prefix, 'version'], 60_000)
      const version = /\d+\.\d+(\.\d+)?/.exec(stdout)?.[0]
      if (!version) continue
      return { ...c, version, where: c.prefix.length ? `Flatpak (org.kicad.KiCad)` : c.file }
    } catch {
      // Not a working kicad-cli: try the next one.
    }
  }
  return null
}

function kicad(): Promise<Kicad | null> {
  found ??= look()
  return found
}

/** The KiCad DiffStation uses, looking again when asked (after the user installed it). */
export async function kicadInfo(again = false): Promise<KicadInfo> {
  if (again) found = null
  const k = await kicad()
  if (!k) return { found: false }
  return { found: true, version: k.version, where: k.where, tooOld: Number(k.version.split('.')[0]) < MIN_MAJOR }
}

// ---------------------------------------------------------------- exporting

/** No more than two KiCad exports at once. */
let running = 0
const waiting: (() => void)[] = []
async function slot<T>(work: () => Promise<T>): Promise<T> {
  if (running >= 2) await new Promise<void>((r) => waiting.push(r))
  running++
  try {
    return await work()
  } finally {
    running--
    waiting.shift()?.()
  }
}

export const isKicadPath = (path: string) => /\.kicad_(sch|pcb)$/i.test(path)

/** Old (KiCad 5) layer names, as kicad-cli knows them now. */
const RENAMED: Record<string, string> = {
  'F.SilkS': 'F.Silkscreen',
  'B.SilkS': 'B.Silkscreen',
  'F.CrtYd': 'F.Courtyard',
  'B.CrtYd': 'B.Courtyard',
  'Dwgs.User': 'User.Drawings',
  'Cmts.User': 'User.Comments'
}

/** Layers worth showing, bottom of the stack first (the viewer draws them in this order). */
function stackOrder(name: string): number | null {
  const inner = /^In(\d+)\.Cu$/.exec(name)
  if (inner) return 400 - Number(inner[1])
  const order: Record<string, number> = {
    'B.Fab': 100,
    'B.Courtyard': 110,
    'B.Paste': 120,
    'B.Silkscreen': 130,
    'B.Mask': 140,
    'B.Cu': 200,
    'F.Cu': 500,
    'F.Mask': 600,
    'F.Paste': 610,
    'F.Silkscreen': 620,
    'F.Courtyard': 630,
    'F.Fab': 640,
    'User.Drawings': 700,
    'User.Comments': 710,
    'Edge.Cuts': 800
  }
  return order[name] ?? null
}

/** The board's layers: canonical name and the user's own name for it, if any. */
function boardLayers(text: string): { name: string; user: string | null }[] {
  const start = text.indexOf('(layers')
  if (start < 0) return []
  // The layer table: up to the parenthesis that closes it.
  let depth = 0
  let end = start
  for (let i = start; i < text.length; i++) {
    if (text[i] === '(') depth++
    else if (text[i] === ')' && --depth === 0) {
      end = i
      break
    }
  }
  const out: { name: string; user: string | null }[] = []
  const re = /\(\s*\d+\s+"?([^"\s()]+)"?\s+[a-z_.]+(?:\s+"([^"]*)")?/g
  for (const m of text.slice(start + 7, end).matchAll(re)) {
    const name = RENAMED[m[1]] ?? m[1]
    if (stackOrder(name) !== null && !out.some((l) => l.name === name)) out.push({ name, user: m[2] || null })
  }
  return out
}

/** The colour KiCad drew a layer in (its most used colour, not black or white). */
function layerColour(svg: string): string | null {
  const counts = new Map<string, number>()
  for (const m of svg.matchAll(/(?:fill|stroke):(#[0-9A-Fa-f]{6})/g)) {
    const c = m[1].toUpperCase()
    if (c !== '#000000' && c !== '#FFFFFF') counts.set(c, (counts.get(c) ?? 0) + 1)
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
}

/** What a layer looks like, for telling changed layers apart (the export date left out). */
const fingerprint = (svg: string) => createHash('sha1').update(svg.replace(/<title>[\s\S]*?<\/title>/, '')).digest('hex')

/** The page size from the SVG's viewBox, in mm. */
function pageSize(svg: string): { w: number; h: number } | null {
  const m = /viewBox="\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s*"/.exec(svg)
  return m ? { w: Number(m[3]), h: Number(m[4]) } : null
}

/** The extent of what's drawn on a layer (the board outline, on Edge.Cuts), in page mm. */
function drawnBounds(svg: string): { x: number; y: number; w: number; h: number } | null {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  const point = (x: number, y: number, r = 0) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    minX = Math.min(minX, x - r)
    maxX = Math.max(maxX, x + r)
    minY = Math.min(minY, y - r)
    maxY = Math.max(maxY, y + r)
  }
  const body = svg.replace(/<title>[\s\S]*?<\/title>/, '')
  for (const m of body.matchAll(/\sd="([^"]*)"/g)) {
    const tokens = m[1].match(/[A-Za-z]|-?\d*\.?\d+(?:e[-+]?\d+)?/g) ?? []
    let cmd = ''
    let nums: number[] = []
    const flush = () => {
      if (cmd === 'A' || cmd === 'a') for (let i = 5; i + 1 < nums.length; i += 7) point(nums[i], nums[i + 1])
      else for (let i = 0; i + 1 < nums.length; i += 2) point(nums[i], nums[i + 1])
      nums = []
    }
    for (const t of tokens) {
      if (/[A-Za-z]/.test(t)) {
        flush()
        cmd = t
      } else nums.push(Number(t))
    }
    flush()
  }
  for (const m of body.matchAll(/<circle[^>]*\scx="([-\d.]+)"[^>]*\scy="([-\d.]+)"[^>]*\sr="([-\d.]+)"/g)) point(Number(m[1]), Number(m[2]), Number(m[3]))
  for (const m of body.matchAll(/<rect[^>]*\sx="([-\d.]+)"[^>]*\sy="([-\d.]+)"[^>]*\swidth="([-\d.]+)"[^>]*\sheight="([-\d.]+)"/g)) {
    point(Number(m[1]), Number(m[2]))
    point(Number(m[1]) + Number(m[3]), Number(m[2]) + Number(m[4]))
  }
  for (const m of body.matchAll(/\spoints="([^"]*)"/g)) {
    const n = (m[1].match(/-?\d*\.?\d+/g) ?? []).map(Number)
    for (let i = 0; i + 1 < n.length; i += 2) point(n[i], n[i + 1])
  }
  return maxX > minX && maxY > minY ? { x: minX, y: minY, w: maxX - minX, h: maxY - minY } : null
}

const safeName = (path: string) => basename(path).replace(/[^\w.\- ]/g, '_')
const fileNamePart = (layer: string) => layer.replace(/\./g, '_')

/** Export one version of a .kicad_sch or .kicad_pcb with the user's KiCad. */
export async function kicadRender(repo: string, oid: string, path: string, force = false): Promise<KicadRender> {
  if (!isKicadPath(path)) throw new Error('Not a KiCad schematic or board')
  assertFilePath(repo, path)
  const k = await kicad()
  if (!k) return { status: 'no-kicad' }
  if (Number(k.version.split('.')[0]) < MIN_MAJOR) return { status: 'old-kicad', version: k.version }
  const version = await fileVersion(repo, oid, path, force)
  if (version.status !== 'ok') return version

  return slot(async () => {
    const root = dataPath('tmp')
    await fs.mkdir(root, { recursive: true })
    const dir = await fs.mkdtemp(join(root, 'kicad-'))
    try {
      const name = safeName(path)
      const input = join(dir, name)
      const out = join(dir, 'out')
      await fs.mkdir(out)
      await fs.writeFile(input, version.bytes)
      const base = name.replace(/\.kicad_(sch|pcb)$/i, '')
      const common = { kicad: k.version, size: version.bytes.length }

      if (/\.kicad_sch$/i.test(name)) {
        try {
          // No page colour: the viewer draws the background, and the overlay compares only what's drawn.
          await run(k.file, [...k.prefix, 'sch', 'export', 'svg', '--no-background-color', '--output', out, input], 120_000)
        } catch (e) {
          return { status: 'error', message: (e as Error).message }
        }
        // This file's own sheet (sub-sheets in other files aren't part of this version).
        const own = join(out, `${base}.svg`)
        const file = existsSync(own) ? own : join(out, (await fs.readdir(out)).find((f) => f.endsWith('.svg')) ?? '')
        const svg = await fs.readFile(file, 'utf8').catch(() => null)
        if (!svg) return { status: 'error', message: 'KiCad made no picture of this schematic.' }
        const page = pageSize(svg) ?? { w: 297, h: 210 }
        return { status: 'ok', kind: 'sch', ...common, page, bounds: null, layers: [{ name: 'Sheet', label: 'Sheet', colour: null, hash: fingerprint(svg), svg }] }
      }

      const layers = boardLayers(version.bytes.toString('utf8'))
      if (!layers.length) return { status: 'error', message: 'This board has no layers KiCad can draw.' }
      // Drill holes only on copper: elsewhere they'd mark every layer changed when a part moves.
      const copper = layers.filter((l) => l.name.endsWith('.Cu')).map((l) => l.name)
      const others = layers.filter((l) => !l.name.endsWith('.Cu')).map((l) => l.name)
      const plot = (list: string[], drill: string) =>
        run(
          k.file,
          [...k.prefix, 'pcb', 'export', 'svg', '--mode-multi', '--page-size-mode', '1', '--exclude-drawing-sheet', '--drill-shape-opt', drill, '--layers', list.join(','), '--output', out, input],
          120_000
        )
      try {
        if (copper.length) await plot(copper, '2')
        if (others.length) await plot(others, '0')
      } catch (e) {
        return { status: 'error', message: (e as Error).message }
      }
      const files = await fs.readdir(out)
      const result: KicadLayer[] = []
      let page: { w: number; h: number } | null = null
      let bounds: { x: number; y: number; w: number; h: number } | null = null
      for (const l of layers.sort((a, b) => stackOrder(a.name)! - stackOrder(b.name)!)) {
        const wanted = [l.user, l.name].filter(Boolean).map((n) => `${base}-${fileNamePart(n!)}.svg`)
        const file = wanted.find((f) => files.includes(f))
        if (!file) continue
        const svg = await fs.readFile(join(out, file), 'utf8')
        page ??= pageSize(svg)
        if (l.name === 'Edge.Cuts') bounds = drawnBounds(svg)
        result.push({ name: l.name, label: l.user && l.user !== l.name ? `${l.name} (${l.user})` : l.name, colour: layerColour(svg), hash: fingerprint(svg), svg })
      }
      if (!result.length) return { status: 'error', message: 'KiCad made no pictures of this board.' }
      // No outline: frame what's drawn on any layer.
      if (!bounds) {
        const all = result.map((r) => drawnBounds(r.svg)).filter((b): b is NonNullable<typeof b> => !!b)
        if (all.length) {
          const x = Math.min(...all.map((b) => b.x))
          const y = Math.min(...all.map((b) => b.y))
          bounds = { x, y, w: Math.max(...all.map((b) => b.x + b.w)) - x, h: Math.max(...all.map((b) => b.y + b.h)) - y }
        }
      }
      return { status: 'ok', kind: 'pcb', ...common, page: page ?? { w: 297, h: 210 }, bounds, layers: result }
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
    }
  })
}
