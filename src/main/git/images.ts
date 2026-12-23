// Image versions for the image diff viewer: a blob by id, or the working copy when the version shown is
// one Git hasn't stored (an unstaged or untracked change: the diff names it by the hash of the file).
import { promises as fs } from 'node:fs'
import { resolve } from 'node:path'
import { GitProcess } from 'dugite'
import type { ImageBlob } from '../../shared/api'
import { git } from './exec'
import { assertFilePath } from './files'

/** Bigger images load only when asked again. */
export const IMAGE_LIMIT = 20 * 1024 * 1024
/** Never more than this, asked or not. */
const IMAGE_MAX = 256 * 1024 * 1024

const LFS_POINTER = /^version https:\/\/git-lfs\.github\.com\/spec\/v1\n/

export function readBlob(repo: string, oid: string): Promise<Buffer> {
  return new Promise((done, reject) => {
    const child = GitProcess.spawn(['cat-file', 'blob', oid], repo, { env: { GIT_TERMINAL_PROMPT: '0' } })
    const chunks: Buffer[] = []
    child.stdout!.on('data', (c: Buffer) => chunks.push(c))
    child.on('error', reject)
    child.on('close', (code) => (code === 0 ? done(Buffer.concat(chunks)) : reject(new Error(`git cat-file failed (${code})`))))
  })
}

/** One version of a file: its bytes, or why there are none. */
export type FileVersion = { status: 'ok'; bytes: Buffer } | Exclude<ImageBlob, { status: 'ok' }>

function answer(bytes: Buffer): FileVersion {
  if (bytes.length < 1024 && LFS_POINTER.test(bytes.toString('utf8'))) {
    const size = Number(/^size (\d+)$/m.exec(bytes.toString('utf8'))?.[1] ?? 0)
    return { status: 'lfs', size }
  }
  return { status: 'ok', bytes }
}

export async function imageBlob(repo: string, oid: string, path: string, force = false): Promise<ImageBlob> {
  const v = await fileVersion(repo, oid, path, force)
  return v.status === 'ok' ? { status: 'ok', size: v.bytes.length, data: v.bytes.toString('base64') } : v
}

/**
 * A version of a file in a diff: the blob by id, or the working copy when it is that version. Over
 * IMAGE_LIMIT only with force.
 */
export async function fileVersion(repo: string, oid: string, path: string, force = false): Promise<FileVersion> {
  if (typeof oid !== 'string' || !/^[0-9a-f]{4,64}$/i.test(oid) || /^0+$/.test(oid)) throw new Error('Invalid object id')
  assertFilePath(repo, path)
  const limit = force ? IMAGE_MAX : IMAGE_LIMIT

  // Stored in the repository?
  const check = (await git(['cat-file', '--batch-check'], repo, { stdin: `${oid}\n` })).trim()
  const m = /^([0-9a-f]+) blob (\d+)$/.exec(check)
  if (m) {
    const size = Number(m[2])
    if (size > limit) return { status: 'too-large', size }
    return answer(await readBlob(repo, m[1]))
  }

  // The working copy, if it is that version (hash-object applies the same filters, LFS included, as
  // the diff did; the file itself is what is shown).
  const full = resolve(repo, path)
  const stat = await fs.lstat(full).catch(() => null)
  if (!stat?.isFile()) return { status: 'missing' }
  const hash = (await git(['hash-object', '--', path], repo, { okExitCodes: [0, 128] })).trim()
  if (!hash.toLowerCase().startsWith(oid.toLowerCase())) return { status: 'missing' }
  if (stat.size > limit) return { status: 'too-large', size: stat.size }
  return answer(await fs.readFile(full))
}
