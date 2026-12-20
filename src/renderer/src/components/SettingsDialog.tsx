import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { GitHubAccount, GitIdentity, HostKind, IdentityInfo, TerminalShells, ThemeSetting, WindowsIntegration } from '../../../shared/api'
import { KIND_LABEL, newTokenUrl as hostTokenUrl, siteLabel, TOKEN_SCOPES } from '../../../shared/hosting'
import { RELEASES_URL } from '../appInfo'
import { relativeTime } from '../format'
import { errorMessage, useStore } from '../store'
import { newTokenUrl, typedHost } from '../githubHosts'

type Section = 'git' | 'cloning' | 'appearance' | 'terminal' | 'accounts' | 'windows' | 'updates'

const SECTIONS: { id: Section; label: string }[] = [
  { id: 'git', label: 'Git' },
  { id: 'cloning', label: 'Cloning' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'terminal', label: 'Terminal' },
  { id: 'accounts', label: 'Accounts' },
  { id: 'windows', label: 'Windows' },
  { id: 'updates', label: 'Updates' }
]

/** App settings: Git identity, default clone folder, theme, and accounts on GitHub and other hosts. */
export function SettingsDialog() {
  const { setDialog } = useStore.getState()
  const ref = useRef<HTMLDialogElement>(null)
  const [section, setSection] = useState<Section>(() => {
    const wanted = useStore.getState().settingsSection
    return SECTIONS.some((s) => s.id === wanted) ? (wanted as Section) : 'git'
  })
  // Asked-for section used: the next opening starts at Git again.
  useEffect(() => {
    useStore.setState({ settingsSection: null })
  }, [])

  useEffect(() => {
    ref.current?.showModal()
  }, [])

  const close = () => setDialog(null)

  // The Windows section only where there is a Windows to integrate with.
  const [windows, setWindows] = useState<WindowsIntegration | null>(null)
  useEffect(() => {
    void window.api.windowsIntegration().then(setWindows, () => setWindows({ supported: false, explorerMenu: false }))
  }, [])
  const sections = SECTIONS.filter((s) => s.id !== 'windows' || windows?.supported)

  return (
    <dialog ref={ref} className="dialog settings-dialog" onCancel={close} aria-labelledby="settings-title">
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Settings sections">
          <h2 id="settings-title">Settings</h2>
          {sections.map((s) => (
            <button
              key={s.id}
              type="button"
              className={section === s.id ? 'active' : ''}
              aria-current={section === s.id ? 'page' : undefined}
              onClick={() => setSection(s.id)}
            >
              {s.label}
            </button>
          ))}
        </nav>
        <div className="settings-body">
          {section === 'git' && <GitSection />}
          {section === 'cloning' && <CloningSection />}
          {section === 'appearance' && <AppearanceSection />}
          {section === 'terminal' && <TerminalSection />}
          {section === 'accounts' && <AccountsSection />}
          {section === 'windows' && windows?.supported && <WindowsSection integration={windows} onChange={setWindows} />}
          {section === 'updates' && <UpdatesSection />}
        </div>
      </div>
      <div className="dialog-actions">
        <button type="button" onClick={close} autoFocus>
          Done
        </button>
      </div>
    </dialog>
  )
}

/** "Saved" / an error, shown under a form. */
function Feedback({ saved, problem }: { saved: boolean; problem: string | null }) {
  if (problem)
    return (
      <p className="warn" role="alert">
        {problem}
      </p>
    )
  return saved ? (
    <p className="settings-saved" role="status">
      Saved
    </p>
  ) : null
}

const noreplyFor = (account: GitHubAccount | null) =>
  account ? `${account.id}+${account.login}@users.noreply.github.com` : null

/** Name and email fields, with GitHub email suggestions; saves through `onSave`. */
function IdentityForm({
  initial,
  saveLabel,
  onSave,
  onCancel,
  idPrefix
}: {
  initial: GitIdentity
  saveLabel: string
  onSave(name: string, email: string): Promise<void>
  onCancel?: () => void
  idPrefix: string
}) {
  const account = useStore((s) => s.account)
  const noreply = noreplyFor(account)
  const [name, setName] = useState(initial.name ?? '')
  const [email, setEmail] = useState(initial.email ?? '')
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const changed = name.trim() !== (initial.name ?? '') || email.trim() !== (initial.email ?? '')

  const save = async () => {
    setSaving(true)
    setProblem(null)
    setSaved(false)
    try {
      await onSave(name, email)
      setSaved(true)
    } catch (e) {
      setProblem(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form
      className="settings-form"
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      <div className="settings-fields">
        <label htmlFor={`${idPrefix}-name`}>Name</label>
        <input
          id={`${idPrefix}-name`}
          value={name}
          onChange={(e) => {
            setName(e.target.value)
            setSaved(false)
          }}
          placeholder="Ada Lovelace"
        />
        <label htmlFor={`${idPrefix}-email`}>Email</label>
        <input
          id={`${idPrefix}-email`}
          type="email"
          value={email}
          onChange={(e) => {
            setEmail(e.target.value)
            setSaved(false)
          }}
          placeholder="ada@example.com"
        />
      </div>
      {account && (
        <div className="identity-suggestions">
          {account.email && account.email !== email && (
            <button type="button" className="small ghost" onClick={() => setEmail(account.email!)}>
              Use {account.email}
            </button>
          )}
          {noreply && noreply !== email && (
            <button type="button" className="small ghost" onClick={() => setEmail(noreply)}>
              Use GitHub no-reply address
            </button>
          )}
        </div>
      )}
      <div className="settings-row">
        <button type="submit" className="primary" disabled={saving || !changed || !name.trim() || !email.trim()}>
          {saveLabel}
        </button>
        {onCancel && (
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
        )}
        <Feedback saved={saved && !changed} problem={problem} />
      </div>
    </form>
  )
}

const formatIdentity = (id: GitIdentity) =>
  [id.name ?? '(no name)', id.email ? `<${id.email}>` : '(no email)'].join(' ')

function GitSection() {
  const repoId = useStore((s) => s.repoId)
  const repo = useStore((s) => s.repos.find((r) => r.id === s.repoId))
  const account = useStore((s) => s.account)
  const { loadIdentity } = useStore.getState()
  const [info, setInfo] = useState<IdentityInfo | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [editingRepo, setEditingRepo] = useState(false)
  const [clearing, setClearing] = useState(false)
  // Remount the forms after a save, so they start from the saved values.
  const [version, setVersion] = useState(0)

  const reload = async () => {
    try {
      setInfo(await window.api.gitIdentity(repoId))
      setLoadError(null)
    } catch (e) {
      setLoadError(errorMessage(e))
    }
  }

  useEffect(() => {
    void reload()
  }, [repoId])

  const afterSave = async () => {
    await reload()
    await loadIdentity() // the commit form and the missing-identity prompt use this
  }

  if (loadError)
    return (
      <p className="warn" role="alert">
        {loadError}
      </p>
    )
  if (!info) return <p className="muted">Loading…</p>

  const noreply = noreplyFor(account)
  const repoHasOwn = !!info.repo && (info.repo.name !== null || info.repo.email !== null)
  // Set by another config file (e.g. an includeIf), not by this repository or ~/.gitconfig.
  const fromElsewhere =
    !repoHasOwn && (info.effective.name !== info.global.name || info.effective.email !== info.global.email)

  return (
    <>
      <SectionHead title="Git identity">
        Git records this name and email address in every commit you make. Anyone who can see a repository can see
        them{noreply ? ', so you may prefer your GitHub no-reply address' : ''}.
      </SectionHead>

      <h3 className="settings-sub">All repositories on this computer</h3>
      <IdentityForm
        key={`global-${version}`}
        idPrefix="global"
        initial={info.global}
        saveLabel="Save"
        onSave={async (name, email) => {
          await window.api.setGitIdentity(name, email, 'global', null)
          await afterSave()
        }}
      />

      {repo && repoId && (
        <>
          <h3 className="settings-sub">This repository: {repo.name}</h3>
          {editingRepo ? (
            <IdentityForm
              key={`repo-${version}`}
              idPrefix="repo"
              initial={repoHasOwn ? info.repo! : info.effective}
              saveLabel={`Save for ${repo.name}`}
              onCancel={() => setEditingRepo(false)}
              onSave={async (name, email) => {
                await window.api.setGitIdentity(name, email, 'repo', repoId)
                await afterSave()
                setEditingRepo(false)
                setVersion((v) => v + 1)
              }}
            />
          ) : (
            <div className="settings-row">
              <p className="settings-value">
                {repoHasOwn ? (
                  <>
                    Uses its own identity: <strong>{formatIdentity(info.repo!)}</strong>
                  </>
                ) : fromElsewhere ? (
                  <>
                    Git uses <strong>{formatIdentity(info.effective)}</strong> here, set by another Git config file.
                  </>
                ) : (
                  'Uses the identity above.'
                )}
              </p>
              <button type="button" onClick={() => setEditingRepo(true)}>
                {repoHasOwn ? 'Change…' : 'Use a different identity here…'}
              </button>
              {repoHasOwn && (
                <button
                  type="button"
                  disabled={clearing}
                  onClick={async () => {
                    setClearing(true)
                    try {
                      await window.api.clearRepoIdentity(repoId)
                      await afterSave()
                    } catch (e) {
                      setLoadError(errorMessage(e))
                    } finally {
                      setClearing(false)
                    }
                  }}
                >
                  Use the global identity
                </button>
              )}
            </div>
          )}
        </>
      )}
    </>
  )
}

function SectionHead({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <>
      <h2 className="settings-title">{title}</h2>
      {children && <p className="muted settings-intro">{children}</p>}
    </>
  )
}

function CloningSection() {
  const settings = useStore((s) => s.settings)
  const { updateSettings } = useStore.getState()
  const saved = settings?.defaultCloneFolder ?? ''
  const [folder, setFolder] = useState(saved)
  const [problem, setProblem] = useState<string | null>(null)
  const [justSaved, setJustSaved] = useState(false)

  const save = async (value: string | null) => {
    setProblem(null)
    setJustSaved(false)
    try {
      await updateSettings({ defaultCloneFolder: value })
      setFolder(useStore.getState().settings?.defaultCloneFolder ?? '')
      setJustSaved(true)
    } catch (e) {
      setProblem(errorMessage(e))
    }
  }

  const choose = async () => {
    const picked = await window.api.chooseFolder('Default folder for clones', folder || null)
    if (picked) await save(picked)
  }

  return (
    <>
      <SectionHead title="Cloning">
        New clones go into a subfolder of this folder, named after the repository. You can still pick another folder
        for each clone.
      </SectionHead>
      <form
        className="settings-form"
        onSubmit={(e) => {
          e.preventDefault()
          void save(folder.trim() || null)
        }}
      >
        <label htmlFor="clone-folder" className="settings-label">
          Default clone folder
        </label>
        <div className="settings-row">
          <input
            id="clone-folder"
            className="grow mono"
            value={folder}
            onChange={(e) => {
              setFolder(e.target.value)
              setJustSaved(false)
            }}
            placeholder="Not set: ask every time"
            spellCheck={false}
          />
          <button type="button" onClick={() => void choose()}>
            Choose…
          </button>
        </div>
        <div className="settings-row">
          <button type="submit" className="primary" disabled={folder.trim() === saved}>
            Save
          </button>
          {saved && (
            <button type="button" onClick={() => void save(null)}>
              Ask every time
            </button>
          )}
          <Feedback saved={justSaved && folder.trim() === saved} problem={problem} />
        </div>
      </form>
    </>
  )
}

const THEMES: { id: ThemeSetting; label: string; hint: string }[] = [
  { id: 'system', label: 'System', hint: 'Follow your computer’s light or dark setting, and its high-contrast mode' },
  { id: 'dark', label: 'Dark', hint: 'Light text on a dark background' },
  { id: 'light', label: 'Light', hint: 'Dark text on a light background' },
  { id: 'hc-dark', label: 'High contrast dark', hint: 'White text on black, with strong borders and focus outlines' },
  { id: 'hc-light', label: 'High contrast light', hint: 'Black text on white, with strong borders and focus outlines' }
]

function AppearanceSection() {
  const theme = useStore((s) => s.settings?.theme ?? 'system')
  const showAvatars = useStore((s) => s.settings?.showAvatars ?? true)
  const { updateSettings } = useStore.getState()
  const [problem, setProblem] = useState<string | null>(null)

  return (
    <>
      <SectionHead title="Appearance" />
      <fieldset className="theme-choices">
        <legend className="settings-label">Theme</legend>
        {THEMES.map((t) => (
          <label key={t.id} className={`theme-choice ${theme === t.id ? 'active' : ''}`}>
            <input
              type="radio"
              name="theme"
              checked={theme === t.id}
              onChange={async () => {
                setProblem(null)
                try {
                  await updateSettings({ theme: t.id })
                } catch (e) {
                  setProblem(errorMessage(e))
                }
              }}
            />
            <span className={`theme-swatch ${t.id}`} aria-hidden="true">
              <span />
              <span />
            </span>
            <span className="theme-text">
              <span className="theme-name">{t.label}</span>
              <span className="muted">{t.hint}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <label className="check settings-check">
        <input
          type="checkbox"
          checked={showAvatars}
          onChange={async (e) => {
            setProblem(null)
            try {
              await updateSettings({ showAvatars: e.target.checked })
            } catch (err) {
              setProblem(errorMessage(err))
            }
          }}
        />
        Show authors’ profile pictures in the graph
      </label>
      <p className="muted settings-note">
        Pictures come from GitHub and Gravatar, looked up by each author’s email address: GitHub is sent the address,
        Gravatar a hash of it. Turned off, authors are shown by their initials and nothing is sent.
      </p>
      <Feedback saved={false} problem={problem} />
    </>
  )
}

function AccountsSection() {
  const account = useStore((s) => s.account)
  const signIn = useStore((s) => s.signIn)
  const { startSignIn, signOut } = useStore.getState()

  return (
    <>
      <SectionHead title="GitHub">
        Signing in lets GitDesk list your repositories when cloning, and fetch, pull and push over HTTPS without
        asking for a password.
      </SectionHead>
      {account ? (
        <div className="settings-account">
          <img src={account.avatarUrl} alt="" width={40} height={40} />
          <div className="grow">
            <div>{account.name ?? account.login}</div>
            <div className="muted">@{account.login}</div>
            {!account.remembered && (
              <div className="warn small-print">
                No secure storage is available, so you will need to sign in again next time.
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              if (confirm(`Sign out of GitHub (${account.login})?`)) void signOut()
            }}
          >
            Sign out
          </button>
        </div>
      ) : (
        <div className="settings-row">
          <p className="settings-value">Not signed in.</p>
          <button type="button" className="primary" disabled={signIn !== null} onClick={() => void startSignIn()}>
            Sign in to GitHub
          </button>
        </div>
      )}
      <EnterpriseAccount />
      <HostAccounts />
    </>
  )
}

/** Sign in to a GitHub Enterprise Server with its address and a personal access token. */
function EnterpriseAccount() {
  const account = useStore((s) => s.enterpriseAccount)
  const { enterpriseSignIn, enterpriseSignOut } = useStore.getState()
  const [server, setServer] = useState('')
  const [token, setToken] = useState('')
  const [working, setWorking] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const host = typedHost(server)

  const submit = async () => {
    setProblem(null)
    setWorking(true)
    try {
      await enterpriseSignIn(server.trim(), token.trim())
      setServer('')
      setToken('')
    } catch (e) {
      setProblem(errorMessage(e))
    } finally {
      setWorking(false)
    }
  }

  return (
    <div className="settings-enterprise-block">
      <SectionHead title="GitHub Enterprise Server">
        For a company's own GitHub server. Sign in with a personal access token to list its repositories, work with
        its pull requests, and fetch, pull and push over HTTPS.
      </SectionHead>
      {account ? (
        <div className="settings-account" aria-label="GitHub Enterprise account">
          <img src={account.avatarUrl} alt="" width={40} height={40} />
          <div className="grow">
            <div>{account.name ?? account.login}</div>
            <div className="muted">
              @{account.login} on {account.host}
            </div>
            {!account.remembered && (
              <div className="warn small-print">
                No secure storage is available, so you will need to sign in again next time.
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              if (confirm(`Sign out of ${account.host} (${account.login})?`)) void enterpriseSignOut()
            }}
          >
            Sign out
          </button>
        </div>
      ) : (
        <form
          className="settings-enterprise"
          aria-label="Sign in to GitHub Enterprise Server"
          onSubmit={(e) => {
            e.preventDefault()
            if (server.trim() && token.trim() && !working) void submit()
          }}
        >
          <label>
            Server address
            <input
              value={server}
              placeholder="https://github.example.com"
              spellCheck={false}
              onChange={(e) => setServer(e.target.value)}
            />
          </label>
          <label>
            Personal access token
            <input
              type="password"
              value={token}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setToken(e.target.value)}
            />
          </label>
          <p className="muted small-print">
            The token needs the repo, workflow and read:org scopes.{' '}
            {host ? (
              <a href={newTokenUrl(host)} target="_blank" rel="noreferrer">
                Create a token on {host}
              </a>
            ) : (
              'Enter the server address to get a link for creating one.'
            )}
          </p>
          {problem && (
            <p className="field-error" role="alert">
              {problem}
            </p>
          )}
          <div className="settings-row">
            <span />
            <button type="submit" className="primary" disabled={!server.trim() || !token.trim() || working}>
              {working ? 'Signing in…' : 'Sign in'}
            </button>
          </div>
        </form>
      )}
    </div>
  )
}

type OtherKind = Exclude<HostKind, 'github'>

const HOST_CHOICES: { kind: OtherKind; label: string; server: string }[] = [
  { kind: 'gitlab', label: 'GitLab', server: 'gitlab.com' },
  { kind: 'gitea', label: 'Gitea or Forgejo', server: 'codeberg.org' },
  { kind: 'bitbucket', label: 'Bitbucket Cloud', server: 'bitbucket.org' }
]

/** GitLab, Gitea / Forgejo and Bitbucket Cloud accounts: one per server, signed in with a token. */
function HostAccounts() {
  const accounts = useStore((s) => s.hostAccounts)
  const { hostSignIn, hostSignOut } = useStore.getState()
  const [kind, setKind] = useState<OtherKind>('gitlab')
  const [server, setServer] = useState('gitlab.com')
  const [email, setEmail] = useState('')
  const [token, setToken] = useState('')
  const [working, setWorking] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const isBitbucket = kind === 'bitbucket'
  const host = isBitbucket ? 'bitbucket.org' : typedHost(server)
  const ready = !!token.trim() && (isBitbucket ? !!email.trim() : !!server.trim())

  const choose = (k: OtherKind) => {
    // Keep a server the user typed; swap the suggested one.
    if (!server.trim() || HOST_CHOICES.some((c) => c.server === server.trim())) setServer(HOST_CHOICES.find((c) => c.kind === k)!.server)
    setKind(k)
    setProblem(null)
  }

  const submit = async () => {
    setProblem(null)
    setWorking(true)
    try {
      await hostSignIn({ kind, server: server.trim(), token: token.trim(), ...(isBitbucket ? { email: email.trim() } : {}) })
      setToken('')
      setAdding(false)
    } catch (e) {
      setProblem(errorMessage(e))
    } finally {
      setWorking(false)
    }
  }

  return (
    <div className="settings-enterprise-block">
      <SectionHead title="GitLab, Gitea and Bitbucket">
        Sign in with an access token to list your repositories when cloning, work with merge and pull requests and
        issues, and fetch, pull and push over HTTPS. GitLab and Gitea can be gitlab.com, Codeberg or a company’s own
        server.
      </SectionHead>
      {accounts.map((a) => (
        <div key={`${a.kind}:${a.host}`} className="settings-account" aria-label={`${KIND_LABEL[a.kind]} account on ${a.host}`}>
          {a.avatarUrl ? <img src={a.avatarUrl} alt="" width={40} height={40} /> : <span className="pr-avatar big" />}
          <div className="grow">
            <div>{a.name || a.login}</div>
            <div className="muted">
              @{a.login} on {siteLabel(a.host) === a.host ? `${a.host} (${KIND_LABEL[a.kind]})` : siteLabel(a.host)}
            </div>
            {!a.remembered && (
              <div className="warn small-print">No secure storage is available, so you will need to sign in again next time.</div>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              if (confirm(`Sign out of ${siteLabel(a.host)} (${a.login})?`)) void hostSignOut(a.kind, a.host)
            }}
          >
            Sign out
          </button>
        </div>
      ))}
      {!adding && (
        <div className="settings-row">
          <p className="settings-value">{accounts.length ? '' : 'No accounts yet.'}</p>
          <button type="button" onClick={() => setAdding(true)}>
            Add an account…
          </button>
        </div>
      )}
      {adding && (
        <form
          className="settings-enterprise"
          aria-label="Sign in to GitLab, Gitea or Bitbucket"
          onSubmit={(e) => {
            e.preventDefault()
            if (ready && !working) void submit()
          }}
        >
          <label>
            Service
            <select value={kind} onChange={(e) => choose(e.target.value as OtherKind)}>
              {HOST_CHOICES.map((c) => (
                <option key={c.kind} value={c.kind}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          {isBitbucket ? (
            <label>
              Atlassian account email
              <input type="email" value={email} spellCheck={false} autoComplete="username" onChange={(e) => setEmail(e.target.value)} />
            </label>
          ) : (
            <label>
              Server address
              <input value={server} placeholder={kind === 'gitlab' ? 'gitlab.com' : 'codeberg.org'} spellCheck={false} onChange={(e) => setServer(e.target.value)} />
            </label>
          )}
          <label>
            {isBitbucket ? 'API token' : 'Access token'}
            <input type="password" value={token} autoComplete="off" spellCheck={false} onChange={(e) => setToken(e.target.value)} />
          </label>
          <p className="muted small-print">
            The token needs the {TOKEN_SCOPES[kind]}.{' '}
            {host ? (
              <a href={hostTokenUrl(kind, host)} target="_blank" rel="noreferrer">
                Create a token{isBitbucket ? '' : ` on ${host}`}
              </a>
            ) : (
              'Enter the server address to get a link for creating one.'
            )}
          </p>
          {problem && (
            <p className="field-error" role="alert">
              {problem}
            </p>
          )}
          <div className="settings-row">
            <button
              type="button"
              onClick={() => {
                setAdding(false)
                setProblem(null)
              }}
            >
              Cancel
            </button>
            <button type="submit" className="primary" disabled={!ready || working}>
              {working ? 'Signing in…' : 'Sign in'}
            </button>
          </div>
        </form>
      )}
    </div>
  )
}

function TerminalSection() {
  const chosen = useStore((s) => s.settings?.terminalShell ?? null)
  const { updateSettings } = useStore.getState()
  const [info, setInfo] = useState<TerminalShells | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    void window.api.terminalShells().then(setInfo, (e) => setProblem(errorMessage(e)))
  }, [])
  const current = info?.shells.find((sh) => sh.path === chosen) ? chosen : ''

  return (
    <>
      <SectionHead title="Terminal">
        A terminal under the views, opened in the current repository&rsquo;s folder. {shortcutHint}
      </SectionHead>
      {info?.unavailable && (
        <p className="warn" role="alert">
          {info.unavailable}
        </p>
      )}
      <label className="settings-label" htmlFor="terminal-shell">
        Shell
      </label>
      <select
        id="terminal-shell"
        className="settings-select"
        value={current ?? ''}
        disabled={!info}
        onChange={async (e) => {
          setProblem(null)
          try {
            await updateSettings({ terminalShell: e.target.value || null })
          } catch (err) {
            setProblem(errorMessage(err))
          }
        }}
      >
        <option value="">Default{info?.shells[0] ? ` (${info.shells[0].label})` : ''}</option>
        {info?.shells.map((sh) => (
          <option key={sh.path} value={sh.path}>
            {sh.label} — {sh.path}
          </option>
        ))}
      </select>
      <p className="muted settings-hint">New terminals use it; open ones keep their shell.</p>
      <Feedback saved={false} problem={problem} />
    </>
  )
}

const shortcutHint = 'Show or hide it with Ctrl+`.'

function WindowsSection({ integration, onChange }: { integration: WindowsIntegration; onChange: (w: WindowsIntegration) => void }) {
  const [problem, setProblem] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  return (
    <>
      <SectionHead title="Windows">Open repositories from File Explorer and the taskbar.</SectionHead>
      <label className="check settings-check">
        <input
          type="checkbox"
          checked={integration.explorerMenu}
          disabled={saving}
          onChange={async (e) => {
            setProblem(null)
            setSaving(true)
            try {
              onChange(await window.api.setExplorerMenu(e.target.checked))
            } catch (err) {
              setProblem(errorMessage(err))
            } finally {
              setSaving(false)
            }
          }}
        />
        Show “Open in GitDesk” when you right-click a folder in File Explorer
      </label>
      <p className="muted settings-hint">
        On Windows 11 it is under “Show more options”. Only your Windows account is changed; no administrator rights
        needed.
      </p>
      <p className="muted settings-hint">
        Right-click GitDesk on the taskbar for your recent repositories, and to clone or add one. Git can use paths longer
        than 260 characters in every repository.
      </p>
      <Feedback saved={false} problem={problem} />
    </>
  )
}

function UpdatesSection() {
  const update = useStore((s) => s.update)
  const auto = useStore((s) => s.settings?.autoUpdate ?? true)
  const busy = useStore((s) => s.busy)
  const { updateSettings, checkForUpdates, installUpdate } = useStore.getState()
  const [problem, setProblem] = useState<string | null>(null)
  const state = update?.state ?? 'idle'
  const unsupported = state === 'unsupported'
  const working = state === 'checking' || state === 'downloading'
  const checked = update?.lastChecked ? ` Last checked ${relativeTime(update.lastChecked)}.` : ''

  const line =
    state === 'unsupported'
      ? update?.reason
      : state === 'checking'
        ? 'Checking for updates…'
        : state === 'downloading'
          ? `Downloading GitDesk ${update?.version}… ${update?.percent ?? 0}%`
          : state === 'ready'
            ? `GitDesk ${update?.version} is ready: restart to install it.`
            : state === 'up-to-date'
              ? `You have the newest version.${checked}`
              : state === 'error'
                ? `The last check failed: ${update?.reason}${checked}`
                : 'Not checked yet.'

  return (
    <>
      <SectionHead title="Updates">
        GitDesk asks GitHub Releases whether a newer version exists and downloads it in the background. Nothing about
        you or your repositories is sent.
      </SectionHead>
      <p className="settings-value">
        Version <strong>{update?.currentVersion || '…'}</strong>
      </p>
      <p className={`settings-value update-line ${state}`} aria-live="polite">
        {line}
      </p>
      <div className="settings-row">
        {state === 'ready' ? (
          <button type="button" className="primary" disabled={!!busy} onClick={() => void installUpdate()}>
            Restart to update
          </button>
        ) : (
          <button type="button" disabled={unsupported || working} onClick={() => void checkForUpdates()}>
            {working ? 'Checking…' : 'Check for updates'}
          </button>
        )}
        <a href={RELEASES_URL} target="_blank" rel="noreferrer">
          Releases page
        </a>
      </div>
      <label className="check settings-check">
        <input
          type="checkbox"
          checked={auto && !unsupported}
          disabled={unsupported}
          onChange={async (e) => {
            setProblem(null)
            try {
              await updateSettings({ autoUpdate: e.target.checked })
            } catch (err) {
              setProblem(errorMessage(err))
            }
          }}
        />
        Check for updates automatically (at start and every 4 hours)
      </label>
      <Feedback saved={false} problem={problem} />
    </>
  )
}
