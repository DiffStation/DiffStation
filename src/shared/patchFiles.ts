/** The files a diff changes: `git show` / `git diff` / format-patch output (a header, then one
 *  `diff --git` part per file), or a plain `diff -u` style patch (--- / +++ pairs). */
export interface CommitFile {
  path: string
  oldPath?: string
  /** A added, D deleted, R renamed, M modified (and anything else). */
  change: 'A' | 'D' | 'R' | 'M'
  added: number
  removed: number
  binary: boolean
  /** This file's part of the diff, on its own. */
  text: string
}

const unquote = (s: string) => (s.startsWith('"') && s.endsWith('"') ? s.slice(1, -1).replace(/\\(.)/g, '$1') : s)

/** Counts a file's hunks by the line numbers in their @@ headers, so text after the last hunk
 *  (an email's "-- " signature, the next message) is not taken for removed or added lines. */
class Hunk {
  added = 0
  removed = 0
  seen = false
  private oldLeft = 0
  private newLeft = 0
  get open(): boolean {
    return this.oldLeft > 0 || this.newLeft > 0
  }
  start(header: string): void {
    const m = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(header)
    this.seen = true
    this.oldLeft = m ? Number(m[1] ?? 1) : 0
    this.newLeft = m ? Number(m[2] ?? 1) : 0
  }
  line(line: string): void {
    if (line.startsWith('\\')) return // "\ No newline at end of file"
    if (line.startsWith('+')) {
      this.added++
      this.newLeft--
    } else if (line.startsWith('-')) {
      this.removed++
      this.oldLeft--
    } else {
      this.oldLeft--
      this.newLeft--
    }
  }
}

export function commitFiles(show: string): CommitFile[] {
  if (!/^diff --git /m.test(show)) return plainDiffFiles(show)
  const files: CommitFile[] = []
  const parts = show.split(/^(?=diff --git )/m)
  for (const part of parts) {
    if (!part.startsWith('diff --git ')) continue
    const lines = part.split('\n')
    const head = lines[0].match(/^diff --git (?:"?a\/)(.*?)"? (?:"?b\/)(.*?)"?$/)
    let oldPath = head ? unquote(head[1]) : ''
    let path = head ? unquote(head[2]) : lines[0].slice(11)
    let change: CommitFile['change'] = 'M'
    let binary = false
    const hunk = new Hunk()
    // Where this file's diff ends: an email patch goes on with "-- " and Git's version after it.
    let end = lines.length
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i]
      if (!hunk.open) {
        if (line.startsWith('@@')) {
          hunk.start(line)
          continue
        }
        if (hunk.seen) {
          // After the last hunk, only another hunk belongs to this file.
          end = i
          break
        }
        if (line.startsWith('new file mode')) change = 'A'
        else if (line.startsWith('deleted file mode')) change = 'D'
        else if (line.startsWith('rename from ')) {
          change = 'R'
          oldPath = unquote(line.slice(12))
        } else if (line.startsWith('rename to ')) path = unquote(line.slice(10))
        else if (line.startsWith('Binary files ') || line === 'GIT binary patch') binary = true
        continue
      }
      hunk.line(line)
    }
    const added = hunk.added
    const removed = hunk.removed
    const text = hunk.seen ? lines.slice(0, end).join('\n') + '\n' : part
    files.push({ path, oldPath: change === 'R' ? oldPath : undefined, change, added, removed, binary, text })
  }
  return files
}


/** Files of a patch without `diff --git` lines (diff -u and the like): a/ and b/ prefixes dropped. */
function plainDiffFiles(text: string): CommitFile[] {
  const files: CommitFile[] = []
  const lines = text.split('\n')
  const strip = (p: string) => unquote(p.replace(/\t.*$/, '').trim()).replace(/^[ab]\//, '')
  for (let i = 0; i < lines.length - 1; i++) {
    if (!lines[i].startsWith('--- ') || !lines[i + 1].startsWith('+++ ')) continue
    const from = strip(lines[i].slice(4))
    const to = strip(lines[i + 1].slice(4))
    const change: CommitFile['change'] = from === '/dev/null' ? 'A' : to === '/dev/null' ? 'D' : 'M'
    const hunk = new Hunk()
    const start = i
    for (i += 2; i < lines.length; i++) {
      if (hunk.open) hunk.line(lines[i])
      else if (lines[i].startsWith('@@')) hunk.start(lines[i])
      else break
    }
    files.push({ path: change === 'D' ? from : to, change, added: hunk.added, removed: hunk.removed, binary: false, text: lines.slice(start, i).join('\n') })
    i--
  }
  return files
}

/** One message of an email patch (git format-patch). */
export interface PatchMessage {
  /** The subject without "[PATCH n/m]". */
  subject: string
  author: string
  date: string | null
}

/** The messages in format-patch output (an mbox), in order; [] for a plain diff. */
export function patchMessages(text: string): PatchMessage[] {
  const parts = text.split(/^(?=From [0-9a-f]{7,64} )/m).filter((p) => /^From [0-9a-f]{7,64} /.test(p))
  return parts.map((p) => {
    const head = p.slice(0, p.search(/\n\n/) >= 0 ? p.search(/\n\n/) : p.length)
    // Header lines may be folded onto following lines that start with whitespace.
    const unfolded = head.replace(/\n[ \t]+/g, ' ')
    const field = (name: string) => new RegExp(`^${name}: (.*)$`, 'mi').exec(unfolded)?.[1]?.trim() ?? null
    const subject = (field('Subject') ?? '(no subject)').replace(/^\[[^\]]*PATCH[^\]]*\]\s*/i, '')
    const from = field('From') ?? ''
    return { subject: decodeWords(subject), author: decodeWords(from.replace(/\s*<[^>]*>$/, '').replace(/^"|"$/g, '')) || from, date: field('Date') }
  })
}

/** RFC 2047 encoded words (=?UTF-8?q?...?= / =?UTF-8?b?...?=), as format-patch writes non-ASCII names. */
function decodeWords(s: string): string {
  return s.replace(/=\?([^?]+)\?([qQbB])\?([^?]*)\?=\s*/g, (_m, _charset: string, enc: string, data: string) => {
    try {
      const bytes =
        enc.toLowerCase() === 'b'
          ? Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
          : Uint8Array.from(data.replace(/_/g, ' ').replace(/=([0-9A-F]{2})/gi, (_x, h: string) => String.fromCharCode(parseInt(h, 16))), (c) => c.charCodeAt(0))
      return new TextDecoder().decode(bytes)
    } catch {
      return data
    }
  })
}
