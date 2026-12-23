// Interactive rebase of the current branch: reorder, reword, squash, fixup and drop commits.
//
// Git's own `rebase -i` does the work. We hand it a prepared todo list through GIT_SEQUENCE_EDITOR,
// so it never waits for an editor:
//  - squash and fixup both become `fixup` (combine, keep the first commit's message);
//  - a new message (reword, or the combined message of a squash) is set by an
//    `exec git commit --amend -F <file>` line after the commit's group.
// The todo and message files live in <git dir>/diffstation-rebase, so they outlast a stop for conflicts.
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import type {
  InteractiveRebasePlan,
  InteractiveRebasePreview,
  RebaseAction,
  RebaseResult,
  RebaseTodoCommit
} from '../../shared/api'
import { isCommitId, status } from './commands'
import { currentOperation } from './conflicts'
import { git, GitError } from './exec'
import { identityInfo } from './identity'

/** More than this is not something to edit by hand in a list. */
export const MAX_COMMITS = 300
const ACTIONS: readonly RebaseAction[] = ['pick', 'reword', 'squash', 'fixup', 'drop']
const FULL_SHA = /^[0-9a-f]{40,64}$/i

/** Quote for POSIX sh (Git runs the editor and `exec` lines with sh, also on Windows). */
const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

const rev = async (repo: string, spec: string) =>
  (await git(['rev-parse', '--verify', '-q', spec], repo, { okExitCodes: [0, 1] })).trim()

/** The commits in base..HEAD (or all of HEAD for base null), oldest first, and what blocks editing them. */
async function rangeInfo(repo: string, base: string | null): Promise<InteractiveRebasePreview> {
  const { branch, files, operation } = await status(repo)
  if (!branch.oid) throw new Error('This branch has no commits yet.')
  const range = base ? [`${base}..HEAD`] : ['HEAD']

  const total = Number((await git(['rev-list', '--count', ...range], repo)).trim()) || 0
  const merges = Number((await git(['rev-list', '--count', '--merges', ...range], repo)).trim()) || 0

  let commits: RebaseTodoCommit[] = []
  if (total <= MAX_COMMITS) {
    const out = await git(['log', '--reverse', '--format=%H%x1f%an%x1f%at%x1f%s%x1f%B%x1e', ...range], repo)
    commits = out
      .split('\x1e')
      .map((r) => r.replace(/^\n/, ''))
      .filter(Boolean)
      .map((r) => {
        const [sha, author, at, subject, message] = r.split('\x1f')
        return { sha, author, timestamp: Number(at) * 1000, subject, message: message.replace(/\s+$/, ''), pushed: false }
      })
  }

  // Commits the upstream already has: rewriting them needs a force push afterwards.
  if (branch.upstream && commits.length && (await rev(repo, `${branch.upstream}^{commit}`))) {
    const local = new Set((await git(['rev-list', ...range, `^${branch.upstream}`], repo)).split('\n').filter(Boolean))
    for (const c of commits) c.pushed = !local.has(c.sha)
  }

  let blocked: string | null = null
  if (operation) blocked = `Finish or abort the ${operation.kind} in progress first.`
  else if (files.some((f) => f.conflicted)) blocked = 'Resolve the conflicted files first.'
  else if (!branch.head) blocked = 'HEAD is detached: check out a branch to edit its history.'
  else if (total === 0) blocked = 'There are no commits to edit.'
  else if (total > MAX_COMMITS) blocked = `That is ${total} commits. Start from a newer commit (at most ${MAX_COMMITS}).`
  else if (merges > 0) {
    blocked =
      `${merges === 1 ? 'One of these commits is a merge' : `${merges} of these commits are merges`}. ` +
      'Editing history across merges is not supported: start from a commit after the last merge.'
  }

  return {
    branch: branch.head,
    head: branch.oid,
    base,
    commits,
    upstream: branch.upstream,
    changedFiles: files.filter((f) => f.worktree !== '?').length,
    blocked
  }
}

/** The current branch's commits from `from` (included) up to HEAD. */
export async function preview(repo: string, from: string): Promise<InteractiveRebasePreview> {
  if (!isCommitId(from)) throw new Error('Invalid commit id')
  const sha = await rev(repo, `${from}^{commit}`)
  if (!sha) throw new Error('That commit was not found.')
  // On the branch = the commit is its own merge base with HEAD.
  const isAncestor = (await git(['merge-base', sha, 'HEAD'], repo, { okExitCodes: [0, 1] })).trim() === sha
  if (!isAncestor) throw new Error('That commit is not on the current branch.')
  const parent = await rev(repo, `${sha}^`)
  return rangeInfo(repo, parent || null)
}

interface Group {
  lines: string[]
  /** The message to give the group's commit, if it changes. */
  message: string | null
}

/** Check the plan against the commits it edits, and turn it into todo lines plus message files. */
function buildTodo(p: InteractiveRebasePreview, plan: InteractiveRebasePlan): { groups: Group[]; changed: boolean } {
  const steps = plan.steps
  if (!Array.isArray(steps) || steps.length !== p.commits.length) {
    throw new Error('The commit list is out of date. Nothing was changed: open it again.')
  }
  const original = new Map(p.commits.map((c) => [c.sha, c]))
  const seen = new Set<string>()
  for (const s of steps) {
    if (!s || typeof s.sha !== 'string' || !FULL_SHA.test(s.sha) || !original.has(s.sha) || seen.has(s.sha)) {
      throw new Error('The commit list is out of date. Nothing was changed: open it again.')
    }
    if (!ACTIONS.includes(s.action)) throw new Error(`Unknown action: ${String(s.action)}`)
    if (s.message !== undefined && s.message !== null && typeof s.message !== 'string') throw new Error('Invalid message')
    seen.add(s.sha)
  }
  const kept = steps.filter((s) => s.action !== 'drop')
  if (kept.length === 0) throw new Error('Every commit would be dropped. To remove them all, use Reset instead.')
  if (kept[0].action === 'squash' || kept[0].action === 'fixup') {
    throw new Error(`The first kept commit cannot be combined into the one before it: ${original.get(kept[0].sha)!.subject}`)
  }

  const groups: Group[] = []
  let current: Group | null = null
  let squashed = false
  let leader: (typeof steps)[number] | null = null
  const close = () => {
    if (!current || !leader) return
    const msg = typeof leader.message === 'string' ? leader.message : null
    if (leader.action === 'reword' || squashed) {
      if (!msg || !msg.trim()) {
        throw new Error(`Enter a message for “${original.get(leader.sha)!.subject}”.`)
      }
    }
    // A message is applied only when it differs from what Git would produce anyway.
    if (msg && msg.trim() && (squashed || msg.trim() !== original.get(leader.sha)!.message.trim())) current.message = msg
  }
  for (const s of steps) {
    if (s.action === 'pick' || s.action === 'reword') {
      close()
      current = { lines: [`pick ${s.sha}`], message: null }
      groups.push(current)
      leader = s
      squashed = false
    } else if (s.action === 'drop') {
      groups.push({ lines: [`drop ${s.sha}`], message: null })
    } else {
      // squash / fixup: combined into the group's commit (always after a kept commit, checked above).
      current!.lines.push(`fixup ${s.sha}`)
      if (s.action === 'squash') squashed = true
    }
  }
  close()

  const changed =
    steps.some((s, i) => s.sha !== p.commits[i].sha || s.action !== 'pick') || groups.some((g) => g.message !== null)
  return { groups, changed }
}

export async function interactiveRebase(repo: string, plan: InteractiveRebasePlan): Promise<RebaseResult> {
  if (!plan || typeof plan !== 'object') throw new Error('Invalid plan')
  if (plan.base !== null && !(typeof plan.base === 'string' && FULL_SHA.test(plan.base))) throw new Error('Invalid base commit')
  const p = await rangeInfo(repo, plan.base)
  if (p.blocked) throw new Error(p.blocked)
  if (p.head !== plan.expectedHead) throw new Error('The branch has moved since you opened this. Nothing was changed: try again.')

  const { groups, changed } = buildTodo(p, plan)
  if (!changed) return { outcome: 'up-to-date', previous: p.head, autostashConflict: false }
  if (p.changedFiles > 0 && !plan.autostash) {
    throw new Error('You have uncommitted changes. Commit or stash them, or let the rebase stash them for you.')
  }
  const { effective } = await identityInfo(repo)
  if (!effective.name || !effective.email) throw new Error('Author identity unknown: set your name and email first.')

  // Write the todo list and the new messages where they survive a stop for conflicts.
  const gitDir = (await git(['rev-parse', '--absolute-git-dir'], repo)).trim()
  const dir = join(gitDir, 'diffstation-rebase')
  await fs.rm(dir, { recursive: true, force: true })
  await fs.mkdir(dir, { recursive: true })
  const lines: string[] = []
  let n = 0
  for (const g of groups) {
    lines.push(...g.lines)
    if (g.message !== null) {
      const file = join(dir, `message-${++n}.txt`).replace(/\\/g, '/')
      await fs.writeFile(file, g.message.replace(/\r\n/g, '\n').trim() + '\n')
      // --cleanup=whitespace: keep lines starting with # (the default would drop them as comments).
      lines.push(`exec git commit --amend --allow-empty --no-verify --cleanup=whitespace -F ${shq(file)}`)
    }
  }
  const todo = join(dir, 'todo').replace(/\\/g, '/')
  await fs.writeFile(todo, lines.join('\n') + '\n')
  // The "editor" copies our todo over Git's using only shell builtins (read, printf), so it works
  // wherever Git's sh does. Git runs it as: sh -c '<this> "$@"' <todo file to edit>.
  const sequenceEditor = `f() { while IFS= read -r l || [ -n "$l" ]; do printf '%s\\n' "$l"; done < ${shq(todo)} > "$1"; }; f`

  const stashTip = () => rev(repo, 'refs/stash')
  const stashBefore = plan.autostash ? await stashTip() : ''
  const leftInStash = async () => plan.autostash && (await stashTip()) !== stashBefore
  const args = [
    'rebase',
    '--interactive',
    plan.autostash ? '--autostash' : '--no-autostash',
    // Other branches pointing into the range stay where they are.
    '--no-update-refs',
    ...(plan.base ? [plan.base] : ['--root'])
  ]
  try {
    await git(args, repo, { env: { GIT_SEQUENCE_EDITOR: sequenceEditor, GIT_EDITOR: ':' } })
    await fs.rm(dir, { recursive: true, force: true })
    return { outcome: 'rebased', previous: p.head, autostashConflict: await leftInStash() }
  } catch (e) {
    // Stopped for conflicts (or a failed step): the operation banner takes it from here.
    if ((await currentOperation(repo))?.kind === 'rebase') return { outcome: 'conflicts', previous: p.head, autostashConflict: false }
    const text = e instanceof GitError ? e.stdout + e.stderr : String(e)
    if ((await leftInStash()) || /autostash resulted in conflicts/i.test(text)) {
      return { outcome: 'rebased', previous: p.head, autostashConflict: true }
    }
    throw e
  }
}
