// The list of repositories the user has added, stored as JSON in the app's data folder.
// No Electron import: the browser preview server (src/web/server.ts) reuses this module.
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { basename, resolve } from 'node:path'
import type { RepoInfo } from '../shared/api'
import { dataPath, writeDataFile } from './dataDir'

const FILE = 'repositories.json'
let cache: RepoInfo[] | null = null

const samePath = (a: string, b: string) =>
  process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b

export async function listRepos(): Promise<RepoInfo[]> {
  if (cache) return cache
  try {
    const data = JSON.parse(await fs.readFile(dataPath(FILE), 'utf8'))
    cache = Array.isArray(data.repos) ? data.repos : []
  } catch {
    cache = []
  }
  return cache!
}

const changeListeners = new Set<(repos: RepoInfo[]) => void>()

/** Called after every change to the list (added, removed, opened). */
export function onReposChanged(listener: (repos: RepoInfo[]) => void): () => void {
  changeListeners.add(listener)
  return () => changeListeners.delete(listener)
}

async function save(): Promise<void> {
  await writeDataFile(FILE, { version: 1, repos: cache })
  for (const listener of changeListeners) listener(cache ?? [])
}

/** Remember that the repository was just opened (most recent first in the jump list). */
export async function markOpened(id: string): Promise<void> {
  const repo = (await listRepos()).find((r) => r.id === id)
  if (!repo) return
  repo.openedAt = Date.now()
  await save()
}

export async function addRepo(path: string): Promise<RepoInfo> {
  const repos = await listRepos()
  const full = resolve(path)
  const existing = repos.find((r) => samePath(r.path, full))
  if (existing) return existing
  const repo: RepoInfo = { id: randomUUID(), name: basename(full), path: full }
  repos.push(repo)
  repos.sort((a, b) => a.name.localeCompare(b.name))
  await save()
  return repo
}

export async function removeRepo(id: string): Promise<void> {
  cache = (await listRepos()).filter((r) => r.id !== id)
  await save()
}

/** Look up a repository by id. The renderer can only act on repositories the user added. */
export async function getRepo(id: string): Promise<RepoInfo> {
  const repo = (await listRepos()).find((r) => r.id === id)
  if (!repo) throw new Error('Unknown repository')
  return repo
}
