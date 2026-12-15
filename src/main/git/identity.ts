// The name and email Git records in commits (user.name / user.email).
import { homedir } from 'node:os'
import type { GitIdentity, IdentityInfo, IdentityScope } from '../../shared/api'
import { git } from './exec'

type Scope = '--global' | '--local' | null

async function get(cwd: string, key: string, scope: Scope): Promise<string | null> {
  const args = ['config', ...(scope ? [scope] : []), '--get', key]
  const value = (await git(args, cwd, { okExitCodes: [0, 1] })).trim()
  return value || null
}

async function read(cwd: string, scope: Scope): Promise<GitIdentity> {
  const [name, email] = await Promise.all([get(cwd, 'user.name', scope), get(cwd, 'user.email', scope)])
  return { name, email }
}

/** Global identity, and (for a repository) the identity Git will actually use there. */
export async function identityInfo(repoPath: string | null): Promise<IdentityInfo> {
  const global = await read(homedir(), '--global')
  if (!repoPath) return { effective: global, global, repo: null }
  const [effective, repo] = await Promise.all([read(repoPath, null), read(repoPath, '--local')])
  return { effective, global, repo }
}

/** Remove user.name / user.email from one repository's .git/config (exit code 5 = was not set). */
export async function clearRepoIdentity(repoPath: string): Promise<void> {
  for (const key of ['user.name', 'user.email']) {
    await git(['config', '--local', '--unset-all', key], repoPath, { okExitCodes: [0, 5] })
  }
}

export function validateIdentity(name: unknown, email: unknown): { name: string; email: string } {
  if (typeof name !== 'string' || !name.trim()) throw new Error('Enter your name')
  if (typeof email !== 'string' || !email.trim()) throw new Error('Enter your email address')
  // Git rejects names/emails containing these; newlines would corrupt the config file.
  if (/[<>\n\r]/.test(name)) throw new Error('The name cannot contain < > or line breaks')
  if (!/^[^\s<>@]+@[^\s<>@]+$/.test(email.trim())) throw new Error('Enter a valid email address, like you@example.com')
  return { name: name.trim(), email: email.trim() }
}

/** Write user.name / user.email globally (cwd unused) or into one repository's .git/config. */
export async function setIdentity(cwd: string, scope: IdentityScope, name: string, email: string): Promise<void> {
  const v = validateIdentity(name, email)
  const flag = scope === 'global' ? '--global' : '--local'
  await git(['config', flag, 'user.name', v.name], cwd)
  await git(['config', flag, 'user.email', v.email], cwd)
}
