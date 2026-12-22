// Conflict resolution and in-progress operations (merge, rebase, cherry-pick, revert, am).
import { existsSync, promises as fs } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import type { ConflictInfo, ConflictSide, RepoOperation } from '../../shared/api'
import { git } from './exec'

const gitDirs = new Map<string, string>()

async function gitDir(repo: string): Promise<string> {
  let dir = gitDirs.get(repo)
  if (!dir) {
    dir = (await git(['rev-parse', '--absolute-git-dir'], repo)).trim()
    gitDirs.set(repo, dir)
  }
  return dir
}

/** Which multi-step operation is in progress, if any. Cheap: only checks files in .git. */
export async function currentOperation(repo: string): Promise<RepoOperation | null> {
  const dir = await gitDir(repo)
  const has = (name: string) => existsSync(join(dir, name))
  // git am keeps its state in rebase-apply too, marked by an "applying" file.
  const kind = has('rebase-apply/applying')
    ? 'am'
    : has('rebase-merge') || has('rebase-apply')
    ? 'rebase'
    : has('MERGE_HEAD')
      ? 'merge'
      : has('CHERRY_PICK_HEAD')
        ? 'cherry-pick'
        : has('REVERT_HEAD')
          ? 'revert'
          : null
  if (!kind) return null

  let message: string | null = null
  try {
    // Git's prepared commit message, without its "#" comment lines.
    const raw = await fs.readFile(join(dir, 'MERGE_MSG'), 'utf8')
    message = raw.split('\n').filter((l) => !l.startsWith('#')).join('\n').trim() || null
  } catch {
    // Rebases have no MERGE_MSG until a conflict stops them.
  }
  let branch: string | null = null
  if (kind === 'rebase') {
    for (const d of ['rebase-merge', 'rebase-apply']) {
      const name = await fs.readFile(join(dir, d, 'head-name'), 'utf8').catch(() => '')
      if (name.trim()) {
        branch = name.trim().replace(/^refs\/heads\//, '')
        break
      }
    }
  }
  return { kind, message, branch }
}

function assertPath(repo: string, path: unknown): string {
  if (typeof path !== 'string' || !path) throw new Error('Invalid path')
  const abs = resolve(repo, path)
  if (!abs.startsWith(resolve(repo) + sep)) throw new Error(`Path is outside the repository: ${path}`)
  return abs
}

/** One conflict stage (1 = base, 2 = ours, 3 = theirs) as it would be checked out, or null if absent. */
async function stage(repo: string, n: 1 | 2 | 3, path: string): Promise<string | null> {
  try {
    return await git(['cat-file', '--filters', `:${n}:${path}`], repo)
  } catch {
    return null // e.g. no base (both added) or one side deleted the file
  }
}

const looksBinary = (text: string) => text.slice(0, 8000).includes('\0')
// Not valid UTF-8: decoding replaced bytes, so saving the text would corrupt the file.
const notUtf8 = (text: string) => text.includes('�')

/** The object id and size of each conflict stage there is. */
async function stageBlobs(repo: string, path: string): Promise<ConflictInfo['blobs']> {
  const blobs: ConflictInfo['blobs'] = { base: null, ours: null, theirs: null }
  // "<mode> <oid> <stage>\t<path>", NUL-terminated.
  const listed = (await git(['ls-files', '-u', '-z', '--', path], repo))
    .split('\0')
    .filter(Boolean)
    .map((entry) => entry.split('\t', 1)[0].split(' '))
    .filter(([, oid, n]) => /^[0-9a-f]{40,64}$/.test(oid ?? '') && ['1', '2', '3'].includes(n ?? ''))
  if (listed.length === 0) return blobs
  const sizes = (await git(['cat-file', '--batch-check=%(objectsize)'], repo, { stdin: listed.map(([, oid]) => oid).join('\n') + '\n' }))
    .split('\n')
    .map(Number)
  listed.forEach(([, oid, n], i) => {
    const blob = { oid, size: Number.isFinite(sizes[i]) ? sizes[i] : 0 }
    if (n === '1') blobs.base = blob
    else if (n === '2') blobs.ours = blob
    else blobs.theirs = blob
  })
  return blobs
}

export async function conflictInfo(repo: string, path: string): Promise<ConflictInfo> {
  assertPath(repo, path)
  const [base, ours, theirs, blobs] = await Promise.all([stage(repo, 1, path), stage(repo, 2, path), stage(repo, 3, path), stageBlobs(repo, path)])
  const versions = [base, ours, theirs].filter((v): v is string => v !== null)
  const textMergeable = ours !== null && theirs !== null && !versions.some((v) => looksBinary(v) || notUtf8(v))
  return { path, base, ours, theirs, textMergeable, blobs }
}

/** Save the merged result to the working tree and mark the file resolved. */
export async function resolveWithContent(repo: string, path: string, content: string): Promise<void> {
  const abs = assertPath(repo, path)
  if (typeof content !== 'string') throw new Error('Invalid content')
  await fs.writeFile(abs, content, 'utf8')
  await git(['add', '--', path], repo)
}

/** Resolve by taking one side's whole version (or its deletion, if that side deleted the file). */
export async function resolveWithSide(repo: string, path: string, side: ConflictSide): Promise<void> {
  assertPath(repo, path)
  if (side !== 'ours' && side !== 'theirs') throw new Error('Invalid side')
  const exists = (await stage(repo, side === 'ours' ? 2 : 3, path)) !== null
  if (exists) {
    await git(['checkout', `--${side}`, '--', path], repo)
    await git(['add', '--', path], repo)
  } else {
    await git(['rm', '--quiet', '--', path], repo)
  }
}

async function hasConflicts(repo: string): Promise<boolean> {
  return (await git(['diff', '--name-only', '--diff-filter=U'], repo)).trim() !== ''
}

const OPERATION_COMMAND: Record<RepoOperation['kind'], string> = {
  merge: 'merge',
  rebase: 'rebase',
  'cherry-pick': 'cherry-pick',
  revert: 'revert',
  am: 'am'
}

export async function abortOperation(repo: string): Promise<void> {
  const op = await currentOperation(repo)
  if (!op) throw new Error('No merge, rebase, cherry-pick, revert or patch is in progress')
  await git([OPERATION_COMMAND[op.kind], '--abort'], repo)
}

export async function continueOperation(repo: string): Promise<void> {
  const op = await currentOperation(repo)
  if (!op) throw new Error('No merge, rebase, cherry-pick, revert or patch is in progress')
  if (op.kind === 'cherry-pick' || op.kind === 'revert') {
    const nothingStaged = (await git(['diff', '--cached', '--name-only'], repo)).trim() === ''
    if (nothingStaged) {
      throw new Error(
        `After resolving, nothing is left to commit: the branch already looks like this. Abort the ${op.kind} to finish.`
      )
    }
  }
  // GIT_EDITOR=":" is Git's built-in no-op editor: accept the prepared commit message.
  try {
    await git([OPERATION_COMMAND[op.kind], '--continue'], repo, { env: { GIT_EDITOR: ':' } })
  } catch (e) {
    // A rebase that moves on and stops at the next conflicting commit has not failed.
    if (op.kind === 'rebase' && (await currentOperation(repo))?.kind === 'rebase' && (await hasConflicts(repo))) return
    // The same for git am stopping at the next patch that doesn't apply.
    if (op.kind === 'am' && (await currentOperation(repo))?.kind === 'am') return
    throw e
  }
}
