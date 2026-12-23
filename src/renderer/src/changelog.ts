// A changelog from a list of commits: Markdown or plain text, grouped by the kind of change when
// the messages say it ("feat: …", "fix(usb): …", the Conventional Commits style), else a list.
import type { ChangelogCommit } from '../../shared/api'

export interface ChangelogOptions {
  title: string
  format: 'markdown' | 'plain'
  /** Sections by kind of change ("Features", "Bug fixes", …), when the messages name it. */
  group: boolean
  /** Each commit's id: none, the short one (7 characters) or the whole hash. */
  hash: 'none' | 'short' | 'full'
  author: boolean
  /** The author's email (after the name when both are shown). */
  email: boolean
  date: boolean
  /** A link for each commit id, e.g. https://github.com/owner/repo/commit/ (Markdown only). */
  commitUrl?: string | null
}

const SECTIONS: [kinds: string[], title: string][] = [
  [['feat', 'feature'], 'Features'],
  [['fix', 'bugfix'], 'Bug fixes'],
  [['perf'], 'Performance'],
  [['refactor'], 'Refactoring'],
  [['docs', 'doc'], 'Documentation'],
  [['test', 'tests'], 'Tests'],
  [['build', 'ci'], 'Build and CI'],
  [['style'], 'Style'],
  [['chore'], 'Chores'],
  [['revert'], 'Reverts']
]
const BREAKING = 'Breaking changes'
const OTHER = 'Other changes'

/** "feat(usb)!: add DFU" → kind feat, scope usb, breaking, text "add DFU". */
export function parseSubject(subject: string): { kind: string | null; scope: string | null; breaking: boolean; text: string } {
  const m = /^([a-zA-Z]+)(?:\(([^)]*)\))?(!)?:\s+(.+)$/.exec(subject)
  if (!m) return { kind: null, scope: null, breaking: false, text: subject }
  return { kind: m[1].toLowerCase(), scope: m[2]?.trim() || null, breaking: !!m[3], text: m[4] }
}

const ymd = (ms: number) => {
  const d = new Date(ms)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`
}

/** Markdown special characters in commit text shown as typed. */
const mdEscape = (s: string) => s.replace(/([\\`*_[\]<>|])/g, '\\$1')

interface Entry {
  commit: ChangelogCommit
  scope: string | null
  text: string
}

/** The sections in order, each with its commits (oldest kept last, as given). Empty ones left out. */
export function changelogSections(commits: ChangelogCommit[], group: boolean): { title: string | null; entries: Entry[] }[] {
  if (!group) return [{ title: null, entries: commits.map((c) => ({ commit: c, scope: null, text: c.subject })) }]
  const by = new Map<string, Entry[]>()
  const add = (title: string, e: Entry) => (by.get(title) ?? by.set(title, []).get(title)!).push(e)
  let typed = 0
  for (const c of commits) {
    const p = parseSubject(c.subject)
    const entry = { commit: c, scope: p.scope, text: p.text }
    const section = p.kind ? SECTIONS.find(([kinds]) => kinds.includes(p.kind!)) : undefined
    if (section) typed++
    if (p.breaking || /^BREAKING[ -]CHANGE:/m.test(c.body)) add(BREAKING, entry)
    else add(section ? section[1] : OTHER, section || !p.kind ? entry : { ...entry, scope: null, text: c.subject })
  }
  // Messages that do not follow the style: one plain list, no sections.
  if (typed === 0 && !by.has(BREAKING)) return [{ title: null, entries: commits.map((c) => ({ commit: c, scope: null, text: c.subject })) }]
  return [BREAKING, ...SECTIONS.map(([, t]) => t), OTHER].filter((t) => by.has(t)).map((t) => ({ title: t, entries: by.get(t)! }))
}

export function formatChangelog(commits: ChangelogCommit[], o: ChangelogOptions): string {
  const md = o.format === 'markdown'
  const lines: string[] = []
  const title = o.title.trim()
  if (title) {
    lines.push(md ? `## ${title}` : title)
    if (!md) lines.push('='.repeat(Math.min(title.length, 72)))
    lines.push('')
  }
  if (commits.length === 0) {
    lines.push(md ? '_No changes._' : 'No changes.')
    return lines.join('\n') + '\n'
  }
  for (const section of changelogSections(commits, o.group)) {
    if (section.title) {
      lines.push(md ? `### ${section.title}` : section.title)
      if (!md) lines.push('-'.repeat(section.title.length))
      lines.push('')
    }
    for (const e of section.entries) {
      const c = e.commit
      const text = md ? mdEscape(e.text) : e.text
      const scope = e.scope ? (md ? `**${mdEscape(e.scope)}:** ` : `${e.scope}: `) : ''
      const extra: string[] = []
      if (o.hash !== 'none') {
        const id = o.hash === 'full' ? c.sha : c.sha.slice(0, 7)
        extra.push(md ? (o.commitUrl ? `[\`${id}\`](${o.commitUrl}${c.sha})` : `\`${id}\``) : id)
      }
      const who = [o.author ? c.author : '', o.email && c.email ? (o.author ? `<${c.email}>` : c.email) : ''].filter(Boolean).join(' ')
      if (who) extra.push(md ? mdEscape(who) : who)
      if (o.date) extra.push(ymd(c.timestamp))
      // A blank line after each commit, so long entries stay apart.
      lines.push(`${md ? '-' : '*'} ${scope}${text}${extra.length ? ` (${extra.join(', ')})` : ''}`, '')
    }
  }
  return lines.join('\n').replace(/\n+$/, '\n')
}

/** The dates of the oldest and the newest commit listed (today for both when there are none). */
export function changelogDates(commits: { timestamp: number }[]): { first: string; last: string } {
  if (commits.length === 0) return { first: ymd(Date.now()), last: ymd(Date.now()) }
  let lo = Infinity
  let hi = -Infinity
  for (const c of commits) {
    lo = Math.min(lo, c.timestamp)
    hi = Math.max(hi, c.timestamp)
  }
  return { first: ymd(lo), last: ymd(hi) }
}

/** "<repository>_changelog_<first date>_to_<last date>.md", safe as a file name everywhere. */
export function changelogFileName(repo: string, dates: { first: string; last: string }, ext: 'md' | 'txt'): string {
  const name = repo.trim().replace(/[^\w.-]+/g, '_').replace(/^[._]+|_+$/g, '') || 'repository'
  return `${name}_changelog_${dates.first}_to_${dates.last}.${ext}`
}
