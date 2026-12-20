import { useEffect, useMemo, useRef, useState } from 'react'
import type { BlameCommit, BlameResult, ChangeCode, FileHistoryEntry, FileInfo, FileStatus } from '../../../shared/api'
import { CHANGE_LABELS, relativeTime } from '../format'
import { fileType, formatSize } from '../fileType'
import { errorMessage, useStore, type FileMode } from '../store'
import { DiffView } from './DiffView'
import { FileTree, FileViewSwitch } from './FileTree'
import { Splitter } from './Splitter'

const MAX_SHOWN = 500
const MAX_TREE_ROWS = 3000
const same = (p: string) => p
const MODES: { id: FileMode; label: string }[] = [
  { id: 'changes', label: 'Changes' },
  { id: 'history', label: 'History' },
  { id: 'blame', label: 'Blame' }
]

/** One letter for a file's uncommitted change: M, N (new), A, D, R or U (conflicted). */
export function changeCode(f: FileStatus): ChangeCode {
  if (f.conflicted) return 'U'
  if (f.worktree === '?') return '?'
  if (f.worktree === 'D' || f.index === 'D') return 'D'
  if (f.index === 'A') return 'A'
  if (f.index === 'R' || f.index === 'C') return f.index
  return 'M'
}

/** The type badge: a short label in the file type's colour. */
export function TypeBadge({ path }: { path: string }) {
  const t = fileType(path)
  return (
    <span className={`type-badge ${t.label ? '' : 'plain'}`} style={{ '--type-hue': t.hue } as React.CSSProperties} title={t.name} aria-hidden>
      {t.label || '·'}
    </span>
  )
}

/** Files tab: pick a file (list or folder tree), then see its uncommitted changes, history or blame. */
export function FileView() {
  const file = useStore((s) => s.file)
  const status = useStore((s) => s.status)
  const { openFile } = useStore.getState()
  const changed = useMemo(() => new Map((status?.files ?? []).map((f) => [f.path, f])), [status])
  const change = file ? changed.get(file.path) : undefined
  // "Changes" needs uncommitted changes: without them (e.g. just committed) show the history.
  const mode: FileMode = file?.mode === 'changes' && !change ? 'history' : (file?.mode ?? 'history')

  return (
    <div className="files-view">
      <FilePicker
        selected={file?.path ?? null}
        changed={changed}
        // The chosen tab stays chosen: Changes shows History for files without changes, and comes back for the next changed one.
        onPick={(path) => openFile(path, file?.mode ?? (changed.has(path) ? 'changes' : 'history'))}
      />
      {file ? (
        <section className="file-detail" aria-label={file.path}>
          <header className="file-detail-head">
            <TypeBadge path={file.path} />
            <h2 className="file-detail-path" title={file.path}>
              {file.path}
            </h2>
            <div className="segmented" role="tablist" aria-label="Show">
              {MODES.map((m) => (
                <button
                  key={m.id}
                  role="tab"
                  aria-selected={mode === m.id}
                  className={mode === m.id ? 'active' : ''}
                  disabled={m.id === 'changes' && !change}
                  title={m.id === 'changes' ? (change ? 'What you changed and haven’t committed yet' : 'No uncommitted changes in this file') : undefined}
                  onClick={() => openFile(file.path, m.id, m.id === 'blame' ? file.rev : null)}
                >
                  {m.label}
                  {m.id === 'changes' && change && <span className={`change-dot ${CHANGE_LABELS[changeCode(change)]?.cls ?? 'mod'}`} aria-hidden />}
                </button>
              ))}
            </div>
          </header>
          <FileInfoBar path={file.path} change={change} />
          {mode === 'changes' && change ? (
            <FileChangesPane key={file.path} file={change} />
          ) : mode === 'history' ? (
            <FileHistoryPane key={file.path} path={file.path} />
          ) : (
            <BlamePane key={`${file.path}@${file.rev ?? ''}`} path={file.path} rev={file.rev} />
          )}
        </section>
      ) : (
        <div className="diff empty">Pick a file to see its changes, its history or who changed each line</div>
      )}
      <Splitter id="files" kind="grid" min={180} minRest={360} label="Resize the file list" />
    </div>
  )
}

/** Type, size, lines and state of the selected file. */
function FileInfoBar({ path, change }: { path: string; change: FileStatus | undefined }) {
  const repoId = useStore((s) => s.repoId)
  const status = useStore((s) => s.status)
  const [info, setInfo] = useState<FileInfo | null>(null)
  useEffect(() => {
    if (!repoId) return
    let live = true
    window.api.fileInfo(repoId, path).then(
      (i) => live && setInfo(i),
      () => live && setInfo(null)
    )
    return () => {
      live = false
    }
  }, [repoId, path, status])
  const type = fileType(path)
  const code = change ? changeCode(change) : null
  const parts: string[] = []
  if (info) {
    if (info.size === null) parts.push('Deleted from the working copy')
    else parts.push(formatSize(info.size))
    if (info.lines !== null) parts.push(`${info.lines.toLocaleString()} ${info.lines === 1 ? 'line' : 'lines'}`)
    if (info.binary) parts.push('binary')
    if (info.lfs) parts.push('Git LFS pointer')
    if (info.symlink) parts.push('symbolic link')
    if (info.executable) parts.push('executable')
  }
  return (
    <div className="file-info" aria-label="About this file">
      <span className="file-info-type">{type.name}</span>
      {parts.map((p) => (
        <span key={p}>{p}</span>
      ))}
      {code ? (
        <span className={`file-info-state ${CHANGE_LABELS[code]?.cls ?? 'mod'}`}>
          {change?.conflicted ? 'Conflicted' : code === '?' ? 'New, not tracked yet' : `${CHANGE_LABELS[code]?.label ?? 'Changed'}, not committed`}
          {change && change.index !== null && !change.conflicted && change.worktree !== '?' ? (change.worktree ? ' (partly staged)' : ' (staged)') : ''}
        </span>
      ) : (
        info?.tracked && <span className="muted">No uncommitted changes</span>
      )}
    </div>
  )
}

/** The file's uncommitted diff: unstaged and staged (a switch when it has both). */
function FileChangesPane({ file }: { file: FileStatus }) {
  const repoId = useStore((s) => s.repoId)
  const status = useStore((s) => s.status)
  const { setView, select } = useStore.getState()
  const hasUnstaged = file.worktree !== null || file.conflicted
  const hasStaged = file.index !== null && !file.conflicted
  const [side, setSide] = useState<'unstaged' | 'staged'>(hasUnstaged ? 'unstaged' : 'staged')
  const staged = side === 'staged' ? hasStaged : !hasUnstaged
  const [diff, setDiff] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!repoId) return
    let live = true
    window.api.diff(repoId, { path: file.path, staged, untracked: !staged && file.worktree === '?' }).then(
      (d) => {
        if (!live) return
        setDiff(d)
        setError(null)
      },
      (e) => live && setError(errorMessage(e))
    )
    return () => {
      live = false
    }
  }, [repoId, file.path, file.worktree, staged, status])
  const openInChanges = () => {
    setView('changes')
    select({ kind: 'file', path: file.path, staged, untracked: !staged && file.worktree === '?' })
  }
  return (
    <div className="file-changes">
      <div className="blame-bar">
        {hasUnstaged && hasStaged ? (
          <div className="segmented" role="tablist" aria-label="Which changes">
            <button role="tab" aria-selected={side === 'unstaged'} className={side === 'unstaged' ? 'active' : ''} onClick={() => setSide('unstaged')}>
              Unstaged
            </button>
            <button role="tab" aria-selected={side === 'staged'} className={side === 'staged' ? 'active' : ''} onClick={() => setSide('staged')}>
              Staged
            </button>
          </div>
        ) : (
          <span className="muted">{file.conflicted ? 'Has conflicts to resolve' : staged ? 'Staged changes' : file.worktree === '?' ? 'A new file' : 'Unstaged changes'}</span>
        )}
        <span className="grow" />
        <button className="small" onClick={openInChanges} title="Stage, discard or commit it in Changes">
          {file.conflicted ? 'Resolve in Changes' : 'Open in Changes'}
        </button>
      </div>
      {error ? <p className="warn pad">{error}</p> : <DiffView text={diff ?? ''} empty={diff === null ? 'Loading…' : 'No differences'} />}
    </div>
  )
}

function FilePicker({ selected, changed, onPick }: { selected: string | null; changed: Map<string, FileStatus>; onPick(path: string): void }) {
  const repoId = useStore((s) => s.repoId)
  const commits = useStore((s) => s.commits)
  const [tracked, setTracked] = useState<string[] | null>(null)
  const [truncated, setTruncated] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState('')
  const box = useRef<HTMLDivElement>(null)

  // Reload when the repository or its commits change (a commit can add or remove files).
  useEffect(() => {
    if (!repoId) return
    let live = true
    window.api.listFiles(repoId).then(
      (r) => {
        if (!live) return
        setTracked(r.files)
        setTruncated(r.truncated)
        setError(null)
      },
      (e) => live && setError(errorMessage(e))
    )
    return () => {
      live = false
    }
  }, [repoId, commits])

  // Tracked files plus changed ones Git doesn't list yet (new, or deleted and staged).
  const files = useMemo(() => {
    if (!tracked) return null
    const have = new Set(tracked)
    const extra = [...changed.keys()].filter((p) => !have.has(p))
    return extra.length ? [...tracked, ...extra].sort() : tracked
  }, [tracked, changed])

  const matches = useMemo(() => {
    if (!files) return []
    const words = filter.toLowerCase().split(/\s+/).filter(Boolean)
    return words.length ? files.filter((f) => words.every((w) => f.toLowerCase().includes(w))) : files
  }, [files, filter])

  useEffect(() => {
    box.current?.querySelector('.file.selected')?.scrollIntoView({ block: 'nearest' })
  }, [selected, files])

  const changedCount = changed.size
  return (
    <div className="file-picker" ref={box}>
      <div className="file-picker-head">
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
        <FileViewSwitch trees={[{ id: 'files', items: matches, pathOf: same, startCollapsed: true }]} />
      </div>
      {changedCount > 0 && (
        <p className="file-picker-note muted">
          {changedCount.toLocaleString()} {changedCount === 1 ? 'file has' : 'files have'} uncommitted changes
        </p>
      )}
      {error && <p className="warn pad">{error}</p>}
      <FileTree
        id="files"
        label="Files"
        className="file-picker-list"
        items={matches}
        pathOf={same}
        startCollapsed
        openAll={filter.trim() !== ''}
        maxRows={filter.trim() ? MAX_TREE_ROWS : MAX_SHOWN * 6}
        more={(n) => `${n.toLocaleString()} more: type to narrow the list`}
        folderBadge={(items) => {
          const n = items.reduce((k, p) => k + (changed.has(p) ? 1 : 0), 0)
          return n > 0 ? <span className="tree-changed" title={`${n} changed ${n === 1 ? 'file' : 'files'} inside`} aria-label={`${n} changed`} /> : null
        }}
        renderFile={(f, o) => {
          const slash = f.lastIndexOf('/')
          const c = changed.get(f)
          const code = c ? changeCode(c) : null
          const label = code ? CHANGE_LABELS[code] : null
          return (
            <li className={`file ${f === selected ? 'selected' : ''}`}>
              <button className="file-main" onClick={() => onPick(f)} title={c ? `${f} · ${label?.label ?? 'changed'}` : f} aria-current={f === selected || undefined}>
                <TypeBadge path={f} />
                <span className={`file-name ${code ? `changed ${label?.cls ?? ''}` : ''}`}>{f.slice(slash + 1)}</span>
                {slash > 0 && !o.tree && <span className="file-dir">{f.slice(0, slash)}</span>}
                {code && (
                  <span className={`badge ${label?.cls ?? 'mod'} file-change`} title={label?.label}>
                    {code === '?' ? 'N' : code}
                  </span>
                )}
              </button>
            </li>
          )
        }}
      />
      {files && matches.length === 0 && <p className="muted pad">No files match</p>}
      {truncated && <p className="muted pad">Very large repository: only the first 200,000 files are listed.</p>}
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
