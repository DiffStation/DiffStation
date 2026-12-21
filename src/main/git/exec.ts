import type { ChildProcess } from 'node:child_process'
import { GitProcess } from 'dugite'

export class GitError extends Error {
  constructor(
    message: string,
    readonly args: string[],
    readonly exitCode: number,
    readonly stdout = '',
    readonly stderr = ''
  ) {
    super(message)
    this.name = 'GitError'
  }
}

export interface GitOptions {
  stdin?: string
  /** Exit codes that count as success. Default: [0]. */
  okExitCodes?: number[]
  /** Extra environment variables for this command. */
  env?: Record<string, string>
  /** Called with the spawned Git process, e.g. to stream stderr progress or to kill it. */
  processCallback?: (process: ChildProcess) => void
}

/** The environment every Git command gets. */
export function baseEnv(platform: NodeJS.Platform = process.platform): Record<string, string> {
  return {
    // Never block on an interactive username/password prompt.
    GIT_TERMINAL_PROMPT: '0',
    // Paths from the UI are file names, never pathspec magic like `:(glob)`.
    GIT_LITERAL_PATHSPECS: '1',
    // Windows: allow paths longer than 260 characters (deep node_modules and the like), as
    // `git -c core.longpaths=true` would. Other systems have no such limit.
    ...(platform === 'win32' ? { GIT_CONFIG_PARAMETERS: "'core.longpaths=true'" } : {})
  }
}

const ENV = baseEnv()

// Extra environment for authentication: https sign-ins (git/credentials.ts) and the SSH command
// (git/sshKeys.ts), each set by its own part so neither replaces the other.
const authParts = new Map<string, Record<string, string>>()
let authEnv: Record<string, string> = {}

export function setAuthEnv(part: 'https' | 'ssh', env: Record<string, string>): void {
  authParts.set(part, env)
  authEnv = Object.assign({}, ...authParts.values())
}

/** Run Git (the copy bundled by dugite) in `cwd` and return stdout. */
export async function git(args: string[], cwd: string, opts: GitOptions = {}): Promise<string> {
  const result = await GitProcess.exec(args, cwd, {
    env: { ...ENV, ...authEnv, ...opts.env },
    stdin: opts.stdin,
    maxBuffer: 256 * 1024 * 1024,
    processCallback: opts.processCallback
  })
  const ok = opts.okExitCodes ?? [0]
  if (!ok.includes(result.exitCode)) {
    throw new GitError(
      errorText(result.stderr.toString()) || `git ${args[0]} failed with exit code ${result.exitCode}`,
      args,
      result.exitCode,
      result.stdout.toString(),
      result.stderr.toString()
    )
  }
  return result.stdout.toString()
}

/**
 * The useful part of Git's stderr: from the first fatal/error line on (which keeps details
 * such as the list of affected files and Git's advice), without progress output.
 */
function errorText(stderr: string): string {
  const lines = stderr
    .split(/\r\n|\r|\n/)
    .filter((l) => l.trim() && !/\d+% \(\d+\/\d+\)/.test(l))
    .map((l) => l.replace(/^\t/, '    ').trimEnd())
  const first = lines.findIndex((l) => /^(fatal|error|remote: error|ERROR)\b/i.test(l.trim()))
  return (first === -1 ? lines.slice(-20) : lines.slice(first, first + 20)).join('\n')
}

// One queue per repository, so two Git commands never fight over index.lock.
const queues = new Map<string, Promise<unknown>>()

export function enqueue<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = queues.get(key) ?? Promise.resolve()
  const next = previous.catch(() => undefined).then(task)
  queues.set(key, next)
  next
    .finally(() => {
      if (queues.get(key) === next) queues.delete(key)
    })
    .catch(() => undefined)
  return next
}
