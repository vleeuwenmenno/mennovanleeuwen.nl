// Artifacts linked to a branch of a repository (server/artifactGit.ts, src/apps/ArtifactGit.tsx):
// the shared contract. The server imports this file, so it is in the Dockerfile's COPY list. No
// browser or Node APIs here.
//
// HTTP API, for the signed-in owner of the artifact (404 otherwise):
//
// POST   /api/artifacts/git             LinkGitRequest + { title? }  -> ArtifactDetail   (a new artifact from a repository; its files say its icon and kind, and its title unless given)
// GET    /api/artifacts/:id/git                                      -> ArtifactGitStatus (as last known; ?check asks the host)
// POST   /api/artifacts/:id/git         LinkGitRequest               -> LinkGitResponse
// DELETE /api/artifacts/:id/git                                      -> ArtifactGitStatus (the artifact and its versions stay)
// POST   /api/artifacts/:id/git/sync    { take?: 'git' }             -> ArtifactGitStatus
// GET    /api/artifacts/git/repo?source=&owner=&repo=                -> RepoLook
// GET    /api/artifacts/git/entries?source=&owner=&repo=&branch=     -> RepoEntries        (the folders with an index.html)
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

/** A folder of a repository with an index.html in it. */
export type EntryFolder = {
  /** '' for the repository itself */
  folder: string
  /** Whether its page only runs after a build; null when it was not looked into */
  build: boolean | null
  /** Files its page asks for that are not in the folder, as written there (a few) */
  outside: string[]
}
/** Best first. `more`: how many are left out; `partial`: the repository was too large to look through whole. */
export type RepoEntries = { folders: EntryFolder[]; more: number; partial: boolean }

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

// ---- Where the app is in a repository ----

/** Names of folders that tend to hold a page that runs: built output, and an app's own. They decide the order only. */
const LIKELY = new Set('dist build out output public www site html htdocs game games app apps web webapp website src client frontend front-end ui'.split(' '))
/** Names of folders whose pages are about the app, or try it out. Anything in one is too. */
const ASIDE = new Set('docs doc documentation manual example examples sample samples demo demos test tests __tests__ testing spec specs e2e fixture fixtures mock mocks __mocks__ storybook storybook-static coverage report reports benchmark benchmarks'.split(' '))
const SKIP = new Set(['node_modules', 'bower_components', 'vendor'])
const segments = (folder: string) => (folder ? folder.toLowerCase().split('/') : [])

/** Not looked in at all: other people's code, and dot-folders. */
export const skippedFolder = (folder: string) => segments(folder).some((s) => s.startsWith('.') || SKIP.has(s))

function tier(folder: string): number {
  const all = segments(folder)
  if (!all.length) return 0
  if (all.some((s) => ASIDE.has(s))) return 3
  return LIKELY.has(all[all.length - 1]) ? 1 : 2
}

/** The order in which folders with an index.html are offered: a page that needs a build after every one that doesn't; then the repository itself, likely app folders, others, and docs, tests and such; the shallower first, then by name. */
export function compareEntries(a: Pick<EntryFolder, 'folder' | 'build'>, b: Pick<EntryFolder, 'folder' | 'build'>): number {
  return Number(a.build === true) - Number(b.build === true) || tier(a.folder) - tier(b.folder) || segments(a.folder).length - segments(b.folder).length || (a.folder < b.folder ? -1 : a.folder > b.folder ? 1 : 0)
}

function withoutComments(html: string): string {
  let out = ''
  for (let at = 0; ; ) {
    const from = html.indexOf('<!--', at)
    if (from < 0) return out + html.slice(at)
    out += html.slice(at, from)
    const to = html.indexOf('-->', from + 4)
    if (to < 0) return out
    at = to + 3
  }
}

/** Whether a relative address leaves the folder it is used in. */
function leaves(address: string): boolean {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/|#|\?)/i.test(address)) return false
  let depth = 0
  for (const s of address.split(/[?#]/)[0].split('/')) {
    if (s === '..') depth--
    else if (s && s !== '.') depth++
    if (depth < 0) return true
  }
  return false
}

/**
 * What an index.html says about itself, by simple patterns, not a parser: whether it is the source of
 * a build (a script in TypeScript or JSX, one from /src/, or a template's marks), and the files it
 * loads from outside its folder.
 */
export function readEntry(page: string): { build: boolean; outside: string[] } {
  const html = withoutComments(page)
  const scripts: string[] = []
  const all: string[] = []
  for (const [, tag, attributes] of html.matchAll(/<([a-z][a-z0-9-]{0,30})\b([^>]{0,2000})>/gi)) {
    // A link somewhere is not something the page needs.
    if (/^(?:a|area|base|form)$/i.test(tag)) continue
    for (const m of attributes.matchAll(/(?:^|[\s"'])(?:src|href|poster|data)\s{0,9}=\s{0,9}(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)) {
      const address = (m[1] ?? m[2] ?? m[3]).trim()
      all.push(address)
      if (/^script$/i.test(tag)) scripts.push(address)
    }
  }
  for (const m of html.matchAll(/\b(?:import|from)\s{0,9}\(?\s{0,9}(?:"([^"\n]{1,500})"|'([^'\n]{1,500})')/g)) (all.push(m[1] ?? m[2]), scripts.push(m[1] ?? m[2]))
  for (const m of html.matchAll(/\burl\(\s{0,9}["']?([^"')\s]{1,500})/gi)) all.push(m[1])
  const build = scripts.some((s) => /\.(?:[cm]?tsx?|jsx|vue|svelte)(?:[?#]|$)/i.test(s) || /^\/src\//i.test(s)) || all.some((s) => /%[A-Z][A-Z0-9_]*%/.test(s)) || /<%[=-]/.test(html)
  return { build, outside: [...new Set(all.filter(leaves))].slice(0, 3).map((s) => s.slice(0, 120)) }
}
