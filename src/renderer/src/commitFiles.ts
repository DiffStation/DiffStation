/** The files a commit changed, read from `git show` output (a header, then one `diff --git` part per file). */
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

export function commitFiles(show: string): CommitFile[] {
  const files: CommitFile[] = []
  const parts = show.split(/^(?=diff --git )/m)
  for (const part of parts) {
    if (!part.startsWith('diff --git ')) continue
    const lines = part.split('\n')
    const head = lines[0].match(/^diff --git (?:"?a\/)(.*?)"? (?:"?b\/)(.*?)"?$/)
    let oldPath = head ? unquote(head[1]) : ''
    let path = head ? unquote(head[2]) : lines[0].slice(11)
    let change: CommitFile['change'] = 'M'
    let added = 0
    let removed = 0
    let binary = false
    let inHunk = false
    for (const line of lines.slice(1)) {
      if (!inHunk) {
        if (line.startsWith('new file mode')) change = 'A'
        else if (line.startsWith('deleted file mode')) change = 'D'
        else if (line.startsWith('rename from ')) {
          change = 'R'
          oldPath = unquote(line.slice(12))
        } else if (line.startsWith('rename to ')) path = unquote(line.slice(10))
        else if (line.startsWith('Binary files ') || line === 'GIT binary patch') binary = true
        else if (line.startsWith('@@')) inHunk = true
        continue
      }
      if (line.startsWith('+')) added++
      else if (line.startsWith('-')) removed++
    }
    files.push({ path, oldPath: change === 'R' ? oldPath : undefined, change, added, removed, binary, text: part })
  }
  return files
}

/** Up to two initials for an avatar: "Ada Lovelace" → "AL". */
export function initials(name: string): string {
  const words = name.trim().split(/[\s._-]+/).filter(Boolean)
  if (!words.length) return '?'
  const first = [...words[0]][0] ?? ''
  const last = words.length > 1 ? ([...words[words.length - 1]][0] ?? '') : ''
  return (first + last).toUpperCase()
}

/** A stable hue (0-359) for a name, so the same author always gets the same avatar colour. */
export function nameHue(name: string): number {
  let h = 0
  for (const ch of name.toLowerCase()) h = (h * 31 + ch.codePointAt(0)!) >>> 0
  return h % 360
}
