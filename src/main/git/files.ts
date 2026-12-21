// Tracked files, a file's history (following renames) and blame.
import { promises as fs } from 'node:fs'
import { resolve, sep } from 'node:path'
import type { BlameCommit, BlameLine, BlameResult, FileHistoryEntry, FileInfo } from '../../shared/api'
import { git } from './exec'

const MAX_FILES = 200_000
const MAX_HISTORY = 5000
const MAX_DIFF_CHARS = 2_000_000
const MAX_BLAME_BYTES = 5_000_000
const UNCOMMITTED = /^0{40}(0{24})?$/

export function assertFilePath(repo: string, path: unknown): asserts path is string {
  if (typeof path !== 'string' || !path || path.includes('\0')) throw new Error('Invalid path')
  if (!resolve(repo, path).startsWith(resolve(repo) + sep)) throw new Error(`Path is outside the repository: ${path}`)
}

function assertRev(rev: unknown): asserts rev is string {
  if (typeof rev !== 'string' || !/^[0-9a-f]{7,64}$/i.test(rev)) throw new Error('Invalid commit id')
}

async function readStart(path: string, bytes: number): Promise<string> {
  const handle = await fs.open(path, 'r')
  try {
    const buf = Buffer.alloc(bytes)
    const { bytesRead } = await handle.read(buf, 0, bytes, 0)
    return buf.subarray(0, bytesRead).toString('latin1')
  } finally {
    await handle.close()
  }
}

/** Tracked files (sorted, as Git lists them). */
export async function listFiles(repo: string): Promise<{ files: string[]; truncated: boolean }> {
  const all = (await git(['ls-files', '-z', '--full-name'], repo)).split('\0').filter(Boolean)
  // ls-files lists a conflicted file once per stage.
  const files = [...new Set(all)]
  return { files: files.slice(0, MAX_FILES), truncated: files.length > MAX_FILES }
}

const MAX_COUNT_BYTES = 20_000_000

/** Size, line count and kind of a working-copy file (and its mode in the index). */
export async function fileInfo(repo: string, path: string): Promise<FileInfo> {
  assertFilePath(repo, path)
  const staged = (await git(['ls-files', '-s', '-z', '--', path], repo)).split('\0').find((l) => l.endsWith(`\t${path}`))
  const mode = staged?.split(' ')[0] ?? null
  const full = resolve(repo, path)
  let stat: import('node:fs').Stats | null = null
  try {
    stat = await fs.lstat(full)
  } catch {
    stat = null
  }
  const symlink = stat ? stat.isSymbolicLink() : mode === '120000'
  const info: FileInfo = {
    size: stat ? stat.size : null,
    lines: null,
    binary: false,
    executable: mode === '100755' || (!mode && !!stat && (stat.mode & 0o111) !== 0 && process.platform !== 'win32'),
    symlink,
    lfs: false,
    tracked: mode !== null
  }
  if (!stat || !stat.isFile() || stat.size > MAX_COUNT_BYTES) return info
  const buf = await fs.readFile(full)
  info.binary = buf.subarray(0, 8000).includes(0)
  info.lfs = !info.binary && buf.length < 1024 && buf.subarray(0, 40).toString('latin1').startsWith('version https://git-lfs.github.com/spec/')
  if (!info.binary) {
    let n = 0
    for (let i = buf.indexOf(10); i >= 0; i = buf.indexOf(10, i + 1)) n++
    info.lines = buf.length && buf[buf.length - 1] !== 10 ? n + 1 : n
  }
  return info
}

/** Commits that changed the file, newest first, following renames. */
export async function fileHistory(repo: string, path: string): Promise<FileHistoryEntry[]> {
  assertFilePath(repo, path)
  const F = '%x1f'
  let out: string
  try {
    out = await git(
      [
        'log', '--follow', '-z', `--max-count=${MAX_HISTORY}`, '--name-status',
        `--format=%x1e%H${F}%P${F}%an${F}%ae${F}%at${F}%s`, '--', path
      ],
      repo
    )
  } catch (e) {
    if (/does not have any commits|bad default revision/i.test(String(e))) return []
    throw e
  }
  const entries: FileHistoryEntry[] = []
  for (const record of out.split('\x1e')) {
    if (!record) continue
    // "<fields>\0\n<STATUS>\0<path>\0[<new path>\0]"
    const [header, ...rest] = record.split('\0')
    const [sha, parents, author, email, time, subject] = header.split('\x1f')
    const fields = rest.map((s) => s.replace(/^\n/, '')).filter(Boolean)
    const status = fields[0] ?? 'M'
    const renamed = /^[RC]/.test(status) && fields.length >= 3
    entries.push({
      sha,
      parents: parents ? parents.split(' ') : [],
      author,
      email,
      timestamp: Number(time) * 1000,
      subject,
      status: status[0],
      path: renamed ? fields[2] : (fields[1] ?? path),
      oldPath: renamed ? fields[1] : null
    })
  }
  return entries
}

/** The change one commit made to one file (both names for a rename). */
export async function fileDiff(repo: string, sha: string, path: string, oldPath: string | null): Promise<string> {
  assertRev(sha)
  assertFilePath(repo, path)
  if (oldPath !== null) assertFilePath(repo, oldPath)
  const out = await git(
    [
      'show', '--format=', '-M', '--no-ext-diff', '--no-color', '--src-prefix=a/', '--dst-prefix=b/',
      '--diff-merges=first-parent', sha, '--', ...(oldPath ? [oldPath, path] : [path])
    ],
    repo
  )
  return out.length > MAX_DIFF_CHARS ? out.slice(0, MAX_DIFF_CHARS) + '\n\\ Diff truncated' : out
}

/**
 * Who last changed each line. Without `rev`: the file as it is on disk, so uncommitted lines show
 * as such. With `rev`: the file as of that commit (for "blame before this commit").
 */
export async function blame(repo: string, path: string, rev: string | null): Promise<BlameResult> {
  assertFilePath(repo, path)
  if (rev !== null) assertRev(rev)

  let size: number
  if (rev) {
    const t = (await git(['cat-file', '-s', `${rev}:${path}`], repo, { okExitCodes: [0, 128] })).trim()
    if (!t) throw new Error(`${path} does not exist in commit ${rev.slice(0, 7)}`)
    size = Number(t)
  } else {
    size = (await fs.stat(resolve(repo, path)).catch(() => null))?.size ?? -1
    if (size < 0) throw new Error(`${path} does not exist in the working copy`)
  }
  if (size > MAX_BLAME_BYTES) throw new Error('This file is too large to blame here.')
  // Git's own test: a NUL byte in the first 8000 bytes means binary.
  const head = rev
    ? (await git(['cat-file', 'blob', `${rev}:${path}`], repo)).slice(0, 8000)
    : await readStart(resolve(repo, path), 8000)
  if (head.includes('\0')) throw new Error('This is a binary file: there is nothing to blame line by line.')

  const out = await git(['blame', '--porcelain', ...(rev ? [rev] : []), '--', path], repo)
  const commits: Record<string, BlameCommit> = {}
  const lines: BlameLine[] = []
  let current: BlameCommit | null = null
  let pending: { sha: string; orig: number; final: number } | null = null

  for (const line of out.split('\n')) {
    if (pending && line.startsWith('\t')) {
      lines.push({ sha: pending.sha, origLine: pending.orig, line: pending.final, text: line.slice(1) })
      pending = null
      continue
    }
    const head = /^([0-9a-f]{40,64}) (\d+) (\d+)/.exec(line)
    if (head && !pending) {
      const sha = head[1]
      pending = { sha, orig: Number(head[2]), final: Number(head[3]) }
      current = commits[sha] ??= {
        sha,
        author: '',
        email: '',
        timestamp: 0,
        summary: '',
        path,
        previous: null,
        uncommitted: UNCOMMITTED.test(sha)
      }
      continue
    }
    if (!current || !pending) continue
    const sp = line.indexOf(' ')
    const key = sp === -1 ? line : line.slice(0, sp)
    const value = sp === -1 ? '' : line.slice(sp + 1)
    if (key === 'author') current.author = value
    else if (key === 'author-mail') current.email = value.replace(/^<|>$/g, '')
    else if (key === 'author-time') current.timestamp = Number(value) * 1000
    else if (key === 'summary') current.summary = value
    else if (key === 'filename') current.path = value
    else if (key === 'previous') {
      const s = value.indexOf(' ')
      current.previous = { sha: value.slice(0, s), path: value.slice(s + 1) }
    }
  }
  return { path, rev, lines, commits }
}
