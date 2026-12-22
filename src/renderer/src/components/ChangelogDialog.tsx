import { useEffect, useMemo, useRef, useState } from 'react'
import type { ChangelogRange, HostKind } from '../../../shared/api'
import { formatChangelog, type ChangelogOptions } from '../changelog'
import { errorMessage, useStore } from '../store'

/** Where a hosted repository shows one commit (the id goes after it). */
function commitUrl(h: { kind: HostKind; host: string; owner: string; name: string } | null | undefined): string | null {
  if (!h) return null
  const base = `https://${h.host}/${h.owner}/${h.name}`
  return h.kind === 'gitlab' ? `${base}/-/commit/` : h.kind === 'bitbucket' ? `${base}/commits/` : `${base}/commit/`
}

/** Today's date as 2026-12-22. */
const today = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/**
 * Release notes from History: the commits between two points (by default the newest tag and
 * HEAD) as a changelog, grouped by kind of change when the messages say it. Copy it or save it.
 */
export function ChangelogDialog() {
  const repoId = useStore((s) => s.repoId)
  const start = useStore((s) => s.changelogFrom)
  const remotes = useStore((s) => s.remotes)
  const { setDialog } = useStore.getState()
  const ref = useRef<HTMLDialogElement>(null)

  const [from, setFrom] = useState(start ?? '')
  const [to, setTo] = useState('HEAD')
  const [merges, setMerges] = useState(false)
  const [title, setTitle] = useState<string | null>(null)
  const [options, setOptions] = useState<Omit<ChangelogOptions, 'title' | 'commitUrl'>>({ format: 'markdown', group: true, hash: 'short', author: false, email: false, date: false })
  const [range, setRange] = useState<ChangelogRange | null>(null)
  const [loading, setLoading] = useState(true)
  const [problem, setProblem] = useState<string | null>(null)
  const [names, setNames] = useState<string[]>([])
  // What was just done with the text (and where a download went).
  const [done, setDone] = useState<{ text: string; path?: string } | null>(null)

  useEffect(() => {
    ref.current?.showModal()
  }, [])

  // Names to pick from, and (unless a commit was given) the newest tag as the start.
  useEffect(() => {
    if (!repoId) return
    window.api.refNames(repoId).then((r) => setNames(['HEAD', ...r.tags, ...r.local, ...r.remote]), () => undefined)
    if (start === null)
      window.api.changelogStart(repoId, 'HEAD').then(
        (tag) => setFrom((f) => (f === '' ? (tag ?? '') : f)),
        () => undefined
      )
  }, [repoId, start])

  // The commits, again a moment after the range changes.
  useEffect(() => {
    if (!repoId || !to.trim()) return
    let live = true
    setLoading(true)
    const timer = setTimeout(() => {
      window.api.changelog(repoId, from.trim() || null, to.trim(), merges).then(
        (r) => {
          if (!live) return
          setRange(r)
          setProblem(null)
          setLoading(false)
        },
        (e: unknown) => {
          if (!live) return
          setRange(null)
          setProblem(errorMessage(e).replace(/^Error invoking remote method '[^']*': (Error: )?/, ''))
          setLoading(false)
        }
      )
    }, 250)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [repoId, from, to, merges])

  const autoTitle = `${to.trim() === 'HEAD' || !to.trim() ? 'Unreleased' : to.trim()} (${today()})`
  const hosted = remotes?.find((r) => r.name === 'upstream')?.hosted ?? remotes?.find((r) => r.name === 'origin')?.hosted ?? remotes?.find((r) => r.hosted)?.hosted
  const text = useMemo(
    () => (range ? formatChangelog(range.commits, { ...options, title: title ?? autoTitle, commitUrl: commitUrl(hosted) }) : ''),
    [range, options, title, autoTitle, hosted]
  )
  // "Copied" / "Saved" is about the text as it was.
  useEffect(() => setDone(null), [text])
  const close = () => setDialog(null)
  const flag = (key: 'group' | 'author' | 'email' | 'date', label: string, hint: string) => (
    <label className="check" title={hint}>
      <input type="checkbox" checked={options[key]} onChange={(e) => setOptions({ ...options, [key]: e.target.checked })} /> {label}
    </label>
  )
  const fileName = `CHANGELOG-${(to.trim() === 'HEAD' ? 'unreleased' : to.trim()).replace(/[^\w.-]+/g, '-')}.${options.format === 'markdown' ? 'md' : 'txt'}`
  const n = range?.commits.length ?? 0

  return (
    <dialog ref={ref} className="dialog changelog-dialog" onCancel={close} aria-label="Create a changelog">
      <h2>Create a changelog</h2>
      <div className="changelog-range">
        <label>
          <span>
            From <span className="muted">(not included)</span>
          </span>
          <input list="changelog-refs" value={from} onChange={(e) => setFrom(e.target.value)} placeholder="the first commit" spellCheck={false} />
        </label>
        <span className="changelog-arrow" aria-hidden="true">
          →
        </span>
        <label>
          To
          <input list="changelog-refs" value={to} onChange={(e) => setTo(e.target.value)} spellCheck={false} />
        </label>
        <datalist id="changelog-refs">
          {names.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
      </div>
      <label className="changelog-title">
        Title
        <input value={title ?? autoTitle} onChange={(e) => setTitle(e.target.value)} spellCheck={false} />
      </label>
      <div className="changelog-options">
        <span className="seg" role="radiogroup" aria-label="Format">
          {(['markdown', 'plain'] as const).map((f) => (
            <button key={f} type="button" role="radio" aria-checked={options.format === f} className={`small ${options.format === f ? 'active' : ''}`} onClick={() => setOptions({ ...options, format: f })}>
              {f === 'markdown' ? 'Markdown' : 'Plain text'}
            </button>
          ))}
        </span>
        {flag('group', 'Group by kind', 'Sections such as Features and Bug fixes, from messages like “feat: …” or “fix(usb): …”')}
        <label className="changelog-ids" title="Each commit's ID (a link in Markdown when the repository is hosted)">
          IDs
          <select value={options.hash} onChange={(e) => setOptions({ ...options, hash: e.target.value as ChangelogOptions['hash'] })}>
            <option value="none">None</option>
            <option value="short">Short (7)</option>
            <option value="full">Full hash</option>
          </select>
        </label>
        {flag('author', 'Authors', 'Who made each commit')}
        {flag('email', 'Emails', 'The author’s email address')}
        {flag('date', 'Dates', 'The date of each commit')}
        <label className="check" title="Merge commits are usually left out: the commits they bring in are listed already">
          <input type="checkbox" checked={merges} onChange={(e) => setMerges(e.target.checked)} /> Merges
        </label>
      </div>
      <p className={`changelog-count ${problem ? 'warn' : 'muted'}`} role="status">
        {problem ??
          (loading
            ? 'Reading commits…'
            : `${n.toLocaleString()} ${n === 1 ? 'commit' : 'commits'}${range?.truncated ? ' (only the newest 5,000)' : ''}`)}
      </p>
      <textarea className="changelog-preview" value={text} readOnly aria-label="Changelog" spellCheck={false} />
      <div className="dialog-actions">
        {done && (
          <span className="muted changelog-done" role="status">
            {done.text}
            {done.path && (
              <>
                {' · '}
                <button type="button" className="link" onClick={() => void window.api.showDownload(done.path!)}>
                  Show in folder
                </button>
              </>
            )}
          </span>
        )}
        <button type="button" onClick={close}>
          Close
        </button>
        <button
          type="button"
          disabled={!range}
          onClick={() =>
            void window.api.saveTextFile('Save the changelog', fileName, text).then(
              (saved) => saved && setDone({ text: 'Saved' }),
              (e: unknown) => setProblem(errorMessage(e))
            )
          }
        >
          Save as…
        </button>
        <button
          type="button"
          disabled={!range}
          title="Save it in your Downloads folder"
          onClick={() =>
            void window.api.downloadTextFile(fileName, text).then(
              (path) => setDone(path ? { text: `Saved to Downloads as ${path.split(/[\\/]/).pop()}`, path } : { text: 'Downloaded' }),
              (e: unknown) => setProblem(errorMessage(e))
            )
          }
        >
          Download
        </button>
        <button
          type="button"
          className="primary"
          disabled={!range}
          onClick={() =>
            void window.api.copyText(text).then(
              () => setDone({ text: 'Copied' }),
              (e: unknown) => setProblem(errorMessage(e))
            )
          }
        >
          Copy
        </button>
      </div>
    </dialog>
  )
}
