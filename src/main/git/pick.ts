// Cherry-pick and revert one commit onto the current branch.
import type { PickResult } from '../../shared/api'
import { status } from './commands'
import { abortOperation, currentOperation } from './conflicts'
import { git, GitError } from './exec'
import { identityInfo } from './identity'

type Kind = 'cherry-pick' | 'revert'

/** Is the commit part of the current branch's history? (rev-list prints it only if it is not.) */
async function isAncestor(repo: string, sha: string): Promise<boolean> {
  return (await git(['rev-list', '-n1', sha, '--not', 'HEAD'], repo)).trim() === ''
}

async function run(repo: string, kind: Kind, sha: unknown): Promise<PickResult> {
  if (typeof sha !== 'string' || !/^[0-9a-f]{7,64}$/i.test(sha)) throw new Error('Invalid commit id')
  const commit = (await git(['rev-parse', '--verify', '-q', `${sha}^{commit}`], repo, { okExitCodes: [0, 1] })).trim()
  if (!commit) throw new Error(`Commit ${sha.slice(0, 7)} was not found`)

  const { branch, operation, files } = await status(repo)
  if (operation) throw new Error(`Finish or abort the ${operation.kind} in progress first.`)
  if (files.some((f) => f.conflicted)) throw new Error('Resolve the conflicted files first.')
  if (!branch.oid) throw new Error('This branch has no commits yet.')

  const onBranch = await isAncestor(repo, commit)
  if (kind === 'cherry-pick' && onBranch) {
    throw new Error(`Commit ${commit.slice(0, 7)} is already on the current branch, so there is nothing to cherry-pick.`)
  }
  if (kind === 'revert' && !onBranch) {
    throw new Error(`Commit ${commit.slice(0, 7)} is not on the current branch, so it cannot be reverted here.`)
  }

  // Without an identity Git applies the changes, then fails to commit and leaves the operation
  // half-done. Matches the UI's "missing identity" check, which opens the setup dialog.
  const { effective } = await identityInfo(repo)
  if (!effective.name || !effective.email) {
    throw new Error('Author identity unknown: set your name and email first.')
  }

  const parents = (await git(['rev-list', '--parents', '-n1', commit], repo)).trim().split(' ').length - 1
  // For a merge commit, take its changes relative to its first parent (the branch it was merged into).
  const args = kind === 'cherry-pick' ? ['cherry-pick'] : ['revert', '--no-edit']
  if (parents > 1) args.push('-m', '1')
  args.push(commit)

  try {
    await git(args, repo, { env: { GIT_EDITOR: ':' } })
    return 'done'
  } catch (e) {
    const after = await status(repo)
    if (after.files.some((f) => f.conflicted)) return 'conflicts'
    // Stopped without conflicts: an empty result (the change is already there), or a failed
    // commit. Either way undo it, so the branch is left as it was.
    if ((await currentOperation(repo))?.kind === kind) {
      await abortOperation(repo)
      if (/is now empty|nothing to commit/i.test(String(e))) return 'empty'
      throw e
    }
    // An empty revert stops earlier: "nothing to commit" on stdout only, no operation in
    // progress, and HEAD where it was.
    const head = (await git(['rev-parse', 'HEAD'], repo)).trim()
    if (e instanceof GitError && head === branch.oid && /nothing (added )?to commit/i.test(e.stdout)) return 'empty'
    throw e
  }
}

export const cherryPick = (repo: string, sha: string) => run(repo, 'cherry-pick', sha)
export const revert = (repo: string, sha: string) => run(repo, 'revert', sha)
