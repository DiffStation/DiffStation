// EasyEDA schematics and boards in a diff, drawn by DiffStation itself (no EasyEDA needed): Standard
// documents (.json) and Pro projects (.epro) or loose Pro files (.esch, .epcb, .esym, .efoo).
import { promises as fs } from 'node:fs'
import { basename, relative, resolve, isAbsolute } from 'node:path'
import type { EdaDocument, EdaRender } from '../../shared/api'
import { git } from '../git/exec'
import { assertFilePath } from '../git/files'
import { fileVersion } from '../git/images'
import { filesNeeded, makeLibrary, nameInProject, proDocType, proFile, proLines, proProject, type Library } from './pro'
import { isStandard, standardDocuments } from './standard'
import { readZip } from './zip'

export const isEasyedaPath = (path: string) => /\.(epro|esch|epcb|esym|efoo|json)$/i.test(path)

/** Draw one version of an EasyEDA file. */
export async function easyedaRender(repo: string, oid: string, path: string, force = false): Promise<EdaRender> {
  if (!isEasyedaPath(path)) throw new Error('Not an EasyEDA file')
  assertFilePath(repo, path)
  const version = await fileVersion(repo, oid, path, force)
  if (version.status !== 'ok') return version
  try {
    const project = await projectFiles(repo, oid, path, version.bytes)
    const { format, documents, notes } = drawEasyeda(version.bytes, path, project)
    if (!documents.length) return { status: 'error', message: 'There’s nothing in this file to draw.' }
    return { status: 'ok', format, size: version.bytes.length, documents, notes }
  } catch (e) {
    return { status: 'error', message: (e as Error).message }
  }
}

/** The documents in an EasyEDA file's bytes (also used by tests). */
export function drawEasyeda(
  bytes: Buffer,
  path: string,
  project?: ProjectFiles | null
): { format: 'standard' | 'pro'; documents: EdaDocument[]; notes: string[] } {
  const notes = new Set<string>()
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase()
  let name = basename(path).replace(/\.[^.]+$/, '')
  if (ext === 'epro') return { format: 'pro', documents: proProject(readZip(bytes), notes), notes: [...notes] }
  if (ext === 'json') {
    let json: unknown
    try {
      json = JSON.parse(bytes.toString('utf8'))
    } catch {
      throw new Error('This file isn’t valid JSON.')
    }
    if (!isStandard(json)) throw new Error('This JSON file isn’t an EasyEDA schematic or board.')
    return { format: 'standard', documents: standardDocuments(json as Record<string, unknown>), notes: [...notes] }
  }
  let lib: Library | undefined
  if (project) {
    lib = makeLibrary(project.json, (file) => project.files.get(file) ?? null)
    name = nameInProject(project.json, path) ?? name
    const what = /\.esch$/i.test(path) ? 'sheet' : 'board'
    const part = what === 'sheet' ? 'symbol' : 'footprint'
    if (project.missing) notes.add(`${project.missing} of this ${what}’s ${project.missing === 1 ? `${part} isn’t` : `${part}s aren’t`} in the project folder; parts that use ${project.missing === 1 ? 'it' : 'them'} are drawn as marks.`)
  }
  return { format: 'pro', documents: proFile(proLines(bytes.toString('utf8')), name, notes, lib), notes: [...notes] }
}

// An unpacked Pro project in the repository: project.json beside SHEET/<schematic>/<n>.esch,
// PCB/<id>.epcb, SYMBOL/<id>.esym and FOOTPRINT/<id>.efoo. A sheet or board drawn on its own
// borrows its parts from there, as the project stood in the same commit.

export interface ProjectFiles {
  json: Parameters<typeof makeLibrary>[0]
  /** Files read from the project, by their path in it (SYMBOL/…, FOOTPRINT/…). */
  files: Map<string, string>
  /** How many of the files the sheet or board needs aren't there. */
  missing: number
}

const PROJECT_FILE = /^(.*?)(SHEET\/[^/]+\/\d+\.esch|PCB\/[^/]+\.epcb)$/i
const MAX_PROJECT_FILE = 16 * 1024 * 1024

const projectCache = new Map<string, ProjectFiles | null>()

/** The project around a loose sheet or board, as it stood where `oid` is that file; null when there's none. */
export async function projectFiles(repo: string, oid: string, path: string, bytes: Buffer): Promise<ProjectFiles | null> {
  const m = PROJECT_FILE.exec(path.replace(/\\/g, '/'))
  if (!m) return null
  const root = m[1]
  const key = `${repo}\0${oid}\0${path}`
  if (projectCache.has(key)) return projectCache.get(key)!

  let lines
  try {
    lines = proLines(bytes.toString('utf8'))
  } catch {
    return null
  }
  const type = proDocType(lines)
  if (type !== 'SCH' && type !== 'PCB') return null

  const where = await treeOf(repo, oid, path)
  const read = where ? (files: string[]) => readFromTree(repo, where, root, files) : (files: string[]) => readFromDisk(repo, root, files)
  const [projectText] = (await read(['project.json'])).values()
  let json: ProjectFiles['json'] = {}
  if (projectText) {
    try {
      json = JSON.parse(projectText)
    } catch {
      json = {}
    }
  }
  const needed = filesNeeded(lines, json)
  if (!projectText && !needed.length) return remember(key, null, where)
  const files = await read(needed)
  if (!projectText && !files.size) return remember(key, null, where)
  return remember(key, { json, files, missing: needed.length - files.size }, where)
}

function remember(key: string, value: ProjectFiles | null, where: string | null): ProjectFiles | null {
  // Only a commit's tree never changes; the index and the working copy are read afresh.
  if (where && where !== ':') {
    projectCache.set(key, value)
    if (projectCache.size > 40) projectCache.delete(projectCache.keys().next().value!)
  }
  return value
}

/** A commit whose tree has `oid` at `path` ("<commit>"), the index (":") or null for the working copy. */
export async function treeOf(repo: string, oid: string, path: string): Promise<string | null> {
  const full = (await git(['rev-parse', '--verify', '--quiet', `${oid}^{blob}`], repo, { okExitCodes: [0, 1, 128] })).trim()
  if (!/^[0-9a-f]{40,64}$/.test(full)) return null
  const at = async (spec: string) => (await git(['rev-parse', '--verify', '--quiet', spec], repo, { okExitCodes: [0, 1, 128] })).trim() === full
  if (await at(`HEAD:${path}`)) return 'HEAD'
  // Commits that add or remove this blob at this path: those that add it hold it, those that
  // replace it have it in their first parent.
  const log = await git(['log', '--all', '--format=%H', `--find-object=${full}`, '-n', '20', '--', path], repo, { okExitCodes: [0, 128] })
  for (const commit of log.split('\n').filter((c) => /^[0-9a-f]{40,64}$/.test(c))) {
    if (await at(`${commit}:${path}`)) return commit
    if (await at(`${commit}^:${path}`)) return `${commit}^`
  }
  if (await at(`:${path}`)) return ':'
  return null
}

/** Text files of the project in a tree, by their path in the project; missing ones are left out. */
export async function readFromTree(repo: string, tree: string, root: string, files: string[]): Promise<Map<string, string>> {
  const found = new Map<string, string>()
  if (!files.length) return found
  const specs = files.map((f) => `${tree === ':' ? ':' : `${tree}:`}${root}${f}`)
  const check = await git(['cat-file', '--batch-check'], repo, { stdin: specs.join('\n') + '\n' })
  const present: { file: string; oid: string }[] = []
  check.split('\n').slice(0, files.length).forEach((line, i) => {
    const m = /^([0-9a-f]+) blob (\d+)$/.exec(line.trim())
    if (m && Number(m[2]) <= MAX_PROJECT_FILE) present.push({ file: files[i], oid: m[1] })
  })
  if (!present.length) return found
  const out = Buffer.from(await git(['cat-file', '--batch'], repo, { stdin: present.map((p) => p.oid).join('\n') + '\n' }), 'utf8')
  let at = 0
  for (const p of present) {
    const nl = out.indexOf(10, at)
    if (nl < 0) break
    const m = /^[0-9a-f]+ blob (\d+)$/.exec(out.subarray(at, nl).toString('utf8'))
    if (!m) break
    const size = Number(m[1])
    found.set(p.file, out.subarray(nl + 1, nl + 1 + size).toString('utf8'))
    at = nl + 1 + size + 1
  }
  return found
}

/** The same from the working copy. */
export async function readFromDisk(repo: string, root: string, files: string[]): Promise<Map<string, string>> {
  const found = new Map<string, string>()
  const base = resolve(repo)
  await Promise.all(
    files.map(async (f) => {
      const full = resolve(base, root + f)
      const rel = relative(base, full)
      if (!rel || rel.startsWith('..') || isAbsolute(rel)) return
      const stat = await fs.lstat(full).catch(() => null)
      if (!stat?.isFile() || stat.size > MAX_PROJECT_FILE) return
      found.set(f, await fs.readFile(full, 'utf8'))
    })
  )
  return found
}
