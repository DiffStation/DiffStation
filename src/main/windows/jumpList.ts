// The taskbar jump list (Windows): recently opened repositories, and Clone / Add tasks.
import type { JumpListCategory } from 'electron'
import type { RepoInfo } from '../../shared/api'
import { LAUNCH_FLAGS } from '../launch'

export const JUMP_LIST_SIZE = 8

/** One command-line argument, quoted the way Windows programs read them back. */
export function quoteArg(arg: string): string {
  if (arg && !/[\s"]/.test(arg)) return arg
  // Backslashes are literal except before a quote, where they must be doubled.
  return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`
}

export interface JumpListOptions {
  /** The program to start (DiffStation.exe, or electron.exe in development). */
  exe: string
  /** Arguments before ours (in development: the app's folder). */
  baseArgs: string[]
  /** Argument strings of entries the user removed from the list: Windows refuses them back. */
  removed: string[]
}

export function buildJumpList(repos: readonly RepoInfo[], opts: JumpListOptions): JumpListCategory[] {
  const args = (...a: string[]) => [...opts.baseArgs, ...a].map(quoteArg).join(' ')
  const recent = repos
    .filter((r) => r.openedAt)
    .sort((a, b) => (b.openedAt ?? 0) - (a.openedAt ?? 0))
    .map((r) => ({ repo: r, args: args(r.path) }))
    .filter((r) => !opts.removed.includes(r.args))
    .slice(0, JUMP_LIST_SIZE)
  const categories: JumpListCategory[] = []
  if (recent.length)
    categories.push({
      type: 'custom',
      name: 'Recent repositories',
      items: recent.map(({ repo, args }) => ({
        type: 'task',
        program: opts.exe,
        args,
        title: repo.name,
        description: repo.path,
        iconPath: opts.exe,
        iconIndex: 0
      }))
    })
  categories.push({
    type: 'tasks',
    items: [
      { type: 'task', program: opts.exe, args: args(LAUNCH_FLAGS.clone), title: 'Clone a repository…', description: 'Clone a repository from a URL or your accounts', iconPath: opts.exe, iconIndex: 0 },
      { type: 'task', program: opts.exe, args: args(LAUNCH_FLAGS.add), title: 'Add a local repository…', description: 'Add a repository that is already on this computer', iconPath: opts.exe, iconIndex: 0 }
    ]
  })
  return categories
}
