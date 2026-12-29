import { createHash } from 'node:crypto'
import { ARTIFACT_LIMITS } from '../src/data/artifacts.ts'
import { checkArtifactPath, checkFileSet } from '../src/data/artifactPaths.ts'
import { compareEntries, readEntry, skippedFolder, type EntryFolder, type RepoEntries, type RepoVisibility } from '../src/data/artifactGit.ts'
import type { User } from './auth.ts'
import type { Source } from './forges.ts'
import { canWriteGithub } from './git.ts'
import { HttpError } from './http.ts'
import { list } from './search.ts'
import { maskIn, scanText } from './secretScan.ts'

// What artifacts linked to Git (server/artifactGit.ts) ask of a code host, through its API and the
// account's `Source` (server/forges.ts), with no git here: a branch's newest commit, the files of
// one folder at a commit, their bytes, and one commit made on top of a known one. GitHub commits
// through its Git data API (blobs, tree, commit, then a ref update that is never forced); Gitea and
// Forgejo through the multi-file contents endpoint.

/** Where in a host: a repository, a branch and a folder in it ('' for all of it). */
export type Place = { owner: string; repo: string; branch: string; folder: string }
export type Head = { sha: string; message: string; /** The commit's root tree, or the commit itself where the host doesn't say */ root: string }
/** A file in the folder: `path` as an artifact names it (canonical), `gitPath` as the repository does. */
export type RemoteFile = { path: string; gitPath: string; sha: string; mode: string; size: number }
export type RemoteFolder = { tree: string; files: RemoteFile[] }
/** One file of a commit: `sha` is the blob it had (null: new), `bytes` null takes it out. */
export type CommitFile = { gitPath: string; mode: string; sha: string | null; bytes: Buffer | null }

const enc = encodeURIComponent
/** A branch or folder in an address: its slashes stay. */
const encPath = (s: string) => s.split('/').map(enc).join('/')
const repoPath = (p: Pick<Place, 'owner' | 'repo'>) => `/repos/${enc(p.owner)}/${enc(p.repo)}`
/** Megabytes may come or go. */
const SLOW = 60_000

export const inFolder = (folder: string, gitPath: string) => (folder ? `${folder}/${gitPath}` : gitPath)
export const shortSha = (sha: string) => sha.slice(0, 7)

/** Text someone else wrote (a commit message, a file name) for one line of plain text: no control characters, nothing that turns the direction of what follows. */
export const plain = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g, ' ')
/** A commit message's first line, as kept, shown and told to agents: a likely secret in it is not repeated. */
export function firstLine(s: unknown): string {
  const line = plain((typeof s === 'string' ? s : '').split('\n')[0]).trim()
  return maskIn(line, scanText(null, line)).slice(0, 200)
}

/** The id Git gives a file with these bytes, in the repository's hash (SHA-1, or SHA-256 where `like` is that long). */
export const gitSha = (bytes: Uint8Array, like: string) => createHash(like.length === 64 ? 'sha256' : 'sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')
const isSha = (v: unknown): v is string => typeof v === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(v)

export type RepoInfo = { id: number | null; owner: string; name: string; push: boolean; archived: boolean; visibility: RepoVisibility; defaultBranch: string | null }
export async function repoInfo(src: Source, p: Pick<Place, 'owner' | 'repo'>): Promise<RepoInfo> {
  const raw = await src.api<{ id?: unknown; full_name?: unknown; archived?: unknown; private?: unknown; internal?: unknown; visibility?: unknown; default_branch?: unknown; permissions?: { push?: unknown; admin?: unknown } }>(repoPath(p))
  if (!raw) throw new HttpError(404, `${p.owner}/${p.repo} was not found on ${src.label}, or this account can't see it`)
  const [owner, name] = String(raw.full_name ?? '').split('/')
  return { id: Number.isSafeInteger(raw.id) ? (raw.id as number) : null, owner: owner || p.owner, name: name || p.repo, push: !!(raw.permissions?.push || raw.permissions?.admin), archived: !!raw.archived, visibility: visibilityOf(raw), defaultBranch: typeof raw.default_branch === 'string' ? raw.default_branch : null }
}

/** GitHub's `visibility` and `private`, Gitea's `private` and `internal`; when they disagree, the more open one. Never private unless the host says so. */
function visibilityOf(raw: { private?: unknown; internal?: unknown; visibility?: unknown }): RepoVisibility {
  if (raw.visibility === 'public') return 'public'
  if (raw.internal === true || raw.visibility === 'internal') return 'internal'
  if (raw.private === false) return 'public'
  return raw.private === true || raw.visibility === 'private' ? 'private' : 'unknown'
}

/** Why this account can't commit there, with what would fix it; null when it can, as far as can be told without trying. */
export function cannotWrite(user: User, src: Source, repo: RepoInfo): string | null {
  if (src.kind === 'github' && !canWriteGithub(user)) return 'GitHub is linked for reading only: choose “Allow private” in Settings → Code hosts to commit'
  if (repo.archived) return `${repo.owner}/${repo.name} is archived, so nothing can be committed to it`
  if (!repo.push) return `Your ${src.label} account may not write to ${repo.owner}/${repo.name}: ask its owner for write access`
  return null
}

/** The branch's newest commit. */
export async function branchHead(src: Source, p: Place): Promise<Head> {
  type Raw = { name?: string; commit?: { sha?: string; id?: string; message?: string; commit?: { message?: string; tree?: { sha?: string } } } }
  const raw = await src.api<Raw>(`${repoPath(p)}/branches/${encPath(p.branch)}`)
  const sha = raw?.commit?.sha ?? raw?.commit?.id
  // GitHub follows a renamed branch to its new name: that is another branch than the one linked.
  if (!raw || !isSha(sha) || (raw.name !== undefined && raw.name !== p.branch)) throw new HttpError(404, `There is no branch ${p.branch} in ${p.owner}/${p.repo} on ${src.label}, or this account can't see it`)
  const root = raw.commit?.commit?.tree?.sha
  return { sha, message: firstLine(raw.commit?.commit?.message ?? raw.commit?.message), root: isSha(root) ? root : sha }
}

type Entry = { path?: string; mode?: string; type?: string; size?: number; sha?: string }
const TRUNCATED = 'The host only sent part of the file list, so nothing was taken over. Link a folder with fewer files'
const PER_PAGE = 1000
const isFile = (e: Entry) => e.type !== 'tree' && e.mode !== '040000'

/** A tree's entries. Gitea hands them out in pages, GitHub at once; a list that is not whole is refused. */
async function readTree(src: Source, p: Place, sha: string, recursive: boolean): Promise<{ sha: string; entries: Entry[] }> {
  const entries: Entry[] = []
  for (let page = 1; page <= 20; page++) {
    const query = src.kind === 'github' ? (recursive ? '?recursive=1' : '') : `?${recursive ? 'recursive=true&' : ''}per_page=${PER_PAGE}&page=${page}`
    const raw = await src.api<{ sha?: string; tree?: Entry[]; truncated?: boolean }>(`${repoPath(p)}/git/trees/${sha}${query}`)
    if (!raw) throw new HttpError(404, `${src.label} can't show the files of ${p.owner}/${p.repo} at ${shortSha(sha)}`)
    const got = list<Entry>(raw.tree)
    entries.push(...got)
    if (recursive && entries.filter(isFile).length > ARTIFACT_LIMITS.files) throw new HttpError(413, `${where(p)} has more than ${ARTIFACT_LIMITS.files} files, the most an artifact may have. Link the folder with only the page's files`)
    if (!raw.truncated) return { sha: isSha(raw.sha) ? raw.sha : sha, entries }
    if (src.kind === 'github' || !got.length) break
  }
  throw new HttpError(413, TRUNCATED)
}

const where = (p: Place) => (p.folder ? `The folder ${p.folder}` : 'The repository')

/**
 * The linked folder at a commit, checked as a whole before any of it is fetched: only plain files,
 * paths and sizes an artifact takes, and an index.html. `known`: the folder's tree when last
 * looked at; the same one now has the same files, so null.
 */
export async function readFolder(src: Source, p: Place, head: Pick<Head, 'root'>, known: string | null): Promise<RemoteFolder | null> {
  let tree = head.root
  const root = head.root
  for (const [i, segment] of (p.folder ? p.folder.split('/') : []).entries()) {
    const entry = (await readTree(src, p, tree, false)).entries.find((e) => e.path === segment)
    const at = p.folder.split('/').slice(0, i + 1).join('/')
    if (!entry) throw new HttpError(404, `There is no folder ${at} in ${p.owner}/${p.repo} on the branch ${p.branch}${await elsewhere(src, p, root)}`)
    if (isFile(entry) || !isSha(entry.sha)) throw new HttpError(400, `${at} is not a plain folder in ${p.owner}/${p.repo}: a file, a symbolic link or a submodule can't be linked`)
    tree = entry.sha
  }
  if (p.folder && tree === known) return null
  const none = async () => new HttpError(400, `${where(p)} has no index.html, which an artifact starts with${await elsewhere(src, p, root)}. For a project that has to be built, link the branch or folder with the built files (often gh-pages, dist or docs)`)
  const { sha, entries } = await readTree(src, p, tree, true).catch(async (e) => {
    // Too much to take over: the wrong folder, most of all when the page isn't even in it.
    if (!(e instanceof HttpError && e.status === 413)) throw e
    const top = await readTree(src, p, tree, false).catch(() => null)
    throw top && !top.entries.some((x) => x.path === 'index.html') ? await none() : e
  })
  if (sha === known) return null
  if (!entries.some((e) => e.path === 'index.html' && isFile(e))) throw await none()
  const files: RemoteFile[] = []
  let total = 0
  for (const e of entries.filter(isFile)) {
    const shown = plain(String(e.path ?? ''))
    if (e.type === 'commit' || e.mode === '160000') throw new HttpError(400, `${shown} is a Git submodule: an artifact can't hold those`)
    if (e.mode === '120000') throw new HttpError(400, `${shown} is a symbolic link: an artifact can't hold those`)
    if (e.type !== 'blob' || !isSha(e.sha) || typeof e.path !== 'string') throw new HttpError(502, `${src.label} listed ${shown || 'a file'} in a way this can't read`)
    const checked = checkArtifactPath(e.path)
    if (!checked.ok) throw new HttpError(400, `${shown}: ${checked.reason}`)
    const size = Number(e.size) || 0
    if (size > ARTIFACT_LIMITS.fileBytes) throw tooBig(shown)
    total += size
    files.push({ path: checked.path, gitPath: e.path, sha: e.sha, mode: e.mode === '100755' ? '100755' : '100644', size })
  }
  if (total > ARTIFACT_LIMITS.versionBytes) throw new HttpError(413, `${where(p)} is larger than ${ARTIFACT_LIMITS.versionBytes / 1024 / 1024} MB, the most a version may be`)
  const reason = checkFileSet(files.map((f) => f.path))
  if (reason) throw new HttpError(400, `${where(p)} can't be an artifact: ${plain(reason)}`)
  return { tree: sha, files }
}

const tooBig = (path: string) => new HttpError(413, `${path} is larger than ${ARTIFACT_LIMITS.fileBytes / 1024 / 1024} MB, the most a file may be`)

/** A file's bytes, checked against the id they were asked by. */
export async function readRemoteFile(src: Source, p: Place, f: RemoteFile): Promise<Buffer> {
  const raw = await src.api<{ content?: unknown; encoding?: unknown }>(`${repoPath(p)}/git/blobs/${f.sha}`, { timeout: SLOW })
  const name = plain(f.gitPath)
  if (!raw || raw.encoding !== 'base64' || typeof raw.content !== 'string') throw new HttpError(502, `${src.label} didn't give the contents of ${name}`)
  const bytes = Buffer.from(raw.content, 'base64')
  if (bytes.length > ARTIFACT_LIMITS.fileBytes) throw tooBig(name)
  if (gitSha(bytes, f.sha) !== f.sha) throw new HttpError(502, `${src.label} gave other contents for ${name} than the commit has`)
  if (bytes.length < 1024 && bytes.toString('latin1').startsWith('version https://git-lfs.github.com/spec/')) throw new HttpError(400, `${name} is kept in Git LFS, so the repository only has a pointer to it: an artifact needs the file itself`)
  return bytes
}

// ---- Where the app is ----

/** What looking for it may cost at most: pages of the whole list, and then, when that is not all of it, lists of single folders. */
const LIST_PAGES = 4
const FOLDER_LOOKS = 8
/** How many pages are read to see whether they run as they are, and how large they may be. */
const ENTRY_READS = 5
const ENTRY_BYTES = 128 * 1024
const ENTRIES_MAX = 12

/** The files with a page to start with, wherever they are; `partial` when the repository is too large to be sure. */
async function findPages(src: Source, p: Place, root: string): Promise<{ pages: Map<string, Entry>; partial: boolean }> {
  const pages = new Map<string, Entry>()
  const note = (entries: Entry[], at = '') => {
    for (const e of entries) {
      const path = typeof e.path === 'string' ? inFolder(at, e.path) : ''
      const folder = path === 'index.html' ? '' : path.endsWith('/index.html') ? path.slice(0, -'/index.html'.length) : null
      // A link or a submodule by that name is no page; a folder that couldn't be asked for as it is written is not offered.
      if (folder === null || e.type !== 'blob' || (e.mode !== '100644' && e.mode !== '100755') || !isSha(e.sha) || skippedFolder(folder)) continue
      if (folder) {
        const checked = checkArtifactPath(folder)
        if (!checked.ok || checked.path !== folder || folder.trim() !== folder) continue
      }
      pages.set(folder, e)
    }
  }
  type Tree = { tree?: Entry[]; truncated?: boolean; total_count?: number }
  const ask = async (sha: string, query: string) => {
    const raw = await src.api<Tree>(`${repoPath(p)}/git/trees/${sha}${query}`, { timeout: 15_000 })
    return raw && { entries: list<Entry>(raw.tree), cut: !!raw.truncated, total: Number(raw.total_count) || 0 }
  }
  try {
    for (let page = 1; page <= LIST_PAGES; page++) {
      const got = await ask(root, src.kind === 'github' ? '?recursive=1' : `?recursive=true&per_page=${PER_PAGE}&page=${page}`)
      if (!got) throw new HttpError(404, `${src.label} can't show the files of ${p.owner}/${p.repo}`)
      note(got.entries)
      if (!got.cut) return { pages, partial: false }
      // GitHub has no next page; and no use reading a few of very many.
      if (src.kind === 'github' || !got.entries.length || got.total > got.entries.length * LIST_PAGES) break
    }
  } catch (e) {
    // Too large, or too slow, to list at once. Not when there is nothing to see, or the host wants to be left alone.
    if (e instanceof HttpError && [401, 403, 404, 409, 429].includes(e.status)) throw e
  }
  const single = src.kind === 'github' ? '' : `?per_page=${PER_PAGE}&page=1`
  const top = await ask(root, single)
  note(top?.entries ?? [])
  const folders = (top?.entries ?? []).filter((e) => !isFile(e) && isSha(e.sha) && typeof e.path === 'string' && !skippedFolder(e.path)).map((e) => ({ folder: e.path!, build: null, sha: e.sha! }))
  await inParallel(folders.sort(compareEntries).slice(0, FOLDER_LOOKS), async (f) => note((await ask(f.sha, single).catch(() => null))?.entries ?? [], f.folder))
  return { pages, partial: true }
}

/** The folders of a branch that an artifact could be made of, best first: the ones with an index.html, and of the best few whether it runs as it is. */
export async function findEntries(src: Source, p: Place, root: string): Promise<RepoEntries> {
  const { pages, partial } = await findPages(src, p, root)
  const found: EntryFolder[] = [...pages.keys()].map((folder) => ({ folder, build: null, outside: [] })).sort(compareEntries)
  await inParallel(found.slice(0, ENTRY_READS), async (f) => {
    const e = pages.get(f.folder)!
    if ((Number(e.size) || 0) > ENTRY_BYTES) return
    // One that can't be read is offered all the same: making the artifact says what is wrong with it.
    const bytes = await readRemoteFile(src, p, { path: 'index.html', gitPath: 'index.html', sha: e.sha!, mode: e.mode!, size: 0 }).catch(() => null)
    if (!bytes || bytes.length > ENTRY_BYTES) return
    const said = readEntry(bytes.toString('utf8'))
    f.build = said.build
    f.outside = said.outside.map(plain)
  })
  found.sort(compareEntries)
  return { folders: found.slice(0, ENTRIES_MAX), more: Math.max(0, found.length - ENTRIES_MAX), partial }
}

/** For the error that a folder has no page: where there is one, or nothing when that can't be told. */
async function elsewhere(src: Source, p: Place, root: string): Promise<string> {
  const found = await findPages(src, p, root).catch(() => null)
  const names = [...(found?.pages.keys() ?? [])].filter((folder) => folder !== p.folder).map((folder) => ({ folder, build: null })).sort(compareEntries).map((f) => (f.folder ? plain(f.folder) : 'the top folder of the repository'))
  if (!names.length) return ''
  const [shown, more] = [names.slice(0, 3), names.length - 3]
  return `. There is an index.html in ${more > 0 ? `${shown.join(', ')} and ${more} more` : shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown[0]}`
}

/** Runs `work` over the items, a few at a time. */
export async function inParallel<T, R>(items: T[], work: (item: T) => Promise<R>, at = 4): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(at, items.length) }, async () => {
    while (next < items.length) {
      const i = next++
      try {
        out[i] = await work(items[i])
      } catch (e) {
        next = items.length
        throw e
      }
    }
  }))
  return out
}

/** What is sent as text within the tree itself instead of a request of its own, in all. */
const INLINE_BYTES = 1024 * 1024

/** The bytes as text when text is exactly what they are, else null. */
function asText(bytes: Buffer): string | null {
  if (bytes.includes(0)) return null
  const text = bytes.toString('utf8')
  return Buffer.from(text, 'utf8').equals(bytes) ? text : null
}

/** What to say when the host refuses a commit for want of access. */
function refusedText(src: Source, p: Place, files: CommitFile[]) {
  if (src.kind === 'github') {
    return files.some((f) => /^\.github\/workflows\//i.test(inFolder(p.folder, f.gitPath)))
      ? 'GitHub refused this commit. It changes .github/workflows, which needs a permission (workflow) this site never asks for: commit those files from elsewhere'
      : `GitHub refused this commit: the branch ${p.branch} may be protected, or your access to ${p.owner}/${p.repo} doesn't include writing (Settings → Code hosts)`
  }
  return `${src.label} refused this commit: its token needs the write:repository scope (Settings → Code hosts), the branch must allow you to push, and it takes Gitea or Forgejo 1.20 or later`
}

/** `on`: the commit it went on top of, when the host says (Gitea and Forgejo choose that themselves). */
export type Made = { sha: string; on: string }

/**
 * One commit of `files` on top of `parent`, on the linked branch or on `newBranch`, which is made at
 * `parent`. GitHub refuses it when the branch is no longer at `parent`. Gitea and Forgejo put it on
 * whatever is newest and only refuse when one of these same files changed: `on` tells.
 */
export async function makeCommit(src: Source, p: Place, parent: string, message: string, files: CommitFile[], newBranch?: string, before: () => void = () => {}): Promise<Made> {
  const repo = repoPath(p)
  const opts = { timeout: SLOW, refused: refusedText(src, p, files) }
  if (src.kind === 'github') {
    const base = await src.api<{ tree?: { sha?: string } }>(`${repo}/git/commits/${parent}`)
    if (!isSha(base?.tree?.sha)) throw new HttpError(404, `The commit last synced (${shortSha(parent)}) is not in ${p.owner}/${p.repo} any more`)
    let inline = 0
    const texts = files.map((f) => {
      const text = f.bytes?.length && inline + f.bytes.length <= INLINE_BYTES ? asText(f.bytes) : null
      if (text !== null) inline += f.bytes!.length
      return text
    })
    const tree = await inParallel(files.map((f, i) => ({ f, text: texts[i] })), async ({ f, text }) => {
      const entry = { path: inFolder(p.folder, f.gitPath), mode: f.mode, type: 'blob' }
      if (!f.bytes) return { ...entry, sha: null }
      if (text !== null) return { ...entry, content: text }
      const blob = await src.send<{ sha?: string }>('POST', `${repo}/git/blobs`, { content: f.bytes.toString('base64'), encoding: 'base64' }, opts)
      if (!isSha(blob.sha)) throw new HttpError(502, 'GitHub did not keep a file of the commit')
      return { ...entry, sha: blob.sha }
    })
    const made = await src.send<{ sha?: string }>('POST', `${repo}/git/trees`, { base_tree: base!.tree!.sha, tree }, opts)
    if (!isSha(made.sha)) throw new HttpError(502, 'GitHub did not make the commit')
    const commit = await src.send<{ sha?: string }>('POST', `${repo}/git/commits`, { message, tree: made.sha, parents: [parent] }, opts)
    if (!isSha(commit.sha)) throw new HttpError(502, 'GitHub did not make the commit')
    before()
    // Until here nothing shows in the repository; this moves the branch, and only ever forward.
    if (newBranch) await src.send('POST', `${repo}/git/refs`, { ref: `refs/heads/${newBranch}`, sha: commit.sha }, opts)
    else await src.send('PATCH', `${repo}/git/refs/heads/${encPath(p.branch)}`, { sha: commit.sha, force: false }, opts)
    return { sha: commit.sha, on: parent }
  }
  before()
  if (newBranch) await src.send('POST', `${repo}/branches`, { new_branch_name: newBranch, old_ref_name: parent }, opts)
  // Files go before new ones come, for a file that became a folder.
  const ordered = [...files].sort((a, b) => Number(!!a.bytes) - Number(!!b.bytes))
  type Answer = { commit?: { sha?: string; parents?: { sha?: string }[] } }
  const body = {
    branch: newBranch ?? p.branch,
    message,
    files: ordered.map((f) => ({
      operation: !f.bytes ? 'delete' : f.sha ? 'update' : 'create',
      path: inFolder(p.folder, f.gitPath),
      ...(f.bytes ? { content: f.bytes.toString('base64') } : {}),
      ...(f.sha ? { sha: f.sha } : {}),
    })),
  }
  const answer = await src.send<Answer>('POST', `${repo}/contents`, body, opts).catch((e) => {
    if (newBranch && e instanceof HttpError) throw new HttpError(e.status, `The branch ${newBranch} was made, but nothing was committed to it. ${e.message}`)
    throw e
  })
  const sha = answer.commit?.sha
  if (!isSha(sha)) throw new HttpError(502, `${src.label} did not say which commit it made`)
  let on = answer.commit?.parents?.[0]?.sha
  if (!isSha(on)) on = (await src.api<{ parents?: { sha?: string }[] }>(`${repo}/git/commits/${sha}?stat=false&files=false&verification=false`).catch(() => null))?.parents?.[0]?.sha
  // Not told: taken as another one, so that the next sync looks.
  return { sha, on: isSha(on) ? on : '' }
}

/** The address of the branch (its folder) and of a commit, on the host's own pages. */
export const branchUrl = (src: Pick<Source, 'kind' | 'web'>, p: Place) => `${src.web}/${enc(p.owner)}/${enc(p.repo)}/${src.kind === 'github' ? 'tree' : 'src/branch'}/${encPath(p.branch)}${p.folder ? `/${encPath(p.folder)}` : ''}`
export const commitUrl = (src: Pick<Source, 'web'>, p: Pick<Place, 'owner' | 'repo'>, sha: string) => `${src.web}/${enc(p.owner)}/${enc(p.repo)}/commit/${sha}`
