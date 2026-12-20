/**
 * Profile pictures for commit authors, looked up by email address:
 *   1. a GitHub no-reply address (12345+login@users.noreply.github.com) names the account: its picture;
 *   2. Gravatar, by a SHA-256 hash of the address (404 when there is none);
 *   3. GitHub's picture for the address (the account that has it, if any).
 * Pictures that don't exist are remembered, so a long history doesn't ask again on every scroll.
 */
const NOREPLY = /^(\d+)\+[^@]+@users\.noreply\.github\.com$/i

const hashes = new Map<string, Promise<string>>()
const failed = new Set<string>()

async function sha256(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** The picture addresses to try for an email, best first (px: displayed size; twice that is fetched for sharp screens). */
export async function avatarCandidates(email: string, px: number): Promise<string[]> {
  const address = email.trim().toLowerCase()
  if (!address.includes('@')) return []
  const size = Math.min(256, Math.max(32, Math.round(px * 2)))
  const id = NOREPLY.exec(address)?.[1]
  if (id) return [`https://avatars.githubusercontent.com/u/${id}?s=${size}&v=4`]
  let hash = hashes.get(address)
  if (!hash) hashes.set(address, (hash = sha256(address)))
  return [
    `https://gravatar.com/avatar/${await hash}?s=${size}&d=404`,
    `https://avatars.githubusercontent.com/u/e?email=${encodeURIComponent(address)}&s=${size}`
  ].filter((u) => !failed.has(u))
}

/** A picture that failed to load: don't try it again this session. */
export function avatarFailed(url: string): void {
  failed.add(url)
}
