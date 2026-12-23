// What DiffStation needs from a hosting service, in its own terms. Each service (GitHub, GitLab, Gitea /
// Forgejo, Bitbucket Cloud) implements it over its REST API; pulls.ts and issues.ts hold the parts that
// are the same everywhere (the local branch, checking out, suggesting a title). No Electron import.
import type { GitHubOwner, GitHubRepo, HostKind, Issue, IssueDetail, PullRequest, PullRequestCheck } from '../../shared/api'

/** A repository on the service: owner is a user, organization, group path (GitLab) or workspace. */
export interface RepoRef {
  owner: string
  name: string
}

/** A pull request as the service describes it (the local parts, fromFork and isCurrentBranch, come later). */
export type PullCore = Omit<PullRequest, 'fromFork' | 'isCurrentBranch'>

export interface PullFull extends PullCore {
  body: string
  mergeable: boolean | null
  commits: number | null
  additions: number | null
  deletions: number | null
  changedFiles: number | null
  checks: PullRequestCheck[]
}

export interface NewPull {
  title: string
  body: string
  /** The branch to merge into, in `repo`. */
  base: string
  /** Where the changes are: `repo` itself or a fork of it. */
  headRepo: RepoRef
  headRef: string
  draft: boolean
}

/** A repository the service just created (published or forked). */
export interface CreatedRepo {
  /** owner/name */
  fullName: string
  url: string
  /** The https address to add as a remote. */
  cloneUrl: string
}

export interface NewRepo {
  name: string
  description: string
  private: boolean
}

/** Where Git can fetch a pull request's commits: a ref on the remote of the base repository, or a URL. */
export type PullSource = { ref: string; url?: undefined } | { url: string; ref: string }

export interface HostProvider {
  readonly kind: HostKind
  readonly host: string
  /** The signed-in user's login. */
  readonly login: string

  /** Up to 100 of the most recently updated. */
  listPulls(repo: RepoRef, state: 'open' | 'closed'): Promise<PullCore[]>
  getPull(repo: RepoRef, number: number): Promise<PullFull>
  /** How to fetch the commits of a pull request whose branch is in a repository with no remote here. */
  pullSource(repo: RepoRef, pr: PullCore): PullSource
  defaultBranch(repo: RepoRef): Promise<string>
  branches(repo: RepoRef): Promise<string[]>
  /** The open pull request from headRepo's headRef into repo, if any. */
  findOpenPull(repo: RepoRef, headRepo: RepoRef, headRef: string): Promise<PullCore | null>
  createPull(repo: RepoRef, pull: NewPull): Promise<PullCore>

  /** Up to 100 with the latest activity; 'disabled' when the repository has no issue tracker. */
  listIssues(repo: RepoRef, state: 'open' | 'closed'): Promise<Issue[] | 'disabled'>
  /** null when there is no such issue. */
  getIssue(repo: RepoRef, number: number): Promise<IssueDetail | null>

  /** Repositories the user can push to or is a member of, most recently active first. */
  listRepos(): Promise<GitHubRepo[]>

  /** Where the user can create repositories: themselves first (kind 'user'), then organizations, groups or workspaces. */
  owners(): Promise<GitHubOwner[]>
  /** Create an empty repository under one of owners(). */
  createRepo(owner: GitHubOwner, repo: NewRepo): Promise<CreatedRepo>
  /** Whether the user can push to a repository; null when the service doesn't say. */
  canPush(repo: RepoRef): Promise<boolean | null>
  /** Fork a repository to the user (owner null) or to one of their organizations. */
  forkRepo(repo: RepoRef, owner: GitHubOwner | null): Promise<CreatedRepo>
}

export const fullName = (r: RepoRef) => `${r.owner}/${r.name}`
export const sameRepo = (a: string | null | undefined, b: string) => !!a && a.toLowerCase() === b.toLowerCase()

/** Keep the newest `n` comments of a list sorted oldest first. */
export const newest = <T>(items: T[], n = 100) => items.slice(-n)

export function parseTime(s: string | null | undefined): number {
  const t = s ? Date.parse(s) : NaN
  return Number.isNaN(t) ? 0 : t
}

/** A label colour as "rrggbb" (services give "#RRGGBB", "rrggbb" or nothing). */
export function hexColor(c: string | null | undefined): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(c ?? '')
  return m ? m[1].toLowerCase() : '888888'
}
