import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Branch, Commit, CommitSearchField } from '../../../shared/api'
import { relativeTime } from '../format'
import { computeGraph, laneColor, type GraphRow } from '../graph'
import { useStore } from '../store'
import { dragBranch, dropOnBranch } from './BranchDrop'
import { ContextMenu, type MenuItem } from './ContextMenu'
import { DiffView } from './DiffView'

const ROW_H = 30
const LANE_W = 16

function GraphCell({ row, width }: { row: GraphRow; width: number }) {
  const x = (i: number) => LANE_W / 2 + i * LANE_W
  const mid = ROW_H / 2
  const curve = (x1: number, y1: number, x2: number, y2: number) => {
    const ym = (y1 + y2) / 2
    return `M${x1} ${y1} C${x1} ${ym} ${x2} ${ym} ${x2} ${y2}`
  }
  const paths: { d: string; color: string }[] = []

  row.top.forEach((sha, i) => {
    if (!sha) return
    if (sha === row.sha) paths.push({ d: curve(x(i), 0, x(row.col), mid), color: laneColor(i) })
    else if (row.bottom[i] === sha) paths.push({ d: `M${x(i)} 0 V${ROW_H}`, color: laneColor(i) })
  })
  row.parents.forEach((p, k) => {
    const j = k === 0 ? row.col : row.bottom.indexOf(p)
    if (j === -1 || row.bottom[j] !== p) return
    paths.push({ d: curve(x(row.col), mid, x(j), ROW_H), color: laneColor(j) })
  })

  return (
    <svg className="graph" width={width * LANE_W} height={ROW_H} aria-hidden>
      {paths.map((p, i) => (
        <path key={i} d={p.d} stroke={p.color} strokeWidth={2} fill="none" />
      ))}
      <circle
        cx={x(row.col)}
        cy={mid}
        r={row.parents.length > 1 ? 4 : 5}
        // A merge is a hollow ring in the page's background colour (follows the theme).
        style={{ fill: row.parents.length > 1 ? 'var(--bg)' : laneColor(row.col) }}
        stroke={laneColor(row.col)}
        strokeWidth={2}
      />
    </svg>
  )
}

/** A ref label on a commit; a branch label can be dragged onto another branch, and dropped on. */
function RefBadge({ name, branch }: { name: string; branch?: Branch }) {
  const head = name.startsWith('HEAD -> ')
  const tag = name.startsWith('tag: ')
  const label = head ? name.slice(8) : tag ? name.slice(5) : name
  const cls = head ? 'head' : tag ? 'tag' : (branch ? branch.remote : name.includes('/')) ? 'remote' : 'local'
  if (!branch) return <span className={`ref ${cls}`}>{tag ? `🏷 ${label}` : label}</span>
  return (
    <span className={`ref ${cls}`} {...dragBranch(branch)} {...dropOnBranch(branch)} title={`${label}: drag onto another branch to merge or rebase`}>
      {label}
    </span>
  )
}

/** The branch a drop on a commit row means: the checked-out one, else a local one, else a remote one. */
function rowTarget(c: Commit, branches: Branch[]): Branch | undefined {
  const { local, remote } = branchesOn(c, branches)
  return local.find((b) => b.current) ?? local[0] ?? remote[0]
}

/** The text with each case-insensitive occurrence of `q` in <mark>. */
function highlight(text: string, q: string): ReactNode {
  const needle = q.trim().toLowerCase()
  if (!needle) return text
  const out: ReactNode[] = []
  const lower = text.toLowerCase()
  let from = 0
  for (let i = lower.indexOf(needle); i !== -1; i = lower.indexOf(needle, from)) {
    if (i > from) out.push(text.slice(from, i))
    out.push(<mark key={i}>{text.slice(i, i + needle.length)}</mark>)
    from = i + needle.length
  }
  out.push(text.slice(from))
  return out
}

const FIELDS: { id: CommitSearchField; label: string }[] = [
  { id: 'all', label: 'Message, author or ID' },
  { id: 'message', label: 'Message' },
  { id: 'author', label: 'Author' },
  { id: 'sha', label: 'Commit ID' },
  { id: 'file', label: 'File path' }
]

/** Branch names on a commit, split into local and remote (as Branch objects, when known). */
function branchesOn(c: Commit, branches: Branch[]): { local: Branch[]; remote: Branch[] } {
  const names = new Set(c.refs.map((r) => (r.startsWith('HEAD -> ') ? r.slice(8) : r)))
  const on = branches.filter((b) => names.has(b.name) && !b.name.endsWith('/HEAD'))
  return { local: on.filter((b) => !b.remote), remote: on.filter((b) => b.remote) }
}

const tagsOn = (c: Commit) => c.refs.filter((r) => r.startsWith('tag: ')).map((r) => r.slice(5))

export function HistoryView() {
  const commits = useStore((s) => s.commits)
  const branches = useStore((s) => s.branches)
  const selection = useStore((s) => s.selection)
  const diff = useStore((s) => s.diff)
  const status = useStore((s) => s.status)
  const busy = useStore((s) => s.busy)
  const search = useStore((s) => s.search)
  const {
    select,
    pickCommit,
    setNotice,
    openReset,
    openFile,
    setSearch,
    runSearch,
    openCreateRef,
    openInteractiveRebase,
    checkoutCommit,
    checkoutBranch,
    mergeBranch,
    openBranchDialog,
    deleteTag,
    pushTag,
    openCompare
  } = useStore.getState()
  const layout = useMemo(() => computeGraph(commits), [commits])
  const [menu, setMenu] = useState<{ commit: Commit; x: number; y: number; from: HTMLElement } | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  // A commit to scroll to once the graph is shown again ("Show in graph").
  const [reveal, setReveal] = useState<string | null>(null)

  const searching = search.text.trim() !== ''
  const results = search.result?.commits ?? []

  // Ctrl+F (Cmd+F) searches History.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === 'f' && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && !useStore.getState().dialog) {
        e.preventDefault()
        searchRef.current?.focus()
        searchRef.current?.select()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    if (!reveal || searching) return
    listRef.current?.querySelector(`[data-sha="${reveal}"]`)?.scrollIntoView({ block: 'center' })
    setReveal(null)
  }, [reveal, searching])

  const head = status?.branch.oid ?? null
  const current = status?.branch.head ?? null
  const branch = current ?? 'detached HEAD'
  // Commits in the current branch's history (among those loaded).
  const onBranch = useMemo(() => {
    const bySha = new Map(commits.map((c) => [c.sha, c]))
    const seen = new Set<string>()
    const stack = head ? [head] : []
    while (stack.length) {
      const sha = stack.pop()!
      if (seen.has(sha)) continue
      seen.add(sha)
      for (const p of bySha.get(sha)?.parents ?? []) stack.push(p)
    }
    return seen
  }, [commits, head])

  const blocked = status?.operation
    ? `Finish the ${status.operation.kind} first`
    : status?.files.some((f) => f.conflicted)
      ? 'Resolve conflicts first'
      : null

  const cherryPickHint = (c: Commit) =>
    onBranch.has(c.sha) ? `Already on ${branch}` : (blocked ?? `Copy this commit's changes onto ${branch} as a new commit`)
  const revertHint = (c: Commit) =>
    !onBranch.has(c.sha) ? `Not on ${branch}` : (blocked ?? `Add a new commit to ${branch} that undoes this one`)
  const canCherryPick = (c: Commit) => !busy && !blocked && !onBranch.has(c.sha)
  const canRevert = (c: Commit) => !busy && !blocked && onBranch.has(c.sha)

  const describe = (c: Commit) => `"${c.subject}" (${c.sha.slice(0, 7)})`
  const cherryPick = (c: Commit) => {
    if (confirm(`Cherry-pick ${describe(c)} onto ${branch}?\n\nIts changes are applied to ${branch} as a new commit.`)) {
      void pickCommit('cherry-pick', c)
    }
  }
  const revert = (c: Commit) => {
    if (confirm(`Revert ${describe(c)}?\n\nA new commit is added to ${branch} that undoes its changes. History is not rewritten.`)) {
      void pickCommit('revert', c)
    }
  }
  const copySha = (c: Commit) => {
    void navigator.clipboard.writeText(c.sha).then(
      () => setNotice(`Copied commit ID ${c.sha.slice(0, 7)}.`),
      () => setNotice(`Commit ID: ${c.sha}`)
    )
  }
  const showInGraph = (c: Commit) => {
    setSearch('', search.field)
    select({ kind: 'commit', sha: c.sha })
    if (commits.some((x) => x.sha === c.sha)) setReveal(c.sha)
    else setNotice(`${c.sha.slice(0, 7)} is older than the ${commits.length} newest commits shown in the graph.`)
  }

  const menuItems = (c: Commit): MenuItem[] => {
    const { local, remote } = branchesOn(c, branches)
    const tags = tagsOn(c)
    const isHead = c.sha === head
    const cannot = busy ? 'Wait for the current action to finish' : blocked
    const items: MenuItem[] = []

    // Check out
    for (const b of local.filter((b) => b.name !== current)) {
      items.push({ label: `Check out ${b.name}`, hint: cannot ?? undefined, disabled: !!cannot, onSelect: () => void checkoutBranch(b.name, false) })
    }
    for (const r of remote) {
      const short = r.name.slice(r.name.indexOf('/') + 1)
      if (short === current || local.some((b) => b.name === short)) continue
      const exists = branches.some((b) => !b.remote && b.name === short)
      items.push({
        label: `Check out ${r.name}`,
        hint: cannot ?? (exists ? `Switches to your local ${short}` : `Creates local ${short} tracking ${r.name}`),
        disabled: !!cannot,
        onSelect: () => void checkoutBranch(r.name, true)
      })
    }
    if (!isHead) {
      items.push({
        label: 'Check out this commit…',
        hint: cannot ?? 'Without a branch (detached HEAD), to look around or test',
        disabled: !!cannot,
        onSelect: () => {
          if (
            confirm(
              `Check out ${describe(c)} without a branch?\n\nYour files will match this commit. New commits made here belong to no branch, so create a branch if you want to keep them. Switch back to ${branch} at any time.`
            )
          )
            void checkoutCommit(c)
        }
      })
    }
    if (items.length) items[0].separator = true

    // Create
    items.push(
      { label: 'Create branch here…', separator: true, disabled: !!busy, onSelect: () => openCreateRef('branch', c) },
      { label: 'Create tag here…', disabled: !!busy, onSelect: () => openCreateRef('tag', c) }
    )

    // Merge / rebase with the branches on this commit
    if (current) {
      const others = [...local, ...remote].filter((b) => b.name !== current)
      others.forEach((b, i) => {
        items.push(
          {
            label: `Merge ${b.name} into ${current}`,
            separator: i === 0,
            hint: cannot ?? (onBranch.has(c.sha) ? `${current} already contains it` : undefined),
            disabled: !!cannot || onBranch.has(c.sha),
            onSelect: () => {
              if (confirm(`Merge "${b.name}" into "${current}"?`)) void mergeBranch(b.name)
            }
          },
          {
            label: `Rebase ${current} onto ${b.name}…`,
            hint: cannot ?? undefined,
            disabled: !!cannot,
            onSelect: () => openBranchDialog('rebase', b)
          }
        )
      })
    }

    // Commit actions
    items.push(
      { label: `Cherry-pick onto ${branch}`, separator: true, hint: canCherryPick(c) ? undefined : cherryPickHint(c), disabled: !canCherryPick(c), onSelect: () => cherryPick(c) },
      { label: 'Revert this commit', hint: canRevert(c) ? undefined : revertHint(c), disabled: !canRevert(c), onSelect: () => revert(c) },
      { label: `Reset ${branch} to here…`, hint: blocked ?? undefined, disabled: !!busy || !!blocked || !head, onSelect: () => openReset(c) },
      {
        label: 'Edit history from here…',
        hint: !current
          ? 'Check out a branch first'
          : !onBranch.has(c.sha)
            ? `Not on ${branch}`
            : (cannot ?? `Reorder, reword, squash or drop this and newer commits on ${current}`),
        disabled: !current || !onBranch.has(c.sha) || !!cannot,
        onSelect: () => openInteractiveRebase(c)
      }
    )

    // Tags on this commit
    tags.forEach((t, i) => {
      items.push(
        { label: `Push tag ${t}`, separator: i === 0, disabled: !!busy, onSelect: () => void pushTag(t) },
        {
          label: `Delete tag ${t}…`,
          disabled: !!busy,
          onSelect: () => {
            if (confirm(`Delete the tag ${t} on this computer?\n\nA copy already pushed to a remote is not deleted.`)) void deleteTag(t)
          }
        }
      )
    })

    // Compare
    const short = (sha: string) => sha.slice(0, 12)
    items.push({
      label: `Compare with ${branch}`,
      separator: true,
      hint: isHead ? `This is the tip of ${branch}` : undefined,
      disabled: isHead || !head,
      onSelect: () => openCompare(short(c.sha), current ?? 'HEAD')
    })
    const other = selection?.kind === 'commit' && selection.sha !== c.sha ? (commits.find((x) => x.sha === selection.sha) ?? results.find((x) => x.sha === selection.sha)) : undefined
    if (other) {
      // The older one is the base, so the newer one's changes read as additions. The graph lists
      // newer commits first (a parent always comes after its children); times can tie or lie.
      const io = commits.findIndex((x) => x.sha === other.sha)
      const ic = commits.findIndex((x) => x.sha === c.sha)
      const otherOlder = io >= 0 && ic >= 0 ? io > ic : other.timestamp <= c.timestamp
      const [older, newer] = otherOlder ? [other, c] : [c, other]
      items.push({
        label: `Compare with selected commit (${other.sha.slice(0, 7)})`,
        onSelect: () => openCompare(short(older.sha), short(newer.sha))
      })
    }

    items.push({ label: 'Copy commit ID', separator: true, onSelect: () => copySha(c) })
    if (searching) items.push({ label: 'Show in graph', onSelect: () => showInGraph(c) })
    return items
  }

  const selectedSha = selection?.kind === 'commit' ? selection.sha : null
  const selected = selectedSha
    ? (commits.find((c) => c.sha === selectedSha) ?? results.find((c) => c.sha === selectedSha))
    : undefined

  if (commits.length === 0 && !searching) return <div className="diff empty">No commits yet</div>

  // A commit with a branch on it is a drop target for that branch.
  const rowDrop = (c: Commit) => {
    const t = rowTarget(c, branches)
    return t ? dropOnBranch(t) : {}
  }

  const row = (c: Commit, graph: ReactNode, q: string) => (
    <li key={c.sha}>
      <button
        data-sha={c.sha}
        className={`commit ${selectedSha === c.sha ? 'selected' : ''}`}
        style={{ height: ROW_H }}
        {...rowDrop(c)}
        onClick={() => select({ kind: 'commit', sha: c.sha })}
        onDoubleClick={() => searching && showInGraph(c)}
        onContextMenu={(e) => {
          e.preventDefault()
          const el = e.currentTarget
          // The keyboard menu key gives no pointer position: open at the row instead.
          const r = el.getBoundingClientRect()
          const keyboard = e.clientX === 0 && e.clientY === 0
          setMenu({ commit: c, x: keyboard ? r.left + 40 : e.clientX, y: keyboard ? r.bottom : e.clientY, from: el })
        }}
        aria-haspopup="menu"
        title={searching ? 'Double-click to show in the graph. Right-click for more.' : 'Right-click to check out, branch, tag, merge and more'}
      >
        {graph}
        <span className="commit-subject">
          {c.refs.filter((r) => r !== 'HEAD').map((r) => {
            const name = r.startsWith('HEAD -> ') ? r.slice(8) : r
            return <RefBadge key={r} name={r} branch={r.startsWith('tag: ') || name.endsWith('/HEAD') ? undefined : branches.find((b) => b.name === name)} />
          })}
          {search.field === 'message' || search.field === 'all' ? highlight(c.subject, q) : c.subject}
        </span>
        <span className="commit-author" title={c.email}>
          {search.field === 'author' || search.field === 'all' ? highlight(c.author, q) : c.author}
        </span>
        <span className="commit-date" title={new Date(c.timestamp).toLocaleString()}>
          {relativeTime(c.timestamp)}
        </span>
        <span className="commit-sha">
          {(search.field === 'sha' || search.field === 'all') && q && c.sha.startsWith(q.trim().toLowerCase()) ? (
            <mark>{c.sha.slice(0, 7)}</mark>
          ) : (
            c.sha.slice(0, 7)
          )}
        </span>
      </button>
    </li>
  )

  const summary = !searching
    ? null
    : search.error
      ? search.error
      : search.loading && !search.result
        ? 'Searching…'
        : results.length === 0
          ? 'No commits match.'
          : `${search.result?.truncated ? `First ${results.length}` : results.length} ${results.length === 1 ? 'commit' : 'commits'}` +
            ` on all branches${search.result?.truncated ? ': refine the search to see more' : ''}`

  return (
    <div className="split history">
      <div className="history-left">
        <form
          className="history-search"
          role="search"
          onSubmit={(e) => {
            e.preventDefault()
            void runSearch()
          }}
        >
          <input
            ref={searchRef}
            type="search"
            value={search.text}
            onChange={(e) => setSearch(e.target.value, search.field)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && search.text) {
                e.preventDefault()
                setSearch('', search.field)
              }
            }}
            placeholder="Search commits (Ctrl+F)"
            aria-label="Search commits"
            spellCheck={false}
          />
          <select
            value={search.field}
            onChange={(e) => setSearch(search.text, e.target.value as CommitSearchField)}
            aria-label="Search in"
          >
            {FIELDS.map((f) => (
              <option key={f.id} value={f.id}>
                {f.label}
              </option>
            ))}
          </select>
        </form>
        {summary && (
          <div className={`search-summary ${search.error ? 'warn' : 'muted'}`} role="status">
            {summary}
            {search.loading && search.result ? ' · updating…' : ''}
          </div>
        )}
        <ul className="commit-list" ref={listRef} aria-label={searching ? 'Search results' : 'Commits'}>
          {searching
            ? results.map((c) => row(c, <span className="search-dot" aria-hidden />, search.text))
            : commits.map((c, i) => row(c, <GraphCell row={layout.rows[i]} width={layout.width} />, ''))}
        </ul>
      </div>
      <div className="commit-detail">
        {selected && (
          <div className="commit-actions">
            <div className="commit-actions-title">
              <strong>{selected.subject}</strong>
              <span className="muted"> · {selected.sha.slice(0, 7)}</span>
            </div>
            <button disabled={!canCherryPick(selected)} title={cherryPickHint(selected)} onClick={() => cherryPick(selected)}>
              Cherry-pick
            </button>
            <button disabled={!canRevert(selected)} title={revertHint(selected)} onClick={() => revert(selected)}>
              Revert
            </button>
            <button
              disabled={!!busy || !!blocked || !head}
              title={blocked ?? `Move ${branch} to this commit (choose soft, mixed or hard next)`}
              onClick={() => openReset(selected)}
            >
              Reset…
            </button>
          </div>
        )}
        <DiffView
          text={diff}
          empty="Select a commit to see its changes"
          onOpenFile={(path, mode) => openFile(path, mode, mode === 'blame' ? (selected?.sha ?? null) : null)}
        />
      </div>

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label={`Actions for commit ${menu.commit.sha.slice(0, 7)}`}
          onClose={() => {
            menu.from.focus()
            setMenu(null)
          }}
          items={menuItems(menu.commit)}
        />
      )}
    </div>
  )
}
