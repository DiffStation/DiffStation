// Browser preview: serves the DiffStation UI at http://localhost:<port> and runs the same Git code
// as the desktop app behind a small JSON API. For development and demos; the real app is Electron.
//
//   npm run web            (PORT=5199 by default)
//
// GitHub features (pull requests, your repositories) need a token, since sign-in is desktop-only:
//   DIFFSTATION_GITHUB_TOKEN=<token> npm run web
// DIFFSTATION_GITHUB_API_URL points them at another API server (default https://api.github.com), e.g. a test double.
//
// Security: this server can run Git on your repositories, so it only listens on 127.0.0.1,
// checks the Host header (DNS rebinding), and requires same-origin requests carrying a custom
// `X-DiffStation` header, which another website cannot send without a CORS preflight we never grant.
import { pdfjsAssets } from '../build/pdfjsAssets'
import { setGitCredentials } from '../main/git/credentials'
import { gitServerSession, serverCredential, withSession, type GitServerSession } from '../main/git/servers'
import { loadSshKeys } from '../main/git/sshKeys'
import { setKicadOverride } from '../main/kicad'
import react from '@vitejs/plugin-react'
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { createServer as createViteServer } from 'vite'
import { API_METHODS, type AppApi, type GitHubAccount, type OperationProgress, type UpdateStatus } from '../shared/api'
import { createCore } from '../main/core'
import { setDataDir } from '../main/dataDir'
import { createGitHubClient, fetchAccount, GITHUB_API, verifyEnterpriseToken, type GitHubClient } from '../main/github/client'
import { GITHUB_HOST, setEnterpriseHost } from '../main/github/hosts'
import { listAllRepos } from '../main/github/repos'
import { isOtherKind, providerFor, verifyHostToken, type HostSession } from '../main/hosting/accounts'
import { setSignedInHosts } from '../main/hosting/hosts'
import * as repos from '../main/repos'
import { Launcher, parseLaunchArgs } from '../main/launch'
import { nodePtySpawner, scriptSpawner } from '../main/terminal/pty'
import { explorerMenuEnabled, setExplorerMenu, type RegRunner } from '../main/windows/explorerMenu'

const PORT = Number(process.env.PORT) || 5199
const ROOT = resolve(__dirname, '../..')
const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`])
const ALLOWED_ORIGINS = new Set([...ALLOWED_HOSTS].map((h) => `http://${h}`))

// DIFFSTATION_PREVIEW_DATA_DIR: another folder, e.g. for a second preview server running tests.
setDataDir(process.env.DIFFSTATION_PREVIEW_DATA_DIR?.trim() || join(homedir(), '.config', 'diffstation-web-preview'))
void loadSshKeys()
// DIFFSTATION_KICAD_CLI: use this kicad-cli (or 'none': no KiCad), e.g. in tests.
setKicadOverride(process.env.DIFFSTATION_KICAD_CLI ?? null)

const eventClients = new Set<ServerResponse>()

const previewUpdateStatus: UpdateStatus = {
  state: 'unsupported',
  currentVersion: process.env.npm_package_version ?? '',
  version: null,
  percent: null,
  reason: 'The browser preview doesn’t update itself: pull the source instead.',
  lastChecked: null
}

// GitHub with a token from the environment (there is no sign-in in the preview).
const githubToken = process.env.DIFFSTATION_GITHUB_TOKEN?.trim() || null
const githubApiBase = process.env.DIFFSTATION_GITHUB_API_URL?.trim() || GITHUB_API
let githubLogin = ''
// GitHub Enterprise Server: signed in from Settings (kept in memory only), or from the environment:
//   DIFFSTATION_GHE_SERVER=github.example.com DIFFSTATION_GHE_TOKEN=<token> npm run web
// DIFFSTATION_GHE_API_URL points it at another API address (e.g. a test double).
const gheApiBase = process.env.DIFFSTATION_GHE_API_URL?.trim() || undefined
let enterprise: { account: GitHubAccount; token: string } | null = null
const enterpriseReady = (async () => {
  const server = process.env.DIFFSTATION_GHE_SERVER?.trim()
  const token = process.env.DIFFSTATION_GHE_TOKEN?.trim()
  if (!server || !token) return
  try {
    await enterpriseSignIn(server, token)
  } catch (e) {
    console.error(`GitHub Enterprise sign-in from the environment failed: ${e instanceof Error ? e.message : e}`)
  }
})()
async function enterpriseSignIn(server: string, token: string): Promise<GitHubAccount> {
  const account = { ...(await verifyEnterpriseToken(server, token, (url, init) => fetch(url, init), gheApiBase)), remembered: false }
  enterprise = { account, token: String(token).trim() }
  setEnterpriseHost(account.host)
  return account
}

// GitLab, Gitea and Bitbucket: signed in from Settings (kept in memory only). DIFFSTATION_HOST_API_URL
// sends their API calls to another address instead of https://<host> (e.g. a test double).
const hostApiOrigin = process.env.DIFFSTATION_HOST_API_URL?.trim() || undefined
let hostSessions: HostSession[] = []
let serverSessions: GitServerSession[] = []
const fetchFn = (url: string, init: { method?: string; headers: Record<string, string>; body?: string }) => fetch(url, init)
const syncHosts = () => setSignedInHosts(hostSessions.map((h) => ({ host: h.account.host, kind: h.account.kind })))

const githubClient = (host: string = GITHUB_HOST): GitHubClient | null => {
  if (host === GITHUB_HOST) {
    return githubToken
      ? createGitHubClient({ token: githubToken, login: githubLogin, fetch: (url, init) => fetch(url, init), apiBase: githubApiBase })
      : null
  }
  if (enterprise && enterprise.account.host === host) {
    return createGitHubClient({ token: enterprise.token, login: enterprise.account.login, fetch: (url, init) => fetch(url, init), host, apiBase: gheApiBase })
  }
  return null
}
let githubAccountCache: Promise<GitHubAccount> | null = null
function githubAccount() {
  const client = githubClient()
  if (!client) return Promise.resolve(null)
  githubAccountCache ??= fetchAccount(client).then(
    (a) => {
      githubLogin = a.login
      return { ...a, remembered: false }
    },
    (e) => {
      githubAccountCache = null
      throw e
    }
  )
  return githubAccountCache
}

function run(command: string, args: string[]): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { stdio: 'ignore' })
    child.on('error', reject)
    child.on('exit', (code) => (code === 0 ? resolvePromise() : reject(new Error(`${command} exited with ${code}`))))
  })
}

const core = createCore({
  sendProgress(progress: OperationProgress) {
    const data = `data: ${JSON.stringify(progress)}\n\n`
    for (const client of eventClients) client.write(data)
  },
  sendRepoChanged(change) {
    // A named SSE event, so the page can tell it from progress updates.
    const data = `event: repo-changed\ndata: ${JSON.stringify(change)}\n\n`
    for (const client of eventClients) client.write(data)
  },
  githubClient,
  hostProvider(kind, host) {
    const s = hostSessions.find((x) => x.account.kind === kind && x.account.host === host)
    return s ? providerFor(s, fetchFn, hostApiOrigin) : null
  },
  sendTerminal(event) {
    const data = `event: terminal\ndata: ${JSON.stringify(event)}\n\n`
    for (const client of eventClients) client.write(data)
  },
  // DIFFSTATION_PREVIEW_PTY=script: util-linux's script(1) instead of node-pty (Linux, for testing).
  ptySpawner: () => (process.env.DIFFSTATION_PREVIEW_PTY === 'script' ? scriptSpawner : nodePtySpawner()),
  appVersion: () => (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string }).version,
  async trash(path) {
    if (process.platform !== 'linux') throw new Error('Moving files to the trash is only supported on Linux in the browser preview.')
    await run('gio', ['trash', '--', path])
  }
})

// Starting with a folder: DIFFSTATION_PREVIEW_OPEN=<folder> plays `DiffStation <folder>` (for testing).
const launcher = new Launcher(
  (path) => core.addRepoAt(path),
  (result) => {
    const data = `event: launch\ndata: ${JSON.stringify(result)}\n\n`
    for (const client of eventClients) client.write(data)
  }
)
if (process.env.DIFFSTATION_PREVIEW_OPEN) launcher.request(parseLaunchArgs(['diffstation', process.env.DIFFSTATION_PREVIEW_OPEN], process.cwd()))

// DIFFSTATION_PREVIEW_WINDOWS=1 pretends to be Windows with an in-memory registry, so the Windows
// settings can be tried here (for testing). The commands reg.exe would get are logged.
const pretendWindows = process.env.DIFFSTATION_PREVIEW_WINDOWS === '1'
const pretendRegistry = new Map<string, string>()
const regLog: string[][] = []
const pretendReg: RegRunner = async (args) => {
  regLog.push(args)
  const [op, key] = args
  const name = args.includes('/ve') ? '' : args[args.indexOf('/v') + 1]
  const id = `${key.toLowerCase()}|${name}`
  if (op === 'query') return pretendRegistry.has(id) ? 0 : 1
  if (op === 'add') return pretendRegistry.set(id, args[args.indexOf('/d') + 1]), 0
  if (op === 'delete') {
    const prefix = key.toLowerCase()
    const found = [...pretendRegistry.keys()].filter((k) => k.startsWith(prefix + '|') || k.startsWith(prefix + '\\'))
    found.forEach((k) => pretendRegistry.delete(k))
    return found.length ? 0 : 1
  }
  return 2
}
const previewIntegration = async () =>
  pretendWindows ? { supported: true, explorerMenu: await explorerMenuEnabled(pretendReg) } : { supported: false, explorerMenu: false }

/** Folders typed in the browser: allow ~ for the home folder. */
function folder(input: unknown): string {
  if (typeof input !== 'string' || !input.trim()) throw new Error('Enter a folder path')
  const p = input.trim()
  return resolve(p === '~' || p.startsWith('~/') ? join(homedir(), p.slice(1)) : p)
}

const desktopOnly = (what: string) => async (): Promise<never> => {
  throw new Error(`${what} is only available in the desktop app, not the browser preview.`)
}

// Same names as AppApi. The browser asks for folder paths itself, so the three
// folder-picking methods take the folder as an extra argument here.
const handlers: Record<keyof AppApi, (...args: never[]) => Promise<unknown>> = {
  ...core.handlers,
  addRepo: (dir: string) => core.addRepoAt(folder(dir)),
  initRepo: (dir: string) => core.initRepoAt(folder(dir)),
  cloneRepo: (url: string, parent: string) => core.cloneInto(url, folder(parent)),
  // The page asks for folder paths itself (webApi.ts), so this is never called.
  chooseFolder: async () => null,
  // The page saves and opens files itself (a download, a file input: webApi.ts), so these are never called.
  saveTextFile: async () => false,
  downloadTextFile: async () => '',
  showDownload: async () => undefined,
  openTextFile: async () => null,
  copyText: async () => undefined,
  async openInFileManager(repoId: string) {
    const repo = await repos.getRepo(repoId)
    const opener = process.platform === 'win32' ? 'explorer' : process.platform === 'darwin' ? 'open' : 'xdg-open'
    spawn(opener, [repo.path], { detached: true, stdio: 'ignore' }).unref()
  },
  githubAccount: async () => {
    // The github.com account (githubAccount() resolves null without a token).
    const a = await githubAccount()
    return a ? { ...a, host: GITHUB_HOST } : null
  },
  githubSignInStart: desktopOnly('GitHub sign-in'),
  githubSignInWait: desktopOnly('GitHub sign-in'),
  githubSignInCancel: async () => undefined,
  githubSignOut: async () => undefined,
  updateStatus: async () => previewUpdateStatus,
  checkForUpdates: async () => previewUpdateStatus,
  installUpdate: desktopOnly('Installing updates'),
  gpuStatus: async () => ({ accelerated: true, applies: false }),
  restartApp: desktopOnly('Restarting'),
  takeLaunchRequests: () => launcher.take(),
  windowsIntegration: previewIntegration,
  async setExplorerMenu(enabled: boolean) {
    if (!pretendWindows) throw new Error('The File Explorer menu is only on Windows.')
    if (typeof enabled !== 'boolean') throw new Error('Invalid setting')
    await setExplorerMenu(pretendReg, enabled, 'C:\\Program Files\\DiffStation\\DiffStation.exe', [])
    return previewIntegration()
  },
  enterpriseAccount: async () => {
    await enterpriseReady
    return enterprise?.account ?? null
  },
  enterpriseSignIn: (server: string, token: string) => enterpriseSignIn(server, token),
  async enterpriseSignOut() {
    enterprise = null
    setEnterpriseHost(null)
  },
  async githubRepos() {
    await enterpriseReady
    if (!githubClient() && !enterprise && !hostSessions.length) {
      throw new Error('Listing your repositories needs DIFFSTATION_GITHUB_TOKEN (or another account signed in from Settings) in the browser preview.')
    }
    return listAllRepos(
      [githubClient(), enterprise ? githubClient(enterprise.account.host) : null],
      hostSessions.map((h) => providerFor(h, fetchFn, hostApiOrigin))
    )
  },
  hostAccounts: async () => hostSessions.map((h) => h.account),
  async hostSignIn(request: Parameters<AppApi['hostSignIn']>[0]) {
    const session = await verifyHostToken(request, fetchFn, hostApiOrigin)
    hostSessions = [...hostSessions.filter((h) => h.account.host !== session.account.host), session]
    syncHosts()
    return session.account
  },
  gitServers: async () => serverSessions.map((s) => s.login),
  async gitServerAdd(request: Parameters<AppApi['gitServerAdd']>[0]) {
    // Kept in memory only: the preview has no secure storage.
    const session = gitServerSession(request, false)
    serverSessions = withSession(serverSessions, session)
    setGitCredentials('servers', serverSessions.map(serverCredential))
    return session.login
  },
  async gitServerRemove(url: string) {
    serverSessions = serverSessions.filter((s) => s.login.url !== url)
    setGitCredentials('servers', serverSessions.map(serverCredential))
  },
  async hostSignOut(kind: string, host: string) {
    if (!isOtherKind(kind)) return
    hostSessions = hostSessions.filter((h) => !(h.account.kind === kind && h.account.host === host))
    syncHosts()
  }
}

function isTrusted(req: IncomingMessage): boolean {
  if (!ALLOWED_HOSTS.has(req.headers.host ?? '')) return false
  const origin = req.headers.origin
  return origin === undefined || ALLOWED_ORIGINS.has(origin)
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolveBody, reject) => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', (chunk: string) => {
      body += chunk
      if (body.length > 64 * 1024 * 1024) reject(new Error('Request too large'))
    })
    req.on('end', () => resolveBody(body))
    req.on('error', reject)
  })
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(body))
}

async function handleApi(req: IncomingMessage, res: ServerResponse, method: string): Promise<void> {
  if (method === '_registry' && pretendWindows && req.method === 'GET') {
    sendJson(res, 200, { registry: Object.fromEntries(pretendRegistry), log: regLog })
    return
  }
  if (method === 'events' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' })
    res.write(': connected\n\n')
    eventClients.add(res)
    req.on('close', () => eventClients.delete(res))
    return
  }
  if (
    req.method !== 'POST' ||
    req.headers['x-diffstation'] !== '1' ||
    !req.headers['content-type']?.startsWith('application/json')
  ) {
    sendJson(res, 403, { error: 'Forbidden' })
    return
  }
  if (!(API_METHODS as readonly string[]).includes(method)) {
    sendJson(res, 404, { error: `Unknown method ${method}` })
    return
  }
  try {
    const args = JSON.parse((await readBody(req)) || '[]')
    if (!Array.isArray(args)) throw new Error('Arguments must be an array')
    const fn = handlers[method as keyof AppApi] as (...a: unknown[]) => Promise<unknown>
    const value = await fn(...args)
    sendJson(res, 200, { value: value ?? null })
  } catch (e) {
    sendJson(res, 200, { error: e instanceof Error ? e.message : String(e) })
  }
}

async function main(): Promise<void> {
  const httpServer = createServer()
  const vite = await createViteServer({
    configFile: false,
    root: join(ROOT, 'src/renderer'),
    plugins: [react(), pdfjsAssets(ROOT)],
    appType: 'spa',
    // As in electron.vite.config.ts: ready at start, not when the first 3D model is opened.
    optimizeDeps: { include: ['three', 'three/examples/jsm/controls/OrbitControls.js', 'occt-import-js'] },
    server: { middlewareMode: true, hmr: { server: httpServer } }
  })

  httpServer.on('request', (req, res) => {
    if (!isTrusted(req)) {
      res.writeHead(403).end('Forbidden')
      return
    }
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (url.pathname.startsWith('/api/')) {
      void handleApi(req, res, url.pathname.slice('/api/'.length))
      return
    }
    vite.middlewares(req, res)
  })

  httpServer.listen(PORT, '127.0.0.1', () => {
    console.log(`\n  DiffStation browser preview: http://localhost:${PORT}\n`)
  })
}

void main()
