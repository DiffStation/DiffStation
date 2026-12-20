import { useEffect, useMemo, useRef, useState } from 'react'
import type { BlameCommit, BlameResult, FileHistoryEntry } from '../../../shared/api'
import { relativeTime } from '../format'
import { errorMessage, useStore, type FileMode } from '../store'
import { DiffView } from './DiffView'
import { Splitter } from './Splitter'

const MAX_SHOWN = 500

/** Files tab: pick a tracked file, then see its history or blame. */
export function FileView() {
  const file = useStore((s) => s.file)
  const { openFile } = useStore.getState()

  return (
    <div className="files-view">
      <FilePicker selected={file?.path ?? null} onPick={(path) => openFile(path, file?.mode ?? 'history')} />
      {file ? (
        <section className="file-detail" aria-label={file.path}>
          <header className="file-detail-head">
            <h2 className="file-detail-path" title={file.path}>
              {file.path}
            </h2>
            <div className="segmented" role="tablist" aria-label="Show">
              {(['history', 'blame'] as FileMode[]).map((m) => (
                <button
                  key={m}
                  role="tab"
                  aria-selected={file.mode === m}
                  className={file.mode === m ? 'active' : ''}
                  onClick={() => openFile(file.path, m, file.rev)}
                >
                  {m === 'history' ? 'History' : 'Blame'}
                </button>
              ))}
            </div>
          </header>
          {file.mode === 'history' ? (
            <FileHistoryPane key={file.path} path={file.path} />
          ) : (
            <BlamePane key={`${file.path}@${file.rev ?? ''}`} path={file.path} rev={file.rev} />
          )}
        </section>
      ) : (
        <div className="diff empty">Pick a file to see its history or who changed each line</div>
      )}
      <Splitter id="files" kind="grid" min={180} minRest={360} label="Resize the file list" />
    </div>
  )
}

function FilePicker({ selected, onPick }: { selected: string | null; onPick(path: string): void }) {
  const repoId = useStore((s) => s.repoId)
  const commits = useStore((s) => s.commits)
  const [files, setFiles] = useState<string[] | null>(null)
  const [truncated, setTruncated] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState('')
  const list = useRef<HTMLUListElement>(null)

  // Reload when the repository or its commits change (a commit can add or remove files).
  useEffect(() => {
    if (!repoId) return
    let live = true
    window.api.listFiles(repoId).then(
      (r) => {
        if (!live) return
        setFiles(r.files)
        setTruncated(r.truncated)
        setError(null)
      },
      (e) => live && setError(errorMessage(e))
    )
    return () => {
      live = false
    }
  }, [repoId, commits])

  const matches = useMemo(() => {
    if (!files) return []
    const words = filter.toLowerCase().split(/\s+/).filter(Boolean)
    return words.length ? files.filter((f) => words.every((w) => f.toLowerCase().includes(w))) : files
  }, [files, filter])

  useEffect(() => {
    list.current?.querySelector('.selected')?.scrollIntoView({ block: 'nearest' })
  }, [selected, files])

  return (
    <div className="file-picker">
      <input
        className="file-filter"
        type="search"
        placeholder={files ? `Filter ${files.length.toLocaleString()} files…` : 'Loading files…'}
        aria-label="Filter files"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && matches[0]) onPick(matches[0])
        }}
      />
      {error && <p className="warn pad">{error}</p>}
      <ul ref={list} className="file-picker-list" aria-label="Tracked files">
        {matches.slice(0, MAX_SHOWN).map((f) => {
          const slash = f.lastIndexOf('/')
          return (
            <li key={f}>
              <button className={`picker-file ${f === selected ? 'selected' : ''}`} onClick={() => onPick(f)} title={f}>
                <span className="file-name">{f.slice(slash + 1)}</span>
                {slash > 0 && <span className="file-dir">{f.slice(0, slash)}</span>}
              </button>
            </li>
          )
        })}
        {files && matches.length === 0 && <li className="muted pad">No files match</li>}
        {matches.length > MAX_SHOWN && (
          <li className="muted pad">
            {(matches.length - MAX_SHOWN).toLocaleString()} more: type to narrow the list
          </li>
        )}
        {truncated && <li className="muted pad">Very large repository: only the first 200,000 files are listed.</li>}
      </ul>
    </div>
  )
}

function FileHistoryPane({ path }: { path: string }) {
  const repoId = useStore((s) => s.repoId)
  const commits = useStore((s) => s.commits)
  const { showCommitInHistory, openFile } = useStore.getState()
  const [entries, setEntries] = useState<FileHistoryEntry[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<FileHistoryEntry | null>(null)
  const [diff, setDiff] = useState('')

  useEffect(() => {
    if (!repoId) return
    let live = true
    window.api.fileHistory(repoId, path).then(
      (list) => {
        if (!live) return
        setEntries(list)
        setError(null)
        // Keep the selected commit if it is still in the list, else show the newest.
        setSelected((cur) => list.find((e) => e.sha === cur?.sha) ?? list[0] ?? null)
      },
      (e) => live && setError(errorMessage(e))
    )
    return () => {
      live = false
    }
  }, [repoId, path, commits])

  useEffect(() => {
    if (!repoId || !selected) return setDiff('')
    let live = true
    window.api.fileDiff(repoId, selected.sha, selected.path, selected.oldPath).then(
      (d) => live && setDiff(d),
      (e) => live && setError(errorMessage(e))
    )
    return () => {
      live = false
    }
  }, [repoId, selected])

  if (error) return <p className="warn pad">{error}</p>
  if (!entries) return <div className="diff empty">Loading history…</div>
  if (entries.length === 0) return <div className="diff empty">No commits change this file yet</div>

  return (
    <div className="split file-history">
      <ul className="commit-list" aria-label={`Commits that changed ${path}`}>
        {entries.map((e) => (
          <li key={e.sha}>
            <button
              className={`file-commit ${selected?.sha === e.sha ? 'selected' : ''}`}
              aria-current={selected?.sha === e.sha || undefined}
              onClick={() => setSelected(e)}
            >
              <span className="file-commit-subject">
                {e.status === 'A' && <span className="tag add">added</span>}
                {e.status === 'D' && <span className="tag del">deleted</span>}
                {e.oldPath && (
                  <span className="tag ren" title={`${e.oldPath} → ${e.path}`}>
                    {e.status === 'C' ? 'copied' : 'renamed'}
                  </span>
                )}
                {e.subject}
              </span>
              <span className="file-commit-meta">
                <span>{e.author}</span>
                <span title={new Date(e.timestamp).toLocaleString()}>{relativeTime(e.timestamp)}</span>
                <span className="commit-sha">{e.sha.slice(0, 7)}</span>
              </span>
              {e.path !== path && <span className="file-commit-path">as {e.path}</span>}
            </button>
          </li>
        ))}
        {entries.length >= 5000 && <li className="muted pad">Showing the newest 5,000 commits.</li>}
      </ul>
      <div className="commit-detail">
        {selected && (
          <div className="commit-actions">
            <div className="commit-actions-title">
              <strong>{selected.subject}</strong>
              <span className="muted"> · {selected.sha.slice(0, 7)}</span>
            </div>
            <button
              disabled={selected.status === 'D'}
              title={selected.status === 'D' ? 'The file was deleted in this commit' : 'Who changed each line, as of this commit'}
              onClick={() => openFile(selected.path, 'blame', selected.sha)}
            >
              Blame here
            </button>
            <button
              onClick={() => showCommitInHistory(selected.sha)}
              title={commits.some((c) => c.sha === selected.sha) ? 'Open the whole commit in History' : 'Open the whole commit'}
            >
              Show commit
            </button>
          </div>
        )}
        <DiffView text={diff} empty="Select a commit to see how it changed this file" />
      </div>
      <Splitter id="file-history" kind="grid" min={200} minRest={300} label="Resize the list of commits" />
    </div>
  )
}

interface BlameStep {
  path: string
  rev: string | null
}

/** Rank commits by age: 0 = oldest, 1 = newest (for the age bar). */
function ageScale(commits: BlameCommit[]): (c: BlameCommit) => number {
  const times = [...new Set(commits.filter((c) => !c.uncommitted).map((c) => c.timestamp))].sort((a, b) => a - b)
  const rank = new Map(times.map((t, i) => [t, times.length > 1 ? i / (times.length - 1) : 1]))
  return (c) => (c.uncommitted ? 1 : (rank.get(c.timestamp) ?? 0))
}

function BlamePane({ path, rev }: { path: string; rev: string | null }) {
  const repoId = useStore((s) => s.repoId)
  const commitsInStore = useStore((s) => s.commits)
  const { showCommitInHistory } = useStore.getState()
  // Each "blame before this commit" pushes a step; Back pops it.
  const [steps, setSteps] = useState<BlameStep[]>([{ path, rev }])
  const step = steps[steps.length - 1]
  const [result, setResult] = useState<BlameResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)

  useEffect(() => {
    if (!repoId) return
    let live = true
    setResult(null)
    setError(null)
    window.api.blame(repoId, step.path, step.rev).then(
      (r) => live && setResult(r),
      (e) => live && setError(errorMessage(e))
    )
    return () => {
      live = false
    }
    // Re-blame the working copy when the repository changes (refresh after a commit, etc.).
  }, [repoId, step, step.rev === null ? commitsInStore : null])

  const age = useMemo(() => (result ? ageScale(Object.values(result.commits)) : () => 0), [result])
  const info = selected && result ? result.commits[selected] : null

  const goBefore = (c: BlameCommit) => {
    if (!c.previous) return
    setSteps((s) => [...s, { path: c.previous!.path, rev: c.previous!.sha }])
    setSelected(null)
  }

  return (
    <div className="blame-pane">
      <div className="blame-bar">
        {steps.length > 1 && (
          <button
            className="small"
            onClick={() => {
              setSteps((s) => s.slice(0, -1))
              setSelected(null)
            }}
            title="Back to the newer version"
          >
            ← Back
          </button>
        )}
        <span className="blame-where">
          {step.rev ? (
            <>
              As of <span className="commit-sha">{step.rev.slice(0, 7)}</span>
              {step.path !== path && <> (as {step.path})</>}
            </>
          ) : (
            'Working copy'
          )}
        </span>
        {info ? (
          <span className="blame-info">
            <span className="blame-info-text">
              {info.uncommitted ? (
                <strong>Not committed yet</strong>
              ) : (
                <>
                  <span className="commit-sha">{info.sha.slice(0, 7)}</span> <strong>{info.summary}</strong>
                  <span className="muted">
                    {' '}
                    · {info.author} · {new Date(info.timestamp).toLocaleString()}
                  </span>
                </>
              )}
            </span>
            {!info.uncommitted && (
              <>
                <button
                  className="small"
                  disabled={!info.previous}
                  title={info.previous ? 'See who changed these lines before this commit' : 'This commit added these lines'}
                  onClick={() => goBefore(info)}
                >
                  Blame before this
                </button>
                <button className="small" onClick={() => showCommitInHistory(info.sha)}>
                  Show commit
                </button>
              </>
            )}
          </span>
        ) : (
          <span className="muted blame-hint">Click a commit on the left to highlight its lines.</span>
        )}
      </div>

      {error && <p className="warn pad">{error}</p>}
      {!result && !error && <div className="diff empty">Loading blame…</div>}
      {result && result.lines.length === 0 && <div className="diff empty">The file is empty</div>}
      {result && result.lines.length > 0 && (
        <div className="blame" role="table" aria-label={`Blame of ${step.path}`}>
          {result.lines.map((l, i) => {
            const c = result.commits[l.sha]
            const first = i === 0 || result.lines[i - 1].sha !== l.sha
            const t = age(c)
            return (
              <div
                key={l.line}
                role="row"
                className={`bl ${first ? 'first' : ''} ${selected === l.sha ? 'hl' : ''} ${c.uncommitted ? 'uncommitted' : ''}`}
              >
                <span
                  className="bl-age"
                  aria-hidden
                  style={{ background: c.uncommitted ? 'var(--warn-text)' : `hsl(212 80% ${22 + t * 40}%)` }}
                />
                <span role="cell" className="bl-gutter">
                  {first && (
                    <button
                      className="bl-commit"
                      onClick={() => setSelected(selected === l.sha ? null : l.sha)}
                      aria-pressed={selected === l.sha}
                      title={c.uncommitted ? 'Not committed yet' : `${c.summary}\n${c.author} · ${new Date(c.timestamp).toLocaleString()}\n${c.sha}`}
                    >
                      {c.uncommitted ? (
                        <span className="bl-summary">Not committed yet</span>
                      ) : (
                        <>
                          <span className="bl-summary">{c.summary}</span>
                          <span className="bl-meta">
                            {c.author.split(' ')[0]} · {relativeTime(c.timestamp)}
                          </span>
                        </>
                      )}
                    </button>
                  )}
                </span>
                <span role="cell" className="ln">
                  {l.line}
                </span>
                <span role="cell" className="code">
                  {l.text || ' '}
                </span>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
