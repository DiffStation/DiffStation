// Tags: create on a commit, delete (with undo), push one to a remote.
import type { DeletedTag } from '../../shared/api'
import { isCommitId } from './commands'
import { git } from './exec'

function assertTagName(name: unknown): asserts name is string {
  if (typeof name !== 'string' || !name || name.startsWith('-') || /[\s\0~^:?*[\\]|\.\.|@\{|^[/.]|[/.]$|\.lock$|\/\//.test(name)) {
    throw new Error(`Invalid tag name: ${String(name)}`)
  }
}

const tagExists = async (repo: string, name: string) =>
  (await git(['rev-parse', '--verify', '-q', `refs/tags/${name}`], repo, { okExitCodes: [0, 1] })).trim() !== ''

export async function createTag(repo: string, name: string, sha: string, message: string | null): Promise<DeletedTag> {
  assertTagName(name)
  if (!isCommitId(sha)) throw new Error('Invalid commit id')
  await git(['check-ref-format', `refs/tags/${name}`], repo)
  if (await tagExists(repo, name)) throw new Error(`A tag named ${name} already exists.`)
  if (typeof message === 'string' && message.trim()) {
    await git(['tag', '-a', name, sha, '-F', '-'], repo, { stdin: message })
  } else {
    await git(['tag', name, sha], repo)
  }
  return { name, oid: (await git(['rev-parse', '--verify', '-q', `refs/tags/${name}`], repo)).trim() }
}

export async function deleteTag(repo: string, name: string): Promise<DeletedTag> {
  assertTagName(name)
  const oid = (await git(['rev-parse', '--verify', '-q', `refs/tags/${name}`], repo, { okExitCodes: [0, 1] })).trim()
  if (!oid) throw new Error(`There is no tag named ${name}.`)
  // Delete only if it still points where we looked (another program may have moved it).
  await git(['update-ref', '-d', `refs/tags/${name}`, oid], repo)
  return { name, oid }
}

export async function restoreTag(repo: string, tag: DeletedTag): Promise<void> {
  assertTagName(tag?.name)
  if (typeof tag.oid !== 'string' || !/^[0-9a-f]{40,64}$/i.test(tag.oid)) throw new Error('Invalid tag')
  if (await tagExists(repo, tag.name)) throw new Error(`A tag named ${tag.name} exists again, so it was not restored.`)
  // The empty old value makes Git refuse if the tag was created meanwhile.
  await git(['update-ref', `refs/tags/${tag.name}`, tag.oid, ''], repo)
}

/** The remote to push to: the current branch's, else origin, else the only one. */
async function defaultRemote(repo: string): Promise<string> {
  const remotes = (await git(['remote'], repo)).split('\n').filter(Boolean)
  if (!remotes.length) throw new Error('This repository has no remote. Add one with: git remote add origin <url>')
  const branch = (await git(['symbolic-ref', '-q', '--short', 'HEAD'], repo, { okExitCodes: [0, 1] })).trim()
  const upstream = branch
    ? (await git(['config', '--get', `branch.${branch}.remote`], repo, { okExitCodes: [0, 1] })).trim()
    : ''
  if (upstream && remotes.includes(upstream)) return upstream
  return remotes.includes('origin') ? 'origin' : remotes[0]
}

export async function pushTag(repo: string, name: string): Promise<string> {
  assertTagName(name)
  if (!(await tagExists(repo, name))) throw new Error(`There is no tag named ${name}.`)
  const remote = await defaultRemote(repo)
  try {
    await git(['push', remote, `refs/tags/${name}:refs/tags/${name}`], repo)
  } catch (e) {
    const text = e instanceof Error ? e.message : String(e)
    if (/already exists|rejected/i.test(text)) {
      throw new Error(`${text}\n\n${remote} already has a different tag named ${name}. Tags are not overwritten.`)
    }
    throw e
  }
  return remote
}
