// KiCad schematics and boards in a diff, drawn by DiffStation itself (no KiCad needed): see
// kicadDraw.ts, loaded the first time a KiCad file is drawn (KiCanvas and its font are large).
import { basename } from 'node:path'
import type { KicadRender } from '../shared/api'
import { assertFilePath } from './git/files'
import { fileVersion } from './git/images'

export const isKicadPath = (path: string) => /\.kicad_(sch|pcb)$/i.test(path)

/** Draw one version of a .kicad_sch or .kicad_pcb. */
export async function kicadRender(repo: string, oid: string, path: string, force = false): Promise<KicadRender> {
  if (!isKicadPath(path)) throw new Error('Not a KiCad schematic or board')
  assertFilePath(repo, path)
  const version = await fileVersion(repo, oid, path, force)
  if (version.status !== 'ok') return version
  const text = version.bytes.toString('utf8')
  if (!/^\s*\(\s*kicad_(sch|pcb)\b/.test(text)) {
    return { status: 'error', message: 'This isn’t a KiCad 6 (or later) schematic or KiCad 5 (or later) board: older KiCad files can’t be drawn here.' }
  }
  const { drawKicad } = await import('./kicadDraw')
  const r = drawKicad(text, basename(path))
  return r.status === 'ok' ? { ...r, size: version.bytes.length } : r
}
