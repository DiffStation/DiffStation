import { useEffect, useMemo, useRef, useState } from 'react'
import { useIssueSuggest } from './IssueSuggest'
import type { FileStatus } from '../../../shared/api'
import { supportedLineActions } from '../../../shared/patch'
import { CHANGE_LABELS } from '../format'
import { moveUndo, useStore } from '../store'
import { ContextMenu } from './ContextMenu'
import { DiffView } from './DiffView'
import { MergeEditor } from './MergeEditor'
import { Icon } from './Icon'
import { FileTree, FileViewSwitch, type FileRowOptions } from './FileTree'

const statusPath = (f: FileStatus) => f.path
const unstagedKey = (f: FileStatus) => `false:${f.path}`
const stagedKey = (f: FileStatus) => `true:${f.path}`
import { Splitter } from './Splitter'

/** The diff of the selected changed file (or the merge editor for a conflicted one), shown in the middle. */
export function ChangesDiff() {
  const status = useStore((s) => s.status)
  const selection = useStore((s) => s.selection)
  const diff = useStore((s) => s.diff)
  const busy = useStore((s) => s.busy)
  const repoId = useStore((s) => s.repoId)
  const { applyLines, openFile } = useStore.getState()
  const files = status?.files ?? []
  const conflictedSelection =
    selection?.kind === 'file' && !selection.staged && files.some((f) => f.conflicted && f.path === selection.path)
      ? selection.path
      : null
  // Line actions for the selected file's diff (none for conflicts, binary files, deleted files…).
  const lineActions = useMemo(
    () => (selection?.kind === 'file' && diff ? supportedLineActions(diff, selection.staged ? 'staged' : 'unstaged') : []),
    [selection, diff]
  )
  return conflictedSelection && repoId ? (
    <MergeEditor repoId={repoId} path={conflictedSelection} />
  ) : (
    <DiffView
      text={diff}
      empty={files.length === 0 ? 'No local changes' : 'Select a file to see its changes'}
      actions={lineActions}
      onLineAction={applyLines}
      busy={!!busy}
      onOpenFile={(path, mode) => openFile(path, mode)}
    />
  )
}

/** The staging lists and the commit box: the right-hand panel while "uncommitted changes" is selected. */
export function ChangesPanel() {
  const status = useStore((s) => s.status)
  const commits = useStore((s) => s.commits)
  const selection = useStore((s) => s.selection)
  const busy = useStore((s) => s.busy)
  const identity = useStore((s) => s.identity)
  const { select, run, setDialog, openFile, savePatch, copyPatch, openPatch } = useStore.getState()
  const [fileMenu, setFileMenu] = useState<{ file: FileStatus; staged: boolean; many: boolean; x: number; y: number; from: HTMLElement } | null>(null)
  const [panelMenu, setPanelMenu] = useState<{ x: number; y: number; from: HTMLElement } | null>(null)
  // Files picked with Ctrl / Shift+click, in one list at a time, for acting on them together.
  // `anchor` is where a Shift+click range starts.
  const [picked, setPicked] = useState<{ staged: boolean; paths: string[]; anchor: string } | null>(null)
  // Each list's files in the order they are listed (long lists draw only some of their rows).
  const stagedOrder = useRef<FileStatus[]>([])
  const unstagedOrder = useRef<FileStatus[]>([])
  const api = window.api

  // The message is kept in the store, per repository, so it survives switching views (and issues can add to it).
  const summary = useStore((s) => (s.repoId && s.commitDrafts[s.repoId]?.summary) || '')
  const description = useStore((s) => (s.repoId && s.commitDrafts[s.repoId]?.description) || '')
  const setSummary = (v: string | ((old: string) => string)) => {
    const cur = useStore.getState()
    const old = (cur.repoId && cur.commitDrafts[cur.repoId]?.summary) || ''
    cur.setCommitDraft({ summary: typeof v === 'function' ? v(old) : v })
  }
  const setDescription = (v: string | ((old: string) => string)) => {
    const cur = useStore.getState()
    const old = (cur.repoId && cur.commitDrafts[cur.repoId]?.description) || ''
    cur.setCommitDraft({ description: typeof v === 'function' ? v(old) : v })
  }
  const summarySuggest = useIssueSuggest<HTMLInputElement>(summary, setSummary)
  const descriptionSuggest = useIssueSuggest<HTMLTextAreaElement>(description, setDescription)
  const [amend, setAmend] = useState(false)

  const files = status?.files ?? []
  const unstaged = files.filter((f) => f.worktree !== null || f.conflicted)
  const staged = files.filter((f) => f.index !== null && !f.conflicted)
  const conflicts = files.filter((f) => f.conflicted).length
  const headCommit = commits.find((c) => c.sha === status?.branch.oid)
  const operation = status?.operation ?? null

  // Prefill the commit message Git prepared for a merge / cherry-pick / revert.
  const preparedMessage = operation?.message ?? null
  useEffect(() => {
    if (!preparedMessage) return
    const [first, ...rest] = preparedMessage.split('\n')
    setSummary((s) => s || first)
    setDescription((d) => d || rest.join('\n').trim())
  }, [preparedMessage])

  // Unstaging a rename must also restore the old path in the index.
  const withOldPaths = (list: FileStatus[]) => list.flatMap((f) => (f.oldPath ? [f.path, f.oldPath] : [f.path]))

  const stage = (list: FileStatus[]) => void run('Staging', (id) => api.stage(id, withOldPaths(list)))
  const unstage = (list: FileStatus[]) => void run('Unstaging', (id) => api.unstage(id, withOldPaths(list)))
  const discard = (list: FileStatus[], all = false) => {
    if (list.length === 0) return
    const names = all ? `all unstaged changes (${list.length} ${list.length === 1 ? 'file' : 'files'})` : list.length === 1 ? `changes to "${list[0].path}"` : `changes to ${list.length} files`
    if (!confirm(`Discard ${names}?\n\nThis can't be undone. New files are moved to the Recycle Bin / Trash. Staged changes are kept.`)) return
    void run('Discarding', (id) =>
      api.discard(
        id,
        list.map((f) => ({ path: f.path, untracked: f.worktree === '?' }))
      )
    )
  }

  // A merge can be committed with nothing staged (e.g. the result equals the current branch).
  const canCommit =
    !busy && summary.trim() !== '' && conflicts === 0 && (staged.length > 0 || amend || operation?.kind === 'merge')
  const who = identity?.effective
  const identityMissing = identity !== null && (!who?.name || !who?.email)

  const doCommit = async () => {
    if (!canCommit) return
    if (identityMissing) {
      setDialog('identity')
      return
    }
    const message = description.trim() ? `${summary.trim()}\n\n${description.trim()}` : summary.trim()
    // Undo puts the changes back as staged (soft), so nothing in the working copy is touched.
    const undo = moveUndo(amend ? `amend of “${headCommit?.subject ?? 'the last commit'}”` : `commit “${summary.trim()}”`, 'soft')
    if (await run(amend ? 'Amending' : 'Committing', (id) => api.commit(id, message, amend), undo)) {
      setSummary('')
      setDescription('')
      setAmend(false)
    }
  }

  const toggleAmend = (on: boolean) => {
    setAmend(on)
    if (on && !summary && headCommit) setSummary(headCommit.subject)
  }

  // The picked files that are still in their list (staging or discarding removes them).
  const pickedIn = (isStaged: boolean) =>
    picked && picked.staged === isStaged ? (isStaged ? staged : unstaged).filter((f) => picked.paths.includes(f.path)) : []
  const pickedStaged = pickedIn(true)
  const pickedUnstaged = pickedIn(false)
  /** Two or more files picked in this list: the list's actions then apply to them. */
  const many = (isStaged: boolean) => (isStaged ? pickedStaged : pickedUnstaged).length > 1
  const plainOf = (list: FileStatus[]) => list.filter((f) => !f.conflicted)

  const isSelected = (f: FileStatus, isStaged: boolean) =>
    many(isStaged)
      ? (isStaged ? pickedStaged : pickedUnstaged).some((p) => p.path === f.path)
      : selection?.kind === 'file' && selection.path === f.path && selection.staged === isStaged

  /** A click on a file: plain shows its diff; Ctrl (Cmd) adds or removes it; Shift picks the range. */
  const clickFile = (e: React.MouseEvent<HTMLElement>, f: FileStatus, isStaged: boolean) => {
    const add = e.ctrlKey || e.metaKey
    const same = picked?.staged === isStaged ? picked : null
    if (e.shiftKey && same) {
      // The range in the order the rows are listed (list or tree).
      const order = (isStaged ? stagedOrder : unstagedOrder).current.map((file) => file.path)
      const a = order.indexOf(same.anchor)
      const b = order.indexOf(f.path)
      if (a >= 0 && b >= 0) {
        const range = order.slice(Math.min(a, b), Math.max(a, b) + 1)
        setPicked({ staged: isStaged, paths: add ? [...new Set([...same.paths, ...range])] : range, anchor: same.anchor })
        return
      }
    }
    if (add) {
      // Start from the file whose diff is shown, so Ctrl+click on a second file picks both.
      const base = same?.paths ?? (selection?.kind === 'file' && selection.staged === isStaged ? [selection.path] : [])
      const paths = base.includes(f.path) ? base.filter((p) => p !== f.path) : [...base, f.path]
      setPicked({ staged: isStaged, paths, anchor: f.path })
      return
    }
    setPicked({ staged: isStaged, paths: [f.path], anchor: f.path })
    select({ kind: 'file', path: f.path, staged: isStaged, untracked: !isStaged && f.worktree === '?' })
  }

  /** Right-click on one of several picked files: act on all of them. */
  const manyMenu = (isStaged: boolean) => {
    const list = isStaged ? pickedStaged : pickedUnstaged
    const plain = plainOf(list)
    const copy = { label: `Copy ${list.length} paths`, separator: true, onSelect: () => void navigator.clipboard.writeText(list.map((f) => f.path).join('\n')) }
    return isStaged
      ? [{ label: `Unstage ${list.length} files`, disabled: !!busy, onSelect: () => unstage(list) }, copy]
      : [
          { label: `Stage ${plain.length} ${plain.length === 1 ? 'file' : 'files'}`, hint: plain.length < list.length ? 'Conflicted files: mark each resolved' : undefined, disabled: !!busy || plain.length === 0, onSelect: () => stage(plain) },
          { label: `Discard changes to ${plain.length} ${plain.length === 1 ? 'file' : 'files'}…`, disabled: !!busy || plain.length === 0, onSelect: () => discard(plain) },
          copy
        ]
  }
  /** Right-click on a single file: its stage / unstage / discard, above history and blame. */
  const oneMenu = (f: FileStatus, isStaged: boolean) =>
    isStaged
      ? [{ label: 'Unstage', disabled: !!busy, onSelect: () => unstage([f]) }]
      : f.conflicted
        ? []
        : [
            { label: 'Stage', disabled: !!busy, onSelect: () => stage([f]) },
            { label: 'Discard changes…', disabled: !!busy, onSelect: () => discard([f]) }
          ]

  const fileRow = (f: FileStatus, isStaged: boolean, opts: FileRowOptions = { depth: 0, tree: false }) => {
    const code = isStaged ? f.index! : f.conflicted ? 'U' : f.worktree!
    const info = CHANGE_LABELS[code]
    const slash = f.path.lastIndexOf('/')
    return (
      <li key={`${isStaged}:${f.path}`} className={`file ${isSelected(f, isStaged) ? 'selected' : ''}`} data-path={f.path}>
        <button
          className="file-main"
          onClick={(e) => clickFile(e, f, isStaged)}
          aria-selected={isSelected(f, isStaged)}
          title={`${f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}\nCtrl+click: pick more files · Shift+click: pick a range`}
          onContextMenu={(e) => {
            e.preventDefault()
            const el = e.currentTarget
            const r = el.getBoundingClientRect()
            const keyboard = e.clientX === 0 && e.clientY === 0
            // A right-click outside the picked files acts on that file alone.
            const inPicked = many(isStaged) && (isStaged ? pickedStaged : pickedUnstaged).some((p) => p.path === f.path)
            if (!inPicked && picked && (picked.staged !== isStaged || picked.paths.length > 1)) setPicked(null)
            setFileMenu({ file: f, staged: isStaged, many: inPicked, x: keyboard ? r.left + 40 : e.clientX, y: keyboard ? r.bottom : e.clientY, from: el })
          }}
        >
          <span className={`badge ${info.cls}`} title={info.label}>
            {code === '?' ? 'N' : code}
          </span>
          <span className="file-name">{f.path.slice(slash + 1)}</span>
          {slash > 0 && !opts.tree && <span className="file-dir">{f.path.slice(0, slash)}</span>}
        </button>
        <span className="file-actions">
          {isStaged ? (
            <button className="icon" disabled={!!busy} onClick={() => unstage([f])} title="Unstage">
              −
            </button>
          ) : (
            <>
              {!f.conflicted && (
                <button className="icon danger" disabled={!!busy} onClick={() => discard([f])} title="Discard changes">
                  ↺
                </button>
              )}
              <button
                className="icon"
                disabled={!!busy}
                onClick={() => {
                  if (
                    f.conflicted &&
                    !confirm(
                      `Mark "${f.path}" as resolved as it is now?\n\nMake sure the file no longer contains conflict markers (<<<<<<<, =======, >>>>>>>). To merge it here instead, select it and use the merge editor.`
                    )
                  )
                    return
                  stage([f])
                }}
                title={f.conflicted ? 'Mark as resolved' : 'Stage'}
              >
                +
              </button>
            </>
          )}
        </span>
      </li>
    )
  }

  return (
    <div className="changes-panel">
        <div className="panel-head">
          <h2>
            <Icon name="changes" /> Uncommitted changes
            <FileViewSwitch
              trees={[
                { id: 'changes-unstaged', items: unstaged, pathOf: statusPath },
                { id: 'changes-staged', items: staged, pathOf: statusPath }
              ]}
            />
            <button
              type="button"
              className="ghost icon-only panel-more"
              aria-label="More: patches"
              aria-haspopup="menu"
              aria-expanded={!!panelMenu}
              title="Save your changes as a patch, or apply one"
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect()
                setPanelMenu({ x: r.right - 220, y: r.bottom + 2, from: e.currentTarget })
              }}
            >
              <Icon name="more" />
            </button>
          </h2>
          <span className="muted">
            {files.length === 0 ? 'Nothing to commit' : `${files.length} ${files.length === 1 ? 'file' : 'files'} on ${status?.branch.head ?? 'HEAD'}`}
          </span>
        </div>
        <div
          className="changes-pane"
          onKeyDown={(e) => {
            if (e.key === 'Escape' && picked && picked.paths.length > 1) {
              e.stopPropagation()
              setPicked(null)
            }
          }}
        >
          <section className="file-section">
            <header>
              <h3>Staged <span className="pill">{staged.length}</span></h3>
              {staged.length > 0 && (
                <span className="section-actions">
                  {many(true) ? (
                    <button className="small" disabled={!!busy} onClick={() => unstage(pickedStaged)} title="Unstage the picked files">
                      Unstage {pickedStaged.length}
                    </button>
                  ) : (
                    <button className="small" disabled={!!busy} onClick={() => unstage(staged)}>
                      Unstage all
                    </button>
                  )}
                </span>
              )}
            </header>
            <FileTree
              id="changes-staged"
              label="Staged files"
              items={staged}
              pathOf={statusPath}
              keyOf={stagedKey}
              orderRef={stagedOrder}
              renderFile={(f, o) => fileRow(f, true, o)}
              folderActions={(list, path) => (
                <button className="icon" disabled={!!busy} onClick={() => unstage(list)} title={`Unstage ${path}/`}>
                  −
                </button>
              )}
            />
          </section>

          <section className="file-section">
            <header>
              <h3>Unstaged <span className="pill">{unstaged.length}</span></h3>
              {unstaged.length > 0 && (
                <span className="section-actions">
                  {many(false) ? (
                    <>
                      <button
                        className="small danger"
                        disabled={!!busy || plainOf(pickedUnstaged).length === 0}
                        onClick={() => discard(plainOf(pickedUnstaged))}
                        title="Discard the changes to the picked files"
                      >
                        Discard {plainOf(pickedUnstaged).length}
                      </button>
                      <button
                        className="small"
                        disabled={!!busy || plainOf(pickedUnstaged).length === 0}
                        onClick={() => stage(plainOf(pickedUnstaged))}
                        title="Stage the picked files (conflicted files are marked resolved one by one)"
                      >
                        Stage {plainOf(pickedUnstaged).length}
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        className="small danger"
                        disabled={!!busy || plainOf(unstaged).length === 0}
                        onClick={() => discard(plainOf(unstaged), true)}
                        title="Discard every unstaged change (staged changes are kept)"
                      >
                        Discard all
                      </button>
                      <button className="small" disabled={!!busy} onClick={() => stage(unstaged)}>
                        Stage all
                      </button>
                    </>
                  )}
                </span>
              )}
            </header>
            <FileTree
              id="changes-unstaged"
              label="Unstaged files"
              items={unstaged}
              pathOf={statusPath}
              keyOf={unstagedKey}
              orderRef={unstagedOrder}
              renderFile={(f, o) => fileRow(f, false, o)}
              folderActions={(list, path) => {
                const plain = list.filter((f) => !f.conflicted)
                return (
                  plain.length > 0 && (
                    <>
                      <button className="icon danger" disabled={!!busy} onClick={() => discard(plain)} title={`Discard changes in ${path}/`}>
                        ↺
                      </button>
                      <button className="icon" disabled={!!busy} onClick={() => stage(plain)} title={`Stage ${path}/`}>
                        +
                      </button>
                    </>
                  )
                )
              }}
            />
          </section>

          {operation?.kind === 'rebase' || operation?.kind === 'am' ? (
            <p className="commit-box muted">
              {operation.kind === 'rebase'
                ? 'A rebase is in progress: resolve the conflicts, then use “Continue rebase” above.'
                : 'Patches are being applied: fix the one that stopped and stage the result, then use “Continue applying patches” above (it makes the commit).'}
            </p>
          ) : (
            <form
              className="commit-box"
              onSubmit={(e) => {
                e.preventDefault()
                void doCommit()
              }}
            >
              {conflicts > 0 && <p className="warn">Resolve {conflicts} conflicted file(s) before committing.</p>}
              <div className="suggest-field">
                <input
                  ref={summarySuggest.ref}
                  value={summary}
                  onChange={(e) => {
                    setSummary(e.target.value)
                    summarySuggest.update()
                  }}
                  onKeyDown={(e) => {
                    if (summarySuggest.onKeyDown(e)) return
                  }}
                  onKeyUp={(e) => {
                    if (e.key.startsWith('Arrow') || e.key === 'Home' || e.key === 'End') summarySuggest.update()
                  }}
                  onClick={summarySuggest.update}
                  onBlur={summarySuggest.close}
                  placeholder="Summary (required)"
                  aria-label="Commit summary"
                />
                {summarySuggest.popup}
              </div>
              <div className="suggest-field">
                <textarea
                  ref={descriptionSuggest.ref}
                  value={description}
                  onChange={(e) => {
                    setDescription(e.target.value)
                    descriptionSuggest.update()
                  }}
                  onKeyDown={(e) => {
                    if (descriptionSuggest.onKeyDown(e)) return
                    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void doCommit()
                  }}
                  onKeyUp={(e) => {
                    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') descriptionSuggest.update()
                  }}
                  onClick={descriptionSuggest.update}
                  onBlur={descriptionSuggest.close}
                  placeholder="Description (Ctrl+Enter to commit; # links an issue)"
                  rows={3}
                  aria-label="Commit description"
                />
                {descriptionSuggest.popup}
              </div>
              <div className="commit-row-actions">
                <label className="check">
                  <input
                    type="checkbox"
                    checked={amend}
                    disabled={!headCommit || operation !== null}
                    onChange={(e) => toggleAmend(e.target.checked)}
                  />
                  Amend last commit
                </label>
                <button type="submit" className="primary" disabled={!canCommit}>
                  {amend ? 'Amend' : `Commit to ${status?.branch.head ?? 'HEAD'}`}
                </button>
              </div>
              {identity && (
                <p className="identity-line">
                  {identityMissing ? (
                    <span className="warn">Git doesn’t know your name and email yet.</span>
                  ) : (
                    <span className="muted" title={`${who?.name} <${who?.email}>`}>
                      Committing as {who?.name} &lt;{who?.email}&gt;
                    </span>
                  )}
                  <button type="button" className="link" onClick={() => setDialog('identity')}>
                    {identityMissing ? 'Set up' : 'Change'}
                  </button>
                </p>
              )}
            </form>
          )}
          <Splitter id="changes-lists-staged" kind="height" min={70} minRest={150} label="Resize the staged and unstaged lists" />
        </div>
      {panelMenu && (
        <ContextMenu
          x={panelMenu.x}
          y={panelMenu.y}
          label="Patches"
          onClose={() => {
            panelMenu.from.focus()
            setPanelMenu(null)
          }}
          items={[
            {
              label: 'Save all changes as a patch…',
              hint: files.length ? 'Staged and unstaged, new files included' : 'No changes',
              disabled: files.length === 0,
              onSelect: () => void savePatch({ kind: 'changes', which: 'all' })
            },
            { label: 'Save staged changes as a patch…', disabled: staged.length === 0, onSelect: () => void savePatch({ kind: 'changes', which: 'staged' }) },
            { label: 'Save unstaged changes as a patch…', disabled: unstaged.length === 0, onSelect: () => void savePatch({ kind: 'changes', which: 'unstaged' }) },
            { label: 'Copy all changes as a patch', disabled: files.length === 0, onSelect: () => void copyPatch({ kind: 'changes', which: 'all' }) },
            { label: 'Apply a patch…', separator: true, hint: 'Or drop a .patch file on the window', disabled: !!busy, onSelect: () => void openPatch() }
          ]}
        />
      )}
      {fileMenu && (
        <ContextMenu
          x={fileMenu.x}
          y={fileMenu.y}
          label={fileMenu.many ? `Actions for ${(fileMenu.staged ? pickedStaged : pickedUnstaged).length} files` : `Actions for ${fileMenu.file.path}`}
          onClose={() => {
            fileMenu.from.focus()
            setFileMenu(null)
          }}
          items={fileMenu.many ? manyMenu(fileMenu.staged) : [
            ...oneMenu(fileMenu.file, fileMenu.staged),
            {
              label: 'File history',
              separator: true,
              hint: fileMenu.file.worktree === '?' ? 'New file: no history yet' : undefined,
              disabled: fileMenu.file.worktree === '?',
              onSelect: () => openFile(fileMenu.file.path, 'history')
            },
            {
              label: 'Blame',
              hint:
                fileMenu.file.worktree === '?' || fileMenu.file.index === 'A'
                  ? 'New file: no history yet'
                  : fileMenu.file.worktree === 'D' || fileMenu.file.index === 'D'
                    ? 'Deleted file'
                    : undefined,
              disabled:
                fileMenu.file.worktree === '?' ||
                fileMenu.file.index === 'A' ||
                fileMenu.file.worktree === 'D' ||
                fileMenu.file.index === 'D',
              onSelect: () => openFile(fileMenu.file.path, 'blame')
            },
            {
              label: 'Copy path',
              onSelect: () => void navigator.clipboard.writeText(fileMenu.file.path)
            }
          ]}
        />
      )}
    </div>
  )
}
