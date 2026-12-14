import { useStore } from '../store'

export function Welcome() {
  const { addRepo, setDialog } = useStore.getState()
  return (
    <div className="welcome">
      <h1>Welcome to GitDesk</h1>
      <p className="muted">Add a repository to get started.</p>
      <div className="welcome-actions">
        <button className="primary" onClick={() => void addRepo('add')}>
          Add a local repository
        </button>
        <button onClick={() => setDialog('clone')}>Clone a repository</button>
        <button onClick={() => void addRepo('init')}>Create a new repository</button>
      </div>
    </div>
  )
}
