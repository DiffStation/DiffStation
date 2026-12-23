// SSH keys: Git signs in to ssh:// and git@host:owner/repo addresses with a key pair instead of a
// password. Keys DiffStation creates live in its own folder (the app's data folder), never in ~/.ssh, and
// only Git in DiffStation uses them; deleting one deletes its files. The user's own keys in ~/.ssh keep
// working alongside, and keys from other folders can be added. DiffStation gives Git its keys through
// GIT_SSH_COMMAND, with its own known-hosts file (the global one is still read), unless the user set
// their own SSH command. No Electron import (the browser preview uses it too).
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, normalize, resolve } from 'node:path'
import { setupEnvironment } from 'dugite/build/lib/git-environment'
import type { SshKey, SshKeys } from '../../shared/api'
import { dataPath, writeDataFile } from '../dataDir'
import { git, setAuthEnv } from './exec'

const FILE = 'ssh-keys.json'

/** The names SSH tries by itself, in ~/.ssh. */
const AUTOMATIC = ['id_rsa', 'id_ecdsa', 'id_ecdsa_sk', 'id_ed25519', 'id_ed25519_sk', 'id_xmss', 'id_dsa']

/** The user's own SSH folder: read, never written. */
export const sshFolder = () => join(homedir(), '.ssh')
/** Where DiffStation keeps the keys it creates. */
export const ownFolder = () => dataPath('ssh-keys')
/** The hosts SSH has met through DiffStation (new ones are added here; ~/.ssh/known_hosts is read too). */
export const knownHostsFile = () => dataPath('known_hosts')

let added: string[] | null = null

async function addedKeys(): Promise<string[]> {
  if (added) return added
  try {
    const data = JSON.parse(await fs.readFile(dataPath(FILE), 'utf8'))
    added = Array.isArray(data?.keys) ? data.keys.filter((k: unknown): k is string => typeof k === 'string' && isAbsolute(k)) : []
  } catch {
    added = []
  }
  return added!
}

async function saveAdded(list: string[]): Promise<void> {
  added = list
  await writeDataFile(FILE, { version: 1, keys: list })
}

const samePath = (a: string, b: string) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b)
const inFolder = (path: string, folder: string) => samePath(dirname(resolve(path)), resolve(folder))
const isAutomatic = (path: string) => inFolder(path, sshFolder()) && AUTOMATIC.includes(basename(path))

/** type, key and comment of a public key line; null when it isn't one. */
export function parsePublicKey(text: string): { type: string; blob: string; comment: string; line: string } | null {
  const line = text.split(/\r?\n/).find((l) => l.trim() && !l.startsWith('#'))?.trim()
  const m = line && /^((?:ssh|ecdsa|sk)-[A-Za-z0-9@.-]+)\s+([A-Za-z0-9+/]+={0,2})(?:\s+(.*))?$/.exec(line)
  if (!m) return null
  return { type: m[1], blob: m[2], comment: (m[3] ?? '').trim(), line: line! }
}

/** SHA256:… as ssh-keygen -l prints it. */
export const fingerprint = (blob: string) =>
  `SHA256:${createHash('sha256').update(Buffer.from(blob, 'base64')).digest('base64').replace(/=+$/, '')}`

async function readKey(path: string, source: SshKey['source'], used: boolean): Promise<SshKey | null> {
  try {
    const [pub, stat] = await Promise.all([fs.readFile(`${path}.pub`, 'utf8'), fs.stat(path)])
    if (!stat.isFile()) return null
    const k = parsePublicKey(pub)
    if (!k) return null
    return { path, publicKey: k.line, type: k.type, comment: k.comment, fingerprint: fingerprint(k.blob), source, automatic: isAutomatic(path), used }
  } catch {
    return null
  }
}

/** Private keys (with a .pub beside them) in a folder. */
async function pairsIn(folder: string): Promise<string[]> {
  const names = await fs.readdir(folder).catch(() => [] as string[])
  return names.filter((n) => n.endsWith('.pub') && n.length > 4).map((n) => join(folder, n.slice(0, -4)))
}

async function listKeys(): Promise<SshKey[]> {
  const extra = await addedKeys()
  const isAdded = (p: string) => extra.some((x) => samePath(x, p))
  const own = await Promise.all((await pairsIn(ownFolder())).map((p) => readKey(p, 'diffstation', true)))
  const global = await Promise.all(
    (await pairsIn(sshFolder())).map((p) => readKey(p, 'ssh-folder', isAutomatic(p) || isAdded(p)))
  )
  const seen = [...own, ...global].filter((k): k is SshKey => !!k).map((k) => k.path)
  const others = await Promise.all(extra.filter((p) => !seen.some((s) => samePath(s, p))).map((p) => readKey(p, 'added', true)))
  const byName = (a: SshKey, b: SshKey) => basename(a.path).localeCompare(basename(b.path))
  return [
    ...own.filter((k): k is SshKey => !!k).sort(byName),
    ...others.filter((k): k is SshKey => !!k).sort(byName),
    ...global.filter((k): k is SshKey => !!k).sort((a, b) => Number(b.used) - Number(a.used) || byName(a, b))
  ]
}

function findOnPath(name: string): string | null {
  const exts = process.platform === 'win32' ? ['.exe', ''] : ['']
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir) continue
    for (const ext of exts) {
      const p = join(dir, name + ext)
      if (existsSync(p)) return p
    }
  }
  return null
}

/** ssh-keygen: on Windows the one that comes with DiffStation's Git, or Windows' own; elsewhere the system's. */
export function findKeygen(): string | null {
  if (process.platform === 'win32') {
    try {
      const gitDir = dirname(dirname(setupEnvironment({}).gitLocation))
      const bundled = join(gitDir, 'usr', 'bin', 'ssh-keygen.exe')
      if (existsSync(bundled)) return bundled
    } catch {
      // No bundled Git: look further.
    }
    const windows = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'OpenSSH', 'ssh-keygen.exe')
    if (existsSync(windows)) return windows
  }
  return findOnPath('ssh-keygen')
}

/** The user's own SSH command, which DiffStation leaves alone; null when there is none. */
async function ownCommand(): Promise<string | null> {
  const env = process.env.GIT_SSH_COMMAND?.trim() || process.env.GIT_SSH?.trim()
  if (env) return env
  try {
    return (await git(['config', '--global', '--get', 'core.sshCommand'], homedir(), { okExitCodes: [0, 1] })).trim() || null
  } catch {
    return null
  }
}

/** A path for the POSIX shell Git runs the SSH command with (forward slashes work on Windows too). */
const slashes = (p: string) => p.replace(/\\/g, '/')
const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

/**
 * The SSH command for Git: remember new servers in DiffStation's own known-hosts file (reading the global
 * one too), trusting a server's key the first time since nobody is there to answer SSH's question, and
 * offer the keys in use. SSH tries its usual key names only when no key is named, so once DiffStation names
 * one, those in ~/.ssh are named too.
 */
export function sshCommand(keys: Pick<SshKey, 'path' | 'automatic' | 'used'>[], knownHosts: string, globalKnownHosts: string): string {
  const used = keys.filter((k) => k.used)
  const named = used.some((k) => !k.automatic) ? used : []
  const hostsOption = `UserKnownHostsFile="${slashes(knownHosts)}" "${slashes(globalKnownHosts)}"`
  return [
    'ssh',
    '-o',
    'StrictHostKeyChecking=accept-new',
    '-o',
    shellQuote(hostsOption),
    ...named.flatMap((k) => ['-i', shellQuote(slashes(k.path))])
  ].join(' ')
}

async function apply(keys: SshKey[]): Promise<string | null> {
  const own = await ownCommand()
  setAuthEnv('ssh', own ? {} : { GIT_SSH_COMMAND: sshCommand(keys, knownHostsFile(), join(sshFolder(), 'known_hosts')) })
  return own
}

/** Give Git its keys at startup. Never throws. */
export async function loadSshKeys(): Promise<void> {
  try {
    await apply(await listKeys())
  } catch {
    // Git just uses SSH's own settings.
  }
}

export async function sshKeys(): Promise<SshKeys> {
  const keys = await listKeys()
  const own = await apply(keys)
  return {
    folder: sshFolder(),
    ownFolder: ownFolder(),
    keys,
    cannotCreate: findKeygen() ? null : 'ssh-keygen wasn’t found on this computer, so DiffStation can’t create keys. Install OpenSSH, or add a key made elsewhere.',
    ownCommand: own
  }
}

function run(file: string, args: string[]): Promise<void> {
  return new Promise((resolveRun, reject) => {
    execFile(file, args, { windowsHide: true, timeout: 60_000 }, (error, _stdout, stderr) => {
      if (error) reject(new Error(String(stderr).trim() || error.message))
      else resolveRun()
    })
  })
}

/** Create an ed25519 key pair with no passphrase in DiffStation's own folder. */
export async function createSshKey(name: string, comment: string): Promise<SshKeys> {
  const file = String(name ?? '').trim()
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(file) || file.endsWith('.pub')) {
    throw new Error('Name the key with letters, digits, “.”, “_” or “-”, like github_work.')
  }
  const note = String(comment ?? '').trim()
  if (/[\r\n]/.test(note)) throw new Error('The label is one line.')
  const keygen = findKeygen()
  if (!keygen) throw new Error('ssh-keygen wasn’t found on this computer. Install OpenSSH, or add a key made elsewhere.')
  const folder = ownFolder()
  const path = join(folder, file)
  if (existsSync(path) || existsSync(`${path}.pub`)) throw new Error(`DiffStation already has a key named ${file}: choose another name.`)
  await fs.mkdir(folder, { recursive: true, mode: 0o700 })
  await run(keygen, ['-q', '-t', 'ed25519', '-N', '', '-C', note || 'DiffStation', '-f', path])
  return sshKeys()
}

/** Use an existing private key file, as typed or picked (~ for the home folder); its files stay where they are. */
export async function addSshKey(input: string): Promise<SshKeys> {
  let p = String(input ?? '').trim()
  if (!p) throw new Error('Choose the private key’s file.')
  if (p === '~' || p.startsWith('~/') || p.startsWith('~\\')) p = join(homedir(), p.slice(1))
  if (!isAbsolute(p)) throw new Error('Enter the key file’s full path.')
  p = normalize(p)
  if (p.endsWith('.pub')) p = p.slice(0, -4)
  const stat = await fs.stat(p).catch(() => null)
  if (!stat?.isFile()) throw new Error(`There is no file ${p}.`)
  const head = (await fs.readFile(p, 'utf8').catch(() => '')).slice(0, 100)
  if (!/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(head)) throw new Error(`${basename(p)} isn’t a private key file (choose the one without .pub).`)
  if (!(await readKey(p, 'added', true))) throw new Error(`${basename(p)}.pub is missing next to it: DiffStation needs the public key too.`)
  const list = await addedKeys()
  if (!inFolder(p, ownFolder()) && !isAutomatic(p) && !list.some((x) => samePath(x, p))) await saveAdded([...list, p])
  return sshKeys()
}

/**
 * Stop using a key. A key DiffStation created (in its own folder) is deleted, both files; any other key is
 * only no longer given to Git, and its files stay.
 */
export async function removeSshKey(input: string): Promise<SshKeys> {
  const path = String(input ?? '')
  if (isAbsolute(path) && inFolder(path, ownFolder()) && !basename(path).endsWith('.pub')) {
    await fs.rm(path, { force: true })
    await fs.rm(`${path}.pub`, { force: true })
  }
  await saveAdded((await addedKeys()).filter((x) => !samePath(x, path)))
  return sshKeys()
}
