// Managing a repository's remotes: listing their settings, adding, editing and removing them,
// fetching one, pulling from or pushing to a chosen one, and changing a branch's upstream.
// Names, URLs and branch names come from the UI: each is checked, and passed after `--` so it
// can't be read as an option. No Electron import.
import type { PushToResult, RemoteCheck, RemoteRequest, RemoteTags } from '../../shared/api'
import { explainPushError, gitWithProgress, status, type OnProgress } from './commands'
import { git } from './exec'
import { FETCH_PHASES, PULL_PHASES, PUSH_PHASES } from './progress'

/** A remote's settings as Git's config has them (the hosted repository is added by hosting/publish.ts). */
export interface RemoteConfig {
  name: string
  url: string
  pushUrl: string | null
  tags: RemoteTags
  branches: string[] | null
  customFetch: boolean
  pushDefault: boolean
}

/** Every remote in config order, with its URLs, tag option, fetched branches and whether Push goes there. */
export async function listRemotes(repo: string): Promise<RemoteConfig[]> {
  const out = await git(['config', '-z', '--get-regexp', '^remote\\.'], repo, { okExitCodes: [0, 1] })
  const byName = new Map<string, { url: string | null; pushUrl: string | null; tagOpt: string | null; fetch: string[] }>()
  let pushDefault: string | null = null
  // -z: each entry is "key\nvalue\0", so values (URLs) may contain anything.
  for (const entry of out.split('\0')) {
    if (!entry) continue
    const nl = entry.indexOf('\n')
    const key = nl < 0 ? entry : entry.slice(0, nl)
    const value = nl < 0 ? '' : entry.slice(nl + 1)
    const rest = key.slice('remote.'.length)
    const dot = rest.lastIndexOf('.')
    if (dot < 0) {
      if (rest === 'pushdefault') pushDefault = value
      continue
    }
    const name = rest.slice(0, dot)
    const variable = rest.slice(dot + 1)
    if (!byName.has(name)) byName.set(name, { url: null, pushUrl: null, tagOpt: null, fetch: [] })
    const r = byName.get(name)!
    if (variable === 'url' && r.url === null) r.url = value
    else if (variable === 'pushurl' && r.pushUrl === null) r.pushUrl = value
    else if (variable === 'tagopt') r.tagOpt = value
    else if (variable === 'fetch') r.fetch.push(value)
  }
  const list: RemoteConfig[] = []
  for (const [name, r] of byName) {
    // A section without a URL (only settings left over) is not a remote Git can use.
    if (r.url === null) continue
    const { branches, custom } = fetchedBranches(name, r.fetch)
    list.push({
      name,
      url: r.url,
      pushUrl: r.pushUrl !== null && r.pushUrl !== r.url ? r.pushUrl : null,
      tags: r.tagOpt === '--tags' ? 'all' : r.tagOpt === '--no-tags' ? 'none' : 'default',
      branches,
      customFetch: custom,
      pushDefault: pushDefault === name
    })
  }
  return list
}

/** Which branches the fetch refspecs bring in: null for all; custom when they do something else. */
export function fetchedBranches(name: string, refspecs: string[]): { branches: string[] | null; custom: boolean } {
  if (refspecs.length === 0) return { branches: null, custom: true }
  const branches: string[] = []
  for (const spec of refspecs) {
    const m = /^\+refs\/heads\/(.+):refs\/remotes\/(.+)$/.exec(spec)
    if (!m || m[2] !== `${name}/${m[1]}`) return { branches: null, custom: true }
    if (m[1] === '*') return refspecs.length === 1 ? { branches: null, custom: false } : { branches: null, custom: true }
    branches.push(m[1])
  }
  return { branches, custom: false }
}

/** A remote name Git accepts, not read as an option. */
export async function checkRemoteName(repo: string, name: unknown): Promise<string> {
  if (typeof name !== 'string' || !name.trim()) throw new Error('Give the remote a name.')
  if (name !== name.trim() || /\s/.test(name)) throw new Error('A remote name can’t contain spaces.')
  if (name.startsWith('-')) throw new Error('A remote name can’t start with “-”.')
  if (name.length > 100) throw new Error('That remote name is too long.')
  const valid = await refFormatOk(repo, `refs/remotes/${name}/x`)
  if (!valid) throw new Error(`“${name}” isn’t a valid remote name. Use letters, digits, “-”, “_” or “.”, without “..”.`)
  return name
}

async function refFormatOk(repo: string, ref: string, pattern = false): Promise<boolean> {
  try {
    await git(['check-ref-format', ...(pattern ? ['--refspec-pattern'] : []), ref], repo)
    return true
  } catch {
    return false
  }
}

/** A URL or path to a repository, not an option and not a transport that runs commands. */
export function checkRemoteUrl(url: unknown, what = 'URL'): string {
  if (typeof url !== 'string' || !url.trim()) throw new Error(`Enter the remote’s ${what}.`)
  const u = url.trim()
  if (u.startsWith('-')) throw new Error(`A ${what} can’t start with “-”.`)
  // eslint-disable-next-line no-control-regex
  if (/[\0-\x1f\x7f]/.test(u)) throw new Error(`The ${what} contains a line break or another control character.`)
  if (/^(ext|fd)::/i.test(u)) throw new Error(`DiffStation doesn’t use “${u.split('::')[0]}::” remotes: they run commands.`)
  return u
}

/** Branch names or patterns (feature/*) to fetch. */
async function checkBranchList(repo: string, branches: unknown): Promise<string[] | null> {
  if (branches === null) return null
  if (!Array.isArray(branches) || branches.some((b) => typeof b !== 'string')) throw new Error('Invalid branch list')
  const list = [...new Set((branches as string[]).map((b) => b.trim()).filter(Boolean))]
  if (list.length === 0) throw new Error('Name at least one branch to fetch, or choose all branches.')
  for (const b of list) {
    if (b.startsWith('-') || !(await refFormatOk(repo, `refs/heads/${b}`, true))) throw new Error(`“${b}” isn’t a valid branch name or pattern.`)
  }
  return list
}

function checkTags(tags: unknown): RemoteTags {
  if (tags === 'default' || tags === 'all' || tags === 'none') return tags
  throw new Error('Invalid tag option')
}

/** A remote that exists, by name. */
async function existing(repo: string, name: unknown): Promise<RemoteConfig> {
  const found = (await listRemotes(repo)).find((r) => r.name === name)
  if (!found) throw new Error(`There is no remote named “${String(name)}”.`)
  return found
}

/** Connect to a URL without adding it: how many branches it has and its default branch. */
export async function checkRemote(repo: string, url: unknown): Promise<RemoteCheck> {
  let u: string
  try {
    u = checkRemoteUrl(url)
  } catch (e) {
    return { ok: false, branches: 0, defaultBranch: null, error: e instanceof Error ? e.message : String(e) }
  }
  let timer: ReturnType<typeof setTimeout> | null = null
  let timedOut = false
  try {
    const out = await git(['ls-remote', '--symref', '--', u, 'HEAD', 'refs/heads/*'], repo, {
      processCallback: (child) => {
        timer = setTimeout(() => {
          timedOut = true
          child.kill()
        }, 30_000)
      }
    })
    const lines = out.split('\n').filter(Boolean)
    const head = lines.map((l) => /^ref: refs\/heads\/(.+)\tHEAD$/.exec(l)).find(Boolean)
    return {
      ok: true,
      branches: lines.filter((l) => /\trefs\/heads\//.test(l)).length,
      defaultBranch: head ? head[1] : null,
      error: null
    }
  } catch (e) {
    const error = timedOut ? 'No answer within 30 seconds.' : e instanceof Error ? e.message : String(e)
    return { ok: false, branches: 0, defaultBranch: null, error }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export async function fetchRemote(repo: string, onProgress: OnProgress | undefined, name: string): Promise<void> {
  const r = await existing(repo, name)
  await gitWithProgress(['fetch', '--progress', '--prune', '--', r.name], repo, FETCH_PHASES, onProgress)
}

/** Add a remote; with `fetch`, fetch it too. A failed fetch keeps the remote and is reported. */
export async function addRemote(
  repo: string,
  onProgress: OnProgress | undefined,
  req: RemoteRequest,
  fetch: boolean
): Promise<{ fetchError: string | null }> {
  if (!req || typeof req !== 'object') throw new Error('Invalid remote')
  const name = await checkRemoteName(repo, req.name)
  const url = checkRemoteUrl(req.url)
  const pushUrl = req.pushUrl?.trim() ? checkRemoteUrl(req.pushUrl, 'push URL') : null
  const tags = checkTags(req.tags)
  const branches = await checkBranchList(repo, req.branches)
  if ((await listRemotes(repo)).some((r) => r.name === name)) throw new Error(`There is a remote named “${name}” already.`)
  if ((await git(['for-each-ref', '--count=1', `refs/remotes/${name}/`], repo)).trim()) {
    throw new Error(`There are remote branches under “${name}/” already (left by an earlier remote). Choose another name.`)
  }

  await git(
    [
      'remote',
      'add',
      ...(branches ?? []).flatMap((b) => ['-t', b]),
      ...(tags === 'all' ? ['--tags'] : tags === 'none' ? ['--no-tags'] : []),
      '--',
      name,
      url
    ],
    repo
  )
  if (pushUrl && pushUrl !== url) await git(['config', '--', `remote.${name}.pushurl`, pushUrl], repo)
  if (!fetch) return { fetchError: null }
  try {
    await fetchRemote(repo, onProgress, name)
    return { fetchError: null }
  } catch (e) {
    return { fetchError: e instanceof Error ? e.message : String(e) }
  }
}

/** Change a remote's name, URLs, tag option or fetched branches; only what differs is written. */
export async function editRemote(repo: string, name: string, req: RemoteRequest): Promise<void> {
  if (!req || typeof req !== 'object') throw new Error('Invalid remote')
  const current = await existing(repo, name)
  const newName = await checkRemoteName(repo, req.name)
  const url = checkRemoteUrl(req.url)
  const pushUrl = req.pushUrl?.trim() ? checkRemoteUrl(req.pushUrl, 'push URL') : null
  const tags = checkTags(req.tags)
  const branches = await checkBranchList(repo, req.branches)

  let at = current.name
  if (newName !== current.name) {
    if ((await listRemotes(repo)).some((r) => r.name === newName)) throw new Error(`There is a remote named “${newName}” already.`)
    // Also moves its remote branches, the upstreams that use it and remote.pushDefault.
    await git(['remote', 'rename', '--', current.name, newName], repo)
    at = newName
  }
  if (url !== current.url) await git(['remote', 'set-url', '--', at, url], repo)
  const wantPush = pushUrl && pushUrl !== url ? pushUrl : null
  if (wantPush !== current.pushUrl) {
    await git(['config', '--unset-all', `remote.${at}.pushurl`], repo, { okExitCodes: [0, 5] })
    if (wantPush) await git(['config', '--', `remote.${at}.pushurl`, wantPush], repo)
  }
  if (tags !== current.tags) {
    if (tags === 'default') await git(['config', '--unset-all', `remote.${at}.tagopt`], repo, { okExitCodes: [0, 5] })
    else await git(['config', '--', `remote.${at}.tagOpt`, tags === 'all' ? '--tags' : '--no-tags'], repo)
  }
  const same = branches === null ? current.branches === null : current.branches !== null && branches.join('\n') === current.branches.join('\n')
  // Fetch settings DiffStation doesn't understand stay as they are unless a list of branches is chosen.
  if (!same && !(current.customFetch && branches === null)) {
    await git(['remote', 'set-branches', '--', at, ...(branches ?? ['*'])], repo)
  }
}

/** Remove a remote: its remote branches go, and branches that tracked it stop tracking (as Git does). */
export async function removeRemote(repo: string, name: string): Promise<void> {
  const r = await existing(repo, name)
  await git(['remote', 'remove', '--', r.name], repo)
}

/** Where Push goes for every branch (remote.pushDefault), or null for each branch's upstream. */
export async function setPushDefault(repo: string, name: string | null): Promise<void> {
  if (name === null) {
    await git(['config', '--unset-all', 'remote.pushDefault'], repo, { okExitCodes: [0, 5] })
    return
  }
  const r = await existing(repo, name)
  await git(['config', '--', 'remote.pushDefault', r.name], repo)
}

async function checkBranchName(repo: string, branch: unknown, what = 'branch'): Promise<string> {
  if (typeof branch !== 'string' || !branch || branch.startsWith('-') || !(await refFormatOk(repo, `refs/heads/${branch}`))) {
    throw new Error(`“${String(branch)}” isn’t a valid ${what} name.`)
  }
  return branch
}

/** Pull one remote branch into the current branch, once, whatever the branch tracks. */
export async function pullFrom(repo: string, onProgress: OnProgress | undefined, remote: string, branch: string): Promise<void> {
  const r = await existing(repo, remote)
  const b = await checkBranchName(repo, branch)
  const rebase = await git(['config', '--get', 'pull.rebase'], repo, { okExitCodes: [0, 1] })
  await gitWithProgress(['pull', '--progress', ...(rebase.trim() ? [] : ['--no-rebase']), '--', r.name, b], repo, PULL_PHASES, onProgress)
}

/**
 * Push the current branch to each of `remotes` as `remoteBranch`. With one remote, an error is
 * thrown; with several, each one's result is returned so one failure doesn't stop the rest.
 * The branch's upstream becomes the remote's branch when `setUpstream`, or when it has none yet.
 */
export async function pushTo(
  repo: string,
  onProgress: OnProgress | undefined,
  remotes: string[],
  remoteBranch: string,
  setUpstream: boolean
): Promise<PushToResult[]> {
  const { branch } = await status(repo)
  if (!branch.head) throw new Error('Cannot push: HEAD is detached. Check out a branch first.')
  if (!Array.isArray(remotes) || remotes.length === 0) throw new Error('Choose a remote to push to.')
  const all = await listRemotes(repo)
  const targets = [...new Set(remotes)].map((name) => {
    const found = all.find((r) => r.name === name)
    if (!found) throw new Error(`There is no remote named “${String(name)}”.`)
    return found.name
  })
  const to = await checkBranchName(repo, remoteBranch, 'remote branch')
  const upstream = targets.length === 1 && (setUpstream || !branch.upstream)
  const results: PushToResult[] = []
  for (const remote of targets) {
    try {
      await gitWithProgress(
        ['push', '--progress', ...(upstream ? ['--set-upstream'] : []), '--', remote, `refs/heads/${branch.head}:refs/heads/${to}`],
        repo,
        PUSH_PHASES,
        onProgress
      )
      results.push({ remote, error: null })
    } catch (e) {
      if (targets.length === 1) throw explainPushError(e)
      const explained = explainPushError(e)
      results.push({ remote, error: explained instanceof Error ? explained.message : String(explained) })
    }
  }
  return results
}

/** Make a local branch track a remote branch (`origin/main`), or nothing when null. */
export async function setUpstream(repo: string, branch: string, upstream: string | null): Promise<void> {
  const b = await checkBranchName(repo, branch)
  const exists = await git(['rev-parse', '--verify', '-q', `refs/heads/${b}`], repo, { okExitCodes: [0, 1] })
  if (!exists.trim()) throw new Error(`There is no branch named “${b}”.`)
  if (upstream === null) {
    await git(['branch', '--unset-upstream', '--', b], repo, { okExitCodes: [0, 128] })
    return
  }
  if (typeof upstream !== 'string' || upstream.startsWith('-') || !(await refFormatOk(repo, `refs/remotes/${upstream}`))) {
    throw new Error('Invalid remote branch')
  }
  const there = await git(['rev-parse', '--verify', '-q', `refs/remotes/${upstream}`], repo, { okExitCodes: [0, 1] })
  if (!there.trim()) throw new Error(`There is no remote branch ${upstream}: fetch first.`)
  await git(['branch', `--set-upstream-to=refs/remotes/${upstream}`, '--', b], repo)
}
