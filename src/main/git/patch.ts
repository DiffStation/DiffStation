// Patches: make them (from a commit, a range, uncommitted changes or two files) and apply them
// (as commits with git am, or as changes with git apply). Patch text goes in and out as strings:
// the page reads and saves the files.
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import type { PatchApplyRequest, PatchApplyResult, PatchFile, PatchInfo, PatchSource } from '../../shared/api'
import { commitFiles, patchMessages } from '../../shared/patchFiles'
import { currentOperation } from './conflicts'
import { git, GitError } from './exec'

/** Larger patches are refused (they travel through the page as text). */
const MAX_PATCH = 100 * 1024 * 1024
const MAX_FILE = 50 * 1024 * 1024

async function commitSha(repo: string, ref: unknown): Promise<string> {
  if (typeof ref !== 'string' || !ref.trim() || ref.startsWith('-')) throw new Error('Choose a commit')
  const sha = (await git(['rev-parse', '--verify', '-q', `${ref.trim()}^{commit}`], repo, { okExitCodes: [0, 1] })).trim()
  if (!sha) throw new Error(`Not a commit here: ${ref}`)
  return sha
}

/** Like format-patch's file names: lower case words joined by dashes, not too long. */
function slug(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 52)
      .replace(/-+$/, '') || 'patch'
  )
}

async function hasHead(repo: string): Promise<boolean> {
  return (await git(['rev-parse', '--verify', '-q', 'HEAD'], repo, { okExitCodes: [0, 1] })).trim() !== ''
}

/** New (untracked, not ignored) files as patch text, each against nothing. */
async function untrackedDiff(repo: string): Promise<string> {
  const paths = (await git(['ls-files', '--others', '--exclude-standard', '-z'], repo)).split('\0').filter(Boolean)
  let out = ''
  for (const p of paths) {
    // Exit code 1: there are differences (there always are, against nothing).
    out += await git(['diff', '--binary', '--no-index', '--', '/dev/null', p], repo, { okExitCodes: [0, 1] })
  }
  return out
}

async function changesPatch(repo: string, which: 'staged' | 'unstaged' | 'all'): Promise<string> {
  if (which === 'staged') return git(['diff', '--cached', '--binary'], repo)
  if (which === 'unstaged') return (await git(['diff', '--binary'], repo)) + (await untrackedDiff(repo))
  // Everything since the last commit (before the first one: since nothing).
  const base = (await hasHead(repo)) ? 'HEAD' : (await git(['hash-object', '-t', 'tree', '--stdin'], repo, { stdin: '' })).trim()
  return (await git(['diff', '--binary', base], repo)) + (await untrackedDiff(repo))
}

/** A name safe to use as a file name in a folder of ours. */
function safeName(name: unknown, fallback: string): string {
  const n = typeof name === 'string' ? basename(name.replace(/\\/g, '/')).replace(/[\0<>:"|?*]/g, '_').trim() : ''
  return n && n !== '.' && n !== '..' ? n : fallback
}

/** Two files' contents compared: a diff from a/<first name> to b/<second name>. */
async function filesPatch(a: { name: string; text: string }, b: { name: string; text: string }): Promise<{ text: string; name: string }> {
  for (const f of [a, b]) {
    if (!f || typeof f.text !== 'string') throw new Error('Choose two files')
    if (f.text.length > MAX_FILE) throw new Error(`${f.name} is too large to compare here`)
  }
  const an = safeName(a.name, 'first')
  const bn = safeName(b.name, 'second')
  const dir = await fs.mkdtemp(join(tmpdir(), 'diffstation-patch-'))
  try {
    await fs.mkdir(join(dir, '1'))
    await fs.mkdir(join(dir, '2'))
    await fs.writeFile(join(dir, '1', an), a.text)
    await fs.writeFile(join(dir, '2', bn), b.text)
    const raw = await git(['diff', '--binary', '--no-index', '--', `1/${an}`, `2/${bn}`], dir, { okExitCodes: [0, 1] })
    if (!raw.trim()) throw new Error('The two files are the same')
    // Our folders out of the names: a/1/x → a/x, b/2/y → b/y.
    const text = raw
      .split('\n')
      .map((l) => (/^(diff --git |--- |\+\+\+ |rename from |rename to )/.test(l) ? l.replace(/\ba\/1\//g, 'a/').replace(/\bb\/2\//g, 'b/').replace(/^(rename (?:from|to) )[12]\//, '$1') : l))
      .join('\n')
    return { text, name: `${slug(an)}-vs-${slug(bn)}.patch` }
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

export async function createPatch(repo: string, source: PatchSource): Promise<PatchFile> {
  if (!source || typeof source !== 'object') throw new Error('Choose what to make a patch of')
  let text: string
  let name: string
  if (source.kind === 'commit') {
    const sha = await commitSha(repo, source.sha)
    const root = (await git(['rev-list', '--parents', '-n', '1', sha], repo)).trim().split(' ').length === 1
    text = await git(['format-patch', '--stdout', '--binary', ...(root ? ['--root'] : []), '-1', sha], repo)
    name = `0001-${slug((await git(['log', '-1', '--format=%s', sha], repo)).trim())}.patch`
  } else if (source.kind === 'range') {
    const base = await commitSha(repo, source.base)
    const head = await commitSha(repo, source.head)
    const label = `${base.slice(0, 7)}..${head.slice(0, 7)}`
    if (source.format === 'series') {
      const count = Number((await git(['rev-list', '--count', `${base}..${head}`], repo)).trim())
      if (!count) throw new Error('The compared side has no commits that the base doesn’t have')
      text = await git(['format-patch', '--stdout', '--binary', `${base}..${head}`], repo)
      name = `${label}.patch`
    } else {
      let from = base
      if (source.mode !== 'direct') {
        from = (await git(['merge-base', base, head], repo, { okExitCodes: [0, 1] })).trim()
        if (!from) throw new Error('These two have no history in common: compare them directly instead')
      }
      text = await git(['diff', '--binary', from, head], repo)
      name = `${label}.diff`
    }
  } else if (source.kind === 'changes') {
    if (!['staged', 'unstaged', 'all'].includes(source.which)) throw new Error('Choose which changes')
    text = await changesPatch(repo, source.which)
    name = source.which === 'staged' ? 'staged-changes.patch' : source.which === 'unstaged' ? 'unstaged-changes.patch' : 'changes.patch'
  } else if (source.kind === 'files') {
    ;({ text, name } = await filesPatch(source.a, source.b))
  } else {
    throw new Error('Choose what to make a patch of')
  }
  if (!text.trim()) throw new Error('There are no changes to put in a patch')
  return { text, name, commits: patchMessages(text).length, files: new Set(commitFiles(text).map((f) => f.path)).size }
}

function checkPatch(text: unknown): string {
  if (typeof text !== 'string' || !text.trim()) throw new Error('This file is empty')
  if (text.length > MAX_PATCH) throw new Error('This patch is too large')
  return text
}

/** Git's message without its "error: " prefixes. */
function gitMessage(e: unknown): string {
  const m = e instanceof GitError ? e.message || e.stderr : e instanceof Error ? e.message : String(e)
  return m
    .split('\n')
    .map((l) => l.replace(/^(error|fatal): /, ''))
    .join('\n')
    .trim()
}

export async function inspectPatch(repo: string, textIn: string): Promise<PatchInfo> {
  const text = checkPatch(textIn)
  const commits = patchMessages(text)
  // One line per file, however many of the patches change it.
  const byPath = new Map<string, PatchInfo['files'][number]>()
  for (const f of commitFiles(text)) {
    const had = byPath.get(f.path)
    if (had) {
      had.added += f.added
      had.removed += f.removed
      had.binary ||= f.binary
    } else byPath.set(f.path, { path: f.path, oldPath: f.oldPath, change: f.change, added: f.added, removed: f.removed, binary: f.binary })
  }
  if (!byPath.size) throw new Error('This file doesn’t contain a patch (no changes to files found in it)')
  let problem: string | null = null
  let threeWay = false
  try {
    await git(['apply', '--check', '-'], repo, { stdin: text })
  } catch (e) {
    problem = gitMessage(e) || 'It doesn’t apply to your files as they are'
    threeWay = await git(['apply', '--check', '--3way', '-'], repo, { stdin: text }).then(
      () => true,
      () => false
    )
  }
  return { format: commits.length ? 'email' : 'diff', commits, files: [...byPath.values()], problem, threeWay }
}

async function conflictCount(repo: string): Promise<number> {
  return (await git(['diff', '--name-only', '--diff-filter=U'], repo)).split('\n').filter(Boolean).length
}

export async function applyPatch(repo: string, textIn: string, req: PatchApplyRequest): Promise<PatchApplyResult> {
  const text = checkPatch(textIn)
  if (!req || !['commits', 'worktree', 'index'].includes(req.mode)) throw new Error('Choose how to apply the patch')
  const threeWay = req.threeWay === true
  if (req.mode === 'commits') {
    if (!patchMessages(text).length) throw new Error('This patch has no commits in it (it is a plain diff): apply its changes instead')
    if (await currentOperation(repo)) throw new Error('Finish the operation in progress first')
    const before = (await hasHead(repo)) ? (await git(['rev-parse', 'HEAD'], repo)).trim() : null
    const made = async () =>
      Number((await git(['rev-list', '--count', before ? `${before}..HEAD` : 'HEAD'], repo, { okExitCodes: [0, 128] })).trim() || 0)
    try {
      await git(['am', ...(threeWay ? ['--3way'] : []), '--'], repo, { stdin: text })
    } catch (e) {
      // Stopped at a patch that doesn't apply: git am waits (continue, skip or abort).
      if ((await currentOperation(repo))?.kind === 'am') return { commits: await made(), conflicts: await conflictCount(repo), stopped: true }
      throw new Error(gitMessage(e))
    }
    return { commits: await made(), conflicts: 0, stopped: false }
  }
  const args = ['apply', ...(req.mode === 'index' ? ['--index'] : []), ...(threeWay ? ['--3way'] : []), '-']
  try {
    await git(args, repo, { stdin: text })
  } catch (e) {
    // A 3-way merge that left conflicts has applied the rest: resolve them like a merge's.
    const conflicts = threeWay ? await conflictCount(repo) : 0
    if (conflicts) return { commits: 0, conflicts, stopped: false }
    throw new Error(gitMessage(e))
  }
  return { commits: 0, conflicts: 0, stopped: false }
}

/** git am stopped at a patch: leave it out and go on with the rest. */
export async function amSkip(repo: string): Promise<void> {
  if ((await currentOperation(repo))?.kind !== 'am') throw new Error('No patches are being applied')
  try {
    await git(['am', '--skip'], repo)
  } catch (e) {
    // Moving on and stopping at the next patch that doesn't apply is not a failure.
    if ((await currentOperation(repo))?.kind === 'am') return
    throw e
  }
}
