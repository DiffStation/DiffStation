import { useMemo, useState } from 'react'
import type { Commit } from '../../../shared/api'
import { relativeTime } from '../format'
import { computeGraph, laneColor, type GraphRow } from '../graph'
import { useStore } from '../store'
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

function RefBadge({ name }: { name: string }) {
  const head = name.startsWith('HEAD -> ')
  const tag = name.startsWith('tag: ')
  const label = head ? name.slice(8) : tag ? name.slice(5) : name
  const cls = head ? 'head' : tag ? 'tag' : name.includes('/') ? 'remote' : 'local'
  return <span className={`ref ${cls}`}>{tag ? `🏷 ${label}` : label}</span>
}

export function HistoryView() {
  const commits = useStore((s) => s.commits)
  const selection = useStore((s) => s.selection)
  const diff = useStore((s) => s.diff)
  const status = useStore((s) => s.status)
  const busy = useStore((s) => s.busy)
  const { select, pickCommit, setNotice, openReset, openFile } = useStore.getState()
  const layout = useMemo(() => computeGraph(commits), [commits])
  const [menu, setMenu] = useState<{ commit: Commit; x: number; y: number; from: HTMLElement } | null>(null)

  const head = status?.branch.oid ?? null
  const branch = status?.branch.head ?? 'detached HEAD'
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

  const menuItems = (c: Commit): MenuItem[] => [
    { label: `Cherry-pick onto ${branch}`, hint: canCherryPick(c) ? undefined : cherryPickHint(c), disabled: !canCherryPick(c), onSelect: () => cherryPick(c) },
    { label: 'Revert this commit', hint: canRevert(c) ? undefined : revertHint(c), disabled: !canRevert(c), onSelect: () => revert(c) },
    { label: `Reset ${branch} to here…`, hint: blocked ?? undefined, disabled: !!busy || !!blocked || !head, onSelect: () => openReset(c) },
    { label: 'Copy commit ID', onSelect: () => copySha(c) }
  ]

  const selected = selection?.kind === 'commit' ? commits.find((c) => c.sha === selection.sha) : undefined

  if (commits.length === 0) return <div className="diff empty">No commits yet</div>

  return (
    <div className="split history">
      <ul className="commit-list">
        {commits.map((c, i) => (
          <li key={c.sha}>
            <button
              className={`commit ${selection?.kind === 'commit' && selection.sha === c.sha ? 'selected' : ''}`}
              style={{ height: ROW_H }}
              onClick={() => select({ kind: 'commit', sha: c.sha })}
              onContextMenu={(e) => {
                e.preventDefault()
                const el = e.currentTarget
                // The keyboard menu key gives no pointer position: open at the row instead.
                const r = el.getBoundingClientRect()
                const keyboard = e.clientX === 0 && e.clientY === 0
                setMenu({ commit: c, x: keyboard ? r.left + 40 : e.clientX, y: keyboard ? r.bottom : e.clientY, from: el })
              }}
              aria-haspopup="menu"
              title="Right-click for cherry-pick, revert and more"
            >
              <GraphCell row={layout.rows[i]} width={layout.width} />
              <span className="commit-subject">
                {c.refs.filter((r) => r !== 'HEAD').map((r) => (
                  <RefBadge key={r} name={r} />
                ))}
                {c.subject}
              </span>
              <span className="commit-author" title={c.email}>
                {c.author}
              </span>
              <span className="commit-date" title={new Date(c.timestamp).toLocaleString()}>
                {relativeTime(c.timestamp)}
              </span>
              <span className="commit-sha">{c.sha.slice(0, 7)}</span>
            </button>
          </li>
        ))}
      </ul>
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
