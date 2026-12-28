// Artifacts linked to a branch of a repository (server/artifactGit.ts, src/apps/ArtifactGit.tsx):
// the shared contract. The server imports this file, so it is in the Dockerfile's COPY list. No
// browser or Node APIs here.
//
// HTTP API, for the signed-in owner of the artifact (404 otherwise):
//
// POST   /api/artifacts/git             LinkGitRequest + { title? }  -> ArtifactDetail   (a new artifact from a repository)
// GET    /api/artifacts/:id/git                                      -> ArtifactGitStatus (as last known; ?check asks the host)
// POST   /api/artifacts/:id/git         LinkGitRequest               -> LinkGitResponse
// DELETE /api/artifacts/:id/git                                      -> ArtifactGitStatus (the artifact and its versions stay)
// POST   /api/artifacts/:id/git/sync    { take?: 'git' }             -> ArtifactGitStatus
// GET    /api/artifacts/git/repo?source=&owner=&repo=                -> RepoLook
// GET    /api/artifacts/:id/git/review                               -> ArtifactGitReview  (what a commit would hold now, asking the host)
// GET    /api/artifacts/:id/git/diff?version=&base=&path=&from=      -> DiffPart           (the rest of a file's diff that was cut)
// POST   /api/artifacts/:id/git/commit  CommitGitRequest             -> CommitGitAnswer

/** The most characters of a commit message. */
export const COMMIT_MESSAGE_MAX = 4000

export type ArtifactGitChange = {
  /** The file's path in the artifact */
  path: string
  kind: 'added' | 'modified' | 'deleted'
  /** Runs on the host (or decides what does): only the user may commit it, not an agent */
  ci?: true
}

/** Who can see a repository, as its host says now. `internal`: everyone signed in there. */
export type RepoVisibility = 'public' | 'internal' | 'private' | 'unknown'
export const VISIBILITY: Record<RepoVisibility, string> = {
  public: 'Public: anyone can see what is committed',
  internal: 'Internal: everyone with an account on that host can see it',
  private: 'Private',
  unknown: 'Unknown: the host doesn’t say who can see it',
}
export type RepoLook = { visibility: RepoVisibility; defaultBranch: string | null }

/** One changed file of a commit. The counts are of the whole change, also when `patch` is cut. */
export type ArtifactGitDiffFile = ArtifactGitChange & {
  /** Its unified diff's hunks (from the first @@), or null for a binary file */
  patch: string | null
  additions: number
  deletions: number
  /** Bytes before and after; null where there was, or is, no file */
  oldSize: number | null
  newSize: number | null
  /** What of the diff is not in `patch`; null: all of it is there */
  cut: { lines: number; chars: number } | null
  /** Where the rest starts (DiffPart), when it is cut */
  next: number | null
}
export type DiffPart = Pick<ArtifactGitDiffFile, 'patch' | 'cut' | 'next'>

/** Something that looks like a secret. The value itself is never in here, nor in the diffs. `path` null: the commit message; `line` null: the file as such. */
export type SecretFinding = { path: string | null; line: number | null; kind: string; /** The start its format always has, like sk-ant- */ shown: string }
export const findingText = (f: SecretFinding) => `${f.path === null ? 'The commit message' : f.path}${f.line === null ? '' : `, line ${f.line}`}: ${f.kind}${f.shown ? ` (${f.shown}••••••)` : ''}`

/** What a commit would hold: exactly `version` against what was last synced (`base` stands for that). */
export type ArtifactGitReview = {
  id: string
  version: number
  base: string
  visibility: RepoVisibility
  files: ArtifactGitDiffFile[]
  secrets: SecretFinding[]
}

export type ArtifactGitLink = {
  /** "github" or "forge:<id>" */
  source: string
  /** The host's name, like GitHub */
  label: string
  kind: 'github' | 'gitea'
  owner: string
  repo: string
  branch: string
  /** '' for the whole repository, else like docs/demo */
  folder: string
  /** As the host last said */
  visibility: RepoVisibility
  /** The branch on the host's web page */
  url: string
  /** The commit last synced or committed, and its first line (written by whoever committed: plain text, never markup) */
  head: string
  message: string
  syncedAt: number
  checkedAt: number
  /** Why the last check or sync didn't work */
  error: string | null
}

/**
 * `clean`: the same on both sides. `ahead`: changes here not committed yet. `behind`: newer commits
 * there. `diverged`: both, which the user settles.
 */
export type ArtifactGitState = 'clean' | 'ahead' | 'behind' | 'diverged'

export type ArtifactGitStatus = {
  link: ArtifactGitLink | null
  state: ArtifactGitState | null
  /** What a commit would hold: the current version against what was last synced */
  changes: ArtifactGitChange[]
  /** The artifact's current version, which a commit is of */
  version: number
  /** Public links that show every new version at once ("always the latest", "choose a version") */
  liveShares: number
  /** What the last action did, when there is more to say */
  note?: string
}

/** `start`: whose files the artifact starts with when they differ: Git's (a new version) or its own (then changes to commit). */
export type LinkGitRequest = { source: string; owner: string; repo: string; branch: string; folder: string; start?: 'git' | 'mine' }
/** `differs`: nothing was linked yet, the artifact's files are not the repository's: ask again with `start`. */
export type LinkGitResponse = { differs: ArtifactGitChange[]; visibility: RepoVisibility } | ArtifactGitStatus
/**
 * `version`, `base` and `visibility`: what the user was shown (ArtifactGitReview); refused when it is
 * no longer so. `newBranch`: made at the commit last synced, for this commit, instead of the linked
 * branch. `secrets`: the key of the findings the user said yes to.
 */
export type CommitGitRequest = { message: string; version: number; base: string; visibility: RepoVisibility; newBranch?: string; secrets?: string }
export type CommitGitResponse = ArtifactGitStatus & { commit: { sha: string; url: string; branch: string } }
/** `secrets`: nothing was committed; it goes ahead when asked again with their key. */
export type CommitGitAnswer = CommitGitResponse | { secrets: SecretFinding[]; key: string }

/** Text someone else wrote, with what would hide in it made visible: control characters (a terminal obeys some) and the ones that turn the direction of the text after them. */
export const visibleText = (s: string) => s.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, (c) => (c === '\r' ? '␍' : `[U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}]`))

/** Whether a path in the repository is configuration of the host's CI (or the host itself): looked for in every folder, so a linked subfolder changes nothing. */
export const isCiPath = (path: string) => /(^|\/)(\.github|\.gitea|\.forgejo)(\/|$)|(^|\/)\.gitlab-ci\.ya?ml$/i.test(path)

/** The linked folder as kept: no slashes around it, '' for the repository's root. */
export const cleanFolder = (raw: string) => raw.trim().replace(/^(\.?\/)+|\/+$/g, '').replace(/^\.$/, '')
