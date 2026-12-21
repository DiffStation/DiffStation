import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { Branch, Commit, CompareFile, CompareMode, RefNames } from '../../../shared/api'
import { CHANGE_LABELS, relativeTime } from '../format'
import { useStore, type CompareSelection } from '../store'
import { DiffView } from './DiffView'
import { Splitter } from './Splitter'
import { ContextMenu } from './ContextMenu'
import { Icon } from './Icon'
import { FileTree, FileViewSwitch, type FileRowOptions } from './FileTree'
import { CommitPicker } from './CommitPicker'

const comparePath = (f: CompareFile) => f.path

const MODES: { id: CompareMode; label: string; hint: string }[] = [
  {
    id: 'since-split',
    label: 'Changes since they split',
    hint: 'What the second side changed since it branched off the first, like a pull request'
  },
  { id: 'direct', label: 'Direct difference', hint: 'Everything that differs between the two, in either direction' }
]

const plural = (n: number, one: string, many = one + 's') => `${n.toLocaleString()} ${n === 1 ? one : many}`

function sameSelection(a: CompareSelection | null, b: CompareSelection): boolean {
  if (!a || a.kind !== b.kind) return false
  if (a.kind === 'commit' && b.kind === 'commit') return a.sha === b.sha
  if (a.kind === 'file' && b.kind === 'file') return a.path === b.path
  return true
}

export function CompareView() {
  const c = useStore((s) => s.compare)
  const branches = useStore((s) => s.branches)
  const status = useStore((s) => s.status)
  const busy = useStore((s) => s.busy)
  const repoId = useStore((s) => s.repoId)
  const { runCompare, selectCompare, setCompareTab, mergeBranch, openBranchDialog, showCommitInHistory, savePatch, copyPatch } = useStore.getState()
  const [patchMenu, setPatchMenu] = useState<{ x: number; y: number; from: HTMLElement } | null>(null)

  // What is typed; compared when submitted (Enter, the button, or a mode change).
  const [base, setBase] = useState(c.base)
  const [head, setHead] = useState(c.head)
  useEffect(() => {
    setBase(c.base)
    setHead(c.head)
  }, [c.base, c.head])

  const [names, setNames] = useState<RefNames | null>(null)
  useEffect(() => {
    if (!repoId) return
    let live = true
    window.api.refNames(repoId).then(
      (n) => live && setNames(n),
      () => live && setNames(null)
    )
    return () => {
      live = false
    }
  }, [repoId, branches])

  // Picking a side from a branch's commits; picked commits are labelled with their message.
  const [picker, setPicker] = useState<{ side: 'base' | 'head'; anchor: DOMRect; from: HTMLElement } | null>(null)
  const [picked, setPicked] = useState<Record<string, Commit>>({})
  const closePicker = () => {
    picker?.from.focus()
    setPicker(null)
  }
  const pick = (ref: string, commit: Commit | null) => {
    if (commit) setPicked((m) => ({ ...m, [ref]: commit }))
    const b = picker?.side === 'base' ? ref : base
    const h = picker?.side === 'head' ? ref : head
    setBase(b)
    setHead(h)
    closePicker()
    if (b.trim() && h.trim()) submit(b, h)
  }
  const pickButton = (side: 'base' | 'head') => (
    <button
      type="button"
      className="ghost compare-pick"
      aria-haspopup="dialog"
      aria-expanded={picker?.side === side}
      title={`Pick a branch, tag or any commit for the ${side === 'base' ? 'base' : 'compare'} side`}
      aria-label={`Pick a branch, tag or commit for the ${side === 'base' ? 'base' : 'compare'} side`}
      onClick={(e) => {
        const from = e.currentTarget
        setPicker(picker?.side === side ? null : { side, anchor: from.getBoundingClientRect(), from })
      }}
    >
      <Icon name="graph" />
    </button>
  )
  const caption = (value: string) => {
    const cm = picked[value.trim()]
    return cm ? (
      <span className="compare-caption muted" title={`${cm.subject}\n${cm.author} · ${new Date(cm.timestamp).toLocaleString()}`}>
        {cm.subject || '(no message)'}
      </span>
    ) : null
  }

  const submit = (b = base, h = head, mode = c.mode) => void runCompare(b, h, mode)
  const swap = () => {
    setBase(head)
    setHead(base)
    if (base.trim() && head.trim()) submit(head, base)
  }

  const r = c.result
  const current = status?.branch.head ?? null
  const blocked = status?.operation
    ? `Finish the ${status.operation.kind} first`
    : status?.files.some((f) => f.conflicted)
      ? 'Resolve conflicts first'
      : null
  const branchNamed = (name: string): Branch | undefined => branches.find((b) => b.name === name)

  const totals = useMemo(() => {
    let additions = 0
    let deletions = 0
    for (const f of r?.files ?? []) {
      additions += f.additions ?? 0
      deletions += f.deletions ?? 0
    }
    return { additions, deletions }
  }, [r])

  const merge = (name: string) => {
    if (confirm(`Merge "${name}" into "${current}"?`)) void mergeBranch(name)
  }

  /** Merge / rebase buttons when one side is the checked-out branch. */
  const actions = () => {
    // Git refuses to merge unrelated histories by default.
    if (!r || !current || !r.mergeBase) return null
    const cannot = busy ? 'Wait for the current action to finish' : blocked
    const out: ReactNode[] = []
    if (r.head.ref === current && r.base.ref !== current) {
      const other = branchNamed(r.base.ref)
      if (r.behindCount > 0) {
        out.push(
          <button key="merge" disabled={!!cannot} title={cannot ?? `Bring the ${plural(r.behindCount, 'commit')} only on ${r.base.ref} into ${current}`} onClick={() => merge(r.base.ref)}>
            Merge {r.base.ref} into {current}
          </button>
        )
        if (other) {
          out.push(
            <button key="rebase" disabled={!!cannot} title={cannot ?? `Replay ${current}'s own commits on top of ${r.base.ref}`} onClick={() => openBranchDialog('rebase', other)}>
              Rebase {current} onto {r.base.ref}…
            </button>
          )
        }
      }
    } else if (r.base.ref === current && r.head.ref !== current && r.aheadCount > 0) {
      out.push(
        <button key="merge" disabled={!!cannot} title={cannot ?? `Bring the ${plural(r.aheadCount, 'commit')} only on ${r.head.ref} into ${current}`} onClick={() => merge(r.head.ref)}>
          Merge {r.head.ref} into {current}
        </button>
      )
    }
    return out.length ? <div className="compare-actions">{out}</div> : null
  }

  const summary = () => {
    if (!r) return null
    const b = <strong className="pr-ref">{r.base.ref}</strong>
    const h = <strong className="pr-ref">{r.head.ref}</strong>
    let text: ReactNode
    if (r.base.sha === r.head.sha) text = <>{h} and {b} point to the same commit.</>
    else if (!r.mergeBase) text = <>{h} and {b} share no history.</>
    else if (r.aheadCount && r.behindCount)
      text = <>{h} has {plural(r.aheadCount, 'commit')} that {b} doesn't, and is missing {plural(r.behindCount, 'commit')} from it.</>
    else if (r.aheadCount) text = <>{h} is {plural(r.aheadCount, 'commit')} ahead of {b}.</>
    else text = <>{h} is {plural(r.behindCount, 'commit')} behind {b}, with nothing of its own.</>
    return (
      <div className="compare-summary">
        <span>{text}</span>
        {r.mergeBase && r.base.sha !== r.head.sha && (
          <span className="muted" title={r.mergeBase}>
            Split at <span className="commit-sha">{r.mergeBase.slice(0, 7)}</span>
          </span>
        )}
        {actions()}
        {r.base.sha !== r.head.sha && (
          <button
            type="button"
            className="compare-patch"
            aria-haspopup="menu"
            aria-expanded={!!patchMenu}
            title="Save or copy this comparison as a patch"
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect()
              setPatchMenu({ x: rect.right - 260, y: rect.bottom + 2, from: e.currentTarget })
            }}
          >
            <Icon name="patch" /> Patch ▾
          </button>
        )}
      </div>
    )
  }

  const commitRow = (cm: Commit) => {
    const sel: CompareSelection = { kind: 'commit', sha: cm.sha }
    const on = sameSelection(c.selected, sel)
    return (
      <li key={cm.sha}>
        <button className={`compare-item ${on ? 'selected' : ''}`} aria-current={on || undefined} onClick={() => void selectCompare(sel)} onDoubleClick={() => showCommitInHistory(cm.sha)} title="Double-click to show in History">
          <span className="compare-item-title">{cm.subject || <span className="muted">(no message)</span>}</span>
          <span className="stash-meta">
            <span>{cm.author}</span>
            <span title={new Date(cm.timestamp).toLocaleString()}>{relativeTime(cm.timestamp)}</span>
            <span className="commit-sha">{cm.sha.slice(0, 7)}</span>
          </span>
        </button>
      </li>
    )
  }

  const commitSection = (title: ReactNode, list: Commit[], count: number, empty: string) => (
    <section className="compare-section">
      <h3>
        {title} <span className="count">{count.toLocaleString()}</span>
      </h3>
      {list.length ? <ul>{list.map(commitRow)}</ul> : <p className="muted compare-none">{empty}</p>}
      {count > list.length && <p className="muted compare-none">Showing the newest {list.length.toLocaleString()}.</p>}
    </section>
  )

  const fileRow = (f: CompareFile, o: FileRowOptions) => {
    const sel: CompareSelection = { kind: 'file', path: f.path, oldPath: f.oldPath }
    const on = sameSelection(c.selected, sel)
    const info = CHANGE_LABELS[f.status]
    const slash = f.path.lastIndexOf('/')
    return (
      <li>
        <button className={`compare-file ${on ? 'selected' : ''}`} aria-current={on || undefined} onClick={() => void selectCompare(sel)} title={f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}>
          <span className={`badge ${info.cls}`} title={info.label}>
            {f.status}
          </span>
          <span className="compare-file-name">
            {f.path.slice(slash + 1)}
            {slash > 0 && !o.tree && <span className="muted"> {f.path.slice(0, slash)}</span>}
            {f.oldPath && <span className="muted"> (from {f.oldPath})</span>}
          </span>
          <span className="pr-stats">
            {f.additions === null ? (
              <span className="muted">binary</span>
            ) : (
              <>
                <span className="add">+{f.additions}</span> <span className="del">−{f.deletions}</span>
              </>
            )}
          </span>
        </button>
      </li>
    )
  }

  const left = () => {
    if (c.loading && !r) return <p className="muted compare-none">Comparing…</p>
    if (!r) {
      return (
        <div className="compare-empty">
          <p className="muted">Choose two branches, tags or commits above to see how they differ. The button next to each box picks any commit from any branch.</p>
        </div>
      )
    }
    const all: CompareSelection = { kind: 'all' }
    return (
      <>
        <div className="pr-toolbar compare-tabs">
          <div className="seg" role="tablist" aria-label="Show">
            <button role="tab" aria-selected={c.tab === 'commits'} className={c.tab === 'commits' ? 'active' : ''} onClick={() => setCompareTab('commits')}>
              Commits <span className="count">{(r.aheadCount + r.behindCount).toLocaleString()}</span>
            </button>
            <button role="tab" aria-selected={c.tab === 'files'} className={c.tab === 'files' ? 'active' : ''} onClick={() => setCompareTab('files')}>
              Files <span className="count">{r.files.length.toLocaleString()}</span>
            </button>
          </div>
          {c.tab === 'files' && <FileViewSwitch trees={[{ id: 'compare', items: r.files, pathOf: comparePath }]} />}
        </div>
        <div className="compare-list">
          {c.tab === 'commits' ? (
            <>
              {commitSection(<>Only on {r.head.ref}</>, r.ahead, r.aheadCount, `Nothing on ${r.head.ref} that ${r.base.ref} doesn't have.`)}
              {commitSection(<>Only on {r.base.ref}</>, r.behind, r.behindCount, `Nothing on ${r.base.ref} that ${r.head.ref} doesn't have.`)}
            </>
          ) : r.files.length ? (
            <>
              <ul>
                <li>
                  <button className={`compare-file all ${sameSelection(c.selected, all) ? 'selected' : ''}`} onClick={() => void selectCompare(all)}>
                    <span className="compare-file-name">All files</span>
                    <span className="pr-stats">
                      <span className="add">+{totals.additions}</span> <span className="del">−{totals.deletions}</span>
                    </span>
                  </button>
                </li>
              </ul>
              <FileTree id="compare" label="Changed files" items={r.files} pathOf={comparePath} renderFile={fileRow} className="compare-tree" />
            </>
          ) : (
            <p className="muted compare-none">
              {r.mode === 'since-split' ? `${r.head.ref} changed no files since it split from ${r.base.ref}.` : 'The two have the same files.'}
            </p>
          )}
        </div>
      </>
    )
  }

  const detailTitle = () => {
    const s = c.selected
    if (!r || !s) return null
    if (s.kind === 'commit') {
      const cm = [...r.ahead, ...r.behind].find((x) => x.sha === s.sha)
      return (
        <div className="stash-actions">
          <div className="stash-actions-title">
            <strong>{cm?.subject ?? s.sha.slice(0, 7)}</strong> <span className="commit-sha">{s.sha.slice(0, 7)}</span>
          </div>
          <button onClick={() => showCommitInHistory(s.sha)}>Show in History</button>
        </div>
      )
    }
    return (
      <div className="stash-actions">
        <div className="stash-actions-title">
          <strong>{s.kind === 'all' ? 'All files' : s.path}</strong>
          <span className="muted"> · {r.mode === 'since-split' ? `changed on ${r.head.ref} since it split from ${r.base.ref}` : `from ${r.base.ref} to ${r.head.ref}`}</span>
        </div>
      </div>
    )
  }

  return (
    <div className="compare">
      <form
        className="compare-bar"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <datalist id="compare-refs">
          {names && [...names.local, ...names.remote, ...names.tags].map((n) => <option key={n} value={n} />)}
        </datalist>
        <div className="compare-side">
          <label className="compare-ref">
            <span className="muted">Base</span>
            <input list="compare-refs" value={base} onChange={(e) => setBase(e.target.value)} placeholder="main" spellCheck={false} aria-label="Base: branch, tag or commit" />
            {pickButton('base')}
          </label>
          {caption(base)}
        </div>
        <button type="button" className="ghost" onClick={swap} title="Swap base and compare" aria-label="Swap base and compare">
          ⇄
        </button>
        <div className="compare-side">
          <label className="compare-ref">
            <span className="muted">Compare</span>
            <input list="compare-refs" value={head} onChange={(e) => setHead(e.target.value)} placeholder={current ?? 'feature'} spellCheck={false} aria-label="Compare: branch, tag or commit" />
            {pickButton('head')}
          </label>
          {caption(head)}
        </div>
        <select value={c.mode} onChange={(e) => submit(base, head, e.target.value as CompareMode)} aria-label="What to show" title={MODES.find((m) => m.id === c.mode)?.hint}>
          {MODES.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
        <button type="submit" className="primary" disabled={!base.trim() || !head.trim() || c.loading}>
          {c.loading ? 'Comparing…' : 'Compare'}
        </button>
      </form>
      {c.error && (
        <div className="compare-error" role="alert">
          {c.error}
        </div>
      )}
      {summary()}
      <div className="split compare-split">
        <div className="pr-left">{left()}</div>
        <div className="stash-detail">
          {detailTitle()}
          <DiffView
            text={c.selected ? c.diff : ''}
            empty={!r ? '' : c.selected ? (c.diffLoading ? 'Loading…' : 'No differences') : 'Select a commit or file to see its changes'}
          />
        </div>
        <Splitter id="compare" kind="grid" min={260} minRest={320} label="Resize the list of commits and files" />
      </div>
      {picker && repoId && (
        <CommitPicker
          repoId={repoId}
          names={names}
          value={picker.side === 'base' ? base : head}
          fallback={current}
          side={picker.side === 'base' ? 'base' : 'compare'}
          anchor={picker.anchor}
          onPick={pick}
          onClose={closePicker}
        />
      )}
      {patchMenu && r && (
        <ContextMenu
          x={patchMenu.x}
          y={patchMenu.y}
          label="Patch"
          onClose={() => {
            patchMenu.from.focus()
            setPatchMenu(null)
          }}
          items={[
            {
              label: `Save ${r.head.ref}'s commits as patches…`,
              hint: r.aheadCount
                ? `${plural(r.aheadCount, 'commit')}, one email patch each, in one file: apply them with their messages and authors`
                : `${r.head.ref} has no commits that ${r.base.ref} doesn't`,
              disabled: r.aheadCount === 0,
              onSelect: () => void savePatch({ kind: 'range', base: r.base.sha, head: r.head.sha, format: 'series', mode: r.mode })
            },
            {
              label: 'Save as one diff…',
              hint: r.mode === 'since-split' ? `What ${r.head.ref} changed since it split from ${r.base.ref}` : `Everything from ${r.base.ref} to ${r.head.ref}`,
              disabled: r.files.length === 0,
              onSelect: () => void savePatch({ kind: 'range', base: r.base.sha, head: r.head.sha, format: 'diff', mode: r.mode })
            },
            {
              label: 'Copy as one diff',
              disabled: r.files.length === 0,
              onSelect: () => void copyPatch({ kind: 'range', base: r.base.sha, head: r.head.sha, format: 'diff', mode: r.mode })
            }
          ]}
        />
      )}
    </div>
  )
}
