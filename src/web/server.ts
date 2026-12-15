// Browser preview: serves the GitDesk UI at http://localhost:<port> and runs the same Git code
// as the desktop app behind a small JSON API. For development and demos; the real app is Electron.
//
//   npm run web            (PORT=5199 by default)
//
// Security: this server can run Git on your repositories, so it only listens on 127.0.0.1,
// checks the Host header (DNS rebinding), and requires same-origin requests carrying a custom
// `X-GitDesk` header, which another website cannot send without a CORS preflight we never grant.
import react from '@vitejs/plugin-react'
import { spawn } from 'node:child_process'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { createServer as createViteServer } from 'vite'
import { API_METHODS, type GitDesktopApi, type OperationProgress } from '../shared/api'
import { createCore } from '../main/core'
import { setDataDir } from '../main/dataDir'
import * as repos from '../main/repos'

const PORT = Number(process.env.PORT) || 5199
const ROOT = resolve(__dirname, '../..')
const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`])
const ALLOWED_ORIGINS = new Set([...ALLOWED_HOSTS].map((h) => `http://${h}`))

setDataDir(join(homedir(), '.config', 'gitdesk-web-preview'))

const eventClients = new Set<ServerResponse>()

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
  async trash(path) {
    if (process.platform !== 'linux') throw new Error('Moving files to the trash is only supported on Linux in the browser preview.')
    await run('gio', ['trash', '--', path])
  }
})

/** Folders typed in the browser: allow ~ for the home folder. */
function folder(input: unknown): string {
  if (typeof input !== 'string' || !input.trim()) throw new Error('Enter a folder path')
  const p = input.trim()
  return resolve(p === '~' || p.startsWith('~/') ? join(homedir(), p.slice(1)) : p)
}

const desktopOnly = (what: string) => async (): Promise<never> => {
  throw new Error(`${what} is only available in the desktop app, not the browser preview.`)
}

// Same names as GitDesktopApi. The browser asks for folder paths itself, so the three
// folder-picking methods take the folder as an extra argument here.
const handlers: Record<keyof GitDesktopApi, (...args: never[]) => Promise<unknown>> = {
  ...core.handlers,
  addRepo: (dir: string) => core.addRepoAt(folder(dir)),
  initRepo: (dir: string) => core.initRepoAt(folder(dir)),
  cloneRepo: (url: string, parent: string) => core.cloneInto(url, folder(parent)),
  // The page asks for folder paths itself (webApi.ts), so this is never called.
  chooseFolder: async () => null,
  async openInFileManager(repoId: string) {
    const repo = await repos.getRepo(repoId)
    const opener = process.platform === 'win32' ? 'explorer' : process.platform === 'darwin' ? 'open' : 'xdg-open'
    spawn(opener, [repo.path], { detached: true, stdio: 'ignore' }).unref()
  },
  githubAccount: async () => null,
  githubSignInStart: desktopOnly('GitHub sign-in'),
  githubSignInWait: desktopOnly('GitHub sign-in'),
  githubSignInCancel: async () => undefined,
  githubSignOut: async () => undefined,
  githubRepos: desktopOnly('Listing your GitHub repositories')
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
  if (method === 'events' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' })
    res.write(': connected\n\n')
    eventClients.add(res)
    req.on('close', () => eventClients.delete(res))
    return
  }
  if (
    req.method !== 'POST' ||
    req.headers['x-gitdesk'] !== '1' ||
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
    const fn = handlers[method as keyof GitDesktopApi] as (...a: unknown[]) => Promise<unknown>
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
    plugins: [react()],
    appType: 'spa',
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
    console.log(`\n  GitDesk browser preview: http://localhost:${PORT}\n`)
  })
}

void main()
