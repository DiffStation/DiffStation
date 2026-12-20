import { useEffect, useRef, useState } from 'react'
import type { PatchApplyRequest } from '../../../shared/api'
import { CHANGE_LABELS } from '../format'
import { useStore } from '../store'

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

/** What a patch file holds, whether it applies, and how to apply it. */
export function ApplyPatchDialog() {
  const patch = useStore((s) => s.patchToApply)
  const busy = useStore((s) => s.busy)
  const operation = useStore((s) => s.status?.operation ?? null)
  const branch = useStore((s) => s.status?.branch.head ?? null)
  const { setDialog, applyPatch } = useStore.getState()
  const ref = useRef<HTMLDialogElement>(null)
  const info = patch?.info
  const email = info?.format === 'email'
  const [mode, setMode] = useState<PatchApplyRequest['mode']>(email ? 'commits' : 'worktree')
  // A patch that doesn't apply as it is, but would with a 3-way merge: offer it straight away.
  const [threeWay, setThreeWay] = useState(!!info?.problem && !!info?.threeWay)

  useEffect(() => {
    ref.current?.showModal()
  }, [])

  if (!patch || !info) return null
  const close = () => {
    useStore.setState({ patchToApply: null })
    setDialog(null)
  }
  const added = info.files.reduce((n, f) => n + f.added, 0)
  const removed = info.files.reduce((n, f) => n + f.removed, 0)
  const blocked = mode === 'commits' && operation ? `Finish the ${operation.kind === 'am' ? 'patches being applied' : operation.kind} first` : null
  const wontApply = !!info.problem && !(threeWay && info.threeWay) && mode !== 'commits'

  return (
    <dialog ref={ref} className="dialog patch-dialog" onCancel={close} aria-label="Apply a patch">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void applyPatch({ mode, threeWay })
        }}
      >
        <h2>Apply a patch</h2>
        <p className="patch-file">
          <strong>{patch.name}</strong>{' '}
          <span className="muted">
            {email ? `${plural(info.commits.length, 'commit')}, ` : ''}
            {plural(info.files.length, 'file')} · <span className="diff-added">+{added}</span> <span className="diff-removed">−{removed}</span>
          </span>
        </p>

        {email && (
          <section className="patch-list" aria-label="Commits in the patch">
            <h3>Commits</h3>
            <ol>
              {info.commits.slice(0, 50).map((c, i) => (
                <li key={i} title={c.date ?? undefined}>
                  <span className="patch-subject">{c.subject}</span> <span className="muted">{c.author}</span>
                </li>
              ))}
              {info.commits.length > 50 && <li className="muted">…and {info.commits.length - 50} more</li>}
            </ol>
          </section>
        )}
        <section className="patch-list" aria-label="Files in the patch">
          <h3>Files</h3>
          <ul>
            {info.files.slice(0, 200).map((f) => {
              const label = CHANGE_LABELS[f.change]
              return (
                <li key={f.path} title={f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}>
                  <span className={`badge ${label?.cls ?? 'mod'}`} title={label?.label}>
                    {f.change}
                  </span>
                  <span className="patch-path">{f.path}</span>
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
                </li>
              )
            })}
            {info.files.length > 200 && <li className="muted">…and {info.files.length - 200} more</li>}
          </ul>
        </section>

        <p className={`patch-check ${info.problem ? 'warn' : 'ok'}`} role="status">
          {!info.problem
            ? '✓ Applies cleanly to your files.'
            : info.threeWay
              ? '! Doesn’t apply as it is, but can with a 3-way merge (you may get conflicts to resolve).'
              : '✗ Doesn’t apply to your files as they are.'}
        </p>
        {info.problem && <pre className="patch-problem">{info.problem}</pre>}

        <fieldset className="stash-mode">
          <legend>How to apply it</legend>
          {email && (
            <label className="check">
              <input type="radio" name="patch-mode" checked={mode === 'commits'} onChange={() => setMode('commits')} />
              Make the {plural(info.commits.length, 'commit')}{branch ? ` on ${branch}` : ''}, keeping their authors, dates and messages
            </label>
          )}
          <label className="check">
            <input type="radio" name="patch-mode" checked={mode === 'worktree'} onChange={() => setMode('worktree')} />
            {email ? 'Only change the files (no commits), unstaged' : 'Change the files, unstaged'}
          </label>
          <label className="check">
            <input type="radio" name="patch-mode" checked={mode === 'index'} onChange={() => setMode('index')} />
            {email ? 'Only change the files (no commits), and stage them' : 'Change the files and stage them'}
          </label>
          <label className="check patch-threeway">
            <input type="checkbox" checked={threeWay} onChange={(e) => setThreeWay(e.target.checked)} />
            If it doesn’t apply cleanly, use a 3-way merge (conflicts to resolve, changes staged)
          </label>
        </fieldset>

        <div className="dialog-actions">
          <span className="muted grow">
            {blocked ??
              (wontApply
                ? info.threeWay
                  ? 'Tick 3-way merge to apply it'
                  : 'It can’t be applied here'
                : mode === 'commits' && info.problem && !threeWay
                  ? 'Patches that don’t apply stop for you to fix, skip or abort'
                  : '')}
          </span>
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!!busy || !!blocked || wontApply}>
            {mode === 'commits' ? `Apply ${plural(info.commits.length, 'commit')}` : 'Apply changes'}
          </button>
        </div>
      </form>
    </dialog>
  )
}

/** Compare any two files and save (or copy) the difference as a patch. */
export function FilesPatchDialog() {
  const { setDialog, savePatch, copyPatch } = useStore.getState()
  const ref = useRef<HTMLDialogElement>(null)
  const [a, setA] = useState<{ name: string; text: string } | null>(null)
  const [b, setB] = useState<{ name: string; text: string } | null>(null)
  const [problem, setProblem] = useState<string | null>(null)

  useEffect(() => {
    ref.current?.showModal()
  }, [])

  const close = () => setDialog(null)
  const pick = async (set: (f: { name: string; text: string }) => void, which: string) => {
    setProblem(null)
    try {
      const f = await window.api.openTextFile(`Choose the ${which} file`, 'any')
      if (f) set(f)
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e))
    }
  }
  const source = a && b ? ({ kind: 'files', a, b } as const) : null

  return (
    <dialog ref={ref} className="dialog patch-dialog" onCancel={close} aria-label="Patch from two files">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (!source) return
          close()
          void savePatch(source)
        }}
      >
        <h2>Patch from two files</h2>
        <p className="muted">The patch turns the first file into the second. The files can be anywhere on your computer.</p>
        <div className="patch-pick">
          <span className="muted">From</span>
          <button type="button" onClick={() => void pick(setA, 'first (old)')}>
            {a ? 'Change…' : 'Choose file…'}
          </button>
          <span className="patch-pick-name">{a?.name ?? 'No file chosen'}</span>
        </div>
        <div className="patch-pick">
          <span className="muted">To</span>
          <button type="button" onClick={() => void pick(setB, 'second (new)')}>
            {b ? 'Change…' : 'Choose file…'}
          </button>
          <span className="patch-pick-name">{b?.name ?? 'No file chosen'}</span>
        </div>
        {problem && <p className="warn">{problem}</p>}
        <div className="dialog-actions">
          <span className="grow" />
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button
            type="button"
            disabled={!source}
            onClick={() => {
              if (!source) return
              close()
              void copyPatch(source)
            }}
          >
            Copy patch
          </button>
          <button type="submit" className="primary" disabled={!source}>
            Save patch…
          </button>
        </div>
      </form>
    </dialog>
  )
}
