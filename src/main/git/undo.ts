// Undo / redo: apply the steps the app recorded for an action, but only while the repository is
// still as the action left it. If something moved meanwhile (a commit in a terminal, another
// program), the step reports "stale" and changes nothing, so an old undo never throws work away.
import type { HeadState, UndoOutcome, UndoStep } from '../../shared/api'
import { deleteBranch, renameBranch, restoreBranch, setBranch } from './branchOps'
import { status } from './commands'
import { git } from './exec'
import { reset } from './reset'
import { deleteTag, restoreTag } from './tags'

const OID = /^[0-9a-f]{40}([0-9a-f]{24})?$/
const MAX_STEPS = 10

/** Stale: the repository is not in the state the step expects. Nothing was changed by it. */
class Stale extends Error {}

function assertOid(v: unknown): asserts v is string {
  if (typeof v !== 'string' || !OID.test(v)) throw new Error('Invalid commit id')
}

/** Branch and tag names: refused here if they could be read as options or revision syntax. */
function assertName(v: unknown): asserts v is string {
  if (typeof v !== 'string' || !v || v.length > 250 || v.startsWith('-') || /[\s\0~^:?*[\\]|\.\.|@\{/.test(v)) {
    throw new Error(`Invalid name: ${String(v)}`)
  }
}

const refOid = async (repo: string, ref: string) =>
  (await git(['rev-parse', '--verify', '-q', ref], repo, { okExitCodes: [0, 1] })).trim() || null

export async function headState(repo: string): Promise<HeadState> {
  const branch = (await git(['symbolic-ref', '-q', '--short', 'HEAD'], repo, { okExitCodes: [0, 1] })).trim() || null
  return { branch, oid: await refOid(repo, 'HEAD^{commit}') }
}

const describe = (h: HeadState) => (h.branch ? h.branch : `commit ${h.oid?.slice(0, 7) ?? '?'}`)

async function expectHead(repo: string, expect: HeadState, compareOid: boolean): Promise<void> {
  const now = await headState(repo)
  if (now.branch !== expect.branch) {
    throw new Stale(`you are now on ${describe(now)}, not ${describe(expect)}`)
  }
  if (compareOid && now.oid !== expect.oid) {
    const at = now.oid?.slice(0, 7) ?? 'no commit'
    throw new Stale(expect.branch ? `${expect.branch} has moved since (it is at ${at} now)` : `you are now on commit ${at}, not ${expect.oid?.slice(0, 7) ?? '?'}`)
  }
}

async function applyStep(repo: string, step: UndoStep): Promise<void> {
  switch (step?.kind) {
    case 'move': {
      // Move the current branch (or detached HEAD) from one commit to another.
      if (step.branch !== null) assertName(step.branch)
      assertOid(step.from)
      assertOid(step.to)
      if (!['soft', 'mixed', 'keep'].includes(step.mode)) throw new Error('Invalid mode')
      await expectHead(repo, { branch: step.branch, oid: step.from }, true)
      // --keep refuses (instead of overwriting) when files it would change have local edits.
      await reset(repo, step.to, step.mode, step.from)
      return
    }
    case 'switch': {
      const { expect, to } = step
      if (expect?.branch != null) assertName(expect.branch)
      if (expect?.oid != null) assertOid(expect.oid)
      if (to?.branch != null) assertName(to.branch)
      assertOid(to?.oid)
      // On a branch, where it points may change (a commit there is fine); detached, the commit must match.
      await expectHead(repo, { branch: expect.branch ?? null, oid: expect.oid ?? null }, expect.branch === null)
      if (to.branch) {
        if (!(await refOid(repo, `refs/heads/${to.branch}`))) throw new Stale(`the branch ${to.branch} no longer exists`)
        await git(['switch', to.branch], repo)
      } else {
        await git(['switch', '--detach', to.oid], repo)
      }
      return
    }
    case 'restoreBranch': {
      assertName(step.name)
      assertOid(step.sha)
      if (step.upstream !== null) assertName(step.upstream)
      if (await refOid(repo, `refs/heads/${step.name}`)) throw new Stale(`a branch named ${step.name} exists again`)
      await restoreBranch(repo, step.name, step.sha, step.upstream)
      return
    }
    case 'deleteBranch': {
      assertName(step.name)
      assertOid(step.sha)
      const at = await refOid(repo, `refs/heads/${step.name}`)
      if (!at) throw new Stale(`the branch ${step.name} no longer exists`)
      if (at !== step.sha) throw new Stale(`${step.name} has moved since (it is at ${at.slice(0, 7)} now)`)
      if ((await headState(repo)).branch === step.name) throw new Stale(`${step.name} is checked out`)
      await deleteBranch(repo, step.name, { force: true, deleteUpstream: false, expectedSha: step.sha })
      return
    }
    case 'setBranch': {
      assertName(step.name)
      assertOid(step.from)
      assertOid(step.to)
      const r = await setBranch(repo, step.name, step.from, step.to)
      if (r !== 'done') throw new Stale(r)
      return
    }
    case 'renameBranch': {
      assertName(step.from)
      assertName(step.to)
      if (step.setUpstream !== null) assertName(step.setUpstream)
      if (!(await refOid(repo, `refs/heads/${step.from}`))) throw new Stale(`the branch ${step.from} no longer exists`)
      if (await refOid(repo, `refs/heads/${step.to}`)) throw new Stale(`a branch named ${step.to} exists again`)
      await renameBranch(repo, step.from, step.to, step.unsetUpstream === true)
      // Undoing a rename that stopped tracking: track the old remote branch again, if it is still there.
      if (step.setUpstream && (await refOid(repo, `refs/remotes/${step.setUpstream}`))) {
        await git(['branch', `--set-upstream-to=${step.setUpstream}`, step.to], repo)
      }
      return
    }
    case 'deleteTag': {
      assertName(step.name)
      assertOid(step.oid)
      const at = await refOid(repo, `refs/tags/${step.name}`)
      if (!at) throw new Stale(`the tag ${step.name} no longer exists`)
      if (at !== step.oid) throw new Stale(`the tag ${step.name} was changed since`)
      await deleteTag(repo, step.name)
      return
    }
    case 'restoreTag': {
      assertName(step.name)
      assertOid(step.oid)
      if (await refOid(repo, `refs/tags/${step.name}`)) throw new Stale(`a tag named ${step.name} exists again`)
      await restoreTag(repo, { name: step.name, oid: step.oid })
      return
    }
    default:
      throw new Error('Invalid undo step')
  }
}

export async function applySteps(repo: string, steps: UndoStep[]): Promise<UndoOutcome> {
  if (!Array.isArray(steps) || steps.length === 0 || steps.length > MAX_STEPS) throw new Error('Invalid undo steps')
  const { operation, files } = await status(repo)
  if (operation) throw new Error(`Finish or abort the ${operation.kind} in progress first.`)
  if (files.some((f) => f.conflicted)) throw new Error('Resolve the conflicted files first.')
  for (const step of steps) {
    try {
      await applyStep(repo, step)
    } catch (e) {
      if (e instanceof Stale) return { done: false, stale: e.message }
      throw e
    }
  }
  return { done: true }
}
