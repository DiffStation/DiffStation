import { useStore } from '../store'

export function AccountButton() {
  const account = useStore((s) => s.account)
  const signIn = useStore((s) => s.signIn)
  const { startSignIn, signOut } = useStore.getState()

  if (!account) {
    return (
      <button className="sign-in-button" onClick={() => void startSignIn()} disabled={signIn !== null} aria-label="Sign in to GitHub" title="Sign in to GitHub">
        {/* A narrow window shows the short one (styles.css). */}
        <span className="label-long">Sign in to GitHub</span>
        <span className="label-short">Sign in</span>
      </button>
    )
  }

  const title =
    `Signed in to GitHub as ${account.login}` +
    (account.remembered ? '' : '\nNo secure storage available: you will need to sign in again next launch.') +
    '\nClick to sign out.'

  return (
    <button
      className="ghost account"
      title={title}
      aria-label={`Signed in to GitHub as ${account.login}. Sign out`}
      onClick={() => {
        if (confirm(`Sign out of GitHub (${account.login})?`)) void signOut()
      }}
    >
      <img src={account.avatarUrl} alt="" width={20} height={20} />
      <span className="account-login">{account.login}</span>
    </button>
  )
}
