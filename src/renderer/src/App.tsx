import { useEffect } from 'react'
import { CreateRefDialog } from './components/CreateRefDialog'
import { DeleteBranchDialog, RebaseDialog, RenameBranchDialog } from './components/BranchDialogs'
import { ForcePushDialog } from './components/ForcePushDialog'
import { ChangesView } from './components/ChangesView'
import { CompareView } from './components/CompareView'
import { CreatePullRequestDialog } from './components/CreatePullRequestDialog'
import { PullRequestsView } from './components/PullRequestsView'
import { CloneDialog } from './components/CloneDialog'
import { CloneProgressDialog } from './components/CloneProgressDialog'
import { FileView } from './components/FileView'
import { HistoryView } from './components/HistoryView'
import { IdentityDialog } from './components/IdentityDialog'
import { InteractiveRebaseDialog } from './components/InteractiveRebaseDialog'
import { ResetDialog } from './components/ResetDialog'
import { Sidebar } from './components/Sidebar'
import { SettingsDialog } from './components/SettingsDialog'
import { SignInDialog } from './components/SignInDialog'
import { StashDialog } from './components/StashDialog'
import { StashView } from './components/StashView'
import { TextDialog } from './components/TextDialog'
import { Toolbar } from './components/Toolbar'
import { Welcome } from './components/Welcome'
import { createBranchUndo, useStore } from './store'

export function App() {
  const repoId = useStore((s) => s.repoId)
  const view = useStore((s) => s.view)
  const error = useStore((s) => s.error)
  const notice = useStore((s) => s.notice)
  const noticeAction = useStore((s) => s.noticeAction)
  const busy = useStore((s) => s.busy)
  const dialog = useStore((s) => s.dialog)
  const signIn = useStore((s) => s.signIn)
  const cloning = useStore((s) => s.clone !== null)
  const { init, refresh, setError, setNotice, setDialog, run } = useStore.getState()

  useEffect(() => {
    void init()
    // Pick up changes made outside the app (editor, terminal) when the window regains focus.
    const onFocus = () => void refresh()
    window.addEventListener('focus', onFocus)
    const onKey = (e: KeyboardEvent) => {
      const s = useStore.getState()
      if (!(e.ctrlKey || e.metaKey) || e.altKey || s.dialog) return
      // Ctrl+, (Cmd+, on macOS) opens Settings, as in most desktop apps.
      if (e.key === ',' && !e.shiftKey) {
        e.preventDefault()
        setDialog('settings')
        return
      }
      // Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y: undo and redo Git actions, except while typing
      // (text fields keep their own undo) or with a menu open.
      const t = e.target as HTMLElement | null
      if (t?.closest('input, textarea, select, [contenteditable], [role=menu]')) return
      const key = e.key.toLowerCase()
      const redo = (key === 'z' && e.shiftKey) || (key === 'y' && !e.shiftKey)
      if (key === 'z' || redo) {
        e.preventDefault()
        if (s.busy) return
        void (redo ? s.redo() : s.undo())
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('keydown', onKey)
    }
  }, [init, refresh, setDialog])

  return (
    <div className="app">
      <Toolbar />
      {error && (
        <div className="error-banner" role="alert">
          <pre>{error}</pre>
          <button className="ghost" onClick={() => setError(null)} aria-label="Dismiss error">
            ✕
          </button>
        </div>
      )}
      {notice && (
        <div className="notice-banner" role="status">
          <span>{notice}</span>
          {noticeAction && (
            <button className="small" disabled={!!busy} onClick={noticeAction.run}>
              {noticeAction.label}
            </button>
          )}
          <button className="ghost" onClick={() => setNotice(null)} aria-label="Dismiss message">
            ✕
          </button>
        </div>
      )}
      {repoId ? (
        <div className="workspace">
          <Sidebar />
          <main className="main">
            {view === 'changes' ? (
              <ChangesView />
            ) : view === 'history' ? (
              <HistoryView />
            ) : view === 'files' ? (
              <FileView />
            ) : view === 'pulls' ? (
              <PullRequestsView />
            ) : view === 'compare' ? (
              <CompareView />
            ) : (
              <StashView />
            )}
          </main>
        </div>
      ) : (
        <Welcome />
      )}

      {signIn && <SignInDialog />}
      {cloning && <CloneProgressDialog />}
      {dialog === 'clone' && <CloneDialog onClose={() => setDialog(null)} />}
      {dialog === 'identity' && <IdentityDialog />}
      {dialog === 'stash' && <StashDialog />}
      {dialog === 'reset' && <ResetDialog />}
      {dialog === 'renameBranch' && <RenameBranchDialog />}
      {dialog === 'deleteBranch' && <DeleteBranchDialog />}
      {dialog === 'rebase' && <RebaseDialog />}
      {dialog === 'forcePush' && <ForcePushDialog />}
      {dialog === 'settings' && <SettingsDialog />}
      {dialog === 'createRef' && <CreateRefDialog />}
      {dialog === 'interactiveRebase' && <InteractiveRebaseDialog />}
      {dialog === 'createPull' && <CreatePullRequestDialog />}
      {dialog === 'branch' && (
        <TextDialog
          title="Create a branch"
          label="Branch name"
          placeholder="feature/my-change"
          confirmLabel="Create branch"
          onCancel={() => setDialog(null)}
          onSubmit={(name) => {
            setDialog(null)
            void run('Creating branch', (id) => window.api.createBranch(id, name), createBranchUndo(name, null, true))
          }}
        />
      )}
    </div>
  )
}
