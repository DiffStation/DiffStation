import { useEffect } from 'react'
import { CreateRefDialog } from './components/CreateRefDialog'
import { DeleteBranchDialog, RebaseDialog, RenameBranchDialog } from './components/BranchDialogs'
import { ForcePushDialog } from './components/ForcePushDialog'
import { BranchDropMenu } from './components/BranchDrop'
import { CommandPalette } from './components/CommandPalette'
import { CompareView } from './components/CompareView'
import { ShortcutsDialog } from './components/ShortcutsDialog'
import { focusSoon, openView } from './commands'
import { isTyping, VIEW_KEYS } from './keys'
import { CreatePullRequestDialog } from './components/CreatePullRequestDialog'
import { PullRequestsView } from './components/PullRequestsView'
import { IssuesView } from './components/IssuesView'
import { CloneDialog } from './components/CloneDialog'
import { CloneProgressDialog } from './components/CloneProgressDialog'
import { FileView } from './components/FileView'
import { GraphView } from './components/HistoryView'
import { IdentityDialog } from './components/IdentityDialog'
import { InteractiveRebaseDialog } from './components/InteractiveRebaseDialog'
import { ResetDialog } from './components/ResetDialog'
import { PullFromDialog, PushToDialog, RemotesDialog, UpstreamDialog } from './components/RemotesDialog'
import { ChangelogDialog } from './components/ChangelogDialog'
import { Sidebar } from './components/Sidebar'
import { SettingsDialog } from './components/SettingsDialog'
import { SignInDialog } from './components/SignInDialog'
import { UpdateBanner } from './components/UpdateBanner'
import { ForkDialog, PublishDialog } from './components/GitHubDialogs'
import { StashDialog } from './components/StashDialog'
import { StashView } from './components/StashView'
import { TextDialog } from './components/TextDialog'
import { Toolbar } from './components/Toolbar'
import { RepoTabs } from './components/RepoTabs'
import { ApplyPatchDialog, FilesPatchDialog } from './components/PatchDialogs'
import { TerminalPanel } from './components/TerminalPanel'
import { Splitter } from './components/Splitter'
import { Welcome } from './components/Welcome'
import { createBranchUndo, useStore } from './store'
import { hideSplash } from './splash'

export function App() {
  const repoId = useStore((s) => s.repoId)
  const view = useStore((s) => s.view)
  const error = useStore((s) => s.error)
  const notice = useStore((s) => s.notice)
  const noticeAction = useStore((s) => s.noticeAction)
  const busy = useStore((s) => s.busy)
  const dialog = useStore((s) => s.dialog)
  const branchNameDraft = useStore((s) => s.branchNameDraft)
  const signIn = useStore((s) => s.signIn)
  const cloning = useStore((s) => s.clone !== null)
  const { init, refresh, setError, setNotice, setDialog, run } = useStore.getState()

  useEffect(() => {
    void init().finally(hideSplash)
    // Pick up changes made outside the app (editor, terminal) when the window regains focus.
    const onFocus = () => void refresh()
    window.addEventListener('focus', onFocus)
    // App-wide shortcuts (the list is in keys.ts). Ctrl means Cmd on macOS too.
    const onKey = (e: KeyboardEvent) => {
      const s = useStore.getState()
      const mod = e.ctrlKey || e.metaKey
      const key = e.key.toLowerCase()
      const done = () => e.preventDefault()

      // Terminal: Ctrl+` shows or hides it, Ctrl+Shift+` opens another (Ctrl on macOS too, like
      // other editors). Inside a terminal every other key belongs to the shell (Ctrl+K, Ctrl+F…),
      // except the command palette's Ctrl+Shift+P and F1.
      if (e.code === 'Backquote' && e.ctrlKey && !e.altKey && !e.metaKey && (!s.dialog || s.dialog === 'palette')) {
        done()
        if (s.dialog) setDialog(null)
        void (e.shiftKey ? s.newTerminal() : s.toggleTerminal())
        return
      }
      const inTerminal = !!(e.target as HTMLElement | null)?.closest?.('.terminal-panel')
      if (inTerminal && !((mod && e.shiftKey && key === 'p') || e.key === 'F1')) return

      // Command palette: Ctrl+Shift+P, Ctrl+K or F1 (also from text fields); the same keys close it.
      const palette = (mod && !e.altKey && ((key === 'p' && e.shiftKey) || (key === 'k' && !e.shiftKey))) || (e.key === 'F1' && !mod && !e.altKey)
      if (palette && (!s.dialog || s.dialog === 'palette')) {
        done()
        setDialog(s.dialog ? null : 'palette')
        return
      }
      if (s.dialog || e.altKey) return
      // Ctrl+Tab / Ctrl+Shift+Tab: the next / previous repository tab (Ctrl on macOS too, like browsers).
      if (e.key === 'Tab' && e.ctrlKey && !e.metaKey) {
        done()
        void s.cycleTab(e.shiftKey ? -1 : 1)
        return
      }
      if (e.key === 'F5' && !mod && !e.shiftKey) {
        done()
        if (s.repoId) void s.refresh()
        return
      }
      if (!mod) return
      if (key === ',' && !e.shiftKey) {
        done()
        setDialog('settings')
        return
      }
      if (key === '/' && !e.shiftKey) {
        done()
        setDialog('shortcuts')
        return
      }
      if (!s.repoId) return
      // Ctrl+1 … Ctrl+6: the views, in toolbar order.
      const n = Number(e.key)
      if (!e.shiftKey && n >= 1 && n <= VIEW_KEYS.length) {
        done()
        openView(VIEW_KEYS[n - 1])
        return
      }
      if (key === 'n' && e.shiftKey) {
        done()
        if (!s.busy) setDialog('branch')
        return
      }
      // Ctrl+F in another view: go to History and search (History handles it itself when open).
      if (key === 'f' && !e.shiftKey && s.view !== 'history' && s.view !== 'changes') {
        done()
        s.setView('history')
        focusSoon('.history-search input', true)
        return
      }
      // Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y: undo and redo Git actions, except while typing
      // (text fields keep their own undo) or with a menu open.
      const t = e.target as HTMLElement | null
      if (isTyping(t) || t?.closest?.('[role=menu]')) return
      const redo = (key === 'z' && e.shiftKey) || (key === 'y' && !e.shiftKey)
      if (key === 'z' || redo) {
        done()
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
    <div
      className="app"
      // A patch file dropped on the window: offer to apply it.
      onDragOver={(e) => {
        if (repoId && e.dataTransfer.types.includes('Files')) {
          e.preventDefault()
          e.dataTransfer.dropEffect = 'copy'
        }
      }}
      onDrop={(e) => {
        const file = e.dataTransfer.files[0]
        if (!repoId || !file) return
        e.preventDefault()
        if (!/\.(patch|diff|eml|mbox|txt)$/i.test(file.name)) {
          setNotice(`${file.name} doesn’t look like a patch: drop a .patch or .diff file to apply it.`)
          return
        }
        void file.text().then((text) => useStore.getState().openPatch({ name: file.name, text }))
      }}
    >
      <RepoTabs />
      <Toolbar />
      {error && (
        <div className="error-banner" role="alert">
          <pre>{error}</pre>
          <button className="ghost" onClick={() => setError(null)} aria-label="Dismiss error">
            ✕
          </button>
        </div>
      )}
      <UpdateBanner />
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
            {view === 'changes' || view === 'history' ? (
              <GraphView />
            ) : view === 'files' ? (
              <FileView />
            ) : view === 'pulls' ? (
              <PullRequestsView />
            ) : view === 'issues' ? (
              <IssuesView />
            ) : view === 'compare' ? (
              <CompareView />
            ) : (
              <StashView />
            )}
          </main>
          <Splitter id="sidebar" kind="width" min={180} minRest={640} label="Resize the sidebar" />
        </div>
      ) : (
        <Welcome />
      )}
      <TerminalPanel />

      {signIn && <SignInDialog />}
      {cloning && <CloneProgressDialog />}
      {dialog === 'clone' && <CloneDialog onClose={() => setDialog(null)} />}
      {dialog === 'identity' && <IdentityDialog />}
      {dialog === 'stash' && <StashDialog />}
      {dialog === 'applyPatch' && <ApplyPatchDialog />}
      {dialog === 'filesPatch' && <FilesPatchDialog />}
      {dialog === 'reset' && <ResetDialog />}
      {dialog === 'changelog' && <ChangelogDialog />}
      {dialog === 'remotes' && <RemotesDialog />}
      {dialog === 'pushTo' && <PushToDialog />}
      {dialog === 'pullFrom' && <PullFromDialog />}
      {dialog === 'upstream' && <UpstreamDialog />}
      {dialog === 'renameBranch' && <RenameBranchDialog />}
      {dialog === 'deleteBranch' && <DeleteBranchDialog />}
      {dialog === 'rebase' && <RebaseDialog />}
      {dialog === 'forcePush' && <ForcePushDialog />}
      {dialog === 'publish' && <PublishDialog />}
      {dialog === 'fork' && <ForkDialog />}
      {dialog === 'settings' && <SettingsDialog />}
      {dialog === 'createRef' && <CreateRefDialog />}
      {dialog === 'interactiveRebase' && <InteractiveRebaseDialog />}
      {dialog === 'createPull' && <CreatePullRequestDialog />}
      {dialog === 'palette' && <CommandPalette />}
      <BranchDropMenu />
      {dialog === 'shortcuts' && <ShortcutsDialog />}
      {dialog === 'branch' && (
        <TextDialog
          title="Create a branch"
          label="Branch name"
          placeholder="feature/my-change"
          initial={branchNameDraft ?? ''}
          confirmLabel="Create branch"
          onCancel={() => {
            useStore.setState({ branchNameDraft: null })
            setDialog(null)
          }}
          onSubmit={(name) => {
            useStore.setState({ branchNameDraft: null })
            setDialog(null)
            void run('Creating branch', (id) => window.api.createBranch(id, name), createBranchUndo(name, null, true))
          }}
        />
      )}
    </div>
  )
}
