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
// POST   /api/artifacts/:id/git/commit  CommitGitRequest             -> CommitGitResponse

/** The most characters of a commit message. */
export const COMMIT_MESSAGE_MAX = 4000

export type ArtifactGitChange = {
  /** The file's path in the artifact */
  path: string
  kind: 'added' | 'modified' | 'deleted'
  /** Runs on the host (or decides what does): only the user may commit it, not an agent */
  ci?: true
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
export type LinkGitResponse = { differs: ArtifactGitChange[] } | ArtifactGitStatus
/** `version`: the current version the user saw the changes of. `newBranch`: made at the commit last synced, for this commit, instead of the linked branch. */
export type CommitGitRequest = { message: string; version: number; newBranch?: string }
export type CommitGitResponse = ArtifactGitStatus & { commit: { sha: string; url: string; branch: string } }

/** Whether a path in the repository is configuration of the host's CI (or the host itself): looked for in every folder, so a linked subfolder changes nothing. */
export const isCiPath = (path: string) => /(^|\/)(\.github|\.gitea|\.forgejo)(\/|$)|(^|\/)\.gitlab-ci\.ya?ml$/i.test(path)

/** The linked folder as kept: no slashes around it, '' for the repository's root. */
export const cleanFolder = (raw: string) => raw.trim().replace(/^(\.?\/)+|\/+$/g, '').replace(/^\.$/, '')
