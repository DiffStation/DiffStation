import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { AboutInfo, GitHubAccount, GitIdentity, GpuStatus, GitServerLogin, HostAccount, HostKind, SshKey, SshKeys, IdentityInfo, TerminalShells, ThemeSetting, WindowsIntegration } from '../../../shared/api'
import { KIND_LABEL, newTokenUrl as hostTokenUrl, siteLabel, TOKEN_SCOPES } from '../../../shared/hosting'
import { ISSUES_URL, LICENSE_URL, RELEASES_URL, REPO_URL } from '../appInfo'
import { relativeTime } from '../format'
import { errorMessage, useStore } from '../store'
import { newTokenUrl, typedHost } from '../githubHosts'
import { AppLogo } from './AppLogo'
import { Icon } from './Icon'

type Section = 'git' | 'cloning' | 'appearance' | 'terminal' | 'accounts' | 'windows' | 'updates' | 'about'

const SECTIONS: { id: Section; label: string }[] = [
  { id: 'git', label: 'Git' },
  { id: 'cloning', label: 'Cloning' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'terminal', label: 'Terminal' },
  { id: 'accounts', label: 'Accounts' },
  { id: 'windows', label: 'Windows' },
  { id: 'updates', label: 'Updates' },
  { id: 'about', label: 'About DiffStation' }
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
          {section === 'about' && <AboutSection />}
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
      <GpuSetting />
      <Feedback saved={false} problem={problem} />
    </>
  )
}

/** Graphics card or CPU: saved now, used from the next start (with a button to restart). */
function GpuSetting() {
  const wanted = useStore((s) => s.settings?.gpuAcceleration ?? true)
  const { updateSettings } = useStore.getState()
  const [status, setStatus] = useState<GpuStatus | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [restarting, setRestarting] = useState(false)
  useEffect(() => {
    let live = true
    window.api.gpuStatus().then(
      (s) => live && setStatus(s),
      () => undefined
    )
    return () => {
      live = false
    }
  }, [])
  const pending = !!status?.applies && status.accelerated !== wanted

  return (
    <>
      <h3 className="settings-sub">Drawing</h3>
      <label className="check settings-check">
        <input
          type="checkbox"
          checked={wanted}
          onChange={async (e) => {
            setProblem(null)
            try {
              await updateSettings({ gpuAcceleration: e.target.checked })
            } catch (err) {
              setProblem(errorMessage(err))
            }
          }}
        />
        Use the graphics card (GPU acceleration)
      </label>
      <p className="muted settings-note">
        {status && !status.applies
          ? 'In the browser preview, the browser decides how pages are drawn; this setting is for the desktop app.'
          : 'Smooth scrolling, and fast comparison of boards and schematics. Turn it off if windows flicker, go blank or draw wrongly with your graphics driver: DiffStation then draws everything on the CPU, which is slower. Takes effect when DiffStation starts again.'}
      </p>
      {pending && (
        <div className="settings-row">
          <span className="warn">
            {wanted ? 'DiffStation is drawing on the CPU until it starts again.' : 'DiffStation is still using the graphics card until it starts again.'}
          </span>
          <button
            type="button"
            className="primary"
            disabled={restarting}
            onClick={async () => {
              setProblem(null)
              setRestarting(true)
              try {
                await window.api.restartApp()
              } catch (err) {
                setRestarting(false)
                setProblem(errorMessage(err))
              }
            }}
          >
            {restarting ? 'Restarting…' : 'Restart now'}
          </button>
        </div>
      )}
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
        Signing in lets DiffStation list your repositories when cloning, and fetch, pull and push over HTTPS without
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
      <SshKeysBlock />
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
type Choice = OtherKind | 'server'

const HOST_CHOICES: { kind: Choice; label: string; server: string }[] = [
  { kind: 'gitlab', label: 'GitLab', server: 'gitlab.com' },
  { kind: 'gitea', label: 'Gitea or Forgejo', server: 'codeberg.org' },
  { kind: 'bitbucket', label: 'Bitbucket Cloud', server: 'bitbucket.org' },
  { kind: 'server', label: 'Other Git server', server: '' }
]

/** "git.example.com" or "example.com/git" for a server sign-in's address. */
const serverLabel = (url: string) => url.replace(/^https?:\/\//, '').replace(/\/$/, '')

/**
 * GitLab, Gitea / Forgejo and Bitbucket Cloud accounts (one per server, signed in with a token), and any
 * other Git server (a user name and password Git sends; no API).
 */
function HostAccounts() {
  const accounts = useStore((s) => s.hostAccounts)
  const { hostSignIn, hostSignOut } = useStore.getState()
  const [servers, setServers] = useState<GitServerLogin[]>([])
  const [kind, setKind] = useState<Choice>('gitlab')
  const [server, setServer] = useState('gitlab.com')
  const [email, setEmail] = useState('')
  const [username, setUsername] = useState('')
  const [token, setToken] = useState('')
  const [working, setWorking] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const isBitbucket = kind === 'bitbucket'
  const isServer = kind === 'server'
  const host = isBitbucket ? 'bitbucket.org' : typedHost(server)
  const ready = !!token.trim() && (isBitbucket ? !!email.trim() : !!server.trim()) && (!isServer || !!username.trim())

  useEffect(() => {
    void window.api.gitServers().then(setServers, () => undefined)
  }, [])

  const choose = (k: Choice) => {
    // Keep a server the user typed; swap the suggested one.
    if (!server.trim() || HOST_CHOICES.some((c) => c.server === server.trim())) setServer(HOST_CHOICES.find((c) => c.kind === k)!.server)
    setKind(k)
    setProblem(null)
  }

  const close = () => {
    setAdding(false)
    setProblem(null)
    setToken('')
  }

  const submit = async () => {
    setProblem(null)
    setWorking(true)
    try {
      if (isServer) {
        const login = await window.api.gitServerAdd({ server: server.trim(), username: username.trim(), password: token })
        setServers((list) => [...list.filter((s) => s.url !== login.url), login])
        // The next one starts blank.
        setServer('')
        setUsername('')
      } else {
        await hostSignIn({ kind: kind as OtherKind, server: server.trim(), token: token.trim(), ...(isBitbucket ? { email: email.trim() } : {}) })
      }
      close()
    } catch (e) {
      setProblem(errorMessage(e))
    } finally {
      setWorking(false)
    }
  }

  const remove = async (s: GitServerLogin) => {
    if (!confirm(`Remove the sign-in for ${serverLabel(s.url)} (${s.username})?`)) return
    try {
      await window.api.gitServerRemove(s.url)
      setServers((list) => list.filter((x) => x.url !== s.url))
    } catch (e) {
      setProblem(errorMessage(e))
    }
  }

  const empty = !accounts.length && !servers.length

  return (
    <div className="settings-enterprise-block">
      <SectionHead title="GitLab, Gitea, Bitbucket and other Git servers">
        Sign in to GitLab, Gitea or Bitbucket with an access token to list your repositories when cloning, work with
        merge and pull requests and issues, and fetch, pull and push over HTTPS. For any other server, add your user
        name and password, and Git uses them to clone, fetch, pull and push.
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
      {servers.map((s) => (
        <div key={s.url} className="settings-account" aria-label={`Git server ${serverLabel(s.url)}`}>
          <span className="settings-account-icon" aria-hidden="true">
            <Icon name="server" />
          </span>
          <div className="grow">
            <div>{serverLabel(s.url)}</div>
            <div className="muted">{s.username} · Git server</div>
            {s.insecure && <div className="warn small-print">Plain http: the password is sent unencrypted.</div>}
            {!s.remembered && (
              <div className="warn small-print">No secure storage is available, so you will need to add it again next time.</div>
            )}
          </div>
          <button type="button" onClick={() => void remove(s)}>
            Remove
          </button>
        </div>
      ))}
      {!adding && (
        <div className="settings-row">
          <p className="settings-value">{empty ? 'No accounts yet.' : ''}</p>
          <button type="button" onClick={() => setAdding(true)}>
            Add an account or server…
          </button>
        </div>
      )}
      {adding && (
        <form
          className="settings-enterprise"
          aria-label="Add an account or Git server"
          onSubmit={(e) => {
            e.preventDefault()
            if (ready && !working) void submit()
          }}
        >
          <label>
            Service
            <select value={kind} onChange={(e) => choose(e.target.value as Choice)}>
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
              <input
                value={server}
                placeholder={isServer ? 'git.example.com' : kind === 'gitlab' ? 'gitlab.com' : 'codeberg.org'}
                spellCheck={false}
                onChange={(e) => setServer(e.target.value)}
              />
            </label>
          )}
          {isServer && (
            <label>
              User name
              <input value={username} spellCheck={false} autoComplete="username" onChange={(e) => setUsername(e.target.value)} />
            </label>
          )}
          <label>
            {isServer ? 'Password or access token' : isBitbucket ? 'API token' : 'Access token'}
            <input type="password" value={token} autoComplete="off" spellCheck={false} onChange={(e) => setToken(e.target.value)} />
          </label>
          {isServer ? (
            <p className="muted small-print">
              The address of the server, or of a folder or repository on it (like example.com/git) to use this sign-in
              only there. DiffStation can’t check it now: you’ll know when you fetch. For an address like git@host:repo, add
              an SSH key below instead.
              {/^\s*http:\/\//i.test(server) && <span className="warn"> With plain http the password is sent unencrypted.</span>}
            </p>
          ) : (
            <p className="muted small-print">
              The token needs the {TOKEN_SCOPES[kind as OtherKind]}.{' '}
              {host ? (
                <a href={hostTokenUrl(kind as OtherKind, host)} target="_blank" rel="noreferrer">
                  Create a token{isBitbucket ? '' : ` on ${host}`}
                </a>
              ) : (
                'Enter the server address to get a link for creating one.'
              )}
            </p>
          )}
          {problem && (
            <p className="field-error" role="alert">
              {problem}
            </p>
          )}
          <div className="settings-row">
            <button type="button" onClick={close}>
              Cancel
            </button>
            <button type="submit" className="primary" disabled={!ready || working}>
              {working ? (isServer ? 'Adding…' : 'Signing in…') : isServer ? 'Add server' : 'Sign in'}
            </button>
          </div>
        </form>
      )}
      {!adding && problem && (
        <p className="field-error" role="alert">
          {problem}
        </p>
      )}
    </div>
  )
}

/** Where each signed-in service takes a new SSH public key. */
function sshKeyPages(enterprise: GitHubAccount | null, hosts: HostAccount[]): { label: string; url: string }[] {
  const pages = [{ label: 'GitHub', url: 'https://github.com/settings/ssh/new' }]
  if (enterprise) pages.push({ label: enterprise.host, url: `https://${enterprise.host}/settings/ssh/new` })
  for (const a of hosts) {
    const label = siteLabel(a.host)
    if (a.kind === 'gitlab') pages.push({ label, url: `https://${a.host}/-/user_settings/ssh_keys` })
    else if (a.kind === 'gitea') pages.push({ label, url: `https://${a.host}/user/settings/keys` })
    else pages.push({ label, url: 'https://bitbucket.org/account/settings/ssh-keys/' })
  }
  return pages
}

/** Where a key is and whether Git in DiffStation uses it. */
function keyStatus(key: SshKey): ReactNode {
  if (key.source === 'diffstation') return 'Created by DiffStation · used by Git in DiffStation'
  if (key.source === 'added') return `From ${key.path.replace(/[\\/][^\\/]*$/, '')} · used by Git in DiffStation`
  if (key.automatic) return 'In ~/.ssh · used by SSH automatically'
  if (key.used) return 'In ~/.ssh · used by Git in DiffStation'
  return <span className="muted">In ~/.ssh · not used (SSH looks only for the usual names, like id_ed25519)</span>
}

const keyName = (path: string) => path.split(/[\\/]/).pop() ?? path
const keyType = (type: string) => type.replace(/^ssh-/, '').replace(/^ecdsa-sha2-nistp/, 'ecdsa ').replace(/^sk-/, 'security key ').replace(/@openssh\.com$/, '')

/** SSH keys: list, create, add and copy them, for ssh:// and git@ addresses with no password. */
function SshKeysBlock() {
  const enterprise = useStore((s) => s.enterpriseAccount)
  const hosts = useStore((s) => s.hostAccounts)
  const identityEmail = useStore((s) => s.identity?.global.email || s.identity?.effective.email || null)
  const [info, setInfo] = useState<SshKeys | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [label, setLabel] = useState('')
  const [working, setWorking] = useState(false)

  useEffect(() => {
    void window.api.sshKeys().then(setInfo, (e) => setProblem(errorMessage(e)))
  }, [])

  const act = async (what: () => Promise<SshKeys>, done?: (keys: SshKeys) => string | null) => {
    setProblem(null)
    setNote(null)
    setWorking(true)
    try {
      const keys = await what()
      setInfo(keys)
      setNote(done?.(keys) ?? null)
      return true
    } catch (e) {
      setProblem(errorMessage(e))
      return false
    } finally {
      setWorking(false)
    }
  }

  const copy = async (key: SshKey) => {
    try {
      await window.api.copyText(key.publicKey)
      setNote(`Copied the public key of ${keyName(key.path)}. Paste it into your server’s SSH keys page.`)
      setProblem(null)
    } catch (e) {
      setProblem(errorMessage(e))
    }
  }

  const startCreate = () => {
    const taken = new Set((info?.keys ?? []).filter((k) => k.source === 'diffstation').map((k) => keyName(k.path)))
    let suggestion = 'id_ed25519'
    for (let n = 2; taken.has(suggestion); n++) suggestion = `id_ed25519_${n}`
    setName(suggestion)
    setLabel(identityEmail ?? '')
    setCreating(true)
    setProblem(null)
    setNote(null)
  }

  const create = async () => {
    const ok = await act(
      () => window.api.sshKeyCreate(name.trim(), label.trim()),
      (keys) => {
        const key = keys.keys.find((k) => k.source === 'diffstation' && keyName(k.path) === name.trim())
        if (key) void window.api.copyText(key.publicKey).catch(() => undefined)
        return `Created ${keyName(key?.path ?? name)}${key ? ' and copied its public key' : ''}. Add the public key to your server, then use its SSH address (git@…) for your repositories.`
      }
    )
    if (ok) setCreating(false)
  }

  const pages = sshKeyPages(enterprise, hosts)

  return (
    <div className="settings-enterprise-block">
      <SectionHead title="SSH keys">
        With an SSH key, Git signs in to SSH addresses (git@github.com:owner/repo.git) with no user name or password.
        Create a key or add one you have, then add its public key to your account on the server. Keys DiffStation creates
        stay in its own folder, and your keys in ~/.ssh keep working too: DiffStation never changes ~/.ssh.
      </SectionHead>
      {info?.ownCommand && (
        <p className="warn small-print" role="note">
          Git uses your own SSH command ({info.ownCommand}), so DiffStation leaves SSH to it: keys added here aren’t given to Git.
        </p>
      )}
      {info && !info.keys.length && <p className="settings-value">No SSH keys yet.</p>}
      {info?.keys.map((key) => (
        <div key={key.path} className="settings-account ssh-key" aria-label={`SSH key ${keyName(key.path)}`}>
          <span className="settings-account-icon" aria-hidden="true">
            <Icon name="key" />
          </span>
          <div className="grow">
            <div>
              {keyName(key.path)} <span className="muted">· {keyType(key.type)}</span>
              {key.comment && <span className="muted"> · {key.comment}</span>}
            </div>
            <div className="muted small-print mono" title={key.path}>
              {key.fingerprint}
            </div>
            <div className="small-print">{keyStatus(key)}</div>
          </div>
          <div className="ssh-key-actions">
            <button type="button" onClick={() => void copy(key)}>
              Copy public key
            </button>
            {!key.used && (
              <button type="button" disabled={working} onClick={() => void act(() => window.api.sshKeyAdd(key.path), () => `Git now uses ${keyName(key.path)}.`)}>
                Use with Git
              </button>
            )}
            {key.source === 'diffstation' && (
              <button
                type="button"
                className="danger"
                disabled={working}
                onClick={() => {
                  if (
                    confirm(
                      `Delete the SSH key ${keyName(key.path)}?\n\nBoth of its files are deleted and can’t be brought back. Also remove its public key from the servers you added it to.`
                    )
                  ) {
                    void act(() => window.api.sshKeyRemove(key.path), () => `Deleted ${keyName(key.path)}.`)
                  }
                }}
              >
                Delete
              </button>
            )}
            {key.source !== 'diffstation' && key.used && !key.automatic && (
              <button
                type="button"
                disabled={working}
                onClick={() => {
                  if (confirm(`Stop using ${keyName(key.path)} in DiffStation? Its files stay where they are.`)) {
                    void act(() => window.api.sshKeyRemove(key.path), () => `DiffStation no longer uses ${keyName(key.path)}. Its files are still in ${key.path.replace(/[\\/][^\\/]*$/, '')}.`)
                  }
                }}
              >
                {key.source === 'added' ? 'Remove' : 'Stop using'}
              </button>
            )}
          </div>
        </div>
      ))}
      {note && (
        <p className="settings-saved" role="status">
          {note}
        </p>
      )}
      {problem && (
        <p className="field-error" role="alert">
          {problem}
        </p>
      )}
      {creating ? (
        <form
          className="settings-enterprise"
          aria-label="Create an SSH key"
          onSubmit={(e) => {
            e.preventDefault()
            if (name.trim() && !working) void create()
          }}
        >
          <label>
            File name
            <input value={name} spellCheck={false} onChange={(e) => setName(e.target.value)} />
          </label>
          <label>
            Label
            <input value={label} placeholder="you@example.com" spellCheck={false} onChange={(e) => setLabel(e.target.value)} />
          </label>
          <p className="muted small-print">
            An ed25519 key kept in DiffStation’s own folder ({info?.ownFolder ?? 'its data folder'}), used only by Git in DiffStation,
            with no passphrase so Git never has to ask. Delete it here when you no longer need it. The label helps you
            recognize it on the server.
          </p>
          <div className="settings-row">
            <button type="button" onClick={() => setCreating(false)}>
              Cancel
            </button>
            <button type="submit" className="primary" disabled={!name.trim() || working}>
              {working ? 'Creating…' : 'Create key'}
            </button>
          </div>
        </form>
      ) : (
        <div className="settings-row">
          <span />
          <span className="ssh-buttons">
            <button type="button" disabled={working} onClick={() => void act(() => window.api.sshKeyAdd(null), (keys) => (keys.keys.length !== info?.keys.length ? 'Added the key.' : null))}>
              Add a key file…
            </button>
            <button type="button" className="primary" disabled={working || !!info?.cannotCreate} title={info?.cannotCreate ?? undefined} onClick={startCreate}>
              Create a key…
            </button>
          </span>
        </div>
      )}
      {info?.cannotCreate && <p className="muted small-print">{info.cannotCreate}</p>}
      <p className="muted small-print ssh-pages">
        Add a public key on:{' '}
        {pages.map((p, i) => (
          <span key={p.url}>
            {i > 0 && ' · '}
            <a href={p.url} target="_blank" rel="noreferrer">
              {p.label}
            </a>
          </span>
        ))}
      </p>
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
        Show “Open in DiffStation” when you right-click a folder in File Explorer
      </label>
      <p className="muted settings-hint">
        On Windows 11 it is under “Show more options”. Only your Windows account is changed; no administrator rights
        needed.
      </p>
      <p className="muted settings-hint">
        Right-click DiffStation on the taskbar for your recent repositories, and to clone or add one. Git can use paths longer
        than 260 characters in every repository.
      </p>
      <Feedback saved={false} problem={problem} />
    </>
  )
}

function AboutSection() {
  const [info, setInfo] = useState<AboutInfo | null>(null)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    let live = true
    void window.api.aboutInfo().then((i) => live && setInfo(i), () => {})
    return () => {
      live = false
    }
  }, [])

  // What a bug report needs, in the order a reader looks for it.
  const rows: [string, string | null | undefined][] = [
    ['DiffStation', info?.version],
    ['Git', info?.git ?? (info ? 'not found' : undefined)],
    ['Electron', info?.electron],
    ['Chromium', info?.chrome],
    ['Node.js', info?.node],
    ['System', info?.os]
  ]
  const shown = rows.filter(([, v]) => v !== null)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(shown.map(([k, v]) => `${k}: ${v ?? '…'}`).join('\n'))
    } catch {
      return // the clipboard refused (the window isn't focused); the button just stays as it is
    }
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  return (
    <>
      <div className="about-head">
        <AppLogo size={64} />
        <div>
          <h2 className="settings-title">DiffStation</h2>
          <p className="muted">Version {info?.version ?? '…'}</p>
        </div>
      </div>
      <p className="settings-intro">
        An open-source desktop Git client: simple for everyday work, with the power features of a full Git GUI.
      </p>

      <h3 className="settings-sub">Details</h3>
      <dl className="about-details" aria-busy={!info}>
        {shown.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v ?? '…'}</dd>
          </div>
        ))}
      </dl>
      <div className="settings-row">
        <button type="button" disabled={!info} onClick={() => void copy()}>
          {copied ? 'Copied' : 'Copy details'}
        </button>
        <span className="muted">For a bug report</span>
      </div>

      <h3 className="settings-sub">Links</h3>
      <div className="settings-row about-links">
        <a href={REPO_URL} target="_blank" rel="noreferrer">
          Project page
        </a>
        <a href={RELEASES_URL} target="_blank" rel="noreferrer">
          Releases
        </a>
        <a href={`${ISSUES_URL}/new`} target="_blank" rel="noreferrer">
          Report a problem
        </a>
      </div>

      <h3 className="settings-sub">Credits</h3>
      <p className="settings-value">
        Thanks to{' '}
        <a href="https://github.com/omar-faruk" target="_blank" rel="noreferrer">
          Omar Faruk
        </a>
        , whose suggestion of the name DiffDesk led to DiffStation.
      </p>
      <p className="settings-value">
        Thanks to{' '}
        <a href="https://github.com/tscircuit" target="_blank" rel="noreferrer">
          tscircuit
        </a>{' '}
        and the contributors of{' '}
        <a href="https://github.com/tscircuit/altiumts" target="_blank" rel="noreferrer">
          altiumts
        </a>{' '}
        (MIT), whose parser and SVG renderer let DiffStation show Altium schematics and boards.
      </p>

      <h3 className="settings-sub">License</h3>
      <p className="settings-value">
        DiffStation is free software under the{' '}
        <a href={LICENSE_URL} target="_blank" rel="noreferrer">
          GNU General Public License, version 3 or later
        </a>{' '}
        (GPL-3.0-or-later). It comes with no warranty. It is built on open-source software, including Electron, React,
        Monaco Editor, dugite (which brings its own Git), pdf.js, dxf-viewer, KiCanvas, altiumts, three.js and OpenCASCADE (through occt-import-js).
      </p>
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
          ? `Downloading DiffStation ${update?.version}… ${update?.percent ?? 0}%`
          : state === 'ready'
            ? `DiffStation ${update?.version} is ready: restart to install it.`
            : state === 'up-to-date'
              ? `You have the newest version.${checked}`
              : state === 'error'
                ? `The last check failed: ${update?.reason}${checked}`
                : 'Not checked yet.'

  return (
    <>
      <SectionHead title="Updates">
        DiffStation asks GitHub Releases whether a newer version exists and downloads it in the background. Nothing about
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
