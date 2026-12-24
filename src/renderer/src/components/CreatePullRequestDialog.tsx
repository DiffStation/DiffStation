import { useEffect, useRef, useState } from 'react'
import type { PullRequestDraft } from '../../../shared/api'
import { pullTerms } from '../../../shared/hosting'
import { DIFF_IMAGES_MARKER } from '../../../shared/diffImages'
import { hostLabel } from '../githubHosts'
import { errorMessage, useStore } from '../store'
import { useRepoHost } from '../useRepoHost'

/** Open a pull request for the current branch. */
export function CreatePullRequestDialog() {
  const repoId = useStore((s) => s.repoId)
  const busy = useStore((s) => s.busy)
  const where = useRepoHost()
  const terms = pullTerms(where.kind)
  const site = hostLabel(where.host)
  const { setDialog, createPull, setError, setView, selectPull } = useStore.getState()
  const ref = useRef<HTMLDialogElement>(null)
  const [draft, setDraft] = useState<PullRequestDraft | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [base, setBase] = useState('')
  const [isDraft, setIsDraft] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  /** Ask the diff images workflow for pictures of the drawings and models it changes. */
  const [images, setImages] = useState(true)
  /** Workflow files just written to the working copy. */
  const [added, setAdded] = useState<string[] | null>(null)

  useEffect(() => {
    ref.current?.showModal()
  }, [])

  useEffect(() => {
    if (!repoId) return
    window.api.pullRequestDraft(repoId).then(
      (d) => {
        setDraft(d)
        setTitle(d.suggestedTitle)
        setBody(d.suggestedBody)
        setBase(d.defaultBase)
      },
      (e) => setLoadError(errorMessage(e))
    )
  }, [repoId])

  const close = () => setDialog(null)
  const pushFirst = !!draft && !draft.pushed
  const sameAsBase = !!draft && draft.branch === base
  const pictures = draft?.diffImages?.files.length ? draft.diffImages : null
  const withImages = !!pictures && images

  const addWorkflows = async () => {
    if (!repoId) return
    try {
      setAdded(await window.api.addDiffImagesWorkflows(repoId))
    } catch (e) {
      setProblem(errorMessage(e))
    }
  }

  const submit = async () => {
    if (!draft) return
    setProblem(null)
    const text = withImages && !body.includes(DIFF_IMAGES_MARKER) ? `${body.trimEnd()}\n\n${DIFF_IMAGES_MARKER}`.trimStart() : body
    const ok = await createPull({ title, body: text, base, draft: isDraft }, pushFirst)
    if (ok) return close()
    // The error went to the app banner, hidden behind this dialog: show it here instead.
    setProblem(useStore.getState().error)
    setError(null)
  }

  return (
    <dialog ref={ref} className="dialog create-pr-dialog" onCancel={close} aria-label={`Create a ${terms.one}`}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <h2>Create a {terms.one}</h2>
        {loadError && (
          <p className="warn" role="alert">
            {loadError}
          </p>
        )}
        {!draft && !loadError && <p className="muted">Loading…</p>}

        {draft && draft.existing && (
          <div className="warn-box">
            <p>
              {draft.branch} already has an open {terms.one}:{' '}
              <strong>
                {terms.prefix}
                {draft.existing.number}
              </strong>{' '}
              {draft.existing.title}
            </p>
            <button
              type="button"
              onClick={() => {
                close()
                setView('pulls')
                void selectPull(draft.existing!.number)
              }}
            >
              View it
            </button>
          </div>
        )}

        {draft && !draft.existing && (
          <>
            <p className="muted create-pr-into">
              Merge <span className="mono pr-ref">{draft.head}</span> into{' '}
              <select value={base} onChange={(e) => setBase(e.target.value)} aria-label="Base branch">
                {draft.bases.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>{' '}
              of {draft.repo.owner}/{draft.repo.name}
            </p>
            {pushFirst && (
              <p className="notice-inline">
                {draft.unpushed === null
                  ? `${draft.branch} is not on ${site} yet: it will be pushed first.`
                  : `${draft.unpushed} ${draft.unpushed === 1 ? 'commit is' : 'commits are'} not on ${site} yet: ${draft.branch} will be pushed first.`}
              </p>
            )}
            {sameAsBase && <p className="warn">Choose a different base: a branch cannot be merged into itself.</p>}
            <label>
              Title
              <input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} />
            </label>
            <label>
              Description
              <textarea rows={8} value={body} onChange={(e) => setBody(e.target.value)} placeholder="What does it change, and why? (Markdown)" />
            </label>
            <label className="check">
              <input type="checkbox" checked={isDraft} onChange={(e) => setIsDraft(e.target.checked)} />
              Create as a draft (not ready for review yet)
            </label>
            {pictures && (
              <div className="diff-images-option">
                <label className="check">
                  <input type="checkbox" checked={images} onChange={(e) => setImages(e.target.checked)} />
                  Add diff images of the {pictures.files.length === 1 ? 'drawing or model' : `${pictures.files.length} drawings and models`} it changes
                </label>
                <p className="muted diff-images-files" title={pictures.files.join('\n')}>
                  {pictures.files.slice(0, 3).join(', ')}
                  {pictures.files.length > 3 && ` and ${pictures.files.length - 3} more`}
                </p>
                {images && (
                  <p className="muted">GitHub Actions draws them as DiffStation does and posts them in a comment: red is only before, green only after.</p>
                )}
                {images && added && (
                  <p className="notice-inline">
                    {added.length
                      ? `Added ${added.join(' and ')}. Commit and push ${added.length === 1 ? 'it' : 'them'}; the publish workflow also has to be on ${draft.defaultBase} before pictures appear.`
                      : `The workflow files are already in the working copy: commit and push them.`}
                  </p>
                )}
                {images && !added && (!pictures.workflow || !pictures.publish) && (
                  <div className="notice-inline diff-images-setup">
                    <span>
                      {!pictures.workflow && !pictures.publish
                        ? 'This repository doesn’t have the DiffStation diff images workflows yet.'
                        : !pictures.publish
                          ? `The workflow that posts the pictures isn’t on ${draft.defaultBase} yet: it only runs from there.`
                          : 'The workflow that draws the pictures isn’t in this branch or ' + draft.defaultBase + ' yet.'}
                    </span>
                    <button type="button" onClick={() => void addWorkflows()}>
                      Add the workflows
                    </button>
                  </div>
                )}
              </div>
            )}
          </>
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
          {draft && !draft.existing && (
            <button type="submit" className="primary" disabled={!title.trim() || !base || sameAsBase || !!busy}>
              {pushFirst ? 'Push and create' : isDraft ? 'Create draft' : `Create ${terms.one}`}
            </button>
          )}
        </div>
      </form>
    </dialog>
  )
}
