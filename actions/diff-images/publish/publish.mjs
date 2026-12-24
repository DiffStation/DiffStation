// Posts the pictures "DiffStation diff images" made on its pull request: keeps them on the
// diffstation-diff-images branch and adds (or updates) one comment showing them.
//
// It runs on workflow_run, with write access, so nothing from the run it reads is trusted: the
// artifact was made from the pull request's files (maybe from a fork). The pull request it names
// must have that run's head commit, only PNG files with expected names are kept, and every text
// that goes in the comment is escaped. No code from the pull request runs here.
//
// Needs Node 20 or later (fetch), git and unzip, as GitHub's Ubuntu runners have.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ARTIFACT = 'diffstation-diff-images'
const BRANCH = 'diffstation-diff-images'
const MARKER = '<!-- diffstation:diff-images -->'
const COMMENT_MARKER = '<!-- diffstation:diff-images-comment -->'
const MAX_ZIP = 100 * 1024 * 1024
const MAX_PNG = 15 * 1024 * 1024
const MAX_FILES = 100
const KINDS = { kicad: 'KiCad', easyeda: 'EasyEDA', altium: 'Altium', dxf: 'DXF', drawio: 'draw.io', model: '3D model' }
const STATUS = { added: 'added', deleted: 'deleted', modified: 'changed' }

const env = (name) => {
  const v = process.env[name]
  if (!v) throw new Error(`${name} is not set`)
  return v
}
const token = env('GITHUB_TOKEN')
const repo = env('GITHUB_REPOSITORY')
const api = process.env.GITHUB_API_URL || 'https://api.github.com'
const server = process.env.GITHUB_SERVER_URL || 'https://github.com'
const event = JSON.parse(readFileSync(env('GITHUB_EVENT_PATH'), 'utf8'))
const run = event.workflow_run
if (!run) throw new Error('Run this on workflow_run')

const log = (...a) => console.log(...a)
const SHA = /^[0-9a-f]{40}$/

async function call(path, init = {}) {
  const res = await fetch(path.startsWith('http') ? path : `${api}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(init.headers ?? {}) }
  })
  if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${init.method ?? 'GET'} ${path}: ${(await res.text()).slice(0, 300)}`)
  return res
}
const json = async (path, init) => (await call(path, init)).json()

// ------------------------------------------------------------------ the artifact

async function download() {
  const { artifacts } = await json(`/repos/${repo}/actions/runs/${run.id}/artifacts?per_page=100`)
  const a = artifacts.find((x) => x.name === ARTIFACT && !x.expired)
  if (!a) return null
  if (a.size_in_bytes > MAX_ZIP) throw new Error(`The pictures are too large (${a.size_in_bytes} bytes)`)
  const zip = Buffer.from(await (await call(a.archive_download_url)).arrayBuffer())
  if (zip.length > MAX_ZIP) throw new Error('The pictures are too large')
  const dir = mkdtempSync(join(tmpdir(), 'diffstation-in-'))
  writeFileSync(join(dir, 'in.zip'), zip)
  // Only flat names we expect: no folders, nothing else.
  const names = execFileSync('unzip', ['-Z1', join(dir, 'in.zip')], { encoding: 'utf8' }).split('\n').filter(Boolean)
  const allowed = (n) => n === 'manifest.json' || n === 'pull-request.json' || /^\d{2,3}\.png$/.test(n)
  const bad = names.filter((n) => !allowed(n))
  if (bad.length) throw new Error(`Unexpected files in the pictures: ${bad.slice(0, 5).join(', ')}`)
  if (names.length > MAX_FILES + 2) throw new Error('Too many files in the pictures')
  const out = join(dir, 'out')
  mkdirSync(out)
  execFileSync('unzip', ['-qq', '-o', join(dir, 'in.zip'), '-d', out])
  return out
}

function readManifest(dir) {
  const pull = JSON.parse(readFileSync(join(dir, 'pull-request.json'), 'utf8'))
  const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))
  if (!Number.isSafeInteger(pull.number) || pull.number <= 0) throw new Error('No pull request number')
  if (m.version !== 1 || !Array.isArray(m.files) || m.files.length > MAX_FILES) throw new Error('Unexpected manifest')
  const files = m.files.map((f) => {
    if (typeof f.path !== 'string' || !f.path || f.path.length > 500) throw new Error('Unexpected file path')
    if (!(f.kind in KINDS) || !(f.status in STATUS)) throw new Error('Unexpected file kind')
    let image = null
    if (f.image !== null) {
      if (typeof f.image !== 'string' || !/^\d{2,3}\.png$/.test(f.image)) throw new Error('Unexpected picture name')
      const p = join(dir, f.image)
      if (!existsSync(p) || statSync(p).size > MAX_PNG) throw new Error(`Picture ${f.image} is missing or too large`)
      const sig = readFileSync(p).subarray(0, 8)
      if (!sig.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) throw new Error(`${f.image} is not a PNG`)
      image = f.image
    }
    return { path: f.path, kind: f.kind, status: f.status, image }
  })
  return { number: pull.number, files }
}

// ------------------------------------------------------------------ the branch

/** Commits the pictures to the diffstation-diff-images branch; returns the new commit. */
function keep(dir, pr, head, files) {
  const work = mkdtempSync(join(tmpdir(), 'diffstation-branch-'))
  const auth = Buffer.from(`x-access-token:${token}`).toString('base64')
  // The token goes to git in the environment, never on a command line.
  const gitEnv = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `http.${server}/.extraheader`,
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${auth}`,
    GIT_AUTHOR_NAME: 'github-actions[bot]',
    GIT_AUTHOR_EMAIL: '41898233+github-actions[bot]@users.noreply.github.com',
    GIT_COMMITTER_NAME: 'github-actions[bot]',
    GIT_COMMITTER_EMAIL: '41898233+github-actions[bot]@users.noreply.github.com'
  }
  const remote = process.env.DIFFSTATION_PUBLISH_REMOTE || `${server}/${repo}.git`
  const git = (...args) => execFileSync('git', args, { cwd: work, env: gitEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  git('init', '-q')
  git('remote', 'add', 'origin', remote)

  for (let attempt = 1; ; attempt++) {
    let exists = true
    try {
      git('fetch', '-q', '--depth', '1', 'origin', `refs/heads/${BRANCH}`)
    } catch {
      exists = false
    }
    if (exists) git('checkout', '-q', '-B', BRANCH, 'FETCH_HEAD')
    else git('checkout', '-q', '--orphan', BRANCH)

    writeFileSync(
      join(work, 'README.md'),
      '# Diff images\n\nPictures of the drawings and models pull requests change, made by the DiffStation diff images workflow and shown in its comments. One folder per pull request; older pictures stay in this branch’s history, so older comments still show them.\n'
    )
    // One folder per pull request, with the pictures of its newest head only.
    const folder = join(work, `pr-${pr}`)
    rmSync(folder, { recursive: true, force: true })
    mkdirSync(join(folder, head), { recursive: true })
    for (const f of files) if (f.image) writeFileSync(join(folder, head, f.image), readFileSync(join(dir, f.image)))
    git('add', '-A')
    if (git('status', '--porcelain')) git('commit', '-q', '-m', `Diff images for #${pr} at ${head.slice(0, 7)}`)
    const commit = git('rev-parse', 'HEAD')
    try {
      git('push', '-q', 'origin', `HEAD:refs/heads/${BRANCH}`)
      return commit
    } catch (e) {
      if (attempt >= 3) throw e
      log('Someone else pushed to the branch first: trying again.')
    }
  }
}

// ------------------------------------------------------------------ the comment

const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

function commentBody({ repo, server, pr, head, commit, files }) {
  const url = (name) => `${server}/${repo}/raw/${commit}/pr-${pr}/${head}/${name}`
  const shown = files.filter((f) => f.image)
  const lines = [
    COMMENT_MARKER,
    `### Drawings and models changed`,
    '',
    `As of ${head.slice(0, 7)}. Red: only before · green: only after · grey: unchanged. Made by [DiffStation](https://github.com/its-ahsanhabib/DiffStation).`,
    ''
  ]
  for (const f of files) {
    const title = `<code>${escapeHtml(f.path)}</code> · ${KINDS[f.kind]}, ${STATUS[f.status]}`
    if (!f.image) {
      lines.push(`- ${title} (no picture: more files changed than the workflow draws)`)
      continue
    }
    lines.push(
      `<details${shown.length <= 3 ? ' open' : ''}><summary>${title}</summary>`,
      '',
      `<img src="${escapeHtml(url(f.image))}" alt="${escapeHtml(f.path)}" width="100%">`,
      '',
      '</details>',
      ''
    )
  }
  return lines.join('\n')
}

async function comment(pr, body) {
  for (let page = 1; page <= 10; page++) {
    const list = await json(`/repos/${repo}/issues/${pr}/comments?per_page=100&page=${page}`)
    const mine = list.find((c) => c.user?.type === 'Bot' && typeof c.body === 'string' && c.body.startsWith(COMMENT_MARKER))
    if (mine) {
      await call(`/repos/${repo}/issues/comments/${mine.id}`, { method: 'PATCH', body: JSON.stringify({ body }) })
      return 'updated'
    }
    if (list.length < 100) break
  }
  await call(`/repos/${repo}/issues/${pr}/comments`, { method: 'POST', body: JSON.stringify({ body }) })
  return 'added'
}

// ------------------------------------------------------------------ main

async function main() {
  const head = run.head_sha
  if (!SHA.test(head)) throw new Error('The run has no head commit')
  const dir = await download()
  if (!dir) return log('No pictures in that run (no drawings or models changed, or no marker): nothing to post.')
  const { number, files } = readManifest(dir)

  // The pull request must be the one that run was for, and still want pictures.
  const pull = await json(`/repos/${repo}/pulls/${number}`)
  if (pull.head?.sha !== head) return log(`#${number} has moved on from ${head.slice(0, 7)}: a newer run will post its pictures.`)
  if (!(pull.body ?? '').includes(MARKER)) return log(`#${number} no longer asks for diff images.`)
  if (!files.length) return log('No drawings or models changed.')

  const commit = keep(dir, number, head, files)
  const how = await comment(number, commentBody({ repo, server, pr: number, head, commit, files }))
  log(`Comment ${how} on #${number} with ${files.filter((f) => f.image).length} picture(s).`)
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
