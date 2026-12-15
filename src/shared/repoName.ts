/** The folder name a clone of `url` gets: the last path segment without ".git". */
export function repoNameFromUrl(url: string): string {
  const name = url.trim().replace(/[/\\]+$/, '').replace(/\.git$/, '').split(/[/:\\]/).pop()
  if (!name || name === '.' || name === '..') throw new Error('Cannot work out a folder name from that URL')
  return name
}

/** Why GitHub would refuse a repository name, or null if it is fine. */
export function githubNameProblem(name: string): string | null {
  if (!name) return 'Enter a name.'
  if (name.length > 100) return 'Names can have at most 100 characters.'
  if (!/^[A-Za-z0-9._-]+$/.test(name)) return 'Use only letters, digits, “.”, “-” and “_”.'
  if (name === '.' || name === '..') return 'That name is reserved.'
  if (/\.git$/i.test(name)) return 'Leave out “.git” at the end.'
  return null
}

/** A folder name made into a valid GitHub repository name, as GitHub itself does: other characters become "-". */
export function suggestGitHubName(folder: string): string {
  const name = folder
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/\.git$/i, '')
    .slice(0, 100)
  return name === '.' || name === '..' ? '' : name
}
