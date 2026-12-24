// KiCad schematics and boards in a diff, drawn by DiffStation itself (no KiCad needed): see
// kicadDraw.ts, loaded the first time a KiCad file is drawn (KiCanvas and its font are large).
// KiCad 4–5 schematics (.sch) are drawn too, with their symbols from the project's libraries
// (its cache, <project>-cache.lib, first) as they are in the same commit.
import { promises as fs } from 'node:fs'
import { basename, posix, resolve } from 'node:path'
import type { KicadRender } from '../shared/api'
import { readFromDisk, readFromTree, treeOf } from './easyeda'
import { git } from './git/exec'
import { assertFilePath } from './git/files'
import { fileVersion } from './git/images'

export const isKicadPath = (path: string) => /\.(kicad_sch|kicad_pcb|sch)$/i.test(path)

/** Draw one version of a .kicad_sch, .kicad_pcb or KiCad 4–5 .sch. */
export async function kicadRender(repo: string, oid: string, path: string, force = false): Promise<KicadRender> {
  if (!isKicadPath(path)) throw new Error('Not a KiCad schematic or board')
  assertFilePath(repo, path)
  const version = await fileVersion(repo, oid, path, force)
  if (version.status !== 'ok') return version
  const text = version.bytes.toString('utf8')
  let libraries: string[] = []
  if (/\.sch$/i.test(path)) {
    if (!/^\s*EESchema Schematic File/.test(text)) return { status: 'error', message: 'This .sch file isn’t a KiCad schematic.' }
    libraries = await symbolLibraries(repo, oid, path, text)
  } else if (!/^\s*\(\s*kicad_(sch|pcb)\b/.test(text)) {
    return { status: 'error', message: 'This isn’t a KiCad schematic or board that can be drawn here.' }
  }
  const { drawKicad } = await import('./kicadDraw')
  const r = drawKicad(text, basename(path), libraries)
  return r.status === 'ok' ? { ...r, size: version.bytes.length } : r
}

/**
 * The texts of an old schematic's symbol libraries in its folder, as they are where this version
 * is (a commit, the index or the working copy): its project's cache first, then those it lists.
 */
async function symbolLibraries(repo: string, oid: string, path: string, text: string): Promise<string[]> {
  const slash = path.lastIndexOf('/')
  const root = slash >= 0 ? path.slice(0, slash + 1) : ''
  const where = await treeOf(repo, oid, path).catch(() => null)
  const here = await listFolder(repo, where, root).catch(() => [] as string[])
  const listed = [...text.matchAll(/^LIBS:(.+)$/gm)].map((m) => `${m[1].trim()}.lib`)
  const caches = here.filter((f) => /-cache\.lib$/i.test(f))
  // The project's cache (named after its .pro) first, then any other cache, then the libraries listed.
  const projects = here.filter((f) => /\.pro$/i.test(f)).map((f) => `${f.slice(0, -4)}-cache.lib`)
  const order = [...new Set([...listed.filter((f) => /-cache\.lib$/i.test(f)), ...projects.filter((f) => caches.includes(f)), ...caches, ...listed])].filter((f) =>
    here.includes(f)
  )
  if (!order.length) return []
  const files = where ? await readFromTree(repo, where, root, order) : await readFromDisk(repo, root, order)
  return order.map((f) => files.get(f)).filter((t): t is string => !!t && t.startsWith('EESchema-LIBRARY'))
}

/** The names of the files in a folder of a commit ("<commit>"), the index (":") or the working copy (null). */
async function listFolder(repo: string, where: string | null, root: string): Promise<string[]> {
  if (where === null) {
    const dir = resolve(repo, root || '.')
    return (await fs.readdir(dir, { withFileTypes: true })).filter((d) => d.isFile()).map((d) => d.name)
  }
  if (where === ':') {
    const out = await git(['ls-files', '-z', '--', root ? `${root}*` : '*'], repo)
    return out
      .split('\0')
      .filter((f) => f.startsWith(root) && !f.slice(root.length).includes('/') && f.length > root.length)
      .map((f) => posix.basename(f))
  }
  const out = await git(['ls-tree', '-z', '--name-only', `${where}:${root}`], repo, { okExitCodes: [0, 128] })
  return out.split('\0').filter(Boolean)
}
