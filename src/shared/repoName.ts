/** The folder name a clone of `url` gets: the last path segment without ".git". */
export function repoNameFromUrl(url: string): string {
  const name = url.trim().replace(/[/\\]+$/, '').replace(/\.git$/, '').split(/[/:\\]/).pop()
  if (!name || name === '.' || name === '..') throw new Error('Cannot work out a folder name from that URL')
  return name
}
