// File contents by blob id, for the diff view: the old side of a diff, to show the unchanged
// lines a diff leaves out and to highlight whole files. One `git cat-file --batch` for all.
import { GitProcess } from 'dugite'
import { git } from './exec'

/** Larger files, and binary ones, come back as null. */
const MAX_BLOB = 4 * 1024 * 1024
const MAX_TOTAL = 48 * 1024 * 1024
export const MAX_BLOBS = 400

export async function blobs(repo: string, oids: string[]): Promise<(string | null)[]> {
  if (!Array.isArray(oids) || oids.length > MAX_BLOBS || oids.some((o) => typeof o !== 'string' || !/^[0-9a-f]{4,64}$/i.test(o))) {
    throw new Error('Invalid object ids')
  }
  if (oids.length === 0) return []

  // Sizes first, so huge files are never read.
  const check = await git(['cat-file', '--batch-check'], repo, { stdin: oids.join('\n') + '\n' })
  const wanted: string[] = []
  let total = 0
  check
    .split('\n')
    .slice(0, oids.length)
    .forEach((line) => {
      const m = /^([0-9a-f]+) blob (\d+)$/.exec(line)
      if (!m) return
      const size = Number(m[2])
      if (size > MAX_BLOB || total + size > MAX_TOTAL) return
      total += size
      wanted.push(m[1])
    })
  const found = new Map<string, string | null>()
  if (wanted.length) {
    const out = await new Promise<Buffer>((resolve, reject) => {
      const child = GitProcess.spawn(['cat-file', '--batch'], repo, { env: { GIT_TERMINAL_PROMPT: '0' } })
      const chunks: Buffer[] = []
      child.stdout!.on('data', (c: Buffer) => chunks.push(c))
      child.on('error', reject)
      child.on('close', (code) => (code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(`git cat-file failed (${code})`))))
      child.stdin!.end(wanted.join('\n') + '\n')
    })
    // "<oid> blob <size>\n<content>\n", repeated.
    let pos = 0
    for (let k = 0; k < wanted.length && pos < out.length; k++) {
      const nl = out.indexOf(0x0a, pos)
      if (nl === -1) break
      const m = /^([0-9a-f]+) blob (\d+)$/.exec(out.subarray(pos, nl).toString('latin1'))
      if (!m) break
      const size = Number(m[2])
      const body = out.subarray(nl + 1, nl + 1 + size)
      pos = nl + 1 + size + 1
      // Binary (a NUL byte near the start, as Git decides): nothing to show as text.
      found.set(m[1], body.subarray(0, 8000).includes(0) ? null : body.toString('utf8'))
    }
  }
  // Answers in the order asked, matching abbreviated ids by prefix.
  return oids.map((o) => {
    for (const [full, text] of found) if (full.startsWith(o.toLowerCase())) return text
    return null
  })
}
