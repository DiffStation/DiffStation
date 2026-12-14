// The list of repositories the user has added, stored as JSON in the app's data folder.
// No Electron import: the browser preview server (src/web/server.ts) reuses this module.
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import type { RepoInfo } from '../shared/api'

let dataDir: string | null = null
let cache: RepoInfo[] | null = null

/** Set the folder repositories.json lives in. Must be called before any other function here. */
export function setDataDir(dir: string): void {
  dataDir = dir
  cache = null
}

function storeFile(): string {
  if (!dataDir) throw new Error('repos: setDataDir() was not called')
  return join(dataDir, 'repositories.json')
}

const samePath = (a: string, b: string) =>
  process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b

export async function listRepos(): Promise<RepoInfo[]> {
  if (cache) return cache
  try {
    const data = JSON.parse(await fs.readFile(storeFile(), 'utf8'))
    cache = Array.isArray(data.repos) ? data.repos : []
  } catch {
    cache = []
  }
  return cache!
}

async function save(): Promise<void> {
  await fs.mkdir(dataDir!, { recursive: true })
  await fs.writeFile(storeFile(), JSON.stringify({ version: 1, repos: cache }, null, 2))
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
