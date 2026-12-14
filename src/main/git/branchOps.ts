// Rename and delete branches (local, and on the remote), with what a delete would lose.
import type { BranchDeleteInfo, DeletedBranch } from '../../shared/api'
import { git } from './exec'

function assertName(name: unknown): asserts name is string {
  if (typeof name !== 'string' || !name || name.startsWith('-') || /[\s\0~^:?*[\\]/.test(name)) {
    throw new Error(`Invalid branch name: ${String(name)}`)
  }
}

async function tip(repo: string, ref: string): Promise<string | null> {
  return (await git(['rev-parse', '--verify', '-q', `${ref}^{commit}`], repo, { okExitCodes: [0, 1] })).trim() || null
}

async function currentBranch(repo: string): Promise<string | null> {
  return (await git(['symbolic-ref', '--short', '-q', 'HEAD'], repo, { okExitCodes: [0, 1] })).trim() || null
}

async function upstreamOf(repo: string, name: string): Promise<string | null> {
  const out = await git(['for-each-ref', '--format=%(upstream:short)', `refs/heads/${name}`], repo)
  return out.trim() || null
}

/** Split `origin/feature/x` into remote and branch, using the configured remotes. */
async function splitRemote(repo: string, name: string): Promise<{ remote: string; branch: string }> {
  const remotes = (await git(['remote'], repo)).split('\n').filter(Boolean)
  const remote = remotes.filter((r) => name.startsWith(`${r}/`)).sort((a, b) => b.length - a.length)[0]
  if (!remote) throw new Error(`${name} does not belong to a configured remote`)
  if (name.slice(remote.length + 1) === 'HEAD') throw new Error(`${name} is the remote's default-branch pointer, not a branch`)
  return { remote, branch: name.slice(remote.length + 1) }
}

export async function renameBranch(repo: string, oldName: string, newName: string, unsetUpstream: boolean): Promise<void> {
  assertName(oldName)
  assertName(newName)
  if (oldName === newName) return
  await git(['check-ref-format', '--branch', newName], repo).catch(() => {
    throw new Error(`"${newName}" is not a valid branch name`)
  })
  if (!(await tip(repo, `refs/heads/${oldName}`))) throw new Error(`There is no local branch named ${oldName}`)
  if (await tip(repo, `refs/heads/${newName}`)) throw new Error(`A branch named ${newName} already exists`)
  await git(['branch', '-m', oldName, newName], repo)
  // The upstream still names the old remote branch; a later push would go there (or be refused).
  if (unsetUpstream && (await upstreamOf(repo, newName))) await git(['branch', '--unset-upstream', newName], repo)
}

/** What deleting a branch would do. `name` is `feature` (local) or `origin/feature` (remote). */
export async function deleteInfo(repo: string, name: string, remote: boolean): Promise<BranchDeleteInfo> {
  assertName(name)
  const ref = remote ? `refs/remotes/${name}` : `refs/heads/${name}`
  const sha = await tip(repo, ref)
  if (!sha) throw new Error(`Branch ${name} was not found`)
  // Commits that only this branch has: no other branch, remote branch, tag or HEAD contains them.
  // (Stashes don't count: a stash is not a place anyone looks for commits.)
  const only = (
    await git(['rev-list', '--count', ref, '--not', `--exclude=${ref}`, '--exclude=refs/stash', '--all'], repo)
  ).trim()
  const upstream = remote ? null : await upstreamOf(repo, name)
  return {
    name,
    remote,
    sha,
    current: !remote && (await currentBranch(repo)) === name,
    uniqueCommits: Number(only) || 0,
    upstream,
    upstreamExists: upstream ? !!(await tip(repo, `refs/remotes/${upstream}`)) : false,
    remoteName: remote ? (await splitRemote(repo, name)).remote : null
  }
}

/**
 * Delete a local branch; optionally its upstream branch on the remote too. `expectedSha` is the
 * tip the user saw: if the branch moved since, nothing is deleted.
 */
export async function deleteBranch(
  repo: string,
  name: string,
  opts: { force: boolean; deleteUpstream: boolean; expectedSha: string }
): Promise<DeletedBranch> {
  const info = await deleteInfo(repo, name, false)
  if (info.current) throw new Error(`${name} is checked out. Switch to another branch first.`)
  if (info.sha !== opts?.expectedSha) throw new Error(`${name} has moved since you opened this. Nothing was deleted: try again.`)
  if (info.uniqueCommits > 0 && !opts.force) {
    throw new Error(`${name} has ${info.uniqueCommits} commit(s) that no other branch has. Confirm to delete it anyway.`)
  }

  // Remote first: if the push fails (offline, no permission), the local branch is still there.
  let deletedUpstream: string | null = null
  if (opts.deleteUpstream && info.upstream && info.upstreamExists) {
    await deleteRemote(repo, info.upstream)
    deletedUpstream = info.upstream
  }
  // -D: the unique-commit check above is stricter than -d's "merged into upstream or HEAD".
  await git(['branch', '-D', name], repo)
  return { name, sha: info.sha, upstream: info.upstream, deletedUpstream }
}

async function deleteRemote(repo: string, remoteBranch: string): Promise<void> {
  const { remote, branch } = await splitRemote(repo, remoteBranch)
  await git(['push', remote, '--delete', `refs/heads/${branch}`], repo)
}

/** Delete `origin/feature` on the remote. */
export async function deleteRemoteBranch(repo: string, name: string, expectedSha: string): Promise<void> {
  const info = await deleteInfo(repo, name, true)
  if (info.sha !== expectedSha) throw new Error(`${name} has moved since you opened this. Nothing was deleted: fetch and try again.`)
  await deleteRemote(repo, name)
}

/** Undo a local delete: recreate the branch at its old tip, with its old upstream if that still exists. */
export async function restoreBranch(repo: string, name: string, sha: string, upstream: string | null): Promise<void> {
  assertName(name)
  if (typeof sha !== 'string' || !/^[0-9a-f]{40,64}$/.test(sha)) throw new Error('Invalid commit id')
  if (await tip(repo, `refs/heads/${name}`)) throw new Error(`A branch named ${name} already exists`)
  await git(['branch', name, sha], repo)
  if (upstream && (await tip(repo, `refs/remotes/${upstream}`))) {
    await git(['branch', `--set-upstream-to=${upstream}`, name], repo)
  }
}
