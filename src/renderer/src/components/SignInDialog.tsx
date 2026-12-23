import { useEffect, useRef, useState } from 'react'
import { useStore } from '../store'

/** GitHub Device Flow: show the one-time code, open github.com, wait for approval. */
export function SignInDialog() {
  const signIn = useStore((s) => s.signIn)
  const { cancelSignIn } = useStore.getState()
  const ref = useRef<HTMLDialogElement>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    ref.current?.showModal()
  }, [])

  if (!signIn) return null
  const code = signIn === 'starting' ? null : signIn

  const copyAndOpen = async () => {
    if (!code) return
    try {
      await navigator.clipboard.writeText(code.userCode)
      setCopied(true)
    } catch {
      // Clipboard can fail if the window lost focus; the code is still visible to type.
    }
    // The main process opens https:// links in the user's default browser.
    window.open(code.verificationUri)
  }

  return (
    <dialog ref={ref} className="dialog sign-in" onCancel={cancelSignIn} aria-label="Sign in to GitHub">
      <h2>Sign in to GitHub</h2>
      {code ? (
        <>
          <p className="muted">Enter this code on GitHub to authorize DiffStation:</p>
          <div className="device-code" aria-live="polite">
            {code.userCode}
          </div>
          <button className="primary wide" onClick={() => void copyAndOpen()} autoFocus>
            {copied ? 'Code copied: open GitHub again' : 'Copy code & open GitHub'}
          </button>
          <p className="waiting">
            <span className="spinner" aria-hidden /> Waiting for you to authorize in the browser…
          </p>
        </>
      ) : (
        <p className="waiting">
          <span className="spinner" aria-hidden /> Contacting GitHub…
        </p>
      )}
      <div className="dialog-actions">
        <button onClick={cancelSignIn}>Cancel</button>
      </div>
    </dialog>
  )
}
