import { useEffect, useRef, useState } from 'react'
import type { BranchDeleteInfo, RebasePreview } from '../../../shared/api'
import { errorMessage, useStore } from '../store'

/** After a failed store action: move its error from the app banner (hidden behind the dialog) into the dialog. */
function takeError(): string | null {
  const { error, setError } = useStore.getState()
  setError(null)
  return error
}

function useModal() {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  return ref
}

export function RenameBranchDialog() {
  const branch = useStore((s) => s.branchTarget)
  const branches = useStore((s) => s.branches)
  const busy = useStore((s) => s.busy)
  const { setDialog, renameBranch } = useStore.getState()
  const ref = useModal()
  const [name, setName] = useState(branch?.name ?? '')
  // The upstream (e.g. origin/old-name) no longer matches: by default, stop tracking it.
  const [unsetUpstream, setUnsetUpstream] = useState(true)
  const [problem, setProblem] = useState<string | null>(null)

  if (!branch) return null
  const close = () => setDialog(null)
  const trimmed = name.trim()
  const taken = trimmed !== branch.name && branches.some((b) => !b.remote && b.name === trimmed)
  const invalid = /[\s~^:?*[\\]|\.\.|@\{|^[-/.]|[/.]$|\.lock$|\/\//.test(trimmed)

  return (
    <dialog ref={ref} className="dialog" onCancel={close} aria-label={`Rename ${branch.name}`}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (trimmed === branch.name) return close()
          void renameBranch(branch.name, trimmed, !!branch.upstream && unsetUpstream).then((ok) =>
            ok ? close() : setProblem(takeError())
          )
        }}
      >
        <h2>Rename branch</h2>
        <label>
          New name for {branch.name}
          <input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            onFocus={(e) => e.currentTarget.select()}
            aria-invalid={taken || invalid}
          />
        </label>
        {taken && <p className="warn">A branch named {trimmed} already exists.</p>}
        {invalid && !taken && trimmed && <p className="warn">Branch names cannot contain spaces, “..”, or ~ ^ : ? * [ \</p>}
        {branch.upstream && (
          <label className="check rename-upstream">
            <input type="checkbox" checked={unsetUpstream} onChange={(e) => setUnsetUpstream(e.target.checked)} />
            <span>
              Stop tracking <strong>{branch.upstream}</strong>. The next push publishes the branch as{' '}
              <strong>{trimmed || '…'}</strong>. The branch on the remote is not renamed.
            </span>
          </label>
        )}
        {problem && (
          <p className="warn" role="alert">
            {problem}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!trimmed || taken || invalid || !!busy}>
            Rename
          </button>
        </div>
      </form>
    </dialog>
  )
}

export function DeleteBranchDialog() {
  const branch = useStore((s) => s.branchTarget)
  const repoId = useStore((s) => s.repoId)
  const busy = useStore((s) => s.busy)
  const { setDialog, deleteBranch } = useStore.getState()
  const ref = useModal()
  const [info, setInfo] = useState<BranchDeleteInfo | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [force, setForce] = useState(false)
  const [deleteUpstream, setDeleteUpstream] = useState(false)

  useEffect(() => {
    if (!repoId || !branch) return
    window.api.branchDeleteInfo(repoId, branch.name, branch.remote).then(setInfo, (e) => setProblem(errorMessage(e)))
  }, [repoId, branch])

  if (!branch) return null
  const close = () => setDialog(null)
  const unique = info?.uniqueCommits ?? 0
  const plural = (n: number) => `${n} commit${n === 1 ? '' : 's'}`
  const blocked = !info || info.current || (unique > 0 && !force) || !!busy

  return (
    <dialog ref={ref} className="dialog delete-branch-dialog" onCancel={close} aria-label={`Delete ${branch.name}`}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (!info) return
          void deleteBranch(branch, { force, deleteUpstream, expectedSha: info.sha }).then((ok) =>
            ok ? close() : setProblem(takeError())
          )
        }}
      >
        <h2>{branch.remote ? `Delete ${branch.name} on ${info?.remoteName ?? 'the remote'}` : `Delete branch ${branch.name}`}</h2>

        {!info && !problem && <p className="muted">Checking the branch…</p>}
        {info && branch.remote && (
          <p>
            This deletes the branch <strong>for everyone</strong> using {info.remoteName}, not just on this computer.
            Anyone with a copy can push it again.
          </p>
        )}
        {info?.current && <p className="warn">This branch is checked out. Switch to another branch first.</p>}
        {info && !info.current && unique === 0 && (
          <p className="muted">
            Every commit on {branch.name} is also on another branch{branch.remote ? '' : ' or remote branch'}, so nothing is lost.
          </p>
        )}
        {info && !info.current && unique > 0 && (
          <div className="warn-box" role="alert">
            <p>
              <strong>{plural(unique)}</strong> on {branch.name} {unique === 1 ? 'is' : 'are'} on no other branch, remote branch
              or tag.{' '}
              {branch.remote
                ? 'After this, they exist only in copies other people already fetched.'
                : 'Undo (Ctrl+Z) brings the branch back while DiffStation is open; after that only the reflog can.'}
            </p>
            <label className="check">
              <input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} />
              Delete it anyway
            </label>
          </div>
        )}
        {info && !branch.remote && info.upstream && info.upstreamExists && !info.current && (
          <label className="check delete-upstream">
            <input type="checkbox" checked={deleteUpstream} onChange={(e) => setDeleteUpstream(e.target.checked)} />
            <span>
              Also delete <strong>{info.upstream}</strong> on the remote (for everyone)
            </span>
          </label>
        )}
        {problem && (
          <p className="warn" role="alert">
            {problem}
          </p>
        )}

        <div className="dialog-actions">
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="danger" disabled={blocked}>
            {branch.remote ? 'Delete on remote' : deleteUpstream ? 'Delete local and remote' : 'Delete branch'}
          </button>
        </div>
      </form>
    </dialog>
  )
}

export function RebaseDialog() {
  const onto = useStore((s) => s.branchTarget)
  const repoId = useStore((s) => s.repoId)
  const busy = useStore((s) => s.busy)
  const { setDialog, rebaseOnto } = useStore.getState()
  const ref = useModal()
  const [preview, setPreview] = useState<RebasePreview | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [autostash, setAutostash] = useState(true)

  useEffect(() => {
    if (!repoId || !onto) return
    window.api.rebasePreview(repoId, onto.name).then(setPreview, (e) => setProblem(errorMessage(e)))
  }, [repoId, onto])

  if (!onto) return null
  const close = () => setDialog(null)
  const n = (k: number, word: string) => `${k} ${word}${k === 1 ? '' : 's'}`
  const branch = preview?.branch ?? 'the current branch'
  const upToDate = preview?.incoming === 0
  const dirty = (preview?.changedFiles ?? 0) > 0
  const someOf = (k: number, total: number) =>
    k === total ? (k === 1 ? 'It is' : 'They are') : `${k} of them ${k === 1 ? 'is' : 'are'}`

  return (
    <dialog ref={ref} className="dialog rebase-dialog" onCancel={close} aria-label={`Rebase onto ${onto.name}`}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (!preview) return
          void rebaseOnto(dirty && autostash, preview.head).then((ok) => (ok ? close() : setProblem(takeError())))
        }}
      >
        <h2>
          Rebase {branch} onto {onto.name}
        </h2>
        {!preview && !problem && <p className="muted">Checking the branches…</p>}
        {preview && !preview.blocked && (
          <>
            {upToDate ? (
              <p>
                {branch} already contains everything on {onto.name}: there is nothing to rebase.
              </p>
            ) : preview.replay === 0 ? (
              <p>
                {branch} has no commits of its own, so it simply moves forward to {onto.name} ({n(preview.incoming, 'new commit')}).
              </p>
            ) : (
              <ul className="reset-summary">
                <li>
                  {branch} picks up <strong>{n(preview.incoming, 'new commit')}</strong> from {onto.name}.
                </li>
                <li>
                  Its own <strong>{n(preview.replay, 'commit')}</strong> {preview.replay === 1 ? 'is' : 'are'} replayed on top, one by
                  one. They get new commit ids; their changes and messages stay the same.
                </li>
                {preview.merges > 0 && (
                  <li className="warn-text">
                    {n(preview.merges, 'merge commit')} in between {preview.merges === 1 ? 'is' : 'are'} flattened: only the
                    commits they brought in are replayed.
                  </li>
                )}
                {preview.pushed > 0 && (
                  <li className="warn-text">
                    {someOf(preview.pushed, preview.replay)} already pushed to {preview.upstream}. Afterwards a normal push is
                    rejected: the branch would need a force push, which rewrites it for everyone.
                  </li>
                )}
              </ul>
            )}
            {!upToDate && preview.replay > 0 && (
              <p className="muted">If a commit conflicts, the rebase stops so you can resolve it, skip that commit, or abort.</p>
            )}
            {!upToDate && dirty && (
              <label className="check delete-upstream">
                <input type="checkbox" checked={autostash} onChange={(e) => setAutostash(e.target.checked)} />
                <span>
                  Stash my {n(preview.changedFiles, 'changed file')} during the rebase and put them back after
                </span>
              </label>
            )}
          </>
        )}
        {preview?.blocked && <p className="warn">{preview.blocked}</p>}
        {problem && (
          <p className="warn" role="alert">
            {problem}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" onClick={close}>
            {upToDate ? 'Close' : 'Cancel'}
          </button>
          {!upToDate && (
            <button
              type="submit"
              className="primary"
              disabled={!preview || !!preview.blocked || (dirty && !autostash) || !!busy}
              title={dirty && !autostash ? 'Commit or stash your changes first' : undefined}
            >
              Rebase {preview?.branch ?? ''}
            </button>
          )}
        </div>
      </form>
    </dialog>
  )
}
