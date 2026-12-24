import type { LineAction } from './patch'

// The contract between the renderer (UI) and the main process (Git, files, dialogs).
// The preload script exposes exactly these methods as `window.api`.

export interface RepoInfo {
  id: string
  name: string
  path: string
  /** When it was last opened in DiffStation (ms since 1970); feeds the Windows jump list. */
  openedAt?: number
}

/** What DiffStation was started (or started again) to do: see src/main/launch.ts. */
export type LaunchResult =
  | { kind: 'open'; repo: RepoInfo }
  | { kind: 'error'; message: string }
  | { kind: 'clone' }
  | { kind: 'add' }

/** Windows shell integration. supported is false on other systems and in the browser preview. */
export interface WindowsIntegration {
  supported: boolean
  /** "Open in DiffStation" is in File Explorer's right-click menu for folders. */
  explorerMenu: boolean
}

/** Single-letter codes from `git status --porcelain=v2`. `?` = untracked, `U` = conflict. */
export type ChangeCode = 'M' | 'T' | 'A' | 'D' | 'R' | 'C' | 'U' | '?'

export interface FileStatus {
  path: string
  /** Original path for renames/copies. */
  oldPath?: string
  /** Change in the index (staged), or null. */
  index: ChangeCode | null
  /** Change in the working tree (unstaged), or null. */
  worktree: ChangeCode | null
  conflicted: boolean
}

export interface BranchState {
  /** Current branch name, or null when HEAD is detached. */
  head: string | null
  /** HEAD commit, or null before the first commit. */
  oid: string | null
  upstream: string | null
  ahead: number
  behind: number
}

export interface RepoOperation {
  /** am: applying email patches (git am) stopped at one that doesn't apply. */
  kind: 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'am'
  /** Git's prepared commit message (MERGE_MSG), if any. */
  message: string | null
  /** For a rebase: the branch being rebased (HEAD is detached meanwhile). */
  branch?: string | null
}

export interface RepoStatus {
  branch: BranchState
  files: FileStatus[]
  /** A merge / rebase / cherry-pick / revert that is waiting for conflicts to be resolved. */
  operation: RepoOperation | null
}

export interface GitIdentity {
  name: string | null
  email: string | null
}

export interface IdentityInfo {
  /** What Git will use in the current repository (local, global, or included config). */
  effective: GitIdentity
  /** The user's global setting (~/.gitconfig). */
  global: GitIdentity
  /** Set only in this repository's .git/config (overrides global); null when no repository was given. */
  repo: GitIdentity | null
}

export type IdentityScope = 'global' | 'repo'

export type ConflictSide = 'ours' | 'theirs'

export type MergeResult = 'up-to-date' | 'fast-forward' | 'merged' | 'conflicts'

/** done = new commit created; empty = the branch already has these changes (nothing was done). */
export type PickResult = 'done' | 'conflicts' | 'empty'

/**
 * soft: keep changes staged · mixed: keep changes unstaged · hard: discard changes ·
 * keep: like hard, but refuses if it would discard local changes (used to undo a reset).
 */
export type ResetMode = 'soft' | 'mixed' | 'hard' | 'keep'

/** What resetting HEAD to `target` would do. */
export interface ResetPreview {
  target: string
  /** HEAD now; pass it back to resetTo so a moved branch is not reset by mistake. */
  head: string
  /** Current branch, or null when HEAD is detached. */
  branch: string | null
  /** Commits that leave the branch. */
  removed: number
  /** Commits the branch gains (target is on another line of history). */
  added: number
  /** Removed commits that no other branch, tag or remote has (afterwards only in the reflog). */
  unreferenced: number
  /** Removed commits already on the upstream branch: pushing afterwards needs a force push. */
  pushed: number
  upstream: string | null
  /** Changed tracked files (a hard reset discards these). */
  changedFiles: number
  /** Untracked files (no reset touches them). */
  untrackedFiles: number
  /** Why a reset is not possible right now, or null. */
  blocked: string | null
}

export interface ResetResult {
  previous: string
  current: string
}

/** The versions of a conflicted file. `null` = that side has no version (deleted, or no common ancestor). */
export interface ConflictInfo {
  path: string
  base: string | null
  ours: string | null
  theirs: string | null
  /** False for binary / non-UTF-8 files and modify/delete conflicts: resolve by picking a side. */
  textMergeable: boolean
  /** Each version's object and size in bytes, to show it before picking a side; null where it has none. */
  blobs: { base: ConflictBlob | null; ours: ConflictBlob | null; theirs: ConflictBlob | null }
}

export interface ConflictBlob {
  oid: string
  size: number
}

export interface StashEntry {
  /** Position in the stash list: stash@{index}. Changes when entries are added or dropped. */
  index: number
  /** Commit id of the entry; checked before every action. */
  sha: string
  /** Branch it was made on, or null if Git's description could not be read. */
  branch: string | null
  /** The user's message; empty for an unnamed stash. */
  message: string
  /** For an unnamed stash: subject of the commit it was made on. */
  baseSubject: string | null
  /** ms since epoch */
  timestamp: number
  hasUntracked: boolean
}

/** Identifies a stash entry: the index must still point at the same commit. */
export interface StashRef {
  index: number
  sha: string
}

export interface StashSaveOptions {
  message: string
  includeUntracked: boolean
  /** Stash only the staged changes (leave unstaged and untracked ones in place). */
  stagedOnly: boolean
}

export type StashApplyResult = 'applied' | 'conflicts'

/** One commit in a file's history. */
/** What the Files view shows about a file in the working copy. */
export interface FileInfo {
  /** Bytes on disk; null if the file isn't there (deleted). */
  size: number | null
  /** Lines of text; null for binary, missing or very large files. */
  lines: number | null
  binary: boolean
  /** Tracked as executable (mode 100755). */
  executable: boolean
  symlink: boolean
  /** A Git LFS pointer rather than the content. */
  lfs: boolean
  tracked: boolean
}

export interface FileHistoryEntry {
  sha: string
  parents: string[]
  author: string
  email: string
  /** ms since epoch */
  timestamp: number
  subject: string
  /** A (added), M, D, R (renamed), C (copied), T */
  status: string
  /** The file's path in this commit. */
  path: string
  /** For a rename / copy: the path before. */
  oldPath: string | null
}

export interface BlameCommit {
  sha: string
  author: string
  email: string
  timestamp: number
  summary: string
  /** The file's path in this commit. */
  path: string
  /** The commit before this one that touched the file (for "blame before this commit"). */
  previous: { sha: string; path: string } | null
  /** Lines changed in the working copy and not committed yet. */
  uncommitted: boolean
}

export interface BlameLine {
  sha: string
  /** Line number in the commit that last changed it. */
  origLine: number
  /** Line number in the blamed version (1-based). */
  line: number
  text: string
}

export interface BlameResult {
  path: string
  /** The commit blamed at, or null for the working copy. */
  rev: string | null
  lines: BlameLine[]
  commits: Record<string, BlameCommit>
}

export interface BranchDeleteInfo {
  /** `feature` or, for a remote branch, `origin/feature` */
  name: string
  remote: boolean
  /** Tip commit; pass it back as expectedSha. */
  sha: string
  /** Checked out (cannot be deleted). */
  current: boolean
  /** Commits that no other branch, remote branch, tag or HEAD has: lost from view if deleted. */
  uniqueCommits: number
  upstream: string | null
  upstreamExists: boolean
  /** For a remote branch: the remote, e.g. `origin`. */
  remoteName: string | null
}

/** A branch as the UI names it: `feature` (local) or `origin/feature` (remote: true). */
export interface BranchRef {
  name: string
  remote: boolean
}

export interface BranchRelation {
  aSha: string
  bSha: string
  /** Commits only on a / only on b. */
  onlyA: number
  onlyB: number
}

export interface FastForwardResult {
  previous: string
  current: string
}

export interface DeletedBranch {
  name: string
  sha: string
  upstream: string | null
  /** The remote branch that was deleted too, if any. */
  deletedUpstream: string | null
}

export interface RebasePreview {
  /** The branch being rebased (current), or null when HEAD is detached. */
  branch: string | null
  onto: string
  /** HEAD now; pass it back to rebaseOnto. */
  head: string
  /** Commits that get replayed (new ids) on top of `onto`. */
  replay: number
  /** Merge commits among them: a rebase flattens them. */
  merges: number
  /** Commits on `onto` that the branch gains. 0 = already up to date. */
  incoming: number
  /** Replayed commits already on the upstream: the next push needs a force push. */
  pushed: number
  upstream: string | null
  /** Uncommitted changes to tracked files (the rebase must stash them). */
  changedFiles: number
  blocked: string | null
}

export interface RebaseResult {
  outcome: 'up-to-date' | 'fast-forward' | 'rebased' | 'conflicts'
  /** HEAD before the rebase (for Undo). */
  previous: string
  /** The autostashed changes could not be re-applied cleanly: they are kept in the stash list. */
  autostashConflict: boolean
}

/** What to do with one commit in an interactive rebase. */
export type RebaseAction = 'pick' | 'reword' | 'squash' | 'fixup' | 'drop'

export interface RebaseTodoCommit {
  sha: string
  subject: string
  /** The full commit message. */
  message: string
  author: string
  /** Author time, ms since epoch. */
  timestamp: number
  /** Already on the upstream branch: changing it means a force push. */
  pushed: boolean
}

export interface InteractiveRebasePreview {
  branch: string | null
  /** HEAD now; pass it back as expectedHead. */
  head: string
  /** The commit the edited commits are replayed onto; null = from the first commit (root). */
  base: string | null
  /** The commits to edit, oldest first (the order they are replayed in). */
  commits: RebaseTodoCommit[]
  upstream: string | null
  /** Uncommitted changes to tracked files (the rebase must stash them). */
  changedFiles: number
  blocked: string | null
}

export interface RebaseStep {
  sha: string
  action: RebaseAction
  /**
   * For pick / reword: the message of the commit this step makes, after any squash / fixup
   * steps that follow it are combined into it. Required for reword and when a squash follows.
   */
  message?: string | null
}

export interface InteractiveRebasePlan {
  base: string | null
  expectedHead: string
  /** Every commit of the preview exactly once, in the new order (oldest first). */
  steps: RebaseStep[]
  autostash: boolean
}

export interface ForcePushPreview {
  branch: string
  remote: string
  remoteBranch: string
  localSha: string
  /** The remote branch as of the last fetch: the push only goes through if it is still there. */
  remoteSha: string
  /** Local commits the remote does not have. */
  ahead: number
  /** Remote commits the push removes from the branch. */
  overwritten: number
  /** The newest of those (up to 50). */
  lost: { sha: string; author: string; timestamp: number; subject: string }[]
  /** The remote's default branch (e.g. main): overwriting it affects everyone most. */
  isDefaultBranch: boolean
}

/**
 * since-split: what `head` changed since it split from `base` (base...head, like a pull request).
 * direct: the plain difference between the two snapshots (base..head).
 */
export type CompareMode = 'since-split' | 'direct'

/** What a patch is made from. */
export type PatchSource =
  /** One commit, as an email patch (author, date and message kept). */
  | { kind: 'commit'; sha: string }
  /** What head has that base doesn't: one email patch per commit (series), or one diff, per the compare mode. */
  | { kind: 'range'; base: string; head: string; format: 'series' | 'diff'; mode: CompareMode }
  /** Uncommitted changes: staged, unstaged (new files included), or both. */
  | { kind: 'changes'; which: 'staged' | 'unstaged' | 'all' }
  /** Two files' contents (read by the page), compared. */
  | { kind: 'files'; a: { name: string; text: string }; b: { name: string; text: string } }

export interface PatchFile {
  /** The patch, ready to save. */
  text: string
  /** A file name to suggest, e.g. 0001-fix-the-thing.patch. */
  name: string
  /** Email patches in it (0 for a plain diff). */
  commits: number
  files: number
}

/** What a patch file holds and whether it applies here. */
export interface PatchInfo {
  /** email: format-patch output (can become commits); diff: changes only. */
  format: 'email' | 'diff'
  commits: { subject: string; author: string; date: string | null }[]
  files: { path: string; oldPath?: string; change: 'A' | 'D' | 'R' | 'M'; added: number; removed: number; binary: boolean }[]
  /** Why the changes don't apply to the working copy as it is (null: they do). */
  problem: string | null
  /** With problem set: whether a 3-way merge can apply them (leaving conflicts to resolve, if any). */
  threeWay: boolean
}

export interface PatchApplyRequest {
  /** commits: git am (email patches only); worktree: change the files; index: change and stage them. */
  mode: 'commits' | 'worktree' | 'index'
  /** Fall back on a 3-way merge when the patch doesn't apply cleanly. */
  threeWay: boolean
}

export interface PatchApplyResult {
  /** Commits made (mode commits). */
  commits: number
  /** Files left with conflicts to resolve. */
  conflicts: number
  /** git am stopped at a patch that doesn't apply: an operation is in progress. */
  stopped: boolean
}

export interface CompareSide {
  /** As entered: a branch, remote branch, tag or commit id. */
  ref: string
  sha: string
}

export interface CompareFile {
  path: string
  /** For a rename or copy: the path before. */
  oldPath?: string
  status: 'A' | 'M' | 'D' | 'R' | 'C' | 'T'
  /** Lines added / removed; null for binary files. */
  additions: number | null
  deletions: number | null
}

export interface CompareResult {
  base: CompareSide
  head: CompareSide
  /** The newest commit both share; null if their histories are unrelated. */
  mergeBase: string | null
  /** Commits only in head (newest first, at most 300) and how many there are in all. */
  ahead: Commit[]
  aheadCount: number
  /** Commits only in base. */
  behind: Commit[]
  behindCount: number
  /** Changed files, per the mode. */
  files: CompareFile[]
  mode: CompareMode
}

/** A branch's (tag's, commit's) newest commits, to pick one to compare. */
export interface RefCommits {
  ref: string
  commits: Commit[]
  /** Older commits exist beyond the limit. */
  more: boolean
}

/** Names to offer when choosing what to compare. */
export interface RefNames {
  local: string[]
  remote: string[]
  tags: string[]
}

/** History loads this many commits first, then pages that grow with what is loaded. */
export const LOG_PAGE = 2000
/** The largest page History loads at a time. */
export const LOG_PAGE_MAX = 20_000

/** Where History's commits start from (every branch, tag and HEAD), and a signature that changes when any moves. */
export interface LogState {
  signature: string
  tips: string[]
}

/** Between two sets of tips: the commits only the new set reaches (newest first) and those only the old one did. */
export interface LogChanges {
  added: Commit[]
  removed: string[]
  /** The labels (branches, tags, HEAD) now on each commit asked about. */
  refs: [sha: string, refs: string[]][]
}

/** One file a commit changed, without its diff. */
export interface ChangedFile {
  path: string
  /** The path before a rename. */
  oldPath?: string
  /** A added, D deleted, R renamed, M modified (and anything else). */
  change: 'A' | 'D' | 'R' | 'M'
  added: number
  removed: number
  binary: boolean
}

/** A commit as a changelog lists it: its whole message. */
export interface ChangelogCommit {
  sha: string
  author: string
  email: string
  timestamp: number
  subject: string
  /** The message after the subject line ('' if none). */
  body: string
}

/** The commits from one point to another for a changelog, newest first. */
export interface ChangelogRange {
  /** The start (not included); null for the whole history. */
  fromSha: string | null
  toSha: string
  commits: ChangelogCommit[]
  /** More commits than a changelog lists (5,000): only the newest are here. */
  truncated: boolean
}

/** A commit's header and message as `git show --format=fuller` writes them, and its files. */
export interface CommitSummary {
  sha: string
  show: string
  files: ChangedFile[]
}
/** The most History loads. */
export const LOG_MAX = 300_000

export interface Branch {
  /** Short name, e.g. `main` or `origin/main`. */
  name: string
  oid: string
  remote: boolean
  current: boolean
  upstream: string | null
}

export interface Commit {
  sha: string
  parents: string[]
  author: string
  email: string
  /** Author time, ms since epoch. */
  timestamp: number
  subject: string
  /** Decorations, e.g. `HEAD -> main`, `origin/main`, `tag: v1.0`. */
  refs: string[]
}

/** all = message, author or commit ID. */
export type CommitSearchField = 'all' | 'message' | 'author' | 'sha' | 'file'

export interface CommitSearch {
  text: string
  field: CommitSearchField
}

export interface CommitSearchResult {
  /** Newest first. */
  commits: Commit[]
  /** More commits matched than were returned. */
  truncated: boolean
}

/** A deleted tag, enough to restore it (an annotated tag's object survives until Git cleans up). */
export interface DeletedTag {
  name: string
  /** The tag object (annotated) or commit (lightweight) the tag pointed to. */
  oid: string
}

/** Where HEAD is: a branch (null when detached) and its commit (null on a branch with no commits yet). */
export interface HeadState {
  branch: string | null
  oid: string | null
}

/**
 * One step of an undo or redo. Each checks the repository is still as the app left it, and
 * reports "stale" (changing nothing) if not.
 */
export type UndoStep =
  /** Move the current branch (detached HEAD: branch null) from one commit to another. */
  | { kind: 'move'; branch: string | null; from: string; to: string; mode: 'soft' | 'mixed' | 'keep' }
  /** Check out `to` again (a branch, or a commit when branch is null), if HEAD is still at `expect`. */
  | { kind: 'switch'; expect: HeadState; to: { branch: string | null; oid: string } }
  | { kind: 'restoreBranch'; name: string; sha: string; upstream: string | null }
  | { kind: 'deleteBranch'; name: string; sha: string }
  /** Move a local branch that is not checked out (undo / redo of a fast-forward). */
  | { kind: 'setBranch'; name: string; from: string; to: string }
  | { kind: 'renameBranch'; from: string; to: string; unsetUpstream: boolean; setUpstream: string | null }
  | { kind: 'restoreTag'; name: string; oid: string }
  | { kind: 'deleteTag'; name: string; oid: string }

export type UndoOutcome = { done: true } | { done: false; stale: string }

export interface DiffRequest {
  path: string
  staged: boolean
  untracked: boolean
}

export interface LineActionRequest extends DiffRequest {
  action: LineAction
  /** The diff text the user made the selection on (must still match the file's current diff). */
  diff: string
  /** Indices into splitDiffLines(diff) of the selected `+`/`-` lines. */
  lines: number[]
}

export interface DiscardRequest {
  path: string
  untracked: boolean
}

/** The kind of service a repository is hosted on. GitHub Enterprise Server counts as github; Forgejo
 *  (Codeberg) as gitea; bitbucket is Bitbucket Cloud. */
export type HostKind = 'github' | 'gitlab' | 'gitea' | 'bitbucket'

export interface GitHubAccount {
  /** github.com, or a GitHub Enterprise Server host such as github.example.com. */
  host: string
  id: number
  login: string
  name: string
  /** Primary verified email, if GitHub shared it. */
  email: string | null
  avatarUrl: string
  /** False when the OS has no secure storage: the user must sign in again next launch. */
  remembered: boolean
}

/** An account on GitLab, Gitea / Forgejo or Bitbucket Cloud, signed in with a token. */
export interface HostAccount extends GitHubAccount {
  kind: Exclude<HostKind, 'github'>
}

export interface HostSignInRequest {
  kind: Exclude<HostKind, 'github'>
  /** The server's address (gitlab.com, codeberg.org, a company's own server); ignored for Bitbucket. */
  server: string
  token: string
  /** Bitbucket: the Atlassian account email the API token belongs to. */
  email?: string
}

/** The KiCad DiffStation found on this computer, for drawing schematics and boards. */
export type KicadInfo = { found: false } | { found: true; version: string; where: string; tooOld: boolean }

/** One layer of a board (or a schematic's sheet) as KiCad drew it. */
export interface KicadLayer {
  /** KiCad's own name, e.g. F.Cu. */
  name: string
  /** What to call it, with the board's own name for it if it has one. */
  label: string
  /** The colour KiCad drew it in. */
  colour: string | null
  /** Same hash, same picture: tells changed layers apart. */
  hash: string
  svg: string
}

/** One version of a KiCad schematic or board, drawn by the user's KiCad. */
export type KicadRender =
  | {
      status: 'ok'
      kind: 'sch' | 'pcb'
      /** KiCad's version. */
      kicad: string
      size: number
      /** Page size, mm: every layer's SVG covers this page. */
      page: { w: number; h: number }
      /** The board's outline on the page (mm); null for a schematic, or a board with nothing drawn. */
      bounds: { x: number; y: number; w: number; h: number } | null
      /** Bottom of the stack first. */
      layers: KicadLayer[]
    }
  | { status: 'no-kicad' }
  | { status: 'old-kicad'; version: string }
  | { status: 'error'; message: string }
  | { status: 'too-large'; size: number }
  | { status: 'lfs'; size: number }
  | { status: 'missing' }

/** A part placed on an EasyEDA sheet or board, for the list of changed parts. */
export interface EdaPart {
  /** Designator, e.g. R12 (or the part's own id when it has none). */
  ref: string
  value: string
  footprint: string
  /** Where it is, mm. */
  x: number
  y: number
  rot: number
  side: 'top' | 'bottom' | null
}

/** One sheet or board of an EasyEDA file, drawn by DiffStation. */
export interface EdaDocument {
  /** Stays the same from version to version (the file's own id, else its name). */
  id: string
  name: string
  kind: 'sch' | 'pcb'
  /** Every layer's SVG covers this page (mm). */
  page: { w: number; h: number }
  /** What to frame: the board outline, or everything drawn (mm, page coordinates). */
  bounds: { x: number; y: number; w: number; h: number } | null
  /** Bottom of the stack first; a sheet has one. Names as KiCad's (F.Cu, Edge.Cuts…), labels as EasyEDA's. */
  layers: KicadLayer[]
  parts: EdaPart[]
}

/** One version of an EasyEDA Standard (.json) or Pro (.epro) file, or of an Altium .SchDoc or .PcbDoc ('altium'). */
export type EdaRender =
  | {
      status: 'ok'
      format: 'standard' | 'pro' | 'altium'
      size: number
      documents: EdaDocument[]
      /** What couldn't be drawn, said once (e.g. a part whose symbol isn't in the project). */
      notes: string[]
    }
  | { status: 'error'; message: string }
  | { status: 'too-large'; size: number }
  | { status: 'lfs'; size: number }
  | { status: 'missing' }

/** One version of an image in a diff, read for the image viewer. */
export type ImageBlob =
  | { status: 'ok'; size: number; /** The file's bytes, base64. */ data: string }
  /** Bigger than the limit: ask again with force to load it anyway. */
  | { status: 'too-large'; size: number }
  /** A Git LFS pointer: the image itself is on the LFS server, not in the repository. */
  | { status: 'lfs'; size: number }
  /** Not in the repository or the working copy (any more). */
  | { status: 'missing' }

/** A Git server with no API DiffStation knows (a company's own server, a self-hosted one): Git signs in
 *  to it over HTTP(S) with a user name and a password or token. */
export interface GitServerLogin {
  /** The address the sign-in is for, ending in "/": https://git.example.com/ or https://example.com/git/. */
  url: string
  host: string
  username: string
  /** Plain http: the password is sent unencrypted. */
  insecure: boolean
  /** Kept encrypted for next time (false when the system has no secure storage). */
  remembered: boolean
}

export interface GitServerRequest {
  /** The server's address as typed: git.example.com, https://example.com/git, http://192.168.1.5:3000 */
  server: string
  username: string
  password: string
}

/** An SSH key pair: Git uses it for ssh:// and git@host:owner/repo addresses, with no password. */
export interface SshKey {
  /** The private key's file. */
  path: string
  /** The public key line to paste into the server's "SSH keys" page. */
  publicKey: string
  /** ssh-ed25519, ssh-rsa, ecdsa-sha2-nistp256… */
  type: string
  comment: string
  /** SHA256:… as ssh-keygen -l shows it. */
  fingerprint: string
  /** diffstation: created by DiffStation, in its own folder (removing deletes it); ssh-folder: the user's ~/.ssh;
   *  added: a key from another folder the user added (removing only stops using it). */
  source: 'diffstation' | 'ssh-folder' | 'added'
  /** One of the names SSH tries by itself (id_ed25519, id_rsa…) in ~/.ssh. */
  automatic: boolean
  /** Git in DiffStation signs in with it. */
  used: boolean
}

export interface SshKeys {
  /** ~/.ssh: read, never written by DiffStation. */
  folder: string
  /** Where DiffStation keeps the keys it creates. */
  ownFolder: string
  keys: SshKey[]
  /** Why DiffStation can't create keys here (no ssh-keygen found); null when it can. */
  cannotCreate: string | null
  /** The user's own SSH command (GIT_SSH_COMMAND, GIT_SSH or core.sshCommand), which DiffStation leaves alone:
   *  then keys DiffStation adds aren't used. null when DiffStation sets the command. */
  ownCommand: string | null
}

/** A GitHub repository a local repository's remote points to. */
export interface GitHubRepoRef {
  /** The service, and its host: github.com, a GitHub Enterprise Server, gitlab.com, codeberg.org… */
  kind: HostKind
  host: string
  /** The owner's path: a user, organization or workspace; a GitLab group may have subgroups (group/sub). */
  owner: string
  name: string
  /** The local remote that points to it, e.g. origin or upstream. */
  remote: string
}

export type PullRequestState = 'open' | 'closed' | 'merged'

export interface PullRequest {
  number: number
  title: string
  state: PullRequestState
  draft: boolean
  author: string
  authorAvatar: string
  /** Branch the changes come from, and the repository it lives in (owner/name; null if that fork was deleted). */
  headRef: string
  headRepo: string | null
  headSha: string
  baseRef: string
  /** The head branch is in another repository (a fork). */
  fromFork: boolean
  url: string
  createdAt: number
  updatedAt: number
  /** It is the pull request of the branch checked out now. */
  isCurrentBranch: boolean
}

export type CheckState = 'success' | 'failure' | 'pending' | 'neutral' | 'skipped'

export interface PullRequestCheck {
  name: string
  state: CheckState
  /** e.g. "Tests passed", "in progress", the conclusion GitHub reports. */
  description: string
  url: string | null
}

export interface PullRequestDetail extends PullRequest {
  body: string
  /** null while GitHub is still working it out. */
  mergeable: boolean | null
  /** null when the host doesn't say. */
  commits: number | null
  additions: number | null
  deletions: number | null
  changedFiles: number | null
  checks: PullRequestCheck[]
  /** The worst of the checks: failure > pending > success; null if there are none. */
  checksState: CheckState | null
}

export interface IssueLabel {
  name: string
  /** Hex colour without the #, as GitHub gives it. */
  color: string
  description: string | null
}

/** open, closed (done) or closed as not planned. */
export type IssueState = 'open' | 'closed' | 'not_planned'

export interface Issue {
  number: number
  title: string
  state: IssueState
  author: string
  authorAvatar: string
  labels: IssueLabel[]
  assignees: string[]
  comments: number
  url: string
  createdAt: number
  updatedAt: number
  /** GitHub numbers issues and pull requests together: this number is a pull request. */
  isPull: boolean
}

export interface IssueComment {
  author: string
  authorAvatar: string
  body: string
  createdAt: number
  url: string
}

export interface IssueDetail extends Issue {
  body: string
  closedAt: number | null
  /** The newest comments (up to 100), oldest first. */
  commentList: IssueComment[]
}

export interface IssueList {
  /** The repository the issues belong to; null when no remote points to GitHub. */
  repo: GitHubRepoRef | null
  /** The repository has issues turned off. */
  disabled: boolean
  issues: Issue[]
}

export interface PullRequestList {
  /** The repository the pull requests belong to; null when no remote points to GitHub. */
  repo: GitHubRepoRef | null
  pulls: PullRequest[]
}

/** What the "create pull request" form needs to know about the current branch. */
export interface PullRequestDraft {
  repo: GitHubRepoRef
  branch: string
  /** owner:branch as GitHub names the head of the new pull request. */
  head: string
  defaultBase: string
  /** Branches of the GitHub repository (possible bases). */
  bases: string[]
  /** The branch is on GitHub with all its commits (otherwise push first). */
  pushed: boolean
  /** Local commits not on GitHub yet; null without an upstream. */
  unpushed: number | null
  /** An open pull request for this branch already, if any. */
  existing: PullRequest | null
  suggestedTitle: string
  suggestedBody: string
  /** GitHub (github.com) only: the drawings and models it changes, for diff images (see shared/diffImages.ts). */
  diffImages: DiffImagesInfo | null
}

/** Diff images for a new pull request, as far as the last fetch knows. */
export interface DiffImagesInfo {
  /** Drawings and models the branch changes since it left the default branch. */
  files: string[]
  /** The workflow that makes the pictures is in the branch or the default branch. */
  workflow: boolean
  /** The workflow that posts them is on the default branch (it only runs from there). */
  publish: boolean
}

export interface NewPullRequest {
  title: string
  body: string
  base: string
  draft: boolean
}

/** Which tags a fetch brings in: Git's usual (tags on fetched commits), all, or none. */
export type RemoteTags = 'default' | 'all' | 'none'

/** A remote of a local repository. */
export interface RemoteInfo {
  name: string
  /** Fetch URL as configured. */
  url: string
  /** A separate URL for pushing (remote.<name>.pushurl), or null when pushes use `url`. */
  pushUrl: string | null
  tags: RemoteTags
  /** The branches fetched: null for all, or names and patterns (feature/*). */
  branches: string[] | null
  /** Its fetch settings are hand-written refspecs that `branches` can't describe. */
  customFetch: boolean
  /** remote.pushDefault: Push goes to this remote for every branch. */
  pushDefault: boolean
  /** The GitHub repository it points to, if it is on github.com or the signed-in GitHub Enterprise Server. */
  github: { host: string; owner: string; name: string } | null
  /** The hosted repository it points to on any known host (GitHub, GitLab, Gitea / Forgejo, Bitbucket). */
  hosted: { kind: HostKind; host: string; owner: string; name: string } | null
}

/** A remote to add, or a remote's new settings. */
export interface RemoteRequest {
  name: string
  url: string
  /** Empty: pushes use `url`. */
  pushUrl: string
  tags: RemoteTags
  /** null: fetch all branches. */
  branches: string[] | null
}

/** What connecting to a URL found, before it is added. */
export interface RemoteCheck {
  ok: boolean
  branches: number
  /** The branch its HEAD points to, when the server says. */
  defaultBranch: string | null
  error: string | null
}

/** One remote's part of a push to several. */
export interface PushToResult {
  remote: string
  error: string | null
}

/** An account a repository can be created under: the signed-in user or one of their organizations. */
export interface GitHubOwner {
  login: string
  kind: 'user' | 'org'
  avatarUrl: string
}

export interface PublishRequest {
  /** Where to publish: github.com, the GitHub Enterprise Server, or a signed-in GitLab, Gitea or Bitbucket host. */
  host: string
  /** The signed-in user's login or an organization's. */
  owner: string
  name: string
  description: string
  private: boolean
}

export interface PublishResult {
  /** owner/name on GitHub. */
  fullName: string
  url: string
  /** The remote added for it. */
  remote: string
  /** The branch pushed, or null when there was nothing to push (no commits, detached HEAD). */
  pushed: string | null
  /** Why the push failed: the repository and remote exist, so Push can try again. */
  pushError: string | null
}

/** What forking the repository's GitHub origin would do. */
export interface ForkInfo {
  /** The repository `origin` points to. */
  repo: GitHubRepoRef
  /** The signed-in account can push to it already (no fork needed); null if GitHub didn't say. */
  canPush: boolean | null
  /** The signed-in user's login. */
  viewer: string
  /** The local repository already has a remote named `upstream` (forking would need that name). */
  upstreamExists: boolean
}

export interface ForkResult {
  /** owner/name of the fork. */
  fullName: string
  url: string
  /** The original repository, now the `upstream` remote. */
  parent: string
  /** The fork was fetched (GitHub can take a moment to create it: otherwise Fetch later). */
  fetched: boolean
}

export interface DeviceCodeInfo {
  /** Code the user types at verificationUri, e.g. `ABCD-1234`. */
  userCode: string
  verificationUri: string
  /** Seconds until the code expires. */
  expiresIn: number
}

export interface GitHubRepo {
  kind: HostKind
  /** github.com, a GitHub Enterprise Server host, gitlab.com… */
  host: string
  /** Unique per host. */
  id: number | string
  name: string
  /** `owner/name` */
  fullName: string
  owner: string
  private: boolean
  fork: boolean
  archived: boolean
  description: string | null
  cloneUrl: string
  htmlUrl: string
  /** Last push, ms since epoch. */
  pushedAt: number
}

/** One progress update parsed from Git's `--progress` output. */
export interface ProgressPhase {
  /** Human-readable phase, e.g. `Downloading`. */
  phase: string
  /** Overall progress, 0–100. */
  percent: number
  /** e.g. `450 / 1,000 · 1.20 MiB | 2.30 MiB/s` */
  detail: string
}

export type ProgressOperation = 'clone' | 'fetch' | 'pull' | 'push'

export interface OperationProgress extends ProgressPhase {
  operation: ProgressOperation
  /** The repository, or null for a clone (it has no id yet). */
  repoId: string | null
}

/** Something changed in the watched repository outside the app's own actions. */
export interface RepoChange {
  repoId: string
  /** Files in the working tree changed: refresh the status and diff. */
  worktree: boolean
  /** HEAD, the index, refs or an operation changed: refresh branches and history too. */
  git: boolean
}

/**
 * system = follow the operating system: its light/dark setting, and its high-contrast mode
 * (Windows contrast themes) when that is on. hc-dark / hc-light = high contrast, always.
 */
export type ThemeSetting = 'system' | 'dark' | 'light' | 'hc-dark' | 'hc-light'

export const THEME_SETTINGS: readonly ThemeSetting[] = ['system', 'dark', 'light', 'hc-dark', 'hc-light']

/** App preferences, stored in settings.json in the app's data folder. */
export interface AppSettings {
  theme: ThemeSetting
  /** Folder new clones go into (a subfolder per repository); null = ask every time. */
  defaultCloneFolder: string | null
  /** Check GitHub Releases for a new version at start and every few hours, and download it. */
  autoUpdate: boolean
  /** The built-in terminal's shell (a path from terminalShells); null = the default. */
  terminalShell: string | null
  /** Show commit authors' profile pictures (from GitHub and Gravatar, looked up by email); off = initials only. */
  showAvatars: boolean
  /** Draw with the graphics card; off = everything on the CPU. Takes effect when DiffStation starts. */
  gpuAcceleration: boolean
}

/** What Settings → About shows: this DiffStation and what it runs on. */
export interface AboutInfo {
  version: string
  /** Electron, Chromium and Node.js versions. Electron and Chromium are null in the browser preview. */
  electron: string | null
  chrome: string | null
  node: string
  /** The Git that DiffStation runs (bundled with it), e.g. "2.47.1"; null if it couldn't be asked. */
  git: string | null
  /** The operating system, e.g. "Linux 6.8.0 (x64)". */
  os: string
}

/** How this run of DiffStation draws. */
export interface GpuStatus {
  /** The graphics card is in use (the setting as it was when DiffStation started). */
  accelerated: boolean
  /** False in the browser preview, where the browser decides. */
  applies: boolean
}

/** A shell the built-in terminal can start. */
export interface TerminalShell {
  label: string
  path: string
  args: string[]
}

export interface TerminalShells {
  shells: TerminalShell[]
  /** Why there is no terminal (no pseudo-terminal module for this platform), else null. */
  unavailable: string | null
}

/** A running terminal. */
export interface TerminalInfo {
  id: string
  /** The shell's name, e.g. PowerShell. */
  shell: string
  /** The shell's program. */
  shellPath?: string
  cwd: string
}

export type TerminalEvent = { id: string; kind: 'data'; data: string } | { id: string; kind: 'exit'; exitCode: number }

/**
 * unsupported: this copy can't update itself (see `reason`) · idle: not checked yet ·
 * checking · up-to-date · downloading `version` · ready: `version` installs on restart · error
 */
export type UpdateState = 'unsupported' | 'idle' | 'checking' | 'up-to-date' | 'downloading' | 'ready' | 'error'

export interface UpdateStatus {
  state: UpdateState
  currentVersion: string
  /** The newer version found (downloading or ready). */
  version: string | null
  /** Download progress, 0–100. */
  percent: number | null
  /** Why this copy can't update itself, or what went wrong. */
  reason: string | null
  /** When the last check finished (ms since epoch). */
  lastChecked: number | null
}

export interface WatchStatus {
  watching: boolean
  /** Why watching failed (the app then refreshes when its window gets focus). */
  error: string | null
}

export interface AppApi {
  // Repositories
  listRepos(): Promise<RepoInfo[]>
  addRepo(): Promise<RepoInfo | null>
  initRepo(): Promise<RepoInfo | null>
  /**
   * Clone into parent/<name from URL>. With no parent, asks for one first.
   * Resolves null if the user cancels the picker or the clone.
   */
  cloneRepo(url: string, parent?: string | null): Promise<RepoInfo | null>
  /** Ask the user for a folder (a native picker); null if cancelled. */
  chooseFolder(title: string, defaultPath: string | null): Promise<string | null>
  /** Stop the running clone and remove its partial folder. */
  cancelClone(): Promise<void>
  removeRepo(repoId: string): Promise<void>
  openInFileManager(repoId: string): Promise<void>

  /** Watch this repository for outside changes (only one at a time); null stops watching. */
  watchRepo(repoId: string | null): Promise<WatchStatus>

  // Working copy
  status(repoId: string): Promise<RepoStatus>
  diff(repoId: string, req: DiffRequest): Promise<string>
  stage(repoId: string, paths: string[]): Promise<void>
  unstage(repoId: string, paths: string[]): Promise<void>
  discard(repoId: string, files: DiscardRequest[]): Promise<void>
  /** Stage / unstage / discard selected lines of one file. */
  applyLines(repoId: string, req: LineActionRequest): Promise<void>

  // Git identity (user.name / user.email)
  /** The identity for a repository (or only the global one, for null). */
  gitIdentity(repoId: string | null): Promise<IdentityInfo>
  /** Save the identity for all repositories (global) or only for repoId. */
  setGitIdentity(name: string, email: string, scope: IdentityScope, repoId: string | null): Promise<void>
  /** Remove a repository's own name / email, so it uses the global identity again. */
  clearRepoIdentity(repoId: string): Promise<void>

  // App settings
  getSettings(): Promise<AppSettings>
  /** Change some settings; returns all of them. Rejects invalid values (e.g. a folder that doesn't exist). */
  updateSettings(changes: Partial<AppSettings>): Promise<AppSettings>

  // Conflicts
  conflictInfo(repoId: string, path: string): Promise<ConflictInfo>
  /** Write the merged text to the file and mark it resolved. */
  resolveConflict(repoId: string, path: string, content: string): Promise<void>
  /** Resolve by taking one side's whole version. */
  resolveConflictWithSide(repoId: string, path: string, side: ConflictSide): Promise<void>
  abortOperation(repoId: string): Promise<void>
  continueOperation(repoId: string): Promise<void>
  commit(repoId: string, message: string, amend: boolean): Promise<void>

  // History & branches
  /** Every branch, tag and HEAD, and their signature. */
  logState(repoId: string): Promise<LogState>
  /** `count` commits from `tips` after the first `skip`, newest first: pages that join up. */
  logRange(repoId: string, tips: string[], skip: number, count: number): Promise<Commit[]>
  /** What moved between two sets of tips, and the labels now on `labelled`; null when it is more than `max` commits either way. */
  logChanges(repoId: string, before: string[], after: string[], labelled: string[], max: number): Promise<LogChanges | null>
  /** Whether Git has its index for walking history (a commit-graph); true too when it is turned off. */
  hasCommitGraph(repoId: string): Promise<boolean>
  /** Write that index, so History loads quickly in a large repository. */
  writeCommitGraph(repoId: string): Promise<void>
  /** Commits in `to` and not in `from` (branches, tags or ids; `from` null: all of `to`) for a changelog. */
  changelog(repoId: string, from: string | null, to: string, merges: boolean): Promise<ChangelogRange>
  /** The newest tag before `to`, where a changelog usually starts; null without one. */
  changelogStart(repoId: string, to: string): Promise<string | null>
  /** A commit's whole message (History loads only the first line of each). */
  commitMessage(repoId: string, sha: string): Promise<string>
  /** A commit's message and the files it changed, without the diffs. */
  commitSummary(repoId: string, sha: string): Promise<CommitSummary>
  /** One file's diff in a commit (`oldPath` for a rename). */
  commitFileDiff(repoId: string, sha: string, path: string, oldPath: string | null): Promise<string>
  /** File contents by blob id (abbreviated ids work), at most 400; null for binary, missing or very large files. */
  blobs(repoId: string, oids: string[]): Promise<(string | null)[]>
  showCommit(repoId: string, sha: string): Promise<string>
  branches(repoId: string): Promise<Branch[]>
  /** Branch, remote branch and tag names. */
  refNames(repoId: string): Promise<RefNames>
  /** The newest `limit` commits of a branch, tag or commit (at most 5,000). */
  refCommits(repoId: string, ref: string, limit: number): Promise<RefCommits>
  /** Compare two branches, tags or commits. */
  compare(repoId: string, base: string, head: string, mode: CompareMode): Promise<CompareResult>
  /** The diff of a comparison: all files, or one (oldPath for a rename). */
  compareDiff(repoId: string, base: string, head: string, mode: CompareMode, path: string | null, oldPath?: string | null): Promise<string>
  checkout(repoId: string, name: string, remote: boolean): Promise<void>
  /** Create a branch at startPoint (default HEAD); checks it out unless checkout is false. */
  createBranch(repoId: string, name: string, startPoint?: string | null, checkout?: boolean): Promise<void>
  /** Check out a commit without a branch (detached HEAD). */
  checkoutCommit(repoId: string, sha: string): Promise<void>
  /** Search all branches' history. */
  searchCommits(repoId: string, search: CommitSearch): Promise<CommitSearchResult>
  /** Tag a commit: annotated when a message is given (needs your Git identity), otherwise lightweight. */
  /** Resolves to the new tag (what deleteTag would return), for undo / redo. */
  createTag(repoId: string, name: string, sha: string, message: string | null): Promise<DeletedTag>
  deleteTag(repoId: string, name: string): Promise<DeletedTag>
  /** Undo deleteTag (refuses if a tag with that name exists again). */
  restoreTag(repoId: string, tag: DeletedTag): Promise<void>
  /** Push one tag; resolves to the remote it was pushed to. */
  pushTag(repoId: string, name: string): Promise<string>
  /** Merge a local or remote branch into the current branch. Conflicts are a result, not an error. */
  mergeBranch(repoId: string, name: string): Promise<MergeResult>
  /** Rename a local branch; unsetUpstream stops it tracking the old remote branch name. */
  renameBranch(repoId: string, oldName: string, newName: string, unsetUpstream: boolean): Promise<void>
  branchDeleteInfo(repoId: string, name: string, remote: boolean): Promise<BranchDeleteInfo>
  /** Delete a local branch (and optionally its upstream on the remote). */
  deleteBranch(
    repoId: string,
    name: string,
    options: { force: boolean; deleteUpstream: boolean; expectedSha: string }
  ): Promise<DeletedBranch>
  /** Delete a branch on its remote, e.g. `origin/feature`. */
  deleteRemoteBranch(repoId: string, name: string, expectedSha: string): Promise<void>
  rebasePreview(repoId: string, onto: string): Promise<RebasePreview>
  /** Rebase the current branch onto a local or remote branch. Conflicts are a result, not an error. */
  rebaseOnto(repoId: string, onto: string, autostash: boolean, expectedHead: string): Promise<RebaseResult>
  /** During a rebase: drop the commit it stopped at and go on. */
  /** The current branch's commits from `from` (included) to HEAD, for an interactive rebase. */
  interactiveRebasePreview(repoId: string, from: string): Promise<InteractiveRebasePreview>
  /** Reorder, reword, squash, fixup or drop commits. Conflicts are a result, not an error. */
  interactiveRebase(repoId: string, plan: InteractiveRebasePlan): Promise<RebaseResult>
  rebaseSkip(repoId: string): Promise<void>
  /** Skip the email patch git am stopped at and go on with the next one. */
  amSkip(repoId: string): Promise<void>

  // Patches
  /** Make a patch (the page saves it, or copies it). */
  createPatch(repoId: string, source: PatchSource): Promise<PatchFile>
  /** Read a patch: its commits and files, and whether it applies to the working copy. */
  inspectPatch(repoId: string, text: string): Promise<PatchInfo>
  applyPatch(repoId: string, text: string, request: PatchApplyRequest): Promise<PatchApplyResult>
  /** Save text to a file the user picks (a native save dialog); false if cancelled. */
  saveTextFile(title: string, name: string, text: string): Promise<boolean>
  /** Save text in the Downloads folder without asking (a new name if one is taken); the file's path ('' in a browser). */
  downloadTextFile(name: string, text: string): Promise<string>
  /** Show a file DiffStation downloaded in the file manager. */
  showDownload(path: string): Promise<void>
  /** Let the user pick a text file (a native open dialog); null if cancelled. */
  openTextFile(title: string, kind: 'patch' | 'any'): Promise<{ name: string; text: string } | null>
  /** Put text on the clipboard (works whether or not the window has focus). */
  copyText(text: string): Promise<void>
  /** Undo a local delete. */
  restoreBranch(repoId: string, name: string, sha: string, upstream: string | null): Promise<void>
  /** Commits only on a and only on b. */
  branchRelation(repoId: string, a: BranchRef, b: BranchRef): Promise<BranchRelation>
  /** Fast-forward a local branch that is not checked out to another branch. */
  fastForwardBranch(repoId: string, name: string, to: BranchRef, expectedSha: string): Promise<FastForwardResult>
  /** Apply a commit from another branch onto the current branch as a new commit. */
  cherryPick(repoId: string, sha: string): Promise<PickResult>
  /** Create a new commit on the current branch that undoes one of its commits. */
  revertCommit(repoId: string, sha: string): Promise<PickResult>
  resetPreview(repoId: string, sha: string): Promise<ResetPreview>
  /** Move HEAD (and the current branch) to a commit. Fails if HEAD is no longer expectedHead. */
  resetTo(repoId: string, sha: string, mode: ResetMode, expectedHead: string): Promise<ResetResult>
  /** The current branch and commit (read before and after an action, to record its undo). */
  headState(repoId: string): Promise<HeadState>
  /** Apply recorded undo / redo steps (in order). */
  applyUndoSteps(repoId: string, steps: UndoStep[]): Promise<UndoOutcome>

  // Files: history and blame
  listFiles(repoId: string): Promise<{ files: string[]; truncated: boolean }>
  /** Commits that changed the file, newest first, following renames. */
  fileHistory(repoId: string, path: string): Promise<FileHistoryEntry[]>
  /** Size, line count and kind of a working-copy file. */
  fileInfo(repoId: string, path: string): Promise<FileInfo>
  /**
   * One version of an image in a diff: the blob `oid` (from the diff's index line, may be abbreviated), or,
   * when Git hasn't stored that version (unstaged and untracked changes), the working copy of `path` if it
   * is that version. Over 20 MB only with force.
   */
  imageBlob(repoId: string, oid: string, path: string, force?: boolean): Promise<ImageBlob>
  /** A version of a .kicad_sch or .kicad_pcb, drawn by the user's KiCad. Over 20 MB only with force. */
  kicadRender(repoId: string, oid: string, path: string, force?: boolean): Promise<KicadRender>
  /** The KiCad in use; with again, look for it again (after installing it). */
  kicadInfo(again?: boolean): Promise<KicadInfo>
  /** A version of an EasyEDA schematic or board (Standard .json, Pro .epro), drawn by DiffStation. Over 20 MB only with force. */
  easyedaRender(repoId: string, oid: string, path: string, force?: boolean): Promise<EdaRender>
  /** A version of an Altium schematic (.SchDoc) or board (.PcbDoc), ASCII or binary, drawn by DiffStation. Over 20 MB only with force. */
  altiumRender(repoId: string, oid: string, path: string, force?: boolean): Promise<EdaRender>
  /** One commit's change to one file. Pass oldPath for a rename. */
  fileDiff(repoId: string, sha: string, path: string, oldPath: string | null): Promise<string>
  /** Blame the working-copy file (rev null) or the file as of a commit. */
  blame(repoId: string, path: string, rev: string | null): Promise<BlameResult>

  // Stash
  stashes(repoId: string): Promise<StashEntry[]>
  stashSave(repoId: string, options: StashSaveOptions): Promise<void>
  stashShow(repoId: string, ref: StashRef): Promise<string>
  /** Apply (pop = and then drop) an entry. Conflicts are a result, not an error; a pop then keeps the entry. */
  stashApply(repoId: string, ref: StashRef, pop: boolean): Promise<StashApplyResult>
  stashDrop(repoId: string, ref: StashRef): Promise<void>

  // Remotes
  fetch(repoId: string): Promise<void>
  pull(repoId: string): Promise<void>
  push(repoId: string): Promise<void>
  /** Fetch one remote. */
  fetchRemote(repoId: string, name: string): Promise<void>
  /** Pull `branch` of `remote` into the current branch once, whatever it tracks. */
  pullFrom(repoId: string, remote: string, branch: string): Promise<void>
  /**
   * Push the current branch to each remote as `remoteBranch`. With one remote a failure throws;
   * with several, each result is returned. The upstream changes with `setUpstream` (one remote
   * only), or when the branch has none.
   */
  pushTo(repoId: string, remotes: string[], remoteBranch: string, setUpstream: boolean): Promise<PushToResult[]>
  /** Connect to a URL without adding it. */
  remoteCheck(repoId: string, url: string): Promise<RemoteCheck>
  /** Add a remote and, with `fetch`, fetch it; a failed fetch keeps the remote. */
  remoteAdd(repoId: string, request: RemoteRequest, fetch: boolean): Promise<{ fetchError: string | null }>
  remoteEdit(repoId: string, name: string, request: RemoteRequest): Promise<void>
  /** Remove a remote and its remote branches here; nothing changes on the server. */
  remoteRemove(repoId: string, name: string): Promise<void>
  /** Where Push goes for every branch, or null for each branch's upstream. */
  setPushDefault(repoId: string, name: string | null): Promise<void>
  /** Make a local branch track a remote branch such as `origin/main`, or nothing (null). */
  setUpstream(repoId: string, branch: string, upstream: string | null): Promise<void>
  forcePushPreview(repoId: string): Promise<ForcePushPreview>
  /** Force push with lease: refused if the remote branch is no longer at expectedRemoteSha. */
  forcePush(repoId: string, expectedLocalSha: string, expectedRemoteSha: string): Promise<void>

  // GitHub account (OAuth Device Flow)
  githubAccount(): Promise<GitHubAccount | null>
  /** Request a device code. Show userCode to the user, then call githubSignInWait. */
  githubSignInStart(): Promise<DeviceCodeInfo>
  /** Resolves once the user approves in the browser; rejects on expiry, denial or cancel. */
  githubSignInWait(): Promise<GitHubAccount>
  githubSignInCancel(): Promise<void>
  githubSignOut(): Promise<void>
  /** Repositories of every signed-in account (GitHub, GitHub Enterprise, GitLab, Gitea / Forgejo, Bitbucket). */
  githubRepos(): Promise<GitHubRepo[]>
  /** Where the user can create repositories on a host (default github.com): themselves, then organizations, groups or workspaces. */
  githubOwners(host?: string): Promise<GitHubOwner[]>

  // GitHub Enterprise Server (signed in with a personal access token)
  enterpriseAccount(): Promise<GitHubAccount | null>
  /** Check the token against the server and remember both; replaces an earlier enterprise account. */
  enterpriseSignIn(server: string, token: string): Promise<GitHubAccount>
  enterpriseSignOut(): Promise<void>

  // GitLab, Gitea / Forgejo and Bitbucket Cloud (signed in with a token; one account per host)
  hostAccounts(): Promise<HostAccount[]>
  /** Check the token with the server and remember both; replaces an earlier account on that host. */
  hostSignIn(request: HostSignInRequest): Promise<HostAccount>
  hostSignOut(kind: HostKind, host: string): Promise<void>

  // Other Git servers (no API: a user name and password or token Git sends over http(s))
  gitServers(): Promise<GitServerLogin[]>
  /** Remember a sign-in; replaces an earlier one for the same address. */
  gitServerAdd(request: GitServerRequest): Promise<GitServerLogin>
  gitServerRemove(url: string): Promise<void>

  // SSH keys
  sshKeys(): Promise<SshKeys>
  /** Create an ed25519 key pair with no passphrase in DiffStation's own folder (name: a file name, like github_work). */
  sshKeyCreate(name: string, comment: string): Promise<SshKeys>
  /** Give Git a key from another file. The desktop app asks for the file when path is null. */
  sshKeyAdd(path: string | null): Promise<SshKeys>
  /** Stop using a key: one DiffStation created is deleted (both files); any other only stops being used, its files stay. */
  sshKeyRemove(path: string): Promise<SshKeys>

  // Built-in terminal
  terminalShells(): Promise<TerminalShells>
  /** Start the chosen shell in the repository's folder (null: the home folder). Output comes through onTerminal. */
  /** Start a terminal in the repository's folder (home without one), with the given shell (a path
   *  from terminalShells; null or left out: the default from Settings). */
  terminalStart(repoId: string | null, cols: number, rows: number, shell?: string | null): Promise<TerminalInfo>
  terminalWrite(id: string, data: string): Promise<void>
  terminalResize(id: string, cols: number, rows: number): Promise<void>
  /** Close one terminal; null closes all of them (the page started again). */
  terminalKill(id: string | null): Promise<void>

  // Starting DiffStation with a folder or a task (command line, File Explorer, jump list)
  /** Requests made before the window was ready; later ones arrive through onLaunch. */
  takeLaunchRequests(): Promise<LaunchResult[]>
  windowsIntegration(): Promise<WindowsIntegration>
  setExplorerMenu(enabled: boolean): Promise<WindowsIntegration>

  // App updates (GitHub Releases)
  updateStatus(): Promise<UpdateStatus>
  /** Check now (and download a newer version); resolves to the status once the check is done. */
  checkForUpdates(): Promise<UpdateStatus>
  /** Quit, install the downloaded version and start it. */
  installUpdate(): Promise<void>

  /** This DiffStation's version and what it runs on (Settings → About). */
  aboutInfo(): Promise<AboutInfo>

  // Drawing
  gpuStatus(): Promise<GpuStatus>
  /** Quit and start DiffStation again (to apply the GPU setting). */
  restartApp(): Promise<void>

  // Remotes, publishing and forks
  remotes(repoId: string): Promise<RemoteInfo[]>
  /** Create a GitHub repository, add it as a remote and push the current branch to it. */
  publishRepository(repoId: string, request: PublishRequest): Promise<PublishResult>
  forkInfo(repoId: string): Promise<ForkInfo>
  /** Fork origin on its host (into `organization`, or the user's account): origin becomes the fork, the original `upstream`. */
  forkRepository(repoId: string, organization: string | null): Promise<ForkResult>

  // Pull requests (GitHub)
  pullRequests(repoId: string, state: 'open' | 'closed'): Promise<PullRequestList>
  pullRequest(repoId: string, number: number): Promise<PullRequestDetail>
  /** Fetch a pull request's branch and switch to it; resolves to the local branch name. */
  checkoutPullRequest(repoId: string, number: number): Promise<string>
  pullRequestDraft(repoId: string): Promise<PullRequestDraft>
  createPullRequest(repoId: string, pr: NewPullRequest): Promise<PullRequest>
  /** Write the diff images workflows into the working copy (not committed); returns the files written. */
  addDiffImagesWorkflows(repoId: string): Promise<string[]>

  // Issues (GitHub)
  /** Issues of the repository's GitHub remote (upstream if there is one), newest activity first; pull requests left out. */
  issues(repoId: string, state: 'open' | 'closed'): Promise<IssueList>
  /** One issue (or pull request: see isPull) with its body and comments. */
  issue(repoId: string, number: number): Promise<IssueDetail>
}

export const API_METHODS = [
  'listRepos',
  'addRepo',
  'initRepo',
  'cloneRepo',
  'chooseFolder',
  'cancelClone',
  'removeRepo',
  'openInFileManager',
  'watchRepo',
  'status',
  'diff',
  'stage',
  'unstage',
  'discard',
  'applyLines',
  'gitIdentity',
  'setGitIdentity',
  'clearRepoIdentity',
  'getSettings',
  'updateSettings',
  'conflictInfo',
  'resolveConflict',
  'resolveConflictWithSide',
  'abortOperation',
  'continueOperation',
  'commit',
  'logState',
  'logRange',
  'logChanges',
  'hasCommitGraph',
  'writeCommitGraph',
  'changelog',
  'changelogStart',
  'commitMessage',
  'commitSummary',
  'commitFileDiff',
  'blobs',
  'showCommit',
  'branches',
  'refNames',
  'refCommits',
  'compare',
  'compareDiff',
  'checkout',
  'createBranch',
  'checkoutCommit',
  'searchCommits',
  'createTag',
  'deleteTag',
  'restoreTag',
  'pushTag',
  'mergeBranch',
  'renameBranch',
  'branchDeleteInfo',
  'deleteBranch',
  'deleteRemoteBranch',
  'restoreBranch',
  'branchRelation',
  'fastForwardBranch',
  'rebasePreview',
  'rebaseOnto',
  'interactiveRebasePreview',
  'interactiveRebase',
  'rebaseSkip',
  'amSkip',
  'createPatch',
  'inspectPatch',
  'applyPatch',
  'saveTextFile',
  'downloadTextFile',
  'showDownload',
  'openTextFile',
  'copyText',
  'cherryPick',
  'revertCommit',
  'resetPreview',
  'resetTo',
  'headState',
  'applyUndoSteps',
  'listFiles',
  'fileHistory',
  'fileInfo',
  'imageBlob',
  'kicadRender',
  'kicadInfo',
  'easyedaRender',
  'altiumRender',
  'fileDiff',
  'blame',
  'stashes',
  'stashSave',
  'stashShow',
  'stashApply',
  'stashDrop',
  'fetch',
  'pull',
  'push',
  'fetchRemote',
  'pullFrom',
  'pushTo',
  'remoteCheck',
  'remoteAdd',
  'remoteEdit',
  'remoteRemove',
  'setPushDefault',
  'setUpstream',
  'forcePushPreview',
  'forcePush',
  'githubAccount',
  'githubSignInStart',
  'githubSignInWait',
  'githubSignInCancel',
  'githubSignOut',
  'githubRepos',
  'githubOwners',
  'enterpriseAccount',
  'enterpriseSignIn',
  'enterpriseSignOut',
  'hostAccounts',
  'hostSignIn',
  'hostSignOut',
  'gitServers',
  'gitServerAdd',
  'gitServerRemove',
  'sshKeys',
  'sshKeyCreate',
  'sshKeyAdd',
  'sshKeyRemove',
  'terminalShells',
  'terminalStart',
  'terminalWrite',
  'terminalResize',
  'terminalKill',
  'takeLaunchRequests',
  'windowsIntegration',
  'setExplorerMenu',
  'updateStatus',
  'aboutInfo',
  'checkForUpdates',
  'installUpdate',
  'gpuStatus',
  'restartApp',
  'remotes',
  'publishRepository',
  'forkInfo',
  'forkRepository',
  'pullRequests',
  'pullRequest',
  'checkoutPullRequest',
  'pullRequestDraft',
  'createPullRequest',
  'addDiffImagesWorkflows',
  'issues',
  'issue'
] as const satisfies readonly (keyof AppApi)[]

// Compile-time check: fails if a method of AppApi is missing from API_METHODS.
type Missing = Exclude<keyof AppApi, (typeof API_METHODS)[number]>
const allMethodsListed: [Missing] extends [never] ? true : Missing = true
void allMethodsListed

// Events pushed from the main process (not request/response).
export const PROGRESS_CHANNEL = 'event:progress'
export const REPO_CHANGED_CHANNEL = 'event:repo-changed'
export const UPDATE_CHANNEL = 'event:update'
export const LAUNCH_CHANNEL = 'event:launch'
export const TERMINAL_CHANNEL = 'event:terminal'

export interface AppEvents {
  /** Subscribe to clone/fetch/pull/push progress; returns an unsubscribe function. */
  onProgress(listener: (progress: OperationProgress) => void): () => void
  /** Subscribe to outside changes in the watched repository; returns an unsubscribe function. */
  onRepoChanged(listener: (change: RepoChange) => void): () => void
  /** Subscribe to app update status changes; returns an unsubscribe function. */
  onUpdateStatus(listener: (status: UpdateStatus) => void): () => void
  /** Subscribe to launch requests made while DiffStation runs (a second start); returns an unsubscribe function. */
  onLaunch(listener: (result: LaunchResult) => void): () => void
  /** Subscribe to terminal output and exits; returns an unsubscribe function. */
  onTerminal(listener: (event: TerminalEvent) => void): () => void
}

/** What the preload script exposes as `window.api`. */
export type WindowApi = AppApi & AppEvents
