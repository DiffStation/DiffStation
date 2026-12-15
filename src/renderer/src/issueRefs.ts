// Issue references in commit messages: "#12", "GH-12", and closing keywords ("Fixes #12").

export interface IssueRef {
  number: number
  /** Written with a closing keyword: GitHub closes the issue when the commit reaches the default branch. */
  closes: boolean
}

/** The message of a `git show --format=fuller` text: the indented lines after the header. */
export function commitMessage(show: string): string {
  const lines = show.split('\n')
  const start = lines.indexOf('')
  if (start < 0 || !/^commit [0-9a-f]+/.test(lines[0] ?? '')) return ''
  const out: string[] = []
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i]
    if (line.startsWith('    ')) out.push(line.slice(4))
    else if (line === '' && lines[i + 1]?.startsWith('    ')) out.push('')
    else break
  }
  return out.join('\n')
}

const CLOSING = 'close|closes|closed|fix|fixes|fixed|resolve|resolves|resolved'
// Not after a letter, digit, "/" (owner/repo#12, a URL) or "&" (an HTML entity): this repository's issues only.
const REF = new RegExp(`(?<![\\w/&#])(?:(${CLOSING})\\s*:?\\s+)?(?:#|GH-)(\\d{1,9})\\b`, 'gi')

/** The issues a message refers to, in order, each once. */
export function issueRefs(message: string): IssueRef[] {
  const found = new Map<number, IssueRef>()
  for (const m of message.matchAll(REF)) {
    const number = Number(m[2])
    if (!number) continue
    const prev = found.get(number)
    found.set(number, { number, closes: !!m[1] || !!prev?.closes })
  }
  return [...found.values()]
}

/** A branch name from an issue: "123-fix-the-login-form". */
export function issueBranchName(issue: { number: number; title: string }): string {
  const words = issue.title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  const slug = words.length > 40 ? words.slice(0, 40).replace(/-[^-]*$/, '') : words
  return slug ? `${issue.number}-${slug}` : `issue-${issue.number}`
}
