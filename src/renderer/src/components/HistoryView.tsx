import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { LOG_MAX, type Branch, type ChangedFile, type Commit, type CommitSearchField, type CommitSummary } from '../../../shared/api'
import { relativeTime } from '../format'
import { GraphLayout, laneColor, type GraphRow } from '../graph'
import { useStore } from '../store'
import { commitMessage, issueRefs } from '../issueRefs'
import { hostLabel, isHosted, repoHost } from '../githubHosts'
import { dragBranch, dropOnBranch } from './BranchDrop'
import { ContextMenu, type MenuItem } from './ContextMenu'
import { DiffView } from './DiffView'
import { Splitter } from './Splitter'
import { FileTree, FileViewSwitch } from './FileTree'
import { ChangesDiff, ChangesPanel } from './ChangesView'
import { Avatar } from './Avatar'
import { CommitHoverCard } from './CommitHoverCard'
import { Icon } from './Icon'
import { OperationBanner } from './OperationBanner'
import { CHANGE_LABELS } from '../format'

const ROW_H = 30
const commitFilePath = (f: ChangedFile) => f.path
const LANE_W = 24
/** The author's picture on a commit's dot. */
const AVATAR = 20
/** Lanes drawn at most; wider graphs are cut off on the right (the commits are all still listed). */
const MAX_LANES = 40
/** Rows rendered above and below the visible ones. */
const OVERSCAN = 20
/** Load more history when the last loaded commit is this many rows away. */
const LOAD_AHEAD = 150

function GraphCell({ row, width, commit }: { row: GraphRow; width: number; commit: Commit }) {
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
  const merge = row.parents.length > 1
  const shown = Math.min(width, MAX_LANES)

  return (
    <span className="graph-cell" style={{ width: shown * LANE_W, height: ROW_H }}>
      <svg className="graph" width={shown * LANE_W} height={ROW_H} aria-hidden>
        {paths.map((p, i) => (
          <path key={i} d={p.d} style={{ stroke: p.color }} strokeWidth={2} fill="none" />
        ))}
        <circle
          cx={x(row.col)}
          cy={mid}
          // A merge is a small hollow ring in the page's background colour (follows the theme);
          // any other commit is a ring in its lane's colour around the author's picture.
          r={merge ? 4 : AVATAR / 2 + 1.5}
          style={{ fill: merge ? 'var(--bg)' : laneColor(row.col), stroke: laneColor(row.col) }}
          strokeWidth={2}
        />
      </svg>
      {!merge && row.col < MAX_LANES && (
        <Avatar
          className="graph-avatar"
          name={commit.author}
          email={commit.email}
          size={AVATAR}
          style={{ left: x(row.col) - AVATAR / 2, top: mid - AVATAR / 2 }}
        />
      )}
    </span>
  )
}

/** A ref label on a commit; a branch label can be dragged onto another branch, and dropped on. */
function RefBadge({ name, branch }: { name: string; branch?: Branch }) {
  const head = name.startsWith('HEAD -> ')
  const tag = name.startsWith('tag: ')
  const label = head ? name.slice(8) : tag ? name.slice(5) : name
  const cls = head ? 'head' : tag ? 'tag' : (branch ? branch.remote : name.includes('/')) ? 'remote' : 'local'
  if (!branch)
    return (
      <span className={`ref ${cls}`}>
        {tag && <Icon name="tag" size={10} />}
        {label}
      </span>
    )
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

/** A commit's date and time as 2026-12-22 14:05, in the computer's time zone. */
const exactDate = (ms: number) => {
  const d = new Date(ms)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`
}

const tagsOn = (c: Commit) => c.refs.filter((r) => r.startsWith('tag: ')).map((r) => r.slice(5))

/**
 * The main workspace, graph first: the commit graph in the middle (with a row for uncommitted
 * changes on top), and beside it either the staging panel (Changes) or the selected commit's
 * details (History). Choosing a file shows its diff in the middle until you go back to the graph.
 */
export function GraphView() {
  const view = useStore((s) => s.view)
  const commits = useStore((s) => s.commits)
  const branches = useStore((s) => s.branches)
  const selection = useStore((s) => s.selection)
  const diff = useStore((s) => s.diff)
  const commitSummary = useStore((s) => s.commitSummary)
  const repoId = useStore((s) => s.repoId)
  const onGitHub = useStore((s) => isHosted(s.remotes))
  const site = useStore((s) => hostLabel(repoHost(s.remotes).host))
  const status = useStore((s) => s.status)
  const busy = useStore((s) => s.busy)
  const search = useStore((s) => s.search)
  const changes = view === 'changes'
  const draft = useStore((s) => (s.repoId && s.commitDrafts[s.repoId]?.summary) || '')
  // A file of the selected commit shown in the middle ('*': all of them).
  const [commitFile, setCommitFile] = useState<string | null>(null)
  const logMore = useStore((s) => s.logMore)
  const logLoadingMore = useStore((s) => s.logLoadingMore)
  const logLoaded = useStore((s) => s.logLoaded)
  const logIndexing = useStore((s) => s.logIndexing)
  const { loadMoreCommits, revealCommit } = useStore.getState()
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
    openCompare,
    savePatch,
    copyPatch
  } = useStore.getState()
  const layout = useMemo(() => new GraphLayout(commits), [commits])
  const [menu, setMenu] = useState<{ commit: Commit; x: number; y: number; from: HTMLElement } | null>(null)
  // The commit the pointer rests on: its whole message shows in a card after a moment.
  const [hover, setHover] = useState<{ commit: Commit; row: DOMRect; x: number } | null>(null)
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const endHover = () => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current)
    hoverTimer.current = null
    setHover(null)
  }
  useEffect(() => endHover, [])
  const searchRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  // A commit to scroll to once the graph is shown again ("Show in graph").
  const [reveal, setReveal] = useState<string | null>(null)
  // The part of the list on screen: only those rows (and a few around them) are rendered.
  const [viewport, setViewport] = useState({ top: 0, height: 800 })
  // A row to focus once it is rendered (keyboard navigation).
  const [focusSha, setFocusSha] = useState<string | null>(null)

  const searching = search.text.trim() !== ''
  const results = search.result?.commits ?? []

  // Esc in the middle diff goes back to the graph (not from a text field or the editor, which use Esc themselves).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || useStore.getState().dialog) return
      const t = e.target as HTMLElement
      if (t.closest('input, textarea, select, .monaco-editor, .context-menu, .terminal-panel')) return
      const s = useStore.getState()
      if (s.view === 'changes' && s.selection?.kind === 'file') s.select(null)
      else setCommitFile(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Ctrl+F (Cmd+F) searches History.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === 'f' && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && !useStore.getState().dialog) {
        e.preventDefault()
        // A diff in the middle hides the graph: go back to it first.
        const s = useStore.getState()
        if (s.view === 'changes' && s.selection?.kind === 'file') s.select(null)
        setCommitFile(null)
        setTimeout(() => {
          searchRef.current?.focus()
          searchRef.current?.select()
        })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    const el = listRef.current
    if (!el) return
    const update = () => setViewport({ top: el.scrollTop, height: el.clientHeight })
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [searching, commits.length === 0])

  const total = searching ? 0 : layout.count
  const first = Math.max(0, Math.floor(viewport.top / ROW_H) - OVERSCAN)
  const last = Math.min(total, Math.ceil((viewport.top + viewport.height) / ROW_H) + OVERSCAN)
  const visible = useMemo(() => layout.rows(first, last), [layout, first, last])

  // Near the end of what is loaded: load more.
  useEffect(() => {
    if (!searching && logMore && !logLoadingMore && last >= total - LOAD_AHEAD) void loadMoreCommits()
  }, [searching, logMore, logLoadingMore, last, total, loadMoreCommits])

  const scrollToRow = (i: number, center: boolean) => {
    const el = listRef.current
    if (!el) return
    const top = i * ROW_H
    if (center) el.scrollTop = Math.max(0, top - el.clientHeight / 2 + ROW_H / 2)
    else if (top < el.scrollTop) el.scrollTop = top
    else if (top + ROW_H > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW_H - el.clientHeight
    setViewport({ top: el.scrollTop, height: el.clientHeight })
  }

  useEffect(() => {
    if (!reveal || searching) return
    const i = layout.indexOf(reveal)
    if (i >= 0) scrollToRow(i, true)
    setReveal(null)
  }, [reveal, searching, layout])

  useEffect(() => {
    if (!focusSha) return
    const b = listRef.current?.querySelector<HTMLElement>(`[data-sha="${focusSha}"]`)
    if (b) {
      b.focus({ preventScroll: true })
      setFocusSha(null)
    }
  })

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
  const showInGraph = async (c: Commit) => {
    setSearch('', search.field)
    pick(c.sha)
    // Older than what is loaded: load more history until it is there.
    if (await revealCommit(c.sha)) setReveal(c.sha)
    else setNotice(`${c.sha.slice(0, 7)} is older than the ${useStore.getState().commits.length.toLocaleString()} newest commits History can show.`)
  }

  /** Select a commit (leaving Changes for History). */
  const pick = (sha: string) => {
    if (useStore.getState().view !== 'history') useStore.getState().setView('history')
    select({ kind: 'commit', sha })
  }

  /** ↑ ↓ Page Up / Down, Home / End: move the selection through the list. */
  const onListKey = (e: ReactKeyboardEvent<HTMLUListElement>) => {
    const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 'page', PageUp: '-page', Home: 'home', End: 'end' }[e.key]
    if (!step || e.altKey || e.ctrlKey || e.metaKey || !(e.target as HTMLElement).closest('.commit')) return
    e.preventDefault()
    const list = searching ? results : commits
    if (!list.length) return
    const page = Math.max(1, Math.floor((listRef.current?.clientHeight ?? ROW_H * 10) / ROW_H) - 1)
    const at = selectedSha ? (searching ? results.findIndex((c) => c.sha === selectedSha) : layout.indexOf(selectedSha)) : -1
    const next =
      step === 'home' ? 0 : step === 'end' ? list.length - 1 : step === 'page' ? at + page : step === '-page' ? at - page : at + (step as number)
    const i = Math.max(0, Math.min(list.length - 1, next))
    pick(list[i].sha)
    if (!searching) scrollToRow(i, false)
    setFocusSha(list[i].sha)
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

    items.push({
      label: 'Changelog since this commit…',
      separator: true,
      hint: 'Release notes of the commits after this one, up to HEAD',
      onSelect: () => useStore.getState().openChangelog(c.sha)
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

    items.push(
      { label: 'Save as patch…', separator: true, hint: 'A .patch file with its author, date and message', onSelect: () => void savePatch({ kind: 'commit', sha: c.sha }) },
      { label: 'Copy as patch', onSelect: () => void copyPatch({ kind: 'commit', sha: c.sha }) }
    )
    items.push({ label: 'Copy commit ID', separator: true, onSelect: () => copySha(c) })
    if (searching) items.push({ label: 'Show in graph', onSelect: () => showInGraph(c) })
    return items
  }

  const selectedSha = !changes && selection?.kind === 'commit' ? selection.sha : null
  const selected = selectedSha
    ? (commits.find((c) => c.sha === selectedSha) ?? results.find((c) => c.sha === selectedSha))
    : undefined


  // A commit with a branch on it is a drop target for that branch.
  const rowDrop = (c: Commit) => {
    const t = rowTarget(c, branches)
    return t ? dropOnBranch(t) : {}
  }

  const row = (c: Commit, graph: ReactNode, q: string, i?: number) => (
    <li key={c.sha} aria-posinset={i === undefined ? undefined : i + 1} aria-setsize={i === undefined ? undefined : logMore ? -1 : total}>
      <button
        data-sha={c.sha}
        className={`commit ${selectedSha === c.sha ? 'selected' : ''}`}
        style={{ height: ROW_H }}
        {...rowDrop(c)}
        onClick={() => {
          endHover()
          pick(c.sha)
        }}
        onDoubleClick={() => searching && showInGraph(c)}
        onMouseEnter={(e) => {
          const el = e.currentTarget
          const x = e.clientX
          if (hoverTimer.current) clearTimeout(hoverTimer.current)
          setHover((h) => (h && h.commit.sha !== c.sha ? null : h))
          hoverTimer.current = setTimeout(() => {
            // Still there, and no menu or drag in the way.
            if (el.matches(':hover') && !document.querySelector('.context-menu')) setHover({ commit: c, row: el.getBoundingClientRect(), x })
          }, 450)
        }}
        onMouseLeave={endHover}
        onMouseDown={endHover}
        aria-describedby={hover?.commit.sha === c.sha ? 'commit-hover-card' : undefined}
        onContextMenu={(e) => {
          e.preventDefault()
          endHover()
          const el = e.currentTarget
          // The keyboard menu key gives no pointer position: open at the row instead.
          const r = el.getBoundingClientRect()
          const keyboard = e.clientX === 0 && e.clientY === 0
          setMenu({ commit: c, x: keyboard ? r.left + 40 : e.clientX, y: keyboard ? r.bottom : e.clientY, from: el })
        }}
        aria-haspopup="menu"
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
          <span className="commit-date-exact"> · {exactDate(c.timestamp)}</span>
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

  const files = status?.files ?? []
  const operation = status?.operation ?? null
  const conflicts = files.filter((f) => f.conflicted).length
  const fileOpen = changes ? selection?.kind === 'file' : !!(selected && commitFile)
  const headIndex = head ? layout.indexOf(head) : -1
  const headCol = headIndex >= 0 ? (layout.rows(headIndex, headIndex + 1)[0]?.col ?? 0) : 0

  return (
    <div className="graph-root">
      {operation && <OperationBanner operation={operation} conflicts={conflicts} />}
      <div className="graph-ws">
        <section className="graph-center" aria-label="Commit graph">
          {fileOpen && (
            <div className="center-diff">
              <div className="center-diff-bar">
                <button
                  className="ghost back-button"
                  onClick={() => (changes ? select(null) : setCommitFile(null))}
                  title="Back to the graph (Esc)"
                >
                  <Icon name="back" /> Graph
                </button>
                <span className="center-diff-path">
                  {changes && selection?.kind === 'file'
                    ? `${selection.path}${selection.staged ? ' · staged' : ''}`
                    : commitFile === '*'
                      ? `All changes in ${selected?.sha.slice(0, 7)}`
                      : `${commitFile} · ${selected?.sha.slice(0, 7)}`}
                </span>
              </div>
              {changes ? (
                <ChangesDiff />
              ) : (
                <CommitFileDiff
                  repoId={repoId}
                  summary={commitSummary}
                  sha={selected!.sha}
                  file={commitFile!}
                  onOpenFile={(path, mode) => openFile(path, mode, mode === 'blame' ? (selected?.sha ?? null) : null)}
                />
              )}
            </div>
          )}
          <div className="history-left" hidden={fileOpen}>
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
              <select value={search.field} onChange={(e) => setSearch(search.text, e.target.value as CommitSearchField)} aria-label="Search in">
                {FIELDS.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="history-changelog"
                onClick={() => useStore.getState().openChangelog()}
                title="Create a changelog: the commits since the last tag (or any range) as release notes"
              >
                Changelog…
              </button>
            </form>
            {summary && (
              <div className={`search-summary ${search.error ? 'warn' : 'muted'}`} role="status">
                {summary}
                {search.loading && search.result ? ' · updating…' : ''}
              </div>
            )}
            {!searching && (
              <button
                className={`commit wip-row ${changes ? 'selected' : ''}`}
                style={{ height: ROW_H }}
                onClick={() => useStore.getState().setView('changes')}
                aria-pressed={changes}
                title="Your uncommitted changes: stage and commit them"
              >
                <svg className="graph" width={Math.max(1, Math.min(layout.width, MAX_LANES)) * LANE_W} height={ROW_H} aria-hidden>
                  {headIndex === 0 && (
                    <path d={`M${LANE_W / 2 + headCol * LANE_W} ${ROW_H / 2 + AVATAR / 2} V${ROW_H}`} className="wip-line" strokeWidth={2} fill="none" />
                  )}
                  <circle cx={LANE_W / 2 + headCol * LANE_W} cy={ROW_H / 2} r={AVATAR / 2} className="wip-dot" strokeWidth={2} />
                </svg>
                <span className="commit-subject">
                  <span className="wip-label">WIP</span>
                  {files.length === 0 ? (
                    <span className="muted">No uncommitted changes</span>
                  ) : (
                    <>
                      {draft.trim() || 'Uncommitted changes'}
                      <span className="wip-count" title={`${files.length} changed ${files.length === 1 ? 'file' : 'files'}`}>
                        <Icon name="changes" size={12} /> {files.length}
                      </span>
                    </>
                  )}
                </span>
              </button>
            )}
            {logIndexing && !searching && (
              <div className="history-indexing muted" role="status">
                Speeding up history for this large repository (writing Git&rsquo;s commit-graph, once)…
              </div>
            )}
            {commits.length === 0 && !searching ? (
              <div className="diff empty">{logLoaded ? 'No commits yet' : 'Loading commits…'}</div>
            ) : (
              <ul
                className="commit-list"
                ref={listRef}
                aria-label={searching ? 'Search results' : 'Commits'}
                onScroll={(e) => {
                  setViewport({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })
                  if (hover || hoverTimer.current) endHover()
                }}
                onKeyDown={onListKey}
              >
                {/* Rows above and below the rendered ones are empty space of the same height. (Not
                    padding: a flex item's padding doesn't shrink, so the list would stop scrolling.) */}
                {!searching && first > 0 && <li className="commit-list-spacer" aria-hidden style={{ height: first * ROW_H }} />}
                {searching
                  ? results.map((c) => row(c, <span className="search-dot" aria-hidden />, search.text))
                  : visible.map((r, k) => row(commits[first + k], <GraphCell row={r} width={layout.width} commit={commits[first + k]} />, '', first + k))}
                {!searching && last < total && <li className="commit-list-spacer" aria-hidden style={{ height: (total - last) * ROW_H }} />}
                {!searching && last === total && (logMore || logLoadingMore || total >= LOG_MAX) && (
                  <li className="commit-list-end muted" style={{ height: ROW_H }}>
                    {logMore || logLoadingMore ? 'Loading more commits…' : `Showing the newest ${total.toLocaleString()} commits.`}
                  </li>
                )}
              </ul>
            )}
          </div>
        </section>

        <aside className="graph-side" aria-label={changes ? 'Uncommitted changes' : 'Commit details'}>
          {changes ? (
            <ChangesPanel />
          ) : selected ? (
            <CommitPanel
              commit={selected}
              summary={commitSummary}
              openFile={commitFile}
              onOpenFile={setCommitFile}
              actions={
                <>
                  <button disabled={!canCherryPick(selected)} title={cherryPickHint(selected)} onClick={() => cherryPick(selected)}>
                    <Icon name="cherry" /> Cherry-pick
                  </button>
                  <button disabled={!canRevert(selected)} title={revertHint(selected)} onClick={() => revert(selected)}>
                    <Icon name="revert" /> Revert
                  </button>
                  <button
                    disabled={!!busy || !!blocked || !head}
                    title={blocked ?? `Move ${branch} to this commit (choose soft, mixed or hard next)`}
                    onClick={() => openReset(selected)}
                  >
                    <Icon name="reset" /> Reset…
                  </button>
                  <button title="Save this commit as a .patch file (author, date and message kept)" onClick={() => void savePatch({ kind: 'commit', sha: selected.sha })}>
                    <Icon name="patch" /> Patch…
                  </button>
                </>
              }
              issues={onGitHub ? <IssueChips show={diff} sha={selected.sha} site={site} /> : null}
              onCopy={() => copySha(selected)}
            />
          ) : (
            <div className="side-empty">
              <Icon name="graph" size={28} />
              <p>Select a commit to see who made it, what it changed and what you can do with it.</p>
              <p className="muted">Or pick the WIP row to stage and commit your changes.</p>
            </div>
          )}
        </aside>
        <Splitter id="graph-side" kind="width" pane="last" min={280} minRest={420} label="Resize the side panel" />
      </div>

      {hover && !menu && (
        <CommitHoverCard
          repoId={useStore.getState().repoId}
          commit={hover.commit}
          row={hover.row}
          x={hover.x}
          hint={searching ? 'Click for details · double-click to show it in the graph · right-click for more' : 'Click for details · right-click to check out, branch, tag, merge and more'}
        />
      )}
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

/** Diffs of commit files already shown (a commit's never change), newest last. */
const commitDiffs = new Map<string, string>()
const COMMIT_DIFFS_KEPT = 40

/** One file of a commit's diff (or all of it), loaded when it is shown in the middle. */
function CommitFileDiff({
  repoId,
  summary,
  sha,
  file,
  onOpenFile
}: {
  repoId: string | null
  summary: CommitSummary | null
  sha: string
  file: string
  onOpenFile: (path: string, mode: 'history' | 'blame') => void
}) {
  const ready = summary?.sha === sha
  const entry = ready && file !== '*' ? summary.files.find((f) => f.path === file) : undefined
  const key = `${repoId}\0${sha}\0${file}`
  const [loaded, setLoaded] = useState<{ key: string; text: string; error?: string } | null>(null)
  useEffect(() => {
    if (!repoId || !ready || (file !== '*' && !entry)) return
    const kept = commitDiffs.get(key)
    if (kept !== undefined) {
      setLoaded({ key, text: kept })
      return
    }
    let live = true
    const request = file === '*' ? window.api.showCommit(repoId, sha) : window.api.commitFileDiff(repoId, sha, entry!.path, entry!.oldPath ?? null)
    request.then(
      (text) => {
        commitDiffs.set(key, text)
        while (commitDiffs.size > COMMIT_DIFFS_KEPT) commitDiffs.delete(commitDiffs.keys().next().value!)
        if (live) setLoaded({ key, text })
      },
      (e: unknown) => live && setLoaded({ key, text: '', error: e instanceof Error ? e.message : String(e) })
    )
    return () => {
      live = false
    }
  }, [key, ready, entry])
  const shown = loaded?.key === key ? loaded : null
  const empty = !ready || (!shown && (file === '*' || entry)) ? 'Loading…' : shown?.error ? `Could not load the diff: ${shown.error}` : 'This file has no changes to show'
  return <DiffView text={shown?.text ?? ''} empty={empty} onOpenFile={onOpenFile} />
}

const NO_FILES: ChangedFile[] = []

/** The selected commit: message, author, IDs, actions and the files it changed. */
function CommitPanel({
  commit,
  summary,
  openFile,
  onOpenFile,
  actions,
  issues,
  onCopy
}: {
  commit: Commit
  summary: CommitSummary | null
  openFile: string | null
  onOpenFile: (file: string | null) => void
  actions: ReactNode
  issues: ReactNode
  onCopy: () => void
}) {
  const ready = summary?.sha === commit.sha
  const files = ready ? summary.files : NO_FILES
  const body = useMemo(() => {
    if (!ready) return ''
    const message = commitMessage(summary.show)
    const nl = message.indexOf('\n')
    return nl < 0 ? '' : message.slice(nl + 1).trim()
  }, [summary, ready])
  // A different commit: back to the graph.
  useEffect(() => onOpenFile(null), [commit.sha])

  const added = files.reduce((n, f) => n + f.added, 0)
  const removed = files.reduce((n, f) => n + f.removed, 0)

  return (
    <div className="commit-panel">
      <div className="commit-panel-head">
        <h2 className="commit-panel-subject">{commit.subject}</h2>
        {body && <pre className="commit-panel-body">{body}</pre>}
        <div className="commit-panel-author">
          <Avatar name={commit.author} email={commit.email} size={36} />
          <span className="commit-panel-who">
            <strong title={commit.email}>{commit.author}</strong>
            <span className="muted" title={new Date(commit.timestamp).toLocaleString()}>
              {relativeTime(commit.timestamp)} · {new Date(commit.timestamp).toLocaleString()}
            </span>
          </span>
        </div>
        <div className="commit-panel-ids">
          <button className="sha-chip" onClick={onCopy} title="Copy the full commit ID">
            <Icon name="copy" size={12} /> {commit.sha.slice(0, 10)}
          </button>
          {commit.parents.length > 0 && (
            <span className="muted">
              {commit.parents.length > 1 ? 'parents' : 'parent'} {commit.parents.map((p) => p.slice(0, 7)).join(', ')}
            </span>
          )}
        </div>
        <div className="commit-actions">{actions}</div>
        {issues}
      </div>
      <div className="commit-panel-files">
        <header>
          <h3>
            {ready ? `${files.length} ${files.length === 1 ? 'file' : 'files'} changed` : 'Loading files…'}
            {ready && files.length > 0 && (
              <span className="file-stats">
                <span className="diff-added">+{added}</span> <span className="diff-removed">−{removed}</span>
              </span>
            )}
          </h3>
          <FileViewSwitch trees={[{ id: 'commit', items: files, pathOf: commitFilePath }]} />
          <button className={`small ${openFile === '*' ? 'active' : ''}`} disabled={!ready || files.length === 0} onClick={() => onOpenFile('*')}>
            View all
          </button>
        </header>
        <FileTree
          id="commit"
          label="Changed files"
          items={files}
          pathOf={commitFilePath}
          renderFile={(f, o) => {
            const info = CHANGE_LABELS[f.change]
            const slash = f.path.lastIndexOf('/')
            return (
              <li className={`file ${openFile === f.path ? 'selected' : ''}`}>
                <button
                  className="file-main"
                  onClick={() => onOpenFile(f.path)}
                  title={f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}
                  aria-current={openFile === f.path ? 'true' : undefined}
                >
                  <span className={`badge ${info?.cls ?? 'mod'}`} title={info?.label}>
                    {f.change}
                  </span>
                  <span className="file-name">{f.path.slice(slash + 1)}</span>
                  {slash > 0 && !o.tree && <span className="file-dir">{f.path.slice(0, slash)}</span>}
                  <span className="file-delta">
                    {f.binary ? (
                      <span className="muted">bin</span>
                    ) : (
                      <>
                        {f.added > 0 && <span className="diff-added">+{f.added}</span>}
                        {f.removed > 0 && <span className="diff-removed">−{f.removed}</span>}
                      </>
                    )}
                  </span>
                </button>
              </li>
            )
          }}
        />
      </div>
    </div>
  )
}

/** The issues the selected commit's message refers to; each opens in the Issues view. */
function IssueChips({ show, sha, site }: { show: string; sha: string; site: string }) {
  // The diff text may still be the previous commit's: only read it once it is this one's.
  const refs = useMemo(() => (show.startsWith(`commit ${sha}`) ? issueRefs(commitMessage(show)) : []), [show, sha])
  if (!refs.length) return null
  return (
    <div className="issue-chips" aria-label="Linked issues">
      <span className="muted">Issues</span>
      {refs.slice(0, 6).map((r) => (
        <button
          key={r.number}
          className="issue-chip"
          title={r.closes ? `Closes #${r.number} on ${site}: show it` : `Refers to #${r.number} on ${site}: show it`}
          onClick={() => useStore.getState().openIssue(r.number)}
        >
          {r.closes ? `Closes #${r.number}` : `#${r.number}`}
        </button>
      ))}
    </div>
  )
}
